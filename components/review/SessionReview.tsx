"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { getSession, saveDebrief, type SavedSession } from "@/lib/history";
import { averageScore, SCORE_LABELS, type Debrief, type Scores } from "@/lib/coach/types";
import { getSector } from "@/lib/sectors";
import { ScoreBar } from "./ScoreBar";

type Phase = "loading" | "missing" | "building" | "ready" | "failed";

export function SessionReview({ sessionId }: { sessionId: string }) {
  const [session, setSession] = useState<SavedSession | null>(null);
  const [debrief, setDebrief] = useState<Debrief | null>(null);
  const [phase, setPhase] = useState<Phase>("loading");
  const [error, setError] = useState("");

  const build = useCallback(
    async (s: SavedSession) => {
      setPhase("building");
      setError("");
      try {
        const res = await fetch("/api/debrief", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            sectorId: s.sectorId,
            problem: s.problem ?? undefined,
            transcript: s.transcript,
          }),
        });
        const data = await res.json();
        if (!res.ok || !data.debrief) throw new Error(data.error ?? "Review failed");
        setDebrief(data.debrief);
        saveDebrief(s.id, data.debrief);
        setPhase("ready");
      } catch (err) {
        setError(err instanceof Error ? err.message : "Review failed");
        setPhase("failed");
      }
    },
    []
  );

  useEffect(() => {
    const s = getSession(sessionId);
    if (!s) {
      setPhase("missing");
      return;
    }
    setSession(s);
    if (s.debrief) {
      setDebrief(s.debrief);
      setPhase("ready");
    } else if (s.transcript.some((t) => t.speaker === "counsel")) {
      void build(s);
    } else {
      setPhase("missing");
    }
  }, [sessionId, build]);

  const sector = session ? getSector(session.sectorId) : undefined;

  if (phase === "loading") {
    return <Shell>{null}</Shell>;
  }

  if (phase === "missing") {
    return (
      <Shell>
        <h1 className="mt-4 text-3xl font-semibold">Nothing on the record</h1>
        <p className="mt-2 text-stone-400">
          This session has no submissions to review — or it was argued on another device.
          Sessions are stored in this browser only.
        </p>
        <Link
          href="/dashboard"
          className="mt-8 inline-block rounded-lg bg-amber-500 px-5 py-3 text-sm font-medium text-stone-950 hover:bg-amber-400"
        >
          Back to Chambers
        </Link>
      </Shell>
    );
  }

  return (
    <Shell>
      <div className="mt-4 flex flex-wrap items-end justify-between gap-4">
        <div>
          <div className="flex items-center gap-2 text-sm text-stone-500">
            <span>{sector?.emoji} {sector?.name} · {session?.transcript.length ?? 0} exchanges</span>
            <span
              className={`rounded-full px-2 py-0.5 text-xs font-medium border ${
                session?.difficulty === "easy"
                  ? "border-emerald-700/60 bg-emerald-950/40 text-emerald-300"
                  : session?.difficulty === "supreme"
                  ? "border-rose-700/60 bg-rose-950/40 text-rose-300"
                  : "border-amber-700/60 bg-amber-950/40 text-amber-300"
              }`}
            >
              {session?.difficulty === "easy"
                ? "🟢 Easy"
                : session?.difficulty === "supreme"
                ? "🔥 Supreme"
                : "🟡 Moderate"}
            </span>
          </div>
          <h1 className="mt-1 text-3xl font-semibold">
            {session?.problemTitle ?? "Session review"}
          </h1>
        </div>
        {debrief && (
          <div className="text-right">
            <div className="text-4xl font-semibold tabular-nums text-amber-400">
              {averageScore(debrief.overall)}
            </div>
            <p className="text-xs text-stone-500">overall</p>
          </div>
        )}
      </div>

      {phase === "building" && (
        <div className="mt-10 rounded-lg border border-stone-800 bg-stone-900/40 p-6">
          <p className="text-sm text-stone-300">The court is considering your performance…</p>
          <p className="mt-1 text-xs text-stone-500">
            Each submission is being reviewed against only what you knew at the time.
          </p>
        </div>
      )}

      {phase === "failed" && (
        <div className="mt-10 rounded-lg border border-red-900/50 bg-red-950/20 p-6">
          <p className="text-sm text-red-200">{error}</p>
          <button
            onClick={() => session && build(session)}
            className="mt-3 rounded-md border border-stone-700 px-3 py-1.5 text-sm hover:border-stone-500"
          >
            Try again
          </button>
        </div>
      )}

      {debrief && (
        <>
          {debrief.verdict && (
            <div
              className={`mt-10 rounded-lg border p-6 ${
                session?.problem?.side === debrief.verdict.winner
                  ? "border-emerald-900/50 bg-emerald-950/20"
                  : "border-rose-900/50 bg-rose-950/20"
              }`}
            >
              <div className="flex items-start gap-4">
                <span className="text-4xl mt-1">
                  {session?.problem?.side === debrief.verdict.winner ? "🏆" : "⚖️"}
                </span>
                <div>
                  <h2
                    className={`text-lg font-bold uppercase tracking-wider ${
                      session?.problem?.side === debrief.verdict.winner
                        ? "text-emerald-400"
                        : "text-rose-400"
                    }`}
                  >
                    {session?.problem?.side === debrief.verdict.winner ? "You Won" : "You Lost"} — {debrief.verdict.outcome}
                  </h2>
                  <p className="mt-2 text-sm leading-relaxed text-stone-300">
                    {debrief.verdict.reason}
                  </p>
                </div>
              </div>
            </div>
          )}

          <section className={`grid gap-6 sm:grid-cols-2 ${debrief.verdict ? "mt-6" : "mt-10"}`}>
            <div className="rounded-lg border border-stone-800 bg-stone-900/40 p-5">
              <h2 className="mb-3 text-xs font-semibold uppercase tracking-wider text-amber-500">
                Overall
              </h2>
              <div className="space-y-3">
                {(Object.keys(SCORE_LABELS) as (keyof Scores)[]).map((k) => (
                  <ScoreBar key={k} label={SCORE_LABELS[k]} value={debrief.overall[k]} />
                ))}
              </div>
            </div>
            <div className="rounded-lg border border-amber-900/40 bg-amber-950/20 p-5">
              <h2 className="mb-3 text-xs font-semibold uppercase tracking-wider text-amber-500">
                How the argument ran
              </h2>
              <p className="text-sm leading-relaxed text-stone-200">{debrief.arc}</p>
            </div>
          </section>

          <h2 className="mt-14 mb-2 text-xl font-semibold">Exchange by exchange</h2>
          <p className="mb-6 text-sm text-stone-500">
            What you said, beside what could have been said at that same moment.
          </p>

          <div className="space-y-6">
            {debrief.exchanges.map((ex, n) => (
              <article
                key={ex.turnIndex}
                className="rounded-xl border border-stone-800 bg-stone-900/30 p-5"
              >
                <div className="mb-4 flex items-center justify-between">
                  <span className="text-xs font-semibold uppercase tracking-wider text-stone-500">
                    Submission {n + 1}
                  </span>
                  <span className="rounded-full border border-stone-700 px-2.5 py-0.5 text-xs tabular-nums text-stone-400">
                    {averageScore(ex.scores)}
                  </span>
                </div>

                {ex.inResponseTo && (
                  <div className="mb-4 border-l-2 border-amber-800/60 pl-3">
                    <p className="text-[11px] font-semibold uppercase tracking-wider text-amber-600">
                      The Court asked
                    </p>
                    <p className="mt-1 text-sm italic leading-relaxed text-stone-400">
                      {ex.inResponseTo}
                    </p>
                  </div>
                )}

                <div className="grid gap-4 md:grid-cols-2">
                  <div className="rounded-lg border border-sky-900/40 bg-sky-950/10 p-3">
                    <p className="text-[11px] font-semibold uppercase tracking-wider text-sky-400">
                      What you said
                    </p>
                    <p className="mt-1.5 text-sm leading-relaxed text-stone-300">{ex.said}</p>
                  </div>
                  <div className="rounded-lg border border-emerald-900/40 bg-emerald-950/10 p-3">
                    <p className="text-[11px] font-semibold uppercase tracking-wider text-emerald-400">
                      What could have been said
                    </p>
                    <p className="mt-1.5 text-sm leading-relaxed text-stone-200">
                      {ex.couldHaveSaid}
                    </p>
                  </div>
                </div>

                {ex.why && (
                  <p className="mt-4 text-sm leading-relaxed text-stone-400">
                    <span className="font-medium text-amber-400">Why: </span>
                    {ex.why}
                  </p>
                )}

                <div className="mt-4 grid grid-cols-2 gap-x-6 gap-y-2 sm:grid-cols-4">
                  {(Object.keys(SCORE_LABELS) as (keyof Scores)[]).map((k) => (
                    <ScoreBar key={k} label={SCORE_LABELS[k]} value={ex.scores[k]} compact />
                  ))}
                </div>
              </article>
            ))}
          </div>

          <div className="mt-12 flex flex-wrap gap-3">
            <Link
              href={`/session/new?sector=${session?.sectorId ?? "constitutional"}`}
              className="rounded-lg bg-amber-500 px-5 py-3 text-sm font-medium text-stone-950 hover:bg-amber-400"
            >
              Argue it again
            </Link>
            <Link
              href={`/study?sector=${session?.sectorId ?? ""}`}
              className="rounded-lg border border-stone-700 px-5 py-3 text-sm hover:border-stone-500"
            >
              Study this area
            </Link>
            <button
              onClick={() => session && build(session)}
              className="rounded-lg border border-stone-800 px-5 py-3 text-sm text-stone-400 hover:border-stone-600"
            >
              Re-run the review
            </button>
          </div>
        </>
      )}
    </Shell>
  );
}

function Shell({ children }: { children: React.ReactNode }) {
  return (
    <main className="flex-1 bg-[#0d0b09] px-6 py-16 text-stone-100">
      <div className="mx-auto max-w-4xl">
        <Link href="/dashboard" className="text-sm text-stone-500 hover:text-stone-300">
          ← Chambers
        </Link>
        {children}
      </div>
    </main>
  );
}
