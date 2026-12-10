// 데스크톱 <head> 부트스트랩: 테마·배경 질감·썸네일 반전·레이아웃 폭·사이드바 단계를 첫 페인트 전에 적용
// FE-01 (261107 감사): 이전에는 HTML 인라인 <script> 였다. CSP 해시를 손으로 관리하다가
// 스크립트를 고칠 때 갱신이 누락되어 브라우저가 차단한 일이 있어(SEC-09 회귀) 외부 파일로 옮겼다.
// defer/async 없이 원래 위치에서 동기 로드되므로 첫 페인트 전에 실행되는 타이밍은 그대로다.

(function () {
  try {
    var shell = window.__PAPERDANA_DESKTOP_SHELL__;
    if (shell && shell.customTitlebar) {
      document.documentElement.setAttribute('data-desktop-titlebar', 'on');
      if (shell.platform) {
        document.documentElement.setAttribute('data-desktop-platform', shell.platform);
      }
      if (typeof shell.titlebarLeftInset === 'number' && shell.titlebarLeftInset > 0) {
        document.documentElement.style.setProperty('--desktop-titlebar-left-inset', Math.round(shell.titlebarLeftInset) + 'px');
      }
    }
    var rawStage = Number(localStorage.getItem('paperdana_sidebar_stage')) || 1;
    var validStage = (rawStage === 2 || rawStage === 3) ? rawStage : 1;
    document.documentElement.setAttribute('data-left-sidebar-stage', String(validStage));
    var cookieMatch = document.cookie.match(/(?:^|;\s*)paperdana_theme=([^;]+)/);
    var cookieTheme = cookieMatch ? decodeURIComponent(cookieMatch[1]) : null;
    var localTheme = localStorage.getItem('paperdana_theme') || '';
    var t = localTheme || cookieTheme || document.documentElement.getAttribute('data-theme') || 'light';
    var validTheme = (t === 'dark') ? 'dark' : 'light';
    document.documentElement.setAttribute('data-theme', validTheme);
    // 1회성 마이그레이션 (Phase 2-6): 기존 기본 테마 'dana' 사용자를 신규 기본 'latte'로 전환
    // (이후 사용자가 수동으로 'dana'(레드)를 다시 고르면 유지된다)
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
      dark: { latte: '#231d1a', solarized: '#073642', obsidian: '#12141c', dana: '#1c1917' },
      light: { latte: '#f7f2eb', solarized: '#eee8d5', clean: '#ffffff', dana: '#f7f3e9' }
    };
    try {
      var metaTheme = document.querySelector('meta[name="theme-color"]');
      if (metaTheme) {
        var barColor = (THEME_BAR_COLORS[validTheme] && THEME_BAR_COLORS[validTheme][themeStyle]) || (validTheme === 'dark' ? '#231d1a' : '#f7f2eb');
        metaTheme.setAttribute('content', barColor);
      }
    } catch (e) { }
    try {
      localStorage.setItem('paperdana_theme', validTheme);
      document.cookie = 'paperdana_theme=' + validTheme + '; path=/; max-age=31536000; SameSite=Lax';
    } catch (e) { }

    // 다크 테마 썸네일 색상 반전 설정 (기본값: true)
    var invThumb = localStorage.getItem('paperdana_dark_thumbnail_invert');
    document.documentElement.setAttribute('data-dark-thumbnail-invert', invThumb === 'false' ? 'false' : 'true');

    // 5종 마커 색상 모드 (기본값: 'colorful' — 'theme'일 때만 속성 부여)
    var markerPalette = localStorage.getItem('paperdana_marker_palette');
    if (markerPalette === 'theme') {
      document.documentElement.setAttribute('data-marker-palette', 'theme');
    }

    // 배경 질감 설정 (기본값: 꺼짐). data-theme 직후에 반영해야 FOUC 가 없다.
    // 외부 JS 로드 전이므로 헬퍼를 쓸 수 없다. 값을 그대로 통과시키되
    // 과거 값 'paper' 는 여기서 1회 변환한다(아니면 기존 사용자가 첫 페인트에서 꺼진다).
    var tex = localStorage.getItem('paperdana_bg_texture');
    if (tex === 'paper') tex = 'mulberry-paper';
    if (tex && tex !== 'none') {
      document.documentElement.setAttribute('data-texture', tex);

      // 적용 표면 (기본값: 모두 켜짐). "꺼진 표면"만 속성으로 남긴다.
      // 아무것도 안 끄면 속성이 없으므로 CSS 는 종전과 완전히 동일하다.
      // applyTextureScope()(app.js)와 키·값이 반드시 같아야 한다.
      var scopeOff = (localStorage.getItem('paperdana_bg_texture_scope_off') || '').split(',');
      for (var si = 0; si < scopeOff.length; si++) {
        var surface = scopeOff[si];
        if (surface === 'bg' || surface === 'chrome' || surface === 'floating') {
          document.documentElement.setAttribute('data-texture-' + surface, 'off');
        }
      }

      // 강도 (기본값: 보통). "보통"은 속성을 두지 않고, 그때 CSS 기본값 0.65 가 적용된다.
      // applyTextureStrength()(app.js)와 키·화이트리스트가 반드시 같아야 한다.
      var strength = localStorage.getItem('paperdana_bg_texture_strength');
      if (strength === 'weak' || strength === 'strong') {
        document.documentElement.setAttribute('data-texture-strength', strength);
      }
    }

    // 상세 보기 본문 최대 폭 (기본값: 보통). data-theme 직후에 반영해야 FOUC 가 없다.
    // applyDetailContentWidth()(app.js)와 키·화이트리스트가 반드시 같아야 한다.
    var cw = localStorage.getItem('paperdana_detail_content_width');
    document.documentElement.setAttribute(
      'data-content-width',
      (cw === 'narrow' || cw === 'medium' || cw === 'wide' || cw === 'full') ? cw : 'medium'
    );

    // 서가 리스트형 최대 폭 (기본값: 보통). 상세 보기(data-content-width)와 동일한 4단계 규격.
    // applyListContentWidth()(app.js)와 키·화이트리스트가 반드시 같아야 한다.
    var lw = localStorage.getItem('paperdana_list_width');
    document.documentElement.setAttribute(
      'data-list-width',
      (lw === 'narrow' || lw === 'medium' || lw === 'wide' || lw === 'full') ? lw : 'medium'
    );

    // 서가 시트형 전체 너비 (기본값: 맞춤 = 'medium'). 리스트형과 별도 키로 독립 관리한다.
    // applySheetContentWidth()(app.js)와 키·화이트리스트가 반드시 같아야 한다.
    var sw = localStorage.getItem('paperdana_sheet_width');
    document.documentElement.setAttribute(
      'data-sheet-width',
      (sw === 'narrow' || sw === 'medium' || sw === 'wide' || sw === 'full') ? sw : 'medium'
    );

    // 서가 리스트형 행 높이 및 간격 (기본값: 보통).
    // applyListRowHeight()(app.js)와 키·화이트리스트가 반드시 같아야 한다.
    var lh = localStorage.getItem('paperdana_list_row_height');
    document.documentElement.setAttribute(
      'data-list-height',
      (lh === 'small' || lh === 'medium' || lh === 'large' || lh === 'xlarge') ? lh : 'medium'
    );

    // 미니 사이드바 레일 폭 (기본값: 보통). 'narrow' 또는 'wide' 일 때만 data-mini-rail 설정.
    var mr = localStorage.getItem('paperdana_mini_rail');
    if (mr === 'narrow' || mr === 'wide') {
      document.documentElement.setAttribute('data-mini-rail', mr);
    }
    // 미니 사이드바 버튼 크기 (기본값: 'sm'). 레일 폭에 따라 허용 최대치로 클램프.
    var mrb = localStorage.getItem('paperdana_mini_rail_btn');
    if (mrb === 'md' && mr !== 'narrow') {
      document.documentElement.setAttribute('data-mini-rail-btn', 'md');
    } else if (mrb === 'lg') {
      if (mr === 'wide') {
        document.documentElement.setAttribute('data-mini-rail-btn', 'lg');
      } else if (mr !== 'narrow') {
        document.documentElement.setAttribute('data-mini-rail-btn', 'md');
      }
    }

    // 한글 로고 (v0.10.17, 개발자 옵션 실험 기능): 'ko' 일 때만 data-brand-wordmark 설정.
    // 첫 그리기 전에 붙여야 영문 로고가 잠깐 보였다가 바뀌지 않는다. 키는 app.js 처리기와 같아야 한다.
    if (localStorage.getItem('paperdana_brand_wordmark') === 'ko') {
      document.documentElement.setAttribute('data-brand-wordmark', 'ko');
    }

    // 서가 항목 모서리 둥글기 (테스트 기능): none(0px) / default(--radius-paper-md) / large(--radius-control-md) / xlarge(--radius-sheet-top)
    var libRadius = localStorage.getItem('paperdana_library_radius');
    if (libRadius === 'none' || libRadius === 'large' || libRadius === 'xlarge') {
      document.documentElement.setAttribute('data-library-radius', libRadius);
    }

    // 하단 탭 바 숨김 상태 및 표기 방식 (기기별): 첫 페인트 전에 적용하여 레이아웃 튐 방지
    if (localStorage.getItem('paperdana_tabbar_hidden') === 'true') {
      document.documentElement.setAttribute('data-tabbar-hidden', 'on');
    }
    var tabLabelMode = localStorage.getItem('paperdana_tabbar_label_mode');
    if (tabLabelMode === 'compact' || tabLabelMode === 'icon') {
      document.documentElement.setAttribute('data-tabbar-label-mode', tabLabelMode);
    }

    // 상단 도킹바 표시 모드 (기기별, 기본값: 'on' — 'auto' | 'off' 일 때만 속성 부여)
    var topbarMode = localStorage.getItem('paperdana_topbar_mode');
    if (topbarMode === 'auto' || topbarMode === 'off') {
      document.documentElement.setAttribute('data-topbar-mode', topbarMode);
    }

    // 초기 로드 시 사이드바 축소 애니메이션(FOUC) 원천 차단
    var s = localStorage.getItem('paperdana_sidebar_stage');
    var stage = Number(s) || 1;
    document.documentElement.setAttribute('data-initial-sidebar-stage', stage);
    document.documentElement.classList.add('preload-stage');
  } catch (e) { }
})();
