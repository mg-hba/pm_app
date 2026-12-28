"""
One-tap diagnostic launcher optimized for Pydroid 3 & Android offline SQLite mode.
Prevents silent crashes by:
  1. Installing global crash & thread hooks immediately before module imports
  2. Forcing offline SQLite cleanly when on Android (unless SQL_HOST is explicitly set)
  3. Verifying writable external database/storage/logs directories
  4. Printing actionable error diagnostics both to stdout and `../pm_logs/pm_runtime.log`
"""

from __future__ import annotations

import os
import socket
import sys
import threading
import traceback
import webbrowser
from pathlib import Path

ROOT_DIR = Path(__file__).resolve().parent
if str(ROOT_DIR) not in sys.path:
    sys.path.insert(0, str(ROOT_DIR))

os.environ.setdefault("PM_RUNTIME_ENV", "pydroid3")
if not os.environ.get("SQL_HOST") and not os.environ.get("PG_HOST"):
    os.environ.setdefault("PM_FORCE_SQLITE", "1")

from db_manager.forensic_logger import install_global_crash_hooks, log_event

install_global_crash_hooks()


def find_free_port(preferred: int = 8080) -> int:
    for port in (preferred, 8081, 8088, 5055, 5000):
        with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
            if s.connect_ex(("127.0.0.1", port)) != 0:
                return port
    return 8099


def main() -> None:
    try:
        from config import APP_NAME, APP_VERSION, DATABASE_PATH, LOGS_DIR, UPLOADS_DIR
        from db_manager import get_backend_info, init_database
        from server import run_server

        for d in (DATABASE_PATH.parent, UPLOADS_DIR, LOGS_DIR):
            d.mkdir(parents=True, exist_ok=True)

        init_database()
        binfo = get_backend_info()
        port = find_free_port(8080)
        url = f"http://127.0.0.1:{port}"

        print("=" * 54, flush=True)
        print(f"{APP_NAME} - v{APP_VERSION}", flush=True)
        print(f"Environment: Android / Pydroid 3 ({binfo['backend']})", flush=True)
        print(f"Database:    {DATABASE_PATH}", flush=True)
        print(f"Storage:     {UPLOADS_DIR}", flush=True)
        print(f"Crash Log:   {LOGS_DIR / 'pm_runtime.log'}", flush=True)
        print(f"Open URL:    {url}", flush=True)
        print("=" * 54, flush=True)

        def _open_browser() -> None:
            try:
                webbrowser.open(url)
            except Exception:
                pass

        threading.Timer(1.4, _open_browser).start()
        run_server(host="127.0.0.1", port=port, prefer_flask=True)
    except KeyboardInterrupt:
        print("\nServer stopped cleanly.", flush=True)
    except Exception as exc:  # noqa: BLE001
        log_event("CRITICAL", "pydroid3_launcher", f"Pydroid3 launcher failed: {exc}", exc=exc)
        print("\n[ERROR] سامانه به دلیل خطا متوقف شد / Launcher Error:", flush=True)
        traceback.print_exc()
        if sys.stdin and sys.stdin.isatty():
            input("\nPress Enter to close...")
        sys.exit(1)


if __name__ == "__main__":
    main()
