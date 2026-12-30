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

const STEP_LABEL = { challenge: "Preparing…", identity: "Waiting for World ID…", sampling: "Reading pulse…", checking: "Checking…" };
type Step = keyof typeof STEP_LABEL | "idle";

/** Rehearses World ID + camera pulse check before launch. No payment, no proof, no on-chain transaction. */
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
        Rehearse World ID and the camera pulse check now. This test uses a separate World ID action, so it does not
        use up your one-time activation. No payment, nothing is sent on-chain.
      </p>
      <button onClick={run} disabled={step !== "idle"}>
        {step === "idle" ? "Test World ID + camera" : STEP_LABEL[step]}
      </button>
      {result && (() => {
        const alreadyPassed = !result.identity.ok && /max_verifications|already/i.test(result.identity.reason ?? "");
        const ready = (result.identity.ok || alreadyPassed) && result.vital.ok;
        return (
        <ul>
          <li>
            World ID:{" "}
            {result.identity.ok
              ? "✅ verified"
              : alreadyPassed
                ? "✅ already passed this test before (one test per person)"
                : `❌ ${result.identity.reason}`}
          </li>
          <li>Pulse check: {result.vital.ok ? "✅ passed" : `❌ ${result.vital.reason}`}</li>
          <li>{ready ? "All good — you are ready for launch." : "Please try again."}</li>
        </ul>
        );
      })()}
      {error && <p role="alert">{error}</p>}
    </section>
  );
}
