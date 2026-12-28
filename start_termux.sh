#!/data/data/com.termux/files/usr/bin/bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$SCRIPT_DIR"

export PM_RUNTIME_ENV="termux"
export PM_FORCE_SQLITE="${PM_FORCE_SQLITE:-1}"
export PM_HOST="${PM_HOST:-127.0.0.1}"
export PM_PORT="${PM_PORT:-8080}"

echo "=== PM System v0.0.0.4.1 (Termux Launcher) ==="

if ! command -v python3 >/dev/null 2>&1; then
  echo "Installing Python for Termux..."
  pkg update -y && pkg install -y python sqlite
fi

echo "Running environment diagnostic check..."
python3 diagnose_env.py || true

if python3 -c "import flask" >/dev/null 2>&1; then
  echo "Starting server with Flask..."
  exec python3 main0.0.0.4.1.py --host "$PM_HOST" --port "$PM_PORT"
else
  echo "Flask not installed; starting zero-dependency built-in HTTP server (--stdlib)..."
  exec python3 main0.0.0.4.1.py --host "$PM_HOST" --port "$PM_PORT" --stdlib
fi
