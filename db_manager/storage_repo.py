"""
External File & Photo Attachment Storage Repository.
Stores uploaded photos and technical files OUTSIDE the database:
  - Primary: Local external disk directory (`../storage/uploads` or `PM_STORAGE_DIR/uploads`)
  - Optional: S3-compatible Object Storage adapter using pure-Python AWS SigV4 (no boto3 required)
Only lightweight file metadata & SHA-256 references are stored in the `attachments` table.
"""

from __future__ import annotations

import hashlib
import hmac
import mimetypes
import re
import urllib.parse
import urllib.request
import uuid
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

import config
from .connection import get_connection
from .forensic_logger import log_event

MAX_ATTACHMENT_BYTES = 15 * 1024 * 1024  # 15 MB
ALLOWED_EXTENSIONS = {
    ".png",
    ".jpg",
    ".jpeg",
    ".webp",
    ".gif",
    ".bmp",
    ".svg",
    ".pdf",
    ".txt",
    ".csv",
    ".xlsx",
    ".xls",
    ".doc",
    ".docx",
}


def _safe_filename(name: str) -> str:
    base = Path(name or "file.bin").name
    cleaned = re.sub(r"[^a-zA-Z0-9._\-\u0600-\u06FF]", "_", base).strip("._")
    return cleaned or "attachment.bin"


def _s3_configured() -> bool:
    return (
        config.STORAGE_BACKEND == "s3"
        and bool(config.S3_BUCKET)
        and bool(config.S3_ENDPOINT)
        and bool(config.S3_ACCESS_KEY)
        and bool(config.S3_SECRET_KEY)
    )


def _s3_sign_request(method: str, object_key: str, payload: bytes = b"", content_type: str = "") -> tuple[str, dict[str, str]]:
    """Minimal AWS Signature Version 4 signer for S3-compatible PUT/GET/DELETE."""
    endpoint = config.S3_ENDPOINT.rstrip("/")
    parsed = urllib.parse.urlparse(endpoint)
    host = parsed.netloc
    base_path = parsed.path.rstrip("/")
    url_path = f"{base_path}/{config.S3_BUCKET}/{object_key.lstrip('/')}"
    full_url = f"{parsed.scheme}://{host}{url_path}"

    now = datetime.now(timezone.utc)
    amz_date = now.strftime("%Y%m%dT%H%M%SZ")
    date_stamp = now.strftime("%Y%m%d")
    payload_hash = hashlib.sha256(payload).hexdigest()

    headers = {
        "host": host,
        "x-amz-date": amz_date,
        "x-amz-content-sha256": payload_hash,
    }
    if content_type:
        headers["content-type"] = content_type

    signed_keys = sorted(headers.keys())
    canonical_headers = "".join(f"{k}:{headers[k]}\n" for k in signed_keys)
    signed_headers = ";".join(signed_keys)
    canonical_req = f"{method}\n{url_path}\n\n{canonical_headers}\n{signed_headers}\n{payload_hash}"

    scope = f"{date_stamp}/{config.S3_REGION}/s3/aws4_request"
    string_to_sign = f"AWS4-HMAC-SHA256\n{amz_date}\n{scope}\n{hashlib.sha256(canonical_req.encode('utf-8')).hexdigest()}"

    def _sign(key: bytes, msg: str) -> bytes:
        return hmac.new(key, msg.encode("utf-8"), hashlib.sha256).digest()

    k_date = _sign(f"AWS4{config.S3_SECRET_KEY}".encode("utf-8"), date_stamp)
    k_region = _sign(k_date, config.S3_REGION)
    k_service = _sign(k_region, "s3")
    k_signing = _sign(k_service, "aws4_request")
    sig = hmac.new(k_signing, string_to_sign.encode("utf-8"), hashlib.sha256).hexdigest()

    headers["Authorization"] = (
        f"AWS4-HMAC-SHA256 Credential={config.S3_ACCESS_KEY}/{scope}, SignedHeaders={signed_headers}, Signature={sig}"
    )
    return full_url, headers


class StorageRepository:
    """Manages external attachment storage (disk + optional S3) and metadata in `attachments`."""

    @staticmethod
    def list_attachments(entity_type: str | None = None, entity_id: int | None = None) -> list[dict[str, Any]]:
        with get_connection() as conn:
            sql = """
                SELECT att.*, (p.first_name || ' ' || p.last_name) AS uploaded_by_name
                FROM attachments att
                LEFT JOIN personnel p ON p.id = att.uploaded_by
                WHERE 1=1
            """
            params: list[Any] = []
            if entity_type:
                sql += " AND att.entity_type = ?"
                params.append(entity_type)
            if entity_id is not None:
                sql += " AND att.entity_id = ?"
                params.append(int(entity_id))
            sql += " ORDER BY att.id DESC"
            rows = conn.execute(sql, params).fetchall()
            out: list[dict[str, Any]] = []
            for r in rows:
                d = dict(r)
                d["download_url"] = f"/api/attachments/{d['id']}/download"
                out.append(d)
            return out

    @staticmethod
    def save_attachment(
        *,
        entity_type: str,
        entity_id: int,
        original_name: str,
        raw_bytes: bytes,
        mime_type: str = "",
        uploaded_by: int | None = None,
    ) -> dict[str, Any]:
        if not raw_bytes:
            raise ValueError("فایل پیوست خالی است.")
        if len(raw_bytes) > MAX_ATTACHMENT_BYTES:
            raise ValueError("حجم فایل پیوست نباید بیشتر از ۱۵ مگابایت باشد.")

        safe_name = _safe_filename(original_name)
        ext = Path(safe_name).suffix.lower()
        if ext and ext not in ALLOWED_EXTENSIONS:
            raise ValueError(f"پسوند فایل «{ext}» مجاز نیست.")

        guessed_mime = mime_type or mimetypes.guess_type(safe_name)[0] or "application/octet-stream"
        sha256 = hashlib.sha256(raw_bytes).hexdigest()
        now = datetime.now(timezone.utc)
        object_key = f"{entity_type}/{now.strftime('%Y/%m')}/{uuid.uuid4().hex[:12]}_{safe_name}"

        backend = "disk"
        if _s3_configured():
            try:
                url, headers = _s3_sign_request("PUT", object_key, raw_bytes, guessed_mime)
                req = urllib.request.Request(url, data=raw_bytes, headers=headers, method="PUT")
                with urllib.request.urlopen(req, timeout=20.0) as resp:
                    if 200 <= resp.status < 300:
                        backend = "s3"
            except Exception as exc:
                log_event("WARNING", "runtime", f"S3 upload failed, falling back to local disk: {exc}", exc=exc)
                backend = "disk"

        if backend == "disk":
            target_path = config.UPLOADS_DIR / object_key
            target_path.parent.mkdir(parents=True, exist_ok=True)
            target_path.write_bytes(raw_bytes)

        with get_connection() as conn:
            cur = conn.execute(
                """
                INSERT INTO attachments
                (entity_type, entity_id, storage_backend, object_key, original_name, mime_type, size_bytes, sha256, uploaded_by, created_at)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'))
                """,
                (
                    str(entity_type).strip(),
                    int(entity_id),
                    backend,
                    object_key,
                    safe_name,
                    guessed_mime,
                    len(raw_bytes),
                    sha256,
                    int(uploaded_by) if uploaded_by else None,
                ),
            )
            row = conn.execute("SELECT * FROM attachments WHERE id = ?", (int(cur.lastrowid),)).fetchone()
            out = dict(row)
            out["download_url"] = f"/api/attachments/{out['id']}/download"
            return out

    @staticmethod
    def read_attachment_bytes(att_id: int) -> tuple[dict[str, Any], bytes]:
        with get_connection() as conn:
            row = conn.execute("SELECT * FROM attachments WHERE id = ?", (int(att_id),)).fetchone()
            if not row:
                raise KeyError("فایل پیوست مورد نظر یافت نشد.")
            meta = dict(row)

        if meta["storage_backend"] == "s3" and _s3_configured():
            url, headers = _s3_sign_request("GET", meta["object_key"])
            req = urllib.request.Request(url, headers=headers, method="GET")
            with urllib.request.urlopen(req, timeout=20.0) as resp:
                return meta, resp.read()

        file_path = (config.UPLOADS_DIR / meta["object_key"]).resolve()
        uploads_root = config.UPLOADS_DIR.resolve()
        if not str(file_path).startswith(str(uploads_root)) or not file_path.is_file():
            raise FileNotFoundError("فایل فیزیکی پیوست روی دیسک یافت نشد.")
        return meta, file_path.read_bytes()

    @staticmethod
    def delete_attachment(att_id: int) -> bool:
        with get_connection() as conn:
            row = conn.execute("SELECT * FROM attachments WHERE id = ?", (int(att_id),)).fetchone()
            if not row:
                return False
            meta = dict(row)
            conn.execute("DELETE FROM attachments WHERE id = ?", (int(att_id),))

        if meta["storage_backend"] == "s3" and _s3_configured():
            try:
                url, headers = _s3_sign_request("DELETE", meta["object_key"])
                req = urllib.request.Request(url, headers=headers, method="DELETE")
                urllib.request.urlopen(req, timeout=15.0).close()
            except Exception:
                pass
        else:
            file_path = (config.UPLOADS_DIR / meta["object_key"]).resolve()
            if str(file_path).startswith(str(config.UPLOADS_DIR.resolve())):
                file_path.unlink(missing_ok=True)
        return True
