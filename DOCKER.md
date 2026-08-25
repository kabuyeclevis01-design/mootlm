# Running MootLM in Docker

One command, from a clean machine with Docker installed:

```bash
docker compose up -d --build
```

Then open **http://localhost:3000 in Chrome** (voice input needs the Web Speech
API; other browsers fall back to a text box).

The first build takes ~3–6 minutes (native modules compile). Later starts are
seconds.

---

## What you need before the first run

1. **Docker Desktop** (macOS/Windows) or Docker Engine + Compose v2 (Linux).
2. **A `.env` file in the project root.** Copy the template and fill in at least
   one LLM key:

   ```bash
   cp .env.example .env
   ```

   | Variable | Required | What it does |
   |---|---|---|
   | `GROQ_API_KEY` | one of the three | Fastest judge — recommended. https://console.groq.com/keys |
   | `GEMINI_API_KEY` | one of the three | Google AI Studio free tier. https://aistudio.google.com/apikey |
   | `OPENROUTER_API_KEY` | one of the three | Many free models. https://openrouter.ai/keys |
   | `LLM_PROVIDER` | **yes** | Which provider is tried first. Use `openrouter` — see the model note below. |
   | `GROQ_MODEL` / `GEMINI_MODEL` / `OPENROUTER_MODEL` | **yes** | Model overrides — the in-code defaults are dead. See below. |
   | `LAWSAFRICA_API_KEY` | no | Only for re-running statute ingestion. |
   | `MOOTLM_PORT` | no | Host port to publish on. Default `3000`. |
   | `KB_BACKEND=files` | no | Force the file corpus instead of `data/kb.sqlite`. |
   | `MOOTLM_DB_READONLY=1` | no | Refuse all knowledge-base writes. |

### A required note on models

The model names hardcoded in `lib/llm/provider.ts` have all been retired by
their providers, so a stock checkout fails with a 404 from whichever provider it
reaches. `.env.example` therefore pins working replacements:

```
LLM_PROVIDER=openrouter
GROQ_MODEL=openai/gpt-oss-120b
GEMINI_MODEL=gemini-3.6-flash
OPENROUTER_MODEL=meta-llama/llama-3.3-70b-instruct
```

`openrouter` leads deliberately. The app's routes budget tight completions
(`maxTokens: 300` for the judge, `600` for problem generation), and both
remaining Groq and Gemini options are *reasoning* models that spend that budget
on hidden thinking before emitting any answer — the judge then replies with a
sentence fragment, and problem generation returns unparseable half-JSON. The
Llama model on OpenRouter does not think, so it fits the budget.

This is an app-level issue rather than a Docker one — it bites `npm run dev`
identically. The durable fix is to update the defaults in
`lib/llm/provider.ts` and raise the token budgets if you want a reasoning model.

3. **The `data/` directory** — the legal knowledge base. It is gitignored and
   *not* baked into the image, so a fresh `git clone` has no corpus. Either copy
   it across (see [Moving to another PC](#moving-to-another-pc)) or rebuild it
   with the ingestion scripts (see below).

---

## How the setup works

```
docker-compose.yml
  └── service "mootlm"  ──build──▶ Dockerfile (3 stages)
        ├── env_file: .env               secrets injected at container start
        ├── ports: ${MOOTLM_PORT}:3000
        └── volumes:
              ./data  ▶ /app/data                     (bind mount, host-owned)
              hf-cache ▶ /root/.cache/huggingface      (named volume)
```

**The image** (`Dockerfile`) is built in three stages:

- `deps` — installs `node_modules` from `package-lock.json` with a C++ toolchain
  present, so `better-sqlite3`, `sqlite-vec` and `onnxruntime-node` produce
  Linux binaries for the container's architecture. This is exactly why your host
  `node_modules` is excluded via `.dockerignore` — macOS `.node` files would
  crash inside the container.
- `builder` — runs `npm run build` (webpack, per `AGENTS.md`; TalkingHead's
  dynamic imports are not Turbopack-compatible).
- `runner` — the final image. Base is `node:22-bookworm-slim`, not Alpine,
  because all three native dependencies link against glibc.

The final stage copies the whole built tree rather than Next.js's standalone
bundle, because two runtime reads escape file tracing: `lib/kb/schema.sql` is
read from `process.cwd()`, and transformers.js loads its wasm/`.node` binaries
straight out of `node_modules`.

**Environment variables** are never baked into the image. Every key is read at
request time (`lib/llm/provider.ts` looks them up per call), so the image
contains no secrets and `.env` stays on the host. Changing a key is:

```bash
docker compose up -d
```

No rebuild — the container restarts with the new values.

**Data lives on the host.** `./data` is bind-mounted, so `data/kb.sqlite`
(63MB), `data/corpus/` and user uploads are ordinary files you can back up,
inspect or replace without touching the image. The embedding model
(`Xenova/all-MiniLM-L6-v2`, ~25MB) downloads on first use into the `hf-cache`
named volume, which survives rebuilds. The Kokoro TTS model (~80MB) is
downloaded by the *browser*, not the server, and is cached by Chrome.

---

## Everyday commands

```bash
docker compose up -d --build     # build + start (the one command)
docker compose logs -f           # follow logs
docker compose ps                # status
docker compose restart           # restart after an .env change
docker compose down              # stop and remove the container
docker compose up -d --build --force-recreate   # rebuild after code changes
```

Run a knowledge-base script inside the container:

```bash
docker compose exec mootlm npm run kb:doctor
```

```bash
docker compose exec mootlm npm run kb:bench
```

Rebuild `data/kb.sqlite` from `data/corpus/` (writes to the host's `data/`):

```bash
docker compose exec mootlm npm run kb:migrate
```

Open a shell in the container:

```bash
docker compose exec mootlm bash
```

---

## Moving to another PC

The knowledge base and your keys are gitignored, so `git clone` alone is not
enough. Two options.

### Option A — one tarball (recommended)

On this machine:

```bash
./scripts/export-bundle.sh
```

That writes `mootlm-bundle.tar.gz` next to the project: source + `.env` +
`data/` (minus `data/pdfs`, 475MB of source PDFs only needed to re-run
ingestion, and minus `node_modules`/`.next`, which are rebuilt anyway).

On the other PC:

```bash
mkdir MootLM && tar -xzf mootlm-bundle.tar.gz -C MootLM && cd MootLM
```

```bash
docker compose up -d --build
```

The tarball contains real API keys — move it over a channel you trust.

### Option B — git clone + data copy

```bash
git clone <your-remote> MootLM && cd MootLM
```

Then copy `.env` and the `data/` directory from this machine into the clone, and
run `docker compose up -d --build`.

### Option C — fully offline (no npm install on the target)

Export the built image itself instead of rebuilding:

```bash
docker compose build && docker save mootlm:latest | gzip > mootlm-image.tar.gz
```

On the target, alongside a copy of `docker-compose.yml`, `.env` and `data/`:

```bash
gunzip -c mootlm-image.tar.gz | docker load && docker compose up -d
```

Note that a Docker image is architecture-specific — an image built on an Apple
Silicon Mac will not run on an x86 PC. Use option A or B when the two machines
differ, or build with `docker build --platform linux/amd64`.

---

## Rebuilding the corpus from scratch

Only needed if you did not copy `data/` across. Inside the container:

```bash
docker compose exec mootlm npx tsx scripts/ingest-constitution.ts
```

```bash
docker compose exec mootlm npx tsx scripts/ingest-cases.ts
```

```bash
docker compose exec mootlm npm run kb:migrate
```

Full statute ingestion (`scripts/discover-acts.ts` then
`scripts/ingest-acts-pdf.ts`) needs network access to commons.laws.africa and
takes hours — see the corpus section of [README.md](README.md).

---

## Troubleshooting

| Symptom | Cause / fix |
|---|---|
| `env file .env not found` | `cp .env.example .env` and add a key. |
| Judge replies with "No LLM provider configured" | No key set, or `.env` was edited without `docker compose up -d`. |
| `404 ... model does not exist` / `no longer available` | Stale model defaults — set the model vars from [the model note](#a-required-note-on-models). |
| Judge replies are cut off mid-sentence | A reasoning model is eating the 300-token budget. Use `LLM_PROVIDER=openrouter`. |
| Library search returns nothing | `data/` is empty — copy it over or rebuild the corpus. |
| `kb: SQLite retrieval failed, falling back to the file corpus` in logs | `data/kb.sqlite` is missing or was built on an incompatible SQLite; run `npm run kb:migrate` in the container. The app still works, more slowly. |
| Port 3000 already taken | Set `MOOTLM_PORT=3001` in `.env`, then `docker compose up -d`. |
| Voice input does nothing | Not Chrome. The Web Speech API is Chrome-only here. |
| Slow first judge reply | One-time embedding-model download into the `hf-cache` volume. |
| `Exec format error` on start | The image was built for a different CPU architecture — rebuild on the target machine. |

The container runs as root so it can write to the bind-mounted `data/`
(uploads, SQLite WAL) regardless of host file ownership. That is a deliberate
trade for a single-user local app; do not expose this container to a network
you do not control — there is no authentication in front of it.
