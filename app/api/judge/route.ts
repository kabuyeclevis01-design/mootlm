import { NextRequest, NextResponse } from "next/server";
import { chat, type ChatMessage } from "@/lib/llm/provider";
import { chatStream } from "@/lib/llm/stream";
import { retrieve, formatContext } from "@/lib/rag/store";
import type { Authority } from "@/lib/coach/types";
import type { Speaker } from "@/lib/store";
import { loadCitedCases, formatCitedCases } from "@/lib/kb/cited";
import { judgeSystemPrompt, otherSide, type MootProblem, type SessionDifficulty } from "@/lib/llm/judge";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Counsel submissions required before the bench may turn to the other side. */
const OPPOSING_MIN_TURNS = 2;
/** Counsel submissions that must pass between one handover and the next. */
const OPPOSING_COOLDOWN_TURNS = 3;

type JudgeRequest = {
  sectorId: string;
  difficulty?: SessionDifficulty;
  problem?: MootProblem;
  transcript: { speaker: Speaker; text: string }[];
  /** Session id — scopes retrieval to include this student's own uploads. */
  scope?: string;
  /** Authorities counsel has confirmed they rely on. */
  citedCases?: { documentId: string; verified: boolean }[];
};

export async function POST(req: NextRequest) {
  let body: JudgeRequest;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }
  if (!body.sectorId || !Array.isArray(body.transcript)) {
    return NextResponse.json({ error: "sectorId and transcript required" }, { status: 400 });
  }

  // Ground the bench in authorities relevant to the dispute itself, not just
  // counsel's phrasing — anchoring on the problem facts keeps retrieval from
  // chasing whatever provision counsel's last sentence happened to echo.
  const lastCounsel = [...body.transcript].reverse().find((t) => t.speaker === "counsel");
  const query = [
    body.problem?.facts,
    body.problem?.issues.join(" "),
    lastCounsel?.text,
  ]
    .filter(Boolean)
    .join("\n");
  let context = "";
  // The bench's authorities are also counsel's bundle — the session panel
  // renders them. They used to come from the parallel /api/coach call; that
  // call is gone (coaching moved to the post-session review), and this route
  // already retrieves them, so it returns them too rather than paying for a
  // second retrieval.
  let authorities: Authority[] = [];
  if (query) {
    try {
      const chunks = await retrieve(query, {
        k: 6,
        sectorId: body.sectorId,
        scope: body.scope ?? null,
      });
      context = formatContext(chunks);
      authorities = chunks.map(({ id, source, ref, title, text, url, verified }) => ({
        id,
        source,
        ref,
        title,
        text,
        url,
        verified: verified !== false,
      }));
    } catch (err) {
      console.warn("RAG retrieval failed, continuing ungrounded:", err);
    }
  }

  // Cases counsel has expressly put before the court outrank anything cosine
  // similarity turned up — they are what the argument is actually about.
  let citedContext = "";
  if (body.citedCases?.length) {
    try {
      const cited = loadCitedCases(body.citedCases.map((c) => c.documentId));
      if (cited.length) {
        citedContext = formatCitedCases(cited);
        // Prepend to the bundle so the panel shows them first too.
        authorities = [
          ...cited.map((c) => ({
            id: c.chunkId,
            source: "case" as const,
            ref: c.ref,
            title: c.caseName,
            text: c.text,
            url: undefined,
            verified: c.verified,
          })),
          ...authorities.filter((a) => !cited.some((c) => c.chunkId === a.id)),
        ];
      }
    } catch (err) {
      console.warn("cited-case lookup failed:", err instanceof Error ? err.message : err);
    }
  }

  const otherSideLabel = body.problem ? otherSide(body.problem.side) : "other party";

  // Whether the bench may turn to the other side, derived from the record
  // rather than trusted to the model: counsel must have had a real run at the
  // issue first, and the other side must not have just spoken.
  const counselTurns = body.transcript.filter((t) => t.speaker === "counsel").length;
  const sinceOpposing = body.transcript
    .slice(body.transcript.findLastIndex((t) => t.speaker === "opposing") + 1)
    .filter((t) => t.speaker === "counsel").length;
  const hasOpposing = body.transcript.some((t) => t.speaker === "opposing");
  const canHearOpposing =
    counselTurns >= OPPOSING_MIN_TURNS &&
    (!hasOpposing || sinceOpposing >= OPPOSING_COOLDOWN_TURNS);

  const messages: ChatMessage[] = [
    {
      role: "system",
      content: judgeSystemPrompt(body.sectorId, body.problem, canHearOpposing, body.difficulty) + context + citedContext,
    },
    ...body.transcript.slice(-20).map((t): ChatMessage => {
      if (t.speaker === "judge") return { role: "assistant", content: t.text };
      // Opposing counsel is another advocate addressing the bench, so they
      // are a "user" turn too — labelled, so the court knows which side is
      // speaking and can put one side's argument to the other.
      if (t.speaker === "opposing") {
        return {
          role: "user",
          content: `COUNSEL FOR THE ${otherSideLabel.toUpperCase()} SUBMITS: ${t.text}`,
        };
      }
      return { role: "user", content: t.text };
    }),
  ];

  const llmOpts = { temperature: 0.8, maxTokens: 300, signal: req.signal };
  const start = Date.now();

  // Content negotiation rather than a separate route: the buffered path stays
  // byte-identical, so disabling streaming client-side is a complete rollback.
  if (req.headers.get("accept")?.includes("text/event-stream")) {
    const encoder = new TextEncoder();
    const stream = new ReadableStream<Uint8Array>({
      async start(controller) {
        const send = (event: Record<string, unknown>) =>
          controller.enqueue(encoder.encode(`data: ${JSON.stringify(event)}\n\n`));
        try {
          // Authorities first: counsel's bundle fills the panel while the
          // bench is still composing its intervention.
          send({ type: "authorities", authorities });
          for await (const ev of chatStream(messages, llmOpts)) {
            if (ev.type === "meta") send({ type: "meta", provider: ev.provider });
            else if (ev.type === "delta") send({ type: "delta", text: ev.text });
            else if (ev.type === "error") send({ type: "error", message: ev.message });
            else send({ type: "done", reply: ev.content, latencyMs: Date.now() - start });
          }
        } catch (err) {
          // A client disconnect aborts req.signal; nothing left to report to.
          if (!req.signal.aborted) {
            send({
              type: "error",
              message: err instanceof Error ? err.message : "LLM call failed",
            });
          }
        } finally {
          controller.close();
        }
      },
    });
    return new Response(stream, {
      headers: {
        "Content-Type": "text/event-stream; charset=utf-8",
        "Cache-Control": "no-cache, no-transform",
        Connection: "keep-alive",
        // Without this some proxies buffer the whole response, silently
        // undoing the streaming.
        "X-Accel-Buffering": "no",
      },
    });
  }

  try {
    const result = await chat(messages, llmOpts);
    return NextResponse.json({
      reply: result.content.trim(),
      authorities,
      provider: result.provider,
      latencyMs: Date.now() - start,
    });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "LLM call failed" },
      { status: 502 }
    );
  }
}
