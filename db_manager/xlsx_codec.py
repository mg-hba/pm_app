"""
Pure-Python standard-library XLSX (OOXML) multi-sheet encoder and decoder.
Zero third-party dependencies — works identically on Pydroid3, PythonAnywhere, and Linux servers.
"""

from __future__ import annotations

import io
import re
import zipfile
from typing import Any
from xml.etree import ElementTree as ET
from xml.sax.saxutils import escape


_NS_MAIN = "http://schemas.openxmlformats.org/spreadsheetml/2006/main"
_NS_REL = "http://schemas.openxmlformats.org/officeDocument/2006/relationships"

_INVALID_XML_RE = re.compile(r"[\x00-\x08\x0b\x0c\x0e-\x1f]")


def _clean_xml_text(val: Any) -> str:
    if val is None:
        return ""
    return _INVALID_XML_RE.sub("", str(val))


def _col_letter(col_idx_1based: int) -> str:
    res = ""
    n = col_idx_1based
    while n > 0:
        n, rem = divmod(n - 1, 26)
        res = chr(65 + rem) + res
    return res


def _col_index(cell_ref: str) -> int:
    letters = "".join(ch for ch in cell_ref if ch.isalpha()).upper()
    idx = 0
    for ch in letters:
        idx = idx * 26 + (ord(ch) - 64)
    return max(0, idx - 1)


def _sanitize_sheet_name(name: str, existing: set[str]) -> str:
    cleaned = re.sub(r"[\\/*?:\[\]]", "_", str(name or "Sheet")).strip() or "Sheet"
    candidate = cleaned[:31]
    counter = 1
    while candidate in existing:
        suffix = f"_{counter}"
        candidate = cleaned[: max(1, 31 - len(suffix))] + suffix
        counter += 1
    existing.add(candidate)
    return candidate


def _build_worksheet_xml(columns: list[str], rows: list[dict[str, Any]]) -> bytes:
    lines = [
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
        '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">',
        "<sheetViews><sheetView workbookViewId=\"0\" rightToLeft=\"1\"/></sheetViews>",
        "<sheetData>",
    ]

    # Header row (Row 1)
    lines.append('<row r="1">')
    for c_idx, col_name in enumerate(columns, start=1):
        ref = f"{_col_letter(c_idx)}1"
        txt = escape(_clean_xml_text(col_name))
        lines.append(f'<c r="{ref}" t="inlineStr" s="1"><is><t xml:space="preserve">{txt}</t></is></c>')
    lines.append("</row>")

    # Data rows
    for r_idx, row in enumerate(rows, start=2):
        lines.append(f'<row r="{r_idx}">')
        for c_idx, col_name in enumerate(columns, start=1):
            ref = f"{_col_letter(c_idx)}{r_idx}"
            val = row.get(col_name)
            if val is None:
                continue
            if isinstance(val, bool):
                lines.append(f'<c r="{ref}" t="n"><v>{1 if val else 0}</v></c>')
            elif isinstance(val, (int, float)) and not isinstance(val, bool):
                lines.append(f'<c r="{ref}" t="n"><v>{val}</v></c>')
            else:
                txt = escape(_clean_xml_text(val))
                lines.append(f'<c r="{ref}" t="inlineStr"><is><t xml:space="preserve">{txt}</t></is></c>')
        lines.append("</row>")

    lines.append("</sheetData></worksheet>")
    return "\n".join(lines).encode("utf-8")


def export_xlsx_bytes(sheets: dict[str, list[dict[str, Any]]], sheet_columns: dict[str, list[str]] | None = None) -> bytes:
    """
    Build a multi-sheet .xlsx workbook in memory.
    `sheets`: ordered mapping of {sheet_or_table_name: [row_dicts...]}.
    """
    if not sheets:
        sheets = {"empty": []}

    used_names: set[str] = set()
    sheet_entries: list[tuple[int, str, list[str], list[dict[str, Any]]]] = []
    for idx, (raw_name, rows) in enumerate(sheets.items(), start=1):
        sname = _sanitize_sheet_name(raw_name, used_names)
        cols = list((sheet_columns or {}).get(raw_name) or [])
        if not cols and rows:
            seen_cols: list[str] = []
            for r in rows:
                for k in r.keys():
                    if k not in seen_cols:
                        seen_cols.append(k)
            cols = seen_cols
        if not cols:
            cols = ["info"]
        sheet_entries.append((idx, sname, cols, rows))

    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", compression=zipfile.ZIP_DEFLATED) as zf:
        ct_overrides = [
            '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>',
            '<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>',
        ]
        for idx, _, _, _ in sheet_entries:
            ct_overrides.append(
                f'<Override PartName="/xl/worksheets/sheet{idx}.xml" '
                'ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>'
            )

        content_types = (
            '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
            '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">'
            '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'
            '<Default Extension="xml" ContentType="application/xml"/>'
            + "".join(ct_overrides)
            + "</Types>"
        )
        zf.writestr("[Content_Types].xml", content_types.encode("utf-8"))

        root_rels = (
            '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
            '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
            '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>'
            "</Relationships>"
        )
        zf.writestr("_rels/.rels", root_rels.encode("utf-8"))

        styles_xml = (
            '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
            '<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">'
            '<fonts count="2">'
            '<font><sz val="11"/><name val="Calibri"/></font>'
            '<font><b/><sz val="11"/><name val="Calibri"/></font>'
            '</fonts>'
            '<fills count="2">'
            '<fill><patternFill patternType="none"/></fill>'
            '<fill><patternFill patternType="gray125"/></fill>'
            '</fills>'
            '<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>'
            '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>'
            '<cellXfs count="2">'
            '<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>'
            '<xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1"/>'
            '</cellXfs>'
            '</styleSheet>'
        )
        zf.writestr("xl/styles.xml", styles_xml.encode("utf-8"))

        wb_sheets = []
        wb_rels = [
            f'<Relationship Id="rIdStyles" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>'
        ]
        for idx, sname, cols, rows in sheet_entries:
            wb_sheets.append(f'<sheet name="{escape(sname)}" sheetId="{idx}" r:id="rId{idx}"/>')
            wb_rels.append(
                f'<Relationship Id="rId{idx}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet{idx}.xml"/>'
            )
            zf.writestr(f"xl/worksheets/sheet{idx}.xml", _build_worksheet_xml(cols, rows))

        workbook_xml = (
            '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
            '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" '
            'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">'
            f"<sheets>{''.join(wb_sheets)}</sheets>"
            "</workbook>"
        )
        zf.writestr("xl/workbook.xml", workbook_xml.encode("utf-8"))

        wb_rels_xml = (
            '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
            '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
            + "".join(wb_rels)
            + "</Relationships>"
        )
        zf.writestr("xl/_rels/workbook.xml.rels", wb_rels_xml.encode("utf-8"))

    return buf.getvalue()


def _parse_cell_value(cell_el: ET.Element, shared_strings: list[str]) -> Any:
    ctype = cell_el.attrib.get("t", "")
    if ctype == "inlineStr":
        texts = [t.text or "" for t in cell_el.findall(f".//{{{_NS_MAIN}}}t")]
        return "".join(texts)

    v_el = cell_el.find(f"{{{_NS_MAIN}}}v")
    if v_el is None or v_el.text is None:
        return ""
    raw = v_el.text
    if ctype == "s":
        try:
            idx = int(raw)
            return shared_strings[idx] if 0 <= idx < len(shared_strings) else raw
        except ValueError:
            return raw
    if ctype == "b":
        return 1 if raw in ("1", "true", "TRUE") else 0
    if ctype == "str":
        return raw
    # Numeric or default
    try:
        if "." in raw or "e" in raw.lower():
            return float(raw)
        return int(raw)
    except ValueError:
        return raw


def import_xlsx_bytes(raw_bytes: bytes) -> dict[str, list[dict[str, Any]]]:
    """
    Parse an .xlsx workbook into {sheet_name: [row_dicts...]}.
    Row 1 of each sheet is treated as column headers.
    """
    try:
        zf = zipfile.ZipFile(io.BytesIO(raw_bytes), "r")
    except zipfile.BadZipFile as exc:
        raise ValueError("فایل انتخاب‌شده یک فایل Excel (.xlsx) معتبر نیست.") from exc

    with zf:
        names = set(zf.namelist())
        if "xl/workbook.xml" not in names:
            raise ValueError("ساختار فایل Excel (.xlsx) معتبر نیست.")

        shared_strings: list[str] = []
        if "xl/sharedStrings.xml" in names:
            ss_root = ET.fromstring(zf.read("xl/sharedStrings.xml"))
            for si in ss_root.findall(f"{{{_NS_MAIN}}}si"):
                parts = [t.text or "" for t in si.findall(f".//{{{_NS_MAIN}}}t")]
                shared_strings.append("".join(parts))

        rel_map: dict[str, str] = {}
        if "xl/_rels/workbook.xml.rels" in names:
            rel_root = ET.fromstring(zf.read("xl/_rels/workbook.xml.rels"))
            for rel in rel_root:
                rid = rel.attrib.get("Id", "")
                target = rel.attrib.get("Target", "").lstrip("/")
                if target and not target.startswith("xl/"):
                    target = f"xl/{target}"
                if rid and target:
                    rel_map[rid] = target

        wb_root = ET.fromstring(zf.read("xl/workbook.xml"))
        out: dict[str, list[dict[str, Any]]] = {}

        for sheet_el in wb_root.findall(f".//{{{_NS_MAIN}}}sheet"):
            sname = sheet_el.attrib.get("name", "Sheet")
            rid = sheet_el.attrib.get(f"{{{_NS_REL}}}id", "")
            sheet_path = rel_map.get(rid)
            if not sheet_path or sheet_path not in names:
                continue

            ws_root = ET.fromstring(zf.read(sheet_path))
            matrix: list[list[Any]] = []
            for row_el in ws_root.findall(f".//{{{_NS_MAIN}}}row"):
                row_cells: dict[int, Any] = {}
                max_c = -1
                for idx_c, cell_el in enumerate(row_el.findall(f"{{{_NS_MAIN}}}c")):
                    ref = cell_el.attrib.get("r")
                    c_idx = _col_index(ref) if ref else idx_c
                    row_cells[c_idx] = _parse_cell_value(cell_el, shared_strings)
                    if c_idx > max_c:
                        max_c = c_idx
                if max_c >= 0:
                    matrix.append([row_cells.get(i, "") for i in range(max_c + 1)])

            if not matrix:
                out[sname] = []
                continue

            headers = [str(h or "").strip() for h in matrix[0]]
            records: list[dict[str, Any]] = []
            for r in matrix[1:]:
                if all(v in ("", None) for v in r):
                    continue
                rec: dict[str, Any] = {}
                for idx_h, hname in enumerate(headers):
                    if not hname:
                        continue
                    rec[hname] = r[idx_h] if idx_h < len(r) else ""
                if rec:
                    records.append(rec)
            out[sname] = records

        return out
