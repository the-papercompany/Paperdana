"""
Paperdana 추가 기능(add-on) 패키지.

추가 기능 하나 = 이 폴더 아래의 하위 폴더 하나 + 명세 파일 addon.json.
등록부(registry.py)가 명세를 읽고, 이 PC 의 설치 상태(host_config/server_config.json 의 addons)를 관리한다.
설계: docs/plan/261109-addon_foundation_and_ocr_rework_plan.md
"""
