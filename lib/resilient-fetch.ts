const TIMEOUT_MS = 15_000;
const RETRYABLE_STATUS = new Set([502, 503, 504]);

function abortReason(signal: AbortSignal): unknown {
  if (signal.reason !== undefined) return signal.reason;
  const error = new Error("Request aborted");
  error.name = "AbortError";
  return error;
}

function backoff(ms: number, signal?: AbortSignal | null): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) { reject(abortReason(signal)); return; }
    const onAbort = () => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
      reject(abortReason(signal!));
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

/**
 * Replay only standalone GET/HEAD requests after a transient HTTP/network failure.
 * POSTs (including tRPC mutations), other methods and batches are sent once:
 * a lost response is not evidence that the server did not perform the action.
 * Each attempt keeps the existing 15s timeout; caller cancellation always wins.
 * This module deliberately has no React Native/runtime imports.
 */
export async function resilientFetch(
  url: RequestInfo | URL,
  options?: RequestInit,
  maxRetries = 3,
): Promise<Response> {
  const request = typeof Request !== "undefined" && url instanceof Request ? url : undefined;
  const method = (options?.method ?? request?.method ?? "GET").toUpperCase();
  const address = request?.url ?? String(url);
  // tRPC's batch=1 can represent a single item today and multiple operations later.
  // Do not replay either form, even when the transport happens to use GET.
  const isBatch = /[?&]batch(?:=|&|$)/i.test(address)
    || address.split("?")[0].includes(",");
  const retries = (method === "GET" || method === "HEAD") && !isBatch
    ? Math.max(0, Math.floor(Number.isFinite(maxRetries) ? maxRetries : 3)) : 0;
  const callerSignal = options?.signal ?? request?.signal;

  for (let attempt = 0; ; attempt++) {
    if (callerSignal?.aborted) throw abortReason(callerSignal);
    const controller = new AbortController();
    const onAbort = () => controller.abort(abortReason(callerSignal!));
    callerSignal?.addEventListener("abort", onAbort, { once: true });
    const timeoutId = setTimeout(() => controller.abort(), TIMEOUT_MS);
    let response: Response | undefined;
    let failure: unknown;
    try {
      response = await fetch(url, { ...options, credentials: "include", signal: controller.signal });
    } catch (error) {
      failure = error;
    } finally {
      clearTimeout(timeoutId);
      callerSignal?.removeEventListener("abort", onAbort);
    }
    if (callerSignal?.aborted) throw abortReason(callerSignal);
    if (response && (!RETRYABLE_STATUS.has(response.status) || attempt >= retries)) return response;
    if (!response && attempt >= retries) {
      throw failure instanceof Error ? failure : new Error("Network request failed");
    }
    // Release an unused transient response before another attempt.
    if (response?.body) void response.body.cancel().catch(() => {});
    await backoff(Math.min(500 * 2 ** attempt, 4000), callerSignal);
  }
}
