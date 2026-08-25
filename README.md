# MootLM — AI Moot Court Trainer

Practice oral advocacy before a lifelike 3D AI judge, with live coaching and
scores, grounded in real law (Uganda-first: 1995 Constitution, Laws.Africa
statutes, ULII judgments).

## Setup

### Docker (one command)

```bash
cp .env.example .env   # add at least one LLM key
docker compose up -d --build
```

Then open http://localhost:3000 in **Chrome**. Full details — how the image is
built, how secrets are injected, and how to move the app to another machine —
are in [DOCKER.md](DOCKER.md).

### Local Node

1. `npm install`
2. Copy `.env.example` to `.env.local` and set at least one free LLM key:
   - Groq (recommended, fastest): https://console.groq.com/keys
   - Google AI Studio: https://aistudio.google.com/apikey
   - OpenRouter: https://openrouter.ai/keys
3. `npm run dev` and open http://localhost:3000 in **Chrome**
   (voice input uses the Web Speech API; other browsers get a text box).

## How a session works

Dashboard → pick a law sector → **Start moot session**. A moot problem is
generated, the 3D judge loads, and you hold the button to address the court.
The judge (Groq/Gemini LLM) interjects like a real bench; Kokoro TTS
(in-browser, ~80MB one-time model download) speaks the reply with lip-sync via
TalkingHead. In parallel, a coach model scores each exchange and fills the
right-hand insights panel: what to say, how to say it, and rolling scores.

## Stack

Next.js 16 (webpack build — TalkingHead's dynamic imports aren't
Turbopack-compatible) · Tailwind · TalkingHead + Ready Player Me avatar ·
kokoro-js TTS · Web Speech API STT · zustand · LLM provider abstraction
(`lib/llm/provider.ts`) with Groq → Gemini → OpenRouter fallback.

## Roadmap

- [x] Phase 1 — app shell, LLM provider abstraction
- [x] Phase 2 — 3D courtroom + talking judge
- [x] Phase 3 — live voice loop (STT → judge → TTS lip-sync)
- [x] Phase 4 — insights panel (coaching + scores)
- [x] Phase 5 — legal RAG: Uganda Constitution (354 provisions ingested) + landmark
      cases; local embeddings (transformers.js) with file-based vector store
- [x] Phase 6 — study guides per sector + law library with semantic search
- [x] Phase 7 (interim) — session history in localStorage; Supabase accounts pending
- [ ] Phase 8 — full statute book: URI-space discovery + manifest-driven batch
      ingestion (code complete; the discovery/ingest sweep needs network access
      to commons.laws.africa)

## Legal corpus

The corpus is generated, not committed (`data/corpus/` is gitignored). To
(re)build it:

- `npx tsx scripts/ingest-constitution.ts` — Uganda Constitution via Constitute API
- `npx tsx scripts/ingest-cases.ts` — curated landmark-case summaries
- `npx tsx scripts/discover-acts.ts` — enumerate the Laws.Africa Legislation
  Commons AKN URI space (HEAD probes) into `data/acts-manifest.json`
  (committed; re-runs top up new years only, `--full` resweeps)
- `npx tsx scripts/ingest-acts-pdf.ts` — manifest-driven statute ingestion:
  downloads each consolidation PDF, parses title/chapter from the first page,
  filters Amendment/Appropriation/Supplementary noise, classifies each Act
  into sectors via the LLM chain (cached in the manifest; `[]` fallback when
  no key), embeds locally, and writes per-Act split files
  (`data/corpus/acts/<slug>.json` + `.f32`). Resumable — already-ingested
  Acts are skipped (`--force` redoes). Batch with `--years 1995-2005` /
  `--limit N`; failed or suspicious parses land in `data/ingest-report.json`.
  `--resector` back-fills sector classifications into existing corpus files
  once an LLM key is available, without re-embedding.
- `npx tsx scripts/ingest-laws.ts` — Ugandan Acts via Laws.Africa Content API;
  needs a free education key (`LAWSAFRICA_API_KEY`) from https://edit.laws.africa
- **Note**: ULII's robots.txt signals `ai-input=no` for judgment pages, so MootLM
  does not scrape ULII. Full case-law coverage requires a data agreement with
  ULII / Laws.Africa. The library links students to ULII to read full texts.
