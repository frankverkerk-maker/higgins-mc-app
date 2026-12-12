import { describe, expect, it, vi } from "vitest";
import type { Request, Response, NextFunction } from "express";
import { appBrowserOrigins, browserCors } from "../server/browser-cors";

function invoke(origin: string | undefined, method = "POST") {
  const req = { headers: { origin }, method } as Request;
  const headers: Record<string, string> = {};
  const res = {
    setHeader: vi.fn((key: string, value: string) => { headers[key] = value; }),
    vary: vi.fn(), status: vi.fn().mockReturnThis(), json: vi.fn(), sendStatus: vi.fn(),
  };
  const next = vi.fn();
  browserCors(["https://higginsmc-fzaggof9.manus.space"])(req, res as unknown as Response, next as NextFunction);
  return { res, headers, next };
}

describe("browser origin boundary", () => {
  it("permits the exact existing app origin and explicit device header", () => {
    const r = invoke("https://higginsmc-fzaggof9.manus.space");
    expect(r.next).toHaveBeenCalledTimes(1);
    expect(r.headers["Access-Control-Allow-Origin"]).toBe("https://higginsmc-fzaggof9.manus.space");
    expect(r.headers["Access-Control-Allow-Headers"]).toContain("X-Higgins-Device-Session");
    expect(r.res.vary).toHaveBeenCalledWith("Origin");
  });
  it.each(["https://untrusted.invalid", "null", "https://higginsmc-fzaggof9.manus.space.untrusted.invalid"])("rejects unapproved browser origin %s before the handler", origin => {
    const r = invoke(origin);
    expect(r.res.status).toHaveBeenCalledWith(403);
    expect(r.next).not.toHaveBeenCalled();
    expect(r.headers).not.toHaveProperty("Access-Control-Allow-Origin");
  });
  it("allows origin-less native requests without manufacturing browser credentials", () => {
    const r = invoke(undefined);
    expect(r.next).toHaveBeenCalledTimes(1);
    expect(r.headers).not.toHaveProperty("Access-Control-Allow-Origin");
    expect(r.headers).not.toHaveProperty("Access-Control-Allow-Credentials");
  });
  it("handles trusted preflight without executing the application", () => {
    const r = invoke("https://higginsmc-fzaggof9.manus.space", "OPTIONS");
    expect(r.res.sendStatus).toHaveBeenCalledWith(204);
    expect(r.next).not.toHaveBeenCalled();
  });
  it("uses only explicitly configured HTTPS preview origins, never host suffix wildcards", () => {
    const origins = appBrowserOrigins(["https://preview.manus.computer/path", "http://untrusted.invalid", "https://name:secret@invalid.example", "not a URL"], false);
    expect(origins).toContain("https://preview.manus.computer");
    expect(origins).not.toContain("http://untrusted.invalid");
    expect(origins).not.toContain("https://invalid.example");
    expect(origins.some(x => x.includes("localhost"))).toBe(false);
    expect(appBrowserOrigins([], true)).toContain("http://127.0.0.1:8081");
  });
});
