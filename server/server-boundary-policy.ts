import path from "node:path";
import type { RequestHandler, ErrorRequestHandler } from "express";
import type { TRPCError, TRPCDefaultErrorShape } from "@trpc/server";

// Preserve the existing 50 MB media ingress. No speculative audio ceiling.
export const MAX_PROXY_BYTES = 50 * 1024 * 1024;
// Status is a small identity proof, not a media payload. Match the existing
// public directory's 1 MB response budget; MC retains scope/owner authority.
export const MAX_STATUS_BYTES = 1_000_000;
// Existing legacy concurrency budget (50) and PDF selection budget (10).
export const MAX_PROXY_CONCURRENCY = 50;
export const MAX_TRPC_BATCH = 10;
export const MAX_PDF_BYTES = 10 * 1024 * 1024;

export function spaRouteHtml(webRoot: string, rawPath: string): string | null {
  let decoded: string;
  try { decoded = decodeURIComponent(rawPath); } catch { return null; }
  if (!decoded.startsWith("/") || /[\\\x00-\x1f]/.test(decoded)
      || decoded.split("/").some(segment => segment === "." || segment === "..")) return null;
  const root = path.resolve(webRoot);
  const candidate = path.resolve(root, decoded.replace(/^\/+/, ""), "index.html");
  const relative = path.relative(root, candidate);
  return relative && !relative.startsWith(`..${path.sep}`) && relative !== ".." && !path.isAbsolute(relative) ? candidate : null;
}

export async function readBoundedJson(response: Response, maxBytes: number): Promise<unknown> {
  const length = Number(response.headers.get("content-length") ?? 0);
  if (!Number.isFinite(length) || length < 0 || length > maxBytes) {
    await response.body?.cancel().catch(() => {});
    throw new Error("UPSTREAM_BODY_INVALID");
  }
  const reader = response.body?.getReader();
  if (!reader) throw new Error("UPSTREAM_BODY_INVALID");
  const chunks: Uint8Array[] = [];
  let bytes = 0;
  try {
    while (true) {
      const part = await reader.read();
      if (part.done) break;
      bytes += part.value.byteLength;
      if (bytes > maxBytes) throw new Error("UPSTREAM_BODY_INVALID");
      chunks.push(part.value);
    }
  } catch {
    await reader.cancel().catch(() => {});
    throw new Error("UPSTREAM_BODY_INVALID");
  } finally { reader.releaseLock(); }
  const body = new Uint8Array(bytes);
  let offset = 0;
  for (const chunk of chunks) { body.set(chunk, offset); offset += chunk.byteLength; }
  return JSON.parse(new TextDecoder().decode(body));
}

/** Reserve before parsing and reject a batch before any handler runs. */
export function trpcIngressBoundary(): RequestHandler {
  let active = 0;
  return (req, res, next) => {
    const paths = req.path.slice(1).split(",");
    if (paths.length > MAX_TRPC_BATCH) { res.status(413).json({ error: "TRPC_BATCH_LIMIT" }); return; }
    if (Number(req.headers["content-length"] ?? 0) > MAX_PROXY_BYTES) { res.status(413).json({ error: "REQUEST_TOO_LARGE" }); return; }
    if (active >= MAX_PROXY_CONCURRENCY) { res.status(429).json({ error: "REQUEST_CAPACITY_EXCEEDED" }); return; }
    active++;
    let released = false;
    const release = () => { if (!released) { released = true; active--; } };
    res.once("finish", release); res.once("close", release);
    next();
  };
}

export const safeHttpError: ErrorRequestHandler = (error, _req, res, _next) => {
  if (res.headersSent) { res.end(); return; }
  const status = error?.type === "entity.too.large" ? 413 : error instanceof SyntaxError ? 400 : 500;
  res.status(status).json({ error: status === 413 ? "REQUEST_TOO_LARGE" : status === 400 ? "REQUEST_INVALID" : "REQUEST_FAILED" });
};

export function safeTrpcErrorShape({ error, shape }: { error: TRPCError; shape: TRPCDefaultErrorShape }): TRPCDefaultErrorShape {
  const { stack: _stack, ...data } = shape.data;
  const publicCode = new Set([
    "MC_CLOUD_UNAVAILABLE", "MC_DEVICE_SESSION_REQUIRED", "MC_DEVICE_SESSION_FORBIDDEN",
    "MC_REQUEST_REJECTED", "MC_REQUEST_CAPACITY_EXCEEDED", "MC_REQUEST_TOO_LARGE",
    "LEGACY_LOCAL_EXECUTION_DISABLED",
  ]).has(error.message) && error.code !== "INTERNAL_SERVER_ERROR";
  return { ...shape, message: publicCode ? error.message : error.code === "INTERNAL_SERVER_ERROR" ? "REQUEST_FAILED" : error.code, data };
}

export class RuntimeHealth {
  private state: "starting" | "ready" | "failed" = "starting";
  private stopping = false;
  markReady() { if (this.state !== "failed") this.state = "ready"; }
  snapshot() { return { ok: this.state === "ready", live: this.state !== "failed", ready: this.state === "ready", timestamp: Date.now() }; }
  fail(category: "uncaught_exception" | "unhandled_rejection" | "startup_failed", shutdown: () => void) {
    this.state = "failed";
    if (this.stopping) return;
    this.stopping = true;
    console.error("[api] process unhealthy", { category });
    shutdown();
  }
}

/** Injected process/server boundaries allow pure fixture tests, never a real kill. */
export function controlledShutdown(server: { close: (done: () => void) => unknown }, exit: (code: number) => void): void {
  let exited = false;
  const finish = () => { if (!exited) { exited = true; exit(1); } };
  const deadline = globalThis.setTimeout(finish, 5_000);
  (deadline as unknown as { unref?: () => void }).unref?.();
  try { server.close(() => { globalThis.clearTimeout(deadline); finish(); }); }
  catch { globalThis.clearTimeout(deadline); finish(); }
}
