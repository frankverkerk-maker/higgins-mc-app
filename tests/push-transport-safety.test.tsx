import React, { act } from "react";
import { DOMImplementation } from "@xmldom/xmldom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import superjson from "superjson";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const b = vi.hoisted(() => ({
  os: "ios", device: true, endpoint: "https://push-fixture.invalid", store: new Map<string, string>(), secure: new Map<string, string>(),
  getItem: vi.fn(), setItem: vi.fn(), permissions: vi.fn(), request: vi.fn(), token: vi.fn(), push: vi.fn(), remove: vi.fn(),
  appState: undefined as undefined | ((status: string) => void), response: undefined as undefined | ((response: any) => void), last: null as any,
}));
vi.mock("react-native", () => ({ Platform: { get OS() { return b.os; } }, AppState: { addEventListener: (_: string, fn: any) => { b.appState = fn; return { remove: b.remove }; } } }));
vi.mock("expo-device", () => ({ get isDevice() { return b.device; } }));
vi.mock("expo-constants", () => ({ default: { expoConfig: { extra: { eas: { projectId: "fixture-project" } } } } }));
vi.mock("expo-notifications", () => ({ setNotificationHandler: vi.fn(), getPermissionsAsync: b.permissions, requestPermissionsAsync: b.request,
  getExpoPushTokenAsync: b.token, setNotificationChannelAsync: vi.fn().mockResolvedValue(undefined), AndroidImportance: { MAX: 5, HIGH: 4 },
  addNotificationReceivedListener: () => ({ remove: b.remove }), addNotificationResponseReceivedListener: (fn: any) => { b.response = fn; return { remove: b.remove }; },
  getLastNotificationResponse: () => b.last }));
vi.mock("expo-router", () => ({ useRouter: () => ({ push: b.push }) }));
vi.mock("@react-native-async-storage/async-storage", () => ({ default: { getItem: b.getItem, setItem: b.setItem } }));
vi.mock("expo-secure-store", () => ({ getItemAsync: async (key: string) => b.secure.get(key) ?? null, setItemAsync: async (key: string, value: string) => { b.secure.set(key, value); }, deleteItemAsync: async (key: string) => { b.secure.delete(key); } }));
vi.mock("../constants/oauth", () => ({ getApiBaseUrl: () => b.endpoint, SESSION_TOKEN_KEY: "fixture-account", USER_INFO_KEY: "fixture-display" }));
import { usePushNotifications } from "../hooks/use-push-notifications";
import { trpc, createTRPCClient } from "../lib/trpc";
import { LanguageProvider, useLanguage } from "../lib/language-provider";
import { mcDeviceSessions } from "../lib/mc-device-session-runtime";
import { MC_DEVICE_SESSION_KEY } from "../lib/mc-device-session";
import { MC_ORIGIN } from "../lib/command-task-client";
import * as Auth from "../lib/_core/auth";

let root: any, client: QueryClient, result: ReturnType<typeof usePushNotifications>, language: ReturnType<typeof useLanguage>;
let wire: ReturnType<typeof vi.fn<typeof fetch>>;
const fixtureToken = "ExponentPushToken[synthetic-token]";
function session(owner = "verified-owner-a") {
  b.secure.set(MC_DEVICE_SESSION_KEY, JSON.stringify({ origin: MC_ORIGIN, ownerId: owner, deviceId: "fixture-device", accessToken: "opaque-device-proof", accessExpiresAt: Date.now() + 500_000 }));
}
function Probe() { result = usePushNotifications(); language = useLanguage(); return <span>{result.permissionStatus}</span>; }
async function flush() { for (let turn = 0; turn < 3; turn++) await act(async () => { for (let i = 0; i < 80; i++) await Promise.resolve(); await vi.advanceTimersByTimeAsync(1); }); }
async function mount() { await act(async () => { root.render(<QueryClientProvider client={client}><trpc.Provider client={createTRPCClient()} queryClient={client}><LanguageProvider><Probe /></LanguageProvider></trpc.Provider></QueryClientProvider>); }); await flush(); }
async function unmount() { await act(async () => root.unmount()); root = undefined; }
async function newRoot() {
  const doc: any = new DOMImplementation().createDocument("http://www.w3.org/1999/xhtml", "html", null);
  const host = doc.createElement("div"); doc.documentElement.appendChild(host); const noop = () => {};
  doc.addEventListener = doc.removeEventListener = noop; const prototype = Object.getPrototypeOf(host); prototype.addEventListener = prototype.removeEventListener = noop; prototype.style = {};
  const win = { document: doc, HTMLIFrameElement: class {}, HTMLElement: class {}, addEventListener: noop, removeEventListener: noop }; doc.defaultView = win;
  vi.stubGlobal("window", win); vi.stubGlobal("document", doc); vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const module = "react-dom/client"; root = (await import(module)).createRoot(host);
}
beforeEach(async () => {
  vi.useFakeTimers(); b.os = "ios"; b.device = true; b.endpoint = "https://push-fixture.invalid"; b.store.clear(); b.secure.clear(); b.last = null; b.appState = undefined; b.response = undefined;
  b.getItem.mockReset().mockImplementation(async key => b.store.get(key) ?? null);
  b.setItem.mockReset().mockImplementation(async (key, value) => { b.store.set(key, value); });
  b.permissions.mockReset().mockResolvedValue({ status: "granted" }); b.request.mockReset().mockResolvedValue({ status: "granted" });
  b.token.mockReset().mockResolvedValue({ data: fixtureToken }); b.push.mockReset(); b.remove.mockReset();
  // Real verified installation unblocks the manager after previous logout cases.
  const scopes = ["cc:command:delegate"];
  vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ paired: true, ownerId: "verified-owner-a", deviceId: "fixture-device", scopes, authenticatedAt: Date.now() }))));
  await mcDeviceSessions.installVerified({ accessToken: "opaque-device-proof", refreshToken: "opaque-refresh-proof", accessExpiresAt: Date.now() + 500_000,
    refreshExpiresAt: Date.now() + 28_000_000, deviceId: "fixture-device", scopes }, mcDeviceSessions.startLogin());
  wire = vi.fn<typeof fetch>().mockResolvedValue(new Response(JSON.stringify([{ result: { data: superjson.serialize({ success: true }) } }]), { status: 200 }));
  await import("../lib/command-task-runtime");
  vi.stubGlobal("fetch", wire); client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } }); await newRoot();
});
afterEach(async () => { if (root) await unmount(); client.clear(); vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe("native push: real hook + real personal tRPC + real session manager, offline boundaries only", () => {
  it("writes a durable context claim before the personal POST and reports actual permission", async () => {
    wire.mockImplementation(async (_url, init) => {
      expect([...b.store.values()].some(value => value.includes('"state":"pending"') && value.includes('verified-owner-a'))).toBe(true);
      expect(new Headers(init?.headers).get("x-higgins-device-session")).toBe("opaque-device-proof");
      return new Response(JSON.stringify([{ result: { data: superjson.serialize({ success: true }) } }]), { status: 200 });
    });
    await mount(); expect(result.permissionStatus).toBe("granted"); expect(wire).toHaveBeenCalledTimes(1);
    expect(String(wire.mock.calls[0][0])).toContain("higgins.registerPushToken");
    expect(wire.mock.calls[0][1]?.method).toBe("POST"); expect(result.pushToken).toBe(fixtureToken);
  });
  it("does not replay an uncertain POST on resume or remount/reload", async () => {
    wire.mockRejectedValue(new TypeError("fixture private payload")); await mount();
    await act(async () => { b.appState?.("active"); await vi.advanceTimersByTimeAsync(10_000); }); await flush();
    await unmount(); await newRoot(); await mount(); expect(wire).toHaveBeenCalledTimes(1);
  });
  it("preserves no-replay after a negative or malformed registration acknowledgement", async () => {
    wire.mockResolvedValue(new Response(JSON.stringify([{ result: { data: superjson.serialize({ success: false }) } }]), { status: 200 }));
    await mount(); expect(wire).toHaveBeenCalledTimes(1);
    expect([...b.store.values()].some(value => value.includes('"state":"pending"'))).toBe(true);
    await unmount(); await newRoot(); await mount(); expect(wire).toHaveBeenCalledTimes(1);
  });
  it("registers a newly issued native token but never replays its prior token", async () => {
    await mount(); b.token.mockResolvedValue({ data: "ExponentPushToken[new-synthetic-token]" });
    await act(async () => b.appState?.("active")); await flush(); expect(wire).toHaveBeenCalledTimes(2);
    b.token.mockResolvedValue({ data: fixtureToken }); await act(async () => b.appState?.("active")); await flush(); expect(wire).toHaveBeenCalledTimes(2);
  });
  it("aborts a hung transport at the deadline without any resume replay", async () => {
    wire.mockReturnValue(new Promise(() => {})); await mount(); const signal = wire.mock.calls[0][1]?.signal;
    await act(async () => vi.advanceTimersByTimeAsync(16_000)); expect(signal?.aborted).toBe(true);
    await act(async () => b.appState?.("active")); await flush(); expect(wire).toHaveBeenCalledTimes(1);
  });
  it("aborts on unmount and ignores a late success even if the external fetch ignores abort", async () => {
    let resolve!: (response: Response) => void; wire.mockReturnValue(new Promise(yes => { resolve = yes; })); await mount();
    const signal = wire.mock.calls[0][1]?.signal; await unmount(); expect(signal?.aborted).toBe(true);
    resolve(new Response(JSON.stringify([{ result: { data: superjson.serialize({ success: true }) } }]), { status: 200 })); await flush();
    expect([...b.store.values()].some(value => value.includes('"state":"acknowledged"'))).toBe(false);
    await newRoot(); await mount(); expect(wire).toHaveBeenCalledTimes(1);
  });
  it("does not reuse stale permission after permission is revoked on resume", async () => {
    await mount(); b.permissions.mockResolvedValue({ status: "denied" }); b.request.mockResolvedValue({ status: "denied" });
    await act(async () => b.appState?.("active")); await flush(); expect(result.permissionStatus).toBe("denied"); expect(result.pushToken).toBeNull(); expect(wire).toHaveBeenCalledTimes(1);
  });
  it("fails closed before any POST when durable persistence rejects", async () => {
    b.setItem.mockRejectedValue(new Error("fixture storage")); await mount(); expect(wire).not.toHaveBeenCalled();
  });
  it("fails closed on claim-read failure and retains the pending claim on acknowledgement-write failure", async () => {
    b.getItem.mockImplementation(async key => { if (String(key).startsWith("higgins_push_registration_v2:")) throw new Error("fixture storage read"); return b.store.get(key) ?? null; });
    await mount(); expect(wire).not.toHaveBeenCalled(); await unmount();
    b.getItem.mockImplementation(async key => b.store.get(key) ?? null);
    b.setItem.mockImplementation(async (key, value) => { if (String(value).includes('"state":"acknowledged"')) throw new Error("fixture storage write"); b.store.set(key, value); });
    await newRoot(); await mount(); expect(wire).toHaveBeenCalledTimes(1);
    await unmount(); await newRoot(); await mount(); expect(wire).toHaveBeenCalledTimes(1);
  });
  it("deduplicates concurrent resumes while one real transport is pending", async () => {
    let resolve!: (response: Response) => void; wire.mockReturnValue(new Promise(yes => { resolve = yes; })); await mount();
    await act(async () => { b.appState?.("active"); b.appState?.("active"); b.appState?.("active"); }); await flush(); expect(wire).toHaveBeenCalledTimes(1);
    resolve(new Response(JSON.stringify([{ result: { data: superjson.serialize({ success: true }) } }]), { status: 200 })); await flush();
    expect([...b.store.values()].some(value => value.includes('"state":"acknowledged"'))).toBe(true);
  });
  it("fences a late token result when language changes before registration", async () => {
    let resolve!: (value: any) => void; b.token.mockReturnValueOnce(new Promise(yes => { resolve = yes; })); await mount();
    await act(async () => language.setLanguage("de")); await flush(); expect(wire).toHaveBeenCalledTimes(1);
    resolve({ data: fixtureToken }); await flush(); expect(wire).toHaveBeenCalledTimes(1);
    expect(String(wire.mock.calls[0][1]?.body)).toContain('"language":"de"');
  });
  it("does not fabricate owner proof from the CC account or display cache", async () => {
    b.secure.delete(MC_DEVICE_SESSION_KEY); b.secure.set("fixture-account", "account-only"); b.secure.set("fixture-display", JSON.stringify({ id: 123, name: "Local Name" }));
    await mount(); expect(wire).not.toHaveBeenCalled(); expect(result.pushToken).toBeNull();
  });
  it("binds acknowledgement to language, owner and endpoint, without repeating the same context", async () => {
    await mount(); await act(async () => language.setLanguage("de")); await flush(); expect(wire).toHaveBeenCalledTimes(2);
    await act(async () => language.setLanguage("nl")); await flush(); expect(wire).toHaveBeenCalledTimes(2);
    await unmount(); session("verified-owner-b"); mcDeviceSessions.startLogin(); await newRoot(); await mount(); expect(wire).toHaveBeenCalledTimes(3);
    await unmount(); b.endpoint = "https://second-push-fixture.invalid"; await newRoot(); await mount(); expect(wire).toHaveBeenCalledTimes(4);
  });
  it("fences a late native token result on accountgeneration change", async () => {
    let resolve!: (value: any) => void; b.token.mockReturnValue(new Promise(yes => { resolve = yes; })); await mount();
    await act(async () => { Auth.invalidateAuthState(); }); resolve({ data: fixtureToken }); await flush();
    expect(wire).not.toHaveBeenCalled(); expect(result.pushToken).toBeNull();
  });
  it("fences a late token result after real manager logout", async () => {
    let resolve!: (value: any) => void; b.token.mockReturnValue(new Promise(yes => { resolve = yes; })); await mount();
    await act(async () => { await mcDeviceSessions.logout(); }); resolve({ data: fixtureToken }); await flush(); expect(wire).not.toHaveBeenCalled(); expect(result.pushToken).toBeNull();
  });
  it("cancels cold-start navigation and listeners on unmount", async () => {
    b.last = { notification: { request: { content: { data: { type: "chat" } } } } }; await mount(); await unmount();
    await vi.advanceTimersByTimeAsync(1000); expect(b.push).not.toHaveBeenCalled(); expect(b.remove).toHaveBeenCalledTimes(3);
  });
  it("reports denied permission and never makes a token or registration request", async () => {
    b.permissions.mockResolvedValue({ status: "denied" }); b.request.mockResolvedValue({ status: "denied" }); await mount();
    expect(result.permissionStatus).toBe("denied"); expect(b.token).not.toHaveBeenCalled(); expect(wire).not.toHaveBeenCalled();
  });
  it.each(["web", "simulator"])("does not register on %s", async mode => {
    if (mode === "web") b.os = "web"; else b.device = false;
    await mount(); expect(b.token).not.toHaveBeenCalled(); expect(wire).not.toHaveBeenCalled();
  });
  it("does not log token prefixes, content or raw transport errors", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => {}), warn = vi.spyOn(console, "warn").mockImplementation(() => {}), error = vi.spyOn(console, "error").mockImplementation(() => {});
    wire.mockRejectedValue(new Error("fixture-private-error")); await mount();
    expect(JSON.stringify([...log.mock.calls, ...warn.mock.calls, ...error.mock.calls])).not.toMatch(/synthetic-token|fixture-private-error|ExponentPushToken/);
  });
});
