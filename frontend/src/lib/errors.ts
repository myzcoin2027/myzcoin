const PAUSED_MESSAGE =
  "Mincoin is temporarily paused. Activation and minting are halted; withdrawals and transfers still work.";

const KNOWN_REVERTS: Record<string, string> = {
  EnforcedPause: PAUSED_MESSAGE,
  "Protocol paused": PAUSED_MESSAGE,
  "Not launched": "Mincoin activation opens on 1 Jan 2027 00:00 (UTC+7).",
  "Already activated": "This wallet is already activated.",
  "Human verification failed": "Human verification failed or the proof expired. Please verify again.",
  "Human already registered": "This human is already registered to another wallet.",
  "Wallet not activated": "Activate your wallet before minting MIN.",
  "Exceeds time-based mint cap": "Amount exceeds the MIN accrued so far.",
  "Exceeds protocol MAX_SUPPLY": "Amount exceeds the remaining MIN supply.",
  "Exceeds time-based deposit cap": "You can deposit up to 1 MIN per minute since your last deposit.",
  "Insufficient pool balance": "Amount exceeds your MIN in the pool.",
};

export function describeError(err: unknown): string {
  const e = err as { reason?: string; shortMessage?: string; message?: string; code?: string };
  if (e?.code === "ACTION_REJECTED") return "Transaction rejected in wallet.";
  const text = e?.reason ?? e?.shortMessage ?? e?.message ?? String(err);
  for (const [needle, friendly] of Object.entries(KNOWN_REVERTS)) if (text.includes(needle)) return friendly;
  return text;
}
