import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { reviewTranscript } from "./server";
import { formatTime, unwrap } from "./model";

interface Word {
  word: string;
  start: number;
  end: number;
}
export function transcriptCues(words: Word[]) {
  const cues: Array<{ start: number; end: number; text: string }> = [];
  let group: Word[] = [];
  function flush() {
    const first = group[0];
    const last = group.at(-1);
    if (first && last)
      cues.push({
        start: first.start,
        end: last.end,
        text: group.map((item) => item.word.trim()).join(" "),
      });
    group = [];
  }
  for (const word of words) {
    if (group[0] && word.end - group[0].start > 8) flush();
    group.push(word);
    if (/[.!?]$/.test(word.word.trim())) flush();
  }
  flush();
  return cues;
}
export function TranscriptReview({
  projectId,
  edited,
  onSeek,
  startSec = 0,
  endSec,
}: {
  projectId: string;
  edited: boolean;
  onSeek: (seconds: number) => void;
  startSec?: number;
  endSec?: number;
}) {
  const [expanded, setExpanded] = useState(true);
  const transcript = useQuery({
    queryKey: ["video-transcript", projectId, edited],
    enabled: expanded,
    queryFn: async () =>
      unwrap(await reviewTranscript({ data: { projectId, edited } })),
  });
  const words =
    transcript.data?.words
      .filter(
        (word) =>
          word.start >= startSec &&
          (endSec === undefined || word.start < endSec),
      )
      .map((word) => ({
        ...word,
        start: Math.max(0, word.start - startSec),
        end: Math.max(0, Math.min(word.end, endSec ?? word.end) - startSec),
      })) ?? [];
  return (
    <details
      className="transcript-review"
      open
      onToggle={(event) => setExpanded(event.currentTarget.open)}
    >
      <summary>
        View transcript ·{" "}
        {endSec !== undefined
          ? "Clip clock"
          : edited
            ? "Edited clock"
            : "Original clock"}
      </summary>
      {expanded && (
        <div className="transcript-content">
          <p className="muted">
            Review aid only. Select a passage to seek the video; no captions are
            displayed over playback.
          </p>
          {transcript.isPending && <p role="status">Loading transcript…</p>}
          {transcript.error && (
            <p role="alert" className="error-box">
              {transcript.error.message}
            </p>
          )}
          {transcript.data &&
            (words.length === 0 ? (
              <p>No transcript is available for this video.</p>
            ) : (
              <ol className="transcript-cues">
                {transcriptCues(words).map((cue, index) => (
                  <li key={`${cue.start}:${index}`}>
                    <button type="button" onClick={() => onSeek(cue.start)}>
                      <span>{formatTime(cue.start)}</span>
                      <span>{cue.text}</span>
                    </button>
                  </li>
                ))}
              </ol>
            ))}
        </div>
      )}
    </details>
  );
}
