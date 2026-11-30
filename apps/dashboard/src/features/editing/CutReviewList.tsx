import type { RemovalRange } from "@videomaker/schemas";
import { formatTime } from "../videos/model";
export function CutReviewList({
  ranges,
  fps,
  onToggle,
  onSeek,
  disabled,
}: {
  ranges: RemovalRange[];
  fps: number;
  onToggle: (id: string) => void;
  onSeek: (seconds: number) => void;
  disabled?: boolean;
}) {
  return (
    <section className="cut-review">
      <h2>Removed ranges & pause proposals</h2>
      {ranges.length === 0 ? (
        <p className="muted">
          No cuts selected. Find pauses or mark a selection on the original.
        </p>
      ) : (
        <ul>
          {ranges.map((range) => (
            <li key={range.id}>
              <button
                type="button"
                className="range-time"
                onClick={() => onSeek(Math.max(0, range.startFrame / fps - 1))}
              >
                {formatTime(range.startFrame / fps)} –{" "}
                {formatTime(range.endFrame / fps)}
              </button>
              <span>
                {range.reason === "pause" ? "Measured pause" : "Manual cut"} ·{" "}
                {((range.endFrame - range.startFrame) / fps).toFixed(2)} s{" "}
                {range.approved ? "removed" : "kept"}
              </span>
              <button
                type="button"
                disabled={disabled}
                aria-pressed={range.approved}
                onClick={() => onToggle(range.id)}
              >
                {range.approved ? "Keep this range" : "Remove this range"}
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
