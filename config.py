"""
Central configuration module for the Comprehensive PM (CMMS) System.
Optimized for modular scalability, update-safe external database storage,
and cross-environment deployment (Pydroid3, PythonAnywhere, Private Server).
"""

from __future__ import annotations

import os
import secrets
from pathlib import Path

APP_NAME = "سامانه جامع نگهداری و تعمیرات پیشگیرانه (PM)"
APP_VERSION = "0.0.0.4"
RELEASE_DATE = "2026-12-26"
SESSION_DAYS_DEFAULT = 7
SESSION_DAYS_REMEMBER = 30

BASE_DIR = Path(__file__).resolve().parent
SCHEMA_PATH = BASE_DIR / "database" / "schema.sql"
LEGACY_DATABASE_PATH = BASE_DIR / "database" / "pm_system.db"

def _resolve_default_database_dir() -> Path:
    env_dir = os.environ.get("PM_DATABASE_DIR")
    if env_dir:
        return Path(env_dir)
    preferred = BASE_DIR.parent / "database"
    if (preferred.exists() and os.access(preferred, os.W_OK)) or os.access(BASE_DIR.parent, os.W_OK):
        return preferred
    home_dir = Path.home()
    if os.access(home_dir, os.W_OK):
        return home_dir / "pm_database"
    return BASE_DIR / "database"


# Store database one directory ABOVE BASE_DIR by default so program updates never wipe data
DATABASE_DIR = _resolve_default_database_dir()
DATABASE_PATH = Path(os.environ.get("PM_DATABASE_PATH", str(DATABASE_DIR / "pm_system.db")))
DOCS_DIR = BASE_DIR / "docs"
DIST_DIR = BASE_DIR / "dist"

DEFAULT_HOST = os.environ.get("PM_HOST", "0.0.0.0")
DEFAULT_PORT = int(os.environ.get("PM_PORT", "5055"))

# Ephemeral fallback signing key in memory if PM_SESSION_SECRET is not provided in env
SESSION_SIGNING_SECRET: bytes = (
    os.environ["PM_SESSION_SECRET"].encode("utf-8")
    if os.environ.get("PM_SESSION_SECRET")
    else secrets.token_bytes(32)
)

ASSET_LEVELS: dict[int, str] = {
    1: "نام کارخانه (ریشه اصلی)",
    2: "بخش / واحد عملیاتی",
    3: "دستگاه / خط",
    4: "مجموعه / اجزا",
    5: "تجهیز تخصصی",
    6: "قطعه / زیرمجموعه",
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

# Note: "developer" is intentionally excluded from assignable module checkboxes;
# access to the Developer form is strictly exclusive to the first account (is_developer=1).
ALL_PERMISSION_MODULES: list[dict[str, str]] = [
    {"key": "main", "label": "صفحه اصلی و شاخص‌ها"},
    {"key": "assets_tree", "label": "دارایی‌ها و ساختار درختی"},
    {"key": "bom_extractor", "label": "استخراج لیست BOM"},
    {"key": "work_orders", "label": "دستور کارها و برنامه PM"},
    {"key": "spare_parts", "label": "انبار قطعات یدکی"},
    {"key": "em_logs", "label": "خرابی‌های اضطراری (EM)"},
    {"key": "work_reports", "label": "گزارش کار و کارپوشه تعمیرات"},
    {"key": "personnel_org", "label": "سازمان، پرسنل، شیفت و دسترسی‌ها"},
    {"key": "guide", "label": "راهنمای سامانه"},
    {"key": "versions_changelog", "label": "تغییرات و نسخه‌ها"},
]


def detect_runtime_environment() -> str:
    if os.environ.get("PYTHONANYWHERE_DOMAIN") or os.environ.get("PYTHONANYWHERE_SITE"):
        return "pythonanywhere"
    if "ru.iiec.pydroid3" in os.environ.get("PREFIX", "") or os.path.exists("/data/data/ru.iiec.pydroid3"):
        return "pydroid3"
    return "server"
