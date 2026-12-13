import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { tmpdir } from "node:os";
import { execFileSync } from "node:child_process";
import { runInNewContext } from "node:vm";
import {
  MC_ORIGIN, RP_ORIGIN, RP_ID, createReturnController, getReturnRequest,
  toBase64url, fromBase64url, prepareOptions, performWebAuthn,
  type Options, type Ports, type View,
} from "../lib/mc-rp-return";

const requestId = "r".repeat(32);
const grant = "g".repeat(43);
const state = "s".repeat(43);
const code = "c".repeat(43);
const now = 1_800_000_000_000;
const bytes = (...values: number[]) => Uint8Array.from(values).buffer;
const challenge = toBase64url(new Uint8Array(32).fill(71));
const authentication: Options = { phase: "authentication", options: {
  challenge, rpId: RP_ID, userVerification: "required", allowCredentials: [{ type: "public-key", id: "AQID", transports: ["internal"] }],
} };
const registration: Options = { phase: "registration", options: {
  challenge, rp: { id: RP_ID, name: "Higgins" }, user: { id: "BAUG", name: "Owner", displayName: "Owner" },
  pubKeyCredParams: [{ type: "public-key", alg: -7 }], authenticatorSelection: { userVerification: "required", residentKey: "required" },
  excludeCredentials: [{ type: "public-key", id: "AQID" }],
} };
const complete = () => ({ phase: "complete", requestId, state, code, expiresAt: now + 50_000 });
function credential(phase: string): Credential {
  return {
    type: "public-key", id: "AQID", rawId: bytes(1, 2, 3), authenticatorAttachment: "platform",
    getClientExtensionResults: () => ({ credProps: { rk: true } }),
    response: phase === "registration" ? {
      clientDataJSON: bytes(1, 2), attestationObject: bytes(3, 4), getTransports: () => ["internal"],
      getAuthenticatorData: () => bytes(5, 6), getPublicKeyAlgorithm: () => -7, getPublicKey: () => bytes(7, 8),
    } : { clientDataJSON: bytes(1, 2), authenticatorData: bytes(3, 4), signature: bytes(5, 6), userHandle: bytes(7, 8) },
  } as unknown as Credential;
}
function json(value: unknown, status = 200) {
  return new Response(JSON.stringify(value), { status, headers: { "Content-Type": "application/json" } });
}
const disposers: (() => void)[] = [];
afterEach(() => { disposers.splice(0).forEach(dispose => dispose()); vi.restoreAllMocks(); });
function harness(replies: unknown[] = [authentication, complete()]) {
  let clock = now;
  const views: View[] = [];
  const opener = { closed: false, postMessage: vi.fn() };
  const fetch = vi.fn(async () => json(replies.shift()));
  const credentials = { create: vi.fn(async () => credential("registration")), get: vi.fn(async () => credential("authentication")) };
  const controller = createReturnController(requestId, { opener, fetch: fetch as typeof globalThis.fetch,
    credentials: credentials as Ports["credentials"], view: view => views.push(view), now: () => clock });
  disposers.push(controller.dispose);
  const event = (data: unknown = { type: "higgins.mc.return.rp-start", requestId, grant }, origin = MC_ORIGIN, source: unknown = opener) => ({ data, origin, source });
  controller.start();
  return { ...controller, opener, fetch, credentials, views, event, advance: (ms: number) => { clock += ms; } };
}
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}
function assertSafeError(h: ReturnType<typeof harness>, error = "RETURN_FAILED") {
  expect(h.views.at(-1)).toEqual({ status: "error", error });
  expect(h.opener.postMessage).toHaveBeenLastCalledWith({ type: "higgins.mc.return.rp-error", requestId, error }, MC_ORIGIN);
  expect(JSON.stringify(h.views)).not.toContain(grant);
}

describe("RP public URL and exact opener handshake", () => {
  it("accepts only a single public request ID and no query/hash secrets", () => {
    expect(getReturnRequest(`${RP_ORIGIN}/higgins-mc-app/settings?mcReturnRequest=${requestId}`)).toBe(requestId);
    for (const suffix of ["", "?mcReturnRequest=short", `?mcReturnRequest=${requestId}&grant=${grant}`,
      `?grant=${grant}`, `?mcReturnRequest=${requestId}&mcReturnRequest=${requestId}`, `?mcReturnRequest=${requestId}#${code}`,
      `?mcReturnRequest=${"x".repeat(129)}`, "?mcReturnRequest=abcdefghijklmnop%2F", "?mcReturnRequest=abcdefghijklmnop%20"]) {
      expect(getReturnRequest(`${RP_ORIGIN}/higgins-mc-app/settings${suffix}`)).toBeNull();
    }
  });
  it("ready targets only exact MC and starts only once", () => {
    const h = harness(); h.start();
    expect(h.opener.postMessage.mock.calls).toEqual([[{ type: "higgins.mc.return.rp-ready", requestId }, MC_ORIGIN]]);
    expect(h.fetch).not.toHaveBeenCalled(); expect(h.credentials.get).not.toHaveBeenCalled();
  });
  it("rejects wrong origin/source/request ID/type, malformed grant and secret extras", async () => {
    const h = harness();
    const valid = { type: "higgins.mc.return.rp-start", requestId, grant };
    for (const bad of [h.event(valid, `${MC_ORIGIN}.evil.test`), h.event(valid, "null"), h.event(valid, MC_ORIGIN, {}),
      h.event(valid, MC_ORIGIN, null), h.event({ ...valid, requestId: "a".repeat(32) }), h.event({ ...valid, type: "other" }),
      h.event({ ...valid, grant: "short" }), h.event({ ...valid, grant: "bad grant" }), h.event({ ...valid, token: "secret" }), h.event(null)]) {
      await h.receive(bad);
    }
    expect(h.fetch).not.toHaveBeenCalled();
    await h.receive(h.event()); expect(h.fetch).toHaveBeenCalledTimes(1);
  });
  it("holds the grant only in effect bodies, never URL, view or storage", async () => {
    const local = { getItem: vi.fn(() => { throw new Error("storage forbidden"); }), setItem: vi.fn(() => { throw new Error("storage forbidden"); }) };
    vi.stubGlobal("localStorage", local); vi.stubGlobal("sessionStorage", local);
    try {
      const h = harness(); await h.receive(h.event()); await h.confirm();
      for (const [url, init] of h.fetch.mock.calls as unknown as [string, RequestInit][]) {
        expect(url).toMatch(new RegExp(`^${MC_ORIGIN}/api/device/return/rp/(options|verify)$`));
        expect(url).not.toContain(grant); expect(url).not.toContain(code);
        expect(init).toMatchObject({ method: "POST", credentials: "omit", mode: "cors", redirect: "error", cache: "no-store", referrerPolicy: "no-referrer",
          headers: { "Content-Type": "application/json", Accept: "application/json" } });
        expect(JSON.parse(init.body as string)).toMatchObject({ requestId, grant });
      }
      expect(local.getItem).not.toHaveBeenCalled(); expect(local.setItem).not.toHaveBeenCalled();
      expect(JSON.stringify(h.views)).not.toMatch(new RegExp(`${grant}|${code}|${state}`));
    } finally { vi.unstubAllGlobals(); }
  });
});

describe("real native WebAuthn adapter", () => {
  it("uses canonical base64url and rejects invalid encodings", () => {
    expect(toBase64url(bytes(251, 255, 0))).toBe("-_8A");
    expect(new Uint8Array(fromBase64url("-_8A"))).toEqual(Uint8Array.from([251, 255, 0]));
    for (const value of ["", "A", "AB", "AA==", "a+b/", " ", null]) expect(() => fromBase64url(value)).toThrow("RETURN_FAILED");
  });
  it("converts challenge, user and credentials without mutating options; forces required UV", () => {
    const input = JSON.stringify(registration);
    const reg = prepareOptions("registration", registration.options) as PublicKeyCredentialCreationOptions;
    expect(reg.rp.id).toBe(RP_ID); expect(reg.challenge).toBeInstanceOf(ArrayBuffer);
    expect(new Uint8Array(reg.user.id as ArrayBuffer)).toEqual(Uint8Array.from([4, 5, 6]));
    expect(reg.authenticatorSelection?.userVerification).toBe("required");
    expect(JSON.stringify(registration)).toBe(input);
    const auth = prepareOptions("authentication", { ...authentication.options, userVerification: undefined }) as PublicKeyCredentialRequestOptions;
    expect(auth.userVerification).toBe("required"); expect(auth.rpId).toBe(RP_ID);
  });
  it("rejects RP migration, weak UV, malformed challenges/user/descriptors before native API", async () => {
    const h = harness(); const signal = new AbortController().signal;
    const bad: ["registration" | "authentication", Record<string, unknown>][] = [
      ["authentication", { ...authentication.options, rpId: "higgins-dash-bbdpujw2.manus.space" }],
      ["authentication", { ...authentication.options, userVerification: "preferred" }],
      ["authentication", { ...authentication.options, challenge: "AQID" }],
      ["authentication", { ...authentication.options, allowCredentials: [{ id: "AA==", type: "public-key" }] }],
      ["registration", { ...registration.options, rp: { id: "evil.test", name: "Higgins" } }],
      ["registration", { ...registration.options, authenticatorSelection: { userVerification: "discouraged" } }],
      ["registration", { ...registration.options, user: { id: "AA==", name: "Owner", displayName: "Owner" } }],
    ];
    for (const [phase, options] of bad) await expect(performWebAuthn(phase, options, h.credentials as Ports["credentials"], signal)).rejects.toThrow("RETURN_FAILED");
    expect(h.credentials.create).not.toHaveBeenCalled(); expect(h.credentials.get).not.toHaveBeenCalled();
  });
  it("serializes the registration shape used by SimpleWebAuthn 13.3.0", async () => {
    const h = harness(); const signal = new AbortController().signal;
    const response = await performWebAuthn("registration", registration.options, h.credentials as Ports["credentials"], signal);
    expect(h.credentials.create).toHaveBeenCalledWith({ publicKey: expect.objectContaining({ rp: { id: RP_ID, name: "Higgins" },
      authenticatorSelection: expect.objectContaining({ userVerification: "required" }) }), signal });
    expect(response).toEqual({ id: "AQID", rawId: "AQID", type: "public-key", authenticatorAttachment: "platform",
      clientExtensionResults: { credProps: { rk: true } }, response: { clientDataJSON: "AQI", attestationObject: "AwQ",
        transports: ["internal"], authenticatorData: "BQY", publicKeyAlgorithm: -7, publicKey: "Bwg" } });
  });
  it("serializes assertion fields including userHandle; rejects a null/mismatched credential", async () => {
    const h = harness(); const signal = new AbortController().signal;
    expect(await performWebAuthn("authentication", authentication.options, h.credentials as Ports["credentials"], signal)).toMatchObject({
      response: { clientDataJSON: "AQI", authenticatorData: "AwQ", signature: "BQY", userHandle: "Bwg" } });
    h.credentials.get.mockResolvedValueOnce(null as unknown as Credential);
    await expect(performWebAuthn("authentication", authentication.options, h.credentials as Ports["credentials"], signal)).rejects.toThrow("RETURN_FAILED");
    h.credentials.get.mockResolvedValueOnce({ ...credential("authentication"), id: "BAUG" } as Credential);
    await expect(performWebAuthn("authentication", authentication.options, h.credentials as Ports["credentials"], signal)).rejects.toThrow("RETURN_FAILED");
  });
});

describe("single-use server-chosen RP state machine", () => {
  it("registration → real create → server authentication → separate click → real get → complete", async () => {
    const h = harness([registration, authentication, complete()]);
    await h.receive(h.event());
    expect(h.views.at(-1)).toEqual({ status: "ready", phase: "registration" });
    expect(h.credentials.create).not.toHaveBeenCalled();
    await h.confirm();
    expect(h.credentials.create).toHaveBeenCalledTimes(1); expect(h.credentials.get).not.toHaveBeenCalled();
    expect(h.views.at(-1)).toEqual({ status: "ready", phase: "authentication" });
    await h.confirm();
    expect(h.credentials.get).toHaveBeenCalledTimes(1); expect(h.fetch).toHaveBeenCalledTimes(3);
    const bodies = (h.fetch.mock.calls as unknown as [string, RequestInit][]).map(([, init]) => JSON.parse(init.body as string));
    expect(bodies[0]).toEqual({ requestId, grant }); expect(bodies[1].phase).toBe("registration"); expect(bodies[2].phase).toBe("authentication");
    expect(h.opener.postMessage).toHaveBeenLastCalledWith({ type: "higgins.mc.return.rp-complete", requestId, state, code, expiresAt: now + 50_000 }, MC_ORIGIN);
    expect(h.views.at(-1)).toEqual({ status: "complete" });
  });
  it("existing device authentication never creates a credential", async () => {
    const h = harness(); await h.receive(h.event()); await h.confirm();
    expect(h.credentials.create).not.toHaveBeenCalled(); expect(h.credentials.get).toHaveBeenCalledTimes(1); expect(h.fetch).toHaveBeenCalledTimes(2);
  });
  it("cannot start a credential before a validated grant and loaded server phase", async () => {
    const h = harness(); await h.confirm();
    const pending = deferred<Response>(); h.fetch.mockImplementationOnce(() => pending.promise);
    const loading = h.receive(h.event()); await h.confirm();
    expect(h.credentials.create).not.toHaveBeenCalled(); expect(h.credentials.get).not.toHaveBeenCalled();
    pending.resolve(json(authentication)); await loading;
    expect(h.credentials.get).not.toHaveBeenCalled();
  });
  it("does not accept a new start or confirmation after disposal or request expiry", async () => {
    const disposed = harness(); disposed.dispose(); await disposed.receive(disposed.event()); await disposed.confirm();
    const expired = harness(); expired.advance(300_001); await expired.receive(expired.event()); await expired.confirm();
    expect(disposed.fetch).not.toHaveBeenCalled(); expect(expired.fetch).not.toHaveBeenCalled();
  });
  it("ignores duplicate start and duplicate clicks in-flight or after complete", async () => {
    const h = harness(); const pending = deferred<Credential>();
    h.credentials.get.mockImplementationOnce(() => pending.promise);
    await Promise.all([h.receive(h.event()), h.receive(h.event())]);
    const first = h.confirm(); await h.confirm(); await h.receive(h.event());
    expect(h.credentials.get).toHaveBeenCalledTimes(1); expect(h.fetch).toHaveBeenCalledTimes(1);
    pending.resolve(credential("authentication")); await first; await h.confirm(); await h.receive(h.event());
    expect(h.fetch).toHaveBeenCalledTimes(2); expect(h.opener.postMessage).toHaveBeenCalledTimes(2);
  });
  it.each(["registration", "complete", "unexpected"])("rejects invalid post-registration phase %s without another credential", async phase => {
    const value = phase === "complete" ? complete() : { phase, options: registration.options };
    const h = harness([registration, value]); await h.receive(h.event()); await h.confirm();
    assertSafeError(h); expect(h.credentials.get).not.toHaveBeenCalled(); await h.confirm(); expect(h.fetch).toHaveBeenCalledTimes(2);
  });
  it("never retries options POST after an uncertain network failure", async () => {
    const h = harness(); h.fetch.mockRejectedValueOnce(new Error(`network ${grant}`));
    await h.receive(h.event()); await h.receive(h.event()); await h.confirm();
    assertSafeError(h); expect(h.fetch).toHaveBeenCalledTimes(1);
  });
  it("never retries verify POST after an uncertain network failure", async () => {
    const h = harness(); h.fetch.mockResolvedValueOnce(json(authentication)).mockRejectedValueOnce(new Error(`verify ${grant}`));
    await h.receive(h.event()); await h.confirm(); await h.confirm(); await h.receive(h.event());
    assertSafeError(h); expect(h.fetch).toHaveBeenCalledTimes(2); expect(h.credentials.get).toHaveBeenCalledTimes(1);
  });
  it("cancelled biometrics produce only a safe error and no verify", async () => {
    const h = harness(); h.credentials.get.mockRejectedValueOnce(new DOMException(`secret ${grant}`, "NotAllowedError"));
    await h.receive(h.event()); await h.confirm(); await h.confirm();
    assertSafeError(h, "PASSKEY_CANCELLED"); expect(h.fetch).toHaveBeenCalledTimes(1);
  });
  it.each(["disposed", "closed"])("drops credential callbacks when %s", async mode => {
    const h = harness(); const pending = deferred<Credential>(); h.credentials.get.mockImplementationOnce(() => pending.promise);
    await h.receive(h.event()); const active = h.confirm();
    if (mode === "disposed") h.dispose(); else h.opener.closed = true;
    pending.resolve(credential("authentication")); await active;
    expect(h.fetch).toHaveBeenCalledTimes(1); expect(h.opener.postMessage).toHaveBeenCalledTimes(1);
  });
  it.each(["options", "verify"])("drops stale HTTP %s completion after unmount", async stage => {
    const h = harness(); const pending = deferred<Response>();
    if (stage === "options") h.fetch.mockImplementationOnce(() => pending.promise);
    else { await h.receive(h.event()); h.fetch.mockImplementationOnce(() => pending.promise); }
    const active = stage === "options" ? h.receive(h.event()) : h.confirm();
    h.dispose(); pending.resolve(json(stage === "options" ? authentication : complete())); await active;
    expect(h.opener.postMessage).toHaveBeenCalledTimes(1); expect(h.views.at(-1)?.status).not.toBe("complete");
  });
  it("invalidates an expired transaction before a follow-up POST", async () => {
    const h = harness(); const pending = deferred<Credential>(); h.credentials.get.mockImplementationOnce(() => pending.promise);
    await h.receive(h.event()); const active = h.confirm(); h.advance(300_001); pending.resolve(credential("authentication")); await active;
    assertSafeError(h); expect(h.fetch).toHaveBeenCalledTimes(1);
  });
  it.each([
    { phase: "complete", requestId: "wrong", state, code, expiresAt: now + 20_000 },
    { ...complete(), expiresAt: now - 1 }, { ...complete(), expiresAt: now + 60_001 },
    { ...complete(), expiresAt: "soon" }, { ...complete(), expiresAt: NaN },
    { ...complete(), state: "short" }, { ...complete(), code: "short" }, { ...complete(), accessToken: "forbidden" },
    { ...complete(), phase: "authentication" }, null,
  ])("rejects malformed/expired completion without leaking result", async result => {
    const h = harness([authentication, result]); await h.receive(h.event()); await h.confirm();
    assertSafeError(h); expect(h.opener.postMessage.mock.calls.some(([message]) => message.type === "higgins.mc.return.rp-complete")).toBe(false);
  });
  it("rejects a completion beyond the original transaction deadline", async () => {
    const h = harness([authentication, { ...complete(), expiresAt: now + 301_000 }]);
    await h.receive(h.event()); h.advance(290_000); await h.confirm(); assertSafeError(h);
  });
  it.each([new Response("{}", { status: 500, headers: { "Content-Type": "application/json" } }),
    new Response("{}", { headers: { "Content-Type": "text/html" } }),
    new Response("{}", { headers: { "Content-Type": "text/application/json-not-real" } }),
    new Response("not json", { headers: { "Content-Type": "application/json" } }),
    json({ phase: "authentication", options: { ...authentication.options, rpId: "evil.test" } }),
    json({ ...authentication, claimToken: "forbidden" })])("rejects invalid options HTTP/payload", async response => {
    const h = harness(); h.fetch.mockResolvedValueOnce(response);
    await h.receive(h.event()); assertSafeError(h); expect(h.credentials.get).not.toHaveBeenCalled();
  });
});

describe("existing GH Pages artifact compatibility", () => {
  let gh: string;
  const original = readFileSync(resolve(__dirname, "fixtures/mc-rp-settings-original.html"), "utf8");
  beforeAll(() => {
    gh = mkdtempSync(resolve(tmpdir(), "mc-rp-assets-"));
    writeFileSync(resolve(gh, "settings.html"), original);
    writeFileSync(resolve(gh, "existing-asset.js"), "/* unchanged external asset fixture */\n");
    execFileSync(process.execPath, [resolve(__dirname, "../scripts/build-mc-rp-return.mjs"), gh], { timeout: 15000 });
    execFileSync(process.execPath, [resolve(__dirname, "../scripts/build-mc-rp-return.mjs"), gh, "--check"], { timeout: 15000 });
  });
  afterAll(() => { if (gh) rmSync(gh, { recursive: true, force: true }); });
  it("retains original settings bytes and unrelated assets except the additive entry block", () => {
    const html = readFileSync(resolve(gh, "settings.html"), "utf8");
    const entry = '<script src="/higgins-mc-app/_expo/static/js/web/entry-3f825f015acf4511021177821d2a3633.js" defer></script>';
    expect(html.replace(/<!-- Higgins MC return bridge: begin -->[\s\S]*?<!-- Higgins MC return bridge: end -->/, entry)).toBe(original);
    expect(html).toContain(`<template id="mc-return-original-entry">${entry}</template>`);
    expect(readdirSync(gh).sort()).toEqual(["existing-asset.js", "mc-return.js", "settings.html"]);
    expect(readFileSync(resolve(gh, "existing-asset.js"), "utf8")).toBe("/* unchanged external asset fixture */\n");
  });
  it("parser bootstrap restores the exact original script for ordinary and invalid bridge URLs", () => {
    const html = readFileSync(resolve(gh, "settings.html"), "utf8");
    const entry = '<script src="/higgins-mc-app/_expo/static/js/web/entry-3f825f015acf4511021177821d2a3633.js" defer></script>';
    const block = html.match(/<!-- Higgins MC return bridge: begin -->([\s\S]*?)<!-- Higgins MC return bridge: end -->/)![1];
    const bootstrap = block.match(/<script>([\s\S]*?)<\/script>/)![1];
    for (const url of [`${RP_ORIGIN}/higgins-mc-app/settings`, `${RP_ORIGIN}/higgins-mc-app/settings?mcReturnRequest=short`,
      `${RP_ORIGIN}/higgins-mc-app/settings?mcReturnRequest=${requestId}&grant=${grant}`,
      `https://evil.test/settings?mcReturnRequest=${requestId}`, `${RP_ORIGIN}/higgins-mc-app/settings?mcReturnRequest=${requestId}`]) {
      const writes: string[] = []; const scripts: { src: string; defer: boolean }[] = [];
      const template = { innerHTML: entry, remove: vi.fn() };
      const parsed = new URL(url);
      runInNewContext(bootstrap, { URL, location: { href: url }, document: {
        getElementById: () => template, write: (text: string) => writes.push(text),
        createElement: () => ({}), head: { appendChild: (script: { src: string; defer: boolean }) => scripts.push(script) },
      } });
      const valid = parsed.origin === RP_ORIGIN && getReturnRequest(url) !== null;
      expect(writes).toEqual(valid ? [] : [entry]);
      expect(scripts).toEqual(valid ? [{ src: "/higgins-mc-app/mc-return.js", defer: true }] : []);
      expect(template.remove).toHaveBeenCalledTimes(1);
    }
  });
  it("bundled helper has no storage, logging, runtime CDN, demo credentials or old app import", () => {
    const source = readFileSync(resolve(__dirname, "../lib/mc-rp-return.ts"), "utf8");
    const bundle = readFileSync(resolve(gh, "mc-return.js"), "utf8");
    expect(bundle).not.toMatch(/localStorage|sessionStorage|indexedDB|console\.|https:\/\/cdn|import\(/);
    expect(source).toContain("credentials.create("); expect(source).toContain("credentials.get(");
    expect(bundle).not.toContain("entry-3f825f"); expect(bundle).toContain(MC_ORIGIN);
  });
});
