"use client";

import { useCallback, useEffect, useRef, useState } from "react";

type UploadRecord = {
  id: string;
  filename: string;
  status: "pending" | "parsing" | "embedding" | "ready" | "failed";
  detectedType: "judgment" | "statute" | "brief" | "unknown" | null;
  chunkCount: number;
  pages: number | null;
  error: string | null;
  title?: string;
};

const STATUS_LABEL: Record<UploadRecord["status"], string> = {
  pending: "queued",
  parsing: "reading",
  embedding: "indexing",
  ready: "on the record",
  failed: "failed",
};

const KIND_LABEL: Record<string, string> = {
  judgment: "Judgment",
  statute: "Statute",
  brief: "Submissions",
  unknown: "Document",
};

/**
 * Add your own authorities to the bundle.
 *
 * This is the compliant route to case law: a student who lawfully obtained a
 * judgment can put it before the bench, where MootLM crawling for it would
 * breach ULII's terms. Uploads are scoped to the session, so one student's
 * bundle is never another's.
 */
export function UploadPanel({ sessionId, sectorId }: { sessionId: string; sectorId: string }) {
  const [uploads, setUploads] = useState<UploadRecord[]>([]);
  const [dragging, setDragging] = useState(false);
  const [error, setError] = useState("");
  const inputRef = useRef<HTMLInputElement>(null);

  const refresh = useCallback(async () => {
    try {
      const res = await fetch(`/api/upload?scope=${encodeURIComponent(sessionId)}`);
      const data = await res.json();
      if (Array.isArray(data.uploads)) setUploads(data.uploads);
    } catch {
      // Offline or the KB is unavailable; the panel simply shows nothing.
    }
  }, [sessionId]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  // Poll only while something is genuinely in flight.
  const working = uploads.some((u) => u.status !== "ready" && u.status !== "failed");
  useEffect(() => {
    if (!working) return;
    const t = setInterval(() => void refresh(), 1500);
    return () => clearInterval(t);
  }, [working, refresh]);

  const upload = useCallback(
    async (files: FileList | null) => {
      if (!files?.length) return;
      setError("");
      for (const file of Array.from(files)) {
        const body = new FormData();
        body.append("file", file);
        body.append("scope", sessionId);
        body.append("sectorId", sectorId);
        try {
          const res = await fetch("/api/upload", { method: "POST", body });
          const data = await res.json();
          if (!res.ok) setError(data.error ?? "Upload failed");
        } catch {
          setError("Upload failed");
        }
      }
      void refresh();
    },
    [sessionId, sectorId, refresh]
  );

  return (
    <div className="shrink-0 rounded-lg border border-stone-800 bg-stone-900/60 p-3">
      <h3 className="text-xs font-semibold uppercase tracking-wider text-amber-500">
        Your bundle
      </h3>

      <div
        onDragOver={(e) => {
          e.preventDefault();
          setDragging(true);
        }}
        onDragLeave={() => setDragging(false)}
        onDrop={(e) => {
          e.preventDefault();
          setDragging(false);
          void upload(e.dataTransfer.files);
        }}
        onClick={() => inputRef.current?.click()}
        className={`mt-2 cursor-pointer rounded-md border border-dashed px-3 py-3 text-center text-[11px] transition ${
          dragging
            ? "border-amber-500 bg-amber-950/30 text-amber-300"
            : "border-stone-700 text-stone-500 hover:border-stone-500"
        }`}
      >
        Drop a judgment or statute here
        <span className="mt-0.5 block text-[10px] text-stone-600">PDF or text, up to 20MB</span>
      </div>
      <input
        ref={inputRef}
        type="file"
        accept=".pdf,.txt,.md,application/pdf,text/plain,text/markdown"
        multiple
        className="hidden"
        onChange={(e) => {
          void upload(e.target.files);
          e.target.value = "";
        }}
      />

      {error && <p className="mt-2 text-[11px] text-red-300">{error}</p>}

      {uploads.length > 0 && (
        <ul className="mt-2 space-y-1.5">
          {uploads.map((u) => (
            <li key={u.id} className="text-[11px]">
              <div className="flex items-baseline justify-between gap-2">
                <span className="min-w-0 flex-1 truncate text-stone-300">
                  {u.title || u.filename}
                </span>
                <span
                  className={
                    u.status === "ready"
                      ? "shrink-0 text-emerald-400"
                      : u.status === "failed"
                        ? "shrink-0 text-red-400"
                        : "shrink-0 animate-pulse text-amber-400"
                  }
                >
                  {STATUS_LABEL[u.status]}
                </span>
              </div>
              {u.status === "ready" && (
                <p className="text-[10px] text-stone-600">
                  {KIND_LABEL[u.detectedType ?? "unknown"]} · {u.chunkCount} passages
                  {u.pages ? ` · ${u.pages}pp` : ""} · the court can now cite this
                </p>
              )}
              {u.status === "failed" && u.error && (
                <p className="text-[10px] text-red-400/80">{u.error}</p>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
