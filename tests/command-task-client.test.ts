import { describe, expect, it, vi } from "vitest";
import superjson from "superjson";
import { CommandTaskClient, CommandError, commandChatStorageKey, adoptLegacyChatHistory, createCommandTransport, MC_ORIGIN, unwrapCommandResponse, type Session, type Storage } from "../lib/command-task-client";

const wire = (value: unknown) => new Response(JSON.stringify({ result: { data: superjson.serialize(value) } }), { status: 200 });
function fixture(responses: Array<Response | Error>) {
  const data = new Map<string, string>();
  const storage: Storage = {
    getItem: vi.fn(async key => data.get(key) ?? null),
    setItem: vi.fn(async (key, value) => { data.set(key, value); }),
  };
  let session: Session = { owner: "fixture-owner-a", headers: { "X-Test-Session": "fixture-session-a" } };
  const fetcher = vi.fn(async (_url: RequestInfo | URL, _init?: RequestInit) => {
    const response = responses.shift();
    if (!response) throw new Error("Unexpected external request in test");
    if (response instanceof Error) throw response;
    return response;
  });
  const transport = createCommandTransport({ session: async () => session, fetch: fetcher });
  return { data, storage, fetcher, transport, client: new CommandTaskClient(storage, transport), changeSession: (next: Session) => { session = next; } };
}
const receipt = { reply: "Ontvangen", status: "processing", delegation: { taskId: "cc_fixture_task", agent: "Higgins" } };
const done = { taskId: "cc_fixture_task", status: "completed", agentStatus: "stopped", lastMessage: "Kort", higginsResponse: "Volledig eindresultaat" };

describe("existing higgins.* client wire contract — no real engine/DB/device", () => {
  it("pins exact authorised MC origin, namespace and non-batched SuperJSON", async () => {
    const f = fixture([wire(receipt)]);
    await f.transport.chat({ message: "fixture", requestId: "fixture_request_01" }, "fixture-owner-a");
    const [url, init] = f.fetcher.mock.calls[0];
    expect(url).toBe(`${MC_ORIGIN}/api/trpc/higgins.chat`);
    expect(init).toMatchObject({ method: "POST", credentials: "include", redirect: "error", headers: { "X-Test-Session": "fixture-session-a" } });
    expect(JSON.parse(init!.body as string).json).toEqual({ message: "fixture", requestId: "fixture_request_01" });
    expect(() => createCommandTransport({ session: async () => ({ owner: "a", headers: {} }), origin: "https://not-authorised.invalid" })).toThrow(CommandError);
  });
  it("unwraps metadata and rejects error/HTML/malformed success envelopes", () => {
    const value = { date: new Date("2026-12-12T00:00:00Z"), optional: undefined };
    expect(unwrapCommandResponse({ result: { data: superjson.serialize(value) } })).toEqual(value);
    expect(() => unwrapCommandResponse({ error: { json: { data: { httpStatus: 403 } } } })).toThrow("forbidden");
    expect(() => unwrapCommandResponse({ reply: "not an envelope" })).toThrow("protocol");
  });
  it.each([[401, "auth"], [403, "forbidden"], [412, "quota"], [429, "quota"], [503, "provider"]] as const)("shows HTTP %i without silently retrying or starting another engine", async (status, kind) => {
    const f = fixture([new Response("external fixture", { status })]);
    const item = await f.client.enqueue({ message: "fixture" });
    const next = await f.client.advance(item.requestId);
    expect(next).toMatchObject({ state: "blocked", failure: kind });
    await f.client.resume();
    expect(f.fetcher).toHaveBeenCalledTimes(1);
  });
  it("aborts one timed-out request without an automatic resend", async () => {
    let calls = 0;
    const transport = createCommandTransport({ session: async () => ({ owner: "a", headers: {} }), timeoutMs: 5,
      fetch: async (_url, init) => { calls++; return new Promise<Response>((_resolve, reject) => init!.signal!.addEventListener("abort", () => reject(new Error("abort fixture")))); } });
    await expect(transport.chat({ message: "fixture", requestId: "fixture_timeout" }, "a")).rejects.toMatchObject({ kind: "timeout" });
    expect(calls).toBe(1);
  });
  it("requires a real task ID in a processing receipt", async () => {
    const f = fixture([wire({ reply: "received", status: "processing" })]);
    const item = await f.client.enqueue({ message: "fixture" });
    expect(await f.client.advance(item.requestId)).toMatchObject({ state: "blocked", failure: "protocol" });
  });
});

describe("durable client acceptance and lifecycle", () => {
  it("persists requestId before send, treats receipt as processing, resumes only the real task after relaunch", async () => {
    const f = fixture([wire(receipt), wire(done)]);
    const item = await f.client.enqueue({ message: "fixture", language: "de" });
    expect(f.fetcher).not.toHaveBeenCalled();
    expect(JSON.parse([...f.data.values()][0])[0].requestId).toBe(item.requestId);
    expect(await f.client.advance(item.requestId)).toMatchObject({ state: "processing", taskId: "cc_fixture_task" });
    const relaunched = new CommandTaskClient(f.storage, f.transport);
    const [result] = await relaunched.resume();
    expect(result).toMatchObject({ state: "completed", response: { reply: "Volledig eindresultaat" } });
    expect(f.fetcher).toHaveBeenCalledTimes(2);
    const [url, init] = f.fetcher.mock.calls[1];
    expect(String(url)).toContain("/higgins.getTaskStatus?");
    expect(JSON.parse(new URL(String(url)).searchParams.get("input")!).json).toEqual({ taskId: "cc_fixture_task", language: "de" });
    expect(init).toMatchObject({ method: "GET", headers: { "X-Test-Session": "fixture-session-a" } });
    await relaunched.resume(true);
    expect(f.fetcher).toHaveBeenCalledTimes(2);
  });
  it("does not fetch if local persistence failed", async () => {
    const f = fixture([]);
    f.storage.setItem = async () => { throw new Error("fixture storage full"); };
    await expect(f.client.enqueue({ message: "fixture" })).rejects.toMatchObject({ kind: "storage" });
    expect(f.fetcher).not.toHaveBeenCalled();
    expect(await f.client.load()).toEqual([]);
  });
  it("reuses the identical durable ID/payload after a lost acknowledgement, including relaunch", async () => {
    const f = fixture([new TypeError("fixture disconnected after send"), wire(receipt)]);
    const item = await f.client.enqueue({ message: "fixture original", confirmDelegation: { targetAgent: "Higgins", taskDescription: "fixture action" } });
    await f.client.advance(item.requestId);
    const relaunched = new CommandTaskClient(f.storage, f.transport);
    await relaunched.resume();
    expect(f.fetcher).toHaveBeenCalledTimes(1);
    await relaunched.resume(true);
    expect(f.fetcher).toHaveBeenCalledTimes(2);
    expect(f.fetcher.mock.calls[0][1]!.body).toBe(f.fetcher.mock.calls[1][1]!.body);
    expect(JSON.parse(f.fetcher.mock.calls[1][1]!.body as string).json.requestId).toBe(item.requestId);
  });
  it.each(["resume", "resume-explicit", "advance", "advance-explicit"] as const)("never replays ordinary crash-during-send through %s", async entry => {
    const f = fixture([wire(receipt)]);
    const item = await f.client.enqueue({ message: "fixture" });
    const key = [...f.data.keys()][0];
    f.data.set(key, JSON.stringify([{ ...item, state: "sending" }]));
    const relaunched = new CommandTaskClient(f.storage, f.transport);
    const next = entry === "resume" ? (await relaunched.resume())[0]
      : entry === "resume-explicit" ? (await relaunched.resume(true))[0]
      : await relaunched.advance(item.requestId, entry === "advance-explicit");
    expect(next).toMatchObject({ state: "blocked", failure: "receipt_unknown", requestId: item.requestId });
    await relaunched.resume(true);
    await relaunched.advance(item.requestId, true);
    expect(f.fetcher).not.toHaveBeenCalled();
  });
  it("polls a known receipt even if the stored state still says sending", async () => {
    const f = fixture([wire(done)]);
    const item = await f.client.enqueue({ message: "fixture" });
    f.data.set([...f.data.keys()][0], JSON.stringify([{ ...item, state: "sending", taskId: "cc_fixture_task" }]));
    const relaunched = new CommandTaskClient(f.storage, f.transport);
    expect((await relaunched.resume())[0]).toMatchObject({ state: "completed", taskId: "cc_fixture_task" });
    expect(f.fetcher.mock.calls.map(call => call[1]!.method)).toEqual(["GET"]);
  });
  it("requires explicit recovery of a confirmed delegation crash and keeps its original ID", async () => {
    const f = fixture([wire(receipt)]);
    const item = await f.client.enqueue({ message: "fixture", confirmDelegation: { targetAgent: "Higgins", taskDescription: "fixture action" } });
    f.data.set([...f.data.keys()][0], JSON.stringify([{ ...item, state: "sending" }]));
    const relaunched = new CommandTaskClient(f.storage, f.transport);
    expect((await relaunched.resume())[0]).toMatchObject({ state: "blocked", failure: "network" });
    expect(f.fetcher).not.toHaveBeenCalled();
    expect((await relaunched.resume(true))[0]).toMatchObject({ state: "processing", requestId: item.requestId });
    expect(JSON.parse(f.fetcher.mock.calls[0][1]!.body as string).json.requestId).toBe(item.requestId);
  });
  it("coalesces overlapping send/reconnect calls", async () => {
    const f = fixture([wire(receipt)]);
    const item = await f.client.enqueue({ message: "fixture" });
    const results = await Promise.all([f.client.advance(item.requestId), f.client.advance(item.requestId), f.client.resume()]);
    expect(results).toHaveLength(3);
    expect(f.fetcher).toHaveBeenCalledTimes(1);
  });
  it("partitions by owner and takes current session headers on each poll", async () => {
    const f = fixture([wire(receipt), wire(done)]);
    const item = await f.client.enqueue({ message: "fixture" });
    await f.client.advance(item.requestId);
    f.changeSession({ owner: "fixture-owner-b", headers: { "X-Test-Session": "fixture-session-b" } });
    expect(await f.client.resume(true)).toEqual([]);
    await expect(f.client.advance(item.requestId, true)).rejects.toMatchObject({ kind: "auth" });
    expect(f.fetcher).toHaveBeenCalledTimes(1);
    f.changeSession({ owner: "fixture-owner-a", headers: { "X-Test-Session": "fixture-session-refreshed" } });
    await f.client.resume();
    expect(f.fetcher.mock.calls[1][1]!.headers).toMatchObject({ "X-Test-Session": "fixture-session-refreshed" });
  });
  it.each(["not_found", "unavailable"])("does not terminalize or resubmit a task when status is %s", async status => {
    const f = fixture([wire(receipt), wire({ taskId: "cc_fixture_task", status, agentStatus: "error" })]);
    const item = await f.client.enqueue({ message: "fixture" });
    await f.client.advance(item.requestId);
    expect(await f.client.advance(item.requestId)).toMatchObject({ state: "blocked", failure: status, taskId: "cc_fixture_task" });
    expect(f.fetcher.mock.calls.filter(call => call[1]!.method === "POST")).toHaveLength(1);
  });
  it("preserves terminal provider/quota failure and never restarts on reconnect", async () => {
    const f = fixture([wire(receipt), wire({ taskId: "cc_fixture_task", status: "failed", agentStatus: "error", lastMessage: "Forge HTTP412 usage exhausted" })]);
    const item = await f.client.enqueue({ message: "fixture" });
    await f.client.advance(item.requestId);
    expect(await f.client.advance(item.requestId)).toMatchObject({ state: "failed", failure: "quota" });
    await f.client.resume(true);
    expect(f.fetcher).toHaveBeenCalledTimes(2);
  });
  it.each([
    { ...done, taskId: "some_other_task" },
    { ...done, higginsResponse: "", lastMessage: null },
  ])("does not claim completion for mismatched/empty task result", async result => {
    const f = fixture([wire(receipt), wire(result)]);
    const item = await f.client.enqueue({ message: "fixture" });
    await f.client.advance(item.requestId);
    expect(await f.client.advance(item.requestId)).toMatchObject({ state: "blocked", failure: "protocol" });
  });
  it("keeps a legacy immediate reply valid but does not promote router's error reply to success", async () => {
    const f = fixture([wire({ reply: "Direct antwoord" }), wire({ reply: "Er is een fout opgetreden: fixture failure" })]);
    const first = await f.client.enqueue({ message: "fixture one" });
    expect(await f.client.advance(first.requestId)).toMatchObject({ state: "completed" });
    const second = await f.client.enqueue({ message: "fixture two" });
    expect(await f.client.advance(second.requestId)).toMatchObject({ state: "failed", failure: "provider" });
  });
  it.each([
    ["failed", "stopped"], ["completed", "error"], ["processing", "stopped"],
  ])("rejects conflicting task status %s/%s without claiming completion", async (status, agentStatus) => {
    const f = fixture([wire(receipt), wire({ ...done, status, agentStatus })]);
    const item = await f.client.enqueue({ message: "fixture" });
    await f.client.advance(item.requestId);
    expect(await f.client.advance(item.requestId)).toMatchObject({ state: "blocked", failure: "protocol", taskId: "cc_fixture_task" });
    expect(f.fetcher.mock.calls.map(call => call[1]!.method)).toEqual(["POST", "GET"]);
  });
  it.each(["stopped", "error"])("preserves legacy terminal task replies without status: %s", async agentStatus => {
    const f = fixture([wire(receipt), wire({ taskId: "cc_fixture_task", agentStatus, lastMessage: "Legacy result" })]);
    const item = await f.client.enqueue({ message: "fixture" });
    await f.client.advance(item.requestId);
    expect(await f.client.advance(item.requestId)).toMatchObject({ state: agentStatus === "stopped" ? "completed" : "failed" });
  });
  it("does not replay ordinary unknown chat even when reconnect is explicit: cloud compact dispatch is not replay-first", async () => {
    const f = fixture([new TypeError("lost normal ACK")]);
    const item = await f.client.enqueue({ message: "fixture ordinary chat" });
    await f.client.advance(item.requestId);
    expect(await f.client.advance(item.requestId, true)).toMatchObject({ state: "blocked", failure: "receipt_unknown", requestId: item.requestId });
    expect(f.fetcher).toHaveBeenCalledTimes(1);
  });
  it("separates MC auth infrastructure unavailability from provider failure", async () => {
    const f = fixture([new Response(JSON.stringify({ error: { json: { message: "COMMAND_CENTER_AUTH_UNAVAILABLE" } } }), { status: 503 })]);
    const item = await f.client.enqueue({ message: "fixture" });
    expect(await f.client.advance(item.requestId)).toMatchObject({ state: "blocked", failure: "unavailable" });
  });
  it.each([408, 504])("classifies server timeout HTTP %i as timeout", async status => {
    const f = fixture([new Response("fixture", { status })]);
    const item = await f.client.enqueue({ message: "fixture" });
    expect(await f.client.advance(item.requestId)).toMatchObject({ failure: "timeout" });
  });
  it("recovers a fast failed receipt's persisted quota cause by status query, not a second engine start", async () => {
    const f = fixture([wire({ ...receipt, status: "failed", reply: "Kon aanvraag niet afronden" }),
      wire({ taskId: "cc_fixture_task", status: "failed", agentStatus: "error", lastMessage: "429" })]);
    const item = await f.client.enqueue({ message: "fixture" });
    expect(await f.client.advance(item.requestId)).toMatchObject({ state: "failed", failure: "quota", response: { reply: "429" } });
    expect(f.fetcher.mock.calls.map(call => call[1]!.method)).toEqual(["POST", "GET"]);
  });
  it("does not return old-owner records after an owner changes during a poll", async () => {
    const f = fixture([wire(receipt)]);
    const item = await f.client.enqueue({ message: "fixture" });
    await f.client.advance(item.requestId);
    f.fetcher.mockImplementationOnce(async () => {
      f.changeSession({ owner: "fixture-owner-b", headers: {} });
      return wire(done);
    });
    expect(await f.client.resume()).toEqual([]);
  });
  it("rejects context prepared for a different owner before persisting/sending", async () => {
    const f = fixture([]);
    f.changeSession({ owner: "fixture-owner-b", headers: {} });
    await expect(f.client.enqueue({ message: "owner A context" }, "fixture", undefined, "fixture-owner-a")).rejects.toMatchObject({ kind: "auth" });
    expect(f.fetcher).not.toHaveBeenCalled();
    expect(commandChatStorageKey("fixture-owner-a")).not.toBe(commandChatStorageKey("fixture-owner-b"));
    expect(() => commandChatStorageKey("")).toThrow("auth");
  });
  it("preserves legacy attachment metadata and source on explicit local adoption, bound to only one owner", async () => {
    const f = fixture([]);
    const legacy = [{ id: "old-pdf", role: "assistant", type: "pdf", timestamp: "2026-10-12T10:00:00Z", pdfUrl: "https://fixture.invalid/preserved.pdf", pdfFileName: "preserved.pdf" }];
    f.data.set("higgins_chat_history_v2", JSON.stringify(legacy));
    expect(await adoptLegacyChatHistory(f.storage, "fixture-owner-a")).toEqual(legacy);
    expect(JSON.parse(f.data.get(commandChatStorageKey("fixture-owner-a"))!)).toEqual(legacy);
    expect(f.data.get("higgins_chat_history_v2")).toBe(JSON.stringify(legacy));
    await expect(adoptLegacyChatHistory(f.storage, "fixture-owner-b")).rejects.toMatchObject({ kind: "forbidden" });
    expect(f.fetcher).not.toHaveBeenCalled();
  });
  it("publishes immutable snapshots so memoised React status props change on completion", async () => {
    const f = fixture([wire(receipt), wire(done)]);
    const item = await f.client.enqueue({ message: "fixture" });
    await f.client.advance(item.requestId);
    const [before] = await f.client.load();
    expect(before.state).toBe("processing");
    await f.client.advance(item.requestId);
    const [after] = await f.client.load();
    expect(after.state).toBe("completed");
    expect(before.state).toBe("processing");
    expect(after).not.toBe(before);
    expect(after.response).not.toBe(before.response);
  });
});
