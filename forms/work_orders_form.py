"""Form 3: Preventive Maintenance (PM) Schedules, Default Action Templates & Work Orders."""

from __future__ import annotations

from typing import Any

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


def build_work_orders_body(params: dict[str, Any]) -> dict[str, Any]:
    user = params.get("_user")
    hide_parts = is_operator_hide_parts(user)
    return {
        "renderer": "work_orders",
        "work_orders": MaintenanceRepository.list_work_orders(user=user),
        "pm_schedules": MaintenanceRepository.list_pm_schedules(user=user),
        "action_templates": MaintenanceRepository.list_action_templates(),
        "equipment_types": AssetsRepository.list_equipment_types(),
        "assets": AssetsRepository.get_all_flat(user=user),
        "assets_tree": AssetsRepository.get_tree(user=user),
        "personnel": PersonnelRepository.list_personnel(include_developer=False),
        "spare_parts": [] if hide_parts else InventoryRepository.list_parts(user=user),
        "attachments": StorageRepository.list_attachments(entity_type="work_order"),
        "custom_fields": IntegrationsRepository.list_custom_fields("work_order"),
        "hide_parts_detail": hide_parts,
        "prefill_asset_id": params.get("asset_node_id"),
        "prefill_parts": [] if hide_parts else params.get("parts", []),
    }


def register_work_orders_form() -> None:
    FormBuilder.register(
        form_id="work_orders",
        title="دستور کارها، برنامه PM و اقدامات پیش‌فرض",
        subtitle="مدیریت اقدامات پیش‌فرض تجهیزات، صدور دستور کار، سرویس‌های دوره‌ای و کسر خودکار قطعات",
        provider=build_work_orders_body,
        save_label="ثبت اطلاعات (Save)",
        cancel_label="انصراف (Cancel)",
        supports_save=True,
        default_size="wide",
    )
