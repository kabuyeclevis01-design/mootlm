// Discover the Ugandan statute book by enumerating the Laws.Africa
// Legislation Commons AKN URI space. No sitemap or bulk index exists (ULII's
// sitemap 404s, the Laws.Africa Content API gates Uganda), but the canonical
// work URIs resolve directly:
//
//   https://commons.laws.africa/akn/ug/act/{year}/{num}/eng.pdf      (Acts)
//   https://commons.laws.africa/akn/ug/act/ord/{year}/{num}/eng.pdf  (pre-1962 Ordinances)
//
// So discovery is a one-time sweep of HEAD probes. Act numbers are assigned
// densely from 1 within a year, so a year is exhausted after a window of
// consecutive misses. Output is committed to data/acts-manifest.json; re-runs
// only probe years >= the last discovered year (top-up for new Acts) unless
// --full is passed.
//
// Run: npx tsx scripts/discover-acts.ts [--full]

import { promises as fs } from "fs";
import path from "path";

const BASE = "https://commons.laws.africa";
const FIRST_YEAR = 1900;
const LAST_YEAR = new Date().getFullYear();
const LAST_ORDINANCE_YEAR = 1962; // independence — ordinances end here
const MISS_WINDOW = 8; // consecutive missing numbers that end a year; also the probe batch size
const BATCH_DELAY_MS = 150;

const MANIFEST = path.join(process.cwd(), "data", "acts-manifest.json");

export type ManifestEntry = {
  /** Canonical AKN work URI, e.g. "/akn/ug/act/1998/16" */
  frbrUri: string;
  pdfUrl: string;
  year: number;
  num: number;
  /** Filled in by ingest-acts-pdf.ts (parsed from the PDF first page). */
  title?: string;
  citation?: string;
  /** LLM-classified sector ids, cached so re-runs don't re-classify. */
  sectors?: string[];
};

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** HEAD with retry on 5xx/network errors; falls back to a 1-byte GET on 405. */
async function exists(url: string): Promise<boolean> {
  for (let attempt = 0; ; attempt++) {
    try {
      let res = await fetch(url, { method: "HEAD", redirect: "follow" });
      if (res.status === 405) {
        res = await fetch(url, { headers: { Range: "bytes=0-0" } });
        res.body?.cancel();
      }
      if (res.status < 500) return res.ok;
      if (attempt >= 3) return false;
    } catch (err) {
      if (attempt >= 3) throw err;
    }
    await sleep(1000 * 2 ** attempt);
  }
}

/** All work URIs for one year under one prefix ("act" or "act/ord"). */
async function probeYear(prefix: string, year: number): Promise<ManifestEntry[]> {
  const found: ManifestEntry[] = [];
  for (let start = 1; ; start += MISS_WINDOW) {
    const nums = Array.from({ length: MISS_WINDOW }, (_, i) => start + i);
    const hits = await Promise.all(
      nums.map(async (num) => {
        const frbrUri = `/akn/ug/${prefix}/${year}/${num}`;
        const pdfUrl = `${BASE}${frbrUri}/eng.pdf`;
        return (await exists(pdfUrl)) ? { frbrUri, pdfUrl, year, num } : null;
      })
    );
    for (const h of hits) if (h) found.push(h);
    if (hits.every((h) => h === null)) break; // MISS_WINDOW consecutive misses
    await sleep(BATCH_DELAY_MS);
  }
  return found;
}

async function main() {
  const full = process.argv.includes("--full");
  let existing: ManifestEntry[] = [];
  try {
    existing = JSON.parse(await fs.readFile(MANIFEST, "utf8"));
  } catch {}

  // Incremental top-up: re-probe only the last discovered year (it may have
  // gained Acts since) and everything after it.
  const resumeYear =
    !full && existing.length > 0
      ? Math.max(...existing.map((e) => e.year))
      : FIRST_YEAR;
  const kept = existing.filter((e) => e.year < resumeYear);
  console.log(
    full || existing.length === 0
      ? `Full sweep ${FIRST_YEAR}–${LAST_YEAR}`
      : `Top-up from ${resumeYear} (${kept.length} entries kept)`
  );

  // Preserve fields other passes cached on the manifest (title, sectors, …)
  // when a work is re-discovered.
  const cache = new Map(existing.map((e) => [e.frbrUri, e]));
  const found: ManifestEntry[] = [...kept];
  for (let year = resumeYear; year <= LAST_YEAR; year++) {
    const prefixes = year <= LAST_ORDINANCE_YEAR ? ["act", "act/ord"] : ["act"];
    for (const prefix of prefixes) {
      const entries = await probeYear(prefix, year);
      if (entries.length > 0)
        console.log(`  ${year} ${prefix}: ${entries.length}`);
      found.push(...entries.map((e) => ({ ...cache.get(e.frbrUri), ...e })));
    }
  }

  found.sort((a, b) => a.year - b.year || a.num - b.num || a.frbrUri.localeCompare(b.frbrUri));
  await fs.mkdir(path.dirname(MANIFEST), { recursive: true });
  await fs.writeFile(MANIFEST, JSON.stringify(found, null, 1));
  console.log(`Wrote ${found.length} works → ${MANIFEST}`);
}

// Allow importing ManifestEntry without running the sweep.
if (process.argv[1]?.includes("discover-acts")) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
