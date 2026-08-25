import { NextRequest, NextResponse } from "next/server";
import { chat, type ChatMessage } from "@/lib/llm/provider";
import { opposingSystemPrompt, otherSide, type MootProblem, type SessionDifficulty } from "@/lib/llm/judge";
import { retrieve, formatContext } from "@/lib/rag/store";
import type { Authority } from "@/lib/coach/types";
import type { Speaker } from "@/lib/store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type OpposingRequest = {
  sectorId: string;
  difficulty?: SessionDifficulty;
  problem?: MootProblem;
  transcript: { speaker: Speaker; text: string }[];
  /** Session id — opposing counsel argues from the same bundle counsel has. */
  scope?: string;
};

export async function POST(req: NextRequest) {
  let body: OpposingRequest;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }
  if (!body.sectorId || !Array.isArray(body.transcript)) {
    return NextResponse.json({ error: "sectorId and transcript required" }, { status: 400 });
  }

  const side = body.problem ? otherSide(body.problem.side) : "respondent";

  // Ground opposing counsel in the law that answers what the student actually
  // argued — retrieval anchored on the student's last submission, not on the
  // problem alone, so the rebuttal meets the point rather than the topic.
  const lastCounsel = [...body.transcript].reverse().find((t) => t.speaker === "counsel");
  const query = [
    body.problem?.facts,
    body.problem?.issues.join(" "),
    lastCounsel?.text,
  ]
    .filter(Boolean)
    .join("\n");

  let context = "";
  let authorities: Authority[] = [];
  if (query) {
    try {
      const chunks = await retrieve(query, {
        k: 6,
        sectorId: body.sectorId,
        scope: body.scope ?? null,
      });
      context = formatContext(chunks);
      authorities = chunks.map(({ id, source, ref, title, text, url }) => ({
        id,
        source,
        ref,
        title,
        text,
        url,
      }));
    } catch (err) {
      console.warn("RAG retrieval failed, opposing counsel ungrounded:", err);
    }
  }

  // Opposing counsel reads the record as an observer: every prior turn is
  // context, including their own earlier submissions.
  const record = body.transcript
    .slice(-16)
    .map((t) => {
      if (t.speaker === "judge") return `THE COURT: ${t.text}`;
      if (t.speaker === "opposing") return `YOU PREVIOUSLY SUBMITTED: ${t.text}`;
      return `YOUR OPPONENT: ${t.text}`;
    })
    .join("\n");

  const messages: ChatMessage[] = [
    { role: "system", content: opposingSystemPrompt(body.sectorId, body.problem, body.difficulty) + context },
    {
      role: "user",
      content: `${record}\n\nTHE COURT: Let me hear from counsel for the ${side}.`,
    },
  ];

  try {
    const start = Date.now();
    // Buffered rather than streamed: this submission is read, not spoken, so
    // there is no audio pipeline waiting on the first token.
    const result = await chat(messages, {
      temperature: 0.7,
      maxTokens: 250,
      timeoutMs: 20_000,
      signal: req.signal,
    });
    return NextResponse.json({
      submission: result.content.trim(),
      side,
      authorities,
      provider: result.provider,
      latencyMs: Date.now() - start,
    });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Opposing counsel unavailable" },
      { status: 502 }
    );
  }
}
