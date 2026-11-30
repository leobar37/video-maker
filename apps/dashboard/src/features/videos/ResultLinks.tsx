import { useQuery } from "@tanstack/react-query";
import { getArtifactLinks } from "./server";
import { unwrap } from "./model";

export function safeResultUrl(value: string) {
  try {
    const url = new URL(value);
    return ["http:", "https:"].includes(url.protocol) &&
      !["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)
      ? value
      : undefined;
  } catch {
    return undefined;
  }
}
export function ResultLinks({
  projectId,
  kind,
  artifactId,
}: {
  projectId: string;
  kind: "original" | "edition" | "clip";
  artifactId?: string;
}) {
  const links = useQuery({
    queryKey: ["artifact-links", projectId, kind, artifactId],
    queryFn: async () =>
      unwrap(await getArtifactLinks({ data: { projectId, kind, artifactId } })),
  });
  const data = links.data;
  const mp4 = data && safeResultUrl(data.mp4Url);
  const download = data && safeResultUrl(data.downloadUrl);
  const transcript = data?.transcriptUrl && safeResultUrl(data.transcriptUrl);
  return (
    <section className="result-links" aria-label="Result links">
      {links.isPending && <p role="status">Loading direct links…</p>}
      {links.error && (
        <p role="alert">Direct links unavailable: {links.error.message}</p>
      )}
      {data && (!mp4 || !download) && (
        <p role="alert">
          Direct links unavailable: a remotely accessible URL is required.
        </p>
      )}
      <div className="control-row">
        {mp4 && (
          <a href={mp4} target="_blank" rel="noreferrer">
            Open MP4
          </a>
        )}
        {download && (
          <a href={download} download>
            Download
          </a>
        )}
        {transcript && (
          <a href={transcript} target="_blank" rel="noreferrer">
            Transcript
          </a>
        )}
      </div>
      {data && (
        <details className="file-fingerprint">
          <summary>Verified file fingerprint</summary>
          <small className="digest">
            SHA-256: <code>{data.sha256}</code>
          </small>
        </details>
      )}
    </section>
  );
}
