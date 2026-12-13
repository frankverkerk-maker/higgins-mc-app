import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import superjson from "superjson";
import type { TrpcContext } from "../server/_core/context";

const push = vi.hoisted(() => ({
  pushTokenStore: new Map<string, { token: string }>(),
  sendExpoPushNotifications: vi.fn(),
}));
// These boundaries must never be evaluated: importing real push-service can start work.
vi.mock("../server/push-service", () => push);
vi.mock("../server/db", () => ({ getDb: () => { throw new Error("DB blocked in offline regression"); } }));
const origin = "https://higgins-dash-bbdpujw2.manus.space";
const header = "x-higgins-device-session";
const token = "opaque-synthetic-device-fixture";
const status = { paired: true, deviceId: "fixture-device", scopes: ["cc:command:chat"], authenticatedAt: "2026-12-12T12:00:00.000Z" };
const json = (value: unknown, code = 200) => new Response(JSON.stringify(value), { status: code });
const wire = (value: unknown) => json({ result: { data: superjson.serialize(value) } });
let fetcher: ReturnType<typeof vi.fn<typeof fetch>>;
let mod: typeof import("../server/routers/mc-proxy");
function caller(headers: Record<string, string | string[]> = {}) {
  const ctx: TrpcContext = { req: { headers } as TrpcContext["req"], res: {} as TrpcContext["res"], user: null };
  return mod.mcProxyRouter.createCaller(ctx);
}
beforeEach(async () => {
  vi.resetModules();
  push.pushTokenStore.clear();
  push.sendExpoPushNotifications.mockReset().mockResolvedValue([]);
  fetcher = vi.fn<typeof fetch>().mockRejectedValue(new Error("Unexpected external request blocked"));
  vi.stubGlobal("fetch", fetcher);
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
  mod = await import("../server/routers/mc-proxy");
});
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

const mutations = [
  ["chat", { message: "fixture" }], ["speak", { text: "fixture" }],
  ["transcribe", { audioBase64: "fixture" }], ["transcribeMeeting", { audioBase64: "fixture" }],
  ["voiceClone", { audioBase64: "fixture" }], ["uploadPdf", {}], ["generatePdf", {}],
  ["exportChat", { messages: [] }], ["activateAgent", { agentName: "fixture" }],
  ["processApproval", { approvalId: "fixture", action: "approve" }],
  ["confirmDelegation", { targetAgent: "fixture", taskDescription: "fixture" }],
  ["checkBreakingNews", {}], ["registerPushToken", { token: "fixture" }],
] as const;

describe("MC proxy fails closed, without a second engine or fabricated auth", () => {
  it.each(mutations)("requires a device session before mutation %s", async (name, input) => {
    await expect((caller()[name] as (input: any) => Promise<unknown>)(input)).rejects.toMatchObject({ code: "UNAUTHORIZED" });
    expect(fetcher).not.toHaveBeenCalled();
  });
  it.each(["getTaskStatus", "getPendingApprovals", "morningBrief"] as const)("requires device auth before private query %s", async name => {
    await expect(caller()[name]({})).rejects.toMatchObject({ code: "UNAUTHORIZED" });
    expect(fetcher).not.toHaveBeenCalled();
  });
  it.each(mutations)("validates persisted session before %s even if upstream accepts arbitrary headers", async (name, input) => {
    fetcher.mockImplementation(async url => String(url).endsWith("/api/device/status")
      ? json({ error: "arbitrary synthetic header rejected" }, 401) : wire({ success: true }));
    await expect((caller({ [header]: token })[name] as (input: any) => Promise<unknown>)(input))
      .rejects.toMatchObject({ code: "UNAUTHORIZED" });
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(String(fetcher.mock.calls[0][0])).toBe(`${origin}/api/device/status`);
  });
  it.each(["getTaskStatus", "getPendingApprovals", "morningBrief"] as const)("verifies and forwards real session before private %s", async name => {
    fetcher.mockResolvedValueOnce(json(status)).mockResolvedValueOnce(wire({ fixture: true }));
    await expect(caller({ [header]: token })[name]({})).resolves.toEqual({ fixture: true });
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(String(fetcher.mock.calls[0][0])).toBe(`${origin}/api/device/status`);
    expect(new Headers(fetcher.mock.calls[1][1]!.headers).get(header)).toBe(token);
  });
  it("does not accept normal CC Bearer or cookies as device proof", async () => {
    await expect(caller({ authorization: "Bearer synthetic-cc-fixture", cookie: "fixture=1" }).chat({ message: "fixture" }))
      .rejects.toMatchObject({ code: "UNAUTHORIZED" });
    expect(fetcher).not.toHaveBeenCalled();
  });
  it.each(["getBuilding", "getAgentStatus", "dailyBriefing"] as const)("preserves public read-only %s", async name => {
    fetcher.mockResolvedValueOnce(wire({ fixture: true }));
    await expect(caller()[name]({})).resolves.toEqual({ fixture: true });
    expect(fetcher).toHaveBeenCalledTimes(1);
    const [url, init] = fetcher.mock.calls[0];
    expect(String(url)).toContain(`${origin}/api/trpc/higgins.${name}`);
    expect(new Headers(init!.headers).has(header)).toBe(false);
  });
  it("validates persisted device proof first, forwards only the device header to the pinned MC origin", async () => {
    fetcher.mockResolvedValueOnce(json(status)).mockResolvedValueOnce(wire({ reply: "fixture" }));
    await expect(caller({ [header]: token, authorization: "Bearer synthetic-cc-fixture", cookie: "fixture=1" }).chat({ message: "fixture", requestId: "fixture_request_001" }))
      .resolves.toEqual({ reply: "fixture" });
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(String(fetcher.mock.calls[0][0])).toBe(`${origin}/api/device/status`);
    for (const [url, init] of fetcher.mock.calls) {
      expect(new URL(String(url)).origin).toBe(origin);
      expect(init).toMatchObject({ redirect: "error", credentials: "omit" });
      const headers = new Headers(init!.headers);
      expect(headers.get(header)).toBe(token);
      expect(headers.has("authorization")).toBe(false);
      expect(headers.has("cookie")).toBe(false);
      expect(headers.has("x-owner-id")).toBe(false);
    }
    expect(JSON.parse(fetcher.mock.calls[1][1]!.body as string).json.requestId).toBe("fixture_request_001");
  });
  it.each([401, 403])("rejects arbitrary header on status HTTP %i without opening circuit", async code => {
    fetcher.mockResolvedValue(json({ error: "synthetic denied" }, code));
    for (let i = 0; i < 4; i++) await expect(caller({ [header]: token }).chat({ message: "fixture" }))
      .rejects.toMatchObject({ code: code === 401 ? "UNAUTHORIZED" : "FORBIDDEN" });
    expect(mod.getCircuitBreakerStatus()).toMatchObject({ state: "CLOSED", failureCount: 0 });
    expect(fetcher.mock.calls.every(([url]) => String(url) === `${origin}/api/device/status`)).toBe(true);
  });
  it.each([{ paired: false }, { paired: true }, { ...status, scopes: "*" }])("rejects malformed device status %j", async value => {
    fetcher.mockResolvedValue(json(value));
    await expect(caller({ [header]: token }).chat({ message: "fixture" })).rejects.toMatchObject({ code: "SERVICE_UNAVAILABLE" });
    expect(fetcher).toHaveBeenCalledTimes(1);
  });
  it.each([401, 403])("preserves upstream tRPC HTTP %i without a circuit failure", async code => {
    fetcher.mockImplementation(async url => String(url).endsWith("/api/device/status") ? json(status) : json({ error: "private fixture" }, code));
    for (let i = 0; i < 4; i++) await expect(caller({ [header]: token }).chat({ message: "fixture" }))
      .rejects.toMatchObject({ code: code === 401 ? "UNAUTHORIZED" : "FORBIDDEN" });
    expect(mod.getCircuitBreakerStatus()).toMatchObject({ state: "CLOSED", failureCount: 0 });
    expect(console.error).not.toHaveBeenCalled();
  });
  it.each([401, 403])("preserves auth error %i in an HTTP200 tRPC envelope", async code => {
    fetcher.mockResolvedValueOnce(json(status)).mockResolvedValueOnce(json({ error: { json: { message: "sensitive upstream fixture", data: { httpStatus: code } } } }));
    await expect(caller({ [header]: token }).chat({ message: "fixture" }))
      .rejects.toMatchObject({ code: code === 401 ? "UNAUTHORIZED" : "FORBIDDEN" });
    expect(mod.getCircuitBreakerStatus()).toMatchObject({ state: "CLOSED", failureCount: 0 });
    expect(console.error).not.toHaveBeenCalled();
  });
  it.each(["", "whitespace fixture", "fixture,duplicate", [token, token]])("rejects ambiguous/empty device header %j", async value => {
    await expect(caller({ [header]: value }).chat({ message: "fixture" })).rejects.toMatchObject({ code: "UNAUTHORIZED" });
    expect(fetcher).not.toHaveBeenCalled();
  });
  it("fails unavailable and never switches to localhost after the circuit opens", async () => {
    fetcher.mockImplementation(async url => String(url).endsWith("/api/device/status") ? json(status) : json({ private: "not logged" }, 503));
    for (let i = 0; i < 5; i++) await expect(caller({ [header]: token }).chat({ message: "fixture" }))
      .rejects.toMatchObject({ code: "SERVICE_UNAVAILABLE" });
    await expect(caller({ [header]: token }).morningBrief({})).rejects.toMatchObject({ code: "SERVICE_UNAVAILABLE" });
    await expect(caller().getBuilding({})).rejects.toMatchObject({ code: "SERVICE_UNAVAILABLE" });
    expect(mod.getCircuitBreakerStatus()).toMatchObject({ state: "OPEN", failureCount: 3 });
    expect(fetcher.mock.calls.every(([url]) => new URL(String(url)).origin === origin)).toBe(true);
    expect(fetcher.mock.calls.filter(([url]) => String(url).includes("/api/trpc/"))).toHaveLength(3);
    expect(console.error).not.toHaveBeenCalled();
  });
  it("fails unavailable if status transport is down and never reaches any engine", async () => {
    fetcher.mockRejectedValue(new Error(`synthetic private failure ${token}`));
    await expect(caller({ [header]: token }).chat({ message: "fixture" })).rejects.toMatchObject({ code: "SERVICE_UNAVAILABLE" });
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(console.error).not.toHaveBeenCalled();
  });
  it("preserves SuperJSON input/output and requestId without owner claims", async () => {
    const timestamp = new Date("2026-12-12T12:00:00Z");
    fetcher.mockResolvedValueOnce(json(status)).mockResolvedValueOnce(wire({ timestamp, optional: undefined }));
    const value = await caller({ [header]: token }).exportChat({ messages: [{ role: "user", content: "fixture", timestamp }] });
    expect(value).toEqual({ timestamp, optional: undefined });
    const payload = JSON.parse(fetcher.mock.calls[1][1]!.body as string);
    expect(superjson.deserialize<any>(payload).messages[0].timestamp).toBeInstanceOf(Date);
    expect(payload.json).not.toHaveProperty("ownerId");
  });
  it("preserves SuperJSON on GET input as well as output", async () => {
    const timestamp = new Date("2026-12-12T12:00:00Z");
    fetcher.mockResolvedValueOnce(wire({ timestamp, optional: undefined }));
    const result = await caller().getBuilding({ timestamp, optional: undefined });
    const encoded = new URL(String(fetcher.mock.calls[0][0])).searchParams.get("input")!;
    expect(superjson.deserialize(JSON.parse(encoded))).toEqual({ timestamp, optional: undefined });
    expect(result).toEqual({ timestamp, optional: undefined });
  });
  it("rejects a malformed requestId without repairing or replacing it", async () => {
    await expect(caller({ [header]: token }).chat({ message: "fixture", requestId: "bad" }))
      .rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(fetcher).not.toHaveBeenCalled();
  });
  it("recovers the circuit without fallback and sends only honest mocked push text", async () => {
    push.pushTokenStore.set("fixture", { token: "never-real-expo-token" });
    fetcher.mockResolvedValue(json({}, 503));
    for (let i = 0; i < 3; i++) await expect(caller().getBuilding({})).rejects.toMatchObject({ code: "SERVICE_UNAVAILABLE" });
    // Dynamic mocked import settles without evaluating the real push-service.
    await vi.waitFor(() => expect(push.sendExpoPushNotifications).toHaveBeenCalledTimes(1));
    const opening = push.sendExpoPushNotifications.mock.calls[0][1];
    expect(opening.body).toContain("geen lokale uitvoering");
    expect(opening.body).not.toContain("Lokale fallback actief");
    const failureAt = mod.getCircuitBreakerStatus().lastFailureTime;
    vi.spyOn(Date, "now").mockReturnValue(failureAt + 30_001);
    fetcher.mockImplementation(async () => wire({ fixture: true }));
    await caller().getBuilding({});
    expect(mod.getCircuitBreakerStatus().state).toBe("HALF_OPEN");
    await caller().getBuilding({});
    expect(mod.getCircuitBreakerStatus()).toMatchObject({ state: "CLOSED", failureCount: 0 });
    await vi.waitFor(() => expect(push.sendExpoPushNotifications).toHaveBeenCalledTimes(2));
    expect(fetcher.mock.calls.every(([url]) => new URL(String(url)).origin === origin)).toBe(true);
  });
  it("observes health without advancing a half-open circuit or sending recovery push", async () => {
    push.pushTokenStore.set("fixture", { token: "never-real-expo-token" });
    fetcher.mockResolvedValue(json({}, 503));
    for (let i = 0; i < 3; i++) await expect(caller().getBuilding({})).rejects.toMatchObject({ code: "SERVICE_UNAVAILABLE" });
    await vi.waitFor(() => expect(push.sendExpoPushNotifications).toHaveBeenCalledTimes(1));
    const failureAt = mod.getCircuitBreakerStatus().lastFailureTime;
    vi.spyOn(Date, "now").mockReturnValue(failureAt + 30_001);
    fetcher.mockResolvedValue(wire({ fixture: true }));
    await caller().getBuilding({});
    expect(mod.getCircuitBreakerStatus().state).toBe("HALF_OPEN");
    fetcher.mockResolvedValue(json({ ok: true }));
    const observed = await mod.checkMcCloudHealth();
    expect(observed.mcCloudReachable).toBe(true);
    expect(observed.circuitBreaker.state).toBe("HALF_OPEN");
    expect(push.sendExpoPushNotifications).toHaveBeenCalledTimes(1);
  });
});

describe("server boundary regressions: recovery, contracts and budgets", () => {
  async function open() {
    fetcher.mockImplementation(async () => json({}, 503));
    for (let i = 0; i < 3; i++) await expect(caller().getBuilding({})).rejects.toMatchObject({ code: "SERVICE_UNAVAILABLE" });
    const failedAt = mod.getCircuitBreakerStatus().lastFailureTime;
    vi.spyOn(Date, "now").mockReturnValue(failedAt + 30_001);
    fetcher.mockClear();
  }
  it.each([{}, { result: {} }, { result: { data: "malformed" } }, { result: { data: {} } },
    { result: { data: { json: {}, meta: "malformed" } } },
    { result: { data: { json: {}, meta: { values: "malformed" } } } },
  ])("rejects malformed HTTP200 envelopes without recording success: %j", async payload => {
    fetcher.mockImplementation(async () => json(payload));
    await expect(caller().getBuilding({})).rejects.toMatchObject({ code: "SERVICE_UNAVAILABLE", message: "MC_CLOUD_UNAVAILABLE" });
    expect(mod.getCircuitBreakerStatus().failureCount).toBe(1);
  });
  it("reserves exactly one HALF_OPEN read and requires two sequential successes", async () => {
    await open();
    let release!: (response: Response) => void;
    fetcher.mockImplementation(() => new Promise(resolve => { release = resolve; }));
    const probe = caller().getBuilding({});
    await vi.waitFor(() => expect(fetcher).toHaveBeenCalledTimes(1));
    await Promise.all(Array.from({ length: 8 }, () => expect(caller().getBuilding({})).rejects.toMatchObject({ code: "SERVICE_UNAVAILABLE" })));
    expect(fetcher).toHaveBeenCalledTimes(1);
    release(wire({ recovered: 1 }));
    await probe;
    expect(mod.getCircuitBreakerStatus().state).toBe("HALF_OPEN");
    fetcher.mockImplementation(async () => wire({ recovered: 2 }));
    await caller().getBuilding({});
    expect(mod.getCircuitBreakerStatus().state).toBe("CLOSED");
  });
  it("never uses a mutation as the HALF_OPEN probe or verifies its device", async () => {
    await open();
    fetcher.mockImplementation(async url => String(url).endsWith("/api/device/status") ? json(status) : wire({ success: true }));
    await expect(caller({ [header]: token }).chat({ message: "fixture" })).rejects.toMatchObject({ code: "SERVICE_UNAVAILABLE" });
    expect(fetcher).not.toHaveBeenCalled();
  });
  it.each(["success", "failure"])("fences a late CLOSED-generation %s after sequential recovery", async outcome => {
    let release!: (response: Response) => void;
    fetcher.mockImplementationOnce(() => new Promise(resolve => { release = resolve; }));
    const old = caller().getBuilding({});
    const oldResult = old.then(value => ({ value }), error => ({ error }));
    await vi.waitFor(() => expect(fetcher).toHaveBeenCalledTimes(1));
    await open();
    fetcher.mockImplementation(async () => wire({ recovered: true }));
    await caller().getBuilding({});
    await caller().getBuilding({});
    release(outcome === "success" ? wire({ obsolete: true }) : json({}, 503));
    await expect(oldResult).resolves.toMatchObject({ error: { code: "SERVICE_UNAVAILABLE" } });
    expect(mod.getCircuitBreakerStatus()).toMatchObject({ state: "CLOSED", failureCount: 0 });
  });
  it("rejects a declared oversized body before JSON deserialization", async () => {
    fetcher.mockImplementation(async () => new Response('{"result":{"data":{"json":{}}}}', { headers: { "content-length": "90000000" } }));
    await expect(caller().getBuilding({})).rejects.toMatchObject({ code: "SERVICE_UNAVAILABLE" });
  });
  it("bounds device-status bytes without reaching a mutation", async () => {
    fetcher.mockImplementation(async () => new Response(JSON.stringify(status), { headers: { "content-length": "90000000" } }));
    await expect(caller({ [header]: token }).chat({ message: "fixture" })).rejects.toMatchObject({ code: "SERVICE_UNAVAILABLE" });
    expect(fetcher).toHaveBeenCalledTimes(1);
  });
  it("bounds concurrent proxy reads and releases capacity after completion", async () => {
    const releases: ((response: Response) => void)[] = [];
    fetcher.mockImplementation(() => new Promise(resolve => { releases.push(resolve); }));
    const pending = Array.from({ length: 50 }, () => caller().getBuilding({}));
    await vi.waitFor(() => expect(fetcher).toHaveBeenCalledTimes(50));
    await expect(caller().getBuilding({})).rejects.toMatchObject({ code: "TOO_MANY_REQUESTS" });
    expect(fetcher).toHaveBeenCalledTimes(50);
    releases.forEach(resolve => resolve(wire({ fixture: true })));
    await Promise.all(pending);
    fetcher.mockImplementation(async () => wire({ fixture: true }));
    await expect(caller().getBuilding({})).resolves.toEqual({ fixture: true });
  });
  it("does not claim a push was sent when the provider returns no accepted tickets", async () => {
    push.pushTokenStore.set("fixture", { token: "synthetic-no-real-push" });
    fetcher.mockImplementation(async () => json({}, 503));
    for (let i = 0; i < 3; i++) await expect(caller().getBuilding({})).rejects.toMatchObject({ code: "SERVICE_UNAVAILABLE" });
    await vi.waitFor(() => expect(push.sendExpoPushNotifications).toHaveBeenCalledTimes(1));
    await vi.waitFor(() => expect(JSON.stringify(vi.mocked(console.log).mock.calls)).toContain("failed"));
    expect(JSON.stringify(vi.mocked(console.log).mock.calls)).not.toContain("notification sent");
  });
});

describe("late status and sequential recovery fences", () => {
  async function cooldown() {
    fetcher.mockImplementation(async () => json({}, 503));
    for (let i = 0; i < 3; i++) await expect(caller().getBuilding({})).rejects.toMatchObject({ code: "SERVICE_UNAVAILABLE" });
    vi.spyOn(Date, "now").mockReturnValue(mod.getCircuitBreakerStatus().lastFailureTime + 30_001);
  }
  it("requires consecutive successful probes across a neutral auth rejection", async () => {
    await cooldown();
    fetcher.mockImplementation(async () => wire({ recovered: 1 }));
    await caller().getBuilding({});
    fetcher.mockImplementation(async () => json({}, 401));
    await expect(caller({ [header]: token }).morningBrief({})).rejects.toMatchObject({ code: "UNAUTHORIZED" });
    expect(mod.getCircuitBreakerStatus().state).toBe("HALF_OPEN");
    fetcher.mockImplementation(async () => wire({ recovered: 2 }));
    await caller().getBuilding({});
    expect(mod.getCircuitBreakerStatus().state).toBe("HALF_OPEN");
    await caller().getBuilding({});
    expect(mod.getCircuitBreakerStatus().state).toBe("CLOSED");
  });
  it("never starts a mutation after an old device-status read crosses a circuit generation", async () => {
    let release!: (response: Response) => void;
    fetcher.mockImplementationOnce(() => new Promise(resolve => { release = resolve; }));
    const old = caller({ [header]: token }).chat({ message: "fixture", requestId: "synthetic_request_123" });
    const result = old.then(value => ({ value }), error => ({ error }));
    await vi.waitFor(() => expect(fetcher).toHaveBeenCalledTimes(1));
    await cooldown();
    fetcher.mockImplementation(async () => wire({ recovered: true }));
    await caller().getBuilding({}); await caller().getBuilding({});
    release(json(status));
    await expect(result).resolves.toMatchObject({ error: { code: "SERVICE_UNAVAILABLE" } });
    expect(fetcher.mock.calls.filter(([url]) => String(url).endsWith("higgins.chat"))).toHaveLength(0);
    expect(mod.getCircuitBreakerStatus()).toMatchObject({ state: "CLOSED", failureCount: 0 });
  });
  it("fails a failed HALF_OPEN probe and permits a new two-success cycle after cooldown", async () => {
    await cooldown();
    fetcher.mockImplementation(async () => json({}, 503));
    await expect(caller().getBuilding({})).rejects.toMatchObject({ code: "SERVICE_UNAVAILABLE" });
    expect(mod.getCircuitBreakerStatus().state).toBe("OPEN");
    vi.mocked(Date.now).mockReturnValue(mod.getCircuitBreakerStatus().lastFailureTime + 30_001);
    fetcher.mockImplementation(async () => wire({ recovered: true }));
    await caller().getBuilding({}); expect(mod.getCircuitBreakerStatus().state).toBe("HALF_OPEN");
    await caller().getBuilding({}); expect(mod.getCircuitBreakerStatus().state).toBe("CLOSED");
  });
  it.each([null, undefined, new Map([["a", 1]]), new Set(["a"]), { date: new Date("2026-01-01"), missing: undefined }])("keeps valid SuperJSON output %j", async value => {
    fetcher.mockImplementation(async () => wire(value));
    await expect(caller().getBuilding({})).resolves.toEqual(value);
  });
  it("rejects an oversized PDF before any status/provider request but preserves exactly 10 MB including padding", async () => {
    const size = 10 * 1024 * 1024;
    const max = Buffer.alloc(size, 0x61).toString("base64");
    const over = Buffer.alloc(size + 1, 0x61).toString("base64");
    await expect(caller({ [header]: token }).uploadPdf({ base64: over })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(fetcher).not.toHaveBeenCalled();
    fetcher.mockImplementation(async url => String(url).endsWith("/api/device/status") ? json(status) : wire({ fixture: true }));
    await expect(caller({ [header]: token }).uploadPdf({ base64: max })).resolves.toEqual({ fixture: true });
    expect(fetcher).toHaveBeenCalledTimes(2);
  });
});
