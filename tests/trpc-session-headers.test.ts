import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import superjson from "superjson";

const mocks = vi.hoisted(() => ({
  commandSession: vi.fn<() => Promise<{ owner: string; headers: Record<string, string> }>>(),
  getSessionToken: vi.fn<() => Promise<string | null>>(),
}));
vi.mock("../lib/command-task-runtime", () => ({ commandSession: mocks.commandSession }));
vi.mock("../lib/_core/auth", () => ({ getSessionToken: mocks.getSessionToken }));
vi.mock("../constants/oauth", () => ({ getApiBaseUrl: () => "https://cc-fixture.invalid" }));
// The real native runtime must never be imported as part of these pure wire fixtures.
vi.mock("react-native", () => { throw new Error("Native runtime imported by pure test"); });
vi.mock("../server/push-service", () => { throw new Error("Server runtime imported by client test"); });
vi.mock("../server/db", () => { throw new Error("DB runtime imported by client test"); });
import { createTRPCClient } from "../lib/trpc";

const token = "opaque-device-fixture";
const reply = { fixture: true };
let fetcher: ReturnType<typeof vi.fn<typeof fetch>>;
beforeEach(() => {
  mocks.commandSession.mockReset().mockResolvedValue({ owner: "fixture-owner", headers: { "x-higgins-device-session": token, Authorization: "never-copy-session-extra-headers" } });
  mocks.getSessionToken.mockReset().mockResolvedValue("synthetic-cc-bearer");
  fetcher = vi.fn<typeof fetch>().mockImplementation(async () => new Response(JSON.stringify([{ result: { data: superjson.serialize(reply) } }]), { status: 200 }));
  vi.stubGlobal("fetch", fetcher);
});
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe("real tRPC client uses existing commandSession, never CC Bearer as device proof", () => {
  it("adds only exact MC device header, preserving CC Bearer for CC auth", async () => {
    await expect(createTRPCClient().higgins.chat.mutate({ message: "fixture", requestId: "fixture_request_001" })).resolves.toEqual(reply);
    expect(mocks.commandSession).toHaveBeenCalledTimes(1);
    expect(fetcher).toHaveBeenCalledTimes(1);
    const [url, init] = fetcher.mock.calls[0];
    expect(String(url)).toContain("https://cc-fixture.invalid/api/trpc/higgins.chat");
    const headers = new Headers(init!.headers);
    expect(headers.get("authorization")).toBe("Bearer synthetic-cc-bearer");
    expect(headers.get("x-higgins-device-session")).toBe(token);
    expect(headers.has("x-owner-id")).toBe(false);
  });
  it.each(["getBuilding", "getAgentStatus", "dailyBriefing"] as const)("permits public %s without MC session", async name => {
    mocks.commandSession.mockRejectedValue(new Error("auth"));
    await expect(createTRPCClient().higgins[name].query({})).resolves.toEqual(reply);
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(new Headers(fetcher.mock.calls[0][1]!.headers).has("x-higgins-device-session")).toBe(false);
  });
  it.each(["getTaskStatus", "getPendingApprovals", "morningBrief"] as const)("blocks private %s before any HTTP without MC session", async name => {
    mocks.commandSession.mockRejectedValue(new Error("auth"));
    await expect(createTRPCClient().higgins[name].query({})).rejects.toThrow("MC_DEVICE_SESSION_REQUIRED");
    expect(fetcher).not.toHaveBeenCalled();
  });
  it("blocks a mutation even while CC Bearer is valid", async () => {
    mocks.commandSession.mockRejectedValue(new Error("auth"));
    await expect(createTRPCClient().higgins.processApproval.mutate({ approvalId: "fixture", action: "approve" })).rejects.toThrow("MC_DEVICE_SESSION_REQUIRED");
    expect(fetcher).not.toHaveBeenCalled();
  });
  it("does not turn an empty session header map into CC Bearer proof", async () => {
    mocks.commandSession.mockResolvedValue({ owner: "fixture-owner", headers: {} });
    await expect(createTRPCClient().higgins.activateAgent.mutate({ agentName: "fixture" })).rejects.toThrow("MC_DEVICE_SESSION_REQUIRED");
    expect(fetcher).not.toHaveBeenCalled();
  });
  it("does not load command runtime or expose device header to CC-only calls", async () => {
    await expect(createTRPCClient().auth.me.query()).resolves.toEqual(reply);
    expect(mocks.commandSession).not.toHaveBeenCalled();
    const headers = new Headers(fetcher.mock.calls[0][1]!.headers);
    expect(headers.get("authorization")).toBe("Bearer synthetic-cc-bearer");
    expect(headers.has("x-higgins-device-session")).toBe(false);
  });
  it("uses MC session even without a CC token", async () => {
    mocks.getSessionToken.mockResolvedValue(null);
    await createTRPCClient().higgins.chat.mutate({ message: "fixture" });
    const headers = new Headers(fetcher.mock.calls[0][1]!.headers);
    expect(headers.has("authorization")).toBe(false);
    expect(headers.get("x-higgins-device-session")).toBe(token);
  });
  it("does not repeat a batched POST on transient failure", async () => {
    fetcher.mockResolvedValue(new Response(null, { status: 503 }));
    await expect(createTRPCClient().higgins.chat.mutate({ message: "fixture" })).rejects.toThrow();
    expect(fetcher).toHaveBeenCalledTimes(1);
  });
  it("does not repeat a batched GET on transient failure", async () => {
    fetcher.mockResolvedValue(new Response(null, { status: 503 }));
    await expect(createTRPCClient().higgins.getBuilding.query({})).rejects.toThrow();
    expect(fetcher).toHaveBeenCalledTimes(1);
  });
  it("a mixed public/private batch cannot bypass missing device proof", async () => {
    mocks.commandSession.mockRejectedValue(new Error("auth"));
    const client = createTRPCClient();
    const results = await Promise.allSettled([client.higgins.getBuilding.query({}), client.higgins.morningBrief.query({})]);
    expect(results.every(result => result.status === "rejected")).toBe(true);
    expect(fetcher).not.toHaveBeenCalled();
  });
});
