import { fileURLToPath } from "node:url";
import { createContentServices } from "./service";
import { openVideo, listVideos, listHistory } from "../videos";
export { createContentServices, contentMediaUrl } from "./service";
export type { ContentService, ContentServiceOptions } from "./service";
const ROOT =
  process.env.VM_REPO_ROOT ??
  fileURLToPath(new URL("../../../../../", import.meta.url));
export const contentService = createContentServices(ROOT, {
  openVideo,
  videoLibrary: listVideos,
  videoHistory: listHistory,
});
