import { useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { PageShell } from "../shared/shell";
import { FormTextarea } from "../videos/form-controls";
import { SourceCard } from "../videos/VideoLibrary";
import { getToken, openSource } from "../videos/server";
import { unwrap } from "../videos/model";
import type { VideoLibraryItem } from "../videos/contracts";
import { createIdea, getProjects, openProject } from "./server";

export function ProjectLibrary() {
  const navigate = useNavigate();
  const [idea, setIdea] = useState("");
  const library = useQuery({
    queryKey: ["content-projects"],
    queryFn: async () => unwrap(await getProjects()),
  });
  const open = useMutation({
    mutationFn: async ({
      projectId,
      source,
    }: {
      projectId?: string;
      source?: VideoLibraryItem;
    }) => {
      const csrf = await getToken();
      const id =
        projectId ??
        unwrap(
          await openSource({ data: { sourceKey: source!.sourceKey, csrf } }),
        ).projectId;
      const workspace = unwrap(
        await openProject({ data: { projectId: id, csrf } }),
      );
      await navigate({
        to: "/projects/$projectId",
        params: { projectId: workspace.project.id },
        search: source
          ? { tab: "video", video: id, step: "original" }
          : { tab: "overview" },
      });
    },
  });
  const create = useMutation({
    mutationFn: async () => {
      const text = idea.trim();
      const bytes = crypto.getRandomValues(new Uint8Array(16));
      bytes[6] = (bytes[6]! & 0x0f) | 0x40;
      bytes[8] = (bytes[8]! & 0x3f) | 0x80;
      const hex = Array.from(bytes, (byte) =>
        byte.toString(16).padStart(2, "0"),
      ).join("");
      const id = `idea-${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
      const workspace = unwrap(
        await createIdea({
          data: {
            id,
            name: text.slice(0, 80),
            idea: text,
            csrf: await getToken(),
          },
        }),
      );
      await navigate({
        to: "/projects/$projectId",
        params: { projectId: workspace.project.id },
        search: { tab: "overview" },
      });
    },
  });
  return (
    <PageShell
      stage={
        <>
          <div className="page-heading">
            <div>
              <span className="eyebrow">Ideas → review → publish</span>
              <h1>Projects</h1>
              <p>
                Start with a conversation. Your agent prepares the brief, images
                and copy for each network; you review before publishing. A
                recording is optional.
              </p>
            </div>
          </div>
          <details className="project-advanced">
            <summary>Capture a new idea</summary>
            <form
              onSubmit={(event) => {
                event.preventDefault();
                if (idea.trim()) create.mutate();
              }}
            >
              <FormTextarea
                label="Your idea"
                value={idea}
                onChange={(event) => setIdea(event.target.value)}
                maxLength={10000}
                required
                rows={3}
                placeholder="What would you like to say?"
              />
              <button type="submit" disabled={!idea.trim() || create.isPending}>
                Save idea
              </button>
            </form>
          </details>
          {library.isPending && <p role="status">Loading projects…</p>}
          {(library.error || open.error || create.error) && (
            <p role="alert" className="error-box">
              {(library.error || open.error || create.error)?.message}
            </p>
          )}
          {library.data?.projects.length === 0 && (
            <p className="empty">
              No projects yet. Tell your agent what you want to create, or
              capture an idea above.
            </p>
          )}
          <div className="project-library">
            {library.data?.projects.map((item) => (
              <button
                className="project-card"
                key={item.project.id}
                type="button"
                disabled={open.isPending}
                onClick={() => open.mutate({ projectId: item.project.id })}
              >
                {item.coverUrl && (
                  <img src={item.coverUrl} alt="" loading="lazy" />
                )}
                <div>
                  <h2>{item.project.name}</h2>
                  <p className="project-brief">
                    {item.summary || "Brief pending — continue in conversation"}
                  </p>
                  <div className="project-counts">
                    <span>{item.videoCount} recordings</span>
                    <span>{item.contentCount} pieces</span>
                    <span>{item.publishedCount} published</span>
                  </div>
                  {(item.openFeedbackCount > 0 ||
                    ("needsAttention" in item &&
                      item.needsAttention === true)) && (
                    <span className="badge attention">
                      Needs attention
                      {item.openFeedbackCount > 0
                        ? ` · ${item.openFeedbackCount} open notes`
                        : ""}
                    </span>
                  )}
                </div>
              </button>
            ))}
          </div>
          {!!library.data?.unassignedVideos.length && (
            <details className="project-advanced">
              <summary>
                Unassigned recordings ({library.data.unassignedVideos.length})
              </summary>
              <p>
                Open a recording to register it as a project. The unchanged
                original stays available.
              </p>
              <div className="video-library">
                {library.data.unassignedVideos.map((item) => (
                  <SourceCard
                    key={item.sourceKey}
                    item={item}
                    disabled={open.isPending}
                    onOpen={() => open.mutate({ source: item })}
                  />
                ))}
              </div>
            </details>
          )}
        </>
      }
    />
  );
}
