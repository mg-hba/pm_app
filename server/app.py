"""
Dual-mode Python Web Server (v0.0.0.4.1):
  1. Uses Flask (WSGI-ready).
  2. Falls back cleanly to Python's built-in ThreadingHTTPServer when Flask is not installed.
Enforces strict blocking of HTTP access to all program source files, schemas, docs, external storage, and DB files.
"""

from __future__ import annotations

import argparse
import json
import mimetypes
import urllib.parse
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from typing import Any

from config import DEFAULT_HOST, DEFAULT_PORT, DIST_DIR
from db_manager import init_database, install_global_crash_hooks, log_event
from .router import handle_api_request

install_global_crash_hooks()

_BLOCKED_PREFIXES = (
    "/server/",
    "/db_manager/",
    "/forms/",
    "/database/",
    "/storage/",
    "/pm_logs/",
    "/pm_backups/",
    "/scripts/",
    "/docs/",
    "/src/",
    "/node_modules/",
    "/.git/",
)

_BLOCKED_EXTENSIONS = (
    ".py",
    ".pyc",
    ".ts",
    ".tsx",
    ".sql",
    ".db",
    ".sqlite",
    ".md",
    ".env",
    ".sh",
    ".log",
)


def _is_forbidden_source_path(url_path: str) -> bool:
    low = url_path.lower()
    if low.startswith("/api/"):
        return False
    if any(low.startswith(pref) for pref in _BLOCKED_PREFIXES):
        return True
    if any(low.endswith(ext) for ext in _BLOCKED_EXTENSIONS):
        return True
    if low in (
        "/package.json",
        "/package-lock.json",
        "/tsconfig.json",
        "/vite.config.ts",
        "/wsgi.py",
        "/config.py",
        "/form_builder.py",
        "/firebase-applet-config.json",
    ):
        return True
    return False


def create_flask_app() -> Any:
    """Create and configure a Flask application if Flask is installed."""
    from flask import Flask, Response, request, send_from_directory

    init_database()
    static_folder = str(DIST_DIR) if DIST_DIR.exists() else None
    app = Flask(__name__, static_folder=static_folder, static_url_path="")
    app.config["JSON_AS_ASCII"] = False
    app.config["MAX_CONTENT_LENGTH"] = 35 * 1024 * 1024

    @app.errorhandler(Exception)
    def handle_flask_error(exc: Exception) -> Response:
        log_event(
            "ERROR",
            "flask",
            f"Unhandled Flask error: {exc}",
            exc=exc,
            request_method=request.method,
            request_path=request.path,
        )
        return Response(
            json.dumps({"error": f"خطای سرور: {exc}"}, ensure_ascii=False),
            status=500,
            mimetype="application/json; charset=utf-8",
        )

    @app.route("/api/<path:subpath>", methods=["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"])
    def api_proxy(subpath: str) -> Response:
        if request.method == "OPTIONS":
            return Response("", status=204)
        raw_bytes = request.get_data() or b""
        body: dict[str, Any] = {}
        if request.is_json:
            body = request.get_json(silent=True) or {}
        elif raw_bytes and raw_bytes[:1] in (b"{", b"["):
            try:
                parsed = json.loads(raw_bytes.decode("utf-8"))
                if isinstance(parsed, dict):
                    body = parsed
            except Exception:
                body = {}
        qp = {k: v for k, v in request.args.items()}
        req_headers = {k: v for k, v in request.headers.items()}
        status, headers, raw = handle_api_request(request.method, f"/api/{subpath}", qp, body, req_headers, raw_body=raw_bytes)
        return Response(raw, status=status, headers=headers)

    @app.route("/", defaults={"path": ""})
    @app.route("/<path:path>")
    def serve_spa(path: str) -> Response:
        if _is_forbidden_source_path("/" + path):
            return Response("Forbidden", status=403, mimetype="text/plain; charset=utf-8")
        if DIST_DIR.exists():
            target = (DIST_DIR / path).resolve()
            dist_root = str(DIST_DIR.resolve())
            if path and str(target).startswith(dist_root) and target.is_file():
                return send_from_directory(str(DIST_DIR), path)
            return send_from_directory(str(DIST_DIR), "index.html")
        return Response(
            "<h1>سامانه جامع PM</h1><p>بیلد رابط کاربری (پوشه dist) یافت نشد.</p>",
            status=200,
            mimetype="text/html; charset=utf-8",
        )

    return app


def run_stdlib_server(host: str = DEFAULT_HOST, port: int = DEFAULT_PORT) -> None:
    """Run a zero-dependency threaded HTTP server serving both /api/* and built static files."""
    init_database()

    class PMRequestHandler(BaseHTTPRequestHandler):
        protocol_version = "HTTP/1.1"

        def log_message(self, format: str, *args: Any) -> None:  # noqa: A002
            return

        def _send(self, status: int, headers: dict[str, str], payload: bytes) -> None:
            self.send_response(status)
            for k, v in headers.items():
                self.send_header(k, v)
            self.send_header("Content-Length", str(len(payload)))
            self.end_headers()
            self.wfile.write(payload)

        def _dispatch(self, method: str) -> None:
            try:
                parsed = urllib.parse.urlparse(self.path)
                if parsed.path.startswith("/api/"):
                    length = int(self.headers.get("Content-Length") or 0)
                    raw_body = self.rfile.read(length) if length > 0 else b""
                    body: dict[str, Any] = {}
                    ctype = (self.headers.get("Content-Type") or "").lower()
                    if raw_body and ("json" in ctype or raw_body[:1] in (b"{", b"[")):
                        try:
                            parsed_json = json.loads(raw_body.decode("utf-8"))
                            if isinstance(parsed_json, dict):
                                body = parsed_json
                        except (UnicodeDecodeError, ValueError):
                            body = {}
                    qp = {k: v[0] for k, v in urllib.parse.parse_qs(parsed.query).items()}
                    req_headers = {k: v for k, v in self.headers.items()}
                    status, headers, raw = handle_api_request(method, parsed.path, qp, body, req_headers, raw_body=raw_body)
                    self._send(status, headers, raw)
                    return

                if _is_forbidden_source_path(parsed.path):
                    self._send(403, {"Content-Type": "text/plain; charset=utf-8"}, b"Forbidden")
                    return

                if DIST_DIR.exists():
                    rel = parsed.path.lstrip("/") or "index.html"
                    candidate = (DIST_DIR / rel).resolve()
                    dist_root = str(DIST_DIR.resolve())
                    if not str(candidate).startswith(dist_root) or not candidate.is_file():
                        candidate = DIST_DIR / "index.html"
                    if candidate.is_file():
                        mime, _ = mimetypes.guess_type(str(candidate))
                        self._send(200, {"Content-Type": mime or "application/octet-stream"}, candidate.read_bytes())
                        return

                self._send(200, {"Content-Type": "text/plain; charset=utf-8"}, b"PM Python Server Running")
            except Exception as exc:  # noqa: BLE001
                log_event("ERROR", "stdlib_http", f"HTTP dispatch failure: {exc}", exc=exc, request_method=method, request_path=self.path)
                payload = json.dumps({"error": f"خطای سرور: {exc}"}, ensure_ascii=False).encode("utf-8")
                self._send(500, {"Content-Type": "application/json; charset=utf-8"}, payload)

        def do_OPTIONS(self) -> None:  # noqa: N802
            self._send(204, {}, b"")

        def do_GET(self) -> None:  # noqa: N802
            self._dispatch("GET")

        def do_POST(self) -> None:  # noqa: N802
            self._dispatch("POST")

        def do_PUT(self) -> None:  # noqa: N802
            self._dispatch("PUT")

        def do_PATCH(self) -> None:  # noqa: N802
            self._dispatch("PATCH")

        def do_DELETE(self) -> None:  # noqa: N802
            self._dispatch("DELETE")

    httpd = ThreadingHTTPServer((host, port), PMRequestHandler)
    print(f"PM Python Server listening on http://{host}:{port}", flush=True)
    httpd.serve_forever()


def run_server(host: str = DEFAULT_HOST, port: int = DEFAULT_PORT, prefer_flask: bool = True) -> None:
    if prefer_flask:
        try:
            app = create_flask_app()
            app.run(host=host, port=port, threaded=True)
            return
        except ImportError:
            pass
        except Exception as exc:
            log_event("ERROR", "startup", f"Flask startup failed, falling back to stdlib server: {exc}", exc=exc)
    run_stdlib_server(host=host, port=port)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="Run Comprehensive PM Python Server")
    parser.add_argument("--host", default=DEFAULT_HOST)
    parser.add_argument("--port", type=int, default=DEFAULT_PORT)
    parser.add_argument("--stdlib", action="store_true", help="Force built-in stdlib HTTP server")
    args = parser.parse_args()
    run_server(host=args.host, port=args.port, prefer_flask=not args.stdlib)
