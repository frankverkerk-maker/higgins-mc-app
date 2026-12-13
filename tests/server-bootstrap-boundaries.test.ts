import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import express from "express";
import { IncomingMessage, ServerResponse } from "node:http";
import { Socket } from "node:net";

const boundary = vi.hoisted(() => ({
  app: null as express.Express | null,
  listen: vi.fn(), close: vi.fn(), serverOn: vi.fn(), exit: vi.fn(),
  read: vi.fn(), exists: vi.fn(), watcher: vi.fn(), tokens: vi.fn(),
  fatal: new Map<string, (...args: unknown[]) => unknown>(),
}));
// External-only effects: no env-file evaluation, listener, DB, OAuth/provider.
vi.mock("dotenv/config", () => ({}));
vi.mock("http", async importOriginal => ({ ...await importOriginal<typeof import("node:http")>(), createServer: (app: express.Express) => { boundary.app = app; return { listen: boundary.listen, close: boundary.close, on: boundary.serverOn }; } }));
vi.mock("fs", () => ({ default: { existsSync: boundary.exists, readFileSync: boundary.read } }));
vi.mock("../server/_core/oauth", () => ({ registerOAuthRoutes: vi.fn() }));
vi.mock("../server/push-service", () => ({ loadPushTokensFromDb: boundary.tokens, pushTokenStore: new Map(), sendExpoPushNotifications: boundary.watcher, sendTaskCompletionNotification: boundary.watcher, sendBreakingNewsNotification: boundary.watcher, sendChatNotification: boundary.watcher, sendApprovalNotification: boundary.watcher, registerPushToken: boundary.watcher }));
vi.mock("../server/_core/sdk", () => ({ sdk: { authenticateRequest: vi.fn().mockResolvedValue(null) } }));
vi.mock("../server/db", () => ({ getDb: boundary.watcher }));
vi.mock("../server/_core/env", () => ({ ENV: {} }));
vi.mock("../server/_core/notification", () => ({ notifyOwner: boundary.watcher }));
vi.mock("../server/_core/llm", () => ({ invokeLLM: boundary.watcher }));
vi.mock("../server/_core/voiceTranscription", () => ({ transcribeAudio: boundary.watcher }));
vi.mock("../server/storage", () => ({ storagePut: boundary.watcher, storageGet: boundary.watcher }));
vi.mock("../server/pdf-generator", () => ({ generateResponsePdf: boundary.watcher }));
vi.mock("pdf-parse", () => ({ default: boundary.watcher }));
vi.mock("../server/manus-agent-service", () => ({ activateAgent: boundary.watcher, getTaskStatus: boundary.watcher }));
vi.mock("../server/daily-briefing-service", () => ({ getDailyBriefing: boundary.watcher }));
vi.mock("../server/tts-service", () => ({ generateSpeech: boundary.watcher, isTTSAvailable: boundary.watcher }));

let watcherModule: typeof import("../server/task-watcher");

function request(url: string, method = "GET", headers: Record<string, string> = {}) {
  const req = new IncomingMessage(new Socket()); req.url = url; req.method = method; req.headers = headers;
  const res = new ServerResponse(req);
  return new Promise<{ status: number; body: string }>((resolve, reject) => {
    let body = "";
    const text = (chunk: unknown) => chunk instanceof Uint8Array ? Buffer.from(chunk).toString("utf8") : String(chunk);
    res.write = ((chunk: unknown) => { body += text(chunk); return true; }) as typeof res.write;
    res.end = ((chunk?: unknown) => { if (chunk) body += text(chunk); res.emit("finish"); resolve({ status: res.statusCode, body }); return res; }) as typeof res.end;
    boundary.app!(req as unknown as express.Request, res as unknown as express.Response, reject);
  });
}

beforeEach(async () => {
  vi.resetModules(); boundary.app = null; boundary.fatal.clear();
  boundary.listen.mockReset().mockImplementation((_port, ready) => { ready(); });
  boundary.close.mockReset().mockImplementation(done => done());
  boundary.serverOn.mockReset(); boundary.exit.mockReset(); boundary.watcher.mockReset();
  boundary.tokens.mockReset().mockResolvedValue(undefined);
  boundary.exists.mockReset().mockReturnValue(true);
  boundary.read.mockReset().mockReturnValue("<html><head></head><body>synthetic-page</body></html>");
  const originalOn = process.on;
  vi.spyOn(process, "on").mockImplementation(function (event: string, listener: (...args: unknown[]) => unknown) {
    if (event === "uncaughtException" || event === "unhandledRejection") { boundary.fatal.set(event, listener); return process; }
    return originalOn.call(process, event, listener);
  } as typeof process.on);
  vi.spyOn(process, "exit").mockImplementation(boundary.exit as never);
  vi.spyOn(console, "log").mockImplementation(() => {}); vi.spyOn(console, "warn").mockImplementation(() => {}); vi.spyOn(console, "error").mockImplementation(() => {});
  watcherModule = await import("../server/task-watcher");
  vi.spyOn(watcherModule, "initTaskWatcher");
  await import("../server/_core/index");
});
afterEach(() => { watcherModule?.stopTaskWatcher(); vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe("actual bootstrap with external listener/process fixtures", () => {
  it("never starts an unused local provider watcher in MC proxy mode", () => {
    expect(boundary.listen).toHaveBeenCalledTimes(1); expect(watcherModule.initTaskWatcher).not.toHaveBeenCalled(); expect(boundary.watcher).not.toHaveBeenCalled();
  });
  it.each(["uncaughtException", "unhandledRejection"])("makes health unhealthy immediately after %s and requests controlled nonzero exit", async event => {
    const ready = await request("/api/health"); expect(ready.status).toBe(200);
    boundary.fatal.get(event)!(new Error("synthetic-provider-secret"));
    const failed = await request("/api/health"); expect(failed.status).toBe(503);
    expect(JSON.parse(failed.body)).toMatchObject({ ok: false, live: false, ready: false });
    expect(boundary.close).toHaveBeenCalledTimes(1); expect(boundary.exit).toHaveBeenCalledWith(1);
    expect((await request("/api/proxy-health")).body).toContain("CC_PROCESS_UNHEALTHY");
    expect(JSON.stringify(vi.mocked(console.error).mock.calls)).not.toContain("synthetic-provider-secret");
  });
  it("requests nonzero shutdown on existing listener startup error", () => {
    const callback = boundary.serverOn.mock.calls.find(([event]) => event === "error")![1];
    callback(new Error("synthetic-provider-secret"));
    expect(boundary.exit).toHaveBeenCalledWith(1);
  });
  it("disables the scheduled route before a body larger than the parser budget", async () => {
    const result = await request("/api/scheduled/morning-brief", "POST", { "content-length": "90000000", "content-type": "application/json" });
    expect(result.status).toBe(503); expect(result.body).toContain("LEGACY_LOCAL_EXECUTION_DISABLED");
  });
  it("rejects raw SPA traversal before route exists/read and preserves normal route HTML", async () => {
    boundary.exists.mockClear(); boundary.read.mockClear();
    const result = await request("/../../outside/index");
    expect(result.status).toBe(400); expect(result.body).toContain("REQUEST_PATH_INVALID");
    expect(boundary.exists).not.toHaveBeenCalled(); expect(boundary.read).not.toHaveBeenCalled();
    const normal = await request("/settings"); expect(normal.status).toBe(200);
    expect(normal.body).toContain("synthetic-page");
    expect(boundary.read.mock.calls[0][0]).toMatch(/\/web\/settings\/index\.html$/);
  });
  it("applies stack/raw-error sanitization to the actual tRPC HTTP adapter", async () => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("synthetic-provider-secret")));
    const result = await request("/api/trpc/higgins.getBuilding");
    expect(result.status).toBe(503); expect(result.body).toContain("MC_CLOUD_UNAVAILABLE"); expect(result.body).not.toMatch(/stack|synthetic-provider-secret/);
  });
  it("rejects batch limits before a real router handler", async () => {
    const result = await request(`/api/trpc/${Array(11).fill("higgins.getBuilding").join(",")}?batch=1`);
    expect(result.status).toBe(413); expect(result.body).toContain("TRPC_BATCH_LIMIT");
  });
});
