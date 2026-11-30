import { Player } from "@remotion/player";
import { AbsoluteFill, OffthreadVideo, Sequence } from "remotion";
import type { KeepSpan, SourceProbe } from "@videomaker/schemas";

export function CutComposition({
  sourceUrl,
  timeline,
}: {
  sourceUrl: string;
  timeline: KeepSpan[];
}) {
  return (
    <AbsoluteFill style={{ backgroundColor: "#000" }}>
      {timeline.map((span) => (
        <Sequence
          key={span.editStartFrame}
          from={span.editStartFrame}
          durationInFrames={span.editEndFrameExclusive - span.editStartFrame}
        >
          <OffthreadVideo
            src={sourceUrl}
            startFrom={span.sourceStartFrame}
            endAt={span.sourceEndFrameExclusive}
            style={{ width: "100%", height: "100%", objectFit: "contain" }}
          />
        </Sequence>
      ))}
    </AbsoluteFill>
  );
}
export function CutPreview({
  sourceUrl,
  timeline,
  probe,
}: {
  sourceUrl: string;
  timeline: KeepSpan[];
  probe: SourceProbe;
}) {
  const duration = timeline.at(-1)?.editEndFrameExclusive ?? 0;
  if (duration < 1)
    return (
      <p role="alert">
        No retained frames. Keep some of the source before previewing.
      </p>
    );
  return (
    <div className="cut-preview">
      <span className="badge">Unsaved cut preview</span>
      <p className="muted">
        Virtual playback of the saved draft keep map — not an exported video.
      </p>
      <Player
        component={CutComposition}
        inputProps={{ sourceUrl, timeline }}
        durationInFrames={duration}
        compositionWidth={probe.width}
        compositionHeight={probe.height}
        fps={probe.fps}
        controls
        style={{
          width: "100%",
          maxHeight: "50vh",
          aspectRatio: `${probe.width} / ${probe.height}`,
        }}
      />
    </div>
  );
}
