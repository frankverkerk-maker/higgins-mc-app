import React from "react";
import { createRoot } from "react-dom/client";
import { McDeviceSettings } from "../../components/mc-device-settings";
import * as Auth from "../../lib/_core/auth";
import { USER_INFO_KEY } from "../../constants/oauth";
import { MC_ORIGIN } from "../../lib/command-task-client";
import { CC_RETURN_CLIENT, CC_RETURN_ORIGIN, CC_RETURN_REDIRECT } from "../../lib/mc-return-client";
import { MC_DEVICE_SESSION_HEADER, MC_DEVICE_SESSION_KEY } from "../../lib/mc-device-session";
import { mcDeviceSessions } from "../../lib/mc-device-session-runtime";
import { fixture as external } from "./auth-ui-browser-adapters";

// No product, Auth, controller, session manager, queue or browser storage stub.
// These responses are synthetic MC boundary data, NOT personally issued sessions.
const g = globalThis as any;
const scopes = ["cc:command:delegate", "cc:contact:create", "cc:approval:read", "cc:agent:command", "cc:document:upload"];
const requestId = "browser_request_0123456789abcdef";
const code = "synthetic_return_code_0123456789abcdef";
const ownerId = "synthetic-mc-owner-only";
const deviceId = "synthetic-mc-device-only";
const counts = { begin: 0, exchange: 0, status: 0, session_writes: 0 };
let begin: Record<string, string> | undefined;
let bundle: Record<string, unknown> | undefined;
let status: Record<string, unknown> | undefined;
let verifier: string | undefined;
let releaseStatus: (() => void) | undefined;
let transactionExpiry = 0;
const intervals = new Set<number>();
const statusTimers = new Set<number>();
const messageListeners = new Set<EventListenerOrEventListenerObject>();
const failures: string[] = [];
const f: any = {
  counts, popup: null, opens: 0, blockedPopup: false, holdStatus: false,
  pendingStatus: false, completedStatus: false, exchangeFail: false,
  pkceVerified: false, exactHeaders: false, unexpectedFetches: 0,
  reservedBeforeBegin: false, popupArgumentsValid: false,
};
function requireFixture(ok: unknown, label: string): asserts ok {
  if (!ok) { failures.push(label); throw new Error(`RETURN_FIXTURE_${label}`); }
}
const originalOpen = window.open.bind(window);
window.open = ((url?: string | URL, target?: string, features?: string) => {
  ++f.opens;
  f.reservedBeforeBegin = counts.begin === 0;
  f.popupArgumentsValid = url === "about:blank" && target === "_blank" && features === "popup,width=460,height=760";
  if (f.blockedPopup) return null;
  // Exact WindowProxy from the real browser operation, not a lookalike object.
  f.popup = originalOpen(url, target, features);
  return f.popup;
}) as typeof window.open;
const originalAdd = window.addEventListener.bind(window);
const originalRemove = window.removeEventListener.bind(window);
window.addEventListener = ((type: string, listener: EventListenerOrEventListenerObject, options?: any) => {
  if (type === "message") messageListeners.add(listener);
  originalAdd(type, listener, options);
}) as typeof window.addEventListener;
window.removeEventListener = ((type: string, listener: EventListenerOrEventListenerObject, options?: any) => {
  if (type === "message") messageListeners.delete(listener);
  originalRemove(type, listener, options);
}) as typeof window.removeEventListener;
const originalInterval = window.setInterval.bind(window);
const originalClearInterval = window.clearInterval.bind(window);
window.setInterval = ((handler: TimerHandler, timeout?: number, ...args: any[]) => {
  const id = originalInterval(handler, timeout, ...args);
  if (timeout === 500) intervals.add(id);
  return id;
}) as typeof window.setInterval;
window.clearInterval = ((id?: number) => { if (id !== undefined) intervals.delete(id); originalClearInterval(id); }) as typeof window.clearInterval;
const originalTimeout = window.setTimeout.bind(window);
const originalClearTimeout = window.clearTimeout.bind(window);
window.setTimeout = ((handler: TimerHandler, timeout?: number, ...args: any[]) => {
  const id = originalTimeout(handler, timeout, ...args);
  if (timeout === 15000) statusTimers.add(id);
  return id;
}) as typeof window.setTimeout;
window.clearTimeout = ((id?: number) => { if (id !== undefined) statusTimers.delete(id); originalClearTimeout(id); }) as typeof window.clearTimeout;
const storageSet = Storage.prototype.setItem;
Storage.prototype.setItem = function (key: string, value: string) {
  if (this === window.sessionStorage && key === MC_DEVICE_SESSION_KEY) ++counts.session_writes;
  return storageSet.call(this, key, value);
};
function response(url: string, value: unknown): Response {
  const result = new Response(JSON.stringify(value), { headers: { "Content-Type": "application/json" } });
  Object.defineProperty(result, "url", { value: url });
  return result;
}
g.fetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
  const url = typeof input === "string" ? new URL(input, window.location.href) : input instanceof URL ? input : new URL(input.url);
  const allowed = url.origin === MC_ORIGIN && !url.search && !url.hash && !url.username && !url.password &&
    ["/api/device/return/begin", "/api/device/return/exchange", "/api/device/status"].includes(url.pathname);
  if (!allowed) { ++f.unexpectedFetches; throw new Error("UNEXPECTED_RETURN_FIXTURE_FETCH"); }
  requireFixture(window.location.origin === CC_RETURN_ORIGIN, "CC_ORIGIN");
  requireFixture(init?.credentials === "omit" && init.redirect === "error" && !!init.signal, "FETCH_OPTIONS");
  const headers = new Headers(init?.headers);
  requireFixture(!headers.has("Authorization") && !headers.has("Cookie"), "NO_ACCOUNT_CREDENTIALS");
  if (url.pathname === "/api/device/status") {
    ++counts.status;
    requireFixture(init?.method === "GET" && init.body === undefined && !!bundle && !!status, "STATUS_REQUEST");
    f.exactHeaders = [...headers.keys()].length === 1 && headers.get(MC_DEVICE_SESSION_HEADER) === bundle.accessToken;
    requireFixture(f.exactHeaders, "STATUS_DEVICE_HEADER");
    if (f.holdStatus) {
      f.pendingStatus = true;
      await new Promise<void>(resolve => { releaseStatus = resolve; });
      f.pendingStatus = false;
    }
    f.completedStatus = true;
    return response(url.href, status);
  }
  requireFixture(init?.method === "POST" && init.cache === "no-store" && headers.get("Content-Type") === "application/json", "RETURN_POST");
  requireFixture(typeof init.body === "string", "JSON_BODY");
  const body = JSON.parse(init.body);
  if (url.pathname === "/api/device/return/begin") {
    ++counts.begin;
    requireFixture(counts.begin === 1 && f.opens === 1 && f.reservedBeforeBegin && !!f.popup, "ONE_REAL_POPUP_BEGIN");
    requireFixture(body.clientId === CC_RETURN_CLIENT && body.redirectUri === CC_RETURN_REDIRECT && body.codeChallengeMethod === "S256", "CLIENT_CALLBACK_PKCE");
    requireFixture(/^[A-Za-z0-9_-]{32,128}$/.test(body.state) && /^[A-Za-z0-9_-]{43}$/.test(body.codeChallenge), "STATE_CHALLENGE");
    requireFixture(Object.keys(body).sort().join() === "clientId,codeChallenge,codeChallengeMethod,redirectUri,state", "BEGIN_FIELDS");
    begin = body;
    const now = Date.now();
    transactionExpiry = now + 300000;
    bundle = { accessToken: "synthetic_access_DO_NOT_LOG_0123456789", refreshToken: "synthetic_refresh_DO_NOT_LOG_0123456789", accessExpiresAt: now + 600000, refreshExpiresAt: now + 28800000, deviceId, scopes: [...scopes] };
    status = { paired: true, ownerId, deviceId, scopes: [...scopes], authenticatedAt: now };
    return response(url.href, { requestId, authorizeUrl: `${MC_ORIGIN}/api/device/return/authorize?requestId=${requestId}`, expiresAt: transactionExpiry });
  }
  ++counts.exchange;
  requireFixture(counts.exchange === 1 && !!begin && !!bundle, "ONE_EXCHANGE");
  requireFixture(Object.keys(body).sort().join() === "clientId,code,codeVerifier,redirectUri,requestId,state", "EXCHANGE_FIELDS");
  requireFixture(body.requestId === requestId && body.state === begin.state && body.code === code && body.clientId === CC_RETURN_CLIENT && body.redirectUri === CC_RETURN_REDIRECT, "BOUND_EXCHANGE");
  requireFixture(/^[A-Za-z0-9._~-]{43,128}$/.test(body.codeVerifier), "PKCE_VERIFIER");
  verifier = body.codeVerifier;
  const digest = new Uint8Array(await window.crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier)));
  const challenge = btoa(String.fromCharCode(...digest)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  f.pkceVerified = challenge === begin.codeChallenge;
  requireFixture(f.pkceVerified, "REAL_WEBCRYPTO_S256");
  if (f.exchangeFail) throw new TypeError("SYNTHETIC_UNCONFIRMED_EXCHANGE");
  return response(url.href, bundle);
};
f.deliver = (kind = "valid") => {
  requireFixture(!!begin && !!f.popup, "MESSAGE_TRANSACTION");
  const data = { type: "higgins.mc.return.complete", requestId, state: begin.state, code, expiresAt: Math.min(Date.now() + 60000, transactionExpiry) };
  if (kind === "state") data.state = "wrong_pending_state_0123456789";
  if (kind === "requestId") data.requestId = "wrong_request_id_0123456789";
  if (kind === "type") data.type = "higgins.mc.return.rp-complete";
  window.dispatchEvent(new MessageEvent("message", {
    origin: kind === "origin" ? "https://wrong-origin.invalid" : MC_ORIGIN,
    source: kind === "source" ? window : f.popup,
    data,
  }));
};
f.releaseStatus = () => { requireFixture(!!releaseStatus, "HELD_STATUS"); releaseStatus(); releaseStatus = undefined; };
f.clean = () => intervals.size === 0 && statusTimers.size === 0 && messageListeners.size === 0;
f.active = () => ({ intervals: intervals.size, statusTimers: statusTimers.size, messageListeners: messageListeners.size });
f.recordValid = () => {
  const raw = window.sessionStorage.getItem(MC_DEVICE_SESSION_KEY);
  if (!raw || !bundle || !status) return false;
  const stored = JSON.parse(raw);
  const expected = { ...bundle, origin: MC_ORIGIN, ownerId: status.ownerId, paired: true, authenticatedAt: status.authenticatedAt };
  return Object.keys(stored).length === Object.keys(expected).length && Object.entries(expected).every(([key, value]) => JSON.stringify(stored[key]) === JSON.stringify(value)) &&
    Object.getPrototypeOf(window.sessionStorage) === Storage.prototype && window.sessionStorage.length === 1 && window.localStorage.getItem(MC_DEVICE_SESSION_KEY) === null;
};
f.noSession = () => window.sessionStorage.getItem(MC_DEVICE_SESSION_KEY) === null;
f.noSecretsInPage = () => {
  const secrets = [code, begin?.state, begin?.codeChallenge, verifier, bundle?.accessToken, bundle?.refreshToken].filter(value => typeof value === "string") as string[];
  const exposed = `${window.location.href}\n${document.body.innerText}\n${JSON.stringify([...Array(window.localStorage.length)].map((_, index) => window.localStorage.getItem(window.localStorage.key(index)!)))}`;
  return secrets.every(secret => !exposed.includes(secret));
};
f.displayCacheIsDifferent = async () => {
  const display = await Auth.getUserInfo();
  const session = await mcDeviceSessions.session();
  return !!display && display.openId === "synthetic-cc-openid-different" && display.openId !== session.owner && session.owner === ownerId &&
    Object.keys(session.headers).length === 1 && session.headers[MC_DEVICE_SESSION_HEADER] === bundle?.accessToken;
};
f.setDisplayCache = async () => Auth.setUserInfo({ id: 17, openId: "synthetic-cc-openid-different", name: "Synthetic CC display only", email: null, loginMethod: "synthetic", lastSignedIn: new Date() });
f.logout = async () => {
  // Existing lifecycle invalidation and real runtime purge, not a fake controller callback.
  Auth.invalidateAuthState();
  return (await mcDeviceSessions.logout()) === null;
};
f.summary = () => ({ counts: { ...counts }, opens: f.opens, unexpectedFetches: f.unexpectedFetches, failures: [...failures], pkceVerified: f.pkceVerified, exactHeaders: f.exactHeaders,
  clean: f.clean(), active: f.active(), reservedBeforeBegin: f.reservedBeforeBegin, popupArgumentsValid: f.popupArgumentsValid,
  queryCleanup: external.events.filter((event: string[]) => ["cancelQueries", "clearQueries"].includes(event[0])).map((event: string[]) => event[0]),
  displayKeyExists: window.localStorage.getItem(USER_INFO_KEY) !== null,
});
const root = createRoot(document.getElementById("root")!);
let mount = 0;
g.__returnFixture = f;
g.__returnAuth = Auth;
g.__returnRuntime = mcDeviceSessions;
g.__mountReturn = () => root.render(<McDeviceSettings key={++mount} language="nl" />);
g.__unmountReturn = () => root.render(<span>Unmounted</span>);
g.__returnReady = true;
