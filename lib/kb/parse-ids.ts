// Recover structured addresses from the corpus's existing id and ref strings.
//
// The file corpus stores a legal citation only as prose ("S. 50, Penal Code
// Act, Cap 128"), so nothing could ask "give me section 50 of that Act". These
// parsers rebuild the structure that was always implicit, which is what makes
// the citation graph possible. Pure and individually testable — the migration
// runs them over ~18k rows and any mistake is silent data loss.

export type ParsedStatuteId = {
  slug: string; // 'akn-ug-act-1998-16'
  workUri: string; // '/akn/ug/act/1998/16'
  scheduleNum: number | null;
  sectionNum: string; // '50', '12A'
  splitIndex: number;
};

/**
 * `{frbrSlug}[-sch{n}]-s{num}[-{i}]`, e.g. `akn-ug-act-1963-3-sch1-s2`.
 *
 * The `ord` infix (pre-independence Ordinances) is part of the URI, so
 * `akn-ug-act-ord-1950-12` must map back to `/akn/ug/act/ord/1950/12`. A naive
 * dash→slash replace happens to get this right because every URI segment is
 * dash-joined; the migration asserts that round-trip over all 621 manifest
 * entries rather than trusting it.
 */
const STATUTE_ID =
  /^(akn-ug-act-(?:ord-)?\d{4}-\d+[a-z]?)(?:-sch(\d+))?-s(\d{1,3}[A-Z]?)(?:-(\d+))?$/;

export function parseStatuteId(id: string): ParsedStatuteId | null {
  const m = STATUTE_ID.exec(id);
  if (!m) return null;
  const [, slug, sch, section, split] = m;
  return {
    slug,
    workUri: "/" + slug.replaceAll("-", "/"),
    scheduleNum: sch ? parseInt(sch, 10) : null,
    sectionNum: section,
    splitIndex: split ? parseInt(split, 10) : 0,
  };
}

export const slugToWorkUri = (slug: string) => "/" + slug.replaceAll("-", "/");
export const workUriToSlug = (uri: string) =>
  uri.replace(/^\//, "").replaceAll("/", "-");

export type ConstitutionPart = {
  partKind: "article" | "objective" | "preamble" | "schedule";
  articleNum: string | null;
  subdivision: string | null;
};

const CONS_ART = /^Art\.\s+(\d+[A-Z]?)\s*,/;
const CONS_OBJ = /^([IVXLC]+)\.\s+/;
const CONS_SCH = /^([A-Z]+)\s+SCHEDULE\b/;

/**
 * The Constitution's `ref` has four shapes, not one — the `cons-ug-{i}` id is
 * a sparse array index and carries no meaning, so the ref is the only signal:
 *
 *   Art. 26, Constitution ...                          → article
 *   Preamble, Constitution ...                         → preamble
 *   I. Implementation of objectives, Constitution ...  → objective (Roman)
 *   SEVENTH SCHEDULE. ... (Article 193), Constitution  → schedule
 *
 * A meaningful fraction therefore have no article number at all.
 */
export function parseConstitutionRef(ref: string): ConstitutionPart {
  const art = CONS_ART.exec(ref);
  if (art) return { partKind: "article", articleNum: art[1], subdivision: null };
  if (/^Preamble\b/i.test(ref))
    return { partKind: "preamble", articleNum: null, subdivision: null };
  const sch = CONS_SCH.exec(ref);
  if (sch) return { partKind: "schedule", articleNum: null, subdivision: sch[1] };
  const obj = CONS_OBJ.exec(ref);
  if (obj) return { partKind: "objective", articleNum: null, subdivision: obj[1] };
  return { partKind: "objective", articleNum: null, subdivision: null };
}

export type ParsedCaseRef = {
  caseName: string;
  citation: string;
  court: string | null;
  year: number | null;
};

/**
 * Case refs are `"{name}, {citation}"`, but the name itself contains commas
 * ("Amodu Tijani v Secretary, Southern Nigeria, [1921] 2 AC 399 (PC)"), so the
 * split has to find where the *citation* starts rather than the last comma.
 */
const CASE_TAIL =
  /,\s*(\[\d{4}\].*|\(\d{4}\).*|(?:Constitutional|Civil|Criminal|Election|Consolidated|Misc)\b.*)$/;

export function parseCaseRef(ref: string): ParsedCaseRef {
  const m = CASE_TAIL.exec(ref);
  const caseName = m ? ref.slice(0, m.index) : ref;
  const citation = m ? m[1] : "";

  // The court parenthetical often carries a decision year that differs from
  // the docket year — "(SC Uganda, 2004)" on a 2002 appeal. Split them so the
  // court is a court and the year is a number.
  const paren = /\(([^)]*(?:Uganda|HL|CA|PC|SC|QB|KB|EA|Exch)[^)]*)\)\s*$/.exec(citation);
  let court: string | null = null;
  let decidedYear: number | null = null;
  if (paren) {
    const withYear = /^(.*?),\s*(\d{4})$/.exec(paren[1].trim());
    if (withYear) {
      court = withYear[1].trim();
      decidedYear = parseInt(withYear[2], 10);
    } else {
      court = paren[1].trim();
    }
  }

  // Reporter years are bracketed ("[1966] EA 514", "(1854) 9 Exch 341");
  // docket citations spell it out ("Constitutional Appeal No. 1 of 1998").
  // Four bare digits, not 19xx/20xx — the Commonwealth authorities students
  // cite most (Foss 1843, Hadley 1854, Salomon 1897) are all nineteenth
  // century. The bracket and "of" anchors make this unambiguous.
  const bracketed = /(?:\[|\()(\d{4})(?:\]|\))/.exec(citation);
  const docket = /\bof\s+(\d{4})\b/.exec(citation);
  const year = bracketed
    ? parseInt(bracketed[1], 10)
    : docket
      ? parseInt(docket[1], 10)
      : decidedYear;

  return {
    caseName: caseName.trim(),
    citation: citation.trim(),
    court,
    year,
  };
}

/** `Cap 236` out of `Land Act, Cap 236`. */
export function parseChapter(citation: string | undefined): string | null {
  if (!citation) return null;
  const m = /\bCap\.?\s*(\d{1,3}[A-Z]?)\b/i.exec(citation);
  return m ? m[1] : null;
}
