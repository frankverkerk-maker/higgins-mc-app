import { describe, expect, it, vi } from "vitest";
import superjson from "superjson";
import { adoptLegacyChatHistory, commandChatStorageKey, CommandError, CommandTaskClient, createCommandTransport, type Storage } from "../lib/command-task-client";
import { runOwnerStorageOperation } from "../lib/owner-storage-queue";
import { cleanupLocalSession } from "../lib/local-session-cleanup";

const A = "synthetic-owner-A", B = "synthetic-owner-B";
const LEGACY = "higgins_chat_history_v2";
const BINDING = "@higgins_legacy_chat_owner_v1";
const IMPORTED = "@higgins_legacy_chat_imported_v1";
const JOURNAL = "@higgins_command_requests_v1";
const message = (id: string) => ({ id, timestamp: "2026-12-12T10:00:00Z", content: id });
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  return { promise, resolve };
}
function storageFixture() {
  const data = new Map<string, string>();
  const storage = {
    getItem: vi.fn(async (key: string) => data.get(key) ?? null),
    setItem: vi.fn(async (key: string, value: string) => { data.set(key, value); }),
    removeItem: vi.fn(async (key: string) => { data.delete(key); }),
  };
  data.set(LEGACY, JSON.stringify([message("legacy")]));
  data.set(commandChatStorageKey(A), JSON.stringify([message("existing")]));
  return { storage, data };
}
// The extra argument is the compatible lifecycle extension. The cast lets the
// same product regression run red against the original two-argument helper.
const adopt = adoptLegacyChatHistory as (storage: Storage, owner: string, ensureCurrent?: () => void) => ReturnType<typeof adoptLegacyChatHistory>;

describe("legacy adoption on the real shared owner-storage queue", () => {
  it.each([BINDING, LEGACY, commandChatStorageKey(A)])("rechecks lifecycle after held read %s, before writing anything", async keyToHold => {
    const f = storageFixture();
    const held = deferred<void>(), entered = deferred<void>();
    let epoch = 1;
    const captured = epoch;
    f.storage.getItem.mockImplementation(async key => {
      if (key === keyToHold) { entered.resolve(); await held.promise; }
      return f.data.get(key) ?? null;
    });
    const result = adopt(f.storage, A, () => { if (epoch !== captured) throw new CommandError("auth"); }).catch(error => error);
    await entered.promise; epoch += 2; held.resolve();
    expect(await result).toMatchObject({ kind: "auth" });
    expect(f.storage.setItem).not.toHaveBeenCalled();
    expect(f.data.has(BINDING)).toBe(false);
  });

  it("orders cleanup after a held adoption write, fences logout and never resurrects history", async () => {
    const f = storageFixture();
    const held = deferred<void>(), entered = deferred<void>();
    let current = true;
    const guard = () => { if (!current) throw new CommandError("auth"); };
    f.storage.setItem.mockImplementation(async (key, value) => {
      if (key === commandChatStorageKey(A)) { entered.resolve(); await held.promise; }
      f.data.set(key, value);
    });
    const adoption = adopt(f.storage, A, guard).then(value => ({ value }), error => ({ error }));
    await entered.promise;
    current = false; // Immediate local invalidation, before awaited cleanup.
    let cleaned = false;
    const cleanup = cleanupLocalSession({ owner: A, storage: f.storage,
      removeDeviceSession: async () => {}, clearOwnerRequests: async () => {},
    }).then(() => { cleaned = true; });
    // Let all already-runnable cleanup microtasks finish; no timers or devices.
    for (let i = 0; i < 30; i++) await Promise.resolve();
    const cleanedBeforeRelease = cleaned;
    held.resolve();
    await cleanup;
    const result = await adoption;
    expect(cleanedBeforeRelease).toBe(false);
    expect(result).toMatchObject({ error: { kind: "auth" } });
    expect(f.data.has(commandChatStorageKey(A))).toBe(false);
    expect(f.data.has(IMPORTED)).toBe(false);
    expect(f.data.get(LEGACY)).toBe(JSON.stringify([message("legacy")]));
    expect(f.data.get(BINDING)).toBe(A); // Keep existing ownership markers.
  });

  it("does not overwrite a new chat save queued during a held adoption write", async () => {
    const f = storageFixture();
    const held = deferred<void>(), entered = deferred<void>();
    let first = true;
    f.storage.setItem.mockImplementation(async (key, value) => {
      if (key === commandChatStorageKey(A) && first) { first = false; entered.resolve(); await held.promise; }
      f.data.set(key, value);
    });
    const adoption = adopt(f.storage, A);
    await entered.promise;
    let saved = false;
    // Same stable adapter and queue as chat's existing setItem callsite.
    const save = runOwnerStorageOperation(f.storage, async () => {
      await f.storage.setItem(commandChatStorageKey(A), JSON.stringify([message("existing"), message("new-chat")]));
      saved = true;
    });
    for (let i = 0; i < 10; i++) await Promise.resolve();
    const savedBeforeRelease = saved;
    held.resolve();
    await Promise.all([adoption, save]);
    expect(savedBeforeRelease).toBe(false);
    expect(JSON.parse(f.data.get(commandChatStorageKey(A))!).map((item: { id: string }) => item.id)).toEqual(["existing", "new-chat"]);
  });

  it("reads and merges the latest history only after an earlier queued chat write", async () => {
    const f = storageFixture();
    const held = deferred<void>(), entered = deferred<void>();
    const save = runOwnerStorageOperation(f.storage, async () => {
      entered.resolve(); await held.promise;
      await f.storage.setItem(commandChatStorageKey(A), JSON.stringify([message("existing"), message("new-chat")]));
    });
    await entered.promise;
    const adoption = adopt(f.storage, A);
    for (let i = 0; i < 10; i++) await Promise.resolve();
    held.resolve();
    await save;
    const result = await adoption;
    expect(result.map(item => item.id)).toEqual(["legacy", "existing", "new-chat"]);
    expect(JSON.parse(f.data.get(commandChatStorageKey(A))!)).toEqual(result);
  });

  it("binds overlapping owner adoptions exclusively, preserving source and metadata", async () => {
    const f = storageFixture();
    const outcomes = await Promise.allSettled([adopt(f.storage, A), adopt(f.storage, B)]);
    expect(outcomes[0].status).toBe("fulfilled");
    expect(outcomes[1]).toMatchObject({ status: "rejected", reason: { kind: "forbidden" } });
    expect(f.data.has(commandChatStorageKey(B))).toBe(false);
    expect(f.data.get(BINDING)).toBe(A);
    expect(f.data.get(IMPORTED)).toBe(A);
    expect(f.data.get(LEGACY)).toBe(JSON.stringify([message("legacy")]));
  });

  it("checks the captured lifecycle inside the queue before any legacy reads or writes", async () => {
    const f = storageFixture();
    const held = deferred<void>(), entered = deferred<void>();
    const blocker = runOwnerStorageOperation(f.storage, async () => { entered.resolve(); await held.promise; });
    await entered.promise;
    let epoch = 1;
    const expected = epoch;
    const adoption = adopt(f.storage, A, () => { if (epoch !== expected) throw new CommandError("auth"); }).catch(error => error);
    epoch += 2; // A -> B -> A still invalidates the original action.
    held.resolve(); await blocker;
    expect(await adoption).toMatchObject({ kind: "auth" });
    expect(f.storage.getItem).not.toHaveBeenCalled();
    expect(f.storage.setItem).not.toHaveBeenCalled();
    expect(f.data.has(BINDING)).toBe(false);
  });

  it.each([BINDING, commandChatStorageKey(A), IMPORTED])("checks lifecycle after each held write: %s", async keyToHold => {
    const f = storageFixture();
    const held = deferred<void>(), entered = deferred<void>();
    let current = true;
    f.storage.setItem.mockImplementation(async (key, value) => {
      if (key === keyToHold) { entered.resolve(); await held.promise; }
      f.data.set(key, value);
    });
    const result = adopt(f.storage, A, () => { if (!current) throw new CommandError("auth"); }).catch(error => error);
    await entered.promise; current = false; held.resolve();
    expect(await result).toMatchObject({ kind: "auth" });
    const keys = f.storage.setItem.mock.calls.map(([key]) => key);
    expect(keys[keys.length - 1]).toBe(keyToHold);
    expect(f.data.get(LEGACY)).toBe(JSON.stringify([message("legacy")]));
  });

  it("serializes duplicate same-owner adoption without losing existing metadata", async () => {
    const f = storageFixture();
    const metadata = { ...message("legacy"), type: "pdf", pdfFileName: "preserved.pdf", pendingDocDelegation: { targetAgent: "Higgins" } };
    f.data.set(LEGACY, JSON.stringify([metadata]));
    const outcomes = await Promise.all([adopt(f.storage, A), adopt(f.storage, A)]);
    expect(outcomes[0]).toEqual(outcomes[1]);
    expect(JSON.parse(f.data.get(commandChatStorageKey(A))!)).toEqual([metadata, message("existing")]);
  });
});

const wire = (value: unknown) => new Response(JSON.stringify({ result: { data: superjson.serialize(value) } }));
function commandFixture() {
  const data = new Map<string, string>();
  const storage: Storage = {
    getItem: vi.fn(async key => data.get(key) ?? null),
    setItem: vi.fn(async (key, value) => { data.set(key, value); }),
  };
  const fetcher = vi.fn<typeof fetch>();
  const transport = createCommandTransport({ session: async () => ({ owner: A, headers: {} }), fetch: fetcher as unknown as typeof fetch });
  return { data, storage, fetcher, transport, client: new CommandTaskClient(storage, transport) };
}

describe("terminal journal recovery retries only local persistence", () => {
  it("keeps a terminal commit dirty through two failures and coalesces concurrent local retries", async () => {
    const f = commandFixture();
    f.fetcher.mockResolvedValueOnce(wire({ reply: "Actual response", status: "completed" }));
    const record = await f.client.enqueue({ message: "synthetic" }, undefined, "synthetic_request_04");
    const save = f.storage.setItem;
    let failures = 2;
    f.storage.setItem = vi.fn(async (key, value) => {
      if (JSON.parse(value)[0]?.state === "completed" && failures-- > 0) throw new Error("synthetic storage full");
      await save(key, value);
    });
    const events: unknown[] = [];
    f.client.subscribe(records => events.push(records));
    await expect(f.client.advance(record.requestId)).rejects.toMatchObject({ kind: "storage" });
    events.length = 0;
    await expect(f.client.resume()).rejects.toMatchObject({ kind: "storage" });
    expect(events).toEqual([]);
    const results = await Promise.all([f.client.advance(record.requestId), f.client.advance(record.requestId), f.client.resume()]);
    expect(results).toHaveLength(3);
    expect(events).toHaveLength(1);
    expect(JSON.parse(f.data.get(JOURNAL)!)[0]).toMatchObject({ state: "completed", requestId: record.requestId });
    expect(f.fetcher).toHaveBeenCalledTimes(1);
  });

  it("fences logout during a held local terminal retry without resurrecting or emitting the revoked owner", async () => {
    const f = commandFixture();
    f.fetcher.mockResolvedValueOnce(wire({ reply: "Old owner terminal response", status: "completed" }));
    const record = await f.client.enqueue({ message: "synthetic" }, undefined, "synthetic_request_05");
    const save = f.storage.setItem;
    let failed = false;
    const held = deferred<void>(), entered = deferred<void>();
    f.storage.setItem = vi.fn(async (key, value) => {
      if (JSON.parse(value)[0]?.state === "completed") {
        if (!failed) { failed = true; throw new Error("synthetic storage full"); }
        entered.resolve(); await held.promise;
      }
      await save(key, value);
    });
    await expect(f.client.advance(record.requestId)).rejects.toMatchObject({ kind: "storage" });
    const retry = f.client.resume().catch(error => error);
    await entered.promise;
    const clearing = f.client.clearOwner(A);
    const events: unknown[] = [];
    f.client.subscribe(records => events.push(records));
    held.resolve(); await clearing;
    expect(await retry).toMatchObject({ kind: "auth" });
    expect(await f.client.load()).toEqual([]);
    expect(JSON.parse(f.data.get(JOURNAL)!)).toEqual([]);
    expect(JSON.stringify(events)).not.toContain("Old owner terminal response");
    expect(f.fetcher).toHaveBeenCalledTimes(1);
  });

  it.each(["completed", "failed"] as const)("retries a failed %s commit and emits before terminal return, without POST or another GET", async state => {
    const f = commandFixture();
    f.fetcher.mockResolvedValueOnce(wire({ reply: "Ontvangen", status: "processing", delegation: { taskId: "synthetic-task", agent: "Higgins" } }));
    const record = await f.client.enqueue({ message: "synthetic" }, undefined, "synthetic_request_01");
    await f.client.advance(record.requestId);
    const relaunched = new CommandTaskClient(f.storage, f.transport);
    const events: unknown[] = [];
    relaunched.subscribe(records => events.push(records));
    f.fetcher.mockResolvedValueOnce(wire({ taskId: "synthetic-task", status: state, agentStatus: state === "completed" ? "stopped" : "error", lastMessage: "Actual terminal result" }));
    const save = f.storage.setItem;
    let failed = false;
    f.storage.setItem = vi.fn(async (key, value) => {
      if (!failed && JSON.parse(value)[0].state === state) { failed = true; throw new Error("synthetic storage full"); }
      await save(key, value);
    });
    await expect(relaunched.resume()).rejects.toMatchObject({ kind: "storage" });
    expect(JSON.parse(f.data.get(JOURNAL)!)[0].state).toBe("processing");
    expect(events).toEqual([]);
    expect((await relaunched.resume())[0].state).toBe(state);
    expect(JSON.parse(f.data.get(JOURNAL)!)[0].state).toBe(state);
    expect(events).toHaveLength(1);
    const persistedEvents = JSON.stringify(events);
    expect(persistedEvents).toContain("Actual terminal result");
    await relaunched.resume(true);
    expect(events).toHaveLength(1);
    expect(f.fetcher.mock.calls.map(([, init]) => init?.method)).toEqual(["POST", "GET"]);
    const fresh = new CommandTaskClient(f.storage, f.transport);
    expect((await fresh.resume())[0].state).toBe(state);
    expect(f.fetcher).toHaveBeenCalledTimes(2);
  });

  it("retries an immediate completion commit without replaying the original chat POST", async () => {
    const f = commandFixture();
    f.fetcher.mockResolvedValueOnce(wire({ reply: "  Actual response  ", status: "completed" }));
    const record = await f.client.enqueue({ message: "synthetic" }, undefined, "synthetic_request_02");
    const save = f.storage.setItem;
    let failed = false;
    f.storage.setItem = vi.fn(async (key, value) => {
      if (!failed && JSON.parse(value)[0].state === "completed") { failed = true; throw new Error("synthetic storage full"); }
      await save(key, value);
    });
    await expect(f.client.advance(record.requestId)).rejects.toMatchObject({ kind: "storage" });
    expect(JSON.parse(f.data.get(JOURNAL)!)[0].state).toBe("sending");
    expect((await f.client.resume())[0]).toMatchObject({ state: "completed", response: { reply: "  Actual response  " } });
    expect(JSON.parse(f.data.get(JOURNAL)!)[0].state).toBe("completed");
    expect(f.fetcher).toHaveBeenCalledTimes(1);
  });

  it.each(["   ", "\n\t", "\u00a0"])('rejects whitespace reply %j as protocol/unknown, never completed or replayed', async reply => {
    const f = commandFixture();
    f.fetcher.mockResolvedValueOnce(wire({ reply, status: "completed" }));
    const record = await f.client.enqueue({ message: "synthetic" }, undefined, "synthetic_request_03");
    expect(await f.client.advance(record.requestId)).toMatchObject({ state: "blocked", failure: "protocol" });
    expect(JSON.parse(f.data.get(JOURNAL)!)[0]).toMatchObject({ state: "blocked", failure: "protocol" });
    expect((await f.client.resume(true))[0]).toMatchObject({ state: "blocked", failure: "receipt_unknown" });
    expect(f.fetcher).toHaveBeenCalledTimes(1);
  });
});
