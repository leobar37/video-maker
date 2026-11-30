import { readdir, readFile, writeFile, mkdir } from "node:fs/promises";
import path from "node:path";
import { sha256Json } from "@videomaker/core";
import {
  CreativeProjectSchema,
  ContentProjectStateSchema,
  ContentContextRevisionSchema,
  ContentPieceSchema,
  ContentPieceRevisionSchema,
  ContentMediaAssetSchema,
  ContentFeedbackLogSchema,
  ContentPublicationSchema,
  type ContentContextRevision,
  type ContentPieceRevision,
  type ContentMediaAsset,
  type ContentProjectState,
  type ContentPiece,
  type ContentPublication,
} from "@videomaker/schemas";
import {
  createVideoRepository,
  workflowPath,
  assertVideoId,
} from "./video-workflow";

export function contextRevisionId(
  value: Omit<ContentContextRevision, "revisionId" | "createdAt">,
) {
  return `ctx-${sha256Json(value).slice(0, 24)}`;
}
export function pieceRevisionId(
  value: Omit<ContentPieceRevision, "revisionId" | "createdAt">,
) {
  return `rev-${sha256Json(value).slice(0, 24)}`;
}
export function createContentRepository(root: string) {
  const files = createVideoRepository(root);
  const base = (projectId: string) =>
    `projects/${assertVideoId(projectId)}/editorial`;
  async function immutable<T>(
    relative: string,
    value: T,
    schema: { parse(value: unknown): T },
  ) {
    const checked = schema.parse(value);
    const file = await workflowPath(root, relative);
    await mkdir(path.dirname(file), { recursive: true });
    try {
      await writeFile(file, `${JSON.stringify(checked, null, 2)}\n`, {
        flag: "wx",
      });
      return checked;
    } catch (error) {
      if (
        !(error instanceof Error && "code" in error && error.code === "EEXIST")
      )
        throw error;
      const existing = schema.parse(JSON.parse(await readFile(file, "utf8")));
      const semantic = (data: T) => {
        const value = schema.parse(data);
        if (value && typeof value === "object" && "createdAt" in value) {
          const { createdAt, ...rest } = value;
          return rest;
        }
        return value;
      };
      if (sha256Json(semantic(existing)) !== sha256Json(semantic(checked)))
        throw new Error(
          "Immutable content revision collision. Existing history was preserved.",
        );
      return existing;
    }
  }
  async function ids() {
    try {
      return (
        await readdir(await workflowPath(root, "projects"), {
          withFileTypes: true,
        })
      )
        .filter((e) => e.isDirectory() && /^[a-z0-9][a-z0-9-]*$/.test(e.name))
        .map((e) => e.name)
        .sort();
    } catch (error) {
      if (error instanceof Error && "code" in error && error.code === "ENOENT")
        return [];
      throw error;
    }
  }
  return {
    root,
    files,
    base,
    absolute: (relative: string) => workflowPath(root, relative),
    projectIds: ids,
    readProject: (id: string) =>
      files.read(
        `projects/${assertVideoId(id)}/project.json`,
        CreativeProjectSchema,
      ),
    readState: (id: string) =>
      files.read(`${base(id)}/state.json`, ContentProjectStateSchema),
    saveState: (value: ContentProjectState) =>
      files.save(
        `${base(value.projectId)}/state.json`,
        value,
        ContentProjectStateSchema,
      ),
    async readContext(id: string, revisionId: string) {
      const value = await files.read(
        `${base(id)}/context/${assertVideoId(revisionId)}.json`,
        ContentContextRevisionSchema,
      );
      if (value) {
        const { revisionId: stored, createdAt, ...semantic } = value;
        if (
          value.projectId !== id ||
          stored !== revisionId ||
          contextRevisionId(semantic) !== stored
        )
          throw new Error("Project context revision identity/hash mismatch.");
      }
      return value;
    },
    async listContexts(id: string) {
      const items = await files.documents(
        `${base(id)}/context`,
        ContentContextRevisionSchema,
      );
      return Promise.all(
        items.map((item) => this.readContext(id, item.revisionId)),
      ).then((values) =>
        values
          .filter((value): value is ContentContextRevision => value !== null)
          .sort((a, b) => a.createdAt.localeCompare(b.createdAt)),
      );
    },
    saveContext: (value: ContentContextRevision) =>
      immutable(
        `${base(value.projectId)}/context/${assertVideoId(value.revisionId)}.json`,
        value,
        ContentContextRevisionSchema,
      ),
    async listPieces(id: string) {
      const values = await files.documents(
        `${base(id)}/pieces`,
        ContentPieceSchema,
      );
      for (const value of values)
        if (value.projectId !== id)
          throw new Error("Content piece belongs to a different project.");
      return values;
    },
    readPiece: (id: string, pieceId: string) =>
      files.read(
        `${base(id)}/pieces/${assertVideoId(pieceId)}.json`,
        ContentPieceSchema,
      ),
    savePiece: (value: ContentPiece) =>
      files.save(
        `${base(value.projectId)}/pieces/${assertVideoId(value.pieceId)}.json`,
        value,
        ContentPieceSchema,
      ),
    async readRevision(id: string, pieceId: string, revisionId: string) {
      const value = await files.read(
        `${base(id)}/revisions/${assertVideoId(pieceId)}/${assertVideoId(revisionId)}.json`,
        ContentPieceRevisionSchema,
      );
      if (value) {
        const { revisionId: stored, createdAt, ...semantic } = value;
        if (
          value.projectId !== id ||
          value.pieceId !== pieceId ||
          stored !== revisionId ||
          pieceRevisionId(semantic) !== stored
        )
          throw new Error("Content revision identity/hash mismatch.");
      }
      return value;
    },
    async listRevisions(id: string, pieceId: string) {
      const items = await files.documents(
        `${base(id)}/revisions/${assertVideoId(pieceId)}`,
        ContentPieceRevisionSchema,
      );
      return Promise.all(
        items.map((item) => this.readRevision(id, pieceId, item.revisionId)),
      ).then((values) =>
        values
          .filter((value): value is ContentPieceRevision => value !== null)
          .sort((a, b) => a.createdAt.localeCompare(b.createdAt)),
      );
    },
    saveRevision: (value: ContentPieceRevision) =>
      immutable(
        `${base(value.projectId)}/revisions/${assertVideoId(value.pieceId)}/${assertVideoId(value.revisionId)}.json`,
        value,
        ContentPieceRevisionSchema,
      ),
    async listAssets(id: string) {
      const values = await files.documents(
        `${base(id)}/assets`,
        ContentMediaAssetSchema,
      );
      for (const value of values)
        if (value.projectId !== id)
          throw new Error("Media asset belongs to a different project.");
      return values;
    },
    readAsset: (id: string, assetId: string) =>
      files.read(
        `${base(id)}/assets/${assertVideoId(assetId)}.json`,
        ContentMediaAssetSchema,
      ),
    saveAsset: (value: ContentMediaAsset) =>
      immutable(
        `${base(value.projectId)}/assets/${assertVideoId(value.assetId)}.json`,
        value,
        ContentMediaAssetSchema,
      ),
    readFeedback: (id: string) =>
      files.read(`${base(id)}/feedback.json`, ContentFeedbackLogSchema),
    saveFeedback: (id: string, value: unknown) =>
      files.save(`${base(id)}/feedback.json`, value, ContentFeedbackLogSchema),
    listPublications: (id: string) =>
      files.documents(`${base(id)}/publications`, ContentPublicationSchema),
    readPublication: (id: string, pubId: string) =>
      files.read(
        `${base(id)}/publications/${assertVideoId(pubId)}.json`,
        ContentPublicationSchema,
      ),
    savePublication: (value: ContentPublication) =>
      files.save(
        `${base(value.projectId)}/publications/${assertVideoId(value.publicationId)}.json`,
        value,
        ContentPublicationSchema,
      ),
  };
}
export type ContentRepository = ReturnType<typeof createContentRepository>;
