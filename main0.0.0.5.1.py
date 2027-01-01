"""
main0.0.0.5.1.py
----------------
Primary Python entry point for the Comprehensive PM System (v0.0.0.5.1).
Compatible with:
  - Server / Cloud PostgreSQL (structured SQL_* / PG_* params)
  - Android Pydroid 3 / Termux automatic offline SQLite fallback
  - PythonAnywhere.com (WSGI via wsgi.py)
  - Standalone execution serving built React UI from ./dist
"""

from __future__ import annotations

import argparse
import socket
import sys
import threading
import webbrowser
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
    DIST_DIR,
    LOGS_DIR,
    UPLOADS_DIR,
    detect_runtime_environment,
)
from db_manager import get_backend_info, init_database  # noqa: E402
from forms import register_all_forms  # noqa: E402
from server.app import run_server  # noqa: E402


def _find_free_port(preferred: int = 8080) -> int:
    for port in (preferred, 8081, 8088, DEFAULT_PORT, 5000):
        with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
            if s.connect_ex(("127.0.0.1", port)) != 0:
                return port
    return preferred


def main() -> None:
    env_name = detect_runtime_environment()
    default_host = "127.0.0.1" if env_name == "pydroid3" else DEFAULT_HOST
    default_port = _find_free_port(8080) if env_name == "pydroid3" else DEFAULT_PORT

    parser = argparse.ArgumentParser(description=f"{APP_NAME} (v{APP_VERSION})")
    parser.add_argument("--host", default=default_host, help=f"Bind host (default {default_host})")
    parser.add_argument("--port", type=int, default=default_port, help=f"Bind port (default {default_port})")
    parser.add_argument("--stdlib", action="store_true", help="Force built-in stdlib HTTP server")
    parser.add_argument("--open-browser", action="store_true", help="Open web browser automatically")
    args = parser.parse_args()

    try:
        init_database()
        register_all_forms()
        binfo = get_backend_info()
        print(f"=== {APP_NAME} v{APP_VERSION} ({env_name}) ===", flush=True)
        print(f"Database Backend: {binfo['backend']} ({binfo.get('postgres_db') or DATABASE_PATH})", flush=True)
        print(f"Frontend Bundle:  {DIST_DIR} ({'READY' if DIST_DIR.exists() else 'NOT BUILT'})", flush=True)
        print(f"External Storage: {UPLOADS_DIR}", flush=True)
        print(f"External Logs:    {LOGS_DIR}", flush=True)
        print(f"External Backups: {BACKUPS_DIR}", flush=True)
        url = f"http://127.0.0.1:{args.port}"
        print(f"Open in browser:  {url}", flush=True)
        if args.open_browser or env_name == "pydroid3":
            threading.Timer(1.2, lambda: webbrowser.open(url)).start()
        run_server(host=args.host, port=args.port, prefer_flask=not args.stdlib)
    except Exception as exc:  # noqa: BLE001
        log_event("CRITICAL", "startup", f"Fatal crash in main0.0.0.5.1.py: {exc}", exc=exc)
        raise


if __name__ == "__main__":
    main()
