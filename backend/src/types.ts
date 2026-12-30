export interface Challenge {
  challengeId: string;
  walletAddress: string;
  chainId: number;
  protocolContract: string;
  /** 128-bit random nonce, decimal string (used as the on-chain uint256 nonce). */
  nonce: string;
  /** Unix seconds after which the challenge can no longer be attested. */
  expiresAt: number;
  /** Unix milliseconds when the challenge was issued. */
  issuedAtMs: number;
  /** "self-test": pre-launch rehearsal challenge that can never produce an on-chain proof. */
  purpose?: "self-test";
}

export interface VitalSample {
  /** Unix milliseconds. */
  t: number;
  /** Heart rate in beats per minute. */
  bpm: number;
  /** Client-side spectral pulse quality (peak / mean in-band power). */
  q: number;
  /** Client-side fraction of skin-coloured pixels in the face region. */
  skin: number;
}

export interface AttestRequest {
  challengeId: string;
  walletAddress: string;
  /** Development only (IDENTITY_PROVIDER=dev). */
  subjectId?: string;
  samples?: VitalSample[];
}

export interface AttestationProof {
  proof: string;
  humanId: string;
  nonce: string;
  deadline: number;
  chainId: number;
  protocolContract: string;
  attestationSigner: string;
}

export type VitalCheckResult = { ok: true } | { ok: false; reason: string };

/** Minimal signer surface so a KMS/HSM-backed signer can replace ethers.Wallet. */
export interface MessageSigner {
  getAddress(): Promise<string>;
  signMessage(message: Uint8Array): Promise<string>;
}
