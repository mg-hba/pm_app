"""
Main entry point for Comprehensive PM (CMMS) System — Version 0.0.0.3
Supports Pydroid3 (local auto-port + browser launch), PythonAnywhere (WSGI), and private Linux/Windows servers.
"""

from __future__ import annotations

import argparse
import socket
import threading
import webbrowser

from config import APP_NAME, APP_VERSION, DEFAULT_HOST, DEFAULT_PORT, detect_runtime_environment
from db_manager import init_database
from forms import register_all_forms
from server import create_flask_app, run_server


def _find_free_port(preferred: int = 8080) -> int:
    for port in (preferred, 8081, 5055, 5000):
        with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
            if s.connect_ex(("127.0.0.1", port)) != 0:
                return port
    return preferred


def main() -> None:
    parser = argparse.ArgumentParser(description=f"{APP_NAME} (v{APP_VERSION})")
    parser.add_argument("--host", default=None, help="Bind host address")
    parser.add_argument("--port", type=int, default=None, help="Bind port")
    parser.add_argument("--stdlib", action="store_true", help="Force built-in stdlib HTTP server")
    parser.add_argument("--open-browser", action="store_true", help="Open web browser automatically")
    args = parser.parse_args()

    init_database()
    register_all_forms()

    env = detect_runtime_environment()
    host = args.host or ("127.0.0.1" if env == "pydroid3" else DEFAULT_HOST)
    port = args.port or (_find_free_port(8080) if env == "pydroid3" else DEFAULT_PORT)

    print(f"{APP_NAME} — نسخه {APP_VERSION} ({env})", flush=True)
    if args.open_browser or env == "pydroid3":
        url = f"http://127.0.0.1:{port}"
        threading.Timer(1.2, lambda: webbrowser.open(url)).start()

    run_server(host=host, port=port, prefer_flask=not args.stdlib)


if __name__ == "__main__":
    main()
