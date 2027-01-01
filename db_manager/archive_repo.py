"""
Categorized Archive & Document Edit Audit Trail Repository (بایگانی دسته‌بندی‌شده و تاریخچه ویرایش اسناد).
Enforces automatic RBAC matching by user module permissions, organizational unit subtree,
subordinate hierarchy, and asset subtree.
"""

from __future__ import annotations

import json
from typing import Any

from .connection import get_connection
from .jalali_util import iso_to_jalali_str, normalize_to_iso_date
from .scope_helper import (
    get_allowed_asset_subtree_ids,
    get_allowed_org_unit_ids,
    get_subordinate_person_ids,
    is_unrestricted_user,
    parse_user_disciplines,
    user_can,
)

ARCHIVE_CATEGORIES: dict[str, str] = {
    "em": "خرابی‌های اضطراری (EM)",
    "pm_wo": "دستور کارهای نت (PM / CM)",
    "warehouse_parts": "انبار و تحویل قطعه",
    "purchase": "درخواست‌های خرید",
    "leave_swap": "مرخصی و جابه‌جایی شیفت",
    "overtime": "اضافه‌کار پرسنلی",
    "shifts": "شیفت‌ها و نوبت‌کاری",
    "personnel_admin": "امور اداری، پرسنل و دسترسی",
    "other": "سایر رویدادها",
}

ACTION_LABELS_FA: dict[str, str] = {
    "created": "ثبت اولیه",
    "edited": "ویرایش اطلاعات",
    "progress_updated": "ثبت پیشرفت کار",
    "closure_submitted": "ارسال برای تایید بستن",
    "closure_approved": "تایید مرحله بستن",
    "closure_rejected": "عودت مرحله بستن",
    "closed_archived": "تایید نهایی و بایگانی",
    "reviewed": "بررسی و تایید/رد",
    "delivered": "تحویل از انبار",
    "received": "دریافت کالا به انبار",
    "stock_doc": "سند انبار",
    "audit": "انبارگردانی",
    "deleted": "حذف",
}

CHANNEL_LABELS_FA: dict[str, str] = {
    "form_create": "ثبت از طریق فرم",
    "form_edit": "ویرایش مستقیم در فرم",
    "progress_update": "ثبت پیشرفت کار ارجاعی",
    "status_change": "تغییر وضعیت",
    "stop_resolve": "ثبت پایان توقف",
    "closure_submit": "ارسال در زنجیره تایید بستن",
    "closure_review": "بررسی مرحله تایید بستن",
    "storekeeper_doc": "صدور سند انباردار",
    "warehouse_audit": "ثبت انبارگردانی",
    "admin_review": "بررسی امور اداری / سرپرست",
    "api": "درخواست سیستمی",
}


def _safe_json_loads(raw: Any, fallback: Any) -> Any:
    if isinstance(raw, type(fallback)):
        return raw
    try:
        parsed = json.loads(raw or ("{}" if isinstance(fallback, dict) else "[]"))
        return parsed if isinstance(parsed, type(fallback)) else fallback
    except (ValueError, TypeError):
        return fallback


def _fmt_diff_val(val: Any) -> str:
    if val is None or val == "":
        return "—"
    if isinstance(val, bool):
        return "بله" if val else "خیر"
    if isinstance(val, (list, dict)):
        if not val:
            return "—"
        if isinstance(val, list):
            parts = []
            for item in val:
                if isinstance(item, dict):
                    lbl = item.get("part_name") or item.get("title") or item.get("label") or item.get("full_name") or str(item)
                    qty = item.get("qty")
                    parts.append(f"{lbl} ({qty})" if qty is not None else str(lbl))
                else:
                    parts.append(str(item))
            return "، ".join(parts)
        return json.dumps(val, ensure_ascii=False)
    return str(val)


class ArchiveRepository:
    """Manages persistent categorized archive records and field-level document edit audit trails."""

    @staticmethod
    def compute_diff(
        old_data: dict[str, Any],
        new_data: dict[str, Any],
        field_labels: dict[str, str],
    ) -> list[dict[str, Any]]:
        changes: list[dict[str, Any]] = []
        for field_key, label in field_labels.items():
            if field_key not in new_data:
                continue
            before_raw = old_data.get(field_key)
            after_raw = new_data.get(field_key)
            before_str = _fmt_diff_val(before_raw)
            after_str = _fmt_diff_val(after_raw)
            if before_str != after_str:
                changes.append({
                    "field": field_key,
                    "label": label,
                    "before": before_str,
                    "after": after_str,
                })
        return changes

    @staticmethod
    def record_edit_history(
        conn: Any,
        *,
        entity_type: str,
        entity_id: int,
        doc_number: str = "",
        actor_user: dict[str, Any] | None = None,
        channel: str = "form_edit",
        summary: str = "",
        changes: list[dict[str, Any]] | None = None,
    ) -> int:
        actor_id = int(actor_user["id"]) if actor_user and actor_user.get("id") else None
        actor_name = (
            str(actor_user.get("full_name") or actor_user.get("username") or "کاربر سامانه").strip()
            if actor_user
            else "سیستم"
        )
        actor_role = str(actor_user.get("role_title") or "").strip() if actor_user else ""
        cur = conn.execute(
            """
            INSERT INTO document_edit_history
            (entity_type, entity_id, doc_number, edited_by, edited_by_name, editor_role, channel, summary, changes_json, edited_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'))
            """,
            (
                str(entity_type),
                int(entity_id),
                str(doc_number or ""),
                actor_id,
                actor_name,
                actor_role,
                str(channel or "form_edit"),
                str(summary or ""),
                json.dumps(changes or [], ensure_ascii=False),
            ),
        )
        return int(cur.lastrowid)

    @staticmethod
    def list_edit_history(
        entity_type: str,
        entity_id: int,
        user: dict[str, Any] | None = None,
    ) -> list[dict[str, Any]]:
        with get_connection() as conn:
            if user and not is_unrestricted_user(user):
                if entity_type == "work_order":
                    if not user_can(user, "work_orders", "view"):
                        raise PermissionError("شما مجوز مشاهده سابقه این دستور کار را ندارید.")
                    row = conn.execute("SELECT asset_node_id FROM work_orders WHERE id = ?", (int(entity_id),)).fetchone()
                    if row:
                        allowed = get_allowed_asset_subtree_ids(user, conn)
                        if allowed is not None and int(row["asset_node_id"]) not in allowed:
                            raise PermissionError("دسترسی به سابقه این تجهیز خارج از محدوده شماست.")
                elif entity_type == "em_log":
                    if not user_can(user, "em_logs", "view"):
                        raise PermissionError("شما مجوز مشاهده سابقه این توقف را ندارید.")
                    row = conn.execute("SELECT asset_node_id FROM em_logs WHERE id = ?", (int(entity_id),)).fetchone()
                    if row:
                        allowed = get_allowed_asset_subtree_ids(user, conn)
                        if allowed is not None and int(row["asset_node_id"]) not in allowed:
                            raise PermissionError("دسترسی به سابقه این تجهیز خارج از محدوده شماست.")

            rows = conn.execute(
                """
                SELECT * FROM document_edit_history
                WHERE entity_type = ? AND entity_id = ?
                ORDER BY id DESC
                """,
                (str(entity_type), int(entity_id)),
            ).fetchall()
            out: list[dict[str, Any]] = []
            for r in rows:
                d = dict(r)
                d["changes"] = _safe_json_loads(d.pop("changes_json", "[]"), [])
                d["channel_label"] = CHANNEL_LABELS_FA.get(str(d.get("channel") or ""), str(d.get("channel") or ""))
                d["edited_at_jalali"] = iso_to_jalali_str(d.get("edited_at"), with_time=True)
                out.append(d)
            return out

    @staticmethod
    def record_archive(
        conn: Any,
        *,
        category: str,
        action_type: str,
        entity_type: str,
        entity_id: int | None = None,
        doc_number: str = "",
        title: str = "",
        summary: str = "",
        actor_user: dict[str, Any] | None = None,
        channel: str = "form_create",
        org_unit_id: int | None = None,
        asset_node_id: int | None = None,
        discipline: str = "",
        details: dict[str, Any] | None = None,
        event_date: str | None = None,
    ) -> int:
        cat = category if category in ARCHIVE_CATEGORIES else "other"
        actor_id = int(actor_user["id"]) if actor_user and actor_user.get("id") else None
        actor_name = (
            str(actor_user.get("full_name") or actor_user.get("username") or "کاربر سامانه").strip()
            if actor_user
            else "سیستم"
        )
        actor_role = str(actor_user.get("role_title") or "").strip() if actor_user else ""
        eff_unit_id = org_unit_id
        if eff_unit_id is None and actor_user and actor_user.get("org_unit_id"):
            eff_unit_id = int(actor_user["org_unit_id"])
        ev_date = normalize_to_iso_date(str(event_date or "").strip()) if event_date else ""

        cur = conn.execute(
            """
            INSERT INTO archive_records
            (category, action_type, entity_type, entity_id, doc_number, title, summary,
             actor_id, actor_name, actor_role, channel, org_unit_id, asset_node_id, discipline,
             details_json, event_date, created_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, COALESCE(NULLIF(?, ''), datetime('now')), datetime('now'))
            """,
            (
                cat,
                str(action_type or "created"),
                str(entity_type or ""),
                int(entity_id) if entity_id is not None else None,
                str(doc_number or ""),
                str(title or ""),
                str(summary or ""),
                actor_id,
                actor_name,
                actor_role,
                str(channel or "form_create"),
                int(eff_unit_id) if eff_unit_id not in (None, "", 0, "0") else None,
                int(asset_node_id) if asset_node_id not in (None, "", 0, "0") else None,
                str(discipline or ""),
                json.dumps(details or {}, ensure_ascii=False),
                ev_date,
            ),
        )
        return int(cur.lastrowid)

    @classmethod
    def log(cls, **kwargs: Any) -> int:
        with get_connection() as conn:
            return cls.record_archive(conn, **kwargs)

    @staticmethod
    def allowed_categories_for_user(user: dict[str, Any] | None) -> set[str]:
        if not user:
            return set()
        if is_unrestricted_user(user):
            return set(ARCHIVE_CATEGORIES.keys())

        allowed: set[str] = set()
        if user_can(user, "em_logs", "view"):
            allowed.add("em")
        if user_can(user, "work_orders", "view"):
            allowed.add("pm_wo")
        if user_can(user, "storekeeper", "view") or user_can(user, "spare_parts", "view"):
            allowed.add("warehouse_parts")
            allowed.add("purchase")
        elif user_can(user, "work_orders", "view"):
            allowed.add("purchase")

        if user_can(user, "admin_affairs", "view") or user_can(user, "personnel_org", "view"):
            allowed.update({"leave_swap", "overtime", "shifts", "personnel_admin"})
        elif user_can(user, "personal_events", "view"):
            allowed.update({"leave_swap", "overtime"})

        if user_can(user, "work_reports", "view"):
            allowed.update({"em", "pm_wo"} & allowed if allowed else set())
        return allowed

    @classmethod
    def _is_record_visible_to_user(
        cls,
        rec: dict[str, Any],
        user: dict[str, Any],
        allowed_categories: set[str],
        allowed_assets: set[int] | None,
        allowed_units: set[int] | None,
        subordinate_ids: set[int] | None,
        allowed_disciplines: set[str] | None,
    ) -> bool:
        cat = str(rec.get("category") or "other")
        if cat not in allowed_categories:
            return False

        uid = int(user["id"])
        actor_id = rec.get("actor_id")
        is_self_actor = actor_id is not None and int(actor_id) == uid
        details = rec.get("details") if isinstance(rec.get("details"), dict) else {}
        target_pid = details.get("target_personnel_id") or details.get("personnel_id") or details.get("requester_id")
        is_self_target = target_pid is not None and str(target_pid).isdigit() and int(target_pid) == uid

        if cat in ("em", "pm_wo"):
            aid = rec.get("asset_node_id")
            if allowed_assets is not None:
                if aid is None or int(aid) not in allowed_assets:
                    if not is_self_actor:
                        return False
            if allowed_disciplines is not None:
                disc_str = str(rec.get("discipline") or "").strip()
                if disc_str and disc_str != "عمومی":
                    rec_discs = {d.strip() for d in disc_str.replace("،", ",").split(",") if d.strip()}
                    if rec_discs and not (rec_discs & allowed_disciplines) and not is_self_actor:
                        return False
            return True

        if cat in ("leave_swap", "overtime", "personnel_admin"):
            has_hr_module = user_can(user, "admin_affairs", "view") or user_can(user, "personnel_org", "view")
            if not has_hr_module:
                return is_self_actor or is_self_target
            if is_self_actor or is_self_target:
                return True
            if target_pid is not None and str(target_pid).isdigit() and subordinate_ids is not None:
                if int(target_pid) in subordinate_ids:
                    return True
            ouid = rec.get("org_unit_id")
            if allowed_units is not None:
                if ouid is not None and int(ouid) in allowed_units:
                    return True
                return False
            return True

        if cat == "shifts":
            return user_can(user, "admin_affairs", "view") or user_can(user, "personnel_org", "view")

        if cat in ("warehouse_parts", "purchase"):
            if user_can(user, "storekeeper", "view"):
                return True
            if is_self_actor or is_self_target:
                return True
            aid = rec.get("asset_node_id")
            if allowed_assets is not None and aid is not None and int(aid) in allowed_assets:
                return True
            return allowed_assets is None and user_can(user, "spare_parts", "view")

        return is_self_actor

    @classmethod
    def list_archive_records(
        cls,
        user: dict[str, Any] | None,
        *,
        category: str = "all",
        action_type: str = "all",
        search: str = "",
        date_from: str = "",
        date_to: str = "",
        limit: int = 250,
    ) -> dict[str, Any]:
        if not user:
            return {"items": [], "categories": [], "allowed_categories": []}

        unrestricted = is_unrestricted_user(user)
        allowed_cats = cls.allowed_categories_for_user(user)

        with get_connection() as conn:
            allowed_assets = None if unrestricted else get_allowed_asset_subtree_ids(user, conn)
            allowed_units = None if unrestricted else get_allowed_org_unit_ids(user, conn)
            subordinate_ids = None if unrestricted else get_subordinate_person_ids(user, conn)
            allowed_disciplines = None if unrestricted else parse_user_disciplines(user)

            sql = """
                SELECT ar.*, a.name AS asset_name, a.code AS asset_code, ou.name AS org_unit_name
                FROM archive_records ar
                LEFT JOIN assets_tree a ON a.id = ar.asset_node_id
                LEFT JOIN org_units ou ON ou.id = ar.org_unit_id
            """
            clauses: list[str] = []
            params: list[Any] = []
            if action_type and action_type != "all":
                clauses.append("ar.action_type = ?")
                params.append(action_type.strip())
            if date_from.strip():
                df = normalize_to_iso_date(date_from.strip())[:10]
                if df:
                    clauses.append("substr(COALESCE(NULLIF(ar.event_date, ''), ar.created_at), 1, 10) >= ?")
                    params.append(df)
            if date_to.strip():
                dt = normalize_to_iso_date(date_to.strip())[:10]
                if dt:
                    clauses.append("substr(COALESCE(NULLIF(ar.event_date, ''), ar.created_at), 1, 10) <= ?")
                    params.append(dt)

            if clauses:
                sql += " WHERE " + " AND ".join(clauses)
            sql += " ORDER BY ar.id DESC LIMIT ?"
            params.append(max(50, min(int(limit) * 3, 1200)))

            rows = conn.execute(sql, params).fetchall()

        q = search.strip().lower()
        cat_counts: dict[str, int] = {k: 0 for k in ARCHIVE_CATEGORIES if unrestricted or k in allowed_cats}
        items: list[dict[str, Any]] = []

        for r in rows:
            d = dict(r)
            details = _safe_json_loads(d.pop("details_json", "{}"), {})
            d["details"] = details
            if not unrestricted and not cls._is_record_visible_to_user(
                d, user, allowed_cats, allowed_assets, allowed_units, subordinate_ids, allowed_disciplines
            ):
                continue

            cat_key = str(d.get("category") or "other")
            d["category_label"] = ARCHIVE_CATEGORIES.get(cat_key, cat_key)
            d["action_label"] = ACTION_LABELS_FA.get(str(d.get("action_type") or ""), str(d.get("action_type") or ""))
            d["channel_label"] = CHANNEL_LABELS_FA.get(str(d.get("channel") or ""), str(d.get("channel") or ""))
            ev_iso = str(d.get("event_date") or d.get("created_at") or "")
            d["event_date_jalali"] = iso_to_jalali_str(ev_iso, with_time=True)
            d["created_at_jalali"] = iso_to_jalali_str(d.get("created_at"), with_time=True)

            if q:
                haystack = " ".join(
                    [
                        str(d.get("doc_number") or ""),
                        str(d.get("title") or ""),
                        str(d.get("summary") or ""),
                        str(d.get("actor_name") or ""),
                        str(d.get("asset_name") or ""),
                        str(d.get("asset_code") or ""),
                        str(d.get("org_unit_name") or ""),
                        str(d.get("discipline") or ""),
                        str(details.get("part_code") or ""),
                        str(details.get("part_name") or ""),
                    ]
                ).lower()
                if q not in haystack:
                    continue

            cat_counts[cat_key] = cat_counts.get(cat_key, 0) + 1
            if category and category != "all" and cat_key != category:
                continue
            if len(items) < max(1, min(int(limit), 500)):
                items.append(d)

        ordered_cats = [
            {"key": k, "label": ARCHIVE_CATEGORIES[k], "count": cat_counts.get(k, 0)}
            for k in ARCHIVE_CATEGORIES
            if unrestricted or k in allowed_cats
        ]
        return {
            "items": items,
            "categories": ordered_cats,
            "allowed_categories": [c["key"] for c in ordered_cats],
        }
