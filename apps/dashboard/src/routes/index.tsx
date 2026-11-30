import { createFileRoute } from "@tanstack/react-router";
import { ProjectLibrary } from "../features/projects/ProjectLibrary";
export const Route = createFileRoute("/")({ component: ProjectLibrary });
