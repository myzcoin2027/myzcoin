import { ethers } from "ethers";
import { WORLD_ID_CREDENTIALS, type WorldIdConfig, type WorldIdCredential } from "./identity";

export const ARBITRUM_ONE_CHAIN_ID = 42161;

export type SignerConfig = { kind: "kms"; keyId: string; region?: string } | { kind: "local"; privateKey: string };
export type IdentityConfig = { provider: "worldid"; worldId: WorldIdConfig } | { provider: "dev" };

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
  corsOrigins: string[];
  redisUrl?: string;
  /** Express "trust proxy" hop count (1 behind a single load balancer / CDN). */
  trustProxy: number;
  /** When set, every request must carry `X-Origin-Verify: <secret>` (added by CloudFront), else 403. */
  originSecret?: string;
  /**
   * Separate World ID action (unlimited verifications in the Developer Portal) for the no-proof self-test
   * endpoints, so rehearsing never consumes a human's one-time WORLD_ID_ACTION verification.
   */
  selfTestAction?: string;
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
  const provider = oneOf(env, "IDENTITY_PROVIDER", ["worldid", "dev"] as const, "worldid");
  if (provider === "dev") {
    if (mainnet) throw new Error("IDENTITY_PROVIDER=dev is not allowed on Arbitrum One");
    return { provider };
  }
  const signingKey = required(env, "WORLD_ID_RP_SIGNING_KEY");
  const signingKeyHex = signingKey.startsWith("0x") ? signingKey : `0x${signingKey}`;
  if (ethers.isHexString(signingKeyHex, 20)) {
    throw new Error("WORLD_ID_RP_SIGNING_KEY looks like an address; use the RP signer private key (32 bytes) from the World Developer Portal");
  }
  if (!ethers.isHexString(signingKeyHex, 32)) throw new Error("WORLD_ID_RP_SIGNING_KEY must be a 32-byte hex string");
  const environment = oneOf(env, "WORLD_ID_ENVIRONMENT", ["production", "staging"] as const, "production");
  if (mainnet && environment !== "production") throw new Error("Arbitrum One requires WORLD_ID_ENVIRONMENT=production");
  const appId = required(env, "WORLD_ID_APP_ID");
  const rpId = required(env, "WORLD_ID_RP_ID");
  if (!appId.startsWith("app_")) throw new Error("WORLD_ID_APP_ID must start with app_");
  if (!rpId.startsWith("rp_")) throw new Error("WORLD_ID_RP_ID must start with rp_");
  const credentials = (env.WORLD_ID_CREDENTIALS?.trim() || WORLD_ID_CREDENTIALS.join(","))
    .split(",")
    .map((c) => c.trim())
    .filter(Boolean);
  for (const c of credentials) {
    if (!(WORLD_ID_CREDENTIALS as readonly string[]).includes(c)) {
      throw new Error(`WORLD_ID_CREDENTIALS: unsupported credential "${c}" (allowed: ${WORLD_ID_CREDENTIALS.join(", ")})`);
    }
  }
  if (credentials.length === 0) throw new Error("WORLD_ID_CREDENTIALS must list at least one credential");
  return {
    provider,
    worldId: {
      credentials: [...new Set(credentials)] as WorldIdCredential[],
      appId,
      rpId,
      action: env.WORLD_ID_ACTION?.trim() || "myzcoin-activate",
      signingKey,
      environment,
      verifyBaseUrl: (env.WORLD_ID_VERIFY_BASE_URL?.trim() || "https://developer.world.org").replace(/\/$/, ""),
    },
  };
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
  const selfTestAction = env.WORLD_ID_TEST_ACTION?.trim() || undefined;
  if (selfTestAction && identity.provider === "worldid" && selfTestAction === identity.worldId.action) {
    throw new Error("WORLD_ID_TEST_ACTION must differ from WORLD_ID_ACTION");
  }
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
    corsOrigins,
    redisUrl,
    trustProxy: nonNegativeInt(env, "TRUST_PROXY", 0),
    originSecret,
    selfTestAction,
  };
}
