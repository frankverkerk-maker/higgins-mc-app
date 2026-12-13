import { afterEach, describe, expect, it, vi } from "vitest";
import { MC_ORIGIN } from "../lib/command-task-client";
import { MC_DEVICE_SESSION_HEADER, MC_DEVICE_SESSION_KEY } from "../lib/mc-device-session";
import { McDeviceSessionManager, type McDeviceSessionBundle, type McDeviceSessionStorage } from "../lib/mc-device-session-manager";
import { runOwnerStorageOperation } from "../lib/owner-storage-queue";
import { webcrypto } from "node:crypto";
import { CC_RETURN_ORIGIN, McReturnController, type ReturnState } from "../lib/mc-return-client";

const NOW = Date.UTC(2026, 11, 13, 12);
const ACCESS = 600_000;
const REFRESH = 28_800_000;
const A = "fixture-mc-owner-A", B = "fixture-mc-owner-B";
const SCOPES = ["cc:command:delegate", "cc:contact:create", "cc:approval:read", "cc:agent:command", "cc:document:upload"];
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((done, fail) => { resolve = done; reject = fail; });
  return { promise, resolve, reject };
}
const json = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status });
function fixture() {
  const data = new Map<string, string>();
  let now = NOW, generation = 3;
  let owner = A;
  const storage: McDeviceSessionStorage = {
    getItem: vi.fn(async key => data.get(key) ?? null),
    setItem: vi.fn(async (key, value) => { data.set(key, value); }),
    removeItem: vi.fn(async key => { data.delete(key); }),
  };
  const initial: McDeviceSessionBundle = {
    accessToken: "fixture-access-one", refreshToken: "fixture-refresh-one", deviceId: "fixture-device",
    accessExpiresAt: NOW + ACCESS, refreshExpiresAt: NOW + REFRESH, scopes: [...SCOPES],
  };
  const status = () => ({ paired: true, ownerId: owner, deviceId: initial.deviceId, scopes: [...SCOPES], authenticatedAt: NOW });
  const next = () => ({ ...initial, accessToken: "fixture-access-two", refreshToken: "fixture-refresh-two", accessExpiresAt: now + ACCESS });
  const fetcher = vi.fn<typeof fetch>(async url => String(url).endsWith("/api/device/status") ? json(status()) : json(next()));
  const manager = new McDeviceSessionManager({ storage, fetch: fetcher as unknown as typeof fetch, now: () => now, getAuthGeneration: () => generation, timeoutMs: 50 });
  const rawRecord = (overrides: Record<string, unknown> = {}) => ({ ...initial, origin: MC_ORIGIN, ownerId: owner, paired: true, authenticatedAt: NOW, ...overrides });
  const seed = (overrides: Record<string, unknown> = {}) => data.set(MC_DEVICE_SESSION_KEY, JSON.stringify(rawRecord(overrides)));
  const install = () => manager.installVerified(initial, manager.startLogin());
  return { data, storage, initial, status, next, fetcher, manager, seed, install, rawRecord,
    setNow: (value: number) => { now = value; }, invalidate: () => { generation++; }, setOwner: (value: string) => { owner = value; } };
}
afterEach(() => { vi.useRealTimers(); });

describe("real manager plus return client after logout and concurrent refresh", () => {
  it.each(["logout", "uncertain-refresh"])("starts one fresh PKCE flow after %s without unblocking old command access", async cause => {
    const f = fixture(); f.seed();
    if (cause === "logout") { await f.manager.logout(); f.invalidate(); }
    else {
      f.fetcher.mockResolvedValueOnce(json({}, 503));
      await expect(f.manager.refresh()).rejects.toBeDefined();
    }
    await expect(f.manager.session()).rejects.toMatchObject({ kind: "auth" });
    const requestId = "fixture_request_0123456789";
    const popup = { closed: false, location: { href: "about:blank" }, close: vi.fn() };
    const states: ReturnState[] = [];
    let beginBody: Record<string, string> | undefined;
    f.fetcher.mockImplementation(async (url, init) => {
      const path = new URL(String(url)).pathname;
      if (path.endsWith("/begin")) {
        beginBody = JSON.parse(init!.body as string);
        return json({ requestId, authorizeUrl: `${MC_ORIGIN}/api/device/return/authorize?requestId=${requestId}`, expiresAt: NOW + 300000 });
      }
      if (path.endsWith("/exchange")) return json(f.initial);
      if (path === "/api/device/status") return json(f.status());
      throw new Error("UNEXPECTED_FIXTURE_ENDPOINT");
    });
    const controller = new McReturnController({ browser: { origin: CC_RETURN_ORIGIN, crypto: webcrypto as unknown as Crypto, open: () => popup, listen: () => () => {} }, sessions: f.manager, fetch: f.fetcher as typeof fetch, now: () => NOW, onState: next => states.push(next) });
    try {
      await controller.start();
      expect(beginBody).toBeDefined(); expect(beginBody).not.toHaveProperty("deviceId");
      expect(f.fetcher.mock.calls.filter(([url]) => String(url).endsWith("/begin"))).toHaveLength(1);
      await expect(f.manager.session()).rejects.toMatchObject({ kind: "auth" });
      await controller.receive({ origin: MC_ORIGIN, source: popup, data: { type: "higgins.mc.return.complete", requestId, state: beginBody!.state, code: "fixture_complete_0123456789", expiresAt: NOW + 60000 } });
      expect(states.at(-1)).toBe("connected");
      expect(JSON.parse(f.data.get(MC_DEVICE_SESSION_KEY)!)).toEqual(f.rawRecord());
      await expect(f.manager.session()).resolves.toMatchObject({ owner: A });
    } finally { controller.dispose(); }
  });
  it.each(["failure", "success"])("a refresh started after startLogin cannot overwrite or block the new installation on late %s", async result => {
    const f = fixture(); f.seed(); f.setNow(NOW + ACCESS + 1);
    const ticket = f.manager.startLogin();
    const held = deferred<Response>(), entered = deferred<void>();
    f.fetcher.mockImplementation(async url => {
      if (String(url).endsWith("/refresh")) { entered.resolve(); return held.promise; }
      return json(f.status());
    });
    const old = f.manager.session().catch(error => error);
    await entered.promise;
    const fresh = { ...f.next(), accessToken: "fixture-new-passkey-access", refreshToken: "fixture-new-passkey-refresh" };
    await f.manager.installVerified(fresh, ticket);
    const committed = f.data.get(MC_DEVICE_SESSION_KEY);
    await expect(f.manager.session()).resolves.toMatchObject({ headers: { [MC_DEVICE_SESSION_HEADER]: fresh.accessToken } });
    held.resolve(result === "failure" ? json({}, 503) : json({ ...f.next(), accessToken: "fixture-old-refresh-access", refreshToken: "fixture-old-refresh-token" }));
    await old;
    expect(f.data.get(MC_DEVICE_SESSION_KEY)).toBe(committed);
    await expect(f.manager.session()).resolves.toMatchObject({ owner: A, headers: { [MC_DEVICE_SESSION_HEADER]: fresh.accessToken } });
    expect(f.fetcher.mock.calls.filter(([url]) => String(url).endsWith("/refresh"))).toHaveLength(1);
  });
  it("consumes a successful local installation ticket so its replay cannot issue another status read or write", async () => {
    const f = fixture(); const ticket = f.manager.startLogin();
    await f.manager.installVerified(f.initial, ticket);
    await expect(f.manager.installVerified(f.initial, ticket)).rejects.toMatchObject({ kind: "auth" });
    expect(f.fetcher).toHaveBeenCalledTimes(1); expect(f.storage.setItem).toHaveBeenCalledTimes(1);
  });
});

// No class/runtime/session validator mocks. All responses and persisted bytes below are fixtures,
// not live MC issuance, CORS certification, WebAuthn or personal biometric evidence.
describe("verified full bundle installation", () => {
  it("uses only exact MC status, omit credentials and access device header; stores all contract fields and server owner", async () => {
    const f = fixture(); await f.install();
    expect(f.fetcher).toHaveBeenCalledTimes(1);
    const [url, init] = f.fetcher.mock.calls[0];
    expect(url).toBe(`${MC_ORIGIN}/api/device/status`);
    expect(init).toMatchObject({ method: "GET", credentials: "omit", redirect: "error", headers: { [MC_DEVICE_SESSION_HEADER]: f.initial.accessToken } });
    expect(init?.body).toBeUndefined();
    expect(Object.keys(init!.headers!)).toEqual([MC_DEVICE_SESSION_HEADER]);
    expect(JSON.parse(f.data.get(MC_DEVICE_SESSION_KEY)!)).toEqual(f.rawRecord());
    expect(await f.manager.session()).toEqual({ owner: A, headers: { [MC_DEVICE_SESSION_HEADER]: f.initial.accessToken } });
    expect(await f.manager.deviceId()).toBe(f.initial.deviceId);
    expect(f.fetcher).toHaveBeenCalledTimes(1);
  });
  it("normalizes existing ISO authenticatedAt to epoch-ms and compares scope sets, not ordering", async () => {
    const f = fixture();
    f.fetcher.mockResolvedValue(json({ ...f.status(), scopes: [...SCOPES].reverse(), authenticatedAt: new Date(NOW).toISOString() }));
    await f.install();
    expect(JSON.parse(f.data.get(MC_DEVICE_SESSION_KEY)!).authenticatedAt).toBe(NOW);
  });
  it("rejects non-MC origins before any fetch or storage", () => {
    const f = fixture();
    expect(() => new McDeviceSessionManager({ storage: f.storage, fetch: f.fetcher as unknown as typeof fetch, origin: `${MC_ORIGIN}/` })).toThrow();
    expect(f.fetcher).not.toHaveBeenCalled();
  });
  it.each([
    { accessToken: " " }, { accessToken: "bad token" }, { accessToken: "bad\nheader" }, { accessToken: "a".repeat(8193) },
    { refreshToken: "" }, { refreshToken: "bad\trefresh" }, { refreshToken: "r".repeat(8193) }, { deviceId: " " },
    { accessExpiresAt: NOW }, { accessExpiresAt: NOW / 1000 }, { accessExpiresAt: Infinity }, { accessExpiresAt: NOW + 0.5 },
    { accessExpiresAt: NOW + ACCESS + 30_001 }, { refreshExpiresAt: NOW }, { refreshExpiresAt: NaN },
    { refreshExpiresAt: NOW + REFRESH + 30_001 }, { refreshExpiresAt: NOW + 100 },
    { scopes: [] }, { scopes: [SCOPES[0], SCOPES[0]] }, { scopes: [" "] }, { scopes: ["cc:finance:publish"] },
    { scopes: "cc:command:delegate" },
  ])("rejects malformed bundle before network: %j", async invalid => {
    const f = fixture();
    await expect(f.manager.installVerified({ ...f.initial, ...invalid } as McDeviceSessionBundle, f.manager.startLogin())).rejects.toBeDefined();
    expect(f.fetcher).not.toHaveBeenCalled(); expect(f.storage.setItem).not.toHaveBeenCalled();
  });
  it.each([
    { paired: false }, { ownerId: undefined }, { ownerId: " " }, { deviceId: "other-device" }, { deviceId: undefined },
    { scopes: SCOPES.slice(1) }, { scopes: [SCOPES[0], SCOPES[0]] }, { scopes: ["cc:registry:activate"] },
    { authenticatedAt: undefined }, { authenticatedAt: NOW / 1000 }, { authenticatedAt: "1700000000" },
    { authenticatedAt: NOW + 30_001 }, { authenticatedAt: "invalid" }, { authenticatedAt: NOW - REFRESH - 30_001 },
  ])("rejects incomplete or mismatched validator status: %j", async invalid => {
    const f = fixture(); f.fetcher.mockResolvedValue(json({ ...f.status(), ...invalid }));
    await expect(f.install()).rejects.toBeDefined(); expect(f.storage.setItem).not.toHaveBeenCalled();
  });
  it("rejects REST wrapper instead of inventing success/owner authority", async () => {
    const f = fixture(); f.fetcher.mockResolvedValue(json({ success: true, data: f.status() }));
    await expect(f.install()).rejects.toBeDefined(); expect(f.storage.setItem).not.toHaveBeenCalled();
  });
  it.each([401, 403, 409, 503])("fails closed on HTTP denial %i without persisting a bundle", async code => {
    const f = fixture(); f.fetcher.mockResolvedValue(json(f.status(), code));
    await expect(f.install()).rejects.toBeDefined(); expect(f.storage.setItem).not.toHaveBeenCalled();
  });
  it("rejects redirected/cross-origin status, JSON failures and CORS/network failures without retry", async () => {
    for (const mode of ["redirect", "url", "json", "cors"]) {
      const f = fixture();
      if (mode === "cors") f.fetcher.mockRejectedValue(new TypeError("fixture CORS denial"));
      else if (mode === "json") f.fetcher.mockResolvedValue(new Response("not JSON"));
      else {
        const response = json(f.status());
        Object.defineProperty(response, mode === "redirect" ? "redirected" : "url", { value: mode === "redirect" ? true : "https://other.invalid/api/device/status" });
        f.fetcher.mockResolvedValue(response);
      }
      await expect(f.install()).rejects.toBeDefined(); expect(f.fetcher).toHaveBeenCalledTimes(1);
      expect(f.storage.setItem).not.toHaveBeenCalled();
    }
  });
  it("rechecks bundle expiry after waiting on storage queue", async () => {
    const f = fixture(); const entered = deferred<void>(), held = deferred<void>();
    const queued = runOwnerStorageOperation(f.storage, async () => { entered.resolve(); await held.promise; });
    await entered.promise;
    const observed = f.install().catch(error => error);
    await vi.waitFor(() => expect(f.fetcher).toHaveBeenCalledTimes(1));
    f.setNow(NOW + ACCESS + 1); held.resolve(); await queued;
    expect(await observed).toMatchObject({ kind: "auth" }); expect(f.storage.setItem).not.toHaveBeenCalled();
  });
  it("reports storage write failures without claiming success", async () => {
    const f = fixture(); f.storage.setItem = vi.fn(async () => { throw new Error("fixture write denied"); });
    await expect(f.install()).rejects.toMatchObject({ kind: "storage" });
    await expect(f.manager.session()).rejects.toMatchObject({ kind: "auth" });
  });
  it("uncertain installation storage write remains logically blocked even if bytes were written", async () => {
    const f = fixture();
    f.storage.setItem = vi.fn(async (key, value) => { f.data.set(key, value); throw new Error("fixture uncertain install write"); });
    await expect(f.install()).rejects.toMatchObject({ kind: "storage" });
    await expect(f.manager.session()).rejects.toMatchObject({ kind: "auth" });
    expect(f.storage.removeItem).not.toHaveBeenCalled();
  });
});

describe("session reads and login lifecycle", () => {
  it("permits validated legacy access-only reads but never fabricates refresh/status authority", async () => {
    const f = fixture();
    const { accessToken, deviceId, accessExpiresAt } = f.initial;
    f.data.set(MC_DEVICE_SESSION_KEY, JSON.stringify({ origin: MC_ORIGIN, ownerId: A, accessToken, deviceId, accessExpiresAt }));
    expect(await f.manager.session()).toEqual({ owner: A, headers: { [MC_DEVICE_SESSION_HEADER]: accessToken } });
    expect(await f.manager.deviceId()).toBe(deviceId);
    await expect(f.manager.refresh()).rejects.toBeDefined(); expect(f.fetcher).not.toHaveBeenCalled();
    expect(JSON.parse(f.data.get(MC_DEVICE_SESSION_KEY)!)).not.toHaveProperty("refreshToken");
  });
  it.each([
    { origin: "https://other.invalid" }, { ownerId: " " }, { refreshToken: undefined },
    { scopes: [SCOPES[0], SCOPES[0]] }, { paired: false }, { refreshExpiresAt: NOW },
    { authenticatedAt: NOW + 60_000 }, { accessToken: " " },
  ])("does not downgrade corrupt full records or accept authority from cache: %j", async bad => {
    const f = fixture(); f.seed(bad);
    await expect(f.manager.session()).rejects.toBeDefined(); expect(f.fetcher).not.toHaveBeenCalled();
  });
  it("returns no deviceId for absent or malformed records and propagates storage failure", async () => {
    const f = fixture(); expect(await f.manager.deviceId()).toBeNull();
    f.data.set(MC_DEVICE_SESSION_KEY, "broken"); expect(await f.manager.deviceId()).toBeNull();
    f.storage.getItem = vi.fn(async () => { throw new Error("fixture read denied"); });
    await expect(f.manager.deviceId()).rejects.toMatchObject({ kind: "storage" });
  });
  it("startLogin and current-ticket cancellation preserve existing valid stored session", async () => {
    const f = fixture(); f.seed();
    const ticket = f.manager.startLogin(); expect((await f.manager.session()).owner).toBe(A);
    f.manager.cancelLogin(ticket); expect((await f.manager.session()).owner).toBe(A);
    await expect(f.manager.installVerified(f.initial, ticket)).rejects.toMatchObject({ kind: "auth" });
    expect(f.fetcher).not.toHaveBeenCalled(); expect(f.storage.removeItem).not.toHaveBeenCalled();
  });
  it("old ticket cancellation cannot invalidate the current ticket", async () => {
    const f = fixture(); const old = f.manager.startLogin(), current = f.manager.startLogin();
    f.manager.cancelLogin(old); await f.manager.installVerified(f.initial, current);
    expect((await f.manager.session()).owner).toBe(A);
  });
  it("blocks late installation after status await on cancel, generation change or newer login", async () => {
    for (const mode of ["cancel", "generation", "new"]) {
      const f = fixture(); f.seed(); const held = deferred<Response>(); f.fetcher.mockImplementation(() => held.promise);
      const ticket = f.manager.startLogin(); const work = f.manager.installVerified(f.initial, ticket).catch(error => error);
      await vi.waitFor(() => expect(f.fetcher).toHaveBeenCalledTimes(1));
      if (mode === "cancel") f.manager.cancelLogin(ticket);
      else if (mode === "generation") f.invalidate();
      else f.manager.startLogin();
      held.resolve(json(f.status())); expect(await work).toMatchObject({ kind: "auth" });
      expect(f.storage.setItem).not.toHaveBeenCalled();
    }
  });
  it("guards response-body await, not just fetch resolution", async () => {
    const f = fixture(); const held = deferred<unknown>(), entered = deferred<void>();
    const response = json(f.status()); response.json = async () => { entered.resolve(); return held.promise; };
    f.fetcher.mockResolvedValue(response); const ticket = f.manager.startLogin();
    const work = f.manager.installVerified(f.initial, ticket).catch(error => error); await entered.promise;
    f.manager.cancelLogin(ticket); held.resolve(f.status());
    expect(await work).toMatchObject({ kind: "auth" }); expect(f.storage.setItem).not.toHaveBeenCalled();
  });
  it("generation fences a held session/deviceId read", async () => {
    for (const method of ["session", "deviceId"] as const) {
      const f = fixture(); const held = deferred<string | null>(), entered = deferred<void>();
      f.storage.getItem = vi.fn(async () => { entered.resolve(); return held.promise; });
      const work = f.manager[method]().catch(error => error); await entered.promise; f.invalidate(); held.resolve(JSON.stringify(f.rawRecord()));
      expect(await work).toMatchObject({ kind: "auth" });
    }
  });
});

describe("refresh rotation and single-flight", () => {
  it("single-flights expired concurrent readers and verifies rotated access before one atomic full write", async () => {
    const f = fixture(); f.seed(); f.setNow(NOW + ACCESS + 1);
    const held = deferred<Response>(), entered = deferred<void>();
    f.fetcher.mockImplementation(async url => {
      if (String(url).endsWith("/refresh")) { entered.resolve(); return held.promise; }
      return json(f.status());
    });
    const calls = Array.from({ length: 8 }, () => f.manager.session());
    await entered.promise; held.resolve(json(f.next()));
    const results = await Promise.all(calls);
    expect(results.every(result => result.headers[MC_DEVICE_SESSION_HEADER] === "fixture-access-two")).toBe(true);
    expect(f.fetcher).toHaveBeenCalledTimes(2); expect(f.storage.setItem).toHaveBeenCalledTimes(2);
    expect(JSON.parse(vi.mocked(f.storage.setItem).mock.calls[0][1])).toEqual({ ...f.rawRecord(), refreshClaim: { version: 1, state: "consumed" } });
    const [url, init] = f.fetcher.mock.calls[0];
    expect(url).toBe(`${MC_ORIGIN}/api/device/session/refresh`);
    expect(init).toMatchObject({ method: "POST", credentials: "omit", redirect: "error", headers: { "Content-Type": "application/json" } });
    expect(JSON.parse(init!.body as string)).toEqual({ refreshToken: "fixture-refresh-one" });
    const saved = JSON.parse(f.data.get(MC_DEVICE_SESSION_KEY)!);
    expect(saved).toMatchObject({ refreshToken: "fixture-refresh-two", refreshExpiresAt: NOW + REFRESH, ownerId: A });
    expect((await f.manager.session()).owner).toBe(A); expect(f.fetcher).toHaveBeenCalledTimes(2);
  });
  it("explicit refresh is single-flight per revision", async () => {
    const f = fixture(); f.seed(); const held = deferred<Response>();
    f.fetcher.mockImplementation(async url => String(url).endsWith("/refresh") ? held.promise : json(f.status()));
    const calls = [f.manager.refresh(), f.manager.refresh(), f.manager.refresh()];
    await vi.waitFor(() => expect(f.fetcher).toHaveBeenCalledTimes(1)); held.resolve(json(f.next()));
    await Promise.all(calls); expect(f.fetcher).toHaveBeenCalledTimes(2);
  });
  it.each([
    { refreshExpiresAt: NOW + REFRESH + 1 }, { refreshToken: "fixture-refresh-one" },
    { deviceId: "fixture-other-device" }, { scopes: SCOPES.slice(1) }, { accessToken: " " },
  ])("fails closed on invalid/replayed rotation %j without retry or local purge", async bad => {
    const f = fixture(); f.seed(); f.setNow(NOW + ACCESS + 1);
    f.fetcher.mockResolvedValue(json({ ...f.next(), ...bad }));
    await expect(f.manager.session()).rejects.toBeDefined();
    await expect(f.manager.session()).rejects.toMatchObject({ kind: "auth" });
    await expect(f.manager.refresh()).rejects.toMatchObject({ kind: "auth" });
    expect(f.fetcher).toHaveBeenCalledTimes(1); expect(f.storage.removeItem).not.toHaveBeenCalled();
    expect(f.storage.setItem).toHaveBeenCalledTimes(1);
    expect(JSON.parse(f.data.get(MC_DEVICE_SESSION_KEY)!)).toEqual({ ...f.rawRecord(), refreshClaim: { version: 1, state: "consumed" } });
  });
  it.each([401, 403, 409, 503])("invalidates local family on refresh HTTP %i; never retries", async code => {
    const f = fixture(); f.seed(); f.setNow(NOW + ACCESS + 1); f.fetcher.mockResolvedValue(json({}, code));
    await expect(f.manager.session()).rejects.toBeDefined(); await expect(f.manager.session()).rejects.toMatchObject({ kind: "auth" });
    expect(f.fetcher).toHaveBeenCalledTimes(1); expect(f.storage.removeItem).not.toHaveBeenCalled();
  });
  it("rejects rotated status owner mismatch and stores only the consumed claim, never the rotation", async () => {
    const f = fixture(); f.seed(); f.setNow(NOW + ACCESS + 1); f.setOwner(B);
    await expect(f.manager.session()).rejects.toMatchObject({ kind: "forbidden" });
    expect(f.fetcher).toHaveBeenCalledTimes(2); expect(f.storage.setItem).toHaveBeenCalledTimes(1);
    expect(JSON.parse(f.data.get(MC_DEVICE_SESSION_KEY)!)).toEqual({ ...f.rawRecord({ ownerId: A }), refreshClaim: { version: 1, state: "consumed" } });
  });
  it("new login during uncertain rotation fences the old refresh family until installation", async () => {
    const f = fixture(); f.seed();
    const held = deferred<Response>(); f.fetcher.mockImplementationOnce(() => held.promise);
    const old = f.manager.refresh().catch(error => error);
    await vi.waitFor(() => expect(f.fetcher).toHaveBeenCalledTimes(1));
    const ticket = f.manager.startLogin();
    await expect(f.manager.refresh()).rejects.toMatchObject({ kind: "auth" });
    held.resolve(json(f.next())); expect(await old).toMatchObject({ kind: "auth" });
    f.fetcher.mockResolvedValue(json(f.status())); await f.manager.installVerified(f.initial, ticket);
    expect((await f.manager.session()).owner).toBe(A);
  });
  it("does not refresh at absolute expiry", async () => {
    const f = fixture(); f.seed(); f.setNow(NOW + REFRESH);
    await expect(f.manager.session()).rejects.toMatchObject({ kind: "auth" }); expect(f.fetcher).not.toHaveBeenCalled();
  });
  it("timeouts even if synthetic fetch ignores abort; late response cannot write and no retry follows", async () => {
    vi.useFakeTimers(); const f = fixture(); f.seed(); f.setNow(NOW + ACCESS + 1);
    const held = deferred<Response>(); f.fetcher.mockImplementation(() => held.promise);
    const work = f.manager.session().catch(error => error);
    await vi.advanceTimersByTimeAsync(51); expect(await work).toMatchObject({ kind: "timeout" });
    held.resolve(json(f.next())); await vi.advanceTimersByTimeAsync(1);
    await expect(f.manager.session()).rejects.toMatchObject({ kind: "auth" });
    expect(f.fetcher).toHaveBeenCalledTimes(1); expect(f.storage.setItem).toHaveBeenCalledTimes(1);
    expect(JSON.parse(f.data.get(MC_DEVICE_SESSION_KEY)!)).toEqual({ ...f.rawRecord(), refreshClaim: { version: 1, state: "consumed" } });
  });
  it("network uncertainty invalidates family and does not delete any owner's bytes", async () => {
    const f = fixture(); f.seed(); f.fetcher.mockRejectedValue(new TypeError("fixture network uncertainty"));
    await expect(f.manager.refresh()).rejects.toMatchObject({ kind: "network" });
    await expect(f.manager.refresh()).rejects.toMatchObject({ kind: "auth" });
    expect(f.fetcher).toHaveBeenCalledTimes(1); expect(f.data.has(MC_DEVICE_SESSION_KEY)).toBe(true);
  });
  it("refresh storage failure blocks logical access even if setItem wrote before rejecting", async () => {
    const f = fixture(); f.seed();
    f.storage.setItem = vi.fn(async (key, value) => { f.data.set(key, value); throw new Error("fixture uncertain write"); });
    await expect(f.manager.refresh()).rejects.toMatchObject({ kind: "storage" });
    await expect(f.manager.session()).rejects.toMatchObject({ kind: "auth" });
    expect(f.storage.removeItem).not.toHaveBeenCalled();
  });
});

describe("logout immediate fence, queued full purge and A-to-B safety", () => {
  it("captures MC owner before parent Auth invalidation and purges complete key", async () => {
    const f = fixture(); f.seed(); await f.manager.session();
    const work = f.manager.logout(); f.invalidate();
    await expect(f.manager.session()).rejects.toMatchObject({ kind: "auth" });
    expect(await work).toBe(A); expect(f.data.has(MC_DEVICE_SESSION_KEY)).toBe(false);
    expect(f.storage.removeItem).toHaveBeenCalledWith(MC_DEVICE_SESSION_KEY);
    expect(f.fetcher).not.toHaveBeenCalled();
  });
  it("captures stored trusted owner through queue without Auth cache and ignores malformed owner claims", async () => {
    const f = fixture(); f.seed(); expect(await f.manager.logout()).toBe(A);
    const g = fixture(); g.data.set(MC_DEVICE_SESSION_KEY, JSON.stringify({ origin: MC_ORIGIN, ownerId: "untrusted-only" }));
    expect(await g.manager.logout()).toBeNull(); expect(g.data.has(MC_DEVICE_SESSION_KEY)).toBe(false);
  });
  it("blocks a held read immediately and queues purge after it", async () => {
    const f = fixture(); f.seed(); const raw = f.data.get(MC_DEVICE_SESSION_KEY)!;
    const held = deferred<string | null>(), entered = deferred<void>();
    f.storage.getItem = vi.fn().mockImplementationOnce(async () => { entered.resolve(); return held.promise; }).mockImplementation(async key => f.data.get(key) ?? null);
    const read = f.manager.session().catch(error => error); await entered.promise;
    const clear = f.manager.logout(); held.resolve(raw);
    expect(await read).toMatchObject({ kind: "auth" }); expect(await clear).toBe(A); expect(f.data.has(MC_DEVICE_SESSION_KEY)).toBe(false);
  });
  it("waits after an in-progress atomic write, purges it, and blocks its late result", async () => {
    const f = fixture(); const held = deferred<void>(), entered = deferred<void>();
    f.storage.setItem = vi.fn(async (key, value) => { entered.resolve(); await held.promise; f.data.set(key, value); });
    const install = f.install().catch(error => error); await entered.promise;
    const clear = f.manager.logout(); held.resolve();
    expect(await install).toMatchObject({ kind: "auth" }); expect(await clear).toBe(A); expect(f.data.has(MC_DEVICE_SESSION_KEY)).toBe(false);
  });
  it("old A write and queued logout cannot overwrite or purge a later B login", async () => {
    const f = fixture(); const held = deferred<void>(), entered = deferred<void>(); let first = true;
    f.storage.setItem = vi.fn(async (key, value) => { if (first) { first = false; entered.resolve(); await held.promise; } f.data.set(key, value); });
    const a = f.install().catch(error => error); await entered.promise;
    const clear = f.manager.logout(); f.invalidate(); f.setOwner(B);
    const bTicket = f.manager.startLogin(); const b = f.manager.installVerified({ ...f.initial, accessToken: "fixture-B-access", refreshToken: "fixture-B-refresh" }, bTicket);
    held.resolve(); expect(await a).toMatchObject({ kind: "auth" }); expect(await clear).toBe(A); await b;
    expect((await f.manager.session()).owner).toBe(B);
    expect(JSON.parse(f.data.get(MC_DEVICE_SESSION_KEY)!)).toMatchObject({ ownerId: B, accessToken: "fixture-B-access" });
    expect(f.storage.removeItem).toHaveBeenCalledTimes(1);
  });
  it("old A status callback after logout cannot install over B or purge B", async () => {
    const f = fixture(); f.seed();
    const held = deferred<Response>(); f.fetcher.mockImplementationOnce(() => held.promise);
    const ticketA = f.manager.startLogin(); const a = f.manager.installVerified(f.initial, ticketA).catch(error => error);
    await vi.waitFor(() => expect(f.fetcher).toHaveBeenCalledTimes(1));
    expect(await f.manager.logout()).toBe(A); f.invalidate(); f.setOwner(B);
    await f.manager.installVerified({ ...f.initial, accessToken: "fixture-B-access", refreshToken: "fixture-B-refresh" }, f.manager.startLogin());
    held.resolve(json({ ...f.status(), ownerId: A }));
    expect(await a).toMatchObject({ kind: "auth" }); expect((await f.manager.session()).owner).toBe(B);
    expect(f.storage.setItem).toHaveBeenCalledTimes(1); expect(f.storage.removeItem).toHaveBeenCalledTimes(1);
  });
  it("old A refresh response cannot revive after logout or disturb B", async () => {
    const f = fixture(); f.seed(); f.setNow(NOW + ACCESS + 1);
    const held = deferred<Response>(), entered = deferred<void>();
    f.fetcher.mockImplementation(async url => { if (String(url).endsWith("/refresh")) { entered.resolve(); return held.promise; } return json(f.status()); });
    const a = f.manager.session().catch(error => error); await entered.promise;
    expect(await f.manager.logout()).toBe(A); f.setOwner(B);
    const ticket = f.manager.startLogin(); await f.manager.installVerified({ ...f.next(), accessToken: "fixture-B-access", refreshToken: "fixture-B-refresh" }, ticket);
    held.resolve(json(f.next())); expect(await a).toMatchObject({ kind: "auth" });
    expect((await f.manager.session()).owner).toBe(B); expect(f.storage.removeItem).toHaveBeenCalledTimes(1);
  });
  it("startLogin after family invalidation cannot revive old bytes without new verified installation", async () => {
    const f = fixture(); f.seed(); f.fetcher.mockResolvedValue(json({}, 409));
    await expect(f.manager.refresh()).rejects.toBeDefined(); const ticket = f.manager.startLogin();
    await expect(f.manager.session()).rejects.toMatchObject({ kind: "auth" });
    f.fetcher.mockResolvedValue(json(f.status())); await f.manager.installVerified(f.initial, ticket);
    expect((await f.manager.session()).owner).toBe(A);
  });
  it("purge failure remains blocked and reports incomplete storage cleanup", async () => {
    const f = fixture(); f.seed(); f.storage.removeItem = vi.fn(async () => { throw new Error("fixture purge denial"); });
    await expect(f.manager.logout()).rejects.toMatchObject({ kind: "storage" });
    await expect(f.manager.session()).rejects.toMatchObject({ kind: "auth" });
  });
  it("attempts full purge even when owner read fails, reports failure and does not claim an owner", async () => {
    const f = fixture(); f.seed(); f.storage.getItem = vi.fn(async () => { throw new Error("fixture read denial"); });
    await expect(f.manager.logout()).rejects.toMatchObject({ kind: "storage" });
    expect(f.storage.removeItem).toHaveBeenCalledWith(MC_DEVICE_SESSION_KEY); expect(f.data.has(MC_DEVICE_SESSION_KEY)).toBe(false);
  });
});
