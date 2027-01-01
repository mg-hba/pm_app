"""
Administrative & HR Affairs Repository (امور اداری):
  - Scoped Personnel HR Dossiers (پرونده پرسنلی) + attachment integration
  - Scoped Leave, Shift Swap & Overtime Approval Inbox
  - Dedicated Administrative Affairs Settings (system_settings key='admin_affairs_settings')
"""

from __future__ import annotations

import json
from typing import Any

from .archive_repo import ArchiveRepository
from .connection import get_connection
from .forensic_logger import log_event
from .jalali_util import iso_to_jalali_str, normalize_to_iso_date
from .scope_helper import can_manage_person, get_subordinate_person_ids, is_unrestricted_user, user_can


DEFAULT_ADMIN_AFFAIRS_SETTINGS: dict[str, Any] = {
    "default_daily_work_hours": 8.0,
    "monthly_overtime_cap_hours": 60.0,
    "require_supervisor_before_hr": True,
    "require_replacement_for_swap": True,
    "auto_archive_rejected_days": 30,
    "allowed_dossier_attachments": ["pdf", "jpg", "png", "docx"],
    "hr_notes": "",
}


class AdminAffairsRepository:
    """Manages HR personnel dossiers, leave/overtime approval inbox, and admin affairs settings."""

    @staticmethod
    def get_settings() -> dict[str, Any]:
        with get_connection() as conn:
            row = conn.execute(
                "SELECT setting_json FROM system_settings WHERE setting_key = ?",
                ("admin_affairs_settings",),
            ).fetchone()
        if not row or not row["setting_json"]:
            return dict(DEFAULT_ADMIN_AFFAIRS_SETTINGS)
        try:
            parsed = json.loads(row["setting_json"])
            if isinstance(parsed, dict):
                return {**DEFAULT_ADMIN_AFFAIRS_SETTINGS, **parsed}
        except (ValueError, TypeError):
            pass
        return dict(DEFAULT_ADMIN_AFFAIRS_SETTINGS)

    @staticmethod
    def save_settings(payload: dict[str, Any], user: dict[str, Any] | None = None) -> dict[str, Any]:
        current = AdminAffairsRepository.get_settings()
        updated = {
            **current,
            "default_daily_work_hours": max(1.0, min(24.0, float(payload.get("default_daily_work_hours") or current["default_daily_work_hours"]))),
            "monthly_overtime_cap_hours": max(0.0, float(payload.get("monthly_overtime_cap_hours") or current["monthly_overtime_cap_hours"])),
            "require_supervisor_before_hr": bool(payload.get("require_supervisor_before_hr", current["require_supervisor_before_hr"])),
            "require_replacement_for_swap": bool(payload.get("require_replacement_for_swap", current["require_replacement_for_swap"])),
            "auto_archive_rejected_days": max(0, int(payload.get("auto_archive_rejected_days") or current["auto_archive_rejected_days"])),
            "hr_notes": str(payload.get("hr_notes") if payload.get("hr_notes") is not None else current.get("hr_notes", "")).strip(),
        }
        if isinstance(payload.get("allowed_dossier_attachments"), list):
            updated["allowed_dossier_attachments"] = [str(x).strip().lower() for x in payload["allowed_dossier_attachments"] if str(x).strip()]

        with get_connection() as conn:
            conn.execute(
                """
                INSERT INTO system_settings (setting_key, setting_json, updated_by, updated_at)
                VALUES (?, ?, ?, datetime('now'))
                ON CONFLICT(setting_key) DO UPDATE SET
                    setting_json = excluded.setting_json,
                    updated_by = excluded.updated_by,
                    updated_at = datetime('now')
                """,
                (
                    "admin_affairs_settings",
                    json.dumps(updated, ensure_ascii=False),
                    int(user["id"]) if user and user.get("id") else None,
                ),
            )
            ArchiveRepository.record_archive(
                conn,
                category="personnel_admin",
                action_type="edited",
                entity_type="admin_settings",
                entity_id=0,
                doc_number="ADM-SET",
                title="تغییر تنظیمات امور اداری",
                summary="به‌روزرسانی سقف اضافه‌کار، ساعات کار روزانه و قواعد اداری",
                actor_user=user,
                channel="form_edit",
                details={"monthly_overtime_cap_hours": updated["monthly_overtime_cap_hours"], "default_daily_work_hours": updated["default_daily_work_hours"]},
            )
        log_event(
            "INFO",
            "admin_affairs",
            "Updated admin_affairs_settings",
            user_id=user.get("id") if user else None,
            username=str(user.get("username") or "") if user else "",
            action_name="save_admin_affairs_settings",
        )
        return updated

    @staticmethod
    def _enrich_dossier_row(r: Any) -> dict[str, Any]:
        d = dict(r)
        d["full_name"] = f"{d.get('first_name') or ''} {d.get('last_name') or ''}".strip()
        hd = str(d.get("hire_date") or "").strip()
        d["hire_date_jalali"] = iso_to_jalali_str(hd) if hd else ""
        d["updated_at_jalali"] = iso_to_jalali_str(d.get("updated_at"), with_time=True) if d.get("updated_at") else ""
        return d

    @classmethod
    def list_dossiers(cls, actor_user: dict[str, Any] | None = None) -> list[dict[str, Any]]:
        with get_connection() as conn:
            sql = """
                SELECT p.id AS personnel_id,
                       p.first_name,
                       p.last_name,
                       p.personnel_code,
                       p.phone,
                       p.org_unit_id,
                       p.role_id,
                       p.is_active,
                       ou.name AS org_unit_name,
                       r.title AS role_title,
                       r.hierarchy_rank AS role_rank,
                       pd.id AS dossier_id,
                       COALESCE(pd.national_code, '') AS national_code,
                       COALESCE(pd.insurance_no, '') AS insurance_no,
                       COALESCE(pd.contract_type, '') AS contract_type,
                       COALESCE(pd.hire_date, '') AS hire_date,
                       COALESCE(pd.education, '') AS education,
                       COALESCE(pd.job_grade, '') AS job_grade,
                       COALESCE(pd.bank_account, '') AS bank_account,
                       COALESCE(pd.emergency_contact, '') AS emergency_contact,
                       COALESCE(pd.admin_notes, '') AS admin_notes,
                       COALESCE(pd.disciplinary_notes, '') AS disciplinary_notes,
                       pd.updated_at,
                       (SELECT COUNT(*) FROM attachments att WHERE att.entity_type = 'personnel_dossier' AND att.entity_id = p.id) AS attachment_count
                FROM personnel p
                LEFT JOIN org_units ou ON ou.id = p.org_unit_id
                LEFT JOIN org_roles r ON r.id = p.role_id
                LEFT JOIN personnel_dossiers pd ON pd.personnel_id = p.id
                WHERE COALESCE(p.is_developer, 0) = 0
            """
            params: list[Any] = []
            if actor_user and not is_unrestricted_user(actor_user):
                allowed_pids = get_subordinate_person_ids(actor_user, conn)
                if not allowed_pids:
                    return []
                ph = ",".join("?" for _ in allowed_pids)
                sql += f" AND p.id IN ({ph})"
                params.extend(sorted(allowed_pids))
            sql += " ORDER BY COALESCE(r.hierarchy_rank, 9) ASC, p.first_name ASC, p.last_name ASC"
            rows = conn.execute(sql, params).fetchall()
            return [cls._enrich_dossier_row(r) for r in rows]

    @classmethod
    def save_dossier(cls, payload: dict[str, Any], actor_user: dict[str, Any] | None = None) -> dict[str, Any]:
        pid = int(payload.get("personnel_id") or 0)
        if not pid:
            raise ValueError("انتخاب پرسنل برای پرونده الزامی است.")

        with get_connection() as conn:
            p_row = conn.execute("SELECT id, is_developer FROM personnel WHERE id = ?", (pid,)).fetchone()
            if not p_row or int(p_row["is_developer"] or 0) == 1:
                raise ValueError("پرسنل انتخاب‌شده معتبر نیست.")

            if actor_user and not is_unrestricted_user(actor_user):
                if not user_can(actor_user, "admin_affairs", "edit") and not user_can(actor_user, "admin_affairs", "create"):
                    raise PermissionError("شما مجوز ثبت یا ویرایش پرونده پرسنلی ندارید.")
                if not can_manage_person(actor_user, pid, conn):
                    raise PermissionError("شما فقط مجاز به ویرایش پرونده پرسنل زیرمجموعه یا واحد مجاز خود هستید.")

            hire_date_raw = str(payload.get("hire_date") or "").strip()
            hire_date = normalize_to_iso_date(hire_date_raw)[:10] if hire_date_raw else ""

            conn.execute(
                """
                INSERT INTO personnel_dossiers
                (personnel_id, national_code, insurance_no, contract_type, hire_date, education,
                 job_grade, bank_account, emergency_contact, admin_notes, disciplinary_notes, updated_by, updated_at)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'))
                ON CONFLICT(personnel_id) DO UPDATE SET
                    national_code = excluded.national_code,
                    insurance_no = excluded.insurance_no,
                    contract_type = excluded.contract_type,
                    hire_date = excluded.hire_date,
                    education = excluded.education,
                    job_grade = excluded.job_grade,
                    bank_account = excluded.bank_account,
                    emergency_contact = excluded.emergency_contact,
                    admin_notes = excluded.admin_notes,
                    disciplinary_notes = excluded.disciplinary_notes,
                    updated_by = excluded.updated_by,
                    updated_at = datetime('now')
                """,
                (
                    pid,
                    str(payload.get("national_code") or "").strip(),
                    str(payload.get("insurance_no") or "").strip(),
                    str(payload.get("contract_type") or "تمام‌وقت").strip(),
                    hire_date,
                    str(payload.get("education") or "").strip(),
                    str(payload.get("job_grade") or "").strip(),
                    str(payload.get("bank_account") or "").strip(),
                    str(payload.get("emergency_contact") or "").strip(),
                    str(payload.get("admin_notes") or "").strip(),
                    str(payload.get("disciplinary_notes") or "").strip(),
                    int(actor_user["id"]) if actor_user and actor_user.get("id") else None,
                ),
            )
            ArchiveRepository.record_archive(
                conn,
                category="personnel_admin",
                action_type="edited",
                entity_type="personnel_dossier",
                entity_id=pid,
                doc_number=f"DOS-{pid}",
                title=f"به‌روزرسانی پرونده پرسنلی #{pid}",
                summary="ثبت یا ویرایش اطلاعات پرونده اداری پرسنل",
                actor_user=actor_user,
                channel="form_edit",
                details={"target_personnel_id": pid, "contract_type": str(payload.get("contract_type") or "")},
            )

        log_event(
            "INFO",
            "admin_affairs",
            f"Saved HR dossier for personnel_id={pid}",
            user_id=actor_user.get("id") if actor_user else None,
            username=str(actor_user.get("username") or "") if actor_user else "",
            action_name="save_dossier",
        )
        for item in cls.list_dossiers(actor_user=actor_user):
            if int(item["personnel_id"]) == pid:
                return item
        return {}
