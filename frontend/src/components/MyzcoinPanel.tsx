import { useState } from "react";
import type { BrowserProvider } from "ethers";
import { INITIAL_MINT_CAP, TOKEN_SYMBOL, type MyzcoinConfig } from "../config";
import { useMyzcoinActivation } from "../hooks/useMyzcoinActivation";
import { useMyzcoinMint } from "../hooks/useMyzcoinMint";
import { formatMin, sanitizeAmountInput } from "../lib/format";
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
  challenge: "Connecting to server (can take up to 3 minutes)…",
  identity: "Preparing…",
  sampling: "Reading your pulse…",
  attesting: "Issuing human proof…",
  approving: "Approve the 1 USDT0 fee in wallet…",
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
            Activate once for {props.config.testnet ? activation.activationFeeLabel : "1 USDT0 on Arbitrum One"} and mint your first {formatMin(INITIAL_MINT_CAP)}. You
            will do a 20-second camera pulse heuristic (video never leaves your device; it is not an identity check). No ID, no sign-up, each wallet
            activates once. You also need a little ETH on {props.config.chainName} to pay network gas.
          </p>
          <button onClick={activation.activate} disabled={!["idle", "error", "done"].includes(activation.step)}>
            {activation.step === "idle" || activation.step === "error" ? "Verify & Activate" : STEP_LABELS[activation.step]}
          </button>
          {activation.gasWarning && <p role="status">{activation.gasWarning}</p>}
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
            pattern="[0-9]*[.]?[0-9]*"
            placeholder={`Amount (${TOKEN_SYMBOL})`}
            value={amount}
            onChange={(e) => setAmount(sanitizeAmountInput(e.target.value))}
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
