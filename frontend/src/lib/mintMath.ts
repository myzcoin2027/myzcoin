import { INITIAL_MINT_CAP, MINT_PER_MINUTE } from "../config";
import { formatMin } from "./format";

export interface UserState {
  activated: boolean;
  hasMintedFirst: boolean;
  lastMintTimestamp: bigint;
  /** Protocol pausedDurationTotal() snapshot taken at the last mint. */
  pausedSnapshotAtMint: bigint;
}

/** Unpaused seconds since the last mint, mirroring ChronoMinuteProtocol._activeSecondsSince. */
function activeSecondsSinceMint(user: UserState, chainNowSec: number, pausedTotal: bigint): bigint {
  const elapsed = BigInt(Math.max(0, Math.floor(chainNowSec))) - user.lastMintTimestamp;
  const active = elapsed - (pausedTotal - user.pausedSnapshotAtMint);
  return active > 0n ? active : 0n;
}

/**
 * Mirrors ChronoMinuteProtocol.getMaxMintable (before the MAX_SUPPLY check).
 * `pausedTotal` is pausedDurationTotal(); while paused, use the on-chain value instead (accrual is frozen).
 */
export function estimateMaxMintable(user: UserState, chainNowSec: number, pausedTotal: bigint): bigint {
  if (!user.activated) return 0n;
  if (!user.hasMintedFirst) return INITIAL_MINT_CAP;
  return (activeSecondsSinceMint(user, chainNowSec, pausedTotal) / 60n) * MINT_PER_MINUTE;
}

/** Seconds until the next +1 MIN accrual tick, or null when nothing accrues (inactive or paused). */
export function secondsUntilNextTick(
  user: UserState,
  chainNowSec: number,
  pausedTotal: bigint,
  paused = false,
): number | null {
  if (!user.activated || paused) return null;
  if (!user.hasMintedFirst) return 0;
  return 60 - Number(activeSecondsSinceMint(user, chainNowSec, pausedTotal) % 60n);
}

export type MintValidation =
  | { ok: true; partial: false }
  | { ok: true; partial: true; forfeited: bigint; warning: string }
  | { ok: false; error: string };

export function validateMintAmount(amount: bigint, maxMintable: bigint, remainingSupply: bigint): MintValidation {
  if (amount <= 0n) return { ok: false, error: "Enter an amount greater than 0 MIN" };
  if (amount > remainingSupply) {
    return { ok: false, error: `Only ${formatMin(remainingSupply)} remain before MAX_SUPPLY` };
  }
  if (amount > maxMintable) return { ok: false, error: `You can mint at most ${formatMin(maxMintable)} right now` };

  const ceiling = maxMintable < remainingSupply ? maxMintable : remainingSupply;
  if (amount < ceiling) {
    const forfeited = ceiling - amount;
    return {
      ok: true,
      partial: true,
      forfeited,
      warning:
        `You are minting ${formatMin(amount)} of ${formatMin(ceiling)} available. ` +
        `The remaining ${formatMin(forfeited)} will be forfeited — unminted minutes do not roll over.`,
    };
  }
  return { ok: true, partial: false };
}
