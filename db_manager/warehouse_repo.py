"""
Repository for Storekeeper Operations (انباردار), Numbered Warehouse Documents,
Stock Audits / Re-Check (انبارگردانی), Multi-Stage Part Requisitions (درخواست قطعه),
and Purchase Requests (درخواست خرید به انبار) with Configurable Approval Chains.
"""

from __future__ import annotations

import json
from datetime import datetime, timezone
from typing import Any

from .archive_repo import ArchiveRepository
from .connection import get_connection
from .forensic_logger import log_event
from .jalali_util import iso_to_jalali_str, normalize_to_iso_date, today_jalali_ymd
from .scope_helper import (
    get_allowed_asset_subtree_ids,
    get_upper_manager_ids,
    is_unrestricted_user,
    user_can,
)

DEFAULT_STOREKEEPER_SETTINGS: dict[str, Any] = {
    "allow_negative_stock": False,
    "auto_create_purchase_on_shortage": True,
    "require_doc_notes": False,
    "doc_prefix_in": "WH-IN",
    "doc_prefix_out": "WH-OUT",
    "doc_prefix_adj": "WH-ADJ",
    "doc_prefix_aud": "WH-AUD",
    "default_part_approval_chain": [
        {"order": 1, "stage_title": "تایید سرپرست مستقیم", "approver_mode": "direct_supervisor"},
        {"order": 2, "stage_title": "تایید مدیر / مدیران بالادستی", "approver_mode": "upper_manager"},
    ],
    "default_purchase_approval_chain": [
        {"order": 1, "stage_title": "تایید سرپرست اول", "approver_mode": "direct_supervisor"},
        {"order": 2, "stage_title": "تایید سرپرست بالادستی", "approver_mode": "upper_manager"},
    ],
}

DEFAULT_ADMIN_AFFAIRS_SETTINGS: dict[str, Any] = {
    "require_supervisor_before_hr": False,
    "monthly_leave_cap_hours": 24,
    "monthly_overtime_cap_hours": 60,
    "dossier_required_fields": ["national_code", "contract_type"],
    "auto_notify_hr_on_leave": True,
}


def _now_iso() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%d %H:%M:%S")


def _jalali_year_prefix() -> str:
    jy = today_jalali_ymd()[0]
    return str(jy)


def _next_code(conn: Any, prefix: str, table: str, column: str) -> str:
    jy = _jalali_year_prefix()
    row = conn.execute(f"SELECT COALESCE(MAX(id), 0) + 1 AS nxt FROM {table}").fetchone()
    num = int(row["nxt"] or 1)
    for _ in range(200):
        cand = f"{prefix}-{jy}-{num:04d}"
        dup = conn.execute(f"SELECT 1 FROM {table} WHERE {column} = ? LIMIT 1", (cand,)).fetchone()
        if not dup:
            return cand
        num += 1
    return f"{prefix}-{jy}-{num:05d}"


def _parse_json_list(raw: Any) -> list[Any]:
    if isinstance(raw, list):
        return raw
    try:
        val = json.loads(raw or "[]")
        return val if isinstance(val, list) else []
    except (ValueError, TypeError):
        return []


def _parse_json_dict(raw: Any) -> dict[str, Any]:
    if isinstance(raw, dict):
        return raw
    try:
        val = json.loads(raw or "{}")
        return val if isinstance(val, dict) else {}
    except (ValueError, TypeError):
        return {}


def _build_asset_paths(conn: Any) -> dict[int, str]:
    rows = conn.execute("SELECT id, parent_id, name, code FROM assets_tree").fetchall()
    by_id = {int(r["id"]): dict(r) for r in rows}
    paths: dict[int, str] = {}
    for aid in by_id:
        parts: list[str] = []
        curr = by_id.get(aid)
        guard = 0
        while curr is not None and guard < 20:
            parts.append(f"{curr.get('name') or ''} {curr.get('code') or ''}".strip())
            pid = curr.get("parent_id")
            curr = by_id.get(int(pid)) if pid else None
            guard += 1
        paths[aid] = " / ".join(reversed(parts))
    return paths


class WarehouseRepository:
    """Manages Storekeeper settings, numbered stock ledger documents, physical audits, part requisitions, and purchase requests."""

    # ---------------- System Settings (Storekeeper & Admin Affairs) ----------------
    @staticmethod
    def get_settings(setting_key: str = "storekeeper_settings", conn: Any = None) -> dict[str, Any]:
        defaults = (
            DEFAULT_STOREKEEPER_SETTINGS
            if setting_key == "storekeeper_settings"
            else (DEFAULT_ADMIN_AFFAIRS_SETTINGS if setting_key == "admin_affairs_settings" else {})
        )

        def _run(c: Any) -> dict[str, Any]:
            row = c.execute("SELECT setting_json, updated_at FROM system_settings WHERE setting_key = ?", (setting_key,)).fetchone()
            stored = _parse_json_dict(row["setting_json"]) if row else {}
            merged = dict(defaults)
            merged.update(stored)
            if row:
                merged["updated_at"] = row["updated_at"]
            return merged

        if conn is not None:
            return _run(conn)
        with get_connection() as c:
            return _run(c)

    @classmethod
    def save_settings(
        cls,
        setting_key: str | dict[str, Any],
        payload: dict[str, Any] | None = None,
        actor_user: dict[str, Any] | None = None,
        user: dict[str, Any] | None = None,
    ) -> dict[str, Any]:
        if isinstance(setting_key, dict):
            payload = setting_key
            setting_key = "storekeeper_settings"
        payload = payload or {}
        actor_user = actor_user or user
        defaults = (
            DEFAULT_STOREKEEPER_SETTINGS
            if setting_key == "storekeeper_settings"
            else (DEFAULT_ADMIN_AFFAIRS_SETTINGS if setting_key == "admin_affairs_settings" else {})
        )
        cleaned = dict(defaults)
        for k, v in payload.items():
            if k in ("setting_key", "updated_at", "updated_by"):
                continue
            cleaned[k] = v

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
                (setting_key, json.dumps(cleaned, ensure_ascii=False), int(actor_user["id"]) if actor_user else None),
            )
            return cls.get_settings(setting_key, conn=conn)

    # ---------------- Warehouse Numbered Documents ----------------
    @staticmethod
    def list_documents(
        doc_type: str | None = None,
        search: str = "",
        limit: int = 150,
        user: dict[str, Any] | None = None,
        part_code: str = "",
        part_name: str = "",
        org_unit: str = "",
        asset_query: str = "",
    ) -> list[dict[str, Any]]:
        with get_connection() as conn:
            sql = """
                SELECT wd.*, ou.name AS org_unit_name
                FROM warehouse_documents wd
                LEFT JOIN personnel cp ON cp.id = wd.created_by
                LEFT JOIN org_units ou ON ou.id = cp.org_unit_id
            """
            params: list[Any] = []
            clauses: list[str] = []
            if doc_type and doc_type != "all":
                clauses.append("wd.doc_type = ?")
                params.append(doc_type)
            if search.strip():
                q = f"%{search.strip().lower()}%"
                clauses.append("(LOWER(wd.doc_number) LIKE ? OR LOWER(wd.title) LIKE ? OR LOWER(wd.notes) LIKE ? OR LOWER(wd.created_by_name) LIKE ?)")
                params.extend([q, q, q, q])
            if clauses:
                sql += " WHERE " + " AND ".join(clauses)
            sql += " ORDER BY wd.id DESC LIMIT ?"
            params.append(max(1, min(int(limit), 500)))
            docs = [dict(r) for r in conn.execute(sql, params).fetchall()]
            if not docs:
                return []

            asset_paths = _build_asset_paths(conn)
            doc_ids = [int(d["id"]) for d in docs]
            ph = ",".join("?" for _ in doc_ids)
            item_rows = conn.execute(
                f"""
                SELECT wdi.*, sp.part_code, sp.name AS part_name, sp.unit, sp.category, sp.asset_node_id,
                       a.name AS asset_name, a.code AS asset_code
                FROM warehouse_document_items wdi
                JOIN spare_parts sp ON sp.id = wdi.spare_part_id
                LEFT JOIN assets_tree a ON a.id = sp.asset_node_id
                WHERE wdi.document_id IN ({ph})
                ORDER BY wdi.id ASC
                """,
                doc_ids,
            ).fetchall()
            by_doc: dict[int, list[dict[str, Any]]] = {}
            for ir in item_rows:
                it_d = dict(ir)
                it_d["asset_path"] = asset_paths.get(int(it_d["asset_node_id"]), "") if it_d.get("asset_node_id") else ""
                by_doc.setdefault(int(it_d["document_id"]), []).append(it_d)

            f_pcode = part_code.strip().lower()
            f_pname = part_name.strip().lower()
            f_unit = org_unit.strip().lower()
            f_asset = asset_query.strip().lower()

            filtered: list[dict[str, Any]] = []
            for d in docs:
                items = by_doc.get(int(d["id"]), [])
                d["items"] = items
                d["doc_date_jalali"] = iso_to_jalali_str(d.get("doc_date"), with_time=True)

                if f_pcode and not any(f_pcode in str(it.get("part_code") or "").lower() for it in items):
                    continue
                if f_pname and not any(f_pname in str(it.get("part_name") or "").lower() for it in items):
                    continue
                if f_unit:
                    unit_hay = f"{d.get('org_unit_name') or ''} {' '.join(str(it.get('asset_path') or '') for it in items)}".lower()
                    if f_unit not in unit_hay:
                        continue
                if f_asset:
                    asset_hay = " ".join(
                        f"{it.get('asset_name') or ''} {it.get('asset_code') or ''} {it.get('asset_path') or ''}" for it in items
                    ).lower()
                    if f_asset not in asset_hay:
                        continue
                filtered.append(d)
            return filtered

    @classmethod
    def _create_document_in_conn(
        cls,
        conn: Any,
        doc_type: str,
        title: str = "",
        items: list[dict[str, Any]] | None = None,
        actor_user: dict[str, Any] | None = None,
        notes: str = "",
        ref_type: str = "",
        ref_id: int | None = None,
        doc_date: str | None = None,
        explicit_doc_number: str | None = None,
        *,
        apply_stock_update: bool = True,
        reference_type: str = "",
        reference_id: int | None = None,
        reference_code: str = "",
        user: dict[str, Any] | None = None,
        record_to_archive: bool = True,
    ) -> dict[str, Any]:
        items = items or []
        if not items:
            raise ValueError("حداقل یک قلم قطعه برای صدور سند انبار الزامی است.")
        actor_user = actor_user or user
        ref_type = ref_type or reference_type
        ref_id = ref_id if ref_id is not None else reference_id
        doc_type_norm = {
            "IN": "receipt",
            "OUT": "issue",
            "ADJ": "adjust",
            "AUD": "audit_adjust",
        }.get(str(doc_type or "").upper(), str(doc_type or "adjust"))

        settings = cls.get_settings("storekeeper_settings", conn=conn)
        allow_neg = bool(settings.get("allow_negative_stock", False))

        prefix_map = {
            "receipt": str(settings.get("doc_prefix_in") or "WH-IN"),
            "purchase_receipt": str(settings.get("doc_prefix_in") or "WH-IN"),
            "issue": str(settings.get("doc_prefix_out") or "WH-OUT"),
            "requisition_issue": str(settings.get("doc_prefix_out") or "WH-OUT"),
            "adjust": str(settings.get("doc_prefix_adj") or "WH-ADJ"),
            "audit_adjust": str(settings.get("doc_prefix_aud") or "WH-AUD"),
        }
        prefix = prefix_map.get(doc_type_norm, "WH-DOC")
        doc_number = str(explicit_doc_number or "").strip() or _next_code(conn, prefix, "warehouse_documents", "doc_number")
        iso_date = normalize_to_iso_date(str(doc_date or "").strip()) if doc_date else _now_iso()
        actor_id = int(actor_user["id"]) if actor_user and actor_user.get("id") else None
        actor_name = str(actor_user.get("full_name") or actor_user.get("username") or "انباردار") if actor_user else "انباردار"
        eff_title = str(title or "").strip() or (f"سند انبار {doc_number}" + (f" ({reference_code})" if reference_code else ""))

        cur = conn.execute(
            """
            INSERT INTO warehouse_documents
            (doc_number, doc_type, ref_type, ref_id, title, notes, created_by, created_by_name, doc_date, created_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'))
            """,
            (doc_number, doc_type_norm, ref_type, ref_id, eff_title, notes, actor_id, actor_name, iso_date),
        )
        doc_id = int(cur.lastrowid)

        saved_items: list[dict[str, Any]] = []
        for it in items:
            pid = int(it["spare_part_id"])
            part_row = conn.execute("SELECT * FROM spare_parts WHERE id = ?", (pid,)).fetchone()
            if not part_row:
                raise ValueError(f"قطعه با شناسه {pid} در انبار یافت نشد.")
            delta = float(it.get("qty_delta") or 0)
            if apply_stock_update:
                qty_before = float(part_row["quantity"] or 0)
                qty_after = qty_before + delta
                if qty_after < 0:
                    if allow_neg:
                        pass
                    elif doc_type_norm in ("issue", "requisition_issue"):
                        raise ValueError(f"موجودی قطعه «{part_row['name']}» کافی نیست (موجود: {qty_before}، درخواستی: {abs(delta)}).")
                    else:
                        qty_after = 0.0
                        delta = -qty_before
            else:
                qty_before = float(it["qty_before"]) if it.get("qty_before") is not None else (float(part_row["quantity"] or 0) - delta)
                qty_after = float(it["qty_after"]) if it.get("qty_after") is not None else float(part_row["quantity"] or 0)

            unit_cost = float(it.get("unit_cost") if it.get("unit_cost") not in (None, "") else (part_row["unit_cost"] or 0))
            if apply_stock_update:
                conn.execute(
                    "UPDATE spare_parts SET quantity = ?, unit_cost = ?, updated_at = datetime('now') WHERE id = ?",
                    (qty_after, unit_cost, pid),
                )
            conn.execute(
                """
                INSERT INTO warehouse_document_items
                (document_id, spare_part_id, qty_before, qty_delta, qty_after, unit_cost, notes)
                VALUES (?, ?, ?, ?, ?, ?, ?)
                """,
                (doc_id, pid, qty_before, delta, qty_after, unit_cost, str(it.get("notes") or "").strip()),
            )
            saved_items.append({
                "spare_part_id": pid,
                "part_code": part_row["part_code"],
                "part_name": part_row["name"],
                "unit": part_row["unit"],
                "qty_before": qty_before,
                "qty_delta": delta,
                "qty_after": qty_after,
                "unit_cost": unit_cost,
                "notes": str(it.get("notes") or "").strip(),
            })

        row = conn.execute("SELECT * FROM warehouse_documents WHERE id = ?", (doc_id,)).fetchone()
        out = dict(row)
        out["doc_date_jalali"] = iso_to_jalali_str(out.get("doc_date"), with_time=True)
        out["items"] = saved_items
        if record_to_archive:
            first_item = saved_items[0] if saved_items else {}
            ArchiveRepository.record_archive(
                conn,
                category="warehouse_parts",
                action_type="stock_doc",
                entity_type="warehouse_document",
                entity_id=doc_id,
                doc_number=doc_number,
                title=eff_title,
                summary=f"سند انبار {doc_number} شامل {len(saved_items)} قلم کالا ({first_item.get('part_name') or ''})",
                actor_user=actor_user,
                channel="storekeeper_doc",
                details={
                    "doc_type": doc_type_norm,
                    "items_count": len(saved_items),
                    "part_code": first_item.get("part_code", ""),
                    "part_name": first_item.get("part_name", ""),
                    "items": saved_items[:10],
                    "notes": notes,
                },
                event_date=iso_date,
            )
        return out

    @classmethod
    def create_stock_document(
        cls,
        payload: dict[str, Any],
        actor_user: dict[str, Any] | None = None,
        user: dict[str, Any] | None = None,
    ) -> dict[str, Any]:
        actor_user = actor_user or user
        doc_type = str(payload.get("doc_type") or "adjust").strip()
        if doc_type not in ("receipt", "issue", "adjust", "requisition_issue", "purchase_receipt", "audit_adjust"):
            doc_type = "adjust"
        title = str(payload.get("title") or "").strip()
        notes = str(payload.get("notes") or "").strip()
        doc_date = payload.get("doc_date")
        explicit_num = payload.get("doc_number")
        raw_items = payload.get("items") or []
        if not raw_items and payload.get("spare_part_id"):
            raw_items = [
                {
                    "spare_part_id": payload["spare_part_id"],
                    "qty_delta": payload.get("qty_delta") if "qty_delta" in payload else payload.get("delta", 0),
                    "unit_cost": payload.get("unit_cost"),
                    "notes": notes,
                }
            ]
        normalized_items: list[dict[str, Any]] = []
        for it in raw_items:
            qty_val = float(it.get("qty_delta") if it.get("qty_delta") is not None else it.get("quantity") or 0)
            if doc_type in ("receipt", "purchase_receipt") and qty_val < 0:
                qty_val = abs(qty_val)
            elif doc_type in ("issue", "requisition_issue") and qty_val > 0:
                qty_val = -qty_val
            if qty_val == 0 and it.get("target_qty") is None:
                continue
            normalized_items.append({**it, "qty_delta": qty_val})

        if not title:
            lbl = {
                "receipt": "رسید ورود کالا به انبار",
                "issue": "حواله خروج کالا از انبار",
                "adjust": "سند تعدیل موجودی انبار",
            }.get(doc_type, "سند انبار")
            title = lbl

        with get_connection() as conn:
            doc = cls._create_document_in_conn(
                conn,
                doc_type=doc_type,
                title=title,
                items=normalized_items,
                actor_user=actor_user,
                notes=notes,
                ref_type=str(payload.get("ref_type") or ""),
                ref_id=int(payload["ref_id"]) if payload.get("ref_id") else None,
                doc_date=doc_date,
                explicit_doc_number=explicit_num,
            )
        log_event(
            "INFO",
            "warehouse",
            f"Created warehouse doc {doc['doc_number']} ({doc_type}) items={len(doc['items'])}",
            user_id=actor_user.get("id") if actor_user else None,
            action_name="create_warehouse_doc",
        )
        return doc

    @classmethod
    def create_manual_document(
        cls,
        payload: dict[str, Any],
        actor_user: dict[str, Any] | None = None,
        user: dict[str, Any] | None = None,
    ) -> dict[str, Any]:
        return cls.create_stock_document(payload, actor_user=actor_user or user)

    # ---------------- Physical Stock Re-Check / Audits (انبارگردانی) ----------------
    @staticmethod
    def list_audits(limit: int = 80, user: dict[str, Any] | None = None) -> list[dict[str, Any]]:
        with get_connection() as conn:
            audits = [
                dict(r)
                for r in conn.execute("SELECT * FROM warehouse_audits ORDER BY id DESC LIMIT ?", (max(1, min(limit, 300)),)).fetchall()
            ]
            if not audits:
                return []
            a_ids = [int(a["id"]) for a in audits]
            ph = ",".join("?" for _ in a_ids)
            item_rows = conn.execute(
                f"""
                SELECT wai.*, sp.part_code, sp.name AS part_name, sp.unit, sp.location
                FROM warehouse_audit_items wai
                JOIN spare_parts sp ON sp.id = wai.spare_part_id
                WHERE wai.audit_id IN ({ph})
                ORDER BY wai.id ASC
                """,
                a_ids,
            ).fetchall()
            by_audit: dict[int, list[dict[str, Any]]] = {}
            for ir in item_rows:
                by_audit.setdefault(int(ir["audit_id"]), []).append(dict(ir))
            for a in audits:
                a["items"] = by_audit.get(int(a["id"]), [])
                a["audited_at_jalali"] = iso_to_jalali_str(a.get("audited_at"), with_time=True)
                a["variance_count"] = sum(1 for x in a["items"] if abs(float(x.get("variance_qty") or 0)) > 1e-6)
            return audits

    @classmethod
    def create_audit(
        cls,
        payload: dict[str, Any],
        actor_user: dict[str, Any] | None = None,
        user: dict[str, Any] | None = None,
    ) -> dict[str, Any]:
        actor_user = actor_user or user
        title = str(payload.get("title") or "انبارگردانی و بررسی مجدد موجودی").strip()
        notes = str(payload.get("notes") or "").strip()
        apply_adj = bool(payload.get("apply_adjustments", True))
        audited_at = normalize_to_iso_date(str(payload.get("audited_at") or "").strip()) if payload.get("audited_at") else _now_iso()
        raw_items = payload.get("items") or []
        if not raw_items:
            raise ValueError("حداقل یک قطعه برای ثبت انبارگردانی لازم است.")

        with get_connection() as conn:
            audit_number = _next_code(conn, "AUD", "warehouse_audits", "audit_number")
            actor_id = int(actor_user["id"]) if actor_user and actor_user.get("id") else None
            actor_name = str(actor_user.get("full_name") or actor_user.get("username") or "انباردار") if actor_user else "انباردار"

            cur = conn.execute(
                """
                INSERT INTO warehouse_audits
                (audit_number, title, status, doc_number, notes, conducted_by, conducted_by_name, audited_at, created_at)
                VALUES (?, ?, ?, '', ?, ?, ?, ?, datetime('now'))
                """,
                (audit_number, title, "applied" if apply_adj else "submitted", notes, actor_id, actor_name, audited_at),
            )
            audit_id = int(cur.lastrowid)

            adj_doc_items: list[dict[str, Any]] = []
            saved_items: list[dict[str, Any]] = []
            for it in raw_items:
                pid = int(it["spare_part_id"])
                prow = conn.execute("SELECT id, part_code, name, unit, quantity FROM spare_parts WHERE id = ?", (pid,)).fetchone()
                if not prow:
                    continue
                sys_qty = float(prow["quantity"] or 0)
                counted = max(0.0, float(it.get("counted_qty") if it.get("counted_qty") is not None else sys_qty))
                variance = round(counted - sys_qty, 4)
                reason = str(it.get("reason") or "").strip()
                conn.execute(
                    """
                    INSERT INTO warehouse_audit_items (audit_id, spare_part_id, system_qty, counted_qty, variance_qty, reason)
                    VALUES (?, ?, ?, ?, ?, ?)
                    """,
                    (audit_id, pid, sys_qty, counted, variance, reason),
                )
                saved_items.append({
                    "spare_part_id": pid,
                    "part_code": prow["part_code"],
                    "part_name": prow["name"],
                    "unit": prow["unit"],
                    "system_qty": sys_qty,
                    "counted_qty": counted,
                    "variance_qty": variance,
                    "reason": reason,
                })
                if apply_adj and abs(variance) > 1e-6:
                    adj_doc_items.append({
                        "spare_part_id": pid,
                        "qty_delta": variance,
                        "notes": f"مغایرت انبارگردانی {audit_number}: {reason or 'تطبیق شمارش فیزیکی'}",
                    })

            doc_number = ""
            if apply_adj and adj_doc_items:
                doc = cls._create_document_in_conn(
                    conn,
                    doc_type="audit_adjust",
                    title=f"سند تعدیل انبارگردانی ({audit_number})",
                    items=adj_doc_items,
                    actor_user=actor_user,
                    notes=notes,
                    ref_type="warehouse_audit",
                    ref_id=audit_id,
                    doc_date=audited_at,
                    record_to_archive=False,
                )
                doc_number = str(doc["doc_number"])
                conn.execute("UPDATE warehouse_audits SET doc_number = ? WHERE id = ?", (doc_number, audit_id))

            row = conn.execute("SELECT * FROM warehouse_audits WHERE id = ?", (audit_id,)).fetchone()
            out = dict(row)
            out["audited_at_jalali"] = iso_to_jalali_str(out.get("audited_at"), with_time=True)
            out["items"] = saved_items
            out["variance_count"] = sum(1 for x in saved_items if abs(float(x["variance_qty"])) > 1e-6)
            ArchiveRepository.record_archive(
                conn,
                category="warehouse_parts",
                action_type="audit",
                entity_type="warehouse_audit",
                entity_id=audit_id,
                doc_number=audit_number,
                title=title,
                summary=f"انبارگردانی {audit_number} ({len(saved_items)} قلم، {out['variance_count']} مغایرت)" + (f" - سند تعدیل: {doc_number}" if doc_number else ""),
                actor_user=actor_user,
                channel="warehouse_audit",
                details={
                    "audit_number": audit_number,
                    "doc_number": doc_number,
                    "items_count": len(saved_items),
                    "variance_count": out["variance_count"],
                    "notes": notes,
                },
                event_date=audited_at,
            )
        log_event("INFO", "warehouse", f"Created audit {audit_number} doc={doc_number or '-'}", user_id=actor_user.get("id") if actor_user else None)
        return out

    # ---------------- Configurable Approval Chain Resolver ----------------
    @classmethod
    def _resolve_approval_steps(
        cls,
        conn: Any,
        requester_id: int,
        flow_type: str,
        override_chain: list[dict[str, Any]] | None = None,
    ) -> list[dict[str, Any]]:
        req_row = conn.execute(
            """
            SELECT p.id, p.supervisor_id, p.org_unit_id, p.permission_group_id, p.approval_chain_json,
                   COALESCE(r.hierarchy_rank, 6) AS role_rank,
                   pg.approval_chain_json AS group_chain_json
            FROM personnel p
            LEFT JOIN org_roles r ON r.id = p.role_id
            LEFT JOIN permission_groups pg ON pg.id = p.permission_group_id
            WHERE p.id = ?
            """,
            (int(requester_id),),
        ).fetchone()

        chain_cfg: list[dict[str, Any]] = []
        if isinstance(override_chain, list) and len(override_chain) > 0:
            chain_cfg = override_chain
        elif req_row:
            chain_cfg = _parse_json_list(req_row["approval_chain_json"])
            if not chain_cfg and req_row["group_chain_json"]:
                chain_cfg = _parse_json_list(req_row["group_chain_json"])

        if not chain_cfg:
            settings = cls.get_settings("storekeeper_settings", conn=conn)
            key = "default_part_approval_chain" if flow_type == "part" else "default_purchase_approval_chain"
            chain_cfg = list(settings.get(key) or [])

        if not chain_cfg:
            return []

        all_staff = [
            dict(r)
            for r in conn.execute(
                """
                SELECT p.id, p.first_name, p.last_name, p.role_id, p.org_unit_id, p.supervisor_id,
                       COALESCE(r.hierarchy_rank, 99) AS role_rank, r.title AS role_title
                FROM personnel p
                LEFT JOIN org_roles r ON r.id = p.role_id
                WHERE p.is_active = 1 AND COALESCE(p.approval_status, 'approved') = 'approved' AND COALESCE(p.is_developer, 0) = 0
                ORDER BY COALESCE(r.hierarchy_rank, 99) ASC, p.id ASC
                """
            ).fetchall()
        ]
        staff_by_id = {int(p["id"]): p for p in all_staff}
        req_rank = int(req_row["role_rank"] or 6) if req_row else 6
        req_unit = req_row["org_unit_id"] if req_row else None
        sup_id = req_row["supervisor_id"] if req_row else None

        upper_ids = get_upper_manager_ids([int(requester_id)], conn)
        steps: list[dict[str, Any]] = []
        already_used_ids: set[int] = set()

        for idx, st in enumerate(chain_cfg):
            if not isinstance(st, dict):
                continue
            mode = str(st.get("approver_mode") or "direct_supervisor").strip()
            stage_title = str(st.get("stage_title") or f"مرحله {idx + 1}").strip()
            cand_ids: list[int] = []

            if mode == "person" and st.get("approver_id"):
                aid = int(st["approver_id"])
                if aid in staff_by_id and aid != int(requester_id):
                    cand_ids = [aid]
            elif mode == "role" and st.get("role_id"):
                rid = int(st["role_id"])
                cand_ids = [int(p["id"]) for p in all_staff if p.get("role_id") == rid and int(p["id"]) != int(requester_id)]
            elif mode == "direct_supervisor":
                if sup_id and int(sup_id) in staff_by_id and int(sup_id) != int(requester_id):
                    cand_ids = [int(sup_id)]
                elif upper_ids:
                    cand_ids = [upper_ids[0]]
            elif mode == "unit_manager":
                if req_unit:
                    cand_ids = [
                        int(p["id"])
                        for p in all_staff
                        if p.get("org_unit_id") == req_unit and int(p["role_rank"]) < req_rank and int(p["id"]) != int(requester_id)
                    ]
                if not cand_ids and upper_ids:
                    cand_ids = [upper_ids[0]]
            elif mode == "upper_manager":
                remaining = [uid for uid in upper_ids if uid not in already_used_ids]
                cand_ids = remaining if remaining else list(upper_ids)

            if not cand_ids:
                # Fallback to senior admins/managers so requests never stall when org hierarchy is incomplete
                cand_ids = [int(p["id"]) for p in all_staff if int(p["role_rank"]) <= 2 and int(p["id"]) != int(requester_id)]

            if not cand_ids:
                continue

            if len(cand_ids) == 1:
                already_used_ids.add(cand_ids[0])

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
    def _storekeeper_recipient_ids(conn: Any) -> list[int]:
        rows = conn.execute(
            """
            SELECT p.id, p.is_developer, p.permissions_json, p.role_id,
                   r.hierarchy_rank AS role_rank, r.default_permissions_json AS role_default_permissions_json
            FROM personnel p
            LEFT JOIN org_roles r ON r.id = p.role_id
            WHERE p.is_active = 1 AND COALESCE(p.approval_status, 'approved') = 'approved' AND COALESCE(p.is_developer, 0) = 0
            """
        ).fetchall()
        ov_rows = conn.execute(
            "SELECT personnel_id, can_view, can_approve FROM user_permission_overrides WHERE module_key = 'storekeeper' AND session_token_hash = ''"
        ).fetchall()
        ov_map = {int(r["personnel_id"]): r for r in ov_rows}
        out: list[int] = []
        for r in rows:
            pid = int(r["id"])
            if pid in ov_map:
                if ov_map[pid]["can_view"] or ov_map[pid]["can_approve"]:
                    out.append(pid)
                continue
            p_json = _parse_json_dict(r["permissions_json"])
            mods = p_json.get("modules") or []
            if p_json.get("is_admin") or "storekeeper" in mods:
                out.append(pid)
        return out

    @staticmethod
    def _send_workflow_notifications(
        conn: Any,
        recipient_ids: list[int],
        title: str,
        message: str,
        link_form: str,
        part_requisition_id: int | None = None,
        purchase_request_id: int | None = None,
        work_order_id: int | None = None,
        asset_node_id: int | None = None,
        role_tag: str = "approver",
    ) -> None:
        seen: set[int] = set()
        for rid in recipient_ids:
            if not rid or rid in seen:
                continue
            seen.add(rid)
            conn.execute(
                """
                INSERT INTO notifications
                (recipient_personnel_id, work_order_id, asset_node_id, part_requisition_id, purchase_request_id, link_form,
                 title, message, disciplines_json, notification_role, is_read)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, '[]', ?, 0)
                """,
                (
                    int(rid),
                    work_order_id,
                    asset_node_id,
                    part_requisition_id,
                    purchase_request_id,
                    link_form,
                    title,
                    message,
                    role_tag,
                ),
            )

    # ---------------- Part Requisitions (Work Order / EM -> Hierarchy Approval -> Storekeeper Delivery) ----------------
    @classmethod
    def list_part_requisitions(
        cls,
        user: dict[str, Any] | None = None,
        status_filter: str = "all",
        work_order_id: int | None = None,
        status: str = "",
        for_storekeeper: bool = False,
        part_code: str = "",
        part_name: str = "",
        org_unit: str = "",
        asset_query: str = "",
    ) -> list[dict[str, Any]]:
        eff_status = (status or status_filter or "all").strip()
        with get_connection() as conn:
            sql = """
                SELECT pr.*,
                       sp.part_code, sp.name AS part_name, sp.unit AS part_unit, sp.quantity AS current_stock, sp.location AS part_location,
                       a.name AS asset_name, a.code AS asset_code,
                       wo.wo_number, wo.title AS wo_title,
                       wd.doc_number AS warehouse_doc_number,
                       req_p.org_unit_id AS org_unit_id,
                       ou.name AS org_unit_name,
                       (deliv.first_name || ' ' || deliv.last_name) AS delivered_by_name
                FROM part_requisitions pr
                JOIN spare_parts sp ON sp.id = pr.spare_part_id
                JOIN assets_tree a ON a.id = pr.asset_node_id
                LEFT JOIN work_orders wo ON wo.id = pr.work_order_id
                LEFT JOIN warehouse_documents wd ON wd.id = pr.warehouse_doc_id
                LEFT JOIN personnel req_p ON req_p.id = pr.requester_id
                LEFT JOIN org_units ou ON ou.id = req_p.org_unit_id
                LEFT JOIN personnel deliv ON deliv.id = pr.delivered_by
            """
            clauses: list[str] = []
            params: list[Any] = []
            if eff_status and eff_status != "all":
                clauses.append("pr.status = ?")
                params.append(eff_status)
            if work_order_id is not None:
                clauses.append("pr.work_order_id = ?")
                params.append(int(work_order_id))
            if clauses:
                sql += " WHERE " + " AND ".join(clauses)
            sql += " ORDER BY CASE pr.status WHEN 'ready_for_store' THEN 0 WHEN 'pending' THEN 1 WHEN 'in_approval' THEN 2 ELSE 3 END, pr.id DESC"
            rows = conn.execute(sql, params).fetchall()

            asset_paths = _build_asset_paths(conn)
            uid = int(user["id"]) if user and user.get("id") else None
            unrestricted = is_unrestricted_user(user)
            is_store = bool(user and (user_can(user, "storekeeper", "view") or user_can(user, "storekeeper", "approve")))
            can_deliver = bool(user and (unrestricted or user_can(user, "storekeeper", "approve") or user_can(user, "storekeeper", "edit")))
            allowed_assets = get_allowed_asset_subtree_ids(user, conn) if (user and not unrestricted and not is_store) else None

            f_pcode = part_code.strip().lower()
            f_pname = part_name.strip().lower()
            f_unit = org_unit.strip().lower()
            f_asset = asset_query.strip().lower()

            out: list[dict[str, Any]] = []
            for r in rows:
                d = dict(r)
                steps = _parse_json_list(d.pop("approval_steps_json", "[]"))
                d["approval_steps"] = steps
                idx = int(d.get("current_stage_index") or 0)
                active_step = steps[idx] if (0 <= idx < len(steps)) else None
                cand_ids = [int(x) for x in (active_step or {}).get("candidate_approver_ids", [])]
                all_stage_ids = {int(x) for st in steps for x in (st.get("candidate_approver_ids") or [])}

                is_requester = uid is not None and int(d["requester_id"]) == uid
                is_stage_approver = uid is not None and uid in cand_ids
                is_any_approver = uid is not None and uid in all_stage_ids

                if user and not unrestricted and not is_store and not is_requester and not is_any_approver:
                    if allowed_assets is not None and int(d["asset_node_id"]) not in allowed_assets:
                        continue

                apath = asset_paths.get(int(d["asset_node_id"]), "")
                d["asset_path"] = apath
                if f_pcode and f_pcode not in str(d.get("part_code") or "").lower():
                    continue
                if f_pname and f_pname not in str(d.get("part_name") or "").lower():
                    continue
                if f_unit and f_unit not in f"{d.get('org_unit_name') or ''} {apath}".lower():
                    continue
                if f_asset and f_asset not in f"{d.get('asset_name') or ''} {d.get('asset_code') or ''} {apath} {d.get('wo_number') or ''} {d.get('wo_title') or ''}".lower():
                    continue

                d["can_approve_current_stage"] = bool(
                    d["status"] in ("pending", "in_approval") and active_step and (unrestricted or is_stage_approver)
                )
                d["can_deliver_storekeeper"] = bool(d["status"] == "ready_for_store" and can_deliver)
                d["created_at_jalali"] = iso_to_jalali_str(d.get("created_at"), with_time=True)
                d["delivered_at_jalali"] = iso_to_jalali_str(d.get("delivered_at"), with_time=True)
                out.append(d)
            return out

    @classmethod
    def create_part_requisition(
        cls,
        payload: dict[str, Any],
        actor_user: dict[str, Any] | None = None,
        user: dict[str, Any] | None = None,
    ) -> dict[str, Any]:
        actor_user = actor_user or user
        if not actor_user:
            raise PermissionError("احراز هویت برای ثبت درخواست قطعه الزامی است.")
        asset_node_id = int(payload["asset_node_id"])
        spare_part_id = int(payload["spare_part_id"])
        qty = float(payload.get("requested_qty") or 1)
        if qty <= 0:
            raise ValueError("تعداد قطعه درخواستی باید بزرگ‌تر از صفر باشد.")
        work_order_id = int(payload["work_order_id"]) if payload.get("work_order_id") else None
        em_log_id = int(payload["em_log_id"]) if payload.get("em_log_id") else None
        priority = str(payload.get("priority") or "normal").strip()
        notes = str(payload.get("notes") or "").strip()
        requester_id = int(actor_user["id"])
        requester_name = str(actor_user.get("full_name") or actor_user.get("username") or "").strip()

        with get_connection() as conn:
            prow = conn.execute("SELECT id, part_code, name FROM spare_parts WHERE id = ?", (spare_part_id,)).fetchone()
            arow = conn.execute("SELECT id, code, name FROM assets_tree WHERE id = ?", (asset_node_id,)).fetchone()
            if not prow or not arow:
                raise ValueError("قطعه یا تجهیز انتخاب‌شده معتبر نیست.")

            steps = cls._resolve_approval_steps(conn, requester_id, "part", payload.get("approval_chain"))
            status = "pending" if steps else "ready_for_store"
            req_number = _next_code(conn, "PRQ", "part_requisitions", "req_number")

            cur = conn.execute(
                """
                INSERT INTO part_requisitions
                (req_number, work_order_id, em_log_id, asset_node_id, spare_part_id, requested_qty, delivered_qty,
                 requester_id, requester_name, priority, notes, status, current_stage_index, approval_steps_json,
                 created_at, updated_at)
                VALUES (?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?, 0, ?, datetime('now'), datetime('now'))
                """,
                (
                    req_number,
                    work_order_id,
                    em_log_id,
                    asset_node_id,
                    spare_part_id,
                    qty,
                    requester_id,
                    requester_name,
                    priority,
                    notes,
                    status,
                    json.dumps(steps, ensure_ascii=False),
                ),
            )
            req_id = int(cur.lastrowid)

            if steps:
                cls._send_workflow_notifications(
                    conn,
                    steps[0]["candidate_approver_ids"],
                    f"درخواست قطعه {req_number} در انتظار تایید",
                    f"{requester_name} برای تجهیز «{arow['name']}» قطعه «{prow['name']} ({qty})» درخواست کرده است ({steps[0]['stage_title']}).",
                    link_form="storekeeper",
                    part_requisition_id=req_id,
                    work_order_id=work_order_id,
                    asset_node_id=asset_node_id,
                    role_tag="approver",
                )
            else:
                cls._send_workflow_notifications(
                    conn,
                    cls._storekeeper_recipient_ids(conn),
                    f"حواله آماده تحویل انبار: {req_number}",
                    f"درخواست قطعه «{prow['name']} ({qty})» برای تجهیز «{arow['name']}» آماده تحویل توسط انباردار است.",
                    link_form="storekeeper",
                    part_requisition_id=req_id,
                    work_order_id=work_order_id,
                    asset_node_id=asset_node_id,
                    role_tag="storekeeper",
                )

            ArchiveRepository.record_archive(
                conn,
                category="warehouse_parts",
                action_type="created",
                entity_type="part_requisition",
                entity_id=req_id,
                doc_number=req_number,
                title=f"درخواست قطعه {prow['name']} ({qty})",
                summary=f"{requester_name} درخواست قطعه «{prow['name']}» به تعداد {qty} برای تجهیز «{arow['name']}» ثبت کرد.",
                actor_user=actor_user,
                channel="form_create",
                asset_node_id=asset_node_id,
                details={
                    "part_code": prow["part_code"],
                    "part_name": prow["name"],
                    "requested_qty": qty,
                    "requester_id": requester_id,
                    "work_order_id": work_order_id,
                },
            )

        log_event("INFO", "warehouse", f"Created part requisition {req_number} part={spare_part_id} qty={qty}", user_id=requester_id)
        for item in cls.list_part_requisitions(actor_user):
            if int(item["id"]) == req_id:
                return item
        return {"id": req_id, "req_number": req_number, "status": status}

    @classmethod
    def review_part_requisition(
        cls,
        req_id: int,
        decision: str,
        notes: str = "",
        actor_user: dict[str, Any] | None = None,
        user: dict[str, Any] | None = None,
    ) -> dict[str, Any]:
        actor_user = actor_user or user
        if not actor_user:
            raise PermissionError("احراز هویت الزامی است.")
        dec = str(decision or "approve").strip().lower()
        if dec in ("approved", "approve"):
            dec = "approve"
        elif dec in ("rejected", "reject"):
            dec = "reject"
        if dec not in ("approve", "reject"):
            raise ValueError("تصمیم معتبر نیست (approve/reject).")
        actor_id = int(actor_user["id"])
        actor_name = str(actor_user.get("full_name") or actor_user.get("username") or "").strip()

        with get_connection() as conn:
            row = conn.execute("SELECT * FROM part_requisitions WHERE id = ?", (int(req_id),)).fetchone()
            if not row:
                raise ValueError("درخواست قطعه یافت نشد.")
            if row["status"] not in ("pending", "in_approval"):
                raise ValueError("این درخواست در مرحله تایید سلسله‌مراتبی قرار ندارد.")

            steps = _parse_json_list(row["approval_steps_json"])
            idx = int(row["current_stage_index"] or 0)
            if idx < 0 or idx >= len(steps):
                raise ValueError("مرحله تایید فعلی یافت نشد.")

            step = steps[idx]
            cand_ids = [int(x) for x in step.get("candidate_approver_ids", [])]
            if not is_unrestricted_user(actor_user) and actor_id not in cand_ids:
                raise PermissionError("شما مجاز به تایید این مرحله از درخواست نیستید.")

            step["status"] = "approved" if dec == "approve" else "rejected"
            step["actor_id"] = actor_id
            step["actor_name"] = actor_name
            step["acted_at"] = _now_iso()
            step["notes"] = str(notes or "").strip()
            steps[idx] = step

            prow = conn.execute("SELECT name, part_code FROM spare_parts WHERE id = ?", (int(row["spare_part_id"]),)).fetchone()
            pname = prow["name"] if prow else ""

            if dec == "reject":
                new_status = "rejected"
                next_idx = idx
                cls._send_workflow_notifications(
                    conn,
                    [int(row["requester_id"])],
                    f"رد درخواست قطعه {row['req_number']}",
                    f"درخواست قطعه «{pname}» در مرحله «{step['stage_title']}» توسط {actor_name} رد شد.",
                    link_form="work_orders",
                    part_requisition_id=int(req_id),
                    work_order_id=row["work_order_id"],
                    asset_node_id=row["asset_node_id"],
                    role_tag="requester",
                )
            elif idx + 1 < len(steps):
                new_status = "in_approval"
                next_idx = idx + 1
                cls._send_workflow_notifications(
                    conn,
                    steps[next_idx]["candidate_approver_ids"],
                    f"ارجاع مرحله بعد درخواست قطعه {row['req_number']}",
                    f"درخواست قطعه «{pname} ({row['requested_qty']})» به مرحله «{steps[next_idx]['stage_title']}» رسید.",
                    link_form="storekeeper",
                    part_requisition_id=int(req_id),
                    work_order_id=row["work_order_id"],
                    asset_node_id=row["asset_node_id"],
                    role_tag="approver",
                )
            else:
                new_status = "ready_for_store"
                next_idx = idx
                cls._send_workflow_notifications(
                    conn,
                    cls._storekeeper_recipient_ids(conn),
                    f"تایید نهایی و آماده تحویل انبار: {row['req_number']}",
                    f"درخواست قطعه «{pname} ({row['requested_qty']})» تایید کامل شد و در صف تحویل انباردار قرار گرفت.",
                    link_form="storekeeper",
                    part_requisition_id=int(req_id),
                    work_order_id=row["work_order_id"],
                    asset_node_id=row["asset_node_id"],
                    role_tag="storekeeper",
                )

            conn.execute(
                """
                UPDATE part_requisitions
                SET status = ?, current_stage_index = ?, approval_steps_json = ?, updated_at = datetime('now')
                WHERE id = ?
                """,
                (new_status, next_idx, json.dumps(steps, ensure_ascii=False), int(req_id)),
            )
            ArchiveRepository.record_archive(
                conn,
                category="warehouse_parts",
                action_type="reviewed",
                entity_type="part_requisition",
                entity_id=int(req_id),
                doc_number=str(row["req_number"]),
                title=f"بررسی درخواست قطعه {row['req_number']} ({step['stage_title']})",
                summary=f"{'تایید' if dec == 'approve' else 'رد'} درخواست قطعه «{pname}» توسط {actor_name}",
                actor_user=actor_user,
                channel="admin_review",
                asset_node_id=row["asset_node_id"],
                details={
                    "part_code": prow["part_code"] if prow else "",
                    "part_name": pname,
                    "decision": dec,
                    "stage_title": step["stage_title"],
                    "new_status": new_status,
                    "requester_id": row["requester_id"],
                    "notes": notes,
                },
            )

        for item in cls.list_part_requisitions(actor_user):
            if int(item["id"]) == int(req_id):
                return item
        return {"id": int(req_id), "status": new_status}

    @classmethod
    def deliver_part_requisition(
        cls,
        req_id: int,
        payload: dict[str, Any] | None = None,
        actor_user: dict[str, Any] | None = None,
        delivered_qty: float | None = None,
        notes: str = "",
        user: dict[str, Any] | None = None,
    ) -> dict[str, Any]:
        actor_user = actor_user or user
        if not actor_user:
            raise PermissionError("احراز هویت الزامی است.")
        payload = dict(payload or {})
        if delivered_qty is not None and "delivered_qty" not in payload:
            payload["delivered_qty"] = delivered_qty
        if notes and not payload.get("notes"):
            payload["notes"] = notes
        if not is_unrestricted_user(actor_user) and not (user_can(actor_user, "storekeeper", "approve") or user_can(actor_user, "storekeeper", "edit")):
            raise PermissionError("تحویل کالا فقط توسط انباردار مجاز یا مدیر امکان‌پذیر است.")

        with get_connection() as conn:
            row = conn.execute("SELECT * FROM part_requisitions WHERE id = ?", (int(req_id),)).fetchone()
            if not row:
                raise ValueError("درخواست قطعه یافت نشد.")
            if row["status"] != "ready_for_store":
                raise ValueError("این درخواست هنوز به تایید کامل سلسله‌مراتب نرسیده یا قبلاً تحویل شده است.")

            qty_to_deliver = float(payload.get("delivered_qty") or row["requested_qty"])
            if qty_to_deliver <= 0:
                raise ValueError("تعداد تحویلی باید بزرگ‌تر از صفر باشد.")

            part_row = conn.execute("SELECT * FROM spare_parts WHERE id = ?", (int(row["spare_part_id"]),)).fetchone()
            if not part_row:
                raise ValueError("قطعه در انبار یافت نشد.")

            settings = cls.get_settings("storekeeper_settings", conn=conn)
            avail = float(part_row["quantity"] or 0)
            if avail < qty_to_deliver and not bool(settings.get("allow_negative_stock", False)):
                raise ValueError(
                    f"موجودی قطعه «{part_row['name']}» ({avail} {part_row['unit']}) برای تحویل {qty_to_deliver} کافی نیست. می‌توانید درخواست خرید به انبار ثبت کنید."
                )

            doc = cls._create_document_in_conn(
                conn,
                doc_type="requisition_issue",
                title=f"حواله تحویل قطعه بابت درخواست {row['req_number']}",
                items=[{
                    "spare_part_id": int(row["spare_part_id"]),
                    "qty_delta": -qty_to_deliver,
                    "notes": str(payload.get("notes") or row["notes"] or f"تحویل برای درخواست {row['req_number']}"),
                }],
                actor_user=actor_user,
                notes=str(payload.get("notes") or ""),
                ref_type="part_requisition",
                ref_id=int(req_id),
                record_to_archive=False,
            )

            now_str = _now_iso()
            conn.execute(
                """
                UPDATE part_requisitions
                SET status = 'delivered',
                    delivered_qty = ?,
                    warehouse_doc_id = ?,
                    delivered_by = ?,
                    delivered_at = ?,
                    updated_at = datetime('now')
                WHERE id = ?
                """,
                (qty_to_deliver, int(doc["id"]), int(actor_user["id"]), now_str, int(req_id)),
            )

            # Append or mark delivered part in linked Work Order consumed_parts so WO close won't double-deduct
            if row["work_order_id"]:
                wo_row = conn.execute("SELECT id, consumed_parts FROM work_orders WHERE id = ?", (int(row["work_order_id"]),)).fetchone()
                if wo_row:
                    consumed = _parse_json_list(wo_row["consumed_parts"])
                    matched_existing = False
                    for entry in consumed:
                        if (
                            isinstance(entry, dict)
                            and int(entry.get("part_id") or 0) == int(part_row["id"])
                            and not entry.get("delivered_via_requisition")
                            and not entry.get("already_deducted")
                        ):
                            entry["delivered_via_requisition"] = True
                            entry["already_deducted"] = True
                            entry["req_number"] = row["req_number"]
                            entry["doc_number"] = doc["doc_number"]
                            entry["qty"] = qty_to_deliver
                            matched_existing = True
                            break
                    if not matched_existing:
                        consumed.append({
                            "part_id": int(part_row["id"]),
                            "part_code": part_row["part_code"],
                            "part_name": part_row["name"],
                            "qty": qty_to_deliver,
                            "req_number": row["req_number"],
                            "doc_number": doc["doc_number"],
                            "delivered_via_requisition": True,
                            "already_deducted": True,
                        })
                    conn.execute(
                        "UPDATE work_orders SET consumed_parts = ?, updated_at = datetime('now') WHERE id = ?",
                        (json.dumps(consumed, ensure_ascii=False), int(wo_row["id"])),
                    )

            cls._send_workflow_notifications(
                conn,
                [int(row["requester_id"])],
                f"تحویل قطعه از انبار: {row['req_number']}",
                f"قطعه «{part_row['name']}» به تعداد {qty_to_deliver} با شماره سند انبار {doc['doc_number']} تحویل داده شد.",
                link_form="work_orders",
                part_requisition_id=int(req_id),
                work_order_id=row["work_order_id"],
                asset_node_id=row["asset_node_id"],
                role_tag="requester",
            )
            ArchiveRepository.record_archive(
                conn,
                category="warehouse_parts",
                action_type="delivered",
                entity_type="part_requisition",
                entity_id=int(req_id),
                doc_number=str(row["req_number"]),
                title=f"تحویل قطعه {part_row['name']} ({qty_to_deliver})",
                summary=f"تحویل {qty_to_deliver} عدد «{part_row['name']}» بابت {row['req_number']} با حواله {doc['doc_number']}",
                actor_user=actor_user,
                channel="storekeeper_doc",
                asset_node_id=row["asset_node_id"],
                details={
                    "part_code": part_row["part_code"],
                    "part_name": part_row["name"],
                    "delivered_qty": qty_to_deliver,
                    "warehouse_doc_number": doc["doc_number"],
                    "requester_id": row["requester_id"],
                },
            )

        log_event(
            "INFO",
            "warehouse",
            f"Delivered part requisition {row['req_number']} doc={doc['doc_number']} qty={qty_to_deliver}",
            user_id=int(actor_user["id"]),
        )
        for item in cls.list_part_requisitions(actor_user):
            if int(item["id"]) == int(req_id):
                return item
        return {"id": int(req_id), "status": "delivered", "warehouse_doc_number": doc["doc_number"]}

    # ---------------- Purchase Requests to Warehouse (فرم درخواست خرید به انبار) ----------------
    @classmethod
    def list_purchase_requests(
        cls,
        user: dict[str, Any] | None = None,
        status_filter: str = "all",
        status: str = "",
        for_storekeeper: bool = False,
        part_code: str = "",
        part_name: str = "",
        org_unit: str = "",
        asset_query: str = "",
    ) -> list[dict[str, Any]]:
        eff_status = (status or status_filter or "all").strip()
        with get_connection() as conn:
            sql = """
                SELECT pu.*,
                       wd.doc_number AS warehouse_doc_number,
                       a.name AS asset_name, a.code AS asset_code,
                       req_p.org_unit_id AS org_unit_id,
                       ou.name AS org_unit_name,
                       (recv.first_name || ' ' || recv.last_name) AS received_by_name
                FROM purchase_requests pu
                LEFT JOIN warehouse_documents wd ON wd.id = pu.warehouse_doc_id
                LEFT JOIN assets_tree a ON a.id = pu.asset_node_id
                LEFT JOIN personnel req_p ON req_p.id = pu.requester_id
                LEFT JOIN org_units ou ON ou.id = req_p.org_unit_id
                LEFT JOIN personnel recv ON recv.id = pu.received_by
            """
            params: list[Any] = []
            if eff_status and eff_status != "all":
                sql += " WHERE pu.status = ?"
                params.append(eff_status)
            sql += " ORDER BY CASE pu.status WHEN 'ready_for_receive' THEN 0 WHEN 'pending' THEN 1 WHEN 'in_approval' THEN 2 ELSE 3 END, pu.id DESC"
            rows = conn.execute(sql, params).fetchall()

            asset_paths = _build_asset_paths(conn)
            uid = int(user["id"]) if user and user.get("id") else None
            unrestricted = is_unrestricted_user(user)
            is_store = bool(user and (user_can(user, "storekeeper", "view") or user_can(user, "storekeeper", "approve")))
            can_receive = bool(user and (unrestricted or user_can(user, "storekeeper", "approve") or user_can(user, "storekeeper", "create")))

            f_pcode = part_code.strip().lower()
            f_pname = part_name.strip().lower()
            f_unit = org_unit.strip().lower()
            f_asset = asset_query.strip().lower()

            out: list[dict[str, Any]] = []
            for r in rows:
                d = dict(r)
                steps = _parse_json_list(d.pop("approval_steps_json", "[]"))
                d["approval_steps"] = steps
                idx = int(d.get("current_stage_index") or 0)
                active_step = steps[idx] if (0 <= idx < len(steps)) else None
                cand_ids = [int(x) for x in (active_step or {}).get("candidate_approver_ids", [])]
                all_stage_ids = {int(x) for st in steps for x in (st.get("candidate_approver_ids") or [])}

                is_requester = uid is not None and int(d["requester_id"]) == uid
                is_stage_approver = uid is not None and uid in cand_ids
                is_any_approver = uid is not None and uid in all_stage_ids

                if user and not unrestricted and not is_store and not is_requester and not is_any_approver:
                    if not user_can(user, "spare_parts", "view"):
                        continue

                apath = asset_paths.get(int(d["asset_node_id"]), "") if d.get("asset_node_id") else ""
                d["asset_path"] = apath
                if f_pcode and f_pcode not in str(d.get("part_code") or "").lower():
                    continue
                if f_pname and f_pname not in str(d.get("part_name") or "").lower():
                    continue
                if f_unit and f_unit not in f"{d.get('org_unit_name') or ''} {apath}".lower():
                    continue
                if f_asset and f_asset not in f"{d.get('asset_name') or ''} {d.get('asset_code') or ''} {apath}".lower():
                    continue

                d["can_approve_current_stage"] = bool(
                    d["status"] in ("pending", "in_approval") and active_step and (unrestricted or is_stage_approver)
                )
                d["can_receive_storekeeper"] = bool(d["status"] == "ready_for_receive" and can_receive)
                d["created_at_jalali"] = iso_to_jalali_str(d.get("created_at"), with_time=True)
                d["received_at_jalali"] = iso_to_jalali_str(d.get("received_at"), with_time=True)
                out.append(d)
            return out

    @classmethod
    def create_purchase_request(
        cls,
        payload: dict[str, Any],
        actor_user: dict[str, Any] | None = None,
        user: dict[str, Any] | None = None,
    ) -> dict[str, Any]:
        actor_user = actor_user or user
        if not actor_user:
            raise PermissionError("احراز هویت الزامی است.")
        spare_part_id = int(payload["spare_part_id"]) if payload.get("spare_part_id") else None
        part_name = str(payload.get("part_name") or "").strip()
        part_code = str(payload.get("part_code") or "").strip()
        category = str(payload.get("category") or "مکانیکی").strip()
        unit = str(payload.get("unit") or "عدد").strip()
        qty = float(payload.get("requested_qty") or 1)
        if qty <= 0:
            raise ValueError("تعداد درخواست خرید باید بزرگ‌تر از صفر باشد.")

        with get_connection() as conn:
            if spare_part_id:
                prow = conn.execute("SELECT * FROM spare_parts WHERE id = ?", (spare_part_id,)).fetchone()
                if not prow:
                    raise ValueError("قطعه انتخاب‌شده یافت نشد.")
                part_name = part_name or str(prow["name"])
                part_code = part_code or str(prow["part_code"])
                category = str(prow["category"] or category)
                unit = str(prow["unit"] or unit)

            if not part_name:
                raise ValueError("نام کالا یا قطعه برای درخواست خرید الزامی است.")

            requester_id = int(actor_user["id"])
            requester_name = str(actor_user.get("full_name") or actor_user.get("username") or "").strip()
            steps = cls._resolve_approval_steps(conn, requester_id, "purchase", payload.get("approval_chain"))
            status = "pending" if steps else "ready_for_receive"
            pr_number = _next_code(conn, "PUR", "purchase_requests", "pr_number")

            cur = conn.execute(
                """
                INSERT INTO purchase_requests
                (pr_number, spare_part_id, part_code, part_name, category, unit, requested_qty, received_qty,
                 estimated_unit_cost, vendor_name, asset_node_id, part_requisition_id, requester_id, requester_name,
                 urgency, justification, status, current_stage_index, approval_steps_json, created_at, updated_at)
                VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, datetime('now'), datetime('now'))
                """,
                (
                    pr_number,
                    spare_part_id,
                    part_code,
                    part_name,
                    category,
                    unit,
                    qty,
                    float(payload.get("estimated_unit_cost") or 0),
                    str(payload.get("vendor_name") or "").strip(),
                    int(payload["asset_node_id"]) if payload.get("asset_node_id") else None,
                    int(payload["part_requisition_id"]) if payload.get("part_requisition_id") else None,
                    requester_id,
                    requester_name,
                    str(payload.get("urgency") or "normal").strip(),
                    str(payload.get("justification") or "").strip(),
                    status,
                    json.dumps(steps, ensure_ascii=False),
                ),
            )
            pr_id = int(cur.lastrowid)

            if steps:
                cls._send_workflow_notifications(
                    conn,
                    steps[0]["candidate_approver_ids"],
                    f"درخواست خرید به انبار: {pr_number}",
                    f"{requester_name} درخواست خرید «{part_name} ({qty} {unit})» ثبت کرده است ({steps[0]['stage_title']}).",
                    link_form="storekeeper",
                    purchase_request_id=pr_id,
                    role_tag="approver",
                )
            else:
                cls._send_workflow_notifications(
                    conn,
                    cls._storekeeper_recipient_ids(conn),
                    f"درخواست خرید آماده دریافت انبار: {pr_number}",
                    f"خرید «{part_name} ({qty} {unit})» در انتظار تایید دریافت کالا توسط انباردار است.",
                    link_form="storekeeper",
                    purchase_request_id=pr_id,
                    role_tag="storekeeper",
                )

            ArchiveRepository.record_archive(
                conn,
                category="purchase",
                action_type="created",
                entity_type="purchase_request",
                entity_id=pr_id,
                doc_number=pr_number,
                title=f"درخواست خرید {part_name} ({qty} {unit})",
                summary=f"{requester_name} درخواست خرید «{part_name}» به تعداد {qty} ثبت کرد.",
                actor_user=actor_user,
                channel="form_create",
                asset_node_id=int(payload["asset_node_id"]) if payload.get("asset_node_id") else None,
                details={
                    "part_code": part_code,
                    "part_name": part_name,
                    "requested_qty": qty,
                    "requester_id": requester_id,
                },
            )

        log_event("INFO", "warehouse", f"Created purchase request {pr_number} item={part_name} qty={qty}", user_id=int(actor_user["id"]))
        for item in cls.list_purchase_requests(actor_user):
            if int(item["id"]) == pr_id:
                return item
        return {"id": pr_id, "pr_number": pr_number, "status": status}

    @classmethod
    def review_purchase_request(
        cls,
        pr_id: int,
        decision: str,
        notes: str = "",
        actor_user: dict[str, Any] | None = None,
        user: dict[str, Any] | None = None,
    ) -> dict[str, Any]:
        actor_user = actor_user or user
        if not actor_user:
            raise PermissionError("احراز هویت الزامی است.")
        dec = str(decision or "approve").strip().lower()
        if dec in ("approved", "approve"):
            dec = "approve"
        elif dec in ("rejected", "reject"):
            dec = "reject"
        if dec not in ("approve", "reject"):
            raise ValueError("تصمیم معتبر نیست.")
        actor_id = int(actor_user["id"])
        actor_name = str(actor_user.get("full_name") or actor_user.get("username") or "").strip()

        with get_connection() as conn:
            row = conn.execute("SELECT * FROM purchase_requests WHERE id = ?", (int(pr_id),)).fetchone()
            if not row:
                raise ValueError("درخواست خرید یافت نشد.")
            if row["status"] not in ("pending", "in_approval"):
                raise ValueError("این درخواست خرید در مرحله تایید سلسله‌مراتبی قرار ندارد.")

            steps = _parse_json_list(row["approval_steps_json"])
            idx = int(row["current_stage_index"] or 0)
            if idx < 0 or idx >= len(steps):
                raise ValueError("مرحله تایید فعلی یافت نشد.")

            step = steps[idx]
            cand_ids = [int(x) for x in step.get("candidate_approver_ids", [])]
            if not is_unrestricted_user(actor_user) and actor_id not in cand_ids:
                raise PermissionError("شما مجاز به تایید این مرحله از درخواست خرید نیستید.")

            step["status"] = "approved" if dec == "approve" else "rejected"
            step["actor_id"] = actor_id
            step["actor_name"] = actor_name
            step["acted_at"] = _now_iso()
            step["notes"] = str(notes or "").strip()
            steps[idx] = step

            if dec == "reject":
                new_status = "rejected"
                next_idx = idx
                cls._send_workflow_notifications(
                    conn,
                    [int(row["requester_id"])],
                    f"رد درخواست خرید {row['pr_number']}",
                    f"درخواست خرید «{row['part_name']}» توسط {actor_name} رد شد.",
                    link_form="storekeeper",
                    purchase_request_id=int(pr_id),
                    role_tag="requester",
                )
            elif idx + 1 < len(steps):
                new_status = "in_approval"
                next_idx = idx + 1
                cls._send_workflow_notifications(
                    conn,
                    steps[next_idx]["candidate_approver_ids"],
                    f"تایید سرپرست بالادستی خرید: {row['pr_number']}",
                    f"درخواست خرید «{row['part_name']} ({row['requested_qty']} {row['unit']})» جهت «{steps[next_idx]['stage_title']}» ارجاع شد.",
                    link_form="storekeeper",
                    purchase_request_id=int(pr_id),
                    role_tag="approver",
                )
            else:
                new_status = "ready_for_receive"
                next_idx = idx
                cls._send_workflow_notifications(
                    conn,
                    cls._storekeeper_recipient_ids(conn),
                    f"تایید دریافت کالای خریداری‌شده: {row['pr_number']}",
                    f"درخواست خرید «{row['part_name']} ({row['requested_qty']} {row['unit']})» تایید کامل شد و در انتظار تایید دریافت توسط انباردار است.",
                    link_form="storekeeper",
                    purchase_request_id=int(pr_id),
                    role_tag="storekeeper",
                )

            conn.execute(
                """
                UPDATE purchase_requests
                SET status = ?, current_stage_index = ?, approval_steps_json = ?, updated_at = datetime('now')
                WHERE id = ?
                """,
                (new_status, next_idx, json.dumps(steps, ensure_ascii=False), int(pr_id)),
            )
            ArchiveRepository.record_archive(
                conn,
                category="purchase",
                action_type="reviewed",
                entity_type="purchase_request",
                entity_id=int(pr_id),
                doc_number=str(row["pr_number"]),
                title=f"بررسی درخواست خرید {row['pr_number']} ({step['stage_title']})",
                summary=f"{'تایید' if dec == 'approve' else 'رد'} درخواست خرید «{row['part_name']}» توسط {actor_name}",
                actor_user=actor_user,
                channel="admin_review",
                asset_node_id=row["asset_node_id"],
                details={
                    "part_code": row["part_code"],
                    "part_name": row["part_name"],
                    "decision": dec,
                    "stage_title": step["stage_title"],
                    "new_status": new_status,
                    "requester_id": row["requester_id"],
                    "notes": notes,
                },
            )

        for item in cls.list_purchase_requests(actor_user):
            if int(item["id"]) == int(pr_id):
                return item
        return {"id": int(pr_id), "status": new_status}

    @classmethod
    def receive_purchase_request(
        cls,
        pr_id: int,
        payload: dict[str, Any] | None = None,
        actor_user: dict[str, Any] | None = None,
        received_qty: float | None = None,
        asset_node_id: int | None = None,
        category: str = "",
        location: str = "",
        notes: str = "",
        user: dict[str, Any] | None = None,
    ) -> dict[str, Any]:
        actor_user = actor_user or user
        if not actor_user:
            raise PermissionError("احراز هویت الزامی است.")
        payload = dict(payload or {})
        if received_qty is not None and "received_qty" not in payload:
            payload["received_qty"] = received_qty
        if asset_node_id is not None and "asset_node_id" not in payload:
            payload["asset_node_id"] = asset_node_id
        if category and not payload.get("category"):
            payload["category"] = category
        if location and not payload.get("location"):
            payload["location"] = location
        if notes and not payload.get("notes"):
            payload["notes"] = notes

        if not is_unrestricted_user(actor_user) and not (user_can(actor_user, "storekeeper", "approve") or user_can(actor_user, "storekeeper", "create")):
            raise PermissionError("تایید دریافت کالا فقط توسط انباردار مجاز یا مدیر امکان‌پذیر است.")

        with get_connection() as conn:
            row = conn.execute("SELECT * FROM purchase_requests WHERE id = ?", (int(pr_id),)).fetchone()
            if not row:
                raise ValueError("درخواست خرید یافت نشد.")
            if row["status"] != "ready_for_receive":
                raise ValueError("این درخواست خرید هنوز به تایید کامل سلسله‌مراتب نرسیده یا قبلاً دریافت شده است.")

            recv_qty = float(payload.get("received_qty") or row["requested_qty"])
            if recv_qty <= 0:
                raise ValueError("تعداد کالای دریافتی باید بزرگ‌تر از صفر باشد.")
            unit_cost = float(payload.get("unit_cost") if payload.get("unit_cost") not in (None, "") else (row["estimated_unit_cost"] or 0))
            eff_location = str(payload.get("location") or "انبار مرکزی").strip()
            eff_category = str(payload.get("category") or row["category"] or "مکانیکی").strip()
            eff_asset_id = int(payload["asset_node_id"]) if payload.get("asset_node_id") else row["asset_node_id"]

            part_id = row["spare_part_id"]
            if not part_id:
                pcode = str(row["part_code"] or "").strip() or _next_code(conn, "SP", "spare_parts", "part_code")
                existing_p = conn.execute("SELECT id FROM spare_parts WHERE part_code = ?", (pcode,)).fetchone()
                if existing_p:
                    part_id = int(existing_p["id"])
                else:
                    conn.execute("INSERT OR IGNORE INTO part_categories (name) VALUES (?)", (eff_category,))
                    p_cur = conn.execute(
                        """
                        INSERT INTO spare_parts
                        (asset_node_id, part_code, name, category, unit, quantity, min_stock, location, unit_cost, notes)
                        VALUES (?, ?, ?, ?, ?, 0, 2, ?, ?, ?)
                        """,
                        (
                            eff_asset_id,
                            pcode,
                            row["part_name"],
                            eff_category,
                            row["unit"],
                            eff_location,
                            unit_cost,
                            f"ایجاد از درخواست خرید {row['pr_number']}",
                        ),
                    )
                    part_id = int(p_cur.lastrowid)

            doc = cls._create_document_in_conn(
                conn,
                doc_type="purchase_receipt",
                title=f"رسید ورود کالای خرید {row['pr_number']}",
                items=[{
                    "spare_part_id": int(part_id),
                    "qty_delta": recv_qty,
                    "unit_cost": unit_cost,
                    "notes": str(payload.get("notes") or f"تحویل خرید {row['pr_number']}"),
                }],
                actor_user=actor_user,
                notes=str(payload.get("notes") or ""),
                ref_type="purchase_request",
                ref_id=int(pr_id),
                record_to_archive=False,
            )

            now_str = _now_iso()
            conn.execute(
                """
                UPDATE purchase_requests
                SET spare_part_id = ?,
                    status = 'received',
                    received_qty = ?,
                    warehouse_doc_id = ?,
                    received_by = ?,
                    received_at = ?,
                    updated_at = datetime('now')
                WHERE id = ?
                """,
                (int(part_id), recv_qty, int(doc["id"]), int(actor_user["id"]), now_str, int(pr_id)),
            )

            cls._send_workflow_notifications(
                conn,
                [int(row["requester_id"])],
                f"ثبت رسید ورود خرید به انبار: {row['pr_number']}",
                f"کالای «{row['part_name']}» به تعداد {recv_qty} با سند انبار {doc['doc_number']} در انبار شارژ شد.",
                link_form="storekeeper",
                purchase_request_id=int(pr_id),
                role_tag="requester",
            )
            ArchiveRepository.record_archive(
                conn,
                category="purchase",
                action_type="received",
                entity_type="purchase_request",
                entity_id=int(pr_id),
                doc_number=str(row["pr_number"]),
                title=f"دریافت کالای خرید {row['part_name']} ({recv_qty})",
                summary=f"دریافت {recv_qty} {row['unit']} «{row['part_name']}» بابت {row['pr_number']} با رسید {doc['doc_number']}",
                actor_user=actor_user,
                channel="storekeeper_doc",
                asset_node_id=eff_asset_id,
                details={
                    "part_code": row["part_code"],
                    "part_name": row["part_name"],
                    "received_qty": recv_qty,
                    "warehouse_doc_number": doc["doc_number"],
                    "requester_id": row["requester_id"],
                },
            )

        log_event(
            "INFO",
            "warehouse",
            f"Received purchase request {row['pr_number']} doc={doc['doc_number']} qty={recv_qty}",
            user_id=int(actor_user["id"]),
        )
        for item in cls.list_purchase_requests(actor_user):
            if int(item["id"]) == int(pr_id):
                return item
        return {"id": int(pr_id), "status": "received", "warehouse_doc_number": doc["doc_number"]}
