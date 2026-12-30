"""
Dual-Backend Database Connection & Initialization Manager.
Primary backend on Cloud/Server: PostgreSQL (via pure-Python pg_wire + SQL compatibility layer).
Automatic Android/Offline Fallback: SQLite placed outside codebase directory (../database/pm_system.db).
Handles zero-loss SQLite -> PostgreSQL data migration, idempotent schema upgrades,
version changelog synchronization, and starter data seeding.
"""

from __future__ import annotations

import json
import os
import shutil
import sqlite3
import threading
from contextlib import contextmanager
from pathlib import Path
from typing import Any, Iterator

import config
from config import (
    ALL_PERMISSION_MODULES,
    APP_VERSION,
    DEFAULT_ASSET_LEVEL_DEFINITIONS,
    DEFAULT_EQUIPMENT_TYPES,
    RELEASE_DATE,
    TECHNICAL_CATEGORIES,
    detect_runtime_environment,
    get_postgres_config,
)
from .forensic_logger import log_event
from .migrate_pg import MIGRATION_TABLE_ORDER, migrate_sqlite_to_postgres
from .pg_wire import PgWireConnection
from .sql_compat import (
    PgCompatConnection,
    get_backend_type,
    get_table_columns,
    sync_pg_sequence,
    table_exists,
)

_INIT_LOCK = threading.Lock()
_INITIALIZED = False
_ACTIVE_BACKEND = "sqlite"
_LAST_PG_ERROR = ""


def get_db_path() -> Path:
    env_path = os.environ.get("PM_DATABASE_PATH")
    return Path(env_path) if env_path else config.DATABASE_PATH


def get_db_dir() -> Path:
    return get_db_path().parent


def get_active_backend() -> str:
    init_database()
    return _ACTIVE_BACKEND


def get_backend_info() -> dict[str, Any]:
    init_database()
    pg_cfg = get_postgres_config()
    return {
        "backend": _ACTIVE_BACKEND,
        "environment": detect_runtime_environment(),
        "postgres_configured": bool(pg_cfg),
        "postgres_host": (pg_cfg or {}).get("host", ""),
        "postgres_db": (pg_cfg or {}).get("database", ""),
        "sqlite_path": str(get_db_path()),
        "last_pg_error": _LAST_PG_ERROR,
    }


def reset_init_state() -> None:
    global _INITIALIZED
    with _INIT_LOCK:
        _INITIALIZED = False


def _migrate_legacy_database_if_needed(target_db_path: Path) -> None:
    if os.environ.get("PM_DATABASE_PATH"):
        return
    legacy_path = config.LEGACY_DATABASE_PATH
    if target_db_path.resolve() == legacy_path.resolve():
        return
    if not target_db_path.exists() and legacy_path.is_file():
        target_db_path.parent.mkdir(parents=True, exist_ok=True)
        shutil.copy2(legacy_path, target_db_path)


def _create_sqlite_connection() -> sqlite3.Connection:
    db_path = get_db_path()
    db_path.parent.mkdir(parents=True, exist_ok=True)
    _migrate_legacy_database_if_needed(db_path)
    conn = sqlite3.connect(str(db_path), timeout=30.0, check_same_thread=False)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA foreign_keys = ON;")
    try:
        conn.execute("PRAGMA journal_mode = WAL;")
    except sqlite3.OperationalError:
        pass
    return conn


def _try_connect_postgres() -> PgCompatConnection | None:
    global _LAST_PG_ERROR
    if os.environ.get("PM_FORCE_SQLITE", "").strip().lower() in ("1", "true", "yes"):
        return None
    pg_cfg = get_postgres_config()
    if not pg_cfg:
        return None
    try:
        raw = PgWireConnection(
            host=pg_cfg["host"],
            user=pg_cfg["user"],
            password=pg_cfg["password"],
            database=pg_cfg["database"],
            port=int(pg_cfg.get("port") or 5432),
            timeout=10.0,
        )
        _LAST_PG_ERROR = ""
        return PgCompatConnection(raw)
    except Exception as exc:
        _LAST_PG_ERROR = str(exc)
        return None


def get_connection_raw() -> Any:
    """Open a connection to the currently selected backend without triggering init_database()."""
    if _ACTIVE_BACKEND == "postgres":
        pg_conn = _try_connect_postgres()
        if pg_conn is not None:
            pg_conn.begin()
            return pg_conn
    return _create_sqlite_connection()


@contextmanager
def get_connection() -> Iterator[Any]:
    """Yield a transactional database connection (PostgreSQL primary or SQLite fallback)."""
    init_database()
    conn = get_connection_raw()
    try:
        yield conn
        conn.commit()
    except Exception:
        try:
            conn.rollback()
        except Exception:
            pass
        raise
    finally:
        conn.close()


def _column_exists(conn: Any, table: str, column: str) -> bool:
    return column in get_table_columns(conn, table)


def _ensure_sqlite_columns(conn: Any, table: str, specs: list[tuple[str, str]]) -> None:
    if not table_exists(conn, table):
        return
    existing = set(get_table_columns(conn, table))
    for col_name, col_def in specs:
        if col_name not in existing:
            conn.execute(f"ALTER TABLE {table} ADD COLUMN {col_name} {col_def}")
            existing.add(col_name)


def _preflight_sqlite_migrations(conn: Any) -> None:
    """
    Idempotent pre-flight column migrations for SQLite BEFORE executing schema.sql.
    Prevents `sqlite3.OperationalError: no such column: ...` when schema.sql executes
    `CREATE INDEX IF NOT EXISTS ...` on columns introduced in newer versions (e.g. `app_logs.error_signature`,
    `assets_tree.equipment_type`, `em_logs.tx_key`, `org_roles.parent_role_id`, `personnel.reset_code_hash`).
    Safe on both fresh databases (tables don't exist yet) and legacy v0.0.0.1–v0.0.0.4.2 databases.
    """
    _ensure_sqlite_columns(
        conn,
        "equipment_types",
        [("description", "TEXT DEFAULT ''")],
    )
    _ensure_sqlite_columns(
        conn,
        "asset_level_definitions",
        [
            ("name_en", "TEXT NOT NULL DEFAULT ''"),
            ("code_prefix", "TEXT NOT NULL DEFAULT 'AST'"),
            ("is_workshop", "INTEGER NOT NULL DEFAULT 0"),
            ("description", "TEXT DEFAULT ''"),
            ("updated_at", "TEXT NOT NULL DEFAULT ''"),
        ],
    )
    _ensure_sqlite_columns(
        conn,
        "assets_tree",
        [
            ("parent_id", "INTEGER"),
            ("level", "INTEGER NOT NULL DEFAULT 1"),
            ("level_label", "TEXT NOT NULL DEFAULT 'تجهیز'"),
            ("category", "TEXT NOT NULL DEFAULT 'عمومی'"),
            ("equipment_type", "TEXT NOT NULL DEFAULT 'تجهیز عمومی'"),
            ("status", "TEXT NOT NULL DEFAULT 'operational'"),
            ("manufacturer", "TEXT DEFAULT ''"),
            ("model_no", "TEXT DEFAULT ''"),
            ("serial_no", "TEXT DEFAULT ''"),
            ("quantity_in_parent", "REAL NOT NULL DEFAULT 1"),
            ("unit", "TEXT NOT NULL DEFAULT 'عدد'"),
            ("specs", "TEXT DEFAULT ''"),
            ("linked_forms", "TEXT NOT NULL DEFAULT '[\"bom\",\"work_orders\",\"em_logs\"]'"),
            ("custom_fields", "TEXT NOT NULL DEFAULT '{}'"),
            ("sort_order", "INTEGER NOT NULL DEFAULT 0"),
            ("updated_at", "TEXT NOT NULL DEFAULT ''"),
        ],
    )
    _ensure_sqlite_columns(
        conn,
        "action_templates",
        [
            ("default_minutes", "INTEGER NOT NULL DEFAULT 30"),
            ("notes", "TEXT DEFAULT ''"),
        ],
    )
    _ensure_sqlite_columns(
        conn,
        "part_categories",
        [("description", "TEXT DEFAULT ''")],
    )
    _ensure_sqlite_columns(
        conn,
        "spare_parts",
        [
            ("asset_node_id", "INTEGER"),
            ("category", "TEXT NOT NULL DEFAULT 'مکانیکی'"),
            ("unit", "TEXT NOT NULL DEFAULT 'عدد'"),
            ("quantity", "REAL NOT NULL DEFAULT 0"),
            ("min_stock", "REAL NOT NULL DEFAULT 2"),
            ("location", "TEXT DEFAULT ''"),
            ("unit_cost", "REAL NOT NULL DEFAULT 0"),
            ("notes", "TEXT DEFAULT ''"),
            ("custom_fields", "TEXT NOT NULL DEFAULT '{}'"),
            ("updated_at", "TEXT NOT NULL DEFAULT ''"),
        ],
    )
    _ensure_sqlite_columns(
        conn,
        "pm_schedules",
        [
            ("frequency_type", "TEXT NOT NULL DEFAULT 'monthly'"),
            ("interval_value", "INTEGER NOT NULL DEFAULT 1"),
            ("checklist_items", "TEXT NOT NULL DEFAULT '[]'"),
            ("estimated_minutes", "INTEGER NOT NULL DEFAULT 60"),
            ("assigned_to", "TEXT DEFAULT ''"),
            ("is_active", "INTEGER NOT NULL DEFAULT 1"),
        ],
    )
    _ensure_sqlite_columns(
        conn,
        "work_orders",
        [
            ("pm_schedule_id", "INTEGER"),
            ("em_log_id", "INTEGER"),
            ("wo_type", "TEXT NOT NULL DEFAULT 'PM'"),
            ("discipline", "TEXT NOT NULL DEFAULT 'عمومی'"),
            ("description", "TEXT DEFAULT ''"),
            ("priority", "TEXT NOT NULL DEFAULT 'medium'"),
            ("status", "TEXT NOT NULL DEFAULT 'open'"),
            ("assigned_to", "TEXT DEFAULT ''"),
            ("assigned_personnel_ids", "TEXT NOT NULL DEFAULT '[]'"),
            ("completed_at", "TEXT"),
            ("actual_work_hours", "REAL NOT NULL DEFAULT 0"),
            ("consumed_parts", "TEXT NOT NULL DEFAULT '[]'"),
            ("selected_actions", "TEXT NOT NULL DEFAULT '[]'"),
            ("custom_fields", "TEXT NOT NULL DEFAULT '{}'"),
            ("updated_at", "TEXT NOT NULL DEFAULT ''"),
        ],
    )
    _ensure_sqlite_columns(
        conn,
        "em_logs",
        [
            ("work_order_id", "INTEGER"),
            ("tx_key", "TEXT"),
            ("disciplines_json", "TEXT NOT NULL DEFAULT '[\"عمومی\"]'"),
            ("tagged_personnel_ids", "TEXT NOT NULL DEFAULT '[]'"),
            ("failure_mode", "TEXT DEFAULT ''"),
            ("root_cause", "TEXT DEFAULT ''"),
            ("action_taken", "TEXT DEFAULT ''"),
            ("ended_at", "TEXT"),
            ("downtime_minutes", "INTEGER NOT NULL DEFAULT 0"),
            ("work_hours", "REAL NOT NULL DEFAULT 0"),
            ("reported_by", "TEXT DEFAULT ''"),
            ("resolved_by_id", "INTEGER"),
            ("resolved_by_name", "TEXT DEFAULT ''"),
            ("custom_fields", "TEXT NOT NULL DEFAULT '{}'"),
        ],
    )
    _ensure_sqlite_columns(
        conn,
        "org_roles",
        [
            ("hierarchy_rank", "INTEGER NOT NULL DEFAULT 10"),
            ("parent_role_id", "INTEGER REFERENCES org_roles(id) ON DELETE SET NULL"),
            ("default_duties", "TEXT DEFAULT ''"),
            ("default_permissions_json", "TEXT NOT NULL DEFAULT '{}'"),
        ],
    )
    _ensure_sqlite_columns(
        conn,
        "org_units",
        [
            ("parent_id", "INTEGER REFERENCES org_units(id) ON DELETE CASCADE"),
            ("code", "TEXT"),
            ("division", "TEXT NOT NULL DEFAULT 'فنی و مهندسی'"),
            ("manager_role_id", "INTEGER REFERENCES org_roles(id) ON DELETE SET NULL"),
            ("description", "TEXT DEFAULT ''"),
            ("sort_order", "INTEGER NOT NULL DEFAULT 0"),
        ],
    )
    _ensure_sqlite_columns(
        conn,
        "shifts",
        [
            ("start_time", "TEXT NOT NULL DEFAULT '07:00'"),
            ("end_time", "TEXT NOT NULL DEFAULT '15:00'"),
            ("notes", "TEXT DEFAULT ''"),
        ],
    )
    _ensure_sqlite_columns(
        conn,
        "shift_types",
        [
            ("shift_count", "INTEGER NOT NULL DEFAULT 3"),
            ("hours_per_shift", "REAL NOT NULL DEFAULT 8"),
            ("cycle_days", "INTEGER NOT NULL DEFAULT 3"),
            ("cycle_start_date", "TEXT NOT NULL DEFAULT '2026-01-01'"),
            ("slots_json", "TEXT NOT NULL DEFAULT '[]'"),
            ("notes", "TEXT DEFAULT ''"),
        ],
    )
    _ensure_sqlite_columns(
        conn,
        "shift_codes",
        [
            ("label", "TEXT NOT NULL DEFAULT ''"),
            ("notes", "TEXT DEFAULT ''"),
        ],
    )
    _ensure_sqlite_columns(
        conn,
        "personnel",
        [
            ("role_id", "INTEGER"),
            ("shift_id", "INTEGER"),
            ("shift_code_id", "INTEGER REFERENCES shift_codes(id) ON DELETE SET NULL"),
            ("org_unit_id", "INTEGER REFERENCES org_units(id) ON DELETE SET NULL"),
            ("supervisor_id", "INTEGER REFERENCES personnel(id) ON DELETE SET NULL"),
            ("permission_group_id", "INTEGER REFERENCES permission_groups(id) ON DELETE SET NULL"),
            ("scoped_org_unit_ids", "TEXT NOT NULL DEFAULT '[]'"),
            ("approval_chain_json", "TEXT NOT NULL DEFAULT '[]'"),
            ("responsibilities", "TEXT DEFAULT ''"),
            ("discipline_scope", "TEXT NOT NULL DEFAULT 'همه'"),
            ("scoped_asset_ids", "TEXT NOT NULL DEFAULT '[]'"),
            ("hide_parts_detail", "INTEGER NOT NULL DEFAULT 0"),
            ("phone", "TEXT DEFAULT ''"),
            ("username", "TEXT"),
            ("firebase_uid", "TEXT"),
            ("password_hash", "TEXT"),
            ("reset_code_hash", "TEXT DEFAULT ''"),
            ("reset_code_expires_at", "TEXT DEFAULT ''"),
            ("reset_issued_by", "INTEGER"),
            ("permissions_json", "TEXT NOT NULL DEFAULT '{}'"),
            ("preferred_lang", "TEXT NOT NULL DEFAULT 'fa'"),
            ("timezone", "TEXT NOT NULL DEFAULT 'Asia/Tehran'"),
            ("custom_fields", "TEXT NOT NULL DEFAULT '{}'"),
            ("is_developer", "INTEGER NOT NULL DEFAULT 0"),
            ("is_active", "INTEGER NOT NULL DEFAULT 1"),
            ("approval_status", "TEXT NOT NULL DEFAULT 'approved'"),
            ("approved_by", "INTEGER"),
            ("updated_at", "TEXT NOT NULL DEFAULT ''"),
        ],
    )
    _ensure_sqlite_columns(
        conn,
        "personnel_leave_swaps",
        [
            ("replacement_personnel_id", "INTEGER REFERENCES personnel(id) ON DELETE SET NULL"),
            ("request_type", "TEXT NOT NULL DEFAULT 'leave'"),
            ("shift_code_id", "INTEGER REFERENCES shift_codes(id) ON DELETE SET NULL"),
            ("slot_key", "TEXT DEFAULT ''"),
            ("start_time", "TEXT DEFAULT '00:00'"),
            ("end_time", "TEXT DEFAULT '23:59'"),
            ("total_hours", "REAL NOT NULL DEFAULT 0"),
            ("status", "TEXT NOT NULL DEFAULT 'approved'"),
            ("reason", "TEXT DEFAULT ''"),
            ("approved_by", "INTEGER"),
        ],
    )
    _ensure_sqlite_columns(
        conn,
        "personnel_overtime",
        [
            ("overtime_type", "TEXT NOT NULL DEFAULT 'regular'"),
            ("work_order_id", "INTEGER REFERENCES work_orders(id) ON DELETE SET NULL"),
            ("asset_node_id", "INTEGER REFERENCES assets_tree(id) ON DELETE SET NULL"),
            ("reason", "TEXT DEFAULT ''"),
            ("status", "TEXT NOT NULL DEFAULT 'pending'"),
            ("approved_by", "INTEGER"),
            ("approved_at", "TEXT DEFAULT ''"),
            ("review_notes", "TEXT DEFAULT ''"),
        ],
    )
    _ensure_sqlite_columns(
        conn,
        "asset_responsibilities",
        [
            ("responsibility_role", "TEXT NOT NULL DEFAULT 'primary'"),
            ("responsibility_title", "TEXT NOT NULL DEFAULT 'مسئول اصلی'"),
            ("notes", "TEXT DEFAULT ''"),
        ],
    )
    _ensure_sqlite_columns(
        conn,
        "work_reports",
        [
            ("personnel_id", "INTEGER REFERENCES personnel(id) ON DELETE SET NULL"),
            ("personnel_name", "TEXT NOT NULL DEFAULT ''"),
            ("work_order_id", "INTEGER REFERENCES work_orders(id) ON DELETE SET NULL"),
            ("em_log_id", "INTEGER REFERENCES em_logs(id) ON DELETE SET NULL"),
            ("report_type", "TEXT NOT NULL DEFAULT 'EM'"),
            ("discipline", "TEXT NOT NULL DEFAULT 'عمومی'"),
            ("stop_started_at", "TEXT DEFAULT ''"),
            ("stop_ended_at", "TEXT DEFAULT ''"),
            ("downtime_minutes", "INTEGER NOT NULL DEFAULT 0"),
            ("work_started_at", "TEXT DEFAULT ''"),
            ("work_ended_at", "TEXT DEFAULT ''"),
            ("work_hours", "REAL NOT NULL DEFAULT 0"),
            ("stop_reason", "TEXT DEFAULT ''"),
            ("action_taken", "TEXT DEFAULT ''"),
            ("notes", "TEXT DEFAULT ''"),
        ],
    )
    _ensure_sqlite_columns(
        conn,
        "notifications",
        [
            ("em_log_id", "INTEGER REFERENCES em_logs(id) ON DELETE CASCADE"),
            ("work_order_id", "INTEGER REFERENCES work_orders(id) ON DELETE CASCADE"),
            ("asset_node_id", "INTEGER REFERENCES assets_tree(id) ON DELETE CASCADE"),
            ("part_requisition_id", "INTEGER"),
            ("purchase_request_id", "INTEGER"),
            ("link_form", "TEXT NOT NULL DEFAULT ''"),
            ("disciplines_json", "TEXT NOT NULL DEFAULT '[]'"),
            ("notification_role", "TEXT NOT NULL DEFAULT 'technician'"),
            ("is_read", "INTEGER NOT NULL DEFAULT 0"),
        ],
    )
    _ensure_sqlite_columns(
        conn,
        "user_sessions",
        [("session_overrides_json", "TEXT NOT NULL DEFAULT '{}'"),],
    )
    _ensure_sqlite_columns(
        conn,
        "attachments",
        [
            ("storage_backend", "TEXT NOT NULL DEFAULT 'disk'"),
            ("mime_type", "TEXT NOT NULL DEFAULT 'application/octet-stream'"),
            ("size_bytes", "INTEGER NOT NULL DEFAULT 0"),
            ("sha256", "TEXT NOT NULL DEFAULT ''"),
            ("uploaded_by", "INTEGER"),
        ],
    )
    _ensure_sqlite_columns(
        conn,
        "app_logs",
        [
            ("category", "TEXT NOT NULL DEFAULT 'runtime'"),
            ("module", "TEXT DEFAULT ''"),
            ("file_path", "TEXT DEFAULT ''"),
            ("line_number", "INTEGER NOT NULL DEFAULT 0"),
            ("function_name", "TEXT DEFAULT ''"),
            ("traceback_text", "TEXT DEFAULT ''"),
            ("user_id", "INTEGER"),
            ("username", "TEXT DEFAULT ''"),
            ("session_prefix", "TEXT DEFAULT ''"),
            ("request_method", "TEXT DEFAULT ''"),
            ("request_path", "TEXT DEFAULT ''"),
            ("action_name", "TEXT DEFAULT ''"),
            ("error_signature", "TEXT DEFAULT ''"),
            ("params_json", "TEXT DEFAULT '{}'"),
            ("client_context", "TEXT DEFAULT ''"),
            ("environment", "TEXT DEFAULT 'server'"),
        ],
    )
    _ensure_sqlite_columns(
        conn,
        "webhooks",
        [
            ("event_type", "TEXT NOT NULL DEFAULT '*'"),
            ("secret_hmac", "TEXT NOT NULL DEFAULT ''"),
            ("headers_json", "TEXT NOT NULL DEFAULT '{}'"),
            ("field_mapping_json", "TEXT NOT NULL DEFAULT '{}'"),
            ("is_active", "INTEGER NOT NULL DEFAULT 1"),
        ],
    )
    _ensure_sqlite_columns(
        conn,
        "api_keys",
        [
            ("scopes_json", "TEXT NOT NULL DEFAULT '[\"read\"]'"),
            ("created_by", "INTEGER"),
            ("is_active", "INTEGER NOT NULL DEFAULT 1"),
            ("last_used_at", "TEXT DEFAULT ''"),
        ],
    )
    conn.commit()


def _exec_pg_guard(conn: Any, stmt: str, savepoint_name: str) -> None:
    """Execute optional PostgreSQL DDL inside a SAVEPOINT so any error never aborts the outer TX."""
    conn._raw.execute(f"SAVEPOINT {savepoint_name}")
    try:
        conn._raw.execute(stmt)
        conn._raw.execute(f"RELEASE SAVEPOINT {savepoint_name}")
    except Exception:
        try:
            conn._raw.execute(f"ROLLBACK TO SAVEPOINT {savepoint_name}")
            conn._raw.execute(f"RELEASE SAVEPOINT {savepoint_name}")
        except Exception:
            pass


def _pg_index_exists(conn: Any, index_name: str) -> bool:
    row = conn._raw.execute(
        "SELECT 1 AS ok FROM pg_indexes WHERE schemaname = 'public' AND indexname = $1 LIMIT 1",
        (index_name,),
    ).fetchone()
    return bool(row)


def _apply_migrations(conn: Any) -> None:
    """Idempotent column & index upgrades for both SQLite and PostgreSQL."""
    if get_backend_type(conn) == "postgres":
        # DDL, indexes, and unique constraints are owned by Drizzle schema.ts;
        # inspect metadata first so no unnecessary DDL runs, and isolate any fallback DDL with SAVEPOINT.
        pg_col_guards: list[tuple[str, str, str]] = [
            ("app_logs", "username", "ALTER TABLE app_logs ADD COLUMN IF NOT EXISTS username TEXT DEFAULT ''"),
            ("app_logs", "action_name", "ALTER TABLE app_logs ADD COLUMN IF NOT EXISTS action_name TEXT DEFAULT ''"),
            ("app_logs", "error_signature", "ALTER TABLE app_logs ADD COLUMN IF NOT EXISTS error_signature TEXT DEFAULT ''"),
            ("app_logs", "client_context", "ALTER TABLE app_logs ADD COLUMN IF NOT EXISTS client_context TEXT DEFAULT ''"),
            ("asset_responsibilities", "responsibility_role", "ALTER TABLE asset_responsibilities ADD COLUMN IF NOT EXISTS responsibility_role TEXT NOT NULL DEFAULT 'primary'"),
            ("personnel", "reset_code_hash", "ALTER TABLE personnel ADD COLUMN IF NOT EXISTS reset_code_hash TEXT DEFAULT ''"),
            ("personnel", "reset_code_expires_at", "ALTER TABLE personnel ADD COLUMN IF NOT EXISTS reset_code_expires_at TEXT DEFAULT ''"),
            ("personnel", "reset_issued_by", "ALTER TABLE personnel ADD COLUMN IF NOT EXISTS reset_issued_by INTEGER"),
            ("personnel", "permission_group_id", "ALTER TABLE personnel ADD COLUMN IF NOT EXISTS permission_group_id INTEGER"),
            ("personnel", "scoped_org_unit_ids", "ALTER TABLE personnel ADD COLUMN IF NOT EXISTS scoped_org_unit_ids TEXT NOT NULL DEFAULT '[]'"),
            ("personnel", "approval_chain_json", "ALTER TABLE personnel ADD COLUMN IF NOT EXISTS approval_chain_json TEXT NOT NULL DEFAULT '[]'"),
            ("notifications", "part_requisition_id", "ALTER TABLE notifications ADD COLUMN IF NOT EXISTS part_requisition_id INTEGER"),
            ("notifications", "purchase_request_id", "ALTER TABLE notifications ADD COLUMN IF NOT EXISTS purchase_request_id INTEGER"),
            ("notifications", "link_form", "ALTER TABLE notifications ADD COLUMN IF NOT EXISTS link_form TEXT NOT NULL DEFAULT ''"),
        ]
        cols_cache: dict[str, set[str]] = {}
        for idx, (tbl, col, stmt) in enumerate(pg_col_guards):
            if tbl not in cols_cache:
                cols_cache[tbl] = set(get_table_columns(conn, tbl)) if table_exists(conn, tbl) else set()
            if cols_cache[tbl] and col not in cols_cache[tbl]:
                _exec_pg_guard(conn, stmt, f"pm_pg_col_{idx}")

        if table_exists(conn, "app_logs") and "error_signature" in (
            cols_cache.get("app_logs") or set(get_table_columns(conn, "app_logs"))
        ):
            if not _pg_index_exists(conn, "idx_logs_sig"):
                _exec_pg_guard(
                    conn,
                    "CREATE INDEX IF NOT EXISTS idx_logs_sig ON app_logs(error_signature)",
                    "pm_pg_idx_logs_sig",
                )
        return

    # SQLite incremental ALTER migrations for older v0.0.0.1 - v0.0.0.4 DB files
    if not _column_exists(conn, "assets_tree", "equipment_type"):
        conn.execute("ALTER TABLE assets_tree ADD COLUMN equipment_type TEXT NOT NULL DEFAULT 'تجهیز عمومی'")
    if not _column_exists(conn, "assets_tree", "custom_fields"):
        conn.execute("ALTER TABLE assets_tree ADD COLUMN custom_fields TEXT NOT NULL DEFAULT '{}'")
    conn.execute("CREATE INDEX IF NOT EXISTS idx_assets_eq_type ON assets_tree(equipment_type)")

    if not _column_exists(conn, "spare_parts", "custom_fields"):
        conn.execute("ALTER TABLE spare_parts ADD COLUMN custom_fields TEXT NOT NULL DEFAULT '{}'")

    if not _column_exists(conn, "work_orders", "selected_actions"):
        conn.execute("ALTER TABLE work_orders ADD COLUMN selected_actions TEXT NOT NULL DEFAULT '[]'")
    if not _column_exists(conn, "work_orders", "em_log_id"):
        conn.execute("ALTER TABLE work_orders ADD COLUMN em_log_id INTEGER")
    if not _column_exists(conn, "work_orders", "discipline"):
        conn.execute("ALTER TABLE work_orders ADD COLUMN discipline TEXT NOT NULL DEFAULT 'عمومی'")
    if not _column_exists(conn, "work_orders", "assigned_personnel_ids"):
        conn.execute("ALTER TABLE work_orders ADD COLUMN assigned_personnel_ids TEXT NOT NULL DEFAULT '[]'")
    if not _column_exists(conn, "work_orders", "actual_work_hours"):
        conn.execute("ALTER TABLE work_orders ADD COLUMN actual_work_hours REAL NOT NULL DEFAULT 0")
    if not _column_exists(conn, "work_orders", "custom_fields"):
        conn.execute("ALTER TABLE work_orders ADD COLUMN custom_fields TEXT NOT NULL DEFAULT '{}'")
    conn.execute("CREATE INDEX IF NOT EXISTS idx_wo_em ON work_orders(em_log_id)")

    if not _column_exists(conn, "em_logs", "tx_key"):
        conn.execute("ALTER TABLE em_logs ADD COLUMN tx_key TEXT")
    if not _column_exists(conn, "em_logs", "disciplines_json"):
        conn.execute("ALTER TABLE em_logs ADD COLUMN disciplines_json TEXT NOT NULL DEFAULT '[\"عمومی\"]'")
    if not _column_exists(conn, "em_logs", "tagged_personnel_ids"):
        conn.execute("ALTER TABLE em_logs ADD COLUMN tagged_personnel_ids TEXT NOT NULL DEFAULT '[]'")
    if not _column_exists(conn, "em_logs", "resolved_by_id"):
        conn.execute("ALTER TABLE em_logs ADD COLUMN resolved_by_id INTEGER")
    if not _column_exists(conn, "em_logs", "resolved_by_name"):
        conn.execute("ALTER TABLE em_logs ADD COLUMN resolved_by_name TEXT DEFAULT ''")
    if not _column_exists(conn, "em_logs", "work_hours"):
        conn.execute("ALTER TABLE em_logs ADD COLUMN work_hours REAL NOT NULL DEFAULT 0")
    if not _column_exists(conn, "em_logs", "custom_fields"):
        conn.execute("ALTER TABLE em_logs ADD COLUMN custom_fields TEXT NOT NULL DEFAULT '{}'")

    try:
        conn.execute("CREATE UNIQUE INDEX IF NOT EXISTS idx_em_tx_key ON em_logs(tx_key)")
    except sqlite3.IntegrityError:
        pass
    try:
        conn.execute("CREATE UNIQUE INDEX IF NOT EXISTS uq_em_asset_started_title ON em_logs(asset_node_id, started_at, title)")
    except sqlite3.IntegrityError:
        pass

    if not _column_exists(conn, "org_roles", "default_permissions_json"):
        conn.execute("ALTER TABLE org_roles ADD COLUMN default_permissions_json TEXT NOT NULL DEFAULT '{}'")

    if not _column_exists(conn, "personnel", "org_unit_id"):
        conn.execute("ALTER TABLE personnel ADD COLUMN org_unit_id INTEGER REFERENCES org_units(id) ON DELETE SET NULL")
    if not _column_exists(conn, "personnel", "approval_status"):
        conn.execute("ALTER TABLE personnel ADD COLUMN approval_status TEXT NOT NULL DEFAULT 'approved'")
    if not _column_exists(conn, "personnel", "approved_by"):
        conn.execute("ALTER TABLE personnel ADD COLUMN approved_by INTEGER")
    if not _column_exists(conn, "personnel", "shift_code_id"):
        conn.execute("ALTER TABLE personnel ADD COLUMN shift_code_id INTEGER REFERENCES shift_codes(id) ON DELETE SET NULL")
    if not _column_exists(conn, "personnel", "supervisor_id"):
        conn.execute("ALTER TABLE personnel ADD COLUMN supervisor_id INTEGER REFERENCES personnel(id) ON DELETE SET NULL")
    if not _column_exists(conn, "personnel", "discipline_scope"):
        conn.execute("ALTER TABLE personnel ADD COLUMN discipline_scope TEXT NOT NULL DEFAULT 'همه'")
    if not _column_exists(conn, "personnel", "scoped_asset_ids"):
        conn.execute("ALTER TABLE personnel ADD COLUMN scoped_asset_ids TEXT NOT NULL DEFAULT '[]'")
    if not _column_exists(conn, "personnel", "hide_parts_detail"):
        conn.execute("ALTER TABLE personnel ADD COLUMN hide_parts_detail INTEGER NOT NULL DEFAULT 0")
    if not _column_exists(conn, "personnel", "is_developer"):
        conn.execute("ALTER TABLE personnel ADD COLUMN is_developer INTEGER NOT NULL DEFAULT 0")
    if not _column_exists(conn, "personnel", "firebase_uid"):
        conn.execute("ALTER TABLE personnel ADD COLUMN firebase_uid TEXT")
    if not _column_exists(conn, "personnel", "preferred_lang"):
        conn.execute("ALTER TABLE personnel ADD COLUMN preferred_lang TEXT NOT NULL DEFAULT 'fa'")
    if not _column_exists(conn, "personnel", "timezone"):
        conn.execute("ALTER TABLE personnel ADD COLUMN timezone TEXT NOT NULL DEFAULT 'Asia/Tehran'")
    if not _column_exists(conn, "personnel", "custom_fields"):
        conn.execute("ALTER TABLE personnel ADD COLUMN custom_fields TEXT NOT NULL DEFAULT '{}'")

    if not _column_exists(conn, "personnel", "reset_code_hash"):
        conn.execute("ALTER TABLE personnel ADD COLUMN reset_code_hash TEXT DEFAULT ''")
    if not _column_exists(conn, "personnel", "reset_code_expires_at"):
        conn.execute("ALTER TABLE personnel ADD COLUMN reset_code_expires_at TEXT DEFAULT ''")
    if not _column_exists(conn, "personnel", "reset_issued_by"):
        conn.execute("ALTER TABLE personnel ADD COLUMN reset_issued_by INTEGER")

    if not _column_exists(conn, "personnel_leave_swaps", "total_hours"):
        conn.execute("ALTER TABLE personnel_leave_swaps ADD COLUMN total_hours REAL NOT NULL DEFAULT 0")

    conn.execute(
        """
        CREATE TABLE IF NOT EXISTS personnel_overtime (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            personnel_id INTEGER NOT NULL REFERENCES personnel(id) ON DELETE CASCADE,
            overtime_date TEXT NOT NULL,
            start_time TEXT NOT NULL DEFAULT '16:30',
            end_time TEXT NOT NULL DEFAULT '18:30',
            hours REAL NOT NULL DEFAULT 2,
            overtime_type TEXT NOT NULL DEFAULT 'regular',
            work_order_id INTEGER REFERENCES work_orders(id) ON DELETE SET NULL,
            asset_node_id INTEGER REFERENCES assets_tree(id) ON DELETE SET NULL,
            reason TEXT DEFAULT '',
            status TEXT NOT NULL DEFAULT 'pending',
            approved_by INTEGER,
            approved_at TEXT DEFAULT '',
            review_notes TEXT DEFAULT '',
            created_at TEXT NOT NULL DEFAULT (datetime('now'))
        )
        """
    )
    conn.execute("CREATE INDEX IF NOT EXISTS idx_overtime_person ON personnel_overtime(personnel_id)")
    conn.execute("CREATE INDEX IF NOT EXISTS idx_overtime_date ON personnel_overtime(overtime_date)")
    conn.execute("CREATE INDEX IF NOT EXISTS idx_overtime_status ON personnel_overtime(status)")

    if not _column_exists(conn, "asset_responsibilities", "responsibility_role"):
        conn.execute("ALTER TABLE asset_responsibilities ADD COLUMN responsibility_role TEXT NOT NULL DEFAULT 'primary'")

    if not _column_exists(conn, "app_logs", "username"):
        conn.execute("ALTER TABLE app_logs ADD COLUMN username TEXT DEFAULT ''")
    if not _column_exists(conn, "app_logs", "action_name"):
        conn.execute("ALTER TABLE app_logs ADD COLUMN action_name TEXT DEFAULT ''")
    if not _column_exists(conn, "app_logs", "error_signature"):
        conn.execute("ALTER TABLE app_logs ADD COLUMN error_signature TEXT DEFAULT ''")
    if not _column_exists(conn, "app_logs", "client_context"):
        conn.execute("ALTER TABLE app_logs ADD COLUMN client_context TEXT DEFAULT ''")
    conn.execute("CREATE INDEX IF NOT EXISTS idx_logs_sig ON app_logs(error_signature)")

    if not _column_exists(conn, "user_sessions", "session_overrides_json"):
        conn.execute("ALTER TABLE user_sessions ADD COLUMN session_overrides_json TEXT NOT NULL DEFAULT '{}'")

    if not _column_exists(conn, "personnel", "permission_group_id"):
        conn.execute("ALTER TABLE personnel ADD COLUMN permission_group_id INTEGER REFERENCES permission_groups(id) ON DELETE SET NULL")
    if not _column_exists(conn, "personnel", "scoped_org_unit_ids"):
        conn.execute("ALTER TABLE personnel ADD COLUMN scoped_org_unit_ids TEXT NOT NULL DEFAULT '[]'")
    if not _column_exists(conn, "personnel", "approval_chain_json"):
        conn.execute("ALTER TABLE personnel ADD COLUMN approval_chain_json TEXT NOT NULL DEFAULT '[]'")

    if not _column_exists(conn, "notifications", "part_requisition_id"):
        conn.execute("ALTER TABLE notifications ADD COLUMN part_requisition_id INTEGER")
    if not _column_exists(conn, "notifications", "purchase_request_id"):
        conn.execute("ALTER TABLE notifications ADD COLUMN purchase_request_id INTEGER")
    if not _column_exists(conn, "notifications", "link_form"):
        conn.execute("ALTER TABLE notifications ADD COLUMN link_form TEXT NOT NULL DEFAULT ''")

    conn.execute("CREATE INDEX IF NOT EXISTS idx_personnel_org_unit ON personnel(org_unit_id)")
    conn.execute("CREATE INDEX IF NOT EXISTS idx_personnel_approval ON personnel(approval_status)")
    conn.execute("CREATE INDEX IF NOT EXISTS idx_personnel_shift_code ON personnel(shift_code_id)")
    conn.execute("CREATE INDEX IF NOT EXISTS idx_personnel_supervisor ON personnel(supervisor_id)")
    conn.execute("CREATE INDEX IF NOT EXISTS idx_personnel_group ON personnel(permission_group_id)")
    conn.execute("CREATE INDEX IF NOT EXISTS idx_org_units_parent ON org_units(parent_id)")
    conn.execute("CREATE INDEX IF NOT EXISTS idx_org_units_division ON org_units(division)")


def _find_existing_sqlite_source() -> Path | None:
    candidates = [
        get_db_path(),
        config.DATABASE_PATH,
        config.LEGACY_DATABASE_PATH,
    ]
    for p in candidates:
        try:
            if p.exists() and p.is_file() and p.stat().st_size > 4096:
                return p
        except OSError:
            continue
    return None


def init_database(force_reseed: bool = False) -> None:
    """Initialize active database backend (PostgreSQL primary or SQLite offline fallback)."""
    global _INITIALIZED, _ACTIVE_BACKEND
    if _INITIALIZED and not force_reseed:
        return

    with _INIT_LOCK:
        if _INITIALIZED and not force_reseed:
            return

        # 1) Prefer PostgreSQL when configured & reachable
        pg_conn = _try_connect_postgres()
        if pg_conn is not None:
            _ACTIVE_BACKEND = "postgres"
            try:
                pg_conn.begin()
                _apply_migrations(pg_conn)

                # Zero-loss automatic migration from any existing SQLite DB if PG is currently empty
                cnt_assets = int(pg_conn.execute("SELECT COUNT(*) AS cnt FROM assets_tree").fetchone()["cnt"])
                cnt_staff = int(pg_conn.execute("SELECT COUNT(*) AS cnt FROM personnel").fetchone()["cnt"])
                if cnt_assets == 0 and cnt_staff == 0:
                    sqlite_src = _find_existing_sqlite_source()
                    if sqlite_src is not None:
                        migrated = migrate_sqlite_to_postgres(sqlite_src, pg_conn, only_if_empty=True)
                        log_event(
                            "INFO",
                            "database",
                            f"Migrated existing SQLite data from {sqlite_src} into PostgreSQL ({sum(migrated.values())} rows)",
                            write_db=False,
                        )

                # Version 0.0.0.5+ policy: zero automatic default operational/shift seeding on init
                _sync_version_records(pg_conn)

                for tbl in MIGRATION_TABLE_ORDER:
                    if table_exists(pg_conn, tbl):
                        sync_pg_sequence(pg_conn, tbl)

                pg_conn.commit()
                _INITIALIZED = True
                return
            except Exception as exc:
                try:
                    pg_conn.rollback()
                except Exception:
                    pass
                log_event("ERROR", "database", f"PostgreSQL init failed: {exc}", exc=exc, write_db=False)
                raise
            finally:
                pg_conn.close()

        # 2) Offline / Android SQLite fallback
        _ACTIVE_BACKEND = "sqlite"
        db_dir = get_db_dir()
        db_dir.mkdir(parents=True, exist_ok=True)
        schema_path = config.SCHEMA_PATH
        conn = _create_sqlite_connection()
        try:
            _preflight_sqlite_migrations(conn)
            with open(schema_path, "r", encoding="utf-8") as f:
                schema_sql = f.read()
            try:
                conn.executescript(schema_sql)
            except sqlite3.IntegrityError:
                # Guard against rare legacy SQLite DBs containing pre-0.0.0.4.1 duplicate em_logs rows
                fallback_sql = schema_sql.replace(
                    "CREATE UNIQUE INDEX IF NOT EXISTS uq_em_asset_started_title ON em_logs(asset_node_id, started_at, title);",
                    "",
                )
                conn.executescript(fallback_sql)

            _apply_migrations(conn)
            # Version 0.0.0.5+ policy: zero automatic default operational/shift seeding on init
            _sync_version_records(conn)
            conn.commit()
            _INITIALIZED = True
        finally:
            conn.close()


def _upsert_version(
    conn: Any,
    version: str,
    release_date: str,
    title: str,
    summary: str,
    changes: list[str],
    doc_filename: str,
) -> None:
    conn.execute(
        """
        INSERT INTO system_versions (version, release_date, title, summary, changes_json, doc_filename)
        VALUES (?, ?, ?, ?, ?, ?)
        ON CONFLICT(version) DO UPDATE SET
            release_date = excluded.release_date,
            title = excluded.title,
            summary = excluded.summary,
            changes_json = excluded.changes_json,
            doc_filename = excluded.doc_filename
        """,
        (
            version,
            release_date,
            title,
            summary,
            json.dumps(changes, ensure_ascii=False),
            doc_filename,
        ),
    )


def _sync_version_records(conn: Any) -> None:
    _upsert_version(
        conn,
        "0.0.0.1",
        "2026-12-24",
        "نسخه پایه عملیاتی و معماری ماژولار سامانه جامع PM",
        "اولین نسخه کامل سامانه نگهداری و تعمیرات پیشگیرانه با درخت دارایی‌ها، استخراج BOM، دستور کارهای PM، انبار قطعات و پایش توقفات EM.",
        [
            "پیاده‌سازی معماری ماژولار پایتون شامل form_builder.py، server، db_manager، database و docs",
            "ساخت موتور استاندارد قالب فرم‌ها با هدر (× و _)، بدنه پویا و فوتر استاندارد (Save / Cancel)",
            "مدیریت پنجره‌های چندگانه همزمان در فضای کاری همراه با نوار کمینه‌سازی پایین صفحه",
            "ایجاد فرم ساختار درختی دارایی‌ها و تجهیزات با قابلیت افزودن زیرشاخه نامحدود",
            "ایجاد فرم استخراج لیست BOM با اسپینرهای فیلتر آبشاری در بالا و باکس انتخاب زیرمجموعه در پایین",
            "اتصال یکپارچه فرم‌های دستور کار و برنامه PM، انبار قطعات یدکی، و ثبت خرابی‌های اضطراری (EM)",
            "داشبورد مدیریتی با محاسبه زنده شاخص‌های MTBF، MTTR، آماده‌به‌کار بودن تجهیزات و کسری انبار",
            "پشتیبانی از تم دوگانه روشن و تیره با کلید تغییر لحظه‌ای",
        ],
        "0.0.0.1.md",
    )
    _upsert_version(
        conn,
        "0.0.0.2",
        "2026-12-25",
        "سازماندهی پرسنل، شیفت‌ها، دسترسی‌ها، اقدامات پیش‌فرض تجهیزات و راهنمای جامع",
        "اضافه شدن مدیریت سلسله‌مراتب پرسنل و سمت‌ها، سیستم ورود و دسترسی کاربران، دسته‌بندی تخصصی تجهیزات، اقدامات پیش‌فرض دستور کار و بخش راهنما.",
        [
            "افزودن فرم جدید سازمان، پرسنل، سلسله‌مراتب سمت‌ها، شیفت‌ها و کنترل دسترسی‌ها",
            "تعریف پویای سمت‌های سازمانی و اتصال چندنفره پرسنل به دستگاه‌ها و تجهیزات",
            "ایجاد فرم ورود (Login) اختصاصی و اعمال سطح دسترسی دقیق روی بخش‌ها",
            "دسته‌بندی تخصصی تجهیزات در درخت دارایی‌ها و بانک اقدامات پیش‌فرض دستور کار",
            "افزودن بخش «راهنما» در منوی اصلی با توضیح کامل هر بخش از سامانه",
        ],
        "0.0.0.2.md",
    )
    _upsert_version(
        conn,
        "0.0.0.3",
        "2026-12-25",
        "نشست ماندگار، ثبت‌نام و تایید رده ۱ و ۲، درخت سازمان، توارث مسئولیت و پشتیبان دیتابیس",
        "تکمیل زنجیره احراز هویت و تایید مدیر، ساختار درختی نامحدود دارایی و سازمان با توارث کامل مسئولیت‌ها، مرورگر درختی یکپارچه و پشتیبان‌گیری دیتابیس.",
        [
            "نشست‌های ماندگار ورود با کوکی امن HttpOnly (۷ روز پیش‌فرض و ۳۰ روز با گزینه مرا به خاطر بسپار)",
            "قابلیت ثبت‌نام کاربر جدید و فرآیند تایید یا رد توسط مدیر / رده ۱ و ۲",
            "حذف محدودیت تعداد بخش‌ها و عمق درخت دارایی‌ها همراه با ساختار درختی سازمانی",
            "توارث خودکار مسئولیت‌ها در درخت دارایی‌ها و کامپوننت TreeBrowser",
            "تعریف دسته‌بندی دلخواه قطعات در انبار و پشتیبان‌گیری دیتابیس",
        ],
        "0.0.0.3.md",
    )
    _upsert_version(
        conn,
        "0.0.0.4",
        "2026-12-26",
        "موتور چرخه شیفت‌ها، محدودسازی سطح دسترسی، کارپوشه گزارش کار، اعلان بالادستی EM و کنسول توسعه‌دهنده",
        "استقرار تقویم چرخشی کدهای شیفت، ایزوله‌سازی کامل دسترسی بر اساس واحد و تخصص و نقش اپراتور، چرخه کامل خرابی تا گزارش کار با اعلان بالادستی، انتقال دیتابیس به مسیر بیرونی و کنسول انحصاری توسعه‌دهنده.",
        [
            "انتقال پوشه پایگاه‌داده به مسیر بیرونی ../database جهت حفظ کامل داده‌ها هنگام به‌روزرسانی",
            "حساب انحصاری «توسعه‌دهنده» و انتقال ابزارهای اکسپورت/ایمپورت ۵ فرمت به کنسول توسعه‌دهنده",
            "تعریف یکپارچه انواع شیفت، کدهای عددی (۳۱-۳۳، ۴۱-۴۴) و جدول توالی چرخه",
            "فرم «گزارش کار» و چرخه کامل توقف اضطراری (EM چندتخصصی + اعلان به تکنسین و مدیران بالادستی)",
            "مسدودسازی لینک‌های دانلود کد برنامه از داخل سامانه",
        ],
        "0.0.0.4.md",
    )
    _upsert_version(
        conn,
        "0.0.0.4.1",
        "2026-12-27",
        "مهاجرت به PostgreSQL، اسپینر سطوح قابل تعریف دارایی، اکسپورت/ایمپورت رابطه‌ای با پیش‌اعتبارسنجی، RBAC نامرئی، مرخصی/جابه‌جایی و کنسول لاگ",
        "نسخه سازمانی 0.0.0.4.1 با پایگاه‌داده اصلی PostgreSQL و حالت آفلاین SQLite برای اندروید، ذخیره‌سازی خارجی فایل‌ها، اسپینر سطوح دارایی، اکسپورت و ایمپورت تمام‌بخش‌ها با اعتبارسنجی مرحله‌ای، ثبت مرخصی و جایگزین شیفت، مخفی‌سازی کامل حساب توسعه‌دهنده، کنسول لاگ خطاها، وب‌هوک‌ها و دو‌زبانه‌سازی کامل (FA/EN).",
        [
            "مهاجرت بدون اتلاف داده به PostgreSQL به‌همراه حفظ کامل مدل‌ها، ایندکس‌ها، کلیدهای خارجی و محدودیت یکتایی تراکنش‌های خرابی (tx_key و uq_em_asset_started_title) + حالت آفلاین خودکار SQLite در اندروید (Pydroid 3 / Termux)",
            "ذخیره‌سازی امن فایل‌ها و تصاویر پیوست در دیسک خارجی (../storage/uploads) یا Object Storage (S3) به همراه اسکریپت‌های بکاپ‌گیری و بازیابی منظم",
            "رفع کامل خطای ثبت دارایی جدید و کارگاه‌ها؛ افزودن مدیریت سطوح قابل نام‌گذاری توسط کاربر و کنترل اسپینر عددی با تبدیل و نمایش خودکار نام سطح و پیشوند کد",
            "اکسپورت و ایمپورت کامل و تفکیک‌شده تمام بخش‌ها در قالب‌های چندشیتی XLSX، CSV، JSON، SQL و DB با حفظ روابط موجودیت‌ها + پیش‌اعتبارسنجی (Dry-Run) و گزارش خطای سطربه‌سطر",
            "کنترل دسترسی دانه‌ای در سطح نقش، کاربر و نشست (view/create/edit/delete/export/import/approve) و معماری «برنامه نامرئی» بدون نمایش بخش‌های غیرمجاز",
            "فرم ثبت مرخصی و جابه‌جایی شیفت با فرد جایگزین و جایگزینی خودکار در تقویم شیفت و اعلان‌های EM + ساده‌سازی فرم ثبت‌نام اولیه",
            "مخفی‌سازی کامل حساب توسعه‌دهنده در تمام لیست‌ها و خروجی‌ها به همراه کنسول لاگ‌برداری فنی (app_logs) با فایل، شماره خط، تابع و Traceback",
            "هسته ماژولار با Hook، فیلدهای سفارشی، وب‌هوک‌های HMAC و API Key دوطرفه + دو‌زبانه‌سازی کامل فارسی/انگلیسی، تقویم شمسی/میلادی و منطقه زمانی و رفع کامل کرش‌های Pydroid3 و Termux",
        ],
        "0.0.0.4.1.md",
    )
    _upsert_version(
        conn,
        "0.0.0.4.2",
        "2026-12-28",
        "تقویم جلالی سراسری، رویدادهای پرسنل و اضافه‌کار، دیباگ گروه‌بندی‌شده، تغییر رمز ۳روشه، مدیریت پنجره واکنش‌گرا و لینک پیشرفته دارایی/BOM",
        "ارتقا به نسخه 0.0.0.4.2 شامل اتصال چندنقشی اشخاص به دارایی‌ها و زیرمجموعه‌های BOM، کنسول دیباگ جرم‌شناسی با گروه‌بندی و خروجی، تقویم جلالی پیش‌فرض سراسری، فرم پویای رویدادهای پرسنل با ماژول اضافه‌کار و گزارش ماهانه (XLSX/CSV/PDF)، فیلتر هم‌رده/هم‌واحد جایگزین مرخصی، تغییر رمز ۳روشه در صفحه ورود و تفکیک داشبورد شخصی از نمای تخصصی PM.",
        [
            "اتصال اشخاص به دستگاه‌ها، واحدها و آیتم‌های BOM در تمام عمق درخت با تعیین نقش مسئولیت (اصلی، پشتیبان، بازرس، اپراتور، فنی) و انتساب دسته‌ای",
            "بهبود عمیق کنسول دیباگ و لاگ‌گیری (app_logs): ثبت نام کاربری، اکشن، امضای خطا و کانتکست کلاینت + گروه‌بندی خطاهای تکراری و دانلود تکی/دسته‌ای/کامل (JSON/CSV/TXT)",
            "تقویم جلالی (شمسی) پیش‌فرض سراسری در تمام انتخابگرهای تاریخ، جداول، فیلترها و گزارش‌ها (میلادی فقط با انتخاب زبان انگلیسی)",
            "نمایش مشخصات کاربر (نام کاربری، کد پرسنلی، نام کامل و سمت) در نوار عنوان و افزودن بازیابی و تغییر رمز عبور ۳روشه در صفحه ورود",
            "مدیریت هوشمند پنجره‌ها در نمایشگرهای بزرگ (تک‌پنجره خودکار با قفل چندپنجره‌ای و پین) و تمام‌صفحه واکنش‌گرا در نمایشگرهای کوچک با نوار کمینه‌سازی پایین",
            "تفکیک صفحه اصلی به «داشبورد شخصی من» و «نمای تخصصی و شاخص‌های PM»",
            "فرم پویای «رویدادهای پرسنل [نام کاربر]» با ماژول کامل اضافه‌کار، مرخصی/جابه‌جایی با قفل درخواست‌کننده و محدودسازی هم‌واحد/هم‌رده، تایید سلسله‌مراتبی و خروجی ماهانه XLSX چندشیتی، CSV و گزارش چاپی PDF",
            "بازطراحی واکنش‌گرا و کارپسند فرم‌ها همراه با راهنمای گام‌به‌گام جامع تمام بخش‌ها",
        ],
        "0.0.0.4.2.md",
    )
    _upsert_version(
        conn,
        "0.0.0.4.3",
        "2026-12-29",
        "رفع کامل خطای ارتقای اسکیمای SQLite (error_signature) در Pydroid 3 / Termux و یکپارچه‌سازی لانچر 0.0.0.4.3",
        "افزودن مهاجرت پیش‌نیاز (Pre-Flight Migration) پیش از اجرای schema.sql در مسیر SQLite برای جلوگیری از خطای no such column روی پایگاه‌داده‌های ارتقایافته از نسخه‌های قبلی، ایمن‌سازی ستون‌ها و ایندکس‌های جدول app_logs و همگام‌سازی کامل لانچر main0.0.0.4.3.py.",
        [
            "افزودن گام Pre-Flight Migration پیش از executescript(schema.sql) در db_manager/connection.py برای ارتقای خودکار و idempotent ستون‌های جدید از جمله app_logs.error_signature، assets_tree.equipment_type و ستون‌های پرسنل/توقفات",
            "ایمن‌سازی اجرای schema.sql روی دیتابیس‌های ارتقایافته در Pydroid 3، Termux و PythonAnywhere بدون خطای ایندکس یا تکراری‌بودن داده‌های قدیمی",
            "افزودن گاردهای غیرمخرب PostgreSQL برای ستون‌های جدید app_logs، asset_responsibilities و بازیابی رمز عبور",
            "ارتقای نقطه ورود یکپارچه به main0.0.0.4.3.py به‌همراه به‌روزرسانی مستندات و بیلد آماده dist/",
        ],
        "0.0.0.4.3.md",
    )
    _upsert_version(
        conn,
        APP_VERSION,
        RELEASE_DATE,
        "حذف داده‌های پیش‌فرض، ایزوله‌سازی سلسله‌مراتبی پرسنل، انباردار با اسناد شماره‌دار، امور اداری، زنجیره تایید چندمرحله‌ای و تقویم جلالی سراسری",
        "ارتقا به نسخه 0.0.0.5 شامل حذف تزریق داده‌های پیش‌فرض و شیفت‌های از پیش تعیین‌شده، محدودسازی کامل دید و ویرایش به پرسنل و تجهیزات زیرمجموعه، دکمه‌های «هم‌اکنون» و تقویم جلالی در تمام فرم‌ها، انتقال رویدادهای پرسنلی، افزودن فرم‌های «انباردار» و «امور اداری»، درخواست قطعه از دستور کار تا تحویل انبار و فرم درخواست خرید با زنجیره تایید قابل پیکربندی و گروه‌های دسترسی.",
        [
            "حذف کامل تزریق داده‌های پیش‌فرض و شیفت‌های از پیش‌تعریف‌شده هنگام مقداردهی دیتابیس؛ تعریف شیفت‌ها و کدهای شیفت از صفر توسط کاربر",
            "ایزوله‌سازی سخت‌گیرانه سلسله‌مراتبی پرسنل و واحدها و تجهیزات زیرمجموعه همراه با کنترل نمایش دکمه‌ها و عملیات بر اساس دسترسی هر کاربر",
            "تقویم جلالی (شمسی) سراسری در فرم‌های خرابی اضطراری، توقفات، گزارش کار و تمام فرم‌ها به‌همراه دکمه لحظه‌ای «هم‌اکنون»",
            "انتقال فرم‌های مرخصی، جایگزین، اضافه‌کار و کارکرد ماهانه از تنظیمات سازمان به «رویدادهای پرسنلی»",
            "افزودن بخش و فرم جدید «انباردار» با اختیارات کامل انبار، ثبت تغییرات با شماره سند و انبارگردانی مجدد",
            "افزودن بخش و فرم جدید «امور اداری» شامل کارتابل تایید مرخصی و اضافه‌کار، پرونده پرسنلی و تنظیمات اداری",
            "گردش کار کامل خرابی ← دستور کار + قطعات BOM تجهیز ← درخواست قطعه ← تایید زنجیره‌ای ← تحویل انباردار و کسر موجودی + فرم درخواست خرید به انبار",
            "افزودن «ایجاد دسترسی‌های گروهی» و تنظیم زنجیره تایید چندمرحله‌ای اختصاصی برای هر کاربر/گروه در بخش سازمان‌ها و پرسنل",
        ],
        f"{APP_VERSION}.md",
    )


def _seed_v2_defaults(conn: Any) -> None:
    for eq_name in DEFAULT_EQUIPMENT_TYPES:
        conn.execute(
            "INSERT OR IGNORE INTO equipment_types (name, description) VALUES (?, ?)",
            (eq_name, f"دسته‌بندی تخصصی {eq_name}"),
        )

    conn.execute("UPDATE assets_tree SET equipment_type = 'موتور' WHERE code = 'EQP-101-M1' AND equipment_type = 'تجهیز عمومی'")
    conn.execute("UPDATE assets_tree SET equipment_type = 'نوار نقاله' WHERE code = 'EQP-101-C1' AND equipment_type = 'تجهیز عمومی'")
    conn.execute("UPDATE assets_tree SET equipment_type = 'یونیت هیدرولیک' WHERE code = 'EQP-101-H1' AND equipment_type = 'تجهیز عمومی'")
    conn.execute("UPDATE assets_tree SET equipment_type = 'پمپ' WHERE code = 'EQP-201-L1' AND equipment_type = 'تجهیز عمومی'")
    conn.execute("UPDATE assets_tree SET equipment_type = 'کنتاکتور' WHERE code = 'PRT-ELC-LC1F400' AND equipment_type = 'تجهیز عمومی'")
    conn.execute("UPDATE assets_tree SET equipment_type = 'بلبرینگ و یاتاقان' WHERE code = 'PRT-BRG-22228' AND equipment_type = 'تجهیز عمومی'")
    conn.execute("UPDATE assets_tree SET equipment_type = 'سنسور و ابزاردقیق' WHERE code = 'PRT-INS-VIB04' AND equipment_type = 'تجهیز عمومی'")
    conn.execute("UPDATE assets_tree SET equipment_type = 'سنگ‌شکن' WHERE code = 'MCH-101' AND equipment_type = 'تجهیز عمومی'")
    conn.execute("UPDATE assets_tree SET equipment_type = 'گیربکس' WHERE code = 'CMP-201-A' AND equipment_type = 'تجهیز عمومی'")

    if int(conn.execute("SELECT COUNT(*) AS c FROM action_templates").fetchone()["c"]) == 0:
        default_actions = [
            ("موتور", "اندازه‌گیری جریان سه‌فاز و مقایسه با پلاک نامی", 20, "ثبت مقادیر فاز R, S, T"),
            ("موتور", "کنترل دمای بدنه و یاتاقان‌های جلو و عقب", 15, "حداکثر دمای مجاز ۸۰ درجه"),
            ("موتور", "تست عایق سیم‌پیچ با مگر (Megger Test)", 30, "مقاومت حداقل ۱۰۰ مگااهم"),
            ("موتور", "گریس‌کاری یاتاقان‌ها و بررسی صدای غیرعادی", 25, "بر اساس جدول روانکاری"),
            ("موتور", "آچارکشی ترمینال باکس و کنترل ارت بدنه", 15, ""),
            ("کنتاکتور", "بازدید وضعیت پلاتین‌ها و کنتاکت‌های قدرت", 20, "در صورت خال‌زدگی تعویض شود"),
            ("کنتاکتور", "تست عملکرد بوبین و ولتاژ مدار فرمان", 15, ""),
            ("کنتاکتور", "سفت‌کاری ترمینال‌های ورودی و خروجی", 15, ""),
            ("تابلو برق", "بادگیری و نظافت کامل داخل تابلو برق", 30, "با قطع کامل کلید اصلی"),
            ("تابلو برق", "ترموگرافی شینه‌ها، کلیدها و اتصالات حرارتی", 25, "ثبت نقاط داغ احتمالی"),
            ("تابلو برق", "بررسی عملکرد بی‌متال، فیوزها و رله‌های حفاظتی", 20, ""),
            ("گیربکس", "کنترل سطح، رنگ و ویسکوزیته روغن گیربکس", 20, ""),
            ("گیربکس", "بازدید کاسه‌نمدها و اتصالات جهت عدم نشتی", 15, ""),
            ("گیربکس", "بررسی لرزش و دمای پوسته در حین کار", 20, ""),
            ("پمپ", "بازدید سیل مکانیکی و کنترل نشتی شفت", 25, ""),
            ("پمپ", "اندازه‌گیری فشار خروجی و دبی پمپ", 20, ""),
            ("نوار نقاله", "تنظیم کشش و هم‌راستایی تسمه نقاله", 35, ""),
            ("نوار نقاله", "بازدید رولیک‌های رفت و برگشت و تعویض موارد قفل‌شده", 40, ""),
        ]
        conn.executemany(
            "INSERT INTO action_templates (equipment_type, title, default_minutes, notes) VALUES (?, ?, ?, ?)",
            default_actions,
        )

    if int(conn.execute("SELECT COUNT(*) AS c FROM org_roles").fetchone()["c"]) == 0:
        roles_seed = [
            ("توسعه‌دهنده", 1, None, "توسعه‌دهنده، راهبر کل سامانه جامع PM و مدیریت کامل پایگاه‌داده"),
            ("مدیرعامل", 1, None, "نظارت کلان بر بهره‌وری کارخانه و تصویب بودجه تعمیرات"),
            ("مدیر تولید", 2, None, "برنامه‌ریزی خطوط تولید و هماهنگی توقفات تعمیراتی"),
            ("مدیر فنی", 2, None, "مدیریت راهبردی نت، تایید دستور کارهای بحرانی و تامین قطعات"),
            ("سوپروایزر", 3, None, "نظارت میدانی بر اجرای برنامه‌های PM و شیفت‌های تعمیراتی"),
            ("سرپرست بخش", 4, None, "مدیریت تیم‌های فنی بخش و تخصیص دستور کارها"),
            ("مسئول بخش", 5, None, "کنترل روزانه تجهیزات بخش و ثبت گزارش‌های اولیه"),
            ("تکنسین", 6, None, "اجرای عملیات سرویس دوره‌ای، تعمیرات مکانیکی، برقی و ابزاردقیق"),
            ("اپراتور", 6, None, "بهره‌برداری دستگاه، چک‌لیست ابتدای شیفت و گزارش خرابی"),
        ]
        role_ids: dict[str, int] = {}
        for title, rank, _, duties in roles_seed:
            cur = conn.execute(
                "INSERT INTO org_roles (title, hierarchy_rank, parent_role_id, default_duties) VALUES (?, ?, NULL, ?)",
                (title, rank, duties),
            )
            role_ids[title] = int(cur.lastrowid)
        parent_map = {
            "مدیر تولید": "مدیرعامل",
            "مدیر فنی": "مدیرعامل",
            "سوپروایزر": "مدیر فنی",
            "سرپرست بخش": "سوپروایزر",
            "مسئول بخش": "سرپرست بخش",
            "تکنسین": "مسئول بخش",
            "اپراتور": "مسئول بخش",
        }
        for title, ptitle in parent_map.items():
            if title in role_ids and ptitle in role_ids:
                conn.execute("UPDATE org_roles SET parent_role_id = ? WHERE id = ?", (role_ids[ptitle], role_ids[title]))

    if int(conn.execute("SELECT COUNT(*) AS c FROM shifts").fetchone()["c"]) == 0:
        shifts_seed = [
            ("شیفت صبح (A)", "07:00", "15:00", "شیفت عملیاتی اول"),
            ("شیفت عصر (B)", "15:00", "23:00", "شیفت عملیاتی دوم"),
            ("شیفت شب (C)", "23:00", "07:00", "شیفت عملیاتی سوم"),
            ("روزکار اداری و فنی", "08:00", "16:30", "تیم مهندسی و برنامه‌ریزی PM"),
        ]
        conn.executemany(
            "INSERT INTO shifts (name, start_time, end_time, notes) VALUES (?, ?, ?, ?)",
            shifts_seed,
        )

    if int(conn.execute("SELECT COUNT(*) AS c FROM personnel").fetchone()["c"]) == 0:
        roles = {r["title"]: r["id"] for r in conn.execute("SELECT id, title FROM org_roles").fetchall()}
        shifts = {s["name"]: s["id"] for s in conn.execute("SELECT id, name FROM shifts").fetchall()}

        staff_seed = [
            ("حمید", "احمدی", "PRS-101", roles.get("مدیر فنی"), shifts.get("روزکار اداری و فنی"), "مدیریت کلان نت و تایید قطعات بحرانی", "09120001001"),
            ("مهدی", "کریمی", "PRS-102", roles.get("سرپرست بخش"), shifts.get("شیفت صبح (A)"), "سرپرست برق و ابزاردقیق واحد خردایش", "09120001002"),
            ("سعید", "رضایی", "PRS-103", roles.get("تکنسین"), shifts.get("شیفت صبح (A)"), "تکنسین مکانیک و هیدرولیک سنگ‌شکن", "09120001003"),
            ("علی", "محمدی", "PRS-104", roles.get("اپراتور"), shifts.get("شیفت عصر (B)"), "اپراتور خط تغذیه و کنترل سنگ‌شکن فکی", "09120001004"),
        ]
        for fn, ln, pcode, rid, sid, resp, phone in staff_seed:
            conn.execute(
                """
                INSERT INTO personnel (first_name, last_name, personnel_code, role_id, shift_id, responsibilities, phone)
                VALUES (?, ?, ?, ?, ?, ?, ?)
                """,
                (fn, ln, pcode, rid, sid, resp, phone),
            )

        crusher_row = conn.execute("SELECT id FROM assets_tree WHERE code = 'MCH-101'").fetchone()
        motor_row = conn.execute("SELECT id FROM assets_tree WHERE code = 'EQP-101-M1'").fetchone()
        karimi = conn.execute("SELECT id FROM personnel WHERE personnel_code = 'PRS-102'").fetchone()
        rezaei = conn.execute("SELECT id FROM personnel WHERE personnel_code = 'PRS-103'").fetchone()
        mohammadi = conn.execute("SELECT id FROM personnel WHERE personnel_code = 'PRS-104'").fetchone()

        if crusher_row and rezaei and mohammadi:
            conn.execute(
                "INSERT OR IGNORE INTO asset_responsibilities (asset_node_id, personnel_id, responsibility_title, notes) VALUES (?, ?, ?, ?)",
                (crusher_row["id"], rezaei["id"], "تعمیر و سرویس مکانیک", "آچارکشی فک و کنترل سیستم هیدرولیک"),
            )
            conn.execute(
                "INSERT OR IGNORE INTO asset_responsibilities (asset_node_id, personnel_id, responsibility_title, notes) VALUES (?, ?, ?, ?)",
                (crusher_row["id"], mohammadi["id"], "اپراتور بهره‌برداری", "پایش تغذیه و ثبت چک‌لیست ابتدای شیفت"),
            )
        if motor_row and karimi:
            conn.execute(
                "INSERT OR IGNORE INTO asset_responsibilities (asset_node_id, personnel_id, responsibility_title, notes) VALUES (?, ?, ?, ?)",
                (motor_row["id"], karimi["id"], "مسئول برق و ارتعاش", "اندازه‌گیری جریان و دمای یاتاقان"),
            )


def _seed_v3_defaults(conn: Any) -> None:
    for cat in TECHNICAL_CATEGORIES:
        conn.execute(
            "INSERT OR IGNORE INTO part_categories (name, description) VALUES (?, ?)",
            (cat, f"دسته‌بندی انبار قطعات {cat}"),
        )

    roles = {r["title"]: r["id"] for r in conn.execute("SELECT id, title FROM org_roles").fetchall()}
    shifts = {s["name"]: s["id"] for s in conn.execute("SELECT id, name FROM shifts").fetchall()}

    if int(conn.execute("SELECT COUNT(*) AS c FROM org_units").fetchone()["c"]) == 0:
        def add_unit(parent_id: int | None, name: str, code: str, division: str, role_title: str, desc: str, sort_order: int = 0) -> int:
            cur = conn.execute(
                """
                INSERT INTO org_units (parent_id, name, code, division, manager_role_id, description, sort_order)
                VALUES (?, ?, ?, ?, ?, ?, ?)
                """,
                (parent_id, name, code, division, roles.get(role_title), desc, sort_order),
            )
            return int(cur.lastrowid)

        top_id = add_unit(None, "مدیریت ارشد کارخانه", "ORG-TOP", "مدیریت ارشد", "مدیرعامل", "راهبری کلان مجتمع صنعتی، بودجه و هماهنگی تمام واحدها", 1)
        eng_id = add_unit(top_id, "واحد فنی و مهندسی (نت)", "ORG-ENG", "فنی و مهندسی", "مدیر فنی", "مدیریت نگهداری و تعمیرات پیشگیرانه و اضطراری", 2)
        add_unit(eng_id, "بخش مکانیک و هیدرولیک", "ORG-MEC", "مکانیک و هیدرولیک", "سرپرست بخش", "تعمیر تجهیزات دوار، سنگ‌شکن‌ها، گیربکس‌ها و مدارهای هیدرولیک", 1)
        add_unit(eng_id, "بخش برق و ابزاردقیق", "ORG-ELC", "برق و ابزاردقیق", "سرپرست بخش", "الکتروموتورها، تابلوهای قدرت، کنتاکتورها و سنسورهای کنترلی", 2)
        prd_id = add_unit(top_id, "واحد تولید و بهره‌برداری", "ORG-PRD", "تولید", "مدیر تولید", "هدایت خطوط تولید و پایش توقفات عملیاتی", 3)
        add_unit(prd_id, "خط خردایش و تغذیه", "ORG-PRD-CR", "تولید", "مسئول بخش", "اپراتورها و سرشیفت‌های خط خردایش", 1)
        add_unit(top_id, "واحد کنترل کیفی (QC)", "ORG-QC", "کنترل کیفی (QC)", "سوپروایزر", "کنترل کیفیت فرآیند، بازرسی محصول و تایید تست‌های فنی", 4)
        add_unit(top_id, "واحد توسعه و راهبری سامانه", "ORG-DEV", "فناوری و توسعه سامانه", "توسعه‌دهنده", "مدیریت زیرساخت، پایگاه‌داده و امنیت سامانه جامع PM", 5)
        add_unit(top_id, "انبار مرکزی قطعات یدکی", "ORG-INV", "انبار و تدارکات", "مسئول بخش", "نگهداری، سفارش‌گذاری و تحویل قطعات BOM", 6)

    units = {u["code"]: u["id"] for u in conn.execute("SELECT id, code FROM org_units").fetchall()}

    extra_senior = [
        ("کامران", "سهرابی", "PRS-100", roles.get("مدیرعامل"), shifts.get("روزکار اداری و فنی"), units.get("ORG-TOP"), "مدیریت کلان مجتمع صنعتی و تصویب برنامه‌های کلیدی", "09120001000"),
        ("بهرام", "نادری", "PRS-105", roles.get("مدیر تولید"), shifts.get("روزکار اداری و فنی"), units.get("ORG-PRD"), "مدیریت خطوط تولید و برنامه‌ریزی توقفات خط", "09120001005"),
    ]
    for fn, ln, pcode, rid, sid, ouid, resp, phone in extra_senior:
        conn.execute(
            """
            INSERT OR IGNORE INTO personnel
            (first_name, last_name, personnel_code, role_id, shift_id, org_unit_id, responsibilities, phone, approval_status)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'approved')
            """,
            (fn, ln, pcode, rid, sid, ouid, resp, phone),
        )

    unit_map = {
        "PRS-100": units.get("ORG-TOP"),
        "PRS-101": units.get("ORG-ENG"),
        "PRS-102": units.get("ORG-ELC"),
        "PRS-103": units.get("ORG-MEC"),
        "PRS-104": units.get("ORG-PRD-CR"),
        "PRS-105": units.get("ORG-PRD"),
    }
    for pcode, ouid in unit_map.items():
        if ouid:
            conn.execute(
                "UPDATE personnel SET org_unit_id = ? WHERE personnel_code = ? AND org_unit_id IS NULL",
                (ouid, pcode),
            )

    plant_row = conn.execute("SELECT id FROM assets_tree WHERE level = 1 ORDER BY id ASC LIMIT 1").fetchone()
    if plant_row:
        existing_root_resp = conn.execute(
            "SELECT COUNT(*) AS c FROM asset_responsibilities WHERE asset_node_id = ?",
            (plant_row["id"],),
        ).fetchone()["c"]
        if int(existing_root_resp) == 0:
            root_links = [
                ("PRS-100", "مدیرعامل کل مجتمع", "مسئولیت عالی کارخانه و تمام زیرمجموعه‌ها"),
                ("PRS-105", "مدیر تولید کارخانه", "هماهنگی تولید و برنامه‌ریزی توقفات تمام خطوط"),
                ("PRS-101", "مدیر فنی و نت کارخانه", "راهبری فنی و نگهداری پیشگیرانه تمام دارایی‌ها"),
            ]
            for pcode, rtitle, rnotes in root_links:
                prow = conn.execute("SELECT id FROM personnel WHERE personnel_code = ?", (pcode,)).fetchone()
                if prow:
                    conn.execute(
                        """
                        INSERT OR IGNORE INTO asset_responsibilities (asset_node_id, personnel_id, responsibility_title, notes)
                        VALUES (?, ?, ?, ?)
                        """,
                        (plant_row["id"], prow["id"], rtitle, rnotes),
                    )


def _seed_v4_defaults(conn: Any) -> None:
    dev_role = conn.execute("SELECT id FROM org_roles WHERE title = ?", ("توسعه‌دهنده",)).fetchone()
    it_role = conn.execute("SELECT id FROM org_roles WHERE title = ?", ("مسئول IT",)).fetchone()
    if it_role and dev_role:
        conn.execute("UPDATE personnel SET role_id = ? WHERE role_id = ?", (dev_role["id"], it_role["id"]))
        conn.execute("UPDATE org_units SET manager_role_id = ? WHERE manager_role_id = ?", (dev_role["id"], it_role["id"]))
        conn.execute("DELETE FROM org_roles WHERE id = ?", (it_role["id"],))
    elif it_role and not dev_role:
        conn.execute(
            """
            UPDATE org_roles
            SET title = 'توسعه‌دهنده',
                hierarchy_rank = 1,
                default_duties = 'توسعه‌دهنده، راهبر کل سامانه جامع PM و مدیریت کامل پایگاه‌داده'
            WHERE id = ?
            """,
            (it_role["id"],),
        )
    elif not dev_role:
        conn.execute(
            """
            INSERT INTO org_roles (title, hierarchy_rank, parent_role_id, default_duties)
            VALUES ('توسعه‌دهنده', 1, NULL, 'توسعه‌دهنده، راهبر کل سامانه جامع PM و مدیریت کامل پایگاه‌داده')
            """
        )

    conn.execute(
        "UPDATE org_units SET code = 'ORG-DEV', name = 'واحد توسعه و راهبری سامانه', division = 'فناوری و توسعه سامانه' WHERE code = 'ORG-IT'"
    )

    dev_cnt = conn.execute("SELECT COUNT(*) AS c FROM personnel WHERE is_developer = 1").fetchone()["c"]
    if int(dev_cnt) == 0:
        first_login = conn.execute(
            """
            SELECT id FROM personnel
            WHERE username IS NOT NULL AND password_hash IS NOT NULL AND is_active = 1
            ORDER BY id ASC LIMIT 1
            """
        ).fetchone()
        if first_login:
            dev_role_row = conn.execute("SELECT id FROM org_roles WHERE title = 'توسعه‌دهنده'").fetchone()
            conn.execute(
                """
                UPDATE personnel
                SET is_developer = 1,
                    role_id = COALESCE(?, role_id),
                    responsibilities = CASE WHEN responsibilities LIKE '%مسئول IT%' THEN 'حساب توسعه‌دهنده و راهبر کل سامانه جامع PM' ELSE responsibilities END
                WHERE id = ?
                """,
                (dev_role_row["id"] if dev_role_row else None, first_login["id"]),
            )

    if int(conn.execute("SELECT COUNT(*) AS c FROM shift_types").fetchone()["c"]) == 0:
        slots_3 = [
            {"slot_key": "morning", "label": "شیفت صبح", "start_time": "07:00", "end_time": "15:00"},
            {"slot_key": "afternoon", "label": "شیفت عصر", "start_time": "15:00", "end_time": "23:00"},
            {"slot_key": "night", "label": "شیفت شب", "start_time": "23:00", "end_time": "07:00"},
        ]
        cur3 = conn.execute(
            """
            INSERT INTO shift_types (name, shift_count, hours_per_shift, cycle_days, cycle_start_date, slots_json, notes)
            VALUES (?, 3, 8, 3, ?, ?, ?)
            """,
            (
                "سیستم ۳ شیفت ۸ ساعته (کدهای ۳۱ تا ۳۳)",
                "2026-12-01",
                json.dumps(slots_3, ensure_ascii=False),
                "چرخش روزانه صبح ← عصر ← شب برای سه گروه شیفتی",
            ),
        )
        st3_id = int(cur3.lastrowid)
        c3_ids: list[int] = []
        for code in ("31", "32", "33"):
            ccur = conn.execute(
                "INSERT INTO shift_codes (shift_type_id, code, label, notes) VALUES (?, ?, ?, ?)",
                (st3_id, code, f"گروه شیفت {code}", "۳ شیفت ۸ ساعته"),
            )
            c3_ids.append(int(ccur.lastrowid))
        rot3 = [
            ["morning", "afternoon", "night"],
            ["afternoon", "night", "morning"],
            ["night", "morning", "afternoon"],
        ]
        for day_idx, day_slots in enumerate(rot3):
            for code_idx, slot_key in enumerate(day_slots):
                conn.execute(
                    "INSERT INTO shift_rotation_entries (shift_type_id, day_index, shift_code_id, slot_key) VALUES (?, ?, ?, ?)",
                    (st3_id, day_idx, c3_ids[code_idx], slot_key),
                )

        slots_4 = [
            {"slot_key": "day12", "label": "شیفت روزکار (۱۲ ساعته)", "start_time": "07:00", "end_time": "19:00"},
            {"slot_key": "night12", "label": "شیفت شب‌کار (۱۲ ساعته)", "start_time": "19:00", "end_time": "07:00"},
        ]
        cur4 = conn.execute(
            """
            INSERT INTO shift_types (name, shift_count, hours_per_shift, cycle_days, cycle_start_date, slots_json, notes)
            VALUES (?, 4, 12, 4, ?, ?, ?)
            """,
            (
                "سیستم ۴ شیفت ۱۲ ساعته (کدهای ۴۱ تا ۴۴)",
                "2026-12-01",
                json.dumps(slots_4, ensure_ascii=False),
                "چرخش ۴ روزه: یک روزکار، یک شب‌کار، دو روز استراحت (آف)",
            ),
        )
        st4_id = int(cur4.lastrowid)
        c4_ids: list[int] = []
        for code in ("41", "42", "43", "44"):
            ccur = conn.execute(
                "INSERT INTO shift_codes (shift_type_id, code, label, notes) VALUES (?, ?, ?, ?)",
                (st4_id, code, f"گروه شیفت {code}", "۴ شیفت ۱۲ ساعته"),
            )
            c4_ids.append(int(ccur.lastrowid))
        rot4 = [
            ["day12", "night12", "OFF", "OFF"],
            ["night12", "OFF", "OFF", "day12"],
            ["OFF", "OFF", "day12", "night12"],
            ["OFF", "day12", "night12", "OFF"],
        ]
        for day_idx, day_slots in enumerate(rot4):
            for code_idx, slot_key in enumerate(day_slots):
                conn.execute(
                    "INSERT INTO shift_rotation_entries (shift_type_id, day_index, shift_code_id, slot_key) VALUES (?, ?, ?, ?)",
                    (st4_id, day_idx, c4_ids[code_idx], slot_key),
                )

    codes = {r["code"]: r["id"] for r in conn.execute("SELECT id, code FROM shift_codes").fetchall()}
    staff = {r["personnel_code"]: r["id"] for r in conn.execute("SELECT id, personnel_code FROM personnel").fetchall()}
    if staff.get("PRS-101") and staff.get("PRS-102"):
        conn.execute(
            "UPDATE personnel SET supervisor_id = COALESCE(supervisor_id, ?), discipline_scope = CASE WHEN discipline_scope = 'همه' THEN 'برقی,ابزاردقیق' ELSE discipline_scope END, shift_code_id = COALESCE(shift_code_id, ?) WHERE id = ?",
            (staff["PRS-101"], codes.get("31"), staff["PRS-102"]),
        )
    if staff.get("PRS-102") and staff.get("PRS-103"):
        conn.execute(
            "UPDATE personnel SET supervisor_id = COALESCE(supervisor_id, ?), discipline_scope = CASE WHEN discipline_scope = 'همه' THEN 'مکانیکی,هیدرولیک' ELSE discipline_scope END, shift_code_id = COALESCE(shift_code_id, ?) WHERE id = ?",
            (staff["PRS-101"], codes.get("41"), staff["PRS-103"]),
        )
    if staff.get("PRS-104"):
        conn.execute(
            "UPDATE personnel SET supervisor_id = COALESCE(supervisor_id, ?), hide_parts_detail = 1, shift_code_id = COALESCE(shift_code_id, ?) WHERE id = ?",
            (staff.get("PRS-105"), codes.get("32"), staff["PRS-104"]),
        )

    if int(conn.execute("SELECT COUNT(*) AS c FROM work_reports").fetchone()["c"]) == 0:
        sample_em = conn.execute("SELECT * FROM em_logs WHERE ended_at IS NOT NULL ORDER BY id ASC LIMIT 1").fetchone()
        if sample_em:
            p_id = staff.get("PRS-103")
            conn.execute(
                """
                INSERT INTO work_reports
                (personnel_id, personnel_name, asset_node_id, em_log_id, report_type, discipline, title,
                 stop_started_at, stop_ended_at, downtime_minutes, work_started_at, work_ended_at, work_hours,
                 stop_reason, action_taken, notes)
                VALUES (?, ?, ?, ?, 'EM', 'مکانیکی', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    p_id,
                    "سعید رضایی",
                    sample_em["asset_node_id"],
                    sample_em["id"],
                    sample_em["title"],
                    sample_em["started_at"],
                    sample_em["ended_at"] or "",
                    sample_em["downtime_minutes"],
                    sample_em["started_at"],
                    sample_em["ended_at"] or "",
                    round((sample_em["downtime_minutes"] or 90) / 60.0, 2),
                    sample_em["root_cause"] or "",
                    sample_em["action_taken"] or "",
                    "ثبت نمونه از چرخه رفع خرابی و پایان توقف",
                ),
            )


def _seed_v41_defaults(conn: Any) -> None:
    """Seed user-configurable Asset Level Definitions and default role RBAC templates."""
    if int(conn.execute("SELECT COUNT(*) AS c FROM asset_level_definitions").fetchone()["c"]) == 0:
        for item in DEFAULT_ASSET_LEVEL_DEFINITIONS:
            conn.execute(
                """
                INSERT OR IGNORE INTO asset_level_definitions
                (level_number, name_fa, name_en, code_prefix, is_workshop, description)
                VALUES (?, ?, ?, ?, ?, ?)
                """,
                (
                    int(item["level_number"]),
                    str(item["name_fa"]),
                    str(item["name_en"]),
                    str(item["code_prefix"]),
                    int(item["is_workshop"]),
                    str(item["description"]),
                ),
            )

    # Seed role-level default granular permissions if empty ('{}')
    all_mod_keys = [m["key"] for m in ALL_PERMISSION_MODULES]
    role_defaults: dict[str, dict[str, Any]] = {
        "توسعه‌دهنده": {
            "modules": all_mod_keys,
            "is_admin": True,
            "can_edit": True,
            "can_delete": True,
            "actions": {k: {"view": True, "create": True, "edit": True, "delete": True, "export": True, "import": True, "approve": True} for k in all_mod_keys},
        },
        "مدیرعامل": {
            "modules": all_mod_keys,
            "is_admin": True,
            "can_edit": True,
            "can_delete": True,
            "actions": {k: {"view": True, "create": True, "edit": True, "delete": True, "export": True, "import": True, "approve": True} for k in all_mod_keys},
        },
        "مدیر تولید": {
            "modules": all_mod_keys,
            "is_admin": True,
            "can_edit": True,
            "can_delete": True,
            "actions": {k: {"view": True, "create": True, "edit": True, "delete": True, "export": True, "import": True, "approve": True} for k in all_mod_keys},
        },
        "مدیر فنی": {
            "modules": all_mod_keys,
            "is_admin": True,
            "can_edit": True,
            "can_delete": True,
            "actions": {k: {"view": True, "create": True, "edit": True, "delete": True, "export": True, "import": True, "approve": True} for k in all_mod_keys},
        },
        "سوپروایزر": {
            "modules": [k for k in all_mod_keys if k != "integrations"],
            "is_admin": False,
            "can_edit": True,
            "can_delete": False,
            "actions": {k: {"view": True, "create": True, "edit": True, "delete": False, "export": True, "import": False, "approve": True} for k in all_mod_keys if k != "integrations"},
        },
        "سرپرست بخش": {
            "modules": [k for k in all_mod_keys if k != "integrations"],
            "is_admin": False,
            "can_edit": True,
            "can_delete": False,
            "actions": {k: {"view": True, "create": True, "edit": True, "delete": False, "export": True, "import": False, "approve": False} for k in all_mod_keys if k != "integrations"},
        },
        "مسئول بخش": {
            "modules": [k for k in all_mod_keys if k not in ("integrations", "personnel_org")],
            "is_admin": False,
            "can_edit": True,
            "can_delete": False,
            "actions": {k: {"view": True, "create": True, "edit": True, "delete": False, "export": True, "import": False, "approve": False} for k in all_mod_keys if k not in ("integrations", "personnel_org")},
        },
        "تکنسین": {
            "modules": ["main", "assets_tree", "bom_extractor", "work_orders", "spare_parts", "em_logs", "work_reports", "guide", "versions_changelog"],
            "is_admin": False,
            "can_edit": True,
            "can_delete": False,
            "actions": {k: {"view": True, "create": True, "edit": True, "delete": False, "export": False, "import": False, "approve": False} for k in ["main", "assets_tree", "bom_extractor", "work_orders", "spare_parts", "em_logs", "work_reports", "guide", "versions_changelog"]},
        },
        "اپراتور": {
            "modules": ["main", "assets_tree", "work_orders", "em_logs", "work_reports", "guide", "versions_changelog"],
            "is_admin": False,
            "can_edit": True,
            "can_delete": False,
            "actions": {k: {"view": True, "create": k in ("em_logs", "work_reports"), "edit": k == "work_reports", "delete": False, "export": False, "import": False, "approve": False} for k in ["main", "assets_tree", "work_orders", "em_logs", "work_reports", "guide", "versions_changelog"]},
        },
    }
    for rtitle, rperms in role_defaults.items():
        conn.execute(
            """
            UPDATE org_roles
            SET default_permissions_json = ?
            WHERE title = ? AND (default_permissions_json IS NULL OR default_permissions_json = '' OR default_permissions_json = '{}')
            """,
            (json.dumps(rperms, ensure_ascii=False), rtitle),
        )


def _seed_v42_defaults(conn: Any) -> None:
    """Ensure personal_events module is enabled in existing role defaults and approved user permissions."""
    role_rows = conn.execute("SELECT id, title, hierarchy_rank, default_permissions_json FROM org_roles").fetchall()
    for rr in role_rows:
        try:
            perms = json.loads(rr["default_permissions_json"] or "{}")
        except Exception:
            perms = {}
        if not isinstance(perms, dict) or not perms:
            continue
        mods = list(perms.get("modules") or [])
        actions = dict(perms.get("actions") or {})
        changed = False
        if "personal_events" not in mods:
            if "main" in mods:
                idx = mods.index("main") + 1
                mods.insert(idx, "personal_events")
            else:
                mods.append("personal_events")
            changed = True
        if "personal_events" not in actions:
            can_approve = bool(perms.get("is_admin") or int(rr["hierarchy_rank"] or 9) <= 3)
            actions["personal_events"] = {
                "view": True,
                "create": True,
                "edit": True,
                "delete": bool(perms.get("is_admin")),
                "export": True,
                "import": False,
                "approve": can_approve,
            }
            changed = True
        if changed:
            perms["modules"] = mods
            perms["actions"] = actions
            conn.execute(
                "UPDATE org_roles SET default_permissions_json = ? WHERE id = ?",
                (json.dumps(perms, ensure_ascii=False), rr["id"]),
            )

    staff_rows = conn.execute(
        """
        SELECT p.id, p.is_developer, p.permissions_json, COALESCE(r.hierarchy_rank, 9) AS hierarchy_rank
        FROM personnel p
        LEFT JOIN org_roles r ON r.id = p.role_id
        WHERE p.permissions_json IS NOT NULL AND p.permissions_json != '' AND p.permissions_json != '{}'
        """
    ).fetchall()
    for sr in staff_rows:
        try:
            perms = json.loads(sr["permissions_json"] or "{}")
        except Exception:
            continue
        if not isinstance(perms, dict) or not perms:
            continue
        mods = list(perms.get("modules") or [])
        actions = dict(perms.get("actions") or {})
        changed = False
        if "personal_events" not in mods:
            if "main" in mods:
                mods.insert(mods.index("main") + 1, "personal_events")
            else:
                mods.append("personal_events")
            changed = True
        if "personal_events" not in actions:
            can_approve = bool(sr["is_developer"] or perms.get("is_admin") or int(sr["hierarchy_rank"] or 9) <= 3)
            actions["personal_events"] = {
                "view": True,
                "create": True,
                "edit": True,
                "delete": bool(sr["is_developer"] or perms.get("is_admin")),
                "export": True,
                "import": False,
                "approve": can_approve,
            }
            changed = True
        if changed:
            perms["modules"] = mods
            perms["actions"] = actions
            conn.execute(
                "UPDATE personnel SET permissions_json = ? WHERE id = ?",
                (json.dumps(perms, ensure_ascii=False), sr["id"]),
            )

    # Backfill responsibility_role cleanly if empty
    conn.execute(
        """
        UPDATE asset_responsibilities
        SET responsibility_role = CASE
            WHEN responsibility_title LIKE '%پشتیبان%' THEN 'backup'
            WHEN responsibility_title LIKE '%بازرس%' OR responsibility_title LIKE '%کیفی%' THEN 'inspector'
            WHEN responsibility_title LIKE '%اپراتور%' THEN 'operator'
            WHEN responsibility_title LIKE '%فنی%' THEN 'technical'
            ELSE 'primary'
        END
        WHERE responsibility_role IS NULL OR responsibility_role = ''
        """
    )


def _seed_initial_data(conn: Any) -> None:
    def add_node(
        parent_id: int | None,
        level: int,
        level_label: str,
        name: str,
        code: str,
        category: str = "عمومی",
        equipment_type: str = "تجهیز عمومی",
        status: str = "operational",
        manufacturer: str = "",
        model_no: str = "",
        qty: float = 1,
        unit: str = "دستگاه",
        specs: str = "",
    ) -> int:
        cur = conn.execute(
            """
            INSERT INTO assets_tree
            (parent_id, level, level_label, name, code, category, equipment_type, status, manufacturer, model_no, quantity_in_parent, unit, specs)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (parent_id, level, level_label, name, code, category, equipment_type, status, manufacturer, model_no, qty, unit, specs),
        )
        return int(cur.lastrowid)

    plant_id = add_node(None, 1, "کارخانه", "مجتمع صنعتی و فرآوری البرز", "PLT-01", "عمومی", "تجهیز عمومی", "operational", "البرز صنعت", "Site-A", 1, "واحد", "ظرفیت اسمی ۳۲۰۰ تن در روز")
    dept_prep = add_node(plant_id, 2, "واحد عملیاتی", "تهیه بدنه و خردایش", "DEP-01", "مکانیکی", "تجهیز عمومی", "operational", "", "", 1, "واحد", "خط تغذیه و سنگ‌شکنی اولیه")
    dept_kiln = add_node(plant_id, 2, "واحد عملیاتی", "خط پخت و آسیاب مواد", "DEP-02", "عمومی", "تجهیز عمومی", "maintenance_due", "", "", 1, "واحد", "واحد کوره دوار و آسیاب گلوله‌ای")

    crusher = add_node(dept_prep, 3, "دستگاه / ماشین", "سنگ‌شکن فکی اولیه", "MCH-101", "مکانیکی", "سنگ‌شکن", "operational", "Metso", "C120", 1, "دستگاه", "دهانه تغذیه ۱۲۰۰×۸۷۰ میلی‌متر")
    ball_mill = add_node(dept_kiln, 3, "دستگاه / ماشین", "آسیاب گلوله‌ای شماره ۱", "MCH-201", "مکانیکی", "تجهیز عمومی", "maintenance_due", "FLSmidth", "BM-450", 1, "دستگاه", "توان مصرفی ۶۵۰ کیلووات")

    feeder = add_node(crusher, 4, "خط / ایستگاه", "فیدر شاتونی تغذیه", "CMP-101-A", "مکانیکی", "فیدر", "operational", "Metso", "VF-50", 1, "مجموعه", "ظرفیت ۴۰۰ تن بر ساعت")
    jaw_assy = add_node(crusher, 4, "خط / ایستگاه", "مجموعه فک متحرک و شفت لنگر", "CMP-101-B", "مکانیکی", "سنگ‌شکن", "operational", "Metso", "JAW-120", 1, "مجموعه", "شفت فولادی فورج آلیاژی")
    mill_drive = add_node(ball_mill, 4, "خط / ایستگاه", "مجموعه محرک و گیربکس اصلی", "CMP-201-A", "مکانیکی", "گیربکس", "maintenance_due", "Flender", "G-450", 1, "مجموعه", "نسبت تبدیل ۱:۲۴ با سیستم روغن‌کاری اجباری")

    crusher_motor = add_node(jaw_assy, 5, "تجهیز / موتور", "الکتروموتور اصلی ۲۰۰ کیلووات", "EQP-101-M1", "برقی", "موتور", "operational", "Siemens", "1LA8-315", 1, "دستگاه", "۳۸۰/۶۶۰ ولت، ۱۴۸۰ دور بر دقیقه")
    feeder_conveyor = add_node(feeder, 5, "تجهیز / موتور", "نوار نقاله تغذیه ۲۴ متری", "EQP-101-C1", "مکانیکی", "نوار نقاله", "operational", "Rulmeca", "CV-800", 1, "دستگاه", "عرض تسمه ۸۰۰ میلی‌متر")
    hyd_unit = add_node(jaw_assy, 5, "تجهیز / موتور", "یونیت هیدرولیک تنظیم دهانه", "EQP-101-H1", "هیدرولیک", "یونیت هیدرولیک", "operational", "Bosch Rexroth", "HYD-45", 1, "دستگاه", "فشار کاری ۲۱۰ بار")
    lube_pump = add_node(mill_drive, 5, "تجهیز / موتور", "پمپ روانکاری گیربکس", "EQP-201-L1", "تأسیسات و روانکاری", "پمپ", "breakdown", "SKF", "LUB-32", 1, "دستگاه", "دبی ۴۵ لیتر بر دقیقه")

    p1 = add_node(crusher_motor, 6, "قطعه / زیرمجموعه", "بلبرینگ بشکه‌ای شفت موتور", "PRT-BRG-22228", "مکانیکی", "بلبرینگ و یاتاقان", "operational", "SKF", "22228 CC/W33", 2, "عدد", "قطر داخلی ۱۴۰ میلی‌متر")
    p2 = add_node(crusher_motor, 6, "قطعه / زیرمجموعه", "کنتاکتور قدرت ۴۰۰ آمپر", "PRT-ELC-LC1F400", "برقی", "کنتاکتور", "operational", "Schneider", "LC1F400", 1, "عدد", "بوبین ۲۲۰ ولت AC")
    p3 = add_node(crusher_motor, 6, "قطعه / زیرمجموعه", "سنسور ارتعاش و دما PT100", "PRT-INS-VIB04", "ابزاردقیق", "سنسور و ابزاردقیق", "operational", "IFM", "VTV122", 2, "عدد", "خروجی ۴ تا ۲۰ میلی‌آمپر")
    p4 = add_node(feeder_conveyor, 6, "قطعه / زیرمجموعه", "تسمه نقاله لاستیکی ۵ لایه", "PRT-BELT-EP400", "مکانیکی", "نوار نقاله", "operational", "ContiTech", "EP400/4", 48, "متر", "ضخامت رویه ۶+۲ میلی‌متر مقاوم سایش")
    p5 = add_node(feeder_conveyor, 6, "قطعه / زیرمجموعه", "رولیک رفت ضربه‌گیر", "PRT-RLR-89", "مکانیکی", "نوار نقاله", "operational", "Rulmeca", "PSV-89-950", 16, "عدد", "قطر ۸۹ میلی‌متر با رینگ لاستیکی")
    p6 = add_node(hyd_unit, 6, "قطعه / زیرمجموعه", "شیر کنترل فشار هیدرولیک", "PRT-HYD-DBW20", "هیدرولیک", "یونیت هیدرولیک", "operational", "Rexroth", "DBW20B2", 1, "عدد", "حداکثر فشار ۳۱۵ بار")
    p7 = add_node(hyd_unit, 6, "قطعه / زیرمجموعه", "فیلتر برگشت روغن ۱۰ میکرون", "PRT-HYD-FLT10", "تأسیسات و روانکاری", "یونیت هیدرولیک", "maintenance_due", "Hydac", "0240R010BN", 2, "عدد", "فیلتراسیون دقیق خط برگشت")
    p8 = add_node(lube_pump, 6, "قطعه / زیرمجموعه", "سیل مکانیکی شفت پمپ روغن", "PRT-MEC-SL35", "مکانیکی", "پمپ", "breakdown", "Burgmann", "MG1-35", 1, "عدد", "مقاوم در برابر روغن صنعتی تا ۱۵۰ درجه")

    parts_seed = [
        (p1, "SP-22228", "بلبرینگ بشکه‌ای SKF 22228", "مکانیکی", "عدد", 4, 2, "راهرو A - قفسه ۳", 18500000, "مخصوص الکتروموتور اصلی سنگ‌شکن"),
        (p2, "SP-LC1F400", "کنتاکتور قدرت ۴۰۰ آمپر اشنایدر", "برقی", "عدد", 2, 1, "انبار برق - ردیف ۲", 24000000, "تابلو قدرت سنگ‌شکن"),
        (p3, "SP-VIB04", "سنسور ارتعاش IFM VTV122", "ابزاردقیق", "عدد", 1, 2, "انبار ابزاردقیق - کشو ۵", 9800000, "کمتر از نقطه سفارش - نیاز به خرید"),
        (p4, "SP-EP400", "تسمه نقاله EP400 عرض ۸۰۰", "مکانیکی", "متر", 60, 25, "محوطه انبار تسمه", 2100000, "هر رول ۶۰ متر"),
        (p5, "SP-RLR89", "رولیک ضربه‌گیر ۸۹ میلی‌متر", "مکانیکی", "عدد", 12, 8, "راهرو B - پالت ۴", 1450000, ""),
        (p6, "SP-DBW20", "شیر کنترل فشار Rexroth DBW20", "هیدرولیک", "عدد", 1, 1, "کابینت هیدرولیک", 31000000, ""),
        (p7, "SP-FLT10", "المنت فیلتر هیدرولیک Hydac 10µ", "تأسیسات و روانکاری", "عدد", 1, 4, "راهرو C - قفسه ۱", 3400000, "هشدار کسری موجودی"),
        (p8, "SP-SL35", "سیل مکانیکی پمپ روانکاری MG1-35", "مکانیکی", "عدد", 0, 2, "راهرو A - کشو ۷", 4200000, "موجودی صفر - مصرف‌شده در توقف اخیر"),
    ]
    part_ids: list[int] = []
    for item in parts_seed:
        cur = conn.execute(
            """
            INSERT INTO spare_parts
            (asset_node_id, part_code, name, category, unit, quantity, min_stock, location, unit_cost, notes)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            item,
        )
        part_ids.append(int(cur.lastrowid))

    pm1_cur = conn.execute(
        """
        INSERT INTO pm_schedules
        (asset_node_id, title, frequency_type, interval_value, checklist_items, estimated_minutes, assigned_to, next_due_date, is_active)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
        """,
        (
            crusher_motor,
            "بازرسی دوره‌ای ارتعاش، دما و گریس‌کاری الکتروموتور اصلی",
            "weekly",
            1,
            json.dumps(["اندازه‌گیری ارتعاش یاتاقان‌ها", "بررسی دمای سیم‌پیچ", "کنترل سفتی اتصالات تابلو", "تزریق گریس استاندارد"], ensure_ascii=False),
            90,
            "مهدی کریمی",
            "2026-12-28",
            1,
        ),
    )
    pm1_id = int(pm1_cur.lastrowid)

    pm2_cur = conn.execute(
        """
        INSERT INTO pm_schedules
        (asset_node_id, title, frequency_type, interval_value, checklist_items, estimated_minutes, assigned_to, next_due_date, is_active)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
        """,
        (
            hyd_unit,
            "تعویض فیلتر برگشت و تست فشار یونیت هیدرولیک",
            "monthly",
            1,
            json.dumps(["بررسی سطح و ویسکوزیته روغن", "تعویض المنت فیلتر ۱۰ میکرون", "تست فشار شیر اطمینان ۲۱۰ بار"], ensure_ascii=False),
            120,
            "سعید رضایی",
            "2026-12-26",
            1,
        ),
    )
    pm2_id = int(pm2_cur.lastrowid)

    conn.execute(
        """
        INSERT INTO work_orders
        (wo_number, asset_node_id, pm_schedule_id, wo_type, discipline, title, description, priority, status, assigned_to, due_date, completed_at, consumed_parts)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        """,
        (
            "WO-1405-001",
            crusher_motor,
            pm1_id,
            "PM",
            "برقی",
            "سرویس هفتگی و پایش ارتعاش الکتروموتور سنگ‌شکن",
            "انجام کامل چک‌لیست هفتگی و کنترل دمای بلبرینگ‌ها.",
            "medium",
            "completed",
            "مهدی کریمی",
            "2026-12-20",
            "2026-12-20 14:30:00",
            json.dumps([], ensure_ascii=False),
        ),
    )

    conn.execute(
        """
        INSERT INTO work_orders
        (wo_number, asset_node_id, pm_schedule_id, wo_type, discipline, title, description, priority, status, assigned_to, due_date, completed_at, consumed_parts)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        """,
        (
            "WO-1405-002",
            hyd_unit,
            pm2_id,
            "PM",
            "هیدرولیک",
            "سرویس ماهانه و تعویض فیلتر خط برگشت هیدرولیک",
            "افت فشار جزئی در مدار گزارش شده؛ تعویض فیلتر الزامی است.",
            "high",
            "in_progress",
            "سعید رضایی",
            "2026-12-26",
            None,
            json.dumps([{"part_id": part_ids[6], "part_code": "SP-FLT10", "part_name": "المنت فیلتر هیدرولیک Hydac 10µ", "qty": 1}], ensure_ascii=False),
        ),
    )

    wo_em_cur = conn.execute(
        """
        INSERT INTO work_orders
        (wo_number, asset_node_id, pm_schedule_id, wo_type, discipline, title, description, priority, status, assigned_to, due_date, completed_at, consumed_parts)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        """,
        (
            "WO-1405-003",
            lube_pump,
            None,
            "EM",
            "مکانیکی",
            "تعویض فوری سیل مکانیکی پمپ روانکاری گیربکس آسیاب",
            "نشتی شدید روغن از شفت پمپ اصلی باعث تریپ فشار سیستم روانکاری شد.",
            "critical",
            "open",
            "تیم اضطراری شیفت",
            "2026-12-24",
            None,
            json.dumps([{"part_id": part_ids[7], "part_code": "SP-SL35", "part_name": "سیل مکانیکی پمپ روانکاری MG1-35", "qty": 1}], ensure_ascii=False),
        ),
    )
    wo_em_id = int(wo_em_cur.lastrowid)

    conn.execute(
        """
        INSERT INTO em_logs
        (asset_node_id, work_order_id, title, disciplines_json, failure_mode, root_cause, action_taken, started_at, ended_at, downtime_minutes, work_hours, reported_by)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        """,
        (
            feeder_conveyor,
            None,
            "پارگی عرضی لبه تسمه نقاله تغذیه",
            json.dumps(["مکانیکی"], ensure_ascii=False),
            "آسیب مکانیکی بر اثر گیرکردن سنگ درشت",
            "جابجایی شوت تغذیه و برخورد قطعه تیز به لبه تسمه",
            "آپارات سرد موقت و تعویض ۲ رولیک ضربه‌گیر آسیب‌دیده",
            "2026-12-10 08:15:00",
            "2026-12-10 10:45:00",
            150,
            2.5,
            "علی محمدی",
        ),
    )

    conn.execute(
        """
        INSERT INTO em_logs
        (asset_node_id, work_order_id, title, disciplines_json, failure_mode, root_cause, action_taken, started_at, ended_at, downtime_minutes, work_hours, reported_by)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        """,
        (
            crusher_motor,
            None,
            "تریپ رله حرارتی الکتروموتور اصلی",
            json.dumps(["برقی"], ensure_ascii=False),
            "افزایش جریان لحظه‌ای در بار سنگین",
            "شل شدن اتصال ترمینال فاز R و گرم شدن کنتاکت",
            "سفت‌کاری ترمینال‌ها، تست عایق و راه‌اندازی مجدد",
            "2026-12-17 13:00:00",
            "2026-12-17 14:15:00",
            75,
            1.25,
            "علی محمدی",
        ),
    )

    em3_cur = conn.execute(
        """
        INSERT INTO em_logs
        (asset_node_id, work_order_id, title, disciplines_json, failure_mode, root_cause, action_taken, started_at, ended_at, downtime_minutes, work_hours, reported_by)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        """,
        (
            lube_pump,
            wo_em_id,
            "نشتی شدید سیل مکانیکی پمپ روانکاری گیربکس",
            json.dumps(["مکانیکی", "تأسیسات و روانکاری"], ensure_ascii=False),
            "افت فشار روغن گیربکس زیر ۱.۲ بار",
            "فرسودگی اورینگ و سطح سرامیکی سیل مکانیکی بر اثر ذرات ساینده",
            "دستور کار اضطراری صادر شد و قطعه در انتظار تامین است",
            "2026-12-24 06:30:00",
            None,
            95,
            0,
            "علی محمدی",
        ),
    )
    conn.execute("UPDATE work_orders SET em_log_id = ? WHERE id = ?", (int(em3_cur.lastrowid), wo_em_id))
