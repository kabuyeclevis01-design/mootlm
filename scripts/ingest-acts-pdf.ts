// Ingest Ugandan Acts into the corpus from Laws.Africa Legislation Commons
// consolidation PDFs (CC-BY 4.0), driven by data/acts-manifest.json (built by
// scripts/discover-acts.ts). Used instead of ingest-laws.ts because the
// Laws.Africa Content API gates Uganda behind a paid plan.
//
// Per Act it writes the split corpus format read by lib/rag/store.ts:
//   data/corpus/acts/<frbr-slug>.json  — chunks without embeddings
//   data/corpus/acts/<frbr-slug>.f32   — packed Float32Array, row i = chunk i
// Acts whose output already exists are skipped, so a batch is resumable and
// interruptible. Parses that fail sanity gates are recorded in
// data/ingest-report.json for manual review instead of aborting the batch.
//
// Run: npx tsx scripts/ingest-acts-pdf.ts [--years 1995-2005] [--limit N]
//        [--force]      redo Acts whose output already exists
//        [--resector]   only back-fill sector classifications (needs an LLM
//                       key) into the manifest and existing corpus files —
//                       no downloading or re-embedding

import { promises as fs } from "fs";
import path from "path";
import {
  extractLines,
  parseFrontMatter,
  parseSections,
  splitLong,
  frbrSlug,
  MIN_SECTIONS,
} from "../lib/kb/parse/pdf";
import { embed, EMBEDDING_DIM } from "../lib/rag/embeddings";
import { chat, LLMError } from "../lib/llm/provider";
import { LAW_SECTORS } from "../lib/sectors";
import type { LegalChunk } from "../lib/rag/store";
import type { ManifestEntry } from "./discover-acts";

/** Hand-verified entries from the original 5-Act pipeline. Their mirror PDF
 *  URLs are tried before the commons URL, and their citations/sectors are
 *  trusted over parsed/classified values — they double as regression tests. */
const OVERRIDES: Record<
  string,
  { citation: string; sectors: string[]; pdfUrls: string[] }
> = {
  "/akn/ug/act/1998/16": {
    citation: "Land Act, Cap 236",
    sectors: ["land"],
    pdfUrls: [
      "https://media.ulii.org/media/legislation/111703/source_file/b7f68ebe63ab0f71/1998-16.pdf",
      "https://media.ulii.org/files/legislation/akn-ug-act-1998-16-eng-2000-07-02_3.pdf",
    ],
  },
  "/akn/ug/act/2012/1": {
    citation: "Companies Act, Cap 106",
    sectors: ["company"],
    pdfUrls: [
      "https://media.ulii.org/media/legislation/111771/source_file/e4755a7b4a8d32df/2012-1.pdf",
      "https://media.ulii.org/files/legislation/akn-ug-act-2012-1-eng-2015-07-01.pdf",
    ],
  },
  "/akn/ug/act/ord/1950/12": {
    citation: "Penal Code Act, Cap 128",
    sectors: ["criminal"],
    pdfUrls: [
      "https://media.ulii.org/media/legislation/111607/source_file/768987a695a71e50/1950-12.pdf",
      "https://media.ulii.org/files/legislation/akn-ug-act-ord-1950-12-eng-2002-06-07_6.pdf",
    ],
  },
  "/akn/ug/act/1997/11": {
    citation: "Income Tax Act, Cap 338",
    sectors: ["tax"],
    pdfUrls: [
      "https://media.ulii.org/media/legislation/112783/source_file/f0780461dea8fe63/1997-11.pdf",
      "https://media.ulii.org/media/legislation/18246/source_file/39440962c8176206/1997-11.pdf",
    ],
  },
  "/akn/ug/act/2010/7": {
    citation: "Contracts Act, Cap 284",
    sectors: ["contract"],
    pdfUrls: [
      "https://media.ulii.org/media/legislation/111539/source_file/26ddb0ad955e9048/2010-7.pdf",
      "https://media.ulii.org/files/legislation/akn-ug-act-2010-7-eng-2010-05-28.pdf",
    ],
  },
};

/** Consolidated into principal Acts already; only adds retrieval noise. */
const NOISE_TITLE = /\bamendment\b|\bappropriation\b|\bsupplementary\b/i;

const MANIFEST = path.join(process.cwd(), "data", "acts-manifest.json");
const REPORT = path.join(process.cwd(), "data", "ingest-report.json");
const PDF_DIR = path.join(process.cwd(), "data", "pdfs");
const OUT_DIR = path.join(process.cwd(), "data", "corpus", "acts");
const LEGACY_OUT = path.join(process.cwd(), "data", "corpus", "uganda-acts.json");

// The PDF parsers now live in lib/kb/parse/pdf.ts so the upload pipeline can
// reuse them without importing this file's main(), network fetches and LLM
// classifier. Re-exported here because they were part of this module's public
// surface (and its de-facto regression tests against 279 real PDFs).
export { extractLines, parseFrontMatter, parseSections };

type ReportEntry = {
  frbrUri: string;
  title?: string;
  status: "ok" | "flagged" | "failed" | "skipped-noise";
  sections?: number;
  chunks?: number;
  reason?: string;
  at: string;
};

async function download(entry: ManifestEntry): Promise<Buffer | null> {
  const cached = path.join(PDF_DIR, `${frbrSlug(entry.frbrUri)}.pdf`);
  try {
    return await fs.readFile(cached);
  } catch {}
  const urls = [...(OVERRIDES[entry.frbrUri]?.pdfUrls ?? []), entry.pdfUrl];
  for (const url of urls) {
    try {
      const res = await fetch(url);
      if (!res.ok) {
        console.warn(`  ${url}: HTTP ${res.status}`);
        continue;
      }
      const buf = Buffer.from(await res.arrayBuffer());
      await fs.mkdir(PDF_DIR, { recursive: true });
      await fs.writeFile(cached, buf);
      return buf;
    } catch (err) {
      console.warn(`  ${url}: ${err instanceof Error ? err.message : err}`);
    }
  }
  return null;
}

// --- Sector classification ------------------------------------------------

let llmUnavailable = false;

/** Map an Act to sector ids via the LLM chain. Returns null when
 *  classification is unavailable (no key / all providers down) so the caller
 *  can fall back to [] WITHOUT caching, leaving it retryable on a keyed run.
 *  A successful [] ("general law") IS cached. */
async function classifySectors(
  title: string,
  longTitle: string | null
): Promise<string[] | null> {
  if (llmUnavailable) return null;
  const ids = LAW_SECTORS.map((s) => s.id);
  try {
    const { content } = await chat(
      [
        {
          role: "system",
          content:
            "You classify Ugandan statutes into law-school moot sectors. " +
            `Sectors: ${LAW_SECTORS.map((s) => `${s.id} (${s.name})`).join(", ")}. ` +
            'Reply with JSON: {"sectors": [...ids]}. Use [] if none clearly applies.',
        },
        {
          role: "user",
          content: `Statute: ${title}${longTitle ? `\nLong title: ${longTitle}` : ""}`,
        },
      ],
      { temperature: 0, maxTokens: 100, jsonMode: true }
    );
    const parsed = JSON.parse(content) as { sectors?: unknown };
    if (!Array.isArray(parsed.sectors)) return null;
    return parsed.sectors.filter((s): s is string => typeof s === "string" && ids.includes(s));
  } catch (err) {
    if (err instanceof LLMError && /No LLM provider configured/.test(err.message)) {
      console.warn("  sector classification disabled: no LLM key configured");
      llmUnavailable = true;
    } else {
      console.warn(`  sector classification failed: ${err instanceof Error ? err.message : err}`);
    }
    return null;
  }
}

// --- Main -----------------------------------------------------------------

function parseArgs() {
  const args = process.argv.slice(2);
  const get = (flag: string) => {
    const i = args.indexOf(flag);
    return i >= 0 ? args[i + 1] : undefined;
  };
  const years = get("--years")?.match(/^(\d{4})-(\d{4})$/);
  return {
    force: args.includes("--force"),
    resector: args.includes("--resector"),
    limit: get("--limit") ? parseInt(get("--limit")!, 10) : Infinity,
    yearFrom: years ? parseInt(years[1], 10) : -Infinity,
    yearTo: years ? parseInt(years[2], 10) : Infinity,
  };
}

async function loadManifest(): Promise<ManifestEntry[]> {
  try {
    return JSON.parse(await fs.readFile(MANIFEST, "utf8"));
  } catch {
    // No discovery run yet — fall back to the hand-verified overrides so the
    // original 5-Act baseline still ingests.
    console.warn("No data/acts-manifest.json — using the 5 built-in overrides.");
    return Object.keys(OVERRIDES).map((frbrUri) => {
      const m = frbrUri.match(/\/(\d{4})\/(\d+)$/)!;
      return {
        frbrUri,
        pdfUrl: `https://commons.laws.africa${frbrUri}/eng.pdf`,
        year: parseInt(m[1], 10),
        num: parseInt(m[2], 10),
      };
    });
  }
}

const saveManifest = (m: ManifestEntry[]) =>
  fs.writeFile(MANIFEST, JSON.stringify(m, null, 1));

async function main() {
  const opts = parseArgs();
  const manifest = await loadManifest();
  const hasManifestFile = await fs.access(MANIFEST).then(() => true, () => false);

  const report: Record<string, ReportEntry> = {};
  try {
    for (const e of JSON.parse(await fs.readFile(REPORT, "utf8")) as ReportEntry[]) {
      report[e.frbrUri] = e;
    }
  } catch {}
  const record = async (e: Omit<ReportEntry, "at">) => {
    report[e.frbrUri] = { ...e, at: new Date().toISOString() };
    await fs.mkdir(path.dirname(REPORT), { recursive: true });
    await fs.writeFile(REPORT, JSON.stringify(Object.values(report), null, 1));
  };

  // The pre-manifest pipeline wrote one aggregated inline-embedding file;
  // per-Act split files supersede it (avoid double ingestion).
  try {
    await fs.unlink(LEGACY_OUT);
    console.warn(`Removed superseded ${LEGACY_OUT}`);
  } catch {}

  const batch = manifest
    .filter((e) => e.year >= opts.yearFrom && e.year <= opts.yearTo)
    .slice(0, opts.limit);
  console.log(`${batch.length}/${manifest.length} manifest entries in scope`);

  let done = 0, skipped = 0, flagged = 0, failed = 0;
  for (const entry of batch) {
    const slug = frbrSlug(entry.frbrUri);
    const outJson = path.join(OUT_DIR, `${slug}.json`);
    const outExists = await fs.access(outJson).then(() => true, () => false);
    const override = OVERRIDES[entry.frbrUri];

    // --resector: back-fill sector ids into manifest + existing corpus files
    // without re-downloading or re-embedding.
    if (opts.resector) {
      if (entry.sectors || !entry.title || !outExists) continue;
      const sectors = override?.sectors ?? (await classifySectors(entry.title, null));
      if (sectors === null) continue;
      entry.sectors = sectors;
      if (hasManifestFile) await saveManifest(manifest);
      const chunks = JSON.parse(await fs.readFile(outJson, "utf8")) as LegalChunk[];
      for (const c of chunks) c.sectors = sectors;
      await fs.writeFile(outJson, JSON.stringify(chunks));
      console.log(`${entry.frbrUri}: sectors → [${sectors.join(", ")}]`);
      done++;
      continue;
    }

    if (outExists && !opts.force) {
      skipped++;
      continue;
    }

    console.log(`Ingesting ${entry.frbrUri}…`);
    const buf = await download(entry);
    if (!buf) {
      await record({ frbrUri: entry.frbrUri, status: "failed", reason: "no source PDF reachable" });
      failed++;
      continue;
    }

    let lines: string[], firstPage: string[];
    try {
      ({ lines, firstPage } = await extractLines(buf));
    } catch (err) {
      await record({
        frbrUri: entry.frbrUri,
        status: "failed",
        reason: `pdf extraction: ${err instanceof Error ? err.message : err}`,
      });
      failed++;
      continue;
    }

    // Commons serves a placeholder for works whose text was never digitised
    // (only the original gazette scan exists). No parser can help there.
    if (lines.some((l) => l.includes("This is a stub"))) {
      await record({
        frbrUri: entry.frbrUri,
        status: "failed",
        reason: "stub — only a gazette scan exists on commons (needs OCR)",
      });
      failed++;
      continue;
    }

    const front = parseFrontMatter(firstPage);
    // Prefer the parsed title, then the manifest's (from the listing scrape);
    // the bare "Act N of YYYY" placeholder makes citations meaningless.
    const title = front.title ?? entry.title ?? `Act ${entry.num} of ${entry.year}`;
    const citation =
      override?.citation ??
      (front.chapter ? `${title}, Cap ${front.chapter}` : `${title}, ${entry.year}`);
    entry.title = title;
    entry.citation = citation;

    if (!override && NOISE_TITLE.test(title)) {
      await record({ frbrUri: entry.frbrUri, title, status: "skipped-noise" });
      if (hasManifestFile) await saveManifest(manifest);
      skipped++;
      continue;
    }

    const { sections, tocMax, bodyMax } = parseSections(lines);
    console.log(`  ${citation}: ${sections.length} sections`);
    if (sections.length < MIN_SECTIONS || bodyMax < tocMax / 2) {
      await record({
        frbrUri: entry.frbrUri,
        title,
        status: "flagged",
        sections: sections.length,
        reason:
          sections.length < MIN_SECTIONS
            ? `only ${sections.length} sections parsed`
            : `body numbering reaches ${bodyMax} but TOC reaches ${tocMax}`,
      });
      if (hasManifestFile) await saveManifest(manifest);
      flagged++;
      continue;
    }

    let sectors = override?.sectors ?? entry.sectors;
    if (!sectors) {
      const classified = await classifySectors(title, front.longTitle);
      // null = unavailable: fall back to [] (all sectors) but leave the
      // manifest uncached so a keyed --resector run can fill it in.
      sectors = classified ?? [];
      if (classified !== null) entry.sectors = classified;
    }
    if (hasManifestFile) await saveManifest(manifest);

    const chunks: Omit<LegalChunk, "embedding">[] = [];
    for (const s of sections) {
      const full = `${s.title}: ${s.body.join(" ")}`;
      const ref = s.schedule
        ? `Para. ${s.num}, Schedule ${s.schedule}, ${citation}`
        : `S. ${s.num}, ${citation}`;
      splitLong(full).forEach((text, i) => {
        chunks.push({
          id: `${slug}${s.schedule ? `-sch${s.schedule}` : ""}-s${s.num}${i > 0 ? `-${i}` : ""}`,
          source: "statute" as const,
          ref,
          title: s.title,
          text,
          sectors,
          url: entry.pdfUrl,
        });
      });
    }

    console.log(`  embedding ${chunks.length} chunks…`);
    const vectors = new Float32Array(chunks.length * EMBEDDING_DIM);
    const BATCH = 32;
    for (let i = 0; i < chunks.length; i += BATCH) {
      const vecs = await embed(chunks.slice(i, i + BATCH).map((c) => c.text));
      vecs.forEach((v, j) => vectors.set(v, (i + j) * EMBEDDING_DIM));
    }

    await fs.mkdir(OUT_DIR, { recursive: true });
    await fs.writeFile(outJson, JSON.stringify(chunks));
    await fs.writeFile(
      outJson.replace(/\.json$/, ".f32"),
      Buffer.from(vectors.buffer, vectors.byteOffset, vectors.byteLength)
    );
    await record({
      frbrUri: entry.frbrUri,
      title,
      status: "ok",
      sections: sections.length,
      chunks: chunks.length,
    });
    done++;
  }

  console.log(
    `Done: ${done} ingested, ${skipped} skipped, ${flagged} flagged, ${failed} failed` +
      ` — report: ${REPORT}`
  );
}

// Allow importing the pure parsers without running an ingest.
if (process.argv[1]?.includes("ingest-acts-pdf")) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
