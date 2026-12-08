"""
Paperdana Paper Service
Encapsulates paper bibliographic transformations, citation generation, and note exports.
"""
import json
import re
from typing import Dict, Any, Optional
from backend.journal_normalizer import normalize_volume_issue
from backend.database import get_paper_by_id, get_all_settings, atomic_toggle_paper_marker
from backend.notes_exporter import convert_and_export_notes

def build_paper_citations(paper: Dict[str, Any], format: Optional[str] = None) -> Dict[str, Any]:
    """
    Builds structured citations for a paper:
    1. KCI Korean standard
    2. APA 7th edition
    3. BibTeX (with Korean surname/name preservation)
    4. Active library standard preset / custom format
    """
    title = paper.get("title") or "제목 미상"
    authors = paper.get("authors") or "저자 미상"
    year = paper.get("year") or "연도 미상"
    journal = paper.get("journal") or ""
    vol = paper.get("volume") or ""
    issue = paper.get("issue") or ""
    pages = paper.get("pages") or ""
    doi = paper.get("doi") or ""
    norm = normalize_volume_issue(vol, issue, threshold=7)

    # 1. KCI 국문 표준 형식

    # 예: 홍길동, 김철수 (2024). 논문 제목. 학술지명, 22(6), 115-126. (통권: 학술지명, 44, 115-126.)
    raw_dtype = (paper.get("doc_type") or "").strip().lower()
    is_book = raw_dtype in ("book", "monograph")
    is_book_chapter = raw_dtype == "book_chapter"
    extra = {}
    if paper.get("extra_meta"):
        try:
            extra = json.loads(paper["extra_meta"]) if isinstance(paper["extra_meta"], str) else (paper["extra_meta"] or {})
        except Exception:
            extra = {}
    translator = str(extra.get("translator") or "").strip()
    city = str(extra.get("publish_city") or "").strip()
    publisher = str(paper.get("publisher") or "").strip()
    pub_str = f"{city}: {publisher}" if (city and publisher) else (publisher or city)
    if is_book:
        # 1. KCI 국문 인문학 단행본 표준 형식 (Plan 2 / 261011)
        author_clause = f"{authors} 저, {translator} 역" if translator else authors
        kci_parts = [f"{author_clause}, 『{title}』"]
        if pub_str:
            kci_parts.append(pub_str)
        if year and year != "연도 미상":
            kci_parts.append(f"{year}.")
        else:
            kci_parts[-1] += "."
        kci_citation = ", ".join(kci_parts)

        # 2. APA 7th 단행본 형식
        if translator:
            apa_citation = f"{authors} ({year}). {title} (T. {translator}, Trans.). {pub_str}."
        else:
            apa_citation = f"{authors} ({year}). {title}. {pub_str}."
    elif is_book_chapter:
        # 단행본 내 논문(book_chapter): journal 필드에 수록 도서명을 보관
        kci_parts = [f"{authors} ({year}). {title}."]
        if journal:
            b_part = f"『{journal}』"
            if translator:
                b_part += f" ({translator} 역)"
            if pub_str:
                b_part += f", {pub_str}"
            if pages:
                b_part += f", {pages}."
            else:
                b_part += "."
            kci_parts.append(b_part)
        kci_citation = " ".join(kci_parts)
        apa_parts = [f"{authors} ({year}). {title}."]
        if journal:
            apa_b = f"In {journal}"
            if pages:
                apa_b += f" (pp. {pages})"
            apa_b += f". {pub_str}." if pub_str else "."
            apa_parts.append(apa_b)
        apa_citation = " ".join(apa_parts)
    else:
        kci_parts = [f"{authors} ({year}). {title}."]
        if journal:
            j_part = journal
            if norm["paren"]:
                j_part += f", {norm['paren']}"
            if pages:
                j_part += f", {pages}."
            else:
                j_part += "."
            kci_parts.append(j_part)
        if doi:
            kci_parts.append(f"DOI: {doi}")
        kci_citation = " ".join(kci_parts)
        apa_parts = [f"{authors} ({year}). {title}."]
        if journal:
            j_part = journal
            if norm["paren"]:
                j_part += f", {norm['paren']}"
            if pages:
                j_part += f", {pages}."
            else:
                j_part += "."
            apa_parts.append(j_part)
        if doi:
            apa_parts.append(f"https://doi.org/{doi}")
        apa_citation = " ".join(apa_parts)

    # 3. BibTeX 형식 (DOM-06: Korean author name spacing preservation)

    def _esc_bib(val: Any) -> str:
        r"""M-12: BibTeX 특수문자를 안전하게 이스케이프한다.
        백슬래시(\)를 가장 먼저 치환하고, 그룹({}), 주석(%), 수식($), 앰퍼샌드(&), 언더스코어(_) 등을 안전하게 처리한다.
        """
        text = str(val or "")
        if not text:
            return ""

        # 1) 백슬래시 먼저 치환하여 이중 이스케이프 방지
        text = text.replace("\\", "\\textbackslash{}")

        # 2) 나머지 특수문자
        replacements = [
            ("{", "\\{"),
            ("}", "\\}"),
            ("&", "\\&"),
            ("%", "\\%"),
            ("$", "\\$"),
            ("#", "\\#"),
            ("_", "\\_"),
            ("~", "\\textasciitilde{}"),
            ("^", "\\textasciicircum{}"),
            ("@", "\\@{}"),
        ]
        for char, esc in replacements:
            text = text.replace(char, esc)

        # 3) 따옴표 및 줄바꿈 공백화
        text = text.replace('"', "''")
        text = text.replace("\r\n", " ").replace("\n", " ").replace("\r", " ")
        return text.strip()
    first_author_token = (re.split(r'[;；,]', authors)[0].strip() if authors else "")
    if any('\uac00' <= c <= '\ud7a3' for c in first_author_token):
        first_author_clean = re.sub(r'[^a-zA-Z0-9가-힣]', '', first_author_token).lower() or "paper"
    else:
        author_tokens = first_author_token.split()
        first_author = author_tokens[-1] if author_tokens else "paper"
        first_author_clean = re.sub(r'[^a-zA-Z0-9가-힣]', '', first_author).lower() or "paper"
    year_clean = re.sub(r'[^a-zA-Z0-9가-힣_-]', '', str(year or "")) or "unknown"
    bib_key = f"{first_author_clean}{year_clean}"
    doc_type_bibtex_map = {
        "journal": "article",
        "article": "article",
        "conference": "inproceedings",
        "thesis": "phdthesis",
        "report": "techreport",
        "book": "book",
        "book_chapter": "incollection",
        "monograph": "book",
        "other": "misc",
        "": "misc"
    }
    bib_type = doc_type_bibtex_map.get(raw_dtype, "misc")
    author_parts = re.split(r'[;；]', authors) if (';' in authors or '；' in authors) else authors.split(',')
    bib_authors = ' and '.join([_esc_bib(a.strip()) for a in author_parts if a.strip()]) or _esc_bib("저자 미상")
    bibtex_lines = [
        f"@{bib_type}{{{bib_key},",
        f"  title = {{{_esc_bib(title)}}},",
        f"  author = {{{bib_authors}}},",
        f"  year = {{{_esc_bib(year)}}},"
    ]
    if journal:
        if is_book_chapter:
            bibtex_lines.append(f"  booktitle = {{{_esc_bib(journal)}}},")
        elif is_book:
            bibtex_lines.append(f"  series = {{{_esc_bib(journal)}}},")
        else:
            bibtex_lines.append(f"  journal = {{{_esc_bib(journal)}}},")
    if norm["vol"] and norm["issue"]:
        bibtex_lines.append(f"  volume = {{{_esc_bib(norm['vol'])}}},")
        bibtex_lines.append(f"  number = {{{_esc_bib(norm['issue'])}}},")
    elif norm["vol"]:
        bibtex_lines.append(f"  volume = {{{_esc_bib(norm['vol'])}}},")
    elif norm["issue"]:
        bibtex_lines.append(f"  number = {{{_esc_bib(norm['issue'])}}},")
    elif norm["short"]:
        bibtex_lines.append(f"  volume = {{{_esc_bib(norm['short'])}}},")
    if pages:
        bibtex_lines.append(f"  pages = {{{_esc_bib(pages.replace('-', '--'))}}},")
    if is_book or is_book_chapter:
        if publisher:
            bibtex_lines.append(f"  publisher = {{{_esc_bib(publisher)}}},")
        if city:
            bibtex_lines.append(f"  address = {{{_esc_bib(city)}}},")
        isbn_val = paper.get("isbn") or ""
        if isbn_val:
            bibtex_lines.append(f"  isbn = {{{_esc_bib(isbn_val)}}},")
    if doi:
        bibtex_lines.append(f"  doi = {{{_esc_bib(doi)}}},")
    bibtex_lines.append("}")
    bibtex_citation = "\n".join(bibtex_lines)

    # 4. 서재 활성 표준 인용 형식 (사용자 정의 또는 프리셋)
    from backend.citation_engine import render_citation_template, DEFAULT_CITATION_PRESETS
    settings = get_all_settings()
    active_fmt_id = format or settings.get("active_citation_format", "preset_default")
    if active_fmt_id == "preset_kci":
        active_fmt_id = "preset_default"
    custom_fmts = settings.get("custom_citation_formats", [])
    active_template = "{저자}, 「{제목}」, 『{학술지}』 {권호_단축}, {발행처}, {연도}"
    active_fmt_name = "기본"
    all_formats = DEFAULT_CITATION_PRESETS + (custom_fmts if isinstance(custom_fmts, list) else [])
    for fmt in all_formats:
        if isinstance(fmt, dict) and fmt.get("id") == active_fmt_id:
            active_template = fmt.get("template", active_template)
            active_fmt_name = fmt.get("name", active_fmt_name)
            break
    standard_citation = render_citation_template(paper, active_template)
    return {
        "kci": kci_citation,
        "apa": apa_citation,
        "bibtex": bibtex_citation,
        "standard": standard_citation,
        "format_id": active_fmt_id,
        "format_name": active_fmt_name
    }

def toggle_marker(paper_id: int, marker: str, explicit_value: Optional[int] = None) -> int:
    """Toggles a marker atomically on a paper."""
    return atomic_toggle_paper_marker(paper_id, marker, explicit_value)

def export_paper_notes(paper_id: int, format_type: str) -> tuple[str, bytes]:
    """Retrieves paper and exports its notes in the requested format."""
    paper = get_paper_by_id(paper_id)
    if not paper:
        raise ValueError("Paper not found")
    notes = paper.get("notes") or ""  # M-13: extra_meta가 아닌 실제 notes 본문 추출
    return convert_and_export_notes(paper, notes, format_type)
