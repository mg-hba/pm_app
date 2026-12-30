"""
Repository for Spare Parts Inventory linked directly to BOM / Asset Tree parts,
with server-side user scope, discipline filtering, custom fields, and operator parts restriction.
"""

from __future__ import annotations

import json
from typing import Any

from .connection import get_connection
from .scope_helper import (
    get_allowed_asset_subtree_ids,
    is_operator_hide_parts,
    is_unrestricted_user,
    parse_scoped_asset_ids,
    parse_user_disciplines,
    user_can,
)
from .sql_compat import DbIntegrityError


def _record_inventory_doc(
    conn: Any,
    *,
    doc_type: str,
    part_id: int,
    part_code: str,
    part_name: str,
    qty_delta: float,
    qty_before: float,
    qty_after: float,
    unit: str,
    reason: str,
    reference_type: str = "",
    reference_id: int | None = None,
    reference_code: str = "",
    user: dict[str, Any] | None = None,
) -> None:
    from .warehouse_repo import WarehouseRepository

    WarehouseRepository._create_document_in_conn(
        conn,
        doc_type=doc_type,
        title=reason or f"تراکنش انبار قطعه «{part_name}»",
        items=[
            {
                "spare_part_id": int(part_id),
                "part_code": part_code,
                "part_name": part_name,
                "qty_delta": float(qty_delta),
                "qty_before": float(qty_before),
                "qty_after": float(qty_after),
                "unit": unit or "عدد",
                "notes": reason,
            }
        ],
        actor_user=user,
        notes=reason,
        ref_type=reference_type,
        ref_id=reference_id,
        reference_code=reference_code,
        apply_stock_update=False,
    )


class InventoryRepository:
    """Manages spare parts catalog, custom categories, stock quantities, and scoped alerts."""

    @staticmethod
    def list_part_categories() -> list[dict[str, Any]]:
        with get_connection() as conn:
            rows = conn.execute("SELECT * FROM part_categories ORDER BY id ASC").fetchall()
            return [dict(r) for r in rows]

    @staticmethod
    def add_part_category(name: str, description: str = "") -> dict[str, Any]:
        clean = str(name or "").strip()
        if not clean:
            raise ValueError("نام دسته‌بندی قطعه نمی‌تواند خالی باشد.")
        with get_connection() as conn:
            conn.execute(
                "INSERT OR IGNORE INTO part_categories (name, description) VALUES (?, ?)",
                (clean, str(description or "").strip()),
            )
            row = conn.execute("SELECT * FROM part_categories WHERE name = ?", (clean,)).fetchone()
            return dict(row)

    @staticmethod
    def list_parts(
        low_stock_only: bool = False,
        search: str = "",
        user: dict[str, Any] | None = None,
        for_warehouse: bool = False,
    ) -> list[dict[str, Any]]:
        if not for_warehouse and is_operator_hide_parts(user):
            return []

        with get_connection() as conn:
            rows = conn.execute(
                """
                SELECT sp.*,
                       a.name AS asset_node_name,
                       a.code AS asset_node_code
                FROM spare_parts sp
                LEFT JOIN assets_tree a ON a.id = sp.asset_node_id
                ORDER BY (sp.quantity <= sp.min_stock) DESC, sp.id ASC
                """
            ).fetchall()

            is_storekeeper = bool(user and user_can(user, "storekeeper", "view"))
            explicit_assets = parse_scoped_asset_ids(user.get("scoped_asset_ids")) if user else []
            if is_storekeeper and for_warehouse and not explicit_assets:
                allowed_assets = None
            else:
                allowed_assets = get_allowed_asset_subtree_ids(user, conn)
            allowed_disciplines = None if (is_storekeeper and for_warehouse) else parse_user_disciplines(user)

        results: list[dict[str, Any]] = []
        q = search.strip().lower()
        for r in rows:
            item = dict(r)
            if allowed_assets is not None:
                if item.get("asset_node_id") is None or int(item["asset_node_id"]) not in allowed_assets:
                    continue
            if allowed_disciplines is not None:
                if str(item.get("category") or "") not in allowed_disciplines:
                    continue

            try:
                item["custom_fields"] = json.loads(item.get("custom_fields") or "{}")
            except (ValueError, TypeError):
                item["custom_fields"] = {}

            item["is_low_stock"] = float(item["quantity"]) <= float(item["min_stock"])
            if low_stock_only and not item["is_low_stock"]:
                continue
            if q:
                hay = f"{item['part_code']} {item['name']} {item['category']} {item.get('location', '')}".lower()
                if q not in hay:
                    continue
            results.append(item)
        return results

    @staticmethod
    def create_or_update_part(payload: dict[str, Any], user: dict[str, Any] | None = None) -> dict[str, Any]:
        is_sk = bool(user and (user_can(user, "storekeeper", "create") or user_can(user, "storekeeper", "edit")))
        if is_operator_hide_parts(user) and not is_sk:
            raise PermissionError("کاربران در سطح اپراتور مجاز به مدیریت قطعات یدکی نیستند.")

        part_id = payload.get("id")
        name = str(payload.get("name", "")).strip()
        part_code = str(payload.get("part_code", "")).strip()
        if not name or not part_code:
            raise ValueError("نام قطعه و کد انبار هر دو الزامی هستند.")

        asset_node_id = payload.get("asset_node_id")
        if asset_node_id in ("", None, 0, "0"):
            asset_node_id = None
        else:
            asset_node_id = int(asset_node_id)

        category = str(payload.get("category") or "مکانیکی").strip()
        unit = str(payload.get("unit") or "عدد").strip()
        new_qty = max(0.0, float(payload.get("quantity") or 0))
        min_stock = max(0.0, float(payload.get("min_stock") or 2))
        location = str(payload.get("location") or "").strip()
        unit_cost = max(0.0, float(payload.get("unit_cost") or 0))
        notes = str(payload.get("notes") or "").strip()
        doc_notes = str(payload.get("doc_notes") or payload.get("reason") or "").strip()
        custom_fields = payload.get("custom_fields")
        cf_json = json.dumps(custom_fields if isinstance(custom_fields, dict) else {}, ensure_ascii=False)

        with get_connection() as conn:
            if not is_unrestricted_user(user) and not is_sk:
                allowed = get_allowed_asset_subtree_ids(user, conn)
                if allowed is not None and (asset_node_id is None or asset_node_id not in allowed):
                    raise PermissionError("قطعه باید به یکی از دارایی‌های محدوده مجاز شما متصل باشد.")
            if category:
                conn.execute("INSERT OR IGNORE INTO part_categories (name) VALUES (?)", (category,))
            try:
                if part_id:
                    prev_row = conn.execute("SELECT * FROM spare_parts WHERE id = ?", (int(part_id),)).fetchone()
                    if not prev_row:
                        raise ValueError("قطعه مورد نظر یافت نشد.")
                    prev_qty = float(prev_row["quantity"] or 0)
                    conn.execute(
                        """
                        UPDATE spare_parts
                        SET asset_node_id = ?,
                            part_code = ?,
                            name = ?,
                            category = ?,
                            unit = ?,
                            quantity = ?,
                            min_stock = ?,
                            location = ?,
                            unit_cost = ?,
                            notes = ?,
                            custom_fields = ?,
                            updated_at = datetime('now')
                        WHERE id = ?
                        """,
                        (
                            asset_node_id,
                            part_code,
                            name,
                            category,
                            unit,
                            new_qty,
                            min_stock,
                            location,
                            unit_cost,
                            notes,
                            cf_json,
                            int(part_id),
                        ),
                    )
                    target_id = int(part_id)
                    delta = round(new_qty - prev_qty, 3)
                    if abs(delta) > 1e-6:
                        _record_inventory_doc(
                            conn,
                            doc_type="IN" if delta > 0 else "OUT" if False else "ADJ",
                            part_id=target_id,
                            part_code=part_code,
                            part_name=name,
                            qty_delta=delta,
                            qty_before=prev_qty,
                            qty_after=new_qty,
                            unit=unit,
                            reason=doc_notes or f"ویرایش موجودی قطعه «{name}» در انبار",
                            reference_type="manual_edit",
                            reference_id=target_id,
                            reference_code=part_code,
                            user=user,
                        )
                else:
                    cur = conn.execute(
                        """
                        INSERT INTO spare_parts
                        (asset_node_id, part_code, name, category, unit, quantity, min_stock, location, unit_cost, notes, custom_fields)
                        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                        """,
                        (
                            asset_node_id,
                            part_code,
                            name,
                            category,
                            unit,
                            new_qty,
                            min_stock,
                            location,
                            unit_cost,
                            notes,
                            cf_json,
                        ),
                    )
                    target_id = int(cur.lastrowid)
                    if new_qty > 0:
                        _record_inventory_doc(
                            conn,
                            doc_type="IN",
                            part_id=target_id,
                            part_code=part_code,
                            part_name=name,
                            qty_delta=new_qty,
                            qty_before=0.0,
                            qty_after=new_qty,
                            unit=unit,
                            reason=doc_notes or f"تعریف قطعه جدید «{name}» و ورود موجودی اولیه",
                            reference_type="initial_stock",
                            reference_id=target_id,
                            reference_code=part_code,
                            user=user,
                        )
            except DbIntegrityError as exc:
                raise ValueError(f"کد قطعه «{part_code}» تکراری است.") from exc

            row = conn.execute("SELECT * FROM spare_parts WHERE id = ?", (target_id,)).fetchone()
            item = dict(row)
            item["is_low_stock"] = float(item["quantity"]) <= float(item["min_stock"])
            return item

    @staticmethod
    def adjust_stock(
        part_id: int,
        delta: float,
        user: dict[str, Any] | None = None,
        *,
        reason: str = "",
        doc_type: str = "",
        reference_type: str = "manual_adjust",
        reference_id: int | None = None,
        reference_code: str = "",
        with_document: bool = True,
    ) -> dict[str, Any]:
        is_sk = bool(user and user_can(user, "storekeeper", "edit"))
        if is_operator_hide_parts(user) and not is_sk:
            raise PermissionError("کاربران در سطح اپراتور مجاز به تغییر موجودی قطعات نیستند.")
        with get_connection() as conn:
            row = conn.execute("SELECT * FROM spare_parts WHERE id = ?", (part_id,)).fetchone()
            if not row:
                raise ValueError("قطعه مورد نظر در انبار یافت نشد.")
            prev_qty = float(row["quantity"] or 0)
            new_qty = max(0.0, prev_qty + float(delta))
            actual_delta = round(new_qty - prev_qty, 3)
            conn.execute(
                "UPDATE spare_parts SET quantity = ?, updated_at = datetime('now') WHERE id = ?",
                (new_qty, part_id),
            )
            if with_document and abs(actual_delta) > 1e-6:
                dtype = doc_type.strip().upper() if doc_type else ("IN" if actual_delta > 0 else "OUT")
                _record_inventory_doc(
                    conn,
                    doc_type=dtype,
                    part_id=int(part_id),
                    part_code=str(row["part_code"] or ""),
                    part_name=str(row["name"] or ""),
                    qty_delta=actual_delta,
                    qty_before=prev_qty,
                    qty_after=new_qty,
                    unit=str(row["unit"] or "عدد"),
                    reason=reason or ("شارژ موجودی انبار" if actual_delta > 0 else "کسر موجودی انبار"),
                    reference_type=reference_type,
                    reference_id=reference_id or int(part_id),
                    reference_code=reference_code or str(row["part_code"] or ""),
                    user=user,
                )
            updated = conn.execute("SELECT * FROM spare_parts WHERE id = ?", (part_id,)).fetchone()
            item = dict(updated)
            item["is_low_stock"] = float(item["quantity"]) <= float(item["min_stock"])
            return item

    @staticmethod
    def delete_part(part_id: int, user: dict[str, Any] | None = None) -> bool:
        is_sk = bool(user and user_can(user, "storekeeper", "delete"))
        if is_operator_hide_parts(user) and not is_sk:
            raise PermissionError("کاربران در سطح اپراتور مجاز به حذف قطعات نیستند.")
        with get_connection() as conn:
            if not is_unrestricted_user(user) and not is_sk:
                row = conn.execute("SELECT asset_node_id FROM spare_parts WHERE id = ?", (part_id,)).fetchone()
                if row and row["asset_node_id"] is not None:
                    allowed = get_allowed_asset_subtree_ids(user, conn)
                    if allowed is not None and int(row["asset_node_id"]) not in allowed:
                        raise PermissionError("حذف قطعه متعلق به سایر واحدها یا تجهیزات غیرمجاز نیست.")
            cur = conn.execute("DELETE FROM spare_parts WHERE id = ?", (part_id,))
            return cur.rowcount > 0
