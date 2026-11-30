/**
 * Provider global de TanStack Query. Cliente estable por mount; las queries
 * son concerniente del CLIENTE: el render de servidor muestra estados
 * pendientes y nunca dispara fetches (SSR-safe, sin carreras).
 */
import { useState, type ReactNode } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

export function DashboardProviders({ children }: { children: ReactNode }) {
  const [queryClient] = useState(() => {
    const isServer = typeof window === 'undefined';
    return new QueryClient({
      defaultOptions: {
        queries: {
          enabled: !isServer,
          retry: 1,
          refetchOnWindowFocus: false,
          staleTime: 15_000,
        },
      },
    });
  });
  return <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>;
}
