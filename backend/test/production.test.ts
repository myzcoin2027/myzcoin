import { test } from "node:test";
import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import { ethers } from "ethers";
import { hashSignal } from "@worldcoin/idkit-core/hashing";
import { createApp } from "../src/server";
import { loadConfig, type Config } from "../src/config";
import { WorldIdVerifier, type WorldIdConfig } from "../src/identity";
import { KmsMessageSigner, parseDerSignature } from "../src/kmsSigner";
import { RedisChallengeStore, type RedisLike } from "../src/challengeStore";
import { deriveHumanId } from "../src/proofSigner";
import { humanSamples } from "./helpers";

const N = BigInt("0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141");
const wallet = ethers.Wallet.createRandom().address;
const worldCfg: WorldIdConfig = {
  credentials: ["proof_of_human", "passport", "selfie"],
  appId: "app_test",
  rpId: "rp_test",
  action: "myzcoin-activate",
  signingKey: ethers.Wallet.createRandom().privateKey,
  environment: "production",
  verifyBaseUrl: "https://verify.example",
};
const NULLIFIER = "0x2bf8406809dcefb1486dadc96c0a897db9bab002053054cf64272db512c6fbd8";

function idkitResult(overrides: Record<string, unknown> = {}, response: Record<string, unknown> = {}) {
  return {
    protocol_version: "4.0",
    nonce: "0xabc",
    action: "myzcoin-activate",
    environment: "production",
    responses: [
      {
        identifier: "proof_of_human",
        signal_hash: hashSignal(wallet),
        proof: ["0x1", "0x2", "0x3", "0x4", "0x5"],
        nullifier: NULLIFIER,
        issuer_schema_id: 1,
        expires_at_min: 1,
        ...response,
      },
    ],
    ...overrides,
  };
}

function fakeFetch(reply: { status: number; body: unknown }, calls: Array<{ url: string; body: string }> = []) {
  return async (url: string, init: { body: string }) => {
    calls.push({ url, body: init.body });
    return { ok: reply.status < 300, status: reply.status, json: async () => reply.body };
  };
}

const OK = { status: 200, body: { success: true, action: "myzcoin-activate", environment: "production", nullifier: NULLIFIER } };

test("World ID: accepts a wallet-bound 4.0 proof_of_human and forwards it unchanged", async () => {
  const calls: Array<{ url: string; body: string }> = [];
  const v = new WorldIdVerifier(worldCfg, fakeFetch(OK, calls));
  const result = idkitResult();
  const r = await v.verify(wallet, { worldId: result });
  assert.deepEqual(r, { ok: true, subjectId: `worldid:myzcoin-activate:${BigInt(NULLIFIER)}` });
  assert.equal(calls[0].url, "https://verify.example/api/v4/verify/rp_test");
  assert.deepEqual(JSON.parse(calls[0].body), result);
});

test("World ID: nullifier casing/padding cannot create a second identity", async () => {
  const upper = new WorldIdVerifier(worldCfg, fakeFetch({ ...OK, body: { ...OK.body, nullifier: NULLIFIER.toUpperCase().replace("0X", "0x") } }));
  const a = await new WorldIdVerifier(worldCfg, fakeFetch(OK)).verify(wallet, { worldId: idkitResult() });
  const b = await upper.verify(wallet, { worldId: idkitResult() });
  assert.deepEqual(a, b);
});

test("World ID: rejects proofs for another wallet, legacy/other credentials, wrong action, failed verification", async () => {
  const v = new WorldIdVerifier(worldCfg, fakeFetch(OK));
  const other = ethers.Wallet.createRandom().address;
  const reason = async (body: Record<string, unknown>, verifier = v) => {
    const r = await verifier.verify(wallet, body);
    return r.ok ? "ok" : r.reason;
  };
  assert.equal(await reason({ worldId: idkitResult({}, { signal_hash: hashSignal(other) }) }), "world_id_signal_mismatch");
  assert.equal(await reason({ worldId: idkitResult({ protocol_version: "3.0" }) }), "world_id_4_required");
  assert.equal(await reason({ worldId: idkitResult({}, { identifier: "mnc" }) }), "credential_not_accepted");
  assert.equal(await reason({ worldId: idkitResult({}, { identifier: "passport" }) }), "ok");
  assert.equal(await reason({ worldId: idkitResult({}, { identifier: "selfie" }) }), "ok");
  const orbOnly = new WorldIdVerifier({ ...worldCfg, credentials: ["proof_of_human"] }, fakeFetch(OK));
  assert.equal(await reason({ worldId: idkitResult({}, { identifier: "passport" }) }, orbOnly), "credential_not_accepted");
  assert.equal(await reason({ worldId: idkitResult({ action: "other" }) }), "world_id_action_mismatch");
  assert.equal(await reason({}), "missing_world_id_proof");
  const rejecting = new WorldIdVerifier(worldCfg, fakeFetch({ status: 400, body: { success: false, code: "all_verifications_failed" } }));
  assert.equal(await reason({ worldId: idkitResult() }, rejecting), "world_id_rejected:all_verifications_failed");
  const staging = new WorldIdVerifier(worldCfg, fakeFetch({ ...OK, body: { ...OK.body, environment: "staging" } }));
  assert.equal(await reason({ worldId: idkitResult() }, staging), "world_id_environment_mismatch");
});

test("World ID: challenge carries an RP context bound to the wallet; attest derives humanId from the nullifier", async () => {
  const signer = ethers.Wallet.createRandom();
  const config: Config = {
    port: 0,
    chainId: 42161,
    protocolContract: ethers.getAddress("0x6FcE94dB100E72d3BC2C6837447780009B298b62"),
    signer: { kind: "local", privateKey: signer.privateKey },
    identity: { provider: "worldid", worldId: worldCfg },
    vitalCheck: "required",
    humanIdSalt: "unit-test-salt-unit-test-salt-unit-test",
    challengeTtlSeconds: 300,
    proofTtlSeconds: 600,
    rateLimitPerMinute: 100,
    corsOrigins: [],
    trustProxy: 0,
  };
  let clock = 1_800_000_000_000;
  const app = createApp({ config, signer, identity: new WorldIdVerifier(worldCfg, fakeFetch(OK)), now: () => clock });
  const server = app.listen(0);
  await new Promise((r) => server.once("listening", r));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const post = async (path: string, body: unknown) => {
    const res = await fetch(base + path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    return { status: res.status, body: (await res.json()) as any };
  };
  try {
    const issuedAt = clock;
    const ch = await post("/auth/challenge", { walletAddress: wallet });
    assert.equal(ch.status, 201);
    assert.equal(ch.body.identity.provider, "worldid");
    assert.equal(ch.body.identity.signal, wallet);
    assert.equal(ch.body.identity.rp_context.rp_id, "rp_test");
    assert.match(ch.body.identity.rp_context.signature, /^0x[0-9a-f]{130}$/i);
    assert.equal(JSON.stringify(ch.body.identity).includes(worldCfg.signingKey.slice(2)), false);

    clock += 20_000;
    const ok = await post("/auth/attest", {
      challengeId: ch.body.challengeId,
      walletAddress: wallet,
      subjectId: "ignored-client-value",
      worldId: idkitResult(),
      samples: humanSamples(issuedAt + 1_000),
    });
    assert.equal(ok.status, 200);
    assert.equal(ok.body.humanId, deriveHumanId(config.humanIdSalt, `worldid:myzcoin-activate:${BigInt(NULLIFIER)}`));

    const ch2 = await post("/auth/challenge", { walletAddress: wallet });
    clock += 20_000;
    const noProof = await post("/auth/attest", {
      challengeId: ch2.body.challengeId,
      walletAddress: wallet,
      subjectId: "attacker-chosen",
      samples: humanSamples(clock - 19_000),
    });
    assert.deepEqual(noProof, { status: 400, body: { error: "identity_check_failed", reason: "missing_world_id_proof" } });
  } finally {
    server.close();
  }
});

function derInt(x: bigint): Uint8Array {
  let bytes = ethers.getBytes(ethers.toBeHex(x));
  if (bytes[0] & 0x80) bytes = ethers.getBytes(ethers.concat(["0x00", bytes]));
  return ethers.getBytes(ethers.concat(["0x02", ethers.toBeHex(bytes.length, 1), bytes]));
}
function der(r: bigint, s: bigint): Uint8Array {
  const body = ethers.concat([derInt(r), derInt(s)]);
  return ethers.getBytes(ethers.concat(["0x30", ethers.toBeHex(ethers.getBytes(body).length, 1), body]));
}

test("KMS signer: DER (incl. high-s) -> low-s EIP-191 signature recovering to the KMS key address", async () => {
  const key = new ethers.SigningKey(ethers.Wallet.createRandom().privateKey);
  const spki = ethers.getBytes(ethers.concat([ethers.randomBytes(23), key.publicKey]));
  let flipHighS = true;
  const kms = {
    async send(cmd: any) {
      if (!cmd.input.Message) return { PublicKey: spki };
      assert.equal(cmd.input.MessageType, "DIGEST");
      const sig = key.sign(ethers.hexlify(cmd.input.Message));
      const s = BigInt(sig.s);
      return { Signature: der(BigInt(sig.r), flipHighS ? N - s : s) };
    },
  };
  const kmsSigner = new KmsMessageSigner("alias/test", kms);
  assert.equal(await kmsSigner.getAddress(), ethers.computeAddress(key.publicKey));
  for (const high of [true, false]) {
    flipHighS = high;
    const msg = ethers.randomBytes(32);
    const sig = await kmsSigner.signMessage(msg);
    assert.equal(ethers.verifyMessage(msg, sig), ethers.computeAddress(key.publicKey));
    assert.ok(BigInt(ethers.Signature.from(sig).s) <= N / 2n);
  }
  assert.deepEqual(parseDerSignature(der(5n, 0x80n)), { r: 5n, s: 0x80n });
});

test("Redis challenge store is single-use", async () => {
  const m = new Map<string, string>();
  const redis: RedisLike = {
    async setNxEx(k, v) {
      if (m.has(k)) return false;
      m.set(k, v);
      return true;
    },
    async getDel(k) {
      const v = m.get(k) ?? null;
      m.delete(k);
      return v;
    },
  };
  const store = new RedisChallengeStore(redis);
  const ch = { challengeId: "0x01", walletAddress: wallet, chainId: 1, protocolContract: wallet, nonce: "1", expiresAt: 1, issuedAtMs: 1 };
  await store.put(ch, 60);
  await assert.rejects(store.put(ch, 60), /collision/);
  assert.deepEqual(await store.consume("0x01"), ch);
  assert.equal(await store.consume("0x01"), undefined);
});

test("config refuses unsafe settings on Arbitrum One", () => {
  const base = {
    CHAIN_ID: "42161",
    PROTOCOL_CONTRACT: "0x6FcE94dB100E72d3BC2C6837447780009B298b62",
    HUMAN_ID_SALT: "x".repeat(64),
    KMS_KEY_ID: "alias/myzcoin",
    REDIS_URL: "redis://localhost:6379",
    CORS_ORIGINS: "https://myzcoin.example",
    WORLD_ID_APP_ID: "app_1",
    WORLD_ID_RP_ID: "rp_1",
    WORLD_ID_RP_SIGNING_KEY: "11".repeat(32),
  };
  const cfg = loadConfig(base);
  assert.equal(cfg.identity.provider, "worldid");
  assert.equal(cfg.signer.kind, "kms");
  assert.throws(() => loadConfig({ ...base, IDENTITY_PROVIDER: "dev" }), /not allowed on Arbitrum One/);
  assert.throws(() => loadConfig({ ...base, REDIS_URL: "" }), /REDIS_URL/);
  assert.throws(() => loadConfig({ ...base, CORS_ORIGINS: "" }), /CORS_ORIGINS/);
  assert.throws(() => loadConfig({ ...base, WORLD_ID_ENVIRONMENT: "staging" }), /production/);
  assert.throws(() => loadConfig({ ...base, WORLD_ID_RP_SIGNING_KEY: ethers.Wallet.createRandom().address }), /looks like an address/);
  assert.throws(() => loadConfig({ ...base, WORLD_ID_TEST_ACTION: "myzcoin-activate" }), /must differ/);
  assert.deepEqual((cfg.identity as any).worldId.credentials, ["proof_of_human", "passport", "selfie"]);
  assert.deepEqual((loadConfig({ ...base, WORLD_ID_CREDENTIALS: "passport" }).identity as any).worldId.credentials, ["passport"]);
  assert.throws(() => loadConfig({ ...base, WORLD_ID_CREDENTIALS: "passport,device" }), /unsupported credential/);
  assert.equal(loadConfig({ ...base, WORLD_ID_TEST_ACTION: "myzcoin-selftest" }).selfTestAction, "myzcoin-selftest");
  const local = { ...base, KMS_KEY_ID: "", ATTESTATION_SIGNER_PRIVATE_KEY: ethers.Wallet.createRandom().privateKey };
  assert.throws(() => loadConfig(local), /KMS_KEY_ID/);
  assert.equal(loadConfig({ ...local, ALLOW_LOCAL_SIGNER: "true" }).signer.kind, "local");
  assert.equal(loadConfig({ ...local, CHAIN_ID: "421614", IDENTITY_PROVIDER: "dev", REDIS_URL: "", CORS_ORIGINS: "" }).identity.provider, "dev");
});
