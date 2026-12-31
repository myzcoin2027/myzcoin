import { formatUnits } from "ethers";
import { FEE_WITH_TOKEN_GAS, MIN_GAS_ETH, TOKEN_DECIMALS, TOKEN_SYMBOL, USDT_DECIMALS } from "../config";

function groupThousands(value: string): string {
  const [int, frac] = value.split(".");
  const grouped = int.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  return frac && !/^0+$/.test(frac) ? `${grouped}.${frac.replace(/0+$/, "")}` : grouped;
}

/** 60000000000000000000n -> "60 MYZ" */
export function formatMin(wei: bigint, withSymbol = true): string {
  const s = groupThousands(formatUnits(wei, TOKEN_DECIMALS));
  return withSymbol ? `${s} ${TOKEN_SYMBOL}` : s;
}

/** 1000000n -> "1 USDT" */
export function formatUsdt(units: bigint): string {
  return `${groupThousands(formatUnits(units, USDT_DECIMALS))} USDT`;
}

/** 75 -> "01:15" */
export function formatCountdown(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  return `${String(Math.floor(s / 60)).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}`;
}

/** Keeps only digits and one decimal point (comma becomes a point; up to 18 decimals). */
export function sanitizeAmountInput(raw: string, decimals = TOKEN_DECIMALS): string {
  const cleaned = raw.replace(/,/g, ".").replace(/[^\d.]/g, "");
  const dot = cleaned.indexOf(".");
  if (dot < 0) return cleaned;
  const int = cleaned.slice(0, dot);
  const frac = cleaned.slice(dot + 1).replace(/\./g, "").slice(0, decimals);
  return `${int || "0"}.${frac}`;
}

export type GasFundsStatus = "ok" | "low-eth" | "insufficient";

/** ok: enough ETH for gas; low-eth: wallet would pay gas in USDT0 but can still afford it; insufficient: stop before activating. */
export function checkGasFunds(ethWei: bigint, usdtUnits: bigint): GasFundsStatus {
  if (ethWei >= MIN_GAS_ETH) return "ok";
  return usdtUnits >= FEE_WITH_TOKEN_GAS ? "low-eth" : "insufficient";
}
