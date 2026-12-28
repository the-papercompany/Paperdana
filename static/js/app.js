function loadExpandedCollections() {
  try {
    const raw = localStorage.getItem('paperdana_expanded_collections');
    if (raw) {
      const arr = JSON.parse(raw);
      if (Array.isArray(arr)) {
        return new Set(arr.map(Number));
      }
    }
  } catch (e) {
    console.warn('Failed to load expanded collections from localStorage:', e);
  }
  return new Set();
}

function saveExpandedCollections() {
  try {
    localStorage.setItem(
      'paperdana_expanded_collections',
      JSON.stringify(Array.from(state.expandedCollectionIds))
    );
  } catch (e) {
    console.warn('Failed to save expanded collections to localStorage:', e);
  }
}

let state = {
  // Cross-Vault Collision Guard (URL ?lib= > sessionStorage tab > localStorage last)
  activeLibraryId: (window.PaperdanaCore && typeof window.PaperdanaCore.getStoredActiveLibraryId === 'function')
    ? window.PaperdanaCore.getStoredActiveLibraryId()
    : (localStorage.getItem('paperdana_active_lib_id') || ''),
  activeLibraryPath: (function () {
    try { return sessionStorage.getItem('paperdana_tab_lib_path') || localStorage.getItem('paperdana_active_lib_path') || ''; }
    catch (_) { return localStorage.getItem('paperdana_active_lib_path') || ''; }
  })(),

  papers: [],
  selectedPaper: null,
  searchQuery: '',
  sortBy: 'newest',
  selectedMarkers: new Set(),
  markerMode: 'and',
  suggestedNames: [],

  // Multi-Selection & Bulk Actions
  selectedPaperIds: new Set(),
  lastSelectedPaperId: null,

  // Right Sidebar Auto-Peek
  // 기본값 수동(false): 직접 켠 기기에 저장된 'true' 만 자동으로 동작한다
  autoExpandRightSidebar: (localStorage.getItem('paperdana_auto_expand_right_sidebar') === 'true'),
  isRightSidebarAutoPeeking: false,
  prevRightSidebarStageBeforeAutoPeek: null,
  // 검색 기반 Auto-Peek 억제: 수동 모드에서 검색 스니펫으로 인스펙터를 펼친 뒤
  // 사용자가 직접 접으면, 같은 검색어 세션 동안 다시 강제로 열지 않는다 (v0.13.4)
  searchPeekSuppressedQuery: '',

  // Collections
  collections: [],
  activeCollectionId: null, // null: all, -1: uncategorized, >0: collection id
  activeCollection: null,
  onlyRecentRead: false,
  expandedCollectionIds: loadExpandedCollections(),

  // User Settings & Management Views (settings | addons | help)
  settings: null,
  originalTheme: null,
  settingsOpenedFromApp: false,
  managementOpenedFromApp: false,
  previousLibraryHash: '#library',
  previousView: 'library',
  pendingSettingsAction: null,
  isExitingSettingsThroughHistory: false,
  isExitingManagementThroughHistory: false,

  // Main View Navigation
  currentView: 'library', // 'library' | 'detail' | 'settings'
  lastSyncEpoch: null,
};
window.state = state;

// [Client Instance Identification for Multi-Device Sync Isolation]
const CLIENT_INSTANCE_ID = (function() {
  try {
    const cached = sessionStorage.getItem('pd_client_instance_id');
    if (cached) return cached;
    const generated = 'cli_' + Math.random().toString(36).substring(2, 10) + '_' + Date.now().toString(36);
    sessionStorage.setItem('pd_client_instance_id', generated);
    return generated;
  } catch (_) {
    return 'cli_' + Math.random().toString(36).substring(2, 10) + '_' + Date.now().toString(36);
  }
})();
window.CLIENT_INSTANCE_ID = CLIENT_INSTANCE_ID;

// FE-02 (261107): X-Paperdana-Client-Id 부착은 PaperdanaCore.paperdanaFetch 내장 스테이지에서 일괄 처리한다.

// ==============================================================================
// Paperdana Store - Single Source of Truth for Active Library State (FE-03)
// ==============================================================================
window.PaperdanaStore = {
  getActiveLibraryId() {
    return state.activeLibraryId
      || (typeof libraryState !== 'undefined' && libraryState?.current?.id)
      || (window.PaperdanaCore && typeof window.PaperdanaCore.getStoredActiveLibraryId === 'function' ? window.PaperdanaCore.getStoredActiveLibraryId() : '')
      || localStorage.getItem('paperdana_active_lib_id')
      || '';
  },
  getActiveLibraryPath() {
    return state.activeLibraryPath
      || (typeof libraryState !== 'undefined' && libraryState?.current?.path)
      || (function () { try { return sessionStorage.getItem('paperdana_tab_lib_path') || ''; } catch (_) { return ''; } })()
      || localStorage.getItem('paperdana_active_lib_path')
      || '';
  },
  setActiveLibrary(lib) {
    const id = (lib && lib.id) || '';
    const path = (lib && lib.path) || '';
    state.activeLibraryId = id;
    state.activeLibraryPath = path;
    if (typeof libraryState !== 'undefined' && libraryState) {
      if (!libraryState.current) libraryState.current = {};
      libraryState.current.id = id;
      libraryState.current.path = path;
    }
    if (window.PaperdanaCore && typeof window.PaperdanaCore.setStoredActiveLibraryId === 'function') {
      window.PaperdanaCore.setStoredActiveLibraryId(id, path);
    } else {
      if (id) localStorage.setItem('paperdana_active_lib_id', id);
      if (path) localStorage.setItem('paperdana_active_lib_path', path);
    }
  }
};

// ==============================================================================
// Global Paperdana Fetch Interceptor with Cross-Vault Collision Guard (FE-02, FE-05, FE-14)
// ==============================================================================
if (window.PaperdanaCore && typeof window.PaperdanaCore.registerFetchInterceptor === 'function') {
  window.PaperdanaCore.registerFetchInterceptor({
    name: 'desktopLibraryGuard',
    onRequest(ctx) {
      const urlStr = ctx.url || '';
      const isApi = Boolean(ctx && (ctx.isApiReq || urlStr.startsWith('/api/')));
      if (isApi) {
        const curLibId = window.PaperdanaStore.getActiveLibraryId();
        const curLibPath = window.PaperdanaStore.getActiveLibraryPath();

        // HTTP headers can only contain ISO-8859-1 (byte) characters. Paths with Korean/Unicode must be percent-encoded.
        const safeLibId = curLibId ? encodeURIComponent(String(curLibId).trim()) : '';
        const safeLibPath = curLibPath ? encodeURIComponent(String(curLibPath).trim()) : '';

        if (safeLibId) ctx.headers['X-Paperdana-Library-Id'] = safeLibId;
        if (safeLibPath) ctx.headers['X-Paperdana-Library-Path'] = safeLibPath;
        ctx.headers['X-Paperdana-Client'] = 'web';
      }
    },
    async onResponse(res, ctx) {
      const urlStr = ctx.url || '';
      const apiPath = (ctx && ctx.pathname) || urlStr;
      const isApi = Boolean(ctx && (ctx.isApiReq || urlStr.startsWith('/api/')));

      // Active library header handling on successful responses (FE-05, DAT-01, Multi-Library)
      //
      // 다중 서재 동시 서빙 구조에서는 다른 탭·기기가 서재를 바꿔도 이 창의 서재는 바뀌지 않는다.
      // 단, 부팅 전이거나 이 창이 직접 서재를 전환·생성·복원한 경우에만 서버 응답의 서재 ID 를 채택하고,
      // 그 외에는 이 창의 state.activeLibraryId 를 덮어쓰지 않아 교차 서재 가드를 유지한다.
      if (res.ok && isApi) {
        try {
          const isPublicLibraryAgnostic = apiPath.startsWith('/api/auth/')
            || apiPath === '/api/version'
            || apiPath === '/api/system/ping';
          if (!isPublicLibraryAgnostic) {
            const activeHeaderId = res.headers.get('X-Paperdana-Active-Library-Id');
            const activeHeaderPath = res.headers.get('X-Paperdana-Active-Library-Path');
            const isOwnLibraryAction = !!window._isSwitchingLibrary
              || apiPath.startsWith('/api/libraries')
              || apiPath.startsWith('/api/backups')
              || apiPath.startsWith('/api/system/recovery');
            const isBootPhase = !(typeof libraryState !== 'undefined' && libraryState && libraryState.current && libraryState.current.id);
            const canAdopt = !state.activeLibraryId || isBootPhase || isOwnLibraryAction;

            if (activeHeaderId && activeHeaderId !== state.activeLibraryId && canAdopt) {
              state.activeLibraryId = activeHeaderId;
              if (window.PaperdanaCore && typeof window.PaperdanaCore.setStoredActiveLibraryId === 'function') {
                window.PaperdanaCore.setStoredActiveLibraryId(activeHeaderId);
              } else {
                try { localStorage.setItem('paperdana_active_lib_id', activeHeaderId); } catch (_) { }
              }
            }
            if (activeHeaderPath && (canAdopt || activeHeaderId === state.activeLibraryId)) {
              const decodedPath = decodeURIComponent(activeHeaderPath);
              if (decodedPath !== state.activeLibraryPath) {
                state.activeLibraryPath = decodedPath;
                try { sessionStorage.setItem('paperdana_tab_lib_path', decodedPath); } catch (_) { }
                try { localStorage.setItem('paperdana_active_lib_path', decodedPath); } catch (_) { }
              }
            }
          }
        } catch (_) { }
      }

      // 원격 공유 해제(403 LIBRARY_ACCESS_DENIED / NO_SHARED_LIBRARY) 처리
      if (isApi && res.status === 403 && !window._isSwitchingLibrary) {
        try {
          const clone403 = res.clone();
          const err403 = await clone403.json();
          if (err403 && err403.error_code === 'LIBRARY_ACCESS_DENIED') {
            handleLibraryUnavailable('access_denied');
          } else if (err403 && err403.error_code === 'NO_SHARED_LIBRARY') {
            handleLibraryUnavailable('no_shared');
          }
        } catch (_) { }
      }

      // 서재 폴더 삭제·이동(404 LIBRARY_NOT_FOUND) 처리
      if (isApi && res.status === 404 && !window._isSwitchingLibrary) {
        try {
          const clone404 = res.clone();
          const err404 = await clone404.json();
          if (err404 && err404.error_code === 'LIBRARY_NOT_FOUND') {
            handleLibraryUnavailable('not_found');
          }
        } catch (_) { }
      }

      if (isApi && res.status === 409) {
        try {
          const clone = res.clone();
          const errJson = await clone.json();
          if (errJson && errJson.error_code === 'LIBRARY_MISMATCH') {
            if (!window._isSwitchingLibrary && !window._isPromptingAdminAuth) {
              handleLibraryMismatchConflict(errJson);
            }
          }
        } catch (_) { }
      }

      // 503 DB_CORRUPTED 감지 시 데이터베이스 복구 모달 호출 (P1-5)
      if (urlStr.startsWith('/api/') && res.status === 503) {
        try {
          const clone = res.clone();
          const errJson = await clone.json();
          if (errJson && errJson.error_code === 'DB_CORRUPTED') {
            if (typeof showDbRecoveryModal === 'function') {
              showDbRecoveryModal(errJson.detail);
            } else if (typeof window.showDbRecoveryModal === 'function') {
              window.showDbRecoveryModal(errJson.detail);
            }
          }
        } catch (_) { }
      }

      // 원격 세션 인증 만료 또는 비밀번호 변경으로 인한 401 Unauthorized 감지 시 재인증 모달 호출
      if (urlStr.startsWith('/api/') && res.status === 401 && !res._authPrompted) {
        if (!urlStr.startsWith('/api/auth/') && !urlStr.startsWith('/api/settings/check-port')) {
          if (typeof promptAdminAuthModal === 'function' && !window._isPrompting401) {
            window._isPrompting401 = true;
            setTimeout(async () => {
              try {
                const entered = await promptAdminAuthModal();
                if (entered) {
                  if (typeof loadLibraries === 'function') await loadLibraries();
                  if (typeof loadSettings === 'function') await loadSettings();
                  if (typeof loadCollections === 'function') loadCollections();
                  if (typeof loadPapers === 'function') await loadPapers();
                  if (typeof loadStats === 'function') loadStats();
                }
              } catch (_) {
              } finally {
                window._isPrompting401 = false;
              }
            }, 100);
          }
        }
      }
    }
  });
}

// ==============================================================================
// Multi-Library Unavailable Handler (공유 해제 403 · 서재 삭제/이동 404/409)
// ==============================================================================
// 다중 서재 동시 서빙에서는 타 창·기기의 서재 전환이 이 창에 영향을 주지 않는다.
// 현재 서재 자체가 공유 해제(403)되거나 디스크에서 삭제/이동(404/409)된 경우에만
// 미저장 메모를 먼저 브라우저에 보관하고 접근 가능한 서재로 안전하게 이동한다.
let _libraryUnavailableHandled = false;
const LIBRARY_DRIFT_BACKUP_KEY = 'paperdana_library_drift_notes_backup';

function collectUnsavedNotesForLibraryDrift() {
  const items = [];
  try {
    if (state.selectedPaper && dom.notesInput && state.selectedPaper.notes !== undefined) {
      const val = dom.notesInput.value || '';
      if (val !== (state.selectedPaper.notes || '')) {
        items.push({ source: 'detail', paper_id: state.selectedPaper.id, title: state.selectedPaper.title || '', notes: val });
      }
    }
    const readerDirty = (typeof readerNotesDirty !== 'undefined') && readerNotesDirty;
    if (readerDirty && dom.readerNotesTextarea) {
      const isReaderColTab = (typeof readerNotesActiveTab !== 'undefined') && readerNotesActiveTab === 'collection';
      if (isReaderColTab) {
        const colId = (typeof readerActiveColId !== 'undefined') ? readerActiveColId : null;
        if (colId) {
          const colObj = (state.collections || []).find(c => Number(c.id) === Number(colId));
          items.push({ source: 'reader_collection', collection_id: colId, title: (colObj && colObj.name) || '', notes: dom.readerNotesTextarea.value || '' });
        }
      } else if (typeof currentReaderPaper !== 'undefined' && currentReaderPaper) {
        items.push({ source: 'reader', paper_id: currentReaderPaper.id, title: currentReaderPaper.title || '', notes: dom.readerNotesTextarea.value || '' });
      }
    }
  } catch (_) { }
  return items;
}

function backupUnsavedNotesBeforeLibraryDrift(items) {
  if (!items.length) return;
  const backup = { saved_at: new Date().toISOString(), library_id: state.activeLibraryId || '', items };
  try { localStorage.setItem(LIBRARY_DRIFT_BACKUP_KEY, JSON.stringify(backup)); } catch (_) { }
}

function redirectToAvailableLibrary(fallbackLibraryId = '', fallbackLibraryPath = '') {
  const nextId = String(fallbackLibraryId || '').trim();
  const nextPath = String(fallbackLibraryPath || '').trim();
  state.activeLibraryId = nextId;
  state.activeLibraryPath = nextPath;
  if (nextId && window.PaperdanaCore && typeof window.PaperdanaCore.setStoredActiveLibraryId === 'function') {
    window.PaperdanaCore.setStoredActiveLibraryId(nextId, nextPath);
  } else {
    try {
      if (nextId) sessionStorage.setItem('paperdana_tab_lib_id', nextId);
      else sessionStorage.removeItem('paperdana_tab_lib_id');
    } catch (_) { }
    try {
      if (nextPath) sessionStorage.setItem('paperdana_tab_lib_path', nextPath);
      else sessionStorage.removeItem('paperdana_tab_lib_path');
    } catch (_) { }
    try {
      if (nextId) localStorage.setItem('paperdana_active_lib_id', nextId);
      else localStorage.removeItem('paperdana_active_lib_id');
    } catch (_) { }
    try {
      if (nextPath) localStorage.setItem('paperdana_active_lib_path', nextPath);
      else localStorage.removeItem('paperdana_active_lib_path');
    } catch (_) { }
  }
  if (typeof reloadToLibraryMain === 'function') {
    reloadToLibraryMain(250);
  } else {
    window._isSwitchingLibrary = true;
    setTimeout(() => { window.location.reload(); }, 250);
  }
}

function handleLibraryUnavailable(reason, opts = {}) {
  if (window._isSwitchingLibrary || _libraryUnavailableHandled) return;
  _libraryUnavailableHandled = true;

  const unsaved = collectUnsavedNotesForLibraryDrift();
  backupUnsavedNotesBeforeLibraryDrift(unsaved);

  const fallbackId = opts.fallbackLibraryId || '';
  const fallbackPath = opts.fallbackLibraryPath || '';

  if (reason === 'no_shared') {
    try { sessionStorage.removeItem('paperdana_tab_lib_id'); } catch (_) { }
    try { sessionStorage.removeItem('paperdana_tab_lib_path'); } catch (_) { }
    if (typeof showToast === 'function') {
      showToast('현재 원격으로 공유된 서재가 없습니다.', 'info');
    }
    setTimeout(() => { _libraryUnavailableHandled = false; }, 5000);
    return;
  }

  const isAccessDenied = (reason === 'access_denied');
  // 공유 해제 시 미저장 메모가 없으면 토스트 안내 후 즉시 접근 가능한 서재로 이동
  if (isAccessDenied && !unsaved.length) {
    if (typeof showToast === 'function') {
      showToast('현재 서재의 원격 공유가 해제되어 접근 가능한 서재로 이동합니다.', 'warning');
    }
    redirectToAvailableLibrary(fallbackId, fallbackPath);
    return;
  }

  if (typeof openSystemConfirmModal !== 'function') {
    redirectToAvailableLibrary(fallbackId, fallbackPath);
    return;
  }

  const myName = (typeof libraryState !== 'undefined' && libraryState?.current?.name)
    || localStorage.getItem('paperdana_current_lib_name') || '이 창의 서재';
  const title = isAccessDenied ? '서재 공유 해제됨' : '서재를 찾을 수 없음';
  const subtitle = isAccessDenied
    ? '이 서재의 원격 공유가 해제되었습니다.'
    : '이 창에서 열려 있던 서재가 삭제되었거나 이동되었습니다.';
  const notesLine = unsaved.length
    ? `<div>작성 중이던 메모 ${unsaved.length}건은 이 브라우저에 임시 보관했습니다.</div>`
    : '';
  const bodyHtml = `
    <div style="display: flex; flex-direction: column; gap: 0.75rem; line-height: 1.5; font-size: 0.9rem; color: var(--text-main);">
      <div style="background: var(--bg-secondary); padding: 0.75rem 1rem; border-radius: var(--radius-paper-md); border: 1px solid var(--border-subtle);">
        • <strong>현재 서재:</strong> <span style="color: var(--accent-blue); font-weight: 600;">${escapeHtml(myName)}</span>
      </div>
      <div style="font-size: 0.84rem; color: var(--text-dim); display: flex; flex-direction: column; gap: 0.3rem;">
        <div>${isAccessDenied ? '접근 가능한 다른 공유 서재로 이동합니다.' : '계속 작업하려면 접근 가능한 다른 서재로 이동해 주세요.'}</div>
        ${notesLine}
      </div>
    </div>
  `;

  openSystemConfirmModal({
    title,
    subtitle,
    body: bodyHtml,
    confirmText: '접근 가능한 서재로 이동',
    confirmClass: 'btn-primary',
    showCancel: false,
    onConfirm: () => {
      redirectToAvailableLibrary(fallbackId, fallbackPath);
    },
    onCancel: () => {
      _libraryUnavailableHandled = false;
    },
  });
}
window.handleLibraryUnavailable = handleLibraryUnavailable;

// ==============================================================================
// Unsaved Annotations & Settings Tab Close Guard (FE-02)
// ==============================================================================
window.addEventListener('beforeunload', (e) => {
  if (window._isSwitchingLibrary || window._isBypassingUnloadGuard || window._isSystemRestarting) return;
  const hasUnsavedAnnotations = (typeof hasAnyUnsavedReaderAnnotations === 'function')
    ? hasAnyUnsavedReaderAnnotations()
    : ((typeof hasUnsavedReaderAnnotations === 'function') && hasUnsavedReaderAnnotations());
  const hasUnsavedSettings = (typeof hasSettingsChanged === 'function') && hasSettingsChanged({ includeBackgroundTab: true });
  const hasUnsavedAddonPage = !!(window.Addons && typeof window.Addons.hasAnyDirtyPage === 'function' && window.Addons.hasAnyDirtyPage());
  if (hasUnsavedAnnotations || hasUnsavedSettings || hasUnsavedAddonPage) {
    e.preventDefault();
    e.returnValue = '';
    return '';
  }
});

// [Modularized] SAMPLE_PAPERS has been moved to static/js/modules/citations.js

const SAMPLE_PAPER_DATA = SAMPLE_PAPERS[0];

const DEFAULT_CITATION_PRESETS = {
  "preset_default": {
    id: "preset_default",
    name: "기본",
    template: "{저자}, 「{제목}」, 『{학술지}』 {권호_단축}, {발행처}, {연도}",
    is_preset: true
  }
};

const DEFAULT_FILENAME_PRESETS = {
  "preset_default": {
    id: "preset_default",
    name: "기본",
    template: "{저자} ({연도}) - {제목}",
    is_preset: true
  }
};

function sanitizeFilenameJS(name, maxLen = 200) {
  if (!name) return "논문.pdf";
  let stem = String(name).replace(/\.pdf$/i, '');
  let cleanStem = stem.replace(/[\\/*?:"<>|\x00-\x1f]/g, '');
  cleanStem = cleanStem.replace(/[ \t]+/g, ' ').trim().replace(/^[. ]+|[. ]+$/g, '');
  if (!cleanStem) cleanStem = "논문";
  cleanStem = cleanStem.slice(0, maxLen).replace(/^[. ]+|[. ]+$/g, '');
  return `${cleanStem}.pdf`;
}

function renderFilenameTemplate(template, paper) {
  if (!template || !String(template).trim()) {
    template = "{저자} ({연도}) - {제목}";
  }
  if (!paper) return "논문.pdf";

  const title = String(paper.title || paper.filename || '').replace(/\.pdf$/i, '').trim() || "(제목 없음)";
  const subtitle = String(paper.subtitle || '').trim();
  const rawAuthor = String(paper.authors || '').trim();
  const authorList = rawAuthor.split(',').map(a => a.trim()).filter(Boolean);
  let author = authorList.join(', ');
  let firstAuthor = authorList[0] || '';
  if (!author || author === 'Unknown') author = '(저자 미상)';
  if (!firstAuthor || firstAuthor === 'Unknown') firstAuthor = '(저자 미상)';

  const rawYear = String(paper.year || '').trim();
  const year = (rawYear && rawYear !== 'Unknown') ? rawYear : '(연도 미상)';
  const month = String(paper.month || '').trim();
  const journal = String(paper.journal || paper.publication || '').trim();
  const publisher = String(paper.publisher || '').trim();
  const pages = String(paper.pages || '').trim();   // v0.10.20: {전체페이지}

  const norm = normalizeVolumeIssueJS(paper.volume, paper.issue, 7);
  const vol = norm.volume || norm.vol || '';
  const issue = norm.issue || '';
  const volShort = norm.short || '';
  const volParen = norm.paren || '';
  const volKorean = norm.ko || norm.korean || '';
  const markers = formatPaperMarkers(paper) || '';

  const tokenMap = {
    '{제목}': title,
    '{부제}': subtitle,
    '{저자}': author,
    '{글쓴이}': author,
    '{대표저자}': firstAuthor,
    '{제1저자}': firstAuthor,
    '{연도}': year,
    '{월}': month,
    '{학술지}': journal,
    '{권}': vol,
    '{호}': issue,
    '{권호_단축}': volShort,
    '{권호_괄호}': volParen,
    '{권호_국문}': volKorean,
    '{발행처}': publisher,
    '{전체페이지}': pages,
    '{페이지}': pages,
    '{쪽}': pages,
    '{마커}': markers,
    '{커스텀마커}': markers
  };

  let result = template;
  for (const [token, val] of Object.entries(tokenMap)) {
    result = result.replaceAll(token, val);
  }

  result = result.replace(/\(\s*\)|\[\s*\]|\{\s*\}/g, '');
  result = result.replace(/ - \s*(?=$|[)\]])/g, '');
  result = result.replace(/[ \t]+/g, ' ').trim().replace(/^[._ -]+|[._ -]+$/g, '');

  return sanitizeFilenameJS(result);
}

function formatPaperMarkers(paper) {
  if (!paper) return '';
  const symbols = [];
  if (paper.is_starred) symbols.push('★');
  if (paper.is_favorite) symbols.push('♥');
  if (paper.is_circle) symbols.push('●');
  if (paper.is_cross) symbols.push('×');
  if (paper.is_checked) symbols.push('✓');
  return symbols.join('');
}

// [Modularized] normalizeVolumeIssueJS moved to static/js/core/paperdana_core.js

function renderCitationTemplate(template, paper) {
  if (!template || !paper) return '';
  let text = template;

  const authorList = typeof splitAuthors === 'function'
    ? splitAuthors(paper.authors)
    : ((paper.authors && paper.authors !== 'Unknown') ? String(paper.authors).trim().split(',').map(a => a.trim()).filter(Boolean) : []);
  const authors = authorList.join(', ') || '저자 미상';
  const firstAuthor = authorList[0] || '저자 미상';
  const year = paper.year && paper.year !== 'Unknown' ? String(paper.year).trim() : '';
  const month = paper.month ? (String(paper.month).endsWith('월') ? String(paper.month) : `${paper.month}월`) : '';
  const title = (paper.title || paper.filename || '').trim();
  const subtitle = (paper.subtitle || '').trim();
  const journal = (paper.journal || paper.tags || '').trim();
  const pages = (paper.pages || '').trim();
  const publisher = (paper.publisher || '').trim();
  const doi = (paper.doi || '').trim();
  const url = (paper.url || '').trim();
  const isbn = (paper.isbn || '').trim();
  let extra = {};
  if (paper.extra_meta) {
    try {
      extra = typeof paper.extra_meta === 'string' ? JSON.parse(paper.extra_meta) : (paper.extra_meta || {});
    } catch (_) {
      extra = {};
    }
  }
  const city = String(extra.publish_city || '').trim();
  const translator = String(extra.translator || '').trim();
  const markers = formatPaperMarkers(paper);

  // 백엔드 journal_normalizer.py와 동일한 통권/권호 정규화 적용
  const norm = normalizeVolumeIssueJS(paper.volume, paper.issue, 7);

  // 백엔드 citation_engine.py와 동일하게 단행본 제목 괄호 치환 및 총서명/학술지 분리
  const rawDtype = String(paper.doc_type || '').trim().toLowerCase();
  const isBook = (rawDtype === 'book' || rawDtype === 'monograph');
  const bookTitle = (rawDtype === 'book_chapter') ? journal : title;
  const citeJournal = isBook ? '' : journal;
  const seriesTitle = isBook ? (paper.journal || '').trim() : '';
  if (isBook) {
    text = text.replaceAll('「{제목}」', '『{제목}』');
  }

  // 백엔드 citation_engine.py와 동일하게 pages가 비어 있을 때만 {전체페이지}/{페이지}/{쪽} 주변 접미사("쪽", "pp.")를 먼저 제거 (오탐 원천 방지)
  if (!pages) {
    text = text.replace(/,\s*(?:pp?\.?\s*)?\{(?:전체페이지|페이지|쪽)\}\s*쪽?/gi, '');
    text = text.replace(/(?:pp?\.?\s*)?\{(?:전체페이지|페이지|쪽)\}\s*쪽?/gi, '');
  }

  const map = {
    '{저자}': authors,
    '{글쓴이}': authors,
    '{대표저자}': firstAuthor,
    '{제1저자}': firstAuthor,
    '{연도}': year,
    '{발행연도}': year,
    '{월}': month,
    '{발행월}': month,
    '{제목}': title,
    '{부제}': subtitle,
    '{학술지}': citeJournal,
    '{학술지명}': citeJournal,
    '{총서명}': seriesTitle,
    '{권}': norm.volume,
    '{호}': norm.issue,
    '{권호_단축}': norm.short,
    '{권호_괄호}': norm.paren,
    '{권호_국문}': norm.ko,
    // v0.10.20: 정식 이름은 {전체페이지}(논문이 실린 처음~끝 쪽). 예전 {페이지}·{쪽}도 그대로 받는다
    '{전체페이지}': pages,
    '{페이지}': pages,
    '{쪽}': pages,
    '{발행처}': publisher,
    '{출판사}': publisher,
    '{출판도시}': city,
    '{도시}': city,
    '{도서명}': bookTitle,
    '{책제목}': bookTitle,
    '{역자}': translator,
    '{번역자}': translator,
    '{ISBN}': isbn,
    '{DOI}': doi,
    '{URL}': url,
    '{마커}': markers,
    '{커스텀마커}': markers
  };

  for (const [k, v] of Object.entries(map)) {
    text = text.replaceAll(k, v);
  }

  // Clean empty brackets & artifacts (match backend citation_engine.py cleanup)
  text = text
    .replace(/『\s*』|「\s*」|"\s*"|\(\s*\)|\[\s*\]/g, '')
    .replace(/[ \t]+/g, ' ')
    .replace(/(\s*,\s*)+/g, ', ')
    .replace(/,\s*\./g, '.')
    .replace(/\.\s+\./g, '. ')
    .replace(/(?<!\.)\.{2}(?!\.)/g, '.')
    .replace(/^[,\s]+|[,\s]+$/g, '')
    .trim();

  return text;
}

// DOM Cache
const dom = {
  searchInput: document.getElementById('searchInput'),
  clearSearchBtn: document.getElementById('clearSearchBtn'),
  brandHomeBtn: document.getElementById('brandHomeBtn'),
  sortSelect: document.getElementById('sortSelect'),
  topActionFABs: document.getElementById('topActionFABs'),
  scanBtn: document.getElementById('scanBtn'),
  uploadTriggerBtn: document.getElementById('uploadTriggerBtn'),
  fileUploadInput: document.getElementById('fileUploadInput'),

  paperGrid: document.getElementById('paperGrid'),
  emptyState: document.getElementById('emptyState'),
  itemCount: document.getElementById('itemCount'),
  shelfTitleWrap: document.getElementById('shelfTitleWrap'),
  sectionTitle: document.getElementById('sectionTitle'),
  sectionTitleIcon: document.getElementById('sectionTitleIcon'),
  shelfRecentScopeGroup: document.getElementById('shelfRecentScopeGroup'),
  btnShelfRecentRead: document.getElementById('btnShelfRecentRead'),
  markerFilterContainer: document.getElementById('searchFilterCapsulesGroup') || document.getElementById('markerFilterContainer'),
  customMarkerChipsGroup: document.getElementById('customMarkerChipsGroup'),
  systemMarkerChipsGroup: document.getElementById('systemMarkerChipsGroup'),
  markerChipsGroup: document.getElementById('markerChipsGroup'),
  filterModeToggle: document.getElementById('filterModeToggle'),
  btnFilterAll: document.getElementById('btnFilterAll'),
  btnFabSearchTrigger: document.getElementById('btnFabSearchTrigger'),
  searchFilterFAB: document.getElementById('searchFilterFAB'),
  searchFilterCapsulesGroup: document.getElementById('searchFilterCapsulesGroup'),
  searchFilterDot: document.getElementById('searchFilterDot') || document.getElementById('searchFilterClearBadge'),
  searchFilterClearBadge: document.getElementById('searchFilterClearBadge'),

  statCount: document.getElementById('statCount'),
  statSize: document.getElementById('statSize'),

  // 3-Tier Sidebar & Controls
  appSidebar: document.getElementById('appSidebar'),
  sidebarBackdrop: document.getElementById('sidebarBackdrop'),
  btnSidebarCollapseToMini: document.getElementById('btnSidebarCollapseToMini'),
  btnMiniSidebarCollapseToHidden: document.getElementById('btnMiniSidebarCollapseToHidden'),
  btnMiniSidebarExpandToFull: document.getElementById('btnMiniSidebarExpandToFull'),
  sidebarRestoreFAB: document.getElementById('sidebarRestoreFAB'),
  btnSidebarRestore: document.getElementById('btnSidebarRestore'),
  sidebarExpandFAB: document.getElementById('sidebarExpandFAB'),
  btnSidebarExpand: document.getElementById('btnSidebarExpand'),
  btnTabBarLeftSidebarOpen: document.getElementById('btnTabBarLeftSidebarOpen'),
  appSidebarRight: document.getElementById('appSidebarRight'),
  rightPanelDock: document.getElementById('rightPanelDock'),
  btnSidebarRightRestore: document.getElementById('btnSidebarRightRestore'),
  rightSidebarExpandFAB: document.getElementById('rightSidebarExpandFAB'),
  btnRightSidebarExpand: document.getElementById('btnRightSidebarExpand'),
  btnTabBarRightSidebarOpen: document.getElementById('btnTabBarRightSidebarOpen'),
  rightHiddenSearchFAB: document.getElementById('rightHiddenSearchFAB'),
  btnRightHiddenSearch: document.getElementById('btnRightHiddenSearch'),
  searchFilterHiddenClearBadge: document.getElementById('searchFilterHiddenClearBadge'),
  btnRightRailSearch: document.getElementById('btnRightRailSearch'),
  btnRightRailAddFile: document.getElementById('btnRightRailAddFile'),
  btnRightRailRescan: document.getElementById('btnRightRailRescan'),
  btnRightRailTheme: document.getElementById('btnRightRailTheme'),
  btnRightRailView: document.getElementById('btnRightRailView'),
  btnRightRailSort: document.getElementById('btnRightRailSort'),
  btnRightRailSidebar: document.getElementById('btnRightRailSidebar'),
  btnRightRailClose: document.getElementById('btnRightRailClose'),
  btnRightRailExpand: document.getElementById('btnRightRailExpand'),
  btnRightFullSearch: document.getElementById('btnRightFullSearch'),
  searchFilterFullClearBadge: document.getElementById('searchFilterFullClearBadge'),
  btnRightFullAddFile: document.getElementById('btnRightFullAddFile'),
  btnRightFullRescan: document.getElementById('btnRightFullRescan'),
  btnRightFullTheme: document.getElementById('btnRightFullTheme'),
  btnRightFullView: document.getElementById('btnRightFullView'),
  btnRightFullSort: document.getElementById('btnRightFullSort'),
  btnRightFullSidebar: document.getElementById('btnRightFullSidebar'),
  settingsMiniBtn: document.getElementById('settingsMiniBtn'),
  brandMiniHomeBtn: document.getElementById('brandMiniHomeBtn'),
  sidebarSectionHeader: document.getElementById('sidebarSectionHeader'),
  sidebarColBookmarkIcon: document.getElementById('sidebarColBookmarkIcon'),
  colHeaderMiniToggleIcon: document.getElementById('colHeaderMiniToggleIcon'),
  btnToggleExpandAllCollections: document.getElementById('btnToggleExpandAllCollections'),
  btnToggleSubcollections: document.getElementById('btnToggleSubcollections'),
  colMiniHeaderPopover: document.getElementById('colMiniHeaderPopover'),
  btnMiniToggleExpandAllCollections: document.getElementById('btnMiniToggleExpandAllCollections'),
  btnMiniToggleSubcollections: document.getElementById('btnMiniToggleSubcollections'),
  navAllPapers: document.getElementById('navAllPapers'),
  btnSidebarRecentRead: document.getElementById('btnSidebarRecentRead'),
  navUncategorized: document.getElementById('navUncategorized'),
  navAllCount: document.getElementById('navAllCount'),
  navUncategorizedCount: document.getElementById('navUncategorizedCount'),
  btnOpenAddCollection: document.getElementById('btnOpenAddCollection'),
  collectionsTree: document.getElementById('collectionsTree'),
  colContextMenu: document.getElementById('colContextMenu'),
  colCtxAddSub: document.getElementById('colCtxAddSub'),
  colCtxEdit: document.getElementById('colCtxEdit'),
  colCtxMoveUp: document.getElementById('colCtxMoveUp'),
  colCtxMoveDown: document.getElementById('colCtxMoveDown'),
  colCtxDelete: document.getElementById('colCtxDelete'),

  // Theme & Style Capsule (Right Mini Rail Flyout)
  quickThemeFAB: document.getElementById('quickThemeFAB'),
  quickThemeCapsule: document.getElementById('quickThemeCapsule'),
  btnFabInvertThumbToggle: document.getElementById('btnFabInvertThumbToggle'),
  btnFabMarkerPaletteToggle: document.getElementById('btnFabMarkerPaletteToggle'),
  btnFabTextureToggle: document.getElementById('btnFabTextureToggle'),
  fabTextureScopesGroup: document.getElementById('fabTextureScopesGroup'),
  btnFabTextureScopeBg: document.getElementById('btnFabTextureScopeBg'),
  btnFabTextureScopeChrome: document.getElementById('btnFabTextureScopeChrome'),
  btnFabTextureScopeFloating: document.getElementById('btnFabTextureScopeFloating'),

  // Floating 3-Tier FAB: Upper Tier (Sort Controller)
  quickSortFAB: document.getElementById('quickSortFAB'),
  quickSortCapsule: document.getElementById('quickSortCapsule'),
  btnSortFabTrigger: document.getElementById('btnSortFabTrigger'),
  btnSortYear: document.getElementById('btnSortYear'),
  btnSortTitle: document.getElementById('btnSortTitle'),
  btnSortAuthor: document.getElementById('btnSortAuthor'),
  btnSortJournal: document.getElementById('btnSortJournal'),
  sortIndYear: document.getElementById('sortIndYear'),
  sortIndTitle: document.getElementById('sortIndTitle'),
  sortIndAuthor: document.getElementById('sortIndAuthor'),
  sortIndJournal: document.getElementById('sortIndJournal'),

  // Floating FAB: Sidebar Options Controller
  quickSidebarFAB: document.getElementById('quickSidebarFAB'),
  quickSidebarCapsule: document.getElementById('quickSidebarCapsule'),
  btnFabSidebarAutoExpand: document.getElementById('btnFabSidebarAutoExpand'),
  btnFabSidebarHideLeft: document.getElementById('btnFabSidebarHideLeft'),
  btnFabSidebarHideRight: document.getElementById('btnFabSidebarHideRight'),
  btnFabRailNarrow: document.getElementById('btnFabRailNarrow'),
  btnFabRailNormal: document.getElementById('btnFabRailNormal'),
  btnFabRailWide: document.getElementById('btnFabRailWide'),
  btnFabRailBtnSm: document.getElementById('btnFabRailBtnSm'),
  btnFabRailBtnMd: document.getElementById('btnFabRailBtnMd'),
  btnFabRailBtnLg: document.getElementById('btnFabRailBtnLg'),
  btnFabRailBtnXl: document.getElementById('btnFabRailBtnXl'),

  // Floating 3-Tier FAB: Middle Tier (Quick View & Theme Controller)
  quickViewFAB: document.getElementById('quickViewFAB'),
  quickViewCapsule: document.getElementById('quickViewCapsule'),
    quickDetailViewFAB: document.getElementById('quickDetailViewFAB'),
    quickDetailViewCapsule: document.getElementById('quickDetailViewCapsule'),
    btnFabDetailTrigger: document.getElementById('btnFabDetailTrigger'),
    fabDetailWidthGroup: document.getElementById('fabDetailWidthGroup'),
  btnFabTrigger: document.getElementById('btnFabTrigger'),
  btnFabThemeLight: document.getElementById('btnFabThemeLight'),
  btnFabThemeDark: document.getElementById('btnFabThemeDark'),
  btnFabLayoutSheet: document.getElementById('btnFabLayoutSheet'),
  btnFabLayoutList: document.getElementById('btnFabLayoutList'),
  btnFabLayoutGrid: document.getElementById('btnFabLayoutGrid'),
  btnFabSizeSmall: document.getElementById('btnFabSizeSmall'),
  btnFabSizeMedium: document.getElementById('btnFabSizeMedium'),
  btnFabSizeLarge: document.getElementById('btnFabSizeLarge'),
  btnFabSizeXLarge: document.getElementById('btnFabSizeXLarge'),
  btnFabThumbToggle: document.getElementById('btnFabThumbToggle'),
  fabThumbSizesGroup: document.getElementById('fabThumbSizesGroup'),
  btnFabThumbSmall: document.getElementById('btnFabThumbSmall'),
  btnFabThumbMedium: document.getElementById('btnFabThumbMedium'),
  btnFabThumbLarge: document.getElementById('btnFabThumbLarge'),
  btnFabThumbXLarge: document.getElementById('btnFabThumbXLarge'),
  btnFabRecentToggle: document.getElementById('btnFabRecentToggle'),
  chkDisplayThumbnail: document.getElementById('chkDisplayThumbnail'),
  settingThumbSizeSection: document.getElementById('settingThumbSizeSection'),
  btnFabOpenSettings: document.getElementById('btnFabOpenSettings'),

  // Floating 3-Tier FAB: Lowest Tier (Quick Action: Scan & Upload)
  quickActionFAB: document.getElementById('quickActionFAB'),

  // Main Views & Navigation
  libraryView: document.getElementById('libraryView'),
  paperDetailView: document.getElementById('paperDetailView'),
  settingsView: document.getElementById('settingsView'),
  btnBackFromDetail: document.getElementById('btnBackFromDetail'),
  btnBackFromSettings: document.getElementById('btnBackFromSettings'),
  breadcrumbShelf: document.getElementById('breadcrumbShelf'),
  breadcrumbTitle: document.getElementById('breadcrumbTitle'),

  // Collection Create / Edit Modal
  collectionModal: document.getElementById('collectionModal'),
  collectionModalTitle: document.getElementById('collectionModalTitle'),
  closeCollectionModalBtn: document.getElementById('closeCollectionModalBtn'),
  cancelCollectionBtn: document.getElementById('cancelCollectionBtn'),
  saveCollectionBtn: document.getElementById('saveCollectionBtn'),
  btnDeleteCollection: document.getElementById('btnDeleteCollection'),
  editCollectionId: document.getElementById('editCollectionId'),
  colNameInput: document.getElementById('colNameInput'),
  colParentSelect: document.getElementById('colParentSelect'),
  colIconPresets: document.getElementById('colIconPresets'),
  colIconInput: document.getElementById('colIconInput'),
  colDescInput: document.getElementById('colDescInput'),

  // Paper Detail Modal Collections
  detailCollectionsRow: document.getElementById('detailCollectionsRow'),
  detailCollectionsList: document.getElementById('detailCollectionsList'),
  btnManagePaperColls: document.getElementById('btnManagePaperColls'),

  // Paper Collections Assignment Modal
  paperCollsModal: document.getElementById('paperCollsModal'),
  closePaperCollsModalBtn: document.getElementById('closePaperCollsModalBtn'),
  cancelPaperCollsBtn: document.getElementById('cancelPaperCollsBtn'),
  savePaperCollsBtn: document.getElementById('savePaperCollsBtn'),
  paperCollsChecklist: document.getElementById('paperCollsChecklist'),

  // Detail Modal
  detailModal: document.getElementById('detailModal'),
  closeDetailBtn: document.getElementById('closeDetailBtn'),
  toggleStarBtn: document.getElementById('toggleStarBtn'),
  toggleHeartBtn: document.getElementById('toggleHeartBtn'),
  toggleCheckBtn: document.getElementById('toggleCheckBtn'),
  toggleCircleBtn: document.getElementById('toggleCircleBtn'),
  toggleCrossBtn: document.getElementById('toggleCrossBtn'),
  toggleHideBtn: document.getElementById('toggleHideBtn'),
  detailPosterCard: document.getElementById('detailPosterCard'),
  detailPosterImg: document.getElementById('detailPosterImg'),
  detailDocType: document.getElementById('detailDocType'),
  detailLanguage: document.getElementById('detailLanguage'),
  detailTranslatorRow: document.getElementById('detailTranslatorRow'),
  detailTranslator: document.getElementById('detailTranslator'),
  detailTranslatorInline: document.getElementById('detailTranslatorInline'),
  detailPublishCityRow: document.getElementById('detailPublishCityRow'),
  detailPublishCity: document.getElementById('detailPublishCity'),
  detailIsbnRow: document.getElementById('detailIsbnRow'),
  detailIsbn: document.getElementById('detailIsbn'),
  detailTitle: document.getElementById('detailTitle'),
  detailSubtitle: document.getElementById('detailSubtitle'),
  detailAuthorsBox: document.getElementById('detailAuthorsBox'),
  detailAuthorChips: document.getElementById('detailAuthorChips'),
  detailYear: document.getElementById('detailYear'),
  detailPages: document.getElementById('detailPages'),
  detailSize: document.getElementById('detailSize'),
  detailPdfMetaStatus: document.getElementById('detailPdfMetaStatus'),
  detailJournalVol: document.getElementById('detailJournalVol'),
  detailJournalName: document.getElementById('detailJournalName'),
  detailVolIssue: document.getElementById('detailVolIssue'),
  detailPublisher: document.getElementById('detailPublisher'),
  detailPubSep0: document.getElementById('detailPubSep0'),
  detailPubSep1: document.getElementById('detailPubSep1'),
  detailPubSep2: document.getElementById('detailPubSep2'),
  breadcrumbSep: document.getElementById('breadcrumbSep'),
  breadcrumbAuthorYear: document.getElementById('breadcrumbAuthorYear'),

  detailFloatingActionBar: document.getElementById('detailFloatingActionBar'),
  btnDetailFabarCopy: document.getElementById('btnDetailFabarCopy'),
  btnDetailFabarCopyHwp: document.getElementById('btnDetailFabarCopyHwp'),
  btnDetailActionBookmark: document.getElementById('btnDetailActionBookmark'),
  btnDetailActionSheet: document.getElementById('btnDetailActionSheet'),
  btnDetailActionDownload: document.getElementById('btnDetailActionDownload'),
  btnDetailActionBundle: document.getElementById('btnDetailActionBundle'),
  btnDetailActionDelete: document.getElementById('btnDetailActionDelete'),
  btnOpenSmartRename: document.getElementById('btnOpenSmartRename'),
  btnRescanMetadata: document.getElementById('btnRescanMetadata'),

  detailDbIdRow: document.getElementById('detailDbIdRow'),
  detailDbId: document.getElementById('detailDbId'),
  detailDbUid: document.getElementById('detailDbUid'),
  detailDbCreatedAt: document.getElementById('detailDbCreatedAt'),
  detailDbUpdatedAt: document.getElementById('detailDbUpdatedAt'),
  detailDbFileHash: document.getElementById('detailDbFileHash'),
  detailFileHashRow: document.getElementById('detailFileHashRow'),
  detailFileHash: document.getElementById('detailFileHash'),
  detailFileAnnotations: document.getElementById('detailFileAnnotations'),
  detailDbThumbnail: document.getElementById('detailDbThumbnail'),
  detailKeywordsRow: document.getElementById('detailKeywordsRow'),
  detailKeywordsChips: document.getElementById('detailKeywordsChips'),
  detailDoi: document.getElementById('detailDoi'),
  detailUrlRow: document.getElementById('detailUrlRow'),
  detailUrl: document.getElementById('detailUrl'),
  detailFilename: document.getElementById('detailFilename'),
  detailTagsList: document.getElementById('detailTagsList'),
  detailTagInput: document.getElementById('detailTagInput'),
  detailAbstractBox: document.getElementById('detailAbstractBox'),
  detailAbstract: document.getElementById('detailAbstract'),
  btnCopyBiblio: document.getElementById('btnCopyBiblio'),
  btnCopyBiblioHwp: document.getElementById('btnCopyBiblioHwp'),
  btnReadOnline: document.getElementById('btnReadOnline'),
  btnOpenEdit: document.getElementById('btnOpenEdit'),
  btnOpenRename: document.getElementById('btnOpenRename'),

  // Missing Alert Card & Card Actions
  detailMissingAlertCard: document.getElementById('detailMissingAlertCard'),
  missingTargetFilename: document.getElementById('missingTargetFilename'),
  missingTargetHash: document.getElementById('missingTargetHash'),
  btnRescanMissing: document.getElementById('btnRescanMissing'),
  missingReplaceDropzone: document.getElementById('missingReplaceDropzone'),
  missingReplaceFileInput: document.getElementById('missingReplaceFileInput'),
  btnDeleteMissingPaper: document.getElementById('btnDeleteMissingPaper'),

  btnDownloadPdf: document.getElementById('btnDownloadPdf'),
  btnExportDbRow: document.getElementById('btnExportDbRow'),

  // Personal Notes
  detailNotesBox: document.getElementById('detailNotesBox'),
  detailNotesModeToggle: document.getElementById('detailNotesModeToggle'),
  btnDetailNotesModeEdit: document.getElementById('btnDetailNotesModeEdit'),
  btnDetailNotesModePreview: document.getElementById('btnDetailNotesModePreview'),
  detailNotesSavedStatus: document.getElementById('detailNotesSavedStatus'),
  notesRendered: document.getElementById('notesRendered'),
  notesEditorWrap: document.getElementById('notesEditorWrap'),
  notesInput: document.getElementById('notesInput'),
  /* [v0.8.101] #btnExportNotesMenu 는 index.html·mobile.html 어디에도 존재하지 않는다.
     종전에는 || 로 btnExportNotesTrigger 를 대신 물려줘 "이중 바인딩 가드"가 성립하는
     것처럼 보였으나, 두 속성이 같은 엘리먼트를 가리키게 되어 그 가드는 항상 거짓이었다.
     별도 메뉴 버튼이 실제로 필요해질 때 다시 도입한다. */
  btnExportNotesTrigger: document.getElementById('btnExportNotesTrigger'),
  btnExportNotesTxt: document.getElementById('btnExportNotesTxt'),
  btnExportNotesMd: document.getElementById('btnExportNotesMd'),
  btnExportNotesDocx: document.getElementById('btnExportNotesDocx'),
  btnExportNotesHwpx: document.getElementById('btnExportNotesHwpx'),
  modalConvertNotes: document.getElementById('modalConvertNotes'),
  btnCloseConvertNotesModal: document.getElementById('btnCloseConvertNotesModal'),
  btnCancelConvertNotes: document.getElementById('btnCancelConvertNotes'),
  btnConfirmConvertNotes: document.getElementById('btnConfirmConvertNotes'),
  convertNotesFormatBadge: document.getElementById('convertNotesFormatBadge'),
  convertNotesPreviewName: document.getElementById('convertNotesPreviewName'),
  chkClearNotesAfterConvert: document.getElementById('chkClearNotesAfterConvert'),

  // Linked Research Document (1:1 Attachment & Plan B Connected Docs)
  detailAttachmentBox: document.getElementById('detailConnectedDocsBox') || document.getElementById('detailAttachmentBox'),
  attachmentDropzone: document.getElementById('attachmentDropzone'),
  attachmentFileInput: document.getElementById('attachmentFileInput'),
  attachmentCard: document.getElementById('attachmentCard'),
  attachmentExtBadge: document.getElementById('attachmentExtBadge'),
  attachmentFilename: document.getElementById('attachmentFilename'),
  attachmentMeta: document.getElementById('attachmentMeta'),
  btnAttachmentOpen: document.getElementById('btnAttachmentOpen'),
  btnAttachmentDownload: document.getElementById('btnAttachmentDownload'),
  btnAttachmentReplace: document.getElementById('btnAttachmentReplace'),
  btnAttachmentUnlink: document.getElementById('btnAttachmentUnlink'),
  btnAttachmentDelete: document.getElementById('btnAttachmentDelete'),

  // Metadata Edit Modal
  editMetaModal: document.getElementById('editMetaModal'),
  closeEditMetaBtn: document.getElementById('closeEditMetaBtn'),
  cancelEditMetaBtn: document.getElementById('cancelEditMetaBtn'),
  resetEditMetaBtn: document.getElementById('resetEditMetaBtn'),
  saveEditMetaBtn: document.getElementById('saveEditMetaBtn'),
  editAutoLookupInput: document.getElementById('editAutoLookupInput'),
  btnAutoLookup: document.getElementById('btnAutoLookup'),
  editTabBtnBasic: document.getElementById('editTabBtnBasic'),
  editTabBtnDetail: document.getElementById('editTabBtnDetail'),
  editPaneBasic: document.getElementById('editPaneBasic'),
  editPaneDetail: document.getElementById('editPaneDetail'),
  editTitleInput: document.getElementById('editTitleInput'),
  editSubtitleInput: document.getElementById('editSubtitleInput'),
  editDocTypeSelect: document.getElementById('editDocTypeSelect'),
  editAuthorInput: document.getElementById('editAuthorInput'),
  editJournalInput: document.getElementById('editJournalInput'),
  editPublisherInput: document.getElementById('editPublisherInput'),
  editYearInput: document.getElementById('editYearInput'),
  editDetailYearInput: document.getElementById('editDetailYearInput'),
  editMonthInput: document.getElementById('editMonthInput'),
  editPagesInput: document.getElementById('editPagesInput'),
  editVolumeInput: document.getElementById('editVolumeInput'),
  editIssueInput: document.getElementById('editIssueInput'),
  editLanguageInput: document.getElementById('editLanguageSelect') || document.getElementById('editLanguageInput'),
  editLanguageSelect: document.getElementById('editLanguageSelect'),
  editDoiInput: document.getElementById('editDoiInput'),
  editIssnInput: document.getElementById('editIssnInput'),
  editIsbnInput: document.getElementById('editIsbnInput'),
  editTranslatorInput: document.getElementById('editTranslatorInput'),
  editPublishCityInput: document.getElementById('editPublishCityInput'),
  editUrlInput: document.getElementById('editUrlInput'),
  editKeywordsInput: document.getElementById('editKeywordsInput'),
  editAbstractInput: document.getElementById('editAbstractInput'),

  // Rename Modal
  renameModal: document.getElementById('renameModal'),
  closeRenameBtn: document.getElementById('closeRenameBtn'),
  cancelRenameBtn: document.getElementById('cancelRenameBtn'),
  confirmRenameBtn: document.getElementById('confirmRenameBtn'),
  currentRenameFilename: document.getElementById('currentRenameFilename'),
  formatChips: document.getElementById('formatChips'),
  customFilenameInput: document.getElementById('customFilenameInput'),
  renamePreviewText: document.getElementById('renamePreviewText'),

  // Reader View & Split Notes
  readerTitle: document.getElementById('readerTitle'),
  pdfFrame: document.getElementById('pdfFrame'),
  readerSplitDivider: document.getElementById('readerSplitDivider'),
  readerNotesPane: document.getElementById('readerNotesPane'),
  readerNotesTextarea: document.getElementById('readerNotesTextarea'),
  readerNotesPreview: document.getElementById('readerNotesPreview'),
  btnReaderTabPaper: document.getElementById('btnReaderTabPaper'),
  readerTabPaperLabel: document.getElementById('readerTabPaperLabel'),
  readerNotesTabStrip: document.getElementById('readerNotesTabStrip'),
  readerTabCollectionContainer: document.getElementById('readerTabCollectionContainer'),
  readerNotesHeaderTitle: document.getElementById('readerNotesHeaderTitle'),
  colCtxNotes: document.getElementById('colCtxNotes'),
  colCtxDownloadPdf: document.getElementById('colCtxDownloadPdf'),
  colCtxDownloadPackage: document.getElementById('colCtxDownloadPackage'),
  btnNotesModeEdit: document.getElementById('btnNotesModeEdit'),
  btnNotesModePreview: document.getElementById('btnNotesModePreview'),
  chkAutoTagPdfCitations: document.getElementById('chkAutoTagPdfCitations'),
  readerNotesSavedStatus: document.getElementById('readerNotesSavedStatus'),
  btnSaveReaderNotes: document.getElementById('btnSaveReaderNotes'),
  readerControlFAB: document.getElementById('readerControlFAB'),
  btnReaderFullscreen: document.getElementById('btnReaderFullscreen'),
  swapCitationShortcutsCheckbox: document.getElementById('swapCitationShortcutsCheckbox'),

  // Drag & Drop & Marquee Selection
  dragDropOverlay: document.getElementById('dragDropOverlay'),
  dragSelectionBox: document.getElementById('dragSelectionBox'),
  toastContainer: document.getElementById('toastContainer'),

  // Floating Action Bar (FABar)
  floatingActionBar: document.getElementById('floatingActionBar'),
  fabarSelectedCount: document.getElementById('fabarSelectedCount'),
  btnFabarSelectAll: document.getElementById('btnFabarSelectAll'),
  btnFabarDeselect: document.getElementById('btnFabarDeselect'),
  btnFabarView: document.getElementById('btnFabarView'),
  btnFabarEditMeta: document.getElementById('btnFabarEditMeta'),
  btnFabarRenameFile: document.getElementById('btnFabarRenameFile'),
  btnFabarCopyBiblio: document.getElementById('btnFabarCopyBiblio'),
  btnFabarCopyBiblioHwp: document.getElementById('btnFabarCopyBiblioHwp'),
  btnFabarManageColls: document.getElementById('btnFabarManageColls'),
  btnFabarMarker: document.getElementById('btnFabarMarker'),
  fabarMarkerPopover: document.getElementById('fabarMarkerPopover'),
  btnFabarTrash: document.getElementById('btnFabarTrash'),
  btnFabarCleanMissing: document.getElementById('btnFabarCleanMissing'),
  fabarCleanMissingText: document.getElementById('fabarCleanMissingText'),

  // Right-Click Context Menu
  cardContextMenu: document.getElementById('cardContextMenu'),
  contextMenuSelectedCount: document.getElementById('contextMenuSelectedCount'),
  contextMenuCleanMissing: document.getElementById('contextMenuCleanMissing'),
  contextMenuCleanMissingText: document.getElementById('contextMenuCleanMissingText'),

  // Dual-Handle Range Slider
  inputRangeWarning: document.getElementById('inputRangeWarning'),
  inputRangeBlock: document.getElementById('inputRangeBlock'),
  rangeValWarning: document.getElementById('rangeValWarning'),
  rangeValBlock: document.getElementById('rangeValBlock'),
  rangeHighlight: document.getElementById('rangeHighlight'),
  handleLabelWarning: document.getElementById('handleLabelWarning'),
  handleLabelBlock: document.getElementById('handleLabelBlock'),

  // Storage Breakdown (항목별 수치·비율 막대는 UI에서 제거되어 총 용량과 드라이브 여유만 남았다)
  storageBreakdownSection: document.getElementById('storageBreakdownSection'),
  storageTotalPill: document.getElementById('storageTotalPill'),
  driveLabelText: document.getElementById('driveLabelText'),
  drivePercentText: document.getElementById('drivePercentText'),
  driveProgressFill: document.getElementById('driveProgressFill'),

  // Duplicate Hashes Inspection & Modal
  btnCheckDuplicateHashes: document.getElementById('btnCheckDuplicateHashes'),
  btnReindexFingerprints: document.getElementById('btnReindexFingerprints'),
  duplicateHashesPreviewCard: document.getElementById('duplicateHashesPreviewCard'),
  dupPreviewEmpty: document.getElementById('dupPreviewEmpty'),
  dupPreviewResults: document.getElementById('dupPreviewResults'),
  dupSummaryText: document.getElementById('dupSummaryText'),
  dupBreakdownBadges: document.getElementById('dupBreakdownBadges'),
  btnOpenDuplicateModal: document.getElementById('btnOpenDuplicateModal'),
  modalDuplicateHashes: document.getElementById('modalDuplicateHashes'),
  btnCloseDuplicateModal: document.getElementById('btnCloseDuplicateModal'),
  btnCancelDuplicateModal: document.getElementById('btnCancelDuplicateModal'),
  btnApplyDuplicateResolution: document.getElementById('btnApplyDuplicateResolution'),
  duplicateModalBody: document.getElementById('duplicateModalBody'),
  dupLoadingState: document.getElementById('dupLoadingState'),
  dupGroupsList: document.getElementById('dupGroupsList'),
  dupTotalSummaryText: document.getElementById('dupTotalSummaryText'),
  dupTypeSegmentGroup: document.getElementById('dupTypeSegmentGroup'),

  // Settings Modal & View
  settingsTabNav: document.getElementById('settingsTabNav'),
  settingsBtn: document.getElementById('settingsBtn'),
  settingsModal: document.getElementById('settingsModal'),
  closeSettingsModalBtn: document.getElementById('closeSettingsModalBtn'),
  cancelSettingsBtn: document.getElementById('cancelSettingsBtn'),
  saveSettingsBtn: document.getElementById('saveSettingsBtn'),
  saveAndCloseSettingsBtn: document.getElementById('saveAndCloseSettingsBtn'),
  saveSettingsBtnBottom: document.getElementById('saveSettingsBtnBottom'),
  saveAndCloseSettingsBtnBottom: document.getElementById('saveAndCloseSettingsBtnBottom'),
  settingLibraryName: document.getElementById('settingLibraryName'),
  settingMarkerStar: document.getElementById('settingMarkerStar'),
  settingMarkerHeart: document.getElementById('settingMarkerHeart'),
  settingMarkerCheck: document.getElementById('settingMarkerCheck'),
  settingMarkerCircle: document.getElementById('settingMarkerCircle'),
  settingMarkerCross: document.getElementById('settingMarkerCross'),
  settingMarkerMemo: document.getElementById('settingMarkerMemo'),
  settingMarkerAttachment: document.getElementById('settingMarkerAttachment'),
  settingMarkerMissing: document.getElementById('settingMarkerMissing'),
  settingShowAuthor: document.getElementById('settingShowAuthor'),
  settingShowYear: document.getElementById('settingShowYear'),
  settingShowJournal: document.getElementById('settingShowJournal'),
  settingShowThumbnail: document.getElementById('settingShowThumbnail'),
  settingCardSizeSegment: document.getElementById('settingCardSizeSegment'),
  settingThumbnailHeightSegment: document.getElementById('settingThumbnailHeightSegment'),
  settingViewLayoutSegment: document.getElementById('settingViewLayoutSegment'),
  settingListWidthSegment: document.getElementById('settingListWidthSegment'),
  settingSheetWidthSegment: document.getElementById('settingSheetWidthSegment'),
  settingListHeightSegment: document.getElementById('settingListHeightSegment'),
  settingDetailWidthSegment: document.getElementById('settingDetailWidthSegment'),
  settingLeftSidebarSegment: document.getElementById('settingLeftSidebarSegment'),
  settingRightSidebarSegment: document.getElementById('settingRightSidebarSegment'),
  settingAutoExpandRightSidebarSegment: document.getElementById('settingAutoExpandRightSidebarSegment'),
  settingTopBarModeSegment: document.getElementById('settingTopBarModeSegment'),
  settingTabBarStateSegment: document.getElementById('settingTabBarStateSegment'),
  settingTabBarLabelModeSegment: document.getElementById('settingTabBarLabelModeSegment'),
  settingMiniRailSegment: document.getElementById('settingMiniRailSegment'),
  settingMiniRailBtnSizeSegment: document.getElementById('settingMiniRailBtnSizeSegment'),
  settingRailPinnedTopGroup: document.getElementById('settingRailPinnedTopGroup'),
  settingRailPinnedBottomGroup: document.getElementById('settingRailPinnedBottomGroup'),
  settingRailBtnAddFile: document.getElementById('settingRailBtnAddFile'),
  settingRailBtnRescan: document.getElementById('settingRailBtnRescan'),
  settingRailBtnAddonsLauncher: document.getElementById('settingRailBtnAddonsLauncher'),
  settingRailBtnTheme: document.getElementById('settingRailBtnTheme'),
  settingRailBtnView: document.getElementById('settingRailBtnView'),
  settingRailBtnSort: document.getElementById('settingRailBtnSort'),
  settingRailBtnSidebar: document.getElementById('settingRailBtnSidebar'),
  settingBrandWordmarkSegment: document.getElementById('settingBrandWordmarkSegment'),
  settingLibraryRadiusSegment: document.getElementById('settingLibraryRadiusSegment'),
  settingAppThemeSegment: document.getElementById('settingAppThemeSegment'),
  settingAppThemeStyle: document.getElementById('settingAppThemeStyle'),
  settingInvertDarkThumbnails: document.getElementById('settingInvertDarkThumbnails'),
  settingBackgroundTexture: document.getElementById('settingBackgroundTexture'),
  settingTexturePreset: document.getElementById('settingTexturePreset'),
  settingTextureScopeBg: document.getElementById('settingTextureScopeBg'),
  settingTextureScopeChrome: document.getElementById('settingTextureScopeChrome'),
  settingTextureScopeFloating: document.getElementById('settingTextureScopeFloating'),
  settingTextureStrengthSegment: document.getElementById('settingTextureStrengthSegment'),
  settingHiddenPapersSegment: document.getElementById('settingHiddenPapersSegment'),
  settingIncludeSubcollectionsSegment: document.getElementById('settingIncludeSubcollectionsSegment'),
  settingShelfDblclickSegment: document.getElementById('settingShelfDblclickSegment'),
  settingMarkerPaletteSegment: document.getElementById('settingMarkerPaletteSegment'),
  settingRecentReadDaysSegment: document.getElementById('settingRecentReadDaysSegment'),
  settingAlwaysRescanRefreshSegment: document.getElementById('settingAlwaysRescanRefreshSegment'),
  rowSettingOpenInAppWindow: document.getElementById('rowSettingOpenInAppWindow'),
  settingOpenInAppWindowSegment: document.getElementById('settingOpenInAppWindowSegment'),
  rowSettingCloseBehavior: document.getElementById('rowSettingCloseBehavior'),
  settingCloseBehaviorSegment: document.getElementById('settingCloseBehaviorSegment'),
  settingTelemetrySegment: document.getElementById('settingTelemetrySegment'),
  settingHighlightRecentSegment: document.getElementById('settingHighlightRecentSegment'),
  settingRecentThresholdSegment: document.getElementById('settingRecentThresholdSegment'),
  settingRecentThresholdRow: document.getElementById('settingRecentThresholdRow'),
  settingDefaultSort: document.getElementById('settingDefaultSort'),
  settingServerPort: document.getElementById('settingServerPort'),
  activePortBadge: document.getElementById('activePortBadge'),
  portCheckFeedback: document.getElementById('portCheckFeedback'),
  fabLayoutGroup: document.getElementById('fabLayoutGroup'),

  // System Update & GitHub Configuration
  settingUseCustomRepoSegment: document.getElementById('settingUseCustomRepoSegment'),
  rowCustomUpdateRepo: document.getElementById('rowCustomUpdateRepo'),
  rowCustomGithubToken: document.getElementById('rowCustomGithubToken'),
  rowCustomRepoVerify: document.getElementById('rowCustomRepoVerify'),
  settingUpdateRepo: document.getElementById('settingUpdateRepo'),
  settingGithubToken: document.getElementById('settingGithubToken'),
  btnToggleTokenVisibility: document.getElementById('btnToggleTokenVisibility'),
  btnVerifyUpdateRepo: document.getElementById('btnVerifyUpdateRepo'),
  customRepoCheckStatus: document.getElementById('customRepoCheckStatus'),
  btnOpenRemoteConfigModal: document.getElementById('btnOpenRemoteConfigModal'),
  sysRemoteAccessBadge: document.getElementById('sysRemoteAccessBadge'),
  sysRemoteAccessIcon: document.getElementById('sysRemoteAccessIcon'),
  remoteAccessConfigModal: document.getElementById('remoteAccessConfigModal'),
  btnCloseRemoteConfigModal: document.getElementById('btnCloseRemoteConfigModal'),
  btnCancelRemoteConfig: document.getElementById('btnCancelRemoteConfig'),
  btnSaveRemoteConfig: document.getElementById('btnSaveRemoteConfig'),
  modalAllowLanDirect: document.getElementById('modalAllowLanDirect'),
  modalAccessPolicyPrivate: document.getElementById('modalAccessPolicyPrivate'),
  modalAccessPolicyPublicRead: document.getElementById('modalAccessPolicyPublicRead'),
  modalAccessPolicyOpen: document.getElementById('modalAccessPolicyOpen'),
  modalPasswordFieldsWrap: document.getElementById('modalPasswordFieldsWrap'),
  modalSettingAccessToken: document.getElementById('modalSettingAccessToken'),
  modalSettingAccessTokenConfirm: document.getElementById('modalSettingAccessTokenConfirm'),
  btnToggleModalAccessToken: document.getElementById('btnToggleModalAccessToken'),
  btnToggleModalAccessTokenConfirm: document.getElementById('btnToggleModalAccessTokenConfirm'),
  modalPasswordFeedback: document.getElementById('modalPasswordFeedback'),

  btnOpenSettingsBundleExport: document.getElementById('btnOpenSettingsBundleExport'),
  btnOpenSettingsBundleImport: document.getElementById('btnOpenSettingsBundleImport'),
  inputSettingsBundleFile: document.getElementById('inputSettingsBundleFile'),
  settingsBundleExportModal: document.getElementById('settingsBundleExportModal'),
  btnCloseSettingsBundleExportModal: document.getElementById('btnCloseSettingsBundleExportModal'),
  btnCancelSettingsBundleExport: document.getElementById('btnCancelSettingsBundleExport'),
  btnConfirmSettingsBundleExport: document.getElementById('btnConfirmSettingsBundleExport'),
  settingsBundleImportModal: document.getElementById('settingsBundleImportModal'),
  btnCloseSettingsBundleImportModal: document.getElementById('btnCloseSettingsBundleImportModal'),
  btnCancelSettingsBundleImport: document.getElementById('btnCancelSettingsBundleImport'),
  btnConfirmSettingsBundleImport: document.getElementById('btnConfirmSettingsBundleImport'),

  adminAuthModal: document.getElementById('adminAuthModal'),
  btnCloseAdminAuthModal: document.getElementById('btnCloseAdminAuthModal'),
  btnCancelAdminAuth: document.getElementById('btnCancelAdminAuth'),
  btnSubmitAdminAuth: document.getElementById('btnSubmitAdminAuth'),
  inputAdminAuthPassword: document.getElementById('inputAdminAuthPassword'),
  btnToggleAdminAuthPassword: document.getElementById('btnToggleAdminAuthPassword'),
  adminAuthErrorFeedback: document.getElementById('adminAuthErrorFeedback'),
  btnCheckUpdateWeb: document.getElementById('btnCheckUpdateWeb'),
  btnCheckUpdateStore: document.getElementById('btnCheckUpdateStore'),
  btnApplyUpdateWeb: document.getElementById('btnApplyUpdateWeb'),
  btnApplyUpdateText: document.getElementById('btnApplyUpdateText'),
  btnRestartServerWeb: document.getElementById('btnRestartServerWeb'),
  sysCurrentVersionBadge: document.getElementById('sysCurrentVersionBadge'),
  sysCurrentBuildBadge: document.getElementById('sysCurrentBuildBadge'),
  sysUpdateFeedback: document.getElementById('sysUpdateFeedback'),
  sysUpdateBanner: document.getElementById('sysUpdateBanner'),
  sysUpdateIcon: document.getElementById('sysUpdateIcon'),
  sysUpdateTitle: document.getElementById('sysUpdateTitle'),
  sysUpdateDesc: document.getElementById('sysUpdateDesc'),
  updateProgressModal: document.getElementById('updateProgressModal'),
  updateProgressTitle: document.getElementById('updateProgressTitle'),
  updateProgressDesc: document.getElementById('updateProgressDesc'),
  updateCountdownFill: document.getElementById('updateCountdownFill'),
  updateStatusPill: document.getElementById('updateStatusPill'),

  // System Confirmation Modal
  systemConfirmModal: document.getElementById('systemConfirmModal'),
  closeSystemConfirmModalBtn: document.getElementById('closeSystemConfirmModalBtn'),
  btnCancelSystemConfirm: document.getElementById('btnCancelSystemConfirm'),
  btnAltSystemConfirm: document.getElementById('btnAltSystemConfirm'),
  btnProceedSystemConfirm: document.getElementById('btnProceedSystemConfirm'),
  systemConfirmTitle: document.getElementById('systemConfirmTitle'),
  systemConfirmSubtitle: document.getElementById('systemConfirmSubtitle'),
  systemConfirmBody: document.getElementById('systemConfirmBody'),

  // Web Link Linked Document & Plan B Controls
  detailWebLinkBox: document.getElementById('detailConnectedDocsBox') || document.getElementById('detailWebLinkBox'),
  webLinkCard: document.getElementById('webLinkCard'),
  webLinkBadge: document.getElementById('webLinkBadge'),
  webLinkText: document.getElementById('webLinkText'),
  webLinkUrlSub: document.getElementById('webLinkUrlSub'),
  btnWebLinkOpen: document.getElementById('btnWebLinkOpen'),
  btnWebLinkEdit: document.getElementById('btnWebLinkEdit'),
  btnWebLinkUnlink: document.getElementById('btnWebLinkUnlink'),
  webLinkEmptyBox: document.getElementById('webLinkDrawer') || document.getElementById('webLinkEmptyBox'),
  webLinkDrawer: document.getElementById('webLinkDrawer'),
  webLinkUrlInput: document.getElementById('webLinkUrlInput'),
  btnSaveWebLink: document.getElementById('btnSaveWebLink'),
  btnCancelWebLink: document.getElementById('btnCancelWebLink'),
  btnTriggerAddAttachment: document.getElementById('btnTriggerAddAttachment'),
  btnTriggerAddWebLink: document.getElementById('btnTriggerAddWebLink'),
  connectedResourcesEmpty: document.getElementById('connectedResourcesEmpty'),
  connectedResourcesList: document.getElementById('connectedResourcesList'),

  // Citation Formats & Custom Builder
  sectionCitationFormat: document.getElementById('sectionCitationFormat'),
  citationFormatsContainer: document.getElementById('citationFormatsContainer'),
  btnOpenNewCitationModal: document.getElementById('btnOpenNewCitationModal'),
  btnExportCitationFormats: document.getElementById('btnExportCitationFormats'),
  btnImportCitationFormats: document.getElementById('btnImportCitationFormats'),
  citationImportFileInput: document.getElementById('citationImportFileInput'),
  customCitationModal: document.getElementById('customCitationModal'),
  btnCloseCitationModal: document.getElementById('btnCloseCitationModal'),
  btnCancelCitationModal: document.getElementById('btnCancelCitationModal'),
  btnSaveCitationFormat: document.getElementById('btnSaveCitationFormat'),
  btnDeleteCitationFormat: document.getElementById('btnDeleteCitationFormat'),
  citationModalTitle: document.getElementById('citationModalTitle'),
  inputCitationId: document.getElementById('inputCitationId'),
  inputCitationName: document.getElementById('inputCitationName'),
  inputCitationTemplate: document.getElementById('inputCitationTemplate'),
  citationTokenPills: document.getElementById('citationTokenPills'),
  citationLivePreview1: document.getElementById('citationLivePreview1'),
  citationLivePreview2: document.getElementById('citationLivePreview2'),

  // Filename Formats & Custom Builder
  sectionFilenameFormat: document.getElementById('sectionFilenameFormat'),
  filenameFormatsContainer: document.getElementById('filenameFormatsContainer'),
  btnOpenNewFilenameModal: document.getElementById('btnOpenNewFilenameModal'),
  btnApplyAllPdfRename: document.getElementById('btnApplyAllPdfRename'),
  btnExportFilenameFormats: document.getElementById('btnExportFilenameFormats'),
  btnImportFilenameFormats: document.getElementById('btnImportFilenameFormats'),
  filenameImportFileInput: document.getElementById('filenameImportFileInput'),
  customFilenameModal: document.getElementById('customFilenameModal'),
  btnCloseFilenameModal: document.getElementById('btnCloseFilenameModal'),
  btnCancelFilenameModal: document.getElementById('btnCancelFilenameModal'),
  btnSaveFilenameFormat: document.getElementById('btnSaveFilenameFormat'),
  btnDeleteFilenameFormat: document.getElementById('btnDeleteFilenameFormat'),
  filenameModalTitle: document.getElementById('filenameModalTitle'),
  inputFilenameId: document.getElementById('inputFilenameId'),
  inputFilenameName: document.getElementById('inputFilenameName'),
  inputFilenameTemplate: document.getElementById('inputFilenameTemplate'),
  filenameTokenPills: document.getElementById('filenameTokenPills'),
  filenameLivePreview1: document.getElementById('filenameLivePreview1'),
  filenameLivePreview2: document.getElementById('filenameLivePreview2'),

  // Library Management Modal
  libraryModalBackdrop: document.getElementById('libraryModalBackdrop'),
  libraryModalDialog: document.getElementById('libraryModalDialog')
};
window.dom = dom;

function syncSidebarEdgeFABVisibility() {
  const leftStage = Number(state.sidebarStage) || 1;
  const rightStage = Number(state.rightSidebarStage) || 1;
  const tabBarHidden = document.documentElement.getAttribute('data-tabbar-hidden') === 'on';
  // 방향 1 + Stage 3 전용 탭바 복원:
  // 평소(확장 1 / 미니 2)에는 탭 바에 사이드바 버튼을 두지 않고 각 사이드바 자체 34px 바닥 바를 사용한다.
  // 완전 숨김(Stage 3)으로 사이드바가 사라졌을 때만 34px 수평선의 연장선인 탭 바 양 끝에 복원 버튼을 노출하며,
  // 하단 탭 바까지 숨김(data-tabbar-hidden="on")인 경우에만 모서리 플로팅 FAB으로 폴백한다.
  if (dom.btnTabBarLeftSidebarOpen) {
    dom.btnTabBarLeftSidebarOpen.hidden = !(leftStage === 3);
  }
  if (dom.btnTabBarRightSidebarOpen) {
    dom.btnTabBarRightSidebarOpen.hidden = !(rightStage === 3);
  }
  if (dom.sidebarRestoreFAB) dom.sidebarRestoreFAB.style.display = (tabBarHidden && leftStage === 3) ? 'flex' : 'none';
  if (dom.sidebarExpandFAB) dom.sidebarExpandFAB.style.display = 'none';
  if (dom.quickActionFAB) dom.quickActionFAB.style.display = (tabBarHidden && rightStage === 3) ? 'flex' : 'none';
  if (dom.rightSidebarExpandFAB) dom.rightSidebarExpandFAB.style.display = 'none';
  if (dom.rightHiddenSearchFAB) {
    dom.rightHiddenSearchFAB.style.display = (rightStage === 3 && state.currentView !== 'reader') ? 'flex' : 'none';
  }
  const topbarRestoreFab = document.getElementById('topbarRestoreFAB');
  if (topbarRestoreFab) {
    topbarRestoreFab.hidden = (getTopBarMode() !== 'off' || state.currentView === 'reader');
  }
  if (typeof updateQuickSidebarFABUI === 'function') updateQuickSidebarFABUI();
}
window.syncSidebarEdgeFABVisibility = syncSidebarEdgeFABVisibility;

// 상단 도킹바 표시 모드 ('on' 기본값 | 'auto' 자동 | 'off' 끄기)
const TOPBAR_MODE_KEY = 'paperdana_topbar_mode';
const TOPBAR_PREV_ACTIVE_KEY = 'paperdana_topbar_prev_active';

function normalizeTopBarMode(raw) {
  return (raw === 'auto' || raw === 'off') ? raw : 'on';
}

function getTopBarMode() {
  const attr = document.documentElement.getAttribute('data-topbar-mode');
  if (attr === 'auto' || attr === 'off') return attr;
  try {
    return normalizeTopBarMode(localStorage.getItem(TOPBAR_MODE_KEY));
  } catch (_) {
    return 'on';
  }
}

function setTopBarMode(mode, persist = true) {
  const next = normalizeTopBarMode(mode);
  if (next === 'on') {
    document.documentElement.removeAttribute('data-topbar-mode');
  } else {
    document.documentElement.setAttribute('data-topbar-mode', next);
  }
  if (next !== 'auto') {
    document.querySelectorAll('.is-topbar-open').forEach(el => el.classList.remove('is-topbar-open'));
  }
  if (persist) {
    try {
      if (next === 'on') localStorage.removeItem(TOPBAR_MODE_KEY);
      else localStorage.setItem(TOPBAR_MODE_KEY, next);
      if (next === 'on' || next === 'auto') {
        localStorage.setItem(TOPBAR_PREV_ACTIVE_KEY, next);
      }
    } catch (_) {}
  }
  if (dom.settingTopBarModeSegment) {
    dom.settingTopBarModeSegment.querySelectorAll('.btn-segment').forEach(btn => {
      btn.classList.toggle('active', btn.dataset.topbarMode === next);
    });
  }
  const tipLabel = next === 'auto' ? '상단 도킹바 켜기' : '상단 도킹바 끄기';
  document.querySelectorAll('[data-topbar-hide]').forEach(btn => {
    btn.setAttribute('aria-label', tipLabel);
    btn.setAttribute('data-tooltip', tipLabel);
  });
  const restoreFab = document.getElementById('topbarRestoreFAB');
  if (restoreFab) {
    restoreFab.hidden = (next !== 'off' || state.currentView === 'reader');
  }
}

function restoreTopBarFromFAB() {
  let prev = 'on';
  try {
    const savedPrev = localStorage.getItem(TOPBAR_PREV_ACTIVE_KEY);
    if (savedPrev === 'auto' || savedPrev === 'on') prev = savedPrev;
  } catch (_) {}
  setTopBarMode(prev, true);
}

window.PaperdanaTopBar = {
  getMode: getTopBarMode,
  setMode: setTopBarMode,
  restore: restoreTopBarFromFAB,
};

/* ==========================================================================
   Initialization & Event Listeners
   ========================================================================== */
document.addEventListener('DOMContentLoaded', async () => {
  // 초기 렌더링 완료 후 트랜지션 복원 (새로고침 깜빡임 방지 완료)
  requestAnimationFrame(() => {
    setTimeout(() => {
      document.documentElement.classList.remove('preload-stage');
    }, 60);
  });

  initEventListeners();
  if (window.WorkspaceTabs && typeof window.WorkspaceTabs.bindTabBarUI === 'function') {
    window.WorkspaceTabs.bindTabBarUI();
  }
  // 상세 보기 화면 너비(기기별): head 인라인 스크립트가 이미 속성을 세팅했으므로
  // 여기서는 세그먼트 active 동기화와 저장값 확정만 한다(속성 재기록은 멱등).
  applyDetailContentWidth(localStorage.getItem(DETAIL_WIDTH_KEY) || DETAIL_WIDTH_DEFAULT, false);
  // 미니 사이드바 너비(기기별): head 인라인 스크립트가 이미 속성을 세팅했으므로 세그먼트 active 동기화만 한다.
  applyMiniRail(localStorage.getItem(MINI_RAIL_KEY) || MINI_RAIL_DEFAULT, false);
  // 미니 사이드바 버튼 크기(기기별): 레일 폭 제한에 맞춰 세그먼트/FAB 상태 동기화.
  applyMiniRailBtnSize(localStorage.getItem(MINI_RAIL_BTN_KEY) || MINI_RAIL_BTN_DEFAULT, false);
  initMultiSelectAndBulkActions();
  initGlobalTooltips();
  initLibrarySwitcher();
  if (typeof initDbRecoveryUI === 'function') initDbRecoveryUI();
  if (typeof initDesktopTitlebar === 'function') initDesktopTitlebar();
  const versionPromise = loadVersion();
  if (window._desktopAutoLoginPromise) {
    try { await window._desktopAutoLoginPromise; } catch (_) {}
  }
  window._desktopBootLibrariesStarted = true;
  const libraryReady = await loadLibraries();
  setupMultiDeviceSync();
  if (typeof PaperdanaCore !== 'undefined' && typeof PaperdanaCore.startServerConnectionMonitor === 'function') {
    PaperdanaCore.startServerConnectionMonitor({ showToast });
  }
  if (!libraryReady) {
    // Stop loading library data until user finishes Welcome Setup Wizard
    await versionPromise;
    return;
  }
  if (typeof closeWelcomeSetupModal === 'function') closeWelcomeSetupModal();
  document.querySelectorAll('.modal-backdrop:not(.active)').forEach(m => {
    if (m.style.display === 'flex') m.style.display = 'none';
  });
  if (dom.topActionFABs) dom.topActionFABs.style.display = 'flex';
  if (dom.quickSortFAB) dom.quickSortFAB.style.display = 'flex';
  if (dom.quickViewFAB) dom.quickViewFAB.style.display = 'flex';
  syncSidebarEdgeFABVisibility();
  await loadSettings();

  // 컬렉션·목록·통계를 직렬 대기 없이 동시 요청 (loadStats가 loadPapers 뒤에 밀리지 않도록 병렬화)
  const collectionsPromise = Promise.resolve(loadCollections());
  loadStats();
  await loadPapers();

  // Smart directory sync or full rescan on page refresh/startup (백그라운드 비동기 실행으로 초기 렌더링 블로킹 해소)
  (async () => {
    try {
      if (libraryState.current?.read_only) return;
      const alwaysRescan = (state.settings && state.settings.always_rescan_refresh === 'on');
      if (alwaysRescan) {
        await fetch('/api/scan?force=true', { method: 'POST' });
        await loadPapers();
        loadStats();
      } else {
        const syncRes = await fetch('/api/scan/smart-sync', { method: 'POST' }).then(r => r.json()).catch(() => ({ changed: false }));
        if (syncRes && syncRes.changed) {
          const sc = syncRes.scan || {};
          const parts = [];
          if (sc.renamed > 0) parts.push(`파일명 변경 ${sc.renamed}편`);
          if (sc.added > 0) parts.push(`신규 ${sc.added}편`);
          if (sc.recovered > 0) parts.push(`${sc.recovered}편 복구`);
          if (sc.missing > 0) parts.push(`누락 ${sc.missing}편`);
          if (parts.length > 0) {
            showToast(`서재 변경 감지 - ${parts.join(', ')}`, 'info');
            await loadPapers();
            loadStats();
            loadCollections();
          }
        }
      }
    } catch (syncErr) {
      console.warn('[SmartSync] Startup sync error:', syncErr);
    }
  })();

  // Cloud Drive Conflict Check (Google Drive 동기화 사본 / 충돌 DB 감지)
  if (typeof checkForCloudConflicts === 'function') {
    setTimeout(() => {
      checkForCloudConflicts();
    }, 1200);
  }

  // Restore Workspace Tabs session (per activeLibraryId) and apply initial URL Hash if present
  const hash = window.location.hash;
  if (window.WorkspaceTabs && typeof window.WorkspaceTabs.hydrateForLibrary === 'function') {
    const activeLibId = window.PaperdanaStore ? window.PaperdanaStore.getActiveLibraryId() : (state.activeLibraryId || '');
    await window.WorkspaceTabs.hydrateForLibrary(activeLibId, { initialHash: hash });
    collectionsPromise.then(() => {
      if (window.WorkspaceTabs && typeof window.WorkspaceTabs.reconcileCollections === 'function') {
        window.WorkspaceTabs.reconcileCollections();
      }
    }).catch(() => { });
  } else if (hash.startsWith('#settings')) {
    openSettingsModal();
  } else if (hash === '#addons') {
    openAddonsView(false);
  } else if (hash.startsWith('#help')) {
    const sub = hash.startsWith('#help/') ? hash.replace('#help/', '').trim() : 'general';
    openHelpView(sub || 'general', false);
  } else if (hash.startsWith('#paper-')) {
    const pId = parseInt(hash.replace('#paper-', ''), 10);
    if (!isNaN(pId)) {
      openDetailModal(pId, false);
    }
  } else if (hash === '#library/uncategorized' || hash === '#uncategorized') {
    selectCollection(-1, false);
  } else if (hash === '#library/recent') {
    selectRecentRead(true, false);
  } else if (hash.startsWith('#collection-')) {
    const colId = parseInt(hash.replace('#collection-', ''), 10);
    if (!isNaN(colId)) {
      selectCollection(colId, false);
    } else {
      selectCollection(null, false);
    }
  } else {
    // Initial library view state in history
    syncShelfRecentScopeUI();
    const baseState = { view: 'library', paperId: null, collectionId: null };
    const tagged = (typeof PaperdanaCore !== 'undefined' && typeof PaperdanaCore.tagHistoryState === 'function')
      ? PaperdanaCore.tagHistoryState(baseState)
      : baseState;
    history.replaceState(tagged, '', '#library');
  }
});



function getMarkerSvg(type, extraClass = '', size = null) {
  const sizeAttr = size ? `width="${size}" height="${size}"` : '';
  const cls = extraClass ? `marker-svg marker-svg-${type} ${extraClass}` : `marker-svg marker-svg-${type}`;
  switch (type) {
    case 'star':
      return lucideIcon('star', `class="${cls}" ${sizeAttr}`);
    case 'heart':
      return lucideIcon('heart', `class="${cls}" ${sizeAttr}`);
    case 'circle':
      return lucideIcon('circle', `class="${cls}" ${sizeAttr}`);
    case 'cross':
      return lucideIcon('x', `class="${cls}" ${sizeAttr}`);
    case 'check':
      return lucideIcon('check', `class="${cls}" ${sizeAttr}`);
    case 'memo':
      return lucideIcon('notepad-text', `class="${cls}" ${sizeAttr}`);
    case 'attachment':
      return lucideIcon('paperclip', `class="${cls}" ${sizeAttr}`);
    case 'missing':
      return lucideIcon('triangle-alert', `class="${cls}" ${sizeAttr}`);
    case 'hidden':
      return lucideIcon('eye-off', `class="${cls}" ${sizeAttr}`);
    case 'delete':
    case 'trash':
      return lucideIcon('trash-2', `class="${cls}" ${sizeAttr}`);
    case 'plus':
      return lucideIcon('plus', `class="${cls}" ${sizeAttr}`);
    case 'flame':
      return lucideIcon('flame', `class="${cls}" ${sizeAttr}`);
    default:
      return '';
  }
}

// [Modularized] getMarkerName, getMarkerDefaultLabel, getMarkerLabel moved to static/js/core/paperdana_core.js

// ==========================================================================
// Theme Registry & Helpers (Phase 0.5: K & L Rules)
// ==========================================================================
const THEMES = [
  { id: 'dark', storageId: 'dark', isDark: true, label: '다크' },
  { id: 'light', storageId: 'light', isDark: false, label: '라이트' }
];

function toDomThemeId(themeName) {
  if (!themeName) return 'light';
  return String(themeName).toLowerCase().includes('dark') ? 'dark' : 'light';
}

function toStorageThemeId(themeName) {
  return toDomThemeId(themeName);
}

function isDarkTheme(themeName) {
  return toDomThemeId(themeName) === 'dark';
}

// PDF.js 리더 iframe 은 별도 문서라 부모 테마를 CSS 상속으로 받지 못한다.
// 열려 있는 뷰어에 테마 및 서브 테마 스타일 변경을 알려 dataset 만 갱신하게 한다 (FOUC 없음).
function broadcastPdfViewerTheme(themeId, styleId) {
  try {
    const curTheme = themeId || (document.documentElement.getAttribute('data-theme') === 'dark' ? 'dark' : 'light');
    const curStyle = styleId || (document.documentElement.getAttribute('data-theme-style') || 'latte');
    const frames = document.querySelectorAll('#readerFramePool iframe');
    if (frames.length > 0) {
      frames.forEach((f) => {
        try {
          if (f && f.contentWindow && f.src && f.src !== 'about:blank') {
            f.contentWindow.postMessage(
              { type: 'paperdana:theme_changed', theme: curTheme, style: curStyle },
              window.location.origin
            );
          }
        } catch (_) { }
      });
      return;
    }
    const activeFrame = (typeof window.getActivePdfFrame === 'function') ? window.getActivePdfFrame() : dom.pdfFrame;
    if (!activeFrame || !activeFrame.contentWindow) return;
    if (typeof window.isPdfReaderActive === 'function' && !window.isPdfReaderActive()) return;
    activeFrame.contentWindow.postMessage(
      { type: 'paperdana:theme_changed', theme: curTheme, style: curStyle },
      window.location.origin
    );
  } catch (e) { }
}

function applyTheme(themeName, persist = false) {
  const validTheme = toDomThemeId(themeName);
  const isDark = isDarkTheme(validTheme);

  document.documentElement.setAttribute('data-theme', validTheme);
  if (typeof state !== 'undefined') {
    state.originalTheme = validTheme;
  }
  try {
    localStorage.setItem('paperdana_theme', validTheme);
    document.cookie = `paperdana_theme=${validTheme}; path=/; max-age=31536000; SameSite=Lax`;
  } catch (e) { }

  // 서브 테마(theme_style)를 새 테마에 맞춰 검증 및 적용
  const targetStyle = getThemeStyleValue(validTheme);
  applyThemeStyle(targetStyle, persist, validTheme);
  syncThemeStyleOptions(validTheme);

  broadcastPdfViewerTheme(validTheme, targetStyle);

  if (dom.btnFabThemeLight) dom.btnFabThemeLight.classList.toggle('active', !isDark);
  if (dom.btnFabThemeDark) dom.btnFabThemeDark.classList.toggle('active', isDark);

  if (dom.settingAppThemeSegment) {
    dom.settingAppThemeSegment.querySelectorAll('.btn-segment').forEach(btn => {
      const bTheme = toDomThemeId(btn.dataset.theme || btn.dataset.themeVal || '');
      btn.classList.toggle('active', bTheme === validTheme);
    });
  }

  if (typeof updateQuickThemeFABUI === 'function') {
    updateQuickThemeFABUI();
  }

  if (persist) {
    const serverVal = toStorageThemeId(validTheme);
    if (!state.settings) state.settings = {};
    state.settings.theme = serverVal;
    savePartialSettings({ theme: serverVal });
  }
}

// ==========================================================================
// Theme Style (서브 테마) Registry & Helpers
// --------------------------------------------------------------------------
// 서브 테마는 light / dark 상위 범주 내부의 구체적인 컬러 팔레트다.
// - light: latte (기본), dana (레드), solarized, clean (클린 모던)
// - dark: latte (기본), dana (레드), solarized, obsidian (옵시디언 차콜)
// ==========================================================================
const THEME_STYLES = [
  { id: 'latte', label: '다나 & 페퍼 - 라떼 (기본)', themes: ['light', 'dark'] },
  { id: 'dana', label: '다나 & 페퍼 - 레드', themes: ['light', 'dark'] },
  { id: 'solarized', label: '솔라라이즈드', themes: ['light', 'dark'] },
  { id: 'clean', label: '클린 모던', themes: ['light'] },
  { id: 'obsidian', label: '옵시디언 차콜', themes: ['dark'] }
];
const DEFAULT_THEME_STYLE = 'latte';
const DESKTOP_THEME_BAR_COLORS = {
  dark: { latte: '#231d1a', solarized: '#073642', obsidian: '#12141c', dana: '#1c1917' },
  light: { latte: '#f7f2eb', solarized: '#eee8d5', clean: '#ffffff', dana: '#f7f3e9' }
};

function syncDesktopMetaThemeColor(themeId, styleId) {
  try {
    const barColor = (DESKTOP_THEME_BAR_COLORS[themeId] && DESKTOP_THEME_BAR_COLORS[themeId][styleId])
      || (themeId === 'dark' ? '#231d1a' : '#f7f2eb');
    const metaTheme = document.querySelector('meta[name="theme-color"]');
    if (metaTheme) {
      metaTheme.setAttribute('content', barColor);
    }
    if (typeof syncBrandThemeIcons === 'function') {
      syncBrandThemeIcons(themeId, styleId);
    }
    if (window.chrome && window.chrome.webview && typeof window.chrome.webview.postMessage === 'function') {
      window.chrome.webview.postMessage({
        type: 'paperdana:theme',
        theme: themeId,
        style: styleId,
        captionColor: barColor
      });
    }
  } catch (_) { }
}

function getCurrentThemeId() {
  const t = document.documentElement.getAttribute('data-theme');
  return (t === 'dark') ? 'dark' : 'light';
}

function getAvailableThemeStyles(theme) {
  const curTheme = theme || getCurrentThemeId();
  return THEME_STYLES.filter(s => s.themes.includes(curTheme));
}

function getThemeStyleValue(theme) {
  const curTheme = theme || getCurrentThemeId();
  const savedForTheme = localStorage.getItem('paperdana_theme_style_' + curTheme);
  const savedGlobal = localStorage.getItem('paperdana_theme_style');
  const candidate = savedForTheme || savedGlobal;
  const available = getAvailableThemeStyles(curTheme);
  return (candidate && available.some(s => s.id === candidate)) ? candidate : DEFAULT_THEME_STYLE;
}

function syncThemeStyleOptions(theme) {
  if (!dom.settingAppThemeStyle) return;
  const curTheme = theme || getCurrentThemeId();
  const available = getAvailableThemeStyles(curTheme);
  const activeValue = getThemeStyleValue(curTheme);

  dom.settingAppThemeStyle.innerHTML = available
    .map(s => `<option value="${s.id}">${s.label}</option>`)
    .join('');
  dom.settingAppThemeStyle.value = activeValue;
}

function applyThemeStyle(styleName, persist = false, specificTheme = null) {
  const curTheme = specificTheme || getCurrentThemeId();
  const available = getAvailableThemeStyles(curTheme);
  const validStyle = available.some(s => s.id === styleName) ? styleName : DEFAULT_THEME_STYLE;

  document.documentElement.setAttribute('data-theme-style', validStyle);
  syncDesktopMetaThemeColor(curTheme, validStyle);

  if (dom.settingAppThemeStyle && dom.settingAppThemeStyle.value !== validStyle) {
    dom.settingAppThemeStyle.value = validStyle;
  }

  broadcastPdfViewerTheme(curTheme, validStyle);

  if (persist) {
    try {
      localStorage.setItem('paperdana_theme_style', validStyle);
      localStorage.setItem('paperdana_theme_style_' + curTheme, validStyle);
    } catch (e) { }
    if (!state.settings) state.settings = {};
    state.settings.theme_style = validStyle;
    state.settings['theme_style_' + curTheme] = validStyle;
  }
}

/* ==========================================================================
   Background Texture Value Helpers
   --------------------------------------------------------------------------
   배경 질감은 테마와 직교 축이다. 저장 값은 'none' 또는 프리셋 이름 하나이다.
     'none'           — 질감 없음 (기본값)
     'gray-texture'   — 잔결 종이 질감
     'white-paper'    — 주름진 종이 질감
     'mulberry-paper' — 닥나무 종이 질감
     'soft-plaster'   — 부드러운 석고 질감
   과거 버전은 'paper' 를 썼으므로 읽기 시점에 1회 변환한다.
   값 이름이 실제 재질과 일치해야 프리셋을 늘릴 때 혼동이 없다
   ('paper' 는 이 프로젝트에서 "논문"을 뜻하기도 한다).

   새 프리셋 추가 시 이 파일에서 고칠 곳은 TEXTURE_PRESETS 배열 하나뿐이다.
   CSS 는 [data-texture]:not([data-texture="none"]) 로 값과 무관하게 켜지고,
   톤·블렌드는 프리셋별 토큰 블록이 담당한다.
   ========================================================================== */
/** localStorage 우선, 없으면 DB 설정, 그것도 없으면 'none'. 반환 전 정규화한다. */
function getTextureValue() {
  let local = null;
  try { local = localStorage.getItem(TEXTURE_STORAGE_KEY); } catch (e) { }
  const server = (state.settings && state.settings.background_texture) || null;
  return normalizeTextureValue(local || server || TEXTURE_NONE);
}

/** 현재 값이 켜져 있으면 그 프리셋을, 꺼져 있으면 이전에 선택했던 프리셋(또는 첫 프리셋)을 돌려준다. */
function getActiveTexturePreset() {
  const v = getTextureValue();
  if (isTextureEnabled(v)) return v;
  let lastActive = null;
  try { lastActive = localStorage.getItem(TEXTURE_LAST_ACTIVE_KEY); } catch (e) { }
  if (lastActive && isTextureEnabled(lastActive) && TEXTURE_VALID_VALUES.has(lastActive)) {
    return lastActive;
  }
  return TEXTURE_PRESETS[0].value;
}

/**
 * 질감 값을 data-texture 속성에 그대로 반영하고 localStorage 를 갱신한다.
 * @param {string} value - 'none' 이면 속성을 제거하고, 그 외 값은 그대로 설정한다.
 * @param {boolean} persist - DB/로컬 설정에 저장할지 여부.
 */
function applyTextureValue(value, persist = false) {
  const v = normalizeTextureValue(value) || TEXTURE_NONE;
  const root = document.documentElement;
  if (v === TEXTURE_NONE) {
    root.removeAttribute('data-texture');
  } else {
    root.setAttribute('data-texture', v);
    try {
      localStorage.setItem(TEXTURE_LAST_ACTIVE_KEY, v);
    } catch (e) { }
  }

  // 레거시 체크박스(있을 경우)와 프리셋 셀렉트를 모두 현재 값에 맞춘다.
  if (dom.settingBackgroundTexture) {
    dom.settingBackgroundTexture.checked = isTextureEnabled(v);
  }
  if (dom.settingTexturePreset && dom.settingTexturePreset.value !== v) {
    dom.settingTexturePreset.value = v;
  }

  try {
    localStorage.setItem(TEXTURE_STORAGE_KEY, v);
  } catch (e) { }

  // 적용 표면(범위)과 강도는 질감 on/off 와 별개 축이지만, 질감이 꺼지면
  // 모든 레이어가 사라지므로 여기서 한 번 더 동기화한다.
  // 두 하위 행을 숨기고 보이는 것은 layout.css 의 html:not([data-texture]) 규칙이다.
  applyTextureScope();
  applyTextureStrength(getTextureStrength());

  if (persist) {
    if (!state.settings) state.settings = {};
    state.settings.background_texture = v;
    savePartialSettings({ background_texture: v });
  }
}

/* ---------------------------------------------------------------------------
   Background Texture Scope (적용 표면)
   --------------------------------------------------------------------------
   질감을 어느 표면에 입힐지 고르는 3개의 독립 토글이다.
     bg       — body::before (배경)
     chrome   — .app-sidebar::before / .view-nav-bar::before (상단·사이드바)
     floating — FAB·캡슐·토스트·위성 버튼 (플로팅 요소)

   저장 규약: "꺼진 표면만" localStorage 에 콤마 목록으로 남긴다.
     기본값(아무것도 끄지 않음) → 빈 문자열 → html 에 속성 없음 → CSS 는 종전과 동일.
   세 표면은 서로 독립이다: 사이드바·내비바·FAB 는 각자 자기 배경(--navbar-bg 등)을
   갖고 있어서 배경(body::before)을 꺼도 질감이 정상적으로 얹힌다.
   index.html 의 인라인 FOUC 스크립트와 키·값이 반드시 같아야 한다.
   ------------------------------------------------------------------------- */
// [Modularized] TEXTURE_SCOPE_STORAGE_KEY moved to static/js/core/paperdana_core.js
const TEXTURE_SURFACES = ['bg', 'chrome', 'floating'];

/** 저장된 "꺼진 표면" 집합. 알 수 없는 값은 버린다. */
function getTextureScopeOff() {
  let raw = null;
  try { raw = localStorage.getItem(TEXTURE_SCOPE_STORAGE_KEY); } catch (e) { }
  const off = new Set();
  String(raw || '').split(',').forEach((surface) => {
    if (TEXTURE_SURFACES.indexOf(surface) !== -1) off.add(surface);
  });
  return off;
}

function setTextureScopeOff(offSet) {
  const list = TEXTURE_SURFACES.filter((surface) => offSet.has(surface));
  try {
    localStorage.setItem(TEXTURE_SCOPE_STORAGE_KEY, list.join(','));
  } catch (e) { }
}

/**
 * 현재 표면 설정을 html[data-texture-*="off"] 에 반영하고 체크박스를 동기화한다.
 * 세 표면은 완전히 독립이므로 한쪽을 꺼도 다른 쪽 상태는 건드리지 않는다.
 * 질감 자체가 꺼져 있으면 속성을 전부 지우되, 체크 상태는 저장된 선호를 그대로 보여준다.
 */
function applyTextureScope() {
  const root = document.documentElement;
  const textureOn = isTextureEnabled(getTextureValue());
  const off = getTextureScopeOff();

  TEXTURE_SURFACES.forEach((surface) => {
    const attr = 'data-texture-' + surface;
    if (textureOn && off.has(surface)) root.setAttribute(attr, 'off');
    else root.removeAttribute(attr);
  });

  const bind = (input, surface) => {
    if (!input) return;
    input.checked = !off.has(surface);
    // 질감이 '없음'이면 어느 표면을 골라도 보이는 것이 없으므로 조작을 막는다.
    input.disabled = !textureOn;
  };
  bind(dom.settingTextureScopeBg, 'bg');
  bind(dom.settingTextureScopeChrome, 'chrome');
  bind(dom.settingTextureScopeFloating, 'floating');
  if (typeof updateQuickThemeFABUI === 'function') {
    updateQuickThemeFABUI();
  }
}

/** 체크박스 하나를 바꾼다. 다른 표면의 선택은 그대로 둔다. */
function setTextureScopeSurface(surface, enabled) {
  const off = getTextureScopeOff();
  if (enabled) off.delete(surface);
  else off.add(surface);
  setTextureScopeOff(off);
  applyTextureScope();
}

/* ---------------------------------------------------------------------------
   Background Texture Strength (강도)
   --------------------------------------------------------------------------
   질감의 진하기를 3단계로 고른다. 프리셋의 --bg-texture-opacity 는 "진하게"
   (배율 1)의 값이고, 단계는 --bg-texture-strength 배율을 곱해 만든다
   (CSS 11개 레이어). 약하게 0.45 / 보통 0.65 / 진하게 1.00.

   저장 규약: "보통"은 저장하지 않는다.
     빈 값 → html 에 data-texture-strength 속성 없음 → CSS 기본값 0.65 적용.
     즉 "속성이 없음"이 곧 "보통"이라는 규약은 그대로다.
   적용 표면과 달리 이 값은 질감이 꺼져 있어도 유지된다. 질감을 다시 켜면
   이전에 고른 단계가 그대로 살아나는 편이 자연스럽다 (재선택 비용 제거).
   index.html / mobile.html 인라인 FOUC 스크립트와 키·화이트리스트가 같아야 한다.
   ------------------------------------------------------------------------- */
// [Modularized] TEXTURE_STRENGTH_STORAGE_KEY moved to static/js/core/paperdana_core.js
const TEXTURE_STRENGTH_VALUES = ['weak', 'normal', 'strong'];
const TEXTURE_STRENGTH_DEFAULT = 'normal';

/** 저장된 강도. 알 수 없는 값은 기본값으로 떨어뜨린다. */
function getTextureStrength() {
  let raw = null;
  try { raw = localStorage.getItem(TEXTURE_STRENGTH_STORAGE_KEY); } catch (e) { }
  return TEXTURE_STRENGTH_VALUES.includes(raw) ? raw : TEXTURE_STRENGTH_DEFAULT;
}

/** 강도를 html 속성·세그먼트 버튼에 반영한다. '보통'은 속성을 제거한다. */
function applyTextureStrength(value) {
  const v = TEXTURE_STRENGTH_VALUES.includes(value) ? value : TEXTURE_STRENGTH_DEFAULT;
  const root = document.documentElement;

  if (v === TEXTURE_STRENGTH_DEFAULT) root.removeAttribute('data-texture-strength');
  else root.setAttribute('data-texture-strength', v);

  // 세그먼트 active 동기화.
  // 질감이 '없음'일 때의 처리는 여기서 하지 않는다 — layout.css 의
  // html:not([data-texture]) 규칙이 행 자체를 display:none 으로 숨기므로
  // 버튼을 disabled 로 만들 이유가 없다. 스타일과 상태의 소유자를 한 곳으로 모은다.
  if (dom.settingTextureStrengthSegment) {
    dom.settingTextureStrengthSegment.querySelectorAll('.btn-segment').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.strength === v);
    });
  }
}

/** 강도를 바꾸고 저장한다 (기기별). DB 저장 없음 — 표시 장치 의존 값이다. */
function setTextureStrength(value) {
  const v = TEXTURE_STRENGTH_VALUES.includes(value) ? value : TEXTURE_STRENGTH_DEFAULT;
  try {
    if (v === TEXTURE_STRENGTH_DEFAULT) localStorage.removeItem(TEXTURE_STRENGTH_STORAGE_KEY);
    else localStorage.setItem(TEXTURE_STRENGTH_STORAGE_KEY, v);
  } catch (e) { }
  applyTextureStrength(v);
}

/* ---------------------------------------------------------------------------
   상세 보기 본문 최대 폭 (기기별 — 서재 DB 에 저장하지 않는다)
   값이 곧 :root[data-content-width] 속성이며, 실제 px 은 base.css 의
   --content-max-width 토큰 한 곳에만 있다. index.html <head> 인라인 스크립트와
   저장 키·화이트리스트가 반드시 일치해야 FOUC 가 없다.
   --------------------------------------------------------------------------- */
const DETAIL_WIDTH_KEY = 'paperdana_detail_content_width';
const DETAIL_WIDTH_VALUES = ['narrow', 'medium', 'wide', 'full'];
const DETAIL_WIDTH_DEFAULT = 'medium';

/** 화면 너비 값을 data-content-width 에 반영하고 세그먼트 active 를 맞춘다. */
function applyDetailContentWidth(value, persist = true) {
  const v = DETAIL_WIDTH_VALUES.includes(value) ? value : DETAIL_WIDTH_DEFAULT;
  document.documentElement.setAttribute('data-content-width', v);

  if (dom.settingDetailWidthSegment) {
    dom.settingDetailWidthSegment.querySelectorAll('.btn-segment').forEach(btn => {
      btn.classList.toggle('active', btn.dataset.width === v);
    });
  }

  if (dom.fabDetailWidthGroup) {
    dom.fabDetailWidthGroup.querySelectorAll('.btn-fab-pill').forEach(btn => {
      btn.classList.toggle('active', btn.dataset.width === v);
    });
  }

  if (persist) {
    try { localStorage.setItem(DETAIL_WIDTH_KEY, v); } catch (e) { }
  }
  return v;
}

/* ---------------------------------------------------------------------------
   서가 리스트형 최대 폭 (기기별 — 서재 DB 에 저장하지 않는다)
   상세 보기(DETAIL_WIDTH_*)와 동일한 4단계(narrow/medium/wide/full) 규격과
   동일한 px 상한(--list-max-width)을 공유한다.
   --------------------------------------------------------------------------- */
const LIST_WIDTH_KEY = 'paperdana_list_width';
const SHEET_WIDTH_KEY = 'paperdana_sheet_width';
const LIST_WIDTH_VALUES = ['narrow', 'medium', 'wide', 'full'];
const LIST_WIDTH_DEFAULT = 'medium';
const SHEET_WIDTH_DEFAULT = 'medium';

const LIST_WIDTH_TO_FAB_SIZE = {
  narrow: 'small',
  medium: 'medium',
  wide: 'large',
  full: 'xlarge'
};
const FAB_SIZE_TO_LIST_WIDTH = {
  small: 'narrow',
  medium: 'medium',
  large: 'wide',
  xlarge: 'full'
};

function applyScopedWidthMode(attrName, storageKey, segmentEl, value, defaultVal, persist) {
  const v = LIST_WIDTH_VALUES.includes(value) ? value : defaultVal;
  document.documentElement.setAttribute(attrName, v);

  if (segmentEl) {
    segmentEl.querySelectorAll('.btn-segment').forEach(btn => {
      btn.classList.toggle('active', btn.dataset.width === v);
    });
  }

  if (persist) {
    try { localStorage.setItem(storageKey, v); } catch (e) { }
  }
  if (typeof updateQuickViewFABUI === 'function' && state && state.settings) {
    updateQuickViewFABUI();
  }
  return v;
}

/** 서가 리스트형 너비 값을 data-list-width 에 반영하고 세그먼트·FAB active 를 맞춘다. */
function applyListContentWidth(value, persist = true) {
  return applyScopedWidthMode('data-list-width', LIST_WIDTH_KEY, dom.settingListWidthSegment, value, LIST_WIDTH_DEFAULT, persist);
}

/** 서가 시트형 전체 너비 값을 data-sheet-width 에 반영하고 세그먼트·FAB active 를 맞춘다. */
function applySheetContentWidth(value, persist = true) {
  return applyScopedWidthMode('data-sheet-width', SHEET_WIDTH_KEY, dom.settingSheetWidthSegment, value, SHEET_WIDTH_DEFAULT, persist);
}

/* ---------------------------------------------------------------------------
   서가 리스트형 행 높이 및 상하 간격 (기기별 — 서재 DB 에 저장하지 않는다)
   4단계: small(낮게) / medium(보통) / large(높게) / xlarge(더 높게)
   --------------------------------------------------------------------------- */
const LIST_HEIGHT_KEY = 'paperdana_list_row_height';
const LIST_HEIGHT_VALUES = ['small', 'medium', 'large', 'xlarge'];
const LIST_HEIGHT_DEFAULT = 'medium';

/** 서가 리스트형 높이 값을 data-list-height 에 반영하고 세그먼트·FAB active 를 맞춘다. */
function applyListRowHeight(value, persist = true) {
  const v = LIST_HEIGHT_VALUES.includes(value) ? value : LIST_HEIGHT_DEFAULT;
  document.documentElement.setAttribute('data-list-height', v);

  if (dom.settingListHeightSegment) {
    dom.settingListHeightSegment.querySelectorAll('.btn-segment').forEach(btn => {
      btn.classList.toggle('active', btn.dataset.height === v);
    });
  }

  if (persist) {
    try { localStorage.setItem(LIST_HEIGHT_KEY, v); } catch (e) { }
  }
  if (typeof updateQuickViewFABUI === 'function' && state && state.settings) {
    updateQuickViewFABUI();
  }
  return v;
}

/* ---------------------------------------------------------------------------
   미니 사이드바 너비 & 버튼 크기 (기기별 — 서재 DB 에 저장하지 않는다)
   너비 3단계: narrow(좁게, 32px) / normal(보통, 46px, 기본값) / wide(넓게, 58px)
   버튼 3단계: sm(작게, 16/20px, 기본값) / md(보통, 20/26px) / lg(크게, 24/32px)
   --------------------------------------------------------------------------- */
const MINI_RAIL_KEY = 'paperdana_mini_rail';
const MINI_RAIL_VALUES = ['narrow', 'normal', 'wide'];
const MINI_RAIL_DEFAULT = 'normal';

const MINI_RAIL_BTN_KEY = 'paperdana_mini_rail_btn';
const MINI_RAIL_BTN_VALUES = ['sm', 'md', 'lg', 'xl'];
const MINI_RAIL_BTN_DEFAULT = 'md';

/** 현재 레일 폭에서 허용되는 최대 버튼 크기를 반환한다. */
function getMaxMiniRailBtnSize(railValue) {
  if (railValue === 'narrow') return 'md';
  if (railValue === 'wide') return 'xl';
  return 'lg';
}

/** 요청된 버튼 크기를 현재 레일 폭 허용 범위 내로 클램프한다. */
function clampMiniRailBtnSize(btnValue, railValue) {
  const idx = MINI_RAIL_BTN_VALUES.indexOf(btnValue);
  const maxIdx = MINI_RAIL_BTN_VALUES.indexOf(getMaxMiniRailBtnSize(railValue));
  if (idx < 0) return MINI_RAIL_BTN_DEFAULT;
  return MINI_RAIL_BTN_VALUES[Math.min(idx, maxIdx)];
}

/** 설정 세그먼트와 FAB 캡슐의 버튼 크기 active / disabled / 안내 툴팁을 동기화한다. */
function syncMiniRailBtnConstraintsUI(railValue, effectiveBtnSize) {
  const maxIdx = MINI_RAIL_BTN_VALUES.indexOf(getMaxMiniRailBtnSize(railValue));
  const getBlockedTooltip = (val) => {
    if (val === 'md') return '보통 이상 미니 사이드바 너비에서 사용할 수 있습니다';
    if (val === 'lg') return '넓게(L) 미니 사이드바 너비에서 사용할 수 있습니다';
    return '';
  };

  if (dom.settingMiniRailBtnSizeSegment) {
    dom.settingMiniRailBtnSizeSegment.querySelectorAll('.btn-segment').forEach(btn => {
      const val = btn.dataset.miniRailBtn || MINI_RAIL_BTN_DEFAULT;
      const idx = MINI_RAIL_BTN_VALUES.indexOf(val);
      const blocked = idx > maxIdx;
      btn.disabled = blocked;
      btn.classList.toggle('active', val === effectiveBtnSize);
      if (blocked) {
        btn.setAttribute('data-tooltip', getBlockedTooltip(val));
      } else {
        btn.removeAttribute('data-tooltip');
      }
    });
  }

  const btnPills = [dom.btnFabRailBtnSm, dom.btnFabRailBtnMd, dom.btnFabRailBtnLg, dom.btnFabRailBtnXl];
  btnPills.forEach(pill => {
    if (!pill) return;
    const val = pill.dataset.miniRailBtn || MINI_RAIL_BTN_DEFAULT;
    const idx = MINI_RAIL_BTN_VALUES.indexOf(val);
    const blocked = idx > maxIdx;
    pill.disabled = blocked;
    pill.classList.toggle('active', val === effectiveBtnSize);
    if (blocked) {
      pill.setAttribute('data-tooltip', getBlockedTooltip(val));
    } else {
      pill.removeAttribute('data-tooltip');
    }
  });
}

/** 미니 사이드바 버튼 크기를 data-mini-rail-btn 에 반영하고 UI 상태를 동기화한다. */
function applyMiniRailBtnSize(value, persist = true, options = {}) {
  const currentRail = localStorage.getItem(MINI_RAIL_KEY) || MINI_RAIL_DEFAULT;
  const requested = MINI_RAIL_BTN_VALUES.includes(value) ? value : MINI_RAIL_BTN_DEFAULT;
  const effective = clampMiniRailBtnSize(requested, currentRail);

  if (effective === MINI_RAIL_BTN_DEFAULT) {
    document.documentElement.removeAttribute('data-mini-rail-btn');
  } else {
    document.documentElement.setAttribute('data-mini-rail-btn', effective);
  }

  syncMiniRailBtnConstraintsUI(currentRail, effective);

  if (persist) {
    try {
      if (effective === MINI_RAIL_BTN_DEFAULT) {
        localStorage.removeItem(MINI_RAIL_BTN_KEY);
      } else {
        localStorage.setItem(MINI_RAIL_BTN_KEY, effective);
      }
    } catch (e) { }
  }

  if (typeof repositionOpenCapsules === 'function') {
    repositionOpenCapsules({ preserveSidebarTop: !!options.preserveSidebarTop });
  }
  return effective;
}

/** 미니 사이드바 레일 폭 값을 data-mini-rail 에 반영하고 세그먼트 active, 연동 버튼 크기 및 캡슐 위치를 갱신한다. */
function applyMiniRail(value, persist = true) {
  const v = MINI_RAIL_VALUES.includes(value) ? value : MINI_RAIL_DEFAULT;
  const isSidebarFlyoutOpen = !!(dom.quickSidebarFAB && dom.quickSidebarFAB.classList.contains('expanded'));
  if (v === 'normal') {
    document.documentElement.removeAttribute('data-mini-rail');
  } else {
    document.documentElement.setAttribute('data-mini-rail', v);
  }

  if (dom.settingMiniRailSegment) {
    dom.settingMiniRailSegment.querySelectorAll('.btn-segment').forEach(btn => {
      btn.classList.toggle('active', (btn.dataset.miniRail || 'normal') === v);
    });
  }

  const railPills = [dom.btnFabRailNarrow, dom.btnFabRailNormal, dom.btnFabRailWide];
  railPills.forEach(pill => {
    if (pill) pill.classList.toggle('active', (pill.dataset.miniRail || 'normal') === v);
  });

  if (persist) {
    try {
      if (v === 'normal') {
        localStorage.removeItem(MINI_RAIL_KEY);
      } else {
        localStorage.setItem(MINI_RAIL_KEY, v);
      }
    } catch (e) { }
    // 레일 너비를 바꿀 때 현재 버튼 크기가 새 너비 허용치를 넘으면 하향(클램프)하고, 아니면 유지한다.
    applyMiniRailBtnSize(localStorage.getItem(MINI_RAIL_BTN_KEY) || MINI_RAIL_BTN_DEFAULT, true, { preserveSidebarTop: isSidebarFlyoutOpen });
  } else {
    applyMiniRailBtnSize(localStorage.getItem(MINI_RAIL_BTN_KEY) || MINI_RAIL_BTN_DEFAULT, false, { preserveSidebarTop: isSidebarFlyoutOpen });
  }

  if (typeof repositionOpenCapsules === 'function') {
    repositionOpenCapsules({ preserveSidebarTop: isSidebarFlyoutOpen });
  }
  return v;
}
window.applyMiniRail = applyMiniRail;
window.applyMiniRailBtnSize = applyMiniRailBtnSize;

/**
 * 하위호환 boolean 래퍼. "끈다/켠다"가 의도인 호출부를 그대로 동작시킨다.
 * 켤 때는 현재 프리셋을 유지하고, 꺼져 있었으면 첫 프리셋을 고른다.
 * @param {boolean} enabled - true 면 질감을 켠다.
 * @param {boolean} persist - DB/로컬 설정에 저장할지 여부.
 */
function applyTexture(enabled, persist = false) {
  applyTextureValue(enabled ? getActiveTexturePreset() : TEXTURE_NONE, persist);
}

function rollbackThemePreview(targetTheme = null) {
  const themeToRestore = targetTheme
    || localStorage.getItem('paperdana_theme')
    || document.documentElement.getAttribute('data-theme')
    || state.originalTheme
    || (state.settings && state.settings.theme)
    || 'light';
  const validTheme = toDomThemeId(themeToRestore);
  applyTheme(validTheme, false);
}

const _hostDisplaySync = {
  enabled: null, // null=미판정, true=본체 PC 활성, false=원격 기기(localStorage 단독)
  hookInstalled: false,
  applyingRemote: false,
  updatedAt: 0,
  lastCheckMs: 0,
  pendingPatch: {},
  flushTimer: null
};

function _applyPrefsMapToLocalStorage(prefsMap) {
  if (!prefsMap || typeof prefsMap !== 'object') return false;
  let changed = false;
  _hostDisplaySync.applyingRemote = true;
  try {
    for (const [k, v] of Object.entries(prefsMap)) {
      if (typeof PaperdanaCore !== 'undefined' && !PaperdanaCore.isHostDisplayPrefKey(k)) continue;
      if (typeof v !== 'string') continue;
      try {
        if (localStorage.getItem(k) !== v) {
          localStorage.setItem(k, v);
          changed = true;
        }
        if (k === 'paperdana_theme' && (v === 'light' || v === 'dark')) {
          document.cookie = `paperdana_theme=${v}; path=/; max-age=31536000; SameSite=Lax`;
        }
      } catch (_) { }
    }
  } finally {
    _hostDisplaySync.applyingRemote = false;
  }
  return changed;
}

function _flushHostDisplayPrefs(keepalive = false) {
  if (_hostDisplaySync.enabled !== true) return;
  if (_hostDisplaySync.flushTimer) {
    clearTimeout(_hostDisplaySync.flushTimer);
    _hostDisplaySync.flushTimer = null;
  }
  const patch = _hostDisplaySync.pendingPatch;
  const keys = Object.keys(patch);
  if (keys.length === 0) return;
  _hostDisplaySync.pendingPatch = {};

  fetch('/api/host-display-prefs', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ patch }),
    keepalive: !!keepalive
  })
    .then(async (res) => {
      if (res.status === 401 || res.status === 403) {
        _hostDisplaySync.enabled = false;
        return;
      }
      if (res.ok) {
        const data = await res.json();
        if (data && typeof data.updated_at === 'number' && data.updated_at > _hostDisplaySync.updatedAt) {
          _hostDisplaySync.updatedAt = data.updated_at;
        }
      }
    })
    .catch(() => { });
}

function _scheduleHostDisplaySync(key, valueOrNull) {
  if (_hostDisplaySync.enabled !== true || _hostDisplaySync.applyingRemote) return;
  if (typeof PaperdanaCore === 'undefined' || !PaperdanaCore.isHostDisplayPrefKey(key)) return;
  _hostDisplaySync.pendingPatch[key] = valueOrNull;
  if (_hostDisplaySync.flushTimer) clearTimeout(_hostDisplaySync.flushTimer);
  _hostDisplaySync.flushTimer = setTimeout(() => _flushHostDisplayPrefs(false), 180);
}

function _installHostDisplayStorageHook() {
  if (_hostDisplaySync.hookInstalled || typeof Storage === 'undefined') return;
  _hostDisplaySync.hookInstalled = true;
  const origSetItem = Storage.prototype.setItem;
  const origRemoveItem = Storage.prototype.removeItem;
  Storage.prototype.setItem = function (k, v) {
    origSetItem.call(this, k, v);
    try {
      if (this === window.localStorage) _scheduleHostDisplaySync(String(k), String(v));
    } catch (_) { }
  };
  Storage.prototype.removeItem = function (k) {
    origRemoveItem.call(this, k);
    try {
      if (this === window.localStorage) _scheduleHostDisplaySync(String(k), null);
    } catch (_) { }
  };
  window.addEventListener('pagehide', () => _flushHostDisplayPrefs(true));
  const onFocusOrVisible = () => {
    if (document.visibilityState === 'visible') {
      refreshHostDisplayPrefsIfChanged();
    }
  };
  window.addEventListener('focus', onFocusOrVisible);
  document.addEventListener('visibilitychange', onFocusOrVisible);
}

async function initHostDisplayPrefsSync() {
  if (_hostDisplaySync.enabled === false) return;
  try {
    const res = await fetch('/api/host-display-prefs');
    if (res.status === 401 || res.status === 403) {
      _hostDisplaySync.enabled = false;
      return;
    }
    if (!res.ok) return;
    _hostDisplaySync.enabled = true;
    _installHostDisplayStorageHook();
    const data = await res.json();
    const serverPrefs = (data && data.prefs && typeof data.prefs === 'object') ? data.prefs : {};
    const serverKeys = Object.keys(serverPrefs);
    if (serverKeys.length > 0) {
      _applyPrefsMapToLocalStorage(serverPrefs);
      if (typeof data.updated_at === 'number') {
        _hostDisplaySync.updatedAt = data.updated_at;
      }
    } else if (typeof PaperdanaCore !== 'undefined') {
      // 최초 전환 시 본체 브라우저의 기존 localStorage 표시 설정을 서버 파일에 1회 시드
      const seed = PaperdanaCore.collectLocalDisplayPrefs(localStorage);
      if (Object.keys(seed).length > 0) {
        const putRes = await fetch('/api/host-display-prefs', {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ patch: seed })
        });
        if (putRes.ok) {
          const saved = await putRes.json();
          if (saved && typeof saved.updated_at === 'number') {
            _hostDisplaySync.updatedAt = saved.updated_at;
          }
        }
      }
    }
  } catch (_) { }
}

function _hydrateLocalDeviceSettingsIntoState() {
  if (!state.settings) return;
  const localCardSize = localStorage.getItem('paperdana_card_size');
  if (localCardSize) state.settings.card_size = localCardSize;
  const localThumbHeight = localStorage.getItem('paperdana_thumbnail_height');
  if (localThumbHeight) state.settings.thumbnail_height = localThumbHeight;
  const localLayout = localStorage.getItem('paperdana_view_layout');
  if (localLayout) state.settings.view_layout = localLayout;
  const localListWidth = localStorage.getItem(LIST_WIDTH_KEY);
  if (localListWidth) state.settings.list_width = localListWidth;
  const localSheetWidth = localStorage.getItem(SHEET_WIDTH_KEY);
  if (localSheetWidth) state.settings.sheet_width = localSheetWidth;
  const localListHeight = localStorage.getItem(LIST_HEIGHT_KEY);
  if (localListHeight) state.settings.list_row_height = localListHeight;
  const localTheme = localStorage.getItem('paperdana_theme');
  if (localTheme) state.settings.theme = localTheme;
  const localThemeStyle = localStorage.getItem('paperdana_theme_style');
  if (localThemeStyle) state.settings.theme_style = localThemeStyle;
  const localInvert = localStorage.getItem('paperdana_dark_thumbnail_invert');
  if (localInvert !== null) state.settings.invert_dark_thumbnails = (localInvert === 'true');
  const localCardDisp = localStorage.getItem('paperdana_card_display');
  if (localCardDisp) {
    try { state.settings.card_display = JSON.parse(localCardDisp); } catch (_) { }
  }
  state.settings.background_texture = getTextureValue();
}

async function refreshHostDisplayPrefsIfChanged() {
  if (_hostDisplaySync.enabled !== true) return;
  if (Object.keys(_hostDisplaySync.pendingPatch).length > 0) return;
  const now = Date.now();
  if (now - _hostDisplaySync.lastCheckMs < 1500) return;
  _hostDisplaySync.lastCheckMs = now;
  try {
    const res = await fetch('/api/host-display-prefs');
    if (res.status === 401 || res.status === 403) {
      _hostDisplaySync.enabled = false;
      return;
    }
    if (!res.ok) return;
    const data = await res.json();
    const srvTs = (data && typeof data.updated_at === 'number') ? data.updated_at : 0;
    if (srvTs <= _hostDisplaySync.updatedAt) return;
    _hostDisplaySync.updatedAt = srvTs;
    const changed = _applyPrefsMapToLocalStorage(data.prefs);
    if (changed && state.settings) {
      _hydrateLocalDeviceSettingsIntoState();
      applySettings();
    }
  } catch (_) { }
}

async function loadSettings() {
  try {
    await initHostDisplayPrefsSync();
    const res = await fetch('/api/settings');
    if (res.ok) {
      state.settings = await res.json();
      _hydrateLocalDeviceSettingsIntoState();
      try {
        const localIncSub = localStorage.getItem('paperdana_include_subcollections');
        if (localIncSub === 'true' || localIncSub === 'false') {
          state.settings.include_subcollections = (localIncSub === 'true');
        }
      } catch (e) { }

      applySettings();
      // Apply default sort if set (localStorage priority for device scoping)
      const localSort = localStorage.getItem('paperdana_default_sort');
      const activeSort = localSort || state.settings?.default_sort;
      if (activeSort) {
        state.sortBy = activeSort;
        if (dom.sortSelect) {
          dom.sortSelect.value = state.sortBy;
        }
        updateQuickSortFABUI();
      }
    }
  } catch (e) {
    console.error('Failed to load settings:', e);
  }
}

function applySettings() {
  if (!state.settings) return;

  // 0. Apply Application Color Theme (Light / Dark - Device Scoped)
  const localTheme = localStorage.getItem('paperdana_theme');
  const currentTheme = localTheme || document.documentElement.getAttribute('data-theme') || (state.settings && state.settings.theme) || 'light';
  applyTheme(currentTheme, false);

  // 0-0. Apply Theme Style (서브 테마 - Device Scoped)
  applyThemeStyle(getThemeStyleValue(), false);

  // 다크 테마 썸네일 색상 반전 설정 반영 (Device Scoped)
  const localInvert = localStorage.getItem('paperdana_dark_thumbnail_invert');
  const invertDarkThumbnails = localInvert !== null
    ? (localInvert === 'true')
    : (state.settings.invert_dark_thumbnails !== false);
  document.documentElement.setAttribute('data-dark-thumbnail-invert', invertDarkThumbnails ? 'true' : 'false');

  // 5종 마커 색상 모드 반영 (Device Scoped)
  applyMarkerPaletteMode(getMarkerPaletteMode(), false);

  // 0-1. 배경 질감 반영 (Device Scoped, 테마와 직교)
  applyTextureValue(getTextureValue(), false);

  // 0-2. 서가 항목 모서리 둥글기 반영 (테스트 기능, Device Scoped)
  applyLibraryRadiusMode(getLibraryRadiusMode(), false);

  // 1. Apply Card Grid Size (Device Scoped)
  const size = localStorage.getItem('paperdana_card_size') || state.settings.card_size || 'medium';
  state.settings.card_size = size;
  if (dom.paperGrid) {
    dom.paperGrid.classList.remove('grid-size-small', 'grid-size-medium', 'grid-size-large', 'grid-size-xlarge');
    dom.paperGrid.classList.add(`grid-size-${size}`);

    // Apply Thumbnail Height (Ratio: small 1:0.5, medium 1:0.707, large 1:1.0, xlarge 1:1.414 - Device Scoped)
    let thumbHeight = localStorage.getItem('paperdana_thumbnail_height') || state.settings.thumbnail_height || 'medium';
    if (thumbHeight === 'low') thumbHeight = 'small';
    else if (thumbHeight === 'high') thumbHeight = 'xlarge';
    else if (thumbHeight === 'none') thumbHeight = 'medium';
    state.settings.thumbnail_height = thumbHeight;
    dom.paperGrid.classList.remove('thumb-ratio-small', 'thumb-ratio-medium', 'thumb-ratio-large', 'thumb-ratio-xlarge', 'thumb-ratio-low', 'thumb-ratio-high', 'thumb-ratio-none');
    dom.paperGrid.classList.add(`thumb-ratio-${thumbHeight}`);

    // 2. Apply Card Visibility Overrides
    const disp = state.settings.card_display || {};
    dom.paperGrid.classList.toggle('hide-author', disp.show_author === false);
    dom.paperGrid.classList.toggle('hide-year', disp.show_year === false);
    dom.paperGrid.classList.toggle('hide-journal', disp.show_journal === false);
    const isThumbVisible = (disp.show_thumbnail !== false && disp.hide_thumbnails !== true);
    dom.paperGrid.classList.toggle('hide-thumbnails', !isThumbVisible);

    // Apply View Layout Mode (card, list, or sheet - Device Scoped) & List Width
    const layout = localStorage.getItem('paperdana_view_layout') || state.settings.view_layout || 'card';
    const isList = (layout === 'list');
    const isSheet = (layout === 'sheet');
    state.settings.view_layout = layout;
    const listWidth = localStorage.getItem(LIST_WIDTH_KEY) || state.settings.list_width || LIST_WIDTH_DEFAULT;
    state.settings.list_width = applyListContentWidth(listWidth, false);
    const sheetWidth = localStorage.getItem(SHEET_WIDTH_KEY) || state.settings.sheet_width || SHEET_WIDTH_DEFAULT;
    state.settings.sheet_width = applySheetContentWidth(sheetWidth, false);
    const listHeight = localStorage.getItem(LIST_HEIGHT_KEY) || state.settings.list_row_height || LIST_HEIGHT_DEFAULT;
    state.settings.list_row_height = applyListRowHeight(listHeight, false);
    dom.paperGrid.classList.toggle('view-layout-list', isList);
    dom.paperGrid.classList.toggle('view-layout-sheet', isSheet);
    if (!isSheet) {
      dom.paperGrid.style.removeProperty('--sheet-grid-cols');
      if (window.SheetView) window.SheetView.closeColumnPickerPopover();
    }
    if (dom.libraryView) dom.libraryView.classList.toggle('is-sheet-mode', isSheet);
    if (dom.btnFabLayoutSheet) dom.btnFabLayoutSheet.classList.toggle('active', isSheet);
    if (dom.btnFabLayoutList) dom.btnFabLayoutList.classList.toggle('active', isList);
    if (dom.btnFabLayoutGrid) dom.btnFabLayoutGrid.classList.toggle('active', !isList && !isSheet);
    updateQuickViewFABUI();
  }

  // 3. Update Marker Filter Chips Text
  const labels = state.settings.marker_labels || {};
  const markerKeys = ['star', 'heart', 'circle', 'cross', 'check', 'memo', 'attachment', 'missing'];

  document.querySelectorAll('.marker-chips-group .marker-chip').forEach(btn => {
    const m = btn.dataset.marker;
    if (m && markerKeys.includes(m)) {
      const defaultName = getMarkerName(m);
      const label = getMarkerLabel(m);
      // 텍스트는 표시하지 않고 항상 아이콘 전용 칩 유지 (툴팁으로만 노출)
      const textEl = btn.querySelector('.chip-text');
      if (textEl) {
        textEl.textContent = '';
        textEl.style.display = 'none';
      }
      btn.classList.add('icon-only');
      btn.setAttribute('data-tooltip', label || defaultName);
    }
  });

  // 4. Update Detail Modal Markers Tooltip & Text
  document.querySelectorAll('#modalMarkersBar .btn-modal-marker').forEach(btn => {
    const m = btn.dataset.marker;
    if (m && markerKeys.includes(m)) {
      const defaultName = getMarkerName(m);
      const label = (labels && labels[m] !== undefined && labels[m] !== null) ? labels[m] : '';
      btn.setAttribute('data-tooltip', label || defaultName);
      const textEl = btn.querySelector('.marker-text');
      if (textEl) {
        textEl.textContent = label || defaultName;
      }
    }
  });

  // 5. Update Quick Marker Bar & Cards if already rendered
  document.querySelectorAll('.btn-quick-marker').forEach(btn => {
    const m = btn.dataset.marker;
    if (m && markerKeys.includes(m)) {
      const defaultName = getMarkerName(m);
      const label = (labels && labels[m] !== undefined && labels[m] !== null) ? labels[m] : '';
      btn.setAttribute('data-tooltip', label ? `${label} (${defaultName})` : defaultName);
    }
  });

  // 6. Update Library Name across Sidebar & Dropdown (only when actually changed)
  const newLibName = state.settings.library_name;
  if (newLibName && libraryState.current && libraryState.current.name !== newLibName) {
    libraryState.current.name = newLibName;
    loadLibraries().catch(() => { });
  }

  // 7. Update 2-Tier FAB UIs & Floating Indicators
  updateQuickViewFABUI();
  updateQuickSortFABUI();
  updateFabHiddenIndicator();
  updateSubcollectionsToggleUI();
}

function updateFabHiddenIndicator() {
  const hiddenMode = state.settings?.hidden_papers_mode || (state.settings?.show_hidden_papers ? 'show' : 'off');
  const isOnly = (hiddenMode === 'only');

  // 1. Sidebar '전체 글' / '숨긴 글' Label
  if (dom.navAllPapers) {
    const labelEl = dom.navAllPapers.querySelector('.nav-label');
    if (labelEl) {
      labelEl.textContent = isOnly ? '숨긴 글' : '전체 글';
    }
  }

  // 2. Main shelf title if viewing root library
  if (dom.sectionTitle && state.activeCollectionId === null) {
    dom.sectionTitle.textContent = isOnly ? '숨긴 글' : '전체 글';
  }

  // 3. Search FAB Floating Indicator
  if (!dom.btnFabSearchTrigger) return;
  dom.btnFabSearchTrigger.classList.toggle('fab-mode-hidden-only', isOnly);

  const defaultIconSpan = dom.btnFabSearchTrigger.querySelector('.fab-icon-default');
  if (defaultIconSpan) {
    if (isOnly) {
      defaultIconSpan.innerHTML = getMarkerSvg('hidden', '', 18);
    } else {
      defaultIconSpan.innerHTML = `
        ${lucideIcon('search', `width="18" height="18"`)}
      `;
    }
  }
}

function updateQuickSortFABUI() {
  const currentSort = state.sortBy || 'year_desc';

  // 1. 발행연도순 (year_desc: 올해 최신순 / year_asc: 1991 과거순)
  const isYear = (currentSort === 'year_desc' || currentSort === 'year_asc');
  if (dom.btnSortYear) {
    dom.btnSortYear.classList.toggle('active', isYear);
    const indText = currentSort === 'year_asc' ? '1991' : String(new Date().getFullYear());
    const indEl = dom.sortIndYear || document.getElementById('sortIndYear');
    if (indEl) indEl.textContent = indText;
  }

  // 2. 제목순 (title: Az / title_desc: Za)
  const isTitle = (currentSort === 'title' || currentSort === 'title_desc');
  if (dom.btnSortTitle) {
    dom.btnSortTitle.classList.toggle('active', isTitle);
    const indText = currentSort === 'title_desc' ? 'Za' : 'Az';
    const indEl = dom.sortIndTitle || document.getElementById('sortIndTitle');
    if (indEl) indEl.textContent = indText;
  }

  // 3. 글쓴이순 (author: Az / author_desc: Za)
  const isAuthor = (currentSort === 'author' || currentSort === 'author_desc');
  if (dom.btnSortAuthor) {
    dom.btnSortAuthor.classList.toggle('active', isAuthor);
    const indText = currentSort === 'author_desc' ? 'Za' : 'Az';
    const indEl = dom.sortIndAuthor || document.getElementById('sortIndAuthor');
    if (indEl) indEl.textContent = indText;
  }

  // 4. 학술지순 (journal: Az / journal_desc: Za)
  const isJournal = (currentSort === 'journal' || currentSort === 'journal_desc');
  if (dom.btnSortJournal) {
    dom.btnSortJournal.classList.toggle('active', isJournal);
    const indText = currentSort === 'journal_desc' ? 'Za' : 'Az';
    const indEl = dom.sortIndJournal || document.getElementById('sortIndJournal');
    if (indEl) indEl.textContent = indText;
  }
}

function positionCapsuleToTrigger(capsuleEl, triggerBtn, options = {}) {
  if (!capsuleEl || !triggerBtn) return;
  const parentAside = capsuleEl.closest('aside') || capsuleEl;
  const rect = triggerBtn.getBoundingClientRect();
  const top = rect.top + (rect.height / 2) - 22;
  const right = Math.max(10, window.innerWidth - rect.left + 8);
  if (!options.preserveTop || !parentAside.style.top) {
    parentAside.style.top = `${Math.max(10, Math.min(top, window.innerHeight - 88))}px`;
  }
  parentAside.style.right = `${right}px`;
  parentAside.style.bottom = 'auto';
  if (capsuleEl !== parentAside) {
    capsuleEl.style.top = 'auto';
    capsuleEl.style.bottom = 'auto';
  }
}

function repositionOpenCapsules(options = {}) {
  const isFull = (state.rightSidebarStage === 1);
  const pickVisibleTrigger = (fullBtn, railBtn, fallbackEl) => {
    if (isFull && fullBtn && fullBtn.offsetParent !== null) return fullBtn;
    return railBtn || fallbackEl;
  };
  if (dom.quickThemeFAB && dom.quickThemeFAB.classList.contains('expanded') && dom.quickThemeCapsule) {
    const trigger = pickVisibleTrigger(dom.btnRightFullTheme, dom.btnRightRailTheme, dom.quickThemeFAB.querySelector('.fab-trigger-btn'));
    if (trigger) positionCapsuleToTrigger(dom.quickThemeCapsule, trigger);
  }
  if (dom.quickViewFAB && dom.quickViewFAB.classList.contains('expanded') && dom.quickViewCapsule) {
    const trigger = pickVisibleTrigger(dom.btnRightFullView, dom.btnRightRailView, dom.quickViewFAB.querySelector('.fab-trigger-btn'));
    if (trigger) positionCapsuleToTrigger(dom.quickViewCapsule, trigger);
  }
  if (dom.quickDetailViewFAB && dom.quickDetailViewFAB.classList.contains('expanded') && dom.quickDetailViewCapsule) {
    const trigger = pickVisibleTrigger(dom.btnRightFullView, dom.btnRightRailView, dom.quickDetailViewFAB.querySelector('.fab-trigger-btn'));
    if (trigger) positionCapsuleToTrigger(dom.quickDetailViewCapsule, trigger);
  }
  if (dom.quickSortFAB && dom.quickSortFAB.classList.contains('expanded') && dom.quickSortCapsule) {
    const trigger = pickVisibleTrigger(dom.btnRightFullSort, dom.btnRightRailSort, dom.quickSortFAB.querySelector('.fab-trigger-btn'));
    if (trigger) positionCapsuleToTrigger(dom.quickSortCapsule, trigger);
  }
  if (dom.quickSidebarFAB && dom.quickSidebarFAB.classList.contains('expanded') && dom.quickSidebarCapsule) {
    const trigger = pickVisibleTrigger(dom.btnRightFullSidebar, dom.btnRightRailSidebar, dom.quickSidebarFAB.querySelector('.fab-trigger-btn'));
    if (trigger) positionCapsuleToTrigger(dom.quickSidebarCapsule, trigger, { preserveTop: !!options.preserveSidebarTop });
  }
}
window.repositionCapsules = repositionOpenCapsules;

function closeAllQuickFlyouts() {
  if (dom.quickThemeFAB?.classList.contains('expanded')) {
    dom.quickThemeFAB.classList.remove('expanded');
    dom.btnRightRailTheme?.classList.remove('active', 'open');
    dom.btnRightFullTheme?.classList.remove('active', 'open');
  }
  if (dom.quickViewFAB?.classList.contains('expanded')) {
    dom.quickViewFAB.classList.remove('expanded');
    dom.btnRightRailView?.classList.remove('active', 'open');
    dom.btnRightFullView?.classList.remove('active', 'open');
    dom.btnFabTrigger?.classList.remove('open');
  }
  if (dom.quickDetailViewFAB?.classList.contains('expanded')) {
    dom.quickDetailViewFAB.classList.remove('expanded');
    dom.btnRightRailView?.classList.remove('active', 'open');
    dom.btnRightFullView?.classList.remove('active', 'open');
  }
  if (dom.quickSortFAB?.classList.contains('expanded')) {
    dom.quickSortFAB.classList.remove('expanded');
    dom.btnRightRailSort?.classList.remove('active', 'open');
    dom.btnRightFullSort?.classList.remove('active', 'open');
    dom.btnSortFabTrigger?.classList.remove('open');
  }
  if (dom.quickSidebarFAB?.classList.contains('expanded')) {
    dom.quickSidebarFAB.classList.remove('expanded');
    dom.btnRightRailSidebar?.classList.remove('active', 'open');
    dom.btnRightFullSidebar?.classList.remove('active', 'open');
  }
}
window.closeAllQuickFlyouts = closeAllQuickFlyouts;

const QUICK_FLYOUT_SELECTOR =
  '#quickThemeFAB, #quickViewFAB, #quickDetailViewFAB, #quickSortFAB, #quickSidebarFAB, ' +
  '#btnRightRailTheme, #btnRightFullTheme, ' +
  '#btnRightRailView, #btnRightFullView, ' +
  '#btnRightRailSort, #btnRightFullSort, ' +
  '#btnRightRailSidebar, #btnRightFullSidebar';
let isMouseDownInsideQuickFlyout = false;

document.addEventListener('mousedown', (e) => {
  const target = e.target instanceof Element ? e.target : null;
  isMouseDownInsideQuickFlyout = !!(target && target.closest(QUICK_FLYOUT_SELECTOR));
});

window.addEventListener('mouseup', () => {
  setTimeout(() => {
    isMouseDownInsideQuickFlyout = false;
  }, 0);
});

window.addEventListener('blur', () => {
  isMouseDownInsideQuickFlyout = false;
});

// 바깥 클릭(Outside Click) 및 ESC 키 시 테마/보기/정렬/사이드바 플로팅 메뉴 자동 닫힘
// (캡슐 내부에서 시작된 눌림/드래그가 경계 밖으로 살짝 벗어나 떼어져도 닫히지 않는다)
document.addEventListener('click', (e) => {
  if (isMouseDownInsideQuickFlyout) {
    isMouseDownInsideQuickFlyout = false;
    return;
  }
  const target = e.target instanceof Element ? e.target : null;
  const isInsideCapsuleOrTrigger = !!(target && target.closest(QUICK_FLYOUT_SELECTOR));
  if (!isInsideCapsuleOrTrigger) {
    closeAllQuickFlyouts();
  }
});

document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') {
    closeAllQuickFlyouts();
  }
});

function initQuickThemeFAB() {
  if (!dom.quickThemeFAB) return;

  const bindThemeTrigger = (btn) => {
    if (!btn) return;
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      const willOpen = !dom.quickThemeFAB.classList.contains('expanded');
      dom.quickThemeFAB.classList.toggle('expanded');
      dom.btnRightRailTheme?.classList.toggle('active', willOpen);
      dom.btnRightRailTheme?.classList.toggle('open', willOpen);
      dom.btnRightFullTheme?.classList.toggle('active', willOpen);
      dom.btnRightFullTheme?.classList.toggle('open', willOpen);
      if (willOpen) {
        positionCapsuleToTrigger(dom.quickThemeCapsule, btn);
        if (dom.quickViewFAB) {
          dom.quickViewFAB.classList.remove('expanded');
          dom.btnRightRailView?.classList.remove('active', 'open');
          dom.btnRightFullView?.classList.remove('active', 'open');
        }
        if (dom.quickDetailViewFAB) {
          dom.quickDetailViewFAB.classList.remove('expanded');
          dom.btnRightRailView?.classList.remove('active', 'open');
          dom.btnRightFullView?.classList.remove('active', 'open');
        }
        if (dom.quickSortFAB) {
          dom.quickSortFAB.classList.remove('expanded');
          dom.btnRightRailSort?.classList.remove('active', 'open');
          dom.btnRightFullSort?.classList.remove('active', 'open');
        }
        if (dom.quickSidebarFAB) {
          dom.quickSidebarFAB.classList.remove('expanded');
          dom.btnRightRailSidebar?.classList.remove('active', 'open');
          dom.btnRightFullSidebar?.classList.remove('active', 'open');
        }
      }
    });
  };

  bindThemeTrigger(dom.btnRightRailTheme);
  bindThemeTrigger(dom.btnRightFullTheme);

  // 1. Theme Selection: Light / Dark
  const handleThemeChange = async (themeName) => {
    applyTheme(themeName, true);
    updateQuickThemeFABUI();
  };
  if (dom.btnFabThemeLight) {
    dom.btnFabThemeLight.addEventListener('click', (e) => {
      e.stopPropagation();
      handleThemeChange('light');
    });
  }
  if (dom.btnFabThemeDark) {
    dom.btnFabThemeDark.addEventListener('click', (e) => {
      e.stopPropagation();
      handleThemeChange('dark');
    });
  }

  // 2. 다크 썸네일 색상 반전 토글
  if (dom.btnFabInvertThumbToggle) {
    dom.btnFabInvertThumbToggle.addEventListener('click', async (e) => {
      e.stopPropagation();
      let currentInvert = false;
      const localInvert = localStorage.getItem('paperdana_dark_thumbnail_invert');
      if (localInvert !== null) {
        currentInvert = (localInvert === 'true');
      } else if (state.settings && state.settings.invert_dark_thumbnails !== undefined) {
        currentInvert = (state.settings.invert_dark_thumbnails !== false);
      } else {
        currentInvert = true;
      }
      const nextInvert = !currentInvert;
      if (!state.settings) state.settings = {};
      state.settings.invert_dark_thumbnails = nextInvert;
      try {
        localStorage.setItem('paperdana_dark_thumbnail_invert', nextInvert ? 'true' : 'false');
      } catch (err) { }
      document.documentElement.setAttribute('data-dark-thumbnail-invert', nextInvert ? 'true' : 'false');

      const btnOn = document.getElementById('btnInvertDarkThumbnailsOn');
      const btnOff = document.getElementById('btnInvertDarkThumbnailsOff');
      if (btnOn) btnOn.classList.toggle('active', nextInvert);
      if (btnOff) btnOff.classList.toggle('active', !nextInvert);

      updateQuickThemeFABUI();
      await savePartialSettings({ invert_dark_thumbnails: nextInvert });
    });
  }

  // 2-b. 5종 마커 색상 모드 토글 (컬러풀 <-> 테마 색상)
  if (dom.btnFabMarkerPaletteToggle) {
    dom.btnFabMarkerPaletteToggle.addEventListener('click', (e) => {
      e.stopPropagation();
      const nextMode = getMarkerPaletteMode() === 'theme' ? 'colorful' : 'theme';
      applyMarkerPaletteMode(nextMode, true);
    });
  }

  // 3. 배경 질감 텍스처 토글 (on / off)
  if (dom.btnFabTextureToggle) {
    dom.btnFabTextureToggle.addEventListener('click', (e) => {
      e.stopPropagation();
      const currentVal = getTextureValue();
      const isEnabled = isTextureEnabled(currentVal);
      applyTexture(!isEnabled, true);
      updateQuickThemeFABUI();
    });
  }

  // 4. 표면 적용 토글 (bg, chrome, floating)
  const setupScopeBtn = (btnEl, surface, name) => {
    if (!btnEl) return;
    btnEl.addEventListener('click', (e) => {
      e.stopPropagation();
      if (!isTextureEnabled(getTextureValue())) return;
      const off = getTextureScopeOff();
      const willEnable = off.has(surface);
      setTextureScopeSurface(surface, willEnable);
      updateQuickThemeFABUI();
    });
  };

  setupScopeBtn(dom.btnFabTextureScopeBg, 'bg', '본문 배경');
  setupScopeBtn(dom.btnFabTextureScopeChrome, 'chrome', '사이드바');
  setupScopeBtn(dom.btnFabTextureScopeFloating, 'floating', '플로팅 요소');

  // Initial sync
  updateQuickThemeFABUI();
}

function initQuickSortFAB() {
  if (!dom.quickSortFAB) return;

  const bindSortTrigger = (btn) => {
    if (!btn) return;
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      if (btn.disabled) return;
      const willOpen = !dom.quickSortFAB.classList.contains('expanded');
      dom.quickSortFAB.classList.toggle('expanded');
      dom.btnRightRailSort?.classList.toggle('active', willOpen);
      dom.btnRightRailSort?.classList.toggle('open', willOpen);
      dom.btnRightFullSort?.classList.toggle('active', willOpen);
      dom.btnRightFullSort?.classList.toggle('open', willOpen);
      if (willOpen) {
        positionCapsuleToTrigger(dom.quickSortCapsule, btn);
        if (dom.quickThemeFAB) {
          dom.quickThemeFAB.classList.remove('expanded');
          dom.btnRightRailTheme?.classList.remove('active', 'open');
          dom.btnRightFullTheme?.classList.remove('active', 'open');
        }
        if (dom.quickViewFAB) {
          dom.quickViewFAB.classList.remove('expanded');
          dom.btnRightRailView?.classList.remove('active', 'open');
          dom.btnRightFullView?.classList.remove('active', 'open');
          dom.btnFabTrigger?.classList.remove('open');
        }
        if (dom.quickDetailViewFAB) {
          dom.quickDetailViewFAB.classList.remove('expanded');
        }
        if (dom.quickSidebarFAB) {
          dom.quickSidebarFAB.classList.remove('expanded');
          dom.btnRightRailSidebar?.classList.remove('active', 'open');
          dom.btnRightFullSidebar?.classList.remove('active', 'open');
        }
      }
    });
  };

  bindSortTrigger(dom.btnRightRailSort || dom.btnSortFabTrigger);
  bindSortTrigger(dom.btnRightFullSort);

  // Handle Sort Button Clicks (한 번 더 누르면 오름/내림 토글)
  const handleSortClick = (sortType) => {
    let nextSort = 'year_desc';
    if (sortType === 'year') {
      nextSort = (state.sortBy === 'year_desc') ? 'year_asc' : 'year_desc';
    } else if (sortType === 'title') {
      nextSort = (state.sortBy === 'title') ? 'title_desc' : 'title';
    } else if (sortType === 'author') {
      nextSort = (state.sortBy === 'author') ? 'author_desc' : 'author';
    } else if (sortType === 'journal') {
      nextSort = (state.sortBy === 'journal') ? 'journal_desc' : 'journal';
    }

    state.sortBy = nextSort;
    if (state.settings) state.settings.default_sort = nextSort;
    if (dom.sortSelect) dom.sortSelect.value = nextSort;
    if (dom.settingDefaultSort) dom.settingDefaultSort.value = nextSort;
    savePartialSettings({ default_sort: nextSort });
    updateQuickSortFABUI();
    loadPapers();
  };

  if (dom.btnSortYear) {
    dom.btnSortYear.addEventListener('click', (e) => {
      e.stopPropagation();
      handleSortClick('year');
    });
  }

  if (dom.btnSortTitle) {
    dom.btnSortTitle.addEventListener('click', (e) => {
      e.stopPropagation();
      handleSortClick('title');
    });
  }

  if (dom.btnSortAuthor) {
    dom.btnSortAuthor.addEventListener('click', (e) => {
      e.stopPropagation();
      handleSortClick('author');
    });
  }

  if (dom.btnSortJournal) {
    dom.btnSortJournal.addEventListener('click', (e) => {
      e.stopPropagation();
      handleSortClick('journal');
    });
  }

  // Initial sync
  updateQuickSortFABUI();
}

// v0.10.1: 오른쪽 레일 '보기' 버튼은 서가·상세 모두 같은 아이콘(sliders-horizontal)이다.
// 누르면 서가에서는 레이아웃·크기, 상세 페이지·문서형 애드온 탭에서는 너비(S·M·L·XL)가 나온다. text-search 는 본문 검색 전용.
function isDocumentWidthView(viewName) {
  viewName = viewName || state.currentView;
  if (viewName === 'detail' || viewName === 'collection') return true;
  if (viewName === 'addon_page' && window.Addons && typeof window.Addons.isActivePageDocumentLayout === 'function') {
    return window.Addons.isActivePageDocumentLayout();
  }
  return false;
}

function updateViewRailButton() {
  const isDetail = isDocumentWidthView();
  const iconMarkup = lucideIcon('sliders-horizontal', 'width="16" height="16"');
  const label = isDetail ? '보기 (화면 너비)' : '보기';
  if (dom.btnRightRailView) {
    dom.btnRightRailView.removeAttribute('data-tooltip');
    dom.btnRightRailView.setAttribute('aria-label', label);
    dom.btnRightRailView.innerHTML = iconMarkup;
  }
  if (dom.btnRightFullView) {
    dom.btnRightFullView.removeAttribute('data-tooltip');
    dom.btnRightFullView.setAttribute('aria-label', label);
    dom.btnRightFullView.innerHTML = iconMarkup;
  }
}

function updateQuickThemeFABUI() {
  // 1. 테마: 라이트 vs 다크
  const activeTheme = document.documentElement.getAttribute('data-theme')
    || localStorage.getItem('paperdana_theme')
    || (state.settings && state.settings.theme)
    || 'light';
  const isDark = isDarkTheme(activeTheme);
  if (dom.btnFabThemeLight) dom.btnFabThemeLight.classList.toggle('active', !isDark);
  if (dom.btnFabThemeDark) dom.btnFabThemeDark.classList.toggle('active', isDark);

  // 2. 다크 썸네일 색상 반전
  let isThumbInvert = false;
  const localInvert = localStorage.getItem('paperdana_dark_thumbnail_invert');
  if (localInvert !== null) {
    isThumbInvert = (localInvert === 'true');
  } else if (state.settings && state.settings.invert_dark_thumbnails !== undefined) {
    isThumbInvert = (state.settings.invert_dark_thumbnails !== false);
  } else {
    isThumbInvert = true;
  }
  if (dom.btnFabInvertThumbToggle) {
    dom.btnFabInvertThumbToggle.classList.toggle('active', isThumbInvert);
  }

  // 2-b. 5종 마커 색상 모드 (테마 색상 활성화 시 active)
  if (dom.btnFabMarkerPaletteToggle) {
    const isThemeMarkers = getMarkerPaletteMode() === 'theme';
    dom.btnFabMarkerPaletteToggle.classList.toggle('active', isThemeMarkers);
    dom.btnFabMarkerPaletteToggle.setAttribute(
      'data-tooltip',
      isThemeMarkers ? '마커 색상: 테마 색상' : '마커 색상: 컬러풀'
    );
  }

  // 3. 배경 질감 텍스처 (한지) 켜짐/꺼짐
  const texValue = getTextureValue();
  const texEnabled = isTextureEnabled(texValue);
  if (dom.btnFabTextureToggle) {
    dom.btnFabTextureToggle.classList.toggle('active', texEnabled);
  }

  // 4. 적용 표면 3종 (bg, chrome, floating)
  if (dom.fabTextureScopesGroup) {
    dom.fabTextureScopesGroup.classList.toggle('disabled', !texEnabled);
  }
  const off = getTextureScopeOff();
  if (dom.btnFabTextureScopeBg) {
    dom.btnFabTextureScopeBg.classList.toggle('active', texEnabled && !off.has('bg'));
    dom.btnFabTextureScopeBg.disabled = !texEnabled;
  }
  if (dom.btnFabTextureScopeChrome) {
    dom.btnFabTextureScopeChrome.classList.toggle('active', texEnabled && !off.has('chrome'));
    dom.btnFabTextureScopeChrome.disabled = !texEnabled;
  }
  if (dom.btnFabTextureScopeFloating) {
    dom.btnFabTextureScopeFloating.classList.toggle('active', texEnabled && !off.has('floating'));
    dom.btnFabTextureScopeFloating.disabled = !texEnabled;
  }
}

function updateQuickViewFABUI() {
  updateViewRailButton();

  if (!state.settings) return;

  // 2. View Layout (Sheet / List / Layout-Grid)
  // 기기별(device-scoped) 보기 형식 — localStorage 우선 (renderGrid/applySettings 와 같은 규칙).
  const currentLayout = localStorage.getItem('paperdana_view_layout')
    || state.settings.view_layout || 'card';
  const isSheet = (currentLayout === 'sheet');
  const isList = (currentLayout === 'list');
  const isRowLike = isList || isSheet;
  if (dom.btnFabLayoutSheet) dom.btnFabLayoutSheet.classList.toggle('active', isSheet);
  if (dom.btnFabLayoutList) dom.btnFabLayoutList.classList.toggle('active', isList);
  if (dom.btnFabLayoutGrid) dom.btnFabLayoutGrid.classList.toggle('active', !isList && !isSheet);

  // Card Size Group acts as '카드 크기' (Card), '리스트 너비' (List), and '시트 전체 너비' (Sheet)
  const fabCardSizeGroup = document.getElementById('fabCardSizeGroup');
  const fabThumbGroup = document.getElementById('fabThumbGroup');

  if (fabCardSizeGroup) {
    fabCardSizeGroup.classList.remove('disabled');
    fabCardSizeGroup.classList.toggle('is-sheet-width-mode', isSheet);
    fabCardSizeGroup.setAttribute(
      'data-tooltip',
      isSheet ? '시트 전체 너비' : (isList ? '리스트 너비' : '카드 크기')
    );
    const groupIconEl = fabCardSizeGroup.querySelector('.fab-group-icon');
    if (groupIconEl) {
      const targetIcon = isRowLike ? 'move-horizontal' : 'square-menu';
      if (groupIconEl.dataset.activeIcon !== targetIcon) {
        groupIconEl.dataset.activeIcon = targetIcon;
        groupIconEl.innerHTML = lucideIcon(targetIcon, 'width="16" height="16"');
      }
    }
  }
  if (fabThumbGroup) {
    fabThumbGroup.classList.remove('disabled');
    fabThumbGroup.setAttribute('data-tooltip', isSheet ? '시트 행 높이' : (isList ? '리스트 높이' : '썸네일 크기'));
  }

  // 3. Card Size (Card Mode) / List Width (List Mode) / Sheet Width (Sheet Mode): S / M / L / XL
  const currentCardSize = localStorage.getItem('paperdana_card_size') || state.settings?.card_size || 'medium';
  const currentListWidth = localStorage.getItem(LIST_WIDTH_KEY) || state.settings?.list_width || LIST_WIDTH_DEFAULT;
  const currentSheetWidth = localStorage.getItem(SHEET_WIDTH_KEY) || state.settings?.sheet_width || SHEET_WIDTH_DEFAULT;
  const activeFabSize = isSheet
    ? (LIST_WIDTH_TO_FAB_SIZE[currentSheetWidth] || 'medium')
    : (isList ? (LIST_WIDTH_TO_FAB_SIZE[currentListWidth] || 'medium') : currentCardSize);
  [
    { el: dom.btnFabSizeSmall, key: 'small' },
    { el: dom.btnFabSizeMedium, key: 'medium' },
    { el: dom.btnFabSizeLarge, key: 'large' },
    { el: dom.btnFabSizeXLarge, key: 'xlarge' }
  ].forEach(({ el, key }) => {
    if (el) {
      el.classList.toggle('active', activeFabSize === key);
      el.disabled = false;
    }
  });

  // 4. Thumbnail Setting (Card Mode) / Row Height (List & Sheet Mode): S / M / L / XL
  const disp = state.settings?.card_display || {};
  const isThumbVisible = (disp.show_thumbnail !== false && disp.hide_thumbnails !== true);
  let rawHeight = localStorage.getItem('paperdana_thumbnail_height') || state.settings?.thumbnail_height || 'medium';
  if (rawHeight === 'low') rawHeight = 'small';
  else if (rawHeight === 'high') rawHeight = 'xlarge';
  else if (rawHeight === 'none') rawHeight = 'medium';
  const currentListHeight = localStorage.getItem(LIST_HEIGHT_KEY) || state.settings?.list_row_height || LIST_HEIGHT_DEFAULT;

  if (dom.btnFabThumbToggle) {
    if (isRowLike) {
      dom.btnFabThumbToggle.classList.remove('active');
      dom.btnFabThumbToggle.classList.add('fab-static-group-icon');
      dom.btnFabThumbToggle.disabled = true;
      dom.btnFabThumbToggle.removeAttribute('data-tooltip');
      dom.btnFabThumbToggle.innerHTML = lucideIcon('move-vertical', 'width="16" height="16"');
    } else {
      dom.btnFabThumbToggle.classList.remove('fab-static-group-icon');
      dom.btnFabThumbToggle.classList.toggle('active', isThumbVisible);
      dom.btnFabThumbToggle.disabled = false;
      dom.btnFabThumbToggle.setAttribute('data-tooltip', isThumbVisible ? '썸네일 숨기기' : '썸네일 표시');
      dom.btnFabThumbToggle.innerHTML = isThumbVisible
        ? lucideIcon('image', 'width="16" height="16"')
        : lucideIcon('image-off', 'width="16" height="16"');
    }
  }

  const isSizeDisabled = !isRowLike && !isThumbVisible;
  if (dom.fabThumbSizesGroup) {
    dom.fabThumbSizesGroup.classList.toggle('disabled', isSizeDisabled);
  }

  const activeVerticalKey = isRowLike ? currentListHeight : rawHeight;
  const thumbSizeBtns = [
    { el: dom.btnFabThumbSmall, key: 'small' },
    { el: dom.btnFabThumbMedium, key: 'medium' },
    { el: dom.btnFabThumbLarge, key: 'large' },
    { el: dom.btnFabThumbXLarge, key: 'xlarge' }
  ];

  thumbSizeBtns.forEach(({ el, key }) => {
    if (el) {
      el.classList.toggle('active', (isRowLike || isThumbVisible) && activeVerticalKey === key);
      el.disabled = isSizeDisabled;
    }
  });

  // 5. Recent Papers Highlight Toggle (Flame / Flame-off)
  const isRecentHighlight = (state.settings?.highlight_recent_papers !== false);
  if (dom.btnFabRecentToggle) {
    dom.btnFabRecentToggle.classList.toggle('active', isRecentHighlight);
    dom.btnFabRecentToggle.setAttribute('data-tooltip', '최근 추가된 글 강조');
    dom.btnFabRecentToggle.innerHTML = isRecentHighlight
      ? lucideIcon('flame', 'width="16" height="16"')
      : lucideIcon('flame-off', 'width="16" height="16"');
  }
}

function initQuickDetailViewFAB() {
  const detailTrigger = dom.btnRightRailView || dom.btnFabDetailTrigger;
  if (!dom.quickDetailViewFAB) return;

  // Toggle capsule expansion (if dedicated trigger exists)
  if (dom.btnFabDetailTrigger) {
    dom.btnFabDetailTrigger.addEventListener('click', (e) => {
      e.stopPropagation();
      const willOpen = !dom.quickDetailViewFAB.classList.contains('expanded');
      dom.quickDetailViewFAB.classList.toggle('expanded');
      if (willOpen) {
        if (dom.quickViewFAB) dom.quickViewFAB.classList.remove('expanded');
        if (dom.quickSortFAB) dom.quickSortFAB.classList.remove('expanded');
      }
    });
  }

  // Detail content width buttons: S(narrow), M(medium), L(wide), XL(full)
  if (dom.fabDetailWidthGroup) {
    dom.fabDetailWidthGroup.querySelectorAll('.btn-fab-pill').forEach(btn => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const width = btn.dataset.width;
        if (width) {
          applyDetailContentWidth(width, true);
        }
      });
    });
  }

  // Close Detail View FAB on outside click
  document.addEventListener('click', (e) => {
    if (dom.quickDetailViewFAB && dom.quickDetailViewFAB.classList.contains('expanded')) {
      if (!dom.quickDetailViewFAB.contains(e.target) && (!detailTrigger || !detailTrigger.contains(e.target))) {
        dom.quickDetailViewFAB.classList.remove('expanded');
        dom.btnRightRailView?.classList.remove('active', 'open');
      }
    }
  });

  // Close Detail View FAB on ESC key
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && dom.quickDetailViewFAB && dom.quickDetailViewFAB.classList.contains('expanded')) {
      dom.quickDetailViewFAB.classList.remove('expanded');
      dom.btnRightRailView?.classList.remove('active', 'open');
    }
  });

  // Initial active state sync
  const currentWidth = document.documentElement.getAttribute('data-content-width')
    || (typeof DETAIL_WIDTH_KEY !== 'undefined' ? localStorage.getItem(DETAIL_WIDTH_KEY) : null)
    || 'medium';
  if (dom.fabDetailWidthGroup) {
    dom.fabDetailWidthGroup.querySelectorAll('.btn-fab-pill').forEach(btn => {
      btn.classList.toggle('active', btn.dataset.width === currentWidth);
    });
  }
}

function updateQuickSidebarFABUI() {
  const isAuto = !!state.autoExpandRightSidebar;
  if (dom.btnFabSidebarAutoExpand) {
    dom.btnFabSidebarAutoExpand.classList.toggle('active', isAuto);
    // v0.10.9: 설정 행 이름 '오른쪽 사이드바 펼치기 [수동 | 자동]'과 같은 표현
    dom.btnFabSidebarAutoExpand.setAttribute('data-tooltip', `오른쪽 사이드바 확장: ${isAuto ? '자동' : '수동'}`);
  }
  const currentRail = localStorage.getItem('paperdana_mini_rail') || 'normal';
  if (dom.btnFabRailNarrow) dom.btnFabRailNarrow.classList.toggle('active', currentRail === 'narrow');
  if (dom.btnFabRailNormal) dom.btnFabRailNormal.classList.toggle('active', currentRail === 'normal');
  if (dom.btnFabRailWide) dom.btnFabRailWide.classList.toggle('active', currentRail === 'wide');
  const currentBtnSize = clampMiniRailBtnSize(localStorage.getItem(MINI_RAIL_BTN_KEY) || MINI_RAIL_BTN_DEFAULT, currentRail);
  syncMiniRailBtnConstraintsUI(currentRail, currentBtnSize);

  const isLeftHidden = Number(state.sidebarStage) === 3;
  if (dom.btnFabSidebarHideLeft) {
    dom.btnFabSidebarHideLeft.classList.toggle('active', isLeftHidden);
    dom.btnFabSidebarHideLeft.setAttribute(
      'data-tooltip',
      isLeftHidden ? '왼쪽 사이드바 보이기' : '왼쪽 사이드바 완전히 숨김'
    );
  }
  const isRightHidden = Number(state.rightSidebarStage) === 3;
  if (dom.btnFabSidebarHideRight) {
    dom.btnFabSidebarHideRight.classList.toggle('active', isRightHidden);
    dom.btnFabSidebarHideRight.setAttribute(
      'data-tooltip',
      isRightHidden ? '오른쪽 사이드바 보이기' : '오른쪽 사이드바 완전히 숨김'
    );
  }
}
window.updateQuickSidebarFABUI = updateQuickSidebarFABUI;

function initQuickSidebarFAB() {
  if (!dom.quickSidebarFAB) return;

  const bindSidebarTrigger = (btn) => {
    if (!btn) return;
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      if (btn.disabled) return;
      const willOpen = !dom.quickSidebarFAB.classList.contains('expanded');
      dom.quickSidebarFAB.classList.toggle('expanded');
      dom.btnRightRailSidebar?.classList.toggle('active', willOpen);
      dom.btnRightRailSidebar?.classList.toggle('open', willOpen);
      dom.btnRightFullSidebar?.classList.toggle('active', willOpen);
      dom.btnRightFullSidebar?.classList.toggle('open', willOpen);
      if (willOpen) {
        positionCapsuleToTrigger(dom.quickSidebarCapsule, btn);
        updateQuickSidebarFABUI();
        if (dom.quickThemeFAB) {
          dom.quickThemeFAB.classList.remove('expanded');
          dom.btnRightRailTheme?.classList.remove('active', 'open');
          dom.btnRightFullTheme?.classList.remove('active', 'open');
        }
        if (dom.quickViewFAB) {
          dom.quickViewFAB.classList.remove('expanded');
          dom.btnRightRailView?.classList.remove('active', 'open');
          dom.btnRightFullView?.classList.remove('active', 'open');
          dom.btnFabTrigger?.classList.remove('open');
        }
        if (dom.quickDetailViewFAB) {
          dom.quickDetailViewFAB.classList.remove('expanded');
        }
        if (dom.quickSortFAB) {
          dom.quickSortFAB.classList.remove('expanded');
          dom.btnRightRailSort?.classList.remove('active', 'open');
          dom.btnRightFullSort?.classList.remove('active', 'open');
          dom.btnSortFabTrigger?.classList.remove('open');
        }
      }
    });
  };

  bindSidebarTrigger(dom.btnRightRailSidebar);
  bindSidebarTrigger(dom.btnRightFullSidebar);

  if (dom.quickSidebarCapsule) {
    dom.quickSidebarCapsule.addEventListener('click', (e) => {
      e.stopPropagation();
    });
  }

  // 1. 오른쪽 사이드바 자동 펼치기 원버튼 토글 (panel-right-dashed)
  if (dom.btnFabSidebarAutoExpand) {
    dom.btnFabSidebarAutoExpand.addEventListener('click', (e) => {
      e.stopPropagation();
      const nextVal = !state.autoExpandRightSidebar;
      state.autoExpandRightSidebar = nextVal;
      try {
        localStorage.setItem('paperdana_auto_expand_right_sidebar', nextVal ? 'true' : 'false');
      } catch (_) {}
      dom.btnFabSidebarAutoExpand.classList.toggle('active', nextVal);
      dom.btnFabSidebarAutoExpand.setAttribute('data-tooltip', `오른쪽 사이드바 확장: ${nextVal ? '자동' : '수동'}`);
      if (dom.settingAutoExpandRightSidebarSegment) {
        dom.settingAutoExpandRightSidebarSegment.querySelectorAll('.btn-segment').forEach(b => {
          b.classList.toggle('active', (b.dataset.autoExpand === 'true') === nextVal);
        });
      }
    });
  }

  // 1-b. 좌/우 사이드바 완전 숨김 토글 (집중 모드 — 안 3)
  if (dom.btnFabSidebarHideLeft) {
    dom.btnFabSidebarHideLeft.addEventListener('click', (e) => {
      e.stopPropagation();
      const nextStage = (Number(state.sidebarStage) === 3) ? 1 : 3;
      if (typeof window.setSidebarStage === 'function') {
        window.setSidebarStage(nextStage);
      }
      updateQuickSidebarFABUI();
    });
  }
  if (dom.btnFabSidebarHideRight) {
    dom.btnFabSidebarHideRight.addEventListener('click', (e) => {
      e.stopPropagation();
      const nextStage = (Number(state.rightSidebarStage) === 3) ? 2 : 3;
      state.isRightSidebarAutoPeeking = false;
      state.prevRightSidebarStageBeforeAutoPeek = null;
      if (typeof window.setRightSidebarStage === 'function') {
        window.setRightSidebarStage(nextStage);
      }
      if (nextStage === 3) {
        closeAllQuickFlyouts();
      } else {
        updateQuickSidebarFABUI();
      }
    });
  }

  // 2. 미니 사이드바 너비 조정 (move-horizontal) S M L
  const miniRailPills = [
    { btn: dom.btnFabRailNarrow, val: 'narrow' },
    { btn: dom.btnFabRailNormal, val: 'normal' },
    { btn: dom.btnFabRailWide, val: 'wide' }
  ];
  miniRailPills.forEach(({ btn, val }) => {
    if (!btn) return;
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      applyMiniRail(val, true);
      miniRailPills.forEach(p => p.btn?.classList.toggle('active', p.val === val));
    });
  });

  // 3. 미니 사이드바 버튼 크기 조정 (square-square) S M L
  const miniRailBtnPills = [
    { btn: dom.btnFabRailBtnSm, val: 'sm' },
    { btn: dom.btnFabRailBtnMd, val: 'md' },
    { btn: dom.btnFabRailBtnLg, val: 'lg' },
    { btn: dom.btnFabRailBtnXl, val: 'xl' }
  ];
  miniRailBtnPills.forEach(({ btn, val }) => {
    if (!btn) return;
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      if (btn.disabled) return;
      applyMiniRailBtnSize(val, true, { preserveSidebarTop: true });
    });
  });

  updateQuickSidebarFABUI();
}

async function savePartialSettings(patchObj) {
  const fetchOpts = (arguments.length > 1 && arguments[1] && typeof arguments[1] === 'object') ? arguments[1] : {};
  try {
    if (patchObj) {
      if (patchObj.card_size) try { localStorage.setItem('paperdana_card_size', patchObj.card_size); } catch (e) { }
      if (patchObj.thumbnail_height) try { localStorage.setItem('paperdana_thumbnail_height', patchObj.thumbnail_height); } catch (e) { }
      if (patchObj.view_layout) try { localStorage.setItem('paperdana_view_layout', patchObj.view_layout); } catch (e) { }
      if (patchObj.list_width) try { localStorage.setItem(LIST_WIDTH_KEY, patchObj.list_width); } catch (e) { }
      if (patchObj.list_row_height) try { localStorage.setItem(LIST_HEIGHT_KEY, patchObj.list_row_height); } catch (e) { }
      if (patchObj.detail_content_width) try { localStorage.setItem(DETAIL_WIDTH_KEY, patchObj.detail_content_width); } catch (e) { }
      if (patchObj.default_sort) try { localStorage.setItem('paperdana_default_sort', patchObj.default_sort); } catch (e) { }
      if (patchObj.theme) try { localStorage.setItem('paperdana_theme', patchObj.theme); } catch (e) { }
      if (patchObj.card_display && typeof patchObj.card_display === 'object') {
        try { localStorage.setItem('paperdana_card_display', JSON.stringify(patchObj.card_display)); } catch (e) { }
      }
      if (patchObj.background_texture) {
        applyTextureValue(patchObj.background_texture, false);
      }
      if (typeof patchObj.invert_dark_thumbnails === 'boolean') {
        try { localStorage.setItem('paperdana_dark_thumbnail_invert', patchObj.invert_dark_thumbnails ? 'true' : 'false'); } catch (e) { }
      }
      if (typeof patchObj.include_subcollections === 'boolean') {
        try { localStorage.setItem('paperdana_include_subcollections', patchObj.include_subcollections ? 'true' : 'false'); } catch (e) { }
      }
    }
    const serverPatch = (typeof PaperdanaCore !== 'undefined' && typeof PaperdanaCore.stripDeviceScopedSettings === 'function')
      ? PaperdanaCore.stripDeviceScopedSettings(patchObj)
      : (patchObj || {});
    if (Object.keys(serverPatch).length === 0) return;
    const silentAuth = Boolean(fetchOpts && fetchOpts.silentAuth);
    const res = await adminFetch('/api/settings', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(serverPatch),
      silentAuth
    });
    if (!res.ok && !(silentAuth && (res.status === 401 || res.status === 403))) {
      console.warn('Failed to save settings partially:', await res.text());
    }
  } catch (err) {
    console.warn('Network error saving settings partially:', err);
  }
}

function applyLocalDisplaySettingChange(patchObj) {
  if (patchObj && typeof patchObj === 'object') {
    if (!state.settings) state.settings = {};
    Object.assign(state.settings, patchObj);
    savePartialSettings(patchObj);
  }
  if (typeof applySettings === 'function') applySettings();
}

function initQuickViewFAB() {
  if (!dom.quickViewFAB) return;

  const bindViewTrigger = (btn) => {
    if (!btn) return;
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      if (btn.disabled) return;
      // 상세 화면(논문 상세 · 컬렉션 상세 · 문서형 애드온 페이지)일 경우 너비(S·M·L·XL) 캡슐 제어
      if (isDocumentWidthView() && dom.quickDetailViewFAB) {
        const willOpenDetail = !dom.quickDetailViewFAB.classList.contains('expanded');
        dom.quickDetailViewFAB.classList.toggle('expanded');
        dom.btnRightRailView?.classList.toggle('active', willOpenDetail);
        dom.btnRightRailView?.classList.toggle('open', willOpenDetail);
        dom.btnRightFullView?.classList.toggle('active', willOpenDetail);
        dom.btnRightFullView?.classList.toggle('open', willOpenDetail);
        if (willOpenDetail) {
          positionCapsuleToTrigger(dom.quickDetailViewCapsule, btn);
          if (dom.quickThemeFAB) {
            dom.quickThemeFAB.classList.remove('expanded');
            dom.btnRightRailTheme?.classList.remove('active', 'open');
            dom.btnRightFullTheme?.classList.remove('active', 'open');
          }
          if (dom.quickViewFAB) dom.quickViewFAB.classList.remove('expanded');
          if (dom.quickSortFAB) {
            dom.quickSortFAB.classList.remove('expanded');
            dom.btnRightRailSort?.classList.remove('active', 'open');
            dom.btnRightFullSort?.classList.remove('active', 'open');
          }
          if (dom.quickSidebarFAB) {
            dom.quickSidebarFAB.classList.remove('expanded');
            dom.btnRightRailSidebar?.classList.remove('active', 'open');
            dom.btnRightFullSidebar?.classList.remove('active', 'open');
          }
        }
        return;
      }

      const willOpen = !dom.quickViewFAB.classList.contains('expanded');
      dom.quickViewFAB.classList.toggle('expanded');
      dom.btnRightRailView?.classList.toggle('active', willOpen);
      dom.btnRightRailView?.classList.toggle('open', willOpen);
      dom.btnRightFullView?.classList.toggle('active', willOpen);
      dom.btnRightFullView?.classList.toggle('open', willOpen);
      if (willOpen) {
        positionCapsuleToTrigger(dom.quickViewCapsule, btn);
        if (dom.quickThemeFAB) {
          dom.quickThemeFAB.classList.remove('expanded');
          dom.btnRightRailTheme?.classList.remove('active', 'open');
          dom.btnRightFullTheme?.classList.remove('active', 'open');
        }
        if (dom.quickSortFAB) {
          dom.quickSortFAB.classList.remove('expanded');
          dom.btnRightRailSort?.classList.remove('active', 'open');
          dom.btnRightFullSort?.classList.remove('active', 'open');
          dom.btnSortFabTrigger?.classList.remove('open');
        }
        if (dom.quickDetailViewFAB) dom.quickDetailViewFAB.classList.remove('expanded');
        if (dom.quickSidebarFAB) {
          dom.quickSidebarFAB.classList.remove('expanded');
          dom.btnRightRailSidebar?.classList.remove('active', 'open');
          dom.btnRightFullSidebar?.classList.remove('active', 'open');
        }
      }
    });
  };

  bindViewTrigger(dom.btnRightRailView || dom.btnFabTrigger);
  bindViewTrigger(dom.btnRightFullView);

  // 2. View Layout Selection: Sheet / List / Card
  const handleLayoutChange = async (layout) => {
    if (!state.settings) state.settings = {};
    if (state.settings.view_layout === layout) return;
    try { localStorage.setItem('paperdana_view_layout', layout); } catch (e) { }
    state.settings.view_layout = layout;
    applySettings();
    if (state.papers) renderGrid(state.papers);
    if (dom.settingViewLayoutSegment) {
      dom.settingViewLayoutSegment.querySelectorAll('.btn-segment').forEach(b => {
        b.classList.toggle('active', b.dataset.layout === layout);
      });
    }
    syncDesignLayoutOptionsVisibility(layout);
    updateQuickViewFABUI();
    await savePartialSettings({ view_layout: layout });
  };
  if (dom.btnFabLayoutSheet) {
    dom.btnFabLayoutSheet.addEventListener('click', (e) => {
      e.stopPropagation();
      handleLayoutChange('sheet');
    });
  }
  if (dom.btnFabLayoutList) {
    dom.btnFabLayoutList.addEventListener('click', (e) => {
      e.stopPropagation();
      handleLayoutChange('list');
    });
  }
  if (dom.btnFabLayoutGrid) {
    dom.btnFabLayoutGrid.addEventListener('click', (e) => {
      e.stopPropagation();
      handleLayoutChange('card');
    });
  }

  // 3. Card Size (Card Mode) / List Width (List Mode) Selection: Small / Medium / Large / XLarge
  const handleSizeChange = async (size) => {
    if (!state.settings) state.settings = {};
    const currentLayout = localStorage.getItem('paperdana_view_layout') || state.settings.view_layout || 'card';
    if (currentLayout === 'sheet') {
      const targetWidth = FAB_SIZE_TO_LIST_WIDTH[size] || SHEET_WIDTH_DEFAULT;
      state.settings.sheet_width = applySheetContentWidth(targetWidth, true);
      return;
    }
    if (currentLayout === 'list') {
      const targetWidth = FAB_SIZE_TO_LIST_WIDTH[size] || LIST_WIDTH_DEFAULT;
      state.settings.list_width = applyListContentWidth(targetWidth, true);
      return;
    }
    try { localStorage.setItem('paperdana_card_size', size); } catch (e) { }
    state.settings.card_size = size;
    applySettings();
    if (dom.settingCardSizeSegment) {
      dom.settingCardSizeSegment.querySelectorAll('.btn-segment').forEach(b => {
        b.classList.toggle('active', b.dataset.size === size);
      });
    }
    updateQuickViewFABUI();
    await savePartialSettings({ card_size: size });
  };
  if (dom.btnFabSizeSmall) {
    dom.btnFabSizeSmall.addEventListener('click', (e) => {
      e.stopPropagation();
      handleSizeChange('small');
    });
  }
  if (dom.btnFabSizeMedium) {
    dom.btnFabSizeMedium.addEventListener('click', (e) => {
      e.stopPropagation();
      handleSizeChange('medium');
    });
  }
  if (dom.btnFabSizeLarge) {
    dom.btnFabSizeLarge.addEventListener('click', (e) => {
      e.stopPropagation();
      handleSizeChange('large');
    });
  }
  if (dom.btnFabSizeXLarge) {
    dom.btnFabSizeXLarge.addEventListener('click', (e) => {
      e.stopPropagation();
      handleSizeChange('xlarge');
    });
  }

  // 4. Thumbnail Size (Card Mode) / List Row Height (List Mode) Selection: small / medium / large / xlarge
  const handleThumbSizeChange = async (size) => {
    if (!state.settings) state.settings = {};
    const currentLayout = localStorage.getItem('paperdana_view_layout') || state.settings.view_layout || 'card';
    if (currentLayout === 'list' || currentLayout === 'sheet') {
      const applied = applyListRowHeight(size, true);
      state.settings.list_row_height = applied;
      return;
    }
    const isThumbVisible = (state.settings?.card_display?.show_thumbnail !== false && state.settings?.card_display?.hide_thumbnails !== true);
    if (!isThumbVisible) return;
    try { localStorage.setItem('paperdana_thumbnail_height', size); } catch (e) { }
    if (!state.settings) state.settings = {};
    state.settings.thumbnail_height = size;
    if (!state.settings.card_display) state.settings.card_display = {};
    try {
      localStorage.setItem('paperdana_card_display', JSON.stringify(state.settings.card_display));
    } catch (e) { }

    applySettings();
    updateQuickViewFABUI();

    if (dom.settingThumbnailHeightSegment) {
      dom.settingThumbnailHeightSegment.querySelectorAll('.btn-segment').forEach(b => {
        b.classList.toggle('active', b.dataset.height === size);
      });
    }
    if (dom.chkDisplayThumbnail) {
      dom.chkDisplayThumbnail.checked = true;
    }
    if (dom.settingThumbSizeSection) {
      dom.settingThumbSizeSection.classList.remove('disabled');
    }

    await savePartialSettings({
      thumbnail_height: size,
      card_display: state.settings.card_display
    });
  };

  if (dom.btnFabThumbToggle) {
    dom.btnFabThumbToggle.addEventListener('click', async (e) => {
      e.stopPropagation();
      if (!state.settings) state.settings = {};
      if (!state.settings.card_display) state.settings.card_display = {};
      const currentVisible = (state.settings.card_display.show_thumbnail !== false && state.settings.card_display.hide_thumbnails !== true);
      const nextVisible = !currentVisible;
      state.settings.card_display.show_thumbnail = nextVisible;
      state.settings.card_display.hide_thumbnails = !nextVisible;
      try {
        localStorage.setItem('paperdana_card_display', JSON.stringify(state.settings.card_display));
      } catch (e) { }

      applySettings();
      updateQuickViewFABUI();

      if (dom.chkDisplayThumbnail) {
        dom.chkDisplayThumbnail.checked = nextVisible;
      }
      if (dom.settingThumbSizeSection) {
        dom.settingThumbSizeSection.classList.toggle('disabled', !nextVisible);
      }

      await savePartialSettings({
        thumbnail_height: state.settings.thumbnail_height || 'medium',
        card_display: state.settings.card_display
      });
    });
  }

  if (dom.btnFabThumbSmall) {
    dom.btnFabThumbSmall.addEventListener('click', (e) => {
      e.stopPropagation();
      handleThumbSizeChange('small');
    });
  }
  if (dom.btnFabThumbMedium) {
    dom.btnFabThumbMedium.addEventListener('click', (e) => {
      e.stopPropagation();
      handleThumbSizeChange('medium');
    });
  }
  if (dom.btnFabThumbLarge) {
    dom.btnFabThumbLarge.addEventListener('click', (e) => {
      e.stopPropagation();
      handleThumbSizeChange('large');
    });
  }
  if (dom.btnFabThumbXLarge) {
    dom.btnFabThumbXLarge.addEventListener('click', (e) => {
      e.stopPropagation();
      handleThumbSizeChange('xlarge');
    });
  }

  // 5. Recent Papers Highlight FAB Toggle
  if (dom.btnFabRecentToggle) {
    dom.btnFabRecentToggle.addEventListener('click', async (e) => {
      e.stopPropagation();
      if (!state.settings) state.settings = {};
      const currentActive = (state.settings.highlight_recent_papers !== false);
      const nextActive = !currentActive;
      state.settings.highlight_recent_papers = nextActive;

      // 설정 모달 세그먼트 버튼 동기화
      if (dom.settingHighlightRecentSegment) {
        dom.settingHighlightRecentSegment.querySelectorAll('.btn-segment').forEach(b => {
          b.classList.toggle('active', nextActive ? (b.dataset.recent === 'on') : (b.dataset.recent === 'off'));
        });
      }
      if (dom.settingRecentThresholdRow) {
        dom.settingRecentThresholdRow.style.display = nextActive ? '' : 'none';
      }

      updateQuickViewFABUI();
      if (state.papers) renderGrid(state.papers);

      await savePartialSettings({
        highlight_recent_papers: nextActive
      });
    });
  }

  // 5. Settings View Action
  if (dom.btnFabOpenSettings) {
    dom.btnFabOpenSettings.addEventListener('click', (e) => {
      e.stopPropagation();
      if (dom.quickViewFAB) dom.quickViewFAB.classList.remove('expanded');
      if ((state.currentView === 'reader' || state.currentView === 'addon_page') && window.WorkspaceTabs && typeof window.WorkspaceTabs.ensureNonReaderTabForNavigation === 'function') {
        window.WorkspaceTabs.ensureNonReaderTabForNavigation({ view: 'settings' });
        return;
      }
      if (state.currentView === 'settings') {
        handleExitSettingsView();
      } else {
        openSettingsModal();
      }
    });
  }

  // Initial sync
  updateQuickViewFABUI();
}

function toggleThemeShortcut() {
  const currentDomTheme = toDomThemeId(document.documentElement.getAttribute('data-theme'));
  const isDark = isDarkTheme(currentDomTheme);
  const newTheme = isDark ? 'light' : 'dark';
  applyTheme(newTheme, true);
  updateQuickViewFABUI();
}

function toggleLeftSidebarShortcut() {
  if (typeof setSidebarStage !== 'function') return;
  const cur = Number(state.sidebarStage) || 1;
  setSidebarStage(cur === 1 ? 2 : 1);
}
window.toggleLeftSidebarShortcut = toggleLeftSidebarShortcut;

function toggleRightSidebarShortcut() {
  if (typeof setRightSidebarStage !== 'function') return;
  const cur = Number(state.rightSidebarStage) || 1;
  state.isRightSidebarAutoPeeking = false;
  state.prevRightSidebarStageBeforeAutoPeek = null;
  setRightSidebarStage(cur === 1 ? 2 : 1, true);
}
window.toggleRightSidebarShortcut = toggleRightSidebarShortcut;

function toggleLeftSidebarHiddenShortcut() {
  if (typeof setSidebarStage !== 'function') return;
  const cur = Number(state.sidebarStage) || 1;
  setSidebarStage(cur === 3 ? 1 : 3);
}
window.toggleLeftSidebarHiddenShortcut = toggleLeftSidebarHiddenShortcut;

function toggleRightSidebarHiddenShortcut() {
  if (typeof setRightSidebarStage !== 'function') return;
  const cur = Number(state.rightSidebarStage) || 1;
  state.isRightSidebarAutoPeeking = false;
  state.prevRightSidebarStageBeforeAutoPeek = null;
  setRightSidebarStage(cur === 3 ? 2 : 3, true);
}
window.toggleRightSidebarHiddenShortcut = toggleRightSidebarHiddenShortcut;

async function toggleLayoutShortcut() {
  const currentLayout = localStorage.getItem('paperdana_view_layout') || (state.settings && state.settings.view_layout) || 'card';
  const nextOrder = { sheet: 'list', list: 'card', card: 'sheet' };
  const newLayout = nextOrder[currentLayout] || 'list';
  if (!state.settings) state.settings = {};
  try { localStorage.setItem('paperdana_view_layout', newLayout); } catch (e) { }
  state.settings.view_layout = newLayout;
  applySettings();
  if (state.papers) renderGrid(state.papers);
  if (dom.settingViewLayoutSegment) {
    dom.settingViewLayoutSegment.querySelectorAll('.btn-segment').forEach(b => {
      b.classList.toggle('active', b.dataset.layout === newLayout);
    });
  }
  syncDesignLayoutOptionsVisibility(newLayout);
  updateQuickViewFABUI();
  await savePartialSettings({ view_layout: newLayout });
}

async function cycleCardSizeShortcut() {
  const currentLayout = localStorage.getItem('paperdana_view_layout') || state.settings?.view_layout || 'card';
  if (currentLayout === 'list' || currentLayout === 'sheet') {
    const isSheet = (currentLayout === 'sheet');
    const storageKey = isSheet ? SHEET_WIDTH_KEY : LIST_WIDTH_KEY;
    const defaultVal = isSheet ? SHEET_WIDTH_DEFAULT : LIST_WIDTH_DEFAULT;
    const curVal = localStorage.getItem(storageKey) || (isSheet ? state.settings?.sheet_width : state.settings?.list_width) || defaultVal;
    const idx = LIST_WIDTH_VALUES.indexOf(curVal);
    const nextVal = LIST_WIDTH_VALUES[(idx >= 0 ? idx + 1 : 1) % LIST_WIDTH_VALUES.length];
    if (!state.settings) state.settings = {};
    if (isSheet) {
      state.settings.sheet_width = applySheetContentWidth(nextVal, true);
    } else {
      state.settings.list_width = applyListContentWidth(nextVal, true);
    }
    return;
  }
  const currentSize = localStorage.getItem('paperdana_card_size') || (state.settings && state.settings.card_size) || 'medium';
  let nextSize = 'medium';
  let label = '보통(M)';
  if (currentSize === 'small') {
    nextSize = 'medium';
    label = '보통(M)';
  } else if (currentSize === 'medium') {
    nextSize = 'large';
    label = '크게(L)';
  } else if (currentSize === 'large') {
    nextSize = 'xlarge';
    label = '더 크게(XL)';
  } else {
    nextSize = 'small';
    label = '작게(S)';
  }

  if (!state.settings) state.settings = {};
  try { localStorage.setItem('paperdana_card_size', nextSize); } catch (e) { }
  state.settings.card_size = nextSize;
  applySettings();
  if (dom.settingCardSizeSegment) {
    dom.settingCardSizeSegment.querySelectorAll('.btn-segment').forEach(b => {
      b.classList.toggle('active', b.dataset.size === nextSize);
    });
  }
  updateQuickViewFABUI();
  await savePartialSettings({ card_size: nextSize });
}

async function cycleThumbnailSizeShortcut() {
  const currentLayout = localStorage.getItem('paperdana_view_layout') || state.settings?.view_layout || 'card';
  if (currentLayout === 'list' || currentLayout === 'sheet') {
    const curHeight = localStorage.getItem(LIST_HEIGHT_KEY) || state.settings?.list_row_height || LIST_HEIGHT_DEFAULT;
    let nextHeight = 'medium';
    let label = '보통(M)';
    if (curHeight === 'small') {
      nextHeight = 'medium';
      label = '보통(M)';
    } else if (curHeight === 'medium') {
      nextHeight = 'large';
      label = '높게(L)';
    } else if (curHeight === 'large') {
      nextHeight = 'xlarge';
      label = '더 높게(XL)';
    } else {
      nextHeight = 'small';
      label = '낮게(S)';
    }
    if (!state.settings) state.settings = {};
    state.settings.list_row_height = applyListRowHeight(nextHeight, true);
    return;
  }
  const isThumbVisible = (state.settings?.card_display?.show_thumbnail !== false && state.settings?.card_display?.hide_thumbnails !== true);
  if (!isThumbVisible) {
    showToast('크기 조절 불가: 썸네일 꺼짐', 'warning');
    return;
  }
  let currentHeight = localStorage.getItem('paperdana_thumbnail_height') || (state.settings && state.settings.thumbnail_height) || 'medium';
  if (currentHeight === 'low') currentHeight = 'small';
  else if (currentHeight === 'high') currentHeight = 'xlarge';
  else if (currentHeight === 'none') currentHeight = 'medium';

  let nextHeight = 'medium';
  let label = '보통(M)';
  if (currentHeight === 'small') {
    nextHeight = 'medium';
    label = '보통(M)';
  } else if (currentHeight === 'medium') {
    nextHeight = 'large';
    label = '크게(L)';
  } else if (currentHeight === 'large') {
    nextHeight = 'xlarge';
    label = '더 크게(XL)';
  } else {
    nextHeight = 'small';
    label = '작게(S)';
  }

  if (!state.settings) state.settings = {};
  try { localStorage.setItem('paperdana_thumbnail_height', nextHeight); } catch (e) { }
  state.settings.thumbnail_height = nextHeight;

  applySettings();
  updateQuickViewFABUI();

  if (dom.settingThumbnailHeightSegment) {
    dom.settingThumbnailHeightSegment.querySelectorAll('.btn-segment').forEach(b => {
      b.classList.toggle('active', b.dataset.height === nextHeight);
    });
  }

  await savePartialSettings({
    thumbnail_height: nextHeight
  });
}


function applyDistributionChannelUI(versionData) {
  const isStore = Boolean(versionData && versionData.is_store);
  const storeUrl = (versionData && typeof versionData.store_url === 'string' && versionData.store_url.startsWith('ms-windows-store://'))
    ? versionData.store_url
    : '';
  state.distributionChannel = (versionData && versionData.distribution_channel) || (isStore ? 'msstore' : 'direct');
  state.isStoreBuild = isStore;
  state.storeUrl = storeUrl;

  const latestRow = document.getElementById('sysLatestVersionRow');
  const currentBuildBadge = dom.sysCurrentBuildBadge || document.getElementById('sysCurrentBuildBadge');
  const actionsRow = document.getElementById('sysUpdateActionsRow');
  const storeNoticeRow = document.getElementById('sysStoreUpdateNoticeRow');
  const storeBtn = document.getElementById('btnOpenMicrosoftStore');
  if (currentBuildBadge) currentBuildBadge.style.display = isStore ? 'none' : '';
  if (latestRow) latestRow.style.display = '';
  if (actionsRow) actionsRow.style.display = isStore ? 'none' : '';
  if (storeNoticeRow) storeNoticeRow.style.display = isStore ? '' : 'none';
  if (storeBtn) {
    if (isStore && storeUrl) {
      storeBtn.href = storeUrl;
      storeBtn.style.display = '';
    } else {
      storeBtn.style.display = 'none';
    }
  }

  const welcomeTelemetryRow = document.getElementById('welcomeStoreTelemetryRow');
  if (welcomeTelemetryRow) {
    welcomeTelemetryRow.style.display = isStore ? '' : 'none';
  }
}

const UPDATE_CHECK_CACHE_KEY = 'paperdana_update_check_cache_v1';
const UPDATE_DISMISSED_VER_KEY = 'paperdana_dismissed_update_version';
const UPDATE_CHECK_TTL_MS = 6 * 60 * 60 * 1000;
const UPDATE_CHECK_NO_UPDATE_TTL_MS = 30 * 60 * 1000;

function compareSemverStrings(a, b) {
  const pa = String(a || '').trim().replace(/^[vV]/, '').split('.').map(n => parseInt(n, 10) || 0);
  const pb = String(b || '').trim().replace(/^[vV]/, '').split('.').map(n => parseInt(n, 10) || 0);
  const len = Math.max(pa.length, pb.length, 3);
  for (let i = 0; i < len; i += 1) {
    const va = pa[i] || 0;
    const vb = pb[i] || 0;
    if (va > vb) return 1;
    if (va < vb) return -1;
  }
  return 0;
}

function openSystemUpdateSettingsSection() {
  if (typeof openSettingsModal === 'function') {
    openSettingsModal('panelServer');
  } else if (typeof window.openSettingsModal === 'function') {
    window.openSettingsModal('panelServer');
  }
  if (state.updateInfo && state.updateInfo.success && typeof window.renderSystemUpdateResult === 'function') {
    window.renderSystemUpdateResult(state.updateInfo);
  }
  requestAnimationFrame(() => {
    const sec = document.getElementById('sectionSystemUpdate');
    if (sec && typeof sec.scrollIntoView === 'function') {
      sec.scrollIntoView({ block: 'start', behavior: 'smooth' });
    }
  });
}

function cacheSystemUpdateInfo(data, versionMeta = null) {
  if (!data || !data.success) return;
  const currentVersion = String((versionMeta && versionMeta.version) || data.current_version || state.appVersion || '').trim();
  const distributionChannel = String((versionMeta && versionMeta.distribution_channel) || data.distribution_channel || state.distributionChannel || 'direct').trim();
  if (!currentVersion) return;
  try {
    localStorage.setItem(UPDATE_CHECK_CACHE_KEY, JSON.stringify({
      checkedAt: Date.now(),
      currentVersion,
      distributionChannel,
      data,
    }));
  } catch (_) { }
}
window.cacheSystemUpdateInfo = cacheSystemUpdateInfo;

function syncUpdateNotificationUI(data) {
  const pill = document.getElementById('desktopTitlebarUpdatePill');
  const mainBtn = document.getElementById('btnDesktopTitlebarUpdate');
  const textEl = document.getElementById('desktopTitlebarUpdateText');
  const brandVerEl = document.getElementById('brandVersion');

  const hasValidUpdate = Boolean(data && data.success && data.has_update && data.remote_version);
  const remVer = hasValidUpdate ? String(data.remote_version).trim().replace(/^[vV]/, '') : '';

  if (hasValidUpdate) {
    state.updateInfo = data;
  }

  let isDismissed = false;
  if (hasValidUpdate && remVer) {
    try {
      isDismissed = (localStorage.getItem(UPDATE_DISMISSED_VER_KEY) === remVer);
    } catch (_) { }
  }

  if (pill && mainBtn && textEl) {
    if (hasValidUpdate && remVer && !isDismissed) {
      textEl.textContent = `v${remVer} 업데이트`;
      mainBtn.setAttribute(
        'aria-label',
        data.managed_by_store
          ? `Microsoft Store 새 버전 v${remVer} 안내 보기`
          : `새 버전 v${remVer} 업데이트 확인`
      );
      pill.hidden = false;
    } else {
      textEl.textContent = '업데이트';
      pill.hidden = true;
    }
  }

  if (brandVerEl) {
    brandVerEl.classList.toggle('has-update', hasValidUpdate && Boolean(remVer));
  }
}
window.syncUpdateNotificationUI = syncUpdateNotificationUI;

function applyAutoUpdateCheckResult(data) {
  state.updateInfo = data;
  syncUpdateNotificationUI(data);
  const panelServer = document.getElementById('panelServer');
  if (panelServer && panelServer.classList.contains('active') && typeof window.renderSystemUpdateResult === 'function') {
    window.renderSystemUpdateResult(data);
  }
}

function scheduleAutoUpdateCheck(versionData) {
  if (!versionData || !versionData.version || versionData.is_dev_workspace) return;
  if (state._autoUpdateCheckScheduled) return;
  state._autoUpdateCheckScheduled = true;

  const curVer = String(versionData.version).trim();
  const channel = String(versionData.distribution_channel || (versionData.is_store ? 'msstore' : 'direct')).trim();

  try {
    const raw = localStorage.getItem(UPDATE_CHECK_CACHE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      const age = Date.now() - Number(parsed && parsed.checkedAt || 0);
      const ttlMs = (parsed && parsed.data && parsed.data.has_update)
        ? UPDATE_CHECK_TTL_MS
        : UPDATE_CHECK_NO_UPDATE_TTL_MS;
      if (
        parsed &&
        parsed.data &&
        parsed.data.success &&
        age >= 0 &&
        age < ttlMs &&
        parsed.currentVersion === curVer &&
        parsed.distributionChannel === channel
      ) {
        const cachedData = Object.assign({}, parsed.data);
        if (cachedData.has_update && compareSemverStrings(cachedData.remote_version, curVer) <= 0) {
          cachedData.has_update = false;
        }
        applyAutoUpdateCheckResult(cachedData);
        return;
      }
    }
  } catch (_) { }

  setTimeout(async () => {
    try {
      const res = await fetch('/api/system/check-update', { cache: 'no-store' });
      if (!res.ok) return;
      const data = await res.json();
      if (!data || !data.success) return;
      cacheSystemUpdateInfo(data, versionData);
      applyAutoUpdateCheckResult(data);
    } catch (_) {
      // Passive background check fails silently
    }
  }, 2500);
}

async function loadVersion(retryCount = 0) {
  try {
    const res = await fetch('/api/version');
    if (res.ok) {
      const data = await res.json();
      state.appVersion = data.version || '';
      state.isDevWorkspace = Boolean(data.is_dev_workspace);
      state.isDocker = Boolean(data.is_docker);
      state.isHeadless = Boolean(data.is_headless);
      state.defaultCloseBehavior = data.default_close_behavior === 'tray' ? 'tray' : 'exit';
      if (typeof syncDesktopWindowSettingsVisibility === 'function') {
        syncDesktopWindowSettingsVisibility();
      }
      const isDesktopTitlebar = Boolean(window.__PAPERDANA_DESKTOP_SHELL__ && window.__PAPERDANA_DESKTOP_SHELL__.customTitlebar);
      const hideDebugUi = Boolean(data.hide_debug_ui);
      state.hideDebugUi = hideDebugUi;
      if (hideDebugUi) {
        document.documentElement.dataset.hideDebugUi = '1';
      } else {
        delete document.documentElement.dataset.hideDebugUi;
      }
      state.isDebugMode = hideDebugUi
        ? false
        : Boolean(data.is_debug || data.is_dev_workspace || (window.__PAPERDANA_DESKTOP_SHELL__ && window.__PAPERDANA_DESKTOP_SHELL__.isDebug));
      const debugTitlePill = document.getElementById('desktopTitlebarDebug');
      if (debugTitlePill) debugTitlePill.hidden = !state.isDebugMode;
      const debugBrandTag = document.getElementById('brandDebugTag');
      if (debugBrandTag) debugBrandTag.hidden = isDesktopTitlebar || !state.isDebugMode;
      const el = document.getElementById('brandVersion');
      if (el && data.version) {
        el.textContent = `v${data.version}`;
        if (data.build && !data.is_store) {
          el.setAttribute('data-tooltip', `Build ${data.build}`);
          el.removeAttribute('title');
        } else {
          el.removeAttribute('data-tooltip');
          el.removeAttribute('title');
        }
        if (!el.dataset.updateClickBound) {
          el.dataset.updateClickBound = 'true';
          el.addEventListener('click', openSystemUpdateSettingsSection);
        }
      }
      if (dom.sysCurrentVersionBadge && data.version) {
        dom.sysCurrentVersionBadge.textContent = `v${data.version}`;
      }
      if (dom.sysCurrentBuildBadge) {
        if (data.build && !data.is_store) {
          dom.sysCurrentBuildBadge.textContent = `Build ${data.build}`;
          dom.sysCurrentBuildBadge.style.display = '';
        } else {
          dom.sysCurrentBuildBadge.textContent = '';
          dom.sysCurrentBuildBadge.style.display = 'none';
        }
      }
      applyDistributionChannelUI(data);
      scheduleAutoUpdateCheck(data);
      if (data.version) return;
    }
  } catch (e) {
    // Keep fallback and retry if needed
  }
  if (retryCount < 5) {
    setTimeout(() => loadVersion(retryCount + 1), 1500);
  }
}

/**
 * Setup backdrop dismiss that only closes when both mousedown AND mouseup
 * occur directly on the backdrop element (preventing accidental closure when dragging/selecting text inside).
 */
function setupBackdropDismiss(modalEl, closeFn) {
  if (!modalEl) return;
  let isBackdropMouseDown = false;

  modalEl.addEventListener('mousedown', (e) => {
    isBackdropMouseDown = (e.target === modalEl);
  });

  modalEl.addEventListener('mouseup', (e) => {
    if (e.target !== modalEl) {
      isBackdropMouseDown = false;
    }
  });

  modalEl.addEventListener('click', (e) => {
    if (isBackdropMouseDown && e.target === modalEl) {
      closeFn();
    }
    isBackdropMouseDown = false;
  });

  window.addEventListener('mouseup', (e) => {
    if (e.target !== modalEl) {
      isBackdropMouseDown = false;
    }
  });
}

function updateHistory(viewName, paperId = null, collectionId = null, replace = false) {
  let hash = '#library';
  if (viewName === 'settings') {
    const activeTab = dom.settingsTabNav ? dom.settingsTabNav.querySelector('.btn-settings-tab.active') : null;
    const tabId = activeTab ? activeTab.dataset.tab : 'panelDisplay';
    let sub = 'display';
    if (tabId === 'panelLibrary' || tabId === 'panelPersonal') sub = 'library';
    else if (tabId === 'panelData') sub = 'data';
    else if (tabId === 'panelServer' || tabId === 'panelSystem') sub = 'server';
    hash = `#settings/${sub}`;
  } else if (viewName === 'detail' && paperId) {
    hash = `#paper-${paperId}`;
  } else if (viewName === 'collection' && (collectionId || state.activeDetailCollectionId)) {
    const cid = collectionId || state.activeDetailCollectionId;
    hash = `#collection-detail-${cid}`;
  } else if (viewName === 'reader' && paperId) {
    hash = `#reader-${paperId}`;
  } else if (viewName === 'addons') {
    hash = '#addons';
  } else if (viewName === 'addon_page') {
    const activeTab = (window.WorkspaceTabs && typeof window.WorkspaceTabs.getActiveTab === 'function')
      ? window.WorkspaceTabs.getActiveTab()
      : null;
    const aid = (activeTab && activeTab.addonPage && activeTab.addonPage.addonId) ? activeTab.addonPage.addonId : '';
    hash = aid ? `#addon-${encodeURIComponent(aid)}` : '#addons';
  } else if (viewName === 'help') {
    const activeHelpTab = document.querySelector('#helpTabNav .btn-settings-tab.active');
    const helpPanelId = activeHelpTab ? activeHelpTab.dataset.helpTab : 'panelHelpGeneral';
    const sub = (window.HelpView && typeof window.HelpView.getSubFromTabId === 'function')
      ? window.HelpView.getSubFromTabId(helpPanelId)
      : 'general';
    hash = `#help/${sub}`;
  } else if (viewName === 'library') {
    const colId = (collectionId !== null) ? collectionId : state.activeCollectionId;
    if (colId === -1) {
      hash = '#library/uncategorized';
    } else if (colId > 0) {
      hash = `#collection-${colId}`;
    } else if (state.onlyRecentRead) {
      hash = '#library/recent';
    } else {
      hash = '#library';
    }
  }

  const baseState = { view: viewName, paperId: paperId, collectionId: collectionId };
  const stateObj = (typeof PaperdanaCore !== 'undefined' && typeof PaperdanaCore.tagHistoryState === 'function')
    ? PaperdanaCore.tagHistoryState(baseState)
    : baseState;
  if (location.hash !== hash) {
    history.replaceState(stateObj, '', hash);
  }
  if (!replace && window.WorkspaceTabs && typeof window.WorkspaceTabs.recordNavigation === 'function') {
    window.WorkspaceTabs.recordNavigation('history');
  }
}

function getLibraryScrollContainer() {
  if (dom.paperGrid && dom.paperGrid.classList.contains('view-layout-sheet')) {
    return dom.paperGrid;
  }
  return document.querySelector('.main-content');
}
window.getLibraryScrollContainer = getLibraryScrollContainer;

function switchView(viewName, pushHistory = true, viewOpts = null) {
  const prevView = state.currentView;
  const mainContent = getLibraryScrollContainer();
  if (prevView === 'library' && mainContent) {
    if (typeof window.setActiveLibraryScrollTop === 'function') {
      window.setActiveLibraryScrollTop(mainContent.scrollTop);
    } else {
      state.libraryScrollTop = mainContent.scrollTop;
    }
  }

  if (prevView === 'detail' && viewName !== 'detail' && state.selectedPaper) {
    if (detailNotesDebounceTimer || detailNotesMode === 'edit') {
      saveDetailNotesImmediate();
    }
  }
  if (prevView === 'collection' && viewName !== 'collection' && typeof window.flushCollectionDetailNotes === 'function') {
    window.flushCollectionDetailNotes();
  }

  // v0.10.43: 서가를 떠나면 선택이 풀린다 — 풀기 전에 '고른 것이 있었는지'를 기억해 둔다 (돌아올 단계 계산용)
  const selectionBeforeLeave = state.selectedPaperIds ? state.selectedPaperIds.size : 0;
  state.currentView = viewName;
  // v0.10.18: CSS 가 화면별로 사이드바 머리 띠를 바꿀 수 있게 (설정 화면에서는 서재용 아이콘을 숨긴다)
  document.documentElement.setAttribute('data-app-view', viewName);
  if (viewName !== 'library') {
    clearCardSelection();
  }

  // 상세 페이지 진입·서가 복귀 때 우측 사이드바 (v0.10.3)
  // - 진입: 서가의 단계를 기억해 둔다. 자동 펼치기가 켜져 있으면 펼칠지 접을지는 상세 데이터가 온 뒤
  //   FulltextInspector.onDetailOpened() 가 정한다(보여 줄 검색 일치·주석이 있을 때만 펼침).
  //   서가에서 선택 때문에 자동으로 펼쳐져 있었다면, 기억할 단계는 그 전의 단계다.
  // - 복귀: 자동 펼치기가 켜져 있으면 기억한 단계로 되돌린다. 꺼져 있으면 사용자가 둔 그대로.
  if (viewName === 'detail' && prevView !== 'detail') {
    state.rightSidebarStageBeforeDetail = state.isRightSidebarAutoPeeking
      ? (state.prevRightSidebarStageBeforeAutoPeek || 2)
      : state.rightSidebarStage;
    state.isRightSidebarAutoPeeking = false;
    state.prevRightSidebarStageBeforeAutoPeek = null;
  } else if (viewName === 'library' && prevView === 'detail') {
    const before = state.rightSidebarStageBeforeDetail;
    state.rightSidebarStageBeforeDetail = null;
    if (state.autoExpandRightSidebar && before && before !== state.rightSidebarStage) {
      setRightSidebarStage(before, true, false);
    }
  }
  // 설정 화면 진입·이탈: 들어올 때 단계를 기억해 두고 나올 때 되돌린다 (자동 펼치기일 때).
  // v0.10.20: 설정 화면에도 보여 줄 것(탭별 섹션 목차)이 생겼으므로 자동이면 들어올 때 펼친다
  // (v0.10.4 에서는 보여 줄 것이 없어 미니로 접었다). 설정 본문은 폭이 정해져 있어 펼쳐도 좁아지지 않는다.
  // 단 좁은 창(1024px 이하)에서는 펼친 정보 창이 본문 위에 겹쳐 떠 설정을 가리므로 펼치지 않는다
  // (자세히 설정을 열 때만 펼친다).
  // v0.10.28: 추가 기능 관리 화면도 같은 규칙 — 정보 창에 목록·자세히 설정을 보여 준다.
  // 설정 ↔ 추가 기능 사이를 오갈 때는 단계 기억을 이어 간다(둘 다 '정보 창 목차' 화면).
  const panelView = (v) => v === 'settings' || v === 'addons' || v === 'help';
  if (prevView === 'settings' && viewName !== 'settings' && window.SettingsSidePanel) {
    window.SettingsSidePanel.onLeaveSettings();
  }
  if (prevView === 'addons' && viewName !== 'addons' && window.Addons) window.Addons.onLeave();
  if (prevView === 'addon_page' && viewName !== 'addon_page' && window.Addons && typeof window.Addons.deactivateAllPagePanes === 'function') {
    window.Addons.deactivateAllPagePanes();
  }
  if (prevView === 'help' && viewName !== 'help' && window.HelpView) window.HelpView.onLeave();
  // 관리 화면(설정·추가 기능·안내)으로 새로 들어갈 때는 이전에 열어 둔 추가 기능 패널을 닫아 목차가 보이게 한다.
  // 반대로 관리 화면 안에서 실행한 추가 기능 패널은 서가로 돌아가도 깜빡임 없이 그대로 유지한다.
  if (panelView(viewName) && prevView !== viewName && window.Addons) window.Addons.dismissOverlay();
  // v0.10.43 (오너 지적): 자동 펼치기의 기준은 하나 — '보여 줄 것이 있으면 펼치고, 없으면 접는다'.
  // - 설정·추가 기능·안내는 모두 정보 창에 목차/목록이 있으므로 들어올 때 펼친다 (서로 오갈 때도).
  // - 돌아갈 단계: 서가에서 '고른 것' 때문에 펼쳐져 있었다면 그 전 단계로 기억한다.
  if (panelView(viewName) && !panelView(prevView)) {
    const peekedBySelection = state.rightSidebarStage === 1 && prevView === 'library'
      && (state.isRightSidebarAutoPeeking || selectionBeforeLeave > 0);
    state.rightSidebarStageBeforeSettings = peekedBySelection
      ? (state.isRightSidebarAutoPeeking ? (state.prevRightSidebarStageBeforeAutoPeek || 2) : 2)
      : state.rightSidebarStage;
    state.isRightSidebarAutoPeeking = false;
    state.prevRightSidebarStageBeforeAutoPeek = null;
  } else if (panelView(prevView) && !panelView(viewName)) {
    if (viewName === 'detail' && state.autoExpandRightSidebar && state.rightSidebarStageBeforeSettings
        && state.rightSidebarStage !== state.rightSidebarStageBeforeSettings) {
      setRightSidebarStage(state.rightSidebarStageBeforeSettings, true, false);
    }
    state.rightSidebarStageBeforeSettings = null;
  }
  const animateSidebars = !(window.WorkspaceTabs && (window.WorkspaceTabs.isSwitching() || window.WorkspaceTabs.isApplyingHistory()));
  // v0.10.46: 서가 화면으로 전환될 때 자동 펼치기 규칙 철저 적용 ('보여 줄 것이 있으면 펼치고, 없으면 닫는다')
  // 설정/추가기능/상세 등 어디서 서가로 오든, 고른 논문이나 본문 검색 결과가 없으면 항상 미니(2)로 깔끔히 닫는다.
  if (viewName === 'library' && state.autoExpandRightSidebar) {
    const libraryHasContent = (state.selectedPaperIds && state.selectedPaperIds.size > 0)
      || !!(window.FulltextInspector && window.FulltextInspector.keepsInspectorOpen())
      || !!(window.Addons && window.Addons.overlayOpen());
    const desired = libraryHasContent ? 1 : 2;
    if (state.rightSidebarStage !== desired) {
      setRightSidebarStage(desired, animateSidebars, false);
    }
  }
  if ((viewName === 'collection' || viewName === 'addon_page') && state.autoExpandRightSidebar) {
    const hasAddonOverlay = !!(window.Addons && window.Addons.overlayOpen());
    if (!hasAddonOverlay && state.rightSidebarStage !== 2) {
      setRightSidebarStage(2, animateSidebars, false);
    }
  }
  // 좁은 창(1024px 이하)에서는 펼친 정보 창이 본문 위에 겹쳐 떠 가리므로 펼치지 않는다 (자세히 설정을 열 때만)
  if (panelView(viewName) && state.autoExpandRightSidebar && state.rightSidebarStage !== 1 && window.innerWidth > 1024) {
    setRightSidebarStage(1, animateSidebars, false);
  }
  if (typeof window.syncSearchPlaceholder === 'function') window.syncSearchPlaceholder();   // v0.10.5
  // 화면이 바뀌면 사이드바 내용도 곧바로 그 화면 것으로 (상세 ↔ 서가 ↔ 설정 낡은 내용이 남지 않게, v0.10.3·v0.10.4)
  if (prevView !== viewName && typeof window.renderRightSidebarInspector === 'function') {
    window.renderRightSidebarInspector();
  }

  const libraryView = document.getElementById('libraryView');
  const detailView = document.getElementById('paperDetailView');
  const collectionDetailView = document.getElementById('collectionDetailView');
  const readerView = document.getElementById('readerView');
  const settingsView = document.getElementById('settingsView');

  if (libraryView) {
    libraryView.classList.toggle('active', viewName === 'library');
    libraryView.style.display = (viewName === 'library') ? '' : 'none';
  }
  if (detailView) detailView.style.display = (viewName === 'detail') ? 'block' : 'none';
  if (collectionDetailView) collectionDetailView.style.display = (viewName === 'collection') ? 'block' : 'none';
  if (readerView) {
    readerView.hidden = (viewName !== 'reader');
    readerView.style.display = (viewName === 'reader') ? '' : 'none';
  }
  document.body.classList.toggle('is-reader-view', viewName === 'reader');

  // Integrated PDF Reader View: 좌측 사이드바는 최초 진입 시 자동 숨김(3), 탭 전환 복귀 시 해당 탭의 직전 단계 복원, 이탈 시 리더 진입 전 단계 원복 + 전체화면 자동 해제
  if (viewName === 'reader') {
    if (prevView !== 'reader') {
      state.leftSidebarStageBeforeReader = state.sidebarStage || 1;
    }
    const requestedLeft = (viewOpts && [1, 2, 3].includes(Number(viewOpts.readerLeftSidebarStage)))
      ? Number(viewOpts.readerLeftSidebarStage)
      : 3;
    const leftChanged = state.sidebarStage !== requestedLeft;
    if (leftChanged && typeof window.setSidebarStage === 'function') {
      window.setSidebarStage(requestedLeft, animateSidebars, false);
    }
    if ((prevView !== 'reader' || leftChanged) && window.SidebarResize && typeof window.SidebarResize.apply === 'function') {
      requestAnimationFrame(() => window.SidebarResize.apply());
    }
  } else if (prevView === 'reader' && viewName !== 'reader') {
    if (document.fullscreenElement) {
      try { document.exitFullscreen().catch(() => {}); } catch (_) { }
    }
    let fallbackLeft = 1;
    try { fallbackLeft = Number(localStorage.getItem('paperdana_sidebar_stage')) || 1; } catch (_) { }
    const prevLeft = state.leftSidebarStageBeforeReader || fallbackLeft;
    state.leftSidebarStageBeforeReader = null;
    if (prevLeft && prevLeft !== state.sidebarStage && typeof window.setSidebarStage === 'function') {
      window.setSidebarStage(prevLeft, animateSidebars, false);
    }
    if (window.SidebarResize && typeof window.SidebarResize.apply === 'function') {
      requestAnimationFrame(() => window.SidebarResize.apply());
    }
  }
  if (window.Addons && typeof window.Addons.syncOverlays === 'function') {
    window.Addons.syncOverlays();
  }
  window.dispatchEvent(new CustomEvent('paperdana:selection_change'));
  const detailFabar = dom.detailFloatingActionBar || document.getElementById('detailFloatingActionBar');
  if (detailFabar) {
    detailFabar.classList.toggle('active', viewName === 'detail');
  }
  const colDetailFabar = document.getElementById('colDetailFloatingActionBar');
  if (colDetailFabar) {
    colDetailFabar.classList.toggle('active', viewName === 'collection');
  }
  if (settingsView) {
    settingsView.style.display = (viewName === 'settings') ? 'block' : 'none';
    if (viewName === 'settings') {
      populateExportScopeCollections();
      loadNetworkInfo();
    }
  }

  const addonsView = document.getElementById('addonsView');
  if (addonsView) {
    addonsView.style.display = (viewName === 'addons') ? 'block' : 'none';
    if (viewName === 'addons' && typeof loadAddonSettings === 'function') {
      loadAddonSettings();
    }
  }

  const helpView = document.getElementById('helpView');
  if (helpView) {
    helpView.style.display = (viewName === 'help') ? 'block' : 'none';
  }

  const addonPageView = document.getElementById('addonPageView');
  if (addonPageView) {
    addonPageView.style.display = (viewName === 'addon_page') ? 'flex' : 'none';
  }

  if (dom.settingsBtn) {
    dom.settingsBtn.classList.toggle('active', viewName === 'settings');
  }
  if (dom.settingsMiniBtn) {
    dom.settingsMiniBtn.classList.toggle('active', viewName === 'settings');
  }
  if (dom.btnFabOpenSettings) {
    dom.btnFabOpenSettings.classList.toggle('active', viewName === 'settings');
  }

  const btnNavAddons = document.getElementById('btnNavAddons');
  if (btnNavAddons) {
    btnNavAddons.classList.toggle('active', viewName === 'addons');
  }
  const btnNavAddonsMini = document.getElementById('btnNavAddonsMini');
  if (btnNavAddonsMini) {
    btnNavAddonsMini.classList.toggle('active', viewName === 'addons');
  }

  const btnNavHelp = document.getElementById('btnNavHelp');
  if (btnNavHelp) {
    btnNavHelp.classList.toggle('active', viewName === 'help');
  }
  const btnNavHelpMini = document.getElementById('btnNavHelpMini');
  if (btnNavHelpMini) {
    btnNavHelpMini.classList.toggle('active', viewName === 'help');
  }

  // 1) 검색/정렬/보기 플라이아웃 상태 리셋
  if (viewName !== 'library' && dom.searchFilterFAB) {
    dom.searchFilterFAB.classList.remove('active');
    dom.btnRightRailSearch?.classList.remove('active', 'open');
    dom.btnRightFullSearch?.classList.remove('active', 'open');
    dom.btnRightHiddenSearch?.classList.remove('active', 'open');
    dom.btnFabSearchTrigger?.classList.remove('open');
  }

  // 1-1) 우측 레일 버튼 화면별 가시성 및 활성화/비활성화 제어
  // - 검색·PDF 추가·서재 스캔: PDF 리더에서는 비활성화 (서가 전용 도구 + 리더 내 찾기/검색 탭과 역할 분리)
  // - 테마: 전역 활성화
  // - 서가 보기: 서가/상세 활성화 (설정·리더 화면에서는 비활성화)
  // - 정렬: 서가 전용 (상세/설정/리더 화면에서는 비활성화)
  const isNonReaderActionEnabled = (viewName !== 'reader');
  [
    dom.btnRightRailSearch,
    dom.btnRightFullSearch,
    dom.btnRightHiddenSearch,
    dom.btnRightRailAddFile,
    dom.btnRightFullAddFile,
    dom.btnRightRailRescan,
    dom.btnRightFullRescan,
  ].forEach((btn) => {
    if (!btn) return;
    btn.disabled = !isNonReaderActionEnabled;
    btn.classList.toggle('disabled', !isNonReaderActionEnabled);
    if (!isNonReaderActionEnabled) {
      btn.classList.remove('active', 'open');
    }
  });
  if (typeof window.updateFilterActiveDot === 'function') {
    window.updateFilterActiveDot();
  }
  if (dom.btnRightRailTheme) {
    dom.btnRightRailTheme.style.display = 'flex';
    dom.btnRightRailTheme.disabled = false;
    dom.btnRightRailTheme.classList.remove('disabled');
  }
  if (dom.btnRightFullTheme) {
    dom.btnRightFullTheme.style.display = 'flex';
    dom.btnRightFullTheme.disabled = false;
    dom.btnRightFullTheme.classList.remove('disabled');
  }
  const isViewEnabled = (viewName === 'library' || isDocumentWidthView(viewName));
  if (dom.btnRightRailView) {
    dom.btnRightRailView.style.display = 'flex';
    dom.btnRightRailView.disabled = !isViewEnabled;
    dom.btnRightRailView.classList.toggle('disabled', !isViewEnabled);
    if (!isViewEnabled) {
      dom.btnRightRailView.classList.remove('active', 'open');
      dom.quickViewFAB?.classList.remove('expanded');
      dom.quickDetailViewFAB?.classList.remove('expanded');
    }
  }
  if (dom.btnRightFullView) {
    dom.btnRightFullView.style.display = 'flex';
    dom.btnRightFullView.disabled = !isViewEnabled;
    dom.btnRightFullView.classList.toggle('disabled', !isViewEnabled);
    if (!isViewEnabled) {
      dom.btnRightFullView.classList.remove('active', 'open');
    }
  }
  const isSortEnabled = (viewName === 'library');
  if (dom.btnRightRailSort) {
    dom.btnRightRailSort.style.display = 'flex';
    dom.btnRightRailSort.disabled = !isSortEnabled;
    dom.btnRightRailSort.classList.toggle('disabled', !isSortEnabled);
    if (!isSortEnabled) {
      dom.btnRightRailSort.classList.remove('active', 'open');
      dom.quickSortFAB?.classList.remove('expanded');
    }
  }
  if (dom.btnRightFullSort) {
    dom.btnRightFullSort.style.display = 'flex';
    dom.btnRightFullSort.disabled = !isSortEnabled;
    dom.btnRightFullSort.classList.toggle('disabled', !isSortEnabled);
    if (!isSortEnabled) {
      dom.btnRightFullSort.classList.remove('active', 'open');
    }
  }

  // - 사이드바 설정: 항상 활성화
  if (dom.btnRightRailSidebar) {
    dom.btnRightRailSidebar.style.display = 'flex';
    dom.btnRightRailSidebar.disabled = false;
    dom.btnRightRailSidebar.classList.remove('disabled');
  }
  if (dom.btnRightFullSidebar) {
    dom.btnRightFullSidebar.style.display = 'flex';
    dom.btnRightFullSidebar.disabled = false;
    dom.btnRightFullSidebar.classList.remove('disabled');
  }

  // 1-2) 상세페이지/서가보기에 맞춰 우측 레일의 보기 버튼 아이콘 및 툴팁 전환
  updateViewRailButton();

  // 1-3) 우측 레일 하단 유틸리티 버튼 사용자 정의 표시/숨김 상태 반영 (v0.10.57)
  if (typeof window.applyRailLowerButtons === 'function') {
    window.applyRailLowerButtons();
  }

  // 2) 하단 뷰/테마 FAB: 설정 및 상세 페이지에서도 노출 (모든 화면 공통)
  // 2) 하단 서가 보기 FAB: 서가 화면만 표시
  if (dom.quickViewFAB) {
    dom.quickViewFAB.style.display = (viewName === 'library') ? 'flex' : 'none';
    if (viewName !== 'library') {
      dom.quickViewFAB.classList.remove('expanded');
    }
  }

  // 2-1) 하단 상세 보기 FAB: 논문 상세 · 컬렉션 상세 · 문서형 애드온 페이지 표시
  const isDetailWidthView = isDocumentWidthView(viewName);
  if (dom.quickDetailViewFAB) {
    dom.quickDetailViewFAB.style.display = isDetailWidthView ? 'flex' : 'none';
    if (!isDetailWidthView) {
      dom.quickDetailViewFAB.classList.remove('expanded');
    }
  }

  // 2-2) 하단 사이드바 설정 FAB: 설정 및 상세 페이지에서도 노출 (모든 화면 공통)
  if (dom.quickSidebarFAB) {
    dom.quickSidebarFAB.style.display = 'flex';
  }

  // 3) 상단 정렬 FAB: 서가 전용 유지 (상세/설정에서는 정렬할 서가가 없으므로)
  if (dom.quickSortFAB) {
    dom.quickSortFAB.style.display = (viewName === 'library') ? 'flex' : 'none';
    if (viewName !== 'library') {
      dom.quickSortFAB.classList.remove('expanded');
    }
  }

  // 3-1 & 4) 좌·우 사이드바 가장자리 FAB (복원 · 펼침 · 숨김 시 검색) 단계 동기화
  syncSidebarEdgeFABVisibility();

  if (mainContent) {
    if (viewName === 'library') {
      if (state.shelfNeedsRefresh) {
        state.shelfNeedsRefresh = false;
        loadPapers(true);
      } else {
        const savedTop = (typeof window.getActiveLibraryScrollTop === 'function')
          ? window.getActiveLibraryScrollTop()
          : (state.libraryScrollTop || 0);
        if (savedTop > 0) mainContent.scrollTop = savedTop;
      }
    } else {
      mainContent.scrollTop = 0;
      if (viewName === 'detail') {
        if (!panelView(prevView)) {
          const detailContainer = document.getElementById('detailScrollViewport') || document.querySelector('#paperDetailView .detail-page-container');
          if (detailContainer) detailContainer.scrollTop = 0;
        }
      } else if (viewName === 'settings') {
        const settingsContainer = document.getElementById('settingsScrollViewport') || document.querySelector('#settingsView .settings-page-container');
        if (settingsContainer) settingsContainer.scrollTop = 0;
      } else if (viewName === 'addons') {
        const addonsContainer = document.getElementById('addonsScrollViewport') || document.querySelector('#addonsView .settings-page-container');
        if (addonsContainer) addonsContainer.scrollTop = 0;
      } else if (viewName === 'help') {
        const helpContainer = document.getElementById('helpScrollViewport') || document.querySelector('#helpView .settings-page-container');
        if (helpContainer) helpContainer.scrollTop = 0;
      }
    }
  }

  if (pushHistory) {
    updateHistory(viewName, state.selectedPaper ? state.selectedPaper.id : null, state.activeCollectionId, false);
  }
}

const _notesStatusTimers = new WeakMap();

function setNotesSavedStatus(el, mode = 'idle', textOrOpts = '') {
  if (!el) return;
  const prevTimers = _notesStatusTimers.get(el);
  if (prevTimers) {
    if (prevTimers.fade) clearTimeout(prevTimers.fade);
    if (prevTimers.clear) clearTimeout(prevTimers.clear);
    _notesStatusTimers.delete(el);
  }
  const opts = (textOrOpts && typeof textOrOpts === 'object') ? textOrOpts : { text: textOrOpts };
  const text = typeof opts.text === 'string' ? opts.text : '';

  el.classList.remove('saving', 'saved', 'error', 'is-visible', 'is-fading');

  if (mode === 'idle') {
    el.textContent = '';
    return;
  }

  if (mode === 'saving') {
    el.textContent = text || '저장 중...';
    el.classList.add('saving', 'is-visible');
    return;
  }

  if (mode === 'error') {
    el.textContent = text || '저장 실패';
    el.classList.add('error', 'is-visible');
    return;
  }

  if (mode === 'saved') {
    if (typeof opts.onRestore === 'function') {
      const label = escapeHtml(text || '저장됨');
      el.innerHTML = `${label} <a href="#" role="button" class="notes-restore-link" aria-label="직전 스냅샷 복구">[직전 복구]</a>`;
      const link = el.querySelector('.notes-restore-link');
      if (link) {
        link.onclick = (e) => {
          e.preventDefault();
          e.stopPropagation();
          opts.onRestore();
        };
      }
      el.classList.add('saved', 'is-visible');
      return;
    }
    const label = escapeHtml(text || '저장됨');
    const iconHtml = typeof lucideIcon === 'function' ? lucideIcon('check', 'width="12" height="12"') : '';
    el.innerHTML = `${iconHtml}<span>${label}</span>`;
    if (typeof window.renderLucideIcons === 'function') {
      window.renderLucideIcons(el);
    }
    el.classList.add('saved', 'is-visible');
    const fadeTimer = setTimeout(() => {
      el.classList.add('is-fading');
    }, 1500);
    const clearTimer = setTimeout(() => {
      el.classList.remove('saved', 'is-visible', 'is-fading');
      el.textContent = '';
      _notesStatusTimers.delete(el);
    }, 1800);
    _notesStatusTimers.set(el, { fade: fadeTimer, clear: clearTimer });
    return;
  }

  // Fallback info/warn text (stays visible until next edit/save)
  el.textContent = text;
  if (text) el.classList.add('is-visible');
}
window.setNotesSavedStatus = setNotesSavedStatus;

function getShelfDblclickAction() {
  try {
    return localStorage.getItem('paperdana_shelf_dblclick_action') === 'detail' ? 'detail' : 'read';
  } catch (e) {
    return 'read';
  }
}

function syncFabarPrimaryButtonUI(modeOverride) {
  const btn = dom.btnFabarView || document.getElementById('btnFabarView');
  if (!btn) return;
  const mode = modeOverride || getShelfDblclickAction();
  const isDetailMode = (mode === 'read');
  const label = isDetailMode ? '상세 보기' : '바로 읽기';
  const iconName = isDetailMode ? 'file-text' : 'book-open-text';
  btn.setAttribute('aria-label', label);
  if (btn.dataset.fabarPrimaryMode === mode && btn.querySelector('span')?.textContent === label) return;
  btn.dataset.fabarPrimaryMode = mode;
  btn.innerHTML = `${lucideIcon(iconName, 'width="16" height="16"')}<span>${label}</span>`;
  if (typeof window.renderLucideIcons === 'function') {
    window.renderLucideIcons(btn);
  }
}

function syncShelfDblclickActionUI(modeOverride) {
  const mode = modeOverride || getShelfDblclickAction();
  if (dom.settingShelfDblclickSegment) {
    dom.settingShelfDblclickSegment.querySelectorAll('.btn-segment').forEach(btn => {
      const bMode = btn.dataset.dblclick === 'detail' ? 'detail' : 'read';
      btn.classList.toggle('active', bMode === mode);
    });
  }
  syncFabarPrimaryButtonUI(mode);
  if (typeof renderRightSidebarInspector === 'function' && state.currentView === 'library') {
    renderRightSidebarInspector();
  }
}

window.getShelfDblclickAction = getShelfDblclickAction;
window.syncFabarPrimaryButtonUI = syncFabarPrimaryButtonUI;
window.syncShelfDblclickActionUI = syncShelfDblclickActionUI;

function getMarkerPaletteMode() {
  try {
    return localStorage.getItem('paperdana_marker_palette') === 'theme' ? 'theme' : 'colorful';
  } catch (_) {
    return 'colorful';
  }
}

function syncMarkerPaletteUI(modeOverride) {
  const mode = modeOverride === 'theme' || modeOverride === 'colorful'
    ? modeOverride
    : getMarkerPaletteMode();
  if (dom.settingMarkerPaletteSegment) {
    dom.settingMarkerPaletteSegment.querySelectorAll('.btn-segment').forEach(btn => {
      const bMode = btn.dataset.markerPalette === 'theme' ? 'theme' : 'colorful';
      btn.classList.toggle('active', bMode === mode);
    });
  }
  if (typeof updateQuickThemeFABUI === 'function') {
    updateQuickThemeFABUI();
  }
}

function applyMarkerPaletteMode(mode, persist = true) {
  const next = (mode === 'theme') ? 'theme' : 'colorful';
  if (next === 'theme') {
    document.documentElement.setAttribute('data-marker-palette', 'theme');
  } else {
    document.documentElement.removeAttribute('data-marker-palette');
  }
  if (persist) {
    try {
      localStorage.setItem('paperdana_marker_palette', next);
    } catch (_) { }
  }
  syncMarkerPaletteUI(next);
}

window.getMarkerPaletteMode = getMarkerPaletteMode;
window.applyMarkerPaletteMode = applyMarkerPaletteMode;
window.syncMarkerPaletteUI = syncMarkerPaletteUI;

function normalizeLibraryRadiusMode(mode) {
  return (mode === 'none' || mode === 'large' || mode === 'xlarge') ? mode : 'default';
}

function getLibraryRadiusMode() {
  try {
    return normalizeLibraryRadiusMode(localStorage.getItem('paperdana_library_radius'));
  } catch (_) {
    return 'default';
  }
}

function syncLibraryRadiusUI(modeOverride) {
  const mode = (modeOverride !== undefined)
    ? normalizeLibraryRadiusMode(modeOverride)
    : getLibraryRadiusMode();
  if (dom.settingLibraryRadiusSegment) {
    dom.settingLibraryRadiusSegment.querySelectorAll('.btn-segment').forEach(btn => {
      const bMode = normalizeLibraryRadiusMode(btn.dataset.libraryRadius);
      btn.classList.toggle('active', bMode === mode);
    });
  }
}

function applyLibraryRadiusMode(mode, persist = true) {
  const next = normalizeLibraryRadiusMode(mode);
  if (next === 'default') {
    document.documentElement.removeAttribute('data-library-radius');
  } else {
    document.documentElement.setAttribute('data-library-radius', next);
  }
  if (persist) {
    try {
      if (next === 'default') localStorage.removeItem('paperdana_library_radius');
      else localStorage.setItem('paperdana_library_radius', next);
    } catch (_) { }
  }
  syncLibraryRadiusUI(next);
}

window.getLibraryRadiusMode = getLibraryRadiusMode;
window.applyLibraryRadiusMode = applyLibraryRadiusMode;
window.syncLibraryRadiusUI = syncLibraryRadiusUI;

function initReaderAutoNotesSettings() {
  syncShelfDblclickActionUI();
  syncMarkerPaletteUI();
  const btnOff = document.getElementById('btnReaderAutoNotesOff');
  const btnOn = document.getElementById('btnReaderAutoNotesOn');
  if (!btnOff || !btnOn) return;

  const currentSetting = localStorage.getItem('paperdana_reader_auto_notes') === 'true';
  btnOn.classList.toggle('active', currentSetting);
  btnOff.classList.toggle('active', !currentSetting);

  if (!btnOff.dataset.hasListener) {
    btnOff.dataset.hasListener = 'true';
    btnOff.addEventListener('click', () => {
      localStorage.setItem('paperdana_reader_auto_notes', 'false');
      btnOff.classList.add('active');
      btnOn.classList.remove('active');
    });
  }

  if (!btnOn.dataset.hasListener) {
    btnOn.dataset.hasListener = 'true';
    btnOn.addEventListener('click', () => {
      localStorage.setItem('paperdana_reader_auto_notes', 'true');
      btnOn.classList.add('active');
      btnOff.classList.remove('active');
    });
  }
}

function initEventListeners() {
  // 오른쪽 정보 창 응답 순번. v0.10.20: 맨 앞에서 선언 — '#settings' 주소로 새로고침하면 아래 주소 처리가
  // 설정 화면으로 바꾸며 정보 창을 펼치고(자동) 내용을 그리는데, 선언이 그보다 뒤에 있어 초기화 전 접근 오류가 났다
  let inspectorReqSeq = 0;

  // Initialize Mini Rail Flyout Controllers
  initQuickThemeFAB();
  initQuickViewFAB();
  initQuickDetailViewFAB();
  initQuickSortFAB();
  initQuickSidebarFAB();
  initCitationEvents();
  initFilenameEvents();
  initReaderAutoNotesSettings();
  initBulkEditMetaModal();
  initBulkRenameModal();
  initPaperGridDelegation();
  if (typeof setupSearchAndFilterListeners === 'function') setupSearchAndFilterListeners();

  // Empty state reset filter, upload & collection form submit prevent
  const btnEmptyStateResetFilter = document.getElementById('btnEmptyStateResetFilter');
  if (btnEmptyStateResetFilter) {
    btnEmptyStateResetFilter.addEventListener('click', () => {
      if (typeof clearAllFilters === 'function') clearAllFilters();
    });
  }
  const btnEmptyStateUpload = document.getElementById('btnEmptyStateUpload');
  if (btnEmptyStateUpload) {
    btnEmptyStateUpload.addEventListener('click', () => {
      if (dom.fileUploadInput) {
        dom.fileUploadInput.click();
      }
    });
  }
  const collectionForm = document.getElementById('collectionForm');
  if (collectionForm) {
    collectionForm.addEventListener('submit', (e) => e.preventDefault());
  }

  // Search input listeners handled by search_filter.js

  // Sort (방어적 처리 및 UI 동기화)
  if (dom.sortSelect) {
    dom.sortSelect.addEventListener('change', (e) => {
      const nextSort = e.target.value;
      state.sortBy = nextSort;
      if (state.settings) state.settings.default_sort = nextSort;
      if (dom.settingDefaultSort) dom.settingDefaultSort.value = nextSort;
      savePartialSettings({ default_sort: nextSort });
      updateQuickSortFABUI();
      loadPapers();
    });
  }

  updateSearchUI();

  // Browser History Navigation (Back / Forward Button support)
  window.addEventListener('popstate', (e) => {
    if (dom.systemConfirmModal && dom.systemConfirmModal.classList.contains('active')) {
      closeSystemConfirmModal(false);
      return;
    }
    // If library modal is open, close it first
    const libModal = dom.libraryModalBackdrop || document.getElementById('libraryModalBackdrop');
    if (libModal && (libModal.classList.contains('active') || libModal.style.display !== 'none')) {
      if (typeof closeLibraryModal === 'function') closeLibraryModal();
      else {
        libModal.style.display = 'none';
        libModal.classList.remove('active');
      }
      return;
    }
    if (dom.modalConvertNotes && dom.modalConvertNotes.classList.contains('active')) {
      closeConvertNotesModal();
      return;
    }
    const customCitModal = dom.customCitationModal || document.getElementById('customCitationModal');
    if (customCitModal && customCitModal.classList.contains('active')) {
      if (typeof closeCustomCitationModal === 'function') closeCustomCitationModal();
      return;
    }
    const customFnModal = dom.customFilenameModal || document.getElementById('customFilenameModal');
    if (customFnModal && customFnModal.classList.contains('active')) {
      if (typeof closeCustomFilenameModal === 'function') closeCustomFilenameModal();
      return;
    }
    const bulkEditModal = document.getElementById('bulkEditMetaModal');
    if (bulkEditModal && bulkEditModal.classList.contains('active')) {
      if (typeof requestCloseBulkEditMetaModal === 'function') {
        requestCloseBulkEditMetaModal();
      } else {
        closeBulkEditMetaModal();
      }
      return;
    }
    const bulkRenameModalEl = document.getElementById('bulkRenameModal');
    if (bulkRenameModalEl && bulkRenameModalEl.classList.contains('active')) {
      closeBulkRenameModal();
      return;
    }
    const dupModal = document.getElementById('modalDuplicateHashes');
    if (dupModal && dupModal.classList.contains('active')) {
      if (typeof closeDuplicateModal === 'function') closeDuplicateModal();
      return;
    }
    const mergeVaultModal = document.getElementById('mergeVaultModal');
    if (mergeVaultModal && mergeVaultModal.classList.contains('active')) {
      if (typeof closeMergeVaultModal === 'function') closeMergeVaultModal();
      return;
    }
    // If edit meta modal is open, close edit meta modal first
    if (dom.editMetaModal && dom.editMetaModal.classList.contains('active')) {
      if (typeof requestCloseEditMetaModal === 'function') {
        requestCloseEditMetaModal();
      } else {
        closeEditMetaModal();
      }
      return;
    }
    // If other popups are open, close them first
    if (dom.renameModal && dom.renameModal.classList.contains('active')) {
      closeRenameModal();
      return;
    }
    if (dom.paperCollsModal && dom.paperCollsModal.classList.contains('active')) {
      closePaperCollsModal();
      return;
    }
    if (dom.collectionModal && dom.collectionModal.classList.contains('active')) {
      closeCollectionModal();
      return;
    }
    if (dom.systemConfirmModal && dom.systemConfirmModal.classList.contains('active')) {
      closeSystemConfirmModal(false);
      return;
    }

    // WorkspaceTabs SSOT: 브라우저 뒤로가기/마우스 엄지 버튼은 센티넬 1칸으로 가로채 활성 탭 히스토리로 연결한다
    if (window.WorkspaceTabs && typeof window.WorkspaceTabs.goBack === 'function') {
      window.WorkspaceTabs.rearmHistorySentinel();
      window.WorkspaceTabs.goBack();
      return;
    }

    const exitedViaApp = !!(state.isExitingManagementThroughHistory || state.isExitingSettingsThroughHistory);
    state.isExitingManagementThroughHistory = false;
    state.isExitingSettingsThroughHistory = false;
    if (!exitedViaApp && state.currentView === 'settings') {
      if (hasSettingsChanged()) {
        const activePanel = document.querySelector('.settings-tab-panel.active');
        const curTabId = activePanel ? activePanel.id : 'panelDisplay';
        const sub = getSubFromTabId(curTabId);
        history.pushState({ view: 'settings', tab: curTabId }, '', `#settings/${sub}`);

        confirmLeaveSettingsIfDirty(() => {
          state.isExitingSettingsThroughHistory = true;
          state.isExitingManagementThroughHistory = true;
          history.back();
        });
        return;
      } else {
        rollbackThemePreview();
      }
    }

    const hash = window.location.hash;
    if (exitedViaApp) {
      if (hash.startsWith('#paper-')) {
        const pId = parseInt(hash.replace('#paper-', ''), 10);
        if (!isNaN(pId) && state.currentView === 'detail' && state.selectedPaper && Number(state.selectedPaper.id) === pId) {
          return;
        }
      } else if (state.currentView === 'library') {
        const matchesCol = (hash === '#library/uncategorized' || hash === '#uncategorized')
          ? state.activeCollectionId === -1
          : (hash === '#library/recent'
            ? (state.activeCollectionId === null && !!state.onlyRecentRead)
            : (hash.startsWith('#collection-')
              ? Number(state.activeCollectionId) === parseInt(hash.replace('#collection-', ''), 10)
              : ((state.activeCollectionId === null || state.activeCollectionId === undefined) && !state.onlyRecentRead)));
        if (matchesCol) return;
      }
    }
    // 다른 서재(이전 세션 세대 또는 다른 libraryId)의 뒤로가기/앞으로가기 히스토리는 차단하고 현재 서재 메인으로 유지한다.
    if (e && e.state && typeof PaperdanaCore !== 'undefined' && typeof PaperdanaCore.getVaultHistoryEpoch === 'function') {
      const curEpoch = PaperdanaCore.getVaultHistoryEpoch();
      const stateEpoch = e.state.vaultEpoch;
      const stateLibId = e.state.libraryId;
      const curLibId = state.activeLibraryId || '';
      const isCrossEpoch = Boolean(stateEpoch && stateEpoch !== curEpoch);
      const isCrossLib = Boolean(stateLibId && curLibId && stateLibId !== curLibId);
      if (isCrossEpoch || isCrossLib) {
        const cleanUrl = window.location.pathname + (window.location.search || '') + '#library';
        try {
          history.replaceState(
            PaperdanaCore.tagHistoryState({ view: 'library', paperId: null, collectionId: null }),
            '',
            cleanUrl
          );
        } catch (_) { }
        state.selectedPaper = null;
        if (state.currentView !== 'library' || state.activeCollectionId !== null) {
          selectCollection(null, false);
        }
        return;
      }
    }
    if (hash.startsWith('#settings')) {
      let tabId = 'panelDisplay';
      if (hash.startsWith('#settings/')) {
        const sub = hash.replace('#settings/', '').trim();
        tabId = getTabIdFromSub(sub);
      }
      if (state.currentView !== 'settings') {
        const curTheme = document.documentElement.getAttribute('data-theme')
          || localStorage.getItem('paperdana_theme')
          || (state.settings && state.settings.theme)
          || 'light';
        state.originalTheme = toDomThemeId(curTheme);
        enterManagementView('settings', { targetHash: hash, pushHistory: false });
        populateSettingsForm(state.settings);
        loadBackups();
        loadTrashPapers();
      }
      switchSettingsTab(tabId, false);
    } else if (hash === '#addons') {
      if (state.currentView !== 'addons') {
        openAddonsView(false);
      }
    } else if (hash.startsWith('#help')) {
      const sub = hash.startsWith('#help/') ? hash.replace('#help/', '').trim() : 'general';
      if (state.currentView !== 'help') {
        openHelpView(sub || 'general', false);
      } else if (window.HelpView) {
        window.HelpView.switchTab(sub || 'general', false);
      }
    } else if (hash.startsWith('#paper-')) {
      const pId = parseInt(hash.replace('#paper-', ''), 10);
      if (!isNaN(pId)) {
        if (state.selectedPaper && Number(state.selectedPaper.id) === pId && isManagementView(state.currentView)) {
          switchView('detail', false);
          return;
        }
        const historyColId = (e && e.state && e.state.collectionId !== undefined) ? e.state.collectionId : undefined;
        openDetailModal(pId, false, false, historyColId);
      } else {
        switchView('library', false);
      }
    } else if (hash === '#library/uncategorized' || hash === '#uncategorized') {
      state.selectedPaper = null;
      selectCollection(-1, false);
    } else if (hash === '#library/recent') {
      state.selectedPaper = null;
      selectRecentRead(true, false);
    } else if (hash.startsWith('#collection-')) {
      state.selectedPaper = null;
      const colId = parseInt(hash.replace('#collection-', ''), 10);
      if (!isNaN(colId)) {
        selectCollection(colId, false);
      } else {
        selectCollection(null, false);
      }
    } else {
      // Library view (All Papers)
      state.selectedPaper = null;
      selectCollection(null, false);
    }
  });

  // Marker chips and filter mode toggle handled by search_filter.js

  // Modal Marker Buttons
  const markerButtons = [
    { el: dom.toggleStarBtn, marker: 'star' },
    { el: dom.toggleHeartBtn, marker: 'heart' },
    { el: dom.toggleCircleBtn, marker: 'circle' },
    { el: dom.toggleCrossBtn, marker: 'cross' },
    { el: dom.toggleCheckBtn, marker: 'check' }
  ];
  markerButtons.forEach(({ el, marker }) => {
    if (el) {
      el.addEventListener('click', () => handleToggleMarker(marker));
    }
  });

  // Personal Research Notes Actions (Auto-save & Segmented Mode Toggle)
  if (dom.btnDetailNotesModeEdit) {
    dom.btnDetailNotesModeEdit.addEventListener('click', () => setDetailNotesMode('edit'));
  }
  if (dom.btnDetailNotesModePreview) {
    dom.btnDetailNotesModePreview.addEventListener('click', async () => {
      if (detailNotesDebounceTimer) {
        clearTimeout(detailNotesDebounceTimer);
        detailNotesDebounceTimer = null;
      }
      await saveDetailNotesImmediate();
      setDetailNotesMode('preview');
    });
  }
  if (dom.notesRendered) {
    dom.notesRendered.addEventListener('click', async (e) => {
      // If clicked the empty hint, allow single click to start writing immediately
      if (e.target.closest('.notes-empty-hint')) {
        setDetailNotesMode('edit');
        return;
      }
      await handleNotesDeepLinkClick(e, state.selectedPaper);
    });
    dom.notesRendered.addEventListener('dblclick', (e) => {
      if (e.target.closest('a, button, input, select, .pdf-deep-link')) return;
      e.preventDefault();
      // 이미 편집 모드라면 포커스만 보장한다(중복 진입 방지).
      setDetailNotesMode('edit', detailNotesMode !== 'edit');
    });
  }
  if (dom.notesInput) {
    dom.notesInput.addEventListener('keydown', (e) => {
      const isCmdOrCtrl = e.ctrlKey || e.metaKey;
      const isV = e.key === 'v' || e.key === 'V' || e.code === 'KeyV';
      if (isCmdOrCtrl && e.shiftKey && isV) {
        e.preventDefault();
        e.stopPropagation();
        insertCurrentPageCitationTag(dom.notesInput);
      }
    });
    dom.notesInput.addEventListener('input', () => {
      setNotesSavedStatus(dom.detailNotesSavedStatus, 'saving', '저장 중...');
      if (detailNotesDebounceTimer) clearTimeout(detailNotesDebounceTimer);
      detailNotesDebounceTimer = setTimeout(() => {
        saveDetailNotesImmediate();
      }, 800);
      updateNotesExportButtons(dom.notesInput.value);
    });

    dom.notesInput.addEventListener('keydown', async (e) => {
      const isCmdOrCtrl = e.ctrlKey || e.metaKey;
      if (isCmdOrCtrl && (e.key === 's' || e.key === 'S')) {
        e.preventDefault();
        e.stopPropagation();
        if (detailNotesDebounceTimer) clearTimeout(detailNotesDebounceTimer);
        await saveDetailNotesImmediate();
        setDetailNotesMode('preview');
        return;
      }
      if (isCmdOrCtrl && e.key === 'Enter') {
        e.preventDefault();
        e.stopPropagation();
        if (detailNotesDebounceTimer) clearTimeout(detailNotesDebounceTimer);
        await saveDetailNotesImmediate();
        setDetailNotesMode('preview');
        return;
      }
      if (isCmdOrCtrl && (e.key === 'e' || e.key === 'E')) {
        e.preventDefault();
        e.stopPropagation();
        setDetailNotesMode(detailNotesMode === 'edit' ? 'preview' : 'edit');
        return;
      }
    });
  }

  // When detail notes is in Edit mode, clicking outside the editor switches to Preview mode.
  // 단, #notesEditorWrap 내부에서 텍스트를 드래그하다 마우스를 바깥에서 놓아 발생한 click은 무시한다.
  let detailNotesPointerDownInside = false;
  document.addEventListener('pointerdown', (e) => {
    if (detailNotesMode !== 'edit') {
      detailNotesPointerDownInside = false;
      return;
    }
    detailNotesPointerDownInside = Boolean(
      e.target && e.target.closest('#notesEditorWrap, #notesRendered, #detailNotesModeToggle, #notesSatelliteGroup, .modal-backdrop')
    );
  }, true);

  document.addEventListener('click', async (e) => {
    if (detailNotesMode !== 'edit') {
      detailNotesPointerDownInside = false;
      return;
    }
    if (detailNotesPointerDownInside) {
      detailNotesPointerDownInside = false;
      return;
    }
    const notesBox = dom.detailNotesBox || document.getElementById('detailNotesBox');
    if (!notesBox) return;

    // If click was inside the editor textarea, rendered preview (which opens edit mode), mode toggle,
    // satellite buttons, or popup modal, stay in edit mode.
    // [FIX] #notesRendered 를 예외에 포함하지 않으면, 미리보기 더블클릭(또는 빈 메모 단일 클릭)으로
    // 편집 모드에 진입한 직후 같은 click 이벤트가 버블링되어 이 핸들러가 '바깥 클릭'으로 오인하고
    // 곧바로 미리보기로 되돌려 버린다(더블클릭 무반응의 원인).
    if (e.target.closest('#notesEditorWrap, #notesRendered, #detailNotesModeToggle, #notesSatelliteGroup, .modal-backdrop')) {
      return;
    }

    if (detailNotesDebounceTimer) {
      clearTimeout(detailNotesDebounceTimer);
      detailNotesDebounceTimer = null;
    }
    await saveDetailNotesImmediate();
    setDetailNotesMode('preview');
  });

  // Personal Research Notes Export to Attachment Buttons
  if (dom.btnExportNotesTrigger) {
    dom.btnExportNotesTrigger.addEventListener('click', () => openConvertNotesModal(currentConvertFormat || 'hwpx'));
  }
  if (dom.btnExportNotesTxt) dom.btnExportNotesTxt.addEventListener('click', () => openConvertNotesModal('txt'));
  if (dom.btnExportNotesMd) dom.btnExportNotesMd.addEventListener('click', () => openConvertNotesModal('md'));
  if (dom.btnExportNotesDocx) dom.btnExportNotesDocx.addEventListener('click', () => openConvertNotesModal('docx'));
  if (dom.btnExportNotesHwpx) dom.btnExportNotesHwpx.addEventListener('click', () => openConvertNotesModal('hwpx'));

  // Convert Notes Modal Format Chips
  const modalFormatChips = document.querySelectorAll('#convertModalFormatChips [data-modal-format]');
  modalFormatChips.forEach(chip => {
    chip.addEventListener('click', () => {
      const fmt = chip.getAttribute('data-modal-format');
      if (fmt) {
        openConvertNotesModal(fmt, currentConvertTargetType, currentConvertColId);
      }
    });
  });

  // Convert Notes Modal Buttons
  if (dom.btnCloseConvertNotesModal) dom.btnCloseConvertNotesModal.addEventListener('click', closeConvertNotesModal);
  if (dom.btnCancelConvertNotes) dom.btnCancelConvertNotes.addEventListener('click', closeConvertNotesModal);
  if (dom.btnConfirmConvertNotes) dom.btnConfirmConvertNotes.addEventListener('click', executeConvertNotesToAttachment);
  if (dom.modalConvertNotes) {
    dom.modalConvertNotes.addEventListener('click', (e) => {
      if (e.target === dom.modalConvertNotes) closeConvertNotesModal();
    });
  }

  // Linked Research Document Listeners
  initAttachmentListeners();
  initWebLinkListeners();
  initSystemConfirmListeners();

  // Scan Button
  if (dom.scanBtn) dom.scanBtn.addEventListener('click', handleRescan);

  // Upload
  if (dom.uploadTriggerBtn) dom.uploadTriggerBtn.addEventListener('click', () => dom.fileUploadInput && dom.fileUploadInput.click());
  if (dom.fileUploadInput) {
    dom.fileUploadInput.addEventListener('change', (e) => {
      if (e.target.files && e.target.files.length > 0) {
        handleMultipleFileUpload(e.target.files);
      }
    });
  }

  // Detail View Actions
  if (dom.btnBackFromDetail) dom.btnBackFromDetail.addEventListener('click', () => closeDetailModal(true));
  if (dom.breadcrumbShelf) {
    dom.breadcrumbShelf.addEventListener('click', () => {
      resetConnectedResourceDrawers();
      if (state.currentView === 'detail' && state.selectedPaper) {
        if (typeof saveDetailNotesImmediate === 'function') {
          try { saveDetailNotesImmediate(); } catch (_) { }
        }
      }
      state.selectedPaper = null;

      const colIdAttr = dom.breadcrumbShelf.dataset.collectionId;
      const targetColId = (colIdAttr === '' || colIdAttr === undefined || colIdAttr === 'null')
        ? null
        : parseInt(colIdAttr, 10);

      selectCollection(isNaN(targetColId) ? null : targetColId, true);
    });
  }

  if (dom.btnReadOnline) {
    dom.btnReadOnline.addEventListener('click', async () => {
      if (state.selectedPaper) {
        if (typeof saveDetailNotesImmediate === 'function') {
          try { await saveDetailNotesImmediate(); } catch (e) { }
        }
        openReaderModal(state.selectedPaper);
      }
    });
  }

  if (dom.btnOpenEdit) {
    dom.btnOpenEdit.addEventListener('click', () => {
      if (state.selectedPaper) {
        openEditMetaModal(state.selectedPaper);
      }
    });
  }

  if (dom.btnOpenRename) {
    dom.btnOpenRename.addEventListener('click', () => {
      if (state.selectedPaper) {
        openRenameModal(state.selectedPaper.id);
      }
    });
  }

  // Poster Action Bar (5 Buttons)
  if (dom.btnDetailActionBookmark) {
    dom.btnDetailActionBookmark.addEventListener('click', () => {
      if (state.selectedPaper) openPaperCollsModal();
    });
  }
  if (dom.btnDetailActionSheet) {
    dom.btnDetailActionSheet.addEventListener('click', () => {
      if (!state.selectedPaper) return;
      PaperdanaCore.downloadApiFile(`/api/papers/${state.selectedPaper.id}/export/excel`, {
        fallbackFilename: `${state.selectedPaper.title || state.selectedPaper.filename}_db_row.xlsx`,
        triggerEl: dom.btnDetailActionSheet
      });
    });
  }
  if (dom.btnDetailActionDownload) {
    dom.btnDetailActionDownload.addEventListener('click', () => {
      if (!state.selectedPaper) return;
      if (state.selectedPaper.is_missing) {
        showToast('다운로드 실패: 원본 파일 없음', 'warning');
        return;
      }
      PaperdanaCore.downloadApiFile(`/api/papers/${state.selectedPaper.id}/download`, {
        fallbackFilename: state.selectedPaper.filename || `paper_${state.selectedPaper.id}.pdf`,
        triggerEl: dom.btnDetailActionDownload
      });
    });
  }
  if (dom.btnDetailActionBundle) {
    dom.btnDetailActionBundle.addEventListener('click', () => {
      if (!state.selectedPaper) return;
      if (state.selectedPaper.is_missing) {
        showToast('PDF 누락: 메타·연결문서만 다운로드', 'warning');
      }
      PaperdanaCore.downloadApiFile(`/api/papers/${state.selectedPaper.id}/bundle`, {
        fallbackFilename: `paper_${state.selectedPaper.id}_package.zip`,
        triggerEl: dom.btnDetailActionBundle
      });
    });
  }
  if (dom.btnOpenSmartRename) {
    dom.btnOpenSmartRename.addEventListener('click', () => {
      if (state.selectedPaper) {
        openRenameModal(state.selectedPaper.id);
      }
    });
  }
  if (dom.btnRescanMetadata) {
    dom.btnRescanMetadata.addEventListener('click', handleRescanMetadata);
  }
  if (dom.btnDetailActionDelete) {
    dom.btnDetailActionDelete.addEventListener('click', async () => {
      const paper = state.selectedPaper;
      if (!paper) return;
      const confirmed = await confirmAsync({
        title: '논문 휴지통 이동',
        subtitle: paper.title || paper.filename,
        body: '이 논문을 휴지통으로 옮길까요? 파일과 메모는 휴지통에 보관됩니다.',
        confirmText: '휴지통 이동',
        confirmClass: 'btn-danger'
      });
      if (!confirmed) return;
      try {
        const res = await fetch(`/api/papers/${paper.id}`, { method: 'DELETE' });
        if (!res.ok) throw new Error('휴지통 이동 실패');
        if (typeof window.invalidateReaderFrame === 'function') {
          window.invalidateReaderFrame(paper.id, { closeTabs: true });
        }
        showToast('논문 휴지통 이동 완료', 'info');
        await loadPapers();
        await loadCollections();
        if (typeof loadTrashPapers === 'function') loadTrashPapers();
        switchView('library', true);
      } catch (err) {
        showToast(`휴지통 이동 오류`, 'error');
      }
    });
  }

  // Bibliographic Info Copy Action (Standard & Hancom Quotes)
  if (dom.btnCopyBiblio) {
    dom.btnCopyBiblio.addEventListener('click', () => {
      handleCopyBiblio(false);
      dom.btnCopyBiblio.blur();
    });
  }
  if (dom.btnCopyBiblioHwp) {
    dom.btnCopyBiblioHwp.addEventListener('click', () => {
      handleCopyBiblio(true);
      dom.btnCopyBiblioHwp.blur();
    });
  }
  if (dom.btnDetailFabarCopy) {
    dom.btnDetailFabarCopy.addEventListener('click', () => {
      handleCopyBiblio(false);
      dom.btnDetailFabarCopy.blur();
    });
  }
  if (dom.btnDetailFabarCopyHwp) {
    dom.btnDetailFabarCopyHwp.addEventListener('click', () => {
      handleCopyBiblio(true);
      dom.btnDetailFabarCopyHwp.blur();
    });
  }
  // [v0.8.81 · E] 한컴 복사 위성의 히트 브리지 상태 관리를 JS 에서 제거했다.
  // 종전에는 :hover 와 .hover-active 두 경로가 같은 일을 했고, 마우스가
  // 브리지를 건너는 동안 클래스가 켜져 있어야 해서 90ms 타이머를 돌려야 했다.
  // 그런데 그 브리지(.biblio-copy-btn-group::after)는 .biblio-copy-btn-group
  // 내부 요소이므로, 마우스가 브리지 위에 있는 동안에도 부모 :hover 가
  // 계속 성립한다. 즉 타이머 없이도 갭을 건너는 동작이 유지된다.
  // 상태 출처를 CSS :hover 하나로 줄여, 같은 UI 에 두 개의 진실이 존재하지
  // 않게 한다. (관련 CSS 의 .hover-active 선택자도 함께 제거했다.)

  // Custom Tags Input Actions (쉼표 또는 Enter 입력 시 즉시 태그 등록)
  if (dom.detailTagInput) {
    dom.detailTagInput.addEventListener('keydown', (e) => {
      if (e.isComposing || e.keyCode === 229) return;
      if (e.key === ',' || e.key === 'Enter') {
        e.preventDefault();
        const val = dom.detailTagInput.value;
        if (val && val.trim()) {
          handleAddTag(val);
        }
      }
    });
    dom.detailTagInput.addEventListener('input', () => {
      const val = dom.detailTagInput.value;
      if (val.includes(',')) {
        const parts = val.split(',');
        const toAdd = parts[0].trim();
        if (toAdd) {
          handleAddTag(toAdd);
          dom.detailTagInput.value = parts.slice(1).join(',').trimStart();
        }
      }
    });
  }

  // Metadata Edit Modal Actions
  if (dom.closeEditMetaBtn) {
    dom.closeEditMetaBtn.addEventListener('click', () => {
      if (typeof requestCloseEditMetaModal === 'function') requestCloseEditMetaModal();
      else closeEditMetaModal();
    });
  }
  dom.cancelEditMetaBtn.addEventListener('click', () => {
    if (typeof requestCloseEditMetaModal === 'function') requestCloseEditMetaModal();
    else closeEditMetaModal();
  });
  // 서지정보 수정은 대량 텍스트 입력 폼이므로 실수로 인한 유실 방지를 위해 배경 클릭 닫기 비활성화
  dom.resetEditMetaBtn.addEventListener('click', handleResetEditMeta);
  dom.btnAutoLookup.addEventListener('click', handleAutoLookup);
  dom.editAutoLookupInput.addEventListener('keydown', (e) => {
    // textarea이므로 일반 Enter는 줄바꿈, Ctrl+Enter 또는 Meta+Enter는 자동 완성 실행
    if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
      e.preventDefault();
      handleAutoLookup();
    }
  });
  if (dom.editTabBtnBasic) {
    dom.editTabBtnBasic.addEventListener('click', () => {
      if (typeof switchEditMetaTab === 'function') switchEditMetaTab('basic');
    });
  }
  if (dom.editTabBtnDetail) {
    dom.editTabBtnDetail.addEventListener('click', () => {
      if (typeof switchEditMetaTab === 'function') switchEditMetaTab('detail');
    });
  }
  dom.saveEditMetaBtn.addEventListener('click', handleSaveMetadata);
  if (dom.editDocTypeSelect) {
    dom.editDocTypeSelect.addEventListener('change', () => {
      if (typeof applyEditMetaDocTypeMode === 'function') {
        applyEditMetaDocTypeMode({ flash: true });
      }
    });
  }

  // 기본 탭과 상세 탭의 발행 연도 양방향 실시간 연동
  if (dom.editYearInput && dom.editDetailYearInput) {
    dom.editYearInput.addEventListener('input', () => {
      dom.editDetailYearInput.value = dom.editYearInput.value;
    });
    dom.editDetailYearInput.addEventListener('input', () => {
      dom.editYearInput.value = dom.editDetailYearInput.value;
    });
  }

  // Rename Modal Actions
  if (dom.cancelRenameBtn) dom.cancelRenameBtn.addEventListener('click', closeRenameModal);
  setupBackdropDismiss(dom.renameModal, closeRenameModal);

  dom.customFilenameInput.addEventListener('input', () => {
    // 직접 편집 시 프리셋 칩 활성화 해제 (완전 커스텀 모드)
    if (dom.formatChips) {
      dom.formatChips.querySelectorAll('.format-chip').forEach(c => c.classList.remove('active'));
    }
    // OS 금지 문자 \ / : * ? " < > | 실시간 자동 필터링
    const rawVal = dom.customFilenameInput.value;
    const sanitizedVal = rawVal.replace(/[\\/*?:"<>|]/g, '');
    if (rawVal !== sanitizedVal) {
      const curPos = dom.customFilenameInput.selectionStart;
      dom.customFilenameInput.value = sanitizedVal;
      const diff = rawVal.length - sanitizedVal.length;
      const newPos = Math.max(0, curPos - diff);
      dom.customFilenameInput.setSelectionRange(newPos, newPos);
    }
    updateRenamePreview(dom.customFilenameInput.value);
  });

  dom.confirmRenameBtn.addEventListener('click', handleConfirmRename);

  // 3-Tier Sidebar Architecture (1: Full 270px, 2: Mini Rail 58px, 3: Completely Hidden 0px)
  let sidebarFadeTimer = null;
  let sidebarCleanupTimer = null;
  let sidebarTransitionTimer = null;
  let sidebarGridRevealTimer = null;

  function freezeReaderPoolForSidebarTransition() {
    if (state.currentView !== 'reader') return;
    const pool = document.getElementById('readerFramePool');
    if (!pool || pool.style.width) return;
    const w = pool.offsetWidth;
    if (w > 0) {
      pool.style.width = `${w}px`;
    }
  }

  function unfreezeReaderPoolAfterSidebarTransition() {
    if (dom.appSidebar?.classList.contains('sidebar-transitioning')
      || dom.appSidebarRight?.classList.contains('sidebar-transitioning')) {
      return;
    }
    const pool = document.getElementById('readerFramePool');
    if (pool && pool.style.width) {
      pool.style.width = '';
    }
  }

  function setSidebarStage(stage, animate = true, persist = true) {
    const targetStage = Number(stage) || 1;
    const currentStage = state.sidebarStage || 1;
    const domStage = dom.appSidebar ? (Number(dom.appSidebar.getAttribute('data-sidebar-stage')) || 1) : 1;
    const isStageChange = (currentStage !== targetStage) || (domStage !== targetStage);

    state.sidebarStage = targetStage;
    if (persist && state.currentView !== 'reader') {
      try { localStorage.setItem('paperdana_sidebar_stage', state.sidebarStage); } catch (e) { }
    }
    if (!dom.appSidebar) return;

    if (!animate || !isStageChange) {
      applySidebarStageClasses(targetStage);
      return;
    }

    // 레이아웃 폭은 1회 즉시 스냅(리플로우 1회)하고 내부 콘텐츠만 부드럽게 페이드 인
    if (sidebarFadeTimer) clearTimeout(sidebarFadeTimer);
    if (sidebarCleanupTimer) clearTimeout(sidebarCleanupTimer);
    if (sidebarTransitionTimer) clearTimeout(sidebarTransitionTimer);
    if (sidebarGridRevealTimer) clearTimeout(sidebarGridRevealTimer);

    const grid = dom.paperGrid;
    const ghostReposition = shouldGhostRepositionGrid(grid);
    const leftGridAnchor = ghostReposition ? captureGridAnchor() : null;

    document.body.classList.add('sidebar-transitioning');
    dom.appSidebar.classList.add('sidebar-transitioning');
    dom.appSidebar.classList.remove('sidebar-fading-out');

    // 즉시 너비/단계 스냅 후 내용물만 GPU 페이드 인
    applySidebarStageClasses(targetStage);
    dom.appSidebar.classList.add('sidebar-fading-in');

    if (ghostReposition && leftGridAnchor) {
      requestAnimationFrame(() => restoreGridAnchor(leftGridAnchor));
    }

    if (state.currentView === 'reader' && typeof window.notifyPdfViewerResize === 'function') {
      requestAnimationFrame(() => window.notifyPdfViewerResize());
    }

    sidebarCleanupTimer = setTimeout(() => {
      dom.appSidebar.classList.remove('sidebar-fading-in');
    }, 150);

    sidebarTransitionTimer = setTimeout(() => {
      dom.appSidebar.classList.remove('sidebar-transitioning');
      if (!dom.appSidebarRight?.classList.contains('sidebar-transitioning')) {
        document.body.classList.remove('sidebar-transitioning');
        document.body.classList.remove('sidebar-grid-dimmed');
      }
    }, 160);
  }

  function updateSidebarBackdrop() {
    if (!dom.sidebarBackdrop) return;
    const isNarrow = window.innerWidth <= 1024;
    const isStage1 = (state.sidebarStage === 1);
    dom.sidebarBackdrop.classList.toggle('active', isNarrow && isStage1);
  }

  function applySidebarStageClasses(stage) {
    document.documentElement.setAttribute('data-left-sidebar-stage', String(Number(stage) || 1));
    dom.appSidebar.setAttribute('data-sidebar-stage', stage);
    if (stage === 1) {
      dom.appSidebar.classList.remove('sidebar-mini', 'sidebar-hidden', 'collapsed');
    } else if (stage === 2) {
      dom.appSidebar.classList.remove('sidebar-hidden', 'collapsed');
      dom.appSidebar.classList.add('sidebar-mini');
    } else if (stage === 3) {
      dom.appSidebar.classList.remove('sidebar-mini');
      dom.appSidebar.classList.add('sidebar-hidden', 'collapsed');
    }
    syncSidebarEdgeFABVisibility();
    updateSidebarBackdrop();
    if (stage !== 2 && dom.colMiniHeaderPopover) {
      dom.colMiniHeaderPopover.classList.remove('visible');
    }
    if (typeof updateSubcollectionsToggleUI === 'function') {
      updateSubcollectionsToggleUI();
    }
    if (state.currentView !== 'reader') {
      syncLeftSidebarSettingsUI(stage);
    }
  }

  function syncLeftSidebarSettingsUI(stage) {
    const s = Number(stage) || 1;
    if (dom.settingLeftSidebarSegment) {
      dom.settingLeftSidebarSegment.querySelectorAll('.btn-segment').forEach(b => {
        b.classList.toggle('active', Number(b.dataset.stage) === s);
      });
    }
  }

  function syncRightSidebarSettingsUI(mode) {
    if (dom.settingRightSidebarSegment) {
      dom.settingRightSidebarSegment.querySelectorAll('.btn-segment').forEach(b => {
        b.classList.toggle('active', b.dataset.mode === mode);
      });
    }
  }

  window.setSidebarStage = setSidebarStage;
  window.syncLeftSidebarSettingsUI = syncLeftSidebarSettingsUI;
  window.syncRightSidebarSettingsUI = syncRightSidebarSettingsUI;

  // Document-level Delegation for indestructible sidebar control responsiveness
  document.addEventListener('click', (e) => {
    const btnCollapse = e.target.closest('#btnSidebarCollapseToMini');
    if (btnCollapse) {
      e.preventDefault();
      setSidebarStage(2);
      return;
    }
    const btnHideLeft = e.target.closest('#btnSidebarHideLeft');
    if (btnHideLeft) {
      e.preventDefault();
      setSidebarStage(3);
      return;
    }
    const btnMiniHide = e.target.closest('#btnMiniSidebarCollapseToHidden');
    if (btnMiniHide) {
      e.preventDefault();
      // 안 3: 좌측 미니 바닥 1버튼은 확장으로 복귀 토글 (완전 숨김은 사이드바 설정에서 제어)
      setSidebarStage(1);
      return;
    }
    const btnMiniExpand = e.target.closest('#btnSidebarExpand, #btnMiniSidebarExpandToFull');
    if (btnMiniExpand) {
      e.preventDefault();
      setSidebarStage(1);
      return;
    }
    const btnRestore = e.target.closest('#btnSidebarRestore');
    if (btnRestore) {
      e.preventDefault();
      setSidebarStage(2);
      return;
    }
    const btnTabBarLeftOpen = e.target.closest('#btnTabBarLeftSidebarOpen');
    if (btnTabBarLeftOpen) {
      e.preventDefault();
      // 완전 숨김(Stage 3)에서 복원 시 바로 확장(1)으로 열기 (미니는 바닥 버튼으로 전환)
      setSidebarStage(1);
      return;
    }
  });

  // Right Rail Sidebar Controls & Event Listeners
  let rightSidebarFadeTimer = null;
  let rightSidebarCleanupTimer = null;
  let rightSidebarTransitionTimer = null;
  let rightSidebarGridRevealTimer = null;

  function applyRightSidebarStageClasses(targetStage) {
    if (!dom.appSidebarRight) return;
    dom.appSidebarRight.setAttribute('data-right-sidebar-stage', targetStage);
    if (dom.rightPanelDock) {
      dom.rightPanelDock.classList.toggle('is-expanded', targetStage === 1);
    }
    if (typeof window.syncPdfViewerRightInset === 'function') {
      window.syncPdfViewerRightInset({
        stage: targetStage,
        instant: !(dom.rightPanelDock && dom.rightPanelDock.classList.contains('is-transitioning')),
      });
    }
    if (dom.searchFilterFAB) {
      dom.searchFilterFAB.classList.toggle('sidebar-full', targetStage === 1);
      dom.searchFilterFAB.style.top = '';
      dom.searchFilterFAB.style.right = '';
    }
    function collapseRightInspectorFromHeader() {
    state.isRightSidebarAutoPeeking = false;
    state.prevRightSidebarStageBeforeAutoPeek = null;
    if (state.rightSidebarStage === 1) {
      markRightSidebarUserClosedDuringSearch();
      setRightSidebarStage(2);
    }
  }
  window.collapseRightInspectorFromHeader = collapseRightInspectorFromHeader;

  if (dom.btnRightRailClose) {
      const isExpanded = (targetStage === 1);
      const nextIcon = isExpanded ? 'chevron-right' : 'chevron-left';
      dom.btnRightRailClose.setAttribute('aria-label', isExpanded ? '인스펙터 접기' : '인스펙터 펼치기');
      dom.btnRightRailClose.removeAttribute('data-tooltip');
      if (dom.btnRightRailClose.dataset.iconName !== nextIcon && typeof lucideIcon === 'function') {
        dom.btnRightRailClose.dataset.iconName = nextIcon;
        dom.btnRightRailClose.innerHTML = lucideIcon(nextIcon, 'width="15" height="15"');
      }
    }
    if (targetStage === 1) {
      dom.appSidebarRight.classList.remove('sidebar-hidden');
      dom.appSidebarRight.classList.add('sidebar-expanded');
      syncRightSidebarSettingsUI('full');
      if (typeof renderRightSidebarInspector === 'function') {
        renderRightSidebarInspector();
      }
    } else if (targetStage === 2) {
      dom.appSidebarRight.classList.remove('sidebar-hidden', 'sidebar-expanded');
      syncRightSidebarSettingsUI('mini');
    } else if (targetStage === 3) {
      dom.appSidebarRight.classList.remove('sidebar-expanded');
      dom.appSidebarRight.classList.add('sidebar-hidden');
      syncRightSidebarSettingsUI('hidden');
    }
    syncSidebarEdgeFABVisibility();
  }

  /**
   * 스크롤 앵커 (v0.10.5): 사이드바 여닫기·너비 변경으로 카드가 다시 줄을 맞춰도 기준 카드를 제자리에.
   * 기준 카드 = 고른 카드(한 편), 없으면 지금 화면 맨 위에 보이는 카드. 서가 화면에서만.
   */
  /** 리스트형·시트형은 고정 행 높이 구조이므로 사이드바 여닫기 시 고스트 딤을 건너뛴다. */
  function shouldGhostRepositionGrid(grid) {
    return Boolean(
      grid &&
      state.currentView === 'library' &&
      !grid.classList.contains('view-layout-list') &&
      !grid.classList.contains('view-layout-sheet')
    );
  }

  function captureGridAnchor() {
    if (state.currentView !== 'library' || !dom.paperGrid) return null;
    const scroller = getLibraryScrollContainer();
    if (!scroller) return null;
    const top = scroller.getBoundingClientRect().top;
    let card = null;
    if (state.selectedPaperIds && state.selectedPaperIds.size >= 1) {
      const id = state.lastSelectedPaperId && state.selectedPaperIds.has(state.lastSelectedPaperId)
        ? state.lastSelectedPaperId : Array.from(state.selectedPaperIds)[0];
      card = dom.paperGrid.querySelector(`.paper-card[data-id="${id}"]`);
    }
    if (!card) {
      card = Array.from(dom.paperGrid.querySelectorAll('.paper-card'))
        .find(c => c.getBoundingClientRect().bottom > top + 4) || null;
    }
    if (!card) return null;
    return { id: card.getAttribute('data-id'), offset: card.getBoundingClientRect().top - top };
  }

  function restoreGridAnchor(anchor) {
    if (!anchor || state.currentView !== 'library' || !dom.paperGrid) return;
    const scroller = getLibraryScrollContainer();
    const card = dom.paperGrid.querySelector(`.paper-card[data-id="${anchor.id}"]`);
    if (!scroller || !card) return;
    const top = scroller.getBoundingClientRect().top;
    const delta = (card.getBoundingClientRect().top - top) - anchor.offset;
    if (Math.abs(delta) > 1) scroller.scrollTop += delta;
  }
  window.captureGridAnchor = captureGridAnchor;
  window.restoreGridAnchor = restoreGridAnchor;

  function setRightSidebarStage(stage, animate = true, persist = true) {
    const targetStage = Number(stage) || 2;
    const currentStage = state.rightSidebarStage;
    const domStage = Number(dom.appSidebarRight?.getAttribute('data-right-sidebar-stage') || 0);
    const isStageChange = (currentStage !== targetStage) || (domStage !== targetStage);

    state.rightSidebarStage = targetStage;
    if (persist) {
      try {
        localStorage.setItem('paperdana_right_sidebar_stage', targetStage);
        localStorage.setItem('paperdana_right_sidebar_hidden', (targetStage === 3) ? 'true' : 'false');
      } catch (e) { }
    }

    if (!dom.appSidebarRight) return;

    if (state.currentView === 'reader' && typeof window.syncReaderNotesVisibilityFromStage === 'function') {
      window.syncReaderNotesVisibilityFromStage(targetStage);
    }

    if (!animate || !isStageChange) {
      applyRightSidebarStageClasses(targetStage);
      return;
    }

    // 도크 폭은 1회 즉시 스냅(리플로우 1회)하고 내부 .sidebar-right-full만 GPU transform/opacity 슬라이드
    if (rightSidebarFadeTimer) clearTimeout(rightSidebarFadeTimer);
    if (rightSidebarCleanupTimer) clearTimeout(rightSidebarCleanupTimer);
    if (rightSidebarTransitionTimer) clearTimeout(rightSidebarTransitionTimer);
    if (rightSidebarGridRevealTimer) clearTimeout(rightSidebarGridRevealTimer);

    const grid = dom.paperGrid;
    const ghostReposition = shouldGhostRepositionGrid(grid);
    const gridAnchor = ghostReposition ? captureGridAnchor() : null;

    const wasExpanded = dom.appSidebarRight.classList.contains('sidebar-expanded');
    const isExpanding = !wasExpanded && targetStage === 1;
    const isCollapsing = wasExpanded && targetStage !== 1;
    document.body.classList.add('sidebar-transitioning');
    dom.appSidebarRight.classList.add('sidebar-transitioning');
    dom.appSidebarRight.classList.remove('sidebar-fading-in', 'sidebar-fading-out');
    dom.appSidebarRight.classList.toggle('sidebar-collapsing-full', false);
    if (dom.rightPanelDock) {
      dom.rightPanelDock.classList.add('is-transitioning');
      dom.rightPanelDock.classList.toggle('is-collapsing', false);
      dom.rightPanelDock.classList.toggle('is-expanding', isExpanding);
    }

    // 즉시 도크 폭 스냅 + 펼침 시 내부 카드만 우측에서 부드럽게 슬라이드 인
    applyRightSidebarStageClasses(targetStage);
    if (isExpanding && dom.rightPanelDock) {
      void dom.rightPanelDock.offsetWidth;
      requestAnimationFrame(() => {
        if (dom.rightPanelDock) dom.rightPanelDock.classList.remove('is-expanding');
      });
    }

    if (ghostReposition && gridAnchor) {
      requestAnimationFrame(() => restoreGridAnchor(gridAnchor));
    }

    if (state.currentView === 'reader' && typeof window.notifyPdfViewerResize === 'function') {
      requestAnimationFrame(() => window.notifyPdfViewerResize());
    }

    rightSidebarTransitionTimer = setTimeout(() => {
      dom.appSidebarRight.classList.remove('sidebar-transitioning', 'sidebar-collapsing-full');
      if (dom.rightPanelDock) {
        dom.rightPanelDock.classList.remove('is-transitioning', 'is-collapsing', 'is-expanding');
      }
      if (!dom.appSidebar?.classList.contains('sidebar-transitioning')) {
        document.body.classList.remove('sidebar-transitioning');
        document.body.classList.remove('sidebar-grid-dimmed');
      }
    }, isExpanding ? 200 : 40);
  }

  function setRightSidebarHidden(hidden, animate = true) {
    setRightSidebarStage(hidden ? 3 : 2, animate);
  }

  // v0.13.4: 검색 기반 Auto-Peek 억제 기록
  // 수동 모드에서 검색 스니펫으로 인스펙터가 임시로 펼쳐진 상태(peek)에서 사용자가
  // 직접 접으면, 같은 검색어 세션 동안 다시 강제로 펼치지 않는다.
  // 검색어가 바뀌면 fulltext_inspector.js 의 onSearchResultsUpdated() 가 이 값을 해제한다.
  function markRightSidebarUserClosedDuringSearch() {
    const FI = window.FulltextInspector;
    if (!FI || typeof FI.isContextActive !== 'function' || !FI.isContextActive()) return;
    if (typeof FI.keepsInspectorOpen !== 'function' || !FI.keepsInspectorOpen()) return;
    const q = (state.searchQuery || '').trim();
    if (!q) return;
    state.searchPeekSuppressedQuery = q;
  }
  window.markRightSidebarUserClosedDuringSearch = markRightSidebarUserClosedDuringSearch;

  window.setRightSidebarStage = setRightSidebarStage;
  window.setRightSidebarHidden = setRightSidebarHidden;

  // 부팅 시 넓은 창에서는 확장(1단계), 좁은 창(<= 1080px)에서는 미니(2단계)로 시작해 인스펙터 오버레이가 자동으로 뜨지 않게 한다
  const isNarrowAtRightBoot = window.innerWidth <= 1080;
  setRightSidebarStage(isNarrowAtRightBoot ? 2 : 1, false, !isNarrowAtRightBoot);

  function collapseRightInspectorFromHeader() {
    state.isRightSidebarAutoPeeking = false;
    state.prevRightSidebarStageBeforeAutoPeek = null;
    if (state.rightSidebarStage === 1) {
      markRightSidebarUserClosedDuringSearch();
      setRightSidebarStage(2);
    }
  }
  window.collapseRightInspectorFromHeader = collapseRightInspectorFromHeader;

  if (dom.btnRightRailClose) {
    dom.btnRightRailClose.addEventListener('click', (e) => {
      e.preventDefault();
      state.isRightSidebarAutoPeeking = false;
      state.prevRightSidebarStageBeforeAutoPeek = null;
      // 안 3: 우측 레일 바닥 1버튼은 확장(1) ↔ 미니(2) 단순 토글 (완전 숨김은 사이드바 설정에서 제어)
      if (state.rightSidebarStage === 1) {
        markRightSidebarUserClosedDuringSearch();
        setRightSidebarStage(2);
      } else {
        setRightSidebarStage(1);
      }
    });
  }

  const handleRightSidebarExpandClick = (e) => {
    e.preventDefault();
    state.isRightSidebarAutoPeeking = false;
    state.prevRightSidebarStageBeforeAutoPeek = null;
    if (state.rightSidebarStage === 1) {
      markRightSidebarUserClosedDuringSearch();
      setRightSidebarStage(2);
    } else {
      setRightSidebarStage(1);
    }
  };
  if (dom.btnRightRailExpand) dom.btnRightRailExpand.addEventListener('click', handleRightSidebarExpandClick);
  if (dom.btnRightSidebarExpand) dom.btnRightSidebarExpand.addEventListener('click', handleRightSidebarExpandClick);

  const btnRightCollapseToMini = document.getElementById('btnRightSidebarCollapseToMini');
  if (btnRightCollapseToMini) {
    btnRightCollapseToMini.addEventListener('click', (e) => {
      e.preventDefault();
      state.isRightSidebarAutoPeeking = false;
      state.prevRightSidebarStageBeforeAutoPeek = null;
      markRightSidebarUserClosedDuringSearch();
      setRightSidebarStage(2);
    });
  }

  if (dom.btnSidebarRightRestore) {
    dom.btnSidebarRightRestore.addEventListener('click', (e) => {
      e.preventDefault();
      state.isRightSidebarAutoPeeking = false;
      state.prevRightSidebarStageBeforeAutoPeek = null;
      markRightSidebarUserClosedDuringSearch();
      setRightSidebarStage(2);
    });
  }

  if (dom.btnTabBarRightSidebarOpen) {
    dom.btnTabBarRightSidebarOpen.addEventListener('click', (e) => {
      e.preventDefault();
      state.isRightSidebarAutoPeeking = false;
      state.prevRightSidebarStageBeforeAutoPeek = null;
      markRightSidebarUserClosedDuringSearch();
      // 완전 숨김(Stage 3)에서 우측 미니 레일(2) 복원
      setRightSidebarStage(2);
    });
  }

  // Right rail search trigger is managed in search_filter.js with full open/close & capsule focus support

  const handleAddFileClick = (e) => {
    e.preventDefault();
    if (e.currentTarget?.disabled || state.currentView === 'reader') return;
    if (dom.uploadTriggerBtn) {
      dom.uploadTriggerBtn.click();
    } else if (dom.fileUploadInput) {
      dom.fileUploadInput.click();
    }
  };
  if (dom.btnRightRailAddFile) dom.btnRightRailAddFile.addEventListener('click', handleAddFileClick);
  if (dom.btnRightFullAddFile) dom.btnRightFullAddFile.addEventListener('click', handleAddFileClick);

  const handleRescanClick = (e) => {
    e.preventDefault();
    if (e.currentTarget?.disabled || state.currentView === 'reader') return;
    handleRescan();
  };
  if (dom.btnRightRailRescan) dom.btnRightRailRescan.addEventListener('click', handleRescanClick);
  if (dom.btnRightFullRescan) dom.btnRightFullRescan.addEventListener('click', handleRescanClick);

  /* ==========================================================================
     Right Sidebar Inspector (Stage 1 서가 인스펙터 - 상세 페이지 좌컬럼 계승)
     ========================================================================== */
  // inspectorReqSeq 선언은 이 함수 맨 앞으로 옮겼다 (v0.10.20)

  function generateInspectorHtml(paper) {
    if (!paper) return '';

    const metaSpec = typeof getActiveMetaHighlightSpec === 'function' ? getActiveMetaHighlightSpec() : null;
    const hlField = (text, fieldName) => {
      if (!text) return '';
      if (metaSpec && metaSpec.active && typeof getMetaHighlightTerms === 'function' && typeof highlightMetaTextHtml === 'function') {
        const terms = getMetaHighlightTerms(metaSpec, fieldName);
        if (terms.length) return highlightMetaTextHtml(text, terms).html;
      }
      return escapeHtml(text);
    };

    // 1. Title & Subtitle
    const rawInspectorTitle = paper.title || paper.filename || '제목 없음';
    const title = hlField(rawInspectorTitle, paper.title ? 'title' : 'filename');
    const subtitleHtml = (paper.subtitle && paper.subtitle.trim())
      ? `<div class="detail-subtitle inspector-subtitle">${hlField(paper.subtitle.trim(), 'subtitle')}</div>`
      : '';

    // 2. Biblio Meta Line
    const isUnknownAuthor = (v) => (typeof isUnknownAuthorValue === 'function'
      ? isUnknownAuthorValue(v)
      : (!v || !String(v).trim() || String(v).trim().toLowerCase() === 'unknown' || String(v).trim() === '저자 미상' || String(v).trim() === '(저자 미상)'));
    const authorList = typeof splitAuthors === 'function'
      ? splitAuthors(paper.authors)
      : (!isUnknownAuthor(paper.authors) ? paper.authors.trim().split(',').map(a => a.trim()).filter(a => !isUnknownAuthor(a)) : []);
    let authorHtml = '';
    let hasAuthors = false;
    if (authorList.length > 0) {
      hasAuthors = true;
      authorHtml = `<div class="author-links">` + authorList.map((a, idx) => {
        return `${idx > 0 ? ', ' : ''}<span class="author-link" data-author="${escapeHtml(a)}" data-tooltip="'author:${escapeHtml(a)}'(으)로 검색">${hlField(a, 'authors')}</span>`;
      }).join('') + `</div>`;
    }
    if (!hasAuthors) {
      authorHtml = `<span class="author-links"><span class="author-link">(저자 미상)</span></span>`;
    }

    let inspectorExtra = {};
    if (paper.extra_meta) {
      if (typeof paper.extra_meta === 'object') {
        inspectorExtra = paper.extra_meta;
      } else {
        try { inspectorExtra = JSON.parse(paper.extra_meta) || {}; } catch (_) { inspectorExtra = {}; }
      }
    }
    const rawInspectorDtype = String(paper.doc_type || '').trim().toLowerCase();
    const isInspectorBookLike = (rawInspectorDtype === 'book' || rawInspectorDtype === 'monograph' || rawInspectorDtype === 'book_chapter');
    const inspectorTranslator = String(paper.translator || inspectorExtra.translator || '').trim();
    const translatorInlineHtml = inspectorTranslator
      ? `<span class="biblio-translator">(${escapeHtml(inspectorTranslator)} 역)</span>`
      : '';
    const inspectorCity = String(paper.publish_city || inspectorExtra.publish_city || '').trim();

    const isUnknownYear = (v) => {
      const s = v !== null && v !== undefined ? String(v).trim() : '';
      return !s || s.toLowerCase() === 'unknown' || s === '미상' || s === '연도 미상' || s === '(연도 미상)';
    };
    const validYear = !isUnknownYear(paper.year) ? String(paper.year).trim() : '';
    const rawDateStr = formatBiblioYear(validYear, paper.month);
    const dateStr = rawDateStr || '(연도 미상)';
    const yearHtml = validYear
      ? `<span class="biblio-year" data-year="${escapeHtml(validYear)}" data-tooltip="'year:${escapeHtml(validYear)}'(으)로 검색">${hlField(dateStr, 'year')}</span>`
      : `<span class="biblio-year">${escapeHtml(dateStr)}</span>`;

    const journalName = isInspectorBookLike
      ? String(paper.journal || '').trim()
      : (paper.journal || paper.tags || '').trim();
    const cleanVol = cleanJournalNumber(paper.volume);
    const cleanIssue = cleanJournalNumber(paper.issue);
    let volPart = '';
    if (cleanVol && cleanIssue) {
      volPart = (cleanVol === cleanIssue && parseInt(cleanVol, 10) >= 7) ? cleanVol : `${cleanVol}-${cleanIssue}`;
    } else if (cleanVol) {
      volPart = cleanVol;
    } else if (cleanIssue) {
      volPart = cleanIssue;
    }

    let journalVolHtml = '';
    const hasJournalOrVol = Boolean(journalName || volPart);
    if (hasJournalOrVol) {
      const jNameHtml = journalName
        ? `<span class="biblio-clickable biblio-journal-name" data-journal="${escapeHtml(journalName)}" data-tooltip="'journal:${escapeHtml(journalName)}'(으)로 검색">${hlField(journalName, 'journal_name')}</span>`
        : (!volPart ? `<span class="biblio-clickable biblio-journal-name">-</span>` : '');
      const vPartHtml = volPart
        ? `<span class="biblio-clickable biblio-vol-issue" data-journal="${escapeHtml(journalName)}" data-vol="${escapeHtml(volPart)}" data-tooltip="${journalName ? `'journal:${escapeHtml(journalName)} vol:${escapeHtml(volPart)}'(으)로 검색` : `'vol:${escapeHtml(volPart)}'(으)로 검색`}">${hlField(volPart, 'volume')}</span>`
        : '';
      journalVolHtml = `<span class="biblio-journal-vol">${jNameHtml}${vPartHtml ? ' ' + vPartHtml : ''}</span>`;
    }

    const publisher = (paper.publisher && paper.publisher.trim()) ? paper.publisher.trim() : '';
    const pubDisplayText = (isInspectorBookLike && inspectorCity && publisher)
      ? `${inspectorCity}: ${publisher}`
      : (publisher || (isInspectorBookLike ? inspectorCity : ''));
    const publisherHtml = pubDisplayText
      ? (publisher
        ? `<span class="biblio-publisher" data-publisher="${escapeHtml(publisher)}" data-tooltip="'publisher:${escapeHtml(publisher)}'(으)로 검색">${hlField(pubDisplayText, 'publisher')}</span>`
        : `<span class="biblio-publisher">${escapeHtml(pubDisplayText)}</span>`)
      : '';

    // Sep(•)
    const sep0 = (dateStr || hasJournalOrVol || pubDisplayText) ? `<span class="biblio-sep">•</span>` : '';
    const sep1 = (dateStr && (hasJournalOrVol || pubDisplayText)) ? `<span class="biblio-sep">•</span>` : '';
    const sep2 = (hasJournalOrVol && pubDisplayText) ? `<span class="biblio-sep">•</span>` : '';

    const copyBtnsHtml = `
      <div class="biblio-copy-btn-group">
        <button type="button" class="btn-copy-biblio-icon btn-inspector-copy-biblio" data-tooltip="서지정보 복사" aria-label="서지정보 복사">
          <i data-lucide="copy" width="16" height="16"></i>
        </button>
        <button type="button" class="btn-copy-biblio-hwp btn-inspector-copy-biblio-hwp" data-tooltip="서지정보 (한컴) 복사" aria-label="서지정보 (한컴) 복사" draggable="false">
          <img src="/static/img/hwp_icon.svg" width="32" height="32" alt="HWP" aria-hidden="true" draggable="false" style="display: block;">
        </button>
      </div>
    `;

    // 3. Notes
    const hasNotes = Boolean(paper.notes && paper.notes.trim());
    const notesContentHtml = hasNotes
      ? (typeof renderNotesMarkdownToHtml === 'function'
        ? renderNotesMarkdownToHtml(paper.notes)
        : escapeHtml(paper.notes))
      : '';

    // 4. Connected Resources
    const attachments = paper.attachments || (paper.attachment ? [paper.attachment] : []);
    let webLinks = paper.web_links || [];
    if (!webLinks.length && (paper.link_url || paper.google_doc_url)) {
      const single = (paper.link_url || paper.google_doc_url).trim();
      if (single) {
        webLinks = [{ id: 1, url: single, title: '외부 웹 링크' }];
      }
    }
    const hasConnectedResources = attachments.length > 0 || webLinks.length > 0;
    let resourcesHtml = '';
    if (hasConnectedResources) {
      attachments.forEach(att => {
        const ext = (att.file_ext || '').toLowerCase().replace(/[^a-z0-9]/g, '');
        const sizeStr = typeof formatFileSize === 'function' ? formatFileSize(att.file_size) : '';
        const rawAttDlUrl = `/api/papers/${paper.id}/attachments/${att.id}/download`;
        const attDlUrl = (typeof PaperdanaCore !== 'undefined' && typeof PaperdanaCore.withLibParam === 'function')
          ? PaperdanaCore.withLibParam(rawAttDlUrl)
          : rawAttDlUrl;
        resourcesHtml += `
          <div class="attachment-card" data-att-id="${att.id}">
            <div class="attachment-info-col">
              <span class="attachment-ext-badge ext-${ext}">${ext ? ext.toUpperCase() : 'DOC'}</span>
              <div class="attachment-text-wrap">
                <span class="attachment-filename">${escapeHtml(att.original_name || att.filename)}</span>
                ${sizeStr ? `<span class="attachment-meta">${sizeStr}</span>` : ''}
              </div>
            </div>
            <div class="attachment-actions">
              <button type="button" class="btn-attachment-action btn-attachment-open" data-action="open-attachment" data-att-id="${att.id}" data-tooltip="열기" aria-label="열기">
                <i data-lucide="book-open" width="14" height="14"></i>
              </button>
              <a href="${escapeHtml(attDlUrl)}" download="${escapeHtml(att.original_name || att.filename)}" class="btn-attachment-action btn-attachment-download" data-tooltip="다운로드" aria-label="다운로드">
                <i data-lucide="download" width="14" height="14"></i>
              </a>
            </div>
          </div>
        `;
      });
      webLinks.forEach(link => {
        const safeHref = safeExternalHref(link.url);
        resourcesHtml += `
          <div class="weblink-card" data-link-id="${link.id}">
            <div class="weblink-info-col">
              <span class="weblink-ext-badge">LINK</span>
              <div class="weblink-text-wrap">
                <a href="${safeHref}" target="_blank" rel="noopener noreferrer" class="weblink-title-link">${escapeHtml(link.title || link.url)}</a>
                <span class="weblink-url-sub">${escapeHtml(link.url)}</span>
              </div>
            </div>
            <div class="weblink-actions">
              <a href="${safeHref}" target="_blank" rel="noopener noreferrer" class="btn-attachment-action btn-attachment-open" data-tooltip="새 탭 열기" aria-label="새 탭 열기">
                <i data-lucide="external-link" width="14" height="14"></i>
              </a>
            </div>
          </div>
        `;
      });
    }

    // 5. Abstract
    const abstractText = (paper.abstract && paper.abstract.trim()) ? paper.abstract.trim() : '';
    const abstractHtml = abstractText ? hlField(abstractText, 'abstract') : '';

    // 6. Keywords
    const rawKeywords = paper.keywords || '';
    const kwList = rawKeywords ? rawKeywords.split(',').map(k => k.trim()).filter(Boolean) : [];
    let keywordsHtml = '';
    if (kwList.length > 0) {
      keywordsHtml = kwList.map(kw => `<span class="keyword-chip" data-keyword="${escapeHtml(kw)}" data-tooltip="'${escapeHtml(kw)}'(으)로 검색">${hlField(kw, 'keywords')}</span>`).join('');
    }

    const collectionsHtml = inspectorCollectionsHtml(paper);
    const hasCollections = Boolean(collectionsHtml);
    const hasKeywords = kwList.length > 0;
    const isDetailLoaded = (paper.notes !== undefined);
    const hasAnyExtraSection = hasCollections || hasNotes || hasConnectedResources || Boolean(abstractText) || hasKeywords;
    const emptyInspectorSummaryHtml = (!hasAnyExtraSection && isDetailLoaded)
      ? `<p class="inspector-empty-summary">논문 초록이나 작성된 간단 메모가 없음</p>`
      : '';

    return `
      <div class="sidebar-right-inspector">
        <!-- (1) Head Zone (Title + Subtitle + Biblio Meta Bar) -->
        <div class="detail-head-zone inspector-head-zone">
          <div class="detail-header-block inspector-head-block">
            <h1 class="detail-title inspector-title">${title}</h1>
            ${subtitleHtml}
          </div>

          <div class="detail-biblio-bar inspector-biblio-bar">
            <div class="biblio-meta-line">
              ${authorHtml}
              ${translatorInlineHtml}
              ${sep0}
              ${yearHtml}
              ${sep1}
              ${journalVolHtml}
              ${sep2}
              ${publisherHtml}
              ${copyBtnsHtml}
            </div>
          </div>
          ${collectionsHtml}
        </div>

        ${emptyInspectorSummaryHtml}

        <!-- (2) Notes (only if exists) -->
        ${hasNotes ? `
        <div class="detail-section-block inspector-section-block">
          <div class="detail-section-header">
            <div class="detail-section-title-wrap">
              <i data-lucide="notepad-text" class="section-lucide-icon" width="16" height="16"></i>
              <h3 class="detail-section-title">간단 메모</h3>
            </div>
          </div>
          <div class="notes-rendered markdown-body inspector-notes-rendered">
            ${notesContentHtml}
          </div>
        </div>
        ` : ''}

        <!-- (4) Connected Resources (only if exists) -->
        ${hasConnectedResources ? `
        <div class="detail-section-block inspector-section-block">
          <div class="detail-section-header">
            <div class="detail-section-title-wrap">
              <i data-lucide="paperclip" class="section-lucide-icon" width="16" height="16"></i>
              <h3 class="detail-section-title">연결 문서</h3>
            </div>
          </div>
          <div class="connected-resources-list">
            ${resourcesHtml}
          </div>
        </div>
        ` : ''}

        <!-- (5) Abstract (only if exists) -->
        ${abstractText ? `
        <div class="detail-section-block inspector-section-block">
          <div class="detail-section-header">
            <div class="detail-section-title-wrap">
              <i data-lucide="summary" class="section-lucide-icon" width="16" height="16"></i>
              <h3 class="detail-section-title">초록</h3>
            </div>
          </div>
          <div class="detail-abstract-content inspector-abstract-content">
            <p>${abstractHtml}</p>
          </div>
        </div>
        ` : ''}

        <!-- (6) Keywords (only if exists) -->
        ${hasKeywords ? `
        <div class="detail-section-block inspector-section-block">
          <div class="detail-section-header">
            <div class="detail-section-title-wrap">
              <i data-lucide="key-round" class="section-lucide-icon" width="16" height="16"></i>
              <h3 class="detail-section-title">키워드</h3>
            </div>
          </div>
          <div class="keywords-chips inspector-keywords-chips">
            ${keywordsHtml}
          </div>
        </div>
        ` : ''}
      </div>
    `;
  }

  /**
   * 인스펙터 서지 줄 아래 '소속 컬렉션' 칩 (v0.10.4). 읽기 전용, 누르면 그 컬렉션으로 서가 이동.
   */
  function inspectorCollectionsHtml(paper) {
    if (!Array.isArray(paper.collections) || !paper.collections.length) {
      return '';
    }
    // v0.10.7: 상세 페이지 배지와 같은 모양·마우스 올림(clickable-badge), '지금 연 컬렉션' 파란 테두리는 없앴다
    const chips = paper.collections.map(col => {
      const iconHtml = typeof renderCollectionIconHtml === 'function' ? renderCollectionIconHtml(col.icon, 12) : '';
      return `<button type="button" class="collection-badge clickable-badge inspector-col-chip" data-inspector-col="${col.id}">
        <span class="badge-icon">${iconHtml}</span><span class="badge-name">${escapeHtml(col.name)}</span>
      </button>`;
    }).join('');
    return `<div class="inspector-collections">${chips}</div>`;
  }

  function attachInspectorEventListeners(container, paper) {
    if (!container || !paper) return;

    // 소속 컬렉션 칩: 그 컬렉션으로 서가 이동 (v0.10.4)
    container.querySelectorAll('[data-inspector-col]').forEach(chip => {
      chip.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        const colId = Number(chip.dataset.inspectorCol);
        if (colId && typeof selectCollection === 'function') selectCollection(colId, true);
      });
    });

    // Biblio copy buttons
    const btnCopy = container.querySelector('.btn-inspector-copy-biblio');
    if (btnCopy) {
      btnCopy.addEventListener('click', (e) => {
        e.stopPropagation();
        if (typeof copySelectedPapersBiblio === 'function') copySelectedPapersBiblio(false);
      });
    }
    const btnCopyHwp = container.querySelector('.btn-inspector-copy-biblio-hwp');
    if (btnCopyHwp) {
      btnCopyHwp.addEventListener('click', (e) => {
        e.stopPropagation();
        if (typeof copySelectedPapersBiblio === 'function') copySelectedPapersBiblio(true);
      });
    }

    // Author search links
    container.querySelectorAll('.author-link[data-author]').forEach(el => {
      el.addEventListener('click', (e) => {
        e.stopPropagation();
        const author = el.getAttribute('data-author');
        if (author && typeof filterByAuthor === 'function') filterByAuthor(author);
      });
    });

    // Year search link
    const yearEl = container.querySelector('.biblio-year[data-year]');
    if (yearEl) {
      yearEl.addEventListener('click', (e) => {
        e.stopPropagation();
        const year = yearEl.getAttribute('data-year');
        if (year && typeof filterByYear === 'function') filterByYear(year);
      });
    }

    // Journal search link
    container.querySelectorAll('.biblio-journal-name[data-journal]').forEach(el => {
      el.addEventListener('click', (e) => {
        e.stopPropagation();
        const j = el.getAttribute('data-journal');
        if (j && typeof filterByJournal === 'function') filterByJournal(j);
      });
    });

    // Journal Vol/Issue search link
    container.querySelectorAll('.biblio-vol-issue[data-vol]').forEach(el => {
      el.addEventListener('click', (e) => {
        e.stopPropagation();
        const j = el.getAttribute('data-journal') || '';
        const v = el.getAttribute('data-vol') || '';
        if (typeof filterByJournalAndVol === 'function') filterByJournalAndVol(j, v);
      });
    });

    // Publisher search link
    const pubEl = container.querySelector('.biblio-publisher[data-publisher]');
    if (pubEl) {
      pubEl.addEventListener('click', (e) => {
        e.stopPropagation();
        const p = pubEl.getAttribute('data-publisher');
        if (p && typeof filterByPublisher === 'function') filterByPublisher(p);
      });
    }

    // Keyword chips search link
    container.querySelectorAll('.keyword-chip[data-keyword]').forEach(el => {
      el.addEventListener('click', (e) => {
        e.stopPropagation();
        const kw = el.getAttribute('data-keyword');
        if (kw && typeof filterBySubjectKeyword === 'function') filterBySubjectKeyword(kw);
      });
    });

    // Connected Resources open button
    container.querySelectorAll('[data-action="open-attachment"]').forEach(btn => {
      btn.addEventListener('click', async (e) => {
        e.stopPropagation();
        const attId = Number(btn.getAttribute('data-att-id'));
        if (attId) {
          if (typeof handleOpenAttachmentById === 'function') {
            handleOpenAttachmentById(attId, paper);
          } else {
            const attViewUrl = `/api/papers/${paper.id}/attachments/${attId}/view`;
            window.open(window.PaperdanaCore?.withLibParam ? window.PaperdanaCore.withLibParam(attViewUrl) : attViewUrl, '_blank');
          }
        }
      });
    });

    if (typeof renderLucideIcons === 'function') {
      renderLucideIcons(container);
    }
  }

  function inspectorCollapseNavHtml() {
    return `<div class="addon-header-nav"><button type="button" class="addon-header-icon-btn is-close" data-inspector-collapse="1" data-tooltip="인스펙터 접기" data-tooltip-pos="bottom" aria-label="인스펙터 접기">${lucideIcon('x', 'width="15" height="15"')}</button></div>`;
  }

  function bindInspectorHeaderCollapseOnce(el) {
    if (!el || el.dataset.collapseBound === '1') return;
    el.dataset.collapseBound = '1';
    el.addEventListener('click', (e) => {
      const btn = e.target && e.target.closest ? e.target.closest('[data-inspector-collapse]') : null;
      if (!btn) return;
      e.preventDefault();
      e.stopPropagation();
      collapseRightInspectorFromHeader();
      btn.blur();
    });
  }

  function ensureInspectorHeaderCloseBtn(targetEl = null) {
    const el = targetEl || document.getElementById('sidebarRightHeaderTitle');
    if (!el) return;
    bindInspectorHeaderCollapseOnce(el);
    if (el.querySelector('.addon-header-nav, .ssp-header-back, [data-inspector-collapse], [data-addon-back]')) {
      return;
    }
    el.insertAdjacentHTML('afterbegin', inspectorCollapseNavHtml());
  }
  window.ensureInspectorHeaderCloseBtn = ensureInspectorHeaderCloseBtn;

  function renderInspectorHeaderNav(targetEl = null) {
    const el = targetEl || document.getElementById('sidebarRightHeaderTitle');
    if (!el) return;
    bindInspectorHeaderCollapseOnce(el);
    if (window.Addons && window.Addons.overlayOpen()) {
      return;
    }
    if (state.currentView !== 'library') {
      el.innerHTML = inspectorCollapseNavHtml();
      el.removeAttribute('data-tooltip');
      return;
    }
    const pos = typeof window.getShelfPaperPosition === 'function'
      ? window.getShelfPaperPosition()
      : { index: 0, total: Array.isArray(state.papers) ? state.papers.length : 0 };
    const total = pos.total || 0;
    const idx = pos.index || 0;
    const counterText = `${idx} / ${total}`;
    const prevDisabled = (total === 0 || (idx > 0 && idx <= 1)) ? 'disabled' : '';
    const nextDisabled = (total === 0 || (idx > 0 && idx >= total)) ? 'disabled' : '';
    el.removeAttribute('data-tooltip');
    el.innerHTML = `
      <div class="addon-header-nav">
        <button type="button" class="addon-header-icon-btn is-close" id="btnInspectorHeaderClose" data-inspector-collapse="1" data-tooltip="인스펙터 접기" data-tooltip-pos="bottom" aria-label="인스펙터 접기">
          ${lucideIcon('x', 'width="15" height="15"')}
        </button>
      </div>
      <div class="inspector-header-nav">
        <button type="button" class="btn-inspector-nav" id="btnInspectorPrevPaper" aria-label="이전 논문" ${prevDisabled}>
          ${lucideIcon('chevron-left', 'width="15" height="15"')}
        </button>
        <span class="inspector-header-counter">${counterText}</span>
        <button type="button" class="btn-inspector-nav" id="btnInspectorNextPaper" aria-label="다음 논문" ${nextDisabled}>
          ${lucideIcon('chevron-right', 'width="15" height="15"')}
        </button>
      </div>
    `;
    const btnClose = el.querySelector('#btnInspectorHeaderClose');
    const btnPrev = el.querySelector('#btnInspectorPrevPaper');
    const btnNext = el.querySelector('#btnInspectorNextPaper');
    if (btnClose) {
      btnClose.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        collapseRightInspectorFromHeader();
        btnClose.blur();
      });
    }
    if (btnPrev) {
      btnPrev.addEventListener('click', () => {
        if (typeof window.navigateShelfPaper === 'function') window.navigateShelfPaper(-1);
        btnPrev.blur();
      });
    }
    if (btnNext) {
      btnNext.addEventListener('click', () => {
        if (typeof window.navigateShelfPaper === 'function') window.navigateShelfPaper(1);
        btnNext.blur();
      });
    }
  }
  window.renderInspectorHeaderNav = renderInspectorHeaderNav;

  function renderInspectorFooter(singlePaper = null) {
    const slot = document.getElementById('inspectorFooterSlot');
    const footer = document.getElementById('sidebarRightFooter');
    if (!slot || !footer) return;

    if (state.currentView !== 'settings' && window.SettingsSidePanel && typeof window.SettingsSidePanel.isOpen === 'function' && window.SettingsSidePanel.isOpen()) {
      window.SettingsSidePanel.onLeaveSettings();
    }

    const isBusyByOther = footer.classList.contains('is-ssp-editing')
      || !!footer.querySelector('[data-addon-footer]')
      || state.currentView === 'settings'
      || state.currentView === 'addons'
      || (window.Addons && window.Addons.overlayOpen());

    if (isBusyByOther) {
      slot.style.display = 'none';
      slot.innerHTML = '';
      return;
    }

    const isDetail = state.currentView === 'detail';
    const targetPaper = isDetail ? (state.selectedPaper || singlePaper) : singlePaper;
    const hasPaper = !!(targetPaper && targetPaper.id);

    let leftHtml = '';
    const dblAction = (typeof window.getShelfDblclickAction === 'function')
      ? window.getShelfDblclickAction()
      : 'read';
    const preferReadInInspector = (dblAction === 'read')
      && hasPaper
      && !targetPaper.is_missing
      && !targetPaper.is_deleted;
    if (hasPaper && !isDetail) {
      if (preferReadInInspector) {
        leftHtml = `
          <button type="button" class="btn btn-secondary inspector-footer-btn" id="btnInspectorFooterRead">바로 읽기</button>
        `;
      } else {
        leftHtml = `
          <button type="button" class="btn btn-secondary inspector-footer-btn" id="btnInspectorFooterDetail">상세 보기</button>
        `;
      }
    }

    slot.style.display = '';
    slot.innerHTML = `
      <div class="inspector-footer-left">${leftHtml}</div>
      <button type="button" class="btn btn-secondary inspector-footer-btn" id="btnInspectorFooterClose">
        <span>닫기</span>
      </button>
    `;

    const btnRead = slot.querySelector('#btnInspectorFooterRead');
    if (btnRead && targetPaper) {
      btnRead.addEventListener('click', async () => {
        btnRead.blur();
        let fullPaper = targetPaper;
        if (typeof ensureFullPaperLoaded === 'function') {
          fullPaper = await ensureFullPaperLoaded(targetPaper);
        }
        if (typeof openReaderModal === 'function') {
          openReaderModal(fullPaper);
        }
      });
    }

    const btnDetail = slot.querySelector('#btnInspectorFooterDetail');
    if (btnDetail && targetPaper) {
      btnDetail.addEventListener('click', () => {
        btnDetail.blur();
        if (typeof openDetailModal === 'function') {
          openDetailModal(targetPaper.id);
        }
      });
    }

    const btnClose = slot.querySelector('#btnInspectorFooterClose');
    if (btnClose) {
      btnClose.addEventListener('click', () => {
        btnClose.blur();
        state.isRightSidebarAutoPeeking = false;
        state.prevRightSidebarStageBeforeAutoPeek = null;
        if (typeof setRightSidebarStage === 'function') {
          setRightSidebarStage(2, true);
        }
      });
    }
  }

  async function renderRightSidebarInspector() {
    const contentEl = dom.sidebarRightContent || document.getElementById('sidebarRightContent');
    const fullInner = document.getElementById('sidebarRightFullInner');
    const readerSlot = document.getElementById('sidebarRightReaderSlot');
    if (!contentEl) return;

    // 추가 기능이 정보 창에 연 패널(작업·설정·설명)이 열려 있으면 어느 화면에서든 그것을 그린다
    if (window.Addons && window.Addons.overlayOpen()) {
      if (fullInner) fullInner.classList.remove('is-reader-notes-mode');
      if (readerSlot) readerSlot.hidden = true;
      renderInspectorFooter(null);
      window.Addons.renderOverlay(contentEl);
      return;
    }
    // 통합 PDF 리더 뷰: 오른쪽 사이드바 전체를 #sidebarRightReaderSlot(#readerNotesPane)에 배정
    if (state.currentView === 'reader') {
      if (fullInner) fullInner.classList.add('is-reader-notes-mode');
      if (readerSlot) readerSlot.hidden = false;
      renderInspectorFooter(null);
      return;
    }
    if (fullInner) fullInner.classList.remove('is-reader-notes-mode');
    if (readerSlot) readerSlot.hidden = true;
    // v0.10.3: 상세 페이지 = '이 PDF 안' 칸 (검색 일치 + PDF 주석). 서가의 문맥 목록이 낡은 채 남지 않는다
    if (state.currentView === 'detail') {
      renderInspectorFooter(state.selectedPaper || null);
      if (window.FulltextInspector) window.FulltextInspector.renderDetail(contentEl);
      return;
    }
    // 설정 화면 (A1, v0.10.11): 정보 창 = 섹션 목차 + 자세히 설정
    if (state.currentView === 'settings' && window.SettingsSidePanel) {
      renderInspectorFooter(null);
      if (window.FulltextInspector) window.FulltextInspector.updateHeaderTitle();
      window.SettingsSidePanel.render(contentEl);
      ensureInspectorHeaderCloseBtn();
      return;
    }
    // 추가 기능 관리 화면 (v0.10.28): 정보 창 = 추가 기능 목록 + 자세히 설정
    if (state.currentView === 'addons' && window.Addons) {
      renderInspectorFooter(null);
      window.Addons.renderInspector(contentEl);
      ensureInspectorHeaderCloseBtn();
      return;
    }
    // 종합 안내 화면: 정보 창 = 현재 안내 탭 섹션 목차
    if (state.currentView === 'help' && window.HelpView) {
      renderInspectorFooter(null);
      window.HelpView.renderInspector(contentEl);
      ensureInspectorHeaderCloseBtn();
      return;
    }
    // 애드온 탭 페이지: 우측 사이드바를 펼치면 해당 애드온의 기본 인스펙터(목록 등)와 연동한다
    if (state.currentView === 'addon_page' && window.Addons && typeof window.Addons.ensurePageInspector === 'function') {
      if (window.Addons.ensurePageInspector()) return;
    }
    // 그 밖의 화면: 논문 정보는 보여 주지 않는다 (서가 문맥이 낡은 채 남지 않게, v0.10.4)
    if (state.currentView !== 'library') {
      renderInspectorFooter(null);
      if (window.FulltextInspector) window.FulltextInspector.updateHeaderTitle();
      ensureInspectorHeaderCloseBtn();
      contentEl.innerHTML = `
        <div class="sidebar-inspector-empty">
          <span class="inspector-empty-text">${state.currentView === 'settings' ? '설정 화면: 인스펙터 내용 없음' : '선택된 항목 없음'}</span>
        </div>`;
      return;
    }

    const count = state.selectedPaperIds ? state.selectedPaperIds.size : 0;
    // v0.10.2: 선택 0건·여러 건으로 바뀔 때도 번호를 올려, 앞서 시작한 단일 선택의 상세 응답이
    // 늦게 도착해 화면을 덮어쓰지 못하게 한다.
    const reqSeq = ++inspectorReqSeq;
    // 261108 PDF 인덱싱 계획 §7.3: '본문도' 검색 중이면 인스펙터가 검색 문맥을 함께 보여준다
    const FI = window.FulltextInspector;
    const searchContext = !!(FI && FI.isContextActive());
    if (FI) {
      FI.bindContainer(contentEl);
      FI.updateHeaderTitle();   // v0.10.1: 머리 띠 가운데 칸 "검색어 · n편" 또는 비검색 시 < 3 / 42 >
    } else {
      renderInspectorHeaderNav();
    }

    // 1. 선택된 항목 없음 (0건) — 검색 문맥이 있으면 문맥 목록
    if (count === 0) {
      renderInspectorFooter(null);
      if (searchContext) {
        FI.renderContextList(contentEl);
        return;
      }
      contentEl.innerHTML = `
        <div class="sidebar-inspector-empty">
          <span class="inspector-empty-text">선택된 항목 없음</span>
        </div>
      `;
      return;
    }

    // 2. 복수 항목 선택됨 (2건 이상)
    if (count > 1) {
      renderInspectorFooter(null);
      contentEl.innerHTML = `
        <div class="sidebar-inspector-empty">
          <span class="inspector-empty-text">복수 항목 선택됨</span>
        </div>
      `;
      if (searchContext) FI.multiSelectNote(contentEl);
      return;
    }

    // 3. 단일 항목 선택 (1건)
    const paperId = Array.from(state.selectedPaperIds)[0];
    const cachedPaper = state.papers?.find(p => p.id === paperId);
    renderInspectorFooter(cachedPaper || null);
    const wantsHits = searchContext && !!(cachedPaper && (cachedPaper.search_hits || cachedPaper.notes_hit));

    // 캐시 데이터가 있으면 즉각 렌더링
    if (cachedPaper) {
      contentEl.innerHTML = generateInspectorHtml(cachedPaper);
      attachInspectorEventListeners(contentEl, cachedPaper);
      const notesEl = contentEl.querySelector('.inspector-notes-rendered');
      if (notesEl && typeof highlightMemoSearchTerms === 'function') {
        highlightMemoSearchTerms(notesEl, getMemoSearchTerms(state.searchQuery));
      }
      if (wantsHits) FI.attachPaperHits(contentEl, paperId);
    } else {
      contentEl.innerHTML = `
        <div class="sidebar-inspector-empty">
          <span class="inspector-empty-text">선택된 항목 없음</span>
        </div>
      `;
    }

    // 서버에서 전체 상세 데이터(전체 메모, 초록, 첨부파일 등) 비동기 로드
    try {
      const res = await fetch(`/api/papers/${paperId}`);
      if (reqSeq !== inspectorReqSeq) return;
      if (res.ok) {
        const fullPaper = await res.json();
        if (reqSeq !== inspectorReqSeq) return;
        // 이미 불러온 '본문 일치' 절은 다시 받지 않고 새 화면으로 옮겨 붙인다
        const hitsSection = contentEl.querySelector('.ft-paper-hits');
        contentEl.innerHTML = generateInspectorHtml(fullPaper);
        attachInspectorEventListeners(contentEl, fullPaper);
        const fullNotesEl = contentEl.querySelector('.inspector-notes-rendered');
        if (fullNotesEl && typeof highlightMemoSearchTerms === 'function') {
          highlightMemoSearchTerms(fullNotesEl, getMemoSearchTerms(state.searchQuery));
        }
        if (hitsSection && FI) FI.placeHitsSection(contentEl, hitsSection);
      }
    } catch (err) {
      console.warn('[Inspector] Failed to fetch full paper data:', err);
    }
  }

  window.renderRightSidebarInspector = renderRightSidebarInspector;
  if (dom.settingsMiniBtn) {
    dom.settingsMiniBtn.addEventListener('click', () => {
      if ((state.currentView === 'reader' || state.currentView === 'addon_page') && window.WorkspaceTabs && typeof window.WorkspaceTabs.ensureNonReaderTabForNavigation === 'function') {
        window.WorkspaceTabs.ensureNonReaderTabForNavigation({ view: 'settings' });
        return;
      }
      if (state.currentView === 'settings') {
        handleExitSettingsView();
      } else {
        openSettingsModal();
      }
    });
  }
  if (dom.btnToggleExpandAllCollections) {
    dom.btnToggleExpandAllCollections.addEventListener('click', (e) => {
      e.stopPropagation();
      if (typeof toggleExpandAllCollections === 'function') {
        toggleExpandAllCollections();
      }
    });
  }
  if (dom.btnToggleSubcollections) {
    dom.btnToggleSubcollections.addEventListener('click', (e) => {
      e.stopPropagation();
      toggleSubcollectionsSetting();
    });
  }
  if (dom.btnMiniToggleExpandAllCollections) {
    dom.btnMiniToggleExpandAllCollections.addEventListener('click', (e) => {
      e.stopPropagation();
      if (typeof toggleExpandAllCollections === 'function') {
        toggleExpandAllCollections();
      }
    });
  }
  if (dom.btnMiniToggleSubcollections) {
    dom.btnMiniToggleSubcollections.addEventListener('click', (e) => {
      e.stopPropagation();
      toggleSubcollectionsSetting();
    });
  }

  // Mini Sidebar Collections Header Hover Popover Capsule
  if (dom.sidebarSectionHeader && dom.colMiniHeaderPopover) {
    let miniPopoverHideTimer = null;
    const showMiniHeaderPopover = () => {
      const isMini = (state.sidebarStage === 2) || (dom.appSidebar && dom.appSidebar.classList.contains('sidebar-mini'));
      if (!isMini) return;
      if (miniPopoverHideTimer) {
        clearTimeout(miniPopoverHideTimer);
        miniPopoverHideTimer = null;
      }
      const headerRect = dom.sidebarSectionHeader.getBoundingClientRect();
      const sidebarRect = dom.appSidebar ? dom.appSidebar.getBoundingClientRect() : headerRect;
      dom.colMiniHeaderPopover.style.top = `${headerRect.top + headerRect.height / 2}px`;
      dom.colMiniHeaderPopover.style.left = `${sidebarRect.right + 6}px`;
      dom.colMiniHeaderPopover.classList.add('visible');
    };
    const scheduleHideMiniHeaderPopover = () => {
      if (miniPopoverHideTimer) clearTimeout(miniPopoverHideTimer);
      miniPopoverHideTimer = setTimeout(() => {
        if (dom.colMiniHeaderPopover) {
          dom.colMiniHeaderPopover.classList.remove('visible');
        }
      }, 130);
    };
    dom.sidebarSectionHeader.addEventListener('mouseenter', showMiniHeaderPopover);
    dom.sidebarSectionHeader.addEventListener('mouseleave', scheduleHideMiniHeaderPopover);
    dom.colMiniHeaderPopover.addEventListener('mouseenter', () => {
      if (miniPopoverHideTimer) {
        clearTimeout(miniPopoverHideTimer);
        miniPopoverHideTimer = null;
      }
    });
    dom.colMiniHeaderPopover.addEventListener('mouseleave', scheduleHideMiniHeaderPopover);
  }

  // 사이드바 백드롭 클릭 시 닫기: 1024px 이하에서 오버레이 드로어(Stage 1)가 열려있을 때 2단계 미니로 자연스럽게 복귀
  if (dom.sidebarBackdrop) {
    dom.sidebarBackdrop.addEventListener('click', () => {
      setSidebarStage(2);
    });
  }

  // ESC 키 입력 시 오버레이 드로어(1024px 이하 Stage 1)가 열려있다면 자연스럽게 2단계 미니로 닫기
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && window.innerWidth <= 1024 && state.sidebarStage === 1) {
      // 모달이 열려있지 않은 상태일 때만 사이드바 닫기
      const hasOpenModal = document.querySelector('.modal-backdrop.active, .modal-backdrop[style*="flex"]');
      if (!hasOpenModal) {
        setSidebarStage(2);
      }
    }
  });

  // 뷰포트 크기 변경 시 백드롭·FAB 동기화 + 넓은 창→좁은 창 경계 통과 시 1회 자동 미니레일 축소
  const NARROW_AUTO_MINI_WIDTH = 1080;
  let wasNarrowViewport = window.innerWidth <= NARROW_AUTO_MINI_WIDTH;
  window.addEventListener('resize', () => {
    const isNowNarrow = window.innerWidth <= NARROW_AUTO_MINI_WIDTH;
    if (!wasNarrowViewport && isNowNarrow) {
      if (Number(state.sidebarStage) === 1) {
        setSidebarStage(2, true, false);
      }
      if (Number(state.leftSidebarStageBeforeReader) === 1) {
        state.leftSidebarStageBeforeReader = 2;
      }
      if (Number(state.rightSidebarStage) === 1) {
        setRightSidebarStage(2, true, false);
      }
    }
    wasNarrowViewport = isNowNarrow;
    updateSidebarBackdrop();
    syncSidebarEdgeFABVisibility();
  });

  // Restore saved sidebar stage (좁은 창 <= 1080px 에서는 확장(1)을 미니(2)로 축소해 오버레이 자동 노출 방지)
  try {
    const savedStage = localStorage.getItem('paperdana_sidebar_stage');
    const resolvedLeft = savedStage
      ? Number(savedStage)
      : (localStorage.getItem('paperdana_sidebar_collapsed') === 'true' ? 2 : 1);
    if (window.innerWidth <= NARROW_AUTO_MINI_WIDTH && resolvedLeft === 1) {
      setSidebarStage(2, false, false);
    } else if (savedStage) {
      setSidebarStage(savedStage, false);
    } else if (localStorage.getItem('paperdana_sidebar_collapsed') === 'true') {
      setSidebarStage(2, false);
    }
  } catch (e) { }

  // 브랜드 로고 = '전체 글로 돌아가기' (v0.10.8: 펼친 로고와 미니 로고 'Pd' 가 같은 함수를 쓴다)
  const goHomeShelf = (e) => {
    if (e) {
      e.preventDefault();
      e.stopPropagation();
    }
    confirmLeaveSettingsIfDirty(() => {
        if (state.currentView !== 'library') {
          switchView('library', true);
        }
        selectCollection(null);
        if (dom.searchInput && dom.searchInput.value) {
          dom.searchInput.value = '';
          state.searchQuery = '';
          if (dom.clearSearchBtn) dom.clearSearchBtn.style.display = 'none';
          (dom.searchInput.closest('.search-bar') || dom.searchInput.closest('.capsule-search-input'))?.classList.remove('has-query');
        }
        if (state.selectedMarkers.size > 0) {
          state.selectedMarkers.clear();
          document.querySelectorAll('.marker-chips-group .marker-chip').forEach(c => c.classList.remove('active'));
          updateMarkerUI();
        }
        updateFilterActiveDot();
        const scrollContainer = getLibraryScrollContainer() || window;
        if (scrollContainer.scrollTo) {
          scrollContainer.scrollTo({ top: 0, behavior: 'smooth' });
        }
        loadPapers();
    });
  };
  if (dom.brandHomeBtn) dom.brandHomeBtn.addEventListener('click', goHomeShelf);

  // Version Badge Click (Full Sidebar): Hidden feature to collapse sidebar to stage 2
  const brandVersionEl = document.getElementById('brandVersion');
  if (brandVersionEl) {
    brandVersionEl.addEventListener('click', (e) => {
      e.stopPropagation();
      e.preventDefault();
      setSidebarStage(2);
    });
  }

  // Brand Mini Logo ('Pd') Click (Mini Sidebar): v0.10.8 부터 펼친 로고와 같은 '전체 글로 돌아가기'
  // (전에는 사이드바 펼치기 숨은 기능이었다. 펼치기는 미니 사이드바 펼치기 버튼·설정에서)
  if (dom.brandMiniHomeBtn) dom.brandMiniHomeBtn.addEventListener('click', goHomeShelf);

  // Search & Filter FAB Capsule toggle handled by search_filter.js

  // Sidebar Nav: All Papers + Recent Read
  if (dom.navAllPapers) {
    dom.navAllPapers.addEventListener('click', (e) => {
      if (e.target && e.target.closest && e.target.closest('#btnSidebarRecentRead')) return;
      if ((e.ctrlKey || e.metaKey) && window.WorkspaceTabs && typeof window.WorkspaceTabs.openNewTab === 'function') {
        e.preventDefault();
        window.WorkspaceTabs.openNewTab({ view: 'library', library: { activeCollectionId: null, onlyRecentRead: false } });
        return;
      }
      selectCollection(null);
    });
    dom.navAllPapers.addEventListener('keydown', (e) => {
      if (e.target !== dom.navAllPapers) return;
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        selectCollection(null);
      }
    });
    dom.navAllPapers.addEventListener('auxclick', (e) => {
      if (e.button !== 1) return;
      if (e.target && e.target.closest && e.target.closest('#btnSidebarRecentRead')) return;
      e.preventDefault();
      if (window.WorkspaceTabs && typeof window.WorkspaceTabs.openNewTab === 'function') {
        window.WorkspaceTabs.openNewTab({ view: 'library', library: { activeCollectionId: null, onlyRecentRead: false } });
      }
    });
  }

  const handleRecentReadTrigger = (e) => {
    e.stopPropagation();
    if ((e.ctrlKey || e.metaKey) && window.WorkspaceTabs && typeof window.WorkspaceTabs.openNewTab === 'function') {
      e.preventDefault();
      window.WorkspaceTabs.openNewTab({ view: 'library', library: { activeCollectionId: null, onlyRecentRead: true } });
      return;
    }
    if (state.activeCollectionId === null && state.onlyRecentRead) {
      selectCollection(null);
    } else {
      selectRecentRead(true);
    }
  };

  if (dom.btnSidebarRecentRead) {
    dom.btnSidebarRecentRead.addEventListener('click', handleRecentReadTrigger);
    dom.btnSidebarRecentRead.addEventListener('auxclick', (e) => {
      if (e.button !== 1) return;
      e.stopPropagation();
      e.preventDefault();
      if (window.WorkspaceTabs && typeof window.WorkspaceTabs.openNewTab === 'function') {
        window.WorkspaceTabs.openNewTab({ view: 'library', library: { activeCollectionId: null, onlyRecentRead: true } });
      }
    });
  }

  if (dom.btnShelfRecentRead) {
    dom.btnShelfRecentRead.addEventListener('click', handleRecentReadTrigger);
    dom.btnShelfRecentRead.addEventListener('auxclick', (e) => {
      if (e.button !== 1) return;
      e.stopPropagation();
      e.preventDefault();
      if (window.WorkspaceTabs && typeof window.WorkspaceTabs.openNewTab === 'function') {
        window.WorkspaceTabs.openNewTab({ view: 'library', library: { activeCollectionId: null, onlyRecentRead: true } });
      }
    });
  }

  if (dom.shelfTitleWrap) {
    dom.shelfTitleWrap.addEventListener('click', (e) => {
      if (state.activeCollectionId !== null || !state.onlyRecentRead) return;
      if ((e.ctrlKey || e.metaKey) && window.WorkspaceTabs && typeof window.WorkspaceTabs.openNewTab === 'function') {
        e.preventDefault();
        window.WorkspaceTabs.openNewTab({ view: 'library', library: { activeCollectionId: null, onlyRecentRead: false } });
        return;
      }
      selectCollection(null);
    });
  }

  // Sidebar Nav: Uncategorized Papers (Drag & Drop: Plan 1 - Remove all collections with undo)
  if (dom.navUncategorized) {
    let uncategorizedTipEl = null;
    const showUncategorizedTip = () => {
      if (!uncategorizedTipEl) {
        uncategorizedTipEl = document.createElement('div');
        uncategorizedTipEl.className = 'nav-uncategorized-drop-tip';
        uncategorizedTipEl.textContent = '소속 컬렉션 일괄 해제';
        document.body.appendChild(uncategorizedTipEl);
      }
      const rect = dom.navUncategorized.getBoundingClientRect();
      uncategorizedTipEl.style.top = `${rect.top + rect.height / 2}px`;
      uncategorizedTipEl.style.left = `${rect.right + 10}px`;
      uncategorizedTipEl.classList.add('visible');
    };
    const hideUncategorizedTip = () => {
      if (uncategorizedTipEl) uncategorizedTipEl.classList.remove('visible');
    };

    dom.navUncategorized.addEventListener('click', (e) => {
      if ((e.ctrlKey || e.metaKey) && window.WorkspaceTabs && typeof window.WorkspaceTabs.openNewTab === 'function') {
        e.preventDefault();
        window.WorkspaceTabs.openNewTab({ view: 'library', library: { activeCollectionId: -1 } });
        return;
      }
      selectCollection(-1);
    });
    dom.navUncategorized.addEventListener('auxclick', (e) => {
      if (e.button !== 1) return;
      e.preventDefault();
      if (window.WorkspaceTabs && typeof window.WorkspaceTabs.openNewTab === 'function') {
        window.WorkspaceTabs.openNewTab({ view: 'library', library: { activeCollectionId: -1 } });
      }
    });

    dom.navUncategorized.addEventListener('dragover', (e) => {
      if (typeof PaperdanaCore !== 'undefined' && typeof PaperdanaCore.hasCapability === 'function' && !PaperdanaCore.hasCapability('edit_biblio')) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = 'copy';
      dom.navUncategorized.classList.add('drag-over-warning');
      showUncategorizedTip();
    });

    dom.navUncategorized.addEventListener('dragleave', () => {
      dom.navUncategorized.classList.remove('drag-over-warning');
      hideUncategorizedTip();
    });

    dom.navUncategorized.addEventListener('drop', async (e) => {
      if (typeof PaperdanaCore !== 'undefined' && typeof PaperdanaCore.hasCapability === 'function' && !PaperdanaCore.hasCapability('edit_biblio')) return;
      e.preventDefault();
      dom.navUncategorized.classList.remove('drag-over-warning');
      hideUncategorizedTip();
      const rawData = e.dataTransfer.getData('text/plain');
      if (!rawData) return;
      let isBulk = false;
      let paperIds = [];
      try {
        const parsed = JSON.parse(rawData);
        if (parsed && parsed.type === 'bulk-papers' && Array.isArray(parsed.ids)) {
          isBulk = true;
          paperIds = parsed.ids;
        }
      } catch (err) { }

      if (isBulk) {
        await handleBulkDropToUncategorized(paperIds);
      } else {
        await handleDropToUncategorized(Number(rawData));
      }
    });
  }

  // Sidebar Add Collection Button
  const btnStaticAddCol = dom.btnOpenAddCollection || document.getElementById('btnOpenAddCollection');
  if (btnStaticAddCol) {
    btnStaticAddCol.addEventListener('click', (e) => {
      e.stopPropagation();
      openCollectionModal(null);
    });
  }

  // Collection Modal Icon Presets & Search Picker
  if (dom.colIconPresets) {
    dom.colIconPresets.addEventListener('click', (e) => {
      const btn = e.target.closest('.btn-icon-preset');
      if (!btn) return;
      const iconName = btn.getAttribute('data-icon') || 'folder-open';
      if (typeof window.selectCollectionIcon === 'function') {
        window.selectCollectionIcon(iconName);
      } else {
        dom.colIconPresets.querySelectorAll('.btn-icon-preset').forEach(b => b.classList.remove('active'));
        btn.classList.add('active');
        dom.colIconInput.value = iconName;
      }
    });
  }
  if (typeof window.initCollectionIconPicker === 'function') {
    window.initCollectionIconPicker();
  }

  // Collection Modal Actions
  if (dom.closeCollectionModalBtn) dom.closeCollectionModalBtn.addEventListener('click', closeCollectionModal);
  if (dom.cancelCollectionBtn) dom.cancelCollectionBtn.addEventListener('click', closeCollectionModal);
  if (dom.saveCollectionBtn) dom.saveCollectionBtn.addEventListener('click', handleSaveCollection);
  if (dom.btnDeleteCollection) dom.btnDeleteCollection.addEventListener('click', handleDeleteCollection);
  setupBackdropDismiss(dom.collectionModal, closeCollectionModal);

  // Paper Detail Modal: Manage Collections
  if (dom.btnManagePaperColls) {
    dom.btnManagePaperColls.addEventListener('click', openPaperCollsModal);
  }

  // Paper Collections Assignment Modal Actions
  if (dom.closePaperCollsModalBtn) dom.closePaperCollsModalBtn.addEventListener('click', closePaperCollsModal);
  if (dom.cancelPaperCollsBtn) dom.cancelPaperCollsBtn.addEventListener('click', closePaperCollsModal);
  if (dom.savePaperCollsBtn) dom.savePaperCollsBtn.addEventListener('click', handleSavePaperColls);
  setupBackdropDismiss(dom.paperCollsModal, closePaperCollsModal);

  // Collection Detail Entry: sidebar hover (.btn-col-detail), top bar collection name (.col-breadcrumb-current), and context menu (#colCtxNotes)

  // Collection Context Menu (Dropdown) Actions
  const hasColCap = (cap) => (typeof PaperdanaCore !== 'undefined' && typeof PaperdanaCore.hasCapability === 'function')
    ? PaperdanaCore.hasCapability(cap)
    : true;
  const btnColAddSub = dom.colCtxAddSub || document.getElementById('colCtxAddSub');
  if (btnColAddSub) {
    btnColAddSub.addEventListener('click', (e) => {
      e.stopPropagation();
      const target = currentColMenuTarget;
      closeColContextMenu();
      if (!hasColCap('edit_biblio')) return;
      if (target && target.col) {
        const depth = (target.col.depth !== undefined) ? target.col.depth : 0;
        if (depth >= 2) {
          showToast('컬렉션 최대 3단계(대/중/소) 제한', 'warning');
          return;
        }
        openCollectionModal(target.col.id);
      }
    });
  }

  const btnColNotes = dom.colCtxNotes || document.getElementById('colCtxNotes');
  if (btnColNotes) {
    btnColNotes.addEventListener('click', (e) => {
      e.stopPropagation();
      const target = currentColMenuTarget;
      closeColContextMenu();
      if (target && target.col) openCollectionNotesModal(target.col.id);
    });
  }

  const btnColDownloadPdf = dom.colCtxDownloadPdf || document.getElementById('colCtxDownloadPdf');
  if (btnColDownloadPdf) {
    btnColDownloadPdf.addEventListener('click', (e) => {
      e.stopPropagation();
      const target = currentColMenuTarget;
      closeColContextMenu();
      if (!hasColCap('export_library')) return;
      if (target && target.col) handleDownloadCollection(target.col, 'pdf');
    });
  }

  const btnColDownloadPackage = dom.colCtxDownloadPackage || document.getElementById('colCtxDownloadPackage');
  if (btnColDownloadPackage) {
    btnColDownloadPackage.addEventListener('click', (e) => {
      e.stopPropagation();
      const target = currentColMenuTarget;
      closeColContextMenu();
      if (!hasColCap('export_library')) return;
      if (target && target.col) handleDownloadCollection(target.col, 'package');
    });
  }

  const colShareBindings = [
    ['colCtxCopyFiles', 'copyFiles'],
    ['colCtxNativeShare', 'nativeShare'],
    ['colCtxEmail', 'composeEmail'],
    ['colCtxReveal', 'revealFiles'],
    ['colCtxQr', 'openQrTransfer'],
  ];
  colShareBindings.forEach(([elId, methodName]) => {
    const el = document.getElementById(elId);
    if (!el) return;
    el.addEventListener('click', (e) => {
      e.stopPropagation();
      const target = currentColMenuTarget;
      closeColContextMenu();
      if (!hasColCap('export_library')) return;
      const st = window.PaperdanaShareTransfer;
      if (target && target.col && st && typeof st[methodName] === 'function') {
        st[methodName]({ collectionId: target.col.id, includeSub: true });
      }
    });
  });

  const btnColTransfer = document.getElementById('colCtxTransfer');
  if (btnColTransfer) {
    btnColTransfer.addEventListener('click', (e) => {
      e.stopPropagation();
      const target = currentColMenuTarget;
      closeColContextMenu();
      if (!hasColCap('system_admin')) return;
      if (target && target.col && typeof window.openTransferModal === 'function') {
        window.openTransferModal({
          collectionId: target.col.id,
          collectionName: target.col.name || '컬렉션',
          includeSub: true
        });
      }
    });
  }

  const btnColEdit = dom.colCtxEdit || document.getElementById('colCtxEdit');
  if (btnColEdit) {
    btnColEdit.addEventListener('click', (e) => {
      e.stopPropagation();
      const target = currentColMenuTarget;
      closeColContextMenu();
      if (!hasColCap('edit_biblio')) return;
      if (target && target.col) openCollectionEditModal(target.col);
    });
  }

  const btnColMoveUp = dom.colCtxMoveUp || document.getElementById('colCtxMoveUp');
  if (btnColMoveUp) {
    btnColMoveUp.addEventListener('click', async (e) => {
      e.stopPropagation();
      const target = currentColMenuTarget;
      closeColContextMenu();
      if (!hasColCap('edit_biblio')) return;
      if (target && target.col && target.idx > 0) {
        await handleMoveCollection(target.col.id, 'up');
      }
    });
  }

  const btnColMoveDown = dom.colCtxMoveDown || document.getElementById('colCtxMoveDown');
  if (btnColMoveDown) {
    btnColMoveDown.addEventListener('click', async (e) => {
      e.stopPropagation();
      const target = currentColMenuTarget;
      closeColContextMenu();
      if (!hasColCap('edit_biblio')) return;
      if (target && target.col && target.idx < target.totalItems - 1) {
        await handleMoveCollection(target.col.id, 'down');
      }
    });
  }

  const btnColDel = dom.colCtxDelete || document.getElementById('colCtxDelete');
  if (btnColDel) {
    btnColDel.addEventListener('click', async (e) => {
      e.stopPropagation();
      const target = currentColMenuTarget;
      closeColContextMenu();
      if (!hasColCap('permanent_delete')) return;
      if (target && target.col) {
        await promptDeleteCollection(target.col);
      }
    });
  }

  // Settings View Actions
  if (dom.settingsBtn) {
    dom.settingsBtn.addEventListener('click', (e) => {
      if ((e.ctrlKey || e.metaKey) && window.WorkspaceTabs && typeof window.WorkspaceTabs.openNewTab === 'function') {
        e.preventDefault();
        window.WorkspaceTabs.openNewTab({ view: 'settings' });
        return;
      }
      if ((state.currentView === 'reader' || state.currentView === 'addon_page') && window.WorkspaceTabs && typeof window.WorkspaceTabs.ensureNonReaderTabForNavigation === 'function') {
        window.WorkspaceTabs.ensureNonReaderTabForNavigation({ view: 'settings' });
        return;
      }
      if (state.currentView === 'settings') {
        handleExitSettingsView();
      } else {
        openSettingsModal();
      }
    });
    dom.settingsBtn.addEventListener('auxclick', (e) => {
      if (e.button !== 1) return;
      e.preventDefault();
      if (window.WorkspaceTabs && typeof window.WorkspaceTabs.openNewTab === 'function') {
        window.WorkspaceTabs.openNewTab({ view: 'settings' });
      }
    });
  }
  if (dom.btnBackFromSettings) dom.btnBackFromSettings.addEventListener('click', handleExitSettingsView);
  if (dom.cancelSettingsBtn) dom.cancelSettingsBtn.addEventListener('click', handleExitSettingsView);

  // Add-ons View Actions & Quick Launchers
  const btnNavAddons = document.getElementById('btnNavAddons');
  if (btnNavAddons) {
    btnNavAddons.addEventListener('click', (e) => {
      if ((e.ctrlKey || e.metaKey) && window.WorkspaceTabs && typeof window.WorkspaceTabs.openNewTab === 'function') {
        e.preventDefault();
        window.WorkspaceTabs.openNewTab({ view: 'addons' });
        return;
      }
      if ((state.currentView === 'reader' || state.currentView === 'addon_page') && window.WorkspaceTabs && typeof window.WorkspaceTabs.ensureNonReaderTabForNavigation === 'function') {
        window.WorkspaceTabs.ensureNonReaderTabForNavigation({ view: 'addons' });
        return;
      }
      if (state.currentView === 'addons') {
        handleExitAddonsView();
      } else {
        openAddonsView();
      }
    });
    btnNavAddons.addEventListener('auxclick', (e) => {
      if (e.button !== 1) return;
      e.preventDefault();
      if (window.WorkspaceTabs && typeof window.WorkspaceTabs.openNewTab === 'function') {
        window.WorkspaceTabs.openNewTab({ view: 'addons' });
      }
    });
  }
  const btnNavAddonsMini = document.getElementById('btnNavAddonsMini');
  if (btnNavAddonsMini) {
    btnNavAddonsMini.addEventListener('click', () => {
      if ((state.currentView === 'reader' || state.currentView === 'addon_page') && window.WorkspaceTabs && typeof window.WorkspaceTabs.ensureNonReaderTabForNavigation === 'function') {
        window.WorkspaceTabs.ensureNonReaderTabForNavigation({ view: 'addons' });
        return;
      }
      if (state.currentView === 'addons') {
        handleExitAddonsView();
      } else {
        openAddonsView();
      }
    });
  }
  const btnBackFromAddons = document.getElementById('btnBackFromAddons');
  if (btnBackFromAddons) {
    btnBackFromAddons.addEventListener('click', handleExitAddonsView);
  }

  // Help View Actions
  const btnNavHelp = document.getElementById('btnNavHelp');
  if (btnNavHelp) {
    btnNavHelp.addEventListener('click', (e) => {
      if ((e.ctrlKey || e.metaKey) && window.WorkspaceTabs && typeof window.WorkspaceTabs.openNewTab === 'function') {
        e.preventDefault();
        window.WorkspaceTabs.openNewTab({ view: 'help', management: { helpTab: 'general' } });
        return;
      }
      if ((state.currentView === 'reader' || state.currentView === 'addon_page') && window.WorkspaceTabs && typeof window.WorkspaceTabs.ensureNonReaderTabForNavigation === 'function') {
        window.WorkspaceTabs.ensureNonReaderTabForNavigation({ view: 'help', management: { helpTab: 'general' } });
        return;
      }
      if (state.currentView === 'help') {
        handleExitHelpView();
      } else {
        openHelpView('general');
      }
    });
    btnNavHelp.addEventListener('auxclick', (e) => {
      if (e.button !== 1) return;
      e.preventDefault();
      if (window.WorkspaceTabs && typeof window.WorkspaceTabs.openNewTab === 'function') {
        window.WorkspaceTabs.openNewTab({ view: 'help', management: { helpTab: 'general' } });
      }
    });
  }
  const btnNavHelpMini = document.getElementById('btnNavHelpMini');
  if (btnNavHelpMini) {
    btnNavHelpMini.addEventListener('click', () => {
      if ((state.currentView === 'reader' || state.currentView === 'addon_page') && window.WorkspaceTabs && typeof window.WorkspaceTabs.ensureNonReaderTabForNavigation === 'function') {
        window.WorkspaceTabs.ensureNonReaderTabForNavigation({ view: 'help', management: { helpTab: 'general' } });
        return;
      }
      if (state.currentView === 'help') {
        handleExitHelpView();
      } else {
        openHelpView('general');
      }
    });
  }

  // Top Floating Capsule View Switcher (Settings ⇄ Add-ons ⇄ Help Toggle)
  document.querySelectorAll('.btn-top-view-switch').forEach(btn => {
    btn.addEventListener('click', (e) => {
      e.preventDefault();
      const targetView = btn.dataset.topView;
      if (!targetView || btn.classList.contains('active')) return;
      if (targetView === 'settings') {
        openSettingsModal();
      } else if (targetView === 'addons') {
        openAddonsView();
      } else if (targetView === 'help') {
        openHelpView('general');
      }
    });
  });

  // 추가 기능 입구(레일·머리 띠 단추)는 addons.js 가 그리고 받는다 (v0.10.33)
  if (dom.settingLibraryName) {
    dom.settingLibraryName.addEventListener('input', () => {
      const rawVal = dom.settingLibraryName.value;
      const sanitizedVal = rawVal.replace(/[\\/:*?"<>|\x00-\x1f]/g, '');
      if (rawVal !== sanitizedVal) {
        const curPos = dom.settingLibraryName.selectionStart;
        dom.settingLibraryName.value = sanitizedVal;
        const diff = rawVal.length - sanitizedVal.length;
        const newPos = Math.max(0, curPos - diff);
        dom.settingLibraryName.setSelectionRange(newPos, newPos);
      }
    });
  }
  if (dom.btnCheckPort) dom.btnCheckPort.addEventListener('click', checkPortAvailability);
  initSystemUpdateUI();
  if (window.PaperdanaAccount) window.PaperdanaAccount.initAccountSettingsUI();
  initBiblioExportUI();
  loadNetworkInfo();
  initSettingsAutoSave();

  // Backup Management Events
  const btnDeleteAllBackups = document.getElementById('btnDeleteAllBackups');
  if (btnDeleteAllBackups) btnDeleteAllBackups.addEventListener('click', deleteAllBackups);

  const btnCreateBackup = document.getElementById('btnCreateBackup');
  if (btnCreateBackup) btnCreateBackup.addEventListener('click', triggerCreateBackup);

  const btnRefreshBackups = document.getElementById('btnRefreshBackups');
  if (btnRefreshBackups) btnRefreshBackups.addEventListener('click', loadBackups);

  const btnDownloadCurrentDb = document.getElementById('btnDownloadCurrentDb');
  if (btnDownloadCurrentDb) {
    btnDownloadCurrentDb.addEventListener('click', () => {
      if (typeof downloadAdminBackupFile === 'function') {
        downloadAdminBackupFile('/api/backups/download', 'paperdana.db', btnDownloadCurrentDb);
      }
    });
  }

  const btnDownloadCurrentDbExcel = document.getElementById('btnDownloadCurrentDbExcel');
  if (btnDownloadCurrentDbExcel) {
    btnDownloadCurrentDbExcel.addEventListener('click', () => {
      if (typeof downloadAdminBackupFile === 'function') {
        downloadAdminBackupFile('/api/backups/export/excel', 'paperdana_backup.xlsx', btnDownloadCurrentDbExcel);
      }
    });
  }

  const dbRestoreFileInput = document.getElementById('dbRestoreFileInput');
  if (dbRestoreFileInput) dbRestoreFileInput.addEventListener('change', handleRestoreFileUpload);

  // Trash Management Events
  const btnRefreshTrash = document.getElementById('btnRefreshTrash');
  if (btnRefreshTrash) {
    btnRefreshTrash.addEventListener('click', () => {
      const card = document.getElementById('trashListCard');
      if (card) {
        card.classList.add('is-expanded');
        const header = document.getElementById('trashListHeader');
        if (header) header.setAttribute('aria-expanded', 'true');
      }
      loadTrashPapers();
    });
  }

  const btnRestoreAllTrash = document.getElementById('btnRestoreAllTrash');
  if (btnRestoreAllTrash) btnRestoreAllTrash.addEventListener('click', restoreAllTrash);

  const btnEmptyTrash = document.getElementById('btnEmptyTrash');
  if (btnEmptyTrash) btnEmptyTrash.addEventListener('click', emptyTrashAll);

  // Collapsible List Cards Setup (Backup History & Trash)
  const setupCollapsible = (cardId, headerId, hintId, defaultText = '목록 펼치기') => {
    const card = document.getElementById(cardId);
    const header = document.getElementById(headerId);
    const hint = document.getElementById(hintId);
    if (!card || !header) return;

    header.addEventListener('click', () => {
      const isExpanded = card.classList.toggle('is-expanded');
      header.setAttribute('aria-expanded', isExpanded ? 'true' : 'false');
      if (hint) {
        hint.textContent = isExpanded ? '목록 접기' : defaultText;
      }
    });

    header.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        header.click();
      }
    });
  };

  // 두 카드 모두 힌트 텍스트 없이 화살표만 쓴다. hintId 를 넘기지 않으면
  // setupCollapsible 이 텍스트 갱신을 건너뛰고 토글/aria-expanded 만 처리한다.
  setupCollapsible('backupListCard', 'backupListHeader');
  setupCollapsible('trashListCard', 'trashListHeader');

  // 설정 > 애플리케이션 > 저작자 표시: 폰트 / 아이콘 / 배경 텍스처 이미지 세 접이식 카드.
  // 휴지통·백업 스냅샷과 같은 부품(.collapsible-card)을 쓰므로 같은 헬퍼로 묶는다.
  // 기본값은 접힘 — 저작자 표기는 '존재'가 중요하지 상시 노출은 필요 없다.
  setupCollapsible('creditsFontCard', 'creditsFontHeader');
  setupCollapsible('creditsIconCard', 'creditsIconHeader');
  setupCollapsible('creditsDataCard', 'creditsDataHeader');   // v0.10.22 OpenCC
  setupCollapsible('creditsTextureCard', 'creditsTextureHeader');
  setupCollapsible('helpSectionFeedback', 'helpFeedbackHeader');
  setupCollapsible('feedbackHistoryCard', 'feedbackHistoryHeader');
  setupCollapsible('connectedDevicesCard', 'connectedDevicesHeader');

  const connectedDevicesHeader = document.getElementById('connectedDevicesHeader');
  if (connectedDevicesHeader) {
    connectedDevicesHeader.addEventListener('click', () => {
      const card = document.getElementById('connectedDevicesCard');
      if (card && card.classList.contains('is-expanded')) {
        if (typeof loadConnectedDevices === 'function') loadConnectedDevices();
      }
    });
  }

  const btnRefreshConnectedDevices = document.getElementById('btnRefreshConnectedDevices');
  if (btnRefreshConnectedDevices) {
    btnRefreshConnectedDevices.addEventListener('click', () => {
      const card = document.getElementById('connectedDevicesCard');
      if (card) {
        card.classList.add('is-expanded');
        const header = document.getElementById('connectedDevicesHeader');
        if (header) header.setAttribute('aria-expanded', 'true');
      }
      if (typeof loadConnectedDevices === 'function') loadConnectedDevices();
    });
  }

  // 백업 목록 새로고침 버튼이 있으면 카드를 펼친 뒤 다시 불러온다.
  // (힌트 스팬은 삭제되었으므로 텍스트 갱신 대신 aria-expanded 만 맞춘다)
  if (btnRefreshBackups) {
    btnRefreshBackups.addEventListener('click', () => {
      const card = document.getElementById('backupListCard');
      if (card) {
        card.classList.add('is-expanded');
        const header = document.getElementById('backupListHeader');
        if (header) header.setAttribute('aria-expanded', 'true');
      }
    });
  }


  // Individual Section Reset Buttons
  document.querySelectorAll('.btn-section-reset').forEach(btn => {
    btn.addEventListener('click', () => {
      const sec = btn.dataset.section;
      if (sec) resetSingleSection(sec);
    });
  });

  // Tab-level Reset Buttons (화면 보기 / 서재 규칙)
  document.getElementById('btnResetTabDisplay')?.addEventListener('click', () => {
    if (typeof resetTabSettings === 'function') resetTabSettings('panelDisplay');
  });
  document.getElementById('btnResetTabLibrary')?.addEventListener('click', () => {
    if (typeof resetTabSettings === 'function') resetTabSettings('panelLibrary');
  });

  // Settings View Layout Segment Buttons (리스트형 / 카드형)
  if (dom.settingViewLayoutSegment) {
    dom.settingViewLayoutSegment.addEventListener('click', (e) => {
      const btn = e.target.closest('.btn-segment');
      if (!btn) return;
      dom.settingViewLayoutSegment.querySelectorAll('.btn-segment').forEach(b => b.classList.remove('active'));
      btn.classList.add('active');
      const layout = btn.dataset.layout || 'card';
      syncDesignLayoutOptionsVisibility(layout);
      applyLocalDisplaySettingChange({ view_layout: layout });
    });
  }

  // Settings Card Size Segment Buttons
  if (dom.settingCardSizeSegment) {
    dom.settingCardSizeSegment.addEventListener('click', (e) => {
      const btn = e.target.closest('.btn-segment');
      if (!btn) return;
      dom.settingCardSizeSegment.querySelectorAll('.btn-segment').forEach(b => b.classList.remove('active'));
      btn.classList.add('active');
      const size = btn.dataset.size || 'medium';
      applyLocalDisplaySettingChange({ card_size: size });
    });
  }

  // Settings Thumbnail Height Segment Buttons
  if (dom.settingThumbnailHeightSegment) {
    dom.settingThumbnailHeightSegment.addEventListener('click', (e) => {
      const btn = e.target.closest('.btn-segment');
      if (!btn) return;
      dom.settingThumbnailHeightSegment.querySelectorAll('.btn-segment').forEach(b => b.classList.remove('active'));
      btn.classList.add('active');
      const height = btn.dataset.height || 'medium';
      applyLocalDisplaySettingChange({ thumbnail_height: height });
    });
  }

  // Settings List Width Segment Buttons (좁게 / 보통 / 넓게 / 더 넓게)
  if (dom.settingListWidthSegment) {
    dom.settingListWidthSegment.addEventListener('click', (e) => {
      const btn = e.target.closest('.btn-segment');
      if (!btn) return;
      const v = applyListContentWidth(btn.dataset.width, true);
      if (state.settings) state.settings.list_width = v;
    });
  }

  // Settings Sheet Width Segment Buttons (좁게 / 맞춤 / 전체 / 최대)
  if (dom.settingSheetWidthSegment) {
    dom.settingSheetWidthSegment.addEventListener('click', (e) => {
      const btn = e.target.closest('.btn-segment');
      if (!btn) return;
      const v = applySheetContentWidth(btn.dataset.width, true);
      if (state.settings) state.settings.sheet_width = v;
    });
  }

  // Settings List Height Segment Buttons (낮게 / 보통 / 높게 / 더 높게)
  if (dom.settingListHeightSegment) {
    dom.settingListHeightSegment.addEventListener('click', (e) => {
      const btn = e.target.closest('.btn-segment');
      if (!btn) return;
      const v = applyListRowHeight(btn.dataset.height, true);
      if (state.settings) state.settings.list_row_height = v;
    });
  }

  // Settings Detail Width Segment Buttons (좁게 / 보통 / 넓게 / 더 넓게)
  if (dom.settingDetailWidthSegment) {
    dom.settingDetailWidthSegment.addEventListener('click', (e) => {
      const btn = e.target.closest('.btn-segment');
      if (!btn) return;
      const v = applyDetailContentWidth(btn.dataset.width, true);
      if (state.settings) state.settings.detail_content_width = v;
    });
  }

  // Settings Left Sidebar Stage Segment Buttons (숨김 / 축소 / 전체)
  if (dom.settingLeftSidebarSegment) {
    dom.settingLeftSidebarSegment.addEventListener('click', (e) => {
      const btn = e.target.closest('.btn-segment');
      if (!btn || !btn.dataset.stage) return;
      const stage = Number(btn.dataset.stage);
      setSidebarStage(stage);
    });
  }

  // Settings Right Sidebar Stage Segment Buttons (숨김 / 축소 / 전체)
  if (dom.settingRightSidebarSegment) {
    dom.settingRightSidebarSegment.addEventListener('click', (e) => {
      const btn = e.target.closest('.btn-segment');
      if (!btn || !btn.dataset.mode) return;
      const mode = btn.dataset.mode;
      if (mode === 'hidden') {
        setRightSidebarStage(3);
      } else if (mode === 'mini') {
        setRightSidebarStage(2);
      } else if (mode === 'full') {
        setRightSidebarStage(1);
      }
    });
  }

  // Settings Auto Expand Right Sidebar Segment Buttons (끄기 / 켜기)
  if (dom.settingAutoExpandRightSidebarSegment) {
    dom.settingAutoExpandRightSidebarSegment.addEventListener('click', (e) => {
      const btn = e.target.closest('.btn-segment');
      if (!btn || !btn.dataset.autoExpand) return;
      const enabled = (btn.dataset.autoExpand === 'true');
      state.autoExpandRightSidebar = enabled;
      try {
        localStorage.setItem('paperdana_auto_expand_right_sidebar', enabled ? 'true' : 'false');
      } catch (_) {}
      dom.settingAutoExpandRightSidebarSegment.querySelectorAll('.btn-segment').forEach(b => {
        b.classList.toggle('active', (b.dataset.autoExpand === 'true') === enabled);
      });
      dom.btnFabSidebarAutoExpand?.classList.toggle('active', enabled);
    });
  }

  // Top Docking Bar Display Mode (끄기 / 자동 / 켜기), Hide (chevron-up) & Restore FAB (chevron-down)
  const initialTopBarMode = (() => {
    try { return normalizeTopBarMode(localStorage.getItem(TOPBAR_MODE_KEY)); } catch (_) { return 'on'; }
  })();
  setTopBarMode(initialTopBarMode, false);

  if (dom.settingTopBarModeSegment) {
    dom.settingTopBarModeSegment.addEventListener('click', (e) => {
      const btn = e.target.closest('.btn-segment');
      if (!btn || !btn.dataset.topbarMode) return;
      setTopBarMode(btn.dataset.topbarMode, true);
    });
  }

  document.addEventListener('click', (e) => {
    const hideBtn = e.target.closest('[data-topbar-hide]');
    if (hideBtn) {
      e.stopPropagation();
      const cur = getTopBarMode();
      setTopBarMode(cur === 'auto' ? 'on' : 'off', true);
    }
  });

  const btnTopbarRestoreAuto = document.getElementById('btnTopbarRestoreAuto');
  if (btnTopbarRestoreAuto) {
    btnTopbarRestoreAuto.addEventListener('click', () => {
      setTopBarMode('auto', true);
    });
  }

  const btnTopbarRestore = document.getElementById('btnTopbarRestore');
  if (btnTopbarRestore) {
    btnTopbarRestore.addEventListener('click', () => {
      setTopBarMode('on', true);
    });
  }

  // '자동' 모드 hover 유지 여유(180ms) — 동적으로 생성되는 애드온 탭(.addon-page-bar-wrap) 포함
  const TOPBAR_WRAP_SEL = '.shelf-bar-wrap, .detail-bar-wrap, .settings-bar-wrap';
  const topbarLeaveTimers = new WeakMap();
  document.addEventListener('pointerover', (e) => {
    if (getTopBarMode() !== 'auto') return;
    const wrap = e.target.closest(TOPBAR_WRAP_SEL);
    if (!wrap) return;
    const prevTimer = topbarLeaveTimers.get(wrap);
    if (prevTimer) {
      clearTimeout(prevTimer);
      topbarLeaveTimers.delete(wrap);
    }
    wrap.classList.add('is-topbar-open');
  });
  document.addEventListener('pointerout', (e) => {
    if (getTopBarMode() !== 'auto') return;
    const wrap = e.target.closest(TOPBAR_WRAP_SEL);
    if (!wrap) return;
    if (e.relatedTarget && wrap.contains(e.relatedTarget)) return;
    const prevTimer = topbarLeaveTimers.get(wrap);
    if (prevTimer) clearTimeout(prevTimer);
    topbarLeaveTimers.set(wrap, setTimeout(() => {
      topbarLeaveTimers.delete(wrap);
      wrap.classList.remove('is-topbar-open');
    }, 180));
  });

  // Settings Bottom Tab Bar State Segment Buttons (숨김 / 기본)
  if (dom.settingTabBarStateSegment) {
    dom.settingTabBarStateSegment.addEventListener('click', (e) => {
      const btn = e.target.closest('.btn-segment');
      if (!btn || !btn.dataset.tabbarState) return;
      const shouldHide = (btn.dataset.tabbarState === 'hidden');
      if (window.WorkspaceTabs && typeof window.WorkspaceTabs.setTabBarHidden === 'function') {
        window.WorkspaceTabs.setTabBarHidden(shouldHide, true);
      }
    });
  }

  // Settings Bottom Tab Bar Label Mode Segment Buttons (전체 / 간략 / 아이콘만)
  if (dom.settingTabBarLabelModeSegment) {
    dom.settingTabBarLabelModeSegment.addEventListener('click', (e) => {
      const btn = e.target.closest('.btn-segment');
      if (!btn || !btn.dataset.tabbarLabelMode) return;
      if (window.WorkspaceTabs && typeof window.WorkspaceTabs.setTabBarLabelMode === 'function') {
        window.WorkspaceTabs.setTabBarLabelMode(btn.dataset.tabbarLabelMode, true);
      }
    });
  }

  // 로고 글꼴 (v0.10.17, 개발자 옵션 실험 기능): Paperdana / 페이퍼다나. 이 브라우저에만 저장.
  // 키·값은 desktop_head_boot.js 와 같아야 한다.
  if (dom.settingBrandWordmarkSegment) {
    dom.settingBrandWordmarkSegment.addEventListener('click', (e) => {
      const btn = e.target.closest('.btn-segment');
      if (!btn || !btn.dataset.brandWordmark) return;
      const ko = (btn.dataset.brandWordmark === 'ko');
      if (ko) document.documentElement.setAttribute('data-brand-wordmark', 'ko');
      else document.documentElement.removeAttribute('data-brand-wordmark');
      try {
        if (ko) localStorage.setItem('paperdana_brand_wordmark', 'ko');
        else localStorage.removeItem('paperdana_brand_wordmark');
      } catch (_) {}
      dom.settingBrandWordmarkSegment.querySelectorAll('.btn-segment').forEach(b => {
        b.classList.toggle('active', (b.dataset.brandWordmark === 'ko') === ko);
      });
    });
  }

  // 서가 항목 모서리 둥글기 (테스트 기능): 없음(0px) / 기본(--radius-paper-md) / 크게(--radius-control-md) / 더 크게(--radius-sheet-top)
  if (dom.settingLibraryRadiusSegment) {
    dom.settingLibraryRadiusSegment.addEventListener('click', (e) => {
      const btn = e.target.closest('.btn-segment');
      if (!btn || !btn.dataset.libraryRadius) return;
      applyLibraryRadiusMode(btn.dataset.libraryRadius, true);
    });
  }

  // Settings Mini Rail Width Segment Buttons (좁게 / 보통 / 넓게)
  if (dom.settingMiniRailSegment) {
    dom.settingMiniRailSegment.addEventListener('click', (e) => {
      const btn = e.target.closest('.btn-segment');
      if (!btn) return;
      applyMiniRail(btn.dataset.miniRail, true);
    });
  }

  // Settings Mini Rail Button Size Segment Buttons (작게 / 보통 / 크게)
  if (dom.settingMiniRailBtnSizeSegment) {
    dom.settingMiniRailBtnSizeSegment.addEventListener('click', (e) => {
      const btn = e.target.closest('.btn-segment');
      if (!btn || btn.disabled) return;
      applyMiniRailBtnSize(btn.dataset.miniRailBtn, true);
    });
  }

  // Settings App Theme Segment Buttons (Solarized Light / Dark)
  if (dom.settingAppThemeSegment) {
    dom.settingAppThemeSegment.addEventListener('click', (e) => {
      const btn = e.target.closest('.btn-segment');
      if (!btn) return;
      const theme = btn.dataset.theme;
      if (!theme) return;
      applyTheme(theme, true);
    });
  }

  // Settings Invert Dark Thumbnails Checkbox & Segment
  if (dom.settingInvertDarkThumbnails) {
    dom.settingInvertDarkThumbnails.addEventListener('change', (e) => {
      const checked = e.target.checked;
      document.documentElement.setAttribute('data-dark-thumbnail-invert', checked ? 'true' : 'false');
      try {
        localStorage.setItem('paperdana_dark_thumbnail_invert', checked ? 'true' : 'false');
      } catch (err) { }
      if (!state.settings) state.settings = {};
      state.settings.invert_dark_thumbnails = checked;
      const btnOn = document.getElementById('btnInvertDarkThumbnailsOn');
      const btnOff = document.getElementById('btnInvertDarkThumbnailsOff');
      if (btnOn) btnOn.classList.toggle('active', !!checked);
      if (btnOff) btnOff.classList.toggle('active', !checked);
    });
  }

  const segInvert = document.getElementById('settingInvertDarkThumbnailsSegment');
  if (segInvert) {
    segInvert.addEventListener('click', (e) => {
      const btn = e.target.closest('.btn-segment');
      if (!btn) return;
      const isTurnOn = btn.dataset.invert === 'true';
      segInvert.querySelectorAll('.btn-segment').forEach(b => b.classList.toggle('active', b === btn));
      if (dom.settingInvertDarkThumbnails) {
        dom.settingInvertDarkThumbnails.checked = isTurnOn;
        dom.settingInvertDarkThumbnails.dispatchEvent(new Event('change'));
      }
    });
  }

  // Settings App Theme Style Select (서브 테마 드롭다운)
  if (dom.settingAppThemeStyle) {
    dom.settingAppThemeStyle.addEventListener('change', (e) => {
      applyThemeStyle(e.target.value, true);
    });
  }

  // Settings Background Texture Preset Select (테마와 직교 — applyTextureValue 로 위임)
  if (dom.settingTexturePreset) {
    dom.settingTexturePreset.addEventListener('change', (e) => {
      applyTextureValue(e.target.value, true);
    });
  }

  // 레거시 체크박스(있을 경우) — 남아 있어도 깨지지 않도록 유지한다.
  if (dom.settingBackgroundTexture) {
    dom.settingBackgroundTexture.addEventListener('change', (e) => {
      applyTexture(e.target.checked, true);
    });
  }

  // Settings Background Texture Scope (적용 표면 3종 — 기기별 localStorage, DB 저장 없음)
  [
    [dom.settingTextureScopeBg, 'bg'],
    [dom.settingTextureScopeChrome, 'chrome'],
    [dom.settingTextureScopeFloating, 'floating']
  ].forEach(([input, surface]) => {
    if (!input) return;
    input.addEventListener('change', (e) => {
      setTextureScopeSurface(surface, e.target.checked);
    });
  });

  // Settings Background Texture Strength (강도 3단계 — 기기별 localStorage, DB 저장 없음)
  if (dom.settingTextureStrengthSegment) {
    dom.settingTextureStrengthSegment.addEventListener('click', (e) => {
      const btn = e.target.closest('.btn-segment');
      if (!btn || btn.disabled) return;
      setTextureStrength(btn.dataset.strength);
    });
  }

  // Settings Hidden Papers Segment Buttons (끄기 / 켜기 / 숨긴 글만 보기)
  if (dom.settingHiddenPapersSegment) {
    dom.settingHiddenPapersSegment.addEventListener('click', (e) => {
      const btn = e.target.closest('.btn-segment');
      if (!btn) return;
      dom.settingHiddenPapersSegment.querySelectorAll('.btn-segment').forEach(b => b.classList.remove('active'));
      btn.classList.add('active');
      triggerAutoSaveSettings(0);
    });
  }

  // Settings Include Subcollections Segment Buttons (끄기 / 켜기)
  if (dom.settingIncludeSubcollectionsSegment) {
    dom.settingIncludeSubcollectionsSegment.addEventListener('click', (e) => {
      const btn = e.target.closest('.btn-segment');
      if (!btn) return;
      dom.settingIncludeSubcollectionsSegment.querySelectorAll('.btn-segment').forEach(b => b.classList.remove('active'));
      btn.classList.add('active');
      try {
        localStorage.setItem('paperdana_include_subcollections', (btn.dataset.includeSub || 'on') !== 'off' ? 'true' : 'false');
      } catch (err) { }
      triggerAutoSaveSettings(0);
    });
  }

  if (dom.settingShelfDblclickSegment) {
    dom.settingShelfDblclickSegment.addEventListener('click', (e) => {
      const btn = e.target.closest('.btn-segment');
      if (!btn) return;
      const mode = btn.dataset.dblclick === 'detail' ? 'detail' : 'read';
      try {
        localStorage.setItem('paperdana_shelf_dblclick_action', mode);
      } catch (err) { }
      if (typeof window.syncShelfDblclickActionUI === 'function') {
        window.syncShelfDblclickActionUI(mode);
      }
    });
  }

  if (dom.settingMarkerPaletteSegment) {
    dom.settingMarkerPaletteSegment.addEventListener('click', (e) => {
      const btn = e.target.closest('.btn-segment');
      if (!btn) return;
      const mode = btn.dataset.markerPalette === 'theme' ? 'theme' : 'colorful';
      applyMarkerPaletteMode(mode, true);
    });
  }

  // Settings Always Rescan Refresh Segment Buttons (끄기 / 켜기)
  if (dom.settingAlwaysRescanRefreshSegment) {
    dom.settingAlwaysRescanRefreshSegment.addEventListener('click', (e) => {
      const btn = e.target.closest('.btn-segment');
      if (!btn) return;
      dom.settingAlwaysRescanRefreshSegment.querySelectorAll('.btn-segment').forEach(b => b.classList.remove('active'));
      btn.classList.add('active');
      triggerAutoSaveSettings(0);
    });
  }

  // Settings Launch Window Mode Segment Buttons (독립 앱 창 / 브라우저 탭)
  if (dom.settingOpenInAppWindowSegment) {
    dom.settingOpenInAppWindowSegment.addEventListener('click', (e) => {
      const btn = e.target.closest('.btn-segment');
      if (!btn) return;
      dom.settingOpenInAppWindowSegment.querySelectorAll('.btn-segment').forEach(b => b.classList.remove('active'));
      btn.classList.add('active');
      if (typeof syncCloseBehaviorRowState === 'function') {
        syncCloseBehaviorRowState(btn.dataset.appWindow !== 'off');
      }
      triggerAutoSaveSettings(0);
    });
  }

  // Settings Close Behavior Segment Buttons (완전 종료 / 트레이 상주)
  if (dom.settingCloseBehaviorSegment) {
    dom.settingCloseBehaviorSegment.addEventListener('click', (e) => {
      const btn = e.target.closest('.btn-segment');
      if (!btn || btn.disabled) return;
      dom.settingCloseBehaviorSegment.querySelectorAll('.btn-segment').forEach(b => b.classList.remove('active'));
      btn.classList.add('active');
      triggerAutoSaveSettings(0);
    });
  }

  // Settings Telemetry Segment Buttons (끄기 / 켜기)
  if (dom.settingTelemetrySegment) {
    dom.settingTelemetrySegment.addEventListener('click', (e) => {
      const btn = e.target.closest('.btn-segment');
      if (!btn) return;
      dom.settingTelemetrySegment.querySelectorAll('.btn-segment').forEach(b => b.classList.remove('active'));
      btn.classList.add('active');
      triggerAutoSaveSettings(0);
    });
  }

  // Settings Highlight Recent Papers Segment (끄기 / 켜기)
  if (dom.settingHighlightRecentSegment) {
    dom.settingHighlightRecentSegment.addEventListener('click', (e) => {
      const btn = e.target.closest('.btn-segment');
      if (!btn) return;
      dom.settingHighlightRecentSegment.querySelectorAll('.btn-segment').forEach(b => b.classList.remove('active'));
      btn.classList.add('active');
      const isRecentOn = (btn.dataset.recent !== 'off');
      if (dom.settingRecentThresholdRow) {
        dom.settingRecentThresholdRow.style.display = isRecentOn ? '' : 'none';
      }
      if (state.settings) {
        state.settings.highlight_recent_papers = isRecentOn;
      }
      updateQuickViewFABUI();
      if (state.papers) renderGrid(state.papers);
      triggerAutoSaveSettings(0);
    });
  }

  // Settings Recent Read Days Segment Buttons (1일 / 1주 / 1개월 / 전체)
  if (dom.settingRecentReadDaysSegment) {
    dom.settingRecentReadDaysSegment.addEventListener('click', (e) => {
      const btn = e.target.closest('.btn-segment');
      if (!btn) return;
      dom.settingRecentReadDaysSegment.querySelectorAll('.btn-segment').forEach(b => b.classList.remove('active'));
      btn.classList.add('active');
      triggerAutoSaveSettings(0);
    });
  }

  // Settings Recent Papers Threshold Segment (1분 / 5분 / 1시간 / 1일)
  if (dom.settingRecentThresholdSegment) {
    dom.settingRecentThresholdSegment.addEventListener('click', (e) => {
      const btn = e.target.closest('.btn-segment');
      if (!btn) return;
      dom.settingRecentThresholdSegment.querySelectorAll('.btn-segment').forEach(b => b.classList.remove('active'));
      btn.classList.add('active');
      triggerAutoSaveSettings(0);
    });
  }

  // Settings Category Pill Tab Navigation
  initSettingsTabs();

  // Global Keyboard Shortcuts (shortcuts.js)
  initGlobalShortcuts();

  // Initial UI sync for markers and AND/OR combine toggle
  updateMarkerUI();

  // Drag & Drop
  initDragAndDrop();
}

/* ==========================================================================
   Unified Management Views (settings | addons | help) & Add-ons View
   ========================================================================== */
function isManagementView(viewName) {
  return viewName === 'settings' || viewName === 'addons' || viewName === 'help';
}

function isManagementHash(hash) {
  const h = String(hash || '');
  return h.startsWith('#settings') || h === '#addons' || h.startsWith('#help');
}

function enterManagementView(targetView, { targetHash = '', pushHistory = true } = {}) {
  const alreadyInMgmt = isManagementView(state.currentView);
  if (!alreadyInMgmt && !isManagementHash(window.location.hash)) {
    state.previousLibraryHash = window.location.hash || '#library';
    state.previousView = state.currentView || 'library';
  }
  if (!alreadyInMgmt && pushHistory) {
    state.managementOpenedFromApp = true;
    if (targetView === 'settings') state.settingsOpenedFromApp = true;
  }

  switchView(targetView, false);

  if (targetHash && window.location.hash !== targetHash) {
    const baseState = { view: targetView };
    const stateObj = (typeof PaperdanaCore !== 'undefined' && typeof PaperdanaCore.tagHistoryState === 'function')
      ? PaperdanaCore.tagHistoryState(baseState)
      : baseState;
    history.replaceState(stateObj, '', targetHash);
  }
  if (pushHistory && window.WorkspaceTabs && typeof window.WorkspaceTabs.recordNavigation === 'function') {
    window.WorkspaceTabs.recordNavigation('management');
  }
}

function exitManagementView() {
  const finalizeExit = () => {
    state.managementOpenedFromApp = false;
    state.settingsOpenedFromApp = false;

    if (window.WorkspaceTabs) {
      if (window.WorkspaceTabs.canGoBack()) {
        window.WorkspaceTabs.goBack();
        return;
      }
      if (window.WorkspaceTabs.getTabs().length > 1) {
        window.WorkspaceTabs.closeTab();
        return;
      }
      window.WorkspaceTabs.goBack();
      return;
    }

    const prevHash = state.previousLibraryHash || '#library';
    const prevView = (state.previousView === 'detail' || prevHash.startsWith('#paper-'))
      ? 'detail'
      : 'library';
    switchView(prevView, false);
    history.replaceState(null, '', prevHash);
  };

  if (state.currentView === 'settings' && typeof confirmLeaveSettingsIfDirty === 'function') {
    confirmLeaveSettingsIfDirty(() => {
      if (typeof rollbackThemePreview === 'function') rollbackThemePreview();
      finalizeExit();
    });
    return;
  }
  finalizeExit();
}

function openAddonsView(pushHistory = true) {
  if (window.WorkspaceTabs && typeof window.WorkspaceTabs.activateSingletonTabIfOpen === 'function') {
    if (window.WorkspaceTabs.activateSingletonTabIfOpen('addons')) return;
  }
  const doOpen = () => {
    enterManagementView('addons', { targetHash: '#addons', pushHistory });
    loadAddonSettings();
    if (window.lucide && typeof window.lucide.createIcons === 'function') {
      window.lucide.createIcons({ root: document.getElementById('addonsView') });
    }
  };
  if (state.currentView === 'settings' && typeof confirmLeaveSettingsIfDirty === 'function') {
    confirmLeaveSettingsIfDirty(() => {
      if (typeof rollbackThemePreview === 'function') rollbackThemePreview();
      doOpen();
    });
    return;
  }
  doOpen();
}

function handleExitAddonsView() {
  exitManagementView();
}

// 추가 기능 관리 화면의 목록·설치·키 저장은 static/js/modules/addons.js (v0.10.26)

window.isManagementView = isManagementView;
window.enterManagementView = enterManagementView;
window.exitManagementView = exitManagementView;
window.openAddonsView = openAddonsView;
window.handleExitAddonsView = handleExitAddonsView;

// [Modularized] Settings view, confirmation and admin logic moved to static/js/modules/settings_view.js

let loadPapersAbortController = null;

function syncShelfRecentScopeUI() {
  const isRootView = (state.activeCollectionId === null || state.activeCollectionId === undefined);
  const isRecentActive = isRootView && !!state.onlyRecentRead;

  if (dom.shelfRecentScopeGroup) {
    dom.shelfRecentScopeGroup.style.display = isRootView ? 'inline-flex' : 'none';
  }
  if (dom.btnShelfRecentRead) {
    dom.btnShelfRecentRead.classList.toggle('active', isRecentActive);
    dom.btnShelfRecentRead.setAttribute('aria-pressed', isRecentActive ? 'true' : 'false');
  }
  if (dom.btnSidebarRecentRead) {
    dom.btnSidebarRecentRead.classList.toggle('active', isRecentActive);
    dom.btnSidebarRecentRead.setAttribute('aria-pressed', isRecentActive ? 'true' : 'false');
  }
  if (dom.navAllPapers) {
    dom.navAllPapers.classList.toggle('recent-read-active', isRecentActive);
  }
  if (dom.shelfTitleWrap) {
    dom.shelfTitleWrap.classList.toggle('is-recent-root', isRecentActive);
  }
}
window.syncShelfRecentScopeUI = syncShelfRecentScopeUI;

function selectRecentRead(enable = true, pushHistory = true) {
  const nextRecent = !!enable;
  if ((state.currentView === 'reader' || state.currentView === 'addon_page') && window.WorkspaceTabs
      && !window.WorkspaceTabs.isSwitching() && !window.WorkspaceTabs.isApplyingHistory()
      && typeof window.WorkspaceTabs.ensureNonReaderTabForNavigation === 'function') {
    window.WorkspaceTabs.ensureNonReaderTabForNavigation({
      view: 'library',
      library: { activeCollectionId: null, onlyRecentRead: nextRecent, scrollTop: 0 },
    });
    return;
  }
  if (state.currentView === 'settings') {
    const allowed = confirmLeaveSettingsIfDirty(() => {
      switchView('library', false);
      selectRecentRead(nextRecent, pushHistory);
    });
    if (!allowed) return;
    return;
  }

  state.activeCollectionId = null;
  state.activeCollection = null;
  state.onlyRecentRead = nextRecent;
  if (pushHistory) {
    if (typeof window.setActiveLibraryScrollTop === 'function') {
      window.setActiveLibraryScrollTop(0);
    } else {
      state.libraryScrollTop = 0;
    }
  }

  if (state.currentView !== 'library') {
    switchView('library', false);
  }

  if (typeof syncSidebarActiveCollectionUI === 'function') {
    syncSidebarActiveCollectionUI(null);
  }
  syncShelfRecentScopeUI();

  if (dom.sectionTitle) {
    const isOnlyHidden = (state.settings?.hidden_papers_mode === 'only');
    dom.sectionTitle.textContent = isOnlyHidden ? '숨긴 글' : '전체 글';
    if (dom.sectionTitleIcon) {
      dom.sectionTitleIcon.innerHTML = `${lucideIcon('library', 'width="22" height="22"')}`;
    }
  }

  if (pushHistory) {
    updateHistory('library', null, null, false);
  }

  loadPapers();
}
window.selectRecentRead = selectRecentRead;

function getCurrentLibraryQuerySignature() {
  const markers = state.selectedMarkers ? Array.from(state.selectedMarkers).sort().join(',') : '';
  const hiddenMode = state.settings?.hidden_papers_mode || (state.settings?.show_hidden_papers ? 'show' : 'off');
  const incSub = state.settings?.include_subcollections !== false ? '1' : '0';
  const scope = typeof getSearchScope === 'function' ? getSearchScope() : (state.searchScope || 'all');
  const recentDays = state.settings?.recent_read_days !== undefined ? String(state.settings.recent_read_days) : '7';
  return [
    state.activeCollectionId ?? 'all',
    state.activeCollectionId === null && state.onlyRecentRead ? `recent:${recentDays}` : 'allscope',
    state.searchQuery || '',
    scope,
    state.sortBy || 'newest',
    markers,
    state.markerMode || 'and',
    hiddenMode,
    incSub,
    state.lastSyncEpoch || '',
  ].join('|');
}
window.getCurrentLibraryQuerySignature = getCurrentLibraryQuerySignature;
window._lastRenderedLibrarySignature = '';
window.invalidateRenderedLibraryCache = () => { window._lastRenderedLibrarySignature = ''; };

async function loadPapers(restoreScroll = true) {
  if (loadPapersAbortController) {
    loadPapersAbortController.abort();
  }
  loadPapersAbortController = new AbortController();
  const { signal } = loadPapersAbortController;

  try {
    const params = new URLSearchParams();
    if (state.searchQuery) {
      params.append('search', state.searchQuery);
      // 261108 PDF 인덱싱 계획 §7.1: 검색 범위 (서지만 / 본문도)
      params.append('search_scope', typeof getSearchScope === 'function' ? getSearchScope() : 'all');
    }
    const isRecentReadMode = (state.activeCollectionId === null && !!state.onlyRecentRead);
    if (isRecentReadMode) {
      params.append('only_recent_read', 'true');
      params.append('sort', 'last_read');
      const recentDays = state.settings?.recent_read_days !== undefined
        ? parseInt(state.settings.recent_read_days, 10)
        : 7;
      params.append('recent_read_days', String(Number.isFinite(recentDays) ? recentDays : 7));
    } else if (state.sortBy) {
      params.append('sort', state.sortBy);
    }
    if (state.selectedMarkers && state.selectedMarkers.size > 0) {
      params.append('markers', Array.from(state.selectedMarkers).join(','));
      params.append('marker_mode', state.markerMode || 'and');
    }

    if (state.activeCollectionId === -1) {
      params.append('uncategorized', 'true');
    } else if (state.activeCollectionId && state.activeCollectionId > 0) {
      params.append('collection_id', state.activeCollectionId);
      const incSub = state.settings?.include_subcollections !== false;
      params.append('include_subcollections', incSub ? 'true' : 'false');
    }

    params.append('include_missing', 'true');
    params.append('summary', 'true');

    // 숨긴 글 모드 파라미터 연동
    const hiddenMode = state.settings?.hidden_papers_mode || (state.settings?.show_hidden_papers ? 'show' : 'off');
    if (hiddenMode === 'only') {
      params.append('only_hidden', 'true');
    } else if (hiddenMode === 'show') {
      params.append('include_hidden', 'true');
    }

    const res = await fetch(`/api/papers?${params.toString()}`, { signal });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    state.papers = data.papers || [];
    state.searchInfo = data.search || null;
    if (typeof clearPaperDetailPrefetchCache === 'function') clearPaperDetailPrefetchCache();

    fetch('/api/system/sync-status').then(r => r.json()).then(d => {
      if (d && d.library_epoch) state.lastSyncEpoch = d.library_epoch;
    }).catch(() => {});

    renderGrid(state.papers);
    window._lastRenderedLibrarySignature = getCurrentLibraryQuerySignature();
    // 261108 PDF 인덱싱 계획 §7.3: 검색 문맥이 바뀌면 인스펙터 문맥 목록·자동 펼치기를 갱신
    if (window.FulltextInspector) window.FulltextInspector.onSearchResultsUpdated();
    // 스크롤 복원은 서재 화면에서만 수행한다. 설정/상세 화면도 같은 .main-content 를
    // 스크롤 컨테이너로 공유하므로, 화면과 무관하게 복원하면 설정 화면이 서재의
    // 마지막 스크롤 위치로 튀어버린다 (설정 자동 저장 → loadPapers 경로에서 발생).
    const savedScrollTop = (typeof window.getActiveLibraryScrollTop === 'function')
      ? window.getActiveLibraryScrollTop()
      : (state.libraryScrollTop || 0);
    if (restoreScroll && state.currentView === 'library' && savedScrollTop > 0) {
      const mainContent = getLibraryScrollContainer();
      if (mainContent) {
        mainContent.scrollTop = savedScrollTop;
        requestAnimationFrame(() => {
          const curTop = (typeof window.getActiveLibraryScrollTop === 'function')
            ? window.getActiveLibraryScrollTop()
            : (state.libraryScrollTop || 0);
          if (mainContent && curTop > 0) {
            mainContent.scrollTop = curTop;
          }
        });
      }
    }
    dom.itemCount.textContent = `총 ${state.papers.length}편`;
    if (dom.navAllCount && state.activeCollectionId === null && !state.onlyRecentRead && !state.searchQuery && (!state.selectedMarkers || state.selectedMarkers.size === 0)) {
      dom.navAllCount.textContent = state.papers.length;
    }
    if (window.WorkspaceTabs && typeof window.WorkspaceTabs.refreshTitles === 'function') {
      window.WorkspaceTabs.refreshTitles();
    }
  } catch (err) {
    if (err.name === 'AbortError') {
      return; // 정상적인 이전 요청 취소이므로 토스트 표시 스킵
    }
    showToast('목록 불러오는 중 오류 발생', 'error');
    console.error(err);
  }
}

async function loadStats() {
  try {
    const hiddenMode = state.settings?.hidden_papers_mode || (state.settings?.show_hidden_papers ? 'show' : 'off');
    let hiddenParam = '';
    if (hiddenMode === 'only') {
      hiddenParam = '?only_hidden=true';
    } else if (hiddenMode === 'show') {
      hiddenParam = '?include_hidden=true';
    }
    const res = await fetch(`/api/stats${hiddenParam}`);
    if (!res.ok) return;
    const data = await res.json();
    if (dom.statCount) dom.statCount.textContent = `${data.total_papers || 0} 편`;
    if (dom.statSize) dom.statSize.textContent = `${data.total_size_mb || 0} MB`;
    if (dom.navAllCount) {
      dom.navAllCount.textContent = data.total_papers || 0;
      if (dom.navAllPapers) {
        dom.navAllPapers.setAttribute('data-tooltip', `전체 글 (${data.total_papers || 0})`);
        dom.navAllPapers.setAttribute('data-tooltip-pos', 'right');
      }
    }
  } catch (err) {
    console.error('Stats error:', err);
  }
}

async function handleRescan() {
  if (dom.scanBtn) {
    dom.scanBtn.disabled = true;
    dom.scanBtn.setAttribute('data-tooltip', '스캔 중...');
    dom.scanBtn.innerHTML = `
      ${lucideIcon('rotate-cw', `class="spin" width="16" height="16"`)}
    `;
  }
  const setRescanLoading = (btn) => {
    if (!btn) return;
    btn.disabled = true;
    btn.setAttribute('data-tooltip', '스캔 중...');
    btn.innerHTML = `${lucideIcon('rotate-cw', 'class="spin" width="16" height="16"')}`;
  };
  setRescanLoading(dom.btnRightRailRescan);
  setRescanLoading(dom.btnRightFullRescan);

  try {
    const res = await fetch('/api/scan', { method: 'POST' });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();

    const parts = [];
    if (data.renamed > 0) parts.push(`파일명 변경 ${data.renamed}편`);
    if (data.added > 0) parts.push(`신규 ${data.added}편 추가`);
    if (data.recovered > 0) parts.push(`${data.recovered}편 복구`);
    if (data.missing > 0) parts.push(`누락 ${data.missing}편`);
    if (parts.length === 0) parts.push('변경 사항 없음');

    const activeTotal = data.active_total ?? data.total;
    const trashTotal = data.trash_total || 0;
    const countLabel = (trashTotal > 0)
      ? `서재 ${activeTotal}편 / 휴지통 ${trashTotal}편`
      : `총 ${activeTotal}편`;

    showToast(`서재 스캔 완료 (${countLabel})`, 'success');
    await loadPapers();
    await loadStats();
    if (state.currentView === 'settings') {
      await loadBackups();
      if (typeof loadTrashPapers === 'function') await loadTrashPapers();
    }
  } catch (err) {
    showToast('스캔 중 오류 발생', 'error');
  } finally {
    if (dom.scanBtn) {
      dom.scanBtn.disabled = false;
      dom.scanBtn.setAttribute('data-tooltip', '스캔');
      dom.scanBtn.innerHTML = `
        ${lucideIcon('rotate-cw', `width="16" height="16"`)}
      `;
    }
    const setRescanIdle = (btn) => {
      if (!btn) return;
      const inReader = (state.currentView === 'reader');
      btn.disabled = inReader;
      btn.classList.toggle('disabled', inReader);
      btn.setAttribute('data-tooltip', '서재 스캔');
      btn.innerHTML = `${lucideIcon('rotate-cw', 'width="16" height="16"')}`;
    };
    setRescanIdle(dom.btnRightRailRescan);
    setRescanIdle(dom.btnRightFullRescan);
  }
}

async function handleMultipleFileUpload(files) {
  if (!files) return;
  const fileArray = (files instanceof File) ? [files] : Array.from(files);
  const pdfFiles = fileArray.filter(f => f && f.name && f.name.toLowerCase().endsWith('.pdf'));

  if (pdfFiles.length === 0) {
    showToast('업로드 할 유효한 PDF 파일 없음', 'error');
    if (dom.fileUploadInput) dom.fileUploadInput.value = '';
    return;
  }

  const activeColId = (state.activeCollectionId && state.activeCollectionId > 0) ? state.activeCollectionId : null;
  const activeCol = activeColId
    ? (state.collections || []).find(c => c.id === activeColId)
    : null;

  // 3단계 필기본 재반입 매칭 경로: 기존 논문과 매칭되면 검토 모달을 열고, 완전 신규만 있으면 즉시 등록
  if (window.PaperdanaShareTransfer && typeof window.PaperdanaShareTransfer.analyzeAndHandleUpload === 'function') {
    const progressToast = createProgressToast(`PDF 분석 및 등록 중... (${pdfFiles.length}편)`);
    try {
      const outcome = await window.PaperdanaShareTransfer.analyzeAndHandleUpload(pdfFiles, activeColId);
      if (dom.fileUploadInput) dom.fileUploadInput.value = '';
      if (outcome && outcome.openedModal) {
        progressToast.complete('기존 논문과 일치하는 PDF가 감지되어 검토 창을 열었습니다.', 'info');
        return;
      }
      const cdata = (outcome && outcome.commitData) || {};
      const added = Number(cdata.imported_count || 0);
      const connected = Number(cdata.connected_count || 0);
      const skipped = Number(cdata.skipped_count || 0);
      if (added === 0 && skipped > 0) {
        if (activeCol && connected > 0) {
          progressToast.complete(`기존 서재의 논문 ${connected}편을 '${activeCol.name}' 컬렉션에 추가했습니다.`, 'success');
        } else {
          progressToast.complete(cdata.message || `이미 서재에 등록된 동일 파일 ${skipped}편을 건너뛰었습니다.`, 'warning');
        }
      } else {
        progressToast.complete(cdata.message || `${added}편의 논문을 서재에 등록했습니다.`, 'success');
      }
      if (added > 0 || connected > 0) {
        await loadPapers();
        await loadCollections();
        await loadStats();
      }
      return;
    } catch (err) {
      if (dom.fileUploadInput) dom.fileUploadInput.value = '';
      progressToast.complete((err && err.message) || 'PDF 업로드 처리 중 오류가 발생했습니다.', 'error');
      return;
    }
  }

  const totalFiles = pdfFiles.length;
  let totalAdded = 0;
  let totalSkipped = 0;
  let totalConnected = 0;
  let totalFailed = 0;
  let lastErrorMsg = '';
  let lastServerMsg = '';

  const progressToast = createProgressToast(`PDF 업로드 및 등록 중... 0% (0 / ${totalFiles})`);

  try {
    for (let i = 0; i < totalFiles; i++) {
      const file = pdfFiles[i];
      const isLast = (i === totalFiles - 1);
      const formData = new FormData();
      formData.append('files', file);
      if (activeColId) {
        formData.append('collection_id', activeColId);
      }
      formData.append('skip_auto_backup', isLast ? 'false' : 'true');

      const res = await fetch('/api/upload', {
        method: 'POST',
        body: formData
      });

      let data = {};
      try {
        data = await res.json();
      } catch (_) {
        data = { detail: `애플리케이션 응답 오류 (HTTP ${res.status})` };
      }

      if (res.ok) {
        totalAdded += Number(data.count || 0);
        totalSkipped += Number(data.skipped_count || 0);
        totalConnected += Number(data.connected_count || 0);
        totalFailed += Number(data.failed_count || 0);
        if (data.message) lastServerMsg = data.message;
      } else {
        totalFailed += 1;
        lastErrorMsg = data.detail || `HTTP ${res.status} 오류`;
      }

      const doneCount = i + 1;
      const pct = Math.round((doneCount / totalFiles) * 100);
      if (doneCount < totalFiles) {
        progressToast.update(`PDF 업로드 및 등록 중... ${pct}% (${doneCount} / ${totalFiles})`, pct);
      }
    }

    if (dom.fileUploadInput) dom.fileUploadInput.value = '';

    if (totalAdded === 0 && totalSkipped > 0 && totalFailed === 0) {
      if (activeCol && totalConnected > 0) {
        progressToast.complete(`기존 서재의 논문 ${totalConnected}편을 '${activeCol.name}' 컬렉션에 추가했습니다. (중복 파일 스킵)`, 'success');
      } else {
        progressToast.complete(
          lastServerMsg || `업로드한 ${totalSkipped}편의 파일이 이미 서재에 등록된 동일 파일(SHA-256 일치)이어서 중복 등록을 건너뛰었습니다.`,
          'warning'
        );
      }
    } else if (totalAdded > 0) {
      let summaryMsg = `${totalAdded}편의 글이 서재에 등록됨`;
      if (totalSkipped > 0) summaryMsg += ` · 중복 ${totalSkipped}편 제외`;
      if (totalFailed > 0) summaryMsg += ` · 실패 ${totalFailed}편`;
      summaryMsg += ' (100%)';
      progressToast.complete(summaryMsg, totalFailed > 0 ? 'warning' : 'success');
    } else if (totalFailed > 0) {
      progressToast.complete(`업로드 실패: ${lastErrorMsg || '파일 처리 중 오류가 발생했습니다.'}`, 'error');
    }

    if (totalAdded > 0 || totalConnected > 0) {
      await loadPapers();
      await loadCollections();
      await loadStats();
    }
  } catch (err) {
    console.error(err);
    if (totalAdded > 0 || totalConnected > 0) {
      progressToast.complete(`일부 논문(${totalAdded}편)은 등록되었으나 추가 전송 중 통신 오류가 발생했습니다.`, 'warning');
      await loadPapers();
      await loadCollections();
      await loadStats();
    } else {
      progressToast.complete('업로드 통신 오류가 발생했습니다.', 'error');
    }
  }
}

/* ==========================================================================
   Render Paper Cards
   ========================================================================== */
// [Modularized] cleanJournalNumber, formatJournalCite, formatBiblioYear moved to static/js/core/paperdana_core.js

let gridScrollObserver = null;
let currentGridPapers = [];
let renderedCardCount = 0;
let gridSentinel = null;
const INITIAL_GRID_CHUNK_SIZE = 60;
const SUBSEQUENT_GRID_CHUNK_SIZE = 40;

function isPaperRecent(paper) {
  if (!paper || !paper.created_at) return false;
  if (state.settings && state.settings.highlight_recent_papers === false) return false;
  let threshold = 300;
  if (state.settings && state.settings.recent_papers_threshold !== undefined) {
    const parsed = parseInt(state.settings.recent_papers_threshold, 10);
    if (!isNaN(parsed) && parsed > 0) threshold = parsed;
  }
  let raw = String(paper.created_at).trim();
  if (/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(raw)) {
    raw = raw.replace(' ', 'T') + 'Z';
  } else if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}$/.test(raw)) {
    raw += 'Z';
  }
  const createdTime = new Date(raw).getTime();
  if (isNaN(createdTime)) return false;
  const elapsedSec = (Date.now() - createdTime) / 1000;
  return elapsedSec >= -60 && elapsedSec <= threshold;
}

let paperGridDelegationBound = false;
const paperDetailPrefetchCache = new Map();
const PAPER_DETAIL_PREFETCH_TTL_MS = 8000;
const PAPER_DETAIL_PREFETCH_MAX = 12;
let paperHoverPrefetchTimer = null;
let paperHoverPrefetchId = null;

function clearPaperDetailPrefetchCache() {
  paperDetailPrefetchCache.clear();
}

function prefetchPaperDetail(paperId) {
  const id = Number(paperId);
  if (!Number.isFinite(id) || id <= 0) return;
  const now = Date.now();
  const existing = paperDetailPrefetchCache.get(id);
  if (existing && (now - existing.ts) < PAPER_DETAIL_PREFETCH_TTL_MS && existing.epoch === state.lastSyncEpoch) {
    return;
  }
  if (paperDetailPrefetchCache.size >= PAPER_DETAIL_PREFETCH_MAX) {
    const firstKey = paperDetailPrefetchCache.keys().next().value;
    if (firstKey !== undefined) paperDetailPrefetchCache.delete(firstKey);
  }
  const epoch = state.lastSyncEpoch;
  const promise = fetch(`/api/papers/${id}`)
    .then(async (res) => {
      if (!res.ok) return null;
      return await res.json();
    })
    .catch(() => null);
  paperDetailPrefetchCache.set(id, { ts: now, epoch, promise });
}

async function consumePrefetchedPaperDetail(paperId) {
  const id = Number(paperId);
  const entry = paperDetailPrefetchCache.get(id);
  if (!entry) return null;
  paperDetailPrefetchCache.delete(id);
  if ((Date.now() - entry.ts) >= PAPER_DETAIL_PREFETCH_TTL_MS || entry.epoch !== state.lastSyncEpoch) {
    return null;
  }
  try {
    return await entry.promise;
  } catch (_) {
    return null;
  }
}

function initPaperGridDelegation() {
  if (paperGridDelegationBound || !dom.paperGrid) return;
  paperGridDelegationBound = true;

  const getCardAndId = (target) => {
    if (!target || typeof target.closest !== 'function') return null;
    if (target.closest('.sheet-cell-filler, .sheet-cell-status, .sheet-header')) return null;
    const card = target.closest('.paper-card');
    if (!card || !dom.paperGrid.contains(card)) return null;
    const rawId = card.getAttribute('data-id');
    const paperId = rawId !== null ? Number(rawId) : NaN;
    if (!Number.isFinite(paperId)) return null;
    return { card, paperId };
  };

  // Hover prefetch (120ms debounce): warms /api/papers/{id} silently before click/dblclick
  dom.paperGrid.addEventListener('mouseover', (e) => {
    const hit = getCardAndId(e.target);
    if (!hit) return;
    if (paperHoverPrefetchId === hit.paperId) return;
    if (paperHoverPrefetchTimer) clearTimeout(paperHoverPrefetchTimer);
    paperHoverPrefetchId = hit.paperId;
    paperHoverPrefetchTimer = setTimeout(() => {
      paperHoverPrefetchTimer = null;
      if (state.currentView === 'library') prefetchPaperDetail(hit.paperId);
    }, 120);
  });

  dom.paperGrid.addEventListener('mouseout', (e) => {
    const fromCard = e.target && typeof e.target.closest === 'function' ? e.target.closest('.paper-card') : null;
    const toCard = e.relatedTarget && typeof e.relatedTarget.closest === 'function' ? e.relatedTarget.closest('.paper-card') : null;
    if (fromCard && fromCard !== toCard) {
      if (paperHoverPrefetchTimer) {
        clearTimeout(paperHoverPrefetchTimer);
        paperHoverPrefetchTimer = null;
      }
      paperHoverPrefetchId = null;
    }
  });

  // Poster image error fallback (error event does not bubble -> capture phase)
  dom.paperGrid.addEventListener('error', (e) => {
    const img = e.target;
    if (img && img.tagName === 'IMG' && img.closest('.poster-wrapper')) {
      if (!img.src.endsWith('/static/img/default_cover.svg')) {
        img.src = '/static/img/default_cover.svg';
      }
    }
  }, true);

  // Desktop Drag & Drop
  dom.paperGrid.addEventListener('dragstart', (e) => {
    if (e.target.closest('.sheet-header, .sheet-cell-filler, .sheet-cell-status')) {
      e.preventDefault();
      return;
    }
    const hit = getCardAndId(e.target);
    if (!hit) return;
    const { card, paperId } = hit;
    if (state.selectedPaperIds && state.selectedPaperIds.has(paperId) && state.selectedPaperIds.size > 1) {
      const bulkPayload = JSON.stringify({
        type: 'bulk-papers',
        ids: Array.from(state.selectedPaperIds)
      });
      e.dataTransfer.setData('text/plain', bulkPayload);
      e.dataTransfer.effectAllowed = 'copyMove';
      state.selectedPaperIds.forEach(id => {
        const c = dom.paperGrid.querySelector(`.paper-card[data-id="${id}"]`);
        if (c) c.style.opacity = '0.5';
      });
    } else {
      e.dataTransfer.setData('text/plain', String(paperId));
      e.dataTransfer.effectAllowed = 'copyMove';
      card.style.opacity = '0.6';
    }
  });

  dom.paperGrid.addEventListener('dragend', (e) => {
    if (!getCardAndId(e.target)) return;
    dom.paperGrid.querySelectorAll('.paper-card').forEach(c => { c.style.opacity = '1'; });
  });

  // Context menu on card
  dom.paperGrid.addEventListener('contextmenu', (e) => {
    const hit = getCardAndId(e.target);
    if (!hit) return;
    e.preventDefault();
    e.stopPropagation();
    const { paperId } = hit;
    if (!state.selectedPaperIds.has(paperId)) {
      state.selectedPaperIds.clear();
      state.selectedPaperIds.add(paperId);
      state.lastSelectedPaperId = paperId;
      updateSelectionUI();
    }
    openCardContextMenu(e.clientX, e.clientY);
  });

  // Card click & inline marker capsule click
  dom.paperGrid.addEventListener('click', (e) => {
    const hit = getCardAndId(e.target);
    if (!hit) return;
    const { paperId } = hit;

    const markerBtn = e.target.closest('.btn-capsule-marker');
    if (markerBtn) {
      e.stopPropagation();
      const markerName = markerBtn.getAttribute('data-marker');
      handleToggleMarkerOnCard(paperId, markerName);
      return;
    }
    if (e.target.closest('.card-marker-capsule')) {
      e.stopPropagation();
      return;
    }

    if (e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey) {
      e.preventDefault();
      e.stopPropagation();
      if (window.WorkspaceTabs && typeof window.WorkspaceTabs.openNewTab === 'function') {
        window.WorkspaceTabs.openNewTab({ view: 'detail', detail: { paperId } }, { insertAdjacent: true });
      } else {
        openDetailModal(paperId);
      }
      return;
    }
    if (e.ctrlKey || e.metaKey) {
      e.preventDefault();
      e.stopPropagation();
      toggleCardSelection(paperId);
      return;
    }
    if (e.shiftKey) {
      e.preventDefault();
      e.stopPropagation();
      rangeSelectCards(paperId);
      return;
    }
    if (state.selectedPaperIds && state.selectedPaperIds.size > 1 && state.selectedPaperIds.has(paperId)) {
      state.selectedPaperIds.clear();
      state.selectedPaperIds.add(paperId);
      state.lastSelectedPaperId = paperId;
      updateSelectionUI();
      return;
    }
    if (state.selectedPaperIds && state.selectedPaperIds.size === 1 && state.selectedPaperIds.has(paperId)) {
      // 더블클릭의 두 번째 click(e.detail >= 2)은 dblclick 핸들러에 넘긴다.
      // (우측 사이드바 접힘 상태에서 click #2가 상세 보기를 가로채던 버그 방지)
      if (e.detail >= 2 || state.rightSidebarStage === 1) {
        return;
      }
      openPaperByShelfDblclickAction(paperId);
      return;
    }
    state.selectedPaperIds.clear();
    state.selectedPaperIds.add(paperId);
    state.lastSelectedPaperId = paperId;
    updateSelectionUI();
    prefetchPaperDetail(paperId);
  });

  let lastShelfOpenPaperId = null;
  let lastShelfOpenAt = 0;
  async function openPaperByShelfDblclickAction(paperId) {
    const now = Date.now();
    if (lastShelfOpenPaperId === paperId && (now - lastShelfOpenAt) < 350) return;
    lastShelfOpenPaperId = paperId;
    lastShelfOpenAt = now;
    window._lastAutoPeekExpand = null;
    if (typeof window.cancelPendingAutoPeek === 'function') {
      window.cancelPendingAutoPeek();
    }

    const action = (typeof window.getShelfDblclickAction === 'function')
      ? window.getShelfDblclickAction()
      : 'read';
    if (action === 'read') {
      let paper = (state.papers || []).find(p => p.id === paperId);
      if (paper && !paper.is_missing && !paper.is_deleted) {
        if (typeof ensureFullPaperLoaded === 'function') {
          paper = await ensureFullPaperLoaded(paper);
        }
        if (typeof openReaderModal === 'function') {
          openReaderModal(paper);
          return;
        }
      }
    }
    openDetailModal(paperId);
  }
  window.openPaperByShelfDblclickAction = openPaperByShelfDblclickAction;

  // Middle-click on card -> open detail in a new adjacent workspace tab
  dom.paperGrid.addEventListener('auxclick', (e) => {
    if (e.button !== 1) return;
    if (e.target.closest('.card-marker-capsule')) return;
    const hit = getCardAndId(e.target);
    if (!hit) return;
    e.preventDefault();
    e.stopPropagation();
    if (window.WorkspaceTabs && typeof window.WorkspaceTabs.openNewTab === 'function') {
      window.WorkspaceTabs.openNewTab({ view: 'detail', detail: { paperId: hit.paperId } }, { insertAdjacent: true });
    }
  });

  // Double-click -> follows setting 'paperdana_shelf_dblclick_action' (default: 'read' = PDF 바로 읽기)
  dom.paperGrid.addEventListener('dblclick', async (e) => {
    if (e.target.closest('.card-marker-capsule')) return;
    if (state.currentView !== 'library') return;
    const hit = getCardAndId(e.target);
    if (!hit) return;
    e.preventDefault();
    await openPaperByShelfDblclickAction(hit.paperId);
  });
}

function createPaperCardElement(paper, layoutMode) {
  const mode = (typeof layoutMode === 'string') ? layoutMode : (layoutMode ? 'list' : 'card');
  const isListLayout = (mode === 'list');
  const isSheetLayout = (mode === 'sheet');
  const isRowLike = isListLayout || isSheetLayout;
  const isRecent = isPaperRecent(paper);
  const card = document.createElement('div');
  card.className = isSheetLayout ? 'paper-card sheet-row' : 'paper-card';
  if (isRecent) {
    card.classList.add('is-recent-paper');
  }
  if (paper.is_missing) {
    card.classList.add('card-missing');
  }
  if (paper.is_hidden) {
    card.classList.add('card-hidden');
  }
  card.setAttribute('data-id', paper.id);
  card.setAttribute('draggable', 'true');

  if (state.selectedPaperIds && state.selectedPaperIds.has(paper.id)) {
    card.classList.add('selected');
  }

  const rawCardYear = paper.year !== null && paper.year !== undefined ? String(paper.year).trim() : '';
  const isCardYearUnknown = !rawCardYear || rawCardYear.toLowerCase() === 'unknown' || rawCardYear === '미상' || rawCardYear === '연도 미상' || rawCardYear === '(연도 미상)';
  const yearDisplay = escapeHtml(isCardYearUnknown ? '(연도 미상)' : rawCardYear);
  const rawCardAuthors = typeof paper.authors === 'string' ? paper.authors.trim() : '';
  const isCardAuthorUnknown = !rawCardAuthors || rawCardAuthors.toLowerCase() === 'unknown' || rawCardAuthors === '저자 미상' || rawCardAuthors === '(저자 미상)';
  const authorDisplay = escapeHtml(isCardAuthorUnknown ? '(저자 미상)' : rawCardAuthors);
  const pagesDisplay = paper.page_count ? `${paper.page_count}p` : '';

  // Poster URL (Cache-busting with updated_at / file_hash + multi-library ?lib=)
  const rawPosterUrl = `/api/papers/${paper.id}/thumbnail?t=${encodeURIComponent(paper.updated_at || paper.file_hash || '')}`;
  const posterUrl = (window.PaperdanaCore && typeof window.PaperdanaCore.withLibParam === 'function')
    ? window.PaperdanaCore.withLibParam(rawPosterUrl)
    : rawPosterUrl;

  // Card Markers (star, heart, check, circle, cross)
  const hasMarkers = paper.is_starred || paper.is_favorite || paper.is_checked || paper.is_circle || paper.is_cross;

  // Inline Expanding Marker Capsule
  const markerCapsuleHtml = `
    <div class="card-marker-capsule ${hasMarkers ? 'has-markers' : 'no-markers'}">
      ${hasMarkers ? '' : `<span class="marker-empty-hint">${getMarkerSvg('plus')}</span>`}
      <div class="marker-collapsed-pills">
        ${paper.is_starred ? `<span class="marker-pill marker-star">${getMarkerSvg('star')}</span>` : ''}
        ${paper.is_favorite ? `<span class="marker-pill marker-heart">${getMarkerSvg('heart')}</span>` : ''}
        ${paper.is_circle ? `<span class="marker-pill marker-circle">${getMarkerSvg('circle')}</span>` : ''}
        ${paper.is_cross ? `<span class="marker-pill marker-cross">${getMarkerSvg('cross')}</span>` : ''}
        ${paper.is_checked ? `<span class="marker-pill marker-check">${getMarkerSvg('check')}</span>` : ''}
      </div>
      <div class="marker-expanded-bar">
        <button type="button" class="btn-capsule-marker ${paper.is_starred ? 'active' : ''}" data-marker="star">${getMarkerSvg('star')}</button>
        <button type="button" class="btn-capsule-marker ${paper.is_favorite ? 'active' : ''}" data-marker="heart">${getMarkerSvg('heart')}</button>
        <button type="button" class="btn-capsule-marker ${paper.is_circle ? 'active' : ''}" data-marker="circle">${getMarkerSvg('circle')}</button>
        <button type="button" class="btn-capsule-marker ${paper.is_cross ? 'active' : ''}" data-marker="cross">${getMarkerSvg('cross')}</button>
        <button type="button" class="btn-capsule-marker ${paper.is_checked ? 'active' : ''}" data-marker="check">${getMarkerSvg('check')}</button>
      </div>
    </div>
  `;

  const journalCite = formatCardVenue(paper);
  const nonRecentBadgesHtml = [
    paper.is_missing ? `<span class="badge-missing-indicator">${getMarkerSvg('missing')}</span>` : '',
    paper.is_hidden ? `<span class="badge-hidden-indicator">${getMarkerSvg('hidden')}</span>` : '',
    paper.is_deleted ? `<span class="badge-deleted-indicator" data-tooltip="휴지통">${getMarkerSvg('delete')}</span>` : ''
  ].join('');
  const statusBadgesHtml = [
    isRecent ? `<span class="badge-recent-indicator" title="최근 추가된 논문">${getMarkerSvg('flame')}</span>` : '',
    nonRecentBadgesHtml
  ].join('');
  const cardRecentRibbonHtml = isRecent
    ? `<span class="badge-recent-indicator badge-recent-corner-ribbon" title="최근 추가된 논문">${getMarkerSvg('flame')}</span>`
    : '';

  const sheetMarkersStripHtml = isSheetLayout ? `
    <div class="sheet-markers-strip">
      <button type="button" class="btn-capsule-marker btn-sheet-marker ${paper.is_starred ? 'active' : ''}" data-marker="star">${getMarkerSvg('star')}</button>
      <button type="button" class="btn-capsule-marker btn-sheet-marker ${paper.is_favorite ? 'active' : ''}" data-marker="heart">${getMarkerSvg('heart')}</button>
      <button type="button" class="btn-capsule-marker btn-sheet-marker ${paper.is_circle ? 'active' : ''}" data-marker="circle">${getMarkerSvg('circle')}</button>
      <button type="button" class="btn-capsule-marker btn-sheet-marker ${paper.is_cross ? 'active' : ''}" data-marker="cross">${getMarkerSvg('cross')}</button>
      <button type="button" class="btn-capsule-marker btn-sheet-marker ${paper.is_checked ? 'active' : ''}" data-marker="check">${getMarkerSvg('check')}</button>
    </div>
  ` : '';

  // 261108 PDF 인덱싱 계획 §7.2: '본문도' 검색에서 본문·주석이 일치한 카드에만 아이콘 칩 하나
  // 261209 서지 검색 강조 (A+B): 보이는 서지는 인라인 <mark> + 스마트 윈도잉, 비노출 서지만 일치 시 search-check 칩
  const metaSpec = getActiveMetaHighlightSpec();
  const hlMeta = (rawText, fieldName, isMultiline = false) => {
    const str = rawText === null || rawText === undefined ? '' : String(rawText);
    if (!str) return { html: '', attrs: '' };
    if (metaSpec && metaSpec.active && typeof getMetaHighlightTerms === 'function' && typeof highlightMetaTextHtml === 'function') {
      const terms = getMetaHighlightTerms(metaSpec, fieldName);
      if (terms.length) {
        const res = highlightMetaTextHtml(str, terms);
        if (res.hasHit) {
          return {
            html: res.html,
            attrs: ` data-meta-hl-field="${fieldName}" data-meta-hl-raw="${escapeHtml(str)}"${isMultiline ? ' data-meta-hl-multiline="1"' : ''}`
          };
        }
      }
    }
    return { html: escapeHtml(str), attrs: '' };
  };

  const rawTitleDisplay = paper.title || paper.filename;
  const titleHlField = paper.title ? 'title' : 'filename';
  const listTitleHl = hlMeta(rawTitleDisplay, titleHlField, false);
  const cardTitleHl = hlMeta(rawTitleDisplay, titleHlField, true);
  const authorHl = isCardAuthorUnknown
    ? { html: authorDisplay, attrs: '' }
    : hlMeta(rawCardAuthors, 'authors', false);
  const yearHl = isCardYearUnknown
    ? { html: yearDisplay, attrs: '' }
    : hlMeta(rawCardYear, 'year', false);
  const journalHl = journalCite ? hlMeta(journalCite, 'journal', false) : { html: '', attrs: '' };

  const bodyHitChipHtml = typeof buildBodyHitChipHtml === 'function' ? buildBodyHitChipHtml(paper) : '';
  const metaHitChipHtml = buildMetaHitChipHtml(paper, mode);
  const systemIndicatorsInner = buildSystemIndicatorsInner(paper, bodyHitChipHtml, isRowLike, metaHitChipHtml);
  const systemIndicatorsHtml = systemIndicatorsInner
    ? `<div class="card-system-indicators">${systemIndicatorsInner}</div>` : '';

  if (isSheetLayout && window.SheetView) {
    card.innerHTML = window.SheetView.renderRowInnerHtml(paper, {
      authorsText: rawCardAuthors,
      authorUnknown: isCardAuthorUnknown,
      yearText: rawCardYear,
      yearUnknown: isCardYearUnknown,
      journalCite,
      statusBadgesHtml,
      sheetMarkersStripHtml,
      markerCapsuleHtml,
      hasMarkers,
      systemIndicatorsHtml,
      docTypeLabels: DOC_TYPE_LABELS,
      languageLabels: LANGUAGE_LABELS,
      metaSpec
    });
  } else if (isListLayout) {
    card.innerHTML = `
      <div class="list-card-main">
        <div class="list-row-top">
          <div class="list-title-left">
            <div class="list-col-status">${statusBadgesHtml}</div>
            <div class="list-col-title">
              <span class="list-title-text"${listTitleHl.attrs}>${listTitleHl.html}</span>
            </div>
          </div>
          <div class="list-title-right">
            <div class="list-col-markers ${hasMarkers ? 'has-markers' : 'no-markers'}">
              ${markerCapsuleHtml}
            </div>
          </div>
        </div>
        <div class="list-row-bottom">
          <div class="list-meta-left">
            <span class="list-col-author list-author-text"${authorHl.attrs}>${authorHl.html}</span>
            <span class="list-meta-sep">•</span>
            <span class="list-col-year"${yearHl.attrs}>${yearHl.html}</span>
            ${journalCite ? `
              <span class="list-meta-sep">•</span>
              <span class="list-col-journal list-journal-text"${journalHl.attrs}>${journalHl.html}</span>
            ` : ''}
          </div>
          <div class="list-meta-right">
            <div class="list-col-system">
              ${systemIndicatorsHtml}
            </div>
          </div>
        </div>
      </div>
    `;
  } else {
    card.innerHTML = `
      ${cardRecentRibbonHtml}
      <div class="poster-wrapper">
        <div class="card-status-badges">
          ${nonRecentBadgesHtml}
        </div>
        ${markerCapsuleHtml}
        <img src="${posterUrl}" alt="${escapeHtml(paper.title || '논문')}" loading="lazy" decoding="async">
      </div>
      <div class="card-content">
        <h3 class="card-title"${cardTitleHl.attrs}>
          ${cardTitleHl.html}
        </h3>
        <div class="card-author-row">
          <span class="card-author"${authorHl.attrs}>${authorHl.html}</span>
          <span class="card-year-sep">•</span>
          <span class="card-year"${yearHl.attrs}>${yearHl.html}</span>
        </div>
        <div class="card-meta-row">
          ${journalCite ? `<p class="card-journal"${journalHl.attrs}>${journalHl.html}</p>` : `<span class="card-journal-empty"></span>`}
          ${systemIndicatorsHtml}
        </div>
      </div>
    `;
  }

  // 카드 이벤트(클릭·더블클릭·우클릭·마커·드래그·이미지 폴백)는 initPaperGridDelegation()이
  // 부모 #paperGrid 1곳에서 일괄 위임 처리하므로 카드별 리스너를 중복 부착하지 않는다.
  return card;
}

function getActiveViewLayout() {
  return localStorage.getItem('paperdana_view_layout') || state.settings?.view_layout || 'card';
}

function renderNextGridChunk() {
  if (!currentGridPapers || renderedCardCount >= currentGridPapers.length) {
    if (gridSentinel && gridSentinel.parentNode) {
      gridSentinel.remove();
    }
    return;
  }

  const activeLayout = dom.paperGrid.classList.contains('view-layout-sheet')
    ? 'sheet'
    : (dom.paperGrid.classList.contains('view-layout-list') ? 'list' : 'card');
  const nextBatch = currentGridPapers.slice(renderedCardCount, renderedCardCount + SUBSEQUENT_GRID_CHUNK_SIZE);
  const fragment = document.createDocumentFragment();

  nextBatch.forEach(paper => {
    const card = createPaperCardElement(paper, activeLayout);
    fragment.appendChild(card);
  });

  if (gridSentinel && gridSentinel.parentNode === dom.paperGrid) {
    dom.paperGrid.insertBefore(fragment, gridSentinel);
  } else {
    dom.paperGrid.appendChild(fragment);
  }

  renderedCardCount += nextBatch.length;
  scheduleSmartSearchWindowing();

  if (renderedCardCount >= currentGridPapers.length) {
    if (gridScrollObserver) {
      gridScrollObserver.disconnect();
      gridScrollObserver = null;
    }
    if (gridSentinel && gridSentinel.parentNode) {
      gridSentinel.remove();
    }
  }
}

function renderGrid(papers, opts = {}) {
  if (gridScrollObserver) {
    gridScrollObserver.disconnect();
    gridScrollObserver = null;
  }
  if (window.SheetView && !(opts && opts.preservePopover)) {
    window.SheetView.closeColumnPickerPopover();
  }
  dom.paperGrid.innerHTML = '';
  currentGridPapers = papers || [];

  const activeLayout = getActiveViewLayout();
  const isSheetLayout = (activeLayout === 'sheet');
  const isListLayout = (activeLayout === 'list');
  const isRowLike = isListLayout || isSheetLayout;
  const hasBodyHitCol = isRowLike && listBodyHitColumnActive();
  const hasMetaHitCol = isRowLike && listMetaHitColumnActive(activeLayout);
  const hitColCount = (hasBodyHitCol ? 1 : 0) + (hasMetaHitCol ? 1 : 0);

  dom.paperGrid.classList.toggle('view-layout-list', isListLayout);
  dom.paperGrid.classList.toggle('view-layout-sheet', isSheetLayout);
  if (dom.libraryView) dom.libraryView.classList.toggle('is-sheet-mode', isSheetLayout);
  // v0.10.9 + 261209: 리스트/시트형 검색 중 일치 칩 열이 있으면 마커도 비킨다 (1열 = 23px, 2열 = 46px)
  dom.paperGrid.classList.toggle('has-bodyhit-column', hitColCount === 1);
  dom.paperGrid.classList.toggle('has-dual-hit-columns', hitColCount >= 2);
  renderedCardCount = 0;

  // 현재 필터/검색 결과 화면에 표시되는 논문만 선택 상태를 유지하고, 보이지 않게 된 논문은 안전하게 선택 해제
  if (state.selectedPaperIds && state.selectedPaperIds.size > 0) {
    const currentIdSet = new Set(currentGridPapers.map(p => p.id));
    for (const selId of Array.from(state.selectedPaperIds)) {
      if (!currentIdSet.has(selId)) {
        state.selectedPaperIds.delete(selId);
      }
    }
    if (typeof updateSelectionUI === 'function') updateSelectionUI();
  }

  if (currentGridPapers.length === 0) {
    if (dom.paperGrid) {
      dom.paperGrid.style.display = 'none';
      dom.paperGrid.style.removeProperty('--sheet-grid-cols');
    }
    dom.emptyState.style.display = 'block';
    const emptyResetBtn = document.getElementById('btnEmptyStateResetFilter');
    if (emptyResetBtn) {
      const hasFilter = !!(state.searchQuery && state.searchQuery.trim()) || (state.selectedMarkers && state.selectedMarkers.size > 0);
      emptyResetBtn.disabled = !hasFilter;
    }
    return;
  }

  if (dom.paperGrid) dom.paperGrid.style.display = '';
  dom.emptyState.style.display = 'none';

  if (isSheetLayout && window.SheetView) {
    window.SheetView.applyGridCssVars(dom.paperGrid, hitColCount);
    const headerEl = window.SheetView.renderHeaderElement(state.sortBy);
    dom.paperGrid.appendChild(headerEl);
    window.SheetView.attachHeaderListeners(dom.paperGrid, headerEl, hitColCount, {
      getCurrentSort: () => state.sortBy,
      getPapers: () => currentGridPapers,
      getCellContext: () => ({ docTypeLabels: DOC_TYPE_LABELS, languageLabels: LANGUAGE_LABELS }),
      onSortChange: (nextSort) => {
        state.sortBy = nextSort;
        try { localStorage.setItem('paperdana_default_sort', nextSort); } catch (_) { }
        if (state.settings) state.settings.default_sort = nextSort;
        if (dom.sortSelect) dom.sortSelect.value = nextSort;
        if (dom.settingDefaultSort) dom.settingDefaultSort.value = nextSort;
        if (typeof updateQuickSortFABUI === 'function') updateQuickSortFABUI();
        loadPapers();
      },
      onColumnsChanged: () => {
        if (state.papers) {
          const prevTop = dom.paperGrid ? dom.paperGrid.scrollTop : 0;
          const prevLeft = dom.paperGrid ? dom.paperGrid.scrollLeft : 0;
          renderGrid(state.papers, { preservePopover: true });
          if (dom.paperGrid) {
            dom.paperGrid.scrollTop = prevTop;
            dom.paperGrid.scrollLeft = prevLeft;
          }
        }
      }
    });
  } else {
    dom.paperGrid.style.removeProperty('--sheet-grid-cols');
  }

  // 스크롤 복원 위치가 있을 경우 복원에 충분한 카드 수 선행 계산 (클램핑 방지)
  // 단, 실제 복원이 일어나는 서재 화면에서만 의미가 있으므로 같은 조건을 쓴다.
  let initialLimit = INITIAL_GRID_CHUNK_SIZE;
  const gridSavedScrollTop = (typeof window.getActiveLibraryScrollTop === 'function')
    ? window.getActiveLibraryScrollTop()
    : (state.libraryScrollTop || 0);
  if (state.currentView === 'library' && gridSavedScrollTop > 0) {
    const estimatedNeeded = Math.ceil(gridSavedScrollTop / 220) * 6 + 40;
    initialLimit = Math.min(currentGridPapers.length, Math.max(INITIAL_GRID_CHUNK_SIZE, estimatedNeeded));
  }

  const initialBatch = currentGridPapers.slice(0, initialLimit);
  const fragment = document.createDocumentFragment();
  initialBatch.forEach(paper => {
    const card = createPaperCardElement(paper, activeLayout);
    fragment.appendChild(card);
  });
  dom.paperGrid.appendChild(fragment);
  renderedCardCount = initialBatch.length;
  scheduleSmartSearchWindowing();
  ensurePaperGridWindowingObserver();

  // 남은 카드가 있다면 센서 감시자 부착 (화면 하단 600px 전 미리 청크 로드)
  if (renderedCardCount < currentGridPapers.length) {
    if (!gridSentinel) {
      gridSentinel = document.createElement('div');
      gridSentinel.id = 'gridSentinel';
      gridSentinel.className = 'grid-sentinel';
      gridSentinel.style.cssText = 'grid-column: 1 / -1; width: 100%; height: 2px; visibility: hidden; pointer-events: none;';
    }
    dom.paperGrid.appendChild(gridSentinel);

    const scrollContainer = isSheetLayout ? dom.paperGrid : (document.querySelector('.main-content') || null);
    gridScrollObserver = new IntersectionObserver((entries) => {
      for (const entry of entries) {
        if (entry.isIntersecting) {
          renderNextGridChunk();
          break;
        }
      }
    }, {
      root: scrollContainer,
      rootMargin: '600px 0px 600px 0px',
      threshold: 0
    });

    gridScrollObserver.observe(gridSentinel);
  }
}


/* ==========================================================================
   Detail Modal Logic
   ========================================================================== */
const DOC_TYPE_LABELS = {
  article: '학술지 논문',
  journal: '학술지 논문',
  book_chapter: '단행본 내 논문',
  book: '단행본',
  conference: '학회 발표문',
  thesis: '학위 논문',
  report: '연구 보고서',
  other: '기타 자료'
};

// 언어 표시용 라벨 맵. 저장값은 백엔드 SSOT(language_normalizer)에서 ISO 639-1 코드로
// 정규화되므로 여기서는 코드 → 한글 표기만 담당한다.
const LANGUAGE_LABELS = {
  ko: '한국어',
  en: '영어',
  ja: '일본어',
  zh: '중국어',
  fr: '프랑스어',
  de: '독일어',
  es: '스페인어',
  ru: '러시아어',
  it: '이탈리아어',
  pt: '포르투갈어',
  ar: '아랍어',
  vi: '베트남어',
  th: '태국어',
  mn: '몽골어',
  id: '인도네시아어',
  tr: '튀르키예어',
  nl: '네덜란드어',
  pl: '폴란드어',
  sv: '스웨덴어'
};

let isOpeningDetailModal = false;
let detailModalReqSeq = 0;
let closeDetailFallbackTimer = null;

async function openDetailModal(paperId, pushHistory = true, forceRefresh = false, originCollectionId = undefined) {
  if (!forceRefresh && window.WorkspaceTabs && typeof window.WorkspaceTabs.activateSingletonTabIfOpen === 'function') {
    if (window.WorkspaceTabs.activateSingletonTabIfOpen('detail', { paperId })) return;
  }
  if (closeDetailFallbackTimer) {
    clearTimeout(closeDetailFallbackTimer);
    closeDetailFallbackTimer = null;
  }
  if (typeof cancelPendingAutoPeek === 'function') {
    cancelPendingAutoPeek();
  }
  const isTabSwitchingNow = !!(window.WorkspaceTabs && typeof window.WorkspaceTabs.isSwitching === 'function' && window.WorkspaceTabs.isSwitching());
  if (!forceRefresh && !isTabSwitchingNow && originCollectionId === undefined && state.currentView === 'detail' && state.selectedPaper && state.selectedPaper.id === paperId && !isOpeningDetailModal) {
    return;
  }
  const reqSeq = ++detailModalReqSeq;
  isOpeningDetailModal = true;

  // Flush pending detail notes before switching to another paper
  if (state.selectedPaper && (detailNotesDebounceTimer || detailNotesMode === 'edit')) {
    await saveDetailNotesImmediate();
    if (reqSeq !== detailModalReqSeq) return;
  }

  // 서가 선택을 풀 때 자동 펼치기의 '선택 0건이면 접기'가 돌면 상세 진입 직전에 사이드바가 접혔다 다시 펼쳐진다.
  // 상세 사이드바 규칙(onDetailOpened)이 대신 정하므로 이 순간에는 접지 않는다 (v0.10.3)
  state.suppressAutoPeekRestore = true;
  clearCardSelection();
  state.suppressAutoPeekRestore = false;
  resetConnectedResourceDrawers();

  const mainContent = getLibraryScrollContainer();
  if (state.currentView === 'library' && mainContent) {
    if (typeof window.setActiveLibraryScrollTop === 'function') {
      window.setActiveLibraryScrollTop(mainContent.scrollTop);
    } else {
      state.libraryScrollTop = mainContent.scrollTop;
    }
  }

  if (state.currentView === 'settings') {
    if (reqSeq === detailModalReqSeq) isOpeningDetailModal = false;
    const allowed = confirmLeaveSettingsIfDirty(() => {
      if (typeof rollbackThemePreview === 'function') rollbackThemePreview();
      switchView('detail', false);
      openDetailModal(paperId, pushHistory, forceRefresh, originCollectionId);
    });
    if (!allowed) return;
    return;
  }

  try {
    let paper = null;
    if (!forceRefresh) {
      paper = await consumePrefetchedPaperDetail(paperId);
      if (reqSeq !== detailModalReqSeq) return;
    } else {
      paperDetailPrefetchCache.delete(Number(paperId));
    }
    if (!paper) {
      const res = await fetch(`/api/papers/${paperId}`);
      if (reqSeq !== detailModalReqSeq) return;
      if (!res.ok) {
        let errDetail = `HTTP ${res.status}`;
        try {
          const errJson = await res.json();
          if (errJson && errJson.detail) errDetail = errJson.detail;
        } catch (_) { }
        throw new Error(errDetail);
      }
      paper = await res.json();
      if (reqSeq !== detailModalReqSeq) return;
    }
    state.selectedPaper = paper;

    // (R1) 커스텀 마커 툴팁 라벨 및 활성 상태 동기화 + 숨기기 버튼
    const mLabels = state.settings?.marker_labels || {};
    if (dom.toggleStarBtn) {
      dom.toggleStarBtn.setAttribute('data-tooltip', mLabels.star || '중요');
      dom.toggleStarBtn.classList.toggle('active', !!paper.is_starred);
    }
    if (dom.toggleHeartBtn) {
      dom.toggleHeartBtn.setAttribute('data-tooltip', mLabels.heart || '즐겨찾기');
      dom.toggleHeartBtn.classList.toggle('active', !!paper.is_favorite);
    }
    if (dom.toggleCircleBtn) {
      dom.toggleCircleBtn.setAttribute('data-tooltip', mLabels.circle || '완료');
      dom.toggleCircleBtn.classList.toggle('active', !!paper.is_circle);
    }
    if (dom.toggleCrossBtn) {
      dom.toggleCrossBtn.setAttribute('data-tooltip', mLabels.cross || '보류');
      dom.toggleCrossBtn.classList.toggle('active', !!paper.is_cross);
    }
    if (dom.toggleCheckBtn) {
      dom.toggleCheckBtn.setAttribute('data-tooltip', mLabels.check || '재검토');
      dom.toggleCheckBtn.classList.toggle('active', !!paper.is_checked);
    }
    if (dom.toggleHideBtn) {
      const isHidden = !!paper.is_hidden;
      dom.toggleHideBtn.classList.toggle('active', isHidden);
      dom.toggleHideBtn.setAttribute('data-tooltip', isHidden ? '숨김 해제' : '숨기기');
      dom.toggleHideBtn.onclick = async (e) => {
        e.stopPropagation();
        await toggleHidePaper(paper.id);
      };
    }

    // (R2) 표지 포스터 (너비 100%, 첫 페이지 원본 비율 유지)
    if (dom.detailPosterCard && dom.detailPosterImg) {
      if (paper.thumbnail_path) {
        const rawDetailPoster = `/api/papers/${paper.id}/thumbnail?t=${encodeURIComponent(paper.updated_at || paper.file_hash || Date.now())}`;
        dom.detailPosterImg.src = (window.PaperdanaCore && typeof window.PaperdanaCore.withLibParam === 'function')
          ? window.PaperdanaCore.withLibParam(rawDetailPoster)
          : rawDetailPoster;
        dom.detailPosterCard.style.display = 'block';
        dom.detailPosterImg.onerror = () => {
          dom.detailPosterCard.style.display = 'none';
        };
      } else {
        dom.detailPosterCard.style.display = 'none';
      }
    }

    // (R4) 부가 서지정보 (캡슐 없이 일반 텍스트 동일 서식, 빈 데이터 및 (미확인)은 '-')
    if (dom.detailDocType) {
      const dt = paper.doc_type;
      if (!dt || dt === 'unverified' || dt === '(미확인)' || dt === 'unknown') {
        dom.detailDocType.textContent = '-';
      } else {
        dom.detailDocType.textContent = DOC_TYPE_LABELS[dt] || dt;
      }
    }
    if (dom.detailLanguage) {
      // 정규화된 코드는 한글 라벨로, 미등록 값은 원문 그대로 노출한다(정보 손실 방지).
      const langCode = (paper.language || '').trim().toLowerCase();
      dom.detailLanguage.textContent = langCode ? (LANGUAGE_LABELS[langCode] || paper.language.trim()) : '-';
    }
    let detailExtra = {};
    if (paper.extra_meta) {
      if (typeof paper.extra_meta === 'object') {
        detailExtra = paper.extra_meta;
      } else {
        try { detailExtra = JSON.parse(paper.extra_meta) || {}; } catch (_) { detailExtra = {}; }
      }
    }
    const detailTranslatorVal = String(detailExtra.translator || '').trim();
    const detailPublishCityVal = String(detailExtra.publish_city || '').trim();
    const detailIsbnVal = String(paper.isbn || '').trim();
    const rawDetailDtype = String(paper.doc_type || '').trim().toLowerCase();
    const isDetailBookLike = (rawDetailDtype === 'book' || rawDetailDtype === 'monograph' || rawDetailDtype === 'book_chapter');

    if (dom.detailTranslatorRow && dom.detailTranslator) {
      dom.detailTranslatorRow.style.display = detailTranslatorVal ? '' : 'none';
      dom.detailTranslator.textContent = detailTranslatorVal || '-';
    }
    if (dom.detailPublishCityRow && dom.detailPublishCity) {
      dom.detailPublishCityRow.style.display = detailPublishCityVal ? '' : 'none';
      dom.detailPublishCity.textContent = detailPublishCityVal || '-';
    }
    if (dom.detailIsbnRow && dom.detailIsbn) {
      dom.detailIsbnRow.style.display = (detailIsbnVal || isDetailBookLike) ? '' : 'none';
      dom.detailIsbn.textContent = detailIsbnVal || '-';
    }
    if (dom.detailTranslatorInline) {
      if (detailTranslatorVal) {
        dom.detailTranslatorInline.textContent = `(${detailTranslatorVal} 역)`;
        dom.detailTranslatorInline.style.display = 'inline';
      } else {
        dom.detailTranslatorInline.textContent = '';
        dom.detailTranslatorInline.style.display = 'none';
      }
    }
    const extLinkSvg = `${lucideIcon('external-link', `class="external-link-icon" width="13" height="13" style="vertical-align: middle; margin-left: 2px; flex-shrink: 0;"`)}`;
    if (dom.detailDoi) {
      if (paper.doi && paper.doi.trim()) {
        dom.detailDoi.innerHTML = `<a href="https://doi.org/${encodeURIComponent(paper.doi.trim())}" target="_blank" rel="noopener noreferrer" class="detail-link" style="color: var(--accent-blue); text-decoration: none;">${escapeHtml(paper.doi.trim())} ${extLinkSvg}</a>`;
      } else {
        dom.detailDoi.textContent = '-';
      }
    }
    if (dom.detailUrl) {
      const rawUrl = paper.url || '';
      if (rawUrl.trim()) {
        const urlList = rawUrl.split(/[\r\n,;]+/).map(u => u.trim()).filter(Boolean);
        if (urlList.length > 0) {
          // [v0.8.85] URL 은 한 줄에 하나가 원칙.
          // 종전에는 인라인 style 로 align-items:flex-end + text-align:right +
          // word-break:break-all 을 줬다. 그 결과 (a) 오른쪽 정렬로 보이고
          // (b) 아무 글자에서나 줄이 바뀌어 URL 하나가 2줄이 되고
          // (c) 아이콘이 줄바꿈에 함께 끌려갔다.
          // → 정렬·줄바꿈은 전부 CSS(.detail-kv-row .kv-val a)가 소유한다.
          //   여기서는 '텍스트를 span 으로 감싸는 것'만 한다. flex 자식인
          //   익명 텍스트 상자에는 text-overflow:ellipsis 가 적용되지 않기
          //   때문에, 말줄임이 동작하려면 실제 요소로 감싸야 한다.
          dom.detailUrl.innerHTML = `<div class="detail-urls-column">` +
            urlList.map(u => {
              const fullHref = (u.startsWith('http://') || u.startsWith('https://')) ? u : `https://${u}`;
              let displayUrl = u;
              try {
                const parsed = new URL(fullHref);
                displayUrl = parsed.hostname + (parsed.pathname !== '/' ? parsed.pathname : '');
              } catch (_) { /* 파싱 실패 시 원문 그대로 */ }
              // 말줄임은 CSS 가 처리하므로 여기서 글자수를 자르지 않는다.
              // (자를 필요가 없는데 자르면 툴팁과 본문이 달라진다)
              return `<a href="${escapeHtml(fullHref)}" target="_blank" rel="noopener noreferrer" class="detail-link"><span class="detail-link-text">${escapeHtml(displayUrl)}</span>${extLinkSvg}</a>`;
            }).join('') +
            `</div>`;
        } else {
          dom.detailUrl.textContent = '-';
        }
      } else {
        dom.detailUrl.textContent = '-';
      }
    }

    // (R5) PDF 파일 정보 ('파일 이름', 단위 '쪽', 전체 SHA-256 해시)
    const detailMetaSpec = getActiveMetaHighlightSpec();
    const setDetailHighlightedText = (elNode, rawVal, fieldName, fallback = '') => {
      if (!elNode) return;
      const str = (rawVal !== null && rawVal !== undefined && String(rawVal).trim()) ? String(rawVal) : '';
      if (!str) {
        elNode.textContent = fallback;
        return;
      }
      if (detailMetaSpec && detailMetaSpec.active && typeof getMetaHighlightTerms === 'function' && typeof highlightMetaTextHtml === 'function') {
        const terms = getMetaHighlightTerms(detailMetaSpec, fieldName);
        if (terms.length) {
          const hl = highlightMetaTextHtml(str, terms);
          if (hl.hasHit) {
            elNode.innerHTML = hl.html;
            return;
          }
        }
      }
      elNode.textContent = str;
    };
    setDetailHighlightedText(dom.detailFilename, paper.filename, 'filename', '-');
    if (dom.detailPages) {
      const pCount = paper.page_count || paper.total_pages;
      dom.detailPages.textContent = pCount ? `${pCount}쪽` : '-';
    }
    const detailSizeEl = dom.detailSize || document.getElementById('detailSize');
    if (detailSizeEl) {
      const sizeBytes = paper.file_size || 0;
      if (sizeBytes > 0) {
        if (sizeBytes >= 1048576) {
          detailSizeEl.textContent = `${(sizeBytes / (1024 * 1024)).toFixed(2)} MB`;
        } else if (sizeBytes >= 1024) {
          detailSizeEl.textContent = `${(sizeBytes / 1024).toFixed(1)} KB`;
        } else {
          detailSizeEl.textContent = `${sizeBytes} B`;
        }
      } else {
        detailSizeEl.textContent = '-';
      }
    }
    if (dom.detailFileHash) {
      dom.detailFileHash.textContent = paper.file_hash || '-';
    }

    // 파일 내 주석(형광펜·밑줄·스티키노트·잉크) 유무.
    // has_pdf_annotations 는 0/1 정수이며, 스캔 전이면 0 으로 남는다.
    renderDetailFileAnnotations(paper);

    const detailPdfMetaStatusEl = dom.detailPdfMetaStatus || document.getElementById('detailPdfMetaStatus');
    if (detailPdfMetaStatusEl) {
      const status = paper.pdf_meta_status || 'none';
      let statusText = '-';
      let statusColor = '';
      let statusTip = '';
      if (status === 'synced') {
        // '동기화됨'은 상시 양방향 동기화로 오해되므로 쓰지 않는다.
        // 다만 '이후 미반영'을 상시로 붙이면 방금 주입해 저장한 직후에도
        // "반영되지 않았다"로 읽혀 정반대 오해를 만든다(사용자 지적).
        // 따라서 상태 자체는 단정적으로 적고, 시점·해제 조건은 툴팁으로 내린다.
        statusText = 'PDF에 반영됨';
        statusColor = 'var(--accent-color, #3b82f6)';
        statusTip = '마지막 서지정보 저장 시 PDF 내부 메타데이터로 주입되었습니다. 이후 PDF 주입 없이 서지정보를 수정하면 이 표시는 미반영으로 바뀝니다.';
      } else if (status === 'external') {
        statusText = 'PDF에 미반영';
        statusColor = '';
        statusTip = 'PDF 내부 서지정보가 현재 DB 값과 다릅니다. 서지 수정에서 PDF 주입을 체크해 저장하면 맞출 수 있습니다.';
      } else if (status === 'protected') {
        statusText = '수정 불가 (보호 문서)';
        // v0.10.2: 고장이 아니라 할 수 없는 일이 있다는 '주의' → 호박 (본문 색인 카드의 텍스트 없음·암호와 같은 규칙)
        statusColor = 'var(--warning-amber-text)';
        statusTip = '암호화·서명 등으로 보호된 PDF라 내부 메타데이터를 쓸 수 없습니다.';
      } else {
        statusText = '-';
        statusTip = 'PDF 내부 서지정보 유무를 아직 판정하지 않았습니다.';
      }
      detailPdfMetaStatusEl.textContent = statusText;
      detailPdfMetaStatusEl.style.color = statusColor;
      detailPdfMetaStatusEl.setAttribute('data-tooltip', statusTip);
    }

    // (R6) Paperdana DB 등록 정보 (DB ID, 등록일시, 수정일시, 썸네일 전체 파일명)
    if (dom.detailDbId) {
      dom.detailDbId.textContent = (paper.id !== undefined && paper.id !== null) ? String(paper.id) : '-';
    }
    if (dom.detailDbUid) {
      // uid 는 스키마 v2 에서 도입된 불변 UUIDv4. 라이브러리 간 병합·이동에도 유지된다.
      const uidVal = (typeof paper.uid === 'string') ? paper.uid.trim() : '';
      dom.detailDbUid.textContent = uidVal || '-';
      dom.detailDbUid.setAttribute('data-tooltip', uidVal || 'UID 없음');
    }
    if (dom.detailDbCreatedAt) dom.detailDbCreatedAt.textContent = formatDateTimeString(paper.created_at) || '-';
    if (dom.detailDbUpdatedAt) dom.detailDbUpdatedAt.textContent = formatDateTimeString(paper.updated_at) || '-';
    if (dom.detailDbThumbnail) {
      if (paper.thumbnail_path && paper.thumbnail_path.trim()) {
        const thumbName = paper.thumbnail_path.split(/[\\/]/).pop() || paper.thumbnail_path;
        dom.detailDbThumbnail.textContent = thumbName;
      } else {
        dom.detailDbThumbnail.textContent = '-';
      }
    }

    // (L1) 제목 & 부제목 (부제 없을 시 영역 미표시)
    setDetailHighlightedText(dom.detailTitle, paper.title || paper.filename, paper.title ? 'title' : 'filename', '');
    if (dom.detailSubtitle) {
      if (typeof paper.subtitle === 'string' && paper.subtitle.trim()) {
        setDetailHighlightedText(dom.detailSubtitle, paper.subtitle.trim(), 'subtitle', '');
        dom.detailSubtitle.style.display = 'block';
      } else {
        dom.detailSubtitle.textContent = '';
        dom.detailSubtitle.style.display = 'none';
      }
    }

    // (L2) 서지 메타 바: 저자명 • 연도[월] • 학술지명[권호] • 발행처 (카드/캡슐 없음)
    const isDetailUnknownAuthor = (v) => (typeof isUnknownAuthorValue === 'function'
      ? isUnknownAuthorValue(v)
      : (!v || !String(v).trim() || String(v).trim().toLowerCase() === 'unknown' || String(v).trim() === '저자 미상' || String(v).trim() === '(저자 미상)'));
    const authorList = typeof splitAuthors === 'function'
      ? splitAuthors(paper.authors)
      : (!isDetailUnknownAuthor(paper.authors) ? paper.authors.trim().split(',').map(a => a.trim()).filter(a => !isDetailUnknownAuthor(a)) : []);
    let hasAuthors = false;
    if (dom.detailAuthorChips) {
      dom.detailAuthorChips.innerHTML = '';
      if (authorList.length > 0) {
        authorList.forEach((authorName, idx) => {
          if (idx > 0) {
            dom.detailAuthorChips.appendChild(document.createTextNode(', '));
          }
          const aLink = document.createElement('span');
          aLink.className = 'author-link';
          setDetailHighlightedText(aLink, authorName, 'authors', authorName);
          aLink.setAttribute('data-tooltip', `'author:${authorName}'(으)로 검색`);
          aLink.addEventListener('click', (e) => {
            e.stopPropagation();
            filterByAuthor(authorName);
          });
          dom.detailAuthorChips.appendChild(aLink);
        });
        hasAuthors = true;
      }
      if (!hasAuthors) {
        const unknownSpan = document.createElement('span');
        unknownSpan.className = 'author-link';
        unknownSpan.textContent = '(저자 미상)';
        dom.detailAuthorChips.appendChild(unknownSpan);
      }
    }

    // 발행연도 및 월 ('2024' 또는 '2024. 12', 미상일 때 '(연도 미상)') -> year: 검색 연동
    const rawDetailYear = paper.year !== null && paper.year !== undefined ? String(paper.year).trim() : '';
    const isDetailUnknownYear = !rawDetailYear || rawDetailYear.toLowerCase() === 'unknown' || rawDetailYear === '미상' || rawDetailYear === '연도 미상' || rawDetailYear === '(연도 미상)';
    const validDetailYear = isDetailUnknownYear ? '' : rawDetailYear;
    const dateStr = formatBiblioYear(validDetailYear, paper.month) || '(연도 미상)';
    if (dom.detailYear) {
      if (validDetailYear) {
        setDetailHighlightedText(dom.detailYear, dateStr, 'year', dateStr);
      } else {
        dom.detailYear.textContent = dateStr;
      }
      dom.detailYear.style.display = 'inline';
      if (validDetailYear) {
        dom.detailYear.setAttribute('data-tooltip', `'year:${validDetailYear}'(으)로 검색`);
        dom.detailYear.onclick = (e) => {
          e.stopPropagation();
          filterByYear(validDetailYear);
        };
      } else {
        dom.detailYear.removeAttribute('data-tooltip');
        dom.detailYear.onclick = null;
      }
    }

    // 학술지 및 권호 (서가 페이지와 일관된 표기: '인문논총 5', '행정연구 3-2') -> journal: 및 vol: 검색 분리 연동
    const journalName = isDetailBookLike
      ? String(paper.journal || '').trim()
      : (paper.journal || paper.tags || '').trim();
    const cleanVol = cleanJournalNumber(paper.volume);
    const cleanIssue = cleanJournalNumber(paper.issue);
    let volPart = '';
    if (cleanVol && cleanIssue) {
      volPart = (cleanVol === cleanIssue && parseInt(cleanVol, 10) >= 7) ? cleanVol : `${cleanVol}-${cleanIssue}`;
    } else if (cleanVol) {
      volPart = cleanVol;
    } else if (cleanIssue) {
      volPart = cleanIssue;
    }

    const hasJournalOrVol = Boolean(journalName || volPart);
    if (dom.detailJournalVol) {
      dom.detailJournalVol.style.display = hasJournalOrVol ? 'inline-flex' : 'none';
    }

    if (dom.detailJournalName) {
      if (journalName) {
        setDetailHighlightedText(dom.detailJournalName, journalName, 'journal_name', journalName);
      } else {
        dom.detailJournalName.textContent = volPart ? '' : '-';
      }
      dom.detailJournalName.style.display = (journalName || !volPart) ? 'inline' : 'none';
      if (journalName) {
        dom.detailJournalName.setAttribute('data-tooltip', `'journal:${journalName}'(으)로 검색`);
        dom.detailJournalName.onclick = (e) => {
          e.stopPropagation();
          filterByJournal(journalName);
        };
      } else {
        dom.detailJournalName.removeAttribute('data-tooltip');
        dom.detailJournalName.onclick = null;
      }
    }

    if (dom.detailVolIssue) {
      if (volPart) {
        setDetailHighlightedText(dom.detailVolIssue, volPart, 'volume', volPart);
        dom.detailVolIssue.style.display = 'inline';
        const volTooltip = journalName ? `'journal:${journalName} vol:${volPart}'(으)로 검색` : `'vol:${volPart}'(으)로 검색`;
        dom.detailVolIssue.setAttribute('data-tooltip', volTooltip);
        dom.detailVolIssue.onclick = (e) => {
          e.stopPropagation();
          filterByJournalAndVol(journalName, volPart);
        };
      } else {
        dom.detailVolIssue.textContent = '';
        dom.detailVolIssue.style.display = 'none';
        dom.detailVolIssue.removeAttribute('data-tooltip');
        dom.detailVolIssue.onclick = null;
      }
    }

    // 발행처 -> publisher: 검색 연동 (단행본·편저일 때 출판도시가 있으면 '출판도시: 발행처' 표기)
    const rawPubName = (paper.publisher || '').trim();
    const pubDisplayText = (isDetailBookLike && detailPublishCityVal && rawPubName)
      ? `${detailPublishCityVal}: ${rawPubName}`
      : (rawPubName || (isDetailBookLike ? detailPublishCityVal : ''));
    if (dom.detailPublisher) {
      if (pubDisplayText) {
        setDetailHighlightedText(dom.detailPublisher, pubDisplayText, 'publisher', pubDisplayText);
        dom.detailPublisher.style.display = 'inline';
        if (rawPubName) {
          dom.detailPublisher.setAttribute('data-tooltip', `'publisher:${rawPubName}'(으)로 검색`);
          dom.detailPublisher.onclick = (e) => {
            e.stopPropagation();
            filterByPublisher(rawPubName);
          };
        } else {
          dom.detailPublisher.removeAttribute('data-tooltip');
          dom.detailPublisher.onclick = null;
        }
      } else {
        dom.detailPublisher.style.display = 'none';
        dom.detailPublisher.removeAttribute('data-tooltip');
        dom.detailPublisher.onclick = null;
      }
    }

    // 구분점(•) 제어
    if (dom.detailPubSep0) {
      dom.detailPubSep0.style.display = (dateStr || hasJournalOrVol || pubDisplayText) ? 'inline' : 'none';
    }
    if (dom.detailPubSep1) {
      dom.detailPubSep1.style.display = (dateStr && (hasJournalOrVol || pubDisplayText)) ? 'inline' : 'none';
    }
    if (dom.detailPubSep2) {
      dom.detailPubSep2.style.display = (hasJournalOrVol && pubDisplayText) ? 'inline' : 'none';
    }

    // (L5) 주제어 키워드 칩
    if (dom.detailKeywordsChips && dom.detailKeywordsRow) {
      dom.detailKeywordsChips.innerHTML = '';
      const rawKeywords = paper.keywords || '';
      if (rawKeywords) {
        const kwList = rawKeywords.split(',').map(k => k.trim()).filter(Boolean);
        kwList.forEach(kw => {
          const chip = document.createElement('span');
          chip.className = 'keyword-chip';
          setDetailHighlightedText(chip, kw, 'keywords', kw);
          chip.setAttribute('data-tooltip', `'${kw}'(으)로 검색`);
          chip.addEventListener('click', (e) => {
            e.stopPropagation();
            filterBySubjectKeyword(kw);
          });
          dom.detailKeywordsChips.appendChild(chip);
        });
        dom.detailKeywordsRow.style.display = 'flex';
      } else {
        dom.detailKeywordsRow.style.display = 'none';
      }
    }

    // (L6) 초록 — 데이터가 있을 때만 섹션 표시 (키워드·모바일 상세와 통일)
    const absBox = dom.detailAbstractBox || document.getElementById('detailAbstractBox');
    const cleanAbstract = (paper.abstract || '').trim();
    if (absBox) {
      absBox.style.display = cleanAbstract ? '' : 'none';
    }
    if (dom.detailAbstract) {
      setDetailHighlightedText(dom.detailAbstract, cleanAbstract, 'abstract', '');
    }

    // Download button link in PDF file info card
    if (dom.btnDownloadPdf) {
      if (paper.is_missing) {
        dom.btnDownloadPdf.style.opacity = '0.45';
        dom.btnDownloadPdf.removeAttribute('href');
        dom.btnDownloadPdf.setAttribute('data-tooltip', '파일 누락으로 다운로드 불가');
        dom.btnDownloadPdf.onclick = (e) => {
          e.preventDefault();
          showToast('다운로드 실패: 원본 파일 없음', 'warning');
        };
      } else {
        dom.btnDownloadPdf.style.opacity = '1';
        dom.btnDownloadPdf.href = `/api/papers/${paper.id}/download`;
        dom.btnDownloadPdf.setAttribute('download', paper.filename);
        dom.btnDownloadPdf.setAttribute('data-tooltip', 'PDF 파일 다운로드');
        dom.btnDownloadPdf.onclick = null;
      }
    }

    // Excel DB row export button in DB info card
    if (dom.btnExportDbRow) {
      dom.btnExportDbRow.href = `/api/papers/${paper.id}/export/excel`;
      dom.btnExportDbRow.setAttribute('download', `${paper.title || paper.filename}_db_row.xlsx`);
    }

    // Missing Paper Alert Card & 3 Action Choices
    if (dom.detailMissingAlertCard) {
      if (paper.is_missing) {
        dom.detailMissingAlertCard.style.display = 'block';
        if (dom.missingTargetFilename) {
          dom.missingTargetFilename.textContent = paper.filename || '';
        }
        if (dom.missingTargetHash) {
          const h = paper.file_hash || '';
          dom.missingTargetHash.textContent = h ? (h.length > 16 ? `${h.substring(0, 16)}...` : h) : '해시 미등록';
          dom.missingTargetHash.removeAttribute('data-tooltip');
        }

        // Choice 1: Rescan library
        if (dom.btnRescanMissing) {
          dom.btnRescanMissing.onclick = async () => {
            dom.btnRescanMissing.disabled = true;
            dom.btnRescanMissing.innerHTML = '<span>스캔 중...</span>';
            try {
              const sRes = await fetch('/api/scan', { method: 'POST' });
              if (!sRes.ok) throw new Error('서재 스캔 실패');
              await loadPapers();
              await openDetailModal(paper.id, false, true);
              showToast('서재 재스캔 완료', 'success');
            } catch (err) {
              showToast(`스캔 오류`, 'error');
            } finally {
              dom.btnRescanMissing.disabled = false;
              dom.btnRescanMissing.innerHTML = '' + lucideIcon('refresh-ccw', 'width="14" height="14"') + '<span>서재 다시 스캔</span>';
            }
          };
        }

        // Choice 2: Replace with new PDF file
        if (dom.missingReplaceDropzone && dom.missingReplaceFileInput) {
          dom.missingReplaceDropzone.onclick = () => dom.missingReplaceFileInput.click();

          const handleReplaceFile = async (file) => {
            if (!file) return;
            if (!file.name.toLowerCase().endsWith('.pdf')) {
              showToast('대체할 파일은 PDF 형식만 가능', 'warning');
              return;
            }
            const fd = new FormData();
            fd.append('file', file);
            try {
              const repRes = await fetch(`/api/papers/${paper.id}/replace-file`, {
                method: 'POST',
                body: fd
              });
              if (!repRes.ok) {
                const repErr = await repRes.json().catch(() => ({}));
                throw new Error(repErr.detail || '파일 대체 업로드 실패');
              }
              if (typeof window.invalidateReaderFrame === 'function') {
                window.invalidateReaderFrame(paper.id, { reloadIfActive: true });
              }
              showToast('새 PDF 파일 대체 및 복원 완료', 'success');
              await loadPapers();
              await openDetailModal(paper.id, false, true);
            } catch (err) {
              showToast(`파일 대체 중 오류`, 'error');
            } finally {
              dom.missingReplaceFileInput.value = '';
            }
          };

          dom.missingReplaceFileInput.onchange = (e) => {
            if (e.target.files && e.target.files[0]) {
              handleReplaceFile(e.target.files[0]);
            }
          };

          dom.missingReplaceDropzone.ondragover = (e) => {
            e.preventDefault();
            dom.missingReplaceDropzone.classList.add('drag-over');
          };
          dom.missingReplaceDropzone.ondragleave = () => {
            dom.missingReplaceDropzone.classList.remove('drag-over');
          };
          dom.missingReplaceDropzone.ondrop = (e) => {
            e.preventDefault();
            dom.missingReplaceDropzone.classList.remove('drag-over');
            if (e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0]) {
              handleReplaceFile(e.dataTransfer.files[0]);
            }
          };
        }

        // Choice 3: Clean up record from shelf
        if (dom.btnDeleteMissingPaper) {
          dom.btnDeleteMissingPaper.onclick = async () => {
            const confirmed = await confirmAsync({
              title: '누락 논문 서가 정리',
              subtitle: paper.title || paper.filename,
              body: '원본 PDF가 없어 서가에서 치웁니다. 메모·데이터는 휴지통에 보관되며, 파일을 다시 넣으면 복구됩니다.',
              confirmText: '서가 정리',
              confirmClass: 'btn-danger'
            });
            if (!confirmed) return;
            try {
              const delRes = await fetch(`/api/papers/${paper.id}?delete_file=false`, { method: 'DELETE' });
              if (!delRes.ok) throw new Error('서가 정리 실패');
              if (typeof window.invalidateReaderFrame === 'function') {
                window.invalidateReaderFrame(paper.id, { closeTabs: true });
              }
              showToast('누락 논문 정리 완료 (휴지통 보존)', 'info');
              await loadPapers();
              await loadCollections();
              if (typeof loadTrashPapers === 'function') loadTrashPapers();
              switchView('library', true);
            } catch (err) {
              showToast(`정리 오류`, 'error');
            }
          };
        }
      } else {
        dom.detailMissingAlertCard.style.display = 'none';
      }
    }

    // Personal Notes
    if (dom.notesInput) {
      dom.notesInput.value = paper.notes || '';
    }
    setNotesSavedStatus(dom.detailNotesSavedStatus, 'idle');
    setDetailNotesMode('preview', false);
    renderNotes(paper.notes || '');

    // Connected Resources (Attachments & Web Links 1:N)
    renderAllConnectedResources(paper);

    // Collections
    renderDetailCollections(paper.collections || []);

    // Custom Tags
    renderDetailTags(paper.tags || '');

    // Breadcrumb text & collection context validation (Self-Healing)
    if (dom.breadcrumbShelf) {
      let targetColId = (originCollectionId !== undefined) ? originCollectionId : state.activeCollectionId;
      let targetCol = null;
      let shelfLabel = '전체 글';

      const pCols = paper.collections || [];

      if (targetColId === -1) {
        if (pCols.length === 0) {
          shelfLabel = '미분류';
        } else {
          // 논문에 컬렉션이 있으므로 첫 번째 컬렉션으로 보정
          targetCol = pCols[0];
          targetColId = targetCol.id;
          shelfLabel = targetCol.name;
        }
      } else if (targetColId !== null && targetColId !== undefined) {
        const belongs = typeof isPaperInCollection === 'function'
          ? isPaperInCollection(paper, targetColId)
          : pCols.some(c => c.id === targetColId);

        if (belongs) {
          targetCol = (state.collections || []).find(c => c.id === targetColId)
            || pCols.find(c => c.id === targetColId);
          shelfLabel = targetCol ? targetCol.name : '전체 글';
        } else {
          // [핵심 가드] 논문이 targetColId에 속하지 않는 경우 (거짓 소속 C2 > p 원천 차단)
          if (pCols.length > 0) {
            targetCol = pCols[0];
            targetColId = targetCol.id;
            shelfLabel = targetCol.name;
          } else {
            targetColId = -1;
            shelfLabel = '미분류';
          }
        }
      } else {
        // targetColId === null (전체 글)
        const isOnlyHidden = (state.settings?.hidden_papers_mode === 'only');
        shelfLabel = isOnlyHidden ? '숨긴 글' : '전체 글';
        targetColId = null;
      }

      dom.breadcrumbShelf.textContent = shelfLabel;
      // v0.10.9: 돌아가기 버튼 옆에 브레드크럼 첫 칸(보정 결과 포함)과 같은 서가의 아이콘 (설정 바의 톱니 자리)
      const shelfIconEl = document.getElementById('breadcrumbShelfIcon');
      if (shelfIconEl) {
        let shelfIconHtml;
        if (targetCol && targetColId !== null && targetColId !== undefined && targetColId !== -1) {
          shelfIconHtml = typeof renderCollectionIconHtml === 'function'
            ? renderCollectionIconHtml(targetCol.icon, 16) : lucideIcon('folder', 'width="16" height="16"');
        } else if (targetColId === -1) {
          shelfIconHtml = lucideIcon('bookmark-off', 'width="16" height="16"');
        } else if (shelfLabel === '숨긴 글') {
          shelfIconHtml = lucideIcon('eye-off', 'width="16" height="16"');
        } else {
          shelfIconHtml = lucideIcon('library', 'width="16" height="16"');
        }
        shelfIconEl.innerHTML = shelfIconHtml;
      }
      dom.breadcrumbShelf.dataset.collectionId = (targetColId !== null && targetColId !== undefined) ? String(targetColId) : '';

      // originCollectionId 복원이나 유효성 보정에 의해 활성 컬렉션이 재조정되어야 하는 경우 동기화
      if (targetColId !== undefined && state.activeCollectionId !== targetColId) {
        state.activeCollectionId = targetColId;
        state.activeCollection = targetCol || (targetColId > 0 ? (state.collections || []).find(c => c.id === targetColId) : null);
        if (typeof syncSidebarActiveCollectionUI === 'function') {
          syncSidebarActiveCollectionUI(targetColId);
        }
      }
    }
    if (dom.breadcrumbTitle) {
      dom.breadcrumbTitle.textContent = paper.title || paper.filename;
    }
    if (dom.breadcrumbAuthorYear) {
      const bAuthors = (typeof authorList !== 'undefined' && Array.isArray(authorList)) ? authorList.join(', ') : '';
      const bYear = paper.year ? String(paper.year) : '';
      if (bAuthors && bYear) {
        dom.breadcrumbAuthorYear.innerHTML = ` (<span style="color: var(--author-color); font-weight: 600;">${escapeHtml(bAuthors)}</span> · <span style="color: var(--year-color); font-weight: 400; font-variant-numeric: tabular-nums;">${escapeHtml(bYear)}</span>)`;
      } else if (bAuthors) {
        dom.breadcrumbAuthorYear.innerHTML = ` (<span style="color: var(--author-color); font-weight: 600;">${escapeHtml(bAuthors)}</span>)`;
      } else if (bYear) {
        dom.breadcrumbAuthorYear.innerHTML = ` (<span style="color: var(--year-color); font-weight: 400; font-variant-numeric: tabular-nums;">${escapeHtml(bYear)}</span>)`;
      } else {
        dom.breadcrumbAuthorYear.innerHTML = '';
      }
    }

    // Switch view to detail
    switchView('detail', pushHistory);
    // v0.10.3: 상세 사이드바 '이 PDF 안' 칸 — 데이터를 받아 자동 펼치기 여부를 정하고 그린다
    if (window.FulltextInspector) window.FulltextInspector.onDetailOpened(paper);
  } catch (err) {
    if (reqSeq !== detailModalReqSeq) return;
    console.error('[openDetailModal Error]', err);
    showToast(`논문 상세 정보를 불러오지 못함`, 'error');
    if (window.location.hash.startsWith('#paper-')) {
      try {
        const baseState = { view: 'library' };
        const tagged = (typeof PaperdanaCore !== 'undefined' && typeof PaperdanaCore.tagHistoryState === 'function')
          ? PaperdanaCore.tagHistoryState(baseState)
          : baseState;
        history.replaceState(tagged, '', '#library');
      } catch (_) { }
    }
    switchView('library', false);
  } finally {
    if (reqSeq === detailModalReqSeq) {
      isOpeningDetailModal = false;
    }
  }
}

function closeDetailModal(useHistory = true) {
  if (closeDetailFallbackTimer) {
    clearTimeout(closeDetailFallbackTimer);
    closeDetailFallbackTimer = null;
  }
  resetConnectedResourceDrawers();
  if (state.currentView === 'detail' && state.selectedPaper) {
    if (typeof saveDetailNotesImmediate === 'function') {
      saveDetailNotesImmediate();
    }
  }
  state.selectedPaper = null;
  if (useHistory && window.WorkspaceTabs && typeof window.WorkspaceTabs.goBack === 'function') {
    window.WorkspaceTabs.goBack();
    return;
  }
  switchView('library', true);
}

/* ==========================================================================
   Marker Toggling & Card Updates
   ========================================================================== */
function updateMarkerUI() {
  const count = state.selectedMarkers.size;
  const hasQuery = !!(state.searchQuery && state.searchQuery.trim());
  if (dom.btnFilterAll) {
    dom.btnFilterAll.classList.toggle('active', count > 0 || hasQuery);
    dom.btnFilterAll.classList.toggle('dim', count === 0 && !hasQuery);
  }
  if (dom.filterModeToggle) {
    const isModeDisabled = (count < 2);
    dom.filterModeToggle.classList.toggle('dim', isModeDisabled);
    dom.filterModeToggle.classList.toggle('disabled', isModeDisabled);
    dom.filterModeToggle.setAttribute('data-tooltip', isModeDisabled ? '마커가 2개 이상 선택 시 활성화' : '마커 결합 조건');
  }
  updateFilterActiveDot();
}

async function handleToggleMarker(markerName) {
  if (!state.selectedPaper) return;
  const paper = state.selectedPaper;

  const markerMap = {
    star: { prop: 'is_starred', btn: dom.toggleStarBtn },
    heart: { prop: 'is_favorite', btn: dom.toggleHeartBtn },
    circle: { prop: 'is_circle', btn: dom.toggleCircleBtn },
    cross: { prop: 'is_cross', btn: dom.toggleCrossBtn },
    check: { prop: 'is_checked', btn: dom.toggleCheckBtn }
  };

  const m = markerMap[markerName];
  if (!m) return;

  const oldVal = paper[m.prop] || 0;
  const newVal = oldVal ? 0 : 1;

  // Optimistic UI update in modal
  paper[m.prop] = newVal;
  if (m.btn) m.btn.classList.toggle('active', newVal === 1);

  // Update in list and grid
  const pInList = state.papers.find(p => p.id === paper.id);
  if (pInList) {
    pInList[m.prop] = newVal;
    updateCardMarkersInGrid(paper.id, pInList);
  }

  try {
    const res = await fetch(`/api/papers/${paper.id}/markers`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ marker: markerName, value: newVal })
    });
    if (!res.ok) throw new Error('Marker update failed');
  } catch (err) {
    // Revert on error
    paper[m.prop] = oldVal;
    if (m.btn) m.btn.classList.toggle('active', oldVal === 1);
    if (pInList) {
      pInList[m.prop] = oldVal;
      updateCardMarkersInGrid(paper.id, pInList);
    }
    showToast('마커 상태 변경 실패', 'error');
  }
}

async function handleToggleMarkerOnCard(paperId, markerName) {
  const pInList = state.papers.find(p => p.id === paperId);
  if (!pInList) return;

  const markerMap = {
    star: 'is_starred',
    heart: 'is_favorite',
    check: 'is_checked',
    circle: 'is_circle',
    cross: 'is_cross'
  };

  const prop = markerMap[markerName];
  if (!prop) return;

  const oldVal = pInList[prop] || 0;
  const newVal = oldVal ? 0 : 1;

  // Optimistic UI update
  pInList[prop] = newVal;
  if (state.selectedPaper && state.selectedPaper.id === paperId) {
    state.selectedPaper[prop] = newVal;
    const modalBtnMap = {
      star: dom.toggleStarBtn,
      heart: dom.toggleHeartBtn,
      check: dom.toggleCheckBtn,
      circle: dom.toggleCircleBtn,
      cross: dom.toggleCrossBtn
    };
    if (modalBtnMap[markerName]) {
      modalBtnMap[markerName].classList.toggle('active', newVal === 1);
    }
  }
  updateCardMarkersInGrid(paperId, pInList);

  try {
    const res = await fetch(`/api/papers/${paperId}/markers`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ marker: markerName, value: newVal })
    });
    if (!res.ok) throw new Error('Marker update failed');
  } catch (err) {
    pInList[prop] = oldVal;
    if (state.selectedPaper && state.selectedPaper.id === paperId) {
      state.selectedPaper[prop] = oldVal;
      const modalBtnMap = {
        star: dom.toggleStarBtn,
        heart: dom.toggleHeartBtn,
        check: dom.toggleCheckBtn,
        circle: dom.toggleCircleBtn,
        cross: dom.toggleCrossBtn
      };
      if (modalBtnMap[markerName]) {
        modalBtnMap[markerName].classList.toggle('active', oldVal === 1);
      }
    }
    updateCardMarkersInGrid(paperId, pInList);
    showToast('마커 상태 변경 실패', 'error');
  }
}

function updateCardMarkersInGrid(paperId, paper) {
  const card = dom.paperGrid.querySelector(`.paper-card[data-id="${paperId}"]`);
  if (!card) return;

  const capsule = card.querySelector('.card-marker-capsule');
  const sheetStrip = card.querySelector('.sheet-markers-strip');
  if (!capsule && !sheetStrip) return;

  const hasMarkers = !!(paper.is_starred || paper.is_favorite || paper.is_checked || paper.is_circle || paper.is_cross);

  if (capsule) {
    capsule.classList.toggle('has-markers', hasMarkers);
    capsule.classList.toggle('no-markers', !hasMarkers);

    const listColMarkers = card.querySelector('.list-col-markers');
    if (listColMarkers) {
      listColMarkers.classList.toggle('has-markers', hasMarkers);
      listColMarkers.classList.toggle('no-markers', !hasMarkers);
    }

    // 1. Dynamic [+] hint for empty marker state
    let emptyHint = capsule.querySelector('.marker-empty-hint');
    if (hasMarkers) {
      if (emptyHint) emptyHint.remove();
    } else {
      if (!emptyHint) {
        emptyHint = document.createElement('span');
        emptyHint.className = 'marker-empty-hint';
        emptyHint.innerHTML = getMarkerSvg('plus');
        capsule.insertBefore(emptyHint, capsule.firstChild);
      }
    }

    // 2. Collapsed pills update
    const pillsContainer = capsule.querySelector('.marker-collapsed-pills');
    if (pillsContainer) {
      pillsContainer.innerHTML = `
        ${paper.is_starred ? `<span class="marker-pill marker-star">${getMarkerSvg('star')}</span>` : ''}
        ${paper.is_favorite ? `<span class="marker-pill marker-heart">${getMarkerSvg('heart')}</span>` : ''}
        ${paper.is_circle ? `<span class="marker-pill marker-circle">${getMarkerSvg('circle')}</span>` : ''}
        ${paper.is_cross ? `<span class="marker-pill marker-cross">${getMarkerSvg('cross')}</span>` : ''}
        ${paper.is_checked ? `<span class="marker-pill marker-check">${getMarkerSvg('check')}</span>` : ''}
      `;
    }
  }

  // 3. Expanded bar / Sheet marker strip active button state
  const expandedBar = (capsule ? capsule.querySelector('.marker-expanded-bar') : null) || sheetStrip;
  if (expandedBar) {
    const starBtn = expandedBar.querySelector('[data-marker="star"]');
    if (starBtn) starBtn.classList.toggle('active', !!paper.is_starred);
    const heartBtn = expandedBar.querySelector('[data-marker="heart"]');
    if (heartBtn) heartBtn.classList.toggle('active', !!paper.is_favorite);
    const circleBtn = expandedBar.querySelector('[data-marker="circle"]');
    if (circleBtn) circleBtn.classList.toggle('active', !!paper.is_circle);
    const crossBtn = expandedBar.querySelector('[data-marker="cross"]');
    if (crossBtn) crossBtn.classList.toggle('active', !!paper.is_cross);
    const checkBtn = expandedBar.querySelector('[data-marker="check"]');
    if (checkBtn) checkBtn.classList.toggle('active', !!paper.is_checked);
  }

  // 4. System Indicators (간단 메모 & 첨부파일 마커 실시간 동기화)
  const isRowLikeLayout = dom.paperGrid.classList.contains('view-layout-list')
    || dom.paperGrid.classList.contains('view-layout-sheet');
  const hasNotes = !!(paper.has_notes || (paper.notes && String(paper.notes).trim().length > 0));
  paper.has_notes = hasNotes;

  const containerParent = isRowLikeLayout
    ? card.querySelector('.list-col-system')
    : card.querySelector('.card-meta-row');

  if (containerParent) {
    let indicatorsWrap = containerParent.querySelector('.card-system-indicators');
    if (!indicatorsWrap && hasNotes) {
      indicatorsWrap = document.createElement('div');
      indicatorsWrap.className = 'card-system-indicators';
      containerParent.appendChild(indicatorsWrap);
    }

    if (indicatorsWrap) {
      let notesChip = indicatorsWrap.querySelector('.chip-notes');
      if (hasNotes) {
        const rawNotes = (typeof paper.notes === 'string') ? paper.notes.trim() : '';
        const notesSnippet = rawNotes;
        const memoTerms = (state.searchInfo && state.searchInfo.memo_terms) || (typeof getMemoSearchTerms === 'function' ? getMemoSearchTerms(state.searchQuery) : []);
        const isNotesHit = typeof isMemoHit === 'function' ? isMemoHit(paper, memoTerms) : false;
        const hitClass = isNotesHit ? ' is-hit' : '';
        const tooltipSnippet = isNotesHit && typeof getMemoTooltipSnippet === 'function'
          ? getMemoTooltipSnippet(rawNotes, memoTerms)
          : (notesSnippet.slice(0, 80) + (notesSnippet.length > 80 ? '...' : ''));
        const tooltipText = isNotesHit
          ? `메모 (검색어 일치): ${tooltipSnippet}`
          : (tooltipSnippet ? `메모: ${tooltipSnippet}` : '메모 있음');
        if (!notesChip) {
          notesChip = document.createElement('span');
          notesChip.className = `sys-chip chip-notes${hitClass}`;
          notesChip.innerHTML = getMarkerSvg('memo');
          const filesChip = indicatorsWrap.querySelector('.chip-files') || indicatorsWrap.querySelector('.chip-bodyhit');
          if (filesChip) {
            indicatorsWrap.insertBefore(notesChip, filesChip);
          } else {
            indicatorsWrap.appendChild(notesChip);
          }
        } else {
          notesChip.className = `sys-chip chip-notes${hitClass}`;
        }
        notesChip.setAttribute('data-tooltip', tooltipText);
      } else {
        if (notesChip) notesChip.remove();
      }

      if (!indicatorsWrap.children.length) {
        indicatorsWrap.remove();
      }
    }
  }
}

/**
 * 상세 화면 '파일 내 주석' 행 (261108 PDF 인덱싱 계획 §7.3): '12개 · 보기'.
 * 보기를 누르면 리더가 '주석' 탭으로 열린다. 본문 색인 상태는 v0.10.1 부터 '본문 색인' 카드가 따로 보여 준다.
 */
let detailAnnotsReqSeq = 0;
function renderDetailFileAnnotations(paper) {
  const el = dom.detailFileAnnotations || document.getElementById('detailFileAnnotations');
  if (!el || !paper) return;
  const seq = ++detailAnnotsReqSeq;
  const has = Number(paper.has_pdf_annotations) > 0;
  el.textContent = has ? '있음' : '-';
  renderDetailIndexCard(paper);
  if (!paper.id || paper.is_missing) return;
  fetch(`/api/papers/${paper.id}/annotations`).then(r => (r.ok ? r.json() : null)).then(data => {
    if (!data || seq !== detailAnnotsReqSeq) return;
    if (data.count > 0) {
      el.innerHTML = `<span>${data.count}개</span><button type="button" class="detail-annots-link" data-open-annots="1">보기</button>`;
    } else {
      el.textContent = '-';
    }
    const link = el.querySelector('[data-open-annots]');
    if (link) {
      link.addEventListener('click', () => {
        const target = state.selectedPaper && state.selectedPaper.id === paper.id ? state.selectedPaper : paper;
        openReaderModal(target, 1, { tab: 'annots' });
      });
    }
  }).catch(() => {});
}

/**
 * 상세 화면 '본문 색인' 카드 (v0.10.1): 상태 · 글자 있는 쪽 · 색인 일시.
 * 색인 안 됨은 세 종류(텍스트 없음·암호·실패)로 나눠 적고, 실패 이유는 툴팁으로 보인다.
 */
let detailIndexReqSeq = 0;
const DETAIL_INDEX_STATE_LABELS = {
  indexed: '색인됨 · 본문 검색 가능',
  no_text: '본문 색인 안 됨 (OCR 필요)',
  encrypted: '암호 · 본문 검색 안 됨',
  failed: '실패 · 본문 검색 안 됨',
  pending: '색인 대기 중',
};
function formatIndexedAt(value) {
  if (!value) return '-';
  const m = String(value).match(/^(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2})/);
  return m ? `${m[1]} ${m[2]}` : String(value);
}
function renderDetailIndexCard(paper) {
  const card = document.getElementById('detailIndexCard');
  if (!card || !paper) return;
  const seq = ++detailIndexReqSeq;
  if (!paper.id || paper.is_missing || !paper.filepath) {
    card.hidden = true;
    return;
  }
  fetch(`/api/papers/${paper.id}/index-state`).then(r => (r.ok ? r.json() : null)).then(data => {
    if (seq !== detailIndexReqSeq) return;
    if (!data || data.state === 'no_pdf') {
      card.hidden = true;
      return;
    }
    card.hidden = false;
    const stateEl = document.getElementById('detailIndexState');
    const pagesEl = document.getElementById('detailIndexPages');
    const atEl = document.getElementById('detailIndexedAt');
    let label = DETAIL_INDEX_STATE_LABELS[data.state] || DETAIL_INDEX_STATE_LABELS.pending;
    if (!data.enabled) label = data.state === 'pending' ? '색인 꺼짐' : `${label} (색인 꺼짐)`;
    if (stateEl) {
      stateEl.textContent = label;
      // v0.10.2: 정상 = 파랑, 주의(텍스트 없음·암호) = 호박, 오류(실패) = 빨강, 판정 전·꺼짐 = 흐림
      const tone = !data.enabled || data.state === 'pending' ? 'is-tone-dim'
        : data.state === 'indexed' ? 'is-tone-ok'
          : data.state === 'failed' ? 'is-tone-error' : 'is-tone-caution';
      stateEl.classList.remove('is-tone-ok', 'is-tone-caution', 'is-tone-error', 'is-tone-dim');
      stateEl.classList.add(tone);
      if (data.error) stateEl.setAttribute('data-tooltip', data.error);
      else stateEl.removeAttribute('data-tooltip');
    }
    const done = data.state !== 'pending' && data.page_count > 0;
    if (pagesEl) pagesEl.textContent = done ? `${data.text_pages} / ${data.page_count}쪽` : '-';
    if (atEl) atEl.textContent = data.state !== 'pending' ? formatIndexedAt(data.indexed_at) : '-';
  }).catch(() => {});
}
window.renderDetailFileAnnotations = renderDetailFileAnnotations;

function updatePaperCardInGrid(paperId, paper) {
  if (!dom.paperGrid || !paper) return;
  const existingCard = dom.paperGrid.querySelector(`.paper-card[data-id="${paperId}"]`);
  if (!existingCard) return;
  if (!paper.search_hits) {
    // 상세 API 응답에는 검색 일치 정보가 없으므로 현재 목록의 값을 이어 받는다
    const listed = (state.papers || []).find(p => p.id === paperId);
    if (listed && listed.search_hits) paper = { ...paper, search_hits: listed.search_hits };
  }
  const activeLayout = dom.paperGrid.classList.contains('view-layout-sheet')
    ? 'sheet'
    : (dom.paperGrid.classList.contains('view-layout-list') ? 'list' : 'card');
  const newCard = createPaperCardElement(paper, activeLayout);
  existingCard.replaceWith(newCard);
}

/* ==========================================================================
   Personal Research Notes (Markdown) Logic
   ========================================================================== */
function renderNotes(markdownText) {
  if (!dom.notesRendered) return;
  if (!markdownText || !markdownText.trim()) {
    dom.notesRendered.innerHTML = '<p class="notes-empty-hint">더블클릭하여 메모 작성 (실시간 자동 저장 · 마크다운 지원)</p>';
  } else {
    dom.notesRendered.innerHTML = renderNotesMarkdownToHtml(markdownText);
    if (typeof renderLucideIcons === 'function') {
      renderLucideIcons(dom.notesRendered);
    }
    if (typeof highlightMemoSearchTerms === 'function' && typeof getMemoSearchTerms === 'function') {
      highlightMemoSearchTerms(dom.notesRendered, getMemoSearchTerms(state.searchQuery));
    }
  }
  updateNotesExportButtons(markdownText);
}

let detailNotesMode = 'preview'; // 'preview' | 'edit'
let detailNotesDebounceTimer = null;

function setDetailNotesMode(mode, focus = true) {
  detailNotesMode = mode;
  const isEdit = (mode === 'edit');

  if (dom.notesRendered) {
    dom.notesRendered.style.display = isEdit ? 'none' : 'block';
  }
  if (dom.notesEditorWrap) {
    dom.notesEditorWrap.style.display = isEdit ? 'flex' : 'none';
  }
  if (dom.btnDetailNotesModeEdit) {
    dom.btnDetailNotesModeEdit.classList.toggle('active', isEdit);
  }
  if (dom.btnDetailNotesModePreview) {
    dom.btnDetailNotesModePreview.classList.toggle('active', !isEdit);
  }

  if (isEdit) {
    if (dom.notesInput) {
      if (typeof window.attachMarkdownToolbar === 'function') {
        const tbHost = document.getElementById('detailNotesToolbarHost');
        if (tbHost) window.attachMarkdownToolbar(dom.notesInput, tbHost);
      }
      // [v0.9.11] 상세 페이지 간단 메모 입력창은 placeholder 를 쓰지 않는다.
      // (빈 메모 안내는 보기 모드의 .notes-empty-hint 가 담당한다.)
      dom.notesInput.placeholder = '';
      if (state.selectedPaper && dom.notesInput.value !== (state.selectedPaper.notes || '')) {
        dom.notesInput.value = state.selectedPaper.notes || '';
      }
      if (focus) dom.notesInput.focus();
    }
  } else {
    const text = dom.notesInput ? dom.notesInput.value : (state.selectedPaper ? (state.selectedPaper.notes || '') : '');
    renderNotes(text);
  }
}

async function saveDetailNotesImmediate(force = false, snapshotOverride = null) {
  const paper = (snapshotOverride && snapshotOverride.paper) || state.selectedPaper;
  if (!paper) return 'skipped';
  // Guard: if notes is undefined, do NOT save
  if (paper.notes === undefined) return 'skipped';

  const newNotes = (snapshotOverride && snapshotOverride.notesText !== undefined)
    ? snapshotOverride.notesText
    : (dom.notesInput ? dom.notesInput.value : (paper.notes || ''));

  if (!snapshotOverride && detailNotesDebounceTimer) {
    clearTimeout(detailNotesDebounceTimer);
    detailNotesDebounceTimer = null;
  }

  // Guard: content equality check
  if (paper.notes === newNotes && !force) {
    return 'clean';
  }

  const prevNotes = paper.notes || '';
  if (prevNotes.trim()) {
    try {
      localStorage.setItem(`paperdana_notes_snapshot_${paper.id}`, prevNotes);
    } catch (e) { }
  }

  const isMassDeletion = (prevNotes.length >= 30 && newNotes.length < prevNotes.length * 0.5);

  if (state.selectedPaper && state.selectedPaper.id === paper.id) {
    setNotesSavedStatus(dom.detailNotesSavedStatus, 'saving', '저장 중...');
  }

  try {
    // DAT-02 (261107): 정수 리비전(rev)으로 낙관적 동시성 제어. base_updated_at 은 구버전 서버 호환용.
    const payload = {
      notes: newNotes,
      base_rev: Number.isInteger(paper.rev) ? paper.rev : null,
      base_updated_at: paper.updated_at || null,
      force: force
    };
    const res = await fetch(`/api/papers/${paper.id}/notes`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });

    if (res.status === 409) {
      const errData = await res.json();
      if (errData && errData.error_code === 'LIBRARY_MISMATCH') {
        // 서재 불일치: 메모 충돌이 아니므로 충돌 창을 띄우지 않는다. '서재 전환 감지' 창에서 되돌리면 이어서 저장된다.
        if (state.selectedPaper && state.selectedPaper.id === paper.id) {
          setNotesSavedStatus(dom.detailNotesSavedStatus, 'error', '저장 보류 (서재 불일치)');
        }
        return 'library_mismatch';
      }
      if (state.selectedPaper && state.selectedPaper.id === paper.id) {
        setNotesSavedStatus(dom.detailNotesSavedStatus, 'error', '충돌 감지');
      }
      const capturedSnapshot = { paper, notesText: newNotes };
      return await new Promise((resolve) => {
        openNotesConflictModal({
          paperId: paper.id,
          clientNotes: newNotes,
          serverNotes: errData.detail?.server_notes || '',
          onForce: () => {
            saveDetailNotesImmediate(true, capturedSnapshot).then(resolve, () => resolve('error'));
          },
          onAcceptServer: (serverNotes) => {
            paper.notes = serverNotes;
            paper.updated_at = errData.detail?.server_updated_at;
            if (Number.isInteger(errData.detail?.server_rev)) paper.rev = errData.detail.server_rev;
            if (typeof window.syncPaperToReaderPool === 'function') {
              window.syncPaperToReaderPool(paper.id, {
                notes: serverNotes,
                updated_at: paper.updated_at,
                rev: paper.rev,
                has_notes: !!(serverNotes && serverNotes.trim()),
              });
            }
            if (state.currentView === 'detail' && state.selectedPaper && state.selectedPaper.id === paper.id) {
              if (dom.notesInput) dom.notesInput.value = serverNotes;
              renderNotes(serverNotes);
              setNotesSavedStatus(dom.detailNotesSavedStatus, 'saved', '최신본 동기화');
            }
            resolve('accepted_server');
          },
          onCancel: () => {
            resolve('cancelled');
          }
        });
      });
    }

    if (!res.ok) throw new Error('Notes save failed');
    const resData = await res.json();
    if (resData.updated_at) paper.updated_at = resData.updated_at;
    if (Number.isInteger(resData.rev)) paper.rev = resData.rev;

    paper.notes = newNotes;
    paper.has_notes = !!newNotes.trim();
    if (typeof window.syncPaperToReaderPool === 'function') {
      window.syncPaperToReaderPool(paper.id, {
        notes: newNotes,
        updated_at: paper.updated_at,
        rev: paper.rev,
        has_notes: paper.has_notes,
      });
    }

    const pInList = (state.papers || []).find(p => p.id === paper.id);
    if (pInList) {
      pInList.notes = newNotes;
      if (Number.isInteger(resData.rev)) pInList.rev = resData.rev;
      if (resData.updated_at) pInList.updated_at = resData.updated_at;
      pInList.has_notes = !!newNotes.trim();
      updateCardMarkersInGrid(paper.id, pInList);
    }

    // Mirror to reader modal if currently viewing same paper
    if (currentReaderPaper && currentReaderPaper.id === paper.id) {
      currentReaderPaper.notes = newNotes;
      // DAT-02: 리더가 같은 논문을 따로 들고 있으면 리비전도 맞춰야 다음 리더 저장이 거짓 충돌을 내지 않는다.
      if (Number.isInteger(resData.rev)) currentReaderPaper.rev = resData.rev;
      if (resData.updated_at) currentReaderPaper.updated_at = resData.updated_at;
      if (readerNotesActiveTab === 'paper' && dom.readerNotesTextarea) {
        dom.readerNotesTextarea.value = newNotes;
        renderReaderNotesPreview();
      }
    }

    if (state.currentView === 'detail' && state.selectedPaper && state.selectedPaper.id === paper.id) {
      updateNotesExportButtons(newNotes);
    }
    syncLatestLibraryEpoch();

    if (state.currentView === 'detail' && state.selectedPaper && state.selectedPaper.id === paper.id && dom.detailNotesSavedStatus) {
      if (isMassDeletion) {
        setNotesSavedStatus(dom.detailNotesSavedStatus, 'saved', {
          text: '저장됨',
          onRestore: () => {
            if (typeof window.restoreNotesFromSnapshot === 'function') {
              window.restoreNotesFromSnapshot(paper.id, 'detail');
            } else if (typeof restoreNotesFromSnapshot === 'function') {
              restoreNotesFromSnapshot(paper.id, 'detail');
            }
          }
        });
      } else {
        setNotesSavedStatus(dom.detailNotesSavedStatus, 'saved', '저장됨');
      }
    }
    return 'saved';
  } catch (err) {
    console.error('[Detail Notes Save Error]', err);
    if (state.currentView === 'detail' && state.selectedPaper && state.selectedPaper.id === paper.id && dom.detailNotesSavedStatus) {
      setNotesSavedStatus(dom.detailNotesSavedStatus, 'error', '저장 실패');
    }
    return 'error';
  }
}
window.saveDetailNotesImmediate = saveDetailNotesImmediate;

/* ==========================================================================
   Multi-Device Edit Conflict Resolution Modal & Smart Background Sync
   ========================================================================== */
function openNotesConflictModal({ paperId, clientNotes, serverNotes, onForce, onAcceptServer, onCancel }) {
  const modal = document.getElementById('editConflictModal');
  if (!modal) {
    if (typeof onCancel === 'function') onCancel();
    return;
  }

  const serverContent = document.getElementById('conflictServerContent');
  const localContent = document.getElementById('conflictLocalContent');
  const btnClose = document.getElementById('btnCloseEditConflictModal');
  const btnCopy = document.getElementById('btnCopyLocalAndCloseConflict');
  const btnAccept = document.getElementById('btnAcceptServerConflict');
  const btnForce = document.getElementById('btnForceOverwriteConflict');

  if (serverContent) serverContent.value = serverNotes || '(내용 없음)';
  if (localContent) localContent.value = clientNotes || '(내용 없음)';

  let settled = false;
  const closeModal = (triggerCancel = true) => {
    modal.classList.remove('active');
    modal.style.display = 'none';
    if (triggerCancel && !settled && typeof onCancel === 'function') {
      settled = true;
      onCancel();
    }
  };
  window.closeNotesConflictModal = () => closeModal(true);

  if (btnClose) btnClose.onclick = () => closeModal(true);

  if (btnCopy) {
    btnCopy.onclick = async () => {
      try {
        const copied = await copyTextWithFallback(clientNotes || '');
        if (copied) showToast('클립보드 복사 완료', 'info');
        else showToast('클립보드 복사 실패', 'error');
      } catch (_) {
        showToast('클립보드 복사 실패', 'error');
      }
      closeModal(true);
    };
  }

  if (btnAccept) {
    btnAccept.onclick = () => {
      settled = true;
      closeModal(false);
      if (typeof onAcceptServer === 'function') {
        onAcceptServer(serverNotes || '');
      }
      showToast('최신 내용 적용됨', 'info');
    };
  }

  if (btnForce) {
    btnForce.onclick = () => {
      settled = true;
      closeModal(false);
      if (typeof onForce === 'function') {
        onForce();
      }
      showToast('내 내용으로 강제 저장 시도', 'info');
    };
  }

  modal.style.display = 'flex';
  modal.classList.add('active');
}
window.openNotesConflictModal = openNotesConflictModal;

function openPdfConflictModal({ paperId, baseHash, serverHash, onForce, onReload }) {
  const modal = document.getElementById('pdfConflictModal');
  if (!modal) return;

  const baseHashEl = document.getElementById('pdfConflictBaseHash');
  const serverHashEl = document.getElementById('pdfConflictServerHash');
  const btnClose = document.getElementById('btnClosePdfConflictModal');
  const btnCancel = document.getElementById('btnCancelPdfConflict');
  const btnReload = document.getElementById('btnReloadLatestPdfConflict');
  const btnForce = document.getElementById('btnForceOverwritePdfConflict');

  if (baseHashEl) baseHashEl.textContent = baseHash ? baseHash.slice(0, 12) + '...' : '(알 수 없음)';
  if (serverHashEl) serverHashEl.textContent = serverHash ? serverHash.slice(0, 12) + '...' : '(알 수 없음)';

  const closeModal = () => {
    modal.classList.remove('active');
    modal.style.display = 'none';
  };
  window.closePdfConflictModal = closeModal;

  if (btnClose) btnClose.onclick = closeModal;
  if (btnCancel) btnCancel.onclick = closeModal;

  if (btnReload) {
    btnReload.onclick = () => {
      closeModal();
      if (typeof onReload === 'function') {
        onReload();
      }
    };
  }

  if (btnForce) {
    btnForce.onclick = () => {
      closeModal();
      if (typeof onForce === 'function') {
        onForce();
      }
    };
  }

  modal.style.display = 'flex';
  modal.classList.add('active');
}
window.openPdfConflictModal = openPdfConflictModal;

async function syncLatestLibraryEpoch() {
  try {
    const res = await fetch('/api/system/sync-status');
    if (res.ok) {
      const data = await res.json();
      if (data && typeof data.library_epoch === 'number') {
        state.lastSyncEpoch = data.library_epoch;
      }
    }
  } catch (_) {}
}
window.syncLatestLibraryEpoch = syncLatestLibraryEpoch;

function setupMultiDeviceSync() {
  let lastCheckTime = 0;
  let pendingVaultReload = false;
  const snackbar = document.getElementById('syncNotificationSnackbar');
  const btnRefresh = document.getElementById('btnSyncRefreshNow');
  const btnDismiss = document.getElementById('btnSyncDismiss');

  if (btnDismiss && snackbar) {
    btnDismiss.onclick = () => {
      snackbar.style.display = 'none';
      pendingVaultReload = false;
    };
  }

  if (btnRefresh && snackbar) {
    btnRefresh.onclick = async () => {
      snackbar.style.display = 'none';
      if (pendingVaultReload) {
        pendingVaultReload = false;
        if (typeof reloadToLibraryMain === 'function') {
          reloadToLibraryMain(50);
        } else {
          window.location.reload();
        }
        return;
      }
      if (typeof loadPapers === 'function') {
        await loadPapers(false);
      }
      if (typeof loadCollections === 'function') {
        loadCollections();
      }
    };
  }

  const checkSync = async () => {
    const now = Date.now();
    if (now - lastCheckTime < 5000) return; // At most once every 5 seconds

    if (document.visibilityState !== 'visible') return;

    try {
      const res = await fetch('/api/system/sync-status');
      if (!res.ok) return;
      const data = await res.json();
      lastCheckTime = Date.now(); // 스로틀 타임스탬프를 성공 후에 갱신하여 이벤트 유실 방지

      // Q2-b (DAT-P0-04): 다른 PC 점유 해제 등으로 서버 read_only 상태가 변경되면 즉시 UI·목록 복구
      if (typeof data.read_only === 'boolean' && typeof window.syncVaultReadOnlyState === 'function') {
        await window.syncVaultReadOnlyState(data.read_only);
      }

      // [Self-Mutation Isolation] If this client performed the last DB mutation,
      // silently advance our local sync epoch without prompting a false-positive snackbar.
      if (data.last_client_id && data.last_client_id === CLIENT_INSTANCE_ID) {
        state.lastSyncEpoch = data.library_epoch;
        return;
      }

      // Check if user is currently writing in a modal or editing text
      const isModalOpen = document.querySelector('.modal-backdrop[style*="display: flex"], .modal-backdrop[style*="display: block"]');
      const activeEl = document.activeElement;
      const isTyping = activeEl && (activeEl.tagName === 'INPUT' || activeEl.tagName === 'TEXTAREA');

      // 1. 이 탭의 서재 ID 와 일치하는 sync-status 응답만 에포크 비교에 사용 (다중 서재 동시 서빙)
      const currentLibId = (typeof PaperdanaStore !== 'undefined' && PaperdanaStore.getActiveLibraryId)
        ? PaperdanaStore.getActiveLibraryId()
        : (state.activeLibraryId || localStorage.getItem('paperdana_active_lib_id') || '');

      if (!currentLibId && data.library_id) {
        state.activeLibraryId = data.library_id;
        try { localStorage.setItem('paperdana_active_lib_id', data.library_id); } catch (_) { }
      } else if (data.library_id && currentLibId && data.library_id !== currentLibId) {
        // 이 창의 서재 ID 는 덮어쓰지 않고(DAT-01 교차 서재 보호 유지), 해당 응답의 에포크 비교만 건너뛴다.
        return;
      }

      // 2. 동일 서재 내 데이터 변경(Epoch) 감지
      if (state.lastSyncEpoch !== null && data.library_epoch > state.lastSyncEpoch) {
        state.lastSyncEpoch = data.library_epoch;

        if (isModalOpen || isTyping) {
          pendingVaultReload = false;
          if (snackbar) {
            const textSpan = snackbar.querySelector('.sync-notification-content span');
            if (textSpan) textSpan.textContent = '서재 내용이 변경되었습니다. 지금 새로고침하시겠습니까?';
            snackbar.style.display = 'flex';
          }
        } else {
          if (typeof loadPapers === 'function') {
            await loadPapers(false);
          }
          if (typeof loadCollections === 'function') {
            loadCollections();
          }
          // FE-05: 상세 화면 또는 PDF 리더에 열린 논문 객체의 notes/rev/서지 최신화 (비편집 시 자동 반영)
          const openReaderP = (typeof window.getCurrentReaderPaper === 'function') ? window.getCurrentReaderPaper() : null;
          const openPaperId = (state.currentView === 'reader' && openReaderP && openReaderP.id)
            ? openReaderP.id
            : ((state.currentView === 'detail' && state.selectedPaper && state.selectedPaper.id) ? state.selectedPaper.id : null);
          if (openPaperId) {
            try {
              const pRes = await fetch(`/api/papers/${openPaperId}`);
              if (pRes.ok) {
                const fresh = await pRes.json();
                if (fresh && fresh.id === openPaperId) {
                  if (state.selectedPaper && state.selectedPaper.id === openPaperId) {
                    const prevDetailNotes = state.selectedPaper.notes || '';
                    const detailHasUnsaved = dom.notesInput
                      && state.selectedPaper.notes !== undefined
                      && (dom.notesInput.value || '') !== prevDetailNotes;
                    Object.assign(state.selectedPaper, fresh);
                    if (dom.notesInput && document.activeElement !== dom.notesInput && !detailHasUnsaved) {
                      dom.notesInput.value = fresh.notes || '';
                      if (typeof renderNotes === 'function') renderNotes(fresh.notes || '');
                    }
                  }
                  if (openReaderP && openReaderP.id === openPaperId) {
                    Object.assign(openReaderP, fresh);
                    if (dom.readerNotesTextarea && document.activeElement !== dom.readerNotesTextarea
                      && !(typeof readerNotesDirty !== 'undefined' && readerNotesDirty)
                      && !(typeof readerNotesActiveTab !== 'undefined' && readerNotesActiveTab === 'collection')) {
                      dom.readerNotesTextarea.value = fresh.notes || '';
                      if (typeof renderReaderNotesPreview === 'function') renderReaderNotesPreview();
                    }
                  }
                }
              }
            } catch (_) { }
          }
        }
      } else if (state.lastSyncEpoch === null) {
        state.lastSyncEpoch = data.library_epoch;
      }
    } catch (_) { }
  };

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') checkSync();
  });
  window.addEventListener('focus', checkSync);

  // 15초 저빈도 폴링 (기존 45초 단축) — 창을 켜둔 상태에서도 타 기기 서재 전환 및 데이터 변경 신속 감지
  setInterval(() => {
    if (document.visibilityState === 'visible') checkSync();
  }, 15000);
}
window.setupMultiDeviceSync = setupMultiDeviceSync;

/* ==========================================================================
   Quick Notes Export to Attachment (TXT / MD / DOCX / HWPX)
   ========================================================================== */
let currentConvertFormat = 'hwpx';
let currentConvertTargetType = 'paper'; // 'paper' | 'collection'
let currentConvertColId = null;

function updateNotesExportButtons(markdownText) {
  const hasNotes = !!(markdownText && String(markdownText).trim().length > 0);
  if (dom.btnExportNotesTrigger) {
    dom.btnExportNotesTrigger.disabled = !hasNotes;
  }
  const btns = [
    dom.btnExportNotesTxt,
    dom.btnExportNotesMd,
    dom.btnExportNotesDocx,
    dom.btnExportNotesHwpx
  ];
  btns.forEach(btn => {
    if (btn) {
      btn.disabled = !hasNotes;
    }
  });
}

function updateColNotesExportButtons(markdownText) {
  const hasNotes = !!(markdownText && String(markdownText).trim().length > 0);
  const btns = [
    dom.btnExportColNotesTxt,
    dom.btnExportColNotesMd,
    dom.btnExportColNotesDocx,
    dom.btnExportColNotesHwpx
  ];
  btns.forEach(btn => {
    if (btn) {
      btn.disabled = !hasNotes;
    }
  });
}

function openConvertNotesModal(format, targetType = 'paper', targetColId = null) {
  currentConvertTargetType = targetType;
  currentConvertFormat = format.toLowerCase();
  const formatUpper = currentConvertFormat.toUpperCase();

  let notes = '';
  let title = '';
  const isCol = (targetType === 'collection');
  const memoTerm = isCol ? '컬렉션 메모' : '간단 메모';

  if (isCol) {
    const colId = targetColId || state.activeDetailCollectionId;
    if (!colId) return;
    currentConvertColId = colId;
    const col = (state.collections || []).find(c => c.id === colId);
    if (!col) return;
    title = col.name || '컬렉션';
    const liveText = (typeof window.getActiveCollectionDetailNotesText === 'function' && Number(state.activeDetailCollectionId) === Number(colId))
      ? window.getActiveCollectionDetailNotesText()
      : (col.notes || '');
    notes = String(liveText || '').trim();
  } else {
    currentConvertColId = null;
    if (!state.selectedPaper) return;
    title = state.selectedPaper.title || state.selectedPaper.filename || '무제_논문';
    notes = (dom.notesInput ? dom.notesInput.value : (state.selectedPaper.notes || '')).trim();
  }

  if (!notes) {
    showToast(`변환할 ${memoTerm} 없음`, 'warning');
    return;
  }

  // Update modal texts according to target type (TXT-02)
  const descEl = document.getElementById('convertNotesModalDesc');
  if (descEl) {
    descEl.textContent = '';
  }
  if (dom.convertNotesPrompt) {
    dom.convertNotesPrompt.innerHTML = `${escapeHtml(memoTerm)}를 <strong id="convertNotesFormatBadge">${formatUpper}</strong> 파일로 변환해 연결할까요?`;
  } else if (dom.convertNotesFormatBadge) {
    dom.convertNotesFormatBadge.textContent = formatUpper;
  }
  const chkLabelEl = document.getElementById('chkClearNotesLabelText');
  if (chkLabelEl) {
    chkLabelEl.textContent = `등록 후 ${memoTerm}의 내용 비우기`;
  }

  const now = new Date();
  const yy = String(now.getFullYear()).slice(-2);
  const mm = String(now.getMonth() + 1).padStart(2, '0');
  const dd = String(now.getDate()).padStart(2, '0');
  const dateStr = `${yy}${mm}${dd}`;

  // Exactly align with backend notes_exporter.py sanitize_filename_part & build_export_filename (TXT-01)
  let cleanTitle = title.replace(/[\\/:*?"<>|]+/g, '_').replace(/\s+/g, ' ').trim().replace(/^\.+|\.+$/g, '');
  cleanTitle = cleanTitle.slice(0, 120) || (isCol ? '컬렉션' : '무제_논문');
  const previewFilename = `[${memoTerm}, ${dateStr}] ${cleanTitle}.${currentConvertFormat}`;

  if (dom.convertNotesPreviewName) {
    dom.convertNotesPreviewName.textContent = previewFilename;
  }

  // Synchronize modal format chip buttons
  const modalFormatChips = document.querySelectorAll('#convertModalFormatChips [data-modal-format]');
  modalFormatChips.forEach(c => {
    c.classList.toggle('active', c.getAttribute('data-modal-format') === currentConvertFormat);
  });

  if (dom.chkClearNotesAfterConvert) {
    dom.chkClearNotesAfterConvert.checked = false; // Always reset to unchecked
  }
  // 261108 PDF 인덱싱 계획 §8: 논문에 PDF 주석이 있으면 '주석 모음 포함'을 보여 주고 켜 둔다
  const annotsOpt = document.getElementById('convertIncludeAnnotsOption');
  const annotsChk = document.getElementById('chkIncludeAnnotsInConvert');
  if (annotsOpt && annotsChk) {
    const hasAnnots = !isCol && !!(state.selectedPaper && state.selectedPaper.has_pdf_annotations);
    annotsOpt.style.display = hasAnnots ? '' : 'none';
    annotsChk.checked = true;
  }

  if (dom.modalConvertNotes) {
    dom.modalConvertNotes.classList.add('active');
    dom.modalConvertNotes.style.display = 'flex';
  }
}

function closeConvertNotesModal() {
  if (dom.modalConvertNotes) {
    dom.modalConvertNotes.classList.remove('active');
    dom.modalConvertNotes.style.display = 'none';
  }
}

async function executeConvertNotesToAttachment() {
  const format = currentConvertFormat;
  const clearNotes = !!(dom.chkClearNotesAfterConvert && dom.chkClearNotesAfterConvert.checked);

  if (dom.btnConfirmConvertNotes) {
    dom.btnConfirmConvertNotes.disabled = true;
    dom.btnConfirmConvertNotes.textContent = '변환 중...';
  }

  try {
    if (currentConvertTargetType === 'collection') {
      const colId = currentConvertColId || state.activeDetailCollectionId;
      if (!colId) throw new Error('선택된 컬렉션이 없습니다.');

      const res = await fetch(`/api/collections/${colId}/notes/convert-attachment`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ format: format, clear_notes: clearNotes })
      });

      if (!res.ok) {
        const errData = await res.json().catch(() => ({}));
        throw new Error(errData.detail || '문서 변환 실패');
      }

      const data = await res.json();
      if (typeof window.refreshCollectionDetailAttachments === 'function') {
        await window.refreshCollectionDetailAttachments(colId);
      }

      if (data.clear_notes) {
        const col = (state.collections || []).find(c => c.id === colId);
        if (col) col.notes = '';
        const colTa = document.getElementById('colDetailNotesInput');
        if (colTa && Number(state.activeDetailCollectionId) === Number(colId)) {
          colTa.value = '';
          const colPreview = document.getElementById('colDetailNotesRendered');
          if (colPreview) {
            colPreview.innerHTML = '<p class="notes-empty-hint">더블클릭하여 메모 작성 (실시간 자동 저장 · 마크다운 지원)</p>';
          }
        }
        readerColNotesCache[colId] = '';
      }

      closeConvertNotesModal();
      showToast(`메모 ${format.toUpperCase()} 변환 완료`, 'success');
    } else {
      if (!state.selectedPaper) return;
      const targetPaper = state.selectedPaper;
      const paperId = targetPaper.id;

      const annotsChk = document.getElementById('chkIncludeAnnotsInConvert');
      const includeAnnots = !annotsChk || annotsChk.checked;
      const res = await fetch(`/api/papers/${paperId}/notes/convert-attachment`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ format: format, clear_notes: clearNotes, include_annotations: includeAnnots })
      });

      if (!res.ok) {
        const errData = await res.json().catch(() => ({}));
        throw new Error(errData.detail || '문서 변환 실패');
      }

      const data = await res.json();

      // 1. Refresh connected documents (원본 객체와 목록 동기화, 상세 DOM은 동일 논문일 때만)
      if (data.attachments) {
        targetPaper.attachments = data.attachments;
        targetPaper.has_attachment = true;
        if (data.attachment) targetPaper.attachment = data.attachment;
      }

      const pInList = (state.papers || []).find(p => p.id === paperId);
      if (pInList && data.attachments) {
        pInList.attachments = data.attachments;
        pInList.has_attachment = true;
        if (data.attachment) pInList.attachment = data.attachment;
      }

      // 2. If clear_notes: clear in state, detail view, reader, grid card
      if (data.clear_notes) {
        targetPaper.notes = '';
        targetPaper.has_notes = false;
        if (pInList) {
          pInList.notes = '';
          pInList.has_notes = false;
        }
      }

      if (state.currentView === 'detail' && state.selectedPaper && state.selectedPaper.id === paperId) {
        renderAllConnectedResources(state.selectedPaper);
        if (data.clear_notes) {
          renderNotes('');
          if (dom.notesInput) dom.notesInput.value = '';
        }
      }
      if (data.clear_notes && currentReaderPaper && currentReaderPaper.id === paperId && dom.readerNotesTextarea) {
        dom.readerNotesTextarea.value = '';
      }

      // Update card markers in grid
      if (pInList) {
        updateCardMarkersInGrid(paperId, pInList);
        updateCardAttachmentInGrid(paperId, pInList);
      }

      closeConvertNotesModal();
      showToast(`메모 ${format.toUpperCase()} 변환 완료`, 'success');
    }

  } catch (err) {
    console.error('[Convert Notes Error]', err);
    showToast('문서 변환 중 오류 발생', 'error');
  } finally {
    if (dom.btnConfirmConvertNotes) {
      dom.btnConfirmConvertNotes.disabled = false;
      dom.btnConfirmConvertNotes.textContent = '변환 후 연결';
    }
  }
}

/* ==========================================================================
   Linked Research Document (1:1 Attachment) Logic
   ========================================================================== */
// [Modularized] formatFileSize moved to static/js/core/paperdana_core.js

function resetConnectedResourceDrawers() {
  if (dom.attachmentDropzone) {
    dom.attachmentDropzone.style.display = 'none';
    dom.attachmentDropzone.classList.remove('drag-active', 'drag-over');
  }
  if (dom.attachmentFileInput) {
    dom.attachmentFileInput.value = '';
  }
  if (dom.webLinkEmptyBox) {
    dom.webLinkEmptyBox.style.display = 'none';
  }
  if (dom.webLinkUrlInput) {
    dom.webLinkUrlInput.value = '';
  }
}

function updateConnectedResourcesState() {
  if (!state.selectedPaper) return;
  renderAllConnectedResources(state.selectedPaper);
}

function renderAllConnectedResources(paper) {
  if (!paper) return;
  resetConnectedResourceDrawers();
  const listContainer = dom.connectedResourcesList;
  const emptyBox = dom.connectedResourcesEmpty;
  if (!listContainer) return;

  const attachments = paper.attachments || (paper.attachment ? [paper.attachment] : []);
  let webLinks = paper.web_links || [];
  if (!webLinks.length && (paper.link_url || paper.google_doc_url)) {
    const single = (paper.link_url || paper.google_doc_url).trim();
    if (single) {
      webLinks = [{ id: 1, url: single, title: '외부 웹 링크' }];
    }
  }

  const hasItems = attachments.length > 0 || webLinks.length > 0;
  if (!hasItems) {
    listContainer.innerHTML = '';
    listContainer.style.display = 'none';
    if (emptyBox) emptyBox.style.display = 'none';
    return;
  }

  if (emptyBox) emptyBox.style.display = 'none';
  listContainer.style.display = 'flex';

  let html = '';
  // 1. Render Attachments
  attachments.forEach(att => {
    const ext = (att.file_ext || '').toLowerCase();
    const safeExt = ext.replace(/[^a-z0-9]/g, '');
    const sizeStr = formatFileSize(att.file_size);
    const dateStr = formatDateTimeString(att.updated_at || att.created_at);
    const rawDetailAttDlUrl = `/api/papers/${paper.id}/attachments/${att.id}/download`;
    const detailAttDlUrl = (typeof PaperdanaCore !== 'undefined' && typeof PaperdanaCore.withLibParam === 'function')
      ? PaperdanaCore.withLibParam(rawDetailAttDlUrl)
      : rawDetailAttDlUrl;
    html += `
      <div class="attachment-card" data-att-id="${att.id}">
        <div class="attachment-info-col">
          <span class="attachment-ext-badge ext-${safeExt}">${safeExt ? safeExt.toUpperCase() : 'DOC'}</span>
          <div class="attachment-text-wrap">
            <span class="attachment-filename">${escapeHtml(att.original_name || att.filename)}</span>
            <span class="attachment-meta">${sizeStr}${dateStr ? ' • ' + dateStr + ' 등록' : ''}</span>
          </div>
        </div>
        <div class="attachment-actions">
          <button type="button" class="btn-attachment-action btn-attachment-open" data-action="open-attachment" data-att-id="${att.id}" data-tooltip="열기" aria-label="열기">
            ${lucideIcon('book-open', `width="14" height="14"`)}
          </button>
          <a href="${escapeHtml(detailAttDlUrl)}" download="${escapeHtml(att.original_name || att.filename)}" class="btn-attachment-action btn-attachment-download" data-tooltip="다운로드" aria-label="다운로드">
            ${lucideIcon('download', `width="14" height="14"`)}
          </a>
          <button type="button" class="btn-attachment-action btn-attachment-unlink" data-action="unlink-attachment" data-att-id="${att.id}" data-tooltip="연결 해제" aria-label="연결 해제">
            ${lucideIcon('unlink', `width="14" height="14"`)}
          </button>
          <button type="button" class="btn-attachment-action btn-attachment-delete btn-danger" data-action="delete-attachment" data-att-id="${att.id}" data-tooltip="삭제" aria-label="삭제">
            ${lucideIcon('trash-2', `width="14" height="14"`)}
          </button>
        </div>
      </div>
    `;
  });

  // 2. Render Web Links
  webLinks.forEach(link => {
    const rawUrl = String(link.url || '').trim();
    const details = getWebLinkDetails(rawUrl);
    const titleText = escapeHtml(link.title || details.label);
    const urlText = escapeHtml(rawUrl);
    const safeHref = safeExternalHref(rawUrl);
    html += `
      <div class="weblink-card" data-link-id="${Number(link.id)}">
        <div class="weblink-info-col">
          <span class="weblink-ext-badge badge-${details.badge.toLowerCase()}">${details.badge}</span>
          <div class="weblink-text-wrap">
            <a href="${safeHref}" target="_blank" rel="noopener noreferrer" class="weblink-title-link">${titleText}</a>
            <span class="weblink-url-sub">${urlText}</span>
          </div>
        </div>
        <div class="weblink-actions">
          <a href="${safeHref}" target="_blank" rel="noopener noreferrer" class="btn-attachment-action btn-attachment-open" data-tooltip="새 탭에서 열기" aria-label="새 탭에서 열기">
            ${lucideIcon('external-link', `width="14" height="14"`)}
          </a>
          <button type="button" class="btn-attachment-action btn-attachment-replace" data-action="edit-weblink" data-link-id="${Number(link.id)}" data-url="${urlText}" data-title="${titleText}" data-tooltip="수정" aria-label="수정">
            ${lucideIcon('square-pen', `width="14" height="14"`)}
          </button>
          <button type="button" class="btn-attachment-action btn-attachment-delete btn-danger" data-action="delete-weblink" data-link-id="${Number(link.id)}" data-tooltip="삭제" aria-label="삭제">
            ${lucideIcon('trash-2', `width="14" height="14"`)}
          </button>
        </div>
      </div>
    `;
  });

  listContainer.innerHTML = html;

  listContainer.querySelectorAll('[data-action]').forEach(btn => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      const action = btn.dataset.action;
      if (action === 'open-attachment') {
        handleOpenAttachmentById(Number(btn.dataset.attId));
      } else if (action === 'unlink-attachment') {
        handleUnlinkAttachmentById(Number(btn.dataset.attId));
      } else if (action === 'delete-attachment') {
        handleDeleteAttachmentById(Number(btn.dataset.attId));
      } else if (action === 'edit-weblink') {
        openEditWebLinkModal(Number(btn.dataset.linkId), btn.dataset.url, btn.dataset.title);
      } else if (action === 'delete-weblink') {
        handleDeleteWebLinkById(Number(btn.dataset.linkId));
      }
    });
  });
}

async function uploadAttachmentFile(file) {
  if (!state.selectedPaper || !file) return;
  const paperId = state.selectedPaper.id;

  const warningMb = Number(state.settings?.attachment_limit_warning_mb) || 50;
  const blockMb = Number(state.settings?.attachment_limit_block_mb) || 100;
  const fileSizeMb = file.size / (1024 * 1024);

  if (fileSizeMb > blockMb) {
    showToast(`파일 크기 초과 (${fileSizeMb.toFixed(0)}MB > ${blockMb}MB)`, 'error');
    if (dom.attachmentDropzone) dom.attachmentDropzone.classList.remove('drag-active');
    return;
  }

  if (fileSizeMb > warningMb) {
    openSystemConfirmModal({
      title: '대용량 연결 문서 확인',
      subtitle: `${file.name} (${fileSizeMb.toFixed(1)}MB)`,
      body: `경고 기준(${warningMb}MB)을 초과하는 파일입니다. 계속 연결할까요?`,
      confirmText: '계속 연결',
      confirmClass: 'btn-primary',
      onConfirm: async () => {
        await executeAttachmentUpload(paperId, file);
      }
    });
    return;
  }

  await executeAttachmentUpload(paperId, file);
}

async function executeAttachmentUpload(paperId, file) {
  const targetPaper = (state.selectedPaper && state.selectedPaper.id === paperId)
    ? state.selectedPaper
    : (state.papers || []).find(p => p.id === paperId);

  const formData = new FormData();
  formData.append('file', file);

  try {
    if (dom.attachmentDropzone) {
      dom.attachmentDropzone.classList.remove('drag-active');
    }

    const res = await fetch(`/api/papers/${paperId}/attachments`, {
      method: 'POST',
      body: formData
    });
    const data = await res.json();

    if (res.ok) {
      const att = data.attachment;
      if (targetPaper) {
        targetPaper.attachments = data.attachments || [att];
        targetPaper.attachment = att;
        targetPaper.has_attachment = true;
        targetPaper.attachment_name = att.original_name;
      }

      // Update in global papers list
      const pInList = state.papers.find(p => p.id === paperId);
      if (pInList) {
        pInList.attachments = data.attachments || [att];
        pInList.attachment = att;
        pInList.has_attachment = true;
        pInList.attachment_name = att.original_name;
        updateCardAttachmentInGrid(paperId, pInList);
      }

      if (state.currentView === 'detail' && state.selectedPaper && state.selectedPaper.id === paperId) {
        renderAllConnectedResources(state.selectedPaper);
        if (dom.attachmentDropzone) dom.attachmentDropzone.style.display = 'none';
      }
      showToast('연결 문서 등록 완료', 'success');
    } else {
      showToast(`문서 업로드 실패`, 'error');
    }
  } catch (err) {
    showToast('문서 업로드 중 네트워크 오류 발생', 'error');
    console.error(err);
  } finally {
    if (dom.attachmentFileInput) {
      dom.attachmentFileInput.value = '';
    }
  }
}

function handleOpenAttachment() {
  if (!state.selectedPaper || !state.selectedPaper.attachment) return;
  const paperId = state.selectedPaper.id;
  // Open in client browser tab
  const legacyAttViewUrl = `/api/papers/${paperId}/attachment/view`;
  window.open(window.PaperdanaCore?.withLibParam ? window.PaperdanaCore.withLibParam(legacyAttViewUrl) : legacyAttViewUrl, '_blank');
}

async function handleUnlinkAttachment() {
  if (!state.selectedPaper || !state.selectedPaper.attachment) return;
  const targetPaper = state.selectedPaper;
  const paperId = targetPaper.id;
  const attName = targetPaper.attachment.original_name || '이 연결 문서';

  const ok = await confirmAsync({
    title: '연결 문서 해제',
    subtitle: attName,
    body: '논문과의 연결만 해제됩니다. attachments 폴더의 파일은 그대로 남습니다.',
    confirmText: '연결 해제',
    confirmClass: 'btn-secondary'
  });
  if (!ok) return;

  try {
    const res = await fetch(`/api/papers/${paperId}/attachment/unlink`, {
      method: 'POST'
    });
    const data = await res.json();

    if (res.ok) {
      targetPaper.attachment = null;
      targetPaper.attachments = [];
      targetPaper.has_attachment = !!(targetPaper.link_url || targetPaper.google_doc_url);
      targetPaper.attachment_name = '';

      const pInList = state.papers.find(p => p.id === paperId);
      if (pInList) {
        pInList.attachment = null;
        pInList.attachments = [];
        pInList.has_attachment = !!(pInList.link_url || pInList.google_doc_url);
        pInList.attachment_name = '';
        updateCardAttachmentInGrid(paperId, pInList);
      }

      if (state.currentView === 'detail' && state.selectedPaper && state.selectedPaper.id === paperId) {
        renderAllConnectedResources(state.selectedPaper);
      }
      showToast('연결 문서 해제 완료', 'info');
    } else {
      showToast(`연결 해제 실패`, 'error');
    }
  } catch (err) {
    showToast('연결 해제 요청 중 통신 오류 발생', 'error');
  }
}

async function handleDeleteAttachment() {
  if (!state.selectedPaper || !state.selectedPaper.attachment) return;
  const targetPaper = state.selectedPaper;
  const paperId = targetPaper.id;
  const attName = targetPaper.attachment.original_name || '이 연결 문서';

  const ok = await confirmAsync({
    title: '연결 문서 영구 삭제',
    subtitle: attName,
    body: '논문과의 연결이 끊기고 디스크(attachments/)의 파일도 영구 삭제됩니다.',
    confirmText: '영구 삭제',
    confirmClass: 'btn-danger'
  });
  if (!ok) return;

  try {
    const res = await fetch(`/api/papers/${paperId}/attachment?delete_file=true`, {
      method: 'DELETE'
    });
    const data = await res.json();

    if (res.ok) {
      targetPaper.attachment = null;
      targetPaper.attachments = [];
      targetPaper.has_attachment = !!(targetPaper.link_url || targetPaper.google_doc_url);
      targetPaper.attachment_name = '';

      const pInList = state.papers.find(p => p.id === paperId);
      if (pInList) {
        pInList.attachment = null;
        pInList.attachments = [];
        pInList.has_attachment = !!(pInList.link_url || pInList.google_doc_url);
        pInList.attachment_name = '';
        updateCardAttachmentInGrid(paperId, pInList);
      }

      if (state.currentView === 'detail' && state.selectedPaper && state.selectedPaper.id === paperId) {
        renderAllConnectedResources(state.selectedPaper);
      }
      showToast('연결 문서 삭제 완료', 'success');
    } else {
      showToast(`삭제 실패`, 'error');
    }
  } catch (err) {
    showToast('삭제 요청 중 통신 오류 발생', 'error');
  }
}

/**
 * 메모(간단 메모) 검색 연동 유틸리티 (v0.10.49).
 * - getMemoSearchTerms(query): 질의에서 메모 검색어(memo:/notes:/note:/n:/메모: 또는 자유어)를 추출
 * - isMemoHit(paper, terms): 논문의 메모에 검색어가 일치하는지 판별
 * - getMemoTooltipSnippet(text, terms): 검색어가 포함된 문맥 주변 스니펫 추출
 * - highlightMemoSearchTerms(containerEl, terms): DOM 텍스트 노드를 안전하게 순회하여 <mark class="search-hit"> 강조
 */
// [Modularized] getMemoSearchTerms, isMemoHit, getMemoTooltipSnippet moved to static/js/core/paperdana_core.js

function highlightMemoSearchTerms(containerEl, terms) {
  if (!containerEl || !terms || !terms.length) return;
  const validTerms = Array.from(new Set(
    terms
      .map(t => (typeof t === 'string' ? t.trim() : ''))
      .filter(t => t.length > 0)
  ));
  if (!validTerms.length) return;
  validTerms.sort((a, b) => b.length - a.length);

  const pattern = validTerms
    .map(t => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
    .join('|');
  const regex = new RegExp(`(${pattern})`, 'gi');

  const walker = document.createTreeWalker(
    containerEl,
    NodeFilter.SHOW_TEXT,
    {
      acceptNode(node) {
        if (!node.nodeValue || !node.nodeValue.trim()) return NodeFilter.FILTER_SKIP;
        const parent = node.parentElement;
        if (!parent) return NodeFilter.FILTER_SKIP;
        const tag = parent.tagName.toLowerCase();
        if (tag === 'script' || tag === 'style' || tag === 'textarea' || (tag === 'mark' && parent.classList.contains('search-hit'))) {
          return NodeFilter.FILTER_REJECT;
        }
        return NodeFilter.FILTER_ACCEPT;
      }
    }
  );

  const textNodes = [];
  let currentNode;
  while ((currentNode = walker.nextNode())) {
    textNodes.push(currentNode);
  }

  for (const textNode of textNodes) {
    const val = textNode.nodeValue;
    regex.lastIndex = 0;
    if (!regex.test(val)) continue;
    regex.lastIndex = 0;

    const parts = val.split(regex);
    if (parts.length <= 1) continue;

    const fragment = document.createDocumentFragment();
    for (const part of parts) {
      if (!part) continue;
      regex.lastIndex = 0;
      if (regex.test(part)) {
        const mark = document.createElement('mark');
        mark.className = 'search-hit';
        mark.textContent = part;
        fragment.appendChild(mark);
      } else {
        fragment.appendChild(document.createTextNode(part));
      }
    }
    if (textNode.parentNode) {
      textNode.parentNode.replaceChild(fragment, textNode);
    }
  }
}

window.getMemoSearchTerms = getMemoSearchTerms;
window.isMemoHit = isMemoHit;
window.getMemoTooltipSnippet = getMemoTooltipSnippet;
window.highlightMemoSearchTerms = highlightMemoSearchTerms;

/**
 * 시스템 표시(메모 · 연결 문서 · 본문 일치) 묶음 안쪽 HTML (v0.10.8).
 * - 리스트형: 메모·연결 문서 칸 고정(없으면 빈칸) — 위아래로 훑을 때 열이 반듯하게.
 *   검색 중 결과에 본문 일치가 한 편이라도 있으면 맨 오른쪽(가장 눈에 띄는 자리)에 본문 일치 칸(없는 행은 빈칸).
 * - 카드형: 고정 칸 없이 `메모 → 연결 문서 → 본문 일치`(맨 오른쪽, v0.10.9).
 * - 리스트형 검색 중에는 첫 줄의 커스텀 마커도 한 칸 비켜, 오른쪽 끝 세로 줄에 본문 일치만 남는다(.has-bodyhit-column).
 * 리스트형은 늘 묶음을 그리고(고정 칸), 카드형은 표시가 하나도 없으면 '' 를 돌려준다.
 */
let activeMetaSpecCache = { query: null, spec: null };
function getActiveMetaHighlightSpec() {
  const q = String(state.searchQuery || '').trim();
  if (activeMetaSpecCache.query !== q) {
    activeMetaSpecCache = {
      query: q,
      spec: (typeof parseMetaHighlightSpec === 'function')
        ? parseMetaHighlightSpec(q)
        : { active: false, query: '', free: [] }
    };
  }
  return activeMetaSpecCache.spec;
}

function getDesktopVisibleMetaFields(layoutMode) {
  const mode = layoutMode || getActiveViewLayout();
  if (mode === 'sheet' && window.SheetView && typeof window.SheetView.getVisibleMetaFields === 'function') {
    return window.SheetView.getVisibleMetaFields();
  }
  return ['title', 'authors', 'year', 'journal'];
}

function buildMetaHitChipHtml(paper, layoutMode) {
  const spec = getActiveMetaHighlightSpec();
  if (!spec || !spec.active || typeof getHiddenMetaHitInfo !== 'function') return '';
  const info = getHiddenMetaHitInfo(paper, spec, getDesktopVisibleMetaFields(layoutMode));
  if (!info) return '';
  return `<span class="sys-chip chip-metahit" data-tooltip="${escapeHtml(info.tooltip)}">${lucideIcon('search-check', 'width="14" height="14"')}</span>`;
}

let listMetaHitColumnCache = { papers: null, query: '', layout: '', active: false };
function listMetaHitColumnActive(layoutMode) {
  const spec = getActiveMetaHighlightSpec();
  if (!spec || !spec.active || typeof getHiddenMetaHitInfo !== 'function') return false;
  const mode = layoutMode || getActiveViewLayout();
  const q = spec.query;
  if (
    listMetaHitColumnCache.papers !== state.papers
    || listMetaHitColumnCache.query !== q
    || listMetaHitColumnCache.layout !== mode
  ) {
    const visibleFields = getDesktopVisibleMetaFields(mode);
    const active = (state.papers || []).some(p => Boolean(getHiddenMetaHitInfo(p, spec, visibleFields)));
    listMetaHitColumnCache = { papers: state.papers, query: q, layout: mode, active };
  }
  return listMetaHitColumnCache.active;
}

let smartWindowingRafId = 0;
function scheduleSmartSearchWindowing() {
  if (typeof applySmartSearchWindowing !== 'function' || !dom.paperGrid) return;
  const spec = getActiveMetaHighlightSpec();
  if (!spec || !spec.active) return;
  if (smartWindowingRafId) cancelAnimationFrame(smartWindowingRafId);
  smartWindowingRafId = requestAnimationFrame(() => {
    smartWindowingRafId = 0;
    if (!dom.paperGrid) return;
    applySmartSearchWindowing(dom.paperGrid, getActiveMetaHighlightSpec());
  });
}
window.scheduleSmartSearchWindowing = scheduleSmartSearchWindowing;

let paperGridWindowingResizeObserver = null;
let paperGridWindowingResizeTimer = null;
function ensurePaperGridWindowingObserver() {
  if (paperGridWindowingResizeObserver || !dom.paperGrid || typeof ResizeObserver !== 'function') return;
  paperGridWindowingResizeObserver = new ResizeObserver(() => {
    const spec = getActiveMetaHighlightSpec();
    if (!spec || !spec.active) return;
    if (paperGridWindowingResizeTimer) clearTimeout(paperGridWindowingResizeTimer);
    paperGridWindowingResizeTimer = setTimeout(() => {
      paperGridWindowingResizeTimer = null;
      scheduleSmartSearchWindowing();
    }, 80);
  });
  paperGridWindowingResizeObserver.observe(dom.paperGrid);
}

let listBodyHitColumnCache = { papers: null, active: false };
function listBodyHitColumnActive() {
  const FI = window.FulltextInspector;
  if (!FI || !FI.isContextActive()) return false;
  if (listBodyHitColumnCache.papers !== state.papers) {
    listBodyHitColumnCache = { papers: state.papers, active: (state.papers || []).some(p => p.search_hits) };
  }
  return listBodyHitColumnCache.active;
}

function formatDesktopReadingProgressLabel(paper) {
  if (!paper) return '';
  const page = Number(paper.last_read_page) || 0;
  const hasReadAt = Boolean(paper.last_read_at && String(paper.last_read_at).trim());
  if (page <= 1 && !hasReadAt) return '';
  if (page < 1) return '';
  const total = Number(paper.page_count || paper.total_pages) || 0;
  return total > 0 ? `${page}/${total}쪽` : `${page}쪽`;
}

function buildSystemIndicatorsInner(paper, bodyHitChipHtml, isListLayout, metaHitChipHtml = '') {
  const hasNotes = !!(paper.has_notes || (paper.notes && String(paper.notes).trim().length > 0));
  const hasWebLinks = !!(paper.link_url || paper.google_doc_url || (paper.web_links && paper.web_links.length > 0));
  const hasLinkedFiles = !!(paper.has_attachment || paper.attachment || paper.has_attachments || paper.has_linked_files || hasWebLinks);
  const linkedFileName = paper.attachment_name || (paper.attachment && paper.attachment.original_name) || (hasWebLinks ? '연결 웹 링크 등록됨' : '');
  const notesText = String(paper.notes_snippet || paper.notes || '').trim();

  const showReadingProgress = (state.activeCollectionId === null && !!state.onlyRecentRead);
  const progressLabel = showReadingProgress ? formatDesktopReadingProgressLabel(paper) : '';
  const progressBadgeHtml = progressLabel
    ? `<span class="reading-progress-badge" data-tooltip="최근 읽은 위치 ${escapeHtml(progressLabel)}">${escapeHtml(progressLabel)}</span>` : '';

  const memoTerms = (state.searchInfo && state.searchInfo.memo_terms) || getMemoSearchTerms(state.searchQuery);
  const isNotesHit = hasNotes && isMemoHit(paper, memoTerms);
  const hitClass = isNotesHit ? ' is-hit' : '';
  const tooltipSnippet = isNotesHit
    ? getMemoTooltipSnippet(paper.notes || notesText, memoTerms)
    : (notesText.slice(0, 80) + (notesText.length > 80 ? '...' : ''));
  const tooltipText = isNotesHit
    ? `메모 (검색어 일치): ${escapeHtml(tooltipSnippet)}`
    : `메모: ${escapeHtml(tooltipSnippet)}`;

  const notesChip = hasNotes
    ? `<span class="sys-chip chip-notes${hitClass}" data-tooltip="${tooltipText}">${getMarkerSvg('memo')}</span>` : '';
  const filesChip = hasLinkedFiles
    ? `<span class="sys-chip chip-files" data-tooltip="첨부: ${escapeHtml(linkedFileName || '별도 문서 연결됨')}">${getMarkerSvg('attachment')}</span>` : '';
  const slot = '<span class="sys-chip sys-chip-slot" aria-hidden="true"></span>';
  if (isListLayout) {
    const metaCol = listMetaHitColumnActive() ? (metaHitChipHtml || slot) : '';
    const bodyCol = listBodyHitColumnActive() ? (bodyHitChipHtml || slot) : '';
    return `${progressBadgeHtml}${notesChip || slot}${filesChip || slot}${metaCol}${bodyCol}`;
  }
  if (!progressBadgeHtml && !notesChip && !filesChip && !metaHitChipHtml && !bodyHitChipHtml) return '';
  // v0.10.9 + 261209: 카드형도 검색 일치 칩(비노출 서지 -> 본문 일치)은 맨 오른쪽
  return `${progressBadgeHtml}${notesChip}${filesChip}${metaHitChipHtml || ''}${bodyHitChipHtml || ''}`;
}

function updateCardAttachmentInGrid(paperId, paper) {
  const card = dom.paperGrid.querySelector(`.paper-card[data-id="${paperId}"]`);
  if (!card) return;

  const hasNotes = !!(paper.has_notes || (paper.notes && String(paper.notes).trim().length > 0));
  const hasWebLinks = !!(paper.link_url || paper.google_doc_url || (paper.web_links && paper.web_links.length > 0));
  const hasLinkedFiles = !!(paper.has_attachment || paper.attachment || paper.has_attachments || paper.has_linked_files || hasWebLinks);
  const linkedFileName = paper.attachment_name || (paper.attachment && paper.attachment.original_name) || (hasWebLinks ? '연결 웹 링크 등록됨' : '');

  // 첨부 갱신 때 search_hits 가 없는 응답이 와도 현재 검색의 본문 일치 칩은 유지한다
  const listed = (state.papers || []).find(p => p.id === paperId);
  const mergedPaper = paper.search_hits ? paper : (listed ? { ...listed, ...paper } : paper);
  const bodyHitChipHtml = typeof buildBodyHitChipHtml === 'function'
    ? buildBodyHitChipHtml(mergedPaper) : '';
  const activeMode = dom.paperGrid && dom.paperGrid.classList.contains('view-layout-sheet')
    ? 'sheet'
    : (dom.paperGrid && dom.paperGrid.classList.contains('view-layout-list') ? 'list' : 'card');
  const metaHitChipHtml = buildMetaHitChipHtml(mergedPaper, activeMode);
  const isRowLikeLayout = (activeMode === 'list' || activeMode === 'sheet');
  const innerHtml = buildSystemIndicatorsInner(mergedPaper, bodyHitChipHtml, isRowLikeLayout, metaHitChipHtml);
  let indicatorsContainer = card.querySelector('.card-system-indicators');
  if (innerHtml) {
    if (!indicatorsContainer) {
      const hostContainer = card.querySelector('.card-meta-row') || card.querySelector('.list-col-system');
      if (hostContainer) {
        indicatorsContainer = document.createElement('div');
        indicatorsContainer.className = 'card-system-indicators';
        hostContainer.appendChild(indicatorsContainer);
      }
    }
    if (indicatorsContainer) indicatorsContainer.innerHTML = innerHtml;
  } else if (indicatorsContainer) {
    indicatorsContainer.remove();
  }
}

function initAttachmentListeners() {
  if (dom.attachmentDropzone && dom.attachmentFileInput) {
    dom.attachmentDropzone.addEventListener('click', () => {
      dom.attachmentFileInput.click();
    });

    dom.attachmentDropzone.addEventListener('dragenter', (e) => {
      e.preventDefault();
      e.stopPropagation();
      e.stopImmediatePropagation();
      dom.attachmentDropzone.classList.add('drag-active');
    });

    dom.attachmentDropzone.addEventListener('dragover', (e) => {
      if (typeof PaperdanaCore !== 'undefined' && typeof PaperdanaCore.hasCapability === 'function' && !PaperdanaCore.hasCapability('upload_pdf')) return;
      e.preventDefault();
      e.stopPropagation();
      e.stopImmediatePropagation();
      dom.attachmentDropzone.classList.add('drag-active');
    });

    dom.attachmentDropzone.addEventListener('dragleave', (e) => {
      e.preventDefault();
      e.stopPropagation();
      e.stopImmediatePropagation();
      dom.attachmentDropzone.classList.remove('drag-active');
    });

    dom.attachmentDropzone.addEventListener('drop', (e) => {
      if (typeof PaperdanaCore !== 'undefined' && typeof PaperdanaCore.hasCapability === 'function' && !PaperdanaCore.hasCapability('upload_pdf')) return;
      e.preventDefault();
      e.stopPropagation();
      e.stopImmediatePropagation();
      dom.attachmentDropzone.classList.remove('drag-active');
      if (e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files.length > 0) {
        uploadAttachmentFile(e.dataTransfer.files[0]);
      }
    });

    dom.attachmentFileInput.addEventListener('change', (e) => {
      if (typeof PaperdanaCore !== 'undefined' && typeof PaperdanaCore.hasCapability === 'function' && !PaperdanaCore.hasCapability('upload_pdf')) return;
      if (e.target.files && e.target.files.length > 0) {
        uploadAttachmentFile(e.target.files[0]);
      }
    });
  }

  if (dom.btnAttachmentReplace && dom.attachmentFileInput) {
    dom.btnAttachmentReplace.addEventListener('click', () => {
      dom.attachmentFileInput.click();
    });
  }

  if (dom.btnAttachmentUnlink) {
    dom.btnAttachmentUnlink.addEventListener('click', handleUnlinkAttachment);
  }

  if (dom.btnAttachmentOpen) {
    dom.btnAttachmentOpen.addEventListener('click', handleOpenAttachment);
  }

  if (dom.btnAttachmentDelete) {
    dom.btnAttachmentDelete.addEventListener('click', handleDeleteAttachment);
  }

  if (dom.btnTriggerAddAttachment) {
    dom.btnTriggerAddAttachment.addEventListener('click', () => {
      if (!dom.attachmentDropzone) return;
      const isVisible = dom.attachmentDropzone.style.display !== 'none';
      dom.attachmentDropzone.style.display = isVisible ? 'none' : 'flex';
      if (!isVisible) {
        if (dom.webLinkEmptyBox) dom.webLinkEmptyBox.style.display = 'none';
        dom.attachmentDropzone.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
      }
    });
  }
}

/* ==========================================================================
   Linked Web Link Logic
   ========================================================================== */
function getWebLinkDetails(url) {
  const clean = (url || '').trim();
  if (!clean) return { badge: 'LINK', label: '연결된 웹 링크', url: '' };

  let badge = 'LINK';
  let label = '연결된 웹 링크';

  if (clean.includes('docs.google.com')) {
    badge = 'DOCS';
    label = 'Google Docs 문서';
  } else if (clean.includes('notion.so') || clean.includes('notion.site')) {
    badge = 'NOTION';
    label = 'Notion 페이지';
  } else if (clean.includes('github.com')) {
    badge = 'GITHUB';
    label = 'GitHub 저장소';
  } else if (clean.includes('overleaf.com')) {
    badge = 'TEX';
    label = 'Overleaf 문서';
  }

  return { badge, label, url: clean };
}

function renderWebLinkSection(url) {
  if (!dom.detailWebLinkBox) return;
  const cleanUrl = (url || '').trim();
  const safeUrl = (cleanUrl && typeof safeExternalHref === 'function') ? safeExternalHref(cleanUrl) : '#';

  if (!cleanUrl || safeUrl === '#') {
    if (dom.webLinkCard) dom.webLinkCard.style.display = 'none';
    if (dom.webLinkEmptyBox) dom.webLinkEmptyBox.style.display = 'none';
    if (dom.webLinkUrlInput) dom.webLinkUrlInput.value = '';
    if (dom.webLinkText) {
      dom.webLinkText.href = '#';
      dom.webLinkText.textContent = '';
    }
    if (dom.btnWebLinkOpen) dom.btnWebLinkOpen.href = '#';
    updateConnectedResourcesState();
    return;
  }

  // Linked State
  if (dom.webLinkEmptyBox) dom.webLinkEmptyBox.style.display = 'none';
  if (dom.webLinkCard) dom.webLinkCard.style.display = 'flex';

  const details = getWebLinkDetails(safeUrl);

  if (dom.webLinkBadge) {
    dom.webLinkBadge.textContent = details.badge;
  }
  if (dom.webLinkText) {
    dom.webLinkText.href = safeUrl;
    dom.webLinkText.textContent = details.label;
  }
  if (dom.webLinkUrlSub) {
    dom.webLinkUrlSub.textContent = safeUrl;
    dom.webLinkUrlSub.removeAttribute('data-tooltip');
  }
  if (dom.btnWebLinkOpen) {
    dom.btnWebLinkOpen.href = safeUrl;
  }
  updateConnectedResourcesState();
}

function initWebLinkListeners() {
  if (dom.btnTriggerAddWebLink) {
    dom.btnTriggerAddWebLink.addEventListener('click', () => {
      if (!dom.webLinkEmptyBox) return;
      const isVisible = dom.webLinkEmptyBox.style.display !== 'none';
      dom.webLinkEmptyBox.style.display = isVisible ? 'none' : 'flex';
      if (!isVisible) {
        if (dom.attachmentDropzone) dom.attachmentDropzone.style.display = 'none';
        if (dom.webLinkUrlInput) {
          dom.webLinkUrlInput.focus();
        }
        dom.webLinkEmptyBox.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
      }
    });
  }

  if (dom.btnCancelWebLink) {
    dom.btnCancelWebLink.addEventListener('click', () => {
      if (dom.webLinkEmptyBox) dom.webLinkEmptyBox.style.display = 'none';
      if (dom.webLinkUrlInput) dom.webLinkUrlInput.value = '';
    });
  }

  if (dom.btnSaveWebLink && dom.webLinkUrlInput) {
    dom.btnSaveWebLink.addEventListener('click', async () => {
      let url = dom.webLinkUrlInput.value.trim();
      if (!url) {
        showToast('웹 링크 URL 입력 필요', 'warning');
        return;
      }
      // Auto-prepend https:// if no scheme is specified (e.g. naver.com -> https://naver.com)
      if (!/^https?:\/\//i.test(url)) {
        url = 'https://' + url;
      }
      if (!state.selectedPaper) return;
      const targetPaper = state.selectedPaper;
      const paperId = targetPaper.id;

      try {
        const res = await fetch(`/api/papers/${paperId}/web-links`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ url: url })
        });
        if (!res.ok) {
          const errData = await res.json().catch(() => null);
          throw new Error(errData?.detail || '저장 실패');
        }
        const data = await res.json();

        targetPaper.web_links = data.links || [];
        targetPaper.link_url = url;
        targetPaper.google_doc_url = url;
        targetPaper.has_attachment = data.paper?.has_attachment || true;
        targetPaper.attachment_name = data.paper?.attachment_name || '연결 웹 링크 등록됨';

        const pInList = state.papers.find(p => p.id === paperId);
        if (pInList) {
          pInList.web_links = data.links || [];
          pInList.link_url = url;
          pInList.google_doc_url = url;
          pInList.has_attachment = targetPaper.has_attachment;
          pInList.attachment_name = targetPaper.attachment_name;
          updateCardAttachmentInGrid(paperId, pInList);
        }
        if (state.currentView === 'detail' && state.selectedPaper && state.selectedPaper.id === paperId) {
          renderAllConnectedResources(state.selectedPaper);
        }
        if (dom.webLinkEmptyBox) dom.webLinkEmptyBox.style.display = 'none';
        if (dom.webLinkUrlInput) dom.webLinkUrlInput.value = '';
        showToast('웹 링크 연결 완료', 'success');
      } catch (err) {
        showToast(`웹 링크 연결 실패`, 'error');
      }
    });

    dom.webLinkUrlInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        dom.btnSaveWebLink.click();
      }
    });
  }

  if (dom.btnWebLinkEdit) {
    dom.btnWebLinkEdit.addEventListener('click', () => {
      if (!state.selectedPaper) return;
      if (dom.webLinkCard) dom.webLinkCard.style.display = 'none';
      if (dom.webLinkEmptyBox) dom.webLinkEmptyBox.style.display = 'flex';
      if (dom.webLinkUrlInput) {
        dom.webLinkUrlInput.value = state.selectedPaper.link_url || state.selectedPaper.google_doc_url || '';
        dom.webLinkUrlInput.focus();
        dom.webLinkEmptyBox.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
      }
    });
  }

  if (dom.btnWebLinkUnlink) {
    dom.btnWebLinkUnlink.addEventListener('click', async () => {
      if (!state.selectedPaper) return;
      const ok = await confirmAsync({
        title: '웹 링크 해제',
        body: '연결된 웹 링크를 해제하시겠습니까?',
        confirmText: '해제',
        confirmClass: 'btn-secondary'
      });
      if (!ok) return;

      try {
        const res = await fetch(`/api/papers/${state.selectedPaper.id}/link-url`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ link_url: '' })
        });
        if (!res.ok) throw new Error('해제 실패');
        const data = await res.json();

        state.selectedPaper.link_url = '';
        state.selectedPaper.google_doc_url = '';
        state.selectedPaper.has_attachment = data.has_attachment;
        state.selectedPaper.attachment_name = data.attachment_name;
        renderWebLinkSection('');

        const pInList = state.papers.find(p => p.id === state.selectedPaper.id);
        if (pInList) {
          pInList.link_url = '';
          pInList.google_doc_url = '';
          pInList.has_attachment = data.has_attachment;
          pInList.attachment_name = data.attachment_name;
          updateCardAttachmentInGrid(state.selectedPaper.id, pInList);
        }
        showToast('웹 링크 연결 해제 완료', 'info');
      } catch (err) {
        showToast(`연결 해제 실패`, 'error');
      }
    });
  }
}




function convertToHancomQuotes(text) {
  if (!text) return text;
  return text
    .replace(/\u300C/g, '\uFF62')
    .replace(/\u300D/g, '\uFF63')
    .replace(/\u300E/g, '\u{F0854}')
    .replace(/\u300F/g, '\u{F0855}');
}

function formatSinglePaperCitation(paper, hwpQuotes = false) {
  if (!paper) return '';
  let activeId = state.settings?.active_citation_format || 'preset_default';
  if (activeId === 'preset_kci') activeId = 'preset_default';
  const customList = state.settings?.custom_citation_formats || [];
  if (!DEFAULT_CITATION_PRESETS[activeId] && !customList.some(c => c.id === activeId)) {
    activeId = 'preset_default';
  }

  const foundCustom = customList.find(c => c.id === activeId);
  const template = foundCustom ? foundCustom.template : (DEFAULT_CITATION_PRESETS[activeId]?.template || DEFAULT_CITATION_PRESETS.preset_default?.template || '{저자}, 「{제목}」, 『{학술지}』 {권호_단축}, {발행처}, {연도}');
  let text = renderCitationTemplate(template, paper);

  if (hwpQuotes) {
    text = convertToHancomQuotes(text);
  }
  return text;
}

async function copySelectedPapersBiblio(hwpQuotes = false) {
  let targetPapers = [];
  if (typeof window.isPdfReaderActive === 'function' && window.isPdfReaderActive() && currentReaderPaper) {
    targetPapers = [currentReaderPaper];
  } else if (state.currentView === 'detail' && state.selectedPaper) {
    targetPapers = [state.selectedPaper];
  } else if (state.selectedPaperIds && state.selectedPaperIds.size > 0) {
    const pMap = new Map((state.papers || []).map(p => [p.id, p]));
    targetPapers = Array.from(state.selectedPaperIds).map(id => pMap.get(id)).filter(Boolean);
  } else if (state.selectedPaper) {
    targetPapers = [state.selectedPaper];
  }

  if (targetPapers.length === 0) {
    showToast('선택된 논문 없음', 'info');
    return;
  }

  try {
    const lines = targetPapers.map(p => formatSinglePaperCitation(p, hwpQuotes)).filter(Boolean);
    if (lines.length === 0) {
      showToast('서지정보 추출 불가', 'warning');
      return;
    }
    const fullText = lines.join('\n');
    const copied = await copyTextWithFallback(fullText);
    if (!copied) throw new Error('Clipboard copy failed');

    let activeId = state.settings?.active_citation_format || 'preset_default';
    if (activeId === 'preset_kci') activeId = 'preset_default';
    const customList = state.settings?.custom_citation_formats || [];
    const foundCustom = customList.find(c => c.id === activeId);
    const formatName = foundCustom ? foundCustom.name : (DEFAULT_CITATION_PRESETS[activeId]?.name || '기본');

    const prefix = hwpQuotes ? '한컴 서지정보' : '서지정보';
    const formatSuffix = formatName !== '기본' ? `(${formatName})` : '';
    const countSuffix = targetPapers.length > 1 ? ` ${targetPapers.length}편` : '';
    showToast(`${prefix}${formatSuffix} 복사 완료${countSuffix}`, 'success');
  } catch (err) {
    console.error('[copySelectedPapersBiblio Error]', err);
    showToast('서지정보 복사 중 오류 발생', 'error');
  }
}

async function handleCopyBiblio(hwpQuotes = false) {
  return copySelectedPapersBiblio(hwpQuotes);
}

// [Modularized] Metadata edit and rename modals moved to static/js/modules/modal_editor.js


// [Modularized] In-App PDF Reader Modal system moved to static/js/modules/pdf_viewer.js
/* ==========================================================================
   Drag & Drop Handling
   ========================================================================== */
function initDragAndDrop() {
  let dragCounter = 0;

  function isIgnoredDropTarget(e) {
    // Only allow main library PDF drag-and-drop if current view is library
    if (state.currentView !== 'library') return true;

    const target = e && e.target && e.target.closest ? e.target : null;
    if (!target) return false;

    // Ignore if dragging over detail views, settings, active modals, attachment dropzones, or addon surfaces
    if (target.closest('#paperDetailView, #collectionDetailView, #settingsView, #addonsView, #addonPageView, #addonOverlayLayer, .modal-backdrop, #attachmentDropzone, #colDetailAttachmentsDropzone, [data-addon-dropzone], .addon-panel')) {
      return true;
    }

    // 애드온 인스펙터가 열려 있을 때 우측 도킹 패널 영역으로 끌어넣는 파일은 애드온에 양보
    if (target.closest('#rightPanelDock') && window.Addons && typeof window.Addons.overlayOpen === 'function' && window.Addons.overlayOpen()) {
      return true;
    }

    return false;
  }

  // UI 내부 버튼, 아이콘, 컨텍스트 메뉴 이미지 등의 불필요한 브라우저 고스트 드래그 원천 차단
  window.addEventListener('dragstart', (e) => {
    if (e.target && e.target.closest && e.target.closest('.card-context-menu, .btn-context-hwp, .btn-copy-biblio-hwp, .detail-biblio-bar, .biblio-copy-btn-group, [draggable="false"]')) {
      e.preventDefault();
    }
  });

  window.addEventListener('dragenter', (e) => {
    // Only respond to OS file dragging, NOT internal card drag
    if (!e.dataTransfer || !e.dataTransfer.types || !e.dataTransfer.types.includes('Files')) {
      return;
    }
    if (typeof PaperdanaCore !== 'undefined' && typeof PaperdanaCore.hasCapability === 'function' && !PaperdanaCore.hasCapability('upload_pdf')) {
      return;
    }
    if (isIgnoredDropTarget(e)) {
      if (dom.dragDropOverlay) dom.dragDropOverlay.classList.remove('active');
      dragCounter = 0;
      return;
    }
    e.preventDefault();
    dragCounter++;
    if (dom.dragDropOverlay) dom.dragDropOverlay.classList.add('active');
  });

  window.addEventListener('dragover', (e) => {
    if (e.dataTransfer && e.dataTransfer.types && e.dataTransfer.types.includes('Files')) {
      if (typeof PaperdanaCore !== 'undefined' && typeof PaperdanaCore.hasCapability === 'function' && !PaperdanaCore.hasCapability('upload_pdf')) {
        return;
      }
      if (isIgnoredDropTarget(e)) {
        if (dom.dragDropOverlay) dom.dragDropOverlay.classList.remove('active');
        dragCounter = 0;
        return;
      }
      e.preventDefault();
      e.dataTransfer.dropEffect = 'copy';
      // dragenter가 건너뛰어지더라도 dragover 시점에 오버레이 확실히 활성화 유지
      if (dom.dragDropOverlay && !dom.dragDropOverlay.classList.contains('active')) {
        dom.dragDropOverlay.classList.add('active');
        dragCounter = 1;
      }
    }
  });

  window.addEventListener('dragleave', (e) => {
    if (!e.dataTransfer || !e.dataTransfer.types || !e.dataTransfer.types.includes('Files')) {
      return;
    }
    e.preventDefault();
    dragCounter--;
    // 창 밖으로 완전히 벗어났거나 카운터가 0 이하일 때만 해제
    if (dragCounter <= 0 || !e.relatedTarget || (e.clientX <= 0 && e.clientY <= 0)) {
      if (dom.dragDropOverlay) dom.dragDropOverlay.classList.remove('active');
      dragCounter = 0;
    }
  });

  window.addEventListener('drop', (e) => {
    if (!e.dataTransfer || !e.dataTransfer.types || !e.dataTransfer.types.includes('Files')) {
      return;
    }
    dragCounter = 0;
    if (dom.dragDropOverlay) dom.dragDropOverlay.classList.remove('active');
    if (e.defaultPrevented || isIgnoredDropTarget(e)) {
      return;
    }
    if (typeof PaperdanaCore !== 'undefined' && typeof PaperdanaCore.hasCapability === 'function' && !PaperdanaCore.hasCapability('upload_pdf')) {
      e.preventDefault();
      return;
    }
    e.preventDefault();

    if (e.dataTransfer.files && e.dataTransfer.files.length > 0) {
      handleMultipleFileUpload(e.dataTransfer.files);
    }
  });
}

/* ==========================================================================
   Client Error Log Ring Buffer & Toast
   ========================================================================== */
const PaperdanaErrorLog = (() => {
  const MAX_ENTRIES = 40;
  const entries = [];

  function formatTime(d) {
    const pad = (n) => String(n).padStart(2, '0');
    return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
  }

  function record(level, message, source = 'ui') {
    const clean = String(message == null ? '' : message).replace(/\s+/g, ' ').trim();
    if (!clean) return;
    const lv = String(level || 'ERROR').toUpperCase();
    const src = String(source || 'ui').trim() || 'ui';
    const last = entries[entries.length - 1];
    const now = Date.now();
    // 2초 이내 동일 메시지 연속 중복 방지
    if (last && last.level === lv && last.message === clean && (now - last.ts) < 2000) {
      return;
    }
    entries.push({
      ts: now,
      time: formatTime(new Date(now)),
      level: lv,
      source: src,
      message: clean.length > 400 ? `${clean.slice(0, 397)}...` : clean,
    });
    if (entries.length > MAX_ENTRIES) {
      entries.splice(0, entries.length - MAX_ENTRIES);
    }
  }

  function list() {
    return entries.map((e) => Object.assign({}, e));
  }

  function count() {
    return entries.length;
  }

  function format(maxItems = 25) {
    if (!entries.length) return '';
    return entries
      .slice(-maxItems)
      .map((e) => `[${e.time} ${e.level} ${e.source}] ${e.message}`)
      .join('\n');
  }

  function clear() {
    entries.length = 0;
  }

  window.addEventListener('error', (ev) => {
    const msg = (ev && ev.message) ? ev.message : 'Uncaught script error';
    const loc = (ev && ev.filename) ? ` (${String(ev.filename).split('/').pop()}:${ev.lineno || 0})` : '';
    record('JS_ERROR', `${msg}${loc}`, 'window');
  });

  window.addEventListener('unhandledrejection', (ev) => {
    const reason = ev ? ev.reason : null;
    const msg = (reason && reason.message) ? reason.message : String(reason || 'Unhandled promise rejection');
    record('JS_ERROR', msg, 'promise');
  });

  return { record, list, count, format, clear };
})();
window.PaperdanaErrorLog = PaperdanaErrorLog;

async function copyTextWithFallback(text) {
  const value = String(text == null ? '' : text);
  if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
    try {
      await navigator.clipboard.writeText(value);
      return true;
    } catch (_) {
      // HTTP 원격 접속 등에서는 execCommand 폴백 사용
    }
  }
  const ta = document.createElement('textarea');
  ta.value = value;
  ta.setAttribute('readonly', '');
  ta.style.position = 'fixed';
  ta.style.opacity = '0';
  document.body.appendChild(ta);
  ta.select();
  let ok = false;
  try {
    ok = document.execCommand('copy');
  } catch (_) {
    ok = false;
  }
  document.body.removeChild(ta);
  return ok;
}

function getToastIconHtml(type) {
  const iconMap = {
    info: `${lucideIcon('info', `width="16" height="16"`)}`,
    success: `${lucideIcon('circle-check', `width="16" height="16"`)}`,
    warning: `${lucideIcon('triangle-alert', `width="16" height="16"`)}`,
    error: `${lucideIcon('circle-x', `width="16" height="16"`)}`
  };
  return iconMap[type] || iconMap.info;
}

function showToast(message, type = 'info', duration = undefined, action = null) {
  if (type === 'error' || type === 'warning') {
    PaperdanaErrorLog.record(type === 'error' ? 'ERROR' : 'WARN', message, 'toast');
  }
  if (!dom.toastContainer) return null;

  const icon = getToastIconHtml(type);
  const rawMessage = String(message == null ? '' : message);

  const toast = document.createElement('div');
  toast.className = `toast ${type}`;
  toast.innerHTML = `
    <span class="toast-icon">${icon}</span>
    <span class="toast-msg">${escapeHtml(rawMessage)}</span>
  `;

  let dismissed = false;
  let dismissTimer = null;
  let remainingMs = (typeof duration === 'number')
    ? duration
    : (type === 'error' ? 7000 : 4000);
  let timerStartedAt = 0;

  const clearDismissTimer = () => {
    if (dismissTimer) {
      clearTimeout(dismissTimer);
      dismissTimer = null;
    }
  };

  const dismiss = () => {
    if (dismissed) return;
    dismissed = true;
    clearDismissTimer();
    toast.style.opacity = '0';
    toast.style.transform = 'translateX(-100%)';
    toast.style.transition = 'all 0.22s cubic-bezier(0.4, 0, 1, 1)';
    setTimeout(() => toast.remove(), 230);
  };

  const scheduleDismiss = (ms) => {
    clearDismissTimer();
    if (dismissed || ms <= 0) return;
    remainingMs = ms;
    timerStartedAt = Date.now();
    dismissTimer = setTimeout(dismiss, ms);
  };

  if (action && typeof action.onClick === 'function') {
    const btnAction = document.createElement('button');
    btnAction.type = 'button';
    btnAction.className = 'toast-action-btn';
    btnAction.textContent = action.label || '실행 취소';
    btnAction.onclick = (e) => {
      e.stopPropagation();
      action.onClick();
      if (!action.keepOpen) toast.remove();
    };
    toast.appendChild(btnAction);
    if (typeof duration !== 'number' && remainingMs < 6000) remainingMs = 6000;
  }

  if (type === 'error' || type === 'warning') {
    const utilGroup = document.createElement('span');
    utilGroup.className = 'toast-util-group';

    const copyBtn = document.createElement('button');
    copyBtn.type = 'button';
    copyBtn.className = 'toast-util-btn';
    copyBtn.setAttribute('aria-label', '오류 메시지 복사');
    copyBtn.setAttribute('data-tooltip', '메시지 복사');
    copyBtn.innerHTML = lucideIcon('copy', 'width="13" height="13"');
    copyBtn.addEventListener('click', async (e) => {
      e.stopPropagation();
      const ok = await copyTextWithFallback(rawMessage);
      if (ok) {
        copyBtn.classList.add('is-copied');
        copyBtn.innerHTML = lucideIcon('check', 'width="13" height="13"');
        setTimeout(() => {
          if (copyBtn.isConnected) {
            copyBtn.classList.remove('is-copied');
            copyBtn.innerHTML = lucideIcon('copy', 'width="13" height="13"');
          }
        }, 1400);
      }
    });
    utilGroup.appendChild(copyBtn);

    if (type === 'error' && typeof window.openHelpFeedbackSection === 'function') {
      const logBtn = document.createElement('button');
      logBtn.type = 'button';
      logBtn.className = 'toast-util-btn';
      logBtn.setAttribute('aria-label', '오류 로그 보기 및 버그 제보');
      logBtn.setAttribute('data-tooltip', '오류 로그 · 버그 제보');
      logBtn.innerHTML = lucideIcon('bug', 'width="13" height="13"');
      logBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        dismiss();
        window.openHelpFeedbackSection({ category: 'bug', includeLog: true });
      });
      utilGroup.appendChild(logBtn);
    }

    toast.appendChild(utilGroup);
  }

  // 마우스 호버·텍스트 선택 중 자동 닫힘 일시정지
  toast.addEventListener('mouseenter', () => {
    if (dismissTimer) {
      const elapsed = Date.now() - timerStartedAt;
      remainingMs = Math.max(1800, remainingMs - elapsed);
      clearDismissTimer();
    }
  });
  toast.addEventListener('mouseleave', () => {
    if (dismissed || remainingMs <= 0) return;
    const sel = window.getSelection ? window.getSelection() : null;
    if (sel && !sel.isCollapsed && toast.contains(sel.anchorNode)) return;
    scheduleDismiss(Math.max(1800, remainingMs));
  });

  dom.toastContainer.appendChild(toast);

  if (remainingMs > 0) {
    scheduleDismiss(remainingMs);
  }

  return { element: toast, dismiss };
}

function createProgressToast(initialMessage) {
  if (!dom.toastContainer) {
    return {
      update() {},
      complete(msg, type, duration, action) { showToast(msg, type, duration, action); },
      dismiss() {}
    };
  }

  const toast = document.createElement('div');
  toast.className = 'toast toast-has-progress info';
  toast.innerHTML = `
    <div class="toast-main-row">
      <span class="toast-icon">${getToastIconHtml('info')}</span>
      <span class="toast-msg">${escapeHtml(initialMessage)}</span>
    </div>
    <div class="toast-progress-track">
      <div class="toast-progress-bar"></div>
    </div>
  `;
  dom.toastContainer.appendChild(toast);

  const mainRowEl = toast.querySelector('.toast-main-row');
  const iconEl = toast.querySelector('.toast-icon');
  const msgEl = toast.querySelector('.toast-msg');
  const trackEl = toast.querySelector('.toast-progress-track');
  const barEl = toast.querySelector('.toast-progress-bar');
  let finished = false;
  let dismissTimer = null;

  const dismiss = () => {
    if (dismissTimer) {
      clearTimeout(dismissTimer);
      dismissTimer = null;
    }
    if (finished && !toast.isConnected) return;
    finished = true;
    toast.style.opacity = '0';
    toast.style.transform = 'translateX(-100%)';
    toast.style.transition = 'all 0.22s cubic-bezier(0.4, 0, 1, 1)';
    setTimeout(() => toast.remove(), 230);
  };

  return {
    element: toast,
    update(message, percent) {
      if (finished) return;
      if (msgEl) msgEl.textContent = message;
      if (!trackEl || !barEl) return;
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
    complete(finalMessage, type = 'success', duration = 4000, action = null) {
      if (finished) return;
      finished = true;
      toast.className = `toast ${type}`;
      if (iconEl) iconEl.innerHTML = getToastIconHtml(type);
      if (msgEl) msgEl.textContent = finalMessage;
      if (trackEl) trackEl.hidden = true;
      if (barEl) barEl.classList.remove('is-indeterminate');

      if (action && typeof action.onClick === 'function') {
        const btnAction = document.createElement('button');
        btnAction.type = 'button';
        btnAction.className = 'toast-action-btn';
        btnAction.textContent = action.label || '열기';
        btnAction.addEventListener('click', (e) => {
          e.stopPropagation();
          action.onClick();
          if (!action.keepOpen) dismiss();
        });
        (mainRowEl || toast).appendChild(btnAction);
        if (duration === 4000) duration = 6500;
      }

      if (typeof duration !== 'number' || duration > 0) {
        dismissTimer = setTimeout(dismiss, typeof duration === 'number' ? duration : 4000);
      }
    },
    dismiss
  };
}
window.createProgressToast = createProgressToast;

// [Modularized] escapeHtml moved to static/js/core/paperdana_core.js

// [Modularized] Collections Management & Sidebar Tree system moved to static/js/modules/collections.js
/* ==========================================================================
   Paper Detail Modal: Assigned Collections & Assignment Modal
   ========================================================================== */
function renderDetailCollections(collections) {
  if (!dom.detailCollectionsList) return;
  dom.detailCollectionsList.innerHTML = '';

  const createAddChipBtn = () => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'btn-add-collection-chip';
    btn.setAttribute('aria-label', '소속 컬렉션 지정/변경');
    btn.innerHTML = `
      ${lucideIcon('plus', `width="12" height="12"`)}
    `;
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      openPaperCollsModal();
    });
    return btn;
  };

  if (!collections || collections.length === 0) {
    const emptySpan = document.createElement('span');
    emptySpan.className = 'detail-col-empty-text';
    emptySpan.textContent = '지정된 컬렉션 없음';
    dom.detailCollectionsList.appendChild(emptySpan);
    dom.detailCollectionsList.appendChild(createAddChipBtn());
    return;
  }

  collections.forEach(col => {
    const badge = document.createElement('span');
    badge.className = 'collection-badge clickable-badge';
    badge.setAttribute('role', 'button');
    badge.setAttribute('tabindex', '0');
    badge.innerHTML = `
      <span class="badge-icon" style="display:inline-flex; align-items:center; vertical-align:middle;">${renderCollectionIconHtml(col.icon, 14)}</span>
      <span class="badge-name">${escapeHtml(col.name)}</span>
      <button type="button" class="collection-remove-btn" aria-label="컬렉션 해제">
        ${lucideIcon('x', `width="10" height="10"`)}
      </button>
    `;

    const navigateToCol = (e) => {
      e.stopPropagation();
      state.selectedPaper = null;
      switchView('library', false);
      selectCollection(col.id, true);
    };

    badge.addEventListener('click', (e) => {
      if (e.target.closest('.collection-remove-btn')) return;
      navigateToCol(e);
    });

    badge.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        if (e.target.closest('.collection-remove-btn')) return;
        e.preventDefault();
        navigateToCol(e);
      }
    });

    const removeBtn = badge.querySelector('.collection-remove-btn');
    if (removeBtn) {
      removeBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        handleUnlinkCollectionFromPaper(col.id, col.name);
      });
    }

    dom.detailCollectionsList.appendChild(badge);
  });

  // [ + ] button is appended at the very end
  dom.detailCollectionsList.appendChild(createAddChipBtn());
}

async function handleUnlinkCollectionFromPaper(colId, colName) {
  if (!state.selectedPaper) return;
  const paper = state.selectedPaper;
  const curIds = (paper.collections || []).map(c => c.id).filter(id => id !== colId);
  try {
    const res = await fetch(`/api/papers/${paper.id}/collections`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ collection_ids: curIds })
    });
    if (!res.ok) throw new Error('Unlink failed');
    const data = await res.json();
    paper.collections = data.collections || [];

    const pInList = state.papers.find(p => p.id === paper.id);
    if (pInList) {
      pInList.collections = paper.collections;
    }

    if (state.currentView === 'detail' && state.selectedPaper && state.selectedPaper.id === paper.id) {
      renderDetailCollections(paper.collections);
    }
    await loadCollections();
    showToast(`'${colName}' 컬렉션 해제 완료`, 'info');
  } catch (err) {
    showToast('컬렉션 해제 실패', 'error');
  }
}

/* ==========================================================================
   Paper Detail Modal: Custom Tags Logic (Chips & Smart Prefix Filtering)
   ========================================================================== */
function renderDetailTags(tagsStr) {
  if (!dom.detailTagsList) return;
  dom.detailTagsList.innerHTML = '';

  const rawTags = (tagsStr || '').split(',').map(t => t.trim()).filter(Boolean);

  if (rawTags.length === 0) {
    const emptySpan = document.createElement('span');
    emptySpan.className = 'detail-tag-empty-hint';
    emptySpan.textContent = '등록된 태그 없음';
    dom.detailTagsList.appendChild(emptySpan);
  } else {
    const tagSpec = getActiveMetaHighlightSpec();
    const tagTerms = (tagSpec && tagSpec.active && typeof getMetaHighlightTerms === 'function')
      ? getMetaHighlightTerms(tagSpec, 'tags') : [];
    rawTags.forEach(tag => {
      const chip = document.createElement('span');
      chip.className = 'detail-tag-chip';
      chip.setAttribute('role', 'button');
      chip.setAttribute('tabindex', '0');
      chip.setAttribute('title', `'tag:${tag}' 검색으로 서재 필터링`);
      const tagHtml = (tagTerms.length && typeof highlightMetaTextHtml === 'function')
        ? highlightMetaTextHtml(tag, tagTerms).html
        : escapeHtml(tag);
      chip.innerHTML = `
        <span class="tag-text">${tagHtml}</span>
        <button type="button" class="tag-remove-btn" aria-label="태그 삭제">
          ${lucideIcon('x', `width="10" height="10"`)}
        </button>
      `;

      // 클릭 시 해당 태그로 서재 필터링
      chip.addEventListener('click', (e) => {
        if (e.target.closest('.tag-remove-btn')) return;
        handleTagSearchClick(tag);
      });
      chip.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          if (e.target.closest('.tag-remove-btn')) return;
          e.preventDefault();
          handleTagSearchClick(tag);
        }
      });

      // 태그 삭제 버튼
      const removeBtn = chip.querySelector('.tag-remove-btn');
      if (removeBtn) {
        removeBtn.addEventListener('click', (e) => {
          e.stopPropagation();
          handleRemoveTag(tag);
        });
      }

      dom.detailTagsList.appendChild(chip);
    });
  }
}

async function handleAddTag(newTag) {
  if (!state.selectedPaper) return;
  const targetPaper = state.selectedPaper;
  const paperId = targetPaper.id;
  const tagTrimmed = (newTag || '').trim().replace(/,/g, '');
  if (!tagTrimmed) return;

  const curTags = (targetPaper.tags || '').split(',').map(t => t.trim()).filter(Boolean);
  if (curTags.includes(tagTrimmed)) {
    showToast('이미 등록된 태그', 'info');
    if (dom.detailTagInput) dom.detailTagInput.value = '';
    return;
  }

  curTags.push(tagTrimmed);
  const updatedStr = curTags.join(', ');

  try {
    const res = await fetch(`/api/papers/${paperId}/tags`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ tags: updatedStr })
    });
    if (!res.ok) throw new Error('태그 저장 실패');

    targetPaper.tags = updatedStr;
    const pInList = (state.papers || []).find(p => p.id === paperId);
    if (pInList) pInList.tags = updatedStr;
    if (state.currentView === 'detail' && state.selectedPaper && state.selectedPaper.id === paperId) {
      renderDetailTags(updatedStr);
      if (dom.detailTagInput) dom.detailTagInput.value = '';
    }
    loadPapers();
  } catch (err) {
    showToast(`태그 추가 오류`, 'error');
  }
}

async function handleRemoveTag(tagToRemove) {
  if (!state.selectedPaper) return;
  const targetPaper = state.selectedPaper;
  const paperId = targetPaper.id;
  const curTags = (targetPaper.tags || '').split(',').map(t => t.trim()).filter(Boolean);
  const updatedTags = curTags.filter(t => t !== tagToRemove);
  const updatedStr = updatedTags.join(', ');

  try {
    const res = await fetch(`/api/papers/${paperId}/tags`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ tags: updatedStr })
    });
    if (!res.ok) throw new Error('태그 삭제 실패');

    targetPaper.tags = updatedStr;
    const pInList = (state.papers || []).find(p => p.id === paperId);
    if (pInList) pInList.tags = updatedStr;
    if (state.currentView === 'detail' && state.selectedPaper && state.selectedPaper.id === paperId) {
      renderDetailTags(updatedStr);
    }
    loadPapers();
  } catch (err) {
    showToast(`태그 삭제 오류`, 'error');
  }
}

function handleTagSearchClick(tag) {
  filterByTag(tag);
}

// [Modularized] Paper collections modal and bulk edit/rename moved to static/js/modules/modal_editor.js

async function handleAddPaperToCollection(paperId, collectionId, collectionName) {
  try {
    const res = await fetch(`/api/collections/${collectionId}/papers/${paperId}`, {
      method: 'POST'
    });
    if (!res.ok) throw new Error('Add failed');

    showToast(`[${collectionName}] 컬렉션 논문 추가 완료`, 'success');
    await loadCollections();

    // '미분류' 서가 페이지에서 추가한 경우 컬렉션에 소속되었으므로 즉시 리프레시하여 목록에서 제거
    if (state.activeCollectionId === -1) {
      await loadPapers();
    }

    // If currently viewing details of this paper, refresh its collections
    if (state.selectedPaper && state.selectedPaper.id === paperId) {
      const pRes = await fetch(`/api/papers/${paperId}/collections`);
      if (pRes.ok) {
        const pData = await pRes.json();
        state.selectedPaper.collections = pData.collections;
        renderDetailCollections(pData.collections);
      }
    }
  } catch (err) {
    showToast('컬렉션 추가 실패', 'error');
  }
}

// [Modularized] Backup, Trash & Multi-Library Vault Switcher moved to static/js/modules/vault_manager.js
/* ==========================================================================
   Global Floating Tooltip Controller
   ========================================================================== */
function initGlobalTooltips() {
  const tipEl = document.createElement('div');
  tipEl.className = 'pd-tooltip';
  tipEl.setAttribute('role', 'tooltip');
  document.body.appendChild(tipEl);

  let currentTarget = null;
  let showTimer = null;

  const EDGE = 8;        // 뷰포트 가장자리 여백
  const GAP = 8;         // 대상과 툴팁 사이 간격
  const SHOW_DELAY = 120; // 표시 지연

  const hideTooltip = () => {
    if (showTimer) {
      clearTimeout(showTimer);
      showTimer = null;
    }
    currentTarget = null;
    tipEl.classList.remove('active');
    tipEl.removeAttribute('data-pos');
  };

  // [근본 수정] 위치·줄바꿈을 '직전 툴팁 위치'와 무관하게 계산한다.
  //  1) 측정 전 left/top을 0으로 리셋 + CSS width: max-content
  //     → fixed + width:auto 의 shrink-to-fit 폭이 이전 left 오프셋에 의존해
  //       같은 문구가 한 줄/두 줄로 오락가락하던 문제 차단.
  //  2) offsetWidth/offsetHeight 사용
  //     → getBoundingClientRect 와 달리 transform(scale 0.96→1) 영향을 받지 않는
  //       layout box 값을 주므로 transition 타이밍에 따른 위치 흔들림이 없다.
  const placeTooltip = (target) => {
    const text = target.getAttribute('data-tooltip');
    if (!text || !text.trim()) return;
    if (!document.contains(target) || target !== currentTarget) return;

    tipEl.textContent = text;
    tipEl.removeAttribute('data-pos');
    tipEl.style.left = '0px';
    tipEl.style.top = '0px';

    const tipW = tipEl.offsetWidth;
    const tipH = tipEl.offsetHeight;

    const rect = target.getBoundingClientRect();
    const vw = window.innerWidth;
    const vh = window.innerHeight;

    const forced = target.getAttribute('data-tooltip-pos');
    const spaceTop = rect.top - GAP - EDGE;
    const spaceBottom = vh - rect.bottom - GAP - EDGE;
    const spaceLeft = rect.left - GAP - EDGE;
    const spaceRight = vw - rect.right - GAP - EDGE;

    let pos = forced;
    if (!pos) {
      // 기본 축은 위/아래. 위 공간이 충분하거나 아래보다 넉넉하면 위, 아니면 아래.
      pos = (spaceTop >= tipH || spaceTop >= spaceBottom) ? 'top' : 'bottom';
    } else {
      // 강제 방향도 공간이 없으면 반대편이 더 나은지 판단 (사용자 의도는 존중하되 잘림 방지)
      const fits = {
        top: spaceTop >= tipH,
        bottom: spaceBottom >= tipH,
        left: spaceLeft >= tipW,
        right: spaceRight >= tipW,
      };
      if (!fits[pos]) {
        const opposite = { top: 'bottom', bottom: 'top', left: 'right', right: 'left' }[pos];
        if (opposite && fits[opposite]) pos = opposite;
      }
    }

    let left;
    let top;
    if (pos === 'bottom') {
      top = rect.bottom + GAP;
      left = rect.left + (rect.width / 2) - (tipW / 2);
    } else if (pos === 'left') {
      left = rect.left - tipW - GAP;
      top = rect.top + (rect.height / 2) - (tipH / 2);
    } else if (pos === 'right') {
      left = rect.right + GAP;
      top = rect.top + (rect.height / 2) - (tipH / 2);
    } else {
      // 기본값: top
      top = rect.top - tipH - GAP;
      left = rect.left + (rect.width / 2) - (tipW / 2);
    }

    // 화면 가장자리 탈출 방지
    left = Math.max(EDGE, Math.min(vw - tipW - EDGE, left));
    top = Math.max(EDGE, Math.min(vh - tipH - EDGE, top));

    tipEl.setAttribute('data-pos', pos);
    tipEl.style.left = `${Math.round(left)}px`;
    tipEl.style.top = `${Math.round(top)}px`;
    tipEl.classList.add('active');
  };

  const schedule = (target) => {
    if (showTimer) clearTimeout(showTimer);
    currentTarget = target;
    showTimer = setTimeout(() => {
      showTimer = null;
      placeTooltip(target);
    }, SHOW_DELAY);
  };

  document.addEventListener('mouseover', (e) => {
    const fromEl = e.target instanceof Element ? e.target : null;

    // 1. 혹시 남아있는 title이 있다면 브라우저 기본 툴팁을 차단하고 data-tooltip으로 흡수
    const titleTarget = fromEl ? fromEl.closest('[title]') : null;
    if (titleTarget) {
      const titleVal = titleTarget.getAttribute('title');
      if (titleVal && titleVal.trim() && !titleTarget.hasAttribute('data-tooltip')) {
        titleTarget.setAttribute('data-tooltip', titleVal.trim());
      }
      titleTarget.removeAttribute('title'); // OS 사각 박스 원천 차단
    }

    // 2. data-tooltip 감지
    const target = fromEl ? fromEl.closest('[data-tooltip]') : null;
    if (target === currentTarget) return;

    // 대상이 바뀌면 이전 툴팁을 즉시 끈다.
    // (켜둔 채 문구만 갈아끼우면 이전 좌표에서 새 문구가 한 프레임 그려진 뒤
    //  새 좌표로 순간이동해 '방방 튀는' 것처럼 보였다.)
    if (showTimer) {
      clearTimeout(showTimer);
      showTimer = null;
    }
    tipEl.classList.remove('active');
    tipEl.removeAttribute('data-pos');
    currentTarget = null;

    if (!target) return;
    // 왼쪽 사이드바 확장 상태에서는 이름·개수가 이미 보이므로 전체 글·미분류·안 잘린 컬렉션의 중복 툴팁을 억제한다.
    // (미니 레일 상태이거나, 확장 상태에서 긴 컬렉션 이름이 말줄임(...)으로 잘렸을 때만 표시)
    const leftSidebar = target.closest('#appSidebar');
    if (leftSidebar && !leftSidebar.classList.contains('sidebar-mini')) {
      if (target.matches('#navAllPapers, #navUncategorized')) {
        return;
      }
      if (target.classList.contains('collection-tree-row')) {
        const nameEl = target.querySelector('.col-name');
        const isTruncated = !!(nameEl && nameEl.scrollWidth > nameEl.clientWidth + 1);
        if (!isTruncated) return;
      }
    }
    const text = target.getAttribute('data-tooltip');
    if (!text || !text.trim()) return;
    schedule(target);
  });

  document.addEventListener('mouseout', (e) => {
    if (!currentTarget) return;
    const to = e.relatedTarget;
    if (!to || !currentTarget.contains(to)) {
      hideTooltip();
    }
  });

  // 스크롤·리사이즈로 대상이 움직이면 위치가 어긋나므로 숨긴다.
  window.addEventListener('scroll', hideTooltip, true);
  window.addEventListener('resize', hideTooltip);
  // 클릭하면 즉시 숨김 (클릭 결과 UI 위에 잔상이 남지 않도록)
  document.addEventListener('pointerdown', hideTooltip, true);
}

// [Modularized] formatDateTimeString moved to static/js/core/paperdana_core.js

async function toggleHidePaper(paperId) {
  try {
    const res = await fetch(`/api/papers/${paperId}/hidden`, { method: 'PATCH' });
    if (!res.ok) throw new Error('Failed to toggle hidden state');
    const data = await res.json();
    const isHidden = !!data.is_hidden;

    if (state.selectedPaper && state.selectedPaper.id === paperId) {
      state.selectedPaper.is_hidden = isHidden ? 1 : 0;
      if (dom.toggleHideBtn) {
        dom.toggleHideBtn.classList.toggle('active', isHidden);
        dom.toggleHideBtn.setAttribute('data-tooltip', isHidden ? '숨김 해제' : '숨기기');
      }
    }

    const pInList = state.papers.find(p => p.id === paperId);
    if (pInList) {
      pInList.is_hidden = isHidden ? 1 : 0;
      updateCardMarkersInGrid(paperId, pInList);
    }

    if (typeof loadCollections === 'function') {
      await loadCollections();
    }
    if (typeof updateFabHiddenIndicator === 'function') {
      updateFabHiddenIndicator();
    }

    showToast(isHidden ? '논문 숨김 처리 완료' : '논문 숨김 해제 완료', 'info');
  } catch (err) {
    showToast('숨김 처리 중 오류 발생', 'error');
    console.error(err);
  }
}


// [Modularized] Multi-Selection & Bulk Actions moved to static/js/modules/selection.js
// [Modularized] Dual Range Slider, Storage Breakdown & Duplicate PDF Inspection moved to static/js/modules/vault_manager.js
// [Modularized] Selection Wiring & Marquee Drag-to-Select System moved to static/js/modules/selection.js

// ── 원격 역할 상태 표시 (제목표시줄 필 + 웹 브라우저 사이드바 권한 필 + Capability SSOT) ──
const remoteAdminState = {
  isLocal: true,
  isAdmin: true,
  role: 'local',
  keyLabel: '',
  viewerReadOnly: false,
  remoteArchiveMode: false,
  authRequired: false,
  remoteNoAuth: false,
  adminAuthConfigured: false,
  busy: false
};

function _getRoleDisplayMeta(role) {
  // Lucide icons referenced dynamically for role pills:
  // lucideIcon('user-round-star') lucideIcon('user-round') lucideIcon('pencil') lucideIcon('eye')
  if (role === 'admin') {
    return { label: '관리자', icon: 'user-round-star', cls: 'is-admin', aria: '원격 관리자 - 클릭하여 로그아웃' };
  }
  if (role === 'editor') {
    return { label: '편집자', icon: 'pencil', cls: 'is-editor', aria: '원격 편집자 - 클릭하여 권한 전환 또는 로그아웃' };
  }
  if (role === 'viewer') {
    return { label: '열람자', icon: 'eye', cls: 'is-viewer', aria: '원격 열람자 - 클릭하여 권한 전환 또는 로그아웃' };
  }
  return { label: '일반', icon: 'user-round', cls: '', aria: '원격 일반 접속 - 클릭하여 로그인' };
}

function syncRemoteAdminStatusUI(statusData) {
  if (statusData && typeof statusData === 'object') {
    remoteAdminState.isLocal = Boolean(statusData.is_local);
    remoteAdminState.isAdmin = typeof statusData.is_admin === 'boolean'
      ? statusData.is_admin
      : Boolean(statusData.is_local || statusData.authenticated);
    remoteAdminState.role = String(
      statusData.role || (remoteAdminState.isLocal ? 'local' : (remoteAdminState.isAdmin ? 'admin' : 'personal_no_auth'))
    );
    remoteAdminState.keyLabel = String(statusData.key_label || '');
    remoteAdminState.viewerReadOnly = Boolean(statusData.viewer_readonly);
    remoteAdminState.remoteArchiveMode = Boolean(statusData.remote_archive_mode);
    remoteAdminState.authRequired = Boolean(statusData.auth_required);
    remoteAdminState.remoteNoAuth = Boolean(statusData.remote_no_auth);
    remoteAdminState.adminAuthConfigured = Boolean(statusData.admin_auth_configured);
    if (typeof PaperdanaCore !== 'undefined' && typeof PaperdanaCore.setRemoteAuthCapabilities === 'function') {
      PaperdanaCore.setRemoteAuthCapabilities(statusData);
    }
  }

  const shell = window.__PAPERDANA_DESKTOP_SHELL__;
  const isDesktopApp = Boolean(shell && shell.customTitlebar);
  const authPill = document.getElementById('desktopTitlebarAuth');
  const authIcon = document.getElementById('desktopTitlebarAuthIcon');
  const authText = document.getElementById('desktopTitlebarAuthText');
  const brandAdminTag = document.getElementById('brandAdminTag');
  const brandMiniBadge = document.getElementById('brandMiniRoleBadge');

  // 본체 PC는 자동 관리자이므로 아무 표시도 띄우지 않는다.
  if (remoteAdminState.isLocal) {
    if (authPill) authPill.hidden = true;
    if (brandAdminTag) brandAdminTag.hidden = true;
    if (brandMiniBadge) brandMiniBadge.hidden = true;
    return;
  }

  const meta = _getRoleDisplayMeta(remoteAdminState.role);

  // 원격 접속
  if (isDesktopApp) {
    if (brandAdminTag) brandAdminTag.hidden = true;
    if (brandMiniBadge) brandMiniBadge.hidden = true;
    if (authPill) {
      authPill.hidden = false;
      authPill.classList.toggle('is-admin', meta.cls === 'is-admin');
      authPill.classList.toggle('is-editor', meta.cls === 'is-editor');
      authPill.classList.toggle('is-viewer', meta.cls === 'is-viewer');
      authPill.setAttribute('aria-label', meta.aria);
      if (authIcon) {
        authIcon.innerHTML = lucideIcon(meta.icon, 'width="12" height="12"');
      }
      if (authText) {
        authText.textContent = meta.label;
      }
    }
  } else {
    // 일반 웹 브라우저(안 2): 주소창이 서버를 이미 보여주므로 좌측 사이드바 상단 권한 필만 표시
    if (authPill) authPill.hidden = true;
    const showSidebarPill = remoteAdminState.role === 'admin'
      || remoteAdminState.role === 'editor'
      || remoteAdminState.role === 'viewer';
    if (brandAdminTag) {
      brandAdminTag.hidden = !showSidebarPill;
      if (showSidebarPill) {
        brandAdminTag.classList.toggle('is-admin', meta.cls === 'is-admin');
        brandAdminTag.classList.toggle('is-editor', meta.cls === 'is-editor');
        brandAdminTag.classList.toggle('is-viewer', meta.cls === 'is-viewer');
        brandAdminTag.setAttribute('aria-label', meta.aria);
        brandAdminTag.innerHTML = `${lucideIcon(meta.icon, 'width="11" height="11"')}<span>${meta.label}</span>`;
      }
    }
    if (brandMiniBadge) {
      brandMiniBadge.hidden = !showSidebarPill;
      if (showSidebarPill) {
        brandMiniBadge.classList.toggle('is-admin', meta.cls === 'is-admin');
        brandMiniBadge.classList.toggle('is-editor', meta.cls === 'is-editor');
        brandMiniBadge.classList.toggle('is-viewer', meta.cls === 'is-viewer');
        brandMiniBadge.setAttribute('aria-label', meta.aria);
        brandMiniBadge.innerHTML = lucideIcon(meta.icon, 'width="10" height="10"');
      }
    }
  }
}

async function refreshRemoteAdminStatus() {
  try {
    const headers = {};
    const tok = (typeof PaperdanaCore !== 'undefined' && PaperdanaCore.getStoredAdminToken)
      ? PaperdanaCore.getStoredAdminToken()
      : '';
    if (tok) headers['Authorization'] = `Bearer ${tok}`;
    const res = await fetch('/api/auth/status', { headers });
    if (!res.ok) return null;
    const data = await res.json();
    syncRemoteAdminStatusUI(data);
    return data;
  } catch (_) {
    return null;
  }
}
window.refreshRemoteAdminStatus = refreshRemoteAdminStatus;
window.syncRemoteAdminStatusUI = syncRemoteAdminStatusUI;

async function _performRemoteLogoutAndRefresh(labelText) {
  const headers = {};
  const tok = (typeof PaperdanaCore !== 'undefined' && PaperdanaCore.getStoredAdminToken)
    ? PaperdanaCore.getStoredAdminToken()
    : '';
  if (tok) headers['Authorization'] = `Bearer ${tok}`;
  try {
    await fetch('/api/auth/logout', { method: 'POST', headers });
  } catch (_) {}
  if (typeof PaperdanaCore !== 'undefined' && PaperdanaCore.setStoredAdminToken) {
    PaperdanaCore.setStoredAdminToken('');
  } else {
    try { sessionStorage.removeItem('paperdana_admin_token'); } catch (_) {}
  }
  showToast(`${labelText} 로그아웃 완료`, 'info');
  const nextStatus = await refreshRemoteAdminStatus();
  if (nextStatus && nextStatus.auth_required && !nextStatus.authenticated) {
    if (typeof promptAdminAuthModal === 'function') {
      try {
        await promptAdminAuthModal({
          title: '원격 접속 인증',
          desc: '서재 열람을 계속하려면 접속 키를 입력해 주세요.'
        });
        await refreshRemoteAdminStatus();
      } catch (_) {}
    }
  }
}

async function handleDesktopTitlebarAuthClick() {
  if (remoteAdminState.busy || remoteAdminState.isLocal) return;
  remoteAdminState.busy = true;
  try {
    const role = remoteAdminState.role;
    if (role === 'admin') {
      const ok = (typeof confirmAsync === 'function')
        ? await confirmAsync({
          title: '관리자 로그아웃',
          message: '원격 관리자 인증을 해제할까요?',
          confirmText: '로그아웃',
          confirmClass: 'btn-secondary'
        })
        : true;
      if (!ok) return;
      await _performRemoteLogoutAndRefresh('관리자');
    } else if (role === 'editor' || (role === 'viewer' && remoteAdminState.authRequired)) {
      const roleLabel = role === 'editor' ? '편집자' : '열람자';
      const action = await new Promise((resolve) => {
        if (typeof openSystemConfirmModal === 'function') {
          openSystemConfirmModal({
            title: `${roleLabel} 권한`,
            body: role === 'editor'
              ? '관리자 키로 전환하거나 현재 세션을 로그아웃할 수 있습니다.'
              : '편집자 키 또는 관리자 키로 전환하거나 로그아웃할 수 있습니다.',
            confirmText: '권한 전환',
            altText: '로그아웃',
            cancelText: '취소',
            onConfirm: () => resolve('switch'),
            onAlt: () => resolve('logout'),
            onCancel: () => resolve('cancel')
          });
        } else {
          resolve('switch');
        }
      });
      if (action === 'logout') {
        await _performRemoteLogoutAndRefresh(roleLabel);
      } else if (action === 'switch' && typeof promptAdminAuthModal === 'function') {
        try {
          await promptAdminAuthModal({
            title: '권한 전환',
            desc: role === 'editor'
              ? '관리자 키를 입력해 주세요.'
              : '편집자 키 또는 관리자 키를 입력해 주세요.'
          });
          await refreshRemoteAdminStatus();
        } catch (_) {}
      }
    } else {
      if (typeof promptAdminAuthModal === 'function') {
        try {
          await promptAdminAuthModal({
            title: '권한 전환',
            desc: remoteAdminState.remoteArchiveMode
              ? '편집자 키 또는 관리자 키를 입력해 주세요.'
              : '원격 관리자 키를 입력해 주세요.'
          });
          await refreshRemoteAdminStatus();
        } catch (_) {}
      }
    }
  } finally {
    remoteAdminState.busy = false;
  }
}

// ── WebView2 파일 다운로드 진행·완료·오류 추적 브리지 ──────────────────────────
const PaperdanaDownloadTracker = (() => {
  const activeById = new Map();
  let pendingToast = null;
  let pendingTimer = null;

  const formatBytes = (bytes) => {
    const n = Number(bytes) || 0;
    if (n < 1024) return `${n} B`;
    if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
    if (n < 1024 * 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(1)} MB`;
    return `${(n / (1024 * 1024 * 1024)).toFixed(2)} GB`;
  };

  const clearPending = () => {
    if (pendingTimer) {
      clearTimeout(pendingTimer);
      pendingTimer = null;
    }
    pendingToast = null;
  };

  const shortenFilename = (name, maxLen = 34) => {
    const raw = String(name || '파일').trim();
    if (raw.length <= maxLen) return raw;
    const dot = raw.lastIndexOf('.');
    const ext = (dot > 0 && raw.length - dot <= 8) ? raw.slice(dot) : '';
    const keep = Math.max(8, maxLen - ext.length - 1);
    return `${raw.slice(0, keep)}…${ext}`;
  };

  const handoffPending = (toastHandle, filename) => {
    clearPending();
    const shortName = shortenFilename(filename);
    pendingToast = { toast: toastHandle, filename: shortName };
    if (toastHandle && typeof toastHandle.update === 'function') {
      toastHandle.update(`저장 위치 선택 중: ${shortName}`, null);
    }
    // 2분 이상 저장 대화상자 응답이 없으면 정리
    pendingTimer = setTimeout(() => {
      if (pendingToast && pendingToast.toast) {
        pendingToast.toast.dismiss();
      }
      clearPending();
    }, 120000);
  };

  const acquireToast = (id, initialMsg, initialPct = 'indeterminate') => {
    if (id && activeById.has(id)) return activeById.get(id);
    let handle = null;
    if (pendingToast && pendingToast.toast) {
      handle = pendingToast.toast;
      clearPending();
      handle.update(initialMsg, initialPct);
    } else {
      handle = createProgressToast(initialMsg);
      handle.update(initialMsg, initialPct);
    }
    if (id) activeById.set(id, handle);
    return handle;
  };

  const handleShellMessage = (data, wv) => {
    if (!data || !data.type) return false;
    const id = String(data.id || '');
    const fname = shortenFilename(data.filename || '파일');

    if (data.type === 'paperdana:download_started') {
      const total = Number(data.totalBytes) || 0;
      const handle = acquireToast(id, `저장 중: ${fname}`, total > 0 ? 0 : 'indeterminate');
      handle.update(`저장 중: ${fname}`, total > 0 ? 0 : 'indeterminate');
      return true;
    }
    if (data.type === 'paperdana:download_progress') {
      const received = Number(data.bytesReceived) || 0;
      const total = Number(data.totalBytes) || 0;
      const handle = acquireToast(id, `저장 중: ${fname}`, total > 0 ? 0 : 'indeterminate');
      if (total > 0) {
        const pct = Math.min(99, Math.round((received / total) * 100));
        handle.update(`저장 중: ${fname} (${formatBytes(received)} / ${formatBytes(total)} · ${pct}%)`, pct);
      } else {
        handle.update(`저장 중: ${fname} (${formatBytes(received)})`, 'indeterminate');
      }
      return true;
    }
    if (data.type === 'paperdana:download_completed') {
      const handle = acquireToast(id, `저장 완료: ${fname}`);
      activeById.delete(id);
      const savedPath = String(data.path || '');
      const action = (savedPath && wv && typeof wv.postMessage === 'function')
        ? {
          label: '폴더 열기',
          onClick: () => {
            try {
              wv.postMessage({ type: 'paperdana:open_download_folder', path: savedPath });
            } catch (_) {}
          }
        }
        : null;
      handle.complete(`저장 완료: ${fname}`, 'success', 6500, action);
      return true;
    }
    if (data.type === 'paperdana:download_failed') {
      const handle = acquireToast(id, `저장 실패: ${fname}`);
      activeById.delete(id);
      const reason = data.reason ? ` (${data.reason})` : '';
      handle.complete(`저장 실패: ${fname}${reason}`, 'error', 6500);
      return true;
    }
    if (data.type === 'paperdana:download_canceled') {
      const handle = (id && activeById.has(id))
        ? activeById.get(id)
        : (pendingToast ? pendingToast.toast : null);
      if (id) activeById.delete(id);
      clearPending();
      if (handle) handle.dismiss();
      return true;
    }
    return false;
  };

  return { handoffPending, handleShellMessage, formatBytes };
})();
window.PaperdanaDownloadTracker = PaperdanaDownloadTracker;

let _desktopTitlebarInitialized = false;
function initDesktopTitlebar() {
  if (_desktopTitlebarInitialized) return;
  _desktopTitlebarInitialized = true;
  const shell = window.__PAPERDANA_DESKTOP_SHELL__;
  const wv = window.chrome && window.chrome.webview;
  const titlebar = document.getElementById('desktopTitlebar');
  const remoteEl = document.getElementById('desktopTitlebarRemote');
  const authPillEl = document.getElementById('desktopTitlebarAuth');
  const minBtn = document.getElementById('btnWinMinimize');
  const maxBtn = document.getElementById('btnWinMaximize');
  const closeBtn = document.getElementById('btnWinClose');
  const pill = document.getElementById('webviewZoomPill');
  const pctEl = document.getElementById('webviewZoomPct');

  if (authPillEl) {
    authPillEl.addEventListener('click', handleDesktopTitlebarAuthClick);
  }
  const brandAdminTagEl = document.getElementById('brandAdminTag');
  if (brandAdminTagEl && !brandAdminTagEl.dataset.bound) {
    brandAdminTagEl.dataset.bound = '1';
    brandAdminTagEl.addEventListener('click', (e) => {
      e.stopPropagation();
      handleDesktopTitlebarAuthClick();
    });
  }
  const brandMiniRoleEl = document.getElementById('brandMiniRoleBadge');
  if (brandMiniRoleEl && !brandMiniRoleEl.dataset.bound) {
    brandMiniRoleEl.dataset.bound = '1';
    brandMiniRoleEl.addEventListener('click', (e) => {
      e.stopPropagation();
      handleDesktopTitlebarAuthClick();
    });
  }
  refreshRemoteAdminStatus();

  if (shell && shell.customTitlebar && titlebar) {
    document.documentElement.setAttribute('data-desktop-titlebar', 'on');
    if (shell.platform) {
      document.documentElement.setAttribute('data-desktop-platform', shell.platform);
    }
    if (typeof shell.titlebarLeftInset === 'number' && shell.titlebarLeftInset > 0) {
      document.documentElement.style.setProperty('--desktop-titlebar-left-inset', `${Math.round(shell.titlebarLeftInset)}px`);
    }
    titlebar.hidden = false;

    const isDarwinShell = shell.platform === 'darwin';

    const debugPill = document.getElementById('desktopTitlebarDebug');
    if (debugPill && shell.isDebug) {
      debugPill.hidden = false;
    }
    const debugBrandTag = document.getElementById('brandDebugTag');
    if (debugBrandTag) {
      debugBrandTag.hidden = true;
    }

    const remoteTextEl = document.getElementById('desktopTitlebarRemoteText');
    if (remoteEl) {
      const rt = (shell.remoteText || '').trim();
      if (shell.isRemote && rt) {
        if (remoteTextEl) remoteTextEl.textContent = rt;
        else remoteEl.textContent = rt;
        remoteEl.hidden = false;
      } else {
        if (remoteTextEl) remoteTextEl.textContent = '';
        remoteEl.hidden = true;
      }
    }

    const postMsg = (type) => {
      if (!wv || typeof wv.postMessage !== 'function') return;
      try {
        wv.postMessage({ type });
      } catch (_) { }
    };

    if (remoteEl) {
      remoteEl.addEventListener('click', () => postMsg('paperdana:open_connect'));
    }
    const updatePill = document.getElementById('desktopTitlebarUpdatePill');
    const updateMainBtn = document.getElementById('btnDesktopTitlebarUpdate');
    const updateDismissBtn = document.getElementById('btnDismissTitlebarUpdate');
    if (updateMainBtn) {
      updateMainBtn.addEventListener('click', openSystemUpdateSettingsSection);
    }
    if (updateDismissBtn) {
      updateDismissBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        const remVer = state.updateInfo && state.updateInfo.remote_version
          ? String(state.updateInfo.remote_version).trim().replace(/^[vV]/, '')
          : '';
        if (remVer) {
          try { localStorage.setItem(UPDATE_DISMISSED_VER_KEY, remVer); } catch (_) { }
        }
        if (updatePill) updatePill.hidden = true;
      });
    }
    if (minBtn) {
      minBtn.addEventListener('click', () => postMsg('paperdana:win_minimize'));
    }
    if (maxBtn) {
      maxBtn.addEventListener('click', () => postMsg('paperdana:win_toggle_maximize'));
    }
    if (closeBtn) {
      closeBtn.addEventListener('click', () => postMsg('paperdana:win_close'));
    }

    let isWindowMaximized = false;
    const titlebarMenu = document.getElementById('titlebarContextMenu');
    const titlebarMaxRestoreBtn = document.getElementById('titlebarCtxMaxRestore');

    const syncTitlebarMaxRestoreItem = (maximized) => {
      if (!titlebarMaxRestoreBtn) return;
      const iconHtml = maximized
        ? lucideIcon('copy', 'width="13" height="13"')
        : lucideIcon('square', 'width="13" height="13"');
      const labelText = maximized ? '이전 크기로 복원' : '최대화';
      titlebarMaxRestoreBtn.innerHTML = `${iconHtml}<span class="context-item-label">${labelText}</span>`;
    };

    const openTitlebarContextMenu = (x, y, maximizedOverride) => {
      if (!titlebarMenu) return;
      const maxState = (typeof maximizedOverride === 'boolean') ? maximizedOverride : isWindowMaximized;
      syncTitlebarMaxRestoreItem(maxState);
      if (window.ContextMenu && typeof window.ContextMenu.open === 'function') {
        window.ContextMenu.open(titlebarMenu, { x, y, placement: 'cursor' });
      }
    };

    if (titlebarMenu) {
      titlebarMenu.addEventListener('click', (e) => {
        const itemBtn = e.target.closest('[data-titlebar-action]');
        if (!itemBtn) return;
        const action = itemBtn.dataset.titlebarAction;
        if (window.ContextMenu && typeof window.ContextMenu.closeAll === 'function') {
          window.ContextMenu.closeAll();
        }
        if (action === 'toggle-maximize') {
          postMsg('paperdana:win_toggle_maximize');
        } else if (action === 'minimize') {
          postMsg('paperdana:win_minimize');
        } else if (action === 'reload') {
          window.location.reload();
        } else if (action === 'open-connect') {
          postMsg('paperdana:open_connect');
        } else if (action === 'close') {
          postMsg('paperdana:win_close');
        }
      });
    }

    let lastTitlebarDownAt = 0;
    let lastTitlebarDownX = 0;
    let lastTitlebarDownY = 0;

    titlebar.addEventListener('mousemove', (e) => {
      const onInteractive = Boolean(e.target && e.target.closest && e.target.closest('button, a, input, select, textarea, [data-no-drag]'));
      titlebar.style.cursor = (!isDarwinShell && !isWindowMaximized && !onInteractive && e.clientY <= 4) ? 'ns-resize' : '';
    });

    titlebar.addEventListener('mousedown', (e) => {
      if (e.button !== 0) return;
      const interactiveEl = e.target && e.target.closest && e.target.closest('button, a, input, select, textarea, [data-no-drag]');
      if (interactiveEl) {
        if (interactiveEl.matches('button')) {
          e.preventDefault();
          if (document.activeElement && titlebar.contains(document.activeElement) && typeof document.activeElement.blur === 'function') {
            document.activeElement.blur();
          }
        }
        return;
      }
      if (document.activeElement && titlebar.contains(document.activeElement) && typeof document.activeElement.blur === 'function') {
        document.activeElement.blur();
      }
      if (window.ContextMenu && typeof window.ContextMenu.closeAll === 'function') {
        window.ContextMenu.closeAll();
      }
      e.preventDefault();
      if (!isDarwinShell && !isWindowMaximized && e.clientY <= 4) {
        postMsg('paperdana:win_resize_top');
        return;
      }
      const now = Date.now();
      if ((now - lastTitlebarDownAt) < 400 && Math.hypot(e.clientX - lastTitlebarDownX, e.clientY - lastTitlebarDownY) <= 6) {
        lastTitlebarDownAt = 0;
        postMsg('paperdana:win_toggle_maximize');
        return;
      }
      lastTitlebarDownAt = now;
      lastTitlebarDownX = e.clientX;
      lastTitlebarDownY = e.clientY;
      postMsg('paperdana:win_drag');
    });

    titlebar.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      e.stopPropagation();
      openTitlebarContextMenu(e.clientX, e.clientY, isWindowMaximized);
    });

    const applyWinState = (winState) => {
      if (!winState) return;
      isWindowMaximized = Boolean(winState.maximized);
      if (typeof winState.fullscreen === 'boolean') {
        if (winState.fullscreen) {
          document.documentElement.setAttribute('data-desktop-fullscreen', 'true');
        } else {
          document.documentElement.removeAttribute('data-desktop-fullscreen');
        }
      }
      if (typeof winState.titlebarLeftInset === 'number' && winState.titlebarLeftInset > 0) {
        document.documentElement.style.setProperty('--desktop-titlebar-left-inset', `${Math.round(winState.titlebarLeftInset)}px`);
      }
      titlebar.classList.toggle('is-inactive', winState.active === false);
      if (maxBtn) {
        maxBtn.setAttribute('aria-label', isWindowMaximized ? '창 이전 크기로 복원' : '창 최대화');
        maxBtn.innerHTML = isWindowMaximized
          ? lucideIcon('copy', 'width="13" height="13"')
          : lucideIcon('square', 'width="13" height="13"');
        if (typeof refreshLucideIcons === 'function') refreshLucideIcons(maxBtn);
      }
    };

    if (wv && typeof wv.addEventListener === 'function') {
      wv.addEventListener('message', (e) => {
        const data = e && e.data;
        if (!data || !data.type) return;
        if (data.type === 'paperdana:win_state') {
          applyWinState(data);
        } else if (data.type === 'paperdana:titlebar_contextmenu') {
          const dpr = window.devicePixelRatio || Number(data.dpiScale) || 1;
          const cssX = Math.round((Number(data.clientX) || 0) / dpr);
          const cssY = Math.round((Number(data.clientY) || 0) / dpr);
          openTitlebarContextMenu(cssX, cssY, typeof data.maximized === 'boolean' ? data.maximized : isWindowMaximized);
        } else if (data.type === 'paperdana:close_context_menus') {
          if (window.ContextMenu && typeof window.ContextMenu.closeAll === 'function') {
            window.ContextMenu.closeAll();
          }
        }
      });
      postMsg('paperdana:get_win_state');
    }
  }

  if (!wv || typeof wv.addEventListener !== 'function') return;

  let _desktopAutoLoginAttempted = false;
  let _resolveDesktopAutoLoginGate = null;
  let _desktopAutoLoginGateTimer = null;
  let _desktopAutoLoginGateSettled = false;

  const settleDesktopAutoLoginGate = () => {
    if (_desktopAutoLoginGateSettled) return;
    _desktopAutoLoginGateSettled = true;
    if (_desktopAutoLoginGateTimer) {
      clearTimeout(_desktopAutoLoginGateTimer);
      _desktopAutoLoginGateTimer = null;
    }
    if (typeof _resolveDesktopAutoLoginGate === 'function') {
      const fn = _resolveDesktopAutoLoginGate;
      _resolveDesktopAutoLoginGate = null;
      fn();
    }
  };

  if (shell && shell.isRemote) {
    window._desktopAutoLoginPromise = new Promise((resolve) => {
      _resolveDesktopAutoLoginGate = resolve;
      _desktopAutoLoginGateTimer = setTimeout(() => {
        settleDesktopAutoLoginGate();
      }, 1800);
    });
  }

  async function handleDesktopAutoLogin(rawKey) {
    let key = String(rawKey || '').trim();
    if (_desktopAutoLoginAttempted || !key) return;
    _desktopAutoLoginAttempted = true;
    try {
      const status = await refreshRemoteAdminStatus();
      if (status && status.is_local) {
        key = '';
        return;
      }
      if (status && status.authenticated && !status.remote_no_auth) {
        key = '';
        return;
      }
      const res = await fetch('/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ token: key, remember_me: true })
      });
      key = '';
      const data = await res.json().catch(() => ({}));
      if (res.ok && (data.status === 'success' || data.success)) {
        const sessionTok = data.token || '';
        if (sessionTok && typeof PaperdanaCore !== 'undefined' && PaperdanaCore.setStoredAdminToken) {
          PaperdanaCore.setStoredAdminToken(sessionTok);
        }
        if (typeof closeAdminAuthModal === 'function' && window._isPromptingAdminAuth) {
          closeAdminAuthModal(sessionTok || 'ok');
        }
        await refreshRemoteAdminStatus();
        // DOMContentLoaded 부팅이 아직 loadLibraries() 전이면 중복 로딩하지 않고 부팅 흐름에 맡긴다.
        if (window._desktopBootLibrariesStarted) {
          try {
            const ready = await loadLibraries();
            if (ready) {
              await loadSettings();
              loadCollections();
              await loadPapers();
              loadStats();
            }
          } catch (_) {}
        }
      } else if (res.status === 401 || res.status === 403) {
        // 401/403 수신 시 재시도 금지 (레이트리밋 429 방어) — 1회 안내 토스트 + 로그인 모달
        showToast('저장된 접속 키가 만료되었거나 해제되었습니다. 원격 서버 연결 설정에서 새 키를 입력해 주세요.', 'warning');
        if (status && status.auth_required && !status.authenticated && typeof promptAdminAuthModal === 'function' && !window._isPromptingAdminAuth) {
          promptAdminAuthModal({
            title: '원격 접속 인증',
            desc: '접속 키를 입력해 주세요.'
          }).catch(() => {});
        }
      }
    } catch (_) {
      key = '';
    }
  }

  wv.addEventListener('message', (e) => {
    const data = e && e.data;
    if (!data || !data.type) return;
    if (data.type === 'paperdana:auto_login_none') {
      settleDesktopAutoLoginGate();
      return;
    }
    if (data.type === 'paperdana:auto_login') {
      const incomingKey = String(data.key || '');
      try { data.key = ''; } catch (_) {}
      if (_desktopAutoLoginGateTimer) {
        clearTimeout(_desktopAutoLoginGateTimer);
        _desktopAutoLoginGateTimer = null;
      }
      const loginPromise = Promise.resolve(handleDesktopAutoLogin(incomingKey));
      if (!_desktopAutoLoginGateSettled) {
        loginPromise.finally(() => settleDesktopAutoLoginGate());
      } else {
        window._desktopAutoLoginPromise = loginPromise;
      }
      return;
    }
    PaperdanaDownloadTracker.handleShellMessage(data, wv);
  });

  if (!pill || !pctEl) return;

  let baseDpr = (window.devicePixelRatio || 1);
  let lastUserZoomInputTs = 0;

  const applyZoomPercent = (raw, factor) => {
    const num = Number(raw) || 100;
    const pct = Math.round(num);
    const z = (Number(factor) > 0) ? Number(factor) : Math.max(0.25, num / 100);
    if (window.devicePixelRatio > 0) {
      baseDpr = window.devicePixelRatio / z;
    }
    document.documentElement.style.setProperty('--wv-zoom', String(z));
    if (pct === 100) {
      pill.hidden = true;
      pctEl.textContent = '100%';
    } else {
      pctEl.textContent = `${pct}%`;
      pill.hidden = false;
    }
  };

  window.addEventListener('wheel', (e) => {
    if (e.ctrlKey || e.metaKey) lastUserZoomInputTs = performance.now();
  }, { passive: true, capture: true });

  window.addEventListener('keydown', (e) => {
    if ((e.ctrlKey || e.metaKey) && (e.key === '+' || e.key === '=' || e.key === '-' || e.key === '_' || e.key === '0')) {
      lastUserZoomInputTs = performance.now();
    }
  }, true);

  window.addEventListener('resize', () => {
    if (performance.now() - lastUserZoomInputTs > 350) return;
    if (!(baseDpr > 0) || !(window.devicePixelRatio > 0)) return;
    const estFactor = window.devicePixelRatio / baseDpr;
    if (estFactor >= 0.25 && estFactor <= 5) {
      document.documentElement.style.setProperty('--wv-zoom', String(estFactor));
    }
  });

  wv.addEventListener('message', (e) => {
    const data = e && e.data;
    if (!data || data.type !== 'paperdana:zoom_changed') return;
    applyZoomPercent(data.percent, data.factor);
  });

  pill.addEventListener('click', () => {
    applyZoomPercent(100, 1);
    try {
      wv.postMessage({ type: 'paperdana:reset_zoom' });
    } catch (_) { }
  });

  try {
    wv.postMessage({ type: 'paperdana:get_zoom' });
  } catch (_) { }
}

document.addEventListener('DOMContentLoaded', initDesktopTitlebar);
