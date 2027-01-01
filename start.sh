#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
PORT="${PORT:-8765}"
HOST="${HOST:-127.0.0.1}"
echo "Lancement de PushUp 365 AI sur http://${HOST}:${PORT}"
exec python3 server.py
