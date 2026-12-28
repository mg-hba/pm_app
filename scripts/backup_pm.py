#!/usr/bin/env python3
"""
Automated Backup Script for Comprehensive PM System (v0.0.0.4.1).
Creates a compressed .tar.gz archive in ../pm_backups/ containing:
  - Full database JSON & SQL snapshot (works on both PostgreSQL and SQLite)
  - Binary SQLite snapshot (when SQLite is active or exists)
  - External attachments directory (../storage/uploads)
Supports retention cleanup via --keep-days (default: 14).

Usage:
  python3 scripts/backup_pm.py
  python3 scripts/backup_pm.py --keep-days 30
"""

from __future__ import annotations

import argparse
import io
import json
import sys
import tarfile
import time
from datetime import datetime, timezone
from pathlib import Path

BASE_DIR = Path(__file__).resolve().parent.parent
if str(BASE_DIR) not in sys.path:
    sys.path.insert(0, str(BASE_DIR))

import config  # noqa: E402
from db_manager.backup_repo import BackupRepository  # noqa: E402
from db_manager.connection import get_backend_info, get_db_path  # noqa: E402


def create_full_backup(keep_days: int = 14) -> Path:
    config.BACKUPS_DIR.mkdir(parents=True, exist_ok=True)
    stamp = datetime.now(timezone.utc).strftime("%Y%m%d_%H%M%S_UTC")
    archive_path = config.BACKUPS_DIR / f"pm_backup_v{config.APP_VERSION}_{stamp}.tar.gz"

    info = get_backend_info()
    _, _, json_bytes = BackupRepository.export_full("json")
    _, _, sql_bytes = BackupRepository.export_full("sql")

    with tarfile.open(archive_path, "w:gz") as tar:
        meta_bytes = json.dumps(
            {
                "app_version": config.APP_VERSION,
                "created_at_utc": stamp,
                "backend_info": info,
            },
            ensure_ascii=False,
            indent=2,
        ).encode("utf-8")

        for fname, data in (
            ("manifest.json", meta_bytes),
            ("database_snapshot.json", json_bytes),
            ("database_snapshot.sql", sql_bytes),
        ):
            ti = tarfile.TarInfo(name=fname)
            ti.size = len(data)
            ti.mtime = int(time.time())
            tar.addfile(ti, io.BytesIO(data))

        sqlite_path = get_db_path()
        if sqlite_path.exists():
            db_bytes = BackupRepository.export_full_sqlite_bytes()
            ti_db = tarfile.TarInfo(name="pm_system.db")
            ti_db.size = len(db_bytes)
            ti_db.mtime = int(time.time())
            tar.addfile(ti_db, io.BytesIO(db_bytes))

        if config.UPLOADS_DIR.exists():
            tar.add(str(config.UPLOADS_DIR), arcname="uploads")

    if keep_days > 0:
        cutoff = time.time() - (keep_days * 86400)
        for old_file in config.BACKUPS_DIR.glob("pm_backup_*.tar.gz"):
            try:
                if old_file != archive_path and old_file.stat().st_mtime < cutoff:
                    old_file.unlink(missing_ok=True)
            except OSError:
                pass

    return archive_path


def main() -> int:
    parser = argparse.ArgumentParser(description="Create full PM database & attachments backup archive.")
    parser.add_argument("--keep-days", type=int, default=14, help="Prune older backup archives after N days (0 to disable).")
    args = parser.parse_args()
    out = create_full_backup(keep_days=args.keep_days)
    print(f"[PM Backup] Created: {out} ({out.stat().st_size} bytes)")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
