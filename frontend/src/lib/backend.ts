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

/** The backend binds each activation to the wallet itself ("wallet"); testnet backends may use "dev". */
export type IdentityContext = { provider: "wallet" } | { provider: "dev" };

/** Extra identity fields sent to /auth/attest: nothing for "wallet", a subject id on dev backends. */
export type IdentityEvidence = { subjectId?: string };

export interface VitalSample {
  t: number;
  bpm: number;
  /** Spectral pulse quality of the reading. */
  q: number;
  /** Fraction of skin-coloured pixels in the face region. */
  skin: number;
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

/** Pre-launch rehearsal of the camera pulse check: nothing is signed or sent on-chain. */
export const requestSelfTestChallenge = (backendUrl: string, walletAddress: string) =>
  post<Challenge>(`${backendUrl}/auth/self-test/challenge`, { walletAddress });

export const requestSelfTest = (
  backendUrl: string,
  body: { challengeId: string; walletAddress: string; samples: VitalSample[] } & IdentityEvidence,
) => post<SelfTestResult>(`${backendUrl}/auth/self-test/attest`, body);
