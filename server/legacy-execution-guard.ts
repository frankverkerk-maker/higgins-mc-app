import { TRPCError } from "@trpc/server";
import { publicProcedure } from "./_core/trpc";

/** Keep legacy source for history, but never expose a second execution engine. */
export const legacyGuardedPublicProcedure = publicProcedure.use(({ path, next }) => {
  if (path === "_higgins_local_disabled" || path.startsWith("_higgins_local_disabled.")) {
    throw new TRPCError({ code: "SERVICE_UNAVAILABLE", message: "LEGACY_LOCAL_EXECUTION_DISABLED" });
  }
  return next();
});
