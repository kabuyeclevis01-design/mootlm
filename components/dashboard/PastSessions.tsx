"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { listSessions, type SavedSession } from "@/lib/history";
import { averageScore } from "@/lib/coach/types";
import { getSector } from "@/lib/sectors";

export function PastSessions() {
  const [sessions, setSessions] = useState<SavedSession[]>([]);

  useEffect(() => {
    setSessions(listSessions());
  }, []);

  if (sessions.length === 0) return null;

  return (
    <section className="mt-14">
      <h2 className="mb-4 text-xl font-semibold">Past sessions</h2>
      <div className="space-y-2">
        {sessions.slice(0, 8).map((s) => {
          const sector = getSector(s.sectorId);
          const avg = s.debrief ? averageScore(s.debrief.overall) : null;
          return (
            <Link
              key={s.id}
              // Past sessions are a record, not a resumable state — send
              // counsel to the review, which is where the learning is.
              href={`/session/${s.id}/review`}
              className="flex items-center justify-between rounded-lg border border-stone-800 bg-stone-900/30 px-4 py-3 transition hover:border-amber-600/60"
            >
              <div className="min-w-0">
                <div className="flex items-center gap-2">
                  <p className="truncate text-sm font-medium">
                    {sector?.emoji} {s.problemTitle ?? sector?.name ?? "Moot session"}
                  </p>
                  <span
                    className={`rounded-full px-2 py-0.5 text-[10px] font-medium border ${
                      s.difficulty === "easy"
                        ? "border-emerald-700/60 bg-emerald-950/40 text-emerald-300"
                        : s.difficulty === "supreme"
                        ? "border-rose-700/60 bg-rose-950/40 text-rose-300"
                        : "border-amber-700/60 bg-amber-950/40 text-amber-300"
                    }`}
                  >
                    {s.difficulty === "easy"
                      ? "🟢 Easy"
                      : s.difficulty === "supreme"
                      ? "🔥 Supreme"
                      : "🟡 Moderate"}
                  </span>
                </div>
                <p className="text-xs text-stone-500">
                  {new Date(s.updatedAt).toLocaleString()} ·{" "}
                  {s.transcript.length} exchanges
                  {!s.debrief && " · not yet reviewed"}
                </p>
              </div>
              {avg !== null && (
                <span className="ml-4 shrink-0 rounded-full border border-amber-800/60 px-2.5 py-1 text-xs tabular-nums text-amber-400">
                  {avg}
                </span>
              )}
            </Link>
          );
        })}
      </div>
    </section>
  );
}
