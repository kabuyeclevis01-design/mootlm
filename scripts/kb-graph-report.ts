// What the citation graph actually knows.
//
// Run: npx tsx scripts/kb-graph-report.ts

import { openDb } from "../lib/kb/db";

const db = openDb();

const row = <T>(sql: string, ...p: unknown[]) => db.prepare(sql).get(...p) as T;
const rows = <T>(sql: string, ...p: unknown[]) => db.prepare(sql).all(...p) as T[];

console.log("Edges by type and source");
for (const r of rows<{ src: string; edge_type: string; n: number; pinned: number }>(
  `SELECT d.doc_type src, c.edge_type, COUNT(*) n,
          SUM(c.dst_chunk_id IS NOT NULL) pinned
   FROM citations c JOIN documents d ON d.id = c.src_document_id
   GROUP BY d.doc_type, c.edge_type ORDER BY n DESC`
)) {
  console.log(`  ${r.src.padEnd(14)} ${r.edge_type.padEnd(12)} ${String(r.n).padStart(6)}  (${r.pinned} pinned)`);
}

console.log("\nMost-cited provisions");
for (const r of rows<{ ref: string; n: number }>(
  `SELECT ch.ref, COUNT(*) n
   FROM citations c JOIN chunks ch ON ch.id = c.dst_chunk_id
   GROUP BY c.dst_chunk_id ORDER BY n DESC LIMIT 10`
)) {
  console.log(`  ${String(r.n).padStart(5)}  ${r.ref.slice(0, 70)}`);
}

console.log("\nWhat the landmark cases cite (the case → provision direction)");
for (const r of rows<{ case_name: string; raw_text: string; ref: string | null; conf: number }>(
  `SELECT d.case_name, c.raw_text, ch.ref, c.confidence conf
   FROM citations c
   JOIN documents d ON d.id = c.src_document_id
   LEFT JOIN chunks ch ON ch.id = c.dst_chunk_id
   WHERE d.doc_type = 'case'
   ORDER BY d.case_name, c.confidence DESC`
)) {
  console.log(
    `  ${(r.case_name ?? "?").slice(0, 34).padEnd(36)} ${r.raw_text.slice(0, 22).padEnd(24)} → ${
      r.ref ? r.ref.slice(0, 46) : "(unresolved)"
    }  ${r.conf.toFixed(2)}`
  );
}

const constitutional = row<{ n: number }>(
  `SELECT COUNT(*) n FROM citations WHERE dst_document_id = 'cons-ug-1995'`
);
console.log(`\nEdges pointing at the Constitution: ${constitutional.n}`);

const reach = row<{ withEdges: number; total: number }>(
  `SELECT (SELECT COUNT(DISTINCT src_chunk_id) FROM citations) withEdges,
          (SELECT COUNT(*) FROM chunks) total`
);
console.log(
  `Chunks with at least one outgoing citation: ${reach.withEdges}/${reach.total} ` +
    `(${((reach.withEdges / reach.total) * 100).toFixed(1)}%)`
);

db.close();
