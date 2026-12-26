"""
Server-side access scoping, operator parts restriction, subordinate hierarchy resolution,
and upper-manager escalation lookup.
"""

from __future__ import annotations

import json
import sqlite3
from typing import Any


def is_unrestricted_user(user: dict[str, Any] | None) -> bool:
    if not user:
        return True
    if user.get("is_developer"):
        return True
    perms = user.get("permissions") or {}
    return bool(perms.get("is_admin"))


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
    if is_unrestricted_user(user):
        return False
    assert user is not None
    if bool(user.get("hide_parts_detail")):
        return True
    role_title = str(user.get("role_title") or "").strip()
    return role_title == "اپراتور"


def parse_scoped_asset_ids(raw: Any) -> list[int]:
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


def get_allowed_asset_subtree_ids(
    user: dict[str, Any] | None,
    conn: sqlite3.Connection,
    all_nodes: list[dict[str, Any]] | None = None,
) -> set[int] | None:
    """
    Returns None if user has plant-wide asset visibility, or a set of allowed asset_node IDs
    expanded downward from user.scoped_asset_ids (or asset_responsibilities fallback).
    """
    if is_unrestricted_user(user):
        return None
    assert user is not None

    if all_nodes is None:
        all_nodes = [dict(r) for r in conn.execute("SELECT id, parent_id, level, level_label, category FROM assets_tree").fetchall()]

    scoped_roots = parse_scoped_asset_ids(user.get("scoped_asset_ids"))
    if not scoped_roots:
        resp_rows = conn.execute(
            "SELECT DISTINCT asset_node_id FROM asset_responsibilities WHERE personnel_id = ?",
            (int(user["id"]),),
        ).fetchall()
        scoped_roots = [int(r["asset_node_id"]) for r in resp_rows]

    if not scoped_roots:
        return None

    return expand_asset_subtree_ids(scoped_roots, all_nodes)


def filter_asset_nodes_for_user(
    all_nodes: list[dict[str, Any]],
    user: dict[str, Any] | None,
    conn: sqlite3.Connection,
) -> list[dict[str, Any]]:
    """
    Apply strict asset-subtree, discipline-scope, and operator hide-parts filtering.
    """
    if is_unrestricted_user(user):
        return all_nodes

    hide_parts = is_operator_hide_parts(user)
    allowed_subtree = get_allowed_asset_subtree_ids(user, conn, all_nodes)
    allowed_disciplines = parse_user_disciplines(user)

    by_id = {int(n["id"]): n for n in all_nodes}

    # Step 1: Asset subtree & operator hide_parts filter
    scoped: list[dict[str, Any]] = []
    for n in all_nodes:
        nid = int(n["id"])
        if allowed_subtree is not None and nid not in allowed_subtree:
            continue
        if hide_parts and (int(n.get("level") or 1) >= 6 or "قطعه" in str(n.get("level_label") or "") or "قطعات" in str(n.get("level_label") or "")):
            continue
        scoped.append(n)

    if allowed_disciplines is None:
        return scoped

    # Step 2: Discipline filter (keep matching nodes + their scoped ancestors so the tree stays connected)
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
    conn: sqlite3.Connection,
    asset_id_field: str = "asset_node_id",
    discipline_field: str | None = None,
    disciplines_list_field: str | None = None,
    is_parts_table: bool = False,
) -> list[dict[str, Any]]:
    if is_unrestricted_user(user):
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


def get_subordinate_person_ids(user: dict[str, Any] | None, conn: sqlite3.Connection) -> set[int] | None:
    """
    Returns None if user is developer/admin (can view all work reports),
    otherwise returns set of user's own ID plus all direct/indirect subordinates
    via supervisor_id chain, org_unit subtree rank, and asset hierarchy rank.
    """
    if is_unrestricted_user(user):
        return None
    assert user is not None
    my_id = int(user["id"])
    my_rank = int(user.get("role_rank") or 99)
    my_unit_id = user.get("org_unit_id")

    all_people = [
        dict(r)
        for r in conn.execute(
            """
            SELECT p.id, p.supervisor_id, p.org_unit_id, COALESCE(r.hierarchy_rank, 99) AS role_rank
            FROM personnel p
            LEFT JOIN org_roles r ON r.id = p.role_id
            """
        ).fetchall()
    ]

    result: set[int] = {my_id}

    # 1) Recursive supervisor_id tree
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

    # 2) Org-unit subtree lower-rank subordinates
    if my_rank <= 5:
        all_units = [dict(r) for r in conn.execute("SELECT id, parent_id FROM org_units").fetchall()]
        unit_children: dict[int | None, list[int]] = {}
        for u in all_units:
            unit_children.setdefault(u.get("parent_id"), []).append(int(u["id"]))

        if my_rank == 1 and my_unit_id is None:
            desc_units = {int(u["id"]) for u in all_units}
        elif my_unit_id is not None:
            desc_units = set()
            ustack = [int(my_unit_id)]
            while ustack:
                uid = ustack.pop()
                if uid in desc_units:
                    continue
                desc_units.add(uid)
                for ch in unit_children.get(uid, []):
                    ustack.append(ch)
        else:
            desc_units = set()

        for p in all_people:
            pid = int(p["id"])
            prank = int(p["role_rank"])
            p_unit = p.get("org_unit_id")
            if prank > my_rank and (
                (my_rank == 1)
                or (p_unit is not None and int(p_unit) in desc_units)
            ):
                result.add(pid)

    return result


def get_upper_manager_ids(tagged_person_ids: list[int], conn: sqlite3.Connection) -> list[int]:
    """
    Given a list of tagged technician IDs, find ALL upper managers:
      - Recursive supervisor_id chain for each tagged technician
      - All higher-rank managers (role_rank < tech_rank) in the technician's org_unit
        and all ancestor org_units up to the plant/company root.
    """
    if not tagged_person_ids:
        return []

    people_rows = conn.execute(
        """
        SELECT p.id, p.supervisor_id, p.org_unit_id, p.is_active,
               COALESCE(p.approval_status, 'approved') AS approval_status,
               COALESCE(r.hierarchy_rank, 99) AS role_rank
        FROM personnel p
        LEFT JOIN org_roles r ON r.id = p.role_id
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

        # 1) Direct & recursive supervisor chain
        sup = tech.get("supervisor_id")
        guard = 0
        while sup and int(sup) in by_id and guard < 20:
            sid = int(sup)
            sup_row = by_id[sid]
            if int(sup_row["is_active"] or 0) == 1 and sup_row["approval_status"] == "approved":
                manager_ids.add(sid)
            sup = sup_row.get("supervisor_id")
            guard += 1

        # 2) Ancestor org units + lower rank numbers (higher authority)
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
