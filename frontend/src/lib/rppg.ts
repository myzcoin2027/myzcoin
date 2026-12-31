/**
 * Remote photoplethysmography (rPPG): estimates heart rate from tiny skin-colour changes in a camera feed.
 * This is a liveness heuristic computed on the client; it is not a uniqueness guarantee and can be spoofed.
 */
import type { VitalSample } from "./backend";

export const RPPG_MIN_BPM = 42;
export const RPPG_MAX_BPM = 180;
const RESAMPLE_HZ = 30;
/**
 * Minimum spectral peak quality (peak power / mean in-band power) for a reading to count as a pulse.
 * Measured on the POS signal over a 12 s window: camera noise with no pulse scores ~3-9; a visible pulse ~10-15 (real MacBook face: 7-13).
 */
export const RPPG_MIN_QUALITY = 9;
/** Minimum fraction of skin-coloured pixels in the face region (rejects empty scenes, ceilings, tables; measured ≤0.28 with no face). */
export const RPPG_MIN_SKIN = 0.35;
/** Consecutive raw estimates of a real pulse stay close; noise peaks jump around the band. */
const RPPG_MAX_RAW_STEP_BPM = 10;

/** Fraction of RGBA pixels that look like skin (YCbCr chroma rule, excluding very dark/blown-out pixels). */
export function skinFraction(px: ArrayLike<number>): number {
  let skin = 0;
  let n = 0;
  for (let i = 0; i + 2 < px.length; i += 4) {
    n++;
    if (isSkin(px[i], px[i + 1], px[i + 2])) skin++;
  }
  return n ? skin / n : 0;
}

/** YCbCr skin test for one pixel. */
function isSkin(r: number, g: number, b: number): boolean {
  const y = 0.299 * r + 0.587 * g + 0.114 * b;
  if (y < 40 || y > 245) return false;
  const cb = 128 - 0.168736 * r - 0.331264 * g + 0.5 * b;
  const cr = 128 + 0.5 * r - 0.418688 * g - 0.081312 * b;
  return cb >= 77 && cb <= 127 && cr >= 133 && cr <= 173;
}

/**
 * Mean RGB over skin pixels only (background/hair/eyes add noise but no pulse), plus the skin fraction.
 * Falls back to all pixels when too few skin pixels are present.
 */
export function roiStats(px: ArrayLike<number>): { rgb: [number, number, number]; skin: number } {
  let sr = 0, sg = 0, sb = 0, ns = 0;
  let ar = 0, ag = 0, ab = 0, n = 0;
  for (let i = 0; i + 2 < px.length; i += 4) {
    const r = px[i];
    const g = px[i + 1];
    const b = px[i + 2];
    ar += r; ag += g; ab += b; n++;
    if (isSkin(r, g, b)) {
      sr += r; sg += g; sb += b; ns++;
    }
  }
  if (!n) return { rgb: [0, 0, 0], skin: 0 };
  const skin = ns / n;
  if (ns < Math.max(20, n * 0.05)) return { rgb: [ar / n, ag / n, ab / n], skin };
  return { rgb: [sr / ns, sg / ns, sb / ns], skin };
}

/** Linear resample of (t ms, v) onto a uniform grid. */
export function resample(times: number[], values: number[], hz = RESAMPLE_HZ): number[] {
  if (times.length < 2) return [];
  const step = 1000 / hz;
  const out: number[] = [];
  let j = 0;
  for (let t = times[0]; t <= times[times.length - 1]; t += step) {
    while (j < times.length - 2 && times[j + 1] < t) j++;
    const span = times[j + 1] - times[j] || 1;
    const a = (t - times[j]) / span;
    out.push(values[j] * (1 - a) + values[j + 1] * a);
  }
  return out;
}

/** Removes slow lighting drift with a centred moving average (~1 s), then normalises. */
export function detrend(signal: number[], window = RESAMPLE_HZ): number[] {
  const half = Math.floor(window / 2);
  const out = signal.map((v, i) => {
    const lo = Math.max(0, i - half);
    const hi = Math.min(signal.length, i + half + 1);
    let sum = 0;
    for (let k = lo; k < hi; k++) sum += signal[k];
    return v - sum / (hi - lo);
  });
  const sd = Math.sqrt(out.reduce((a, v) => a + v * v, 0) / Math.max(1, out.length)) || 1;
  return out.map((v) => v / sd);
}

/** Peaks this close to the band edges are lighting drift / exposure steps, not a pulse. */
const RPPG_EDGE_BPM = 3;

/** Dominant frequency of a uniformly sampled (RESAMPLE_HZ) signal in the heart-rate band. */
export function spectralPeak(signal: number[]): { bpm: number; quality: number } | null {
  const x = detrend(signal);
  if (x.length < RESAMPLE_HZ * 4) return null;
  let best = { bpm: 0, power: 0 };
  let total = 0;
  let bins = 0;
  for (let bpm = RPPG_MIN_BPM; bpm <= RPPG_MAX_BPM; bpm += 0.5) {
    const w = (2 * Math.PI * (bpm / 60)) / RESAMPLE_HZ;
    let re = 0;
    let im = 0;
    for (let n = 0; n < x.length; n++) {
      // Hann window limits spectral leakage from the window edges.
      const h = 0.5 - 0.5 * Math.cos((2 * Math.PI * n) / (x.length - 1));
      re += x[n] * h * Math.cos(w * n);
      im -= x[n] * h * Math.sin(w * n);
    }
    const power = re * re + im * im;
    total += power;
    bins++;
    if (power > best.power) best = { bpm, power };
  }
  if (!best.power) return null;
  return { bpm: best.bpm, quality: best.power / (total / bins) };
}

/** Dominant frequency of a single-channel trace with irregular timestamps. */
export function estimateBpm(times: number[], values: number[]): { bpm: number; quality: number } | null {
  return spectralPeak(resample(times, values));
}

/**
 * POS (plane-orthogonal-to-skin, Wang et al. 2017): projects temporally normalised RGB onto a plane
 * orthogonal to the skin tone, cancelling brightness/specular changes that dominate a single colour channel.
 * Inputs are uniformly sampled channel means; output is the pulse signal, same length.
 */
export function posSignal(r: number[], g: number[], b: number[], windowLen = Math.round(RESAMPLE_HZ * 1.6)): number[] {
  const n = Math.min(r.length, g.length, b.length);
  const h = new Array<number>(n).fill(0);
  if (n < windowLen) return h;
  for (let start = 0; start + windowLen <= n; start++) {
    let mr = 0, mg = 0, mb = 0;
    for (let k = start; k < start + windowLen; k++) {
      mr += r[k]; mg += g[k]; mb += b[k];
    }
    mr = mr / windowLen || 1;
    mg = mg / windowLen || 1;
    mb = mb / windowLen || 1;
    const s1: number[] = [];
    const s2: number[] = [];
    for (let k = start; k < start + windowLen; k++) {
      const cr = r[k] / mr;
      const cg = g[k] / mg;
      const cb = b[k] / mb;
      s1.push(cg - cb);
      s2.push(cg + cb - 2 * cr);
    }
    const sd = (v: number[]) => {
      const m = v.reduce((a, x) => a + x, 0) / v.length;
      return Math.sqrt(v.reduce((a, x) => a + (x - m) * (x - m), 0) / v.length);
    };
    const alpha = sd(s1) / (sd(s2) || 1e-9);
    const p = s1.map((v, i) => v + alpha * s2[i]);
    const pm = p.reduce((a, x) => a + x, 0) / p.length;
    for (let i = 0; i < windowLen; i++) h[start + i] += p[i] - pm;
  }
  return h;
}

export interface RppgReading {
  /** Smoothed BPM (only meaningful when `ok`). */
  bpm: number;
  quality: number;
  /** Mean skin fraction over the window. */
  skin: number;
  /** True only when a face is in view and a stable pulse is detected. */
  ok: boolean;
  /** Unsmoothed spectral peak of this window. */
  raw: number;
  /** Raw peak within RPPG_MAX_RAW_STEP_BPM of the previous one. */
  stable: boolean;
  /** Peak sits on a band edge (drift), never accepted. */
  edge: boolean;
}

/** Rolling estimator: feed skin RGB means per frame, read a gated, smoothed BPM every ~500 ms. */
export class RppgEstimator {
  private readonly times: number[] = [];
  private readonly rgbs: [number, number, number][] = [];
  private readonly skins: number[] = [];
  private smoothed: number | null = null;
  private lastRaw: number | null = null;

  constructor(private readonly windowMs = 12_000) {}

  /** `rgb` is the mean colour of the skin pixels in the face region; `skin` its skin fraction. */
  push(tMs: number, rgb: [number, number, number], skin = 1): void {
    this.times.push(tMs);
    this.rgbs.push(rgb);
    this.skins.push(skin);
    while (this.times.length && tMs - this.times[0] > this.windowMs) {
      this.times.shift();
      this.rgbs.shift();
      this.skins.shift();
    }
  }

  /** Null until 5 s of signal; otherwise a reading whose `ok` says whether it counts as a pulse. */
  read(): RppgReading | null {
    if (!this.times.length || this.times[this.times.length - 1] - this.times[0] < 5_000) return null;
    const ch = (i: number) => resample(this.times, this.rgbs.map((c) => c[i]));
    const est = spectralPeak(posSignal(ch(0), ch(1), ch(2)));
    if (!est) return null;
    const skin = this.skins.reduce((a, v) => a + v, 0) / this.skins.length;
    const edge = est.bpm < RPPG_MIN_BPM + RPPG_EDGE_BPM || est.bpm > RPPG_MAX_BPM - RPPG_EDGE_BPM;
    const stable = this.lastRaw !== null && Math.abs(est.bpm - this.lastRaw) <= RPPG_MAX_RAW_STEP_BPM;
    this.lastRaw = est.bpm;
    const ok = stable && !edge && est.quality >= RPPG_MIN_QUALITY && skin >= RPPG_MIN_SKIN;
    const base = { quality: est.quality, skin, raw: est.bpm, stable, edge };
    if (!ok) {
      this.smoothed = null;
      return { ...base, bpm: est.bpm, ok: false };
    }
    if (this.smoothed === null) this.smoothed = est.bpm;
    else {
      // Physiological heart rate does not jump between consecutive 0.5 s readings.
      const step = Math.max(-8, Math.min(8, est.bpm - this.smoothed));
      this.smoothed += 0.4 * step;
    }
    return { ...base, bpm: Math.round(this.smoothed * 10) / 10, ok: true };
  }
}

/**
 * Analysed face region as fractions of the frame: a portrait 3:4 box (forehead to chin) centred slightly above the
 * middle, sized from the frame height so it stays portrait on landscape (laptop) and portrait (phone) cameras.
 * Horizontally centred, so it is the same on the mirrored preview.
 */
export function roiRect(videoW: number, videoH: number): { x: number; y: number; w: number; h: number } {
  if (!videoW || !videoH) return { x: 0.29, y: 0.075, w: 0.42, h: 0.75 };
  const hPx = videoH * 0.75;
  const wPx = Math.min(videoW * 0.8, hPx * 0.75);
  const w = wPx / videoW;
  const h = hPx / videoH;
  return { x: (1 - w) / 2, y: Math.max(0, 0.45 - h / 2), w, h };
}

/** Pulse samples needed before the capture can finish. */
export const RPPG_TARGET_SAMPLES = 20;
/** Minimum capture time. */
export const RPPG_MIN_DURATION_MS = 20_000;
/** Accepted samples must span at least this long. */
export const RPPG_MIN_SPAN_MS = 10_000;

export interface CaptureProgress {
  elapsedMs: number;
  /** Accepted pulse samples so far, out of RPPG_TARGET_SAMPLES. */
  good: number;
  /** Time between the first and latest accepted sample. */
  spanMs: number;
  bpm: number | null;
  /** Why the latest reading was rejected, if it was. */
  issue: "no_face" | "no_pulse" | null;
}

/**
 * Share of the capture completed, 0..1. Reaches 1 only when every finish condition is met
 * (enough samples, minimum duration, minimum sample span), so a full ring means the check is done.
 */
export function captureFraction(p: CaptureProgress, durationMs = RPPG_MIN_DURATION_MS): number {
  return Math.max(0, Math.min(1, p.good / RPPG_TARGET_SAMPLES, p.elapsedMs / durationMs, p.spanMs / RPPG_MIN_SPAN_MS));
}

/** Diagnostics emitted every ~500 ms when `onDebug` is set (for on-screen debugging / recorded test logs). */
export interface RppgDebug {
  /** ms since capture start. */
  t: number;
  fps: number;
  videoW: number;
  videoH: number;
  /** Mean R, G, B of the skin pixels in the analysed region (latest frame). */
  rgb: [number, number, number];
  /** Skin fraction of the latest frame. */
  skin: number;
  /** Mean skin fraction over the estimator window (gate uses this). */
  skinAvg: number | null;
  quality: number | null;
  rawBpm: number | null;
  stable: boolean | null;
  edge: boolean | null;
  ok: boolean;
  good: number;
  /** Every analysed frame so far: [ms since start, R, G, B] (for offline calibration). */
  trace: [number, number, number, number][];
  /** The analysed region (forehead/cheek band) as drawn this frame. */
  roi: HTMLCanvasElement;
}

export interface CaptureOptions {
  video: HTMLVideoElement;
  /** Minimum capture time; capture continues (up to `maxDurationMs`) until enough pulse samples are collected. */
  durationMs?: number;
  maxDurationMs?: number;
  onProgress?: (p: CaptureProgress) => void;
  onDebug?: (d: RppgDebug) => void;
  signal?: AbortSignal;
}

/**
 * Opens the front camera, samples the centre-forehead region for `durationMs`, and returns vital samples
 * (~every 500 ms) for the backend's VitalSignalEngine. Frames never leave the device.
 */
export async function captureVitalSamples(opts: CaptureOptions): Promise<VitalSample[]> {
  const { video, durationMs = RPPG_MIN_DURATION_MS, maxDurationMs = 60_000, onProgress, onDebug, signal } = opts;
  if (!navigator.mediaDevices?.getUserMedia) throw new Error("Camera is not available in this browser.");
  const stream = await navigator.mediaDevices.getUserMedia({
    video: { facingMode: "user", width: { ideal: 640 }, height: { ideal: 480 }, frameRate: { ideal: 30 } },
    audio: false,
  });
  const canvas = document.createElement("canvas");
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) throw new Error("Canvas is not available.");
  const estimator = new RppgEstimator();
  const samples: VitalSample[] = [];
  const trace: [number, number, number, number][] | undefined = onDebug ? [] : undefined;

  try {
    video.srcObject = stream;
    video.muted = true;
    video.playsInline = true;
    await video.play();

    const start = Date.now();
    let nextSample = start + 500;
    let frames = 0;
    let fpsSince = start;
    let fps = 0;
    let lastRgb: [number, number, number] = [0, 0, 0];
    let lastSkin = 0;
    let span = 0;
    await new Promise<void>((resolve, reject) => {
      const frame = () => {
        if (signal?.aborted) return reject(new Error("Vital capture cancelled."));
        if (document.hidden) return reject(new Error("Keep this tab open and visible during the pulse check."));
        const now = Date.now();
        const w = video.videoWidth;
        const h = video.videoHeight;
        if (w && h) {
          const rect = roiRect(w, h);
          const sw = Math.floor(w * rect.w);
          const sh = Math.floor(h * rect.h);
          canvas.width = sw;
          canvas.height = sh;
          ctx.drawImage(video, Math.floor(w * rect.x), Math.floor(h * rect.y), sw, sh, 0, 0, sw, sh);
          const px = ctx.getImageData(0, 0, sw, sh).data;
          const roi = roiStats(px);
          lastRgb = roi.rgb;
          lastSkin = roi.skin;
          estimator.push(now, roi.rgb, roi.skin);
          trace?.push([now - start, ...roi.rgb.map((v) => Math.round(v * 100) / 100)] as [number, number, number, number]);
          frames++;
        }
        if (now >= nextSample) {
          const est = estimator.read();
          const ok = Boolean(est?.ok && est.bpm >= 35 && est.bpm <= 220);
          if (est && ok) {
            samples.push({ t: now, bpm: est.bpm, q: Math.round(est.quality * 100) / 100, skin: Math.round(est.skin * 100) / 100 });
          }
          span = samples.length ? samples[samples.length - 1].t - samples[0].t : 0;
          if (now - fpsSince >= 1000) {
            fps = (frames * 1000) / (now - fpsSince);
            frames = 0;
            fpsSince = now;
          }
          onDebug?.({
            t: now - start,
            fps: Math.round(fps * 10) / 10,
            videoW: w,
            videoH: h,
            rgb: lastRgb.map((v) => Math.round(v * 10) / 10) as [number, number, number],
            skin: Math.round(lastSkin * 100) / 100,
            skinAvg: est ? Math.round(est.skin * 100) / 100 : null,
            quality: est ? Math.round(est.quality * 100) / 100 : null,
            rawBpm: est?.raw ?? null,
            stable: est?.stable ?? null,
            edge: est?.edge ?? null,
            ok,
            good: samples.length,
            roi: canvas,
            trace: trace ?? [],
          });
          onProgress?.({
            elapsedMs: now - start,
            good: samples.length,
            spanMs: span,
            bpm: ok ? est!.bpm : null,
            issue: !est || ok ? null : est.skin < RPPG_MIN_SKIN ? "no_face" : "no_pulse",
          });
          nextSample = now + 450 + Math.random() * 100;
        }
        if (now - start >= durationMs && samples.length >= RPPG_TARGET_SAMPLES && span >= RPPG_MIN_SPAN_MS) return resolve();
        if (now - start >= maxDurationMs) return resolve();
        // Timer (not requestAnimationFrame) so a covered window keeps sampling at ~30 fps.
        setTimeout(frame, 33);
      };
      setTimeout(frame, 0);
    });
  } finally {
    stream.getTracks().forEach((t) => t.stop());
    video.srcObject = null;
  }
  if (samples.length < RPPG_TARGET_SAMPLES) {
    throw new Error("No pulse detected. Fill the frame with your face in good light, keep still, and try again.");
  }
  return samples;
}
