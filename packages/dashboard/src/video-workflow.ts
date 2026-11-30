import { randomUUID } from "node:crypto";
import {
  lstat,
  mkdir,
  readFile,
  readdir,
  rename,
  writeFile,
} from "node:fs/promises";
import path from "node:path";
import {
  VideoWorkflowSchema,
  CutRevisionSchema,
  CleanEditionSchema,
  DerivedClipSchema,
  RenderJobSchema,
  type VideoWorkflow,
  type CutRevision,
  type CleanEdition,
  type DerivedClip,
  type RenderJob,
} from "@videomaker/schemas";

export function assertVideoId(id: string): string {
  if (!/^[a-z0-9][a-z0-9-]*$/.test(id))
    throw new Error("Invalid video or revision ID.");
  return id;
}
/** Resolve fixed repository-relative paths, rejecting traversal and every existing symlink. */
export async function workflowPath(
  root: string,
  relative: string,
): Promise<string> {
  if (
    path.isAbsolute(relative) ||
    relative.includes("\\") ||
    relative.includes("\0") ||
    relative.split("/").some((p) => !p || p === "." || p === "..")
  )
    throw new Error("Unsafe video file path.");
  const absolute = path.resolve(root, relative);
  let cursor = path.parse(absolute).root;
  for (const part of absolute.slice(cursor.length).split(path.sep)) {
    cursor = path.join(cursor, part);
    try {
      if ((await lstat(cursor)).isSymbolicLink())
        throw new Error("Symlinks are not allowed in video media paths.");
    } catch (error) {
      if (
        !(error instanceof Error && "code" in error && error.code === "ENOENT")
      )
        throw error;
    }
  }
  return absolute;
}
export interface Parser<T> {
  parse(value: unknown): T;
}
export function createVideoRepository(root: string) {
  const base = (projectId: string) =>
    `projects/${assertVideoId(projectId)}/editing`;
  async function read<T>(
    relative: string,
    schema: Parser<T>,
  ): Promise<T | null> {
    const file = await workflowPath(root, relative);
    let text: string;
    try {
      text = await readFile(file, "utf8");
    } catch (error) {
      if (error instanceof Error && "code" in error && error.code === "ENOENT")
        return null;
      throw error;
    }
    try {
      return schema.parse(JSON.parse(text));
    } catch {
      throw new Error(
        `Invalid persisted video state in ${relative}. It was not overwritten.`,
      );
    }
  }
  async function save<T>(relative: string, data: T, schema: Parser<T>) {
    const checked = schema.parse(data);
    const file = await workflowPath(root, relative);
    await mkdir(path.dirname(file), { recursive: true });
    const temporary = `${file}.${randomUUID()}.tmp`;
    await writeFile(temporary, `${JSON.stringify(checked, null, 2)}\n`, {
      flag: "wx",
    });
    await rename(temporary, file);
    return checked;
  }
  async function documents<T>(relative: string, schema: Parser<T>) {
    const directory = await workflowPath(root, relative);
    let entries: string[];
    try {
      entries = await readdir(directory);
    } catch (error) {
      if (error instanceof Error && "code" in error && error.code === "ENOENT")
        return [];
      throw error;
    }
    const items: T[] = [];
    for (const file of entries.filter((n) => n.endsWith(".json")).sort()) {
      const item = await read(`${relative}/${file}`, schema);
      if (item !== null) items.push(item);
    }
    return items;
  }
  return {
    root,
    read,
    save,
    documents,
    async listWorkflows(): Promise<VideoWorkflow[]> {
      let ids: string[];
      try {
        ids = (
          await readdir(path.join(root, "projects"), { withFileTypes: true })
        )
          .filter((e) => e.isDirectory() && /^[a-z0-9][a-z0-9-]*$/.test(e.name))
          .map((e) => e.name);
      } catch (error) {
        if (
          error instanceof Error &&
          "code" in error &&
          error.code === "ENOENT"
        )
          return [];
        throw error;
      }
      const workflows: VideoWorkflow[] = [];
      for (const id of ids) {
        const value = await read(
          `${base(id)}/workflow.json`,
          VideoWorkflowSchema,
        );
        if (value !== null) workflows.push(value);
      }
      return workflows;
    },
    readWorkflow: (id: string) =>
      read(`${base(id)}/workflow.json`, VideoWorkflowSchema),
    saveWorkflow: (value: VideoWorkflow) =>
      save(
        `${base(value.projectId)}/workflow.json`,
        value,
        VideoWorkflowSchema,
      ),
    readRevision: (id: string, revisionId: string) =>
      read(
        `${base(id)}/revisions/${assertVideoId(revisionId)}/cuts.json`,
        CutRevisionSchema,
      ),
    saveRevision: (id: string, value: CutRevision) =>
      save(
        `${base(id)}/revisions/${assertVideoId(value.revisionId)}/cuts.json`,
        value,
        CutRevisionSchema,
      ),
    readEdition: (id: string, editionId: string) =>
      read(
        `${base(id)}/editions/${assertVideoId(editionId)}/manifest.json`,
        CleanEditionSchema,
      ),
    saveEdition: (id: string, value: CleanEdition) =>
      save(
        `${base(id)}/editions/${assertVideoId(value.editionId)}/manifest.json`,
        value,
        CleanEditionSchema,
      ),
    listJobs: (id: string) => documents(`${base(id)}/jobs`, RenderJobSchema),
    saveJob: (value: RenderJob) =>
      save(
        `${base(value.projectId)}/jobs/${assertVideoId(value.jobId)}.json`,
        value,
        RenderJobSchema,
      ),
    listClips: (id: string) =>
      documents(`${base(id)}/clips`, DerivedClipSchema),
    saveClip: (id: string, value: DerivedClip) =>
      save(
        `${base(id)}/clips/${assertVideoId(value.clipId)}.json`,
        value,
        DerivedClipSchema,
      ),
  };
}
