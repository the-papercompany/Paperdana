"""
Paperdana Bibliographic Service
Handles RIS, BibTeX, and Spreadsheet (CSV/Excel) import/export, parsing,
field normalization, Dry-Run diff verification, and atomic database synchronization.
Fully compliant with docs/plan/261009-future_guidelines_sheet_sync_and_endnote_zotero_compat.md.
"""

import csv
import io
import json
import logging
import re
import uuid
from typing import Dict, Any, List, Optional, Tuple, Set

logger = logging.getLogger("paperdana.biblio_service")

from backend.config import get_active_library_id
from backend.db.connection import db_session
from backend.db.paper_repo import (
    get_paper_by_id, list_papers, update_paper_metadata,
    upsert_paper, ALLOWED_PAPER_COLUMNS, clean_year_value
)
from backend.journal_normalizer import normalize_volume_issue, clean_month_value
from backend.language_normalizer import normalize_language
from backend.excel_sync import parse_excel_to_tables
from backend.services.biblio_schema import (
    COMPARE_FIELDS,
    SHEET_HEADER_MAP,
    normalize_field_for_compare,
)


# ==============================================================================
# 1. RIS & BibTeX Serializers (Export)
# ==============================================================================

def _esc_bib(val: Any) -> str:
    """Escapes BibTeX special characters safely."""
    text = str(val or "")
    if not text:
        return ""
    text = text.replace("\\", "\\textbackslash{}")
    replacements = [
        ("{", "\\{"), ("}", "\\}"), ("&", "\\&"), ("%", "\\%"),
        ("$", "\\$"), ("#", "\\#"), ("_", "\\_"), ("~", "\\textasciitilde{}"),
        ("^", "\\textasciicircum{}"), ("@", "\\@{}")
    ]
    for char, esc in replacements:
        text = text.replace(char, esc)
    text = text.replace('"', "''")
    text = text.replace("\r\n", " ").replace("\n", " ").replace("\r", " ")
    return text.strip()


def export_papers_to_ris(
    papers: List[Dict[str, Any]],
    include_notes: bool = False,
    library_id: Optional[str] = None,
) -> str:
    """
    Exports a list of paper records into standard RIS (Research Information Systems) format
    compatible with EndNote, Zotero, Mendeley, and Paperlib.
    """
    lines: List[str] = []
    resolved_lib_id = library_id if library_id is not None else (get_active_library_id() or "")
    
    doc_type_ris_map = {
        "journal": "JOUR",
        "article": "JOUR",
        "book": "BOOK",
        "monograph": "BOOK",
        "book_chapter": "CHAP",
        "thesis": "THES",
        "conference": "CONF",
        "report": "RPRT",
        "misc": "GEN",
        "other": "GEN",
        "": "JOUR"
    }

    for p in papers:
        raw_type = (p.get("doc_type") or "").strip().lower()
        ris_type = doc_type_ris_map.get(raw_type, "JOUR")
        lines.append(f"TY  - {ris_type}")

        title = p.get("title") or p.get("filename") or ""
        if title:
            lines.append(f"TI  - {str(title).strip()}")

        subtitle = p.get("subtitle") or ""
        if subtitle:
            lines.append(f"T2  - {str(subtitle).strip()}")

        # Authors: RIS standard requires each author on a separate AU line
        authors_raw = p.get("authors") or ""
        if authors_raw:
            # Authors can be semicolon- or comma-separated
            delim = ";" if ";" in authors_raw else ","
            for a in authors_raw.split(delim):
                a_clean = a.strip()
                if a_clean:
                    lines.append(f"AU  - {a_clean}")

        year = p.get("year") or ""
        if year:
            lines.append(f"PY  - {str(year).strip()}")

        month = p.get("month") or ""
        if month:
            lines.append(f"M1  - {str(month).strip()}")

        journal = p.get("journal") or ""
        if journal:
            lines.append(f"JO  - {str(journal).strip()}")
            lines.append(f"JF  - {str(journal).strip()}")

        vol = p.get("volume") or ""
        if vol:
            lines.append(f"VL  - {str(vol).strip()}")

        issue = p.get("issue") or ""
        if issue:
            lines.append(f"IS  - {str(issue).strip()}")

        pages = p.get("pages") or ""
        if pages:
            parts = re.split(r'[-–—~]+', str(pages).strip())
            if len(parts) >= 2:
                lines.append(f"SP  - {parts[0].strip()}")
                lines.append(f"EP  - {parts[1].strip()}")
            else:
                lines.append(f"SP  - {str(pages).strip()}")

        publisher = p.get("publisher") or ""
        if publisher:
            lines.append(f"PB  - {str(publisher).strip()}")

        doi = p.get("doi") or ""
        if doi:
            lines.append(f"DO  - {str(doi).strip()}")

        url = p.get("url") or ""
        if url:
            lines.append(f"UR  - {str(url).strip()}")

        isbn = p.get("isbn") or ""
        issn = p.get("issn") or ""
        if isbn:
            lines.append(f"SN  - {str(isbn).strip()}")
        elif issn:
            lines.append(f"SN  - {str(issn).strip()}")

        # [언어 감사] RIS 표준 LA 태그. 종전에는 내보내기에서 언어가 통째로
        # 누락되어 EndNote/Zotero 왕복 시 언어가 사라졌다.
        language = normalize_language(p.get("language"))
        if language:
            lines.append(f"LA  - {language}")

        abstract = p.get("abstract") or ""
        if abstract:
            lines.append(f"AB  - {str(abstract).strip()}")

        keywords = p.get("keywords") or ""
        if keywords:
            kw_delim = ";" if ";" in keywords else ","
            for kw in keywords.split(kw_delim):
                kw_clean = kw.strip()
                if kw_clean:
                    lines.append(f"KW  - {kw_clean}")

        # Paperdana custom extension fields in standard user tags
        paper_id = p.get("id")
        if paper_id:
            lines.append(f"C1  - {paper_id}")  # Paperdana ID in custom tag C1 (legacy compat)
        paper_uid = str(p.get("uid") or "").strip()
        if paper_uid:
            lines.append(f"C2  - PD_UID:{paper_uid}")
        if resolved_lib_id:
            lines.append(f"C3  - PD_LIB:{resolved_lib_id}")

        notes = p.get("notes") or ""
        if include_notes and notes:
            # Flatten notes to single-line or RIS note tag
            notes_clean = str(notes).replace("\r\n", " ").replace("\n", " ").strip()
            if notes_clean:
                lines.append(f"N1  - {notes_clean}")

        lines.append("ER  - ")
        lines.append("")

    return "\n".join(lines)


def export_papers_to_bibtex(
    papers: List[Dict[str, Any]],
    include_notes: bool = False,
    library_id: Optional[str] = None,
) -> str:
    """
    Exports a list of paper records into genuine BibTeX format.
    """
    entries: List[str] = []
    resolved_lib_id = library_id if library_id is not None else (get_active_library_id() or "")

    doc_type_bib_map = {
        "journal": "article",
        "article": "article",
        "conference": "inproceedings",
        "thesis": "phdthesis",
        "report": "techreport",
        "book": "book",
        "monograph": "book",
        "book_chapter": "incollection",
        "other": "misc",
        "": "article"
    }

    for p in papers:
        raw_type = (p.get("doc_type") or "").strip().lower()
        bib_type = doc_type_bib_map.get(raw_type, "article")

        title = p.get("title") or p.get("filename") or "Untitled"
        authors = p.get("authors") or "Unknown"
        year = p.get("year") or ""

        first_author_token = (authors.split(";")[0].split(",")[0].strip() if authors else "")
        if any('\uac00' <= c <= '\ud7a3' for c in first_author_token):
            first_author_clean = re.sub(r'[^a-zA-Z0-9가-힣]', '', first_author_token).lower() or "paper"
        else:
            tokens = first_author_token.split()
            first_author = tokens[-1] if tokens else "paper"
            first_author_clean = re.sub(r'[^a-zA-Z0-9가-힣]', '', first_author).lower() or "paper"

        year_clean = re.sub(r'[^a-zA-Z0-9가-힣_-]', '', str(year or "")) or "unknown"
        p_id = p.get("id") or ""
        bib_key = f"{first_author_clean}{year_clean}_{p_id}" if p_id else f"{first_author_clean}{year_clean}"

        # BibTeX author format: separate with ' and '
        author_list = []
        author_delim = ";" if ";" in authors else ","
        for a in authors.split(author_delim):
            a_clean = a.strip()
            if a_clean:
                author_list.append(_esc_bib(a_clean))
        bib_authors = " and ".join(author_list) or _esc_bib("저자 미상")

        lines = [
            f"@{bib_type}{{{bib_key},",
            f"  title = {{{_esc_bib(title)}}},",
            f"  author = {{{bib_authors}}},",
        ]

        is_book = raw_type in ("book", "monograph")
        is_book_chapter = raw_type == "book_chapter"
        extra = {}
        if p.get("extra_meta"):
            try:
                extra = json.loads(p["extra_meta"]) if isinstance(p["extra_meta"], str) else (p["extra_meta"] or {})
            except Exception:
                extra = {}

        if year:
            lines.append(f"  year = {{{_esc_bib(year)}}},")
        if p.get("month"):
            lines.append(f"  month = {{{_esc_bib(p['month'])}}},")
        if p.get("journal"):
            if is_book_chapter:
                lines.append(f"  booktitle = {{{_esc_bib(p['journal'])}}},")
            elif is_book:
                lines.append(f"  series = {{{_esc_bib(p['journal'])}}},")
            else:
                lines.append(f"  journal = {{{_esc_bib(p['journal'])}}},")

        norm = normalize_volume_issue(p.get("volume"), p.get("issue"), threshold=7)
        if norm.get("vol"):
            lines.append(f"  volume = {{{_esc_bib(norm['vol'])}}},")
        if norm.get("issue"):
            lines.append(f"  number = {{{_esc_bib(norm['issue'])}}},")
        elif not norm.get("vol") and norm.get("short"):
            lines.append(f"  volume = {{{_esc_bib(norm['short'])}}},")

        if p.get("pages"):
            pages_val = str(p["pages"]).replace("-", "--")
            lines.append(f"  pages = {{{_esc_bib(pages_val)}}},")
        if p.get("publisher"):
            lines.append(f"  publisher = {{{_esc_bib(p['publisher'])}}},")
        city = str(extra.get("publish_city") or "").strip() if (is_book or is_book_chapter) else ""
        if city:
            lines.append(f"  address = {{{_esc_bib(city)}}},")
        if p.get("doi"):
            lines.append(f"  doi = {{{_esc_bib(p['doi'])}}},")
        if p.get("url"):
            lines.append(f"  url = {{{_esc_bib(p['url'])}}},")
        if p.get("isbn"):
            lines.append(f"  isbn = {{{_esc_bib(p['isbn'])}}},")
        if p.get("issn"):
            lines.append(f"  issn = {{{_esc_bib(p['issn'])}}},")
        # [언어 감사] BibTeX 는 표준 language 필드를 지원한다.
        _bib_lang = normalize_language(p.get("language"))
        if _bib_lang:
            lines.append(f"  language = {{{_esc_bib(_bib_lang)}}},")
        if p.get("abstract"):
            lines.append(f"  abstract = {{{_esc_bib(p['abstract'])}}},")
        if p.get("keywords"):
            lines.append(f"  keywords = {{{_esc_bib(p['keywords'])}}},")
        if include_notes and p.get("notes"):
            notes_clean = str(p["notes"]).replace("\r\n", " ").replace("\n", " ").strip()
            if notes_clean:
                lines.append(f"  annote = {{{_esc_bib(notes_clean)}}},")

        if p.get("id"):
            lines.append(f"  note = {{Paperdana ID: {p['id']}}},")
        paper_uid = str(p.get("uid") or "").strip()
        if paper_uid:
            lines.append(f"  paperdana_uid = {{{_esc_bib(paper_uid)}}},")
        if resolved_lib_id:
            lines.append(f"  paperdana_library = {{{_esc_bib(resolved_lib_id)}}},")

        lines.append("}")
        entries.append("\n".join(lines))

    return "\n\n".join(entries)


# ==============================================================================
# 2. RIS & BibTeX Parsers (Import)
# ==============================================================================

def parse_ris_content(ris_text: str) -> List[Dict[str, Any]]:
    """
    Parses RIS format text into normalized Paperdana paper dictionaries.
    Handles multi-line tags, duplicate tags (AU, KW), and EndNote/Zotero variations.
    """
    records: List[Dict[str, Any]] = []
    current_rec: Dict[str, Any] = {}
    authors_list: List[str] = []
    keywords_list: List[str] = []
    start_page: str = ""
    end_page: str = ""
    t2_candidate: str = ""
    last_tag: Optional[str] = None

    ris_type_map = {
        "JOUR": "journal",
        "BOOK": "book",
        "CHAP": "book_chapter",
        "THES": "thesis",
        "CONF": "conference",
        "RPRT": "report",
        "GEN": "other"
    }

    tag_regex = re.compile(r'^([A-Z0-9]{2})\s*-\s*(.*)$')

    for raw_line in ris_text.splitlines():
        line = raw_line.strip()
        if not line:
            continue

        match = tag_regex.match(line)
        if match:
            tag = match.group(1).upper()
            val = match.group(2).strip()
            last_tag = tag

            if tag == "TY":
                # Start new record
                current_rec = {"doc_type": ris_type_map.get(val, "journal")}
                authors_list = []
                keywords_list = []
                start_page = ""
                end_page = ""
                t2_candidate = ""
            elif tag in ("TI", "T1"):
                current_rec["title"] = val
            elif tag == "T2":
                # Standard RIS uses T2 for Secondary Title (journal/book title), while Paperdana exported subtitle in T2.
                # Defer decision until ER: if JO/JF already filled journal, T2 is subtitle; otherwise journal for articles/chapters.
                t2_candidate = val
            elif tag == "T3":
                current_rec["subtitle"] = val
            elif tag in ("AU", "A1", "A2"):
                if val:
                    authors_list.append(val)
            elif tag in ("PY", "Y1"):
                # Clean year: accept 4-digit years including pre-1900 humanities works (1000-2999)
                y_match = re.search(r'\b([12]\d{3})\b', val)
                current_rec["year"] = y_match.group(1) if y_match else val[:4]
            elif tag == "M1":
                current_rec["month"] = val
            elif tag in ("JO", "JF", "JA", "J1", "J2"):
                if "journal" not in current_rec:
                    current_rec["journal"] = val
            elif tag == "VL":
                current_rec["volume"] = val
            elif tag == "IS":
                current_rec["issue"] = val
            elif tag == "SP":
                start_page = val
            elif tag == "EP":
                end_page = val
            elif tag == "PB":
                current_rec["publisher"] = val
            elif tag == "DO":
                current_rec["doi"] = val.replace("http://dx.doi.org/", "").replace("https://doi.org/", "").strip()
            elif tag == "UR":
                current_rec["url"] = val
            elif tag == "SN":
                clean_sn = val.replace("-", "").strip()
                if len(clean_sn) in (10, 13) and clean_sn.isdigit():
                    current_rec["isbn"] = val
                else:
                    current_rec["issn"] = val
            elif tag in ("AB", "N2"):
                current_rec["abstract"] = val
            elif tag == "KW":
                if val:
                    keywords_list.append(val)
            elif tag == "LA":
                # [언어 감사] RIS 언어 태그 수신.
                current_rec["language"] = normalize_language(val)
            elif tag == "C1":
                # Paperdana ID (supports PD_ID:123 or legacy integer)
                if val.startswith("PD_ID:") and val[6:].strip().isdigit():
                    current_rec["id"] = int(val[6:].strip())
                elif val.isdigit():
                    current_rec["id"] = int(val)
            elif tag == "C2":
                if val.startswith("PD_UID:"):
                    uid_val = val[7:].strip()
                    if uid_val:
                        current_rec["uid"] = uid_val
            elif tag == "C3":
                if val.startswith("PD_LIB:"):
                    lib_val = val[7:].strip()
                    if lib_val:
                        current_rec["source_library_id"] = lib_val
            elif tag == "N1":
                current_rec["notes"] = val
            elif tag == "ER":
                # End of record
                if t2_candidate:
                    if not current_rec.get("journal") and current_rec.get("doc_type") in ("journal", "book_chapter", "conference"):
                        current_rec["journal"] = t2_candidate
                    elif not current_rec.get("subtitle"):
                        current_rec["subtitle"] = t2_candidate
                if authors_list:
                    current_rec["authors"] = "; ".join(authors_list)
                if keywords_list:
                    current_rec["keywords"] = ", ".join(keywords_list)
                if start_page and end_page:
                    current_rec["pages"] = f"{start_page}-{end_page}"
                elif start_page:
                    current_rec["pages"] = start_page

                if current_rec.get("title") or current_rec.get("doi"):
                    records.append(current_rec)
                current_rec = {}
                authors_list = []
                keywords_list = []
                start_page = ""
                end_page = ""
                t2_candidate = ""
                last_tag = None
        else:
            # Multi-line continuation
            if last_tag in ("AB", "N2") and "abstract" in current_rec:
                current_rec["abstract"] += " " + line
            elif last_tag == "N1" and "notes" in current_rec:
                current_rec["notes"] += " " + line
            elif last_tag in ("TI", "T1") and "title" in current_rec:
                current_rec["title"] += " " + line

    # Flush unclosed record if any
    if current_rec and (current_rec.get("title") or current_rec.get("doi")):
        if t2_candidate:
            if not current_rec.get("journal") and current_rec.get("doc_type") in ("journal", "book_chapter", "conference"):
                current_rec["journal"] = t2_candidate
            elif not current_rec.get("subtitle"):
                current_rec["subtitle"] = t2_candidate
        if authors_list:
            current_rec["authors"] = "; ".join(authors_list)
        if keywords_list:
            current_rec["keywords"] = ", ".join(keywords_list)
        if start_page and end_page:
            current_rec["pages"] = f"{start_page}-{end_page}"
        elif start_page:
            current_rec["pages"] = start_page
        records.append(current_rec)

    return records


def parse_bibtex_content(bib_text: str) -> List[Dict[str, Any]]:
    """
    Parses BibTeX text into a list of normalized Paperdana paper dictionaries.
    Supports balanced brace fields, string values, and standard LaTeX escapes.
    """
    records: List[Dict[str, Any]] = []

    type_map = {
        "article": "journal",
        "book": "book",
        "inbook": "book_chapter",
        "incollection": "book_chapter",
        "inproceedings": "conference",
        "conference": "conference",
        "phdthesis": "thesis",
        "mastersthesis": "thesis",
        "techreport": "report",
        "misc": "other"
    }

    def _unescape_bib(s: str) -> str:
        s = s.strip()
        replacements = [
            (r'\&', '&'), (r'\%', '%'), (r'\$', '$'), (r'\#', '#'),
            (r'\_', '_'), (r'\{', '{'), (r'\}', '}'),
            (r'\textasciitilde{}', '~'),
            (r'\textasciicircum{}', '^'),
            (r'\@{}', '@'),
            (r'\textbackslash{}', '\\'),
            ("''", '"'), ('``', '"')
        ]
        for src, dst in replacements:
            s = s.replace(src, dst)
        return s.strip()

    # Regex to find @type{key, ...} entries
    entry_pattern = re.compile(r'@([a-zA-Z]+)\s*\{\s*([^,]+),', re.IGNORECASE)
    
    pos = 0
    length = len(bib_text)

    while pos < length:
        match = entry_pattern.search(bib_text, pos)
        if not match:
            break

        raw_type = match.group(1).lower()
        if raw_type in ("comment", "string", "preamble"):
            pos = match.end()
            continue

        doc_type = type_map.get(raw_type, "journal")

        # Find the matching closing brace for this entry
        brace_depth = 1
        i = match.end()
        body_start = i
        while i < length and brace_depth > 0:
            char = bib_text[i]
            if char == '{':
                brace_depth += 1
            elif char == '}':
                brace_depth -= 1
            i += 1

        body_end = i - 1 if brace_depth == 0 else i
        body = bib_text[body_start:body_end]
        pos = i

        # Parse key = value pairs inside the body
        rec: Dict[str, Any] = {"doc_type": doc_type}

        # Tokenize fields: name = {val} or "val" or val
        field_pattern = re.compile(r'([a-zA-Z_-]+)\s*=\s*', re.DOTALL)
        field_matches = list(field_pattern.finditer(body))

        for f_idx, fm in enumerate(field_matches):
            f_name = fm.group(1).lower()
            val_start = fm.end()
            # Determine end of value: up to next field match or end of body
            if f_idx + 1 < len(field_matches):
                val_raw_block = body[val_start:field_matches[f_idx+1].start()].strip()
            else:
                val_raw_block = body[val_start:].strip()

            # Clean trailing comma
            if val_raw_block.endswith(','):
                val_raw_block = val_raw_block[:-1].strip()

            # Extract value from braces or quotes
            if val_raw_block.startswith('{') and val_raw_block.endswith('}'):
                val = val_raw_block[1:-1]
            elif val_raw_block.startswith('"') and val_raw_block.endswith('"'):
                val = val_raw_block[1:-1]
            else:
                val = val_raw_block

            val = _unescape_bib(val)

            if f_name == "title":
                rec["title"] = val
            elif f_name == "subtitle":
                rec["subtitle"] = val
            elif f_name == "author":
                # Convert ' and ' to ';'
                authors_split = [a.strip() for a in val.split(" and ") if a.strip()]
                rec["authors"] = "; ".join(authors_split)
            elif f_name == "year":
                y_match = re.search(r'\b([12]\d{3})\b', val)
                rec["year"] = y_match.group(1) if y_match else val[:4]
            elif f_name == "month":
                rec["month"] = val
            elif f_name in ("journal", "booktitle"):
                rec["journal"] = val
            elif f_name == "series":
                if not rec.get("journal"):
                    rec["journal"] = val
            elif f_name == "volume":
                rec["volume"] = val
            elif f_name in ("number", "issue"):
                rec["issue"] = val
            elif f_name == "pages":
                rec["pages"] = val.replace("--", "-")
            elif f_name == "publisher":
                rec["publisher"] = val
            elif f_name == "address":
                if val:
                    rec["publish_city"] = val
            elif f_name == "doi":
                rec["doi"] = val.replace("http://dx.doi.org/", "").replace("https://doi.org/", "").strip()
            elif f_name == "url":
                rec["url"] = val
            elif f_name == "isbn":
                rec["isbn"] = val
            elif f_name == "issn":
                rec["issn"] = val
            elif f_name == "abstract":
                rec["abstract"] = val
            elif f_name == "keywords":
                rec["keywords"] = val
            elif f_name == "language":
                # [언어 감사] BibTeX language 필드 수신.
                rec["language"] = normalize_language(val)
            elif f_name == "annote":
                if val:
                    rec["notes"] = val
            elif f_name == "paperdana_uid":
                if val:
                    rec["uid"] = val
            elif f_name == "paperdana_library":
                if val:
                    rec["source_library_id"] = val
            elif f_name == "note":
                # Check for Paperdana ID: 123
                id_match = re.search(r'Paperdana ID:\s*(\d+)', val, re.IGNORECASE)
                if id_match:
                    rec["id"] = int(id_match.group(1))
                elif not rec.get("notes"):
                    rec["notes"] = val

        if rec.get("title") or rec.get("doi"):
            records.append(rec)

    return records


# ==============================================================================
# 3. Spreadsheet (CSV / Excel) Parser (SSOT aliases from biblio_schema)
# ==============================================================================


def parse_sheet_bytes(file_bytes: bytes, filename: str) -> List[Dict[str, Any]]:
    """
    Parses an uploaded spreadsheet (CSV or XLSX) into normalized Paperdana dictionaries.
    Uses zero external dependencies.
    """
    fname_lower = filename.lower()
    records: List[Dict[str, Any]] = []

    if fname_lower.endswith(".csv"):
        # Decode CSV with UTF-8 BOM tolerance
        text = file_bytes.decode("utf-8-sig", errors="replace")
        reader = csv.reader(io.StringIO(text))
        rows = list(reader)
        if not rows:
            return []

        headers = [re.sub(r'[\s_]+', '_', h.strip().lower()) for h in rows[0]]
        for row in rows[1:]:
            if not any(row):
                continue
            rec: Dict[str, Any] = {}
            for idx, h in enumerate(headers):
                if idx < len(row):
                    val = row[idx].strip()
                    # Strip spreadsheet formula escape prefix (')
                    if val.startswith("'"):
                        val = val[1:]
                    mapped_field = SHEET_HEADER_MAP.get(h)
                    if mapped_field and val:
                        rec[mapped_field] = val
            if rec.get("title") or rec.get("id") or rec.get("doi"):
                records.append(rec)

    elif fname_lower.endswith(".xlsx"):
        tables = parse_excel_to_tables(file_bytes)
        if not tables:
            return []
        
        # Take the first sheet (or 'Paper_Records' if present)
        target_sheet = "Paper_Records" if "Paper_Records" in tables else next(iter(tables.keys()))
        sheet_rows = tables[target_sheet]

        for r in sheet_rows:
            rec = {}
            for col, val in r.items():
                if val is None or val == "":
                    continue
                h_norm = re.sub(r'[\s_]+', '_', str(col).strip().lower())
                mapped_field = SHEET_HEADER_MAP.get(h_norm)
                if mapped_field:
                    val_str = str(val).strip()
                    if val_str.startswith("'"):
                        val_str = val_str[1:]
                    rec[mapped_field] = val_str
            if rec.get("title") or rec.get("id") or rec.get("doi"):
                records.append(rec)

    return records


# ==============================================================================
# 4. Dry-Run Verification & Atomic Commit Engine
# ==============================================================================


def _clean_str(val: Any) -> str:
    return str(val or "").strip()


def _norm_key_text(val: Any) -> str:
    return re.sub(r'[\s\W_]+', '', _clean_str(val).lower())


def _is_legacy_pk_candidate_plausible(rec: Dict[str, Any], candidate: Dict[str, Any]) -> bool:
    """
    Safety guard for legacy import files that carry an integer `id` without `source_library_id`:
    prevents blind PK overwrite when the incoming record is clearly a completely different paper
    from another library (different UID, or completely disjoint title, author, and DOI).
    """
    rec_uid = _clean_str(rec.get("uid"))
    cand_uid = _clean_str(candidate.get("uid"))
    if rec_uid and cand_uid and rec_uid != cand_uid:
        return False

    rec_hash = _clean_str(rec.get("file_hash")).lower()
    cand_hash = _clean_str(candidate.get("file_hash")).lower()
    if rec_hash and cand_hash and rec_hash == cand_hash:
        return True

    rec_doi = normalize_field_for_compare("doi", rec.get("doi")).lower()
    cand_doi = normalize_field_for_compare("doi", candidate.get("doi")).lower()
    if rec_doi and cand_doi:
        return rec_doi == cand_doi

    rec_title_raw = _clean_str(rec.get("title"))
    cand_title_raw = _clean_str(candidate.get("title"))
    if not rec_title_raw or not cand_title_raw:
        return True

    rec_title_norm = _norm_key_text(rec_title_raw)
    cand_title_norm = _norm_key_text(cand_title_raw)
    if rec_title_norm == cand_title_norm:
        return True
    if rec_title_norm in cand_title_norm or cand_title_norm in rec_title_norm:
        return True

    rec_authors = _clean_str(rec.get("authors"))
    cand_authors = _clean_str(candidate.get("authors"))
    if rec_authors and cand_authors:
        r_fa = _norm_key_text(rec_authors.split(";")[0].split(",")[0])
        c_fa = _norm_key_text(cand_authors.split(";")[0].split(",")[0])
        if r_fa and c_fa and r_fa == c_fa:
            return True

    # Token overlap fallback (e.g., edited title in same library)
    r_tokens = {t for t in re.findall(r'[0-9a-zA-Z가-힣]{2,}', rec_title_raw.lower())}
    c_tokens = {t for t in re.findall(r'[0-9a-zA-Z가-힣]{2,}', cand_title_raw.lower())}
    if r_tokens and c_tokens and (r_tokens & c_tokens):
        return True

    return False


def dry_run_import_records(records: List[Dict[str, Any]]) -> Dict[str, Any]:
    """
    Compares incoming records against existing database records using safe 5-tier matching:
      1. Immutable Paperdana UID
      2. Integer Paperdana ID (ONLY when from the same library, or plausibility-verified legacy file)
      3. SHA-256 file_hash
      4. DOI
      5. Normalized Title + First Author
    Generates a field-level Dry-Run Diff without modifying any DB data.
    """
    active_library_id = _clean_str(get_active_library_id())

    with db_session() as conn:
        cursor = conn.cursor()

        # Load all existing papers (including uid, subtitle, file_hash) for fast in-memory matching
        cursor.execute("""
            SELECT id, uid, title, subtitle, authors, year, month, journal, volume, issue,
                   pages, publisher, doc_type, doi, url, isbn, issn, language,
                   abstract, keywords, notes, tags, filename, file_hash
            FROM papers WHERE is_deleted = 0
        """)
        existing_rows = cursor.fetchall()

    existing_by_id: Dict[int, Dict[str, Any]] = {}
    existing_by_uid: Dict[str, Dict[str, Any]] = {}
    existing_by_hash: Dict[str, Dict[str, Any]] = {}
    existing_by_doi: Dict[str, Dict[str, Any]] = {}
    existing_by_title_author: Dict[str, Dict[str, Any]] = {}

    for row in existing_rows:
        row_dict = dict(row)
        pid = row_dict["id"]
        existing_by_id[pid] = row_dict

        uid = _clean_str(row_dict.get("uid"))
        if uid:
            existing_by_uid[uid] = row_dict

        fhash = _clean_str(row_dict.get("file_hash")).lower()
        if fhash:
            existing_by_hash[fhash] = row_dict

        doi = normalize_field_for_compare("doi", row_dict.get("doi")).lower()
        if doi and doi.startswith("10."):
            existing_by_doi[doi] = row_dict

        # Title + First Author key
        clean_title = _norm_key_text(row_dict.get("title"))
        authors = _clean_str(row_dict.get("authors"))
        first_author = _norm_key_text(authors.split(";")[0].split(",")[0])
        if clean_title:
            key = f"{clean_title}::{first_author}"
            existing_by_title_author[key] = row_dict

    items_diff: List[Dict[str, Any]] = []
    warnings: List[str] = []
    source_library_mismatch = False
    pk_collision_prevented = 0
    new_count = 0
    update_count = 0
    unchanged_count = 0
    error_count = 0

    for idx, rec in enumerate(records):
        matched_paper: Optional[Dict[str, Any]] = None
        match_reason: str = ""

        rec_uid = _clean_str(rec.get("uid"))
        rec_lib_id = _clean_str(rec.get("source_library_id"))
        is_cross_library = bool(rec_lib_id and active_library_id and rec_lib_id != active_library_id)
        if is_cross_library:
            source_library_mismatch = True

        # 1. Match by immutable Paperdana UID (safe across libraries)
        if rec_uid and rec_uid in existing_by_uid:
            matched_paper = existing_by_uid[rec_uid]
            match_reason = "Paperdana UID 일치"

        # 2. Match by integer Paperdana ID (ONLY if same library, or guarded legacy file)
        rec_id = rec.get("id")
        if not matched_paper and rec_id and not is_cross_library:
            try:
                rec_id_int = int(rec_id)
                if rec_id_int in existing_by_id:
                    cand = existing_by_id[rec_id_int]
                    same_lib_confirmed = bool(rec_lib_id and active_library_id and rec_lib_id == active_library_id)
                    if same_lib_confirmed or _is_legacy_pk_candidate_plausible(rec, cand):
                        matched_paper = cand
                        match_reason = f"Paperdana_ID #{rec_id_int}"
                    else:
                        # Different paper happened to share integer PK in a legacy cross-library file
                        pk_collision_prevented += 1
                        source_library_mismatch = True
                elif not rec_uid:
                    # Explicit non-existent ID in same-library/legacy file (no UID & not cross-library)
                    items_diff.append({
                        "index": idx,
                        "action": "error",
                        "error_message": f"존재하지 않는 Paperdana ID #{rec_id_int} 입니다.",
                        "record": rec,
                        "diff": {}
                    })
                    error_count += 1
                    continue
            except (ValueError, TypeError):
                pass

        # 3. Match by SHA-256 file_hash
        if not matched_paper:
            rec_hash = _clean_str(rec.get("file_hash")).lower()
            if rec_hash and rec_hash in existing_by_hash:
                matched_paper = existing_by_hash[rec_hash]
                match_reason = "파일 해시(SHA-256) 일치"

        # 4. Match by DOI
        if not matched_paper:
            rec_doi = normalize_field_for_compare("doi", rec.get("doi")).lower()
            if rec_doi and rec_doi in existing_by_doi:
                matched_paper = existing_by_doi[rec_doi]
                match_reason = f"DOI 일치 ({rec_doi})"

        # 5. Match by Title + First Author
        if not matched_paper:
            r_title = _norm_key_text(rec.get("title"))
            r_authors = _clean_str(rec.get("authors"))
            r_fa = _norm_key_text(r_authors.split(";")[0].split(",")[0])
            if r_title:
                key = f"{r_title}::{r_fa}"
                if key in existing_by_title_author:
                    matched_paper = existing_by_title_author[key]
                    match_reason = "제목 및 제1저자 일치"

        if matched_paper:
            # Calculate normalized field-by-field diff
            field_diffs: Dict[str, Dict[str, str]] = {}
            for f in COMPARE_FIELDS:
                if f in rec:
                    new_val = normalize_field_for_compare(f, rec[f])
                    old_val = normalize_field_for_compare(f, matched_paper.get(f))
                    if new_val != old_val:
                        field_diffs[f] = {
                            "old": old_val,
                            "new": new_val
                        }

            if field_diffs:
                items_diff.append({
                    "index": idx,
                    "action": "update",
                    "paper_id": matched_paper["id"],
                    "match_reason": match_reason,
                    "target_title": matched_paper.get("title") or matched_paper.get("filename"),
                    "diff": field_diffs,
                    "record": rec
                })
                update_count += 1
            else:
                items_diff.append({
                    "index": idx,
                    "action": "unchanged",
                    "paper_id": matched_paper["id"],
                    "match_reason": match_reason,
                    "target_title": matched_paper.get("title") or matched_paper.get("filename"),
                    "diff": {},
                    "record": rec
                })
                unchanged_count += 1
        else:
            # Brand new paper (metadata-only, no PDF attached)
            items_diff.append({
                "index": idx,
                "action": "new",
                "pdf_missing_notice": True,
                "target_title": rec.get("title") or "새 논문 (제목 미상)",
                "diff": {
                    f: {"old": "", "new": normalize_field_for_compare(f, rec[f])}
                    for f in COMPARE_FIELDS
                    if f in rec and normalize_field_for_compare(f, rec[f])
                },
                "record": rec
            })
            new_count += 1

    if source_library_mismatch:
        warnings.append(
            "다른 서재에서 내보낸 파일입니다. 숫자 ID 덮어쓰기를 막고 UID·해시·DOI·제목 기준으로 매칭했습니다."
        )
    if pk_collision_prevented > 0:
        warnings.append(
            f"구버전 파일의 숫자 ID 충돌 위험 {pk_collision_prevented}건을 자동 차단했습니다."
        )

    return {
        "total_records": len(records),
        "new_count": new_count,
        "update_count": update_count,
        "unchanged_count": unchanged_count,
        "error_count": error_count,
        "can_commit": (error_count == 0),
        "source_library_mismatch": source_library_mismatch,
        "warnings": warnings,
        "items": items_diff
    }


def commit_import_items(items: List[Dict[str, Any]]) -> Dict[str, Any]:
    """
    Applies validated import items to the database in a single atomic SQLite transaction.
    Preserves notes on new entries and triggers fulltext index sync after commit.
    """
    applied_updates = 0
    applied_news = 0

    with db_session() as conn:
        for it in items:
            action = it.get("action")
            rec = it.get("record") or {}

            if action == "update" and it.get("paper_id"):
                paper_id = it["paper_id"]
                diff = it.get("diff") or {}
                updates: Dict[str, Any] = {}
                for field, change in diff.items():
                    if field in COMPARE_FIELDS and field in ALLOWED_PAPER_COLUMNS and isinstance(change, dict) and "new" in change:
                        updates[field] = change["new"]
                if updates:
                    update_paper_metadata(paper_id, updates, conn=conn)
                    applied_updates += 1

            elif action == "new":
                # Prepare a valid paper dictionary for insertion (consistent filename & filepath, DOM-14)
                imp_fn = f"imported_{uuid.uuid4().hex[:10]}.pdf"
                extra_meta_obj: Dict[str, Any] = {}
                if rec.get("publish_city"):
                    extra_meta_obj["publish_city"] = str(rec["publish_city"]).strip()

                incoming_uid = _clean_str(rec.get("uid"))
                if incoming_uid:
                    row_exists = conn.execute("SELECT 1 FROM papers WHERE uid = ? LIMIT 1", (incoming_uid,)).fetchone()
                    paper_uid = str(uuid.uuid4()) if row_exists else incoming_uid
                else:
                    paper_uid = str(uuid.uuid4())

                clean_rec: Dict[str, Any] = {
                    "uid": paper_uid,
                    "filename": imp_fn,
                    "filepath": f"papers/{imp_fn}",
                    "file_size": 0,
                    "file_mtime_ns": 0,
                    "page_count": 0,
                    "file_hash": "",
                    "is_missing": 1,
                    "is_deleted": 0,
                    "title": rec.get("title") or "Untitled Document",
                    "subtitle": rec.get("subtitle") or "",
                    "authors": rec.get("authors") or "",
                    "year": clean_year_value(rec.get("year")),
                    "month": clean_month_value(rec.get("month")),
                    "journal": rec.get("journal") or "",
                    "volume": rec.get("volume") or "",
                    "issue": rec.get("issue") or "",
                    "pages": rec.get("pages") or "",
                    "publisher": rec.get("publisher") or "",
                    "doc_type": rec.get("doc_type") or "journal",
                    "keywords": rec.get("keywords") or "",
                    "abstract": rec.get("abstract") or "",
                    "doi": normalize_field_for_compare("doi", rec.get("doi")),
                    "url": rec.get("url") or "",
                    "issn": rec.get("issn") or "",
                    "isbn": rec.get("isbn") or "",
                    "language": normalize_language(rec.get("language")),
                    "extra_meta": json.dumps(extra_meta_obj, ensure_ascii=False) if extra_meta_obj else "{}",
                    "notes": rec.get("notes") or "",
                    "tags": rec.get("tags") or "",
                    "pdf_meta_status": "synced"
                }
                upsert_paper(clean_rec, overwrite_metadata=True, conn=conn)
                applied_news += 1

    if applied_updates > 0 or applied_news > 0:
        try:
            from backend.services.fulltext_indexer import notify_fulltext_changed
            notify_fulltext_changed()
        except Exception as exc:
            logger.debug("[BiblioService] Fulltext indexer notify skipped: %s", exc)

    return {
        "success": True,
        "applied_updates": applied_updates,
        "applied_news": applied_news
    }
