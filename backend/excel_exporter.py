"""
Excel (.xlsx) exporter for Paperdana records without external dependencies.
Generates genuine OpenXML (.xlsx) files using Python standard library (zipfile, io, xml).
"""

import io
import re
import zipfile
from typing import List, Any, Dict
from xml.sax.saxutils import escape


def _col_letter(col_idx: int) -> str:
    """Converts 0-based column index to Excel column letter (0 -> 'A', 25 -> 'Z', 26 -> 'AA')."""
    result = ""
    col_idx += 1
    while col_idx > 0:
        col_idx, rem = divmod(col_idx - 1, 26)
        result = chr(65 + rem) + result
    return result


def clean_xml_string(val: Any) -> str:
    """XML 1.0 규격 비호환 제어 문자를 제거하고 safe XML 문자열(따옴표 포함)로 escape합니다."""
    if val is None:
        return ""
    s = str(val)
    # XML 1.0 규격 비호환 제어 문자 제거: #x0-#x8, #xB, #xC, #xE-#x1F, #x7F
    cleaned = re.sub(r'[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]', '', s)
    return escape(cleaned, {'"': "&quot;", "'": "&apos;"})


def _sanitize_sheet_name(sheet_name: str) -> str:
    """Excel sheet name constraints: max 31 chars, no \\ / ? * [ ] : characters."""
    safe = re.sub(r'[\\/*?\[\]:]', '_', str(sheet_name))[:31].strip(" '")
    return safe or "Paper_Records"


def export_rows_xlsx(headers: List[str], rows: List[List[Any]], sheet_name: str = "Paper_Records") -> bytes:
    """
    Exports multiple rows (headers + rows) to a genuine .xlsx workbook.
    Handles XML 1.0 character sanitation and proper OpenXML packaging.
    """
    safe_sheet = _sanitize_sheet_name(sheet_name)
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as zf:
        # 1. [Content_Types].xml
        content_types = (
            '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n'
            '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">\n'
            '  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>\n'
            '  <Default Extension="xml" ContentType="application/xml"/>\n'
            '  <Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>\n'
            '  <Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>\n'
            '  <Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>\n'
            '</Types>'
        )
        zf.writestr("[Content_Types].xml", content_types)

        # 2. _rels/.rels
        rels = (
            '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n'
            '<Relationships xmlns="http://schemas.openxmlformats.org/package/package/2006/relationships" '
            'xmlns="http://schemas.openxmlformats.org/package/2006/relationships">\n'
            '  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>\n'
            '</Relationships>'
        )
        # Keep standard single xmlns
        rels = (
            '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n'
            '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">\n'
            '  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>\n'
            '</Relationships>'
        )
        zf.writestr("_rels/.rels", rels)

        # 3. xl/_rels/workbook.xml.rels
        wb_rels = (
            '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n'
            '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">\n'
            '  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>\n'
            '  <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>\n'
            '</Relationships>'
        )
        zf.writestr("xl/_rels/workbook.xml.rels", wb_rels)

        # 4. xl/workbook.xml
        wb_xml = (
            '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n'
            '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">\n'
            '  <sheets>\n'
            f'    <sheet name="{clean_xml_string(safe_sheet)}" sheetId="1" r:id="rId1"/>\n'
            '  </sheets>\n'
            '</workbook>'
        )
        zf.writestr("xl/workbook.xml", wb_xml)

        # 5. xl/styles.xml (Simple styles: normal font, bold header font, light header fill)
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

        # 6. xl/worksheets/sheet1.xml
        # Row 1: Headers (bold, style 1)
        r1_cells = []
        for i, h in enumerate(headers):
            cell_ref = f"{_col_letter(i)}1"
            escaped_h = clean_xml_string(h)
            r1_cells.append(f'<c r="{cell_ref}" s="1" t="inlineStr"><is><t xml:space="preserve">{escaped_h}</t></is></c>')
        rows_xml_list = [f'<row r="1">{"".join(r1_cells)}</row>']

        # Data rows (normal, style 0)
        for row_idx, row_values in enumerate(rows, start=2):
            r_cells = []
            for col_idx, val in enumerate(row_values):
                cell_ref = f"{_col_letter(col_idx)}{row_idx}"
                escaped_v = clean_xml_string(val)
                r_cells.append(f'<c r="{cell_ref}" s="0" t="inlineStr"><is><t xml:space="preserve">{escaped_v}</t></is></c>')
            rows_xml_list.append(f'<row r="{row_idx}">{"".join(r_cells)}</row>')

        sheet_xml = (
            '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n'
            '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">\n'
            '  <sheetData>\n'
            f'    {"".join(rows_xml_list)}\n'
            '  </sheetData>\n'
            '</worksheet>'
        )
        zf.writestr("xl/worksheets/sheet1.xml", sheet_xml)

    return buf.getvalue()


def export_single_row_xlsx(headers: List[str], values: List[Any], sheet_name: str = "Paper_Record") -> bytes:
    """
    Exports a single database row (headers + values) to a genuine .xlsx workbook.
    Backward-compatible wrapper around export_rows_xlsx.
    """
    return export_rows_xlsx(headers, [values], sheet_name=sheet_name)
