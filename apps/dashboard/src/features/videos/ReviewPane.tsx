import { useState } from "react";
import { useMutation } from "@tanstack/react-query";
import type { VideoWorkspaceData } from "./contracts";
import { getToken, saveReviewFeedback } from "./server";
import { unwrap, formatTime } from "./model";
import { FormTextarea, FormInput } from "./form-controls";
import { TranscriptReview } from "./TranscriptReview";

export function ReviewPane({
  workspace,
  kind,
  artifactId,
  onSeek,
  refresh,
}: {
  workspace: VideoWorkspaceData;
  kind: "original" | "edition" | "clip";
  artifactId?: string;
  onSeek: (seconds: number) => void;
  refresh: () => Promise<unknown>;
}) {
  const [tab, setTab] = useState("Transcript");
  const [text, setText] = useState("");
  const [time, setTime] = useState("");
  const draft = workspace.socialDrafts?.find(
    (item) =>
      item.kind === kind &&
      item.artifactId === artifactId &&
      item.presetSha256 === workspace.publishingProfile?.presetSha256,
  );
  const feedback =
    workspace.feedback?.filter(
      (item) => item.kind === kind && item.artifactId === artifactId,
    ) ?? [];
  const clip =
    kind === "clip"
      ? workspace.clips.find((item) => item.clipId === artifactId)
      : undefined;
  const fps =
    workspace.edition?.probe.fps ?? workspace.workflow.source.probe.fps;
  const save = useMutation({
    mutationFn: async () => {
      unwrap(
        await saveReviewFeedback({
          data: {
            projectId: workspace.workflow.projectId,
            kind,
            artifactId,
            timeSec: time === "" ? undefined : Number(time),
            text,
            csrf: await getToken(),
          },
        }),
      );
      setText("");
      await refresh();
    },
  });
  return (
    <aside className="review-pane">
      <div className="playback-tabs" role="tablist" aria-label="Review">
        {["Transcript", "Publishing copy", "Feedback"].map((label) => (
          <button
            type="button"
            role="tab"
            aria-selected={tab === label}
            key={label}
            onClick={() => setTab(label)}
          >
            {label}
          </button>
        ))}
      </div>
      <div role="tabpanel">
        {tab === "Transcript" &&
          (kind === "clip" &&
          (!clip || clip.editionId !== workspace.edition?.editionId) ? (
            <p>
              Transcript for this previous edit is unavailable here. Use the
              direct Transcript link when available.
            </p>
          ) : (
            <TranscriptReview
              projectId={workspace.workflow.projectId}
              edited={kind !== "original"}
              startSec={clip ? clip.startFrame / fps : undefined}
              endSec={clip ? clip.endFrame / fps : undefined}
              onSeek={onSeek}
            />
          ))}
        {tab === "Publishing copy" && (
          <>
            <p>
              {workspace.publishingProfile
                ? `Profile: ${workspace.publishingProfile.profile.name}`
                : "Ask the agent to choose profile"}
            </p>
            {draft ? (
              Object.entries(draft.platformContent).map(
                ([platform, copy]) =>
                  copy && (
                    <section className="copy-card" key={platform}>
                      <h3>{platform}</h3>
                      <strong>{copy.title}</strong>
                      <p className="preserve-lines">{copy.description}</p>
                    </section>
                  ),
              )
            ) : (
              <p>Ask the agent to prepare descriptions for this result.</p>
            )}
            <p className="muted">A draft is not published.</p>
          </>
        )}
        {tab === "Feedback" && (
          <>
            <form
              onSubmit={(event) => {
                event.preventDefault();
                save.mutate();
              }}
            >
              <FormTextarea
                label="Feedback for the agent"
                value={text}
                maxLength={2000}
                onChange={(event) => setText(event.target.value)}
                rows={3}
              />
              <FormInput
                label="Timestamp (seconds, optional)"
                type="number"
                min={0}
                step="any"
                value={time}
                onChange={(event) => setTime(event.target.value)}
              />
              <button
                type="submit"
                disabled={
                  save.isPending ||
                  !text.trim() ||
                  (time !== "" &&
                    (!Number.isFinite(Number(time)) || Number(time) < 0))
                }
              >
                Send feedback
              </button>
            </form>
            {save.error && <p role="alert">{save.error.message}</p>}
            {save.isSuccess && (
              <p role="status">Feedback saved for the agent.</p>
            )}
            {feedback.map((item) => (
              <article key={item.id}>
                <small>
                  {item.timeSec === undefined
                    ? "General feedback"
                    : formatTime(item.timeSec)}
                </small>
                <p className="preserve-lines">{item.text}</p>
              </article>
            ))}
          </>
        )}
      </div>
    </aside>
  );
}
