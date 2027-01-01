#!/usr/bin/env python3
"""
Automated Restore Script for Comprehensive PM System (v0.0.0.5.1).
Restores a .tar.gz backup created by scripts/backup_pm.py into the active database
(PostgreSQL or SQLite) and restores ../storage/uploads files.

Usage:
  python3 scripts/restore_pm.py ../pm_backups/pm_backup_v0.0.0.5.1_....tar.gz
"""

from __future__ import annotations

import argparse
import sys
import tarfile
from pathlib import Path

BASE_DIR = Path(__file__).resolve().parent.parent
if str(BASE_DIR) not in sys.path:
    sys.path.insert(0, str(BASE_DIR))

import config  # noqa: E402
from db_manager.backup_repo import BackupRepository  # noqa: E402


def restore_backup_archive(archive_path: Path) -> dict[str, object]:
    if not archive_path.is_file():
        raise FileNotFoundError(f"Backup archive not found: {archive_path}")

    with tarfile.open(archive_path, "r:gz") as tar:
        names = set(tar.getnames())
        if "database_snapshot.json" in names:
            member = tar.extractfile("database_snapshot.json")
            assert member is not None
            res = BackupRepository.import_full(member.read(), fmt="json")
        elif "pm_system.db" in names:
            member = tar.extractfile("pm_system.db")
            assert member is not None
            res = BackupRepository.import_full(member.read(), fmt="db")
        else:
            raise ValueError("Archive does not contain a valid PM database snapshot.")

        config.UPLOADS_DIR.mkdir(parents=True, exist_ok=True)
        for m in tar.getmembers():
            if m.name.startswith("uploads/") and m.isfile():
                rel = m.name[len("uploads/"):]
                dest = (config.UPLOADS_DIR / rel).resolve()
                if str(dest).startswith(str(config.UPLOADS_DIR.resolve())):
                    dest.parent.mkdir(parents=True, exist_ok=True)
                    src_f = tar.extractfile(m)
                    if src_f is not None:
                        dest.write_bytes(src_f.read())
    return res


def main() -> int:
    parser = argparse.ArgumentParser(description="Restore PM backup archive.")
    parser.add_argument("archive", type=Path, help="Path to .tar.gz backup file")
    args = parser.parse_args()
    result = restore_backup_archive(args.archive)
    print("[PM Restore] Success:", result)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
