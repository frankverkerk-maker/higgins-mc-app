import { describe, expect, it, vi } from "vitest";
import { cleanupLocalSession, ownerVoiceCloneKey } from "../lib/local-session-cleanup";
import { commandChatStorageKey } from "../lib/command-task-client";
import { DocumentLibrary, documentLibraryKey, documentHiddenKey, LEGACY_DOCUMENT_LIBRARY_KEY } from "../lib/document-library";

describe("active-owner local logout cleanup", () => {
  it("removes only active-owner links/history/clone and local display name, preserving other owners and legacy", async () => {
    const owner = "fixture-owner-A";
    const other = "fixture-owner-B";
    const preserved = [LEGACY_DOCUMENT_LIBRARY_KEY, "higgins_chat_history_v2", "@higgins_offline_queue", "@higgins_legacy_chat_owner_v1", "@higgins_settings_voice_clone_id", commandChatStorageKey(other), documentLibraryKey(other), documentHiddenKey(other), ownerVoiceCloneKey(other)];
    const removed = ["higgins_user_name", commandChatStorageKey(owner), documentLibraryKey(owner), documentHiddenKey(owner), ownerVoiceCloneKey(owner)];
    const values = new Map([...preserved, ...removed].map(key => [key, "fixture"]));
    const clearOwnerRequests = vi.fn(async () => {});
    const removeDeviceSession = vi.fn(async () => {});
    await cleanupLocalSession({ owner, storage: { removeItem: async key => { values.delete(key); } }, removeDeviceSession, clearOwnerRequests });
    expect([...values.keys()].sort()).toEqual(preserved.sort());
    expect(clearOwnerRequests).toHaveBeenCalledTimes(1);
    expect(clearOwnerRequests).toHaveBeenCalledWith(owner);
    expect(removeDeviceSession).toHaveBeenCalledTimes(1);
  });
  it("does not guess ownership when MC session is absent", async () => {
    const removeItem = vi.fn(async (_key: string) => {});
    const clearOwnerRequests = vi.fn(async () => {});
    await cleanupLocalSession({ owner: null, storage: { removeItem }, removeDeviceSession: async () => {}, clearOwnerRequests });
    expect(removeItem).toHaveBeenCalledTimes(1);
    expect(removeItem).toHaveBeenCalledWith("higgins_user_name");
    expect(clearOwnerRequests).not.toHaveBeenCalled();
  });
  it("fails honestly when in-memory outbox invalidation is unavailable", async () => {
    await expect(cleanupLocalSession({ owner: "fixture-owner", storage: { removeItem: async () => {} }, removeDeviceSession: async () => {} })).rejects.toThrow("LOCAL_LOGOUT_INCOMPLETE");
  });
  it("attempts other cleanup and reports rejected device/session deletion", async () => {
    const removeItem = vi.fn(async (_key: string) => {});
    await expect(cleanupLocalSession({ owner: "fixture-owner", storage: { removeItem }, clearOwnerRequests: async () => {}, removeDeviceSession: async () => { throw new Error("fixture denied"); } })).rejects.toThrow("LOCAL_LOGOUT_INCOMPLETE");
    expect(removeItem).toHaveBeenCalledTimes(5);
  });
});

describe("document write plus actual logout cleanup integration", () => {
  it("removes after an already-started library write so logged-out data cannot reappear", async () => {
    const owner = "fixture-owner-A", other = "fixture-owner-B";
    let current = owner;
    const values = new Map<string, string>([
      [documentLibraryKey(other), "preserved-other-owner"],
      [LEGACY_DOCUMENT_LIBRARY_KEY, "preserved-legacy"],
    ]);
    let release!: () => void, entered!: () => void;
    const held = new Promise<void>(resolve => { release = resolve; });
    const started = new Promise<void>(resolve => { entered = resolve; });
    const storage = {
      getItem: async (key: string) => values.get(key) ?? null,
      setItem: async (key: string, value: string) => {
        if (key === documentLibraryKey(owner)) { entered(); await held; }
        values.set(key, value);
      },
      removeItem: async (key: string) => { values.delete(key); },
    };
    const library = new DocumentLibrary(storage, async () => ({ owner: current, headers: {} }));
    const writing = library.upsert(owner, [{ id: "fixture-document", fileName: "fixture.pdf", url: "https://files.example.invalid/fixture.pdf", higginsResponse: "Private fixture", uploadedAt: "2026-12-12T00:00:00Z" }]);
    const observed = writing.catch(error => error);
    await started;
    const clearing = cleanupLocalSession({ owner, storage, clearOwnerRequests: async () => {},
      removeDeviceSession: async () => { current = other; } });
    release();
    await clearing; expect(await observed).toMatchObject({ kind: "auth" });
    expect(values.has(documentLibraryKey(owner))).toBe(false);
    expect(values.get(documentLibraryKey(other))).toBe("preserved-other-owner");
    expect(values.get(LEGACY_DOCUMENT_LIBRARY_KEY)).toBe("preserved-legacy");
  });
});
