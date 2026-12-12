import type { RequestHandler } from "express";

export function browserCors(allowedOrigins: readonly string[]): RequestHandler {
  const allowed = new Set(allowedOrigins);
  return (req, res, next) => {
    const origin = req.headers.origin;
    if (origin && !allowed.has(origin)) {
      res.status(403).json({ error: "BROWSER_ORIGIN_NOT_ALLOWED" });
      return;
    }
    if (origin) {
      res.setHeader("Access-Control-Allow-Origin", origin);
      res.vary("Origin");
      res.setHeader("Access-Control-Allow-Credentials", "true");
    }
    res.setHeader("Access-Control-Allow-Methods", "GET, POST, PUT, DELETE, OPTIONS");
    res.setHeader("Access-Control-Allow-Headers", "Origin, X-Requested-With, Content-Type, Accept, Authorization, X-Higgins-Device-Session");
    if (req.method === "OPTIONS") { res.sendStatus(204); return; }
    next();
  };
}

export function appBrowserOrigins(publicPreviewUrls: readonly (string | undefined)[], development: boolean): string[] {
  const origins = new Set([
    "https://higginsmc-fzaggof9.manus.space",
    "https://higgins-dash-bbdpujw2.manus.space",
    "https://frankverkerk-maker.github.io",
  ]);
  for (const value of publicPreviewUrls) {
    if (!value) continue;
    try {
      const url = new URL(value);
      if (url.protocol === "https:" && !url.username && !url.password) origins.add(url.origin);
    } catch { /* Invalid public preview configuration grants no access. */ }
  }
  if (development) {
    for (const host of ["localhost", "127.0.0.1"]) {
      for (const port of [3000, 8081]) origins.add(`http://${host}:${port}`);
    }
  }
  return [...origins];
}
