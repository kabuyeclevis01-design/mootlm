"use client";

import { useCallback, useEffect, useState } from "react";
import { useSession, type CitedCase } from "@/lib/store";

type Candidate = {
  documentId: string;
  caseName: string;
  citation: string | null;
  court: string | null;
  year: number | null;
  score: number;
  verified: boolean;
};

/**
 * "Did you mean…" — the fix for what the microphone heard.
 *
 * The typed input is the real mechanism here, not the fuzzy match: a student
 * correcting "Fischer" to "Fisher" themselves is more reliable than any
 * scoring we can do, and it takes them two seconds. Everything else is there
 * to make that correction unnecessary when we already know the answer.
 *
 * Appears WHILE the judge is speaking, so confirming costs no turn time, and
 * never takes focus — counsel must always be able to keep arguing.
 */
export function CaseConfirmBar({ sessionId }: { sessionId: string }) {
  const pending = useSession((s) => s.pendingMention);
  const clearMention = useSession((s) => s.clearMention);
  const addCitedCase = useSession((s) => s.addCitedCase);

  const [typed, setTyped] = useState("");
  const [candidates, setCandidates] = useState<Candidate[]>([]);
  const [researching, setResearching] = useState(false);
  const [message, setMessage] = useState("");

  // Pre-fill with what was actually transcribed — that is the thing being
  // corrected, so it must be visible and editable, not hidden behind a guess.
  useEffect(() => {
    setTyped(pending?.name ?? "");
    setMessage("");
    setCandidates([]);
  }, [pending]);

  useEffect(() => {
    if (!typed.trim()) return setCandidates([]);
    const t = setTimeout(async () => {
      try {
        const res = await fetch(
          `/api/cases/search?q=${encodeURIComponent(typed)}&scope=${encodeURIComponent(sessionId)}`
        );
        const data = await res.json();
        setCandidates(data.candidates ?? []);
      } catch {
        setCandidates([]);
      }
    }, 200);
    return () => clearTimeout(t);
  }, [typed, sessionId]);

  const accept = useCallback(
    (c: CitedCase) => {
      addCitedCase(c);
      clearMention();
    },
    [addCitedCase, clearMention]
  );

  const research = useCallback(async () => {
    if (!typed.trim()) return;
    setResearching(true);
    setMessage("");
    try {
      const res = await fetch("/api/cases/research", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: typed, scope: sessionId, year: pending?.year }),
      });
      const data = await res.json();
      if (data.case) {
        accept({
          documentId: data.case.documentId,
          caseName: data.case.caseName,
          citation: data.case.citation,
          verified: data.case.verified,
        });
      } else {
        setMessage(data.message ?? "Nothing found for that name.");
      }
    } catch {
      setMessage("Lookup failed.");
    } finally {
      setResearching(false);
    }
  }, [typed, sessionId, pending, accept]);

  if (!pending) return null;

  return (
    <div className="pointer-events-auto w-full max-w-xl rounded-lg border border-sky-900/60 bg-stone-950/90 p-3 shadow-lg backdrop-blur">
      <div className="flex items-baseline justify-between gap-2">
        <p className="text-xs text-stone-400">
          You cited <span className="text-sky-300">“{pending.raw}”</span> — which authority?
        </p>
        <button
          onClick={clearMention}
          className="shrink-0 text-xs text-stone-600 hover:text-stone-400"
        >
          dismiss
        </button>
      </div>

      <input
        value={typed}
        onChange={(e) => setTyped(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && candidates[0]) accept(toCited(candidates[0]));
          if (e.key === "Escape") clearMention();
        }}
        placeholder="Type the case name"
        className="mt-2 w-full rounded border border-stone-700 bg-stone-900 px-2.5 py-1.5 text-sm outline-none focus:border-sky-600"
      />

      {candidates.length > 0 && (
        <ul className="mt-2 space-y-1">
          {candidates.slice(0, 3).map((c) => (
            <li key={c.documentId}>
              <button
                onClick={() => accept(toCited(c))}
                className="w-full rounded px-2 py-1 text-left text-xs hover:bg-stone-800/70"
              >
                <span className="text-stone-200">{c.caseName}</span>
                {c.citation && <span className="ml-1.5 text-stone-500">{c.citation}</span>}
                {!c.verified && <span className="ml-1.5 text-amber-500">unconfirmed</span>}
              </button>
            </li>
          ))}
        </ul>
      )}

      {message && <p className="mt-2 text-xs text-amber-400/90">{message}</p>}

      <div className="mt-2 flex items-center gap-2">
        <button
          onClick={research}
          disabled={researching || !typed.trim()}
          className="rounded border border-stone-700 px-2.5 py-1 text-xs text-stone-300 hover:border-sky-700 disabled:opacity-40"
        >
          {researching ? "Looking it up…" : "Not listed — look it up"}
        </button>
        <span className="text-[10px] text-stone-600">
          Anything looked up is marked unconfirmed until you verify it.
        </span>
      </div>
    </div>
  );
}

function toCited(c: Candidate): CitedCase {
  return {
    documentId: c.documentId,
    caseName: c.caseName,
    citation: c.citation,
    verified: c.verified,
  };
}
