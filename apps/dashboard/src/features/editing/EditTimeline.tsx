import type { RemovalRange } from "@videomaker/schemas";
import { formatTime } from "../videos/model";
export function EditTimeline({
  durationFrames,
  fps,
  ranges,
  playhead,
  onSeek,
}: {
  durationFrames: number;
  fps: number;
  ranges: RemovalRange[];
  playhead: number;
  onSeek: (seconds: number) => void;
}) {
  return (
    <section className="edit-timeline" aria-label="Original source timeline">
      <div className="timeline-labels">
        <span>Original clock · {formatTime(playhead)}</span>
        <span>{formatTime(durationFrames / fps)}</span>
      </div>
      <button
        type="button"
        className="timeline-track"
        aria-label="Seek original timeline"
        onClick={(event) => {
          const bounds = event.currentTarget.getBoundingClientRect();
          onSeek(
            (Math.max(
              0,
              Math.min(1, (event.clientX - bounds.left) / bounds.width),
            ) *
              durationFrames) /
              fps,
          );
        }}
      >
        {ranges
          .filter((range) => range.approved)
          .map((range) => (
            <span
              className="timeline-removal"
              key={range.id}
              style={{
                left: `${(range.startFrame / durationFrames) * 100}%`,
                width: `${((range.endFrame - range.startFrame) / durationFrames) * 100}%`,
              }}
            />
          ))}
        <span
          className="timeline-playhead"
          style={{
            left: `${Math.min(100, ((playhead * fps) / durationFrames) * 100)}%`,
          }}
        />
      </button>
    </section>
  );
}
