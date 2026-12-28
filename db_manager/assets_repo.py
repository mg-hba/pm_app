"""
Repository for managing the recursive Asset Tree, User-Defined Asset Level Definitions (Spinner),
Equipment Types, and cascading BOM extraction with server-side scope & operator enforcement.
"""

from __future__ import annotations

import csv
import io
import json
from typing import Any

from config import ASSET_STATUSES, DEFAULT_ASSET_LEVEL_DEFINITIONS, TECHNICAL_CATEGORIES
from .connection import get_connection
from .forensic_logger import log_event
from .scope_helper import (
    filter_asset_nodes_for_user,
    get_allowed_asset_subtree_ids,
    is_operator_hide_parts,
    is_unrestricted_user,
    parse_user_disciplines,
)
from .sql_compat import DbIntegrityError


class AssetsRepository:
    """Handles hierarchical asset tree CRUD, user-defined asset levels, equipment types, and scoped BOM filtering."""

    @staticmethod
    def _row_to_dict(row: Any) -> dict[str, Any]:
        item = dict(row)
        try:
            item["linked_forms"] = json.loads(item.get("linked_forms") or "[]")
        except (ValueError, TypeError):
            item["linked_forms"] = []
        try:
            item["custom_fields"] = json.loads(item.get("custom_fields") or "{}")
        except (ValueError, TypeError):
            item["custom_fields"] = {}
        return item

    # ---------------- User-Configurable Asset Level Definitions ----------------
    @staticmethod
    def list_level_definitions(conn: Any = None) -> list[dict[str, Any]]:
        def _run(c: Any) -> list[dict[str, Any]]:
            rows = c.execute(
                "SELECT * FROM asset_level_definitions ORDER BY level_number ASC, id ASC"
            ).fetchall()
            if rows:
                out = []
                for r in rows:
                    d = dict(r)
                    d["level"] = int(d["level_number"])
                    d["label"] = d["name_fa"]
                    out.append(d)
                return out
            return [
                {
                    "id": idx + 1,
                    "level_number": int(item["level_number"]),
                    "level": int(item["level_number"]),
                    "name_fa": str(item["name_fa"]),
                    "name_en": str(item["name_en"]),
                    "label": str(item["name_fa"]),
                    "code_prefix": str(item["code_prefix"]),
                    "is_workshop": int(item["is_workshop"]),
                    "description": str(item["description"]),
                }
                for idx, item in enumerate(DEFAULT_ASSET_LEVEL_DEFINITIONS)
            ]

        if conn is not None:
            return _run(conn)
        with get_connection() as c:
            return _run(c)

    @classmethod
    def save_level_definition(cls, payload: dict[str, Any]) -> dict[str, Any]:
        level_num = int(payload.get("level_number") or payload.get("level") or 0)
        if level_num < 1 or level_num > 99:
            raise ValueError("شماره سطح باید عددی بین ۱ تا ۹۹ باشد.")
        name_fa = str(payload.get("name_fa") or payload.get("label") or "").strip()
        if not name_fa:
            raise ValueError("نام فارسی سطح نمی‌تواند خالی باشد.")
        name_en = str(payload.get("name_en") or "").strip()
        code_prefix = "".join(ch for ch in str(payload.get("code_prefix") or f"L{level_num}").upper() if ch.isalnum())[:8] or f"L{level_num}"
        is_workshop = 1 if payload.get("is_workshop") else 0
        description = str(payload.get("description") or "").strip()
        sync_existing = bool(payload.get("sync_existing_nodes", False))

        with get_connection() as conn:
            existing = conn.execute(
                "SELECT id FROM asset_level_definitions WHERE level_number = ?",
                (level_num,),
            ).fetchone()
            if existing:
                conn.execute(
                    """
                    UPDATE asset_level_definitions
                    SET name_fa = ?, name_en = ?, code_prefix = ?, is_workshop = ?, description = ?, updated_at = datetime('now')
                    WHERE level_number = ?
                    """,
                    (name_fa, name_en, code_prefix, is_workshop, description, level_num),
                )
            else:
                conn.execute(
                    """
                    INSERT INTO asset_level_definitions
                    (level_number, name_fa, name_en, code_prefix, is_workshop, description, created_at, updated_at)
                    VALUES (?, ?, ?, ?, ?, ?, datetime('now'), datetime('now'))
                    """,
                    (level_num, name_fa, name_en, code_prefix, is_workshop, description),
                )
            if sync_existing:
                conn.execute(
                    "UPDATE assets_tree SET level_label = ?, updated_at = datetime('now') WHERE level = ?",
                    (name_fa, level_num),
                )
            row = conn.execute(
                "SELECT * FROM asset_level_definitions WHERE level_number = ?",
                (level_num,),
            ).fetchone()
            d = dict(row)
            d["level"] = int(d["level_number"])
            d["label"] = d["name_fa"]
            return d

    @classmethod
    def save_all_level_definitions(cls, items: list[dict[str, Any]], sync_existing: bool = False) -> list[dict[str, Any]]:
        if not items:
            raise ValueError("حداقل یک سطح باید تعریف شود.")
        for item in items:
            item_copy = dict(item)
            if sync_existing:
                item_copy["sync_existing_nodes"] = True
            cls.save_level_definition(item_copy)
        return cls.list_level_definitions()

    @staticmethod
    def delete_level_definition(level_number: int) -> bool:
        with get_connection() as conn:
            cnt = int(conn.execute("SELECT COUNT(*) AS c FROM asset_level_definitions").fetchone()["c"])
            if cnt <= 1:
                raise ValueError("حداقل یک تعریف سطح باید در سامانه باقی بماند.")
            cur = conn.execute("DELETE FROM asset_level_definitions WHERE level_number = ?", (int(level_number),))
            return cur.rowcount > 0

    @classmethod
    def resolve_level_meta(cls, conn: Any, level_num: int, custom_label: str = "") -> tuple[str, str]:
        row = conn.execute(
            "SELECT name_fa, code_prefix FROM asset_level_definitions WHERE level_number = ?",
            (level_num,),
        ).fetchone()
        if row:
            label = str(custom_label or "").strip() or str(row["name_fa"])
            prefix = str(row["code_prefix"] or f"L{level_num}")
            return label, prefix
        fallback_prefix = f"L{level_num}"
        fallback_label = str(custom_label or "").strip() or f"سطح {level_num}"
        return fallback_label, fallback_prefix

    # ---------------- Equipment Types ----------------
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

    # ---------------- Asset Tree CRUD ----------------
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
                       (SELECT COUNT(*)
                        FROM asset_responsibilities ar
                        JOIN personnel p ON p.id = ar.personnel_id
                        WHERE ar.asset_node_id = a.id AND COALESCE(p.is_developer, 0) = 0) AS assigned_staff_count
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
        raw_pid = payload.get("parent_id")
        if raw_pid in ("", None, 0, "0"):
            parent_id: int | None = None
        else:
            parent_id = int(raw_pid)

        try:
            with get_connection() as conn:
                if not is_unrestricted_user(user):
                    allowed = get_allowed_asset_subtree_ids(user, conn)
                    if allowed is not None and (parent_id is None or parent_id not in allowed):
                        raise PermissionError("شما فقط مجاز به ثبت دارایی در محدوده واحد/تجهیزات خود هستید.")

                if parent_id is not None:
                    parent = conn.execute("SELECT id, level FROM assets_tree WHERE id = ?", (parent_id,)).fetchone()
                    if not parent:
                        raise ValueError("گره والد انتخاب‌شده در پایگاه‌داده یافت نشد.")
                    default_level = int(parent["level"]) + 1
                else:
                    default_level = 1

                raw_level = payload.get("level")
                try:
                    level = max(1, int(raw_level)) if raw_level not in (None, "", 0, "0") else default_level
                except (TypeError, ValueError):
                    level = default_level

                if is_operator_hide_parts(user) and level >= 7:
                    raise PermissionError("کاربران در سطح اپراتور مجاز به ثبت یا مشاهده سطح قطعات نیستند.")

                resolved_label, prefix = cls.resolve_level_meta(conn, level, str(payload.get("level_label") or ""))
                name = str(payload.get("name", "")).strip()
                if not name:
                    raise ValueError("نام دارایی نمی‌تواند خالی باشد.")

                code = str(payload.get("code", "")).strip()
                if not code:
                    code = cls._generate_code(conn, level, prefix)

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

                custom_fields = payload.get("custom_fields")
                if not isinstance(custom_fields, dict):
                    custom_fields = {}

                try:
                    qty_val = float(payload.get("quantity_in_parent") or 1)
                except (TypeError, ValueError):
                    qty_val = 1.0

                try:
                    sort_val = int(payload.get("sort_order") or 0)
                except (TypeError, ValueError):
                    sort_val = 0

                try:
                    cur = conn.execute(
                        """
                        INSERT INTO assets_tree
                        (parent_id, level, level_label, name, code, category, equipment_type, status,
                         manufacturer, model_no, serial_no, quantity_in_parent, unit, specs,
                         linked_forms, custom_fields, sort_order, created_at, updated_at)
                        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'), datetime('now'))
                        """,
                        (
                            parent_id,
                            level,
                            resolved_label,
                            name,
                            code,
                            category,
                            equipment_type,
                            status,
                            str(payload.get("manufacturer") or "").strip(),
                            str(payload.get("model_no") or "").strip(),
                            str(payload.get("serial_no") or "").strip(),
                            qty_val,
                            str(payload.get("unit") or "عدد").strip(),
                            str(payload.get("specs") or "").strip(),
                            json.dumps(linked_forms, ensure_ascii=False),
                            json.dumps(custom_fields, ensure_ascii=False),
                            sort_val,
                        ),
                    )
                except DbIntegrityError as exc:
                    raise ValueError(f"کد فنی «{code}» تکراری است. لطفاً کد یکتا وارد کنید یا فیلد کد را خالی بگذارید تا خودکار تولید شود.") from exc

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
        except Exception as exc:
            log_event(
                "ERROR",
                "assets",
                f"Failed to create asset node: {exc}",
                exc=exc,
                user_id=user.get("id") if user else None,
                params=payload,
            )
            raise

    @classmethod
    def update_node(cls, node_id: int, payload: dict[str, Any], user: dict[str, Any] | None = None) -> dict[str, Any]:
        try:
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

                raw_level = payload.get("level", existing["level"])
                try:
                    new_level = max(1, int(raw_level))
                except (TypeError, ValueError):
                    new_level = int(existing["level"])

                # If level changed via spinner and explicit custom label was not forced, auto-resolve level_label
                explicit_label = str(payload.get("level_label") or "").strip()
                if new_level != int(existing["level"]) and (not explicit_label or explicit_label == existing["level_label"]):
                    resolved_label, _ = cls.resolve_level_meta(conn, new_level, "")
                else:
                    resolved_label, _ = cls.resolve_level_meta(conn, new_level, explicit_label or str(existing["level_label"]))

                code = str(payload.get("code", existing["code"])).strip() or existing["code"]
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

                custom_fields = payload.get("custom_fields")
                if isinstance(custom_fields, dict):
                    custom_fields_json = json.dumps(custom_fields, ensure_ascii=False)
                else:
                    custom_fields_json = existing["custom_fields"] or "{}"

                try:
                    conn.execute(
                        """
                        UPDATE assets_tree
                        SET name = ?,
                            code = ?,
                            level = ?,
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
                            custom_fields = ?,
                            updated_at = datetime('now')
                        WHERE id = ?
                        """,
                        (
                            name,
                            code,
                            new_level,
                            resolved_label,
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
                            custom_fields_json,
                            node_id,
                        ),
                    )
                except DbIntegrityError as exc:
                    raise ValueError(f"کد فنی «{code}» با گره دیگری تداخل دارد.") from exc

                row = conn.execute("SELECT * FROM assets_tree WHERE id = ?", (node_id,)).fetchone()
                return cls._row_to_dict(row)
        except Exception as exc:
            log_event(
                "ERROR",
                "assets",
                f"Failed to update asset node #{node_id}: {exc}",
                exc=exc,
                user_id=user.get("id") if user else None,
                params=payload,
            )
            raise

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
            if hide_parts and (node["level"] >= 7 or "قطعه" in str(node.get("level_label") or "")):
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
    def _generate_code(conn: Any, level: int, prefix: str = "") -> str:
        pfx = prefix or f"L{level}"
        row = conn.execute("SELECT COALESCE(MAX(id), 0) + 1 AS next_id FROM assets_tree").fetchone()
        num = int(row["next_id"])
        for _ in range(100):
            candidate = f"{pfx}-{num:03d}"
            dup = conn.execute("SELECT 1 FROM assets_tree WHERE code = ? LIMIT 1", (candidate,)).fetchone()
            if not dup:
                return candidate
            num += 1
        return f"{pfx}-{num:04d}"
