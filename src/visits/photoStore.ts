// Where photo bytes live, picked by env PHOTO_STORE:
//   "disk" (default, local dev): the file multer wrote under UPLOAD_DIR is the photo; photos.path points at it.
//   "db": the bytes are copied into photo_blobs in the same transaction as the photo row and its job, so any
//         API or worker instance can read them (Cloud Run instances don't share a disk). The multer file is
//         only a temp file and is removed after the commit.
// Uploads always land on local disk first (multer), so the magic-byte check works the same in both modes.
import { readFile, rm } from "node:fs/promises";
import type { Db } from "../db.js";
import { env } from "../env.js";

type Q = Pick<Db, "query">;
export type PhotoStoreKind = "disk" | "db";

export interface PhotoStore {
  readonly kind: PhotoStoreKind;
  /** Value for photos.path: the file path (disk) or a marker (db; the bytes are in photo_blobs). */
  rowPath(uploadedPath: string): string;
  /** Inside the upload transaction, after the photo row is inserted: persist the bytes (db mode). */
  save(tx: Q, photo: { id: string; mime: string; uploadedPath: string }): Promise<void>;
  /** After the upload transaction committed: drop temp files that are no longer needed (db mode). */
  afterCommit(uploadedPaths: string[]): Promise<void>;
  /** The photo's bytes, or null if they are gone (the job treats that as a permanent error). */
  read(q: Q, photo: { id: string; path: string }): Promise<Buffer | null>;
}

/** Current behaviour: the uploaded file stays where multer wrote it and is read back from that path. */
const diskStore: PhotoStore = {
  kind: "disk",
  rowPath: (uploadedPath) => uploadedPath,
  save: async () => {},
  afterCommit: async () => {},
  read: (_q, photo) => readFile(photo.path).catch(() => null),
};

/** Bytes in Postgres (photo_blobs): shared by every instance, removed with the photo (ON DELETE CASCADE). */
const dbStore: PhotoStore = {
  kind: "db",
  rowPath: () => "db:photo_blobs",
  save: async (tx, photo) => {
    const bytes = await readFile(photo.uploadedPath);
    await tx.query("INSERT INTO photo_blobs (photo_id, mime, bytes) VALUES ($1, $2, $3)", [photo.id, photo.mime, bytes]);
  },
  afterCommit: async (uploadedPaths) => {
    await Promise.all(uploadedPaths.map((p) => rm(p, { force: true })));
  },
  read: async (q, photo) => {
    const { rows } = await q.query<{ bytes: Uint8Array }>("SELECT bytes FROM photo_blobs WHERE photo_id = $1", [photo.id]);
    const bytes = rows[0]?.bytes;
    // pg returns a Buffer, PGlite a Uint8Array.
    return bytes ? Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength) : null;
  },
};

/** The configured store (env PHOTO_STORE). Read on every call, so tests can switch modes. */
export function photoStore(kind: PhotoStoreKind = env.PHOTO_STORE): PhotoStore {
  return kind === "db" ? dbStore : diskStore;
}
