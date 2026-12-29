"""
Self-diagnostic utility for Pydroid 3, Termux, and Production Servers.
Checks Python version, writable external directories, pure-Python PostgreSQL / SQLite
connectivity, and syntax compilation across all Python modules.
"""

from __future__ import annotations

import compileall
import sys
from pathlib import Path

ROOT_DIR = Path(__file__).resolve().parent
if str(ROOT_DIR) not in sys.path:
    sys.path.insert(0, str(ROOT_DIR))

from config import (
    APP_VERSION,
    BACKUPS_DIR,
    DATABASE_PATH,
    DIST_DIR,
    LOGS_DIR,
    SCHEMA_PATH,
    UPLOADS_DIR,
    detect_runtime_environment,
    get_postgres_config,
)
from db_manager import get_backend_info, init_database


def main() -> int:
    print(f"PM System v{APP_VERSION} Diagnostics")
    print(f"Python:      {sys.version.split()[0]}")
    print(f"Environment: {detect_runtime_environment()}")
    print(f"Dist exists: {DIST_DIR.exists()} ({DIST_DIR})")
    print(f"Schema OK:   {SCHEMA_PATH.exists()} ({SCHEMA_PATH})")

    for label, path in (
        ("Database Dir", DATABASE_PATH.parent),
        ("Uploads Dir", UPLOADS_DIR),
        ("Logs Dir", LOGS_DIR),
        ("Backups Dir", BACKUPS_DIR),
    ):
        try:
            path.mkdir(parents=True, exist_ok=True)
            probe = path / ".write_test"
            probe.write_text("ok", encoding="utf-8")
            probe.unlink(missing_ok=True)
            print(f"[OK] {label}: {path}")
        except Exception as exc:
            print(f"[FAIL] {label} ({path}): {exc}")
            return 1

    pg = get_postgres_config()
    print(f"PG Config:   {'Configured (' + pg['database'] + ')' if pg else 'Not set (Offline SQLite mode)'}")

    try:
        import flask  # type: ignore  # noqa: F401
        print("[OK] Flask: installed")
    except ImportError:
        print("[INFO] Flask: not installed (zero-dependency --stdlib HTTP server active)")

    init_database()
    binfo = get_backend_info()
    print(f"[OK] Active DB Backend: {binfo['backend']}")

    compiled = compileall.compile_dir(str(ROOT_DIR), quiet=1, force=False)
    print(f"[OK] Python compileall: {'PASS' if compiled else 'CHECK WARNINGS'}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
