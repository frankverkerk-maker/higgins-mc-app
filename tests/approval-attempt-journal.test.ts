import { describe, expect, it, vi } from "vitest";
import { ApprovalAttemptJournal, approvalAttemptStorageKey } from "../lib/approval-attempt-journal";
const item = { id: "synthetic-approval", agent: "Fixture", action: "No real action", time: "2026-12-13" };
function fixture() {
  const data = new Map<string, string>();
  return { data, getItem: vi.fn(async (key: string) => data.get(key) ?? null), setItem: vi.fn(async (key: string, value: string) => { data.set(key, value); }) };
}
describe("owner-bound approval tombstones", () => {
  it("persists before dispatch and survives uncertain acknowledgement plus process reconstruction", async () => {
    const storage = fixture(); const first = new ApprovalAttemptJournal(storage);
    expect(await first.claim("A", item, "approve", () => true)).toMatchObject({ state: "sending" });
    const reloaded = new ApprovalAttemptJournal(storage);
    expect(await reloaded.read("A")).toEqual([{ id: item.id, action: "approve", state: "unknown" }]);
    expect(await reloaded.claim("A", item, "reject", () => true)).toMatchObject({ action: "approve", state: "unknown" });
    expect(storage.setItem).toHaveBeenCalledTimes(1);
    expect(await reloaded.read("B")).toEqual([]);
  });
  it("serializes concurrent opposing claims and stores no card contents", async () => {
    const storage = fixture(); const journal = new ApprovalAttemptJournal(storage);
    const attempts = await Promise.all([journal.claim("A", item, "approve", () => true), journal.claim("A", item, "reject", () => true)]);
    expect(attempts.map(value => value?.state)).toEqual(["sending", "unknown"]);
    const bytes = storage.data.get(approvalAttemptStorageKey("A"))!;
    expect(bytes).not.toContain(item.action); expect(bytes).not.toContain(item.agent);
  });
  it("fails closed on storage rejection, malformed journal and invalid or stale claim", async () => {
    const storage = fixture(); const journal = new ApprovalAttemptJournal(storage);
    storage.setItem.mockRejectedValueOnce(new Error("synthetic write rejection"));
    await expect(journal.claim("A", item, "approve", () => true)).rejects.toThrow();
    expect(await journal.claim("A", item, "approve", () => false)).toBeNull();
    expect(await journal.claim("A", { ...item, id: "a1" }, "approve", () => true)).toBeNull();
    storage.data.set(approvalAttemptStorageKey("A"), "{}");
    await expect(journal.claim("A", item, "approve", () => true)).rejects.toThrow("APPROVAL_JOURNAL_INVALID");
  });
  it("retains a no-replay marker but sends nothing after a lifecycle change during write", async () => {
    const storage = fixture(); let current = true;
    storage.setItem.mockImplementationOnce(async (key, value) => { storage.data.set(key, value); current = false; });
    const journal = new ApprovalAttemptJournal(storage);
    expect(await journal.claim("A", item, "approve", () => current)).toBeNull();
    expect(await new ApprovalAttemptJournal(storage).read("A")).toMatchObject([{ state: "unknown" }]);
  });
  it("commits exact local MC outcome without creating a new opportunity after a failed final write", async () => {
    const storage = fixture(); const journal = new ApprovalAttemptJournal(storage);
    await journal.claim("A", item, "approve", () => true);
    storage.setItem.mockRejectedValueOnce(new Error("synthetic terminal write failure"));
    await expect(journal.finish("A", item.id, { state: "confirmed" }, () => true)).rejects.toThrow();
    expect(await new ApprovalAttemptJournal(storage).claim("A", item, "approve", () => true)).toMatchObject({ state: "unknown" });
    await journal.finish("A", item.id, { state: "confirmed" }, () => true);
    expect(await journal.read("A")).toMatchObject([{ state: "confirmed" }]);
  });
});
