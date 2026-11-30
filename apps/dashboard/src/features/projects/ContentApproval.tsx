import { useState } from "react";
import { useMutation } from "@tanstack/react-query";
import type {
  ContentPieceRevision,
  CreatorPlatform,
} from "@videomaker/schemas";
import type {
  ContentProjectWorkspace,
  WorkspaceContentPiece,
} from "./contracts";
import { FormCheckbox } from "../videos/form-controls";
import { getToken } from "../videos/server";
import { unwrap } from "../videos/model";
import { safeResultUrl } from "../videos/ResultLinks";
import { checkContent, prepareContent, publishContent } from "./server";
import { ContentPreview, networkLabels } from "./ContentPreview";

export function ContentApproval({
  workspace,
  piece,
  revision,
  refresh,
}: {
  workspace: ContentProjectWorkspace;
  piece: WorkspaceContentPiece;
  revision: ContentPieceRevision;
  refresh: () => Promise<unknown>;
}) {
  const [accounts, setAccounts] = useState<string[]>([]);
  const [confirmed, setConfirmed] = useState<string | null>(null);
  const publish = useMutation({
    mutationFn: async (
      publication: WorkspaceContentPiece["publications"][number],
    ) => {
      unwrap(
        await publishContent({
          data: {
            projectId: workspace.project.id,
            publicationId: publication.publicationId,
            digest: publication.digest,
            confirm: true,
            csrf: await getToken(),
          },
        }),
      );
      setConfirmed(null);
      await refresh();
    },
  });
  const check = useMutation({
    mutationFn: async (publicationId: string) => {
      unwrap(
        await checkContent({
          data: {
            projectId: workspace.project.id,
            publicationId,
            csrf: await getToken(),
          },
        }),
      );
      await refresh();
    },
  });
  const prepare = useMutation({
    mutationFn: async () => {
      unwrap(
        await prepareContent({
          data: {
            projectId: workspace.project.id,
            pieceId: piece.piece.pieceId,
            revisionId: revision.revisionId,
            accountIds: accounts,
            csrf: await getToken(),
          },
        }),
      );
      setConfirmed(null);
      await refresh();
    },
  });
  const current =
    revision.revisionId === piece.piece.currentRevisionId &&
    revision.contextRevisionId === workspace.context.revisionId;
  const publications = piece.publications.filter(
    (publication) => publication.revisionId === revision.revisionId,
  );
  return (
    <section className="content-approval" aria-label="Publication approval">
      <h2>Publishing review</h2>
      {!publications.length && (
        <p>
          Your agent can prepare a publication with the exact accounts, copy and
          media for a final review. Nothing publishes automatically.
        </p>
      )}
      {publications.map((publication) => {
        const targets = publication.accountIds.map((id) =>
          workspace.profile?.targets.find((target) => target.accountId === id),
        );
        const ready =
          current &&
          publication.state === "prepared" &&
          publication.reviewReady &&
          publication.contextRevisionId === workspace.context.revisionId &&
          publication.profileSha256 === workspace.profile?.presetSha256 &&
          !workspace.feedback.some(
            (note) =>
              note.state === "open" &&
              (!note.pieceId || note.pieceId === piece.piece.pieceId),
          ) &&
          targets.every(
            (target) => target && revision.variants[target.platform],
          );
        const confirmationKey = `${publication.publicationId}:${publication.digest}:${workspace.context.revisionId}:${workspace.profile?.presetSha256}`;
        const platforms = [
          ...new Set(
            targets.flatMap((target) => (target ? [target.platform] : [])),
          ),
        ];
        return (
          <article
            className="publication-review"
            key={publication.publicationId}
          >
            <p>
              <span className="badge">
                {publication.state === "prepared"
                  ? ready
                    ? "Ready for final approval"
                    : "Not ready — ask your agent to prepare again"
                  : publication.state === "published" &&
                      publication.results.some(
                        (result) =>
                          result.state === "published" &&
                          result.url &&
                          safeResultUrl(result.url),
                      )
                    ? "Published receipt"
                    : publication.state === "published"
                      ? "Publication evidence incomplete"
                      : publication.state}
              </span>
            </p>
            <h3>Exact selected accounts</h3>
            <ul>
              {publication.accountIds.map((id, index) => (
                <li key={id}>
                  {targets[index]
                    ? `${networkLabels[targets[index]!.platform]} · ${targets[index]!.username}`
                    : "Account identity unavailable"}{" "}
                  · <code>{id}</code>
                </li>
              ))}
            </ul>
            <p className="muted">
              Not remotely checked until publishing. A successful submission is
              not proof of publication.
            </p>
            {publication.state === "prepared" && (
              <details className="prepared-destinations">
                <summary>Review all selected destinations</summary>
                <div aria-label="Final publication payload">
                  {publication.targets
                    ? publication.targets.map((target) => (
                        <section
                          key={`${target.platform}:${target.accountId}`}
                          aria-label={`Prepared payload for ${target.accountId}`}
                        >
                          <p>
                            Account: <code>{target.accountId}</code>
                          </p>
                          <ContentPreview
                            workspace={workspace}
                            variant={target.variant}
                            platform={target.platform}
                          />
                          <details>
                            <summary>Exact prepared media files</summary>
                            {target.media.length ? (
                              target.media.map((file, index) => (
                                <div key={`${file.sha256}:${index}`}>
                                  <p className="source-path">{file.file}</p>
                                  <p>
                                    {file.mediaType} · {file.width} ×{" "}
                                    {file.height}
                                  </p>
                                  <p className="digest">
                                    SHA-256: {file.sha256}
                                  </p>
                                </div>
                              ))
                            ) : (
                              <p>Text only — no media.</p>
                            )}
                          </details>
                        </section>
                      ))
                    : platforms.map(
                        (platform: CreatorPlatform) =>
                          revision.variants[platform] && (
                            <ContentPreview
                              key={platform}
                              workspace={workspace}
                              variant={revision.variants[platform]!}
                              platform={platform}
                            />
                          ),
                      )}
                </div>
              </details>
            )}
            {ready && (
              <>
                <FormCheckbox
                  label="I approve this exact copy, media and selected accounts"
                  checked={confirmed === confirmationKey}
                  onChange={(event) =>
                    setConfirmed(event.target.checked ? confirmationKey : null)
                  }
                />
                <button
                  type="button"
                  className="primary-button"
                  disabled={confirmed !== confirmationKey || publish.isPending}
                  onClick={() => publish.mutate(publication)}
                >
                  Publish approved content
                </button>
              </>
            )}
            {(publication.state === "pending" ||
              publication.state === "uncertain") && (
              <>
                <p>
                  Check reconciles the saved operation; it never retries
                  publication.
                </p>
                <button
                  type="button"
                  disabled={check.isPending}
                  onClick={() => check.mutate(publication.publicationId)}
                >
                  Check status
                </button>
              </>
            )}
            {publication.results.map((result, index) => (
              <div
                className="saved-receipt"
                key={`${result.accountId}:${index}`}
              >
                <p>
                  {networkLabels[result.platform]} ·{" "}
                  {result.accountId || "Account ID unavailable"} ·{" "}
                  {result.state === "published" &&
                  result.url &&
                  safeResultUrl(result.url)
                    ? "Published"
                    : result.state === "published"
                      ? "Evidence incomplete"
                      : result.state}
                </p>
                {result.detail && <p>{result.detail}</p>}
                {result.url && safeResultUrl(result.url) && (
                  <a
                    href={safeResultUrl(result.url)}
                    target="_blank"
                    rel="noreferrer"
                  >
                    View saved provider URL
                  </a>
                )}
              </div>
            ))}
            <details>
              <summary>Saved publication record</summary>
              <p>
                {publication.publicationId} ·{" "}
                {new Date(publication.createdAt).toLocaleString()}
              </p>
              <p className="digest">Digest: {publication.digest}</p>
              <p>
                Revision: {publication.revisionId} · Context:{" "}
                {publication.contextRevisionId}
              </p>
            </details>
          </article>
        );
      })}
      {(publish.error || check.error || prepare.error) && (
        <p role="alert">
          {(publish.error || check.error || prepare.error)?.message}
        </p>
      )}
      <details className="project-advanced">
        <summary>Advanced: prepare an exact account subset</summary>
        <p>
          Prefer preparation through your agent. This creates a review record
          only; it does not approve, upload or publish.
        </p>
        {workspace.profile?.targets
          .filter((target) => !!revision.variants[target.platform])
          .map((target) => (
            <FormCheckbox
              key={target.accountId}
              label={`${networkLabels[target.platform]} · ${target.username} · ${target.accountId}`}
              checked={accounts.includes(target.accountId)}
              onChange={(event) => {
                setConfirmed(null);
                setAccounts((previous) =>
                  event.target.checked
                    ? [...previous, target.accountId]
                    : previous.filter((id) => id !== target.accountId),
                );
              }}
            />
          ))}
        <button
          type="button"
          disabled={!current || !accounts.length || prepare.isPending}
          onClick={() => prepare.mutate()}
        >
          Prepare selected accounts for review
        </button>
        {!workspace.profile && (
          <p>
            No publishing profile selected. Ask your agent to choose an exact
            identity.
          </p>
        )}
      </details>
    </section>
  );
}
