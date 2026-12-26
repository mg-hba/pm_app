"""Form 6: Organization Hierarchy, Configurable Shift Rotations, Personnel & Scoped Access Control."""

from __future__ import annotations

from typing import Any

from config import ALL_PERMISSION_MODULES, ORG_DIVISIONS, TECHNICAL_CATEGORIES
from db_manager import AssetsRepository, PersonnelRepository, ShiftEngine
from form_builder import FormBuilder


def build_personnel_body(params: dict[str, Any]) -> dict[str, Any]:
    user = params.get("_user")
    return {
        "renderer": "personnel_org",
        "roles": PersonnelRepository.list_roles(),
        "shifts": PersonnelRepository.list_shifts(),
        "shift_types": ShiftEngine.list_shift_types(),
        "shift_codes": ShiftEngine.list_all_shift_codes(),
        "initial_roster": ShiftEngine.calculate_roster(days_ahead=7),
        "org_units_tree": PersonnelRepository.list_org_units_tree(),
        "org_units_flat": PersonnelRepository.list_org_units_flat(),
        "org_divisions": ORG_DIVISIONS,
        "personnel": PersonnelRepository.list_personnel(),
        "pending_approvals": PersonnelRepository.list_pending_approvals(),
        "responsibilities": PersonnelRepository.list_asset_responsibilities(include_inherited=False),
        "assets": AssetsRepository.get_all_flat(user=user),
        "assets_tree": AssetsRepository.get_tree(user=user),
        "disciplines": ["همه"] + [c for c in TECHNICAL_CATEGORIES if c != "سایر"],
        "permission_modules": ALL_PERMISSION_MODULES,
    }


def register_personnel_form() -> None:
    FormBuilder.register(
        form_id="personnel_org",
        title="سازمان، پرسنل، شیفت‌ها، کدهای شیفت و دسترسی‌ها",
        subtitle="تعریف سیستم‌های شیفت و جدول توالی چرخه، کد شیفت پرسنل، ماتریس دسترسی بخشی/تخصصی و تایید کاربران",
        provider=build_personnel_body,
        save_label="ذخیره اطلاعات (Save)",
        cancel_label="انصراف (Cancel)",
        supports_save=True,
        default_size="wide",
    )
