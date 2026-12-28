"""Form 2: Cascading BOM Extractor with Top Spinners and Selectable Browser Box."""

from __future__ import annotations

from typing import Any

from db_manager import AssetsRepository
from db_manager.scope_helper import is_operator_hide_parts
from form_builder import FormBuilder


def build_bom_body(params: dict[str, Any]) -> dict[str, Any]:
    user = params.get("_user")
    cascade_data = AssetsRepository.get_bom_cascade(params, user=user)
    return {
        "renderer": "bom_extractor",
        "spinners": cascade_data["spinners"],
        "selected_anchor": cascade_data["selected_anchor"],
        "items": cascade_data["items"],
        "total_items": cascade_data["total_items"],
        "parts_only_count": cascade_data["parts_only_count"],
        "hide_parts_detail": is_operator_hide_parts(user),
        "footer_actions": [
            {"id": "export_csv", "label": "خروجی اکسل / CSV", "action": "export_csv"},
            {"id": "send_to_wo", "label": "ایجاد دستور کار با اقلام انتخابی", "action": "send_to_wo"},
        ],
    }


def register_bom_form() -> None:
    FormBuilder.register(
        form_id="bom_extractor",
        title="استخراج لیست قطعات و BOM",
        subtitle="فیلتر آبشاری قسمت ← دستگاه ← اجزا ← تجهیز و انتخاب زیرمجموعه در باکس مرورگر",
        provider=build_bom_body,
        save_label="ثبت انتخاب / ایجاد دستور کار (Save)",
        cancel_label="بستن و پاک‌سازی (Cancel)",
        supports_save=True,
        default_size="wide",
    )
