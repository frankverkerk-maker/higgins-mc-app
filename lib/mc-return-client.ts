import { MC_ORIGIN } from "./command-task-client";

export const CC_RETURN_ORIGIN = "https://higginsmc-fzaggof9.manus.space";
export const CC_RETURN_REDIRECT = `${CC_RETURN_ORIGIN}/settings`;
export const CC_RETURN_CLIENT = "higgins-command-center-web";
const BASE = `${MC_ORIGIN}/api/device/return`;
const publicId = /^[A-Za-z0-9_-]{16,128}$/;
const secret = /^[A-Za-z0-9_-]{16,256}$/;
export type ReturnState = "idle" | "opening" | "waiting" | "exchanging" | "connected" | "failed" | "cancelled";
export type ReturnError = "PUBLIC_APP_REQUIRED" | "POPUP_BLOCKED" | "RETURN_FAILED" | "RETURN_EXPIRED" | "WINDOW_DISCONNECTED" | "EXCHANGE_UNCONFIRMED";
export type LoginTicket = { revision: number; generation: number };
export type ReturnPopup = { closed: boolean; location: { href: string }; close(): void };
export type ReturnMessage = { origin: string; source: unknown; data: unknown };
export interface ReturnSessions {
  startLogin(): LoginTicket;
  cancelLogin(ticket: LoginTicket): void;
  installVerified(bundle: unknown, ticket: LoginTicket): Promise<void>;
  deviceId?(): Promise<string | null>;
}
export interface ReturnBrowser {
  origin: string;
  crypto: Pick<Crypto, "getRandomValues" | "subtle">;
  open(): ReturnPopup | null;
  listen(listener: (event: ReturnMessage) => void): () => void;
}
export class McReturnError extends Error {
  constructor(public readonly kind: ReturnError) { super(kind); }
}
const base64url = (value: Uint8Array) => btoa(String.fromCharCode(...value)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const randomString = (crypto: ReturnBrowser["crypto"], length: number) => base64url(crypto.getRandomValues(new Uint8Array(length)));
const object = (value: unknown): value is Record<string, unknown> => !!value && typeof value === "object" && !Array.isArray(value);
const epoch = (value: unknown): value is number => typeof value === "number" && Number.isSafeInteger(value) && value > 1e12;

/** One in-memory transaction. Destroying the page requires an explicit new login;
 * no grant, verifier, code or issued token is put in a URL or display cache. */
export class McReturnController {
  private serial = 0;
  private pending: { serial: number; popup: ReturnPopup; ticket: LoginTicket; state: string; verifier: string; requestId?: string; expiresAt?: number; claimed: boolean } | null = null;
  private unsubscribe?: () => void;
  private timer?: ReturnType<typeof setInterval>;
  private disposed = false;
  constructor(private readonly deps: {
    browser: ReturnBrowser;
    sessions: ReturnSessions;
    fetch: typeof fetch;
    now?: () => number;
    getAuthGeneration?: () => number;
    onState(state: ReturnState, error?: ReturnError): void;
  }) {}
  private now = () => this.deps.now?.() ?? Date.now();
  private current(pending: NonNullable<McReturnController["pending"]>) {
    return !this.disposed && this.pending === pending && this.serial === pending.serial &&
      (this.deps.getAuthGeneration?.() ?? pending.ticket.generation) === pending.ticket.generation;
  }
  private cleanup() {
    this.unsubscribe?.(); this.unsubscribe = undefined;
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
  }
  private fail(error: ReturnError) {
    const pending = this.pending;
    this.pending = null; ++this.serial; this.cleanup();
    if (pending) { this.deps.sessions.cancelLogin(pending.ticket); try { pending.popup.close(); } catch { /* Window may be severed by COOP. */ } }
    if (!this.disposed) this.deps.onState("failed", error);
  }
  cancel() {
    const pending = this.pending;
    this.pending = null; ++this.serial; this.cleanup();
    if (pending) { this.deps.sessions.cancelLogin(pending.ticket); try { pending.popup.close(); } catch { /* Local cleanup only. */ } }
    if (!this.disposed) this.deps.onState("cancelled");
  }
  dispose() { this.disposed = true; this.cancel(); }
  async start(): Promise<void> {
    if (this.disposed || this.pending) return;
    if (this.deps.browser.origin !== CC_RETURN_ORIGIN) { this.fail("PUBLIC_APP_REQUIRED"); return; }
    // Must happen synchronously inside the user's press, before crypto/fetch awaits.
    let popup: ReturnPopup | null;
    try { popup = this.deps.browser.open(); } catch { popup = null; }
    if (!popup) { this.fail("POPUP_BLOCKED"); return; }
    const ticket = this.deps.sessions.startLogin();
    const pending = { serial: ++this.serial, popup, ticket, state: "", verifier: "", claimed: false } as NonNullable<McReturnController["pending"]>;
    this.pending = pending;
    this.deps.onState("opening");
    this.unsubscribe = this.deps.browser.listen(event => { void this.receive(event); });
    this.timer = setInterval(() => {
      if (!this.current(pending) || pending.claimed) return;
      if (pending.expiresAt && this.now() >= pending.expiresAt) this.fail("RETURN_EXPIRED");
      else if (pending.popup.closed) this.fail("WINDOW_DISCONNECTED");
    }, 500);
    try {
      pending.state = randomString(this.deps.browser.crypto, 32);
      pending.verifier = randomString(this.deps.browser.crypto, 48);
      const challenge = base64url(new Uint8Array(await this.deps.browser.crypto.subtle.digest("SHA-256", new TextEncoder().encode(pending.verifier))));
      if (!this.current(pending)) return;
      const deviceId = await this.deps.sessions.deviceId?.();
      if (!this.current(pending)) return;
      const body = { clientId: CC_RETURN_CLIENT, redirectUri: CC_RETURN_REDIRECT, state: pending.state, codeChallenge: challenge, codeChallengeMethod: "S256", ...(deviceId ? { deviceId } : {}) };
      const response = await this.deps.fetch(`${BASE}/begin`, { method: "POST", credentials: "omit", redirect: "error", cache: "no-store", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body), signal: AbortSignal.timeout(20000) });
      if (!this.current(pending)) return;
      if (!response.ok || response.redirected || (response.url && response.url !== `${BASE}/begin`)) throw new McReturnError("RETURN_FAILED");
      const result: unknown = await response.json();
      if (!this.current(pending)) return;
      if (!object(result) || typeof result.requestId !== "string" || !publicId.test(result.requestId) || typeof result.authorizeUrl !== "string" || !epoch(result.expiresAt) || result.expiresAt <= this.now() || result.expiresAt > this.now() + 305000) throw new McReturnError("RETURN_FAILED");
      const url = new URL(result.authorizeUrl);
      if (url.origin !== MC_ORIGIN || url.pathname !== "/api/device/return/authorize" || url.username || url.password || url.hash || url.searchParams.get("requestId") !== result.requestId || [...url.searchParams.keys()].length !== 1) throw new McReturnError("RETURN_FAILED");
      pending.requestId = result.requestId;
      pending.expiresAt = result.expiresAt;
      pending.popup.location.href = url.href;
      this.deps.onState("waiting");
    } catch { if (this.current(pending)) this.fail("RETURN_FAILED"); }
  }
  async receive(event: ReturnMessage): Promise<void> {
    const pending = this.pending;
    if (!pending || !this.current(pending) || pending.claimed || event.origin !== MC_ORIGIN || event.source !== pending.popup) return;
    const data = event.data;
    if (!object(data) || data.type !== "higgins.mc.return.complete" || data.requestId !== pending.requestId || data.state !== pending.state) return;
    if (!pending.requestId || !pending.expiresAt || !epoch(data.expiresAt) || data.expiresAt <= this.now() || data.expiresAt > pending.expiresAt || data.expiresAt > this.now() + 65000 || typeof data.code !== "string" || !secret.test(data.code) || pending.expiresAt <= this.now()) { this.fail("RETURN_EXPIRED"); return; }
    pending.claimed = true; // fence synchronous duplicate messages before any await
    this.deps.onState("exchanging");
    try {
      const response = await this.deps.fetch(`${BASE}/exchange`, { method: "POST", credentials: "omit", redirect: "error", cache: "no-store", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ requestId: pending.requestId, clientId: CC_RETURN_CLIENT, redirectUri: CC_RETURN_REDIRECT, state: pending.state, code: data.code, codeVerifier: pending.verifier }), signal: AbortSignal.timeout(20000) });
      if (!this.current(pending)) return;
      if (!response.ok || response.redirected || (response.url && response.url !== `${BASE}/exchange`)) throw new McReturnError("EXCHANGE_UNCONFIRMED");
      const bundle: unknown = await response.json();
      if (!this.current(pending)) return;
      await this.deps.sessions.installVerified(bundle, pending.ticket);
      if (!this.current(pending)) return;
      this.pending = null; ++this.serial; this.cleanup();
      try { pending.popup.close(); } catch { /* Only local popup cleanup. */ }
      this.deps.onState("connected");
    } catch { if (this.current(pending)) this.fail("EXCHANGE_UNCONFIRMED"); }
  }
}

export function webReturnBrowser(): ReturnBrowser {
  return {
    origin: window.location.origin,
    crypto: window.crypto,
    open: () => window.open("about:blank", "_blank", "popup,width=460,height=760"),
    listen: listener => {
      const receive = (event: MessageEvent) => listener(event);
      window.addEventListener("message", receive);
      return () => window.removeEventListener("message", receive);
    },
  };
}
