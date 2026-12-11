/**
 * Paperdana Mobile WebApp — Dedicated 4-Tab Settings View (#mobileSettingsView)
 * Mirrors Desktop #settingsView & #helpView DNA:
 *   · Quiet 1-line rows with hairline-divided .settings-segment-group (no iOS switches)
 *   · Sub-rows with • bullet
 *   · Zero explanatory fluff; exact Desktop copy parity
 */
(function (global) {
  'use strict';

  const M = global.MobileApp;
  const {
    SUBTHEMES_BY_THEME,
    TEXTURE_PRESETS,
    TEXTURE_NONE,
    SUBCOL_STORAGE_KEY,
    RECENT_READ_DAYS_STORAGE_KEY,
    state,
    el,
    escapeHtml,
    iconHtml,
    refreshIcons,
    getMarkerLabel,
    applyTheme,
    setSubtheme,
    applyTexture,
    applyTextureStrength,
    applyDarkThumbInvert,
    applyThumbnailHeight,
    setSearchScope,
    isDarkTheme,
  } = M;

  const SORT_OPTIONS = [
    { value: 'newest', label: '최신 등록순' },
    { value: 'year_desc', label: '발행연도 (최신순)' },
    { value: 'year_asc', label: '발행연도 (과거순)' },
    { value: 'title', label: '제목 (A→Z)' },
    { value: 'title_desc', label: '제목 (Z→A)' },
    { value: 'author', label: '저자 (A→Z)' },
    { value: 'author_desc', label: '저자 (Z→A)' },
    { value: 'journal', label: '학술지 (A→Z)' },
    { value: 'journal_desc', label: '학술지 (Z→A)' },
    { value: 'oldest', label: '과거 등록순' },
  ];

  function buildSubthemeOptionsHtml(themeId, selectedStyleId) {
    const list = SUBTHEMES_BY_THEME[themeId] || SUBTHEMES_BY_THEME.light;
    return list.map(st => `<option value="${st.id}" ${selectedStyleId === st.id ? 'selected' : ''}>${st.label}</option>`).join('');
  }

  function renderDisplayTabHtml() {
    const dark = isDarkTheme(state.theme);
    const incSub = state.settings?.include_subcollections !== false;
    const texEnabled = state.texture && state.texture !== TEXTURE_NONE;
    const sortOptionsHtml = SORT_OPTIONS.map(opt => (
      `<option value="${opt.value}" ${state.sortBy === opt.value ? 'selected' : ''}>${opt.label}</option>`
    )).join('');

    return `
      <div class="settings-section">
        <div class="settings-section-header">
          <h4 class="settings-section-title">
            ${iconHtml('palette', 'width="16" height="16"')}
            <span>테마 및 스타일</span>
          </h4>
        </div>

        <div class="settings-rows-group">
          <div class="settings-row is-stacked">
            <span class="settings-row-title">테마</span>
            <div class="settings-segment-group is-full" id="mobSettingsThemeSeg">
              <button type="button" class="btn-segment ${!dark ? 'active' : ''}" data-theme-choice="light">
                ${iconHtml('sun', 'width="14" height="14"')}
                <span>라이트</span>
              </button>
              <button type="button" class="btn-segment ${dark ? 'active' : ''}" data-theme-choice="dark">
                ${iconHtml('moon', 'width="14" height="14"')}
                <span>다크</span>
              </button>
            </div>
          </div>

          <div class="settings-row settings-sub-row is-stacked">
            <label for="mobSettingsSubthemeSelect" class="settings-row-title">
              <span class="settings-sub-bullet">•</span>
              <span>서브 테마</span>
            </label>
            <select id="mobSettingsSubthemeSelect" class="sheet-select">
              ${buildSubthemeOptionsHtml(state.theme, state.themeStyle)}
            </select>
          </div>

          <div class="settings-row settings-sub-row is-stacked">
            <span class="settings-row-title">
              <span class="settings-sub-bullet">•</span>
              <span>썸네일 색상이 테마를 따름</span>
            </span>
            <div class="settings-segment-group is-full" id="mobSettingsDarkThumbSeg">
              <button type="button" class="btn-segment ${!state.darkThumbInvert ? 'active' : ''}" data-invert="false">끄기</button>
              <button type="button" class="btn-segment ${state.darkThumbInvert ? 'active' : ''}" data-invert="true">켜기</button>
            </div>
          </div>

          <div class="settings-row is-stacked">
            <label for="mobSettingsTextureSelect" class="settings-row-title">배경 텍스처</label>
            <select id="mobSettingsTextureSelect" class="sheet-select">
              <option value="none" ${state.texture === TEXTURE_NONE ? 'selected' : ''}>없음</option>
              ${TEXTURE_PRESETS.map(p => `<option value="${p.value}" ${state.texture === p.value ? 'selected' : ''}>${p.label}</option>`).join('')}
            </select>
          </div>

          <div class="settings-row settings-sub-row is-stacked ${texEnabled ? '' : 'hidden'}" id="mobSettingsTextureStrengthRow">
            <span class="settings-row-title">
              <span class="settings-sub-bullet">•</span>
              <span>강도</span>
            </span>
            <div class="settings-segment-group is-full" id="mobSettingsTextureStrengthSeg">
              <button type="button" class="btn-segment ${state.textureStrength === 'weak' ? 'active' : ''}" data-strength="weak">약하게</button>
              <button type="button" class="btn-segment ${state.textureStrength === 'normal' ? 'active' : ''}" data-strength="normal">보통</button>
              <button type="button" class="btn-segment ${state.textureStrength === 'strong' ? 'active' : ''}" data-strength="strong">진하게</button>
            </div>
          </div>
        </div>
      </div>

      <div class="settings-section">
        <div class="settings-section-header">
          <h4 class="settings-section-title">
            ${iconHtml('sliders-horizontal', 'width="16" height="16"')}
            <span>보기</span>
          </h4>
        </div>

        <div class="settings-rows-group">
          <div class="settings-row is-stacked">
            <span class="settings-row-title">서가 레이아웃</span>
            <div class="settings-segment-group is-full" id="mobSettingsLayoutSeg">
              <button type="button" class="btn-segment ${state.viewMode === 'list' ? 'active' : ''}" data-view-mode="list">
                ${iconHtml('list', 'width="14" height="14"')}
                <span>리스트형</span>
              </button>
              <button type="button" class="btn-segment ${state.viewMode === 'grid' ? 'active' : ''}" data-view-mode="grid">
                ${iconHtml('layout-grid', 'width="14" height="14"')}
                <span>카드형</span>
              </button>
            </div>
          </div>

          <div class="settings-row settings-sub-row is-stacked ${state.viewMode === 'grid' ? '' : 'hidden'}" id="mobSettingsThumbHeightRow">
            <span class="settings-row-title">
              <span class="settings-sub-bullet">•</span>
              <span>카드 썸네일 높이</span>
            </span>
            <div class="settings-segment-group is-full" id="mobSettingsThumbHeightSeg">
              <button type="button" class="btn-segment ${state.thumbnailHeight === 'small' ? 'active' : ''}" data-height="small">낮게</button>
              <button type="button" class="btn-segment ${state.thumbnailHeight === 'medium' ? 'active' : ''}" data-height="medium">보통</button>
              <button type="button" class="btn-segment ${state.thumbnailHeight === 'large' ? 'active' : ''}" data-height="large">높게</button>
              <button type="button" class="btn-segment ${state.thumbnailHeight === 'xlarge' ? 'active' : ''}" data-height="xlarge">더 높게</button>
            </div>
          </div>

          <div class="settings-row is-stacked">
            <label for="mobSettingsSortSelect" class="settings-row-title">서가 정렬 순서</label>
            <select id="mobSettingsSortSelect" class="sheet-select">
              ${sortOptionsHtml}
            </select>
          </div>

          <div class="settings-row is-stacked">
            <span class="settings-row-title">하위 컬렉션 글 포함</span>
            <div class="settings-segment-group is-full" id="mobSettingsSubcolSeg">
              <button type="button" class="btn-segment ${!incSub ? 'active' : ''}" data-include-sub="off">끄기</button>
              <button type="button" class="btn-segment ${incSub ? 'active' : ''}" data-include-sub="on">켜기</button>
            </div>
          </div>
        </div>
      </div>

      <div class="settings-section">
        <div class="settings-section-header">
          <h4 class="settings-section-title">
            ${iconHtml('search', 'width="16" height="16"')}
            <span>검색</span>
          </h4>
        </div>

        <div class="settings-rows-group">
          <div class="settings-row is-stacked">
            <span class="settings-row-title">검색 범위</span>
            <div class="settings-segment-group is-full" id="mobSettingsScopeSeg">
              <button type="button" class="btn-segment ${state.searchScope === 'meta' ? 'active' : ''}" data-scope="meta">
                ${iconHtml('text-off', 'width="14" height="14"')}
                <span>서지만 검색</span>
              </button>
              <button type="button" class="btn-segment ${state.searchScope === 'all' ? 'active' : ''}" data-scope="all">
                ${iconHtml('text-search', 'width="14" height="14"')}
                <span>본문도 검색</span>
              </button>
            </div>
          </div>
        </div>
      </div>

      <div class="settings-section" id="sectionSwitchDesktopView">
        <div class="settings-section-header">
          <h4 class="settings-section-title">
            ${iconHtml('monitor', 'width="16" height="16"')}
            <span>데스크톱 모드로 전환</span>
          </h4>
          <a href="/api/system/view-mode?mode=desktop" class="btn-section-action">데스크톱으로 보기</a>
        </div>
      </div>
    `;
  }

  function renderVaultAppTabHtml() {
    const curVaultName = escapeHtml(
      (state.currentLibrary && state.currentLibrary.name) || state.settings?.library_name || '서재'
    );
    const Core = M.Core || global.PaperdanaCore || {};
    const canAdmin = !(typeof Core.hasCapability === 'function' && !Core.hasCapability('system_admin'));
    const canMultiSwitch = Boolean(state.multiLibraryEnabled) || (Array.isArray(state.libraries) && state.libraries.length >= 2);
    const canSwitchVault = canAdmin || canMultiSwitch;
    const canInstallPwa = Boolean(M.deferredInstallPrompt);
    const hiddenMode = typeof M.getEffectiveHiddenMode === 'function' ? M.getEffectiveHiddenMode() : 'off';
    const recentReadDays = typeof M.getEffectiveRecentReadDays === 'function' ? M.getEffectiveRecentReadDays() : 7;
    const version = escapeHtml(el.mobileSettingsView?.dataset.version || '');

    const markerKeys = [
      { key: 'star', icon: 'star', cls: 'star' },
      { key: 'heart', icon: 'heart', cls: 'heart' },
      { key: 'circle', icon: 'circle', cls: 'circle' },
      { key: 'cross', icon: 'x', cls: 'cross' },
      { key: 'check', icon: 'check', cls: 'check' },
      { key: 'memo', icon: 'notepad-text', cls: 'memo' },
      { key: 'attachment', icon: 'paperclip', cls: 'attachment' },
      { key: 'missing', icon: 'triangle-alert', cls: 'missing' },
    ];
    const markerItemsHtml = markerKeys.map(m => `
      <div class="mob-marker-summary-item">
        ${iconHtml(m.icon, `class="marker-tag-icon ${m.cls}" width="14" height="14"`)}
        <span>${escapeHtml(getMarkerLabel(m.key))}</span>
      </div>
    `).join('');

    return `
      <div class="settings-section">
        <div class="settings-section-header">
          <h4 class="settings-section-title">
            ${iconHtml('compass', 'width="16" height="16"')}
            <span>서재 탐색</span>
          </h4>
        </div>

        <div class="settings-rows-group">
          <div class="settings-row">
            <span class="settings-row-title">${curVaultName}</span>
            ${canSwitchVault ? '<button type="button" class="btn-section-action" id="btnSettingsSwitchVault">서재 전환</button>' : ''}
          </div>

          <div class="settings-row is-stacked">
            <span class="settings-row-title">숨긴 글 표시</span>
            <div class="settings-segment-group is-full" id="mobSettingsHiddenModeSeg">
              <button type="button" class="btn-segment ${hiddenMode === 'off' ? 'active' : ''}" data-hidden-mode="off">제외</button>
              <button type="button" class="btn-segment ${hiddenMode === 'show' ? 'active' : ''}" data-hidden-mode="show">포함</button>
              <button type="button" class="btn-segment ${hiddenMode === 'only' ? 'active' : ''}" data-hidden-mode="only">숨긴 글만</button>
            </div>
          </div>
        </div>
      </div>

      <div class="settings-section">
        <div class="settings-section-header">
          <h4 class="settings-section-title">
            ${iconHtml('clock-3', 'width="16" height="16"')}
            <span>최근 읽음</span>
            <button type="button" class="mob-settings-info-btn" id="btnMobileRecentReadInfo" aria-label="최근 읽음 기록 안내">
              ${iconHtml('info', 'width="14" height="14"')}
            </button>
          </h4>
        </div>

        <div class="settings-rows-group">
          <div class="settings-row is-stacked">
            <span class="settings-row-title">최근 읽음 시간 기준</span>
            <div class="settings-segment-group is-full" id="mobSettingsRecentReadDaysSeg">
              <button type="button" class="btn-segment ${recentReadDays === 1 ? 'active' : ''}" data-days="1">1일</button>
              <button type="button" class="btn-segment ${recentReadDays === 7 ? 'active' : ''}" data-days="7">1주</button>
              <button type="button" class="btn-segment ${recentReadDays === 30 ? 'active' : ''}" data-days="30">1개월</button>
              <button type="button" class="btn-segment ${recentReadDays === 0 ? 'active' : ''}" data-days="0">전체</button>
            </div>
          </div>
        </div>
      </div>

      <div class="settings-section">
        <div class="settings-section-header">
          <h4 class="settings-section-title">
            ${iconHtml('star-check', 'width="16" height="16"')}
            <span>마커 레이블</span>
          </h4>
        </div>
        <div class="mob-marker-summary-grid">${markerItemsHtml}</div>
      </div>

      ${canInstallPwa ? `
      <div class="settings-section">
        <div class="settings-section-header">
          <h4 class="settings-section-title">
            ${iconHtml('download', 'width="16" height="16"')}
            <span>앱 설치</span>
          </h4>
          <button type="button" class="btn-section-action" id="btnMobileInstallPwa">홈 화면에 설치</button>
        </div>
      </div>` : ''}

      <div class="settings-section">
        <div class="settings-section-header">
          <h4 class="settings-section-title">
            ${iconHtml('rocket', 'width="16" height="16"')}
            <span>버전</span>
          </h4>
          <span class="settings-row-val">${version ? `v${version}` : '-'}</span>
        </div>
      </div>
    `;
  }

  function renderGuideTabHtml() {
    return `
      <div class="settings-section">
        <div class="settings-section-header">
          <h4 class="settings-section-title">
            <span class="discord-brand-icon" aria-hidden="true"></span>
            <span>커뮤니티</span>
          </h4>
          <a class="btn-section-action" href="https://discord.gg/3JC4WEHGkC" target="_blank" rel="noopener noreferrer">디스코드 참여하기</a>
        </div>
        <div class="shortcut-list">
          <div class="shortcut-item">
            <div class="shortcut-keys"><span class="help-topic-badge">디스코드</span></div>
            <div class="shortcut-desc">업데이트 공지, 질문, 버그 제보, 기능 제안을 나눕니다.</div>
          </div>
        </div>
      </div>

      <div class="settings-section">
        <div class="settings-section-header">
          <h4 class="settings-section-title">
            ${iconHtml('layers', 'width="16" height="16"')}
            <span>검색 범위 접두어</span>
          </h4>
        </div>
        <div class="shortcut-list">
          <div class="shortcut-item">
            <div class="shortcut-keys"><code class="md-syntax-badge">meta:</code> <code class="md-syntax-badge">m:</code> <code class="md-syntax-badge">서지:</code></div>
            <div class="shortcut-desc"><strong>서지 영역</strong>(제목, 저자, 간단 메모 등)에서만 검색</div>
          </div>
          <div class="shortcut-item">
            <div class="shortcut-keys"><code class="md-syntax-badge">body:</code> <code class="md-syntax-badge">b:</code> <code class="md-syntax-badge">본문:</code></div>
            <div class="shortcut-desc">색인된 <strong>PDF 본문 텍스트</strong>에서만 검색</div>
          </div>
          <div class="shortcut-item">
            <div class="shortcut-keys"><code class="md-syntax-badge">annot:</code> <code class="md-syntax-badge">h:</code> <code class="md-syntax-badge">주석:</code></div>
            <div class="shortcut-desc">PDF 내부 <strong>하이라이트 및 주석</strong>에서만 검색</div>
          </div>
        </div>
      </div>

      <div class="settings-section">
        <div class="settings-section-header">
          <h4 class="settings-section-title">
            ${iconHtml('tags', 'width="16" height="16"')}
            <span>서지 영역 접두어</span>
          </h4>
        </div>
        <div class="shortcut-list">
          <div class="shortcut-item">
            <div class="shortcut-keys"><code class="md-syntax-badge">title:</code> <code class="md-syntax-badge">t:</code> <code class="md-syntax-badge">제목:</code></div>
            <div class="shortcut-desc"><strong>제목 · 부제</strong> 포함 검색 <span class="help-sub-hint">(ex. <code>제목:서재</code>)</span></div>
          </div>
          <div class="shortcut-item">
            <div class="shortcut-keys"><code class="md-syntax-badge">author:</code> <code class="md-syntax-badge">a:</code> <code class="md-syntax-badge">저자:</code></div>
            <div class="shortcut-desc"><strong>저자명</strong> 검색 <span class="help-sub-hint">(ex. <code>저자:최다나</code>)</span></div>
          </div>
          <div class="shortcut-item">
            <div class="shortcut-keys"><code class="md-syntax-badge">year:</code> <code class="md-syntax-badge">y:</code> <code class="md-syntax-badge">연도:</code></div>
            <div class="shortcut-desc"><strong>발행 연도</strong> 검색 <span class="help-sub-hint">(ex. <code>연도:2027</code>)</span></div>
          </div>
          <div class="shortcut-item">
            <div class="shortcut-keys"><code class="md-syntax-badge">journal:</code> <code class="md-syntax-badge">j:</code> <code class="md-syntax-badge">학술지:</code></div>
            <div class="shortcut-desc"><strong>학술지명</strong> 검색 <span class="help-sub-hint">(ex. <code>학술지:페이퍼연구</code>)</span></div>
          </div>
          <div class="shortcut-item">
            <div class="shortcut-keys"><code class="md-syntax-badge">keyword:</code> <code class="md-syntax-badge">k:</code> <code class="md-syntax-badge">키워드:</code></div>
            <div class="shortcut-desc"><strong>주제 키워드</strong> 검색 <span class="help-sub-hint">(ex. <code>키워드:문헌정리</code>)</span></div>
          </div>
          <div class="shortcut-item">
            <div class="shortcut-keys"><code class="md-syntax-badge">memo:</code> <code class="md-syntax-badge">n:</code> <code class="md-syntax-badge">메모:</code></div>
            <div class="shortcut-desc"><strong>간단 메모</strong> 내용 검색 <span class="help-sub-hint">(ex. <code>메모:분류</code>)</span></div>
          </div>
        </div>
      </div>

      <div class="settings-section">
        <div class="settings-section-header">
          <h4 class="settings-section-title">
            ${iconHtml('book-open', 'width="16" height="16"')}
            <span>자료 형태 검색</span>
          </h4>
        </div>
        <div class="shortcut-list">
          <div class="shortcut-item">
            <div class="shortcut-keys"><code class="md-syntax-badge">type:</code> <code class="md-syntax-badge">d:</code> <code class="md-syntax-badge">유형:</code></div>
            <div class="shortcut-desc"><strong>자료 형태</strong> 필터링 <span class="help-sub-hint">(ex. <code>유형:단행본</code>, <code>type:book</code>)</span></div>
          </div>
          <div class="shortcut-item">
            <div class="shortcut-keys"><code class="md-syntax-badge">단행본</code> <code class="md-syntax-badge">학술지</code> <code class="md-syntax-badge">학위논문</code></div>
            <div class="shortcut-desc"><code>book</code> · <code>book_chapter</code> · <code>journal</code> · <code>conference</code> · <code>thesis</code> · <code>report</code> · <code>other</code></div>
          </div>
        </div>
      </div>

      <div class="settings-section">
        <div class="settings-section-header">
          <h4 class="settings-section-title">
            ${iconHtml('link', 'width="16" height="16"')}
            <span>인용 &amp; PDF 딥링크</span>
          </h4>
        </div>
        <div class="shortcut-list">
          <div class="shortcut-item">
            <div class="shortcut-keys"><code class="md-syntax-badge">[#15]</code> <code class="md-syntax-badge">[ㅍ15]</code></div>
            <div class="shortcut-desc"><strong>현재 논문 쪽수</strong> (현재 PDF 15쪽으로 이동)</div>
          </div>
          <div class="shortcut-item">
            <div class="shortcut-keys"><code class="md-syntax-badge">[[10#15]]</code> <code class="md-syntax-badge">[[10#15|이 반론]]</code></div>
            <div class="shortcut-desc"><strong>논문 딥링크</strong> (10번 글의 PDF 15쪽으로 이동)</div>
          </div>
          <div class="shortcut-item">
            <div class="shortcut-keys"><code class="md-syntax-badge">==형광펜==</code> <code class="md-syntax-badge">**굵게**</code> <code class="md-syntax-badge">++밑줄++</code> <code class="md-syntax-badge">~~취소선~~</code></div>
            <div class="shortcut-desc"><strong>간단 메모 서식</strong> · 목록 · 체크리스트 · GFM 표 지원</div>
          </div>
        </div>
      </div>
    `;
  }

  function renderCreditsTabHtml() {
    return `
      <div class="settings-section mob-credits-hero">
        <img src="/static/img/dana-hero.webp" alt="다나와 페퍼" class="mob-credits-mascot" width="169" height="128">
        <div class="mob-credits-wordmark">페이퍼컴퍼니</div>
        <div class="mob-credits-brand-title">PaperCompany</div>
        <div class="mob-credits-links">
          <a class="btn btn-secondary mob-credits-link" href="https://paperdana.com" target="_blank" rel="noopener noreferrer" data-tooltip="공식 웹페이지" aria-label="공식 웹페이지">
            ${iconHtml('house', 'width="16" height="16"')}
          </a>
          <button type="button" class="btn btn-secondary mob-credits-link" id="btnCopyMobileCreditsEmail" data-email="dana@paperdana.com" data-tooltip="dana@paperdana.com" aria-label="이메일 주소 복사 (dana@paperdana.com)">
            ${iconHtml('mail', 'width="16" height="16"')}
          </button>
          <a class="btn btn-secondary mob-credits-link mob-credits-repo" href="https://github.com/the-papercompany/Paperdana" target="_blank" rel="noopener noreferrer" data-tooltip="GitHub 저장소" aria-label="GitHub 저장소">
            <span class="addon-github-icon" aria-hidden="true"></span>
          </a>
          <a class="btn btn-secondary mob-credits-link" href="https://discord.gg/3JC4WEHGkC" target="_blank" rel="noopener noreferrer" data-tooltip="페이퍼다나 디스코드" aria-label="페이퍼다나 디스코드">
            <span class="discord-brand-icon" aria-hidden="true"></span>
          </a>
        </div>
      </div>

      <div class="settings-section" id="creditsEngineCard">
        <div class="settings-section-header">
          <h4 class="settings-section-title">
            ${iconHtml('cpu', 'width="16" height="16"')}
            <span>엔진 및 라이브러리</span>
          </h4>
        </div>
        <div class="shortcut-list">
          <div class="shortcut-item">
            <div class="shortcut-keys"><span class="help-topic-badge">PDF.js</span></div>
            <div class="shortcut-desc">내장 PDF 리더 및 주석 렌더링 (<a href="/static/lib/pdfjs/LICENSE" target="_blank" rel="noopener noreferrer">Apache License 2.0</a>)</div>
          </div>
          <div class="shortcut-item">
            <div class="shortcut-keys"><span class="help-topic-badge">PyMuPDF</span></div>
            <div class="shortcut-desc">PDF 본문 색인, 메타데이터 추출 및 주석 저장 (<a href="https://github.com/pymupdf/PyMuPDF" target="_blank" rel="noopener noreferrer">AGPLv3 / Commercial</a>)</div>
          </div>
          <div class="shortcut-item">
            <div class="shortcut-keys"><span class="help-topic-badge">FastAPI · Uvicorn</span></div>
            <div class="shortcut-desc">로컬 웹 서버 및 비동기 API (<a href="https://github.com/fastapi/fastapi" target="_blank" rel="noopener noreferrer">MIT</a> / <a href="https://github.com/encode/uvicorn" target="_blank" rel="noopener noreferrer">BSD-3-Clause</a>)</div>
          </div>
          <div class="shortcut-item">
            <div class="shortcut-keys"><span class="help-topic-badge">SQLite FTS5</span></div>
            <div class="shortcut-desc">서재 데이터베이스 및 전문 검색 색인</div>
          </div>
        </div>
      </div>

      <div class="settings-section">
        <div class="settings-section-header">
          <h4 class="settings-section-title">
            ${iconHtml('circle-letter-c', 'width="16" height="16"')}
            <span>저작자 표시</span>
          </h4>
        </div>

        <div class="settings-rows-group">
          <div class="credits-card collapsible-card" id="creditsFontCard">
            <div class="credits-card-header collapsible-header" id="creditsFontHeader" role="button" tabindex="0"
              aria-expanded="false" aria-label="폰트 저작자 표시 접기 또는 펼치기">
              <div class="collapsible-title-wrap">
                <span class="credits-card-label">폰트 · 4종</span>
              </div>
              <div class="collapsible-toggle-wrap">
                ${iconHtml('chevron-down', 'class="collapsible-chevron" width="14" height="14"')}
              </div>
            </div>
            <div class="credits-card-wrapper collapsible-body" id="creditsFontBody">
              <ul class="credits-list">
                <li class="credits-entry">
                  <p class="credits-entry-name">Outfit</p>
                  <p class="credits-entry-attribution">
                    ⓒ 2020-2026, The Outfit Project Authors —
                    <a href="https://github.com/Outfitio/Outfit-Fonts" target="_blank" rel="noopener noreferrer">github.com/Outfitio/Outfit-Fonts</a>
                  </p>
                </li>
                <li class="credits-entry">
                  <p class="credits-entry-name">Pretendard GOV</p>
                  <p class="credits-entry-attribution">
                    ⓒ 2021-2026, Kil Hyung-jin —
                    <a href="https://github.com/orioncactus/pretendard" target="_blank" rel="noopener noreferrer">github.com/orioncactus/pretendard</a>
                  </p>
                </li>
                <li class="credits-entry">
                  <p class="credits-entry-name">Noto Serif CJK KR</p>
                  <p class="credits-entry-attribution">
                    ⓒ 2014-2026, Google LLC —
                    <a href="https://fonts.google.com/noto/specimen/Noto+Serif+KR" target="_blank" rel="noopener noreferrer">fonts.google.com/noto/specimen/Noto+Serif+KR</a>
                  </p>
                </li>
                <li class="credits-entry">
                  <p class="credits-entry-name">페이퍼로지 (Paperlogy)</p>
                  <p class="credits-entry-attribution">
                    ⓒ 2024, The PAPERLOGY Authors —
                    <a href="https://freesentation.blog/paperlogyfont" target="_blank" rel="noopener noreferrer">freesentation.blog/paperlogyfont</a>
                  </p>
                </li>
              </ul>
              <p class="credits-note">
                Outfit · Pretendard GOV · Noto Serif CJK KR · Paperlogy 는 SIL Open Font License 1.1 로 배포됩니다.
                전문은 <a href="/static/fonts/OFL.txt" target="_blank" rel="noopener noreferrer">OFL.txt</a> ·
                <a href="/static/fonts/paperlogy/LICENSE.txt" target="_blank" rel="noopener noreferrer">Paperlogy LICENSE.txt</a>.
              </p>
            </div>
          </div>

          <div class="credits-card collapsible-card" id="creditsIconCard">
            <div class="credits-card-header collapsible-header" id="creditsIconHeader" role="button" tabindex="0"
              aria-expanded="false" aria-label="아이콘 저작자 표시 접기 또는 펼치기">
              <div class="collapsible-title-wrap">
                <span class="credits-card-label">아이콘 · 1종</span>
              </div>
              <div class="collapsible-toggle-wrap">
                ${iconHtml('chevron-down', 'class="collapsible-chevron" width="14" height="14"')}
              </div>
            </div>
            <div class="credits-card-wrapper collapsible-body" id="creditsIconBody">
              <ul class="credits-list">
                <li class="credits-entry">
                  <p class="credits-entry-name">Lucide</p>
                  <p class="credits-entry-attribution">
                    ⓒ 2013-2022, Cole Bemis (Feather) · 2022-2026, Lucide Contributors —
                    <a href="https://lucide.dev" target="_blank" rel="noopener noreferrer">lucide.dev</a>
                  </p>
                </li>
              </ul>
              <p class="credits-note">
                Lucide v1.89.0 은 ISC License 로 배포됩니다.
                전문은 <a href="/static/lib/lucide/LICENSE" target="_blank" rel="noopener noreferrer">LICENSE</a>.
              </p>
            </div>
          </div>

          <div class="credits-card collapsible-card" id="creditsDataCard">
            <div class="credits-card-header collapsible-header" id="creditsDataHeader" role="button" tabindex="0"
              aria-expanded="false" aria-label="데이터 저작자 표시 접기 또는 펼치기">
              <div class="collapsible-title-wrap">
                <span class="credits-card-label">데이터 · 1종</span>
              </div>
              <div class="collapsible-toggle-wrap">
                ${iconHtml('chevron-down', 'class="collapsible-chevron" width="14" height="14"')}
              </div>
            </div>
            <div class="credits-card-wrapper collapsible-body" id="creditsDataBody">
              <ul class="credits-list">
                <li class="credits-entry">
                  <p class="credits-entry-name">OpenCC 글자 대응표</p>
                  <p class="credits-entry-attribution">
                    ⓒ OpenCC contributors —
                    <a href="https://github.com/BYVoid/OpenCC" target="_blank" rel="noopener noreferrer">github.com/BYVoid/OpenCC</a>
                  </p>
                  <p class="credits-entry-attribution">
                    검색에서 정자·일본 신자체·중국 간체(國·国 등)를 같은 글자로 보는 데 씁니다. 한 글자 대응 항목만 골라 묶어 고쳐 썼습니다.
                  </p>
                </li>
              </ul>
              <p class="credits-note">
                OpenCC 는 Apache License 2.0 으로 배포됩니다.
                전문은 <a href="/static/lib/opencc/LICENSE" target="_blank" rel="noopener noreferrer">LICENSE</a>.
              </p>
            </div>
          </div>

          <div class="credits-card collapsible-card" id="creditsTextureCard">
            <div class="credits-card-header collapsible-header" id="creditsTextureHeader" role="button" tabindex="0"
              aria-expanded="false" aria-label="텍스처 이미지 저작자 표시 접기 또는 펼치기">
              <div class="collapsible-title-wrap">
                <span class="credits-card-label">텍스처 이미지 · 4종</span>
              </div>
              <div class="collapsible-toggle-wrap">
                ${iconHtml('chevron-down', 'class="collapsible-chevron" width="14" height="14"')}
              </div>
            </div>
            <div class="credits-card-wrapper collapsible-body" id="creditsTextureBody">
              <ul class="credits-list">
                <li class="credits-entry">
                  <p class="credits-entry-name">잔결 종이</p>
                  <p class="credits-entry-attribution">
                    <a href="https://www.magnific.com/kr/free-photo/gray-texture_997255.htm" target="_blank" rel="noopener noreferrer">designed by tirachard - Magnific.com</a>
                  </p>
                </li>
                <li class="credits-entry">
                  <p class="credits-entry-name">주름진 종이</p>
                  <p class="credits-entry-attribution">
                    <a href="https://www.magnific.com/kr/free-photo/white-paper-texture_1012237.htm" target="_blank" rel="noopener noreferrer">designed by kues1 - Magnific.com</a>
                  </p>
                </li>
                <li class="credits-entry">
                  <p class="credits-entry-name">닥나무 종이</p>
                  <p class="credits-entry-attribution">
                    <a href="https://www.magnific.com/kr/free-photo/beige-mulberry-paper-textured-background_15556689.htm" target="_blank" rel="noopener noreferrer">designed by rawpixel.com - Magnific.com</a>
                  </p>
                </li>
                <li class="credits-entry">
                  <p class="credits-entry-name">부드러운 석고</p>
                  <p class="credits-entry-attribution">
                    <a href="https://www.magnific.com/kr/free-photo/soft-plaster-texture_1129228.htm" target="_blank" rel="noopener noreferrer">designed by kues1 - Magnific.com</a>
                  </p>
                </li>
              </ul>
              <p class="credits-note">
                Magnific.com 무료 라이선스 — 상업적 이용 허용, 저작자 표기 필수.
              </p>
            </div>
          </div>
        </div>
      </div>
    `;
  }

  function bindDisplayTabEvents() {
    const themeSeg = document.getElementById('mobSettingsThemeSeg');
    if (themeSeg) {
      themeSeg.addEventListener('click', (e) => {
        const btn = e.target.closest('[data-theme-choice]');
        if (!btn) return;
        applyTheme(btn.dataset.themeChoice);
        renderMobileSettingsContent();
      });
    }

    const subSel = document.getElementById('mobSettingsSubthemeSelect');
    if (subSel) {
      subSel.addEventListener('change', (e) => {
        setSubtheme(e.target.value);
      });
    }

    const darkThumbSeg = document.getElementById('mobSettingsDarkThumbSeg');
    if (darkThumbSeg) {
      darkThumbSeg.addEventListener('click', (e) => {
        const btn = e.target.closest('[data-invert]');
        if (!btn) return;
        const next = btn.dataset.invert === 'true';
        applyDarkThumbInvert(next);
        darkThumbSeg.querySelectorAll('.btn-segment').forEach(b => {
          b.classList.toggle('active', (b.dataset.invert === 'true') === next);
        });
      });
    }

    const texSel = document.getElementById('mobSettingsTextureSelect');
    if (texSel) {
      texSel.addEventListener('change', (e) => {
        applyTexture(e.target.value);
        const row = document.getElementById('mobSettingsTextureStrengthRow');
        if (row) row.classList.toggle('hidden', state.texture === TEXTURE_NONE);
      });
    }

    const strengthSeg = document.getElementById('mobSettingsTextureStrengthSeg');
    if (strengthSeg) {
      strengthSeg.addEventListener('click', (e) => {
        const btn = e.target.closest('[data-strength]');
        if (!btn) return;
        applyTextureStrength(btn.dataset.strength);
        strengthSeg.querySelectorAll('.btn-segment').forEach(b => {
          b.classList.toggle('active', b.dataset.strength === state.textureStrength);
        });
      });
    }

    const layoutSeg = document.getElementById('mobSettingsLayoutSeg');
    if (layoutSeg) {
      layoutSeg.addEventListener('click', (e) => {
        const btn = e.target.closest('[data-view-mode]');
        if (!btn) return;
        if (typeof M.setViewMode === 'function') M.setViewMode(btn.dataset.viewMode);
        layoutSeg.querySelectorAll('.btn-segment').forEach(b => {
          b.classList.toggle('active', b.dataset.viewMode === state.viewMode);
        });
        const thumbRow = document.getElementById('mobSettingsThumbHeightRow');
        if (thumbRow) thumbRow.classList.toggle('hidden', state.viewMode !== 'grid');
      });
    }

    const thumbHeightSeg = document.getElementById('mobSettingsThumbHeightSeg');
    if (thumbHeightSeg) {
      thumbHeightSeg.addEventListener('click', (e) => {
        const btn = e.target.closest('[data-height]');
        if (!btn) return;
        applyThumbnailHeight(btn.dataset.height);
        thumbHeightSeg.querySelectorAll('.btn-segment').forEach(b => {
          b.classList.toggle('active', b.dataset.height === state.thumbnailHeight);
        });
      });
    }

    const sortSel = document.getElementById('mobSettingsSortSelect');
    if (sortSel) {
      sortSel.addEventListener('change', (e) => {
        state.sortBy = e.target.value;
        try { localStorage.setItem('paperdana_mobile_sort', state.sortBy); } catch (_) {}
        M.applyFiltersAndRender();
      });
    }

    const scopeSeg = document.getElementById('mobSettingsScopeSeg');
    if (scopeSeg) {
      scopeSeg.addEventListener('click', (e) => {
        const btn = e.target.closest('[data-scope]');
        if (!btn) return;
        setSearchScope(btn.dataset.scope);
        M.updateSearchScopeUI();
        scopeSeg.querySelectorAll('.btn-segment').forEach(b => {
          b.classList.toggle('active', b.dataset.scope === state.searchScope);
        });
        if (state.searchQuery.trim()) {
          M.runMobileServerSearch(state.searchQuery);
        }
      });
    }

    const subcolSeg = document.getElementById('mobSettingsSubcolSeg');
    if (subcolSeg) {
      subcolSeg.addEventListener('click', (e) => {
        const btn = e.target.closest('[data-include-sub]');
        if (!btn) return;
        const next = btn.dataset.includeSub === 'on';
        if (!state.settings) state.settings = {};
        state.settings.include_subcollections = next;
        try { localStorage.setItem(SUBCOL_STORAGE_KEY, next ? 'true' : 'false'); } catch (_) {}
        subcolSeg.querySelectorAll('.btn-segment').forEach(b => {
          b.classList.toggle('active', (b.dataset.includeSub === 'on') === next);
        });
        M.applyFiltersAndRender();
      });
    }
  }

  function bindVaultAppTabEvents() {
    const btnSwitch = document.getElementById('btnSettingsSwitchVault');
    if (btnSwitch) {
      btnSwitch.addEventListener('click', () => M.openVaultSheet());
    }

    const btnInstallPwa = document.getElementById('btnMobileInstallPwa');
    if (btnInstallPwa) {
      btnInstallPwa.addEventListener('click', async () => {
        const evt = M.deferredInstallPrompt;
        if (!evt || typeof evt.prompt !== 'function') return;
        btnInstallPwa.disabled = true;
        try {
          await evt.prompt();
          await evt.userChoice;
        } catch (_) {
        } finally {
          M.deferredInstallPrompt = null;
          renderMobileSettingsContent();
        }
      });
    }

    const hiddenSeg = document.getElementById('mobSettingsHiddenModeSeg');
    if (hiddenSeg) {
      hiddenSeg.addEventListener('click', async (e) => {
        const btn = e.target.closest('[data-hidden-mode]');
        if (!btn) return;
        const mode = btn.dataset.hiddenMode;
        if (!state.settings) state.settings = {};
        state.settings.hidden_papers_mode = mode;
        try { localStorage.setItem('paperdana_mobile_hidden_mode', mode); } catch (_) {}
        hiddenSeg.querySelectorAll('.btn-segment').forEach(b => {
          b.classList.toggle('active', b.dataset.hiddenMode === mode);
        });
        await M.loadPapers();
        if (state.searchQuery.trim()) {
          await M.runMobileServerSearch(state.searchQuery);
        }
      });
    }

    const btnRecentReadInfo = document.getElementById('btnMobileRecentReadInfo');
    if (btnRecentReadInfo) {
      btnRecentReadInfo.addEventListener('click', () => {
        M.showMobileToast('처음 연 글을 1쪽에서 바로 닫으면 기록되지 않고, 최소 2쪽 이상으로 이동해야 최근 읽음에 등록됩니다.', 'info', 4500);
      });
    }

    const recentDaysSeg = document.getElementById('mobSettingsRecentReadDaysSeg');
    if (recentDaysSeg) {
      recentDaysSeg.addEventListener('click', async (e) => {
        const btn = e.target.closest('[data-days]');
        if (!btn) return;
        const days = parseInt(btn.dataset.days, 10);
        if (![0, 1, 7, 30].includes(days)) return;
        if (!state.settings) state.settings = {};
        state.settings.recent_read_days = days;
        try { localStorage.setItem(RECENT_READ_DAYS_STORAGE_KEY, String(days)); } catch (_) {}
        state.recentReadPapers = null;
        recentDaysSeg.querySelectorAll('.btn-segment').forEach(b => {
          b.classList.toggle('active', parseInt(b.dataset.days, 10) === days);
        });
        if (state.currentTab === 'all' && state.shelfScope === 'recent_read' && typeof M.loadRecentReadPapers === 'function') {
          await M.loadRecentReadPapers();
        }
      });
    }
  }

  function bindCreditsTabEvents() {
    const copyEmailBtn = document.getElementById('btnCopyMobileCreditsEmail');
    if (copyEmailBtn) {
      copyEmailBtn.addEventListener('click', async () => {
        const email = copyEmailBtn.dataset.email || 'dana@paperdana.com';
        const ok = typeof M.copyTextToClipboard === 'function' ? await M.copyTextToClipboard(email) : false;
        if (ok) {
          M.showMobileToast(`이메일 주소가 복사되었습니다: ${email}`, 'success');
        } else {
          M.showMobileToast('클립보드 복사에 실패했습니다.', 'error');
        }
      });
    }

    ['creditsFontCard', 'creditsIconCard', 'creditsDataCard', 'creditsTextureCard'].forEach((cardId) => {
      const card = document.getElementById(cardId);
      const header = card ? card.querySelector('.collapsible-header') : null;
      if (!card || !header) return;
      const toggle = () => {
        const expanded = card.classList.toggle('is-expanded');
        header.setAttribute('aria-expanded', expanded ? 'true' : 'false');
      };
      header.addEventListener('click', toggle);
      header.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          toggle();
        }
      });
    });
  }

  function updateSettingsTabButtons() {
    if (!el.mobileSettingsTabs) return;
    el.mobileSettingsTabs.querySelectorAll('.mob-settings-tab').forEach(btn => {
      const active = btn.dataset.settingsTab === state.settingsTab;
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-selected', active ? 'true' : 'false');
    });
  }

  function renderMobileSettingsContent() {
    if (!el.mobileSettingsContent) return;
    updateSettingsTabButtons();
    const tab = state.settingsTab || 'display';
    if (tab === 'vault') {
      el.mobileSettingsContent.innerHTML = renderVaultAppTabHtml();
      refreshIcons(el.mobileSettingsContent);
      bindVaultAppTabEvents();
    } else if (tab === 'guide') {
      el.mobileSettingsContent.innerHTML = renderGuideTabHtml();
      refreshIcons(el.mobileSettingsContent);
    } else if (tab === 'credits') {
      el.mobileSettingsContent.innerHTML = renderCreditsTabHtml();
      refreshIcons(el.mobileSettingsContent);
      bindCreditsTabEvents();
    } else {
      el.mobileSettingsContent.innerHTML = renderDisplayTabHtml();
      refreshIcons(el.mobileSettingsContent);
      bindDisplayTabEvents();
    }
  }

  function openMobileSettingsView(tabOverride) {
    if (tabOverride) state.settingsTab = tabOverride;
    state.currentTab = 'settings';
    if (el.mobileSearchView) el.mobileSearchView.classList.add('hidden');
    if (el.feedContainer) el.feedContainer.classList.add('hidden');
    if (el.mobileSettingsView) el.mobileSettingsView.classList.remove('hidden');
    if (typeof M.updateBottomNavTabs === 'function') M.updateBottomNavTabs();
    renderMobileSettingsContent();
    global.scrollTo(0, 0);
  }

  function closeMobileSettingsView() {
    if (el.mobileSettingsView) el.mobileSettingsView.classList.add('hidden');
    if (el.feedContainer) el.feedContainer.classList.remove('hidden');
  }

  Object.assign(M, {
    openMobileSettingsView,
    closeMobileSettingsView,
    renderMobileSettingsContent,
  });
})(window);
