import Link from "next/link";
import { loadCorpus } from "@/lib/rag/store";
import { corpusCounts, listCases, type CaseSummary } from "@/lib/kb/retrieve";
import { SearchBox } from "@/components/library/SearchBox";

export const dynamic = "force-dynamic";

export default async function Library() {
  // Two indexed queries when the KB is built. The fallback materialises all
  // ~18k chunks to count three numbers and list twelve cases, which is what
  // this page used to do on every request.
  let counts = corpusCounts();
  let cases: CaseSummary[] | null = listCases();
  if (!counts || !cases) {
    const corpus = await loadCorpus();
    counts = corpus.reduce<Record<string, number>>((acc, c) => {
      acc[c.source] = (acc[c.source] ?? 0) + 1;
      return acc;
    }, {});
    cases = corpus
      .filter((c) => c.source === "case")
      .map((c) => ({
        id: c.id,
        caseName: c.title,
        citation: c.ref.replace(`${c.title}, `, ""),
        court: null,
        year: null,
        sectors: c.sectors,
        url: c.url ?? null,
        text: c.text,
        verified: true,
      }));
  }

  return (
    <main className="flex-1 bg-[#0d0b09] px-6 py-16 text-stone-100">
      <div className="mx-auto max-w-3xl">
        <Link href="/dashboard" className="text-sm text-stone-500 hover:text-stone-300">
          ← Chambers
        </Link>
        <h1 className="mt-4 text-3xl font-semibold">Law Library</h1>
        <p className="mt-2 text-stone-400">
          Semantic search over the ingested corpus:{" "}
          {counts.constitution ?? 0} constitutional provisions,{" "}
          {counts.statute ?? 0} statute sections, {counts.case ?? 0} landmark cases.
        </p>

        <div className="mt-8">
          <SearchBox />
        </div>

        <h2 className="mt-14 mb-4 text-xl font-semibold">Landmark cases</h2>
        <div className="space-y-3">
          {cases.map((c) => (
            <div key={c.id} className="rounded-lg border border-stone-800 bg-stone-900/40 p-4">
              <div className="flex flex-wrap items-baseline gap-2">
                <span className="font-medium text-amber-200">{c.caseName}</span>
                {c.citation && <span className="text-xs text-stone-500">{c.citation}</span>}
                {!c.verified && (
                  <span className="rounded-full border border-amber-700/60 px-2 py-0.5 text-[10px] text-amber-500">
                    unconfirmed
                  </span>
                )}
              </div>
              <p className="mt-1.5 text-sm leading-relaxed text-stone-400">{c.text}</p>
              {c.sectors.length > 0 && (
                <div className="mt-2 flex gap-1.5">
                  {c.sectors.map((s) => (
                    <span key={s} className="rounded-full border border-stone-700 px-2 py-0.5 text-[10px] text-stone-500">
                      {s}
                    </span>
                  ))}
                </div>
              )}
            </div>
          ))}
          {cases.length === 0 && (
            <p className="text-sm text-stone-500">
              No cases ingested yet — run <code>npx tsx scripts/ingest-cases.ts</code>.
            </p>
          )}
        </div>

        <p className="mt-12 rounded-lg border border-stone-800 bg-stone-900/40 p-4 text-xs leading-relaxed text-stone-500">
          Sources: Constitution of the Republic of Uganda 1995 (rev. 2017) via the{" "}
          <a href="https://www.constituteproject.org" className="underline">Constitute Project</a>;
          statutes via the <a href="https://laws.africa" className="underline">Laws.Africa</a>{" "}
          Content API (CC-BY-NC-SA, education use); case summaries are original
          study notes on publicly known decisions. Full Ugandan judgment texts on{" "}
          <a href="https://ulii.org" className="underline">ULII</a> — read them there;
          ULII does not permit automated AI ingestion of its judgment pages.
        </p>
      </div>
    </main>
  );
}
