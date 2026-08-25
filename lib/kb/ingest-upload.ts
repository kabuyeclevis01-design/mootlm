// Turn an uploaded file into retrievable, citable knowledge.
//
// Same destination as the corpus migration — documents, chunks, vectors,
// citation edges — but scoped to the session that uploaded it, so one
// student's bundle never leaks into another's. This is the compliant route to
// case law: a student who lawfully downloaded a judgment can put it in front
// of the bench without MootLM ever crawling for it.

import { promises as fs } from "fs";
import path from "path";
import { createHash } from "crypto";
import { openDb, toBlob, vecKey } from "./db";
import { extractLines, parseFrontMatter, parseSections, splitLong, splitParagraphs } from "./parse/pdf";
import { detectDocType, parseJudgment, type DocKind } from "./parse/judgment";
import { extractCitations } from "./citations";
import { ResolverIndex, resolveCitation } from "./resolve";
import { embed, EMBEDDING_DIM } from "../rag/embeddings";

export const UPLOAD_DIR = path.join(process.cwd(), "data", "uploads");
export const MAX_UPLOAD_BYTES = 20 * 1024 * 1024;

export type UploadStatus = "pending" | "parsing" | "embedding" | "ready" | "failed";

export type UploadRecord = {
  id: string;
  filename: string;
  status: UploadStatus;
  detectedType: DocKind | null;
  documentId: string | null;
  chunkCount: number;
  pages: number | null;
  error: string | null;
  title?: string;
};

export const sha256 = (buf: Buffer) => createHash("sha256").update(buf).digest("hex");

/**
 * Upload id derived from the content hash AND the owning session.
 *
 * Hash alone would collide across students: the same judgment uploaded by two
 * people would resolve to one row, and the second uploader's scope would never
 * apply — leaving them unable to retrieve their own bundle.
 */
export const uploadId = (hash: string, scope: string | null) =>
  `upl-${hash.slice(0, 12)}-${createHash("sha256").update(scope ?? "").digest("hex").slice(0, 6)}`;

/** Text out of the file. PDFs go through pdf.js; text files are read directly. */
async function readText(
  buf: Buffer,
  mime: string
): Promise<{ lines: string[]; firstPage: string[]; pages: number }> {
  if (mime === "application/pdf") {
    const { lines, firstPage, pageCount } = await extractLines(buf);
    return { lines, firstPage, pages: pageCount };
  }
  const lines = buf
    .toString("utf8")
    .split(/\r?\n/)
    .map((l) => l.replace(/\s+/g, " ").trim())
    .filter(Boolean);
  return { lines, firstPage: lines.slice(0, 60), pages: 1 };
}

type PreparedChunk = {
  ref: string;
  title: string;
  text: string;
  partKind: string | null;
  sectionNum: string | null;
  scheduleNum: number | null;
};

/** Look up an existing upload by content hash. */
export function findUploadByHash(hash: string, scope: string | null): UploadRecord | null {
  const db = openDb();
  try {
    const row = db
      .prepare(
        `SELECT u.id, u.filename, u.status, u.detected_type, u.document_id,
                u.chunk_count, u.pages, u.error, d.title
         FROM uploads u LEFT JOIN documents d ON d.id = u.document_id
         WHERE u.sha256 = ? AND IFNULL(u.owner_scope, '') = IFNULL(?, '')`
      )
      .get(hash, scope) as Record<string, unknown> | undefined;
    if (!row) return null;
    return {
      id: row.id as string,
      filename: row.filename as string,
      status: row.status as UploadStatus,
      detectedType: (row.detected_type as DocKind) ?? null,
      documentId: (row.document_id as string) ?? null,
      chunkCount: (row.chunk_count as number) ?? 0,
      pages: (row.pages as number) ?? null,
      error: (row.error as string) ?? null,
      title: (row.title as string) ?? undefined,
    };
  } finally {
    db.close();
  }
}

export function getUpload(id: string): UploadRecord | null {
  const db = openDb();
  try {
    const row = db
      .prepare(
        `SELECT u.id, u.filename, u.status, u.detected_type, u.document_id,
                u.chunk_count, u.pages, u.error, d.title
         FROM uploads u LEFT JOIN documents d ON d.id = u.document_id
         WHERE u.id = ?`
      )
      .get(id) as Record<string, unknown> | undefined;
    if (!row) return null;
    return {
      id: row.id as string,
      filename: row.filename as string,
      status: row.status as UploadStatus,
      detectedType: (row.detected_type as DocKind) ?? null,
      documentId: (row.document_id as string) ?? null,
      chunkCount: (row.chunk_count as number) ?? 0,
      pages: (row.pages as number) ?? null,
      error: (row.error as string) ?? null,
      title: (row.title as string) ?? undefined,
    };
  } finally {
    db.close();
  }
}

/** List a session's own uploads. */
export function listUploads(scope: string): UploadRecord[] {
  const db = openDb();
  try {
    const rows = db
      .prepare(
        `SELECT u.id, u.filename, u.status, u.detected_type, u.document_id,
                u.chunk_count, u.pages, u.error, d.title
         FROM uploads u LEFT JOIN documents d ON d.id = u.document_id
         WHERE u.owner_scope = ? ORDER BY u.created_at DESC`
      )
      .all(scope) as Record<string, unknown>[];
    return rows.map((row) => ({
      id: row.id as string,
      filename: row.filename as string,
      status: row.status as UploadStatus,
      detectedType: (row.detected_type as DocKind) ?? null,
      documentId: (row.document_id as string) ?? null,
      chunkCount: (row.chunk_count as number) ?? 0,
      pages: (row.pages as number) ?? null,
      error: (row.error as string) ?? null,
      title: (row.title as string) ?? undefined,
    }));
  } finally {
    db.close();
  }
}

/** Register the upload before parsing, so the client can poll immediately. */
export async function recordUpload(opts: {
  buf: Buffer;
  filename: string;
  mime: string;
  scope: string | null;
}): Promise<string> {
  const hash = sha256(opts.buf);
  const id = uploadId(hash, opts.scope);
  const ext = opts.mime === "application/pdf" ? "pdf" : "txt";
  const storagePath = path.join(UPLOAD_DIR, `${hash}.${ext}`);

  await fs.mkdir(UPLOAD_DIR, { recursive: true });
  await fs.writeFile(storagePath, opts.buf);

  const db = openDb({ write: true });
  try {
    db.prepare(
      `INSERT INTO uploads (id, filename, mime, byte_size, sha256, storage_path, owner_scope, status)
       VALUES (?, ?, ?, ?, ?, ?, ?, 'pending')
       ON CONFLICT(sha256, IFNULL(owner_scope, '')) DO NOTHING`
    ).run(id, opts.filename, opts.mime, opts.buf.byteLength, hash, storagePath, opts.scope);
  } finally {
    db.close();
  }
  return id;
}

function setStatus(id: string, status: UploadStatus, error?: string) {
  const db = openDb({ write: true });
  try {
    db.prepare("UPDATE uploads SET status = ?, error = ? WHERE id = ?").run(
      status,
      error ?? null,
      id
    );
  } finally {
    db.close();
  }
}

/**
 * Parse, chunk, embed and index an already-recorded upload.
 *
 * Long-running by nature (a 40-page judgment is tens of seconds), so the route
 * fires this without awaiting and the client polls the status column.
 */
export async function ingestUpload(opts: {
  id: string;
  buf: Buffer;
  mime: string;
  filename: string;
  scope: string | null;
  sectorId?: string;
  kindHint?: DocKind;
}): Promise<{ documentId: string; chunks: number; detected: DocKind }> {
  const { id, buf, mime, filename, scope, sectorId } = opts;
  setStatus(id, "parsing");

  const { lines, firstPage, pages } = await readText(buf, mime);
  if (lines.length === 0) throw new Error("No text could be extracted (is this a scan?)");

  // Gather the statute evidence once — the detector and the statute branch
  // both need it, and parsing twice on a large Act is wasteful.
  const front = parseFrontMatter(firstPage);
  const parsedSections = parseSections(lines);
  const detection = detectDocType(lines, firstPage, {
    chapter: front.chapter,
    sections: parsedSections.sections.length,
    tocMax: parsedSections.tocMax,
    bodyMax: parsedSections.bodyMax,
  });
  const kind: DocKind = opts.kindHint ?? detection.kind;

  const prepared: PreparedChunk[] = [];
  let title = filename.replace(/\.[^.]+$/, "");
  let citation: string | null = null;
  let caseName: string | null = null;
  let court: string | null = null;
  let year: number | null = null;
  let reporter: string | null = null;

  if (kind === "statute" && parsedSections.sections.length >= 2) {
    title = front.title ?? title;
    citation = front.chapter ? `${title}, Cap ${front.chapter}` : title;
    for (const s of parsedSections.sections) {
      const full = `${s.title}: ${s.body.join(" ")}`;
      const ref = s.schedule
        ? `Para. ${s.num}, Schedule ${s.schedule}, ${citation}`
        : `S. ${s.num}, ${citation}`;
      for (const text of splitLong(full)) {
        prepared.push({
          ref,
          title: s.title,
          text,
          partKind: s.schedule ? "paragraph" : "section",
          sectionNum: s.num,
          scheduleNum: s.schedule || null,
        });
      }
    }
  } else if (kind === "judgment") {
    const { meta, parts } = parseJudgment(lines);
    caseName = meta.caseName ?? null;
    court = meta.court ?? null;
    year = meta.year ?? null;
    reporter = meta.reporter ?? meta.docket ?? null;
    title = caseName ?? title;
    citation = [caseName, reporter].filter(Boolean).join(", ") || title;
    for (const p of parts) {
      prepared.push({
        ref: p.num ? `Para. ${p.num}, ${citation}` : citation,
        title: caseName ?? title,
        text: p.text,
        partKind: p.kind === "order" ? "para" : p.kind,
        sectionNum: null,
        scheduleNum: null,
      });
    }
  } else {
    // Briefs and anything unrecognised: plain prose blocks. Still searchable,
    // still citable, just without structural addressing.
    for (const text of splitParagraphs(lines)) {
      prepared.push({
        ref: title,
        title,
        text,
        partKind: null,
        sectionNum: null,
        scheduleNum: null,
      });
    }
  }

  if (prepared.length === 0) throw new Error("Nothing usable could be parsed from this file");

  setStatus(id, "embedding");
  const vectors = new Float32Array(prepared.length * EMBEDDING_DIM);
  const BATCH = 32;
  for (let i = 0; i < prepared.length; i += BATCH) {
    const vecs = await embed(prepared.slice(i, i + BATCH).map((c) => c.text));
    vecs.forEach((v, j) => vectors.set(v, (i + j) * EMBEDDING_DIM));
  }

  const documentId = `${id}-doc`;
  const db = openDb({ write: true });
  try {
    const index = new ResolverIndex(db);
    const insDoc = db.prepare(
      `INSERT INTO documents
        (id, doc_type, title, citation, chapter, year, court, case_name, case_year,
         reporter, sectors, source_kind, verified, owner_scope, content_hash, provenance)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'upload', 1, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET title = excluded.title, citation = excluded.citation`
    );
    const insChunk = db.prepare(
      `INSERT INTO chunks
        (id, document_id, ordinal, source, ref, title, text, part_kind, section_num,
         schedule_num, split_index, sectors, verified)
       VALUES (?, ?, ?, 'upload', ?, ?, ?, ?, ?, ?, 0, ?, 1)
       ON CONFLICT(id) DO UPDATE SET text = excluded.text
       RETURNING rowid_pk`
    );
    const insVec = db.prepare("INSERT INTO vec_chunks(chunk_rowid, embedding) VALUES (?, ?)");
    const insCite = db.prepare(
      `INSERT INTO citations
        (src_chunk_id, src_document_id, raw_text, cite_kind, parsed,
         dst_document_id, dst_chunk_id, edge_type, confidence, resolver)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT DO NOTHING`
    );

    const sectors = JSON.stringify(sectorId ? [sectorId] : []);
    let edges = 0;

    db.transaction(() => {
      insDoc.run(
        documentId,
        kind === "statute" ? "statute" : kind === "judgment" ? "case" : "upload",
        title,
        citation,
        front.chapter,
        year,
        court,
        caseName,
        year,
        reporter,
        sectors,
        scope,
        sha256(buf),
        JSON.stringify({ via: "upload", filename, pages, detected: kind, at: new Date().toISOString() })
      );

      for (let i = 0; i < prepared.length; i++) {
        const c = prepared[i];
        const chunkId = `${id}-c${i}`;
        const row = insChunk.get(
          chunkId,
          documentId,
          i,
          c.ref,
          c.title,
          c.text,
          c.partKind,
          c.sectionNum,
          c.scheduleNum,
          sectors
        ) as { rowid_pk: number } | undefined;
        if (!row) continue;
        insVec.run(
          vecKey(row.rowid_pk),
          toBlob(vectors.subarray(i * EMBEDDING_DIM, (i + 1) * EMBEDDING_DIM))
        );

        // Wire the upload into the graph immediately — an uploaded judgment is
        // most useful precisely because of the provisions it interprets.
        for (const cite of extractCitations(c.text, title)) {
          const res = resolveCitation(db, index, cite, { fromDocumentId: documentId });
          if (res.chunkId === chunkId) continue;
          insCite.run(
            chunkId,
            documentId,
            cite.raw.slice(0, 200),
            cite.kind,
            JSON.stringify(cite),
            res.documentId ?? null,
            res.chunkId ?? null,
            kind === "judgment" && (cite.kind === "article" || cite.kind === "section")
              ? "interprets"
              : "cites",
            res.confidence,
            res.resolver
          );
          edges++;
        }
      }

      db.prepare(
        `UPDATE uploads SET status = 'ready', detected_type = ?, document_id = ?,
                            chunk_count = ?, pages = ?, error = NULL
         WHERE id = ?`
      ).run(kind, documentId, prepared.length, pages, id);
    })();

    console.log(
      `upload ${id}: ${kind} "${title}" — ${prepared.length} chunks, ${edges} citations`
    );
  } finally {
    db.close();
  }

  return { documentId, chunks: prepared.length, detected: kind };
}

/** Fire-and-forget wrapper: records failure against the row rather than throwing. */
export function ingestUploadInBackground(opts: Parameters<typeof ingestUpload>[0]) {
  void ingestUpload(opts).catch((err) => {
    const message = err instanceof Error ? err.message : String(err);
    console.warn(`upload ${opts.id} failed:`, message);
    try {
      setStatus(opts.id, "failed", message);
    } catch {
      // The database is unavailable; the row keeps its last status.
    }
  });
}
