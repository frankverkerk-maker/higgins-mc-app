import { beforeEach, afterEach, describe, expect, it, vi } from "vitest";
import express from "express";
import { EventEmitter } from "node:events";
import { COOKIE_NAME } from "../shared/const";

const fx = vi.hoisted(() => ({
  exchange: vi.fn(), info: vi.fn(), sign: vi.fn(), upsert: vi.fn(), user: vi.fn(),
  platform: { OS: "ios" }, storage: new Map<string, string>(), get: vi.fn(), set: vi.fn(), del: vi.fn(),
}));
vi.mock("../server/db", () => ({ upsertUser: fx.upsert, getUserByOpenId: fx.user }));
vi.mock("../server/_core/env", () => ({ ENV: { appId: "fixture-cc-app" } }));
vi.mock("../server/_core/sdk", () => ({ sdk: { exchangeCodeForToken: fx.exchange, getUserInfo: fx.info, createSessionToken: fx.sign } }));
vi.mock("react-native", () => ({ Platform: fx.platform }));
vi.mock("expo-secure-store", () => ({ getItemAsync: fx.get, setItemAsync: fx.set, deleteItemAsync: fx.del }));
vi.mock("expo-linking", () => ({ createURL: () => "manushigginsmcapp://oauth/callback" }));
import { registerOAuthRoutes } from "../server/_core/oauth";

const ORIGIN = "https://higginsmc-fzaggof9.manus.space";
const NATIVE = "manushigginsmcapp://oauth/callback";
const syntheticUser = { id: 7, openId: "fixture-cc-user", name: "Fixture", email: null, loginMethod: "fixture", lastSignedIn: new Date(0) };

// Invoke the REAL registered Express handler chain without opening a socket.
function request(path: string, options: { method?: string; body?: unknown; cookie?: string; host?: string; origin?: string } = {}) {
  const app = express();
  registerOAuthRoutes(app);
  return new Promise<{ status: number; headers: Record<string, any>; body: any }>((resolve, reject) => {
    const req = Object.assign(new EventEmitter(), {
      method: options.method ?? "GET", url: path, body: options.body,
      headers: { host: options.host ?? new URL(ORIGIN).host, "x-forwarded-proto": "https", ...(options.cookie ? { cookie: options.cookie } : {}), ...(options.origin ? { origin: options.origin } : {}) },
      connection: {}, socket: {},
    });
    const headers: Record<string, any> = {};
    const res = Object.assign(new EventEmitter(), {
      statusCode: 200, headersSent: false,
      setHeader(k: string, v: unknown) { headers[k.toLowerCase()] = v; },
      getHeader(k: string) { return headers[k.toLowerCase()]; },
      removeHeader(k: string) { delete headers[k.toLowerCase()]; },
      end(data?: string) {
        let body: unknown = data;
        if (headers["content-type"]?.includes("json") && data) body = JSON.parse(data);
        resolve({ status: this.statusCode, headers, body });
        return this;
      },
    });
    (app as any).handle(req, res, (error: unknown) => error ? reject(error) : resolve({ status: 404, headers, body: null }));
  });
}
function cookies(response: { headers: Record<string, any> }) {
  const jar = new Map<string, string>();
  for (const cookie of ([] as string[]).concat(response.headers["set-cookie"] ?? [])) {
    const pair = cookie.split(";")[0];
    jar.set(pair.slice(0, pair.indexOf("=")), pair);
  }
  return [...jar.values()].join("; ");
}
async function webStart() {
  const response = await request("/api/oauth/start");
  expect(response.status).toBe(302);
  const url = new URL(response.headers.location);
  return { response, url, state: url.searchParams.get("state")! };
}
async function mobileStart() {
  const response = await request("/api/oauth/start", { method: "POST", body: { platform: "native", redirectUri: NATIVE } });
  expect(response.status).toBe(200);
  return { response, ...response.body, state: new URL(response.body.loginUrl).searchParams.get("state")! };
}
beforeEach(() => {
  vi.clearAllMocks(); fx.storage.clear(); fx.platform.OS = "ios";
  vi.stubEnv("NODE_ENV", "production");
  vi.stubEnv("EXPO_PUBLIC_OAUTH_PORTAL_URL", "https://oauth.fixture.invalid");
  vi.stubEnv("EXPO_PUBLIC_API_BASE_URL", "");
  vi.stubEnv("EXPO_WEB_PREVIEW_URL", "https://8081-stale-preview.example.invalid");
  vi.stubEnv("EXPO_PACKAGER_PROXY_URL", "https://8081-other.example.invalid");
  fx.exchange.mockResolvedValue({ accessToken: "fixture-provider-token" });
  fx.info.mockResolvedValue(syntheticUser); fx.user.mockResolvedValue(syntheticUser); fx.sign.mockResolvedValue("fixture-app-session");
  fx.get.mockImplementation(async (key: string) => fx.storage.get(key) ?? null);
  fx.set.mockImplementation(async (key: string, value: string) => { fx.storage.set(key, value); });
  fx.del.mockImplementation(async (key: string) => { fx.storage.delete(key); });
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

describe("real CC OAuth Express handlers / synthetic provider and DB only", () => {
  it("refuses legacy unbound web callbacks before exchange", async () => {
    const state = Buffer.from(`${ORIGIN}/api/oauth/callback`).toString("base64");
    expect((await request(`/api/oauth/callback?code=fixture-code&state=${encodeURIComponent(state)}`)).status).toBe(400);
    expect(fx.exchange).not.toHaveBeenCalled();
  });
  it("refuses blind mobile GET exchanges", async () => {
    const response = await request("/api/oauth/mobile?code=fixture&state=fixture");
    expect(response.status).toBe(405); expect(fx.exchange).not.toHaveBeenCalled();
  });
  it("binds web start to a host-only HttpOnly cookie and encoded JSON nonce", async () => {
    const { response, url, state } = await webStart();
    const data = JSON.parse(Buffer.from(state, "base64").toString());
    expect(data.redirectUri).toBe(`${ORIGIN}/api/oauth/callback`);
    expect(data.nonce).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(url.searchParams.get("responseType")).toBe("code");
    expect(url.searchParams.get("appId")).toBe("fixture-cc-app");
    const cookie = response.headers["set-cookie"].join(";");
    expect(cookie).toContain("HttpOnly"); expect(cookie).toContain("Secure"); expect(cookie).toContain("SameSite=Lax");
    expect(cookie).not.toContain("Domain="); expect(state).not.toContain("fixture-app-session");
  });
  it("accepts a bound web callback once, ignores query identity and returns to this published origin, not preview env", async () => {
    const { response, state } = await webStart();
    const callback = `/api/oauth/callback?code=fixture-code&state=${encodeURIComponent(state)}&user=evil&sessionToken=evil`;
    const result = await request(callback, { cookie: cookies(response) });
    expect(result.status).toBe(302); expect(result.headers.location).toBe(`${ORIGIN}/`);
    expect(fx.exchange).toHaveBeenCalledWith("fixture-code", state);
    expect(fx.sign).toHaveBeenCalledWith(syntheticUser.openId, expect.any(Object));
    expect(result.headers.location).not.toContain("fixture-app-session");
    const sessionCookies = result.headers["set-cookie"].filter((cookie: string) => cookie.startsWith(`${COOKIE_NAME}=`));
    expect(sessionCookies).toHaveLength(2);
    expect(sessionCookies[0]).toContain("Domain=.manus.space");
    expect(sessionCookies[0]).toContain("Expires=Thu, 01 Jan 1970");
    expect(sessionCookies[1]).toContain(`${COOKIE_NAME}=fixture-app-session`);
    expect(sessionCookies[1]).not.toContain("Domain=");
    expect((await request(callback, { cookie: cookies(response) })).status).toBe(400);
    expect(fx.exchange).toHaveBeenCalledTimes(1);
  });
  it("rejects missing/different-browser cookie without consuming the owner's transaction", async () => {
    const a = await webStart(); const b = await webStart();
    const callback = `/api/oauth/callback?code=fixture-code&state=${encodeURIComponent(a.state)}`;
    expect((await request(callback)).status).toBe(400);
    expect((await request(callback, { cookie: cookies(b.response) })).status).toBe(400);
    expect(fx.exchange).not.toHaveBeenCalled();
    expect((await request(callback, { cookie: cookies(a.response) })).status).toBe(302);
  });
  it("rejects nonce/redirect tampering, duplicated params, wrong callback host and provider errors before exchange", async () => {
    const a = await webStart(); const value = JSON.parse(Buffer.from(a.state, "base64").toString());
    for (const change of [{ nonce: "x".repeat(43) }, { redirectUri: "https://evil.invalid/api/oauth/callback" }]) {
      const altered = Buffer.from(JSON.stringify({ ...value, ...change })).toString("base64");
      expect((await request(`/api/oauth/callback?code=x&state=${encodeURIComponent(altered)}`, { cookie: cookies(a.response) })).status).toBe(400);
    }
    expect((await request(`/api/oauth/callback?code=x&code=y&state=${encodeURIComponent(a.state)}`, { cookie: cookies(a.response) })).status).toBe(400);
    expect((await request(`/api/oauth/callback?code=x&state=${encodeURIComponent(a.state)}`, { cookie: cookies(a.response), host: "evil.invalid" })).status).toBe(400);
    expect((await request(`/api/oauth/callback?error=opaque-provider-error&code=x&state=${encodeURIComponent(a.state)}`, { cookie: cookies(a.response) })).status).toBe(400);
    expect(fx.exchange).not.toHaveBeenCalled();
  });
  it("rejects expired state and consumes before an upstream failure", async () => {
    vi.useFakeTimers(); const a = await webStart(); vi.advanceTimersByTime(11 * 60_000);
    expect((await request(`/api/oauth/callback?code=x&state=${encodeURIComponent(a.state)}`, { cookie: cookies(a.response) })).status).toBe(400);
    vi.useRealTimers(); const b = await webStart(); fx.exchange.mockRejectedValueOnce(new Error("fixture-upstream-secret"));
    const path = `/api/oauth/callback?code=x&state=${encodeURIComponent(b.state)}`;
    expect((await request(path, { cookie: cookies(b.response) })).status).toBe(502);
    expect((await request(path, { cookie: cookies(b.response) })).status).toBe(400);
    expect(fx.exchange).toHaveBeenCalledTimes(1);
  });
  it("rejects unknown hosts, cross-site starts and arbitrary native redirect URIs", async () => {
    expect((await request("/api/oauth/start", { host: "evil.invalid" })).status).toBe(400);
    expect((await request("/api/oauth/start", { origin: "https://evil.invalid" })).status).toBe(400);
    for (const redirectUri of ["https://evil.invalid/oauth/callback", "exp://random/--/oauth/callback", `${NATIVE}?return=evil`]) {
      expect((await request("/api/oauth/start", { method: "POST", body: { platform: "native", redirectUri } })).status).toBe(400);
    }
    expect(fx.exchange).not.toHaveBeenCalled();
  });
  it("uses the exact configured public preview pair in development, but never on published", async () => {
    vi.stubEnv("NODE_ENV", "development");
    vi.stubEnv("EXPO_PUBLIC_API_BASE_URL", "https://3000-cc-preview.example.invalid");
    vi.stubEnv("EXPO_WEB_PREVIEW_URL", "https://8081-cc-preview.example.invalid");
    const host = "3000-cc-preview.example.invalid";
    const response = await request("/api/oauth/start", { host });
    expect(response.status).toBe(302);
    const state = new URL(response.headers.location).searchParams.get("state")!;
    expect(JSON.parse(Buffer.from(state, "base64").toString()).redirectUri).toBe(`https://${host}/api/oauth/callback`);
    const done = await request(`/api/oauth/callback?code=x&state=${encodeURIComponent(state)}`, { host, cookie: cookies(response) });
    expect(done.headers.location).toBe("https://8081-cc-preview.example.invalid/");
    const sessionCookie = done.headers["set-cookie"].find((cookie: string) => cookie.startsWith(`${COOKIE_NAME}=fixture-app-session;`));
    expect(sessionCookie).toBeDefined(); expect(sessionCookie).not.toContain("Domain=");
  });
  it("requires a native verifier held outside the authorization URL and consumes it once", async () => {
    const a = await mobileStart();
    expect(a.verifier).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(a.loginUrl).not.toContain(a.verifier);
    const body = { code: "fixture-code", state: a.state, verifier: a.verifier };
    expect((await request("/api/oauth/mobile", { method: "POST", body: { ...body, verifier: "wrong" } })).status).toBe(400);
    expect(fx.exchange).not.toHaveBeenCalled();
    const result = await request("/api/oauth/mobile", { method: "POST", body });
    expect(result.status).toBe(200); expect(result.body.app_session_id).toBe("fixture-app-session");
    expect((await request("/api/oauth/mobile", { method: "POST", body })).status).toBe(400);
    expect(fx.exchange).toHaveBeenCalledTimes(1);
  });
  it("keeps web and native transactions non-interchangeable and logout revokes browser transaction", async () => {
    const a = await mobileStart(); const b = await webStart();
    expect((await request(`/api/oauth/callback?code=x&state=${encodeURIComponent(a.state)}`)).status).toBe(400);
    expect((await request("/api/oauth/mobile", { method: "POST", body: { code: "x", state: b.state, verifier: a.verifier } })).status).toBe(400);
    await request("/api/auth/logout", { method: "POST", cookie: cookies(b.response) });
    expect((await request(`/api/oauth/callback?code=x&state=${encodeURIComponent(b.state)}`, { cookie: cookies(b.response) })).status).toBe(400);
    expect(fx.exchange).not.toHaveBeenCalled();
  });
  it("logout while a web exchange is pending prevents a late Set-Cookie from restoring a session", async () => {
    const a = await webStart();
    let release!: (value: { accessToken: string }) => void;
    fx.exchange.mockImplementationOnce(() => new Promise(resolve => { release = resolve; }));
    const callback = request(`/api/oauth/callback?code=x&state=${encodeURIComponent(a.state)}`, { cookie: cookies(a.response) });
    await waitFor(() => !!release);
    await request("/api/auth/logout", { method: "POST", cookie: cookies(a.response) });
    release({ accessToken: "fixture-provider-token" });
    const result = await callback;
    expect(result.status).toBe(502);
    expect(JSON.stringify(result.headers)).not.toContain("fixture-app-session");
  });
});

import { beginNativeOAuth, completeNativeOAuth } from "../lib/oauth-transaction";
import * as Auth from "../lib/_core/auth";
import { getLoginUrl, startOAuthLogin } from "../constants/oauth";

function installFixtureTransport(options: { pauseExchange?: boolean; verified?: boolean } = {}) {
  let release: ((value: Response) => void) | undefined;
  const calls: Array<{ path: string; body?: any; headers: Headers }> = [];
  vi.stubGlobal("fetch", vi.fn(async (input: string | URL | Request, init: RequestInit = {}) => {
    const url = new URL(String(input), ORIGIN);
    const body = typeof init.body === "string" ? JSON.parse(init.body) : undefined;
    const headers = new Headers(init.headers);
    calls.push({ path: url.pathname, body, headers });
    if (url.pathname === "/api/auth/me") {
      expect(headers.get("Authorization")).toBe("Bearer fixture-app-session");
      return Response.json({ user: options.verified === false ? null : syntheticUser });
    }
    expect(["/api/oauth/start", "/api/oauth/mobile"]).toContain(url.pathname);
    expect(url.search).toBe("");
    const result = await request(url.pathname, { method: init.method, body });
    const response = Response.json(result.body, { status: result.status });
    if (url.pathname === "/api/oauth/mobile" && options.pauseExchange) return new Promise<Response>(resolve => { release = resolve; });
    return response;
  }));
  return { calls, release: () => { if (!release) throw new Error("fixture exchange was not paused"); release(Response.json({ app_session_id: "fixture-app-session", user: syntheticUser })); } };
}
async function waitFor(predicate: () => boolean) {
  for (let i = 0; i < 100 && !predicate(); i++) await new Promise(resolve => setTimeout(resolve, 1));
  expect(predicate()).toBe(true);
}
describe("actual native client transaction + real Express handlers with synthetic transport", () => {
  it("persists before opening and proves a native callback against server verifier then authenticated /me", async () => {
    const transport = installFixtureTransport();
    const loginUrl = await getLoginUrl();
    expect(fx.storage.size).toBe(1);
    const state = new URL(loginUrl).searchParams.get("state")!;
    const result = await completeNativeOAuth({ code: "fixture-code", state });
    expect(result.openId).toBe(syntheticUser.openId);
    expect(transport.calls.map(call => call.path)).toEqual(["/api/oauth/start", "/api/oauth/mobile", "/api/auth/me"]);
    const exchange = transport.calls[1];
    expect(exchange.body.verifier).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(loginUrl).not.toContain(exchange.body.verifier);
    expect(fx.storage.has("cc.oauth.transaction.v1")).toBe(false);
    await expect(completeNativeOAuth({ code: "fixture-code", state })).rejects.toThrow();
    expect(fx.exchange).toHaveBeenCalledTimes(1);
  });
  it("rejects callbacks without a saved transaction, old URI-state, provider errors and URL identities without network", async () => {
    const transport = installFixtureTransport();
    for (const params of [{ code: "x", state: "x" }, { code: "x", state: Buffer.from(NATIVE).toString("base64") }, { error: "opaque-fixture-secret" }, { code: "x", state: "x", user: "forged" }, { code: "x", state: "x", sessionToken: "forged" }, { code: ["x"], state: "x" }]) {
      await expect(completeNativeOAuth(params)).rejects.toThrow();
    }
    expect(transport.calls).toEqual([]); expect(fx.exchange).not.toHaveBeenCalled();
  });
  it("rejects mismatched or expired callbacks before exchange and serializes duplicate callbacks", async () => {
    const transport = installFixtureTransport();
    const login = await beginNativeOAuth(NATIVE); const state = new URL(login).searchParams.get("state")!;
    await expect(completeNativeOAuth({ code: "x", state: `${state}wrong` })).rejects.toThrow();
    expect(transport.calls).toHaveLength(1);
    const results = await Promise.allSettled([completeNativeOAuth({ code: "x", state }), completeNativeOAuth({ code: "x", state })]);
    expect(results.map(value => value.status).sort()).toEqual(["fulfilled", "rejected"]);
    expect(fx.exchange).toHaveBeenCalledTimes(1);
    const next = await beginNativeOAuth(NATIVE); const nextState = new URL(next).searchParams.get("state")!;
    vi.useFakeTimers(); vi.advanceTimersByTime(11 * 60_000);
    await expect(completeNativeOAuth({ code: "x", state: nextState })).rejects.toThrow();
    expect(fx.exchange).toHaveBeenCalledTimes(1);
  });
  it("logout before callback cancels saved transaction without an exchange", async () => {
    const transport = installFixtureTransport();
    const login = await beginNativeOAuth(NATIVE); const state = new URL(login).searchParams.get("state")!;
    Auth.invalidateAuthState();
    await expect(completeNativeOAuth({ code: "x", state })).rejects.toThrow();
    expect(fx.storage.has("cc.oauth.transaction.v1")).toBe(false);
    expect(transport.calls).toHaveLength(1); expect(fx.exchange).not.toHaveBeenCalled();
  });
  it.each(["logout", "unmount"])("late native exchange after %s cannot persist a token or identity", async (reason) => {
    const transport = installFixtureTransport({ pauseExchange: true });
    const login = await beginNativeOAuth(NATIVE); const state = new URL(login).searchParams.get("state")!;
    const controller = new AbortController();
    const work = completeNativeOAuth({ code: "x", state }, controller.signal);
    const checked = expect(work).rejects.toThrow();
    await waitFor(() => transport.calls.some(call => call.path === "/api/oauth/mobile"));
    await new Promise(resolve => setTimeout(resolve, 1));
    if (reason === "logout") Auth.invalidateAuthState(); else controller.abort();
    transport.release(); await checked;
    expect(transport.calls.some(call => call.path === "/api/auth/me")).toBe(false);
    expect(fx.set.mock.calls.filter(([key]) => key !== "cc.oauth.transaction.v1")).toEqual([]);
  });
  it("does not report sign-in or retain a token when server /me cannot authenticate it", async () => {
    installFixtureTransport({ verified: false });
    const login = await beginNativeOAuth(NATIVE); const state = new URL(login).searchParams.get("state")!;
    await expect(completeNativeOAuth({ code: "x", state })).rejects.toThrow("APP_OAUTH_NOT_VERIFIED");
    expect(await Auth.getSessionToken()).toBeNull();
  });
  it("fails closed if SecureStore cannot save or delete the one-time transaction", async () => {
    const transport = installFixtureTransport();
    fx.set.mockRejectedValueOnce(new Error("fixture storage denied"));
    await expect(beginNativeOAuth(NATIVE)).rejects.toThrow();
    const login = await beginNativeOAuth(NATIVE); const state = new URL(login).searchParams.get("state")!;
    fx.del.mockRejectedValueOnce(new Error("fixture deletion denied"));
    await expect(completeNativeOAuth({ code: "x", state })).rejects.toThrow();
    expect(transport.calls.map(call => call.path)).toEqual(["/api/oauth/start", "/api/oauth/start"]);
    expect(fx.exchange).not.toHaveBeenCalled();
  });
  it("web start remains a server navigation and web frontend callback cannot exchange native codes", async () => {
    fx.platform.OS = "web";
    vi.stubGlobal("window", { location: { protocol: "https:", hostname: new URL(ORIGIN).hostname, href: "" } });
    const transport = installFixtureTransport();
    expect(await getLoginUrl()).toMatch(/\/api\/oauth\/start$/);
    await startOAuthLogin();
    expect(window.location.href).toMatch(/\/api\/oauth\/start$/);
    await expect(completeNativeOAuth({ code: "x", state: "x" })).rejects.toThrow();
    expect(transport.calls).toEqual([]);
  });
});

describe("actual existing OAuthService state-to-provider payload", () => {
  it("exchanges the checked JSON redirectUri, rejects legacy state and never sends the verifier to the provider", async () => {
    const actual = await vi.importActual<typeof import("../server/_core/sdk")>("../server/_core/sdk");
    const client = (actual.sdk as any).client;
    const post = vi.spyOn(client, "post").mockResolvedValue({ data: { accessToken: "fixture-provider-token" } });
    try {
      const state = Buffer.from(JSON.stringify({ redirectUri: NATIVE, nonce: "n".repeat(43) })).toString("base64");
      await actual.sdk.exchangeCodeForToken("fixture-code", state);
      expect(post).toHaveBeenCalledWith("/webdev.v1.WebDevAuthPublicService/ExchangeToken", {
        clientId: "fixture-cc-app", grantType: "authorization_code", code: "fixture-code", redirectUri: NATIVE,
      });
      await expect(actual.sdk.exchangeCodeForToken("x", Buffer.from(NATIVE).toString("base64"))).rejects.toThrow("Invalid OAuth state");
      expect(post).toHaveBeenCalledTimes(1);
    } finally { post.mockRestore(); }
  });
});
