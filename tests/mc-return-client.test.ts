import { describe, it, expect, vi, afterEach } from "vitest";
import { webcrypto, createHash } from "node:crypto";
import { McReturnController, CC_RETURN_ORIGIN, CC_RETURN_CLIENT, CC_RETURN_REDIRECT, type ReturnMessage, type ReturnPopup, type ReturnState } from "../lib/mc-return-client";
import { MC_ORIGIN } from "../lib/command-task-client";
const NOW = 1797168000000;
const ID = "request_0123456789abcdef";
const response = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
const controllers: McReturnController[] = [];
afterEach(() => { controllers.splice(0).forEach(c => c.dispose()); });
function fixture(options: { origin?: string; blocked?: boolean; begin?: unknown; beginResponse?: () => Promise<Response>; generation?: () => number; exchange?: () => Promise<Response>; install?: () => Promise<void> } = {}) {
  const popup: ReturnPopup = { closed: false, location: { href: "about:blank" }, close: vi.fn() };
  const open = vi.fn(() => options.blocked ? null : popup);
  let listener: ((event: ReturnMessage) => void) | undefined;
  const unlisten = vi.fn();
  const states: { state: ReturnState; error?: string }[] = [];
  const sessions = { startLogin: vi.fn(() => ({ revision: 1, generation: 0 })), cancelLogin: vi.fn(), installVerified: vi.fn(options.install ?? (async () => {})), deviceId: vi.fn(async () => null) };
  const calls: { url: string; init: RequestInit; body: Record<string, string> }[] = [];
  const fetcher = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(url), init: init!, body: JSON.parse(init!.body as string) });
    if (String(url).endsWith("/begin")) return options.beginResponse ? options.beginResponse() : response(options.begin ?? { requestId: ID, authorizeUrl: `${MC_ORIGIN}/api/device/return/authorize?requestId=${ID}`, expiresAt: NOW + 300000 });
    return options.exchange ? options.exchange() : response({ fixtureBundle: true });
  });
  const controller = new McReturnController({ browser: { origin: options.origin ?? CC_RETURN_ORIGIN, crypto: webcrypto as unknown as Crypto, open, listen: fn => { listener = fn; return unlisten; } }, sessions, fetch: fetcher as typeof fetch, now: () => NOW, getAuthGeneration: options.generation, onState: (state, error) => states.push({ state, error }) });
  controllers.push(controller);
  const message = (patch: Record<string, unknown> = {}): ReturnMessage => ({ origin: MC_ORIGIN, source: popup, data: { type: "higgins.mc.return.complete", requestId: ID, state: calls[0]?.body.state, code: "return_code_0123456789abcdef", expiresAt: NOW + 60000, ...patch } });
  return { controller, popup, open, sessions, calls, states, unlisten, message, deliver: () => listener?.(message()) };
}
describe("MC return client on the existing CC", () => {
  it("reserves popup synchronously and sends real S256, exact fixed client/callback and no credentials", async () => {
    const f = fixture(); const work = f.controller.start();
    expect(f.open).toHaveBeenCalledTimes(1); expect(f.calls).toHaveLength(0);
    await work;
    expect(f.calls[0].body).toMatchObject({ clientId: CC_RETURN_CLIENT, redirectUri: CC_RETURN_REDIRECT, codeChallengeMethod: "S256" });
    expect(f.calls[0].body.state).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(f.calls[0].body.codeChallenge).toMatch(/^[A-Za-z0-9_-]{43}$/);
    await f.controller.receive(f.message());
    const verifier = f.calls[1].body.codeVerifier;
    expect(verifier).toMatch(/^[A-Za-z0-9_-]{64}$/);
    expect(createHash("sha256").update(verifier).digest("base64url")).toBe(f.calls[0].body.codeChallenge);
    expect(f.calls.every(c => c.init.credentials === "omit" && !Object.keys(c.init.headers!).includes("Authorization"))).toBe(true);
    expect(new URL(f.popup.location.href).searchParams.size).toBe(1);
    expect(f.popup.location.href).not.toContain(verifier);
    expect(f.states.at(-1)?.state).toBe("connected"); expect(f.unlisten).toHaveBeenCalledTimes(1);
  });
  it.each([{ origin: "https://preview.example" }, { blocked: true }])("does not start a transaction outside the published app or after popup blockage", async options => {
    const f = fixture(options); await f.controller.start(); expect(f.calls).toHaveLength(0); expect(f.sessions.startLogin).not.toHaveBeenCalled(); expect(f.states.at(-1)?.state).toBe("failed");
  });
  it("ignores a second click while the first transaction is active", async () => {
    const f = fixture(); await Promise.all([f.controller.start(), f.controller.start()]); expect(f.open).toHaveBeenCalledTimes(1); expect(f.calls).toHaveLength(1);
  });
  it.each(["origin", "source", "state", "requestId", "type"])("rejects wrong %s without performing exchange", async field => {
    const f = fixture(); await f.controller.start();
    const event = f.message(field === "state" || field === "requestId" || field === "type" ? { [field]: "wrong" } : {});
    if (field === "origin") event.origin = "https://attacker.example";
    if (field === "source") event.source = { ...f.popup };
    await f.controller.receive(event); expect(f.calls).toHaveLength(1); expect(f.sessions.installVerified).not.toHaveBeenCalled();
  });
  it.each([
    { requestId: ID, authorizeUrl: `https://attacker.example/?requestId=${ID}`, expiresAt: NOW + 1000 },
    { requestId: ID, authorizeUrl: `${MC_ORIGIN}/api/device/return/authorize?requestId=${ID}&code=not_allowed`, expiresAt: NOW + 1000 },
    { requestId: ID, authorizeUrl: `${MC_ORIGIN}/api/device/return/authorize?requestId=${ID}#secret`, expiresAt: NOW + 1000 },
    { requestId: ID, authorizeUrl: `${MC_ORIGIN}/api/device/return/authorize?requestId=${ID}`, expiresAt: NOW - 1 },
  ])("fails closed on malformed begin metadata %j", async begin => {
    const f = fixture({ begin }); await f.controller.start(); expect(f.states.at(-1)?.state).toBe("failed"); expect(f.popup.location.href).toBe("about:blank"); expect(f.sessions.cancelLogin).toHaveBeenCalledTimes(1);
  });
  it.each([{ expiresAt: NOW - 1 }, { expiresAt: NOW + 100000 }, { code: " " }])("rejects invalid code/expiry before exchange %j", async patch => {
    const f = fixture(); await f.controller.start(); await f.controller.receive(f.message(patch)); expect(f.calls).toHaveLength(1); expect(f.sessions.installVerified).not.toHaveBeenCalled(); expect(f.states.at(-1)?.state).toBe("failed");
  });
  it("claims duplicate completion synchronously so only one POST and one install happen", async () => {
    let resolve!: (response: Response) => void; const deferred = new Promise<Response>(r => { resolve = r; });
    const f = fixture({ exchange: () => deferred }); await f.controller.start(); const event = f.message();
    const first = f.controller.receive(event); await f.controller.receive(event); expect(f.calls).toHaveLength(2);
    resolve(response({ fixtureBundle: true })); await first; expect(f.sessions.installVerified).toHaveBeenCalledTimes(1);
    await f.controller.receive(event); expect(f.calls).toHaveLength(2);
  });
  it("never retries an uncertain exchange and reports it as unconfirmed", async () => {
    const f = fixture({ exchange: async () => { throw new TypeError("synthetic lost ACK"); } }); await f.controller.start(); await f.controller.receive(f.message());
    expect(f.calls).toHaveLength(2); expect(f.states.at(-1)).toEqual({ state: "failed", error: "EXCHANGE_UNCONFIRMED" }); expect(f.sessions.installVerified).not.toHaveBeenCalled();
  });
  it("cannot install a bundle received after local cancellation/logout", async () => {
    let resolve!: (response: Response) => void; const deferred = new Promise<Response>(r => { resolve = r; });
    const f = fixture({ exchange: () => deferred }); await f.controller.start(); const pending = f.controller.receive(f.message()); f.controller.cancel();
    resolve(response({ fixtureBundle: true })); await pending; expect(f.sessions.installVerified).not.toHaveBeenCalled(); expect(f.sessions.cancelLogin).toHaveBeenCalledTimes(1);
  });
  it("fences a pending status/install operation when the popup is cancelled", async () => {
    let finish!: () => void; const deferred = new Promise<void>(r => { finish = r; });
    const f = fixture({ install: () => deferred }); await f.controller.start(); const pending = f.controller.receive(f.message());
    await vi.waitFor(() => expect(f.sessions.installVerified).toHaveBeenCalledTimes(1));
    f.controller.cancel(); finish(); await pending; expect(f.sessions.cancelLogin).toHaveBeenCalledTimes(1); expect(f.states.at(-1)?.state).toBe("cancelled");
  });
  it("does not exchange a correct-origin/source code after the auth generation changed", async () => {
    let generation = 0;
    const f = fixture({ generation: () => generation }); await f.controller.start();
    generation += 1; await f.controller.receive(f.message());
    expect(f.calls).toHaveLength(1); expect(f.sessions.installVerified).not.toHaveBeenCalled();
    f.controller.cancel();
  });
  it.each(["begin", "exchange"])("rejects a redirected %s response and never installs it", async phase => {
    const redirected = async () => {
      const result = response({ requestId: ID, authorizeUrl: `${MC_ORIGIN}/api/device/return/authorize?requestId=${ID}`, expiresAt: NOW + 300000 });
      Object.defineProperty(result, "redirected", { value: true });
      Object.defineProperty(result, "url", { value: "https://attacker.example/" });
      return result;
    };
    const f = fixture(phase === "begin" ? { beginResponse: redirected } : { exchange: redirected });
    await f.controller.start(); if (phase === "exchange") await f.controller.receive(f.message());
    expect(f.calls.every(c => c.init.redirect === "error")).toBe(true);
    expect(f.sessions.installVerified).not.toHaveBeenCalled(); expect(f.states.at(-1)?.state).toBe("failed");
  });
});
