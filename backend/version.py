"""
Paperdana single source of truth for versioning.
Follows Semantic Versioning: MAJOR.MINOR.PATCH
"""

__version__ = "0.17.4"
__build__ = "261211.0538"

__status__ = "alpha"  # "alpha" | "beta" | "rc" | "stable"

__title__ = "Paperdana"
__title_ko__ = "페이퍼다나"
__tagline_ko__ = "인문학 공부를 위한 논문 관리 앱"
__description__ = "Paperdana: A Local Paper Management App for Humanities"
__description_ko__ = f"{__title_ko__}: {__tagline_ko__}"
__shortcut_description__ = f"{__title_ko__} - {__tagline_ko__}"
__company_ko__ = "페이퍼컴퍼니"
__copyright__ = f"\u00A9 2026 {__company_ko__}"
__homepage_url__ = "https://paperdana.com"
__repo_url__ = "https://github.com/the-papercompany/Paperdana"

# 공개 릴리즈 시 사용자에게 보여줄 핵심 변경 사항 요약 (최대 5줄 내외 권장).
# 개발(dev) 작업 중에는 빈 튜플 () 로 두고, 퍼블릭 릴리즈 직전에만 작성한다.
# 앱 내 업데이트 확인 화면과 GitHub Releases 본문이 이 항목을 단일 진실원으로 공유한다.
__release_notes__ = (
    "상단 도구 모음 숨기기 및 자동 표시 지원",
    "확장 기능 설치 진행률 표시 및 화면 연동 개선",
    "시작 안정성 및 전반적 사용성 개선",
)
