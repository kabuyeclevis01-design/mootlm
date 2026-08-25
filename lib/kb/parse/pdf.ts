// PDF structure parsing, shared by the offline Act ingestion and the runtime
// upload pipeline.
//
// These functions used to live in scripts/ingest-acts-pdf.ts, which also
// contains a main(), network fetches and an LLM classifier — none of which a
// request handler should be able to reach. They are pure: bytes and strings
// in, structure out, no I/O. They have been exercised against 279 real
// Ugandan consolidation PDFs, so the upload path inherits that mileage rather
// than starting a second parser from scratch.

import { getDocumentProxy } from "unpdf";

/** Longest chunk of text to embed as one unit. */
export const MAX_CHUNK = 2500;

/** Some real Acts have only 2-4 sections (Animals (Straying) Act etc.). */
export const MIN_SECTIONS = 2;

export const frbrSlug = (uri: string) => uri.replace(/^\//, "").replaceAll("/", "-");

/** Rebuild physical lines from pdf.js text items using their y coordinate. */
export async function extractLines(
  buf: Buffer | Uint8Array
): Promise<{ lines: string[]; firstPage: string[]; pageCount: number }> {
  const pdf = await getDocumentProxy(new Uint8Array(buf));
  const lines: string[] = [];
  const pageLineCount = new Map<string, number>(); // header/footer detection
  const pages: string[][] = [];
  for (let p = 1; p <= pdf.numPages; p++) {
    const page = await pdf.getPage(p);
    const content = await page.getTextContent();
    const rows = new Map<number, { x: number; str: string }[]>();
    for (const item of content.items) {
      if (!("str" in item) || !item.str.trim()) continue;
      const y = Math.round(item.transform[5]);
      // Merge items within 2pt vertically into one row.
      const key = [...rows.keys()].find((k) => Math.abs(k - y) <= 2) ?? y;
      if (!rows.has(key)) rows.set(key, []);
      rows.get(key)!.push({ x: item.transform[4], str: item.str });
    }
    const pageLines = [...rows.entries()]
      .sort((a, b) => b[0] - a[0]) // top of page first
      .map(([, items]) =>
        items
          .sort((a, b) => a.x - b.x)
          .map((i) => i.str)
          .join(" ")
          .replace(/\s+/g, " ")
          .trim()
      )
      .filter(Boolean);
    pages.push(pageLines);
    for (const l of pageLines) {
      pageLineCount.set(l, (pageLineCount.get(l) ?? 0) + 1);
    }
  }
  // Drop running headers/footers (same line on >1/3 of pages) and page numbers.
  const repeated = new Set(
    [...pageLineCount.entries()]
      .filter(([, n]) => n > Math.max(2, pdf.numPages / 3))
      .map(([l]) => l)
  );
  for (const pageLines of pages) {
    for (const l of pageLines) {
      if (repeated.has(l) || /^\d+$/.test(l)) continue;
      lines.push(l);
    }
  }
  return { lines, firstPage: pages[0] ?? [], pageCount: pdf.numPages };
}

/** Short title, chapter number and long title from a consolidation's first
 *  page (e.g. "LAND ACT" / "CHAPTER 236" / "An Act to provide for …"). */
export function parseFrontMatter(firstPage: string[]): {
  title: string | null;
  chapter: string | null;
  longTitle: string | null;
} {
  let title: string | null = null;
  let chapter: string | null = null;
  let longTitle: string | null = null;
  for (const line of firstPage) {
    if (!chapter) {
      const m = line.match(/^Chapter\s+(\d+[A-Z]?)$/i);
      if (m) chapter = m[1];
    }
    if (!title) {
      const m = line.match(/^([A-Z][A-Za-z0-9()',&.\- ]{2,80}?(?:Act|Ordinance|Code))$/i);
      if (m && !/laws of uganda|this act|the act\b/i.test(line)) title = m[1];
    }
    if (!longTitle && /^An (Act|Ordinance)\b/i.test(line)) {
      longTitle = line.slice(0, 300);
    }
  }
  if (title && title === title.toUpperCase()) {
    // Normalize ALL-CAPS titles: "LAND ACT" → "Land Act".
    title = title
      .toLowerCase()
      .replace(/(^|[\s(])([a-z])/g, (_, pre, ch) => pre + ch.toUpperCase());
  }
  return { title, chapter, longTitle };
}

const HEADING = /^(\d{1,3}[A-Z]?)\.\s+(.+)$/;

export type Section = { num: string; title: string; body: string[]; schedule: number };

export function parseSections(lines: string[]): {
  sections: Section[];
  tocMax: number;
  bodyMax: number;
} {
  type Raw = Omit<Section, "schedule">;
  const runs: Raw[][] = [[]];
  let current: Raw | null = null;
  let prevNum = 0;
  for (const line of lines) {
    const m = line.match(HEADING);
    if (m && !/\.{3,}/.test(line)) {
      const [, num, title] = m;
      const n = parseInt(num, 10);
      // Numbering restarting near 1 starts a new run (TOC → body → schedules).
      if (n < prevNum && n <= 2) runs.push([]);
      prevNum = n;
      current = { num, title: title.trim(), body: [] };
      runs[runs.length - 1].push(current);
    } else if (current) {
      current.body.push(line);
    }
  }
  // The main Act body is the run with the most body text; earlier runs are
  // TOC debris (mostly empty bodies, the odd PART-heading straggler), later
  // runs are the schedules.
  const weight = (r: Raw[]) => r.reduce((n, s) => n + s.body.join(" ").trim().length, 0);
  const bodyIdx = runs.reduce((best, r, i) => (weight(r) > weight(runs[best]) ? i : best), 0);
  const maxNum = (rs: Raw[][]) =>
    rs.reduce((mx, r) => r.reduce((m, s) => Math.max(m, parseInt(s.num, 10) || 0), mx), 0);
  return {
    sections: runs
      .slice(bodyIdx)
      .flatMap((r, i) => r.map((s) => ({ ...s, schedule: i })))
      .filter((s) => s.body.join(" ").trim().length > 0),
    tocMax: maxNum(runs.slice(0, bodyIdx)),
    bodyMax: maxNum([runs[bodyIdx]]),
  };
}

/** Split an over-long passage on subsection boundaries "(1) …", "(2) …". */
export function splitLong(text: string, max = MAX_CHUNK): string[] {
  if (text.length <= max) return [text];
  const parts = text.split(/(?=\(\d{1,2}\)\s)/);
  const out: string[] = [];
  let cur = "";
  for (const p of parts) {
    if (cur && cur.length + p.length > max) {
      out.push(cur);
      cur = p;
    } else {
      cur += p;
    }
  }
  if (cur) out.push(cur);
  return out.map((t) => t.slice(0, max));
}

/**
 * Paragraph-level fallback for documents with no numbered structure —
 * judgments without numbered paragraphs, written submissions, notes.
 */
export function splitParagraphs(lines: string[], max = MAX_CHUNK): string[] {
  const out: string[] = [];
  let cur = "";
  for (const line of lines) {
    if (cur.length + line.length + 1 > max) {
      if (cur.trim()) out.push(cur.trim());
      cur = line;
    } else {
      cur += (cur ? " " : "") + line;
    }
  }
  if (cur.trim()) out.push(cur.trim());
  return out;
}
