"""Form 6: Organization Hierarchy, Configurable Shift Rotations, Leave/Swap, Personnel & Granular RBAC."""

from __future__ import annotations

from typing import Any

from config import ALL_PERMISSION_MODULES, ORG_DIVISIONS, TECHNICAL_CATEGORIES
from db_manager import AssetsRepository, IntegrationsRepository, PersonnelRepository, ShiftEngine
from db_manager.personnel_repo import ACTION_KEYS
from form_builder import FormBuilder


def build_personnel_body(params: dict[str, Any]) -> dict[str, Any]:
    user = params.get("_user")
    is_dev = bool(user and user.get("is_developer"))
    roles = PersonnelRepository.list_roles(actor_user=user)
    if not is_dev:
        roles = [r for r in roles if r.get("title") != "توسعه‌دهنده"]

    return {
        "renderer": "personnel_org",
        "roles": roles,
        "shifts": PersonnelRepository.list_shifts(),
        "shift_types": ShiftEngine.list_shift_types(),
        "shift_codes": ShiftEngine.list_all_shift_codes(),
        "initial_roster": ShiftEngine.calculate_roster(days_ahead=7),
        "org_units_tree": PersonnelRepository.list_org_units_tree(actor_user=user),
        "org_units_flat": PersonnelRepository.list_org_units_flat(actor_user=user),
        "org_divisions": ORG_DIVISIONS,
        "personnel": PersonnelRepository.list_personnel(include_developer=False, actor_user=user),
        "pending_approvals": PersonnelRepository.list_pending_approvals(actor_user=user),
        "permission_groups": PersonnelRepository.list_permission_groups(actor_user=user),
        "responsibilities": PersonnelRepository.list_asset_responsibilities(include_inherited=False, actor_user=user),
        "assets": AssetsRepository.get_all_flat(user=user),
        "assets_tree": AssetsRepository.get_tree(user=user),
        "disciplines": ["همه"] + [c for c in TECHNICAL_CATEGORIES if c != "سایر"],
        "permission_modules": ALL_PERMISSION_MODULES,
        "permission_actions": list(ACTION_KEYS),
        "custom_fields": IntegrationsRepository.list_custom_fields("personnel"),
    }


def register_personnel_form() -> None:
    FormBuilder.register(
        form_id="personnel_org",
        title="سازمان، پرسنل، شیفت‌ها و دسترسی‌های گروهی",
        subtitle="مدیریت ساختار سازمانی زیرمجموعه، تعریف شیفت از صفر، زنجیره تایید، گروه‌های دسترسی و تایید کاربران",
        provider=build_personnel_body,
        save_label="ذخیره اطلاعات (Save)",
        cancel_label="انصراف (Cancel)",
        supports_save=True,
        default_size="wide",
    )
