import { useEffect, useRef, useState } from "react";
import { RPPG_TARGET_SAMPLES, type RppgDebug } from "../lib/rppg";

export type DebugRow = Omit<RppgDebug, "roi" | "trace">;

/** On-screen pulse-check diagnostics (enabled with ?debug=1) so a test can be screen-recorded. */
export function VitalsDebug({
  latest,
  log,
  roi,
  trace,
}: {
  latest: DebugRow | null;
  log: DebugRow[];
  roi: HTMLCanvasElement | null;
  trace: RppgDebug["trace"];
}) {
  const view = useRef<HTMLCanvasElement>(null);
  const [copied, setCopied] = useState<string | null>(null);

  useEffect(() => {
    const c = view.current;
    if (!c || !roi || !roi.width) return;
    c.height = 240;
    c.width = Math.round((240 * roi.width) / roi.height);
    c.getContext("2d")?.drawImage(roi, 0, 0, c.width, c.height);
  }, [latest, roi]);

  const text = JSON.stringify({ v: 2, userAgent: navigator.userAgent, rows: log, trace });
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied("Copied");
    } catch {
      setCopied("Copy failed: select the text below and copy it manually");
    }
  };

  return (
    <section className="card debug">
      <h3>Pulse check debug</h3>
      <div className="debug-row">
        <div>
          <small>Analysed region</small>
          <canvas ref={view} />
        </div>
        {latest && (
          <pre>
            {[
              `t        ${(latest.t / 1000).toFixed(1)} s`,
              `fps      ${latest.fps}`,
              `video    ${latest.videoW}x${latest.videoH}`,
              `rgb      ${latest.rgb.join(" / ")}`,
              `skin     ${latest.skin} (avg ${latest.skinAvg ?? "-"}, need >= 0.35)`,
              `quality  ${latest.quality ?? "-"} (need >= 9)`,
              `raw bpm  ${latest.rawBpm ?? "-"} ${latest.stable === null ? "" : latest.stable ? "stable" : "jumping"}${latest.edge ? " (band edge: drift)" : ""}`,
              `ok       ${latest.ok ? "YES" : "no"}`,
              `samples  ${latest.good} / ${RPPG_TARGET_SAMPLES}`,
            ].join("\n")}
          </pre>
        )}
      </div>
      {log.length > 0 && (
        <>
          <button onClick={copy}>Copy log ({log.length} rows, {trace.length} frames)</button>
          {copied && <p>{copied}</p>}
          <textarea readOnly value={text} rows={4} onFocus={(e) => e.currentTarget.select()} />
        </>
      )}
    </section>
  );
}
