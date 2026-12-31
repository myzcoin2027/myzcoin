import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { ethers } from "ethers";
import { createApp } from "../src/server";
import { computeStructHash } from "../src/proofSigner";
import type { Config } from "../src/config";
import { humanSamples } from "./helpers";

const signer = ethers.Wallet.createRandom();
const wallet = ethers.Wallet.createRandom().address;
const config: Config = {
  port: 0,
  chainId: 31337,
  protocolContract: ethers.getAddress("0x5FbDB2315678afecb367f032d93F642f64180aa3"),
  signer: { kind: "local", privateKey: signer.privateKey },
  identity: { provider: "dev" },
  vitalCheck: "required",
  trustProxy: 0,
  humanIdSalt: "unit-test-salt-unit-test-salt-unit-test",
  challengeTtlSeconds: 120,
  proofTtlSeconds: 600,
  rateLimitPerMinute: 1000,
  selfTestRateLimitPerMinute: 1000,
  corsOrigins: [],
};
const coder = ethers.AbiCoder.defaultAbiCoder();

let server: Server;
let base: string;
let clock: number;

async function start(overrides: Partial<Config> = {}) {
  server?.close();
  const app = createApp({ config: { ...config, ...overrides }, signer, now: () => clock });
  server = app.listen(0);
  await new Promise((r) => server.once("listening", r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

async function post(path: string, body: unknown) {
  const res = await fetch(base + path, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  return { status: res.status, body: (await res.json()) as any };
}

async function challengeAndAttest(subjectId = "subject-1", walletAddress = wallet) {
  const issuedAt = clock;
  const ch = await post("/auth/challenge", { walletAddress });
  clock = issuedAt + 20_000;
  return post("/auth/attest", {
    challengeId: ch.body.challengeId,
    walletAddress,
    subjectId,
    samples: humanSamples(issuedAt + 1_000),
  });
}

beforeEach(async () => {
  clock = 1_800_000_000_000;
  await start();
});
afterEach(() => server.close());

test("POST /auth/challenge returns a challenge bound to wallet, chainId and protocol", async () => {
  const { status, body } = await post("/auth/challenge", {
    walletAddress: wallet.toLowerCase(),
    chainId: 31337,
    protocolContract: config.protocolContract,
  });
  assert.equal(status, 201);
  assert.equal(body.walletAddress, wallet);
  assert.equal(body.chainId, config.chainId);
  assert.equal(body.protocolContract, config.protocolContract);
  assert.ok(BigInt(body.nonce) < 2n ** 128n);
  assert.equal(body.expiresAt, Math.floor(clock / 1000) + 120);
});

test("POST /auth/challenge rejects bad input", async () => {
  assert.equal((await post("/auth/challenge", { walletAddress: "0x123" })).body.error, "invalid_wallet_address");
  assert.equal((await post("/auth/challenge", { walletAddress: wallet, chainId: 1 })).body.error, "chain_id_mismatch");
  assert.equal(
    (await post("/auth/challenge", { walletAddress: wallet, protocolContract: wallet })).body.error,
    "protocol_contract_mismatch",
  );
});

test("POST /auth/attest returns an EIP-191 proof matching the on-chain digest", async () => {
  const { status, body } = await challengeAndAttest();
  assert.equal(status, 200);
  const [humanId, nonce, deadline, signature] = coder.decode(["bytes32", "uint256", "uint256", "bytes"], body.proof);
  assert.equal(humanId, body.humanId);
  assert.equal(nonce.toString(), body.nonce);
  assert.equal(Number(deadline), Math.floor(clock / 1000) + 600);
  const structHash = computeStructHash({
    user: wallet,
    humanId,
    nonce,
    deadline,
    chainId: 31337n,
    protocolContract: config.protocolContract,
  });
  assert.equal(ethers.verifyMessage(ethers.getBytes(structHash), signature), signer.address);
  assert.equal(body.attestationSigner, signer.address);
});

test("humanId is deterministic per subject and differs between subjects", async () => {
  const a1 = (await challengeAndAttest("alice")).body;
  const a2 = (await challengeAndAttest("alice")).body;
  const b = (await challengeAndAttest("bob")).body;
  assert.equal(a1.humanId, a2.humanId);
  assert.notEqual(a1.nonce, a2.nonce);
  assert.notEqual(a1.humanId, b.humanId);
});

test("challenges are single-use, even after a failed attempt", async () => {
  const issuedAt = clock;
  const ch = (await post("/auth/challenge", { walletAddress: wallet })).body;
  clock += 20_000;
  const flat = humanSamples(issuedAt).map((s) => ({ ...s, bpm: 70 }));
  const failed = await post("/auth/attest", { challengeId: ch.challengeId, walletAddress: wallet, subjectId: "s", samples: flat });
  assert.deepEqual(failed, { status: 422, body: { error: "vital_check_failed", reason: "flat_signal" } });
  const retry = await post("/auth/attest", {
    challengeId: ch.challengeId,
    walletAddress: wallet,
    subjectId: "s",
    samples: humanSamples(issuedAt),
  });
  assert.deepEqual(retry, { status: 400, body: { error: "invalid_or_expired_challenge" } });
});

test("rejects attestation from a different wallet or after expiry", async () => {
  const other = ethers.Wallet.createRandom().address;
  const issuedAt = clock;
  const ch = (await post("/auth/challenge", { walletAddress: wallet })).body;
  clock += 20_000;
  const mismatch = await post("/auth/attest", {
    challengeId: ch.challengeId,
    walletAddress: other,
    subjectId: "s",
    samples: humanSamples(issuedAt),
  });
  assert.equal(mismatch.body.error, "wallet_mismatch");

  const ch2 = (await post("/auth/challenge", { walletAddress: wallet })).body;
  clock += 121_000;
  const expired = await post("/auth/attest", {
    challengeId: ch2.challengeId,
    walletAddress: wallet,
    subjectId: "s",
    samples: humanSamples(clock - 20_000),
  });
  assert.equal(expired.body.error, "invalid_or_expired_challenge");
});

test("rate limits per IP/wallet", async () => {
  await start({ rateLimitPerMinute: 2 });
  assert.equal((await post("/auth/challenge", { walletAddress: wallet })).status, 201);
  assert.equal((await post("/auth/challenge", { walletAddress: wallet })).status, 201);
  assert.deepEqual(await post("/auth/challenge", { walletAddress: wallet }), { status: 429, body: { error: "rate_limited" } });
  clock += 60_000;
  assert.equal((await post("/auth/challenge", { walletAddress: wallet })).status, 201);
});

test("self-test endpoints have their own stricter limit and leave activation untouched", async () => {
  await start({ rateLimitPerMinute: 20, selfTestRateLimitPerMinute: 2 });
  assert.equal((await post("/auth/self-test/challenge", { walletAddress: wallet })).status, 201);
  assert.equal((await post("/auth/self-test/challenge", { walletAddress: wallet })).status, 201);
  assert.deepEqual(await post("/auth/self-test/challenge", { walletAddress: wallet }), { status: 429, body: { error: "rate_limited" } });
  const other = ethers.Wallet.createRandom().address;
  assert.equal((await post("/auth/self-test/challenge", { walletAddress: other })).status, 429, "per-IP limit applies across wallets");
  assert.equal((await post("/auth/challenge", { walletAddress: wallet })).status, 201);
  clock += 60_000;
  assert.equal((await post("/auth/self-test/challenge", { walletAddress: wallet })).status, 201);
});

test("self-test runs the human checks without issuing a proof, and its challenges are not interchangeable", async () => {
  const issuedAt = clock;
  const ch = await post("/auth/self-test/challenge", { walletAddress: wallet });
  assert.equal(ch.status, 201);
  assert.equal(ch.body.purpose, "self-test");
  clock = issuedAt + 20_000;
  const ok = await post("/auth/self-test/attest", {
    challengeId: ch.body.challengeId, walletAddress: wallet, subjectId: "alice", samples: humanSamples(issuedAt + 1_000),
  });
  assert.deepEqual(ok, { status: 200, body: { ok: true, vital: { ok: true }, identity: { ok: true } } });

  const bad = await post("/auth/self-test/challenge", { walletAddress: wallet });
  const failed = await post("/auth/self-test/attest", { challengeId: bad.body.challengeId, walletAddress: wallet, subjectId: "alice", samples: [] });
  assert.equal(failed.body.ok, false);
  assert.equal(failed.body.vital.ok, false);

  const testCh = await post("/auth/self-test/challenge", { walletAddress: wallet });
  const reused = await post("/auth/attest", { challengeId: testCh.body.challengeId, walletAddress: wallet, subjectId: "alice", samples: humanSamples(clock) });
  assert.deepEqual(reused, { status: 400, body: { error: "invalid_or_expired_challenge" } });

  const realCh = await post("/auth/challenge", { walletAddress: wallet });
  const cross = await post("/auth/self-test/attest", { challengeId: realCh.body.challengeId, walletAddress: wallet, subjectId: "alice", samples: [] });
  assert.deepEqual(cross, { status: 400, body: { error: "invalid_or_expired_challenge" } });
});

test("requires the CloudFront origin secret when configured", async () => {
  await start({ originSecret: "cloudfront-origin-secret" });
  assert.deepEqual(await post("/auth/challenge", { walletAddress: wallet }), { status: 403, body: { error: "forbidden" } });
  assert.equal((await fetch(base + "/health", { headers: { "x-origin-verify": "wrong-secret-of-same-len!" } })).status, 403);
  const ok = await fetch(base + "/health", { headers: { "x-origin-verify": "cloudfront-origin-secret" } });
  assert.equal(ok.status, 200);
});

test("rejects malformed JSON", async () => {
  const res = await fetch(base + "/auth/challenge", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: "{bad",
  });
  assert.equal(res.status, 400);
  assert.deepEqual(await res.json(), { error: "invalid_json" });
});
