// Fixtures for the citation extractor.
//
// Every string here is either taken from the corpus or is a form a Ugandan
// moot student would actually use. These regexes are the difference between a
// citation graph and a pile of noise, so they get a test rather than a
// once-over — and duplicates are failures too, since each one becomes a
// separate edge.
//
// Run: npx tsx scripts/test-citations.ts

import { extractCitations, type ParsedCitation } from "../lib/kb/citations";

type Fixture = { text: string; self?: string; want: string[] };

const FIXTURES: Fixture[] = [
  // --- sections
  {
    text: "struck down s. 50 of the Penal Code Act as an unjustifiable limitation",
    want: ["section:50:Penal Code Act"],
  },
  {
    text: "contrary to section 12(3) of the Companies Act",
    want: ["section:12(3):Companies Act"],
  },
  { text: "subject to section 40 of this Act", self: "Land Act", want: ["section:40:Land Act"] },
  { text: "as provided in ss. 3 and 4", self: "Land Act", want: ["section:3:Land Act"] },

  // --- articles
  {
    text: "Article 29 guarantees freedom of expression, subject to Article 43.",
    want: ["article:29", "article:43"],
  },
  { text: "contrary to Article 28(3)(a) of the Constitution", want: ["article:28(3)(a)"] },
  { text: "art. 26 protects property rights", want: ["article:26"] },

  // --- chapters and schedules
  { text: "the Land Act, Cap 236, provides otherwise", want: ["chapter:236"] },
  { text: "paragraph 4 of Schedule 1 applies", self: "Companies Act", want: ["schedule:1:4"] },
  { text: "set out in the Second Schedule", self: "Companies Act", want: ["schedule:2"] },

  // --- cases
  {
    text: "Uganda v Commissioner of Prisons, ex parte Matovu, [1966] EA 514",
    want: ["case:[1966] EA 514"],
  },
  { text: "as held in Hadley v Baxendale (1854) 9 Exch 341", want: ["case:(1854) 9 Exch 341"] },
  {
    text: "Constitutional Appeal No. 1 of 1998 settled the point",
    want: ["case:Constitutional Appeal No. 1 of 1998"],
  },
  {
    text: "Consolidated Constitutional Appeal No. 2 of 2018",
    want: ["case:Consolidated Constitutional Appeal No. 2 of 2018"],
  },
  { text: "the principle in Fisher v Bell applies", want: ["case:Fisher v Bell"] },
  { text: "following Salomon v A Salomon & Co Ltd", want: ["case:Salomon v A Salomon & Co Ltd"] },

  // --- must NOT fire
  { text: "no citations here at all, merely prose about land", want: [] },
  { text: "the government acquired the land for a road", want: [] },
];

function label(c: ParsedCitation): string {
  switch (c.kind) {
    case "section":
      return `section:${c.section}${c.sub ?? ""}${c.workTitle ? ":" + c.workTitle : ""}`;
    case "article":
      return `article:${c.article}${c.sub ?? ""}`;
    case "chapter":
      return `chapter:${c.chapter}`;
    case "schedule":
      return `schedule:${c.schedule}${c.paragraph ? ":" + c.paragraph : ""}`;
    default:
      return `case:${c.docket ?? c.reporter ?? c.caseName}`;
  }
}

let failed = 0;
for (const f of FIXTURES) {
  const got = extractCitations(f.text, f.self).map(label);
  const missing = f.want.filter((w) => !got.includes(w));
  const dupes = got.filter((g, i) => got.indexOf(g) !== i);
  const unexpected = f.want.length === 0 && got.length > 0;

  if (missing.length || dupes.length || unexpected) {
    failed++;
    console.log(`FAIL ${JSON.stringify(f.text.slice(0, 60))}`);
    console.log(`       got:      ${JSON.stringify(got)}`);
    if (missing.length) console.log(`       missing:  ${JSON.stringify(missing)}`);
    if (dupes.length) console.log(`       dupes:    ${JSON.stringify(dupes)}`);
    if (unexpected) console.log(`       expected no citations`);
  } else {
    console.log(`ok   ${f.text.slice(0, 58).padEnd(60)} ${JSON.stringify(got)}`);
  }
}

console.log(
  failed === 0
    ? `\nall ${FIXTURES.length} citation fixtures pass`
    : `\n${failed}/${FIXTURES.length} FAILED`
);
process.exit(failed ? 1 : 0);
