import type { VitalCheckResult, VitalSample } from "./types";

export interface VitalSignalRules {
  minSamples: number;
  maxSamples: number;
  minDurationMs: number;
  minIntervalMs: number;
  maxIntervalMs: number;
  /** Minimum std-dev of sampling intervals; perfectly periodic timing indicates synthetic data. */
  minIntervalJitterMs: number;
  minBpm: number;
  maxBpm: number;
  /** Minimum std-dev of BPM; a flat line is not a living human. */
  minBpmStdDev: number;
  /** Maximum std-dev of BPM; uniform random noise is not physiological. */
  maxBpmStdDev: number;
  /** Maximum beat-to-beat BPM change between consecutive samples. */
  maxBpmStep: number;
  /** Allowed client clock skew when comparing sample times to the challenge window. */
  clockSkewMs: number;
}

export const DEFAULT_VITAL_RULES: VitalSignalRules = {
  minSamples: 20,
  maxSamples: 600,
  minDurationMs: 10_000,
  minIntervalMs: 250,
  maxIntervalMs: 2_000,
  minIntervalJitterMs: 5,
  minBpm: 35,
  maxBpm: 220,
  minBpmStdDev: 0.5,
  maxBpmStdDev: 25,
  maxBpmStep: 20,
  clockSkewMs: 5_000,
};

function stdDev(values: number[]): number {
  const mean = values.reduce((a, b) => a + b, 0) / values.length;
  return Math.sqrt(values.reduce((acc, v) => acc + (v - mean) ** 2, 0) / values.length);
}

export class VitalSignalEngine {
  constructor(private readonly rules: VitalSignalRules = DEFAULT_VITAL_RULES) {}

  /** Validates sample timing/variance; samples must fall inside [windowStartMs, windowEndMs]. */
  check(samples: unknown, windowStartMs: number, windowEndMs: number): VitalCheckResult {
    const r = this.rules;
    if (!Array.isArray(samples)) return { ok: false, reason: "samples_not_array" };
    if (samples.length < r.minSamples) return { ok: false, reason: "too_few_samples" };
    if (samples.length > r.maxSamples) return { ok: false, reason: "too_many_samples" };

    const parsed: VitalSample[] = [];
    for (const s of samples) {
      if (
        typeof s !== "object" || s === null ||
        !Number.isFinite((s as VitalSample).t) || !Number.isFinite((s as VitalSample).bpm)
      ) {
        return { ok: false, reason: "malformed_sample" };
      }
      parsed.push({ t: (s as VitalSample).t, bpm: (s as VitalSample).bpm });
    }

    const first = parsed[0].t;
    const last = parsed[parsed.length - 1].t;
    if (first < windowStartMs - r.clockSkewMs || last > windowEndMs + r.clockSkewMs) {
      return { ok: false, reason: "samples_outside_challenge_window" };
    }
    if (last - first < r.minDurationMs) return { ok: false, reason: "capture_too_short" };

    const intervals: number[] = [];
    for (let i = 1; i < parsed.length; i++) {
      const dt = parsed[i].t - parsed[i - 1].t;
      if (dt < r.minIntervalMs || dt > r.maxIntervalMs) return { ok: false, reason: "irregular_sample_interval" };
      if (Math.abs(parsed[i].bpm - parsed[i - 1].bpm) > r.maxBpmStep) {
        return { ok: false, reason: "non_physiological_bpm_jump" };
      }
      intervals.push(dt);
    }
    if (stdDev(intervals) < r.minIntervalJitterMs) return { ok: false, reason: "synthetic_timing" };

    const bpms = parsed.map((s) => s.bpm);
    if (bpms.some((b) => b < r.minBpm || b > r.maxBpm)) return { ok: false, reason: "bpm_out_of_range" };
    const bpmSd = stdDev(bpms);
    if (bpmSd < r.minBpmStdDev) return { ok: false, reason: "flat_signal" };
    if (bpmSd > r.maxBpmStdDev) return { ok: false, reason: "noisy_signal" };

    return { ok: true };
  }
}
