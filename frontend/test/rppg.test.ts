import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { RppgEstimator, captureFraction, estimateBpm, roiRect, roiStats, skinFraction } from "../src/lib/rppg";

type Rgb = [number, number, number];
/** Skin-tone RGB with a blood-volume pulse (strongest in green), brightness/exposure drift and sensor noise. */
function skinRgb(t: number, rand: () => number, pulseAmp: number, bpm = 70, seed = 0): Rgb {
  const bright = 1 + 0.03 * Math.sin(t / 2500 + seed) + 0.01 * Math.sin(t / 700);
  const p = pulseAmp * Math.sin((2 * Math.PI * bpm * t) / 60000);
  return [160 * bright * (1 + 0.33 * p) + 0.3 * rand(), 115 * bright * (1 + 0.77 * p) + 0.3 * rand(), 97 * bright * (1 + 0.53 * p) + 0.3 * rand()];
}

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
  let r = 7;
  const rand = () => ((r = (r * 16807) % 2147483647) / 2147483647) - 0.5;
  const times: number[] = [];
  for (let t = 0; t < 20_000; t += 33 + rand() * 6) times.push(t);
  const est = new RppgEstimator();
  const readings: number[] = [];
  let next = 500;
  times.forEach((t) => {
    est.push(t, skinRgb(t, rand, 0.003, 68));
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
function acceptedReadings(values: (t: number, rand: () => number) => Rgb, skin: number, seed: number): number {
  let r = seed;
  const rand = () => ((r = (r * 16807) % 2147483647) / 2147483647) - 0.5;
  const est = new RppgEstimator();
  let next = 500;
  let ok = 0;
  for (let t = 0; t < 30_000; t += 33 + rand() * 6) {
    est.push(t, values(t, rand), skin);
    if (t >= next) {
      if (est.read()?.ok) ok++;
      next = t + 500;
    }
  }
  return ok;
}

test("no person in front of the camera: sensor noise and lighting drift are never accepted as a pulse", () => {
  // A capture needs RPPG_TARGET_SAMPLES (20) accepted readings; a rare noise reading must stay far below that.
  let worst = 0;
  for (let seed = 1; seed <= 100; seed++) {
    worst = Math.max(worst, acceptedReadings((t, rand) => skinRgb(t, rand, 0, 70, seed), 1, seed));
  }
  assert.ok(worst <= 4, `worst skin-coloured static scene accepted ${worst} readings`);
});

test("a pulse in a non-skin scene (no face) is rejected; the same pulse on skin is accepted", () => {
  const pulse = (t: number, rand: () => number) => skinRgb(t, rand, 0.003);
  assert.equal(acceptedReadings(pulse, 0.1, 3), 0);
  assert.ok(acceptedReadings(pulse, 0.9, 3) >= 20);
});

test("slow drift that peaks at the band edge (42 bpm) is never accepted", () => {
  const drift = (t: number, rand: () => number): Rgb => {
    const d = 0.01 * Math.sin((2 * Math.PI * 42 * t) / 60000);
    return [160 * (1 + d) + 0.3 * rand(), 115 * (1 + 1.6 * d) + 0.3 * rand(), 97 * (1 + 0.4 * d) + 0.3 * rand()];
  };
  assert.equal(acceptedReadings(drift, 0.9, 5), 0);
});

test("roiStats averages only skin pixels so background does not dilute the pulse", () => {
  const px: number[] = [];
  for (let i = 0; i < 100; i++) px.push(...(i < 60 ? [200, 140, 110, 255] : [30, 30, 30, 255]));
  const { rgb, skin } = roiStats(px);
  assert.equal(skin, 0.6);
  assert.deepEqual(rgb, [200, 140, 110]);
});

test("skinFraction separates skin tones from grey/white/dark scenes", () => {
  const fill = (rgb: number[]) => Array.from({ length: 400 }, (_, i) => (i % 4 === 3 ? 255 : rgb[i % 4]));
  for (const tone of [[224, 172, 140], [198, 134, 66], [141, 85, 36], [255, 219, 172]]) assert.ok(skinFraction(fill(tone)) > 0.9, `${tone}`);
  for (const bg of [[200, 200, 200], [250, 250, 250], [10, 10, 10], [60, 90, 160], [80, 140, 70]]) assert.equal(skinFraction(fill(bg)), 0, `${bg}`);
});

test("roiRect is a centred portrait face box on both laptop (landscape) and phone (portrait) cameras", () => {
  for (const [w, h] of [[640, 480], [1280, 720], [480, 640], [720, 1280]]) {
    const r = roiRect(w, h);
    assert.ok(r.h * h > r.w * w, `${w}x${h} not portrait`);
    assert.ok(Math.abs(r.x + r.w / 2 - 0.5) < 1e-9);
    assert.ok(r.x >= 0 && r.y >= 0 && r.x + r.w <= 1 && r.y + r.h <= 1);
    assert.ok(r.w * w >= w * 0.3, `${w}x${h} too narrow`);
  }
});

/** Replays a recorded debug trace ([ms, R, G, B] per frame) through the estimator; returns when 20 readings were accepted. */
function replay(file: string): { good: number; reached: number | null } {
  const { trace } = JSON.parse(readFileSync(new URL(`./fixtures/${file}`, import.meta.url), "utf8")) as { trace: number[][] };
  const est = new RppgEstimator();
  let next = 500;
  let good = 0;
  let reached: number | null = null;
  for (const [t, r, g, b] of trace) {
    if (r < 5) continue; // camera warm-up frames
    est.push(t, [r, g, b], 1);
    if (t >= next) {
      if (est.read()?.ok && ++good === 20) reached = t;
      next = t + 500;
    }
  }
  return { good, reached };
}

test("recorded MacBook captures: a real face reaches 20 pulse readings in ~30 s; a waved palm does not", () => {
  const face = replay("macbook-face.json");
  assert.ok(face.reached !== null && face.reached <= 32_000, `face reached 20 at ${face.reached}`);
  // Skin gate ignored here (skin=1): the spectral gates alone must reject the palm session.
  assert.ok(replay("macbook-palm.json").good < 10);
});

test("recorded Samsung S25+ (in-app webview, ~17 fps): a face passes; the back of a fist does not", () => {
  // The recording stops when the live capture hit 20 (~28 s); replay timing differs slightly.
  const face = replay("s25-face.json");
  assert.ok(face.good >= 18, `face accepted ${face.good}`);
  assert.ok(replay("s25-fist.json").good < 10);
});

test("progress ring reaches 100% only when every finish condition is met", () => {
  const p = (elapsedMs: number, good: number, spanMs: number) => ({ elapsedMs, good, spanMs, bpm: null, issue: null });
  assert.equal(captureFraction(p(0, 0, 0)), 0);
  assert.equal(captureFraction(p(15_000, 20, 9_500)), 0.75);
  assert.equal(captureFraction(p(20_000, 20, 9_500)), 0.95);
  assert.equal(captureFraction(p(25_000, 30, 15_000)), 1);
});
