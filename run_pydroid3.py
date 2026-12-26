"""
One-tap launcher optimized for Pydroid3 (Android).
Automatically initializes SQLite in the local `database/` folder,
picks an available localhost port, opens the browser, and starts the Python server.
"""

from __future__ import annotations

import socket
import threading
import webbrowser

from config import APP_NAME, APP_VERSION
from server import run_server


def find_free_port(preferred: int = 8080) -> int:
    for port in (preferred, 8081, 5055, 5000):
        with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
            if s.connect_ex(("127.0.0.1", port)) != 0:
                return port
    return 0


if __name__ == "__main__":
    port = find_free_port(8080)
    url = f"http://127.0.0.1:{port}"
    print(f"{APP_NAME} - نسخه {APP_VERSION}")
    print(f"در حال اجرا روی آدرس: {url}")
    threading.Timer(1.2, lambda: webbrowser.open(url)).start()
    run_server(host="127.0.0.1", port=port, prefer_flask=True)
