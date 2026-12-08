# installer/ — 설치 파일 빌드 트리 (공개 SSOT)

이 디렉터리는 `Paperdana-Setup-vX.Y.Z.exe` 단일 설치 파일을 만드는 **빌드 로직의
단일 진실원(SSOT)**입니다. GitHub Actions(`.github/workflows/release.yml`)가
이 트리의 코드를 그대로 사용해 공개 릴리즈용 설치 파일을 빌드합니다.

## 구성 파일

| 파일 | 역할 |
|---|---|
| `build_installer.py` | 빌드 본체. 앱 런타임 트리 + 네이티브 실행기 + 오프라인 Python 런타임을 압축해 단일 `.exe` 생성 |
| `src/*.cs` | 설치·제거·실행기 스텁의 C# 소스 (Windows .NET Framework `csc.exe`로 컴파일) |
| `requirements-build.txt` | 빌더가 import하는 빌드 전용 의존성 (런타임 패키지와 무관) |
| `.gitignore` | 빌드 산출물(`dist/`, `bin/`, `.cache/`)은 추적하지 않음 |

## 빌드 입력의 고정에 관하여

- **uv** (오프라인 wheel 설치기): `build_installer.py` 상단의 `UV_VERSION` /
  `UV_SHA256` 로 버전과 체크섬이 고정되어 있습니다. 빌드 머신에 같은 버전의
  `uv.exe`가 없으면 고정 URL에서 받아 SHA-256을 검증한 뒤 사용합니다.
- **WebView2 SDK**: `WEBVIEW2_NUGET_VERSION` (1.0.4370.26) 고정.
- **Python 런타임**: 재배치 가능한 독립 실행형 CPython 3.12 빌드를 사용해
  `runtime/python/` 를 생성합니다.

> **출처 증명(provenance) ≠ 바이트 재현**: GitHub Actions 빌드는
> `actions/attest-build-provenance` 로 "이 설치 파일은 이 저장소의 이 태그
> 코드로 이 러너에서 만들어졌다"는 것을 증명합니다. 그러나 같은 코드·같은
> 입력으로도 다른 날 빌드하면 ZIP 내 타임스탬프·압축 순서 차이 등으로
> **바이트 단위가 다를 수 있습니다**. 다운로드 파일의 무결성 확인은
> 릴리스 페이지에 게시된 SHA-256 값, 또는 `gh attestation verify` 를
> 사용해 확인해 주세요.

## 로컬에서 재현해서 빌드하기

Windows 10/11 + Python 3.12(x64) 기준:

```bat
:: 1) 빌드 전용 의존성 설치 (별도 가상환경 권장)
pip install -r installer\requirements-build.txt

:: 2) 전체 설치 파일 빌드 (installer\dist\ 에 출력)
python installer\build_installer.py

:: 2-1) 출력 위치 지정
python installer\build_installer.py --out C:\temp\setup.exe

:: 3) 실행기만 빠르게 빌드 (개발·테스트용)
python installer\build_installer.py --launcher-only
```

참고:

- 비공개 개발 저장소에서는 이 트리가 루트의 `installer/` 에
  있고 앱 코드가 `app/` 에 있으므로, 빌더가 **경로를 자동 감지**해
  `app/` 을 앱 루트로 사용합니다. 공개 저장소 체크아웃에서는 저장소 루트
  자체가 앱 루트가 됩니다.
- 빌드 머신 이름·로컬 경로가 설치 파일에 섞이지 않는지 검증하는
  **개인정보 0건 전수 검사**가 빌드 중에 자동 실행됩니다. 공개 빌드는
  GitHub 러너(별도 컴퓨터)에서 돌아가므로 개발 PC 정보 혼입 자체가
  구조적으로 불가능합니다.
- 빌드 경로 재지정은 `PAPERDANA_APP_ROOT` / `PAPERDANA_SRC_DIR` /
  `PAPERDANA_DIST_DIR` / `PAPERDANA_CACHE_DIR` / `PAPERDANA_BIN_DIR` /
  `PAPERDANA_UV_LOCAL` 환경 변수로 가능합니다 (자동 감지 결과를 재정의).