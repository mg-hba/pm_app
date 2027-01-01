"""Database manager package supporting PostgreSQL primary + Android offline SQLite fallback."""

from .connection import get_backend_info, get_connection, get_connection_raw, get_db_path, init_database, reset_init_state
from .assets_repo import AssetsRepository
from .inventory_repo import InventoryRepository
from .maintenance_repo import MaintenanceRepository
from .personnel_repo import PersonnelRepository
from .overtime_repo import OvertimeRepository
from .backup_repo import BackupRepository
from .shift_engine import ShiftEngine
from .storage_repo import StorageRepository
from .integrations_repo import IntegrationsRepository
from .warehouse_repo import WarehouseRepository
from .admin_affairs_repo import AdminAffairsRepository
from .archive_repo import ArchiveRepository
from .forensic_logger import install_global_crash_hooks, log_event
from .plugins import emit_event, register_hook

__all__ = [
    "get_connection",
    "get_connection_raw",
    "get_backend_info",
    "get_db_path",
    "init_database",
    "reset_init_state",
    "AssetsRepository",
    "InventoryRepository",
    "MaintenanceRepository",
    "PersonnelRepository",
    "OvertimeRepository",
    "BackupRepository",
    "ShiftEngine",
    "StorageRepository",
    "IntegrationsRepository",
    "WarehouseRepository",
    "AdminAffairsRepository",
    "ArchiveRepository",
    "install_global_crash_hooks",
    "log_event",
    "emit_event",
    "register_hook",
]
