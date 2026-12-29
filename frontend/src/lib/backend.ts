export interface Challenge {
  challengeId: string;
  walletAddress: string;
  chainId: number;
  protocolContract: string;
  nonce: string;
  expiresAt: number;
  issuedAtMs: number;
}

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
  body: { challengeId: string; walletAddress: string; subjectId: string; samples: VitalSample[] },
) => post<Attestation>(`${backendUrl}/auth/attest`, body);
