import type { VideoWorkspaceData } from "./contracts";

export function LegacyClips({ clips }: { clips: VideoWorkspaceData["legacyClips"] }) {
  if (clips.length === 0) return null;
  return (
    <details className="legacy-clips">
      <summary>Earlier clips — made from original</summary>
      <p>
        Watch only. These are not derived from an approved clean edit and cannot
        be published here.
      </p>
      {clips.map((item) => (
        <p key={item.clipId}>
          <a href={item.mediaUrl} target="_blank" rel="noreferrer">
            Watch {item.title}
          </a>
        </p>
      ))}
    </details>
  );
}
