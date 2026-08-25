import { NextRequest, NextResponse } from "next/server";
import { retrieve } from "@/lib/rag/store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(req: NextRequest) {
  let body: { query: string; sectorId?: string };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }
  if (!body.query?.trim()) {
    return NextResponse.json({ error: "query required" }, { status: 400 });
  }
  try {
    const chunks = await retrieve(body.query, { k: 10, sectorId: body.sectorId });
    return NextResponse.json({
      // Embeddings are already stripped by the store; nothing to omit here.
      results: chunks,
    });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Search failed" },
      { status: 500 }
    );
  }
}
