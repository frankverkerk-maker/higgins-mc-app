/** Additive MC return RP bridge. No application auth/cache/session dependencies.
 * Browser dependency approach: native WebAuthn + canonical base64url conversion,
 * equivalent JSON response fields to @simplewebauthn/browser 13.3.0. No CDN/package.
 * Secrets remain in this closure and effect bodies; never URL/storage/log/DOM.
 */
export const MC_ORIGIN = "https://higgins-dash-bbdpujw2.manus.space";
export const RP_ORIGIN = "https://frankverkerk-maker.github.io";
export const RP_ID = "frankverkerk-maker.github.io";
export const REQUEST_ID_PATTERN = /^[A-Za-z0-9_-]{16,128}$/;
const TRANSACTION_MS = 300_000;
const RETURN_MS = 60_000;
type JsonObject = Record<string, unknown>;
export type Phase = "registration" | "authentication";
export type SafeError = "PASSKEY_CANCELLED" | "RETURN_FAILED";
export type View = { status: "waiting" | "loading" | "ready" | "working" | "complete" | "error"; phase?: Phase; error?: SafeError };
export type Options = { phase: Phase; options: JsonObject };
export type Opener = { readonly closed?: boolean; postMessage(message: unknown, targetOrigin: string): void };
export type Message = { origin: string; source: unknown; data: unknown };
export type Ports = {
  opener: Opener;
  fetch: typeof fetch;
  credentials: Pick<CredentialsContainer, "create" | "get">;
  view(view: View): void;
  now?: () => number;
};

function object(value: unknown): value is JsonObject {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}
function keys(value: JsonObject, allowed: string[]): boolean {
  return Object.keys(value).every(key => allowed.includes(key));
}
function opaque(value: unknown, min: number, max: number): value is string {
  return typeof value === "string" && value.length >= min && value.length <= max && /^[A-Za-z0-9_-]+$/.test(value);
}
function fail(): never { throw new Error("RETURN_FAILED"); }

/** Only the public ID is accepted; duplicates, fragments and other query keys fail closed. */
export function getReturnRequest(url: string): string | null {
  try {
    const parsed = new URL(url);
    const entries = [...parsed.searchParams.entries()];
    if (parsed.hash || entries.length !== 1 || entries[0][0] !== "mcReturnRequest") return null;
    return REQUEST_ID_PATTERN.test(entries[0][1]) ? entries[0][1] : null;
  } catch { return null; }
}

export function toBase64url(value: ArrayBuffer | ArrayBufferView): string {
  const bytes = ArrayBuffer.isView(value)
    ? new Uint8Array(value.buffer, value.byteOffset, value.byteLength)
    : new Uint8Array(value);
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
export function fromBase64url(value: unknown, min = 1, max = 1024): ArrayBuffer {
  if (!opaque(value, 1, Math.ceil(max * 4 / 3)) || value.length % 4 === 1) fail();
  let binary: string;
  try { binary = atob(value.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - value.length % 4) % 4)); }
  catch { return fail(); }
  const bytes = Uint8Array.from(binary, char => char.charCodeAt(0));
  if (bytes.length < min || bytes.length > max || toBase64url(bytes) !== value) fail();
  return bytes.buffer;
}
function descriptors(value: unknown): PublicKeyCredentialDescriptor[] | undefined {
  if (value === undefined) return undefined;
  if (!Array.isArray(value) || value.length > 128) fail();
  return value.map(item => {
    if (!object(item) || item.type !== "public-key") fail();
    if (item.transports !== undefined && (!Array.isArray(item.transports) || item.transports.some(t =>
      !["usb", "nfc", "ble", "internal", "hybrid", "smart-card"].includes(String(t))))) fail();
    return { ...item, type: "public-key", id: fromBase64url(item.id) } as PublicKeyCredentialDescriptor;
  });
}
function timeout(value: unknown): void {
  if (value !== undefined && (typeof value !== "number" || !Number.isFinite(value) || value <= 0 || value > TRANSACTION_MS)) fail();
}
/** Validate the exact RP boundary before any native credential call. Never lower UV. */
export function prepareOptions(phase: Phase, options: JsonObject): PublicKeyCredentialCreationOptions | PublicKeyCredentialRequestOptions {
  const challenge = fromBase64url(options.challenge, 16);
  timeout(options.timeout);
  if (phase === "registration") {
    if (!object(options.rp) || options.rp.id !== RP_ID || typeof options.rp.name !== "string" || !options.rp.name) fail();
    if (!object(options.user) || typeof options.user.name !== "string" || typeof options.user.displayName !== "string") fail();
    if (!Array.isArray(options.pubKeyCredParams) || !options.pubKeyCredParams.length || options.pubKeyCredParams.some(param =>
      !object(param) || param.type !== "public-key" || !Number.isInteger(param.alg))) fail();
    if (options.authenticatorSelection !== undefined && !object(options.authenticatorSelection)) fail();
    const selection = (options.authenticatorSelection ?? {}) as JsonObject;
    if (selection.userVerification !== undefined && selection.userVerification !== "required") fail();
    return {
      ...options, challenge,
      rp: { ...options.rp, id: RP_ID, name: options.rp.name },
      user: { ...options.user, name: options.user.name, displayName: options.user.displayName, id: fromBase64url(options.user.id, 1, 64) },
      pubKeyCredParams: options.pubKeyCredParams as PublicKeyCredentialParameters[],
      excludeCredentials: descriptors(options.excludeCredentials),
      authenticatorSelection: { ...selection, userVerification: "required" },
    } as PublicKeyCredentialCreationOptions;
  }
  if (options.rpId !== RP_ID || (options.userVerification !== undefined && options.userVerification !== "required")) fail();
  return { ...options, challenge, rpId: RP_ID, userVerification: "required", allowCredentials: descriptors(options.allowCredentials) } as PublicKeyCredentialRequestOptions;
}
function bytes(value: unknown): ArrayBuffer {
  if (!(value instanceof ArrayBuffer) || value.byteLength === 0) fail();
  return value;
}
/** Real navigator.create/get; only the external credential boundary is injectable for tests. */
export async function performWebAuthn(phase: Phase, options: JsonObject, credentials: Ports["credentials"], signal: AbortSignal): Promise<JsonObject> {
  const publicKey = prepareOptions(phase, options);
  const credential = (phase === "registration"
    ? await credentials.create({ publicKey: publicKey as PublicKeyCredentialCreationOptions, signal })
    : await credentials.get({ publicKey: publicKey as PublicKeyCredentialRequestOptions, signal })) as PublicKeyCredential | null;
  if (signal.aborted || !credential || credential.type !== "public-key" || !credential.id || toBase64url(bytes(credential.rawId)) !== credential.id) fail();
  const base: JsonObject = {
    id: credential.id, rawId: toBase64url(credential.rawId), type: "public-key",
    clientExtensionResults: credential.getClientExtensionResults(),
  };
  if (credential.authenticatorAttachment) base.authenticatorAttachment = credential.authenticatorAttachment;
  if (phase === "registration") {
    const response = credential.response as AuthenticatorAttestationResponse;
    const result: JsonObject = {
      clientDataJSON: toBase64url(bytes(response.clientDataJSON)),
      attestationObject: toBase64url(bytes(response.attestationObject)),
      transports: typeof response.getTransports === "function" ? response.getTransports() : [],
    };
    if (typeof response.getAuthenticatorData === "function") result.authenticatorData = toBase64url(bytes(response.getAuthenticatorData()));
    if (typeof response.getPublicKeyAlgorithm === "function") result.publicKeyAlgorithm = response.getPublicKeyAlgorithm();
    if (typeof response.getPublicKey === "function") {
      const publicKeyBytes = response.getPublicKey();
      if (publicKeyBytes) result.publicKey = toBase64url(bytes(publicKeyBytes));
    }
    base.response = result;
  } else {
    const response = credential.response as AuthenticatorAssertionResponse;
    base.response = {
      clientDataJSON: toBase64url(bytes(response.clientDataJSON)),
      authenticatorData: toBase64url(bytes(response.authenticatorData)),
      signature: toBase64url(bytes(response.signature)),
      ...(response.userHandle ? { userHandle: toBase64url(response.userHandle) } : {}),
    };
  }
  return base;
}
function parseOptions(value: unknown): Options {
  if (!object(value) || !keys(value, ["phase", "options"]) ||
    (value.phase !== "registration" && value.phase !== "authentication") || !object(value.options)) fail();
  prepareOptions(value.phase, value.options);
  return { phase: value.phase, options: value.options };
}

/** Single-use state machine: no HTTP/credential replay; each new phase waits for a click. */
export function createReturnController(requestId: string, ports: Ports) {
  if (!REQUEST_ID_PATTERN.test(requestId)) fail();
  const now = ports.now ?? Date.now;
  const deadline = now() + TRANSACTION_MS;
  const abort = new AbortController();
  let alive = true;
  let started = false;
  let status: View["status"] = "waiting";
  let grant: string | undefined;
  let pending: Options | undefined;
  let notified = false;
  const timer = setTimeout(() => failure("RETURN_FAILED"), TRANSACTION_MS);
  function current(): boolean { return alive && !ports.opener.closed && now() < deadline && !abort.signal.aborted; }
  function render(view: View): void {
    if (!alive) return;
    status = view.status;
    ports.view(view);
  }
  function send(message: JsonObject): void {
    if (!alive || ports.opener.closed) return;
    ports.opener.postMessage(message, MC_ORIGIN);
  }
  function failure(error: SafeError): void {
    if (!alive || status === "complete" || status === "error") return;
    grant = undefined;
    pending = undefined;
    abort.abort();
    clearTimeout(timer);
    render({ status: "error", error });
    if (!notified) {
      notified = true;
      try { send({ type: "higgins.mc.return.rp-error", requestId, error }); } catch { /* Safe UI, never expose exception. */ }
    }
  }
  async function post(path: "options" | "verify", payload: JsonObject): Promise<unknown> {
    if (!current() || !grant) fail();
    const response = await ports.fetch(`${MC_ORIGIN}/api/device/return/rp/${path}`, {
      method: "POST", credentials: "omit", mode: "cors", redirect: "error", cache: "no-store", referrerPolicy: "no-referrer",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      signal: abort.signal, body: JSON.stringify({ requestId, grant, ...payload }),
    });
    if (!current()) fail();
    if (!response.ok || response.redirected || response.headers.get("content-type")?.split(";", 1)[0].trim().toLowerCase() !== "application/json") fail();
    const text = await response.text();
    if (!current() || text.length > 100_000) fail();
    try { return JSON.parse(text); } catch { return fail(); }
  }
  async function receive(event: Message): Promise<void> {
    if (!started || !current() || status !== "waiting" || event.origin !== MC_ORIGIN || event.source !== ports.opener) return;
    const data = event.data;
    if (!object(data) || !keys(data, ["type", "requestId", "grant"]) || data.type !== "higgins.mc.return.rp-start" ||
      data.requestId !== requestId || !opaque(data.grant, 16, 2048)) return;
    grant = data.grant;
    render({ status: "loading" });
    try {
      const result = await post("options", {});
      if (!current()) { if (alive) failure("RETURN_FAILED"); return; }
      pending = parseOptions(result);
      render({ status: "ready", phase: pending.phase });
    } catch { if (alive) failure("RETURN_FAILED"); }
  }
  async function confirm(): Promise<void> {
    if (!current() || status !== "ready" || !pending) return;
    const step = pending;
    pending = undefined; // consume before calling any asynchronous external boundary
    render({ status: "working", phase: step.phase });
    try {
      const response = await performWebAuthn(step.phase, step.options, ports.credentials, abort.signal);
      if (!current()) { if (alive) failure("RETURN_FAILED"); return; }
      const result = await post("verify", { phase: step.phase, response });
      if (!current()) { if (alive) failure("RETURN_FAILED"); return; }
      if (step.phase === "registration") {
        const next = parseOptions(result);
        if (next.phase !== "authentication") fail();
        pending = next;
        render({ status: "ready", phase: "authentication" });
        return;
      }
      if (!object(result) || !keys(result, ["phase", "requestId", "state", "code", "expiresAt"]) ||
        result.phase !== "complete" || result.requestId !== requestId || !opaque(result.state, 32, 128) ||
        !opaque(result.code, 16, 256) || typeof result.expiresAt !== "number" || !Number.isSafeInteger(result.expiresAt) ||
        result.expiresAt <= now() || result.expiresAt > now() + RETURN_MS || result.expiresAt > deadline) fail();
      send({ type: "higgins.mc.return.rp-complete", requestId, state: result.state, code: result.code, expiresAt: result.expiresAt });
      notified = true;
      grant = undefined;
      clearTimeout(timer);
      render({ status: "complete" });
    } catch (error) {
      if (!alive) return;
      const name = object(error) ? error.name : undefined;
      failure(name === "NotAllowedError" || name === "AbortError" ? "PASSKEY_CANCELLED" : "RETURN_FAILED");
    }
  }
  function dispose(): void {
    alive = false;
    grant = undefined;
    pending = undefined;
    clearTimeout(timer);
    abort.abort();
  }
  return {
    start(): void {
      if (started || !current()) return;
      started = true;
      render({ status: "waiting" });
      try { send({ type: "higgins.mc.return.rp-ready", requestId }); } catch { failure("RETURN_FAILED"); }
    }, receive, confirm, dispose,
  };
}

const COPY = {
  nl: {
    title: "Command Center koppelen", waiting: "Wachten op de beveiligde MC-verbinding…", loading: "Passkey voorbereiden…",
    registration: "Koppelen", authentication: "Passkey bevestigen", working: "Volg de passkeybevestiging van je apparaat.",
    complete: "Bevestigd. MC rondt de koppeling af. Dit venster kan worden gesloten.",
    failed: "Koppelen is niet voltooid.", cancelled: "Passkeybevestiging geannuleerd.",
    restart: "Herstart in MC", close: "Sluit dit venster en start opnieuw vanuit het MC-venster. Er wordt niets automatisch opnieuw geprobeerd.",
    intro: "Bevestig persoonlijk met de passkey van dit apparaat.",
  },
  de: {
    title: "Command Center verbinden", waiting: "Warten auf die sichere MC-Verbindung…", loading: "Passkey wird vorbereitet…",
    registration: "Verbinden", authentication: "Passkey bestätigen", working: "Folge der Passkey-Bestätigung deines Geräts.",
    complete: "Bestätigt. MC schließt die Verbindung ab. Dieses Fenster kann geschlossen werden.",
    failed: "Verbindung nicht abgeschlossen.", cancelled: "Passkey-Bestätigung abgebrochen.",
    restart: "In MC neu starten", close: "Schließe dieses Fenster und starte im MC-Fenster neu. Kein automatischer Wiederholungsversuch.",
    intro: "Bestätige persönlich mit dem Passkey dieses Geräts.",
  },
  en: {
    title: "Connect Command Center", waiting: "Waiting for the secure MC connection…", loading: "Preparing passkey…",
    registration: "Connect", authentication: "Confirm passkey", working: "Follow your device’s passkey confirmation.",
    complete: "Confirmed. MC is completing the connection. You can close this window.",
    failed: "Connection was not completed.", cancelled: "Passkey confirmation cancelled.",
    restart: "Restart in MC", close: "Close this window and restart from the MC window. Nothing is automatically retried.",
    intro: "Confirm personally with this device’s passkey.",
  },
};

/** Called by the build's browser entry only in bridge mode. Never imports/mounts the old app. */
export function bootReturnBridge(win: Window = window): (() => void) | undefined {
  const requestId = getReturnRequest(win.location.href);
  if (!requestId || win.location.origin !== RP_ORIGIN) return undefined;
  const lang = win.navigator.language.toLowerCase().split("-")[0];
  const copy = COPY[lang === "nl" || lang === "de" ? lang : "en"];
  const doc = win.document;
  doc.documentElement.lang = lang === "nl" || lang === "de" ? lang : "en";
  doc.title = copy.title;
  const root = doc.getElementById("root");
  if (!root) return undefined;
  root.replaceChildren();
  const style = doc.createElement("style");
  style.textContent = `#root{min-height:100vh;display:grid;place-items:center;background:#0b0e13;color:#e8edf2;font-family:system-ui,-apple-system,sans-serif;padding:24px;box-sizing:border-box}.mc-return{width:100%;max-width:420px;background:#141a23;border:1px solid #283342;border-radius:18px;padding:28px;box-sizing:border-box}.mc-return h1{font-size:22px;margin:0 0 14px}.mc-return p{font-size:15px;line-height:1.55;color:#aebccc}.mc-return button{width:100%;font:inherit;font-weight:650;border:0;border-radius:10px;padding:14px;background:#00d4d4;color:#091317;cursor:pointer}.mc-return button:disabled{opacity:.45;cursor:default}.mc-return button:focus-visible{outline:3px solid #fff;outline-offset:3px}`;
  root.append(style);
  const card = doc.createElement("main");
  card.className = "mc-return";
  const title = doc.createElement("h1"); title.textContent = copy.title;
  const intro = doc.createElement("p"); intro.textContent = copy.intro;
  const status = doc.createElement("p"); status.setAttribute("role", "status"); status.setAttribute("aria-live", "polite");
  const button = doc.createElement("button"); button.type = "button"; button.disabled = true; button.textContent = copy.authentication;
  const instructions = doc.createElement("p"); instructions.hidden = true; instructions.textContent = copy.close;
  card.append(title, intro, status, button, instructions); root.append(card);
  let closeOnly = false;
  function view(value: View): void {
    button.hidden = value.status === "complete";
    button.disabled = value.status !== "ready" && value.status !== "error";
    instructions.hidden = value.status !== "error";
    closeOnly = value.status === "error";
    button.textContent = closeOnly ? copy.restart : copy[value.phase ?? "authentication"];
    status.textContent = value.status === "ready" ? copy[value.phase ?? "authentication"]
      : value.status === "error" ? (value.error === "PASSKEY_CANCELLED" ? copy.cancelled : copy.failed)
      : copy[value.status];
  }
  if (!win.opener || win.opener.closed || !win.isSecureContext || !win.navigator.credentials) {
    view({ status: "error", error: "RETURN_FAILED" });
    button.addEventListener("click", () => win.close());
    return undefined;
  }
  const opener = win.opener as Opener;
  const controller = createReturnController(requestId, {
    opener, fetch: win.fetch.bind(win), credentials: win.navigator.credentials, view,
  });
  const receive = (event: MessageEvent) => { void controller.receive(event); };
  const click = () => { if (closeOnly) { cleanup(); win.close(); } else { void controller.confirm(); } };
  const cleanup = () => {
    controller.dispose();
    win.removeEventListener("message", receive);
    win.removeEventListener("pagehide", cleanup);
    win.removeEventListener("beforeunload", cleanup);
    button.removeEventListener("click", click);
    observer.disconnect();
  };
  // Explicit unmount (including removal by other scripts) invalidates outstanding callbacks.
  const observer = new MutationObserver(() => { if (!card.isConnected || !root.isConnected) cleanup(); });
  observer.observe(doc.documentElement, { childList: true, subtree: true });
  win.addEventListener("message", receive);
  win.addEventListener("pagehide", cleanup);
  win.addEventListener("beforeunload", cleanup);
  button.addEventListener("click", click);
  controller.start();
  return cleanup;
}
