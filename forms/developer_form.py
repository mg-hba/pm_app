"""Form 9: Exclusive Developer Console — Forensic Logs, Multi-Format Relational Export/Import & DB Management."""

from __future__ import annotations

from typing import Any

from config import APP_VERSION, BACKUPS_DIR, LOGS_DIR, STORAGE_BACKEND, UPLOADS_DIR
from db_manager import BackupRepository, IntegrationsRepository
from form_builder import FormBuilder


def build_developer_body(params: dict[str, Any]) -> dict[str, Any]:
    user = params.get("_user")
    if not user or not user.get("is_developer"):
        raise PermissionError("دسترسی به فرم توسعه‌دهنده فقط برای حساب اصلی توسعه‌دهنده مجاز است.")

    overview = BackupRepository.get_database_overview(include_developer=True)
    logs = IntegrationsRepository.list_app_logs(limit=120)
    return {
        "renderer": "developer",
        "version": APP_VERSION,
        "overview": overview,
        "logs": logs,
        "storage": {
            "backend": STORAGE_BACKEND,
            "uploads_dir": str(UPLOADS_DIR),
            "logs_dir": str(LOGS_DIR),
            "backups_dir": str(BACKUPS_DIR),
        },
    }


def register_developer_form() -> None:
    FormBuilder.register(
        form_id="developer",
        title="مدیریت سیستم و پشتیبان‌گیری",
        subtitle="بررسی وضعیت پایگاه داده، مشاهده خطاهای ثبت‌شده و پشتیبان‌گیری کامل اطلاعات",
        provider=build_developer_body,
        save_label="ثبت تغییرات",
        cancel_label="بستن",
        supports_save=False,
        default_size="wide",
    )
