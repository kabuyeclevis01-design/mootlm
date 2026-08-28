import { NextRequest, NextResponse } from "next/server";
import { chat } from "@/lib/llm/provider";
import { reviewSystemPrompt, arcSystemPrompt, type MootProblem } from "@/lib/llm/judge";
import { retrieve, formatContext } from "@/lib/rag/store";
import type { Debrief, ExchangeReview, Scores } from "@/lib/coach/types";
import type { Speaker } from "@/lib/store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
// Reviewing a long session is a fan-out of LLM calls; it must not be cut off
// at the default budget the way a single live turn would be.
export const maxDuration = 120;

type TranscriptEntry = { speaker: Speaker; text: string };

const SPEAKER_LABEL: Record<Speaker, string> = {
  counsel: "COUNSEL",
  judge: "JUDGE",
  opposing: "OPPOSING COUNSEL",
};

/** Cap the fan-out: a very long session shouldn't fire 60 concurrent calls. */
const MAX_REVIEWED_TURNS = 12;

function parseJson<T>(raw: string): T {
  // Tolerate models that wrap JSON in code fences.
  return JSON.parse(raw.replace(/^```(?:json)?\s*|\s*```$/g, "").trim()) as T;
}

function clampScores(s: Partial<Scores> | undefined): Scores {
  const n = (v: unknown) =>
    typeof v === "number" && Number.isFinite(v) ? Math.max(0, Math.min(100, Math.round(v))) : 0;
  return {
    legalReasoning: n(s?.legalReasoning),
    useOfAuthority: n(s?.useOfAuthority),
    structure: n(s?.structure),
    responsiveness: n(s?.responsiveness),
  };
}

function renderTranscript(entries: TranscriptEntry[]): string {
  return entries.map((t) => `${SPEAKER_LABEL[t.speaker]}: ${t.text}`).join("\n");
}

export async function POST(req: NextRequest) {
  let body: {
    sectorId: string;
    problem?: MootProblem;
    transcript: TranscriptEntry[];
  };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }
  if (!body.sectorId || !Array.isArray(body.transcript)) {
    return NextResponse.json({ error: "sectorId and transcript required" }, { status: 400 });
  }

  // Every counsel turn is a reviewable submission. Reviewing the most recent
  // ones matters most — early fumbling is expected, late fumbling is the habit
  // worth naming — so an over-long session keeps its tail.
  const counselTurns = body.transcript
    .map((t, i) => ({ t, i }))
    .filter(({ t }) => t.speaker === "counsel")
    .slice(-MAX_REVIEWED_TURNS);

  if (counselTurns.length === 0) {
    return NextResponse.json({ error: "No submissions to review" }, { status: 400 });
  }

  /**
   * Authorities for one exchange, retrieved from the problem plus the record
   * up to that turn — never from later turns.
   *
   * Scoping this matters: with a single whole-session retrieval, an authority
   * counsel only named in their closing submission would be fed back to the
   * review of their opening, and the advice would read as though they could
   * have cited something they had not yet thought of. Retrieval is off the
   * critical path here, so paying for one per exchange is cheap honesty.
   */
  async function contextUpTo(upTo: TranscriptEntry[]): Promise<string> {
    const query = [
      body.problem?.facts,
      body.problem?.issues.join(" "),
      upTo.filter((t) => t.speaker === "counsel").map((t) => t.text).join(" "),
    ]
      .filter(Boolean)
      .join("\n");
    if (!query) return "";
    try {
      return formatContext(await retrieve(query, { k: 8, sectorId: body.sectorId }));
    } catch (err) {
      console.warn("debrief retrieval failed, reviewing ungrounded:", err);
      return "";
    }
  }

  // Each exchange is reviewed against ONLY the record that existed at that
  // point. That is the whole reason this runs per-turn rather than as one pass
  // over the finished transcript: advice written with knowledge of how the
  // argument later unfolded is not advice counsel could have acted on.
  const reviews = await Promise.all(
    counselTurns.map(async ({ t, i }): Promise<ExchangeReview | null> => {
      const upTo = body.transcript.slice(0, i + 1);
      const priorJudge = [...body.transcript.slice(0, i)]
        .reverse()
        .find((e) => e.speaker === "judge");
      try {
        const result = await chat(
          [
            {
              role: "system",
              content:
                reviewSystemPrompt(body.sectorId, body.problem) + (await contextUpTo(upTo)),
            },
            { role: "user", content: renderTranscript(upTo.slice(-10)) },
          ],
          { temperature: 0.3, maxTokens: 500, jsonMode: true, timeoutMs: 30_000 }
        );
        const parsed = parseJson<{
          scores?: Partial<Scores>;
          couldHaveSaid?: string;
          why?: string;
        }>(result.content);
        return {
          turnIndex: i,
          said: t.text,
          inResponseTo: priorJudge?.text,
          couldHaveSaid: parsed.couldHaveSaid ?? "",
          why: parsed.why ?? "",
          scores: clampScores(parsed.scores),
        };
      } catch (err) {
        // One failed exchange shouldn't cost the student the whole review.
        console.warn(`debrief: exchange ${i} failed:`, err instanceof Error ? err.message : err);
        return null;
      }
    })
  );

  const exchanges = reviews.filter((r): r is ExchangeReview => r !== null);
  if (exchanges.length === 0) {
    return NextResponse.json({ error: "Review failed for every exchange" }, { status: 502 });
  }

  // Arc-level pass over the whole record.
  let overall: Scores;
  let arc = "";
  let verdict: Debrief["verdict"] = undefined;
  try {
    const result = await chat(
      [
        { role: "system", content: arcSystemPrompt(body.sectorId, body.problem) },
        { role: "user", content: renderTranscript(body.transcript) },
      ],
      { temperature: 0.3, maxTokens: 800, jsonMode: true, timeoutMs: 30_000 }
    );
    const parsed = parseJson<{ overall?: Partial<Scores>; arc?: string; verdict?: Debrief["verdict"] }>(result.content);
    overall = clampScores(parsed.overall);
    arc = parsed.arc ?? "";
    verdict = parsed.verdict;
  } catch (err) {
    console.warn("debrief arc pass failed:", err instanceof Error ? err.message : err);
    // Fall back to the mean of the per-exchange scores rather than failing.
    const mean = (k: keyof Scores) =>
      exchanges.reduce((n, e) => n + e.scores[k], 0) / exchanges.length;
    overall = clampScores({
      legalReasoning: mean("legalReasoning"),
      useOfAuthority: mean("useOfAuthority"),
      structure: mean("structure"),
      responsiveness: mean("responsiveness"),
    });
  }

  const debrief: Debrief = { overall, exchanges, arc, verdict, generatedAt: Date.now() };
  return NextResponse.json({ debrief });
}
