// Find a case the student named but the knowledge base does not hold.
//
// The ladder is ordered by cost and by trust, and it never skips a rung:
//
//   1. the knowledge base            free, and the only VERIFIED answer
//   2. rate gate                     refuse rather than queue
//   3. robots gate                   the compliance boundary, not a formality
//   4. one permitted fetch           a single case, because a student asked
//   5. what the model recalls        stored unverified, always with links out
//
// Nothing here is ever written into data/corpus/ — the repo-shipped corpus
// stays exactly what was lawfully ingested. Researched cases live in the local
// KB, scoped to the session, flagged unverified, and the judge is told so.

import { chat } from "../llm/provider";
import { openDb, toBlob, vecKey } from "./db";
import { embed } from "../rag/embeddings";
import { bestCase, invalidateCaseIndex, type CaseCandidate } from "./case-index";
import { isAllowed } from "./robots";
import { takeToken } from "./rate-limit";
import { extractCitations } from "./citations";
import { ResolverIndex, resolveCitation } from "./resolve";

export type ResearchedCase = {
  documentId: string;
  caseName: string;
  citation: string | null;
  court: string | null;
  year: number | null;
  summary: string;
  verified: boolean;
  provenance: { via: string; model?: string; provider?: string; confidence?: number; at: string };
  links: { label: string; url: string }[];
};

export type ResearchResult = {
  status: "kb" | "researched" | "not-found" | "blocked";
  case?: ResearchedCase;
  candidates?: CaseCandidate[];
  message?: string;
};

/** Always offered, whatever the outcome. Linking out is the product promise. */
function linksFor(name: string): { label: string; url: string }[] {
  const q = encodeURIComponent(name);
  return [
    { label: "Search ULII", url: `https://ulii.org/search/?q=${q}` },
    { label: "Search AfricanLII", url: `https://africanlii.org/search/?q=${q}` },
    { label: "Search BAILII", url: `https://www.bailii.org/cgi-bin/lucy_search_1.cgi?query=${q}` },
  ];
}

type Recalled = {
  known: boolean;
  caseName?: string;
  citation?: string;
  court?: string;
  year?: number;
  principle?: string;
  confidence?: number;
  uncertain?: string[];
};

/**
 * Ask the model what it knows, with a prompt built to surface doubt.
 *
 * The failure mode this guards against is the one that matters most in a moot
 * trainer: a confidently invented citation. So the schema makes "I am not
 * sure" a first-class answer, and anything it returns is stored unverified.
 */
async function recall(name: string, hint?: { year?: number; reporter?: string }) {
  const result = await chat(
    [
      {
        role: "system",
        content: `You are a legal research assistant for a Ugandan moot court trainer. The student has cited a case. Reply ONLY with JSON:
{
  "known": <true only if you are confident this is a real, correctly-named case>,
  "caseName": "<the full case name as properly cited>",
  "citation": "<law report or docket citation, e.g. '[1961] 1 QB 394' or 'Constitutional Appeal No. 2 of 2002'>",
  "court": "<deciding court>",
  "year": <year decided>,
  "principle": "<2-3 sentences: the ratio, and what counsel would cite it for>",
  "confidence": <0-1>,
  "uncertain": ["<anything you are unsure of — the exact citation, the year, whether this is the right case>"]
}
Rules that override everything else:
- If you are not confident the citation is EXACTLY right, set "known": false and leave "citation" empty. A missing citation is useful; a wrong one is harmful — the student may cite it to a real court.
- Never invent a case name, a report series, a docket number or a year.
- If you think the student may have misheard or misremembered the name, say so in "uncertain".`,
      },
      {
        role: "user",
        content: `Case: ${name}${hint?.year ? `\nYear mentioned: ${hint.year}` : ""}${
          hint?.reporter ? `\nCitation mentioned: ${hint.reporter}` : ""
        }`,
      },
    ],
    { temperature: 0.1, maxTokens: 400, jsonMode: true, timeoutMs: 20_000 }
  );
  const raw = result.content.replace(/^```(?:json)?\s*|\s*```$/g, "").trim();
  return { parsed: JSON.parse(raw) as Recalled, provider: result.provider, model: result.model };
}

/** Persist a researched case, scoped to the session, flagged unverified. */
async function persist(
  c: Omit<ResearchedCase, "documentId" | "links">,
  scope: string | null
): Promise<string> {
  const documentId = `res-${Buffer.from(c.caseName.toLowerCase()).toString("hex").slice(0, 16)}`;
  const [vec] = await embed([`${c.caseName}. ${c.citation ?? ""} ${c.summary}`]);

  const db = openDb({ write: true });
  try {
    const index = new ResolverIndex(db);
    db.transaction(() => {
      db.prepare(
        `INSERT INTO documents
          (id, doc_type, title, citation, case_name, case_year, court, reporter,
           sectors, source_kind, verified, owner_scope, provenance)
         VALUES (?, 'case', ?, ?, ?, ?, ?, ?, '[]', 'research', 0, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           citation = excluded.citation, provenance = excluded.provenance`
      ).run(
        documentId,
        c.caseName,
        c.citation,
        c.caseName,
        c.year,
        c.court,
        c.citation,
        scope,
        JSON.stringify(c.provenance)
      );

      const chunkId = `${documentId}-c0`;
      const row = db
        .prepare(
          `INSERT INTO chunks
            (id, document_id, ordinal, source, ref, title, text, part_kind, sectors, verified)
           VALUES (?, ?, 0, 'case', ?, ?, ?, 'headnote', '[]', 0)
           ON CONFLICT(id) DO UPDATE SET text = excluded.text
           RETURNING rowid_pk`
        )
        .get(
          chunkId,
          documentId,
          [c.caseName, c.citation].filter(Boolean).join(", "),
          c.caseName,
          c.summary
        ) as { rowid_pk: number } | undefined;

      if (row) {
        db.prepare("DELETE FROM vec_chunks WHERE chunk_rowid = ?").run(vecKey(row.rowid_pk));
        db.prepare("INSERT INTO vec_chunks(chunk_rowid, embedding) VALUES (?, ?)").run(
          vecKey(row.rowid_pk),
          toBlob(new Float32Array(vec))
        );
        // Join the graph like anything else — a researched case that mentions
        // Article 29 should still connect to Article 29.
        const insCite = db.prepare(
          `INSERT INTO citations
            (src_chunk_id, src_document_id, raw_text, cite_kind, parsed,
             dst_document_id, dst_chunk_id, edge_type, confidence, resolver)
           VALUES (?, ?, ?, ?, ?, ?, ?, 'interprets', ?, ?)
           ON CONFLICT DO NOTHING`
        );
        for (const cite of extractCitations(c.summary, c.caseName)) {
          const res = resolveCitation(db, index, cite, { fromDocumentId: documentId });
          insCite.run(
            chunkId,
            documentId,
            cite.raw.slice(0, 200),
            cite.kind,
            JSON.stringify(cite),
            res.documentId ?? null,
            res.chunkId ?? null,
            res.confidence,
            res.resolver
          );
        }
      }
    })();
  } finally {
    db.close();
  }
  invalidateCaseIndex();
  return documentId;
}

export async function researchCase(
  q: { name: string; reporter?: string; year?: number },
  opts: { scope: string | null; allowFetch?: boolean } = { scope: null }
): Promise<ResearchResult> {
  const name = q.name.trim();
  if (!name) return { status: "not-found", message: "No case name given" };

  // 1. The knowledge base. The only verified answer, and free.
  const hit = bestCase({ name, reporter: q.reporter, year: q.year, scope: opts.scope });
  if (hit) {
    return {
      status: "kb",
      case: {
        documentId: hit.documentId,
        caseName: hit.caseName,
        citation: hit.citation,
        court: hit.court,
        year: hit.year,
        summary: "",
        verified: hit.verified,
        provenance: { via: "knowledge-base", at: new Date().toISOString() },
        links: linksFor(hit.caseName),
      },
    };
  }

  // 2-4. An outbound fetch is possible in principle, but every Ugandan case
  // source we know of forbids it (see lib/kb/robots.ts and the fixtures in
  // scripts/test-robots-gate.ts), so this stays off unless a caller explicitly
  // opts in AND the origin permits it. In practice the ladder falls to step 5.
  if (opts.allowFetch) {
    const target = `https://africanlii.org/search/?q=${encodeURIComponent(name)}`;
    const origin = new URL(target).origin;
    const rate = takeToken(origin);
    if (!rate.ok) {
      return { status: "blocked", message: rate.reason, candidates: [] };
    }
    const verdict = await isAllowed(target);
    if (!verdict.allowed) {
      console.info(`research: not fetching ${origin} — ${verdict.reason}`);
    }
    // Deliberately no fetch-and-scrape implementation here. Adding one would
    // need an origin that actually permits it; until then the honest path is
    // step 5 plus links the student follows themselves.
  }

  // 5. What the model recalls — stored unverified, always with links out.
  try {
    const { parsed, provider, model } = await recall(name, q);
    if (!parsed.known || !parsed.caseName) {
      // The model's "uncertain" list is almost always bare field names
      // ("citation", "year", "whether this is a real case") — accurate for the
      // schema, meaningless to a student mid-argument. The plain sentence says
      // everything they can act on, so the list is dropped rather than
      // filtered: there is no reliable way to tell prose from a field list.
      return {
        status: "not-found",
        message:
          `I could not confirm "${name}" as a reported case. Check the name — ` +
          `speech recognition often mishears party names — or search the links below.`,
        candidates: [],
      };
    }
    const summary =
      (parsed.principle ?? "").trim() ||
      "No summary available — verify this authority before relying on it.";
    const researched: Omit<ResearchedCase, "documentId" | "links"> = {
      caseName: parsed.caseName,
      citation: parsed.citation?.trim() || null,
      court: parsed.court ?? null,
      year: parsed.year ?? q.year ?? null,
      summary,
      verified: false,
      provenance: {
        via: "llm-recall",
        model,
        provider,
        confidence: parsed.confidence,
        at: new Date().toISOString(),
      },
    };
    const documentId = await persist(researched, opts.scope);
    return {
      status: "researched",
      case: { ...researched, documentId, links: linksFor(parsed.caseName) },
      message: parsed.uncertain?.length ? parsed.uncertain.join(" ") : undefined,
    };
  } catch (err) {
    return {
      status: "not-found",
      message: err instanceof Error ? err.message : "Research failed",
    };
  }
}
