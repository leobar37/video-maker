import { createFileRoute, useParams } from '@tanstack/react-router';
import { CalendarPackagesPage } from '../features/calendars/CalendarPackagesPage';

export const Route = createFileRoute('/_app/portal/$clientId/calendars')({
  component: () => {
    const params = useParams({ from: '/_app/portal/$clientId' });
    return <CalendarPackagesPage clientId={params.clientId} />;
  },
});
