/** Fired after any Mincoin transaction so every panel re-reads chain state immediately. */
export const MINCOIN_REFRESH_EVENT = "mincoin:refresh";

export function notifyChainChanged(): void {
  if (typeof window !== "undefined") window.dispatchEvent(new Event(MINCOIN_REFRESH_EVENT));
}

export function onChainChanged(cb: () => void): () => void {
  if (typeof window === "undefined") return () => undefined;
  window.addEventListener(MINCOIN_REFRESH_EVENT, cb);
  return () => window.removeEventListener(MINCOIN_REFRESH_EVENT, cb);
}
