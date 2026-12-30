import type { VitalSample } from "../src/types";

/** Plausible resting heart-rate capture: ~500ms cadence with jitter, gentle BPM drift. */
export function humanSamples(startMs: number, count = 30): VitalSample[] {
  const samples: VitalSample[] = [];
  let t = startMs;
  for (let i = 0; i < count; i++) {
    samples.push({ t, bpm: 72 + 3 * Math.sin(i / 3) + (i % 2 ? 0.4 : -0.4), q: 11.5, skin: 0.8 });
    t += 500 + ((i * 37) % 23) - 11;
  }
  return samples;
}
