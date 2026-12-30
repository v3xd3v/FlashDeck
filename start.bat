@echo off
cd /d "%~dp0"

if not exist "backend\.venv\Scripts\python.exe" (
  echo [FlashDeck] Creating backend\.venv...
  python -m venv backend\.venv
  backend\.venv\Scripts\pip.exe install -r backend\requirements.txt
)

if not exist "node_modules" (
  echo [FlashDeck] Installing npm dependencies...
  call npm install
)

call npm run start
