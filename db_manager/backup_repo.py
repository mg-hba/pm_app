"""
Developer-Exclusive Multi-Format Database Console Repository.
Supports Full Database & Per-Section Export / Import in 5 formats:
  - SQLite (.db)
  - SQL Script (.sql)
  - Excel Workbook (.xlsx)
  - UTF-8 CSV (.csv)
  - JSON (.json)
Plus database overview inspection and safe selective/full database wipe (with automatic .bak.db snapshot).
Never exports password hashes or active session tokens in text formats.
"""

from __future__ import annotations

import csv
import io
import json
import shutil
import sqlite3
import tempfile
from datetime import datetime
from pathlib import Path
from typing import Any

from config import APP_VERSION
from .connection import get_connection, get_db_path, init_database, reset_init_state
from .xlsx_codec import export_xlsx_bytes, import_xlsx_bytes


MAX_DB_UPLOAD_BYTES = 30 * 1024 * 1024
SQLITE_HEADER_MAGIC = b"SQLite format 3\x00"

SECTION_TABLES: dict[str, list[str]] = {
    "assets_tree": ["equipment_types", "assets_tree"],
    "spare_parts": ["part_categories", "spare_parts"],
    "work_orders": ["action_templates", "pm_schedules", "work_orders"],
    "em_logs": ["em_logs"],
    "work_reports": ["work_reports", "notifications"],
    "shifts": ["shifts", "shift_types", "shift_codes", "shift_rotation_entries"],
    "personnel_org": [
        "org_roles",
        "org_units",
        "shifts",
        "shift_types",
        "shift_codes",
        "shift_rotation_entries",
        "personnel",
        "asset_responsibilities",
    ],
}

SECTION_LABELS: dict[str, str] = {
    "assets_tree": "درخت دارایی‌ها و تجهیزات",
    "spare_parts": "انبار قطعات یدکی",
    "work_orders": "دستور کارها، PM و اقدامات پیش‌فرض",
    "em_logs": "خرابی‌ها و توقفات اضطراری (EM)",
    "work_reports": "گزارش کار و اعلان‌ها",
    "shifts": "شیفت‌ها، کدهای شیفت و چرخه نوبت‌کاری",
    "personnel_org": "سازمان، سمت‌ها، پرسنل و مسئولیت‌ها",
}

FULL_EXPORT_TABLES: list[str] = [
    "equipment_types",
    "assets_tree",
    "part_categories",
    "spare_parts",
    "action_templates",
    "pm_schedules",
    "work_orders",
    "em_logs",
    "org_roles",
    "org_units",
    "shifts",
    "shift_types",
    "shift_codes",
    "shift_rotation_entries",
    "personnel",
    "asset_responsibilities",
    "work_reports",
    "notifications",
]

REQUIRED_CORE_TABLES = {"assets_tree", "personnel", "work_orders", "spare_parts"}
SUPPORTED_FORMATS = ("db", "sql", "xlsx", "csv", "json")


def _safe_select_table(conn: sqlite3.Connection, table: str) -> tuple[list[str], list[dict[str, Any]]]:
    exists = conn.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?", (table,)).fetchone()
    if not exists:
        return [], []
    col_info = conn.execute(f"PRAGMA table_info({table})").fetchall()
    cols = [str(c[1]) for c in col_info if str(c[1]) != "password_hash"]
    rows = conn.execute(f"SELECT * FROM {table}").fetchall()  # noqa: S608
    out: list[dict[str, Any]] = []
    for row in rows:
        d = dict(row)
        d.pop("password_hash", None)
        out.append(d)
    return cols, out


def _sql_literal(val: Any) -> str:
    if val is None:
        return "NULL"
    if isinstance(val, bool):
        return "1" if val else "0"
    if isinstance(val, (int, float)):
        return str(val)
    if isinstance(val, (bytes, bytearray)):
        return "X'" + bytes(val).hex() + "'"
    s = str(val).replace("'", "''")
    return f"'{s}'"


def _build_sql_script(conn: sqlite3.Connection, table_names: list[str], label: str) -> str:
    lines = [
        f"-- PM System SQL Export ({label})",
        f"-- Version: {APP_VERSION}",
        f"-- Exported At: {datetime.utcnow().strftime('%Y-%m-%d %H:%M:%S')} UTC",
        "PRAGMA foreign_keys = OFF;",
        "BEGIN TRANSACTION;",
        "",
    ]
    for tbl in table_names:
        schema_row = conn.execute(
            "SELECT sql FROM sqlite_master WHERE type='table' AND name=?",
            (tbl,),
        ).fetchone()
        if not schema_row or not schema_row["sql"]:
            continue
        cols, rows = _safe_select_table(conn, tbl)
        lines.append(f"-- Table: {tbl} ({len(rows)} rows)")
        if cols and rows:
            col_list = ", ".join(f'"{c}"' for c in cols)
            for row in rows:
                vals = ", ".join(_sql_literal(row.get(c)) for c in cols)
                lines.append(f'INSERT OR REPLACE INTO "{tbl}" ({col_list}) VALUES ({vals});')
        lines.append("")

    lines.append("COMMIT;")
    lines.append("PRAGMA foreign_keys = ON;")
    return "\n".join(lines)


def _build_csv_bytes(tables_data: dict[str, list[dict[str, Any]]], table_cols: dict[str, list[str]]) -> bytes:
    buf = io.StringIO()
    non_empty_tables = list(tables_data.keys())
    if len(non_empty_tables) == 1:
        tbl = non_empty_tables[0]
        rows = tables_data[tbl]
        cols = table_cols.get(tbl) or (list(rows[0].keys()) if rows else [])
        writer = csv.writer(buf)
        if cols:
            writer.writerow(cols)
            for r in rows:
                writer.writerow([r.get(c, "") if r.get(c) is not None else "" for c in cols])
    else:
        writer = csv.writer(buf)
        for tbl in non_empty_tables:
            rows = tables_data[tbl]
            cols = table_cols.get(tbl) or (list(rows[0].keys()) if rows else [])
            writer.writerow([f"#TABLE:{tbl}"])
            if cols:
                writer.writerow(cols)
                for r in rows:
                    writer.writerow([r.get(c, "") if r.get(c) is not None else "" for c in cols])
            writer.writerow([])
    return ("\ufeff" + buf.getvalue()).encode("utf-8")


def _parse_csv_bytes(raw_bytes: bytes, default_table: str) -> dict[str, list[dict[str, Any]]]:
    text = raw_bytes.decode("utf-8-sig")
    reader = csv.reader(io.StringIO(text))
    rows_raw = list(reader)
    if not rows_raw:
        return {}

    tables: dict[str, list[dict[str, Any]]] = {}
    has_markers = any(r and str(r[0]).startswith("#TABLE:") for r in rows_raw)
    if not has_markers:
        headers = [str(h).strip() for h in rows_raw[0]]
        records: list[dict[str, Any]] = []
        for r in rows_raw[1:]:
            if not any(str(x).strip() for x in r):
                continue
            rec = {headers[i]: (r[i] if i < len(r) else "") for i in range(len(headers)) if headers[i]}
            if rec:
                records.append(rec)
        tables[default_table] = records
        return tables

    curr_tbl: str | None = None
    curr_headers: list[str] | None = None
    for r in rows_raw:
        if not r or not any(str(x).strip() for x in r):
            curr_headers = None
            continue
        first = str(r[0]).strip()
        if first.startswith("#TABLE:"):
            curr_tbl = first.split("#TABLE:", 1)[1].strip()
            tables.setdefault(curr_tbl, [])
            curr_headers = None
            continue
        if curr_tbl is None:
            continue
        if curr_headers is None:
            curr_headers = [str(h).strip() for h in r]
            continue
        rec = {curr_headers[i]: (r[i] if i < len(r) else "") for i in range(len(curr_headers)) if curr_headers[i]}
        if rec:
            tables[curr_tbl].append(rec)
    return tables


def _export_subset_sqlite_bytes(table_names: list[str]) -> bytes:
    """Create a standalone SQLite .db file containing selected tables (minus password_hash)."""
    db_path = get_db_path()
    with tempfile.NamedTemporaryFile(suffix=".db", delete=False) as tmp:
        tmp_path = Path(tmp.name)
    try:
        src = sqlite3.connect(str(db_path), timeout=20.0)
        src.row_factory = sqlite3.Row
        dst = sqlite3.connect(str(tmp_path))
        try:
            for tbl in table_names:
                srow = src.execute("SELECT sql FROM sqlite_master WHERE type='table' AND name=?", (tbl,)).fetchone()
                if not srow or not srow["sql"]:
                    continue
                dst.execute(srow["sql"])
                cols, rows = _safe_select_table(src, tbl)
                if cols and rows:
                    col_sql = ", ".join(f'"{c}"' for c in cols)
                    ph = ", ".join("?" for _ in cols)
                    for r in rows:
                        dst.execute(f'INSERT INTO "{tbl}" ({col_sql}) VALUES ({ph})', [r.get(c) for c in cols])
            dst.commit()
        finally:
            dst.close()
            src.close()
        return tmp_path.read_bytes()
    finally:
        tmp_path.unlink(missing_ok=True)


class BackupRepository:
    """Provides developer-only 5-format export/import, inspection, and safe wipe operations."""

    @staticmethod
    def get_database_overview() -> dict[str, Any]:
        init_database()
        db_path = get_db_path()
        size_bytes = db_path.stat().st_size if db_path.exists() else 0
        with get_connection() as conn:
            table_counts: dict[str, int] = {}
            for tbl in FULL_EXPORT_TABLES:
                exists = conn.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?", (tbl,)).fetchone()
                if exists:
                    table_counts[tbl] = int(conn.execute(f"SELECT COUNT(*) FROM {tbl}").fetchone()[0])
                else:
                    table_counts[tbl] = 0

        sections_summary = []
        for skey, s_tables in SECTION_TABLES.items():
            sections_summary.append({
                "key": skey,
                "label": SECTION_LABELS.get(skey, skey),
                "tables": s_tables,
                "row_count": sum(table_counts.get(t, 0) for t in s_tables),
            })

        return {
            "db_path": str(db_path),
            "db_dir": str(db_path.parent),
            "db_filename": db_path.name,
            "size_bytes": size_bytes,
            "size_kb": round(size_bytes / 1024.0, 1),
            "table_counts": table_counts,
            "sections": sections_summary,
            "formats": [
                {"key": "db", "label": "SQLite (.db)", "ext": ".db"},
                {"key": "sql", "label": "اسکریپت SQL (.sql)", "ext": ".sql"},
                {"key": "xlsx", "label": "فایل اکسل (.xlsx)", "ext": ".xlsx"},
                {"key": "csv", "label": "فایل متنی CSV (.csv)", "ext": ".csv"},
                {"key": "json", "label": "فایل ساختاریافته JSON (.json)", "ext": ".json"},
            ],
        }

    @staticmethod
    def export_full_sqlite_bytes() -> bytes:
        init_database()
        db_path = get_db_path()
        with tempfile.NamedTemporaryFile(suffix=".db", delete=False) as tmp:
            tmp_path = Path(tmp.name)
        try:
            src = sqlite3.connect(str(db_path), timeout=30.0)
            dst = sqlite3.connect(str(tmp_path))
            try:
                src.backup(dst)
            finally:
                dst.close()
                src.close()
            return tmp_path.read_bytes()
        finally:
            tmp_path.unlink(missing_ok=True)

    @classmethod
    def export_full(cls, fmt: str = "db") -> tuple[str, str, bytes]:
        f = fmt.lower().strip()
        if f not in SUPPORTED_FORMATS:
            raise ValueError(f"فرمت «{fmt}» پشتیبانی نمی‌شود. فرمت‌های مجاز: db, sql, xlsx, csv, json")

        stamp = datetime.now().strftime("%Y%m%d_%H%M")
        if f == "db":
            return (
                "application/x-sqlite3",
                f"pm_full_v{APP_VERSION}_{stamp}.db",
                cls.export_full_sqlite_bytes(),
            )

        with get_connection() as conn:
            tables_data: dict[str, list[dict[str, Any]]] = {}
            table_cols: dict[str, list[str]] = {}
            for tbl in FULL_EXPORT_TABLES:
                cols, rows = _safe_select_table(conn, tbl)
                tables_data[tbl] = rows
                table_cols[tbl] = cols

            if f == "sql":
                sql_text = _build_sql_script(conn, FULL_EXPORT_TABLES, "Full Database")
                return (
                    "application/sql; charset=utf-8",
                    f"pm_full_v{APP_VERSION}_{stamp}.sql",
                    sql_text.encode("utf-8"),
                )

        if f == "xlsx":
            return (
                "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
                f"pm_full_v{APP_VERSION}_{stamp}.xlsx",
                export_xlsx_bytes(tables_data, table_cols),
            )
        if f == "csv":
            return (
                "text/csv; charset=utf-8",
                f"pm_full_v{APP_VERSION}_{stamp}.csv",
                _build_csv_bytes(tables_data, table_cols),
            )

        payload = {
            "format": "pm_full_backup_v2",
            "app_version": APP_VERSION,
            "exported_at": datetime.utcnow().strftime("%Y-%m-%d %H:%M:%S"),
            "tables": tables_data,
        }
        return (
            "application/json; charset=utf-8",
            f"pm_full_v{APP_VERSION}_{stamp}.json",
            json.dumps(payload, ensure_ascii=False, indent=2).encode("utf-8"),
        )

    @classmethod
    def export_section(cls, section_key: str, fmt: str = "json") -> tuple[str, str, bytes]:
        if section_key not in SECTION_TABLES:
            raise KeyError(f"بخش «{section_key}» شناخته‌شده نیست.")
        f = fmt.lower().strip()
        if f not in SUPPORTED_FORMATS:
            raise ValueError(f"فرمت «{fmt}» پشتیبانی نمی‌شود.")

        tbls = SECTION_TABLES[section_key]
        stamp = datetime.now().strftime("%Y%m%d_%H%M")

        if f == "db":
            return (
                "application/x-sqlite3",
                f"pm_{section_key}_v{APP_VERSION}_{stamp}.db",
                _export_subset_sqlite_bytes(tbls),
            )

        with get_connection() as conn:
            tables_data: dict[str, list[dict[str, Any]]] = {}
            table_cols: dict[str, list[str]] = {}
            counts: dict[str, int] = {}
            for tbl in tbls:
                cols, rows = _safe_select_table(conn, tbl)
                tables_data[tbl] = rows
                table_cols[tbl] = cols
                counts[tbl] = len(rows)

            if f == "sql":
                sql_text = _build_sql_script(conn, tbls, f"Section: {section_key}")
                return (
                    "application/sql; charset=utf-8",
                    f"pm_{section_key}_v{APP_VERSION}_{stamp}.sql",
                    sql_text.encode("utf-8"),
                )

        if f == "xlsx":
            return (
                "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
                f"pm_{section_key}_v{APP_VERSION}_{stamp}.xlsx",
                export_xlsx_bytes(tables_data, table_cols),
            )
        if f == "csv":
            return (
                "text/csv; charset=utf-8",
                f"pm_{section_key}_v{APP_VERSION}_{stamp}.csv",
                _build_csv_bytes(tables_data, table_cols),
            )

        payload = {
            "format": "pm_section_backup_v2",
            "app_version": APP_VERSION,
            "section": section_key,
            "exported_at": datetime.utcnow().strftime("%Y-%m-%d %H:%M:%S"),
            "counts": counts,
            "tables": tables_data,
        }
        return (
            "application/json; charset=utf-8",
            f"pm_{section_key}_v{APP_VERSION}_{stamp}.json",
            json.dumps(payload, ensure_ascii=False, indent=2).encode("utf-8"),
        )

    @staticmethod
    def _create_safety_snapshot() -> str:
        db_path = get_db_path()
        db_path.parent.mkdir(parents=True, exist_ok=True)
        backup_path = db_path.with_suffix(".bak.db")
        if db_path.exists():
            shutil.copy2(db_path, backup_path)
        return backup_path.name

    @classmethod
    def import_full_sqlite_bytes(cls, raw_bytes: bytes) -> dict[str, Any]:
        if not raw_bytes or len(raw_bytes) < 100:
            raise ValueError("فایل پایگاه‌داده ارسالی خالی یا نامعتبر است.")
        if len(raw_bytes) > MAX_DB_UPLOAD_BYTES:
            raise ValueError("حجم فایل پایگاه‌داده بیش از حد مجاز (۳۰ مگابایت) است.")
        if not raw_bytes.startswith(SQLITE_HEADER_MAGIC):
            raise ValueError("فرمت فایل معتبر نیست؛ فایل باید یک پایگاه‌داده استاندارد SQLite (.db) باشد.")

        with tempfile.NamedTemporaryFile(suffix=".db", delete=False) as tmp:
            tmp.write(raw_bytes)
            tmp_path = Path(tmp.name)

        try:
            check_conn = sqlite3.connect(str(tmp_path), timeout=10.0)
            try:
                integrity = check_conn.execute("PRAGMA integrity_check").fetchone()
                if not integrity or str(integrity[0]).lower() != "ok":
                    raise ValueError("بررسی سلامت فایل SQLite (integrity_check) ناموفق بود.")
                tables = {
                    str(r[0])
                    for r in check_conn.execute("SELECT name FROM sqlite_master WHERE type='table'").fetchall()
                }
                missing = REQUIRED_CORE_TABLES - tables
                if missing:
                    raise ValueError(f"فایل پایگاه‌داده فاقد جداول اصلی سامانه است: {', '.join(sorted(missing))}")
            finally:
                check_conn.close()

            backup_name = cls._create_safety_snapshot()
            db_path = get_db_path()
            for suffix in ("-wal", "-shm"):
                sidecar = Path(str(db_path) + suffix)
                if sidecar.exists():
                    sidecar.unlink(missing_ok=True)

            shutil.copy2(tmp_path, db_path)
            reset_init_state()
            init_database()
            return {
                "restored": True,
                "format": "db",
                "backup_file": backup_name,
                "restored_at": datetime.utcnow().strftime("%Y-%m-%d %H:%M:%S"),
            }
        finally:
            tmp_path.unlink(missing_ok=True)

    @classmethod
    def import_full(cls, raw_bytes: bytes, fmt: str | None = None, filename: str = "") -> dict[str, Any]:
        if not raw_bytes:
            raise ValueError("فایل ارسالی خالی است.")
        if len(raw_bytes) > MAX_DB_UPLOAD_BYTES:
            raise ValueError("حجم فایل ارسالی بیش از حد مجاز است.")

        f = (fmt or "").lower().strip()
        if not f and filename:
            ext = Path(filename).suffix.lower().lstrip(".")
            if ext in SUPPORTED_FORMATS:
                f = ext
        if not f:
            if raw_bytes.startswith(SQLITE_HEADER_MAGIC):
                f = "db"
            elif raw_bytes[:4] == b"PK\x03\x04":
                f = "xlsx"
            elif raw_bytes.lstrip().startswith(b"{"):
                f = "json"
            elif b"INSERT" in raw_bytes[:4096].upper() or b"CREATE TABLE" in raw_bytes[:4096].upper():
                f = "sql"
            else:
                f = "csv"

        if f == "db":
            return cls.import_full_sqlite_bytes(raw_bytes)

        backup_name = cls._create_safety_snapshot()
        tables_payload = cls._decode_payload_to_tables(raw_bytes, f, FULL_EXPORT_TABLES, default_table="assets_tree")
        merged_counts: dict[str, int] = {}
        for sec_key in ("assets_tree", "spare_parts", "personnel_org", "work_orders", "em_logs", "work_reports"):
            sec_tables = {t: tables_payload.get(t, []) for t in SECTION_TABLES[sec_key] if t in tables_payload}
            if sec_tables:
                res = cls._merge_section_tables(sec_key, sec_tables)
                merged_counts.update(res.get("counts", {}))

        return {
            "restored": True,
            "format": f,
            "backup_file": backup_name,
            "counts": merged_counts,
            "restored_at": datetime.utcnow().strftime("%Y-%m-%d %H:%M:%S"),
        }

    @classmethod
    def import_section_bytes(
        cls,
        section_key: str,
        raw_bytes: bytes,
        fmt: str | None = None,
        filename: str = "",
    ) -> dict[str, Any]:
        if section_key not in SECTION_TABLES:
            raise KeyError(f"بخش «{section_key}» شناخته‌شده نیست.")
        if not raw_bytes:
            raise ValueError("فایل ارسالی خالی است.")
        if len(raw_bytes) > MAX_DB_UPLOAD_BYTES:
            raise ValueError("حجم فایل ارسالی بیش از حد مجاز است.")

        f = (fmt or "").lower().strip()
        if not f and filename:
            ext = Path(filename).suffix.lower().lstrip(".")
            if ext in SUPPORTED_FORMATS:
                f = ext
        if not f:
            if raw_bytes.startswith(SQLITE_HEADER_MAGIC):
                f = "db"
            elif raw_bytes[:4] == b"PK\x03\x04":
                f = "xlsx"
            elif raw_bytes.lstrip().startswith(b"{"):
                f = "json"
            elif b"INSERT" in raw_bytes[:4096].upper() or b"CREATE TABLE" in raw_bytes[:4096].upper():
                f = "sql"
            else:
                f = "csv"

        cls._create_safety_snapshot()
        tbls = SECTION_TABLES[section_key]
        default_tbl = tbls[-1]
        tables_payload = cls._decode_payload_to_tables(raw_bytes, f, tbls, default_table=default_tbl)
        res = cls._merge_section_tables(section_key, tables_payload)
        res["format"] = f
        return res

    @staticmethod
    def _decode_payload_to_tables(
        raw_bytes: bytes,
        fmt: str,
        allowed_tables: list[str],
        default_table: str,
    ) -> dict[str, list[dict[str, Any]]]:
        if fmt == "db":
            with tempfile.NamedTemporaryFile(suffix=".db", delete=False) as tmp:
                tmp.write(raw_bytes)
                tmp_path = Path(tmp.name)
            try:
                src = sqlite3.connect(str(tmp_path), timeout=10.0)
                src.row_factory = sqlite3.Row
                try:
                    integrity = src.execute("PRAGMA integrity_check").fetchone()
                    if not integrity or str(integrity[0]).lower() != "ok":
                        raise ValueError("فایل SQLite انتخاب‌شده آسیب‌دیده است.")
                    out: dict[str, list[dict[str, Any]]] = {}
                    for tbl in allowed_tables:
                        _, rows = _safe_select_table(src, tbl)
                        out[tbl] = rows
                    return out
                finally:
                    src.close()
            finally:
                tmp_path.unlink(missing_ok=True)

        if fmt == "sql":
            sql_text = raw_bytes.decode("utf-8-sig")
            temp_mem = sqlite3.connect(":memory:")
            temp_mem.row_factory = sqlite3.Row
            try:
                # Apply current schema first so INSERT-only SQL scripts also succeed
                from config import SCHEMA_PATH

                temp_mem.executescript(SCHEMA_PATH.read_text(encoding="utf-8"))
                # Filter out lines attempting to create duplicate tables safely by executing statements
                temp_mem.executescript(sql_text)
                out = {}
                for tbl in allowed_tables:
                    _, rows = _safe_select_table(temp_mem, tbl)
                    if rows:
                        out[tbl] = rows
                return out
            except sqlite3.Error as exc:
                raise ValueError(f"خطا در اجرای اسکریپت SQL: {exc}") from exc
            finally:
                temp_mem.close()

        if fmt == "xlsx":
            parsed = import_xlsx_bytes(raw_bytes)
            out = {}
            for sname, rows in parsed.items():
                if sname in allowed_tables:
                    out[sname] = rows
                elif len(parsed) == 1:
                    out[default_table] = rows
            return out

        if fmt == "csv":
            parsed = _parse_csv_bytes(raw_bytes, default_table=default_table)
            return {k: v for k, v in parsed.items() if k in allowed_tables or len(parsed) == 1}

        if fmt == "json":
            try:
                parsed = json.loads(raw_bytes.decode("utf-8-sig"))
            except (UnicodeDecodeError, ValueError) as exc:
                raise ValueError("فایل JSON معتبر نیست.") from exc
            if isinstance(parsed, dict) and isinstance(parsed.get("tables"), dict):
                return parsed["tables"]
            if isinstance(parsed, list):
                return {default_table: parsed}
            raise ValueError("ساختار JSON ارسالی با فرمت پشتیبان سامانه همخوانی ندارد.")

        raise ValueError(f"فرمت «{fmt}» برای ایمپورت پشتیبانی نمی‌شود.")

    @classmethod
    def wipe_database(cls, scope: str = "all", preserve_developer: bool = True) -> dict[str, Any]:
        """
        Safely clear a specific section or wipe all operational data (always keeping a .bak.db snapshot).
        When preserve_developer=True, the primary developer account and system_versions remain intact.
        """
        backup_name = cls._create_safety_snapshot()
        cleared_tables: list[str] = []

        with get_connection() as conn:
            conn.execute("PRAGMA foreign_keys = OFF")
            try:
                if scope == "all":
                    targets = [
                        "notifications",
                        "work_reports",
                        "em_logs",
                        "work_orders",
                        "pm_schedules",
                        "action_templates",
                        "spare_parts",
                        "part_categories",
                        "asset_responsibilities",
                        "assets_tree",
                        "equipment_types",
                        "shift_rotation_entries",
                        "shift_codes",
                        "shift_types",
                        "shifts",
                        "org_units",
                        "org_roles",
                    ]
                    for tbl in targets:
                        conn.execute(f"DELETE FROM {tbl}")  # noqa: S608
                        cleared_tables.append(tbl)
                    if preserve_developer:
                        conn.execute("DELETE FROM personnel WHERE COALESCE(is_developer, 0) != 1")
                        cleared_tables.append("personnel (غیرتوسعه‌دهنده)")
                    else:
                        conn.execute("DELETE FROM user_sessions")
                        conn.execute("DELETE FROM personnel")
                        cleared_tables.extend(["personnel", "user_sessions"])
                elif scope in SECTION_TABLES:
                    for tbl in reversed(SECTION_TABLES[scope]):
                        if tbl == "personnel" and preserve_developer:
                            conn.execute("DELETE FROM personnel WHERE COALESCE(is_developer, 0) != 1")
                            cleared_tables.append("personnel (غیرتوسعه‌دهنده)")
                        else:
                            conn.execute(f"DELETE FROM {tbl}")  # noqa: S608
                            cleared_tables.append(tbl)
                else:
                    raise KeyError(f"دامنه پاک‌سازی «{scope}» معتبر نیست.")
            finally:
                conn.execute("PRAGMA foreign_keys = ON")

        return {
            "wiped": True,
            "scope": scope,
            "backup_file": backup_name,
            "cleared_tables": cleared_tables,
        }

    @staticmethod
    def _merge_section_tables(section_key: str, tables_payload: dict[str, list[dict[str, Any]]]) -> dict[str, Any]:
        counts: dict[str, int] = {}
        with get_connection() as conn:
            if section_key == "assets_tree":
                eq_rows = tables_payload.get("equipment_types") or []
                for r in eq_rows:
                    name = str(r.get("name") or "").strip()
                    if name:
                        conn.execute(
                            "INSERT OR IGNORE INTO equipment_types (name, description) VALUES (?, ?)",
                            (name, str(r.get("description") or "")),
                        )
                counts["equipment_types"] = len(eq_rows)

                asset_rows = sorted(
                    tables_payload.get("assets_tree") or [],
                    key=lambda x: (int(x.get("level") or 1), int(x.get("id") or 0)),
                )
                id_map: dict[int, int] = {}
                applied = 0
                for r in asset_rows:
                    code = str(r.get("code") or "").strip()
                    name = str(r.get("name") or "").strip()
                    if not code or not name:
                        continue
                    old_id = r.get("id")
                    old_pid = r.get("parent_id")
                    mapped_pid = id_map.get(int(old_pid)) if old_pid not in (None, "", 0) else None
                    if mapped_pid is None and old_pid not in (None, "", 0):
                        exists_p = conn.execute("SELECT id FROM assets_tree WHERE id = ?", (int(old_pid),)).fetchone()
                        mapped_pid = int(exists_p["id"]) if exists_p else None

                    linked = r.get("linked_forms")
                    linked_str = json.dumps(linked, ensure_ascii=False) if isinstance(linked, list) else str(linked or '["bom","work_orders","em_logs"]')

                    existing = conn.execute("SELECT id FROM assets_tree WHERE code = ?", (code,)).fetchone()
                    if existing:
                        new_id = int(existing["id"])
                        conn.execute(
                            """
                            UPDATE assets_tree
                            SET parent_id = ?, level = ?, level_label = ?, name = ?, category = ?,
                                equipment_type = ?, status = ?, manufacturer = ?, model_no = ?,
                                serial_no = ?, quantity_in_parent = ?, unit = ?, specs = ?,
                                linked_forms = ?, sort_order = ?, updated_at = datetime('now')
                            WHERE id = ?
                            """,
                            (
                                mapped_pid,
                                int(r.get("level") or 1),
                                str(r.get("level_label") or "نام بخش"),
                                name,
                                str(r.get("category") or "عمومی"),
                                str(r.get("equipment_type") or "تجهیز عمومی"),
                                str(r.get("status") or "operational"),
                                str(r.get("manufacturer") or ""),
                                str(r.get("model_no") or ""),
                                str(r.get("serial_no") or ""),
                                float(r.get("quantity_in_parent") or 1),
                                str(r.get("unit") or "عدد"),
                                str(r.get("specs") or ""),
                                linked_str,
                                int(r.get("sort_order") or 0),
                                new_id,
                            ),
                        )
                    else:
                        cur = conn.execute(
                            """
                            INSERT INTO assets_tree
                            (parent_id, level, level_label, name, code, category, equipment_type, status,
                             manufacturer, model_no, serial_no, quantity_in_parent, unit, specs, linked_forms, sort_order)
                            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                            """,
                            (
                                mapped_pid,
                                int(r.get("level") or 1),
                                str(r.get("level_label") or "نام بخش"),
                                name,
                                code,
                                str(r.get("category") or "عمومی"),
                                str(r.get("equipment_type") or "تجهیز عمومی"),
                                str(r.get("status") or "operational"),
                                str(r.get("manufacturer") or ""),
                                str(r.get("model_no") or ""),
                                str(r.get("serial_no") or ""),
                                float(r.get("quantity_in_parent") or 1),
                                str(r.get("unit") or "عدد"),
                                str(r.get("specs") or ""),
                                linked_str,
                                int(r.get("sort_order") or 0),
                            ),
                        )
                        new_id = int(cur.lastrowid)
                    if old_id not in (None, ""):
                        id_map[int(old_id)] = new_id
                    applied += 1
                counts["assets_tree"] = applied

            elif section_key == "spare_parts":
                cat_rows = tables_payload.get("part_categories") or []
                for c in cat_rows:
                    cname = str(c.get("name") or "").strip()
                    if cname:
                        conn.execute(
                            "INSERT OR IGNORE INTO part_categories (name, description) VALUES (?, ?)",
                            (cname, str(c.get("description") or "")),
                        )
                counts["part_categories"] = len(cat_rows)

                part_rows = tables_payload.get("spare_parts") or []
                applied = 0
                for r in part_rows:
                    pcode = str(r.get("part_code") or "").strip()
                    name = str(r.get("name") or "").strip()
                    if not pcode or not name:
                        continue
                    aid = r.get("asset_node_id")
                    if aid not in (None, ""):
                        exists_a = conn.execute("SELECT id FROM assets_tree WHERE id = ?", (int(aid),)).fetchone()
                        aid = int(exists_a["id"]) if exists_a else None
                    else:
                        aid = None
                    conn.execute(
                        """
                        INSERT INTO spare_parts
                        (asset_node_id, part_code, name, category, unit, quantity, min_stock, location, unit_cost, notes)
                        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                        ON CONFLICT(part_code) DO UPDATE SET
                            asset_node_id = COALESCE(excluded.asset_node_id, spare_parts.asset_node_id),
                            name = excluded.name,
                            category = excluded.category,
                            unit = excluded.unit,
                            quantity = excluded.quantity,
                            min_stock = excluded.min_stock,
                            location = excluded.location,
                            unit_cost = excluded.unit_cost,
                            notes = excluded.notes,
                            updated_at = datetime('now')
                        """,
                        (
                            aid,
                            pcode,
                            name,
                            str(r.get("category") or "مکانیکی"),
                            str(r.get("unit") or "عدد"),
                            float(r.get("quantity") or 0),
                            float(r.get("min_stock") or 2),
                            str(r.get("location") or ""),
                            float(r.get("unit_cost") or 0),
                            str(r.get("notes") or ""),
                        ),
                    )
                    applied += 1
                counts["spare_parts"] = applied

            elif section_key == "work_orders":
                tpl_rows = tables_payload.get("action_templates") or []
                tpl_applied = 0
                for t in tpl_rows:
                    eq = str(t.get("equipment_type") or "").strip()
                    title = str(t.get("title") or "").strip()
                    if not eq or not title:
                        continue
                    dup = conn.execute("SELECT id FROM action_templates WHERE equipment_type = ? AND title = ?", (eq, title)).fetchone()
                    if not dup:
                        conn.execute(
                            "INSERT INTO action_templates (equipment_type, title, default_minutes, notes) VALUES (?, ?, ?, ?)",
                            (eq, title, int(t.get("default_minutes") or 30), str(t.get("notes") or "")),
                        )
                        tpl_applied += 1
                counts["action_templates"] = tpl_applied

                wo_rows = tables_payload.get("work_orders") or []
                wo_applied = 0
                for w in wo_rows:
                    wo_num = str(w.get("wo_number") or "").strip()
                    title = str(w.get("title") or "").strip()
                    aid = w.get("asset_node_id")
                    if not wo_num or not title or not aid:
                        continue
                    exists_a = conn.execute("SELECT id FROM assets_tree WHERE id = ?", (int(aid),)).fetchone()
                    if not exists_a:
                        continue
                    consumed = w.get("consumed_parts")
                    consumed_str = json.dumps(consumed, ensure_ascii=False) if isinstance(consumed, list) else str(consumed or "[]")
                    actions = w.get("selected_actions")
                    actions_str = json.dumps(actions, ensure_ascii=False) if isinstance(actions, list) else str(actions or "[]")
                    conn.execute(
                        """
                        INSERT INTO work_orders
                        (wo_number, asset_node_id, wo_type, discipline, title, description, priority, status,
                         assigned_to, due_date, completed_at, actual_work_hours, consumed_parts, selected_actions)
                        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                        ON CONFLICT(wo_number) DO UPDATE SET
                            title = excluded.title,
                            discipline = excluded.discipline,
                            description = excluded.description,
                            priority = excluded.priority,
                            status = excluded.status,
                            assigned_to = excluded.assigned_to,
                            due_date = excluded.due_date,
                            completed_at = excluded.completed_at,
                            actual_work_hours = excluded.actual_work_hours,
                            consumed_parts = excluded.consumed_parts,
                            selected_actions = excluded.selected_actions,
                            updated_at = datetime('now')
                        """,
                        (
                            wo_num,
                            int(aid),
                            str(w.get("wo_type") or "PM"),
                            str(w.get("discipline") or "عمومی"),
                            title,
                            str(w.get("description") or ""),
                            str(w.get("priority") or "medium"),
                            str(w.get("status") or "open"),
                            str(w.get("assigned_to") or ""),
                            str(w.get("due_date") or datetime.utcnow().strftime("%Y-%m-%d")),
                            w.get("completed_at") or None,
                            float(w.get("actual_work_hours") or 0),
                            consumed_str,
                            actions_str,
                        ),
                    )
                    wo_applied += 1
                counts["work_orders"] = wo_applied

            elif section_key == "em_logs":
                em_rows = tables_payload.get("em_logs") or []
                applied = 0
                for e in em_rows:
                    aid = e.get("asset_node_id")
                    title = str(e.get("title") or "").strip()
                    started_at = str(e.get("started_at") or "").strip()
                    if not aid or not title or not started_at:
                        continue
                    exists_a = conn.execute("SELECT id FROM assets_tree WHERE id = ?", (int(aid),)).fetchone()
                    if not exists_a:
                        continue
                    dup = conn.execute(
                        "SELECT id FROM em_logs WHERE asset_node_id = ? AND title = ? AND started_at = ?",
                        (int(aid), title, started_at),
                    ).fetchone()
                    discs = e.get("disciplines_json") or '["عمومی"]'
                    if isinstance(discs, list):
                        discs = json.dumps(discs, ensure_ascii=False)
                    if dup:
                        conn.execute(
                            """
                            UPDATE em_logs
                            SET disciplines_json = ?, failure_mode = ?, root_cause = ?, action_taken = ?,
                                ended_at = ?, downtime_minutes = ?, work_hours = ?, reported_by = ?
                            WHERE id = ?
                            """,
                            (
                                str(discs),
                                str(e.get("failure_mode") or ""),
                                str(e.get("root_cause") or ""),
                                str(e.get("action_taken") or ""),
                                e.get("ended_at") or None,
                                int(e.get("downtime_minutes") or 0),
                                float(e.get("work_hours") or 0),
                                str(e.get("reported_by") or ""),
                                int(dup["id"]),
                            ),
                        )
                    else:
                        conn.execute(
                            """
                            INSERT INTO em_logs
                            (asset_node_id, title, disciplines_json, failure_mode, root_cause, action_taken,
                             started_at, ended_at, downtime_minutes, work_hours, reported_by)
                            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                            """,
                            (
                                int(aid),
                                title,
                                str(discs),
                                str(e.get("failure_mode") or ""),
                                str(e.get("root_cause") or ""),
                                str(e.get("action_taken") or ""),
                                started_at,
                                e.get("ended_at") or None,
                                int(e.get("downtime_minutes") or 0),
                                float(e.get("work_hours") or 0),
                                str(e.get("reported_by") or ""),
                            ),
                        )
                    applied += 1
                counts["em_logs"] = applied

            elif section_key == "work_reports":
                wr_rows = tables_payload.get("work_reports") or []
                applied = 0
                for wr in wr_rows:
                    aid = wr.get("asset_node_id")
                    title = str(wr.get("title") or "").strip()
                    if not aid or not title:
                        continue
                    exists_a = conn.execute("SELECT id FROM assets_tree WHERE id = ?", (int(aid),)).fetchone()
                    if not exists_a:
                        continue
                    conn.execute(
                        """
                        INSERT INTO work_reports
                        (personnel_id, personnel_name, asset_node_id, report_type, discipline, title,
                         stop_started_at, stop_ended_at, downtime_minutes, work_started_at, work_ended_at,
                         work_hours, stop_reason, action_taken, notes)
                        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                        """,
                        (
                            int(wr["personnel_id"]) if wr.get("personnel_id") else None,
                            str(wr.get("personnel_name") or ""),
                            int(aid),
                            str(wr.get("report_type") or "PM"),
                            str(wr.get("discipline") or "عمومی"),
                            title,
                            str(wr.get("stop_started_at") or ""),
                            str(wr.get("stop_ended_at") or ""),
                            int(wr.get("downtime_minutes") or 0),
                            str(wr.get("work_started_at") or ""),
                            str(wr.get("work_ended_at") or ""),
                            float(wr.get("work_hours") or 0),
                            str(wr.get("stop_reason") or ""),
                            str(wr.get("action_taken") or ""),
                            str(wr.get("notes") or ""),
                        ),
                    )
                    applied += 1
                counts["work_reports"] = applied

            elif section_key in ("shifts", "personnel_org"):
                if section_key == "personnel_org":
                    roles_applied = 0
                    for r in tables_payload.get("org_roles") or []:
                        title = str(r.get("title") or "").strip()
                        if not title:
                            continue
                        conn.execute(
                            """
                            INSERT INTO org_roles (title, hierarchy_rank, default_duties)
                            VALUES (?, ?, ?)
                            ON CONFLICT(title) DO UPDATE SET
                                hierarchy_rank = excluded.hierarchy_rank,
                                default_duties = excluded.default_duties
                            """,
                            (title, int(r.get("hierarchy_rank") or 5), str(r.get("default_duties") or "")),
                        )
                        roles_applied += 1
                    counts["org_roles"] = roles_applied

                shifts_applied = 0
                for s in tables_payload.get("shifts") or []:
                    name = str(s.get("name") or "").strip()
                    if not name:
                        continue
                    conn.execute(
                        """
                        INSERT INTO shifts (name, start_time, end_time, notes)
                        VALUES (?, ?, ?, ?)
                        ON CONFLICT(name) DO UPDATE SET
                            start_time = excluded.start_time,
                            end_time = excluded.end_time,
                            notes = excluded.notes
                        """,
                        (name, str(s.get("start_time") or "07:00"), str(s.get("end_time") or "15:00"), str(s.get("notes") or "")),
                    )
                    shifts_applied += 1
                counts["shifts"] = shifts_applied

                st_id_map: dict[int, int] = {}
                st_applied = 0
                for st in tables_payload.get("shift_types") or []:
                    stname = str(st.get("name") or "").strip()
                    if not stname:
                        continue
                    slots_json = st.get("slots_json") or "[]"
                    if isinstance(slots_json, list):
                        slots_json = json.dumps(slots_json, ensure_ascii=False)
                    ex_st = conn.execute("SELECT id FROM shift_types WHERE name = ?", (stname,)).fetchone()
                    if ex_st:
                        new_stid = int(ex_st["id"])
                        conn.execute(
                            """
                            UPDATE shift_types
                            SET shift_count = ?, hours_per_shift = ?, cycle_days = ?, cycle_start_date = ?, slots_json = ?, notes = ?
                            WHERE id = ?
                            """,
                            (
                                int(st.get("shift_count") or 3),
                                float(st.get("hours_per_shift") or 8),
                                int(st.get("cycle_days") or 3),
                                str(st.get("cycle_start_date") or "2026-01-01"),
                                str(slots_json),
                                str(st.get("notes") or ""),
                                new_stid,
                            ),
                        )
                    else:
                        cur_st = conn.execute(
                            """
                            INSERT INTO shift_types (name, shift_count, hours_per_shift, cycle_days, cycle_start_date, slots_json, notes)
                            VALUES (?, ?, ?, ?, ?, ?, ?)
                            """,
                            (
                                stname,
                                int(st.get("shift_count") or 3),
                                float(st.get("hours_per_shift") or 8),
                                int(st.get("cycle_days") or 3),
                                str(st.get("cycle_start_date") or "2026-01-01"),
                                str(slots_json),
                                str(st.get("notes") or ""),
                            ),
                        )
                        new_stid = int(cur_st.lastrowid)
                    if st.get("id") not in (None, ""):
                        st_id_map[int(st["id"])] = new_stid
                    st_applied += 1
                counts["shift_types"] = st_applied

                sc_id_map: dict[int, int] = {}
                sc_applied = 0
                for sc in tables_payload.get("shift_codes") or []:
                    code_val = str(sc.get("code") or "").strip()
                    if not code_val:
                        continue
                    old_stid = sc.get("shift_type_id")
                    mapped_stid = st_id_map.get(int(old_stid)) if old_stid not in (None, "") else None
                    if mapped_stid is None and old_stid not in (None, ""):
                        ex_t = conn.execute("SELECT id FROM shift_types WHERE id = ?", (int(old_stid),)).fetchone()
                        mapped_stid = int(ex_t["id"]) if ex_t else None
                    if mapped_stid is None:
                        continue
                    ex_sc = conn.execute("SELECT id FROM shift_codes WHERE code = ?", (code_val,)).fetchone()
                    if ex_sc:
                        new_scid = int(ex_sc["id"])
                        conn.execute(
                            "UPDATE shift_codes SET shift_type_id = ?, label = ?, notes = ? WHERE id = ?",
                            (mapped_stid, str(sc.get("label") or ""), str(sc.get("notes") or ""), new_scid),
                        )
                    else:
                        cur_sc = conn.execute(
                            "INSERT INTO shift_codes (shift_type_id, code, label, notes) VALUES (?, ?, ?, ?)",
                            (mapped_stid, code_val, str(sc.get("label") or ""), str(sc.get("notes") or "")),
                        )
                        new_scid = int(cur_sc.lastrowid)
                    if sc.get("id") not in (None, ""):
                        sc_id_map[int(sc["id"])] = new_scid
                    sc_applied += 1
                counts["shift_codes"] = sc_applied

                rot_applied = 0
                for en in tables_payload.get("shift_rotation_entries") or []:
                    old_stid = en.get("shift_type_id")
                    old_scid = en.get("shift_code_id")
                    mst = st_id_map.get(int(old_stid)) if old_stid not in (None, "") else None
                    msc = sc_id_map.get(int(old_scid)) if old_scid not in (None, "") else None
                    if not mst or not msc:
                        continue
                    conn.execute(
                        """
                        INSERT OR REPLACE INTO shift_rotation_entries (shift_type_id, day_index, shift_code_id, slot_key)
                        VALUES (?, ?, ?, ?)
                        """,
                        (mst, int(en.get("day_index") or 0), msc, str(en.get("slot_key") or "OFF")),
                    )
                    rot_applied += 1
                counts["shift_rotation_entries"] = rot_applied

                if section_key == "personnel_org":
                    unit_id_map: dict[int, int] = {}
                    units_rows = sorted(
                        tables_payload.get("org_units") or [],
                        key=lambda x: (0 if x.get("parent_id") in (None, "") else 1, int(x.get("id") or 0)),
                    )
                    units_applied = 0
                    for u in units_rows:
                        code = str(u.get("code") or "").strip()
                        name = str(u.get("name") or "").strip()
                        if not code or not name:
                            continue
                        old_id = u.get("id")
                        old_pid = u.get("parent_id")
                        pid = unit_id_map.get(int(old_pid)) if old_pid not in (None, "", 0) else None
                        existing_u = conn.execute("SELECT id FROM org_units WHERE code = ?", (code,)).fetchone()
                        if existing_u:
                            uid = int(existing_u["id"])
                            conn.execute(
                                "UPDATE org_units SET parent_id = ?, name = ?, division = ?, description = ?, sort_order = ? WHERE id = ?",
                                (pid, name, str(u.get("division") or "فنی و مهندسی"), str(u.get("description") or ""), int(u.get("sort_order") or 0), uid),
                            )
                        else:
                            cur = conn.execute(
                                "INSERT INTO org_units (parent_id, name, code, division, description, sort_order) VALUES (?, ?, ?, ?, ?, ?)",
                                (pid, name, code, str(u.get("division") or "فنی و مهندسی"), str(u.get("description") or ""), int(u.get("sort_order") or 0)),
                            )
                            uid = int(cur.lastrowid)
                        if old_id not in (None, ""):
                            unit_id_map[int(old_id)] = uid
                        units_applied += 1
                    counts["org_units"] = units_applied

                    staff_applied = 0
                    for p in tables_payload.get("personnel") or []:
                        pcode = str(p.get("personnel_code") or "").strip()
                        fn = str(p.get("first_name") or "").strip()
                        ln = str(p.get("last_name") or "").strip()
                        if not pcode or not fn or not ln:
                            continue
                        ouid = unit_id_map.get(int(p["org_unit_id"])) if p.get("org_unit_id") not in (None, "") else None
                        scid = sc_id_map.get(int(p["shift_code_id"])) if p.get("shift_code_id") not in (None, "") else None
                        existing_p = conn.execute("SELECT id FROM personnel WHERE personnel_code = ?", (pcode,)).fetchone()
                        if existing_p:
                            conn.execute(
                                """
                                UPDATE personnel
                                SET first_name = ?, last_name = ?, responsibilities = ?, discipline_scope = ?,
                                    phone = ?, org_unit_id = COALESCE(?, org_unit_id),
                                    shift_code_id = COALESCE(?, shift_code_id), updated_at = datetime('now')
                                WHERE id = ?
                                """,
                                (
                                    fn,
                                    ln,
                                    str(p.get("responsibilities") or ""),
                                    str(p.get("discipline_scope") or "همه"),
                                    str(p.get("phone") or ""),
                                    ouid,
                                    scid,
                                    int(existing_p["id"]),
                                ),
                            )
                        else:
                            conn.execute(
                                """
                                INSERT INTO personnel
                                (first_name, last_name, personnel_code, org_unit_id, shift_code_id,
                                 responsibilities, discipline_scope, phone, is_active, approval_status)
                                VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, 'approved')
                                """,
                                (
                                    fn,
                                    ln,
                                    pcode,
                                    ouid,
                                    scid,
                                    str(p.get("responsibilities") or ""),
                                    str(p.get("discipline_scope") or "همه"),
                                    str(p.get("phone") or ""),
                                ),
                            )
                        staff_applied += 1
                    counts["personnel"] = staff_applied

        return {"updated": True, "section": section_key, "counts": counts}
