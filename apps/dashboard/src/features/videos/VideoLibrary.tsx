import { useMutation, useQuery } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { PageShell } from "../shared/shell";
import type { VideoLibraryItem } from "./contracts";
import { getLibrary, getToken, openSource } from "./server";
import { editLabels, formatTime, unwrap } from "./model";

export function SourceCard({
  item,
  onOpen,
  disabled = false,
}: {
  item: VideoLibraryItem;
  onOpen: () => void;
  disabled?: boolean;
}) {
  return (
    <button
      type="button"
      className="source-card"
      onClick={onOpen}
      disabled={disabled}
    >
      <div className="source-thumbnail">
        {item.thumbnailUrl ? (
          <img src={item.thumbnailUrl} alt="" loading="lazy" />
        ) : (
          <span>Thumbnail unavailable</span>
        )}
        <span className="duration">{formatTime(item.originalDurationSec)}</span>
      </div>
      <div className="source-card-body">
        <span className="eyebrow">From Mac</span>
        <h2>{item.title}</h2>
        <span className="badge">{editLabels[item.editState]}</span>
        <p>
          {item.clipCount} clips · {item.publishedCount} publications
        </p>
        <span className="open-label">Open editor →</span>
      </div>
    </button>
  );
}
export function VideoLibrary() {
  const navigate = useNavigate();
  const library = useQuery({
    queryKey: ["videos"],
    queryFn: async () => unwrap(await getLibrary()),
  });
  const open = useMutation({
    mutationFn: async (item: VideoLibraryItem) => {
      const projectId =
        item.projectId ??
        unwrap(
          await openSource({
            data: { sourceKey: item.sourceKey, csrf: await getToken() },
          }),
        ).projectId;
      await navigate({
        to: "/projects/$projectId",
        params: { projectId },
        search: { step: "original" },
      });
    },
  });
  return (
    <PageShell
      stage={
        <>
          <div className="page-heading">
            <div>
              <span className="eyebrow">Your source library</span>
              <h1>My videos</h1>
              <p>
                Review the original. Make a clean full-length edit. Then create
                clips.
              </p>
            </div>
          </div>
          {library.isPending && <p role="status">Loading videos…</p>}
          {(library.error || open.error) && (
            <p role="alert" className="error-box">
              {(library.error ?? open.error)?.message}
            </p>
          )}
          {library.data?.length === 0 && (
            <p className="empty">
              No imported videos yet. Videos imported from your Mac appear here,
              even without clips.
            </p>
          )}
          <div className="video-library">
            {library.data?.map((item) => (
              <SourceCard
                key={item.sourceKey}
                item={item}
                onOpen={() => open.mutate(item)}
                disabled={open.isPending}
              />
            ))}
          </div>
        </>
      }
    />
  );
}
