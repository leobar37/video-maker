import { createRootRoute, HeadContent, Outlet, Scripts } from '@tanstack/react-router';
import { DashboardProviders } from '../features/shared/query-provider';
import '../styles/dashboard.css';

export const Route = createRootRoute({
  head: () => ({
    meta: [{ title: 'Dashboard de clips · video-maker' }],
  }),
  component: RootComponent,
});

function RootComponent() {
  return (
    <html lang="es">
      <head>
        <HeadContent />
      </head>
      <body>
        <DashboardProviders>
          <Outlet />
        </DashboardProviders>
        <Scripts />
      </body>
    </html>
  );
}
