"""
main0.0.0.4.py
--------------
Primary Python entry point for the Comprehensive PM System (v0.0.0.4).
Compatible with:
  - Pydroid3 (Android): `python main0.0.0.4.py`
  - PythonAnywhere.com (WSGI): imported via `wsgi.py`
  - Dedicated Private Production Server: `python main0.0.0.4.py --host 0.0.0.0 --port 8000`
"""

from __future__ import annotations

import argparse

from config import APP_NAME, APP_VERSION, DATABASE_PATH, DEFAULT_HOST, DEFAULT_PORT, detect_runtime_environment
from db_manager import init_database
from server.app import create_flask_app, run_server


def main() -> None:
    parser = argparse.ArgumentParser(description=f"{APP_NAME} (v{APP_VERSION})")
    parser.add_argument("--host", default=DEFAULT_HOST, help="Bind host (default 0.0.0.0)")
    parser.add_argument("--port", type=int, default=DEFAULT_PORT, help="Bind port")
    parser.add_argument("--stdlib", action="store_true", help="Force built-in stdlib HTTP server")
    args = parser.parse_args()

    init_database()
    env_name = detect_runtime_environment()
    print(f"=== {APP_NAME} v{APP_VERSION} ({env_name}) ===", flush=True)
    print(f"External DB Path: {DATABASE_PATH}", flush=True)
    print(f"Open in browser: http://127.0.0.1:{args.port}", flush=True)
    run_server(host=args.host, port=args.port, prefer_flask=not args.stdlib)


if __name__ == "__main__":
    main()
