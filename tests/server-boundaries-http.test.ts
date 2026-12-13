import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import express from "express";
import { IncomingMessage, ServerResponse, type IncomingHttpHeaders } from "node:http";
import { Socket } from "node:net";
import { createExpressMiddleware } from "@trpc/server/adapters/express";
import superjson from "superjson";
import { router, publicProcedure, protectedProcedure, adminProcedure } from "../server/_core/trpc";
import { createContext } from "../server/_core/context";
import { mcProxyRouter } from "../server/routers/mc-proxy";
import { registerStorageProxy } from "../server/_core/storageProxy";
import { morningBriefScheduledHandler, getLatestMorningBrief } from "../server/morning-brief-handler";

const external = vi.hoisted(() => ({ authenticate: vi.fn(), provider: vi.fn() }));
vi.mock("../server/_core/sdk", () => ({ sdk: { authenticateRequest: external.authenticate } }));
vi.mock("../server/_core/llm", () => ({ invokeLLM: external.provider }));
vi.mock("../server/_core/env", () => ({ ENV: { forgeApiUrl: "https://synthetic-forge.invalid/", forgeApiKey: "synthetic-not-real" } }));
vi.mock("../server/db", () => ({ getDb: vi.fn() }));
vi.mock("../server/push-service", () => ({ pushTokenStore: new Map(), sendExpoPushNotifications: vi.fn() }));

// Actual Express/Node HTTP request and response, without listen/connect/provider/DB.
export function httpFixture(app: express.Express, url: string, method = "GET", headers: IncomingHttpHeaders = {}): Promise<{ status: number; body: string }> {
  const req = new IncomingMessage(new Socket());
  req.url = url; req.method = method; req.headers = headers;
  const res = new ServerResponse(req);
  return new Promise((resolve, reject) => {
    const chunks: string[] = [];
    res.write = ((chunk: unknown) => { chunks.push(String(chunk)); return true; }) as typeof res.write;
    res.end = ((chunk?: unknown) => {
      if (chunk) chunks.push(String(chunk));
      res.emit("finish");
      resolve({ status: res.statusCode, body: chunks.join("") });
      return res;
    }) as typeof res.end;
    app(req as unknown as express.Request, res as unknown as express.Response, reject);
  });
}

beforeEach(() => {
  external.authenticate.mockReset().mockResolvedValue({ id: 1, role: "admin" });
  external.provider.mockReset().mockResolvedValue({});
});
afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); vi.restoreAllMocks(); });

function rpcApp() {
  const app = express();
  const root = router({ higgins: mcProxyRouter, auth: router({ me: publicProcedure.query(({ ctx }) => ctx.user), private: protectedProcedure.query(({ ctx }) => ctx.user.id) }), system: router({ admin: adminProcedure.query(() => true) }) });
  app.use("/api/trpc", createExpressMiddleware({ router: root, createContext }));
  return app;
}

describe("real HTTP context boundary", () => {
  it.each(["higgins.getBuilding", "higgins.morningBrief", "higgins.getBuilding,higgins.dailyBriefing"])("skips CC account authentication for an exclusively MC batch %s", async paths => {
    external.authenticate.mockImplementation(() => new Promise(() => {}));
    vi.stubGlobal("fetch", vi.fn(async (url: unknown) => String(url).endsWith("/api/device/status")
      ? new Response(JSON.stringify({ paired: true, deviceId: "fixture", scopes: [], authenticatedAt: "synthetic" }))
      : new Response(JSON.stringify({ result: { data: superjson.serialize({ fixture: true }) } }))));
    const result = await Promise.race([httpFixture(rpcApp(), `/api/trpc/${paths}${paths.includes(",") ? "?batch=1" : ""}`, "GET", { cookie: "synthetic=1", "x-higgins-device-session": "synthetic-device" }), new Promise<{ status: number; body: string }>(resolve => setTimeout(() => resolve({ status: 599, body: "context blocked" }), 100))]);
    expect(result.status).toBe(200);
    expect(external.authenticate).not.toHaveBeenCalled();
  });
  it.each(["auth.me", "auth.private", "system.admin", "higgins.getBuilding,auth.me"])("keeps real account authentication for %s", async paths => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ result: { data: superjson.serialize({ fixture: true }) } }))));
    const result = await httpFixture(rpcApp(), `/api/trpc/${paths}${paths.includes(",") ? "?batch=1" : ""}`);
    expect(result.status).toBe(200);
    expect(external.authenticate).toHaveBeenCalledTimes(1);
  });
});

describe("external execution entrypoints fail closed", () => {
  it.each([{}, { authorization: "Bearer synthetic-account" }, { "x-higgins-device-session": "synthetic-device" }])("never presigns an unbound generic storage key: %j", async headers => {
    const fetcher = vi.fn(); vi.stubGlobal("fetch", fetcher);
    const app = express(); registerStorageProxy(app);
    const result = await httpFixture(app, "/manus-storage/synthetic-private-key", "GET", headers);
    expect(result.status).toBe(403);
    expect(result.body).toContain("STORAGE_OWNER_BINDING_REQUIRED");
    expect(fetcher).not.toHaveBeenCalled();
    expect(external.authenticate).not.toHaveBeenCalled();
  });
  it.each(["development", "production", "test"])("disables local scheduled generation before auth/providers in %s", async mode => {
    vi.stubEnv("NODE_ENV", mode);
      const app = express(); app.post("/api/scheduled/morning-brief", (req, res) => { void morningBriefScheduledHandler(req, res, "nl"); });
      const result = await httpFixture(app, "/api/scheduled/morning-brief", "POST");
      expect(result.status).toBe(503);
      expect(result.body).toContain("LEGACY_LOCAL_EXECUTION_DISABLED");
      expect(result.body).not.toMatch(/stack|synthetic-private/);
      expect(getLatestMorningBrief()).toBeNull();
      expect(external.authenticate).not.toHaveBeenCalled();
      expect(external.provider).not.toHaveBeenCalled();
  });
});
