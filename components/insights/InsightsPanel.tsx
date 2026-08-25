"use client";

import { useEffect, useRef } from "react";
import { useSession, type Speaker } from "@/lib/store";
import { UploadPanel } from "@/components/courtroom/UploadPanel";

const SPEAKER_STYLE: Record<Speaker, { label: string; className: string }> = {
  judge: { label: "The Court: ", className: "text-amber-400" },
  counsel: { label: "Counsel: ", className: "text-sky-400" },
  opposing: { label: "Opposing counsel: ", className: "text-rose-400" },
};

function CardHeading({ children }: { children: React.ReactNode }) {
  return (
    <h3 className="text-xs font-semibold uppercase tracking-wider text-amber-500">{children}</h3>
  );
}

function BriefCard({ className = "" }: { className?: string }) {
  const problem = useSession((s) => s.problem);
  return (
    <div
      className={`flex min-h-0 flex-col rounded-lg border border-stone-800 bg-stone-900/60 p-3 ${className}`}
    >
      <CardHeading>The matter before the court</CardHeading>
      {problem ? (
        <>
          <p className="mt-1 text-sm font-medium">{problem.title}</p>
          <div className="mt-1 min-h-0 flex-1 overflow-y-auto pr-1">
            <p className="text-xs leading-relaxed text-stone-400">{problem.facts}</p>
            {problem.issues?.length > 0 && (
              <ul className="mt-2 list-disc space-y-1 pl-4 text-xs text-stone-500">
                {problem.issues.map((issue, i) => (
                  <li key={i}>{issue}</li>
                ))}
              </ul>
            )}
          </div>
          <p className="mt-2 text-xs text-stone-500">
            You appear for the <span className="text-amber-400">{problem.side}</span>
          </p>
        </>
      ) : (
        <p className="mt-1 text-xs text-stone-500">The court is settling the brief…</p>
      )}
    </div>
  );
}

function AuthoritiesCard({ className = "" }: { className?: string }) {
  const authorities = useSession((s) => s.authorities);
  return (
    <div
      className={`flex min-h-0 flex-col rounded-lg border border-stone-800 bg-stone-900/60 p-3 ${className}`}
    >
      <CardHeading>Authorities</CardHeading>
      <p className="mt-1 text-[11px] text-stone-600">
        Your bundle. Click a citation to read the provision itself.
      </p>
      <div className="mt-2 min-h-0 flex-1 space-y-1 overflow-y-auto pr-1">
        {authorities.length === 0 && (
          <p className="text-xs text-stone-500">
            Authorities relevant to your submissions will appear here.
          </p>
        )}
        {authorities.map((a) => (
          <details
            key={a.id}
            className="group rounded border border-transparent open:border-stone-800 open:bg-stone-950/40"
          >
            <summary
              className={`cursor-pointer list-none rounded px-1.5 py-1 text-xs hover:bg-stone-800/60 ${
                a.verified === false ? "text-amber-300" : "text-sky-300"
              }`}
            >
              <span className="mr-1 text-stone-600 group-open:hidden">▸</span>
              <span className="mr-1 hidden text-stone-600 group-open:inline">▾</span>
              {a.ref}
              {a.verified === false && (
                <span className="ml-1.5 rounded-full border border-amber-700/60 px-1.5 py-px text-[9px] text-amber-500">
                  unconfirmed
                </span>
              )}
            </summary>
            <div
              className={`px-1.5 pb-2 pt-1 ${
                a.verified === false ? "border-l-2 border-amber-800/60" : ""
              }`}
            >
              {a.verified === false && (
                <p className="mb-1.5 text-[10px] leading-relaxed text-amber-500/90">
                  The court&apos;s record does not confirm this authority — verify it before
                  citing it.
                </p>
              )}
              <p className="whitespace-pre-wrap text-xs leading-relaxed text-stone-300">
                {a.text}
              </p>
              {a.url && (
                <a
                  href={a.url}
                  target="_blank"
                  rel="noreferrer"
                  className="mt-1.5 inline-block text-[11px] text-amber-500 hover:underline"
                >
                  Read the full source ↗
                </a>
              )}
            </div>
          </details>
        ))}
      </div>
    </div>
  );
}

/**
 * Opposing counsel's latest submission, kept on screen so counsel can read it
 * while composing a rebuttal — the reason this side is written, not spoken.
 */
function OpposingCard({ className = "" }: { className?: string }) {
  const transcript = useSession((s) => s.transcript);
  const pending = useSession((s) => s.opposingPending);
  const problem = useSession((s) => s.problem);
  const latest = [...transcript].reverse().find((t) => t.speaker === "opposing");
  const side = problem?.side === "appellant" ? "respondent" : "appellant";

  if (!latest && !pending) return null;

  return (
    <div
      className={`flex min-h-0 flex-col rounded-lg border border-rose-900/40 bg-rose-950/15 p-3 ${className}`}
    >
      <h3 className="text-xs font-semibold uppercase tracking-wider text-rose-400">
        Counsel for the {side}
      </h3>
      {pending && !latest ? (
        <p className="mt-1.5 text-xs text-stone-500">Rising to reply…</p>
      ) : (
        <div className="mt-1.5 min-h-0 flex-1 overflow-y-auto pr-1">
          <p className="text-sm leading-relaxed text-stone-200">{latest?.text}</p>
          {pending && (
            <p className="mt-2 text-xs text-stone-500">Rising to reply again…</p>
          )}
        </div>
      )}
    </div>
  );
}

/**
 * Left rail: the material counsel argues FROM — the brief and the authorities.
 *
 * Deliberately no coaching. A supplied script read aloud teaches nothing, so
 * "what to say", the delivery tips and the running scores all moved to the
 * post-session review, where counsel's actual words can be compared against
 * what could have been said. What remains is what a real bench would let you
 * have on the lectern: your brief and your bundle.
 */
export function BriefPanel({
  sessionId,
  sectorId,
}: {
  sessionId: string;
  sectorId: string;
}) {
  const hasOpposing = useSession(
    (s) => s.opposingPending || s.transcript.some((t) => t.speaker === "opposing")
  );
  return (
    <aside className="flex h-full w-full flex-col gap-4 overflow-y-auto border-r border-stone-800 bg-[#12100d] p-4 text-stone-200">
      <BriefCard className="max-h-64 flex-[3] shrink-0" />
      {hasOpposing && <OpposingCard className="max-h-56 flex-[2] shrink-0" />}
      <AuthoritiesCard className="min-h-40 flex-[4]" />
      <UploadPanel sessionId={sessionId} sectorId={sectorId} />
    </aside>
  );
}

/** Right rail: the record. */
export function InsightsPanel() {
  const { transcript, lastLatencyMs } = useSession();
  const scrollRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight, behavior: "smooth" });
  }, [transcript.length]);

  return (
    <aside className="flex h-full w-full flex-col gap-4 overflow-hidden border-l border-stone-800 bg-[#12100d] p-4 text-stone-200">
      {/* Below xl the left rail is hidden, so the brief and bundle live here. */}
      <BriefCard className="max-h-56 shrink-0 xl:hidden" />
      <OpposingCard className="max-h-56 shrink-0 xl:hidden" />
      <AuthoritiesCard className="max-h-64 shrink-0 xl:hidden" />

      <div className="flex min-h-0 flex-1 flex-col rounded-lg border border-stone-800 bg-stone-900/60 p-3">
        <CardHeading>Transcript</CardHeading>
        <div ref={scrollRef} className="mt-2 min-h-0 flex-1 space-y-3 overflow-y-auto pr-1">
          {transcript.length === 0 && (
            <p className="text-xs text-stone-500">
              The record is empty. Address the court to begin.
            </p>
          )}
          {transcript.map((t, i) => (
            <div key={i} className="text-sm">
              <span className={`font-semibold ${SPEAKER_STYLE[t.speaker].className}`}>
                {SPEAKER_STYLE[t.speaker].label}
              </span>
              <span className="text-stone-300">{t.text}</span>
            </div>
          ))}
        </div>
        {lastLatencyMs !== null && (
          <p className="mt-2 text-right text-[10px] text-stone-600">
            bench latency {Math.round(lastLatencyMs)}ms
          </p>
        )}
      </div>
    </aside>
  );
}
