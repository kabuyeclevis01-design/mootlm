// SQLite connection for the knowledge base.
//
// One file on disk replaces ~280 loose corpus files and the ~26MB packed
// Float32Array the old store rebuilt in every process. The seam to Postgres +
// pgvector lives here: swap this module and lib/kb/retrieve.ts, and the base
// tables port unchanged.

import Database from "better-sqlite3";
import * as sqliteVec from "sqlite-vec";
import fs from "fs";
import path from "path";

export const DB_PATH =
  process.env.MOOTLM_DB_PATH ?? path.join(process.cwd(), "data", "kb.sqlite");

const SCHEMA_PATH = path.join(process.cwd(), "lib", "kb", "schema.sql");

/** Bumped when the schema changes in a way the migration must redo. */
export const SCHEMA_VERSION = 1;

/**
 * Writes are opt-in per call site, not per process.
 *
 * Retrieval opens read-only so a stray write can't corrupt the KB under
 * concurrent requests; migration, uploads and researched-case caching pass
 * `write: true`. `MOOTLM_DB_READONLY=1` refuses writes outright, which is what
 * a read-only deploy target wants — better a clear error at the seam than an
 * opaque SQLITE_READONLY from somewhere deep in a transaction.
 */
const writesBlocked = () => process.env.MOOTLM_DB_READONLY === "1";

export type KbDatabase = Database.Database;

/**
 * The SQLite-specific objects: a vector index and a full-text index.
 *
 * Kept out of schema.sql because they have no literal Postgres equivalent —
 * vec_chunks becomes a `vector(384)` column with an HNSW index, and chunks_fts
 * becomes a generated tsvector with a GIN index.
 *
 * Sector and verified filters deliberately do NOT live inside vec0: its
 * metadata filtering semantics are still settling, and filtering in the outer
 * join is both safer and what the Postgres port will do anyway.
 */
function virtualTables(dim: number): string {
  return `
CREATE VIRTUAL TABLE IF NOT EXISTS vec_chunks USING vec0(
  chunk_rowid INTEGER PRIMARY KEY,
  embedding   FLOAT[${dim}] distance_metric=cosine
);

CREATE VIRTUAL TABLE IF NOT EXISTS chunks_fts USING fts5(
  ref, title, text,
  content='chunks', content_rowid='rowid_pk', tokenize='porter unicode61'
);

CREATE TRIGGER IF NOT EXISTS chunks_ai AFTER INSERT ON chunks BEGIN
  INSERT INTO chunks_fts(rowid, ref, title, text)
    VALUES (new.rowid_pk, new.ref, new.title, new.text);
END;
-- vec_chunks is a virtual table and cannot carry a foreign key, so deleting a
-- document would cascade to its chunks and strand their vectors. Orphans are
-- not harmless: the knn search still returns them and the join then discards
-- them, quietly consuming the over-fetch window and shrinking real recall.
CREATE TRIGGER IF NOT EXISTS chunks_ad AFTER DELETE ON chunks BEGIN
  INSERT INTO chunks_fts(chunks_fts, rowid, ref, title, text)
    VALUES ('delete', old.rowid_pk, old.ref, old.title, old.text);
  DELETE FROM vec_chunks WHERE chunk_rowid = old.rowid_pk;
END;
CREATE TRIGGER IF NOT EXISTS chunks_au AFTER UPDATE ON chunks BEGIN
  INSERT INTO chunks_fts(chunks_fts, rowid, ref, title, text)
    VALUES ('delete', old.rowid_pk, old.ref, old.title, old.text);
  INSERT INTO chunks_fts(rowid, ref, title, text)
    VALUES (new.rowid_pk, new.ref, new.title, new.text);
END;
`;
}

/** Open a connection with the vector extension loaded. Caller closes it. */
export function openDb(
  opts: { create?: boolean; write?: boolean; dim?: number } = {}
): KbDatabase {
  const { create = false, write = false, dim = 384 } = opts;
  const wantsWrite = create || write;
  if (wantsWrite && writesBlocked()) {
    throw new Error(
      "The knowledge base is read-only (MOOTLM_DB_READONLY=1) — uploads and " +
        "case research are unavailable in this environment."
    );
  }
  if (create) fs.mkdirSync(path.dirname(DB_PATH), { recursive: true });
  const db = new Database(DB_PATH, {
    readonly: !wantsWrite,
    fileMustExist: !create,
  });
  sqliteVec.load(db);
  if (create) {
    db.exec(fs.readFileSync(SCHEMA_PATH, "utf8"));
    db.exec(virtualTables(dim));
  }
  return db;
}

// Cached per process, like the corpus promise it replaces: /api/judge and
// /api/opposing can be in flight at once and should share one handle.
let cached: KbDatabase | null = null;
let cachedFailed = false;

/**
 * Shared read handle, or null when the KB has not been built.
 *
 * Returning null rather than throwing keeps the app working before the
 * migration has been run — retrieval falls back to the file corpus.
 */
export function getDb(): KbDatabase | null {
  if (cached) return cached;
  if (cachedFailed) return null;
  try {
    cached = openDb();
    return cached;
  } catch (err) {
    cachedFailed = true;
    console.warn(
      `kb: ${DB_PATH} unavailable, falling back to the file corpus ` +
        `(${err instanceof Error ? err.message : err})`
    );
    return null;
  }
}

export function kbAvailable(): boolean {
  return getDb() !== null;
}

export function closeDb(): void {
  cached?.close();
  cached = null;
  cachedFailed = false;
}

/** Pack a vector row for vec0, which takes a raw little-endian f32 blob. */
export function toBlob(v: Float32Array): Buffer {
  return Buffer.from(v.buffer, v.byteOffset, v.byteLength);
}

/**
 * vec0 primary keys must be bound as BigInt.
 *
 * Passing a plain JS number fails with "Only integers are allows for primary
 * key values" — better-sqlite3 hands vec0 a double and the extension rejects
 * it. Every insert into and lookup against vec_chunks goes through this.
 */
export function vecKey(rowid: number): bigint {
  return BigInt(rowid);
}
