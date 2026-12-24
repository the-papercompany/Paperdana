"""호환 re-export: 실제 라우터 정의는 backend.routers.account에 있다."""

from backend.routers.account import router

__all__ = ["router"]
