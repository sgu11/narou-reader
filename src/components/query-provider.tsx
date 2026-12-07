'use client';

import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { useEffect, useState, type ReactNode } from 'react';

export function QueryProvider({ children }: { children: ReactNode }) {
  const [client] = useState(
    () =>
      new QueryClient({
        defaultOptions: {
          queries: {
            staleTime: 30_000,
            refetchOnWindowFocus: false,
            retry: 1,
          },
          mutations: {
            retry: 0,
          },
        },
      })
  );

  useEffect(() => {
    const refresh = () => {
      void client.invalidateQueries({ queryKey: ['translation-queue'] });
    };
    window.addEventListener('translation-queue-changed', refresh);
    window.addEventListener('profile-changed', refresh);
    return () => {
      window.removeEventListener('translation-queue-changed', refresh);
      window.removeEventListener('profile-changed', refresh);
    };
  }, [client]);

  return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
}
