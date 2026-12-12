import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const native = vi.hoisted(() => ({ Platform: { OS: "web" } }));
vi.mock("react-native", () => native);
vi.mock("expo-linking", () => ({
  createURL: () => { throw new Error("OAuth/deep-linking is outside this config test"); },
  canOpenURL: () => { throw new Error("Device effects are forbidden"); },
  openURL: () => { throw new Error("Device effects are forbidden"); },
}));

// Only explicit public synthetic config is supplied. No arbitrary process key,
// credentials, env file, login, or actual health server participates in this test.
const publicConfig = {
  EXPO_PUBLIC_OAUTH_PORTAL_URL: "",
  EXPO_PUBLIC_OAUTH_SERVER_URL: "",
  EXPO_PUBLIC_APP_ID: "",
  EXPO_PUBLIC_OWNER_OPEN_ID: "",
  EXPO_PUBLIC_OWNER_NAME: "",
  EXPO_PUBLIC_API_BASE_URL: "",
};

async function apiConfig(baseUrl = "") {
  for (const [name, value] of Object.entries(publicConfig)) vi.stubEnv(name, value);
  vi.stubEnv("EXPO_PUBLIC_API_BASE_URL", baseUrl);
  vi.resetModules();
  return import("../constants/oauth");
}

beforeEach(() => {
  native.Platform.OS = "web";
  vi.stubGlobal("window", undefined);
  vi.stubGlobal("__DEV__", false);
  vi.stubGlobal("debuggerHost", undefined);
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("real getApiBaseUrl config (synthetic public configuration)", () => {
  it("uses configured API origin and removes its trailing slash", async () => {
    vi.stubGlobal("window", { location: { protocol: "https:", hostname: "8081-other.invalid" } });
    const { getApiBaseUrl, API_BASE_URL } = await apiConfig("https://api.fixture.invalid/");
    expect(API_BASE_URL).toBe("https://api.fixture.invalid/");
    expect(getApiBaseUrl()).toBe("https://api.fixture.invalid");
  });

  it("derives the API tunnel host from the web Metro host", async () => {
    vi.stubGlobal("window", { location: { protocol: "https:", hostname: "8081-sandbox.fixture.invalid" } });
    const { getApiBaseUrl } = await apiConfig();
    expect(getApiBaseUrl()).toBe("https://3000-sandbox.fixture.invalid");
  });

  it("uses relative URLs for a non-tunnel web host", async () => {
    vi.stubGlobal("window", { location: { protocol: "https:", hostname: "app.fixture.invalid" } });
    expect((await apiConfig()).getApiBaseUrl()).toBe("");
  });

  it("derives the native development tunnel without opening a device URL", async () => {
    native.Platform.OS = "ios";
    vi.stubGlobal("__DEV__", true);
    vi.stubGlobal("debuggerHost", "8081-sandbox.fixture.invalid:8081");
    expect((await apiConfig()).getApiBaseUrl()).toBe("https://3000-sandbox.fixture.invalid");
  });

  it("does not invent an API origin on native without a configured tunnel", async () => {
    native.Platform.OS = "android";
    expect((await apiConfig()).getApiBaseUrl()).toBe("");
  });
});

describe("health GET wire contract — SIMULATED fetch, not live reachability", () => {
  it("addresses /api/health from real app config with a bounded GET and parses the fixture", async () => {
    const { getApiBaseUrl } = await apiConfig("https://api.fixture.invalid/");
    const timestamp = "2026-12-12T12:00:00.000Z";
    const fetcher = vi.fn<typeof fetch>(async (url, init) => {
      expect(url).toBe("https://api.fixture.invalid/api/health");
      expect(init).toMatchObject({ method: "GET", redirect: "error", credentials: "omit" });
      expect(init?.signal).toBeInstanceOf(AbortSignal);
      expect(init?.signal?.aborted).toBe(false);
      return new Response(JSON.stringify({ ok: true, timestamp }), {
        status: 200, headers: { "content-type": "application/json" },
      });
    });
    vi.stubGlobal("fetch", fetcher);
    // This is the explicit probe contract, not a duplicated production client or
    // health-handler implementation. The app's getApiBaseUrl above remains real.
    const response = await fetch(`${getApiBaseUrl()}/api/health`, {
      method: "GET", redirect: "error", credentials: "omit", signal: AbortSignal.timeout(1_000),
    });
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toContain("application/json");
    expect(await response.json()).toEqual({ ok: true, timestamp });
  });
});
