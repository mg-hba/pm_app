"""
Repository for Organizational Tree (org_units), Hierarchy Roles, Shifts & Shift Codes,
Granular RBAC Permissions (Role + User + Session Overrides), Leave / Shift Swap Replacements,
Stealth Developer Isolation, Password Hashing (scrypt), Firebase Link, and Persistent Sessions.
"""

from __future__ import annotations

import hashlib
import hmac
import http.cookies
import json
import os
import secrets
from datetime import datetime, timedelta, timezone
from typing import Any

from config import ALL_PERMISSION_MODULES, ASSET_RESPONSIBILITY_ROLES, SESSION_DAYS_DEFAULT, SESSION_DAYS_REMEMBER
from .archive_repo import ArchiveRepository
from .connection import get_connection
from .forensic_logger import log_event
from .jalali_util import iso_to_jalali_str, normalize_to_iso_date
from .scope_helper import (
    can_manage_person,
    get_allowed_asset_subtree_ids,
    get_allowed_org_unit_ids,
    get_subordinate_person_ids,
    is_unrestricted_user,
    parse_scoped_asset_ids,
    parse_scoped_unit_ids,
)
from .sql_compat import DbIntegrityError

RESPONSIBILITY_ROLE_MAP: dict[str, str] = {
    item["key"]: item["label_fa"] for item in ASSET_RESPONSIBILITY_ROLES
}


def _parse_approval_chain(raw: Any) -> list[dict[str, Any]]:
    if isinstance(raw, list):
        items = raw
    else:
        try:
            items = json.loads(raw or "[]")
        except (ValueError, TypeError):
            items = []
    out: list[dict[str, Any]] = []
    for idx, st in enumerate(items):
        if not isinstance(st, dict):
            continue
        mode = str(st.get("approver_mode") or "direct_supervisor").strip()
        if mode not in ("direct_supervisor", "unit_manager", "upper_manager", "person", "role"):
            mode = "direct_supervisor"
        entry: dict[str, Any] = {
            "order": idx + 1,
            "stage_title": str(st.get("stage_title") or f"مرحله {idx + 1}").strip(),
            "approver_mode": mode,
            "approver_id": int(st["approver_id"]) if st.get("approver_id") not in (None, "", 0, "0") else None,
            "role_id": int(st["role_id"]) if st.get("role_id") not in (None, "", 0, "0") else None,
        }
        out.append(entry)
    return out


def validate_password_complexity(password: str) -> None:
    if len(password) < 6:
        raise ValueError("رمز عبور جدید باید حداقل ۶ کاراکتر باشد.")
    has_digit = any(ch.isdigit() or ("\u06f0" <= ch <= "\u06f9") for ch in password)
    has_alpha = any(ch.isalpha() for ch in password)
    if not (has_digit and has_alpha):
        raise ValueError("رمز عبور جدید باید ترکیبی از حروف و اعداد باشد.")

DEFAULT_PERMISSIONS: dict[str, Any] = {
    "modules": [m["key"] for m in ALL_PERMISSION_MODULES if m["key"] not in ("personnel_org", "integrations")],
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

ACTION_KEYS = ("view", "create", "edit", "delete", "export", "import", "approve")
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
    cleaned_modules = [str(m) for m in modules if str(m) != "developer"]
    out = {
        "modules": cleaned_modules,
        "can_edit": bool(data.get("can_edit", True)),
        "can_delete": bool(data.get("can_delete", False)),
        "is_admin": bool(data.get("is_admin", False)),
    }
    if isinstance(data.get("actions"), dict):
        out["actions"] = data["actions"]
    return out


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
    """Manages org tree, roles, shifts, granular RBAC, leave/swap replacements, stealth developer, and auth."""

    @staticmethod
    def can_approve_users(user: dict[str, Any] | None) -> bool:
        if not user:
            return False
        if user.get("is_developer"):
            return True
        eff = user.get("effective_permissions") or {}
        if (eff.get("personnel_org") or {}).get("approve"):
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
                "SELECT COUNT(*) AS c FROM personnel WHERE approval_status = 'pending' AND COALESCE(is_developer, 0) = 0"
            ).fetchone()["c"]
            return {"has_accounts": int(cnt) > 0, "pending_count": int(pending_cnt)}

    @classmethod
    def _issue_session(cls, conn: Any, person_id: int, remember_me: bool = True) -> tuple[str, int, str]:
        conn.execute("DELETE FROM user_sessions WHERE expires_at <= datetime('now')")
        days = SESSION_DAYS_REMEMBER if remember_me else SESSION_DAYS_DEFAULT
        token = secrets.token_urlsafe(32)
        token_hash = _hash_token(token)
        expires = (datetime.now(timezone.utc) + timedelta(days=days)).strftime("%Y-%m-%d %H:%M:%S")
        conn.execute(
            "INSERT INTO user_sessions (token_hash, personnel_id, expires_at) VALUES (?, ?, ?)",
            (token_hash, person_id, expires),
        )
        return token, days * 86400, token_hash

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
                    ("توسعه‌دهنده", "توسعه‌دهنده، راهبر کل سامانه جامع PM و مدیریت کامل پایگاه‌داده"),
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

            token, max_age, token_hash = cls._issue_session(conn, person_id, remember_me=remember_me)
            user = cls._get_person_by_id_conn(conn, person_id, session_token_hash=token_hash)
        log_event("INFO", "auth", f"Developer bootstrap account created: id={person_id}", user_id=person_id)
        return {"token": token, "max_age": max_age, "user": user}

    @classmethod
    def register_user(cls, payload: dict[str, Any]) -> dict[str, Any]:
        """Simplified registration form: essential fields only (first_name, last_name, personnel_code, password, optional phone)."""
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
            new_pid = int(cur.lastrowid)
            created = cls._get_person_by_id_conn(conn, new_pid)
        log_event("INFO", "auth", f"New user registration pending approval: {personnel_code}", user_id=new_pid)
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
                failed_login = True
            else:
                failed_login = False
                status = row["approval_status"] or "approved"
                if status == "pending":
                    raise PermissionError("حساب کاربری شما در انتظار تایید مدیر یا مسئول رده ۱ و ۲ است.")
                if status == "rejected" or int(row["is_active"]) != 1:
                    raise PermissionError("حساب کاربری شما غیرفعال یا رد شده است. با مدیر سیستم هماهنگ کنید.")

                token, max_age, token_hash = cls._issue_session(conn, int(row["id"]), remember_me=remember_me)
                user = cls._get_person_by_id_conn(conn, int(row["id"]), session_token_hash=token_hash)

        if failed_login:
            log_event("WARNING", "auth", f"Failed login attempt for username={uname}")
            raise PermissionError("شماره پرسنلی (نام کاربری) یا رمز عبور نادرست است.")

        log_event("INFO", "auth", f"User logged in id={user['id']}", user_id=int(user["id"]), session_prefix=token_hash[:10])
        return {"token": token, "max_age": max_age, "user": user}

    @classmethod
    def login_with_firebase(cls, uid: str, email: str = "", display_name: str = "", remember_me: bool = True) -> dict[str, Any]:
        if not uid:
            raise ValueError("شناسه احراز هویت معتبر نیست.")
        with get_connection() as conn:
            conn.execute(
                """
                INSERT INTO users (uid, email, display_name)
                VALUES (?, ?, ?)
                ON CONFLICT(uid) DO UPDATE SET email = excluded.email, display_name = excluded.display_name
                """,
                (uid, email or "", display_name or ""),
            )
            row = conn.execute("SELECT * FROM personnel WHERE firebase_uid = ? LIMIT 1", (uid,)).fetchone()
            if not row:
                raise PermissionError("حساب گوگل شما هنوز به هیچ شماره پرسنلی متصل نشده است. ابتدا با شماره پرسنلی ثبت‌نام کنید یا از مدیر بخواهید اتصال حساب را انجام دهد.")
            if int(row["is_active"] or 0) != 1 or (row["approval_status"] or "approved") != "approved":
                raise PermissionError("حساب کاربری شما هنوز تایید یا فعال نشده است.")
            token, max_age, token_hash = cls._issue_session(conn, int(row["id"]), remember_me=remember_me)
            user = cls._get_person_by_id_conn(conn, int(row["id"]), session_token_hash=token_hash)
            return {"token": token, "max_age": max_age, "user": user}

    @classmethod
    def authenticate_headers(cls, headers: dict[str, str] | None) -> dict[str, Any] | None:
        token = extract_session_token(headers)
        if not token:
            return None
        thash = _hash_token(token)
        with get_connection() as conn:
            sess = conn.execute(
                "SELECT personnel_id FROM user_sessions WHERE token_hash = ? AND expires_at > datetime('now')",
                (thash,),
            ).fetchone()
            if not sess:
                return None
            user = cls._get_person_by_id_conn(conn, int(sess["personnel_id"]), session_token_hash=thash)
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

    @classmethod
    def change_password_with_current(
        cls,
        identifier: str,
        current_password: str,
        new_password: str,
    ) -> dict[str, Any]:
        ident = str(identifier or "").strip()
        if not ident or not current_password or not new_password:
            raise ValueError("نام کاربری/کد پرسنلی، رمز عبور فعلی و رمز جدید الزامی است.")
        validate_password_complexity(new_password)
        if current_password == new_password:
            raise ValueError("رمز عبور جدید نمی‌تواند با رمز عبور فعلی یکسان باشد.")

        with get_connection() as conn:
            row = conn.execute(
                """
                SELECT id, username, personnel_code, password_hash, is_active, COALESCE(approval_status, 'approved') AS approval_status
                FROM personnel
                WHERE LOWER(COALESCE(username, '')) = LOWER(?) OR LOWER(personnel_code) = LOWER(?)
                LIMIT 1
                """,
                (ident, ident),
            ).fetchone()
            if not row or not verify_password(current_password, row["password_hash"]):
                raise PermissionError("نام کاربری یا رمز عبور فعلی نادرست است.")
            if int(row["is_active"] or 0) != 1 or row["approval_status"] != "approved":
                raise PermissionError("حساب کاربری فعال یا تاییدشده نیست.")
            new_hash = hash_password(new_password)
            conn.execute(
                """
                UPDATE personnel
                SET password_hash = ?, reset_code_hash = '', reset_code_expires_at = '', reset_issued_by = NULL,
                    updated_at = datetime('now')
                WHERE id = ?
                """,
                (new_hash, int(row["id"])),
            )
            pid = int(row["id"])
            uname = str(row["username"] or row["personnel_code"] or "")
        log_event("INFO", "auth", f"Password changed via current password for user={uname}", user_id=pid, username=uname, action_name="change_password_current")
        return {"changed": True, "username": uname}

    @classmethod
    def generate_recovery_code(cls, target_person_id: int, actor_user: dict[str, Any]) -> dict[str, Any]:
        if not cls.can_approve_users(actor_user):
            raise PermissionError("فقط مدیر مجاز یا توسعه‌دهنده می‌تواند کد بازیابی یک‌بارمصرف صادر کند.")
        raw_code = f"{secrets.token_hex(2).upper()}-{secrets.token_hex(2).upper()}"
        code_hash = hash_password(raw_code)
        expires_at = (datetime.now(timezone.utc) + timedelta(hours=24)).strftime("%Y-%m-%d %H:%M:%S")
        with get_connection() as conn:
            row = conn.execute(
                "SELECT id, first_name, last_name, personnel_code, username, is_developer FROM personnel WHERE id = ?",
                (int(target_person_id),),
            ).fetchone()
            if not row:
                raise ValueError("کاربر مورد نظر یافت نشد.")
            if int(row["is_developer"] or 0) == 1 and not actor_user.get("is_developer"):
                raise PermissionError("امکان صدور کد بازیابی برای حساب توسعه‌دهنده وجود ندارد.")
            if not can_manage_person(actor_user, int(target_person_id), conn):
                raise PermissionError("شما فقط برای پرسنل زیرمجموعه خود مجاز به صدور کد بازیابی هستید.")
            conn.execute(
                """
                UPDATE personnel
                SET reset_code_hash = ?, reset_code_expires_at = ?, reset_issued_by = ?, updated_at = datetime('now')
                WHERE id = ?
                """,
                (code_hash, expires_at, int(actor_user["id"]), int(target_person_id)),
            )
            target_name = f"{row['first_name']} {row['last_name']}".strip()
            pcode = str(row["personnel_code"])
        log_event(
            "INFO",
            "auth",
            f"Issued one-time recovery code for person={target_person_id} ({pcode})",
            user_id=int(actor_user["id"]),
            username=str(actor_user.get("username") or ""),
            action_name="issue_recovery_code",
        )
        return {
            "personnel_id": int(target_person_id),
            "personnel_code": pcode,
            "target_name": target_name,
            "recovery_code": raw_code,
            "expires_at": expires_at,
            "expires_at_jalali": iso_to_jalali_str(expires_at, with_time=True),
        }

    @classmethod
    def reset_password_with_recovery_code(
        cls,
        identifier: str,
        recovery_code: str,
        new_password: str,
    ) -> dict[str, Any]:
        ident = str(identifier or "").strip()
        code = str(recovery_code or "").strip().upper()
        if not ident or not code or not new_password:
            raise ValueError("شماره پرسنلی/نام کاربری، کد بازیابی یک‌بارمصرف و رمز جدید الزامی است.")
        validate_password_complexity(new_password)
        now_utc = datetime.now(timezone.utc).strftime("%Y-%m-%d %H:%M:%S")
        with get_connection() as conn:
            row = conn.execute(
                """
                SELECT id, username, personnel_code, reset_code_hash, reset_code_expires_at, is_active,
                       COALESCE(approval_status, 'approved') AS approval_status
                FROM personnel
                WHERE LOWER(COALESCE(username, '')) = LOWER(?) OR LOWER(personnel_code) = LOWER(?)
                LIMIT 1
                """,
                (ident, ident),
            ).fetchone()
            if not row:
                raise PermissionError("حساب کاربری با این مشخصات یافت نشد.")
            if int(row["is_active"] or 0) != 1 or row["approval_status"] != "approved":
                raise PermissionError("حساب کاربری غیرفعال است.")
            r_hash = str(row["reset_code_hash"] or "")
            r_exp = str(row["reset_code_expires_at"] or "")
            if not r_hash or not r_exp or r_exp <= now_utc:
                raise PermissionError("کد بازیابی معتبر یا فعالی برای این کاربر وجود ندارد یا منقضی شده است.")
            if not verify_password(code, r_hash):
                raise PermissionError("کد بازیابی یک‌بارمصرف نادرست است.")
            new_hash = hash_password(new_password)
            conn.execute(
                """
                UPDATE personnel
                SET password_hash = ?, reset_code_hash = '', reset_code_expires_at = '', reset_issued_by = NULL,
                    username = COALESCE(username, personnel_code), updated_at = datetime('now')
                WHERE id = ?
                """,
                (new_hash, int(row["id"])),
            )
            pid = int(row["id"])
            uname = str(row["username"] or row["personnel_code"] or "")
        log_event("INFO", "auth", f"Password reset via recovery code for user={uname}", user_id=pid, username=uname, action_name="reset_password_recovery_code")
        return {"changed": True, "username": uname}

    @classmethod
    def update_user_preferences(
        cls,
        person_id: int,
        preferred_lang_or_payload: str | dict[str, Any] | None = None,
        tz: str | None = None,
    ) -> dict[str, Any] | None:
        if isinstance(preferred_lang_or_payload, dict):
            preferred_lang = preferred_lang_or_payload.get("preferred_lang") or preferred_lang_or_payload.get("language")
            tz_input = preferred_lang_or_payload.get("timezone")
        else:
            preferred_lang = preferred_lang_or_payload
            tz_input = tz
        with get_connection() as conn:
            existing = conn.execute("SELECT preferred_lang, timezone FROM personnel WHERE id = ?", (int(person_id),)).fetchone()
            if not existing:
                raise ValueError("کاربر یافت نشد.")
            lang = preferred_lang if preferred_lang in ("fa", "en") else existing["preferred_lang"]
            timezone_val = (str(tz_input) if tz_input else str(existing["timezone"] or "Asia/Tehran")).strip()
            conn.execute(
                "UPDATE personnel SET preferred_lang = ?, timezone = ?, updated_at = datetime('now') WHERE id = ?",
                (lang, timezone_val, int(person_id)),
            )
            return cls._get_person_by_id_conn(conn, int(person_id))

    # ---------------- Granular Permissions & Overrides ----------------
    @classmethod
    def _build_effective_permissions(
        cls,
        conn: Any,
        person_row: Any,
        session_token_hash: str = "",
    ) -> tuple[dict[str, Any], dict[str, dict[str, bool]]]:
        """
        Resolve effective granular permissions merging:
          1) Role defaults (`org_roles.default_permissions_json`)
          2) User `personnel.permissions_json`
          3) User-level overrides (`user_permission_overrides` with `session_token_hash == ''`)
          4) Session-level overrides (`user_permission_overrides` with matching `session_token_hash`)
        """
        is_dev = bool(person_row["is_developer"])
        all_keys = [m["key"] for m in ALL_PERMISSION_MODULES]
        if is_dev:
            eff = {
                k: {act: True for act in ACTION_KEYS}
                for k in (all_keys + ["developer"])
            }
            return ADMIN_PERMISSIONS, eff

        role_raw = person_row["role_default_permissions_json"] if "role_default_permissions_json" in person_row else "{}"
        try:
            role_cfg = json.loads(role_raw or "{}") if isinstance(role_raw, str) else (role_raw or {})
        except (ValueError, TypeError):
            role_cfg = {}

        user_perms = _parse_permissions(person_row["permissions_json"])
        is_admin = bool(user_perms.get("is_admin"))
        allowed_modules = set(user_perms.get("modules") or [])

        eff: dict[str, dict[str, bool]] = {}
        role_actions = role_cfg.get("actions") if isinstance(role_cfg.get("actions"), dict) else {}

        for mkey in all_keys:
            if is_admin:
                eff[mkey] = {act: True for act in ACTION_KEYS}
                continue
            r_mod = role_actions.get(mkey) if isinstance(role_actions.get(mkey), dict) else {}
            in_user_mods = mkey in allowed_modules
            can_edit = bool(user_perms.get("can_edit", False))
            can_delete = bool(user_perms.get("can_delete", False))
            rank_val = person_row["role_rank"]
            can_appr = rank_val is not None and int(rank_val) in (1, 2)

            eff[mkey] = {
                "view": bool(in_user_mods),
                "create": bool(in_user_mods and (r_mod.get("create", can_edit) or can_edit)),
                "edit": bool(in_user_mods and (r_mod.get("edit", can_edit) or can_edit)),
                "delete": bool(in_user_mods and (r_mod.get("delete", can_delete) or can_delete)),
                "export": bool(in_user_mods and r_mod.get("export", False)),
                "import": bool(in_user_mods and r_mod.get("import", False)),
                "approve": bool(in_user_mods and r_mod.get("approve", can_appr)),
            }

        # Auto-enable Archive view for approved operational users unless explicitly overridden
        if "archive" in eff and not eff["archive"].get("view"):
            op_mods = ("em_logs", "work_orders", "storekeeper", "spare_parts", "admin_affairs", "personnel_org", "personal_events", "work_reports")
            if any(eff.get(om, {}).get("view") for om in op_mods):
                eff["archive"]["view"] = True

        # Apply user-level and session-level overrides from DB
        pid = int(person_row["id"])
        ov_rows = conn.execute(
            """
            SELECT * FROM user_permission_overrides
            WHERE personnel_id = ? AND (session_token_hash = '' OR session_token_hash = ?)
            ORDER BY (CASE WHEN session_token_hash = '' THEN 0 ELSE 1 END) ASC
            """,
            (pid, session_token_hash or ""),
        ).fetchall()
        for ov in ov_rows:
            mk = str(ov["module_key"])
            if mk == "developer" or mk not in all_keys:
                continue
            eff[mk] = {
                "view": bool(ov["can_view"]),
                "create": bool(ov["can_create"]),
                "edit": bool(ov["can_edit"]),
                "delete": bool(ov["can_delete"]),
                "export": bool(ov["can_export"]),
                "import": bool(ov["can_import"]),
                "approve": bool(ov["can_approve"]),
            }

        # Keep legacy `permissions.modules` synchronized with resolved view flags!
        resolved_modules = [k for k in all_keys if eff.get(k, {}).get("view")]
        user_perms["modules"] = resolved_modules
        return user_perms, eff

    @staticmethod
    def list_permission_overrides(personnel_id: int) -> list[dict[str, Any]]:
        with get_connection() as conn:
            rows = conn.execute(
                "SELECT * FROM user_permission_overrides WHERE personnel_id = ? ORDER BY session_token_hash ASC, module_key ASC",
                (int(personnel_id),),
            ).fetchall()
            return [dict(r) for r in rows]

    @staticmethod
    def list_active_sessions_for_person(personnel_id: int) -> list[dict[str, Any]]:
        with get_connection() as conn:
            rows = conn.execute(
                """
                SELECT token_hash, created_at, expires_at
                FROM user_sessions
                WHERE personnel_id = ? AND expires_at > datetime('now')
                ORDER BY created_at DESC
                """,
                (int(personnel_id),),
            ).fetchall()
            return [
                {
                    "session_token_hash": r["token_hash"],
                    "session_prefix": str(r["token_hash"])[:12],
                    "created_at": r["created_at"],
                    "expires_at": r["expires_at"],
                }
                for r in rows
            ]

    @classmethod
    def save_permission_overrides(
        cls,
        personnel_id: int,
        overrides: list[dict[str, Any]],
        session_token_hash: str = "",
        actor_user: dict[str, Any] | None = None,
    ) -> list[dict[str, Any]]:
        valid_keys = {m["key"] for m in ALL_PERMISSION_MODULES}
        with get_connection() as conn:
            target = conn.execute("SELECT id, is_developer FROM personnel WHERE id = ?", (int(personnel_id),)).fetchone()
            if not target:
                raise ValueError("کاربر مورد نظر یافت نشد.")
            if int(target["is_developer"] or 0) == 1:
                raise PermissionError("دسترسی حساب توسعه‌دهنده قابل محدودسازی نیست.")
            if actor_user and not can_manage_person(actor_user, int(personnel_id), conn):
                raise PermissionError("تغییر دسترسی فقط برای پرسنل زیرمجموعه مجاز است.")

            shash = str(session_token_hash or "").strip()
            conn.execute(
                "DELETE FROM user_permission_overrides WHERE personnel_id = ? AND session_token_hash = ?",
                (int(personnel_id), shash),
            )
            actor_eff = (actor_user or {}).get("effective_permissions") or {}
            actor_unrestricted = is_unrestricted_user(actor_user)
            for item in overrides:
                mk = str(item.get("module_key") or "").strip()
                if mk not in valid_keys:
                    continue
                if not actor_unrestricted and actor_user is not None:
                    a_mod = actor_eff.get(mk) or {}
                    c_view = bool(item.get("can_view")) and bool(a_mod.get("view"))
                    c_create = bool(item.get("can_create")) and bool(a_mod.get("create"))
                    c_edit = bool(item.get("can_edit")) and bool(a_mod.get("edit"))
                    c_delete = bool(item.get("can_delete")) and bool(a_mod.get("delete"))
                    c_export = bool(item.get("can_export")) and bool(a_mod.get("export"))
                    c_import = bool(item.get("can_import")) and bool(a_mod.get("import"))
                    c_approve = bool(item.get("can_approve")) and bool(a_mod.get("approve"))
                else:
                    c_view = bool(item.get("can_view"))
                    c_create = bool(item.get("can_create"))
                    c_edit = bool(item.get("can_edit"))
                    c_delete = bool(item.get("can_delete"))
                    c_export = bool(item.get("can_export"))
                    c_import = bool(item.get("can_import"))
                    c_approve = bool(item.get("can_approve"))

                conn.execute(
                    """
                    INSERT INTO user_permission_overrides
                    (personnel_id, session_token_hash, module_key, can_view, can_create, can_edit, can_delete, can_export, can_import, can_approve, notes, updated_at)
                    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'))
                    """,
                    (
                        int(personnel_id),
                        shash,
                        mk,
                        1 if c_view else 0,
                        1 if c_create else 0,
                        1 if c_edit else 0,
                        1 if c_delete else 0,
                        1 if c_export else 0,
                        1 if c_import else 0,
                        1 if c_approve else 0,
                        str(item.get("notes") or "").strip(),
                    ),
                )
            ArchiveRepository.record_archive(
                conn,
                category="personnel_admin",
                action_type="edited",
                entity_type="permission_override",
                entity_id=int(personnel_id),
                doc_number=f"PERM-{personnel_id}",
                title="به‌روزرسانی دسترسی‌های پرسنل",
                summary=f"تغییر سطح دسترسی پرسنل #{personnel_id} ({len(overrides)} ماژول)",
                actor_user=actor_user,
                channel="form_edit",
                details={"target_personnel_id": int(personnel_id), "modules_count": len(overrides)},
            )

        log_event(
            "INFO",
            "permissions",
            f"Updated granular permission overrides for person={personnel_id} session_scope={'user' if not shash else shash[:10]}",
            user_id=actor_user.get("id") if actor_user else None,
            params={"target_id": personnel_id, "count": len(overrides)},
        )
        return cls.list_permission_overrides(int(personnel_id))

    # ---------------- Pending User Approvals ----------------
    @classmethod
    def list_pending_approvals(cls, actor_user: dict[str, Any] | None = None) -> list[dict[str, Any]]:
        people = cls.list_personnel(include_developer=False, actor_user=actor_user)
        return [p for p in people if p.get("approval_status") == "pending"]

    @classmethod
    def approve_user(cls, person_id: int, approver_user: dict[str, Any], payload: dict[str, Any]) -> dict[str, Any]:
        if not cls.can_approve_users(approver_user):
            raise PermissionError("فقط مدیر سیستم یا مسئولین سلسله‌مراتب مجاز با حق تایید مجاز به تایید کاربران جدید هستند.")

        action = str(payload.get("action") or "approve").strip().lower()
        with get_connection() as conn:
            existing = conn.execute("SELECT * FROM personnel WHERE id = ?", (person_id,)).fetchone()
            if not existing:
                raise ValueError("کاربر مورد نظر یافت نشد.")
            if int(existing["is_developer"] or 0) == 1:
                raise PermissionError("حساب توسعه‌دهنده قابل تغییر یا رد شدن از این مسیر نیست.")
            if not is_unrestricted_user(approver_user):
                allowed_units = get_allowed_org_unit_ids(approver_user, conn)
                ex_unit = existing["org_unit_id"]
                if ex_unit is not None and allowed_units is not None and int(ex_unit) not in allowed_units:
                    raise PermissionError("شما فقط مجاز به تایید یا رد پرسنل واحدهای زیرمجموعه خود هستید.")
                if ex_unit is None and int(approver_user.get("role_rank") or 99) > 2:
                    raise PermissionError("کاربر جدید هنوز به واحد زیرمجموعه شما اختصاص نیافته است.")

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
            ArchiveRepository.record_archive(
                conn,
                category="personnel_admin",
                action_type="reviewed",
                entity_type="personnel",
                entity_id=person_id,
                doc_number=str(updated.get("personnel_code") or ""),
                title=f"بررسی ثبت‌نام کاربر: {updated.get('full_name') or ''}",
                summary=f"{'تایید' if action != 'reject' else 'رد'} عضویت {updated.get('full_name') or ''}",
                actor_user=approver_user,
                channel="admin_review",
                org_unit_id=updated.get("org_unit_id"),
                details={"target_personnel_id": person_id, "action": action},
            )
        log_event("INFO", "permissions", f"Approval action={action} for person={person_id}", user_id=int(approver_user["id"]))
        return updated

    # ---------------- Leave & Shift Swap / Replacement ----------------
    @staticmethod
    def _calc_leave_hours(start_date: str, end_date: str, start_time: str, end_time: str, explicit_hours: Any = None) -> float:
        try:
            if explicit_hours not in (None, "", 0, "0"):
                val = float(explicit_hours)
                if val > 0:
                    return round(val, 2)
        except (TypeError, ValueError):
            pass
        try:
            d1 = datetime.strptime(start_date[:10], "%Y-%m-%d").date()
            d2 = datetime.strptime(end_date[:10], "%Y-%m-%d").date()
            days = max(1, (d2 - d1).days + 1)
            if days == 1 and start_time and end_time and not (start_time == "00:00" and end_time == "23:59"):
                sh, sm = [int(x) for x in start_time.split(":")[:2]]
                eh, em = [int(x) for x in end_time.split(":")[:2]]
                mins = (eh * 60 + em) - (sh * 60 + sm)
                if mins <= 0:
                    mins += 24 * 60
                return round(max(0.5, mins / 60.0), 2)
            return round(days * 8.0, 2)
        except Exception:
            return 8.0

    @classmethod
    def get_subordinate_ids(cls, manager_id: int) -> set[int]:
        """Collect all direct and indirect subordinate personnel IDs under `manager_id`."""
        with get_connection() as conn:
            rows = conn.execute("SELECT id, supervisor_id FROM personnel WHERE COALESCE(is_developer, 0) = 0").fetchall()
        children: dict[int, list[int]] = {}
        for r in rows:
            sup = r["supervisor_id"]
            if sup:
                children.setdefault(int(sup), []).append(int(r["id"]))
        seen: set[int] = set()
        stack = list(children.get(int(manager_id), []))
        while stack:
            cid = stack.pop()
            if cid in seen or cid == int(manager_id):
                continue
            seen.add(cid)
            stack.extend(children.get(cid, []))
        return seen

    @classmethod
    def get_scoped_replacement_candidates(cls, personnel_id: int) -> list[dict[str, Any]]:
        """
        Return replacement candidates strictly scoped to:
          - Same organizational unit (org_unit_id) OR same discipline when unassigned to unit
          - Peer hierarchy rank (abs(cand_rank - req_rank) <= 1, never proposing rank 1-2 senior executives for rank >= 3 staff)
          - Active, approved, non-developer, and not self
        """
        with get_connection() as conn:
            req = conn.execute(
                """
                SELECT p.id, p.org_unit_id, p.discipline_scope, COALESCE(r.hierarchy_rank, 6) AS role_rank
                FROM personnel p
                LEFT JOIN org_roles r ON r.id = p.role_id
                WHERE p.id = ?
                """,
                (int(personnel_id),),
            ).fetchone()
            if not req:
                return []
            req_unit = req["org_unit_id"]
            req_rank = int(req["role_rank"] or 6)
            req_disc = str(req["discipline_scope"] or "همه").strip()

            rows = conn.execute(
                """
                SELECT p.id, p.first_name, p.last_name, p.personnel_code, p.org_unit_id,
                       p.discipline_scope, COALESCE(r.hierarchy_rank, 6) AS role_rank,
                       r.title AS role_title, ou.name AS org_unit_name, sc.code AS shift_code
                FROM personnel p
                LEFT JOIN org_roles r ON r.id = p.role_id
                LEFT JOIN org_units ou ON ou.id = p.org_unit_id
                LEFT JOIN shift_codes sc ON sc.id = p.shift_code_id
                WHERE p.id != ?
                  AND COALESCE(p.is_developer, 0) = 0
                  AND p.is_active = 1
                  AND COALESCE(p.approval_status, 'approved') = 'approved'
                ORDER BY COALESCE(r.hierarchy_rank, 6) ASC, p.first_name ASC
                """,
                (int(personnel_id),),
            ).fetchall()

        candidates: list[dict[str, Any]] = []
        for r in rows:
            cand_rank = int(r["role_rank"] or 6)
            if abs(cand_rank - req_rank) > 1:
                continue
            if req_rank >= 3 and cand_rank <= 2:
                continue
            if req_unit is not None:
                if r["org_unit_id"] != req_unit:
                    continue
            else:
                cand_disc = str(r["discipline_scope"] or "همه").strip()
                if req_disc != "همه" and cand_disc != "همه" and cand_disc != req_disc:
                    continue
            d = dict(r)
            d["full_name"] = f"{d['first_name']} {d['last_name']}".strip()
            candidates.append(d)
        return candidates

    @staticmethod
    def list_leave_swaps(
        personnel_id: int | None = None,
        actor_user: dict[str, Any] | None = None,
    ) -> list[dict[str, Any]]:
        with get_connection() as conn:
            sql = """
                SELECT ls.*,
                       (p.first_name || ' ' || p.last_name) AS personnel_name,
                       p.personnel_code AS personnel_code,
                       p.org_unit_id AS personnel_org_unit_id,
                       p.supervisor_id AS personnel_supervisor_id,
                       (rep.first_name || ' ' || rep.last_name) AS replacement_name,
                       rep.personnel_code AS replacement_code,
                       sc.code AS shift_code,
                       (appr.first_name || ' ' || appr.last_name) AS approved_by_name
                FROM personnel_leave_swaps ls
                JOIN personnel p ON p.id = ls.personnel_id
                LEFT JOIN personnel rep ON rep.id = ls.replacement_personnel_id
                LEFT JOIN shift_codes sc ON sc.id = ls.shift_code_id
                LEFT JOIN personnel appr ON appr.id = ls.approved_by
                WHERE COALESCE(p.is_developer, 0) = 0
            """
            params: list[Any] = []
            if personnel_id is not None:
                sql += " AND (ls.personnel_id = ? OR ls.replacement_personnel_id = ?)"
                params.extend([int(personnel_id), int(personnel_id)])
            if actor_user and not is_unrestricted_user(actor_user):
                allowed_pids = get_subordinate_person_ids(actor_user, conn)
                if not allowed_pids:
                    return []
                ph = ",".join("?" for _ in allowed_pids)
                pids_list = sorted(allowed_pids)
                sql += f" AND (ls.personnel_id IN ({ph}) OR ls.replacement_personnel_id IN ({ph}))"
                params.extend(pids_list + pids_list)
            sql += " ORDER BY ls.start_date DESC, ls.id DESC"
            rows = conn.execute(sql, params).fetchall()
            out: list[dict[str, Any]] = []
            for r in rows:
                d = dict(r)
                d["start_date_jalali"] = iso_to_jalali_str(d.get("start_date"))
                d["end_date_jalali"] = iso_to_jalali_str(d.get("end_date"))
                if not d.get("total_hours"):
                    d["total_hours"] = PersonnelRepository._calc_leave_hours(
                        str(d.get("start_date") or ""),
                        str(d.get("end_date") or ""),
                        str(d.get("start_time") or "00:00"),
                        str(d.get("end_time") or "23:59"),
                    )
                out.append(d)
            return out

    @classmethod
    def create_leave_swap(cls, payload: dict[str, Any], actor_user: dict[str, Any] | None = None) -> dict[str, Any]:
        is_approver = cls.can_approve_users(actor_user)
        requested_pid = payload.get("personnel_id")
        if actor_user and not is_approver:
            actor_id = int(actor_user["id"])
            if requested_pid and int(requested_pid) != actor_id:
                sub_ids = cls.get_subordinate_ids(actor_id)
                if int(requested_pid) not in sub_ids:
                    raise PermissionError("ثبت مرخصی یا جابه‌جایی شیفت فقط برای خود کاربر یا زیرمجموعه‌های تحت سرپرستی مجاز است.")
                pid = int(requested_pid)
            else:
                pid = actor_id
        else:
            pid = int(requested_pid or (actor_user["id"] if actor_user else 0))

        if not pid:
            raise ValueError("پرسنل متقاضی مرخصی یا جابه‌جایی باید مشخص باشد.")
        rep_id = payload.get("replacement_personnel_id")
        rep_id = int(rep_id) if rep_id not in ("", None, 0, "0") else None
        if rep_id == pid:
            raise ValueError("فرد جایگزین نمی‌تواند همان فرد متقاضی باشد.")

        if rep_id is not None:
            allowed_reps = {int(c["id"]) for c in cls.get_scoped_replacement_candidates(pid)}
            if rep_id not in allowed_reps:
                raise ValueError("فرد جایگزین انتخاب‌شده باید در همان واحد سازمانی و هم‌رده سلسله‌مراتبی متقاضی باشد.")

        req_type = str(payload.get("request_type") or "leave").strip()
        if req_type not in ("leave", "shift_swap"):
            req_type = "leave"
        start_date = normalize_to_iso_date(str(payload.get("start_date") or "").strip())[:10]
        end_date = normalize_to_iso_date(str(payload.get("end_date") or start_date).strip())[:10]
        if not start_date:
            raise ValueError("تاریخ شروع مرخصی یا جابه‌جایی الزامی است.")
        if end_date < start_date:
            raise ValueError("تاریخ پایان نمی‌تواند قبل از تاریخ شروع باشد.")

        shift_code_id = payload.get("shift_code_id")
        shift_code_id = int(shift_code_id) if shift_code_id not in ("", None, 0, "0") else None
        slot_key = str(payload.get("slot_key") or "").strip()
        start_time = str(payload.get("start_time") or "00:00").strip()[:5]
        end_time = str(payload.get("end_time") or "23:59").strip()[:5]
        total_hours = cls._calc_leave_hours(start_date, end_date, start_time, end_time, payload.get("total_hours"))
        reason = str(payload.get("reason") or "").strip()

        status = "approved" if (is_approver and payload.get("status") == "approved") else "pending"
        if is_approver and payload.get("status") in ("pending", "approved", "rejected"):
            status = str(payload["status"])

        with get_connection() as conn:
            p_chk = conn.execute("SELECT is_developer FROM personnel WHERE id = ?", (pid,)).fetchone()
            if not p_chk or int(p_chk["is_developer"] or 0) == 1:
                raise ValueError("پرسنل انتخاب‌شده معتبر نیست.")
            if rep_id:
                r_chk = conn.execute("SELECT is_developer FROM personnel WHERE id = ?", (rep_id,)).fetchone()
                if not r_chk or int(r_chk["is_developer"] or 0) == 1:
                    raise ValueError("فرد جایگزین انتخاب‌شده معتبر نیست.")

            cur = conn.execute(
                """
                INSERT INTO personnel_leave_swaps
                (personnel_id, replacement_personnel_id, request_type, shift_code_id, slot_key,
                 start_date, end_date, start_time, end_time, total_hours, status, reason, approved_by, created_at)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'))
                """,
                (
                    pid,
                    rep_id,
                    req_type,
                    shift_code_id,
                    slot_key,
                    start_date,
                    end_date,
                    start_time,
                    end_time,
                    total_hours,
                    status,
                    reason,
                    int(actor_user["id"]) if (actor_user and status == "approved") else None,
                ),
            )
            new_id = int(cur.lastrowid)
            ArchiveRepository.record_archive(
                conn,
                category="leave_swap",
                action_type="created",
                entity_type="leave_swap",
                entity_id=new_id,
                doc_number=f"LS-{new_id}",
                title=f"ثبت درخواست {'جابه‌جایی شیفت' if req_type == 'shift_swap' else 'مرخصی'}",
                summary=f"ثبت درخواست {total_hours} ساعته از {iso_to_jalali_str(start_date)} تا {iso_to_jalali_str(end_date)}",
                actor_user=actor_user,
                channel="form_create",
                details={"target_personnel_id": pid, "request_type": req_type, "total_hours": total_hours, "status": status},
                event_date=start_date,
            )
        log_event(
            "INFO",
            "shifts_leave",
            f"Created {req_type} id={new_id} for person={pid} replacement={rep_id} ({start_date}..{end_date}, {total_hours}h)",
            user_id=actor_user.get("id") if actor_user else None,
            username=str(actor_user.get("username") or "") if actor_user else "",
            action_name="create_leave_swap",
        )
        for item in cls.list_leave_swaps(personnel_id=pid):
            if int(item["id"]) == new_id:
                return item
        return {}

    @classmethod
    def update_leave_swap_status(cls, swap_id: int, status: str, actor_user: dict[str, Any] | None = None) -> dict[str, Any]:
        if status not in ("approved", "rejected", "pending"):
            raise ValueError("وضعیت معتبر نیست.")
        with get_connection() as conn:
            row = conn.execute("SELECT personnel_id FROM personnel_leave_swaps WHERE id = ?", (int(swap_id),)).fetchone()
            if not row:
                raise ValueError("درخواست مرخصی/جابه‌جایی یافت نشد.")
            pid = int(row["personnel_id"])

        if actor_user:
            from .scope_helper import can_manage_person, user_can

            is_top_approver = cls.can_approve_users(actor_user)
            actor_id = int(actor_user["id"])
            has_approve_perm = user_can(actor_user, "admin_affairs", "approve") or user_can(
                actor_user, "personnel_org", "approve"
            )
            if not is_top_approver:
                with get_connection() as conn:
                    scoped_ok = has_approve_perm and can_manage_person(actor_user, pid, conn)
                sub_ids = cls.get_subordinate_ids(actor_id)
                if (not scoped_ok and pid not in sub_ids) or (pid == actor_id and not actor_user.get("is_developer")):
                    raise PermissionError("فقط سرپرست بالادستی یا مدیر مجاز می‌تواند وضعیت این درخواست را تایید یا رد کند.")

        with get_connection() as conn:
            conn.execute(
                "UPDATE personnel_leave_swaps SET status = ?, approved_by = ? WHERE id = ?",
                (status, int(actor_user["id"]) if actor_user else None, int(swap_id)),
            )
            ArchiveRepository.record_archive(
                conn,
                category="leave_swap",
                action_type="reviewed",
                entity_type="leave_swap",
                entity_id=int(swap_id),
                doc_number=f"LS-{swap_id}",
                title=f"بررسی درخواست مرخصی/جابه‌جایی #{swap_id}",
                summary=f"تغییر وضعیت درخواست #{swap_id} به {status}",
                actor_user=actor_user,
                channel="admin_review",
                details={"target_personnel_id": pid, "status": status},
            )
        log_event(
            "INFO",
            "shifts_leave",
            f"Updated leave_swap id={swap_id} status={status}",
            user_id=actor_user.get("id") if actor_user else None,
            username=str(actor_user.get("username") or "") if actor_user else "",
            action_name="update_leave_swap_status",
        )
        for item in cls.list_leave_swaps(personnel_id=pid):
            if int(item["id"]) == int(swap_id):
                return item
        return {}

    @staticmethod
    def delete_leave_swap(swap_id: int, actor_user: dict[str, Any] | None = None) -> bool:
        with get_connection() as conn:
            row = conn.execute("SELECT personnel_id, request_type FROM personnel_leave_swaps WHERE id = ?", (int(swap_id),)).fetchone()
            cur = conn.execute("DELETE FROM personnel_leave_swaps WHERE id = ?", (int(swap_id),))
            deleted = cur.rowcount > 0
            if deleted and row:
                ArchiveRepository.record_archive(
                    conn,
                    category="leave_swap",
                    action_type="deleted",
                    entity_type="leave_swap",
                    entity_id=int(swap_id),
                    doc_number=f"LS-{swap_id}",
                    title=f"حذف درخواست #{swap_id}",
                    summary="حذف درخواست مرخصی / جابه‌جایی شیفت",
                    actor_user=actor_user,
                    channel="form_edit",
                    details={"target_personnel_id": row["personnel_id"], "request_type": row["request_type"]},
                )
            return deleted

    # ---------------- Organizational Structure Tree (org_units) ----------------
    @staticmethod
    def list_org_units_flat(actor_user: dict[str, Any] | None = None) -> list[dict[str, Any]]:
        with get_connection() as conn:
            rows = conn.execute(
                """
                SELECT u.*,
                       r.title AS manager_role_title,
                       p.name AS parent_name,
                       (SELECT COUNT(*) FROM personnel per WHERE per.org_unit_id = u.id AND COALESCE(per.is_developer, 0) = 0) AS personnel_count
                FROM org_units u
                LEFT JOIN org_roles r ON r.id = u.manager_role_id
                LEFT JOIN org_units p ON p.id = u.parent_id
                WHERE u.code != 'ORG-DEV'
                ORDER BY COALESCE(u.parent_id, 0) ASC, u.sort_order ASC, u.id ASC
                """
            ).fetchall()
            allowed_units = get_allowed_org_unit_ids(actor_user, conn) if actor_user else None
            out = [dict(row) for row in rows]
            if allowed_units is not None:
                out = [u for u in out if int(u["id"]) in allowed_units]
            return out

    @classmethod
    def list_org_units_tree(
        cls,
        include_developer: bool = False,
        actor_user: dict[str, Any] | None = None,
    ) -> list[dict[str, Any]]:
        flat = cls.list_org_units_flat(actor_user=actor_user)
        staff = cls.list_personnel(include_developer=include_developer, actor_user=actor_user)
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
    def save_org_unit(payload: dict[str, Any], actor_user: dict[str, Any] | None = None) -> dict[str, Any]:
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
            if actor_user and not is_unrestricted_user(actor_user):
                allowed_units = get_allowed_org_unit_ids(actor_user, conn)
                if allowed_units is not None:
                    if unit_id and int(unit_id) not in allowed_units:
                        raise PermissionError("شما فقط مجاز به ویرایش واحدهای زیرمجموعه خود هستید.")
                    if parent_id is None or parent_id not in allowed_units:
                        raise PermissionError("واحد جدید یا ویرایش‌شده باید زیرمجموعه واحد مجاز شما باشد.")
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
    def delete_org_unit(unit_id: int, actor_user: dict[str, Any] | None = None) -> bool:
        with get_connection() as conn:
            if actor_user and not is_unrestricted_user(actor_user):
                allowed_units = get_allowed_org_unit_ids(actor_user, conn)
                if allowed_units is not None and int(unit_id) not in allowed_units:
                    raise PermissionError("حذف واحدهای خارج از محدوده زیرمجموعه مجاز نیست.")
            cur = conn.execute("DELETE FROM org_units WHERE id = ? AND code != 'ORG-DEV'", (unit_id,))
            return cur.rowcount > 0

    # ---------------- Roles Hierarchy ----------------
    @staticmethod
    def list_roles(include_developer_role: bool = False, actor_user: dict[str, Any] | None = None) -> list[dict[str, Any]]:
        with get_connection() as conn:
            sql = """
                SELECT r.*, p.title AS parent_role_title
                FROM org_roles r
                LEFT JOIN org_roles p ON p.id = r.parent_role_id
            """
            if not include_developer_role:
                sql += " WHERE r.title != 'توسعه‌دهنده'"
            sql += " ORDER BY r.hierarchy_rank ASC, r.id ASC"
            rows = conn.execute(sql).fetchall()
            out = []
            my_rank = int(actor_user.get("role_rank") or 99) if (actor_user and not is_unrestricted_user(actor_user)) else None
            for r in rows:
                d = dict(r)
                if my_rank is not None and int(d.get("hierarchy_rank") or 99) < my_rank:
                    continue
                try:
                    d["default_permissions"] = json.loads(d.get("default_permissions_json") or "{}")
                except (ValueError, TypeError):
                    d["default_permissions"] = {}
                out.append(d)
            return out

    @staticmethod
    def save_role(payload: dict[str, Any], actor_user: dict[str, Any] | None = None) -> dict[str, Any]:
        title = str(payload.get("title") or "").strip()
        if not title:
            raise ValueError("عنوان سمت نمی‌تواند خالی باشد.")
        rank = int(payload.get("hierarchy_rank") or 5)
        if actor_user and not is_unrestricted_user(actor_user):
            my_rank = int(actor_user.get("role_rank") or 99)
            if rank <= my_rank:
                raise PermissionError("شما فقط مجاز به تعریف یا ویرایش سمت‌هایی پایین‌تر از رده خود هستید.")
        parent_id = payload.get("parent_role_id")
        parent_id = int(parent_id) if parent_id not in ("", None, 0, "0") else None
        duties = str(payload.get("default_duties") or "").strip()
        role_id = payload.get("id")
        def_perms = payload.get("default_permissions")
        def_perms_json = json.dumps(def_perms, ensure_ascii=False) if isinstance(def_perms, dict) else "{}"

        with get_connection() as conn:
            dup = conn.execute(
                "SELECT id FROM org_roles WHERE LOWER(title) = LOWER(?) AND id != ?",
                (title, int(role_id or 0)),
            ).fetchone()
            if dup:
                raise ValueError("این عنوان سمت / شغل قبلاً در لیست ثبت شده است.")
            if role_id:
                if actor_user and not is_unrestricted_user(actor_user):
                    ex_role = conn.execute("SELECT hierarchy_rank FROM org_roles WHERE id = ?", (int(role_id),)).fetchone()
                    if ex_role and int(ex_role["hierarchy_rank"] or 99) <= int(actor_user.get("role_rank") or 99):
                        raise PermissionError("ویرایش سمت‌های بالادستی یا هم‌رده مجاز نیست.")
                conn.execute(
                    """
                    UPDATE org_roles
                    SET title = ?, hierarchy_rank = ?, parent_role_id = ?, default_duties = ?,
                        default_permissions_json = COALESCE(?, default_permissions_json)
                    WHERE id = ?
                    """,
                    (title, rank, parent_id, duties, def_perms_json if def_perms is not None else None, int(role_id)),
                )
                target_id = int(role_id)
            else:
                cur = conn.execute(
                    "INSERT INTO org_roles (title, hierarchy_rank, parent_role_id, default_duties, default_permissions_json) VALUES (?, ?, ?, ?, ?)",
                    (title, rank, parent_id, duties, def_perms_json),
                )
                target_id = int(cur.lastrowid)
            row = conn.execute("SELECT * FROM org_roles WHERE id = ?", (target_id,)).fetchone()
            d = dict(row)
            try:
                d["default_permissions"] = json.loads(d.get("default_permissions_json") or "{}")
            except (ValueError, TypeError):
                d["default_permissions"] = {}
            return d

    @staticmethod
    def delete_role(role_id: int, actor_user: dict[str, Any] | None = None) -> bool:
        with get_connection() as conn:
            role_row = conn.execute("SELECT title, hierarchy_rank FROM org_roles WHERE id = ?", (role_id,)).fetchone()
            if role_row and role_row["title"] == "توسعه‌دهنده":
                raise ValueError("سمت اصلی «توسعه‌دهنده» قابل حذف نیست.")
            if role_row and actor_user and not is_unrestricted_user(actor_user):
                if int(role_row["hierarchy_rank"] or 99) <= int(actor_user.get("role_rank") or 99):
                    raise PermissionError("حذف سمت‌های بالادستی یا هم‌رده مجاز نیست.")
            cur = conn.execute("DELETE FROM org_roles WHERE id = ?", (role_id,))
            return cur.rowcount > 0

    # ---------------- Legacy/Fixed Shifts ----------------
    @staticmethod
    def list_shifts() -> list[dict[str, Any]]:
        with get_connection() as conn:
            rows = conn.execute("SELECT * FROM shifts ORDER BY id ASC").fetchall()
            return [dict(r) for r in rows]

    @staticmethod
    def save_shift(payload: dict[str, Any], actor_user: dict[str, Any] | None = None) -> dict[str, Any]:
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
            ArchiveRepository.record_archive(
                conn,
                category="shifts",
                action_type="edited" if shift_id else "created",
                entity_type="shift",
                entity_id=target_id,
                doc_number=f"SH-{target_id}",
                title=f"شیفت {name}",
                summary=f"{'ویرایش' if shift_id else 'تعریف'} شیفت کاری «{name}» ({start_time} تا {end_time})",
                actor_user=actor_user,
                channel="form_edit" if shift_id else "form_create",
                details={"name": name, "start_time": start_time, "end_time": end_time},
            )
            row = conn.execute("SELECT * FROM shifts WHERE id = ?", (target_id,)).fetchone()
            return dict(row)

    @staticmethod
    def delete_shift(shift_id: int, actor_user: dict[str, Any] | None = None) -> bool:
        with get_connection() as conn:
            row = conn.execute("SELECT name FROM shifts WHERE id = ?", (shift_id,)).fetchone()
            cur = conn.execute("DELETE FROM shifts WHERE id = ?", (shift_id,))
            deleted = cur.rowcount > 0
            if deleted and row:
                ArchiveRepository.record_archive(
                    conn,
                    category="shifts",
                    action_type="deleted",
                    entity_type="shift",
                    entity_id=int(shift_id),
                    doc_number=f"SH-{shift_id}",
                    title=f"حذف شیفت {row['name']}",
                    summary=f"شیفت «{row['name']}» حذف شد.",
                    actor_user=actor_user,
                    channel="form_edit",
                )
            return deleted

    # ---------------- Personnel ----------------
    @staticmethod
    def _enrich_person_row(
        row: Any,
        permissions: dict[str, Any] | None = None,
        effective_permissions: dict[str, dict[str, bool]] | None = None,
        session_prefix: str = "",
    ) -> dict[str, Any]:
        item = dict(row)
        item.pop("role_default_permissions_json", None)
        item["full_name"] = f"{item['first_name']} {item['last_name']}".strip()
        item["has_login"] = bool(item["has_login"])
        item["is_active"] = bool(item["is_active"])
        item["is_developer"] = bool(item.get("is_developer"))
        item["hide_parts_detail"] = bool(item.get("hide_parts_detail"))
        item["scoped_asset_ids"] = parse_scoped_asset_ids(item.get("scoped_asset_ids"))
        item["scoped_org_unit_ids"] = parse_scoped_unit_ids(item.get("scoped_org_unit_ids"))
        item["approval_chain"] = _parse_approval_chain(item.get("approval_chain_json"))
        item.pop("approval_chain_json", None)
        item["discipline_scope"] = str(item.get("discipline_scope") or "همه")
        item["preferred_lang"] = str(item.get("preferred_lang") or "fa")
        item["timezone"] = str(item.get("timezone") or "Asia/Tehran")
        try:
            item["custom_fields"] = json.loads(item.get("custom_fields") or "{}")
        except (ValueError, TypeError):
            item["custom_fields"] = {}
        raw_p = item.pop("permissions_json", None)
        item["permissions"] = permissions if permissions is not None else _parse_permissions(raw_p)
        if effective_permissions is not None:
            item["effective_permissions"] = effective_permissions
        if session_prefix:
            item["session_prefix"] = session_prefix
        return item

    @classmethod
    def _get_person_by_id_conn(cls, conn: Any, person_id: int, session_token_hash: str = "") -> dict[str, Any] | None:
        row = conn.execute(
            """
            SELECT p.id, p.first_name, p.last_name, p.personnel_code, p.role_id, p.shift_id, p.shift_code_id,
                   p.org_unit_id, p.supervisor_id, p.permission_group_id,
                   p.responsibilities, p.discipline_scope, p.scoped_org_unit_ids, p.scoped_asset_ids,
                   p.approval_chain_json, p.hide_parts_detail, p.phone, p.username, p.firebase_uid, p.permissions_json,
                   p.preferred_lang, p.timezone, p.custom_fields,
                   p.is_developer, p.is_active,
                   COALESCE(p.approval_status, 'approved') AS approval_status, p.approved_by,
                   p.created_at, p.updated_at,
                   (p.password_hash IS NOT NULL AND p.username IS NOT NULL) AS has_login,
                   r.title AS role_title, r.hierarchy_rank AS role_rank,
                   r.default_permissions_json AS role_default_permissions_json,
                   s.name AS shift_name, s.start_time AS shift_start, s.end_time AS shift_end,
                   sc.code AS shift_code, sc.label AS shift_code_label, st.name AS shift_type_name,
                   ou.name AS org_unit_name, ou.division AS org_unit_division,
                   pg.name AS permission_group_name,
                   (sup.first_name || ' ' || sup.last_name) AS supervisor_name
            FROM personnel p
            LEFT JOIN org_roles r ON r.id = p.role_id
            LEFT JOIN shifts s ON s.id = p.shift_id
            LEFT JOIN shift_codes sc ON sc.id = p.shift_code_id
            LEFT JOIN shift_types st ON st.id = sc.shift_type_id
            LEFT JOIN org_units ou ON ou.id = p.org_unit_id
            LEFT JOIN permission_groups pg ON pg.id = p.permission_group_id
            LEFT JOIN personnel sup ON sup.id = p.supervisor_id
            WHERE p.id = ?
            """,
            (person_id,),
        ).fetchone()
        if not row:
            return None
        perms, eff = cls._build_effective_permissions(conn, row, session_token_hash=session_token_hash)
        return cls._enrich_person_row(
            row,
            permissions=perms,
            effective_permissions=eff,
            session_prefix=session_token_hash[:12] if session_token_hash else "",
        )

    @classmethod
    def get_effective_asset_ids_for_person(cls, person_id: int, conn: Any = None) -> list[int]:
        def _run(c: Any) -> list[int]:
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
    def list_personnel(
        cls,
        include_developer: bool = False,
        actor_user: dict[str, Any] | None = None,
    ) -> list[dict[str, Any]]:
        """Always excludes stealth Developer account and enforces strict subordinate/unit scoping for non-admin actors."""
        with get_connection() as conn:
            where_dev = "" if include_developer else "WHERE COALESCE(p.is_developer, 0) = 0"
            rows = conn.execute(
                f"""
                SELECT p.id, p.first_name, p.last_name, p.personnel_code, p.role_id, p.shift_id, p.shift_code_id,
                       p.org_unit_id, p.supervisor_id, p.permission_group_id,
                       p.responsibilities, p.discipline_scope, p.scoped_org_unit_ids, p.scoped_asset_ids,
                       p.approval_chain_json, p.hide_parts_detail, p.phone, p.username, p.firebase_uid, p.permissions_json,
                       p.preferred_lang, p.timezone, p.custom_fields,
                       p.is_developer, p.is_active,
                       COALESCE(p.approval_status, 'approved') AS approval_status, p.approved_by,
                       p.created_at, p.updated_at,
                       (p.password_hash IS NOT NULL AND p.username IS NOT NULL) AS has_login,
                       r.title AS role_title, r.hierarchy_rank AS role_rank,
                       r.default_permissions_json AS role_default_permissions_json,
                       s.name AS shift_name, s.start_time AS shift_start, s.end_time AS shift_end,
                       sc.code AS shift_code, sc.label AS shift_code_label, st.name AS shift_type_name,
                       ou.name AS org_unit_name, ou.division AS org_unit_division,
                       pg.name AS permission_group_name,
                       (sup.first_name || ' ' || sup.last_name) AS supervisor_name
                FROM personnel p
                LEFT JOIN org_roles r ON r.id = p.role_id
                LEFT JOIN shifts s ON s.id = p.shift_id
                LEFT JOIN shift_codes sc ON sc.id = p.shift_code_id
                LEFT JOIN shift_types st ON st.id = sc.shift_type_id
                LEFT JOIN org_units ou ON ou.id = p.org_unit_id
                LEFT JOIN permission_groups pg ON pg.id = p.permission_group_id
                LEFT JOIN personnel sup ON sup.id = p.supervisor_id
                {where_dev}
                ORDER BY (CASE WHEN p.approval_status = 'pending' THEN 0 ELSE 1 END) ASC,
                         COALESCE(r.hierarchy_rank, 99) ASC, p.id ASC
                """
            ).fetchall()

            allowed_person_ids = get_subordinate_person_ids(actor_user, conn) if actor_user else None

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
                pid = int(r["id"])
                if allowed_person_ids is not None and pid not in allowed_person_ids:
                    continue
                perms, eff = cls._build_effective_permissions(conn, r)
                item = cls._enrich_person_row(r, permissions=perms, effective_permissions=eff)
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
    def save_person(cls, payload: dict[str, Any], actor_user: dict[str, Any] | None = None) -> dict[str, Any]:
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
        permission_group_id = payload.get("permission_group_id")
        permission_group_id = int(permission_group_id) if permission_group_id not in ("", None, 0, "0") else None

        responsibilities = str(payload.get("responsibilities") or "").strip()
        discipline_scope = str(payload.get("discipline_scope") or "همه").strip() or "همه"
        scoped_assets = parse_scoped_asset_ids(payload.get("scoped_asset_ids"))
        scoped_units = parse_scoped_unit_ids(payload.get("scoped_org_unit_ids"))
        approval_chain = _parse_approval_chain(payload.get("approval_chain") if "approval_chain" in payload else payload.get("approval_chain_json"))
        hide_parts = 1 if payload.get("hide_parts_detail") else 0

        phone = str(payload.get("phone") or "").strip()
        is_active = 1 if payload.get("is_active", True) else 0
        approval_status = str(payload.get("approval_status") or "approved").strip()
        custom_fields = payload.get("custom_fields")
        cf_json = json.dumps(custom_fields if isinstance(custom_fields, dict) else {}, ensure_ascii=False)

        enable_login = bool(payload.get("enable_login") or payload.get("username") or payload.get("password"))
        username = personnel_code if enable_login else None
        password = str(payload.get("password") or "")
        perms = _parse_permissions(payload.get("permissions"))

        with get_connection() as conn:
            if actor_user and not is_unrestricted_user(actor_user):
                actor_id = int(actor_user["id"])
                actor_rank = int(actor_user.get("role_rank") or 99)
                allowed_units = get_allowed_org_unit_ids(actor_user, conn)
                perms["is_admin"] = False
                actor_mods = set((actor_user.get("permissions") or {}).get("modules") or [])
                perms["modules"] = [m for m in perms["modules"] if m in actor_mods]

                if person_id:
                    if not can_manage_person(actor_user, int(person_id), conn):
                        raise PermissionError("شما فقط مجاز به ویرایش پرسنل زیرمجموعه خود هستید.")
                    is_self = int(person_id) == actor_id
                else:
                    is_self = False

                if role_id:
                    r_row = conn.execute("SELECT hierarchy_rank, title FROM org_roles WHERE id = ?", (role_id,)).fetchone()
                    if r_row and not is_self and int(r_row["hierarchy_rank"] or 99) <= actor_rank:
                        raise PermissionError("شما نمی‌توانید سمت هم‌رده یا بالادستی خود را به این پرسنل اختصاص دهید.")

                if allowed_units is not None and not is_self:
                    if org_unit_id is None or org_unit_id not in allowed_units:
                        raise PermissionError("پرسنل ثبت‌شده باید در یکی از واحدهای زیرمجموعه مجاز شما باشد.")
                    scoped_units = [u for u in scoped_units if u in allowed_units]

            try:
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
                            org_unit_id = ?, supervisor_id = ?, permission_group_id = ?, responsibilities = ?, discipline_scope = ?,
                            scoped_org_unit_ids = ?, scoped_asset_ids = ?, approval_chain_json = ?,
                            hide_parts_detail = ?, phone = ?, username = ?, password_hash = ?,
                            permissions_json = ?, custom_fields = ?, is_active = ?, approval_status = ?, updated_at = datetime('now')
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
                            permission_group_id,
                            responsibilities,
                            discipline_scope,
                            json.dumps(scoped_units, ensure_ascii=False),
                            json.dumps(scoped_assets, ensure_ascii=False),
                            json.dumps(approval_chain, ensure_ascii=False),
                            hide_parts,
                            phone,
                            username,
                            pwd_hash,
                            json.dumps(perms, ensure_ascii=False),
                            cf_json,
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
                         permission_group_id, responsibilities, discipline_scope, scoped_org_unit_ids, scoped_asset_ids, approval_chain_json,
                         hide_parts_detail, phone, username, password_hash, permissions_json, custom_fields, is_developer, is_active, approval_status)
                        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)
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
                            permission_group_id,
                            responsibilities,
                            discipline_scope,
                            json.dumps(scoped_units, ensure_ascii=False),
                            json.dumps(scoped_assets, ensure_ascii=False),
                            json.dumps(approval_chain, ensure_ascii=False),
                            hide_parts,
                            phone,
                            username,
                            pwd_hash,
                            json.dumps(perms, ensure_ascii=False),
                            cf_json,
                            is_active,
                            approval_status,
                        ),
                    )
                    target_id = int(cur.lastrowid)
            except DbIntegrityError as exc:
                raise ValueError(f"شماره پرسنلی «{personnel_code}» تکراری است.") from exc

            saved = cls._get_person_by_id_conn(conn, target_id)
            assert saved is not None
            ArchiveRepository.record_archive(
                conn,
                category="personnel_admin",
                action_type="edited" if person_id else "created",
                entity_type="personnel",
                entity_id=target_id,
                doc_number=personnel_code,
                title=f"{'ویرایش' if person_id else 'ثبت'} پرسنل: {first_name} {last_name}",
                summary=f"{'به‌روزرسانی مشخصات، سمت یا شیفت' if person_id else 'ثبت پرسنل جدید'} {first_name} {last_name} ({personnel_code})",
                actor_user=actor_user,
                channel="form_edit" if person_id else "form_create",
                org_unit_id=org_unit_id,
                details={
                    "target_personnel_id": target_id,
                    "role_id": role_id,
                    "shift_id": shift_id,
                    "shift_code_id": shift_code_id,
                },
            )
            return saved

    @staticmethod
    def delete_person(person_id: int, actor_user: dict[str, Any] | None = None) -> bool:
        with get_connection() as conn:
            row = conn.execute("SELECT first_name, last_name, personnel_code, org_unit_id, is_developer FROM personnel WHERE id = ?", (person_id,)).fetchone()
            if row and int(row["is_developer"] or 0) == 1:
                raise ValueError("حساب اصلی توسعه‌دهنده قابل حذف نیست.")
            if actor_user:
                if int(actor_user["id"]) == int(person_id):
                    raise PermissionError("حذف حساب کاربری خودتان مجاز نیست.")
                if not can_manage_person(actor_user, int(person_id), conn):
                    raise PermissionError("حذف پرسنل فقط برای زیرمجموعه‌های تحت مدیریت شما مجاز است.")
            cur = conn.execute("DELETE FROM personnel WHERE id = ?", (person_id,))
            deleted = cur.rowcount > 0
            if deleted and row:
                ArchiveRepository.record_archive(
                    conn,
                    category="personnel_admin",
                    action_type="deleted",
                    entity_type="personnel",
                    entity_id=int(person_id),
                    doc_number=str(row["personnel_code"] or ""),
                    title=f"حذف پرسنل: {row['first_name']} {row['last_name']}",
                    summary=f"پرونده پرسنل {row['first_name']} {row['last_name']} حذف شد.",
                    actor_user=actor_user,
                    channel="form_edit",
                    org_unit_id=row["org_unit_id"],
                    details={"target_personnel_id": int(person_id)},
                )
            return deleted

    # ---------------- Permission Groups (گروه‌های دسترسی) ----------------
    @staticmethod
    def _enrich_permission_group(row: Any) -> dict[str, Any]:
        d = dict(row)
        d["permissions"] = _parse_permissions(d.pop("permissions_json", None))
        d["scoped_org_unit_ids"] = parse_scoped_unit_ids(d.get("scoped_org_unit_ids"))
        d["scoped_asset_ids"] = parse_scoped_asset_ids(d.get("scoped_asset_ids"))
        d["approval_chain"] = _parse_approval_chain(d.pop("approval_chain_json", "[]"))
        return d

    @classmethod
    def list_permission_groups(cls, actor_user: dict[str, Any] | None = None) -> list[dict[str, Any]]:
        with get_connection() as conn:
            rows = conn.execute(
                """
                SELECT pg.*, r.title AS target_role_title,
                       (SELECT COUNT(*) FROM personnel p WHERE p.permission_group_id = pg.id AND COALESCE(p.is_developer, 0) = 0) AS members_count
                FROM permission_groups pg
                LEFT JOIN org_roles r ON r.id = pg.target_role_id
                ORDER BY pg.id DESC
                """
            ).fetchall()
            out = [cls._enrich_permission_group(r) for r in rows]
            if actor_user and not is_unrestricted_user(actor_user):
                my_id = int(actor_user["id"])
                out = [g for g in out if g.get("created_by") in (None, my_id)]
            return out

    @classmethod
    def save_permission_group(cls, payload: dict[str, Any], actor_user: dict[str, Any] | None = None) -> dict[str, Any]:
        name = str(payload.get("name") or "").strip()
        if not name:
            raise ValueError("نام گروه دسترسی نمی‌تواند خالی باشد.")
        group_id = payload.get("id")
        description = str(payload.get("description") or "").strip()
        target_role_id = payload.get("target_role_id")
        target_role_id = int(target_role_id) if target_role_id not in ("", None, 0, "0") else None
        scope_mode = str(payload.get("scope_mode") or "subordinate").strip()
        if scope_mode not in ("subordinate", "unit", "all"):
            scope_mode = "subordinate"
        if actor_user and not is_unrestricted_user(actor_user) and scope_mode == "all":
            scope_mode = "unit"

        perms = _parse_permissions(payload.get("permissions"))
        if actor_user and not is_unrestricted_user(actor_user):
            perms["is_admin"] = False
            actor_mods = set((actor_user.get("permissions") or {}).get("modules") or [])
            perms["modules"] = [m for m in perms["modules"] if m in actor_mods]
            if isinstance(perms.get("actions"), dict):
                actor_eff = actor_user.get("effective_permissions") or {}
                filtered_actions: dict[str, dict[str, bool]] = {}
                for mk, act_map in perms["actions"].items():
                    if mk not in actor_mods or not isinstance(act_map, dict):
                        continue
                    a_eff = actor_eff.get(mk) or {}
                    filtered_actions[mk] = {ak: bool(act_map.get(ak) and a_eff.get(ak)) for ak in ACTION_KEYS}
                perms["actions"] = filtered_actions

        scoped_units = parse_scoped_unit_ids(payload.get("scoped_org_unit_ids"))
        scoped_assets = parse_scoped_asset_ids(payload.get("scoped_asset_ids"))
        approval_chain = _parse_approval_chain(payload.get("approval_chain") if "approval_chain" in payload else payload.get("approval_chain_json"))

        with get_connection() as conn:
            try:
                if group_id:
                    conn.execute(
                        """
                        UPDATE permission_groups
                        SET name = ?, description = ?, target_role_id = ?, permissions_json = ?, scope_mode = ?,
                            scoped_org_unit_ids = ?, scoped_asset_ids = ?, approval_chain_json = ?, updated_at = datetime('now')
                        WHERE id = ?
                        """,
                        (
                            name,
                            description,
                            target_role_id,
                            json.dumps(perms, ensure_ascii=False),
                            scope_mode,
                            json.dumps(scoped_units, ensure_ascii=False),
                            json.dumps(scoped_assets, ensure_ascii=False),
                            json.dumps(approval_chain, ensure_ascii=False),
                            int(group_id),
                        ),
                    )
                    tid = int(group_id)
                else:
                    cur = conn.execute(
                        """
                        INSERT INTO permission_groups
                        (name, description, target_role_id, permissions_json, scope_mode,
                         scoped_org_unit_ids, scoped_asset_ids, approval_chain_json, created_by, created_at, updated_at)
                        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'), datetime('now'))
                        """,
                        (
                            name,
                            description,
                            target_role_id,
                            json.dumps(perms, ensure_ascii=False),
                            scope_mode,
                            json.dumps(scoped_units, ensure_ascii=False),
                            json.dumps(scoped_assets, ensure_ascii=False),
                            json.dumps(approval_chain, ensure_ascii=False),
                            int(actor_user["id"]) if actor_user else None,
                        ),
                    )
                    tid = int(cur.lastrowid)
            except DbIntegrityError as exc:
                raise ValueError(f"گروه دسترسی با نام «{name}» قبلاً ثبت شده است.") from exc

            row = conn.execute(
                """
                SELECT pg.*, r.title AS target_role_title,
                       (SELECT COUNT(*) FROM personnel p WHERE p.permission_group_id = pg.id AND COALESCE(p.is_developer, 0) = 0) AS members_count
                FROM permission_groups pg
                LEFT JOIN org_roles r ON r.id = pg.target_role_id
                WHERE pg.id = ?
                """,
                (tid,),
            ).fetchone()
            return cls._enrich_permission_group(row)

    @staticmethod
    def delete_permission_group(group_id: int) -> bool:
        with get_connection() as conn:
            conn.execute("UPDATE personnel SET permission_group_id = NULL WHERE permission_group_id = ?", (int(group_id),))
            cur = conn.execute("DELETE FROM permission_groups WHERE id = ?", (int(group_id),))
            return cur.rowcount > 0

    @classmethod
    def apply_permission_group(
        cls,
        group_id: int,
        payload: dict[str, Any],
        actor_user: dict[str, Any] | None = None,
    ) -> dict[str, Any]:
        raw_pids = payload.get("personnel_ids") or []
        target_pids = [int(x) for x in raw_pids if str(x).strip().isdigit() and int(x) > 0]
        target_role_id = payload.get("role_id")
        target_unit_id = payload.get("org_unit_id")

        with get_connection() as conn:
            grp_row = conn.execute("SELECT * FROM permission_groups WHERE id = ?", (int(group_id),)).fetchone()
            if not grp_row:
                raise ValueError("گروه دسترسی مورد نظر یافت نشد.")
            grp = cls._enrich_permission_group(grp_row)
            perms = grp["permissions"]
            actions_map = perms.get("actions") if isinstance(perms.get("actions"), dict) else {}

            if not target_pids:
                where_parts = ["COALESCE(is_developer, 0) = 0"]
                q_params: list[Any] = []
                if target_role_id not in (None, "", 0, "0"):
                    where_parts.append("role_id = ?")
                    q_params.append(int(target_role_id))
                if target_unit_id not in (None, "", 0, "0"):
                    where_parts.append("org_unit_id = ?")
                    q_params.append(int(target_unit_id))
                if len(where_parts) == 1 and grp.get("target_role_id"):
                    where_parts.append("role_id = ?")
                    q_params.append(int(grp["target_role_id"]))
                if len(where_parts) > 1:
                    target_pids = [
                        int(r["id"])
                        for r in conn.execute(f"SELECT id FROM personnel WHERE {' AND '.join(where_parts)}", q_params).fetchall()
                    ]

            if not target_pids:
                raise ValueError("هیچ پرسنلی برای اعمال گروه دسترسی انتخاب یا یافت نشد.")

            applied_ids: list[int] = []
            for pid in target_pids:
                if actor_user and not can_manage_person(actor_user, pid, conn):
                    continue
                p_row = conn.execute("SELECT is_developer FROM personnel WHERE id = ?", (pid,)).fetchone()
                if not p_row or int(p_row["is_developer"] or 0) == 1:
                    continue
                conn.execute(
                    """
                    UPDATE personnel
                    SET permission_group_id = ?,
                        permissions_json = ?,
                        scoped_org_unit_ids = CASE WHEN ? != '[]' THEN ? ELSE scoped_org_unit_ids END,
                        scoped_asset_ids = CASE WHEN ? != '[]' THEN ? ELSE scoped_asset_ids END,
                        approval_chain_json = CASE WHEN ? != '[]' THEN ? ELSE approval_chain_json END,
                        updated_at = datetime('now')
                    WHERE id = ?
                    """,
                    (
                        int(group_id),
                        json.dumps(perms, ensure_ascii=False),
                        json.dumps(grp["scoped_org_unit_ids"], ensure_ascii=False),
                        json.dumps(grp["scoped_org_unit_ids"], ensure_ascii=False),
                        json.dumps(grp["scoped_asset_ids"], ensure_ascii=False),
                        json.dumps(grp["scoped_asset_ids"], ensure_ascii=False),
                        json.dumps(grp["approval_chain"], ensure_ascii=False),
                        json.dumps(grp["approval_chain"], ensure_ascii=False),
                        pid,
                    ),
                )
                if actions_map:
                    conn.execute(
                        "DELETE FROM user_permission_overrides WHERE personnel_id = ? AND session_token_hash = ''",
                        (pid,),
                    )
                    for mk, am in actions_map.items():
                        if not isinstance(am, dict):
                            continue
                        conn.execute(
                            """
                            INSERT INTO user_permission_overrides
                            (personnel_id, session_token_hash, module_key, can_view, can_create, can_edit, can_delete, can_export, can_import, can_approve, notes, updated_at)
                            VALUES (?, '', ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'))
                            """,
                            (
                                pid,
                                mk,
                                1 if am.get("view") else 0,
                                1 if am.get("create") else 0,
                                1 if am.get("edit") else 0,
                                1 if am.get("delete") else 0,
                                1 if am.get("export") else 0,
                                1 if am.get("import") else 0,
                                1 if am.get("approve") else 0,
                                f"اعمال از گروه «{grp['name']}»",
                            ),
                        )
                applied_ids.append(pid)

        log_event(
            "INFO",
            "permissions",
            f"Applied permission group #{group_id} to {len(applied_ids)} personnel",
            user_id=actor_user.get("id") if actor_user else None,
            action_name="apply_permission_group",
        )
        return {"group_id": int(group_id), "applied_count": len(applied_ids), "applied_ids": applied_ids}

    # ---------------- Asset Responsibilities ----------------
    @staticmethod
    def _enrich_resp_row(r: Any, asset_node_id: int | None = None, include_inherited_flag: bool = False) -> dict[str, Any]:
        d = dict(r)
        d["full_name"] = f"{d['first_name']} {d['last_name']}".strip()
        role_key = str(d.get("responsibility_role") or "primary").strip()
        d["responsibility_role"] = role_key
        d["responsibility_role_label"] = RESPONSIBILITY_ROLE_MAP.get(role_key, d.get("responsibility_title") or "مسئول")
        if include_inherited_flag and asset_node_id is not None:
            is_direct = int(d["asset_node_id"]) == int(asset_node_id)
            d["is_inherited"] = not is_direct
            d["inherited_from_id"] = None if is_direct else d["asset_node_id"]
            d["inherited_from_name"] = None if is_direct else d["asset_name"]
            d["inherited_from_level_label"] = None if is_direct else d["level_label"]
        else:
            d["is_inherited"] = False
            d["inherited_from_id"] = None
            d["inherited_from_name"] = None
            d["inherited_from_level_label"] = None
        return d

    @classmethod
    def list_asset_responsibilities(
        cls,
        asset_node_id: int | None = None,
        include_inherited: bool = True,
        actor_user: dict[str, Any] | None = None,
    ) -> list[dict[str, Any]]:
        with get_connection() as conn:
            allowed_assets = get_allowed_asset_subtree_ids(actor_user, conn) if actor_user else None
            allowed_people = get_subordinate_person_ids(actor_user, conn) if actor_user else None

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
                      AND COALESCE(p.is_developer, 0) = 0
                    ORDER BY (CASE WHEN ar.asset_node_id = ? THEN 0 ELSE 1 END) ASC, a.level DESC, ar.id DESC
                """
                rows = conn.execute(sql, target_ids + [asset_node_id]).fetchall()
                out = [cls._enrich_resp_row(r, asset_node_id=asset_node_id, include_inherited_flag=True) for r in rows]
            else:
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
                    WHERE COALESCE(p.is_developer, 0) = 0
                """
                params: list[Any] = []
                if asset_node_id is not None:
                    sql += " AND ar.asset_node_id = ?"
                    params.append(asset_node_id)
                sql += " ORDER BY ar.id DESC"
                rows = conn.execute(sql, params).fetchall()
                out = [cls._enrich_resp_row(r) for r in rows]

            if allowed_assets is not None:
                out = [x for x in out if int(x["asset_node_id"]) in allowed_assets]
            if allowed_people is not None:
                out = [x for x in out if int(x["personnel_id"]) in allowed_people]
            return out

    @classmethod
    def add_asset_responsibility(cls, payload: dict[str, Any], actor_user: dict[str, Any] | None = None) -> dict[str, Any]:
        asset_node_id = int(payload["asset_node_id"])
        personnel_id = int(payload["personnel_id"])
        responsibility_role = str(payload.get("responsibility_role") or "primary").strip() or "primary"
        default_label = RESPONSIBILITY_ROLE_MAP.get(responsibility_role, "مسئول اصلی")
        responsibility_title = str(payload.get("responsibility_title") or default_label).strip() or default_label
        notes = str(payload.get("notes") or "").strip()
        include_descendants = bool(payload.get("include_descendants", False))

        res = cls.batch_assign_asset_responsibilities(
            {
                "asset_node_ids": [asset_node_id],
                "personnel_ids": [personnel_id],
                "responsibility_role": responsibility_role,
                "responsibility_title": responsibility_title,
                "notes": notes,
                "include_descendants": include_descendants,
            },
            actor_user=actor_user,
        )
        items = res.get("items") or []
        for item in items:
            if int(item["asset_node_id"]) == asset_node_id and int(item["personnel_id"]) == personnel_id:
                return item
        full_list = cls.list_asset_responsibilities(asset_node_id, include_inherited=False, actor_user=actor_user)
        return full_list[0] if full_list else {}

    @classmethod
    def batch_assign_asset_responsibilities(
        cls,
        payload: dict[str, Any],
        actor_user: dict[str, Any] | None = None,
    ) -> dict[str, Any]:
        """Link one or more personnel to any set of asset/BOM nodes (with optional subtree/BOM expansion) inside one transaction."""
        raw_assets = payload.get("asset_node_ids")
        if raw_assets is None and payload.get("asset_node_id"):
            raw_assets = [payload.get("asset_node_id")]
        raw_staff = payload.get("personnel_ids")
        if raw_staff is None and payload.get("personnel_id"):
            raw_staff = [payload.get("personnel_id")]

        asset_ids = [int(x) for x in (raw_assets or []) if str(x).strip().isdigit() and int(x) > 0]
        person_ids = [int(x) for x in (raw_staff or []) if str(x).strip().isdigit() and int(x) > 0]
        if not asset_ids or not person_ids:
            raise ValueError("حداقل یک دارایی/آیتم BOM و یک نفر پرسنل باید انتخاب شوند.")

        responsibility_role = str(payload.get("responsibility_role") or "primary").strip() or "primary"
        default_label = RESPONSIBILITY_ROLE_MAP.get(responsibility_role, "مسئول اصلی")
        responsibility_title = str(payload.get("responsibility_title") or default_label).strip() or default_label
        notes = str(payload.get("notes") or "").strip()
        include_descendants = bool(payload.get("include_descendants", False))

        with get_connection() as conn:
            # Verify personnel & strict subordinate scope
            p_placeholders = ",".join("?" for _ in person_ids)
            p_rows = conn.execute(
                f"SELECT id, is_developer FROM personnel WHERE id IN ({p_placeholders})",
                person_ids,
            ).fetchall()
            valid_pids = [int(r["id"]) for r in p_rows if int(r["is_developer"] or 0) == 0]
            if actor_user and not is_unrestricted_user(actor_user):
                for pid in valid_pids:
                    if not can_manage_person(actor_user, pid, conn):
                        raise PermissionError("انتساب مسئولیت فقط برای پرسنل زیرمجموعه یا واحد مجاز شما امکان‌پذیر است.")
            if not valid_pids:
                raise ValueError("پرسنل انتخاب‌شده معتبر یا مجاز نیست.")

            all_nodes = conn.execute("SELECT id, parent_id FROM assets_tree").fetchall()
            existing_asset_ids = {int(r["id"]) for r in all_nodes}
            missing = [aid for aid in asset_ids if aid not in existing_asset_ids]
            if missing:
                raise ValueError("دارایی یا آیتم BOM انتخاب‌شده در درخت تجهیزات یافت نشد.")

            if actor_user and not is_unrestricted_user(actor_user):
                allowed_assets = get_allowed_asset_subtree_ids(actor_user, conn)
                if allowed_assets is not None:
                    for aid in asset_ids:
                        if aid not in allowed_assets:
                            raise PermissionError("انتساب مسئولیت فقط روی تجهیزات محدوده مجاز شما امکان‌پذیر است.")

            target_asset_ids: list[int] = list(dict.fromkeys(asset_ids))
            if include_descendants:
                children_map: dict[int | None, list[int]] = {}
                for n in all_nodes:
                    children_map.setdefault(n["parent_id"], []).append(int(n["id"]))
                seen_nodes: set[int] = set()
                stack = list(target_asset_ids)
                expanded: list[int] = []
                while stack:
                    nid = stack.pop(0)
                    if nid in seen_nodes:
                        continue
                    seen_nodes.add(nid)
                    expanded.append(nid)
                    stack.extend(children_map.get(nid, []))
                target_asset_ids = expanded

            linked_count = 0
            for aid in target_asset_ids:
                for pid in valid_pids:
                    conn.execute(
                        """
                        INSERT INTO asset_responsibilities
                        (asset_node_id, personnel_id, responsibility_role, responsibility_title, notes)
                        VALUES (?, ?, ?, ?, ?)
                        ON CONFLICT(asset_node_id, personnel_id, responsibility_title) DO UPDATE SET
                            responsibility_role = excluded.responsibility_role,
                            notes = excluded.notes
                        """,
                        (aid, pid, responsibility_role, responsibility_title, notes),
                    )
                    linked_count += 1

            a_ph = ",".join("?" for _ in target_asset_ids)
            p_ph = ",".join("?" for _ in valid_pids)
            saved_rows = conn.execute(
                f"""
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
                WHERE ar.asset_node_id IN ({a_ph}) AND ar.personnel_id IN ({p_ph})
                ORDER BY ar.id DESC
                """,
                target_asset_ids + valid_pids,
            ).fetchall()
            items = [cls._enrich_resp_row(r) for r in saved_rows]

        log_event(
            "INFO",
            "assets",
            f"Linked {len(valid_pids)} personnel to {len(target_asset_ids)} asset/BOM nodes ({responsibility_role}: {responsibility_title})",
            user_id=actor_user.get("id") if actor_user else None,
            username=str(actor_user.get("username") or "") if actor_user else "",
            action_name="batch_assign_asset_responsibilities",
            params={"asset_ids": target_asset_ids[:10], "personnel_ids": valid_pids, "role": responsibility_role},
        )
        return {
            "linked_count": linked_count,
            "asset_count": len(target_asset_ids),
            "personnel_count": len(valid_pids),
            "items": items,
        }

    @staticmethod
    def delete_asset_responsibility(resp_id: int, actor_user: dict[str, Any] | None = None) -> bool:
        with get_connection() as conn:
            row = conn.execute("SELECT asset_node_id, personnel_id FROM asset_responsibilities WHERE id = ?", (resp_id,)).fetchone()
            if not row:
                return False
            if actor_user and not is_unrestricted_user(actor_user):
                if not can_manage_person(actor_user, int(row["personnel_id"]), conn):
                    raise PermissionError("حذف انتساب مسئولیت فقط برای پرسنل زیرمجموعه یا واحد مجاز شما مجاز است.")
                allowed_assets = get_allowed_asset_subtree_ids(actor_user, conn)
                if allowed_assets is not None and int(row["asset_node_id"]) not in allowed_assets:
                    raise PermissionError("حذف انتساب روی تجهیزات خارج از محدوده شما مجاز نیست.")
            cur = conn.execute("DELETE FROM asset_responsibilities WHERE id = ?", (resp_id,))
            return cur.rowcount > 0

    @classmethod
    def get_my_all_requests(cls, user: dict[str, Any]) -> dict[str, Any]:
        """Return unified personal tracking view for all requests created by or assigned to the signed-in user."""
        uid = int(user["id"])
        with get_connection() as conn:
            pr_rows = conn.execute(
                """
                SELECT pr.*,
                       sp.part_code, sp.name AS part_name, sp.unit AS part_unit,
                       a.name AS asset_name, a.code AS asset_code,
                       wo.wo_number, wo.doc_number AS wo_doc_number, wo.title AS wo_title,
                       wd.doc_number AS warehouse_doc_number,
                       (deliv.first_name || ' ' || deliv.last_name) AS delivered_by_name
                FROM part_requisitions pr
                JOIN spare_parts sp ON sp.id = pr.spare_part_id
                JOIN assets_tree a ON a.id = pr.asset_node_id
                LEFT JOIN work_orders wo ON wo.id = pr.work_order_id
                LEFT JOIN warehouse_documents wd ON wd.id = pr.warehouse_doc_id
                LEFT JOIN personnel deliv ON deliv.id = pr.delivered_by
                WHERE pr.requester_id = ?
                ORDER BY pr.id DESC
                """,
                (uid,),
            ).fetchall()
            part_reqs: list[dict[str, Any]] = []
            for r in pr_rows:
                d = dict(r)
                try:
                    d["approval_steps"] = json.loads(d.pop("approval_steps_json", "[]") or "[]")
                except (ValueError, TypeError):
                    d["approval_steps"] = []
                d["created_at_jalali"] = iso_to_jalali_str(d.get("created_at"), with_time=True)
                d["delivered_at_jalali"] = iso_to_jalali_str(d.get("delivered_at"), with_time=True)
                part_reqs.append(d)

            pu_rows = conn.execute(
                """
                SELECT pu.*,
                       wd.doc_number AS warehouse_doc_number,
                       a.name AS asset_name, a.code AS asset_code,
                       (recv.first_name || ' ' || recv.last_name) AS received_by_name
                FROM purchase_requests pu
                LEFT JOIN warehouse_documents wd ON wd.id = pu.warehouse_doc_id
                LEFT JOIN assets_tree a ON a.id = pu.asset_node_id
                LEFT JOIN personnel recv ON recv.id = pu.received_by
                WHERE pu.requester_id = ?
                ORDER BY pu.id DESC
                """,
                (uid,),
            ).fetchall()
            purchase_reqs: list[dict[str, Any]] = []
            for r in pu_rows:
                d = dict(r)
                try:
                    d["approval_steps"] = json.loads(d.pop("approval_steps_json", "[]") or "[]")
                except (ValueError, TypeError):
                    d["approval_steps"] = []
                d["created_at_jalali"] = iso_to_jalali_str(d.get("created_at"), with_time=True)
                d["received_at_jalali"] = iso_to_jalali_str(d.get("received_at"), with_time=True)
                purchase_reqs.append(d)

            ot_rows = conn.execute(
                """
                SELECT ot.*, wo.wo_number AS work_order_number,
                       a.name AS asset_name, a.code AS asset_code,
                       (appr.first_name || ' ' || appr.last_name) AS approved_by_name
                FROM personnel_overtime ot
                LEFT JOIN work_orders wo ON wo.id = ot.work_order_id
                LEFT JOIN assets_tree a ON a.id = ot.asset_node_id
                LEFT JOIN personnel appr ON appr.id = ot.approved_by
                WHERE ot.personnel_id = ?
                ORDER BY ot.overtime_date DESC, ot.id DESC
                """,
                (uid,),
            ).fetchall()
            overtime_items: list[dict[str, Any]] = []
            for r in ot_rows:
                d = dict(r)
                d["overtime_date_jalali"] = iso_to_jalali_str(d.get("overtime_date"))
                d["approved_at_jalali"] = iso_to_jalali_str(d.get("approved_at"), with_time=True)
                d["created_at_jalali"] = iso_to_jalali_str(d.get("created_at"), with_time=True)
                overtime_items.append(d)

        leave_swaps = cls.list_leave_swaps(personnel_id=uid, actor_user=None)
        delivered_parts = [x for x in part_reqs if x.get("status") == "delivered"]
        pending_count = (
            sum(1 for x in part_reqs if x.get("status") in ("pending", "in_approval", "ready_for_store"))
            + sum(1 for x in purchase_reqs if x.get("status") in ("pending", "in_approval", "ready_for_receive"))
            + sum(1 for x in leave_swaps if x.get("status") == "pending")
            + sum(1 for x in overtime_items if x.get("status") == "pending")
        )
        return {
            "part_requisitions": part_reqs,
            "delivered_parts": delivered_parts,
            "purchase_requests": purchase_reqs,
            "leave_swaps": leave_swaps,
            "overtime": overtime_items,
            "summary": {
                "total": len(part_reqs) + len(purchase_reqs) + len(leave_swaps) + len(overtime_items),
                "pending": pending_count,
                "part_requisitions_count": len(part_reqs),
                "delivered_parts_count": len(delivered_parts),
                "purchase_requests_count": len(purchase_reqs),
                "leave_swaps_count": len(leave_swaps),
                "overtime_count": len(overtime_items),
            },
        }
