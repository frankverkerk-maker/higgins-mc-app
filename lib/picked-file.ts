export type PickedFile = {
  uri: string;
  name?: string;
  size?: number;
  mimeType?: string;
  file?: { size?: number; arrayBuffer(): Promise<ArrayBuffer> };
};

export type PickedFileReader = {
  platform: string;
  readNative: (uri: string) => Promise<string>;
  maxBytes?: number;
};

function nativeBase64ByteLength(value: string): number {
  if (!value || value.length % 4 !== 0) throw new Error("FILE_SIZE_INVALID");
  const padding = value.endsWith("==") ? 2 : value.endsWith("=") ? 1 : 0;
  const end = value.length - padding;
  // Linear alphabet check, not a repeated quartet regex (large files must not
  // overflow the regexp stack). No decoding/allocation of the binary payload.
  if (/[^A-Za-z0-9+/]/.test(value.slice(0, end))) throw new Error("FILE_SIZE_INVALID");
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
  const finalSextet = alphabet.indexOf(value[end - 1]);
  if ((padding === 2 && (finalSextet & 15) !== 0) || (padding === 1 && (finalSextet & 3) !== 0)) {
    throw new Error("FILE_SIZE_INVALID"); // Canonical encodings have zero unused bits.
  }
  return value.length / 4 * 3 - padding;
}

/** The browser picker supplies a File; never fetch a user-controlled remote URL. */
export async function readPickedFileBase64(asset: PickedFile, options: PickedFileReader): Promise<string> {
  const maxBytes = options.maxBytes ?? 10 * 1024 * 1024;
  const size = asset.size ?? asset.file?.size;
  if (size !== undefined && (!Number.isFinite(size) || size <= 0 || size > maxBytes)) {
    throw new Error("FILE_SIZE_INVALID");
  }
  if (options.platform !== "web") {
    const result = await options.readNative(asset.uri);
    if (nativeBase64ByteLength(result) > maxBytes) throw new Error("FILE_SIZE_INVALID");
    return result;
  }
  if (!asset.file?.arrayBuffer) throw new Error("WEB_PICKED_FILE_REQUIRED");
  const bytes = new Uint8Array(await asset.file.arrayBuffer());
  if (!bytes.length || bytes.length > maxBytes) throw new Error("FILE_SIZE_INVALID");
  let binary = "";
  for (let offset = 0; offset < bytes.length; offset += 8192) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + 8192));
  }
  return btoa(binary);
}
