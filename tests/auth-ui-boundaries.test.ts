import { beforeEach, afterEach, describe, expect, it, vi } from "vitest";

const fx = vi.hoisted(() => ({
  platform: { OS: "web" }, secure: new Map<string, string>(), local: new Map<string, string>(),
  get: vi.fn(), set: vi.fn(), del: vi.fn(),
}));
vi.mock("react-native", () => ({ Platform: fx.platform }));
vi.mock("expo-secure-store", () => ({ getItemAsync: fx.get, setItemAsync: fx.set, deleteItemAsync: fx.del }));
vi.mock("@/constants/oauth", () => ({ SESSION_TOKEN_KEY: "fixture-session", USER_INFO_KEY: "fixture-user", getApiBaseUrl: () => "https://app.invalid" }));
import * as Auth from "../lib/_core/auth";
import * as Api from "../lib/_core/api";

describe("auth/UI sensitive boundaries", () => {
  beforeEach(() => {
    vi.clearAllMocks(); fx.platform.OS = "web"; fx.secure.clear(); fx.local.clear();
    fx.get.mockImplementation(async (key: string) => fx.secure.get(key) ?? null);
    fx.set.mockImplementation(async (key: string, value: string) => { fx.secure.set(key, value); });
    fx.del.mockImplementation(async (key: string) => { fx.secure.delete(key); });
    vi.stubGlobal("window", { localStorage: { getItem: (k: string) => fx.local.get(k) ?? null, setItem: (k: string, v: string) => fx.local.set(k, v), removeItem: (k: string) => fx.local.delete(k) } });
  });
  afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

  it("does not log OAuth query secrets, token prefixes, Set-Cookie, response bodies or user PII", async () => {
    const spies = [vi.spyOn(console, "log").mockImplementation(() => {}), vi.spyOn(console, "warn").mockImplementation(() => {}), vi.spyOn(console, "error").mockImplementation(() => {})];
    const secret = "opaque-fixture-secret-DO-NOT-LOG";
    const user = { id: 4, openId: secret, name: secret, email: secret, loginMethod: "fixture", lastSignedIn: new Date() };
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ app_session_id: secret, user }), { headers: { "content-type": "application/json", "Set-Cookie": `session=${secret}` } })));
    await Api.exchangeOAuthCode(secret, secret);
    await Auth.setUserInfo(user);
    await Auth.getUserInfo();
    expect(JSON.stringify(spies.flatMap(spy => spy.mock.calls))).not.toContain(secret);
  });

  it("propagates native session deletion failure instead of claiming local logout succeeded", async () => {
    fx.platform.OS = "ios";
    fx.del.mockRejectedValue(new Error("fixture storage denied"));
    await expect(Auth.removeSessionToken()).rejects.toThrow();
  });

  it("propagates identity-cache deletion failure", async () => {
    fx.platform.OS = "ios";
    fx.del.mockRejectedValue(new Error("fixture storage denied"));
    await expect(Auth.clearUserInfo()).rejects.toThrow();
  });
});
