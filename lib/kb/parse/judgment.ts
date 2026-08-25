// Judgment structure parsing.
//
// Ugandan judgments follow a recognisable shape — court, coram, parties,
// then numbered paragraphs and an order — but nothing like the tight
// arrangement-of-sections a consolidated Act has. So this is deliberately
// forgiving: pull out what identifies the case, split on paragraph numbers
// where they exist, and fall back to prose blocks where they don't. A
// half-parsed judgment that is searchable beats a strict parser that rejects
// two thirds of real files.

import { splitLong, splitParagraphs, MAX_CHUNK } from "./pdf";

export type DocKind = "judgment" | "statute" | "brief" | "unknown";

export type JudgmentMeta = {
  caseName?: string;
  court?: string;
  coram?: string;
  date?: string;
  docket?: string;
  reporter?: string;
  year?: number;
};

export type JudgmentPart = {
  kind: "headnote" | "para" | "order";
  num?: string;
  text: string;
};

const COURT_LINE =
  /\bIN THE ((?:SUPREME|HIGH|CONSTITUTIONAL|COURT OF APPEAL|MAGISTRATES?|COMMERCIAL|INDUSTRIAL)[A-Z' ]*COURT[A-Z' ]*(?:OF [A-Z ]+)?)/i;
const CORAM = /\b(?:CORAM|BEFORE)\s*:?\s*(.{3,120})/i;
/** Parties on one line: "Fisher v Bell". */
const PARTIES_INLINE = /^(.{3,90}?)\s+(?:V(?:ERSUS|S?\.?)?)\s+(.{3,90}?)$/i;
/** A lone "VERSUS" on its own line — the standard Ugandan pleading layout. */
const VERSUS_LINE = /^(?:V|VS?\.?|VERSUS)$/i;
/** Dotted leaders and the role label that follow a party name. */
const PARTY_NOISE =
  /[.…]{2,}.*$|\s*[-–—:]*\s*(?:APPELLANTS?|RESPONDENTS?|PETITIONERS?|APPLICANTS?|PLAINTIFFS?|DEFENDANTS?|ACCUSED|PROSECUTION)\s*$/gi;

function cleanParty(line: string): string {
  return line.replace(PARTY_NOISE, "").replace(/\s+/g, " ").trim();
}
const DOCKET =
  /\b((?:Consolidated\s+)?(?:Constitutional|Civil|Criminal|Election|Misc(?:\.|ellaneous)?)\s+(?:Appeal|Application|Petition|Cause|Reference|Suit))s?\s*(?:No\.?|Number)?\s*(\d{1,4})\s+of\s+(\d{4})/i;
const NEUTRAL = /\[(\d{4})\]\s*([A-Z]{2,6})\s*(\d{1,4})/;
const DATE = /\b(\d{1,2}(?:st|nd|rd|th)?\s+\w+\s+(?:19|20)\d{2}|\d{4}-\d{2}-\d{2})\b/;
/** "1." / "[12]" / "12." at the start of a line. */
const PARA_NUM = /^(?:\[(\d{1,3})\]|(\d{1,3})\.)\s+(?=\S)/;

/**
 * Score a document as judgment / statute / brief.
 *
 * The statute signals reuse the same gate scripts/ingest-acts-pdf.ts applies
 * to consolidation PDFs, so an uploaded Act is recognised on exactly the same
 * evidence the corpus was built on.
 */
export function detectDocType(
  lines: string[],
  firstPage: string[],
  statuteEvidence: { chapter: string | null; sections: number; tocMax: number; bodyMax: number }
): { kind: DocKind; confidence: number; signals: string[] } {
  const head = lines.slice(0, 120).join("\n");
  const signals: string[] = [];
  let judgment = 0;
  let statute = 0;
  let brief = 0;

  if (COURT_LINE.test(head)) { judgment += 3; signals.push("court heading"); }
  if (CORAM.test(head)) { judgment += 2; signals.push("coram"); }
  if (/\bJUDGMENT\b|\bRULING\b/i.test(head)) { judgment += 2; signals.push("judgment heading"); }
  if (/\bAppellant\b|\bRespondent\b|\bPetitioner\b|\bPlaintiff\b/i.test(head)) {
    judgment += 1;
    signals.push("party labels");
  }
  if (DOCKET.test(head)) { judgment += 2; signals.push("docket number"); }

  if (statuteEvidence.chapter) { statute += 3; signals.push("chapter number"); }
  if (/^An Act to\b/im.test(head)) { statute += 3; signals.push("long title"); }
  if (
    statuteEvidence.sections >= 2 &&
    statuteEvidence.bodyMax >= statuteEvidence.tocMax / 2
  ) {
    statute += 2;
    signals.push(`${statuteEvidence.sections} parsed sections`);
  }

  if (/\bWRITTEN SUBMISSIONS?\b|\bMAY IT PLEASE\b|\bSKELETON ARGUMENT\b/i.test(head)) {
    brief += 3;
    signals.push("submissions heading");
  }

  const best = Math.max(judgment, statute, brief);
  if (best < 2) return { kind: "unknown", confidence: 0, signals };
  const kind: DocKind = best === judgment ? "judgment" : best === statute ? "statute" : "brief";
  // Two clear winners means neither is clear.
  const runnerUp = [judgment, statute, brief].filter((s) => s !== best).sort((a, b) => b - a)[0] ?? 0;
  return { kind, confidence: Math.min(1, (best - runnerUp) / 5 + 0.4), signals };
}

export function parseJudgment(lines: string[]): {
  meta: JudgmentMeta;
  parts: JudgmentPart[];
} {
  const head = lines.slice(0, 80).join("\n");
  const meta: JudgmentMeta = {};

  const court = COURT_LINE.exec(head);
  if (court) meta.court = court[1].replace(/\s+/g, " ").trim();

  const coram = CORAM.exec(head);
  if (coram) meta.coram = coram[1].replace(/\s+/g, " ").trim();

  const docket = DOCKET.exec(head);
  if (docket) {
    meta.docket = `${docket[1]} No. ${docket[2]} of ${docket[3]}`;
    meta.year = parseInt(docket[3], 10);
  }

  const neutral = NEUTRAL.exec(head);
  if (neutral) {
    meta.reporter = neutral[0];
    meta.year ??= parseInt(neutral[1], 10);
  }

  const date = DATE.exec(head);
  if (date) meta.date = date[1];

  // Parties. Ugandan judgments overwhelmingly put them on three lines —
  //   NAMUKASA JANE ............ APPELLANT
  //   VERSUS
  //   ATTORNEY GENERAL ......... RESPONDENT
  // so the lone-VERSUS layout is tried first; the inline form is the fallback.
  // Searched line by line rather than across the blob, or a "v" buried in
  // prose wins.
  const head40 = lines.slice(0, 40);
  for (let i = 1; i < head40.length - 1; i++) {
    if (!VERSUS_LINE.test(head40[i].trim())) continue;
    const left = cleanParty(head40[i - 1]);
    const right = cleanParty(head40[i + 1]);
    if (left && right && left.length + right.length < 160) {
      meta.caseName = `${left} v ${right}`;
      break;
    }
  }
  if (!meta.caseName) {
    for (const line of head40) {
      const m = PARTIES_INLINE.exec(line.trim());
      if (m && m[1].length + m[2].length < 140) {
        const left = cleanParty(m[1]);
        const right = cleanParty(m[2]);
        if (left && right) {
          meta.caseName = `${left} v ${right}`;
          break;
        }
      }
    }
  }

  // Numbered paragraphs, where the judgment has them.
  const parts: JudgmentPart[] = [];
  let current: JudgmentPart | null = null;
  for (const line of lines) {
    const m = PARA_NUM.exec(line);
    if (m) {
      if (current?.text.trim()) parts.push(current);
      current = { kind: "para", num: m[1] ?? m[2], text: line.slice(m[0].length) };
    } else if (current) {
      current.text += " " + line;
    }
  }
  if (current?.text.trim()) parts.push(current);

  // Too few numbered paragraphs to be the real structure — fall back to prose.
  if (parts.length < 3) {
    return {
      meta,
      parts: splitParagraphs(lines).map((text) => ({ kind: "para" as const, text })),
    };
  }

  // An over-long paragraph still has to fit the embedding window.
  const sized: JudgmentPart[] = [];
  for (const p of parts) {
    const text = p.text.replace(/\s+/g, " ").trim();
    if (text.length <= MAX_CHUNK) {
      sized.push({ ...p, text });
      continue;
    }
    for (const piece of splitLong(text)) sized.push({ ...p, text: piece });
  }

  // The closing order is worth marking — it is what the case actually decided.
  const last = sized[sized.length - 1];
  if (last && /\bit is (?:hereby )?ordered\b|\bappeal (?:is )?(?:allowed|dismissed)\b/i.test(last.text)) {
    last.kind = "order";
  }
  return { meta, parts: sized };
}
