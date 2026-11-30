import { useRef } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { PageShell } from "../shared/shell";
import { getWorkspace } from "./server";
import {
  formatTime,
  stageLabels,
  stages,
  unwrap,
  type WorkspaceStage,
} from "./model";
import { FullLengthEditor } from "../editing/FullLengthEditor";
import { ClipStudio } from "./ClipStudio";
import { PublishStudio } from "./PublishStudio";
import { ReviewPane } from "./ReviewPane";
import { ResultLinks } from "./ResultLinks";
import { LegacyClips } from "./LegacyClips";

export function StageRail({
  step,
  approved,
  onChange,
}: {
  step: WorkspaceStage;
  approved: boolean;
  onChange: (stage: WorkspaceStage) => void;
}) {
  return (
    <nav className="stage-rail" aria-label="Video workflow">
      {stages.map((stage, index) => (
        <button
          type="button"
          key={stage}
          aria-current={step === stage ? "step" : undefined}
          disabled={stage === "clips" && !approved}
          title={
            stage === "clips" && !approved
              ? "Approve a clean edit first"
              : undefined
          }
          onClick={() => onChange(stage)}
        >
          <span>{index + 1}</span>
          {stageLabels[stage]}
        </button>
      ))}
    </nav>
  );
}
export function WorkspaceNavigation({
  step,
  approved,
  onChange,
}: {
  step: WorkspaceStage;
  approved: boolean;
  onChange: (stage: WorkspaceStage) => void;
}) {
  return (
    <>
      <Link to="/" className="back-link">
        ← Back to Projects
      </Link>
      <StageRail step={step} approved={approved} onChange={onChange} />
    </>
  );
}
export function VideoWorkspace({
  projectId,
  step,
  clip,
  navigate,
  embedded = false,
}: {
  projectId: string;
  step: WorkspaceStage;
  clip?: string;
  navigate: (step: WorkspaceStage, clip?: string) => void;
  embedded?: boolean;
}) {
  const originalPlayer = useRef<HTMLVideoElement>(null);
  const workspace = useQuery({
    queryKey: ["video-workspace", projectId],
    queryFn: async () => unwrap(await getWorkspace({ data: { projectId } })),
    refetchInterval: (query) =>
      query.state.data?.jobs.some(
        (job) => job.state === "queued" || job.state === "running",
      )
        ? 2000
        : false,
  });
  const data = workspace.data;
  const refresh = async () => {
    await workspace.refetch();
  };
  const stage = (
    <>
      {embedded ? (
        <StageRail
          step={step}
          approved={!!data?.workflow.approvedEditionId}
          onChange={(next) => navigate(next)}
        />
      ) : (
        <WorkspaceNavigation
          step={step}
          approved={!!data?.workflow.approvedEditionId}
          onChange={(next) => navigate(next)}
        />
      )}
      {workspace.isPending && <p role="status">Loading video workspace…</p>}
      {workspace.error && (
        <p role="alert" className="error-box">
          {workspace.error.message}
        </p>
      )}
      {data && (
        <>
          {!embedded && (
            <div className="page-heading">
              <div>
                <span className="eyebrow">Recording</span>
                <h1>{data.workflow.title}</h1>
                <p>
                  {stageLabels[step]} ·{" "}
                  {formatTime(data.workflow.source.probe.durationSec)} original
                </p>
              </div>
            </div>
          )}
          {step === "original" && (
            <>
              <div className="review-workspace">
                <div className="result-column">
                  <div className="primary-player">
                    <span className="badge">Unchanged original</span>
                    <video
                      ref={originalPlayer}
                      src={data.originalUrl}
                      controls
                      preload="metadata"
                      poster={data.originalThumbnailUrl ?? undefined}
                    />
                  </div>
                  <section className="source-info">
                    <h2>Original source</h2>
                    <p className="source-path">
                      {data.workflow.source.localPath}
                    </p>
                    <p>
                      {data.workflow.source.probe.width} ×{" "}
                      {data.workflow.source.probe.height} ·{" "}
                      {data.workflow.source.probe.fps} fps · original framing
                      and audio
                    </p>
                    <p>
                      {data.workflow.source.transcriptPath
                        ? "Transcript available for review; no captions are displayed or burned in."
                        : "No transcript available. You can still review and edit this video."}
                    </p>
                    <button
                      type="button"
                      className="primary-button"
                      onClick={() => navigate("edit")}
                    >
                      Start editing
                    </button>
                  </section>
                  <ResultLinks projectId={projectId} kind="original" />
                </div>
                <ReviewPane
                  workspace={data}
                  kind="original"
                  refresh={refresh}
                  onSeek={(seconds) => {
                    if (originalPlayer.current)
                      originalPlayer.current.currentTime = seconds;
                  }}
                />
              </div>
              <LegacyClips clips={data.legacyClips} />
            </>
          )}
          {step === "edit" && (
            <FullLengthEditor workspace={data} refresh={refresh} />
          )}
          {step === "clips" && (
            <ClipStudio
              workspace={data}
              selectedClip={clip}
              selectClip={(id) => navigate("clips", id)}
              refresh={refresh}
            />
          )}
          {step === "publish" && (
            <PublishStudio
              workspace={data}
              selectedClip={clip}
              selectClip={(id) => navigate("publish", id)}
              refresh={refresh}
            />
          )}
        </>
      )}
    </>
  );
  return embedded ? stage : <PageShell stage={stage} />;
}
