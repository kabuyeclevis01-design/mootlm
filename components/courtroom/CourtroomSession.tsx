"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { JudgeAvatar, type JudgeAvatarHandle } from "./JudgeAvatar";
import { BriefPanel, InsightsPanel } from "@/components/insights/InsightsPanel";
import { useSession } from "@/lib/store";
import { createRecognizer, sttSupported } from "@/lib/voice/stt";
import { readJudgeStream, sentences, stripSentinel } from "@/lib/llm/stream-client";
import { HEAR_OPPOSING } from "@/lib/llm/judge";
import { detectCaseMentions } from "@/lib/kb/case-mentions";
import { CaseConfirmBar } from "./CaseConfirmBar";
import { getSector } from "@/lib/sectors";
import { saveSession } from "@/lib/history";
import { synthesize, synthesizeStream, playSpeech, unlockAudio, abortAllSpeech } from "@/lib/voice/tts";

import type { SessionDifficulty } from "@/lib/llm/judge";

/**
 * Stream the bench's reply instead of waiting for the whole ruling.
 *
 * Set to false to fall back to the buffered JSON path, which the route still
 * serves unchanged — a complete rollback without touching the server.
 */
const STREAMING = true;

export function CourtroomSession({
  sessionId,
  sectorId,
  mode = "interactive",
  difficulty = "moderate",
}: {
  sessionId: string;
  sectorId: string;
  mode?: "interactive" | "simulate";
  difficulty?: SessionDifficulty;
}) {
  const judgeRef = useRef<JudgeAvatarHandle>(null);
  const recRef = useRef<ReturnType<typeof createRecognizer>>(null);
  const busyRef = useRef(false);
  const abortRef = useRef(false);
  const abortControllerRef = useRef<AbortController | null>(null);

  const {
    status,
    statusDetail,
    problem,
    transcript,
    setSector,
    setDifficulty,
    setStatus,
    setProblem,
    addEntry,
    setAuthorities,
    setLatency,
    setOpposingPending,
    setMention,
  } = useSession();

  const interrupt = useCallback((interruptionText: string) => {
    if (!["judge-speaking", "counsel-speaking"].includes(useSession.getState().status)) return;
    abortRef.current = true;
    abortControllerRef.current?.abort();
    abortAllSpeech();
    judgeRef.current?.stop();
    setInterim(interruptionText);
    setStatus("listening", "The court is listening…");
  }, [setStatus]);
  const [interim, setInterim] = useState("");
  const [typed, setTyped] = useState("");
  /** The ruling as it streams in, before it lands in the transcript. */
  const [streamingReply, setStreamingReply] = useState("");
  const [micAvailable, setMicAvailable] = useState(true);
  const [judgeVoice, setJudgeVoice] = useState("marlu");
  const [opposingVoice, setOpposingVoice] = useState("astra");
  const [counselVoice, setCounselVoice] = useState("godfrey");
  const sector = getSector(sectorId);

  useEffect(() => {
    setSector(sectorId);
    setDifficulty(difficulty);
    setMicAvailable(sttSupported());
  }, [sectorId, difficulty, setSector, setDifficulty]);

  // Persist the session locally after every exchange.
  const startedAtRef = useRef(Date.now());
  useEffect(() => {
    if (transcript.length === 0) return;
    const { problem: p } = useSession.getState();
    saveSession({
      id: sessionId,
      sectorId,
      difficulty,
      startedAt: startedAtRef.current,
      updatedAt: Date.now(),
      problemTitle: p?.title ?? null,
      problem: p,
      transcript,
      debrief: null, // written by the review page after the session ends
    });
  }, [transcript, sessionId, sectorId, difficulty]);

  // Warm the corpus and the embedding model while the avatar loads. The
  // opening-briefing coach call used to do this incidentally; it's gone, so
  // the first submission would otherwise pay the cold-start cost itself.
  useEffect(() => {
    fetch("/api/warm").catch(() => {});
  }, []);

  // Fetch a moot problem once at session start.
  const problemRequested = useRef(false);
  useEffect(() => {
    if (problem || problemRequested.current) return;
    problemRequested.current = true;
    fetch("/api/problem", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ sectorId, difficulty }),
    })
      .then((r) => r.json())
      .then((d) => {
        if (d.problem) setProblem(d.problem);
        else problemRequested.current = false; // let a retry through
      })
      .catch(() => {
        problemRequested.current = false;
      });
  }, [sectorId, difficulty, problem, setProblem]);

  /**
   * Fetch opposing counsel's submission and put it on the record.
   */
  const fetchOpposing: () => Promise<void> = useCallback(async () => {
    setOpposingPending(true);
    abortRef.current = false;
    abortControllerRef.current = new AbortController();
    try {
      const res = await fetch("/api/opposing", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        signal: abortControllerRef.current.signal,
        body: JSON.stringify({
          sectorId,
          difficulty,
          scope: sessionId,
          problem: useSession.getState().problem ?? undefined,
          transcript: useSession.getState().transcript,
        }),
      });
      const data = await res.json();
      if (res.ok && data.submission) {
        if (mode === "simulate") {
          setStreamingReply(data.submission);
          setStatus("counsel-speaking", "Opposing counsel speaks");
          startListening(true);
          let full = "";
          try {
            for await (const speech of synthesizeStream(data.submission, opposingVoice)) {
              if (abortRef.current) break;
              full += speech.text + " ";
              await playSpeech(speech);
            }
          } catch {
            await new Promise((r) => setTimeout(r, 800));
          }
          if (abortRef.current) {
            addEntry({ speaker: "opposing", text: (full.trim() || "...") + " [interrupted]", at: Date.now() });
          } else {
            addEntry({ speaker: "opposing", text: data.submission, at: Date.now() });
            stopListening(true);
          }
          setStreamingReply("");
        } else {
          addEntry({ speaker: "opposing", text: data.submission, at: Date.now() });
        }
      }
    } catch {
      // The moot continues without them; the bench simply returns to counsel.
    } finally {
      setOpposingPending(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sectorId, sessionId, mode, difficulty, addEntry, setOpposingPending, setStatus, opposingVoice]);

  const handleUtterance = useCallback(
    async (text: string) => {
      if (busyRef.current || !text.trim()) return;
      if (text.trim().split(/\s+/).length < 2) {
        setInterim("");
        setStatus("idle", "The court did not catch that — please speak again");
        return;
      }
      busyRef.current = true;
      setInterim("");
      const entry = { speaker: "counsel" as const, text: text.trim(), at: Date.now() };
      addEntry(entry);
      setStatus("thinking", "The bench considers…");

      const fullTranscript = [...useSession.getState().transcript];

      queueMicrotask(() => {
        const [mention] = detectCaseMentions(text);
        if (mention) setMention({ raw: mention.raw, name: mention.name, year: mention.year });
      });

      let full = "";
      try {
        abortRef.current = false;
        abortControllerRef.current = new AbortController();
        const started = Date.now();
        const res = await fetch("/api/judge", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Accept: STREAMING ? "text/event-stream" : "application/json",
          },
          signal: abortControllerRef.current.signal,
          body: JSON.stringify({
            sectorId,
            difficulty,
            scope: sessionId,
            citedCases: useSession.getState().citedCases,
            problem: useSession.getState().problem ?? undefined,
            transcript: fullTranscript,
          }),
        });
        if (!res.ok) {
          const err = await res.json().catch(() => ({}));
          throw new Error(err.error ?? "Judge unavailable");
        }

        if (!res.headers.get("content-type")?.includes("text/event-stream")) {
          const data = await res.json();
          setLatency(Date.now() - started);
          if (data.authorities) setAuthorities(data.authorities);
          addEntry({ speaker: "judge", text: data.reply, at: Date.now() });
          setStatus("judge-speaking", "The court speaks");
          startListening(true);
          if (mode === "simulate") {
            setStreamingReply(data.reply);
            await judgeRef.current?.say(data.reply, { voice: judgeVoice });
            setStreamingReply("");
          } else {
            await judgeRef.current?.say(data.reply, { voice: judgeVoice });
          }
          stopListening(true);
          setStatus("idle");
          return;
        }

        let firstDelta = 0;
        let failure = "";
        const rawDeltas = (async function* () {
          for await (const ev of readJudgeStream(res)) {
            if (ev.type === "authorities") setAuthorities(ev.authorities);
            else if (ev.type === "error") failure = ev.message;
            else if (ev.type === "delta") {
              if (!firstDelta) {
                firstDelta = Date.now();
                setLatency(firstDelta - started);
                setStatus("judge-speaking", "The court speaks");
                startListening(true);
              }
              yield ev.text;
            }
          }
        })();

        let handover = false;
        let lastPaint = 0;
        const spoken = (async function* () {
          for await (const piece of stripSentinel(
            rawDeltas,
            HEAR_OPPOSING,
            () => {
              handover = true;
            }
          )) {
            if (abortRef.current) break;
            full += piece;
            const now = Date.now();
            if (now - lastPaint > 100) {
              lastPaint = now;
              setStreamingReply(full);
            }
            yield piece;
          }
        })();

        if (mode === "simulate") {
          await judgeRef.current?.say(sentences(spoken), { voice: judgeVoice });
        } else {
          await judgeRef.current?.say(sentences(spoken), { voice: judgeVoice });
        }

        setStreamingReply(full);
        setStreamingReply("");
        if (!full.trim() && !abortRef.current) throw new Error(failure || "The bench said nothing");
        
        if (abortRef.current) {
          addEntry({ speaker: "judge", text: (full.trim() || "...") + " [interrupted]", at: Date.now() });
        } else {
          addEntry({ speaker: "judge", text: full.trim(), at: Date.now() });
          stopListening(true);
        }

        if (handover && !abortRef.current) {
          setStatus("idle", "Counsel for the other side replies…");
          await fetchOpposing();
        } else if (!abortRef.current) {
          setStatus("idle");
        }
      } catch (err) {
        if (err instanceof Error && err.name === "AbortError") {
          if (full.trim()) addEntry({ speaker: "judge", text: full.trim() + " [interrupted]", at: Date.now() });
          return;
        }
        setStreamingReply("");
        setStatus("error", err instanceof Error ? err.message : "Something failed");
      } finally {
        busyRef.current = false;
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [sectorId, sessionId, mode, difficulty, addEntry, setStatus, setAuthorities, setLatency, setMention, fetchOpposing, judgeVoice]
  );

  const simulateTurn = useCallback(async () => {
    if (busyRef.current) return;
    busyRef.current = true;
    abortRef.current = false;
    abortControllerRef.current = new AbortController();
    setStatus("thinking", "Counsel prepares submission…");

    try {
      const state = useSession.getState();
      const res = await fetch("/api/counsel", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        signal: abortControllerRef.current.signal,
        body: JSON.stringify({
          sectorId,
          difficulty,
          scope: sessionId,
          problem: state.problem ?? undefined,
          transcript: state.transcript,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? "Counsel unavailable");

      const text = data.submission;
      setStatus("counsel-speaking", "Counsel speaks");
      setStreamingReply(text);
      startListening(true);
      
      let full = "";
      try {
        for await (const speech of synthesizeStream(text, counselVoice)) {
          if (abortRef.current) break;
          full += speech.text + " ";
          await playSpeech(speech);
        }
      } catch {
        await new Promise((r) => setTimeout(r, 800));
      }

      setStreamingReply("");
      if (abortRef.current) {
         void handleUtterance((full.trim() || "...") + " [interrupted]");
      } else {
         stopListening(true);
         void handleUtterance(text);
      }
    } catch (err) {
      if (err instanceof Error && err.name === "AbortError") return;
      setStatus("error", err instanceof Error ? err.message : "Simulation failed");
    } finally {
      busyRef.current = false;
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sectorId, sessionId, setStatus, handleUtterance, counselVoice]);

  useEffect(() => {
    if (mode !== "simulate") return;
    if (status !== "idle" || busyRef.current) return;
    if (!problem) return; // wait for problem to load

    const len = transcript.length;
    // Trigger automatically ONLY if it's the counsel's turn (last speaker was judge or opposing).
    // The very first turn (len === 0) is triggered manually via the "Start Simulation" button 
    // to unlock the Web Audio API context.
    if (len > 0 && (transcript[len - 1].speaker === "judge" || transcript[len - 1].speaker === "opposing")) {
      void simulateTurn();
    }
  }, [mode, status, problem, transcript, simulateTurn]);

  const startListening = useCallback((silent: boolean | React.SyntheticEvent = false) => {
    const isSilent = silent === true;
    if (recRef.current) return;
    const rec = createRecognizer({
      onInterim: (text) => {
        const currentStatus = useSession.getState().status;
        if (["judge-speaking", "counsel-speaking"].includes(currentStatus)) {
          if (text.trim().length > 3) {
            interrupt(text);
          }
        } else {
          setInterim(text);
        }
      },
      onFinal: (text) => void handleUtterance(text),
      onEnd: () => {
        recRef.current = null;
        if (!busyRef.current) setStatus("idle");
      },
      onError: (err) => {
        if (!isSilent) setStatus("error", err === "not-allowed" ? "Microphone permission denied" : `Mic error: ${err}`);
      },
    });
    if (!rec) {
      setMicAvailable(false);
      return;
    }
    recRef.current = rec;
    if (!isSilent) setStatus("listening", "The court is listening…");
    try { rec.start(); } catch {}
  }, [handleUtterance, setStatus, interrupt]);

  const stopListening = useCallback((cancel: boolean | React.SyntheticEvent = false) => {
    const isCancel = cancel === true;
    const rec = recRef.current;
    if (!rec) return;
    // Acknowledge the release immediately — recognition finalization can lag.
    if (!busyRef.current && !isCancel) setStatus("thinking", "The bench considers…");
    try { rec.stop(); } catch {}
    // If final results haven't arrived shortly after release, submit what we
    // heard (final + interim) rather than keep the court waiting. 250ms is a
    // floor on every turn where Chrome is slow to finalise, so it is kept
    // tight — the interim text is already accurate enough to submit.
    setTimeout(() => {
      if (recRef.current !== rec) return; // onend already handled it
      const text = rec.getText();
      rec.markDelivered();
      recRef.current = null;
      try {
        rec.abort();
      } catch {}
      if (isCancel) {
        if (!busyRef.current) setStatus("idle");
        return;
      }
      if (text) void handleUtterance(text);
      else if (!busyRef.current) setStatus("idle");
    }, 250);
  }, [handleUtterance, setStatus]);

  // Spacebar push-to-talk, mirroring the hold-to-speak button.
  useEffect(() => {
    if (!micAvailable) return;
    const isTyping = (t: EventTarget | null) =>
      t instanceof HTMLElement && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.isContentEditable);
    const down = (e: KeyboardEvent) => {
      if (e.code !== "Space" || e.repeat || isTyping(e.target)) return;
      e.preventDefault();
      startListening();
    };
    const up = (e: KeyboardEvent) => {
      if (e.code !== "Space" || isTyping(e.target)) return;
      e.preventDefault();
      stopListening();
    };
    window.addEventListener("keydown", down);
    window.addEventListener("keyup", up);
    return () => {
      window.removeEventListener("keydown", down);
      window.removeEventListener("keyup", up);
    };
  }, [micAvailable, startListening, stopListening]);

  const submitTyped = useCallback(() => {
    if (!typed.trim()) return;
    const text = typed;
    setTyped("");
    void handleUtterance(text);
  }, [typed, handleUtterance]);

  const listening = status === "listening";
  const busy = status === "thinking" || status === "judge-speaking" || status === "counsel-speaking";

  return (
    <div className="flex h-dvh flex-col bg-[#0d0b09] text-stone-100">
      <header className="flex items-center justify-between border-b border-stone-800 px-4 py-2">
        <Link href="/dashboard" className="text-sm text-stone-500 hover:text-stone-300">
          ← Chambers
        </Link>
        <div className="flex items-center gap-2 text-sm text-stone-400">
          <span>{sector?.emoji} {sector?.name ?? "Moot Session"}</span>
          <span
            className={`rounded-full px-2 py-0.5 text-xs font-medium border ${
              difficulty === "easy"
                ? "border-emerald-700/60 bg-emerald-950/40 text-emerald-300"
                : difficulty === "supreme"
                ? "border-rose-700/60 bg-rose-950/40 text-rose-300"
                : "border-amber-700/60 bg-amber-950/40 text-amber-300"
            }`}
          >
            {difficulty === "easy"
              ? "🟢 Easy"
              : difficulty === "supreme"
              ? "🔥 Supreme"
              : "🟡 Moderate"}
          </span>
        </div>
        <div className="flex items-center gap-3">
          <div className="flex flex-wrap gap-2">
            <select 
              value={judgeVoice} 
              onChange={e => setJudgeVoice(e.target.value)}
              className="rounded-md border border-stone-700 bg-stone-900 px-2 py-1 text-xs text-stone-300 outline-none focus:border-amber-600"
            >
              <option value="marlu">Judge: Marlu</option>
              <option value="godfrey">Judge: Godfrey</option>
              <option value="astra">Judge: Astra</option>
              <option value="orion">Judge: Orion</option>
              <option value="belle">Judge: Belle</option>
            </select>
            <select 
              value={opposingVoice} 
              onChange={e => setOpposingVoice(e.target.value)}
              className="rounded-md border border-stone-700 bg-stone-900 px-2 py-1 text-xs text-stone-300 outline-none focus:border-amber-600"
            >
              <option value="marlu">Opposing: Marlu</option>
              <option value="godfrey">Opposing: Godfrey</option>
              <option value="astra">Opposing: Astra</option>
              <option value="orion">Opposing: Orion</option>
              <option value="belle">Opposing: Belle</option>
            </select>
            <select 
              value={counselVoice} 
              onChange={e => setCounselVoice(e.target.value)}
              className="rounded-md border border-stone-700 bg-stone-900 px-2 py-1 text-xs text-stone-300 outline-none focus:border-amber-600"
            >
              <option value="marlu">Counsel: Marlu</option>
              <option value="godfrey">Counsel: Godfrey</option>
              <option value="astra">Counsel: Astra</option>
              <option value="orion">Counsel: Orion</option>
              <option value="belle">Counsel: Belle</option>
            </select>
          </div>
          <span className="hidden w-24 text-right text-xs text-stone-600 sm:inline">
            {statusDetail || status}
          </span>
          {transcript.length > 0 && (
            <Link
              href={`/session/${sessionId}/review`}
              className="rounded-md border border-stone-700 px-3 py-1 text-xs text-stone-300 hover:border-amber-600/60 hover:text-amber-300"
            >
              Rise &amp; review
            </Link>
          )}
        </div>
      </header>

      <div className="flex min-h-0 flex-1">
        {/* Brief + authorities (desktop) */}
        <div className="hidden w-80 shrink-0 xl:block">
          <BriefPanel sessionId={sessionId} sectorId={sectorId} />
        </div>

        {/* Courtroom */}
        <div className="relative min-w-0 flex-1">
          <JudgeAvatar
            ref={judgeRef}
            onReady={() => setStatus("idle")}
            onProgress={(label) => setStatus("loading-avatar", label)}
            onError={() => setStatus("idle", "Audio-only mode")}
          />

          {/* Status / interim / subtitle overlay. While the judge speaks, show
              the ruling text immediately — audio synthesis lags a moment. */}
          {(interim || busy || status === "loading-avatar") && (
            <div className="absolute inset-x-0 bottom-24 flex justify-center px-6">
              <div className="max-h-40 max-w-xl overflow-y-auto rounded-lg bg-black/60 px-4 py-2 text-center text-sm text-stone-200 backdrop-blur">
                {status === "judge-speaking" || status === "counsel-speaking"
                  ? streamingReply ||
                    [...transcript].reverse().find((t) => t.speaker === "judge")?.text ||
                    statusDetail
                  : status === "loading-avatar"
                    ? statusDetail
                    : interim || statusDetail}
              </div>
            </div>
          )}

          {/* Which authority did counsel mean? Sits above the controls, never
              takes focus, and appears while the judge is still speaking — so
              confirming costs no turn time. */}
          <div className="pointer-events-none absolute inset-x-0 bottom-24 flex justify-center px-6">
            <CaseConfirmBar sessionId={sessionId} />
          </div>

          {/* Controls */}
          <div className="absolute inset-x-0 bottom-4 flex items-center justify-center gap-3 px-6">
            {mode === "simulate" ? (
              transcript.length === 0 ? (
                <button
                  onClick={() => {
                    unlockAudio();
                    void simulateTurn();
                  }}
                  disabled={busy || status === "loading-avatar"}
                  className="rounded-full bg-amber-500 px-8 py-4 font-medium text-stone-950 shadow-lg hover:bg-amber-400 disabled:opacity-40"
                >
                  Start Simulation
                </button>
              ) : (
                <div className="rounded-full bg-stone-900/80 px-8 py-4 text-sm font-medium text-stone-400 shadow-lg backdrop-blur">
                  Simulation in progress...
                </div>
              )
            ) : micAvailable ? (
              <button
                onMouseDown={startListening}
                onMouseUp={stopListening}
                onTouchStart={startListening}
                onTouchEnd={stopListening}
                disabled={busy || status === "loading-avatar"}
                className={`select-none rounded-full px-8 py-4 font-medium shadow-lg transition ${
                  listening
                    ? "scale-105 bg-red-600 text-white"
                    : "bg-amber-500 text-stone-950 hover:bg-amber-400 disabled:opacity-40"
                }`}
              >
                {listening ? "Release to submit" : "Hold to address the court (or hold Space)"}
              </button>
            ) : (
              <div className="flex w-full max-w-xl gap-2">
                <input
                  value={typed}
                  onChange={(e) => setTyped(e.target.value)}
                  onKeyDown={(e) => e.key === "Enter" && submitTyped()}
                  disabled={busy}
                  placeholder="My Lord, I submit that…  (voice needs Chrome)"
                  className="flex-1 rounded-lg border border-stone-700 bg-stone-900 px-4 py-3 text-sm outline-none focus:border-amber-600"
                />
                <button
                  onClick={submitTyped}
                  disabled={busy || !typed.trim()}
                  className="rounded-lg bg-amber-500 px-5 py-3 text-sm font-medium text-stone-950 hover:bg-amber-400 disabled:opacity-40"
                >
                  Submit
                </button>
              </div>
            )}
          </div>

          {status === "error" && (
            <div className="absolute inset-x-0 top-4 flex justify-center">
              <div className="rounded-lg bg-red-950/80 px-4 py-2 text-sm text-red-200">
                {statusDetail}
              </div>
            </div>
          )}
        </div>

        {/* Insights panel (desktop) */}
        <div className="hidden w-96 shrink-0 lg:block">
          <InsightsPanel />
        </div>
      </div>
    </div>
  );
}
