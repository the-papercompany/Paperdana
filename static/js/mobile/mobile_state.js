/**
 * Paperdana Mobile WebApp — State, Core Bridges, Theme/Texture, Toast & History Stack
 */
(function (global) {
  'use strict';

  const Core = global.PaperdanaCore || {};
  if (!global.CLIENT_INSTANCE_ID) {
    global.CLIENT_INSTANCE_ID = (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function')
      ? crypto.randomUUID()
      : ('mob_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 10));
  }
  const {
    TEXTURE_STORAGE_KEY,
    TEXTURE_NONE,
    TEXTURE_PRESETS,
    TEXTURE_SCOPE_STORAGE_KEY,
    TEXTURE_STRENGTH_STORAGE_KEY,
    formatFileSize,
    formatDateTimeString,
    formatJournalCite,
    formatCardVenue,
    formatBiblioYear,
    splitAuthors,
    safeExternalHref,
    normalizeTextureValue,
    isTextureEnabled,
    getMemoSearchTerms,
    getReaderHighlightTerms,
    isMemoHit,
    getMarkerName,
    getMarkerDefaultLabel,
    COLLECTION_ICONS,
    normalizeCollectionIcon,
    buildPdfJsViewerUrl,
  } = Core;

  const DEFAULT_CITATION_TEMPLATE = '{저자}, 「{제목}」, 『{학술지}』 {권호_단축}, {발행처}, {연도}';
  const SEARCH_SCOPE_STORAGE_KEY = 'paperdana_search_scope';
  const SUBCOL_STORAGE_KEY = 'paperdana_mobile_include_subcollections';
  const RECENT_READ_DAYS_STORAGE_KEY = 'paperdana_mobile_recent_read_days';
  const RECENT_SEARCHES_STORAGE_KEY = 'paperdana_mobile_recent_searches';
  const MAX_RECENT_SEARCHES = 8;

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

  const THEMES = [
    { id: 'dark', storageId: 'dark', isDark: true, label: '다크' },
    { id: 'light', storageId: 'light', isDark: false, label: '라이트' }
  ];

  const SUBTHEMES_BY_THEME = {
    light: [
      { id: 'latte', label: '다나 & 페퍼 - 라떼 (기본)' },
      { id: 'dana', label: '다나 & 페퍼 - 레드' },
      { id: 'solarized', label: '솔라라이즈드' },
      { id: 'clean', label: '클린 모던' }
    ],
    dark: [
      { id: 'latte', label: '다나 & 페퍼 - 라떼 (기본)' },
      { id: 'dana', label: '다나 & 페퍼 - 레드' },
      { id: 'solarized', label: '솔라라이즈드' },
      { id: 'obsidian', label: '옵시디언 차콜' }
    ]
  };

  const THEME_BAR_COLORS = {
    dark: { latte: '#191513', solarized: '#002b36', obsidian: '#090a0f', dana: '#141210' },
    light: { latte: '#fdfbf8', solarized: '#fdf6e3', clean: '#f8fafc', dana: '#fbf9f5' }
  };

  function toDomThemeId(themeName) {
    if (!themeName) return 'light';
    return String(themeName).toLowerCase().includes('dark') ? 'dark' : 'light';
  }

  function isDarkTheme(themeName) {
    return toDomThemeId(themeName) === 'dark';
  }

  function normalizeSubthemeForTheme(themeId, styleId) {
    const valid = toDomThemeId(themeId);
    const list = SUBTHEMES_BY_THEME[valid] || SUBTHEMES_BY_THEME.light;
    const raw = String(styleId || '').trim().toLowerCase();
    return list.some(item => item.id === raw) ? raw : 'latte';
  }

  function readThemeStyleFor(themeId) {
    const valid = toDomThemeId(themeId);
    try {
      const raw = localStorage.getItem('paperdana_theme_style_' + valid)
        || localStorage.getItem('paperdana_theme_style')
        || 'latte';
      return normalizeSubthemeForTheme(valid, raw);
    } catch (_) {
      return 'latte';
    }
  }

  function readTextureValue() {
    let raw = null;
    try { raw = localStorage.getItem(TEXTURE_STORAGE_KEY); } catch (_) {}
    return normalizeTextureValue(raw) || TEXTURE_NONE;
  }

  function readTextureStrength() {
    let raw = null;
    try { raw = localStorage.getItem(TEXTURE_STRENGTH_STORAGE_KEY); } catch (_) {}
    return (raw === 'weak' || raw === 'strong') ? raw : 'normal';
  }

  function readSearchScope() {
    try {
      return localStorage.getItem(SEARCH_SCOPE_STORAGE_KEY) === 'meta' ? 'meta' : 'all';
    } catch (_) {
      return 'all';
    }
  }

  function readDarkThumbInvert() {
    try {
      return localStorage.getItem('paperdana_dark_thumbnail_invert') !== 'false';
    } catch (_) {
      return true;
    }
  }

  function normalizeThumbnailHeight(raw) {
    if (raw === 'low' || raw === 'small') return 'small';
    if (raw === 'large') return 'large';
    if (raw === 'high' || raw === 'xlarge') return 'xlarge';
    return 'medium';
  }

  function readThumbnailHeight() {
    try {
      const saved = localStorage.getItem('paperdana_thumbnail_height');
      if (saved) return normalizeThumbnailHeight(saved);
    } catch (_) {}
    return 'medium';
  }

  function readTextureScopeOffSet() {
    let raw = null;
    try { raw = localStorage.getItem(TEXTURE_SCOPE_STORAGE_KEY); } catch (_) {}
    return new Set(String(raw || '').split(',').filter(Boolean));
  }

  function syncTextureScopeAttr(enabled) {
    const root = document.documentElement;
    const offSet = readTextureScopeOffSet();
    ['bg', 'chrome', 'floating'].forEach((surface) => {
      if (enabled && offSet.has(surface)) {
        root.setAttribute(`data-texture-${surface}`, 'off');
      } else {
        root.removeAttribute(`data-texture-${surface}`);
      }
    });
  }

  function syncTextureStrengthAttr(strengthOverride) {
    const val = strengthOverride !== undefined ? strengthOverride : readTextureStrength();
    const root = document.documentElement;
    if (val === 'weak' || val === 'strong') {
      root.setAttribute('data-texture-strength', val);
    } else {
      root.removeAttribute('data-texture-strength');
    }
  }

  function safeStorageGet(key, fallback = '') {
    try {
      const v = localStorage.getItem(key);
      return v !== null ? v : fallback;
    } catch (_) {
      return fallback;
    }
  }

  function readInitialTheme() {
    try {
      return toDomThemeId(localStorage.getItem('paperdana_theme') || 'light');
    } catch (_) {
      return 'light';
    }
  }

  const state = {
    settings: {},
    allPapers: [],
    recentReadPapers: null,
    filteredPapers: [],
    renderedCount: 0,
    chunkSize: 15,
    viewMode: safeStorageGet('paperdana_mobile_view_mode', 'grid') || 'grid',
    currentTab: 'all',
    lastFeedTab: 'all',
    shelfScope: 'all',
    settingsTab: 'display',
    activeCollectionId: null,
    activeCollectionName: '',
    activeCollectionIcon: '',
    expandedColIds: new Set(),
    selectedMarkers: new Set(),
    markerMode: 'and',
    searchScope: readSearchScope(),
    searchQuery: '',
    searchCollectionId: null,
    searchCollectionName: '',
    searchCollectionIcon: '',
    searchCollectionDismissedKey: '',
    serverSearchPapers: null,
    serverSearchQuery: '',
    serverSearchScope: 'all',
    serverSearchSort: '',
    searchPassagesMap: new Map(),
    loadedSort: '',
    sortBy: safeStorageGet('paperdana_mobile_sort', 'newest') || 'newest',
    theme: readInitialTheme(),
    themeStyle: 'latte',
    darkThumbInvert: readDarkThumbInvert(),
    thumbnailHeight: readThumbnailHeight(),
    texture: readTextureValue(),
    textureStrength: readTextureStrength(),
    libraries: [],
    currentLibrary: null,
    isReadOnly: false,
    activeLibraryId: (Core && typeof Core.getStoredActiveLibraryId === 'function')
      ? Core.getStoredActiveLibraryId()
      : safeStorageGet('paperdana_active_lib_id', ''),
    activeLibraryPath: safeStorageGet('paperdana_active_lib_path', ''),
    collections: [],
    activePaperDetail: null,
    activeFullDetailPaper: null,
    notesSaveTimer: null,
    lastSyncEpoch: null,
    sheetStack: [],
  };
  state.themeStyle = readThemeStyleFor(state.theme);

  const el = {};

  const escapeHtml = Core.escapeHtml || ((str) => {
    if (!str) return '';
    return String(str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#039;');
  });

  function iconHtml(name, extraAttrs = '') {
    if (typeof global.lucideIcon === 'function') {
      return global.lucideIcon(name, extraAttrs);
    }
    return `<i data-lucide="${name}" ${extraAttrs}></i>`;
  }

  function refreshIcons(container) {
    if (global.lucide && typeof global.lucide.createIcons === 'function') {
      global.lucide.createIcons({
        root: container || document.body,
        attrs: { 'stroke-width': 2 }
      });
    }
  }

  function getMarkerLabel(type) {
    if (typeof Core.getMarkerLabel === 'function') {
      return Core.getMarkerLabel(type, state.settings?.marker_labels);
    }
    return getMarkerDefaultLabel ? getMarkerDefaultLabel(type) : '';
  }

  function renderCollectionIconHtml(iconKey, size = 16) {
    const normalized = normalizeCollectionIcon ? normalizeCollectionIcon(iconKey) : (iconKey || 'folder-open');
    if (COLLECTION_ICONS && COLLECTION_ICONS[normalized]) {
      return iconHtml(normalized, `width="${size}" height="${size}"`);
    }
    return iconHtml('folder-open', `width="${size}" height="${size}"`);
  }

  function formatAuthorDisplay(raw) {
    const s = typeof raw === 'string' ? raw.trim() : '';
    if (!s || s.toLowerCase() === 'unknown' || s === '저자 미상' || s === '(저자 미상)') return '(저자 미상)';
    return escapeHtml(s);
  }

  function formatYearDisplay(raw) {
    const s = raw !== null && raw !== undefined ? String(raw).trim() : '';
    if (!s || s.toLowerCase() === 'unknown' || s === '미상' || s === '연도 미상' || s === '(연도 미상)') return '(연도 미상)';
    return escapeHtml(s);
  }

  function getPaperJournalText(p) {
    if (!p) return '';
    if (typeof formatJournalCite === 'function') {
      const formatted = formatJournalCite(p.journal || '', p.volume || '', p.issue || '');
      if (formatted) return formatted;
    }
    const j = String(p.journal || '').trim();
    const vol = String(p.vol_short || p.volume_issue || '').trim();
    if (j && vol) return `${j} ${vol}`;
    return j || vol;
  }

  function readRecentSearches() {
    try {
      const raw = localStorage.getItem(RECENT_SEARCHES_STORAGE_KEY);
      const parsed = raw ? JSON.parse(raw) : [];
      return Array.isArray(parsed)
        ? parsed.map(x => String(x || '').trim()).filter(Boolean).slice(0, MAX_RECENT_SEARCHES)
        : [];
    } catch (_) {
      return [];
    }
  }

  function addRecentSearch(query) {
    const clean = String(query || '').trim();
    if (!clean || clean.length < 1) return readRecentSearches();
    const list = readRecentSearches().filter(item => item.toLowerCase() !== clean.toLowerCase());
    list.unshift(clean);
    const trimmed = list.slice(0, MAX_RECENT_SEARCHES);
    try { localStorage.setItem(RECENT_SEARCHES_STORAGE_KEY, JSON.stringify(trimmed)); } catch (_) {}
    return trimmed;
  }

  function removeRecentSearch(query) {
    const clean = String(query || '').trim().toLowerCase();
    const trimmed = readRecentSearches().filter(item => item.toLowerCase() !== clean);
    try { localStorage.setItem(RECENT_SEARCHES_STORAGE_KEY, JSON.stringify(trimmed)); } catch (_) {}
    return trimmed;
  }

  function clearRecentSearches() {
    try { localStorage.removeItem(RECENT_SEARCHES_STORAGE_KEY); } catch (_) {}
    return [];
  }

  function findCollectionById(colId) {
    const idNum = Number(colId);
    if (!idNum || !Array.isArray(state.collections)) return null;
    return state.collections.find(c => Number(c.id) === idNum) || null;
  }

  function formatReadingProgressLabel(paper) {
    if (!paper) return '';
    const page = Number(paper.last_read_page) || 0;
    const hasReadAt = Boolean(paper.last_read_at && String(paper.last_read_at).trim());
    if (page <= 1 && !hasReadAt) return '';
    if (page < 1) return '';
    const total = Number(paper.page_count || paper.total_pages) || 0;
    return total > 0 ? `${page}/${total}쪽` : `${page}쪽`;
  }

  function getEffectiveRecentReadDays() {
    try {
      const saved = localStorage.getItem(RECENT_READ_DAYS_STORAGE_KEY);
      if (saved === '0' || saved === '1' || saved === '7' || saved === '30') {
        return Number(saved);
      }
    } catch (_) {}
    const srv = state.settings && state.settings.recent_read_days;
    if (srv === 0 || srv === 1 || srv === 7 || srv === 30) return Number(srv);
    return 7;
  }

  function findMobilePaper(paperId) {
    const idNum = Number(paperId);
    const hasActiveSearch = Boolean((state.searchQuery || '').trim())
      && Array.isArray(state.serverSearchPapers);
    if (hasActiveSearch) {
      const fromSearch = state.serverSearchPapers.find(p => Number(p.id) === idNum);
      if (fromSearch) return fromSearch;
    }
    return (state.allPapers || []).find(p => Number(p.id) === idNum)
      || (Array.isArray(state.recentReadPapers) ? state.recentReadPapers.find(p => Number(p.id) === idNum) : null)
      || (Array.isArray(state.serverSearchPapers) ? state.serverSearchPapers.find(p => Number(p.id) === idNum) : null)
      || (state.activeFullDetailPaper && Number(state.activeFullDetailPaper.id) === idNum ? state.activeFullDetailPaper : null);
  }

  function syncPaperAcrossState(updated) {
    if (!updated || !updated.id) return;
    const idNum = Number(updated.id);
    [state.allPapers, state.recentReadPapers, state.serverSearchPapers].forEach(arr => {
      if (!Array.isArray(arr)) return;
      const idx = arr.findIndex(p => Number(p.id) === idNum);
      if (idx >= 0) {
        arr[idx] = { ...arr[idx], ...updated };
      }
    });
    if (state.activePaperDetail && Number(state.activePaperDetail.id) === idNum) {
      state.activePaperDetail = { ...state.activePaperDetail, ...updated };
    }
    if (state.activeFullDetailPaper && Number(state.activeFullDetailPaper.id) === idNum) {
      state.activeFullDetailPaper = { ...state.activeFullDetailPaper, ...updated };
    }
  }

  function removePaperFromState(paperId) {
    const idNum = Number(paperId);
    if (Array.isArray(state.allPapers)) {
      state.allPapers = state.allPapers.filter(p => Number(p.id) !== idNum);
    }
    if (Array.isArray(state.recentReadPapers)) {
      state.recentReadPapers = state.recentReadPapers.filter(p => Number(p.id) !== idNum);
    }
    if (Array.isArray(state.serverSearchPapers)) {
      state.serverSearchPapers = state.serverSearchPapers.filter(p => Number(p.id) !== idNum);
    }
    if (state.activePaperDetail && Number(state.activePaperDetail.id) === idNum) {
      state.activePaperDetail = null;
    }
    if (state.activeFullDetailPaper && Number(state.activeFullDetailPaper.id) === idNum) {
      state.activeFullDetailPaper = null;
    }
  }

  function applyTexture(value) {
    const v = normalizeTextureValue(value) || TEXTURE_NONE;
    if (v === TEXTURE_NONE) {
      document.documentElement.removeAttribute('data-texture');
    } else {
      document.documentElement.setAttribute('data-texture', v);
    }
    syncTextureScopeAttr(isTextureEnabled(v));
    syncTextureStrengthAttr(state.textureStrength);
    try {
      localStorage.setItem(TEXTURE_STORAGE_KEY, v);
    } catch (_) {}
    state.texture = v;
  }

  function applyTextureStrength(strength) {
    const valid = (strength === 'weak' || strength === 'strong') ? strength : 'normal';
    state.textureStrength = valid;
    syncTextureStrengthAttr(valid);
    try {
      if (valid === 'normal') {
        localStorage.removeItem(TEXTURE_STRENGTH_STORAGE_KEY);
      } else {
        localStorage.setItem(TEXTURE_STRENGTH_STORAGE_KEY, valid);
      }
    } catch (_) {}
  }

  function applyDarkThumbInvert(enabled) {
    const flag = Boolean(enabled);
    state.darkThumbInvert = flag;
    document.documentElement.setAttribute('data-dark-thumbnail-invert', flag ? 'true' : 'false');
    try {
      localStorage.setItem('paperdana_dark_thumbnail_invert', flag ? 'true' : 'false');
    } catch (_) {}
  }

  function applyThumbnailHeight(heightValue) {
    const valid = normalizeThumbnailHeight(heightValue);
    state.thumbnailHeight = valid;
    try {
      localStorage.setItem('paperdana_thumbnail_height', valid);
    } catch (_) {}
    if (el.paperFeed) {
      el.paperFeed.classList.remove('thumb-ratio-small', 'thumb-ratio-medium', 'thumb-ratio-large', 'thumb-ratio-xlarge');
      el.paperFeed.classList.add(`thumb-ratio-${valid}`);
    }
  }

  function setSearchScope(scope) {
    const valid = scope === 'meta' ? 'meta' : 'all';
    state.searchScope = valid;
    try {
      localStorage.setItem(SEARCH_SCOPE_STORAGE_KEY, valid);
    } catch (_) {}
  }

  function notifyViewerThemeChanged() {
    try {
      const frame = el.pdfViewerIframe;
      const modal = el.pdfViewerModal;
      if (frame && frame.contentWindow && modal && !modal.classList.contains('closed')) {
        frame.contentWindow.postMessage(
          { type: 'paperdana:theme_changed', theme: state.theme, style: state.themeStyle },
          global.location.origin
        );
      }
    } catch (_) {}
  }

  function applyTheme(themeName, subthemeOverride) {
    const validTheme = toDomThemeId(themeName);
    const validStyle = subthemeOverride !== undefined
      ? normalizeSubthemeForTheme(validTheme, subthemeOverride)
      : readThemeStyleFor(validTheme);

    state.theme = validTheme;
    state.themeStyle = validStyle;
    document.documentElement.setAttribute('data-theme', validTheme);
    document.documentElement.setAttribute('data-theme-style', validStyle);

    try {
      const metaTheme = document.querySelector('meta[name="theme-color"]');
      if (metaTheme) {
        const barColor = (THEME_BAR_COLORS[validTheme] && THEME_BAR_COLORS[validTheme][validStyle])
          || (validTheme === 'dark' ? '#141210' : '#fbf9f5');
        metaTheme.setAttribute('content', barColor);
      }
    } catch (_) {}

    if (typeof Core.syncBrandThemeIcons === 'function') {
      Core.syncBrandThemeIcons(validTheme, validStyle);
    }

    try {
      localStorage.setItem('paperdana_theme', validTheme);
      localStorage.setItem('paperdana_theme_style_' + validTheme, validStyle);
      localStorage.setItem('paperdana_theme_style', validStyle);
      document.cookie = `paperdana_theme=${validTheme}; path=/; max-age=31536000; SameSite=Lax`;
    } catch (_) {}

    const invertThumb = readDarkThumbInvert();
    state.darkThumbInvert = invertThumb;
    document.documentElement.setAttribute('data-dark-thumbnail-invert', invertThumb ? 'true' : 'false');

    notifyViewerThemeChanged();
  }

  function toggleTheme() {
    const nextTheme = isDarkTheme(state.theme) ? 'light' : 'dark';
    applyTheme(nextTheme);
  }

  function setSubtheme(styleId) {
    applyTheme(state.theme, styleId);
  }

  let toastHideTimer = null;
  let toastRemoveTimer = null;

  function getMobileToastIconHtml(type) {
    const iconMap = {
      info: iconHtml('info', 'width="16" height="16"'),
      success: iconHtml('circle-check', 'width="16" height="16"'),
      warning: iconHtml('triangle-alert', 'width="16" height="16"'),
      error: iconHtml('circle-x', 'width="16" height="16"')
    };
    return iconMap[type] || iconMap.info;
  }

  function showMobileToast(message, type = 'info', duration = 3000, actionOpt = null) {
    if (!message) return;
    if (toastHideTimer) { clearTimeout(toastHideTimer); toastHideTimer = null; }
    if (toastRemoveTimer) { clearTimeout(toastRemoveTimer); toastRemoveTimer = null; }

    const existing = document.getElementById('mobileToast');
    if (existing) existing.remove();

    const validType = ['info', 'success', 'warning', 'error'].includes(type) ? type : 'info';
    const persistent = typeof duration === 'number' && duration <= 0;
    const ms = (typeof duration === 'number' && duration > 0) ? duration : 3000;

    const toast = document.createElement('div');
    toast.id = 'mobileToast';
    toast.className = `mobile-toast is-${validType}${actionOpt ? ' has-action' : ''}`;
    toast.setAttribute('role', 'status');
    toast.setAttribute('aria-live', 'polite');

    const iconSpan = document.createElement('span');
    iconSpan.className = 'mobile-toast-icon';
    iconSpan.innerHTML = getMobileToastIconHtml(validType);
    toast.appendChild(iconSpan);

    const textSpan = document.createElement('span');
    textSpan.className = 'mobile-toast-msg';
    textSpan.textContent = message;
    toast.appendChild(textSpan);

    const dismissNow = () => {
      if (toastHideTimer) { clearTimeout(toastHideTimer); toastHideTimer = null; }
      toast.classList.remove('visible');
      toastRemoveTimer = setTimeout(() => {
        if (toast.parentNode) toast.remove();
      }, 260);
    };

    if (actionOpt && actionOpt.label && typeof actionOpt.onClick === 'function') {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'mobile-toast-action';
      btn.textContent = actionOpt.label;
      btn.addEventListener('click', async () => {
        btn.disabled = true;
        try {
          await actionOpt.onClick();
        } finally {
          if (actionOpt.keepOpen) {
            btn.disabled = false;
          } else {
            dismissNow();
          }
        }
      });
      toast.appendChild(btn);
    }

    document.body.appendChild(toast);
    refreshIcons(toast);
    requestAnimationFrame(() => toast.classList.add('visible'));

    if (!persistent) {
      toastHideTimer = setTimeout(dismissNow, ms);
    }
    return { element: toast, dismiss: dismissNow };
  }

  function createMobileProgressToast(initialMessage) {
    if (toastHideTimer) { clearTimeout(toastHideTimer); toastHideTimer = null; }
    if (toastRemoveTimer) { clearTimeout(toastRemoveTimer); toastRemoveTimer = null; }

    const existing = document.getElementById('mobileToast');
    if (existing) existing.remove();

    const toast = document.createElement('div');
    toast.id = 'mobileToast';
    toast.className = 'mobile-toast toast-has-progress is-info';
    toast.setAttribute('role', 'status');
    toast.setAttribute('aria-live', 'polite');

    const mainRowEl = document.createElement('div');
    mainRowEl.className = 'mobile-toast-main-row';

    const iconEl = document.createElement('span');
    iconEl.className = 'mobile-toast-icon';
    iconEl.innerHTML = getMobileToastIconHtml('info');

    const msgEl = document.createElement('span');
    msgEl.className = 'mobile-toast-msg';
    msgEl.textContent = initialMessage || '';

    mainRowEl.appendChild(iconEl);
    mainRowEl.appendChild(msgEl);

    const trackEl = document.createElement('div');
    trackEl.className = 'mobile-toast-progress-track';
    const barEl = document.createElement('div');
    barEl.className = 'mobile-toast-progress-bar';
    trackEl.appendChild(barEl);

    toast.appendChild(mainRowEl);
    toast.appendChild(trackEl);
    document.body.appendChild(toast);
    refreshIcons(toast);
    requestAnimationFrame(() => toast.classList.add('visible'));

    let finished = false;
    const dismiss = () => {
      if (toastHideTimer) { clearTimeout(toastHideTimer); toastHideTimer = null; }
      if (finished && !toast.isConnected) return;
      finished = true;
      toast.classList.remove('visible');
      toastRemoveTimer = setTimeout(() => {
        if (toast.parentNode) toast.remove();
      }, 260);
    };

    return {
      element: toast,
      update(message, percent) {
        if (finished || !toast.isConnected) return;
        if (message !== undefined) msgEl.textContent = message;
        if (percent === null) {
          trackEl.hidden = true;
          barEl.classList.remove('is-indeterminate');
        } else if (percent === 'indeterminate') {
          trackEl.hidden = false;
          barEl.classList.add('is-indeterminate');
        } else if (percent !== undefined) {
          trackEl.hidden = false;
          barEl.classList.remove('is-indeterminate');
          const clamped = Math.max(0, Math.min(100, Number(percent) || 0));
          barEl.style.width = `${clamped}%`;
        }
      },
      complete(finalMessage, type = 'success', duration = 3000, actionOpt = null) {
        if (finished || !toast.isConnected) {
          showMobileToast(finalMessage, type, duration, actionOpt);
          return;
        }
        finished = true;
        const validType = ['info', 'success', 'warning', 'error'].includes(type) ? type : 'success';
        toast.className = `mobile-toast is-${validType}${actionOpt ? ' has-action' : ''} visible`;
        iconEl.innerHTML = getMobileToastIconHtml(validType);
        msgEl.textContent = finalMessage || '';
        trackEl.hidden = true;
        barEl.classList.remove('is-indeterminate');
        refreshIcons(toast);

        if (actionOpt && actionOpt.label && typeof actionOpt.onClick === 'function') {
          const btn = document.createElement('button');
          btn.type = 'button';
          btn.className = 'mobile-toast-action';
          btn.textContent = actionOpt.label;
          btn.addEventListener('click', async () => {
            btn.disabled = true;
            try {
              await actionOpt.onClick();
            } finally {
              if (actionOpt.keepOpen) {
                btn.disabled = false;
              } else {
                dismiss();
              }
            }
          });
          mainRowEl.appendChild(btn);
        }

        const ms = (typeof duration === 'number' && duration > 0) ? duration : 3000;
        if (typeof duration !== 'number' || duration > 0) {
          toastHideTimer = setTimeout(dismiss, ms);
        }
      },
      dismiss
    };
  }

  global.showToast = showMobileToast;
  global.createProgressToast = createMobileProgressToast;

  async function copyTextToClipboard(text) {
    if (!text) return false;
    if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
      try {
        await navigator.clipboard.writeText(text);
        return true;
      } catch (_) {}
    }
    try {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.setAttribute('readonly', '');
      ta.style.position = 'fixed';
      ta.style.top = '0';
      ta.style.left = '-9999px';
      ta.style.opacity = '0';
      ta.style.fontSize = '16px';
      document.body.appendChild(ta);
      ta.focus({ preventScroll: true });
      ta.select();
      try { ta.setSelectionRange(0, text.length); } catch (_) {}
      const ok = document.execCommand('copy');
      ta.remove();
      return Boolean(ok);
    } catch (_) {
      return false;
    }
  }

  function resolveActiveCitationTemplate() {
    const active = state.settings?.active_citation_format;
    const customs = Array.isArray(state.settings?.custom_citation_formats)
      ? state.settings.custom_citation_formats
      : [];
    if (active && typeof active === 'string') {
      const found = customs.find(c => c && (c.id === active || c.name === active));
      if (found && found.template) return found.template;
      if (active.includes('{')) return active;
    }
    return DEFAULT_CITATION_TEMPLATE;
  }

  async function copyPaperCitation(paperId) {
    try {
      const template = resolveActiveCitationTemplate();
      const res = await fetch('/api/citations/render', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ template, paper_id: Number(paperId) })
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.rendered) {
        throw new Error(data.detail || '인용문 생성 실패');
      }
      const copied = await copyTextToClipboard(data.rendered);
      if (copied) {
        showMobileToast('서지정보가 복사되었습니다.', 'success');
      } else {
        showMobileToast(data.rendered, 'info', 5000);
      }
    } catch (err) {
      showMobileToast((err && err.message) || '서지정보 복사에 실패했습니다.', 'error');
    }
  }

  async function sharePaperPdf(paperId, filename) {
    if (typeof Core.hasCapability === 'function' && !Core.hasCapability('export_library')) {
      showMobileToast('공유 권한이 없습니다.', 'warning');
      return;
    }
    const paper = findMobilePaper(paperId);
    if (paper && paper.is_missing) {
      showMobileToast('원본 PDF 파일이 누락되어 공유할 수 없습니다.', 'warning');
      return;
    }
    const fallbackFilename = filename || (paper && paper.filename) || `paper_${paperId}.pdf`;
    const canWebShare = Boolean(
      typeof navigator !== 'undefined' &&
      typeof navigator.share === 'function' &&
      typeof navigator.canShare === 'function'
    );
    if (!canWebShare) {
      downloadOrSharePaperPdf(paperId, fallbackFilename);
      return;
    }
    try {
      const dlUrl = (typeof Core.withLibParam === 'function')
        ? Core.withLibParam(`/api/papers/${paperId}/download`)
        : `/api/papers/${paperId}/download`;
      const resp = await fetch(dlUrl);
      if (!resp.ok) throw new Error('PDF를 불러오지 못했습니다.');
      const blob = await resp.blob();
      const file = new File([blob], fallbackFilename, { type: 'application/pdf' });
      if (navigator.canShare({ files: [file] })) {
        await navigator.share({
          title: (paper && paper.title) || fallbackFilename,
          files: [file],
        });
        return;
      }
      downloadOrSharePaperPdf(paperId, fallbackFilename);
    } catch (err) {
      if (err && err.name === 'AbortError') return;
      downloadOrSharePaperPdf(paperId, fallbackFilename);
    }
  }

  function downloadOrSharePaperPdf(paperId, filename) {
    if (typeof Core.hasCapability === 'function' && !Core.hasCapability('export_library')) {
      showMobileToast('다운로드 권한이 없습니다.', 'warning');
      return;
    }
    const paper = findMobilePaper(paperId);
    if (paper && paper.is_missing) {
      showMobileToast('원본 PDF 파일이 누락되어 다운로드할 수 없습니다.', 'warning');
      return;
    }
    const dlUrl = `/api/papers/${paperId}/download`;
    const fallbackFilename = filename || (paper && paper.filename) || `paper_${paperId}.pdf`;
    if (typeof Core.downloadApiFile === 'function') {
      Core.downloadApiFile(dlUrl, { fallbackFilename });
      return;
    }
    const a = document.createElement('a');
    a.href = (typeof Core.withLibParam === 'function') ? Core.withLibParam(dlUrl) : dlUrl;
    a.download = fallbackFilename;
    a.rel = 'noopener noreferrer';
    document.body.appendChild(a);
    a.click();
    a.remove();
  }

  function handleMobileLibraryUnavailable(reason) {
    if (global._handlingMobileLibraryUnavailable) return;
    global._handlingMobileLibraryUnavailable = true;
    try { sessionStorage.removeItem('paperdana_tab_lib_id'); } catch (_) {}
    try { localStorage.removeItem('paperdana_active_lib_id'); } catch (_) {}
    const msg = reason === 'access_denied'
      ? '현재 서재의 원격 공유가 해제되어 접근 가능한 서재로 이동합니다.'
      : '이 서재를 찾을 수 없어 접근 가능한 서재로 이동합니다.';
    showMobileToast(msg, 'warning', 3500);
    setTimeout(() => global.location.reload(), 600);
  }

  if (Core && typeof Core.registerFetchInterceptor === 'function') {
    Core.registerFetchInterceptor({
      name: 'mobileLibraryGuard',
      onRequest(ctx) {
        const urlStr = ctx.url || '';
        const isApi = Boolean(ctx && (ctx.isApiReq || urlStr.startsWith('/api/')));
        if (isApi) {
          const curLibId = state.activeLibraryId
            || (state.currentLibrary?.id)
            || (Core && typeof Core.getStoredActiveLibraryId === 'function' ? Core.getStoredActiveLibraryId() : '')
            || safeStorageGet('paperdana_active_lib_id', '');
          const curLibPath = state.activeLibraryPath || (state.currentLibrary?.path) || safeStorageGet('paperdana_active_lib_path', '');

          const safeLibId = curLibId ? encodeURIComponent(String(curLibId).trim()) : '';
          const safeLibPath = curLibPath ? encodeURIComponent(String(curLibPath).trim()) : '';

          if (safeLibId) ctx.headers['X-Paperdana-Library-Id'] = safeLibId;
          if (safeLibPath) ctx.headers['X-Paperdana-Library-Path'] = safeLibPath;
        }
      },
      async onResponse(res, ctx) {
        const urlStr = ctx.url || '';
        const isApi = Boolean(ctx && (ctx.isApiReq || urlStr.startsWith('/api/')));
        if (isApi && res.status === 409) {
          try {
            const clone = res.clone();
            const errJson = await clone.json();
            if (errJson && errJson.error_code === 'LIBRARY_MISMATCH') {
              handleMobileLibraryUnavailable('not_found');
            }
          } catch (_) {}
        }
        if (isApi && res.status === 404) {
          try {
            const clone404 = res.clone();
            const err404 = await clone404.json();
            if (err404 && err404.error_code === 'LIBRARY_NOT_FOUND') {
              handleMobileLibraryUnavailable('not_found');
            }
          } catch (_) {}
        }
        if (isApi && res.status === 403) {
          try {
            const clone403 = res.clone();
            const err403 = await clone403.json();
            if (err403 && err403.error_code === 'LIBRARY_ACCESS_DENIED') {
              handleMobileLibraryUnavailable('access_denied');
            }
          } catch (_) {}
        }
      }
    });
  }

  // ==========================================================================
  // Multi-Layer Overlay History Stack (preserves detail -> sheet/editmeta/pdf)
  // ==========================================================================
  const historyCtrl = {
    isHandlingPopState: false,
    ignoreNextPopState: false,
    pendingReplaceOverlay: null,
    stack: [],
  };

  function pushOverlayHistoryState(overlayType, opts = {}) {
    if (historyCtrl.isHandlingPopState && !opts.force) return;
    try {
      if (historyCtrl.pendingReplaceOverlay) {
        const prevType = historyCtrl.pendingReplaceOverlay;
        historyCtrl.pendingReplaceOverlay = null;
        const idx = historyCtrl.stack.lastIndexOf(prevType);
        if (idx >= 0) {
          historyCtrl.stack[idx] = overlayType;
        } else {
          historyCtrl.stack.push(overlayType);
        }
        global.history.replaceState({ paperdanaOverlay: overlayType, depth: historyCtrl.stack.length }, '');
        return;
      }
      const top = historyCtrl.stack[historyCtrl.stack.length - 1];
      if (!opts.force && top === overlayType && global.history.state && global.history.state.paperdanaOverlay === overlayType) {
        return;
      }
      if (top !== overlayType || opts.force) {
        if (top !== overlayType) historyCtrl.stack.push(overlayType);
      }
      global.history.pushState({ paperdanaOverlay: overlayType, depth: historyCtrl.stack.length }, '');
    } catch (_) {}
  }

  function popOverlayHistoryIfNeeded(overlayType, opts = {}) {
    if (opts.replaceHistory) {
      historyCtrl.pendingReplaceOverlay = overlayType;
      return;
    }
    const idx = historyCtrl.stack.lastIndexOf(overlayType);
    if (idx >= 0) historyCtrl.stack.splice(idx, 1);
    if (historyCtrl.isHandlingPopState || opts.skipHistory) {
      return;
    }
    try {
      const curState = global.history.state;
      if (curState && curState.paperdanaOverlay === overlayType) {
        historyCtrl.ignoreNextPopState = true;
        global.history.back();
      }
    } catch (_) {}
  }

  function popOverlayHistoryLayers(overlayTypes) {
    if (!Array.isArray(overlayTypes) || overlayTypes.length === 0) return;
    let poppedCount = 0;
    overlayTypes.forEach((t) => {
      const idx = historyCtrl.stack.lastIndexOf(t);
      if (idx >= 0) {
        historyCtrl.stack.splice(idx, 1);
        poppedCount += 1;
      }
    });
    if (historyCtrl.isHandlingPopState || poppedCount <= 0) return;
    try {
      const curState = global.history.state;
      if (curState && curState.paperdanaOverlay) {
        historyCtrl.ignoreNextPopState = true;
        global.history.go(-poppedCount);
      }
    } catch (_) {}
  }

  global.MobileApp = Object.assign(global.MobileApp || {}, {
    Core,
    THEMES,
    SUBTHEMES_BY_THEME,
    SORT_OPTIONS,
    TEXTURE_PRESETS: TEXTURE_PRESETS || [],
    TEXTURE_NONE: TEXTURE_NONE || 'none',
    SUBCOL_STORAGE_KEY,
    RECENT_READ_DAYS_STORAGE_KEY,
    RECENT_SEARCHES_STORAGE_KEY,
    getEffectiveRecentReadDays,
    state,
    el,
    historyCtrl,
    escapeHtml,
    safeExternalHref: safeExternalHref || ((u) => (/^https?:\/\//i.test(String(u || '').trim()) ? escapeHtml(u) : '#')),
    iconHtml,
    refreshIcons,
    getMarkerName: getMarkerName || ((t) => t),
    getMarkerLabel,
    getMemoSearchTerms: getMemoSearchTerms || (() => []),
    getReaderHighlightTerms: getReaderHighlightTerms || ((q) => q || ''),
    isMemoHit: isMemoHit || (() => false),
    splitAuthors: splitAuthors || ((raw) => (raw ? [String(raw).trim()] : [])),
    formatBiblioYear: formatBiblioYear || ((y) => (y ? String(y) : '')),
    formatDateTimeString: formatDateTimeString || ((d) => d || '-'),
    renderCollectionIconHtml,
    findCollectionById,
    formatReadingProgressLabel,
    readRecentSearches,
    addRecentSearch,
    removeRecentSearch,
    clearRecentSearches,
    formatAuthorDisplay,
    formatYearDisplay,
    getPaperJournalText,
    formatCardVenue: formatCardVenue || ((p) => {
      if (!p) return '';
      const dt = String(p.doc_type || '').trim().toLowerCase();
      return (dt === 'book' || dt === 'monograph') ? String(p.publisher || '').trim() : getPaperJournalText(p);
    }),
    findMobilePaper,
    syncPaperAcrossState,
    removePaperFromState,
    formatFileSize: formatFileSize || ((b) => `${b || 0} B`),
    applyTexture,
    applyTextureStrength,
    applyDarkThumbInvert,
    applyThumbnailHeight,
    normalizeThumbnailHeight,
    setSearchScope,
    applyTheme,
    toggleTheme,
    setSubtheme,
    isDarkTheme,
    showMobileToast,
    createMobileProgressToast,
    copyTextToClipboard,
    copyPaperCitation,
    downloadOrSharePaperPdf,
    sharePaperPdf,
    buildPdfJsViewerUrl,
    pushOverlayHistoryState,
    popOverlayHistoryIfNeeded,
    popOverlayHistoryLayers,
    safeStorageGet,
  });
})(window);
