import { test } from "node:test";
import assert from "node:assert/strict";
import { RppgEstimator, estimateBpm } from "../src/lib/rppg";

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
      if (r) readings.push(r.bpm);
      next = t + 500;
    }
  });
  assert.ok(readings.length >= 20);
  for (let i = 1; i < readings.length; i++) assert.ok(Math.abs(readings[i] - readings[i - 1]) <= 20);
  assert.ok(Math.abs(readings[readings.length - 1] - 68) <= 2);
});
