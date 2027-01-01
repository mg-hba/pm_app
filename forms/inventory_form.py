"""Form 4: Spare Parts Inventory Linked to BOM & Attachments."""

from __future__ import annotations

from typing import Any

from db_manager import AssetsRepository, IntegrationsRepository, InventoryRepository, StorageRepository
from db_manager.scope_helper import is_operator_hide_parts
from form_builder import FormBuilder


def build_inventory_body(params: dict[str, Any]) -> dict[str, Any]:
    user = params.get("_user")
    hide_parts = is_operator_hide_parts(user)
    return {
        "renderer": "spare_parts",
        "parts": [] if hide_parts else InventoryRepository.list_parts(user=user),
        "asset_parts": AssetsRepository.get_all_flat(user=user),
        "assets_tree": AssetsRepository.get_tree(user=user),
        "categories": [c["name"] for c in InventoryRepository.list_part_categories()],
        "part_categories": InventoryRepository.list_part_categories(),
        "attachments": [] if hide_parts else StorageRepository.list_attachments(entity_type="spare_part"),
        "custom_fields": IntegrationsRepository.list_custom_fields("spare_part"),
        "hide_parts_detail": hide_parts,
    }


def register_inventory_form() -> None:
    FormBuilder.register(
        form_id="spare_parts",
        title="انبار قطعات یدکی",
        subtitle="مدیریت موجودی قطعات، نقطه سفارش و ارتباط با تجهیزات",
        provider=build_inventory_body,
        save_label="ثبت تغییرات",
        cancel_label="لغو تغییرات",
        supports_save=True,
        default_size="wide",
    )
