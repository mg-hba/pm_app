"""Form 5: Multi-Discipline Emergency Breakdown (EM), Shift Auto-Dispatch, Attachments & Downtime Logging."""

from __future__ import annotations

from typing import Any

from config import TECHNICAL_CATEGORIES
from db_manager import (
    AssetsRepository,
    IntegrationsRepository,
    InventoryRepository,
    MaintenanceRepository,
    PersonnelRepository,
    StorageRepository,
)
from db_manager.scope_helper import is_operator_hide_parts
from form_builder import FormBuilder


def build_em_body(params: dict[str, Any]) -> dict[str, Any]:
    user = params.get("_user")
    hide_parts = is_operator_hide_parts(user)
    return {
        "renderer": "em_logs",
        "em_logs": MaintenanceRepository.list_em_logs(user=user),
        "assets": AssetsRepository.get_all_flat(user=user),
        "assets_tree": AssetsRepository.get_tree(user=user),
        "personnel": PersonnelRepository.list_personnel(include_developer=False, actor_user=user),
        "spare_parts": [] if hide_parts else InventoryRepository.list_parts(user=user),
        "disciplines": [c for c in TECHNICAL_CATEGORIES if c != "سایر"],
        "attachments": StorageRepository.list_attachments(entity_type="em_log"),
        "custom_fields": IntegrationsRepository.list_custom_fields("em_log"),
        "hide_parts_detail": hide_parts,
        "prefill_asset_id": params.get("asset_node_id"),
    }


def register_em_form() -> None:
    FormBuilder.register(
        form_id="em_logs",
        title="ثبت خرابی‌های اضطراری و گزارش توقفات (EM)",
        subtitle="ثبت چندتخصصی خرابی با جلوگیری از تکرار، تگ خودکار شیفت حاضر/جایگزین و پیوست تصویر",
        provider=build_em_body,
        save_label="ثبت گزارش توقف (Save)",
        cancel_label="انصراف (Cancel)",
        supports_save=True,
        default_size="wide",
    )
