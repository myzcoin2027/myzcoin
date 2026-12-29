/** Fired after any Myzcoin transaction so every panel re-reads chain state immediately. */
export const MYZCOIN_REFRESH_EVENT = "myzcoin:refresh";

export function notifyChainChanged(): void {
  if (typeof window !== "undefined") window.dispatchEvent(new Event(MYZCOIN_REFRESH_EVENT));
}

export function onChainChanged(cb: () => void): () => void {
  if (typeof window === "undefined") return () => undefined;
  window.addEventListener(MYZCOIN_REFRESH_EVENT, cb);
  return () => window.removeEventListener(MYZCOIN_REFRESH_EVENT, cb);
}
