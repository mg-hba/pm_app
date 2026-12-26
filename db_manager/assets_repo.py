"""
Repository for managing the recursive Asset Tree, Equipment Types, and cascading BOM extraction
with server-side enforcement of user asset scope, technical discipline, and operator parts restriction.
"""

from __future__ import annotations

import csv
import io
import json
import sqlite3
from typing import Any

from config import ASSET_LEVELS, ASSET_STATUSES, TECHNICAL_CATEGORIES
from .connection import get_connection
from .scope_helper import (
    filter_asset_nodes_for_user,
    get_allowed_asset_subtree_ids,
    is_operator_hide_parts,
    is_unrestricted_user,
    parse_user_disciplines,
)


class AssetsRepository:
    """Handles hierarchical asset tree CRUD, equipment categorization, and scoped BOM filtering."""

    @staticmethod
    def _row_to_dict(row: sqlite3.Row) -> dict[str, Any]:
        item = dict(row)
        try:
            item["linked_forms"] = json.loads(item.get("linked_forms") or "[]")
        except (ValueError, TypeError):
            item["linked_forms"] = []
        return item

    @staticmethod
    def list_equipment_types() -> list[dict[str, Any]]:
        with get_connection() as conn:
            rows = conn.execute("SELECT * FROM equipment_types ORDER BY id ASC").fetchall()
            return [dict(r) for r in rows]

    @staticmethod
    def add_equipment_type(name: str, description: str = "") -> dict[str, Any]:
        clean = str(name or "").strip()
        if not clean:
            raise ValueError("نام دسته‌بندی تجهیز نمی‌تواند خالی باشد.")
        with get_connection() as conn:
            conn.execute(
                "INSERT OR IGNORE INTO equipment_types (name, description) VALUES (?, ?)",
                (clean, str(description or "").strip()),
            )
            row = conn.execute("SELECT * FROM equipment_types WHERE name = ?", (clean,)).fetchone()
            return dict(row)

    @classmethod
    def get_all_flat(cls, user: dict[str, Any] | None = None) -> list[dict[str, Any]]:
        with get_connection() as conn:
            rows = conn.execute(
                """
                SELECT a.*,
                       sp.id AS spare_part_id,
                       sp.part_code AS spare_part_code,
                       sp.quantity AS stock_quantity,
                       sp.min_stock AS stock_min,
                       (SELECT COUNT(*) FROM asset_responsibilities ar WHERE ar.asset_node_id = a.id) AS assigned_staff_count
                FROM assets_tree a
                LEFT JOIN spare_parts sp ON sp.asset_node_id = a.id
                ORDER BY a.level ASC, a.sort_order ASC, a.id ASC
                """
            ).fetchall()
            all_nodes = [cls._row_to_dict(r) for r in rows]
            if is_operator_hide_parts(user):
                for n in all_nodes:
                    n["spare_part_id"] = None
                    n["spare_part_code"] = None
                    n["stock_quantity"] = None
                    n["stock_min"] = None
            return filter_asset_nodes_for_user(all_nodes, user, conn)

    @classmethod
    def get_tree(cls, user: dict[str, Any] | None = None) -> list[dict[str, Any]]:
        nodes = cls.get_all_flat(user=user)
        by_id: dict[int, dict[str, Any]] = {}
        roots: list[dict[str, Any]] = []
        for node in nodes:
            node["children"] = []
            by_id[node["id"]] = node

        for node in nodes:
            pid = node.get("parent_id")
            if pid and pid in by_id:
                by_id[pid]["children"].append(node)
            else:
                roots.append(node)
        return roots

    @classmethod
    def get_node(cls, node_id: int) -> dict[str, Any] | None:
        with get_connection() as conn:
            row = conn.execute("SELECT * FROM assets_tree WHERE id = ?", (node_id,)).fetchone()
            return cls._row_to_dict(row) if row else None

    @classmethod
    def create_node(cls, payload: dict[str, Any], user: dict[str, Any] | None = None) -> dict[str, Any]:
        parent_id = payload.get("parent_id")
        if parent_id in ("", None, 0, "0"):
            parent_id = None
        else:
            parent_id = int(parent_id)

        with get_connection() as conn:
            if not is_unrestricted_user(user):
                allowed = get_allowed_asset_subtree_ids(user, conn)
                if allowed is not None and (parent_id is None or parent_id not in allowed):
                    raise PermissionError("شما فقط مجاز به ثبت دارایی در محدوده واحد/تجهیزات خود هستید.")

            if parent_id is not None:
                parent = conn.execute("SELECT id, level FROM assets_tree WHERE id = ?", (parent_id,)).fetchone()
                if not parent:
                    raise ValueError("گره والد انتخاب‌شده در پایگاه‌داده یافت نشد.")
                level = int(payload.get("level") or (parent["level"] + 1))
            else:
                level = int(payload.get("level") or 1)

            if is_operator_hide_parts(user) and level >= 6:
                raise PermissionError("کاربران در سطح اپراتور مجاز به ثبت یا مشاهده سطح قطعات نیستند.")

            level_label = (payload.get("level_label") or ASSET_LEVELS.get(level) or f"سطح {level}").strip()
            name = str(payload.get("name", "")).strip()
            code = str(payload.get("code", "")).strip()
            if not name:
                raise ValueError("نام دارایی نمی‌تواند خالی باشد.")
            if not code:
                code = cls._generate_code(conn, level)

            category = str(payload.get("category") or "عمومی").strip()
            equipment_type = str(payload.get("equipment_type") or "تجهیز عمومی").strip()
            if equipment_type:
                conn.execute("INSERT OR IGNORE INTO equipment_types (name) VALUES (?)", (equipment_type,))

            status = str(payload.get("status") or "operational").strip()
            if status not in ASSET_STATUSES:
                status = "operational"

            linked_forms = payload.get("linked_forms")
            if not isinstance(linked_forms, list):
                linked_forms = ["bom", "work_orders", "em_logs"]

            cur = conn.execute(
                """
                INSERT INTO assets_tree
                (parent_id, level, level_label, name, code, category, equipment_type, status, manufacturer, model_no, serial_no, quantity_in_parent, unit, specs, linked_forms, sort_order)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    parent_id,
                    level,
                    level_label,
                    name,
                    code,
                    category,
                    equipment_type,
                    status,
                    str(payload.get("manufacturer") or "").strip(),
                    str(payload.get("model_no") or "").strip(),
                    str(payload.get("serial_no") or "").strip(),
                    float(payload.get("quantity_in_parent") or 1),
                    str(payload.get("unit") or "عدد").strip(),
                    str(payload.get("specs") or "").strip(),
                    json.dumps(linked_forms, ensure_ascii=False),
                    int(payload.get("sort_order") or 0),
                ),
            )
            new_id = int(cur.lastrowid)

            if payload.get("register_in_inventory") and not is_operator_hide_parts(user):
                part_code = f"SP-{code}"
                conn.execute(
                    """
                    INSERT OR IGNORE INTO spare_parts
                    (asset_node_id, part_code, name, category, unit, quantity, min_stock, location, notes)
                    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
                    """,
                    (
                        new_id,
                        part_code,
                        name,
                        category,
                        str(payload.get("unit") or "عدد").strip(),
                        float(payload.get("initial_stock") or 0),
                        float(payload.get("min_stock") or 2),
                        str(payload.get("location") or "انبار مرکزی").strip(),
                        "ثبت خودکار از ساختار درختی دارایی‌ها",
                    ),
                )

            row = conn.execute("SELECT * FROM assets_tree WHERE id = ?", (new_id,)).fetchone()
            return cls._row_to_dict(row)

    @classmethod
    def update_node(cls, node_id: int, payload: dict[str, Any], user: dict[str, Any] | None = None) -> dict[str, Any]:
        with get_connection() as conn:
            if not is_unrestricted_user(user):
                allowed = get_allowed_asset_subtree_ids(user, conn)
                if allowed is not None and node_id not in allowed:
                    raise PermissionError("شما فقط مجاز به ویرایش دارایی‌های محدوده کاری خود هستید.")

            existing = conn.execute("SELECT * FROM assets_tree WHERE id = ?", (node_id,)).fetchone()
            if not existing:
                raise ValueError("گره مورد نظر برای ویرایش یافت نشد.")

            name = str(payload.get("name", existing["name"])).strip()
            if not name:
                raise ValueError("نام گره نمی‌تواند خالی باشد.")

            code = str(payload.get("code", existing["code"])).strip()
            category = str(payload.get("category", existing["category"])).strip()
            equipment_type = str(payload.get("equipment_type", existing["equipment_type"] or "تجهیز عمومی")).strip()
            if equipment_type:
                conn.execute("INSERT OR IGNORE INTO equipment_types (name) VALUES (?)", (equipment_type,))

            status = str(payload.get("status", existing["status"])).strip()
            if status not in ASSET_STATUSES:
                status = existing["status"]

            linked_forms = payload.get("linked_forms")
            if isinstance(linked_forms, list):
                linked_forms_json = json.dumps(linked_forms, ensure_ascii=False)
            else:
                linked_forms_json = existing["linked_forms"]

            conn.execute(
                """
                UPDATE assets_tree
                SET name = ?,
                    code = ?,
                    level_label = ?,
                    category = ?,
                    equipment_type = ?,
                    status = ?,
                    manufacturer = ?,
                    model_no = ?,
                    serial_no = ?,
                    quantity_in_parent = ?,
                    unit = ?,
                    specs = ?,
                    linked_forms = ?,
                    updated_at = datetime('now')
                WHERE id = ?
                """,
                (
                    name,
                    code,
                    str(payload.get("level_label", existing["level_label"])).strip(),
                    category,
                    equipment_type,
                    status,
                    str(payload.get("manufacturer", existing["manufacturer"] or "")).strip(),
                    str(payload.get("model_no", existing["model_no"] or "")).strip(),
                    str(payload.get("serial_no", existing["serial_no"] or "")).strip(),
                    float(payload.get("quantity_in_parent", existing["quantity_in_parent"])),
                    str(payload.get("unit", existing["unit"])).strip(),
                    str(payload.get("specs", existing["specs"] or "")).strip(),
                    linked_forms_json,
                    node_id,
                ),
            )
            row = conn.execute("SELECT * FROM assets_tree WHERE id = ?", (node_id,)).fetchone()
            return cls._row_to_dict(row)

    @classmethod
    def delete_node(cls, node_id: int, user: dict[str, Any] | None = None) -> bool:
        with get_connection() as conn:
            if not is_unrestricted_user(user):
                allowed = get_allowed_asset_subtree_ids(user, conn)
                if allowed is not None and node_id not in allowed:
                    raise PermissionError("شما مجاز به حذف دارایی‌های خارج از محدوده خود نیستید.")
            cur = conn.execute("DELETE FROM assets_tree WHERE id = ?", (node_id,))
            return cur.rowcount > 0

    @classmethod
    def get_bom_cascade(cls, filters: dict[str, Any], user: dict[str, Any] | None = None) -> dict[str, Any]:
        all_nodes = cls.get_all_flat(user=user)
        by_id = {n["id"]: n for n in all_nodes}
        children_map: dict[int | None, list[dict[str, Any]]] = {}
        for n in all_nodes:
            children_map.setdefault(n.get("parent_id"), []).append(n)

        def to_int(val: Any) -> int | None:
            if val in (None, "", "all", "0", 0):
                return None
            try:
                return int(val)
            except (TypeError, ValueError):
                return None

        plant_id = to_int(filters.get("plant_id"))
        dept_id = to_int(filters.get("dept_id"))
        machine_id = to_int(filters.get("machine_id"))
        component_id = to_int(filters.get("component_id"))
        equipment_id = to_int(filters.get("equipment_id"))
        category = str(filters.get("category") or "").strip()
        equipment_type = str(filters.get("equipment_type") or "").strip()
        search = str(filters.get("search") or "").strip().lower()

        plants = [n for n in all_nodes if n["level"] == 1]
        depts = [n for n in all_nodes if n["level"] == 2 and (plant_id is None or n["parent_id"] == plant_id)]
        dept_ids_scope = {d["id"] for d in depts}
        machines = [
            n
            for n in all_nodes
            if n["level"] == 3
            and (
                (dept_id is not None and n["parent_id"] == dept_id)
                or (dept_id is None and (plant_id is None or not dept_ids_scope or n["parent_id"] in dept_ids_scope))
            )
        ]
        machine_ids_scope = {m["id"] for m in machines}
        components = [
            n
            for n in all_nodes
            if n["level"] == 4
            and (
                (machine_id is not None and n["parent_id"] == machine_id)
                or (machine_id is None and (not machine_ids_scope or n["parent_id"] in machine_ids_scope))
            )
        ]
        comp_ids_scope = {c["id"] for c in components}
        equipment = [
            n
            for n in all_nodes
            if n["level"] == 5
            and (
                (component_id is not None and n["parent_id"] == component_id)
                or (component_id is None and (not comp_ids_scope or n["parent_id"] in comp_ids_scope))
            )
        ]

        anchor_id = equipment_id or component_id or machine_id or dept_id or plant_id

        def collect_subtree(root_id: int | None) -> list[dict[str, Any]]:
            if root_id is None:
                return [n for n in all_nodes if n["level"] >= 2]
            result: list[dict[str, Any]] = []
            stack = list(reversed(children_map.get(root_id, [])))
            while stack:
                curr = stack.pop()
                result.append(curr)
                for ch in reversed(children_map.get(curr["id"], [])):
                    stack.append(ch)
            return result

        candidates = collect_subtree(anchor_id)
        allowed_disciplines = parse_user_disciplines(user)
        hide_parts = is_operator_hide_parts(user)

        def build_path_labels(node: dict[str, Any]) -> list[str]:
            trail: list[str] = []
            curr: dict[str, Any] | None = node
            guard = 0
            while curr is not None and guard < 50:
                trail.append(curr["name"])
                pid = curr.get("parent_id")
                curr = by_id.get(pid) if pid else None
                guard += 1
            trail.reverse()
            return trail

        items: list[dict[str, Any]] = []
        for node in candidates:
            if hide_parts and node["level"] >= 6:
                continue
            if allowed_disciplines is not None and node.get("category") not in allowed_disciplines:
                continue
            if category and category != "all" and node.get("category") != category:
                continue
            if equipment_type and equipment_type != "all" and node.get("equipment_type") != equipment_type:
                continue
            path_labels = build_path_labels(node)
            full_path = " / ".join(path_labels)
            if search:
                haystack = f"{node['name']} {node['code']} {node['category']} {node.get('equipment_type', '')} {node.get('manufacturer', '')} {full_path}".lower()
                if search not in haystack:
                    continue

            enriched = dict(node)
            enriched["path_labels"] = path_labels
            enriched["full_path"] = full_path
            enriched["child_count"] = len(children_map.get(node["id"], []))
            items.append(enriched)

        def to_opt(n: dict[str, Any]) -> dict[str, Any]:
            return {"id": n["id"], "name": n["name"], "code": n["code"], "category": n["category"]}

        cats = sorted(allowed_disciplines) if allowed_disciplines else TECHNICAL_CATEGORIES

        return {
            "spinners": {
                "plants": [to_opt(n) for n in plants],
                "departments": [to_opt(n) for n in depts],
                "machines": [to_opt(n) for n in machines],
                "components": [to_opt(n) for n in components],
                "equipment": [to_opt(n) for n in equipment],
                "categories": cats,
                "equipment_types": [et["name"] for et in cls.list_equipment_types()],
            },
            "selected_anchor": by_id.get(anchor_id) if anchor_id else None,
            "items": items,
            "total_items": len(items),
            "parts_only_count": sum(1 for i in items if i["level"] >= 6),
            "hide_parts_detail": hide_parts,
        }

    @classmethod
    def export_bom_csv(cls, filters: dict[str, Any], user: dict[str, Any] | None = None) -> str:
        data = cls.get_bom_cascade(filters, user=user)
        buf = io.StringIO()
        writer = csv.writer(buf)
        writer.writerow(["کد فنی", "سطح", "نوع سطح", "نام", "نوع تجهیز", "دسته‌بندی", "تعداد در والد", "واحد", "موجودی انبار", "مسیر درختی", "وضعیت"])
        for item in data["items"]:
            writer.writerow([
                item["code"],
                item["level"],
                item["level_label"],
                item["name"],
                item.get("equipment_type", "تجهیز عمومی"),
                item["category"],
                item["quantity_in_parent"],
                item["unit"],
                item.get("stock_quantity") if item.get("stock_quantity") is not None else "-",
                item["full_path"],
                ASSET_STATUSES.get(item["status"], item["status"]),
            ])
        return "\ufeff" + buf.getvalue()

    @staticmethod
    def _generate_code(conn: sqlite3.Connection, level: int) -> str:
        prefix_map = {1: "PLT", 2: "DEP", 3: "MCH", 4: "CMP", 5: "EQP", 6: "PRT"}
        prefix = prefix_map.get(level, f"L{level}")
        row = conn.execute("SELECT COALESCE(MAX(id), 0) + 1 AS next_id FROM assets_tree").fetchone()
        return f"{prefix}-{int(row['next_id']):03d}"
