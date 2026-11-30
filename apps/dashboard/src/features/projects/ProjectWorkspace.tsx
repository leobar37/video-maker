import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import type {
  ContentProjectWorkspace as Workspace,
  ProjectTab,
} from "./contracts";
import type { WorkspaceStage } from "../videos/model";
import { formatTime, unwrap } from "../videos/model";
import { PageShell } from "../shared/shell";
import { FormSelect } from "../videos/form-controls";
import { VideoWorkspace } from "../videos/VideoWorkspace";
import { getProject } from "./server";
import { ProjectContent } from "./ProjectContent";
import { ProjectFeedback } from "./ProjectFeedback";
import { networkLabels } from "./ContentPreview";

export interface ProjectSearch {
  tab: ProjectTab;
  piece?: string;
  video?: string;
  step: WorkspaceStage;
  clip?: string;
}
function ProjectOverview({
  workspace,
  refresh,
  navigate,
}: {
  workspace: Workspace;
  refresh: () => Promise<unknown>;
  navigate: (search: Partial<ProjectSearch>) => void;
}) {
  const { brief } = workspace.context;
  const openNotes = workspace.feedback.filter((item) => item.state === "open");
  return (
    <div className="project-overview">
      <section className="project-panel">
        <h2>Saved brief</h2>
        {brief.summary ? (
          <p className="saved-copy">{brief.summary}</p>
        ) : (
          <p>No brief saved yet. Continue with your agent in conversation.</p>
        )}
        {brief.thesis && (
          <p>
            <strong>Message:</strong> {brief.thesis}
          </p>
        )}
        {brief.audience && (
          <p>
            <strong>Audience:</strong> {brief.audience}
          </p>
        )}
        {brief.tone && (
          <p>
            <strong>Tone:</strong> {brief.tone}
          </p>
        )}
        {!!brief.keyPoints.length && (
          <ul>
            {brief.keyPoints.map((point, index) => (
              <li key={index}>{point}</li>
            ))}
          </ul>
        )}
        <p className="muted">
          Your agent updates context, decisions and drafts through the
          conversation. Reach can improve with network-specific copy and images;
          virality is never guaranteed.
        </p>
      </section>
      <section className="project-panel">
        <h2>Sources</h2>
        {!workspace.videos.length && (
          <p>Text-first project — no recording needed.</p>
        )}
        {workspace.videos.map((video) => (
          <button
            type="button"
            className="project-source"
            key={video.projectId}
            onClick={() =>
              navigate({
                tab: "video",
                video: video.projectId,
                step: "original",
                clip: undefined,
              })
            }
          >
            {video.title} · {formatTime(video.durationSec)} · {video.editState}
          </button>
        ))}
      </section>
      <section className="project-panel">
        <h2>Publishing identity</h2>
        {workspace.profile ? (
          <>
            <p>
              <strong>{workspace.profile.profile.name}</strong> ·{" "}
              {workspace.profile.profile.id}
            </p>
            <ul>
              {workspace.profile.targets.map((target) => (
                <li key={`${target.platform}:${target.accountId}`}>
                  {networkLabels[target.platform]} · {target.username} ·{" "}
                  <code>{target.accountId}</code>
                </li>
              ))}
            </ul>
            <p className="muted">Not remotely checked until publishing.</p>
          </>
        ) : (
          <p>
            No publishing profile selected. Ask your agent to choose an exact
            identity and accounts; the working directory never chooses a
            profile.
          </p>
        )}
      </section>
      {!!workspace.context.decisions.length && (
        <section className="project-panel">
          <h2>Saved decisions</h2>
          <ul>
            {workspace.context.decisions.map((decision) => (
              <li key={decision.id}>{decision.text}</li>
            ))}
          </ul>
        </section>
      )}
      {(!!workspace.context.references.length ||
        !!workspace.context.corrections.length) && (
        <section className="project-panel">
          <h2>References & transcript corrections</h2>
          <ul>
            {workspace.context.references.map((reference) => (
              <li key={reference.id}>
                <a href={reference.url} target="_blank" rel="noreferrer">
                  {reference.label}
                </a>
                {reference.note && <p>{reference.note}</p>}
              </li>
            ))}
            {workspace.context.corrections.map((correction) => (
              <li key={correction.id}>
                <p>
                  {correction.videoProjectId} ·{" "}
                  {formatTime(correction.startSec)}–
                  {formatTime(correction.endSec)} ·{" "}
                  {correction.approved
                    ? "Approved correction"
                    : "Proposed correction"}
                </p>
                <p>
                  <s>{correction.originalText}</s> → {correction.replacement}
                </p>
                <p>{correction.reason}</p>
              </li>
            ))}
          </ul>
        </section>
      )}
      <section className="project-panel">
        <h2>Pieces ({workspace.pieces.length})</h2>
        {workspace.pieces.map((piece) => (
          <button
            type="button"
            className="project-source"
            key={piece.piece.pieceId}
            onClick={() =>
              navigate({ tab: "content", piece: piece.piece.pieceId })
            }
          >
            {piece.revision.title} ·{" "}
            {Object.keys(piece.revision.variants)
              .map(
                (platform) =>
                  networkLabels[platform as keyof typeof networkLabels],
              )
              .join(", ")}
            {piece.warnings.length ? " · Needs attention" : ""}
          </button>
        ))}
        {!workspace.pieces.length && (
          <p>Ask your agent for a network-specific draft.</p>
        )}
      </section>
      {!!openNotes.length && (
        <section className="project-panel">
          <h2>Unresolved feedback ({openNotes.length})</h2>
          <ul>
            {openNotes.map((note) => (
              <li key={note.id}>
                {note.text}
                {note.pieceId && (
                  <button
                    type="button"
                    onClick={() =>
                      navigate({ tab: "content", piece: note.pieceId })
                    }
                  >
                    Review piece
                  </button>
                )}
              </li>
            ))}
          </ul>
        </section>
      )}
      <ProjectFeedback
        projectId={workspace.project.id}
        feedback={workspace.feedback}
        refresh={refresh}
      />
      <details className="project-advanced">
        <summary>Advanced: metadata & context history</summary>
        <p>
          Project: {workspace.project.id} · Clients:{" "}
          {workspace.project.clientIds.join(", ") || "None"}
        </p>
        <p>Current context: {workspace.context.revisionId}</p>
        {workspace.profile && (
          <p className="source-path">
            Profile: {workspace.profile.presetPath} · Snapshot:{" "}
            {workspace.profile.snapshotPath}
          </p>
        )}
        {workspace.contextHistory.map((context) => (
          <details key={context.revisionId}>
            <summary>
              {context.revisionId} ·{" "}
              {new Date(context.createdAt).toLocaleString()}
            </summary>
            <p className="saved-copy">{context.brief.summary}</p>
            <p>
              Message: {context.brief.thesis} · Audience:{" "}
              {context.brief.audience}
            </p>
            <ul>
              {context.decisions.map((decision) => (
                <li key={decision.id}>{decision.text}</li>
              ))}
            </ul>
          </details>
        ))}
      </details>
    </div>
  );
}
export function ProjectWorkspace({
  projectId,
  search,
  navigate,
}: {
  projectId: string;
  search: ProjectSearch;
  navigate: (search: Partial<ProjectSearch>) => void;
}) {
  const query = useQuery({
    queryKey: ["content-project", projectId],
    queryFn: async () => unwrap(await getProject({ data: { projectId } })),
  });
  const workspace = query.data;
  const selectedVideo =
    workspace?.videos.find((video) => video.projectId === search.video) ||
    workspace?.videos.find((video) => video.projectId === projectId) ||
    workspace?.videos[0];
  const refresh = async () => {
    await query.refetch();
  };
  return (
    <PageShell
      stage={
        <>
          <Link to="/" className="back-link">
            ← Back to Projects
          </Link>
          {query.isPending && <p role="status">Loading project…</p>}
          {query.error && (
            <p className="error-box" role="alert">
              {query.error.message}
            </p>
          )}
          {workspace && (
            <>
              <div className="page-heading">
                <div>
                  <span className="eyebrow">Content project</span>
                  <h1>{workspace.project.name}</h1>
                  <p>
                    {workspace.videos.length} recordings ·{" "}
                    {workspace.pieces.length} pieces ·{" "}
                    {
                      workspace.feedback.filter((note) => note.state === "open")
                        .length
                    }{" "}
                    open notes
                  </p>
                </div>
              </div>
              <nav className="project-tabs" aria-label="Project sections">
                {(
                  [
                    "overview",
                    ...(workspace.videos.length ? ["video"] : []),
                    "content",
                  ] as ProjectTab[]
                ).map((tab) => (
                  <button
                    key={tab}
                    type="button"
                    aria-pressed={search.tab === tab}
                    onClick={() => navigate({ tab })}
                  >
                    {tab === "overview"
                      ? "Overview"
                      : tab === "video"
                        ? "Video"
                        : "Content"}
                  </button>
                ))}
              </nav>
              {search.tab === "overview" && (
                <ProjectOverview
                  workspace={workspace}
                  refresh={refresh}
                  navigate={navigate}
                />
              )}
              {search.tab === "content" && (
                <ProjectContent
                  workspace={workspace}
                  selectedPiece={search.piece}
                  selectPiece={(piece) => navigate({ tab: "content", piece })}
                  refresh={refresh}
                />
              )}
              {search.tab === "video" &&
                (selectedVideo ? (
                  <section aria-label="Project video workspace">
                    {workspace.videos.length > 1 && (
                      <FormSelect
                        label="Recording source"
                        value={selectedVideo.projectId}
                        onChange={(event) =>
                          navigate({
                            video: event.target.value,
                            step: "original",
                            clip: undefined,
                          })
                        }
                      >
                        {workspace.videos.map((video) => (
                          <option key={video.projectId} value={video.projectId}>
                            {video.title}
                          </option>
                        ))}
                      </FormSelect>
                    )}
                    <VideoWorkspace
                      key={selectedVideo.projectId}
                      embedded
                      projectId={selectedVideo.projectId}
                      step={search.step}
                      clip={search.clip}
                      navigate={(step, clip) =>
                        navigate({
                          tab: "video",
                          video: selectedVideo.projectId,
                          step,
                          clip,
                        })
                      }
                    />
                  </section>
                ) : (
                  <p className="empty">
                    This project has no recording. Review its posts in Content
                    instead.
                  </p>
                ))}
            </>
          )}
        </>
      }
    />
  );
}
