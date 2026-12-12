import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { parse as parseCookie } from "cookie";
import type { Request, Response } from "express";

const TTL = 10 * 60_000;
const MAX_PENDING = 2048;
const PUBLISHED_CC = "https://higginsmc-fzaggof9.manus.space";
export const NATIVE_CALLBACK = "manushigginsmcapp://oauth/callback";
type Transaction = { state: string; platform: "web" | "native"; redirectUri: string; returnTo: string; verifierHash: Buffer; expiresAt: number; consumed?: boolean; cancelled?: boolean };
// Single-process, bounded, fail-closed storage: restart/another replica cannot redeem.
const pending = new Map<string, Transaction>();
const digest = (value: string) => createHash("sha256").update(value).digest();
function sameSecret(value: string, expected: Buffer) { return timingSafeEqual(digest(value), expected); }
function configuredOrigin(value: string | undefined) {
  if (!value) return undefined;
  try {
    const url = new URL(value);
    if (url.username || url.password || url.search || url.hash || (url.pathname !== "/" && url.pathname !== "")) return undefined;
    if (url.protocol === "https:" || (process.env.NODE_ENV !== "production" && url.protocol === "http:" && ["localhost", "127.0.0.1"].includes(url.hostname))) return url.origin;
  } catch { /* Invalid config grants no origin. */ }
}
export function callbackContext(req: Request) {
  const allowed = new Set([PUBLISHED_CC]);
  const development = process.env.NODE_ENV !== "production";
  const apiOrigin = configuredOrigin(process.env.EXPO_PUBLIC_API_BASE_URL);
  const preview = configuredOrigin(process.env.EXPO_WEB_PREVIEW_URL) ?? configuredOrigin(process.env.EXPO_PACKAGER_PROXY_URL);
  if (development) {
    if (apiOrigin) allowed.add(apiOrigin);
    if (preview) allowed.add(preview);
    allowed.add("http://localhost:3000"); allowed.add("http://localhost:8081");
    allowed.add("http://127.0.0.1:3000"); allowed.add("http://127.0.0.1:8081");
  }
  // Host is validated against exact CC/configured origins; forwarded Host is ignored.
  const host = req.get("host");
  const origin = [...allowed].find(value => new URL(value).host === host);
  if (!origin) throw new Error("CC_OAUTH_INVALID_ORIGIN");
  const caller = req.get("origin");
  if (caller && !allowed.has(caller)) throw new Error("CC_OAUTH_INVALID_ORIGIN");
  if (req.get("sec-fetch-site") === "cross-site" && req.path === "/api/oauth/start") throw new Error("CC_OAUTH_CROSS_SITE_START");
  return { origin, redirectUri: `${origin}/api/oauth/callback`, returnTo: development && origin === apiOrigin && preview ? `${preview}/` : `${origin}/` };
}
function cookieOptions(origin: string) {
  return { httpOnly: true, secure: origin.startsWith("https:"), sameSite: "lax" as const, path: "/" };
}
function cookieName(origin: string) { return origin.startsWith("https:") ? "__Host-cc_oauth" : "cc_oauth"; }
export function browserVerifier(req: Request, origin: string): string {
  try { return parseCookie(req.headers.cookie ?? "")[cookieName(origin)] ?? ""; }
  catch { return ""; }
}
export function clearBrowserTransaction(req: Request, res: Response, origin: string, revoke = true) {
  const verifier = browserVerifier(req, origin);
  for (const [nonce, value] of pending) {
    if (revoke && value.platform === "web" && sameSecret(verifier, value.verifierHash)) {
      value.cancelled = true;
      pending.delete(nonce);
    }
  }
  res.clearCookie(cookieName(origin), cookieOptions(origin));
}
export function issueTransaction(platform: "web" | "native", redirectUri: string, returnTo: string) {
  const now = Date.now();
  for (const [nonce, value] of pending) if (value.expiresAt <= now) pending.delete(nonce);
  if (pending.size >= MAX_PENDING) throw new Error("CC_OAUTH_BUSY");
  const nonce = randomBytes(32).toString("base64url");
  const verifier = randomBytes(32).toString("base64url");
  const state = Buffer.from(JSON.stringify({ redirectUri, nonce })).toString("base64");
  const expiresAt = now + TTL;
  pending.set(nonce, { state, platform, redirectUri, returnTo, verifierHash: digest(verifier), expiresAt });
  return { state, verifier, expiresAt };
}
export function setBrowserTransaction(res: Response, origin: string, verifier: string) {
  res.cookie(cookieName(origin), verifier, { ...cookieOptions(origin), maxAge: TTL });
}
export function consumeTransaction(state: string, verifier: string, platform: "web" | "native", redirectUri: string) {
  if (!state || state.length > 2048 || !/^[A-Za-z0-9_-]{43}$/.test(verifier)) throw new Error("CC_OAUTH_UNBOUND");
  let decoded: { nonce?: unknown; redirectUri?: unknown };
  try { decoded = JSON.parse(Buffer.from(state, "base64").toString("utf8")); }
  catch { throw new Error("CC_OAUTH_UNBOUND"); }
  if (!decoded || typeof decoded.nonce !== "string") throw new Error("CC_OAUTH_UNBOUND");
  const transaction = pending.get(decoded.nonce);
  if (!transaction || transaction.consumed || transaction.cancelled || transaction.expiresAt <= Date.now() || transaction.state !== state || transaction.platform !== platform || transaction.redirectUri !== redirectUri || !sameSecret(verifier, transaction.verifierHash)) throw new Error("CC_OAUTH_UNBOUND");
  // Consume synchronously BEFORE the first provider/DB await, including failures.
  // Retain the bounded web tombstone until completion/expiry so logout can also
  // cancel an exchange already awaiting the provider. Never permit redemption twice.
  transaction.consumed = true;
  if (platform === "native") pending.delete(decoded.nonce);
  return transaction;
}
