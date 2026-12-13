import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getUntypedClient, TRPCClientError } from "@trpc/client";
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
const dailyBriefingReply = {
  weather: null,
  worldNews: null,
  techNews: null,
  quote: { text: "Transport fixture quote", author: "Fixture author" },
};
let fetcher: ReturnType<typeof vi.fn<typeof fetch>>;
function paths(url: RequestInfo | URL): string[] {
  return new URL(String(url)).pathname.split("/").at(-1)!.split(",");
}
function dashboardResponses(): void {
  fetcher.mockImplementation(async url => new Response(JSON.stringify(paths(url).map(path => ({
    result: { data: superjson.serialize(path === "higgins.dailyBriefing" ? dailyBriefingReply : reply) },
  }))), { status: 200 }));
}
function expectSessionAuth(error: unknown): void {
  expect(error).toBeInstanceOf(TRPCClientError);
  expect(error).toMatchObject({
    name: "TRPCClientError",
    message: "MC_DEVICE_SESSION_REQUIRED",
    shape: { code: -32001, message: "MC_DEVICE_SESSION_REQUIRED", data: { code: "UNAUTHORIZED", httpStatus: 401 } },
    data: { code: "UNAUTHORIZED", httpStatus: 401 },
  });
}
beforeEach(() => {
  mocks.commandSession.mockReset().mockResolvedValue({ owner: "fixture-owner", headers: { "x-higgins-device-session": token, Authorization: "never-copy-session-extra-headers" } });
  mocks.getSessionToken.mockReset().mockResolvedValue("synthetic-cc-bearer");
  // Only the external HTTP boundary is faked. The actual tRPC batch link builds,
  // splits and deserializes one response envelope for each wire operation.
  fetcher = vi.fn<typeof fetch>().mockImplementation(async url => new Response(JSON.stringify(paths(url).map(() => ({ result: { data: superjson.serialize(reply) } }))), { status: 200 }));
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
  it.each(["getBuilding", "getAgentStatus", "dailyBriefing"] as const)("permits public %s without loading or refreshing an MC session", async name => {
    mocks.commandSession.mockRejectedValue(new Error("auth"));
    await expect(createTRPCClient().higgins[name].query({})).resolves.toEqual(reply);
    expect(mocks.commandSession).not.toHaveBeenCalled();
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(new Headers(fetcher.mock.calls[0][1]!.headers).has("x-higgins-device-session")).toBe(false);
  });
  it.each(["getTaskStatus", "getPendingApprovals", "morningBrief"] as const)("blocks private %s with structured auth before any HTTP without MC session", async name => {
    mocks.commandSession.mockRejectedValue(new Error("auth"));
    const error = await createTRPCClient().higgins[name].query({}).catch(error => error);
    expectSessionAuth(error);
    expect(fetcher).not.toHaveBeenCalled();
  });
  it("blocks a mutation even while CC Bearer is valid", async () => {
    mocks.commandSession.mockRejectedValue(new Error("auth"));
    const error = await createTRPCClient().higgins.processApproval.mutate({ approvalId: "fixture", action: "approve" }).catch(error => error);
    expectSessionAuth(error);
    expect(mocks.commandSession).toHaveBeenCalledTimes(1);
    expect(fetcher).not.toHaveBeenCalled();
  });
  it("does not turn an empty session header map into CC Bearer proof", async () => {
    mocks.commandSession.mockResolvedValue({ owner: "fixture-owner", headers: {} });
    const error = await createTRPCClient().higgins.activateAgent.mutate({ agentName: "fixture" }).catch(error => error);
    expectSessionAuth(error);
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
});

describe("real httpBatchLink isolates public MC, private MC and CC-only auth classes", () => {
  // Replaces the old getBuilding+morningBrief all-rejected assertion. Private
  // fail-closed security AND dailyBriefing availability are both mandatory.
  it("resolves dailyBriefing but rejects morningBrief and approvals with only public HTTP when session is absent", async () => {
    dashboardResponses();
    mocks.commandSession.mockRejectedValue(new Error("auth"));
    const client = createTRPCClient();
    const results = await Promise.allSettled([
      client.higgins.dailyBriefing.query({}),
      client.higgins.morningBrief.query({}),
      client.higgins.getPendingApprovals.query({}),
    ]);
    expect(results[0]).toEqual({ status: "fulfilled", value: dailyBriefingReply });
    for (const result of results.slice(1)) {
      expect(result.status).toBe("rejected");
      if (result.status === "rejected") expectSessionAuth(result.reason);
    }
    expect(mocks.commandSession).toHaveBeenCalledTimes(1);
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(paths(fetcher.mock.calls[0][0])).toEqual(["higgins.dailyBriefing"]);
    expect(new Headers(fetcher.mock.calls[0][1]!.headers).has("x-higgins-device-session")).toBe(false);
  });
  it("separates the same dashboard queries into public and private batches with a valid session", async () => {
    dashboardResponses();
    const client = createTRPCClient();
    await expect(Promise.all([
      client.higgins.dailyBriefing.query({}),
      client.higgins.morningBrief.query({}),
      client.higgins.getPendingApprovals.query({}),
    ])).resolves.toEqual([dailyBriefingReply, reply, reply]);
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(mocks.commandSession).toHaveBeenCalledTimes(1);
    const publicCall = fetcher.mock.calls.find(([url]) => paths(url).includes("higgins.dailyBriefing"))!;
    const privateCall = fetcher.mock.calls.find(([url]) => paths(url).includes("higgins.morningBrief"))!;
    expect(paths(publicCall[0])).toEqual(["higgins.dailyBriefing"]);
    expect(paths(privateCall[0])).toEqual(["higgins.morningBrief", "higgins.getPendingApprovals"]);
    expect(new Headers(publicCall[1]!.headers).has("x-higgins-device-session")).toBe(false);
    expect(new Headers(privateCall[1]!.headers).get("x-higgins-device-session")).toBe(token);
    expect(new Headers(privateCall[1]!.headers).get("authorization")).toBe("Bearer synthetic-cc-bearer");
  });
  it("keeps all three auth classes on distinct batches and device proof private", async () => {
    const client = createTRPCClient();
    await expect(Promise.all([
      client.higgins.dailyBriefing.query({}),
      client.auth.me.query(),
      client.higgins.morningBrief.query({}),
    ])).resolves.toEqual([reply, reply, reply]);
    expect(fetcher).toHaveBeenCalledTimes(3);
    expect(mocks.commandSession).toHaveBeenCalledTimes(1);
    for (const [url, init] of fetcher.mock.calls) {
      expect(paths(url)).toHaveLength(1);
      const headers = new Headers(init!.headers);
      expect(headers.get("authorization")).toBe("Bearer synthetic-cc-bearer");
      expect(headers.get("x-higgins-device-session")).toBe(paths(url)[0] === "higgins.morningBrief" ? token : null);
      expect([...headers.keys()].sort()).toEqual(paths(url)[0] === "higgins.morningBrief" ? ["authorization", "x-higgins-device-session"] : ["authorization"]);
    }
  });
  it("does not make CC-only or public reads depend on a failed private session", async () => {
    mocks.commandSession.mockRejectedValue(new Error("auth"));
    const client = createTRPCClient();
    const results = await Promise.allSettled([
      client.higgins.dailyBriefing.query({}),
      client.auth.me.query(),
      client.higgins.morningBrief.query({}),
    ]);
    expect(results[0]).toEqual({ status: "fulfilled", value: reply });
    expect(results[1]).toEqual({ status: "fulfilled", value: reply });
    expect(results[2].status).toBe("rejected");
    if (results[2].status === "rejected") expectSessionAuth(results[2].reason);
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(fetcher.mock.calls.map(([url]) => paths(url))).toEqual([["higgins.dailyBriefing"], ["auth.me"]]);
    for (const [, init] of fetcher.mock.calls) expect(new Headers(init!.headers).has("x-higgins-device-session")).toBe(false);
  });
  it("allows public and CC-only HTTP to finish while private session refresh is still pending", async () => {
    let rejectSession!: (error: Error) => void;
    mocks.commandSession.mockReturnValue(new Promise((_, reject) => { rejectSession = reject; }));
    const client = createTRPCClient();
    let privateSettled = false;
    const privateResult = client.higgins.morningBrief.query({}).then(
      value => { privateSettled = true; return value; },
      error => { privateSettled = true; return error; },
    );
    try {
      await expect(Promise.all([
        client.higgins.dailyBriefing.query({}),
        client.auth.me.query(),
      ])).resolves.toEqual([reply, reply]);
      expect(mocks.commandSession).toHaveBeenCalledTimes(1);
      expect(privateSettled).toBe(false);
      expect(fetcher).toHaveBeenCalledTimes(2);
      expect(fetcher.mock.calls.map(([url]) => paths(url))).toEqual([["higgins.dailyBriefing"], ["auth.me"]]);
    } finally {
      rejectSession(new Error("auth"));
      expectSessionAuth(await privateResult);
    }
    expect(fetcher).toHaveBeenCalledTimes(2);
  });
  it("batches public reads without consulting a valid available device session", async () => {
    const client = createTRPCClient();
    await expect(Promise.all([
      client.higgins.getBuilding.query({}),
      client.higgins.getAgentStatus.query({}),
      client.higgins.dailyBriefing.query({}),
    ])).resolves.toEqual([reply, reply, reply]);
    expect(mocks.commandSession).not.toHaveBeenCalled();
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(paths(fetcher.mock.calls[0][0])).toEqual(["higgins.getBuilding", "higgins.getAgentStatus", "higgins.dailyBriefing"]);
    expect(new Headers(fetcher.mock.calls[0][1]!.headers).has("x-higgins-device-session")).toBe(false);
  });
  it.each(["higgins.dailyBriefing", "higgins.newPrivateRead"])("keeps mutation/public-name and unlisted-read %s fail-closed", async path => {
    mocks.commandSession.mockRejectedValue(new Error("auth"));
    const client = getUntypedClient(createTRPCClient());
    const request = path === "higgins.dailyBriefing" ? client.mutation(path, {}) : client.query(path, {});
    expectSessionAuth(await request.catch(error => error));
    expect(mocks.commandSession).toHaveBeenCalledTimes(1);
    expect(fetcher).not.toHaveBeenCalled();
  });
  it("does not replay failed private mutations while public reads remain available", async () => {
    fetcher.mockImplementation(async (url, init) => new Response(
      init?.method === "POST" ? null : JSON.stringify(paths(url).map(() => ({ result: { data: superjson.serialize(reply) } }))),
      { status: init?.method === "POST" ? 503 : 200 },
    ));
    const client = createTRPCClient();
    const results = await Promise.allSettled([
      client.higgins.dailyBriefing.query({}),
      client.higgins.chat.mutate({ message: "fixture", requestId: "fixture_request_001" }),
      client.higgins.processApproval.mutate({ approvalId: "fixture", action: "approve" }),
    ]);
    expect(results[0]).toEqual({ status: "fulfilled", value: reply });
    expect(results.slice(1).map(result => result.status)).toEqual(["rejected", "rejected"]);
    expect(fetcher).toHaveBeenCalledTimes(2);
    const mutations = fetcher.mock.calls.filter(([, init]) => init?.method === "POST");
    expect(mutations).toHaveLength(1);
    expect(paths(mutations[0][0])).toEqual(["higgins.chat", "higgins.processApproval"]);
    expect(mocks.commandSession).toHaveBeenCalledTimes(1);
  });
  it("does not replay a private mutation after an uncertain network response", async () => {
    fetcher.mockRejectedValue(new TypeError("network fixture"));
    await expect(createTRPCClient().higgins.chat.mutate({ message: "fixture", requestId: "fixture_request_001" })).rejects.toThrow("network fixture");
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(mocks.commandSession).toHaveBeenCalledTimes(1);
  });
});

describe("local owner epoch fences on the actual private httpBatchLink", () => {
  it("blocks an old owner's mutation before loading the new session", async () => {
    const client = createTRPCClient({ isCurrent: () => false });
    await expect(client.higgins.processApproval.mutate({ approvalId: "synthetic-A", action: "approve" })).rejects.toThrow("MC_DEVICE_SESSION_REQUIRED");
    expect(mocks.commandSession).not.toHaveBeenCalled(); expect(fetcher).not.toHaveBeenCalled();
    await expect(client.higgins.dailyBriefing.query({})).resolves.toEqual(reply);
  });
  it("blocks owner changes during async device-header preflight without copying the new owner's token", async () => {
    let current = true;
    mocks.commandSession.mockImplementationOnce(async () => { current = false; return { owner: "synthetic-B", headers: { "x-higgins-device-session": token } }; });
    const client = createTRPCClient({ isCurrent: () => current });
    await expect(client.higgins.processApproval.mutate({ approvalId: "synthetic-A", action: "approve" })).rejects.toThrow("MC_DEVICE_SESSION_REQUIRED");
    expect(fetcher).not.toHaveBeenCalled();
  });
});
