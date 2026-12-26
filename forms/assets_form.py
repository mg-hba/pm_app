"""Form 1: Hierarchical Assets Tree, Equipment Categorization & Responsibilities."""

from __future__ import annotations

from typing import Any

from config import ASSET_LEVELS, ASSET_STATUSES, TECHNICAL_CATEGORIES
from db_manager import AssetsRepository, PersonnelRepository
from db_manager.scope_helper import is_operator_hide_parts
from form_builder import FormBuilder


def build_assets_body(params: dict[str, Any]) -> dict[str, Any]:
    user = params.get("_user")
    hide_parts = is_operator_hide_parts(user)
    return {
        "renderer": "assets_tree",
        "levels": [lv for lv in ASSET_LEVELS if not (hide_parts and int(lv["level"]) >= 6)],
        "categories": TECHNICAL_CATEGORIES,
        "equipment_types": AssetsRepository.list_equipment_types(),
        "statuses": ASSET_STATUSES,
        "tree": AssetsRepository.get_tree(user=user),
        "flat_nodes": AssetsRepository.get_all_flat(user=user),
        "responsibilities": PersonnelRepository.list_asset_responsibilities(include_inherited=False),
        "personnel": PersonnelRepository.list_personnel(),
        "roles": PersonnelRepository.list_roles(),
        "org_units": PersonnelRepository.list_org_units_flat(),
        "selected_node_id": params.get("node_id"),
        "hide_parts_detail": hide_parts,
    }


def register_assets_form() -> None:
    FormBuilder.register(
        form_id="assets_tree",
        title="فرم دارایی‌ها و ساختار درختی",
        subtitle="مدیریت ساختار درختی کارخانه، بخش‌ها، دستگاه‌ها، دسته‌بندی تجهیزات و قطعات",
        provider=build_assets_body,
        save_label="ذخیره تغییرات گره (Save)",
        cancel_label="انصراف (Cancel)",
        supports_save=True,
        default_size="wide",
    )
