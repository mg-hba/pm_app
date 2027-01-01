"""Form 11: Dynamic Personal Events (Overtime, Leave, Shift Swap, Monthly Summary & HR Export)."""

from __future__ import annotations

from typing import Any

from db_manager.jalali_util import JALALI_MONTHS_FA, current_jalali_ym
from db_manager.overtime_repo import OVERTIME_TYPES, OvertimeRepository
from db_manager.personnel_repo import PersonnelRepository
from form_builder import FormBuilder


def build_personal_events_body(params: dict[str, Any]) -> dict[str, Any]:
    user = params.get("_user")
    jy, jm = current_jalali_ym()
    year = int(params.get("year") or jy)
    month = int(params.get("month") or jm)

    uid = int(user["id"]) if user else None
    full_name = str(user.get("full_name") or "").strip() if user else ""
    dynamic_title = f"رویدادهای پرسنل {full_name}" if full_name else "رویدادهای پرسنل"

    summary = OvertimeRepository.get_monthly_personnel_summary(
        personnel_id=uid if not PersonnelRepository.can_approve_users(user) else None,
        jalali_year=year,
        jalali_month=month,
        actor_user=user,
    )
    overtime_items = OvertimeRepository.list_overtime(
        personnel_id=uid if not PersonnelRepository.can_approve_users(user) else None,
        jalali_year=year,
        jalali_month=month,
        actor_user=user,
    )
    leave_items = PersonnelRepository.list_leave_swaps(
        personnel_id=uid if not PersonnelRepository.can_approve_users(user) else None,
        actor_user=user,
    )
    candidates = PersonnelRepository.get_scoped_replacement_candidates(uid) if uid else []
    my_requests = PersonnelRepository.get_my_all_requests(user) if user else None

    return {
        "renderer": "personal_events",
        "dynamic_title": dynamic_title,
        "dynamic_subtitle": "ثبت اضافه‌کار و مرخصی، پیگیری همه درخواست‌های شخصی و مشاهده کارکرد ماهانه",
        "user_id": uid,
        "user_full_name": full_name,
        "jalali_year": year,
        "jalali_month": month,
        "jalali_months": [{"value": i + 1, "label": m} for i, m in enumerate(JALALI_MONTHS_FA)],
        "overtime_types": [{"key": k, "label": v} for k, v in OVERTIME_TYPES.items()],
        "overtime_items": overtime_items,
        "leave_swaps": leave_items,
        "replacement_candidates": candidates,
        "monthly_summary": summary,
        "my_requests": my_requests,
    }


def register_personal_events_form() -> None:
    FormBuilder.register(
        form_id="personal_events",
        title="رویدادهای پرسنل",
        subtitle="ثبت اضافه‌کار و مرخصی، پیگیری وضعیت تمام درخواست‌ها و گزارش کارکرد ماهانه",
        provider=build_personal_events_body,
        save_label="ثبت تغییرات",
        cancel_label="لغو تغییرات",
        supports_save=False,
        default_size="wide",
    )
