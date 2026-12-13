import { COOKIE_NAME, ONE_YEAR_MS } from "../../shared/const.js";
import type { Express, Request, Response } from "express";
import { getUserByOpenId, upsertUser } from "../db";
import { clearLegacySessionCookie, clearSessionCookies, getSessionCookieOptions } from "./cookies";
import { sdk } from "./sdk";
import { ENV } from "./env";
import { browserVerifier, callbackContext, clearBrowserTransaction, consumeTransaction, issueTransaction, NATIVE_CALLBACK, setBrowserTransaction } from "./oauth-transaction";

function getQueryParam(req: Request, key: string): string | undefined {
  const value = req.query[key];
  return typeof value === "string" ? value : undefined;
}

async function syncUser(userInfo: {
  openId?: string | null;
  name?: string | null;
  email?: string | null;
  loginMethod?: string | null;
  platform?: string | null;
}) {
  if (!userInfo.openId) {
    throw new Error("openId missing from user info");
  }

  const lastSignedIn = new Date();
  await upsertUser({
    openId: userInfo.openId,
    name: userInfo.name || null,
    email: userInfo.email ?? null,
    loginMethod: userInfo.loginMethod ?? userInfo.platform ?? null,
    lastSignedIn,
  });
  const saved = await getUserByOpenId(userInfo.openId);
  return (
    saved ?? {
      openId: userInfo.openId,
      name: userInfo.name,
      email: userInfo.email,
      loginMethod: userInfo.loginMethod ?? null,
      lastSignedIn,
    }
  );
}

function buildUserResponse(
  user:
    | Awaited<ReturnType<typeof getUserByOpenId>>
    | {
        openId: string;
        name?: string | null;
        email?: string | null;
        loginMethod?: string | null;
        lastSignedIn?: Date | null;
      },
) {
  return {
    id: (user as any)?.id ?? null,
    openId: user?.openId ?? null,
    name: user?.name ?? null,
    email: user?.email ?? null,
    loginMethod: user?.loginMethod ?? null,
    lastSignedIn: (user?.lastSignedIn ?? new Date()).toISOString(),
  };
}

export function registerOAuthRoutes(app: Express) {
  function loginUrl(state: string, redirectUri: string) {
    const portal = process.env.MANUS_OAUTH_PORTAL_URL ?? process.env.EXPO_PUBLIC_OAUTH_PORTAL_URL;
    if (!portal || !ENV.appId) throw new Error("CC_OAUTH_NOT_CONFIGURED");
    const base = new URL(portal);
    if (base.protocol !== "https:" || base.username || base.password) throw new Error("CC_OAUTH_NOT_CONFIGURED");
    const url = new URL("/app-auth", base);
    url.searchParams.set("appId", ENV.appId);
    url.searchParams.set("redirectUri", redirectUri);
    url.searchParams.set("state", state);
    url.searchParams.set("responseType", "code");
    url.searchParams.set("type", "signIn");
    return url.toString();
  }
  // Browser navigation sets the binding cookie on the SAME host as the callback.
  app.get("/api/oauth/start", (req: Request, res: Response) => {
    res.set({ "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" });
    try {
      const context = callbackContext(req);
      clearBrowserTransaction(req, res, context.origin);
      const transaction = issueTransaction("web", context.redirectUri, context.returnTo);
      const url = loginUrl(transaction.state, context.redirectUri);
      setBrowserTransaction(res, context.origin, transaction.verifier);
      res.redirect(302, url);
    } catch { res.status(400).json({ error: "OAuth start rejected" }); }
  });
  // Native verifier is returned ONLY in a no-store response, never in any URL.
  app.post("/api/oauth/start", (req: Request, res: Response) => {
    res.set({ "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" });
    try {
      callbackContext(req);
      if (req.body?.platform !== "native" || req.body?.redirectUri !== NATIVE_CALLBACK) throw new Error("CC_OAUTH_INVALID_NATIVE_CALLBACK");
      const transaction = issueTransaction("native", NATIVE_CALLBACK, "");
      res.json({ loginUrl: loginUrl(transaction.state, NATIVE_CALLBACK), state: transaction.state, verifier: transaction.verifier, expiresAt: transaction.expiresAt, redirectUri: NATIVE_CALLBACK });
    } catch { res.status(400).json({ error: "OAuth start rejected" }); }
  });
  app.get("/api/oauth/callback", async (req: Request, res: Response) => {
    res.set({ "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" });
    let returnTo: string;
    let transaction: ReturnType<typeof consumeTransaction>;
    const code = getQueryParam(req, "code");
    const state = getQueryParam(req, "state");
    try {
      const context = callbackContext(req);
      if (req.query.error !== undefined || !code || code.length > 8192 || !state) throw new Error("CC_OAUTH_INVALID_CALLBACK");
      transaction = consumeTransaction(state, browserVerifier(req, context.origin), "web", context.redirectUri);
      returnTo = transaction.returnTo;
      clearBrowserTransaction(req, res, context.origin, false);
    } catch { res.status(400).json({ error: "OAuth transaction rejected" }); return; }
    try {
      const tokenResponse = await sdk.exchangeCodeForToken(code!, state!);
      const userInfo = await sdk.getUserInfo(tokenResponse.accessToken);
      await syncUser(userInfo);
      const sessionToken = await sdk.createSessionToken(userInfo.openId!, { name: userInfo.name || "", expiresInMs: ONE_YEAR_MS });
      if (transaction.cancelled || transaction.expiresAt <= Date.now()) throw new Error("CC_OAUTH_CANCELLED");
      clearLegacySessionCookie(req, res);
      res.cookie(COOKIE_NAME, sessionToken, { ...getSessionCookieOptions(req), maxAge: ONE_YEAR_MS });
      res.redirect(302, returnTo);
    } catch {
      // Provider/DB errors may contain authorization codes or tokens. Never log.
      res.status(502).json({ error: "OAuth callback failed" });
    }
  });
  app.get("/api/oauth/mobile", (_req: Request, res: Response) => {
    res.set({ "Cache-Control": "no-store", Allow: "POST" });
    res.status(405).json({ error: "Bound POST exchange required" });
  });
  app.post("/api/oauth/mobile", async (req: Request, res: Response) => {
    res.set({ "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" });
    const { code, state, verifier } = req.body ?? {};
    try {
      callbackContext(req);
      if (req.body?.error !== undefined || typeof code !== "string" || !code || code.length > 8192 || typeof state !== "string" || typeof verifier !== "string") throw new Error("CC_OAUTH_INVALID_CALLBACK");
      consumeTransaction(state, verifier, "native", NATIVE_CALLBACK);
    } catch { res.status(400).json({ error: "OAuth transaction rejected" }); return; }
    try {
      const tokenResponse = await sdk.exchangeCodeForToken(code, state);
      const userInfo = await sdk.getUserInfo(tokenResponse.accessToken);
      const user = await syncUser(userInfo);
      const sessionToken = await sdk.createSessionToken(userInfo.openId!, { name: userInfo.name || "", expiresInMs: ONE_YEAR_MS });
      // Native sessions remain in the response body/SecureStore, not browser URLs.
      res.json({ app_session_id: sessionToken, user: buildUserResponse(user) });
    } catch { res.status(502).json({ error: "OAuth mobile exchange failed" }); }
  });

  app.post("/api/auth/logout", (req: Request, res: Response) => {
    try { clearBrowserTransaction(req, res, callbackContext(req).origin); } catch { /* No allowed browser transaction. */ }
    clearSessionCookies(req, res);
    res.json({ success: true });
  });

  // Get current authenticated user - works with both cookie (web) and Bearer token (mobile)
  app.get("/api/auth/me", async (req: Request, res: Response) => {
    try {
      const user = await sdk.authenticateRequest(req);
      res.json({ user: buildUserResponse(user) });
    } catch (error) {
      console.error("[Auth] /api/auth/me failed:", error);
      res.status(401).json({ error: "Not authenticated", user: null });
    }
  });

  // Establish session cookie from Bearer token
  // Used by iframe preview: frontend receives token via postMessage, then calls this endpoint
  // to get a proper Set-Cookie response from the backend (3000-xxx domain)
  app.post("/api/auth/session", async (req: Request, res: Response) => {
    try {
      // Authenticate using Bearer token from Authorization header
      const user = await sdk.authenticateRequest(req);

      // Get the token from the Authorization header to set as cookie
      const authHeader = req.headers.authorization || req.headers.Authorization;
      if (typeof authHeader !== "string" || !authHeader.startsWith("Bearer ")) {
        res.status(400).json({ error: "Bearer token required" });
        return;
      }
      const token = authHeader.slice("Bearer ".length).trim();

      // Set cookie for this domain (3000-xxx)
      const cookieOptions = getSessionCookieOptions(req);
      clearLegacySessionCookie(req, res);
      res.cookie(COOKIE_NAME, token, { ...cookieOptions, maxAge: ONE_YEAR_MS });

      res.json({ success: true, user: buildUserResponse(user) });
    } catch (error) {
      console.error("[Auth] /api/auth/session failed:", error);
      res.status(401).json({ error: "Invalid token" });
    }
  });
}
