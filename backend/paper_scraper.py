# backend/paper_scraper.py
"""
학술 논문 상세 웹페이지 서지정보 스크래퍼 모듈
- 지원 플랫폼: KCI, RISS, DBpia, KISS, e-Article 및 Highwire/Dublin Core 메타태그 지원 사이트
- 대학 도서관 외부접속(EZproxy 등) URL 자동 디프록시(De-proxy) 및 순수 공식 원본 URL 복원
- 국문 표준 서지 정제: 저자/학술지/발행처 괄호 병기(영문·한자) 제거, 영문 부제목 배제, 통권/권호수 정규화
"""

import html
import json
import re
import socket
import ipaddress
import contextlib
import logging
from typing import Dict, Any, List, Optional
from urllib.parse import urlparse, urlunparse, parse_qs, unquote, urljoin
from bs4 import BeautifulSoup
import requests

logger = logging.getLogger("backend.paper_scraper")

from backend.journal_normalizer import clean_journal_number, normalize_volume_issue
from backend.language_normalizer import normalize_language

HEADERS = {
    "User-Agent": (
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:132.0) "
        "Gecko/20100101 Firefox/132.0"
    ),
    "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,image/webp,*/*;q=0.8",
    "Accept-Language": "ko-KR,ko;q=0.9,en-US;q=0.8,en;q=0.7",
}


def _get_base_template() -> Dict[str, Any]:
    return {
        "success": False,
        "source_site": "Unknown",
        "title": "",
        "subtitle": "",
        "authors": "",
        "year": "",
        "month": "",
        "journal": "",
        "volume": "",
        "issue": "",
        "pages": "",
        "publisher": "",
        "doi": "",
        "doc_type": "",
        "language": "",
        "issn": "",
        "isbn": "",
        "abstract": "",
        "url": "",
        "all_urls": [],
        "error": None,
    }

# Reusable HTTP connection session (Thread-local to isolate concurrent scraper requests)
import threading
_local_scraper = threading.local()

def get_scraper_session() -> requests.Session:
    if not hasattr(_local_scraper, "session"):
        sess = requests.Session()
        sess.trust_env = False
        _local_scraper.session = sess
    return _local_scraper.session

class _ScraperSessionProxy:
    def __getattr__(self, name):
        return getattr(get_scraper_session(), name)

SCRAPER_SESSION = _ScraperSessionProxy()


def _clean(text: str) -> str:
    if not text:
        return ""
    text = html.unescape(text)
    return re.sub(r"\s+", " ", text).strip()


def deproxy_academic_url(url: str) -> str:
    """
    대학 도서관 외부접속(EZproxy, 프록시 도메인) URL을 순수 공식 원본 학술 URL로 복원합니다.
    예:
      - https://www-riss-kr-ssl.access.univ-a.ac.kr/link?id=A000000001
        -> https://www.riss.kr/link?id=A000000001
      - https://www-dbpia-co-kr.access.univ-b.ac.kr/journal/articleDetail?nodeId=...
        -> https://www.dbpia.co.kr/journal/articleDetail?nodeId=...
      - https://www.riss.kr.proxy.univ-c.ac.kr/link?id=...
        -> https://www.riss.kr/link?id=...
      - https://kiss-kstudy-com.access.univ-a.ac.kr/...
        -> https://kiss.kstudy.com/...
      - https://earticle-net.access.univ-a.ac.kr/...
        -> https://www.earticle.net/...
      - https://kci-go-kr.access.univ-a.ac.kr/...
        -> https://www.kci.go.kr/...
    """
    if not url:
        return ""
    u = url.strip()
    if not u.startswith(("http://", "https://")):
        u = "https://" + u

    try:
        parsed = urlparse(u)
        netloc = parsed.netloc.lower()

        # 1. 쿼리 파라미터형: ?url=https%3A%2F%2F...
        qs = parse_qs(parsed.query)
        for k in ["url", "qurl", "target", "dest"]:
            if k in qs and qs[k]:
                target = unquote(qs[k][0])
                if target.startswith(("http://", "https://")):
                    return deproxy_academic_url(target)

        # 2. 하이픈 치환형 (EZproxy 표준):
        # e.g. www-riss-kr-ssl.access.univ-a.ac.kr -> www.riss.kr
        hyphen_mappings = [
            (r"^(?:www-)?riss-kr(?:-ssl|\.\d+)?", "www.riss.kr"),
            (r"^(?:www-)?dbpia-co-kr(?:-ssl|\.\d+)?", "www.dbpia.co.kr"),
            (r"^(?:www-)?kiss-kstudy-com(?:-ssl|\.\d+)?", "kiss.kstudy.com"),
            (r"^(?:www-)?earticle-net(?:-ssl|\.\d+)?", "www.earticle.net"),
            (r"^(?:www-)?kci-go-kr(?:-ssl|\.\d+)?", "www.kci.go.kr"),
            (r"^scienceon-kisti-re-kr(?:-ssl|\.\d+)?", "scienceon.kisti.re.kr"),
            (r"^(?:scholar-)?kyobobook-co-kr(?:-ssl|\.\d+)?", "scholar.kyobobook.co.kr"),
            (r"^(?:db-)?koreascholar-com(?:-ssl|\.\d+)?", "db.koreascholar.com"),
            (r"^(?:www-)?kerd-co-kr(?:-ssl|\.\d+)?", "www.kerd.co.kr"),
        ]
        for pattern, real_domain in hyphen_mappings:
            if re.search(pattern, netloc):
                new_parsed = parsed._replace(netloc=real_domain, scheme="https")
                return urlunparse(new_parsed)

        # 3. 점(Dot) 접미사형 (Proxy suffix):
        # e.g. www.riss.kr.proxy.korea.ac.kr -> www.riss.kr
        suffix_pattern = r"^(www\.(?:riss\.kr|dbpia\.co\.kr|earticle\.net|kci\.go\.kr)|kiss\.kstudy\.com)\.(?:access|proxy|libproxy|ezproxy)\..*$"
        m = re.match(suffix_pattern, netloc)
        if m:
            new_parsed = parsed._replace(netloc=m.group(1), scheme="https")
            return urlunparse(new_parsed)

    except Exception:
        pass

    return u


def clean_bracket_annotations(text: str) -> str:
    """
    한글 또는 한자 뒤에 붙은 병기 괄호(영문, 한자, 로마자 등)나 슬래시 병기를 제거합니다.
    자체로만 이루어진 한자(예: '洪吉童')는 괄호가 없으므로 온전히 보존됩니다.
    예:
      - '한국인문학연구(The Journal of Korean Humanities)' -> '한국인문학연구'
      - '한국문화연구소 (The Institute of Korean Culture)' -> '한국문화연구소'
      - '홍길동/HONG GIL-DONG' -> '홍길동'
      - '洪吉童' -> '洪吉童'
    """
    if not text:
        return ""
    # 1. 괄호 병기 제거: 앞 글자가 한글/한자이고 바로 뒤에 괄호 (영문, 한자, 기호 등)가 오는 경우
    text = re.sub(r'([가-힣\u4e00-\u9fff])\s*\([^)]*\)', r'\1', text)
    # 2. '/' 슬래시 병기 제거: 뒤따르는 공저자 구분 쉼표(', 한글/한자')는 삼키지 않고 보존
    text = re.sub(
        r'([가-힣\u4e00-\u9fff])\s*/\s*(?:[^,;가-힣\u4e00-\u9fff]|,(?!\s*[가-힣\u4e00-\u9fff]))*',
        r'\1',
        text,
    )
    return text.strip()


def clean_authors_string(authors_str: str) -> str:
    """
    쉼표(,)·세미콜론(;) 등으로 연결된 저자 목록에서 병기 괄호(영문, 한자)를 전역 제거합니다.
    영문 괄호 안의 쉼표(예: Hong, Gil-dong)로 인한 분리 오류를 방지하기 위해
    먼저 괄호 병기를 정제한 후 고유 저자명 목록으로 결합합니다.
    예:
      - '홍길동 (Hong, Gil-dong), 김철수(金哲洙)' -> '홍길동, 김철수'
      - '이몽룡/LEE MONG-RYONG, 박영수 (Park, Young-soo)' -> '이몽룡, 박영수'
      - '洪吉童' -> '洪吉童'
    """
    if not authors_str:
        return ""

    # 1. 전체 문자열 차원에서 한글/한자 뒤 괄호 병기 및 슬래시 병기를 먼저 일괄 정제
    cleaned = clean_bracket_annotations(authors_str)

    # 2. 세미콜론(;) 또는 쉼표(,)로 분리하여 개별 저자명 정돈 (ORCID 스크린리더 텍스트 등 아티팩트 제거)
    split_parts = re.split(r'[;；]', cleaned) if (';' in cleaned or '；' in cleaned) else re.split(r'[,，]', cleaned)
    parts = [
        p.strip()
        for p in split_parts
        if p.strip() and not re.match(r"^orcid(?:\s*바로가기|\s*id)?$", p.strip(), re.IGNORECASE)
    ]
    
    unique_authors = list(dict.fromkeys(parts))
    return ", ".join(unique_authors)


def is_doi_url(url: str) -> bool:
    """Check if URL is a doi.org or dx.doi.org resolver link."""
    return bool(re.search(r"^(?:https?://)?(?:dx\.)?doi\.org/", (url or "").strip(), re.IGNORECASE))


def extract_urls_from_text(raw_text: str) -> List[str]:
    """
    입력 텍스트(단일/다중 줄/쉼표 구분)에서 유효한 URL 목록을 추출하고,
    대학 도서관 외부접속(EZproxy) URL은 순수 공식 원본 URL로 자동 복원합니다.
    """
    if not raw_text:
        return []
    
    tokens = re.split(r"[\r\n,;\s]+", raw_text.strip())
    urls = []
    for token in tokens:
        token = token.strip().strip("'\"<>")
        if not token:
            continue

        # 대학 외부접속 또는 유명 도메인 포함 시 보정
        if not token.startswith(("http://", "https://")):
            if any(dom in token.lower() for dom in ("kci.go.kr", "riss.kr", "dbpia.co.kr", "kstudy.com", "earticle.net", "doi.org", "access.", "libproxy.", "proxy.")):
                token = "https://" + token
            else:
                continue
        
        # 외부접속 URL 디프록시 복원
        clean_url = deproxy_academic_url(token)

        parsed = urlparse(clean_url)
        if parsed.scheme in ("http", "https") and parsed.netloc:
            if clean_url not in urls:
                urls.append(clean_url)
    return urls


def _parse_highwire_and_dc(soup: BeautifulSoup, target: dict):
    """Highwire Press(citation_*) 및 Dublin Core(DC.*) 파싱"""
    authors = []
    firstpage, lastpage = "", ""
    citation_abstract = ""
    desc_abstract = ""

    for meta in soup.find_all("meta"):
        name = (meta.get("name") or meta.get("property") or "").strip().lower()
        content = _clean(meta.get("content", ""))
        if not content:
            continue

        if name in ["citation_title", "dc.title"]:
            if not target["title"]:
                target["title"] = content
        elif name in ["citation_author", "dc.creator"]:
            authors.append(content)
        elif name in ["citation_journal_title", "dc.source"]:
            if not target["journal"]:
                target["journal"] = content
        elif name in ["citation_publisher", "dc.publisher", "publisher"]:
            if not target["publisher"]:
                target["publisher"] = content
        elif name == "citation_volume" and not target["volume"]:
            if content != "0":
                target["volume"] = content
        elif name == "citation_issue" and not target["issue"]:
            if content != "0":
                target["issue"] = content
        elif name == "citation_firstpage":
            firstpage = content
        elif name == "citation_lastpage":
            lastpage = content
        elif name in ["citation_publication_date", "citation_date", "dc.date"]:
            m = re.search(r"(\d{4})(?:[-/.](\d{1,2}))?", content)
            if m:
                if not target["year"]:
                    target["year"] = m.group(1)
                if m.group(2) and not target["month"]:
                    target["month"] = str(int(m.group(2)))
        elif name in ["citation_doi", "dc.identifier"]:
            if "10." in content and not target["doi"]:
                m = re.search(r"(10\.\d{4,9}/[-._;()/:A-Za-z0-9]+)", content)
                if m:
                    target["doi"] = m.group(1)
        elif name in ["citation_language", "dc.language", "dc.language_iso"]:
            # [언어 감사] Highwire/DC 언어 메타태그를 읽지 않아 해외 학술지
            # 랜딩페이지에서도 언어가 비어 있었다.
            if not target.get("language"):
                normalized = normalize_language(content)
                if normalized:
                    target["language"] = normalized
        elif name == "citation_abstract":
            # 전체 풀버전 초록을 최우선 수집
            if len(content) > len(citation_abstract):
                citation_abstract = content
        elif name in ["description", "dc.description"]:
            # 축약 요약문(160자 등)은 차순위로 보관
            if len(content) > len(desc_abstract):
                desc_abstract = content

    if authors and not target["authors"]:
        target["authors"] = ", ".join(dict.fromkeys(authors))

    if firstpage and not target["pages"]:
        target["pages"] = f"{firstpage}-{lastpage}" if (lastpage and firstpage != lastpage) else firstpage

    # 풀버전 초록 우선 채택
    if citation_abstract:
        target["abstract"] = citation_abstract
    elif desc_abstract and not target["abstract"]:
        target["abstract"] = desc_abstract


# ---------------- 1. KCI 전용 파서 ---------------- #
def _parse_kci(soup: BeautifulSoup, res: dict):
    # KCI 메타태그는 영문 우선인 경우가 많으므로, 국문 본문 DOM을 최우선 적용
    title_box = soup.select_one("h4.content-h4 strong#artiTitle")
    if title_box:
        res["title"] = _clean(title_box.get_text())

    # 영문 제목(small.eng)은 부제목으로 채택하지 않음 (사용자 정책)

    # 국문 저자 우선 추출 (영문 병기 제거: '홍길동/HONG GIL-DONG' -> '홍길동', 공동저자 전수 추출)
    # KCI의 div.author 안에는 ORCID 아이콘 링크(<a href="https://orcid.org/..."><span class="blind">orcid 바로가기</span></a>)와
    # 각주 번호(<sup class="num">1</sup>)가 함께 들어 있으므로 이를 배제하고 순수 저자명만 추출한다.
    def _visible_text_segments(el, exclude_sup: bool = False) -> List[str]:
        parts = []
        for s in el.strings:
            if s.find_parent(
                lambda tag: "blind" in (tag.get("class") or [])
                or (exclude_sup and tag.name == "sup")
            ):
                continue
            txt = _clean(str(s))
            if txt and not re.match(r"^orcid(?:\s*바로가기|\s*id)?$", txt, re.IGNORECASE):
                parts.append(txt)
        return parts

    author_links = soup.select("div.author a")
    if author_links:
        authors_parsed = []
        for a in author_links:
            href = (a.get("href") or "").strip().lower()
            if "orcid" in href or a.select_one("i.fa-orcid"):
                continue
            raw_text = _clean(" ".join(_visible_text_segments(a)))
            name_part = raw_text.split("/")[0].strip()
            if name_part:
                authors_parsed.append(name_part)
        if authors_parsed:
            res["authors"] = ", ".join(dict.fromkeys(authors_parsed))
    if not res.get("authors"):
        author_div = soup.select_one("div.author")
        if author_div:
            segments = _visible_text_segments(author_div, exclude_sup=True)
            joined = " ".join(segments)
            if any(d in joined for d in (",", ";", "，", "；")):
                res["authors"] = clean_authors_string(joined)
            elif segments:
                # KCI div.author 안에 <a> 없이 복수 <span> 등으로 저자가 나열된 경우 쉼표로 분리 보존
                clean_segs = [clean_bracket_annotations(seg) for seg in segments]
                res["authors"] = ", ".join(dict.fromkeys(s for s in clean_segs if s))

    # 학술지명
    journal_p = soup.select_one(".journalInfo p.jounal a")
    if journal_p:
        res["journal"] = _clean(journal_p.get_text())

    # 권/호/년도/페이지 (예: "2024, vol.65, pp. 283-311 (29 pages)")
    vol_p = soup.select_one(".journalInfo p.vol")
    if vol_p:
        vol_text = _clean(vol_p.get_text())
        m_year = re.search(r"(\d{4})", vol_text)
        if m_year:
            res["year"] = m_year.group(1)
        m_vol = re.search(r"vol\.?\s*(\d+)", vol_text, re.IGNORECASE)
        if m_vol:
            res["volume"] = m_vol.group(1)
        m_no = re.search(r"no\.?\s*(\d+)", vol_text, re.IGNORECASE)
        if m_no:
            res["issue"] = m_no.group(1)
        m_page = re.search(r"pp?\.?\s*([\d\s~-]+)", vol_text, re.IGNORECASE)
        if m_page:
            res["pages"] = _clean(m_page.group(1).split("(")[0])

    # 발행기관
    pub_p = soup.select_one(".journalInfo p.pub a")
    if pub_p:
        res["publisher"] = _clean(pub_p.get_text())

    # DOI
    doi_p = soup.select_one(".journalInfo p.doi a")
    if doi_p:
        res["doi"] = _clean(doi_p.get_text())

    # 국문 초록 우선
    kor_abst = soup.select_one("#korAbst")
    if kor_abst:
        res["abstract"] = _clean(kor_abst.get_text())
    elif soup.select_one("#engAbst") and not res["abstract"]:
        res["abstract"] = _clean(soup.select_one("#engAbst").get_text())


# ---------------- 2. RISS 전용 파서 ---------------- #
def _parse_riss(soup: BeautifulSoup, res: dict):
    # JSON-LD 우선 수집
    script_ld = soup.find("script", type="application/ld+json")
    if script_ld and script_ld.string:
        try:
            ld = json.loads(script_ld.string)
            if ld.get("headline"):
                res["title"] = _clean(ld["headline"])
            ld_author = ld.get("author")
            if isinstance(ld_author, list):
                ld_names = [
                    _clean(a.get("name", "")) if isinstance(a, dict) else _clean(str(a))
                    for a in ld_author
                ]
                ld_names = [n for n in ld_names if n]
                if ld_names:
                    res["authors"] = ", ".join(dict.fromkeys(ld_names))
            elif isinstance(ld_author, dict) and ld_author.get("name"):
                res["authors"] = _clean(ld_author["name"])
            elif isinstance(ld_author, str) and ld_author.strip():
                res["authors"] = _clean(ld_author)
            if ld.get("publisher", {}).get("name"):
                res["publisher"] = _clean(ld["publisher"]["name"])
            if ld.get("datePublished"):
                res["year"] = str(ld["datePublished"]).strip()
            if ld.get("isPartOf", {}).get("name"):
                res["journal"] = _clean(ld["isPartOf"]["name"])
        except Exception:
            pass

    # 제목 파싱 (ex: "제목 = The English Title...") -> '=' 뒷부분 영문 제목은 전면 배제
    title_el = soup.select_one("div.thesisInfoTop h3.title")
    if title_el:
        full_title = _clean(title_el.get_text())
        if "=" in full_title:
            res["title"] = full_title.split("=", 1)[0].strip()
        elif not res["title"]:
            res["title"] = full_title

    # 서지 정보 상세 항목 리스트 파싱
    for li in soup.select("div.infoDetailL > ul > li"):
        strong = li.select_one("span.strong")
        if not strong:
            continue
        key = _clean(strong.get_text())
        val_div = li.select_one("div")
        if not val_div:
            continue
        val = _clean(val_div.get_text())

        if "저자" in key and not res["authors"]:
            author_links = [_clean(a.get_text()) for a in val_div.select("a") if _clean(a.get_text())]
            res["authors"] = ", ".join(dict.fromkeys(author_links)) if author_links else val
        elif "발행기관" in key and not res["publisher"]:
            res["publisher"] = val
        elif "학술지명" in key and not res["journal"]:
            res["journal"] = val
        elif "권호사항" in key:
            m_vol = re.search(r"Vol\.?\s*([^\s\[\]]+)", val, re.IGNORECASE)
            if m_vol:
                v = m_vol.group(1).replace("-", "").strip()
                if v and v != "0":
                    res["volume"] = v
            m_issue = re.search(r"No\.?\s*([^\s\[\]]+)", val, re.IGNORECASE)
            if m_issue:
                i = m_issue.group(1).replace("-", "").strip()
                if i and i != "0":
                    res["issue"] = i
        elif "발행연도" in key and not res["year"]:
            m_year = re.search(r"(\d{4})", val)
            if m_year:
                res["year"] = m_year.group(1)
        elif "수록면" in key and not res["pages"]:
            res["pages"] = val.split("(")[0].strip()
        elif "작성언어" in key and not res.get("language"):
            # [언어 감사] 종전에는 "한국어"/"영어" 같은 한글 표기를 그대로 저장해
            # ISO 코드("ko"/"en")와 섞였다. 정규화 SSOT 를 거쳐 코드로 통일한다.
            res["language"] = normalize_language(val)
        elif "자료형태" in key and not res.get("doc_type"):
            clean_val = val.lower()
            if "학술저널" in val or "학술지" in val or "정기간행물" in val:
                res["doc_type"] = "journal"
            elif "학위" in val:
                res["doc_type"] = "thesis"
            elif "단행본" in val or "도서" in val:
                res["doc_type"] = "book"
            elif "연구보고서" in val or "보고서" in val or "한국연구재단" in val or "nrf" in clean_val:
                res["doc_type"] = "report"
            elif "학회" in val or "학술대회" in val or "발표" in val:
                res["doc_type"] = "conference"
            else:
                res["doc_type"] = "other"

    # 초록 탐색
    if not res["abstract"]:
        abs_el = soup.select_one("#abs1, #abs2, div.additionalInfo div.textWrap")
        if abs_el:
            res["abstract"] = _clean(abs_el.get_text())


# ---------------- 3. DBpia 전용 파서 ---------------- #
def _parse_dbpia(soup: BeautifulSoup, res: dict):
    # DOM에서 수록면, 저자 보정
    if not res["pages"]:
        for dl in soup.select("dl.thesisDetail__basicInfo__item"):
            dt = dl.select_one("dt")
            dd = dl.select_one("dd")
            if dt and dd and "수록면" in dt.get_text():
                m = re.search(r"(\d+\s*-\s*\d+)", dd.get_text())
                if m:
                    res["pages"] = _clean(m.group(1))

    # [핵심 보강] 헤더에 citation_volume과 citation_issue가 둘 다 비어있는 경우
    # 1) script의 gtag 이벤트('type': '권호', 'type_value': '철학연구 제159집') 파싱
    # 2) 본문 DOM의 권호 정보 보조 파싱
    if not res.get("volume") and not res.get("issue"):
        soup_str = str(soup)
        m_gtag = re.search(r"['\"]type['\"]\s*:\s*['\"]권호['\"]\s*,\s*['\"]type_value['\"]\s*:\s*['\"]([^'\"]+)['\"]", soup_str)
        raw_vois = ""
        if m_gtag:
            raw_vois = _clean(m_gtag.group(1))
        else:
            # DOM 셀렉터 보조 탐색
            for el in soup.select(".thesisDetail__basicInfo__item, .thesisDetail__volume, .volumeInfo"):
                txt = _clean(el.get_text())
                if any(w in txt for w in ["권", "호", "집", "Vol", "No"]):
                    raw_vois = txt
                    break

        if raw_vois:
            # Use unified normalize_volume_issue on raw string
            from backend.journal_normalizer import normalize_volume_issue
            norm = normalize_volume_issue(raw_vois, None, threshold=7)
            if norm["vol"]:
                res["volume"] = norm["vol"]
            if norm["issue"]:
                res["issue"] = norm["issue"]
            elif not res["volume"]:
                m_num = re.search(r'(\d+)', raw_vois)
                if m_num:
                    res["issue"] = m_num.group(1)


# ---------------- 4. KISS 전용 파서 ---------------- #
def _parse_kiss(soup: BeautifulSoup, res: dict):
    # 본문 DOM 셀렉터 및 Highwire 태그를 우선하고, og:title은 꼬리표(학술지, 발행기관) 추출용 보조로만 활용
    og_title = soup.find("meta", property="og:title")
    if og_title and og_title.get("content"):
        raw_og = og_title["content"].strip()
        # KISS의 og:title 맨 끝은 항상 "- KISS"로 끝남
        if raw_og.endswith(" - KISS"):
            raw_og = raw_og[:-7].strip()
        parts = [p.strip() for p in raw_og.split(" - ") if p.strip()]
        if len(parts) >= 3:
            # 마지막은 발행기관, 그 앞은 학술지
            if not res["publisher"]:
                res["publisher"] = parts[-1]
            if not res["journal"]:
                res["journal"] = parts[-2]
            if not res["title"]:
                # 앞쪽 부분들이 논문명 및 부제
                full_title = " - ".join(parts[:-2])
                res["title"] = full_title
        elif len(parts) >= 1 and not res["title"]:
            res["title"] = parts[0]

    # 본문 DOM 셀렉터 Fallback
    if not res["title"]:
        tit_el = soup.select_one("h3.art_title, .pub_tit, h2.title")
        if tit_el:
            res["title"] = _clean(tit_el.get_text())

    if not res["abstract"]:
        desc = soup.find("meta", attrs={"name": "description"})
        if desc and desc.get("content"):
            res["abstract"] = _clean(desc["content"])


# ---------------- 5. e-Article 전용 파서 ---------------- #
def _parse_earticle(soup: BeautifulSoup, res: dict):
    if not res["title"]:
        title_el = soup.select_one(".article-title, .view_tit, h2.tit")
        if title_el:
            res["title"] = _clean(title_el.get_text())

    # 본문 DOM에 풀버전 초록이 있으면 메타태그 요약보다 우선 채택
    abs_el = soup.select_one(".article-abstract, .view_abstract, .txt_abstract")
    if abs_el:
        dom_abst = _clean(abs_el.get_text())
        if len(dom_abst) > len(res.get("abstract") or ""):
            res["abstract"] = dom_abst


# ---------------- 6. 교보 스콜라 (Kyobo Scholar) 전용 파서 ---------------- #
def _parse_scholar(soup: BeautifulSoup, res: dict):
    # DOM .info_area 에서 발행기관, 저널명, 권호사항 보충
    info_area = soup.select_one(".info_area, .view_info, .pub_info, .detail_info, .thesis_info")
    if info_area:
        text_lines = [l.strip() for l in info_area.get_text("\n").splitlines() if l.strip()]
        links = info_area.find_all("a")
        link_texts = [_clean(a.get_text()) for a in links if _clean(a.get_text())]

        # 1. 발행기관 (첫 번째 링크 또는 첫 번째 라인)
        if not res.get("publisher"):
            for cand in link_texts + text_lines:
                if any(w in cand for w in ["학회", "연구원", "연구소", "연구회", "대학교", "센터", "협회"]):
                    res["publisher"] = cand
                    break

        # 2. 권호수 보충 (예: '0(117)', '제202집', '65(0)')
        if not res.get("volume") and not res.get("issue"):
            for cand in link_texts + text_lines:
                if re.search(r'\b\d+\s*\(\s*\d+\s*\)|제?\s*\d+\s*[권호집]|Vol|No', cand, re.IGNORECASE):
                    norm = normalize_volume_issue(cand, None, threshold=7)
                    if norm["vol"]:
                        res["volume"] = norm["vol"]
                    if norm["issue"]:
                        res["issue"] = norm["issue"]
                    if res["volume"] or res["issue"]:
                        break


# ---------------- 7. KoreaScholar (한국학술정보) 전용 파서 ---------------- #
def _parse_koreascholar(soup: BeautifulSoup, res: dict):
    # 발행기관 보충 (.pub)
    if not res.get("publisher"):
        pub_el = soup.select_one("div.pub, .publisher, .pub_name")
        if pub_el:
            cand_pub = _clean(pub_el.get_text().split("(")[0])
            if cand_pub:
                res["publisher"] = cand_pub


def clean_duplicate_subtitles(title: str) -> str:
    """
    DBpia 등 학술 플랫폼 메타데이터 납본 과정에서 발생하는 중복 부제 아티팩트
    (예: '주제목: 부제목: 부제목' 또는 '주제목 - 부제목 - 부제목')를 감지하여 정제합니다.
    """
    if not title:
        return ""
    t = title.strip()
    for delim in [':', ' - ', ' \u2013 ', ' \u2014 ', ' \u2015 ']:
        if delim in t:
            parts = t.split(delim)
            cleaned = []
            for p in parts:
                ps = p.strip()
                if not ps:
                    continue
                if cleaned and cleaned[-1].strip().lower() == ps.lower():
                    continue
                cleaned.append(ps)
            if len(cleaned) < len(parts):
                t = (': ' if delim == ':' else delim).join(cleaned)
    return t


def _normalize_scraped_data(res: dict):
    """
    플랫폼별 파싱 후 공통 전역 정제 규칙 적용:
    1. 저자/학술지명/발행기관 병기 괄호(영문, 한자) 전역 제거
    2. 권호수 0 무효화 및 Vol. 1 No. 96 통권 정규화
    3. 무효한 부제목(쉼표, 1글자 기호, 순수 영문 등) 배제
    """
    # 1. 저자 목록 병기 괄호 전역 정제
    if res.get("authors"):
        res["authors"] = clean_authors_string(res["authors"])

    # 2. 학술지명 및 발행기관 영문/한자 병기 괄호 전역 정제
    if res.get("journal"):
        res["journal"] = clean_bracket_annotations(res["journal"])
    if res.get("publisher"):
        res["publisher"] = clean_bracket_annotations(res["publisher"])

    # 3. 권호수 정규화 (전역 journal_normalizer 연동)
    norm = normalize_volume_issue(res.get("volume"), res.get("issue"), threshold=7)
    res["volume"] = norm["vol"]
    res["issue"] = norm["issue"]

    # 3.5 제목에서 부제(subtitle) 자동 분리 (C-11)
    if res.get("title") and not res.get("subtitle"):
        from backend.metadata_extractor import parse_title_and_subtitle
        t_parsed, sub_parsed = parse_title_and_subtitle(res["title"])
        if sub_parsed:
            res["title"] = t_parsed
            res["subtitle"] = sub_parsed

    # 4. 부제목 정제 (쉼표나 기호만 있거나 순수 영문인 경우 제거)
    sub = (res.get("subtitle") or "").strip()
    if sub:
        stripped = sub.strip(" ,-–—―:;\"'")
        if not stripped or len(stripped) <= 1:
            res["subtitle"] = ""
        elif res.get("title") and re.search(r'[가-힣]', res["title"]) and not re.search(r'[가-힣]', sub):
            res["subtitle"] = ""
        else:
            res["subtitle"] = stripped

    # 5. 제목 내 중복 부제 아티팩트 정제 (DBpia 등에서 '제목: 부제: 부제' 버그 자동 해결)
    if res.get("title"):
        res["title"] = clean_duplicate_subtitles(res["title"])

    # 6. 자료 유핕(doc_type) 자동추론 및 보영
    if not res.get("doc_type"):
        if res.get("journal") or res.get("issn") or res.get("volume") or res.get("issue"):
            res["doc_type"] = "journal"
        elif res.get("isbn"):
            res["doc_type"] = "book"


MAX_SCRAPE_BYTES = 5 * 1024 * 1024  # 5MB response body cap

_local_dns = threading.local()
_orig_socket_getaddrinfo = socket.getaddrinfo
_dns_ctx_lock = threading.RLock()
_dns_ctx_depth = 0
_dns_ctx_saved_getaddrinfo = None


def _thread_aware_getaddrinfo(host, port, *args, **kwargs):
    if getattr(_local_dns, "active", False):
        pin_cache = getattr(_local_dns, "pin_cache", None)
        if pin_cache is None:
            pin_cache = {}
            _local_dns.pin_cache = pin_cache
        key = (str(host).lower(), port)
        if key in pin_cache:
            return pin_cache[key]

        base_fn = getattr(_local_dns, "base_getaddrinfo", _orig_socket_getaddrinfo)
        res = base_fn(host, port, *args, **kwargs)
        for entry in res:
            ip_str = entry[4][0]
            ip_obj = ipaddress.ip_address(ip_str)
            mapped_v4 = getattr(ip_obj, "ipv4_mapped", None)
            for check_ip in ((ip_obj, mapped_v4) if mapped_v4 else (ip_obj,)):
                if (
                    check_ip.is_loopback
                    or check_ip.is_private
                    or check_ip.is_link_local
                    or check_ip.is_reserved
                    or check_ip.is_multicast
                    or check_ip.is_unspecified
                ):
                    raise requests.RequestException(
                        f"보안 정책상 내부망 또는 로컬 주소({ip_str})로의 요청은 허용되지 않습니다."
                    )

        pin_cache[key] = res
        return res

    return _orig_socket_getaddrinfo(host, port, *args, **kwargs)


socket.getaddrinfo = _thread_aware_getaddrinfo


@contextlib.contextmanager
def pinned_dns_context():
    """
    Thread-safe DNS pinning context manager (SEC-06, DOM-07, SEC-P2-04).
    1. Resolves hostname and validates all addresses against private/loopback/link-local/multicast IP ranges.
    2. Pins the exact verified IP per thread for all connections (eliminating DNS rebinding TOCTOU without blocking concurrent threads).
    3. Synchronizes global socket.getaddrinfo swap/restore via refcount + lock to prevent concurrent restore races.
    """
    global _dns_ctx_depth, _dns_ctx_saved_getaddrinfo
    with _dns_ctx_lock:
        if _dns_ctx_depth == 0:
            prev_getaddrinfo = socket.getaddrinfo
            if prev_getaddrinfo is not _thread_aware_getaddrinfo:
                _dns_ctx_saved_getaddrinfo = prev_getaddrinfo
                socket.getaddrinfo = _thread_aware_getaddrinfo
            else:
                _dns_ctx_saved_getaddrinfo = None
        _local_dns.base_getaddrinfo = _dns_ctx_saved_getaddrinfo or _orig_socket_getaddrinfo
        _dns_ctx_depth += 1
    _local_dns.pin_cache = {}
    _local_dns.active = True
    try:
        yield
    finally:
        _local_dns.active = False
        _local_dns.pin_cache = {}
        with _dns_ctx_lock:
            _dns_ctx_depth = max(0, _dns_ctx_depth - 1)
            if _dns_ctx_depth == 0 and _dns_ctx_saved_getaddrinfo is not None:
                socket.getaddrinfo = _dns_ctx_saved_getaddrinfo
                _dns_ctx_saved_getaddrinfo = None


def _matches_domain(netloc: str, target_domain: str) -> bool:
    """Checks if netloc matches target_domain or is a subdomain of target_domain (prevents evilkci.go.kr bypass, DOM-10)."""
    clean_host = (netloc or "").split(":")[0].strip().lower()
    return clean_host == target_domain or clean_host.endswith("." + target_domain)


def _detect_charset_and_decode(response: requests.Response, raw_bytes: bytes) -> str:
    """
    Decodes HTML body prioritizing explicit Content-Type and HTML meta charset tags
    before falling back to apparent_encoding (DOM-12).
    """
    # 1. Content-Type header explicit charset
    ct = response.headers.get("content-type", "").lower()
    m = re.search(r'charset\s*=\s*([a-zA-Z0-9_\-]+)', ct)
    if m:
        c = m.group(1).strip().lower()
        encoding_candidate = "utf-8" if "utf" in c else ("cp949" if c in ("euc-kr", "euckr", "cp949") else c)
        try:
            return raw_bytes.decode(encoding_candidate)
        except Exception:
            pass

    # 2. HTML meta charset in first 4KB
    head_bytes = raw_bytes[:4096].lower()
    m2 = re.search(rb'<meta[^>]+charset=[\'"]?([a-zA-Z0-9_\-]+)', head_bytes)
    if m2:
        try:
            c = m2.group(1).decode("ascii", errors="ignore").strip().lower()
            encoding_candidate = "utf-8" if "utf" in c else ("cp949" if c in ("euc-kr", "euckr", "cp949") else c)
            return raw_bytes.decode(encoding_candidate)
        except Exception:
            pass

    # 3. Response encoding if not default fallback (ISO-8859-1 / ASCII)
    enc = response.encoding
    if enc and enc.lower() not in ("iso-8859-1", "ascii"):
        try:
            return raw_bytes.decode(enc)
        except Exception:
            pass

    # 4. Apparent encoding fallback
    fallback_enc = response.apparent_encoding or "utf-8"
    try:
        return raw_bytes.decode(fallback_enc)
    except Exception:
        return raw_bytes.decode("utf-8", errors="replace")


def _validate_safe_external_url(url_str: str) -> Optional[str]:
    """Blocks non-HTTP(S) schemes and private/loopback/link-local/reserved IP targets (SSRF guard)."""
    parsed = urlparse(url_str)
    if parsed.scheme.lower() not in ("http", "https"):
        return "지원되지 않는 프로토콜입니다 (http:// 또는 https://만 허용)."
    hostname = (parsed.hostname or "").strip().lower()
    if not hostname or "." not in hostname or hostname in ("localhost", "localhost.localdomain"):
        return "올바른 외부 웹 URL 형식이 아닙니다."
    try:
        addr_infos = socket.getaddrinfo(hostname, parsed.port or (443 if parsed.scheme.lower() == "https" else 80))
        for info in addr_infos:
            ip_str = info[4][0]
            ip_obj = ipaddress.ip_address(ip_str)
            mapped_v4 = getattr(ip_obj, "ipv4_mapped", None)
            for check_ip in ((ip_obj, mapped_v4) if mapped_v4 else (ip_obj,)):
                if (
                    check_ip.is_loopback
                    or check_ip.is_private
                    or check_ip.is_link_local
                    or check_ip.is_reserved
                    or check_ip.is_multicast
                    or check_ip.is_unspecified
                ):
                    return "보안 정책상 내부망 또는 로컬 주소로의 요청은 허용되지 않습니다."
    except socket.gaierror:
        return "도메인 주소를 확인할 수 없습니다."
    except Exception:
        return "유효하지 않은 URL 주소입니다."
    return None


# ---------------- 메인 스크래퍼 함수 ---------------- #
def scrape_paper_metadata(url: str, timeout: int = 12) -> dict:
    """
    단일 논문 상세 URL을 전달받아 구조화된 서지정보 딕셔너리로 반환합니다.
    대학 도서관 외부접속(EZproxy) URL은 순수 공식 원본 URL로 자동 복원 후 스크랩합니다.
    """
    result = _get_base_template()

    if not url or not url.strip():
        result["error"] = "URL이 입력되지 않았습니다."
        return result

    # 1. 도서관 외부접속 URL 디프록시 복원
    clean_url = deproxy_academic_url(url.strip())

    parsed_url = urlparse(clean_url)
    if not parsed_url.netloc or "." not in parsed_url.netloc:
        result["error"] = "올바른 웹 URL 형식이 아닙니다 (예: https://www.kci.go.kr/...)."
        return result

    ssrf_err = _validate_safe_external_url(clean_url)
    if ssrf_err:
        result["error"] = ssrf_err
        return result

    # DOI URL인 경우 DOI 식별자 사전 추출 및 URL 필드 중복 방지
    if is_doi_url(clean_url):
        doi_m = re.search(r"10\.\d{4,9}/[-._;()/:A-Za-z0-9]+", clean_url)
        if doi_m:
            result["doi"] = doi_m.group(0).rstrip(".,;")
        result["url"] = ""
    else:
        result["url"] = clean_url

    html_text = ""
    final_url = clean_url
    try:
        current_url = clean_url
        max_redirects = 3
        with pinned_dns_context():
            for _hop in range(max_redirects + 1):
                with SCRAPER_SESSION.get(current_url, headers=HEADERS, timeout=timeout, stream=True, allow_redirects=False) as response:
                    if response.status_code in (301, 302, 303, 307, 308):
                        loc = response.headers.get("Location")
                        if not loc:
                            result["error"] = "리다이렉트 응답에 대상 주소(Location)가 없습니다."
                            return result
                        next_url = urljoin(current_url, loc.strip())
                        parsed_next = urlparse(next_url)
                        if parsed_next.scheme.lower() not in ("http", "https"):
                            result["error"] = f"허용되지 않은 프로토콜({parsed_next.scheme})로의 리다이렉트는 차단되었습니다."
                            return result
                        redir_err = _validate_safe_external_url(next_url)
                        if redir_err:
                            result["error"] = redir_err
                            return result
                        logger.info(f"[Scraper] Redirecting ({response.status_code}): {current_url} -> {next_url}")
                        current_url = next_url
                        continue

                    response.raise_for_status()

                    final_url = response.url or current_url
                    if final_url:
                        redir_err = _validate_safe_external_url(final_url)
                        if redir_err:
                            result["error"] = redir_err
                            return result

                    # 만약 doi.org에서 실제 학술지 웹페이지로 리다이렉트되었다면 그 최종 공식 URL을 채택
                    if is_doi_url(clean_url) and final_url and not is_doi_url(final_url):
                        result["url"] = final_url

                    # M-14: Content-Length 사전 검사 (허용 한도 초과 시 스트리밍 청크 수신 전 조기 거부)
                    cl_hdr = response.headers.get("Content-Length")
                    if cl_hdr:
                        try:
                            if int(cl_hdr) > MAX_SCRAPE_BYTES:
                                result["error"] = f"웹페이지 헤더에 선언된 콘텐츠 크기({int(cl_hdr)} bytes)가 허용 한도(5MB)를 초과하여 중단되었습니다."
                                return result
                        except (ValueError, TypeError):
                            pass

                    chunks = []
                    downloaded = 0
                    for chunk in response.iter_content(chunk_size=65536):
                        if chunk:
                            downloaded += len(chunk)
                            if downloaded > MAX_SCRAPE_BYTES:
                                result["error"] = "웹페이지 응답 크기가 허용 한도(5MB)를 초과하여 중단되었습니다."
                                return result
                            chunks.append(chunk)
                    raw_bytes = b"".join(chunks)

                    html_text = _detect_charset_and_decode(response, raw_bytes)
                    break
            else:
                result["error"] = "리다이렉트 횟수가 허용 한도(3회)를 초과했습니다."
                return result

    except requests.exceptions.Timeout:
        result["error"] = "웹사이트 응답 시간이 초과되었습니다 (Timeout)."
        return result
    except requests.exceptions.HTTPError as e:
        status_code = getattr(e.response, "status_code", "Error")
        result["error"] = f"웹페이지 접근 실패 (HTTP {status_code}). 접근 권한이 없거나 페이지가 존재하지 않습니다."
        return result
    except requests.RequestException as e:
        result["error"] = f"네트워크 통신 오류: {str(e)}"
        return result

    try:
        soup = BeautifulSoup(html_text, "html.parser")
        effective_url = deproxy_academic_url(final_url or current_url)
        domain = urlparse(effective_url).netloc.lower() or parsed_url.netloc.lower()

        # 도메인 판별 및 소스 지정 (DOM-10)
        if _matches_domain(domain, "kci.go.kr"):
            result["source_site"] = "KCI"
            _parse_kci(soup, result)
            _parse_highwire_and_dc(soup, result)  # 비어있는 필드만 메타태그로 채움
        else:
            # 타 플랫폼은 메타태그 우선 수집 후 플랫폼별 보정
            _parse_highwire_and_dc(soup, result)
            if _matches_domain(domain, "riss.kr"):
                result["source_site"] = "RISS"
                _parse_riss(soup, result)
            elif _matches_domain(domain, "dbpia.co.kr"):
                result["source_site"] = "DBpia"
                _parse_dbpia(soup, result)
            elif _matches_domain(domain, "kstudy.com") or _matches_domain(domain, "kiss.kstudy.com"):
                result["source_site"] = "KISS"
                _parse_kiss(soup, result)
            elif _matches_domain(domain, "earticle.net"):
                result["source_site"] = "e-Article"
                _parse_earticle(soup, result)
            elif _matches_domain(domain, "kyobobook.co.kr") or "scholar" in domain:
                result["source_site"] = "Scholar"
                _parse_scholar(soup, result)
            elif _matches_domain(domain, "koreascholar.com"):
                result["source_site"] = "KoreaScholar"
                _parse_koreascholar(soup, result)
            elif _matches_domain(domain, "kerd.co.kr"):
                result["source_site"] = "KERD"
            else:
                result["source_site"] = "Web"
                # 일반 웹사이트 Fallback: og:title 등
                if not result["title"]:
                    og_title = soup.find("meta", property="og:title")
                    if og_title and og_title.get("content"):
                        result["title"] = _clean(og_title["content"])
                if not result["title"] and soup.title:
                    result["title"] = _clean(soup.title.get_text())

        # 공통 정규화 및 필터링 적용 (저자/학술지 괄호 병기 제거, 권호 정규화 등)
        _normalize_scraped_data(result)

        # 유효성 검증
        has_academic_meta = bool(result["authors"] or result["journal"] or result["year"] or result["doi"])
        if result["title"]:
            if result["source_site"] == "Web" and not has_academic_meta:
                result["error"] = "일반 웹페이지입니다. 학술 논문 메타데이터(저자, 학술지 등)를 확인할 수 없습니다."
            else:
                result["success"] = True
        else:
            result["error"] = (
                "지원하지 않는 웹페이지이거나 논문 서지정보(제목 등)를 추출할 수 없습니다. "
                "(지원 대상: KCI, RISS, DBpia, KISS, e-Article 등)"
            )

    except Exception as e:
        result["error"] = f"서지정보 파싱 중 오류 발생: {str(e)}"

    return result


def scrape_or_lookup_metadata(query: str, timeout: int = 12) -> Dict[str, Any]:
    """
    URL(단일 또는 다중, 대학 외부접속 프록시 포함) 또는 DOI 식별자를 자동 감지하여 서지정보를 스크랩/조회합니다.
    """
    cleaned_query = (query or "").strip()
    if not cleaned_query:
        return {
            "success": False,
            "error": "URL 또는 DOI를 입력하세요.",
            "type": "none",
            "all_urls": [],
            "data": _get_base_template(),
        }

    # 1. 다중/단일 URL 추출 및 대학 외부접속 자동 디프록시
    urls = extract_urls_from_text(cleaned_query)

    # 2. 만약 URL이 없고 순수 DOI 형태인 경우, https://doi.org/{doi} URL로 간주하여 1순위로 국내 랜딩 페이지 스크래핑 시도
    doi_match = re.search(r"(10\.\d{4,9}/[-._;()/:A-Za-z0-9]+)", cleaned_query)
    if not urls and doi_match:
        urls = [f"https://doi.org/{doi_match.group(1)}"]

    if not urls:
        return {
            "success": False,
            "type": "invalid",
            "all_urls": [],
            "data": _get_base_template(),
            "error": "유효한 논문 상세 페이지 URL 또는 DOI 형식이 아닙니다.",
        }

    # 첫 번째 URL로 스크래핑 시도
    primary_url = urls[0]
    scraped = scrape_paper_metadata(primary_url, timeout=timeout)
    
    # URL 필드 중복 방지: all_urls에서 순수 doi.org 링크는 제외하고 실제 학술 웹페이지 링크만 보존
    academic_urls = [u for u in urls if not is_doi_url(u)]
    if scraped.get("url") and not is_doi_url(scraped["url"]) and scraped["url"] not in academic_urls:
        academic_urls.append(scraped["url"])
    scraped["all_urls"] = academic_urls

    # 만약 입력 쿼리 내에 명시적인 DOI가 있었다면, 스크랩 결과의 DOI가 비어있을 때 보완
    if doi_match and not scraped.get("doi"):
        scraped["doi"] = doi_match.group(1)

    # 웹 스크래핑(랜딩 페이지)에 실패했지만 쿼리 또는 URL/결과 내에 유효한 DOI가 확인된 경우
    # -> Crossref API fallback 처리를 위해 type: "doi"로 반환
    candidate_doi = scraped.get("doi") or (doi_match.group(1) if doi_match else None)
    if not scraped.get("success") and candidate_doi:
        return {
            "success": False,
            "type": "doi",
            "doi": candidate_doi,
            "all_urls": academic_urls,
            "data": None,
            "error": scraped.get("error"),
        }

    return {
        "success": scraped.get("success", False),
        "type": "url",
        "primary_url": academic_urls[0] if academic_urls else "",
        "all_urls": academic_urls,
        "source_site": scraped.get("source_site", "Unknown"),
        "data": scraped,
        "error": scraped.get("error"),
    }
