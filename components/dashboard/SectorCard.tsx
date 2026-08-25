"use client";

import { useState } from "react";
import Link from "next/link";
import type { LawSector } from "@/lib/sectors";
import type { SessionDifficulty } from "@/lib/llm/judge";

export function SectorCard({
  sector,
  isSelected,
}: {
  sector: LawSector;
  isSelected?: boolean;
}) {
  const [difficulty, setDifficulty] = useState<SessionDifficulty>("moderate");

  const difficulties: { id: SessionDifficulty; label: string; icon: string; desc: string }[] = [
    { id: "easy", label: "Easy", icon: "🟢", desc: "Gentle bench, guiding hints, core principles" },
    { id: "moderate", label: "Moderate", icon: "🟡", desc: "Standard Court of Appeal bench rigor" },
    { id: "supreme", label: "Supreme", icon: "🔥", desc: "Relentless Supreme Court cross-examination" },
  ];

  return (
    <div
      className={`flex flex-col justify-between rounded-xl border p-5 transition ${
        isSelected
          ? "border-amber-500 bg-amber-950/20"
          : "border-stone-800 bg-stone-900/30"
      }`}
    >
      <div>
        <div className="mb-2 text-2xl">{sector.emoji}</div>
        <h3 className="font-medium">{sector.name}</h3>
        <p className="mt-1 text-sm text-stone-500">{sector.description}</p>
        <p className="mt-2 text-xs text-stone-600">
          {sector.keyStatutes.join(" · ")}
        </p>

        {/* Difficulty Selection */}
        <div className="mt-4 border-t border-stone-800/80 pt-3">
          <label className="text-xs font-medium uppercase tracking-wider text-stone-500">
            Session Difficulty:
          </label>
          <div className="mt-1.5 grid grid-cols-3 gap-1 rounded-lg border border-stone-800 bg-stone-950/60 p-1">
            {difficulties.map((d) => (
              <button
                key={d.id}
                type="button"
                onClick={() => setDifficulty(d.id)}
                title={d.desc}
                className={`flex items-center justify-center gap-1 rounded-md px-2 py-1 text-xs font-medium transition ${
                  difficulty === d.id
                    ? d.id === "easy"
                      ? "bg-emerald-950/80 text-emerald-300 border border-emerald-700/50 shadow-sm"
                      : d.id === "supreme"
                      ? "bg-rose-950/80 text-rose-300 border border-rose-700/50 shadow-sm"
                      : "bg-amber-950/80 text-amber-300 border border-amber-700/50 shadow-sm"
                    : "text-stone-400 hover:text-stone-200"
                }`}
              >
                <span>{d.icon}</span>
                <span>{d.label}</span>
              </button>
            ))}
          </div>
          <p className="mt-1.5 text-[11px] text-stone-400 italic">
            {difficulties.find((d) => d.id === difficulty)?.desc}
          </p>
        </div>
      </div>

      <div className="mt-5 flex flex-wrap gap-2">
        <Link
          href={`/session/new?sector=${sector.id}&difficulty=${difficulty}`}
          className="flex-1 text-center rounded-md bg-amber-500 px-3 py-1.5 text-xs font-semibold text-stone-950 hover:bg-amber-400"
        >
          Start moot
        </Link>
        <Link
          href={`/session/new?sector=${sector.id}&mode=simulate&difficulty=${difficulty}`}
          className="rounded-md border border-stone-700 px-3 py-1.5 text-xs text-stone-300 hover:border-amber-500 hover:text-amber-300"
        >
          Simulation
        </Link>
        <Link
          href={`/study?sector=${sector.id}`}
          className="rounded-md border border-stone-700 px-3 py-1.5 text-xs text-stone-400 hover:border-stone-500 hover:text-stone-200"
        >
          Study
        </Link>
      </div>
    </div>
  );
}
