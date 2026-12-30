"""Form 10: Work Reports (گزارش کار), Stop Resolution Worksheets & Notifications."""

from __future__ import annotations

from typing import Any

from config import TECHNICAL_CATEGORIES
from db_manager import AssetsRepository, InventoryRepository, MaintenanceRepository, PersonnelRepository, StorageRepository
from db_manager.scope_helper import is_operator_hide_parts
from form_builder import FormBuilder


def build_work_reports_body(params: dict[str, Any]) -> dict[str, Any]:
    user = params.get("_user")
    hide_parts = is_operator_hide_parts(user)
    notif_data = MaintenanceRepository.list_notifications(user)
    return {
        "renderer": "work_reports",
        "reports": MaintenanceRepository.list_work_reports(user=user),
        "em_logs": MaintenanceRepository.list_em_logs(user=user),
        "work_orders": MaintenanceRepository.list_work_orders(user=user),
        "notifications": notif_data["items"],
        "unread_notifications": notif_data["unread_count"],
        "assets": AssetsRepository.get_all_flat(user=user),
        "assets_tree": AssetsRepository.get_tree(user=user),
        "personnel": PersonnelRepository.list_personnel(include_developer=False, actor_user=user),
        "spare_parts": [] if hide_parts else InventoryRepository.list_parts(user=user),
        "attachments": StorageRepository.list_attachments(entity_type="work_report"),
        "disciplines": [c for c in TECHNICAL_CATEGORIES if c != "سایر"],
        "hide_parts_detail": hide_parts,
        "initial_tab": params.get("tab") or "reports",
    }


def register_work_reports_form() -> None:
    FormBuilder.register(
        form_id="work_reports",
        title="گزارش کار، پایان توقف و اعلان‌ها",
        subtitle="مشاهده گزارش کار خود و زیرمجموعه‌ها، ثبت فرم پایان توقف تعمیرات و پیگیری اعلان‌های خرابی",
        provider=build_work_reports_body,
        save_label="ثبت گزارش کار (Save)",
        cancel_label="بستن (Cancel)",
        supports_save=True,
        default_size="wide",
    )
