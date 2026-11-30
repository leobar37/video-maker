import { useQuery } from "@tanstack/react-query";
import { createFileRoute, Link } from "@tanstack/react-router";
import { PageShell } from "../features/shared/shell";
import { getHistory } from "../features/videos/server";
import { getContentHistory } from "../features/projects/server";
import type { ContentHistoryEntry } from "../features/projects/contracts";
import { networkLabels } from "../features/projects/ContentPreview";
import { unwrap } from "../features/videos/model";
import { safeResultUrl } from "../features/videos/ResultLinks";

export function PublishedHistory() {
  const history = useQuery({
    queryKey: ["content-history"],
    queryFn: async () => {
      const [content, videos] = await Promise.all([
        getContentHistory(),
        getHistory(),
      ]);
      const rows: Array<
        ContentHistoryEntry & {
          mediaUrls?: Array<{
            url: string;
            mediaType: string;
            altText?: string;
          }>;
        }
      > = [...unwrap(content), ...unwrap(videos)];
      const seen = new Set<string>();
      return rows
        .filter((entry) => {
          const key = `${entry.projectId}:${entry.artifactId}:${entry.platform}:${entry.accountId}`;
          if (seen.has(key)) return false;
          seen.add(key);
          return true;
        })
        .sort((a, b) =>
          (b.submittedAt || "").localeCompare(a.submittedAt || ""),
        );
    },
  });
  const published =
    history.data?.filter(
      (entry) =>
        entry.state === "published" && entry.url && safeResultUrl(entry.url),
    ) || [];
  const activity =
    history.data?.filter(
      (entry) =>
        !(entry.state === "published" && entry.url && safeResultUrl(entry.url)),
    ) || [];
  return (
    <PageShell
      stage={
        <>
          <div className="page-heading">
            <div>
              <span className="eyebrow">Saved provider evidence</span>
              <h1>Published</h1>
              <p>
                Posts, threads, images and historical videos. Only
                provider-proven publications with a real URL appear as
                published.
              </p>
            </div>
          </div>
          {history.isPending && <p role="status">Loading history…</p>}
          {history.error && (
            <p role="alert" className="error-box">
              {history.error.message}
            </p>
          )}
          {history.data && !published.length && (
            <p className="empty">
              No verified published receipts with a URL yet.
            </p>
          )}
          {[
            { title: "Published", entries: published },
            {
              title: "Activity — pending, uncertain & other receipts",
              entries: activity,
            },
          ].map(
            ({ title, entries }) =>
              !!entries.length && (
                <section key={title} aria-label={title}>
                  <h2>{title}</h2>
                  <div className="history-list">
                    {entries.map((entry, index) => {
                      const label =
                        networkLabels[
                          entry.platform as keyof typeof networkLabels
                        ] || entry.platform;
                      const proven =
                        entry.state === "published" &&
                        entry.url &&
                        safeResultUrl(entry.url);
                      const media =
                        entry.mediaUrls ??
                        (entry.mediaUrl
                          ? [
                              {
                                url: entry.mediaUrl,
                                mediaType: entry.mediaType || "image/png",
                                altText: "Saved publication media",
                              },
                            ]
                          : []);
                      return (
                        <article
                          className="history-row content-history-row"
                          key={`${entry.projectId}:${entry.artifactId}:${entry.accountId}:${index}`}
                        >
                          <div>
                            <h3>{entry.title}</h3>
                            <p>
                              {label} · Account ID: {entry.accountId}
                            </p>
                            <p className="muted">
                              {entry.submittedAt
                                ? `Submitted ${new Date(entry.submittedAt).toLocaleString()}`
                                : "Submission time unavailable"}
                            </p>
                            <p className="muted">
                              Project: {entry.projectId} ·{" "}
                              {entry.pieceId
                                ? `Piece: ${entry.pieceId} · Revision: ${entry.revisionId || entry.artifactId}`
                                : `Media: ${entry.artifactId}`}
                            </p>
                            {entry.text !== undefined && (
                              <pre className="publication-copy">
                                {entry.text}
                              </pre>
                            )}
                            {media.map((file, mediaIndex) =>
                              file.mediaType.startsWith("video/") ? (
                                <video
                                  key={`${file.url}:${mediaIndex}`}
                                  src={file.url}
                                  controls
                                  preload="metadata"
                                  aria-label={
                                    file.altText || "Saved published media"
                                  }
                                />
                              ) : (
                                <img
                                  key={`${file.url}:${mediaIndex}`}
                                  src={file.url}
                                  alt={
                                    file.altText || "Saved publication media"
                                  }
                                  loading="lazy"
                                />
                              ),
                            )}
                            {entry.detail && <p>{entry.detail}</p>}
                            <Link
                              to="/projects/$projectId"
                              params={{ projectId: entry.projectId }}
                              search={
                                entry.pieceId
                                  ? { tab: "content", piece: entry.pieceId }
                                  : {
                                      tab: "video",
                                      step: "publish",
                                      clip: entry.artifactId,
                                    }
                              }
                            >
                              Review source project
                            </Link>
                          </div>
                          <div>
                            <span className="badge">
                              {proven
                                ? "Published"
                                : entry.state === "published"
                                  ? "Publication evidence incomplete"
                                  : entry.state === "pending"
                                    ? "Processing — not published"
                                    : entry.state === "uncertain"
                                      ? "Needs status check"
                                      : entry.state}
                            </span>
                            {entry.url && safeResultUrl(entry.url) && (
                              <p>
                                <a
                                  href={safeResultUrl(entry.url)}
                                  target="_blank"
                                  rel="noreferrer"
                                >
                                  View on {label} ↗
                                </a>
                              </p>
                            )}
                          </div>
                        </article>
                      );
                    })}
                  </div>
                </section>
              ),
          )}
        </>
      }
    />
  );
}
export const Route = createFileRoute("/publications")({
  component: PublishedHistory,
});
