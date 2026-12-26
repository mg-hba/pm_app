"""Form 9: Exclusive Developer Console — Multi-Format Database Export/Import & Reset."""

from __future__ import annotations

from typing import Any

from config import APP_VERSION
from db_manager import BackupRepository
from form_builder import FormBuilder


def build_developer_body(params: dict[str, Any]) -> dict[str, Any]:
    user = params.get("_user")
    if not user or not user.get("is_developer"):
        raise PermissionError("دسترسی به فرم توسعه‌دهنده فقط برای حساب اصلی توسعه‌دهنده مجاز است.")

    overview = BackupRepository.get_database_overview()
    return {
        "renderer": "developer",
        "version": APP_VERSION,
        "overview": overview,
    }


def register_developer_form() -> None:
    FormBuilder.register(
        form_id="developer",
        title="فرم ویژه توسعه‌دهنده (مدیریت جامع دیتابیس)",
        subtitle="پشتیبان‌گیری، خروجی و ورود اطلاعات در ۵ فرمت (SQLite، SQL، Excel، CSV، JSON) و پاک‌سازی انتخابی یا کامل پایگاه‌داده",
        provider=build_developer_body,
        save_label="تایید عملیات (Save)",
        cancel_label="بستن (Cancel)",
        supports_save=False,
        default_size="wide",
    )
