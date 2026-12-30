import { test } from "node:test";
import assert from "node:assert/strict";
import { VitalSignalEngine } from "../src/vitalSignalEngine";
import { humanSamples } from "./helpers";

const engine = new VitalSignalEngine();
const start = 1_800_000_000_000;
const end = start + 60_000;

test("accepts a plausible human capture", () => {
  assert.deepEqual(engine.check(humanSamples(start), start, end), { ok: true });
});

test("rejects bot-like or malformed captures", () => {
  const good = humanSamples(start);
  const cases: Array<[unknown, string]> = [
    ["nope", "samples_not_array"],
    [good.slice(0, 5), "too_few_samples"],
    [good.map((s, i) => (i === 3 ? { t: s.t } : s)), "malformed_sample"],
    [good.map((s) => ({ ...s, bpm: 70 })), "flat_signal"],
    [good.map((s, i) => ({ ...s, t: start + i * 500 })), "synthetic_timing"],
    [good.map((s, i) => ({ ...s, bpm: i === 10 ? 150 : s.bpm })), "non_physiological_bpm_jump"],
    [good.map((s) => ({ ...s, bpm: s.bpm + 200 })), "bpm_out_of_range"],
    [good.map((s, i) => (i >= 10 ? { ...s, t: s.t + 16_000 } : s)), "irregular_sample_interval"],
    [good.map(({ q: _q, ...s }) => s), "malformed_sample"],
    [good.map((s, i) => (i === 7 ? { ...s, skin: 0.1 } : s)), "no_face_detected"],
    [good.map((s, i) => (i === 7 ? { ...s, q: 5 } : s)), "no_pulse_detected"],
    [humanSamples(start, 20).slice(0, 20).map((s, i) => ({ ...s, t: start + i * 400 + (i % 3) * 10 })), "capture_too_short"],
    [humanSamples(start - 120_000), "samples_outside_challenge_window"],
  ];
  for (const [samples, reason] of cases) {
    assert.deepEqual(engine.check(samples, start, end), { ok: false, reason }, reason);
  }
});
