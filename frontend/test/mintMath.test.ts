import { test } from "node:test";
import assert from "node:assert/strict";
import { estimateMaxMintable, secondsUntilNextTick, validateMintAmount } from "../src/lib/mintMath";
import { formatCountdown, formatMin, formatUsdt } from "../src/lib/format";

const MIN = 10n ** 18n;
const base = { activated: true, hasMintedFirst: true, lastMintTimestamp: 1_000n, pausedSnapshotAtMint: 0n };

test("formats MIN, USDT and MM:SS labels", () => {
  assert.equal(formatMin(60n * MIN), "60 MIN");
  assert.equal(formatMin(15n * MIN / 10n), "1.5 MIN");
  assert.equal(formatMin(2_617_488_000_000_000n * MIN), "2,617,488,000,000,000 MIN");
  assert.equal(formatUsdt(1_000_000n), "1 USDT");
  assert.equal(formatCountdown(75), "01:15");
  assert.equal(formatCountdown(0), "00:00");
});

test("mirrors the on-chain mint cap and countdown", () => {
  assert.equal(estimateMaxMintable({ ...base, activated: false }, 5_000, 0n), 0n);
  assert.equal(estimateMaxMintable({ ...base, hasMintedFirst: false }, 1_000, 0n), 60n * MIN);
  assert.equal(estimateMaxMintable(base, 1_059, 0n), 0n);
  assert.equal(estimateMaxMintable(base, 1_060, 0n), MIN);
  assert.equal(estimateMaxMintable(base, 1_000 + 5 * 60 + 30, 0n), 5n * MIN);

  assert.equal(secondsUntilNextTick({ ...base, activated: false }, 1_000, 0n), null);
  assert.equal(secondsUntilNextTick({ ...base, hasMintedFirst: false }, 1_000, 0n), 0);
  assert.equal(secondsUntilNextTick(base, 1_000, 0n), 60);
  assert.equal(secondsUntilNextTick(base, 1_045, 0n), 15);
  assert.equal(secondsUntilNextTick(base, 1_060, 0n), 60);
});

test("excludes paused seconds from accrual and countdown", () => {
  // 10 minutes elapsed since last mint, 7.5 of them paused -> 2.5 active minutes.
  const user = { ...base, pausedSnapshotAtMint: 100n };
  assert.equal(estimateMaxMintable(user, 1_600, 100n + 450n), 2n * MIN);
  assert.equal(secondsUntilNextTick(user, 1_600, 100n + 450n), 30);
  assert.equal(secondsUntilNextTick(user, 1_600, 100n + 450n, true), null);
});

test("validates mint amounts and warns before partial mints", () => {
  assert.deepEqual(validateMintAmount(0n, 5n * MIN, 100n * MIN), { ok: false, error: "Enter an amount greater than 0 MIN" });
  assert.deepEqual(validateMintAmount(6n * MIN, 5n * MIN, 100n * MIN), {
    ok: false,
    error: "You can mint at most 5 MIN right now",
  });
  assert.deepEqual(validateMintAmount(3n * MIN, 5n * MIN, 2n * MIN), {
    ok: false,
    error: "Only 2 MIN remain before MAX_SUPPLY",
  });
  assert.deepEqual(validateMintAmount(5n * MIN, 5n * MIN, 100n * MIN), { ok: true, partial: false });

  const partial = validateMintAmount(2n * MIN, 5n * MIN, 100n * MIN);
  assert.ok(partial.ok && partial.partial);
  assert.equal(partial.forfeited, 3n * MIN);
  assert.match(partial.warning, /minting 2 MIN of 5 MIN available.*remaining 3 MIN will be forfeited/);

  // Remaining supply below accrued cap: minting all remaining supply is not a partial mint.
  assert.deepEqual(validateMintAmount(2n * MIN, 5n * MIN, 2n * MIN), { ok: true, partial: false });
});
