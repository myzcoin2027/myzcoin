import { test } from "node:test";
import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import { ethers } from "ethers";
import { createApp } from "../src/server";
import { loadConfig, type Config } from "../src/config";
import { WalletVerifier } from "../src/identity";
import { KmsMessageSigner, parseDerSignature } from "../src/kmsSigner";
import { RedisChallengeStore, type RedisLike } from "../src/challengeStore";
import { deriveHumanId } from "../src/proofSigner";
import { humanSamples } from "./helpers";

const N = BigInt("0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141");
const wallet = ethers.Wallet.createRandom().address;
test("wallet identity: humanId is bound to the wallet; client-supplied subjectId is ignored", async () => {
  const signer = ethers.Wallet.createRandom();
  const config: Config = {
    port: 0,
    chainId: 42161,
    protocolContract: ethers.getAddress("0x6FcE94dB100E72d3BC2C6837447780009B298b62"),
    signer: { kind: "local", privateKey: signer.privateKey },
    identity: { provider: "wallet" },
    vitalCheck: "required",
    humanIdSalt: "unit-test-salt-unit-test-salt-unit-test",
    challengeTtlSeconds: 300,
    proofTtlSeconds: 600,
    rateLimitPerMinute: 100,
    selfTestRateLimitPerMinute: 100,
    corsOrigins: [],
    trustProxy: 0,
  };
  let clock = 1_800_000_000_000;
  const app = createApp({ config, signer, identity: new WalletVerifier(), now: () => clock });
  const server = app.listen(0);
  await new Promise((r) => server.once("listening", r));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const post = async (path: string, body: unknown) => {
    const res = await fetch(base + path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    return { status: res.status, body: (await res.json()) as any };
  };
  try {
    const attest = async (walletAddress: string, subjectId: string) => {
      const ch = await post("/auth/challenge", { walletAddress });
      assert.equal(ch.status, 201);
      assert.deepEqual(ch.body.identity, { provider: "wallet" });
      const issuedAt = clock;
      clock += 20_000;
      return post("/auth/attest", { challengeId: ch.body.challengeId, walletAddress, subjectId, samples: humanSamples(issuedAt + 1_000) });
    };
    const expected = deriveHumanId(config.humanIdSalt, `wallet:${wallet.toLowerCase()}`);
    const a = await attest(wallet, "attacker-chosen-1");
    assert.equal(a.status, 200);
    assert.equal(a.body.humanId, expected);
    const b = await attest(wallet.toLowerCase(), "attacker-chosen-2");
    assert.equal(b.body.humanId, expected);
    const other = await attest(ethers.Wallet.createRandom().address, "attacker-chosen-1");
    assert.notEqual(other.body.humanId, expected);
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
  };
  const cfg = loadConfig(base);
  assert.equal(cfg.identity.provider, "wallet");
  assert.equal(cfg.signer.kind, "kms");
  assert.throws(() => loadConfig({ ...base, IDENTITY_PROVIDER: "dev" }), /not allowed on Arbitrum One/);
  assert.throws(() => loadConfig({ ...base, IDENTITY_PROVIDER: "worldid" }), /IDENTITY_PROVIDER/);
  assert.throws(() => loadConfig({ ...base, REDIS_URL: "" }), /REDIS_URL/);
  assert.throws(() => loadConfig({ ...base, CORS_ORIGINS: "" }), /CORS_ORIGINS/);
  const local = { ...base, KMS_KEY_ID: "", ATTESTATION_SIGNER_PRIVATE_KEY: ethers.Wallet.createRandom().privateKey };
  assert.throws(() => loadConfig(local), /KMS_KEY_ID/);
  assert.equal(loadConfig({ ...local, ALLOW_LOCAL_SIGNER: "true" }).signer.kind, "local");
  assert.equal(loadConfig({ ...local, CHAIN_ID: "421614", IDENTITY_PROVIDER: "dev", REDIS_URL: "", CORS_ORIGINS: "" }).identity.provider, "dev");
});
