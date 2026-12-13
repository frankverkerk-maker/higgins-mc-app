import { describe, expect, it, vi } from "vitest";
import { webcrypto } from "node:crypto";
import { MC_ORIGIN } from "../lib/command-task-client";
import { MC_DEVICE_SESSION_HEADER, MC_DEVICE_SESSION_KEY } from "../lib/mc-device-session";
import { McDeviceSessionManager, type McDeviceSessionBundle, type McDeviceSessionStorage } from "../lib/mc-device-session-manager";
import { CC_RETURN_ORIGIN, McReturnController, type ReturnState } from "../lib/mc-return-client";

// Real manager, validator, return controller and shared queue; only storage/fetch are fixtures.
const NOW = Date.UTC(2026, 11, 13, 12);
const ACCESS = 600_000, REFRESH = 28_800_000;
const A = "fixture-owner-A", B = "fixture-owner-B";
const SCOPES = ["cc:command:delegate", "cc:approval:read"];
const CLAIM = { version: 1, state: "consumed" };
const json = (value: unknown) => new Response(JSON.stringify(value));
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  return { promise, resolve };
}
function fixture() {
  const data = new Map<string, string>();
  let now = NOW, generation = 0;
  const initial: McDeviceSessionBundle = { accessToken: "fixture-access-A", refreshToken: "fixture-refresh-A", deviceId: "fixture-device", accessExpiresAt: NOW + ACCESS, refreshExpiresAt: NOW + REFRESH, scopes: [...SCOPES] };
  const record = (owner = A, value = initial) => ({ ...value, origin: MC_ORIGIN, ownerId: owner, paired: true, authenticatedAt: NOW });
  const storage: McDeviceSessionStorage = {
    getItem: vi.fn(async key => data.get(key) ?? null),
    setItem: vi.fn(async (key, value) => { data.set(key, value); }),
    removeItem: vi.fn(async key => { data.delete(key); }),
  };
  const next = () => ({ ...initial, accessToken: "fixture-access-rotated", refreshToken: "fixture-refresh-rotated", accessExpiresAt: now + ACCESS });
  const fetcher = vi.fn<typeof fetch>(async (url, init) => String(url).endsWith("/refresh") ? json(next()) : json({ paired: true, ownerId: (init?.headers as Record<string, string>)[MC_DEVICE_SESSION_HEADER].includes("-B") ? B : A, deviceId: initial.deviceId, scopes: SCOPES, authenticatedAt: NOW }));
  const create = () => new McDeviceSessionManager({ storage, fetch: fetcher as typeof fetch, now: () => now, getAuthGeneration: () => generation, timeoutMs: 200 });
  const manager = create();
  const seed = () => data.set(MC_DEVICE_SESSION_KEY, JSON.stringify(record()));
  const posts = () => fetcher.mock.calls.filter(([url]) => String(url).endsWith("/refresh"));
  const freshB = () => ({ ...initial, accessToken: "fixture-access-B", refreshToken: "fixture-refresh-B", accessExpiresAt: now + ACCESS });
  return { data, storage, initial, record, fetcher, next, create, manager, seed, posts, freshB, setNow: (value: number) => { now = value; }, invalidate: () => { generation++; } };
}
function holdFirstWrite(f: ReturnType<typeof fixture>) {
  const entered = deferred<void>(), held = deferred<void>();
  let first = true;
  f.storage.setItem = vi.fn(async (key, value) => {
    if (first) { first = false; entered.resolve(); await held.promise; }
    f.data.set(key, value);
  });
  return { entered, held };
}

describe("durable one-shot refresh on the existing device key", () => {
  it.each([false, true])("lost ACK cannot POST again after a new manager (expired access=%s)", async expired => {
    const f = fixture(); f.seed();
    if (expired) f.setNow(NOW + ACCESS + 1);
    f.fetcher.mockRejectedValue(new TypeError("fixture lost ACK"));
    await expect(expired ? f.manager.session() : f.manager.refresh()).rejects.toMatchObject({ kind: "network" });
    expect(JSON.parse(f.data.get(MC_DEVICE_SESSION_KEY)!)).toEqual({ ...f.record(), refreshClaim: CLAIM });
    const restarted = f.create();
    await expect(restarted.session()).rejects.toMatchObject({ kind: "auth" });
    await expect(restarted.refresh()).rejects.toMatchObject({ kind: "auth" });
    expect(await f.create().deviceId()).toBeNull();
    expect(f.posts()).toHaveLength(1);
  });
  it("persists the full credential-specific claim before entering POST and removes it only after verified rotation", async () => {
    const f = fixture(); f.seed(); f.setNow(NOW + ACCESS + 1);
    f.fetcher.mockImplementation(async (url, init) => {
      if (String(url).endsWith("/refresh")) {
        const saved = JSON.parse(f.data.get(MC_DEVICE_SESSION_KEY)!);
        expect(saved).toEqual({ ...f.record(), refreshClaim: CLAIM });
        expect(JSON.parse(init!.body as string)).toEqual({ refreshToken: saved.refreshToken });
        return json(f.next());
      }
      return json({ paired: true, ownerId: A, deviceId: f.initial.deviceId, scopes: SCOPES, authenticatedAt: NOW });
    });
    await expect(f.manager.session()).resolves.toMatchObject({ owner: A });
    expect(JSON.parse(f.data.get(MC_DEVICE_SESSION_KEY)!)).toEqual(f.record(A, f.next()));
    await expect(f.create().session()).resolves.toMatchObject({ headers: { [MC_DEVICE_SESSION_HEADER]: f.next().accessToken } });
    expect(f.posts()).toHaveLength(1);
    expect(f.storage.setItem).toHaveBeenCalledTimes(2);
  });
  it.each([false, true])("claim write failure means NO POST, including uncertain write (wrote bytes=%s)", async wrote => {
    const f = fixture(); f.seed();
    f.storage.setItem = vi.fn(async (key, value) => { if (wrote) f.data.set(key, value); throw new Error("fixture claim failure"); });
    await expect(f.manager.refresh()).rejects.toMatchObject({ kind: "storage" });
    expect(f.posts()).toHaveLength(0);
    await expect(f.manager.session()).rejects.toMatchObject({ kind: "auth" });
    if (wrote) {
      await expect(f.create().session()).rejects.toMatchObject({ kind: "auth" });
      expect(JSON.parse(f.data.get(MC_DEVICE_SESSION_KEY)!)).toHaveProperty("refreshClaim", CLAIM);
    } else expect(f.data.get(MC_DEVICE_SESSION_KEY)).toBe(JSON.stringify(f.record()));
  });
  it.each([null, false, {}, { version: 2, state: "consumed" }])("presence of a malformed claim fails closed without legacy downgrade: %j", async refreshClaim => {
    const f = fixture(); f.data.set(MC_DEVICE_SESSION_KEY, JSON.stringify({ ...f.record(), refreshClaim }));
    await expect(f.manager.session()).rejects.toMatchObject({ kind: "auth" });
    await expect(f.create().refresh()).rejects.toMatchObject({ kind: "auth" });
    expect(f.fetcher).not.toHaveBeenCalled();
    const { accessToken, accessExpiresAt, deviceId } = f.initial;
    f.data.set(MC_DEVICE_SESSION_KEY, JSON.stringify({ origin: MC_ORIGIN, ownerId: A, accessToken, accessExpiresAt, deviceId, refreshClaim }));
    await expect(f.create().session()).rejects.toMatchObject({ kind: "auth" });
  });
  it("two managers sharing the queue cannot consume the same stored credential", async () => {
    const f = fixture(); f.seed();
    const entered = deferred<void>(), held = deferred<Response>();
    f.fetcher.mockImplementation(async url => {
      if (String(url).endsWith("/refresh")) { entered.resolve(); return held.promise; }
      return json({ paired: true, ownerId: A, deviceId: f.initial.deviceId, scopes: SCOPES, authenticatedAt: NOW });
    });
    const first = f.manager.refresh(); await entered.promise;
    const second = f.create().refresh().catch(error => error);
    held.resolve(json(f.next()));
    expect(await second).toMatchObject({ kind: "auth" });
    await first; expect(f.posts()).toHaveLength(1);
  });
  it("a newer manager installation replaces the claim and fences an older rotation write", async () => {
    const f = fixture(); f.seed();
    const entered = deferred<void>(), held = deferred<Response>();
    f.fetcher.mockImplementation(async (url, init) => {
      if (String(url).endsWith("/refresh")) { entered.resolve(); return held.promise; }
      return json({ paired: true, ownerId: (init!.headers as Record<string, string>)[MC_DEVICE_SESSION_HEADER].includes("-B") ? B : A, deviceId: f.initial.deviceId, scopes: SCOPES, authenticatedAt: NOW });
    });
    const old = f.manager.refresh().catch(error => error); await entered.promise;
    const newer = f.create(); await newer.installVerified(f.freshB(), newer.startLogin());
    const committed = f.data.get(MC_DEVICE_SESSION_KEY);
    held.resolve(json(f.next()));
    expect(await old).toMatchObject({ kind: "auth" });
    expect(f.data.get(MC_DEVICE_SESSION_KEY)).toBe(committed);
    await expect(newer.session()).resolves.toMatchObject({ owner: B });
  });
  it("a login that supersedes a held claim write stops the old POST and can replace its claim", async () => {
    const f = fixture(); f.seed(); const { entered, held } = holdFirstWrite(f);
    const old = f.manager.refresh().catch(error => error); await entered.promise;
    const ticket = f.manager.startLogin();
    const newer = f.manager.installVerified(f.freshB(), ticket);
    held.resolve();
    expect(await old).toMatchObject({ kind: "auth" }); await newer;
    expect(f.posts()).toHaveLength(0);
    expect(JSON.parse(f.data.get(MC_DEVICE_SESSION_KEY)!)).not.toHaveProperty("refreshClaim");
    await expect(f.manager.session()).resolves.toMatchObject({ owner: B });
  });
  it("uncertain verified-rotation write restores the consumed bytes before a new manager can read", async () => {
    const f = fixture(); f.seed();
    f.storage.setItem = vi.fn(async (key, value) => {
      f.data.set(key, value);
      if (!("refreshClaim" in JSON.parse(value))) throw new Error("fixture rotated write lost ACK");
    });
    await expect(f.manager.refresh()).rejects.toMatchObject({ kind: "storage" });
    expect(JSON.parse(f.data.get(MC_DEVICE_SESSION_KEY)!)).toEqual({ ...f.record(), refreshClaim: CLAIM });
    await expect(f.create().session()).rejects.toMatchObject({ kind: "auth" });
    await expect(f.create().refresh()).rejects.toMatchObject({ kind: "auth" });
    expect(f.posts()).toHaveLength(1);
  });
  it.each(["cancel", "logout"])("a held rotation replacement during %s cannot overwrite or delete a later B install", async mode => {
    const f = fixture(); f.seed();
    const entered = deferred<void>(), held = deferred<void>();
    let heldOnce = false;
    f.storage.setItem = vi.fn(async (key, value) => {
      if (!heldOnce && JSON.parse(value).refreshToken === f.next().refreshToken) {
        heldOnce = true; entered.resolve(); await held.promise;
      }
      f.data.set(key, value);
    });
    const ticket = f.manager.startLogin();
    const rotation = f.manager.refresh().catch(error => error); await entered.promise;
    let purge: Promise<string | null> | undefined;
    if (mode === "cancel") f.manager.cancelLogin(ticket); else purge = f.manager.logout();
    const b = f.manager.installVerified(f.freshB(), f.manager.startLogin());
    held.resolve(); expect(await rotation).toMatchObject({ kind: "auth" });
    if (purge) expect(await purge).toBe(A);
    await b;
    expect(JSON.parse(f.data.get(MC_DEVICE_SESSION_KEY)!)).toEqual(f.record(B, f.freshB()));
    await expect(f.create().session()).resolves.toMatchObject({ owner: B });
    expect(f.posts()).toHaveLength(1);
  });
});

describe("cancelled async installation rolls back before newer queued writes", () => {
  it.each(["cancel", "generation", "new-login"])("takes back its own held write without a previous record: %s", async mode => {
    const f = fixture(); const { entered, held } = holdFirstWrite(f);
    const ticket = f.manager.startLogin();
    const work = f.manager.installVerified(f.initial, ticket).catch(error => error);
    await entered.promise;
    if (mode === "cancel") f.manager.cancelLogin(ticket);
    else if (mode === "generation") f.invalidate();
    else f.manager.startLogin();
    held.resolve();
    expect(await work).toMatchObject({ kind: "auth" });
    expect(f.data.has(MC_DEVICE_SESSION_KEY)).toBe(false);
    await expect(f.manager.session()).rejects.toMatchObject({ kind: "auth" });
    await expect(f.create().session()).rejects.toMatchObject({ kind: "auth" });
  });
  it.each(["full", "legacy", "claimed"])("restores the exact previous %s record, never reviving a claimed family", async kind => {
    const f = fixture(); f.seed();
    if (kind === "legacy") {
      const { accessToken, accessExpiresAt, deviceId } = f.initial;
      f.data.set(MC_DEVICE_SESSION_KEY, JSON.stringify({ origin: MC_ORIGIN, ownerId: A, accessToken, accessExpiresAt, deviceId }));
    } else if (kind === "claimed") f.data.set(MC_DEVICE_SESSION_KEY, JSON.stringify({ ...f.record(), refreshClaim: CLAIM }));
    const previous = f.data.get(MC_DEVICE_SESSION_KEY);
    const { entered, held } = holdFirstWrite(f);
    const ticket = f.manager.startLogin(); const work = f.manager.installVerified(f.freshB(), ticket).catch(error => error);
    await entered.promise; f.manager.cancelLogin(ticket); held.resolve();
    expect(await work).toMatchObject({ kind: "auth" }); expect(f.data.get(MC_DEVICE_SESSION_KEY)).toBe(previous);
    if (kind === "claimed") await expect(f.manager.session()).rejects.toMatchObject({ kind: "auth" });
    else await expect(f.manager.session()).resolves.toMatchObject({ owner: A });
  });
  it("keeps rollback in the shared queue until complete, before B can commit", async () => {
    const f = fixture();
    const { entered, held } = holdFirstWrite(f);
    const rollbackEntered = deferred<void>(), rollbackHeld = deferred<void>();
    f.storage.removeItem = vi.fn(async key => { rollbackEntered.resolve(); await rollbackHeld.promise; f.data.delete(key); });
    const aTicket = f.manager.startLogin(); const a = f.manager.installVerified(f.initial, aTicket).catch(error => error);
    await entered.promise; f.manager.cancelLogin(aTicket);
    const b = f.manager.installVerified(f.freshB(), f.manager.startLogin());
    held.resolve(); await rollbackEntered.promise;
    expect(f.storage.setItem).toHaveBeenCalledTimes(1);
    rollbackHeld.resolve(); expect(await a).toMatchObject({ kind: "auth" }); await b;
    expect(JSON.parse(f.data.get(MC_DEVICE_SESSION_KEY)!)).toEqual(f.record(B, f.freshB()));
    await expect(f.manager.session()).resolves.toMatchObject({ owner: B });
    expect(f.storage.removeItem).toHaveBeenCalledTimes(1);
  });
  it.each(["cancel", "expire"])("no installation write follows a held previous-record read after %s", async mode => {
    const f = fixture(); f.seed();
    const entered = deferred<void>(), held = deferred<string | null>();
    f.storage.getItem = vi.fn(async () => { entered.resolve(); return held.promise; });
    const ticket = f.manager.startLogin();
    const work = f.manager.installVerified(f.initial, ticket).catch(error => error); await entered.promise;
    if (mode === "cancel") f.manager.cancelLogin(ticket); else f.setNow(NOW + ACCESS + 1);
    held.resolve(JSON.stringify(f.record()));
    expect(await work).toMatchObject({ kind: "auth" }); expect(f.storage.setItem).not.toHaveBeenCalled();
    expect(f.data.get(MC_DEVICE_SESSION_KEY)).toBe(JSON.stringify(f.record()));
  });
  it.each(["read", "remove", "restore"])("rollback uncertainty fails closed without invalidating a newer login ticket: %s", async failure => {
    const f = fixture(); if (failure === "restore") f.seed();
    const { entered, held } = holdFirstWrite(f);
    const ticket = f.manager.startLogin(); const old = f.manager.installVerified(f.freshB(), ticket).catch(error => error);
    await entered.promise; f.manager.cancelLogin(ticket);
    if (failure === "read") f.storage.getItem = vi.fn(async () => { throw new Error("fixture rollback read denial"); });
    else if (failure === "remove") f.storage.removeItem = vi.fn(async () => { throw new Error("fixture rollback purge denial"); });
    else {
      const original = f.storage.setItem;
      f.storage.setItem = vi.fn(async (key, value) => { if (value === JSON.stringify(f.record())) throw new Error("fixture rollback restore denial"); await original(key, value); });
    }
    const newerTicket = f.manager.startLogin();
    held.resolve(); expect(await old).toMatchObject({ kind: "storage" });
    await expect(f.manager.session()).rejects.toMatchObject({ kind: "auth" });
    f.storage.getItem = vi.fn(async key => f.data.get(key) ?? null);
    f.storage.setItem = vi.fn(async (key, value) => { f.data.set(key, value); });
    await f.manager.installVerified(f.initial, newerTicket);
    await expect(f.manager.session()).resolves.toMatchObject({ owner: A });
  });
  it.each(["cancel", "dispose"])("the real return controller %s during setItem cannot silently install", async mode => {
    const f = fixture(); const { entered, held } = holdFirstWrite(f);
    const popup = { closed: false, location: { href: "about:blank" }, close: vi.fn() };
    const requestId = "fixture_request_0123456789", states: ReturnState[] = [];
    let state = "";
    const externalFetch = vi.fn<typeof fetch>(async (url, init) => {
      if (String(url).endsWith("/begin")) { state = JSON.parse(init!.body as string).state; return json({ requestId, authorizeUrl: `${MC_ORIGIN}/api/device/return/authorize?requestId=${requestId}`, expiresAt: NOW + 300_000 }); }
      if (String(url).endsWith("/exchange")) return json(f.initial);
      throw new Error("UNEXPECTED_FIXTURE_ENDPOINT");
    });
    const controller = new McReturnController({ sessions: f.manager, fetch: externalFetch as typeof fetch, now: () => NOW, browser: { origin: CC_RETURN_ORIGIN, crypto: webcrypto as unknown as Crypto, open: () => popup, listen: () => () => {} }, onState: value => states.push(value) });
    try {
      await controller.start();
      const work = controller.receive({ origin: MC_ORIGIN, source: popup, data: { type: "higgins.mc.return.complete", requestId, state, code: "fixture_code_0123456789", expiresAt: NOW + 60_000 } });
      await entered.promise;
      if (mode === "cancel") controller.cancel(); else controller.dispose();
      held.resolve(); await work;
      expect(f.data.has(MC_DEVICE_SESSION_KEY)).toBe(false);
      await expect(f.manager.session()).rejects.toMatchObject({ kind: "auth" });
      expect(states).not.toContain("connected");
      expect(externalFetch).toHaveBeenCalledTimes(2);
    } finally { controller.dispose(); }
  });
});

describe("local non-authenticating session epoch on the real manager", () => {
  it("exposes stable unbound snapshots/subscriptions; reads, refresh and cancelled login do not bump", async () => {
    const f = fixture(); f.seed();
    const getSnapshot = f.manager.getSessionEpoch, subscribe = f.manager.subscribeSessionChanges;
    const listener = vi.fn(); const off = subscribe(listener);
    expect(getSnapshot()).toBe(0);
    await f.manager.session(); await f.manager.deviceId(); await f.manager.refresh();
    const ticket = f.manager.startLogin(); f.manager.cancelLogin(ticket);
    expect(getSnapshot()).toBe(0); expect(listener).not.toHaveBeenCalled();
    await f.manager.installVerified(f.initial, f.manager.startLogin());
    expect(getSnapshot()).toBe(1); expect(listener).toHaveBeenCalledTimes(1);
    off(); await f.manager.logout(); expect(getSnapshot()).toBe(2); expect(listener).toHaveBeenCalledTimes(1);
  });
  it("publishes exactly once after each committed installation, including same-owner explicit reinstall", async () => {
    const f = fixture(); const epochs: number[] = [], records: string[] = [];
    const off = f.manager.subscribeSessionChanges(() => { epochs.push(f.manager.getSessionEpoch()); records.push(JSON.parse(f.data.get(MC_DEVICE_SESSION_KEY)!).ownerId); });
    await f.manager.installVerified(f.initial, f.manager.startLogin());
    await f.manager.installVerified(f.freshB(), f.manager.startLogin());
    await f.manager.installVerified(f.freshB(), f.manager.startLogin());
    expect(epochs).toEqual([1, 2, 3]); expect(records).toEqual([A, B, B]); off();
  });
  it("logout bumps synchronously even while purge is held and even if purge fails", async () => {
    const f = fixture(); f.seed(); const held = deferred<string | null>();
    f.storage.getItem = vi.fn(() => held.promise);
    f.storage.removeItem = vi.fn(async () => { throw new Error("fixture purge denial"); });
    const epochs: number[] = []; f.manager.subscribeSessionChanges(() => epochs.push(f.manager.getSessionEpoch()));
    const work = f.manager.logout().catch(error => error);
    expect(f.manager.getSessionEpoch()).toBe(1); expect(epochs).toEqual([1]);
    held.resolve(JSON.stringify(f.record())); expect(await work).toMatchObject({ kind: "storage" });
    expect(epochs).toEqual([1]);
  });
  it("held/cancelled install emits no epoch or auth-generation change", async () => {
    const f = fixture(); const { entered, held } = holdFirstWrite(f);
    const listener = vi.fn(); f.manager.subscribeSessionChanges(listener);
    const ticket = f.manager.startLogin(); const work = f.manager.installVerified(f.initial, ticket).catch(error => error);
    await entered.promise; expect(f.manager.getSessionEpoch()).toBe(0);
    f.manager.cancelLogin(ticket); held.resolve(); expect(await work).toMatchObject({ kind: "auth" });
    expect(listener).not.toHaveBeenCalled(); expect(f.manager.getSessionEpoch()).toBe(0);
    const newTicket = f.manager.startLogin(); expect(newTicket.generation).toBe(ticket.generation);
    await f.manager.installVerified(f.initial, newTicket); expect(f.manager.getSessionEpoch()).toBe(1);
  });
  it("failed verification/write emits nothing and a throwing subscriber cannot turn commit into failure", async () => {
    const f = fixture(); const observer = vi.fn();
    f.manager.subscribeSessionChanges(() => { throw new Error("fixture subscriber failure"); });
    f.manager.subscribeSessionChanges(observer);
    f.fetcher.mockResolvedValueOnce(json({ paired: false }));
    await expect(f.manager.installVerified(f.initial, f.manager.startLogin())).rejects.toBeDefined();
    expect(f.manager.getSessionEpoch()).toBe(0);
    await f.manager.installVerified(f.initial, f.manager.startLogin());
    expect(observer).toHaveBeenCalledTimes(1); expect(f.manager.getSessionEpoch()).toBe(1);
    const g = fixture(); const failedListener = vi.fn(); g.manager.subscribeSessionChanges(failedListener);
    g.storage.setItem = vi.fn(async () => { throw new Error("fixture storage failure"); });
    await expect(g.manager.installVerified(g.initial, g.manager.startLogin())).rejects.toMatchObject({ kind: "storage" });
    expect(g.manager.getSessionEpoch()).toBe(0); expect(failedListener).not.toHaveBeenCalled();
  });
});
