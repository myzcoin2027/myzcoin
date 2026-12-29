import { useState } from "react";
import type { BrowserProvider } from "ethers";
import { INITIAL_MINT_CAP, TOKEN_NAME, TOKEN_SYMBOL, type MincoinConfig } from "../config";
import { useChronoActivation } from "../hooks/useChronoActivation";
import { useChronoMint } from "../hooks/useChronoMint";
import { formatMin } from "../lib/format";
import type { Challenge, VitalSample } from "../lib/backend";

export interface MincoinPanelProps {
  provider: BrowserProvider | null;
  account: string | null;
  config: MincoinConfig;
  collectVitalSamples: (challenge: Challenge) => Promise<VitalSample[]>;
  getSubjectId: () => Promise<string>;
}

export function MincoinPanel(props: MincoinPanelProps) {
  const activation = useChronoActivation(props);
  const mint = useChronoMint({
    ...props,
    confirmPartialMint: ({ warning }) => window.confirm(warning),
  });
  const [amount, setAmount] = useState("");

  return (
    <section>
      <h2>
        {TOKEN_NAME} ({TOKEN_SYMBOL}) — 1 minute = 1 {TOKEN_SYMBOL}
      </h2>

      {mint.paused && (
        <p role="status">
          Paused: activation and minting are halted, and paused minutes do not accrue. Withdrawals and transfers still
          work.
        </p>
      )}

      {!mint.activated ? (
        <div>
          <p>
            Activate once for {activation.activationFeeLabel} and mint your first {formatMin(INITIAL_MINT_CAP)}.
          </p>
          <button onClick={activation.activate} disabled={!["idle", "error", "done"].includes(activation.step)}>
            {activation.step === "idle" || activation.step === "error" ? "Verify & Activate" : activation.step}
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
