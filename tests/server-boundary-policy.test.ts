import { afterEach, describe, expect, it, vi } from "vitest";
import express from "express";
import { IncomingMessage, ServerResponse } from "node:http";
import { Socket } from "node:net";
import { TRPCError } from "@trpc/server";
import { createExpressMiddleware } from "@trpc/server/adapters/express";
import { router, publicProcedure } from "../server/_core/trpc";
import { controlledShutdown, MAX_PROXY_BYTES, readBoundedJson, RuntimeHealth, safeHttpError, safeTrpcErrorShape, spaRouteHtml, trpcIngressBoundary } from "../server/server-boundary-policy";

afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });
function request(app: express.Express, url: string, headers: Record<string, string> = {}) {
  const req = new IncomingMessage(new Socket()); req.url = url; req.method = "GET"; req.headers = headers;
  const res = new ServerResponse(req);
  return new Promise<{ status: number; body: string }>((resolve, reject) => {
    let body = "";
    const text = (chunk: unknown) => chunk instanceof Uint8Array ? Buffer.from(chunk).toString("utf8") : String(chunk);
    res.write = ((chunk: unknown) => { body += text(chunk); return true; }) as typeof res.write;
    res.end = ((chunk?: unknown) => { if (chunk) body += text(chunk); res.emit("finish"); resolve({ status: res.statusCode, body }); return res; }) as typeof res.end;
    app(req as unknown as express.Request, res as unknown as express.Response, reject);
  });
}

describe("SPA pure containment used by the HTTP fallback", () => {
  const root = "/synthetic/web";
  it.each(["/../../outside/index", "/a/../outside", "/./x", "/%2e%2e/outside", "/a/%2E%2E/x", "/%2e/x", "/a\\..\\outside", "/%5c..%5coutside", "/%00x", "/%broken"])("rejects raw or encoded traversal before filesystem access: %s", path => {
    expect(spaRouteHtml(root, path)).toBeNull();
  });
  it.each([["/", "/synthetic/web/index.html"], ["/settings", "/synthetic/web/settings/index.html"], ["/nested/docs", "/synthetic/web/nested/docs/index.html"], ["/benign..name", "/synthetic/web/benign..name/index.html"]])("preserves contained Expo route %s", (path, expected) => { expect(spaRouteHtml(root, path)).toBe(expected); });
});

describe("bounded stream bytes", () => {
  it("checks actual UTF-8 bytes even when Content-Length lies or is absent", async () => {
    for (const headers of [new Headers(), new Headers({ "content-length": "1" })]) {
      const cancel = vi.fn();
      const stream = new ReadableStream<Uint8Array>({ start(controller) { controller.enqueue(new TextEncoder().encode('"éééé"')); }, cancel });
      await expect(readBoundedJson(new Response(stream, { headers }), 6)).rejects.toThrow("UPSTREAM_BODY_INVALID");
      expect(cancel).toHaveBeenCalledTimes(1);
    }
  });
  it("accepts exactly the byte budget and rejects one byte above", async () => {
    await expect(readBoundedJson(new Response('"é"'), 4)).resolves.toBe("é");
    await expect(readBoundedJson(new Response('"é"'), 3)).rejects.toThrow();
  });
  it("rejects oversized declarations without allocating the declared bytes", async () => {
    await expect(readBoundedJson(new Response("{}", { headers: { "content-length": "90000000" } }), MAX_PROXY_BYTES)).rejects.toThrow();
  });
});

describe("real HTTP ingress and safe errors", () => {
  it("rejects eleven batch paths before parsing/auth/handlers", async () => {
    const handler = vi.fn((_req, res) => res.json({ ok: true }));
    const app = express(); app.use("/api/trpc", trpcIngressBoundary(), handler);
    expect((await request(app, `/api/trpc/${Array(11).fill("higgins.getBuilding").join(",")}?batch=1`)).status).toBe(413);
    expect(handler).not.toHaveBeenCalled();
    expect((await request(app, `/api/trpc/${Array(10).fill("higgins.getBuilding").join(",")}?batch=1`)).status).toBe(200);
  });
  it("preserves 50 MB ingress and rejects larger declarations before the handler", async () => {
    const handler = vi.fn((_req, res) => res.json({ ok: true }));
    const app = express(); app.use("/api/trpc", trpcIngressBoundary(), handler);
    expect((await request(app, "/api/trpc/higgins.transcribe", { "content-length": String(MAX_PROXY_BYTES + 1) })).status).toBe(413);
    expect(handler).not.toHaveBeenCalled();
    expect((await request(app, "/api/trpc/higgins.transcribe", { "content-length": String(MAX_PROXY_BYTES) })).status).toBe(200);
  });
  it("reserves concurrency until finish and releases once despite close", async () => {
    const responses: express.Response[] = [];
    const app = express(); app.use("/api/trpc", trpcIngressBoundary(), (_req, res) => { responses.push(res); });
    const pending = Array.from({ length: 50 }, () => request(app, "/api/trpc/higgins.getBuilding"));
    expect((await request(app, "/api/trpc/higgins.getBuilding")).status).toBe(429);
    responses[0].json({ ok: true }); responses[0].emit("close");
    const next = request(app, "/api/trpc/higgins.getBuilding");
    expect(responses).toHaveLength(51);
    responses.slice(1).forEach(res => res.json({ ok: true }));
    await Promise.all([...pending, next]);
  });
  it("removes raw exception and stack from the actual tRPC HTTP envelope", async () => {
    const root = router({ broken: publicProcedure.query(() => { throw new Error("synthetic-provider-secret"); }), prefixed: publicProcedure.query(() => { throw new Error("MC_SYNTHETIC_SECRET"); }), auth: publicProcedure.query(() => { throw new TRPCError({ code: "UNAUTHORIZED", message: "MC_DEVICE_SESSION_REQUIRED" }); }) });
    root._def._config.errorFormatter = safeTrpcErrorShape;
    const app = express(); app.use("/api/trpc", createExpressMiddleware({ router: root, createContext: () => ({ req: {} as never, res: {} as never, user: null }) }));
    const failed = await request(app, "/api/trpc/broken");
    expect(failed.status).toBe(500); expect(failed.body).toContain("REQUEST_FAILED"); expect(failed.body).not.toMatch(/synthetic-provider-secret|stack/);
    const prefixed = await request(app, "/api/trpc/prefixed");
    expect(prefixed.body).toContain("REQUEST_FAILED"); expect(prefixed.body).not.toMatch(/MC_SYNTHETIC_SECRET|stack/);
    const denied = await request(app, "/api/trpc/auth");
    expect(denied.status).toBe(401); expect(denied.body).toContain("MC_DEVICE_SESSION_REQUIRED"); expect(denied.body).not.toContain("stack");
  });
  it.each([new Error("synthetic-provider-secret"), Object.assign(new Error("synthetic-parser-secret"), { type: "entity.too.large" })])("sanitizes Express errors", async error => {
    const app = express(); app.get("/broken", (_req, _res, next) => next(error)); app.use(safeHttpError);
    const failed = await request(app, "/broken");
    expect(failed.body).not.toMatch(/synthetic-|stack/);
    expect([413, 500]).toContain(failed.status);
  });
});

describe("controlled fatal process policy (injected boundaries; no actual kill)", () => {
  it.each(["uncaught_exception", "unhandled_rejection", "startup_failed"] as const)("fails readiness/liveness immediately and shuts down once on %s", category => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const state = new RuntimeHealth(); const shutdown = vi.fn();
    expect(state.snapshot()).toMatchObject({ ok: false, live: true, ready: false });
    state.markReady(); expect(state.snapshot().ok).toBe(true);
    state.fail(category, shutdown); expect(state.snapshot()).toMatchObject({ ok: false, live: false, ready: false });
    state.markReady(); state.fail(category, shutdown);
    expect(state.snapshot().ok).toBe(false); expect(shutdown).toHaveBeenCalledTimes(1);
  });
  it("exits nonzero only after existing server close or bounded deadline", () => {
    vi.useFakeTimers(); const exit = vi.fn(); let closed!: () => void;
    controlledShutdown({ close: done => { closed = done; } }, exit);
    expect(exit).not.toHaveBeenCalled(); closed(); expect(exit).toHaveBeenCalledWith(1);
    vi.advanceTimersByTime(10_000); expect(exit).toHaveBeenCalledTimes(1);
    const forcedExit = vi.fn(); controlledShutdown({ close: () => {} }, forcedExit);
    vi.advanceTimersByTime(5_000); expect(forcedExit).toHaveBeenCalledWith(1);
  });
});
