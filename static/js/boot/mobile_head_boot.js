// 모바일 <head> 부트스트랩: 테마·썸네일 반전을 첫 페인트 전에 적용
// FE-01 (261107 감사): 이전에는 HTML 인라인 <script> 였다. CSP 해시를 손으로 관리하다가
// 스크립트를 고칠 때 갱신이 누락되어 브라우저가 차단한 일이 있어(SEC-09 회귀) 외부 파일로 옮겼다.
// defer/async 없이 원래 위치에서 동기 로드되므로 첫 페인트 전에 실행되는 타이밍은 그대로다.

(function () {
  try {
    var cookieMatch = document.cookie.match(/(?:^|;\s*)paperdana_theme=([^;]+)/);
    var cookieTheme = cookieMatch ? decodeURIComponent(cookieMatch[1]) : null;
    var localTheme = localStorage.getItem('paperdana_theme') || '';
    var t = localTheme || cookieTheme || document.documentElement.getAttribute('data-theme') || 'light';
    var validTheme = (t === 'dark') ? 'dark' : 'light';
    document.documentElement.setAttribute('data-theme', validTheme);
    // 1회성 마이그레이션 (Phase 2-6): 기존 기본 테마 'dana' 사용자를 신규 기본 'latte'로 전환
    try {
      if (localStorage.getItem('paperdana_theme_migrated_latte_v1') !== '1') {
        ['paperdana_theme_style', 'paperdana_theme_style_light', 'paperdana_theme_style_dark'].forEach(function (k) {
          var v = localStorage.getItem(k);
          if (!v || v === 'dana') {
            localStorage.setItem(k, 'latte');
          }
        });
        localStorage.setItem('paperdana_theme_migrated_latte_v1', '1');
      }
    } catch (e) { }
    var themeStyle = localStorage.getItem('paperdana_theme_style_' + validTheme)
      || localStorage.getItem('paperdana_theme_style')
      || 'latte';
    if (validTheme === 'light' && themeStyle !== 'solarized' && themeStyle !== 'clean' && themeStyle !== 'dana' && themeStyle !== 'latte') {
      themeStyle = 'latte';
    }
    if (validTheme === 'dark' && themeStyle !== 'solarized' && themeStyle !== 'obsidian' && themeStyle !== 'dana' && themeStyle !== 'latte') {
      themeStyle = 'latte';
    }
    document.documentElement.setAttribute('data-theme-style', themeStyle);
    var THEME_BAR_COLORS = {
      dark: { latte: '#191513', solarized: '#002b36', obsidian: '#090a0f', dana: '#141210' },
      light: { latte: '#fdfbf8', solarized: '#fdf6e3', clean: '#f8fafc', dana: '#fbf9f5' }
    };
    try {
      var metaTheme = document.querySelector('meta[name="theme-color"]');
      if (metaTheme) {
        var barColor = (THEME_BAR_COLORS[validTheme] && THEME_BAR_COLORS[validTheme][themeStyle]) || (validTheme === 'dark' ? '#191513' : '#fdfbf8');
        metaTheme.setAttribute('content', barColor);
      }
    } catch (e) { }
    try {
      localStorage.setItem('paperdana_theme', validTheme);
      document.cookie = 'paperdana_theme=' + validTheme + '; path=/; max-age=31536000; SameSite=Lax';
    } catch (e) { }
    // 다크 테마 썸네일 반전 (데스크톱 설정 공유). 기본값은 켜짐.
    // 첫 페인트 전에 심어야 흰 표지가 한 번 번쩍이지 않는다.
    var inv = localStorage.getItem('paperdana_dark_thumbnail_invert');
    document.documentElement.setAttribute('data-dark-thumbnail-invert', inv === 'false' ? 'false' : 'true');
    // 5종 마커 색상 모드 (데스크톱 설정 공유, 기본값: 'colorful')
    var markerPalette = localStorage.getItem('paperdana_marker_palette');
    if (markerPalette === 'theme') {
      document.documentElement.setAttribute('data-marker-palette', 'theme');
    }
    // 배경 질감 (기본값: 꺼짐) — 첫 페인트 전에 반영해 FOUC 를 막는다.
    // 외부 JS 로드 전이므로 헬퍼를 쓸 수 없다. 과거 값 'paper' 는 여기서 1회 변환.
    var tex = localStorage.getItem('paperdana_bg_texture');
    if (tex === 'paper') tex = 'mulberry-paper';
    if (tex && tex !== 'none') {
      document.documentElement.setAttribute('data-texture', tex);
      // 적용 표면 (기본값: 모두 켜짐). 데스크톱과 동일한 키·규칙으로 '꺼진 표면'만 반영한다.
      var scopeOff = (localStorage.getItem('paperdana_bg_texture_scope_off') || '').split(',');
      for (var si = 0; si < scopeOff.length; si++) {
        var surface = scopeOff[si];
        if (surface === 'bg' || surface === 'chrome' || surface === 'floating') {
          document.documentElement.setAttribute('data-texture-' + surface, 'off');
        }
      }
      // 강도 — 데스크톱과 같은 키. '보통'이면 속성을 두지 않는다.
      var strength = localStorage.getItem('paperdana_bg_texture_strength');
      if (strength === 'weak' || strength === 'strong') {
        document.documentElement.setAttribute('data-texture-strength', strength);
      }
    }
  } catch (e) { }
})();
