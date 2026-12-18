'use client'

import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { createTRPCClient, httpBatchLink } from '@trpc/client'
import { createTRPCContext } from '@trpc/tanstack-react-query'
import superjson from 'superjson'
import { useState, type ReactNode } from 'react'
import type { AppRouter } from '@nexus/api'

export const { TRPCProvider, useTRPC } = createTRPCContext<AppRouter>()

function makeQueryClient(): QueryClient {
  return new QueryClient({
    defaultOptions: {
      queries: {
        // Local SQLite reads are microseconds away. A long stale time would make the UI
        // feel stale for no benefit — the whole point of local-first is that refetching
        // is nearly free, so we spend it on freshness.
        staleTime: 5_000,
        refetchOnWindowFocus: true,
        retry: 1,
      },
    },
  })
}

export function TRPCReactProvider({ children }: { children: ReactNode }) {
  // `useState` rather than a module singleton: a module-level client would be shared
  // across requests during SSR and leak one user's cache into another's render.
  const [queryClient] = useState(makeQueryClient)
  const [trpcClient] = useState(() =>
    createTRPCClient<AppRouter>({
      links: [httpBatchLink({ url: '/api/trpc', transformer: superjson })],
    }),
  )

  return (
    <QueryClientProvider client={queryClient}>
      <TRPCProvider trpcClient={trpcClient} queryClient={queryClient}>
        {children}
      </TRPCProvider>
    </QueryClientProvider>
  )
}
