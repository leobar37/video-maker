import { createFileRoute, redirect } from '@tanstack/react-router';
export const Route = createFileRoute('/projects/$projectId/clips/$clipId')({
  beforeLoad: ({ params }) => { throw redirect({ to: '/projects/$projectId', params: { projectId: params.projectId }, search: { step: 'clips', clip: params.clipId } }); },
});
