import express, { type NextFunction, type Request, type Response } from "express";
import cors from "cors";
import { ethers } from "ethers";
import { loadConfig, type Config } from "./config";
import { InMemoryChallengeStore, type ChallengeStore } from "./challengeStore";
import { VitalSignalEngine } from "./vitalSignalEngine";
import { ProofSigner, deriveHumanId } from "./proofSigner";
import { RateLimiter } from "./rateLimiter";
import type { AttestationProof, Challenge, MessageSigner } from "./types";

export interface AppDeps {
  config: Config;
  signer: MessageSigner;
  store?: ChallengeStore;
  engine?: VitalSignalEngine;
  now?: () => number;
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
  const ipLimiter = new RateLimiter(config.rateLimitPerMinute, 60_000, now);
  const walletLimiter = new RateLimiter(config.rateLimitPerMinute, 60_000, now);

  const enforceRateLimit = (req: Request, wallet: string) => {
    if (!ipLimiter.allow(`${req.path}|ip|${req.ip}`) || !walletLimiter.allow(`${req.path}|wallet|${wallet}`)) {
      throw new HttpError(429, "rate_limited");
    }
  };

  const app = express();
  app.disable("x-powered-by");
  app.use(cors(config.corsOrigins.length ? { origin: config.corsOrigins } : undefined));
  app.use(express.json({ limit: "64kb" }));

  app.get("/health", async (_req, res) => {
    res.json({
      ok: true,
      chainId: config.chainId,
      protocolContract: config.protocolContract,
      attestationSigner: await proofSigner.address(),
    });
  });

  app.post("/auth/challenge", async (req, res) => {
    const walletAddress = parseWallet(req.body?.walletAddress);
    enforceRateLimit(req, walletAddress);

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

    const issuedAtMs = now();
    const challenge: Challenge = {
      challengeId: ethers.hexlify(ethers.randomBytes(16)),
      walletAddress,
      chainId: config.chainId,
      protocolContract: config.protocolContract,
      nonce: randomUint(16).toString(),
      expiresAt: Math.floor(issuedAtMs / 1000) + config.challengeTtlSeconds,
      issuedAtMs,
    };
    await store.put(challenge, config.challengeTtlSeconds);
    res.status(201).json(challenge);
  });

  app.post("/auth/attest", async (req, res) => {
    const walletAddress = parseWallet(req.body?.walletAddress);
    enforceRateLimit(req, walletAddress);

    const { challengeId, subjectId, samples } = req.body ?? {};
    if (typeof challengeId !== "string" || !ethers.isHexString(challengeId, 16)) {
      throw new HttpError(400, "invalid_challenge_id");
    }
    if (typeof subjectId !== "string" || subjectId.length === 0 || subjectId.length > 256) {
      throw new HttpError(400, "invalid_subject_id");
    }

    // Consume first: every attempt burns the challenge, success or failure.
    const challenge = await store.consume(challengeId);
    const nowMs = now();
    const nowSec = Math.floor(nowMs / 1000);
    if (!challenge || nowSec > challenge.expiresAt) throw new HttpError(400, "invalid_or_expired_challenge");
    if (challenge.walletAddress !== walletAddress) throw new HttpError(400, "wallet_mismatch");
    if (challenge.chainId !== config.chainId || challenge.protocolContract !== config.protocolContract) {
      throw new HttpError(409, "challenge_config_mismatch");
    }

    const vital = engine.check(samples, challenge.issuedAtMs, nowMs);
    if (!vital.ok) throw new HttpError(422, "vital_check_failed", vital.reason);

    const humanId = deriveHumanId(config.humanIdSalt, subjectId);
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

if (require.main === module) {
  const config = loadConfig();
  const signer = new ethers.Wallet(config.attestationSignerPrivateKey);
  const app = createApp({ config, signer });
  app.listen(config.port, () => {
    console.log(
      `[mincoin-backend] listening on :${config.port} chainId=${config.chainId} ` +
        `protocol=${config.protocolContract} signer=${signer.address}`,
    );
    console.warn("[mincoin-backend] Using InMemoryChallengeStore: single instance only. Use RedisChallengeStore in production.");
  });
}
