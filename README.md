# Paperdana

인문학 공부를 위한 로컬 논문 PDF 관리 앱. 외부 서버 없이 내 PC 폴더 안에서만 동작합니다.

## 설치 및 실행

### Windows
- **Microsoft Store**: [Microsoft Store](https://apps.microsoft.com/detail/9NXRZ3PRJ9PX)에서 설치하면 새 버전이 자동으로 업데이트됩니다.
- **직접 설치 (`.exe`)**: [paperdana.com](https://paperdana.com/) 또는 [Releases](https://github.com/the-papercompany/Paperdana/releases/latest)에서 `Paperdana-Setup-vX.Y.Z.exe`를 내려받아 실행합니다. (Python 등 사전 설치 불필요)
- Windows SmartScreen 경고가 뜨면 `추가 정보` → `실행`을 선택합니다.

### macOS (Apple Silicon)
- [paperdana.com](https://paperdana.com/)에서 `Paperdana-vX.Y.Z-arm64.dmg`를 내려받아 설치합니다. (macOS 13 이상)
- 첫 실행 시 보안 경고가 뜨면 `시스템 설정 → 개인정보 보호 및 보안` 하단에서 `그래도 열기(또는 확인 없이 열기)`를 선택합니다.

### 소스 코드 (Python 3.11+)
```bash
python -m venv .venv
# Windows: .venv\Scripts\activate  |  macOS·Linux: source .venv/bin/activate
pip install -r requirements.txt
uvicorn backend.main:app --host 127.0.0.1 --port 8282
```

### Docker (`AMD64` · `ARM64`)

빈 폴더(예: `paperdana`) 안에 `docker-compose.yml`을 저장한 뒤 같은 폴더에서 실행합니다.
```yaml
services:
  paperdana:
    image: ghcr.io/the-papercompany/paperdana:latest
    container_name: paperdana
    restart: unless-stopped
    ports:
      # 이 PC에서만 열기: "127.0.0.1:8282:8282"
      # 같은 공유기(LAN)·NAS에서 접속: "8282:8282"
      - "8282:8282"
    environment:
      - TZ=Asia/Seoul
      # 필수: 8자 이상 원하는 비밀번호로 변경
      - PAPERDANA_ACCESS_TOKEN=change-me-at-least-8-chars
      # 선택: 리버스 프록시·Cloudflare 터널 도메인 사용 시 등록
      # - PAPERDANA_ALLOWED_HOSTS=paper.example.com
    volumes:
      - ./libraries:/data/libraries
      - ./host_config:/data/host_config
```

```bash
# 리눅스·NAS 최초 1회: 컨테이너 비루트 계정(appuser, UID 1000) 쓰기 권한 부여
mkdir -p libraries host_config
sudo chown -R 1000:1000 libraries host_config

# 실행 / 업데이트
docker compose up -d
docker compose pull && docker compose up -d
```

- 컨테이너 환경에서는 브라우저 접속도 원격으로 분류되므로 `PAPERDANA_ACCESS_TOKEN`(8자 이상) 설정이 필요합니다.
- 리버스 프록시나 Cloudflare 터널 등 도메인으로 접속할 때는 `PAPERDANA_ALLOWED_HOSTS`에 도메인을 쉼표로 등록하세요. (미등록 호스트는 421 차단)
- 단일 명령(`docker run`)으로 실행할 경우:
  ```bash
  docker run -d --name paperdana \
    -p 127.0.0.1:8282:8282 \
    -e TZ=Asia/Seoul \
    -e PAPERDANA_ACCESS_TOKEN=change-me-at-least-8-chars \
    -v ./libraries:/data/libraries \
    -v ./host_config:/data/host_config \
    ghcr.io/the-papercompany/paperdana:latest
  ```

## 연구실 공용 서고 운영

연구실 PC·NAS 1대를 중앙 서고로 두고 3계층 역할(`관리자` · `편집자` · `열람자`)을 분리해 운용할 수 있습니다. 관리자로 로그인한 뒤 앱의 **원격 접속 설정**에서 공용 서고 모드를 켜고 편집자·열람자 접속 키를 발급·관리할 수 있으며, 일반 구성원은 브라우저로 열람·인용 복사·패키지(`.zip`) 반출을 수행하고 개인 필기와 메모는 각자 로컬 Paperdana 서재에서 관리하는 흐름을 권장합니다.

처음부터 환경변수로 고정해 띄우고 싶다면 `docker-compose.yml`의 `environment:`(또는 `docker run` 옵션)에 아래 3줄을 추가합니다. *(Docker 환경에서는 전용 서버 모드가 기본 활성화됩니다.)*

```yaml
      - PAPERDANA_REMOTE_ARCHIVE_MODE=1
      - PAPERDANA_EDITOR_TOKEN=editor-key-at-least-8-chars
      - PAPERDANA_VIEWER_TOKEN=viewer-key-at-least-8-chars
```

- **클라우드 공유 폴더 다인 동시 실행 비권장**: Google Drive·OneDrive·Dropbox·SMB 공유 폴더에 서재를 두고 여러 명이 동시에 각 PC 앱으로 여는 방식은 서재 점유 잠금(`423 읽기 전용`) 충돌과 반복 재색인 부하가 발생합니다. 클라우드 폴더는 개인 PC 간 교대 사용 용도로만 쓰고, 다인 공용 서고는 중앙 서버(원격 서고 모드) 또는 패키지(`.zip`) 반출 방식을 사용하세요.

## 데이터 위치

기본 서재 경로는 `내 문서\Paperdana\내 페이퍼다나 서재`이며, 폴더 통째로 복사해 백업할 수 있습니다.

```text
[서재 폴더]/
├── papers/                     # 원본 PDF
├── attachments/                # 논문별 첨부 파일
└── data/
    ├── paperdana.db            # 서지·컬렉션·메모 DB
    ├── paperdana_database.xlsx # 엑셀 백업본
    └── db_backups/             # 자동 DB 백업
```

## 익명 사용 통계 (Opt-out)

- **수집:** 무작위 설치 ID(`UUIDv4`), 앱 버전, OS 종류, Docker 여부 (하루 최대 1회, `https://telemetry.paperdana.com/ping`)
- **비수집:** IP, 호스트명, 서재 경로, 논문·서지·메모·첨부파일 일체
- **해제:** 기본값은 켜짐이며 설치 화면, 앱 설정, 또는 `PAPERDANA_DISABLE_TELEMETRY=1`로 끌 수 있습니다. (비활성화 시 ID 미생성·무전송)

## 라이선스

GNU Affero General Public License v3.0 ([LICENSE](LICENSE))
