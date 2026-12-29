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
    parse_user_disciplines,
)
from .sql_compat import DbIntegrityError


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
    ) -> list[dict[str, Any]]:
        if is_operator_hide_parts(user):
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

            allowed_assets = get_allowed_asset_subtree_ids(user, conn)
            allowed_disciplines = parse_user_disciplines(user)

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
        if is_operator_hide_parts(user):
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
        custom_fields = payload.get("custom_fields")
        cf_json = json.dumps(custom_fields if isinstance(custom_fields, dict) else {}, ensure_ascii=False)

        with get_connection() as conn:
            if not is_unrestricted_user(user):
                allowed = get_allowed_asset_subtree_ids(user, conn)
                if allowed is not None and (asset_node_id is None or asset_node_id not in allowed):
                    raise PermissionError("قطعه باید به یکی از دارایی‌های محدوده مجاز شما متصل باشد.")
            if category:
                conn.execute("INSERT OR IGNORE INTO part_categories (name) VALUES (?)", (category,))
            try:
                if part_id:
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
                            str(payload.get("unit") or "عدد").strip(),
                            float(payload.get("quantity") or 0),
                            float(payload.get("min_stock") or 2),
                            str(payload.get("location") or "").strip(),
                            float(payload.get("unit_cost") or 0),
                            str(payload.get("notes") or "").strip(),
                            cf_json,
                            int(part_id),
                        ),
                    )
                    target_id = int(part_id)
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
                            str(payload.get("unit") or "عدد").strip(),
                            float(payload.get("quantity") or 0),
                            float(payload.get("min_stock") or 2),
                            str(payload.get("location") or "").strip(),
                            float(payload.get("unit_cost") or 0),
                            str(payload.get("notes") or "").strip(),
                            cf_json,
                        ),
                    )
                    target_id = int(cur.lastrowid)
            except DbIntegrityError as exc:
                raise ValueError(f"کد قطعه «{part_code}» تکراری است.") from exc

            row = conn.execute("SELECT * FROM spare_parts WHERE id = ?", (target_id,)).fetchone()
            item = dict(row)
            item["is_low_stock"] = float(item["quantity"]) <= float(item["min_stock"])
            return item

    @staticmethod
    def adjust_stock(part_id: int, delta: float, user: dict[str, Any] | None = None) -> dict[str, Any]:
        if is_operator_hide_parts(user):
            raise PermissionError("کاربران در سطح اپراتور مجاز به تغییر موجودی قطعات نیستند.")
        with get_connection() as conn:
            row = conn.execute("SELECT * FROM spare_parts WHERE id = ?", (part_id,)).fetchone()
            if not row:
                raise ValueError("قطعه مورد نظر در انبار یافت نشد.")
            new_qty = max(0.0, float(row["quantity"]) + float(delta))
            conn.execute(
                "UPDATE spare_parts SET quantity = ?, updated_at = datetime('now') WHERE id = ?",
                (new_qty, part_id),
            )
            updated = conn.execute("SELECT * FROM spare_parts WHERE id = ?", (part_id,)).fetchone()
            item = dict(updated)
            item["is_low_stock"] = float(item["quantity"]) <= float(item["min_stock"])
            return item

    @staticmethod
    def delete_part(part_id: int, user: dict[str, Any] | None = None) -> bool:
        if is_operator_hide_parts(user):
            raise PermissionError("کاربران در سطح اپراتور مجاز به حذف قطعات نیستند.")
        with get_connection() as conn:
            cur = conn.execute("DELETE FROM spare_parts WHERE id = ?", (part_id,))
            return cur.rowcount > 0
