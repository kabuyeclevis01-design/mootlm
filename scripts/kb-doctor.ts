// Health check for the SQLite knowledge base.
//
// Verifies the native stack actually works on this machine (better-sqlite3 +
// the sqlite-vec loadable extension + FTS5), then reports on the built KB.
// Run this first when anything KB-shaped misbehaves.
//
// Run: npx tsx scripts/kb-doctor.ts

import Database from "better-sqlite3";
import * as sqliteVec from "sqlite-vec";
import { promises as fs } from "fs";
import { DB_PATH, openDb, vecKey } from "../lib/kb/db";
import { EMBEDDING_DIM } from "../lib/rag/embeddings";

const f32 = (a: number[]) => Buffer.from(new Float32Array(a).buffer);

function checkNativeStack() {
  console.log("Native stack");
  const db = new Database(":memory:");
  const sqliteVersion = db.prepare("select sqlite_version() as v").get() as { v: string };
  console.log(`  sqlite        ${sqliteVersion.v}`);

  sqliteVec.load(db);
  const vecVersion = db.prepare("select vec_version() as v").get() as { v: string };
  console.log(`  sqlite-vec    ${vecVersion.v}`);

  db.exec(
    "CREATE VIRTUAL TABLE t USING vec0(id INTEGER PRIMARY KEY, embedding FLOAT[4] distance_metric=cosine)"
  );
  const ins = db.prepare("INSERT INTO t(id, embedding) VALUES (?, ?)");
  ins.run(vecKey(1), f32([1, 0, 0, 0]));
  ins.run(vecKey(2), f32([0, 1, 0, 0]));
  ins.run(vecKey(3), f32([0.9, 0.1, 0, 0]));
  const knn = db
    .prepare("SELECT id, distance FROM t WHERE embedding MATCH ? AND k = 3")
    .all(f32([1, 0, 0, 0])) as { id: number; distance: number }[];
  const order = knn.map((r) => r.id).join(",");
  console.log(`  vec0 knn      ${order === "1,3,2" ? "ok" : `WRONG ORDER (${order})`}`);

  db.exec("CREATE VIRTUAL TABLE ft USING fts5(body, tokenize='porter unicode61')");
  const fi = db.prepare("INSERT INTO ft(body) VALUES (?)");
  fi.run("the right to a fair hearing before an impartial tribunal");
  fi.run("compulsory acquisition of land requires prompt compensation");
  const hits = db
    .prepare("SELECT rowid, bm25(ft) AS s FROM ft WHERE ft MATCH ? ORDER BY s")
    .all("fair hearing") as { rowid: number }[];
  console.log(`  fts5 bm25     ${hits.length === 1 && hits[0].rowid === 1 ? "ok" : "UNEXPECTED"}`);
  db.close();
}

async function checkBuiltDb() {
  console.log(`\nKnowledge base  ${DB_PATH}`);
  try {
    const stat = await fs.stat(DB_PATH);
    console.log(`  size          ${(stat.size / 1024 / 1024).toFixed(1)}MB`);
  } catch {
    console.log("  NOT BUILT — run: npx tsx scripts/migrate-corpus-to-sqlite.ts");
    return;
  }

  const db = openDb();
  const meta = Object.fromEntries(
    (db.prepare("SELECT key, value FROM kb_meta").all() as { key: string; value: string }[]).map(
      (r) => [r.key, r.value]
    )
  );
  console.log(`  schema        v${meta.schema_version ?? "?"}`);
  console.log(`  model         ${meta.embedding_model ?? "?"} (${meta.embedding_dim ?? "?"}d)`);
  if (meta.embedding_dim && Number(meta.embedding_dim) !== EMBEDDING_DIM) {
    console.log(`  WARNING: code expects ${EMBEDDING_DIM}d — the KB must be rebuilt`);
  }

  const counts = db
    .prepare("SELECT doc_type, COUNT(*) n FROM documents GROUP BY doc_type ORDER BY n DESC")
    .all() as { doc_type: string; n: number }[];
  console.log("  documents     " + counts.map((c) => `${c.doc_type} ${c.n}`).join(", "));

  const chunkCounts = db
    .prepare("SELECT source, COUNT(*) n FROM chunks GROUP BY source ORDER BY n DESC")
    .all() as { source: string; n: number }[];
  console.log("  chunks        " + chunkCounts.map((c) => `${c.source} ${c.n}`).join(", "));

  const vec = db.prepare("SELECT COUNT(*) n FROM vec_chunks").get() as { n: number };
  const chunks = db.prepare("SELECT COUNT(*) n FROM chunks").get() as { n: number };
  console.log(
    `  vectors       ${vec.n}${vec.n === chunks.n ? " (matches chunks)" : ` MISMATCH — ${chunks.n} chunks`}`
  );
  if (vec.n !== chunks.n) {
    console.log(
      `  → ${vec.n - chunks.n} orphaned vectors. They consume the retrieval ` +
        `over-fetch window without ever being returned. Run with --repair.`
    );
    if (process.argv.includes("--repair")) {
      db.close();
      const rw = openDb({ write: true });
      const removed = rw
        .prepare(
          "DELETE FROM vec_chunks WHERE chunk_rowid NOT IN (SELECT rowid_pk FROM chunks)"
        )
        .run().changes;
      rw.close();
      console.log(`  → repaired: removed ${removed} orphaned vectors`);
      return;
    }
  }

  // Structural backfill coverage — how much of the corpus is actually
  // addressable by citation rather than only by cosine similarity.
  const structured = db
    .prepare(
      `SELECT
         SUM(section_num IS NOT NULL) sections,
         SUM(article_num IS NOT NULL) articles,
         SUM(part_kind IS NULL) untyped
       FROM chunks`
    )
    .get() as { sections: number; articles: number; untyped: number };
  console.log(
    `  addressable   ${structured.sections} sections, ${structured.articles} articles` +
      (structured.untyped ? `, ${structured.untyped} untyped` : "")
  );

  const orphans = db
    .prepare("SELECT COUNT(*) n FROM chunks c LEFT JOIN documents d ON d.id = c.document_id WHERE d.id IS NULL")
    .get() as { n: number };
  if (orphans.n) console.log(`  WARNING: ${orphans.n} chunks with no document`);

  db.close();
}

async function main() {
  checkNativeStack();
  await checkBuiltDb();
}

main().catch((err) => {
  console.error("\nkb-doctor failed:", err instanceof Error ? err.message : err);
  process.exit(1);
});
