"""Form 15: Categorized Archive & Edit Audit History (فرم بایگانی دسته‌بندی‌شده)."""

from __future__ import annotations

from typing import Any

from db_manager import ArchiveRepository
from form_builder import FormBuilder


def build_archive_body(params: dict[str, Any]) -> dict[str, Any]:
    user = params.get("_user")
    cat = str(params.get("category") or "all")
    data = ArchiveRepository.list_archive_records(user, category=cat, limit=200)
    return {
        "renderer": "archive",
        "items": data["items"],
        "categories": data["categories"],
        "allowed_categories": data["allowed_categories"],
        "initial_category": cat,
    }


def register_archive_form() -> None:
    FormBuilder.register(
        form_id="archive",
        title="بایگانی و سوابق اسناد",
        subtitle="مشاهده اسناد بسته‌شده و سوابق رویدادها متناسب با سطح دسترسی و واحد سازمانی شما",
        provider=build_archive_body,
        save_label="بستن",
        cancel_label="بستن",
        supports_save=False,
        default_size="wide",
    )
