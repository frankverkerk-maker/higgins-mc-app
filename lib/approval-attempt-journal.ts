import { parseCommandApprovals, type CommandApproval, type ApprovalDecision, type ApprovalOutcome } from "./command-home-state";
import { runOwnerStorageOperation } from "./owner-storage-queue";

type Storage = { getItem(key: string): Promise<string | null>; setItem(key: string, value: string): Promise<void> };
export type ApprovalAttempt = { id: string; action: ApprovalDecision; state: ApprovalOutcome["state"] | "sending" };
const MAX_ATTEMPTS = 2000;
export function approvalAttemptStorageKey(owner: string) {
  if (!owner.trim()) throw new Error("OWNER_REQUIRED");
  return `@higgins_approval_attempts_v1:${encodeURIComponent(owner)}`;
}

/** Minimal no-replay tombstones: no names, card contents, credentials or responses.
 * Retained across local logout so reconnect cannot resend an uncertain decision.
 * Uses the same stable adapter queue as history; no MC receipt is fabricated. */
export class ApprovalAttemptJournal {
  constructor(private readonly storage: Storage) {}
  private async load(owner: string): Promise<ApprovalAttempt[]> {
    const raw = await this.storage.getItem(approvalAttemptStorageKey(owner));
    if (raw === null) return [];
    if (raw.length > 1_000_000) throw new Error("APPROVAL_JOURNAL_INVALID");
    const parsed = JSON.parse(raw);
    if (parsed?.version !== 1 || !Array.isArray(parsed.attempts) || parsed.attempts.length > MAX_ATTEMPTS) throw new Error("APPROVAL_JOURNAL_INVALID");
    const ids = new Set<string>();
    return parsed.attempts.map((entry: ApprovalAttempt) => {
      if (!entry || typeof entry.id !== "string" || !entry.id.trim() || entry.id.length > 256 || ids.has(entry.id)
        || !["approve", "reject"].includes(entry.action) || !["sending", "unknown", "confirmed", "failed", "auth"].includes(entry.state)) throw new Error("APPROVAL_JOURNAL_INVALID");
      ids.add(entry.id);
      return { id: entry.id, action: entry.action, state: entry.state === "sending" ? "unknown" : entry.state };
    });
  }
  read(owner: string) { return runOwnerStorageOperation(this.storage, () => this.load(owner)); }
  claim(owner: string, item: CommandApproval, action: ApprovalDecision, isCurrent: () => boolean): Promise<ApprovalAttempt | null> {
    return runOwnerStorageOperation(this.storage, async () => {
      if (!isCurrent() || !parseCommandApprovals([item]) || !["approve", "reject"].includes(action)) return null;
      const attempts = await this.load(owner);
      if (!isCurrent()) return null;
      const existing = attempts.find(entry => entry.id === item.id);
      if (existing) return existing;
      if (attempts.length >= MAX_ATTEMPTS) throw new Error("APPROVAL_JOURNAL_FULL");
      const attempt: ApprovalAttempt = { id: item.id, action, state: "sending" };
      await this.storage.setItem(approvalAttemptStorageKey(owner), JSON.stringify({ version: 1, attempts: [...attempts, attempt] }));
      // If lifecycle changed during the write, leave the no-replay tombstone,
      // but never dispatch under the new owner or resurrect private card data.
      return isCurrent() ? attempt : null;
    });
  }
  finish(owner: string, id: string, outcome: ApprovalOutcome, isCurrent: () => boolean) {
    return runOwnerStorageOperation(this.storage, async () => {
      if (!isCurrent()) return;
      const attempts = await this.load(owner);
      if (!isCurrent()) return;
      if (!attempts.some(entry => entry.id === id)) throw new Error("APPROVAL_ATTEMPT_REQUIRED");
      await this.storage.setItem(approvalAttemptStorageKey(owner), JSON.stringify({ version: 1, attempts: attempts.map(entry => entry.id === id ? { ...entry, state: outcome.state } : entry) }));
    });
  }
}
