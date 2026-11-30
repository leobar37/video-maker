import { useState } from "react";
import type { CreatorPlatform } from "@videomaker/schemas";
import type {
  ContentProjectWorkspace,
  WorkspaceContentPiece,
} from "./contracts";
import { FormSelect } from "../videos/form-controls";
import { ContentPreview, networkLabels } from "./ContentPreview";
import { ContentApproval } from "./ContentApproval";
import { ProjectFeedback } from "./ProjectFeedback";

function PieceReview({
  workspace,
  piece,
  refresh,
}: {
  workspace: ContentProjectWorkspace;
  piece: WorkspaceContentPiece;
  refresh: () => Promise<unknown>;
}) {
  const [revisionId, setRevisionId] = useState(piece.piece.currentRevisionId);
  const [network, setNetwork] = useState<CreatorPlatform | null>(null);
  const revisions = piece.revisions.some(
    (item) => item.revisionId === piece.revision.revisionId,
  )
    ? piece.revisions
    : [...piece.revisions, piece.revision];
  const revision =
    revisions.find((item) => item.revisionId === revisionId) || piece.revision;
  const platforms = Object.keys(revision.variants) as CreatorPlatform[];
  const platform =
    network && revision.variants[network] ? network : platforms[0];
  const stale = revision.contextRevisionId !== workspace.context.revisionId;
  const historical = revision.revisionId !== piece.piece.currentRevisionId;
  return (
    <div className="piece-review">
      <div className="piece-heading">
        <div>
          <h2>{revision.title}</h2>
          <p>{revision.intent}</p>
        </div>
        <FormSelect
          label="Saved revision"
          value={revision.revisionId}
          onChange={(event) => setRevisionId(event.target.value)}
        >
          {revisions.map((item) => (
            <option key={item.revisionId} value={item.revisionId}>
              {item.revisionId}
              {item.revisionId === piece.piece.currentRevisionId
                ? " · current"
                : " · history"}{" "}
              · {new Date(item.createdAt).toLocaleString()}
            </option>
          ))}
        </FormSelect>
      </div>
      {historical && (
        <p className="warning-box" role="status">
          Saved historical revision — read-only. Published receipts are never
          rewritten.
        </p>
      )}
      {stale && (
        <p className="warning-box" role="status">
          Stale context: this draft was written against{" "}
          {revision.contextRevisionId}; current brief is{" "}
          {workspace.context.revisionId}. Ask your agent to update and prepare
          again.
        </p>
      )}
      {piece.warnings.map((warning, index) => (
        <p className="warning-box" role="status" key={index}>
          {warning}
        </p>
      ))}
      <div className="content-review-layout">
        <div className="content-review-primary">
          <nav
            className="project-tabs network-tabs"
            aria-label="Network adaptations"
          >
            {platforms.map((item) => (
              <button
                type="button"
                key={item}
                aria-pressed={platform === item}
                onClick={() => setNetwork(item)}
              >
                {networkLabels[item]}
              </button>
            ))}
          </nav>
          {platform && revision.variants[platform] && (
            <ContentPreview
              workspace={workspace}
              variant={revision.variants[platform]!}
              platform={platform}
            />
          )}
          <details className="project-advanced">
            <summary>Advanced: draft sources</summary>
            <ul>
              {revision.citations.map((citation, index) => (
                <li key={index}>
                  {citation.kind === "idea"
                    ? citation.note
                    : citation.kind === "reference"
                      ? `Reference ${citation.referenceId}${citation.note ? ` · ${citation.note}` : ""}`
                      : `${citation.videoProjectId} · ${citation.clock}${citation.artifactId ? ` · ${citation.artifactId}` : ""}${citation.note ? ` · ${citation.note}` : ""}`}
                </li>
              ))}
            </ul>
            <p>
              Draft {revision.revisionId} · Context {revision.contextRevisionId}
            </p>
          </details>
        </div>
        <aside
          className="content-review-sidebar"
          aria-label="Publishing and feedback"
        >
          <ContentApproval
            key={`${revision.revisionId}:${workspace.context.revisionId}`}
            workspace={workspace}
            piece={piece}
            revision={revision}
            refresh={refresh}
          />
          <ProjectFeedback
            key={revision.revisionId}
            projectId={workspace.project.id}
            pieceId={piece.piece.pieceId}
            revisionId={revision.revisionId}
            feedback={workspace.feedback}
            refresh={refresh}
          />
        </aside>
      </div>
    </div>
  );
}
export function ProjectContent({
  workspace,
  selectedPiece,
  selectPiece,
  refresh,
}: {
  workspace: ContentProjectWorkspace;
  selectedPiece?: string;
  selectPiece: (id: string) => void;
  refresh: () => Promise<unknown>;
}) {
  const selected =
    workspace.pieces.find((piece) => piece.piece.pieceId === selectedPiece) ||
    workspace.pieces[0];
  return (
    <section className="project-content" aria-label="Project content">
      {workspace.pieces.length === 0 ? (
        <p className="empty">
          No pieces yet. Ask your agent to draft a post, thread, image or video
          adaptation for the networks you choose. A video is not required.
        </p>
      ) : (
        <>
          <FormSelect
            label="Content piece"
            value={selected?.piece.pieceId || ""}
            onChange={(event) => selectPiece(event.target.value)}
          >
            {workspace.pieces.map((piece) => (
              <option key={piece.piece.pieceId} value={piece.piece.pieceId}>
                {piece.revision.title}
              </option>
            ))}
          </FormSelect>
          {selected && (
            <PieceReview
              key={`${selected.piece.pieceId}:${selected.piece.currentRevisionId}`}
              workspace={workspace}
              piece={selected}
              refresh={refresh}
            />
          )}
        </>
      )}
    </section>
  );
}
