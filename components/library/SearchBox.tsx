"use client";

import { useState } from "react";

type Result = {
  id: string;
  source: string;
  ref: string;
  title: string;
  text: string;
  url?: string;
};

const SOURCE_LABEL: Record<string, string> = {
  constitution: "Constitution",
  statute: "Statute",
  case: "Case",
};

export function SearchBox() {
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<Result[] | null>(null);
  const [loading, setLoading] = useState(false);

  async function search() {
    if (!query.trim()) return;
    setLoading(true);
    try {
      const res = await fetch("/api/search", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ query }),
      });
      const data = await res.json();
      setResults(data.results ?? []);
    } finally {
      setLoading(false);
    }
  }

  return (
    <div>
      <div className="flex gap-2">
        <input
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => e.key === "Enter" && search()}
          placeholder="Search the law… e.g. compulsory land acquisition"
          className="flex-1 rounded-lg border border-stone-700 bg-stone-900 px-4 py-3 text-sm outline-none focus:border-amber-600"
        />
        <button
          onClick={search}
          disabled={loading || !query.trim()}
          className="rounded-lg bg-amber-500 px-5 py-3 text-sm font-medium text-stone-950 hover:bg-amber-400 disabled:opacity-40"
        >
          {loading ? "Searching…" : "Search"}
        </button>
      </div>

      {results && (
        <div className="mt-6 space-y-3">
          {results.length === 0 && (
            <p className="text-sm text-stone-500">No matches in the corpus.</p>
          )}
          {results.map((r) => (
            <div key={r.id} className="rounded-lg border border-stone-800 bg-stone-900/40 p-4">
              <div className="flex items-center gap-2">
                <span className="rounded-full border border-amber-800/60 px-2 py-0.5 text-[10px] uppercase tracking-wider text-amber-500">
                  {SOURCE_LABEL[r.source] ?? r.source}
                </span>
                <span className="text-sm font-medium text-amber-200">{r.ref}</span>
              </div>
              <p className="mt-2 text-sm leading-relaxed text-stone-400">
                {r.text.slice(0, 400)}
                {r.text.length > 400 ? "…" : ""}
              </p>
              {r.url && (
                <a
                  href={r.url}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="mt-2 inline-block text-xs text-stone-500 underline hover:text-stone-300"
                >
                  source ↗
                </a>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
