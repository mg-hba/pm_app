"""
Configurable Shift Types, Numeric Shift Codes (31-33, 41-44, custom),
Global Rotation Sequence Calculator, and Active Leave / Shift-Swap Replacement Resolution.
"""

from __future__ import annotations

import json
from datetime import date, datetime, timedelta
from typing import Any

from .archive_repo import ArchiveRepository
from .connection import get_connection
from .jalali_util import iso_to_jalali_str, normalize_to_iso_date


def _time_to_minutes(hhmm: str) -> int:
    try:
        parts = str(hhmm or "00:00").strip().split(":")
        h = int(parts[0]) % 24
        m = int(parts[1]) % 60
        return h * 60 + m
    except (ValueError, IndexError):
        return 0


def _is_time_in_slot(curr_minutes: int, start_time: str, end_time: str) -> tuple[bool, bool]:
    s = _time_to_minutes(start_time)
    e = _time_to_minutes(end_time)
    if e > s:
        return (s <= curr_minutes < e), False
    return (curr_minutes >= s), (curr_minutes < e)


def _parse_slots(raw: str | list[dict[str, Any]] | None) -> list[dict[str, str]]:
    if isinstance(raw, list):
        items = raw
    else:
        try:
            items = json.loads(raw or "[]")
        except (ValueError, TypeError):
            items = []
    out: list[dict[str, str]] = []
    for idx, sl in enumerate(items):
        if not isinstance(sl, dict):
            continue
        key = str(sl.get("slot_key") or f"slot_{idx + 1}").strip()
        label = str(sl.get("label") or key).strip()
        st = str(sl.get("start_time") or "07:00").strip()
        et = str(sl.get("end_time") or "15:00").strip()
        out.append({"slot_key": key, "label": label, "start_time": st, "end_time": et})
    return out


class ShiftEngine:
    """Manages configurable shift systems, numeric codes, rotation sequences, and leave/swap roster resolution."""

    @staticmethod
    def list_shift_types(conn: Any = None) -> list[dict[str, Any]]:
        def _run(c: Any) -> list[dict[str, Any]]:
            types = [dict(r) for r in c.execute("SELECT * FROM shift_types ORDER BY id ASC").fetchall()]
            codes = [dict(r) for r in c.execute("SELECT * FROM shift_codes ORDER BY code ASC, id ASC").fetchall()]
            entries = [
                dict(r)
                for r in c.execute(
                    "SELECT * FROM shift_rotation_entries ORDER BY shift_type_id ASC, day_index ASC, shift_code_id ASC"
                ).fetchall()
            ]
            codes_by_type: dict[int, list[dict[str, Any]]] = {}
            for sc in codes:
                codes_by_type.setdefault(int(sc["shift_type_id"]), []).append(sc)

            entries_by_type: dict[int, list[dict[str, Any]]] = {}
            for en in entries:
                entries_by_type.setdefault(int(en["shift_type_id"]), []).append(en)

            for st in types:
                sid = int(st["id"])
                st["slots"] = _parse_slots(st.pop("slots_json", None))
                st["codes"] = codes_by_type.get(sid, [])
                st["rotation_entries"] = entries_by_type.get(sid, [])
            return types

        if conn is not None:
            return _run(conn)
        with get_connection() as c:
            return _run(c)

    @staticmethod
    def list_all_shift_codes(conn: Any = None) -> list[dict[str, Any]]:
        def _run(c: Any) -> list[dict[str, Any]]:
            rows = c.execute(
                """
                SELECT sc.*, st.name AS shift_type_name, st.shift_count, st.hours_per_shift, st.cycle_days, st.cycle_start_date
                FROM shift_codes sc
                JOIN shift_types st ON st.id = sc.shift_type_id
                ORDER BY sc.code ASC, sc.id ASC
                """
            ).fetchall()
            return [dict(r) for r in rows]

        if conn is not None:
            return _run(conn)
        with get_connection() as c:
            return _run(c)

    @classmethod
    def save_shift_type(cls, payload: dict[str, Any], actor_user: dict[str, Any] | None = None) -> dict[str, Any]:
        st_id = payload.get("id")
        name = str(payload.get("name") or "").strip()
        if not name:
            raise ValueError("عنوان سیستم شیفت نمی‌تواند خالی باشد.")

        shift_count = max(1, int(payload.get("shift_count") or 3))
        hours_per_shift = max(1.0, float(payload.get("hours_per_shift") or 8))
        cycle_days = max(1, int(payload.get("cycle_days") or shift_count))
        cycle_start_date = normalize_to_iso_date(str(payload.get("cycle_start_date") or date.today().isoformat()).strip())[:10]
        try:
            date.fromisoformat(cycle_start_date)
        except ValueError as exc:
            raise ValueError("فرمت تاریخ شروع چرخه باید معتبر (شمسی یا میلادی) باشد.") from exc

        slots = _parse_slots(payload.get("slots"))
        if not slots:
            if hours_per_shift >= 12:
                slots = [
                    {"slot_key": "day12", "label": "شیفت روزکار", "start_time": "07:00", "end_time": "19:00"},
                    {"slot_key": "night12", "label": "شیفت شب‌کار", "start_time": "19:00", "end_time": "07:00"},
                ]
            else:
                slots = [
                    {"slot_key": "morning", "label": "شیفت صبح", "start_time": "07:00", "end_time": "15:00"},
                    {"slot_key": "afternoon", "label": "شیفت عصر", "start_time": "15:00", "end_time": "23:00"},
                    {"slot_key": "night", "label": "شیفت شب", "start_time": "23:00", "end_time": "07:00"},
                ]

        notes = str(payload.get("notes") or "").strip()
        raw_codes = payload.get("codes") or []
        raw_rotation = payload.get("rotation_entries") or []

        with get_connection() as conn:
            if st_id:
                target_id = int(st_id)
                conn.execute(
                    """
                    UPDATE shift_types
                    SET name = ?, shift_count = ?, hours_per_shift = ?, cycle_days = ?, cycle_start_date = ?, slots_json = ?, notes = ?
                    WHERE id = ?
                    """,
                    (
                        name,
                        shift_count,
                        hours_per_shift,
                        cycle_days,
                        cycle_start_date,
                        json.dumps(slots, ensure_ascii=False),
                        notes,
                        target_id,
                    ),
                )
            else:
                cur = conn.execute(
                    """
                    INSERT INTO shift_types (name, shift_count, hours_per_shift, cycle_days, cycle_start_date, slots_json, notes)
                    VALUES (?, ?, ?, ?, ?, ?, ?)
                    """,
                    (
                        name,
                        shift_count,
                        hours_per_shift,
                        cycle_days,
                        cycle_start_date,
                        json.dumps(slots, ensure_ascii=False),
                        notes,
                    ),
                )
                target_id = int(cur.lastrowid)

            if raw_codes:
                code_str_to_id: dict[str, int] = {}
                keep_code_ids: list[int] = []
                for idx, rc in enumerate(raw_codes):
                    cval = str(rc.get("code") or f"{shift_count}{idx + 1}").strip()
                    clabel = str(rc.get("label") or f"گروه شیفت {cval}").strip()
                    cnotes = str(rc.get("notes") or "").strip()
                    if not cval:
                        continue
                    existing_c = conn.execute("SELECT id, shift_type_id FROM shift_codes WHERE code = ?", (cval,)).fetchone()
                    if existing_c:
                        if int(existing_c["shift_type_id"]) != target_id:
                            raise ValueError(f"کد شیفت «{cval}» قبلاً در سیستم شیفت دیگری ثبت شده است.")
                        cid = int(existing_c["id"])
                        conn.execute("UPDATE shift_codes SET label = ?, notes = ? WHERE id = ?", (clabel, cnotes, cid))
                    else:
                        ccur = conn.execute(
                            "INSERT INTO shift_codes (shift_type_id, code, label, notes) VALUES (?, ?, ?, ?)",
                            (target_id, cval, clabel, cnotes),
                        )
                        cid = int(ccur.lastrowid)
                    code_str_to_id[cval] = cid
                    keep_code_ids.append(cid)

                if keep_code_ids:
                    placeholders = ",".join("?" for _ in keep_code_ids)
                    conn.execute(
                        f"DELETE FROM shift_codes WHERE shift_type_id = ? AND id NOT IN ({placeholders})",
                        [target_id] + keep_code_ids,
                    )
            else:
                existing_codes = conn.execute("SELECT id, code FROM shift_codes WHERE shift_type_id = ?", (target_id,)).fetchall()
                if existing_codes:
                    code_str_to_id = {str(r["code"]): int(r["id"]) for r in existing_codes}
                else:
                    code_str_to_id = {}
                    for idx in range(shift_count):
                        cval = f"{shift_count}{idx + 1}"
                        ccur = conn.execute(
                            "INSERT INTO shift_codes (shift_type_id, code, label, notes) VALUES (?, ?, ?, ?)",
                            (target_id, cval, f"گروه شیفت {cval}", name),
                        )
                        code_str_to_id[cval] = int(ccur.lastrowid)

            conn.execute("DELETE FROM shift_rotation_entries WHERE shift_type_id = ?", (target_id,))
            slot_keys = [s["slot_key"] for s in slots]
            if raw_rotation:
                for entry in raw_rotation:
                    day_idx = int(entry.get("day_index") or 0)
                    if day_idx < 0 or day_idx >= cycle_days:
                        continue
                    cid = entry.get("shift_code_id")
                    if cid:
                        cid_int = int(cid)
                    else:
                        cstr = str(entry.get("code") or "").strip()
                        if cstr not in code_str_to_id:
                            continue
                        cid_int = code_str_to_id[cstr]
                    skey = str(entry.get("slot_key") or "OFF").strip()
                    if skey != "OFF" and skey not in slot_keys:
                        skey = "OFF"
                    conn.execute(
                        """
                        INSERT OR REPLACE INTO shift_rotation_entries (shift_type_id, day_index, shift_code_id, slot_key)
                        VALUES (?, ?, ?, ?)
                        """,
                        (target_id, day_idx, cid_int, skey),
                    )
            else:
                ordered_cids = list(code_str_to_id.values())
                for day_idx in range(cycle_days):
                    for c_idx, cid_int in enumerate(ordered_cids):
                        pos = (c_idx + day_idx) % max(len(ordered_cids), len(slot_keys))
                        skey = slot_keys[pos] if pos < len(slot_keys) else "OFF"
                        conn.execute(
                            """
                            INSERT INTO shift_rotation_entries (shift_type_id, day_index, shift_code_id, slot_key)
                            VALUES (?, ?, ?, ?)
                            """,
                            (target_id, day_idx, cid_int, skey),
                        )

            all_types = cls.list_shift_types(conn)
            ArchiveRepository.record_archive(
                conn,
                category="shifts",
                action_type="edited" if st_id else "created",
                entity_type="shift_type",
                entity_id=target_id,
                doc_number=f"SHT-{target_id}",
                title=f"الگوی شیفت: {name}",
                summary=f"{'ویرایش' if st_id else 'تعریف'} برنامه نوبت‌کاری «{name}» ({shift_count} شیفت، {hours_per_shift} ساعت)",
                actor_user=actor_user,
                channel="form_edit" if st_id else "form_create",
                details={"name": name, "shift_count": shift_count, "cycle_days": cycle_days},
            )
            for item in all_types:
                if int(item["id"]) == target_id:
                    return item
            raise ValueError("خطا در ذخیره سیستم شیفت.")

    @staticmethod
    def delete_shift_type(st_id: int, actor_user: dict[str, Any] | None = None) -> bool:
        with get_connection() as conn:
            row = conn.execute("SELECT name FROM shift_types WHERE id = ?", (st_id,)).fetchone()
            cur = conn.execute("DELETE FROM shift_types WHERE id = ?", (st_id,))
            deleted = cur.rowcount > 0
            if deleted and row:
                ArchiveRepository.record_archive(
                    conn,
                    category="shifts",
                    action_type="deleted",
                    entity_type="shift_type",
                    entity_id=int(st_id),
                    doc_number=f"SHT-{st_id}",
                    title=f"حذف الگوی شیفت: {row['name']}",
                    summary=f"الگوی شیفت «{row['name']}» حذف شد.",
                    actor_user=actor_user,
                    channel="form_edit",
                )
            return deleted

    @classmethod
    def get_active_shift_code_ids_at(cls, dt: datetime, conn: Any) -> dict[int, dict[str, Any]]:
        shift_types = cls.list_shift_types(conn)
        curr_date = dt.date()
        prev_date = curr_date - timedelta(days=1)
        curr_min = dt.hour * 60 + dt.minute

        active: dict[int, dict[str, Any]] = {}
        for st in shift_types:
            try:
                start_d = date.fromisoformat(str(st["cycle_start_date"])[:10])
            except ValueError:
                continue
            cycle_days = max(1, int(st["cycle_days"]))
            today_idx = (curr_date - start_d).days % cycle_days
            yest_idx = (prev_date - start_d).days % cycle_days

            slots_by_key = {s["slot_key"]: s for s in st["slots"]}
            codes_by_id = {int(c["id"]): c for c in st["codes"]}

            for en in st["rotation_entries"]:
                skey = en["slot_key"]
                if skey == "OFF" or skey not in slots_by_key:
                    continue
                slot = slots_by_key[skey]
                same_day, prev_tail = _is_time_in_slot(curr_min, slot["start_time"], slot["end_time"])
                day_i = int(en["day_index"])
                matched = (day_i == today_idx and same_day) or (day_i == yest_idx and prev_tail)
                if matched:
                    cid = int(en["shift_code_id"])
                    cinfo = codes_by_id.get(cid, {})
                    active[cid] = {
                        "shift_code_id": cid,
                        "code": cinfo.get("code", ""),
                        "shift_type_name": st["name"],
                        "slot_key": skey,
                        "slot_label": slot["label"],
                        "start_time": slot["start_time"],
                        "end_time": slot["end_time"],
                    }
        return active

    @staticmethod
    def get_leave_overrides_for_date(d_str: str, conn: Any) -> dict[int, dict[str, Any]]:
        """Return {absent_personnel_id: {request_type, replacement_personnel_id, replacement_name, reason}} for `d_str`."""
        rows = conn.execute(
            """
            SELECT ls.*,
                   (rep.first_name || ' ' || rep.last_name) AS replacement_name,
                   rep.personnel_code AS replacement_code
            FROM personnel_leave_swaps ls
            LEFT JOIN personnel rep ON rep.id = ls.replacement_personnel_id
            WHERE ls.status = 'approved'
              AND ls.start_date <= ?
              AND ls.end_date >= ?
              AND COALESCE(rep.is_developer, 0) = 0
            ORDER BY ls.id DESC
            """,
            (d_str, d_str),
        ).fetchall()
        out: dict[int, dict[str, Any]] = {}
        for r in rows:
            pid = int(r["personnel_id"])
            if pid not in out:
                out[pid] = {
                    "request_type": r["request_type"],
                    "replacement_personnel_id": int(r["replacement_personnel_id"]) if r["replacement_personnel_id"] else None,
                    "replacement_name": str(r["replacement_name"] or "").strip(),
                    "replacement_code": str(r["replacement_code"] or "").strip(),
                    "reason": str(r["reason"] or "").strip(),
                }
        return out

    @classmethod
    def calculate_roster(
        cls,
        start_date_str: str | None = None,
        time_str: str | None = None,
        days_ahead: int = 7,
        org_unit_id: int | None = None,
        allowed_asset_ids: set[int] | None = None,
    ) -> dict[str, Any]:
        now = datetime.now()
        try:
            norm_start = normalize_to_iso_date(start_date_str) if start_date_str else ""
            base_date = date.fromisoformat(norm_start[:10]) if norm_start else now.date()
        except ValueError:
            base_date = now.date()

        check_time = (time_str or now.strftime("%H:%M"))[:5]
        try:
            hh, mm = [int(x) for x in check_time.split(":")]
            check_dt = datetime(base_date.year, base_date.month, base_date.day, hh % 24, mm % 60)
        except (ValueError, IndexError):
            check_dt = now
            check_time = now.strftime("%H:%M")

        days_count = max(1, min(31, int(days_ahead or 7)))

        with get_connection() as conn:
            shift_types = cls.list_shift_types(conn)
            active_now_map = cls.get_active_shift_code_ids_at(check_dt, conn)
            today_leaves = cls.get_leave_overrides_for_date(base_date.isoformat(), conn)

            staff_rows = conn.execute(
                """
                SELECT p.id, p.first_name, p.last_name, p.personnel_code, p.shift_code_id, p.org_unit_id,
                       p.discipline_scope, p.responsibilities,
                       r.title AS role_title,
                       ou.name AS org_unit_name,
                       sc.code AS shift_code
                FROM personnel p
                LEFT JOIN org_roles r ON r.id = p.role_id
                LEFT JOIN org_units ou ON ou.id = p.org_unit_id
                LEFT JOIN shift_codes sc ON sc.id = p.shift_code_id
                WHERE p.is_active = 1
                  AND COALESCE(p.approval_status, 'approved') = 'approved'
                  AND COALESCE(p.is_developer, 0) = 0
                ORDER BY p.id ASC
                """
            ).fetchall()

            leaves_by_day: dict[str, dict[int, dict[str, Any]]] = {}
            for offset in range(days_count):
                ds = (base_date + timedelta(days=offset)).isoformat()
                leaves_by_day[ds] = cls.get_leave_overrides_for_date(ds, conn)

        staff_by_id: dict[int, dict[str, Any]] = {}
        staff_by_code_id: dict[int, list[dict[str, Any]]] = {}
        on_duty_now_staff: list[dict[str, Any]] = []

        for r in staff_rows:
            pid = int(r["id"])
            summary_base = {
                "id": pid,
                "full_name": f"{r['first_name']} {r['last_name']}".strip(),
                "personnel_code": r["personnel_code"],
                "role_title": r["role_title"] or "",
                "org_unit_id": r["org_unit_id"],
                "org_unit_name": r["org_unit_name"] or "",
                "discipline_scope": r["discipline_scope"] or "همه",
                "shift_code": r["shift_code"] or "",
            }
            staff_by_id[pid] = summary_base

            if org_unit_id is not None and r["org_unit_id"] != org_unit_id:
                continue
            scid = r["shift_code_id"]
            if not scid:
                continue
            scid_int = int(scid)
            staff_by_code_id.setdefault(scid_int, []).append(summary_base)
            if scid_int in active_now_map:
                lv = today_leaves.get(pid)
                if lv:
                    if lv.get("replacement_personnel_id"):
                        rep_info = staff_by_id.get(lv["replacement_personnel_id"], {})
                        on_duty_now_staff.append({
                            **summary_base,
                            **active_now_map[scid_int],
                            "id": lv["replacement_personnel_id"],
                            "full_name": lv["replacement_name"] or rep_info.get("full_name", ""),
                            "personnel_code": lv["replacement_code"] or rep_info.get("personnel_code", ""),
                            "replaced_for_name": summary_base["full_name"],
                            "leave_type": lv["request_type"],
                        })
                else:
                    on_duty_now_staff.append({**summary_base, **active_now_map[scid_int]})

        calendar_days: list[dict[str, Any]] = []
        for offset in range(days_count):
            d = base_date + timedelta(days=offset)
            d_str = d.isoformat()
            day_leaves = leaves_by_day.get(d_str, {})
            type_schedules: list[dict[str, Any]] = []
            for st in shift_types:
                try:
                    start_d = date.fromisoformat(str(st["cycle_start_date"])[:10])
                except ValueError:
                    start_d = base_date
                cycle_days = max(1, int(st["cycle_days"]))
                day_idx = (d - start_d).days % cycle_days

                codes_by_id = {int(c["id"]): c for c in st["codes"]}
                slot_assignments: dict[str, list[dict[str, Any]]] = {s["slot_key"]: [] for s in st["slots"]}
                slot_assignments["OFF"] = []

                for en in st["rotation_entries"]:
                    if int(en["day_index"]) != day_idx:
                        continue
                    cid = int(en["shift_code_id"])
                    cinfo = codes_by_id.get(cid)
                    if not cinfo:
                        continue
                    skey = en["slot_key"] if en["slot_key"] in slot_assignments else "OFF"
                    resolved_people = []
                    for ps in staff_by_code_id.get(cid, []):
                        lv = day_leaves.get(int(ps["id"]))
                        if lv:
                            resolved_people.append({
                                **ps,
                                "on_leave": True,
                                "leave_type": lv["request_type"],
                                "replacement_personnel_id": lv.get("replacement_personnel_id"),
                                "replacement_name": lv.get("replacement_name", ""),
                            })
                        else:
                            resolved_people.append(ps)

                    slot_assignments[skey].append({
                        "shift_code_id": cid,
                        "code": cinfo["code"],
                        "label": cinfo["label"],
                        "personnel": resolved_people,
                    })

                slots_detail = []
                for s in st["slots"]:
                    slots_detail.append({
                        "slot_key": s["slot_key"],
                        "label": s["label"],
                        "start_time": s["start_time"],
                        "end_time": s["end_time"],
                        "assigned_codes": slot_assignments.get(s["slot_key"], []),
                    })

                type_schedules.append({
                    "shift_type_id": st["id"],
                    "shift_type_name": st["name"],
                    "cycle_day_number": day_idx + 1,
                    "cycle_days": cycle_days,
                    "slots": slots_detail,
                    "off_codes": slot_assignments["OFF"],
                })

            calendar_days.append({
                "date": d_str,
                "date_jalali": iso_to_jalali_str(d_str),
                "weekday": ["دوشنبه", "سه‌شنبه", "چهارشنبه", "پنج‌شنبه", "جمعه", "شنبه", "یکشنبه"][d.weekday()],
                "shift_types": type_schedules,
            })

        return {
            "reference_date": base_date.isoformat(),
            "reference_date_jalali": iso_to_jalali_str(base_date.isoformat()),
            "reference_time": check_time,
            "days_ahead": days_count,
            "on_duty_now": on_duty_now_staff,
            "calendar": calendar_days,
        }
