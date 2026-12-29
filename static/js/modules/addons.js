/**
 * Paperdana Add-ons (addons.js) — 추가 기능 규격 v1 (v0.10.35). 설계: docs/plan/261109-addon_spec_v1.md
 *
 * 본체가 맡는 것
 * - 관리 화면 탭: 설치된 기능(#addonsInstalledList) / 둘러보기(#addonsBrowseList).
 *   카드 모양·공통 동작([끄기|켜기] · [설정…] · [업데이트] · [재설치] · [삭제])은 모든 추가 기능이 같다(§6.1).
 *   '…'는 더 입력을 받는 단추에만([설정…]). [설치]는 확인 창 없이 바로.
 * - 따로 내려받기 (v0.10.39, 오너 결정): 실행하는 것은 이 PC 의 설치 복사본. 새 버전(앱에 들어 있는 것 · GitHub Releases)이
 *   있으면 알려 주고 [0.0.4로 업데이트]를 직접 누른다. 바로 전 버전 하나를 보관해 [되돌리기]. 서버 코드가 바뀌면 [지금 다시 시작].
 * - 상태 칸: 추가 기능은 status {state: ready|needs_setup|error, message} 만 준다. 색·앞말은 본체가(§6.2).
 * - 입구: 명세 entries 로 레일·머리 띠·오른쪽 클릭 단추를 그린다(§7).
 * - 정보 창 빌려주기(§6.3): 틀(머리 띠 '← …', 바닥 띠 단추)은 본체, 안은 추가 기능이 그린다.
 *   · 설정: 카드 [설정…] → 추가 기능의 settingsPanel.render(el, panel)
 *   · 작업 패널: 입구 → 추가 기능의 onLaunch(ctx) → api.inspector.open({ render })
 *   · 설명([자세히 보기]): 본체가 README · CHANGELOG 를 작은 마크다운으로 보여 준다.
 * - 화면 통로(§8): Paperdana.addons.define(id, (api) => ({ onLaunch, settingsPanel })).
 * - 아이콘(§10.3): Lucide 이름 · 한 색 SVG(글자색으로 칠함) · 테마별 그림 {light, dark}.
 */

(function (global) {
  'use strict';

  let addons = [];
  let catalog = { error: '', checked: false };   // GitHub Releases 목록 상태 (network · '')
  let categories = [
    { id: 'reading', label: '열람' },
    { id: 'editing', label: '편집' },
    { id: 'citation', label: '인용' },
    { id: 'language', label: '언어' },
    { id: 'organize', label: '정리' },
    { id: 'analysis', label: '분석' },
    { id: 'integration', label: '연동' },
    { id: 'ai', label: 'AI' },
    { id: 'utility', label: '편의' },
    { id: 'decor', label: '꾸미기' },
  ];
  let dismissedCatalogKey = '';                  // 세션 동안 숨긴 카탈로그 오류 시그니처
  let bound = false;
  let tab = 'installed';     // 'installed' | 'browse'
  const VIEW_MODE_KEYS = { installed: 'pd_addon_installed_view', browse: 'pd_addon_browse_view' };
  const viewModes = { installed: 'list', browse: 'list' };
  Object.keys(VIEW_MODE_KEYS).forEach(t => {
    try {
      const saved = localStorage.getItem(VIEW_MODE_KEYS[t]);
      if (saved === 'card' || saved === 'list') viewModes[t] = saved;
    } catch (e) { /* 기본 리스트형 */ }
  });
  let searchQuery = '';
  const objFilters = { installed: 'all', browse: 'all' };
  let browseCategory = null;
  const impls = {};          // id → define 이 돌려준 것
  const loadedAssets = new Set();

  function categoryLabel(key) {
    const k = String(key || '').trim().toLowerCase();
    const found = categories.find(c => c.id === k);
    return found ? found.label : '';
  }

  function categoryLabels(a) {
    const raw = Array.isArray(a && a.categories) ? a.categories : [];
    const out = [];
    for (const k of raw) {
      const lbl = categoryLabel(k);
      if (lbl && !out.includes(lbl)) out.push(lbl);
      if (out.length >= 2) break;
    }
    return out;
  }

  // 정보 창 패널 (한 번에 하나): { kind: 'settings' | 'info' | 'work', id, prevStage, render, onClose, footer }
  let panel = null;
  let infoTab = 'readme';
  let headerBound = false;

  function $(id) { return document.getElementById(id); }
  function esc(s) {
    if (typeof escapeHtml === 'function') return escapeHtml(s);
    return String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }
  function lucide(name, size) {
    const s = size || 14;
    return typeof lucideIcon === 'function' ? lucideIcon(name, `width="${s}" height="${s}"`) : '';
  }
  function req(url, options) { return (global.adminFetch || fetch)(url, options || {}); }
  function find(id) { return addons.find(x => x.id === id) || null; }
  function isActive(id) { const a = find(id); return !!(a && a.active); }
  function onView() { return typeof state !== 'undefined' && state.currentView === 'addons'; }
  function onPaperView() { return typeof state !== 'undefined' && (state.currentView === 'library' || state.currentView === 'detail'); }
  function contentEl() { return $('sidebarRightContent'); }
  function stage() { return typeof state !== 'undefined' ? state.rightSidebarStage : 1; }
  function setStage(n) { if (typeof setRightSidebarStage === 'function') setRightSidebarStage(n, true, false); }

  // ── 아이콘 (규격 §10.3) ─────────────────────────────────────────────────────
  function isDark() {
    const t = document.documentElement.getAttribute('data-theme');
    return typeof isDarkTheme === 'function' ? !!isDarkTheme(t) : false;
  }

  // ── 외부 단색 SVG 안전 인라인 승격 (XSS 차단 + S/M/L stroke-width 추종) ─────
  const SVG_NS = 'http://www.w3.org/2000/svg';
  const SVG_SAFE_TAGS = new Set(['path', 'circle', 'rect', 'line', 'polyline', 'polygon', 'ellipse']);
  const SVG_SAFE_ATTRS = new Set(['d', 'cx', 'cy', 'r', 'rx', 'ry', 'x', 'y', 'x1', 'y1', 'x2', 'y2', 'width', 'height', 'points', 'transform']);
  const svgTemplateCache = new Map(); // url -> SVGElement | null
  const svgPendingMap = new Map();    // url -> Promise<SVGElement | null>
  let svgHydrateQueued = false;

  function buildSafeAddonSvg(xmlText) {
    try {
      const doc = new DOMParser().parseFromString(xmlText, 'image/svg+xml');
      if (!doc || doc.querySelector('parsererror')) return null;
      const srcRoot = doc.querySelector('svg');
      if (!srcRoot) return null;
      const nodes = srcRoot.querySelectorAll('path, circle, rect, line, polyline, polygon, ellipse');
      if (!nodes.length) return null;

      const vbRaw = (srcRoot.getAttribute('viewBox') || '').trim();
      const vb = /^-?\d+(?:\.\d+)?(?:\s+-?\d+(?:\.\d+)?){3}$/.test(vbRaw) ? vbRaw : '0 0 24 24';

      const svg = document.createElementNS(SVG_NS, 'svg');
      svg.setAttribute('class', 'addon-icon-svg');
      svg.setAttribute('aria-hidden', 'true');
      svg.setAttribute('viewBox', vb);
      svg.setAttribute('fill', 'none');
      svg.setAttribute('stroke', 'currentColor');
      svg.setAttribute('stroke-width', '2');
      svg.setAttribute('stroke-linecap', 'round');
      svg.setAttribute('stroke-linejoin', 'round');

      nodes.forEach(srcNode => {
        const tag = (srcNode.localName || srcNode.tagName || '').toLowerCase();
        if (!SVG_SAFE_TAGS.has(tag)) return;
        const dst = document.createElementNS(SVG_NS, tag);
        SVG_SAFE_ATTRS.forEach(attr => {
          const val = srcNode.getAttribute(attr);
          if (val !== null) dst.setAttribute(attr, val);
        });
        svg.appendChild(dst);
      });
      return svg.childNodes.length ? svg : null;
    } catch (e) {
      return null;
    }
  }

  function loadSafeAddonSvg(url) {
    if (svgTemplateCache.has(url)) return Promise.resolve(svgTemplateCache.get(url));
    if (svgPendingMap.has(url)) return svgPendingMap.get(url);
    const p = fetch(url, { credentials: 'same-origin' })
      .then(res => (res.ok ? res.text() : ''))
      .then(text => {
        const tpl = text ? buildSafeAddonSvg(text) : null;
        svgTemplateCache.set(url, tpl);
        svgPendingMap.delete(url);
        return tpl;
      })
      .catch(() => {
        svgPendingMap.delete(url);
        return null;
      });
    svgPendingMap.set(url, p);
    return p;
  }

  function applyAddonSvgToSpan(span, tpl) {
    if (!span || !span.isConnected || !tpl) return;
    const size = span.dataset.addonSvgSize || '16';
    const svg = tpl.cloneNode(true);
    svg.setAttribute('width', size);
    svg.setAttribute('height', size);
    span.replaceWith(svg);
  }

  function hydrateAddonSvgMasks(root) {
    const scope = root && root.querySelectorAll ? root : document;
    const spans = scope.querySelectorAll('span.addon-icon-mask[data-addon-svg-url]');
    if (!spans.length) return;
    spans.forEach(span => {
      const url = span.dataset.addonSvgUrl;
      if (!url) return;
      if (svgTemplateCache.has(url)) {
        const cached = svgTemplateCache.get(url);
        if (cached) applyAddonSvgToSpan(span, cached);
        return;
      }
      loadSafeAddonSvg(url).then(tpl => {
        if (tpl) applyAddonSvgToSpan(span, tpl);
      });
    });
  }

  function scheduleAddonSvgHydrate() {
    if (svgHydrateQueued) return;
    svgHydrateQueued = true;
    queueMicrotask(() => {
      svgHydrateQueued = false;
      hydrateAddonSvgMasks();
    });
  }

  function safeCssAddonUrl(rawUrl) {
    const u = String(rawUrl || '').trim();
    if (!u || !/^\/static\/addons\/[A-Za-z0-9_./?=&%-]+$/.test(u) || u.includes('..')) {
      return '';
    }
    return u;
  }

  function safeCssSelectorValue(raw) {
    const s = String(raw || '');
    if (typeof CSS !== 'undefined' && typeof CSS.escape === 'function') {
      return CSS.escape(s);
    }
    return s.replace(/["\\]/g, '\\$&');
  }

  /** spec: {type:'lucide', name} | {type:'mask', url} | {type:'image', light, dark} */
  function iconHtml(spec, size) {
    const s = Number.isFinite(Number(size)) ? Math.max(8, Math.min(128, Number(size))) : 16;
    if (!spec || spec.type === 'lucide') return lucide((spec && spec.name) || 'blocks', s);
    if (spec.type === 'mask') {
      const safeUrl = safeCssAddonUrl(spec.url);
      if (!safeUrl) return lucide('blocks', s);
      scheduleAddonSvgHydrate();
      return `<span class="addon-icon-mask" aria-hidden="true" data-addon-svg-url="${esc(safeUrl)}" data-addon-svg-size="${s}" style="width:${s}px;height:${s}px;--addon-icon-url:url('${safeUrl}')"></span>`;
    }
    return `<img class="addon-icon-img" alt="" width="${s}" height="${s}" data-light="${esc(spec.light)}" data-dark="${esc(spec.dark)}" src="${esc(isDark() ? spec.dark : spec.light)}">`;
  }

  function applyThemeIcons() {
    const dark = isDark();
    document.querySelectorAll('img.addon-icon-img').forEach(img => {
      const want = dark ? img.dataset.dark : img.dataset.light;
      if (want && img.getAttribute('src') !== want) img.setAttribute('src', want);
    });
    hydrateAddonSvgMasks();
  }

  // ── 마크다운 (README · CHANGELOG) — PaperdanaCore.renderMarkdown 공용 엔진 사용 (https 링크만 허용) ────────
  function mdToHtml(src) {
    return PaperdanaCore.renderMarkdown(src, {
      allowDeepLinks: false,
      httpsOnly: true,
      headingOffset: 2,
      hardLineBreaks: false,
      ulClass: '',
      olClass: '',
      wrapperClass: '',
    });
  }

  // ── 상태 (규격 §6.2) ─────────────────────────────────────────────────────────
  function statusBadgeText(a) {
    if (!a.compatible) return '쓸 수 없음';
    if (!a.installed) return '미설치';
    if (!a.enabled) return '비활성';
    const st = a.status || {};
    if (st.state === 'needs_setup') return '설정 필요';
    if (st.state === 'error') return '오류';
    return '활성';
  }

  function statusMessage(a) {
    if (!a.compatible) return a.compat_reason || '';
    if (!a.installed || !a.enabled) return '';
    const st = a.status || {};
    return st.message || '';
  }

  function statusTone(a) {
    if (!a.compatible) return 'is-tone-caution';
    if (!a.installed || !a.enabled) return 'is-tone-dim';
    const s = (a.status || {}).state;
    return s === 'needs_setup' || s === 'error' ? 'is-tone-caution' : 'is-tone-ok';
  }

  function authorHtml(a) {
    if (!a.author) return '';
    const authorEsc = esc(a.author);
    if (a.tier === 'first_party') {
      return `<span class="addon-author-badge is-first-party">${authorEsc}<span class="addon-author-badge-icon">${lucide('badge-check', 13)}</span></span>`;
    }
    if (a.tier === 'second_party') {
      return `<span class="addon-author-badge is-second-party">${authorEsc}<span class="addon-author-badge-icon">${lucide('circle-check', 13)}</span></span>`;
    }
    return authorEsc;
  }

  function isSideloaded(a) {
    return !!(a && (a.sideloaded || (a.installed && !a.bundled_version && !a.release_version)));
  }

  function sideloadBadgeHtml(a) {
    if (!a || a.bundled_version || a.tier === 'first_party' || a.tier === 'second_party') return '';
    // 1. 중앙 카탈로그 외 사용자가 직접 등록한 저장소로 업데이트 추적 중인 경우: GitHub 아이콘 + 추적 툴팁
    if (a.custom_repo_registered && a.github_repo) {
      return `<span class="addon-github-repo-badge" title="업데이트 추적: ${esc(a.github_repo)}" aria-label="업데이트 추적: ${esc(a.github_repo)}"><span class="addon-github-icon" aria-hidden="true"></span></span>`;
    }
    // 2. 중앙 카탈로그 외 GitHub에서 직접 설치했으나 저장소 추적이 해제된 경우: 동일 GitHub 아이콘 + 추적 미적용 툴팁
    if (a.install_source === 'github' && !a.in_catalog) {
      const ghLabel = a.github_repo ? `GitHub 설치: ${esc(a.github_repo)}` : 'GitHub 설치';
      return `<span class="addon-github-repo-badge" title="${ghLabel}" aria-label="${ghLabel}"><span class="addon-github-icon" aria-hidden="true"></span></span>`;
    }
    // 3. ZIP으로 설치되었으나 등록된 저장소가 없는 순수 오프라인 애드온: [ZIP] 뱃지만 표시
    if (a.install_source === 'zip' || isSideloaded(a)) {
      return '<span class="addon-sideload-tag">ZIP</span>';
    }
    return '';
  }

  function subLine(a) {
    const parts = [];
    if (a.version) parts.push(esc(a.version));
    let auth = authorHtml(a);
    const badge = sideloadBadgeHtml(a);
    if (badge) {
      auth = auth ? `${auth} ${badge}` : badge;
    }
    if (auth) parts.push(auth);
    return parts.join(' · ');
  }

  // ── 설치된 기능 카드 (규격 §6.1) ───────────────────────────────────────────────
  function cardHead(a, right) {
    return `
        <div class="addon-card-head">
          <span class="addon-card-icon">${iconHtml(a.icon, 28)}</span>
          <div class="addon-card-titles">
            <div class="addon-card-name">${esc(a.name)}</div>
            <div class="addon-card-sub">${subLine(a)}</div>
          </div>
          ${right ? `<div class="addon-card-head-right">${right}</div>` : ''}
        </div>`;
  }

  function installedStatusKey(a) {
    if (!a.compatible) return 'incompatible';
    if (!a.enabled) return 'disabled';
    const st = (a.status || {}).state;
    if (st === 'needs_setup') return 'needs_setup';
    if (st === 'error') return 'error';
    return 'active';
  }

  function installedCardHtml(a) {
    const isSel = !!(panel && (panel.kind === 'info' || panel.kind === 'settings') && panel.id === a.id);
    const isList = viewModes.installed === 'list';
    const canTurnOn = a.compatible || a.enabled;
    const switchBtn = `
          <div class="addon-card-head-control">
            <button type="button" class="pd-switch ${a.enabled ? 'is-on' : ''}" role="switch" aria-checked="${a.enabled ? 'true' : 'false'}"
              aria-label="${esc(a.name)} 켜기"
              data-addon-act="${a.enabled ? 'disable' : 'enable'}" ${canTurnOn ? '' : 'disabled'}><span class="pd-switch-knob"></span></button>
          </div>`;
    const rollbackBtn = a.previous_version
      ? `<button type="button" class="btn btn-secondary btn-sm btn-addon-icon-action" data-addon-act="rollback" data-tooltip="이전 버전(${esc(a.previous_version)})으로 되돌리기" aria-label="되돌리기">${lucide('undo-2')}</button>`
      : '';
    const reinstallBtn = `<button type="button" class="btn btn-secondary btn-sm btn-addon-icon-action" data-addon-act="reinstall" ${a.compatible ? '' : 'disabled'} data-tooltip="재설치" aria-label="재설치">${lucide('rotate-ccw')}</button>`;
    const uninstallBtn = `<button type="button" class="btn btn-sm btn-danger btn-addon-icon-action" data-addon-act="uninstall" data-tooltip="삭제" aria-label="삭제">${lucide('trash-2')}</button>`;
    let updateBtn = '';
    const pending = pendingActions.get(a.id);
    if (pending && (pending.action === 'update' || pending.action === 'install' || pending.action === 'reinstall')) {
      const fallbackText = pending.action === 'update' ? '업데이트 중...' : (pending.action === 'reinstall' ? '재설치 중...' : '설치 중...');
      const text = pending.label || fallbackText;
      updateBtn = `<button type="button" class="btn btn-primary btn-sm btn-addon-action btn-addon-update is-pending" disabled>${lucide('loader-circle')}<span>${esc(text)}</span></button>`;
    } else if (a.dev_mode && !(typeof state !== 'undefined' && state.hideDebugUi) && document.documentElement.dataset.hideDebugUi !== '1') {
      updateBtn = `<span class="addon-dev-badge" data-tooltip="개발 모드 - 앱 폴더의 코드를 바로 씁니다">${lucide('check', 13)}<span>개발 모드</span></span>`;
    } else if (a.update_available) {
      updateBtn = `<button type="button" class="btn btn-primary btn-sm btn-addon-action btn-addon-update" data-addon-act="update" data-tooltip="${esc(a.installed_version)} → ${esc(a.latest_version)}">${lucide('download')}<span>${esc(a.latest_version)} 업데이트</span></button>`;
    }
    const restartBtn = a.pending_restart
      ? `<button type="button" class="btn btn-primary btn-sm btn-addon-action btn-addon-restart" data-addon-act="restart" data-tooltip="서버에 변경사항을 적용하려면 재시작이 필요합니다">${lucide('refresh-cw')}<span>재시작 적용</span></button>`
      : '';
    const settingsBtn = a.has_settings
      ? `<button type="button" class="btn btn-primary btn-sm btn-addon-settings" data-addon-act="settings" data-tooltip="설정" aria-label="설정">${lucide('bolt')}</button>`
      : '';
    const msg = statusMessage(a);
    const statusLine = `
        <div class="addon-card-status-row">
          <span class="addon-status ${statusTone(a)}">${esc(statusBadgeText(a))}</span>
          ${msg ? `<span class="addon-status-msg" title="${esc(msg)}">${esc(msg)}</span>` : ''}
        </div>`;

    if (isList) {
      return `
        <div class="settings-section addon-card is-list-row${isSel ? ' is-selected' : ''}" data-addon-id="${esc(a.id)}">
          <span class="addon-card-icon">${iconHtml(a.icon, 28)}</span>
          <div class="addon-list-main">
            <div class="addon-list-title-row">
              <span class="addon-card-name">${esc(a.name)}</span>
              <span class="addon-card-sub">${subLine(a)}</span>
            </div>
            ${statusLine}
          </div>
          <div class="addon-list-right">
            <div class="addon-card-actions">
              ${restartBtn}
              ${updateBtn}
              ${rollbackBtn}
              ${reinstallBtn}
              ${uninstallBtn}
              ${settingsBtn}
            </div>
            ${switchBtn}
          </div>
        </div>`;
    }

    return `
      <div class="settings-section addon-card is-grid-card${isSel ? ' is-selected' : ''}" data-addon-id="${esc(a.id)}">
        ${cardHead(a, switchBtn)}
        ${statusLine}
        <div class="addon-card-footer">
          <div class="addon-card-primary-actions">
            ${restartBtn}
            ${updateBtn}
          </div>
          <div class="addon-card-actions">
            ${rollbackBtn}
            ${reinstallBtn}
            ${uninstallBtn}
            ${settingsBtn}
          </div>
        </div>
      </div>`;
  }

  // ── 목록 정렬 (탭마다 따로, 이 브라우저에 둔다) ─────────────────────────────────────
  // v0.10.41 설치된 기능: 켜고 끌 때 카드가 자리를 옮기지 않게 '켜진 것 먼저'를 없앴다.
  // v0.10.42: 앱 공통 [정렬] 캡슐과 애드온 검색 툴바 [정렬] 그룹이 같은 정렬 상태를 양방향 동기화한다.
  const SORT_TYPES = {
    installed: [['installed', '설치순'], ['name', '이름순']],
    browse: [['updated', '업데이트순'], ['name', '이름순']],
  };
  const SORT_DEFAULT = { installed: 'installed', updated: 'updated_desc', name: 'name' };   // 종류를 처음 고를 때의 방향
  const SORT_KEYS = { installed: 'pd_addon_installed_sort', browse: 'pd_addon_browse_sort' };
  const sorts = { installed: 'installed', browse: 'updated_desc' };
  Object.keys(SORT_KEYS).forEach(t => {
    try {
      const v = localStorage.getItem(SORT_KEYS[t]);
      if (v && SORT_TYPES[t].some(([k]) => v === k || v === `${k}_desc`)) sorts[t] = v;
    } catch (e) { /* 기본 */ }
  });

  const byName = (a, b) => a.name.localeCompare(b.name, 'ko');
  const byInstall = (a, b) => (a.installed_at || '').localeCompare(b.installed_at || '') || byName(a, b);
  const byUpdated = (a, b) => (a.last_updated || '').localeCompare(b.last_updated || '') || byName(a, b);
  function sortCmp(key) {
    const base = { installed: byInstall, updated: byUpdated, name: byName }[key.replace(/_desc$/, '')] || byName;
    return key.endsWith('_desc') ? (a, b) => base(b, a) : base;
  }

  function installedList() {
    return addons.filter(a => a.installed).sort(sortCmp(sorts.installed));
  }

  function browseList() {
    const cmp = sortCmp(sorts.browse);
    return addons
      .filter(a => a.bundled_version || a.release_version)
      .sort((a, b) => (a.compatible === b.compatible ? 0 : (a.compatible ? -1 : 1)) || cmp(a, b));
  }

  function matchesSearch(a, q) {
    if (!q) return true;
    const msg = statusMessage(a);
    const hay = [
      a.name || '',
      a.id || '',
      a.description || '',
      a.author || '',
      msg || '',
      categoryLabels(a).join(' '),
    ].join(' ').toLowerCase();
    return hay.includes(q);
  }

  function filteredInstalledList() {
    const base = installedList();
    const f = objFilters.installed;
    const q = searchQuery.trim().toLowerCase();
    return base.filter(a => {
      if (f === 'active' && installedStatusKey(a) !== 'active') return false;
      if (f === 'disabled' && installedStatusKey(a) !== 'disabled') return false;
      if (f === 'needs_setup' && installedStatusKey(a) !== 'needs_setup') return false;
      if (f === 'error' && installedStatusKey(a) !== 'error') return false;
      if (f === 'incompatible' && installedStatusKey(a) !== 'incompatible') return false;
      if (f === 'update' && !(a.update_available && !a.dev_mode)) return false;
      return matchesSearch(a, q);
    });
  }

  function filteredBrowseList() {
    const base = browseList();
    const f = objFilters.browse;
    const q = searchQuery.trim().toLowerCase();
    return base.filter(a => {
      if (f === 'featured' && !a.featured) return false;
      if (f === 'official' && a.tier !== 'first_party' && a.tier !== 'second_party') return false;
      if (f === 'not_installed' && a.installed) return false;
      if (f === 'update' && !(a.installed && a.update_available && !a.dev_mode)) return false;
      if (browseCategory && !(Array.isArray(a.categories) && a.categories.includes(browseCategory))) return false;
      return matchesSearch(a, q);
    });
  }

  function setViewMode(mode) {
    if (mode !== 'card' && mode !== 'list') return;
    if (viewModes[tab] === mode) return;
    viewModes[tab] = mode;
    try { localStorage.setItem(VIEW_MODE_KEYS[tab], mode); } catch (e) { /* 이번에만 */ }
    render();
  }

  function resetFilters() {
    searchQuery = '';
    objFilters[tab] = 'all';
    if (tab === 'browse') browseCategory = null;
    const inp = $('addonsSearchInput');
    if (inp) inp.value = '';
    render();
    if (onView() && !panel) renderInspector();
  }

  /** type: 지금 탭의 정렬 종류 — 이미 그 종류면 방향을 뒤집고, 아니면 그 종류의 기본 방향으로 */
  function setSort(type) {
    if (!SORT_TYPES[tab] || !SORT_TYPES[tab].some(([k]) => k === type)) return;
    const cur = sorts[tab];
    sorts[tab] = cur.replace(/_desc$/, '') === type ? (cur.endsWith('_desc') ? type : `${type}_desc`) : SORT_DEFAULT[type];
    try { localStorage.setItem(SORT_KEYS[tab], sorts[tab]); } catch (e) { /* 이번에만 */ }
    render();
    if (onView() && !panel) renderInspector();
  }

  function sortIndicator(type, key) {
    const on = key.replace(/_desc$/, '') === type;
    const desc = on ? key.endsWith('_desc') : SORT_DEFAULT[type].endsWith('_desc');
    if (type === 'name') return desc ? 'Za' : 'Az';
    return desc ? String(new Date().getFullYear()) : '1991';
  }

  function sortButtonsHtml(btnCls) {
    const key = sorts[tab];
    const cls = btnCls || 'btn-fab-sort';
    return SORT_TYPES[tab].map(([type, label]) => {
      const alpha = type === 'name' ? ' sort-indicator-alpha' : '';
      const on = key.replace(/_desc$/, '') === type;
      return `<button type="button" class="${cls}${on ? ' active' : ''}" data-addon-sort="${type}"><span class="sort-label">${label}</span><span class="sort-indicator${alpha}">${sortIndicator(type, key)}</span></button>`;
    }).join('');
  }

  /**
   * 앱 공통 우측 레일 [정렬] 캡슐과 애드온 검색 툴바 [정렬] 그룹을 양방향 동기화한다.
   */
  function syncSortControl() {
    const here = onView();
    const lib = $('fabSortGroup');
    const grp = $('fabAddonSortGroup');
    const toolbarSort = $('addonsToolbarSortGroup');
    if (toolbarSort) toolbarSort.innerHTML = sortButtonsHtml('btn-addons-sort');
    if (lib) lib.style.display = here ? 'none' : '';
    if (grp) {
      grp.style.display = here ? '' : 'none';
      if (here) grp.innerHTML = sortButtonsHtml('btn-fab-sort');
    }
    if (!here) return;
    const fab = $('quickSortFAB');
    if (fab) fab.style.display = 'flex';
    ['btnRightRailSort', 'btnRightFullSort'].forEach(id => {
      const btn = $(id);
      if (!btn) return;
      btn.disabled = false;
      btn.classList.remove('disabled');
    });
  }

  function renderToolbar() {
    const clearBtn = $('btnAddonsSearchClear');
    if (clearBtn) clearBtn.hidden = !searchQuery.trim();

    const mode = viewModes[tab] || 'list';
    document.querySelectorAll('#addonsViewModeToggle [data-addon-view-mode]').forEach(btn => {
      const active = btn.dataset.addonViewMode === mode;
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-pressed', active ? 'true' : 'false');
    });

    const container = $('addonsPageContainer');
    if (container) {
      container.classList.toggle('is-view-list', mode === 'list');
      container.classList.toggle('is-view-card', mode === 'card');
    }

    const chipsEl = $('addonsFilterChips');
    const catSelectEl = $('addonsCategorySelect');
    const countEl = $('addonsResultCount');
    if (!chipsEl) return;

    if (tab === 'installed') {
      if (catSelectEl) {
        catSelectEl.hidden = true;
        catSelectEl.classList.remove('is-active');
      }
      const base = installedList();
      const counts = { active: 0, disabled: 0, needs_setup: 0, error: 0, incompatible: 0, update: 0 };
      for (const a of base) {
        const sk = installedStatusKey(a);
        if (counts[sk] !== undefined) counts[sk] += 1;
        if (a.update_available && !a.dev_mode) counts.update += 1;
      }
      // 조건부 상태 칩(설정 필요/오류/쓸 수 없음/업데이트)이 0건으로 줄면 전체로 자동 복귀
      if (['needs_setup', 'error', 'incompatible', 'update'].includes(objFilters.installed) && !counts[objFilters.installed]) {
        objFilters.installed = 'all';
      }
      const chips = [
        ['all', `전체 ${base.length}`],
        ['active', `활성 ${counts.active}`],
        ['disabled', `비활성 ${counts.disabled}`],
      ];
      if (counts.needs_setup > 0) chips.push(['needs_setup', `설정 필요 ${counts.needs_setup}`]);
      if (counts.error > 0) chips.push(['error', `오류 ${counts.error}`]);
      if (counts.incompatible > 0) chips.push(['incompatible', `쓸 수 없음 ${counts.incompatible}`]);
      if (counts.update > 0) chips.push(['update', `업데이트 ${counts.update}`]);

      chipsEl.innerHTML = chips.map(([key, label]) => {
        const active = objFilters.installed === key;
        const tone = (key === 'error' || key === 'needs_setup' || key === 'incompatible') ? ' is-caution' : '';
        return `<button type="button" class="btn-addon-filter-chip${active ? ' active' : ''}${tone}" data-addon-obj-filter="${key}">${esc(label)}</button>`;
      }).join('');
      if (countEl) {
        const shown = filteredInstalledList().length;
        countEl.textContent = (shown !== base.length) ? `${shown} / ${base.length}개` : `${base.length}개`;
      }
      return;
    }

    // 둘러보기: 객관 필터 칩 + 카테고리 드롭다운
    const base = browseList();
    const featCount = base.filter(a => a.featured).length;
    const updCount = base.filter(a => a.installed && a.update_available && !a.dev_mode).length;
    if (objFilters.browse === 'featured' && !featCount) objFilters.browse = 'all';
    if (objFilters.browse === 'update' && !updCount) objFilters.browse = 'all';
    if (browseCategory && !base.some(a => Array.isArray(a.categories) && a.categories.includes(browseCategory))) {
      browseCategory = null;
    }

    const objChips = [
      ['all', `전체 ${base.length}`],
    ];
    if (featCount > 0) objChips.push(['featured', '추천']);
    objChips.push(['official', '공식'], ['not_installed', '미설치']);
    if (updCount > 0) objChips.push(['update', `업데이트 ${updCount}`]);

    const objHtml = objChips.map(([key, label]) => {
      const active = objFilters.browse === key;
      return `<button type="button" class="btn-addon-filter-chip${active ? ' active' : ''}" data-addon-obj-filter="${key}">${esc(label)}</button>`;
    }).join('');

    const presentCats = categories.filter(c => base.some(a => Array.isArray(a.categories) && a.categories.includes(c.id)));
    chipsEl.innerHTML = objHtml;
    if (catSelectEl) {
      if (presentCats.length) {
        catSelectEl.hidden = false;
        const opts = ['<option value="">카테고리: 전체</option>'].concat(
          presentCats.map(c => {
            const cnt = base.filter(a => Array.isArray(a.categories) && a.categories.includes(c.id)).length;
            return `<option value="${esc(c.id)}">${esc(c.label)} (${cnt})</option>`;
          })
        );
        catSelectEl.innerHTML = opts.join('');
        catSelectEl.value = browseCategory || '';
        catSelectEl.classList.toggle('is-active', !!browseCategory);
      } else {
        catSelectEl.hidden = true;
        catSelectEl.value = '';
        catSelectEl.classList.remove('is-active');
      }
    }
    if (countEl) {
      const shown = filteredBrowseList().length;
      countEl.textContent = (shown !== base.length) ? `${shown} / ${base.length}개` : `${base.length}개`;
    }
  }

  function emptyFilteredHtml() {
    return `
      <div class="settings-section addon-empty-card">
        <div class="addon-empty-text">조건에 맞는 애드온이 없습니다.</div>
        <button type="button" class="btn btn-secondary btn-sm" data-addon-reset-filters="1">${lucide('rotate-ccw')}<span>필터 초기화</span></button>
      </div>`;
  }

  function installedHtml() {
    const base = installedList();
    if (!base.length) {
      return `
        <div class="settings-section addon-empty-card">
          <div class="addon-empty-text">설치된 애드온이 없습니다.</div>
          <button type="button" class="btn btn-secondary btn-sm" data-addon-goto="browse">${lucide('shelving-unit')}<span>둘러보기</span></button>
        </div>`;
    }
    const list = filteredInstalledList();
    if (!list.length) return emptyFilteredHtml();
    return list.map(installedCardHtml).join('');
  }

  let pendingActions = new Map(); // addonId -> { action: 'install' | 'update' | ... }

  function browseHeadRight(a, isList = false) {
    if (!a.compatible) {
      const reason = a.compat_reason || '쓸 수 없음';
      if (isList) {
        return `<button type="button" class="btn btn-secondary btn-sm btn-addon-install is-list-icon" disabled aria-label="${esc(reason)}">${lucide('circle-alert', 15)}</button>`;
      }
      return `<button type="button" class="btn btn-secondary btn-sm btn-addon-install" disabled>${esc(reason)}</button>`;
    }
    const pending = pendingActions.get(a.id);
    if (pending && (pending.action === 'update' || pending.action === 'install' || pending.action === 'reinstall')) {
      const fallbackText = pending.action === 'update' ? '업데이트 중...' : (pending.action === 'reinstall' ? '재설치 중...' : '설치 중...');
      const text = pending.label || fallbackText;
      if (isList) {
        return `<button type="button" class="btn btn-primary btn-sm btn-addon-install is-pending is-list-icon" disabled aria-label="${esc(text)}">${lucide('loader-circle', 15)}</button>`;
      }
      return `<button type="button" class="btn btn-primary btn-sm btn-addon-install is-pending" disabled>${lucide('loader-circle', 14)}<span>${esc(text)}</span></button>`;
    }
    if (a.installed && a.update_available && !a.dev_mode) {
      if (isList) {
        return `<button type="button" class="btn btn-primary btn-sm btn-addon-install btn-addon-update is-list-icon" data-addon-act="update" data-tooltip="${esc(a.installed_version)} → ${esc(a.latest_version)}" aria-label="${esc(a.latest_version)} 업데이트">${lucide('arrow-up', 15)}</button>`;
      }
      return `<button type="button" class="btn btn-primary btn-sm btn-addon-install btn-addon-update" data-addon-act="update" data-tooltip="${esc(a.installed_version)} → ${esc(a.latest_version)}">${lucide('download')}<span>${esc(a.latest_version)} 업데이트</span></button>`;
    }
    if (a.installed) {
      if (isList) {
        return `<span class="addon-installed-badge is-list-icon" aria-label="설치됨">${lucide('check', 16)}</span>`;
      }
      return `<span class="addon-installed-badge">${lucide('check', 14)}<span>설치됨</span></span>`;
    }
    if (isList) {
      return `<button type="button" class="btn btn-primary btn-sm btn-addon-install is-list-icon" data-addon-act="install" aria-label="설치">${lucide('download', 15)}</button>`;
    }
    return `<button type="button" class="btn btn-primary btn-sm btn-addon-install" data-addon-act="install">${lucide('download')}<span>설치</span></button>`;
  }

  function browseCardHtml(a) {
    const isSel = !!(panel && (panel.kind === 'info' || panel.kind === 'settings') && panel.id === a.id);
    const isList = viewModes.browse === 'list';
    const catLabels = categoryLabels(a);
    const catPills = catLabels.map(lbl => `<span class="addon-category-pill">${esc(lbl)}</span>`).join('');
    const updatedStr = a.last_updated ? esc(a.last_updated) : '';

    if (isList) {
      const listMeta = (catPills || updatedStr)
        ? `<div class="addon-list-meta">
             ${catPills ? `<div class="addon-list-cats">${catPills}</div>` : ''}
             ${updatedStr ? `<span class="addon-list-updated">${updatedStr}</span>` : ''}
           </div>`
        : '';
      return `
        <div class="settings-section addon-card addon-browse-card is-list-row${isSel ? ' is-selected' : ''}" data-addon-id="${esc(a.id)}">
          <span class="addon-card-icon">${iconHtml(a.icon, 28)}</span>
          <div class="addon-list-main">
            <div class="addon-list-title-row">
              <span class="addon-card-name">${esc(a.name)}</span>
              <span class="addon-card-sub">${subLine(a)}</span>
            </div>
            <p class="addon-card-desc is-single-line">${esc(a.description)}</p>
          </div>
          <div class="addon-list-right">
            ${listMeta}
            <div class="addon-list-action">${browseHeadRight(a, true)}</div>
          </div>
        </div>`;
    }

    const metaFooter = (catPills || updatedStr)
      ? `<div class="addon-browse-card-meta">
           <div class="addon-browse-card-cats">${catPills}</div>
           ${updatedStr ? `<span class="addon-browse-card-updated">${updatedStr}</span>` : ''}
         </div>`
      : '';
    return `
      <div class="settings-section addon-card addon-browse-card is-grid-card${isSel ? ' is-selected' : ''}" data-addon-id="${esc(a.id)}">
        <div class="addon-browse-card-top">
          ${cardHead(a, browseHeadRight(a))}
          <p class="addon-card-desc">${esc(a.description)}</p>
        </div>
        ${metaFooter}
      </div>`;
  }

  function encodeRepoPath(repo) {
    return String(repo || '').trim().split('/').map(encodeURIComponent).join('/');
  }

  function _formatRepoErr(e) {
    const st = Number(e && e.status) || 0;
    if (st === 401) return '저장소 인증 정보를 확인해 주세요 (401)';
    if (st === 403) return '저장소 접근 권한이 없거나 요청 한도를 초과했습니다 (403)';
    if (st === 404) return '저장소를 찾을 수 없거나 접근 권한이 없습니다 (404)';
    if (st > 0) return `저장소를 불러오지 못했습니다 (HTTP ${st})`;
    return '저장소에 연결하지 못했습니다 (네트워크 오류)';
  }

  function _repoSourceLabel(e) {
    const sources = Array.isArray(e && e.sources) ? e.sources : [];
    const labels = [];
    if (sources.includes('update_repo')) labels.push('업데이트 저장소');
    if (sources.includes('custom_repo')) labels.push('등록된 저장소');
    else if (sources.includes('installed_addon')) labels.push('설치된 애드온');
    return labels.join(' · ');
  }

  function _repoActionsHtml(e) {
    const repo = String((e && e.repo) || '').trim();
    if (!repo) return '';
    const sources = Array.isArray(e && e.sources) ? e.sources : [];
    const btns = [];
    if (sources.includes('update_repo')) {
      btns.push('<button type="button" class="btn btn-secondary btn-sm addon-catalog-note-action" data-addon-note-act="open-update-repo-settings">설정 열기</button>');
    }
    const canDetach = sources.includes('custom_repo') || sources.includes('installed_addon') || (!sources.length && !e.is_official);
    if (canDetach) {
      btns.push(`<button type="button" class="btn btn-secondary btn-sm addon-catalog-note-action" data-addon-note-act="detach-repo" data-repo="${esc(repo)}">추적 해제</button>`);
    }
    return btns.join('');
  }

  /** 새 버전을 읽지 못했을 때만 두 탭 위에 안내 배너 (닫기 · 출처별 바로 해결 액션 제공) */
  function catalogNoteHtml() {
    const repoErrs = Array.isArray(catalog.repo_errors) ? catalog.repo_errors : [];
    // AUD-P2-02: 기본 공식 저장소가 404/오프라인이더라도 내장 애드온 목록이 정상 로드된 상태라면
    // 평소 진입 시 상단 경고 배너를 상시 노출하지 않고 조용히 폴백한다.
    const isSilentOfficialFallback = (e) => {
      if (!e) return false;
      const isOfficial = Boolean(e.is_official) || String(e.repo || '').toLowerCase() === 'the-papercompany/paperdana';
      const st = Number(e.status) || 0;
      return isOfficial && (st === 404 || st === 0);
    };
    const visibleRepoErrs = repoErrs.filter(e => !isSilentOfficialFallback(e));
    const hasBundledAddons = Array.isArray(addons) && addons.length > 0;

    let headline = '';
    let showList = false;

    if (catalog.error) {
      if (hasBundledAddons && repoErrs.length > 0 && visibleRepoErrs.length === 0) {
        return '';
      }
      if (visibleRepoErrs.length > 0) {
        headline = '애드온 저장소를 불러오지 못했습니다.';
        showList = true;
      } else if (hasBundledAddons && catalog.error === 'network' && repoErrs.length === 0) {
        return '';
      } else {
        headline = '애드온 저장소에 연결하지 못했습니다 (인터넷 연결을 확인해 주세요).';
      }
    } else if (visibleRepoErrs.length > 0) {
      headline = '일부 애드온 저장소를 불러오지 못했습니다.';
      showList = true;
    } else {
      return '';
    }

    const sig = JSON.stringify({
      err: catalog.error || '',
      list: visibleRepoErrs.map(e => [
        String(e.repo || ''),
        Number(e.status) || 0,
        Array.isArray(e.sources) ? e.sources.join(',') : '',
      ]),
    });
    if (dismissedCatalogKey && dismissedCatalogKey === sig) {
      return '';
    }

    const listHtml = showList
      ? `<ul class="addon-catalog-note-list">${visibleRepoErrs.map((e) => {
        const srcLabel = _repoSourceLabel(e);
        const actionsHtml = _repoActionsHtml(e);
        const reasonTip = _formatRepoErr(e);
        return `
          <li class="addon-catalog-note-item">
            <div class="addon-catalog-note-item-main">
              <div class="addon-catalog-note-item-repo">
                <span class="settings-sub-bullet" aria-hidden="true">•</span>
                <strong>${esc(e.repo)}</strong>
                ${srcLabel ? `<span class="addon-catalog-note-source">${esc(srcLabel)}</span>` : ''}
                <span class="settings-row-info addon-catalog-note-info" tabindex="0" role="img" aria-label="${esc(reasonTip)}" data-tooltip="${esc(reasonTip)}">${lucide('info', 13)}</span>
              </div>
            </div>
            ${actionsHtml ? `<div class="addon-catalog-note-item-actions">${actionsHtml}</div>` : ''}
          </li>`;
      }).join('')}</ul>`
      : '';

    return `
      <div class="addon-catalog-note" role="status" data-catalog-sig="${esc(sig)}">
        <div class="addon-catalog-note-head">
          <div class="addon-catalog-note-title">
            ${lucide('triangle-alert', 15)}
            <span>${esc(headline)}</span>
          </div>
          <button type="button" class="addon-catalog-note-dismiss" data-addon-note-act="dismiss" aria-label="안내 닫기" data-tooltip="닫기">${lucide('x', 14)}</button>
        </div>
        ${listHtml}
      </div>`;
  }

  function browseHtml() {
    const base = browseList();
    if (!base.length) return catalogNoteHtml() + '<div class="addon-empty">애드온이 없습니다.</div>';
    const list = filteredBrowseList();
    return catalogNoteHtml() + (list.length ? list.map(browseCardHtml).join('') : emptyFilteredHtml());
  }

  function render() {
    renderToolbar();
    const inst = $('addonsInstalledList');
    const brw = $('addonsBrowseList');
    if (inst) {
      inst.classList.toggle('is-view-card', viewModes.installed === 'card');
      inst.classList.toggle('is-view-list', viewModes.installed === 'list');
      inst.innerHTML = catalogNoteHtml() + installedHtml();
    }
    if (brw) {
      brw.classList.toggle('is-view-card', viewModes.browse === 'card');
      brw.classList.toggle('is-view-list', viewModes.browse === 'list');
      brw.innerHTML = browseHtml();
    }
    syncTabs();
    syncSortControl();
    if (onView() && !panel) renderInspector();
    const root = $('addonsView');
    if (root && global.lucide && typeof global.lucide.createIcons === 'function') {
      try { global.lucide.createIcons({ root }); } catch (e) { /* 이미 svg */ }
    }
  }

  function syncTabs() {
    const installed = addons.filter(a => a.installed);
    const installedCount = installed.length;
    const enabledCount = installed.filter(a => a.enabled).length;
    document.querySelectorAll('#addonsTabNav [data-addon-tab]').forEach(b => {
      const isInst = b.dataset.addonTab === 'installed';
      b.classList.toggle('active', b.dataset.addonTab === tab);
      const span = b.querySelector('span');
      if (span) {
        span.textContent = isInst ? `설치됨 (${enabledCount}/${installedCount})` : '둘러보기';
      }
    });
    document.querySelectorAll('#addonsView [data-addon-panel-tab]').forEach(p => p.classList.toggle('active', p.dataset.addonPanelTab === tab));
  }

  function setTab(next) {
    if (next !== 'installed' && next !== 'browse') return;
    if (panel && panel.kind !== 'work') closePanel();
    tab = next;
    render();
    const vp = $('addonsScrollViewport');
    if (vp) vp.scrollTop = 0;
  }

  // ── 정보 창 틀 (본체) ─────────────────────────────────────────────────────────
  function canGoBack() {
    if (!panel) return false;
    if (typeof panel.onBack === 'function') return true;
    if (panel.returnToWorkId) return true;
    if (onView() && (panel.kind === 'info' || panel.kind === 'settings')) return true;
    return false;
  }

  function backLabel() {
    if (!panel) return '';
    if (!canGoBack()) return '닫기';
    if (typeof panel.onBack === 'function' && panel.backLabel) return panel.backLabel;
    if (!onView() || panel.kind === 'work' || panel.returnToWorkId) return '돌아가기';
    return panel.kind === 'info' ? (tab === 'browse' ? '둘러보기' : '설치됨') : '설치됨';
  }

  function renderHeader() {
    const el = $('sidebarRightHeaderTitle');
    if (!el) return;
    if (!panel && !onView()) return;
    el.removeAttribute('data-tooltip');
    if (panel) {
      const a = find(panel.id);
      const spec = (a && a.icon) || { type: 'mask', url: `/static/addons/${encodeURIComponent(panel.id)}/icon.svg` };
      const name = a ? esc(a.name) : esc(panel.id);
      const canShowSettings = !!(a && a.installed && a.has_settings);
      const isInfo = panel.kind === 'info';
      const isSettings = panel.kind === 'settings';
      const hasBack = canGoBack();
      const backTip = backLabel() || (hasBack ? '돌아가기' : '닫기');
      const backCls = hasBack ? 'addon-header-icon-btn is-back' : 'addon-header-icon-btn is-close';
      const backBtn = `<button type="button" class="${backCls}" data-addon-back="1" data-tooltip="${esc(backTip)}" aria-label="${esc(backTip)}">${lucide(hasBack ? 'arrow-left' : 'x', 15)}</button>`;
      const infoBtn = a
        ? `<button type="button" class="addon-header-icon-btn${isInfo ? ' is-active' : ''}" data-addon-header-nav="info" data-tooltip="애드온 정보" aria-label="애드온 정보" aria-pressed="${isInfo ? 'true' : 'false'}">${lucide('info', 15)}</button>`
        : '';
      const settingsBtn = canShowSettings
        ? `<button type="button" class="addon-header-icon-btn${isSettings ? ' is-active' : ''}" data-addon-header-nav="settings" data-tooltip="설정" aria-label="설정" aria-pressed="${isSettings ? 'true' : 'false'}">${lucide('bolt', 15)}</button>`
        : '';
      const navHtml = `<div class="addon-header-nav">${backBtn}${infoBtn}${settingsBtn}</div>`;
      const titleHtml = (panel.kind === 'work' || panel.kind === 'settings' || !onView())
        ? `<span class="ssp-header-title addon-header-app-title">${iconHtml(spec, 14)}<span class="addon-header-app-name">${name}</span></span>`
        : '';
      el.innerHTML = `${navHtml}${titleHtml}`;
    } else {
      el.innerHTML = `<div class="addon-header-nav"><button type="button" class="addon-header-icon-btn is-close" data-inspector-collapse="1" data-tooltip="인스펙터 접기" data-tooltip-pos="bottom" aria-label="인스펙터 접기">${lucide('x', 15)}</button></div><span class="ssp-header-title">${tab === 'browse' ? '둘러보기' : '설치됨'}</span>`;
    }
    if (!headerBound) {
      headerBound = true;
      el.addEventListener('click', (e) => {
        if (e.target.closest('[data-addon-back]')) {
          e.preventDefault();
          e.stopPropagation();
          if (!panel) {
            if (typeof global.collapseRightInspectorFromHeader === 'function') {
              global.collapseRightInspectorFromHeader();
            } else {
              setStage(2);
            }
            if (typeof global.renderRightSidebarInspector === 'function') {
              global.renderRightSidebarInspector();
            }
            return;
          }
          if (typeof panel.onBack === 'function' && panel.onBack() === true) return;
          closePanel();
          return;
        }
        if (!panel) return;
        const navBtn = e.target.closest('[data-addon-header-nav]');
        if (navBtn && !navBtn.disabled) {
          e.preventDefault();
          e.stopPropagation();
          const target = navBtn.dataset.addonHeaderNav;
          if (target === 'info') {
            if (panel.kind === 'info') {
              if (panel.returnToWorkId) closePanel();
            } else {
              openInfo(panel.id);
            }
          } else if (target === 'settings') {
            if (panel.kind === 'settings') {
              if (panel.returnToWorkId) closePanel();
            } else {
              openSettings(panel.id);
            }
          }
        }
      });
    }
  }

  /** 바닥 띠: [{label, kind: 'primary'|'secondary'|'danger', icon, iconHtml, align: 'left'|'right', disabled, onClick}] */
  function renderFooter() {
    const bar = $('sidebarRightFooter');
    if (!bar) return;
    let slot = bar.querySelector('.ssp-footer-slot[data-addon-footer]');
    const buttons = panel ? (panel.footer || []) : null;
    if (!buttons) {
      if (slot) slot.remove();
      if (!bar.querySelector('.ssp-footer-slot')) bar.classList.remove('is-ssp-editing');
      return;
    }
    if (!slot) {
      slot = document.createElement('div');
      slot.className = 'ssp-footer-slot';
      slot.dataset.addonFooter = '1';
      slot.addEventListener('click', (e) => {
        const b = e.target.closest('[data-addon-footer-i]');
        if (!b || b.disabled || !panel) return;
        const def = (panel.footer || [])[Number(b.dataset.addonFooterI)];
        if (def && typeof def.onClick === 'function') def.onClick();
      });
      bar.appendChild(slot);
    }
    const renderBtn = (b, i) => {
      const cls = b.kind === 'primary' ? 'btn-primary' : (b.kind === 'danger' ? 'btn-danger' : 'btn-secondary');
      const pendingCls = b.pending ? ' btn-addon-pending' : '';
      const isIconOnly = !!(b.iconOnly || (!b.label && (b.icon || b.iconHtml)));
      const iconOnlyCls = isIconOnly ? ' addon-footer-icon-btn' : '';
      const iconName = (b.icon && typeof b.icon === 'string') ? b.icon.trim() : '';
      const iconMarkup = b.iconHtml
        ? b.iconHtml
        : (iconName && /^[a-z0-9-]+$/i.test(iconName) ? lucide(iconName, 14) : '');
      const defaultTip = !b.tooltip && isIconOnly ? (iconName === 'bolt' ? '설정' : (iconName === 'info' ? '애드온 정보' : '')) : (b.tooltip || '');
      const tipAttr = defaultTip ? ` data-tooltip="${esc(defaultTip)}" aria-label="${esc(defaultTip)}"` : '';
      const labelMarkup = isIconOnly ? '' : `<span>${esc(b.label)}</span>`;
      return `<button type="button" class="btn ${cls}${pendingCls}${iconOnlyCls} addon-footer-btn" data-addon-footer-i="${i}"${tipAttr} ${b.disabled || b.pending ? 'disabled' : ''}>${iconMarkup}${labelMarkup}</button>`;
    };
    const isCloseLike = (b) => {
      if (!b || b.align === 'left') return false;
      if (b.align === 'right') return true;
      const lbl = String(b.label || '').trim();
      return lbl === '닫기' || lbl === '취소';
    };
    const leftBtns = [];
    const rightBtns = [];
    buttons.forEach((b, i) => {
      if (!b) return;
      if (isCloseLike(b)) rightBtns.push({ b, i });
      else leftBtns.push({ b, i });
    });

    const leftHtml = leftBtns.map(({ b, i }) => renderBtn(b, i)).join('');
    const rightHtml = rightBtns.map(({ b, i }) => renderBtn(b, i)).join('');

    if (leftHtml) {
      slot.innerHTML = `<div class="modal-actions-footer is-split-align">`
        + `<div class="addon-footer-group is-left">${leftHtml}</div>`
        + `<div class="addon-footer-group is-right">${rightHtml}</div>`
        + `</div>`;
    } else {
      slot.innerHTML = `<div class="modal-actions-footer">${rightHtml}</div>`;
    }
    bar.classList.add('is-ssp-editing');
  }

  let panelSeq = 0;

  function panelHandle(seq) {
    const isCurrent = () => !!panel && panel.seq === seq;
    return {
      isAlive: isCurrent,
      setFooter(buttons) { if (isCurrent()) { panel.footer = Array.isArray(buttons) ? buttons : []; renderFooter(); } },
      setOnBack(fn, label) {
        if (!isCurrent()) return;
        const nextFn = typeof fn === 'function' ? fn : null;
        const nextLbl = typeof label === 'string' ? label : '';
        if (panel.onBack !== nextFn || (panel.backLabel || '') !== nextLbl) {
          panel.onBack = nextFn;
          panel.backLabel = nextLbl;
          renderHeader();
        }
      },
      refresh() { if (isCurrent()) paintPanel(); },
      close() { if (isCurrent()) closePanel(); },
    };
  }

  function paintPanel() {
    const host = contentEl();
    if (!host || !panel) return;
    const p = panel;
    const handle = panelHandle(p.seq);
    try {
      const maybePromise = p.render(host, handle);
      if (maybePromise && typeof maybePromise.then === 'function') {
        maybePromise.then(() => {
          if (!panel || panel.seq !== p.seq) return;
          if (global.lucide && typeof global.lucide.createIcons === 'function') {
            try { global.lucide.createIcons({ root: host }); } catch (e) { /* 이미 svg */ }
          }
          applyThemeIcons();
        }).catch((e) => console.error('[Addons] panel async render failed', e));
      }
    } catch (e) {
      console.error('[Addons] panel render failed', e);
      host.innerHTML = '<div class="addon-empty">애드온 화면을 그리지 못했습니다.</div>';
    }
    if (global.lucide && typeof global.lucide.createIcons === 'function') {
      try { global.lucide.createIcons({ root: host }); } catch (e) { /* 이미 svg */ }
    }
    applyThemeIcons();
    renderHeader();
    renderFooter();
  }

  function syncSelectedAddonCard() {
    const selectedId = (panel && (panel.kind === 'info' || panel.kind === 'settings')) ? panel.id : '';
    document.querySelectorAll('.addon-card').forEach(c => {
      c.classList.toggle('is-selected', Boolean(selectedId && c.dataset.addonId === selectedId));
    });
  }

  function openPanel(def) {
    if (global.SettingsSidePanel && typeof global.SettingsSidePanel.isOpen === 'function'
      && global.SettingsSidePanel.isOpen() && typeof global.SettingsSidePanel.dismissForOverlay === 'function') {
      global.SettingsSidePanel.dismissForOverlay();
    }
    const prevStage = panel ? panel.prevStage : stage();
    if (panel && (panel.kind !== def.kind || panel.id !== def.id)) closePanel(true);
    panel = Object.assign({ footer: [] }, def, { prevStage, seq: ++panelSeq });
    syncSelectedAddonCard();
    document.documentElement.setAttribute('data-addon-overlay', def.id);
    // PDF 리더 메모 슬롯이 활성화 중이어도 애드온 패널이 즉시 덮어씌워지도록 해제
    const fullInner = document.getElementById('sidebarRightFullInner');
    const readerSlot = document.getElementById('sidebarRightReaderSlot');
    if (fullInner) fullInner.classList.remove('is-reader-notes-mode');
    if (readerSlot) readerSlot.hidden = true;
    const host = contentEl();
    if (host) {
      host.scrollTop = 0;
      host.dataset.addonPanelKind = def.kind || '';
    }
    if (stage() !== 1) setStage(1);
    paintPanel();
    syncPageBarUtilStates();
    if (typeof global.syncReaderNotesVisibilityFromStage === 'function') {
      global.syncReaderNotesVisibilityFromStage(1);
    }
  }

  function finishClosePanelFallback(p) {
    document.documentElement.removeAttribute('data-addon-overlay');
    const panelHost = contentEl();
    if (panelHost) delete panelHost.dataset.addonPanelKind;
    renderFooter();
    syncPageBarUtilStates();
    if (onView()) {
      const host = contentEl();
      if (host) host.innerHTML = hintHtml();
      renderHeader();
    } else if (typeof global.renderRightSidebarInspector === 'function') {
      global.renderRightSidebarInspector();
    }
    const inEmptyInspectorView = typeof state !== 'undefined' && (state.currentView === 'addon_page' || state.currentView === 'collection');
    if (inEmptyInspectorView) {
      // 애드온 페이지·컬렉션 상세는 자체 코어 인스펙터가 없으므로 오버레이가 닫히면 인스펙터 창 자체를 접는다
      setStage(p.prevStage === 3 ? 3 : 2);
      return;
    }
    const inPaperView = typeof state !== 'undefined' && (state.currentView === 'library' || state.currentView === 'detail' || state.currentView === 'reader');
    if ((p.kind === 'work' || inPaperView) && typeof state !== 'undefined' && state.autoExpandRightSidebar) { settleAfterWork(p); return; }
    if (typeof state !== 'undefined' && state.currentView === 'reader') return;
    if (p.prevStage && p.prevStage !== 1) setStage(p.prevStage);
  }

  /** silent: 다른 패널로 바꿔 열 때·화면을 떠날 때 — 단계 되돌리기·다시 그리기 없이 */
  function closePanel(silent) {
    if (!panel) return;
    const p = panel;
    const closeSeq = panelSeq;
    panel = null;
    syncSelectedAddonCard();
    if (typeof p.onClose === 'function') { try { p.onClose(); } catch (e) { console.debug('[Addons] onClose', e); } }
    if (silent) {
      document.documentElement.removeAttribute('data-addon-overlay');
      const panelHost = contentEl();
      if (panelHost) delete panelHost.dataset.addonPanelKind;
      const hdrEl = $('sidebarRightHeaderTitle');
      if (hdrEl && hdrEl.querySelector('[data-addon-back]')) {
        hdrEl.innerHTML = '';
      }
      renderFooter();
      syncPageBarUtilStates();
      return;
    }
    if (p.returnToWorkId && isActive(p.returnToWorkId)) {
      let launchRes;
      try {
        launchRes = launch(p.returnToWorkId, { source: 'return' });
      } catch (e) {
        console.debug('[Addons] returnToWork launch failed', e);
      }
      if (panel) {
        if (p.prevStage) panel.prevStage = p.prevStage;
        return;
      }
      if (launchRes && typeof launchRes.then === 'function') {
        const settleReturn = () => {
          if (panel) {
            if (p.prevStage && panel.seq > closeSeq && panel.kind === 'work') {
              panel.prevStage = p.prevStage;
            }
            return;
          }
          if (panelSeq === closeSeq) {
            finishClosePanelFallback(p);
          }
        };
        launchRes.then(settleReturn, settleReturn);
        return;
      }
    }
    finishClosePanelFallback(p);
  }

  /**
   * v0.10.42: 자동 펼치기일 때 작업 패널을 닫은 뒤 — 앱의 자동 규칙 '보여 줄 것이 있으면 열고, 없어지면 닫는다'
   * (selection.js v0.10.14)를 그대로 따른다. 전에는 자동이면 늘 펼친 채 두어 '선택된 항목 없음'만 남았다.
   * - 열기 전부터 펼쳐 두었으면(prevStage 1) 그대로 — 고른 것 없이 손으로 펼쳐 둔 것은 닫지 않는다는 같은 규칙.
   * - 상세 화면: 본문 일치·주석이 있으면 열고 없으면 접는다(FulltextInspector.onDetailOpened 가 판단).
   * - 서가: 고른 논문이 있거나 본문 검색 문맥이 살아 있으면 열어 두고, 아니면 열기 전 단계로.
   */
  function settleAfterWork(p) {
    if (typeof state !== 'undefined' && state.currentView === 'reader') {
      // PDF 탭에서 애드온 오버레이를 닫으면 사이드바를 접지 않고 통합 메모장(#sidebarRightReaderSlot)으로 복귀
      return;
    }
    if (stage() !== 1 || !p.prevStage || p.prevStage === 1) return;
    if (state.currentView === 'detail' && state.selectedPaper && global.FulltextInspector) {
      global.FulltextInspector.onDetailOpened(state.selectedPaper);
      return;
    }
    const sel = state.selectedPaperIds;
    const count = sel ? (typeof sel.size === 'number' ? sel.size : (sel.length || 0)) : 0;
    const keep = count > 0 || !!(global.FulltextInspector && global.FulltextInspector.keepsInspectorOpen());
    if (!keep) setStage(p.prevStage);
  }

  function hintHtml() {
    const list = tab === 'browse' ? filteredBrowseList() : filteredInstalledList();   // 본문과 같은 순서·필터

    if (!list.length) {
      const hasAny = tab === 'browse' ? browseList().length > 0 : installedList().length > 0;
      const text = hasAny ? '조건에 맞는 애드온이 없습니다.' : (tab === 'browse' ? '애드온이 없습니다.' : '설치된 애드온이 없습니다.');
      return `<div class="settings-side-panel ssp-toc"><span class="ssp-toc-empty addon-inspector-hint">${text}</span></div>`;
    }

    const items = list.map(a => {
      let badgeCls = 'is-browse';
      let badgeText = '미설치';
      if (a.installed) {
        if (!a.enabled) {
          badgeCls = 'is-installed';
          badgeText = '비활성';
        } else if (!a.compatible) {
          badgeCls = 'is-caution';
          badgeText = '쓸 수 없음';
        } else {
          const s = (a.status || {}).state;
          if (s === 'needs_setup') {
            badgeCls = 'is-caution';
            badgeText = '설정 필요';
          } else if (s === 'error') {
            badgeCls = 'is-caution';
            badgeText = '오류';
          } else {
            badgeCls = 'is-active';
            badgeText = '활성';
          }
        }
      }
      return `
        <button type="button" class="ssp-toc-item addon-toc-item" data-addon-toc-id="${esc(a.id)}">
          <span class="ssp-toc-icon">${iconHtml(a.icon, 16)}</span>
          <span class="addon-toc-name">${esc(a.name)}</span>
          <span class="addon-toc-badge ${badgeCls}">${badgeText}</span>
        </button>`;
    }).join('');

    return `
      <div class="settings-side-panel ssp-toc">
        <div class="ssp-toc-list">${items}</div>
      </div>`;
  }

  /** app.js renderRightSidebarInspector 가 관리 화면일 때 부른다 */
  function renderInspector(host) {
    if (panel) { paintPanel(); return; }
    (host || contentEl()).innerHTML = hintHtml();
    applyThemeIcons();
    renderHeader();
  }

  /** 관리 화면을 떠날 때 (app.js switchView): 열려 있던 설정·설명 패널은 닫는다(저장하지 않은 입력은 버림) */
  function onLeave() {
    if (panel && panel.kind !== 'work') closePanel(true);
    // 정렬 캡슐을 서재 것으로 되돌린다 (단추 켜고 끄기는 app.js switchView 가 화면에 맞게 한다)
    const lib = $('fabSortGroup');
    const grp = $('fabAddonSortGroup');
    if (lib) lib.style.display = '';
    if (grp) grp.style.display = 'none';
  }

  // 작업·설정·설명 패널 — app.js 가 부른다
  function overlayOpen() { return !!panel; }
  function renderOverlay() { if (overlayOpen()) paintPanel(); }
  function dismissOverlay() { if (overlayOpen()) closePanel(true); }

  // ── 설명 패널 ([자세히 보기], 본체가 그림) ─────────────────────────────────────
  function infoRender(id) {
    return (el, handle) => {
      const cur = find(id);
      if (!cur) { el.innerHTML = ''; return; }
      const row = (label, value) => value ? `<div class="addon-info-row"><div class="addon-info-label">${label}</div><div class="addon-info-value">${value}</div></div>` : '';
      const doc = infoTab === 'readme' ? cur.readme : cur.changelog;
      const sizeStr = (cur.size_bytes && typeof formatFileSize === 'function') ? formatFileSize(cur.size_bytes) : '';
      const repoHref = (window.PaperdanaCore && typeof window.PaperdanaCore.safeExternalHref === 'function')
        ? window.PaperdanaCore.safeExternalHref(cur.repository)
        : (/^https?:\/\//i.test(String(cur.repository || '').trim()) ? esc(String(cur.repository).trim()) : '#');
      const repoHtml = cur.repository
        ? (repoHref !== '#'
          ? `<a href="${repoHref}" target="_blank" rel="noopener noreferrer">${esc(String(cur.repository).replace(/^https?:\/\//i, ''))}</a>`
          : esc(cur.repository))
        : '';
      el.innerHTML = `
        <div class="settings-side-panel ssp-detail addon-panel addon-info-panel" data-addon-info="${esc(cur.id)}">
          ${cardHead(cur, '')}
          <div class="addon-info-rows">
            ${row('ID', esc(cur.id))}
            ${row('카테고리', esc(categoryLabels(cur).join(', ')))}
            ${row('최근 업데이트', esc(cur.last_updated))}
            ${row('용량', esc(sizeStr))}
            ${row('사용 허락', esc(cur.license))}
            ${row('저장소', repoHtml)}
          </div>
          <div class="settings-segment-group addon-info-tabs">
            <button type="button" class="btn-segment ${infoTab === 'readme' ? 'active' : ''}" data-addon-info-tab="readme">설명</button>
            <button type="button" class="btn-segment ${infoTab === 'changelog' ? 'active' : ''}" data-addon-info-tab="changelog">바뀐 내역</button>
          </div>
          <div class="addon-md">${doc ? mdToHtml(doc) : '<p class="addon-empty">적지 않음</p>'}</div>
        </div>`;
      el.querySelectorAll('[data-addon-info-tab]').forEach(b => b.addEventListener('click', () => {
        infoTab = b.dataset.addonInfoTab;
        handle.refresh();
      }));
      const canInstall = cur.compatible && !cur.installed;
      const canUpdate = cur.installed && cur.update_available && !cur.dev_mode;
      const pending = pendingActions.get(cur.id);

      let actionFooterBtns = [];
      if (pending && (pending.action === 'update' || pending.action === 'install' || pending.action === 'reinstall')) {
        const fallbackText = pending.action === 'update' ? '업데이트 중...' : (pending.action === 'reinstall' ? '재설치 중...' : '설치 중...');
        const text = pending.label || fallbackText;
        actionFooterBtns = [{ label: text, kind: 'primary', pending: true, icon: 'loader-circle' }];
      } else {
        if (canInstall) actionFooterBtns.push({ label: '설치', kind: 'primary', onClick: () => confirmAndRun(cur, 'install') });
        if (canUpdate) actionFooterBtns.push({ label: `${cur.latest_version}로 업데이트`, kind: 'primary', onClick: () => confirmAndRun(cur, 'update') });
      }

      const footerBtns = [...actionFooterBtns, { label: '닫기', kind: 'secondary', onClick: () => closePanel() }];
      handle.setFooter(footerBtns);
    };
  }

  async function openInfo(id, which) {
    let a = find(id);
    if (!a || (a.readme === undefined && a.changelog === undefined)) {
      await refresh(false);
      a = find(id);
    }
    if (!a) return;
    infoTab = which || 'readme';
    const returnToWorkId = (panel && panel.kind === 'work') ? panel.id : (panel && panel.returnToWorkId ? panel.returnToWorkId : null);
    openPanel({ kind: 'info', id, returnToWorkId, render: infoRender(id) });
  }

  // ── 설정 패널 (추가 기능이 그림) ────────────────────────────────────────────────
  async function openSettings(id) {
    if (!addons.length) await refresh(false);
    const a = find(id);
    if (!a || !a.installed) { showToast('애드온 설치 필요', 'warning'); return; }
    if (onView() && tab !== 'installed') { if (panel) closePanel(true); tab = 'installed'; syncTabs(); }
    const impl = impls[id];
    if (!impl || !impl.settingsPanel || typeof impl.settingsPanel.render !== 'function') {
      showToast('설정 화면 불러오기 실패', 'warning');
      return;
    }
    const returnToWorkId = (panel && panel.kind === 'work') ? panel.id : (panel && panel.returnToWorkId ? panel.returnToWorkId : null);
    openPanel({ kind: 'settings', id, returnToWorkId, render: (el, h) => impl.settingsPanel.render(el, h),
      onClose: impl.settingsPanel.onClose, footer: [{ label: '닫기', onClick: () => closePanel() }] });
  }

  // ── 통합 워크스페이스 오버레이 & 리더 확장점 ──────────────────────────────
  const registeredOverlays = new Map();     // key: `${addonId}:${overlayId}` -> overlay handle
  const registeredAttachmentViewers = new Map(); // key: addonId -> { addonId, exts: Set<string>, label, open }
  const readerOpenListeners = new Set();
  const readerCloseListeners = new Set();
  const readerPageChangeListeners = new Set();
  const readerToolChangeListeners = new Set();
  const readerZoomChangeListeners = new Set();
  const readerScrollChangeListeners = new Set();
  const readerSaveListeners = new Set();
  const readerTextSelectListeners = new Set();
  const selectionChangeListeners = new Set();
  const memoVisibilityListeners = new Set();
  const memoTypingListeners = new Set();
  const accountChangeListeners = new Set();
  const entitlementChangeListeners = new Set();
  const currencyChangeListeners = new Set();
  const addonHookCleanups = new Map();    // addonId -> Set<() => void>
  let accountBridgeEventsBound = false;
  let readerBridgesBound = false;
  let lastSelectionSig = '';
  let activePopover = null;
  let popoverContextHooked = false;

  function registerAddonListener(set, addonId, cb) {
    if (typeof cb !== 'function') return () => {};
    const entry = { addonId, cb };
    set.add(entry);
    const off = () => {
      set.delete(entry);
      const bag = addonHookCleanups.get(addonId);
      if (bag) bag.delete(off);
    };
    let bag = addonHookCleanups.get(addonId);
    if (!bag) {
      bag = new Set();
      addonHookCleanups.set(addonId, bag);
    }
    bag.add(off);
    return off;
  }

  function cleanupAddonRuntime(addonId) {
    const bag = addonHookCleanups.get(addonId);
    if (bag) {
      for (const off of Array.from(bag)) {
        try { off(); } catch (e) { }
      }
      addonHookCleanups.delete(addonId);
    }
    const prefix = `${addonId}:`;
    for (const [key, item] of Array.from(registeredOverlays.entries())) {
      if (key.startsWith(prefix)) {
        try { item.unregister(); } catch (e) { }
      }
    }
    if (activePopover && activePopover.addonId === addonId) {
      closeActivePopover();
    }
    registeredAttachmentViewers.delete(addonId);
    if (global.WorkspaceTabs && typeof global.WorkspaceTabs.closeAddonPages === 'function') {
      const a = find(addonId);
      if (!a || !a.active || !a.installed || !a.compatible) {
        global.WorkspaceTabs.closeAddonPages(addonId);
      }
    }
  }

  // ── 애드온 개별 페이지 탭 관리 (RFC-2026-ADDON-004: addon_page) ────────────────
  let addonsFetchedFromServer = false;
  const pagePanes = new Map(); // tabId -> { tabId, addonId, paneEl, viewportEl, bodyEl, toolbarEl, layout, toolbar, dirty, dirtyReason, busy, active, mounted, pending, params }

  function getWorkspacePageEntry(addonId) {
    const a = find(addonId);
    return (a && a.entries && a.entries.workspace_page) ? a.entries.workspace_page : null;
  }

  function getPageDefaultTitle(addonId) {
    const a = find(addonId);
    if (!a) return '';
    const ws = a.entries && a.entries.workspace_page;
    return (ws && ws.label) || a.name || '';
  }

  function tabIconHtml(addonId, size) {
    const s = size || 13;
    const a = find(addonId);
    const ws = a && a.entries && a.entries.workspace_page;
    const spec = (ws && ws.icon) || (a && a.icon) || { type: 'lucide', name: 'blocks' };
    return iconHtml(spec, s);
  }

  function syncPageBarUtilStates() {
    for (const entry of pagePanes.values()) {
      if (!entry.paneEl) continue;
      const infoBtn = entry.paneEl.querySelector('[data-addon-page-util="info"]');
      const setBtn = entry.paneEl.querySelector('[data-addon-page-util="settings"]');
      if (infoBtn) infoBtn.classList.toggle('is-active', !!(panel && panel.id === entry.addonId && panel.kind === 'info'));
      if (setBtn) setBtn.classList.toggle('is-active', !!(panel && panel.id === entry.addonId && panel.kind === 'settings'));
    }
  }

  function makePageContext(entry) {
    return {
      tabId: entry.tabId,
      get params() { return Object.assign({}, entry.params || {}); },
      bodyEl: entry.bodyEl,
      toolbarEl: entry.toolbarEl,
      setTitle(title, meta) {
        if (!pagePanes.has(entry.tabId)) return;
        const patch = {};
        if (typeof title === 'string') patch.title = title;
        if (typeof meta === 'string') patch.meta = meta;
        if (global.WorkspaceTabs && typeof global.WorkspaceTabs.updateAddonPageTab === 'function') {
          global.WorkspaceTabs.updateAddonPageTab(entry.tabId, patch);
        }
      },
      setDirty(flag, reason) {
        if (!pagePanes.has(entry.tabId)) return;
        const next = !!flag;
        const nextReason = typeof reason === 'string' ? reason : '';
        if (entry.dirty === next && entry.dirtyReason === nextReason) return;
        entry.dirty = next;
        entry.dirtyReason = nextReason;
        if (global.WorkspaceTabs && typeof global.WorkspaceTabs.renderTabBar === 'function') {
          global.WorkspaceTabs.renderTabBar();
        }
      },
      setBusy(flag) {
        if (!pagePanes.has(entry.tabId)) return;
        const next = !!flag;
        if (entry.busy === next) return;
        entry.busy = next;
        if (global.WorkspaceTabs && typeof global.WorkspaceTabs.renderTabBar === 'function') {
          global.WorkspaceTabs.renderTabBar();
        }
      },
      openInfo(which) {
        if (panel && panel.id === entry.addonId && panel.kind === 'info' && !which) {
          closePanel();
          return;
        }
        openInfo(entry.addonId, which);
      },
      openSettings() {
        if (panel && panel.id === entry.addonId && panel.kind === 'settings') {
          closePanel();
          return;
        }
        openSettings(entry.addonId);
      },
      close() {
        if (global.WorkspaceTabs && typeof global.WorkspaceTabs.closeTab === 'function') {
          global.WorkspaceTabs.closeTab(entry.tabId);
        }
      },
      setInspector(fn) {
        if (!pagePanes.has(entry.tabId)) return;
        entry.openInspectorFn = (typeof fn === 'function') ? fn : null;
      },
      isAlive() {
        return !!(pagePanes.has(entry.tabId) && entry.paneEl && entry.paneEl.isConnected);
      },
    };
  }

  function buildPagePaneShell(entry) {
    const a = find(entry.addonId);
    const ws = getWorkspacePageEntry(entry.addonId);
    const impl = impls[entry.addonId];
    const layout = ((ws && ws.layout === 'canvas') || (impl && impl.pageView && impl.pageView.layout === 'canvas'))
      ? 'canvas'
      : 'document';
    const wantToolbar = ws && typeof ws.toolbar === 'boolean' ? ws.toolbar : true;
    const toolbarMode = ((ws && ws.toolbar_mode === 'docked') || (impl && impl.pageView && impl.pageView.toolbar_mode === 'docked'))
      ? 'docked'
      : 'overlay';
    entry.layout = layout;
    entry.toolbar = wantToolbar;
    entry.toolbarMode = toolbarMode;

    const title = getPageDefaultTitle(entry.addonId) || entry.addonId;
    const hasSettings = !!(a && a.has_settings);
    const paneEl = document.createElement('div');
    paneEl.className = `addon-page-pane is-${layout}${toolbarMode === 'docked' ? ' is-docked-bar' : ''} addon-${entry.addonId}`;
    paneEl.dataset.addonPageTab = entry.tabId;
    paneEl.dataset.addonId = entry.addonId;

    const topBarHtml = wantToolbar ? `
      <div class="detail-top-bar addon-page-top-bar">
        <div class="detail-bar-wrap addon-page-bar-wrap">
          <nav class="detail-top-fabar addon-page-fabar" aria-label="${esc(title)} 탐색">
            <button type="button" class="btn-detail-back btn-addon-page-back" data-addon-page-back="1" aria-label="돌아가기" data-tooltip="돌아가기">
              ${lucide('arrow-left', 16)}
            </button>
            <div class="top-fabar-divider" aria-hidden="true"></div>
            <div class="addon-page-bar-brand">
              <span class="addon-page-bar-icon" aria-hidden="true">${tabIconHtml(entry.addonId, 15)}</span>
              <span class="addon-page-bar-name">${esc(title)}</span>
            </div>
            <div class="addon-page-bar-slot" data-addon-page-slot="1"></div>
            <div class="addon-page-bar-utils">
              <div class="top-fabar-divider" aria-hidden="true"></div>
              <button type="button" class="btn-addon-page-util" data-addon-page-util="info" aria-label="애드온 정보" data-tooltip="애드온 정보">
                ${lucide('info', 15)}
              </button>
              ${hasSettings ? `<button type="button" class="btn-addon-page-util" data-addon-page-util="settings" aria-label="설정" data-tooltip="설정">${lucide('bolt', 15)}</button>` : ''}
              <div class="top-fabar-divider" aria-hidden="true"></div>
              <button type="button" class="btn-topbar-hide" data-topbar-hide="1" aria-label="${(global.PaperdanaTopBar && global.PaperdanaTopBar.getMode && global.PaperdanaTopBar.getMode() === 'auto') ? '상단 도킹바 켜기' : '상단 도킹바 끄기'}" data-tooltip="${(global.PaperdanaTopBar && global.PaperdanaTopBar.getMode && global.PaperdanaTopBar.getMode() === 'auto') ? '상단 도킹바 켜기' : '상단 도킹바 끄기'}">
                <span class="icon-topbar-collapse" aria-hidden="true">${lucide('chevron-up', 14)}</span>
                <span class="icon-topbar-pin" aria-hidden="true">${lucide('chevron-down', 14)}</span>
              </button>
            </div>
          </nav>
        </div>
      </div>` : '';

    if (layout === 'document') {
      paneEl.innerHTML = `
        <div class="view-scroll-viewport addon-page-scroll-viewport">
          ${topBarHtml}
          <div class="addon-page-container" data-addon-page-body="1"></div>
        </div>`;
      entry.viewportEl = paneEl.querySelector('.addon-page-scroll-viewport');
    } else {
      paneEl.innerHTML = `
        ${topBarHtml}
        <div class="addon-page-canvas-body" data-addon-page-body="1"></div>`;
      entry.viewportEl = null;
    }

    entry.paneEl = paneEl;
    entry.bodyEl = paneEl.querySelector('[data-addon-page-body]');
    entry.toolbarEl = paneEl.querySelector('[data-addon-page-slot]');

    paneEl.addEventListener('click', (e) => {
      if (e.target.closest('[data-addon-page-back]')) {
        if (global.WorkspaceTabs) {
          if (typeof global.WorkspaceTabs.canGoBack === 'function' && global.WorkspaceTabs.canGoBack()) {
            global.WorkspaceTabs.goBack();
          } else if (typeof global.WorkspaceTabs.getTabs === 'function' && global.WorkspaceTabs.getTabs().length > 1) {
            global.WorkspaceTabs.closeTab(entry.tabId);
          } else if (typeof global.WorkspaceTabs.goBack === 'function') {
            global.WorkspaceTabs.goBack();
          }
        }
        return;
      }
      const util = e.target.closest('[data-addon-page-util]');
      if (util) {
        const kind = util.dataset.addonPageUtil;
        if (kind === 'info') {
          if (panel && panel.id === entry.addonId && panel.kind === 'info') closePanel();
          else openInfo(entry.addonId);
        } else if (kind === 'settings') {
          if (panel && panel.id === entry.addonId && panel.kind === 'settings') closePanel();
          else openSettings(entry.addonId);
        }
      }
    });

    const host = $('addonPageView');
    if (host) host.appendChild(paneEl);
    applyThemeIcons();
    syncPageBarUtilStates();
  }

  function renderPaneError(entry, msg) {
    if (!entry.bodyEl) return;
    entry.bodyEl.innerHTML = `
      <div class="addon-page-state-card">
        <div class="addon-page-state-icon">${lucide('triangle-alert', 20)}</div>
        <div class="addon-page-state-title">화면을 불러오지 못했습니다</div>
        <div class="addon-page-state-desc">${esc(msg || '알 수 없는 오류가 발생했습니다.')}</div>
        <div class="addon-page-state-actions">
          <button type="button" class="btn btn-primary btn-sm" data-addon-page-retry="1">다시 시도</button>
          <button type="button" class="btn btn-secondary btn-sm" data-addon-page-close="1">탭 닫기</button>
        </div>
      </div>`;
    const retryBtn = entry.bodyEl.querySelector('[data-addon-page-retry]');
    if (retryBtn) retryBtn.addEventListener('click', () => { entry.mounted = false; renderPaneContent(entry); });
    const closeBtn = entry.bodyEl.querySelector('[data-addon-page-close]');
    if (closeBtn) closeBtn.addEventListener('click', () => {
      if (global.WorkspaceTabs && typeof global.WorkspaceTabs.closeTab === 'function') {
        global.WorkspaceTabs.closeTab(entry.tabId);
      }
    });
  }

  async function renderPaneContent(entry) {
    if (!entry || !entry.bodyEl || !pagePanes.has(entry.tabId)) return;
    const impl = impls[entry.addonId];
    const hasPageView = !!(impl && impl.pageView && typeof impl.pageView.render === 'function');
    if (!isActive(entry.addonId) || !hasPageView) {
      if (!addonsFetchedFromServer || (isActive(entry.addonId) && !hasPageView)) {
        entry.pending = true;
        entry.bodyEl.innerHTML = '<div class="addon-page-state-msg">불러오는 중…</div>';
        return;
      }
      if (global.WorkspaceTabs && typeof global.WorkspaceTabs.closeAddonPages === 'function') {
        global.WorkspaceTabs.closeAddonPages(entry.addonId);
      }
      return;
    }
    entry.pending = false;
    entry.mounted = true;
    try {
      await impl.pageView.render(entry.bodyEl, makePageContext(entry));
    } catch (e) {
      console.error(`[Addons] ${entry.addonId} pageView.render 실패`, e);
      entry.mounted = false;
      renderPaneError(entry, e && e.message ? e.message : String(e));
    }
    applyThemeIcons();
    syncPageBarUtilStates();
  }

  async function mountOrActivatePage(tab) {
    if (!tab || !tab.addonPage || !tab.addonPage.addonId) return;
    const tabId = tab.id;
    const addonId = tab.addonPage.addonId;

    // 더 이상 addon_page가 아닌 고아 팬 정리
    if (global.WorkspaceTabs && typeof global.WorkspaceTabs.getTabs === 'function') {
      const liveIds = new Set(
        global.WorkspaceTabs.getTabs()
          .filter(t => t.view === 'addon_page')
          .map(t => t.id)
      );
      for (const tid of Array.from(pagePanes.keys())) {
        if (tid !== tabId && !liveIds.has(tid)) {
          destroyPagePane(tid);
        }
      }
    }

    // 다른 모든 팬은 active 여부와 무관하게 무조건 숨김
    for (const [tid, p] of pagePanes.entries()) {
      if (tid !== tabId) {
        if (p.paneEl) p.paneEl.hidden = true;
        if (p.active) {
          p.active = false;
          const pImpl = impls[p.addonId];
          if (pImpl && pImpl.pageView && typeof pImpl.pageView.onDeactivate === 'function') {
            try { pImpl.pageView.onDeactivate(makePageContext(p)); } catch (e) { console.debug('[Addons] pageView.onDeactivate', e); }
          }
        }
      }
    }

    // 혹시 DOM에 남은 미추적 팬 엘리먼트 정리
    const host = $('addonPageView');
    if (host) {
      host.querySelectorAll('.addon-page-pane').forEach((el) => {
        const tid = el.dataset.addonPageTab;
        if (!tid || !pagePanes.has(tid)) el.remove();
        else if (tid !== tabId) el.hidden = true;
      });
    }

    let entry = pagePanes.get(tabId);
    if (!entry) {
      entry = {
        tabId,
        addonId,
        paneEl: null,
        viewportEl: null,
        bodyEl: null,
        toolbarEl: null,
        layout: 'document',
        toolbar: true,
        dirty: false,
        dirtyReason: '',
        busy: false,
        active: true,
        mounted: false,
        pending: false,
        params: Object.assign({}, tab.addonPage.params || {}),
      };
      pagePanes.set(tabId, entry);
      buildPagePaneShell(entry);
    } else {
      entry.params = Object.assign({}, tab.addonPage.params || {});
      entry.active = true;
      if (entry.paneEl) entry.paneEl.hidden = false;
    }

    if (!entry.mounted || entry.pending) {
      await renderPaneContent(entry);
    } else {
      const impl = impls[addonId];
      if (impl && impl.pageView && typeof impl.pageView.onActivate === 'function') {
        try { await impl.pageView.onActivate(makePageContext(entry)); } catch (e) { console.debug('[Addons] pageView.onActivate', e); }
      }
    }

    if (entry.viewportEl && tab.addonPage.scrollTop > 0) {
      const targetTop = tab.addonPage.scrollTop;
      requestAnimationFrame(() => { if (entry.viewportEl) entry.viewportEl.scrollTop = targetTop; });
    }
    const hadForeignPanel = !!(panel && panel.id !== entry.addonId);
    if (hadForeignPanel) {
      closePanel(true);
    }
    if (typeof state !== 'undefined' && Number(state.rightSidebarStage) === 1) {
      if (!panel) {
        const opened = ensurePageInspector();
        if (!opened) {
          if (hadForeignPanel) {
            setStage(2);
          }
          if (typeof global.renderRightSidebarInspector === 'function') {
            global.renderRightSidebarInspector();
          }
        }
      }
    }
    syncPageBarUtilStates();
  }

  function activePageEntry() {
    if (global.WorkspaceTabs && typeof global.WorkspaceTabs.getActiveTab === 'function') {
      const tab = global.WorkspaceTabs.getActiveTab();
      if (tab && pagePanes.has(tab.id)) return pagePanes.get(tab.id);
    }
    for (const entry of pagePanes.values()) {
      if (entry.active || (entry.paneEl && !entry.paneEl.hidden)) return entry;
    }
    return null;
  }

  function ensurePageInspector() {
    const entry = activePageEntry();
    if (!entry) return false;
    if (panel && panel.id === entry.addonId) return true;
    if (panel && panel.id !== entry.addonId) closePanel(true);
    const impl = impls[entry.addonId];
    const opener = entry.openInspectorFn
      || (impl && impl.pageView && typeof impl.pageView.openInspector === 'function' ? impl.pageView.openInspector : null);
    if (!opener) return false;
    try {
      opener(makePageContext(entry));
    } catch (e) {
      console.error(`[Addons] ${entry.addonId} ensurePageInspector 실패`, e);
      return false;
    }
    return !!panel;
  }

  function deactivateAllPagePanes() {
    const deactivatedIds = new Set();
    for (const entry of pagePanes.values()) {
      deactivatedIds.add(entry.addonId);
      if (entry.paneEl) entry.paneEl.hidden = true;
      if (entry.active) {
        entry.active = false;
        const impl = impls[entry.addonId];
        if (impl && impl.pageView && typeof impl.pageView.onDeactivate === 'function') {
          try { impl.pageView.onDeactivate(makePageContext(entry)); } catch (e) { console.debug('[Addons] pageView.onDeactivate', e); }
        }
      }
    }
    if (panel && deactivatedIds.has(panel.id)) {
      closePanel(true);
    }
  }

  function destroyPagePane(tabId) {
    const entry = pagePanes.get(tabId);
    if (!entry) return;
    pagePanes.delete(tabId);
    const impl = impls[entry.addonId];
    if (impl && impl.pageView && typeof impl.pageView.onClose === 'function') {
      try { impl.pageView.onClose(makePageContext(entry)); } catch (e) { console.debug('[Addons] pageView.onClose', e); }
    }
    if (entry.paneEl && entry.paneEl.parentNode) {
      entry.paneEl.remove();
    }
  }

  function destroyAllPagePanes() {
    for (const tid of Array.from(pagePanes.keys())) {
      destroyPagePane(tid);
    }
  }

  function capturePageScrollTop(tabId) {
    const entry = pagePanes.get(tabId);
    return (entry && entry.viewportEl) ? entry.viewportEl.scrollTop : 0;
  }

  function isPageDirty(tabId) {
    const entry = pagePanes.get(tabId);
    return !!(entry && entry.dirty);
  }

  function hasAnyDirtyPage() {
    for (const entry of pagePanes.values()) {
      if (entry && entry.dirty) return true;
    }
    return false;
  }

  function getPageDirtyReason(tabId) {
    const entry = pagePanes.get(tabId);
    return (entry && entry.dirtyReason) || '';
  }

  function isPageBusy(tabId) {
    const entry = pagePanes.get(tabId);
    return !!(entry && entry.busy);
  }

  function isActivePageDocumentLayout() {
    if (!global.WorkspaceTabs || typeof global.WorkspaceTabs.getActiveTab !== 'function') return false;
    const tab = global.WorkspaceTabs.getActiveTab();
    if (!tab || tab.view !== 'addon_page' || !tab.addonPage || !tab.addonPage.addonId) return false;
    const entry = pagePanes.get(tab.id);
    if (entry && entry.layout) return entry.layout !== 'canvas';
    const ws = getWorkspacePageEntry(tab.addonPage.addonId);
    return !ws || ws.layout !== 'canvas';
  }

  async function openAddonPage(addonId, params, opts) {
    if (!isActive(addonId)) {
      showToast('애드온 꺼짐 상태임', 'warning');
      return null;
    }
    if (!global.WorkspaceTabs || typeof global.WorkspaceTabs.openAddonPage !== 'function') return null;
    const ws = getWorkspacePageEntry(addonId);
    const singleton = (opts && typeof opts.singleton === 'boolean')
      ? opts.singleton
      : (ws ? ws.singleton !== false : true);
    return global.WorkspaceTabs.openAddonPage(addonId, params || {}, Object.assign({}, opts || {}, { singleton }));
  }

  async function closeAddonPage(addonId, tabId) {
    if (!global.WorkspaceTabs) return;
    if (tabId) {
      const entry = pagePanes.get(tabId);
      if (entry && entry.addonId === addonId) await global.WorkspaceTabs.closeTab(tabId);
      return;
    }
    await global.WorkspaceTabs.closeAddonPages(addonId);
  }

  function hasOpenAddonPage(addonId) {
    for (const entry of pagePanes.values()) {
      if (entry.addonId === addonId) return true;
    }
    return false;
  }

  async function refreshAddonPages(addonId) {
    for (const entry of pagePanes.values()) {
      if (entry.addonId !== addonId || !entry.mounted) continue;
      const impl = impls[addonId];
      if (!impl || !impl.pageView) continue;
      const ctx = makePageContext(entry);
      try {
        if (typeof impl.pageView.onRefresh === 'function') {
          await impl.pageView.onRefresh(ctx);
        } else if (typeof impl.pageView.onActivate === 'function') {
          await impl.pageView.onActivate(ctx);
        } else if (typeof impl.pageView.render === 'function') {
          await impl.pageView.render(entry.bodyEl, ctx);
        }
      } catch (e) {
        console.debug(`[Addons] ${addonId} page refresh failed`, e);
      }
    }
  }

  function hydratePendingPagePanesFor(addonId, opts) {
    const forceRemount = !!(opts && opts.forceRemount);
    for (const entry of pagePanes.values()) {
      if (entry.addonId !== addonId) continue;
      if (forceRemount || entry.pending || !entry.mounted) {
        if (forceRemount) entry.mounted = false;
        // 셸 상단바 이름·설정 아이콘이 아직 기본값이었다면 보강
        const a = find(addonId);
        if (entry.paneEl && a) {
          const nameEl = entry.paneEl.querySelector('.addon-page-bar-name');
          if (nameEl) nameEl.textContent = getPageDefaultTitle(addonId) || addonId;
          const iconEl = entry.paneEl.querySelector('.addon-page-bar-icon');
          if (iconEl) iconEl.innerHTML = tabIconHtml(addonId, 15);
          if (a.has_settings && !entry.paneEl.querySelector('[data-addon-page-util="settings"]')) {
            const utils = entry.paneEl.querySelector('.addon-page-bar-utils');
            if (utils) {
              const btn = document.createElement('button');
              btn.type = 'button';
              btn.className = 'btn-addon-page-util';
              btn.dataset.addonPageUtil = 'settings';
              btn.setAttribute('aria-label', '설정');
              btn.setAttribute('data-tooltip', '설정');
              btn.innerHTML = lucide('bolt', 15);
              utils.appendChild(btn);
            }
          }
        }
        renderPaneContent(entry);
      }
    }
    if (global.WorkspaceTabs && typeof global.WorkspaceTabs.renderTabBar === 'function') {
      global.WorkspaceTabs.renderTabBar();
    }
  }

  function reconcilePagePanes() {
    if (!global.WorkspaceTabs || typeof global.WorkspaceTabs.getTabs !== 'function') return;
    const openAddonIds = new Set();
    for (const t of global.WorkspaceTabs.getTabs()) {
      if (t.view === 'addon_page' && t.addonPage && t.addonPage.addonId) {
        openAddonIds.add(t.addonPage.addonId);
      }
    }
    for (const aid of openAddonIds) {
      if (addonsFetchedFromServer && !isActive(aid)) {
        global.WorkspaceTabs.closeAddonPages(aid);
      } else {
        hydratePendingPagePanesFor(aid);
      }
    }
  }

  function isReaderOpen() {
    if (typeof global.isPdfReaderActive === 'function') {
      return !!global.isPdfReaderActive();
    }
    return !!(typeof state !== 'undefined' && state.currentView === 'reader');
  }

  const VALID_OVERLAY_SCOPES = ['library', 'reader', 'detail', 'collection', 'addon_page'];
  const DEFAULT_OVERLAY_SCOPES = ['library', 'reader'];

  function normalizeOverlayScopes(raw) {
    if (typeof raw === 'string') {
      const s = raw.trim().toLowerCase();
      if (s === '*' || s === 'all') return VALID_OVERLAY_SCOPES.slice();
      if (VALID_OVERLAY_SCOPES.includes(s)) return [s];
      return DEFAULT_OVERLAY_SCOPES.slice();
    }
    if (Array.isArray(raw)) {
      const out = [];
      for (const v of raw) {
        const s = String(v || '').trim().toLowerCase();
        if (s === '*' || s === 'all') return VALID_OVERLAY_SCOPES.slice();
        if (VALID_OVERLAY_SCOPES.includes(s) && !out.includes(s)) out.push(s);
      }
      return out.length ? out : DEFAULT_OVERLAY_SCOPES.slice();
    }
    return DEFAULT_OVERLAY_SCOPES.slice();
  }

  function getCurrentOverlayView() {
    if (isReaderOpen()) return 'reader';
    return (typeof state !== 'undefined' && state.currentView) ? String(state.currentView) : 'library';
  }

  function buildOverlayContext(viewName) {
    if (viewName === 'reader') {
      const curPaper = typeof global.getCurrentReaderPaper === 'function' ? global.getCurrentReaderPaper() : null;
      const curPage = typeof global.getCurrentReaderPhysicalPage === 'function' ? global.getCurrentReaderPhysicalPage() : 1;
      const totalPages = typeof global.getCurrentReaderTotalPages === 'function' ? global.getCurrentReaderTotalPages() : 0;
      return { view: 'reader', paper: curPaper, page: curPage, total: totalPages };
    }
    if (viewName === 'detail') {
      const p = (typeof state !== 'undefined' && state.selectedPaper) ? Object.assign({}, state.selectedPaper) : null;
      return { view: 'detail', paper: p, page: 0, total: 0 };
    }
    return { view: viewName, paper: null, page: 0, total: 0 };
  }

  function getOverlayLayer() {
    return $('addonOverlayLayer');
  }

  function mountOverlayItem(item, viewName, ctx) {
    if (!item) return;
    const layer = getOverlayLayer();
    if (!layer) return;

    const sig = `${viewName}:${ctx.paper ? ctx.paper.id : ''}`;
    let el = item.el;
    const isNew = !el || !layer.contains(el);
    if (isNew) {
      el = document.createElement('div');
      el.className = `addon-overlay-item pos-${item.position || 'bottom-right'}`;
      el.dataset.addonId = item.addonId;
      el.dataset.overlayId = item.id;
      if (item.collapsible) {
        el.classList.add('can-collapse');
      }
      if (typeof item.opacity === 'number') {
        el.style.opacity = String(item.opacity);
      }
      if (item.userHidden) {
        el.classList.add('is-hidden');
      }
      layer.appendChild(el);
      item.el = el;
    }

    el.classList.remove('is-scope-hidden');
    if (isNew) {
      item._lastSig = sig;
      try {
        if (typeof item.render === 'function') item.render(el, ctx);
      } catch (err) {
        console.error(`[Addons] ${item.addonId} overlay render failed:`, err);
      }
    } else if (item._lastSig !== sig) {
      item._lastSig = sig;
      try {
        if (typeof item.onContextChange === 'function') {
          item.onContextChange(ctx);
        } else if (typeof item.render === 'function') {
          item.render(el, ctx);
        }
      } catch (err) {
        console.error(`[Addons] ${item.addonId} overlay context update failed:`, err);
      }
    }
  }

  function unmountOverlayItem(item) {
    if (item && item.el) {
      try {
        if (typeof item.onClose === 'function') item.onClose();
      } catch (e) { }
      item.el.remove();
      item.el = null;
      item._lastSig = '';
    }
  }

  function syncOverlays() {
    // 1. Declarative entries.overlay for active addons if impl defines overlay
    for (const a of addons) {
      if (a.active && a.entries && a.entries.overlay) {
        const impl = impls[a.id];
        if (impl && impl.overlay && typeof impl.overlay.render === 'function') {
          const key = `${a.id}:default`;
          if (!registeredOverlays.has(key)) {
            registerOverlay(a.id, {
              id: 'default',
              position: a.entries.overlay.default_position || 'bottom-right',
              collapsible: !!a.entries.overlay.allow_toggle,
              scopes: a.entries.overlay.scopes,
              render: (container, ctx) => impl.overlay.render(container, ctx),
              onContextChange: typeof impl.overlay.onContextChange === 'function'
                ? (ctx) => impl.overlay.onContextChange(ctx)
                : null,
              onClose: impl.overlay.onClose,
              _deferSync: true,
            });
          }
        }
      }
    }

    // 2. Sync visibility and context across registered overlays
    const viewName = getCurrentOverlayView();
    const ctx = buildOverlayContext(viewName);
    for (const item of registeredOverlays.values()) {
      const visibleInScope = isActive(item.addonId) && item.scopes.includes(viewName);
      if (visibleInScope) {
        mountOverlayItem(item, viewName, ctx);
      } else if (item.el) {
        item.el.classList.add('is-scope-hidden');
      }
    }
  }

  function registerOverlay(addonId, opts) {
    const o = opts || {};
    const overlayId = o.id || 'main';
    const key = `${addonId}:${overlayId}`;
    const entryMeta = find(addonId)?.entries?.overlay;
    const defPos = (entryMeta && entryMeta.default_position) || 'bottom-right';
    const position = o.position || defPos;
    const scopes = normalizeOverlayScopes(o.scopes !== undefined ? o.scopes : (entryMeta && entryMeta.scopes));

    if (registeredOverlays.has(key)) {
      unmountOverlayItem(registeredOverlays.get(key));
    }

    const item = {
      addonId,
      id: overlayId,
      position,
      scopes,
      collapsible: !!o.collapsible,
      opacity: typeof o.opacity === 'number' ? o.opacity : null,
      render: o.render,
      onContextChange: o.onContextChange,
      onClose: o.onClose,
      userHidden: false,
      _lastSig: '',
      el: null,
      update() {
        const viewName = getCurrentOverlayView();
        if (item.el && isActive(addonId) && item.scopes.includes(viewName)) {
          const ctx = buildOverlayContext(viewName);
          item._lastSig = `${viewName}:${ctx.paper ? ctx.paper.id : ''}`;
          try {
            if (typeof item.render === 'function') item.render(item.el, ctx);
          } catch (e) {
            console.error(`[Addons] ${addonId} overlay update failed:`, e);
          }
        }
      },
      destroy() {
        item.unregister();
      },
      unregister() {
        unmountOverlayItem(item);
        registeredOverlays.delete(key);
      },
      show() {
        item.userHidden = false;
        if (item.el) item.el.classList.remove('is-hidden');
      },
      hide() {
        item.userHidden = true;
        if (item.el) item.el.classList.add('is-hidden');
      },
    };

    registeredOverlays.set(key, item);
    if (!o._deferSync) syncOverlays();
    return item;
  }

  function currentSelectionSnapshot() {
    if (typeof state === 'undefined') return { view: '', paperIds: [] };
    const view = String(state.currentView || '');
    let paperIds = [];
    if (view === 'reader' && typeof global.getCurrentReaderPaper === 'function') {
      const rp = global.getCurrentReaderPaper();
      if (rp && rp.id) paperIds = [rp.id];
    } else if (view === 'detail' && state.selectedPaper) {
      paperIds = [state.selectedPaper.id];
    } else if (state.selectedPaperIds) {
      paperIds = Array.from(state.selectedPaperIds);
    }
    return { view, paperIds };
  }

  function notifySelectionChange() {
    const snap = currentSelectionSnapshot();
    const sig = `${snap.view}:${snap.paperIds.join(',')}`;
    if (sig === lastSelectionSig) return;
    lastSelectionSig = sig;
    for (const entry of selectionChangeListeners) {
      if (!isActive(entry.addonId)) continue;
      try {
        entry.cb({ view: snap.view, paperIds: snap.paperIds.slice() });
      } catch (err) {
        console.error('[Addons] selection change listener error:', err);
      }
    }
  }

  function closeActivePopover() {
    const cur = activePopover;
    if (!cur) return;
    activePopover = null;
    if (cur.cleanup) {
      try { cur.cleanup(); } catch (e) { }
    }
    if (cur.el && cur.el.parentNode) {
      cur.el.remove();
    }
    if (typeof cur.onClose === 'function') {
      try { cur.onClose(); } catch (e) { }
    }
  }

  function resolvePopoverAnchorRect(o) {
    if (o && o.anchorRect && typeof o.anchorRect === 'object') {
      const r = o.anchorRect;
      const left = Number(r.left) || 0;
      const top = Number(r.top) || 0;
      const width = Math.max(0, Number(r.width) || 0);
      const height = Math.max(0, Number(r.height) || 0);
      return {
        left,
        top,
        right: r.right !== undefined ? Number(r.right) : left + width,
        bottom: r.bottom !== undefined ? Number(r.bottom) : top + height,
        width,
        height,
      };
    }
    if (o && o.anchorEl && typeof o.anchorEl.getBoundingClientRect === 'function') {
      return o.anchorEl.getBoundingClientRect();
    }
    const cx = Math.round(window.innerWidth / 2);
    const cy = Math.round(window.innerHeight / 2);
    return { left: cx, top: cy, right: cx, bottom: cy, width: 0, height: 0 };
  }

  function openPopover(addonId, opts) {
    if (!isActive(addonId)) return null;
    const o = Object.assign({}, opts || {});
    closeActivePopover();

    if (!popoverContextHooked && global.ContextMenu && typeof global.ContextMenu.registerPopoverCloser === 'function') {
      popoverContextHooked = true;
      global.ContextMenu.registerPopoverCloser(() => closeActivePopover());
    }

    const el = document.createElement('div');
    el.className = 'addon-floating-popover paperdana-floating-surface';
    el.setAttribute('role', 'dialog');
    el.tabIndex = -1;
    el.dataset.addonId = addonId;
    if (Number.isFinite(Number(o.maxWidth)) && Number(o.maxWidth) > 0) {
      el.style.maxWidth = `${Math.max(160, Math.min(Number(o.maxWidth), window.innerWidth - 24))}px`;
    }
    document.body.appendChild(el);

    const stateObj = {
      addonId,
      el,
      opts: o,
      onClose: o.onClose,
      cleanup: null,
    };
    activePopover = stateObj;

    const position = (posOpts) => {
      if (activePopover !== stateObj || !el.isConnected) return;
      const rect = resolvePopoverAnchorRect(posOpts || stateObj.opts);
      const pad = 12;
      const gap = 8;
      const w = el.offsetWidth || 240;
      const h = el.offsetHeight || 120;
      const left = Math.max(pad, Math.min(rect.left, window.innerWidth - w - pad));
      const spaceBelow = window.innerHeight - rect.bottom - gap - pad;
      const spaceAbove = rect.top - gap - pad;
      const preferTop = (posOpts || stateObj.opts).placement === 'top';
      let top;
      if (preferTop) {
        top = (spaceAbove < h && spaceBelow > spaceAbove) ? (rect.bottom + gap) : (rect.top - h - gap);
      } else {
        top = (spaceBelow < h && spaceAbove > spaceBelow) ? (rect.top - h - gap) : (rect.bottom + gap);
      }
      top = Math.max(pad, Math.min(top, Math.max(pad, window.innerHeight - h - pad)));
      el.style.left = `${Math.round(left)}px`;
      el.style.top = `${Math.round(top)}px`;
    };

    const handle = {
      el,
      isOpen: () => activePopover === stateObj && el.isConnected,
      close: () => {
        if (activePopover === stateObj) closeActivePopover();
      },
      update: (nextOpts) => {
        if (activePopover !== stateObj || !el.isConnected) return;
        if (nextOpts && typeof nextOpts === 'object') {
          Object.assign(stateObj.opts, nextOpts);
          if (nextOpts.onClose !== undefined) stateObj.onClose = nextOpts.onClose;
          if (Number.isFinite(Number(nextOpts.maxWidth)) && Number(nextOpts.maxWidth) > 0) {
            el.style.maxWidth = `${Math.max(160, Math.min(Number(nextOpts.maxWidth), window.innerWidth - 24))}px`;
          }
        }
        if (typeof stateObj.opts.render === 'function') {
          try { stateObj.opts.render(el, handle); } catch (err) { console.error(`[Addons] ${addonId} popover update failed:`, err); }
        }
        applyThemeIcons();
        position(stateObj.opts);
      },
    };

    const onOutsidePointer = (e) => {
      if (activePopover !== stateObj) return;
      if (stateObj.opts.closeOnOutsideClick === false) return;
      if (el.contains(e.target)) return;
      if (e.target && e.target.closest && e.target.closest('#textEditContextMenu')) return;
      if (stateObj.opts.anchorEl && typeof stateObj.opts.anchorEl.contains === 'function' && stateObj.opts.anchorEl.contains(e.target)) return;
      closeActivePopover();
    };
    const onKeyDown = (e) => {
      if (activePopover !== stateObj) return;
      if (stateObj.opts.closeOnEscape === false) return;
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        closeActivePopover();
      }
    };
    const onResize = () => position(stateObj.opts);

    document.addEventListener('pointerdown', onOutsidePointer, true);
    document.addEventListener('keydown', onKeyDown, true);
    global.addEventListener('resize', onResize);
    stateObj.cleanup = () => {
      document.removeEventListener('pointerdown', onOutsidePointer, true);
      document.removeEventListener('keydown', onKeyDown, true);
      global.removeEventListener('resize', onResize);
    };

    if (typeof o.render === 'function') {
      try {
        o.render(el, handle);
      } catch (err) {
        console.error(`[Addons] ${addonId} popover render failed:`, err);
      }
    }
    applyThemeIcons();
    position(o);
    return handle;
  }

  async function resolvePaperRecord(pid) {
    const numId = Number(pid);
    if (!Number.isFinite(numId) || numId <= 0) return null;
    if (typeof state !== 'undefined') {
      if (state.selectedPaper && Number(state.selectedPaper.id) === numId) {
        return Object.assign({}, state.selectedPaper);
      }
      const hit = (state.papers || []).find(p => Number(p.id) === numId);
      if (hit) return Object.assign({}, hit);
    }
    try {
      const res = await req(`/api/papers/${numId}`);
      if (!res.ok) return null;
      return await res.json();
    } catch (e) {
      return null;
    }
  }

  async function openAddonReader(paperId, opts) {
    const o = opts || {};
    const numId = Number(paperId);
    if (!Number.isFinite(numId) || numId <= 0) return false;
    const page = Math.max(1, Number(o.page) || 1);
    const query = typeof o.query === 'string' ? o.query : (typeof o.search === 'string' ? o.search : '');
    if (o.newTab && !query && global.WorkspaceTabs && typeof global.WorkspaceTabs.openNewTab === 'function') {
      await global.WorkspaceTabs.openNewTab(
        { view: 'reader', reader: { paperId: numId, page } },
        { activate: o.activate !== false, insertAdjacent: true }
      );
      return true;
    }
    const paper = await resolvePaperRecord(numId);
    if (!paper || typeof global.openReaderModal !== 'function') return false;
    await global.openReaderModal(paper, page, {
      search: query,
      explicitJump: page > 1,
      preserveAddonOverlay: o.preserveInspector !== false,
    });
    return true;
  }

  async function openAddonDetail(paperId, opts) {
    const o = opts || {};
    const numId = Number(paperId);
    if (!Number.isFinite(numId) || numId <= 0) return false;
    if (o.newTab && global.WorkspaceTabs && typeof global.WorkspaceTabs.openNewTab === 'function') {
      await global.WorkspaceTabs.openNewTab(
        { view: 'detail', detail: { paperId: numId } },
        { activate: o.activate !== false, insertAdjacent: true }
      );
      return true;
    }
    if (typeof global.openDetailModal !== 'function') return false;
    await global.openDetailModal(numId);
    return true;
  }

  function bindReaderBridgesOnce() {
    if (readerBridgesBound) return;
    readerBridgesBound = true;

    window.addEventListener('paperdana:reader_open', (e) => {
      const detail = (e && e.detail) || {};
      syncOverlays();
      notifySelectionChange();
      for (const entry of readerOpenListeners) {
        if (!isActive(entry.addonId)) continue;
        try { entry.cb(detail.paper); } catch (err) { console.error('[Addons] reader open listener error:', err); }
      }
    });

    window.addEventListener('paperdana:reader_close', (e) => {
      syncOverlays();
      notifySelectionChange();
      for (const entry of readerCloseListeners) {
        if (!isActive(entry.addonId)) continue;
        try { entry.cb(); } catch (err) { console.error('[Addons] reader close listener error:', err); }
      }
    });

    window.addEventListener('paperdana:selection_change', () => {
      notifySelectionChange();
    });

    window.addEventListener('paperdana:reader_page_change', (e) => {
      const detail = (e && e.detail) || {};
      const page = detail.page || 1;
      const total = detail.total || 0;
      const paper = detail.paper || (typeof global.getCurrentReaderPaper === 'function' ? global.getCurrentReaderPaper() : null);

      for (const entry of readerPageChangeListeners) {
        if (!isActive(entry.addonId)) continue;
        try { entry.cb(page, total, paper); } catch (err) { console.error('[Addons] reader page change listener error:', err); }
      }
    });

    // RFC-2026-ADDON-003: Reader tool & color state
    window.addEventListener('paperdana:reader_tool_change', (e) => {
      const detail = (e && e.detail) || {};
      for (const entry of readerToolChangeListeners) {
        if (!isActive(entry.addonId)) continue;
        try { entry.cb(detail); } catch (err) { console.error('[Addons] reader tool change listener error:', err); }
      }
    });

    // RFC-2026-ADDON-003: Reader zoom scale
    window.addEventListener('paperdana:reader_zoom_change', (e) => {
      const detail = (e && e.detail) || {};
      for (const entry of readerZoomChangeListeners) {
        if (!isActive(entry.addonId)) continue;
        try { entry.cb(detail.scale); } catch (err) { console.error('[Addons] reader zoom change listener error:', err); }
      }
    });

    // RFC-2026-ADDON-003: Reader scroll state
    window.addEventListener('paperdana:reader_scroll_change', (e) => {
      const detail = (e && e.detail) || {};
      for (const entry of readerScrollChangeListeners) {
        if (!isActive(entry.addonId)) continue;
        try { entry.cb(detail); } catch (err) { console.error('[Addons] reader scroll change listener error:', err); }
      }
    });

    // RFC-2026-ADDON-003: Reader save notification
    window.addEventListener('paperdana:reader_save', (e) => {
      const detail = (e && e.detail) || {};
      for (const entry of readerSaveListeners) {
        if (!isActive(entry.addonId)) continue;
        try { entry.cb(detail.paper || { id: 0, title: '' }); } catch (err) { console.error('[Addons] reader save listener error:', err); }
      }
    });

    // PDF reader text selection (with viewport-calibrated bounding rect)
    window.addEventListener('paperdana:reader_text_select', (e) => {
      const detail = (e && e.detail) || {};
      const payload = {
        text: typeof detail.text === 'string' ? detail.text : '',
        rect: detail.rect ? Object.assign({}, detail.rect) : null,
        page: detail.page || 1,
        paper: detail.paper || null,
      };
      for (const entry of readerTextSelectListeners) {
        if (!isActive(entry.addonId)) continue;
        try { entry.cb(payload); } catch (err) { console.error('[Addons] reader text select listener error:', err); }
      }
    });

    // RFC-2026-ADDON-003: Memo visibility change
    window.addEventListener('paperdana:memo_visibility_change', (e) => {
      const detail = (e && e.detail) || {};
      for (const entry of memoVisibilityListeners) {
        if (!isActive(entry.addonId)) continue;
        try { entry.cb(!!detail.isOpen); } catch (err) { console.error('[Addons] memo visibility listener error:', err); }
      }
    });

    // RFC-2026-ADDON-003: Memo typing state change
    window.addEventListener('paperdana:memo_typing_change', (e) => {
      const detail = (e && e.detail) || {};
      for (const entry of memoTypingListeners) {
        if (!isActive(entry.addonId)) continue;
        try { entry.cb(!!detail.isTyping); } catch (err) { console.error('[Addons] memo typing listener error:', err); }
      }
    });
  }

  // ── 화면 통로 api (규격 §8) ───────────────────────────────────────────────────
  function registerAttachmentViewer(addonId, exts, handler, opts) {
    if (!addonId || typeof handler !== 'function') return () => {};
    const list = Array.isArray(exts) ? exts : [exts];
    const norm = new Set(
      list.map(x => String(x || '').trim().toLowerCase().replace(/^\./, '')).filter(Boolean)
    );
    if (!norm.size) return () => {};
    const entry = {
      addonId,
      exts: norm,
      label: (opts && typeof opts.label === 'string' && opts.label.trim()) ? opts.label.trim() : addonId,
      open: handler,
    };
    registeredAttachmentViewers.set(addonId, entry);
    return () => {
      if (registeredAttachmentViewers.get(addonId) === entry) {
        registeredAttachmentViewers.delete(addonId);
      }
    };
  }

  function normalizeAttachmentExt(ext, filename) {
    let e = String(ext || '').trim().toLowerCase().replace(/^\./, '');
    if (!e && typeof filename === 'string' && filename.includes('.')) {
      e = filename.split('.').pop().trim().toLowerCase();
    }
    return e;
  }

  function findAttachmentViewer(ext, filename) {
    const norm = normalizeAttachmentExt(ext, filename);
    if (!norm) return null;
    for (const entry of registeredAttachmentViewers.values()) {
      if (!isActive(entry.addonId)) continue;
      if (entry.exts.has(norm)) return entry;
    }
    return null;
  }

  function canViewAttachment(ext, filename) {
    const entry = findAttachmentViewer(ext, filename);
    return entry ? { addonId: entry.addonId, label: entry.label } : null;
  }

  function openAttachmentInViewer(info) {
    if (!info || typeof info !== 'object') return false;
    const entry = findAttachmentViewer(info.ext, info.name || info.filename);
    if (!entry) return false;
    try {
      entry.open(Object.assign({}, info, {
        ext: normalizeAttachmentExt(info.ext, info.name || info.filename),
      }));
      return true;
    } catch (err) {
      console.error(`[Addons] attachment viewer failed (${entry.addonId}):`, err);
      return false;
    }
  }

  function ensureAccountBridgeEventsBound() {
    if (accountBridgeEventsBound) return;
    const acct = global.PaperdanaAccount;
    if (!acct) return;
    accountBridgeEventsBound = true;
    acct.onAccountChange((status) => {
      for (const entry of Array.from(accountChangeListeners)) {
        try { entry.cb(status); } catch (_e) { /* isolate */ }
      }
    });
    acct.onEntitlementChange('', (data, targetAddonId) => {
      for (const entry of Array.from(entitlementChangeListeners)) {
        if (!targetAddonId || entry.addonId === targetAddonId) {
          try { entry.cb(data); } catch (_e) { /* isolate */ }
        }
      }
    });
    if (typeof acct.onCurrencyChange === 'function') {
      acct.onCurrencyChange('', (data, targetAddonId) => {
        for (const entry of Array.from(currencyChangeListeners)) {
          if (!targetAddonId || entry.addonId === targetAddonId) {
            try { entry.cb(data); } catch (_e) { /* isolate */ }
          }
        }
      });
    }
  }

  function canUseAccountBridge(id) {
    const a = find(id);
    return !!(a && (a.account_bridge || a.tier === 'first_party'));
  }

  function makeApi(id) {
    const api = {
      id,
      hasCapability: (cap) => (global.PaperdanaCore && typeof global.PaperdanaCore.hasCapability === 'function')
        ? global.PaperdanaCore.hasCapability(cap)
        : true,
      canWrite: () => (global.PaperdanaCore && typeof global.PaperdanaCore.hasCapability === 'function')
        ? global.PaperdanaCore.hasCapability('run_write_addons')
        : true,
      toast: (msg, kind, action) => showToast(msg, kind || 'info', action ? 8000 : 4000, action || null),
      confirm: ({ title, body, confirmText, danger } = {}) => new Promise(resolve => {
        openSystemConfirmModal({
          title: title || '확인', subtitle: (find(id) || {}).name || '', body: String(body || ''), allowHtml: false,
          confirmText: confirmText || '확인', confirmClass: danger ? 'btn-danger' : 'btn-primary',
          onConfirm: () => resolve(true), onCancel: () => resolve(false),
        });
      }),
      fetch: (path, opts) => req(String(path).startsWith('/api/') ? path : `/api/x/${id}${String(path).startsWith('/') ? '' : '/'}${path}`, opts),
      selection: {
        view: () => currentSelectionSnapshot().view,
        paperIds: () => currentSelectionSnapshot().paperIds,
        onChange: (cb) => registerAddonListener(selectionChangeListeners, id, cb),
      },
      paper: {
        get: (pid) => {
          if (typeof state === 'undefined') return null;
          if (state.selectedPaper && state.selectedPaper.id === pid) return Object.assign({}, state.selectedPaper);
          const p = (state.papers || []).find(x => x.id === pid);
          return p ? Object.assign({}, p) : null;
        },
        openDetail: (pid, opts) => openAddonDetail(pid, opts),
        changed: (pid) => {
          if (id === 'ocr' && typeof global.invalidateReaderFrame === 'function') {
            global.invalidateReaderFrame(pid, { reloadIfActive: true });
          }
          if (typeof state !== 'undefined' && state.currentView === 'detail' && state.selectedPaper
            && state.selectedPaper.id === pid && typeof global.renderDetailIndexCard === 'function') {
            global.renderDetailIndexCard(state.selectedPaper);
          }
        },
      },
      popover: {
        open: (opts) => openPopover(id, opts),
        close: () => { if (activePopover && activePopover.addonId === id) closeActivePopover(); },
      },
      inspector: {
        open: ({ render, onClose } = {}) => {
          if (!isActive(id)) return;
          openPanel({ kind: 'work', id, render, onClose });
        },
        close: () => { if (panel && panel.kind === 'work' && panel.id === id) closePanel(); },
        isOpen: () => !!(panel && panel.kind === 'work' && panel.id === id),
        refresh: () => { if (panel && panel.id === id) paintPanel(); },
      },
      page: {
        open: (params, opts) => openAddonPage(id, params, opts),
        close: (tabId) => closeAddonPage(id, tabId),
        isOpen: () => hasOpenAddonPage(id),
        refresh: () => refreshAddonPages(id),
      },
      attachments: {
        registerViewer: (exts, handler, opts) => registerAttachmentViewer(id, exts, handler, opts),
      },
      settings: {
        get: async () => {
          const res = await fetch(`/api/addons/${encodeURIComponent(id)}/settings`);
          return res.ok ? ((await res.json()).values || {}) : {};
        },
        set: async (values) => {
          const res = await req(`/api/addons/${encodeURIComponent(id)}/settings`, {
            method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ values }),
          });
          if (!res.ok) {
            const err = await res.json().catch(() => ({}));
            throw new Error(err.detail || `HTTP ${res.status}`);
          }
          const out = (await res.json().catch(() => ({}))).values || {};
          await refresh(false);   // 상태 칸(예: 설정 필요 → 사용 가능)
          return out;
        },
      },
      openSettings: () => openSettings(id),
      openInfo: (which) => openInfo(id, which),
      overlay: {
        register: (opts) => registerOverlay(id, opts),
        sync: () => syncOverlays(),
      },
      reader: {
        getCurrentPaper: () => {
          const p = typeof global.getCurrentReaderPaper === 'function' ? global.getCurrentReaderPaper() : null;
          if (!p) return null;
          const total = typeof global.getCurrentReaderTotalPages === 'function' ? global.getCurrentReaderTotalPages() : (p.total_pages || 0);
          return Object.assign({}, p, { paperId: p.id, totalPages: total });
        },
        getCurrentPage: () => {
          if (typeof global.getCurrentReaderPaper === 'function' && !global.getCurrentReaderPaper()) return 0;
          return typeof global.getCurrentReaderPhysicalPage === 'function' ? global.getCurrentReaderPhysicalPage() : 0;
        },
        getTotalPages: () => {
          return typeof global.getCurrentReaderTotalPages === 'function' ? global.getCurrentReaderTotalPages() : 0;
        },
        open: (paperId, opts) => openAddonReader(paperId, opts),
        onOpen: (cb) => registerAddonListener(readerOpenListeners, id, cb),
        onClose: (cb) => registerAddonListener(readerCloseListeners, id, cb),
        onPageChange: (cb) => registerAddonListener(readerPageChangeListeners, id, cb),
        onToolChange: (cb) => registerAddonListener(readerToolChangeListeners, id, cb),
        onZoomChange: (cb) => registerAddonListener(readerZoomChangeListeners, id, cb),
        onScrollStateChange: (cb) => registerAddonListener(readerScrollChangeListeners, id, cb),
        onSave: (cb) => registerAddonListener(readerSaveListeners, id, cb),
        onTextSelect: (cb) => registerAddonListener(readerTextSelectListeners, id, cb),
        getViewportBounds: () => {
          if (typeof global.getReaderViewportBounds === 'function') {
            return global.getReaderViewportBounds();
          }
          return { width: 0, height: 0, margins: { top: 0, bottom: 0, left: 0, right: 0 } };
        },
      },
      bookshelf: {
        search: (query, toastMsg) => {
          if (typeof global.filterBySearchQuery === 'function') {
            global.filterBySearchQuery(String(query == null ? '' : query), toastMsg);
          }
        },
        searchInNewTab: (query, opts) => {
          const q = String(query == null ? '' : query).trim();
          const o = opts || {};
          const colId = (o.collectionId === -1 || (Number.isFinite(Number(o.collectionId)) && Number(o.collectionId) > 0))
            ? Number(o.collectionId)
            : null;
          if (global.WorkspaceTabs && typeof global.WorkspaceTabs.openNewTab === 'function') {
            return global.WorkspaceTabs.openNewTab(
              {
                view: 'library',
                library: {
                  activeCollectionId: colId,
                  searchQuery: q,
                  searchScope: (o.scope === 'all' || o.scope === 'meta') ? o.scope : 'meta',
                },
              },
              { activate: o.activate !== false, insertAdjacent: true }
            );
          }
          if (typeof global.filterBySearchQuery === 'function') {
            global.filterBySearchQuery(q, o.toastMsg);
          }
          return null;
        },
      },
      collections: {
        list: () => (typeof state !== 'undefined' && Array.isArray(state.collections))
          ? state.collections.map(c => Object.assign({}, c))
          : [],
        tree: () => (global.PaperdanaCollectionSelect && typeof global.PaperdanaCollectionSelect.flattenTree === 'function')
          ? global.PaperdanaCollectionSelect.flattenTree((typeof state !== 'undefined' && state.collections) || [])
          : [],
        buildEntries: (cols, opts) => (global.PaperdanaCollectionSelect && typeof global.PaperdanaCollectionSelect.buildCollectionEntries === 'function')
          ? global.PaperdanaCollectionSelect.buildCollectionEntries(cols || ((typeof state !== 'undefined' && state.collections) || []), opts)
          : [],
        enhanceSelect: (selectEl, entries, opts) => (global.PaperdanaCollectionSelect && typeof global.PaperdanaCollectionSelect.sync === 'function')
          ? global.PaperdanaCollectionSelect.sync(selectEl, entries, opts)
          : null,
        setVisible: (selectEl, visible) => {
          if (global.PaperdanaCollectionSelect && typeof global.PaperdanaCollectionSelect.setVisible === 'function') {
            global.PaperdanaCollectionSelect.setVisible(selectEl, visible);
          }
        },
      },
      memo: {
        onVisibilityChange: (cb) => registerAddonListener(memoVisibilityListeners, id, cb),
        onTypingStateChange: (cb) => registerAddonListener(memoTypingListeners, id, cb),
        isOpen: () => {
          if (typeof global.isReaderNotesOpen === 'function') {
            return global.isReaderNotesOpen();
          }
          return false;
        },
      },
      status: () => { const a = find(id); return a ? Object.assign({}, a.status) : {}; },
      icon: (name, size) => {
        if (typeof name === 'number' || !name) {
          const s = name || size || 18;
          const a = find(id);
          const spec = (a && a.icon) || { type: 'mask', url: `/static/addons/${encodeURIComponent(id)}/icon.svg` };
          return iconHtml(spec, s);
        }
        return lucide(name, size);
      },
      selfIcon: (size) => {
        const s = size || 18;
        const a = find(id);
        const spec = (a && a.icon) || { type: 'mask', url: `/static/addons/${encodeURIComponent(id)}/icon.svg` };
        return iconHtml(spec, s);
      },
      esc,
    };

    if (canUseAccountBridge(id) && global.PaperdanaAccount) {
      ensureAccountBridgeEventsBound();
      const acct = global.PaperdanaAccount;
      api.account = {
        getStatus: () => acct.getStatus(),
        startLogin: () => acct.startLogin(),
        pollLogin: (deviceId) => acct.pollLogin(deviceId),
        logout: () => acct.logout(),
        updateNickname: (nickname) => acct.updateNickname(nickname),
        openLoginModal: () => acct.openLoginModal(),
        onChange: (cb) => registerAddonListener(accountChangeListeners, id, cb),
      };
      api.entitlements = {
        getOwned: () => acct.getEntitlements(id),
        refresh: () => acct.refreshEntitlements(id),
        redeemPromoKey: (code) => acct.redeemPromoKey(id, code),
        openCheckout: (productId) => acct.openCheckout(id, productId),
        onChange: (cb) => registerAddonListener(entitlementChangeListeners, id, cb),
      };
      api.currency = {
        getWallet: () => acct.getCurrencyWallet(id),
        checkin: () => acct.checkinCurrency(id),
        claimReward: (claimType, meta) => acct.claimCurrencyReward(id, claimType, meta),
        exchange: (productId) => acct.exchangeCurrency(id, productId),
        onChange: (cb) => registerAddonListener(currencyChangeListeners, id, cb),
      };
      const vbFetchJson = async (url) => {
        const res = await fetch(url, { cache: 'no-store' });
        const data = await res.json().catch(() => ({}));
        return data;
      };
      const vbPostJson = async (url, payload) => {
        const res = await req(url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload || {}),
        });
        const data = await res.json().catch(() => ({}));
        return data;
      };
      api.volleyball = {
        getStatus: () => vbFetchJson('/api/volleyball/status'),
        getStats: () => vbFetchJson('/api/volleyball/stats'),
        joinQueue: (payload) => vbPostJson('/api/volleyball/queue/join', payload),
        cancelQueue: () => vbPostJson('/api/volleyball/queue/cancel', {}),
        createRoom: (payload) => vbPostJson('/api/volleyball/rooms', payload),
        joinRoom: (payload) => vbPostJson('/api/volleyball/rooms/join', payload),
        openSocket: (wsPath) => {
          const proto = global.location.protocol === 'https:' ? 'wss:' : 'ws:';
          const clean = String(wsPath || '').replace(/^\/+/, '');
          const url = `${proto}//${global.location.host}/api/volleyball/ws/${clean}`;
          return new WebSocket(url);
        },
        getAvatarUrl: (userId) => (
          userId ? `/api/volleyball/avatar/${encodeURIComponent(String(userId))}` : null
        ),
      };
    }

    return api;
  }

  const PaperdanaAddons = {
    define(id, factory) {
      cleanupAddonRuntime(id);
      try {
        impls[id] = (typeof factory === 'function' ? factory(makeApi(id)) : factory) || {};
      } catch (e) {
        console.error(`[Addons] ${id} 정의 실패`, e);
      }
      hydratePendingPagePanesFor(id, { forceRemount: true });
    },
  };

  function launch(id, ctx) {
    const impl = impls[id];
    const ws = getWorkspacePageEntry(id);
    const canLaunchTab = !!(ws && ws.launch_mode === 'tab' && impl && impl.pageView && typeof impl.pageView.render === 'function');
    if (!isActive(id) || !impl || (typeof impl.onLaunch !== 'function' && !canLaunchTab)) {
      showToast('애드온 꺼짐 상태임', 'warning');
      return;
    }
    if (global.SettingsSidePanel && typeof global.SettingsSidePanel.isOpen === 'function'
      && global.SettingsSidePanel.isOpen() && typeof global.SettingsSidePanel.requestClose === 'function') {
      global.SettingsSidePanel.requestClose(() => launch(id, ctx), { forOverlay: true });
      return;
    }
    const c = Object.assign({}, ctx || {});
    if (!c.paperIds) c.paperIds = c.paperId ? [c.paperId] : makeApi(id).selection.paperIds();
    if (typeof impl.onLaunch === 'function') {
      return impl.onLaunch(c);
    }
    return openAddonPage(id, c.params || {});
  }

  // ── 화면 파일 · 입구 ───────────────────────────────────────────────────────────
  function loadAssets() {
    addons.filter(a => !a.active || !a.installed || !a.compatible).forEach(a => cleanupAddonRuntime(a.id));
    addons.filter(a => a.installed && a.compatible).forEach(a => {
      // 업데이트·되돌리기로 버전이 바뀌면 주소(?v=)가 바뀐다 — 옛 스타일은 떼고 새것을 붙인다 (스크립트는 새것이 define 을 덮어씀)
      document.querySelectorAll(`link[data-addon-style="${safeCssSelectorValue(a.id)}"]`).forEach(l => {
        if (!(a.styles || []).includes(l.getAttribute('href'))) { loadedAssets.delete(l.getAttribute('href')); l.remove(); }
      });
      (a.styles || []).forEach(url => {
        if (loadedAssets.has(url)) return;
        loadedAssets.add(url);
        const link = document.createElement('link');
        link.rel = 'stylesheet';
        link.href = url;
        link.dataset.addonStyle = a.id;
        document.head.appendChild(link);
      });
      (a.scripts || []).forEach(url => {
        if (loadedAssets.has(url)) return;
        loadedAssets.add(url);
        const sc = document.createElement('script');
        sc.src = url;
        sc.defer = true;
        document.body.appendChild(sc);
      });
    });
    if (panel && panel.kind === 'work' && !isActive(panel.id)) closePanel();
  }

  // ── 레일 아이콘 순서 및 고정(핀) 관리 (v0.10.42, v0.10.57) ─────────────────
  // 미니 레일(위→아래)과 펼친 사이드바 머리(왼쪽→오른쪽)가 순서 하나를 같이 쓴다. 기본은 설치순(나중에 설치한 것이 뒤),
  // 아이콘을 끌어 바꾼 순서는 이 브라우저에 둔다(기기별). 항목은 'id@설치 시각' — 다시 설치하면 새것으로 보고 맨 뒤에 붙인다.
  // 꺼 둔 것도 자리를 기억한다(다시 켜면 제자리).
  const RAIL_KEY = 'pd_addon_rail_order';
  const PIN_KEY = 'pd_addon_rail_pinned';
  const UNPINNED_KEY = 'pd_addon_rail_unpinned';
  const LOWER_BTNS_KEY = 'pd_rail_lower_buttons';
  const RAIL_BTNS_KEY = 'pd_rail_button_settings';
  const DEFAULT_RAIL_BUTTONS = {
    add_file: true,
    receive_qr: true,
    rescan: true,
    addons_launcher: true,
    theme: true,
    view: true,
    sort: true,
    sidebar: true,
  };
  const railKey = a => `${a.id}@${a.installed_at || ''}`;

  function savedRailOrder() {
    try {
      const v = JSON.parse(localStorage.getItem(RAIL_KEY) || '[]');
      return Array.isArray(v) ? v.filter(x => typeof x === 'string') : [];
    } catch (e) { return []; }
  }

  function getUnpinnedSet() {
    try {
      const raw = localStorage.getItem(UNPINNED_KEY);
      if (raw !== null) {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) return new Set(parsed);
      }
      // 마이그레이션: 기존 PIN_KEY 가 존재하면 PIN_KEY 에 없는 활성 레일 애드온들을 unpinned 로 간주
      const legacyPinRaw = localStorage.getItem(PIN_KEY);
      if (legacyPinRaw !== null) {
        const legacyPinned = JSON.parse(legacyPinRaw);
        if (Array.isArray(legacyPinned)) {
          const unpinned = new Set();
          addons.forEach(a => {
            if (a.active && a.entries && a.entries.right_rail && !legacyPinned.includes(a.id)) {
              unpinned.add(a.id);
            }
          });
          return unpinned;
        }
      }
      return new Set(); // 기본값: unpinned 가 없음 -> 모든 설치 애드온이 바에 고정됨
    } catch (e) {
      return new Set();
    }
  }

  function saveUnpinnedSet(set) {
    try {
      localStorage.setItem(UNPINNED_KEY, JSON.stringify(Array.from(set)));
      // 하위 호환을 위해 PIN_KEY 도 동기화
      const pinned = addons
        .filter(a => a.active && a.entries && a.entries.right_rail && !set.has(a.id))
        .map(a => a.id);
      localStorage.setItem(PIN_KEY, JSON.stringify(pinned));
    } catch (e) {}
  }

  function isPinned(id) {
    return !getUnpinnedSet().has(id);
  }

  function setPinned(id, pin, skipRender = false) {
    const set = getUnpinnedSet();
    if (pin) set.delete(id);
    else set.add(id);
    saveUnpinnedSet(set);
    if (!skipRender) {
      renderEntries();
      renderLauncherPopover();
      updateRailContextMenu();
    }
  }

  // ── 사이드바 기본 버튼 표시/고정 설정 (v0.10.57 하단 4종 → v0.10.65 상단 2종 + 하단 4종 통합) ──────
  function getRailButtonSettings() {
    const def = { ...DEFAULT_RAIL_BUTTONS };
    try {
      const raw = localStorage.getItem(RAIL_BTNS_KEY);
      if (raw) return { ...def, ...JSON.parse(raw) };
      const legacyRaw = localStorage.getItem(LOWER_BTNS_KEY);
      if (legacyRaw) return { ...def, ...JSON.parse(legacyRaw) };
      return def;
    } catch (e) { return def; }
  }

  function setRailButtonSetting(opt, val) {
    const cur = getRailButtonSettings();
    cur[opt] = !!val;
    try {
      localStorage.setItem(RAIL_BTNS_KEY, JSON.stringify(cur));
      const legacy = {
        theme: cur.theme,
        view: cur.view,
        sort: cur.sort,
        sidebar: cur.sidebar,
      };
      localStorage.setItem(LOWER_BTNS_KEY, JSON.stringify(legacy));
    } catch (e) {}
    applyRailButtons();
    updateRailContextMenu();
    syncSettingsRailButtonsUI();
  }

  function resetRailButtonSettings() {
    try {
      localStorage.removeItem(RAIL_BTNS_KEY);
      localStorage.removeItem(LOWER_BTNS_KEY);
    } catch (e) {}
    applyRailButtons();
    updateRailContextMenu();
    syncSettingsRailButtonsUI();
  }

  // [v0.10.93] 상단 액션 그룹(4버튼)이 하나라도 켜져 있는지.
  function isUpperGroupVisible(opts = getRailButtonSettings()) {
    return ['add_file', 'receive_qr', 'rescan', 'addons_launcher'].some(k => opts[k] !== false);
  }

  // [v0.10.94] 추가 기능 입구 구분선(#sidebarRightAddonsDivider)의 표시는 이 함수 하나만 결정한다.
  //
  // 규칙: "상단 버튼 3종 중 하나라도 보이고, 그 아래에 놓일 애드온 버튼이 있으면 선을 긋는다."
  //   - 상단 3종이 모두 꺼지면 선도 없다 (v0.10.93 에서 확정한 규칙).
  //   - 애드온 버튼이 없으면 나눌 것이 없으므로 선도 없다.
  //
  // ⚠️ hidden 과 인라인 display 를 **반드시 함께** 제어한다. 둘 중 하나만 다루면
  //    한 번 숨겨진 요소가 base.css 의 `html [hidden] { display:none !important }`
  //    에 계속 걸려 다시 켜도 보이지 않는다(v0.10.93 회귀의 원인).
  function syncAddonsDivider() {
    const divider = $('sidebarRightAddonsDivider');
    if (!divider) return;
    const railGroup = $('sidebarRightAddonsRailGroup');
    const hasRailButtons = !!railGroup && !railGroup.hidden
      && railGroup.children.length > 0;
    const visible = hasRailButtons && isUpperGroupVisible();
    divider.hidden = !visible;
    if (visible) divider.style.removeProperty('display');
    else divider.style.setProperty('display', 'none', 'important');
  }

  function applyRailButtons() {
    const opts = getRailButtonSettings();
    const map = {
      add_file: [$('btnRightRailAddFile'), $('btnRightFullAddFile')],
      receive_qr: [$('btnRightRailReceiveQr'), $('btnRightFullReceiveQr')],
      rescan: [$('btnRightRailRescan'), $('btnRightFullRescan')],
      addons_launcher: [$('btnRightRailAddonsLauncher'), $('btnRightFullAddonsLauncher')],
      theme: [$('btnRightRailTheme'), $('btnRightFullTheme')],
      view: [$('btnRightRailView'), $('btnRightFullView')],
      sort: [$('btnRightRailSort'), $('btnRightFullSort')],
      sidebar: [$('btnRightRailSidebar'), $('btnRightFullSidebar')],
    };
    Object.entries(map).forEach(([k, btns]) => {
      const visible = opts[k] !== false;
      btns.forEach(btn => {
        if (!btn) return;
        btn.hidden = !visible;
        if (!visible) {
          btn.style.setProperty('display', 'none', 'important');
        } else {
          btn.style.removeProperty('display');
        }
      });
    });
    if (opts.addons_launcher === false && launcherPopoverOpen) {
      closeLauncherPopover();
    }
    const toggleSlot = (el, visible) => {
      if (!el) return;
      el.hidden = !visible;
      if (!visible) {
        el.style.setProperty('display', 'none', 'important');
      } else {
        el.style.removeProperty('display');
      }
    };
    const upperVisible = isUpperGroupVisible(opts);
    toggleSlot($('sidebarRightUpperGroup'), upperVisible);
    // [v0.10.90] 헤더 구분선(#sidebarRightTopDivider)은 upperVisible 조건에 묶지 않는다.
    // 상단 3버튼을 모두 고정 해제하면 이 선까지 사라지고, 그 자리를 아래의
    // #sidebarRightAddonsDivider 가 대신 차지해 "헤더 구분선이 내려온" 것처럼 보였다.
    // 헤더 행과 본문을 나누는 구조선이므로 버튼 설정과 무관하게 항상 63px 에 둔다.
    toggleSlot($('sidebarRightTopDivider'), true);
    // [v0.10.94] 추가 기능 입구 구분선은 상단 그룹과 애드온 버튼 사이를 나누는 선이다.
    // 표시 판정은 syncAddonsDivider 한 곳에서만 한다(여기서 직접 만지지 않는다).
    syncAddonsDivider();
    const lowerVisible = ['theme', 'view', 'sort', 'sidebar'].some(k => opts[k] !== false);
    toggleSlot($('sidebarRightLowerDivider'), lowerVisible);
  }

  function syncSettingsRailButtonsUI() {
    const opts = getRailButtonSettings();
    const map = {
      add_file: $('settingRailBtnAddFile'),
      receive_qr: $('settingRailBtnReceiveQr'),
      rescan: $('settingRailBtnRescan'),
      addons_launcher: $('settingRailBtnAddonsLauncher'),
      theme: $('settingRailBtnTheme'),
      view: $('settingRailBtnView'),
      sort: $('settingRailBtnSort'),
      sidebar: $('settingRailBtnSidebar'),
    };
    Object.entries(map).forEach(([k, el]) => {
      if (el) el.checked = (opts[k] !== false);
    });
  }

  // 레거시 하위 호환 래퍼
  function getRailLowerButtonSettings() { return getRailButtonSettings(); }
  function setRailLowerButtonSetting(opt, val) { return setRailButtonSetting(opt, val); }
  function applyRailLowerButtons() { return applyRailButtons(); }
  global.getRailButtonSettings = getRailButtonSettings;
  global.setRailButtonSetting = setRailButtonSetting;
  global.resetRailButtonSettings = resetRailButtonSettings;
  global.applyRailButtons = applyRailButtons;
  global.syncSettingsRailButtonsUI = syncSettingsRailButtonsUI;
  global.applyRailLowerButtons = applyRailButtons;

  function railSorted(list) {
    const saved = savedRailOrder();
    const pos = a => { const i = saved.indexOf(railKey(a)); return i < 0 ? Number.MAX_SAFE_INTEGER : i; };
    const byInstall = (a, b) => (a.installed_at || '').localeCompare(b.installed_at || '') || a.name.localeCompare(b.name, 'ko');
    return list.slice().sort((a, b) => (pos(a) - pos(b)) || byInstall(a, b));
  }

  /** 끌기를 마친 뒤: 보이는 순서(켜진 것)를, 꺼 둔 것의 자리는 그대로 둔 채 끼워 넣어 저장한다 */
  function saveRailOrder(visibleIds) {
    const all = railSorted(addons.filter(a => a.installed && a.entries && a.entries.right_rail));
    const vis = new Set(visibleIds);
    let k = 0;
    const merged = all.map(a => {
      if (!vis.has(a.id)) return railKey(a);
      const b = find(visibleIds[k++]);
      return b ? railKey(b) : railKey(a);
    });
    try { localStorage.setItem(RAIL_KEY, JSON.stringify(merged)); } catch (e) { /* 이번에만 */ }
  }

  function renderEntries() {
    if (railDrag && railDrag.on) return;   // 끄는 도중엔 다시 그리지 않는다 — 끝나면 endRailDrag 가 그린다
    const on = addons.filter(a => a.active);
    const rail = railSorted(on.filter(a => a.entries && a.entries.right_rail && isPinned(a.id)));
    const menu = railSorted(on.filter(a => a.entries && a.entries.context_menu));
    const multiMenu = menu.filter(a => !!(a.entries.context_menu && a.entries.context_menu.multi_select));
    const railBtn = (a, pos) => `<button type="button" class="btn-sidebar-right-action btn-addon-action-entry" data-addon-launch="${esc(a.id)}"
        data-tooltip="${esc(a.entries.right_rail.label)}"${pos} aria-label="${esc(a.entries.right_rail.label)}">${iconHtml(a.entries.right_rail.icon, 16)}</button>`;
    const menuBtn = (a) => `<button type="button" class="context-menu-item btn-addon-menu-entry" data-action="addon" data-addon-launch="${esc(a.id)}">
        ${iconHtml(a.entries.context_menu.icon, 13)}<span class="context-item-label">${esc(a.entries.context_menu.label)}</span></button>`;
    const group = $('sidebarRightAddonsRailGroup');
    if (group) { group.innerHTML = rail.map(a => railBtn(a, ' data-tooltip-pos="left"')).join(''); group.hidden = !rail.length; }
    // [v0.10.94] 그룹을 채운 뒤 구분선을 다시 판정한다 (hidden/display 동시 제어).
    syncAddonsDivider();
    const head = $('sidebarRightHeaderAddons');
    if (head) head.innerHTML = rail.map(a => railBtn(a, '')).join('');
    const ctx = $('contextMenuAddonItems');
    const ctxWrap = $('contextMenuAddonWrap');
    const ctxDiv = $('contextMenuAddonDivider');
    if (ctx) ctx.innerHTML = menu.map(menuBtn).join('');
    if (ctxWrap) ctxWrap.style.display = menu.length ? '' : 'none';
    if (ctxDiv) ctxDiv.style.display = menu.length ? '' : 'none';
    const multiCtx = $('contextMenuMultiAddonItems');
    const multiCtxWrap = $('contextMenuMultiAddonWrap');
    const multiCtxDiv = $('contextMenuMultiAddonDivider');
    if (multiCtx) multiCtx.innerHTML = multiMenu.map(menuBtn).join('');
    if (multiCtxWrap) multiCtxWrap.style.display = multiMenu.length ? '' : 'none';
    if (multiCtxDiv) multiCtxDiv.style.display = multiMenu.length ? '' : 'none';
    syncOverlays();
    applyThemeIcons();
  }

  // ── 레일 아이콘 끌어 옮기기 및 수거 (v0.10.42, v0.10.57) ─────────────────────
  // 짧게 누르면 실행, 5px 넘게 끌면 순서 바꾸기. 상단 [추가 기능 모음] 버튼에 드롭하면 고정 해제.
  // Esc 는 취소. 끄는 동안은 툴팁을 숨긴다(html[data-addon-rail-drag]).
  const DRAG_START_PX = 5;
  const SLIDE_MS = 180;
  let railDrag = null;
  let suppressRailClick = false;
  let addonCollectTipEl = null;

  function showAddonCollectTip(text, anchorEl, axis) {
    if (!addonCollectTipEl) {
      addonCollectTipEl = document.createElement('div');
      addonCollectTipEl.className = 'nav-uncategorized-drop-tip';
      document.body.appendChild(addonCollectTipEl);
    }
    addonCollectTipEl.textContent = text;
    if (anchorEl) {
      const r = anchorEl.getBoundingClientRect();
      if (axis === 'y') {
        addonCollectTipEl.style.top = `${r.top + r.height / 2}px`;
        addonCollectTipEl.style.right = `${window.innerWidth - r.left + 10}px`;
        addonCollectTipEl.style.left = 'auto';
        addonCollectTipEl.style.transform = 'translateY(-50%)';
      } else {
        addonCollectTipEl.style.top = `${r.bottom + 8}px`;
        addonCollectTipEl.style.left = `${r.left + r.width / 2}px`;
        addonCollectTipEl.style.right = 'auto';
        addonCollectTipEl.style.transform = 'translateX(-50%)';
      }
    }
    addonCollectTipEl.classList.add('visible');
  }

  function hideAddonCollectTip() {
    if (addonCollectTipEl) addonCollectTipEl.classList.remove('visible');
  }

  const reducedMotion = () => !!(global.matchMedia && global.matchMedia('(prefers-reduced-motion: reduce)').matches);
  function translateOf(el) {
    const t = getComputedStyle(el).transform;
    if (!t || t === 'none') return { x: 0, y: 0 };
    try { const m = new DOMMatrixReadOnly(t); return { x: m.m41, y: m.m42 }; } catch (e) { return { x: 0, y: 0 }; }
  }
  /** 화면에서 움직이는 중이어도 '자리'(변형 전 위치)의 가운데 */
  function slotCenter(el, axis) {
    const r = el.getBoundingClientRect();
    const t = translateOf(el);
    return axis === 'y' ? r.top - t.y + r.height / 2 : r.left - t.x + r.width / 2;
  }
  function railItems(el) { return Array.from(el.querySelectorAll('[data-addon-launch]')); }

  function startRailDrag(d) {
    d.on = true;
    d.orig = railItems(d.el).map(b => b.dataset.addonLaunch);
    d.grab = (d.axis === 'y' ? d.y0 : d.x0) - slotCenter(d.btn, d.axis);
    d.btn.classList.add('is-rail-dragging');
    d.btn.style.opacity = '0.2';
    d.btn.style.transition = 'none';

    // body 에 플로팅 복제 엘리먼트 생성 (overflow clipping 방어: 구분선 너머 상단 모음 버튼까지 자유롭게 비행)
    const r = d.btn.getBoundingClientRect();
    d.grabX = d.x0 - r.left;
    d.grabY = d.y0 - r.top;
    const ghost = document.createElement('div');
    ghost.className = 'rail-drag-floating-ghost';
    ghost.style.setProperty('position', 'fixed', 'important');
    ghost.style.width = `${r.width}px`;
    ghost.style.height = `${r.height}px`;
    ghost.style.left = `${r.left}px`;
    ghost.style.top = `${r.top}px`;
    ghost.innerHTML = d.btn.innerHTML;
    document.body.appendChild(ghost);
    d.ghost = ghost;

    d.collectorBtn = d.axis === 'y' ? $('btnRightRailAddonsLauncher') : $('btnRightFullAddonsLauncher');
    d.overCollector = false;
    document.documentElement.setAttribute('data-addon-rail-drag', '1');
    const tip = document.querySelector('.pd-tooltip');
    if (tip) tip.classList.remove('active');
  }

  function moveRailDrag(e) {
    const d = railDrag;
    if (!d) return;
    if (!d.on) {
      if (Math.hypot(e.clientX - d.x0, e.clientY - d.y0) < DRAG_START_PX) return;
      startRailDrag(d);
    }
    e.preventDefault();

    // 1. 플로팅 고스트를 마우스 위치로 부드럽게 이동 (구분선 너머 상단 모음 버튼까지 자유롭게 비행)
    if (d.ghost) {
      d.ghost.style.left = `${e.clientX - d.grabX}px`;
      d.ghost.style.top = `${e.clientY - d.grabY}px`;
    }

    // 2. 상단 [추가 기능 모음] 버튼 위로 드래그했는지 검사 (미분류 경고 앰버 톤앤매너 계승)
    if (d.collectorBtn) {
      const cr = d.collectorBtn.getBoundingClientRect();
      const over = (e.clientX >= cr.left - 20 && e.clientX <= cr.right + 20 &&
                    e.clientY >= cr.top - 15 && e.clientY <= cr.bottom + 15);
      if (over !== d.overCollector) {
        d.overCollector = !!over;
        d.collectorBtn.classList.toggle('drag-over-warning', !!over);
        if (over) {
          showAddonCollectTip('여기에 놓으면 사이드바에서 고정 해제', d.collectorBtn, d.axis);
        } else {
          hideAddonCollectTip();
        }
      }
    }

    // 3. 레일 내 슬롯 자리 FLIP 순서 변경
    const p = d.axis === 'y' ? e.clientY : e.clientX;
    const items = railItems(d.el);
    const others = items.filter(b => b !== d.btn);
    let idx = 0;
    others.forEach(b => { if (p - d.grab > slotCenter(b, d.axis)) idx++; });
    if (items.indexOf(d.btn) !== idx && others.length > 0) {
      // FLIP: 옆 아이콘들의 지금 모습 → 자리 바꾸기 → 원래 모습에서 새 자리로 미끄러지게
      const first = new Map(others.map(b => [b, b.getBoundingClientRect()]));
      const ref = others[idx] || null;
      if (ref) d.el.insertBefore(d.btn, ref); else d.el.appendChild(d.btn);
      if (!reducedMotion()) {
        others.forEach(b => {
          b.style.transition = 'none';
          b.style.transform = '';
          const last = b.getBoundingClientRect();
          const f = first.get(b);
          if (f) {
            const dx = f.left - last.left;
            const dy = f.top - last.top;
            if (dx || dy) {
              b.style.transform = `translate(${dx}px, ${dy}px)`;
              void b.offsetWidth;
              b.style.transition = `transform ${SLIDE_MS}ms cubic-bezier(0.4, 0, 0.2, 1)`;
              b.style.transform = '';
            }
          }
        });
      }
    }
  }

  function endRailDrag(cancel) {
    const d = railDrag;
    railDrag = null;
    global.removeEventListener('pointermove', moveRailDrag);
    global.removeEventListener('pointerup', onRailUp);
    global.removeEventListener('pointercancel', onRailCancel);
    global.removeEventListener('keydown', onRailKey, true);
    if (!d || !d.on) return;
    suppressRailClick = true;   // 끌기 끝에 따라오는 click 은 실행하지 않는다
    setTimeout(() => { suppressRailClick = false; }, 0);
    document.documentElement.removeAttribute('data-addon-rail-drag');

    if (d.collectorBtn) d.collectorBtn.classList.remove('drag-over-warning');
    hideAddonCollectTip();

    // 플로팅 고스트 정리
    if (d.ghost) {
      d.ghost.remove();
      d.ghost = null;
    }
    d.btn.style.opacity = '';
    d.btn.classList.remove('is-rail-dragging');

    if (cancel) { renderEntries(); return; }

    // [추가 기능 모음] 버튼 위에서 드롭된 경우: 고정 해제 처리
    if (d.overCollector) {
      const aid = d.btn.dataset.addonLaunch;
      setPinned(aid, false);
      return;
    }

    const ids = railItems(d.el).map(b => b.dataset.addonLaunch);
    if (ids.join('|') !== d.orig.join('|')) saveRailOrder(ids);
    renderEntries();
  }
  function onRailUp() { endRailDrag(false); }
  function onRailCancel() { endRailDrag(true); }
  function onRailKey(e) {
    if (e.key !== 'Escape' || !railDrag || !railDrag.on) return;
    e.preventDefault();
    e.stopPropagation();
    endRailDrag(true);
  }

  // ── 추가 기능 모음 런처 팝오버 및 팝오버 드래그 고정 (v0.10.57) ──────────────
  let launcherPopoverOpen = false;
  let activeLauncherTrigger = null;

  function renderLauncherPopover() {
    const pop = $('addonLauncherPopover');
    const gridEl = $('addonLauncherGrid');
    if (!pop || !gridEl) return;
    const activeAddons = addons.filter(a => a.active);
    if (!activeAddons.length) {
      gridEl.innerHTML = '<div class="addon-launcher-empty">활성화된 애드온이 없습니다.</div>';
      return;
    }
    gridEl.innerHTML = activeAddons.map(a => {
      const hasRail = !!(a.entries && a.entries.right_rail);
      const pinned = hasRail && isPinned(a.id);
      const icon = (a.entries && a.entries.right_rail && a.entries.right_rail.icon) || a.icon;
      return `<button type="button" class="addon-grid-tile ${pinned ? 'is-pinned' : ''}" data-addon-tile-id="${esc(a.id)}" data-has-rail="${hasRail ? '1' : '0'}" data-tooltip="${esc(a.name)}" data-tooltip-pos="top" aria-label="${esc(a.name)}">
        ${iconHtml(icon, 16)}
      </button>`;
    }).join('');
    applyThemeIcons();
  }

  function openLauncherPopover(triggerBtn) {
    const pop = $('addonLauncherPopover');
    const btn = triggerBtn || $('btnRightRailAddonsLauncher');
    if (!pop || !btn) return;
    activeLauncherTrigger = btn;
    if (global.ContextMenu && typeof global.ContextMenu.closeAll === 'function') {
      global.ContextMenu.closeAll();
    } else {
      closeRailContextMenu();
    }
    renderLauncherPopover();
    pop.style.display = 'block';
    launcherPopoverOpen = true;

    const r = btn.getBoundingClientRect();
    const popW = pop.offsetWidth || 170;
    const popH = pop.offsetHeight || 90;

    // 트리거가 확장 바 헤더에 있는 경우: 버튼 아래에 정렬
    if (btn.id === 'btnRightFullAddonsLauncher') {
      const top = Math.min(window.innerHeight - popH - 10, r.bottom + 6);
      const left = Math.max(10, Math.min(window.innerWidth - popW - 10, r.left + r.width / 2 - popW / 2));
      pop.style.top = `${top}px`;
      pop.style.left = `${left}px`;
      pop.style.right = 'auto';
    } else {
      // 트리거가 미니 레일에 있는 경우: 버튼 왼쪽에 정렬
      const top = Math.max(10, Math.min(window.innerHeight - popH - 10, r.top));
      const right = window.innerWidth - r.left + 8;
      pop.style.top = `${top}px`;
      pop.style.right = `${right}px`;
      pop.style.left = 'auto';
    }
    btn.classList.add('active');
  }

  function closeLauncherPopover() {
    const pop = $('addonLauncherPopover');
    if (pop) pop.style.display = 'none';
    if (activeLauncherTrigger) {
      activeLauncherTrigger.classList.remove('active');
      activeLauncherTrigger = null;
    }
    $('btnRightRailAddonsLauncher')?.classList.remove('active');
    $('btnRightFullAddonsLauncher')?.classList.remove('active');
    launcherPopoverOpen = false;
  }

  function toggleLauncherPopover(triggerBtn) {
    if (launcherPopoverOpen && activeLauncherTrigger === triggerBtn) {
      closeLauncherPopover();
    } else {
      openLauncherPopover(triggerBtn);
    }
  }

  // ── 우측 사이드바 우클릭 컨텍스트 메뉴 (v0.10.57) ────────────────────────────
  let rightRailCtxOpen = false;
  let activeCtxTargetAddonId = null;

  function updateRailContextMenu(targetAddonId = activeCtxTargetAddonId) {
    const menu = $('rightRailContextMenu');
    if (!menu) return;
    const header = $('rightRailCtxHeader');
    const grp = $('rightRailCtxAddonsGroup');
    const divider = $('rightRailCtxDivider');
    const topDivider = $('rightRailCtxTopDivider');
    const barGrp = $('rightRailCtxBarGroup');
    const opts = getRailButtonSettings();

    activeCtxTargetAddonId = targetAddonId || null;

    if (activeCtxTargetAddonId) {
      // 1. 단일 애드온 우클릭 모드: [고정 해제], [애드온 설정], [애드온 설명 보기] 제공
      const a = find(activeCtxTargetAddonId);
      const hasSettings = !!(a && a.installed && a.has_settings);
      if (header) header.textContent = a ? a.name : '애드온';
      if (topDivider) topDivider.style.display = '';
      if (grp) {
        grp.style.display = '';
        grp.innerHTML = `
          <button type="button" class="context-menu-item" data-action="unpin-addon" data-addon-id="${esc(activeCtxTargetAddonId)}">
            ${lucideIcon('pin', 'width="13" height="13" style="color: var(--text-muted); opacity: 0.6;"')}
            <span class="context-item-label">사이드바에서 고정 해제</span>
          </button>
          ${hasSettings ? `
          <button type="button" class="context-menu-item" data-action="addon-settings" data-addon-id="${esc(activeCtxTargetAddonId)}">
            ${lucideIcon('bolt', 'width="13" height="13" style="color: var(--text-muted); opacity: 0.6;"')}
            <span class="context-item-label">애드온 설정</span>
          </button>` : ''}
          <button type="button" class="context-menu-item" data-action="addon-info" data-addon-id="${esc(activeCtxTargetAddonId)}">
            ${lucideIcon('info', 'width="13" height="13" style="color: var(--text-muted); opacity: 0.6;"')}
            <span class="context-item-label">애드온 설명 보기</span>
          </button>
        `;
      }
      if (divider) divider.style.display = 'none';
      if (barGrp) barGrp.style.display = 'none';
    } else {
      // 2. 사이드바 빈 공간 우클릭 모드: 추가 기능 리스팅은 제거하고 바 상단 2종 / 하단 4종 토글 표출
      if (header) header.textContent = '사이드바 버튼 고정';
      if (topDivider) topDivider.style.display = '';
      if (grp) {
        grp.innerHTML = '';
        grp.style.display = 'none';
      }
      if (divider) divider.style.display = 'none';
      if (barGrp) {
        barGrp.style.display = '';
        const checkMap = {
          add_file: 'railCheckAddFile',
          receive_qr: 'railCheckReceiveQr',
          rescan: 'railCheckRescan',
          addons_launcher: 'railCheckAddonsLauncher',
          theme: 'railCheckTheme',
          view: 'railCheckView',
          sort: 'railCheckSort',
          sidebar: 'railCheckSidebar',
        };
        Object.entries(checkMap).forEach(([k, cid]) => {
          const check = $(cid);
          if (check) check.classList.toggle('is-active', opts[k] !== false);
        });
        const railAddons = addons.filter(a => a.active && a.entries && a.entries.right_rail);
        const unpinned = getUnpinnedSet();
        const anyUnpinned = railAddons.some(a => unpinned.has(a.id));
        const anyPinned = railAddons.some(a => !unpinned.has(a.id));
        const pinAllBtn = $('btnRailPinAllAddons');
        const unpinAllBtn = $('btnRailUnpinAllAddons');
        if (pinAllBtn) pinAllBtn.disabled = !railAddons.length || !anyUnpinned;
        if (unpinAllBtn) unpinAllBtn.disabled = !railAddons.length || !anyPinned;
      }
    }
    if (global.lucide && typeof global.lucide.createIcons === 'function') {
      global.lucide.createIcons({ root: menu });
    }
  }

  function openRailContextMenu(e, targetAddonId) {
    const menu = $('rightRailContextMenu');
    if (!menu) return;
    closeLauncherPopover();
    updateRailContextMenu(targetAddonId);
    const resolvedAddonId = activeCtxTargetAddonId;
    const opened = (global.ContextMenu && typeof global.ContextMenu.open === 'function')
      ? global.ContextMenu.open(menu, {
        x: e.clientX,
        y: e.clientY,
        placement: 'cursor',
        closeOnScroll: false,
        onClose: () => {
          rightRailCtxOpen = false;
          activeCtxTargetAddonId = null;
        },
      })
      : false;
    if (opened) {
      rightRailCtxOpen = true;
      activeCtxTargetAddonId = resolvedAddonId;
    }
  }

  function closeRailContextMenu() {
    const menu = $('rightRailContextMenu');
    if (global.ContextMenu && typeof global.ContextMenu.close === 'function') {
      global.ContextMenu.close(menu);
    } else if (menu) {
      menu.hidden = true;
      menu.style.display = '';
    }
    rightRailCtxOpen = false;
    activeCtxTargetAddonId = null;
  }

  function bindEntriesOnce() {
    // 1. 미니 레일 및 확장 사이드바 머리 드래그 앤 순서 정렬 바인딩
    [[$('sidebarRightAddonsRailGroup'), 'y'], [$('sidebarRightHeaderAddons'), 'x']].forEach(([el, axis]) => {
      if (!el || el.dataset.addonEntryBound === '1') return;
      el.dataset.addonEntryBound = '1';
      el.addEventListener('click', (e) => {
        const btn = e.target.closest('[data-addon-launch]');
        if (!btn) return;
        if (suppressRailClick) { e.preventDefault(); e.stopPropagation(); return; }
        const aid = btn.dataset.addonLaunch;
        if (panel && panel.kind === 'work' && panel.id === aid) {
          if (stage() === 1) {
            closePanel();
            return;
          }
          setStage(1);
          paintPanel();
          return;
        }
        const launchCtx = { source: 'right_rail' };
        if (typeof state !== 'undefined' && state.currentView === 'reader' && typeof global.getCurrentReaderPaper === 'function') {
          const rp = global.getCurrentReaderPaper();
          if (rp && rp.id) {
            launchCtx.paperIds = [rp.id];
            launchCtx.paper = rp;
            launchCtx.page = (typeof global.getCurrentReaderPage === 'function') ? global.getCurrentReaderPage() : (rp.last_read_page || 1);
          }
        }
        launch(aid, launchCtx);
      });
      el.addEventListener('pointerdown', (e) => {
        if (e.button !== 0 || railDrag) return;
        const btn = e.target.closest('[data-addon-launch]');
        // 1개만 있어도 상단 모음 버튼으로 끌어 고정 해제할 수 있도록 허용
        if (!btn || !el.contains(btn)) return;
        railDrag = { el, axis, btn, x0: e.clientX, y0: e.clientY, on: false };
        global.addEventListener('pointermove', moveRailDrag, { passive: false });
        global.addEventListener('pointerup', onRailUp);
        global.addEventListener('pointercancel', onRailCancel);
        global.addEventListener('keydown', onRailKey, true);
      });
    });

    // 2. 상단 [추가 기능 모음] 버튼 바인딩 (미니 레일 + 확장 바 공통)
    [$('btnRightRailAddonsLauncher'), $('btnRightFullAddonsLauncher')].forEach(btn => {
      if (!btn || btn.dataset.bound === '1') return;
      btn.dataset.bound = '1';
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        toggleLauncherPopover(btn);
      });
    });

    // 3. 추가 기능 런처 팝오버 내부 바인딩 (NxN 그리드)
    const pop = $('addonLauncherPopover');
    if (pop && !pop.dataset.bound) {
      pop.dataset.bound = '1';

      // 좌클릭: 즉시 실행
      pop.addEventListener('click', (e) => {
        const tile = e.target.closest('.addon-grid-tile');
        if (!tile) return;
        const aid = tile.dataset.addonTileId;
        if (aid) {
          closeLauncherPopover();
          if (panel && panel.kind === 'work' && panel.id === aid) {
            if (stage() === 1) {
              closePanel();
              return;
            }
            setStage(1);
            paintPanel();
            return;
          }
          launch(aid, { source: 'launcher' });
        }
      });

      // 우클릭: 사이드바 핀 토글
      pop.addEventListener('contextmenu', (e) => {
        const tile = e.target.closest('.addon-grid-tile');
        if (!tile) return;
        e.preventDefault();
        e.stopPropagation();
        const aid = tile.dataset.addonTileId;
        if (!aid) return;
        setPinned(aid, !isPinned(aid));
      });

      // 포인터 드래그 -> 우측 사이드바에 드롭하여 원하는 위치에 고정/배치
      pop.addEventListener('pointerdown', (e) => {
        if (e.button !== 0) return;
        const tile = e.target.closest('.addon-grid-tile');
        if (!tile) return;
        const aid = tile.dataset.addonTileId;
        if (!aid) return;
        const a = find(aid);
        if (!a || !a.entries || !a.entries.right_rail) return;

        let dragging = false;
        let ghostEl = null;
        let placeholderBtn = null;
        const x0 = e.clientX, y0 = e.clientY;

        // 타깃 레일 판별 (미니 레일 vs 확장 바)
        const isFull = (document.getElementById('appSidebarRight')?.dataset.rightSidebarStage === '1');
        const railEl = isFull ? $('sidebarRightHeaderAddons') : $('sidebarRightAddonsRailGroup');
        const railAxis = isFull ? 'x' : 'y';
        const divider = $('sidebarRightAddonsDivider');

        const onMove = (ev) => {
          if (!dragging) {
            if (Math.hypot(ev.clientX - x0, ev.clientY - y0) < DRAG_START_PX) return;
            dragging = true;
            closeLauncherPopover(); // 레일 조망을 위해 팝오버 닫기

            // 플로팅 고스트 생성
            ghostEl = document.createElement('div');
            ghostEl.className = 'rail-drag-floating-ghost';
            ghostEl.style.setProperty('position', 'fixed', 'important');
            ghostEl.style.width = '36px';
            ghostEl.style.height = '36px';
            ghostEl.innerHTML = iconHtml(a.entries.right_rail.icon, 16);
            document.body.appendChild(ghostEl);
          }

          if (ghostEl) {
            ghostEl.style.left = `${ev.clientX - 18}px`;
            ghostEl.style.top = `${ev.clientY - 18}px`;
          }

          // 레일 영역 근처인지 검사
          const rightSidebar = $('appSidebarRight');
          if (!rightSidebar || !railEl) return;
          const sr = rightSidebar.getBoundingClientRect();
          const inSidebar = (ev.clientX >= sr.left - 25 && ev.clientX <= sr.right + 25 &&
                             ev.clientY >= sr.top - 20 && ev.clientY <= sr.bottom + 20);

          if (inSidebar) {
            // 플레이스홀더가 없으면 삽입
            if (!placeholderBtn) {
              placeholderBtn = document.createElement('button');
              placeholderBtn.type = 'button';
              placeholderBtn.className = 'btn-sidebar-right-action btn-addon-action-entry is-drag-placeholder';
              placeholderBtn.style.opacity = '0.38';
              placeholderBtn.style.border = '1.5px dashed var(--accent-blue)';
              placeholderBtn.style.pointerEvents = 'none';
              placeholderBtn.innerHTML = iconHtml(a.entries.right_rail.icon, 16);
              railEl.appendChild(placeholderBtn);
              railEl.hidden = false;
              if (divider) divider.hidden = false;
            }

            // FLIP: 마우스 위치에 따른 실시간 삽입 슬롯 계산
            const others = railItems(railEl).filter(b => b !== placeholderBtn);
            const p = railAxis === 'y' ? ev.clientY : ev.clientX;
            let idx = 0;
            others.forEach(b => {
              const r = b.getBoundingClientRect();
              const center = railAxis === 'y' ? r.top + r.height / 2 : r.left + r.width / 2;
              if (p > center) idx++;
            });

            const ref = others[idx] || null;
            if (placeholderBtn.nextSibling !== ref) {
              const first = new Map(others.map(b => [b, b.getBoundingClientRect()]));
              if (ref) railEl.insertBefore(placeholderBtn, ref);
              else railEl.appendChild(placeholderBtn);

              if (!reducedMotion()) {
                others.forEach(b => {
                  b.style.transition = 'none';
                  b.style.transform = '';
                  const last = b.getBoundingClientRect();
                  const f = first.get(b);
                  if (f) {
                    const dx = f.left - last.left;
                    const dy = f.top - last.top;
                    if (dx || dy) {
                      b.style.transform = `translate(${dx}px, ${dy}px)`;
                      void b.offsetWidth;
                      b.style.transition = `transform ${SLIDE_MS}ms cubic-bezier(0.4, 0, 0.2, 1)`;
                      b.style.transform = '';
                    }
                  }
                });
              }
            }
          } else {
            // 사이드바 바깥으로 나가면 플레이스홀더 제거
            if (placeholderBtn) {
              placeholderBtn.remove();
              placeholderBtn = null;
              renderEntries();
            }
          }
        };

        const cleanupDrag = (commit) => {
          global.removeEventListener('pointermove', onMove);
          global.removeEventListener('pointerup', onUp);
          global.removeEventListener('pointercancel', onCancel);
          global.removeEventListener('blur', onCancel);

          if (ghostEl) {
            ghostEl.remove();
            ghostEl = null;
          }

          if (dragging) {
            dragging = false;
            if (commit && placeholderBtn && placeholderBtn.parentNode) {
              // 플레이스홀더가 있는 바로 그 위치에 아이콘 삽입!
              const currentIds = Array.from(railEl.children)
                .map(b => b === placeholderBtn ? aid : b.dataset.addonLaunch)
                .filter(Boolean);

              placeholderBtn.remove();
              placeholderBtn = null;

              setPinned(aid, true, true);
              saveRailOrder(currentIds);
              renderEntries();
              renderLauncherPopover();
              updateRailContextMenu();
            } else {
              if (placeholderBtn) {
                placeholderBtn.remove();
                placeholderBtn = null;
              }
              renderEntries();
            }
          }
        };

        const onUp = () => cleanupDrag(true);
        const onCancel = () => cleanupDrag(false);

        global.addEventListener('pointermove', onMove);
        global.addEventListener('pointerup', onUp);
        global.addEventListener('pointercancel', onCancel);
        global.addEventListener('blur', onCancel);
      });
    }

    // 4. 우측 사이드바 레일·헤더 우클릭 컨텍스트 메뉴 바인딩
    // 확장 본문(#sidebarRightContent, #sidebarRightReaderSlot, #sidebarRightFooter)은 자체 편집 메뉴·애드온 핸들러에 양보한다.
    const rightSidebar = $('appSidebarRight');
    const rightHeader = $('sidebarRightHeader');
    const handleRightRailContextMenu = (e) => {
      if (e.target.closest('input, textarea, select, [contenteditable="true"], [contenteditable=""]')) return;
      const inRailOrHeader = Boolean(e.target.closest('#sidebarRightMiniInner, #sidebarRightHeader'));
      if (!inRailOrHeader) return;

      // 브라우저 기본 우클릭 차단 및 커스텀 메뉴 단독 표출
      e.preventDefault();
      e.stopPropagation();

      // 애드온 아이콘 우클릭 시 vs 레일/헤더 빈 공간 우클릭 시
      const btn = e.target.closest('[data-addon-launch]');
      if (btn && ($('sidebarRightAddonsRailGroup')?.contains(btn) || $('sidebarRightHeaderAddons')?.contains(btn))) {
        openRailContextMenu(e, btn.dataset.addonLaunch);
      } else {
        openRailContextMenu(e, null);
      }
    };
    if (rightSidebar && !rightSidebar.dataset.railCtxBound) {
      rightSidebar.dataset.railCtxBound = '1';
      rightSidebar.addEventListener('contextmenu', handleRightRailContextMenu);
    }
    if (rightHeader && !rightHeader.dataset.railCtxBound) {
      rightHeader.dataset.railCtxBound = '1';
      rightHeader.addEventListener('contextmenu', handleRightRailContextMenu);
    }

    // 5. 컨텍스트 메뉴 내부 클릭 바인딩
    const ctxMenu = $('rightRailContextMenu');
    if (ctxMenu && !ctxMenu.dataset.bound) {
      ctxMenu.dataset.bound = '1';
      ctxMenu.addEventListener('click', (e) => {
        const item = e.target.closest('[data-action]');
        if (!item) return;
        const act = item.dataset.action;
        if (act === 'unpin-addon') {
          const aid = item.dataset.addonId;
          if (aid) setPinned(aid, false);
          closeRailContextMenu();
        } else if (act === 'manage-addons' || act === 'addon-settings') {
          const aid = item.dataset.addonId;
          closeRailContextMenu();
          if (aid) openSettings(aid);
          else if (typeof global.openAddonsView === 'function') global.openAddonsView();
        } else if (act === 'addon-info') {
          const aid = item.dataset.addonId;
          closeRailContextMenu();
          if (aid) openInfo(aid);
        } else if (act === 'toggle-pin') {
          const aid = item.dataset.addonId;
          if (aid) setPinned(aid, !isPinned(aid));
        } else if (act === 'pin-all-addons' || act === 'unpin-all-addons') {
          if (item.disabled) return;
          const set = getUnpinnedSet();
          const wantPin = (act === 'pin-all-addons');
          addons.filter(a => a.active && a.entries && a.entries.right_rail).forEach(a => {
            if (wantPin) set.delete(a.id);
            else set.add(a.id);
          });
          saveUnpinnedSet(set);
          renderEntries();
          renderLauncherPopover();
          updateRailContextMenu();
        } else if (act === 'toggle-rail-opt') {
          const opt = item.dataset.opt;
          if (opt) {
            const cur = getRailButtonSettings();
            setRailButtonSetting(opt, !cur[opt]);
          }
        }
      });
    }

    // 6. 전역 클릭 및 키보드 바인딩 (런처 팝오버 닫기; 컨텍스트 메뉴는 ContextMenu 매니저가 통합 관리)
    if (global.ContextMenu && typeof global.ContextMenu.registerPopoverCloser === 'function') {
      global.ContextMenu.registerPopoverCloser(closeLauncherPopover);
    }

    global.addEventListener('pointerdown', (e) => {
      if (launcherPopoverOpen) {
        const popEl = $('addonLauncherPopover');
        const isTrigger = activeLauncherTrigger && activeLauncherTrigger.contains(e.target);
        if (popEl && !popEl.contains(e.target) && !isTrigger) {
          closeLauncherPopover();
        }
      }
    });

    global.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && launcherPopoverOpen) {
        closeLauncherPopover();
      }
    });

    // 7. 사이드바 기본 버튼 초기화 적용
    applyRailButtons();
    syncSettingsRailButtonsUI();

    // 8. 설정 화면 '오른쪽 사이드바 버튼 고정' 토글 바인딩 (v0.10.65)
    ['settingRailPinnedTopGroup', 'settingRailPinnedBottomGroup'].forEach(groupId => {
      const grpEl = $(groupId);
      if (grpEl && !grpEl.dataset.bound) {
        grpEl.dataset.bound = '1';
        grpEl.addEventListener('change', (e) => {
          const target = e.target.closest('input[data-rail-btn]');
          if (!target) return;
          const opt = target.dataset.railBtn;
          if (opt) {
            setRailButtonSetting(opt, target.checked);
          }
        });
      }
    });
  }

  // ── 새 버전 알림 (v0.10.39: 업데이트는 직접 누른다 — 나왔다는 것만 브라우저마다 버전마다 한 번) ─────
  function notifyUpdates() {
    addons.filter(a => a.installed && a.update_available && a.latest_version).forEach(a => {
      const key = `pd_addon_new_seen:${a.id}`;
      let seen = null;
      try { seen = localStorage.getItem(key); } catch (e) { return; }
      if (seen === a.latest_version) return;
      try { localStorage.setItem(key, a.latest_version); } catch (e) { /* 다음에 또 알릴 수 있다 */ }
      showToast(`애드온 새 버전: ${a.name} (v${a.latest_version})`, 'info', 8000, {
        label: '보기',
        onClick: () => {
          if (!onView() && typeof global.openAddonsView === 'function') global.openAddonsView();
          setTab('browse');
          openInfo(a.id, 'changelog');
        },
      });
    });
  }

  /** 서버를 다시 시작한다 — 설정 화면의 [애플리케이션 재시작]과 같은 처리(다시 연결되면 새로 고침) */
  async function restartApp() {
    const btn = $('btnRestartServerWeb');
    if (btn) { btn.click(); return; }
    try {
      const res = await req('/api/system/restart', { method: 'POST' });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      showToast('서버 재시작 중 (잠시 후 새로고침)', 'info', 8000);
    } catch (e) {
      showToast(`재시작 실패`, 'error');
    }
  }

  /**
   * [새로고침] (탭 줄, v0.10.41): 서버가 ① GitHub 릴리즈(새 버전) ② 추가 기능 폴더(새로 놓인 것·바뀐 명세)
   * ③ 켜진 것마다 상태 검사(설정 필요 → 사용 가능 등)를 다시 읽는다. 화면은 화면 파일·입구·정보 창을 다시 붙인다.
   */
  let refreshing = false;
  async function refreshCatalog(btn) {
    if (refreshing) return;
    refreshing = true;
    if (btn) { btn.disabled = true; const ic = btn.querySelector('svg'); if (ic) ic.classList.add('spin'); }
    dismissedCatalogKey = '';
    const before = new Map(addons.map(a => [a.id, a]));
    try {
      const res = await req('/api/addons/refresh-catalog', { method: 'POST' });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      addons = data.addons || addons;
      catalog = data.catalog || catalog;
      if (Array.isArray(data.categories) && data.categories.length) categories = data.categories;
      const parts = [];
      const added = addons.filter(a => !before.has(a.id)).length;
      if (added) parts.push(`새 애드온 ${added}개`);
      const updatable = addons.filter(a => a.update_available);
      const ups = updatable.length;
      if (ups) parts.push(`업데이트할 수 있는 것 ${ups}개`);
      const changed = addons.filter(a => {
        const p = before.get(a.id);
        return p && a.active && (p.status || {}).state !== (a.status || {}).state;
      }).length;
      if (changed) parts.push(`상태가 바뀐 것 ${changed}개`);
      if (catalog.error) showToast('새 버전 확인 실패', 'warning');
      else if (Array.isArray(catalog.repo_errors) && catalog.repo_errors.length > 0) showToast('일부 애드온 저장소 연결 실패', 'warning');
      else if (ups === 1) {
        const u = updatable[0];
        const verSuffix = u.latest_version ? ` (v${u.latest_version})` : '';
        showToast(`업데이트 가능: ${u.name || u.id}${verSuffix}`, 'info', 6000);
      } else if (ups > 1) {
        const names = updatable.map(a => a.name || a.id).join(', ');
        showToast(`업데이트 가능 (${ups}개): ${names}`, 'info', 6000);
      } else {
        showToast('모든 애드온 최신 상태', 'success');
      }
    } catch (e) {
      showToast(`새로고침 실패`, 'error');
    }
    await refresh(true);
    refreshing = false;
    if (btn) { btn.disabled = false; const ic = btn.querySelector('svg'); if (ic) ic.classList.remove('spin'); }
  }

  // ── 목록 · 동작 ────────────────────────────────────────────────────────────
  const CACHE_KEY = 'pd_addons_cache';
  let refreshRetryTimer = null;

  function loadCache() {
    try {
      const raw = localStorage.getItem(CACHE_KEY);
      if (!raw) return [];
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? parsed : [];
    } catch (e) {
      return [];
    }
  }

  function saveCache(list) {
    if (!Array.isArray(list)) return;
    try {
      const slim = list.map(a => ({
        id: a.id,
        name: a.name,
        version: a.version,
        installed_version: a.installed_version,
        latest_version: a.latest_version,
        author: a.author,
        description: a.description || '',
        categories: Array.isArray(a.categories) ? a.categories : [],
        tier: a.tier || 'third_party',
        installed: !!a.installed,
        installed_at: a.installed_at || '',
        enabled: !!a.enabled,
        active: !!a.active,
        compatible: a.compatible !== false,
        compat_reason: a.compat_reason || '',
        status: a.status || null,
        icon: a.icon || null,
        entries: a.entries || null,
        styles: a.styles || [],
        scripts: a.scripts || [],
        has_settings: !!a.has_settings,
        update_available: !!a.update_available,
        dev_mode: !!a.dev_mode,
        previous_version: a.previous_version || null,
        last_updated: a.last_updated || '',
        license: a.license || '',
        repository: a.repository || '',
      }));
      localStorage.setItem(CACHE_KEY, JSON.stringify(slim));
    } catch (e) { /* 이번에만 */ }
  }

  async function refresh(renderToo, retriesRemaining = 3) {
    if (refreshRetryTimer && retriesRemaining === 3) {
      clearTimeout(refreshRetryTimer);
      refreshRetryTimer = null;
    }
    let ok = false;
    try {
      const res = await fetch('/api/addons');
      if (res.ok) {
        const data = await res.json();
        addons = data.addons || [];
        catalog = data.catalog || catalog;
        if (Array.isArray(data.categories) && data.categories.length) categories = data.categories;
        saveCache(addons);
        addonsFetchedFromServer = true;
        ok = true;
      } else {
        throw new Error(`HTTP ${res.status}`);
      }
    } catch (e) {
      console.debug('[Addons] list failed', e);
      // 서버 응답 일시 실패 시: 기존에 메모리에 addons가 없으면 캐시에서 복원하여 사이드바가 사라지지 않게 방어
      if (!addons || !addons.length) {
        addons = loadCache();
      }
      // 재시작 직후 등 일시적 실패일 경우 백그라운드 자동 재시도 (최대 3회: 1.2s, 2.4s, 3.6s)
      if (retriesRemaining > 0) {
        if (refreshRetryTimer) clearTimeout(refreshRetryTimer);
        const delay = (4 - retriesRemaining) * 1200;
        refreshRetryTimer = setTimeout(() => {
          refreshRetryTimer = null;
          refresh(renderToo, retriesRemaining - 1);
        }, delay);
      }
    }
    loadAssets();
    renderEntries();
    reconcilePagePanes();
    notifyUpdates();
    if (renderToo || onView()) render();
    if (onView() && !panel) renderInspector();
    else if (panel && panel.kind === 'info') paintPanel();
    return addons;
  }

  function formatByteSize(bytes) {
    const n = Math.max(0, Number(bytes) || 0);
    if (typeof global.formatFileSize === 'function') return global.formatFileSize(n);
    if (n >= 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(1)} MB`;
    if (n >= 1024) return `${Math.round(n / 1024)} KB`;
    return `${n} B`;
  }

  function newProgressTaskId() {
    return `pd-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
  }

  function createAddonProgressToast(initialMsg) {
    if (typeof global.createProgressToast === 'function') {
      return global.createProgressToast(initialMsg);
    }
    return {
      update() {},
      complete(msg, type, duration) {
        if (msg) showToast(msg, type || 'info', duration || 3500);
      },
      dismiss() {},
    };
  }

  function setPendingLabel(id, label) {
    const cur = pendingActions.get(id);
    if (!cur) return;
    cur.label = label || '';
    const safeId = (typeof CSS !== 'undefined' && CSS.escape) ? CSS.escape(id) : String(id).replace(/"/g, '\\"');
    const fallback = cur.action === 'update' ? '업데이트 중...' : '설치 중...';
    document.querySelectorAll(`.addon-card[data-addon-id="${safeId}"] .is-pending span`).forEach(el => {
      el.textContent = label || fallback;
    });
  }

  function describeInstallProgress(prog, verb) {
    const stage = String((prog && prog.stage) || 'idle');
    const done = Math.max(0, Number(prog && prog.bytes_done) || 0);
    const total = Math.max(0, Number(prog && prog.bytes_total) || 0);
    if (stage === 'checking') {
      return { msg: `${verb} 확인 중...`, percent: 'indeterminate', shortLabel: '확인 중...' };
    }
    if (stage === 'downloading') {
      if (total > 0) {
        const pct = typeof prog.percent === 'number' ? prog.percent : Math.min(99, Math.round((done / total) * 100));
        return {
          msg: `${verb} 다운로드 중... ${pct}% (${formatByteSize(done)} / ${formatByteSize(total)})`,
          percent: pct,
          shortLabel: `다운로드 ${pct}%`,
        };
      }
      if (done > 0) {
        return {
          msg: `${verb} 다운로드 중... (${formatByteSize(done)})`,
          percent: 'indeterminate',
          shortLabel: `다운로드 ${formatByteSize(done)}`,
        };
      }
      return { msg: `${verb} 다운로드 중...`, percent: 'indeterminate', shortLabel: '다운로드 중...' };
    }
    if (stage === 'extracting') {
      return { msg: `${verb} 설치 중 (파일 압축 해제)...`, percent: 'indeterminate', shortLabel: '압축 푸는 중...' };
    }
    return null;
  }

  function startInstallProgressPoller(taskId, onUpdate) {
    let active = true;
    let timer = null;
    async function tick() {
      if (!active) return;
      try {
        const res = await fetch(`/api/addons/install-progress/${encodeURIComponent(taskId)}`, { credentials: 'same-origin' });
        if (active && res.ok) {
          const data = await res.json().catch(() => null);
          if (active && data && typeof data === 'object') onUpdate(data);
        }
      } catch (_) { /* 폴링 일시 실패 무시 */ }
      if (active) timer = setTimeout(tick, 250);
    }
    timer = setTimeout(tick, 180);
    return {
      stop() {
        active = false;
        if (timer) {
          clearTimeout(timer);
          timer = null;
        }
      },
    };
  }

  function getStoredToken() {
    try {
      if (global.PaperdanaCore && typeof global.PaperdanaCore.getStoredAdminToken === 'function') {
        return global.PaperdanaCore.getStoredAdminToken() || '';
      }
      return sessionStorage.getItem('paperdana_admin_token') || '';
    } catch (_) {
      return '';
    }
  }

  async function uploadZipWithProgress(url, buildFormData, onUploadProgress, retryPrompted = false) {
    const token = getStoredToken();
    const result = await new Promise((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      xhr.open('POST', url, true);
      xhr.withCredentials = true;
      if (token) xhr.setRequestHeader('Authorization', `Bearer ${token}`);
      const deviceId = (global.PaperdanaCore && typeof global.PaperdanaCore.getOrCreateDeviceId === 'function')
        ? global.PaperdanaCore.getOrCreateDeviceId()
        : '';
      if (deviceId) xhr.setRequestHeader('X-Paperdana-Device-Id', deviceId);
      if (global.CLIENT_INSTANCE_ID) xhr.setRequestHeader('X-Paperdana-Client-Id', global.CLIENT_INSTANCE_ID);
      xhr.upload.onprogress = (ev) => {
        if (typeof onUploadProgress === 'function') {
          onUploadProgress(ev.loaded, ev.total, ev.lengthComputable, 'uploading');
        }
      };
      xhr.upload.onload = () => {
        if (typeof onUploadProgress === 'function') {
          onUploadProgress(null, null, false, 'uploaded');
        }
      };
      xhr.onload = () => {
        let data = {};
        try {
          data = JSON.parse(xhr.responseText || '{}');
        } catch (_) {
          data = {};
        }
        resolve({ ok: xhr.status >= 200 && xhr.status < 300, status: xhr.status, data });
      };
      xhr.onerror = () => reject(new Error('네트워크 오류가 발생했습니다.'));
      xhr.onabort = () => reject(new Error('업로드가 취소되었습니다.'));
      xhr.send(buildFormData());
    });

    if ((result.status === 401 || result.status === 403) && !retryPrompted && typeof global.promptAdminAuthModal === 'function') {
      const detail = String((result.data && result.data.detail) || '');
      if (detail.includes('잠겨') || detail.includes('설정하거나 원격 무암호')) {
        showToast('원격 관리 잠김: 서버 PC에서 관리자 키 설정 필요', 'warning');
        return result;
      }
      const needsAuth = result.status === 401 || !token || detail.includes('권한') || detail.includes('비밀번호') || detail.includes('키') || detail.includes('토큰') || detail.includes('인증');
      if (needsAuth) {
        try {
          const entered = await global.promptAdminAuthModal();
          if (entered) {
            return uploadZipWithProgress(url, buildFormData, onUploadProgress, true);
          }
        } catch (_) {
          return result;
        }
      }
    }
    return result;
  }

  async function act(id, action, body) {
    const res = await req(`/api/addons/${encodeURIComponent(id)}/${action}`, {
      method: 'POST',
      headers: body ? { 'Content-Type': 'application/json' } : undefined,
      body: body ? JSON.stringify(body) : undefined,
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw new Error(err.detail || `HTTP ${res.status}`);
    }
    return res.json();
  }

  const SWITCH_MS = 260;   // .pd-switch 손잡이 움직임 (components.css 와 같게)

  async function run(id, action, toast, body, minMs) {
    const settle = minMs ? new Promise(r => setTimeout(r, minMs)) : null;
    const isMajorAct = action === 'install' || action === 'update' || action === 'reinstall';
    let poller = null;
    let pToast = null;
    if (isMajorAct) {
      const targetAddon = find(id);
      const targetName = (targetAddon && targetAddon.name) ? targetAddon.name : id;
      const verb = action === 'update' ? '업데이트' : (action === 'reinstall' ? '재설치' : '설치');
      const taskId = newProgressTaskId();
      pendingActions.set(id, { action, label: '준비 중...' });
      render();
      if (panel && panel.kind === 'info') paintPanel();
      pToast = createAddonProgressToast(`'${targetName}' ${verb} 준비 중...`);
      pToast.update(`'${targetName}' ${verb} 준비 중...`, 'indeterminate');
      poller = startInstallProgressPoller(taskId, (prog) => {
        const desc = describeInstallProgress(prog, `'${targetName}' ${verb}`);
        if (!desc) return;
        pToast.update(desc.msg, desc.percent);
        setPendingLabel(id, desc.shortLabel);
      });
      body = { ...(body || {}), task_id: taskId };
    }
    try {
      if (action === 'reinstall') {
        await act(id, 'install', { task_id: body.task_id, reset_settings: true });
        setPinned(id, true, true);
      } else {
        await act(id, action, body);
        if (action === 'install') setPinned(id, true, true);
      }
      if (poller) poller.stop();
      if (pToast) pToast.complete(toast || '작업 완료', 'success', 3500);
      else if (toast) showToast(toast, 'success');
    } catch (e) {
      if (poller) poller.stop();
      const detail = (e && e.message) ? `: ${e.message}` : '';
      if (pToast) pToast.complete(`작업 실패${detail}`, 'error', 5500);
      else showToast(`작업 실패`, 'error');
    } finally {
      if (poller) poller.stop();
      if (isMajorAct) {
        pendingActions.delete(id);
      }
    }
    if (panel && panel.id === id && panel.kind === 'settings' && (action === 'uninstall' || action === 'reinstall')) closePanel();
    if (settle) await settle;
    await refresh(true);
  }

  function confirmAndRun(a, action) {
    const label = `${a.name} ${a.version}`;
    if (action === 'settings') {
      openSettings(a.id);
    } else if (action === 'info') {
      openInfo(a.id);
    } else if (action === 'install') {
      run(a.id, 'install', `'${a.name}' 설치 완료`);
    } else if (action === 'uninstall') {
      const repoName = String(a.github_repo || '').trim();
      const repoKey = repoName.toLowerCase();
      const otherUsingSameRepo = !!(repoKey && addons.some(
        x => x.id !== a.id && x.installed && String(x.github_repo || '').trim().toLowerCase() === repoKey
      ));
      const showRemoveRepoCheck = !!(a.custom_repo_registered && repoName && !otherUsingSameRepo);
      const repoCheckHtml = showRemoveRepoCheck
        ? `<label class="addon-confirm-check"><input type="checkbox" id="addonUninstallRemoveRepo" checked>
          <span>등록된 업데이트 저장소도 함께 해제 (${esc(repoName)})</span></label>`
        : '';
      openSystemConfirmModal({
        title: '애드온 삭제',
        subtitle: label,
        body: `설치 상태와 이 애드온의 설정을 지웁니다.
          ${repoCheckHtml}
          <div id="addonUninstallDataBox" class="addon-confirm-data-wrap">
            <div class="addon-confirm-data-muted">서재 데이터 확인 중...</div>
          </div>`,
        allowHtml: true,
        confirmText: '삭제',
        confirmClass: 'btn-danger',
        onConfirm: () => {
          const cb = $('addonUninstallDeleteData');
          const del = !!(cb && cb.checked);
          const cbRepo = $('addonUninstallRemoveRepo');
          const removeRepo = !!(cbRepo && cbRepo.checked);
          const msg = del ? `'${a.name}' 및 데이터 삭제 완료` : `'${a.name}' 삭제 완료`;
          run(a.id, 'uninstall', msg, { delete_library_data: del, remove_custom_repo: removeRepo });
        },
      });
      const dataBox = $('addonUninstallDataBox');
      if (dataBox) {
        req(`/api/addons/${encodeURIComponent(a.id)}/data-summary`, { silentAuth: true })
          .then(async (res) => {
            if (!res.ok) throw new Error(`HTTP ${res.status}`);
            return res.json();
          })
          .then((summary) => {
            if (!dataBox.isConnected) return;
            const fileCount = Number((summary && summary.file_count) || 0);
            const totalBytes = Number((summary && summary.total_bytes) || 0);
            if (!summary || !summary.exists || fileCount <= 0) {
              dataBox.innerHTML = `<div class="addon-confirm-data-muted">남긴 서재 데이터 없음</div>`;
              return;
            }
            const openBtnHtml = summary.is_local
              ? `<button type="button" class="btn btn-secondary btn-sm" id="btnAddonUninstallOpenDir">${lucide('folder-open', 13)}<span>폴더 열기</span></button>`
              : '';
            dataBox.innerHTML = `
              <label class="addon-confirm-check"><input type="checkbox" id="addonUninstallDeleteData">
                <span>서재에 남긴 데이터도 삭제 (${fileCount}개 파일 · ${esc(formatByteSize(totalBytes))})</span></label>
              <div class="addon-confirm-data-actions">
                ${openBtnHtml}
                <button type="button" class="btn btn-secondary btn-sm" id="btnAddonUninstallBackupData">${lucide('download', 13)}<span>백업 (.zip)</span></button>
              </div>`;

            const openDirBtn = $('btnAddonUninstallOpenDir');
            if (openDirBtn) {
              openDirBtn.addEventListener('click', async () => {
                openDirBtn.disabled = true;
                try {
                  const r = await req(`/api/addons/${encodeURIComponent(a.id)}/data/open-folder`, { method: 'POST' });
                  if (!r.ok) {
                    const err = await r.json().catch(() => ({}));
                    throw new Error(err.detail || `HTTP ${r.status}`);
                  }
                } catch (err) {
                  showToast(`폴더 열기 실패: ${(err && err.message) || err}`, 'error', 4000);
                } finally {
                  if (openDirBtn.isConnected) openDirBtn.disabled = false;
                }
              });
            }

            const backupBtn = $('btnAddonUninstallBackupData');
            if (backupBtn) {
              backupBtn.addEventListener('click', async () => {
                backupBtn.disabled = true;
                const spanEl = backupBtn.querySelector('span');
                const prevText = spanEl ? spanEl.textContent : '';
                if (spanEl) spanEl.textContent = '압축 중...';
                try {
                  const r = await req(`/api/addons/${encodeURIComponent(a.id)}/data/backup`);
                  if (!r.ok) {
                    const err = await r.json().catch(() => ({}));
                    throw new Error(err.detail || `HTTP ${r.status}`);
                  }
                  const blob = await r.blob();
                  const url = URL.createObjectURL(blob);
                  const link = document.createElement('a');
                  link.href = url;
                  link.download = `${a.id}-library-data.zip`;
                  document.body.appendChild(link);
                  link.click();
                  link.remove();
                  setTimeout(() => URL.revokeObjectURL(url), 10000);
                  showToast('백업 다운로드 시작', 'success', 2500);
                } catch (err) {
                  showToast(`백업 실패: ${(err && err.message) || err}`, 'error', 4500);
                } finally {
                  if (backupBtn.isConnected) {
                    backupBtn.disabled = false;
                    if (spanEl) spanEl.textContent = prevText || '백업 (.zip)';
                  }
                }
              });
            }
          })
          .catch(() => {
            if (!dataBox.isConnected) return;
            dataBox.innerHTML = `<label class="addon-confirm-check"><input type="checkbox" id="addonUninstallDeleteData">
              <span>이 애드온이 지금 서재에 남긴 데이터도 지우기</span></label>`;
          });
      }
    } else if (action === 'reinstall') {
      openSystemConfirmModal({
        title: '애드온 재설치',
        subtitle: label,
        body: '삭제한 뒤 다시 설치합니다. 설정이 처음 상태로 돌아갑니다.<br>서재에 남긴 데이터(예: 보관한 원본 PDF)는 그대로 둡니다.',
        confirmText: '재설치',
        confirmClass: 'btn-primary',
        onConfirm: () => run(a.id, 'reinstall', `'${a.name}' 재설치 완료`),
      });
    } else if (action === 'enable' || action === 'disable') {
      // 스위치 손잡이가 다 넘어간 뒤에 카드를 다시 그린다 (로컬 응답이 빨라 움직이는 도중에 끊기던 것)
      run(a.id, action, null, undefined, SWITCH_MS);
    } else if (action === 'update') {
      run(a.id, 'update', `'${a.name}' ${a.latest_version} 업데이트 완료 · 새로고침 권장`);
    } else if (action === 'rollback') {
      openSystemConfirmModal({
        title: '이전 버전으로 되돌리기',
        subtitle: label,
        body: `${esc(a.previous_version)} 으로 되돌립니다. 지금 버전(${esc(a.installed_version)})은 보관해 두어 다시 바꿀 수 있습니다.`,
        confirmText: '되돌리기',
        confirmClass: 'btn-primary',
        onConfirm: () => run(a.id, 'rollback', `'${a.name}' ${a.previous_version} 복원 완료 · 새로고침 권장`),
      });
    } else if (action === 'restart') {
      restartApp();
    }
  }

  function bindOnce() {
    if (bound) return;
    const view = $('addonsView');
    if (!view) return;
    bound = true;
    function openUpdateRepoSettings() {
      if (typeof global.openSettingsModal === 'function') {
        global.openSettingsModal('panelServer');
      } else if (typeof global.switchView === 'function') {
        global.switchView('settings', true);
        if (typeof global.switchSettingsTab === 'function') global.switchSettingsTab('panelServer', true);
      }
      setTimeout(() => {
        const inputEl = $('settingUpdateRepo');
        const rowEl = $('rowCustomUpdateRepo');
        const fallbackEl = $('settingUseCustomRepoSegment');
        const visibleTarget = (inputEl && rowEl && rowEl.style.display !== 'none') ? inputEl : (fallbackEl || inputEl);
        if (visibleTarget && typeof visibleTarget.scrollIntoView === 'function') {
          visibleTarget.scrollIntoView({ behavior: 'smooth', block: 'center' });
        }
        if (inputEl && rowEl && rowEl.style.display !== 'none') {
          try { inputEl.focus({ preventScroll: true }); } catch (e) { inputEl.focus(); }
        }
      }, 90);
    }

    async function detachCatalogRepo(repoTarget, triggerBtn) {
      if (!repoTarget) return;
      if (triggerBtn) triggerBtn.disabled = true;
      try {
        const res = await req(`/api/addons/repos/${encodeRepoPath(repoTarget)}`, { method: 'DELETE' });
        if (!res.ok) {
          const errData = await res.json().catch(() => ({}));
          throw new Error(errData.detail || '저장소 추적 해제에 실패했습니다.');
        }
        showToast(`${repoTarget} 추적 해제 완료`, 'info');
        await refresh(true);
      } catch (err) {
        showToast(err && err.message ? err.message : '추적 해제 실패', 'error');
        if (triggerBtn && triggerBtn.isConnected) triggerBtn.disabled = false;
      }
    }

    view.addEventListener('click', (e) => {
      const tabBtn = e.target.closest('[data-addon-tab]');
      if (tabBtn) { setTab(tabBtn.dataset.addonTab); return; }
      const vmBtn = e.target.closest('[data-addon-view-mode]');
      if (vmBtn) { setViewMode(vmBtn.dataset.addonViewMode); return; }
      const sortBtn = e.target.closest('[data-addon-sort]');
      if (sortBtn) { setSort(sortBtn.dataset.addonSort); return; }
      const objBtn = e.target.closest('[data-addon-obj-filter]');
      if (objBtn) {
        objFilters[tab] = objBtn.dataset.addonObjFilter || 'all';
        render();
        return;
      }
      const catBtn = e.target.closest('button[data-addon-cat-filter]');
      if (catBtn) {
        const nextCat = catBtn.dataset.addonCatFilter || '';
        browseCategory = (browseCategory === nextCat) ? null : nextCat;
        render();
        return;
      }
      if (e.target.closest('[data-addon-reset-filters]')) {
        resetFilters();
        return;
      }
      if (e.target.closest('#btnAddonsSearchClear')) {
        searchQuery = '';
        const inp = $('addonsSearchInput');
        if (inp) { inp.value = ''; inp.focus(); }
        render();
        return;
      }
      const go = e.target.closest('[data-addon-goto]');
      if (go) { setTab(go.dataset.addonGoto); return; }
      const rc = e.target.closest('[data-addon-refresh-catalog]');
      if (rc) { refreshCatalog(rc); return; }
      const noteAct = e.target.closest('[data-addon-note-act]');
      if (noteAct) {
        e.stopPropagation();
        const actKind = noteAct.dataset.addonNoteAct;
        if (actKind === 'dismiss') {
          const noteEl = noteAct.closest('.addon-catalog-note');
          dismissedCatalogKey = (noteEl && noteEl.dataset.catalogSig) || '__dismissed__';
          render();
        } else if (actKind === 'open-update-repo-settings') {
          openUpdateRepoSettings();
        } else if (actKind === 'detach-repo') {
          detachCatalogRepo(noteAct.dataset.repo, noteAct);
        }
        return;
      }
      const btn = e.target.closest('[data-addon-act]');
      if (btn) {
        const card = btn.closest('[data-addon-id]');
        const a = card && find(card.dataset.addonId);
        if (!a || btn.disabled || btn.classList.contains('is-pending')) return;
        if ((btn.dataset.addonAct === 'enable' && a.enabled) || (btn.dataset.addonAct === 'disable' && !a.enabled)) return;
        if (btn.classList.contains('pd-switch')) {
          // 누르자마자 손잡이를 옮긴다 (서버 응답 뒤 다시 그릴 때 실제 상태로 맞춰짐)
          const on = btn.dataset.addonAct === 'enable';
          btn.classList.toggle('is-on', on);
          btn.setAttribute('aria-checked', on ? 'true' : 'false');
          btn.classList.add('is-pending');   // 연타 막기 (규격: disabled 대신 is-pending)
        }
        confirmAndRun(a, btn.dataset.addonAct);
        return;
      }
      // 카드 전체 클릭 시: 인스펙터 창에 상세 설명(README) 패널 오픈 (설치된 기능·둘러보기 공통)
      const card = e.target.closest('.addon-card');
      if (card && card.dataset.addonId) {
        if (e.target.closest('a')) return;
        document.querySelectorAll('.addon-card').forEach(c => c.classList.toggle('is-selected', c === card));
        openInfo(card.dataset.addonId);
      }
    });

    const catSelect = $('addonsCategorySelect');
    if (catSelect) {
      catSelect.addEventListener('change', () => {
        browseCategory = catSelect.value || null;
        render();
      });
    }

    const searchInp = $('addonsSearchInput');
    if (searchInp) {
      searchInp.addEventListener('input', () => {
        searchQuery = searchInp.value || '';
        render();
      });
      searchInp.addEventListener('keydown', (e) => {
        if (e.key === 'Escape' && searchQuery) {
          e.preventDefault();
          e.stopPropagation();
          searchQuery = '';
          searchInp.value = '';
          render();
        }
      });
    }

    // v0.10.86: 제3자 애드온 ZIP 파일 수동 설치 핸들러
    const btnZip = $('btnAddonInstallZip');
    const inputZip = $('inputAddonZip');
    if (btnZip && inputZip) {
      btnZip.addEventListener('click', () => {
        inputZip.value = '';
        inputZip.click();
      });
      inputZip.addEventListener('change', async () => {
        const file = inputZip.files && inputZip.files[0];
        if (!file) return;
        if (!file.name.toLowerCase().endsWith('.zip')) {
          showToast('ZIP 압축 파일만 설치 가능', 'warning');
          return;
        }
        const modalBody = `
          외부에서 내려받은 애드온(ZIP)을 설치합니다.<br>
          애드온은 앱 내에서 코드를 직접 실행하므로, <strong>신뢰할 수 있는 개발자가 제작한 파일만 설치하십시오.</strong>
          <div style="margin-top: 14px; padding-top: 10px; border-top: 1px solid var(--border-subtle);">
            <label style="display: inline-flex; align-items: center; gap: 6px; font-size: var(--font-sm); cursor: pointer; user-select: none;">
              <input type="checkbox" id="chkAddonRegisterRepo" checked style="cursor: pointer;">
              <span>업데이트 저장소 자동 등록</span>
            </label>
          </div>
        `;
        openSystemConfirmModal({
          title: '외부 애드온 설치',
          subtitle: file.name,
          body: modalBody,
          confirmText: '설치 진행',
          confirmClass: 'btn-primary',
          onConfirm: async () => {
            const chk = document.getElementById('chkAddonRegisterRepo');
            const shouldRegister = chk ? chk.checked : true;
            const taskId = newProgressTaskId();
            const buildFormData = () => {
              const fd = new FormData();
              fd.append('file', file);
              fd.append('register_repo', shouldRegister ? 'true' : 'false');
              fd.append('task_id', taskId);
              return fd;
            };
            const pToast = createAddonProgressToast(`'${file.name}' 업로드 준비 중...`);
            pToast.update(`'${file.name}' 업로드 준비 중...`, 'indeterminate');
            let poller = null;
            try {
              const { ok, data } = await uploadZipWithProgress(
                '/api/addons/install-from-zip',
                buildFormData,
                (loaded, total, computable, phase) => {
                  if (phase === 'uploaded') {
                    pToast.update(`'${file.name}' 설치 중 (파일 압축 해제)...`, 'indeterminate');
                    if (!poller) {
                      poller = startInstallProgressPoller(taskId, (prog) => {
                        const desc = describeInstallProgress(prog, `'${file.name}'`);
                        if (desc) pToast.update(desc.msg, desc.percent);
                      });
                    }
                    return;
                  }
                  if (computable && total > 0) {
                    const pct = Math.min(99, Math.round((loaded / total) * 100));
                    pToast.update(
                      `'${file.name}' 업로드 중... ${pct}% (${formatByteSize(loaded)} / ${formatByteSize(total)})`,
                      pct
                    );
                  } else if (loaded > 0) {
                    pToast.update(`'${file.name}' 업로드 중... (${formatByteSize(loaded)})`, 'indeterminate');
                  }
                }
              );
              if (poller) poller.stop();
              if (!ok) {
                throw new Error((data && data.detail) || '설치에 실패했습니다.');
              }
              const addon = (data && data.addon) || {};
              pToast.complete(`'${addon.name || addon.id}' 설치 완료`, 'success', 3500);
              if (addon.pending_restart) {
                showToast('서버를 재시작하여 새 라우터 적용 필요', 'warning', 6000);
              }
              tab = 'installed';
              await refresh(true);
            } catch (err) {
              if (poller) poller.stop();
              const reason = (err && err.message) ? `: ${err.message}` : '';
              pToast.complete(`설치 실패${reason}`, 'error', 7000);
            } finally {
              if (poller) poller.stop();
              inputZip.value = '';
            }
          },
          onCancel: () => {
            inputZip.value = '';
          }
        });
      });
    }

    // v0.10.105: GitHub 저장소에서 애드온 설치 및 저장소 관리 (플로팅 팝오버)
    const btnGh = $('btnAddonInstallGithub');
    const popoverGh = $('addonGithubPopover');
    const inputGh = $('inputAddonGithubUrl');
    const btnCancelGh = $('btnCancelAddonGithub');
    const btnConfirmGh = $('btnConfirmAddonGithub');
    const statusGh = $('addonGithubStatus');
    const reposListEl = $('addonGithubRepoList');
    const reposCountEl = $('addonGithubReposCount');

    async function loadCustomRepos() {
      if (!reposListEl) return;
      try {
        const res = await req('/api/addons/repos');
        if (!res.ok) return;
        const data = await res.json().catch(() => ({}));
        const repos = data.repos || [];
        if (reposCountEl) reposCountEl.textContent = repos.length;
        if (repos.length === 0) {
          reposListEl.innerHTML = '<div class="addon-github-repo-empty">등록된 저장소가 없습니다.</div>';
          return;
        }
        reposListEl.innerHTML = repos.map((r) => {
          const repoName = esc(r.repo || '');
          const repoLabel = r.name && r.name !== r.repo ? `${esc(r.name)} (${repoName})` : repoName;
          return `
            <div class="addon-github-repo-item" data-repo="${repoName}">
              <div class="addon-github-repo-info">
                <span class="addon-github-icon" aria-hidden="true" style="width: 14px; height: 14px; flex-shrink: 0;"></span>
                <span class="addon-github-repo-name">${repoLabel}</span>
              </div>
              <button type="button" class="addon-github-repo-del" data-action="del-repo" data-repo="${repoName}" title="저장소 등록 해제" aria-label="저장소 등록 해제">
                ${lucide('trash-2', 12)}
              </button>
            </div>
          `;
        }).join('');
      } catch (err) {
        console.debug('저장소 목록 로드 실패', err);
      }
    }

    if (reposListEl) {
      reposListEl.addEventListener('click', async (e) => {
        const delBtn = e.target.closest('[data-action="del-repo"]');
        if (!delBtn) return;
        e.stopPropagation();
        const repoTarget = delBtn.dataset.repo;
        if (!repoTarget) return;
        delBtn.disabled = true;
        try {
          const res = await req(`/api/addons/repos/${encodeRepoPath(repoTarget)}`, { method: 'DELETE' });
          if (!res.ok) {
            const errData = await res.json().catch(() => ({}));
            throw new Error(errData.detail || '저장소 삭제에 실패했습니다.');
          }
          showToast(`저장소 등록 해제 완료`, 'info');
          await loadCustomRepos();
          await refresh(false);
        } catch (err) {
          showToast('오류 발생', 'error');
          delBtn.disabled = false;
        }
      });
    }

    function closeGithubPopover() {
      if (!popoverGh) return;
      popoverGh.style.display = 'none';
      if (statusGh) {
        statusGh.style.display = 'none';
        statusGh.className = 'addon-github-popover-status';
        statusGh.textContent = '';
      }
    }

    function openGithubPopover() {
      if (!popoverGh || !btnGh) return;
      const nav = btnGh.closest('.settings-tab-fabar');
      const barRect = nav ? nav.getBoundingClientRect() : btnGh.getBoundingClientRect();
      const popWidth = 320;
      let left = barRect.right - popWidth;
      if (left + popWidth > window.innerWidth - 10) {
        left = window.innerWidth - popWidth - 10;
      }
      if (left < 10) left = 10;
      popoverGh.style.top = `${barRect.bottom + 12}px`;
      popoverGh.style.left = `${left}px`;
      popoverGh.style.display = 'block';
      if (inputGh) {
        inputGh.value = '';
        setTimeout(() => inputGh.focus(), 50);
      }
      if (statusGh) {
        statusGh.style.display = 'none';
        statusGh.className = 'addon-github-popover-status';
        statusGh.textContent = '';
      }
      loadCustomRepos();
    }

    if (btnGh && popoverGh) {
      btnGh.addEventListener('click', (e) => {
        e.stopPropagation();
        if (popoverGh.style.display === 'none') {
          openGithubPopover();
        } else {
          closeGithubPopover();
        }
      });

      if (btnCancelGh) btnCancelGh.addEventListener('click', closeGithubPopover);

      popoverGh.addEventListener('click', (e) => e.stopPropagation());

      document.addEventListener('click', (e) => {
        if (e.target && e.target.closest && e.target.closest('#textEditContextMenu')) return;
        if (popoverGh.style.display !== 'none' && !popoverGh.contains(e.target) && e.target !== btnGh && !btnGh.contains(e.target)) {
          closeGithubPopover();
        }
      });

      document.addEventListener('keydown', (e) => {
        if (e.key === 'Escape' && popoverGh.style.display !== 'none') {
          closeGithubPopover();
        }
      });

      async function executeInstallFromGithub(url) {
        if (btnConfirmGh) btnConfirmGh.disabled = true;
        if (btnCancelGh) btnCancelGh.disabled = true;
        if (inputGh) inputGh.disabled = true;
        if (statusGh) {
          statusGh.style.display = 'flex';
          statusGh.className = 'addon-github-popover-status is-loading';
          statusGh.innerHTML = `${lucide('loader-circle', 13)}<span>저장소 확인 및 다운로드 중</span>`;
        }
        const taskId = newProgressTaskId();
        const pToast = createAddonProgressToast('GitHub 저장소 확인 중...');
        pToast.update('GitHub 저장소 확인 중...', 'indeterminate');
        const poller = startInstallProgressPoller(taskId, (prog) => {
          const desc = describeInstallProgress(prog, 'GitHub 설치');
          if (!desc) return;
          pToast.update(desc.msg, desc.percent);
          if (statusGh && statusGh.classList.contains('is-loading')) {
            const sp = statusGh.querySelector('span');
            if (sp) sp.textContent = desc.msg;
          }
        });

        try {
          const res = await req('/api/addons/install-from-github', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ url: url, task_id: taskId })
          });
          const data = await res.json().catch(() => ({}));
          poller.stop();
          if (!res.ok) {
            throw new Error(data.detail || '설치에 실패했습니다.');
          }
          const addon = data.addon || {};
          closeGithubPopover();
          pToast.complete(`'${addon.name || addon.id}' 설치 완료`, 'success', 3500);
          if (addon.pending_restart) {
            showToast('서버를 재시작하여 새 라우터 적용 필요', 'warning', 6000);
          }
          tab = 'installed';
          await refresh(true);
        } catch (err) {
          poller.stop();
          if (statusGh) {
            statusGh.style.display = 'flex';
            statusGh.className = 'addon-github-popover-status is-error';
            statusGh.innerHTML = `${lucide('circle-alert', 13)}<span>설치 실패: ${esc(err.message)}</span>`;
          }
          pToast.complete(`설치 실패: ${err.message}`, 'error', 6000);
        } finally {
          poller.stop();
          if (btnConfirmGh) btnConfirmGh.disabled = false;
          if (btnCancelGh) btnCancelGh.disabled = false;
          if (inputGh) {
            inputGh.disabled = false;
            if (popoverGh && popoverGh.style.display !== 'none') inputGh.focus();
          }
        }
      }

      function doInstallFromGithub() {
        if (!inputGh) return;
        const url = (inputGh.value || '').trim();
        if (!url) {
          inputGh.focus();
          return;
        }
        openSystemConfirmModal({
          title: '외부 애드온 설치',
          subtitle: url,
          body: 'GitHub 저장소에서 외부 애드온을 내려받아 설치합니다.<br>애드온은 앱 내에서 코드를 직접 실행하므로, <strong>신뢰할 수 있는 개발자가 제작한 저장소만 설치하십시오.</strong>',
          confirmText: '설치 진행',
          confirmClass: 'btn-primary',
          onConfirm: () => executeInstallFromGithub(url),
        });
      }

      if (btnConfirmGh) {
        btnConfirmGh.addEventListener('click', doInstallFromGithub);
      }

      if (inputGh) {
        inputGh.addEventListener('keydown', (e) => {
          if (e.key === 'Enter') {
            e.preventDefault();
            doInstallFromGithub();
          }
        });
      }
    }

    // 정보 창(사이드바) 목차 항목 클릭 시 해당 카드로 스크롤 및 포커스
    const host = contentEl();
    if (host) {
      host.addEventListener('click', (e) => {
        if (!onView()) return;
        const item = e.target.closest('[data-addon-toc-id]');
        if (!item) return;
        const aid = item.dataset.addonTocId;
        const activePanel = document.querySelector('#addonsView .settings-tab-panel.active') || document;
        const targetCard = activePanel.querySelector(`.addon-card[data-addon-id="${safeCssSelectorValue(aid)}"]`);
        if (targetCard) {
          const vp = $('addonsScrollViewport');
          if (vp) {
            const vpTop = vp.getBoundingClientRect().top;
            const bar = document.getElementById('addonsTopBar');
            const barBottom = bar ? Math.max(0, bar.getBoundingClientRect().bottom - vpTop) : 0;
            const offset = barBottom + 24;
            const top = vp.scrollTop + targetCard.getBoundingClientRect().top - vpTop - offset;
            vp.scrollTo({ top: Math.max(0, top), behavior: 'smooth' });
          } else {
            targetCard.scrollIntoView({ block: 'start', behavior: 'smooth' });
          }
          // 사이드바 항목 강조 및 해당 카드 선택 표시
          host.querySelectorAll('.addon-toc-item').forEach(b => b.classList.toggle('is-current', b.dataset.addonTocId === aid));
          document.querySelectorAll('.addon-card').forEach(c => c.classList.toggle('is-selected', c === targetCard));
        }
      });
    }
    const sortGrp = $('fabAddonSortGroup');
    if (sortGrp) {
      sortGrp.addEventListener('click', (e) => {
        const so = e.target.closest('[data-addon-sort]');
        if (!so) return;
        e.stopPropagation();
        setSort(so.dataset.addonSort);
      });
    }
    // 테마가 바뀌면 테마별 그림 아이콘을 바꾼다
    try {
      new MutationObserver(applyThemeIcons).observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
    } catch (e) { /* 아이콘만 다음 그리기 때 바뀐다 */ }
  }

  function init() {
    bindOnce();
    bindEntriesOnce();
    bindReaderBridgesOnce();
    // Cache-First (v0.10.54): 이전 세션 캐시가 있다면 시작 즉시 우측 레일에 그려 깜빡임/지연 0ms 달성
    const cached = loadCache();
    if (cached && cached.length) {
      addons = cached;
      loadAssets();
      renderEntries();
      if (onView()) render();
      if (onView() && !panel) renderInspector();
    }
    refresh(false);
  }

  global.Paperdana = global.Paperdana || {};
  global.Paperdana.addons = PaperdanaAddons;
  global.Addons = {
    refresh, render, renderEntries, renderInspector, openSettings, openInfo, closePanel: () => closePanel(), onLeave, setTab, isActive,
    list: () => addons.slice(), launch, overlayOpen, renderOverlay, dismissOverlay, syncOverlays,
    applyThemeIcons, tabIconHtml, getPageDefaultTitle, mountOrActivatePage, deactivateAllPagePanes,
    ensurePageInspector, destroyPagePane, destroyAllPagePanes, capturePageScrollTop, isPageDirty, hasAnyDirtyPage, getPageDirtyReason, isPageBusy,
    isActivePageDocumentLayout, openAddonPage,
    canViewAttachment, openAttachmentInViewer,
  };
  // 관리 화면을 열 때(app.js openAddonsView) — 들어올 때는 늘 '설치된 기능' 탭부터
  global.loadAddonSettings = () => { tab = 'installed'; return refresh(true); };

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})(window);
