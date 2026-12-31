import type { CSSProperties } from "react";
import { captureFraction, type CaptureProgress } from "../lib/rppg";

const R = 42;
const CIRCUMFERENCE = 2 * Math.PI * R;

/** Progress ring drawn over the camera preview, just below the face guide, so the user never looks away from it. */
export function CaptureRing({ progress, style }: { progress: CaptureProgress; style?: CSSProperties }) {
  const pct = Math.round(captureFraction(progress) * 100);
  const state = progress.issue === "no_face" ? "warn" : progress.bpm ? "ok" : "search";
  return (
    <div
      className={`capture-ring ${state}`}
      style={style}
      role="progressbar"
      aria-label="Pulse check progress"
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={pct}
    >
      <svg viewBox="0 0 100 100" aria-hidden="true">
        <circle className="disc" cx="50" cy="50" r="49" />
        <circle className="track" cx="50" cy="50" r={R} />
        <circle
          className="bar"
          cx="50"
          cy="50"
          r={R}
          strokeDasharray={CIRCUMFERENCE}
          strokeDashoffset={CIRCUMFERENCE * (1 - pct / 100)}
          transform="rotate(-90 50 50)"
        />
        <text className="pct" x="50" y={progress.bpm ? 50 : 58}>
          {pct}%
        </text>
        {progress.bpm && (
          <text className="bpm" x="50" y="72">
            ♥ {Math.round(progress.bpm)}
          </text>
        )}
      </svg>
    </div>
  );
}
