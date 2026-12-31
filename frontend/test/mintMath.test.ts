import { test } from "node:test";
import assert from "node:assert/strict";
import { estimateMaxMintable, secondsUntilNextTick, validateMintAmount } from "../src/lib/mintMath";
import { checkGasFunds, formatCountdown, formatMin, formatUsdt } from "../src/lib/format";

const MYZ = 10n ** 18n;
const base = { activated: true, hasMintedFirst: true, lastMintTimestamp: 1_000n, pausedSnapshotAtMint: 0n };

test("formats MYZ, USDT and MM:SS labels", () => {
  assert.equal(formatMin(60n * MYZ), "60 MYZ");
  assert.equal(formatMin(15n * MYZ / 10n), "1.5 MYZ");
  assert.equal(formatMin(2_617_488_000_000_000n * MYZ), "2,617,488,000,000,000 MYZ");
  assert.equal(formatUsdt(1_000_000n), "1 USDT");
  assert.equal(formatCountdown(75), "01:15");
  assert.equal(formatCountdown(0), "00:00");
});

test("mirrors the on-chain mint cap and countdown", () => {
  assert.equal(estimateMaxMintable({ ...base, activated: false }, 5_000, 0n), 0n);
  assert.equal(estimateMaxMintable({ ...base, hasMintedFirst: false }, 1_000, 0n), 60n * MYZ);
  assert.equal(estimateMaxMintable(base, 1_059, 0n), 0n);
  assert.equal(estimateMaxMintable(base, 1_060, 0n), MYZ);
  assert.equal(estimateMaxMintable(base, 1_000 + 5 * 60 + 30, 0n), 5n * MYZ);

  assert.equal(secondsUntilNextTick({ ...base, activated: false }, 1_000, 0n), null);
  assert.equal(secondsUntilNextTick({ ...base, hasMintedFirst: false }, 1_000, 0n), 0);
  assert.equal(secondsUntilNextTick(base, 1_000, 0n), 60);
  assert.equal(secondsUntilNextTick(base, 1_045, 0n), 15);
  assert.equal(secondsUntilNextTick(base, 1_060, 0n), 60);
});

test("excludes paused seconds from accrual and countdown", () => {
  // 10 minutes elapsed since last mint, 7.5 of them paused -> 2.5 active minutes.
  const user = { ...base, pausedSnapshotAtMint: 100n };
  assert.equal(estimateMaxMintable(user, 1_600, 100n + 450n), 2n * MYZ);
  assert.equal(secondsUntilNextTick(user, 1_600, 100n + 450n), 30);
  assert.equal(secondsUntilNextTick(user, 1_600, 100n + 450n, true), null);
});

test("validates mint amounts and warns before partial mints", () => {
  assert.deepEqual(validateMintAmount(0n, 5n * MYZ, 100n * MYZ), { ok: false, error: "Enter an amount greater than 0 MYZ" });
  assert.deepEqual(validateMintAmount(6n * MYZ, 5n * MYZ, 100n * MYZ), {
    ok: false,
    error: "You can mint at most 5 MYZ right now",
  });
  assert.deepEqual(validateMintAmount(3n * MYZ, 5n * MYZ, 2n * MYZ), {
    ok: false,
    error: "Only 2 MYZ remain before MAX_SUPPLY",
  });
  assert.deepEqual(validateMintAmount(5n * MYZ, 5n * MYZ, 100n * MYZ), { ok: true, partial: false });

  const partial = validateMintAmount(2n * MYZ, 5n * MYZ, 100n * MYZ);
  assert.ok(partial.ok && partial.partial);
  assert.equal(partial.forfeited, 3n * MYZ);
  assert.match(partial.warning, /minting 2 MYZ of 5 MYZ available.*remaining 3 MYZ will be forfeited/);

  // Remaining supply below accrued cap: minting all remaining supply is not a partial mint.
  assert.deepEqual(validateMintAmount(2n * MYZ, 5n * MYZ, 2n * MYZ), { ok: true, partial: false });
});

test("sanitizeAmountInput keeps only a decimal number", async () => {
  const { sanitizeAmountInput } = await import("../src/lib/format");
  assert.equal(sanitizeAmountInput("12abc"), "12");
  assert.equal(sanitizeAmountInput("-1e5"), "15");
  assert.equal(sanitizeAmountInput("1.2.3"), "1.23");
  assert.equal(sanitizeAmountInput("1,5"), "1.5");
  assert.equal(sanitizeAmountInput(".5"), "0.5");
  assert.equal(sanitizeAmountInput("1." + "1".repeat(20)), "1." + "1".repeat(18));
});

test("flags low ETH before activation so gas is not paid out of the 1 USDT0 fee", () => {
  const ETH = 10n ** 18n;
  assert.equal(checkGasFunds(ETH / 10_000n, 1_000_000n), "ok");
  assert.equal(checkGasFunds(4_500_000_000_000n, 1_000_000n), "insufficient");
  assert.equal(checkGasFunds(0n, 1_299_999n), "insufficient");
  assert.equal(checkGasFunds(0n, 1_300_000n), "low-eth");
});
