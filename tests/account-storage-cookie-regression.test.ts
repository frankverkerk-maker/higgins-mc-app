import { beforeEach, afterEach, describe, expect, it, vi } from "vitest";
import express from "express";
import { EventEmitter } from "node:events";

const fx = vi.hoisted(() => ({
  platform: { OS: "ios" }, storage: new Map<string, string>(), get: vi.fn(), set: vi.fn(), del: vi.fn(),
  authenticate: vi.fn(), exchange: vi.fn(), info: vi.fn(), sign: vi.fn(), upsert: vi.fn(), user: vi.fn(),
}));
vi.mock("react-native", () => ({ Platform: fx.platform }));
vi.mock("expo-secure-store", () => ({ getItemAsync: fx.get, setItemAsync: fx.set, deleteItemAsync: fx.del }));
vi.mock("expo-linking", () => ({ createURL: () => "manushigginsmcapp://oauth/callback" }));
vi.mock("../server/db", () => ({ upsertUser: fx.upsert, getUserByOpenId: fx.user }));
vi.mock("../server/_core/env", () => ({ ENV: { appId: "fixture-cc-app" } }));
vi.mock("../server/_core/sdk", () => ({ sdk: { authenticateRequest: fx.authenticate, exchangeCodeForToken: fx.exchange, getUserInfo: fx.info, createSessionToken: fx.sign } }));
import * as Auth from "../lib/_core/auth";
import { beginNativeOAuth, completeNativeOAuth } from "../lib/oauth-transaction";
import { SESSION_TOKEN_KEY, USER_INFO_KEY } from "../constants/oauth";
import { COOKIE_NAME } from "../shared/const";
import { getSessionCookieOptions } from "../server/_core/cookies";
import { registerOAuthRoutes } from "../server/_core/oauth";

const ORIGIN = "https://higginsmc-fzaggof9.manus.space";
const NATIVE = "manushigginsmcapp://oauth/callback";
const account = (id: number): Auth.User => ({ id, openId: `fixture-account-${id}`, name: "Same display name", email: null, loginMethod: "fixture", lastSignedIn: new Date(0) });
function deferred<T = void>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(r => { resolve = r; });
  return { promise, resolve };
}
function transport() {
  let starts = 0;
  const calls: string[] = [];
  vi.stubGlobal("fetch", vi.fn(async (input: string, init: RequestInit = {}) => {
    const path = new URL(input, ORIGIN).pathname;
    calls.push(path);
    if (path === "/api/oauth/start") {
      const id = ++starts;
      const state = `fixture-state-${id}`;
      const url = new URL("https://oauth.fixture.invalid/app-auth");
      url.searchParams.set("state", state); url.searchParams.set("redirectUri", NATIVE);
      return Response.json({ state, verifier: "v".repeat(43), redirectUri: NATIVE, expiresAt: Date.now() + 60_000, loginUrl: url.toString() });
    }
    if (path === "/api/oauth/mobile") {
      const body = JSON.parse(String(init.body));
      return Response.json({ app_session_id: `fixture-token-${body.code}`, user: { forged: true } });
    }
    if (path === "/api/auth/me") {
      const token = new Headers(init.headers).get("authorization");
      const id = Number(token?.match(/fixture-token-(\d+)$/)?.[1]);
      if (!id) return Response.json({ user: null }, { status: 401 });
      return Response.json({ user: account(id) });
    }
    throw new Error(`Unexpected fixture HTTP path: ${path}`);
  }));
  return calls;
}
async function start() { return new URL(await beginNativeOAuth(NATIVE)).searchParams.get("state")!; }

// The actual Express chain runs in-memory; no listener or real HTTP client.
function request(path: string, host = new URL(ORIGIN).host, headers: Record<string, string> = {}, body?: unknown) {
  const app = express(); registerOAuthRoutes(app);
  return new Promise<{ status: number; cookies: string[]; headers: Record<string, any> }>((resolve, reject) => {
    const req = Object.assign(new EventEmitter(), { method: "POST", url: path, body, headers: { host, "x-forwarded-proto": "https", ...headers }, connection: {}, socket: {} });
    const out: Record<string, any> = {};
    const res = Object.assign(new EventEmitter(), { statusCode: 200, headersSent: false,
      setHeader(k: string, v: unknown) { out[k.toLowerCase()] = v; }, getHeader(k: string) { return out[k.toLowerCase()]; }, removeHeader(k: string) { delete out[k.toLowerCase()]; },
      end() { resolve({ status: this.statusCode, cookies: ([] as string[]).concat(out["set-cookie"] ?? []), headers: out }); return this; },
    });
    (app as any).handle(req, res, (e: unknown) => e ? reject(e) : resolve({ status: 404, cookies: [], headers: out }));
  });
}
beforeEach(async () => {
  vi.clearAllMocks(); fx.platform.OS = "ios"; fx.storage.clear();
  fx.get.mockImplementation(async (key: string) => fx.storage.get(key) ?? null);
  fx.set.mockImplementation(async (key: string, value: string) => { fx.storage.set(key, value); });
  fx.del.mockImplementation(async (key: string) => { fx.storage.delete(key); });
  Auth.invalidateAuthState();
  await Promise.all([Auth.removeSessionToken(), Auth.clearUserInfo()]);
  vi.stubEnv("EXPO_PUBLIC_API_BASE_URL", ""); vi.stubEnv("NODE_ENV", "production");
  fx.authenticate.mockResolvedValue(account(2));
});
afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); });

describe("real account storage lifecycle / native SecureStore boundary", () => {
  it.each([SESSION_TOKEN_KEY, USER_INFO_KEY])("held A write on %s → logout → B → release A preserves B token and display owner", async (heldKey) => {
    const calls = transport(); const a = await start();
    const entered = deferred(); const release = deferred();
    let held = false;
    fx.set.mockImplementation(async (key: string, value: string) => {
      if (!held && key === heldKey) { held = true; entered.resolve(); await release.promise; }
      fx.storage.set(key, value);
    });
    const old = completeNativeOAuth({ code: "1", state: a });
    const oldChecked = expect(old).rejects.toThrow();
    await entered.promise;
    Auth.invalidateAuthState();
    const purge = Promise.all([Auth.removeSessionToken(), Auth.clearUserInfo()]);
    const b = await start();
    const next = completeNativeOAuth({ code: "2", state: b });
    // A may have reached storage, but B must survive after its late completion.
    await new Promise(resolve => setTimeout(resolve, 5));
    release.resolve();
    await oldChecked; await purge;
    expect((await next).openId).toBe(account(2).openId);
    expect(await Auth.getSessionToken()).toBe("fixture-token-2");
    expect((await Auth.getUserInfo())?.openId).toBe(account(2).openId);
    expect(fx.storage.has("cc.oauth.transaction.v1")).toBe(false);
    expect(calls.filter(path => path === "/api/oauth/mobile")).toHaveLength(2);
    await expect(completeNativeOAuth({ code: "1", state: a })).rejects.toThrow();
    expect(calls.filter(path => path === "/api/oauth/mobile")).toHaveLength(2);
  });
  it("a delayed logout purge cannot erase a newly committed account in the same post-logout generation", async () => {
    await Auth.setSessionToken("fixture-token-1"); await Auth.setUserInfo(account(1));
    Auth.invalidateAuthState();
    transport(); const b = await start(); await completeNativeOAuth({ code: "2", state: b });
    // Existing logout waits for its HTTP boundary before these cleanup calls.
    await Promise.all([Auth.removeSessionToken(), Auth.clearUserInfo()]);
    expect(await Auth.getSessionToken()).toBe("fixture-token-2");
    expect((await Auth.getUserInfo())?.openId).toBe(account(2).openId);
  });
  it("logout during an ordinary user-cache write rejects the stale write without restoring cache", async () => {
    const entered = deferred(); const release = deferred();
    fx.set.mockImplementationOnce(async (key: string, value: string) => { entered.resolve(); await release.promise; fx.storage.set(key, value); });
    const writing = Auth.setUserInfo(account(1));
    const checked = expect(writing).rejects.toThrow();
    await entered.promise; Auth.invalidateAuthState();
    const purge = Auth.clearUserInfo(); release.resolve();
    await checked; await purge;
    expect(await Auth.getUserInfo()).toBeNull(); expect(fx.storage.has(USER_INFO_KEY)).toBe(false);
  });
  it.each([SESSION_TOKEN_KEY, USER_INFO_KEY])("abort during held native %s write rolls back only this installation before B commits", async heldKey => {
    transport(); const a = await start();
    const entered = deferred(); const release = deferred(); let held = false;
    fx.set.mockImplementation(async (key: string, value: string) => {
      if (!held && key === heldKey) { held = true; entered.resolve(); await release.promise; }
      fx.storage.set(key, value);
    });
    const controller = new AbortController();
    const old = completeNativeOAuth({ code: "1", state: a }, controller.signal);
    const checked = expect(old).rejects.toThrow("APP_OAUTH_CANCELLED");
    await entered.promise; controller.abort();
    const b = await start(); const next = completeNativeOAuth({ code: "2", state: b });
    release.resolve(); await checked; await next;
    expect(await Auth.getSessionToken()).toBe("fixture-token-2");
    expect((await Auth.getUserInfo())?.openId).toBe(account(2).openId);
  });
  it("failed verification after logout never restores an older account from rollback", async () => {
    await Auth.setSessionToken("fixture-token-1"); await Auth.setUserInfo(account(1));
    Auth.invalidateAuthState(); transport();
    await expect(Auth.installNativeAccountSession("fixture-token-2", Auth.getAuthGeneration(), () => true, async () => null)).rejects.toThrow();
    expect(await Auth.getSessionToken()).toBeNull(); expect(await Auth.getUserInfo()).toBeNull();
    expect(fx.storage.has(SESSION_TOKEN_KEY)).toBe(false); expect(fx.storage.has(USER_INFO_KEY)).toBe(false);
  });
  it("native in-flight install hides both account reads until token and verified cache agree", async () => {
    await Auth.setSessionToken("fixture-token-1"); await Auth.setUserInfo(account(1));
    transport(); const b = await start(); const entered = deferred(); const release = deferred();
    fx.set.mockImplementationOnce(async (key: string, value: string) => { entered.resolve(); await release.promise; fx.storage.set(key, value); });
    const next = completeNativeOAuth({ code: "2", state: b }); await entered.promise;
    expect(await Auth.getSessionToken()).toBeNull(); expect(await Auth.getUserInfo()).toBeNull();
    release.resolve(); await next;
    expect(await Auth.getSessionToken()).toBe("fixture-token-2"); expect((await Auth.getUserInfo())?.openId).toBe(account(2).openId);
  });
  it("rollback failure blocks reads until a new verified install, without poisoning the stable queue", async () => {
    transport(); const a = await start();
    fx.del.mockImplementation(async (key: string) => { if (key === SESSION_TOKEN_KEY) throw new Error("fixture rollback denied"); fx.storage.delete(key); });
    await expect(Auth.installNativeAccountSession("fixture-token-1", Auth.getAuthGeneration(), () => true, async () => null)).rejects.toThrow();
    expect(await Auth.getSessionToken()).toBeNull(); expect(await Auth.getUserInfo()).toBeNull();
    fx.del.mockImplementation(async (key: string) => { fx.storage.delete(key); });
    await completeNativeOAuth({ code: "2", state: a });
    expect(await Auth.getSessionToken()).toBe("fixture-token-2"); expect((await Auth.getUserInfo())?.openId).toBe(account(2).openId);
  });
  it("late ordinary A display write cannot mix with B's verified native account in the same generation", async () => {
    transport(); const b = await start(); await completeNativeOAuth({ code: "2", state: b });
    await expect(Auth.setUserInfo(account(1))).rejects.toThrow("APP_AUTH_CANCELLED");
    expect(await Auth.getSessionToken()).toBe("fixture-token-2"); expect((await Auth.getUserInfo())?.openId).toBe(account(2).openId);
    await Auth.setUserInfo({ ...account(2), name: "Updated verified display" });
    expect((await Auth.getUserInfo())?.name).toBe("Updated verified display");
  });
  it("held native transaction write → logout → B start cannot remove B's verifier", async () => {
    transport(); const entered = deferred(); const release = deferred(); let held = false;
    fx.set.mockImplementation(async (key: string, value: string) => {
      if (!held && key === "cc.oauth.transaction.v1") { held = true; entered.resolve(); await release.promise; }
      fx.storage.set(key, value);
    });
    const old = start(); const checked = expect(old).rejects.toThrow("APP_OAUTH_START_CANCELLED");
    await entered.promise; Auth.invalidateAuthState(); const next = start(); release.resolve();
    await checked; const b = await next;
    expect(JSON.parse(fx.storage.get("cc.oauth.transaction.v1")!).state).toBe(b);
    await completeNativeOAuth({ code: "2", state: b });
    expect(await Auth.getSessionToken()).toBe("fixture-token-2");
  });
  it("account install and logout touch neither MC-device bytes nor unrelated owner/legacy keys", async () => {
    const preserved = new Map([
      ["higgins_mc_device_session_v1", "fixture-MC-record-not-an-account"],
      ["higgins_chat_history_v2", "fixture-legacy-chat"],
      ["fixture-owner-B-document", "fixture-owner-document"],
    ]);
    for (const [key, value] of preserved) fx.storage.set(key, value);
    transport(); const a = await start(); await completeNativeOAuth({ code: "1", state: a });
    expect((await Auth.getUserInfo())?.openId).toBe(account(1).openId);
    Auth.invalidateAuthState(); await Promise.all([Auth.removeSessionToken(), Auth.clearUserInfo()]);
    expect(await Auth.getSessionToken()).toBeNull(); expect(await Auth.getUserInfo()).toBeNull();
    for (const [key, value] of preserved) expect(fx.storage.get(key)).toBe(value);
    expect(fx.del.mock.calls.every(([key]) => [SESSION_TOKEN_KEY, USER_INFO_KEY, "cc.oauth.transaction.v1"].includes(key))).toBe(true);
  });
});

describe("real host-only account-cookie issuance and canonical-name migration", () => {
  it.each(["higginsmc-fzaggof9.manus.space", "3000-cc-preview.manuspre.computer", "3000-cc-preview.us5.manus.computer", "localhost", "127.0.0.1", "::1"])("new cookie options omit Domain on %s", hostname => {
    const options = getSessionCookieOptions({ hostname, protocol: "https", headers: {} } as any);
    expect(options).not.toHaveProperty("domain");
    expect(options).toMatchObject({ httpOnly: true, secure: true, path: "/", sameSite: "none" });
  });
  it.each([
    ["higginsmc-fzaggof9.manus.space", ".manus.space"],
    ["3000-cc-preview.manuspre.computer", ".manuspre.computer"],
    ["3000-cc-preview.us5.manus.computer", ".manus.computer"],
  ])("logout clears host-only and exactly the former broad cookie on %s", async (host, domain) => {
    const result = await request("/api/auth/logout", host);
    const accountCookies = result.cookies.filter(cookie => cookie.startsWith(`${COOKIE_NAME}=`));
    expect(result.status).toBe(200); expect(accountCookies).toHaveLength(2);
    expect(accountCookies.filter(cookie => !cookie.includes("Domain="))).toHaveLength(1);
    expect(accountCookies.filter(cookie => cookie.includes(`Domain=${domain}`))).toHaveLength(1);
    for (const cookie of accountCookies) expect(cookie).toContain("Expires=Thu, 01 Jan 1970");
  });
  it("session establishment expires the former canonical-name broad cookie before issuing a host-only credential", async () => {
    const result = await request("/api/auth/session", undefined, { authorization: "Bearer fixture-token-2" });
    expect(result.status).toBe(200);
    const accountCookies = result.cookies.filter(cookie => cookie.startsWith(`${COOKIE_NAME}=`));
    expect(accountCookies).toHaveLength(2);
    expect(accountCookies[0]).toContain("Domain=.manus.space");
    expect(accountCookies[0]).toContain("Expires=Thu, 01 Jan 1970");
    expect(accountCookies[1]).toContain(`${COOKIE_NAME}=fixture-token-2`);
    expect(accountCookies[1]).not.toContain("Domain=");
  });
  it.each(["localhost", "127.0.0.1", "::1"])("does not fabricate a legacy parent-domain cookie on %s", async host => {
    const result = await request("/api/auth/logout", host);
    const accountCookies = result.cookies.filter(cookie => cookie.startsWith(`${COOKIE_NAME}=`));
    expect(accountCookies).toHaveLength(1); expect(accountCookies[0]).not.toContain("Domain=");
  });
});
