import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { pushTokenStore, sendExpoPushNotifications, registerPushToken, loadPushTokensFromDb } from "../server/push-service";
const db = vi.hoisted(() => ({ getDb: vi.fn() }));
vi.mock("../server/db", () => db);
let fetcher: ReturnType<typeof vi.fn<typeof fetch>>;
beforeEach(() => {
  pushTokenStore.clear();
  db.getDb.mockReset().mockResolvedValue(null);
  fetcher = vi.fn<typeof fetch>(); vi.stubGlobal("fetch", fetcher);
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });
const tokens = ["synthetic-token-A", "synthetic-token-B"];
const payload = { title: "synthetic-private-title", body: "synthetic-private-body" };
function logs() { return JSON.stringify([vi.mocked(console.log).mock.calls, vi.mocked(console.error).mock.calls, vi.mocked(console.warn).mock.calls]); }

describe("real push service: acceptance is not delivery", () => {
  it.each(["network", "http", "malformed", "missing"])("returns a failed ticket per attempted token on %s, without replay or private logs", async mode => {
    if (mode === "network") fetcher.mockRejectedValue(new Error("synthetic-provider-secret synthetic-token-A"));
    else fetcher.mockResolvedValue(new Response(mode === "malformed" ? '{"data":"synthetic-provider-secret"}' : '{"data":[]}', { status: mode === "http" ? 503 : 200, statusText: "synthetic-provider-secret" }));
    const result = await sendExpoPushNotifications(tokens, payload);
    expect(result).toHaveLength(2);
    expect(result.every(ticket => ticket.status === "error")).toBe(true);
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(logs()).not.toMatch(/synthetic-provider-secret|synthetic-token|synthetic-private|Batch verstuurd/);
  });
  it("requires a real acceptance id, strips provider messages and removes a terminal owned token", async () => {
    pushTokenStore.set(tokens[1], { token: tokens[1], platform: "ios", registeredAt: "synthetic" });
    fetcher.mockResolvedValue(new Response(JSON.stringify({ data: [{ status: "ok", id: "synthetic-ticket" }, { status: "error", message: "synthetic-provider-secret", details: { error: "DeviceNotRegistered", private: "synthetic-provider-secret" } }] })));
    const result = await sendExpoPushNotifications(tokens, payload);
    expect(result[0]).toEqual({ status: "ok", id: "synthetic-ticket" });
    expect(result[1].status).toBe("error");
    expect(JSON.stringify(result)).not.toContain("synthetic-provider-secret");
    expect(pushTokenStore.has(tokens[1])).toBe(false);
    expect(logs()).toContain("accepted");
    expect(logs()).not.toMatch(/delivered|bezorgd|receipt|synthetic-token|synthetic-private/);
    expect(fetcher.mock.calls[0][1]).toMatchObject({ redirect: "error", credentials: "omit" });
    expect(fetcher.mock.calls[0][1]!.signal).toBeInstanceOf(AbortSignal);
  });
  it("does not accept an ok ticket without id", async () => {
    fetcher.mockResolvedValue(new Response('{"data":[{"status":"ok"}]}'));
    await expect(sendExpoPushNotifications([tokens[0]], payload)).resolves.toMatchObject([{ status: "error" }]);
  });
  it("logs only safe DB failure categories", async () => {
    db.getDb.mockRejectedValue(new Error("synthetic-provider-secret synthetic-token-A"));
    await registerPushToken(tokens[0], "synthetic-private-platform", "synthetic-private-language");
    await loadPushTokensFromDb();
    expect(logs()).not.toMatch(/synthetic-provider-secret|synthetic-token|synthetic-private/);
  });
  it("keeps Expo's existing batch-of-100 contract without resending failed batches", async () => {
    fetcher.mockResolvedValue(new Response('{"data":[]}', { status: 503 }));
    const result = await sendExpoPushNotifications(Array.from({ length: 101 }, (_, index) => `synthetic-${index}`), payload);
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(JSON.parse(fetcher.mock.calls[0][1]!.body as string)).toHaveLength(100);
    expect(JSON.parse(fetcher.mock.calls[1][1]!.body as string)).toHaveLength(1);
    expect(result).toHaveLength(101);
  });
});
