"""Form 11: Modular Extensibility, Custom Fields, Bi-Directional Webhooks & External API Keys."""

from __future__ import annotations

from typing import Any

from db_manager import IntegrationsRepository
from db_manager.plugins import list_registered_events
from form_builder import FormBuilder


def build_integrations_body(params: dict[str, Any]) -> dict[str, Any]:
    return {
        "renderer": "integrations",
        "custom_fields": IntegrationsRepository.list_custom_fields(),
        "webhooks": IntegrationsRepository.list_webhooks(),
        "deliveries": IntegrationsRepository.list_webhook_deliveries(limit=60),
        "api_keys": IntegrationsRepository.list_api_keys(),
        "events": list_registered_events(),
        "entity_types": [
            {"key": "asset", "label": "دارایی و تجهیز"},
            {"key": "work_order", "label": "دستور کار"},
            {"key": "em_log", "label": "خرابی اضطراری (EM)"},
            {"key": "spare_part", "label": "قطعه انبار"},
            {"key": "personnel", "label": "پرسنل"},
        ],
    }


def register_integrations_form() -> None:
    FormBuilder.register(
        form_id="integrations",
        title="یکپارچه‌سازی، فیلدهای سفارشی و وب‌هوک‌ها",
        subtitle="تعریف فیلدهای پویا، وب‌هوک‌های HMAC-SHA256، نگاشت فیلدها و کلیدهای API برای ERP/MES",
        provider=build_integrations_body,
        save_label="ذخیره تنظیمات (Save)",
        cancel_label="بستن (Cancel)",
        supports_save=True,
        default_size="wide",
    )
