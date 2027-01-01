"""
Repository for PM Schedules, Default Action Templates per Equipment Type,
Work Orders (with atomic spare-part consumption), Multi-Discipline Emergency Breakdowns (EM)
with Unique Transaction Guard, Shift+Leave/Swap Auto-Dispatch & Upper-Manager Notifications,
Work Reports (گزارش کار with Hierarchy Visibility), and reliability KPIs (MTBF / MTTR).
"""

from __future__ import annotations

import json
import uuid
from datetime import datetime
from typing import Any

from .archive_repo import ArchiveRepository
from .connection import get_connection
from .forensic_logger import log_event
from .jalali_util import iso_to_jalali_str, normalize_to_iso_date, today_jalali_ymd
from .scope_helper import (
    filter_asset_nodes_for_user,
    filter_records_by_scope,
    get_allowed_asset_subtree_ids,
    get_subordinate_person_ids,
    get_upper_manager_ids,
    is_operator_hide_parts,
    is_unrestricted_user,
    parse_scoped_asset_ids,
    user_can,
)
from .shift_engine import ShiftEngine
from .sql_compat import DbIntegrityError


DEFAULT_CLOSURE_SETTINGS: dict[str, Any] = {
    "closure_approval_enabled": True,
    "default_closure_chain": [
        {"order": 1, "stage_title": "تایید سرپرست فرد ایجادکننده", "approver_mode": "creator_supervisor"},
        {"order": 2, "stage_title": "تایید سرپرست / مسئول مجری", "approver_mode": "resolver_supervisor"},
        {"order": 3, "stage_title": "تایید مسئول نگهداری و تعمیرات (PM)", "approver_mode": "pm_manager"},
    ],
}

WO_FIELD_LABELS: dict[str, str] = {
    "title": "عنوان دستور کار",
    "description": "شرح عملیات",
    "wo_type": "نوع دستور کار",
    "priority": "اولویت",
    "status": "وضعیت",
    "discipline": "تخصص",
    "assigned_to": "مسئول / مجریان",
    "due_date": "سررسید",
    "actual_work_hours": "ساعت کار واقعی",
    "selected_actions": "اقدامات انجام‌شده",
    "consumed_parts": "قطعات مصرفی",
}

EM_FIELD_LABELS: dict[str, str] = {
    "title": "شرح خرابی",
    "disciplines": "تخصص‌های درگیر",
    "failure_mode": "نوع خرابی",
    "root_cause": "علت ریشه‌ای",
    "action_taken": "اقدامات اصلاحی",
    "started_at": "زمان شروع توقف",
    "ended_at": "زمان پایان توقف",
    "downtime_minutes": "مدت توقف (دقیقه)",
    "work_hours": "نفر-ساعت تعمیرات",
    "tagged_personnel_names": "تکنیسین‌های ارجاع‌شده",
}


def _parse_json_list(raw: Any) -> list[Any]:
    if isinstance(raw, list):
        return raw
    try:
        parsed = json.loads(raw or "[]")
        return parsed if isinstance(parsed, list) else []
    except (ValueError, TypeError):
        return []


def _parse_disciplines(raw: Any) -> list[str]:
    if isinstance(raw, list):
        items = [str(x).strip() for x in raw if str(x).strip()]
    elif isinstance(raw, str):
        txt = raw.strip()
        if txt.startswith("["):
            items = [str(x).strip() for x in _parse_json_list(txt) if str(x).strip()]
        else:
            items = [p.strip() for p in txt.replace("،", ",").split(",") if p.strip()]
    else:
        items = []
    return items or ["عمومی"]


def _calc_minutes_and_hours(start_str: str | None, end_str: str | None) -> tuple[int, float]:
    if not start_str or not end_str:
        return 0, 0.0
    try:
        t1 = datetime.fromisoformat(str(start_str).replace("T", " ")[:19])
        t2 = datetime.fromisoformat(str(end_str).replace("T", " ")[:19])
        mins = max(1, int((t2 - t1).total_seconds() // 60))
        hrs = round(mins / 60.0, 2)
        return mins, hrs
    except ValueError:
        return 0, 0.0


def _assert_asset_writable(asset_node_id: int, user: dict[str, Any] | None, conn: Any) -> None:
    if is_unrestricted_user(user):
        return
    allowed = get_allowed_asset_subtree_ids(user, conn)
    if allowed is not None and int(asset_node_id) not in allowed:
        raise PermissionError("شما مجوز ثبت یا تغییر روی این بخش/تجهیز خارج از محدوده دسترسی خود را ندارید.")


def _next_em_doc_number(conn: Any) -> str:
    jy = today_jalali_ymd()[0]
    row = conn.execute("SELECT COALESCE(MAX(id), 0) + 1 AS nxt FROM em_logs").fetchone()
    num = int(row["nxt"] or 1)
    for _ in range(200):
        cand = f"EM-{jy}-{num:04d}"
        dup = conn.execute("SELECT 1 FROM em_logs WHERE doc_number = ? LIMIT 1", (cand,)).fetchone()
        if not dup:
            return cand
        num += 1
    return f"EM-{jy}-{num:05d}"


def _next_wo_doc_number(conn: Any) -> str:
    jy = today_jalali_ymd()[0]
    row = conn.execute("SELECT COALESCE(MAX(id), 0) + 1 AS nxt FROM work_orders").fetchone()
    num = int(row["nxt"] or 1)
    for _ in range(200):
        cand = f"WO-{jy}-{num:04d}"
        dup = conn.execute("SELECT 1 FROM work_orders WHERE wo_number = ? OR doc_number = ? LIMIT 1", (cand, cand)).fetchone()
        if not dup:
            return cand
        num += 1
    return f"WO-{jy}-{num:05d}"


class MaintenanceRepository:
    """Manages PM schedules, action templates, work orders, EM logs, closure approvals, notifications, work reports, and KPIs."""

    @staticmethod
    def get_closure_settings(conn: Any = None) -> dict[str, Any]:
        def _run(c: Any) -> dict[str, Any]:
            row = c.execute(
                "SELECT setting_json FROM system_settings WHERE setting_key = ?",
                ("closure_settings",),
            ).fetchone()
            out = {
                "closure_approval_enabled": bool(DEFAULT_CLOSURE_SETTINGS["closure_approval_enabled"]),
                "default_closure_chain": list(DEFAULT_CLOSURE_SETTINGS["default_closure_chain"]),
            }
            if row and row["setting_json"]:
                try:
                    parsed = json.loads(row["setting_json"])
                    if isinstance(parsed, dict):
                        if "closure_approval_enabled" in parsed:
                            out["closure_approval_enabled"] = bool(parsed["closure_approval_enabled"])
                        if isinstance(parsed.get("default_closure_chain"), list):
                            out["default_closure_chain"] = parsed["default_closure_chain"]
                except (ValueError, TypeError):
                    pass
            return out

        if conn is not None:
            return _run(conn)
        with get_connection() as c:
            return _run(c)

    @classmethod
    def save_closure_settings(cls, payload: dict[str, Any], user: dict[str, Any] | None = None) -> dict[str, Any]:
        current = cls.get_closure_settings()
        enabled = bool(payload.get("closure_approval_enabled", current["closure_approval_enabled"]))
        raw_chain = payload.get("default_closure_chain")
        cleaned_chain: list[dict[str, Any]] = []
        if isinstance(raw_chain, list):
            for idx, st in enumerate(raw_chain):
                if not isinstance(st, dict):
                    continue
                mode = str(st.get("approver_mode") or "creator_supervisor").strip()
                if mode not in (
                    "creator_supervisor",
                    "resolver_supervisor",
                    "pm_manager",
                    "direct_supervisor",
                    "unit_manager",
                    "upper_manager",
                    "role",
                    "person",
                ):
                    mode = "creator_supervisor"
                stage: dict[str, Any] = {
                    "order": idx + 1,
                    "stage_title": str(st.get("stage_title") or f"مرحله {idx + 1}").strip(),
                    "approver_mode": mode,
                }
                if st.get("role_id") not in (None, "", 0, "0"):
                    stage["role_id"] = int(st["role_id"])
                if st.get("approver_id") not in (None, "", 0, "0"):
                    stage["approver_id"] = int(st["approver_id"])
                cleaned_chain.append(stage)
        else:
            cleaned_chain = current["default_closure_chain"]

        updated = {
            "closure_approval_enabled": enabled,
            "default_closure_chain": cleaned_chain,
        }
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
                    "closure_settings",
                    json.dumps(updated, ensure_ascii=False),
                    int(user["id"]) if user and user.get("id") else None,
                ),
            )
            ArchiveRepository.record_archive(
                conn,
                category="pm_wo",
                action_type="edited",
                entity_type="closure_settings",
                entity_id=0,
                doc_number="CLOSURE-CFG",
                title="به‌روزرسانی تنظیمات زنجیره تایید بستن دستور کار و توقف",
                summary=f"وضعیت فعال: {'بله' if enabled else 'خیر'} | تعداد مراحل: {len(cleaned_chain)}",
                actor_user=user,
                channel="form_edit",
                details=updated,
            )
        return updated

    @classmethod
    def _resolve_closure_steps(
        cls,
        conn: Any,
        *,
        creator_id: int | None = None,
        resolver_id: int | None = None,
        asset_node_id: int | None = None,
        chain_override: list[dict[str, Any]] | None = None,
    ) -> list[dict[str, Any]]:
        settings = cls.get_closure_settings(conn=conn)
        if not settings.get("closure_approval_enabled", True) and chain_override is None:
            return []
        chain_cfg = chain_override if isinstance(chain_override, list) else list(settings.get("default_closure_chain") or [])
        if not chain_cfg:
            return []

        all_staff = [
            dict(r)
            for r in conn.execute(
                """
                SELECT p.id, p.first_name, p.last_name, p.role_id, p.org_unit_id, p.supervisor_id,
                       p.permissions_json,
                       COALESCE(r.hierarchy_rank, 99) AS role_rank, COALESCE(r.title, '') AS role_title
                FROM personnel p
                LEFT JOIN org_roles r ON r.id = p.role_id
                WHERE p.is_active = 1
                  AND COALESCE(p.approval_status, 'approved') = 'approved'
                  AND COALESCE(p.is_developer, 0) = 0
                ORDER BY COALESCE(r.hierarchy_rank, 99) ASC, p.id ASC
                """
            ).fetchall()
        ]
        staff_by_id = {int(p["id"]): p for p in all_staff}

        pm_candidates: list[int] = []
        for p in all_staff:
            rtitle = str(p.get("role_title") or "").lower()
            rrank = int(p.get("role_rank") or 99)
            if "pm" in rtitle or "نگهداری" in rtitle or ("فنی" in rtitle and rrank <= 3):
                pm_candidates.append(int(p["id"]))
        if not pm_candidates:
            for p in all_staff:
                try:
                    perms = json.loads(p.get("permissions_json") or "{}")
                except (ValueError, TypeError):
                    perms = {}
                if perms.get("is_admin") or int(p.get("role_rank") or 99) <= 2:
                    pm_candidates.append(int(p["id"]))

        asset_resp_sup_ids: list[int] = []
        if asset_node_id:
            resp_rows = conn.execute(
                """
                SELECT ar.personnel_id, ar.responsibility_role
                FROM asset_responsibilities ar
                JOIN personnel p ON p.id = ar.personnel_id
                WHERE ar.asset_node_id = ? AND p.is_active = 1 AND COALESCE(p.is_developer, 0) = 0
                """,
                (int(asset_node_id),),
            ).fetchall()
            for rr in resp_rows:
                if rr["responsibility_role"] in ("supervisor", "primary"):
                    asset_resp_sup_ids.append(int(rr["personnel_id"]))

        def _sup_for(pid: int | None) -> list[int]:
            if not pid or pid not in staff_by_id:
                return []
            sup = staff_by_id[pid].get("supervisor_id")
            if sup and int(sup) in staff_by_id and int(sup) != pid:
                return [int(sup)]
            uppers = get_upper_manager_ids([pid], conn)
            return [uppers[0]] if uppers else []

        steps: list[dict[str, Any]] = []
        for idx, st in enumerate(chain_cfg):
            if not isinstance(st, dict):
                continue
            mode = str(st.get("approver_mode") or "creator_supervisor").strip()
            stage_title = str(st.get("stage_title") or f"مرحله {idx + 1}").strip()
            cand_ids: list[int] = []

            if mode == "person" and st.get("approver_id"):
                aid = int(st["approver_id"])
                if aid in staff_by_id:
                    cand_ids = [aid]
            elif mode == "role" and st.get("role_id"):
                rid = int(st["role_id"])
                cand_ids = [int(p["id"]) for p in all_staff if p.get("role_id") == rid]
            elif mode in ("creator_supervisor", "direct_supervisor"):
                cand_ids = _sup_for(creator_id or resolver_id)
            elif mode == "resolver_supervisor":
                cand_ids = _sup_for(resolver_id or creator_id)
                if not cand_ids and asset_resp_sup_ids:
                    cand_ids = [x for x in asset_resp_sup_ids if x != resolver_id][:2]
            elif mode == "pm_manager":
                cand_ids = list(pm_candidates)
            elif mode == "unit_manager":
                base_pid = resolver_id or creator_id
                if base_pid and base_pid in staff_by_id:
                    b_unit = staff_by_id[base_pid].get("org_unit_id")
                    b_rank = int(staff_by_id[base_pid].get("role_rank") or 99)
                    if b_unit:
                        cand_ids = [int(p["id"]) for p in all_staff if p.get("org_unit_id") == b_unit and int(p.get("role_rank") or 99) < b_rank]
            elif mode == "upper_manager":
                base_pid = resolver_id or creator_id
                if base_pid:
                    cand_ids = get_upper_manager_ids([base_pid], conn)

            if not cand_ids:
                cand_ids = [int(p["id"]) for p in all_staff if int(p.get("role_rank") or 99) <= 2]
            if not cand_ids:
                continue

            cand_names = [f"{staff_by_id[cid]['first_name']} {staff_by_id[cid]['last_name']}".strip() for cid in cand_ids if cid in staff_by_id]
            steps.append({
                "order": len(steps) + 1,
                "stage_title": stage_title,
                "approver_mode": mode,
                "candidate_approver_ids": cand_ids,
                "candidate_names": cand_names,
                "status": "pending",
                "actor_id": None,
                "actor_name": "",
                "acted_at": "",
                "notes": "",
            })
        return steps

    @staticmethod
    def list_action_templates(equipment_type: str | None = None) -> list[dict[str, Any]]:
        with get_connection() as conn:
            if equipment_type and equipment_type != "all":
                rows = conn.execute(
                    "SELECT * FROM action_templates WHERE equipment_type = ? ORDER BY id ASC",
                    (equipment_type,),
                ).fetchall()
            else:
                rows = conn.execute("SELECT * FROM action_templates ORDER BY equipment_type ASC, id ASC").fetchall()
            return [dict(r) for r in rows]

    @staticmethod
    def create_action_template(payload: dict[str, Any]) -> dict[str, Any]:
        equipment_type = str(payload.get("equipment_type") or "").strip()
        title = str(payload.get("title") or "").strip()
        if not equipment_type or not title:
            raise ValueError("نوع تجهیز و عنوان اقدام پیش‌فرض الزامی هستند.")
        default_minutes = int(payload.get("default_minutes") or 30)
        notes = str(payload.get("notes") or "").strip()

        with get_connection() as conn:
            conn.execute("INSERT OR IGNORE INTO equipment_types (name) VALUES (?)", (equipment_type,))
            cur = conn.execute(
                "INSERT INTO action_templates (equipment_type, title, default_minutes, notes) VALUES (?, ?, ?, ?)",
                (equipment_type, title, default_minutes, notes),
            )
            row = conn.execute("SELECT * FROM action_templates WHERE id = ?", (int(cur.lastrowid),)).fetchone()
            return dict(row)

    @staticmethod
    def delete_action_template(tpl_id: int) -> bool:
        with get_connection() as conn:
            cur = conn.execute("DELETE FROM action_templates WHERE id = ?", (tpl_id,))
            return cur.rowcount > 0

    # ---------------- PM Schedules ----------------
    @staticmethod
    def list_pm_schedules(user: dict[str, Any] | None = None) -> list[dict[str, Any]]:
        with get_connection() as conn:
            rows = conn.execute(
                """
                SELECT pm.*, a.name AS asset_name, a.code AS asset_code, a.equipment_type, a.category AS asset_category
                FROM pm_schedules pm
                JOIN assets_tree a ON a.id = pm.asset_node_id
                ORDER BY pm.next_due_date ASC, pm.id DESC
                """
            ).fetchall()
            out: list[dict[str, Any]] = []
            for r in rows:
                item = dict(r)
                item["checklist_items"] = _parse_json_list(item.get("checklist_items"))
                out.append(item)
            return filter_records_by_scope(
                out,
                user,
                conn,
                asset_id_field="asset_node_id",
                discipline_field="asset_category",
            )

    @staticmethod
    def create_pm_schedule(payload: dict[str, Any], user: dict[str, Any] | None = None) -> dict[str, Any]:
        asset_node_id = int(payload["asset_node_id"])
        title = str(payload.get("title", "")).strip()
        if not title:
            raise ValueError("عنوان برنامه PM الزامی است.")

        checklist = payload.get("checklist_items") or []
        if isinstance(checklist, str):
            checklist = [line.strip() for line in checklist.splitlines() if line.strip()]

        with get_connection() as conn:
            _assert_asset_writable(asset_node_id, user, conn)
            cur = conn.execute(
                """
                INSERT INTO pm_schedules
                (asset_node_id, title, frequency_type, interval_value, checklist_items, estimated_minutes, assigned_to, next_due_date, is_active)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    asset_node_id,
                    title,
                    str(payload.get("frequency_type") or "monthly"),
                    int(payload.get("interval_value") or 1),
                    json.dumps(checklist, ensure_ascii=False),
                    int(payload.get("estimated_minutes") or 60),
                    str(payload.get("assigned_to") or "").strip(),
                    str(payload.get("next_due_date") or datetime.now().strftime("%Y-%m-%d")),
                    1 if payload.get("is_active", True) else 0,
                ),
            )
            row = conn.execute(
                """
                SELECT pm.*, a.name AS asset_name, a.code AS asset_code, a.equipment_type
                FROM pm_schedules pm JOIN assets_tree a ON a.id = pm.asset_node_id
                WHERE pm.id = ?
                """,
                (int(cur.lastrowid),),
            ).fetchone()
            item = dict(row)
            item["checklist_items"] = _parse_json_list(item.get("checklist_items"))
            return item

    # ---------------- Work Orders ----------------
    @staticmethod
    def _enrich_work_order(
        row: Any,
        *,
        hide_parts: bool = False,
        user: dict[str, Any] | None = None,
        edit_count_map: dict[int, int] | None = None,
    ) -> dict[str, Any]:
        item = dict(row)
        item["doc_number"] = str(item.get("doc_number") or item.get("wo_number") or "")
        item["consumed_parts"] = [] if hide_parts else _parse_json_list(item.get("consumed_parts"))
        item["selected_actions"] = _parse_json_list(item.get("selected_actions"))
        assigned_ids = [int(x) for x in _parse_json_list(item.get("assigned_personnel_ids")) if str(x).isdigit()]
        item["assigned_personnel_ids"] = assigned_ids
        item["disciplines"] = _parse_disciplines(item.get("discipline") or item.get("asset_category"))
        item["closure_steps"] = _parse_json_list(item.pop("closure_steps_json", "[]"))
        item["progress_notes"] = _parse_json_list(item.pop("progress_notes_json", "[]"))
        item["is_archived"] = bool(item.get("is_archived"))
        item["closure_status"] = str(item.get("closure_status") or ("closed_archived" if item["is_archived"] else item.get("status") or "open"))
        item["closure_stage_index"] = int(item.get("closure_stage_index") or 0)
        item["due_date_jalali"] = iso_to_jalali_str(item.get("due_date"))
        item["completed_at_jalali"] = iso_to_jalali_str(item.get("completed_at"), with_time=True)
        item["created_at_jalali"] = iso_to_jalali_str(item.get("created_at"), with_time=True)
        if edit_count_map is not None:
            item["edit_count"] = int(edit_count_map.get(int(item["id"]), 0))
        try:
            cf = item.get("custom_fields")
            item["custom_fields"] = cf if isinstance(cf, dict) else json.loads(cf or "{}")
        except (ValueError, TypeError):
            item["custom_fields"] = {}

        uid = int(user["id"]) if user and user.get("id") else None
        unrestricted = is_unrestricted_user(user)
        c_steps = item["closure_steps"]
        c_idx = item["closure_stage_index"]
        active_step = c_steps[c_idx] if (0 <= c_idx < len(c_steps)) else None
        cand_ids = [int(x) for x in (active_step or {}).get("candidate_approver_ids", [])]
        item["can_approve_closure_stage"] = bool(
            item["closure_status"] == "pending_closure"
            and active_step is not None
            and (unrestricted or (uid is not None and uid in cand_ids) or user_can(user, "work_orders", "approve"))
        )
        item["can_user_edit"] = bool(
            unrestricted
            or user_can(user, "work_orders", "edit")
            or (uid is not None and (uid == item.get("created_by") or uid in assigned_ids))
        )
        item["can_user_progress"] = bool(
            not item["is_archived"]
            and (item["can_user_edit"] or (uid is not None and uid in assigned_ids))
        )
        return item

    @classmethod
    def list_work_orders(
        cls,
        status_filter: str = "all",
        user: dict[str, Any] | None = None,
        *,
        include_archived: bool = False,
    ) -> list[dict[str, Any]]:
        with get_connection() as conn:
            sql = """
                SELECT wo.*, a.name AS asset_name, a.code AS asset_code, a.equipment_type, a.category AS asset_category
                FROM work_orders wo
                JOIN assets_tree a ON a.id = wo.asset_node_id
            """
            clauses: list[str] = []
            params: list[Any] = []
            if not include_archived:
                clauses.append("COALESCE(wo.is_archived, 0) = 0")
            if status_filter and status_filter != "all":
                clauses.append("wo.status = ?")
                params.append(status_filter)
            if clauses:
                sql += " WHERE " + " AND ".join(clauses)
            sql += " ORDER BY CASE wo.status WHEN 'open' THEN 1 WHEN 'in_progress' THEN 2 WHEN 'pending_closure' THEN 3 WHEN 'completed' THEN 4 ELSE 5 END, wo.due_date ASC, wo.id DESC"
            rows = conn.execute(sql, params).fetchall()

            wo_ids = [int(r["id"]) for r in rows]
            edit_counts: dict[int, int] = {}
            if wo_ids:
                ph = ",".join("?" for _ in wo_ids)
                ec_rows = conn.execute(
                    f"SELECT entity_id, COUNT(*) AS c FROM document_edit_history WHERE entity_type = 'work_order' AND entity_id IN ({ph}) GROUP BY entity_id",
                    wo_ids,
                ).fetchall()
                edit_counts = {int(r["entity_id"]): int(r["c"]) for r in ec_rows}

            hide_parts = is_operator_hide_parts(user)
            out = [cls._enrich_work_order(r, hide_parts=hide_parts, user=user, edit_count_map=edit_counts) for r in rows]

            return filter_records_by_scope(
                out,
                user,
                conn,
                asset_id_field="asset_node_id",
                disciplines_list_field="disciplines",
            )

    @classmethod
    def create_work_order(cls, payload: dict[str, Any], user: dict[str, Any] | None = None) -> dict[str, Any]:
        asset_node_id = int(payload["asset_node_id"])
        title = str(payload.get("title", "")).strip()
        if not title:
            raise ValueError("عنوان دستور کار الزامی است.")

        consumed_parts = payload.get("consumed_parts") or []
        selected_actions = payload.get("selected_actions") or []
        assigned_pids = [int(x) for x in (payload.get("assigned_personnel_ids") or []) if str(x).isdigit()]
        discipline = str(payload.get("discipline") or "عمومی").strip()
        cf = payload.get("custom_fields")
        cf_json = json.dumps(cf if isinstance(cf, dict) else {}, ensure_ascii=False)
        due_date_iso = normalize_to_iso_date(str(payload.get("due_date") or datetime.now().strftime("%Y-%m-%d")).strip())[:10]
        creator_id = int(user["id"]) if user and user.get("id") else None
        creator_name = str(user.get("full_name") or user.get("username") or "").strip() if user else ""

        with get_connection() as conn:
            _assert_asset_writable(asset_node_id, user, conn)
            assigned_to_str = str(payload.get("assigned_to") or "").strip()
            if not assigned_to_str and assigned_pids:
                ph = ",".join("?" for _ in assigned_pids)
                p_rows = conn.execute(f"SELECT first_name, last_name FROM personnel WHERE id IN ({ph})", assigned_pids).fetchall()
                assigned_to_str = "، ".join(f"{r['first_name']} {r['last_name']}".strip() for r in p_rows)

            wo_number = str(payload.get("wo_number") or "").strip() or _next_wo_doc_number(conn)
            cur = conn.execute(
                """
                INSERT INTO work_orders
                (wo_number, doc_number, asset_node_id, pm_schedule_id, em_log_id, wo_type, discipline, title, description,
                 priority, status, assigned_to, assigned_personnel_ids, due_date, actual_work_hours,
                 consumed_parts, selected_actions, custom_fields,
                 created_by, created_by_name, is_archived, closure_status, closure_stage_index, closure_steps_json, progress_notes_json)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, 0, '[]', '[]')
                """,
                (
                    wo_number,
                    wo_number,
                    asset_node_id,
                    int(payload["pm_schedule_id"]) if payload.get("pm_schedule_id") else None,
                    int(payload["em_log_id"]) if payload.get("em_log_id") else None,
                    str(payload.get("wo_type") or "PM"),
                    discipline,
                    title,
                    str(payload.get("description") or "").strip(),
                    str(payload.get("priority") or "medium"),
                    str(payload.get("status") or "open"),
                    assigned_to_str,
                    json.dumps(assigned_pids, ensure_ascii=False),
                    due_date_iso,
                    float(payload.get("actual_work_hours") or 0),
                    json.dumps(consumed_parts, ensure_ascii=False),
                    json.dumps(selected_actions, ensure_ascii=False),
                    cf_json,
                    creator_id,
                    creator_name,
                    str(payload.get("status") or "open"),
                ),
            )
            new_wo_id = int(cur.lastrowid)

            for aid in assigned_pids:
                conn.execute(
                    """
                    INSERT INTO notifications
                    (recipient_personnel_id, work_order_id, asset_node_id, link_form, title, message, disciplines_json, notification_role)
                    VALUES (?, ?, ?, 'work_orders', ?, ?, '[]', 'technician')
                    """,
                    (
                        aid,
                        new_wo_id,
                        asset_node_id,
                        f"ارجاع دستور کار {wo_number}",
                        f"دستور کار «{title}» با شماره سند {wo_number} به شما ارجاع شد.",
                    ),
                )

            ArchiveRepository.record_edit_history(
                conn,
                entity_type="work_order",
                entity_id=new_wo_id,
                doc_number=wo_number,
                actor_user=user,
                channel="form_create",
                summary=f"ثبت اولیه دستور کار «{title}»",
                changes=[],
            )
            ArchiveRepository.record_archive(
                conn,
                category="pm_wo",
                action_type="created",
                entity_type="work_order",
                entity_id=new_wo_id,
                doc_number=wo_number,
                title=f"ایجاد دستور کار {wo_number}: {title}",
                summary=f"نوع: {payload.get('wo_type') or 'PM'} | اولویت: {payload.get('priority') or 'medium'} | مسئول: {assigned_to_str or 'تعیین‌نشده'}",
                actor_user=user,
                channel="form_create",
                asset_node_id=asset_node_id,
                discipline=discipline,
                details={"wo_type": payload.get("wo_type") or "PM", "assigned_personnel_ids": assigned_pids},
            )

            row = conn.execute(
                """
                SELECT wo.*, a.name AS asset_name, a.code AS asset_code, a.equipment_type, a.category AS asset_category
                FROM work_orders wo JOIN assets_tree a ON a.id = wo.asset_node_id
                WHERE wo.id = ?
                """,
                (new_wo_id,),
            ).fetchone()
            return cls._enrich_work_order(row, user=user, edit_count_map={new_wo_id: 1})

    @classmethod
    def update_work_order(
        cls,
        wo_id: int,
        payload: dict[str, Any],
        user: dict[str, Any] | None = None,
        channel: str = "form_edit",
    ) -> dict[str, Any]:
        with get_connection() as conn:
            existing = conn.execute("SELECT * FROM work_orders WHERE id = ?", (int(wo_id),)).fetchone()
            if not existing:
                raise ValueError("دستور کار یافت نشد.")
            ex_dict = dict(existing)
            assigned_ex = [int(x) for x in _parse_json_list(ex_dict.get("assigned_personnel_ids")) if str(x).isdigit()]
            uid = int(user["id"]) if user and user.get("id") else None
            is_actor_linked = uid is not None and (uid == ex_dict.get("created_by") or uid in assigned_ex)
            if not is_actor_linked:
                _assert_asset_writable(int(ex_dict["asset_node_id"]), user, conn)
            if user and not is_unrestricted_user(user) and not user_can(user, "work_orders", "edit") and not is_actor_linked:
                raise PermissionError("شما مجوز ویرایش این دستور کار را ندارید.")

            old_snap = {
                "title": ex_dict.get("title") or "",
                "description": ex_dict.get("description") or "",
                "wo_type": ex_dict.get("wo_type") or "PM",
                "priority": ex_dict.get("priority") or "medium",
                "status": ex_dict.get("status") or "open",
                "discipline": ex_dict.get("discipline") or "عمومی",
                "assigned_to": ex_dict.get("assigned_to") or "",
                "due_date": ex_dict.get("due_date") or "",
                "actual_work_hours": float(ex_dict.get("actual_work_hours") or 0),
                "selected_actions": _parse_json_list(ex_dict.get("selected_actions")),
                "consumed_parts": _parse_json_list(ex_dict.get("consumed_parts")),
            }

            new_title = str(payload.get("title") if "title" in payload else old_snap["title"]).strip() or old_snap["title"]
            new_desc = str(payload.get("description") if "description" in payload else old_snap["description"]).strip()
            new_type = str(payload.get("wo_type") if "wo_type" in payload else old_snap["wo_type"]).strip()
            new_prio = str(payload.get("priority") if "priority" in payload else old_snap["priority"]).strip()
            new_disc = str(payload.get("discipline") if "discipline" in payload else old_snap["discipline"]).strip()
            new_due = normalize_to_iso_date(str(payload.get("due_date") if "due_date" in payload else old_snap["due_date"]).strip())[:10]
            new_hours = float(payload["actual_work_hours"]) if payload.get("actual_work_hours") not in (None, "") else old_snap["actual_work_hours"]
            new_actions = payload["selected_actions"] if isinstance(payload.get("selected_actions"), list) else old_snap["selected_actions"]
            new_parts = payload["consumed_parts"] if isinstance(payload.get("consumed_parts"), list) else old_snap["consumed_parts"]

            if isinstance(payload.get("assigned_personnel_ids"), list):
                new_assigned_ids = [int(x) for x in payload["assigned_personnel_ids"] if str(x).isdigit()]
                if new_assigned_ids:
                    ph = ",".join("?" for _ in new_assigned_ids)
                    pr = conn.execute(f"SELECT first_name, last_name FROM personnel WHERE id IN ({ph})", new_assigned_ids).fetchall()
                    new_assigned_to = "، ".join(f"{r['first_name']} {r['last_name']}".strip() for r in pr)
                else:
                    new_assigned_to = str(payload.get("assigned_to") or "").strip()
            else:
                new_assigned_ids = assigned_ex
                new_assigned_to = str(payload.get("assigned_to") if "assigned_to" in payload else old_snap["assigned_to"]).strip()

            new_snap = {
                "title": new_title,
                "description": new_desc,
                "wo_type": new_type,
                "priority": new_prio,
                "status": str(payload.get("status") if "status" in payload else old_snap["status"]).strip(),
                "discipline": new_disc,
                "assigned_to": new_assigned_to,
                "due_date": new_due,
                "actual_work_hours": new_hours,
                "selected_actions": new_actions,
                "consumed_parts": new_parts,
            }
            changes = ArchiveRepository.compute_diff(old_snap, new_snap, WO_FIELD_LABELS)

            conn.execute(
                """
                UPDATE work_orders
                SET title = ?, description = ?, wo_type = ?, priority = ?, discipline = ?,
                    assigned_to = ?, assigned_personnel_ids = ?, due_date = ?, actual_work_hours = ?,
                    selected_actions = ?, consumed_parts = ?, updated_at = datetime('now')
                WHERE id = ?
                """,
                (
                    new_title,
                    new_desc,
                    new_type,
                    new_prio,
                    new_disc,
                    new_assigned_to,
                    json.dumps(new_assigned_ids, ensure_ascii=False),
                    new_due,
                    new_hours,
                    json.dumps(new_actions, ensure_ascii=False),
                    json.dumps(new_parts, ensure_ascii=False),
                    int(wo_id),
                ),
            )

            doc_no = str(ex_dict.get("doc_number") or ex_dict.get("wo_number") or "")
            summary = f"ویرایش دستور کار {doc_no}" + (f" ({len(changes)} فیلد تغییر یافت)" if changes else "")
            ArchiveRepository.record_edit_history(
                conn,
                entity_type="work_order",
                entity_id=int(wo_id),
                doc_number=doc_no,
                actor_user=user,
                channel=channel,
                summary=summary,
                changes=changes,
            )
            ArchiveRepository.record_archive(
                conn,
                category="pm_wo",
                action_type="edited",
                entity_type="work_order",
                entity_id=int(wo_id),
                doc_number=doc_no,
                title=f"ویرایش دستور کار {doc_no}: {new_title}",
                summary=summary,
                actor_user=user,
                channel=channel,
                asset_node_id=int(ex_dict["asset_node_id"]),
                discipline=new_disc,
                details={"changes": changes},
            )

            row = conn.execute(
                """
                SELECT wo.*, a.name AS asset_name, a.code AS asset_code, a.equipment_type, a.category AS asset_category
                FROM work_orders wo JOIN assets_tree a ON a.id = wo.asset_node_id
                WHERE wo.id = ?
                """,
                (int(wo_id),),
            ).fetchone()
            return cls._enrich_work_order(row, user=user)

    @classmethod
    def log_work_order_progress(
        cls,
        wo_id: int,
        payload: dict[str, Any],
        user: dict[str, Any] | None = None,
    ) -> dict[str, Any]:
        note = str(payload.get("note") or payload.get("action_taken") or "").strip()
        hours_added = float(payload.get("hours_spent") or payload.get("work_hours") or 0)
        if not note and hours_added <= 0:
            raise ValueError("شرح پیشرفت کار یا ساعت کارکرد باید وارد شود.")

        with get_connection() as conn:
            existing = conn.execute("SELECT * FROM work_orders WHERE id = ?", (int(wo_id),)).fetchone()
            if not existing:
                raise ValueError("دستور کار یافت نشد.")
            ex_dict = dict(existing)
            assigned_ids = [int(x) for x in _parse_json_list(ex_dict.get("assigned_personnel_ids")) if str(x).isdigit()]
            uid = int(user["id"]) if user and user.get("id") else None
            if not (is_unrestricted_user(user) or (uid and (uid in assigned_ids or uid == ex_dict.get("created_by"))) or user_can(user, "work_orders", "edit")):
                _assert_asset_writable(int(ex_dict["asset_node_id"]), user, conn)

            progress_list = _parse_json_list(ex_dict.get("progress_notes_json"))
            now_str = datetime.now().strftime("%Y-%m-%d %H:%M:%S")
            actor_name = str(user.get("full_name") or user.get("username") or "").strip() if user else "کاربر"
            entry = {
                "actor_id": uid,
                "actor_name": actor_name,
                "note": note,
                "hours_spent": round(max(0.0, hours_added), 2),
                "created_at": now_str,
                "created_at_jalali": iso_to_jalali_str(now_str, with_time=True),
            }
            progress_list.append(entry)

            prev_hours = float(ex_dict.get("actual_work_hours") or 0)
            new_hours = round(prev_hours + max(0.0, hours_added), 2)
            new_status = "in_progress" if ex_dict.get("status") == "open" else str(ex_dict.get("status") or "in_progress")

            actions = _parse_json_list(ex_dict.get("selected_actions"))
            if isinstance(payload.get("selected_actions"), list):
                actions = payload["selected_actions"]
            elif note and note not in actions:
                actions.append(note)

            parts = _parse_json_list(ex_dict.get("consumed_parts"))
            if isinstance(payload.get("consumed_parts"), list):
                parts = payload["consumed_parts"]

            conn.execute(
                """
                UPDATE work_orders
                SET status = ?, actual_work_hours = ?, selected_actions = ?, consumed_parts = ?,
                    progress_notes_json = ?, updated_at = datetime('now')
                WHERE id = ?
                """,
                (
                    new_status,
                    new_hours,
                    json.dumps(actions, ensure_ascii=False),
                    json.dumps(parts, ensure_ascii=False),
                    json.dumps(progress_list, ensure_ascii=False),
                    int(wo_id),
                ),
            )

            doc_no = str(ex_dict.get("doc_number") or ex_dict.get("wo_number") or "")
            changes = ArchiveRepository.compute_diff(
                {"actual_work_hours": prev_hours, "status": ex_dict.get("status")},
                {"actual_work_hours": new_hours, "status": new_status},
                WO_FIELD_LABELS,
            )
            if note:
                changes.append({"field": "progress_note", "label": "گزارش پیشرفت", "before": "—", "after": note})

            ArchiveRepository.record_edit_history(
                conn,
                entity_type="work_order",
                entity_id=int(wo_id),
                doc_number=doc_no,
                actor_user=user,
                channel="progress_update",
                summary=f"ثبت پیشرفت کار توسط {actor_name}",
                changes=changes,
            )
            ArchiveRepository.record_archive(
                conn,
                category="pm_wo",
                action_type="progress_updated",
                entity_type="work_order",
                entity_id=int(wo_id),
                doc_number=doc_no,
                title=f"ثبت پیشرفت دستور کار {doc_no}",
                summary=note or f"ثبت {hours_added} ساعت کارکرد",
                actor_user=user,
                channel="progress_update",
                asset_node_id=int(ex_dict["asset_node_id"]),
                discipline=str(ex_dict.get("discipline") or ""),
                details={"entry": entry},
            )

            row = conn.execute(
                """
                SELECT wo.*, a.name AS asset_name, a.code AS asset_code, a.equipment_type, a.category AS asset_category
                FROM work_orders wo JOIN assets_tree a ON a.id = wo.asset_node_id
                WHERE wo.id = ?
                """,
                (int(wo_id),),
            ).fetchone()
            return cls._enrich_work_order(row, user=user)

    @classmethod
    def _finalize_work_order_closure_conn(
        cls,
        conn: Any,
        existing: dict[str, Any],
        actor_user: dict[str, Any] | None = None,
        *,
        completed_at: str | None = None,
        final_notes: str = "",
        closure_steps: list[dict[str, Any]] | None = None,
        stage_index: int = 0,
    ) -> dict[str, Any]:
        wo_id = int(existing["id"])
        was_completed = bool(existing.get("is_archived")) or existing.get("status") == "completed"
        comp_at = completed_at or existing.get("completed_at") or datetime.now().strftime("%Y-%m-%d %H:%M:%S")
        doc_no = str(existing.get("doc_number") or existing.get("wo_number") or "")

        if not was_completed:
            parts = _parse_json_list(existing.get("consumed_parts"))
            doc_items: list[dict[str, Any]] = []
            for p in parts:
                if p.get("delivered_via_requisition") or p.get("already_deducted") or p.get("doc_number") or p.get("req_number"):
                    continue
                pid = p.get("part_id")
                qty = float(p.get("qty") or 0)
                if pid and qty > 0:
                    prow = conn.execute("SELECT id, part_code, name, quantity, unit FROM spare_parts WHERE id = ?", (int(pid),)).fetchone()
                    if prow:
                        prev_q = float(prow["quantity"] or 0)
                        new_q = max(0.0, prev_q - qty)
                        conn.execute(
                            "UPDATE spare_parts SET quantity = ?, updated_at = datetime('now') WHERE id = ?",
                            (new_q, int(pid)),
                        )
                        doc_items.append({
                            "spare_part_id": int(pid),
                            "part_code": str(prow["part_code"] or ""),
                            "part_name": str(prow["name"] or ""),
                            "qty_delta": round(new_q - prev_q, 3),
                            "qty_before": prev_q,
                            "qty_after": new_q,
                            "unit": str(prow["unit"] or "عدد"),
                            "notes": f"مصرف مستقیم در دستور کار {doc_no}",
                        })
            if doc_items:
                from .warehouse_repo import WarehouseRepository

                WarehouseRepository._create_document_in_conn(
                    conn,
                    doc_type="issue",
                    title=f"خروج مستقیم قطعات دستور کار {doc_no}",
                    items=doc_items,
                    actor_user=actor_user,
                    notes=f"خروج قطعات مصرف‌شده در بستن دستور کار {doc_no}",
                    ref_type="work_order",
                    ref_id=wo_id,
                    reference_code=doc_no,
                    apply_stock_update=False,
                )
            conn.execute(
                "UPDATE assets_tree SET status = 'operational', updated_at = datetime('now') WHERE id = ? AND status != 'operational'",
                (existing["asset_node_id"],),
            )

        steps_val = closure_steps if closure_steps is not None else _parse_json_list(existing.get("closure_steps_json"))
        conn.execute(
            """
            UPDATE work_orders
            SET status = 'completed',
                completed_at = ?,
                is_archived = 1,
                closure_status = 'closed_archived',
                closure_stage_index = ?,
                closure_steps_json = ?,
                updated_at = datetime('now')
            WHERE id = ?
            """,
            (comp_at, stage_index, json.dumps(steps_val, ensure_ascii=False), wo_id),
        )

        # Ensure Work Report exists for this finalized Work Order
        actions = _parse_json_list(existing.get("selected_actions"))
        action_text = "، ".join(str(a) for a in actions) if actions else (final_notes or str(existing.get("description") or "انجام دستور کار"))
        resolver_id = existing.get("resolved_by") or (int(actor_user["id"]) if actor_user and actor_user.get("id") else existing.get("created_by"))
        resolver_name = str(
            existing.get("resolved_by_name")
            or (actor_user.get("full_name") if actor_user else "")
            or existing.get("assigned_to")
            or existing.get("created_by_name")
            or ""
        ).strip()

        wr_existing = conn.execute("SELECT id FROM work_reports WHERE work_order_id = ?", (wo_id,)).fetchone()
        if not wr_existing:
            conn.execute(
                """
                INSERT INTO work_reports
                (personnel_id, personnel_name, asset_node_id, work_order_id, em_log_id, report_type, discipline,
                 title, stop_started_at, stop_ended_at, downtime_minutes, work_started_at, work_ended_at,
                 work_hours, stop_reason, action_taken, notes)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, '', ?, 0, ?, ?, ?, ?, ?, ?)
                """,
                (
                    int(resolver_id) if resolver_id else None,
                    resolver_name,
                    int(existing["asset_node_id"]),
                    wo_id,
                    existing.get("em_log_id"),
                    str(existing.get("wo_type") or "PM"),
                    str(existing.get("discipline") or "عمومی"),
                    str(existing.get("title") or ""),
                    comp_at,
                    str(existing.get("created_at") or comp_at),
                    comp_at,
                    float(existing.get("actual_work_hours") or 0),
                    str(existing.get("description") or ""),
                    action_text,
                    final_notes or f"بایگانی پس از تایید نهایی سند {doc_no}",
                ),
            )

        # If linked to an EM log, also finalize that EM log if pending closure
        em_id = existing.get("em_log_id")
        if em_id:
            conn.execute(
                """
                UPDATE em_logs
                SET is_archived = 1, closure_status = 'closed_archived', ended_at = COALESCE(ended_at, ?)
                WHERE id = ? AND COALESCE(is_archived, 0) = 0
                """,
                (comp_at, int(em_id)),
            )

        ArchiveRepository.record_edit_history(
            conn,
            entity_type="work_order",
            entity_id=wo_id,
            doc_number=doc_no,
            actor_user=actor_user,
            channel="closure_review",
            summary=f"تایید نهایی، خروج از لیست فعال و انتقال به گزارش کار و بایگانی ({doc_no})",
            changes=[{"field": "closure_status", "label": "وضعیت بستن", "before": str(existing.get("closure_status") or existing.get("status")), "after": "بسته‌شده و بایگانی"}],
        )
        ArchiveRepository.record_archive(
            conn,
            category="pm_wo",
            action_type="closed_archived",
            entity_type="work_order",
            entity_id=wo_id,
            doc_number=doc_no,
            title=f"بستن نهایی دستور کار {doc_no}: {existing.get('title') or ''}",
            summary=action_text,
            actor_user=actor_user,
            channel="closure_review",
            asset_node_id=int(existing["asset_node_id"]),
            discipline=str(existing.get("discipline") or ""),
            details={
                "actual_work_hours": float(existing.get("actual_work_hours") or 0),
                "closure_steps": steps_val,
                "resolver_name": resolver_name,
            },
            event_date=comp_at,
        )

        row = conn.execute(
            """
            SELECT wo.*, a.name AS asset_name, a.code AS asset_code, a.equipment_type, a.category AS asset_category
            FROM work_orders wo JOIN assets_tree a ON a.id = wo.asset_node_id
            WHERE wo.id = ?
            """,
            (wo_id,),
        ).fetchone()
        return cls._enrich_work_order(row, user=actor_user)

    @classmethod
    def submit_work_order_closure(
        cls,
        wo_id: int,
        payload: dict[str, Any] | None = None,
        user: dict[str, Any] | None = None,
    ) -> dict[str, Any]:
        payload = dict(payload or {})
        with get_connection() as conn:
            existing = conn.execute("SELECT * FROM work_orders WHERE id = ?", (int(wo_id),)).fetchone()
            if not existing:
                raise ValueError("دستور کار یافت نشد.")
            ex_dict = dict(existing)
            assigned_ids = [int(x) for x in _parse_json_list(ex_dict.get("assigned_personnel_ids")) if str(x).isdigit()]
            uid = int(user["id"]) if user and user.get("id") else None
            is_actor_linked = uid is not None and (uid == ex_dict.get("created_by") or uid in assigned_ids)
            if not is_actor_linked:
                _assert_asset_writable(int(ex_dict["asset_node_id"]), user, conn)

            resolver_id = int(payload.get("resolved_by") or (uid if uid else (assigned_ids[0] if assigned_ids else 0)) or 0) or None
            resolver_name = str(payload.get("resolved_by_name") or (user.get("full_name") if user else "") or ex_dict.get("assigned_to") or "").strip()
            final_hours = float(payload["actual_work_hours"]) if payload.get("actual_work_hours") not in (None, "") else float(ex_dict.get("actual_work_hours") or 0)
            notes = str(payload.get("notes") or "").strip()

            if isinstance(payload.get("selected_actions"), list):
                ex_dict["selected_actions"] = json.dumps(payload["selected_actions"], ensure_ascii=False)
                conn.execute("UPDATE work_orders SET selected_actions = ? WHERE id = ?", (ex_dict["selected_actions"], int(wo_id)))
            if isinstance(payload.get("consumed_parts"), list):
                ex_dict["consumed_parts"] = json.dumps(payload["consumed_parts"], ensure_ascii=False)
                conn.execute("UPDATE work_orders SET consumed_parts = ? WHERE id = ?", (ex_dict["consumed_parts"], int(wo_id)))

            conn.execute(
                "UPDATE work_orders SET actual_work_hours = ?, resolved_by = ?, resolved_by_name = ? WHERE id = ?",
                (final_hours, resolver_id, resolver_name, int(wo_id)),
            )
            ex_dict["actual_work_hours"] = final_hours
            ex_dict["resolved_by"] = resolver_id
            ex_dict["resolved_by_name"] = resolver_name

            steps = cls._resolve_closure_steps(
                conn,
                creator_id=ex_dict.get("created_by"),
                resolver_id=resolver_id,
                asset_node_id=int(ex_dict["asset_node_id"]),
                chain_override=payload.get("closure_chain"),
            )
            bypass = bool(payload.get("bypass_closure_chain")) and is_unrestricted_user(user)
            if not steps or bypass:
                return cls._finalize_work_order_closure_conn(
                    conn,
                    ex_dict,
                    user,
                    final_notes=notes,
                    closure_steps=[],
                    stage_index=0,
                )

            doc_no = str(ex_dict.get("doc_number") or ex_dict.get("wo_number") or "")
            conn.execute(
                """
                UPDATE work_orders
                SET status = 'pending_closure',
                    closure_status = 'pending_closure',
                    closure_stage_index = 0,
                    closure_steps_json = ?,
                    updated_at = datetime('now')
                WHERE id = ?
                """,
                (json.dumps(steps, ensure_ascii=False), int(wo_id)),
            )

            for aid in steps[0]["candidate_approver_ids"]:
                conn.execute(
                    """
                    INSERT INTO notifications
                    (recipient_personnel_id, work_order_id, asset_node_id, link_form, title, message, disciplines_json, notification_role)
                    VALUES (?, ?, ?, 'work_orders', ?, ?, '[]', 'approver')
                    """,
                    (
                        aid,
                        int(wo_id),
                        int(ex_dict["asset_node_id"]),
                        f"تایید بستن دستور کار {doc_no}",
                        f"دستور کار «{ex_dict['title']}» توسط {resolver_name or 'مجری'} تکمیل شد و در مرحله «{steps[0]['stage_title']}» منتظر تایید شماست.",
                    ),
                )

            ArchiveRepository.record_edit_history(
                conn,
                entity_type="work_order",
                entity_id=int(wo_id),
                doc_number=doc_no,
                actor_user=user,
                channel="closure_submit",
                summary=f"ارسال جهت تایید بستن ({steps[0]['stage_title']})",
                changes=[{"field": "closure_status", "label": "وضعیت بستن", "before": str(ex_dict.get("status") or ""), "after": "در انتظار تایید سلسله‌مراتب بستن"}],
            )
            ArchiveRepository.record_archive(
                conn,
                category="pm_wo",
                action_type="closure_submitted",
                entity_type="work_order",
                entity_id=int(wo_id),
                doc_number=doc_no,
                title=f"درخواست بستن دستور کار {doc_no}",
                summary=f"مرحله اول: {steps[0]['stage_title']} | {notes}".strip(" |"),
                actor_user=user,
                channel="closure_submit",
                asset_node_id=int(ex_dict["asset_node_id"]),
                discipline=str(ex_dict.get("discipline") or ""),
                details={"steps": steps},
            )

            row = conn.execute(
                """
                SELECT wo.*, a.name AS asset_name, a.code AS asset_code, a.equipment_type, a.category AS asset_category
                FROM work_orders wo JOIN assets_tree a ON a.id = wo.asset_node_id
                WHERE wo.id = ?
                """,
                (int(wo_id),),
            ).fetchone()
            return cls._enrich_work_order(row, user=user)

    @classmethod
    def review_work_order_closure(
        cls,
        wo_id: int,
        decision: str,
        notes: str = "",
        user: dict[str, Any] | None = None,
    ) -> dict[str, Any]:
        if not user:
            raise PermissionError("احراز هویت برای تایید مرحله بستن الزامی است.")
        dec = "approve" if str(decision or "approve").strip().lower() in ("approve", "approved") else "reject"
        uid = int(user["id"])
        uname = str(user.get("full_name") or user.get("username") or "").strip()

        with get_connection() as conn:
            existing = conn.execute("SELECT * FROM work_orders WHERE id = ?", (int(wo_id),)).fetchone()
            if not existing:
                raise ValueError("دستور کار یافت نشد.")
            ex_dict = dict(existing)
            if ex_dict.get("closure_status") != "pending_closure":
                raise ValueError("این دستور کار در مرحله تایید بستن قرار ندارد.")
            steps = _parse_json_list(ex_dict.get("closure_steps_json"))
            idx = int(ex_dict.get("closure_stage_index") or 0)
            if idx < 0 or idx >= len(steps):
                return cls._finalize_work_order_closure_conn(conn, ex_dict, user, final_notes=notes, closure_steps=steps, stage_index=idx)

            step = steps[idx]
            cand_ids = [int(x) for x in step.get("candidate_approver_ids", [])]
            if not is_unrestricted_user(user) and uid not in cand_ids and not user_can(user, "work_orders", "approve"):
                raise PermissionError("شما مجاز به تایید یا عودت این مرحله از بستن دستور کار نیستید.")

            now_str = datetime.now().strftime("%Y-%m-%d %H:%M:%S")
            step["status"] = "approved" if dec == "approve" else "rejected"
            step["actor_id"] = uid
            step["actor_name"] = uname
            step["acted_at"] = now_str
            step["notes"] = str(notes or "").strip()
            steps[idx] = step
            doc_no = str(ex_dict.get("doc_number") or ex_dict.get("wo_number") or "")

            if dec == "reject":
                conn.execute(
                    """
                    UPDATE work_orders
                    SET status = 'in_progress',
                        closure_status = 'rejected',
                        closure_steps_json = ?,
                        updated_at = datetime('now')
                    WHERE id = ?
                    """,
                    (json.dumps(steps, ensure_ascii=False), int(wo_id)),
                )
                target_notify = set(_parse_json_list(ex_dict.get("assigned_personnel_ids")))
                if ex_dict.get("resolved_by"):
                    target_notify.add(int(ex_dict["resolved_by"]))
                if ex_dict.get("created_by"):
                    target_notify.add(int(ex_dict["created_by"]))
                for rid in target_notify:
                    if str(rid).isdigit():
                        conn.execute(
                            """
                            INSERT INTO notifications
                            (recipient_personnel_id, work_order_id, asset_node_id, link_form, title, message, disciplines_json, notification_role)
                            VALUES (?, ?, ?, 'work_orders', ?, ?, '[]', 'technician')
                            """,
                            (
                                int(rid),
                                int(wo_id),
                                int(ex_dict["asset_node_id"]),
                                f"عودت بستن دستور کار {doc_no}",
                                f"درخواست بستن «{ex_dict['title']}» در مرحله «{step['stage_title']}» توسط {uname} برگشت داده شد: {notes or 'نیاز به اصلاح'}",
                            ),
                        )
                ArchiveRepository.record_edit_history(
                    conn,
                    entity_type="work_order",
                    entity_id=int(wo_id),
                    doc_number=doc_no,
                    actor_user=user,
                    channel="closure_review",
                    summary=f"عودت درخواست بستن در مرحله «{step['stage_title']}»",
                    changes=[{"field": "closure_status", "label": "نتیجه بررسی", "before": "در انتظار تایید", "after": f"عودت داده شد ({notes or 'نیاز به بررسی'})"}],
                )
                ArchiveRepository.record_archive(
                    conn,
                    category="pm_wo",
                    action_type="closure_rejected",
                    entity_type="work_order",
                    entity_id=int(wo_id),
                    doc_number=doc_no,
                    title=f"عودت بستن دستور کار {doc_no}",
                    summary=f"مرحله: {step['stage_title']} | {notes}",
                    actor_user=user,
                    channel="closure_review",
                    asset_node_id=int(ex_dict["asset_node_id"]),
                    discipline=str(ex_dict.get("discipline") or ""),
                )
            elif idx + 1 < len(steps):
                next_idx = idx + 1
                conn.execute(
                    """
                    UPDATE work_orders
                    SET closure_stage_index = ?,
                        closure_steps_json = ?,
                        updated_at = datetime('now')
                    WHERE id = ?
                    """,
                    (next_idx, json.dumps(steps, ensure_ascii=False), int(wo_id)),
                )
                for aid in steps[next_idx]["candidate_approver_ids"]:
                    conn.execute(
                        """
                        INSERT INTO notifications
                        (recipient_personnel_id, work_order_id, asset_node_id, link_form, title, message, disciplines_json, notification_role)
                        VALUES (?, ?, ?, 'work_orders', ?, ?, '[]', 'approver')
                        """,
                        (
                            aid,
                            int(wo_id),
                            int(ex_dict["asset_node_id"]),
                            f"ارجاع مرحله بعد بستن دستور کار {doc_no}",
                            f"دستور کار «{ex_dict['title']}» به مرحله «{steps[next_idx]['stage_title']}» ارجاع شد.",
                        ),
                    )
                ArchiveRepository.record_edit_history(
                    conn,
                    entity_type="work_order",
                    entity_id=int(wo_id),
                    doc_number=doc_no,
                    actor_user=user,
                    channel="closure_review",
                    summary=f"تایید مرحله «{step['stage_title']}» و ارسال به مرحله بعد",
                    changes=[{"field": "closure_stage", "label": step["stage_title"], "before": "در انتظار", "after": f"تایید توسط {uname}"}],
                )
                ArchiveRepository.record_archive(
                    conn,
                    category="pm_wo",
                    action_type="closure_approved",
                    entity_type="work_order",
                    entity_id=int(wo_id),
                    doc_number=doc_no,
                    title=f"تایید مرحله بستن دستور کار {doc_no}",
                    summary=f"{step['stage_title']} توسط {uname} تایید شد.",
                    actor_user=user,
                    channel="closure_review",
                    asset_node_id=int(ex_dict["asset_node_id"]),
                    discipline=str(ex_dict.get("discipline") or ""),
                )
            else:
                return cls._finalize_work_order_closure_conn(
                    conn,
                    ex_dict,
                    user,
                    final_notes=notes,
                    closure_steps=steps,
                    stage_index=idx,
                )

            row = conn.execute(
                """
                SELECT wo.*, a.name AS asset_name, a.code AS asset_code, a.equipment_type, a.category AS asset_category
                FROM work_orders wo JOIN assets_tree a ON a.id = wo.asset_node_id
                WHERE wo.id = ?
                """,
                (int(wo_id),),
            ).fetchone()
            return cls._enrich_work_order(row, user=user)

    @classmethod
    def update_work_order_status(cls, wo_id: int, new_status: str, user: dict[str, Any] | None = None) -> dict[str, Any]:
        if new_status == "completed":
            return cls.submit_work_order_closure(wo_id, {}, user=user)

        with get_connection() as conn:
            existing = conn.execute("SELECT * FROM work_orders WHERE id = ?", (wo_id,)).fetchone()
            if not existing:
                raise ValueError("دستور کار یافت نشد.")
            _assert_asset_writable(int(existing["asset_node_id"]), user, conn)
            prev_status = str(existing["status"] or "open")
            conn.execute(
                "UPDATE work_orders SET status = ?, closure_status = ?, updated_at = datetime('now') WHERE id = ?",
                (new_status, new_status, wo_id),
            )
            doc_no = str(existing["doc_number"] or existing["wo_number"] or "")
            ArchiveRepository.record_edit_history(
                conn,
                entity_type="work_order",
                entity_id=int(wo_id),
                doc_number=doc_no,
                actor_user=user,
                channel="status_change",
                summary=f"تغییر وضعیت دستور کار از {prev_status} به {new_status}",
                changes=[{"field": "status", "label": "وضعیت", "before": prev_status, "after": new_status}],
            )
            row = conn.execute(
                """
                SELECT wo.*, a.name AS asset_name, a.code AS asset_code, a.equipment_type, a.category AS asset_category
                FROM work_orders wo JOIN assets_tree a ON a.id = wo.asset_node_id
                WHERE wo.id = ?
                """,
                (wo_id,),
            ).fetchone()
            return cls._enrich_work_order(row, user=user)

    # ---------------- Auto-Dispatch Preview & Notifications (Leave/Swap Aware) ----------------
    @classmethod
    def _compute_dispatch(
        cls,
        conn: Any,
        asset_node_id: int,
        disciplines: list[str],
        dt_str: str | None = None,
    ) -> dict[str, Any]:
        if dt_str:
            try:
                dt = datetime.fromisoformat(str(dt_str).replace("T", " ")[:19])
            except ValueError:
                dt = datetime.now()
        else:
            dt = datetime.now()

        active_codes_map = ShiftEngine.get_active_shift_code_ids_at(dt, conn)
        active_code_ids = set(active_codes_map.keys())
        leave_overrides = ShiftEngine.get_leave_overrides_for_date(dt.date().isoformat(), conn)

        all_assets = [dict(r) for r in conn.execute("SELECT id, parent_id, name, code, category FROM assets_tree").fetchall()]
        assets_by_id = {int(a["id"]): a for a in all_assets}
        ancestor_ids: set[int] = set()
        curr = assets_by_id.get(int(asset_node_id))
        guard = 0
        while curr is not None and guard < 40:
            ancestor_ids.add(int(curr["id"]))
            pid = curr.get("parent_id")
            curr = assets_by_id.get(int(pid)) if pid else None
            guard += 1

        resp_rows = conn.execute(
            "SELECT asset_node_id, personnel_id, responsibility_title FROM asset_responsibilities"
        ).fetchall()
        resp_by_person: dict[int, list[dict[str, Any]]] = {}
        for rr in resp_rows:
            if int(rr["asset_node_id"]) in ancestor_ids:
                resp_by_person.setdefault(int(rr["personnel_id"]), []).append(dict(rr))

        people = conn.execute(
            """
            SELECT p.id, p.first_name, p.last_name, p.personnel_code, p.role_id, p.shift_code_id,
                   p.org_unit_id, p.supervisor_id, p.discipline_scope, p.scoped_asset_ids,
                   p.responsibilities, p.is_developer,
                   r.title AS role_title, COALESCE(r.hierarchy_rank, 99) AS role_rank,
                   sc.code AS shift_code, sc.label AS shift_code_label,
                   ou.name AS org_unit_name
            FROM personnel p
            LEFT JOIN org_roles r ON r.id = p.role_id
            LEFT JOIN shift_codes sc ON sc.id = p.shift_code_id
            LEFT JOIN org_units ou ON ou.id = p.org_unit_id
            WHERE p.is_active = 1
              AND COALESCE(p.approval_status, 'approved') = 'approved'
              AND COALESCE(p.is_developer, 0) = 0
            ORDER BY COALESCE(r.hierarchy_rank, 99) ASC, p.id ASC
            """
        ).fetchall()
        people_by_id = {int(r["id"]): dict(r) for r in people}

        want_discs = {d.strip() for d in disciplines if d.strip() and d.strip() != "عمومی"}

        matched_techs: list[dict[str, Any]] = []
        fallback_techs: list[dict[str, Any]] = []
        seen_ids: set[int] = set()

        for prow in people:
            p = dict(prow)
            pid = int(p["id"])
            p_scoped = set(parse_scoped_asset_ids(p.get("scoped_asset_ids")))
            has_resp_on_asset = pid in resp_by_person
            in_scoped_assets = bool(p_scoped & ancestor_ids)

            role_rank = int(p.get("role_rank") or 99)
            if not (has_resp_on_asset or in_scoped_assets):
                if p_scoped or role_rank < 5:
                    continue

            p_disc_raw = str(p.get("discipline_scope") or "همه").strip()
            p_discs = {x.strip() for x in p_disc_raw.replace("،", ",").split(",") if x.strip()}
            resp_titles = " ".join(r.get("responsibility_title", "") for r in resp_by_person.get(pid, []))

            disc_match = False
            if not want_discs or "همه" in want_discs:
                disc_match = True
            elif p_discs & want_discs:
                disc_match = True
            elif any(d in resp_titles for d in want_discs):
                disc_match = True
            elif "همه" in p_discs and (has_resp_on_asset or in_scoped_assets) and role_rank >= 5:
                disc_match = True

            if not disc_match:
                continue

            scid = p.get("shift_code_id")
            scid_int = int(scid) if scid else None
            on_shift = scid_int in active_code_ids if scid_int else False
            slot_info = active_codes_map.get(scid_int, {}) if scid_int else {}

            # Check if person is on approved Leave or Shift Swap -> resolve to Replacement Person!
            lv = leave_overrides.get(pid)
            effective_pid = pid
            effective_person = p
            replaced_for_name = ""
            if lv:
                rep_id = lv.get("replacement_personnel_id")
                if not rep_id or rep_id not in people_by_id:
                    # On leave without valid replacement -> skip auto-tagging absent worker
                    continue
                effective_pid = rep_id
                effective_person = people_by_id[rep_id]
                replaced_for_name = f"{p['first_name']} {p['last_name']}".strip()

            if effective_pid in seen_ids:
                continue
            seen_ids.add(effective_pid)

            entry = {
                "id": effective_pid,
                "full_name": f"{effective_person['first_name']} {effective_person['last_name']}".strip(),
                "personnel_code": effective_person["personnel_code"],
                "role_title": effective_person.get("role_title") or "",
                "role_rank": int(effective_person.get("role_rank") or role_rank),
                "org_unit_name": effective_person.get("org_unit_name") or "",
                "discipline_scope": str(effective_person.get("discipline_scope") or p_disc_raw),
                "shift_code": p["shift_code"] or "",
                "shift_code_id": scid_int,
                "on_shift_now": on_shift,
                "active_slot_label": slot_info.get("slot_label", ""),
                "linked_directly": has_resp_on_asset,
                "replaced_for_name": replaced_for_name,
                "responsibility_titles": [r["responsibility_title"] for r in resp_by_person.get(pid, [])],
            }

            if role_rank >= 5 or has_resp_on_asset:
                matched_techs.append(entry)
            else:
                fallback_techs.append(entry)

        candidates = matched_techs if matched_techs else fallback_techs
        candidates.sort(key=lambda c: (0 if c["on_shift_now"] else 1, 0 if c["linked_directly"] else 1, -c["role_rank"], c["id"]))

        on_shift_ids = [c["id"] for c in candidates if c["on_shift_now"]]
        auto_tagged_ids = on_shift_ids if on_shift_ids else [c["id"] for c in candidates[:3]]

        upper_mgr_ids = get_upper_manager_ids(auto_tagged_ids, conn)
        upper_managers: list[dict[str, Any]] = []
        if upper_mgr_ids:
            ph = ",".join("?" for _ in upper_mgr_ids)
            mgr_rows = conn.execute(
                f"""
                SELECT p.id, p.first_name, p.last_name, p.personnel_code,
                       r.title AS role_title, COALESCE(r.hierarchy_rank, 99) AS role_rank,
                       ou.name AS org_unit_name
                FROM personnel p
                LEFT JOIN org_roles r ON r.id = p.role_id
                LEFT JOIN org_units ou ON ou.id = p.org_unit_id
                WHERE p.id IN ({ph}) AND COALESCE(p.is_developer, 0) = 0
                ORDER BY COALESCE(r.hierarchy_rank, 99) ASC, p.id ASC
                """,
                upper_mgr_ids,
            ).fetchall()
            upper_managers = [
                {
                    "id": int(m["id"]),
                    "full_name": f"{m['first_name']} {m['last_name']}".strip(),
                    "personnel_code": m["personnel_code"],
                    "role_title": m["role_title"] or "",
                    "role_rank": int(m["role_rank"]),
                    "org_unit_name": m["org_unit_name"] or "",
                }
                for m in mgr_rows
            ]

        return {
            "reference_datetime": dt.strftime("%Y-%m-%d %H:%M"),
            "disciplines": disciplines,
            "active_shift_codes": list(active_codes_map.values()),
            "matched_technicians": candidates,
            "auto_tagged_ids": auto_tagged_ids,
            "upper_managers": upper_managers,
        }

    @classmethod
    def preview_em_dispatch(
        cls,
        asset_node_id: int,
        disciplines: list[str] | str | None = None,
        dt_str: str | None = None,
    ) -> dict[str, Any]:
        disc_list = _parse_disciplines(disciplines)
        with get_connection() as conn:
            return cls._compute_dispatch(conn, asset_node_id, disc_list, dt_str)

    # ---------------- Emergency Breakdowns (EM) ----------------
    @staticmethod
    def _enrich_em_log(
        row: Any,
        people_map: dict[int, str],
        *,
        user: dict[str, Any] | None = None,
        edit_count_map: dict[int, int] | None = None,
    ) -> dict[str, Any]:
        d = dict(row)
        d["doc_number"] = str(d.get("doc_number") or f"EM-{int(d['id']):04d}")
        d["disciplines"] = _parse_disciplines(d.get("disciplines_json") or d.get("asset_category"))
        raw_pids = _parse_json_list(d.get("tagged_personnel_ids"))
        tagged_ids = [int(x) for x in raw_pids if str(x).isdigit()]
        d["tagged_personnel_ids"] = tagged_ids
        d["tagged_personnel_names"] = [people_map[pid] for pid in tagged_ids if pid in people_map]
        d["closure_steps"] = _parse_json_list(d.pop("closure_steps_json", "[]"))
        d["progress_notes"] = _parse_json_list(d.pop("progress_notes_json", "[]"))
        d["is_archived"] = bool(d.get("is_archived"))
        d["closure_status"] = str(
            d.get("closure_status")
            or ("closed_archived" if d["is_archived"] else ("pending_closure" if d.get("ended_at") and d["closure_steps"] else "open"))
        )
        d["closure_stage_index"] = int(d.get("closure_stage_index") or 0)
        d["started_at_jalali"] = iso_to_jalali_str(d.get("started_at"), with_time=True)
        d["ended_at_jalali"] = iso_to_jalali_str(d.get("ended_at"), with_time=True)
        d["created_at_jalali"] = iso_to_jalali_str(d.get("created_at"), with_time=True)
        if edit_count_map is not None:
            d["edit_count"] = int(edit_count_map.get(int(d["id"]), 0))
        try:
            cf = d.get("custom_fields")
            d["custom_fields"] = cf if isinstance(cf, dict) else json.loads(cf or "{}")
        except (ValueError, TypeError):
            d["custom_fields"] = {}

        uid = int(user["id"]) if user and user.get("id") else None
        unrestricted = is_unrestricted_user(user)
        c_steps = d["closure_steps"]
        c_idx = d["closure_stage_index"]
        active_step = c_steps[c_idx] if (0 <= c_idx < len(c_steps)) else None
        cand_ids = [int(x) for x in (active_step or {}).get("candidate_approver_ids", [])]
        d["can_approve_closure_stage"] = bool(
            d["closure_status"] == "pending_closure"
            and active_step is not None
            and (unrestricted or (uid is not None and uid in cand_ids) or user_can(user, "em_logs", "approve"))
        )
        d["can_user_edit"] = bool(
            unrestricted
            or user_can(user, "em_logs", "edit")
            or (uid is not None and (uid == d.get("created_by") or uid in tagged_ids))
        )
        d["can_user_progress"] = bool(
            not d["is_archived"]
            and (d["can_user_edit"] or (uid is not None and uid in tagged_ids))
        )
        return d

    @classmethod
    def list_em_logs(cls, user: dict[str, Any] | None = None, *, include_archived: bool = False) -> list[dict[str, Any]]:
        with get_connection() as conn:
            where_sql = "" if include_archived else "WHERE COALESCE(em.is_archived, 0) = 0"
            rows = conn.execute(
                f"""
                SELECT em.*, a.name AS asset_name, a.code AS asset_code, a.category AS asset_category,
                       wo.wo_number
                FROM em_logs em
                JOIN assets_tree a ON a.id = em.asset_node_id
                LEFT JOIN work_orders wo ON wo.id = em.work_order_id
                {where_sql}
                ORDER BY CASE WHEN em.ended_at IS NULL THEN 0 WHEN COALESCE(em.closure_status, '') = 'pending_closure' THEN 1 ELSE 2 END ASC,
                         em.started_at DESC, em.id DESC
                """
            ).fetchall()

            people_map = {
                int(r["id"]): f"{r['first_name']} {r['last_name']}".strip()
                for r in conn.execute("SELECT id, first_name, last_name FROM personnel WHERE COALESCE(is_developer, 0) = 0").fetchall()
            }
            em_ids = [int(r["id"]) for r in rows]
            edit_counts: dict[int, int] = {}
            if em_ids:
                ph = ",".join("?" for _ in em_ids)
                ec_rows = conn.execute(
                    f"SELECT entity_id, COUNT(*) AS c FROM document_edit_history WHERE entity_type = 'em_log' AND entity_id IN ({ph}) GROUP BY entity_id",
                    em_ids,
                ).fetchall()
                edit_counts = {int(r["entity_id"]): int(r["c"]) for r in ec_rows}

            out = [cls._enrich_em_log(r, people_map, user=user, edit_count_map=edit_counts) for r in rows]

            return filter_records_by_scope(
                out,
                user,
                conn,
                asset_id_field="asset_node_id",
                disciplines_list_field="disciplines",
            )

    @classmethod
    def create_em_log(cls, payload: dict[str, Any], user: dict[str, Any] | None = None) -> dict[str, Any]:
        asset_node_id = int(payload["asset_node_id"])
        title = str(payload.get("title", "")).strip()
        if not title:
            raise ValueError("شرح خرابی الزامی است.")

        started_at = str(payload.get("started_at") or datetime.now().strftime("%Y-%m-%d %H:%M:%S")).replace("T", " ")
        ended_at = payload.get("ended_at")
        if ended_at:
            ended_at = str(ended_at).replace("T", " ")

        tx_key = str(payload.get("tx_key") or "").strip() or uuid.uuid4().hex
        downtime_minutes = int(payload.get("downtime_minutes") or 0)
        calc_mins, calc_hrs = _calc_minutes_and_hours(started_at, ended_at)
        if downtime_minutes == 0 and calc_mins > 0:
            downtime_minutes = calc_mins
        work_hours = float(payload.get("work_hours") or (calc_hrs if ended_at else 0.0))

        disciplines = _parse_disciplines(payload.get("disciplines") or payload.get("disciplines_json"))
        reported_by = str(payload.get("reported_by") or (user.get("full_name") if user else "") or "").strip()
        creator_id = int(user["id"]) if user and user.get("id") else None
        creator_name = str(user.get("full_name") or user.get("username") or reported_by).strip() if user else reported_by
        cf = payload.get("custom_fields")
        cf_json = json.dumps(cf if isinstance(cf, dict) else {}, ensure_ascii=False)

        dup_error_msg = ""
        dup_exc: Exception | None = None
        result_em: dict[str, Any] | None = None

        with get_connection() as conn:
            _assert_asset_writable(asset_node_id, user, conn)
            asset_row = conn.execute("SELECT id, name, code FROM assets_tree WHERE id = ?", (asset_node_id,)).fetchone()
            if not asset_row:
                raise ValueError("تجهیز انتخاب‌شده یافت نشد.")

            # Pre-check unique transaction guard
            dup = conn.execute(
                "SELECT id FROM em_logs WHERE tx_key = ? OR (asset_node_id = ? AND started_at = ? AND title = ?)",
                (tx_key, asset_node_id, started_at, title),
            ).fetchone()
            if dup:
                dup_error_msg = "این خرابی با همین تجهیز، زمان شروع و عنوان قبلاً ثبت شده است (جلوگیری از ثبت تراکنش تکراری)."
            else:
                dispatch = cls._compute_dispatch(conn, asset_node_id, disciplines, started_at)
                explicit_tagged = payload.get("tagged_personnel_ids")
                if isinstance(explicit_tagged, list) and len(explicit_tagged) > 0:
                    tagged_ids = [int(x) for x in explicit_tagged if str(x).isdigit()]
                else:
                    tagged_ids = dispatch["auto_tagged_ids"]

                upper_manager_ids = get_upper_manager_ids(tagged_ids, conn) if tagged_ids else []

                tagged_names: list[str] = []
                if tagged_ids:
                    ph = ",".join("?" for _ in tagged_ids)
                    for pr in conn.execute(
                        f"SELECT first_name, last_name FROM personnel WHERE id IN ({ph}) AND COALESCE(is_developer, 0) = 0",
                        tagged_ids,
                    ).fetchall():
                        tagged_names.append(f"{pr['first_name']} {pr['last_name']}".strip())

                em_doc_no = str(payload.get("doc_number") or "").strip() or _next_em_doc_number(conn)
                immediate_archive = bool(ended_at)
                closure_status = "closed_archived" if immediate_archive else "open"

                new_asset_status = "operational" if ended_at else "breakdown"
                conn.execute(
                    "UPDATE assets_tree SET status = ?, updated_at = datetime('now') WHERE id = ?",
                    (new_asset_status, asset_node_id),
                )

                create_wo = payload.get("create_work_order", True)
                wo_id = None
                wo_number = ""
                if create_wo:
                    wo_number = _next_wo_doc_number(conn)
                    wo_cur = conn.execute(
                        """
                        INSERT INTO work_orders
                        (wo_number, doc_number, asset_node_id, wo_type, discipline, title, description, priority, status,
                         assigned_to, assigned_personnel_ids, due_date, completed_at, actual_work_hours,
                         created_by, created_by_name, is_archived, closure_status, closure_stage_index, closure_steps_json, progress_notes_json)
                        VALUES (?, ?, ?, 'EM', ?, ?, ?, 'critical', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, '[]', '[]')
                        """,
                        (
                            wo_number,
                            wo_number,
                            asset_node_id,
                            "، ".join(disciplines),
                            f"رفع خرابی اضطراری: {title}",
                            str(payload.get("root_cause") or payload.get("failure_mode") or ""),
                            "completed" if ended_at else "open",
                            "، ".join(tagged_names) if tagged_names else (reported_by or "تیم تعمیرات"),
                            json.dumps(tagged_ids, ensure_ascii=False),
                            datetime.now().strftime("%Y-%m-%d"),
                            ended_at or None,
                            work_hours,
                            creator_id,
                            creator_name,
                            1 if immediate_archive else 0,
                            closure_status,
                        ),
                    )
                    wo_id = int(wo_cur.lastrowid)

                try:
                    cur = conn.execute(
                        """
                        INSERT INTO em_logs
                        (doc_number, asset_node_id, work_order_id, tx_key, title, disciplines_json, tagged_personnel_ids,
                         failure_mode, root_cause, action_taken, started_at, ended_at,
                         downtime_minutes, work_hours, reported_by, resolved_by_id, resolved_by_name,
                         created_by, created_by_name, is_archived, closure_status, closure_stage_index, closure_steps_json, progress_notes_json, custom_fields)
                        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, '[]', '[]', ?)
                        """,
                        (
                            em_doc_no,
                            asset_node_id,
                            wo_id,
                            tx_key,
                            title,
                            json.dumps(disciplines, ensure_ascii=False),
                            json.dumps(tagged_ids, ensure_ascii=False),
                            str(payload.get("failure_mode") or "").strip(),
                            str(payload.get("root_cause") or "").strip(),
                            str(payload.get("action_taken") or "").strip(),
                            started_at,
                            ended_at or None,
                            downtime_minutes,
                            work_hours,
                            reported_by,
                            int(user["id"]) if (ended_at and user) else None,
                            str(user.get("full_name") or reported_by) if (ended_at and user) else "",
                            creator_id,
                            creator_name,
                            1 if immediate_archive else 0,
                            closure_status,
                            cf_json,
                        ),
                    )
                except DbIntegrityError as exc:
                    dup_exc = exc
                    dup_error_msg = "تراکنش خرابی تکراری شناسایی و مسدود شد."

                if not dup_error_msg:
                    em_id = int(cur.lastrowid)

                    if wo_id:
                        conn.execute("UPDATE work_orders SET em_log_id = ? WHERE id = ?", (em_id, wo_id))

                    disc_label = "، ".join(disciplines)
                    tech_str = "، ".join(tagged_names) if tagged_names else "تخصیص خودکار"
                    notif_title = f"توقف/خرابی {disc_label}: {asset_row['name']} ({em_doc_no})"
                    notif_msg = (
                        f"شماره سند {em_doc_no} | تجهیز «{asset_row['name']} ({asset_row['code']})» دچار توقف شد: {title}. "
                        f"تخصص‌ها: {disc_label} | تکنیسین‌های تگ‌شده: {tech_str} | گزارش‌دهنده: {reported_by or 'اپراتور'}"
                    )
                    notified_count = 0
                    for tid in tagged_ids:
                        conn.execute(
                            """
                            INSERT INTO notifications
                            (recipient_personnel_id, em_log_id, work_order_id, asset_node_id, link_form, title, message, disciplines_json, notification_role)
                            VALUES (?, ?, ?, ?, 'em_logs', ?, ?, ?, 'technician')
                            """,
                            (tid, em_id, wo_id, asset_node_id, notif_title, notif_msg, json.dumps(disciplines, ensure_ascii=False)),
                        )
                        notified_count += 1

                    mgr_msg = f"[ارجاع به مدیر بالادستی] {notif_msg}"
                    for mid in upper_manager_ids:
                        conn.execute(
                            """
                            INSERT INTO notifications
                            (recipient_personnel_id, em_log_id, work_order_id, asset_node_id, link_form, title, message, disciplines_json, notification_role)
                            VALUES (?, ?, ?, ?, 'em_logs', ?, ?, ?, 'upper_manager')
                            """,
                            (mid, em_id, wo_id, asset_node_id, f"اطلاعیه بالادستی — {notif_title}", mgr_msg, json.dumps(disciplines, ensure_ascii=False)),
                        )
                        notified_count += 1

                    if ended_at:
                        resolver_id = int(user["id"]) if user else (tagged_ids[0] if tagged_ids else None)
                        resolver_name = str(user.get("full_name") or reported_by) if user else (tagged_names[0] if tagged_names else reported_by)
                        conn.execute(
                            """
                            INSERT INTO work_reports
                            (personnel_id, personnel_name, asset_node_id, work_order_id, em_log_id, report_type, discipline,
                             title, stop_started_at, stop_ended_at, downtime_minutes, work_started_at, work_ended_at,
                             work_hours, stop_reason, action_taken, notes)
                            VALUES (?, ?, ?, ?, ?, 'EM', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                            """,
                            (
                                resolver_id,
                                resolver_name,
                                asset_node_id,
                                wo_id,
                                em_id,
                                disc_label,
                                title,
                                started_at,
                                ended_at,
                                downtime_minutes,
                                started_at,
                                ended_at,
                                work_hours,
                                str(payload.get("root_cause") or payload.get("failure_mode") or "").strip(),
                                str(payload.get("action_taken") or "").strip(),
                                str(payload.get("notes") or "").strip(),
                            ),
                        )

                    ArchiveRepository.record_edit_history(
                        conn,
                        entity_type="em_log",
                        entity_id=em_id,
                        doc_number=em_doc_no,
                        actor_user=user,
                        channel="form_create",
                        summary=f"ثبت اولیه خرابی اضطراری «{title}»",
                        changes=[],
                    )
                    ArchiveRepository.record_archive(
                        conn,
                        category="em",
                        action_type="closed_archived" if immediate_archive else "created",
                        entity_type="em_log",
                        entity_id=em_id,
                        doc_number=em_doc_no,
                        title=f"اعلان توقف {em_doc_no}: {title}",
                        summary=notif_msg,
                        actor_user=user,
                        channel="form_create",
                        asset_node_id=asset_node_id,
                        discipline=disc_label,
                        details={"work_order_id": wo_id, "wo_number": wo_number, "tagged_personnel_names": tagged_names},
                        event_date=started_at,
                    )

                    people_map = {
                        int(r["id"]): f"{r['first_name']} {r['last_name']}".strip()
                        for r in conn.execute("SELECT id, first_name, last_name FROM personnel WHERE COALESCE(is_developer, 0) = 0").fetchall()
                    }
                    row = conn.execute(
                        """
                        SELECT em.*, a.name AS asset_name, a.code AS asset_code, a.category AS asset_category, wo.wo_number
                        FROM em_logs em
                        JOIN assets_tree a ON a.id = em.asset_node_id
                        LEFT JOIN work_orders wo ON wo.id = em.work_order_id
                        WHERE em.id = ?
                        """,
                        (em_id,),
                    ).fetchone()
                    out = cls._enrich_em_log(row, people_map, user=user, edit_count_map={em_id: 1})
                    out["upper_manager_ids"] = upper_manager_ids
                    out["notifications_sent"] = notified_count
                    result_em = out

        if dup_error_msg:
            log_event("WARNING", "database", f"Duplicate EM transaction prevented: {dup_error_msg}", exc=dup_exc, params=payload)
            raise ValueError(dup_error_msg)

        assert result_em is not None
        return result_em

    @classmethod
    def update_em_log(
        cls,
        em_id: int,
        payload: dict[str, Any],
        user: dict[str, Any] | None = None,
        channel: str = "form_edit",
    ) -> dict[str, Any]:
        with get_connection() as conn:
            existing = conn.execute("SELECT * FROM em_logs WHERE id = ?", (int(em_id),)).fetchone()
            if not existing:
                raise ValueError("رکورد خرابی یافت نشد.")
            ex_dict = dict(existing)
            tagged_ex = [int(x) for x in _parse_json_list(ex_dict.get("tagged_personnel_ids")) if str(x).isdigit()]
            uid = int(user["id"]) if user and user.get("id") else None
            is_actor_linked = uid is not None and (uid == ex_dict.get("created_by") or uid in tagged_ex)
            if not is_actor_linked:
                _assert_asset_writable(int(ex_dict["asset_node_id"]), user, conn)
            if user and not is_unrestricted_user(user) and not user_can(user, "em_logs", "edit") and not is_actor_linked:
                raise PermissionError("شما مجوز ویرایش این گزارش خرابی را ندارید.")

            people_map = {
                int(r["id"]): f"{r['first_name']} {r['last_name']}".strip()
                for r in conn.execute("SELECT id, first_name, last_name FROM personnel WHERE COALESCE(is_developer, 0) = 0").fetchall()
            }
            old_discs = _parse_disciplines(ex_dict.get("disciplines_json"))
            old_snap = {
                "title": ex_dict.get("title") or "",
                "disciplines": old_discs,
                "failure_mode": ex_dict.get("failure_mode") or "",
                "root_cause": ex_dict.get("root_cause") or "",
                "action_taken": ex_dict.get("action_taken") or "",
                "started_at": ex_dict.get("started_at") or "",
                "ended_at": ex_dict.get("ended_at") or "",
                "downtime_minutes": int(ex_dict.get("downtime_minutes") or 0),
                "work_hours": float(ex_dict.get("work_hours") or 0),
                "tagged_personnel_names": [people_map.get(pid, str(pid)) for pid in tagged_ex],
            }

            new_title = str(payload.get("title") if "title" in payload else old_snap["title"]).strip() or old_snap["title"]
            new_discs = _parse_disciplines(payload["disciplines"]) if "disciplines" in payload else old_discs
            new_fm = str(payload.get("failure_mode") if "failure_mode" in payload else old_snap["failure_mode"]).strip()
            new_rc = str(payload.get("root_cause") if "root_cause" in payload else old_snap["root_cause"]).strip()
            new_act = str(payload.get("action_taken") if "action_taken" in payload else old_snap["action_taken"]).strip()
            new_started = str(payload.get("started_at") if "started_at" in payload else old_snap["started_at"]).replace("T", " ").strip()
            new_ended_raw = payload.get("ended_at") if "ended_at" in payload else old_snap["ended_at"]
            new_ended = str(new_ended_raw).replace("T", " ").strip() if new_ended_raw else None
            if isinstance(payload.get("tagged_personnel_ids"), list):
                new_tagged = [int(x) for x in payload["tagged_personnel_ids"] if str(x).isdigit()]
            else:
                new_tagged = tagged_ex

            calc_m, calc_h = _calc_minutes_and_hours(new_started, new_ended)
            new_dm = int(payload["downtime_minutes"]) if payload.get("downtime_minutes") not in (None, "") else (calc_m or old_snap["downtime_minutes"])
            new_wh = float(payload["work_hours"]) if payload.get("work_hours") not in (None, "") else (calc_h or old_snap["work_hours"])

            new_snap = {
                "title": new_title,
                "disciplines": new_discs,
                "failure_mode": new_fm,
                "root_cause": new_rc,
                "action_taken": new_act,
                "started_at": new_started,
                "ended_at": new_ended or "",
                "downtime_minutes": new_dm,
                "work_hours": new_wh,
                "tagged_personnel_names": [people_map.get(pid, str(pid)) for pid in new_tagged],
            }
            changes = ArchiveRepository.compute_diff(old_snap, new_snap, EM_FIELD_LABELS)

            conn.execute(
                """
                UPDATE em_logs
                SET title = ?, disciplines_json = ?, tagged_personnel_ids = ?,
                    failure_mode = ?, root_cause = ?, action_taken = ?,
                    started_at = ?, ended_at = ?, downtime_minutes = ?, work_hours = ?
                WHERE id = ?
                """,
                (
                    new_title,
                    json.dumps(new_discs, ensure_ascii=False),
                    json.dumps(new_tagged, ensure_ascii=False),
                    new_fm,
                    new_rc,
                    new_act,
                    new_started,
                    new_ended,
                    new_dm,
                    new_wh,
                    int(em_id),
                ),
            )

            doc_no = str(ex_dict.get("doc_number") or f"EM-{em_id:04d}")
            summary = f"ویرایش گزارش توقف {doc_no}" + (f" ({len(changes)} فیلد تغییر یافت)" if changes else "")
            ArchiveRepository.record_edit_history(
                conn,
                entity_type="em_log",
                entity_id=int(em_id),
                doc_number=doc_no,
                actor_user=user,
                channel=channel,
                summary=summary,
                changes=changes,
            )
            ArchiveRepository.record_archive(
                conn,
                category="em",
                action_type="edited",
                entity_type="em_log",
                entity_id=int(em_id),
                doc_number=doc_no,
                title=f"ویرایش توقف {doc_no}: {new_title}",
                summary=summary,
                actor_user=user,
                channel=channel,
                asset_node_id=int(ex_dict["asset_node_id"]),
                discipline="، ".join(new_discs),
                details={"changes": changes},
            )

            row = conn.execute(
                """
                SELECT em.*, a.name AS asset_name, a.code AS asset_code, a.category AS asset_category, wo.wo_number
                FROM em_logs em
                JOIN assets_tree a ON a.id = em.asset_node_id
                LEFT JOIN work_orders wo ON wo.id = em.work_order_id
                WHERE em.id = ?
                """,
                (int(em_id),),
            ).fetchone()
            return cls._enrich_em_log(row, people_map, user=user)

    @classmethod
    def log_em_progress(
        cls,
        em_id: int,
        payload: dict[str, Any],
        user: dict[str, Any] | None = None,
    ) -> dict[str, Any]:
        note = str(payload.get("note") or payload.get("action_taken") or "").strip()
        hours_added = float(payload.get("hours_spent") or payload.get("work_hours") or 0)
        if not note and hours_added <= 0:
            raise ValueError("شرح اقدام یا ساعت کارکرد باید وارد شود.")

        with get_connection() as conn:
            existing = conn.execute("SELECT * FROM em_logs WHERE id = ?", (int(em_id),)).fetchone()
            if not existing:
                raise ValueError("رکورد خرابی یافت نشد.")
            ex_dict = dict(existing)
            tagged_ex = [int(x) for x in _parse_json_list(ex_dict.get("tagged_personnel_ids")) if str(x).isdigit()]
            uid = int(user["id"]) if user and user.get("id") else None
            if not (is_unrestricted_user(user) or (uid and (uid in tagged_ex or uid == ex_dict.get("created_by"))) or user_can(user, "em_logs", "edit")):
                _assert_asset_writable(int(ex_dict["asset_node_id"]), user, conn)

            progress_list = _parse_json_list(ex_dict.get("progress_notes_json"))
            now_str = datetime.now().strftime("%Y-%m-%d %H:%M:%S")
            actor_name = str(user.get("full_name") or user.get("username") or "").strip() if user else "کاربر"
            entry = {
                "actor_id": uid,
                "actor_name": actor_name,
                "note": note,
                "hours_spent": round(max(0.0, hours_added), 2),
                "created_at": now_str,
                "created_at_jalali": iso_to_jalali_str(now_str, with_time=True),
            }
            progress_list.append(entry)

            prev_action = str(ex_dict.get("action_taken") or "").strip()
            new_action = f"{prev_action} | {note}".strip(" |") if note else prev_action
            prev_hours = float(ex_dict.get("work_hours") or 0)
            new_hours = round(prev_hours + max(0.0, hours_added), 2)

            conn.execute(
                """
                UPDATE em_logs
                SET action_taken = ?, work_hours = ?, progress_notes_json = ?
                WHERE id = ?
                """,
                (new_action, new_hours, json.dumps(progress_list, ensure_ascii=False), int(em_id)),
            )

            doc_no = str(ex_dict.get("doc_number") or f"EM-{em_id:04d}")
            changes = ArchiveRepository.compute_diff(
                {"action_taken": prev_action, "work_hours": prev_hours},
                {"action_taken": new_action, "work_hours": new_hours},
                EM_FIELD_LABELS,
            )
            ArchiveRepository.record_edit_history(
                conn,
                entity_type="em_log",
                entity_id=int(em_id),
                doc_number=doc_no,
                actor_user=user,
                channel="progress_update",
                summary=f"ثبت پیشرفت رفع خرابی توسط {actor_name}",
                changes=changes,
            )
            ArchiveRepository.record_archive(
                conn,
                category="em",
                action_type="progress_updated",
                entity_type="em_log",
                entity_id=int(em_id),
                doc_number=doc_no,
                title=f"پیشرفت رفع خرابی {doc_no}",
                summary=note or f"ثبت {hours_added} ساعت کار",
                actor_user=user,
                channel="progress_update",
                asset_node_id=int(ex_dict["asset_node_id"]),
                discipline="، ".join(_parse_disciplines(ex_dict.get("disciplines_json"))),
                details={"entry": entry},
            )

            people_map = {
                int(r["id"]): f"{r['first_name']} {r['last_name']}".strip()
                for r in conn.execute("SELECT id, first_name, last_name FROM personnel WHERE COALESCE(is_developer, 0) = 0").fetchall()
            }
            row = conn.execute(
                """
                SELECT em.*, a.name AS asset_name, a.code AS asset_code, a.category AS asset_category, wo.wo_number
                FROM em_logs em
                JOIN assets_tree a ON a.id = em.asset_node_id
                LEFT JOIN work_orders wo ON wo.id = em.work_order_id
                WHERE em.id = ?
                """,
                (int(em_id),),
            ).fetchone()
            return cls._enrich_em_log(row, people_map, user=user)

    @classmethod
    def _finalize_em_closure_conn(
        cls,
        conn: Any,
        existing: dict[str, Any],
        actor_user: dict[str, Any] | None = None,
        *,
        end_str: str | None = None,
        work_hours: float | None = None,
        downtime_minutes: int | None = None,
        final_action: str = "",
        final_root_cause: str = "",
        work_started_at: str = "",
        consumed_parts: list[Any] | None = None,
        notes: str = "",
        resolver_id: int | None = None,
        resolver_name: str = "",
        closure_steps: list[dict[str, Any]] | None = None,
        stage_index: int = 0,
    ) -> dict[str, Any]:
        em_id = int(existing["id"])
        doc_no = str(existing.get("doc_number") or f"EM-{em_id:04d}")
        eff_end = str(end_str or existing.get("ended_at") or datetime.now().strftime("%Y-%m-%d %H:%M:%S")).replace("T", " ")
        eff_action = final_action or str(existing.get("action_taken") or "رفع عیب و راه‌اندازی مجدد تجهیز")
        eff_rc = final_root_cause or str(existing.get("root_cause") or existing.get("failure_mode") or "")
        eff_dm = downtime_minutes if downtime_minutes is not None else int(existing.get("downtime_minutes") or 0)
        eff_wh = work_hours if work_hours is not None else float(existing.get("work_hours") or 0)
        r_id = resolver_id if resolver_id is not None else existing.get("resolved_by_id")
        r_name = resolver_name or str(existing.get("resolved_by_name") or existing.get("reported_by") or "")
        steps_val = closure_steps if closure_steps is not None else _parse_json_list(existing.get("closure_steps_json"))

        conn.execute(
            """
            UPDATE em_logs
            SET ended_at = ?, action_taken = ?, root_cause = ?, downtime_minutes = ?, work_hours = ?,
                resolved_by_id = ?, resolved_by_name = ?,
                is_archived = 1, closure_status = 'closed_archived', closure_stage_index = ?, closure_steps_json = ?
            WHERE id = ?
            """,
            (
                eff_end,
                eff_action,
                eff_rc,
                eff_dm,
                eff_wh,
                r_id,
                r_name,
                stage_index,
                json.dumps(steps_val, ensure_ascii=False),
                em_id,
            ),
        )
        conn.execute(
            "UPDATE assets_tree SET status = 'operational', updated_at = datetime('now') WHERE id = ?",
            (existing["asset_node_id"],),
        )

        wo_id = existing.get("work_order_id")
        if wo_id:
            wo_row = conn.execute("SELECT * FROM work_orders WHERE id = ?", (wo_id,)).fetchone()
            parts_to_deduct = consumed_parts or (_parse_json_list(wo_row["consumed_parts"]) if wo_row else [])
            if wo_row and wo_row["status"] != "completed":
                for p in parts_to_deduct:
                    if p.get("delivered_via_requisition") or p.get("already_deducted") or p.get("doc_number") or p.get("req_number"):
                        continue
                    pid = p.get("part_id")
                    qty = float(p.get("qty") or 0)
                    if pid and qty > 0:
                        conn.execute(
                            "UPDATE spare_parts SET quantity = MAX(0, quantity - ?), updated_at = datetime('now') WHERE id = ?",
                            (qty, int(pid)),
                        )
            conn.execute(
                """
                UPDATE work_orders
                SET status = 'completed', completed_at = ?, actual_work_hours = ?,
                    consumed_parts = COALESCE(?, consumed_parts),
                    is_archived = 1, closure_status = 'closed_archived',
                    resolved_by = COALESCE(resolved_by, ?), resolved_by_name = COALESCE(NULLIF(resolved_by_name, ''), ?),
                    updated_at = datetime('now')
                WHERE id = ?
                """,
                (
                    eff_end,
                    eff_wh,
                    json.dumps(consumed_parts, ensure_ascii=False) if consumed_parts else None,
                    r_id,
                    r_name,
                    wo_id,
                ),
            )

        if r_id:
            conn.execute(
                "UPDATE notifications SET is_read = 1 WHERE em_log_id = ? AND recipient_personnel_id = ?",
                (em_id, int(r_id)),
            )

        disciplines = _parse_disciplines(existing.get("disciplines_json"))
        disc_label = "، ".join(disciplines)
        wr_existing = conn.execute("SELECT id FROM work_reports WHERE em_log_id = ?", (em_id,)).fetchone()
        if wr_existing:
            conn.execute(
                """
                UPDATE work_reports
                SET personnel_id = ?, personnel_name = ?, stop_ended_at = ?, downtime_minutes = ?,
                    work_started_at = ?, work_ended_at = ?, work_hours = ?, stop_reason = ?, action_taken = ?, notes = ?
                WHERE id = ?
                """,
                (
                    r_id,
                    r_name,
                    eff_end,
                    eff_dm,
                    work_started_at or existing["started_at"],
                    eff_end,
                    eff_wh,
                    eff_rc,
                    eff_action,
                    notes,
                    int(wr_existing["id"]),
                ),
            )
        else:
            conn.execute(
                """
                INSERT INTO work_reports
                (personnel_id, personnel_name, asset_node_id, work_order_id, em_log_id, report_type, discipline,
                 title, stop_started_at, stop_ended_at, downtime_minutes, work_started_at, work_ended_at,
                 work_hours, stop_reason, action_taken, notes)
                VALUES (?, ?, ?, ?, ?, 'EM', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    r_id,
                    r_name,
                    int(existing["asset_node_id"]),
                    wo_id,
                    em_id,
                    disc_label,
                    existing["title"],
                    existing["started_at"],
                    eff_end,
                    eff_dm,
                    work_started_at or existing["started_at"],
                    eff_end,
                    eff_wh,
                    eff_rc,
                    eff_action,
                    notes,
                ),
            )

        ArchiveRepository.record_edit_history(
            conn,
            entity_type="em_log",
            entity_id=em_id,
            doc_number=doc_no,
            actor_user=actor_user,
            channel="closure_review",
            summary=f"تایید نهایی بستن توقف {doc_no} و انتقال به گزارش کار و بایگانی",
            changes=[{"field": "closure_status", "label": "وضعیت بستن", "before": str(existing.get("closure_status") or "open"), "after": "بسته‌شده و بایگانی"}],
        )
        ArchiveRepository.record_archive(
            conn,
            category="em",
            action_type="closed_archived",
            entity_type="em_log",
            entity_id=em_id,
            doc_number=doc_no,
            title=f"بستن نهایی توقف {doc_no}: {existing.get('title') or ''}",
            summary=eff_action,
            actor_user=actor_user,
            channel="closure_review",
            asset_node_id=int(existing["asset_node_id"]),
            discipline=disc_label,
            details={"downtime_minutes": eff_dm, "work_hours": eff_wh, "closure_steps": steps_val, "resolver_name": r_name},
            event_date=eff_end,
        )

        people_map = {
            int(r["id"]): f"{r['first_name']} {r['last_name']}".strip()
            for r in conn.execute("SELECT id, first_name, last_name FROM personnel WHERE COALESCE(is_developer, 0) = 0").fetchall()
        }
        row = conn.execute(
            """
            SELECT em.*, a.name AS asset_name, a.code AS asset_code, a.category AS asset_category, wo.wo_number
            FROM em_logs em
            JOIN assets_tree a ON a.id = em.asset_node_id
            LEFT JOIN work_orders wo ON wo.id = em.work_order_id
            WHERE em.id = ?
            """,
            (em_id,),
        ).fetchone()
        return cls._enrich_em_log(row, people_map, user=actor_user)

    @classmethod
    def resolve_em_log(
        cls,
        em_id: int,
        payload_or_action: dict[str, Any] | str,
        ended_at: str | None = None,
        user: dict[str, Any] | None = None,
    ) -> dict[str, Any]:
        if isinstance(payload_or_action, dict):
            payload = payload_or_action
            action_taken = str(payload.get("action_taken") or "").strip()
            root_cause = str(payload.get("root_cause") or "").strip()
            end_input = payload.get("ended_at") or ended_at
            work_hours_input = payload.get("work_hours")
            work_started_at = str(payload.get("work_started_at") or "").replace("T", " ").strip()
            consumed_parts = payload.get("consumed_parts") or []
            notes = str(payload.get("notes") or "").strip()
            resolved_by_id_input = payload.get("resolved_by_id")
            resolved_by_name_input = str(payload.get("resolved_by_name") or "").strip()
        else:
            payload = {}
            action_taken = str(payload_or_action or "").strip()
            root_cause = ""
            end_input = ended_at
            work_hours_input = None
            work_started_at = ""
            consumed_parts = []
            notes = ""
            resolved_by_id_input = None
            resolved_by_name_input = ""

        with get_connection() as conn:
            existing = conn.execute("SELECT * FROM em_logs WHERE id = ?", (em_id,)).fetchone()
            if not existing:
                raise ValueError("رکورد خرابی یافت نشد.")
            ex_dict = dict(existing)
            tagged_ex = [int(x) for x in _parse_json_list(ex_dict.get("tagged_personnel_ids")) if str(x).isdigit()]
            uid = int(user["id"]) if user and user.get("id") else None
            is_actor_linked = uid is not None and (uid == ex_dict.get("created_by") or uid in tagged_ex)
            if not is_actor_linked:
                _assert_asset_writable(int(ex_dict["asset_node_id"]), user, conn)

            end_str = str(end_input or datetime.now().strftime("%Y-%m-%d %H:%M:%S")).replace("T", " ")
            calc_mins, calc_hrs = _calc_minutes_and_hours(ex_dict["started_at"], end_str)
            downtime_minutes = calc_mins if calc_mins > 0 else int(ex_dict["downtime_minutes"] or 0)
            work_hours = float(work_hours_input) if work_hours_input not in (None, "", 0, "0") else calc_hrs

            final_action = action_taken or ex_dict["action_taken"] or "رفع عیب و راه‌اندازی مجدد تجهیز"
            final_root_cause = root_cause or ex_dict["root_cause"] or ex_dict["failure_mode"] or ""

            if resolved_by_id_input:
                r_id = int(resolved_by_id_input)
                r_row = conn.execute("SELECT first_name, last_name FROM personnel WHERE id = ?", (r_id,)).fetchone()
                r_name = resolved_by_name_input or (f"{r_row['first_name']} {r_row['last_name']}".strip() if r_row else "")
            elif user:
                r_id = int(user["id"])
                r_name = resolved_by_name_input or str(user.get("full_name") or "")
            else:
                r_id = tagged_ex[0] if tagged_ex else None
                r_name = resolved_by_name_input or str(ex_dict["reported_by"] or "تکنیسین تعمیرات")

            steps = cls._resolve_closure_steps(
                conn,
                creator_id=ex_dict.get("created_by"),
                resolver_id=r_id,
                asset_node_id=int(ex_dict["asset_node_id"]),
                chain_override=payload.get("closure_chain"),
            )
            bypass = bool(payload.get("bypass_closure_chain")) and is_unrestricted_user(user)
            if not steps or bypass:
                return cls._finalize_em_closure_conn(
                    conn,
                    ex_dict,
                    user,
                    end_str=end_str,
                    work_hours=work_hours,
                    downtime_minutes=downtime_minutes,
                    final_action=final_action,
                    final_root_cause=final_root_cause,
                    work_started_at=work_started_at,
                    consumed_parts=consumed_parts,
                    notes=notes,
                    resolver_id=r_id,
                    resolver_name=r_name,
                    closure_steps=[],
                    stage_index=0,
                )

            doc_no = str(ex_dict.get("doc_number") or f"EM-{em_id:04d}")
            conn.execute(
                """
                UPDATE em_logs
                SET ended_at = ?, action_taken = ?, root_cause = ?, downtime_minutes = ?, work_hours = ?,
                    resolved_by_id = ?, resolved_by_name = ?,
                    closure_status = 'pending_closure', closure_stage_index = 0, closure_steps_json = ?
                WHERE id = ?
                """,
                (
                    end_str,
                    final_action,
                    final_root_cause,
                    downtime_minutes,
                    work_hours,
                    r_id,
                    r_name,
                    json.dumps(steps, ensure_ascii=False),
                    em_id,
                ),
            )
            conn.execute(
                "UPDATE assets_tree SET status = 'operational', updated_at = datetime('now') WHERE id = ?",
                (ex_dict["asset_node_id"],),
            )
            if ex_dict.get("work_order_id"):
                conn.execute(
                    """
                    UPDATE work_orders
                    SET status = 'pending_closure', closure_status = 'pending_closure',
                        actual_work_hours = ?, consumed_parts = COALESCE(?, consumed_parts),
                        resolved_by = ?, resolved_by_name = ?, updated_at = datetime('now')
                    WHERE id = ?
                    """,
                    (
                        work_hours,
                        json.dumps(consumed_parts, ensure_ascii=False) if consumed_parts else None,
                        r_id,
                        r_name,
                        int(ex_dict["work_order_id"]),
                    ),
                )

            for aid in steps[0]["candidate_approver_ids"]:
                conn.execute(
                    """
                    INSERT INTO notifications
                    (recipient_personnel_id, em_log_id, work_order_id, asset_node_id, link_form, title, message, disciplines_json, notification_role)
                    VALUES (?, ?, ?, ?, 'em_logs', ?, ?, '[]', 'approver')
                    """,
                    (
                        aid,
                        em_id,
                        ex_dict.get("work_order_id"),
                        int(ex_dict["asset_node_id"]),
                        f"تایید بستن توقف اضطراری {doc_no}",
                        f"رفع خرابی «{ex_dict['title']}» توسط {r_name or 'مجری'} ثبت شد و در مرحله «{steps[0]['stage_title']}» منتظر تایید شماست.",
                    ),
                )

            ArchiveRepository.record_edit_history(
                conn,
                entity_type="em_log",
                entity_id=em_id,
                doc_number=doc_no,
                actor_user=user,
                channel="stop_resolve",
                summary=f"ثبت پایان توقف و ارسال در چرخه تایید بستن ({steps[0]['stage_title']})",
                changes=[
                    {"field": "ended_at", "label": "پایان توقف", "before": "در حال توقف", "after": end_str},
                    {"field": "closure_status", "label": "وضعیت بستن", "before": "باز", "after": "در انتظار تایید سلسله‌مراتب بستن"},
                ],
            )
            ArchiveRepository.record_archive(
                conn,
                category="em",
                action_type="closure_submitted",
                entity_type="em_log",
                entity_id=em_id,
                doc_number=doc_no,
                title=f"درخواست تایید بستن توقف {doc_no}",
                summary=f"{final_action} | مرحله اول: {steps[0]['stage_title']}",
                actor_user=user,
                channel="stop_resolve",
                asset_node_id=int(ex_dict["asset_node_id"]),
                discipline="، ".join(_parse_disciplines(ex_dict.get("disciplines_json"))),
                details={"steps": steps, "downtime_minutes": downtime_minutes, "work_hours": work_hours},
            )

            people_map = {
                int(r["id"]): f"{r['first_name']} {r['last_name']}".strip()
                for r in conn.execute("SELECT id, first_name, last_name FROM personnel WHERE COALESCE(is_developer, 0) = 0").fetchall()
            }
            row = conn.execute(
                """
                SELECT em.*, a.name AS asset_name, a.code AS asset_code, a.category AS asset_category, wo.wo_number
                FROM em_logs em
                JOIN assets_tree a ON a.id = em.asset_node_id
                LEFT JOIN work_orders wo ON wo.id = em.work_order_id
                WHERE em.id = ?
                """,
                (em_id,),
            ).fetchone()
            return cls._enrich_em_log(row, people_map, user=user)

    @classmethod
    def review_em_closure(
        cls,
        em_id: int,
        decision: str,
        notes: str = "",
        user: dict[str, Any] | None = None,
    ) -> dict[str, Any]:
        if not user:
            raise PermissionError("احراز هویت برای تایید مرحله بستن الزامی است.")
        dec = "approve" if str(decision or "approve").strip().lower() in ("approve", "approved") else "reject"
        uid = int(user["id"])
        uname = str(user.get("full_name") or user.get("username") or "").strip()

        with get_connection() as conn:
            existing = conn.execute("SELECT * FROM em_logs WHERE id = ?", (int(em_id),)).fetchone()
            if not existing:
                raise ValueError("رکورد خرابی یافت نشد.")
            ex_dict = dict(existing)
            if ex_dict.get("closure_status") != "pending_closure":
                raise ValueError("این رکورد در مرحله تایید بستن قرار ندارد.")
            steps = _parse_json_list(ex_dict.get("closure_steps_json"))
            idx = int(ex_dict.get("closure_stage_index") or 0)
            if idx < 0 or idx >= len(steps):
                return cls._finalize_em_closure_conn(conn, ex_dict, user, notes=notes, closure_steps=steps, stage_index=idx)

            step = steps[idx]
            cand_ids = [int(x) for x in step.get("candidate_approver_ids", [])]
            if not is_unrestricted_user(user) and uid not in cand_ids and not user_can(user, "em_logs", "approve"):
                raise PermissionError("شما مجاز به تایید یا عودت این مرحله از بستن توقف نیستید.")

            now_str = datetime.now().strftime("%Y-%m-%d %H:%M:%S")
            step["status"] = "approved" if dec == "approve" else "rejected"
            step["actor_id"] = uid
            step["actor_name"] = uname
            step["acted_at"] = now_str
            step["notes"] = str(notes or "").strip()
            steps[idx] = step
            doc_no = str(ex_dict.get("doc_number") or f"EM-{em_id:04d}")

            if dec == "reject":
                conn.execute(
                    """
                    UPDATE em_logs
                    SET closure_status = 'rejected', closure_steps_json = ?
                    WHERE id = ?
                    """,
                    (json.dumps(steps, ensure_ascii=False), int(em_id)),
                )
                if ex_dict.get("work_order_id"):
                    conn.execute(
                        "UPDATE work_orders SET status = 'in_progress', closure_status = 'rejected', updated_at = datetime('now') WHERE id = ?",
                        (int(ex_dict["work_order_id"]),),
                    )
                ArchiveRepository.record_edit_history(
                    conn,
                    entity_type="em_log",
                    entity_id=int(em_id),
                    doc_number=doc_no,
                    actor_user=user,
                    channel="closure_review",
                    summary=f"عودت بستن توقف در مرحله «{step['stage_title']}»",
                    changes=[{"field": "closure_status", "label": "نتیجه بررسی", "before": "در انتظار تایید", "after": f"عودت داده شد ({notes or 'نیاز به بررسی'})"}],
                )
                ArchiveRepository.record_archive(
                    conn,
                    category="em",
                    action_type="closure_rejected",
                    entity_type="em_log",
                    entity_id=int(em_id),
                    doc_number=doc_no,
                    title=f"عودت بستن توقف {doc_no}",
                    summary=f"{step['stage_title']} | {notes}",
                    actor_user=user,
                    channel="closure_review",
                    asset_node_id=int(ex_dict["asset_node_id"]),
                    discipline="، ".join(_parse_disciplines(ex_dict.get("disciplines_json"))),
                )
            elif idx + 1 < len(steps):
                next_idx = idx + 1
                conn.execute(
                    "UPDATE em_logs SET closure_stage_index = ?, closure_steps_json = ? WHERE id = ?",
                    (next_idx, json.dumps(steps, ensure_ascii=False), int(em_id)),
                )
                for aid in steps[next_idx]["candidate_approver_ids"]:
                    conn.execute(
                        """
                        INSERT INTO notifications
                        (recipient_personnel_id, em_log_id, work_order_id, asset_node_id, link_form, title, message, disciplines_json, notification_role)
                        VALUES (?, ?, ?, ?, 'em_logs', ?, ?, '[]', 'approver')
                        """,
                        (
                            aid,
                            int(em_id),
                            ex_dict.get("work_order_id"),
                            int(ex_dict["asset_node_id"]),
                            f"ارجاع مرحله بعد بستن توقف {doc_no}",
                            f"گزارش توقف «{ex_dict['title']}» به مرحله «{steps[next_idx]['stage_title']}» رسید.",
                        ),
                    )
                ArchiveRepository.record_edit_history(
                    conn,
                    entity_type="em_log",
                    entity_id=int(em_id),
                    doc_number=doc_no,
                    actor_user=user,
                    channel="closure_review",
                    summary=f"تایید مرحله «{step['stage_title']}» و ارسال به مرحله بعد",
                    changes=[{"field": "closure_stage", "label": step["stage_title"], "before": "در انتظار", "after": f"تایید توسط {uname}"}],
                )
                ArchiveRepository.record_archive(
                    conn,
                    category="em",
                    action_type="closure_approved",
                    entity_type="em_log",
                    entity_id=int(em_id),
                    doc_number=doc_no,
                    title=f"تایید مرحله بستن توقف {doc_no}",
                    summary=f"{step['stage_title']} توسط {uname} تایید شد.",
                    actor_user=user,
                    channel="closure_review",
                    asset_node_id=int(ex_dict["asset_node_id"]),
                    discipline="، ".join(_parse_disciplines(ex_dict.get("disciplines_json"))),
                )
            else:
                return cls._finalize_em_closure_conn(
                    conn,
                    ex_dict,
                    user,
                    notes=notes,
                    closure_steps=steps,
                    stage_index=idx,
                )

            people_map = {
                int(r["id"]): f"{r['first_name']} {r['last_name']}".strip()
                for r in conn.execute("SELECT id, first_name, last_name FROM personnel WHERE COALESCE(is_developer, 0) = 0").fetchall()
            }
            row = conn.execute(
                """
                SELECT em.*, a.name AS asset_name, a.code AS asset_code, a.category AS asset_category, wo.wo_number
                FROM em_logs em
                JOIN assets_tree a ON a.id = em.asset_node_id
                LEFT JOIN work_orders wo ON wo.id = em.work_order_id
                WHERE em.id = ?
                """,
                (int(em_id),),
            ).fetchone()
            return cls._enrich_em_log(row, people_map, user=user)

    # ---------------- Work Reports ----------------
    @staticmethod
    def list_work_reports(user: dict[str, Any] | None = None, report_type: str = "all") -> list[dict[str, Any]]:
        with get_connection() as conn:
            sub_ids = get_subordinate_person_ids(user, conn)
            sql = """
                SELECT wr.*, a.name AS asset_name, a.code AS asset_code,
                       wo.wo_number,
                       p.personnel_code, r.title AS role_title, ou.name AS org_unit_name
                FROM work_reports wr
                JOIN assets_tree a ON a.id = wr.asset_node_id
                LEFT JOIN work_orders wo ON wo.id = wr.work_order_id
                LEFT JOIN personnel p ON p.id = wr.personnel_id
                LEFT JOIN org_roles r ON r.id = p.role_id
                LEFT JOIN org_units ou ON ou.id = p.org_unit_id
                WHERE COALESCE(p.is_developer, 0) = 0
            """
            params: list[Any] = []
            if report_type and report_type != "all":
                sql += " AND wr.report_type = ?"
                params.append(report_type)
            if sub_ids is not None:
                if not sub_ids:
                    return []
                ph = ",".join("?" for _ in sub_ids)
                sql += f" AND wr.personnel_id IN ({ph})"
                params.extend(sorted(sub_ids))
            sql += " ORDER BY wr.id DESC"
            rows = conn.execute(sql, params).fetchall()
            return [dict(row) for row in rows]

    @staticmethod
    def create_work_report(payload: dict[str, Any], user: dict[str, Any] | None = None) -> dict[str, Any]:
        asset_node_id = int(payload["asset_node_id"])
        title = str(payload.get("title") or "").strip()
        if not title:
            raise ValueError("عنوان گزارش کار الزامی است.")

        with get_connection() as conn:
            _assert_asset_writable(asset_node_id, user, conn)
            pid_raw = payload.get("personnel_id")
            if pid_raw:
                pid = int(pid_raw)
                pr = conn.execute("SELECT first_name, last_name FROM personnel WHERE id = ?", (pid,)).fetchone()
                pname = str(payload.get("personnel_name") or (f"{pr['first_name']} {pr['last_name']}".strip() if pr else "")).strip()
            elif user:
                pid = int(user["id"])
                pname = str(payload.get("personnel_name") or user.get("full_name") or "").strip()
            else:
                pid = None
                pname = str(payload.get("personnel_name") or "").strip()

            stop_s = str(payload.get("stop_started_at") or "").replace("T", " ").strip()
            stop_e = str(payload.get("stop_ended_at") or "").replace("T", " ").strip()
            work_s = str(payload.get("work_started_at") or "").replace("T", " ").strip()
            work_e = str(payload.get("work_ended_at") or "").replace("T", " ").strip()

            dm = int(payload.get("downtime_minutes") or 0)
            if dm == 0 and stop_s and stop_e:
                dm, _ = _calc_minutes_and_hours(stop_s, stop_e)

            wh = float(payload.get("work_hours") or 0)
            if wh == 0 and work_s and work_e:
                _, wh = _calc_minutes_and_hours(work_s, work_e)

            cur = conn.execute(
                """
                INSERT INTO work_reports
                (personnel_id, personnel_name, asset_node_id, work_order_id, em_log_id, report_type, discipline,
                 title, stop_started_at, stop_ended_at, downtime_minutes, work_started_at, work_ended_at,
                 work_hours, stop_reason, action_taken, notes)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    pid,
                    pname,
                    asset_node_id,
                    int(payload["work_order_id"]) if payload.get("work_order_id") else None,
                    int(payload["em_log_id"]) if payload.get("em_log_id") else None,
                    str(payload.get("report_type") or "PM"),
                    str(payload.get("discipline") or "عمومی").strip(),
                    title,
                    stop_s,
                    stop_e,
                    dm,
                    work_s,
                    work_e,
                    wh,
                    str(payload.get("stop_reason") or "").strip(),
                    str(payload.get("action_taken") or "").strip(),
                    str(payload.get("notes") or "").strip(),
                ),
            )
            row = conn.execute(
                """
                SELECT wr.*, a.name AS asset_name, a.code AS asset_code, wo.wo_number
                FROM work_reports wr
                JOIN assets_tree a ON a.id = wr.asset_node_id
                LEFT JOIN work_orders wo ON wo.id = wr.work_order_id
                WHERE wr.id = ?
                """,
                (int(cur.lastrowid),),
            ).fetchone()
            return dict(row)

    # ---------------- Notifications ----------------
    @staticmethod
    def list_notifications(user: dict[str, Any] | None, unread_only: bool = False) -> dict[str, Any]:
        if not user:
            return {"items": [], "unread_count": 0}
        uid = int(user["id"])
        with get_connection() as conn:
            sql = """
                SELECT n.*, a.name AS asset_name, a.code AS asset_code,
                       em.started_at AS em_started_at, em.ended_at AS em_ended_at
                FROM notifications n
                LEFT JOIN assets_tree a ON a.id = n.asset_node_id
                LEFT JOIN em_logs em ON em.id = n.em_log_id
                WHERE n.recipient_personnel_id = ?
            """
            if unread_only:
                sql += " AND n.is_read = 0"
            sql += " ORDER BY n.is_read ASC, n.id DESC LIMIT 80"
            rows = conn.execute(sql, (uid,)).fetchall()
            unread_cnt = conn.execute(
                "SELECT COUNT(*) AS c FROM notifications WHERE recipient_personnel_id = ? AND is_read = 0",
                (uid,),
            ).fetchone()["c"]
            items = []
            for r in rows:
                d = dict(r)
                d["disciplines"] = _parse_disciplines(d.get("disciplines_json"))
                items.append(d)
            return {"items": items, "unread_count": int(unread_cnt)}

    @staticmethod
    def mark_notifications_read(user_id: int, notif_ids: list[int] | None = None) -> dict[str, Any]:
        with get_connection() as conn:
            if notif_ids:
                clean_ids = [int(x) for x in notif_ids if str(x).isdigit()]
                if clean_ids:
                    ph = ",".join("?" for _ in clean_ids)
                    conn.execute(
                        f"UPDATE notifications SET is_read = 1 WHERE recipient_personnel_id = ? AND id IN ({ph})",
                        [user_id] + clean_ids,
                    )
            else:
                conn.execute("UPDATE notifications SET is_read = 1 WHERE recipient_personnel_id = ?", (user_id,))
            rem = conn.execute(
                "SELECT COUNT(*) AS c FROM notifications WHERE recipient_personnel_id = ? AND is_read = 0",
                (user_id,),
            ).fetchone()["c"]
            return {"unread_count": int(rem)}

    # ---------------- Dashboard KPIs (Scoped per User, Developer Hidden) ----------------
    @classmethod
    def get_dashboard_kpis(cls, user: dict[str, Any] | None = None) -> dict[str, Any]:
        with get_connection() as conn:
            raw_assets = [dict(r) for r in conn.execute("SELECT * FROM assets_tree").fetchall()]
            scoped_assets = filter_asset_nodes_for_user(raw_assets, user, conn)
            total_assets = len(scoped_assets)

            status_counts: dict[str, int] = {}
            active_machines = 0
            for a in scoped_assets:
                lvl = int(a.get("level") or 1)
                if lvl in (3, 5):
                    active_machines += 1
                if lvl >= 3:
                    st = str(a.get("status") or "operational")
                    status_counts[st] = status_counts.get(st, 0) + 1
            active_machines = max(1, active_machines)

            total_equip = sum(status_counts.values()) or 1
            operational_equip = status_counts.get("operational", 0)
            availability_pct = round((operational_equip / total_equip) * 100, 1)

            all_wos = cls.list_work_orders("all", user=user, include_archived=True)
            active_wos = [w for w in all_wos if not w.get("is_archived")]
            open_wos = sum(1 for w in active_wos if w.get("status") in ("open", "in_progress", "pending_closure"))
            pm_total = sum(1 for w in all_wos if w.get("wo_type") == "PM")
            pm_done = sum(1 for w in all_wos if w.get("wo_type") == "PM" and w.get("status") == "completed")
            pm_compliance_pct = round((pm_done / pm_total) * 100, 1) if pm_total else 100.0

            all_ems = cls.list_em_logs(user=user, include_archived=True)
            active_ems = [e for e in all_ems if not e.get("is_archived")]
            wos = active_wos
            ems = active_ems
            failure_count = len(all_ems)
            total_downtime_hrs = round(sum(float(e.get("downtime_minutes") or 0) for e in all_ems) / 60.0, 2)
            total_operating_hrs = max(1.0, (active_machines * 720.0) - total_downtime_hrs)
            mtbf_hours = round(total_operating_hrs / failure_count, 1) if failure_count > 0 else round(total_operating_hrs, 1)
            mttr_hours = round(total_downtime_hrs / failure_count, 2) if failure_count > 0 else 0.0

            if is_operator_hide_parts(user):
                low_stock_count = 0
            else:
                parts = [dict(r) for r in conn.execute("SELECT * FROM spare_parts").fetchall()]
                scoped_parts = filter_records_by_scope(
                    parts,
                    user,
                    conn,
                    asset_id_field="asset_node_id",
                    discipline_field="category",
                    is_parts_table=True,
                )
                low_stock_count = sum(1 for p in scoped_parts if float(p.get("quantity") or 0) <= float(p.get("min_stock") or 0))

            personnel_count = int(
                conn.execute(
                    """
                    SELECT COUNT(*) AS c FROM personnel
                    WHERE is_active = 1
                      AND COALESCE(approval_status, 'approved') = 'approved'
                      AND COALESCE(is_developer, 0) = 0
                    """
                ).fetchone()["c"]
            )

            recent_wos = [
                {
                    "id": w["id"],
                    "wo_number": w["wo_number"],
                    "doc_number": w.get("doc_number") or w["wo_number"],
                    "title": w["title"],
                    "wo_type": w["wo_type"],
                    "priority": w["priority"],
                    "status": w["status"],
                    "closure_status": w.get("closure_status") or w["status"],
                    "due_date": w["due_date"],
                    "asset_name": w["asset_name"],
                    "asset_code": w["asset_code"],
                }
                for w in active_wos[:6]
            ]

            recent_ems = [
                {
                    "id": e["id"],
                    "doc_number": e.get("doc_number") or f"EM-{e['id']:04d}",
                    "title": e["title"],
                    "started_at": e["started_at"],
                    "ended_at": e["ended_at"],
                    "closure_status": e.get("closure_status") or "open",
                    "downtime_minutes": e["downtime_minutes"],
                    "disciplines": e.get("disciplines", []),
                    "asset_name": e["asset_name"],
                    "asset_code": e["asset_code"],
                }
                for e in active_ems[:5]
            ]

            versions = [
                dict(r)
                for r in conn.execute("SELECT version, release_date, title FROM system_versions ORDER BY id DESC").fetchall()
            ]

            unread_notifications = 0
            if user:
                unread_notifications = int(
                    conn.execute(
                        "SELECT COUNT(*) AS c FROM notifications WHERE recipient_personnel_id = ? AND is_read = 0",
                        (int(user["id"]),),
                    ).fetchone()["c"]
                )

            reports_count = len(cls.list_work_reports(user=user))

            from .jalali_util import JALALI_MONTHS_FA, current_jalali_ym, iso_to_jalali_str, jalali_month_bounds
            from .personnel_repo import PersonnelRepository

            cur_jy, cur_jm = current_jalali_ym()
            m_start_iso, m_end_iso = jalali_month_bounds(cur_jy, cur_jm)

            personal_block: dict[str, Any] = {
                "month_year": f"{JALALI_MONTHS_FA[cur_jm - 1]} {cur_jy}",
                "jalali_year": cur_jy,
                "jalali_month": cur_jm,
                "assigned_work_orders": [],
                "assigned_open_count": 0,
                "unread_notifications": unread_notifications,
                "recent_notifications": [],
                "monthly_approved_overtime_hours": 0.0,
                "monthly_pending_overtime_hours": 0.0,
                "monthly_approved_leave_hours": 0.0,
                "monthly_approved_leave_days": 0.0,
                "monthly_work_report_hours": 0.0,
                "pending_team_approvals": 0,
            }

            if user:
                uid = int(user["id"])
                uname_full = str(user.get("full_name") or "").strip()
                my_wos = []
                for w in wos:
                    assigned_ids = w.get("assigned_personnel_ids") or []
                    if isinstance(assigned_ids, str):
                        assigned_ids = [int(x) for x in _parse_json_list(assigned_ids) if str(x).isdigit()]
                    is_mine = (uid in assigned_ids) or (uname_full and uname_full in str(w.get("assigned_to") or ""))
                    if is_mine:
                        my_wos.append({
                            "id": w["id"],
                            "wo_number": w["wo_number"],
                            "title": w["title"],
                            "wo_type": w["wo_type"],
                            "priority": w["priority"],
                            "status": w["status"],
                            "due_date": w["due_date"],
                            "due_date_jalali": iso_to_jalali_str(w.get("due_date")),
                            "asset_name": w["asset_name"],
                            "asset_code": w["asset_code"],
                        })
                personal_block["assigned_work_orders"] = my_wos[:8]
                personal_block["assigned_open_count"] = sum(1 for w in my_wos if w.get("status") in ("open", "in_progress"))

                notif_rows = conn.execute(
                    """
                    SELECT n.id, n.title, n.message, n.notification_role, n.is_read, n.created_at,
                           n.em_log_id, n.work_order_id, n.asset_node_id, n.part_requisition_id, n.purchase_request_id, n.link_form,
                           a.name AS asset_name
                    FROM notifications n
                    LEFT JOIN assets_tree a ON a.id = n.asset_node_id
                    WHERE n.recipient_personnel_id = ?
                    ORDER BY n.is_read ASC, n.id DESC LIMIT 6
                    """,
                    (uid,),
                ).fetchall()
                personal_block["recent_notifications"] = [
                    {**dict(nr), "created_at_jalali": iso_to_jalali_str(nr["created_at"], with_time=True)}
                    for nr in notif_rows
                ]

                ot_rows = conn.execute(
                    "SELECT hours, status FROM personnel_overtime WHERE personnel_id = ? AND overtime_date BETWEEN ? AND ?",
                    (uid, m_start_iso, m_end_iso),
                ).fetchall()
                personal_block["monthly_approved_overtime_hours"] = round(
                    sum(float(r["hours"] or 0) for r in ot_rows if r["status"] == "approved"), 2
                )
                personal_block["monthly_pending_overtime_hours"] = round(
                    sum(float(r["hours"] or 0) for r in ot_rows if r["status"] == "pending"), 2
                )

                ls_rows = conn.execute(
                    """
                    SELECT request_type, status, start_date, end_date, start_time, end_time, total_hours
                    FROM personnel_leave_swaps
                    WHERE personnel_id = ? AND start_date <= ? AND end_date >= ?
                    """,
                    (uid, m_end_iso, m_start_iso),
                ).fetchall()
                app_leave_hrs = 0.0
                for lr in ls_rows:
                    if lr["request_type"] == "leave" and lr["status"] == "approved":
                        hrs = float(lr["total_hours"] or 0)
                        if hrs <= 0:
                            hrs = PersonnelRepository._calc_leave_hours(
                                str(lr["start_date"] or ""),
                                str(lr["end_date"] or ""),
                                str(lr["start_time"] or "00:00"),
                                str(lr["end_time"] or "23:59"),
                            )
                        app_leave_hrs += hrs
                personal_block["monthly_approved_leave_hours"] = round(app_leave_hrs, 2)
                personal_block["monthly_approved_leave_days"] = round(app_leave_hrs / 8.0, 2)

                wr_rows = conn.execute(
                    "SELECT work_hours, work_started_at, stop_started_at, created_at FROM work_reports WHERE personnel_id = ?",
                    (uid,),
                ).fetchall()
                wr_hrs = 0.0
                for wr in wr_rows:
                    ref_d = str(wr["work_started_at"] or wr["stop_started_at"] or wr["created_at"] or "")[:10]
                    if ref_d and m_start_iso <= ref_d <= m_end_iso:
                        wr_hrs += float(wr["work_hours"] or 0)
                personal_block["monthly_work_report_hours"] = round(wr_hrs, 2)

                if PersonnelRepository.can_approve_users(user):
                    p_ot = int(conn.execute("SELECT COUNT(*) AS c FROM personnel_overtime WHERE status = 'pending'").fetchone()["c"])
                    p_ls = int(conn.execute("SELECT COUNT(*) AS c FROM personnel_leave_swaps WHERE status = 'pending'").fetchone()["c"])
                    personal_block["pending_team_approvals"] = p_ot + p_ls

        for rw in recent_wos:
            rw["due_date_jalali"] = iso_to_jalali_str(rw.get("due_date"))
        for re_row in recent_ems:
            re_row["started_at_jalali"] = iso_to_jalali_str(re_row.get("started_at"), with_time=True)
            re_row["ended_at_jalali"] = iso_to_jalali_str(re_row.get("ended_at"), with_time=True)

        return {
            "kpis": {
                "mtbf_hours": mtbf_hours,
                "mttr_hours": mttr_hours,
                "availability_pct": availability_pct,
                "pm_compliance_pct": pm_compliance_pct,
                "open_work_orders": open_wos,
                "low_stock_count": low_stock_count,
                "total_assets": total_assets,
                "personnel_count": personnel_count,
                "failure_count": failure_count,
                "total_downtime_hours": total_downtime_hrs,
                "unread_notifications": unread_notifications,
                "work_reports_count": reports_count,
            },
            "personal": personal_block,
            "status_breakdown": status_counts,
            "recent_work_orders": recent_wos,
            "recent_em_logs": recent_ems,
            "latest_version": versions[0] if versions else None,
        }
