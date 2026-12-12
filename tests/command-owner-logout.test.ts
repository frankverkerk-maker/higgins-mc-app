import { describe, expect, it, vi } from "vitest";
import superjson from "superjson";
import { CommandTaskClient, createCommandTransport, type Session, type Storage } from "../lib/command-task-client";
import { cleanupLocalSession } from "../lib/local-session-cleanup";

const KEY = "@higgins_command_requests_v1";
const A = "fixture-owner-a", B = "fixture-owner-b";
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  return { promise, resolve };
}
const wire = (value: unknown) => new Response(JSON.stringify({ result: { data: superjson.serialize(value) } }));
function fixture() {
  const data = new Map<string, string>();
  let session: Session = { owner: A, headers: { "x-higgins-device-session": "opaque-fixture-only" } };
  const storage: Storage = {
    getItem: vi.fn(async key => data.get(key) ?? null),
    setItem: vi.fn(async (key, value) => { data.set(key, value); }),
  };
  const fetcher = vi.fn<typeof fetch>(async () => wire({ reply: "Fixture complete", status: "completed" }));
  const readSession = vi.fn(async () => session);
  const transport = createCommandTransport({ session: readSession, fetch: fetcher as unknown as typeof fetch });
  const client = new CommandTaskClient(storage, transport);
  return { data, storage, fetcher, readSession, transport, client, setOwner: (owner: string) => { session = { ...session, owner }; } };
}
async function both(f: ReturnType<typeof fixture>) {
  const a = await f.client.enqueue({ message: "A private fixture" }, undefined, "fixture_owner_a_request");
  f.setOwner(B);
  const b = await f.client.enqueue({ message: "B private fixture" }, undefined, "fixture_owner_b_request");
  f.setOwner(A);
  return { a, b };
}

describe("actual command client plus local logout integration", () => {
  it("removes only the active owner's journal and memory, preserving the other owner", async () => {
    const f = fixture(); const { b } = await both(f);
    await f.client.clearOwner(A);
    expect(await f.client.load()).toEqual([b]);
    expect(JSON.parse(f.data.get(KEY)!)).toEqual([b]);
    expect(await new CommandTaskClient(f.storage, f.transport).load()).toEqual([b]);
    expect(f.fetcher).not.toHaveBeenCalled();
  });
  it("ignores an already sent response after logout without resurrecting or emitting the owner", async () => {
    const f = fixture(); const { a, b } = await both(f);
    const response = deferred<Response>(); f.fetcher.mockImplementationOnce(() => response.promise);
    const active = f.client.advance(a.requestId); const observed = active.catch(error => error);
    await vi.waitFor(() => expect(f.fetcher).toHaveBeenCalledTimes(1));
    await f.client.clearOwner(A);
    const events: unknown[] = []; f.client.subscribe(records => events.push(records));
    response.resolve(wire({ reply: "Late private A response", status: "completed" }));
    expect(await observed).toMatchObject({ kind: "auth" });
    expect(await f.client.load()).toEqual([b]);
    expect(JSON.parse(f.data.get(KEY)!)).toEqual([b]);
    expect(JSON.stringify(events)).not.toContain("Late private A response");
    expect(f.fetcher).toHaveBeenCalledTimes(1);
  });
  it("serializes cleanup after a held pre-send write and prevents a late POST", async () => {
    const f = fixture(); const { a, b } = await both(f);
    const held = deferred<void>(); const entered = deferred<void>();
    let block = true;
    f.storage.setItem = vi.fn(async (key, value) => {
      if (block) { block = false; entered.resolve(); await held.promise; }
      f.data.set(key, value);
    });
    const active = f.client.advance(a.requestId); const observed = active.catch(error => error);
    await entered.promise;
    const clearing = f.client.clearOwner(A);
    held.resolve();
    await clearing;
    expect(await observed).toMatchObject({ kind: "auth" });
    expect(f.fetcher).not.toHaveBeenCalled();
    expect(JSON.parse(f.data.get(KEY)!)).toEqual([b]);
  });
  it("invalidates an enqueue waiting on the old owner session", async () => {
    const f = fixture(); await f.client.load();
    const session = deferred<Session>(); const entered = deferred<void>();
    f.transport.session = async () => { entered.resolve(); return session.promise; };
    const enqueue = f.client.enqueue({ message: "Must not be reinserted" }); const observed = enqueue.catch(error => error);
    await entered.promise; await f.client.clearOwner(A);
    session.resolve({ owner: A, headers: {} });
    expect(await observed).toMatchObject({ kind: "auth" });
    expect(await f.client.load()).toEqual([]);
    expect(JSON.parse(f.data.get(KEY)!)).toEqual([]);
  });
  it("filters a delayed initial read before it can restore the cleared owner", async () => {
    const f = fixture(); const { b } = await both(f); const raw = f.data.get(KEY)!;
    const held = deferred<string | null>(); f.storage.getItem = vi.fn(() => held.promise);
    const fresh = new CommandTaskClient(f.storage, f.transport);
    const loading = fresh.load(); const clearing = fresh.clearOwner(A);
    held.resolve(raw); await clearing;
    expect(await loading).toEqual([b]);
    expect(await fresh.load()).toEqual([b]);
    expect(JSON.parse(f.data.get(KEY)!)).toEqual([b]);
  });
  it("runs the real client cleanup through the shared logout helper", async () => {
    const f = fixture(); const { b } = await both(f);
    f.data.set("higgins_docs_library", "unmigrated-legacy");
    const removed: string[] = []; const unlink = vi.fn(async () => {});
    await cleanupLocalSession({ owner: A,
      storage: { removeItem: async key => { removed.push(key); f.data.delete(key); } },
      removeDeviceSession: unlink, clearOwnerRequests: owner => f.client.clearOwner(owner) });
    expect(unlink).toHaveBeenCalledTimes(1);
    expect(removed.some(key => key.includes(B))).toBe(false);
    expect(f.data.get("higgins_docs_library")).toBe("unmigrated-legacy");
    expect(JSON.parse(f.data.get(KEY)!)).toEqual([b]);
  });
  it("reports failed journal cleanup rather than claiming successful logout", async () => {
    const f = fixture(); await both(f);
    f.storage.setItem = vi.fn(async () => { throw new Error("fixture storage failure"); });
    await expect(f.client.clearOwner(A)).rejects.toMatchObject({ kind: "storage" });
    expect((await f.client.load()).every(record => record.owner === B)).toBe(true);
    expect(f.fetcher).not.toHaveBeenCalled();
  });
  it("allows a genuinely new operation after completed cleanup without restoring old records", async () => {
    const f = fixture(); await both(f); await f.client.clearOwner(A);
    const next = await f.client.enqueue({ message: "New A login" }, undefined, "fixture_new_owner_a_request");
    expect(await f.client.advance(next.requestId)).toMatchObject({ state: "completed" });
    const records = await f.client.load();
    expect(records.filter(record => record.owner === A)).toHaveLength(1);
    expect(records.find(record => record.owner === A)?.requestId).toBe(next.requestId);
  });
});

it("does not POST after logout while the actual transport is awaiting its session reader", async () => {
  const f = fixture(); const { a } = await both(f);
  const held = deferred<Session>(); const entered = deferred<void>();
  f.readSession.mockResolvedValueOnce({ owner: A, headers: {} }).mockImplementationOnce(() => { entered.resolve(); return held.promise; });
  const work = f.client.advance(a.requestId); const observed = work.catch(error => error);
  await entered.promise; await f.client.clearOwner(A);
  held.resolve({ owner: A, headers: {} });
  expect(await observed).toMatchObject({ kind: "auth" });
  expect(f.fetcher).not.toHaveBeenCalled();
});
