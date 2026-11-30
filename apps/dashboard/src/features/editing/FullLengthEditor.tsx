import { useEffect, useRef, useState } from "react";
import { useMutation } from "@tanstack/react-query";
import type { CutRevision, RemovalRange } from "@videomaker/schemas";
import type { VideoWorkspaceData } from "../videos/contracts";
import {
  getToken,
  saveCutList,
  suggestCuts,
  renderClean,
  approveEdition,
} from "../videos/server";
import { unwrap } from "../videos/model";
import { FormCheckbox, FormInput } from "../videos/form-controls";
import { CutPreview } from "./CutPreview";
import { CutReviewList } from "./CutReviewList";
import { EditTimeline } from "./EditTimeline";
import { ReviewPane } from "../videos/ReviewPane";
import { ResultLinks } from "../videos/ResultLinks";

export function FullLengthEditor({
  workspace,
  refresh,
}: {
  workspace: VideoWorkspaceData;
  refresh: () => Promise<unknown>;
}) {
  const { workflow, revision, edition } = workspace;
  const probe = workflow.source.probe;
  const player = useRef<HTMLVideoElement>(null);
  const pendingSourceSeek = useRef<number | null>(null);
  const [ranges, setRanges] = useState<RemovalRange[]>(revision?.ranges ?? []);
  const [undo, setUndo] = useState<RemovalRange[][]>([]);
  const [inSec, setInSec] = useState(0);
  const [outSec, setOutSec] = useState(0);
  const [playhead, setPlayhead] = useState(0);
  const [confirmedSpeech, setConfirmedSpeech] = useState(false);
  const [preview, setPreview] = useState<CutRevision | null>(null);
  const [playback, setPlayback] = useState<"source" | "draft" | "edition">(
    edition && workspace.editionUrl ? "edition" : "source",
  );
  useEffect(() => {
    setRanges(revision?.ranges ?? []);
  }, [revision?.revisionId]);
  const activeJob = workspace.jobs.some(
    (job) => job.state === "queued" || job.state === "running",
  );
  const exportJobs = workspace.jobs.filter((job) => job.kind === "long-edit");
  const activeExportJobs = exportJobs.filter(
    (job) => job.state === "queued" || job.state === "running",
  );
  const visibleJobs = activeExportJobs.length
    ? activeExportJobs
    : exportJobs.slice(-1);
  const action = useMutation({
    mutationFn: async (operation: () => Promise<unknown>) => {
      await operation();
      await refresh();
    },
  });
  const busy = action.isPending || activeJob;
  function change(next: RemovalRange[]) {
    setUndo((previous) => [...previous, ranges]);
    setRanges(next);
    setPreview(null);
    setPlayback("source");
  }
  function seek(seconds: number) {
    setPlayhead(seconds);
    if (playback === "source" && player.current)
      player.current.currentTime = seconds;
    else {
      pendingSourceSeek.current = seconds;
      setPlayback("source");
    }
  }
  async function save() {
    return unwrap(
      await saveCutList({
        data: { projectId: workflow.projectId, csrf: await getToken(), ranges },
      }),
    );
  }
  const selectedStart = Math.round(inSec * probe.fps);
  const selectedEnd = Math.round(outSec * probe.fps);
  const validSelection =
    selectedStart >= 0 &&
    selectedEnd > selectedStart &&
    selectedEnd <= probe.durationFrames;
  return (
    <>
      <p className="muted">
        The agent handles cuts and exports from our conversation
      </p>
      <div className="review-workspace">
        <div className="result-column">
          <div className="playback-tabs">
            <button
              type="button"
              aria-pressed={playback === "source"}
              onClick={() => setPlayback("source")}
            >
              Original source
            </button>
            {preview && (
              <button
                type="button"
                aria-pressed={playback === "draft"}
                onClick={() => setPlayback("draft")}
              >
                Cut draft preview
              </button>
            )}
            {edition && workspace.editionUrl && (
              <button
                type="button"
                aria-pressed={playback === "edition"}
                onClick={() => setPlayback("edition")}
              >
                Clean full-length video
              </button>
            )}
          </div>
          {playback === "draft" && preview ? (
            <CutPreview
              sourceUrl={workspace.originalUrl}
              timeline={preview.timeline}
              probe={probe}
            />
          ) : (
            <div className="primary-player">
              <span className="badge">
                {playback === "edition"
                  ? "Clean full-length video"
                  : "Original — source clock"}
              </span>
              <video
                key={playback}
                ref={player}
                src={
                  playback === "edition"
                    ? (workspace.editionUrl ?? undefined)
                    : workspace.originalUrl
                }
                poster={workspace.originalThumbnailUrl ?? undefined}
                controls
                preload="metadata"
                onLoadedMetadata={(event) => {
                  if (
                    playback === "source" &&
                    pendingSourceSeek.current !== null
                  ) {
                    event.currentTarget.currentTime = pendingSourceSeek.current;
                    pendingSourceSeek.current = null;
                  }
                }}
                onTimeUpdate={(event) =>
                  setPlayhead(event.currentTarget.currentTime)
                }
              />
            </div>
          )}
          {playback === "edition" && edition && (
            <div className="approval-panel">
              <div className="approval-summary">
                <p>
                  Exported edition {edition.editionId} ·{" "}
                  {(edition.probe.durationFrames / edition.probe.fps).toFixed(
                    2,
                  )}{" "}
                  s · verified cut-only file
                </p>
                {edition.probe.durationFrames === probe.durationFrames && (
                  <p className="muted">
                    No removals in this export — it preserves the full original
                    duration.
                  </p>
                )}
              </div>
              {workflow.approvedEditionId === edition.editionId ? (
                <span className="badge">Edit approved</span>
              ) : (
                <button
                  type="button"
                  disabled={busy}
                  onClick={() =>
                    action.mutate(async () => {
                      unwrap(
                        await approveEdition({
                          data: {
                            projectId: workflow.projectId,
                            editionId: edition.editionId,
                            csrf: await getToken(),
                          },
                        }),
                      );
                    })
                  }
                >
                  Approve this edit
                </button>
              )}
            </div>
          )}
          {edition && workspace.editionUrl && (
            <ResultLinks
              projectId={workflow.projectId}
              kind="edition"
              artifactId={edition.editionId}
            />
          )}
          {visibleJobs.map((job) => (
            <p key={job.jobId} role="status">
              {job.kind === "long-edit" ? "Clean export" : "Clip export"}:{" "}
              {job.state}
              {job.error ? ` — ${job.error}` : ""}
            </p>
          ))}
          {action.error && (
            <p role="alert" className="error-box">
              {action.error.message}
            </p>
          )}
        </div>
        <ReviewPane
          workspace={workspace}
          kind={playback === "edition" ? "edition" : "original"}
          artifactId={playback === "edition" ? edition?.editionId : undefined}
          refresh={refresh}
          onSeek={(seconds) => {
            if (playback === "edition" && player.current) {
              player.current.currentTime = seconds;
              setPlayhead(seconds);
            } else seek(seconds);
          }}
        />
      </div>
      <details className="advanced-editing">
        <summary>Advanced editing</summary>
        <section className="editor-controls">
          <h2>Review cuts on the original clock</h2>
          <p className="muted">
            Only approved removals are exported. Original framing and audio; no
            captions, music or effects.
          </p>
          <div className="control-row">
            <button
              type="button"
              disabled={playback !== "source"}
              onClick={() => {
                setInSec(player.current?.currentTime ?? playhead);
                setConfirmedSpeech(false);
              }}
            >
              Mark in
            </button>
            <button
              type="button"
              disabled={playback !== "source"}
              onClick={() => {
                setOutSec(player.current?.currentTime ?? playhead);
                setConfirmedSpeech(false);
              }}
            >
              Mark out
            </button>
            <FormInput
              label="In (source seconds)"
              type="number"
              min={0}
              max={probe.durationSec}
              step={1 / probe.fps}
              value={inSec}
              onChange={(event) => {
                setInSec(Number(event.target.value));
                setConfirmedSpeech(false);
              }}
            />
            <FormInput
              label="Out (source seconds)"
              type="number"
              min={0}
              max={probe.durationSec}
              step={1 / probe.fps}
              value={outSec}
              onChange={(event) => {
                setOutSec(Number(event.target.value));
                setConfirmedSpeech(false);
              }}
            />
          </div>
          <p>
            This cut may include speech — review both edges. Manual cuts require
            explicit confirmation.
          </p>
          <FormCheckbox
            label="I reviewed both edges and confirm removal, including any speech"
            checked={confirmedSpeech}
            onChange={(event) => setConfirmedSpeech(event.target.checked)}
          />
          <div className="control-row">
            <button
              type="button"
              disabled={busy || !validSelection || !confirmedSpeech}
              onClick={() => {
                change([
                  ...ranges,
                  {
                    id: `manual-${Date.now()}`,
                    startFrame: selectedStart,
                    endFrame: selectedEnd,
                    reason: "manual",
                    approved: true,
                    confirmedSpeech: true,
                  },
                ]);
                setConfirmedSpeech(false);
              }}
            >
              Remove selection
            </button>
            <button
              type="button"
              disabled={busy || undo.length === 0}
              onClick={() => {
                const prior = undo.at(-1);
                if (prior) {
                  setRanges(prior);
                  setUndo(undo.slice(0, -1));
                  setPreview(null);
                  setPlayback("source");
                }
              }}
            >
              Undo
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() =>
                action.mutate(async () => {
                  await save();
                  unwrap(
                    await suggestCuts({
                      data: {
                        projectId: workflow.projectId,
                        csrf: await getToken(),
                      },
                    }),
                  );
                  setPreview(null);
                  setPlayback("source");
                })
              }
            >
              Find pauses
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() =>
                action.mutate(async () => {
                  const saved = await save();
                  setPreview(saved);
                  setPlayback("draft");
                })
              }
            >
              Preview cuts
            </button>
            <button
              type="button"
              className="primary-button"
              disabled={busy}
              onClick={() =>
                action.mutate(async () => {
                  const saved = await save();
                  unwrap(
                    await renderClean({
                      data: {
                        projectId: workflow.projectId,
                        revisionId: saved.revisionId,
                        csrf: await getToken(),
                      },
                    }),
                  );
                })
              }
            >
              Export clean video
            </button>
          </div>
          {ranges.every((range) => !range.approved) && (
            <p className="muted">
              No cuts selected. Export will preserve the full original.
            </p>
          )}
          {action.error && (
            <p role="alert" className="error-box">
              {action.error.message}
            </p>
          )}
        </section>
        <EditTimeline
          durationFrames={probe.durationFrames}
          fps={probe.fps}
          ranges={ranges}
          playhead={playhead}
          onSeek={seek}
        />
        <CutReviewList
          ranges={ranges}
          fps={probe.fps}
          disabled={busy}
          onSeek={seek}
          onToggle={(id) =>
            change(
              ranges.map((range) =>
                range.id === id
                  ? { ...range, approved: !range.approved }
                  : range,
              ),
            )
          }
        />
      </details>
    </>
  );
}
