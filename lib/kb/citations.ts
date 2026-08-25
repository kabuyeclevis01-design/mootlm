// Pull legal citations out of prose.
//
// The corpus is full of references nothing could follow: statutes cross-refer
// constantly ("subject to section 40"), and the case summaries name provisions
// in passing ("s. 50 of the Penal Code Act", "Article 29"). Turning those into
// edges is what lets retrieval answer "what interprets this article" rather
// than only "what reads like this query".
//
// Precision matters more than recall here. A wrong edge sends the bench a
// provision that has nothing to do with the argument, and the whole app's
// promise is that it never invents an authority — so every pattern carries a
// confidence, and the loosest one (bare case names) never resolves on its own.

export type CitationKind =
  | "section"
  | "article"
  | "chapter"
  | "case"
  | "schedule"
  | "rule"
  | "unknown";

export type ParsedCitation = {
  kind: CitationKind;
  raw: string;
  span: [number, number];
  confidence: number;
  /** Section number, e.g. "50", "12A". */
  section?: string;
  /** Subsection tail as written, e.g. "(1)(a)". */
  sub?: string;
  article?: string;
  chapter?: string;
  schedule?: string;
  paragraph?: string;
  /** Named work, e.g. "Penal Code Act". */
  workTitle?: string;
  /** Case party string, e.g. "Fisher v Bell". */
  caseName?: string;
  reporter?: string;
  year?: number;
  docket?: string;
};

// --- patterns ---------------------------------------------------------------
// Anchored (high precision) patterns run first and consume their spans; the
// bare case-name pattern only sees what is left, so it cannot swallow the
// party names already accounted for inside a full citation.

/** Constitutional Appeal No. 1 of 1998 */
const DOCKET =
  /\b((?:Consolidated\s+)?(?:Constitutional|Civil|Criminal|Election|Misc(?:\.|ellaneous)?)\s+(?:Appeal|Application|Petition|Cause|Reference|Suit))s?\s*(?:No\.?|Number)?\s*(\d{1,4})\s+of\s+(\d{4})/gi;

/** [1966] EA 514 · [2004] UGSC 3 · [1932] AC 562 */
const NEUTRAL = /\[(\d{4})\]\s*([A-Z][A-Za-z]{1,7})\s*(\d{1,4})/g;

/** (1854) 9 Exch 341 · (1893) 1 QB 256 */
const OLD_REPORTER = /\((\d{4})\)\s*(\d{1,3})\s+([A-Z][A-Za-z&.'’ ]{1,12}?)\s+(\d{1,4})/g;

/** section 50(1)(a) · s. 12 · ss. 3 and 4 · S 7 */
const SECTION =
  /\b(?:s{1,2}\.?|sections?|subsections?)\s*(\d{1,3}[A-Z]?)((?:\s*\(\s*[0-9a-z]{1,4}\s*\))*)/gi;

/** Article 29(1)(a) · art. 43 · arts 20 and 21 */
const ARTICLE =
  /\b(?:art(?:icle)?s?\.?)\s*(\d{1,3}[A-Z]?)((?:\s*\(\s*[0-9a-z]{1,4}\s*\))*)/gi;

/** Cap 236 · Cap. 128 */
const CHAPTER = /\bCap\.?\s*(\d{1,3}[A-Z]?)\b/gi;

/** paragraph 4 of Schedule 1 · Schedule 2 · the Second Schedule */
const SCHEDULE =
  /\b(?:para(?:graph)?\.?\s*(\d{1,3})\s+of\s+)?(?:the\s+)?(?:(First|Second|Third|Fourth|Fifth|Sixth|Seventh|Eighth|Ninth|Tenth|\d{1,2})\s+Schedule|Schedule\s+(\d{1,2}))\b/gi;

/**
 * Fisher v Bell · Attorney General v Salvatori Abuki
 *
 * Highest recall, lowest precision of the family. Capped party lengths, and
 * a confidence low enough that nothing acts on it without corroboration.
 */
// The respondent side must be capitalised too, or "Fisher v Bell applies"
// swallows the verb. Lowercase connectives are allowed mid-name
// ("Attorney General of the Republic"), but a name cannot END on one.
const CASE_NAME =
  /\b([A-Z][\w'’.-]*(?:\s+(?:&|and|of|the|ex\s+parte)?\s*[A-Z][\w'’.-]*){0,6})\s+v(?:s?\.|ersus)?\s+([A-Z][\w'’.-]*(?:\s+(?:(?:&|and|of|the|for)\s+)?[A-Z][\w'’.-]*){0,6})/g;

/**
 * "… of the Penal Code Act", trailing a section reference.
 *
 * The negative lookahead is load-bearing: with a lazy quantifier the suffix
 * alternation stops at the first match, so "Penal Code Act" was being captured
 * as "Penal Code" — a work title that resolves to nothing.
 */
const OF_WORK =
  /^\s*(?:,?\s*Cap\.?\s*\d{1,3}[A-Z]?)?\s*(?:of|under|in|to)\s+(?:the\s+)?([A-Z][A-Za-z0-9()'’,.\- ]{3,70}?(?:Act|Ordinance|Code|Rules|Regulations|Decree|Constitution)(?!\s+(?:Act|Ordinance|Code|Rules|Regulations|Decree)))\b/;

const ORDINALS: Record<string, string> = {
  first: "1", second: "2", third: "3", fourth: "4", fifth: "5",
  sixth: "6", seventh: "7", eighth: "8", ninth: "9", tenth: "10",
};

type Span = [number, number];
const overlaps = (s: Span, taken: Span[]) =>
  taken.some(([a, b]) => s[0] < b && s[1] > a);

/**
 * Extract citations from a passage.
 *
 * `selfWorkTitle` names the document the text came from, so a bare "section
 * 40" resolves against its own Act — by far the most common reference in a
 * statute corpus, and worthless without this context.
 */
export function extractCitations(text: string, selfWorkTitle?: string): ParsedCitation[] {
  const out: ParsedCitation[] = [];
  const taken: Span[] = [];

  const push = (c: ParsedCitation) => {
    out.push(c);
    taken.push(c.span);
  };

  // 1. Docket citations — the most specific case form.
  for (const m of text.matchAll(DOCKET)) {
    const span: Span = [m.index!, m.index! + m[0].length];
    push({
      kind: "case",
      raw: m[0],
      span,
      confidence: 0.9,
      docket: `${m[1]} No. ${m[2]} of ${m[3]}`,
      year: parseInt(m[3], 10),
    });
  }

  // 2. Neutral and old reporter citations.
  for (const m of text.matchAll(NEUTRAL)) {
    const span: Span = [m.index!, m.index! + m[0].length];
    if (overlaps(span, taken)) continue;
    push({
      kind: "case",
      raw: m[0],
      span,
      confidence: 0.9,
      reporter: m[0].trim(),
      year: parseInt(m[1], 10),
    });
  }
  for (const m of text.matchAll(OLD_REPORTER)) {
    const span: Span = [m.index!, m.index! + m[0].length];
    if (overlaps(span, taken)) continue;
    push({
      kind: "case",
      raw: m[0],
      span,
      confidence: 0.85,
      reporter: m[0].trim(),
      year: parseInt(m[1], 10),
    });
  }

  // 3. Articles — in Uganda these almost always mean the Constitution.
  for (const m of text.matchAll(ARTICLE)) {
    const span: Span = [m.index!, m.index! + m[0].length];
    if (overlaps(span, taken)) continue;
    const tail = text.slice(span[1], span[1] + 90);
    const work = OF_WORK.exec(tail);
    push({
      kind: "article",
      raw: m[0],
      span,
      confidence: 0.85,
      article: m[1],
      sub: m[2]?.replace(/\s+/g, "") || undefined,
      workTitle: work ? work[1].trim() : "Constitution of the Republic of Uganda",
    });
  }

  // 4. Sections, with the work they belong to taken from the following text
  //    ("s. 50 of the Penal Code Act") or, failing that, the citing document.
  for (const m of text.matchAll(SECTION)) {
    const span: Span = [m.index!, m.index! + m[0].length];
    if (overlaps(span, taken)) continue;
    const tail = text.slice(span[1], span[1] + 90);
    const work = OF_WORK.exec(tail);
    const capInTail = /^\s*,?\s*Cap\.?\s*(\d{1,3}[A-Z]?)\b/.exec(tail);
    push({
      kind: "section",
      raw: m[0],
      span,
      // A named work is a real cross-reference; a bare section number relying
      // on the citing document is likelier but less certain.
      confidence: work ? 0.85 : 0.6,
      section: m[1],
      sub: m[2]?.replace(/\s+/g, "") || undefined,
      workTitle: work ? work[1].trim() : selfWorkTitle,
      chapter: capInTail ? capInTail[1] : undefined,
    });
  }

  // 5. Schedules.
  for (const m of text.matchAll(SCHEDULE)) {
    const span: Span = [m.index!, m.index! + m[0].length];
    if (overlaps(span, taken)) continue;
    const named = (m[2] ?? "").toLowerCase();
    const schedule = m[3] ?? ORDINALS[named] ?? (named || undefined);
    if (!schedule) continue;
    push({
      kind: "schedule",
      raw: m[0],
      span,
      confidence: 0.7,
      schedule,
      paragraph: m[1],
      workTitle: selfWorkTitle,
    });
  }

  // 6. Bare chapter references.
  for (const m of text.matchAll(CHAPTER)) {
    const span: Span = [m.index!, m.index! + m[0].length];
    if (overlaps(span, taken)) continue;
    push({ kind: "chapter", raw: m[0], span, confidence: 0.8, chapter: m[1] });
  }

  // 7. Bare case names, over whatever is left. Deliberately last and lowest
  //    confidence — this is the pattern that would otherwise match ordinary
  //    prose like "Uganda v" inside a longer sentence.
  for (const m of text.matchAll(CASE_NAME)) {
    const span: Span = [m.index!, m.index! + m[0].length];
    if (overlaps(span, taken)) continue;
    const name = m[0].trim();
    if (name.length > 90) continue;
    // Attach a reporter or docket that follows immediately.
    const tail = text.slice(span[1], span[1] + 70);
    const rep = /^[,\s]*(\[\d{4}\][^,;.]{0,24}|\(\d{4}\)[^,;.]{0,24})/.exec(tail);
    push({
      kind: "case",
      raw: rep ? name + rep[0] : name,
      span: rep ? [span[0], span[1] + rep[0].length] : span,
      confidence: rep ? 0.7 : 0.45,
      caseName: name,
      reporter: rep ? rep[1].trim() : undefined,
    });
  }

  return mergeCaseFragments(out.sort((a, b) => a.span[0] - b.span[0]));
}

/**
 * Fold a case name and its citation into one reference.
 *
 * "Hadley v Baxendale (1854) 9 Exch 341" matches both CASE_NAME and
 * OLD_REPORTER, which would otherwise emit two edges for one authority — and
 * the name-only half is far weaker on its own. Merging keeps the strongest
 * form: a name AND a reporter, which the resolver can corroborate.
 */
function mergeCaseFragments(cites: ParsedCitation[]): ParsedCitation[] {
  const GAP = 40; // chars of "… , ex parte Foo, " tolerated between the two
  const out: ParsedCitation[] = [];
  for (const c of cites) {
    const prev = out[out.length - 1];

    // Drop a case citation wholly inside another. CASE_NAME already absorbs a
    // reporter that trails it, so "Hadley v Baxendale (1854) 9 Exch 341"
    // produces one span covering both plus the bare reporter's span inside it.
    // The wider match strictly dominates.
    if (
      prev &&
      prev.kind === "case" &&
      c.kind === "case" &&
      c.span[0] >= prev.span[0] &&
      c.span[1] <= prev.span[1]
    ) {
      continue;
    }

    const mergeable =
      prev &&
      prev.kind === "case" &&
      c.kind === "case" &&
      c.span[0] - prev.span[1] <= GAP &&
      // One side supplies the name, the other the citation.
      ((prev.caseName && !prev.reporter && !prev.docket && (c.reporter || c.docket)) ||
        (c.caseName && !c.reporter && !c.docket && (prev.reporter || prev.docket)));
    if (!mergeable) {
      out.push(c);
      continue;
    }
    out[out.length - 1] = {
      ...prev,
      caseName: prev.caseName ?? c.caseName,
      reporter: prev.reporter ?? c.reporter,
      docket: prev.docket ?? c.docket,
      year: prev.year ?? c.year,
      span: [prev.span[0], Math.max(prev.span[1], c.span[1])],
      raw: `${prev.raw} ${c.raw}`.replace(/\s+/g, " ").trim(),
      // A name corroborated by a citation is materially stronger than either.
      confidence: Math.min(0.95, Math.max(prev.confidence, c.confidence) + 0.15),
    };
  }
  return out;
}
