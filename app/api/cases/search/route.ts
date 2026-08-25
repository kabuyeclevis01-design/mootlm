import { NextRequest, NextResponse } from "next/server";
import { searchCases } from "@/lib/kb/case-index";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Live candidates for the confirm bar — GET /api/cases/search?q=&scope=
 *
 * Pure index lookup: no LLM, no network. It runs on every keystroke the
 * student types while fixing what the microphone heard, so it has to be cheap.
 */
export async function GET(req: NextRequest) {
  const q = req.nextUrl.searchParams.get("q")?.trim();
  const scope = req.nextUrl.searchParams.get("scope");
  if (!q) return NextResponse.json({ candidates: [] });
  try {
    return NextResponse.json({ candidates: searchCases({ name: q, scope }, 5) });
  } catch (err) {
    console.warn("case search failed:", err instanceof Error ? err.message : err);
    return NextResponse.json({ candidates: [] });
  }
}
