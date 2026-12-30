#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"

if [ ! -d "backend/.venv" ]; then
  echo "[FlashDeck] Создаю backend/.venv..."
  python3 -m venv backend/.venv
  backend/.venv/bin/pip install -q -r backend/requirements.txt
fi

if [ ! -d "node_modules" ]; then
  echo "[FlashDeck] Ставлю npm-зависимости..."
  npm install
fi

exec npm run start
