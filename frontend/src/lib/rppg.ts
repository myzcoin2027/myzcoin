/**
 * Remote photoplethysmography (rPPG): estimates heart rate from tiny skin-colour changes in a camera feed.
 * This is a liveness heuristic computed on the client; it is not a uniqueness guarantee and can be spoofed.
 */
import type { VitalSample } from "./backend";

export const RPPG_MIN_BPM = 42;
export const RPPG_MAX_BPM = 180;
const RESAMPLE_HZ = 30;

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

/**
 * Dominant frequency in the heart-rate band via a direct DFT scan.
 * Returns bpm and a quality score (peak power / mean in-band power).
 */
export function estimateBpm(times: number[], values: number[]): { bpm: number; quality: number } | null {
  const x = detrend(resample(times, values));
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

/** Rolling estimator: feed colour means per frame, read a smoothed BPM every ~500 ms. */
export class RppgEstimator {
  private readonly times: number[] = [];
  private readonly values: number[] = [];
  private smoothed: number | null = null;

  constructor(private readonly windowMs = 8_000) {}

  /** `g` is the mean green channel of the skin region (green carries the strongest pulse signal). */
  push(tMs: number, g: number): void {
    this.times.push(tMs);
    this.values.push(g);
    while (this.times.length && tMs - this.times[0] > this.windowMs) {
      this.times.shift();
      this.values.shift();
    }
  }

  /** Smoothed BPM, or null until enough signal; also returns the raw spectral quality. */
  read(): { bpm: number; quality: number } | null {
    if (!this.times.length || this.times[this.times.length - 1] - this.times[0] < 5_000) return null;
    const est = estimateBpm(this.times, this.values);
    if (!est) return null;
    if (this.smoothed === null) this.smoothed = est.bpm;
    else {
      // Physiological heart rate does not jump between consecutive 0.5 s readings.
      const step = Math.max(-8, Math.min(8, est.bpm - this.smoothed));
      this.smoothed += 0.4 * step;
    }
    return { bpm: Math.round(this.smoothed * 10) / 10, quality: est.quality };
  }
}

export interface CaptureOptions {
  video: HTMLVideoElement;
  durationMs?: number;
  onProgress?: (p: { elapsedMs: number; bpm: number | null; quality: number | null }) => void;
  signal?: AbortSignal;
}

/**
 * Opens the front camera, samples the centre-forehead region for `durationMs`, and returns vital samples
 * (~every 500 ms) for the backend's VitalSignalEngine. Frames never leave the device.
 */
export async function captureVitalSamples(opts: CaptureOptions): Promise<VitalSample[]> {
  const { video, durationMs = 20_000, onProgress, signal } = opts;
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

  try {
    video.srcObject = stream;
    video.muted = true;
    video.playsInline = true;
    await video.play();

    const start = Date.now();
    let nextSample = start + 500;
    await new Promise<void>((resolve, reject) => {
      const frame = () => {
        if (signal?.aborted) return reject(new Error("Vital capture cancelled."));
        if (document.hidden) return reject(new Error("Keep this tab open and visible during the pulse check."));
        const now = Date.now();
        const w = video.videoWidth;
        const h = video.videoHeight;
        if (w && h) {
          // Forehead/cheek band in the centre of a selfie frame.
          const sw = Math.floor(w * 0.3);
          const sh = Math.floor(h * 0.2);
          canvas.width = sw;
          canvas.height = sh;
          ctx.drawImage(video, Math.floor(w * 0.35), Math.floor(h * 0.2), sw, sh, 0, 0, sw, sh);
          const px = ctx.getImageData(0, 0, sw, sh).data;
          let g = 0;
          for (let i = 1; i < px.length; i += 4) g += px[i];
          estimator.push(now, g / (px.length / 4));
        }
        if (now >= nextSample) {
          const est = estimator.read();
          if (est && est.bpm >= 35 && est.bpm <= 220) samples.push({ t: now, bpm: est.bpm });
          onProgress?.({ elapsedMs: now - start, bpm: est?.bpm ?? null, quality: est?.quality ?? null });
          nextSample = now + 450 + Math.random() * 100;
        }
        if (now - start >= durationMs) return resolve();
        // Timer (not requestAnimationFrame) so a covered window keeps sampling at ~30 fps.
        setTimeout(frame, 33);
      };
      setTimeout(frame, 0);
    });
  } finally {
    stream.getTracks().forEach((t) => t.stop());
    video.srcObject = null;
  }
  if (samples.length < 20) throw new Error("Could not read a stable pulse. Face the camera in good light and keep still.");
  return samples;
}
