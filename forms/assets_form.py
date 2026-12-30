"""Form 1: Hierarchical Assets Tree, User-Defined Asset Levels (Spinner), Equipment Categorization & Attachments."""

from __future__ import annotations

from typing import Any

from config import ASSET_STATUSES, TECHNICAL_CATEGORIES
from db_manager import AssetsRepository, IntegrationsRepository, PersonnelRepository, StorageRepository
from db_manager.scope_helper import is_operator_hide_parts
from form_builder import FormBuilder


def build_assets_body(params: dict[str, Any]) -> dict[str, Any]:
    user = params.get("_user")
    hide_parts = is_operator_hide_parts(user)
    level_defs = AssetsRepository.list_level_definitions()
    if hide_parts:
        level_defs = [lv for lv in level_defs if int(lv["level_number"]) < 7]

    return {
        "renderer": "assets_tree",
        "levels": level_defs,
        "level_definitions": level_defs,
        "categories": TECHNICAL_CATEGORIES,
        "equipment_types": AssetsRepository.list_equipment_types(),
        "statuses": ASSET_STATUSES,
        "tree": AssetsRepository.get_tree(user=user),
        "flat_nodes": AssetsRepository.get_all_flat(user=user),
        "responsibilities": PersonnelRepository.list_asset_responsibilities(include_inherited=False, actor_user=user),
        "personnel": PersonnelRepository.list_personnel(include_developer=False, actor_user=user),
        "roles": [r for r in PersonnelRepository.list_roles(actor_user=user) if r.get("title") != "توسعه‌دهنده"],
        "org_units": PersonnelRepository.list_org_units_flat(actor_user=user),
        "attachments": StorageRepository.list_attachments(entity_type="asset"),
        "custom_fields": IntegrationsRepository.list_custom_fields("asset"),
        "selected_node_id": params.get("node_id"),
        "hide_parts_detail": hide_parts,
    }


def register_assets_form() -> None:
    FormBuilder.register(
        form_id="assets_tree",
        title="فرم دارایی‌ها و ساختار درختی",
        subtitle="مدیریت سطوح قابل تعریف با اسپینر عددی، کارگاه‌ها، درخت تجهیزات و پیوست‌های فنی",
        provider=build_assets_body,
        save_label="ذخیره تغییرات گره (Save)",
        cancel_label="انصراف (Cancel)",
        supports_save=True,
        default_size="wide",
    )
