// 좌측 사이드바 단계(#appSidebar) 복원 — #appSidebar 바로 뒤에서 실행
// FE-01 (261107 감사): 이전에는 HTML 인라인 <script> 였다. CSP 해시를 손으로 관리하다가
// 스크립트를 고칠 때 갱신이 누락되어 브라우저가 차단한 일이 있어(SEC-09 회귀) 외부 파일로 옮겼다.
// defer/async 없이 원래 위치에서 동기 로드되므로 첫 페인트 전에 실행되는 타이밍은 그대로다.

(function () {
  try {
    var s = Number(localStorage.getItem('paperdana_sidebar_stage')) || 1;
    var validS = (s === 2 || s === 3) ? s : 1;
    document.documentElement.setAttribute('data-left-sidebar-stage', String(validS));
    var el = document.getElementById('appSidebar');
    if (el && validS > 1) {
      el.setAttribute('data-sidebar-stage', validS);
      if (validS === 2) el.classList.add('sidebar-mini');
      else if (validS === 3) el.classList.add('sidebar-hidden', 'collapsed');
    }
  } catch (e) { }
})();
