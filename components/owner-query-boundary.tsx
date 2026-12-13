import { useEffect, useState, type ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { trpc, createTRPCClient } from "@/lib/trpc";
import { getOwnerSessionEpoch, useOwnerSessionEpoch } from "@/lib/owner-session-epoch";

function SessionQueries({ epoch, children }: { epoch: string; children: ReactNode }) {
  const [queryClient] = useState(() => new QueryClient({ defaultOptions: {
    queries: { refetchOnWindowFocus: false, retry: 2,
      retryDelay: attempt => Math.min(1000 * 2 ** attempt, 5000), staleTime: 30_000 },
    mutations: { retry: false },
  } }));
  const [client] = useState(() => createTRPCClient({ isCurrent: () => getOwnerSessionEpoch() === epoch }));
  useEffect(() => () => {
    void queryClient.cancelQueries().catch(() => {});
    queryClient.clear();
  }, [queryClient]);
  return <trpc.Provider client={client} queryClient={queryClient}>
    <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
  </trpc.Provider>;
}

/** clear() alone retains mounted observer results. A fresh keyed provider owns
 * fresh observers, mutation state and existing child screens for each epoch. */
export function OwnerQueryBoundary({ children }: { children: ReactNode }) {
  const epoch = useOwnerSessionEpoch();
  return <SessionQueries key={epoch} epoch={epoch}>{children}</SessionQueries>;
}
