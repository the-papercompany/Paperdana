"""
Paperdana Notes Exporter
Converts quick research notes into standalone documents (TXT, MD, DOCX, HWPX)
and attaches them to the paper as linked documents.
"""

import io
import re
import zipfile
import html
import xml.etree.ElementTree as ET
from datetime import datetime
from pathlib import Path
from typing import Dict, Any, List, Optional

from backend.journal_normalizer import normalize_volume_issue


def sanitize_filename_part(name: str) -> str:
    """Removes or replaces invalid filename characters on Windows and other OS."""
    if not name:
        return "무제_논문"
    # Replace Windows forbidden chars: \ / : * ? " < > |
    sanitized = re.sub(r'[\\/:*?"<>|]+', '_', name)
    # Collapse consecutive spaces/underscores
    sanitized = re.sub(r'\s+', ' ', sanitized)
    sanitized = sanitized.strip().strip('.')
    return sanitized[:120] if sanitized else "무제_논문"


def get_notes_header_badge(paper: Dict[str, Any]) -> str:
    """Returns the standardized header badge string."""
    if paper.get("is_collection"):
        return "[Paperdana 컬렉션 메모]"
    return "[Paperdana 간단 메모]"


def get_notes_heading_text(paper: Dict[str, Any]) -> str:
    """Returns the body section heading title."""
    if paper.get("is_collection"):
        return "컬렉션 메모"
    return "간단 메모"


def build_export_filename(paper: Dict[str, Any], ext: str) -> str:
    """
    Builds the standardized filename:
    - Individual paper: [간단 메모, YYMMDD] {논문제목}.{ext}
    - Collection: [컬렉션 메모, YYMMDD] {컬렉션명}.{ext}
    """
    date_str = datetime.now().strftime("%y%m%d")
    is_col = bool(paper.get("is_collection"))
    tag_prefix = "컬렉션 메모" if is_col else "간단 메모"
    title = paper.get("title") or paper.get("filename") or ("컬렉션" if is_col else "무제_논문")
    clean_title = sanitize_filename_part(title)
    clean_ext = ext.lstrip(".").lower()
    return f"[{tag_prefix}, {date_str}] {clean_title}.{clean_ext}"


def build_compact_meta_line(paper: Dict[str, Any]) -> str:
    """
    Builds the compact academic citation line according to Option 3:
    e.g. "홍길동 · 『한국인문학보』 제65호 (2024, 115-140쪽)"
    """
    if paper.get("is_collection"):
        col_name = paper.get("title") or "컬렉션"
        desc = (paper.get("description") or "").strip()
        return f"컬렉션: {col_name}" + (f" ({desc})" if desc else "")

    authors = str(paper.get("authors") or "").strip()
    journal = str(paper.get("journal") or paper.get("publication") or "").strip()
    volume = paper.get("volume")
    issue = paper.get("issue")
    year = str(paper.get("year") or "").strip()
    pages = str(paper.get("pages") or "").strip()
    publisher = str(paper.get("publisher") or "").strip()

    # 1. Normalize volume and issue
    norm = normalize_volume_issue(volume, issue)
    vol_ko = str(norm.get("korean") or "").strip()

    # 2. Year & Page string
    year_str = f"{year}" if (year and year.lower() != "unknown") else ""
    page_str = ""
    if pages:
        page_str = pages if pages.endswith("쪽") else f"{pages}쪽"

    inner_parentheses = ""
    if year_str and page_str:
        inner_parentheses = f"({year_str}, {page_str})"
    elif year_str:
        inner_parentheses = f"({year_str})"
    elif page_str:
        inner_parentheses = f"({page_str})"

    # 3. Journal / Publisher part
    pub_part = ""
    if journal:
        clean_j = journal.strip()
        j_display = clean_j if (clean_j.startswith("『") and clean_j.endswith("』")) else f"『{clean_j}』"
        if vol_ko:
            pub_part = f"{j_display} {vol_ko}"
        else:
            pub_part = j_display
    elif publisher:
        pub_part = publisher
    elif vol_ko:
        pub_part = vol_ko

    if inner_parentheses:
        if pub_part:
            pub_part = f"{pub_part} {inner_parentheses}"
        else:
            pub_part = inner_parentheses

    # 4. Combine authors and pub_part
    parts = []
    if authors:
        parts.append(authors)
    if pub_part:
        parts.append(pub_part)

    if parts:
        return " · ".join(parts)
    return "(서지정보 미상)"


def generate_notes_txt(paper: Dict[str, Any], notes: str) -> bytes:
    """Generates UTF-8 encoded Plain Text file with metadata header."""
    is_col = bool(paper.get("is_collection"))
    title = paper.get("title") or paper.get("filename") or ("컬렉션" if is_col else "무제 논문")
    badge = get_notes_header_badge(paper)
    compact_meta = build_compact_meta_line(paper)
    now_str = datetime.now().strftime("%Y-%m-%d %H:%M")

    divider = "=" * 48
    if is_col:
        header_lines = [
            divider,
            badge,
            compact_meta,
            f"저장 일시: {now_str}",
            divider
        ]
    else:
        header_lines = [
            divider,
            badge,
            f"제목: {title}",
            f"서지: {compact_meta}",
            f"저장 일시: {now_str}",
            divider
        ]

    content = "\n".join(header_lines) + f"\n\n{notes.strip()}\n"
    return content.encode("utf-8-sig")


def generate_notes_md(paper: Dict[str, Any], notes: str) -> bytes:
    """Generates Markdown file with compact metadata block and formatted notes."""
    is_col = bool(paper.get("is_collection"))
    title = paper.get("title") or paper.get("filename") or ("컬렉션" if is_col else "무제 논문")
    badge = get_notes_header_badge(paper)
    compact_meta = build_compact_meta_line(paper)
    now_str = datetime.now().strftime("%Y-%m-%d %H:%M")

    md_lines = [
        f"# {title}",
        "",
        f"> **{badge}**",
        f"> {compact_meta}",
        f"> 저장 일시: {now_str}",
        "",
        "---",
        "",
        notes.strip(),
        ""
    ]
    return "\n".join(md_lines).encode("utf-8-sig")


_XML_ILLEGAL_CHARS_RE = re.compile(r'[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]')


def clean_xml_text(text: str) -> str:
    """Removes control characters forbidden by the XML 1.0 specification (prevents DOCX/HWPX corruption)."""
    if not text:
        return ""
    return _XML_ILLEGAL_CHARS_RE.sub("", str(text))


def generate_notes_docx(paper: Dict[str, Any], notes: str) -> bytes:
    """Generates MS Word (.docx) document with styled metadata header and notes body."""
    try:
        import docx
        from docx.shared import Pt, Inches, RGBColor
        from docx.enum.text import WD_ALIGN_PARAGRAPH
    except ImportError:
        raise RuntimeError("python-docx 패키지가 설치되어 있지 않습니다.")

    doc = docx.Document()

    # Document margins: 1 inch (standard)
    for section in doc.sections:
        section.top_margin = Inches(1.0)
        section.bottom_margin = Inches(1.0)
        section.left_margin = Inches(1.0)
        section.right_margin = Inches(1.0)

    # 1. Header Badge & Document Title
    is_col = bool(paper.get("is_collection"))
    badge = get_notes_header_badge(paper)
    title_text = clean_xml_text(paper.get("title") or paper.get("filename") or ("컬렉션" if is_col else "무제 논문"))

    badge_p = doc.add_paragraph()
    badge_run = badge_p.add_run(badge)
    badge_run.font.size = Pt(9.5)
    badge_run.font.bold = True
    badge_run.font.color.rgb = RGBColor(79, 70, 229) # Indigo
    badge_p.paragraph_format.space_after = Pt(2)

    title_p = doc.add_paragraph()
    title_run = title_p.add_run(title_text)
    title_run.font.size = Pt(18)
    title_run.font.bold = True
    title_run.font.color.rgb = RGBColor(30, 41, 59) # Slate 800
    title_p.paragraph_format.space_after = Pt(8)

    # 2. Metadata Callout Box / Paragraph
    now_str = datetime.now().strftime("%Y-%m-%d %H:%M")

    meta_p = doc.add_paragraph()
    meta_p.paragraph_format.space_after = Pt(14)
    meta_p.paragraph_format.left_indent = Inches(0.2)

    def add_meta_item(label: str, val: str):
        lbl_run = meta_p.add_run(f"• {label}: ")
        lbl_run.font.size = Pt(10)
        lbl_run.font.bold = True
        lbl_run.font.color.rgb = RGBColor(100, 116, 139) # Slate 500

        val_run = meta_p.add_run(f"{clean_xml_text(val)}\n")
        val_run.font.size = Pt(10)
        val_run.font.color.rgb = RGBColor(51, 65, 85) # Slate 700

    if is_col:
        add_meta_item("구분", build_compact_meta_line(paper))
        add_meta_item("저장 일시", now_str)
    else:
        authors = clean_xml_text(paper.get("authors") or "저자 미상")
        year = clean_xml_text(paper.get("year") or "")
        journal = clean_xml_text(paper.get("journal") or "")
        pub_info = f"{journal} ({year})" if (journal and year) else (journal or str(year) or "-")
        add_meta_item("저자", authors)
        add_meta_item("출판", pub_info)
        add_meta_item("저장 일시", now_str)

    # 3. Divider Line
    divider_p = doc.add_paragraph()
    divider_p.paragraph_format.space_after = Pt(14)
    pBrd = docx.oxml.OxmlElement('w:pBrd')
    bottomBrd = docx.oxml.OxmlElement('w:bottom')
    bottomBrd.set(docx.oxml.ns.qn('w:val'), 'single')
    bottomBrd.set(docx.oxml.ns.qn('w:sz'), '6')
    bottomBrd.set(docx.oxml.ns.qn('w:space'), '1')
    bottomBrd.set(docx.oxml.ns.qn('w:color'), 'CBD5E1') # Slate 300
    pBrd.append(bottomBrd)
    divider_p._p.get_or_add_pPr().append(pBrd)

    # 4. Heading: 연구 메모 / 컬렉션 메모
    h_p = doc.add_paragraph()
    h_run = h_p.add_run(get_notes_heading_text(paper))
    h_run.font.size = Pt(13)
    h_run.font.bold = True
    h_run.font.color.rgb = RGBColor(15, 23, 42)
    h_p.paragraph_format.space_after = Pt(8)

    # 5. Notes Body Parsing
    cleaned_notes = clean_xml_text(notes)
    raw_lines = cleaned_notes.strip().splitlines()
    for line in raw_lines:
        line_stripped = line.strip()
        if not line_stripped:
            doc.add_paragraph()
            continue

        # Headings (#, ##, ###)
        if line_stripped.startswith("### "):
            hp = doc.add_paragraph()
            hr = hp.add_run(line_stripped[4:])
            hr.font.size = Pt(11)
            hr.font.bold = True
            hp.paragraph_format.space_before = Pt(6)
            hp.paragraph_format.space_after = Pt(3)
        elif line_stripped.startswith("## "):
            hp = doc.add_paragraph()
            hr = hp.add_run(line_stripped[3:])
            hr.font.size = Pt(12)
            hr.font.bold = True
            hp.paragraph_format.space_before = Pt(8)
            hp.paragraph_format.space_after = Pt(4)
        elif line_stripped.startswith("# "):
            hp = doc.add_paragraph()
            hr = hp.add_run(line_stripped[2:])
            hr.font.size = Pt(14)
            hr.font.bold = True
            hp.paragraph_format.space_before = Pt(10)
            hp.paragraph_format.space_after = Pt(4)
        elif line_stripped.startswith("> "):
            # Blockquote
            qp = doc.add_paragraph()
            qp.paragraph_format.left_indent = Inches(0.3)
            qr = qp.add_run(line_stripped[2:])
            qr.font.size = Pt(10)
            qr.font.italic = True
            qr.font.color.rgb = RGBColor(71, 85, 105)
            qp.paragraph_format.space_after = Pt(4)
        elif line_stripped.startswith(("- ", "* ")):
            # Bullet list
            bp = doc.add_paragraph(style='List Bullet')
            br = bp.add_run(line_stripped[2:])
            br.font.size = Pt(10.5)
            bp.paragraph_format.space_after = Pt(2)
        else:
            # Regular paragraph
            p = doc.add_paragraph()
            p.paragraph_format.space_after = Pt(4)
            r = p.add_run(line)
            r.font.size = Pt(10.5)

    buf = io.BytesIO()
    doc.save(buf)
    return buf.getvalue()


def generate_notes_hwpx(paper: Dict[str, Any], notes: str, template_bytes: Optional[bytes] = None) -> bytes:
    """
    Generates a 100% Hancom Office compliant HWPX document using the authentic Hancom base template.
    Ensures zero corruption error in Hancom Office Hangul 2018/2020/2022/2024.
    """
    is_col = bool(paper.get("is_collection"))
    title = clean_xml_text(paper.get("title") or paper.get("filename") or ("컬렉션" if is_col else "무제 논문"))
    badge = get_notes_header_badge(paper)
    now_str = datetime.now().strftime("%Y-%m-%d %H:%M")

    if template_bytes is None:
        template_file = Path(__file__).resolve().parent / "templates" / "hwpx_blank_template.hwpx"
        if not template_file.exists():
            raise FileNotFoundError(f"HWPX 템플릿 파일을 찾을 수 없습니다: {template_file}")

        with open(template_file, "rb") as f:
            template_bytes = f.read()

    # Read template's section0.xml to extract authentic Hancom secPr run and root namespace
    hp_ns = "http://www.hancom.co.kr/hwpml/2011/paragraph"
    hs_ns = "http://www.hancom.co.kr/hwpml/2011/section"
    namespaces = {
        "ha": "http://www.hancom.co.kr/hwpml/2011/app",
        "hp": hp_ns,
        "hp10": "http://www.hancom.co.kr/hwpml/2016/paragraph",
        "hs": hs_ns,
        "hc": "http://www.hancom.co.kr/hwpml/2011/core",
        "hh": "http://www.hancom.co.kr/hwpml/2011/head",
        "hhs": "http://www.hancom.co.kr/hwpml/2011/history",
        "hm": "http://www.hancom.co.kr/hwpml/2011/master-page",
        "hpf": "http://www.hancom.co.kr/schema/2011/hpf",
        "dc": "http://purl.org/dc/elements/1.1/",
        "opf": "http://www.idpf.org/2007/opf"
    }
    for prefix, uri in namespaces.items():
        ET.register_namespace(prefix, uri)

    try:
        from backend.utils.xml_safe import safe_parse_xml_bytes
        with zipfile.ZipFile(io.BytesIO(template_bytes), "r") as z_in:
            sec0_raw = z_in.read("Contents/section0.xml")
        root = safe_parse_xml_bytes(sec0_raw, entry_name="Contents/section0.xml")
    except Exception as e:
        raise ValueError(f"HWPX 템플릿의 섹션 구조(Contents/section0.xml)를 파싱할 수 없습니다: {e}")

    # Extract authentic Hancom secPr run from the first paragraph
    p0 = root.find(f"{{{hp_ns}}}p")
    sec_run = None
    if p0 is not None:
        for r in p0.findall(f"{{{hp_ns}}}run"):
            if r.find(f"{{{hp_ns}}}secPr") is not None:
                sec_run = r
                break

    if sec_run is None:
        raise ValueError("HWPX 템플릿의 섹션 구조(section0.xml)를 파싱할 수 없습니다.")

    # Reconstruct section paragraphs safely via ElementTree
    root.clear()

    # First paragraph with secPr + title
    p0_elem = ET.SubElement(root, f"{{{hp_ns}}}p", {
        "id": "0", "paraPrIDRef": "0", "styleIDRef": "0",
        "pageBreak": "0", "columnBreak": "0", "merged": "0"
    })
    p0_elem.append(sec_run)
    title_run = ET.SubElement(p0_elem, f"{{{hp_ns}}}run", {"charPrIDRef": "0"})
    title_t = ET.SubElement(title_run, f"{{{hp_ns}}}t")
    title_t.text = f"{badge} {title}"

    if is_col:
        meta_line = f"• {clean_xml_text(build_compact_meta_line(paper))} | 저장 일시: {now_str}"
    else:
        authors = clean_xml_text(paper.get("authors") or "저자 미상")
        year = clean_xml_text(paper.get("year") or "")
        journal = clean_xml_text(paper.get("journal") or "")
        pub_info = f"{journal} ({year})" if (journal and year) else (journal or str(year) or "-")
        meta_line = f"• 저자: {authors} | 출판: {pub_info} | 저장 일시: {now_str}"

    paras = [
        meta_line,
        "-----------------------------------------------------------------------------",
        ""
    ]
    for line in clean_xml_text(notes).strip().splitlines():
        paras.append(line)

    for idx, line in enumerate(paras, start=1):
        p_elem = ET.SubElement(root, f"{{{hp_ns}}}p", {
            "id": str(idx), "paraPrIDRef": "0", "styleIDRef": "0",
            "pageBreak": "0", "columnBreak": "0", "merged": "0"
        })
        run_elem = ET.SubElement(p_elem, f"{{{hp_ns}}}run", {"charPrIDRef": "0"})
        t_elem = ET.SubElement(run_elem, f"{{{hp_ns}}}t")
        t_elem.text = line

    new_section0 = ET.tostring(root, encoding="utf-8", xml_declaration=True)

    # Build output zip
    out_buf = io.BytesIO()
    with zipfile.ZipFile(io.BytesIO(template_bytes), "r") as z_in:
        with zipfile.ZipFile(out_buf, "w") as z_out:
            for item in z_in.infolist():
                data = z_in.read(item.filename)
                if item.filename == "Contents/section0.xml":
                    data = new_section0
                    z_out.writestr(item.filename, data, compress_type=zipfile.ZIP_DEFLATED)
                elif item.filename == "Contents/content.hpf":
                    text = data.decode("utf-8")
                    escaped_title = html.escape(title)
                    if "<opf:title/>" in text:
                        text = text.replace("<opf:title/>", f"<opf:title>{escaped_title}</opf:title>")
                    elif "<opf:title>" in text:
                        text = re.sub(
                            r"<opf:title>.*?</opf:title>",
                            lambda _m: f"<opf:title>{escaped_title}</opf:title>",
                            text,
                            flags=re.DOTALL,
                        )
                    elif "<opf:metadata>" in text:
                        text = text.replace("<opf:metadata>", f"<opf:metadata><opf:title>{escaped_title}</opf:title>")
                    data = text.encode("utf-8")
                    z_out.writestr(item.filename, data, compress_type=zipfile.ZIP_DEFLATED)
                else:
                    z_out.writestr(item, data)

    return out_buf.getvalue()


ANNOT_SECTION_HEADING = "주석 모음"
_ANNOT_KIND_LABELS = {"note": "메모", "freetext": "글상자"}


def build_annotation_section(annotations: Optional[List[Dict[str, Any]]], fmt: str) -> str:
    """PDF 주석 거울을 메모 뒤에 붙일 '주석 모음' 절 텍스트로 만든다 (261108 PDF 인덱싱 계획 §8).

    쪽 순서. 글이 없는 주석(잉크·도장)은 뺀다. MD·DOCX 는 '## 머리'·'> 인용' 문법을 쓰고
    (DOCX 는 이 줄을 기존 머리·인용 단락 스타일로 그린다), TXT·HWPX 는 평문으로 쓴다.
    """
    items = []
    for a in annotations or []:
        quote = " ".join(str(a.get("quote") or "").split())
        comment = str(a.get("comment") or "").strip()
        if not quote and not comment:
            continue
        items.append((int(a.get("page") or a.get("page_no") or 0), a.get("logical_page"), quote, comment,
                      str(a.get("kind") or "")))
    if not items:
        return ""
    items.sort(key=lambda x: x[0])
    rich = fmt in ("md", "docx")
    lines = [f"## {ANNOT_SECTION_HEADING}" if rich else f"[{ANNOT_SECTION_HEADING}]", ""]
    for phys, logical, quote, comment, kind in items:
        page_label = f"{logical if logical not in (None, '') else phys}쪽"
        if quote:
            lines.append(f"> “{quote}” — {page_label}" if rich else f"“{quote}” — {page_label}")
            if comment:
                lines.extend(comment.splitlines() if rich else [f"  └ {c}" for c in comment.splitlines()])
        else:
            label = _ANNOT_KIND_LABELS.get(kind, "메모")
            body = comment.splitlines()
            lines.append(f"- {page_label} · {label}: {body[0]}" if rich else f"{page_label} · {label}: {body[0]}")
            lines.extend(body[1:] if rich else [f"  {c}" for c in body[1:]])
        lines.append("")
    return "\n".join(lines).rstrip() + "\n"


def convert_and_export_notes(paper: Dict[str, Any], notes: str, format_type: str,
                             annotations: Optional[List[Dict[str, Any]]] = None) -> tuple[str, bytes]:
    """
    Main dispatcher. Returns (filename, file_bytes).

    annotations 를 주면(주석 모음 포함) 메모 뒤에 '주석 모음' 절을 붙인다. 없거나 비면 출력은 기존과 같다.
    """
    fmt = format_type.lower().strip()
    filename = build_export_filename(paper, fmt)
    section = build_annotation_section(annotations, "hwpx" if fmt == "hwp" else fmt)
    if section:
        notes = f"{(notes or '').rstrip()}\n\n{section}" if (notes or "").strip() else section

    if fmt == "txt":
        data = generate_notes_txt(paper, notes)
    elif fmt == "md":
        data = generate_notes_md(paper, notes)
    elif fmt == "docx":
        data = generate_notes_docx(paper, notes)
    elif fmt in ("hwpx", "hwp"):
        data = generate_notes_hwpx(paper, notes)
    else:
        raise ValueError(f"지원하지 않는 문서 포맷입니다: {format_type}")

    return filename, data
