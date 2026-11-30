import { describe, test, expect } from "bun:test";
import { mkdtemp, mkdir, writeFile, symlink, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { createVideoRepository, workflowPath } from "./video-workflow";
import { VideoWorkflowSchema } from "@videomaker/schemas";

describe("source-first repository", () => {
  test("a workflow with no clips remains discoverable and revisions persist", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "video-workflow-"));
    try {
      const repository = createVideoRepository(root);
      const value = VideoWorkflowSchema.parse({
        schemaVersion: 1,
        projectId: "original-video",
        title: "Original",
        source: {
          importId: "import-one",
          target: "mac",
          root: "Movies",
          relPath: "original.mp4",
          localPath: "imports/original.mp4",
          sha256: "a".repeat(64),
          probe: {
            width: 320,
            height: 180,
            fps: 30,
            rationalFps: "30/1",
            durationSec: 8,
            durationFrames: 240,
            audioStreams: 1,
            sampleRate: 48000,
            channels: 1,
          },
        },
        currentRevisionId: null,
        approvedEditionId: null,
        publicationProjectPaths: [],
      });
      await repository.saveWorkflow(value);
      expect(
        (await repository.listWorkflows()).map((w) => w.projectId),
      ).toEqual(["original-video"]);
      expect(await repository.listClips("original-video")).toEqual([]);
      expect(await repository.readWorkflow("original-video")).toEqual(value);
      expect(await repository.readWorkflow("unknown")).toBeNull();
      await writeFile(
        path.join(root, "projects/original-video/editing/workflow.json"),
        "{broken",
      );
      await expect(repository.readWorkflow("original-video")).rejects.toThrow(
        "not overwritten",
      );
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
  test("traversal and symlink media are rejected", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "video-path-"));
    try {
      await expect(workflowPath(root, "../outside.mp4")).rejects.toThrow(
        "Unsafe",
      );
      await expect(workflowPath(root, "/etc/passwd")).rejects.toThrow("Unsafe");
      await mkdir(path.join(root, "imports"));
      await symlink("/tmp", path.join(root, "imports/link"));
      await expect(
        workflowPath(root, "imports/link/video.mp4"),
      ).rejects.toThrow("Symlinks");
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
