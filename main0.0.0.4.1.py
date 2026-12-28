"""
main0.0.0.4.1.py
----------------
Primary Python entry point for the Comprehensive PM System (v0.0.0.4.1).
Compatible with:
  - Server / Cloud PostgreSQL (structured SQL_* / PG_* params)
  - Android Pydroid 3 / Termux automatic offline SQLite fallback
  - PythonAnywhere.com (WSGI via wsgi.py)
"""

from __future__ import annotations

import argparse
import sys
from pathlib import Path

ROOT_DIR = Path(__file__).resolve().parent
if str(ROOT_DIR) not in sys.path:
    sys.path.insert(0, str(ROOT_DIR))

from db_manager.forensic_logger import install_global_crash_hooks, log_event

install_global_crash_hooks()

from config import (  # noqa: E402
    APP_NAME,
    APP_VERSION,
    BACKUPS_DIR,
    DATABASE_PATH,
    DEFAULT_HOST,
    DEFAULT_PORT,
    LOGS_DIR,
    UPLOADS_DIR,
    detect_runtime_environment,
)
from db_manager import get_backend_info, init_database  # noqa: E402
from server.app import run_server  # noqa: E402


def main() -> None:
    parser = argparse.ArgumentParser(description=f"{APP_NAME} (v{APP_VERSION})")
    parser.add_argument("--host", default=DEFAULT_HOST, help="Bind host (default 0.0.0.0)")
    parser.add_argument("--port", type=int, default=DEFAULT_PORT, help="Bind port")
    parser.add_argument("--stdlib", action="store_true", help="Force built-in stdlib HTTP server")
    args = parser.parse_args()

    try:
        init_database()
        binfo = get_backend_info()
        env_name = detect_runtime_environment()
        print(f"=== {APP_NAME} v{APP_VERSION} ({env_name}) ===", flush=True)
        print(f"Database Backend: {binfo['backend']} ({binfo.get('postgres_db') or DATABASE_PATH})", flush=True)
        print(f"External Storage: {UPLOADS_DIR}", flush=True)
        print(f"External Logs:    {LOGS_DIR}", flush=True)
        print(f"External Backups: {BACKUPS_DIR}", flush=True)
        print(f"Open in browser:  http://127.0.0.1:{args.port}", flush=True)
        run_server(host=args.host, port=args.port, prefer_flask=not args.stdlib)
    except Exception as exc:  # noqa: BLE001
        log_event("CRITICAL", "startup", f"Fatal crash in main0.0.0.4.1.py: {exc}", exc=exc)
        raise


if __name__ == "__main__":
    main()
