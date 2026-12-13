import type { Express } from "express";

/** CC has no verified key-to-owner contract for this generic legacy namespace.
 * MC owns downloads; a CC account or opaque header does not authorize arbitrary
 * keys to be presigned with a CC server credential.
 */
export function registerStorageProxy(app: Express) {
  app.get("/manus-storage/*", (_req, res) => {
    res.set("Cache-Control", "no-store");
    res.status(403).json({ error: "STORAGE_OWNER_BINDING_REQUIRED" });
  });
}
