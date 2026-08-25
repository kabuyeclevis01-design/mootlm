#!/usr/bin/env bash
# Pack MootLM for transfer to another machine.
#
#   ./scripts/export-bundle.sh [outdir]
#
# Produces mootlm-bundle.tar.gz containing the source, the .env secrets and the
# data/ knowledge base — everything `docker compose up -d --build` needs on the
# target machine. Excluded: node_modules, .next, .git and data/pdfs (475MB of
# source PDFs only needed to re-run ingestion).
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
OUT="${1:-$ROOT/..}"
NAME="mootlm-bundle.tar.gz"

cd "$ROOT"
[ -f .env ] || { echo "No .env found — copy .env.example to .env and fill it in first." >&2; exit 1; }

echo "Packing $ROOT -> $OUT/$NAME"
tar --exclude='./node_modules' \
    --exclude='./.next' \
    --exclude='./.git' \
    --exclude='./data/pdfs' \
    --exclude='./coverage' \
    --exclude='*.tsbuildinfo' \
    --exclude='.DS_Store' \
    --exclude='./data/kb.sqlite-shm' \
    -czf "$OUT/$NAME" -C "$ROOT" .

echo "Done: $OUT/$NAME ($(du -h "$OUT/$NAME" | cut -f1))"
echo
echo "On the other PC:"
echo "  mkdir MootLM && tar -xzf $NAME -C MootLM && cd MootLM"
echo "  docker compose up -d --build"
