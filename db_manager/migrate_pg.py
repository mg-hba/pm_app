"""
Zero-Loss SQLite <-> PostgreSQL Data Migration Utility.
Preserves exact primary keys, parent-child tree hierarchy, foreign keys,
and synchronizes PostgreSQL SERIAL sequences after migration.
"""

from __future__ import annotations

import sqlite3
from pathlib import Path
from typing import Any

from .sql_compat import PgCompatConnection, get_table_columns, sync_pg_sequence, table_exists

MIGRATION_TABLE_ORDER: list[str] = [
    "users",
    "equipment_types",
    "asset_level_definitions",
    "assets_tree",
    "action_templates",
    "part_categories",
    "spare_parts",
    "pm_schedules",
    "work_orders",
    "em_logs",
    "org_roles",
    "org_units",
    "shifts",
    "shift_types",
    "shift_codes",
    "shift_rotation_entries",
    "permission_groups",
    "personnel",
    "user_permission_overrides",
    "personnel_dossiers",
    "personnel_leave_swaps",
    "personnel_overtime",
    "asset_responsibilities",
    "work_reports",
    "warehouse_documents",
    "warehouse_document_items",
    "warehouse_audits",
    "warehouse_audit_items",
    "part_requisitions",
    "purchase_requests",
    "notifications",
    "user_sessions",
    "attachments",
    "app_logs",
    "custom_field_definitions",
    "webhooks",
    "webhook_deliveries",
    "api_keys",
    "document_edit_history",
    "archive_records",
    "system_settings",
    "system_versions",
]

_SELF_FK_COLUMNS: dict[str, str] = {
    "assets_tree": "parent_id",
    "org_roles": "parent_role_id",
    "org_units": "parent_id",
    "personnel": "supervisor_id",
}


def _toposort_rows(rows: list[dict[str, Any]], parent_col: str | None) -> list[dict[str, Any]]:
    if not parent_col or not rows:
        return rows
    by_id = {r.get("id"): r for r in rows if r.get("id") is not None}
    remaining = list(rows)
    ordered: list[dict[str, Any]] = []
    placed: set[Any] = set()
    for _ in range(len(rows) + 2):
        if not remaining:
            break
        next_rem: list[dict[str, Any]] = []
        progressed = False
        for r in remaining:
            pid = r.get(parent_col)
            if pid is None or pid not in by_id or pid in placed:
                ordered.append(r)
                if r.get("id") is not None:
                    placed.add(r["id"])
                progressed = True
            else:
                next_rem.append(r)
        remaining = next_rem
        if not progressed:
            break
    ordered.extend(remaining)
    return ordered


def migrate_sqlite_to_postgres(
    sqlite_path: Path,
    pg_conn: PgCompatConnection,
    only_if_empty: bool = True,
) -> dict[str, int]:
    """
    Copy all rows from a SQLite database file into PostgreSQL while preserving exact IDs and sequences.
    If `only_if_empty=True`, skips migration when PostgreSQL already contains assets_tree or personnel rows.
    """
    if not sqlite_path.exists():
        return {}

    if only_if_empty:
        a_cnt = pg_conn._raw.execute("SELECT COUNT(*) AS c FROM assets_tree").fetchone()["c"]
        p_cnt = pg_conn._raw.execute("SELECT COUNT(*) AS c FROM personnel").fetchone()["c"]
        if int(a_cnt) > 0 or int(p_cnt) > 0:
            return {}

    src = sqlite3.connect(str(sqlite_path), timeout=20.0)
    src.row_factory = sqlite3.Row
    migrated: dict[str, int] = {}
    deferred_self_fks: list[tuple[str, str, Any, Any]] = []

    try:
        for tbl in MIGRATION_TABLE_ORDER:
            has_src = src.execute(
                "SELECT 1 FROM sqlite_master WHERE type='table' AND name = ?",
                (tbl,),
            ).fetchone()
            if not has_src or not table_exists(pg_conn, tbl):
                continue

            src_cols = [str(r[1]) for r in src.execute(f"PRAGMA table_info({tbl})").fetchall()]
            pg_cols = get_table_columns(pg_conn, tbl)
            common_cols = [c for c in src_cols if c in pg_cols]
            if not common_cols:
                continue

            raw_rows = [dict(r) for r in src.execute(f'SELECT * FROM "{tbl}"').fetchall()]
            if not raw_rows:
                migrated[tbl] = 0
                continue

            self_col = _SELF_FK_COLUMNS.get(tbl)
            ordered_rows = _toposort_rows(raw_rows, self_col)

            # Work orders <-> em_logs circular FK: insert work_orders with em_log_id=NULL first, then patch em_log_id after em_logs
            null_cols: list[str] = []
            if tbl == "work_orders" and "em_log_id" in common_cols:
                null_cols.append("em_log_id")

            col_sql = ", ".join(f'"{c}"' for c in common_cols)
            placeholders = ", ".join(f"${i + 1}" for i in range(len(common_cols)))
            insert_sql = f'INSERT INTO "{tbl}" ({col_sql}) VALUES ({placeholders}) ON CONFLICT DO NOTHING'

            count = 0
            for r in ordered_rows:
                vals: list[Any] = []
                for c in common_cols:
                    v = r.get(c)
                    if c in null_cols:
                        if v is not None:
                            deferred_self_fks.append((tbl, c, r.get("id"), v))
                        v = None
                    elif tbl == "users" and c == "created_at" and not v:
                        v = None
                    vals.append(v)

                cur = pg_conn._raw.execute(insert_sql, vals)
                if cur.rowcount and cur.rowcount > 0:
                    count += 1
            migrated[tbl] = count

        # Restore circular work_orders.em_log_id references
        for tbl, col, row_id, ref_val in deferred_self_fks:
            if row_id is not None and ref_val is not None:
                pg_conn._raw.execute(
                    f'UPDATE "{tbl}" SET "{col}" = $1 WHERE id = $2',
                    (ref_val, row_id),
                )

        # Synchronize all PostgreSQL SERIAL sequences
        for tbl in MIGRATION_TABLE_ORDER:
            if table_exists(pg_conn, tbl):
                sync_pg_sequence(pg_conn, tbl)

        pg_conn.commit()
    finally:
        src.close()

    return migrated
