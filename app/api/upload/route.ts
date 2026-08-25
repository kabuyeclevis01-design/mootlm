import { NextRequest, NextResponse } from "next/server";
import {
  MAX_UPLOAD_BYTES,
  findUploadByHash,
  getUpload,
  ingestUploadInBackground,
  listUploads,
  recordUpload,
  sha256,
} from "@/lib/kb/ingest-upload";
import type { DocKind } from "@/lib/kb/parse/judgment";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
// Parsing and embedding a long judgment runs well past a normal request
// budget; the work is detached and polled, but the route itself still needs
// room to read a 20MB body.
export const maxDuration = 60;

const ACCEPTED: Record<string, string> = {
  "application/pdf": "pdf",
  "text/plain": "txt",
  "text/markdown": "txt",
};

/**
 * POST multipart/form-data — file, scope (session id), sectorId?, kind?
 *   → 202 { uploadId, status }
 * GET  ?id=<uploadId>  → the record
 * GET  ?scope=<session> → that session's uploads
 */
export async function POST(req: NextRequest) {
  let form: FormData;
  try {
    form = await req.formData();
  } catch {
    return NextResponse.json({ error: "Expected multipart/form-data" }, { status: 400 });
  }

  const file = form.get("file");
  if (!(file instanceof File)) {
    return NextResponse.json({ error: "No file provided" }, { status: 400 });
  }
  // Check the declared size before reading the body into memory.
  if (file.size > MAX_UPLOAD_BYTES) {
    return NextResponse.json(
      { error: `File is ${(file.size / 1e6).toFixed(1)}MB; the limit is 20MB` },
      { status: 413 }
    );
  }
  if (file.size === 0) {
    return NextResponse.json({ error: "File is empty" }, { status: 400 });
  }

  const scope = (form.get("scope") as string) || null;
  const sectorId = (form.get("sectorId") as string) || undefined;
  const kindHint = (form.get("kind") as DocKind) || undefined;

  const buf = Buffer.from(await file.arrayBuffer());

  // Trust the bytes, not the declared type: browsers report PDFs as
  // application/octet-stream often enough that a strict mime check rejects
  // real uploads, and a mislabelled file would otherwise reach the parser.
  const looksPdf = buf.subarray(0, 5).toString("latin1") === "%PDF-";
  let mime = ACCEPTED[file.type] ? file.type : "";
  if (looksPdf) mime = "application/pdf";
  else if (!mime) {
    // Not a PDF and no accepted type. Accept it as text only if the leading
    // bytes contain no NULs — the cheapest reliable binary tell, and enough
    // to keep images and archives out of the text parser.
    if (buf.subarray(0, 2048).includes(0)) {
      return NextResponse.json(
        { error: "Only PDF, plain text and markdown files are accepted" },
        { status: 415 }
      );
    }
    mime = "text/plain";
  }
  if (mime === "application/pdf" && !looksPdf) {
    return NextResponse.json({ error: "This is not a valid PDF" }, { status: 415 });
  }

  // Same bytes already in THIS session: return the existing record rather
  // than re-parsing and re-embedding. Deliberately scoped — another session
  // uploading the same judgment gets its own copy, because sharing the row
  // would leave the second uploader unable to retrieve their own bundle.
  const existing = findUploadByHash(sha256(buf), scope);
  if (existing && existing.status !== "failed") {
    return NextResponse.json({ uploadId: existing.id, ...existing, deduped: true });
  }

  try {
    const id = await recordUpload({ buf, filename: file.name, mime, scope });
    ingestUploadInBackground({ id, buf, mime, filename: file.name, scope, sectorId, kindHint });
    return NextResponse.json({ uploadId: id, status: "pending" }, { status: 202 });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Upload failed" },
      { status: 500 }
    );
  }
}

export async function GET(req: NextRequest) {
  const id = req.nextUrl.searchParams.get("id");
  const scope = req.nextUrl.searchParams.get("scope");
  try {
    if (id) {
      const record = getUpload(id);
      return record
        ? NextResponse.json(record)
        : NextResponse.json({ error: "Unknown upload" }, { status: 404 });
    }
    if (scope) return NextResponse.json({ uploads: listUploads(scope) });
    return NextResponse.json({ error: "id or scope required" }, { status: 400 });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Lookup failed" },
      { status: 500 }
    );
  }
}
