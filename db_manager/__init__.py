"""Database manager package for SQLite operations."""

from .connection import get_connection, init_database, reset_init_state
from .assets_repo import AssetsRepository
from .inventory_repo import InventoryRepository
from .maintenance_repo import MaintenanceRepository
from .personnel_repo import PersonnelRepository
from .backup_repo import BackupRepository
from .shift_engine import ShiftEngine

__all__ = [
    "get_connection",
    "init_database",
    "reset_init_state",
    "AssetsRepository",
    "InventoryRepository",
    "MaintenanceRepository",
    "PersonnelRepository",
    "BackupRepository",
    "ShiftEngine",
]
