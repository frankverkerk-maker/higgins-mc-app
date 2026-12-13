import "dotenv/config";
import express from "express";
import { createServer } from "http";
import path from "path";
import fs from "fs";
import { fileURLToPath } from "url";
import { createExpressMiddleware } from "@trpc/server/adapters/express";
import { registerOAuthRoutes } from "./oauth";
import { registerStorageProxy } from "./storageProxy";
import { appRouter } from "../routers";
import { createContext } from "./context";
import { morningBriefScheduledHandler } from "../morning-brief-handler";
import { loadPushTokensFromDb } from "../push-service";
import { teamDirectoryHandler } from "../team-directory";
import { withWebBootShell } from "../web-boot";
import { appBrowserOrigins, browserCors } from "../browser-cors";
import { RuntimeHealth, controlledShutdown, trpcIngressBoundary, safeHttpError, safeTrpcErrorShape, spaRouteHtml } from "../server-boundary-policy";

// REMOVED: findAvailablePort caused port mismatch bugs
// Server MUST always bind to port 3000 so client can reliably connect
// If port 3000 is busy, fail loudly so you notice and fix it

const runtime = new RuntimeHealth();
let activeServer: ReturnType<typeof createServer> | undefined;
const shutdown = () => {
  if (activeServer) controlledShutdown(activeServer, code => process.exit(code));
  else process.exit(1);
};

async function startServer() {
  const app = express();
  const server = createServer(app);
  activeServer = server;
  // Apply the formatter at the existing HTTP adapter boundary, including its
  // early parser/context errors. No stack or raw internal exception is public.
  appRouter._def._config.errorFormatter = safeTrpcErrorShape;

  // Browser origins are explicit; CORS is not a substitute for MC authorization.
  app.use(browserCors(appBrowserOrigins([
    process.env.EXPO_WEB_PREVIEW_URL,
    process.env.EXPO_PACKAGER_PROXY_URL,
    process.env.EXPO_PUBLIC_API_BASE_URL,
  ], process.env.NODE_ENV !== "production")));

  app.use("/api/trpc", trpcIngressBoundary());
  // Disabled entrypoint rejects before heavy body parsing in all environments.
  app.post("/api/scheduled/morning-brief", (req, res) => morningBriefScheduledHandler(req, res));
  app.use(express.json({ limit: "50mb" }));
  app.use(express.urlencoded({ limit: "50mb", extended: true }));

  registerStorageProxy(app);
  registerOAuthRoutes(app);

  app.get("/api/health", (_req, res) => {
    const health = runtime.snapshot();
    res.status(health.ok ? 200 : 503).json(health);
  });

  // Same-origin, validated directory from MC-cloud. Keep before SPA fallback.
  app.get("/api/app/team-feed", teamDirectoryHandler);

  // ── Proxy Health Check — MC-cloud bereikbaarheid + circuit breaker status ──
  app.get("/api/proxy-health", async (_req, res) => {
    if (!runtime.snapshot().ready) {
      res.status(503).json({ error: "CC_PROCESS_UNHEALTHY", timestamp: Date.now() });
      return;
    }
    try {
      const { checkMcCloudHealth } = await import("../routers/mc-proxy");
      const health = await checkMcCloudHealth();
      const statusCode = health.mcCloudReachable ? 200 : 503;
      res.status(statusCode).json(health);
    } catch {
      res.status(503).json({ error: "MC_HEALTH_UNAVAILABLE", timestamp: Date.now() });
    }
  });

  // ── Legal pages (required by Apple App Store) ────────────────────────────
  // Apple requires a publicly reachable Privacy Policy URL for every app.
  // Served here so https://<domain>/privacy works without a separate site.
  const legalPage = (title: string, bodyHtml: string) => `<!doctype html>
<html lang="en"><head><meta charset="utf-8"/>
<meta name="viewport" content="width=device-width, initial-scale=1"/>
<title>${title} — Higgins MC</title>
<style>body{font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;max-width:760px;margin:0 auto;padding:40px 20px;line-height:1.6;color:#111;background:#fff}h1{font-size:28px}h2{font-size:19px;margin-top:28px}a{color:#0a7ea4}small{color:#666}</style>
</head><body>${bodyHtml}</body></html>`;

  app.get("/privacy", (_req, res) => {
    res.set("Content-Type", "text/html; charset=utf-8").send(
      legalPage(
        "Privacy Policy",
        `<h1>Privacy Policy</h1>
        <p><small>Last updated: ${new Date().toISOString().slice(0, 10)}</small></p>
        <p>Higgins Mission Control (“Higgins MC”, “the app”) is a private, personal executive command center. This policy explains what data the app handles and how.</p>
        <h2>Information we process</h2>
        <p>The app processes the data you provide to operate its features: your daily briefing content, approvals, agent activity, documents you add, and chat messages with the Higgins assistant. If you enable weather, your approximate location is used solely to retrieve local weather and is not stored for any other purpose.</p>
        <h2>Push notifications</h2>
        <p>If you grant permission, the app uses push notifications to alert you to briefings and relevant updates. A device push token is used only to deliver these notifications.</p>
        <h2>How data is used</h2>
        <p>Data is used only to provide the app’s functionality to you. We do not sell your data and do not use it for third-party advertising.</p>
        <h2>Data retention &amp; deletion</h2>
        <p>You may request deletion of your account data at any time by contacting the address below. Local data stored on your device is removed when you delete the app.</p>
        <h2>Contact</h2>
        <p>For privacy questions or data deletion requests, contact: <a href="mailto:privacy@higgins-mc.app">privacy@higgins-mc.app</a></p>
        <p><a href="/terms">Terms of Use</a></p>`,
      ),
    );
  });

  app.get("/terms", (_req, res) => {
    res.set("Content-Type", "text/html; charset=utf-8").send(
      legalPage(
        "Terms of Use",
        `<h1>Terms of Use</h1>
        <p><small>Last updated: ${new Date().toISOString().slice(0, 10)}</small></p>
        <p>By using Higgins Mission Control you agree to use the app for your own lawful, personal or business purposes. The app is provided “as is” without warranties. We are not liable for decisions made based on information shown in the app.</p>
        <h2>Contact</h2>
        <p><a href="mailto:support@higgins-mc.app">support@higgins-mc.app</a></p>
        <p><a href="/privacy">Privacy Policy</a></p>`,
      ),
    );
  });

  // ── Downloadable install script for disaster recovery ──────────────────
  app.get("/api/mc/install-script", (_req, res) => {
    const scriptPath = path.resolve(
      path.dirname(fileURLToPath(import.meta.url)),
      "../../mc-implementation/install_agent_edition_cloud.sh"
    );
    if (fs.existsSync(scriptPath)) {
      res.set("Content-Type", "text/plain; charset=utf-8");
      res.set("Content-Disposition", 'attachment; filename="install_agent_edition_cloud_v2.sh"');
      res.send(fs.readFileSync(scriptPath, "utf-8"));
    } else {
      res.status(404).json({ error: "Install script not found" });
    }
  });

  app.use(
    "/api/trpc",
    createExpressMiddleware({
      router: appRouter,
      createContext,
    }),
  );

  // ── Serve the exported Expo web app (static SPA) ─────────────────────────
  // WHY: The published domain should open the actual app UI in a browser, not
  // a 404. `pnpm build:web` exports the web bundle to dist/web. We serve it
  // here AFTER all /api, /privacy, /terms routes so those keep working, and
  // add a catch-all fallback to index.html for client-side routing.
  const __dirname = path.dirname(fileURLToPath(import.meta.url));
  // dist/index.js (bundled server) sits next to dist/web after build
  const webDirCandidates = [
    path.resolve(__dirname, "web"),
    path.resolve(__dirname, "../web"),
    path.resolve(process.cwd(), "dist/web"),
  ];
  const webDir = webDirCandidates.find((d) => fs.existsSync(path.join(d, "index.html")));

  if (webDir) {
    console.log(`[web] serving static web app from ${webDir}`);

    // ── Inject iOS "Add to Home Screen" icon + PWA meta tags ───────────────
    // WHY: Expo's exported index.html only has a small <link rel="icon"> for the
    // browser tab. iOS Safari uses <link rel="apple-touch-icon"> for the Home
    // Screen icon; without it Safari falls back to a screenshot of the page.
    // We inject the Higgins logo (served from public/ -> dist/web) so the Home
    // Screen shortcut shows the real app icon. Tags are added once into <head>.
    const HEAD_INJECT = [
      '<link rel="apple-touch-icon" href="/apple-touch-icon.png" />',
      '<link rel="apple-touch-icon" sizes="180x180" href="/apple-touch-icon.png" />',
      '<link rel="icon" type="image/png" sizes="192x192" href="/icon-192.png" />',
      '<link rel="icon" type="image/png" sizes="512x512" href="/icon-512.png" />',
      '<meta name="apple-mobile-web-app-capable" content="yes" />',
      '<meta name="apple-mobile-web-app-status-bar-style" content="black-translucent" />',
      '<meta name="apple-mobile-web-app-title" content="Higgins MC" />',
      '<meta name="theme-color" content="#0b1416" />',
      '<link rel="manifest" href="/manifest.webmanifest" />',
    ].join("");

    const htmlCache = new Map<string, string>();
    const readHtmlWithIcons = (filePath: string): string => {
      const cached = htmlCache.get(filePath);
      if (cached) return cached;
      let html = fs.readFileSync(filePath, "utf8");
      if (!html.includes("apple-touch-icon")) {
        html = html.replace(/<\/head>/i, `${HEAD_INJECT}</head>`);
      }
      html = withWebBootShell(html);
      htmlCache.set(filePath, html);
      return html;
    };
    const sendHtml = (res: express.Response, filePath: string) => {
      res.type("html").send(readHtmlWithIcons(filePath));
    };

    // Serve a minimal web manifest so iOS/Android recognise it as an app.
    app.get("/manifest.webmanifest", (_req, res) => {
      res.type("application/manifest+json").send(
        JSON.stringify({
          name: "Higgins MC",
          short_name: "Higgins MC",
          start_url: "/",
          display: "standalone",
          background_color: "#0b1416",
          theme_color: "#0b1416",
          icons: [
            { src: "/icon-192.png", sizes: "192x192", type: "image/png" },
            { src: "/icon-512.png", sizes: "512x512", type: "image/png" },
          ],
        }),
      );
    });

    // index: false -> do NOT let static middleware auto-serve index.html for "/",
    // otherwise the raw (icon-less) HTML would be returned before our injector.
    app.use(express.static(webDir, { index: false }));
    // Explicit root: serve the injected HTML.
    app.get("/", (_req, res) => sendHtml(res, path.join(webDir, "index.html")));
    // SPA fallback: any non-API GET returns index.html so Expo Router handles it
    app.get("*", (req, res, next) => {
      if (req.method !== "GET") return next();
      if (req.path.startsWith("/api")) return next();
      // Serve the route's own static html if it exists (Expo exports per-route html)
      const routeHtml = spaRouteHtml(webDir, req.path);
      if (!routeHtml) return res.status(400).json({ error: "REQUEST_PATH_INVALID" });
      if (req.path !== "/" && fs.existsSync(routeHtml)) {
        return sendHtml(res, routeHtml);
      }
      return sendHtml(res, path.join(webDir, "index.html"));
    });
  } else {
    console.warn("[web] no exported web app found (dist/web/index.html missing) — root will 404 until `pnpm build:web` runs");
  }

  // ── Initialize push token cache from database ─────────────────────────────────
  loadPushTokensFromDb().catch(() => console.error("[push] token cache unavailable"));
  // MC proxy owns execution/status. No dormant local provider watcher starts.
  app.use(safeHttpError);

  const port = parseInt(process.env.PORT || "3000");

  server.listen(port, () => {
    runtime.markReady();
    console.log(`[api] server listening on port ${port}`);
  });

  server.on("error", () => runtime.fail("startup_failed", shutdown));
}

// Fail readiness immediately; the existing process manager owns recovery.
// Never continue serving a green healthcheck after an uncaught exception.
process.on("unhandledRejection", () => runtime.fail("unhandled_rejection", shutdown));
process.on("uncaughtException", () => runtime.fail("uncaught_exception", shutdown));

startServer().catch(() => runtime.fail("startup_failed", shutdown));
