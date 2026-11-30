/**
 * Server functions de proyectos: estado del dashboard (proyectos + imports)
 * leído por `@videomaker/dashboard` (service layer validada con schemas).
 */
import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { clipsService } from "@/server/app";

export const getDashboardState = createServerFn({ method: "GET" }).handler(
  async () => {
    const [projects, imports] = await Promise.all([
      clipsService.listProjects(),
      clipsService.listImports(),
    ]);
    return { projects, imports };
  },
);

export const getProject = createServerFn({ method: "GET" })
  .validator(z.object({ projectId: z.string().min(1) }))
  .handler(async ({ data }) => {
    const project = await clipsService.getProject(data.projectId);
    if (project === null)
      throw new Error(`proyecto desconocido: ${data.projectId}`);
    return project;
  });
