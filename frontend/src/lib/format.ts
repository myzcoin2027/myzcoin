import { formatUnits } from "ethers";
import { TOKEN_DECIMALS, TOKEN_SYMBOL, USDT_DECIMALS } from "../config";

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
