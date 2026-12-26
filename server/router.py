"""
Framework-agnostic API router, server-side RBAC + scoped access enforcement,
exclusive developer database console, shift-engine APIs, work-reports, and notifications.
All program/code/docs download endpoints are permanently disabled.
"""

from __future__ import annotations

import json
from typing import Any

from config import ALL_PERMISSION_MODULES, APP_NAME, APP_VERSION, ORG_DIVISIONS, TECHNICAL_CATEGORIES, detect_runtime_environment
from db_manager import (
    AssetsRepository,
    BackupRepository,
    InventoryRepository,
    MaintenanceRepository,
    PersonnelRepository,
    ShiftEngine,
    get_connection,
    init_database,
)
from db_manager.personnel_repo import SESSION_COOKIE_NAME
from form_builder import FormBuilder
import forms  # noqa: F401


def _is_developer(user: dict[str, Any] | None) -> bool:
    return bool(user and user.get("is_developer"))


def _check_permission(user: dict[str, Any] | None, module_key: str, require_edit: bool = False, require_delete: bool = False) -> str | None:
    """Enforce server-side module, developer-exclusive, and action permissions."""
    if not user:
        return "احراز هویت الزامی است. لطفاً ابتدا وارد سامانه شوید."
    if module_key == "developer":
        if not _is_developer(user):
            return "دسترسی به فرم ویژه توسعه‌دهنده منحصراً برای حساب اصلی توسعه‌دهنده مجاز است."
        return None
    if _is_developer(user):
        return None
    perms = user.get("permissions") or {}
    if perms.get("is_admin"):
        return None
    allowed_modules = perms.get("modules") or []
    if module_key and module_key not in allowed_modules:
        return f"شما دسترسی به بخش «{module_key}» ندارید."
    if require_edit and not perms.get("can_edit", False):
        return "شما مجوز ثبت یا ویرایش اطلاعات را ندارید."
    if require_delete and not perms.get("can_delete", False):
        return "شما مجوز حذف اطلاعات را ندارید."
    return None


def _module_for_path(clean_path: str) -> str:
    if clean_path == "/api/dashboard":
        return "main"
    if clean_path.startswith("/api/forms/"):
        fid = clean_path.split("/api/forms/", 1)[1]
        return "guide" if fid == "guide" else fid
    if clean_path.startswith("/api/developer") or clean_path.startswith("/api/database"):
        return "developer"
    if clean_path.startswith("/api/assets") or clean_path.startswith("/api/equipment-types"):
        return "assets_tree"
    if clean_path.startswith("/api/bom"):
        return "bom_extractor"
    if clean_path.startswith("/api/work-orders") or clean_path.startswith("/api/pm-schedules") or clean_path.startswith("/api/action-templates"):
        return "work_orders"
    if clean_path.startswith("/api/inventory") or clean_path.startswith("/api/part-categories"):
        return "spare_parts"
    if clean_path.startswith("/api/em-logs"):
        return "em_logs"
    if clean_path.startswith("/api/work-reports"):
        return "work_reports"
    if (
        clean_path.startswith("/api/personnel")
        or clean_path.startswith("/api/roles")
        or clean_path.startswith("/api/shifts")
        or clean_path.startswith("/api/shift-types")
        or clean_path.startswith("/api/shift-codes")
        or clean_path.startswith("/api/org-units")
        or clean_path.startswith("/api/responsibilities")
    ):
        return "personnel_org"
    return "main"


def _build_session_cookie(token: str, max_age: int, req_headers: dict[str, str]) -> str:
    proto = (req_headers.get("x-forwarded-proto") or "").lower()
    is_https = proto == "https"
    parts = [
        f"{SESSION_COOKIE_NAME}={token}",
        "Path=/",
        f"Max-Age={max_age}",
        "HttpOnly",
    ]
    if is_https:
        parts.append("SameSite=None")
        parts.append("Secure")
    else:
        parts.append("SameSite=Lax")
    return "; ".join(parts)


def _clear_session_cookie(req_headers: dict[str, str]) -> str:
    proto = (req_headers.get("x-forwarded-proto") or "").lower()
    parts = [
        f"{SESSION_COOKIE_NAME}=",
        "Path=/",
        "Max-Age=0",
        "HttpOnly",
    ]
    if proto == "https":
        parts.append("SameSite=None")
        parts.append("Secure")
    else:
        parts.append("SameSite=Lax")
    return "; ".join(parts)


def _ensure_no_privilege_escalation(actor: dict[str, Any], payload: dict[str, Any]) -> None:
    if _is_developer(actor):
        return
    if payload.get("is_developer"):
        raise PermissionError("تخصیص وضعیت توسعه‌دهنده مجاز نیست.")
    role_id = payload.get("role_id")
    if role_id:
        with get_connection() as conn:
            row = conn.execute("SELECT title FROM org_roles WHERE id = ?", (int(role_id),)).fetchone()
            if row and row["title"] == "توسعه‌دهنده":
                raise PermissionError("انتخاب سمت «توسعه‌دهنده» فقط در سطح حساب توسعه‌دهنده مجاز است.")


def handle_api_request(
    method: str,
    path: str,
    query_params: dict[str, str] | None = None,
    body: dict[str, Any] | None = None,
    headers: dict[str, str] | None = None,
    raw_body: bytes | None = None,
) -> tuple[int, dict[str, str], bytes]:
    """Dispatch an API request with authentication, persistent cookies & scoped RBAC enforcement."""
    init_database()
    qp = query_params or {}
    payload = body or {}
    req_headers = {k.lower(): v for k, v in (headers or {}).items()}
    clean_path = path.rstrip("/") or "/"

    def json_resp(data: Any, status: int = 200, extra_headers: dict[str, str] | None = None) -> tuple[int, dict[str, str], bytes]:
        encoded = json.dumps(data, ensure_ascii=False).encode("utf-8")
        hdrs = {"Content-Type": "application/json; charset=utf-8"}
        if extra_headers:
            hdrs.update(extra_headers)
        return status, hdrs, encoded

    try:
        # Permanently block all program/code/doc file download endpoints inside PM app
        if clean_path == "/api/export/bundle" or clean_path.startswith("/api/docs"):
            return json_resp({"error": "دسترسی و دانلود فایل‌های برنامه از داخل سامانه غیرفعال شده است."}, 403)

        # ---------------- Public Auth & Health Endpoints ----------------
        if clean_path == "/api/health" and method == "GET":
            return json_resp({
                "status": "ok",
                "app_name": APP_NAME,
                "version": APP_VERSION,
                "environment": detect_runtime_environment(),
                "registered_forms": FormBuilder.list_registered_forms(),
            })

        if clean_path == "/api/auth/status" and method == "GET":
            status_info = PersonnelRepository.get_auth_status()
            user = PersonnelRepository.authenticate_headers(req_headers)
            return json_resp({
                "has_accounts": status_info["has_accounts"],
                "pending_count": status_info["pending_count"],
                "authenticated": user is not None,
                "user": user,
                "can_approve_users": PersonnelRepository.can_approve_users(user),
            })

        if clean_path == "/api/auth/registration-options" and method == "GET":
            roles = [r for r in PersonnelRepository.list_roles() if r.get("title") != "توسعه‌دهنده"]
            return json_resp({
                "roles": roles,
                "shifts": PersonnelRepository.list_shifts(),
                "shift_codes": ShiftEngine.list_all_shift_codes(),
                "org_units": PersonnelRepository.list_org_units_flat(),
                "divisions": ORG_DIVISIONS,
                "disciplines": ["همه"] + [c for c in TECHNICAL_CATEGORIES if c != "سایر"],
                "permission_modules": ALL_PERMISSION_MODULES,
            })

        if clean_path == "/api/auth/bootstrap-admin" and method == "POST":
            res = PersonnelRepository.bootstrap_admin(payload)
            cookie_val = _build_session_cookie(res["token"], res["max_age"], req_headers)
            return json_resp(res, 201, {"Set-Cookie": cookie_val})

        if clean_path == "/api/auth/register" and method == "POST":
            res = PersonnelRepository.register_user(payload)
            return json_resp(res, 201)

        if clean_path == "/api/auth/login" and method == "POST":
            remember = bool(payload.get("remember_me", True))
            res = PersonnelRepository.login(str(payload.get("username") or ""), str(payload.get("password") or ""), remember_me=remember)
            cookie_val = _build_session_cookie(res["token"], res["max_age"], req_headers)
            return json_resp(res, 200, {"Set-Cookie": cookie_val})

        if clean_path == "/api/auth/logout" and method == "POST":
            PersonnelRepository.logout_headers(req_headers)
            return json_resp({"ok": True}, 200, {"Set-Cookie": _clear_session_cookie(req_headers)})

        if clean_path == "/api/auth/me" and method == "GET":
            user = PersonnelRepository.authenticate_headers(req_headers)
            if not user:
                return json_resp({"error": "نشست کاربری معتبر نیست."}, 401)
            return json_resp({"user": user, "can_approve_users": PersonnelRepository.can_approve_users(user)})

        # ---------------- Authenticated Gate ----------------
        current_user = PersonnelRepository.authenticate_headers(req_headers)
        if not current_user:
            return json_resp({"error": "برای دسترسی به این بخش ابتدا وارد سامانه شوید."}, 401)

        # ---------------- Developer-Exclusive Endpoints ----------------
        if clean_path == "/api/developer/overview" and method == "GET":
            if not _is_developer(current_user):
                return json_resp({"error": "دسترسی به اطلاعات دیتابیس فقط برای توسعه‌دهنده مجاز است."}, 403)
            return json_resp(BackupRepository.get_database_overview())

        if clean_path == "/api/developer/export" and method == "GET":
            if not _is_developer(current_user):
                return json_resp({"error": "خروجی دیتابیس فقط در فرم توسعه‌دهنده و برای حساب توسعه‌دهنده مجاز است."}, 403)
            scope = str(qp.get("scope") or "all").strip()
            fmt = str(qp.get("format") or "db").strip()
            if scope == "all":
                ctype, fname, content = BackupRepository.export_full(fmt)
            else:
                ctype, fname, content = BackupRepository.export_section(scope, fmt)
            return (
                200,
                {"Content-Type": ctype, "Content-Disposition": f'attachment; filename="{fname}"'},
                content,
            )

        if clean_path == "/api/developer/import" and method == "POST":
            if not _is_developer(current_user):
                return json_resp({"error": "ورود اطلاعات دیتابیس فقط در فرم توسعه‌دهنده و برای حساب توسعه‌دهنده مجاز است."}, 403)
            scope = str(qp.get("scope") or "all").strip()
            fmt = str(qp.get("format") or "").strip()
            fname = str(qp.get("filename") or "").strip()
            data_bytes = raw_body if raw_body is not None else b""
            if scope == "all":
                result = BackupRepository.import_full(data_bytes, fmt=fmt or None, filename=fname)
            else:
                result = BackupRepository.import_section_bytes(scope, data_bytes, fmt=fmt or None, filename=fname)
            return json_resp(result)

        if clean_path == "/api/developer/wipe" and method == "POST":
            if not _is_developer(current_user):
                return json_resp({"error": "پاک‌سازی پایگاه‌داده فقط برای توسعه‌دهنده مجاز است."}, 403)
            scope = str(payload.get("scope") or "all").strip()
            preserve_dev = bool(payload.get("preserve_developer", True))
            return json_resp(BackupRepository.wipe_database(scope=scope, preserve_developer=preserve_dev))

        # Legacy /api/database/* routes now also strictly restricted to Developer account only
        if clean_path in ("/api/database/export", "/api/database/import"):
            if not _is_developer(current_user):
                return json_resp({"error": "دسترسی به عملیات پایگاه‌داده به فرم ویژه توسعه‌دهنده منتقل شده است."}, 403)
            if clean_path == "/api/database/export" and method == "GET":
                fmt = str(qp.get("format") or "db")
                ctype, fname, content = BackupRepository.export_full(fmt)
                return 200, {"Content-Type": ctype, "Content-Disposition": f'attachment; filename="{fname}"'}, content
            if clean_path == "/api/database/import" and method == "POST":
                data_bytes = raw_body if raw_body is not None else b""
                return json_resp(BackupRepository.import_full(data_bytes, fmt=qp.get("format"), filename=qp.get("filename", "")))

        if clean_path.startswith("/api/database/section/"):
            if not _is_developer(current_user):
                return json_resp({"error": "کپی و ایمپورت بخشی به فرم ویژه توسعه‌دهنده منتقل شده است."}, 403)
            parts = clean_path.split("/")
            if len(parts) == 6:
                sec_key, action = parts[4], parts[5]
                if action == "export" and method == "GET":
                    fmt = str(qp.get("format") or "json")
                    ctype, fname, content = BackupRepository.export_section(sec_key, fmt)
                    return 200, {"Content-Type": ctype, "Content-Disposition": f'attachment; filename="{fname}"'}, content
                if action == "import" and method == "POST":
                    data_bytes = raw_body if raw_body is not None else json.dumps(payload, ensure_ascii=False).encode("utf-8")
                    return json_resp(BackupRepository.import_section_bytes(sec_key, data_bytes, fmt=qp.get("format"), filename=qp.get("filename", "")))

        # ---------------- Notifications (Self-service for every authenticated user) ----------------
        if clean_path == "/api/notifications" and method == "GET":
            unread_only = qp.get("unread_only") == "true"
            return json_resp(MaintenanceRepository.list_notifications(current_user, unread_only=unread_only))

        if clean_path == "/api/notifications/read" and method == "POST":
            notif_ids = payload.get("ids") if isinstance(payload.get("ids"), list) else None
            return json_resp(MaintenanceRepository.mark_notifications_read(int(current_user["id"]), notif_ids))

        # ---------------- Approval Workflow ----------------
        if clean_path.startswith("/api/personnel/") and clean_path.endswith("/approve") and method == "POST":
            if not PersonnelRepository.can_approve_users(current_user):
                return json_resp({"error": "فقط توسعه‌دهنده، مدیر یا سلسله‌مراتب رده ۱ و ۲ مجاز به تایید ثبت‌نام هستند."}, 403)
            _ensure_no_privilege_escalation(current_user, payload)
            person_id = int(clean_path.split("/")[3])
            updated = PersonnelRepository.approve_user(person_id, current_user, payload)
            return json_resp({"item": updated})

        # ---------------- Generic Module RBAC Check ----------------
        module_key = _module_for_path(clean_path)
        is_mutating = method in ("POST", "PUT", "PATCH")
        is_deleting = method == "DELETE"

        if clean_path == "/api/responsibilities" and method == "GET":
            deny_msg = _check_permission(current_user, "assets_tree")
            if deny_msg and _check_permission(current_user, "personnel_org") is None:
                deny_msg = None
        elif clean_path == "/api/personnel" and method == "GET":
            deny_msg = None
        elif clean_path in ("/api/shift-codes", "/api/shifts/roster", "/api/shift-types") and method == "GET":
            deny_msg = None
        elif clean_path.startswith("/api/action-templates") and method == "GET":
            deny_msg = _check_permission(current_user, "work_orders")
        elif clean_path.startswith("/api/equipment-types") and method == "GET":
            deny_msg = _check_permission(current_user, "assets_tree")
        elif clean_path.startswith("/api/part-categories") and method == "GET":
            deny_msg = _check_permission(current_user, "spare_parts")
        elif clean_path == "/api/em-logs/dispatch-preview":
            deny_msg = _check_permission(current_user, "em_logs")
        else:
            deny_msg = _check_permission(current_user, module_key, require_edit=is_mutating, require_delete=is_deleting)

        if deny_msg:
            return json_resp({"error": deny_msg}, 403)

        # ---------------- Protected Business Endpoints ----------------
        if clean_path == "/api/dashboard" and method == "GET":
            kpis = MaintenanceRepository.get_dashboard_kpis(user=current_user)
            kpis["pending_approvals_count"] = (
                PersonnelRepository.get_auth_status()["pending_count"]
                if PersonnelRepository.can_approve_users(current_user)
                else 0
            )
            return json_resp(kpis)

        if clean_path.startswith("/api/forms/") and method == "GET":
            form_id = clean_path.split("/api/forms/", 1)[1]
            envelope = FormBuilder.build_form(form_id, {**qp, "_user": current_user})
            return json_resp(envelope)

        # Equipment Types
        if clean_path == "/api/equipment-types" and method == "GET":
            return json_resp({"items": AssetsRepository.list_equipment_types()})

        if clean_path == "/api/equipment-types" and method == "POST":
            created = AssetsRepository.add_equipment_type(str(payload.get("name") or ""), str(payload.get("description") or ""))
            return json_resp({"item": created}, 201)

        # Part Categories
        if clean_path == "/api/part-categories" and method == "GET":
            return json_resp({"items": InventoryRepository.list_part_categories()})

        if clean_path == "/api/part-categories" and method == "POST":
            created = InventoryRepository.add_part_category(str(payload.get("name") or ""), str(payload.get("description") or ""))
            return json_resp({"item": created}, 201)

        # Assets Tree (Strictly Scoped)
        if clean_path == "/api/assets/tree" and method == "GET":
            return json_resp({
                "tree": AssetsRepository.get_tree(user=current_user),
                "flat": AssetsRepository.get_all_flat(user=current_user),
            })

        if clean_path == "/api/assets/node" and method == "POST":
            created = AssetsRepository.create_node(payload, user=current_user)
            return json_resp({"node": created}, 201)

        if clean_path.startswith("/api/assets/node/") and method == "PUT":
            node_id = int(clean_path.rsplit("/", 1)[1])
            updated = AssetsRepository.update_node(node_id, payload, user=current_user)
            return json_resp({"node": updated})

        if clean_path.startswith("/api/assets/node/") and method == "DELETE":
            node_id = int(clean_path.rsplit("/", 1)[1])
            ok = AssetsRepository.delete_node(node_id, user=current_user)
            return json_resp({"deleted": ok})

        # BOM Extractor (Strictly Scoped)
        if clean_path == "/api/bom/filter" and method == "GET":
            return json_resp(AssetsRepository.get_bom_cascade(qp, user=current_user))

        if clean_path == "/api/bom/export" and method == "GET":
            csv_text = AssetsRepository.export_bom_csv(qp, user=current_user)
            return (
                200,
                {
                    "Content-Type": "text/csv; charset=utf-8",
                    "Content-Disposition": 'attachment; filename="bom_extract.csv"',
                },
                csv_text.encode("utf-8"),
            )

        # Action Templates
        if clean_path == "/api/action-templates" and method == "GET":
            return json_resp({"items": MaintenanceRepository.list_action_templates(qp.get("equipment_type"))})

        if clean_path == "/api/action-templates" and method == "POST":
            created = MaintenanceRepository.create_action_template(payload)
            return json_resp({"item": created}, 201)

        if clean_path.startswith("/api/action-templates/") and method == "DELETE":
            tpl_id = int(clean_path.rsplit("/", 1)[1])
            return json_resp({"deleted": MaintenanceRepository.delete_action_template(tpl_id)})

        # PM Schedules & Work Orders (Strictly Scoped)
        if clean_path == "/api/pm-schedules" and method == "GET":
            return json_resp({"items": MaintenanceRepository.list_pm_schedules(user=current_user)})

        if clean_path == "/api/pm-schedules" and method == "POST":
            created = MaintenanceRepository.create_pm_schedule(payload, user=current_user)
            return json_resp({"item": created}, 201)

        if clean_path == "/api/work-orders" and method == "GET":
            return json_resp({"items": MaintenanceRepository.list_work_orders(qp.get("status", "all"), user=current_user)})

        if clean_path == "/api/work-orders" and method == "POST":
            created = MaintenanceRepository.create_work_order(payload, user=current_user)
            return json_resp({"item": created}, 201)

        if clean_path.startswith("/api/work-orders/") and clean_path.endswith("/status") and method == "PATCH":
            wo_id = int(clean_path.split("/")[3])
            updated = MaintenanceRepository.update_work_order_status(wo_id, str(payload.get("status", "completed")), user=current_user)
            return json_resp({"item": updated})

        # Spare Parts Inventory (Strictly Scoped + Operator Restricted)
        if clean_path == "/api/inventory" and method == "GET":
            return json_resp({
                "items": InventoryRepository.list_parts(qp.get("low_stock") == "true", qp.get("search", ""), user=current_user)
            })

        if clean_path == "/api/inventory" and method == "POST":
            saved = InventoryRepository.create_or_update_part(payload, user=current_user)
            return json_resp({"item": saved}, 201)

        if clean_path.startswith("/api/inventory/") and clean_path.endswith("/adjust") and method == "POST":
            part_id = int(clean_path.split("/")[3])
            updated = InventoryRepository.adjust_stock(part_id, float(payload.get("delta", 0)), user=current_user)
            return json_resp({"item": updated})

        if clean_path.startswith("/api/inventory/") and method == "DELETE":
            part_id = int(clean_path.rsplit("/", 1)[1])
            return json_resp({"deleted": InventoryRepository.delete_part(part_id, user=current_user)})

        # Emergency Breakdowns (EM) + Auto-Dispatch Preview + Stop Resolution
        if clean_path == "/api/em-logs/dispatch-preview":
            aid = int(payload.get("asset_node_id") or qp.get("asset_node_id") or 0)
            if not aid:
                return json_resp({"error": "شناسه تجهیز برای پیش‌نمایش الزامی است."}, 400)
            discs = payload.get("disciplines") if method == "POST" else qp.get("disciplines")
            dt_str = payload.get("started_at") if method == "POST" else qp.get("started_at")
            return json_resp(MaintenanceRepository.preview_em_dispatch(aid, discs, dt_str))

        if clean_path == "/api/em-logs" and method == "GET":
            return json_resp({"items": MaintenanceRepository.list_em_logs(user=current_user)})

        if clean_path == "/api/em-logs" and method == "POST":
            created = MaintenanceRepository.create_em_log(payload, user=current_user)
            return json_resp({"item": created}, 201)

        if clean_path.startswith("/api/em-logs/") and clean_path.endswith("/resolve") and method == "PATCH":
            em_id = int(clean_path.split("/")[3])
            resolved = MaintenanceRepository.resolve_em_log(em_id, payload, user=current_user)
            return json_resp({"item": resolved})

        # Work Reports (گزارش کار with Hierarchy Visibility)
        if clean_path == "/api/work-reports" and method == "GET":
            return json_resp({"items": MaintenanceRepository.list_work_reports(user=current_user, report_type=qp.get("report_type", "all"))})

        if clean_path == "/api/work-reports" and method == "POST":
            created = MaintenanceRepository.create_work_report(payload, user=current_user)
            return json_resp({"item": created}, 201)

        # Organizational Structure Tree (org_units)
        if clean_path == "/api/org-units" and method == "GET":
            return json_resp({
                "tree": PersonnelRepository.list_org_units_tree(),
                "flat": PersonnelRepository.list_org_units_flat(),
                "divisions": ORG_DIVISIONS,
            })

        if clean_path == "/api/org-units" and method == "POST":
            saved = PersonnelRepository.save_org_unit(payload)
            return json_resp({"item": saved}, 201)

        if clean_path.startswith("/api/org-units/") and method == "DELETE":
            uid = int(clean_path.rsplit("/", 1)[1])
            return json_resp({"deleted": PersonnelRepository.delete_org_unit(uid)})

        # Organization Roles
        if clean_path == "/api/roles" and method == "GET":
            roles = PersonnelRepository.list_roles()
            if not _is_developer(current_user):
                roles = [r for r in roles if r.get("title") != "توسعه‌دهنده"]
            return json_resp({"items": roles})

        if clean_path == "/api/roles" and method == "POST":
            saved = PersonnelRepository.save_role(payload)
            return json_resp({"item": saved}, 201)

        if clean_path.startswith("/api/roles/") and method == "DELETE":
            role_id = int(clean_path.rsplit("/", 1)[1])
            return json_resp({"deleted": PersonnelRepository.delete_role(role_id)})

        # Configurable Shift Engine (Shift Types, Numeric Codes, Rotation Cycle & Roster)
        if clean_path == "/api/shift-types" and method == "GET":
            return json_resp({"items": ShiftEngine.list_shift_types()})

        if clean_path == "/api/shift-types" and method == "POST":
            saved = ShiftEngine.save_shift_type(payload)
            return json_resp({"item": saved}, 201)

        if clean_path.startswith("/api/shift-types/") and method == "DELETE":
            stid = int(clean_path.rsplit("/", 1)[1])
            return json_resp({"deleted": ShiftEngine.delete_shift_type(stid)})

        if clean_path == "/api/shift-codes" and method == "GET":
            return json_resp({"items": ShiftEngine.list_all_shift_codes()})

        if clean_path == "/api/shifts/roster" and method == "GET":
            uid_raw = qp.get("org_unit_id")
            ouid = int(uid_raw) if uid_raw and uid_raw.isdigit() else None
            days = int(qp.get("days") or 7)
            roster = ShiftEngine.calculate_roster(
                start_date_str=qp.get("date"),
                time_str=qp.get("time"),
                days_ahead=days,
                org_unit_id=ouid,
            )
            return json_resp(roster)

        if clean_path == "/api/shifts" and method == "GET":
            return json_resp({"items": PersonnelRepository.list_shifts()})

        if clean_path == "/api/shifts" and method == "POST":
            saved = PersonnelRepository.save_shift(payload)
            return json_resp({"item": saved}, 201)

        if clean_path.startswith("/api/shifts/") and method == "DELETE":
            shift_id = int(clean_path.rsplit("/", 1)[1])
            return json_resp({"deleted": PersonnelRepository.delete_shift(shift_id)})

        # Personnel & Responsibilities
        if clean_path == "/api/personnel" and method == "GET":
            return json_resp({"items": PersonnelRepository.list_personnel()})

        if clean_path == "/api/personnel" and method == "POST":
            _ensure_no_privilege_escalation(current_user, payload)
            saved = PersonnelRepository.save_person(payload)
            return json_resp({"item": saved}, 201)

        if clean_path.startswith("/api/personnel/") and method == "DELETE":
            person_id = int(clean_path.rsplit("/", 1)[1])
            return json_resp({"deleted": PersonnelRepository.delete_person(person_id)})

        if clean_path == "/api/responsibilities" and method == "GET":
            asset_id_param = qp.get("asset_node_id")
            aid = int(asset_id_param) if asset_id_param else None
            inc_inherited = qp.get("include_inherited", "true").lower() != "false"
            return json_resp({"items": PersonnelRepository.list_asset_responsibilities(aid, include_inherited=inc_inherited)})

        if clean_path == "/api/responsibilities" and method == "POST":
            saved = PersonnelRepository.add_asset_responsibility(payload)
            return json_resp({"item": saved}, 201)

        if clean_path.startswith("/api/responsibilities/") and method == "DELETE":
            rid = int(clean_path.rsplit("/", 1)[1])
            return json_resp({"deleted": PersonnelRepository.delete_asset_responsibility(rid)})

        return json_resp({"error": f"مسیر {clean_path} یافت نشد."}, 404)

    except PermissionError as exc:
        msg = str(exc)
        status_code = 401 if any(k in msg for k in ("ورود", "نادرست", "تایید", "غیرفعال", "نشست")) else 403
        return json_resp({"error": msg}, status_code)
    except KeyError as exc:
        return json_resp({"error": str(exc)}, 404)
    except ValueError as exc:
        return json_resp({"error": str(exc)}, 400)
    except Exception as exc:  # noqa: BLE001
        return json_resp({"error": f"خطای داخلی سرور: {exc}"}, 500)
