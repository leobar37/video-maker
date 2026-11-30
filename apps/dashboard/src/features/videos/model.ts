import type { UiResult } from "./contracts";
export const stages = ["original", "edit", "clips", "publish"] as const;
export type WorkspaceStage = (typeof stages)[number];
export const stageLabels: Record<WorkspaceStage, string> = {
  original: "Original",
  edit: "Full-length edit",
  clips: "Clips",
  publish: "Publish",
};
export function unwrap<T>(result: UiResult<T>): T {
  if (!result.ok) throw new Error(result.error);
  return result.data;
}
export function formatTime(seconds: number): string {
  return `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, "0")}`;
}
export const editLabels = {
  original: "Original imported",
  draft: "Cuts to review",
  rendering: "Exporting",
  ready: "Clean edit ready",
  approved: "Edit approved",
};
