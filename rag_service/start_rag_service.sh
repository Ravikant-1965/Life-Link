#!/usr/bin/env bash
# start_rag_service.sh - Launches the LifeLink Python RAG microservice on port 8000
set -e

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$SCRIPT_DIR"

if [ -n "${PORT:-}" ] || [ -n "${RENDER:-}" ]; then
    HOST="0.0.0.0"
else
    HOST="${RAG_HOST:-127.0.0.1}"
fi
APP_PORT="${PORT:-${RAG_PORT:-8000}}"

if [ -x "./venv/bin/uvicorn" ]; then
    UVICORN_BIN="./venv/bin/uvicorn"
else
    UVICORN_BIN="uvicorn"
fi

echo "Starting LifeLink Python RAG Microservice on http://${HOST}:${APP_PORT}..."
exec "$UVICORN_BIN" main:app --host "$HOST" --port "$APP_PORT"
