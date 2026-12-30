import express, { type NextFunction, type Request, type Response } from "express";
import cors from "cors";
import { timingSafeEqual } from "node:crypto";
import { ethers } from "ethers";
import { loadConfig, type Config } from "./config";
import { InMemoryChallengeStore, RedisChallengeStore, type ChallengeStore } from "./challengeStore";
import { VitalSignalEngine } from "./vitalSignalEngine";
import { ProofSigner, deriveHumanId } from "./proofSigner";
import { RateLimiter, RedisRateLimiter, type Limiter } from "./rateLimiter";
import { DevSubjectVerifier, WorldIdVerifier, type IdentityVerifier } from "./identity";
import { KmsMessageSigner } from "./kmsSigner";
import { connectRedis } from "./redis";
import type { AttestationProof, Challenge, MessageSigner } from "./types";

export interface AppDeps {
  config: Config;
  signer: MessageSigner;
  store?: ChallengeStore;
  engine?: VitalSignalEngine;
  identity?: IdentityVerifier;
  /** Verifier for /auth/self-test/* (defaults from config; undefined disables self-test). */
  selfTestIdentity?: IdentityVerifier;
  limiters?: { ip: Limiter; wallet: Limiter };
  /** Extra readiness probe (e.g. Redis ping) reported by /health. */
  ready?: () => Promise<boolean>;
  now?: () => number;
}

export function identityFromConfig(config: Config): IdentityVerifier {
  return config.identity.provider === "worldid"
    ? new WorldIdVerifier(config.identity.worldId)
    : new DevSubjectVerifier();
}

/** Verifier for the no-proof self-test endpoints, or undefined when self-test is disabled. */
export function selfTestIdentityFromConfig(config: Config): IdentityVerifier | undefined {
  if (config.identity.provider === "dev") return new DevSubjectVerifier();
  return config.selfTestAction ? new WorldIdVerifier({ ...config.identity.worldId, action: config.selfTestAction }) : undefined;
}

class HttpError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    readonly reason?: string,
  ) {
    super(code);
  }
}

function parseWallet(value: unknown): string {
  if (typeof value !== "string" || !ethers.isAddress(value)) throw new HttpError(400, "invalid_wallet_address");
  return ethers.getAddress(value);
}

const randomUint = (bytes: number) => BigInt(ethers.hexlify(ethers.randomBytes(bytes)));

export function createApp(deps: AppDeps) {
  const { config, signer } = deps;
  const now = deps.now ?? Date.now;
  const store = deps.store ?? new InMemoryChallengeStore(now);
  const engine = deps.engine ?? new VitalSignalEngine();
  const proofSigner = new ProofSigner(signer, config.chainId, config.protocolContract);
  const identity = deps.identity ?? identityFromConfig(config);
  const selfTestIdentity = deps.selfTestIdentity ?? selfTestIdentityFromConfig(config);
  const ipLimiter = deps.limiters?.ip ?? new RateLimiter(config.rateLimitPerMinute, 60_000, now);
  const walletLimiter = deps.limiters?.wallet ?? new RateLimiter(config.rateLimitPerMinute, 60_000, now);

  const enforceRateLimit = async (req: Request, wallet: string) => {
    if (
      !(await ipLimiter.allow(`${req.path}|ip|${req.ip}`)) ||
      !(await walletLimiter.allow(`${req.path}|wallet|${wallet}`))
    ) {
      throw new HttpError(429, "rate_limited");
    }
  };

  const app = express();
  app.disable("x-powered-by");
  if (config.trustProxy > 0) app.set("trust proxy", config.trustProxy);
  app.use((_req, res, next) => {
    res.set({ "x-content-type-options": "nosniff", "referrer-policy": "no-referrer", "cache-control": "no-store" });
    next();
  });
  if (config.originSecret) {
    const expected = Buffer.from(config.originSecret);
    app.use((req, res, next) => {
      const got = Buffer.from(req.get("x-origin-verify") ?? "");
      if (got.length === expected.length && timingSafeEqual(got, expected)) return next();
      res.status(403).json({ error: "forbidden" });
    });
  }
  app.use(cors(config.corsOrigins.length ? { origin: config.corsOrigins } : undefined));
  // World ID 3.0-era payloads can carry ~390 KB ProveKit proofs; keep headroom even though only 4.0 is accepted.
  app.use(express.json({ limit: "512kb" }));

  app.get("/health", async (_req, res) => {
    const ready = deps.ready ? await deps.ready().catch(() => false) : true;
    res.status(ready ? 200 : 503).json({
      ok: ready,
      chainId: config.chainId,
      protocolContract: config.protocolContract,
      attestationSigner: await proofSigner.address(),
      identityProvider: identity.kind,
      vitalCheck: config.vitalCheck,
      selfTest: Boolean(selfTestIdentity),
    });
  });

  const issueChallenge = async (walletAddress: string, purpose?: Challenge["purpose"]) => {
    const issuedAtMs = now();
    const challenge: Challenge = {
      challengeId: ethers.hexlify(ethers.randomBytes(16)),
      walletAddress,
      chainId: config.chainId,
      protocolContract: config.protocolContract,
      nonce: randomUint(16).toString(),
      expiresAt: Math.floor(issuedAtMs / 1000) + config.challengeTtlSeconds,
      issuedAtMs,
      ...(purpose ? { purpose } : {}),
    };
    await store.put(challenge, config.challengeTtlSeconds);
    return challenge;
  };

  /** Burns the challenge (every attempt, success or failure) and checks it is live and bound to this wallet. */
  const consumeChallenge = async (body: Record<string, unknown> | undefined, walletAddress: string) => {
    const challengeId = body?.challengeId;
    if (typeof challengeId !== "string" || !ethers.isHexString(challengeId, 16)) {
      throw new HttpError(400, "invalid_challenge_id");
    }
    const challenge = await store.consume(challengeId);
    if (!challenge || Math.floor(now() / 1000) > challenge.expiresAt) throw new HttpError(400, "invalid_or_expired_challenge");
    if (challenge.walletAddress !== walletAddress) throw new HttpError(400, "wallet_mismatch");
    return challenge;
  };

  app.post("/auth/challenge", async (req, res) => {
    const walletAddress = parseWallet(req.body?.walletAddress);
    await enforceRateLimit(req, walletAddress);

    const { chainId, protocolContract } = req.body ?? {};
    if (chainId !== undefined && Number(chainId) !== config.chainId) throw new HttpError(400, "chain_id_mismatch");
    if (
      protocolContract !== undefined &&
      (typeof protocolContract !== "string" ||
        !ethers.isAddress(protocolContract) ||
        ethers.getAddress(protocolContract) !== config.protocolContract)
    ) {
      throw new HttpError(400, "protocol_contract_mismatch");
    }

    const challenge = await issueChallenge(walletAddress);
    // `identity` carries what the client needs to start identity verification (World ID RP context bound to the wallet).
    res.status(201).json({ ...challenge, identity: await identity.requestContext(walletAddress) });
  });

  app.post("/auth/attest", async (req, res) => {
    const walletAddress = parseWallet(req.body?.walletAddress);
    await enforceRateLimit(req, walletAddress);

    const { samples } = req.body ?? {};
    const challenge = await consumeChallenge(req.body, walletAddress);
    if (challenge.purpose === "self-test") throw new HttpError(400, "invalid_or_expired_challenge");
    const nowMs = now();
    const nowSec = Math.floor(nowMs / 1000);
    if (challenge.chainId !== config.chainId || challenge.protocolContract !== config.protocolContract) {
      throw new HttpError(409, "challenge_config_mismatch");
    }

    if (config.vitalCheck === "required") {
      const vital = engine.check(samples, challenge.issuedAtMs, nowMs);
      if (!vital.ok) throw new HttpError(422, "vital_check_failed", vital.reason);
    }

    const who = await identity.verify(walletAddress, req.body);
    if (!who.ok) throw new HttpError(who.status ?? 422, "identity_check_failed", who.reason);

    const humanId = deriveHumanId(config.humanIdSalt, who.subjectId);
    const nonce = BigInt(challenge.nonce);
    const deadline = nowSec + config.proofTtlSeconds;
    const proof = await proofSigner.signProof(walletAddress, humanId, nonce, BigInt(deadline));

    const body: AttestationProof = {
      proof,
      humanId,
      nonce: challenge.nonce,
      deadline,
      chainId: config.chainId,
      protocolContract: config.protocolContract,
      attestationSigner: await proofSigner.address(),
    };
    res.json(body);
  });

  // Pre-launch rehearsal: same World ID + camera flow, but a separate World ID action and no signed proof.
  app.post("/auth/self-test/challenge", async (req, res) => {
    if (!selfTestIdentity) throw new HttpError(404, "self_test_disabled");
    const walletAddress = parseWallet(req.body?.walletAddress);
    await enforceRateLimit(req, walletAddress);
    const challenge = await issueChallenge(walletAddress, "self-test");
    res.status(201).json({ ...challenge, identity: await selfTestIdentity.requestContext(walletAddress) });
  });

  app.post("/auth/self-test/attest", async (req, res) => {
    if (!selfTestIdentity) throw new HttpError(404, "self_test_disabled");
    const walletAddress = parseWallet(req.body?.walletAddress);
    await enforceRateLimit(req, walletAddress);
    const challenge = await consumeChallenge(req.body, walletAddress);
    if (challenge.purpose !== "self-test") throw new HttpError(400, "invalid_or_expired_challenge");
    const vital = engine.check(req.body?.samples, challenge.issuedAtMs, now());
    const who = await selfTestIdentity.verify(walletAddress, req.body);
    res.json({
      ok: vital.ok && who.ok,
      vital: vital.ok ? { ok: true } : { ok: false, reason: vital.reason },
      identity: who.ok ? { ok: true } : { ok: false, reason: who.reason },
    });
  });

  app.use((_req, res) => {
    res.status(404).json({ error: "not_found" });
  });

  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    if (err instanceof HttpError) {
      res.status(err.status).json(err.reason ? { error: err.code, reason: err.reason } : { error: err.code });
      return;
    }
    const status = (err as { status?: number; type?: string })?.type === "entity.parse.failed" ? 400 : 500;
    if (status === 500) console.error(err);
    res.status(status).json({ error: status === 400 ? "invalid_json" : "internal_error" });
  });

  return app;
}

export async function main(): Promise<void> {
  const config = loadConfig();
  const signer: MessageSigner =
    config.signer.kind === "kms"
      ? KmsMessageSigner.fromEnv(config.signer.keyId, config.signer.region)
      : new ethers.Wallet(config.signer.privateKey);
  const signerAddress = await signer.getAddress(); // fail fast on bad KMS permissions

  const redis = config.redisUrl ? await connectRedis(config.redisUrl) : undefined;
  const app = createApp({
    config,
    signer,
    store: redis ? new RedisChallengeStore(redis) : undefined,
    limiters: redis
      ? { ip: new RedisRateLimiter(redis, config.rateLimitPerMinute), wallet: new RedisRateLimiter(redis, config.rateLimitPerMinute) }
      : undefined,
    ready: redis ? () => redis.ping() : undefined,
  });

  const server = app.listen(config.port, () => {
    console.log(
      `[myzcoin-backend] listening on :${config.port} chainId=${config.chainId} protocol=${config.protocolContract} ` +
        `signer=${signerAddress} (${config.signer.kind}) identity=${config.identity.provider} vitalCheck=${config.vitalCheck} ` +
        `store=${redis ? "redis" : "memory"}`,
    );
    if (!redis) console.warn("[myzcoin-backend] In-memory challenge store: single instance only. Set REDIS_URL in production.");
    if (config.signer.kind === "local") console.warn("[myzcoin-backend] Local private-key signer: move to KMS_KEY_ID for production.");
  });

  const shutdown = () => {
    server.close(() => {
      void redis?.quit().finally(() => process.exit(0));
      if (!redis) process.exit(0);
    });
  };
  process.on("SIGTERM", shutdown);
  process.on("SIGINT", shutdown);
}

if (require.main === module) {
  main().catch((err) => {
    console.error("[myzcoin-backend] fatal:", err instanceof Error ? err.message : err);
    process.exit(1);
  });
}
