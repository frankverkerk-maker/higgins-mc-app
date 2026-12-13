import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
const native = vi.hoisted(() => ({
  platform: { OS: "ios", select: (options: Record<string, unknown>) => options.ios ?? options.native ?? options.default },
  secureRead: vi.fn<(key: string) => Promise<string | null>>(), secureWrite: vi.fn(), secureDelete: vi.fn(), asyncRead: vi.fn(), asyncWrite: vi.fn(),
}));
vi.hoisted(() => { Object.assign(globalThis, { __DEV__: false, expo: { modules: { ExpoLinking: {}, ExponentConstants: {} } } }); });
vi.mock("react-native", () => ({ Platform: native.platform, NativeModules: {}, Linking: {}, TurboModuleRegistry: { get: () => null } }));
vi.mock("expo-secure-store", () => ({ getItemAsync: native.secureRead, setItemAsync: native.secureWrite, deleteItemAsync: native.secureDelete }));
vi.mock("@react-native-async-storage/async-storage", () => ({ default: { getItem: native.asyncRead, setItem: native.asyncWrite } }));
// Real Auth generation, runtime, singleton manager and record parser. Only external
// native platform/storage are mocked. No MC token is fabricated in production code.
import * as Auth from "../lib/_core/auth";
import { SESSION_TOKEN_KEY, USER_INFO_KEY } from "../constants/oauth";
import { commandSession, commandTransport } from "../lib/command-task-runtime";
import { CommandError, MC_ORIGIN } from "../lib/command-task-client";
import { MC_DEVICE_SESSION_KEY } from "../lib/mc-device-session";
const user = { id: 7, openId: "fixture-cc-account", name: "Fixture", email: null, loginMethod: "fixture", lastSignedIn: "2026-12-01T00:00:00.000Z" };
const device = { origin: MC_ORIGIN, ownerId: "fixture-mc-owner", deviceId: "fixture-device", accessToken: "opaque-noncredential-device-fixture", accessExpiresAt: Date.now() + 300000 };
const expected = { owner: device.ownerId, headers: { "x-higgins-device-session": device.accessToken } };
const storage = new Map<string, string>();
function deferred<T>() { let resolve!: (value: T) => void; const promise = new Promise<T>(done => { resolve = done; }); return { promise, resolve }; }
function webStorage() {
  native.platform.OS = "web";
  const localRead = vi.fn((key: string) => storage.get(key) ?? null), sessionRead = vi.fn((key: string) => storage.get(key) ?? null);
  vi.stubGlobal("window", { localStorage: { getItem: localRead }, sessionStorage: { getItem: sessionRead } });
  return { localRead, sessionRead };
}
async function expectAuth(work: Promise<unknown>) { await expect(work).rejects.toBeInstanceOf(CommandError); await expect(work).rejects.toMatchObject({ kind: "auth" }); }
beforeEach(() => {
  vi.resetAllMocks(); vi.unstubAllGlobals(); Auth.invalidateAuthState(); native.platform.OS = "ios";
  storage.clear(); storage.set(USER_INFO_KEY, JSON.stringify(user)); storage.set(MC_DEVICE_SESSION_KEY, JSON.stringify(device)); storage.set(SESSION_TOKEN_KEY, "synthetic-cc-session-not-device-proof");
  native.secureRead.mockImplementation(async key => storage.get(key) ?? null);
});
afterEach(() => { expect(native.secureWrite).not.toHaveBeenCalled(); expect(native.secureDelete).not.toHaveBeenCalled(); expect(native.asyncRead).not.toHaveBeenCalled(); expect(native.asyncWrite).not.toHaveBeenCalled(); vi.unstubAllGlobals(); });
describe("real commandSession with central MC device-session lifecycle", () => {
  it("reads only the exact native device key; separate CC account is not compared with MC owner", async () => {
    expect(MC_DEVICE_SESSION_KEY).toBe("higgins_mc_device_session_v1"); expect(commandTransport.session).toBe(commandSession);
    await expect(commandSession()).resolves.toEqual(expected); expect(native.secureRead.mock.calls).toEqual([[MC_DEVICE_SESSION_KEY]]);
  });
  it("reads web sessionStorage without CC display cache or native/Bearer reads", async () => {
    const web = webStorage(); await expect(commandSession()).resolves.toEqual(expected); expect(web.localRead).not.toHaveBeenCalled(); expect(web.sessionRead.mock.calls).toEqual([[MC_DEVICE_SESSION_KEY]]); expect(native.secureRead).not.toHaveBeenCalled();
  });
  it("does not infer an MC owner from an absent display account", async () => { storage.delete(USER_INFO_KEY); await expect(commandSession()).resolves.toEqual(expected); });
  it("does not promote a changed admin/display account or overwrite the MC owner", async () => { storage.set(USER_INFO_KEY, JSON.stringify({ ...user, openId: "another-cc-account", role: "admin" })); await expect(commandSession()).resolves.toEqual(expected); });
  it.each([
    ["missing", null], ["corrupt", "not-json"], ["expired", JSON.stringify({ ...device, accessExpiresAt: 1 })],
    ["wrong origin", JSON.stringify({ ...device, origin: "https://fixture.invalid" })], ["display metadata only", JSON.stringify(user)],
    ["epoch seconds", JSON.stringify({ ...device, accessExpiresAt: Math.floor(Date.now() / 1000) + 600 })],
    ["unbounded future", JSON.stringify({ ...device, accessExpiresAt: Date.parse("2100-01-01T00:00:00Z") })],
  ] as const)("rejects %s device storage despite CC account/Bearer", async (_label, raw) => {
    if (raw === null) storage.delete(MC_DEVICE_SESSION_KEY); else storage.set(MC_DEVICE_SESSION_KEY, raw); await expectAuth(commandSession()); expect(native.secureRead).not.toHaveBeenCalledWith(SESSION_TOKEN_KEY);
  });
  it("fails closed on web without a window and does not fall back to native", async () => { native.platform.OS = "web"; await expect(commandSession()).rejects.toBeInstanceOf(CommandError); expect(native.secureRead).not.toHaveBeenCalled(); });
});
describe("real commandSession generation guards across the actual manager", () => {
  it("rejects invalidation before the queued native session read begins", async () => {
    const work = commandSession(), checked = expectAuth(work); Auth.invalidateAuthState(); await checked; expect(native.secureRead).not.toHaveBeenCalled();
  });
  it("rejects invalidation while the native SecureStore read is held", async () => {
    const held = deferred<string | null>(), entered = deferred<void>(); const old = storage.get(MC_DEVICE_SESSION_KEY)!;
    native.secureRead.mockImplementation(key => { if (key === MC_DEVICE_SESSION_KEY) { entered.resolve(); return held.promise; } return Promise.resolve(storage.get(key) ?? null); });
    const work = commandSession(), checked = expectAuth(work); await entered.promise; Auth.invalidateAuthState(); storage.clear(); held.resolve(old); await checked; expect(native.secureRead.mock.calls).toEqual([[MC_DEVICE_SESSION_KEY]]);
  });
  it("rejects web invalidation in the initial queue microtask gap", async () => { const web = webStorage(); const work = commandSession(), checked = expectAuth(work); Auth.invalidateAuthState(); await checked; expect(web.sessionRead).not.toHaveBeenCalled(); });
  it("rejects invalidation inside web storage read before returning stale access", async () => { const web = webStorage(); web.sessionRead.mockImplementation(() => { Auth.invalidateAuthState(); return JSON.stringify(device); }); await expectAuth(commandSession()); expect(web.sessionRead).toHaveBeenCalledOnce(); });
  it("captures a new generation for fresh reads without elevating CC identity", async () => { Auth.invalidateAuthState(); await expect(commandSession()).resolves.toEqual(expected); Auth.invalidateAuthState(); await expect(commandSession()).resolves.toEqual(expected); });
});
