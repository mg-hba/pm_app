#!/usr/bin/env python3
"""
CLI Tool: Zero-Loss SQLite -> PostgreSQL Data Migration.
Copies all PM tables, tree hierarchy, personnel, shifts, work orders, EM breakdowns,
and reports from a SQLite .db file into configured PostgreSQL while syncing serial sequences.
"""

from __future__ import annotations

import argparse
import sys
from pathlib import Path

BASE_DIR = Path(__file__).resolve().parent.parent
if str(BASE_DIR) not in sys.path:
    sys.path.insert(0, str(BASE_DIR))

from db_manager.connection import _try_connect_postgres, get_db_path  # noqa: E402
from db_manager.migrate_pg import migrate_sqlite_to_postgres  # noqa: E402


def main() -> int:
    parser = argparse.ArgumentParser(description="Migrate PM SQLite .db to PostgreSQL without data loss.")
    parser.add_argument("--source", type=Path, default=get_db_path(), help="Source SQLite .db path")
    parser.add_argument("--force", action="store_true", help="Migrate even if PostgreSQL already has rows (skips conflicts)")
    args = parser.parse_args()

    pg_conn = _try_connect_postgres()
    if pg_conn is None:
        print("[ERROR] PostgreSQL is not configured or unreachable via SQL_HOST / SQL_USER / SQL_DB_NAME.", file=sys.stderr)
        return 1

    try:
        pg_conn.begin()
        counts = migrate_sqlite_to_postgres(args.source, pg_conn, only_if_empty=not args.force)
        print(f"[PM Migrate PG] Migrated from {args.source}: {counts}")
    finally:
        pg_conn.close()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
