-- MootLM knowledge base.
--
-- Designed for a mechanical port to Postgres + pgvector: TEXT ids, ISO-8601
-- TEXT timestamps, JSON-in-TEXT for arrays, no SQLite-only column types in the
-- base tables. Only the two virtual tables at the bottom are SQLite-specific,
-- and each has its Postgres equivalent noted.

PRAGMA journal_mode = WAL;
PRAGMA synchronous  = NORMAL;
PRAGMA foreign_keys = ON;

-- ------------------------------------------------------------------ documents
-- A work: one Act, the Constitution, one judgment, one uploaded file.
CREATE TABLE IF NOT EXISTS documents (
  id            TEXT PRIMARY KEY,             -- 'akn-ug-act-1998-16' | 'cons-ug-1995' | 'case-0' | 'upl-<sha>'
  doc_type      TEXT NOT NULL CHECK (doc_type IN ('constitution','statute','case','upload')),
  work_uri      TEXT,                         -- FRBR: '/akn/ug/act/1998/16'; joins acts-manifest.json
  title         TEXT NOT NULL,                -- 'Land Act'
  citation      TEXT,                         -- 'Land Act, Cap 236'
  chapter       TEXT,                         -- '236'
  year          INTEGER,
  num           INTEGER,
  jurisdiction  TEXT NOT NULL DEFAULT 'UG',
  court         TEXT,                         -- cases: 'SC Uganda'
  case_name     TEXT,                         -- cases: 'Attorney General v Salvatori Abuki'
  case_year     INTEGER,
  reporter      TEXT,                         -- '[1966] EA 514'
  sectors       TEXT NOT NULL DEFAULT '[]',   -- JSON array of lib/sectors.ts ids
  url           TEXT,
  source_kind   TEXT NOT NULL DEFAULT 'corpus'
                CHECK (source_kind IN ('corpus','upload','research')),
  -- 0 = the court's record does not confirm this (LLM-researched authority).
  -- The judge is told so explicitly and must press counsel rather than
  -- treating it as settled law.
  verified      INTEGER NOT NULL DEFAULT 1,
  provenance    TEXT,                         -- JSON: {via, fetchedAt, url, model, confidence}
  owner_scope   TEXT,                         -- NULL = global; else a session id
  content_hash  TEXT,                         -- sha256 of source bytes, for dedup
  created_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE UNIQUE INDEX IF NOT EXISTS documents_work_uri_uq ON documents(work_uri) WHERE work_uri IS NOT NULL;
-- Deduplication is per owner, not global. The same judgment uploaded by two
-- students is two documents: sharing one row would mean the second uploader's
-- scope never took effect and they could not retrieve their own bundle.
CREATE UNIQUE INDEX IF NOT EXISTS documents_hash_uq
  ON documents(content_hash, IFNULL(owner_scope, '')) WHERE content_hash IS NOT NULL;
CREATE INDEX IF NOT EXISTS documents_type_idx           ON documents(doc_type, verified);
CREATE INDEX IF NOT EXISTS documents_scope_idx          ON documents(owner_scope);
CREATE INDEX IF NOT EXISTS documents_casename_idx       ON documents(case_name);
CREATE INDEX IF NOT EXISTS documents_chapter_idx        ON documents(chapter) WHERE chapter IS NOT NULL;

-- --------------------------------------------------------------------- chunks
-- A retrievable passage: one section, one article, one paragraph.
CREATE TABLE IF NOT EXISTS chunks (
  rowid_pk      INTEGER PRIMARY KEY AUTOINCREMENT,  -- joins vec_chunks / chunks_fts
  id            TEXT NOT NULL UNIQUE,               -- EXISTING corpus id, preserved verbatim
  document_id   TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  ordinal       INTEGER NOT NULL,                   -- position within the document
  source        TEXT NOT NULL CHECK (source IN ('constitution','statute','case','upload')),
  ref           TEXT NOT NULL,                      -- EXISTING human citation, preserved verbatim
  title         TEXT NOT NULL,
  text          TEXT NOT NULL,
  -- Structured address, backfilled from the id and ref strings. All nullable:
  -- the Constitution's preamble, objectives and schedules have no article
  -- number, and nothing outside a statute has a section number.
  part_kind     TEXT CHECK (part_kind IN
                  ('section','article','objective','paragraph','preamble','schedule','headnote','para')),
  section_num   TEXT,        -- '50', '12A'
  article_num   TEXT,        -- '29'
  schedule_num  INTEGER,     -- 1..n; NULL when in the body
  subdivision   TEXT,        -- 'I' for Roman-numbered objectives
  split_index   INTEGER NOT NULL DEFAULT 0,  -- the '-1', '-2' suffix from splitLong
  sectors       TEXT NOT NULL DEFAULT '[]',
  url           TEXT,
  verified      INTEGER NOT NULL DEFAULT 1,
  created_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS chunks_doc_idx     ON chunks(document_id, ordinal);
CREATE INDEX IF NOT EXISTS chunks_lookup_idx  ON chunks(document_id, part_kind, section_num);
CREATE INDEX IF NOT EXISTS chunks_article_idx ON chunks(article_num) WHERE article_num IS NOT NULL;

-- ------------------------------------------------------------------ citations
-- Edges between chunks: "this case interprets that article".
CREATE TABLE IF NOT EXISTS citations (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  src_chunk_id    TEXT NOT NULL REFERENCES chunks(id) ON DELETE CASCADE,
  src_document_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  raw_text        TEXT NOT NULL,             -- 's. 50 of the Penal Code Act'
  cite_kind       TEXT NOT NULL CHECK (cite_kind IN
                    ('section','article','chapter','case','schedule','rule','unknown')),
  parsed          TEXT NOT NULL,             -- JSON: {section:'50', workTitle:'Penal Code Act'}
  -- NULL until resolution succeeds. Unresolved rows are kept deliberately:
  -- they are the work queue for citation coverage, not garbage.
  dst_document_id TEXT REFERENCES documents(id) ON DELETE SET NULL,
  dst_chunk_id    TEXT REFERENCES chunks(id) ON DELETE SET NULL,
  edge_type       TEXT NOT NULL DEFAULT 'cites'
                  CHECK (edge_type IN ('cites','interprets','applies','distinguishes','overrules','amends','defines')),
  confidence      REAL NOT NULL DEFAULT 0.0, -- 0..1
  resolver        TEXT NOT NULL DEFAULT 'regex',  -- regex | exact | fuzzy | llm | manual
  provenance      TEXT,
  created_at      TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS citations_src_idx       ON citations(src_chunk_id);
CREATE INDEX IF NOT EXISTS citations_dst_doc_idx   ON citations(dst_document_id);
CREATE INDEX IF NOT EXISTS citations_dst_chunk_idx ON citations(dst_chunk_id);
CREATE UNIQUE INDEX IF NOT EXISTS citations_dedupe_uq
  ON citations(src_chunk_id, raw_text, IFNULL(dst_chunk_id,''), IFNULL(dst_document_id,''));

-- -------------------------------------------------------------------- uploads
CREATE TABLE IF NOT EXISTS uploads (
  id            TEXT PRIMARY KEY,            -- 'upl-<sha256[0:12]>'
  document_id   TEXT REFERENCES documents(id) ON DELETE SET NULL,
  filename      TEXT NOT NULL,
  mime          TEXT NOT NULL,
  byte_size     INTEGER NOT NULL,
  sha256        TEXT NOT NULL,
  storage_path  TEXT NOT NULL,
  owner_scope   TEXT,
  detected_type TEXT CHECK (detected_type IN ('judgment','statute','brief','unknown')),
  status        TEXT NOT NULL DEFAULT 'pending'
                CHECK (status IN ('pending','parsing','embedding','ready','failed')),
  error         TEXT,
  pages         INTEGER,
  chunk_count   INTEGER NOT NULL DEFAULT 0,
  created_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
-- Re-uploading the same file in the SAME session is a no-op; a different
-- session gets its own row. The bytes on disk are still shared — only the
-- index entry is per-owner.
CREATE UNIQUE INDEX IF NOT EXISTS uploads_hash_scope_uq
  ON uploads(sha256, IFNULL(owner_scope, ''));
CREATE INDEX IF NOT EXISTS uploads_scope_idx ON uploads(owner_scope);

-- --------------------------------------------------------------- housekeeping
CREATE TABLE IF NOT EXISTS kb_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
