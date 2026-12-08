"""
Paperdana PDF Embedded Metadata Engine (ISO 32000-1 DocInfo & ISO 16684-1 XMP Dublin Core / PRISM)

Handles safe, non-destructive metadata injection (atomic os.replace + incremental save)
and extraction with strict protection guards (digital signatures, encryption, PDF/A, file locks).
"""

import os
import shutil
import time
import uuid
import re
import xml.sax.saxutils
import xml.etree.ElementTree as ET
from pathlib import Path
from typing import Optional, Dict, Any, Tuple, List

import pymupdf as fitz
from backend.version import __version__
from backend.scanner import calculate_file_hash
from backend.language_normalizer import normalize_language
from backend.utils.xml_safe import safe_parse_xml_bytes


XML_NAMESPACES = {
    'rdf': 'http://www.w3.org/1999/02/22-rdf-syntax-ns#',
    'dc': 'http://purl.org/dc/elements/1.1/',
    'prism': 'http://prismstandard.org/namespaces/basic/2.0/',
    'xmp': 'http://ns.adobe.com/xap/1.0/',
    'pdfaid': 'http://www.aiim.org/pdfa/ns/id/',
    'paperdana': 'https://example.org/ns/paperdana/1.0/',
}

# Register namespaces so ET handles prefixes cleanly
for prefix, uri in XML_NAMESPACES.items():
    ET.register_namespace(prefix, uri)


def escape_xml(val: Any) -> str:
    """Escapes string value for XML attribute or text node."""
    if val is None:
        return ""
    s = str(val).strip()
    return xml.sax.saxutils.escape(s, entities={'"': "&quot;", "'": "&apos;"})


def check_pdf_protection(pdf_path: Path) -> Optional[str]:
    """
    Checks if a PDF is protected or restricted from metadata injection.
    Returns:
        None if safe to modify.
        "encrypted" - If document is password-protected or lacks modification permission.
        "signed"    - If document contains digital signatures (/Sig, SigFlags, or signature widgets).
        "pdfa"      - If document is an archival PDF/A standard document.
        "locked"    - If document is locked by another running process (Sharing violation).
        "corrupted" - If document fails to open.
    """
    if not pdf_path.is_file():
        return "corrupted"

    # Test file access permissions (detect locks before opening)
    for attempt in range(3):
        try:
            with open(pdf_path, "rb") as test_f:
                header = test_f.read(8)
                if not header.startswith(b"%PDF-"):
                    return "corrupted"
            break
        except PermissionError:
            if attempt < 2:
                time.sleep(0.1 * (attempt + 1))
            else:
                return "locked"
        except Exception:
            return "corrupted"

    doc = None
    try:
        doc = fitz.open(str(pdf_path))
    except fitz.FileDataError:
        return "corrupted"
    except Exception as e:
        if "password" in str(e).lower():
            return "encrypted"
        return "corrupted"

    try:
        # 1. Encryption check
        if doc.is_encrypted or doc.needs_pass:
            return "encrypted"
        try:
            perms = doc.permissions
            # If perms flag is defined and modify permission is explicitly disallowed
            if perms != 0 and not (perms & fitz.PDF_PERM_MODIFY):
                return "encrypted"
        except Exception:
            pass

        # 2. Digital Signature check
        # Check Catalog SigFlags
        try:
            sig_flags = doc.get_sigflags()
            if sig_flags > 0:
                return "signed"
        except Exception:
            pass

        # Check signature widgets across pages
        try:
            for page in doc:
                for widget in page.widgets():
                    if widget.field_type == fitz.PDF_WIDGET_TYPE_SIGNATURE:
                        return "signed"
        except Exception:
            pass

        # 3. PDF/A Archival check
        try:
            xml_meta = doc.get_xml_metadata() or ""
            if "pdfaid:part" in xml_meta or "xmlns:pdfaid" in xml_meta or "pdfaid:conformance" in xml_meta:
                return "pdfa"
        except Exception:
            pass

        return None
    finally:
        if doc is not None:
            doc.close()


def parse_page_range(pages_str: Optional[str]) -> Tuple[str, str]:
    """Splits '15-38' or '15~38' into start and end page strings."""
    if not pages_str:
        return "", ""
    s = str(pages_str).strip()
    m = re.match(r'^(\d+)\s*[-~–]\s*(\d+)$', s)
    if m:
        return m.group(1), m.group(2)
    # Single page
    m_single = re.match(r'^\d+$', s)
    if m_single:
        return s, s
    return "", ""


def parse_items_list(s: Optional[str]) -> List[str]:
    """Splits semicolon/comma delimited strings into clean item list."""
    if not s:
        return []
    # If contains semicolon, split by semicolon; else comma
    raw = str(s).strip()
    parts = re.split(r'[;；]', raw) if ';' in raw or '；' in raw else re.split(r'[,，]', raw)
    return [p.strip() for p in parts if p.strip()]


def generate_xmp_xml(paper: Dict[str, Any]) -> str:
    """
    Builds a standard compliant XMP XML packet containing Dublin Core and PRISM metadata.
    """
    title = paper.get("title") or ""
    subtitle = paper.get("subtitle") or ""
    full_title = f"{title}: {subtitle}" if subtitle else title
    
    authors = parse_items_list(paper.get("authors"))
    keywords = parse_items_list(paper.get("keywords"))
    abstract = paper.get("abstract") or ""
    year = str(paper.get("year") or "").strip()
    month = str(paper.get("month") or "").strip().zfill(2) if paper.get("month") else ""
    date_str = f"{year}-{month}" if year and month else year
    publisher = paper.get("publisher") or ""
    doi = paper.get("doi") or ""
    url = paper.get("url") or ""
    # [언어 감사] 종전에는 값이 없으면 무조건 "ko" 를 써 넣었다. 그 결과
    # 영어 논문 PDF 에도 dc:language=ko 가 박히고, 그것이 다시 DB 로 되돌아왔다.
    # 언어는 '모르면 비운다'가 원칙이므로 기본값을 두지 않는다.
    language = normalize_language(paper.get("language"))
    journal = paper.get("journal") or ""
    volume = str(paper.get("volume") or "").strip()
    issue = str(paper.get("issue") or "").strip()
    start_page, end_page = parse_page_range(paper.get("pages"))
    issn = paper.get("issn") or ""
    isbn = paper.get("isbn") or ""

    doc_type = str(paper.get("doc_type") or "").strip()

    # Build XML document
    lines = [
        '<?xpacket begin="" id="W5M0MpCehiHzreSzNTczkc9d"?>',
        '<x:xmpmeta xmlns:x="adobe:ns:meta/">',
        '  <rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">',
        '    <rdf:Description rdf:about=""',
        '        xmlns:dc="http://purl.org/dc/elements/1.1/"',
        '        xmlns:prism="http://prismstandard.org/namespaces/basic/2.0/"',
        '        xmlns:xmp="http://ns.adobe.com/xap/1.0/"',
        '        xmlns:paperdana="https://example.org/ns/paperdana/1.0/">',
        f'      <xmp:CreatorTool>Paperdana v{__version__}</xmp:CreatorTool>',
    ]

    # Dublin Core: Title
    if full_title:
        lines.append(f'      <dc:title><rdf:Alt><rdf:li xml:lang="x-default">{escape_xml(full_title)}</rdf:li></rdf:Alt></dc:title>')

    # Dublin Core: Creator (Seq)
    if authors:
        lines.append('      <dc:creator><rdf:Seq>')
        for a in authors:
            lines.append(f'        <rdf:li>{escape_xml(a)}</rdf:li>')
        lines.append('      </rdf:Seq></dc:creator>')

    # Dublin Core: Description / Abstract
    if abstract:
        lines.append(f'      <dc:description><rdf:Alt><rdf:li xml:lang="x-default">{escape_xml(abstract)}</rdf:li></rdf:Alt></dc:description>')

    # Dublin Core: Date
    if date_str:
        lines.append(f'      <dc:date><rdf:Seq><rdf:li>{escape_xml(date_str)}</rdf:li></rdf:Seq></dc:date>')

    # Dublin Core: Publisher
    if publisher:
        lines.append(f'      <dc:publisher><rdf:Bag><rdf:li>{escape_xml(publisher)}</rdf:li></rdf:Bag></dc:publisher>')

    # Dublin Core: Identifier (DOI or URL)
    ident = doi or url
    if ident:
        lines.append(f'      <dc:identifier>{escape_xml(ident)}</dc:identifier>')

    # Dublin Core: Language
    if language:
        lines.append(f'      <dc:language><rdf:Bag><rdf:li>{escape_xml(language)}</rdf:li></rdf:Bag></dc:language>')

    # Dublin Core: Subject / Keywords (Bag)
    if keywords:
        lines.append('      <dc:subject><rdf:Bag>')
        for kw in keywords:
            lines.append(f'        <rdf:li>{escape_xml(kw)}</rdf:li>')
        lines.append('      </rdf:Bag></dc:subject>')

    # PRISM metadata
    if journal:
        lines.append(f'      <prism:publicationName>{escape_xml(journal)}</prism:publicationName>')
    if volume:
        lines.append(f'      <prism:volume>{escape_xml(volume)}</prism:volume>')
    if issue:
        lines.append(f'      <prism:number>{escape_xml(issue)}</prism:number>')
    if start_page:
        lines.append(f'      <prism:startingPage>{escape_xml(start_page)}</prism:startingPage>')
    if end_page:
        lines.append(f'      <prism:endingPage>{escape_xml(end_page)}</prism:endingPage>')
    if doi:
        lines.append(f'      <prism:doi>{escape_xml(doi)}</prism:doi>')
    if issn:
        lines.append(f'      <prism:issn>{escape_xml(issn)}</prism:issn>')
    if isbn:
        lines.append(f'      <prism:isbn>{escape_xml(isbn)}</prism:isbn>')
    if url:
        lines.append(f'      <prism:url>{escape_xml(url)}</prism:url>')

    # Paperdana lossless round-trip extension tags (DOM-04)
    if title:
        lines.append(f'      <paperdana:title>{escape_xml(title)}</paperdana:title>')
    if subtitle:
        lines.append(f'      <paperdana:subtitle>{escape_xml(subtitle)}</paperdana:subtitle>')
    if month:
        lines.append(f'      <paperdana:month>{escape_xml(str(paper.get("month") or "").strip())}</paperdana:month>')
    if doc_type:
        lines.append(f'      <paperdana:doc_type>{escape_xml(doc_type)}</paperdana:doc_type>')

    lines.extend([
        '    </rdf:Description>',
        '  </rdf:RDF>',
        '</x:xmpmeta>',
        '<?xpacket end="w"?>'
    ])

    return "\n".join(lines)


def inject_metadata_to_pdf(pdf_path: Path, paper: Dict[str, Any]) -> Tuple[bool, str, Optional[str], Optional[int]]:
    """
    Safely injects DocInfo and XMP metadata into the PDF file using an atomic copy + replace strategy.
    
    Returns:
        (success: bool, status: str, new_hash: Optional[str], new_mtime_ns: Optional[int])
        status can be "synced" (success), or protection guard reasons ("protected", "locked", "encrypted", "signed", "pdfa").
    """
    if not pdf_path.is_file():
        return False, "corrupted", None, None

    # Step 1: Pre-flight protection check
    prot_reason = check_pdf_protection(pdf_path)
    if prot_reason is not None:
        return False, "protected", None, None

    # Step 2: Create temporary copy in the same directory for atomic replace (.pdf.tmp prevents scanner race, DOM-02)
    temp_path = pdf_path.with_name(f"__meta_tmp_{uuid.uuid4().hex[:8]}.pdf.tmp")
    try:
        shutil.copyfile(pdf_path, temp_path)
    except Exception as e:
        return False, "locked", None, None

    doc = None
    try:
        # Step 3: Open temporary copy and write metadata
        doc = fitz.open(str(temp_path))

        # DocInfo mapping
        title = paper.get("title") or ""
        subtitle = paper.get("subtitle") or ""
        full_title = f"{title}: {subtitle}" if subtitle else title
        authors_str = str(paper.get("authors") or "")
        journal = str(paper.get("journal") or "")
        volume = str(paper.get("volume") or "")
        issue = str(paper.get("issue") or "")
        year = str(paper.get("year") or "")
        subject_parts = [p for p in [journal, f"{volume}({issue})" if volume and issue else (volume or issue), year] if p]
        subject_str = " ".join(subject_parts)

        meta = doc.metadata or {}
        meta["title"] = full_title
        meta["author"] = authors_str
        meta["subject"] = subject_str
        meta["keywords"] = str(paper.get("keywords") or "")
        meta["creator"] = f"Paperdana v{__version__}"
        meta["producer"] = "PyMuPDF / Paperdana Metadata Engine"
        doc.set_metadata(meta)

        # XMP XML mapping
        xmp_xml = generate_xmp_xml(paper)
        doc.set_xml_metadata(xmp_xml)

        # Save incrementally to preserve PDF structure and ensure speed
        doc.save(str(temp_path), incremental=True, encryption=fitz.PDF_ENCRYPT_KEEP)
        doc.close()
        doc = None

        # Step 4: Atomic replace with retry for Windows file locks
        replaced = False
        for attempt in range(4):
            try:
                os.replace(temp_path, pdf_path)
                replaced = True
                break
            except PermissionError:
                time.sleep(0.1 * (attempt + 1))
            except Exception:
                break

        if not replaced:
            return False, "locked", None, None

        # Step 5: Recalculate full SHA-256 hash and mtime
        new_hash = calculate_file_hash(pdf_path)
        stat = pdf_path.stat()
        return True, "synced", new_hash, stat.st_mtime_ns

    except Exception as e:
        return False, "corrupted", None, None
    finally:
        if doc is not None:
            try:
                doc.close()
            except Exception:
                pass
        if temp_path.exists():
            try:
                temp_path.unlink()
            except Exception:
                pass


def extract_metadata_from_pdf(pdf_path: Path, allow_read_protected: bool = False) -> Tuple[Optional[Dict[str, Any]], str]:
    """
    Extracts DocInfo and XMP metadata from a PDF file.
    Returns:
        (metadata_dict, status)
        status:
            'synced'    - Embedded metadata was injected by Paperdana (CreatorTool starts with 'Paperdana').
            'external'  - Contains valid bibliographic metadata created by external publishers or tools.
            'none'      - No meaningful bibliographic metadata found.
            'protected' - Document is protected/encrypted/signed and cannot be modified.
    """
    if not pdf_path.is_file():
        return None, "none"

    prot = check_pdf_protection(pdf_path)
    if prot is not None:
        if not allow_read_protected or prot == "encrypted":
            return None, "protected"

    doc = None
    try:
        doc = fitz.open(str(pdf_path))
        doc_info = doc.metadata or {}
        xml_str = doc.get_xml_metadata() or ""

        parsed: Dict[str, Any] = {
            "title": "",
            "main_title": "",
            "subtitle": "",
            "authors": "",
            "journal": "",
            "volume": "",
            "issue": "",
            "year": "",
            "month": "",
            "pages": "",
            "doi": "",
            "publisher": "",
            "doc_type": "",
            "keywords": "",
            "abstract": "",
            "issn": "",
            "isbn": "",
            "url": "",
            "language": "",
        }

        creator_tool = doc_info.get("creator") or ""

        # Parse XMP XML if available
        if xml_str:
            try:
                # Strip XML declaration or packet wrappers if needed for ET
                cleaned_xml = re.sub(r'<\?xpacket.*?\?>', '', xml_str, flags=re.DOTALL).strip()
                if cleaned_xml:
                    root = safe_parse_xml_bytes(
                        cleaned_xml.encode("utf-8"),
                        entry_name="pdf_xmp",
                        max_bytes=2 * 1024 * 1024,
                    )
                    
                    # Find Description
                    desc = root.find('.//{http://www.w3.org/1999/02/22-rdf-syntax-ns#}Description')
                    if desc is not None:
                        # CreatorTool
                        ct = desc.find('{http://ns.adobe.com/xap/1.0/}CreatorTool')
                        if ct is not None and ct.text:
                            creator_tool = ct.text.strip()

                        # dc:title
                        title_el = desc.find('.//{http://purl.org/dc/elements/1.1/}title//{http://www.w3.org/1999/02/22-rdf-syntax-ns#}li')
                        if title_el is not None and title_el.text:
                            parsed["title"] = title_el.text.strip()

                        # dc:creator (Seq)
                        creators = []
                        for li in desc.findall('.//{http://purl.org/dc/elements/1.1/}creator//{http://www.w3.org/1999/02/22-rdf-syntax-ns#}li'):
                            if li.text:
                                creators.append(li.text.strip())
                        if creators:
                            parsed["authors"] = "; ".join(creators)

                        # dc:description (abstract)
                        desc_el = desc.find('.//{http://purl.org/dc/elements/1.1/}description//{http://www.w3.org/1999/02/22-rdf-syntax-ns#}li')
                        if desc_el is not None and desc_el.text:
                            parsed["abstract"] = desc_el.text.strip()

                        # dc:date
                        date_el = desc.find('.//{http://purl.org/dc/elements/1.1/}date//{http://www.w3.org/1999/02/22-rdf-syntax-ns#}li')
                        if date_el is not None and date_el.text:
                            d_text = date_el.text.strip()
                            m_yr = re.search(r'\b(19\d\d|20\d\d)(?:-(\d{1,2}))?\b', d_text)
                            if m_yr:
                                parsed["year"] = m_yr.group(1)
                                if m_yr.group(2) and not parsed.get("month"):
                                    parsed["month"] = str(int(m_yr.group(2)))

                        # dc:publisher
                        pub_el = desc.find('.//{http://purl.org/dc/elements/1.1/}publisher//{http://www.w3.org/1999/02/22-rdf-syntax-ns#}li')
                        if pub_el is not None and pub_el.text:
                            parsed["publisher"] = pub_el.text.strip()

                        # dc:identifier
                        ident_el = desc.find('{http://purl.org/dc/elements/1.1/}identifier')
                        if ident_el is not None and ident_el.text:
                            id_val = ident_el.text.strip()
                            if "10." in id_val:
                                parsed["doi"] = id_val
                            elif id_val.startswith("http"):
                                parsed["url"] = id_val

                        # dc:subject (keywords)
                        kws = []
                        for li in desc.findall('.//{http://purl.org/dc/elements/1.1/}subject//{http://www.w3.org/1999/02/22-rdf-syntax-ns#}li'):
                            if li.text:
                                kws.append(li.text.strip())
                        if kws:
                            parsed["keywords"] = ", ".join(kws)

                        # dc:language
                        # [언어 감사] 주입기는 dc:language 를 써 넣는데 추출기는
                        # 그 값을 읽지 않아, 재스캔 시 언어가 항상 사라졌다.
                        lang_li = desc.find(
                            './/{http://purl.org/dc/elements/1.1/}language//{http://www.w3.org/1999/02/22-rdf-syntax-ns#}li'
                        )
                        if lang_li is not None and lang_li.text:
                            parsed["language"] = normalize_language(lang_li.text)
                        else:
                            # 일부 생성기는 Bag 없이 단일 텍스트로 쓴다.
                            lang_el = desc.find('{http://purl.org/dc/elements/1.1/}language')
                            if lang_el is not None and lang_el.text:
                                parsed["language"] = normalize_language(lang_el.text)

                        # PRISM elements
                        for prism_field, target_key in [
                            ('publicationName', 'journal'),
                            ('volume', 'volume'),
                            ('number', 'issue'),
                            ('doi', 'doi'),
                            ('issn', 'issn'),
                            ('isbn', 'isbn'),
                            ('url', 'url')
                        ]:
                            el = desc.find(f'{{http://prismstandard.org/namespaces/basic/2.0/}}{prism_field}')
                            if el is not None and el.text:
                                parsed[target_key] = el.text.strip()

                        sp = desc.find('{http://prismstandard.org/namespaces/basic/2.0/}startingPage')
                        ep = desc.find('{http://prismstandard.org/namespaces/basic/2.0/}endingPage')
                        if sp is not None and sp.text and ep is not None and ep.text:
                            parsed["pages"] = f"{sp.text.strip()}-{ep.text.strip()}"
                        elif sp is not None and sp.text:
                            parsed["pages"] = sp.text.strip()

                        # Paperdana lossless round-trip extension elements (DOM-04)
                        for pd_field, target_key in [
                            ('title', 'main_title'),
                            ('subtitle', 'subtitle'),
                            ('month', 'month'),
                            ('doc_type', 'doc_type'),
                        ]:
                            el = desc.find(f'{{https://example.org/ns/paperdana/1.0/}}{pd_field}')
                            if el is not None and el.text:
                                parsed[target_key] = el.text.strip()

            except Exception:
                pass

        # DocInfo fallbacks if fields are still empty
        if not parsed["title"] and doc_info.get("title"):
            parsed["title"] = doc_info["title"].strip()
        if not parsed["authors"] and doc_info.get("author"):
            parsed["authors"] = doc_info["author"].strip()
        if not parsed["keywords"] and doc_info.get("keywords"):
            parsed["keywords"] = doc_info["keywords"].strip()

        # Subject field parsing fallback
        if not parsed["journal"] and doc_info.get("subject"):
            subj = doc_info["subject"].strip()
            # If subject has year pattern
            m_yr = re.search(r'\b(19\d\d|20\d\d)\b', subj)
            if m_yr and not parsed["year"]:
                parsed["year"] = m_yr.group(1)

        # Determine status
        if prot is not None:
            status = "protected"
        elif creator_tool.startswith("Paperdana"):
            status = "synced"
        elif parsed["title"] or parsed["authors"] or parsed["journal"] or parsed["doi"]:
            status = "external"
        else:
            status = "none"

        return parsed, status

    except Exception:
        return None, "none"
    finally:
        if doc is not None:
            doc.close()

