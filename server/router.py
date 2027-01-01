"""
Framework-agnostic API router for PM v0.0.0.5:
  - Granular RBAC (`user_can`: view, create, edit, delete, export, import, approve)
  - Strict "Invisible App" enforcement (404 on unauthorized form access, stealth developer isolation)
  - Forensic event & traceback logging (`app_logs`)
  - Asset level definitions, external attachments (disk + S3), per-section export & dry-run import
  - Leave/shift swap, user preferences (i18n/calendar/timezone/units), Firebase link
  - Modular webhooks, custom fields, scoped external `/api/v1/integrations/*` API keys
  - Permanent 403 block on source/doc download routes
"""

from __future__ import annotations

import base64
import json
from pathlib import Path
from typing import Any

from config import (
    ALL_PERMISSION_MODULES,
    APP_NAME,
    APP_VERSION,
    ASSET_RESPONSIBILITY_ROLES,
    BACKUPS_DIR,
    ORG_DIVISIONS,
    TECHNICAL_CATEGORIES,
    detect_runtime_environment,
)
from db_manager import (
    AdminAffairsRepository,
    ArchiveRepository,
    AssetsRepository,
    BackupRepository,
    IntegrationsRepository,
    InventoryRepository,
    MaintenanceRepository,
    OvertimeRepository,
    PersonnelRepository,
    ShiftEngine,
    StorageRepository,
    WarehouseRepository,
    emit_event,
    get_backend_info,
    get_connection,
    init_database,
    log_event,
)
from db_manager.backup_repo import SECTION_TABLES
from db_manager.personnel_repo import ACTION_KEYS, SESSION_COOKIE_NAME, extract_session_token
from db_manager.scope_helper import user_can
from form_builder import FormBuilder
import forms  # noqa: F401


def _is_developer(user: dict[str, Any] | None) -> bool:
    return bool(user and user.get("is_developer"))


def _module_for_path(clean_path: str) -> str:
    if clean_path == "/api/dashboard":
        return "main"
    if clean_path.startswith("/api/forms/"):
        fid = clean_path.split("/api/forms/", 1)[1]
        return "guide" if fid == "guide" else fid
    if clean_path.startswith("/api/developer") or clean_path.startswith("/api/database"):
        return "developer"
    if clean_path.startswith("/api/assets") or clean_path.startswith("/api/asset-levels") or clean_path.startswith("/api/equipment-types"):
        return "assets_tree"
    if clean_path.startswith("/api/bom"):
        return "bom_extractor"
    if clean_path.startswith("/api/work-orders") or clean_path.startswith("/api/pm-schedules") or clean_path.startswith("/api/action-templates") or clean_path.startswith("/api/closure"):
        return "work_orders"
    if clean_path.startswith("/api/inventory") or clean_path.startswith("/api/part-categories"):
        return "spare_parts"
    if (
        clean_path.startswith("/api/storekeeper")
        or clean_path.startswith("/api/warehouse")
        or clean_path.startswith("/api/part-requisitions")
        or clean_path.startswith("/api/purchase-requests")
    ):
        return "storekeeper"
    if clean_path.startswith("/api/admin-affairs"):
        return "admin_affairs"
    if clean_path.startswith("/api/archive") or clean_path.startswith("/api/edit-history"):
        return "archive"
    if clean_path.startswith("/api/em-logs"):
        return "em_logs"
    if clean_path.startswith("/api/work-reports"):
        return "work_reports"
    if clean_path.startswith("/api/integrations"):
        return "integrations"
    if clean_path.startswith("/api/overtime") or clean_path.startswith("/api/personal-events"):
        return "personal_events"
    if (
        clean_path.startswith("/api/personnel")
        or clean_path.startswith("/api/roles")
        or clean_path.startswith("/api/shifts")
        or clean_path.startswith("/api/shift-types")
        or clean_path.startswith("/api/shift-codes")
        or clean_path.startswith("/api/org-units")
        or clean_path.startswith("/api/responsibilities")
        or clean_path.startswith("/api/leave-swaps")
        or clean_path.startswith("/api/permissions")
        or clean_path.startswith("/api/permission-groups")
    ):
        return "personnel_org"
    return "main"


def _module_for_section(section_key: str) -> str:
    if section_key == "full":
        return "developer"
    if section_key in ("shifts", "personnel_org"):
        return "personnel_org"
    if section_key in SECTION_TABLES:
        return section_key
    return "developer"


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
    """Dispatch an API request with granular RBAC, forensic logging, and external integrations."""
    init_database()
    qp = query_params or {}
    payload = body or {}
    req_headers = {k.lower(): v for k, v in (headers or {}).items()}
    clean_path = path.rstrip("/") or "/"
    current_user: dict[str, Any] | None = None

    def json_resp(data: Any, status: int = 200, extra_headers: dict[str, str] | None = None) -> tuple[int, dict[str, str], bytes]:
        encoded = json.dumps(data, ensure_ascii=False).encode("utf-8")
        hdrs = {"Content-Type": "application/json; charset=utf-8"}
        if extra_headers:
            hdrs.update(extra_headers)
        return status, hdrs, encoded

    try:
        # Permanently block source/doc bundle downloads inside app
        if clean_path == "/api/export/bundle" or clean_path.startswith("/api/docs"):
            return json_resp({"error": "دسترسی و دانلود فایل‌های برنامه از داخل سامانه غیرفعال شده است."}, 403)

        # ---------------- External API Key Routes (/api/v1/integrations/*) ----------------
        if clean_path.startswith("/api/v1/integrations/"):
            auth_hdr = req_headers.get("authorization") or ""
            api_token = auth_hdr.split(" ", 1)[1].strip() if auth_hdr.startswith("Bearer ") else str(qp.get("api_key") or "")
            req_scope = "write" if method in ("POST", "PUT", "PATCH") else ("export" if "/export/" in clean_path else "read")
            key_info = IntegrationsRepository.verify_api_key(api_token, required_scope=req_scope)
            if not key_info:
                return json_resp({"error": "Invalid or unauthorized API key"}, 401)

            if clean_path == "/api/v1/integrations/assets" and method == "GET":
                return json_resp({"items": AssetsRepository.get_all_flat()})
            if clean_path == "/api/v1/integrations/work-orders" and method == "GET":
                return json_resp({"items": MaintenanceRepository.list_work_orders()})
            if clean_path == "/api/v1/integrations/work-orders" and method == "POST":
                created = MaintenanceRepository.create_work_order(payload)
                emit_event("work_order.created", created)
                return json_resp({"item": created}, 201)
            if clean_path == "/api/v1/integrations/em-logs" and method == "GET":
                return json_resp({"items": MaintenanceRepository.list_em_logs()})
            if clean_path == "/api/v1/integrations/em-logs" and method == "POST":
                created = MaintenanceRepository.create_em_log(payload)
                emit_event("em.created", created)
                return json_resp({"item": created}, 201)
            if clean_path == "/api/v1/integrations/inventory" and method == "GET":
                return json_resp({"items": InventoryRepository.list_parts()})
            if clean_path.startswith("/api/v1/integrations/export/") and method == "GET":
                sec = clean_path.rsplit("/", 1)[1]
                fmt = str(qp.get("format") or "json")
                ctype, fname, content = BackupRepository.export_section(sec, fmt, include_developer=False)
                return 200, {"Content-Type": ctype, "Content-Disposition": f'attachment; filename="{fname}"'}, content
            return json_resp({"error": f"External endpoint not found: {clean_path}"}, 404)

        # ---------------- Public Auth & Health Endpoints ----------------
        if clean_path == "/api/health" and method == "GET":
            binfo = get_backend_info()
            return json_resp({
                "status": "ok",
                "app_name": APP_NAME,
                "version": APP_VERSION,
                "environment": detect_runtime_environment(),
                "database_backend": binfo["backend"],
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
                "permission_actions": list(ACTION_KEYS),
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

        if clean_path == "/api/auth/change-password" and method == "POST":
            mode = str(payload.get("mode") or ("recovery_code" if payload.get("recovery_code") else "current")).strip()
            ident = str(payload.get("identifier") or payload.get("username") or payload.get("personnel_code") or "").strip()
            new_pw = str(payload.get("new_password") or "")
            if mode == "recovery_code":
                res = PersonnelRepository.reset_password_with_recovery_code(
                    ident,
                    str(payload.get("recovery_code") or ""),
                    new_pw,
                )
            else:
                res = PersonnelRepository.change_password_with_current(
                    ident,
                    str(payload.get("current_password") or ""),
                    new_pw,
                )
            return json_resp(res)

        if clean_path == "/api/auth/firebase" and method == "POST":
            # Called after Node/Firebase Admin token verification (or direct verified uid payload)
            res = PersonnelRepository.login_with_firebase(payload)
            if "token" in res:
                cookie_val = _build_session_cookie(res["token"], res["max_age"], req_headers)
                return json_resp(res, 200, {"Set-Cookie": cookie_val})
            return json_resp(res, 202)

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

        # User UI / i18n / Calendar / Unit Preferences
        if clean_path == "/api/auth/preferences" and method in ("PATCH", "POST"):
            updated_user = PersonnelRepository.update_user_preferences(int(current_user["id"]), payload)
            return json_resp({"user": updated_user})

        # ---------------- Developer-Exclusive Endpoints ----------------
        if clean_path.startswith("/api/developer") or clean_path.startswith("/api/database"):
            if not _is_developer(current_user):
                return json_resp({"error": "فرم مورد نظر یافت نشد."}, 404)

            if clean_path == "/api/developer/overview" and method == "GET":
                return json_resp(BackupRepository.get_database_overview(include_developer=True))

            if clean_path == "/api/developer/logs" and method == "GET":
                items = IntegrationsRepository.list_app_logs(
                    level=qp.get("level"),
                    category=qp.get("category"),
                    search=qp.get("search") or "",
                    module=qp.get("module"),
                    username=qp.get("username"),
                    error_signature=qp.get("error_signature"),
                    date_from=qp.get("date_from"),
                    date_to=qp.get("date_to"),
                    limit=int(qp.get("limit") or 200),
                )
                return json_resp({"items": items})

            if clean_path == "/api/developer/logs/grouped" and method == "GET":
                items = IntegrationsRepository.list_grouped_app_logs(
                    level=qp.get("level"),
                    category=qp.get("category"),
                    search=qp.get("search") or "",
                    date_from=qp.get("date_from"),
                    date_to=qp.get("date_to"),
                    limit=int(qp.get("limit") or 100),
                )
                return json_resp({"items": items})

            if clean_path == "/api/developer/logs/export" and method == "GET":
                log_id_raw = qp.get("log_id")
                log_id_val = int(log_id_raw) if log_id_raw and str(log_id_raw).isdigit() else None
                exp = IntegrationsRepository.export_app_logs(
                    fmt=str(qp.get("format") or "json"),
                    log_id=log_id_val,
                    scope=str(qp.get("scope") or "filtered"),
                    level=qp.get("level"),
                    category=qp.get("category"),
                    search=qp.get("search") or "",
                    module=qp.get("module"),
                    username=qp.get("username"),
                    error_signature=qp.get("error_signature"),
                    date_from=qp.get("date_from"),
                    date_to=qp.get("date_to"),
                )
                return (
                    200,
                    {
                        "Content-Type": exp["mime_type"],
                        "Content-Disposition": f'attachment; filename="{exp["filename"]}"',
                    },
                    exp["content_bytes"],
                )

            if clean_path == "/api/developer/logs" and method == "DELETE":
                deleted = IntegrationsRepository.clear_app_logs(int(qp.get("before_days") or 0))
                return json_resp({"deleted": deleted})

            if clean_path == "/api/developer/backup-now" and method == "POST":
                BACKUPS_DIR.mkdir(parents=True, exist_ok=True)
                stamp = __import__("datetime").datetime.now().strftime("%Y%m%d_%H%M%S")
                saved_files: list[dict[str, Any]] = []
                for fmt in ("db", "xlsx", "sql"):
                    _, fname, content = BackupRepository.export_full(fmt, include_developer=True)
                    dest = BACKUPS_DIR / f"{stamp}_{fname}"
                    dest.write_bytes(content)
                    saved_files.append({"filename": dest.name, "path": str(dest), "size_bytes": len(content)})
                log_event("INFO", "backup", f"Manual multi-format backup created in {BACKUPS_DIR}", user_id=int(current_user["id"]))
                return json_resp({"ok": True, "backups_dir": str(BACKUPS_DIR), "files": saved_files})

            if clean_path == "/api/developer/migrate-pg" and method == "POST":
                from db_manager.migrate_pg import migrate_sqlite_to_postgres

                result = migrate_sqlite_to_postgres()
                return json_resp(result)

            if clean_path == "/api/developer/export" and method == "GET":
                scope = str(qp.get("scope") or "all").strip()
                fmt = str(qp.get("format") or "xlsx").strip()
                if scope in ("all", "full"):
                    ctype, fname, content = BackupRepository.export_full(fmt, include_developer=True)
                else:
                    ctype, fname, content = BackupRepository.export_section(scope, fmt, include_developer=True)
                return 200, {"Content-Type": ctype, "Content-Disposition": f'attachment; filename="{fname}"'}, content

            if clean_path == "/api/developer/import/validate" and method == "POST":
                scope = str(qp.get("scope") or qp.get("section") or "full").strip()
                sec = "full" if scope in ("all", "full") else scope
                fmt = str(qp.get("format") or "").strip()
                fname = str(qp.get("filename") or "").strip()
                data_bytes = raw_body if raw_body is not None else b""
                return json_resp(BackupRepository.validate_import_bytes(sec, data_bytes, fmt=fmt or None, filename=fname, include_developer=True))

            if clean_path in ("/api/developer/import", "/api/developer/import/apply", "/api/database/import") and method == "POST":
                scope = str(qp.get("scope") or qp.get("section") or "full").strip()
                sec = "full" if scope in ("all", "full") else scope
                fmt = str(qp.get("format") or "").strip()
                fname = str(qp.get("filename") or "").strip()
                data_bytes = raw_body if raw_body is not None else b""
                result = BackupRepository.apply_validated_import(sec, data_bytes, fmt=fmt or None, filename=fname, include_developer=True)
                emit_event("import.applied", {"section": sec, "counts": result.get("counts")})
                return json_resp(result)

            if clean_path == "/api/developer/wipe" and method == "POST":
                scope = str(payload.get("scope") or "all").strip()
                preserve_dev = bool(payload.get("preserve_developer", True))
                return json_resp(BackupRepository.wipe_database(scope=scope, preserve_developer=preserve_dev))

            if clean_path == "/api/database/export" and method == "GET":
                fmt = str(qp.get("format") or "db")
                ctype, fname, content = BackupRepository.export_full(fmt, include_developer=True)
                return 200, {"Content-Type": ctype, "Content-Disposition": f'attachment; filename="{fname}"'}, content

            if clean_path.startswith("/api/database/section/"):
                parts = clean_path.split("/")
                if len(parts) == 6:
                    sec_key, action = parts[4], parts[5]
                    if action == "export" and method == "GET":
                        fmt = str(qp.get("format") or "xlsx")
                        ctype, fname, content = BackupRepository.export_section(sec_key, fmt, include_developer=True)
                        return 200, {"Content-Type": ctype, "Content-Disposition": f'attachment; filename="{fname}"'}, content
                    if action == "import" and method == "POST":
                        data_bytes = raw_body if raw_body is not None else json.dumps(payload, ensure_ascii=False).encode("utf-8")
                        return json_resp(BackupRepository.apply_validated_import(sec_key, data_bytes, fmt=qp.get("format"), filename=qp.get("filename", ""), include_developer=True))

        # ---------------- Notifications (Self-service) ----------------
        if clean_path == "/api/notifications" and method == "GET":
            unread_only = qp.get("unread_only") == "true"
            return json_resp(MaintenanceRepository.list_notifications(current_user, unread_only=unread_only))

        if clean_path == "/api/notifications/read" and method == "POST":
            notif_ids = payload.get("ids") if isinstance(payload.get("ids"), list) else None
            return json_resp(MaintenanceRepository.mark_notifications_read(int(current_user["id"]), notif_ids))

        # ---------------- Modular Relational Export & Dry-Run Validated Import ----------------
        if clean_path.startswith("/api/export/") and method == "GET":
            sec = clean_path.split("/api/export/", 1)[1].strip()
            mod_for_sec = _module_for_section(sec)
            if not user_can(current_user, mod_for_sec, "export"):
                return json_resp({"error": "شما مجوز خروجی گرفتن از این بخش را ندارید."}, 403)
            fmt = str(qp.get("format") or "xlsx").strip()
            if sec == "full":
                ctype, fname, content = BackupRepository.export_full(fmt, include_developer=_is_developer(current_user))
            else:
                ctype, fname, content = BackupRepository.export_section(sec, fmt, include_developer=_is_developer(current_user))
            return 200, {"Content-Type": ctype, "Content-Disposition": f'attachment; filename="{fname}"'}, content

        if clean_path == "/api/import/validate" and method == "POST":
            sec = str(qp.get("section") or "assets_tree").strip()
            mod_for_sec = _module_for_section(sec)
            if not user_can(current_user, mod_for_sec, "import"):
                return json_resp({"error": "شما مجوز ایمپورت اطلاعات در این بخش را ندارید."}, 403)
            data_bytes = raw_body if raw_body is not None else b""
            res = BackupRepository.validate_import_bytes(
                sec,
                data_bytes,
                fmt=qp.get("format") or None,
                filename=qp.get("filename") or "",
                include_developer=_is_developer(current_user),
            )
            return json_resp(res)

        if clean_path == "/api/import/apply" and method == "POST":
            sec = str(qp.get("section") or "assets_tree").strip()
            mod_for_sec = _module_for_section(sec)
            if not user_can(current_user, mod_for_sec, "import"):
                return json_resp({"error": "شما مجوز ایمپورت اطلاعات در این بخش را ندارید."}, 403)
            data_bytes = raw_body if raw_body is not None else b""
            res = BackupRepository.apply_validated_import(
                sec,
                data_bytes,
                fmt=qp.get("format") or None,
                filename=qp.get("filename") or "",
                include_developer=_is_developer(current_user),
            )
            emit_event("import.applied", {"section": sec, "counts": res.get("counts")})
            return json_resp(res)

        # ---------------- External Attachments (Disk / S3) ----------------
        if clean_path == "/api/attachments" and method == "GET":
            etype = qp.get("entity_type")
            eid = int(qp["entity_id"]) if qp.get("entity_id") and str(qp["entity_id"]).isdigit() else None
            return json_resp({"items": StorageRepository.list_attachments(entity_type=etype, entity_id=eid)})

        if clean_path == "/api/attachments" and method == "POST":
            if payload and payload.get("content_base64"):
                etype = str(payload.get("entity_type") or "asset")
                eid = int(payload.get("entity_id") or 0)
                fname = str(payload.get("filename") or "attachment.bin")
                mime = str(payload.get("mime_type") or "")
                b64 = str(payload.get("content_base64") or "")
                if "," in b64 and b64.startswith("data:"):
                    b64 = b64.split(",", 1)[1]
                raw_file = base64.b64decode(b64)
            else:
                etype = str(qp.get("entity_type") or "asset")
                eid = int(qp.get("entity_id") or 0)
                fname = str(qp.get("filename") or "attachment.bin")
                mime = str(qp.get("mime_type") or req_headers.get("content-type") or "")
                raw_file = raw_body or b""
            if not eid:
                return json_resp({"error": "شناسه رکورد (entity_id) برای پیوست الزامی است."}, 400)
            mod_map = {
                "asset": "assets_tree",
                "work_order": "work_orders",
                "em_log": "em_logs",
                "spare_part": "spare_parts",
                "work_report": "work_reports",
                "personnel_dossier": "admin_affairs",
            }
            target_mod = mod_map.get(etype, "assets_tree")
            can_upload = user_can(current_user, target_mod, "edit") or (etype == "spare_part" and user_can(current_user, "storekeeper", "edit"))
            if not can_upload:
                return json_resp({"error": "شما مجوز آپلود پیوست برای این بخش را ندارید."}, 403)
            saved = StorageRepository.save_attachment(
                entity_type=etype,
                entity_id=eid,
                original_name=fname,
                raw_bytes=raw_file,
                mime_type=mime,
                uploaded_by=int(current_user["id"]),
            )
            return json_resp({"item": saved}, 201)

        if clean_path.startswith("/api/attachments/") and clean_path.endswith("/download") and method == "GET":
            att_id = int(clean_path.split("/")[3])
            meta, raw_bytes = StorageRepository.read_attachment_bytes(att_id)
            disp = "inline" if str(meta.get("mime_type", "")).startswith("image/") else "attachment"
            return (
                200,
                {
                    "Content-Type": str(meta.get("mime_type") or "application/octet-stream"),
                    "Content-Disposition": f'{disp}; filename="{Path(str(meta["original_name"])).name}"',
                },
                raw_bytes,
            )

        if clean_path.startswith("/api/attachments/") and method == "DELETE":
            att_id = int(clean_path.rsplit("/", 1)[1])
            return json_resp({"deleted": StorageRepository.delete_attachment(att_id)})

        # ---------------- Approval & Recovery Code Workflow ----------------
        if clean_path.startswith("/api/personnel/") and clean_path.endswith("/approve") and method == "POST":
            if not PersonnelRepository.can_approve_users(current_user) or not user_can(current_user, "personnel_org", "approve"):
                return json_resp({"error": "فقط توسعه‌دهنده، مدیر یا سلسله‌مراتب مجاز با حق تایید می‌توانند ثبت‌نام را تایید کنند."}, 403)
            _ensure_no_privilege_escalation(current_user, payload)
            person_id = int(clean_path.split("/")[3])
            updated = PersonnelRepository.approve_user(person_id, current_user, payload)
            return json_resp({"item": updated})

        if clean_path.startswith("/api/personnel/") and clean_path.endswith("/recovery-code") and method == "POST":
            if not PersonnelRepository.can_approve_users(current_user):
                return json_resp({"error": "فقط مدیر مجاز یا توسعه‌دهنده می‌تواند کد بازیابی یک‌بارمصرف صادر کند."}, 403)
            person_id = int(clean_path.split("/")[3])
            res = PersonnelRepository.generate_recovery_code(person_id, current_user)
            return json_resp(res, 201)

        # ---------------- Granular Module RBAC Enforcement ----------------
        module_key = _module_for_path(clean_path)
        action_needed = "view"
        if method == "POST":
            action_needed = "edit" if payload.get("id") else "create"
        elif method in ("PUT", "PATCH"):
            action_needed = "edit"
        elif method == "DELETE":
            action_needed = "delete"

        # Strict Invisible App check on /api/forms/<id>
        if clean_path.startswith("/api/forms/") and method == "GET":
            form_id = clean_path.split("/api/forms/", 1)[1]
            if not user_can(current_user, module_key, "view"):
                return json_resp({"error": "فرم مورد نظر در دسترس نیست."}, 404)
            envelope = FormBuilder.build_form(form_id, {**qp, "_user": current_user})
            return json_resp(envelope)

        # Shared dropdown / cross-module access rules
        allow_shared_get = False
        if method == "GET" and clean_path in (
            "/api/personnel",
            "/api/shift-codes",
            "/api/shifts/roster",
            "/api/shift-types",
            "/api/asset-levels",
            "/api/leave-swaps/replacement-candidates",
            "/api/part-categories",
        ):
            allow_shared_get = True
        elif clean_path.startswith("/api/inventory") or clean_path == "/api/part-categories":
            allow_shared_get = user_can(current_user, "spare_parts", action_needed) or user_can(current_user, "storekeeper", action_needed)
        elif clean_path.startswith("/api/part-requisitions"):
            if clean_path.endswith("/review"):
                allow_shared_get = (
                    user_can(current_user, "storekeeper", "approve")
                    or user_can(current_user, "work_orders", "approve")
                    or user_can(current_user, "personnel_org", "approve")
                    or PersonnelRepository.can_approve_users(current_user)
                )
            elif clean_path.endswith("/deliver"):
                allow_shared_get = user_can(current_user, "storekeeper", "edit") or user_can(current_user, "storekeeper", "approve")
            elif method == "POST":
                allow_shared_get = (
                    user_can(current_user, "storekeeper", "create")
                    or user_can(current_user, "work_orders", "create")
                    or user_can(current_user, "work_orders", "edit")
                    or user_can(current_user, "spare_parts", "create")
                )
            else:
                allow_shared_get = (
                    user_can(current_user, "storekeeper", "view")
                    or user_can(current_user, "work_orders", "view")
                    or user_can(current_user, "spare_parts", "view")
                )
        elif clean_path.startswith("/api/purchase-requests"):
            if clean_path.endswith("/review"):
                allow_shared_get = (
                    user_can(current_user, "storekeeper", "approve")
                    or user_can(current_user, "work_orders", "approve")
                    or user_can(current_user, "admin_affairs", "approve")
                    or user_can(current_user, "personnel_org", "approve")
                    or PersonnelRepository.can_approve_users(current_user)
                )
            elif clean_path.endswith("/receive"):
                allow_shared_get = user_can(current_user, "storekeeper", "edit") or user_can(current_user, "storekeeper", "approve")
            elif method == "POST":
                allow_shared_get = (
                    user_can(current_user, "storekeeper", "create")
                    or user_can(current_user, "work_orders", "create")
                    or user_can(current_user, "spare_parts", "create")
                    or user_can(current_user, "admin_affairs", "create")
                )
            else:
                allow_shared_get = (
                    user_can(current_user, "storekeeper", "view")
                    or user_can(current_user, "work_orders", "view")
                    or user_can(current_user, "spare_parts", "view")
                    or user_can(current_user, "admin_affairs", "view")
                )
        elif method == "GET" and clean_path == "/api/responsibilities":
            allow_shared_get = user_can(current_user, "assets_tree", "view") or user_can(current_user, "personnel_org", "view")
        elif clean_path in ("/api/responsibilities", "/api/responsibilities/batch"):
            allow_shared_get = user_can(current_user, "assets_tree", action_needed) or user_can(current_user, "personnel_org", action_needed)
        elif clean_path.startswith("/api/leave-swaps"):
            eff_act = "approve" if clean_path.endswith("/status") else action_needed
            allow_shared_get = (
                user_can(current_user, "personal_events", eff_act)
                or user_can(current_user, "admin_affairs", eff_act)
                or user_can(current_user, "personnel_org", eff_act)
            )
        elif clean_path.startswith("/api/overtime") or clean_path.startswith("/api/personal-events"):
            eff_act = "approve" if clean_path.endswith("/status") else ("export" if clean_path.endswith("/export") else action_needed)
            allow_shared_get = (
                user_can(current_user, "personal_events", eff_act)
                or user_can(current_user, "admin_affairs", eff_act)
                or user_can(current_user, "personnel_org", eff_act)
            )
        elif clean_path.startswith("/api/shift-types") or clean_path.startswith("/api/shift-codes") or clean_path.startswith("/api/shifts"):
            allow_shared_get = (
                user_can(current_user, "admin_affairs", action_needed)
                or user_can(current_user, "personnel_org", action_needed)
            )
        elif clean_path == "/api/edit-history" and method == "GET":
            allow_shared_get = (
                user_can(current_user, "archive", "view")
                or user_can(current_user, "work_orders", "view")
                or user_can(current_user, "em_logs", "view")
            )
        elif clean_path == "/api/closure/settings":
            if method == "GET":
                allow_shared_get = user_can(current_user, "work_orders", "view") or user_can(current_user, "em_logs", "view")
            else:
                allow_shared_get = (
                    user_can(current_user, "work_orders", "approve")
                    or user_can(current_user, "em_logs", "approve")
                    or user_can(current_user, "personnel_org", "approve")
                )
        elif clean_path.startswith("/api/work-orders/") and (
            method == "PUT"
            or clean_path.endswith("/progress")
            or clean_path.endswith("/submit-closure")
            or clean_path.endswith("/review-closure")
        ):
            allow_shared_get = user_can(current_user, "work_orders", "view") or user_can(current_user, "em_logs", "approve")
        elif clean_path.startswith("/api/em-logs/") and (
            method == "PUT"
            or clean_path.endswith("/progress")
            or clean_path.endswith("/review-closure")
        ):
            allow_shared_get = user_can(current_user, "em_logs", "view") or user_can(current_user, "work_orders", "approve")
        elif method == "GET" and clean_path == "/api/integrations/custom-fields":
            allow_shared_get = True

        if not allow_shared_get and not user_can(current_user, module_key, action_needed):
            return json_resp({"error": f"شما مجوز «{action_needed}» در بخش «{module_key}» را ندارید."}, 403)

        # ---------------- Protected Business Endpoints ----------------
        if clean_path == "/api/dashboard" and method == "GET":
            kpis = MaintenanceRepository.get_dashboard_kpis(user=current_user)
            kpis["pending_approvals_count"] = (
                PersonnelRepository.get_auth_status()["pending_count"]
                if PersonnelRepository.can_approve_users(current_user)
                else 0
            )
            binfo = get_backend_info()
            kpis["database_backend"] = binfo["backend"]
            return json_resp(kpis)

        # User-Editable Asset Levels
        if clean_path == "/api/asset-levels" and method == "GET":
            return json_resp({"items": AssetsRepository.list_level_definitions()})

        if clean_path == "/api/asset-levels" and method in ("POST", "PUT"):
            if isinstance(payload.get("items"), list):
                items = AssetsRepository.save_all_level_definitions(payload["items"], sync_existing=bool(payload.get("sync_existing", True)))
                return json_resp({"items": items})
            saved = AssetsRepository.save_level_definition(payload)
            return json_resp({"item": saved}, 201)

        if clean_path.startswith("/api/asset-levels/") and method == "DELETE":
            lvl_num = int(clean_path.rsplit("/", 1)[1])
            return json_resp({"deleted": AssetsRepository.delete_level_definition(lvl_num)})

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

        # Assets Tree (Strictly Scoped + Spinner Level Resolution)
        if clean_path == "/api/assets/tree" and method == "GET":
            return json_resp({
                "tree": AssetsRepository.get_tree(user=current_user),
                "flat": AssetsRepository.get_all_flat(user=current_user),
                "levels": AssetsRepository.list_level_definitions(),
            })

        if clean_path == "/api/assets/node" and method == "POST":
            created = AssetsRepository.create_node(payload, user=current_user)
            emit_event("asset.created", created)
            return json_resp({"node": created}, 201)

        if clean_path.startswith("/api/assets/node/") and method == "PUT":
            node_id = int(clean_path.rsplit("/", 1)[1])
            updated = AssetsRepository.update_node(node_id, payload, user=current_user)
            emit_event("asset.updated", updated)
            return json_resp({"node": updated})

        if clean_path.startswith("/api/assets/node/") and method == "DELETE":
            node_id = int(clean_path.rsplit("/", 1)[1])
            ok = AssetsRepository.delete_node(node_id, user=current_user)
            if ok:
                emit_event("asset.deleted", {"id": node_id})
            return json_resp({"deleted": ok})

        # BOM Extractor
        if clean_path == "/api/bom/filter" and method == "GET":
            return json_resp(AssetsRepository.get_bom_cascade(qp, user=current_user))

        if clean_path == "/api/bom/export" and method == "GET":
            if not user_can(current_user, "bom_extractor", "export"):
                return json_resp({"error": "شما مجوز خروجی BOM را ندارید."}, 403)
            fmt = str(qp.get("format") or "csv").lower()
            if fmt in ("xlsx", "json", "sql", "db"):
                ctype, fname, content = BackupRepository.export_section("bom_extractor", fmt, include_developer=_is_developer(current_user))
                return 200, {"Content-Type": ctype, "Content-Disposition": f'attachment; filename="{fname}"'}, content
            csv_text = AssetsRepository.export_bom_csv(qp, user=current_user)
            return 200, {"Content-Type": "text/csv; charset=utf-8", "Content-Disposition": 'attachment; filename="bom_extract.csv"'}, csv_text.encode("utf-8")

        # Action Templates
        if clean_path == "/api/action-templates" and method == "GET":
            return json_resp({"items": MaintenanceRepository.list_action_templates(qp.get("equipment_type"))})

        if clean_path == "/api/action-templates" and method == "POST":
            created = MaintenanceRepository.create_action_template(payload)
            return json_resp({"item": created}, 201)

        if clean_path.startswith("/api/action-templates/") and method == "DELETE":
            tpl_id = int(clean_path.rsplit("/", 1)[1])
            return json_resp({"deleted": MaintenanceRepository.delete_action_template(tpl_id)})

        # PM Schedules & Work Orders
        if clean_path == "/api/pm-schedules" and method == "GET":
            return json_resp({"items": MaintenanceRepository.list_pm_schedules(user=current_user)})

        if clean_path == "/api/pm-schedules" and method == "POST":
            created = MaintenanceRepository.create_pm_schedule(payload, user=current_user)
            return json_resp({"item": created}, 201)

        if clean_path == "/api/closure/settings" and method == "GET":
            return json_resp({"settings": MaintenanceRepository.get_closure_settings()})

        if clean_path == "/api/closure/settings" and method in ("POST", "PUT"):
            return json_resp({"settings": MaintenanceRepository.save_closure_settings(payload, user=current_user)})

        if clean_path == "/api/work-orders" and method == "GET":
            return json_resp({
                "items": MaintenanceRepository.list_work_orders(
                    qp.get("status", "all"),
                    user=current_user,
                    include_archived=qp.get("include_archived") == "true",
                )
            })

        if clean_path == "/api/work-orders" and method == "POST":
            created = MaintenanceRepository.create_work_order(payload, user=current_user)
            emit_event("work_order.created", created)
            return json_resp({"item": created}, 201)

        if clean_path.startswith("/api/work-orders/") and clean_path.endswith("/progress") and method == "POST":
            wo_id = int(clean_path.split("/")[3])
            updated = MaintenanceRepository.log_work_order_progress(wo_id, payload, user=current_user)
            emit_event("work_order.progress", updated)
            return json_resp({"item": updated})

        if clean_path.startswith("/api/work-orders/") and clean_path.endswith("/submit-closure") and method == "POST":
            wo_id = int(clean_path.split("/")[3])
            updated = MaintenanceRepository.submit_work_order_closure(wo_id, payload, user=current_user)
            emit_event("work_order.closure_submitted", updated)
            return json_resp({"item": updated})

        if clean_path.startswith("/api/work-orders/") and clean_path.endswith("/review-closure") and method == "POST":
            wo_id = int(clean_path.split("/")[3])
            updated = MaintenanceRepository.review_work_order_closure(
                wo_id,
                str(payload.get("decision") or "approve"),
                str(payload.get("notes") or ""),
                user=current_user,
            )
            emit_event("work_order.closure_reviewed", updated)
            return json_resp({"item": updated})

        if clean_path.startswith("/api/work-orders/") and clean_path.endswith("/status") and method == "PATCH":
            wo_id = int(clean_path.split("/")[3])
            updated = MaintenanceRepository.update_work_order_status(wo_id, str(payload.get("status", "completed")), user=current_user)
            if updated.get("status") == "completed":
                emit_event("work_order.completed", updated)
            return json_resp({"item": updated})

        if clean_path.startswith("/api/work-orders/") and method == "PUT":
            wo_id = int(clean_path.rsplit("/", 1)[1])
            updated = MaintenanceRepository.update_work_order(
                wo_id,
                payload,
                user=current_user,
                channel=str(payload.get("channel") or "form_edit"),
            )
            emit_event("work_order.updated", updated)
            return json_resp({"item": updated})

        # Spare Parts Inventory & Storekeeper Docs / Audits / Requisitions / Purchase Requests
        if clean_path == "/api/inventory" and method == "GET":
            return json_resp({
                "items": InventoryRepository.list_parts(
                    qp.get("low_stock") == "true",
                    qp.get("search", ""),
                    user=current_user,
                    for_warehouse=qp.get("for_warehouse") == "true",
                )
            })

        if clean_path == "/api/inventory" and method == "POST":
            saved = InventoryRepository.create_or_update_part(payload, user=current_user)
            return json_resp({"item": saved}, 201)

        if clean_path.startswith("/api/inventory/") and clean_path.endswith("/adjust") and method == "POST":
            part_id = int(clean_path.split("/")[3])
            updated = InventoryRepository.adjust_stock(
                part_id,
                float(payload.get("delta", 0)),
                user=current_user,
                reason=str(payload.get("reason") or ""),
                doc_type=str(payload.get("doc_type") or ""),
                reference_code=str(payload.get("reference_code") or ""),
            )
            emit_event("inventory.adjusted", updated)
            return json_resp({"item": updated})

        if clean_path.startswith("/api/inventory/") and method == "DELETE":
            part_id = int(clean_path.rsplit("/", 1)[1])
            return json_resp({"deleted": InventoryRepository.delete_part(part_id, user=current_user)})

        if clean_path == "/api/warehouse/documents" and method == "GET":
            return json_resp({
                "items": WarehouseRepository.list_documents(
                    user=current_user,
                    doc_type=qp.get("doc_type") or "",
                    search=qp.get("search") or "",
                    part_code=qp.get("part_code") or "",
                    part_name=qp.get("part_name") or "",
                    org_unit=qp.get("org_unit") or "",
                    asset_query=qp.get("asset_query") or "",
                )
            })

        if clean_path == "/api/warehouse/documents" and method == "POST":
            created = WarehouseRepository.create_manual_document(payload, user=current_user)
            emit_event("warehouse_document.created", created)
            return json_resp({"item": created}, 201)

        if clean_path == "/api/warehouse/audits" and method == "GET":
            return json_resp({"items": WarehouseRepository.list_audits(user=current_user)})

        if clean_path == "/api/warehouse/audits" and method == "POST":
            created = WarehouseRepository.create_audit(payload, user=current_user)
            emit_event("warehouse_audit.created", created)
            return json_resp({"item": created}, 201)

        if clean_path == "/api/storekeeper/settings" and method == "GET":
            return json_resp({"settings": WarehouseRepository.get_settings()})

        if clean_path == "/api/storekeeper/settings" and method in ("POST", "PUT"):
            return json_resp({"settings": WarehouseRepository.save_settings(payload, user=current_user)})

        if clean_path == "/api/part-requisitions" and method == "GET":
            wo_id_raw = qp.get("work_order_id")
            wo_id = int(wo_id_raw) if wo_id_raw and str(wo_id_raw).isdigit() else None
            return json_resp({
                "items": WarehouseRepository.list_part_requisitions(
                    user=current_user,
                    work_order_id=wo_id,
                    status=qp.get("status") or "",
                    for_storekeeper=qp.get("for_storekeeper") == "true",
                    part_code=qp.get("part_code") or "",
                    part_name=qp.get("part_name") or "",
                    org_unit=qp.get("org_unit") or "",
                    asset_query=qp.get("asset_query") or "",
                )
            })

        if clean_path == "/api/part-requisitions" and method == "POST":
            created = WarehouseRepository.create_part_requisition(payload, user=current_user)
            emit_event("part_requisition.created", created)
            return json_resp({"item": created}, 201)

        if clean_path.startswith("/api/part-requisitions/") and clean_path.endswith("/review") and method == "POST":
            req_id = int(clean_path.split("/")[3])
            updated = WarehouseRepository.review_part_requisition(
                req_id,
                str(payload.get("decision") or payload.get("status") or "approved"),
                str(payload.get("notes") or ""),
                user=current_user,
            )
            emit_event("part_requisition.reviewed", updated)
            return json_resp({"item": updated})

        if clean_path.startswith("/api/part-requisitions/") and clean_path.endswith("/deliver") and method == "POST":
            req_id = int(clean_path.split("/")[3])
            delivered_qty = float(payload["delivered_qty"]) if payload.get("delivered_qty") not in (None, "") else None
            updated = WarehouseRepository.deliver_part_requisition(
                req_id,
                delivered_qty=delivered_qty,
                notes=str(payload.get("notes") or ""),
                user=current_user,
            )
            emit_event("part_requisition.delivered", updated)
            return json_resp({"item": updated})

        if clean_path == "/api/purchase-requests" and method == "GET":
            return json_resp({
                "items": WarehouseRepository.list_purchase_requests(
                    user=current_user,
                    status=qp.get("status") or "",
                    for_storekeeper=qp.get("for_storekeeper") == "true",
                    part_code=qp.get("part_code") or "",
                    part_name=qp.get("part_name") or "",
                    org_unit=qp.get("org_unit") or "",
                    asset_query=qp.get("asset_query") or "",
                )
            })

        if clean_path == "/api/purchase-requests" and method == "POST":
            created = WarehouseRepository.create_purchase_request(payload, user=current_user)
            emit_event("purchase_request.created", created)
            return json_resp({"item": created}, 201)

        if clean_path.startswith("/api/purchase-requests/") and clean_path.endswith("/review") and method == "POST":
            pr_id = int(clean_path.split("/")[3])
            updated = WarehouseRepository.review_purchase_request(
                pr_id,
                str(payload.get("decision") or payload.get("status") or "approved"),
                str(payload.get("notes") or ""),
                user=current_user,
            )
            emit_event("purchase_request.reviewed", updated)
            return json_resp({"item": updated})

        if clean_path.startswith("/api/purchase-requests/") and clean_path.endswith("/receive") and method == "POST":
            pr_id = int(clean_path.split("/")[3])
            recv_qty = float(payload["received_qty"]) if payload.get("received_qty") not in (None, "") else None
            updated = WarehouseRepository.receive_purchase_request(
                pr_id,
                received_qty=recv_qty,
                asset_node_id=int(payload["asset_node_id"]) if payload.get("asset_node_id") else None,
                category=str(payload.get("category") or "مکانیکی"),
                location=str(payload.get("location") or ""),
                notes=str(payload.get("notes") or ""),
                user=current_user,
            )
            emit_event("purchase_request.received", updated)
            return json_resp({"item": updated})

        # Emergency Breakdowns (EM)
        if clean_path == "/api/em-logs/dispatch-preview":
            aid = int(payload.get("asset_node_id") or qp.get("asset_node_id") or 0)
            if not aid:
                return json_resp({"error": "شناسه تجهیز برای پیش‌نمایش الزامی است."}, 400)
            discs = payload.get("disciplines") if method == "POST" else qp.get("disciplines")
            dt_str = payload.get("started_at") if method == "POST" else qp.get("started_at")
            return json_resp(MaintenanceRepository.preview_em_dispatch(aid, discs, dt_str))

        if clean_path == "/api/em-logs" and method == "GET":
            return json_resp({
                "items": MaintenanceRepository.list_em_logs(
                    user=current_user,
                    include_archived=qp.get("include_archived") == "true",
                )
            })

        if clean_path == "/api/em-logs" and method == "POST":
            created = MaintenanceRepository.create_em_log(payload, user=current_user)
            emit_event("em.created", created)
            return json_resp({"item": created}, 201)

        if clean_path.startswith("/api/em-logs/") and clean_path.endswith("/progress") and method == "POST":
            em_id = int(clean_path.split("/")[3])
            updated = MaintenanceRepository.log_em_progress(em_id, payload, user=current_user)
            emit_event("em.progress", updated)
            return json_resp({"item": updated})

        if clean_path.startswith("/api/em-logs/") and clean_path.endswith("/review-closure") and method == "POST":
            em_id = int(clean_path.split("/")[3])
            updated = MaintenanceRepository.review_em_closure(
                em_id,
                str(payload.get("decision") or "approve"),
                str(payload.get("notes") or ""),
                user=current_user,
            )
            emit_event("em.closure_reviewed", updated)
            return json_resp({"item": updated})

        if clean_path.startswith("/api/em-logs/") and clean_path.endswith("/resolve") and method == "PATCH":
            em_id = int(clean_path.split("/")[3])
            resolved = MaintenanceRepository.resolve_em_log(em_id, payload, user=current_user)
            emit_event("em.resolved", resolved)
            return json_resp({"item": resolved})

        if clean_path.startswith("/api/em-logs/") and method == "PUT":
            em_id = int(clean_path.rsplit("/", 1)[1])
            updated = MaintenanceRepository.update_em_log(
                em_id,
                payload,
                user=current_user,
                channel=str(payload.get("channel") or "form_edit"),
            )
            emit_event("em.updated", updated)
            return json_resp({"item": updated})

        # Work Reports
        if clean_path == "/api/work-reports" and method == "GET":
            return json_resp({"items": MaintenanceRepository.list_work_reports(user=current_user, report_type=qp.get("report_type", "all"))})

        if clean_path == "/api/work-reports" and method == "POST":
            created = MaintenanceRepository.create_work_report(payload, user=current_user)
            emit_event("work_report.created", created)
            return json_resp({"item": created}, 201)

        # Organizational Structure Tree (org_units)
        if clean_path == "/api/org-units" and method == "GET":
            return json_resp({
                "tree": PersonnelRepository.list_org_units_tree(actor_user=current_user),
                "flat": PersonnelRepository.list_org_units_flat(actor_user=current_user),
                "divisions": ORG_DIVISIONS,
            })

        if clean_path == "/api/org-units" and method == "POST":
            saved = PersonnelRepository.save_org_unit(payload, actor_user=current_user)
            return json_resp({"item": saved}, 201)

        if clean_path.startswith("/api/org-units/") and method == "DELETE":
            uid = int(clean_path.rsplit("/", 1)[1])
            return json_resp({"deleted": PersonnelRepository.delete_org_unit(uid, actor_user=current_user)})

        # Organization Roles
        if clean_path == "/api/roles" and method == "GET":
            roles = PersonnelRepository.list_roles(actor_user=current_user)
            if not _is_developer(current_user):
                roles = [r for r in roles if r.get("title") != "توسعه‌دهنده"]
            return json_resp({"items": roles})

        if clean_path == "/api/roles" and method == "POST":
            saved = PersonnelRepository.save_role(payload, actor_user=current_user)
            return json_resp({"item": saved}, 201)

        if clean_path.startswith("/api/roles/") and method == "DELETE":
            role_id = int(clean_path.rsplit("/", 1)[1])
            return json_resp({"deleted": PersonnelRepository.delete_role(role_id, actor_user=current_user)})

        # Configurable Shift Engine + Leave/Swap
        if clean_path == "/api/shift-types" and method == "GET":
            return json_resp({"items": ShiftEngine.list_shift_types()})

        if clean_path == "/api/shift-types" and method == "POST":
            saved = ShiftEngine.save_shift_type(payload, actor_user=current_user)
            return json_resp({"item": saved}, 201)

        if clean_path.startswith("/api/shift-types/") and method == "DELETE":
            stid = int(clean_path.rsplit("/", 1)[1])
            return json_resp({"deleted": ShiftEngine.delete_shift_type(stid, actor_user=current_user)})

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
            saved = PersonnelRepository.save_shift(payload, actor_user=current_user)
            return json_resp({"item": saved}, 201)

        if clean_path.startswith("/api/shifts/") and method == "DELETE":
            shift_id = int(clean_path.rsplit("/", 1)[1])
            return json_resp({"deleted": PersonnelRepository.delete_shift(shift_id, actor_user=current_user)})

        # Leave / Shift Swaps (with Scoped Peer Replacement & Hierarchical Approval)
        if clean_path == "/api/leave-swaps/replacement-candidates" and method == "GET":
            pid_raw = qp.get("personnel_id")
            if pid_raw and str(pid_raw).isdigit() and PersonnelRepository.can_approve_users(current_user):
                target_pid = int(pid_raw)
            else:
                target_pid = int(current_user["id"])
            return json_resp({"items": PersonnelRepository.get_scoped_replacement_candidates(target_pid)})

        if clean_path == "/api/leave-swaps" and method == "GET":
            pid = int(qp["personnel_id"]) if qp.get("personnel_id") and str(qp["personnel_id"]).isdigit() else None
            return json_resp({"items": PersonnelRepository.list_leave_swaps(pid, actor_user=current_user)})

        if clean_path == "/api/leave-swaps" and method == "POST":
            saved = PersonnelRepository.create_leave_swap(payload, actor_user=current_user)
            emit_event("leave_swap.created", saved)
            return json_resp({"item": saved}, 201)

        if clean_path.startswith("/api/leave-swaps/") and clean_path.endswith("/status") and method in ("PATCH", "POST"):
            lid = int(clean_path.split("/")[3])
            updated = PersonnelRepository.update_leave_swap_status(lid, str(payload.get("status") or "approved"), actor_user=current_user)
            emit_event("leave_swap.status_updated", updated)
            return json_resp({"item": updated})

        if clean_path.startswith("/api/leave-swaps/") and method == "DELETE":
            lid = int(clean_path.rsplit("/", 1)[1])
            return json_resp({"deleted": PersonnelRepository.delete_leave_swap(lid, actor_user=current_user)})

        # Overtime & Personal Events Monthly Summary / Exports
        if clean_path == "/api/overtime" and method == "GET":
            pid = int(qp["personnel_id"]) if qp.get("personnel_id") and str(qp["personnel_id"]).isdigit() else None
            jy = int(qp["year"]) if qp.get("year") and str(qp["year"]).isdigit() else None
            jm = int(qp["month"]) if qp.get("month") and str(qp["month"]).isdigit() else None
            items = OvertimeRepository.list_overtime(
                personnel_id=pid,
                jalali_year=jy,
                jalali_month=jm,
                date_from=qp.get("date_from"),
                date_to=qp.get("date_to"),
                status=qp.get("status"),
                actor_user=current_user,
            )
            return json_resp({"items": items})

        if clean_path == "/api/overtime" and method == "POST":
            created = OvertimeRepository.create_overtime(payload, actor_user=current_user)
            emit_event("overtime.created", created)
            return json_resp({"item": created}, 201)

        if clean_path.startswith("/api/overtime/") and clean_path.endswith("/status") and method in ("PATCH", "POST"):
            oid = int(clean_path.split("/")[3])
            updated = OvertimeRepository.update_overtime_status(
                oid,
                str(payload.get("status") or "approved"),
                str(payload.get("review_notes") or ""),
                actor_user=current_user,
            )
            emit_event("overtime.status_updated", updated)
            return json_resp({"item": updated})

        if clean_path.startswith("/api/overtime/") and method == "DELETE":
            oid = int(clean_path.rsplit("/", 1)[1])
            return json_resp({"deleted": OvertimeRepository.delete_overtime(oid, actor_user=current_user)})

        if clean_path == "/api/personal-events/monthly-summary" and method == "GET":
            pid = int(qp["personnel_id"]) if qp.get("personnel_id") and str(qp["personnel_id"]).isdigit() else None
            jy = int(qp["year"]) if qp.get("year") and str(qp["year"]).isdigit() else None
            jm = int(qp["month"]) if qp.get("month") and str(qp["month"]).isdigit() else None
            return json_resp(
                OvertimeRepository.get_monthly_personnel_summary(
                    personnel_id=pid,
                    jalali_year=jy,
                    jalali_month=jm,
                    actor_user=current_user,
                )
            )

        if clean_path == "/api/personal-events/my-requests" and method == "GET":
            return json_resp(PersonnelRepository.get_my_all_requests(current_user))

        if clean_path == "/api/archive" and method == "GET":
            return json_resp(
                ArchiveRepository.list_archive_records(
                    current_user,
                    category=qp.get("category") or "all",
                    action_type=qp.get("action_type") or "all",
                    search=qp.get("search") or "",
                    date_from=qp.get("date_from") or "",
                    date_to=qp.get("date_to") or "",
                    limit=int(qp.get("limit") or 250),
                )
            )

        if clean_path == "/api/edit-history" and method == "GET":
            etype = str(qp.get("entity_type") or "").strip()
            eid = int(qp.get("entity_id") or 0)
            if not etype or not eid:
                return json_resp({"error": "نوع و شناسه سند الزامی است."}, 400)
            return json_resp({"items": ArchiveRepository.list_edit_history(etype, eid, user=current_user)})

        if clean_path == "/api/personal-events/export" and method == "GET":
            pid = int(qp["personnel_id"]) if qp.get("personnel_id") and str(qp["personnel_id"]).isdigit() else None
            jy = int(qp["year"]) if qp.get("year") and str(qp["year"]).isdigit() else None
            jm = int(qp["month"]) if qp.get("month") and str(qp["month"]).isdigit() else None
            exp = OvertimeRepository.export_monthly_report(
                fmt=str(qp.get("format") or "xlsx"),
                personnel_id=pid,
                jalali_year=jy,
                jalali_month=jm,
                actor_user=current_user,
            )
            return (
                200,
                {
                    "Content-Type": exp["mime_type"],
                    "Content-Disposition": f'attachment; filename="{exp["filename"]}"',
                },
                exp["content_bytes"],
            )

        # Granular Per-User / Per-Session Permission Overrides
        if clean_path == "/api/permissions/overrides" and method == "GET":
            pid = int(qp.get("personnel_id") or 0)
            if not pid:
                return json_resp({"error": "شناسه پرسنل الزامی است."}, 400)
            return json_resp({
                "items": PersonnelRepository.list_permission_overrides(pid),
                "active_sessions": PersonnelRepository.list_active_sessions_for_person(pid),
            })

        if clean_path == "/api/permissions/overrides" and method == "POST":
            pid = int(payload.get("personnel_id") or 0)
            if not pid:
                return json_resp({"error": "شناسه پرسنل الزامی است."}, 400)
            items = PersonnelRepository.save_permission_overrides(
                pid,
                payload.get("overrides") or [],
                session_token_hash=str(payload.get("session_token_hash") or ""),
                actor_user=current_user,
            )
            return json_resp({"items": items})

        # Permission Groups (گروه‌های دسترسی)
        if clean_path == "/api/permission-groups" and method == "GET":
            return json_resp({"items": PersonnelRepository.list_permission_groups(actor_user=current_user)})

        if clean_path == "/api/permission-groups" and method == "POST":
            saved = PersonnelRepository.save_permission_group(payload, actor_user=current_user)
            return json_resp({"item": saved}, 201)

        if clean_path.startswith("/api/permission-groups/") and clean_path.endswith("/apply") and method == "POST":
            gid = int(clean_path.split("/")[3])
            res = PersonnelRepository.apply_permission_group(gid, payload, actor_user=current_user)
            return json_resp(res)

        if clean_path.startswith("/api/permission-groups/") and method == "DELETE":
            gid = int(clean_path.rsplit("/", 1)[1])
            return json_resp({"deleted": PersonnelRepository.delete_permission_group(gid)})

        # Administrative & HR Affairs (امور اداری)
        if clean_path == "/api/admin-affairs/dossiers" and method == "GET":
            return json_resp({"items": AdminAffairsRepository.list_dossiers(actor_user=current_user)})

        if clean_path == "/api/admin-affairs/dossiers" and method == "POST":
            saved = AdminAffairsRepository.save_dossier(payload, actor_user=current_user)
            return json_resp({"item": saved}, 201)

        if clean_path == "/api/admin-affairs/settings" and method == "GET":
            return json_resp({"settings": AdminAffairsRepository.get_settings()})

        if clean_path == "/api/admin-affairs/settings" and method in ("POST", "PUT"):
            return json_resp({"settings": AdminAffairsRepository.save_settings(payload, user=current_user)})

        # Personnel (Strictly Stealth Developer Excluded + Subordinate Scoped)
        if clean_path == "/api/personnel" and method == "GET":
            return json_resp({"items": PersonnelRepository.list_personnel(include_developer=False, actor_user=current_user)})

        if clean_path == "/api/personnel" and method == "POST":
            _ensure_no_privilege_escalation(current_user, payload)
            saved = PersonnelRepository.save_person(payload, actor_user=current_user)
            return json_resp({"item": saved}, 201)

        if clean_path.startswith("/api/personnel/") and method == "DELETE":
            person_id = int(clean_path.rsplit("/", 1)[1])
            return json_resp({"deleted": PersonnelRepository.delete_person(person_id, actor_user=current_user)})

        if clean_path == "/api/responsibilities" and method == "GET":
            asset_id_param = qp.get("asset_node_id")
            aid = int(asset_id_param) if asset_id_param else None
            inc_inherited = qp.get("include_inherited", "true").lower() != "false"
            return json_resp({
                "items": PersonnelRepository.list_asset_responsibilities(aid, include_inherited=inc_inherited, actor_user=current_user),
                "roles": ASSET_RESPONSIBILITY_ROLES,
            })

        if clean_path == "/api/responsibilities" and method == "POST":
            saved = PersonnelRepository.add_asset_responsibility(payload, actor_user=current_user)
            return json_resp({"item": saved}, 201)

        if clean_path == "/api/responsibilities/batch" and method == "POST":
            res = PersonnelRepository.batch_assign_asset_responsibilities(payload, actor_user=current_user)
            return json_resp(res, 201)

        if clean_path.startswith("/api/responsibilities/") and method == "DELETE":
            rid = int(clean_path.rsplit("/", 1)[1])
            return json_resp({"deleted": PersonnelRepository.delete_asset_responsibility(rid, actor_user=current_user)})

        # Integrations UI Endpoints (Custom Fields, Webhooks, API Keys)
        if clean_path == "/api/integrations/custom-fields" and method == "GET":
            return json_resp({"items": IntegrationsRepository.list_custom_fields(qp.get("entity_type"))})

        if clean_path == "/api/integrations/custom-fields" and method == "POST":
            saved = IntegrationsRepository.save_custom_field(payload)
            return json_resp({"item": saved}, 201)

        if clean_path.startswith("/api/integrations/custom-fields/") and method == "DELETE":
            fid = int(clean_path.rsplit("/", 1)[1])
            return json_resp({"deleted": IntegrationsRepository.delete_custom_field(fid)})

        if clean_path == "/api/integrations/webhooks" and method == "GET":
            return json_resp({"items": IntegrationsRepository.list_webhooks()})

        if clean_path == "/api/integrations/webhooks" and method == "POST":
            saved = IntegrationsRepository.save_webhook(payload)
            return json_resp({"item": saved}, 201)

        if clean_path.startswith("/api/integrations/webhooks/") and clean_path.endswith("/test") and method == "POST":
            wid = int(clean_path.split("/")[4])
            return json_resp({"delivery": IntegrationsRepository.test_webhook(wid)})

        if clean_path.startswith("/api/integrations/webhooks/") and method == "DELETE":
            wid = int(clean_path.rsplit("/", 1)[1])
            return json_resp({"deleted": IntegrationsRepository.delete_webhook(wid)})

        if clean_path == "/api/integrations/deliveries" and method == "GET":
            wid = int(qp["webhook_id"]) if qp.get("webhook_id") and str(qp["webhook_id"]).isdigit() else None
            return json_resp({"items": IntegrationsRepository.list_webhook_deliveries(wid)})

        if clean_path == "/api/integrations/api-keys" and method == "GET":
            return json_resp({"items": IntegrationsRepository.list_api_keys()})

        if clean_path == "/api/integrations/api-keys" and method == "POST":
            created = IntegrationsRepository.create_api_key(
                str(payload.get("name") or ""),
                payload.get("scopes") if isinstance(payload.get("scopes"), list) else None,
                created_by=int(current_user["id"]),
            )
            return json_resp({"item": created}, 201)

        if clean_path.startswith("/api/integrations/api-keys/") and method == "PATCH":
            kid = int(clean_path.rsplit("/", 1)[1])
            ok = IntegrationsRepository.toggle_api_key(kid, bool(payload.get("is_active", True)))
            return json_resp({"updated": ok})

        if clean_path.startswith("/api/integrations/api-keys/") and method == "DELETE":
            kid = int(clean_path.rsplit("/", 1)[1])
            return json_resp({"deleted": IntegrationsRepository.delete_api_key(kid)})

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
        tok = extract_session_token(req_headers)
        log_event(
            "ERROR",
            "api",
            f"Unhandled error in {method} {clean_path}: {exc}",
            exc=exc,
            user_id=int(current_user["id"]) if current_user else None,
            username=str(current_user.get("username") or current_user.get("personnel_code") or "") if current_user else "",
            session_prefix=(tok or "")[:12],
            request_method=method,
            request_path=clean_path,
            action_name=f"{method} {clean_path}",
            client_context=str(req_headers.get("user-agent") or "")[:240],
            params=payload or qp,
        )
        return json_resp({"error": f"خطای داخلی سرور: {exc}"}, 500)
