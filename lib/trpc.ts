import { createTRPCReact } from "@trpc/react-query";
import { httpBatchLink, splitLink, TRPCClientError } from "@trpc/client";
import superjson from "superjson";
import type { AppRouter } from "@/server/routers";
import { getApiBaseUrl } from "@/constants/oauth";
import * as Auth from "@/lib/_core/auth";
import { resilientFetch } from "./resilient-fetch";

/**
 * tRPC React client for type-safe API calls.
 *
 * IMPORTANT (tRPC v11): The `transformer` must be inside `httpBatchLink`,
 * NOT at the root createClient level. This ensures client and server
 * use the same serialization format (superjson).
 */
export const trpc = createTRPCReact<AppRouter>();

// An exact read allowlist: new Higgins paths and all mutations fail closed.
const publicMCReads = new Set([
  "higgins.getBuilding",
  "higgins.getAgentStatus",
  "higgins.dailyBriefing",
]);

/**
 * Creates the tRPC client with proper configuration.
 * Call this once in your app's root layout.
 */
export function createTRPCClient(lifecycle?: { isCurrent: () => boolean }) {
  const url = `${getApiBaseUrl()}/api/trpc`;
  function batchLink(requiresMCSession: boolean) {
    return httpBatchLink<AppRouter>({
      url,
      // tRPC v11: transformer MUST be inside httpBatchLink, not at root.
      transformer: superjson,
      async headers() {
        const token = await Auth.getSessionToken();
        // CC Bearer authenticates only this app's API, never an MC device.
        const headers: Record<string, string> = token ? { Authorization: `Bearer ${token}` } : {};
        if (requiresMCSession) {
          try {
            if (lifecycle && !lifecycle.isCurrent()) throw new Error("MC_DEVICE_SESSION_REQUIRED");
            // Only private MC operations load/refresh the native session runtime.
            // Public and CC-only batches never wait for it or receive its proof.
            const { commandSession } = await import("./command-task-runtime");
            const session = await commandSession();
            const deviceToken = session.headers["x-higgins-device-session"];
            if (!deviceToken || (lifecycle && !lifecycle.isCurrent())) throw new Error("MC_DEVICE_SESSION_REQUIRED");
            headers["x-higgins-device-session"] = deviceToken;
          } catch {
            // A local preflight failure, not an HTTP response. Keep the standard
            // tRPC auth shape through httpBatchLink's TRPCClientError.from wrapper
            // so the UI need not misclassify a missing session as a network error.
            throw TRPCClientError.from<AppRouter>({
              error: {
                message: "MC_DEVICE_SESSION_REQUIRED",
                code: -32001,
                data: { code: "UNAUTHORIZED", httpStatus: 401 },
              },
            });
          }
        }
        return headers;
      },
      // Only standalone safe reads may retry; never replay mutations or batches.
      fetch(url, options) {
        if (requiresMCSession && lifecycle && !lifecycle.isCurrent()) {
          throw new Error("MC_DEVICE_SESSION_REQUIRED");
        }
        return resilientFetch(url, options);
      },
    });
  }

  return trpc.createClient({
    links: [
      // Separate link instances own separate batch queues. Header-time checks in
      // one shared queue cannot isolate failures or prevent device-proof leakage.
      splitLink<AppRouter>({
        condition: op => !op.path.startsWith("higgins."),
        true: batchLink(false), // CC-only auth, never coupled to MC sessions.
        false: splitLink<AppRouter>({
          condition: op => op.type === "query" && publicMCReads.has(op.path),
          true: batchLink(false), // Public MC reads, no session read/refresh.
          false: batchLink(true), // Private MC reads and every MC mutation.
        }),
      }),
    ],
  });
}
