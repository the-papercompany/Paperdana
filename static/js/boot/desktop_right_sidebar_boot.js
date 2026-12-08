// 우측 사이드바 단계(#appSidebarRight) 복원 — #appSidebarRight 안에서 실행
// FE-01 (261107 감사): 이전에는 HTML 인라인 <script> 였다. CSP 해시를 손으로 관리하다가
// 스크립트를 고칠 때 갱신이 누락되어 브라우저가 차단한 일이 있어(SEC-09 회귀) 외부 파일로 옮겼다.
// defer/async 없이 원래 위치에서 동기 로드되므로 첫 페인트 전에 실행되는 타이밍은 그대로다.

(function () {
  try {
    var stage = localStorage.getItem('paperdana_right_sidebar_stage');
    if (!stage) {
      var h = localStorage.getItem('paperdana_right_sidebar_hidden');
      stage = (h === 'true') ? '3' : '1';
    }
    var el = document.getElementById('appSidebarRight');
    if (el) {
      el.setAttribute('data-right-sidebar-stage', stage);
      if (stage === '3') {
        el.classList.remove('sidebar-expanded');
        el.classList.add('sidebar-hidden');
      } else if (stage === '1') {
        el.classList.remove('sidebar-hidden');
        el.classList.add('sidebar-expanded');
      } else {
        el.classList.remove('sidebar-hidden', 'sidebar-expanded');
      }
    }
    var dock = document.getElementById('rightPanelDock');
    if (dock) {
      dock.classList.toggle('is-expanded', stage === '1');
    }
  } catch (e) { }
})();
