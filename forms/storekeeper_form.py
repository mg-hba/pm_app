"""Form 13: Storekeeper Console (فرم انباردار) - Requisitions, Purchasing, Warehouse Docs, Stock Audits & Settings."""

from __future__ import annotations

from typing import Any

from db_manager import (
    AssetsRepository,
    InventoryRepository,
    PersonnelRepository,
    StorageRepository,
    WarehouseRepository,
)
from form_builder import FormBuilder


def build_storekeeper_body(params: dict[str, Any]) -> dict[str, Any]:
    user = params.get("_user")
    return {
        "renderer": "storekeeper",
        "parts": InventoryRepository.list_parts(user=user, for_warehouse=True),
        "part_categories": InventoryRepository.list_part_categories(),
        "assets": AssetsRepository.get_all_flat(user=user),
        "part_requisitions": WarehouseRepository.list_part_requisitions(user=user, for_storekeeper=True),
        "purchase_requests": WarehouseRepository.list_purchase_requests(user=user, for_storekeeper=True),
        "warehouse_documents": WarehouseRepository.list_documents(user=user),
        "warehouse_audits": WarehouseRepository.list_audits(user=user),
        "storekeeper_settings": WarehouseRepository.get_settings(),
        "personnel": PersonnelRepository.list_personnel(include_developer=False),
        "attachments": StorageRepository.list_attachments(entity_type="spare_part"),
        "initial_tab": params.get("tab") or "requisitions",
    }


def register_storekeeper_form() -> None:
    FormBuilder.register(
        form_id="storekeeper",
        title="فرم انباردار و کنترل اسناد انبار",
        subtitle="تحویل قطعات دستور کارها، مدیریت کامل انبار با شماره سند، انبارگردانی و پیگیری درخواست‌های خرید",
        provider=build_storekeeper_body,
        save_label="ثبت عملیات انبار",
        cancel_label="بستن",
        supports_save=False,
        default_size="wide",
    )
