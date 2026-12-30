import { test } from "node:test";
import assert from "node:assert/strict";
import { RppgEstimator, estimateBpm, skinFraction } from "../src/lib/rppg";

/** Camera-like green trace: pulse + slow lighting drift + noise, irregular ~30 fps timestamps. */
function trace(bpm: number, seconds: number, seed = 1) {
  let r = seed;
  const rand = () => ((r = (r * 16807) % 2147483647) / 2147483647) - 0.5;
  const times: number[] = [];
  const values: number[] = [];
  for (let t = 0; t < seconds * 1000; t += 33 + rand() * 6) {
    times.push(t);
    values.push(120 + 0.6 * Math.sin((2 * Math.PI * bpm * t) / 60000) + 4 * Math.sin(t / 3000) + 0.4 * rand());
  }
  return { times, values };
}

test("estimateBpm recovers the pulse frequency despite drift and noise", () => {
  for (const bpm of [55, 72, 110]) {
    const { times, values } = trace(bpm, 10, bpm);
    const est = estimateBpm(times, values)!;
    assert.ok(Math.abs(est.bpm - bpm) <= 2, `${bpm} -> ${est.bpm}`);
    assert.ok(est.quality > 3);
  }
  assert.equal(estimateBpm([0, 33], [1, 2]), null);
});

test("RppgEstimator smooths readings into backend-acceptable samples", () => {
  const { times, values } = trace(68, 20, 7);
  const est = new RppgEstimator();
  const readings: number[] = [];
  let next = 500;
  times.forEach((t, i) => {
    est.push(t, values[i]);
    if (t >= next) {
      const r = est.read();
      if (r?.ok) readings.push(r.bpm);
      next = t + 500;
    }
  });
  assert.ok(readings.length >= 20);
  for (let i = 1; i < readings.length; i++) assert.ok(Math.abs(readings[i] - readings[i - 1]) <= 20);
  assert.ok(Math.abs(readings[readings.length - 1] - 68) <= 2);
});

/** Runs a 20 s capture through the estimator and counts readings accepted as a pulse. */
function acceptedReadings(values: (t: number, rand: () => number) => number, skin: number, seed: number): number {
  let r = seed;
  const rand = () => ((r = (r * 16807) % 2147483647) / 2147483647) - 0.5;
  const est = new RppgEstimator();
  let next = 500;
  let ok = 0;
  for (let t = 0; t < 20_000; t += 33 + rand() * 6) {
    est.push(t, values(t, rand), skin);
    if (t >= next) {
      if (est.read()?.ok) ok++;
      next = t + 500;
    }
  }
  return ok;
}

test("no person in front of the camera: sensor noise and lighting drift are never accepted as a pulse", () => {
  // A capture needs RPPG_TARGET_SAMPLES (24) accepted readings; a rare noise reading must stay far below that.
  let worst = 0;
  for (let seed = 1; seed <= 100; seed++) {
    worst = Math.max(worst, acceptedReadings((t, rand) => 120 + 0.3 * (rand() + rand() + rand()) + 2 * Math.sin(t / 2500 + seed), 1, seed));
  }
  assert.ok(worst <= 4, `worst empty-scene session accepted ${worst} readings`);
});

test("a pulse in a non-skin scene (no face) is rejected; the same pulse on skin is accepted", () => {
  const pulse = (t: number, rand: () => number) => 120 + 0.6 * Math.sin((2 * Math.PI * 70 * t) / 60000) + 0.4 * rand();
  assert.equal(acceptedReadings(pulse, 0.1, 3), 0);
  assert.ok(acceptedReadings(pulse, 0.9, 3) >= 24);
});

test("skinFraction separates skin tones from grey/white/dark scenes", () => {
  const fill = (rgb: number[]) => Array.from({ length: 400 }, (_, i) => (i % 4 === 3 ? 255 : rgb[i % 4]));
  for (const tone of [[224, 172, 140], [198, 134, 66], [141, 85, 36], [255, 219, 172]]) assert.ok(skinFraction(fill(tone)) > 0.9, `${tone}`);
  for (const bg of [[200, 200, 200], [250, 250, 250], [10, 10, 10], [60, 90, 160], [80, 140, 70]]) assert.equal(skinFraction(fill(bg)), 0, `${bg}`);
});
