import { CommandError, MC_ORIGIN, type Session } from "./command-task-client";
import { MC_DEVICE_SESSION_HEADER, MC_DEVICE_SESSION_KEY } from "./mc-device-session";
import { runOwnerStorageOperation } from "./owner-storage-queue";

export type McDeviceSessionBundle = {
  accessToken: string;
  refreshToken: string;
  accessExpiresAt: number;
  refreshExpiresAt: number;
  scopes: string[];
  deviceId: string;
};
export type McDeviceLoginTicket = Readonly<{ revision: number; generation: number }>;
export type VerifiedMcDeviceSession = McDeviceSessionBundle & {
  origin: typeof MC_ORIGIN;
  ownerId: string;
  paired: true;
  authenticatedAt: number;
};
// Local no-replay marker, never an MC owner/authentication claim. Its containing
// single-key record binds it to exactly the stored refresh credential.
type RefreshClaim = { version: 1; state: "consumed" };
const REFRESH_CLAIM: RefreshClaim = { version: 1, state: "consumed" };
export type McDeviceSessionStorage = {
  getItem(key: string): Promise<string | null>;
  setItem(key: string, value: string): Promise<void>;
  removeItem(key: string): Promise<void>;
};
export type McDeviceSessionManagerOptions = {
  storage: McDeviceSessionStorage;
  fetch: typeof fetch;
  getAuthGeneration?: () => number;
  now?: () => number;
  origin?: string;
  timeoutMs?: number;
};

const ACCESS_MS = 10 * 60_000;
const REFRESH_MS = 8 * 60 * 60_000;
const CLOCK_TOLERANCE_MS = 30_000;
const RETURN_SCOPES = new Set([
  "cc:command:delegate", "cc:contact:create", "cc:approval:read",
  "cc:agent:command", "cc:document:upload",
]);
// Epoch seconds, non-finite values and dates outside JS's supported range are not timestamps.
const epoch = (value: unknown): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 1_000_000_000_000 && value <= 8_640_000_000_000_000;
const text = (value: unknown, max = 512): value is string =>
  typeof value === "string" && value.length > 0 && value.length <= max && !/[\s,\u0000-\u001f\u007f]/u.test(value);
function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new CommandError("protocol");
  return value as Record<string, unknown>;
}
function scopes(value: unknown): string[] {
  if (!Array.isArray(value) || !value.length || value.length > RETURN_SCOPES.size ||
      !value.every(scope => text(scope, 256) && RETURN_SCOPES.has(scope)) || new Set(value).size !== value.length) {
    throw new CommandError("protocol");
  }
  return [...value];
}
function sameScopes(a: string[], b: string[]) {
  return a.length === b.length && a.every(scope => b.includes(scope));
}
function bundle(value: unknown, now: number, allowExpiredAccess = false, allowExpiredRefresh = false): McDeviceSessionBundle {
  const v = object(value);
  if (!text(v.accessToken, 8192) || !text(v.refreshToken, 8192) || !text(v.deviceId) ||
      !epoch(v.accessExpiresAt) || !epoch(v.refreshExpiresAt) ||
      (!allowExpiredAccess && v.accessExpiresAt <= now) || (!allowExpiredRefresh && v.refreshExpiresAt <= now) ||
      v.accessExpiresAt > now + ACCESS_MS + CLOCK_TOLERANCE_MS ||
      v.refreshExpiresAt > now + REFRESH_MS + CLOCK_TOLERANCE_MS || v.accessExpiresAt > v.refreshExpiresAt) {
    throw new CommandError("auth");
  }
  return { accessToken: v.accessToken, refreshToken: v.refreshToken, deviceId: v.deviceId,
    accessExpiresAt: v.accessExpiresAt, refreshExpiresAt: v.refreshExpiresAt, scopes: scopes(v.scopes) };
}
function authenticatedAt(value: unknown, now: number): number {
  // Existing MC status can use an ISO timestamp. Normalize it to epoch milliseconds;
  // arbitrary date strings, epoch-second strings and wrapper envelopes are not accepted.
  const parsed = typeof value === "string" && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/.test(value)
    ? Date.parse(value) : value;
  if (!epoch(parsed) || parsed > now + CLOCK_TOLERANCE_MS) throw new CommandError("auth");
  return parsed;
}
function verifiedRecord(value: unknown, now: number, allowExpiredRefresh = false, allowClaim = false): VerifiedMcDeviceSession {
  const v = object(value);
  // Presence alone is fail-closed, including malformed/unknown claim versions.
  if (!allowClaim && "refreshClaim" in v) throw new CommandError("auth");
  if (v.origin !== MC_ORIGIN || !text(v.ownerId) || v.paired !== true) throw new CommandError("auth");
  const b = bundle(v, now, true, allowExpiredRefresh);
  const at = authenticatedAt(v.authenticatedAt, now);
  if (at > b.accessExpiresAt || b.refreshExpiresAt > at + REFRESH_MS + CLOCK_TOLERANCE_MS) throw new CommandError("auth");
  return { ...b, origin: MC_ORIGIN, ownerId: v.ownerId, paired: true, authenticatedAt: at };
}
type LegacyRecord = { origin: typeof MC_ORIGIN; ownerId: string; deviceId: string; accessToken: string; accessExpiresAt: number };
function legacyRecord(value: unknown, now: number, allowExpired = false): LegacyRecord {
  const v = object(value);
  // A partial full bundle is NOT an access-only legacy record and cannot be downgraded.
  if (["refreshToken", "refreshExpiresAt", "scopes", "paired", "authenticatedAt", "refreshClaim"].some(key => key in v) ||
      v.origin !== MC_ORIGIN || !text(v.ownerId) || !text(v.deviceId) || !text(v.accessToken, 8192) ||
      !epoch(v.accessExpiresAt) || (!allowExpired && v.accessExpiresAt <= now) ||
      v.accessExpiresAt > now + ACCESS_MS + CLOCK_TOLERANCE_MS) throw new CommandError("auth");
  return { origin: MC_ORIGIN, ownerId: v.ownerId, deviceId: v.deviceId, accessToken: v.accessToken, accessExpiresAt: v.accessExpiresAt };
}
function parse(raw: string | null): unknown {
  if (!raw) throw new CommandError("auth");
  try { return JSON.parse(raw); } catch { throw new CommandError("auth"); }
}
function asSession(record: LegacyRecord | VerifiedMcDeviceSession): Session {
  return { owner: record.ownerId, headers: { [MC_DEVICE_SESSION_HEADER]: record.accessToken } };
}
function httpError(status: number): CommandError {
  return new CommandError(status === 401 ? "auth" : status === 403 ? "forbidden" :
    status === 408 || status === 504 ? "timeout" : status >= 500 ? "unavailable" : "protocol");
}

/** MC is the sole issuer/owner authority. This class only validates and persists its bundle.
 * All state transitions and all storage operations use the same per-adapter queue.
 * No user-info/display cache, account ID, cookie, environment or provider is consulted.
 */
export class McDeviceSessionManager {
  private revision = 0;
  private blocked = false;
  private needsInstallation = false;
  private trusted: LegacyRecord | VerifiedMcDeviceSession | null = null;
  private refreshFlight?: { ticket: McDeviceLoginTicket; promise: Promise<Session> };
  private readonly now: () => number;
  private readonly generation: () => number;
  private readonly timeoutMs: number;
  private sessionEpoch = 0;
  private readonly sessionListeners = new Set<() => void>();
  private logoutSerial = 0;

  constructor(private readonly options: McDeviceSessionManagerOptions) {
    if (options.origin !== undefined && options.origin !== MC_ORIGIN) throw new CommandError("forbidden");
    this.now = options.now ?? Date.now;
    this.generation = options.getAuthGeneration ?? (() => 0);
    this.timeoutMs = options.timeoutMs ?? 15_000;
    if (!Number.isFinite(this.timeoutMs) || this.timeoutMs <= 0) throw new CommandError("protocol");
  }

  /** Local presentation lifecycle only; never supplies identity or headers.
   * Stable bound callbacks can be passed directly to useSyncExternalStore. */
  getSessionEpoch = (): number => this.sessionEpoch;
  subscribeSessionChanges = (listener: () => void): (() => void) => {
    this.sessionListeners.add(listener);
    return () => { this.sessionListeners.delete(listener); };
  };
  private publishSessionChange(): void {
    this.sessionEpoch += 1;
    for (const listener of [...this.sessionListeners]) {
      try { listener(); } catch { /* A display subscriber cannot undo a committed session. */ }
    }
  }

  startLogin(): McDeviceLoginTicket {
    const wasBlocked = this.blocked;
    const refreshPending = this.refreshFlight !== undefined;
    this.revision += 1;
    this.blocked = false;
    // A pending rotation may already have consumed the stored refresh token on MC.
    // A new login must install its own verified bundle, not replay that old family.
    this.needsInstallation = wasBlocked || this.needsInstallation || refreshPending;
    this.refreshFlight = undefined;
    return Object.freeze({ revision: this.revision, generation: this.generation() });
  }

  cancelLogin(ticket: McDeviceLoginTicket): void {
    if (ticket.revision !== this.revision || ticket.generation !== this.generation()) return;
    this.revision += 1;
    this.refreshFlight = undefined;
    // The previous valid session is untouched; cancelled popup authorization is not logout.
  }

  private ticket(): McDeviceLoginTicket {
    const ticket = { revision: this.revision, generation: this.generation() };
    this.ensure(ticket);
    if (this.needsInstallation) throw new CommandError("auth");
    return ticket;
  }
  private ensure(ticket: McDeviceLoginTicket) {
    if (this.blocked || ticket.revision !== this.revision || ticket.generation !== this.generation()) throw new CommandError("auth");
  }
  private async current<T>(ticket: McDeviceLoginTicket, work: () => Promise<T>): Promise<T> {
    this.ensure(ticket);
    try {
      const result = await work();
      this.ensure(ticket);
      return result;
    } catch (error) {
      this.ensure(ticket);
      throw error;
    }
  }
  private async storage<T>(work: () => Promise<T>): Promise<T> {
    try { return await work(); }
    catch (error) { if (error instanceof CommandError) throw error; throw new CommandError("storage"); }
  }
  private async read(ticket: McDeviceLoginTicket): Promise<unknown> {
    return this.current(ticket, () => runOwnerStorageOperation(this.options.storage, () =>
      this.current(ticket, async () => parse(await this.storage(() => this.options.storage.getItem(MC_DEVICE_SESSION_KEY))))));
  }

  private async request(path: "/api/device/status" | "/api/device/session/refresh", init: RequestInit, ticket: McDeviceLoginTicket): Promise<unknown> {
    this.ensure(ticket);
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => { controller.abort(); reject(new CommandError("timeout")); }, this.timeoutMs);
    });
    const url = `${MC_ORIGIN}${path}`;
    const work = async () => {
      const response = await this.current(ticket, () => this.options.fetch(url, {
        ...init, credentials: "omit", redirect: "error", signal: controller.signal,
      }));
      if (response.redirected || (response.url && response.url !== url)) throw new CommandError("forbidden");
      if (!response.ok) throw httpError(response.status);
      return this.current(ticket, () => response.json());
    };
    try { return await this.current(ticket, () => Promise.race([work(), timeout])); }
    catch (error) {
      this.ensure(ticket);
      if (error instanceof CommandError) throw error;
      throw new CommandError(controller.signal.aborted ? "timeout" : error instanceof SyntaxError ? "protocol" : "network");
    } finally { if (timer !== undefined) clearTimeout(timer); }
  }

  private async verify(b: McDeviceSessionBundle, ticket: McDeviceLoginTicket, previous?: VerifiedMcDeviceSession): Promise<VerifiedMcDeviceSession> {
    const status = object(await this.current(ticket, () => this.request("/api/device/status", {
      method: "GET", headers: { [MC_DEVICE_SESSION_HEADER]: b.accessToken },
    }, ticket)));
    if (status.paired !== true || !text(status.ownerId) || status.deviceId !== b.deviceId ||
        !sameScopes(scopes(status.scopes), b.scopes)) throw new CommandError("auth");
    const at = authenticatedAt(status.authenticatedAt, this.now());
    const record = verifiedRecord({ ...b, origin: MC_ORIGIN, ownerId: status.ownerId, paired: true, authenticatedAt: at }, this.now());
    if (previous && (record.ownerId !== previous.ownerId || record.deviceId !== previous.deviceId ||
        !sameScopes(record.scopes, previous.scopes))) throw new CommandError("forbidden");
    return record;
  }

  private async write(record: VerifiedMcDeviceSession, ticket: McDeviceLoginTicket, consumeLogin = false): Promise<void> {
    let completedTicket = ticket;
    await runOwnerStorageOperation(this.options.storage, async () => {
      this.ensure(ticket);
      const previous = await this.current(ticket, () => this.storage(() => this.options.storage.getItem(MC_DEVICE_SESSION_KEY)));
      // Recheck after both the queue and the asynchronous prior-record read,
      // immediately before the single-key write.
      this.ensure(ticket);
      bundle(record, this.now());
      const logoutSerial = this.logoutSerial;
      const written = JSON.stringify(record);
      let writeError: unknown;
      try { await this.storage(() => this.options.storage.setItem(MC_DEVICE_SESSION_KEY, written)); }
      catch (error) { writeError = error; }
      if (!this.isCurrent(ticket)) {
        // Logout has already enqueued its full purge, which also captures this
        // verified owner. Other cancellations must take back their own write
        // here, before a later installation can acquire the shared queue.
        if (logoutSerial === this.logoutSerial) await this.rollbackWrite(written, previous);
        throw new CommandError("auth");
      }
      if (writeError !== undefined) throw writeError;
      this.ensure(ticket);
      if (consumeLogin) {
        // Consume exactly at the successful atomic write, before queued old refresh
        // callbacks can run. Their success/error paths can no longer touch this family.
        this.revision += 1;
        this.refreshFlight = undefined;
        completedTicket = { revision: this.revision, generation: ticket.generation };
      }
      this.trusted = record;
      this.needsInstallation = false;
      if (consumeLogin) this.publishSessionChange();
    });
    // If logout arrived during setItem it has already queued a purge behind this write;
    // current() rejects and cannot repopulate trusted state or authorize a session.
    this.ensure(completedTicket);
  }

  private isCurrent(ticket: McDeviceLoginTicket): boolean {
    return !this.blocked && ticket.revision === this.revision && ticket.generation === this.generation();
  }
  private async rollbackWrite(written: string, previous: string | null): Promise<void> {
    try {
      const actual = await this.storage(() => this.options.storage.getItem(MC_DEVICE_SESSION_KEY));
      if (actual !== written) return; // Never remove/restore over somebody else's bytes.
      let restore = false;
      if (previous) {
        try {
          const value = object(parse(previous));
          // Preserve a consumed family's exact bytes without reviving its access.
          if ("refreshToken" in value) verifiedRecord(value, this.now(), "refreshClaim" in value, true);
          else legacyRecord(value, this.now());
          restore = true;
        } catch { /* An invalid/expired prior session is not an access fallback. */ }
      }
      if (restore) await this.storage(() => this.options.storage.setItem(MC_DEVICE_SESSION_KEY, previous!));
      else await this.storage(() => this.options.storage.removeItem(MC_DEVICE_SESSION_KEY));
    } catch {
      // Do not invalidate a newer login ticket: it may commit after this queued
      // rollback. Until then uncertain bytes cannot authorize local access.
      this.needsInstallation = true;
      this.trusted = null;
      throw new CommandError("storage");
    }
  }

  async installVerified(value: McDeviceSessionBundle, ticket: McDeviceLoginTicket): Promise<void> {
    this.ensure(ticket);
    const b = bundle(value, this.now()); // Copy every contract field before any await.
    const record = await this.current(ticket, () => this.verify(b, ticket));
    try { await this.write(record, ticket, true); }
    catch (error) {
      if (error instanceof CommandError && error.kind === "storage" &&
          ticket.revision === this.revision && ticket.generation === this.generation()) {
        this.blocked = true;
        this.revision += 1;
        this.trusted = null;
      }
      throw error;
    }
  }

  async session(): Promise<Session> {
    const ticket = this.ticket();
    const value = await this.current(ticket, () => this.read(ticket));
    const v = object(value);
    // Other same-manager readers may see the durable marker while the one
    // rotation is in flight. Join only that exact revision, never replay it.
    if ("refreshClaim" in v) {
      const flight = this.refreshFlight;
      if (flight && flight.ticket.revision === ticket.revision && flight.ticket.generation === ticket.generation) return flight.promise;
      throw new CommandError("auth");
    }
    if (!("refreshToken" in v)) {
      const legacy = legacyRecord(v, this.now());
      this.ensure(ticket);
      this.trusted = legacy;
      return asSession(legacy);
    }
    const record = verifiedRecord(v, this.now());
    this.ensure(ticket);
    this.trusted = record;
    // rotate() owns its await fences and invalidates its own family on failure;
    // wrapping it in current() would replace the real timeout/denial with auth.
    if (record.accessExpiresAt <= this.now()) return this.refreshFor(ticket, false);
    return asSession(record);
  }

  async deviceId(): Promise<string | null> {
    // Reauthentication must be able to begin after logout/uncertain refresh without
    // reviving the old session. This optional hint is not command access authority.
    if (this.needsInstallation) {
      this.ensure({ revision: this.revision, generation: this.generation() });
      return null;
    }
    const ticket = this.ticket();
    try {
      const v = object(await this.current(ticket, () => this.read(ticket)));
      const record = "refreshToken" in v ? verifiedRecord(v, this.now()) : legacyRecord(v, this.now());
      this.ensure(ticket);
      return record.deviceId;
    } catch (error) {
      this.ensure(ticket);
      if (error instanceof CommandError && error.kind !== "storage") return null;
      throw error;
    }
  }

  /** Explicit refresh is full-record only. No legacy migration or uncertain POST retry. */
  async refresh(): Promise<Session> {
    return this.refreshFor(this.ticket(), true);
  }
  private refreshFor(ticket: McDeviceLoginTicket, force: boolean): Promise<Session> {
    this.ensure(ticket);
    const flight = this.refreshFlight;
    if (flight && flight.ticket.revision === ticket.revision && flight.ticket.generation === ticket.generation) return flight.promise;
    const promise = this.rotate(ticket, force);
    this.refreshFlight = { ticket, promise };
    const clear = () => { if (this.refreshFlight?.promise === promise) this.refreshFlight = undefined; };
    void promise.then(clear, clear);
    return promise;
  }
  private async rotate(ticket: McDeviceLoginTicket, force: boolean): Promise<Session> {
    try {
      // The read-check-claim is one operation on the same stable adapter queue,
      // including across manager instances. Failure to persist means NO POST.
      const { record, claimed } = await runOwnerStorageOperation(this.options.storage, async () => {
        const raw = await this.current(ticket, () => this.storage(() => this.options.storage.getItem(MC_DEVICE_SESSION_KEY)));
        const record = verifiedRecord(parse(raw), this.now());
        this.ensure(ticket);
        if (!force && record.accessExpiresAt > this.now()) return { record, claimed: null };
        const claimed = JSON.stringify({ ...record, refreshClaim: REFRESH_CLAIM });
        await this.current(ticket, () => this.storage(() => this.options.storage.setItem(MC_DEVICE_SESSION_KEY, claimed)));
        return { record, claimed };
      });
      this.ensure(ticket);
      if (claimed === null) return asSession(record);
      const raw = await this.current(ticket, () => this.request("/api/device/session/refresh", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ refreshToken: record.refreshToken }),
      }, ticket));
      const next = bundle(raw, this.now());
      if (next.refreshExpiresAt !== record.refreshExpiresAt || next.refreshToken === record.refreshToken ||
          next.deviceId !== record.deviceId || !sameScopes(next.scopes, record.scopes)) throw new CommandError("auth");
      const verified = await this.current(ticket, () => this.verify(next, ticket, record));
      await this.current(ticket, () => this.writeRotation(verified, ticket, claimed));
      return asSession(verified);
    } catch (error) {
      // Logical family invalidation only. Never delete a newer owner's record, and never retry
      // a mutation that may already have rotated/compromised this refresh family on MC.
      if (ticket.revision === this.revision && ticket.generation === this.generation()) {
        this.blocked = true;
        this.revision += 1;
        this.trusted = null;
      }
      throw error;
    }
  }

  private async writeRotation(record: VerifiedMcDeviceSession, ticket: McDeviceLoginTicket, claimed: string): Promise<void> {
    await runOwnerStorageOperation(this.options.storage, async () => {
      this.ensure(ticket);
      const actual = await this.current(ticket, () => this.storage(() => this.options.storage.getItem(MC_DEVICE_SESSION_KEY)));
      if (actual !== claimed) throw new CommandError("auth");
      bundle(record, this.now());
      const written = JSON.stringify(record);
      let writeError: unknown;
      try { await this.storage(() => this.options.storage.setItem(MC_DEVICE_SESSION_KEY, written)); }
      catch (error) { writeError = error; }
      // A failed/stale replacement must retain the consumed marker, not make
      // uncertain rotated bytes readable after reload. Still inside the queue.
      if (writeError !== undefined || !this.isCurrent(ticket)) {
        await this.rollbackWrite(written, claimed);
        this.ensure(ticket);
        throw writeError;
      }
      this.trusted = record;
      this.needsInstallation = false;
    });
    this.ensure(ticket);
  }

  /** Synchronous invocation fence; return captured MC owner for the parent's display cleanup.
   * Purge is queued immediately, before a newer login can enqueue its atomic write. */
  async logout(): Promise<string | null> {
    const captured = this.trusted;
    this.blocked = true;
    this.needsInstallation = true;
    this.revision += 1;
    this.refreshFlight = undefined;
    this.trusted = null;
    this.logoutSerial += 1;
    const purge = runOwnerStorageOperation(this.options.storage, async () => {
      let owner = captured?.ownerId ?? null;
      let failure = false;
      try {
        const raw = await this.storage(() => this.options.storage.getItem(MC_DEVICE_SESSION_KEY));
        if (!owner && raw) {
          try {
            const value = object(parse(raw));
            owner = ("refreshToken" in value ? verifiedRecord(value, this.now(), true, true) : legacyRecord(value, this.now(), true)).ownerId;
          } catch { /* Invalid/untrusted bytes are purged but never become a cleanup owner. */ }
        }
      } catch { failure = true; }
      // Remove the whole key, including access/refresh/scopes/origin/owner, not just accessToken.
      try { await this.storage(() => this.options.storage.removeItem(MC_DEVICE_SESSION_KEY)); }
      catch { failure = true; }
      if (failure) throw new CommandError("storage");
      return owner;
    });
    // Enqueue before synchronous subscribers can begin a newer installation.
    this.publishSessionChange();
    return purge;
  }
}
