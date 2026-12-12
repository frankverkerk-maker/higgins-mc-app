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

/** The browser picker supplies a File; never fetch a user-controlled remote URL. */
export async function readPickedFileBase64(asset: PickedFile, options: PickedFileReader): Promise<string> {
  const maxBytes = options.maxBytes ?? 10 * 1024 * 1024;
  const size = asset.size ?? asset.file?.size;
  if (size !== undefined && (!Number.isFinite(size) || size <= 0 || size > maxBytes)) {
    throw new Error("FILE_SIZE_INVALID");
  }
  if (options.platform !== "web") {
    const result = await options.readNative(asset.uri);
    if (!result || Math.floor(result.length * 3 / 4) > maxBytes) throw new Error("FILE_SIZE_INVALID");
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
