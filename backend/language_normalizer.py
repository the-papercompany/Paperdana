"""
Paperdana Language Normalizer (SSOT)
====================================

서지정보의 '언어(language)' 값을 단일 규격으로 정규화한다.

문제 배경(감사 결과):
- KCI 스크래퍼는 "한국어"/"영어"/"일본어" 같은 한글 표기를 저장했다.
- Google Books 는 "ko"/"en" 같은 ISO 639-1 코드를 저장했다.
- PDF 주입기는 값이 없으면 "ko" 를 기본값으로 썼다.
- 그 결과 DB 안에 서로 다른 표기가 섞여 비교/표시가 어긋났다.

정책(SSOT):
- 저장 형식은 **ISO 639-1 소문자 2자리 코드**를 표준으로 한다. (예: "ko", "en", "ja")
- 3자리(ISO 639-2/3) 코드와 한국어/영어 이름 표기는 모두 ISO 639-1 로 접는다.
- 매핑에 없는 값은 공백만 정리한 소문자 문자열을 그대로 보존한다(사용자 지정 언어 보호).
- 값이 비어 있으면 빈 문자열("")을 돌려준다.
"""

import re
from typing import Optional

# ISO 639-1 코드 <-> 허용 별칭(한글/영문 이름, 639-2/3 코드)
_LANGUAGE_ALIASES = {
    "ko": (
        "ko", "kor", "kr", "korean", "한국어", "국문", "한글", "한국어(korean)",
        "대한민국어", "남한어",
    ),
    "en": (
        "en", "eng", "english", "영어", "영문", "영어(english)", "미국어",
        "영국어",
    ),
    "ja": (
        "ja", "jp", "jpn", "japanese", "일본어", "일문", "일어",
        "日本語", "日語",
    ),
    "zh": (
        "zh", "zho", "chi", "chinese", "중국어", "중문", "중어",
        "漢語", "汉语", "中文",
    ),
    "fr": ("fr", "fra", "fre", "french", "프랑스어", "불어"),
    "de": ("de", "deu", "ger", "german", "독일어", "독어"),
    "es": ("es", "spa", "spanish", "스페인어", "서어"),
    "ru": ("ru", "rus", "russian", "러시아어", "노어"),
    "it": ("it", "ita", "italian", "이탈리아어", "이태리어"),
    "pt": ("pt", "por", "portuguese", "포르투갈어"),
    "ar": ("ar", "ara", "arabic", "아랍어"),
    "vi": ("vi", "vie", "vietnamese", "베트남어"),
    "th": ("th", "tha", "thai", "태국어"),
    "mn": ("mn", "mon", "mongolian", "몽골어"),
    "id": ("id", "ind", "indonesian", "인도네시아어"),
    "tr": ("tr", "tur", "turkish", "터키어"),
    "nl": ("nl", "nld", "dut", "dutch", "네덜란드어"),
    "pl": ("pl", "pol", "polish", "폴란드어"),
    "sv": ("sv", "swe", "swedish", "스웨덴어"),
}

# 별칭 -> ISO 639-1 역인덱스
_ALIAS_TO_CODE = {}
for _code, _aliases in _LANGUAGE_ALIASES.items():
    for _alias in _aliases:
        _ALIAS_TO_CODE[_alias.strip().lower()] = _code

# 표시용 한글 라벨(코드 기준). 상세 화면 등 UI 에서 사용한다.
_LANGUAGE_LABELS_KO = {
    "ko": "한국어",
    "en": "영어",
    "ja": "일본어",
    "zh": "중국어",
    "fr": "프랑스어",
    "de": "독일어",
    "es": "스페인어",
    "ru": "러시아어",
    "it": "이탈리아어",
    "pt": "포르투갈어",
    "ar": "아랍어",
    "vi": "베트남어",
    "th": "태국어",
    "mn": "몽골어",
    "id": "인도네시아어",
    "tr": "터키어",
    "nl": "네덜란드어",
    "pl": "폴란드어",
    "sv": "스웨덴어",
}


def normalize_language(value: Optional[object]) -> str:
    """
    임의의 언어 표기를 ISO 639-1 소문자 코드로 정규화한다.

    - "한국어", "Korean", "kor", "KO" -> "ko"
    - "영어", "eng", "EN" -> "en"
    - 매핑에 없는 값은 trim + lower 후 그대로 반환 (사용자 지정 언어 보존)
    - None/빈 값 -> ""
    """
    if value is None:
        return ""
    text = str(value).strip()
    if not text:
        return ""

    key = text.lower()
    if key in _ALIAS_TO_CODE:
        return _ALIAS_TO_CODE[key]

    # "한국어 (Korean)" 처럼 부가 표기가 붙은 경우 첫 토큰/괄호 앞부분으로 재시도
    head = key.split("(")[0].split("/")[0].split(",")[0].strip()
    if head and head in _ALIAS_TO_CODE:
        return _ALIAS_TO_CODE[head]

    # "ko-KR" / "en_US" / "kor-KR" / "zho-Hant" 같은 로케일 태그 -> 주 언어 코드만 취한다 (DOM-15).
    if "-" in key or "_" in key:
        primary = re.split(r"[-_]", key, maxsplit=1)[0].strip()
        if primary in _ALIAS_TO_CODE:
            return _ALIAS_TO_CODE[primary]

    return key


def language_label(value: Optional[object]) -> str:
    """
    언어 값을 사람이 읽는 한글 라벨로 변환한다. (상세 화면 표시용)

    - "ko"/"한국어" -> "한국어"
    - "en"/"eng" -> "영어"
    - 매핑에 없으면 정규화된 원본 문자열을 그대로 반환
    """
    code = normalize_language(value)
    if not code:
        return ""
    return _LANGUAGE_LABELS_KO.get(code, code)


def supported_language_codes() -> list:
    """UI 선택지 구성용 ISO 639-1 코드 목록 (표시 순서 고정)."""
    return list(_LANGUAGE_LABELS_KO.keys())
