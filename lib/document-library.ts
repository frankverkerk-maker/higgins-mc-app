import { z } from "zod";
import { CommandError, MC_ORIGIN, commandChatStorageKey, type Session, type Storage } from "./command-task-client";
import { readPickedFileBase64, type PickedFile, type PickedFileReader } from "./picked-file";
import { runOwnerStorageOperation } from "./owner-storage-queue";

export const LEGACY_DOCUMENT_LIBRARY_KEY = "higgins_docs_library";
export function documentLibraryKey(owner: string): string {
  if (!owner.trim()) throw new CommandError("auth");
  return `higgins_docs_library_v1:${encodeURIComponent(owner)}`;
}
export function documentHiddenKey(owner: string): string {
  if (!owner.trim()) throw new CommandError("auth");
  return `higgins_docs_hidden_v1:${encodeURIComponent(owner)}`;
}
const LEGACY_OWNER_KEY = "@higgins_documents_legacy_owner_v1";
export const MAX_DOCUMENT_BYTES = 10 * 1024 * 1024;
const text = z.string().max(1_000_000);
const identifier = z.string().min(1).max(512);
const pendingSchema = z.object({
  targetAgent: identifier, targetDepartment: z.string().nullable().optional(), taskDescription: text,
  confidence: z.number().min(0).max(1).optional(), alternativeAgent: z.string().optional(),
  summary: text.optional(), pdfUrl: z.string().optional(), fileName: z.string().optional(),
  pageCount: z.number().int().positive().optional(), pdfText: text.optional(),
});
const entrySchema = z.object({
  id: identifier, fileName: z.string().trim().min(1).max(255), url: z.string().min(1).max(8192),
  sizeBytes: z.number().int().positive().optional(), pageCount: z.number().int().positive().optional(),
  higginsResponse: text, assignedAgent: z.string().max(512).optional(),
  delegationTaskId: identifier.optional(), analysisTaskId: identifier.optional(),
  shareUrl: z.string().max(8192).optional(), pendingDocDelegation: pendingSchema.optional(),
  uploadedAt: z.string().refine(value => Number.isFinite(Date.parse(value))),
});
export type DocEntry = z.infer<typeof entrySchema>;

/** Only explicit HTTPS resources. A protected API path cannot be opened without its device header. */
export function documentOpenUrl(raw: string): string | null {
  try {
    const url = new URL(raw);
    if (url.protocol !== "https:" || url.username || url.password || url.port || url.hash) return null;
    if (!url.hostname.includes(".") || /^(localhost|127\.|0\.|10\.|192\.168\.|169\.254\.|172\.(1[6-9]|2\d|3[01])\.)/i.test(url.hostname) || url.hostname.includes(":")) return null;
    if (/^\/api(?:\/|$)/i.test(url.pathname)) return null;
    return url.href;
  } catch { return null; }
}
export function documentShareUrl(raw?: string): string | null {
  if (!raw) return null;
  const safe = documentOpenUrl(raw);
  if (!safe) return null;
  const url = new URL(safe);
  return url.origin === "https://manus.im" && /^\/share\/[a-zA-Z0-9_-]+$/.test(url.pathname) && !url.search ? safe : null;
}
function knownRelativeStorage(raw: string): boolean {
  if (!/^\/manus-storage\/[^\s\\?#]+$/.test(raw)) return false;
  try {
    return raw.slice("/manus-storage/".length).split("/").every(part => {
      const decoded = decodeURIComponent(part);
      return !!decoded && decoded !== "." && decoded !== ".." && !/[\\/\x00-\x1f]/.test(decoded);
    });
  } catch { return false; }
}
function validateEntry(value: unknown): DocEntry {
  const parsed = entrySchema.safeParse(value);
  if (!parsed.success) throw new CommandError("protocol");
  const doc = parsed.data;
  // Relative legacy addresses remain metadata only, never silently rebound to the CC origin.
  if (!documentOpenUrl(doc.url) && !knownRelativeStorage(doc.url)) throw new CommandError("protocol");
  if (doc.shareUrl && !documentShareUrl(doc.shareUrl)) throw new CommandError("protocol");
  return doc;
}
export function parseDocumentCache(raw: string | null): DocEntry[] {
  if (raw === null) return [];
  try {
    const values: unknown = JSON.parse(raw);
    if (!Array.isArray(values)) throw new Error();
    const entries = values.map(validateEntry);
    if (new Set(entries.map(entry => entry.id)).size !== entries.length) throw new Error();
    return entries;
  } catch { throw new CommandError("storage"); }
}
export function parseDocumentUpload(value: unknown, id: string, now = new Date().toISOString()): DocEntry {
  if (!value || typeof value !== "object" || Array.isArray(value) || "error" in value) throw new CommandError("protocol");
  const source = value as Record<string, unknown>;
  let url = source.url;
  // Only the existing MC storage namespace has known relative provenance.
  if (typeof url === "string" && knownRelativeStorage(url)) url = new URL(url, MC_ORIGIN).href;
  if (typeof url !== "string" || !documentOpenUrl(url)) throw new CommandError("protocol");
  return validateEntry({ ...source, url, id, uploadedAt: source.uploadedAt ?? now, analysisTaskId: source.delegationTaskId });
}
function parseHidden(raw: string | null): string[] {
  try { return z.array(identifier).parse(raw ? JSON.parse(raw) : []); }
  catch { throw new CommandError("storage"); }
}
function sort(docs: DocEntry[]) { return docs.sort((a, b) => Date.parse(b.uploadedAt) - Date.parse(a.uploadedAt)); }
export function mergeDocuments(current: DocEntry[], incoming: DocEntry[], hidden: string[] = []): DocEntry[] {
  const map = new Map(current.map(doc => [doc.id, doc]));
  for (const doc of incoming) {
    const previous = map.get(doc.id);
    map.set(doc.id, { ...doc, analysisTaskId: doc.analysisTaskId ?? doc.delegationTaskId ?? previous?.analysisTaskId ?? previous?.delegationTaskId });
  }
  const excluded = new Set(hidden);
  return sort([...map.values()].filter(doc => !excluded.has(doc.id)));
}
export function documentsFromChat(raw: string | null): DocEntry[] {
  if (!raw) return [];
  let messages: unknown;
  try { messages = JSON.parse(raw); } catch { throw new CommandError("storage"); }
  if (!Array.isArray(messages)) throw new CommandError("storage");
  const docs: DocEntry[] = [];
  for (const item of messages) {
    if (!item || typeof item !== "object" || item.type !== "pdf") continue;
    try {
      docs.push(validateEntry({
        id: item.id, fileName: item.pdfFileName ?? "document.pdf", url: item.pdfUrl,
        sizeBytes: item.pdfSizeBytes, pageCount: item.pageCount, higginsResponse: item.content ?? "",
        assignedAgent: item.assignedAgent, delegationTaskId: item.delegationTaskId,
        analysisTaskId: item.analysisTaskId, shareUrl: item.shareUrl,
        pendingDocDelegation: item.pendingDocDelegation, uploadedAt: item.timestamp,
      }));
    } catch { throw new CommandError("storage"); }
  }
  return docs;
}

// Shared per-storage queue: refresh, upload, hide and detail from separate screens
// always work from the latest persisted snapshot, not a captured React closure.
function serialized<T>(storage: object, work: () => Promise<T>): Promise<T> {
  return runOwnerStorageOperation(storage, work).catch(error => {
    if (error instanceof CommandError) throw error;
    throw new CommandError("storage");
  });
}
/** Shares the library's exact adapter queue; earlier held writes finish first. */
export function clearOwnerDocumentLibrary(storage: { removeItem(key: string): Promise<void> }, owner: string): Promise<void> {
  return serialized(storage, async () => {
    const results = await Promise.allSettled([
      storage.removeItem(documentLibraryKey(owner)),
      storage.removeItem(documentHiddenKey(owner)),
    ]);
    if (results.some(result => result.status === "rejected")) throw new CommandError("storage");
  });
}
export class DocumentLibrary {
  constructor(private storage: Storage, private session: () => Promise<Session>) {}
  private async check(owner: string) {
    try {
      if (!owner || (await this.session()).owner !== owner) throw new CommandError("auth");
    } catch { throw new CommandError("auth"); }
  }
  private async read(owner: string) {
    await this.check(owner); // No storage reads before verified owner is known.
    const docs = parseDocumentCache(await this.storage.getItem(documentLibraryKey(owner)));
    const hidden = parseHidden(await this.storage.getItem(documentHiddenKey(owner)));
    await this.check(owner);
    return { docs, hidden };
  }
  load(owner: string, syncChat = true): Promise<DocEntry[]> {
    return serialized(this.storage, async () => {
      const { docs, hidden } = await this.read(owner);
      const incoming = syncChat ? documentsFromChat(await this.storage.getItem(commandChatStorageKey(owner))) : [];
      const next = mergeDocuments(docs, incoming, hidden);
      await this.check(owner);
      if (JSON.stringify(next) !== JSON.stringify(docs)) await this.storage.setItem(documentLibraryKey(owner), JSON.stringify(next));
      await this.check(owner);
      return next;
    });
  }
  upsert(owner: string, entries: DocEntry[]): Promise<DocEntry[]> {
    return serialized(this.storage, async () => {
      const { docs, hidden } = await this.read(owner);
      const next = mergeDocuments(docs, entries.map(validateEntry), hidden);
      await this.check(owner);
      await this.storage.setItem(documentLibraryKey(owner), JSON.stringify(next));
      await this.check(owner);
      return next;
    });
  }
  hide(owner: string, id: string): Promise<DocEntry[]> {
    return serialized(this.storage, async () => {
      const { docs, hidden } = await this.read(owner);
      const next = [...new Set([...hidden, identifier.parse(id)])];
      await this.check(owner);
      // Only a local tombstone; never delete an external file or cancel a task.
      await this.storage.setItem(documentHiddenKey(owner), JSON.stringify(next));
      await this.check(owner);
      return mergeDocuments(docs, [], next);
    });
  }
  legacyAvailable(owner: string): Promise<boolean> {
    return serialized(this.storage, async () => {
      await this.check(owner);
      const binding = await this.storage.getItem(LEGACY_OWNER_KEY);
      const raw = await this.storage.getItem(LEGACY_DOCUMENT_LIBRARY_KEY);
      await this.check(owner);
      if (!raw || (binding && binding !== owner)) return false;
      if (!binding) return true;
      const { docs, hidden } = await this.read(owner);
      const present = new Set([...docs.map(doc => doc.id), ...hidden]);
      try { return parseDocumentCache(raw).some(doc => !present.has(doc.id)); }
      catch { return true; } // Explicit adoption can report corruption without hiding the valid owner library.
    });
  }
  adoptLegacy(owner: string): Promise<DocEntry[]> {
    return serialized(this.storage, async () => {
      const { docs, hidden } = await this.read(owner);
      const binding = await this.storage.getItem(LEGACY_OWNER_KEY);
      if (binding && binding !== owner) throw new CommandError("forbidden");
      const legacy = parseDocumentCache(await this.storage.getItem(LEGACY_DOCUMENT_LIBRARY_KEY));
      const next = mergeDocuments(legacy, docs, hidden);
      await this.check(owner);
      // Reserve one local owner before copy. Source remains intact even if the copy fails.
      await this.storage.setItem(LEGACY_OWNER_KEY, owner);
      await this.check(owner);
      await this.storage.setItem(documentLibraryKey(owner), JSON.stringify(next));
      await this.check(owner);
      return next;
    });
  }
}

/** Single picker/batch flight; checks owner before reading, sending and persisting. */
export class DocumentUploader {
  private busy = false;
  constructor(private library: DocumentLibrary, private session: () => Promise<Session>) {}
  async run(options: {
    owner: string; language: string;
    pick: () => Promise<{ canceled: boolean; assets?: PickedFile[] | null }>;
    reader: PickedFileReader;
    upload: (input: { base64: string; fileName: string; mimeType: string; language: string }) => Promise<unknown>;
    onSaved: (docs: DocEntry[]) => void;
    onFailure: (name: string, error: unknown) => void;
  }): Promise<boolean> {
    if (this.busy) return false;
    this.busy = true;
    const check = async () => { if ((await this.session()).owner !== options.owner) throw new CommandError("auth"); };
    try {
      await check();
      const picked = await options.pick();
      await check();
      if (picked.canceled || !picked.assets?.length) return true;
      if (picked.assets.length > 10) throw new CommandError("protocol");
      for (const asset of picked.assets) {
        try {
          await check();
          const name = asset.name?.trim();
          const size = asset.size ?? asset.file?.size;
          if (!name || name.length > 255 || /[\\/\x00-\x1f]/.test(name) || !/\.pdf$/i.test(name)
            || (asset.mimeType && !["application/pdf", "application/octet-stream"].includes(asset.mimeType.toLowerCase()))
            || (size !== undefined && (!Number.isFinite(size) || size <= 0 || size > MAX_DOCUMENT_BYTES))) throw new Error("PDF_INVALID");
          const base64 = await readPickedFileBase64(asset, { ...options.reader, maxBytes: MAX_DOCUMENT_BYTES });
          if (!/^JVBERi0/.test(base64) || !/^[A-Za-z0-9+/]*={0,2}$/.test(base64)) throw new Error("PDF_INVALID");
          await check();
          const response = await options.upload({ base64, fileName: name, mimeType: "application/pdf", language: options.language });
          await check();
          const entry = parseDocumentUpload(response, `doc_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 12)}`);
          const docs = await this.library.upsert(options.owner, [entry]);
          await check();
          options.onSaved(docs);
        } catch (error) {
          // Stop the rest of a batch if owner/session changed; never switch owners mid-flight.
          await check();
          if (documentRequiresSignIn(error)) throw new CommandError("auth");
          options.onFailure(asset.name ?? "PDF", error);
        }
      }
      return true;
    } finally { this.busy = false; }
  }
}

export function documentCopy(language: string, nl: string, de: string, en: string): string {
  return language === "de" ? de : language === "en" ? en : nl;
}
export function documentRequiresSignIn(error: unknown): boolean {
  const value = error as { kind?: string; data?: { code?: string; httpStatus?: number }; message?: string } | null;
  return value?.kind === "auth" || value?.kind === "forbidden" || value?.data?.code === "UNAUTHORIZED"
    || value?.data?.code === "FORBIDDEN" || value?.data?.httpStatus === 401 || value?.data?.httpStatus === 403
    || /MC_DEVICE_SESSION/.test(value?.message ?? "");
}
export function documentFailureText(error: unknown, language: string): string {
  const kind = error instanceof CommandError ? error.kind : "";
  const code = (error as { data?: { code?: string }; message?: string })?.data?.code;
  if (documentRequiresSignIn(error)) return documentCopy(language, "Aanmelden bij MC vereist; actie geblokkeerd.", "MC-Anmeldung erforderlich; Aktion gesperrt.", "MC sign-in required; action blocked.");
  if (kind === "storage") return documentCopy(language, "Lokale opslag mislukt of beschadigd; brondata niet overschreven.", "Lokaler Speicher fehlgeschlagen oder beschädigt; Quelldaten nicht überschrieben.", "Local storage failed or is corrupt; source data was not overwritten.");
  if (kind === "protocol") return documentCopy(language, "Ongeldig antwoord; upload/verwerking niet bevestigd.", "Ungültige Antwort; Upload/Verarbeitung nicht bestätigt.", "Invalid response; upload/processing not confirmed.");
  if (code === "TOO_MANY_REQUESTS" || code === "PRECONDITION_FAILED" || /\b(412|429)\b/.test((error as Error)?.message ?? "")) return documentCopy(language, "MC/providerquotum of voorwaarde blokkeert verwerking; niet opnieuw verstuurd.", "MC/Provider-Kontingent oder Voraussetzung blockiert die Verarbeitung; nicht erneut gesendet.", "MC/provider quota or precondition blocks processing; not resent.");
  if (/FILE_SIZE|PDF_INVALID|WEB_PICKED/.test((error as Error)?.message ?? "")) return documentCopy(language, "Kies een geldige, niet-lege PDF van maximaal 10 MB (maximaal 10 per keer).", "Gültige, nicht leere PDF bis 10 MB wählen (maximal 10 pro Auswahl).", "Choose a valid, non-empty PDF up to 10 MB (maximum 10 per batch).");
  return documentCopy(language, "Actie niet bevestigd. Een upload kan wel ontvangen zijn; niet automatisch opnieuw verstuurd.", "Aktion nicht bestätigt. Ein Upload könnte empfangen worden sein; nicht automatisch erneut gesendet.", "Action not confirmed. An upload may have been received; not automatically resent.");
}
