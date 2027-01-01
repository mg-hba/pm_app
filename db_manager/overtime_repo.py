"""
Personnel Overtime & Monthly Work/Leave/Overtime Summary & Export Repository.
Supports:
  - Self-service Overtime logging with automatic hour calculation & Jalali date support
  - Hierarchical supervisor/manager review & approve/reject workflow
  - Transparent Monthly Ledger separating Work Hours, Leave (days/hours), Shift Swaps, and Overtime Hours per Jalali month
  - Multi-sheet XLSX and UTF-8 CSV exports for HR/Payroll and plant management
"""

from __future__ import annotations

import csv
import io
from datetime import datetime, timezone
from typing import Any

from .archive_repo import ArchiveRepository
from .connection import get_connection
from .forensic_logger import log_event
from .jalali_util import (
    JALALI_MONTHS_EN,
    JALALI_MONTHS_FA,
    current_jalali_ym,
    iso_to_jalali_str,
    jalali_month_bounds,
    normalize_to_iso_date,
)
from .personnel_repo import PersonnelRepository
from .xlsx_codec import export_xlsx_bytes

OVERTIME_TYPES: dict[str, str] = {
    "regular": "اضافه‌کار عادی",
    "holiday": "تعطیل‌کار / جمعه",
    "night": "شب‌کاری مازاد",
    "emergency": "فوری / توقف اضطراری (EM)",
}


def _calc_time_hours(start_time: str, end_time: str, explicit_hours: Any = None) -> float:
    try:
        if explicit_hours not in (None, "", 0, "0"):
            val = float(explicit_hours)
            if 0.25 <= val <= 24:
                return round(val, 2)
    except (TypeError, ValueError):
        pass
    try:
        sh, sm = [int(x) for x in str(start_time or "16:30").split(":")[:2]]
        eh, em = [int(x) for x in str(end_time or "18:30").split(":")[:2]]
        mins = (eh * 60 + em) - (sh * 60 + sm)
        if mins <= 0:
            mins += 24 * 60
        return round(min(24.0, max(0.25, mins / 60.0)), 2)
    except Exception:
        return 2.0


class OvertimeRepository:
    """Manages personnel_overtime CRUD, approval workflow, monthly summaries, and HR exports."""

    @staticmethod
    def _enrich_overtime_row(r: Any) -> dict[str, Any]:
        d = dict(r)
        wd = str(d.get("overtime_date") or "")
        wd_j = iso_to_jalali_str(wd)
        d["work_date"] = wd
        d["overtime_date"] = wd
        d["work_date_jalali"] = wd_j
        d["overtime_date_jalali"] = wd_j
        d["person_name"] = d.get("personnel_name") or ""
        d["approver_name"] = d.get("approved_by_name") or ""
        d["approved_at_jalali"] = iso_to_jalali_str(d.get("approved_at"), with_time=True)
        d["created_at_jalali"] = iso_to_jalali_str(d.get("created_at"), with_time=True)
        d["overtime_type_label"] = OVERTIME_TYPES.get(str(d.get("overtime_type") or "regular"), "اضافه‌کار عادی")
        return d

    @classmethod
    def list_overtime(
        cls,
        *,
        personnel_id: int | None = None,
        jalali_year: int | None = None,
        jalali_month: int | None = None,
        date_from: str | None = None,
        date_to: str | None = None,
        status: str | None = None,
        actor_user: dict[str, Any] | None = None,
    ) -> list[dict[str, Any]]:
        sql = """
            SELECT ot.*,
                   (p.first_name || ' ' || p.last_name) AS personnel_name,
                   p.personnel_code AS personnel_code,
                   p.org_unit_id AS personnel_org_unit_id,
                   p.supervisor_id AS personnel_supervisor_id,
                   ou.name AS org_unit_name,
                   r.title AS role_title,
                   wo.wo_number AS work_order_number,
                   a.name AS asset_name,
                   a.code AS asset_code,
                   (appr.first_name || ' ' || appr.last_name) AS approved_by_name
            FROM personnel_overtime ot
            JOIN personnel p ON p.id = ot.personnel_id
            LEFT JOIN org_units ou ON ou.id = p.org_unit_id
            LEFT JOIN org_roles r ON r.id = p.role_id
            LEFT JOIN work_orders wo ON wo.id = ot.work_order_id
            LEFT JOIN assets_tree a ON a.id = ot.asset_node_id
            LEFT JOIN personnel appr ON appr.id = ot.approved_by
            WHERE COALESCE(p.is_developer, 0) = 0
        """
        params: list[Any] = []
        if personnel_id is not None:
            sql += " AND ot.personnel_id = ?"
            params.append(int(personnel_id))
        elif actor_user and not PersonnelRepository.can_approve_users(actor_user):
            actor_id = int(actor_user["id"])
            allowed_ids = sorted({actor_id} | PersonnelRepository.get_subordinate_ids(actor_id))
            ph = ",".join("?" for _ in allowed_ids)
            sql += f" AND ot.personnel_id IN ({ph})"
            params.extend(allowed_ids)

        if jalali_year and jalali_month:
            start_iso, end_iso = jalali_month_bounds(int(jalali_year), int(jalali_month))
            sql += " AND ot.overtime_date BETWEEN ? AND ?"
            params.extend([start_iso, end_iso])
        else:
            if date_from:
                df_iso = normalize_to_iso_date(str(date_from).strip())[:10]
                if df_iso:
                    sql += " AND ot.overtime_date >= ?"
                    params.append(df_iso)
            if date_to:
                dt_iso = normalize_to_iso_date(str(date_to).strip())[:10]
                if dt_iso:
                    sql += " AND ot.overtime_date <= ?"
                    params.append(dt_iso)

        if status and status.lower() != "all":
            sql += " AND ot.status = ?"
            params.append(status.strip().lower())

        sql += " ORDER BY ot.overtime_date DESC, ot.id DESC"
        with get_connection() as conn:
            rows = conn.execute(sql, params).fetchall()
            return [cls._enrich_overtime_row(r) for r in rows]

    @classmethod
    def create_overtime(cls, payload: dict[str, Any], actor_user: dict[str, Any] | None = None) -> dict[str, Any]:
        is_approver = PersonnelRepository.can_approve_users(actor_user)
        req_pid = payload.get("personnel_id")
        if actor_user and not is_approver:
            actor_id = int(actor_user["id"])
            if req_pid and int(req_pid) != actor_id:
                sub_ids = PersonnelRepository.get_subordinate_ids(actor_id)
                if int(req_pid) not in sub_ids:
                    raise PermissionError("ثبت اضافه‌کار فقط برای خود کاربر یا پرسنل تحت سرپرستی مجاز است.")
                pid = int(req_pid)
            else:
                pid = actor_id
        else:
            pid = int(req_pid or (actor_user["id"] if actor_user else 0))

        if not pid:
            raise ValueError("پرسنل متقاضی اضافه‌کار باید مشخص باشد.")

        overtime_date = normalize_to_iso_date(
            str(payload.get("overtime_date") or payload.get("work_date") or "").strip()
        )[:10]
        if not overtime_date or len(overtime_date) != 10:
            raise ValueError("تاریخ اضافه‌کار الزامی است.")

        start_time = str(payload.get("start_time") or "16:30").strip()[:5]
        end_time = str(payload.get("end_time") or "18:30").strip()[:5]
        hours = _calc_time_hours(start_time, end_time, payload.get("hours"))
        overtime_type = str(payload.get("overtime_type") or "regular").strip()
        if overtime_type not in OVERTIME_TYPES:
            overtime_type = "regular"

        wo_id = payload.get("work_order_id")
        wo_id = int(wo_id) if wo_id not in ("", None, 0, "0") else None
        asset_id = payload.get("asset_node_id")
        asset_id = int(asset_id) if asset_id not in ("", None, 0, "0") else None
        reason = str(payload.get("reason") or "").strip()

        status = "approved" if (is_approver and payload.get("status") == "approved") else "pending"
        approved_by = int(actor_user["id"]) if (actor_user and status == "approved") else None
        approved_at = datetime.now(timezone.utc).strftime("%Y-%m-%d %H:%M:%S") if status == "approved" else ""

        with get_connection() as conn:
            p_chk = conn.execute("SELECT is_developer FROM personnel WHERE id = ?", (pid,)).fetchone()
            if not p_chk or int(p_chk["is_developer"] or 0) == 1:
                raise ValueError("پرسنل انتخاب‌شده معتبر نیست.")

            cur = conn.execute(
                """
                INSERT INTO personnel_overtime
                (personnel_id, overtime_date, start_time, end_time, hours, overtime_type,
                 work_order_id, asset_node_id, reason, status, approved_by, approved_at, created_at)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'))
                """,
                (
                    pid,
                    overtime_date,
                    start_time,
                    end_time,
                    hours,
                    overtime_type,
                    wo_id,
                    asset_id,
                    reason,
                    status,
                    approved_by,
                    approved_at,
                ),
            )
            new_id = int(cur.lastrowid)
            ArchiveRepository.record_archive(
                conn,
                category="overtime",
                action_type="created",
                entity_type="overtime",
                entity_id=new_id,
                doc_number=f"OT-{new_id}",
                title=f"ثبت اضافه‌کار ({hours} ساعت)",
                summary=f"ثبت {hours} ساعت اضافه‌کار در تاریخ {iso_to_jalali_str(overtime_date)}",
                actor_user=actor_user,
                channel="form_create",
                asset_node_id=asset_id,
                details={"target_personnel_id": pid, "hours": hours, "overtime_type": overtime_type, "status": status},
                event_date=overtime_date,
            )

        log_event(
            "INFO",
            "overtime",
            f"Created overtime id={new_id} person={pid} date={overtime_date} hours={hours} status={status}",
            user_id=actor_user.get("id") if actor_user else None,
            username=str(actor_user.get("username") or "") if actor_user else "",
            action_name="create_overtime",
        )
        rows = cls.list_overtime(personnel_id=pid)
        for item in rows:
            if int(item["id"]) == new_id:
                return item
        return rows[0] if rows else {}

    @classmethod
    def update_overtime_status(
        cls,
        overtime_id: int,
        status: str,
        review_notes: str = "",
        actor_user: dict[str, Any] | None = None,
    ) -> dict[str, Any]:
        clean_status = str(status or "").strip().lower()
        if clean_status not in ("approved", "rejected", "pending"):
            raise ValueError("وضعیت تایید معتبر نیست.")

        with get_connection() as conn:
            row = conn.execute("SELECT personnel_id FROM personnel_overtime WHERE id = ?", (int(overtime_id),)).fetchone()
            if not row:
                raise ValueError("رکورد اضافه‌کار یافت نشد.")
            pid = int(row["personnel_id"])

        if actor_user:
            from .scope_helper import can_manage_person, user_can

            is_top_approver = PersonnelRepository.can_approve_users(actor_user)
            actor_id = int(actor_user["id"])
            has_approve_perm = user_can(actor_user, "admin_affairs", "approve") or user_can(
                actor_user, "personnel_org", "approve"
            )
            if not is_top_approver:
                with get_connection() as conn:
                    scoped_ok = has_approve_perm and can_manage_person(actor_user, pid, conn)
                sub_ids = PersonnelRepository.get_subordinate_ids(actor_id)
                if (not scoped_ok and pid not in sub_ids) or (pid == actor_id and not actor_user.get("is_developer")):
                    raise PermissionError("فقط سرپرست بالادستی یا مدیر مجاز می‌تواند درخواست اضافه‌کار را تایید یا رد کند.")

        now_utc = datetime.now(timezone.utc).strftime("%Y-%m-%d %H:%M:%S")
        with get_connection() as conn:
            conn.execute(
                """
                UPDATE personnel_overtime
                SET status = ?, approved_by = ?, approved_at = ?, review_notes = ?
                WHERE id = ?
                """,
                (
                    clean_status,
                    int(actor_user["id"]) if actor_user else None,
                    now_utc if clean_status in ("approved", "rejected") else "",
                    str(review_notes or "").strip(),
                    int(overtime_id),
                ),
            )
            ArchiveRepository.record_archive(
                conn,
                category="overtime",
                action_type="reviewed",
                entity_type="overtime",
                entity_id=int(overtime_id),
                doc_number=f"OT-{overtime_id}",
                title=f"بررسی اضافه‌کار #{overtime_id}",
                summary=f"تغییر وضعیت اضافه‌کار #{overtime_id} به {clean_status}",
                actor_user=actor_user,
                channel="admin_review",
                details={"target_personnel_id": pid, "status": clean_status, "review_notes": review_notes},
            )

        log_event(
            "INFO",
            "overtime",
            f"Updated overtime id={overtime_id} status={clean_status}",
            user_id=actor_user.get("id") if actor_user else None,
            username=str(actor_user.get("username") or "") if actor_user else "",
            action_name="update_overtime_status",
        )
        for item in cls.list_overtime(personnel_id=pid):
            if int(item["id"]) == int(overtime_id):
                return item
        return {}

    @classmethod
    def delete_overtime(cls, overtime_id: int, actor_user: dict[str, Any] | None = None) -> bool:
        with get_connection() as conn:
            row = conn.execute("SELECT personnel_id, status FROM personnel_overtime WHERE id = ?", (int(overtime_id),)).fetchone()
            if not row:
                return False
            pid = int(row["personnel_id"])
            if actor_user and not PersonnelRepository.can_approve_users(actor_user):
                actor_id = int(actor_user["id"])
                sub_ids = PersonnelRepository.get_subordinate_ids(actor_id)
                if pid != actor_id and pid not in sub_ids:
                    raise PermissionError("مجاز به حذف این رکورد اضافه‌کار نیستید.")
                if pid == actor_id and str(row["status"]) != "pending":
                    raise PermissionError("درخواست اضافه‌کار پس از بررسی مدیر قابل حذف توسط متقاضی نیست.")
            cur = conn.execute("DELETE FROM personnel_overtime WHERE id = ?", (int(overtime_id),))
            deleted = cur.rowcount > 0
            if deleted:
                ArchiveRepository.record_archive(
                    conn,
                    category="overtime",
                    action_type="deleted",
                    entity_type="overtime",
                    entity_id=int(overtime_id),
                    doc_number=f"OT-{overtime_id}",
                    title=f"حذف رکورد اضافه‌کار #{overtime_id}",
                    summary="حذف رکورد اضافه‌کار پرسنل",
                    actor_user=actor_user,
                    channel="form_edit",
                    details={"target_personnel_id": pid},
                )
        if deleted:
            log_event(
                "INFO",
                "overtime",
                f"Deleted overtime id={overtime_id}",
                user_id=actor_user.get("id") if actor_user else None,
                username=str(actor_user.get("username") or "") if actor_user else "",
                action_name="delete_overtime",
            )
        return deleted

    @classmethod
    def get_monthly_personnel_summary(
        cls,
        *,
        personnel_id: int | None = None,
        jalali_year: int | None = None,
        jalali_month: int | None = None,
        actor_user: dict[str, Any] | None = None,
    ) -> dict[str, Any]:
        cur_jy, cur_jm = current_jalali_ym()
        jy = int(jalali_year or cur_jy)
        jm = min(12, max(1, int(jalali_month or cur_jm)))
        start_iso, end_iso = jalali_month_bounds(jy, jm)

        # Scope target personnel
        target_pids: list[int] | None = None
        if personnel_id is not None:
            pid = int(personnel_id)
            if actor_user and not PersonnelRepository.can_approve_users(actor_user):
                actor_id = int(actor_user["id"])
                allowed = {actor_id} | PersonnelRepository.get_subordinate_ids(actor_id)
                if pid not in allowed:
                    pid = actor_id
            target_pids = [pid]
        elif actor_user and not PersonnelRepository.can_approve_users(actor_user):
            actor_id = int(actor_user["id"])
            target_pids = sorted({actor_id} | PersonnelRepository.get_subordinate_ids(actor_id))

        with get_connection() as conn:
            p_sql = """
                SELECT p.id, p.first_name, p.last_name, p.personnel_code,
                       ou.name AS org_unit_name, r.title AS role_title, sc.code AS shift_code
                FROM personnel p
                LEFT JOIN org_units ou ON ou.id = p.org_unit_id
                LEFT JOIN org_roles r ON r.id = p.role_id
                LEFT JOIN shift_codes sc ON sc.id = p.shift_code_id
                WHERE COALESCE(p.is_developer, 0) = 0 AND p.is_active = 1
            """
            p_params: list[Any] = []
            if target_pids is not None:
                ph = ",".join("?" for _ in target_pids)
                p_sql += f" AND p.id IN ({ph})"
                p_params.extend(target_pids)
            p_sql += " ORDER BY p.first_name ASC, p.last_name ASC"
            people = [dict(r) for r in conn.execute(p_sql, p_params).fetchall()]

            pid_set = [int(p["id"]) for p in people]
            if not pid_set:
                start_j = iso_to_jalali_str(start_iso)
                end_j = iso_to_jalali_str(end_iso)
                return {
                    "year": jy,
                    "month": jm,
                    "month_name_fa": JALALI_MONTHS_FA[jm - 1],
                    "month_name_en": JALALI_MONTHS_EN[jm - 1],
                    "start_iso": start_iso,
                    "end_iso": end_iso,
                    "start_jalali": start_j,
                    "end_jalali": end_j,
                    "jalali_year": jy,
                    "jalali_month": jm,
                    "jalali_month_name": JALALI_MONTHS_FA[jm - 1],
                    "period_start_iso": start_iso,
                    "period_end_iso": end_iso,
                    "period_start_jalali": start_j,
                    "period_end_jalali": end_j,
                    "rows": [],
                    "totals": {
                        "approved_overtime_hours": 0,
                        "pending_overtime_hours": 0,
                        "approved_leave_hours": 0,
                        "approved_leave_days": 0,
                        "pending_leave_hours": 0,
                        "shift_swap_count": 0,
                        "work_report_hours": 0,
                    },
                    "details": {"overtime": [], "leave_swaps": [], "work_reports": []},
                    "work_reports": [],
                    "overtime_items": [],
                    "leave_swap_items": [],
                }

            ph = ",".join("?" for _ in pid_set)
            ot_rows = conn.execute(
                f"""
                SELECT ot.*, (p.first_name || ' ' || p.last_name) AS personnel_name, p.personnel_code,
                       (appr.first_name || ' ' || appr.last_name) AS approved_by_name
                FROM personnel_overtime ot
                JOIN personnel p ON p.id = ot.personnel_id
                LEFT JOIN personnel appr ON appr.id = ot.approved_by
                WHERE ot.personnel_id IN ({ph}) AND ot.overtime_date BETWEEN ? AND ?
                ORDER BY ot.overtime_date DESC, ot.id DESC
                """,
                pid_set + [start_iso, end_iso],
            ).fetchall()

            ls_rows = conn.execute(
                f"""
                SELECT ls.*, (p.first_name || ' ' || p.last_name) AS personnel_name, p.personnel_code,
                       (rep.first_name || ' ' || rep.last_name) AS replacement_name,
                       (appr.first_name || ' ' || appr.last_name) AS approved_by_name
                FROM personnel_leave_swaps ls
                JOIN personnel p ON p.id = ls.personnel_id
                LEFT JOIN personnel rep ON rep.id = ls.replacement_personnel_id
                LEFT JOIN personnel appr ON appr.id = ls.approved_by
                WHERE ls.personnel_id IN ({ph})
                  AND ls.start_date <= ? AND ls.end_date >= ?
                ORDER BY ls.start_date DESC, ls.id DESC
                """,
                pid_set + [end_iso, start_iso],
            ).fetchall()

            wr_rows = conn.execute(
                f"""
                SELECT wr.*,
                       (p.first_name || ' ' || p.last_name) AS personnel_name,
                       a.name AS asset_name,
                       a.code AS asset_code
                FROM work_reports wr
                JOIN personnel p ON p.id = wr.personnel_id
                LEFT JOIN assets_tree a ON a.id = wr.asset_node_id
                WHERE wr.personnel_id IN ({ph})
                ORDER BY wr.id DESC
                """,
                pid_set,
            ).fetchall()

        summary_map: dict[int, dict[str, Any]] = {}
        for p in people:
            pid = int(p["id"])
            summary_map[pid] = {
                "personnel_id": pid,
                "full_name": f"{p['first_name']} {p['last_name']}".strip(),
                "personnel_code": p["personnel_code"],
                "org_unit_name": p.get("org_unit_name") or "",
                "role_title": p.get("role_title") or "",
                "shift_code": p.get("shift_code") or "",
                "approved_overtime_hours": 0.0,
                "pending_overtime_hours": 0.0,
                "overtime_count": 0,
                "approved_leave_hours": 0.0,
                "approved_leave_days": 0.0,
                "pending_leave_hours": 0.0,
                "shift_swap_count": 0,
                "work_report_hours": 0.0,
                "work_report_count": 0,
                # Frontend MonthlySummaryRow canonical keys
                "work_hours_total": 0.0,
                "work_reports_count": 0,
                "overtime_approved_hours": 0.0,
                "overtime_pending_hours": 0.0,
                "overtime_rejected_hours": 0.0,
                "overtime_records_count": 0,
                "leave_approved_hours": 0.0,
                "leave_approved_days": 0.0,
                "leave_pending_hours": 0.0,
                "leave_records_count": 0,
                "swap_approved_count": 0,
                "swap_pending_count": 0,
            }

        ot_details = [cls._enrich_overtime_row(r) for r in ot_rows]
        for ot in ot_details:
            rec = summary_map.get(int(ot["personnel_id"]))
            if not rec:
                continue
            hrs = float(ot.get("hours") or 0)
            rec["overtime_count"] += 1
            rec["overtime_records_count"] += 1
            if ot["status"] == "approved":
                val = round(rec["approved_overtime_hours"] + hrs, 2)
                rec["approved_overtime_hours"] = val
                rec["overtime_approved_hours"] = val
            elif ot["status"] == "pending":
                val = round(rec["pending_overtime_hours"] + hrs, 2)
                rec["pending_overtime_hours"] = val
                rec["overtime_pending_hours"] = val
            elif ot["status"] == "rejected":
                rec["overtime_rejected_hours"] = round(rec["overtime_rejected_hours"] + hrs, 2)

        ls_details: list[dict[str, Any]] = []
        for r in ls_rows:
            d = dict(r)
            d["start_date_jalali"] = iso_to_jalali_str(d.get("start_date"))
            d["end_date_jalali"] = iso_to_jalali_str(d.get("end_date"))
            d["person_name"] = d.get("personnel_name") or ""
            d["approver_name"] = d.get("approved_by_name") or ""
            hrs = float(d.get("total_hours") or 0)
            if hrs <= 0:
                hrs = PersonnelRepository._calc_leave_hours(
                    str(d.get("start_date") or ""),
                    str(d.get("end_date") or ""),
                    str(d.get("start_time") or "00:00"),
                    str(d.get("end_time") or "23:59"),
                )
                d["total_hours"] = hrs
            ls_details.append(d)

            rec = summary_map.get(int(d["personnel_id"]))
            if not rec:
                continue
            if d["request_type"] in ("swap", "shift_swap"):
                if d["status"] == "approved":
                    rec["shift_swap_count"] += 1
                    rec["swap_approved_count"] += 1
                elif d["status"] == "pending":
                    rec["swap_pending_count"] += 1
            else:
                rec["leave_records_count"] += 1
                if d["status"] == "approved":
                    lval = round(rec["approved_leave_hours"] + hrs, 2)
                    ldays = round(lval / 8.0, 2)
                    rec["approved_leave_hours"] = lval
                    rec["leave_approved_hours"] = lval
                    rec["approved_leave_days"] = ldays
                    rec["leave_approved_days"] = ldays
                elif d["status"] == "pending":
                    pval = round(rec["pending_leave_hours"] + hrs, 2)
                    rec["pending_leave_hours"] = pval
                    rec["leave_pending_hours"] = pval

        wr_details: list[dict[str, Any]] = []
        for r in wr_rows:
            d = dict(r)
            ref_date = str(d.get("work_started_at") or d.get("stop_started_at") or d.get("created_at") or "")[:10]
            if not ref_date or not (start_iso <= ref_date <= end_iso):
                continue
            d["ref_date_jalali"] = iso_to_jalali_str(ref_date)
            wr_details.append(d)
            rec = summary_map.get(int(d["personnel_id"]))
            if rec:
                rec["work_report_count"] += 1
                rec["work_reports_count"] += 1
                wh = round(rec["work_report_hours"] + float(d.get("work_hours") or 0), 2)
                rec["work_report_hours"] = wh
                rec["work_hours_total"] = wh

        rows_list = list(summary_map.values())
        totals = {
            "approved_overtime_hours": round(sum(r["approved_overtime_hours"] for r in rows_list), 2),
            "pending_overtime_hours": round(sum(r["pending_overtime_hours"] for r in rows_list), 2),
            "approved_leave_hours": round(sum(r["approved_leave_hours"] for r in rows_list), 2),
            "approved_leave_days": round(sum(r["approved_leave_days"] for r in rows_list), 2),
            "pending_leave_hours": round(sum(r["pending_leave_hours"] for r in rows_list), 2),
            "shift_swap_count": sum(r["shift_swap_count"] for r in rows_list),
            "work_report_hours": round(sum(r["work_report_hours"] for r in rows_list), 2),
        }

        start_j = iso_to_jalali_str(start_iso)
        end_j = iso_to_jalali_str(end_iso)
        return {
            "year": jy,
            "month": jm,
            "month_name_fa": JALALI_MONTHS_FA[jm - 1],
            "month_name_en": JALALI_MONTHS_EN[jm - 1],
            "start_iso": start_iso,
            "end_iso": end_iso,
            "start_jalali": start_j,
            "end_jalali": end_j,
            # Frontend MonthlyPersonnelSummary canonical keys
            "jalali_year": jy,
            "jalali_month": jm,
            "jalali_month_name": JALALI_MONTHS_FA[jm - 1],
            "period_start_iso": start_iso,
            "period_end_iso": end_iso,
            "period_start_jalali": start_j,
            "period_end_jalali": end_j,
            "rows": rows_list,
            "totals": totals,
            "details": {
                "overtime": ot_details,
                "leave_swaps": ls_details,
                "work_reports": wr_details,
            },
            "work_reports": wr_details,
            "overtime_items": ot_details,
            "leave_swap_items": ls_details,
        }

    @classmethod
    def export_monthly_report(
        cls,
        *,
        fmt: str = "xlsx",
        personnel_id: int | None = None,
        jalali_year: int | None = None,
        jalali_month: int | None = None,
        actor_user: dict[str, Any] | None = None,
    ) -> dict[str, Any]:
        summary = cls.get_monthly_personnel_summary(
            personnel_id=personnel_id,
            jalali_year=jalali_year,
            jalali_month=jalali_month,
            actor_user=actor_user,
        )
        clean_fmt = (fmt or "xlsx").strip().lower()
        if clean_fmt not in ("xlsx", "csv"):
            clean_fmt = "xlsx"

        jy, jm = summary["year"], summary["month"]
        suffix = f"p{personnel_id}" if personnel_id else "all"
        filename = f"pm_monthly_events_{jy}_{jm:02d}_{suffix}.{clean_fmt}"

        if clean_fmt == "csv":
            buf = io.StringIO()
            fieldnames = [
                "personnel_code",
                "full_name",
                "org_unit_name",
                "role_title",
                "shift_code",
                "work_report_hours",
                "approved_overtime_hours",
                "pending_overtime_hours",
                "approved_leave_hours",
                "approved_leave_days",
                "pending_leave_hours",
                "shift_swap_count",
            ]
            writer = csv.DictWriter(buf, fieldnames=fieldnames, extrasaction="ignore")
            writer.writeheader()
            for r in summary["rows"]:
                writer.writerow(r)
            return {
                "filename": filename,
                "mime_type": "text/csv; charset=utf-8",
                "content_bytes": ("\ufeff" + buf.getvalue()).encode("utf-8"),
            }

        sheets: dict[str, list[dict[str, Any]]] = {
            "Monthly_Summary": summary["rows"],
            "Overtime_Records": summary["details"]["overtime"],
            "Leave_And_Swaps": summary["details"]["leave_swaps"],
            "Work_Reports": summary["details"]["work_reports"],
        }
        sheet_columns: dict[str, list[str]] = {
            "Monthly_Summary": [
                "personnel_code",
                "full_name",
                "org_unit_name",
                "role_title",
                "shift_code",
                "work_report_hours",
                "approved_overtime_hours",
                "pending_overtime_hours",
                "approved_leave_hours",
                "approved_leave_days",
                "pending_leave_hours",
                "shift_swap_count",
            ],
            "Overtime_Records": [
                "id",
                "personnel_code",
                "personnel_name",
                "overtime_date_jalali",
                "overtime_date",
                "start_time",
                "end_time",
                "hours",
                "overtime_type_label",
                "status",
                "reason",
                "approved_by_name",
                "review_notes",
            ],
            "Leave_And_Swaps": [
                "id",
                "personnel_code",
                "personnel_name",
                "request_type",
                "start_date_jalali",
                "end_date_jalali",
                "start_time",
                "end_time",
                "total_hours",
                "replacement_name",
                "status",
                "reason",
                "approved_by_name",
            ],
            "Work_Reports": [
                "id",
                "personnel_name",
                "ref_date_jalali",
                "report_type",
                "discipline",
                "asset_code",
                "asset_name",
                "title",
                "work_hours",
                "downtime_minutes",
            ],
        }
        return {
            "filename": filename,
            "mime_type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
            "content_bytes": export_xlsx_bytes(sheets, sheet_columns=sheet_columns),
        }
