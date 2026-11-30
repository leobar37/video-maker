import { z } from "zod";

export const projectSearchSchema = z
  .object({
    tab: z.enum(["overview", "video", "content"]).optional(),
    piece: z.string().optional(),
    video: z.string().optional(),
    step: z.enum(["original", "edit", "clips", "publish"]).optional(),
    clip: z.string().optional(),
  })
  .transform((search) => ({
    ...search,
    tab:
      search.tab ??
      (search.step || search.clip || search.video
        ? ("video" as const)
        : ("overview" as const)),
    step:
      search.step ?? (search.clip ? ("clips" as const) : ("original" as const)),
  }));
