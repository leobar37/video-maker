import { useQuery } from "@tanstack/react-query";
import {
  contentVariantText,
  type CreatorPlatform,
  type ContentNetworkVariant,
  type ContentVideoRef,
} from "@videomaker/schemas";
import type { ContentProjectWorkspace } from "./contracts";
import { getContentAssetLinks } from "./server";
import { getArtifactLinks } from "../videos/server";
import { unwrap } from "../videos/model";
import { safeResultUrl } from "../videos/ResultLinks";

export const networkLabels: Record<CreatorPlatform, string> = {
  twitter: "X",
  linkedin: "LinkedIn",
  instagram: "Instagram",
  facebook: "Facebook",
  youtube: "YouTube",
  tiktok: "TikTok",
};

function AssetPreview({
  workspace,
  assetId,
  platform,
}: {
  workspace: ContentProjectWorkspace;
  assetId: string;
  platform: CreatorPlatform;
}) {
  const item = workspace.assets.find(
    (entry) => entry.asset.assetId === assetId,
  );
  const links = useQuery({
    queryKey: ["content-asset-links", workspace.project.id, assetId, platform],
    queryFn: async () =>
      unwrap(
        await getContentAssetLinks({
          data: { projectId: workspace.project.id, assetId, platform },
        }),
      ),
    enabled: !!item,
  });
  if (!item) return <p role="alert">Saved media unavailable: {assetId}</p>;
  const { asset } = item;
  const url = item.variantUrls[platform] || item.originalUrl;
  const openUrl = links.data && safeResultUrl(links.data.url);
  const transcriptUrl =
    links.data?.transcriptUrl && safeResultUrl(links.data.transcriptUrl);
  return (
    <figure className="content-asset">
      {asset.kind === "image" ? (
        <img src={url} alt={asset.altText} loading="lazy" />
      ) : (
        <video
          src={url}
          controls
          preload="metadata"
          aria-label={asset.altText}
        />
      )}
      <figcaption>
        <p>{asset.altText}</p>
        <span className="badge">
          {asset.origin === "attachment"
            ? "Attached image"
            : asset.origin === "graphic"
              ? "Generated graphic"
              : "Rendered edited clip"}
        </span>
        {asset.recipe.kind === "edited-clip" && (
          <p>
            {asset.recipe.captions
              ? "Burned-in captions"
              : "No burned-in captions"}{" "}
            ·{" "}
            {asset.recipe.layout === "crop"
              ? "Reframed crop"
              : "Blurred background layout"}{" "}
            ·{" "}
            {asset.recipe.normalizeAudio
              ? "Normalized audio"
              : "Original audio level"}
          </p>
        )}
        {asset.sourceFile && (
          <p className="source-path">Source: {asset.sourceFile}</p>
        )}
        <div className="control-row">
          {openUrl && (
            <a href={openUrl} target="_blank" rel="noreferrer">
              {asset.kind === "video" ? "Open MP4" : "Open file"}
            </a>
          )}
          {links.data && safeResultUrl(links.data.downloadUrl) && (
            <a href={safeResultUrl(links.data.downloadUrl)} download>
              Download file
            </a>
          )}
          {links.data && safeResultUrl(links.data.reviewUrl) && (
            <a
              href={safeResultUrl(links.data.reviewUrl)}
              target="_blank"
              rel="noreferrer"
            >
              Review file
            </a>
          )}
          {asset.kind === "video" && transcriptUrl && (
            <a href={transcriptUrl} target="_blank" rel="noreferrer">
              Transcript
            </a>
          )}
        </div>
        {links.error && (
          <p role="alert">File links unavailable: {links.error.message}</p>
        )}
        <details>
          <summary>File provenance</summary>
          <p className="source-path">
            {asset.variants[platform]?.file || asset.original.file}
          </p>
          <p className="digest">
            SHA-256: {asset.variants[platform]?.sha256 || asset.original.sha256}
          </p>
        </details>
      </figcaption>
    </figure>
  );
}
function VideoReferencePreview({ reference }: { reference: ContentVideoRef }) {
  const links = useQuery({
    queryKey: [
      "artifact-links",
      reference.videoProjectId,
      reference.kind,
      reference.artifactId,
    ],
    queryFn: async () =>
      unwrap(
        await getArtifactLinks({
          data: {
            projectId: reference.videoProjectId,
            kind: reference.kind,
            artifactId: reference.artifactId,
          },
        }),
      ),
  });
  return (
    <div className="content-asset">
      <p>
        {reference.kind === "edition"
          ? "Clean full-length edition — not a captioned adaptation"
          : "Saved clip output"}{" "}
        · {reference.artifactId}
      </p>
      {links.data && (
        <>
          <video
            src={links.data.mp4Url}
            controls
            preload="metadata"
            aria-label="Saved video output"
          />
          {safeResultUrl(links.data.mp4Url) && (
            <a
              href={safeResultUrl(links.data.mp4Url)}
              target="_blank"
              rel="noreferrer"
            >
              Open MP4
            </a>
          )}
        </>
      )}
      {links.isPending && <p role="status">Loading saved video…</p>}
      {links.error && <p role="alert">{links.error.message}</p>}
    </div>
  );
}
export function ContentPreview({
  workspace,
  variant,
  platform,
}: {
  workspace: ContentProjectWorkspace;
  variant: ContentNetworkVariant;
  platform: CreatorPlatform;
}) {
  return (
    <section
      className="network-preview"
      aria-label={`${networkLabels[platform]} publication preview`}
    >
      <div className="control-row">
        <h3>{networkLabels[platform]}</h3>
        <span className="badge">{variant.format}</span>
      </div>
      {variant.title && <h4>{variant.title}</h4>}
      {variant.format === "thread" ? (
        <>
          <p className="muted">
            Native thread · exact ordered entries. Status applies to the whole
            operation, not individual tweet URLs.
          </p>
          <ol className="thread-preview">
            {variant.thread?.map((entry, index) => (
              <li key={index}>
                <pre className="publication-copy">{entry.text}</pre>
                {entry.imageAssetIds.map((id) => (
                  <AssetPreview
                    key={id}
                    workspace={workspace}
                    assetId={id}
                    platform={platform}
                  />
                ))}
              </li>
            ))}
          </ol>
        </>
      ) : (
        <pre className="publication-copy">{contentVariantText(variant)}</pre>
      )}
      {variant.imageAssetIds.map((id) => (
        <AssetPreview
          key={id}
          workspace={workspace}
          assetId={id}
          platform={platform}
        />
      ))}
      {variant.videoAssetId && (
        <AssetPreview
          workspace={workspace}
          assetId={variant.videoAssetId}
          platform={platform}
        />
      )}
      {variant.video && <VideoReferencePreview reference={variant.video} />}
      {variant.adaptationNote && (
        <details>
          <summary>Adaptation context (not published copy)</summary>
          <p>{variant.adaptationNote}</p>
        </details>
      )}
    </section>
  );
}
