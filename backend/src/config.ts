import { ethers } from "ethers";

export interface Config {
  port: number;
  chainId: number;
  protocolContract: string;
  attestationSignerPrivateKey: string;
  humanIdSalt: string;
  challengeTtlSeconds: number;
  proofTtlSeconds: number;
  rateLimitPerMinute: number;
  corsOrigins: string[];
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

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const chainId = positiveInt(env, "CHAIN_ID", 0);
  if (!chainId) throw new Error("Missing required env var CHAIN_ID");

  const protocolContract = required(env, "PROTOCOL_CONTRACT");
  if (!ethers.isAddress(protocolContract) || protocolContract === ethers.ZeroAddress) {
    throw new Error("PROTOCOL_CONTRACT must be a non-zero address");
  }

  const attestationSignerPrivateKey = required(env, "ATTESTATION_SIGNER_PRIVATE_KEY");
  if (!ethers.isHexString(attestationSignerPrivateKey, 32)) {
    throw new Error("ATTESTATION_SIGNER_PRIVATE_KEY must be a 32-byte hex string");
  }

  const humanIdSalt = required(env, "HUMAN_ID_SALT");
  if (humanIdSalt.length < 32) throw new Error("HUMAN_ID_SALT must be at least 32 characters");

  return {
    port: positiveInt(env, "PORT", 8787),
    chainId,
    protocolContract: ethers.getAddress(protocolContract),
    attestationSignerPrivateKey,
    humanIdSalt,
    challengeTtlSeconds: positiveInt(env, "CHALLENGE_TTL_SECONDS", 120),
    proofTtlSeconds: positiveInt(env, "PROOF_TTL_SECONDS", 600),
    rateLimitPerMinute: positiveInt(env, "RATE_LIMIT_PER_MINUTE", 20),
    corsOrigins: (env.CORS_ORIGINS ?? "")
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean),
  };
}
