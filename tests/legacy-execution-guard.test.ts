import { describe, expect, it, vi } from "vitest";
import { router } from "../server/_core/trpc";
import { legacyGuardedPublicProcedure } from "../server/legacy-execution-guard";
import type { TrpcContext } from "../server/_core/context";

describe("legacy execution boundary", () => {
  const context = { req: {}, res: {}, user: null } as TrpcContext;

  it("blocks a direct legacy mutation before its engine callback", async () => {
    const engine = vi.fn(async () => ({ success: true }));
    const app = router({ _higgins_local_disabled: router({ chat: legacyGuardedPublicProcedure.mutation(engine) }) });
    await expect(app.createCaller(context)._higgins_local_disabled.chat())
      .rejects.toMatchObject({ code: "SERVICE_UNAVAILABLE", message: "LEGACY_LOCAL_EXECUTION_DISABLED" });
    expect(engine).not.toHaveBeenCalled();
  });

  it("blocks legacy GETs too because briefings may generate provider work", async () => {
    const provider = vi.fn(async () => "generated");
    const app = router({ _higgins_local_disabled: router({ morningBrief: legacyGuardedPublicProcedure.query(provider) }) });
    await expect(app.createCaller(context)._higgins_local_disabled.morningBrief())
      .rejects.toMatchObject({ code: "SERVICE_UNAVAILABLE" });
    expect(provider).not.toHaveBeenCalled();
  });

  it("keeps ordinary auth/logout handlers available", async () => {
    const logout = vi.fn(async () => ({ success: true }));
    const app = router({ auth: router({ logout: legacyGuardedPublicProcedure.mutation(logout) }) });
    await expect(app.createCaller(context).auth.logout()).resolves.toEqual({ success: true });
    expect(logout).toHaveBeenCalledTimes(1);
  });
});
