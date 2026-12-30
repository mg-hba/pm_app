"""
Server-side access scoping, granular per-module CRUD+/export/import/approve checks,
operator parts restriction, strict subordinate hierarchy & org-unit isolation,
asset subtree resolution, and upper-manager escalation lookup.
Never exposes or tags stealth Developer accounts (is_developer = 1).
"""

from __future__ import annotations

import json
from typing import Any


def is_unrestricted_user(user: dict[str, Any] | None) -> bool:
    if not user:
        return False
    if user.get("is_developer"):
        return True
    perms = user.get("permissions") or {}
    return bool(perms.get("is_admin"))


def user_can(user: dict[str, Any] | None, module_key: str, action: str = "view") -> bool:
    """
    Granular permission check supporting actions:
      view, create, edit, delete, export, import, approve
    Strict Invisible App policy: unauthorized modules & actions return False.
    """
    if not user:
        return False
    if user.get("is_developer"):
        return True
    if module_key == "developer":
        return False

    eff = user.get("effective_permissions") or {}
    if module_key in eff and isinstance(eff[module_key], dict):
        return bool(eff[module_key].get(action, False))

    perms = user.get("permissions") or {}
    modules = perms.get("modules") or []
    if perms.get("is_admin"):
        return True
    if module_key not in modules:
        return False
    if action == "view":
        return True
    if action in ("create", "edit"):
        return bool(perms.get("can_edit", False))
    if action == "delete":
        return bool(perms.get("can_delete", False))
    if action == "approve":
        rank = user.get("role_rank")
        try:
            return rank is not None and int(rank) in (1, 2)
        except (TypeError, ValueError):
            return False
    return False


def parse_user_disciplines(user: dict[str, Any] | None) -> set[str] | None:
    if is_unrestricted_user(user):
        return None
    raw = str((user or {}).get("discipline_scope") or "همه").strip()
    if not raw or raw == "همه" or raw == "all":
        return None
    items = [part.strip() for part in raw.replace("،", ",").split(",") if part.strip()]
    if not items or "همه" in items:
        return None
    return set(items)


def is_operator_hide_parts(user: dict[str, Any] | None) -> bool:
    if not user or is_unrestricted_user(user):
        return False
    if bool(user.get("hide_parts_detail")):
        return True
    role_title = str(user.get("role_title") or "").strip()
    return role_title == "اپراتور"


def parse_id_list(raw: Any) -> list[int]:
    if isinstance(raw, list):
        items = raw
    else:
        try:
            items = json.loads(raw or "[]")
        except (ValueError, TypeError):
            items = []
    out: list[int] = []
    for x in items:
        try:
            val = int(x)
            if val > 0 and val not in out:
                out.append(val)
        except (TypeError, ValueError):
            continue
    return out


def parse_scoped_asset_ids(raw: Any) -> list[int]:
    return parse_id_list(raw)


def parse_scoped_unit_ids(raw: Any) -> list[int]:
    return parse_id_list(raw)


def expand_asset_subtree_ids(root_ids: list[int], all_nodes: list[dict[str, Any]]) -> set[int]:
    children_map: dict[int | None, list[int]] = {}
    for n in all_nodes:
        children_map.setdefault(n.get("parent_id"), []).append(int(n["id"]))
    seen: set[int] = set()
    stack = list(root_ids)
    while stack:
        cid = stack.pop()
        if cid in seen:
            continue
        seen.add(cid)
        for ch in children_map.get(cid, []):
            if ch not in seen:
                stack.append(ch)
    return seen


def get_allowed_org_unit_ids(user: dict[str, Any] | None, conn: Any) -> set[int] | None:
    """
    Returns None for unrestricted users (developer / is_admin),
    or the set of org_unit IDs strictly under user's own unit(s) & explicitly granted scoped_org_unit_ids.
    """
    if not user or is_unrestricted_user(user):
        return None

    my_rank = int(user.get("role_rank") or 99)
    my_unit_id = user.get("org_unit_id")
    explicit_units = parse_scoped_unit_ids(user.get("scoped_org_unit_ids"))

    all_units = [dict(r) for r in conn.execute("SELECT id, parent_id, code FROM org_units").fetchall()]
    if my_rank == 1 and my_unit_id is None and not explicit_units:
        return None

    seed_units: list[int] = list(explicit_units)
    if my_unit_id not in (None, "", 0, "0"):
        uid_int = int(my_unit_id)
        if uid_int not in seed_units:
            seed_units.append(uid_int)

    if not seed_units:
        return set()

    children_map: dict[int | None, list[int]] = {}
    for u in all_units:
        children_map.setdefault(u.get("parent_id"), []).append(int(u["id"]))

    seen: set[int] = set()
    stack = list(seed_units)
    while stack:
        uid = stack.pop()
        if uid in seen:
            continue
        seen.add(uid)
        for ch in children_map.get(uid, []):
            if ch not in seen:
                stack.append(ch)
    return seen


def get_subordinate_person_ids(user: dict[str, Any] | None, conn: Any) -> set[int] | None:
    """
    Strictly collects personnel visible/manageable by `user`:
      - Self (`user.id`)
      - Direct and indirect subordinates via `supervisor_id`
      - Personnel inside user's allowed org_unit subtree strictly BELOW user's hierarchy rank (`role_rank > my_rank`)
    Never includes upper managers or peer/other-organization personnel.
    """
    if not user or is_unrestricted_user(user):
        return None
    my_id = int(user["id"])
    my_rank = int(user.get("role_rank") or 99)

    all_people = [
        dict(r)
        for r in conn.execute(
            """
            SELECT p.id, p.supervisor_id, p.org_unit_id, COALESCE(r.hierarchy_rank, 99) AS role_rank
            FROM personnel p
            LEFT JOIN org_roles r ON r.id = p.role_id
            WHERE COALESCE(p.is_developer, 0) = 0
            """
        ).fetchall()
    ]

    result: set[int] = {my_id}
    children_sup: dict[int, list[int]] = {}
    for p in all_people:
        if p.get("supervisor_id"):
            children_sup.setdefault(int(p["supervisor_id"]), []).append(int(p["id"]))
    stack = [my_id]
    while stack:
        curr = stack.pop()
        for sub_id in children_sup.get(curr, []):
            if sub_id not in result:
                result.add(sub_id)
                stack.append(sub_id)

    allowed_units = get_allowed_org_unit_ids(user, conn)
    for p in all_people:
        pid = int(p["id"])
        prank = int(p["role_rank"])
        p_unit = p.get("org_unit_id")
        if prank <= my_rank:
            continue
        if allowed_units is None:
            result.add(pid)
        elif p_unit is not None and int(p_unit) in allowed_units:
            result.add(pid)

    return result


def can_manage_person(actor_user: dict[str, Any] | None, target_person_id: int, conn: Any) -> bool:
    if not actor_user:
        return False
    row = conn.execute("SELECT id, is_developer FROM personnel WHERE id = ?", (int(target_person_id),)).fetchone()
    if not row:
        return False
    if int(row["is_developer"] or 0) == 1:
        return bool(actor_user.get("is_developer"))
    if is_unrestricted_user(actor_user):
        return True
    sub_ids = get_subordinate_person_ids(actor_user, conn)
    if sub_ids is None:
        return True
    return int(target_person_id) in sub_ids


def get_allowed_asset_subtree_ids(
    user: dict[str, Any] | None,
    conn: Any,
    all_nodes: list[dict[str, Any]] | None = None,
) -> set[int] | None:
    """
    Returns None if user has plant-wide asset visibility, or a set of allowed asset_node IDs
    expanded downward from:
      1) user.scoped_asset_ids (if explicitly configured), OR
      2) user's own + direct subordinates' asset_responsibilities / scoped_asset_ids.
    If a restricted non-admin user has zero scoped/responsible assets, returns empty set `set()`
    so unrelated factory equipment never leaks.
    """
    if not user or is_unrestricted_user(user):
        return None

    if all_nodes is None:
        all_nodes = [dict(r) for r in conn.execute("SELECT id, parent_id, level, level_label, category FROM assets_tree").fetchall()]

    scoped_roots = parse_scoped_asset_ids(user.get("scoped_asset_ids"))
    if not scoped_roots:
        sub_ids = get_subordinate_person_ids(user, conn)
        person_ids = sorted(sub_ids) if sub_ids is not None else [int(user["id"])]
        if person_ids:
            ph = ",".join("?" for _ in person_ids)
            resp_rows = conn.execute(
                f"SELECT DISTINCT asset_node_id FROM asset_responsibilities WHERE personnel_id IN ({ph})",
                person_ids,
            ).fetchall()
            scoped_roots = [int(r["asset_node_id"]) for r in resp_rows]

            if not scoped_roots:
                p_scoped_rows = conn.execute(
                    f"SELECT scoped_asset_ids FROM personnel WHERE id IN ({ph})",
                    person_ids,
                ).fetchall()
                for pr in p_scoped_rows:
                    for aid in parse_scoped_asset_ids(pr["scoped_asset_ids"]):
                        if aid not in scoped_roots:
                            scoped_roots.append(aid)

    if not scoped_roots:
        my_rank = int(user.get("role_rank") or 99)
        if my_rank == 1 and user.get("org_unit_id") is None and not parse_scoped_unit_ids(user.get("scoped_org_unit_ids")):
            return None
        return set()

    return expand_asset_subtree_ids(scoped_roots, all_nodes)


def filter_asset_nodes_for_user(
    all_nodes: list[dict[str, Any]],
    user: dict[str, Any] | None,
    conn: Any,
) -> list[dict[str, Any]]:
    if not user or is_unrestricted_user(user):
        return all_nodes

    hide_parts = is_operator_hide_parts(user)
    allowed_subtree = get_allowed_asset_subtree_ids(user, conn, all_nodes)
    allowed_disciplines = parse_user_disciplines(user)

    by_id = {int(n["id"]): n for n in all_nodes}

    scoped: list[dict[str, Any]] = []
    for n in all_nodes:
        nid = int(n["id"])
        if allowed_subtree is not None and nid not in allowed_subtree:
            continue
        if hide_parts and (
            int(n.get("level") or 1) >= 7
            or "قطعه" in str(n.get("level_label") or "")
            or "قطعات" in str(n.get("level_label") or "")
        ):
            continue
        scoped.append(n)

    if allowed_disciplines is None:
        return scoped

    scoped_ids = {int(n["id"]) for n in scoped}
    keep_ids: set[int] = set()
    for n in scoped:
        if str(n.get("category") or "") in allowed_disciplines:
            curr: dict[str, Any] | None = n
            guard = 0
            while curr is not None and guard < 40:
                cid = int(curr["id"])
                if cid in scoped_ids:
                    keep_ids.add(cid)
                pid = curr.get("parent_id")
                curr = by_id.get(int(pid)) if pid else None
                guard += 1

    return [n for n in scoped if int(n["id"]) in keep_ids]


def filter_records_by_scope(
    records: list[dict[str, Any]],
    user: dict[str, Any] | None,
    conn: Any,
    asset_id_field: str = "asset_node_id",
    discipline_field: str | None = None,
    disciplines_list_field: str | None = None,
    is_parts_table: bool = False,
) -> list[dict[str, Any]]:
    if not user or is_unrestricted_user(user):
        return records

    if is_parts_table and is_operator_hide_parts(user):
        return []

    allowed_subtree = get_allowed_asset_subtree_ids(user, conn)
    allowed_disciplines = parse_user_disciplines(user)

    out: list[dict[str, Any]] = []
    for rec in records:
        aid = rec.get(asset_id_field)
        if allowed_subtree is not None:
            if aid is None or int(aid) not in allowed_subtree:
                continue

        if allowed_disciplines is not None:
            matched = False
            if disciplines_list_field and isinstance(rec.get(disciplines_list_field), list):
                rec_discs = {str(d).strip() for d in rec[disciplines_list_field] if str(d).strip()}
                if rec_discs & allowed_disciplines:
                    matched = True
            elif discipline_field:
                val = str(rec.get(discipline_field) or "").strip()
                if not val or val == "عمومی" or val in allowed_disciplines:
                    matched = True
            else:
                matched = True
            if not matched:
                continue

        out.append(rec)
    return out


def get_upper_manager_ids(tagged_person_ids: list[int], conn: Any) -> list[int]:
    """
    Find ALL upper managers for tagged technicians (never includes stealth Developer account).
    """
    if not tagged_person_ids:
        return []

    people_rows = conn.execute(
        """
        SELECT p.id, p.supervisor_id, p.org_unit_id, p.is_active,
               COALESCE(p.approval_status, 'approved') AS approval_status,
               COALESCE(p.is_developer, 0) AS is_developer,
               COALESCE(r.hierarchy_rank, 99) AS role_rank
        FROM personnel p
        LEFT JOIN org_roles r ON r.id = p.role_id
        WHERE COALESCE(p.is_developer, 0) = 0
        """
    ).fetchall()
    by_id = {int(r["id"]): dict(r) for r in people_rows}

    unit_rows = conn.execute("SELECT id, parent_id FROM org_units").fetchall()
    unit_parent = {int(u["id"]): u["parent_id"] for u in unit_rows}

    tagged_set = {int(x) for x in tagged_person_ids}
    manager_ids: set[int] = set()

    for tid in tagged_set:
        tech = by_id.get(tid)
        if not tech:
            continue

        sup = tech.get("supervisor_id")
        guard = 0
        while sup and int(sup) in by_id and guard < 20:
            sid = int(sup)
            sup_row = by_id[sid]
            if int(sup_row["is_active"] or 0) == 1 and sup_row["approval_status"] == "approved":
                manager_ids.add(sid)
            sup = sup_row.get("supervisor_id")
            guard += 1

        tech_rank = int(tech["role_rank"])
        ancestor_units: set[int] = set()
        curr_u = tech.get("org_unit_id")
        uguard = 0
        while curr_u and int(curr_u) in unit_parent and uguard < 20:
            uid = int(curr_u)
            ancestor_units.add(uid)
            curr_u = unit_parent[uid]
            uguard += 1

        for pid, prow in by_id.items():
            if pid == tid:
                continue
            if int(prow["is_active"] or 0) != 1 or prow["approval_status"] != "approved":
                continue
            prank = int(prow["role_rank"])
            if prank >= tech_rank:
                continue
            p_unit = prow.get("org_unit_id")
            if prank <= 2 and p_unit is None:
                manager_ids.add(pid)
            elif p_unit is not None and int(p_unit) in ancestor_units:
                manager_ids.add(pid)

    return sorted(manager_ids - tagged_set)
