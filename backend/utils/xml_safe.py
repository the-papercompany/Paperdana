"""
안전한 XML 파싱 공용 유틸리티 (SEC-P2-02).

외부 입력 XML/SVG/XMP 바이트를 표준 라이브러리 Expat 파서 레벨에서 검사하여
DOCTYPE / ENTITY 선언(Billion Laughs, XXE) 및 크기 초과를 일괄 차단합니다.
"""

from __future__ import annotations

import xml.etree.ElementTree as ET

DEFAULT_MAX_XML_BYTES = 50 * 1024 * 1024  # 50 MB


def safe_parse_xml_bytes(
    raw_bytes: bytes,
    entry_name: str = "",
    max_bytes: int = DEFAULT_MAX_XML_BYTES,
) -> ET.Element:
    """DOCTYPE/ENTITY 선언과 크기 상한을 차단하며 XML 바이트를 안전하게 파싱한다."""
    if not isinstance(raw_bytes, (bytes, bytearray, memoryview)):
        raise ValueError(f"유효하지 않은 XML 바이트 입력입니다 ({entry_name or 'xml'}).")
    raw = bytes(raw_bytes)
    if len(raw) > max_bytes:
        raise ValueError(f"XML 파일 크기가 허용 한도를 초과했습니다: {entry_name or 'xml'}")

    head_sample = raw[:4096].upper()
    if b"<!DOCTYPE" in head_sample or b"<!ENTITY" in head_sample:
        raise ValueError(
            f"보안 정책 위반: XML 내부에 허용되지 않는 DTD/ENTITY 선언이 포함되어 있습니다 ({entry_name or 'xml'})."
        )

    parser = ET.XMLParser()
    expat_parser = getattr(parser, "parser", None)
    if expat_parser is not None:
        label = entry_name or "xml"

        def _forbid_doctype(*_args):
            raise ValueError(
                f"보안 정책 위반: XML 내부에 허용되지 않는 DOCTYPE 선언이 포함되어 있습니다 ({label})."
            )

        def _forbid_entity(*_args):
            raise ValueError(
                f"보안 정책 위반: XML 내부에 허용되지 않는 ENTITY 선언이 포함되어 있습니다 ({label})."
            )

        expat_parser.StartDoctypeDeclHandler = _forbid_doctype
        expat_parser.EntityDeclHandler = _forbid_entity

    parser.feed(raw)
    return parser.close()
