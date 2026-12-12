import { readFileSync } from "node:fs";
import { describe, it, expect, vi } from "vitest";
import {
  DocumentLibrary, DocumentUploader, LEGACY_DOCUMENT_LIBRARY_KEY,
  documentLibraryKey, documentHiddenKey, parseDocumentCache, parseDocumentUpload,
  documentOpenUrl, documentShareUrl, documentsFromChat, mergeDocuments, documentFailureText,
} from "../lib/document-library";
import { CommandError, MC_ORIGIN, commandChatStorageKey, type Storage } from "../lib/command-task-client";

const docsSource = readFileSync("app/(tabs)/docs.tsx", "utf8");
const detailSource = readFileSync("app/(tabs)/doc-detail.tsx", "utf8");
const entry = (id = "a", overrides = {}) => ({ id, fileName: `${id}.pdf`, url: "https://files.example.org/a.pdf", higginsResponse: "Analysis", uploadedAt: "2026-12-12T12:00:00.000Z", ...overrides });
const chat = (id = "b", overrides = {}) => ({ id, type: "pdf", pdfFileName: `${id}.pdf`, pdfUrl: "https://files.example.org/b.pdf", content: "New analysis", timestamp: "2026-12-12T12:01:00.000Z", ...overrides });
function harness(initial: Record<string, string> = {}) {
  const values = new Map(Object.entries(initial));
  let owner: string | undefined = "owner-a";
  const session = vi.fn(async () => {
    if (!owner) throw new CommandError("auth");
    return { owner, headers: { "x-higgins-device-session": "opaque-test-boundary-only" } };
  });
  const storage: Storage = {
    getItem: vi.fn(async key => values.get(key) ?? null),
    setItem: vi.fn(async (key, value) => { values.set(key, value); }),
  };
  return { values, storage, session, library: new DocumentLibrary(storage, session), setOwner(value?: string) { owner = value; } };
}
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(r => { resolve = r; });
  return { promise, resolve };
}
function pdfAsset(name = "test.pdf", text = "%PDF-1.7\nsynthetic only") {
  const bytes = new TextEncoder().encode(text);
  return { uri: "blob:synthetic", name, mimeType: "application/pdf", size: bytes.length,
    file: { size: bytes.length, arrayBuffer: vi.fn(async () => bytes.buffer as ArrayBuffer) } };
}
function uploadOptions(h: ReturnType<typeof harness>, extra = {}) {
  return {
    owner: "owner-a", language: "nl", pick: vi.fn(async () => ({ canceled: false, assets: [pdfAsset()] })),
    reader: { platform: "web", readNative: vi.fn(async () => { throw new Error("native reader must not run on web"); }) },
    upload: vi.fn(async (_input: { base64: string; fileName: string; mimeType: string; language: string }) => entry("server")), onSaved: vi.fn(), onFailure: vi.fn(), ...extra,
  };
}

describe("document screen regression contracts", () => {
  it("does not read or overwrite the global legacy library implicitly", () => {
    expect(docsSource).not.toMatch(/(?:getItem|setItem)\(DOCS_STORAGE_KEY/);
    expect(docsSource).toContain("DocumentLibrary");
  });
  it("resolves detail by owner record instead of trusting content URL parameters", () => {
    expect(detailSource).not.toContain("const analysis = higginsResponse");
    expect(detailSource).toContain("DocumentLibrary");
    expect(detailSource).toContain('router.replace("/(tabs)/docs")');
    expect(docsSource).toContain("params: { docId: doc.id }");
    expect(detailSource).toContain('library.load(owner, false)');
  });
  it("retains web/native confirmation and visible errors, PDF picker and no mutation retry", () => {
    expect(docsSource).toContain("window.confirm"); expect(docsSource).toContain("Alert.alert");
    expect(docsSource).toContain('accessibilityRole="alert"');
    expect(docsSource).toContain('type: "application/pdf"');
    expect(docsSource).toContain("useMutation({ retry: false })");
    expect(docsSource).toContain("useFocusEffect");
    expect(docsSource).not.toContain("getManusTaskUrl");
    expect(detailSource).not.toContain("https://manus.im/share/${");
  });
});

describe("owner-bound library persistence", () => {
  it("has exact shared keys and rejects absent owners", () => {
    expect(LEGACY_DOCUMENT_LIBRARY_KEY).toBe("higgins_docs_library");
    expect(documentLibraryKey("a/b")).not.toBe(documentLibraryKey("a%2Fb"));
    expect(documentHiddenKey("a")).not.toBe(documentHiddenKey("b"));
    expect(() => documentLibraryKey("")).toThrow();
    expect(() => documentHiddenKey(" ")).toThrow();
  });
  it("does not touch storage before a current session exists or for another owner", async () => {
    const h = harness(); h.setOwner(undefined);
    await expect(h.library.load("owner-a")).rejects.toMatchObject({ kind: "auth" });
    expect(h.storage.getItem).not.toHaveBeenCalled();
    h.setOwner("owner-b");
    await expect(h.library.load("owner-a")).rejects.toMatchObject({ kind: "auth" });
    expect(h.storage.getItem).not.toHaveBeenCalled();
  });
  it("never auto-adopts or rewrites legacy and isolates owners", async () => {
    const raw = JSON.stringify([entry("legacy")]);
    const h = harness({ [LEGACY_DOCUMENT_LIBRARY_KEY]: raw, [documentLibraryKey("owner-b")]: JSON.stringify([entry("b")]) });
    expect(await h.library.load("owner-a")).toEqual([]);
    expect(h.values.get(LEGACY_DOCUMENT_LIBRARY_KEY)).toBe(raw);
    expect(h.storage.setItem).not.toHaveBeenCalled();
    h.setOwner("owner-b"); expect((await h.library.load("owner-b")).map(d => d.id)).toEqual(["b"]);
  });
  it("explicitly adopts once locally, preserves source and forbids another owner", async () => {
    const raw = JSON.stringify([entry("legacy")]); const h = harness({ [LEGACY_DOCUMENT_LIBRARY_KEY]: raw });
    expect(await h.library.legacyAvailable("owner-a")).toBe(true);
    expect((await h.library.adoptLegacy("owner-a")).map(d => d.id)).toEqual(["legacy"]);
    expect(h.values.get(LEGACY_DOCUMENT_LIBRARY_KEY)).toBe(raw);
    expect(await h.library.legacyAvailable("owner-a")).toBe(false);
    h.setOwner("owner-b"); await expect(h.library.adoptLegacy("owner-b")).rejects.toMatchObject({ kind: "forbidden" });
    expect(h.values.has(documentLibraryKey("owner-b"))).toBe(false);
  });
  it("retains corrupt legacy for explicit recovery without overwriting the valid owner library", async () => {
    const h = harness({ [LEGACY_DOCUMENT_LIBRARY_KEY]: "{corrupt", [documentLibraryKey("owner-a")]: JSON.stringify([entry()]) });
    expect(await h.library.load("owner-a")).toHaveLength(1);
    expect(await h.library.legacyAvailable("owner-a")).toBe(true);
    await expect(h.library.adoptLegacy("owner-a")).rejects.toMatchObject({ kind: "storage" });
    expect(h.values.get(LEGACY_DOCUMENT_LIBRARY_KEY)).toBe("{corrupt");
    expect(parseDocumentCache(h.values.get(documentLibraryKey("owner-a"))!)).toHaveLength(1);
  });
  it("serializes concurrent refresh/import/upsert without dropping existing records", async () => {
    const h = harness({ [documentLibraryKey("owner-a")]: JSON.stringify([entry("a")]), [commandChatStorageKey("owner-a")]: JSON.stringify([chat("b")]) });
    await Promise.all([h.library.load("owner-a"), h.library.upsert("owner-a", [entry("c")]), h.library.load("owner-a")]);
    expect((await h.library.load("owner-a")).map(d => d.id).sort()).toEqual(["a", "b", "c"]);
    expect(JSON.parse(h.values.get(documentLibraryKey("owner-a"))!).map((d: any) => d.id).sort()).toEqual(["a", "b", "c"]);
  });
  it("refresh imports new chat PDFs and upserts completed metadata retaining task binding", async () => {
    const h = harness({ [commandChatStorageKey("owner-a")]: JSON.stringify([chat("b", { delegationTaskId: "mc-task-1", assignedAgent: "Ada" })]) });
    await h.library.load("owner-a");
    h.values.set(commandChatStorageKey("owner-a"), JSON.stringify([chat("b", { content: "Finished", assignedAgent: "Ada" }), chat("c")]));
    const next = await h.library.load("owner-a");
    expect(next).toHaveLength(2); expect(next.find(d => d.id === "b")).toMatchObject({ higginsResponse: "Finished", analysisTaskId: "mc-task-1" });
    expect(next.find(d => d.id === "b")?.delegationTaskId).toBeUndefined();
  });
  it("hide tombstones survive refresh/remount and concurrent upsert, without server effects", async () => {
    const h = harness({ [commandChatStorageKey("owner-a")]: JSON.stringify([chat("b")]) });
    await h.library.load("owner-a");
    await Promise.all([h.library.hide("owner-a", "b"), h.library.upsert("owner-a", [entry("c")])]);
    const remounted = new DocumentLibrary(h.storage, h.session);
    expect((await remounted.load("owner-a")).map(d => d.id)).toEqual(["c"]);
    expect(JSON.parse(h.values.get(documentHiddenKey("owner-a"))!)).toEqual(["b"]);
  });
  it.each(["{}", "null", '[{"fileName":3}]', "[", JSON.stringify([entry("a"), entry("a")])])("fails closed and preserves corrupt cache %s", async raw => {
    const h = harness({ [documentLibraryKey("owner-a")]: raw });
    await expect(h.library.load("owner-a")).rejects.toMatchObject({ kind: "storage" });
    expect(h.values.get(documentLibraryKey("owner-a"))).toBe(raw); expect(h.storage.setItem).not.toHaveBeenCalled();
  });
  it("propagates failed reads/writes rather than reporting successful persistence", async () => {
    const h = harness(); vi.mocked(h.storage.getItem).mockRejectedValueOnce(new Error("read failed"));
    await expect(h.library.load("owner-a")).rejects.toMatchObject({ kind: "storage" });
    vi.mocked(h.storage.setItem).mockRejectedValueOnce(new Error("quota"));
    await expect(h.library.upsert("owner-a", [entry()])).rejects.toMatchObject({ kind: "storage" });
    expect(await h.library.load("owner-a")).toEqual([]);
  });
  it("rejects late owner results and does not write new owner storage", async () => {
    const h = harness(); const gate = deferred<string | null>();
    vi.mocked(h.storage.getItem).mockImplementationOnce(() => gate.promise);
    const work = h.library.upsert("owner-a", [entry()]);
    await vi.waitFor(() => expect(h.storage.getItem).toHaveBeenCalled());
    h.setOwner("owner-b"); gate.resolve("[]");
    await expect(work).rejects.toMatchObject({ kind: "auth" });
    expect(h.storage.setItem).not.toHaveBeenCalled();
  });
  it("rejects a result when owner changes while the storage write is pending", async () => {
    const h = harness(); const gate = deferred<void>();
    vi.mocked(h.storage.setItem).mockImplementationOnce(() => gate.promise);
    const work = h.library.upsert("owner-a", [entry()]);
    await vi.waitFor(() => expect(h.storage.setItem).toHaveBeenCalled()); h.setOwner("owner-b"); gate.resolve();
    await expect(work).rejects.toMatchObject({ kind: "auth" });
    expect(h.values.has(documentLibraryKey("owner-b"))).toBe(false);
  });
});

describe("document validation and URL provenance", () => {
  it("preserves analysis/pending metadata and resolves only known MC relative storage", () => {
    const pending = { targetAgent: "Ada", taskDescription: "Review", confidence: 0.6, summary: "Summary", pdfText: "Original" };
    const parsed = parseDocumentUpload({ ...entry(), url: "/manus-storage/test.pdf", pageCount: 2, pendingDocDelegation: pending, delegationTaskId: "mc-task" }, "new");
    expect(parsed.url).toBe(`${MC_ORIGIN}/manus-storage/test.pdf`);
    expect(parsed.pendingDocDelegation).toEqual(pending); expect(parsed.analysisTaskId).toBe("mc-task");
    expect(documentShareUrl(parsed.delegationTaskId)).toBeNull();
  });
  it.each(["/manus-storage/../other.pdf", "/manus-storage/%2e%2e/other.pdf", "/manus-storage/%2Fother.pdf", "/manus-storage/%5Cother.pdf", "/manus-storage/%00.pdf"]) ("rejects traversal in relative storage response %s", url => {
    expect(() => parseDocumentUpload({ ...entry(), url }, "x")).toThrow();
  });
  it.each([null, {}, { error: "bad" }, { ...entry(), fileName: 3 }, { ...entry(), higginsResponse: undefined }, { ...entry(), uploadedAt: "bad" }, { ...entry(), url: "/unknown/x" }])("rejects malformed upload result", value => {
    expect(() => parseDocumentUpload(value, "x")).toThrow();
  });
  it.each(["javascript:alert(1)", "http://files.example.org/a.pdf", "//evil.example/a", "/manus-storage/a.pdf", "https://a:b@example.org/x", "https://localhost/x", "https://127.0.0.1/x", "https://example.org/api/private", "https://example.org/x#fragment"]) ("does not open unsafe/unproven URL %s", url => {
    expect(documentOpenUrl(url)).toBeNull();
  });
  it("accepts an explicit HTTPS download and only an actual Manus share URL", () => {
    expect(documentOpenUrl("https://files.example.org/a.pdf?signature=synthetic")).toBeTruthy();
    expect(documentShareUrl("https://manus.im/share/abc_123")).toBe("https://manus.im/share/abc_123");
    for (const url of ["mc-task-1", "https://evil.example/share/x", "https://manus.im/share/a/b", "https://manus.im/share/a?x=y", "https://manus.im/share/%2f"]) expect(documentShareUrl(url)).toBeNull();
  });
  it("ignores non-PDF chat messages, validates PDF metadata and handles legacy relative addresses without opening them", () => {
    expect(documentsFromChat(JSON.stringify([{ type: "text", content: "ok" }]))).toEqual([]);
    expect(() => documentsFromChat(JSON.stringify([chat("x", { pdfFileName: 4 })]))).toThrow();
    const parsed = parseDocumentCache(JSON.stringify([entry("a", { url: "/manus-storage/old.pdf" })]));
    expect(parsed).toHaveLength(1); expect(documentOpenUrl(parsed[0].url)).toBeNull();
    expect(mergeDocuments([entry()], [entry("a", { higginsResponse: "New" })])[0].higginsResponse).toBe("New");
  });
  it.each(["nl", "de", "en"])("provides local visible errors in %s", language => {
    expect(documentFailureText(new CommandError("auth"), language)).toMatch(/MC/);
    expect(documentFailureText(new CommandError("storage"), language)).not.toBe(documentFailureText(new Error("offline"), language));
  });
});

describe("PDF upload using actual picked-file helper, with only external adapters isolated", () => {
  it("uses real web File arrayBuffer, strips no imaginary URL, saves only validated response", async () => {
    const h = harness(); const asset = pdfAsset(); const options = uploadOptions(h, { pick: vi.fn(async () => ({ canceled: false, assets: [asset] })) });
    await new DocumentUploader(h.library, h.session).run(options);
    expect(asset.file.arrayBuffer).toHaveBeenCalledOnce(); expect(options.reader.readNative).not.toHaveBeenCalled();
    expect(options.upload).toHaveBeenCalledOnce(); expect(options.upload.mock.calls[0][0]).toMatchObject({ fileName: "test.pdf", mimeType: "application/pdf", language: "nl" });
    expect((options.upload.mock.calls[0][0] as any).base64).toBe(btoa("%PDF-1.7\nsynthetic only"));
    expect(options.onSaved).toHaveBeenCalledOnce(); expect(options.onFailure).not.toHaveBeenCalled();
  });
  it("retains native legacy reader injection", async () => {
    const h = harness(); const readNative = vi.fn(async () => btoa("%PDF-1.7\nsynthetic only"));
    const options = uploadOptions(h, { reader: { platform: "ios", readNative } });
    await new DocumentUploader(h.library, h.session).run(options);
    expect(readNative).toHaveBeenCalledWith("blob:synthetic"); expect(options.upload).toHaveBeenCalledOnce();
  });
  it("does not open picker, reader or upload without a current owner", async () => {
    const h = harness(); h.setOwner(undefined); const options = uploadOptions(h);
    await expect(new DocumentUploader(h.library, h.session).run(options)).rejects.toMatchObject({ kind: "auth" });
    expect(options.pick).not.toHaveBeenCalled(); expect(options.upload).not.toHaveBeenCalled();
  });
  it("locks before picker and releases on cancel, preventing duplicate batches", async () => {
    const h = harness(); const gate = deferred<{ canceled: boolean }>();
    const options = uploadOptions(h, { pick: vi.fn(() => gate.promise) }); const uploader = new DocumentUploader(h.library, h.session);
    const first = uploader.run(options); await vi.waitFor(() => expect(options.pick).toHaveBeenCalledOnce());
    expect(await uploader.run(options)).toBe(false); gate.resolve({ canceled: true }); await first;
    expect(options.upload).not.toHaveBeenCalled();
    await uploader.run(uploadOptions(h, { pick: vi.fn(async () => ({ canceled: true })) }));
  });
  it.each([
    { name: "bad.exe" }, { name: "../bad.pdf" }, { mimeType: "image/png" }, { size: 0 }, { size: 10 * 1024 * 1024 + 1 },
  ])("rejects invalid metadata before reading bytes or sending %j", async overrides => {
    const h = harness(); const asset = { ...pdfAsset(), ...overrides };
    const options = uploadOptions(h, { pick: vi.fn(async () => ({ canceled: false, assets: [asset] })) });
    await new DocumentUploader(h.library, h.session).run(options);
    expect(asset.file.arrayBuffer).not.toHaveBeenCalled(); expect(options.upload).not.toHaveBeenCalled(); expect(options.onFailure).toHaveBeenCalledOnce();
  });
  it("rejects non-PDF bytes and accepts a PDF signature even with missing MIME", async () => {
    const h = harness(); const invalid = pdfAsset("bad.pdf", "not PDF"); const valid = { ...pdfAsset(), mimeType: undefined };
    const options = uploadOptions(h, { pick: vi.fn(async () => ({ canceled: false, assets: [invalid, valid] })) });
    await new DocumentUploader(h.library, h.session).run(options);
    expect(options.upload).toHaveBeenCalledOnce(); expect(options.onFailure).toHaveBeenCalledOnce(); expect(options.onSaved).toHaveBeenCalledOnce();
  });
  it("partial batches persist successes and do not retry lost acknowledgements", async () => {
    const h = harness(); const upload = vi.fn().mockRejectedValueOnce(new Error("lost ACK")).mockResolvedValueOnce(entry());
    const options = uploadOptions(h, { upload, pick: vi.fn(async () => ({ canceled: false, assets: [pdfAsset("one.pdf"), pdfAsset("two.pdf")] })) });
    await new DocumentUploader(h.library, h.session).run(options);
    expect(upload).toHaveBeenCalledTimes(2); expect(options.onFailure).toHaveBeenCalledOnce(); expect(options.onSaved).toHaveBeenCalledOnce();
    expect(await h.library.load("owner-a")).toHaveLength(1);
  });
  it.each([401, 403])("stops the whole upload batch on HTTP %s without retry or another asset", async httpStatus => {
    const h = harness(); const options = uploadOptions(h, {
      upload: vi.fn(async () => { throw { data: { httpStatus } }; }),
      pick: vi.fn(async () => ({ canceled: false, assets: [pdfAsset(), pdfAsset("next.pdf")] })),
    });
    await expect(new DocumentUploader(h.library, h.session).run(options)).rejects.toMatchObject({ kind: "auth" });
    expect(options.upload).toHaveBeenCalledOnce(); expect(options.onSaved).not.toHaveBeenCalled();
    expect(h.storage.setItem).not.toHaveBeenCalled();
  });
  it("rejects malformed responses and failed persistence without false success", async () => {
    const h = harness(); const options = uploadOptions(h, { upload: vi.fn(async () => ({ error: "bad" })) });
    await new DocumentUploader(h.library, h.session).run(options);
    expect(options.onSaved).not.toHaveBeenCalled(); expect(options.onFailure).toHaveBeenCalledOnce();
    const valid = uploadOptions(h); vi.mocked(h.storage.setItem).mockRejectedValueOnce(new Error("quota"));
    await new DocumentUploader(h.library, h.session).run(valid);
    expect(valid.onSaved).not.toHaveBeenCalled(); expect(valid.onFailure).toHaveBeenCalledOnce();
  });
  it("late upload response cannot attach to another owner and no second asset is uploaded", async () => {
    const h = harness(); const gate = deferred<unknown>();
    const options = uploadOptions(h, { upload: vi.fn(() => gate.promise), pick: vi.fn(async () => ({ canceled: false, assets: [pdfAsset(), pdfAsset("two.pdf")] })) });
    const work = new DocumentUploader(h.library, h.session).run(options);
    await vi.waitFor(() => expect(options.upload).toHaveBeenCalledOnce()); h.setOwner("owner-b"); gate.resolve(entry());
    await expect(work).rejects.toMatchObject({ kind: "auth" });
    expect(options.onSaved).not.toHaveBeenCalled(); expect(h.storage.setItem).not.toHaveBeenCalled(); expect(options.upload).toHaveBeenCalledOnce();
  });
});
