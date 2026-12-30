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

from .connection import get_connection
from .forensic_logger import log_event
from .scope_helper import (
    filter_asset_nodes_for_user,
    filter_records_by_scope,
    get_allowed_asset_subtree_ids,
    get_subordinate_person_ids,
    get_upper_manager_ids,
    is_operator_hide_parts,
    is_unrestricted_user,
    parse_scoped_asset_ids,
)
from .shift_engine import ShiftEngine
from .sql_compat import DbIntegrityError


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


class MaintenanceRepository:
    """Manages PM schedules, action templates, work orders, EM logs, notifications, work reports, and KPIs."""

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
    def list_work_orders(status_filter: str = "all", user: dict[str, Any] | None = None) -> list[dict[str, Any]]:
        with get_connection() as conn:
            sql = """
                SELECT wo.*, a.name AS asset_name, a.code AS asset_code, a.equipment_type, a.category AS asset_category
                FROM work_orders wo
                JOIN assets_tree a ON a.id = wo.asset_node_id
            """
            params: list[Any] = []
            if status_filter and status_filter != "all":
                sql += " WHERE wo.status = ?"
                params.append(status_filter)
            sql += " ORDER BY CASE wo.status WHEN 'open' THEN 1 WHEN 'in_progress' THEN 2 WHEN 'completed' THEN 3 ELSE 4 END, wo.due_date ASC, wo.id DESC"
            rows = conn.execute(sql, params).fetchall()

            hide_parts = is_operator_hide_parts(user)
            out: list[dict[str, Any]] = []
            for r in rows:
                item = dict(r)
                item["consumed_parts"] = [] if hide_parts else _parse_json_list(item.get("consumed_parts"))
                item["selected_actions"] = _parse_json_list(item.get("selected_actions"))
                item["assigned_personnel_ids"] = [int(x) for x in _parse_json_list(item.get("assigned_personnel_ids")) if str(x).isdigit()]
                item["disciplines"] = _parse_disciplines(item.get("discipline") or item.get("asset_category"))
                try:
                    item["custom_fields"] = json.loads(item.get("custom_fields") or "{}")
                except (ValueError, TypeError):
                    item["custom_fields"] = {}
                out.append(item)

            return filter_records_by_scope(
                out,
                user,
                conn,
                asset_id_field="asset_node_id",
                disciplines_list_field="disciplines",
            )

    @staticmethod
    def create_work_order(payload: dict[str, Any], user: dict[str, Any] | None = None) -> dict[str, Any]:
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

        with get_connection() as conn:
            _assert_asset_writable(asset_node_id, user, conn)
            cnt = conn.execute("SELECT COALESCE(MAX(id), 0) + 1 AS nxt FROM work_orders").fetchone()["nxt"]
            wo_number = str(payload.get("wo_number") or f"WO-1405-{int(cnt):03d}").strip()
            cur = conn.execute(
                """
                INSERT INTO work_orders
                (wo_number, asset_node_id, pm_schedule_id, em_log_id, wo_type, discipline, title, description,
                 priority, status, assigned_to, assigned_personnel_ids, due_date, actual_work_hours,
                 consumed_parts, selected_actions, custom_fields)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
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
                    str(payload.get("assigned_to") or "").strip(),
                    json.dumps(assigned_pids, ensure_ascii=False),
                    str(payload.get("due_date") or datetime.now().strftime("%Y-%m-%d")),
                    float(payload.get("actual_work_hours") or 0),
                    json.dumps(consumed_parts, ensure_ascii=False),
                    json.dumps(selected_actions, ensure_ascii=False),
                    cf_json,
                ),
            )
            row = conn.execute(
                """
                SELECT wo.*, a.name AS asset_name, a.code AS asset_code, a.equipment_type
                FROM work_orders wo JOIN assets_tree a ON a.id = wo.asset_node_id
                WHERE wo.id = ?
                """,
                (int(cur.lastrowid),),
            ).fetchone()
            item = dict(row)
            item["consumed_parts"] = _parse_json_list(item.get("consumed_parts"))
            item["selected_actions"] = _parse_json_list(item.get("selected_actions"))
            item["assigned_personnel_ids"] = [int(x) for x in _parse_json_list(item.get("assigned_personnel_ids")) if str(x).isdigit()]
            return item

    @staticmethod
    def update_work_order_status(wo_id: int, new_status: str, user: dict[str, Any] | None = None) -> dict[str, Any]:
        with get_connection() as conn:
            existing = conn.execute("SELECT * FROM work_orders WHERE id = ?", (wo_id,)).fetchone()
            if not existing:
                raise ValueError("دستور کار یافت نشد.")
            _assert_asset_writable(int(existing["asset_node_id"]), user, conn)

            was_completed = existing["status"] == "completed"
            completed_at = datetime.now().strftime("%Y-%m-%d %H:%M:%S") if new_status == "completed" else existing["completed_at"]

            if new_status == "completed" and not was_completed:
                parts = _parse_json_list(existing["consumed_parts"])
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
                                "notes": f"مصرف مستقیم در دستور کار {existing['wo_number']}",
                            })
                if doc_items:
                    from .warehouse_repo import WarehouseRepository

                    WarehouseRepository._create_document_in_conn(
                        conn,
                        doc_type="issue",
                        title=f"خروج مستقیم قطعات دستور کار {existing['wo_number']}",
                        items=doc_items,
                        actor_user=user,
                        notes=f"خروج قطعات مصرف‌شده در بستن دستور کار {existing['wo_number']}",
                        ref_type="work_order",
                        ref_id=int(wo_id),
                        reference_code=str(existing["wo_number"] or ""),
                        apply_stock_update=False,
                    )
                conn.execute(
                    "UPDATE assets_tree SET status = 'operational', updated_at = datetime('now') WHERE id = ? AND status != 'operational'",
                    (existing["asset_node_id"],),
                )

            conn.execute(
                "UPDATE work_orders SET status = ?, completed_at = ?, updated_at = datetime('now') WHERE id = ?",
                (new_status, completed_at, wo_id),
            )
            row = conn.execute(
                """
                SELECT wo.*, a.name AS asset_name, a.code AS asset_code, a.equipment_type
                FROM work_orders wo JOIN assets_tree a ON a.id = wo.asset_node_id
                WHERE wo.id = ?
                """,
                (wo_id,),
            ).fetchone()
            item = dict(row)
            item["consumed_parts"] = _parse_json_list(item.get("consumed_parts"))
            item["selected_actions"] = _parse_json_list(item.get("selected_actions"))
            item["assigned_personnel_ids"] = [int(x) for x in _parse_json_list(item.get("assigned_personnel_ids")) if str(x).isdigit()]
            return item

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
    def list_em_logs(user: dict[str, Any] | None = None) -> list[dict[str, Any]]:
        with get_connection() as conn:
            rows = conn.execute(
                """
                SELECT em.*, a.name AS asset_name, a.code AS asset_code, a.category AS asset_category,
                       wo.wo_number
                FROM em_logs em
                JOIN assets_tree a ON a.id = em.asset_node_id
                LEFT JOIN work_orders wo ON wo.id = em.work_order_id
                ORDER BY CASE WHEN em.ended_at IS NULL THEN 0 ELSE 1 END ASC, em.started_at DESC, em.id DESC
                """
            ).fetchall()

            people_map = {
                int(r["id"]): f"{r['first_name']} {r['last_name']}".strip()
                for r in conn.execute("SELECT id, first_name, last_name FROM personnel WHERE COALESCE(is_developer, 0) = 0").fetchall()
            }

            out: list[dict[str, Any]] = []
            for r in rows:
                d = dict(r)
                d["disciplines"] = _parse_disciplines(d.get("disciplines_json") or d.get("asset_category"))
                raw_pids = _parse_json_list(d.get("tagged_personnel_ids"))
                tagged_ids = [int(x) for x in raw_pids if str(x).isdigit()]
                d["tagged_personnel_ids"] = tagged_ids
                d["tagged_personnel_names"] = [people_map[pid] for pid in tagged_ids if pid in people_map]
                try:
                    d["custom_fields"] = json.loads(d.get("custom_fields") or "{}")
                except (ValueError, TypeError):
                    d["custom_fields"] = {}
                out.append(d)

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

                new_asset_status = "operational" if ended_at else "breakdown"
                conn.execute(
                    "UPDATE assets_tree SET status = ?, updated_at = datetime('now') WHERE id = ?",
                    (new_asset_status, asset_node_id),
                )

                create_wo = payload.get("create_work_order", True)
                wo_id = None
                if create_wo:
                    cnt = conn.execute("SELECT COALESCE(MAX(id), 0) + 1 AS nxt FROM work_orders").fetchone()["nxt"]
                    wo_number = f"WO-1405-{int(cnt):03d}"
                    wo_cur = conn.execute(
                        """
                        INSERT INTO work_orders
                        (wo_number, asset_node_id, wo_type, discipline, title, description, priority, status,
                         assigned_to, assigned_personnel_ids, due_date, completed_at, actual_work_hours)
                        VALUES (?, ?, 'EM', ?, ?, ?, 'critical', ?, ?, ?, ?, ?, ?)
                        """,
                        (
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
                        ),
                    )
                    wo_id = int(wo_cur.lastrowid)

                try:
                    cur = conn.execute(
                        """
                        INSERT INTO em_logs
                        (asset_node_id, work_order_id, tx_key, title, disciplines_json, tagged_personnel_ids,
                         failure_mode, root_cause, action_taken, started_at, ended_at,
                         downtime_minutes, work_hours, reported_by, resolved_by_id, resolved_by_name, custom_fields)
                        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                        """,
                        (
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
                    notif_title = f"توقف/خرابی {disc_label}: {asset_row['name']}"
                    notif_msg = (
                        f"تجهیز «{asset_row['name']} ({asset_row['code']})» دچار توقف شد: {title}. "
                        f"تخصص‌ها: {disc_label} | تکنیسین‌های تگ‌شده: {tech_str} | گزارش‌دهنده: {reported_by or 'اپراتور'}"
                    )
                    notified_count = 0
                    for tid in tagged_ids:
                        conn.execute(
                            """
                            INSERT INTO notifications
                            (recipient_personnel_id, em_log_id, work_order_id, asset_node_id, title, message, disciplines_json, notification_role)
                            VALUES (?, ?, ?, ?, ?, ?, ?, 'technician')
                            """,
                            (tid, em_id, wo_id, asset_node_id, notif_title, notif_msg, json.dumps(disciplines, ensure_ascii=False)),
                        )
                        notified_count += 1

                    mgr_msg = f"[ارجاع به مدیر بالادستی] {notif_msg}"
                    for mid in upper_manager_ids:
                        conn.execute(
                            """
                            INSERT INTO notifications
                            (recipient_personnel_id, em_log_id, work_order_id, asset_node_id, title, message, disciplines_json, notification_role)
                            VALUES (?, ?, ?, ?, ?, ?, ?, 'upper_manager')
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

                    row = conn.execute(
                        """
                        SELECT em.*, a.name AS asset_name, a.code AS asset_code, wo.wo_number
                        FROM em_logs em
                        JOIN assets_tree a ON a.id = em.asset_node_id
                        LEFT JOIN work_orders wo ON wo.id = em.work_order_id
                        WHERE em.id = ?
                        """,
                        (em_id,),
                    ).fetchone()
                    out = dict(row)
                    out["disciplines"] = disciplines
                    out["tagged_personnel_ids"] = tagged_ids
                    out["tagged_personnel_names"] = tagged_names
                    out["upper_manager_ids"] = upper_manager_ids
                    out["notifications_sent"] = notified_count
                    result_em = out

        if dup_error_msg:
            log_event("WARNING", "database", f"Duplicate EM transaction prevented: {dup_error_msg}", exc=dup_exc, params=payload)
            raise ValueError(dup_error_msg)

        assert result_em is not None
        return result_em

    @staticmethod
    def resolve_em_log(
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
            _assert_asset_writable(int(existing["asset_node_id"]), user, conn)

            end_str = str(end_input or datetime.now().strftime("%Y-%m-%d %H:%M:%S")).replace("T", " ")
            calc_mins, calc_hrs = _calc_minutes_and_hours(existing["started_at"], end_str)
            downtime_minutes = calc_mins if calc_mins > 0 else int(existing["downtime_minutes"] or 0)
            work_hours = float(work_hours_input) if work_hours_input not in (None, "", 0, "0") else calc_hrs

            final_action = action_taken or existing["action_taken"] or "رفع عیب و راه‌اندازی مجدد تجهیز"
            final_root_cause = root_cause or existing["root_cause"] or existing["failure_mode"] or ""

            if resolved_by_id_input:
                r_id = int(resolved_by_id_input)
                r_row = conn.execute("SELECT first_name, last_name FROM personnel WHERE id = ?", (r_id,)).fetchone()
                r_name = resolved_by_name_input or (f"{r_row['first_name']} {r_row['last_name']}".strip() if r_row else "")
            elif user:
                r_id = int(user["id"])
                r_name = resolved_by_name_input or str(user.get("full_name") or "")
            else:
                tagged = [int(x) for x in _parse_json_list(existing["tagged_personnel_ids"]) if str(x).isdigit()]
                r_id = tagged[0] if tagged else None
                r_name = resolved_by_name_input or str(existing["reported_by"] or "تکنیسین تعمیرات")

            conn.execute(
                """
                UPDATE em_logs
                SET ended_at = ?, action_taken = ?, root_cause = ?, downtime_minutes = ?,
                    work_hours = ?, resolved_by_id = ?, resolved_by_name = ?
                WHERE id = ?
                """,
                (end_str, final_action, final_root_cause, downtime_minutes, work_hours, r_id, r_name, em_id),
            )
            conn.execute(
                "UPDATE assets_tree SET status = 'operational', updated_at = datetime('now') WHERE id = ?",
                (existing["asset_node_id"],),
            )

            wo_id = existing["work_order_id"]
            if wo_id:
                wo_row = conn.execute("SELECT * FROM work_orders WHERE id = ?", (wo_id,)).fetchone()
                parts_to_deduct = consumed_parts or (_parse_json_list(wo_row["consumed_parts"]) if wo_row else [])
                if wo_row and wo_row["status"] != "completed":
                    for p in parts_to_deduct:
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
                        consumed_parts = COALESCE(?, consumed_parts), updated_at = datetime('now')
                    WHERE id = ?
                    """,
                    (
                        end_str,
                        work_hours,
                        json.dumps(consumed_parts, ensure_ascii=False) if consumed_parts else None,
                        wo_id,
                    ),
                )

            if r_id:
                conn.execute(
                    "UPDATE notifications SET is_read = 1 WHERE em_log_id = ? AND recipient_personnel_id = ?",
                    (em_id, r_id),
                )

            disciplines = _parse_disciplines(existing["disciplines_json"])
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
                        end_str,
                        downtime_minutes,
                        work_started_at or existing["started_at"],
                        end_str,
                        work_hours,
                        final_root_cause,
                        final_action,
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
                        end_str,
                        downtime_minutes,
                        work_started_at or existing["started_at"],
                        end_str,
                        work_hours,
                        final_root_cause,
                        final_action,
                        notes,
                    ),
                )

            row = conn.execute(
                """
                SELECT em.*, a.name AS asset_name, a.code AS asset_code, wo.wo_number
                FROM em_logs em
                JOIN assets_tree a ON a.id = em.asset_node_id
                LEFT JOIN work_orders wo ON wo.id = em.work_order_id
                WHERE em.id = ?
                """,
                (em_id,),
            ).fetchone()
            out = dict(row)
            out["disciplines"] = disciplines
            out["tagged_personnel_ids"] = [int(x) for x in _parse_json_list(out.get("tagged_personnel_ids")) if str(x).isdigit()]
            return out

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

            wos = cls.list_work_orders("all", user=user)
            open_wos = sum(1 for w in wos if w.get("status") in ("open", "in_progress"))
            pm_total = sum(1 for w in wos if w.get("wo_type") == "PM")
            pm_done = sum(1 for w in wos if w.get("wo_type") == "PM" and w.get("status") == "completed")
            pm_compliance_pct = round((pm_done / pm_total) * 100, 1) if pm_total else 100.0

            ems = cls.list_em_logs(user=user)
            failure_count = len(ems)
            total_downtime_hrs = round(sum(float(e.get("downtime_minutes") or 0) for e in ems) / 60.0, 2)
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
                    "title": w["title"],
                    "wo_type": w["wo_type"],
                    "priority": w["priority"],
                    "status": w["status"],
                    "due_date": w["due_date"],
                    "asset_name": w["asset_name"],
                    "asset_code": w["asset_code"],
                }
                for w in wos[:6]
            ]

            recent_ems = [
                {
                    "id": e["id"],
                    "title": e["title"],
                    "started_at": e["started_at"],
                    "ended_at": e["ended_at"],
                    "downtime_minutes": e["downtime_minutes"],
                    "disciplines": e.get("disciplines", []),
                    "asset_name": e["asset_name"],
                    "asset_code": e["asset_code"],
                }
                for e in ems[:5]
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
