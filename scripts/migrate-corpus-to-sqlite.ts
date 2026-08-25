// Build data/kb.sqlite from the file corpus.
//
// NEVER calls embed(). The ~18k existing vectors are copied across as raw
// float32 blobs: the chunk text has not changed, so re-embedding would cost
// many minutes to reproduce bytes we already have. loadFile() in
// lib/rag/store.ts already normalises both on-disk layouts (legacy inline
// embeddings, and the split .json/.f32 sidecars) into one packed array, so
// this reads through that rather than re-implementing the formats.
//
// Idempotent: keyed on the stable chunk id, wrapped in one transaction, and a
// corpus fingerprint makes a re-run a no-op when nothing on disk has changed.
//
// Run: npx tsx scripts/migrate-corpus-to-sqlite.ts [--force]

import { promises as fs } from "fs";
import path from "path";
import { createHash } from "crypto";
import { loadCorpusWithVectors, type LegalChunk } from "../lib/rag/store";
import { EMBEDDING_DIM } from "../lib/rag/embeddings";
import { openDb, toBlob, vecKey, DB_PATH, SCHEMA_VERSION } from "../lib/kb/db";
import {
  parseStatuteId,
  parseConstitutionRef,
  parseCaseRef,
  parseChapter,
  workUriToSlug,
  slugToWorkUri,
} from "../lib/kb/parse-ids";
import type { ManifestEntry } from "./discover-acts";

const MANIFEST = path.join(process.cwd(), "data", "acts-manifest.json");
const CORPUS_DIR = path.join(process.cwd(), "data", "corpus");
const CONSTITUTION_DOC_ID = "cons-ug-1995";
const EMBEDDING_MODEL = "Xenova/all-MiniLM-L6-v2";

type DocRow = {
  id: string;
  doc_type: string;
  work_uri: string | null;
  title: string;
  citation: string | null;
  chapter: string | null;
  year: number | null;
  num: number | null;
  court: string | null;
  case_name: string | null;
  case_year: number | null;
  reporter: string | null;
  sectors: string;
  url: string | null;
};

/** Hash of every corpus file's size and mtime, so re-runs can no-op. */
async function corpusFingerprint(): Promise<string> {
  const h = createHash("sha256");
  const walk = async (dir: string): Promise<string[]> => {
    const out: string[] = [];
    for (const e of await fs.readdir(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) out.push(...(await walk(p)));
      else out.push(p);
    }
    return out;
  };
  for (const f of (await walk(CORPUS_DIR)).sort()) {
    const s = await fs.stat(f);
    h.update(`${f}:${s.size}:${Math.round(s.mtimeMs)}\n`);
  }
  return h.digest("hex");
}

async function loadManifest(): Promise<Map<string, ManifestEntry>> {
  try {
    const entries: ManifestEntry[] = JSON.parse(await fs.readFile(MANIFEST, "utf8"));
    return new Map(entries.map((e) => [e.frbrUri, e]));
  } catch {
    console.warn("No data/acts-manifest.json — statute titles will come from refs only.");
    return new Map();
  }
}

/** "S. 50, Penal Code Act, Cap 128" → "Penal Code Act, Cap 128" */
function citationFromRef(ref: string): string {
  return ref.replace(/^(?:S\.|Para\.)\s*[^,]+,\s*/, "").replace(/^Schedule\s+\d+,\s*/, "");
}

async function main() {
  const force = process.argv.includes("--force");
  console.log("Loading the file corpus…");
  const { chunks, vectors } = await loadCorpusWithVectors();
  if (chunks.length === 0) {
    console.error("Corpus is empty — run the ingest scripts first.");
    process.exit(1);
  }
  if (vectors.length !== chunks.length * EMBEDDING_DIM) {
    console.error(
      `Vector/chunk mismatch: ${vectors.length} floats for ${chunks.length} chunks.`
    );
    process.exit(1);
  }
  console.log(`  ${chunks.length} chunks, ${(vectors.byteLength / 1e6).toFixed(1)}MB of vectors`);

  const fingerprint = await corpusFingerprint();
  if (!force) {
    try {
      const existing = openDb();
      const row = existing
        .prepare("SELECT value FROM kb_meta WHERE key = 'corpus_fingerprint'")
        .get() as { value: string } | undefined;
      existing.close();
      if (row?.value === fingerprint) {
        console.log("Corpus unchanged since the last migration — nothing to do. (--force to rebuild)");
        return;
      }
    } catch {
      // No database yet, or an older schema. Build it.
    }
  }

  await fs.rm(DB_PATH, { force: true });
  await fs.rm(`${DB_PATH}-wal`, { force: true });
  await fs.rm(`${DB_PATH}-shm`, { force: true });

  const manifest = await loadManifest();

  // Round-trip every manifest URI through the slug encoding. If this ever
  // breaks, statute chunks silently fail to join their document.
  const badRoundTrip = [...manifest.keys()].filter(
    (uri) => slugToWorkUri(workUriToSlug(uri)) !== uri
  );
  if (badRoundTrip.length) {
    console.error(`FRBR slug round-trip failed for ${badRoundTrip.length} URIs, e.g.:`);
    for (const u of badRoundTrip.slice(0, 5)) console.error(`  ${u} → ${slugToWorkUri(workUriToSlug(u))}`);
    process.exit(1);
  }
  console.log(`  manifest round-trip ok (${manifest.size} works)`);

  const db = openDb({ create: true, dim: EMBEDDING_DIM });

  // --- disambiguate colliding ids ------------------------------------------
  // The ingest id scheme (`{slug}[-sch{n}]-s{num}`) is lossy: a handful of
  // Acts have two distinct provisions that reduce to the same id, usually
  // where the section-run splitter mis-detected a numbering restart. The file
  // store never noticed because it held an array and never keyed on id; here
  // `chunks.id` is UNIQUE. All ten carry DIFFERENT text, so they are real
  // provisions — suffix them rather than dropping statutory text on the floor.
  const idCounts = new Map<string, number>();
  const chunkIds: string[] = [];
  let collisions = 0;
  for (const c of chunks) {
    const seen = idCounts.get(c.id) ?? 0;
    idCounts.set(c.id, seen + 1);
    if (seen === 0) {
      chunkIds.push(c.id);
    } else {
      collisions++;
      chunkIds.push(`${c.id}~${seen + 1}`);
    }
  }
  if (collisions) {
    console.log(`  ${collisions} colliding ids disambiguated with a ~n suffix`);
  }

  // --- group chunks into documents -----------------------------------------
  const docs = new Map<string, DocRow>();
  const chunkDoc: string[] = [];
  const ordinals = new Map<string, number>();
  const warnings: string[] = [];

  for (const c of chunks) {
    let docId: string;
    if (c.source === "constitution") {
      docId = CONSTITUTION_DOC_ID;
      if (!docs.has(docId)) {
        docs.set(docId, {
          id: docId,
          doc_type: "constitution",
          work_uri: "/akn/ug/act/constitution/1995",
          title: "Constitution of the Republic of Uganda",
          citation: "Constitution of the Republic of Uganda, 1995",
          chapter: null,
          year: 1995,
          num: null,
          court: null,
          case_name: null,
          case_year: null,
          reporter: null,
          sectors: JSON.stringify(["constitutional"]),
          url: c.url ?? null,
        });
      }
    } else if (c.source === "case") {
      docId = c.id; // one chunk per case today; uploads will add more
      const parsed = parseCaseRef(c.ref);
      docs.set(docId, {
        id: docId,
        doc_type: "case",
        work_uri: null,
        title: parsed.caseName || c.title,
        citation: c.ref,
        chapter: null,
        year: parsed.year,
        num: null,
        court: parsed.court,
        case_name: parsed.caseName || c.title,
        case_year: parsed.year,
        reporter: parsed.citation || null,
        sectors: JSON.stringify(c.sectors ?? []),
        url: c.url ?? null,
      });
    } else {
      const parsed = parseStatuteId(c.id);
      if (!parsed) {
        warnings.push(`unparseable statute id: ${c.id}`);
        docId = "unknown-statute";
        if (!docs.has(docId)) {
          docs.set(docId, {
            id: docId,
            doc_type: "statute",
            work_uri: null,
            title: "Unattributed statutory material",
            citation: null,
            chapter: null,
            year: null,
            num: null,
            court: null,
            case_name: null,
            case_year: null,
            reporter: null,
            sectors: "[]",
            url: null,
          });
        }
      } else {
        docId = parsed.slug;
        if (!docs.has(docId)) {
          const entry = manifest.get(parsed.workUri);
          const citation = entry?.citation ?? citationFromRef(c.ref);
          docs.set(docId, {
            id: docId,
            doc_type: "statute",
            work_uri: parsed.workUri,
            title: entry?.title ?? citation.replace(/,\s*Cap.*$/i, "").trim(),
            citation,
            chapter: parseChapter(citation),
            year: entry?.year ?? null,
            num: entry?.num ?? null,
            court: null,
            case_name: null,
            case_year: null,
            reporter: null,
            sectors: JSON.stringify(entry?.sectors ?? c.sectors ?? []),
            url: c.url ?? entry?.pdfUrl ?? null,
          });
        }
      }
    }
    chunkDoc.push(docId);
    ordinals.set(docId, (ordinals.get(docId) ?? 0) + 1);
  }

  console.log(`  ${docs.size} documents`);

  // --- write ----------------------------------------------------------------
  const insDoc = db.prepare(`
    INSERT INTO documents (id, doc_type, work_uri, title, citation, chapter, year, num,
                           court, case_name, case_year, reporter, sectors, url, source_kind, verified)
    VALUES (@id, @doc_type, @work_uri, @title, @citation, @chapter, @year, @num,
            @court, @case_name, @case_year, @reporter, @sectors, @url, 'corpus', 1)
    ON CONFLICT(id) DO UPDATE SET
      title = excluded.title, citation = excluded.citation, chapter = excluded.chapter,
      sectors = excluded.sectors, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
  `);

  const insChunk = db.prepare(`
    INSERT INTO chunks (id, document_id, ordinal, source, ref, title, text,
                        part_kind, section_num, article_num, schedule_num, subdivision,
                        split_index, sectors, url, verified)
    VALUES (@id, @document_id, @ordinal, @source, @ref, @title, @text,
            @part_kind, @section_num, @article_num, @schedule_num, @subdivision,
            @split_index, @sectors, @url, 1)
    ON CONFLICT(id) DO UPDATE SET text = excluded.text, ref = excluded.ref
    RETURNING rowid_pk
  `);

  const insVec = db.prepare(
    "INSERT INTO vec_chunks(chunk_rowid, embedding) VALUES (?, ?)"
  );

  const perDoc = new Map<string, number>();

  const run = db.transaction(() => {
    for (const d of docs.values()) insDoc.run(d);

    for (let i = 0; i < chunks.length; i++) {
      const c: LegalChunk = chunks[i];
      const documentId = chunkDoc[i];
      const ordinal = perDoc.get(documentId) ?? 0;
      perDoc.set(documentId, ordinal + 1);

      let partKind: string | null = null;
      let sectionNum: string | null = null;
      let articleNum: string | null = null;
      let scheduleNum: number | null = null;
      let subdivision: string | null = null;
      let splitIndex = 0;

      if (c.source === "constitution") {
        const p = parseConstitutionRef(c.ref);
        partKind = p.partKind;
        articleNum = p.articleNum;
        subdivision = p.subdivision;
      } else if (c.source === "statute") {
        const p = parseStatuteId(c.id);
        if (p) {
          partKind = p.scheduleNum ? "paragraph" : "section";
          sectionNum = p.sectionNum;
          scheduleNum = p.scheduleNum;
          splitIndex = p.splitIndex;
        }
      } else {
        partKind = "headnote";
      }

      const row = insChunk.get({
        id: chunkIds[i],
        document_id: documentId,
        ordinal,
        source: c.source,
        ref: c.ref,
        title: c.title,
        text: c.text,
        part_kind: partKind,
        section_num: sectionNum,
        article_num: articleNum,
        schedule_num: scheduleNum,
        subdivision,
        split_index: splitIndex,
        // The Constitution was ingested with sectors: [], which reads as "all
        // sectors" but actually means "never nudged" — so retrieve()'s sector
        // bonus lifted statutes TAGGED constitutional above the Constitution
        // itself. Fixed at the source too; this covers corpora built before.
        sectors: JSON.stringify(
          c.source === "constitution" && (c.sectors ?? []).length === 0
            ? ["constitutional"]
            : c.sectors ?? []
        ),
        url: c.url ?? null,
      }) as { rowid_pk: number } | undefined;

      if (!row) continue;
      insVec.run(
        vecKey(row.rowid_pk),
        toBlob(vectors.subarray(i * EMBEDDING_DIM, (i + 1) * EMBEDDING_DIM))
      );
    }

    const meta = db.prepare("INSERT OR REPLACE INTO kb_meta(key, value) VALUES (?, ?)");
    meta.run("schema_version", String(SCHEMA_VERSION));
    meta.run("embedding_model", EMBEDDING_MODEL);
    meta.run("embedding_dim", String(EMBEDDING_DIM));
    meta.run("corpus_fingerprint", fingerprint);
    meta.run("migrated_at", new Date().toISOString());
  });

  const started = Date.now();
  run();
  db.exec("ANALYZE");
  const elapsed = Date.now() - started;

  const nDocs = (db.prepare("SELECT COUNT(*) n FROM documents").get() as { n: number }).n;
  const nChunks = (db.prepare("SELECT COUNT(*) n FROM chunks").get() as { n: number }).n;
  const nVecs = (db.prepare("SELECT COUNT(*) n FROM vec_chunks").get() as { n: number }).n;
  db.close();

  const size = (await fs.stat(DB_PATH)).size;
  console.log(
    `\nWrote ${nDocs} documents, ${nChunks} chunks, ${nVecs} vectors ` +
      `in ${(elapsed / 1000).toFixed(1)}s → ${DB_PATH} (${(size / 1e6).toFixed(1)}MB)`
  );
  if (warnings.length) {
    console.warn(`\n${warnings.length} warnings, first 5:`);
    for (const w of warnings.slice(0, 5)) console.warn(`  ${w}`);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
