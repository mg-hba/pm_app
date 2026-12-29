"""
WSGI entry point for PythonAnywhere.com and private Linux servers (Gunicorn / uWSGI).
Installs early crash hooks and logs any WSGI startup or runtime exception to stderr,
external log file, and `app_logs`.
"""

from __future__ import annotations

import json
import sys
from pathlib import Path
from typing import Any, Callable, Iterable

PROJECT_ROOT = Path(__file__).resolve().parent
if str(PROJECT_ROOT) not in sys.path:
    sys.path.insert(0, str(PROJECT_ROOT))

from db_manager.forensic_logger import install_global_crash_hooks, log_event

install_global_crash_hooks()

try:
    from server import create_flask_app

    _flask_app = create_flask_app()
except Exception as startup_exc:  # noqa: BLE001
    log_event("CRITICAL", "wsgi_startup", f"Failed to initialize WSGI application: {startup_exc}", exc=startup_exc, write_db=False)
    raise


def application(environ: dict[str, Any], start_response: Callable[..., Any]) -> Iterable[bytes]:
    try:
        return _flask_app(environ, start_response)
    except Exception as exc:  # noqa: BLE001
        log_event(
            "ERROR",
            "wsgi",
            f"Uncaught WSGI exception: {exc}",
            exc=exc,
            request_method=str(environ.get("REQUEST_METHOD") or ""),
            request_path=str(environ.get("PATH_INFO") or ""),
        )
        payload = json.dumps({"error": "Internal Server Error", "detail": str(exc)}, ensure_ascii=False).encode("utf-8")
        start_response("500 Internal Server Error", [("Content-Type", "application/json; charset=utf-8")])
        return [payload]
