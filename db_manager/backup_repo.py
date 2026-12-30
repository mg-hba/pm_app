"""
Relational Multi-Format Export & Dry-Run Validated Import Repository.
Supports Full Database & Per-Section Export / Import across 5 formats:
  - SQLite (.db)
  - SQL Script (.sql)
  - Multi-Sheet Excel Workbook (.xlsx)
  - UTF-8 CSV (.csv)
  - JSON (.json)
Key capabilities:
  - Works seamlessly on BOTH PostgreSQL and SQLite
  - Enriches every entity sheet with traceable relational columns (asset_code, parent_code,
    workshop_or_unit, operator_names, consumed_parts_codes, personnel_code, role_title, etc.)
  - Includes a comprehensive `bom_relational` overview sheet linking assets, workshops,
    operators, breakdowns (EM), tickets (WO), and spare parts
  - Dry-run validation (`validate_import_bytes`) + Upsert valid rows (`apply_validated_import`)
    reporting row-by-row conflicts and FK/validation errors
  - Enforces Stealth Developer isolation (never leaks is_developer=1 in non-developer exports)
"""

from __future__ import annotations

import csv
import io
import json
import shutil
import sqlite3
import tempfile
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

import config
from config import APP_VERSION
from .connection import get_backend_info, get_connection, get_db_path, init_database, reset_init_state
from .forensic_logger import log_event
from .sql_compat import get_backend_type, get_table_columns, sync_pg_sequence, table_exists
from .xlsx_codec import export_xlsx_bytes, import_xlsx_bytes

MAX_DB_UPLOAD_BYTES = 30 * 1024 * 1024
SQLITE_HEADER_MAGIC = b"SQLite format 3\x00"

_SENSITIVE_COLUMNS = {"password_hash", "reset_code_hash", "key_hash", "secret_hmac"}

SECTION_TABLES: dict[str, list[str]] = {
    "assets_tree": ["asset_level_definitions", "equipment_types", "assets_tree"],
    "bom_extractor": ["asset_level_definitions", "assets_tree", "spare_parts", "asset_responsibilities"],
    "spare_parts": ["part_categories", "spare_parts"],
    "storekeeper": [
        "part_categories",
        "spare_parts",
        "warehouse_documents",
        "warehouse_document_items",
        "warehouse_audits",
        "warehouse_audit_items",
        "part_requisitions",
        "purchase_requests",
    ],
    "work_orders": ["action_templates", "pm_schedules", "work_orders", "part_requisitions"],
    "em_logs": ["em_logs"],
    "work_reports": ["work_reports", "notifications"],
    "shifts": ["shifts", "shift_types", "shift_codes", "shift_rotation_entries", "personnel_leave_swaps", "personnel_overtime"],
    "personal_events": ["personnel_leave_swaps", "personnel_overtime", "work_reports"],
    "admin_affairs": ["personnel_dossiers", "personnel_leave_swaps", "personnel_overtime"],
    "personnel_org": [
        "org_roles",
        "org_units",
        "permission_groups",
        "shifts",
        "shift_types",
        "shift_codes",
        "shift_rotation_entries",
        "personnel",
        "asset_responsibilities",
    ],
    "attachments": ["attachments"],
    "integrations": ["custom_field_definitions", "system_settings"],
}

SECTION_LABELS: dict[str, str] = {
    "assets_tree": "درخت دارایی‌ها، سطوح و تجهیزات",
    "bom_extractor": "گزارش جامع BOM و زنجیره روابط دارایی",
    "spare_parts": "انبار قطعات یدکی",
    "storekeeper": "انباردار، اسناد انبار، انبارگردانی و درخواست‌های قطعه/خرید",
    "work_orders": "دستور کارها، PM و اقدامات پیش‌فرض",
    "em_logs": "خرابی‌ها و توقفات اضطراری (EM)",
    "work_reports": "گزارش کار و اعلان‌ها",
    "shifts": "شیفت‌ها، چرخه نوبت‌کاری، مرخصی و اضافه‌کار",
    "personal_events": "رویدادهای پرسنل (مرخصی، اضافه‌کار و گزارش کار)",
    "admin_affairs": "امور اداری و پرونده پرسنلی",
    "personnel_org": "سازمان، سمت‌ها، پرسنل، گروه‌های دسترسی و مسئولیت‌ها",
    "attachments": "فهرست پیوست‌ها و فایل‌های فنی",
    "integrations": "فیلدهای سفارشی، تنظیمات سیستمی و پیکربندی توسعه",
}

FULL_EXPORT_TABLES: list[str] = [
    "asset_level_definitions",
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
    "permission_groups",
    "shifts",
    "shift_types",
    "shift_codes",
    "shift_rotation_entries",
    "personnel",
    "personnel_dossiers",
    "asset_responsibilities",
    "personnel_leave_swaps",
    "personnel_overtime",
    "work_reports",
    "warehouse_documents",
    "warehouse_document_items",
    "warehouse_audits",
    "warehouse_audit_items",
    "part_requisitions",
    "purchase_requests",
    "notifications",
    "attachments",
    "custom_field_definitions",
    "system_settings",
]

REQUIRED_CORE_TABLES = {"assets_tree", "personnel", "work_orders", "spare_parts"}
SUPPORTED_FORMATS = ("db", "sql", "xlsx", "csv", "json")


def _get_developer_ids(conn: Any) -> set[int]:
    try:
        rows = conn.execute("SELECT id FROM personnel WHERE COALESCE(is_developer, 0) = 1").fetchall()
        return {int(r["id"]) for r in rows}
    except Exception:
        return set()


def _safe_select_table(
    conn: Any,
    table: str,
    include_developer: bool = False,
) -> tuple[list[str], list[dict[str, Any]]]:
    if not table_exists(conn, table):
        return [], []
    all_cols = get_table_columns(conn, table)
    cols = [c for c in all_cols if c not in _SENSITIVE_COLUMNS]
    dev_ids = set() if include_developer else _get_developer_ids(conn)

    if table == "personnel" and not include_developer:
        rows = conn.execute(f'SELECT * FROM "{table}" WHERE COALESCE(is_developer, 0) = 0 ORDER BY id ASC').fetchall()
    else:
        rows = conn.execute(f'SELECT * FROM "{table}" ORDER BY id ASC').fetchall() if "id" in all_cols else conn.execute(f'SELECT * FROM "{table}"').fetchall()

    out: list[dict[str, Any]] = []
    for row in rows:
        d = dict(row)
        for sc in _SENSITIVE_COLUMNS:
            d.pop(sc, None)
        if dev_ids and not include_developer:
            if table == "asset_responsibilities" and d.get("personnel_id") in dev_ids:
                continue
            if table == "work_reports" and d.get("personnel_id") in dev_ids:
                continue
            if table == "notifications" and d.get("recipient_personnel_id") in dev_ids:
                continue
            if table == "personnel_overtime" and d.get("personnel_id") in dev_ids:
                continue
            if table == "personnel_leave_swaps" and (
                d.get("personnel_id") in dev_ids or d.get("replacement_personnel_id") in dev_ids
            ):
                continue
        out.append(d)
    return cols, out


def _enrich_relational_tables(
    conn: Any,
    tables_data: dict[str, list[dict[str, Any]]],
    table_cols: dict[str, list[str]],
    include_developer: bool = False,
) -> None:
    """
    Append traceable code/name lookup columns to exported rows AND build `bom_relational`
    so every relation (motor -> workshop -> unit -> operator -> breakdown -> WO -> consumed parts)
    is human-readable and re-importable across Excel/CSV/JSON sheets.
    """
    dev_ids = set() if include_developer else _get_developer_ids(conn)
    assets_rows = [dict(r) for r in conn.execute("SELECT * FROM assets_tree ORDER BY level ASC, id ASC").fetchall()]
    assets_by_id = {int(a["id"]): a for a in assets_rows}

    roles_by_id = {int(r["id"]): dict(r) for r in conn.execute("SELECT id, title FROM org_roles").fetchall()}
    units_by_id = {int(u["id"]): dict(u) for u in conn.execute("SELECT id, code, name FROM org_units").fetchall()}
    scodes_by_id = {int(s["id"]): dict(s) for s in conn.execute("SELECT id, code, label FROM shift_codes").fetchall()}
    people_rows = [
        dict(r)
        for r in conn.execute(
            "SELECT id, first_name, last_name, personnel_code, is_developer FROM personnel ORDER BY id ASC"
        ).fetchall()
    ]
    people_by_id = {
        int(p["id"]): p
        for p in people_rows
        if include_developer or int(p.get("is_developer") or 0) == 0
    }
    resp_rows = [dict(r) for r in conn.execute("SELECT * FROM asset_responsibilities").fetchall()]
    wo_rows = [dict(r) for r in conn.execute("SELECT id, asset_node_id, wo_number, status, consumed_parts FROM work_orders").fetchall()]
    em_rows = [dict(r) for r in conn.execute("SELECT id, asset_node_id, title, started_at, ended_at, downtime_minutes FROM em_logs").fetchall()]
    part_rows = [dict(r) for r in conn.execute("SELECT id, asset_node_id, part_code, name, quantity, unit FROM spare_parts").fetchall()]

    def _asset_trail(aid: int | None) -> tuple[str, str]:
        if not aid or aid not in assets_by_id:
            return "", ""
        names: list[str] = []
        workshop_name = ""
        curr = assets_by_id.get(aid)
        guard = 0
        while curr and guard < 30:
            names.append(str(curr["name"]))
            if not workshop_name and ("کارگاه" in str(curr.get("level_label") or "") or int(curr.get("level") or 0) in (2, 3)):
                workshop_name = str(curr["name"])
            pid = curr.get("parent_id")
            curr = assets_by_id.get(int(pid)) if pid else None
            guard += 1
        names.reverse()
        return " / ".join(names), workshop_name

    # Build operator map per asset (direct + inherited)
    direct_resp_by_asset: dict[int, list[str]] = {}
    for rr in resp_rows:
        if rr.get("personnel_id") in dev_ids:
            continue
        p = people_by_id.get(int(rr["personnel_id"]))
        if not p:
            continue
        label = f"{p['personnel_code']}:{p['first_name']} {p['last_name']} ({rr.get('responsibility_title') or ''})"
        direct_resp_by_asset.setdefault(int(rr["asset_node_id"]), []).append(label)

    # Enrich assets_tree rows
    if "assets_tree" in tables_data:
        for r in tables_data["assets_tree"]:
            pid = r.get("parent_id")
            p_asset = assets_by_id.get(int(pid)) if pid else None
            r["parent_code"] = p_asset["code"] if p_asset else ""
            path, workshop = _asset_trail(int(r["id"])) if r.get("id") else ("", "")
            r["full_path"] = path
            r["workshop_or_unit"] = workshop
            r["assigned_operators"] = " | ".join(direct_resp_by_asset.get(int(r["id"]), [])) if r.get("id") else ""
        for extra in ("parent_code", "workshop_or_unit", "full_path", "assigned_operators"):
            if extra not in table_cols["assets_tree"]:
                table_cols["assets_tree"].append(extra)

    if "spare_parts" in tables_data:
        for r in tables_data["spare_parts"]:
            aid = r.get("asset_node_id")
            a = assets_by_id.get(int(aid)) if aid else None
            r["asset_code"] = a["code"] if a else ""
            r["asset_name"] = a["name"] if a else ""
        for extra in ("asset_code", "asset_name"):
            if extra not in table_cols["spare_parts"]:
                table_cols["spare_parts"].append(extra)

    if "work_orders" in tables_data:
        for r in tables_data["work_orders"]:
            aid = r.get("asset_node_id")
            a = assets_by_id.get(int(aid)) if aid else None
            r["asset_code"] = a["code"] if a else ""
            r["asset_name"] = a["name"] if a else ""
            try:
                cp = json.loads(r.get("consumed_parts") or "[]")
            except (ValueError, TypeError):
                cp = []
            r["consumed_parts_codes"] = ", ".join(f"{c.get('part_code', '')}x{c.get('qty', 1)}" for c in cp if isinstance(c, dict))
        for extra in ("asset_code", "asset_name", "consumed_parts_codes"):
            if extra not in table_cols["work_orders"]:
                table_cols["work_orders"].append(extra)

    if "em_logs" in tables_data:
        for r in tables_data["em_logs"]:
            aid = r.get("asset_node_id")
            a = assets_by_id.get(int(aid)) if aid else None
            r["asset_code"] = a["code"] if a else ""
            r["asset_name"] = a["name"] if a else ""
            try:
                tids = json.loads(r.get("tagged_personnel_ids") or "[]")
            except (ValueError, TypeError):
                tids = []
            r["tagged_personnel_codes"] = ", ".join(
                people_by_id[int(t)]["personnel_code"] for t in tids if str(t).isdigit() and int(t) in people_by_id
            )
        for extra in ("asset_code", "asset_name", "tagged_personnel_codes"):
            if extra not in table_cols["em_logs"]:
                table_cols["em_logs"].append(extra)

    if "personnel" in tables_data:
        for r in tables_data["personnel"]:
            r["role_title"] = roles_by_id.get(int(r["role_id"]), {}).get("title", "") if r.get("role_id") else ""
            r["org_unit_code"] = units_by_id.get(int(r["org_unit_id"]), {}).get("code", "") if r.get("org_unit_id") else ""
            r["shift_code"] = scodes_by_id.get(int(r["shift_code_id"]), {}).get("code", "") if r.get("shift_code_id") else ""
            sup = people_by_id.get(int(r["supervisor_id"])) if r.get("supervisor_id") else None
            r["supervisor_code"] = sup["personnel_code"] if sup else ""
        for extra in ("role_title", "org_unit_code", "shift_code", "supervisor_code"):
            if extra not in table_cols["personnel"]:
                table_cols["personnel"].append(extra)

    if "asset_responsibilities" in tables_data:
        for r in tables_data["asset_responsibilities"]:
            a = assets_by_id.get(int(r["asset_node_id"])) if r.get("asset_node_id") else None
            p = people_by_id.get(int(r["personnel_id"])) if r.get("personnel_id") else None
            r["asset_code"] = a["code"] if a else ""
            r["personnel_code"] = p["personnel_code"] if p else ""
            r["personnel_name"] = f"{p['first_name']} {p['last_name']}" if p else ""
        for extra in ("asset_code", "personnel_code", "personnel_name"):
            if extra not in table_cols["asset_responsibilities"]:
                table_cols["asset_responsibilities"].append(extra)

    if "personnel_leave_swaps" in tables_data:
        for r in tables_data["personnel_leave_swaps"]:
            p = people_by_id.get(int(r["personnel_id"])) if r.get("personnel_id") else None
            rep = people_by_id.get(int(r["replacement_personnel_id"])) if r.get("replacement_personnel_id") else None
            r["personnel_code"] = p["personnel_code"] if p else ""
            r["replacement_personnel_code"] = rep["personnel_code"] if rep else ""
        for extra in ("personnel_code", "replacement_personnel_code"):
            if extra not in table_cols["personnel_leave_swaps"]:
                table_cols["personnel_leave_swaps"].append(extra)

    # Add comprehensive `bom_relational` sheet linking asset -> workshop/unit -> operators -> EM -> WO -> parts
    if "assets_tree" in tables_data or "bom_extractor" in tables_data:
        wo_by_asset: dict[int, list[dict[str, Any]]] = {}
        for w in wo_rows:
            wo_by_asset.setdefault(int(w["asset_node_id"]), []).append(w)
        em_by_asset: dict[int, list[dict[str, Any]]] = {}
        for e in em_rows:
            em_by_asset.setdefault(int(e["asset_node_id"]), []).append(e)
        parts_by_asset: dict[int, list[dict[str, Any]]] = {}
        for pt in part_rows:
            if pt.get("asset_node_id"):
                parts_by_asset.setdefault(int(pt["asset_node_id"]), []).append(pt)

        rel_rows: list[dict[str, Any]] = []
        for a in assets_rows:
            aid = int(a["id"])
            path, workshop = _asset_trail(aid)
            p_node = assets_by_id.get(int(a["parent_id"])) if a.get("parent_id") else None
            wos = wo_by_asset.get(aid, [])
            ems = em_by_asset.get(aid, [])
            pts = parts_by_asset.get(aid, [])
            consumed_summary: list[str] = []
            for w in wos:
                try:
                    for cp in json.loads(w.get("consumed_parts") or "[]"):
                        if isinstance(cp, dict):
                            consumed_summary.append(f"{cp.get('part_code', '')}x{cp.get('qty', 1)}")
                except (ValueError, TypeError):
                    pass
            rel_rows.append({
                "asset_id": aid,
                "asset_code": a["code"],
                "parent_code": p_node["code"] if p_node else "",
                "level": a["level"],
                "level_label": a["level_label"],
                "asset_name": a["name"],
                "equipment_type": a.get("equipment_type", ""),
                "category": a.get("category", ""),
                "workshop_or_unit": workshop,
                "full_tree_path": path,
                "responsible_operators": " | ".join(direct_resp_by_asset.get(aid, [])),
                "spare_parts_linked": ", ".join(f"{pt['part_code']}({pt['quantity']}{pt['unit']})" for pt in pts),
                "work_orders_numbers": ", ".join(w["wo_number"] for w in wos),
                "em_breakdowns_count": len(ems),
                "em_total_downtime_min": sum(int(e.get("downtime_minutes") or 0) for e in ems),
                "consumed_parts_in_tickets": ", ".join(consumed_summary),
                "status": a.get("status", "operational"),
            })
        tables_data["bom_relational"] = rel_rows
        table_cols["bom_relational"] = [
            "asset_id",
            "asset_code",
            "parent_code",
            "level",
            "level_label",
            "asset_name",
            "equipment_type",
            "category",
            "workshop_or_unit",
            "full_tree_path",
            "responsible_operators",
            "spare_parts_linked",
            "work_orders_numbers",
            "em_breakdowns_count",
            "em_total_downtime_min",
            "consumed_parts_in_tickets",
            "status",
        ]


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


def _build_sql_script(conn: Any, table_names: list[str], label: str, include_developer: bool = False) -> str:
    lines = [
        f"-- PM System SQL Export ({label})",
        f"-- Version: {APP_VERSION}",
        f"-- Exported At: {datetime.now(timezone.utc).strftime('%Y-%m-%d %H:%M:%S')} UTC",
        "BEGIN TRANSACTION;",
        "",
    ]
    for tbl in table_names:
        cols, rows = _safe_select_table(conn, tbl, include_developer=include_developer)
        lines.append(f"-- Table: {tbl} ({len(rows)} rows)")
        if cols and rows:
            col_list = ", ".join(f'"{c}"' for c in cols)
            for row in rows:
                vals = ", ".join(_sql_literal(row.get(c)) for c in cols)
                lines.append(f'INSERT OR REPLACE INTO "{tbl}" ({col_list}) VALUES ({vals});')
        lines.append("")

    lines.append("COMMIT;")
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


def _export_subset_sqlite_bytes(conn: Any, table_names: list[str], include_developer: bool = False) -> bytes:
    """Create a standalone SQLite .db snapshot from the active connection (PostgreSQL or SQLite)."""
    with tempfile.NamedTemporaryFile(suffix=".db", delete=False) as tmp:
        tmp_path = Path(tmp.name)
    try:
        dst = sqlite3.connect(str(tmp_path))
        try:
            dst.executescript(config.SCHEMA_PATH.read_text(encoding="utf-8"))
            dst.execute("PRAGMA foreign_keys = OFF")
            for tbl in table_names:
                cols, rows = _safe_select_table(conn, tbl, include_developer=include_developer)
                if not cols or not rows:
                    continue
                dst_cols = [str(c[1]) for c in dst.execute(f"PRAGMA table_info({tbl})").fetchall()]
                usable = [c for c in cols if c in dst_cols]
                if not usable:
                    continue
                col_sql = ", ".join(f'"{c}"' for c in usable)
                ph = ", ".join("?" for _ in usable)
                for r in rows:
                    dst.execute(f'INSERT OR REPLACE INTO "{tbl}" ({col_sql}) VALUES ({ph})', [r.get(c) for c in usable])
            dst.execute("PRAGMA foreign_keys = ON")
            dst.commit()
        finally:
            dst.close()
        return tmp_path.read_bytes()
    finally:
        tmp_path.unlink(missing_ok=True)


def _detect_format(raw_bytes: bytes, fmt: str | None, filename: str = "") -> str:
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
        elif raw_bytes.lstrip().startswith((b"{", b"[")):
            f = "json"
        elif b"INSERT" in raw_bytes[:4096].upper() or b"CREATE TABLE" in raw_bytes[:4096].upper():
            f = "sql"
        else:
            f = "csv"
    return f


def _safe_int(val: Any) -> int | None:
    if val in (None, "", "None", "null"):
        return None
    try:
        return int(float(val))
    except (TypeError, ValueError):
        return None


def _safe_float(val: Any, default: float = 0.0) -> float:
    if val in (None, "", "None", "null"):
        return default
    try:
        return float(val)
    except (TypeError, ValueError):
        return default


class BackupRepository:
    """Provides multi-format relational export, dry-run validation, upsert import, inspection, and wipe."""

    @staticmethod
    def get_database_overview(include_developer: bool = True) -> dict[str, Any]:
        init_database()
        binfo = get_backend_info()
        db_path = get_db_path()
        size_bytes = db_path.stat().st_size if (binfo["backend"] == "sqlite" and db_path.exists()) else 0

        with get_connection() as conn:
            table_counts: dict[str, int] = {}
            for tbl in FULL_EXPORT_TABLES:
                if table_exists(conn, tbl):
                    if tbl == "personnel" and not include_developer:
                        cnt = conn.execute("SELECT COUNT(*) FROM personnel WHERE COALESCE(is_developer, 0) = 0").fetchone()[0]
                    else:
                        cnt = conn.execute(f'SELECT COUNT(*) FROM "{tbl}"').fetchone()[0]
                    table_counts[tbl] = int(cnt)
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
            "backend": binfo["backend"],
            "environment": binfo["environment"],
            "postgres_host": binfo.get("postgres_host", ""),
            "postgres_db": binfo.get("postgres_db", ""),
            "db_path": str(db_path),
            "db_dir": str(db_path.parent),
            "db_filename": db_path.name,
            "size_bytes": size_bytes,
            "size_kb": round(size_bytes / 1024.0, 1),
            "table_counts": table_counts,
            "sections": sections_summary,
            "formats": [
                {"key": "xlsx", "label": "فایل اکسل چندشیتی (.xlsx)", "ext": ".xlsx"},
                {"key": "csv", "label": "فایل متنی CSV (.csv)", "ext": ".csv"},
                {"key": "json", "label": "فایل ساختاریافته JSON (.json)", "ext": ".json"},
                {"key": "sql", "label": "اسکریپت SQL (.sql)", "ext": ".sql"},
                {"key": "db", "label": "SQLite (.db)", "ext": ".db"},
            ],
        }

    @staticmethod
    def export_full_sqlite_bytes(include_developer: bool = False) -> bytes:
        init_database()
        if get_backend_info()["backend"] == "sqlite" and include_developer:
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
        with get_connection() as conn:
            return _export_subset_sqlite_bytes(conn, FULL_EXPORT_TABLES, include_developer=include_developer)

    @classmethod
    def export_full(cls, fmt: str = "xlsx", include_developer: bool = False) -> tuple[str, str, bytes]:
        f = fmt.lower().strip()
        if f not in SUPPORTED_FORMATS:
            raise ValueError(f"فرمت «{fmt}» پشتیبانی نمی‌شود. فرمت‌های مجاز: xlsx, csv, json, sql, db")

        stamp = datetime.now().strftime("%Y%m%d_%H%M")
        if f == "db":
            return (
                "application/x-sqlite3",
                f"pm_full_v{APP_VERSION}_{stamp}.db",
                cls.export_full_sqlite_bytes(include_developer=include_developer),
            )

        with get_connection() as conn:
            if f == "sql":
                sql_text = _build_sql_script(conn, FULL_EXPORT_TABLES, "Full Database", include_developer=include_developer)
                return (
                    "application/sql; charset=utf-8",
                    f"pm_full_v{APP_VERSION}_{stamp}.sql",
                    sql_text.encode("utf-8"),
                )

            tables_data: dict[str, list[dict[str, Any]]] = {}
            table_cols: dict[str, list[str]] = {}
            for tbl in FULL_EXPORT_TABLES:
                cols, rows = _safe_select_table(conn, tbl, include_developer=include_developer)
                tables_data[tbl] = rows
                table_cols[tbl] = cols
            _enrich_relational_tables(conn, tables_data, table_cols, include_developer=include_developer)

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
            "format": "pm_full_backup_v3_relational",
            "app_version": APP_VERSION,
            "exported_at": datetime.now(timezone.utc).strftime("%Y-%m-%d %H:%M:%S"),
            "tables": tables_data,
        }
        return (
            "application/json; charset=utf-8",
            f"pm_full_v{APP_VERSION}_{stamp}.json",
            json.dumps(payload, ensure_ascii=False, indent=2).encode("utf-8"),
        )

    @classmethod
    def export_section(
        cls,
        section_key: str,
        fmt: str = "xlsx",
        include_developer: bool = False,
    ) -> tuple[str, str, bytes]:
        if section_key not in SECTION_TABLES:
            raise KeyError(f"بخش «{section_key}» شناخته‌شده نیست.")
        f = fmt.lower().strip()
        if f not in SUPPORTED_FORMATS:
            raise ValueError(f"فرمت «{fmt}» پشتیبانی نمی‌شود.")

        tbls = SECTION_TABLES[section_key]
        stamp = datetime.now().strftime("%Y%m%d_%H%M")

        with get_connection() as conn:
            if f == "db":
                return (
                    "application/x-sqlite3",
                    f"pm_{section_key}_v{APP_VERSION}_{stamp}.db",
                    _export_subset_sqlite_bytes(conn, tbls, include_developer=include_developer),
                )
            if f == "sql":
                sql_text = _build_sql_script(conn, tbls, f"Section: {section_key}", include_developer=include_developer)
                return (
                    "application/sql; charset=utf-8",
                    f"pm_{section_key}_v{APP_VERSION}_{stamp}.sql",
                    sql_text.encode("utf-8"),
                )

            tables_data: dict[str, list[dict[str, Any]]] = {}
            table_cols: dict[str, list[str]] = {}
            counts: dict[str, int] = {}
            for tbl in tbls:
                cols, rows = _safe_select_table(conn, tbl, include_developer=include_developer)
                tables_data[tbl] = rows
                table_cols[tbl] = cols
                counts[tbl] = len(rows)
            _enrich_relational_tables(conn, tables_data, table_cols, include_developer=include_developer)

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
            "format": "pm_section_backup_v3_relational",
            "app_version": APP_VERSION,
            "section": section_key,
            "exported_at": datetime.now(timezone.utc).strftime("%Y-%m-%d %H:%M:%S"),
            "counts": counts,
            "tables": tables_data,
        }
        return (
            "application/json; charset=utf-8",
            f"pm_{section_key}_v{APP_VERSION}_{stamp}.json",
            json.dumps(payload, ensure_ascii=False, indent=2).encode("utf-8"),
        )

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
                        _, rows = _safe_select_table(src, tbl, include_developer=False)
                        if rows:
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
                temp_mem.executescript(config.SCHEMA_PATH.read_text(encoding="utf-8"))
                temp_mem.executescript(sql_text)
                out = {}
                for tbl in allowed_tables:
                    _, rows = _safe_select_table(temp_mem, tbl, include_developer=False)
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
                if sname == "bom_relational":
                    continue
                if sname in allowed_tables:
                    out[sname] = rows
                elif len(parsed) == 1:
                    out[default_table] = rows
            return out

        if fmt == "csv":
            parsed = _parse_csv_bytes(raw_bytes, default_table=default_table)
            return {
                k: v
                for k, v in parsed.items()
                if k != "bom_relational" and (k in allowed_tables or len(parsed) == 1)
            }

        if fmt == "json":
            try:
                parsed = json.loads(raw_bytes.decode("utf-8-sig"))
            except (UnicodeDecodeError, ValueError) as exc:
                raise ValueError("فایل JSON معتبر نیست.") from exc
            if isinstance(parsed, dict) and isinstance(parsed.get("tables"), dict):
                return {k: v for k, v in parsed["tables"].items() if k != "bom_relational" and k in allowed_tables}
            if isinstance(parsed, list):
                return {default_table: parsed}
            raise ValueError("ساختار JSON ارسالی با فرمت پشتیبان سامانه همخوانی ندارد.")

        raise ValueError(f"فرمت «{fmt}» برای ایمپورت پشتیبانی نمی‌شود.")

    # ---------------- Dry-Run Validation & Upsert Engine ----------------
    @classmethod
    def validate_import_bytes(
        cls,
        section_key: str,
        raw_bytes: bytes,
        fmt: str | None = None,
        filename: str = "",
        include_developer: bool = False,
    ) -> dict[str, Any]:
        """Dry-run validation: reports inserts, updates, conflicts, and row-by-row errors without modifying DB."""
        if not raw_bytes:
            raise ValueError("فایل ارسالی خالی است.")
        if len(raw_bytes) > MAX_DB_UPLOAD_BYTES:
            raise ValueError("حجم فایل ارسالی بیش از حد مجاز (۳۰ مگابایت) است.")

        if section_key == "all":
            section_key = "full"
        f = _detect_format(raw_bytes, fmt, filename)
        allowed = FULL_EXPORT_TABLES if section_key == "full" else SECTION_TABLES.get(section_key, [])
        if not allowed:
            raise KeyError(f"بخش «{section_key}» برای ایمپورت شناخته‌شده نیست.")
        default_tbl = "assets_tree" if section_key == "full" else allowed[-1]
        tables_payload = cls._decode_payload_to_tables(raw_bytes, f, allowed, default_table=default_tbl)

        summary_by_table: dict[str, dict[str, int]] = {}
        row_errors: list[dict[str, Any]] = []
        total_insert = 0
        total_update = 0
        total_errors = 0

        with get_connection() as conn:
            existing_assets_codes = {
                str(r["code"]).strip(): int(r["id"])
                for r in conn.execute("SELECT id, code FROM assets_tree").fetchall()
            }
            existing_assets_ids = set(existing_assets_codes.values())
            existing_part_codes = {
                str(r["part_code"]).strip(): int(r["id"])
                for r in conn.execute("SELECT id, part_code FROM spare_parts").fetchall()
            }
            existing_wo_nums = {
                str(r["wo_number"]).strip(): int(r["id"])
                for r in conn.execute("SELECT id, wo_number FROM work_orders").fetchall()
            }
            existing_personnel_codes = {
                str(r["personnel_code"]).strip(): int(r["id"])
                for r in conn.execute("SELECT id, personnel_code FROM personnel").fetchall()
            }
            existing_role_titles = {
                str(r["title"]).strip(): int(r["id"])
                for r in conn.execute("SELECT id, title FROM org_roles").fetchall()
            }
            existing_unit_codes = {
                str(r["code"]).strip(): int(r["id"])
                for r in conn.execute("SELECT id, code FROM org_units").fetchall()
            }

            # Track incoming codes within same batch so child rows referencing new parent codes validate cleanly
            batch_asset_codes = set(existing_assets_codes.keys())
            batch_personnel_codes = set(existing_personnel_codes.keys())

            for tbl in allowed:
                rows = tables_payload.get(tbl)
                if rows is None:
                    continue
                ins = 0
                upd = 0
                errs = 0
                for idx, r in enumerate(rows, start=2):
                    if tbl == "asset_level_definitions":
                        lvl = _safe_int(r.get("level_number") or r.get("level"))
                        nfa = str(r.get("name_fa") or "").strip()
                        if not lvl or lvl < 1 or not nfa:
                            errs += 1
                            row_errors.append({"table": tbl, "row": idx, "field": "level_number/name_fa", "identifier": str(r), "error": "شماره سطح (>=1) و نام فارسی سطح الزامی است."})
                            continue
                        ex = conn.execute("SELECT id FROM asset_level_definitions WHERE level_number = ?", (lvl,)).fetchone()
                        upd += 1 if ex else 0
                        ins += 0 if ex else 1

                    elif tbl == "assets_tree":
                        code = str(r.get("code") or "").strip()
                        name = str(r.get("name") or "").strip()
                        if not code or not name:
                            errs += 1
                            row_errors.append({"table": tbl, "row": idx, "field": "code/name", "identifier": code or name, "error": "کد فنی و نام دارایی هر دو الزامی هستند."})
                            continue
                        pcode = str(r.get("parent_code") or "").strip()
                        pid = _safe_int(r.get("parent_id"))
                        if pcode and pcode not in batch_asset_codes and not pid:
                            errs += 1
                            row_errors.append({"table": tbl, "row": idx, "field": "parent_code", "identifier": code, "error": f"کد والد «{pcode}» در فایل یا دیتابیس یافت نشد."})
                            continue
                        if code in existing_assets_codes:
                            upd += 1
                        else:
                            ins += 1
                            batch_asset_codes.add(code)

                    elif tbl == "spare_parts":
                        pcode = str(r.get("part_code") or "").strip()
                        name = str(r.get("name") or "").strip()
                        if not pcode or not name:
                            errs += 1
                            row_errors.append({"table": tbl, "row": idx, "field": "part_code/name", "identifier": pcode or name, "error": "کد انبار و نام قطعه الزامی هستند."})
                            continue
                        acode = str(r.get("asset_code") or "").strip()
                        if acode and acode not in batch_asset_codes:
                            errs += 1
                            row_errors.append({"table": tbl, "row": idx, "field": "asset_code", "identifier": pcode, "error": f"کد تجهیز «{acode}» یافت نشد."})
                            continue
                        if pcode in existing_part_codes:
                            upd += 1
                        else:
                            ins += 1

                    elif tbl == "work_orders":
                        wo_num = str(r.get("wo_number") or "").strip()
                        title = str(r.get("title") or "").strip()
                        acode = str(r.get("asset_code") or "").strip()
                        aid = _safe_int(r.get("asset_node_id"))
                        if not wo_num or not title:
                            errs += 1
                            row_errors.append({"table": tbl, "row": idx, "field": "wo_number/title", "identifier": wo_num, "error": "شماره دستور کار و عنوان الزامی هستند."})
                            continue
                        if (not acode or acode not in batch_asset_codes) and (not aid or aid not in existing_assets_ids):
                            errs += 1
                            row_errors.append({"table": tbl, "row": idx, "field": "asset_code/asset_node_id", "identifier": wo_num, "error": "دارایی مرتبط یافت نشد (asset_code یا asset_node_id معتبر نیست)."})
                            continue
                        if wo_num in existing_wo_nums:
                            upd += 1
                        else:
                            ins += 1

                    elif tbl == "em_logs":
                        title = str(r.get("title") or "").strip()
                        started = str(r.get("started_at") or "").strip()
                        acode = str(r.get("asset_code") or "").strip()
                        aid = _safe_int(r.get("asset_node_id"))
                        if not title or not started:
                            errs += 1
                            row_errors.append({"table": tbl, "row": idx, "field": "title/started_at", "identifier": title, "error": "عنوان خرابی و زمان شروع (started_at) الزامی هستند."})
                            continue
                        resolved_aid = existing_assets_codes.get(acode) if acode else (aid if aid in existing_assets_ids else None)
                        if not resolved_aid and acode not in batch_asset_codes:
                            errs += 1
                            row_errors.append({"table": tbl, "row": idx, "field": "asset_code/asset_node_id", "identifier": title, "error": "دارایی مرتبط یافت نشد."})
                            continue
                        dup = None
                        if resolved_aid:
                            dup = conn.execute(
                                "SELECT id FROM em_logs WHERE asset_node_id = ? AND started_at = ? AND title = ?",
                                (resolved_aid, started, title),
                            ).fetchone()
                        upd += 1 if dup else 0
                        ins += 0 if dup else 1

                    elif tbl == "personnel":
                        pcode = str(r.get("personnel_code") or "").strip()
                        fn = str(r.get("first_name") or "").strip()
                        ln = str(r.get("last_name") or "").strip()
                        if not pcode or not fn or not ln:
                            errs += 1
                            row_errors.append({"table": tbl, "row": idx, "field": "personnel_code/name", "identifier": pcode, "error": "شماره پرسنلی، نام و نام خانوادگی الزامی هستند."})
                            continue
                        if not include_developer and _safe_int(r.get("is_developer")) == 1:
                            errs += 1
                            row_errors.append({"table": tbl, "row": idx, "field": "is_developer", "identifier": pcode, "error": "امکان درون‌ریزی حساب توسعه‌دهنده از این مسیر وجود ندارد."})
                            continue
                        if pcode in existing_personnel_codes:
                            upd += 1
                        else:
                            ins += 1
                            batch_personnel_codes.add(pcode)

                    elif tbl == "asset_responsibilities":
                        acode = str(r.get("asset_code") or "").strip()
                        aid = _safe_int(r.get("asset_node_id"))
                        pcode = str(r.get("personnel_code") or "").strip()
                        pid = _safe_int(r.get("personnel_id"))
                        if not ((acode and acode in batch_asset_codes) or (aid and aid in existing_assets_ids)):
                            errs += 1
                            row_errors.append({"table": tbl, "row": idx, "field": "asset_code", "identifier": acode or str(aid), "error": "دارایی مرتبط یافت نشد."})
                            continue
                        if not ((pcode and pcode in batch_personnel_codes) or (pid and pid in existing_personnel_codes.values())):
                            errs += 1
                            row_errors.append({"table": tbl, "row": idx, "field": "personnel_code", "identifier": pcode or str(pid), "error": "پرسنل مرتبط یافت نشد."})
                            continue
                        ins += 1

                    elif tbl == "org_roles":
                        title = str(r.get("title") or "").strip()
                        if not title:
                            errs += 1
                            row_errors.append({"table": tbl, "row": idx, "field": "title", "identifier": "", "error": "عنوان سمت خالی است."})
                            continue
                        upd += 1 if title in existing_role_titles else 0
                        ins += 0 if title in existing_role_titles else 1

                    elif tbl == "org_units":
                        code = str(r.get("code") or "").strip()
                        name = str(r.get("name") or "").strip()
                        if not code or not name:
                            errs += 1
                            row_errors.append({"table": tbl, "row": idx, "field": "code/name", "identifier": code, "error": "کد و نام واحد سازمانی الزامی هستند."})
                            continue
                        upd += 1 if code in existing_unit_codes else 0
                        ins += 0 if code in existing_unit_codes else 1

                    else:
                        ins += 1

                summary_by_table[tbl] = {"to_insert": ins, "to_update": upd, "errors": errs, "total": len(rows)}
                total_insert += ins
                total_update += upd
                total_errors += errs

        normalized_errors = [
            {**e, "message": e.get("message") or e.get("error") or ""}
            for e in row_errors[:200]
        ]
        return {
            "validated": True,
            "valid": total_errors == 0,
            "format": f,
            "section": section_key,
            "total_insert": total_insert,
            "total_update": total_update,
            "total_errors": total_errors,
            "summary_by_table": summary_by_table,
            "summary": {
                "tables": summary_by_table,
                "total_insert": total_insert,
                "total_update": total_update,
                "total_errors": total_errors,
            },
            "errors": normalized_errors,
            "can_apply": (total_insert + total_update) > 0,
        }

    @classmethod
    def import_full(
        cls,
        raw_bytes: bytes,
        fmt: str | None = None,
        filename: str = "",
        include_developer: bool = False,
    ) -> dict[str, Any]:
        return cls.apply_validated_import("full", raw_bytes, fmt=fmt, filename=filename, include_developer=include_developer)

    @classmethod
    def import_section_bytes(
        cls,
        section_key: str,
        raw_bytes: bytes,
        fmt: str | None = None,
        filename: str = "",
        include_developer: bool = False,
    ) -> dict[str, Any]:
        return cls.apply_validated_import(section_key, raw_bytes, fmt=fmt, filename=filename, include_developer=include_developer)

    @classmethod
    def apply_validated_import(
        cls,
        section_key: str,
        raw_bytes: bytes,
        fmt: str | None = None,
        filename: str = "",
        include_developer: bool = False,
    ) -> dict[str, Any]:
        """Validate first, then upsert all valid rows and report detailed row-by-row errors."""
        if not raw_bytes:
            raise ValueError("فایل ارسالی خالی است.")
        if len(raw_bytes) > MAX_DB_UPLOAD_BYTES:
            raise ValueError("حجم فایل ارسالی بیش از حد مجاز است.")

        if section_key == "all":
            section_key = "full"
        f = _detect_format(raw_bytes, fmt, filename)

        # If binary SQLite .db full restore when running on SQLite backend (and developer requested)
        if section_key == "full" and f == "db" and get_backend_info()["backend"] == "sqlite" and include_developer:
            return cls._import_full_sqlite_file(raw_bytes)

        validation = cls.validate_import_bytes(
            section_key,
            raw_bytes,
            fmt=f,
            filename=filename,
            include_developer=include_developer,
        )

        allowed = FULL_EXPORT_TABLES if section_key == "full" else SECTION_TABLES.get(section_key, [])
        default_tbl = "assets_tree" if section_key == "full" else allowed[-1]
        tables_payload = cls._decode_payload_to_tables(raw_bytes, f, allowed, default_table=default_tbl)

        sections_order = (
            ("assets_tree", "spare_parts", "personnel_org", "work_orders", "em_logs", "work_reports", "integrations")
            if section_key == "full"
            else (section_key,)
        )

        merged_counts: dict[str, int] = {}
        apply_errors = list(validation["errors"])
        for sec in sections_order:
            sec_tables = {t: tables_payload.get(t, []) for t in SECTION_TABLES.get(sec, []) if t in tables_payload}
            if sec_tables:
                res = cls._merge_section_tables(sec, sec_tables, include_developer=include_developer)
                merged_counts.update(res.get("counts", {}))
                apply_errors.extend(res.get("errors", []))

        with get_connection() as conn:
            for tbl in FULL_EXPORT_TABLES:
                if table_exists(conn, tbl):
                    sync_pg_sequence(conn, tbl)

        return {
            "restored": True,
            "updated": True,
            "section": section_key,
            "format": f,
            "counts": merged_counts,
            "inserted_estimate": validation["total_insert"],
            "updated_estimate": validation["total_update"],
            "errors_count": len(apply_errors),
            "errors": apply_errors[:200],
            "restored_at": datetime.now(timezone.utc).strftime("%Y-%m-%d %H:%M:%S"),
        }

    @classmethod
    def _import_full_sqlite_file(cls, raw_bytes: bytes) -> dict[str, Any]:
        if len(raw_bytes) < 100 or not raw_bytes.startswith(SQLITE_HEADER_MAGIC):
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
                tables = {str(r[0]) for r in check_conn.execute("SELECT name FROM sqlite_master WHERE type='table'").fetchall()}
                missing = REQUIRED_CORE_TABLES - tables
                if missing:
                    raise ValueError(f"فایل پایگاه‌داده فاقد جداول اصلی سامانه است: {', '.join(sorted(missing))}")
            finally:
                check_conn.close()

            db_path = get_db_path()
            backup_path = db_path.with_suffix(".bak.db")
            if db_path.exists():
                shutil.copy2(db_path, backup_path)
            for suffix in ("-wal", "-shm"):
                Path(str(db_path) + suffix).unlink(missing_ok=True)
            shutil.copy2(tmp_path, db_path)
            reset_init_state()
            init_database()
            return {
                "restored": True,
                "format": "db",
                "backup_file": backup_path.name,
                "restored_at": datetime.now(timezone.utc).strftime("%Y-%m-%d %H:%M:%S"),
            }
        finally:
            tmp_path.unlink(missing_ok=True)

    @classmethod
    def wipe_database(cls, scope: str = "all", preserve_developer: bool = True) -> dict[str, Any]:
        """Clear a specific section or wipe all operational data cleanly on both PostgreSQL & SQLite."""
        cleared_tables: list[str] = []
        with get_connection() as conn:
            is_sqlite = get_backend_type(conn) == "sqlite"
            if is_sqlite:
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
                        "personnel_leave_swaps",
                        "user_permission_overrides",
                        "shift_rotation_entries",
                        "shift_codes",
                        "shift_types",
                        "shifts",
                        "org_units",
                        "org_roles",
                    ]
                    for tbl in targets:
                        if table_exists(conn, tbl):
                            conn.execute(f'DELETE FROM "{tbl}"')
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
                        elif table_exists(conn, tbl):
                            conn.execute(f'DELETE FROM "{tbl}"')
                            cleared_tables.append(tbl)
                else:
                    raise KeyError(f"دامنه پاک‌سازی «{scope}» معتبر نیست.")
            finally:
                if is_sqlite:
                    conn.execute("PRAGMA foreign_keys = ON")

        log_event("WARNING", "database", f"Database wipe executed for scope={scope} preserve_developer={preserve_developer}")
        return {
            "wiped": True,
            "scope": scope,
            "cleared_tables": cleared_tables,
        }

    @staticmethod
    def _merge_section_tables(
        section_key: str,
        tables_payload: dict[str, list[dict[str, Any]]],
        include_developer: bool = False,
    ) -> dict[str, Any]:
        counts: dict[str, int] = {}
        errors: list[dict[str, Any]] = []

        with get_connection() as conn:
            def resolve_asset_id(row: dict[str, Any]) -> int | None:
                acode = str(row.get("asset_code") or "").strip()
                if acode:
                    ar = conn.execute("SELECT id FROM assets_tree WHERE code = ?", (acode,)).fetchone()
                    if ar:
                        return int(ar["id"])
                aid = _safe_int(row.get("asset_node_id"))
                if aid:
                    ar = conn.execute("SELECT id FROM assets_tree WHERE id = ?", (aid,)).fetchone()
                    if ar:
                        return int(ar["id"])
                return None

            def resolve_person_id(row: dict[str, Any], code_key: str = "personnel_code", id_key: str = "personnel_id") -> int | None:
                pcode = str(row.get(code_key) or "").strip()
                if pcode:
                    pr = conn.execute("SELECT id FROM personnel WHERE personnel_code = ?", (pcode,)).fetchone()
                    if pr:
                        return int(pr["id"])
                pid = _safe_int(row.get(id_key))
                if pid:
                    pr = conn.execute("SELECT id FROM personnel WHERE id = ?", (pid,)).fetchone()
                    if pr:
                        return int(pr["id"])
                return None

            if section_key in ("assets_tree", "bom_extractor"):
                lvl_rows = tables_payload.get("asset_level_definitions") or []
                lvl_cnt = 0
                for r in lvl_rows:
                    lnum = _safe_int(r.get("level_number") or r.get("level"))
                    nfa = str(r.get("name_fa") or "").strip()
                    if not lnum or not nfa:
                        continue
                    conn.execute(
                        """
                        INSERT INTO asset_level_definitions (level_number, name_fa, name_en, code_prefix, is_workshop, description)
                        VALUES (?, ?, ?, ?, ?, ?)
                        ON CONFLICT(level_number) DO UPDATE SET
                            name_fa = excluded.name_fa,
                            name_en = excluded.name_en,
                            code_prefix = excluded.code_prefix,
                            is_workshop = excluded.is_workshop,
                            description = excluded.description,
                            updated_at = datetime('now')
                        """,
                        (
                            lnum,
                            nfa,
                            str(r.get("name_en") or ""),
                            str(r.get("code_prefix") or f"L{lnum}"),
                            _safe_int(r.get("is_workshop")) or 0,
                            str(r.get("description") or ""),
                        ),
                    )
                    lvl_cnt += 1
                counts["asset_level_definitions"] = lvl_cnt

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
                    key=lambda x: (_safe_int(x.get("level")) or 1, _safe_int(x.get("id")) or 0),
                )
                id_map: dict[int, int] = {}
                code_map: dict[str, int] = {
                    str(r["code"]): int(r["id"]) for r in conn.execute("SELECT id, code FROM assets_tree").fetchall()
                }
                applied = 0
                for idx, r in enumerate(asset_rows, start=2):
                    code = str(r.get("code") or "").strip()
                    name = str(r.get("name") or "").strip()
                    if not code or not name:
                        continue
                    old_id = _safe_int(r.get("id"))
                    pcode = str(r.get("parent_code") or "").strip()
                    old_pid = _safe_int(r.get("parent_id"))
                    mapped_pid = code_map.get(pcode) if pcode else None
                    if mapped_pid is None and old_pid:
                        mapped_pid = id_map.get(old_pid)
                        if mapped_pid is None:
                            ex_p = conn.execute("SELECT id FROM assets_tree WHERE id = ?", (old_pid,)).fetchone()
                            mapped_pid = int(ex_p["id"]) if ex_p else None
                    if pcode and mapped_pid is None:
                        errors.append({"table": "assets_tree", "row": idx, "field": "parent_code", "identifier": code, "error": f"کد والد «{pcode}» یافت نشد."})
                        continue

                    linked = r.get("linked_forms")
                    linked_str = json.dumps(linked, ensure_ascii=False) if isinstance(linked, list) else str(linked or '["bom","work_orders","em_logs"]')
                    cf = r.get("custom_fields")
                    cf_str = json.dumps(cf, ensure_ascii=False) if isinstance(cf, dict) else str(cf or "{}")

                    existing = conn.execute("SELECT id FROM assets_tree WHERE code = ?", (code,)).fetchone()
                    if existing:
                        new_id = int(existing["id"])
                        conn.execute(
                            """
                            UPDATE assets_tree
                            SET parent_id = ?, level = ?, level_label = ?, name = ?, category = ?,
                                equipment_type = ?, status = ?, manufacturer = ?, model_no = ?,
                                serial_no = ?, quantity_in_parent = ?, unit = ?, specs = ?,
                                linked_forms = ?, custom_fields = ?, sort_order = ?, updated_at = datetime('now')
                            WHERE id = ?
                            """,
                            (
                                mapped_pid,
                                _safe_int(r.get("level")) or 1,
                                str(r.get("level_label") or "واحد عملیاتی"),
                                name,
                                str(r.get("category") or "عمومی"),
                                str(r.get("equipment_type") or "تجهیز عمومی"),
                                str(r.get("status") or "operational"),
                                str(r.get("manufacturer") or ""),
                                str(r.get("model_no") or ""),
                                str(r.get("serial_no") or ""),
                                _safe_float(r.get("quantity_in_parent"), 1.0),
                                str(r.get("unit") or "عدد"),
                                str(r.get("specs") or ""),
                                linked_str,
                                cf_str,
                                _safe_int(r.get("sort_order")) or 0,
                                new_id,
                            ),
                        )
                    else:
                        cur = conn.execute(
                            """
                            INSERT INTO assets_tree
                            (parent_id, level, level_label, name, code, category, equipment_type, status,
                             manufacturer, model_no, serial_no, quantity_in_parent, unit, specs, linked_forms, custom_fields, sort_order)
                            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                            """,
                            (
                                mapped_pid,
                                _safe_int(r.get("level")) or 1,
                                str(r.get("level_label") or "واحد عملیاتی"),
                                name,
                                code,
                                str(r.get("category") or "عمومی"),
                                str(r.get("equipment_type") or "تجهیز عمومی"),
                                str(r.get("status") or "operational"),
                                str(r.get("manufacturer") or ""),
                                str(r.get("model_no") or ""),
                                str(r.get("serial_no") or ""),
                                _safe_float(r.get("quantity_in_parent"), 1.0),
                                str(r.get("unit") or "عدد"),
                                str(r.get("specs") or ""),
                                linked_str,
                                cf_str,
                                _safe_int(r.get("sort_order")) or 0,
                            ),
                        )
                        new_id = int(cur.lastrowid)
                    if old_id is not None:
                        id_map[old_id] = new_id
                    code_map[code] = new_id
                    applied += 1
                counts["assets_tree"] = applied

            if section_key in ("spare_parts", "bom_extractor"):
                cat_rows = tables_payload.get("part_categories") or []
                for c in cat_rows:
                    cname = str(c.get("name") or "").strip()
                    if cname:
                        conn.execute(
                            "INSERT OR IGNORE INTO part_categories (name, description) VALUES (?, ?)",
                            (cname, str(c.get("description") or "")),
                        )
                if cat_rows:
                    counts["part_categories"] = len(cat_rows)

                part_rows = tables_payload.get("spare_parts") or []
                applied = 0
                for r in part_rows:
                    pcode = str(r.get("part_code") or "").strip()
                    name = str(r.get("name") or "").strip()
                    if not pcode or not name:
                        continue
                    aid = resolve_asset_id(r)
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
                            _safe_float(r.get("quantity"), 0.0),
                            _safe_float(r.get("min_stock"), 2.0),
                            str(r.get("location") or ""),
                            _safe_float(r.get("unit_cost"), 0.0),
                            str(r.get("notes") or ""),
                        ),
                    )
                    applied += 1
                if part_rows:
                    counts["spare_parts"] = applied

            if section_key == "work_orders":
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
                            (eq, title, _safe_int(t.get("default_minutes")) or 30, str(t.get("notes") or "")),
                        )
                        tpl_applied += 1
                counts["action_templates"] = tpl_applied

                wo_rows = tables_payload.get("work_orders") or []
                wo_applied = 0
                for w in wo_rows:
                    wo_num = str(w.get("wo_number") or "").strip()
                    title = str(w.get("title") or "").strip()
                    aid = resolve_asset_id(w)
                    if not wo_num or not title or not aid:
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
                            aid,
                            str(w.get("wo_type") or "PM"),
                            str(w.get("discipline") or "عمومی"),
                            title,
                            str(w.get("description") or ""),
                            str(w.get("priority") or "medium"),
                            str(w.get("status") or "open"),
                            str(w.get("assigned_to") or ""),
                            str(w.get("due_date") or datetime.now(timezone.utc).strftime("%Y-%m-%d")),
                            w.get("completed_at") or None,
                            _safe_float(w.get("actual_work_hours"), 0.0),
                            consumed_str,
                            actions_str,
                        ),
                    )
                    wo_applied += 1
                counts["work_orders"] = wo_applied

            if section_key == "em_logs":
                em_rows = tables_payload.get("em_logs") or []
                applied = 0
                for e in em_rows:
                    aid = resolve_asset_id(e)
                    title = str(e.get("title") or "").strip()
                    started_at = str(e.get("started_at") or "").strip()
                    if not aid or not title or not started_at:
                        continue
                    dup = conn.execute(
                        "SELECT id FROM em_logs WHERE asset_node_id = ? AND title = ? AND started_at = ?",
                        (aid, title, started_at),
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
                                _safe_int(e.get("downtime_minutes")) or 0,
                                _safe_float(e.get("work_hours"), 0.0),
                                str(e.get("reported_by") or ""),
                                int(dup["id"]),
                            ),
                        )
                    else:
                        conn.execute(
                            """
                            INSERT INTO em_logs
                            (asset_node_id, tx_key, title, disciplines_json, failure_mode, root_cause, action_taken,
                             started_at, ended_at, downtime_minutes, work_hours, reported_by)
                            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                            """,
                            (
                                aid,
                                e.get("tx_key") or None,
                                title,
                                str(discs),
                                str(e.get("failure_mode") or ""),
                                str(e.get("root_cause") or ""),
                                str(e.get("action_taken") or ""),
                                started_at,
                                e.get("ended_at") or None,
                                _safe_int(e.get("downtime_minutes")) or 0,
                                _safe_float(e.get("work_hours"), 0.0),
                                str(e.get("reported_by") or ""),
                            ),
                        )
                    applied += 1
                counts["em_logs"] = applied

            if section_key == "work_reports":
                wr_rows = tables_payload.get("work_reports") or []
                applied = 0
                for wr in wr_rows:
                    aid = resolve_asset_id(wr)
                    title = str(wr.get("title") or "").strip()
                    if not aid or not title:
                        continue
                    pid = resolve_person_id(wr)
                    conn.execute(
                        """
                        INSERT INTO work_reports
                        (personnel_id, personnel_name, asset_node_id, report_type, discipline, title,
                         stop_started_at, stop_ended_at, downtime_minutes, work_started_at, work_ended_at,
                         work_hours, stop_reason, action_taken, notes)
                        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                        """,
                        (
                            pid,
                            str(wr.get("personnel_name") or ""),
                            aid,
                            str(wr.get("report_type") or "PM"),
                            str(wr.get("discipline") or "عمومی"),
                            title,
                            str(wr.get("stop_started_at") or ""),
                            str(wr.get("stop_ended_at") or ""),
                            _safe_int(wr.get("downtime_minutes")) or 0,
                            str(wr.get("work_started_at") or ""),
                            str(wr.get("work_ended_at") or ""),
                            _safe_float(wr.get("work_hours"), 0.0),
                            str(wr.get("stop_reason") or ""),
                            str(wr.get("action_taken") or ""),
                            str(wr.get("notes") or ""),
                        ),
                    )
                    applied += 1
                counts["work_reports"] = applied

            if section_key in ("shifts", "personnel_org"):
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
                            (title, _safe_int(r.get("hierarchy_rank")) or 5, str(r.get("default_duties") or "")),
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
                                _safe_int(st.get("shift_count")) or 3,
                                _safe_float(st.get("hours_per_shift"), 8.0),
                                _safe_int(st.get("cycle_days")) or 3,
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
                                _safe_int(st.get("shift_count")) or 3,
                                _safe_float(st.get("hours_per_shift"), 8.0),
                                _safe_int(st.get("cycle_days")) or 3,
                                str(st.get("cycle_start_date") or "2026-01-01"),
                                str(slots_json),
                                str(st.get("notes") or ""),
                            ),
                        )
                        new_stid = int(cur_st.lastrowid)
                    if _safe_int(st.get("id")) is not None:
                        st_id_map[int(_safe_int(st.get("id")))] = new_stid
                    st_applied += 1
                counts["shift_types"] = st_applied

                sc_id_map: dict[int, int] = {}
                sc_applied = 0
                for sc in tables_payload.get("shift_codes") or []:
                    code_val = str(sc.get("code") or "").strip()
                    if not code_val:
                        continue
                    old_stid = _safe_int(sc.get("shift_type_id"))
                    mapped_stid = st_id_map.get(old_stid) if old_stid else None
                    if mapped_stid is None and old_stid:
                        ex_t = conn.execute("SELECT id FROM shift_types WHERE id = ?", (old_stid,)).fetchone()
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
                    if _safe_int(sc.get("id")) is not None:
                        sc_id_map[int(_safe_int(sc.get("id")))] = new_scid
                    sc_applied += 1
                counts["shift_codes"] = sc_applied

                rot_applied = 0
                for en in tables_payload.get("shift_rotation_entries") or []:
                    old_stid = _safe_int(en.get("shift_type_id"))
                    old_scid = _safe_int(en.get("shift_code_id"))
                    mst = st_id_map.get(old_stid) if old_stid else None
                    msc = sc_id_map.get(old_scid) if old_scid else None
                    if not mst or not msc:
                        continue
                    conn.execute(
                        """
                        INSERT OR REPLACE INTO shift_rotation_entries (shift_type_id, day_index, shift_code_id, slot_key)
                        VALUES (?, ?, ?, ?)
                        """,
                        (mst, _safe_int(en.get("day_index")) or 0, msc, str(en.get("slot_key") or "OFF")),
                    )
                    rot_applied += 1
                counts["shift_rotation_entries"] = rot_applied

                if section_key == "personnel_org":
                    unit_id_map: dict[int, int] = {}
                    units_rows = sorted(
                        tables_payload.get("org_units") or [],
                        key=lambda x: (0 if x.get("parent_id") in (None, "") else 1, _safe_int(x.get("id")) or 0),
                    )
                    units_applied = 0
                    for u in units_rows:
                        code = str(u.get("code") or "").strip()
                        name = str(u.get("name") or "").strip()
                        if not code or not name:
                            continue
                        old_id = _safe_int(u.get("id"))
                        old_pid = _safe_int(u.get("parent_id"))
                        pid = unit_id_map.get(old_pid) if old_pid else None
                        existing_u = conn.execute("SELECT id FROM org_units WHERE code = ?", (code,)).fetchone()
                        if existing_u:
                            uid = int(existing_u["id"])
                            conn.execute(
                                "UPDATE org_units SET parent_id = ?, name = ?, division = ?, description = ?, sort_order = ? WHERE id = ?",
                                (pid, name, str(u.get("division") or "فنی و مهندسی"), str(u.get("description") or ""), _safe_int(u.get("sort_order")) or 0, uid),
                            )
                        else:
                            cur = conn.execute(
                                "INSERT INTO org_units (parent_id, name, code, division, description, sort_order) VALUES (?, ?, ?, ?, ?, ?)",
                                (pid, name, code, str(u.get("division") or "فنی و مهندسی"), str(u.get("description") or ""), _safe_int(u.get("sort_order")) or 0),
                            )
                            uid = int(cur.lastrowid)
                        if old_id is not None:
                            unit_id_map[old_id] = uid
                        units_applied += 1
                    counts["org_units"] = units_applied

                    staff_applied = 0
                    for p in tables_payload.get("personnel") or []:
                        pcode = str(p.get("personnel_code") or "").strip()
                        fn = str(p.get("first_name") or "").strip()
                        ln = str(p.get("last_name") or "").strip()
                        if not pcode or not fn or not ln:
                            continue
                        if not include_developer and _safe_int(p.get("is_developer")) == 1:
                            continue
                        ouid = None
                        if p.get("org_unit_code"):
                            ur = conn.execute("SELECT id FROM org_units WHERE code = ?", (str(p["org_unit_code"]).strip(),)).fetchone()
                            ouid = int(ur["id"]) if ur else None
                        elif _safe_int(p.get("org_unit_id")):
                            ouid = unit_id_map.get(int(_safe_int(p.get("org_unit_id")))) or _safe_int(p.get("org_unit_id"))

                        rid = None
                        if p.get("role_title"):
                            rr = conn.execute("SELECT id FROM org_roles WHERE title = ?", (str(p["role_title"]).strip(),)).fetchone()
                            rid = int(rr["id"]) if rr else None

                        scid = None
                        if p.get("shift_code"):
                            sr = conn.execute("SELECT id FROM shift_codes WHERE code = ?", (str(p["shift_code"]).strip(),)).fetchone()
                            scid = int(sr["id"]) if sr else None
                        elif _safe_int(p.get("shift_code_id")):
                            scid = sc_id_map.get(int(_safe_int(p.get("shift_code_id"))))

                        existing_p = conn.execute("SELECT id, is_developer FROM personnel WHERE personnel_code = ?", (pcode,)).fetchone()
                        if existing_p:
                            if not include_developer and int(existing_p["is_developer"] or 0) == 1:
                                continue
                            conn.execute(
                                """
                                UPDATE personnel
                                SET first_name = ?, last_name = ?, responsibilities = ?, discipline_scope = ?,
                                    phone = ?, org_unit_id = COALESCE(?, org_unit_id),
                                    role_id = COALESCE(?, role_id),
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
                                    rid,
                                    scid,
                                    int(existing_p["id"]),
                                ),
                            )
                        else:
                            conn.execute(
                                """
                                INSERT INTO personnel
                                (first_name, last_name, personnel_code, role_id, org_unit_id, shift_code_id,
                                 responsibilities, discipline_scope, phone, is_active, approval_status)
                                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1, 'approved')
                                """,
                                (
                                    fn,
                                    ln,
                                    pcode,
                                    rid,
                                    ouid,
                                    scid,
                                    str(p.get("responsibilities") or ""),
                                    str(p.get("discipline_scope") or "همه"),
                                    str(p.get("phone") or ""),
                                ),
                            )
                        staff_applied += 1
                    counts["personnel"] = staff_applied

                if section_key in ("shifts", "personnel_org"):
                    ls_applied = 0
                    for ls in tables_payload.get("personnel_leave_swaps") or []:
                        pid = resolve_person_id(ls)
                        if not pid:
                            continue
                        rep_id = resolve_person_id(ls, "replacement_personnel_code", "replacement_personnel_id")
                        sdate = str(ls.get("start_date") or "").strip()
                        edate = str(ls.get("end_date") or sdate).strip()
                        if not sdate:
                            continue
                        conn.execute(
                            """
                            INSERT INTO personnel_leave_swaps
                            (personnel_id, replacement_personnel_id, request_type, start_date, end_date, start_time, end_time, status, reason)
                            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
                            """,
                            (
                                pid,
                                rep_id,
                                str(ls.get("request_type") or "leave"),
                                sdate,
                                edate,
                                str(ls.get("start_time") or "00:00"),
                                str(ls.get("end_time") or "23:59"),
                                str(ls.get("status") or "approved"),
                                str(ls.get("reason") or ""),
                            ),
                        )
                        ls_applied += 1
                    if ls_applied:
                        counts["personnel_leave_swaps"] = ls_applied

                    if section_key == "personnel_org":
                        ar_applied = 0
                        for ar in tables_payload.get("asset_responsibilities") or []:
                            aid = resolve_asset_id(ar)
                            pid = resolve_person_id(ar)
                            if not aid or not pid:
                                continue
                            conn.execute(
                                """
                                INSERT INTO asset_responsibilities (asset_node_id, personnel_id, responsibility_title, notes)
                                VALUES (?, ?, ?, ?)
                                ON CONFLICT(asset_node_id, personnel_id, responsibility_title) DO UPDATE SET
                                    notes = excluded.notes
                                """,
                                (
                                    aid,
                                    pid,
                                    str(ar.get("responsibility_title") or "مسئول فنی"),
                                    str(ar.get("notes") or ""),
                                ),
                            )
                            ar_applied += 1
                        if ar_applied:
                            counts["asset_responsibilities"] = ar_applied

        return {"updated": True, "section": section_key, "counts": counts, "errors": errors}
