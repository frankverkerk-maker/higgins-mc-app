import { describe, expect, it, vi } from "vitest";
import { readPickedFileBase64 } from "../lib/picked-file";

describe("picked file platform boundary", () => {
  it("reads actual browser File bytes without calling the unavailable native reader", async () => {
    const readNative = vi.fn(() => Promise.reject(new Error("native must not run")));
    const file = { size: 5, arrayBuffer: async () => new Uint8Array([37, 80, 68, 70, 45]).buffer };
    await expect(readPickedFileBase64({ uri: "blob:local-fixture", file }, { platform: "web", readNative }))
      .resolves.toBe("JVBERi0=");
    expect(readNative).not.toHaveBeenCalled();
  });

  it("keeps the native filesystem adapter only on native platforms", async () => {
    const readNative = vi.fn(async () => "JVBERi0=");
    await expect(readPickedFileBase64({ uri: "file:///local-fixture.pdf", size: 5 }, { platform: "ios", readNative }))
      .resolves.toBe("JVBERi0=");
    expect(readNative).toHaveBeenCalledTimes(1);
    expect(readNative).toHaveBeenCalledWith("file:///local-fixture.pdf");
  });

  it("never fetches a remote URI as a fallback for missing browser File data", async () => {
    const readNative = vi.fn(async () => "unused");
    await expect(readPickedFileBase64({ uri: "https://untrusted.invalid/document.pdf" }, { platform: "web", readNative }))
      .rejects.toThrow("WEB_PICKED_FILE_REQUIRED");
    expect(readNative).not.toHaveBeenCalled();
  });

  it.each([0, -1, Number.NaN, Number.POSITIVE_INFINITY, 11])("rejects invalid or oversized declared size %s before reading", async size => {
    const readNative = vi.fn(async () => "unused");
    const arrayBuffer = vi.fn(async () => new Uint8Array([1]).buffer);
    await expect(readPickedFileBase64({ uri: "blob:fixture", size, file: { arrayBuffer } },
      { platform: "web", readNative, maxBytes: 10 })).rejects.toThrow("FILE_SIZE_INVALID");
    expect(arrayBuffer).not.toHaveBeenCalled();
    expect(readNative).not.toHaveBeenCalled();
  });

  it("checks actual browser bytes even when picker size is absent", async () => {
    await expect(readPickedFileBase64({ uri: "blob:fixture", file: { arrayBuffer: async () => new Uint8Array(11).buffer } },
      { platform: "web", readNative: vi.fn(), maxBytes: 10 })).rejects.toThrow("FILE_SIZE_INVALID");
  });

  it("rejects empty browser and native results", async () => {
    await expect(readPickedFileBase64({ uri: "blob:empty", file: { arrayBuffer: async () => new ArrayBuffer(0) } },
      { platform: "web", readNative: vi.fn() })).rejects.toThrow("FILE_SIZE_INVALID");
    await expect(readPickedFileBase64({ uri: "file:///empty" },
      { platform: "android", readNative: async () => "" })).rejects.toThrow("FILE_SIZE_INVALID");
  });
});

describe("native canonical base64 and exact decoded byte limits", () => {
  it.each([
    ["YQ==", 1], ["YWI=", 2], ["YWJj", 3],
  ] as const)("accepts canonical %s at exact cap %i", async (base64, maxBytes) => {
    await expect(readPickedFileBase64({ uri: "file:///synthetic", size: maxBytes },
      { platform: "ios", readNative: async () => base64, maxBytes })).resolves.toBe(base64);
  });

  it.each([1, 2, 3, 4, 5, 6])("checks decoded bytes below/at/above cap %i independently of declared size", async maxBytes => {
    for (const length of [maxBytes - 1, maxBytes, maxBytes + 1].filter(value => value > 0)) {
      const base64 = Buffer.alloc(length, 97).toString("base64");
      const result = readPickedFileBase64({ uri: "file:///synthetic" },
        { platform: "android", readNative: async () => base64, maxBytes });
      if (length <= maxBytes) await expect(result).resolves.toBe(base64);
      else await expect(result).rejects.toThrow("FILE_SIZE_INVALID");
    }
  });

  it("accepts the existing 10 MiB cap including two padding characters", async () => {
    const maxBytes = 10 * 1024 * 1024;
    const base64 = Buffer.alloc(maxBytes, 97).toString("base64");
    await expect(readPickedFileBase64({ uri: "file:///synthetic", size: maxBytes },
      { platform: "ios", readNative: async () => base64 })).resolves.toBe(base64);
  });

  it.each([
    "YQ", "YQ=", "YQ===", "YQ==\n", " YQ==", "Y Q==", "YQ-_", "====", "Y=Q=", "!Q==",
    "YR==", "YWJ=", "YWJj=", "YQ==YQ==",
  ])("rejects non-canonical encoding %j before accepting native contents", async base64 => {
    await expect(readPickedFileBase64({ uri: "file:///synthetic" },
      { platform: "ios", readNative: async () => base64, maxBytes: 100 })).rejects.toThrow("FILE_SIZE_INVALID");
  });
});
