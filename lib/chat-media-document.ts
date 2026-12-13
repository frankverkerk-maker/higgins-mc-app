import { CommandError } from "./command-task-client";
import { MAX_DOCUMENT_BYTES, parseDocumentCache, parseDocumentUpload, type DocEntry } from "./document-library";
import type { PickedFile } from "./picked-file";

/** Same PDF preconditions as the existing document uploader; no bytes sent yet. */
export function chatPdfName(asset: PickedFile): string {
  const name = asset.name?.trim();
  const size = asset.size ?? asset.file?.size;
  if (!name || name.length > 255 || /[\\/\x00-\x1f]/.test(name) || !/\.pdf$/i.test(name)
    || (asset.mimeType && !["application/pdf", "application/octet-stream"].includes(asset.mimeType.toLowerCase()))
    || (size !== undefined && (!Number.isFinite(size) || size <= 0 || size > MAX_DOCUMENT_BYTES))) throw new Error("PDF_INVALID");
  return name;
}
export function validateChatPdfBytes(base64: string): void {
  if (!/^JVBERi0/.test(base64) || !/^[A-Za-z0-9+/]*={0,2}$/.test(base64)) throw new Error("PDF_INVALID");
}

/** Only NEW responses use MC-relative normalization; restored messages never do. */
export function parseChatDocumentResponse(value: unknown, id: string, caption = "", fallbackName?: string): DocEntry {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new CommandError("protocol");
  const source = value as Record<string, unknown>;
  if (source.success === false) throw new CommandError("protocol");
  const doc = parseDocumentUpload({ ...source, higginsResponse: source.higginsResponse ?? caption,
    fileName: source.fileName ?? fallbackName }, id);
  // The library's upload adapter aliases delegationTaskId; retain an explicit analysis ID too.
  return parseDocumentCache(JSON.stringify([{ ...doc, analysisTaskId: source.analysisTaskId ?? doc.analysisTaskId }]))[0];
}
export function chatDocumentFields(doc: DocEntry) {
  return { type: "pdf" as const, content: doc.higginsResponse, pdfUrl: doc.url, pdfFileName: doc.fileName,
    pdfSizeBytes: doc.sizeBytes, pageCount: doc.pageCount, assignedAgent: doc.assignedAgent,
    delegationTaskId: doc.delegationTaskId, analysisTaskId: doc.analysisTaskId,
    shareUrl: doc.shareUrl, pendingDocDelegation: doc.pendingDocDelegation };
}
