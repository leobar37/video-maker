import { useRef, useState } from "react";
import { useMutation } from "@tanstack/react-query";
import type { VideoWorkspaceData } from "./contracts";
import { cutClip, getToken } from "./server";
import { formatTime, unwrap } from "./model";
import { FormInput } from "./form-controls";
import { LegacyClips } from "./LegacyClips";
import { ResultLinks } from "./ResultLinks";
import { ReviewPane } from "./ReviewPane";

export function ClipStudio({
  workspace,
  selectedClip,
  selectClip,
  refresh,
}: {
  workspace: VideoWorkspaceData;
  selectedClip?: string;
  selectClip: (id?: string) => void;
  refresh: () => Promise<unknown>;
}) {
  const player = useRef<HTMLVideoElement>(null);
  const [start, setStart] = useState(0);
  const [end, setEnd] = useState(0);
  const [title, setTitle] = useState("");
  const [manualRange, setManualRange] = useState(false);
  const { workflow, edition } = workspace;
  const approved =
    !!workflow.approvedEditionId &&
    edition?.editionId === workflow.approvedEditionId;
  const clip =
    workspace.clips.find((item) => item.clipId === selectedClip) ??
    (!selectedClip && !manualRange ? workspace.clips[0] : undefined);
  const create = useMutation({
    mutationFn: async () => {
      if (!approved || !edition)
        throw new Error(
          "Approve a clean full-length edit before creating clips.",
        );
      unwrap(
        await cutClip({
          data: {
            projectId: workflow.projectId,
            editionId: edition.editionId,
            title,
            startSec: start,
            endSec: end,
            csrf: await getToken(),
          },
        }),
      );
      await refresh();
    },
  });
  return (
    <>
      {!approved && !clip ? (
        <>
          <div className="empty">
            <h2>Clips unlock after approval</h2>
            <p>
              Export and approve a clean full-length edit first. Clips are never
              made from the raw source here.
            </p>
          </div>
        </>
      ) : (
        <>
          <div className="review-workspace">
            <div className="result-column">
              <div className="primary-player">
                <span className="badge">
                  {clip
                    ? `Clip — cut from Full edit ${clip.editionId}`
                    : `Approved full-length edit ${edition?.editionId}`}
                </span>
                <video
                  key={clip?.clipId ?? edition?.editionId}
                  ref={player}
                  src={clip?.mediaUrl ?? workspace.editionUrl ?? undefined}
                  controls
                  preload="metadata"
                  poster={clip?.coverUrl}
                />
              </div>
              {clip && (
                <ResultLinks
                  projectId={workflow.projectId}
                  kind="clip"
                  artifactId={clip.clipId}
                />
              )}
            </div>
            <ReviewPane
              key={clip?.clipId ?? edition?.editionId}
              workspace={workspace}
              kind={clip ? "clip" : "edition"}
              artifactId={clip?.clipId ?? edition?.editionId}
              refresh={refresh}
              onSeek={(seconds) => {
                if (player.current) player.current.currentTime = seconds;
              }}
            />
          </div>
          {clip ? (
            <div className="control-row">
              <h2>{clip.title}</h2>
              <details className="advanced-editing">
                <summary>Advanced editing</summary>
                <button
                  type="button"
                  disabled={!approved}
                  onClick={() => {
                    setManualRange(true);
                    selectClip();
                  }}
                >
                  Select a new range on approved edit
                </button>
              </details>
            </div>
          ) : (
            <details className="advanced-editing">
              <summary>Advanced editing</summary>
              <section className="clip-form">
                <h2>Create a cut-only clip</h2>
                <p className="muted">
                  Use the edited clock. Original framing, original audio, no
                  subtitles.
                </p>
                <div className="control-row">
                  <button
                    type="button"
                    onClick={() => setStart(player.current?.currentTime ?? 0)}
                  >
                    Mark in
                  </button>
                  <button
                    type="button"
                    onClick={() => setEnd(player.current?.currentTime ?? 0)}
                  >
                    Mark out
                  </button>
                </div>
                <div className="form-grid">
                  <FormInput
                    label="Start (edited seconds)"
                    type="number"
                    min={0}
                    max={edition?.probe.durationSec}
                    step={1 / (edition?.probe.fps ?? 30)}
                    value={start}
                    onChange={(event) => setStart(Number(event.target.value))}
                  />
                  <FormInput
                    label="End (edited seconds)"
                    type="number"
                    min={0}
                    max={edition?.probe.durationSec}
                    step={1 / (edition?.probe.fps ?? 30)}
                    value={end}
                    onChange={(event) => setEnd(Number(event.target.value))}
                  />
                  <FormInput
                    label="Clip title"
                    maxLength={150}
                    value={title}
                    onChange={(event) => setTitle(event.target.value)}
                  />
                </div>
                <button
                  type="button"
                  className="primary-button"
                  disabled={
                    create.isPending ||
                    !title.trim() ||
                    end <= start ||
                    start < 0 ||
                    end > (edition?.probe.durationSec ?? 0)
                  }
                  onClick={() => create.mutate()}
                >
                  Create clip
                </button>
                {create.error && (
                  <p role="alert" className="error-box">
                    {create.error.message}
                  </p>
                )}
              </section>
            </details>
          )}
        </>
      )}
      <section>
        <h2>Your produced clips</h2>
        {workspace.clips.length === 0 && (
          <p className="muted">
            No clips yet. Your source video remains in My videos.
          </p>
        )}
        <div className="clip-grid">
          {workspace.clips.map((item) => (
            <button
              type="button"
              className="source-card"
              key={item.clipId}
              onClick={() => selectClip(item.clipId)}
            >
              <img src={item.coverUrl} alt="" loading="lazy" />
              <div className="source-card-body">
                <h3>{item.title}</h3>
                <p>Cut from Full edit {item.editionId}</p>
                <p>
                  {formatTime(
                    (item.endFrame - item.startFrame) /
                      (edition?.probe.fps ?? workflow.source.probe.fps),
                  )}{" "}
                  ·{" "}
                  {item.editionId === workflow.approvedEditionId
                    ? "Current approved edit"
                    : "From previous edit"}
                </p>
                <span className="badge">Review clip</span>
              </div>
            </button>
          ))}
        </div>
      </section>
      <LegacyClips clips={workspace.legacyClips} />
    </>
  );
}
