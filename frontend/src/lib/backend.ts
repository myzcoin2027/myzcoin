export interface Challenge {
  challengeId: string;
  walletAddress: string;
  chainId: number;
  protocolContract: string;
  nonce: string;
  expiresAt: number;
  issuedAtMs: number;
  /** What the client needs to start identity verification. */
  identity: IdentityContext;
}

export type IdentityContext =
  | {
      provider: "worldid";
      app_id: `app_${string}`;
      action: string;
      environment: "production" | "staging";
      /** The wallet address; the proof must be bound to it. */
      signal: string;
      /** Accepted World ID credentials, most preferred first (Orb, NFC passport, selfie). */
      credentials?: Array<"proof_of_human" | "passport" | "selfie">;
      rp_context: { rp_id: string; nonce: string; created_at: number; expires_at: number; signature: string };
    }
  | { provider: "dev" };

/** Identity evidence sent to /auth/attest: a World ID result, or a subject id on dev backends. */
export type IdentityEvidence = { worldId: unknown } | { subjectId: string };

export interface VitalSample {
  t: number;
  bpm: number;
}

export interface Attestation {
  proof: string;
  humanId: string;
  nonce: string;
  deadline: number;
  chainId: number;
  protocolContract: string;
  attestationSigner: string;
}

async function post<T>(url: string, body: unknown): Promise<T> {
  const res = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  const json = (await res.json().catch(() => ({}))) as T & { error?: string; reason?: string };
  if (!res.ok) throw new Error(json.reason ? `${json.error}: ${json.reason}` : (json.error ?? `HTTP ${res.status}`));
  return json;
}

export const requestChallenge = (backendUrl: string, walletAddress: string, chainId: number, protocolContract: string) =>
  post<Challenge>(`${backendUrl}/auth/challenge`, { walletAddress, chainId, protocolContract });

export const requestAttestation = (
  backendUrl: string,
  body: { challengeId: string; walletAddress: string; samples: VitalSample[] } & IdentityEvidence,
) => post<Attestation>(`${backendUrl}/auth/attest`, body);

export interface SelfTestResult {
  ok: boolean;
  vital: { ok: boolean; reason?: string };
  identity: { ok: boolean; reason?: string };
}

/** Pre-launch rehearsal: separate World ID action, nothing is signed or sent on-chain. */
export const requestSelfTestChallenge = (backendUrl: string, walletAddress: string) =>
  post<Challenge>(`${backendUrl}/auth/self-test/challenge`, { walletAddress });

export const requestSelfTest = (
  backendUrl: string,
  body: { challengeId: string; walletAddress: string; samples: VitalSample[] } & IdentityEvidence,
) => post<SelfTestResult>(`${backendUrl}/auth/self-test/attest`, body);
