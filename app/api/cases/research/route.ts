import { NextRequest, NextResponse } from "next/server";
import { researchCase } from "@/lib/kb/research";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 45;

/**
 * POST { name, reporter?, year?, scope } — look up a case the student named.
 *
 * Rate-limited and robots-gated inside researchCase(); anything it cannot
 * verify comes back flagged unverified with links the student can follow.
 */
export async function POST(req: NextRequest) {
  let body: { name?: string; reporter?: string; year?: number; scope?: string };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }
  if (!body.name?.trim()) {
    return NextResponse.json({ error: "name required" }, { status: 400 });
  }
  try {
    const result = await researchCase(
      { name: body.name, reporter: body.reporter, year: body.year },
      { scope: body.scope ?? null }
    );
    return NextResponse.json(result);
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Research failed" },
      { status: 502 }
    );
  }
}
