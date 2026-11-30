import { useEffect, useState } from "react";
import { useMutation } from "@tanstack/react-query";
import type { VideoPublication, VideoWorkspaceData } from "./contracts";
import { getToken, prepareMedia, publishMedia, refreshMedia } from "./server";
import { unwrap } from "./model";
import {
  FormCheckbox,
  FormInput,
  FormSelect,
  FormTextarea,
} from "./form-controls";
import { ResultLinks } from "./ResultLinks";

export const publicationLabels: Record<VideoPublication["state"], string> = {
  "not-published": "Not published",
  prepared: "Ready for final review",
  published: "Published",
  pending: "Processing",
  uncertain: "Needs status check",
  failed: "Failed",
};
export function PublishStudio({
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
  const { workflow, edition } = workspace;
  const approved =
    !!workflow.approvedEditionId &&
    edition?.editionId === workflow.approvedEditionId;
  const eligibleClips = workspace.clips.filter(
    (clip) => clip.editionId === workflow.approvedEditionId,
  );
  const clip = eligibleClips.find((item) => item.clipId === selectedClip);
  const kind = selectedClip ? ("clip" as const) : ("edition" as const);
  const artifactId =
    clip?.clipId ??
    (!selectedClip && approved ? edition?.editionId : undefined);
  const profile = workspace.publishingProfile;
  const draft = workspace.socialDrafts?.find(
    (item) =>
      item.kind === kind &&
      item.artifactId === artifactId &&
      item.presetSha256 === profile?.presetSha256,
  );
  const { updatedAt: profileUpdatedAt, ...profileBinding } = profile ?? {};
  const { updatedAt: draftUpdatedAt, ...draftBinding } = draft ?? {};
  void profileUpdatedAt;
  void draftUpdatedAt;
  const [title, setTitle] = useState(clip?.title ?? workflow.title);
  const [description, setDescription] = useState("");
  const [accounts, setAccounts] = useState<string[]>([]);
  const [agentCopy, setAgentCopy] = useState(false);
  const [prepared, setPrepared] = useState<{
    fingerprint: string;
    publication: VideoPublication;
  } | null>(null);
  const [checked, setChecked] = useState<VideoPublication | null>(null);
  const [confirmed, setConfirmed] = useState(false);
  const [invalidatedExisting, setInvalidatedExisting] = useState(false);
  const fingerprint = JSON.stringify({
    kind,
    artifactId,
    title,
    description,
    accountIds: [...accounts].sort(),
    profile: profileBinding,
    draft: draftBinding,
    agentCopy,
  });
  const ready =
    prepared?.fingerprint === fingerprint &&
    prepared.publication.digest &&
    prepared.publication.state === "prepared";
  useEffect(() => {
    if (prepared && prepared.fingerprint !== fingerprint) {
      setPrepared(null);
      setConfirmed(false);
    }
  }, [fingerprint, prepared]);
  const existing =
    workspace.publications.find(
      (item) => item.artifactId === artifactId && item.kind === kind,
    ) ?? clip?.publication;
  const reloadReady =
    !invalidatedExisting &&
    !!draft &&
    !!profile &&
    existing?.reviewReady &&
    existing.state === "prepared" &&
    !!existing.digest;
  const finalPublication = ready
    ? prepared?.publication
    : reloadReady
      ? existing
      : undefined;
  const exactAgentCopy = agentCopy || !!reloadReady;
  useEffect(() => {
    setConfirmed(false);
  }, [fingerprint]);
  const receipt =
    checked?.artifactId === artifactId
      ? checked
      : prepared?.fingerprint === fingerprint
        ? prepared.publication
        : existing;
  function invalidate() {
    setPrepared(null);
    setConfirmed(false);
    setInvalidatedExisting(true);
  }
  const action = useMutation({
    mutationFn: async (operation: () => Promise<void>) => {
      await operation();
      await refresh();
    },
  });
  return (
    <>
      <div className="review-workspace">
        <div className="result-column">
          <FormSelect
            label="Media to publish"
            value={selectedClip ?? ""}
            onChange={(event) => {
              invalidate();
              selectClip(event.target.value || undefined);
              const next = eligibleClips.find(
                (item) => item.clipId === event.target.value,
              );
              setTitle(next?.title ?? workflow.title);
            }}
          >
            <option value="" disabled={!approved}>
              Approved full-length edit
              {edition ? ` — ${edition.editionId}` : ""}
            </option>
            {eligibleClips.map((item) => (
              <option key={item.clipId} value={item.clipId}>
                {item.title} — Full edit {item.editionId}
              </option>
            ))}
          </FormSelect>
          {!artifactId && (
            <p role="alert">
              Approve a clean edit and select an eligible output before
              preparing an upload.
            </p>
          )}
          {artifactId && (
            <div className="primary-player">
              <span className="badge">
                {kind === "clip"
                  ? `Clip ${artifactId} · parent ${clip?.editionId}`
                  : `Approved full edit ${artifactId}`}
              </span>
              <video
                key={artifactId}
                src={clip?.mediaUrl ?? workspace.editionUrl ?? undefined}
                controls
                preload="metadata"
                poster={clip?.coverUrl}
              />
            </div>
          )}
          {artifactId && (
            <ResultLinks
              projectId={workflow.projectId}
              kind={kind}
              artifactId={artifactId}
            />
          )}
        </div>
        <section className="agent-publishing">
          <h2>Publishing copy</h2>
          {profile ? (
            <>
              <h3>{profile.profile.name}</h3>
              <ul>
                {profile.targets.map((target) => (
                  <li key={`${target.platform}:${target.accountId}`}>
                    {target.platform} · {target.username} · Account ID:{" "}
                    {target.accountId}
                  </li>
                ))}
              </ul>
            </>
          ) : (
            <p>Ask the agent to choose profile</p>
          )}
          {draft ? (
            Object.entries(draft.platformContent).map(
              ([platform, copy]) =>
                copy && (
                  <article className="copy-card" key={platform}>
                    <h3>{platform}</h3>
                    <strong>{copy.title}</strong>
                    <p className="preserve-lines">{copy.description}</p>
                  </article>
                ),
            )
          ) : (
            <p>
              Ask the agent to prepare descriptions for the selected result.
            </p>
          )}
          <p className="muted">
            A plan or draft is not published. Final confirmation is always
            required.
          </p>
          {artifactId && draft && profile && (
            <button
              type="button"
              disabled={
                action.isPending ||
                receipt?.state === "published" ||
                receipt?.state === "pending" ||
                receipt?.state === "uncertain"
              }
              onClick={() =>
                action.mutate(async () => {
                  const exactAccounts = draft.accountIds;
                  const selectedTargets = profile.targets.filter((target) =>
                    exactAccounts.includes(target.accountId),
                  );
                  if (
                    exactAccounts.length === 0 ||
                    exactAccounts.some(
                      (id) =>
                        !selectedTargets.some(
                          (target) => target.accountId === id,
                        ),
                    ) ||
                    selectedTargets.some(
                      (target) => !draft.platformContent[target.platform],
                    )
                  )
                    throw new Error(
                      "Ask the agent to prepare descriptions for every selected destination.",
                    );
                  const firstCopy = selectedTargets
                    .map((target) => draft.platformContent[target.platform])
                    .find(Boolean);
                  if (!firstCopy)
                    throw new Error("No publishing copy is available.");
                  const publication = unwrap(
                    await prepareMedia({
                      data: {
                        projectId: workflow.projectId,
                        kind,
                        artifactId,
                        title: firstCopy.title,
                        description: firstCopy.description,
                        accountIds: exactAccounts,
                        platformContent: draft.platformContent,
                        csrf: await getToken(),
                      },
                    }),
                  );
                  setAgentCopy(true);
                  setInvalidatedExisting(true);
                  setPrepared({
                    fingerprint: JSON.stringify({
                      kind,
                      artifactId,
                      title,
                      description,
                      accountIds: [...accounts].sort(),
                      profile: profileBinding,
                      draft: draftBinding,
                      agentCopy: true,
                    }),
                    publication,
                  });
                  setChecked(null);
                  setConfirmed(false);
                })
              }
            >
              Prepare exact copy for final review
            </button>
          )}
        </section>
      </div>
      <details className="advanced-editing">
        <summary>Advanced publishing</summary>
        <section className="publish-form">
          <h2>Review exact media and destinations</h2>
          <p className="muted">
            Preparation is not publication. Publishing requires a separate
            explicit confirmation.
          </p>
          <div className="form-grid">
            <FormInput
              label="Publication title"
              value={title}
              onChange={(event) => {
                invalidate();
                setTitle(event.target.value);
              }}
            />
            <FormTextarea
              label="Description"
              rows={4}
              value={description}
              onChange={(event) => {
                invalidate();
                setDescription(event.target.value);
              }}
            />
          </div>
          <fieldset className="destinations">
            <legend>Exact destination accounts</legend>
            {workspace.destinations.length === 0 && (
              <p>No configured destinations.</p>
            )}
            {workspace.destinations.map((destination) => (
              <FormCheckbox
                key={`${destination.platform}:${destination.accountId}`}
                label={`${destination.platform} · ${destination.username} · Account ID: ${destination.accountId}`}
                checked={accounts.includes(destination.accountId)}
                onChange={(event) => {
                  invalidate();
                  setAccounts((current) =>
                    event.target.checked
                      ? [...current, destination.accountId]
                      : current.filter((id) => id !== destination.accountId),
                  );
                }}
              />
            ))}
          </fieldset>
          <button
            type="button"
            disabled={
              action.isPending ||
              !artifactId ||
              !title.trim() ||
              !description.trim() ||
              accounts.length === 0 ||
              receipt?.state === "published" ||
              receipt?.state === "pending" ||
              receipt?.state === "uncertain"
            }
            onClick={() =>
              action.mutate(async () => {
                setAgentCopy(false);
                setInvalidatedExisting(true);
                if (!artifactId) return;
                const publication = unwrap(
                  await prepareMedia({
                    data: {
                      projectId: workflow.projectId,
                      kind,
                      artifactId,
                      title,
                      description,
                      accountIds: accounts,
                      csrf: await getToken(),
                    },
                  }),
                );
                setPrepared({
                  fingerprint: JSON.stringify({
                    kind,
                    artifactId,
                    title,
                    description,
                    accountIds: [...accounts].sort(),
                    profile: profileBinding,
                    draft: draftBinding,
                    agentCopy: false,
                  }),
                  publication,
                });
                setChecked(null);
                setConfirmed(false);
              })
            }
          >
            Prepare upload
          </button>
        </section>
      </details>
      <section>
        {finalPublication && (
          <section className="publish-confirmation">
            <h3>Final publication review</h3>
            {exactAgentCopy && draft ? (
              Object.entries(draft.platformContent).map(
                ([platform, copy]) =>
                  copy && (
                    <article key={platform}>
                      <h4>{platform}</h4>
                      <strong>{copy.title}</strong>
                      <p className="preserve-lines">{copy.description}</p>
                    </article>
                  ),
              )
            ) : (
              <>
                <p>{title}</p>
                <p className="preserve-lines">{description}</p>
              </>
            )}
            <p>
              Media: {kind} {artifactId} · Approved edit:{" "}
              {workflow.approvedEditionId}
            </p>
            <p>
              Accounts:{" "}
              {(exactAgentCopy ? (draft?.accountIds ?? []) : accounts).join(
                ", ",
              )}
            </p>
            <p className="digest">
              Digest: <code>{finalPublication.digest}</code>
            </p>
            <FormCheckbox
              label="I confirm this exact media, copy and account selection"
              checked={confirmed}
              onChange={(event) => setConfirmed(event.target.checked)}
            />
            <button
              type="button"
              className="primary-button"
              disabled={action.isPending || !confirmed}
              onClick={() =>
                action.mutate(async () => {
                  if (!finalPublication.digest)
                    throw new Error(
                      "Prepare this exact selection again before publishing.",
                    );
                  setChecked({ ...finalPublication, state: "uncertain" });
                  setInvalidatedExisting(true);
                  setPrepared(null);
                  setConfirmed(false);
                  const publication = unwrap(
                    await publishMedia({
                      data: {
                        projectId: workflow.projectId,
                        publicationId: finalPublication.publicationId,
                        digest: finalPublication.digest,
                        csrf: await getToken(),
                      },
                    }),
                  );
                  setChecked(publication);
                })
              }
            >
              Publish
            </button>
          </section>
        )}
        {action.error && (
          <p role="alert" className="error-box">
            {action.error.message}
          </p>
        )}
        {receipt && (
          <section className="publication-status">
            <h3>{publicationLabels[receipt.state]}</h3>
            <p>Publication {receipt.publicationId}</p>
            {receipt.results.map((result, index) => (
              <pre key={index}>{JSON.stringify(result, null, 2)}</pre>
            ))}
            <button
              type="button"
              disabled={action.isPending}
              onClick={() =>
                action.mutate(async () => {
                  setChecked(
                    unwrap(
                      await refreshMedia({
                        data: {
                          projectId: workflow.projectId,
                          publicationId: receipt.publicationId,
                          csrf: await getToken(),
                        },
                      }),
                    ),
                  );
                })
              }
            >
              Check status
            </button>
          </section>
        )}
      </section>
    </>
  );
}
