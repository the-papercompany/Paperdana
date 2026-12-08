import logging
"""
Bidirectional SQLite (.db) <-> Excel (.xlsx) synchronization module for Paperdana.
Generates and parses genuine multi-sheet OpenXML (.xlsx) files using Python's standard library
(zipfile, xml.etree.ElementTree, io, sqlite3) with zero external dependencies.
"""

import io
import re
import sqlite3
import uuid
import zipfile
from contextlib import closing
from datetime import datetime
from pathlib import Path
from typing import List, Dict, Any, Optional, Tuple, Union
from xml.sax.saxutils import escape

from backend.config import utc_db_timestamp
import xml.etree.ElementTree as ET

from backend.db.schema import _create_full_schema, _setup_fts, CURRENT_SCHEMA_VERSION
from backend.utils.xml_safe import safe_parse_xml_bytes

logger = logging.getLogger("paperdana.excel_sync")


TABLE_EXPORT_ORDER = [
    "papers",
    "collections",
    "paper_collections",
    "collection_attachments",
    "paper_attachments",
    "settings"
]

ALLOWED_SYNC_TABLES = set(TABLE_EXPORT_ORDER)

RESTORABLE_SETTING_KEYS = {
    "library_name",
    "theme",
    "theme_style",
    "background_texture",
    "hidden_papers_mode",
    "show_hidden_papers",
    "highlight_recent_papers",
    "recent_papers_threshold",
    "marker_labels",
    "card_display",
    "card_size",
    "thumbnail_height",
    "view_layout",
    "default_sort",
    "include_subcollections",
    "active_citation_format",
    "custom_citation_formats",
    "active_filename_format",
    "custom_filename_formats",
    "attachment_limit_warning_mb",
    "attachment_limit_block_mb",
    "invert_dark_thumbnails",
}

INTEGER_COLUMNS = {
    "id", "file_size", "file_mtime_ns", "page_count", "is_missing", "is_deleted",
    "is_starred", "is_favorite", "is_checked", "is_circle", "is_cross", "is_hidden",
    "last_read_page", "has_pdf_annotations", "rev", "page_offset",
    "parent_id", "sort_order", "paper_id", "collection_id"
}

# id/parent_id/page_offset: 빈 셀 → NULL 유지 (page_offset NULL은 'pages 첫 숫자 기준 추론'을 의미)
NULLABLE_INTEGER_COLUMNS = {"id", "parent_id", "page_offset"}
INTEGER_COLUMN_DEFAULTS = {"page_count": 1, "rev": 1}

# Security limits against Zip Bomb / XML Entity expansion attacks
MAX_XLSX_UNCOMPRESSED_BYTES = 150 * 1024 * 1024  # 150 MB total uncompressed XML cap
MAX_SINGLE_XML_BYTES = 50 * 1024 * 1024         # 50 MB per XML entry cap


def _col_letter(col_idx: int) -> str:
    """Converts 0-based column index to Excel column letter (0 -> 'A', 25 -> 'Z', 26 -> 'AA')."""
    result = ""
    col_idx += 1
    while col_idx > 0:
        col_idx, rem = divmod(col_idx - 1, 26)
        result = chr(65 + rem) + result
    return result


def _col_letter_to_index(col_letter: str) -> int:
    """Converts Excel column letter to 0-based index ('A' -> 0, 'Z' -> 25, 'AA' -> 26)."""
    result = 0
    for char in col_letter.upper():
        if 'A' <= char <= 'Z':
            result = result * 26 + (ord(char) - ord('A') + 1)
    return max(0, result - 1)


def _split_cell_ref(cell_ref: str) -> Tuple[int, int]:
    """Splits 'C4' into (col_idx=2, row_idx=4)."""
    match = re.match(r"^([A-Za-z]+)(\d+)$", cell_ref)
    if not match:
        return (0, 1)
    col_str, row_str = match.groups()
    return (_col_letter_to_index(col_str), int(row_str))


def clean_xml_string(val: Any) -> str:
    """XML 1.0 호환성 제어 문자 필터링 및 safe XML escape (속성 따옴표 포함)."""
    if val is None:
        return ""
    s = str(val)
    cleaned = re.sub(r'[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]', '', s)
    return escape(cleaned, {'"': "&quot;", "'": "&apos;"})


def _sanitize_sheet_name(sheet_name: str) -> str:
    """Excel sheet name constraints: max 31 chars, no \\ / ? * [ ] : characters."""
    safe = re.sub(r'[\\/*?\[\]:]', '_', str(sheet_name))[:31].strip(" '")
    return safe or "Sheet"


def _strip_ns(tag: str) -> str:
    """Removes XML namespace prefix like '{http://...}sheet' -> 'sheet'."""
    if '}' in tag:
        return tag.split('}', 1)[1]
    return tag


def _safe_parse_xml_bytes(raw_bytes: bytes, entry_name: str = "") -> ET.Element:
    """
    Safely parses XML bytes while blocking DTD / ENTITY declarations (Billion Laughs / XXE)
    at the Expat parser level regardless of encoding (UTF-8/UTF-16) or leading whitespace padding.
    """
    try:
        return safe_parse_xml_bytes(raw_bytes, entry_name=entry_name, max_bytes=MAX_SINGLE_XML_BYTES)
    except ValueError as e:
        msg = str(e)
        if "허용 한도를 초과했습니다" in msg:
            raise ValueError(f"엑셀 내부 XML 파일 크기가 허용 한도를 초과했습니다: {entry_name}") from e
        if "DTD/ENTITY" in msg or "DOCTYPE" in msg or "ENTITY" in msg:
            raise ValueError(
                f"보안 정책 위반: 엑셀 XML 내부에 허용되지 않는 DTD/ENTITY 선언이 포함되어 있습니다 ({entry_name})."
            ) from e
        raise


def _extract_si_or_is_text(container_elem: ET.Element) -> str:
    """
    Extracts text from <si> (SharedString) or <is> (InlineStr) while ignoring
    <rPh> (phonetic guide / furigana) and <phoneticPr> subtrees added by MS Excel.
    """
    texts: List[str] = []
    for child in container_elem:
        ctag = _strip_ns(child.tag)
        if ctag == "t":
            if child.text:
                texts.append(child.text)
        elif ctag == "r":
            for sub in child:
                if _strip_ns(sub.tag) == "t" and sub.text:
                    texts.append(sub.text)
    return "".join(texts)


# ==============================================================================
# 1. EXPORT: SQLite DB -> Multi-Sheet Excel (.xlsx)
# ==============================================================================

def export_database_to_excel(db_path: Path) -> bytes:
    """
    Exports all key Paperdana tables from the given SQLite database into a
    multi-sheet .xlsx workbook (papers, collections, paper_collections, etc.).
    """
    if not db_path.exists():
        raise FileNotFoundError(f"데이터베이스 파일을 찾을 수 없습니다: {db_path}")

    from backend.db.connection import to_sqlite_uri
    ro_uri = to_sqlite_uri(db_path, mode="ro")
    try:
        conn_obj = sqlite3.connect(ro_uri, uri=True)
    except sqlite3.OperationalError:
        conn_obj = sqlite3.connect(str(db_path))
        conn_obj.execute("PRAGMA query_only = ON;")
    with closing(conn_obj) as conn:
        conn.row_factory = sqlite3.Row
        cursor = conn.cursor()

        cursor.execute("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'")
        existing_tables = {row[0] for row in cursor.fetchall()}

        target_tables: List[str] = []
        for t in TABLE_EXPORT_ORDER:
            if t in existing_tables:
                target_tables.append(t)
        for t in sorted(existing_tables):
            if t not in target_tables:
                target_tables.append(t)

        sheets_data: List[Tuple[str, List[str], List[List[Any]]]] = []
        for table_name in target_tables:
            if table_name not in ALLOWED_SYNC_TABLES:
                continue
            safe_tbl = table_name.replace('"', '""')
            cursor.execute(f'PRAGMA table_info("{safe_tbl}")')
            cols = [col_info[1] for col_info in cursor.fetchall()]

            if table_name == "settings":
                cursor.execute(f'SELECT * FROM "{safe_tbl}" WHERE key NOT IN (?, ?, ?)', ("github_token", "access_token", "nl_api_key"))
            else:
                cursor.execute(f'SELECT * FROM "{safe_tbl}"')
            rows = []
            for r in cursor.fetchall():
                row_vals = [r[c] for c in cols]
                rows.append(row_vals)
            sheets_data.append((table_name, cols, rows))

    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as zf:
        num_sheets = len(sheets_data)

        # 1. [Content_Types].xml
        sheet_overrides = "\n".join(
            f'  <Override PartName="/xl/worksheets/sheet{i+1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>'
            for i in range(num_sheets)
        )
        content_types = (
            '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n'
            '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">\n'
            '  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>\n'
            '  <Default Extension="xml" ContentType="application/xml"/>\n'
            '  <Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>\n'
            f'{sheet_overrides}\n'
            '  <Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>\n'
            '</Types>'
        )
        zf.writestr("[Content_Types].xml", content_types)

        # 2. _rels/.rels
        rels = (
            '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n'
            '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">\n'
            '  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>\n'
            '</Relationships>'
        )
        zf.writestr("_rels/.rels", rels)

        # 3. xl/_rels/workbook.xml.rels
        sheet_rels = "\n".join(
            f'  <Relationship Id="rId{i+1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet{i+1}.xml"/>'
            for i in range(num_sheets)
        )
        styles_rid = f"rId{num_sheets + 1}"
        wb_rels = (
            '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n'
            '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">\n'
            f'{sheet_rels}\n'
            f'  <Relationship Id="{styles_rid}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>\n'
            '</Relationships>'
        )
        zf.writestr("xl/_rels/workbook.xml.rels", wb_rels)

        # 4. xl/workbook.xml
        sheet_nodes = "\n".join(
            f'    <sheet name="{clean_xml_string(_sanitize_sheet_name(name))}" sheetId="{i+1}" r:id="rId{i+1}"/>'
            for i, (name, _, _) in enumerate(sheets_data)
        )
        wb_xml = (
            '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n'
            '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">\n'
            '  <sheets>\n'
            f'{sheet_nodes}\n'
            '  </sheets>\n'
            '</workbook>'
        )
        zf.writestr("xl/workbook.xml", wb_xml)

        # 5. xl/styles.xml
        styles_xml = (
            '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n'
            '<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">\n'
            '  <fonts count="2">\n'
            '    <font><name val="Malgun Gothic"/><sz val="10"/></font>\n'
            '    <font><b/><name val="Malgun Gothic"/><sz val="10"/></font>\n'
            '  </fonts>\n'
            '  <fills count="3">\n'
            '    <fill><patternFill patternType="none"/></fill>\n'
            '    <fill><patternFill patternType="gray125"/></fill>\n'
            '    <fill><patternFill patternType="solid"><fgColor rgb="FFF0F4F8"/></patternFill></fill>\n'
            '  </fills>\n'
            '  <borders count="1">\n'
            '    <border><left/><right/><top/><bottom/><diagonal/></border>\n'
            '  </borders>\n'
            '  <cellStyleXfs count="1">\n'
            '    <xf numFmtId="0" fontId="0" fillId="0" borderId="0"/>\n'
            '  </cellStyleXfs>\n'
            '  <cellXfs count="2">\n'
            '    <xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>\n'
            '    <xf numFmtId="0" fontId="1" fillId="2" borderId="0" xfId="0" applyFont="1" applyFill="1"/>\n'
            '  </cellXfs>\n'
            '</styleSheet>'
        )
        zf.writestr("xl/styles.xml", styles_xml)

        # 6. xl/worksheets/sheet{i+1}.xml
        for sheet_idx, (tbl_name, headers, rows) in enumerate(sheets_data):
            rows_xml_list = []

            # Header Row (Row 1)
            r1_cells = []
            for col_idx, h in enumerate(headers):
                cell_ref = f"{_col_letter(col_idx)}1"
                escaped_h = clean_xml_string(h)
                r1_cells.append(f'<c r="{cell_ref}" s="1" t="inlineStr"><is><t xml:space="preserve">{escaped_h}</t></is></c>')
            rows_xml_list.append(f'<row r="1">{"".join(r1_cells)}</row>')

            # Data Rows (Row 2+)
            for row_num, row_vals in enumerate(rows, start=2):
                r_cells = []
                for col_idx, val in enumerate(row_vals):
                    if val is None or val == "":
                        continue
                    cell_ref = f"{_col_letter(col_idx)}{row_num}"
                    col_header = headers[col_idx] if col_idx < len(headers) else ""
                    if isinstance(val, int) and not isinstance(val, bool):
                        # 53-bit float 정밀도 손실(>2^53, file_mtime_ns 등) 방지를 위해 큰 정수는 문자열 셀로 직렬화
                        if abs(val) > 9007199254740991 or col_header == "file_mtime_ns":
                            escaped_v = clean_xml_string(str(val))
                            r_cells.append(f'<c r="{cell_ref}" s="0" t="inlineStr"><is><t xml:space="preserve">{escaped_v}</t></is></c>')
                        else:
                            r_cells.append(f'<c r="{cell_ref}" s="0"><v>{val}</v></c>')
                    elif col_header in INTEGER_COLUMNS and str(val).lstrip("-").isdigit():
                        int_v = int(val)
                        if abs(int_v) > 9007199254740991 or col_header == "file_mtime_ns":
                            escaped_v = clean_xml_string(str(int_v))
                            r_cells.append(f'<c r="{cell_ref}" s="0" t="inlineStr"><is><t xml:space="preserve">{escaped_v}</t></is></c>')
                        else:
                            r_cells.append(f'<c r="{cell_ref}" s="0"><v>{int_v}</v></c>')
                    elif isinstance(val, float):
                        r_cells.append(f'<c r="{cell_ref}" s="0"><v>{val}</v></c>')
                    else:
                        escaped_v = clean_xml_string(val)
                        r_cells.append(f'<c r="{cell_ref}" s="0" t="inlineStr"><is><t xml:space="preserve">{escaped_v}</t></is></c>')
                if r_cells:
                    rows_xml_list.append(f'<row r="{row_num}">{"".join(r_cells)}</row>')

            sheet_xml = (
                '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n'
                '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">\n'
                '  <sheetData>\n'
                f'    {"".join(rows_xml_list)}\n'
                '  </sheetData>\n'
                '</worksheet>'
            )
            zf.writestr(f"xl/worksheets/sheet{sheet_idx+1}.xml", sheet_xml)

    return buf.getvalue()


# ==============================================================================
# 2. IMPORT / PARSE: Multi-Sheet Excel (.xlsx) -> Tables Dict
# ==============================================================================

def parse_excel_to_tables(xlsx_source: Union[bytes, Path, str]) -> Dict[str, List[Dict[str, Any]]]:
    """
    Parses an uploaded .xlsx file into a dictionary of { sheet_name: [ {col: val}, ... ] }.
    Handles standard OpenXML features: shared strings, inline strings, numeric values, booleans.
    Includes Zip Bomb and XML Entity expansion guards.
    """
    if hasattr(xlsx_source, "__fspath__") or isinstance(xlsx_source, (str, Path)):
        zf = zipfile.ZipFile(str(xlsx_source), "r")
    elif isinstance(xlsx_source, (bytes, bytearray)):
        zf = zipfile.ZipFile(io.BytesIO(xlsx_source), "r")
    else:
        try:
            zf = zipfile.ZipFile(str(xlsx_source), "r")
        except Exception:
            zf = zipfile.ZipFile(io.BytesIO(xlsx_source), "r")

    with zf:
        from backend.services.package_manifest import read_zip_entry_bounded

        total_uncompressed = sum(info.file_size for info in zf.infolist())
        if total_uncompressed > MAX_XLSX_UNCOMPRESSED_BYTES:
            raise ValueError(f"엑셀 압축 해제 용량({total_uncompressed // (1024*1024)}MB)이 허용 한도(150MB)를 초과했습니다.")

        xlsx_budget = [MAX_XLSX_UNCOMPRESSED_BYTES]
        namelist = set(zf.namelist())

        # 1. Parse sharedStrings.xml if present (excluding <rPh> phonetic runs)
        shared_strings: List[str] = []
        if "xl/sharedStrings.xml" in namelist:
            try:
                ss_bytes = read_zip_entry_bounded(zf, "xl/sharedStrings.xml", MAX_XLSX_UNCOMPRESSED_BYTES, total_budget=xlsx_budget)
                ss_root = _safe_parse_xml_bytes(ss_bytes, "xl/sharedStrings.xml")
                for si in ss_root:
                    if _strip_ns(si.tag) == "si":
                        shared_strings.append(_extract_si_or_is_text(si))
            except ValueError:
                raise
            except Exception as e:
                raise ValueError(f"손상된 엑셀 백업 XML(xl/sharedStrings.xml): {e}")

        # 2. Parse workbook relationships (rId -> target file)
        rels_map: Dict[str, str] = {}
        if "xl/_rels/workbook.xml.rels" in namelist:
            try:
                rels_bytes = read_zip_entry_bounded(zf, "xl/_rels/workbook.xml.rels", MAX_XLSX_UNCOMPRESSED_BYTES, total_budget=xlsx_budget)
                wb_rels_root = _safe_parse_xml_bytes(rels_bytes, "xl/_rels/workbook.xml.rels")
                for rel in wb_rels_root:
                    rid = rel.attrib.get("Id")
                    target = rel.attrib.get("Target", "").replace("\\", "/")
                    if target.startswith("/"):
                        target = target.lstrip("/")
                    elif not target.startswith("xl/"):
                        target = f"xl/{target}"
                    norm_parts = []
                    for part in target.split("/"):
                        if part in ("", "."):
                            continue
                        elif part == "..":
                            if norm_parts:
                                norm_parts.pop()
                        else:
                            norm_parts.append(part)
                    clean_target = "/".join(norm_parts)
                    if rid and clean_target:
                        rels_map[rid] = clean_target
            except ValueError:
                raise
            except Exception as e:
                raise ValueError(f"손상된 엑셀 백업 XML(xl/_rels/workbook.xml.rels): {e}")

        # 3. Parse workbook.xml to get sheet names and their corresponding rId
        sheets_info: List[Tuple[str, str]] = []
        if "xl/workbook.xml" in namelist:
            try:
                wb_bytes = read_zip_entry_bounded(zf, "xl/workbook.xml", MAX_XLSX_UNCOMPRESSED_BYTES, total_budget=xlsx_budget)
                wb_root = _safe_parse_xml_bytes(wb_bytes, "xl/workbook.xml")
                sheets_elem = None
                for elem in wb_root.iter():
                    if _strip_ns(elem.tag) == "sheets":
                        sheets_elem = elem
                        break

                if sheets_elem is not None:
                    for idx, sheet in enumerate(sheets_elem):
                        if _strip_ns(sheet.tag) == "sheet":
                            sname = sheet.attrib.get("name", f"Sheet{idx+1}").strip()
                            rid = None
                            for attr_k, attr_v in sheet.attrib.items():
                                if attr_k == "r:id" or attr_k.endswith("}id"):
                                    rid = attr_v
                                    break
                            target = rels_map.get(rid) if rid else None
                            if not target:
                                target = f"xl/worksheets/sheet{idx+1}.xml"
                            sheets_info.append((sname, target))
            except ValueError:
                raise
            except Exception as e:
                raise ValueError(f"손상된 엑셀 백업 XML(xl/workbook.xml): {e}")

        if not sheets_info:
            for name in sorted(namelist):
                if name.startswith("xl/worksheets/sheet") and name.endswith(".xml"):
                    stem = Path(name).stem
                    sheets_info.append((stem, name))

        # 4. Parse each worksheet
        result_tables: Dict[str, List[Dict[str, Any]]] = {}

        for sname, sheet_target in sheets_info:
            if sheet_target not in namelist:
                continue

            try:
                ws_bytes = read_zip_entry_bounded(zf, sheet_target, MAX_XLSX_UNCOMPRESSED_BYTES, total_budget=xlsx_budget)
                ws_root = _safe_parse_xml_bytes(ws_bytes, sheet_target)
            except ValueError:
                raise
            except Exception as e:
                raise ValueError(f"손상된 엑셀 백업 시트 XML({sheet_target}): {e}")

            sheet_data = None
            for elem in ws_root.iter():
                if _strip_ns(elem.tag) == "sheetData":
                    sheet_data = elem
                    break

            if sheet_data is None:
                result_tables[sname] = []
                continue

            parsed_rows: Dict[int, Dict[int, Any]] = {}
            next_row_num = 1

            for row_elem in sheet_data:
                if _strip_ns(row_elem.tag) != "row":
                    continue
                try:
                    row_r = int(row_elem.attrib.get("r", "0"))
                except ValueError:
                    row_r = 0

                row_cells: Dict[int, Any] = {}
                auto_col = 0
                for c_elem in row_elem:
                    if _strip_ns(c_elem.tag) != "c":
                        continue
                    cell_ref = c_elem.attrib.get("r")
                    if cell_ref:
                        col_idx, detected_row = _split_cell_ref(cell_ref)
                        if row_r == 0:
                            row_r = detected_row
                    else:
                        col_idx = auto_col
                    auto_col = col_idx + 1

                    cell_type = c_elem.attrib.get("t", "")
                    val = None

                    if cell_type == "s":
                        v_node = None
                        for child in c_elem:
                            if _strip_ns(child.tag) == "v":
                                v_node = child
                                break
                        if v_node is not None and v_node.text is not None:
                            try:
                                s_idx = int(v_node.text.strip())
                                if 0 <= s_idx < len(shared_strings):
                                    val = shared_strings[s_idx]
                            except ValueError:
                                pass
                    elif cell_type == "inlineStr":
                        for child in c_elem:
                            if _strip_ns(child.tag) == "is":
                                val = _extract_si_or_is_text(child)
                                break
                    elif cell_type == "b":
                        for child in c_elem:
                            if _strip_ns(child.tag) == "v":
                                raw_b = (child.text or "").strip().lower()
                                val = 1 if raw_b in ("1", "true") else 0
                                break
                    elif cell_type == "e":
                        val = None
                    else:
                        for child in c_elem:
                            if _strip_ns(child.tag) == "v":
                                val = child.text
                                break

                    row_cells[col_idx] = val

                if row_r <= 0:
                    row_r = next_row_num
                next_row_num = max(next_row_num, row_r) + 1
                parsed_rows[row_r] = row_cells

            if not parsed_rows:
                result_tables[sname] = []
                continue

            sorted_row_nums = sorted(parsed_rows.keys())
            header_row_num = sorted_row_nums[0]
            header_cells = parsed_rows[header_row_num]

            max_col = max(header_cells.keys(), default=-1)
            headers: List[Tuple[int, str]] = []
            for col_i in range(max_col + 1):
                col_name = header_cells.get(col_i)
                if col_name is not None and str(col_name).strip() != "":
                    headers.append((col_i, str(col_name).strip()))

            table_records: List[Dict[str, Any]] = []
            for r_num in sorted_row_nums[1:]:
                row_dict: Dict[str, Any] = {}
                row_cells = parsed_rows[r_num]
                has_any_data = False
                for col_i, col_name in headers:
                    cell_val = row_cells.get(col_i)
                    if cell_val is not None and str(cell_val) != "":
                        has_any_data = True
                    row_dict[col_name] = cell_val
                if has_any_data:
                    table_records.append(row_dict)

            result_tables[sname] = table_records

    return result_tables


# ==============================================================================
# 3. CONVERT & RESTORE: Excel (.xlsx) -> SQLite Database (.db)
# ==============================================================================

def classify_xlsx_tables(tables: Dict[str, List[Dict[str, Any]]]) -> str:
    """
    Classifies an uploaded .xlsx workbook as:
    - 'paperdana_db_xlsx': Multi-sheet DB dump ('papers' sheet with 'filename' column)
    - 'paperdana_biblio_xlsx': Bibliographic export spreadsheet (Korean/standard biblio headers)
    - 'unknown': Unrecognized spreadsheet
    """
    if not tables:
        return "unknown"
    sheet_by_lower = {k.lower().strip(): k for k in tables.keys()}
    if "papers" in sheet_by_lower:
        rows = tables[sheet_by_lower["papers"]]
        if not rows:
            return "paperdana_db_xlsx"
        first_cols_lower = {str(c).lower().strip() for c in rows[0].keys()}
        if "filename" in first_cols_lower:
            return "paperdana_db_xlsx"

    from backend.services.biblio_schema import BIBLIO_EXPORT_SIGNATURE_HEADERS, SHEET_HEADER_MAP
    for rows in tables.values():
        if not rows:
            continue
        raw_cols = {str(c).strip() for c in rows[0].keys()}
        if len(raw_cols & BIBLIO_EXPORT_SIGNATURE_HEADERS) >= 2:
            return "paperdana_biblio_xlsx"
        norm_cols = {re.sub(r'[\s_]+', '_', c.lower()) for c in raw_cols}
        if len(norm_cols & set(SHEET_HEADER_MAP.keys())) >= 3:
            return "paperdana_biblio_xlsx"
    return "unknown"


def build_db_from_excel(xlsx_source: Union[bytes, Path, str], target_db_path: Path) -> Dict[str, Any]:
    """
    Parses an Excel workbook, validates required Paperdana tables/columns,
    and constructs a clean, fully-indexed SQLite database at target_db_path.
    """
    tables = parse_excel_to_tables(xlsx_source)
    kind = classify_xlsx_tables(tables)
    if kind == "paperdana_biblio_xlsx":
        raise ValueError(
            "이 파일은 '서지정보 내보내기(.xlsx)' 파일입니다. "
            "DB 복원이 아니라 '서지정보 관리 > 서지 가져오기'를 이용해 주세요."
        )

    sheet_by_lower = {k.lower().strip(): k for k in tables.keys()}

    if "papers" not in sheet_by_lower:
        raise ValueError("업로드한 엑셀 파일에 'papers' 시트가 존재하지 않습니다. 올바른 Paperdana DB 백업(.xlsx) 파일인지 확인해주세요.")

    papers_sheet_name = sheet_by_lower["papers"]
    papers_records = tables[papers_sheet_name]

    if not papers_records:
        raise ValueError("'papers' 시트에 복원할 논문 데이터가 존재하지 않습니다.")

    first_record = papers_records[0]
    first_cols_lower = {c.lower(): c for c in first_record.keys()}
    if "filename" not in first_cols_lower:
        raise ValueError("'papers' 시트에 필수 항목인 'filename' 컬럼이 누락되었습니다.")

    target_db_path.parent.mkdir(parents=True, exist_ok=True)
    tmp_db_path = target_db_path.with_suffix(".db.rebuild_tmp")
    if tmp_db_path.exists():
        tmp_db_path.unlink(missing_ok=True)

    try:
        with closing(sqlite3.connect(str(tmp_db_path))) as conn:
            conn.execute("PRAGMA foreign_keys = OFF;")
            conn.execute("PRAGMA journal_mode = DELETE;")
            cursor = conn.cursor()

            # 1. Base Schemas (SSOT: backend.db.schema._create_full_schema)
            _create_full_schema(cursor)

            def _insert_records(table_name: str, records: List[Dict[str, Any]]) -> int:
                if not records or table_name not in ALLOWED_SYNC_TABLES:
                    return 0

                safe_tbl = table_name.replace('"', '""')
                cursor.execute(f'PRAGMA table_info("{safe_tbl}")')
                col_meta = {}
                col_lower_map = {}
                for col_info in cursor.fetchall():
                    cname = col_info[1]
                    col_meta[cname] = {
                        "notnull": bool(col_info[3]),
                        "dflt": col_info[4],
                        "pk": bool(col_info[5])
                    }
                    col_lower_map[cname.lower()] = cname

                sample_keys: List[str] = []
                seen_raw_keys = set()
                for rec in records:
                    for rk in rec.keys():
                        if rk not in seen_raw_keys:
                            seen_raw_keys.add(rk)
                            sample_keys.append(rk)

                matched_pairs: List[Tuple[str, str]] = []
                seen_db_cols = set()
                for k in sample_keys:
                    canonical = col_lower_map.get(k.lower().strip())
                    if canonical and canonical not in seen_db_cols:
                        matched_pairs.append((k, canonical))
                        seen_db_cols.add(canonical)

                if not matched_pairs:
                    return 0

                if table_name == "papers" and "filepath" not in seen_db_cols:
                    matched_pairs.append(("__auto_filepath__", "filepath"))
                    seen_db_cols.add("filepath")

                if table_name == "papers" and "uid" not in seen_db_cols:
                    matched_pairs.append(("__auto_uid__", "uid"))
                    seen_db_cols.add("uid")

                if table_name in ("papers", "paper_attachments", "collection_attachments") and "file_size" not in seen_db_cols:
                    matched_pairs.append(("__auto_file_size__", "file_size"))
                    seen_db_cols.add("file_size")

                if table_name in ("paper_attachments", "collection_attachments") and "file_ext" not in seen_db_cols:
                    matched_pairs.append(("__auto_file_ext__", "file_ext"))
                    seen_db_cols.add("file_ext")

                placeholders = ", ".join(["?"] * len(matched_pairs))
                col_clause = ", ".join(f'"{db_col}"' for _, db_col in matched_pairs)
                sql = f'INSERT OR REPLACE INTO "{safe_tbl}" ({col_clause}) VALUES ({placeholders})'

                rows_to_insert = []
                skipped_setting_keys: List[str] = []
                for r in records:
                    if table_name == "papers":
                        fn_key = next((ek for ek, dc in matched_pairs if dc == "filename"), None)
                        raw_fn = str(r.get(fn_key) or "").strip() if fn_key else ""
                        fn_val = Path(raw_fn.replace("\\", "/")).name
                        if not fn_val or fn_val in (".", ".."):
                            continue
                    elif table_name == "settings":
                        k_key = next((ek for ek, dc in matched_pairs if dc == "key"), None)
                        setting_k = str(r.get(k_key) or "").strip() if k_key else ""
                        if not setting_k:
                            continue
                        if setting_k not in RESTORABLE_SETTING_KEYS:
                            skipped_setting_keys.append(setting_k)
                            continue
                        fn_val = ""
                    else:
                        fn_val = ""

                    row_vals = []
                    for excel_key, col in matched_pairs:
                        v = r.get(excel_key)
                        is_blank = (v is None or str(v).strip() == "")

                        if col in INTEGER_COLUMNS:
                            if excel_key == "__auto_file_size__":
                                row_vals.append(0)
                            elif is_blank:
                                if col in NULLABLE_INTEGER_COLUMNS:
                                    row_vals.append(None)
                                else:
                                    row_vals.append(INTEGER_COLUMN_DEFAULTS.get(col, 0))
                            else:
                                s_val = str(v).strip()
                                try:
                                    row_vals.append(int(s_val))
                                except (ValueError, TypeError):
                                    try:
                                        row_vals.append(int(float(s_val)))
                                    except (ValueError, TypeError):
                                        if col in NULLABLE_INTEGER_COLUMNS:
                                            row_vals.append(None)
                                        else:
                                            row_vals.append(INTEGER_COLUMN_DEFAULTS.get(col, 0))
                        else:
                            if table_name == "papers" and col == "filename":
                                row_vals.append(fn_val)
                            elif table_name == "papers" and col == "filepath":
                                row_vals.append(f"papers/{fn_val}")
                            elif table_name == "papers" and col == "uid":
                                row_vals.append(str(uuid.uuid4()) if (excel_key == "__auto_uid__" or is_blank) else str(v).strip())
                            elif table_name == "papers" and col == "thumbnail_path":
                                if is_blank:
                                    row_vals.append("")
                                else:
                                    safe_tp = Path(str(v).strip().replace("\\", "/")).name
                                    row_vals.append("" if safe_tp in (".", "..") else safe_tp)
                            elif table_name in ("paper_attachments", "collection_attachments") and col == "filename":
                                safe_att_fn = Path(str(v or "").strip().replace("\\", "/")).name
                                row_vals.append("" if safe_att_fn in (".", "..") else safe_att_fn)
                            elif table_name in ("paper_attachments", "collection_attachments") and col == "file_ext":
                                if excel_key == "__auto_file_ext__" or is_blank:
                                    fn_att_key = next((ek for ek, dc in matched_pairs if dc == "filename"), None)
                                    raw_att_fn = str(r.get(fn_att_key) or "") if fn_att_key else ""
                                    row_vals.append(Path(raw_att_fn).suffix.lstrip(".").lower())
                                else:
                                    row_vals.append(str(v).lstrip(".").lower())
                            elif is_blank:
                                if table_name in ("paper_attachments", "collection_attachments") and col == "original_name":
                                    fn_att_key = next((ek for ek, dc in matched_pairs if dc == "filename"), None)
                                    row_vals.append(str(r.get(fn_att_key) or "attachment"))
                                elif col in ("created_at", "updated_at", "added_at"):
                                    row_vals.append(utc_db_timestamp())  # DAT-03: 빈 시각 칸도 UTC 로 채운다
                                elif col == "extra_meta":
                                    row_vals.append("{}")
                                else:
                                    row_vals.append("")
                            else:
                                row_vals.append(str(v))
                    rows_to_insert.append(row_vals)

                if skipped_setting_keys:
                    logger.warning(
                        f"[ExcelRestore] WARNING: 보안/시스템 보호 정책(RESTORABLE_SETTING_KEYS)에 의해 다음 설정 키 복원이 제외되었습니다: "
                        f"{', '.join(sorted(set(skipped_setting_keys)))}"
                    )

                if rows_to_insert:
                    cursor.executemany(sql, rows_to_insert)
                return len(rows_to_insert)

            stats: Dict[str, int] = {}
            stats["papers"] = _insert_records("papers", papers_records)

            if "collections" in sheet_by_lower:
                coll_sheet = sheet_by_lower["collections"]
                stats["collections"] = _insert_records("collections", tables[coll_sheet])

            if "paper_collections" in sheet_by_lower:
                pc_sheet = sheet_by_lower["paper_collections"]
                stats["paper_collections"] = _insert_records("paper_collections", tables[pc_sheet])

            if "collection_attachments" in sheet_by_lower:
                ca_sheet = sheet_by_lower["collection_attachments"]
                stats["collection_attachments"] = _insert_records("collection_attachments", tables[ca_sheet])

            if "paper_attachments" in sheet_by_lower:
                pa_sheet = sheet_by_lower["paper_attachments"]
                stats["paper_attachments"] = _insert_records("paper_attachments", tables[pa_sheet])

            if "settings" in sheet_by_lower:
                st_sheet = sheet_by_lower["settings"]
                stats["settings"] = _insert_records("settings", tables[st_sheet])

            # Clean up any orphan relational records left after Excel import (DOM-03)
            cursor.execute(
                "DELETE FROM paper_collections WHERE paper_id NOT IN (SELECT id FROM papers) "
                "OR collection_id NOT IN (SELECT id FROM collections);"
            )
            cursor.execute(
                "DELETE FROM paper_attachments WHERE paper_id NOT IN (SELECT id FROM papers) OR filename = '';"
            )
            cursor.execute(
                "DELETE FROM collection_attachments WHERE collection_id NOT IN (SELECT id FROM collections) OR filename = '';"
            )

            # Recompute journal_issue search index & clean month/year if journal_normalizer is available
            try:
                from backend.journal_normalizer import compute_journal_issue, clean_month_value
                from backend.db.paper_repo import clean_year_value
                cursor.execute("SELECT id, journal, volume, issue, month, year FROM papers")
                for pid, j_val, v_val, i_val, m_val, y_val in cursor.fetchall():
                    new_ji = compute_journal_issue(j_val, v_val, i_val) if j_val else ""
                    new_m = clean_month_value(m_val) if m_val else ""
                    new_y = clean_year_value(y_val) if y_val is not None else ""
                    cursor.execute(
                        "UPDATE papers SET journal_issue = ?, month = ?, year = ? WHERE id = ?",
                        (new_ji, new_m, new_y, pid)
                    )
            except Exception as e:
                logger.debug("Excel restore post-normalization skipped: %s", e)

            # Rebuild FTS5 index for imported papers and stamp user_version (DOM-04)
            _setup_fts(cursor, rebuild=True)
            cursor.execute(f"PRAGMA user_version = {CURRENT_SCHEMA_VERSION};")

            conn.execute("PRAGMA foreign_keys = ON;")
            conn.commit()

        import os
        os.replace(str(tmp_db_path), str(target_db_path))
    except Exception:
        if tmp_db_path.exists():
            tmp_db_path.unlink(missing_ok=True)
        raise

    return {
        "status": "success",
        "imported_tables": list(stats.keys()),
        "record_counts": stats
    }
