import { afterEach, describe, expect, it, vi } from "vitest";
import type { TrpcContext } from "../server/_core/context";

// Keep appRouter, _core/trpc and _core/cookies REAL. Only unrelated effectful
// imports are replaced before evaluation. No SDK, createContext, login, real DB,
// session record, storage or server startup is used by these handler assertions.
const boundary = vi.hoisted(() => ({
  forbidden: vi.fn(() => { throw new Error("Unrelated side effect forbidden in logout handler test"); }),
}));
vi.mock("../server/db", () => ({ getDb: boundary.forbidden, upsertUser: boundary.forbidden, getUserByOpenId: boundary.forbidden }));
vi.mock("../server/_core/sdk", () => { throw new Error("Real SDK must not be imported in logout handler test"); });
vi.mock("../server/_core/env", () => ({ ENV: { elevenLabsApiKey: "" } }));
vi.mock("../server/_core/notification", () => ({ notifyOwner: boundary.forbidden }));
vi.mock("../server/_core/llm", () => ({ invokeLLM: boundary.forbidden }));
vi.mock("../server/_core/voiceTranscription", () => ({ transcribeAudio: boundary.forbidden }));
vi.mock("../server/storage", () => ({ storagePut: boundary.forbidden, storageGet: boundary.forbidden }));
vi.mock("../server/push-service", () => ({
  pushTokenStore: { values: boundary.forbidden },
  sendExpoPushNotifications: boundary.forbidden,
  sendBreakingNewsNotification: boundary.forbidden,
  sendChatNotification: boundary.forbidden,
  sendApprovalNotification: boundary.forbidden,
  registerPushToken: boundary.forbidden,
}));
vi.mock("../server/pdf-generator", () => ({ generateResponsePdf: boundary.forbidden }));
vi.mock("pdf-parse", () => ({ default: boundary.forbidden }));
vi.mock("../server/manus-agent-service", () => ({ activateAgent: boundary.forbidden, getTaskStatus: boundary.forbidden }));
vi.mock("../server/daily-briefing-service", () => ({ getDailyBriefing: boundary.forbidden }));
vi.mock("../server/task-watcher", () => ({ watchTask: boundary.forbidden }));
vi.mock("../server/tts-service", () => ({ generateSpeech: boundary.forbidden, isTTSAvailable: boundary.forbidden }));

import { appRouter } from "../server/routers";
import { COOKIE_NAME } from "../shared/const";

afterEach(() => {
  // Also fail if unrelated handler work swallowed a mocked side-effect error.
  expect(boundary.forbidden).not.toHaveBeenCalled();
});

type CookieCall = { name: string; options: Record<string, unknown> };
function createContextFixture(hostname: string, protocol: string, headers: Record<string, string | string[]> = {}, user: TrpcContext["user"] = null) {
  const clearedCookies: CookieCall[] = [];
  const ctx: TrpcContext = {
    user,
    req: { hostname, protocol, headers } as TrpcContext["req"],
    res: {
      clearCookie(name: string, options: Record<string, unknown>) { clearedCookies.push({ name, options }); },
    } as TrpcContext["res"],
  };
  return { ctx, clearedCookies };
}

const hostCases: Array<{ label: string; hostname: string; protocol: string; headers: Record<string, string | string[]>; secure: boolean; domain: string | undefined }> = [
  { label: "published CC", hostname: "higginsmc-fzaggof9.manus.space", protocol: "https", headers: {}, secure: true, domain: ".manus.space" },
  { label: "legacy preview host", hostname: "3000-cc-preview.manuspre.computer", protocol: "https", headers: {}, secure: true, domain: ".manuspre.computer" },
  { label: "regional preview host", hostname: "3000-cc-preview.us5.manus.computer", protocol: "https", headers: {}, secure: true, domain: ".manus.computer" },
  { label: "hosted HTTPS", hostname: "app.fixture.invalid", protocol: "https", headers: {}, secure: true, domain: ".fixture.invalid" },
  { label: "forwarded HTTPS", hostname: "app.fixture.invalid", protocol: "http", headers: { "x-forwarded-proto": "http, https" }, secure: true, domain: ".fixture.invalid" },
  { label: "forwarded HTTPS array", hostname: "app.fixture.invalid", protocol: "http", headers: { "x-forwarded-proto": ["http", "HTTPS"] }, secure: true, domain: ".fixture.invalid" },
  { label: "localhost HTTP", hostname: "localhost", protocol: "http", headers: {}, secure: false, domain: undefined },
  { label: "localhost HTTPS", hostname: "localhost", protocol: "https", headers: {}, secure: true, domain: undefined },
  { label: "IPv4 loopback", hostname: "127.0.0.1", protocol: "http", headers: {}, secure: false, domain: undefined },
  { label: "IPv6 loopback", hostname: "::1", protocol: "http", headers: {}, secure: false, domain: undefined },
];

describe("real appRouter.auth.logout + real cookie helper (fake request/response only)", () => {
  it.each(hostCases)("clears the host-only app cookie and only its former scope for $label", async ({ hostname, protocol, headers, secure, domain }) => {
    const { ctx, clearedCookies } = createContextFixture(hostname, protocol, headers);
    const result = await appRouter.createCaller(ctx).auth.logout();
    expect(result).toEqual({ success: true });
    const options = { secure, sameSite: "none", httpOnly: true, path: "/" };
    expect(clearedCookies).toEqual([
      { name: COOKIE_NAME, options },
      ...(domain ? [{ name: COOKIE_NAME, options: { ...options, domain } }] : []),
    ]);
    expect(ctx.req.headers).not.toHaveProperty("x-higgins-device-session");
  });

  it("does not require login to clear a stale app cookie, and also handles an existing app-user context", async () => {
    // A plain public-procedure user fixture, not an issued/privileged session.
    const user: NonNullable<TrpcContext["user"]> = {
      id: 1, openId: "synthetic-app-user", email: "user@fixture.invalid", name: "Fixture User",
      loginMethod: "fixture", role: "user", createdAt: new Date(0), updatedAt: new Date(0), lastSignedIn: new Date(0),
    };
    const { ctx, clearedCookies } = createContextFixture("localhost", "http", {}, user);
    expect(await appRouter.createCaller(ctx).auth.logout()).toEqual({ success: true });
    expect(clearedCookies).toHaveLength(1);
    expect(clearedCookies[0].name).toBe(COOKIE_NAME);
    expect(ctx.user).toBe(user);
    expect(ctx.req.headers).not.toHaveProperty("x-higgins-device-session");
  });
});
