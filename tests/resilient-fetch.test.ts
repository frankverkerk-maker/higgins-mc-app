import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resilientFetch } from "../lib/resilient-fetch";

const url = "https://fixture.invalid/api/trpc/higgins.chat";
let fetcher: ReturnType<typeof vi.fn<typeof fetch>>;
beforeEach(() => {
  vi.useFakeTimers();
  fetcher = vi.fn<typeof fetch>().mockRejectedValue(new Error("Unexpected external boundary"));
  vi.stubGlobal("fetch", fetcher);
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

async function settle<T>(promise: Promise<T>) {
  const result = promise.then(value => ({ value }), error => ({ error }));
  await vi.runAllTimersAsync();
  return result;
}

describe("resilient fetch: only safe, non-batched reads are replayed", () => {
  it.each(["POST", "PUT", "PATCH", "DELETE"])("never retries %s after 503", async method => {
    fetcher.mockResolvedValue(new Response(null, { status: 503 }));
    expect(await settle(resilientFetch(url, { method }))).toMatchObject({ value: { status: 503 } });
    expect(fetcher).toHaveBeenCalledTimes(1);
  });
  it.each(["POST", "PUT", "PATCH", "DELETE"])("never retries %s after a lost response", async method => {
    const failure = new TypeError("network fixture");
    fetcher.mockRejectedValue(failure);
    expect(await settle(resilientFetch(url, { method }))).toEqual({ error: failure });
    expect(fetcher).toHaveBeenCalledTimes(1);
  });
  it.each(["GET", "HEAD"])("recovers %s after network/502/503/504", async method => {
    fetcher.mockRejectedValueOnce(new TypeError("network fixture"))
      .mockResolvedValueOnce(new Response(null, { status: 502 }))
      .mockResolvedValueOnce(new Response(null, { status: 503 }))
      .mockResolvedValueOnce(new Response(null, { status: 504 }))
      .mockResolvedValueOnce(new Response(null, { status: 200 }));
    expect(await settle(resilientFetch(url, { method }, 4))).toMatchObject({ value: { status: 200 } });
    expect(fetcher).toHaveBeenCalledTimes(5);
  });
  it("defaults to GET and stops at the original retry limit", async () => {
    fetcher.mockRejectedValue(new TypeError("offline fixture"));
    expect(await settle(resilientFetch(url, undefined))).toHaveProperty("error");
    expect(fetcher).toHaveBeenCalledTimes(4);
  });
  it.each([400, 401, 403, 404, 429, 500])("does not retry HTTP %i", async status => {
    fetcher.mockResolvedValue(new Response(null, { status }));
    await settle(resilientFetch(url, { method: "GET" }));
    expect(fetcher).toHaveBeenCalledTimes(1);
  });
  it("never replays a GET batch", async () => {
    fetcher.mockResolvedValue(new Response(null, { status: 503 }));
    await settle(resilientFetch(`${url}?batch=1`, { method: "GET" }));
    expect(fetcher).toHaveBeenCalledTimes(1);
  });
  it("respects a Request object's POST method", async () => {
    fetcher.mockResolvedValue(new Response(null, { status: 503 }));
    await settle(resilientFetch(new Request(url, { method: "POST", body: "fixture" }), undefined));
    expect(fetcher).toHaveBeenCalledTimes(1);
  });
  it("does not start an already-aborted request", async () => {
    const controller = new AbortController();
    controller.abort();
    fetcher.mockRejectedValue(controller.signal.reason);
    expect(await settle(resilientFetch(url, { signal: controller.signal }))).toHaveProperty("error");
    expect(fetcher).not.toHaveBeenCalled();
  });
  it("propagates caller abort during fetch and never retries it", async () => {
    const controller = new AbortController();
    fetcher.mockImplementation((_url, init) => new Promise((_resolve, reject) => {
      init!.signal!.addEventListener("abort", () => reject(init!.signal!.reason), { once: true });
    }));
    const pending = resilientFetch(url, { signal: controller.signal });
    controller.abort();
    expect(await settle(pending)).toHaveProperty("error");
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(fetcher.mock.calls[0][1]!.signal!.aborted).toBe(true);
  });
  it("cancels backoff immediately when the caller aborts", async () => {
    const controller = new AbortController();
    fetcher.mockResolvedValue(new Response(null, { status: 503 }));
    const pending = resilientFetch(url, { signal: controller.signal });
    await vi.advanceTimersByTimeAsync(0);
    controller.abort();
    expect(await settle(pending)).toHaveProperty("error");
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
  });
  it("honours a Request object's abort signal", async () => {
    const controller = new AbortController();
    controller.abort();
    fetcher.mockRejectedValue(controller.signal.reason);
    expect(await settle(resilientFetch(new Request(url, { signal: controller.signal }), undefined))).toHaveProperty("error");
    expect(fetcher).not.toHaveBeenCalled();
  });
  it("keeps the 15 second timeout and recovers a safe GET", async () => {
    fetcher.mockImplementationOnce((_url, init) => new Promise((_resolve, reject) => {
      init!.signal!.addEventListener("abort", () => reject(init!.signal!.reason), { once: true });
    })).mockResolvedValueOnce(new Response(null, { status: 200 }));
    const pending = resilientFetch(url, { method: "GET" });
    await vi.advanceTimersByTimeAsync(14_999);
    expect(fetcher.mock.calls[0][1]!.signal!.aborted).toBe(false);
    expect(await settle(pending)).toMatchObject({ value: { status: 200 } });
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(vi.getTimerCount()).toBe(0);
  });
  it("a mutation timeout aborts once, never resends", async () => {
    fetcher.mockImplementation((_url, init) => new Promise((_resolve, reject) => {
      init!.signal!.addEventListener("abort", () => reject(init!.signal!.reason), { once: true });
    }));
    expect(await settle(resilientFetch(url, { method: "POST" }))).toHaveProperty("error");
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
  });
  it("preserves the caller's abort reason, even if a fetch fixture ignores cancellation", async () => {
    const controller = new AbortController();
    const reason = new Error("caller cancelled fixture");
    fetcher.mockImplementation(async () => { controller.abort(reason); return new Response(null, { status: 503 }); });
    expect(await settle(resilientFetch(url, { signal: controller.signal }))).toEqual({ error: reason });
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
  });
  it("removes the caller listener after a successful request", async () => {
    const controller = new AbortController();
    const remove = vi.spyOn(controller.signal, "removeEventListener");
    fetcher.mockResolvedValueOnce(new Response(null, { status: 200 }));
    await resilientFetch(url, { signal: controller.signal });
    expect(remove).toHaveBeenCalledWith("abort", expect.any(Function));
    expect(vi.getTimerCount()).toBe(0);
  });
  it("never replays a comma-separated tRPC batch without a batch flag", async () => {
    fetcher.mockResolvedValue(new Response(null, { status: 503 }));
    await settle(resilientFetch(`${url},higgins.morningBrief`, { method: "GET" }));
    expect(fetcher).toHaveBeenCalledTimes(1);
  });
});
