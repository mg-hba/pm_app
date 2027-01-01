"""
Centralized configuration module for the Comprehensive PM (CMMS) System v0.0.0.5.1.
Supports:
  - Server/Cloud PostgreSQL primary runtime (structured SQL_* / PG_* params)
  - Automatic Android (Pydroid 3 / Termux) offline SQLite fallback
  - External disk storage for uploads, logs, and automated backups (outside code directory)
  - Customizable asset level definitions, i18n, timezone, and measurement defaults
"""

from __future__ import annotations

import os
import secrets
from pathlib import Path

APP_NAME = "سامانه جامع نگهداری و تعمیرات پیشگیرانه (PM)"
APP_NAME_EN = "Comprehensive CMMS & Preventive Maintenance System"
APP_VERSION = "0.0.0.5.1"
RELEASE_DATE = "2027-01-01"
SESSION_DAYS_DEFAULT = 7
SESSION_DAYS_REMEMBER = 30

BASE_DIR = Path(__file__).resolve().parent
SCHEMA_PATH = BASE_DIR / "database" / "schema.sql"
LEGACY_DATABASE_PATH = BASE_DIR / "database" / "pm_system.db"
DOCS_DIR = BASE_DIR / "docs"
DIST_DIR = BASE_DIR / "dist"


def _resolve_external_dir(env_key: str, preferred_name: str, home_fallback_name: str) -> Path:
    env_val = os.environ.get(env_key)
    if env_val:
        return Path(env_val)
    preferred = BASE_DIR.parent / preferred_name
    if (preferred.exists() and os.access(preferred, os.W_OK)) or os.access(BASE_DIR.parent, os.W_OK):
        return preferred
    home_dir = Path.home()
    if os.access(home_dir, os.W_OK):
        return home_dir / home_fallback_name
    return BASE_DIR / preferred_name


# All runtime persistent artifacts (DB, attachments, logs, backups) live OUTSIDE BASE_DIR by default
DATABASE_DIR = _resolve_external_dir("PM_DATABASE_DIR", "database", "pm_database")
DATABASE_PATH = Path(os.environ.get("PM_DATABASE_PATH", str(DATABASE_DIR / "pm_system.db")))
STORAGE_DIR = _resolve_external_dir("PM_STORAGE_DIR", "storage", "pm_storage")
UPLOADS_DIR = STORAGE_DIR / "uploads"
LOGS_DIR = _resolve_external_dir("PM_LOGS_DIR", "pm_logs", "pm_logs")
BACKUPS_DIR = _resolve_external_dir("PM_BACKUPS_DIR", "pm_backups", "pm_backups")

# Object Storage (Disk primary + optional S3-compatible endpoint)
STORAGE_BACKEND = os.environ.get("PM_STORAGE_BACKEND", "disk").lower()  # "disk" | "s3"
S3_BUCKET = os.environ.get("PM_S3_BUCKET", "")
S3_ENDPOINT = os.environ.get("PM_S3_ENDPOINT", "")
S3_REGION = os.environ.get("PM_S3_REGION", "us-east-1")
S3_ACCESS_KEY = os.environ.get("PM_S3_ACCESS_KEY", "")
S3_SECRET_KEY = os.environ.get("PM_S3_SECRET_KEY", "")

DEFAULT_HOST = os.environ.get("PM_HOST", "0.0.0.0")
DEFAULT_PORT = int(os.environ.get("PM_PORT", "5055"))

SESSION_SIGNING_SECRET: bytes = (
    os.environ["PM_SESSION_SECRET"].encode("utf-8")
    if os.environ.get("PM_SESSION_SECRET")
    else secrets.token_bytes(32)
)

DEFAULT_TIMEZONE = os.environ.get("PM_TIMEZONE", "Asia/Tehran")
DEFAULT_LANG = os.environ.get("PM_DEFAULT_LANG", "fa")

# Default user-editable asset level table (users can rename, add, or reorder levels anytime)
DEFAULT_ASSET_LEVEL_DEFINITIONS: list[dict[str, object]] = [
    {"level_number": 1, "name_fa": "کارخانه", "name_en": "Plant", "code_prefix": "PLT", "is_workshop": 0, "description": "ریشه اصلی کارخانه / سایت صنعتی"},
    {"level_number": 2, "name_fa": "واحد عملیاتی", "name_en": "Unit", "code_prefix": "UNT", "is_workshop": 0, "description": "واحد تولیدی، فنی یا پشتیبانی"},
    {"level_number": 3, "name_fa": "کارگاه", "name_en": "Workshop", "code_prefix": "WSH", "is_workshop": 1, "description": "کارگاه تعمیرات، برق، مکانیک یا تولید"},
    {"level_number": 4, "name_fa": "خط / ایستگاه", "name_en": "Line", "code_prefix": "LIN", "is_workshop": 0, "description": "خط تولید یا مجموعه کاری"},
    {"level_number": 5, "name_fa": "دستگاه / ماشین", "name_en": "Machine", "code_prefix": "MCH", "is_workshop": 0, "description": "دستگاه اصلی، سنگ‌شکن، نوار نقاله یا پرس"},
    {"level_number": 6, "name_fa": "تجهیز / موتور", "name_en": "Equipment / Motor", "code_prefix": "EQP", "is_workshop": 0, "description": "الکتروموتور، گیربکس، تابلو برق یا پمپ"},
    {"level_number": 7, "name_fa": "قطعه / زیرمجموعه", "name_en": "Spare Part", "code_prefix": "PRT", "is_workshop": 0, "description": "بلبرینگ، کنتاکتور، سنسور یا قطعه مصرفی"},
]

ASSET_LEVELS: dict[int, str] = {
    int(item["level_number"]): str(item["name_fa"]) for item in DEFAULT_ASSET_LEVEL_DEFINITIONS
}

ORG_DIVISIONS: list[str] = [
    "مدیریت ارشد",
    "فنی و مهندسی",
    "تولید",
    "کنترل کیفی (QC)",
    "برق و ابزاردقیق",
    "مکانیک و هیدرولیک",
    "انبار و تدارکات",
    "فناوری و توسعه سامانه",
    "ایمنی و بهداشت (HSE)",
]

TECHNICAL_CATEGORIES: list[str] = [
    "مکانیکی",
    "برقی",
    "هیدرولیک",
    "پنوماتیک",
    "ابزاردقیق",
    "تأسیسات و روانکاری",
    "عمومی",
]

DEFAULT_EQUIPMENT_TYPES: list[str] = [
    "موتور",
    "کنتاکتور",
    "تابلو برق",
    "گیربکس",
    "پمپ",
    "نوار نقاله",
    "سنگ‌شکن",
    "فیدر",
    "یونیت هیدرولیک",
    "سنسور و ابزاردقیق",
    "بلبرینگ و یاتاقان",
    "تجهیز عمومی",
]

ASSET_STATUSES: dict[str, str] = {
    "operational": "فعال / آماده به کار",
    "maintenance_due": "نیازمند سرویس",
    "breakdown": "متوقف / خرابی اضطراری",
}

ASSET_RESPONSIBILITY_ROLES: list[dict[str, str]] = [
    {"key": "primary", "label_fa": "مسئول اصلی", "label_en": "Primary Owner"},
    {"key": "backup", "label_fa": "پشتیبان", "label_en": "Backup"},
    {"key": "inspector", "label_fa": "بازرس / کنترل کیفی", "label_en": "Inspector / QC"},
    {"key": "operator", "label_fa": "اپراتور بهره‌برداری", "label_en": "Operator"},
    {"key": "technical", "label_fa": "مسئول فنی", "label_en": "Technical Lead"},
]

ALL_PERMISSION_MODULES: list[dict[str, str]] = [
    {"key": "main", "label": "صفحه اصلی و شاخص‌ها"},
    {"key": "personal_events", "label": "رویدادهای پرسنلی (مرخصی، اضافه‌کار و پیگیری درخواست‌ها)"},
    {"key": "assets_tree", "label": "دارایی‌ها و ساختار درختی"},
    {"key": "bom_extractor", "label": "استخراج فهرست قطعات و تجهیزات"},
    {"key": "work_orders", "label": "دستور کارها و برنامه نگهداری پیشگیرانه"},
    {"key": "spare_parts", "label": "انبار قطعات یدکی"},
    {"key": "storekeeper", "label": "فرم انباردار (حواله، خرید، اسناد و انبارگردانی)"},
    {"key": "em_logs", "label": "خرابی‌های اضطراری (EM)"},
    {"key": "work_reports", "label": "گزارش کارها و پایان توقف"},
    {"key": "archive", "label": "بایگانی دسته‌بندی‌شده و سوابق تغییرات"},
    {"key": "admin_affairs", "label": "امور اداری، شیفت‌ها و پرونده پرسنلی"},
    {"key": "personnel_org", "label": "سازمان‌ها، پرسنل و دسترسی‌های گروهی"},
    {"key": "integrations", "label": "تنظیمات فیلدهای دلخواه و اتصالات بیرونی"},
    {"key": "guide", "label": "راهنمای جامع سامانه"},
    {"key": "versions_changelog", "label": "تغییرات و نسخه‌ها"},
]


def detect_runtime_environment() -> str:
    env_file = os.environ.get("PM_RUNTIME_ENV", "")
    if env_file:
        return env_file
    if "TERMUX_VERSION" in os.environ or "/com.termux/" in os.environ.get("PREFIX", ""):
        return "termux"
    if "PYDROID" in os.environ or "ANDROID_ROOT" in os.environ or "/data/user/0/" in str(BASE_DIR):
        return "pydroid3"
    if "PYTHONANYWHERE_DOMAIN" in os.environ or "PYTHONANYWHERE_SITE" in os.environ:
        return "pythonanywhere"
    return "server"


def is_android_environment() -> bool:
    return detect_runtime_environment() in ("pydroid3", "termux")


def get_postgres_config() -> dict[str, str] | None:
    """Read structured SQL_* or PG_* parameters (never raw connection strings)."""
    host = os.environ.get("SQL_HOST") or os.environ.get("PG_HOST") or ""
    user = os.environ.get("SQL_USER") or os.environ.get("PG_USER") or ""
    password = os.environ.get("SQL_PASSWORD") or os.environ.get("PG_PASSWORD") or ""
    dbname = os.environ.get("SQL_DB_NAME") or os.environ.get("PG_DB_NAME") or ""
    port = os.environ.get("SQL_PORT") or os.environ.get("PG_PORT") or "5432"
    if host and user and dbname:
        return {"host": host, "user": user, "password": password, "database": dbname, "port": port}
    return None
