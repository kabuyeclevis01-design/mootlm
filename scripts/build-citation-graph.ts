// Extract citations from every chunk and resolve them into edges.
//
// Pure regex and SQL — no LLM, no network. Runs after the corpus migration and
// is safe to re-run: edges are keyed on (source chunk, raw text, target).
//
// The output is what lets retrieval answer "what interprets Article 29" rather
// than only "what reads like this query", and the unresolved tail is a to-do
// list rather than waste — it names the authorities the corpus is missing.
//
// Run: npx tsx scripts/build-citation-graph.ts [--limit N] [--verbose]

import { openDb } from "../lib/kb/db";
import { extractCitations } from "../lib/kb/citations";
import { ResolverIndex, resolveCitation } from "../lib/kb/resolve";

type ChunkRow = {
  id: string;
  document_id: string;
  source: string;
  title: string;
  text: string;
  doc_title: string | null;
};

const BATCH = 500;

function main() {
  const args = process.argv.slice(2);
  const limitArg = args.indexOf("--limit");
  const limit = limitArg >= 0 ? parseInt(args[limitArg + 1], 10) : Infinity;
  const verbose = args.includes("--verbose");

  const db = openDb({ write: true });

  const total = (db.prepare("SELECT COUNT(*) n FROM chunks").get() as { n: number }).n;
  if (total === 0) {
    console.error("No chunks — run: npm run kb:migrate");
    process.exit(1);
  }

  console.log(`Building the citation graph over ${Math.min(total, limit)} chunks…`);
  db.exec("DELETE FROM citations");

  const index = new ResolverIndex(db);

  const insert = db.prepare(`
    INSERT INTO citations
      (src_chunk_id, src_document_id, raw_text, cite_kind, parsed,
       dst_document_id, dst_chunk_id, edge_type, confidence, resolver)
    VALUES
      (@src_chunk_id, @src_document_id, @raw_text, @cite_kind, @parsed,
       @dst_document_id, @dst_chunk_id, @edge_type, @confidence, @resolver)
    ON CONFLICT DO NOTHING
  `);

  const select = db.prepare(`
    SELECT c.id, c.document_id, c.source, c.title, c.text, d.title AS doc_title
    FROM chunks c JOIN documents d ON d.id = c.document_id
    ORDER BY c.rowid_pk LIMIT ? OFFSET ?
  `);

  let scanned = 0;
  let extracted = 0;
  let resolved = 0;
  let selfEdges = 0;
  const byKind: Record<string, number> = {};
  const unresolved = new Map<string, number>();
  const started = Date.now();

  const processBatch = db.transaction((rows: ChunkRow[]) => {
    for (const row of rows) {
      const cites = extractCitations(row.text, row.doc_title ?? undefined);
      scanned++;
      for (const c of cites) {
        extracted++;
        byKind[c.kind] = (byKind[c.kind] ?? 0) + 1;

        const res = resolveCitation(db, index, c, { fromDocumentId: row.document_id });

        // A chunk citing itself is noise ("this section"), not an edge.
        if (res.chunkId === row.id) {
          selfEdges++;
          continue;
        }

        if (res.chunkId || res.documentId) resolved++;
        else {
          const key = c.raw.trim().slice(0, 60);
          unresolved.set(key, (unresolved.get(key) ?? 0) + 1);
        }

        // A case discussing a provision is interpreting it, not merely
        // pointing at it — that distinction is what makes the edge useful
        // when a student needs the authority ON an article.
        let edgeType = "cites";
        if (row.source === "case" && (c.kind === "article" || c.kind === "section")) {
          edgeType = "interprets";
        } else if (/^interpretation$/i.test(row.title)) {
          edgeType = "defines";
        }

        insert.run({
          src_chunk_id: row.id,
          src_document_id: row.document_id,
          raw_text: c.raw.slice(0, 200),
          cite_kind: c.kind,
          parsed: JSON.stringify(c),
          dst_document_id: res.documentId ?? null,
          dst_chunk_id: res.chunkId ?? null,
          edge_type: edgeType,
          confidence: res.confidence,
          resolver: res.resolver,
        });
      }
    }
  });

  for (let offset = 0; offset < Math.min(total, limit); offset += BATCH) {
    const rows = select.all(Math.min(BATCH, limit - offset), offset) as ChunkRow[];
    if (rows.length === 0) break;
    processBatch(rows);
    if (verbose || offset % 5000 === 0) {
      process.stdout.write(`\r  ${scanned}/${Math.min(total, limit)} chunks, ${extracted} citations`);
    }
  }

  db.exec("ANALYZE");
  const edges = (db.prepare("SELECT COUNT(*) n FROM citations").get() as { n: number }).n;
  const linked = (
    db.prepare("SELECT COUNT(*) n FROM citations WHERE dst_chunk_id IS NOT NULL").get() as {
      n: number;
    }
  ).n;

  console.log(
    `\n\n${scanned} chunks scanned in ${((Date.now() - started) / 1000).toFixed(1)}s\n` +
      `  ${extracted} citations extracted  (${Object.entries(byKind)
        .sort((a, b) => b[1] - a[1])
        .map(([k, n]) => `${k} ${n}`)
        .join(", ")})\n` +
      `  ${edges} edges stored, ${linked} pinned to an exact provision\n` +
      `  ${resolved} resolved to a document (${((resolved / extracted) * 100).toFixed(1)}%), ` +
      `${selfEdges} self-references dropped`
  );

  if (unresolved.size) {
    console.log(`\nTop unresolved references — these name what the corpus is missing:`);
    for (const [raw, n] of [...unresolved.entries()].sort((a, b) => b[1] - a[1]).slice(0, 15)) {
      console.log(`  ${String(n).padStart(5)}  ${raw}`);
    }
  }

  db.close();
}

main();
