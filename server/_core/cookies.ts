import type { CookieOptions, Request, Response } from "express";
import { COOKIE_NAME } from "../../shared/const.js";

const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "::1"]);

function isSecureRequest(req: Request) {
  if (req.protocol === "https") return true;
  const forwardedProto = req.headers["x-forwarded-proto"];
  if (!forwardedProto) return false;
  const protoList = Array.isArray(forwardedProto) ? forwardedProto : forwardedProto.split(",");
  return protoList.some(proto => proto.trim().toLowerCase() === "https");
}

export function getSessionCookieOptions(
  req: Request,
): Pick<CookieOptions, "httpOnly" | "path" | "sameSite" | "secure"> {
  // Published CC and preview are separate hosts, not a shared hosting account.
  return { httpOnly: true, path: "/", sameSite: "none", secure: isSecureRequest(req) };
}

/** Reproduce the FORMER scope only to expire its canonical-name cookie. */
export function clearLegacySessionCookie(req: Request, res: Response): void {
  const hostname = req.hostname;
  if (!hostname || LOCAL_HOSTS.has(hostname) || /^\d{1,3}(\.\d{1,3}){3}$/.test(hostname) || hostname.includes(":")) return;
  const parts = hostname.split(".");
  if (parts.length < 3) return;
  res.clearCookie(COOKIE_NAME, { ...getSessionCookieOptions(req), domain: "." + parts.slice(-2).join(".") });
}

export function clearSessionCookies(req: Request, res: Response): void {
  res.clearCookie(COOKIE_NAME, getSessionCookieOptions(req));
  clearLegacySessionCookie(req, res);
}
