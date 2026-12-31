/** New Year 2027 theme: from launch (1 Jan 2027 00:00 UTC+7) until 2 Jan 2027 00:00 UTC+7, then the page reverts by itself. */
export const NEW_YEAR_2027_START_MS = Date.UTC(2026, 11, 31, 17);
export const NEW_YEAR_2027_END_MS = Date.UTC(2027, 0, 1, 17);

export function isNewYear2027(nowMs: number): boolean {
  return nowMs >= NEW_YEAR_2027_START_MS && nowMs < NEW_YEAR_2027_END_MS;
}
