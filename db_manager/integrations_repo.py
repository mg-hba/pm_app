"""
Repository for Modular Extensibility, Two-Way Integrations & Forensic Developer Logs:
  - Dynamic Custom Field Definitions per entity (`custom_field_definitions`)
  - Outbound HMAC-SHA256 Webhooks + Field Mapping + Delivery Logs (`webhooks`, `webhook_deliveries`)
  - Inbound Scoped API Keys for ERP / MES / BI integrations (`api_keys`)
  - Forensic Developer Log Viewer & Clear (`app_logs`)
"""

from __future__ import annotations

import hashlib
import hmac
import json
import secrets
import threading
import urllib.error
import urllib.request
from datetime import datetime, timezone
from typing import Any

from config import APP_VERSION
from .connection import get_connection
from .forensic_logger import log_event
from .sql_compat import DbIntegrityError


def _hash_api_key(token: str) -> str:
    return hashlib.sha256(token.encode("utf-8")).hexdigest()


def _apply_field_mapping(payload: dict[str, Any], mapping: dict[str, Any]) -> dict[str, Any]:
    if not mapping:
        return payload
    mapped: dict[str, Any] = {}
    for src_key, dst_key in mapping.items():
        target_key = str(dst_key or src_key).strip()
        if not target_key:
            continue
        if src_key in payload:
            mapped[target_key] = payload[src_key]
    if not mapped:
        return payload
    return mapped


class IntegrationsRepository:
    """Manages custom fields, webhooks, API keys, and forensic developer logs."""

    # ---------------- Custom Field Definitions ----------------
    @staticmethod
    def list_custom_fields(entity_type: str | None = None) -> list[dict[str, Any]]:
        with get_connection() as conn:
            sql = "SELECT * FROM custom_field_definitions"
            params: list[Any] = []
            if entity_type:
                sql += " WHERE entity_type = ?"
                params.append(str(entity_type).strip())
            sql += " ORDER BY entity_type ASC, sort_order ASC, id ASC"
            rows = conn.execute(sql, params).fetchall()
            out: list[dict[str, Any]] = []
            for r in rows:
                d = dict(r)
                try:
                    d["options"] = json.loads(d.get("options_json") or "[]")
                except (ValueError, TypeError):
                    d["options"] = []
                out.append(d)
            return out

    @staticmethod
    def save_custom_field(payload: dict[str, Any]) -> dict[str, Any]:
        entity_type = str(payload.get("entity_type") or "").strip()
        field_key = "".join(
            ch for ch in str(payload.get("field_key") or "").strip().lower().replace(" ", "_")
            if ch.isalnum() or ch == "_"
        )
        label_fa = str(payload.get("label_fa") or "").strip()
        label_en = str(payload.get("label_en") or "").strip()
        field_type = str(payload.get("field_type") or "text").strip()
        if not entity_type or not field_key or not label_fa:
            raise ValueError("نوع موجودیت، کلید انگلیسی فیلد و برچسب فارسی الزامی است.")
        if field_type not in ("text", "number", "date", "select", "boolean"):
            field_type = "text"

        raw_opts = payload.get("options")
        if isinstance(raw_opts, str):
            opts = [x.strip() for x in raw_opts.split(",") if x.strip()]
        elif isinstance(raw_opts, list):
            opts = [str(x).strip() for x in raw_opts if str(x).strip()]
        else:
            opts = []

        is_req = 1 if payload.get("is_required") else 0
        sort_order = int(payload.get("sort_order") or 0)

        with get_connection() as conn:
            fid = payload.get("id")
            if fid:
                conn.execute(
                    """
                    UPDATE custom_field_definitions
                    SET entity_type = ?, field_key = ?, label_fa = ?, label_en = ?,
                        field_type = ?, options_json = ?, is_required = ?, sort_order = ?
                    WHERE id = ?
                    """,
                    (
                        entity_type,
                        field_key,
                        label_fa,
                        label_en,
                        field_type,
                        json.dumps(opts, ensure_ascii=False),
                        is_req,
                        sort_order,
                        int(fid),
                    ),
                )
                row_id = int(fid)
            else:
                try:
                    cur = conn.execute(
                        """
                        INSERT INTO custom_field_definitions
                        (entity_type, field_key, label_fa, label_en, field_type, options_json, is_required, sort_order, created_at)
                        VALUES (?, ?, ?, ?, ?, ?, ?, ?, datetime('now'))
                        """,
                        (
                            entity_type,
                            field_key,
                            label_fa,
                            label_en,
                            field_type,
                            json.dumps(opts, ensure_ascii=False),
                            is_req,
                            sort_order,
                        ),
                    )
                    row_id = int(cur.lastrowid)
                except DbIntegrityError:
                    conn.execute(
                        """
                        UPDATE custom_field_definitions
                        SET label_fa = ?, label_en = ?, field_type = ?, options_json = ?, is_required = ?, sort_order = ?
                        WHERE entity_type = ? AND field_key = ?
                        """,
                        (
                            label_fa,
                            label_en,
                            field_type,
                            json.dumps(opts, ensure_ascii=False),
                            is_req,
                            sort_order,
                            entity_type,
                            field_key,
                        ),
                    )
                    r_id = conn.execute(
                        "SELECT id FROM custom_field_definitions WHERE entity_type = ? AND field_key = ?",
                        (entity_type, field_key),
                    ).fetchone()
                    row_id = int(r_id["id"])
            row = conn.execute("SELECT * FROM custom_field_definitions WHERE id = ?", (row_id,)).fetchone()
            d = dict(row)
            d["options"] = opts
            return d

    @staticmethod
    def delete_custom_field(field_id: int) -> bool:
        with get_connection() as conn:
            cur = conn.execute("DELETE FROM custom_field_definitions WHERE id = ?", (int(field_id),))
            return cur.rowcount > 0

    # ---------------- Outbound Webhooks + Deliveries ----------------
    @staticmethod
    def list_webhooks() -> list[dict[str, Any]]:
        with get_connection() as conn:
            rows = conn.execute("SELECT * FROM webhooks ORDER BY id DESC").fetchall()
            out: list[dict[str, Any]] = []
            for r in rows:
                d = dict(r)
                d["has_secret"] = bool(d.get("secret_hmac"))
                d.pop("secret_hmac", None)
                try:
                    d["headers"] = json.loads(d.get("headers_json") or "{}")
                except (ValueError, TypeError):
                    d["headers"] = {}
                try:
                    d["field_mapping"] = json.loads(d.get("field_mapping_json") or "{}")
                except (ValueError, TypeError):
                    d["field_mapping"] = {}
                out.append(d)
            return out

    @staticmethod
    def save_webhook(payload: dict[str, Any]) -> dict[str, Any]:
        name = str(payload.get("name") or "").strip()
        target_url = str(payload.get("target_url") or "").strip()
        if not name or not target_url.startswith(("http://", "https://")):
            raise ValueError("نام وب‌هوک و آدرس معتبر HTTP/HTTPS الزامی است.")
        event_type = str(payload.get("event_type") or "*").strip() or "*"
        headers_val = payload.get("headers") if isinstance(payload.get("headers"), dict) else {}
        mapping_val = payload.get("field_mapping") if isinstance(payload.get("field_mapping"), dict) else {}
        is_active = 1 if payload.get("is_active", True) else 0
        secret_hmac = str(payload.get("secret_hmac") or "").strip()

        with get_connection() as conn:
            wid = payload.get("id")
            if wid:
                existing = conn.execute("SELECT secret_hmac FROM webhooks WHERE id = ?", (int(wid),)).fetchone()
                final_secret = secret_hmac if secret_hmac else (str(existing["secret_hmac"]) if existing else "")
                conn.execute(
                    """
                    UPDATE webhooks
                    SET name = ?, target_url = ?, event_type = ?, secret_hmac = ?,
                        headers_json = ?, field_mapping_json = ?, is_active = ?
                    WHERE id = ?
                    """,
                    (
                        name,
                        target_url,
                        event_type,
                        final_secret,
                        json.dumps(headers_val, ensure_ascii=False),
                        json.dumps(mapping_val, ensure_ascii=False),
                        is_active,
                        int(wid),
                    ),
                )
                row_id = int(wid)
            else:
                if not secret_hmac:
                    secret_hmac = secrets.token_hex(16)
                cur = conn.execute(
                    """
                    INSERT INTO webhooks
                    (name, target_url, event_type, secret_hmac, headers_json, field_mapping_json, is_active, created_at)
                    VALUES (?, ?, ?, ?, ?, ?, ?, datetime('now'))
                    """,
                    (
                        name,
                        target_url,
                        event_type,
                        secret_hmac,
                        json.dumps(headers_val, ensure_ascii=False),
                        json.dumps(mapping_val, ensure_ascii=False),
                        is_active,
                    ),
                )
                row_id = int(cur.lastrowid)
            row = conn.execute("SELECT * FROM webhooks WHERE id = ?", (row_id,)).fetchone()
            d = dict(row)
            d["has_secret"] = bool(d.get("secret_hmac"))
            d.pop("secret_hmac", None)
            d["headers"] = headers_val
            d["field_mapping"] = mapping_val
            return d

    @staticmethod
    def delete_webhook(webhook_id: int) -> bool:
        with get_connection() as conn:
            cur = conn.execute("DELETE FROM webhooks WHERE id = ?", (int(webhook_id),))
            return cur.rowcount > 0

    @staticmethod
    def list_webhook_deliveries(webhook_id: int | None = None, limit: int = 80) -> list[dict[str, Any]]:
        with get_connection() as conn:
            sql = """
                SELECT wd.*, w.name AS webhook_name
                FROM webhook_deliveries wd
                JOIN webhooks w ON w.id = wd.webhook_id
            """
            params: list[Any] = []
            if webhook_id:
                sql += " WHERE wd.webhook_id = ?"
                params.append(int(webhook_id))
            sql += " ORDER BY wd.id DESC LIMIT ?"
            params.append(min(max(int(limit), 1), 300))
            return [dict(r) for r in conn.execute(sql, params).fetchall()]

    @classmethod
    def _deliver_single_webhook(cls, hook: dict[str, Any], event_type: str, data: dict[str, Any]) -> dict[str, Any]:
        try:
            mapping = json.loads(hook.get("field_mapping_json") or "{}")
        except (ValueError, TypeError):
            mapping = {}
        try:
            extra_headers = json.loads(hook.get("headers_json") or "{}")
        except (ValueError, TypeError):
            extra_headers = {}

        body_obj = {
            "event": event_type,
            "version": APP_VERSION,
            "timestamp_utc": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
            "data": _apply_field_mapping(data, mapping),
        }
        raw_json = json.dumps(body_obj, ensure_ascii=False).encode("utf-8")
        req_headers = {
            "Content-Type": "application/json; charset=utf-8",
            "User-Agent": f"PM-CMMS-Webhook/{APP_VERSION}",
            "X-PM-Event": event_type,
        }
        for hk, hv in extra_headers.items():
            req_headers[str(hk)] = str(hv)
        secret = str(hook.get("secret_hmac") or "")
        if secret:
            sig = hmac.new(secret.encode("utf-8"), raw_json, hashlib.sha256).hexdigest()
            req_headers["X-PM-Signature"] = f"sha256={sig}"

        status_code = 0
        resp_body = ""
        success = 0
        try:
            req = urllib.request.Request(str(hook["target_url"]), data=raw_json, headers=req_headers, method="POST")
            with urllib.request.urlopen(req, timeout=8.0) as resp:
                status_code = int(resp.status)
                resp_body = resp.read(2048).decode("utf-8", errors="replace")
                success = 1 if 200 <= status_code < 300 else 0
        except urllib.error.HTTPError as exc:
            status_code = int(exc.code)
            resp_body = exc.read(2048).decode("utf-8", errors="replace")
        except Exception as exc:  # noqa: BLE001
            resp_body = str(exc)[:1000]

        with get_connection() as conn:
            conn.execute(
                """
                INSERT INTO webhook_deliveries
                (webhook_id, event_type, payload_json, response_status, response_body, success, delivered_at)
                VALUES (?, ?, ?, ?, ?, ?, datetime('now'))
                """,
                (
                    int(hook["id"]),
                    event_type,
                    raw_json.decode("utf-8", errors="replace")[:8000],
                    status_code,
                    resp_body[:2000],
                    success,
                ),
            )
        return {
            "webhook_id": int(hook["id"]),
            "event_type": event_type,
            "response_status": status_code,
            "success": bool(success),
            "response_body": resp_body[:500],
        }

    @classmethod
    def test_webhook(cls, webhook_id: int) -> dict[str, Any]:
        with get_connection() as conn:
            row = conn.execute("SELECT * FROM webhooks WHERE id = ?", (int(webhook_id),)).fetchone()
            if not row:
                raise KeyError("وب‌هوک مورد نظر یافت نشد.")
            hook = dict(row)
        return cls._deliver_single_webhook(
            hook,
            "webhook.test",
            {"message": "تست اتصال دوطرفه سامانه جامع PM", "version": APP_VERSION},
        )

    @classmethod
    def dispatch_webhook_event(cls, event_type: str, data: dict[str, Any]) -> None:
        with get_connection() as conn:
            hooks = [
                dict(r)
                for r in conn.execute(
                    "SELECT * FROM webhooks WHERE is_active = 1 AND (event_type = '*' OR event_type = ?)",
                    (event_type,),
                ).fetchall()
            ]
        if not hooks:
            return

        def _worker() -> None:
            for hk in hooks:
                try:
                    cls._deliver_single_webhook(hk, event_type, data)
                except Exception as exc:  # noqa: BLE001
                    log_event("WARNING", "webhooks", f"Delivery error hook={hk.get('id')}: {exc}", exc=exc)

        t = threading.Thread(target=_worker, daemon=True)
        t.start()

    # ---------------- External API Keys ----------------
    @staticmethod
    def list_api_keys() -> list[dict[str, Any]]:
        with get_connection() as conn:
            rows = conn.execute(
                """
                SELECT ak.id, ak.name, ak.key_prefix, ak.scopes_json, ak.created_by, ak.is_active,
                       ak.last_used_at, ak.created_at,
                       CASE WHEN COALESCE(p.is_developer, 0) = 1 THEN 'سیستم'
                            ELSE COALESCE(p.first_name || ' ' || p.last_name, '') END AS created_by_name
                FROM api_keys ak
                LEFT JOIN personnel p ON p.id = ak.created_by
                ORDER BY ak.id DESC
                """
            ).fetchall()
            out: list[dict[str, Any]] = []
            for r in rows:
                d = dict(r)
                try:
                    d["scopes"] = json.loads(d.get("scopes_json") or '["read"]')
                except (ValueError, TypeError):
                    d["scopes"] = ["read"]
                out.append(d)
            return out

    @staticmethod
    def create_api_key(name: str, scopes: list[str] | None = None, created_by: int | None = None) -> dict[str, Any]:
        clean = str(name or "").strip()
        if not clean:
            raise ValueError("نام کلید API الزامی است.")
        allowed_scopes = {"read", "write", "export", "import"}
        valid_scopes = [s for s in (scopes or ["read"]) if s in allowed_scopes] or ["read"]
        raw_token = f"pm_live_{secrets.token_urlsafe(28)}"
        prefix = raw_token[:15]
        key_hash = _hash_api_key(raw_token)
        with get_connection() as conn:
            cur = conn.execute(
                """
                INSERT INTO api_keys (name, key_prefix, key_hash, scopes_json, created_by, is_active, created_at)
                VALUES (?, ?, ?, ?, ?, 1, datetime('now'))
                """,
                (
                    clean,
                    prefix,
                    key_hash,
                    json.dumps(valid_scopes),
                    int(created_by) if created_by else None,
                ),
            )
            row = conn.execute("SELECT id, name, key_prefix, scopes_json, is_active, created_at FROM api_keys WHERE id = ?", (int(cur.lastrowid),)).fetchone()
            out = dict(row)
            out["scopes"] = valid_scopes
            out["plaintext_token"] = raw_token
            return out

    @staticmethod
    def toggle_api_key(key_id: int, is_active: bool) -> bool:
        with get_connection() as conn:
            cur = conn.execute("UPDATE api_keys SET is_active = ? WHERE id = ?", (1 if is_active else 0, int(key_id)))
            return cur.rowcount > 0

    @staticmethod
    def delete_api_key(key_id: int) -> bool:
        with get_connection() as conn:
            cur = conn.execute("DELETE FROM api_keys WHERE id = ?", (int(key_id),))
            return cur.rowcount > 0

    @staticmethod
    def verify_api_key(raw_token: str, required_scope: str = "read") -> dict[str, Any] | None:
        if not raw_token or not raw_token.startswith("pm_live_"):
            return None
        key_hash = _hash_api_key(raw_token.strip())
        with get_connection() as conn:
            row = conn.execute("SELECT * FROM api_keys WHERE key_hash = ? AND is_active = 1", (key_hash,)).fetchone()
            if not row:
                return None
            d = dict(row)
            try:
                scopes = json.loads(d.get("scopes_json") or '["read"]')
            except (ValueError, TypeError):
                scopes = ["read"]
            if required_scope not in scopes and "write" not in scopes:
                return None
            conn.execute("UPDATE api_keys SET last_used_at = datetime('now') WHERE id = ?", (int(d["id"]),))
            d["scopes"] = scopes
            return d

    # ---------------- Forensic Developer Log Console (`app_logs`) ----------------
    @staticmethod
    def _build_log_where(
        *,
        level: str | None = None,
        category: str | None = None,
        search: str = "",
        module: str | None = None,
        username: str | None = None,
        error_signature: str | None = None,
        date_from: str | None = None,
        date_to: str | None = None,
    ) -> tuple[str, list[Any]]:
        from .jalali_util import normalize_to_iso_date

        sql = " WHERE 1=1"
        params: list[Any] = []
        if level and level.upper() != "ALL":
            sql += " AND UPPER(level) = ?"
            params.append(level.upper().strip())
        if category and category.lower() != "all":
            sql += " AND LOWER(category) = ?"
            params.append(category.lower().strip())
        if module and module.strip():
            sql += " AND LOWER(COALESCE(module, '')) LIKE ?"
            params.append(f"%{module.strip().lower()}%")
        if username and username.strip():
            sql += " AND (LOWER(COALESCE(username, '')) LIKE ? OR CAST(COALESCE(user_id, 0) AS TEXT) = ?)"
            u_clean = username.strip().lower()
            params.extend([f"%{u_clean}%", username.strip()])
        if error_signature and error_signature.strip():
            sql += " AND UPPER(COALESCE(error_signature, '')) = ?"
            params.append(error_signature.strip().upper())
        if date_from and date_from.strip():
            iso_from = normalize_to_iso_date(date_from.strip())
            sql += " AND created_at >= ?"
            params.append(f"{iso_from} 00:00:00")
        if date_to and date_to.strip():
            iso_to = normalize_to_iso_date(date_to.strip())
            sql += " AND created_at <= ?"
            params.append(f"{iso_to} 23:59:59")
        if search.strip():
            pattern = f"%{search.strip().lower()}%"
            sql += (
                " AND (LOWER(message) LIKE ? OR LOWER(COALESCE(file_path, '')) LIKE ? "
                "OR LOWER(COALESCE(function_name, '')) LIKE ? OR LOWER(COALESCE(request_path, '')) LIKE ? "
                "OR LOWER(COALESCE(action_name, '')) LIKE ? OR LOWER(COALESCE(username, '')) LIKE ? "
                "OR LOWER(COALESCE(module, '')) LIKE ? OR LOWER(COALESCE(error_signature, '')) LIKE ?)"
            )
            params.extend([pattern, pattern, pattern, pattern, pattern, pattern, pattern, pattern])
        return sql, params

    @classmethod
    def list_app_logs(
        cls,
        *,
        level: str | None = None,
        category: str | None = None,
        search: str = "",
        module: str | None = None,
        username: str | None = None,
        error_signature: str | None = None,
        date_from: str | None = None,
        date_to: str | None = None,
        limit: int = 200,
    ) -> list[dict[str, Any]]:
        where_sql, params = cls._build_log_where(
            level=level,
            category=category,
            search=search,
            module=module,
            username=username,
            error_signature=error_signature,
            date_from=date_from,
            date_to=date_to,
        )
        with get_connection() as conn:
            sql = f"SELECT * FROM app_logs{where_sql} ORDER BY id DESC LIMIT ?"
            params.append(min(max(int(limit), 1), 2000))
            rows = conn.execute(sql, params).fetchall()
            out: list[dict[str, Any]] = []
            for r in rows:
                d = dict(r)
                try:
                    d["params"] = json.loads(d.get("params_json") or "{}")
                except (ValueError, TypeError):
                    d["params"] = {}
                out.append(d)
            return out

    @classmethod
    def list_grouped_app_logs(
        cls,
        *,
        level: str | None = None,
        category: str | None = None,
        search: str = "",
        date_from: str | None = None,
        date_to: str | None = None,
        limit: int = 100,
    ) -> list[dict[str, Any]]:
        """Group repeated logs/errors by error_signature for rapid troubleshooting."""
        where_sql, params = cls._build_log_where(
            level=level,
            category=category,
            search=search,
            date_from=date_from,
            date_to=date_to,
        )
        with get_connection() as conn:
            sql = f"""
                SELECT COALESCE(NULLIF(error_signature, ''), CAST(id AS TEXT)) AS error_signature,
                       COUNT(*) AS occurrences,
                       MAX(id) AS latest_id,
                       MAX(created_at) AS last_seen,
                       MIN(created_at) AS first_seen,
                       MAX(level) AS level,
                       MAX(category) AS category,
                       MAX(COALESCE(module, '')) AS module,
                       MAX(COALESCE(file_path, '')) AS file_path,
                       MAX(line_number) AS line_number,
                       MAX(COALESCE(function_name, '')) AS function_name,
                       MAX(COALESCE(action_name, '')) AS action_name,
                       MAX(message) AS sample_message
                FROM app_logs
                {where_sql}
                GROUP BY COALESCE(NULLIF(error_signature, ''), CAST(id AS TEXT))
                ORDER BY occurrences DESC, latest_id DESC
                LIMIT ?
            """
            params.append(min(max(int(limit), 1), 300))
            return [dict(r) for r in conn.execute(sql, params).fetchall()]

    @classmethod
    def export_app_logs(
        cls,
        *,
        fmt: str = "json",
        log_id: int | None = None,
        scope: str = "filtered",
        level: str | None = None,
        category: str | None = None,
        search: str = "",
        module: str | None = None,
        username: str | None = None,
        error_signature: str | None = None,
        date_from: str | None = None,
        date_to: str | None = None,
    ) -> dict[str, Any]:
        """Export single log, filtered batch, or all logs in JSON, CSV, or TXT format."""
        import csv
        import io
        from .jalali_util import iso_to_jalali_str

        clean_fmt = (fmt or "json").strip().lower()
        if clean_fmt not in ("json", "csv", "txt"):
            clean_fmt = "json"

        rows: list[dict[str, Any]] = []
        if log_id is not None:
            with get_connection() as conn:
                r = conn.execute("SELECT * FROM app_logs WHERE id = ?", (int(log_id),)).fetchone()
                if not r:
                    raise KeyError("لاگ مورد نظر یافت نشد.")
                d = dict(r)
                try:
                    d["params"] = json.loads(d.get("params_json") or "{}")
                except (ValueError, TypeError):
                    d["params"] = {}
                rows = [d]
            tag = f"log_{int(log_id)}"
        elif scope == "all":
            rows = cls.list_app_logs(limit=2000)
            tag = "logs_all"
        else:
            rows = cls.list_app_logs(
                level=level,
                category=category,
                search=search,
                module=module,
                username=username,
                error_signature=error_signature,
                date_from=date_from,
                date_to=date_to,
                limit=2000,
            )
            tag = f"logs_filtered_{len(rows)}"

        for r in rows:
            r["created_at_jalali"] = iso_to_jalali_str(r.get("created_at"), with_time=True)

        stamp = datetime.now(timezone.utc).strftime("%Y%m%d_%H%M%S")
        filename = f"pm_{tag}_{stamp}.{clean_fmt}"

        if clean_fmt == "json":
            payload = {
                "exported_at_utc": datetime.now(timezone.utc).strftime("%Y-%m-%d %H:%M:%S"),
                "version": APP_VERSION,
                "count": len(rows),
                "logs": rows,
            }
            content_bytes = json.dumps(payload, ensure_ascii=False, indent=2).encode("utf-8")
            mime = "application/json; charset=utf-8"
        elif clean_fmt == "csv":
            buf = io.StringIO()
            fieldnames = [
                "id",
                "created_at",
                "created_at_jalali",
                "level",
                "category",
                "error_signature",
                "module",
                "file_path",
                "line_number",
                "function_name",
                "user_id",
                "username",
                "action_name",
                "request_method",
                "request_path",
                "message",
                "params_json",
                "client_context",
                "environment",
                "traceback_text",
            ]
            writer = csv.DictWriter(buf, fieldnames=fieldnames, extrasaction="ignore")
            writer.writeheader()
            for r in rows:
                writer.writerow(r)
            content_bytes = ("\ufeff" + buf.getvalue()).encode("utf-8")
            mime = "text/csv; charset=utf-8"
        else:
            lines: list[str] = [
                f"PM Forensic Diagnostic Export (v{APP_VERSION}) - Count: {len(rows)}",
                "=" * 80,
            ]
            for r in rows:
                lines.append(
                    f"#{r.get('id')} [{r.get('created_at_jalali')} | {r.get('created_at')} UTC] "
                    f"[{r.get('level')}] [{r.get('category')}] sig={r.get('error_signature') or '-'}"
                )
                lines.append(
                    f"  User: id={r.get('user_id')} username={r.get('username') or '-'} | "
                    f"Action: {r.get('action_name') or '-'} ({r.get('request_method')} {r.get('request_path')})"
                )
                lines.append(
                    f"  Location: {r.get('module')} -> {r.get('file_path')}:{r.get('line_number')} ({r.get('function_name')})"
                )
                lines.append(f"  Message: {r.get('message')}")
                if r.get("params_json") and r.get("params_json") != "{}":
                    lines.append(f"  Params: {r.get('params_json')}")
                if r.get("client_context"):
                    lines.append(f"  Client: {r.get('client_context')}")
                if r.get("traceback_text"):
                    lines.append("  Traceback:")
                    lines.append("    " + str(r["traceback_text"]).replace("\n", "\n    "))
                lines.append("-" * 80)
            content_bytes = "\n".join(lines).encode("utf-8")
            mime = "text/plain; charset=utf-8"

        return {
            "filename": filename,
            "mime_type": mime,
            "content_bytes": content_bytes,
            "count": len(rows),
        }

    @staticmethod
    def clear_app_logs(before_days: int = 0) -> int:
        with get_connection() as conn:
            if before_days > 0:
                from datetime import timedelta

                cutoff = (datetime.now(timezone.utc) - timedelta(days=int(before_days))).strftime("%Y-%m-%d %H:%M:%S")
                cur = conn.execute("DELETE FROM app_logs WHERE created_at < ?", (cutoff,))
            else:
                cur = conn.execute("DELETE FROM app_logs")
            return int(cur.rowcount or 0)
