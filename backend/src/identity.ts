import { hashSignal } from "@worldcoin/idkit-core/hashing";
import { signRequest } from "@worldcoin/idkit-core/signing";
import { Nullifier } from "@worldcoin/idkit-core/nullifier";

/** Proves "one unique human" and returns a stable subject identifier for that human. */
export interface IdentityVerifier {
  readonly kind: "worldid" | "dev";
  /** Payload the client needs before it can start identity verification (e.g. a World ID RP signature). */
  requestContext(walletAddress: string): Promise<Record<string, unknown>>;
  /** Returns a stable subject id, or a failure reason. `body` is the raw /auth/attest request body. */
  verify(walletAddress: string, body: Record<string, unknown>): Promise<IdentityResult>;
}

export type IdentityResult = { ok: true; subjectId: string } | { ok: false; reason: string; status?: number };

/**
 * DEVELOPMENT ONLY: trusts a client-supplied subjectId, so anyone can mint unlimited identities.
 * loadConfig refuses this provider on Arbitrum One.
 */
export class DevSubjectVerifier implements IdentityVerifier {
  readonly kind = "dev" as const;

  async requestContext(): Promise<Record<string, unknown>> {
    return { provider: "dev" };
  }

  async verify(_wallet: string, body: Record<string, unknown>): Promise<IdentityResult> {
    const subjectId = body.subjectId;
    if (typeof subjectId !== "string" || subjectId.length === 0 || subjectId.length > 256) {
      return { ok: false, reason: "invalid_subject_id", status: 400 };
    }
    return { ok: true, subjectId: `dev:${subjectId}` };
  }
}

/** World ID 4.0 credentials accepted as "one unique human". Only proof_of_human needs an Orb. */
export const WORLD_ID_CREDENTIALS = ["proof_of_human", "passport", "selfie"] as const;
export type WorldIdCredential = (typeof WORLD_ID_CREDENTIALS)[number];

export interface WorldIdConfig {
  /** Accepted credentials, in the order World App should prefer them. */
  credentials: WorldIdCredential[];
  appId: string;
  rpId: string;
  action: string;
  /** RP signing key from the Developer Portal. Server-side secret. */
  signingKey: string;
  environment: "production" | "staging";
  verifyBaseUrl: string;
}

type FetchLike = (url: string, init: { method: string; headers: Record<string, string>; body: string }) => Promise<{
  ok: boolean;
  status: number;
  json(): Promise<unknown>;
}>;

/**
 * World ID 4.0 uniqueness proof (Orb "proof_of_human", NFC "passport" or "selfie" check), bound to the wallet via
 * the signal. The nullifier is unique per (human, app, action), so it becomes the stable subject id; the on-chain
 * humanIdOwner mapping is the single source of truth for "already registered".
 * Legacy 3.0 proofs are rejected because their nullifier differs from the 4.0 one for the same human.
 */
export class WorldIdVerifier implements IdentityVerifier {
  readonly kind = "worldid" as const;

  constructor(
    private readonly cfg: WorldIdConfig,
    private readonly fetchImpl: FetchLike = fetch as unknown as FetchLike,
  ) {}

  async requestContext(walletAddress: string): Promise<Record<string, unknown>> {
    const rp = signRequest({ signingKeyHex: this.cfg.signingKey, action: this.cfg.action });
    return {
      provider: "worldid",
      app_id: this.cfg.appId,
      action: this.cfg.action,
      environment: this.cfg.environment,
      signal: walletAddress,
      credentials: this.cfg.credentials,
      rp_context: {
        rp_id: this.cfg.rpId,
        nonce: rp.nonce,
        created_at: rp.createdAt,
        expires_at: rp.expiresAt,
        signature: rp.sig,
      },
    };
  }

  async verify(walletAddress: string, body: Record<string, unknown>): Promise<IdentityResult> {
    const result = body.worldId as Record<string, unknown> | undefined;
    if (!result || typeof result !== "object") return { ok: false, reason: "missing_world_id_proof", status: 400 };
    if (result.protocol_version !== "4.0") return { ok: false, reason: "world_id_4_required", status: 400 };
    if (result.action !== this.cfg.action) return { ok: false, reason: "world_id_action_mismatch", status: 400 };

    const responses = result.responses;
    if (!Array.isArray(responses) || responses.length === 0) {
      return { ok: false, reason: "missing_world_id_proof", status: 400 };
    }
    const expectedSignal = BigInt(hashSignal(walletAddress));
    for (const r of responses as Array<Record<string, unknown>>) {
      if (!this.cfg.credentials.includes(r?.identifier as WorldIdCredential)) {
        return { ok: false, reason: "credential_not_accepted", status: 400 };
      }
      if (typeof r.signal_hash !== "string" || safeBigInt(r.signal_hash) !== expectedSignal) {
        return { ok: false, reason: "world_id_signal_mismatch", status: 400 };
      }
    }

    const res = await this.fetchImpl(`${this.cfg.verifyBaseUrl}/api/v4/verify/${this.cfg.rpId}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(result),
    });
    const verified = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    if (!res.ok || verified.success !== true) {
      return { ok: false, reason: `world_id_rejected:${String(verified.code ?? res.status)}`, status: 422 };
    }
    if (verified.environment !== undefined && verified.environment !== this.cfg.environment) {
      return { ok: false, reason: "world_id_environment_mismatch", status: 422 };
    }
    if (verified.action !== undefined && verified.action !== this.cfg.action) {
      return { ok: false, reason: "world_id_action_mismatch", status: 422 };
    }

    // Prefer the nullifier echoed by the verifier; fall back to the (now verified) proof's own value.
    const raw = typeof verified.nullifier === "string" ? verified.nullifier : responses[0]?.nullifier;
    let nullifier: bigint;
    try {
      nullifier = Nullifier.fromHex(String(raw)).toBigInt();
    } catch {
      return { ok: false, reason: "world_id_invalid_nullifier", status: 422 };
    }
    // Decimal form avoids hex casing/padding ambiguity: one human -> exactly one subject id.
    return { ok: true, subjectId: `worldid:${this.cfg.action}:${nullifier.toString(10)}` };
  }
}

function safeBigInt(value: string): bigint | null {
  try {
    return BigInt(value);
  } catch {
    return null;
  }
}
