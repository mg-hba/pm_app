"""Form 14: Administrative & HR Affairs (فرم امور اداری) - Approval Inbox, HR Dossiers & Settings."""

from __future__ import annotations

from typing import Any

from db_manager import AdminAffairsRepository, OvertimeRepository, PersonnelRepository, StorageRepository
from form_builder import FormBuilder


def build_admin_affairs_body(params: dict[str, Any]) -> dict[str, Any]:
    user = params.get("_user")
    return {
        "renderer": "admin_affairs",
        "dossiers": AdminAffairsRepository.list_dossiers(actor_user=user),
        "personnel": PersonnelRepository.list_personnel(include_developer=False, actor_user=user),
        "leave_swaps": PersonnelRepository.list_leave_swaps(actor_user=user),
        "overtime_items": OvertimeRepository.list_overtime(actor_user=user),
        "attachments": StorageRepository.list_attachments(entity_type="personnel_dossier"),
        "admin_affairs_settings": AdminAffairsRepository.get_settings(),
        "initial_tab": params.get("tab") or "approvals",
    }


def register_admin_affairs_form() -> None:
    FormBuilder.register(
        form_id="admin_affairs",
        title="فرم امور اداری و پرونده پرسنلی",
        subtitle="کارتابل تایید مرخصی و اضافه‌کار، پرونده پرسنلی و تنظیمات اختصاصی امور اداری",
        provider=build_admin_affairs_body,
        save_label="ثبت اطلاعات اداری",
        cancel_label="بستن",
        supports_save=False,
        default_size="wide",
    )
