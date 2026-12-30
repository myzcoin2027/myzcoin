/** Returns the stable subject identifier an activation is bound to (one humanId per subject, enforced on-chain). */
export interface IdentityVerifier {
  readonly kind: "wallet" | "dev";
  /** Payload the client needs before it can start identity verification. */
  requestContext(walletAddress: string): Promise<Record<string, unknown>>;
  /** Returns a stable subject id, or a failure reason. `body` is the raw /auth/attest request body. */
  verify(walletAddress: string, body: Record<string, unknown>): Promise<IdentityResult>;
}

export type IdentityResult = { ok: true; subjectId: string } | { ok: false; reason: string; status?: number };

/**
 * Production identity without any third-party ID: the subject is the wallet itself, so each wallet can activate
 * once (on-chain humanIdOwner), gated by the camera pulse check and the 1 USDT fee. It does NOT stop one person
 * from activating several wallets.
 */
export class WalletVerifier implements IdentityVerifier {
  readonly kind = "wallet" as const;

  async requestContext(): Promise<Record<string, unknown>> {
    return { provider: "wallet" };
  }

  async verify(walletAddress: string): Promise<IdentityResult> {
    return { ok: true, subjectId: `wallet:${walletAddress.toLowerCase()}` };
  }
}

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
