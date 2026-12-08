# Paperdana (書架) - Official Container Image
FROM python:3.12-slim

LABEL org.opencontainers.image.title="Paperdana" \
      org.opencontainers.image.description="Local-first academic paper library and PDF reading workspace" \
      org.opencontainers.image.source="https://github.com/the-papercompany/Paperdana" \
      org.opencontainers.image.licenses="AGPL-3.0-only"

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PAPERDANA_DOCKER=1 \
    PAPERDANA_HOST_CONFIG_DIR=/data/host_config \
    PAPERDANA_LIBRARIES_DIR=/data/libraries \
    PAPERDANA_STATE_FILE=/data/host_config/state.json \
    PAPERDANA_SERVER_CONFIG_FILE=/data/host_config/server_config.json

WORKDIR /app

# 헬스체크용 curl 설치
RUN apt-get update && apt-get install -y --no-install-recommends \
    curl \
    && rm -rf /var/lib/apt/lists/*

# 런타임 필수 의존성 설치 (win32 전용 pystray는 환경 마커로 자동 제외)
COPY requirements.txt ./requirements.txt
RUN pip install --no-cache-dir -r requirements.txt

# 런타임 본체 복사 (내장 애드온 README.md / CHANGELOG.md 포함)
COPY backend/ ./backend/
COPY static/ ./static/
COPY LICENSE ./LICENSE

# 비루트 실행 계정 및 앱 폴더(/app)와 분리된 영속 볼륨(/data) 생성
RUN useradd -m -u 1000 appuser \
    && mkdir -p /data/libraries /data/host_config \
    && chown -R appuser:appuser /app /data

USER appuser

EXPOSE 8282

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
    CMD curl -f http://127.0.0.1:8282/api/system/ping || exit 1

# SEC-05 / D-7: 컨테이너 내부에서는 포트 포워딩 수신을 위해 0.0.0.0으로 바인딩하되,
# 호스트 노출 범위는 docker-compose.yml의 "127.0.0.1:8282:8282"가 통제합니다.
# 컨테이너 내부에서 본 호스트 브라우저는 비루프백(원격)으로 판정되므로
# PAPERDANA_ACCESS_TOKEN(8자 이상) 및 도메인 사용 시 PAPERDANA_ALLOWED_HOSTS를 지정하세요.
CMD ["uvicorn", "backend.main:app", "--host", "0.0.0.0", "--port", "8282"]
