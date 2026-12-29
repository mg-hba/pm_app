"""Form 8: Changelog, Versions & Documentation Reader (Zero code downloads inside app)."""

from __future__ import annotations

import json
from typing import Any

from config import APP_VERSION, DOCS_DIR
from db_manager import get_connection
from db_manager.jalali_util import iso_to_jalali_str
from form_builder import FormBuilder


def build_versions_body(params: dict[str, Any]) -> dict[str, Any]:
    with get_connection() as conn:
        rows = conn.execute("SELECT * FROM system_versions ORDER BY id DESC").fetchall()

    versions: list[dict[str, Any]] = []
    for r in rows:
        item = dict(r)
        item["release_date_jalali"] = iso_to_jalali_str(item.get("release_date"))
        try:
            item["changes"] = json.loads(item.get("changes_json") or "[]")
        except (ValueError, TypeError):
            item["changes"] = []
        versions.append(item)

    docs_files: list[dict[str, Any]] = []
    if DOCS_DIR.exists():
        def _doc_sort_key(p: Any) -> tuple[tuple[int, ...], int, str]:
            stem = p.stem
            is_en = 1 if stem.endswith(".en") else 0
            base = stem[:-3] if is_en else stem
            parts = tuple(int(x) if x.isdigit() else 0 for x in base.split("."))
            return (parts, -is_en, p.name)

        for path in sorted(DOCS_DIR.glob("[0-9]*.md"), key=_doc_sort_key, reverse=True):
            docs_files.append({
                "filename": path.name,
                "version": path.stem,
                "size_bytes": path.stat().st_size,
                "content": path.read_text(encoding="utf-8"),
            })

    return {
        "renderer": "versions_changelog",
        "current_version": APP_VERSION,
        "versions": versions,
        "docs_files": docs_files,
    }


def register_versions_form() -> None:
    FormBuilder.register(
        form_id="versions_changelog",
        title="تغییرات و نسخه‌ها",
        subtitle=f"فهرست تغییرات و مستندات داخلی نسخه‌های سامانه (نسخه {APP_VERSION})",
        provider=build_versions_body,
        save_label="تایید و بستن (Save)",
        cancel_label="بستن (Cancel)",
        supports_save=False,
        default_size="wide",
    )
