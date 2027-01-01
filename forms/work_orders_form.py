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
    WarehouseRepository,
)
from db_manager.scope_helper import is_operator_hide_parts
from form_builder import FormBuilder


def build_work_orders_body(params: dict[str, Any]) -> dict[str, Any]:
    user = params.get("_user")
    hide_parts = is_operator_hide_parts(user)
    return {
        "renderer": "work_orders",
        "work_orders": MaintenanceRepository.list_work_orders(user=user),
        "em_logs": MaintenanceRepository.list_em_logs(user=user),
        "pm_schedules": MaintenanceRepository.list_pm_schedules(user=user),
        "action_templates": MaintenanceRepository.list_action_templates(),
        "equipment_types": AssetsRepository.list_equipment_types(),
        "assets": AssetsRepository.get_all_flat(user=user),
        "assets_tree": AssetsRepository.get_tree(user=user),
        "personnel": PersonnelRepository.list_personnel(include_developer=False, actor_user=user),
        "spare_parts": [] if hide_parts else InventoryRepository.list_parts(user=user),
        "part_requisitions": [] if hide_parts else WarehouseRepository.list_part_requisitions(user=user),
        "purchase_requests": [] if hide_parts else WarehouseRepository.list_purchase_requests(user=user),
        "attachments": StorageRepository.list_attachments(entity_type="work_order"),
        "custom_fields": IntegrationsRepository.list_custom_fields("work_order"),
        "closure_settings": MaintenanceRepository.get_closure_settings(),
        "hide_parts_detail": hide_parts,
        "prefill_asset_id": params.get("asset_node_id"),
        "prefill_work_order_id": params.get("work_order_id"),
        "prefill_em_log_id": params.get("em_log_id"),
        "prefill_parts": [] if hide_parts else params.get("parts", []),
    }


def register_work_orders_form() -> None:
    FormBuilder.register(
        form_id="work_orders",
        title="دستور کارها و برنامه نت پیشگیرانه (PM)",
        subtitle="صدور و ویرایش دستور کار با شماره سند، ثبت پیشرفت کار، قطعات و تایید بستن",
        provider=build_work_orders_body,
        save_label="ثبت تغییرات",
        cancel_label="لغو تغییرات",
        supports_save=True,
        default_size="wide",
    )
