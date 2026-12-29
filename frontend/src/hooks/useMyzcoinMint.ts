import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { BrowserProvider, Contract, parseUnits } from "ethers";
import { TOKEN_DECIMALS, TOKEN_SYMBOL, type MyzcoinConfig } from "../config";
import { ERC20_ABI, PROTOCOL_ABI } from "../lib/abi";
import { describeError } from "../lib/errors";
import { notifyChainChanged, onChainChanged } from "../lib/events";
import { formatCountdown, formatMin } from "../lib/format";
import { estimateMaxMintable, secondsUntilNextTick, validateMintAmount, type UserState } from "../lib/mintMath";

export interface PartialMintPrompt {
  amount: bigint;
  forfeited: bigint;
  warning: string;
}

export interface UseMyzcoinMintOptions {
  provider: BrowserProvider | null;
  account: string | null;
  config: MyzcoinConfig;
  pollMs?: number;
  /** Must resolve true to proceed with a partial mint (unminted minutes are forfeited). */
  confirmPartialMint: (prompt: PartialMintPrompt) => boolean | Promise<boolean>;
}

interface ChainSnapshot {
  user: UserState;
  remainingSupply: bigint;
  balance: bigint;
  paused: boolean;
  pausedTotal: bigint;
  /** On-chain getMaxMintable at poll time; authoritative while paused. */
  chainMaxMintable: bigint;
  /** chain time minus local time, in seconds (sequencer clock vs device clock). */
  clockOffsetSec: number;
}

export function useMyzcoinMint(opts: UseMyzcoinMintOptions) {
  const { provider, account, config, pollMs = 15_000, confirmPartialMint } = opts;
  const [snapshot, setSnapshot] = useState<ChainSnapshot | null>(null);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [error, setError] = useState<string | null>(null);
  const [minting, setMinting] = useState(false);
  const [txHash, setTxHash] = useState<string | null>(null);
  const lastTick = useRef<number | null>(null);

  const refresh = useCallback(async () => {
    if (!provider || !account) return setSnapshot(null);
    const protocol = new Contract(config.protocolAddress, PROTOCOL_ABI, provider);
    const token = new Contract(config.tokenAddress, ERC20_ABI, provider);
    const [user, remainingSupply, balance, block, paused, pausedTotal, chainMaxMintable] = await Promise.all([
      protocol.users(account),
      protocol.remainingSupply(),
      token.balanceOf(account),
      provider.getBlock("latest"),
      protocol.paused(),
      protocol.pausedDurationTotal(),
      protocol.getMaxMintable(account),
    ]);
    setSnapshot({
      user: {
        activated: Boolean(user.activated),
        hasMintedFirst: Boolean(user.hasMintedFirst),
        lastMintTimestamp: BigInt(user.lastMintTimestamp),
        pausedSnapshotAtMint: BigInt(user.pausedSnapshotAtMint),
      },
      remainingSupply: BigInt(remainingSupply),
      balance: BigInt(balance),
      paused: Boolean(paused),
      pausedTotal: BigInt(pausedTotal),
      chainMaxMintable: BigInt(chainMaxMintable),
      clockOffsetSec: block ? block.timestamp - Date.now() / 1000 : 0,
    });
  }, [provider, account, config.protocolAddress, config.tokenAddress]);

  useEffect(() => {
    refresh().catch((e) => setError(describeError(e)));
    const id = setInterval(() => refresh().catch(() => {}), pollMs);
    const off = onChainChanged(() => void refresh().catch(() => {}));
    return () => {
      clearInterval(id);
      off();
    };
  }, [refresh, pollMs]);

  useEffect(() => {
    const id = setInterval(() => setNowMs(Date.now()), 1_000);
    return () => clearInterval(id);
  }, []);

  const derived = useMemo(() => {
    if (!snapshot) return null;
    const chainNow = nowMs / 1000 + snapshot.clockOffsetSec;
    const accrued = snapshot.paused
      ? snapshot.chainMaxMintable
      : estimateMaxMintable(snapshot.user, chainNow, snapshot.pausedTotal);
    const maxMintable = accrued < snapshot.remainingSupply ? accrued : snapshot.remainingSupply;
    const nextTick = secondsUntilNextTick(snapshot.user, chainNow, snapshot.pausedTotal, snapshot.paused);
    return { chainNow, maxMintable, nextTick };
  }, [snapshot, nowMs]);

  // Re-sync with the chain whenever a new 60s accrual tick lands.
  useEffect(() => {
    const tick = derived?.nextTick ?? null;
    if (tick !== null && lastTick.current !== null && tick > lastTick.current) refresh().catch(() => {});
    lastTick.current = tick;
  }, [derived?.nextTick, refresh]);

  const mint = useCallback(
    async (amountInput: string | bigint) => {
      setError(null);
      setTxHash(null);
      try {
        if (!provider || !account || !snapshot || !derived) throw new Error("Connect your wallet first.");
        if (!snapshot.user.activated) throw new Error("Wallet not activated");
        if (snapshot.paused) throw new Error("Protocol paused");
        const amount = typeof amountInput === "bigint" ? amountInput : parseUnits(amountInput || "0", TOKEN_DECIMALS);

        const check = validateMintAmount(amount, derived.maxMintable, snapshot.remainingSupply);
        if (!check.ok) throw new Error(check.error);
        if (check.partial && !(await confirmPartialMint({ amount, forfeited: check.forfeited, warning: check.warning }))) {
          return;
        }

        setMinting(true);
        const protocol = new Contract(config.protocolAddress, PROTOCOL_ABI, await provider.getSigner());
        const tx = await protocol.mintFromTime(amount);
        setTxHash(tx.hash);
        await tx.wait();
        notifyChainChanged();
      } catch (err) {
        setError(describeError(err));
      } finally {
        setMinting(false);
      }
    },
    [provider, account, snapshot, derived, config.protocolAddress, confirmPartialMint, refresh],
  );

  return {
    loading: snapshot === null,
    activated: snapshot?.user.activated ?? false,
    hasMintedFirst: snapshot?.user.hasMintedFirst ?? false,
    paused: snapshot?.paused ?? false,
    maxMintable: derived?.maxMintable ?? 0n,
    remainingSupply: snapshot?.remainingSupply ?? 0n,
    balance: snapshot?.balance ?? 0n,
    secondsUntilNextTick: derived?.nextTick ?? null,
    countdown: derived?.nextTick == null ? null : formatCountdown(derived.nextTick),
    labels: {
      balance: `${TOKEN_SYMBOL} Balance: ${formatMin(snapshot?.balance ?? 0n)}`,
      maxMintable: formatMin(derived?.maxMintable ?? 0n),
      remainingSupply: formatMin(snapshot?.remainingSupply ?? 0n),
    },
    minting,
    txHash,
    error,
    mint,
    refresh,
  };
}
