// Authorities counsel has expressly put before the court.
//
// These are not retrieval results — the student named them — so they lead the
// bundle regardless of similarity. The important part is what happens to the
// unverified ones: the judge is told plainly that the record does not confirm
// them, and instructed to press counsel for the citation rather than reason
// from a holding that may not exist. A moot trainer that accepts an invented
// authority teaches the single worst habit an advocate can have.

import { getDb } from "./db";

export type CitedCaseChunk = {
  documentId: string;
  chunkId: string;
  caseName: string;
  citation: string | null;
  ref: string;
  text: string;
  verified: boolean;
};

export function loadCitedCases(documentIds: string[]): CitedCaseChunk[] {
  const db = getDb();
  if (!db || documentIds.length === 0) return [];
  const placeholders = documentIds.map(() => "?").join(",");
  const rows = db
    .prepare(
      `SELECT d.id AS documentId, d.case_name, d.reporter, d.verified,
              c.id AS chunkId, c.ref, c.text
       FROM documents d
       JOIN chunks c ON c.document_id = d.id
       WHERE d.id IN (${placeholders})
       GROUP BY d.id
       ORDER BY c.ordinal`
    )
    .all(...documentIds) as Record<string, unknown>[];
  return rows.map((r) => ({
    documentId: r.documentId as string,
    chunkId: r.chunkId as string,
    caseName: (r.case_name as string) ?? "",
    citation: (r.reporter as string) ?? null,
    ref: (r.ref as string) ?? "",
    text: (r.text as string) ?? "",
    verified: Boolean(r.verified),
  }));
}

export function formatCitedCases(cases: CitedCaseChunk[]): string {
  if (cases.length === 0) return "";
  const confirmed = cases.filter((c) => c.verified);
  const unconfirmed = cases.filter((c) => !c.verified);

  let out = "\n\nAuthorities counsel has expressly relied on in argument:\n";
  for (const c of confirmed) {
    out += `- ${c.ref} — ${c.text.slice(0, 500)}\n`;
  }

  if (unconfirmed.length > 0) {
    out +=
      "\nCounsel has also cited the following, which the court's record does NOT confirm — " +
      "they were supplied by counsel or by unverified research:\n";
    for (const c of unconfirmed) {
      out += `- ${c.caseName}${c.citation ? `, ${c.citation}` : ""} — ${c.text.slice(0, 400)}\n`;
    }
    out +=
      "Do NOT treat these as settled law and do not state their holdings as established. " +
      "It is proper, and expected, to put it to counsel directly: " +
      '"I do not have that authority before me, Counsel — what is your citation?", ' +
      "or to ask what the case decided and test whether it supports the proposition. " +
      "Pressing counsel on an unconfirmed citation is correct judicial practice; " +
      "accepting it is not.\n";
  }
  return out;
}
