import { createFileRoute } from "@tanstack/react-router";
import { projectSearchSchema } from "../features/projects/search";
import { ProjectWorkspace as ContentProjectWorkspace } from "../features/projects/ProjectWorkspace";

export const Route = createFileRoute("/projects/$projectId")({
  validateSearch: projectSearchSchema,
  component: ProjectWorkspace,
});
function ProjectWorkspace() {
  const { projectId } = Route.useParams();
  const search = Route.useSearch();
  const navigate = Route.useNavigate();
  return (
    <ContentProjectWorkspace
      projectId={projectId}
      search={search}
      navigate={(next) => {
        void navigate({ search: { ...search, ...next } });
      }}
    />
  );
}
