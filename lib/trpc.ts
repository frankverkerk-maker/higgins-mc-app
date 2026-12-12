import { createTRPCReact } from "@trpc/react-query";
import { httpBatchLink } from "@trpc/client";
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

/**
 * Creates the tRPC client with proper configuration.
 * Call this once in your app's root layout.
 */
export function createTRPCClient() {
  return trpc.createClient({
    links: [
      httpBatchLink({
        url: `${getApiBaseUrl()}/api/trpc`,
        // tRPC v11: transformer MUST be inside httpBatchLink, not at root
        transformer: superjson,
        async headers({ opList }) {
          const token = await Auth.getSessionToken();
          // CC Bearer authenticates only this app's API, never an MC device.
          const headers: Record<string, string> = token ? { Authorization: `Bearer ${token}` } : {};
          const mcOperations = opList.filter(op => op.path.startsWith("higgins."));
          if (mcOperations.length) {
            const publicReads = new Set(["higgins.getBuilding", "higgins.getAgentStatus", "higgins.dailyBriefing"]);
            const requiresSession = mcOperations.some(op => op.type !== "query" || !publicReads.has(op.path));
            try {
              // Load on demand: avoid a startup import cycle and keep pure fixtures
              // independent of the native storage/runtime dependency graph.
              const { commandSession } = await import("./command-task-runtime");
              const session = await commandSession();
              const deviceToken = session.headers["x-higgins-device-session"];
              if (!deviceToken) throw new Error("MC_DEVICE_SESSION_REQUIRED");
              headers["x-higgins-device-session"] = deviceToken;
            } catch {
              if (requiresSession) throw new Error("MC_DEVICE_SESSION_REQUIRED");
              // Public directory/status/quote reads do not need an MC session.
            }
          }
          return headers;
        },
        // Only standalone safe reads may retry; never replay mutations or batches.
        fetch(url, options) {
          return resilientFetch(url, options);
        },
      }),
    ],
  });
}
