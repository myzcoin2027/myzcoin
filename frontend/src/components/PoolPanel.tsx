import { useCallback, useEffect, useState } from "react";
import { Contract, parseUnits, type BrowserProvider } from "ethers";
import { TOKEN_DECIMALS, TOKEN_SYMBOL, type MyzcoinConfig } from "../config";
import { ERC20_ABI, PROTOCOL_ABI } from "../lib/abi";
import { describeError } from "../lib/errors";
import { formatMin, sanitizeAmountInput } from "../lib/format";
import { notifyChainChanged, onChainChanged } from "../lib/events";

/** Pool: deposit up to 1 MYZ per unpaused minute since the last deposit; withdraw any time (never paused). */
export function PoolPanel({ provider, account, config }: { provider: BrowserProvider; account: string; config: MyzcoinConfig }) {
  const [state, setState] = useState<{ pooled: bigint; depositable: bigint } | null>(null);
  const [amount, setAmount] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    const protocol = new Contract(config.protocolAddress, PROTOCOL_ABI, provider);
    const [user, depositable] = await Promise.all([protocol.users(account), protocol.getMaxDepositable(account)]);
    setState({ pooled: BigInt(user.poolBalance), depositable: BigInt(depositable) });
  }, [provider, account, config.protocolAddress]);

  useEffect(() => {
    refresh().catch(() => undefined);
    const id = setInterval(() => refresh().catch(() => undefined), 15_000);
    const off = onChainChanged(() => void refresh().catch(() => undefined));
    return () => {
      clearInterval(id);
      off();
    };
  }, [refresh]);

  const run = async (kind: "deposit" | "withdraw") => {
    setError(null);
    setBusy(true);
    try {
      const value = parseUnits(amount || "0", TOKEN_DECIMALS);
      if (value <= 0n) throw new Error("Enter an amount.");
      const signer = await provider.getSigner();
      const protocol = new Contract(config.protocolAddress, PROTOCOL_ABI, signer);
      const reader = new Contract(config.protocolAddress, PROTOCOL_ABI, provider);
      if (kind === "deposit") {
        const token = new Contract(config.tokenAddress, ERC20_ABI, signer);
        // Check on-chain limits before asking the wallet for any approval.
        const [user, depositable, balance] = await Promise.all([
          reader.users(account),
          reader.getMaxDepositable(account),
          token.balanceOf(account),
        ]);
        if (!user.activated) throw new Error("Activate your wallet before depositing.");
        if (value > BigInt(depositable)) throw new Error(`You can deposit at most ${formatMin(BigInt(depositable))} now.`);
        if (value > BigInt(balance)) throw new Error(`Your balance is ${formatMin(BigInt(balance))}.`);
        if ((await token.allowance(account, config.protocolAddress)) < value) {
          await (await token.approve(config.protocolAddress, value)).wait();
        }
        await (await protocol.deposit(value)).wait();
      } else {
        const user = await reader.users(account);
        if (value > BigInt(user.poolBalance)) throw new Error(`You have ${formatMin(BigInt(user.poolBalance))} in the pool.`);
        await (await protocol.withdraw(value)).wait();
      }
      setAmount("");
      notifyChainChanged();
    } catch (err) {
      setError(describeError(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="card">
      <h3>Pool</h3>
      <p>
        In pool: <b>{state ? formatMin(state.pooled) : "…"}</b> · Depositable now: {state ? formatMin(state.depositable) : "…"}
      </p>
      <div className="row">
        <input inputMode="decimal" pattern="[0-9]*[.]?[0-9]*" placeholder={`Amount (${TOKEN_SYMBOL})`} value={amount} onChange={(e) => setAmount(sanitizeAmountInput(e.target.value))} />
        <button onClick={() => run("deposit")} disabled={busy}>Deposit</button>
        <button onClick={() => run("withdraw")} disabled={busy}>Withdraw</button>
      </div>
      <small>Withdrawals are never paused.</small>
      {error && <p role="alert">{error}</p>}
    </section>
  );
}
