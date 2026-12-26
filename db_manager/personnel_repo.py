"""
Repository for Organizational Tree (org_units), Hierarchy Roles, Shifts & Shift Codes, Personnel,
Registration Approval Workflow with Scoped Access (Asset Subtree / Discipline / Operator Parts Mode),
Asset Responsibility Inheritance, Password Hashing (scrypt), and Persistent Session Control.
"""

from __future__ import annotations

import hashlib
import hmac
import http.cookies
import json
import os
import secrets
import sqlite3
from datetime import datetime, timedelta
from typing import Any

from config import ALL_PERMISSION_MODULES, SESSION_DAYS_DEFAULT, SESSION_DAYS_REMEMBER
from .connection import get_connection
from .scope_helper import parse_scoped_asset_ids


DEFAULT_PERMISSIONS: dict[str, Any] = {
    "modules": [m["key"] for m in ALL_PERMISSION_MODULES if m["key"] != "personnel_org"],
    "can_edit": True,
    "can_delete": False,
    "is_admin": False,
}

PENDING_DEFAULT_PERMISSIONS: dict[str, Any] = {
    "modules": ["main", "guide", "versions_changelog"],
    "can_edit": False,
    "can_delete": False,
    "is_admin": False,
}

ADMIN_PERMISSIONS: dict[str, Any] = {
    "modules": [m["key"] for m in ALL_PERMISSION_MODULES],
    "can_edit": True,
    "can_delete": True,
    "is_admin": True,
}

SESSION_COOKIE_NAME = "pm_session"


def hash_password(password: str) -> str:
    salt = os.urandom(16)
    dk = hashlib.scrypt(password.encode("utf-8"), salt=salt, n=16384, r=8, p=1, dklen=32)
    return f"scrypt${salt.hex()}${dk.hex()}"


def verify_password(password: str, stored_hash: str | None) -> bool:
    if not stored_hash or not password:
        return False
    parts = stored_hash.split("$")
    if len(parts) != 3 or parts[0] != "scrypt":
        return False
    try:
        salt = bytes.fromhex(parts[1])
        expected = bytes.fromhex(parts[2])
    except ValueError:
        return False
    actual = hashlib.scrypt(password.encode("utf-8"), salt=salt, n=16384, r=8, p=1, dklen=32)
    return hmac.compare_digest(actual, expected)


def _hash_token(token: str) -> str:
    return hashlib.sha256(token.encode("utf-8")).hexdigest()


def _parse_permissions(raw: str | dict[str, Any] | None) -> dict[str, Any]:
    if isinstance(raw, dict):
        data = raw
    else:
        try:
            data = json.loads(raw or "{}")
        except (ValueError, TypeError):
            data = {}
    modules = data.get("modules")
    if not isinstance(modules, list):
        modules = DEFAULT_PERMISSIONS["modules"]
    # Never allow 'developer' module to be granted via permissions_json; only is_developer=1 grants it.
    cleaned_modules = [str(m) for m in modules if str(m) != "developer"]
    return {
        "modules": cleaned_modules,
        "can_edit": bool(data.get("can_edit", True)),
        "can_delete": bool(data.get("can_delete", False)),
        "is_admin": bool(data.get("is_admin", False)),
    }


def extract_session_token(headers: dict[str, str] | None) -> str | None:
    if not headers:
        return None
    low = {k.lower(): v for k, v in headers.items()}
    auth = low.get("authorization") or ""
    if auth.startswith("Bearer "):
        token = auth.split(" ", 1)[1].strip()
        if token:
            return token
    cookie_hdr = low.get("cookie") or ""
    if cookie_hdr:
        jar = http.cookies.SimpleCookie()
        try:
            jar.load(cookie_hdr)
        except http.cookies.CookieError:
            return None
        morsel = jar.get(SESSION_COOKIE_NAME)
        if morsel and morsel.value:
            return morsel.value.strip()
    return None


class PersonnelRepository:
    """Manages org units tree, roles hierarchy, shifts/shift codes, personnel, approvals, responsibilities, and auth."""

    @staticmethod
    def can_approve_users(user: dict[str, Any] | None) -> bool:
        if not user:
            return False
        if user.get("is_developer"):
            return True
        perms = user.get("permissions") or {}
        if perms.get("is_admin"):
            return True
        rank = user.get("role_rank")
        try:
            return rank is not None and int(rank) in (1, 2)
        except (TypeError, ValueError):
            return False

    # ---------------- Authentication & Persistent Sessions ----------------
    @staticmethod
    def get_auth_status() -> dict[str, Any]:
        with get_connection() as conn:
            cnt = conn.execute(
                """
                SELECT COUNT(*) AS c FROM personnel
                WHERE username IS NOT NULL AND password_hash IS NOT NULL
                  AND is_active = 1 AND COALESCE(approval_status, 'approved') = 'approved'
                """
            ).fetchone()["c"]
            pending_cnt = conn.execute(
                "SELECT COUNT(*) AS c FROM personnel WHERE approval_status = 'pending'"
            ).fetchone()["c"]
            return {"has_accounts": int(cnt) > 0, "pending_count": int(pending_cnt)}

    @classmethod
    def _issue_session(cls, conn: sqlite3.Connection, person_id: int, remember_me: bool = True) -> tuple[str, int]:
        conn.execute("DELETE FROM user_sessions WHERE expires_at <= datetime('now')")
        days = SESSION_DAYS_REMEMBER if remember_me else SESSION_DAYS_DEFAULT
        token = secrets.token_urlsafe(32)
        expires = (datetime.utcnow() + timedelta(days=days)).strftime("%Y-%m-%d %H:%M:%S")
        conn.execute(
            "INSERT INTO user_sessions (token_hash, personnel_id, expires_at) VALUES (?, ?, ?)",
            (_hash_token(token), person_id, expires),
        )
        return token, days * 86400

    @classmethod
    def bootstrap_admin(cls, payload: dict[str, Any]) -> dict[str, Any]:
        first_name = str(payload.get("first_name") or "").strip()
        last_name = str(payload.get("last_name") or "").strip()
        personnel_code = str(payload.get("personnel_code") or payload.get("username") or "").strip()
        password = str(payload.get("password") or "")
        remember_me = bool(payload.get("remember_me", True))

        if not first_name or not last_name or not personnel_code or len(password) < 4:
            raise ValueError("نام، نام خانوادگی، شماره پرسنلی (نام کاربری) و رمز عبور (حداقل ۴ کاراکتر) الزامی است.")

        username = personnel_code

        with get_connection() as conn:
            existing_count = conn.execute(
                """
                SELECT COUNT(*) AS c FROM personnel
                WHERE username IS NOT NULL AND password_hash IS NOT NULL
                  AND is_active = 1 AND COALESCE(approval_status, 'approved') = 'approved'
                """
            ).fetchone()["c"]
            if int(existing_count) > 0:
                raise PermissionError("حساب توسعه‌دهنده قبلاً راه‌اندازی شده است. لطفاً از فرم ورود استفاده کنید.")

            dev_role = conn.execute("SELECT id FROM org_roles WHERE title = ?", ("توسعه‌دهنده",)).fetchone()
            if dev_role:
                role_id = int(dev_role["id"])
            else:
                cur_role = conn.execute(
                    "INSERT INTO org_roles (title, hierarchy_rank, parent_role_id, default_duties) VALUES (?, 1, NULL, ?)",
                    (
                        "توسعه‌دهنده",
                        "توسعه‌دهنده، راهبر کل سامانه جامع PM و مدیریت کامل پایگاه‌داده",
                    ),
                )
                role_id = int(cur_role.lastrowid)

            day_shift = conn.execute("SELECT id FROM shifts ORDER BY id ASC LIMIT 1").fetchone()
            shift_id = day_shift["id"] if day_shift else None
            dev_unit = conn.execute("SELECT id FROM org_units WHERE code = 'ORG-DEV'").fetchone()
            org_unit_id = dev_unit["id"] if dev_unit else None

            pwd_hash = hash_password(password)
            cur = conn.execute(
                """
                INSERT INTO personnel
                (first_name, last_name, personnel_code, role_id, shift_id, org_unit_id, responsibilities,
                 discipline_scope, scoped_asset_ids, hide_parts_detail,
                 username, password_hash, permissions_json, is_developer, is_active, approval_status)
                VALUES (?, ?, ?, ?, ?, ?, ?, 'همه', '[]', 0, ?, ?, ?, 1, 1, 'approved')
                ON CONFLICT(personnel_code) DO UPDATE SET
                    first_name = excluded.first_name,
                    last_name = excluded.last_name,
                    role_id = excluded.role_id,
                    org_unit_id = COALESCE(personnel.org_unit_id, excluded.org_unit_id),
                    discipline_scope = 'همه',
                    scoped_asset_ids = '[]',
                    hide_parts_detail = 0,
                    username = excluded.username,
                    password_hash = excluded.password_hash,
                    permissions_json = excluded.permissions_json,
                    is_developer = 1,
                    is_active = 1,
                    approval_status = 'approved'
                """,
                (
                    first_name,
                    last_name,
                    personnel_code,
                    role_id,
                    shift_id,
                    org_unit_id,
                    "حساب توسعه‌دهنده و راهبر کل سامانه جامع PM",
                    username,
                    pwd_hash,
                    json.dumps(ADMIN_PERMISSIONS, ensure_ascii=False),
                ),
            )
            person_row = conn.execute("SELECT id FROM personnel WHERE LOWER(username) = LOWER(?)", (username,)).fetchone()
            person_id = int(person_row["id"]) if person_row else int(cur.lastrowid)

            token, max_age = cls._issue_session(conn, person_id, remember_me=remember_me)
            user = cls._get_person_by_id_conn(conn, person_id)
            return {"token": token, "max_age": max_age, "user": user}

    @classmethod
    def register_user(cls, payload: dict[str, Any]) -> dict[str, Any]:
        first_name = str(payload.get("first_name") or "").strip()
        last_name = str(payload.get("last_name") or "").strip()
        personnel_code = str(payload.get("personnel_code") or payload.get("username") or "").strip()
        password = str(payload.get("password") or "")
        phone = str(payload.get("phone") or "").strip()
        responsibilities = str(payload.get("responsibilities") or "").strip()
        discipline_scope = str(payload.get("discipline_scope") or "همه").strip() or "همه"

        role_id = payload.get("role_id")
        role_id = int(role_id) if role_id not in ("", None, 0, "0") else None
        shift_id = payload.get("shift_id")
        shift_id = int(shift_id) if shift_id not in ("", None, 0, "0") else None
        shift_code_id = payload.get("shift_code_id")
        shift_code_id = int(shift_code_id) if shift_code_id not in ("", None, 0, "0") else None
        org_unit_id = payload.get("org_unit_id")
        org_unit_id = int(org_unit_id) if org_unit_id not in ("", None, 0, "0") else None

        if not first_name or not last_name or not personnel_code or len(password) < 4:
            raise ValueError("نام، نام خانوادگی، شماره پرسنلی (نام کاربری) و رمز عبور (حداقل ۴ کاراکتر) الزامی است.")

        req_modules = payload.get("requested_modules")
        if not isinstance(req_modules, list) or not req_modules:
            req_modules = ["main", "assets_tree", "work_orders", "em_logs", "work_reports", "guide"]
        valid_keys = {m["key"] for m in ALL_PERMISSION_MODULES}
        filtered_modules = [str(m) for m in req_modules if str(m) in valid_keys] or ["main"]
        pending_perms = {
            "modules": filtered_modules,
            "can_edit": False,
            "can_delete": False,
            "is_admin": False,
        }

        with get_connection() as conn:
            has_admin = conn.execute(
                "SELECT COUNT(*) AS c FROM personnel WHERE username IS NOT NULL AND password_hash IS NOT NULL AND is_active = 1 AND approval_status = 'approved'"
            ).fetchone()["c"]
            if int(has_admin) == 0:
                raise ValueError("ابتدا باید حساب اولیه توسعه‌دهنده از بخش «اولین ورود» ایجاد شود.")

            existing = conn.execute(
                "SELECT id FROM personnel WHERE LOWER(personnel_code) = LOWER(?) OR LOWER(COALESCE(username, '')) = LOWER(?)",
                (personnel_code, personnel_code),
            ).fetchone()
            if existing:
                raise ValueError("این شماره پرسنلی قبلاً در سامانه ثبت شده است. در صورت نیاز به فعال‌سازی با مدیر تماس بگیرید.")

            pwd_hash = hash_password(password)
            cur = conn.execute(
                """
                INSERT INTO personnel
                (first_name, last_name, personnel_code, role_id, shift_id, shift_code_id, org_unit_id,
                 responsibilities, discipline_scope, phone, username, password_hash, permissions_json,
                 is_developer, is_active, approval_status)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 0, 'pending')
                """,
                (
                    first_name,
                    last_name,
                    personnel_code,
                    role_id,
                    shift_id,
                    shift_code_id,
                    org_unit_id,
                    responsibilities,
                    discipline_scope,
                    phone,
                    personnel_code,
                    pwd_hash,
                    json.dumps(pending_perms, ensure_ascii=False),
                ),
            )
            created = cls._get_person_by_id_conn(conn, int(cur.lastrowid))
            return {
                "registered": True,
                "approval_status": "pending",
                "message": "ثبت‌نام با موفقیت انجام شد. حساب شما پس از تایید مدیر و تعیین محدوده دسترسی فعال خواهد شد.",
                "user": created,
            }

    @classmethod
    def login(cls, username: str, password: str, remember_me: bool = True) -> dict[str, Any]:
        uname = str(username or "").strip()
        if not uname or not password:
            raise ValueError("شماره پرسنلی (نام کاربری) و رمز عبور را وارد کنید.")

        with get_connection() as conn:
            row = conn.execute(
                """
                SELECT * FROM personnel
                WHERE LOWER(COALESCE(username, '')) = LOWER(?) OR LOWER(personnel_code) = LOWER(?)
                LIMIT 1
                """,
                (uname, uname),
            ).fetchone()
            if not row or not verify_password(password, row["password_hash"]):
                raise PermissionError("شماره پرسنلی (نام کاربری) یا رمز عبور نادرست است.")

            status = row["approval_status"] or "approved"
            if status == "pending":
                raise PermissionError("حساب کاربری شما در انتظار تایید مدیر یا مسئول رده ۱ و ۲ است.")
            if status == "rejected" or int(row["is_active"]) != 1:
                raise PermissionError("حساب کاربری شما غیرفعال یا رد شده است. با مدیر سیستم هماهنگ کنید.")

            token, max_age = cls._issue_session(conn, int(row["id"]), remember_me=remember_me)
            user = cls._get_person_by_id_conn(conn, int(row["id"]))
            return {"token": token, "max_age": max_age, "user": user}

    @classmethod
    def authenticate_headers(cls, headers: dict[str, str] | None) -> dict[str, Any] | None:
        token = extract_session_token(headers)
        if not token:
            return None
        with get_connection() as conn:
            sess = conn.execute(
                "SELECT personnel_id FROM user_sessions WHERE token_hash = ? AND expires_at > datetime('now')",
                (_hash_token(token),),
            ).fetchone()
            if not sess:
                return None
            user = cls._get_person_by_id_conn(conn, int(sess["personnel_id"]))
            if not user or not user["is_active"] or user.get("approval_status") != "approved":
                return None
            return user

    @classmethod
    def authenticate_token(cls, auth_header: str | None) -> dict[str, Any] | None:
        return cls.authenticate_headers({"authorization": auth_header} if auth_header else None)

    @staticmethod
    def logout_headers(headers: dict[str, str] | None) -> None:
        token = extract_session_token(headers)
        if not token:
            return
        with get_connection() as conn:
            conn.execute("DELETE FROM user_sessions WHERE token_hash = ?", (_hash_token(token),))

    @staticmethod
    def logout(auth_header: str | None) -> None:
        PersonnelRepository.logout_headers({"authorization": auth_header} if auth_header else None)

    # ---------------- Pending User Approvals ----------------
    @classmethod
    def list_pending_approvals(cls) -> list[dict[str, Any]]:
        return [p for p in cls.list_personnel() if p.get("approval_status") == "pending"]

    @classmethod
    def approve_user(cls, person_id: int, approver_user: dict[str, Any], payload: dict[str, Any]) -> dict[str, Any]:
        if not cls.can_approve_users(approver_user):
            raise PermissionError("فقط مدیر سیستم یا مسئولین سلسله‌مراتب رده ۱ و ۲ مجاز به تایید کاربران جدید هستند.")

        action = str(payload.get("action") or "approve").strip().lower()
        with get_connection() as conn:
            existing = conn.execute("SELECT * FROM personnel WHERE id = ?", (person_id,)).fetchone()
            if not existing:
                raise ValueError("کاربر مورد نظر یافت نشد.")
            if int(existing["is_developer"] or 0) == 1:
                raise PermissionError("حساب توسعه‌دهنده قابل تغییر یا رد شدن از این مسیر نیست.")

            if action == "reject":
                conn.execute(
                    """
                    UPDATE personnel
                    SET approval_status = 'rejected', is_active = 0, approved_by = ?, updated_at = datetime('now')
                    WHERE id = ?
                    """,
                    (int(approver_user["id"]), person_id),
                )
                conn.execute("DELETE FROM user_sessions WHERE personnel_id = ?", (person_id,))
            else:
                curr_perms = _parse_permissions(existing["permissions_json"])
                incoming_perms = payload.get("permissions")
                perms = _parse_permissions(incoming_perms if incoming_perms is not None else curr_perms)
                if not (approver_user.get("permissions") or {}).get("is_admin") and not approver_user.get("is_developer"):
                    perms["is_admin"] = False

                role_id = payload.get("role_id", existing["role_id"])
                role_id = int(role_id) if role_id not in ("", None, 0, "0") else None
                shift_id = payload.get("shift_id", existing["shift_id"])
                shift_id = int(shift_id) if shift_id not in ("", None, 0, "0") else None
                shift_code_id = payload.get("shift_code_id", existing["shift_code_id"])
                shift_code_id = int(shift_code_id) if shift_code_id not in ("", None, 0, "0") else None
                org_unit_id = payload.get("org_unit_id", existing["org_unit_id"])
                org_unit_id = int(org_unit_id) if org_unit_id not in ("", None, 0, "0") else None
                supervisor_id = payload.get("supervisor_id", existing["supervisor_id"])
                supervisor_id = int(supervisor_id) if supervisor_id not in ("", None, 0, "0") and int(supervisor_id) != person_id else None

                discipline_scope = str(payload.get("discipline_scope", existing["discipline_scope"] or "همه")).strip() or "همه"
                scoped_assets = parse_scoped_asset_ids(
                    payload.get("scoped_asset_ids") if "scoped_asset_ids" in payload else existing["scoped_asset_ids"]
                )
                hide_parts = 1 if payload.get("hide_parts_detail", bool(existing["hide_parts_detail"])) else 0

                conn.execute(
                    """
                    UPDATE personnel
                    SET approval_status = 'approved',
                        is_active = 1,
                        approved_by = ?,
                        role_id = ?,
                        shift_id = ?,
                        shift_code_id = ?,
                        org_unit_id = ?,
                        supervisor_id = ?,
                        discipline_scope = ?,
                        scoped_asset_ids = ?,
                        hide_parts_detail = ?,
                        permissions_json = ?,
                        updated_at = datetime('now')
                    WHERE id = ?
                    """,
                    (
                        int(approver_user["id"]),
                        role_id,
                        shift_id,
                        shift_code_id,
                        org_unit_id,
                        supervisor_id,
                        discipline_scope,
                        json.dumps(scoped_assets, ensure_ascii=False),
                        hide_parts,
                        json.dumps(perms, ensure_ascii=False),
                        person_id,
                    ),
                )
            updated = cls._get_person_by_id_conn(conn, person_id)
            assert updated is not None
            return updated

    # ---------------- Organizational Structure Tree (org_units) ----------------
    @staticmethod
    def list_org_units_flat() -> list[dict[str, Any]]:
        with get_connection() as conn:
            rows = conn.execute(
                """
                SELECT u.*,
                       r.title AS manager_role_title,
                       p.name AS parent_name,
                       (SELECT COUNT(*) FROM personnel per WHERE per.org_unit_id = u.id) AS personnel_count
                FROM org_units u
                LEFT JOIN org_roles r ON r.id = u.manager_role_id
                LEFT JOIN org_units p ON p.id = u.parent_id
                ORDER BY COALESCE(u.parent_id, 0) ASC, u.sort_order ASC, u.id ASC
                """
            ).fetchall()
            return [dict(row) for row in rows]

    @classmethod
    def list_org_units_tree(cls) -> list[dict[str, Any]]:
        flat = cls.list_org_units_flat()
        staff = cls.list_personnel()
        members_by_unit: dict[int, list[dict[str, Any]]] = {}
        for person in staff:
            uid = person.get("org_unit_id")
            if uid:
                members_by_unit.setdefault(int(uid), []).append({
                    "id": person["id"],
                    "full_name": person["full_name"],
                    "personnel_code": person["personnel_code"],
                    "role_title": person.get("role_title"),
                    "role_rank": person.get("role_rank"),
                    "shift_name": person.get("shift_name"),
                    "shift_code": person.get("shift_code"),
                    "discipline_scope": person.get("discipline_scope"),
                    "approval_status": person.get("approval_status"),
                })

        by_id: dict[int, dict[str, Any]] = {}
        roots: list[dict[str, Any]] = []
        for u in flat:
            u["children"] = []
            u["members"] = members_by_unit.get(int(u["id"]), [])
            by_id[int(u["id"])] = u

        for u in flat:
            pid = u.get("parent_id")
            if pid and int(pid) in by_id:
                by_id[int(pid)]["children"].append(u)
            else:
                roots.append(u)
        return roots

    @staticmethod
    def save_org_unit(payload: dict[str, Any]) -> dict[str, Any]:
        unit_id = payload.get("id")
        name = str(payload.get("name") or "").strip()
        if not name:
            raise ValueError("نام واحد سازمانی نمی‌تواند خالی باشد.")
        division = str(payload.get("division") or "فنی و مهندسی").strip()
        parent_id = payload.get("parent_id")
        parent_id = int(parent_id) if parent_id not in ("", None, 0, "0") else None
        manager_role_id = payload.get("manager_role_id")
        manager_role_id = int(manager_role_id) if manager_role_id not in ("", None, 0, "0") else None
        description = str(payload.get("description") or "").strip()
        sort_order = int(payload.get("sort_order") or 0)
        code = str(payload.get("code") or "").strip()

        with get_connection() as conn:
            if not code:
                next_num = int(conn.execute("SELECT COALESCE(MAX(id), 0) + 1 AS n FROM org_units").fetchone()["n"])
                code = f"ORG-{next_num:03d}"

            if unit_id:
                uid = int(unit_id)
                if parent_id == uid:
                    raise ValueError("یک واحد سازمانی نمی‌تواند والد خودش باشد.")
                conn.execute(
                    """
                    UPDATE org_units
                    SET parent_id = ?, name = ?, code = ?, division = ?, manager_role_id = ?, description = ?, sort_order = ?
                    WHERE id = ?
                    """,
                    (parent_id, name, code, division, manager_role_id, description, sort_order, uid),
                )
                target_id = uid
            else:
                cur = conn.execute(
                    """
                    INSERT INTO org_units (parent_id, name, code, division, manager_role_id, description, sort_order)
                    VALUES (?, ?, ?, ?, ?, ?, ?)
                    """,
                    (parent_id, name, code, division, manager_role_id, description, sort_order),
                )
                target_id = int(cur.lastrowid)

            row = conn.execute(
                """
                SELECT u.*, r.title AS manager_role_title, p.name AS parent_name
                FROM org_units u
                LEFT JOIN org_roles r ON r.id = u.manager_role_id
                LEFT JOIN org_units p ON p.id = u.parent_id
                WHERE u.id = ?
                """,
                (target_id,),
            ).fetchone()
            return dict(row)

    @staticmethod
    def delete_org_unit(unit_id: int) -> bool:
        with get_connection() as conn:
            cur = conn.execute("DELETE FROM org_units WHERE id = ?", (unit_id,))
            return cur.rowcount > 0

    # ---------------- Roles Hierarchy ----------------
    @staticmethod
    def list_roles() -> list[dict[str, Any]]:
        with get_connection() as conn:
            rows = conn.execute(
                """
                SELECT r.*, p.title AS parent_role_title
                FROM org_roles r
                LEFT JOIN org_roles p ON p.id = r.parent_role_id
                ORDER BY r.hierarchy_rank ASC, r.id ASC
                """
            ).fetchall()
            return [dict(r) for r in rows]

    @staticmethod
    def save_role(payload: dict[str, Any]) -> dict[str, Any]:
        title = str(payload.get("title") or "").strip()
        if not title:
            raise ValueError("عنوان سمت نمی‌تواند خالی باشد.")
        rank = int(payload.get("hierarchy_rank") or 5)
        parent_id = payload.get("parent_role_id")
        parent_id = int(parent_id) if parent_id not in ("", None, 0, "0") else None
        duties = str(payload.get("default_duties") or "").strip()
        role_id = payload.get("id")

        with get_connection() as conn:
            dup = conn.execute(
                "SELECT id FROM org_roles WHERE LOWER(title) = LOWER(?) AND id != ?",
                (title, int(role_id or 0)),
            ).fetchone()
            if dup:
                raise ValueError("این عنوان سمت / شغل قبلاً در لیست ثبت شده است.")
            if role_id:
                conn.execute(
                    "UPDATE org_roles SET title = ?, hierarchy_rank = ?, parent_role_id = ?, default_duties = ? WHERE id = ?",
                    (title, rank, parent_id, duties, int(role_id)),
                )
                target_id = int(role_id)
            else:
                cur = conn.execute(
                    "INSERT INTO org_roles (title, hierarchy_rank, parent_role_id, default_duties) VALUES (?, ?, ?, ?)",
                    (title, rank, parent_id, duties),
                )
                target_id = int(cur.lastrowid)
            row = conn.execute("SELECT * FROM org_roles WHERE id = ?", (target_id,)).fetchone()
            return dict(row)

    @staticmethod
    def delete_role(role_id: int) -> bool:
        with get_connection() as conn:
            role_row = conn.execute("SELECT title FROM org_roles WHERE id = ?", (role_id,)).fetchone()
            if role_row and role_row["title"] == "توسعه‌دهنده":
                raise ValueError("سمت اصلی «توسعه‌دهنده» قابل حذف نیست.")
            cur = conn.execute("DELETE FROM org_roles WHERE id = ?", (role_id,))
            return cur.rowcount > 0

    # ---------------- Legacy/Fixed Shifts ----------------
    @staticmethod
    def list_shifts() -> list[dict[str, Any]]:
        with get_connection() as conn:
            rows = conn.execute("SELECT * FROM shifts ORDER BY id ASC").fetchall()
            return [dict(r) for r in rows]

    @staticmethod
    def save_shift(payload: dict[str, Any]) -> dict[str, Any]:
        name = str(payload.get("name") or "").strip()
        if not name:
            raise ValueError("نام شیفت نمی‌تواند خالی باشد.")
        start_time = str(payload.get("start_time") or "07:00").strip()
        end_time = str(payload.get("end_time") or "15:00").strip()
        notes = str(payload.get("notes") or "").strip()
        shift_id = payload.get("id")

        with get_connection() as conn:
            if shift_id:
                conn.execute(
                    "UPDATE shifts SET name = ?, start_time = ?, end_time = ?, notes = ? WHERE id = ?",
                    (name, start_time, end_time, notes, int(shift_id)),
                )
                target_id = int(shift_id)
            else:
                cur = conn.execute(
                    "INSERT INTO shifts (name, start_time, end_time, notes) VALUES (?, ?, ?, ?)",
                    (name, start_time, end_time, notes),
                )
                target_id = int(cur.lastrowid)
            row = conn.execute("SELECT * FROM shifts WHERE id = ?", (target_id,)).fetchone()
            return dict(row)

    @staticmethod
    def delete_shift(shift_id: int) -> bool:
        with get_connection() as conn:
            cur = conn.execute("DELETE FROM shifts WHERE id = ?", (shift_id,))
            return cur.rowcount > 0

    # ---------------- Personnel ----------------
    @staticmethod
    def _enrich_person_row(row: sqlite3.Row) -> dict[str, Any]:
        item = dict(row)
        item["full_name"] = f"{item['first_name']} {item['last_name']}".strip()
        item["has_login"] = bool(item["has_login"])
        item["is_active"] = bool(item["is_active"])
        item["is_developer"] = bool(item.get("is_developer"))
        item["hide_parts_detail"] = bool(item.get("hide_parts_detail"))
        item["scoped_asset_ids"] = parse_scoped_asset_ids(item.get("scoped_asset_ids"))
        item["discipline_scope"] = str(item.get("discipline_scope") or "همه")
        item["permissions"] = _parse_permissions(item.pop("permissions_json", None))
        return item

    @classmethod
    def _get_person_by_id_conn(cls, conn: Any, person_id: int) -> dict[str, Any] | None:
        row = conn.execute(
            """
            SELECT p.id, p.first_name, p.last_name, p.personnel_code, p.role_id, p.shift_id, p.shift_code_id,
                   p.org_unit_id, p.supervisor_id, p.responsibilities, p.discipline_scope, p.scoped_asset_ids,
                   p.hide_parts_detail, p.phone, p.username, p.permissions_json, p.is_developer, p.is_active,
                   COALESCE(p.approval_status, 'approved') AS approval_status, p.approved_by,
                   p.created_at, p.updated_at,
                   (p.password_hash IS NOT NULL AND p.username IS NOT NULL) AS has_login,
                   r.title AS role_title, r.hierarchy_rank AS role_rank,
                   s.name AS shift_name, s.start_time AS shift_start, s.end_time AS shift_end,
                   sc.code AS shift_code, sc.label AS shift_code_label, st.name AS shift_type_name,
                   ou.name AS org_unit_name, ou.division AS org_unit_division,
                   (sup.first_name || ' ' || sup.last_name) AS supervisor_name
            FROM personnel p
            LEFT JOIN org_roles r ON r.id = p.role_id
            LEFT JOIN shifts s ON s.id = p.shift_id
            LEFT JOIN shift_codes sc ON sc.id = p.shift_code_id
            LEFT JOIN shift_types st ON st.id = sc.shift_type_id
            LEFT JOIN org_units ou ON ou.id = p.org_unit_id
            LEFT JOIN personnel sup ON sup.id = p.supervisor_id
            WHERE p.id = ?
            """,
            (person_id,),
        ).fetchone()
        if not row:
            return None
        return cls._enrich_person_row(row)

    @classmethod
    def get_effective_asset_ids_for_person(cls, person_id: int, conn: sqlite3.Connection | None = None) -> list[int]:
        def _run(c: sqlite3.Connection) -> list[int]:
            direct_rows = c.execute(
                "SELECT DISTINCT asset_node_id FROM asset_responsibilities WHERE personnel_id = ?",
                (person_id,),
            ).fetchall()
            direct_ids = [int(r["asset_node_id"]) for r in direct_rows]
            if not direct_ids:
                return []
            all_nodes = c.execute("SELECT id, parent_id FROM assets_tree").fetchall()
            children_map: dict[int | None, list[int]] = {}
            for n in all_nodes:
                children_map.setdefault(n["parent_id"], []).append(int(n["id"]))
            seen: set[int] = set()
            stack = list(direct_ids)
            while stack:
                cid = stack.pop()
                if cid in seen:
                    continue
                seen.add(cid)
                for ch in children_map.get(cid, []):
                    if ch not in seen:
                        stack.append(ch)
            return sorted(seen)

        if conn is not None:
            return _run(conn)
        with get_connection() as c:
            return _run(c)

    @classmethod
    def list_personnel(cls) -> list[dict[str, Any]]:
        with get_connection() as conn:
            rows = conn.execute(
                """
                SELECT p.id, p.first_name, p.last_name, p.personnel_code, p.role_id, p.shift_id, p.shift_code_id,
                       p.org_unit_id, p.supervisor_id, p.responsibilities, p.discipline_scope, p.scoped_asset_ids,
                       p.hide_parts_detail, p.phone, p.username, p.permissions_json, p.is_developer, p.is_active,
                       COALESCE(p.approval_status, 'approved') AS approval_status, p.approved_by,
                       p.created_at, p.updated_at,
                       (p.password_hash IS NOT NULL AND p.username IS NOT NULL) AS has_login,
                       r.title AS role_title, r.hierarchy_rank AS role_rank,
                       s.name AS shift_name, s.start_time AS shift_start, s.end_time AS shift_end,
                       sc.code AS shift_code, sc.label AS shift_code_label, st.name AS shift_type_name,
                       ou.name AS org_unit_name, ou.division AS org_unit_division,
                       (sup.first_name || ' ' || sup.last_name) AS supervisor_name
                FROM personnel p
                LEFT JOIN org_roles r ON r.id = p.role_id
                LEFT JOIN shifts s ON s.id = p.shift_id
                LEFT JOIN shift_codes sc ON sc.id = p.shift_code_id
                LEFT JOIN shift_types st ON st.id = sc.shift_type_id
                LEFT JOIN org_units ou ON ou.id = p.org_unit_id
                LEFT JOIN personnel sup ON sup.id = p.supervisor_id
                ORDER BY (CASE WHEN p.approval_status = 'pending' THEN 0 ELSE 1 END) ASC,
                         p.is_developer DESC,
                         COALESCE(r.hierarchy_rank, 99) ASC, p.id ASC
                """
            ).fetchall()
            resp_rows = conn.execute(
                """
                SELECT ar.*, a.name AS asset_name, a.code AS asset_code, a.level_label
                FROM asset_responsibilities ar
                JOIN assets_tree a ON a.id = ar.asset_node_id
                ORDER BY ar.id ASC
                """
            ).fetchall()
            all_assets = conn.execute("SELECT id, parent_id FROM assets_tree").fetchall()

        children_map: dict[int | None, list[int]] = {}
        for a in all_assets:
            children_map.setdefault(a["parent_id"], []).append(int(a["id"]))

        by_person: dict[int, list[dict[str, Any]]] = {}
        for rr in resp_rows:
            d = dict(rr)
            by_person.setdefault(d["personnel_id"], []).append(d)

        out: list[dict[str, Any]] = []
        for r in rows:
            item = cls._enrich_person_row(r)
            direct_list = by_person.get(item["id"], [])
            item["assigned_assets"] = direct_list

            seen: set[int] = set()
            stack = [int(d["asset_node_id"]) for d in direct_list]
            while stack:
                cid = stack.pop()
                if cid in seen:
                    continue
                seen.add(cid)
                for ch in children_map.get(cid, []):
                    if ch not in seen:
                        stack.append(ch)
            item["effective_assets_count"] = len(seen)
            out.append(item)
        return out

    @classmethod
    def save_person(cls, payload: dict[str, Any]) -> dict[str, Any]:
        person_id = payload.get("id")
        first_name = str(payload.get("first_name") or "").strip()
        last_name = str(payload.get("last_name") or "").strip()
        personnel_code = str(payload.get("personnel_code") or "").strip()
        if not first_name or not last_name or not personnel_code:
            raise ValueError("نام، نام خانوادگی و شماره پرسنلی الزامی هستند.")

        role_id = payload.get("role_id")
        role_id = int(role_id) if role_id not in ("", None, 0, "0") else None
        shift_id = payload.get("shift_id")
        shift_id = int(shift_id) if shift_id not in ("", None, 0, "0") else None
        shift_code_id = payload.get("shift_code_id")
        shift_code_id = int(shift_code_id) if shift_code_id not in ("", None, 0, "0") else None
        org_unit_id = payload.get("org_unit_id")
        org_unit_id = int(org_unit_id) if org_unit_id not in ("", None, 0, "0") else None
        supervisor_id = payload.get("supervisor_id")
        supervisor_id = int(supervisor_id) if supervisor_id not in ("", None, 0, "0") else None
        if person_id and supervisor_id == int(person_id):
            supervisor_id = None

        responsibilities = str(payload.get("responsibilities") or "").strip()
        discipline_scope = str(payload.get("discipline_scope") or "همه").strip() or "همه"
        scoped_assets = parse_scoped_asset_ids(payload.get("scoped_asset_ids"))
        hide_parts = 1 if payload.get("hide_parts_detail") else 0

        phone = str(payload.get("phone") or "").strip()
        is_active = 1 if payload.get("is_active", True) else 0
        approval_status = str(payload.get("approval_status") or "approved").strip()

        enable_login = bool(payload.get("enable_login") or payload.get("username") or payload.get("password"))
        username = personnel_code if enable_login else None
        password = str(payload.get("password") or "")
        perms = _parse_permissions(payload.get("permissions"))

        with get_connection() as conn:
            if person_id:
                existing = conn.execute(
                    "SELECT password_hash, username, is_developer FROM personnel WHERE id = ?",
                    (int(person_id),),
                ).fetchone()
                if not existing:
                    raise ValueError("پرسنل مورد نظر یافت نشد.")
                if enable_login or existing["username"]:
                    username = personnel_code
                pwd_hash = hash_password(password) if password else existing["password_hash"]
                if username and not pwd_hash:
                    raise ValueError("برای فعال‌سازی حساب ورود، رمز عبور (حداقل ۴ کاراکتر) را وارد کنید.")
                if int(existing["is_developer"] or 0) == 1:
                    is_active = 1
                    approval_status = "approved"
                    perms = ADMIN_PERMISSIONS

                conn.execute(
                    """
                    UPDATE personnel
                    SET first_name = ?, last_name = ?, personnel_code = ?, role_id = ?, shift_id = ?, shift_code_id = ?,
                        org_unit_id = ?, supervisor_id = ?, responsibilities = ?, discipline_scope = ?, scoped_asset_ids = ?,
                        hide_parts_detail = ?, phone = ?, username = ?, password_hash = ?,
                        permissions_json = ?, is_active = ?, approval_status = ?, updated_at = datetime('now')
                    WHERE id = ?
                    """,
                    (
                        first_name,
                        last_name,
                        personnel_code,
                        role_id,
                        shift_id,
                        shift_code_id,
                        org_unit_id,
                        supervisor_id,
                        responsibilities,
                        discipline_scope,
                        json.dumps(scoped_assets, ensure_ascii=False),
                        hide_parts,
                        phone,
                        username,
                        pwd_hash,
                        json.dumps(perms, ensure_ascii=False),
                        is_active,
                        approval_status,
                        int(person_id),
                    ),
                )
                target_id = int(person_id)
            else:
                if enable_login and len(password) < 4:
                    raise ValueError("برای تعریف حساب کاربری، رمز عبور باید حداقل ۴ کاراکتر باشد.")
                pwd_hash = hash_password(password) if (enable_login and password) else None
                cur = conn.execute(
                    """
                    INSERT INTO personnel
                    (first_name, last_name, personnel_code, role_id, shift_id, shift_code_id, org_unit_id, supervisor_id,
                     responsibilities, discipline_scope, scoped_asset_ids, hide_parts_detail,
                     phone, username, password_hash, permissions_json, is_developer, is_active, approval_status)
                    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)
                    """,
                    (
                        first_name,
                        last_name,
                        personnel_code,
                        role_id,
                        shift_id,
                        shift_code_id,
                        org_unit_id,
                        supervisor_id,
                        responsibilities,
                        discipline_scope,
                        json.dumps(scoped_assets, ensure_ascii=False),
                        hide_parts,
                        phone,
                        username,
                        pwd_hash,
                        json.dumps(perms, ensure_ascii=False),
                        is_active,
                        approval_status,
                    ),
                )
                target_id = int(cur.lastrowid)

            saved = cls._get_person_by_id_conn(conn, target_id)
            assert saved is not None
            return saved

    @staticmethod
    def delete_person(person_id: int) -> bool:
        with get_connection() as conn:
            row = conn.execute("SELECT is_developer FROM personnel WHERE id = ?", (person_id,)).fetchone()
            if row and int(row["is_developer"] or 0) == 1:
                raise ValueError("حساب اصلی توسعه‌دهنده قابل حذف نیست.")
            cur = conn.execute("DELETE FROM personnel WHERE id = ?", (person_id,))
            return cur.rowcount > 0

    # ---------------- Asset Responsibilities (Many-to-Many + Cascading Inheritance) ----------------
    @staticmethod
    def list_asset_responsibilities(asset_node_id: int | None = None, include_inherited: bool = True) -> list[dict[str, Any]]:
        with get_connection() as conn:
            if asset_node_id is not None and include_inherited:
                all_nodes = {
                    int(r["id"]): dict(r)
                    for r in conn.execute("SELECT id, parent_id, name, code, level_label FROM assets_tree").fetchall()
                }
                ancestors: list[int] = []
                curr = all_nodes.get(asset_node_id)
                guard = 0
                while curr is not None and guard < 50:
                    pid = curr.get("parent_id")
                    if pid and int(pid) in all_nodes:
                        ancestors.append(int(pid))
                        curr = all_nodes[int(pid)]
                    else:
                        break
                    guard += 1

                target_ids = [asset_node_id] + ancestors
                placeholders = ",".join("?" for _ in target_ids)
                sql = f"""
                    SELECT ar.*,
                           a.name AS asset_name, a.code AS asset_code, a.level_label, a.level AS asset_level,
                           p.first_name, p.last_name, p.personnel_code, p.discipline_scope,
                           r.title AS role_title, r.hierarchy_rank AS role_rank,
                           s.name AS shift_name, sc.code AS shift_code,
                           ou.name AS org_unit_name
                    FROM asset_responsibilities ar
                    JOIN assets_tree a ON a.id = ar.asset_node_id
                    JOIN personnel p ON p.id = ar.personnel_id
                    LEFT JOIN org_roles r ON r.id = p.role_id
                    LEFT JOIN shifts s ON s.id = p.shift_id
                    LEFT JOIN shift_codes sc ON sc.id = p.shift_code_id
                    LEFT JOIN org_units ou ON ou.id = p.org_unit_id
                    WHERE ar.asset_node_id IN ({placeholders})
                    ORDER BY (CASE WHEN ar.asset_node_id = ? THEN 0 ELSE 1 END) ASC, a.level DESC, ar.id DESC
                """
                rows = conn.execute(sql, target_ids + [asset_node_id]).fetchall()
                out: list[dict[str, Any]] = []
                for r in rows:
                    d = dict(r)
                    d["full_name"] = f"{d['first_name']} {d['last_name']}".strip()
                    is_direct = int(d["asset_node_id"]) == int(asset_node_id)
                    d["is_inherited"] = not is_direct
                    d["inherited_from_id"] = None if is_direct else d["asset_node_id"]
                    d["inherited_from_name"] = None if is_direct else d["asset_name"]
                    d["inherited_from_level_label"] = None if is_direct else d["level_label"]
                    out.append(d)
                return out

            sql = """
                SELECT ar.*,
                       a.name AS asset_name, a.code AS asset_code, a.level_label, a.level AS asset_level,
                       p.first_name, p.last_name, p.personnel_code, p.discipline_scope,
                       r.title AS role_title, r.hierarchy_rank AS role_rank,
                       s.name AS shift_name, sc.code AS shift_code,
                       ou.name AS org_unit_name
                FROM asset_responsibilities ar
                JOIN assets_tree a ON a.id = ar.asset_node_id
                JOIN personnel p ON p.id = ar.personnel_id
                LEFT JOIN org_roles r ON r.id = p.role_id
                LEFT JOIN shifts s ON s.id = p.shift_id
                LEFT JOIN shift_codes sc ON sc.id = p.shift_code_id
                LEFT JOIN org_units ou ON ou.id = p.org_unit_id
            """
            params: list[Any] = []
            if asset_node_id is not None:
                sql += " WHERE ar.asset_node_id = ?"
                params.append(asset_node_id)
            sql += " ORDER BY ar.id DESC"
            rows = conn.execute(sql, params).fetchall()

        out_plain: list[dict[str, Any]] = []
        for r in rows:
            d = dict(r)
            d["full_name"] = f"{d['first_name']} {d['last_name']}".strip()
            d["is_inherited"] = False
            d["inherited_from_id"] = None
            d["inherited_from_name"] = None
            d["inherited_from_level_label"] = None
            out_plain.append(d)
        return out_plain

    @staticmethod
    def add_asset_responsibility(payload: dict[str, Any]) -> dict[str, Any]:
        asset_node_id = int(payload["asset_node_id"])
        personnel_id = int(payload["personnel_id"])
        responsibility_title = str(payload.get("responsibility_title") or "مسئول فنی").strip()
        notes = str(payload.get("notes") or "").strip()

        with get_connection() as conn:
            cur = conn.execute(
                """
                INSERT INTO asset_responsibilities (asset_node_id, personnel_id, responsibility_title, notes)
                VALUES (?, ?, ?, ?)
                ON CONFLICT(asset_node_id, personnel_id, responsibility_title) DO UPDATE SET
                    notes = excluded.notes
                """,
                (asset_node_id, personnel_id, responsibility_title, notes),
            )
            row_id = cur.lastrowid
            if not row_id:
                row = conn.execute(
                    "SELECT id FROM asset_responsibilities WHERE asset_node_id = ? AND personnel_id = ? AND responsibility_title = ?",
                    (asset_node_id, personnel_id, responsibility_title),
                ).fetchone()
                row_id = row["id"]
            full_list = PersonnelRepository.list_asset_responsibilities(asset_node_id, include_inherited=False)
            for item in full_list:
                if item["id"] == row_id:
                    return item
            return full_list[0]

    @staticmethod
    def delete_asset_responsibility(resp_id: int) -> bool:
        with get_connection() as conn:
            cur = conn.execute("DELETE FROM asset_responsibilities WHERE id = ?", (resp_id,))
            return cur.rowcount > 0
