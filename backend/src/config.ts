import { ethers } from "ethers";

export const ARBITRUM_ONE_CHAIN_ID = 42161;

export type SignerConfig = { kind: "kms"; keyId: string; region?: string } | { kind: "local"; privateKey: string };
export type IdentityConfig = { provider: "wallet" } | { provider: "dev" };

export interface Config {
  port: number;
  chainId: number;
  protocolContract: string;
  signer: SignerConfig;
  identity: IdentityConfig;
  /** "required": vital-signal liveness heuristic must pass; "off": skip it. */
  vitalCheck: "required" | "off";
  humanIdSalt: string;
  challengeTtlSeconds: number;
  proofTtlSeconds: number;
  rateLimitPerMinute: number;
  /** Stricter limit for the self-test endpoints (no proof, rehearsal only). */
  selfTestRateLimitPerMinute: number;
  corsOrigins: string[];
  redisUrl?: string;
  /** Express "trust proxy" hop count (1 behind a single load balancer / CDN). */
  trustProxy: number;
  /** When set, every request must carry `X-Origin-Verify: <secret>` (added by CloudFront), else 403. */
  originSecret?: string;
}

function required(env: NodeJS.ProcessEnv, key: string): string {
  const value = env[key]?.trim();
  if (!value) throw new Error(`Missing required env var ${key}`);
  return value;
}

function positiveInt(env: NodeJS.ProcessEnv, key: string, fallback: number): number {
  const raw = env[key]?.trim();
  if (!raw) return fallback;
  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value <= 0) throw new Error(`${key} must be a positive integer`);
  return value;
}

function nonNegativeInt(env: NodeJS.ProcessEnv, key: string, fallback: number): number {
  const raw = env[key]?.trim();
  if (!raw) return fallback;
  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value < 0) throw new Error(`${key} must be a non-negative integer`);
  return value;
}

function oneOf<T extends string>(env: NodeJS.ProcessEnv, key: string, allowed: readonly T[], fallback: T): T {
  const raw = (env[key]?.trim() || fallback) as T;
  if (!allowed.includes(raw)) throw new Error(`${key} must be one of ${allowed.join(", ")}`);
  return raw;
}

function loadSigner(env: NodeJS.ProcessEnv, mainnet: boolean): SignerConfig {
  const keyId = env.KMS_KEY_ID?.trim();
  if (keyId) return { kind: "kms", keyId, region: env.AWS_REGION?.trim() || undefined };

  const privateKey = required(env, "ATTESTATION_SIGNER_PRIVATE_KEY");
  if (!ethers.isHexString(privateKey, 32)) throw new Error("ATTESTATION_SIGNER_PRIVATE_KEY must be a 32-byte hex string");
  if (mainnet && env.ALLOW_LOCAL_SIGNER !== "true") {
    throw new Error("Arbitrum One requires KMS_KEY_ID (or ALLOW_LOCAL_SIGNER=true as a temporary, explicit override)");
  }
  return { kind: "local", privateKey };
}

function loadIdentity(env: NodeJS.ProcessEnv, mainnet: boolean): IdentityConfig {
  const provider = oneOf(env, "IDENTITY_PROVIDER", ["wallet", "dev"] as const, "wallet");
  if (provider === "dev" && mainnet) throw new Error("IDENTITY_PROVIDER=dev is not allowed on Arbitrum One");
  return { provider };
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const chainId = positiveInt(env, "CHAIN_ID", 0);
  if (!chainId) throw new Error("Missing required env var CHAIN_ID");
  const mainnet = chainId === ARBITRUM_ONE_CHAIN_ID;

  const protocolContract = required(env, "PROTOCOL_CONTRACT");
  if (!ethers.isAddress(protocolContract) || protocolContract === ethers.ZeroAddress) {
    throw new Error("PROTOCOL_CONTRACT must be a non-zero address");
  }

  const humanIdSalt = required(env, "HUMAN_ID_SALT");
  if (humanIdSalt.length < 32) throw new Error("HUMAN_ID_SALT must be at least 32 characters");

  const redisUrl = env.REDIS_URL?.trim() || undefined;
  if (mainnet && !redisUrl) throw new Error("Arbitrum One requires REDIS_URL (single-use challenges across replicas)");

  const corsOrigins = (env.CORS_ORIGINS ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  if (mainnet && corsOrigins.length === 0) throw new Error("Arbitrum One requires CORS_ORIGINS");

  const originSecret = env.ORIGIN_VERIFY_SECRET?.trim() || undefined;
  const identity = loadIdentity(env, mainnet);
  if (originSecret && originSecret.length < 16) throw new Error("ORIGIN_VERIFY_SECRET must be at least 16 characters");

  return {
    port: positiveInt(env, "PORT", 8787),
    chainId,
    protocolContract: ethers.getAddress(protocolContract),
    signer: loadSigner(env, mainnet),
    identity,
    vitalCheck: oneOf(env, "VITAL_CHECK", ["required", "off"] as const, "required"),
    humanIdSalt,
    challengeTtlSeconds: positiveInt(env, "CHALLENGE_TTL_SECONDS", 300),
    proofTtlSeconds: positiveInt(env, "PROOF_TTL_SECONDS", 600),
    rateLimitPerMinute: positiveInt(env, "RATE_LIMIT_PER_MINUTE", 20),
    selfTestRateLimitPerMinute: positiveInt(env, "SELF_TEST_RATE_LIMIT_PER_MINUTE", 5),
    corsOrigins,
    redisUrl,
    trustProxy: nonNegativeInt(env, "TRUST_PROXY", 0),
    originSecret,
  };
}
