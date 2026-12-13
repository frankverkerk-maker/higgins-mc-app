import superjson from "superjson";
import { z } from "zod";
import { runOwnerStorageOperation } from "./owner-storage-queue";

// Existing authorised MC service, not the Command Center's app/API origin.
export const MC_ORIGIN = "https://higgins-dash-bbdpujw2.manus.space";
const JOURNAL_KEY = "@higgins_command_requests_v1";
const requestIdPattern = /^[a-zA-Z0-9_-]{8,128}$/;

export type ChatInput = {
  message: string;
  history?: Array<{ role: "user" | "assistant"; content: string }>;
  userName?: string;
  language?: string;
  confirmDelegation?: {
    targetAgent: string;
    taskDescription: string;
    additionalTargets?: Array<{ agent: string; task?: string }>;
    audioTranscript?: string;
  };
};
const chatResponseSchema = z.object({
  reply: z.string().refine(reply => reply.trim().length > 0),
  status: z.enum(["completed", "processing", "failed"]).optional(),
  delegation: z.object({ taskId: z.string().min(1).max(128), agent: z.string() }).optional(),
  pendingDelegation: z.object({
    targetAgent: z.string(), targetDepartment: z.string().nullable(),
    taskDescription: z.string(), confidence: z.number(),
    additionalTargets: z.array(z.object({ agent: z.string(), department: z.string().nullable(), task: z.string() })).optional(),
  }).optional(),
});
export type ChatResponse = z.infer<typeof chatResponseSchema>;
export type RequestState = "queued" | "sending" | "processing" | "completed" | "failed" | "blocked";
export type FailureKind = "auth" | "forbidden" | "timeout" | "network" | "quota" | "provider" | "protocol" | "not_found" | "unavailable" | "storage" | "receipt_unknown";
export type CommandRecord = {
  requestId: string;
  owner: string; // Local partition only. Server determines the authoritative owner.
  input: ChatInput;
  displayText: string;
  createdAt: number;
  state: RequestState;
  taskId?: string;
  response?: ChatResponse;
  failure?: FailureKind;
};
export type Session = { owner: string; headers: Record<string, string> };
export type Storage = { getItem(key: string): Promise<string | null>; setItem(key: string, value: string): Promise<void> };
export class CommandError extends Error {
  constructor(public kind: FailureKind) { super(kind); }
}

export function classifyFailure(error: unknown): FailureKind {
  if (error instanceof CommandError) return error.kind;
  if (error instanceof Error && error.name === "AbortError") return "timeout";
  return "network";
}
function httpFailure(status: number): FailureKind {
  if (status === 401) return "auth";
  if (status === 403) return "forbidden";
  if (status === 408 || status === 504) return "timeout";
  if (status === 412 || status === 429) return "quota";
  return status >= 500 ? "provider" : "protocol";
}

export function commandChatStorageKey(owner: string): string {
  if (!owner) throw new CommandError("auth");
  return `higgins_chat_history_v3:${encodeURIComponent(owner)}`;
}

/** Explicit local adoption. A captured lifecycle guard throws when its action expires. */
export async function adoptLegacyChatHistory(storage: Storage, owner: string, ensureCurrent?: () => void) {
  const destination = commandChatStorageKey(owner);
  // One exclusive read/check/merge/write operation on the exact adapter used by
  // chat saves and logout. Do not wrap storage in a new adapter: it is the lock key.
  return runOwnerStorageOperation(storage, async () => {
    ensureCurrent?.();
    const marker = "@higgins_legacy_chat_owner_v1";
    const boundOwner = await storage.getItem(marker);
    ensureCurrent?.();
    if (boundOwner && boundOwner !== owner) throw new CommandError("forbidden");
    const legacy = JSON.parse(await storage.getItem("higgins_chat_history_v2") ?? "[]");
    ensureCurrent?.();
    const current = JSON.parse(await storage.getItem(destination) ?? "[]");
    ensureCurrent?.();
    if (!Array.isArray(legacy) || !Array.isArray(current)) throw new CommandError("storage");
    // Keep all attachment metadata, the legacy source and ownership markers intact.
    const storedMessage = z.object({ id: z.string(), timestamp: z.string() }).passthrough();
    const combined = new Map<string, z.infer<typeof storedMessage>>();
    for (const value of [...legacy, ...current]) {
      const parsed = storedMessage.safeParse(value);
      if (parsed.success) combined.set(parsed.data.id, parsed.data);
    }
    const messages = [...combined.values()].sort((a, b) => new Date(a.timestamp).getTime() - new Date(b.timestamp).getTime());
    ensureCurrent?.();
    await storage.setItem(marker, owner);
    ensureCurrent?.();
    await storage.setItem(destination, JSON.stringify(messages));
    ensureCurrent?.();
    await storage.setItem("@higgins_legacy_chat_imported_v1", owner);
    ensureCurrent?.();
    return messages;
  });
}

export function unwrapCommandResponse(payload: unknown): unknown {
  // Non-batched tRPC on the wire. No permissive success fallback for HTML/error envelopes.
  const envelope = payload as { error?: { json?: { data?: { httpStatus?: number } } }; result?: { data?: unknown } };
  if (envelope?.error) throw new CommandError(httpFailure(envelope.error.json?.data?.httpStatus ?? 500));
  const data = envelope?.result?.data;
  if (data && typeof data === "object" && "json" in data) {
    return superjson.deserialize(data as Parameters<typeof superjson.deserialize>[0]);
  }
  if (data && typeof data === "object") return data;
  throw new CommandError("protocol");
}

export function createCommandTransport(options: {
  session: () => Promise<Session>;
  fetch?: typeof fetch;
  origin?: string;
  timeoutMs?: number;
}) {
  const origin = options.origin ?? MC_ORIGIN;
  if (origin !== MC_ORIGIN) throw new CommandError("forbidden");
  const request = async (procedure: "chat" | "getTaskStatus", input: unknown, owner: string, ensureCurrent?: () => void) => {
    const session = await options.session();
    if (!owner || session.owner !== owner) throw new CommandError("auth");
    ensureCurrent?.();
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), options.timeoutMs ?? 25_000);
    try {
      const body = JSON.stringify(superjson.serialize(input));
      const url = `${origin}/api/trpc/higgins.${procedure}`;
      const response = await (options.fetch ?? fetch)(procedure === "chat" ? url : `${url}?input=${encodeURIComponent(body)}`, {
        method: procedure === "chat" ? "POST" : "GET",
        headers: { "Content-Type": "application/json", ...session.headers },
        credentials: "include",
        redirect: "error", // Never forward the owner session to another host.
        signal: controller.signal,
        ...(procedure === "chat" ? { body } : {}),
      });
      if (!response.ok) {
        let kind = httpFailure(response.status);
        try {
          const envelope = await response.json();
          const error = envelope?.error?.json ?? envelope?.error;
          if (error?.message === "COMMAND_CENTER_AUTH_UNAVAILABLE") kind = "unavailable";
        } catch { /* HTTP status remains authoritative for non-JSON failures. */ }
        throw new CommandError(kind);
      }
      return unwrapCommandResponse(await response.json());
    } catch (error) {
      if (controller.signal.aborted) throw new CommandError("timeout");
      if (error instanceof SyntaxError) throw new CommandError("protocol");
      throw error;
    } finally { clearTimeout(timer); }
  };
  return {
    session: options.session,
    async chat(input: ChatInput & { requestId: string }, owner: string, ensureCurrent?: () => void): Promise<ChatResponse> {
      if (!requestIdPattern.test(input.requestId)) throw new CommandError("protocol");
      const parsed = chatResponseSchema.safeParse(await request("chat", input, owner, ensureCurrent));
      if (!parsed.success) throw new CommandError("protocol");
      if (parsed.data.status === "processing" && !parsed.data.delegation) throw new CommandError("protocol");
      return parsed.data;
    },
    async task(taskId: string, owner: string, language?: string, ensureCurrent?: () => void) {
      const parsed = z.object({
        taskId: z.string(), status: z.string().optional(),
        agentStatus: z.enum(["running", "waiting", "stopped", "error"]),
        lastMessage: z.string().nullable().optional(), higginsResponse: z.string().nullable().optional(),
      }).safeParse(await request("getTaskStatus", { taskId, language }, owner, ensureCurrent));
      if (!parsed.success || parsed.data.taskId !== taskId) throw new CommandError("protocol");
      if (parsed.data.status === "not_found") throw new CommandError("not_found");
      if (parsed.data.status === "unavailable") throw new CommandError("unavailable");
      const { status, agentStatus } = parsed.data;
      // Legacy MC replies omit status; when both fields exist they must agree.
      if (status !== undefined && (
        (status === "completed" && agentStatus !== "stopped") ||
        (status === "failed" && agentStatus !== "error") ||
        (status === "processing" && !["running", "waiting"].includes(agentStatus)) ||
        !["completed", "failed", "processing"].includes(status)
      )) throw new CommandError("protocol");
      return parsed.data;
    },
  };
}
export type CommandTransport = ReturnType<typeof createCommandTransport>;

/** A persisted outbox for this existing chat, not an additional backend/engine. */
export class CommandTaskClient {
  private records: CommandRecord[] = [];
  private loaded = false;
  private loading?: Promise<void>;
  private writes: Promise<void> = Promise.resolve();
  private persistRevision = 0;
  private persistedRevision = 0;
  private listeners = new Set<(records: CommandRecord[]) => void>();
  private flights = new Map<string, Promise<CommandRecord>>();
  private nextId = 0;
  private revision = 0;
  private revokedAt = new Map<string, number>();
  private clearing = new Map<string, number>();
  constructor(private storage: Storage, private transport: CommandTransport) {}
  subscribe(listener: (records: CommandRecord[]) => void) {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  }
  private snapshot(records = this.records): CommandRecord[] {
    // React Compiler may memoise child props by object identity. Never expose
    // in-place working records; a receipt->completion needs new nested identities.
    return JSON.parse(JSON.stringify(records));
  }
  private emit() { this.listeners.forEach(listener => listener(this.snapshot())); }
  async load() {
    if (!this.loaded) {
      this.loading ??= (async () => {
        const raw = await this.storage.getItem(JOURNAL_KEY);
        const value = raw ? JSON.parse(raw) : [];
        if (!Array.isArray(value)) throw new CommandError("storage");
        this.records = value.filter(record => !this.clearing.has(record.owner));
        this.loaded = true;
      })();
      try { await this.loading; } catch { this.loading = undefined; throw new CommandError("storage"); }
    }
    return this.snapshot();
  }
  private async persist() {
    const revision = ++this.persistRevision;
    const data = JSON.stringify(this.records);
    this.writes = this.writes.catch(() => {}).then(() => this.storage.setItem(JOURNAL_KEY, data));
    try { await this.writes; } catch { throw new CommandError("storage"); }
    this.persistedRevision = Math.max(this.persistedRevision, revision);
    this.emit();
  }
  private assertCurrent(owner: string, started: number) {
    if (this.clearing.has(owner) || (this.revokedAt.get(owner) ?? 0) > started) throw new CommandError("auth");
  }
  /** Local unlink only: outstanding cloud work is not cancelled or revoked. */
  async clearOwner(owner: string): Promise<void> {
    if (!owner.trim()) throw new CommandError("auth");
    const revision = ++this.revision;
    this.revokedAt.set(owner, revision);
    this.clearing.set(owner, revision);
    for (const record of this.records.filter(item => item.owner === owner)) {
      this.flights.delete(JSON.stringify([owner, record.requestId]));
    }
    this.records = this.records.filter(record => record.owner !== owner);
    this.emit();
    try {
      // A first load or earlier queued write may still be held. The final
      // serialized write always follows it and contains only retained owners.
      await this.load();
      this.records = this.records.filter(record => record.owner !== owner);
      await this.persist();
    } finally {
      if (this.clearing.get(owner) === revision) this.clearing.delete(owner);
    }
  }
  async enqueue(input: ChatInput, displayText = input.message, stableId?: string, expectedOwner?: string) {
    const started = this.revision;
    await this.load();
    const { owner } = await this.transport.session();
    if (!owner || (expectedOwner !== undefined && owner !== expectedOwner)) throw new CommandError("auth");
    this.assertCurrent(owner, started);
    const requestId = stableId ?? `native_${Date.now().toString(36)}_${(++this.nextId).toString(36)}_${Math.random().toString(36).slice(2, 14)}`;
    if (!requestIdPattern.test(requestId)) throw new CommandError("protocol");
    const existing = this.records.find(record => record.requestId === requestId && record.owner === owner);
    if (existing) return existing;
    const record: CommandRecord = { requestId, owner, input: JSON.parse(JSON.stringify(input)), displayText, createdAt: Date.now(), state: "queued" };
    this.records.push(record);
    // Acceptance at the client requires successful persistence BEFORE any fetch.
    try { await this.persist(); } catch (error) {
      this.records = this.records.filter(item => item !== record);
      throw error;
    }
    this.assertCurrent(owner, started);
    return record;
  }
  async advance(requestId: string, retryBlocked = false): Promise<CommandRecord> {
    const started = this.revision;
    await this.load();
    const { owner } = await this.transport.session();
    this.assertCurrent(owner, started);
    const record = this.records.find(item => item.requestId === requestId && item.owner === owner);
    if (!record) throw new CommandError("auth");
    const key = JSON.stringify([owner, requestId]);
    const flight = this.flights.get(key);
    if (flight) return flight;
    const work = this.perform(record, retryBlocked, started);
    this.flights.set(key, work);
    try { return await work; } finally { if (this.flights.get(key) === work) this.flights.delete(key); }
  }
  private async perform(record: CommandRecord, retryBlocked: boolean, started: number) {
    this.assertCurrent(record.owner, started);
    // A persisted sending state without an in-memory flight is an orphaned POST.
    // Normalize it here, not only in resume(): direct/explicit reconnect must
    // never bypass receipt safety after a crash or lost acknowledgement.
    if (record.state === "sending" && !record.taskId) {
      record.state = "blocked";
      record.failure = record.input.confirmDelegation ? "network" : "receipt_unknown";
      await this.persist();
      this.assertCurrent(record.owner, started);
    }
    if (["completed", "failed"].includes(record.state) || (record.state === "blocked" && !retryBlocked)) {
      // A terminal response may already be in memory when its journal write
      // failed. Finish that local commit/emit before returning; never replay POST.
      if (this.persistedRevision < this.persistRevision) {
        await this.persist();
        this.assertCurrent(record.owner, started);
      }
      return record;
    }
    // Compact successes have no durable receipt, even after cloud prelookup.
    // A lost normal-chat receipt cannot safely be replayed by this client alone.
    // Confirmed delegations reach the durable replay boundary before execution.
    if (record.state === "blocked" && !record.taskId && !record.input.confirmDelegation
      && !["auth", "forbidden"].includes(record.failure ?? "")) {
      record.failure = "receipt_unknown";
      await this.persist();
      return record;
    }
    try {
      record.failure = undefined;
      if (record.taskId) {
        // A known receipt is ONLY polled: never submit another chat on retry/relaunch.
        const result = await this.transport.task(record.taskId, record.owner, record.input.language, () => this.assertCurrent(record.owner, started));
        this.assertCurrent(record.owner, started);
        if (result.agentStatus === "stopped") {
          const reply = result.higginsResponse || result.lastMessage;
          if (!reply?.trim()) throw new CommandError("protocol");
          record.state = "completed";
          record.response = { ...record.response, reply, status: "completed" };
        } else if (result.agentStatus === "error") {
          record.state = "failed";
          record.response = { ...record.response, reply: result.lastMessage || "Cloud task failed", status: "failed" };
          record.failure = /412|429|quota|usage.*exhaust|credit/i.test(result.lastMessage ?? "") ? "quota" : /timeout|timed.out/i.test(result.lastMessage ?? "") ? "timeout" : "provider";
        } else { record.state = "processing"; }
      } else {
        record.state = "sending";
        await this.persist();
        this.assertCurrent(record.owner, started);
        const response = await this.transport.chat({ ...record.input, requestId: record.requestId }, record.owner, () => this.assertCurrent(record.owner, started));
        this.assertCurrent(record.owner, started);
        record.response = response;
        record.taskId = response.delegation?.taskId;
        record.state = response.status === "processing" ? "processing"
          : response.status === "failed" || /^Er is een fout opgetreden:/i.test(response.reply) ? "failed" : "completed";
        if (record.state === "failed") {
          record.failure = /412|429|quota|usage.*exhaust|credit/i.test(response.reply) ? "quota" : "provider";
          // Fast terminal receipts omit errorMessage; one status read can recover
          // the persisted cause, without starting execution again.
          if (record.taskId) {
            const terminal = await this.transport.task(record.taskId, record.owner, record.input.language, () => this.assertCurrent(record.owner, started));
            this.assertCurrent(record.owner, started);
            if (terminal.agentStatus === "error" && terminal.lastMessage) {
              record.response = { ...response, reply: terminal.lastMessage };
              record.failure = /412|429|quota|usage.*exhaust|credit/i.test(terminal.lastMessage) ? "quota"
                : /timeout|timed.out/i.test(terminal.lastMessage) ? "timeout" : "provider";
            }
          }
        }
      }
    } catch (error) {
      this.assertCurrent(record.owner, started);
      record.state = "blocked";
      record.failure = classifyFailure(error);
    }
    this.assertCurrent(record.owner, started);
    await this.persist();
    this.assertCurrent(record.owner, started);
    return record;
  }
  async resume(retryBlocked = false) {
    const started = this.revision;
    await this.load();
    const { owner } = await this.transport.session();
    this.assertCurrent(owner, started);
    for (const record of this.records.filter(item => item.owner === owner)) {
      this.assertCurrent(owner, started);
      if (this.flights.has(JSON.stringify([owner, record.requestId]))) continue;
      // All entry points share perform()'s orphaned-send/receipt safety gate.
      await this.advance(record.requestId, retryBlocked);
    }
    this.assertCurrent(owner, started);
    if ((await this.transport.session()).owner !== owner) return [];
    return this.snapshot(this.records.filter(item => item.owner === owner));
  }
}

export function commandStatusText(record: Pick<CommandRecord, "state" | "failure">, language = "nl"): string {
  const lang = language === "de" ? "de" : language === "en" ? "en" : "nl";
  const text = {
    nl: {
      queued: "Op apparaat opgeslagen; nog niet ontvangen door MC.", sending: "Verzenden; ontvangst nog niet bevestigd.",
      processing: "Ontvangen door MC; verwerking loopt. Nog niet voltooid.", completed: "Voltooid.", failed: "Cloudopdracht mislukt; niet opnieuw gestart.",
      blocked: "Status onbekend; cloudwerk kan nog doorlopen. Herverbinden gebruikt dezelfde aanvraag.",
      auth: "Aanmelden bij MC vereist; geen geldige eigenaarsessie.", forbidden: "MC weigert toegang voor deze sessie.",
      timeout: "Verbindingstime-out; dit annuleert de cloudopdracht niet.", network: "Verbinding onderbroken; resultaat nog onbekend.",
      quota: "Providerquotum uitgeput (412/429); geen andere provider gestart.", provider: "Cloud/provider meldt een fout.",
      protocol: "Ongeldig cloudantwoord; geen voltooiing bevestigd.", not_found: "Taak niet gevonden voor deze eigenaarsessie; niet opnieuw gestart.",
      unavailable: "MC-authenticatie of taakstatus tijdelijk niet beschikbaar.", storage: "Lokale opslag mislukt; verzending niet veilig bevestigd.",
      receipt_unknown: "Ontvangstbewijs ontbreekt; veilig herstel vereist cloudcontrole. Bericht niet opnieuw verstuurd.",
    },
    de: {
      queued: "Auf dem Gerät gespeichert; noch nicht von MC empfangen.", sending: "Wird gesendet; Empfang noch nicht bestätigt.",
      processing: "Von MC empfangen; in Bearbeitung. Noch nicht abgeschlossen.", completed: "Abgeschlossen.", failed: "Cloud-Aufgabe fehlgeschlagen; nicht neu gestartet.",
      blocked: "Status unbekannt; Cloud-Arbeit kann weiterlaufen. Wiederverbinden verwendet dieselbe Anfrage.",
      auth: "MC-Anmeldung erforderlich; keine gültige Eigentümersitzung.", forbidden: "MC verweigert dieser Sitzung den Zugriff.",
      timeout: "Verbindungszeitüberschreitung; die Cloud-Aufgabe wird nicht abgebrochen.", network: "Verbindung unterbrochen; Ergebnis noch unbekannt.",
      quota: "Providerkontingent erschöpft (412/429); kein anderer Provider gestartet.", provider: "Cloud/Provider meldet einen Fehler.",
      protocol: "Ungültige Cloud-Antwort; Abschluss nicht bestätigt.", not_found: "Aufgabe für diese Sitzung nicht gefunden; nicht neu gestartet.",
      unavailable: "MC-Authentifizierung oder Aufgabenstatus vorübergehend nicht verfügbar.", storage: "Lokales Speichern fehlgeschlagen; Versand nicht sicher bestätigt.",
      receipt_unknown: "Empfangsbeleg fehlt; sichere Wiederherstellung erfordert Cloud-Prüfung. Nicht erneut gesendet.",
    },
    en: {
      queued: "Saved on device; not yet received by MC.", sending: "Sending; receipt not yet confirmed.",
      processing: "Received by MC; processing. Not completed yet.", completed: "Completed.", failed: "Cloud task failed; not restarted.",
      blocked: "Status unknown; cloud work may continue. Reconnect uses the same request.",
      auth: "MC sign-in required; no valid owner session.", forbidden: "MC denied access for this session.",
      timeout: "Connection timed out; this does not cancel the cloud task.", network: "Connection interrupted; result still unknown.",
      quota: "Provider quota exhausted (412/429); no alternative provider started.", provider: "Cloud/provider reported an error.",
      protocol: "Invalid cloud response; completion not confirmed.", not_found: "Task not found for this owner session; not restarted.",
      unavailable: "MC authentication or task status temporarily unavailable.", storage: "Local storage failed; safe submission not confirmed.",
      receipt_unknown: "Receipt missing; safe recovery requires a cloud check. Message not resent.",
    },
  };
  return [text[lang][record.state], record.failure ? text[lang][record.failure] : ""].filter(Boolean).join(" ");
}
