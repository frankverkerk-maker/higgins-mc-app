import { commandChatStorageKey } from "./command-task-client";
import { clearOwnerDocumentLibrary } from "./document-library";
import { runOwnerStorageOperation } from "./owner-storage-queue";

export function ownerVoiceCloneKey(owner: string) {
  if (!owner.trim()) throw new Error("OWNER_REQUIRED");
  return `@higgins_settings_voice_clone_id_v1:${encodeURIComponent(owner)}`;
}

type CleanupOptions = {
  owner: string | null;
  storage: { removeItem(key: string): Promise<void> };
  removeDeviceSession(): Promise<void>;
  clearOwnerRequests?(owner: string): Promise<void>;
};

/** Local unlinking only; never server revocation, resource deletion or task stop. */
export async function cleanupLocalSession(options: CleanupOptions): Promise<void> {
  const work: Promise<unknown>[] = [options.removeDeviceSession(), options.storage.removeItem("higgins_user_name")];
  if (options.owner) {
    const owner = options.owner;
    // Keep unmigrated global/legacy data and its ownership markers intact.
    work.push(runOwnerStorageOperation(options.storage, async () => {
      const results = await Promise.allSettled([commandChatStorageKey(owner), ownerVoiceCloneKey(owner)].map(key => options.storage.removeItem(key)));
      if (results.some(result => result.status === "rejected")) throw new Error("OWNER_HISTORY_CLEANUP_INCOMPLETE");
    }));
    work.push(clearOwnerDocumentLibrary(options.storage, owner));
    // Outbox removal must also invalidate the existing client's in-memory and
    // pending results; a direct storage filter alone would resurrect records.
    work.push(options.clearOwnerRequests ? options.clearOwnerRequests(owner) : Promise.reject(new Error("OWNER_OUTBOX_CLEANUP_UNAVAILABLE")));
  }
  const results = await Promise.allSettled(work);
  if (results.some(result => result.status === "rejected")) throw new Error("LOCAL_LOGOUT_INCOMPLETE");
}
