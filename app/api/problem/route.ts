import { NextRequest, NextResponse } from "next/server";
import { chat } from "@/lib/llm/provider";
import { getSector } from "@/lib/sectors";
import type { MootProblem, SessionDifficulty } from "@/lib/llm/judge";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(req: NextRequest) {
  let sectorId: string;
  let difficulty: SessionDifficulty = "moderate";
  try {
    const body = await req.json();
    sectorId = body.sectorId;
    if (body.difficulty && ["easy", "moderate", "supreme"].includes(body.difficulty)) {
      difficulty = body.difficulty;
    }
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }
  const sector = getSector(sectorId);
  if (!sector) {
    return NextResponse.json({ error: "Unknown sector" }, { status: 400 });
  }

  const difficultyPrompt = {
    easy: "Set a clear, accessible problem with settled legal principles and straightforward factual application.",
    moderate: "Set a standard balanced moot problem with realistic statutory nuance and competing arguments.",
    supreme: "Set a complex, high-stakes Supreme Court level problem with intricate constitutional friction, novel statutory gaps, and conflicting precedents.",
  }[difficulty];

  try {
    const result = await chat(
      [
        {
          role: "system",
          content: `You set moot court problems for Ugandan law students (${difficulty.toUpperCase()} MODE: ${difficultyPrompt}). Respond ONLY with a JSON object:
{"title": "<case name, e.g. 'Nakato v Attorney General'>", "facts": "<4-6 sentence agreed statement of facts set in Uganda>", "issues": ["<issue 1>", "<issue 2>"], "side": "appellant"}
The problem must turn on ${sector.name} (${sector.keyStatutes.join("; ")}), be arguable both ways, and involve fictional parties. "side" is the side the student argues: pick "appellant" or "respondent" at random.`,
        },
        { role: "user", content: `Set a fresh ${difficulty} mode moot problem in ${sector.name}.` },
      ],
      { temperature: 0.9, maxTokens: 600, jsonMode: true }
    );
    const raw = result.content.replace(/^```(?:json)?\s*|\s*```$/g, "").trim();
    const problem: MootProblem = JSON.parse(raw);
    return NextResponse.json({ problem });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Problem generation failed" },
      { status: 502 }
    );
  }
}
