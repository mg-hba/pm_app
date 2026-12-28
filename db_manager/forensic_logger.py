"""
Forensic Event & Crash Logger for Developer Console + Pydroid3 / Termux Diagnostics.
Captures structured logs across console, external crash log file, and the `app_logs` database table
with exact file path, line number, function name, traceback, redacted parameters, user ID, and UTC timestamp.
"""

from __future__ import annotations

import inspect
import json
import sys
import threading
import traceback
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from config import LOGS_DIR, detect_runtime_environment

_SECRET_KEYS = {"password", "password_hash", "token", "secret", "secret_hmac", "api_key", "authorization"}
_HOOKS_INSTALLED = False


def utc_now_str() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%d %H:%M:%S")


def sanitize_params(obj: Any, depth: int = 0) -> Any:
    if depth > 4:
        return "..."
    if isinstance(obj, dict):
        cleaned: dict[str, Any] = {}
        for k, v in obj.items():
            kl = str(k).lower()
            if any(sk in kl for sk in _SECRET_KEYS):
                cleaned[str(k)] = "***REDACTED***"
            else:
                cleaned[str(k)] = sanitize_params(v, depth + 1)
        return cleaned
    if isinstance(obj, (list, tuple)):
        return [sanitize_params(item, depth + 1) for item in obj[:25]]
    if isinstance(obj, bytes):
        return f"<bytes:{len(obj)}>"
    s = str(obj)
    return s[:300] if len(s) > 300 else s


def _write_crash_file(entry: dict[str, Any]) -> None:
    try:
        LOGS_DIR.mkdir(parents=True, exist_ok=True)
        log_file = LOGS_DIR / "pm_runtime.log"
        line = (
            f"[{entry['created_at']} UTC] [{entry['level']}] [{entry['category']}] "
            f"{entry['file_path']}:{entry['line_number']} ({entry['function_name']}) "
            f"user={entry['user_id']} path={entry['request_method']} {entry['request_path']} | "
            f"{entry['message']}\n"
        )
        if entry["traceback_text"]:
            line += entry["traceback_text"].rstrip() + "\n"
        with open(log_file, "a", encoding="utf-8") as fh:
            fh.write(line)
    except Exception:
        pass


def log_event(
    level: str,
    category: str,
    message: str,
    *,
    exc: BaseException | None = None,
    user_id: int | None = None,
    session_prefix: str = "",
    request_method: str = "",
    request_path: str = "",
    params: Any = None,
    frame_depth: int = 1,
    write_db: bool = True,
) -> None:
    file_path = ""
    line_number = 0
    function_name = ""
    module_name = ""
    tb_text = ""

    if exc is not None:
        tb_text = "".join(traceback.format_exception(type(exc), exc, exc.__traceback__))
        tb = exc.__traceback__
        while tb and tb.tb_next:
            tb = tb.tb_next
        if tb is not None:
            f = tb.tb_frame
            file_path = str(f.f_code.co_filename)
            line_number = int(tb.tb_lineno)
            function_name = str(f.f_code.co_name)
            module_name = str(f.f_globals.get("__name__", ""))
    if not file_path:
        try:
            stack = inspect.stack()
            target = stack[min(frame_depth, len(stack) - 1)]
            file_path = str(target.filename)
            line_number = int(target.lineno)
            function_name = str(target.function)
            mod = inspect.getmodule(target.frame)
            module_name = str(mod.__name__) if mod else ""
        except Exception:
            pass

    entry = {
        "level": str(level or "INFO").upper()[:16],
        "category": str(category or "runtime")[:40],
        "module": module_name[:120],
        "file_path": file_path[:240],
        "line_number": line_number,
        "function_name": function_name[:120],
        "message": str(message)[:1000],
        "traceback_text": tb_text[:8000],
        "user_id": int(user_id) if user_id is not None else None,
        "session_prefix": str(session_prefix or "")[:16],
        "request_method": str(request_method or "")[:12],
        "request_path": str(request_path or "")[:240],
        "params_json": json.dumps(sanitize_params(params or {}), ensure_ascii=False),
        "environment": detect_runtime_environment(),
        "created_at": utc_now_str(),
    }

    _write_crash_file(entry)

    if write_db:
        try:
            from .connection import get_connection_raw

            conn = get_connection_raw()
            try:
                conn.execute(
                    """
                    INSERT INTO app_logs
                    (level, category, module, file_path, line_number, function_name, message,
                     traceback_text, user_id, session_prefix, request_method, request_path,
                     params_json, environment, created_at)
                    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                    """,
                    (
                        entry["level"],
                        entry["category"],
                        entry["module"],
                        entry["file_path"],
                        entry["line_number"],
                        entry["function_name"],
                        entry["message"],
                        entry["traceback_text"],
                        entry["user_id"],
                        entry["session_prefix"],
                        entry["request_method"],
                        entry["request_path"],
                        entry["params_json"],
                        entry["environment"],
                        entry["created_at"],
                    ),
                )
                conn.commit()
            finally:
                conn.close()
        except Exception:
            pass


def install_global_crash_hooks() -> None:
    """Capture uncaught Python/Thread exceptions cleanly to stderr, crash log, and DB."""
    global _HOOKS_INSTALLED
    if _HOOKS_INSTALLED:
        return
    _HOOKS_INSTALLED = True

    orig_excepthook = sys.excepthook

    def _pm_excepthook(exc_type: type[BaseException], exc_value: BaseException, exc_tb: Any) -> None:
        tb_str = "".join(traceback.format_exception(exc_type, exc_value, exc_tb))
        sys.stderr.write("\n" + "=" * 68 + "\n")
        sys.stderr.write(f"[PM CRASH DIAGNOSTIC - {detect_runtime_environment().upper()}]\n")
        sys.stderr.write(tb_str)
        sys.stderr.write(f"Log file: {LOGS_DIR / 'pm_runtime.log'}\n")
        sys.stderr.write("=" * 68 + "\n")
        sys.stderr.flush()
        log_event("CRITICAL", "runtime", f"Uncaught exception: {exc_value}", exc=exc_value, write_db=True)
        orig_excepthook(exc_type, exc_value, exc_tb)

    sys.excepthook = _pm_excepthook

    if hasattr(threading, "excepthook"):
        orig_thread_hook = threading.excepthook

        def _pm_thread_hook(args: Any) -> None:
            log_event(
                "CRITICAL",
                "runtime",
                f"Uncaught thread exception in {getattr(args, 'thread', None)}: {args.exc_value}",
                exc=args.exc_value,
                write_db=True,
            )
            orig_thread_hook(args)

        threading.excepthook = _pm_thread_hook
