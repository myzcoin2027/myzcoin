import { useState } from "react";
import {
  requestSelfTest,
  requestSelfTestChallenge,
  type Challenge,
  type IdentityEvidence,
  type SelfTestResult,
  type VitalSample,
} from "../lib/backend";

interface Props {
  account: string;
  backendUrl: string;
  verifyIdentity: (challenge: Challenge) => Promise<IdentityEvidence>;
  collectVitalSamples: (challenge: Challenge) => Promise<VitalSample[]>;
}

const STEP_LABEL = { challenge: "Connecting to server (can take up to 3 minutes)…", identity: "Preparing…", sampling: "Reading pulse…", checking: "Checking…" };
type Step = keyof typeof STEP_LABEL | "idle";

/** Rehearses the camera pulse heuristic before launch. No payment, no proof, no on-chain transaction. */
export function SelfTestPanel({ account, backendUrl, verifyIdentity, collectVitalSamples }: Props) {
  const [step, setStep] = useState<Step>("idle");
  const [result, setResult] = useState<SelfTestResult | null>(null);
  const [error, setError] = useState<string | null>(null);

  const run = async () => {
    setResult(null);
    setError(null);
    try {
      setStep("challenge");
      const challenge = await requestSelfTestChallenge(backendUrl, account);
      setStep("identity");
      const identity = await verifyIdentity(challenge);
      setStep("sampling");
      const samples = await collectVitalSamples(challenge);
      setStep("checking");
      setResult(await requestSelfTest(backendUrl, { challengeId: challenge.challengeId, walletAddress: account, samples, ...identity }));
    } catch (err) {
      const msg = (err as Error).message;
      setError(msg === "self_test_disabled" ? "Pre-launch test is not enabled on this server." : msg);
    } finally {
      setStep("idle");
    }
  };

  return (
    <section className="card">
      <h2>Try it before launch</h2>
      <p>
        Rehearse the camera pulse heuristic now. It does not use up your one-time activation. No payment, nothing is sent
        on-chain.
      </p>
      <button onClick={run} disabled={step !== "idle"}>
        {step === "idle" ? "Test camera pulse heuristic" : STEP_LABEL[step]}
      </button>
      {result && (
        <ul>
          <li>Pulse check: {result.vital.ok ? "✅ passed" : `❌ ${result.vital.reason}`}</li>
          <li>{result.ok ? "All good — you are ready for launch." : "Please try again."}</li>
        </ul>
      )}
      {error && <p role="alert">{error}</p>}
    </section>
  );
}
