import { useState } from "react";
import type { BrowserProvider } from "ethers";
import { INITIAL_MINT_CAP, TOKEN_SYMBOL, type MyzcoinConfig } from "../config";
import { useMyzcoinActivation } from "../hooks/useMyzcoinActivation";
import { useMyzcoinMint } from "../hooks/useMyzcoinMint";
import { formatMin } from "../lib/format";
import type { Challenge, IdentityEvidence, VitalSample } from "../lib/backend";

export interface MyzcoinPanelProps {
  provider: BrowserProvider | null;
  account: string | null;
  config: MyzcoinConfig;
  verifyIdentity: (challenge: Challenge) => Promise<IdentityEvidence>;
  collectVitalSamples: (challenge: Challenge) => Promise<VitalSample[]>;
}

const STEP_LABELS: Record<string, string> = {
  checking: "Checking…",
  challenge: "Preparing…",
  identity: "Verify with World ID…",
  sampling: "Reading your pulse…",
  attesting: "Issuing human proof…",
  approving: "Approve 1 USDT in wallet…",
  activating: "Confirm activation in wallet…",
  done: "Activated",
};

export function MyzcoinPanel(props: MyzcoinPanelProps) {
  const activation = useMyzcoinActivation(props);
  const mint = useMyzcoinMint({
    ...props,
    confirmPartialMint: ({ warning }) => window.confirm(warning),
  });
  const [amount, setAmount] = useState("");

  return (
    <section>
      <h2>Your {TOKEN_SYMBOL}</h2>

      {mint.paused && (
        <p role="status">
          Paused: activation and minting are halted, and paused minutes do not accrue. Withdrawals and transfers still
          work.
        </p>
      )}

      {!mint.activated ? (
        <div>
          <p>
            Activate once for {activation.activationFeeLabel} and mint your first {formatMin(INITIAL_MINT_CAP)}. You
            will verify with World ID in World App (one human, one wallet) and a 20-second camera pulse check. No Orb
            needed: an Orb-verified World ID, an NFC passport scan or a selfie check all work.
          </p>
          <button onClick={activation.activate} disabled={!["idle", "error", "done"].includes(activation.step)}>
            {activation.step === "idle" || activation.step === "error" ? "Verify & Activate" : STEP_LABELS[activation.step]}
          </button>
          {activation.error && <p role="alert">{activation.error}</p>}
        </div>
      ) : (
        <div>
          <p>{mint.labels.balance}</p>
          <p>Mintable now: {mint.labels.maxMintable}</p>
          {mint.hasMintedFirst && mint.countdown && <p>Next +1 {TOKEN_SYMBOL} in {mint.countdown}</p>}
          <p>Remaining supply: {mint.labels.remainingSupply}</p>
          <input
            inputMode="decimal"
            placeholder={`Amount (${TOKEN_SYMBOL})`}
            value={amount}
            onChange={(e) => setAmount(e.target.value)}
          />
          <button onClick={() => mint.mint(amount)} disabled={mint.minting || mint.paused}>
            {mint.minting ? "Minting…" : `Mint ${TOKEN_SYMBOL}`}
          </button>
          <button onClick={() => mint.mint(mint.maxMintable)} disabled={mint.minting || mint.paused || mint.maxMintable === 0n}>
            Mint max ({mint.labels.maxMintable})
          </button>
          <p>
            <small>Unminted minutes do not roll over: minting less than the available amount forfeits the rest.</small>
          </p>
          {mint.error && <p role="alert">{mint.error}</p>}
        </div>
      )}
    </section>
  );
}
