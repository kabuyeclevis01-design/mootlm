import { NextResponse } from "next/server";
import { retrieve } from "@/lib/rag/store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Pull the corpus and the embedding model into memory before counsel speaks.
 *
 * Both are lazy singletons paid for by whichever request touches them first:
 * the corpus is ~18k chunks across 279 files, and the transformers.js pipeline
 * costs a few hundred ms to initialise. That used to be absorbed by the
 * opening-briefing coach call during session setup; coaching moved to the
 * post-session review, so without this the student's FIRST submission pays it
 * while the bench appears to sit in silence.
 *
 * Fire-and-forget from the client — the response is not used, and a failure
 * here costs nothing but the cold start it was meant to avoid.
 */
export async function GET() {
  const started = Date.now();
  try {
    // One real retrieval exercises every lazy path: corpus load, .f32 sidecar
    // mapping, pipeline init and a forward pass.
    await retrieve("constitutional interpretation", { k: 1 });
    return NextResponse.json({ warm: true, ms: Date.now() - started });
  } catch (err) {
    console.warn("warm-up failed:", err instanceof Error ? err.message : err);
    return NextResponse.json({ warm: false, ms: Date.now() - started });
  }
}
