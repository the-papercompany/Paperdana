/**
 * Paperdana Workspace Tabs Module (workspace_tabs.js)
 * Manages bottom 34px workspace tabs across central views (library, detail,
 * reader, settings, addons, help), per-tab history stacks (SSOT), and
 * library-scoped localStorage session persistence.
 */

(function (global) {
  'use strict';

  const STORAGE_PREFIX = 'paperdana_workspace_tabs_v1::';
  const TABBAR_HIDDEN_KEY = 'paperdana_tabbar_hidden';
  const TABBAR_LABEL_MODE_KEY = 'paperdana_tabbar_label_mode';
  const MAX_HISTORY = 30;
  const MAX_TABS_SOFT = 20;
  const VALID_VIEWS = new Set(['library', 'detail', 'collection', 'reader', 'settings', 'addons', 'help', 'addon_page']);

  let tabs = [];
  let activeTabId = null;
  let hydratedLibId = '';
  let isSwitchingTab = false;
  let isApplyingHistory = false;
  let persistTimer = null;
  let uiBound = false;
  let sentinelArmed = false;
  let settingsFormHydrated = false;
  let collectionsReconciled = false;

  function genTabId() {
    return 'tab_' + Math.random().toString(36).slice(2, 8) + '_' + Date.now().toString(36);
  }

  function isChildDesktopWindow() {
    return !!(global.__PAPERDANA_DESKTOP_SHELL__ && global.__PAPERDANA_DESKTOP_SHELL__.isChildWindow === true);
  }

  function getActiveLibraryIdSafe() {
    if (global.PaperdanaStore && typeof global.PaperdanaStore.getActiveLibraryId === 'function') {
      return String(global.PaperdanaStore.getActiveLibraryId() || '').trim();
    }
    return String((global.state && global.state.activeLibraryId) || '').trim();
  }

  function getStorageKey(libId) {
    const id = String(libId || hydratedLibId || getActiveLibraryIdSafe() || '').trim();
    if (!id) return '';
    return STORAGE_PREFIX + id;
  }

  function getDefaultSearchScope() {
    try {
      return localStorage.getItem('paperdana_search_scope') === 'meta' ? 'meta' : 'all';
    } catch (_) {
      return 'all';
    }
  }

  function createTabRecord(overrides) {
    const o = overrides || {};
    const view = VALID_VIEWS.has(o.view) ? o.view : 'library';
    const lib = o.library || {};
    const det = o.detail || {};
    const colDet = o.collectionDetail || {};
    const rdr = o.reader || {};
    const mgmt = o.management || {};
    const ap = o.addonPage || {};

    const tab = {
      id: (typeof o.id === 'string' && o.id) ? o.id : genTabId(),
      view,
      library: {
        activeCollectionId: (lib.activeCollectionId === -1 || (Number.isFinite(Number(lib.activeCollectionId)) && Number(lib.activeCollectionId) > 0))
          ? Number(lib.activeCollectionId)
          : null,
        onlyRecentRead: Boolean(lib.onlyRecentRead && (lib.activeCollectionId === null || lib.activeCollectionId === undefined)),
        searchQuery: typeof lib.searchQuery === 'string' ? lib.searchQuery : '',
        searchScope: (lib.searchScope === 'meta' || lib.searchScope === 'all') ? lib.searchScope : getDefaultSearchScope(),
        sortBy: typeof lib.sortBy === 'string' && lib.sortBy ? lib.sortBy : ((global.state && global.state.sortBy) || 'newest'),
        selectedMarkers: Array.isArray(lib.selectedMarkers) ? lib.selectedMarkers.map(String) : [],
        markerMode: (lib.markerMode === 'or') ? 'or' : 'and',
        scrollTop: Number.isFinite(Number(lib.scrollTop)) ? Math.max(0, Number(lib.scrollTop)) : 0,
        focusedPaperId: Number.isFinite(Number(lib.focusedPaperId)) ? Number(lib.focusedPaperId) : null,
      },
      detail: {
        paperId: Number.isFinite(Number(det.paperId)) && Number(det.paperId) > 0 ? Number(det.paperId) : null,
        scrollTop: Number.isFinite(Number(det.scrollTop)) ? Math.max(0, Number(det.scrollTop)) : 0,
        searchQuery: typeof det.searchQuery === 'string' ? det.searchQuery : '',
      },
      collectionDetail: {
        collectionId: Number.isFinite(Number(colDet.collectionId)) && Number(colDet.collectionId) > 0 ? Number(colDet.collectionId) : null,
        scrollTop: Number.isFinite(Number(colDet.scrollTop)) ? Math.max(0, Number(colDet.scrollTop)) : 0,
      },
      reader: {
        paperId: Number.isFinite(Number(rdr.paperId)) && Number(rdr.paperId) > 0 ? Number(rdr.paperId) : null,
        page: Number.isFinite(Number(rdr.page)) && Number(rdr.page) >= 1 ? Number(rdr.page) : 1,
        search: typeof rdr.search === 'string' ? rdr.search : '',
        notesOpen: (typeof rdr.notesOpen === 'boolean') ? rdr.notesOpen : null,
        notesTab: ['paper', 'collection', 'annots', 'hits'].includes(rdr.notesTab) ? rdr.notesTab : 'paper',
        activeColId: Number.isFinite(Number(rdr.activeColId)) && Number(rdr.activeColId) > 0 ? Number(rdr.activeColId) : null,
        notesMode: (rdr.notesMode === 'edit') ? 'edit' : 'preview',
        leftSidebarStage: [1, 2, 3].includes(Number(rdr.leftSidebarStage)) ? Number(rdr.leftSidebarStage) : null,
      },
      management: {
        settingsTab: typeof mgmt.settingsTab === 'string' && mgmt.settingsTab ? mgmt.settingsTab : 'panelDisplay',
        addonsTab: typeof mgmt.addonsTab === 'string' ? mgmt.addonsTab : null,
        helpTab: typeof mgmt.helpTab === 'string' && mgmt.helpTab ? mgmt.helpTab : 'general',
      },
      addonPage: {
        addonId: typeof ap.addonId === 'string' ? ap.addonId.trim() : '',
        params: (ap.params && typeof ap.params === 'object') ? Object.assign({}, ap.params) : {},
        title: typeof ap.title === 'string' ? ap.title : '',
        meta: typeof ap.meta === 'string' ? ap.meta : '',
        scrollTop: Number.isFinite(Number(ap.scrollTop)) ? Math.max(0, Number(ap.scrollTop)) : 0,
      },
      history: Array.isArray(o.history) ? o.history.slice(-MAX_HISTORY) : [],
      historyIndex: Number.isFinite(Number(o.historyIndex)) ? Number(o.historyIndex) : 0,
      titleHint: typeof o.titleHint === 'string' && o.titleHint ? o.titleHint : '',
      authorYearHint: typeof o.authorYearHint === 'string'
        ? o.authorYearHint.replace(/,\s*(\d{4}(?:[^\d)]*)?)\)$/, ' · $1)')
        : '',
      openerTabId: (typeof o.openerTabId === 'string' && o.openerTabId) ? o.openerTabId : null,
    };

    if (!tab.history.length) {
      tab.history = [makeHistoryEntryFromTab(tab)];
      tab.historyIndex = 0;
    } else {
      tab.historyIndex = Math.max(0, Math.min(tab.historyIndex, tab.history.length - 1));
    }
    if (!tab.titleHint) {
      tab.titleHint = computeTabTitle(tab);
    }
    return tab;
  }

  function makeHistoryEntryFromTab(tab) {
    if (!tab) return { view: 'library', activeCollectionId: null };
    if (tab.view === 'detail') {
      return {
        view: 'detail',
        paperId: tab.detail.paperId,
        searchQuery: tab.detail.searchQuery || '',
      };
    }
    if (tab.view === 'collection') {
      return {
        view: 'collection',
        collectionId: tab.collectionDetail ? tab.collectionDetail.collectionId : null,
      };
    }
    if (tab.view === 'reader') {
      return {
        view: 'reader',
        paperId: tab.reader.paperId,
        page: tab.reader.page || 1,
        search: tab.reader.search || '',
        notesOpen: (typeof tab.reader.notesOpen === 'boolean') ? tab.reader.notesOpen : null,
        notesTab: tab.reader.notesTab || 'paper',
        activeColId: tab.reader.activeColId || null,
        leftSidebarStage: [1, 2, 3].includes(Number(tab.reader.leftSidebarStage)) ? Number(tab.reader.leftSidebarStage) : null,
      };
    }
    if (tab.view === 'settings') {
      return { view: 'settings', settingsTab: tab.management.settingsTab || 'panelDisplay' };
    }
    if (tab.view === 'addons') {
      return { view: 'addons' };
    }
    if (tab.view === 'addon_page') {
      return {
        view: 'addon_page',
        addonId: (tab.addonPage && tab.addonPage.addonId) || '',
        params: (tab.addonPage && tab.addonPage.params) ? Object.assign({}, tab.addonPage.params) : {},
      };
    }
    if (tab.view === 'help') {
      return { view: 'help', helpTab: tab.management.helpTab || 'general' };
    }
    return {
      view: 'library',
      activeCollectionId: tab.library.activeCollectionId,
      onlyRecentRead: !!tab.library.onlyRecentRead,
      searchQuery: tab.library.searchQuery || '',
      searchScope: tab.library.searchScope || 'all',
      selectedMarkers: Array.isArray(tab.library.selectedMarkers) ? [...tab.library.selectedMarkers] : [],
      markerMode: tab.library.markerMode || 'and',
    };
  }

  function isSameHistoryEntry(a, b) {
    if (!a || !b || a.view !== b.view) return false;
    if (a.view === 'detail') return Number(a.paperId) === Number(b.paperId);
    if (a.view === 'collection') return Number(a.collectionId) === Number(b.collectionId);
    if (a.view === 'reader') return Number(a.paperId) === Number(b.paperId);
    if (a.view === 'settings') return (a.settingsTab || '') === (b.settingsTab || '');
    if (a.view === 'help') return (a.helpTab || '') === (b.helpTab || '');
    if (a.view === 'addons') return true;
    if (a.view === 'addon_page') return (a.addonId || '') === (b.addonId || '') && JSON.stringify(a.params || {}) === JSON.stringify(b.params || {});
    const am = Array.isArray(a.selectedMarkers) ? a.selectedMarkers.join(',') : '';
    const bm = Array.isArray(b.selectedMarkers) ? b.selectedMarkers.join(',') : '';
    return (a.activeCollectionId ?? null) === (b.activeCollectionId ?? null)
      && (!!a.onlyRecentRead) === (!!b.onlyRecentRead)
      && (a.searchQuery || '') === (b.searchQuery || '')
      && am === bm;
  }

  function getActiveTab() {
    if (!tabs.length) {
      const def = createTabRecord();
      tabs = [def];
      activeTabId = def.id;
    }
    const found = tabs.find(t => t.id === activeTabId);
    if (found) return found;
    activeTabId = tabs[0].id;
    return tabs[0];
  }

  function getTabs() {
    return tabs.slice();
  }

  function hasSettingsTabOpen() {
    return tabs.some(t => t.view === 'settings');
  }

  function isSettingsFormHydrated() {
    return settingsFormHydrated;
  }

  function markSettingsFormHydrated(flag) {
    settingsFormHydrated = !!flag;
  }

  function findPaperObject(paperId) {
    const pid = Number(paperId);
    if (!Number.isFinite(pid) || pid <= 0) return null;
    if (typeof global.getCurrentReaderPaper === 'function') {
      const rp = global.getCurrentReaderPaper();
      if (rp && Number(rp.id) === pid) return rp;
    }
    if (global.state && global.state.selectedPaper && Number(global.state.selectedPaper.id) === pid) {
      return global.state.selectedPaper;
    }
    const list = (global.state && Array.isArray(global.state.papers)) ? global.state.papers : [];
    return list.find(p => Number(p.id) === pid) || null;
  }

  function findPaperTitle(paperId) {
    const hit = findPaperObject(paperId);
    return hit ? (hit.title || hit.filename || '') : '';
  }

  function formatPaperAuthorYearCore(paper) {
    if (!paper) return '';
    let author = String(paper.authors || paper.author || '').trim();
    if (author) {
      const split = author.split(/[,;/]/).map(s => s.trim()).filter(Boolean);
      if (split.length > 1) {
        author = `${split[0]} 외`;
      } else if (split.length === 1) {
        author = split[0];
      }
    }
    const year = paper.year ? String(paper.year).trim() : '';
    if (author && year) return `${author} · ${year}`;
    if (author) return author;
    if (year) return year;
    return '';
  }

  function formatPaperAuthorYearSuffix(paper) {
    const core = formatPaperAuthorYearCore(paper);
    return core ? `(${core})` : '';
  }

  function computeCompactPaperLabel(tab) {
    if (!tab) return '';
    let p = null;
    if (tab.view === 'detail' && tab.detail && tab.detail.paperId) {
      p = findPaperObject(tab.detail.paperId);
    } else if (tab.view === 'reader' && tab.reader && tab.reader.paperId) {
      p = findPaperObject(tab.reader.paperId);
    } else {
      return '';
    }
    const core = formatPaperAuthorYearCore(p);
    if (core) {
      tab.authorYearHint = `(${core})`;
      return core;
    }
    const hint = String(tab.authorYearHint || '').trim();
    if (hint) {
      return hint.replace(/^\((.*)\)$/, '$1').trim();
    }
    return '';
  }

  function computeTabMetaInfo(tab) {
    if (!tab) return null;
    if (tab.view === 'detail' && tab.detail && tab.detail.paperId) {
      const p = findPaperObject(tab.detail.paperId);
      const suffix = formatPaperAuthorYearSuffix(p);
      if (suffix) {
        tab.authorYearHint = suffix;
        return { kind: 'paper', text: suffix };
      }
      return tab.authorYearHint ? { kind: 'paper', text: tab.authorYearHint } : null;
    }
    if (tab.view === 'reader' && tab.reader && tab.reader.paperId) {
      const p = findPaperObject(tab.reader.paperId);
      const suffix = formatPaperAuthorYearSuffix(p);
      if (suffix) {
        tab.authorYearHint = suffix;
        return { kind: 'paper', text: suffix };
      }
      return tab.authorYearHint ? { kind: 'paper', text: tab.authorYearHint } : null;
    }
    if (tab.view === 'collection') {
      return { kind: 'collection', text: '상세' };
    }
    if (tab.view === 'addon_page' && tab.addonPage && tab.addonPage.meta) {
      return { kind: 'addon', text: String(tab.addonPage.meta) };
    }
    if (tab.view === 'library' && tab.library) {
      const q = (tab.library.searchQuery || '').trim();
      if (q) {
        return { kind: 'search', text: q, rawQuery: q };
      }
    }
    return null;
  }

  function computeTabMetaSuffix(tab) {
    const info = computeTabMetaInfo(tab);
    return info ? info.text : '';
  }

  function computeTabTitle(tab) {
    if (!tab) return '전체 글';
    if (tab.view === 'settings') return '설정';
    if (tab.view === 'addons') return '애드온';
    if (tab.view === 'addon_page') {
      if (tab.addonPage && tab.addonPage.title) return tab.addonPage.title;
      const aid = tab.addonPage && tab.addonPage.addonId;
      if (aid && global.Addons && typeof global.Addons.getPageDefaultTitle === 'function') {
        const dt = global.Addons.getPageDefaultTitle(aid);
        if (dt) return dt;
      }
      return tab.titleHint || '애드온';
    }
    if (tab.view === 'help') return '안내';
    if (tab.view === 'detail') {
      const t = findPaperTitle(tab.detail.paperId);
      return t || tab.titleHint || '논문 상세';
    }
    if (tab.view === 'collection') {
      const cid = tab.collectionDetail && tab.collectionDetail.collectionId;
      const cols = (global.state && Array.isArray(global.state.collections)) ? global.state.collections : [];
      const col = cid ? cols.find(c => Number(c.id) === Number(cid)) : null;
      return col ? col.name : (tab.titleHint || '컬렉션 상세');
    }
    if (tab.view === 'reader') {
      const t = findPaperTitle(tab.reader.paperId);
      return t || tab.titleHint || 'PDF 리더';
    }
    // library
    const colId = tab.library.activeCollectionId;
    let base = '전체 글';
    if (colId === -1) {
      base = '미분류';
    } else if (colId && colId > 0) {
      const cols = (global.state && Array.isArray(global.state.collections)) ? global.state.collections : [];
      const col = cols.find(c => Number(c.id) === Number(colId));
      base = col ? col.name : (tab.titleHint || '컬렉션');
    } else if (tab.library && tab.library.onlyRecentRead) {
      base = '최근 읽음';
    } else if (global.state && global.state.settings && global.state.settings.hidden_papers_mode === 'only') {
      base = '숨긴 글';
    }
    return base;
  }

  function getTabIconName(tab) {
    if (!tab) return 'library';
    if (tab.view === 'detail') return 'file-text';
    if (tab.view === 'collection') {
      const cid = tab.collectionDetail && tab.collectionDetail.collectionId;
      const cols = (global.state && Array.isArray(global.state.collections)) ? global.state.collections : [];
      const col = cid ? cols.find(c => Number(c.id) === Number(cid)) : null;
      if (col && col.icon) {
        return typeof global.normalizeCollectionIcon === 'function'
          ? global.normalizeCollectionIcon(col.icon)
          : col.icon;
      }
      return 'folder-open';
    }
    if (tab.view === 'reader') return 'book-open-text';
    if (tab.view === 'settings') return 'settings';
    if (tab.view === 'addons' || tab.view === 'addon_page') return 'blocks';
    if (tab.view === 'help') return 'circle-question-mark';
    if (tab.library && tab.library.activeCollectionId === -1) return 'bookmark-off';
    if (tab.library && tab.library.onlyRecentRead && (tab.library.activeCollectionId === null || tab.library.activeCollectionId === undefined)) return 'clock-3';
    if (tab.library && tab.library.activeCollectionId > 0) {
      const cols = (global.state && Array.isArray(global.state.collections)) ? global.state.collections : [];
      const col = cols.find(c => Number(c.id) === Number(tab.library.activeCollectionId));
      if (col && col.icon) {
        return typeof global.normalizeCollectionIcon === 'function'
          ? global.normalizeCollectionIcon(col.icon)
          : col.icon;
      }
      return 'bookmark';
    }
    return 'library';
  }

  function isTabDirty(tab) {
    if (!tab) return false;
    if (tab.view === 'settings' && typeof global.hasSettingsChanged === 'function') {
      return !!global.hasSettingsChanged({ includeBackgroundTab: true });
    }
    if (tab.view === 'reader' && tab.reader && tab.reader.paperId && typeof global.hasUnsavedAnnotationsForPaper === 'function') {
      return !!global.hasUnsavedAnnotationsForPaper(tab.reader.paperId);
    }
    if (tab.view === 'addon_page' && global.Addons && typeof global.Addons.isPageDirty === 'function') {
      return !!global.Addons.isPageDirty(tab.id);
    }
    return false;
  }

  function findReaderTabByPaperId(paperId) {
    const pid = Number(paperId);
    if (!Number.isFinite(pid) || pid <= 0) return null;
    return tabs.find(t => t.view === 'reader' && t.reader && Number(t.reader.paperId) === pid) || null;
  }

  function findDetailTabByPaperId(paperId) {
    const pid = Number(paperId);
    if (!Number.isFinite(pid) || pid <= 0) return null;
    return tabs.find(t => t.view === 'detail' && t.detail && Number(t.detail.paperId) === pid) || null;
  }

  function findCollectionDetailTabById(colId) {
    const cid = Number(colId);
    if (!Number.isFinite(cid) || cid <= 0) return null;
    return tabs.find(t => t.view === 'collection' && t.collectionDetail && Number(t.collectionDetail.collectionId) === cid) || null;
  }

  function findAddonPageTab(addonId) {
    const aid = String(addonId || '').trim();
    if (!aid) return null;
    return tabs.find(t => t.view === 'addon_page' && t.addonPage && t.addonPage.addonId === aid) || null;
  }

  function activateSingletonTabIfOpen(viewName, opts) {
    if (isSwitchingTab || isApplyingHistory) return false;
    const o = opts || {};
    let existing = null;
    if (viewName === 'settings' || viewName === 'addons' || viewName === 'help') {
      existing = tabs.find(t => t.view === viewName && t.id !== activeTabId);
      if (existing) {
        if (viewName === 'settings' && o.settingsTab) existing.management.settingsTab = o.settingsTab;
        if (viewName === 'help' && o.helpTab) existing.management.helpTab = o.helpTab;
        activateTab(existing.id, { force: true });
        return true;
      }
    } else if (viewName === 'detail' && o.paperId) {
      existing = findDetailTabByPaperId(o.paperId);
      if (existing && existing.id !== activeTabId) {
        activateTab(existing.id, { force: false });
        return true;
      }
    }
    return false;
  }

  function getActiveLibraryScrollTop() {
    const tab = getActiveTab();
    if (tab && tab.library) return tab.library.scrollTop || 0;
    return (global.state && global.state.libraryScrollTop) || 0;
  }

  function setActiveLibraryScrollTop(val) {
    const num = Number.isFinite(Number(val)) ? Math.max(0, Number(val)) : 0;
    const tab = getActiveTab();
    if (tab && tab.library) tab.library.scrollTop = num;
    if (global.state) global.state.libraryScrollTop = num;
  }

  function captureActiveTabSnapshot() {
    const tab = getActiveTab();
    if (!tab || !global.state) return;

    const view = VALID_VIEWS.has(global.state.currentView) ? global.state.currentView : 'library';
    tab.view = view;

    if (view === 'library') {
      const scroller = typeof global.getLibraryScrollContainer === 'function' ? global.getLibraryScrollContainer() : null;
      tab.library.activeCollectionId = (global.state.activeCollectionId === -1 || (global.state.activeCollectionId > 0))
        ? Number(global.state.activeCollectionId)
        : null;
      tab.library.onlyRecentRead = (tab.library.activeCollectionId === null && !!global.state.onlyRecentRead);
      tab.library.searchQuery = typeof global.state.searchQuery === 'string' ? global.state.searchQuery : '';
      tab.library.searchScope = (global.state.searchScope === 'meta' || global.state.searchScope === 'all')
        ? global.state.searchScope
        : getDefaultSearchScope();
      tab.library.sortBy = global.state.sortBy || 'newest';
      tab.library.selectedMarkers = global.state.selectedMarkers ? Array.from(global.state.selectedMarkers) : [];
      tab.library.markerMode = global.state.markerMode === 'or' ? 'or' : 'and';
      if (scroller) {
        tab.library.scrollTop = scroller.scrollTop;
        global.state.libraryScrollTop = scroller.scrollTop;
      }
    } else if (view === 'detail') {
      const vp = document.getElementById('detailScrollViewport');
      if (global.state.selectedPaper && global.state.selectedPaper.id) {
        tab.detail.paperId = Number(global.state.selectedPaper.id);
      }
      if (vp) tab.detail.scrollTop = vp.scrollTop;
      tab.detail.searchQuery = typeof global.state.searchQuery === 'string' ? global.state.searchQuery : '';
    } else if (view === 'collection') {
      if (!tab.collectionDetail) tab.collectionDetail = { collectionId: null, scrollTop: 0 };
      const vp = document.getElementById('collectionDetailScrollViewport');
      if (global.state.activeDetailCollectionId) {
        tab.collectionDetail.collectionId = Number(global.state.activeDetailCollectionId);
      }
      if (vp) tab.collectionDetail.scrollTop = vp.scrollTop;
    } else if (view === 'reader') {
      const rp = (typeof global.getCurrentReaderPaper === 'function') ? global.getCurrentReaderPaper() : null;
      if (rp && rp.id) {
        tab.reader.paperId = Number(rp.id);
      }
      if (typeof global.getCurrentReaderPage === 'function') {
        tab.reader.page = global.getCurrentReaderPage();
      }
      if (global.ReaderAnnotations && typeof global.ReaderAnnotations.getReaderQuery === 'function') {
        tab.reader.search = global.ReaderAnnotations.getReaderQuery();
      }
      if (typeof global.getReaderNotesUiState === 'function') {
        const ui = global.getReaderNotesUiState();
        if (ui && typeof ui === 'object') {
          if (typeof ui.notesOpen === 'boolean') tab.reader.notesOpen = ui.notesOpen;
          if (['paper', 'collection', 'annots', 'hits'].includes(ui.notesTab)) tab.reader.notesTab = ui.notesTab;
          tab.reader.activeColId = (Number.isFinite(Number(ui.activeColId)) && Number(ui.activeColId) > 0)
            ? Number(ui.activeColId)
            : null;
          tab.reader.notesMode = (ui.notesMode === 'edit') ? 'edit' : 'preview';
        }
      }
      if ([1, 2, 3].includes(Number(global.state.sidebarStage))) {
        tab.reader.leftSidebarStage = Number(global.state.sidebarStage);
      }
      const curHist = tab.history && tab.history[tab.historyIndex];
      if (curHist && curHist.view === 'reader' && Number(curHist.paperId) === Number(tab.reader.paperId)) {
        curHist.page = tab.reader.page || 1;
        curHist.search = tab.reader.search || '';
        curHist.notesOpen = tab.reader.notesOpen;
        curHist.notesTab = tab.reader.notesTab;
        curHist.activeColId = tab.reader.activeColId;
        curHist.leftSidebarStage = tab.reader.leftSidebarStage;
      }
    } else if (view === 'settings') {
      const activeNav = document.querySelector('#settingsTabNav .btn-settings-tab.active');
      if (activeNav && activeNav.dataset.tab) {
        tab.management.settingsTab = activeNav.dataset.tab;
      }
    } else if (view === 'help') {
      const activeHelp = document.querySelector('#helpTabNav .btn-settings-tab.active');
      if (activeHelp && activeHelp.dataset.helpTab && global.HelpView && typeof global.HelpView.getSubFromTabId === 'function') {
        tab.management.helpTab = global.HelpView.getSubFromTabId(activeHelp.dataset.helpTab);
      }
    } else if (view === 'addon_page') {
      if (global.Addons && typeof global.Addons.capturePageScrollTop === 'function') {
        if (!tab.addonPage) tab.addonPage = { addonId: '', params: {}, title: '', meta: '', scrollTop: 0 };
        tab.addonPage.scrollTop = global.Addons.capturePageScrollTop(tab.id);
      }
    }

    tab.titleHint = computeTabTitle(tab);
  }

  function recordNavigation(reason) {
    if (isSwitchingTab || isApplyingHistory) return;
    captureActiveTabSnapshot();
    const tab = getActiveTab();
    if (!tab) return;

    const entry = makeHistoryEntryFromTab(tab);
    const cur = tab.history[tab.historyIndex];
    const isMgmtViewEntry = (e) => !!(e && (e.view === 'settings' || e.view === 'addons' || e.view === 'help'));
    if (reason === 'management' && isMgmtViewEntry(cur) && isMgmtViewEntry(entry)) {
      // 설정 ↔ 애드온 ↔ 안내 관리 뷰 간 전환은 히스토리를 중첩 쌓지 않고 현재 관리 슬롯을 교체한다.
      // 활성 세그먼트 재클릭(해제)이나 뒤로가기 시 직전 서가·문서로 한 번에 복귀하도록 보장한다.
      tab.history[tab.historyIndex] = entry;
    } else if (!isSameHistoryEntry(cur, entry)) {
      if (tab.historyIndex < tab.history.length - 1) {
        tab.history = tab.history.slice(0, tab.historyIndex + 1);
      }
      tab.history.push(entry);
      if (tab.history.length > MAX_HISTORY) {
        tab.history = tab.history.slice(tab.history.length - MAX_HISTORY);
      }
      tab.historyIndex = tab.history.length - 1;
    } else if (cur) {
      tab.history[tab.historyIndex] = entry;
    }

    renderTabBar();
    schedulePersist();
  }

  function persistImmediate() {
    if (persistTimer) {
      clearTimeout(persistTimer);
      persistTimer = null;
    }
    if (isChildDesktopWindow()) return;
    const key = getStorageKey();
    if (!key) return;
    try {
      const payload = {
        v: 1,
        activeTabId,
        tabs: tabs.map(t => ({
          id: t.id,
          view: t.view,
          library: t.library,
          detail: t.detail,
          collectionDetail: t.collectionDetail,
          reader: Object.assign({}, t.reader, { notesMode: 'preview' }),
          management: t.management,
          addonPage: t.addonPage,
          history: (t.history || []).slice(-MAX_HISTORY),
          historyIndex: t.historyIndex || 0,
          titleHint: t.titleHint || computeTabTitle(t),
          authorYearHint: t.authorYearHint || '',
        })),
      };
      localStorage.setItem(key, JSON.stringify(payload));
    } catch (_) {
      // Ignore quota / private-mode storage errors
    }
  }

  function schedulePersist() {
    if (isChildDesktopWindow()) return;
    if (!getStorageKey()) return;
    if (persistTimer) clearTimeout(persistTimer);
    persistTimer = setTimeout(() => {
      persistTimer = null;
      persistImmediate();
    }, 350);
  }

  function syncLibraryFilterDomFromState() {
    const s = global.state;
    if (!s) return;
    const searchInput = (global.dom && global.dom.searchInput) || document.getElementById('searchInput');
    if (searchInput && searchInput.value !== (s.searchQuery || '')) {
      searchInput.value = s.searchQuery || '';
    }
    const clearBtn = (global.dom && global.dom.clearSearchBtn) || document.getElementById('clearSearchBtn');
    if (clearBtn) {
      clearBtn.style.display = (s.searchQuery && s.searchQuery.trim()) ? 'flex' : 'none';
    }
    if (typeof global.syncSearchScopeUI === 'function') global.syncSearchScopeUI();
    if (typeof global.syncSearchPlaceholder === 'function') global.syncSearchPlaceholder();

    // Sync marker chip active buttons
    document.querySelectorAll('.marker-chip[data-marker]').forEach(btn => {
      const m = btn.getAttribute('data-marker');
      btn.classList.toggle('active', !!(s.selectedMarkers && s.selectedMarkers.has(m)));
    });
    document.querySelectorAll('#filterModeToggle .btn-mode').forEach(btn => {
      const mode = btn.getAttribute('data-mode');
      btn.classList.toggle('active', mode === s.markerMode);
    });
    if (typeof global.updateMarkerUI === 'function') global.updateMarkerUI();
    if (typeof global.updateSearchUI === 'function') global.updateSearchUI();

    // Sync sort controls
    document.querySelectorAll('.quick-sort-capsule .btn-fab-pill[data-sort]').forEach(btn => {
      btn.classList.toggle('active', btn.getAttribute('data-sort') === s.sortBy);
    });
  }

  function syncSectionHeaderForCollection(colId) {
    const s = global.state;
    const d = global.dom || {};
    if (typeof global.syncSidebarActiveCollectionUI === 'function') {
      global.syncSidebarActiveCollectionUI(colId);
    }
    if (typeof global.syncShelfRecentScopeUI === 'function') {
      global.syncShelfRecentScopeUI();
    }
    if (d.sectionTitle) {
      if (colId === null) {
        s.activeCollection = null;
        const isOnlyHidden = (s.settings && s.settings.hidden_papers_mode === 'only');
        d.sectionTitle.textContent = isOnlyHidden ? '숨긴 글' : '전체 글';
        if (d.sectionTitleIcon && typeof global.lucideIcon === 'function') {
          d.sectionTitleIcon.innerHTML = `${global.lucideIcon('library', 'width="22" height="22"')}`;
        }
      } else if (colId === -1) {
        s.activeCollection = null;
        d.sectionTitle.textContent = '미분류';
        if (d.sectionTitleIcon && typeof global.lucideIcon === 'function') {
          d.sectionTitleIcon.innerHTML = `${global.lucideIcon('bookmark-off', 'width="22" height="22"')}`;
        }
      } else {
        const col = (s.collections || []).find(c => Number(c.id) === Number(colId));
        s.activeCollection = col || null;
        if (col) {
          if (typeof global.renderSectionTitleBreadcrumb === 'function') {
            global.renderSectionTitleBreadcrumb(col);
          } else {
            d.sectionTitle.textContent = col.name;
          }
          if (d.sectionTitleIcon && typeof global.renderCollectionIconHtml === 'function') {
            d.sectionTitleIcon.innerHTML = global.renderCollectionIconHtml(col.icon, 22);
          }
        }
      }
    }
  }

  async function applyTabToWorkspace(tab) {
    if (!tab || !global.state) return;

    // Reset selection safely without firing 500ms double-click openDetailModal or closing right sidebar prematurely
    global._lastAutoPeekExpand = null;
    global.state.suppressAutoPeekRestore = true;
    if (typeof global.clearCardSelection === 'function') {
      global.clearCardSelection();
    }
    global.state.suppressAutoPeekRestore = false;

    if (tab.view === 'library') {
      global.state.activeCollectionId = tab.library.activeCollectionId;
      global.state.onlyRecentRead = (tab.library.activeCollectionId === null && !!tab.library.onlyRecentRead);
      global.state.searchQuery = tab.library.searchQuery || '';
      global.state.searchScope = (tab.library.searchScope === 'meta' || tab.library.searchScope === 'all')
        ? tab.library.searchScope
        : getDefaultSearchScope();
      global.state.sortBy = tab.library.sortBy || 'newest';
      global.state.selectedMarkers = new Set(Array.isArray(tab.library.selectedMarkers) ? tab.library.selectedMarkers : []);
      global.state.markerMode = tab.library.markerMode === 'or' ? 'or' : 'and';
      global.state.libraryScrollTop = tab.library.scrollTop || 0;

      syncSectionHeaderForCollection(tab.library.activeCollectionId);
      syncLibraryFilterDomFromState();
      if (typeof global.switchView === 'function') {
        global.switchView('library', false);
      }
      if (typeof global.updateHistory === 'function') {
        global.updateHistory('library', null, tab.library.activeCollectionId, true);
      }
      const nextSig = (typeof global.getCurrentLibraryQuerySignature === 'function')
        ? global.getCurrentLibraryQuerySignature()
        : '';
      const gridEl = document.getElementById('paperGrid');
      const canReuseRenderedGrid = !!(nextSig && nextSig === global._lastRenderedLibrarySignature && gridEl && gridEl.childElementCount > 0);
      if (canReuseRenderedGrid) {
        const scroller = typeof global.getLibraryScrollContainer === 'function' ? global.getLibraryScrollContainer() : null;
        if (scroller) {
          scroller.scrollTop = tab.library.scrollTop || 0;
        }
      } else if (typeof global.loadPapers === 'function') {
        await global.loadPapers(true);
      }
      if (typeof global.renderRightSidebarInspector === 'function') {
        global.renderRightSidebarInspector();
      }
      return;
    }

    if (tab.view === 'detail') {
      const pid = tab.detail.paperId;
      if (!pid) {
        tab.view = 'library';
        await applyTabToWorkspace(tab);
        return;
      }
      global.state.searchQuery = tab.detail.searchQuery || '';
      syncLibraryFilterDomFromState();
      if (typeof global.openDetailModal === 'function') {
        await global.openDetailModal(pid, false, true);
      }
      if (typeof global.updateHistory === 'function') {
        global.updateHistory('detail', pid, null, true);
      }
      const vp = document.getElementById('detailScrollViewport');
      if (vp && tab.detail.scrollTop > 0) {
        requestAnimationFrame(() => { vp.scrollTop = tab.detail.scrollTop; });
      }
      return;
    }

    if (tab.view === 'collection') {
      const cid = tab.collectionDetail && tab.collectionDetail.collectionId;
      if (!cid) {
        tab.view = 'library';
        await applyTabToWorkspace(tab);
        return;
      }
      if (typeof global.openCollectionDetailView === 'function') {
        await global.openCollectionDetailView(cid, false, true);
      }
      const vp = document.getElementById('collectionDetailScrollViewport');
      if (vp && tab.collectionDetail && tab.collectionDetail.scrollTop > 0) {
        requestAnimationFrame(() => { vp.scrollTop = tab.collectionDetail.scrollTop; });
      }
      return;
    }

    if (tab.view === 'settings') {
      const targetSubTab = tab.management.settingsTab || 'panelDisplay';
      if (settingsFormHydrated) {
        if (typeof global.switchView === 'function') global.switchView('settings', false);
        if (typeof global.switchSettingsTab === 'function') global.switchSettingsTab(targetSubTab, false);
        if (typeof global.updateHistory === 'function') global.updateHistory('settings', null, null, true);
      } else if (typeof global.openSettingsModal === 'function') {
        global.openSettingsModal(targetSubTab);
      }
      return;
    }

    if (tab.view === 'addons') {
      if (typeof global.openAddonsView === 'function') {
        global.openAddonsView(false);
      } else if (typeof global.switchView === 'function') {
        global.switchView('addons', false);
      }
      return;
    }

    if (tab.view === 'addon_page') {
      const aid = tab.addonPage && tab.addonPage.addonId;
      if (!aid) {
        tab.view = 'library';
        await applyTabToWorkspace(tab);
        return;
      }
      global.state.searchQuery = '';
      if (global.state.selectedMarkers) global.state.selectedMarkers.clear();
      syncLibraryFilterDomFromState();
      if (typeof global.switchView === 'function') {
        global.switchView('addon_page', false);
      }
      if (typeof global.updateHistory === 'function') {
        global.updateHistory('addon_page', null, null, true);
      }
      if (global.Addons && typeof global.Addons.mountOrActivatePage === 'function') {
        await global.Addons.mountOrActivatePage(tab);
      }
      return;
    }

    if (tab.view === 'help') {
      const helpSub = tab.management.helpTab || 'general';
      if (typeof global.openHelpView === 'function') {
        global.openHelpView(helpSub, false);
      } else if (typeof global.switchView === 'function') {
        global.switchView('help', false);
      }
      return;
    }

    if (tab.view === 'reader') {
      const pid = tab.reader.paperId;
      if (!pid) {
        tab.view = 'library';
        await applyTabToWorkspace(tab);
        return;
      }
      const pList = (global.state && Array.isArray(global.state.papers)) ? global.state.papers : [];
      let paper = pList.find(p => Number(p.id) === Number(pid)) || { id: pid };
      if (typeof global.ensureFullPaperLoaded === 'function') {
        const full = await global.ensureFullPaperLoaded(paper);
        if (full) paper = full;
      }
      if (!paper || !paper.id || (!paper.filename && !paper.title)) {
        tab.view = 'library';
        await applyTabToWorkspace(tab);
        return;
      }
      if (typeof global.openReaderModal === 'function') {
        const opened = await global.openReaderModal(paper, tab.reader.page || 1, {
          search: tab.reader.search || '',
          fromTabRestore: true,
          notesOpen: (typeof tab.reader.notesOpen === 'boolean') ? tab.reader.notesOpen : null,
          notesTab: tab.reader.notesTab || 'paper',
          activeColId: tab.reader.activeColId || null,
          notesMode: tab.reader.notesMode || 'preview',
          leftSidebarStage: [1, 2, 3].includes(Number(tab.reader.leftSidebarStage)) ? Number(tab.reader.leftSidebarStage) : null,
        });
        if (opened === false) return false;
      }
      return true;
    }

    tab.view = 'library';
    await applyTabToWorkspace(tab);
  }

  async function flushBeforeLeavingActiveTab() {
    if (!global.state) return true;
    const isBlocked = (res) => (res === 'conflict' || res === 'cancelled' || res === 'error' || res === 'library_mismatch');
    if (global.state.currentView === 'detail' && global.state.selectedPaper) {
      if (typeof global.saveDetailNotesImmediate === 'function') {
        const res = await global.saveDetailNotesImmediate();
        if (isBlocked(res)) return false;
      }
    } else if (global.state.currentView === 'collection') {
      if (typeof global.flushCollectionDetailNotes === 'function') {
        await global.flushCollectionDetailNotes();
      }
    } else if (global.state.currentView === 'reader') {
      if (typeof global.saveCurrentReaderActiveNotesImmediate === 'function') {
        const res = await global.saveCurrentReaderActiveNotesImmediate();
        if (isBlocked(res)) return false;
      }
    }
    return true;
  }

  async function activateTab(tabId, opts) {
    const o = opts || {};
    const target = tabs.find(t => t.id === tabId);
    if (!target) return false;
    if (!o.force && target.id === activeTabId) {
      renderTabBar();
      return true;
    }
    if (isSwitchingTab) return false;
    isSwitchingTab = true;
    document.documentElement.classList.add('is-switching-workspace-tab');
    try {
      if (!o.skipCapture) {
        captureActiveTabSnapshot();
      }
      if (!o.skipFlush) {
        const flushed = await flushBeforeLeavingActiveTab();
        if (!flushed) return false;
      }
      const prevActiveTabId = activeTabId;
      activeTabId = target.id;
      let applied;
      try {
        applied = await applyTabToWorkspace(target);
      } catch (applyErr) {
        activeTabId = prevActiveTabId;
        renderTabBar();
        throw applyErr;
      }
      if (applied === false) {
        activeTabId = prevActiveTabId;
        renderTabBar();
        return false;
      }
      target.titleHint = computeTabTitle(target);
      renderTabBar();
      schedulePersist();
      scrollActiveTabIntoView();
      return true;
    } finally {
      isSwitchingTab = false;
      requestAnimationFrame(() => {
        requestAnimationFrame(() => {
          document.documentElement.classList.remove('is-switching-workspace-tab');
        });
      });
    }
  }

  async function openNewTab(spec, opts) {
    const s = spec || {};
    const o = opts || {};
    const shouldActivate = o.activate !== false;
    const callerTabId = activeTabId || null;

    // Deduplicate singleton management views (settings / addons / help) & duplicate detail tabs
    if (s.view === 'settings' || s.view === 'addons' || s.view === 'help') {
      const existing = tabs.find(t => t.view === s.view);
      if (existing) {
        if (callerTabId && existing.id !== callerTabId) existing.openerTabId = callerTabId;
        if (s.view === 'settings' && s.management && s.management.settingsTab) {
          existing.management.settingsTab = s.management.settingsTab;
        }
        if (s.view === 'help' && s.management && s.management.helpTab) {
          existing.management.helpTab = s.management.helpTab;
        }
        if (shouldActivate) await activateTab(existing.id, { force: true });
        return existing;
      }
    }
    if (s.view === 'detail' && s.detail && s.detail.paperId) {
      const existingDetail = findDetailTabByPaperId(s.detail.paperId);
      if (existingDetail) {
        if (callerTabId && existingDetail.id !== callerTabId) existingDetail.openerTabId = callerTabId;
        if (shouldActivate) await activateTab(existingDetail.id, { force: false });
        return existingDetail;
      }
    }
    if (s.view === 'collection' && s.collectionDetail && s.collectionDetail.collectionId) {
      const existingCol = findCollectionDetailTabById(s.collectionDetail.collectionId);
      if (existingCol) {
        if (callerTabId && existingCol.id !== callerTabId) existingCol.openerTabId = callerTabId;
        if (shouldActivate) await activateTab(existingCol.id, { force: false });
        return existingCol;
      }
    }
    if (s.view === 'addon_page' && s.addonPage && s.addonPage.addonId && o.singleton !== false) {
      const existingAp = findAddonPageTab(s.addonPage.addonId);
      if (existingAp) {
        if (callerTabId && existingAp.id !== callerTabId) existingAp.openerTabId = callerTabId;
        if (s.addonPage.params && typeof s.addonPage.params === 'object') {
          existingAp.addonPage.params = Object.assign({}, existingAp.addonPage.params, s.addonPage.params);
        }
        if (shouldActivate) await activateTab(existingAp.id, { force: true });
        return existingAp;
      }
    }

    if (tabs.length >= MAX_TABS_SOFT) {
      if (typeof global.showToast === 'function') {
        global.showToast(`탭은 최대 ${MAX_TABS_SOFT}개까지 열 수 있습니다`, 'info');
      }
      return null;
    }

    captureActiveTabSnapshot();
    const newTab = createTabRecord(Object.assign({}, s, { openerTabId: callerTabId }));
    const activeIdx = tabs.findIndex(t => t.id === activeTabId);
    if (o.insertAdjacent && activeIdx >= 0) {
      tabs.splice(activeIdx + 1, 0, newTab);
    } else {
      tabs.push(newTab);
    }

    renderTabBar();
    schedulePersist();

    if (shouldActivate) {
      await activateTab(newTab.id, { skipCapture: true });
    }
    return newTab;
  }

  async function forceCloseTab(tabId) {
    const idx = tabs.findIndex(t => t.id === tabId);
    if (idx < 0) return false;

    const closing = tabs[idx];
    const wasActive = (closing.id === activeTabId);

    if (tabs.length <= 1) {
      if (closing.view === 'addon_page') {
        if (global.Addons && typeof global.Addons.destroyPagePane === 'function') {
          global.Addons.destroyPagePane(closing.id);
        }
        return goBack();
      }
      if (closing.view === 'reader' && closing.reader && closing.reader.paperId) {
        const pid = Number(closing.reader.paperId);
        if (wasActive) {
          const flushed = await flushBeforeLeavingActiveTab();
          if (!flushed) return false;
        }
        const wentBack = await goBack();
        if (typeof global.evictReaderFrame === 'function') global.evictReaderFrame(pid);
        try {
          global.dispatchEvent(new CustomEvent('paperdana:reader_close', { detail: { paper: { id: pid } } }));
        } catch (_) { }
        return wentBack;
      }
      if (canGoBack()) {
        return goBack();
      }
      return false;
    }

    if (wasActive) {
      const flushed = await flushBeforeLeavingActiveTab();
      if (!flushed) return false;
    }

    if (closing.view === 'settings') {
      if (global.SettingsSidePanel && typeof global.SettingsSidePanel.onLeaveSettings === 'function') {
        global.SettingsSidePanel.onLeaveSettings();
      }
      settingsFormHydrated = false;
    }
    if (closing.view === 'addon_page' && global.Addons && typeof global.Addons.destroyPagePane === 'function') {
      global.Addons.destroyPagePane(closing.id);
    }

    const closingReaderPaperId = (closing.view === 'reader' && closing.reader && closing.reader.paperId)
      ? Number(closing.reader.paperId)
      : null;

    tabs.splice(idx, 1);

    if (closingReaderPaperId) {
      const stillReferenced = tabs.some(t => t.view === 'reader' && t.reader && Number(t.reader.paperId) === closingReaderPaperId);
      if (!stillReferenced && typeof global.evictReaderFrame === 'function') {
        global.evictReaderFrame(closingReaderPaperId);
      }
      if (wasActive) {
        try {
          global.dispatchEvent(new CustomEvent('paperdana:reader_close', { detail: { paper: { id: closingReaderPaperId } } }));
        } catch (_) { }
      }
    }

    if (wasActive) {
      // 이 탭을 열어 준 원래 부모 탭(openerTabId)이 살아 있으면 우선 복귀, 아니면 우측 이웃(없으면 좌측)으로 이동
      const openerTab = closing.openerTabId ? tabs.find(t => t.id === closing.openerTabId) : null;
      const nextIdx = Math.min(idx, tabs.length - 1);
      const nextTab = openerTab || tabs[nextIdx];
      await activateTab(nextTab.id, { skipCapture: true, skipFlush: true, force: true });
    } else {
      renderTabBar();
      schedulePersist();
    }
    return true;
  }

  async function forceCloseReaderTab(tabId) {
    return forceCloseTab(tabId);
  }

  async function closeTab(tabId) {
    const targetId = tabId || activeTabId;
    const closing = tabs.find(t => t.id === targetId);
    if (!closing) return false;

    // PDF 탭은 마지막 탭이더라도 미저장 주석 검사 후 서가로 복귀하도록 허용
    if (closing.view === 'reader' && closing.reader && closing.reader.paperId) {
      const pid = Number(closing.reader.paperId);
      if (typeof global.isReaderPdfSaving === 'function' && global.isReaderPdfSaving(pid)) {
        if (typeof global.showToast === 'function') {
          global.showToast('PDF 주석 저장 중... 완료 시 자동 닫힘', 'info');
        }
        return false;
      }
      if (typeof global.hasUnsavedAnnotationsForPaper === 'function' && global.hasUnsavedAnnotationsForPaper(pid)) {
        if (typeof global.openReaderUnsavedModalFor === 'function') {
          global.openReaderUnsavedModalFor(pid, targetId, () => {
            forceCloseReaderTab(targetId);
          });
          return false;
        }
      }
      return forceCloseTab(targetId);
    }

    if (closing.view === 'addon_page') {
      if (global.Addons && typeof global.Addons.isPageDirty === 'function' && global.Addons.isPageDirty(closing.id)) {
        if (typeof global.openSystemConfirmModal === 'function') {
          const reason = (typeof global.Addons.getPageDirtyReason === 'function' && global.Addons.getPageDirtyReason(closing.id))
            || '저장되지 않은 변경사항이 있습니다. 이 탭을 닫으시겠습니까?';
          global.openSystemConfirmModal({
            title: '탭 닫기',
            subtitle: computeTabTitle(closing),
            body: reason,
            allowHtml: false,
            confirmText: '닫기',
            confirmClass: 'btn-danger',
            onConfirm: () => { forceCloseTab(targetId); },
          });
          return false;
        }
      }
      return forceCloseTab(targetId);
    }

    if (tabs.length <= 1) {
      if (canGoBack()) return goBack();
      return false;
    }

    if (closing.view === 'settings' && typeof global.hasSettingsChanged === 'function' && global.hasSettingsChanged({ includeBackgroundTab: true })) {
      if (typeof global.confirmLeaveSettingsIfDirty === 'function') {
        const proceed = global.confirmLeaveSettingsIfDirty(() => {
          forceCloseTab(targetId);
        });
        if (!proceed) return false;
      }
    }

    return forceCloseTab(targetId);
  }

  async function ensureNonReaderTabForNavigation(spec) {
    const active = getActiveTab();
    if (!active || (active.view !== 'reader' && active.view !== 'addon_page')) return false;
    const s = spec || { view: 'library' };

    if (s.view === 'settings' || s.view === 'addons' || s.view === 'help') {
      await openNewTab(s, { insertAdjacent: true });
      return true;
    }

    const existingLib = tabs.find(t => t.view === 'library');
    if (existingLib) {
      const lib = s.library || {};
      if (lib.activeCollectionId !== undefined) existingLib.library.activeCollectionId = lib.activeCollectionId;
      if (lib.onlyRecentRead !== undefined) existingLib.library.onlyRecentRead = (existingLib.library.activeCollectionId === null && !!lib.onlyRecentRead);
      if (lib.searchQuery !== undefined) existingLib.library.searchQuery = lib.searchQuery;
      if (lib.searchScope !== undefined) existingLib.library.searchScope = lib.searchScope;
      if (Array.isArray(lib.selectedMarkers)) existingLib.library.selectedMarkers = [...lib.selectedMarkers];
      if (lib.markerMode !== undefined) existingLib.library.markerMode = lib.markerMode;
      if (lib.scrollTop !== undefined) existingLib.library.scrollTop = lib.scrollTop;
      existingLib.titleHint = computeTabTitle(existingLib);
      await activateTab(existingLib.id, { force: true });
      return true;
    }

    await openNewTab(s, { insertAdjacent: true });
    return true;
  }

  async function handlePaperDeleted(paperId) {
    const pid = Number(paperId);
    if (!Number.isFinite(pid) || pid <= 0) return;

    const hadReaderTab = tabs.some(t => t.view === 'reader' && t.reader && Number(t.reader.paperId) === pid);
    const matchingIds = tabs
      .filter(t => (t.view === 'reader' && t.reader && Number(t.reader.paperId) === pid)
        || (t.view === 'detail' && t.detail && Number(t.detail.paperId) === pid))
      .map(t => t.id);

    if (typeof global.evictReaderFrame === 'function') {
      global.evictReaderFrame(pid);
    }
    if (hadReaderTab) {
      try {
        global.dispatchEvent(new CustomEvent('paperdana:reader_close', { detail: { paper: { id: pid } } }));
      } catch (_) { }
    }

    if (!matchingIds.length) return;

    const activeWasMatched = matchingIds.includes(activeTabId);
    if (matchingIds.length >= tabs.length) {
      // 모든 탭이 삭제된 논문을 가리키는 경우 첫 탭을 서가로 폴백
      const keep = tabs[0];
      tabs = [keep];
      activeTabId = keep.id;
      keep.view = 'library';
      keep.detail.paperId = null;
      keep.reader.paperId = null;
      keep.history = [makeHistoryEntryFromTab(keep)];
      keep.historyIndex = 0;
      keep.titleHint = computeTabTitle(keep);
      await activateTab(keep.id, { skipCapture: true, skipFlush: true, force: true });
      return;
    }

    const activeIdxBefore = tabs.findIndex(t => t.id === activeTabId);
    tabs = tabs.filter(t => !matchingIds.includes(t.id));
    if (activeWasMatched) {
      const nextIdx = Math.max(0, Math.min(activeIdxBefore, tabs.length - 1));
      await activateTab(tabs[nextIdx].id, { skipCapture: true, skipFlush: true, force: true });
    } else {
      renderTabBar();
      schedulePersist();
    }
  }

  async function handleCollectionDeleted(colId) {
    const cid = Number(colId);
    if (!Number.isFinite(cid) || cid <= 0) return;

    const matchingIds = tabs
      .filter(t => t.view === 'collection' && t.collectionDetail && Number(t.collectionDetail.collectionId) === cid)
      .map(t => t.id);

    // Also clear library tabs pointing to deleted collection
    tabs.forEach((t) => {
      if (t.library && Number(t.library.activeCollectionId) === cid) {
        t.library.activeCollectionId = null;
        t.titleHint = computeTabTitle(t);
      }
    });

    if (!matchingIds.length) {
      renderTabBar();
      schedulePersist();
      return;
    }

    const activeWasMatched = matchingIds.includes(activeTabId);
    if (matchingIds.length >= tabs.length) {
      const keep = tabs[0];
      tabs = [keep];
      activeTabId = keep.id;
      keep.view = 'library';
      keep.library.activeCollectionId = null;
      if (keep.collectionDetail) keep.collectionDetail.collectionId = null;
      keep.history = [makeHistoryEntryFromTab(keep)];
      keep.historyIndex = 0;
      keep.titleHint = computeTabTitle(keep);
      await activateTab(keep.id, { skipCapture: true, skipFlush: true, force: true });
      return;
    }

    const activeIdxBefore = tabs.findIndex(t => t.id === activeTabId);
    tabs = tabs.filter(t => !matchingIds.includes(t.id));
    if (activeWasMatched) {
      const nextIdx = Math.max(0, Math.min(activeIdxBefore, tabs.length - 1));
      await activateTab(tabs[nextIdx].id, { skipCapture: true, skipFlush: true, force: true });
    } else {
      renderTabBar();
      schedulePersist();
    }
  }

  function applyHistoryEntryToTab(tab, entry) {
    if (!tab || !entry) return;
    tab.view = VALID_VIEWS.has(entry.view) ? entry.view : 'library';
    if (tab.view === 'library') {
      tab.library.activeCollectionId = (entry.activeCollectionId === -1 || (entry.activeCollectionId > 0))
        ? Number(entry.activeCollectionId)
        : null;
      tab.library.onlyRecentRead = (tab.library.activeCollectionId === null && !!entry.onlyRecentRead);
      tab.library.searchQuery = entry.searchQuery || '';
      if (entry.searchScope === 'meta' || entry.searchScope === 'all') {
        tab.library.searchScope = entry.searchScope;
      }
      tab.library.selectedMarkers = Array.isArray(entry.selectedMarkers) ? [...entry.selectedMarkers] : [];
      tab.library.markerMode = entry.markerMode === 'or' ? 'or' : 'and';
    } else if (tab.view === 'detail') {
      tab.detail.paperId = entry.paperId || null;
      tab.detail.searchQuery = entry.searchQuery || '';
    } else if (tab.view === 'collection') {
      if (!tab.collectionDetail) tab.collectionDetail = { collectionId: null, scrollTop: 0 };
      tab.collectionDetail.collectionId = entry.collectionId || null;
    } else if (tab.view === 'reader') {
      const prevPaperId = tab.reader.paperId;
      tab.reader.paperId = entry.paperId || null;
      tab.reader.page = entry.page || 1;
      tab.reader.search = entry.search || '';
      if (typeof entry.notesOpen === 'boolean') {
        tab.reader.notesOpen = entry.notesOpen;
      } else if (Number(prevPaperId) !== Number(tab.reader.paperId)) {
        tab.reader.notesOpen = null;
      }
      if (['paper', 'collection', 'annots', 'hits'].includes(entry.notesTab)) {
        tab.reader.notesTab = entry.notesTab;
      }
      if (entry.activeColId !== undefined) {
        tab.reader.activeColId = (Number.isFinite(Number(entry.activeColId)) && Number(entry.activeColId) > 0)
          ? Number(entry.activeColId)
          : null;
      }
      if (Number(prevPaperId) !== Number(tab.reader.paperId)) {
        tab.reader.notesMode = 'preview';
      }
      if ([1, 2, 3].includes(Number(entry.leftSidebarStage))) {
        tab.reader.leftSidebarStage = Number(entry.leftSidebarStage);
      } else if (Number(prevPaperId) !== Number(tab.reader.paperId)) {
        tab.reader.leftSidebarStage = null;
      }
    } else if (tab.view === 'settings') {
      tab.management.settingsTab = entry.settingsTab || 'panelDisplay';
    } else if (tab.view === 'help') {
      tab.management.helpTab = entry.helpTab || 'general';
    } else if (tab.view === 'addon_page') {
      if (!tab.addonPage) tab.addonPage = { addonId: '', params: {}, title: '', meta: '', scrollTop: 0 };
      tab.addonPage.addonId = entry.addonId || '';
      tab.addonPage.params = entry.params ? Object.assign({}, entry.params) : {};
    }
    tab.titleHint = computeTabTitle(tab);
  }

  function canGoBack() {
    const tab = getActiveTab();
    return !!(tab && tab.history && tab.historyIndex > 0);
  }

  function canGoForward() {
    const tab = getActiveTab();
    return !!(tab && tab.history && tab.historyIndex < tab.history.length - 1);
  }

  async function goBack() {
    const tab = getActiveTab();
    if (!tab || !tab.history || tab.historyIndex <= 0) {
      // 다른 탭(예: 논문 상세)에서 새로 열린 탭(예: 애드온 뷰어)이 초기 상태(historyIndex <= 0)에서
      // 뒤로가기를 누른 경우, 현재 탭을 억지로 '전체 글'로 바꾸지 않고 닫아 호출원 탭으로 복귀한다.
      if (tab && tab.view !== 'library' && tabs.length > 1) {
        const hasLiveOpener = !!(tab.openerTabId && tabs.some(t => t.id === tab.openerTabId && t.id !== tab.id));
        if (hasLiveOpener || tab.view === 'addon_page') {
          return closeTab(tab.id);
        }
      }
      // Fallback: if on non-library view with empty history (e.g. restored detail/settings tab), go to library
      if (tab && tab.view !== 'library') {
        if (tab.view === 'addon_page' && global.Addons && typeof global.Addons.isPageDirty === 'function' && global.Addons.isPageDirty(tab.id)) {
          if (typeof global.openSystemConfirmModal === 'function') {
            const reason = (typeof global.Addons.getPageDirtyReason === 'function' && global.Addons.getPageDirtyReason(tab.id))
              || '저장되지 않은 변경사항이 있습니다. 이 화면을 나가시겠습니까?';
            global.openSystemConfirmModal({
              title: '페이지 나가기',
              subtitle: computeTabTitle(tab),
              body: reason,
              allowHtml: false,
              confirmText: '나가기',
              confirmClass: 'btn-danger',
              onConfirm: async () => {
                isApplyingHistory = true;
                try {
                  await flushBeforeLeavingActiveTab();
                  if (global.Addons && typeof global.Addons.destroyPagePane === 'function') {
                    global.Addons.destroyPagePane(tab.id);
                  }
                  tab.view = 'library';
                  tab.history = [makeHistoryEntryFromTab(tab)];
                  tab.historyIndex = 0;
                  await applyTabToWorkspace(tab);
                  tab.titleHint = computeTabTitle(tab);
                  renderTabBar();
                  schedulePersist();
                } finally {
                  isApplyingHistory = false;
                }
              },
            });
            return false;
          }
        }
        isApplyingHistory = true;
        try {
          const flushed = await flushBeforeLeavingActiveTab();
          if (!flushed) return false;
          if (tab.view === 'addon_page' && global.Addons && typeof global.Addons.destroyPagePane === 'function') {
            global.Addons.destroyPagePane(tab.id);
          }
          tab.view = 'library';
          tab.history = [makeHistoryEntryFromTab(tab)];
          tab.historyIndex = 0;
          await applyTabToWorkspace(tab);
          tab.titleHint = computeTabTitle(tab);
          renderTabBar();
          schedulePersist();
        } finally {
          isApplyingHistory = false;
        }
        return true;
      }
      return false;
    }
    if (isApplyingHistory || isSwitchingTab) return false;
    isApplyingHistory = true;
    try {
      const flushed = await flushBeforeLeavingActiveTab();
      if (!flushed) return false;
      tab.historyIndex -= 1;
      applyHistoryEntryToTab(tab, tab.history[tab.historyIndex]);
      await applyTabToWorkspace(tab);
      renderTabBar();
      schedulePersist();
      return true;
    } finally {
      isApplyingHistory = false;
    }
  }

  async function goForward() {
    const tab = getActiveTab();
    if (!tab || !tab.history || tab.historyIndex >= tab.history.length - 1) return false;
    if (isApplyingHistory || isSwitchingTab) return false;
    isApplyingHistory = true;
    try {
      const flushed = await flushBeforeLeavingActiveTab();
      if (!flushed) return false;
      tab.historyIndex += 1;
      applyHistoryEntryToTab(tab, tab.history[tab.historyIndex]);
      await applyTabToWorkspace(tab);
      renderTabBar();
      schedulePersist();
      return true;
    } finally {
      isApplyingHistory = false;
    }
  }

  function armHistorySentinel(hash) {
    if (sentinelArmed) return;
    sentinelArmed = true;
    try {
      const targetHash = hash || window.location.hash || '#library';
      const base = { __pdSentinel: 'base' };
      const guard = { __pdSentinel: 'guard' };
      const tag = (global.PaperdanaCore && typeof global.PaperdanaCore.tagHistoryState === 'function')
        ? global.PaperdanaCore.tagHistoryState
        : (s => s);
      history.replaceState(tag(base), '', targetHash);
      history.pushState(tag(guard), '', targetHash);
    } catch (_) {
      sentinelArmed = false;
    }
  }

  function rearmHistorySentinel() {
    try {
      const targetHash = window.location.hash || '#library';
      const guard = { __pdSentinel: 'guard' };
      const tag = (global.PaperdanaCore && typeof global.PaperdanaCore.tagHistoryState === 'function')
        ? global.PaperdanaCore.tagHistoryState
        : (s => s);
      history.pushState(tag(guard), '', targetHash);
    } catch (_) { }
  }

  function parseInitialHashToSpec(hash) {
    const h = String(hash || '').trim();
    if (!h || h === '#' || h === '#library') return null;
    if (h.startsWith('#settings')) {
      let settingsTab = 'panelDisplay';
      if (h.startsWith('#settings/') && typeof global.getTabIdFromSub === 'function') {
        settingsTab = global.getTabIdFromSub(h.replace('#settings/', '').trim()) || 'panelDisplay';
      }
      return { view: 'settings', management: { settingsTab } };
    }
    if (h === '#addons') return { view: 'addons' };
    if (h.startsWith('#addon-')) {
      let aid = '';
      try {
        aid = decodeURIComponent(h.replace('#addon-', '').trim());
      } catch (_) {
        aid = '';
      }
      if (aid) return { view: 'addon_page', addonPage: { addonId: aid } };
    }
    if (h.startsWith('#help')) {
      const sub = h.startsWith('#help/') ? h.replace('#help/', '').trim() : 'general';
      return { view: 'help', management: { helpTab: sub || 'general' } };
    }
    if (h.startsWith('#paper-')) {
      const pid = parseInt(h.replace('#paper-', ''), 10);
      if (!isNaN(pid) && pid > 0) return { view: 'detail', detail: { paperId: pid } };
    }
    if (h.startsWith('#reader-')) {
      const pid = parseInt(h.replace('#reader-', ''), 10);
      if (!isNaN(pid) && pid > 0) return { view: 'reader', reader: { paperId: pid, page: 1 } };
    }
    if (h === '#library/uncategorized' || h === '#uncategorized') {
      return { view: 'library', library: { activeCollectionId: -1 } };
    }
    if (h.startsWith('#collection-detail-')) {
      const colId = parseInt(h.replace('#collection-detail-', ''), 10);
      if (!isNaN(colId) && colId > 0) {
        return { view: 'collection', collectionDetail: { collectionId: colId } };
      }
    }
    if (h.startsWith('#collection-')) {
      const colId = parseInt(h.replace('#collection-', ''), 10);
      if (!isNaN(colId) && colId > 0) {
        return { view: 'library', library: { activeCollectionId: colId } };
      }
    }
    return null;
  }

  async function hydrateForLibrary(libId, opts) {
    const o = opts || {};
    const cleanId = String(libId || getActiveLibraryIdSafe() || '').trim();
    if (global.Addons && typeof global.Addons.destroyAllPagePanes === 'function') {
      global.Addons.destroyAllPagePanes();
    }
    hydratedLibId = cleanId;
    settingsFormHydrated = false;
    collectionsReconciled = false;

    let restored = null;
    const key = getStorageKey(cleanId);
    if (key) {
      try {
        const raw = localStorage.getItem(key);
        if (raw) {
          const parsed = JSON.parse(raw);
          if (parsed && Array.isArray(parsed.tabs) && parsed.tabs.length > 0) {
            restored = parsed;
          }
        }
      } catch (_) {
        restored = null;
      }
    }

    if (restored) {
      tabs = restored.tabs.slice(0, MAX_TABS_SOFT).map(t => createTabRecord(t));
      const matched = tabs.find(t => t.id === restored.activeTabId);
      activeTabId = matched ? matched.id : tabs[0].id;
    } else {
      const def = createTabRecord();
      tabs = [def];
      activeTabId = def.id;
    }

    // Apply explicit URL hash if present on boot
    const hashSpec = parseInitialHashToSpec(o.initialHash);
    if (hashSpec) {
      if (hashSpec.view === 'settings' || hashSpec.view === 'addons' || hashSpec.view === 'help') {
        const existing = tabs.find(t => t.view === hashSpec.view);
        if (existing) {
          activeTabId = existing.id;
          if (hashSpec.management) Object.assign(existing.management, hashSpec.management);
        } else {
          const newTab = createTabRecord(hashSpec);
          tabs.push(newTab);
          activeTabId = newTab.id;
        }
      } else {
        const active = getActiveTab();
        Object.assign(active, createTabRecord({ ...hashSpec, id: active.id }));
      }
    }

    renderTabBar();
    const active = getActiveTab();
    isSwitchingTab = true;
    try {
      await applyTabToWorkspace(active);
      active.titleHint = computeTabTitle(active);
    } finally {
      isSwitchingTab = false;
    }
    renderTabBar();
    armHistorySentinel(window.location.hash || '#library');
    schedulePersist();
  }

  function reconcileCollections() {
    if (collectionsReconciled) return;
    if (!global.state || !Array.isArray(global.state.collections)) return;
    collectionsReconciled = true;

    const validIds = new Set(global.state.collections.map(c => Number(c.id)));
    let changed = false;
    let activeChanged = false;

    tabs.forEach(tab => {
      const cid = tab.library && tab.library.activeCollectionId;
      if (cid !== null && cid !== -1 && !validIds.has(Number(cid))) {
        tab.library.activeCollectionId = null;
        tab.titleHint = computeTabTitle(tab);
        changed = true;
        if (tab.id === activeTabId && tab.view === 'library') {
          activeChanged = true;
        }
      } else if (tab.view === 'collection' && tab.collectionDetail && tab.collectionDetail.collectionId && !validIds.has(Number(tab.collectionDetail.collectionId))) {
        tab.view = 'library';
        tab.collectionDetail.collectionId = null;
        tab.library.activeCollectionId = null;
        tab.titleHint = computeTabTitle(tab);
        changed = true;
        if (tab.id === activeTabId) {
          activeChanged = true;
        }
      } else {
        const nextTitle = computeTabTitle(tab);
        if (nextTitle !== tab.titleHint) {
          tab.titleHint = nextTitle;
          changed = true;
        }
      }
    });

    if (activeChanged) {
      global.state.activeCollectionId = null;
      syncSectionHeaderForCollection(null);
      if (typeof global.loadPapers === 'function') global.loadPapers(false);
    } else {
      const activeTab = getActiveTab();
      if (activeTab && activeTab.view === 'library' && activeTab.library && activeTab.library.activeCollectionId > 0) {
        syncSectionHeaderForCollection(activeTab.library.activeCollectionId);
      }
    }
    const hasCollectionTab = tabs.some(t => t.library && t.library.activeCollectionId > 0);
    if (changed) {
      renderTabBar();
      schedulePersist();
    } else if (hasCollectionTab) {
      renderTabBar();
    }
  }

  function refreshTitles() {
    let changed = false;
    tabs.forEach(tab => {
      const next = computeTabTitle(tab);
      if (next && next !== tab.titleHint) {
        tab.titleHint = next;
        changed = true;
      }
    });
    if (changed) renderTabBar();
  }

  function syncActiveTabSearchQuery() {
    if (isSwitchingTab || isApplyingHistory) return;
    const tab = getActiveTab();
    if (!tab || !global.state) return;
    const q = typeof global.state.searchQuery === 'string' ? global.state.searchQuery : '';
    if (tab.view === 'library' && tab.library) {
      if (tab.library.searchQuery === q) return;
      tab.library.searchQuery = q;
      tab.titleHint = computeTabTitle(tab);
      const cur = tab.history && tab.history[tab.historyIndex];
      if (cur && cur.view === 'library') {
        cur.searchQuery = q;
      }
      renderTabBar();
      schedulePersist();
    } else if (tab.view === 'detail' && tab.detail) {
      if (tab.detail.searchQuery === q) return;
      tab.detail.searchQuery = q;
      schedulePersist();
    }
  }

  function scrollActiveTabIntoView() {
    const strip = document.getElementById('workspaceTabsScroll');
    if (!strip) return;
    const el = strip.querySelector(`.workspace-tab.is-active`);
    if (el && typeof el.scrollIntoView === 'function') {
      try {
        el.scrollIntoView({ inline: 'nearest', block: 'nearest' });
      } catch (_) { }
    }
  }

  function escapeHtml(str) {
    return String(str || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function updateTabTitleOverflowMasks() {
    const strip = document.getElementById('workspaceTabsScroll');
    if (!strip) return;
    if (getTabBarLabelMode() === 'icon') return;
    strip.querySelectorAll('.workspace-tab-title-main').forEach(el => {
      el.classList.toggle('is-overflowing', el.scrollWidth > el.clientWidth + 1);
    });
  }

  function renderTabBar() {
    const bar = document.getElementById('workspaceTabBar');
    const strip = document.getElementById('workspaceTabsScroll');
    if (!bar || !strip) return;

    if (!tabs.length) {
      const def = createTabRecord();
      tabs = [def];
      activeTabId = def.id;
    }

    bar.classList.toggle('is-single-tab', tabs.length <= 1);
    const labelMode = getTabBarLabelMode();
    const iconFn = typeof global.lucideIcon === 'function' ? global.lucideIcon : (() => '');

    strip.innerHTML = tabs.map(tab => {
      const isActive = tab.id === activeTabId;
      const title = computeTabTitle(tab);
      tab.titleHint = title;
      const meta = computeTabMetaInfo(tab);
      const metaSuffix = meta ? meta.text : '';
      const iconName = getTabIconName(tab);
      const tabIconMarkup = (tab.view === 'addon_page' && tab.addonPage && tab.addonPage.addonId
        && global.Addons && typeof global.Addons.tabIconHtml === 'function')
        ? global.Addons.tabIconHtml(tab.addonPage.addonId, 13)
        : iconFn(iconName, 'width="13" height="13"');
      const dirty = isTabDirty(tab);
      const busy = !dirty && tab.view === 'addon_page' && global.Addons
        && typeof global.Addons.isPageBusy === 'function' && global.Addons.isPageBusy(tab.id);
      const ariaTitle = metaSuffix ? `${title} ${metaSuffix}` : title;

      let displayTitle = title;
      let metaHtml = '';
      if (labelMode === 'compact' && (tab.view === 'detail' || tab.view === 'reader')) {
        const compactLabel = computeCompactPaperLabel(tab);
        displayTitle = compactLabel || title;
        metaHtml = '';
      } else if (meta) {
        metaHtml = meta.kind === 'search'
          ? `<span class="workspace-tab-title-meta is-search-meta"><span class="workspace-tab-search-q">${escapeHtml(meta.rawQuery)}</span></span>`
          : `<span class="workspace-tab-title-meta${meta.kind === 'paper' ? ' is-paper-meta' : ''}">${escapeHtml(meta.text)}</span>`;
      }

      const tooltipAttrs = labelMode === 'icon'
        ? ` data-tooltip="${escapeHtml(ariaTitle)}" data-tooltip-pos="top"`
        : '';

      return `
        <div class="workspace-tab${isActive ? ' is-active' : ''}"
             role="tab"
             tabindex="${isActive ? '0' : '-1'}"
             aria-selected="${isActive ? 'true' : 'false'}"
             data-tab-id="${escapeHtml(tab.id)}"${tooltipAttrs}>
          <span class="workspace-tab-bg-texture" aria-hidden="true"></span>
          <span class="workspace-tab-icon" aria-hidden="true">${tabIconMarkup}</span>
          <span class="workspace-tab-title">
            <span class="workspace-tab-title-main">${escapeHtml(displayTitle)}</span>
            ${metaHtml}
          </span>
          ${dirty ? '<span class="workspace-tab-dirty-dot" aria-label="저장되지 않은 변경사항"></span>' : (busy ? '<span class="workspace-tab-busy-dot" aria-label="작업 진행 중"></span>' : '')}
          <button type="button" class="btn-workspace-tab-close" data-close-tab-id="${escapeHtml(tab.id)}" aria-label="${escapeHtml(ariaTitle)} 탭 닫기">
            ${iconFn('x', 'width="12" height="12"')}
          </button>
        </div>
      `;
    }).join('');
    updateTabTitleOverflowMasks();
    if (tabs.some(t => t.view === 'addon_page') && global.Addons && typeof global.Addons.applyThemeIcons === 'function') {
      global.Addons.applyThemeIcons();
    }
  }

  async function openAddonPage(addonId, params, opts) {
    const aid = String(addonId || '').trim();
    if (!aid) return null;
    const o = opts || {};
    const singleton = o.singleton !== false;
    return openNewTab(
      { view: 'addon_page', addonPage: { addonId: aid, params: (params && typeof params === 'object') ? Object.assign({}, params) : {} } },
      { activate: o.activate !== false, insertAdjacent: true, singleton }
    );
  }

  async function closeAddonPages(addonId) {
    const aid = String(addonId || '').trim();
    if (!aid) return;
    const targets = tabs.filter(t => t.view === 'addon_page' && t.addonPage && t.addonPage.addonId === aid).map(t => t.id);
    for (const tid of targets) {
      await forceCloseTab(tid);
    }
  }

  function updateAddonPageTab(tabId, patch) {
    const tab = tabs.find(t => t.id === tabId && t.view === 'addon_page');
    if (!tab || !patch) return;
    if (!tab.addonPage) tab.addonPage = { addonId: '', params: {}, title: '', meta: '', scrollTop: 0 };
    if (typeof patch.title === 'string') {
      tab.addonPage.title = patch.title;
      tab.titleHint = patch.title || computeTabTitle(tab);
    }
    if (typeof patch.meta === 'string') {
      tab.addonPage.meta = patch.meta;
    }
    renderTabBar();
    schedulePersist();
  }

  function switchRelativeTab(delta) {
    if (tabs.length <= 1) return;
    const idx = tabs.findIndex(t => t.id === activeTabId);
    if (idx < 0) return;
    const nextIdx = (idx + delta + tabs.length) % tabs.length;
    activateTab(tabs[nextIdx].id);
  }

  function isAnyBlockingModalOpen() {
    const modals = document.querySelectorAll('.modal-backdrop.active');
    for (const m of modals) {
      if (m.style.display !== 'none') return true;
    }
    return false;
  }

  function canSwitchTabs() {
    return tabs.length > 1 && !isAnyBlockingModalOpen();
  }

  let altWheelAccum = 0;
  let altWheelLastEventTs = 0;
  let altWheelLastSwitchTs = 0;
  let altWheelTriggered = false;

  function handleAltWheel(deltaY, deltaMode = 0) {
    if (!canSwitchTabs() || isSwitchingTab) return false;
    const raw = Number(deltaY);
    if (!Number.isFinite(raw) || raw === 0) return false;
    const scale = deltaMode === 1 ? 33 : (deltaMode === 2 ? 120 : 1);
    const dy = raw * scale;
    const now = performance.now();
    if (now - altWheelLastEventTs > 220) {
      altWheelAccum = 0;
    }
    altWheelLastEventTs = now;
    if (now - altWheelLastSwitchTs < 120) {
      return false;
    }
    altWheelAccum += dy;
    if (Math.abs(altWheelAccum) >= 40) {
      const dir = altWheelAccum > 0 ? 1 : -1;
      altWheelAccum = 0;
      altWheelLastSwitchTs = now;
      altWheelTriggered = true;
      switchRelativeTab(dir);
      return true;
    }
    return false;
  }

  function handleKeydown(e) {
    if (!e || !e.altKey || e.ctrlKey || e.metaKey) return false;
    if (isAnyBlockingModalOpen()) return false;

    const activeEl = (e.target && e.target.ownerDocument && e.target.ownerDocument.activeElement) || document.activeElement;
    const tag = (activeEl && activeEl.tagName || '').toLowerCase();
    const isEditing = tag === 'input' || tag === 'textarea' || tag === 'select' || (activeEl && activeEl.isContentEditable);
    if (isEditing) return false;

    const code = e.code || '';
    const key = (e.key || '').toLowerCase();

    if (!e.shiftKey && (code === 'KeyT' || key === 't')) {
      e.preventDefault();
      openNewTab({ view: 'library' });
      return true;
    }
    if (!e.shiftKey && (code === 'KeyW' || key === 'w')) {
      e.preventDefault();
      closeTab(activeTabId);
      return true;
    }
    if (!e.shiftKey && (code === 'BracketLeft' || key === '[')) {
      e.preventDefault();
      switchRelativeTab(-1);
      return true;
    }
    if (!e.shiftKey && (code === 'BracketRight' || key === ']')) {
      e.preventDefault();
      switchRelativeTab(1);
      return true;
    }
    if (e.shiftKey && (code === 'BracketLeft' || key === '{' || key === '[')) {
      e.preventDefault();
      goBack();
      return true;
    }
    if (e.shiftKey && (code === 'BracketRight' || key === '}' || key === ']')) {
      e.preventDefault();
      goForward();
      return true;
    }
    if (!e.shiftKey && /^Digit[1-9]$/.test(code)) {
      const n = parseInt(code.replace('Digit', ''), 10);
      if (n >= 1 && n <= tabs.length) {
        e.preventDefault();
        activateTab(tabs[n - 1].id);
        return true;
      }
    }
    return false;
  }

  let tabCtxTargetId = null;
  let tabCtxMode = null; // 'tab' | 'empty'

  function closeTabContextMenu() {
    const menu = document.getElementById('workspaceTabContextMenu');
    if (global.ContextMenu && typeof global.ContextMenu.close === 'function') {
      global.ContextMenu.close(menu);
    } else if (menu) {
      menu.hidden = true;
    }
    tabCtxTargetId = null;
    tabCtxMode = null;
  }

  async function resetAllTabsToLibrary() {
    const targets = tabs.map(t => t.id);
    let skippedDirty = 0;
    for (const tid of targets) {
      const t = tabs.find(x => x.id === tid);
      if (!t) continue;
      if (isTabDirty(t)) {
        skippedDirty += 1;
        continue;
      }
      if (tabs.length > 1) {
        await forceCloseTab(tid);
      }
    }
    if (skippedDirty > 0) {
      if (typeof global.showToast === 'function') {
        global.showToast(`저장되지 않은 변경사항이 있는 탭 ${skippedDirty}개는 유지했습니다.`, 'info', 2600);
      }
      return;
    }
    // 남은 1개 탭이 clean이면 전체 글(library)로 초기화
    const sole = tabs[0];
    if (sole && !isTabDirty(sole)) {
      if (sole.view === 'reader' && sole.reader && sole.reader.paperId && typeof global.evictReaderFrame === 'function') {
        global.evictReaderFrame(sole.reader.paperId);
      }
      const fresh = createTabRecord({ id: sole.id, view: 'library' });
      tabs = [fresh];
      activeTabId = fresh.id;
      await activateTab(fresh.id, { skipCapture: true, skipFlush: true, force: true });
    }
  }

  function reorderTab(sourceTabId, targetTabId, insertAfter) {
    if (!sourceTabId || !targetTabId || sourceTabId === targetTabId) return false;
    const fromIdx = tabs.findIndex(t => t.id === sourceTabId);
    const toIdxOrig = tabs.findIndex(t => t.id === targetTabId);
    if (fromIdx < 0 || toIdxOrig < 0) return false;

    const [moved] = tabs.splice(fromIdx, 1);
    let insertIdx = tabs.findIndex(t => t.id === targetTabId);
    if (insertIdx < 0) {
      tabs.push(moved);
    } else {
      if (insertAfter) insertIdx += 1;
      tabs.splice(insertIdx, 0, moved);
    }
    renderTabBar();
    schedulePersist();
    return true;
  }

  async function closeOtherTabs(keepTabId) {
    const keep = tabs.find(t => t.id === keepTabId);
    if (!keep) return;
    const targets = tabs.filter(t => t.id !== keepTabId).map(t => t.id);
    if (!targets.length) return;

    // FE-17: 대상 탭을 먼저 활성화해 루프 중 불필요한 중간 탭 연쇄 활성화를 방지
    if (activeTabId !== keepTabId) {
      const switched = await activateTab(keepTabId);
      if (!switched) return;
    }

    let skippedDirty = 0;
    for (const tid of targets) {
      const t = tabs.find(x => x.id === tid);
      if (!t) continue;
      if (isTabDirty(t)) {
        skippedDirty += 1;
        continue;
      }
      await forceCloseTab(tid);
    }
    if (activeTabId !== keepTabId && tabs.some(t => t.id === keepTabId)) {
      await activateTab(keepTabId, { force: true });
    }
    if (skippedDirty > 0 && typeof global.showToast === 'function') {
      global.showToast(`저장되지 않은 변경사항이 있는 탭 ${skippedDirty}개는 유지했습니다.`, 'info', 2600);
    }
  }

  async function closeTabsToRight(tabId) {
    const idx = tabs.findIndex(t => t.id === tabId);
    if (idx < 0 || idx >= tabs.length - 1) return;
    const targets = tabs.slice(idx + 1).map(t => t.id);

    let skippedDirty = 0;
    for (const tid of targets) {
      const t = tabs.find(x => x.id === tid);
      if (!t) continue;
      if (isTabDirty(t)) {
        skippedDirty += 1;
        continue;
      }
      await forceCloseTab(tid);
    }
    if (skippedDirty > 0 && typeof global.showToast === 'function') {
      global.showToast(`저장되지 않은 변경사항이 있는 탭 ${skippedDirty}개는 유지했습니다.`, 'info', 2600);
    }
  }

  function _positionContextMenu(menu, clientX, clientY, mode, targetId) {
    if (global.ContextMenu && typeof global.ContextMenu.open === 'function') {
      const opened = global.ContextMenu.open(menu, {
        x: clientX,
        y: clientY,
        placement: 'above-cursor',
        onClose: () => {
          tabCtxTargetId = null;
          tabCtxMode = null;
        },
      });
      if (opened) {
        tabCtxMode = mode;
        tabCtxTargetId = targetId;
      }
      return;
    }
    tabCtxMode = mode;
    tabCtxTargetId = targetId;
    menu.hidden = false;
    menu.style.left = '0px';
    menu.style.top = '0px';
    const rect = menu.getBoundingClientRect();
    const maxLeft = Math.max(8, window.innerWidth - rect.width - 8);
    const left = Math.max(8, Math.min(clientX, maxLeft));
    // 하단 탭 바에서 위로 펼쳐지도록 배치
    const top = Math.max(8, Math.min(clientY - rect.height - 6, window.innerHeight - rect.height - 8));
    menu.style.left = `${Math.round(left)}px`;
    menu.style.top = `${Math.round(top)}px`;
  }

  function openTabContextMenu(tabId, clientX, clientY) {
    const menu = document.getElementById('workspaceTabContextMenu');
    const tab = tabs.find(t => t.id === tabId);
    if (!menu || !tab) return;

    const titleEl = document.getElementById('tabCtxTitle');
    if (titleEl) titleEl.textContent = computeTabTitle(tab);

    const tabSec = document.getElementById('tabCtxTabSection');
    const emptySec = document.getElementById('tabCtxEmptySection');
    if (tabSec) tabSec.hidden = false;
    if (emptySec) emptySec.hidden = true;

    const pdfSec = document.getElementById('tabCtxPdfSection');
    const isPdfTab = (tab.view === 'reader' && tab.reader && tab.reader.paperId);
    if (pdfSec) pdfSec.hidden = !isPdfTab;

    const idx = tabs.findIndex(t => t.id === tab.id);
    const closeBtn = document.getElementById('tabCtxCloseBtn');
    const closeOthersBtn = document.getElementById('tabCtxCloseOthersBtn');
    const closeRightBtn = document.getElementById('tabCtxCloseRightBtn');
    if (closeBtn) closeBtn.disabled = (tabs.length <= 1 && !isPdfTab && !canGoBack());
    if (closeOthersBtn) closeOthersBtn.disabled = (tabs.length <= 1);
    if (closeRightBtn) closeRightBtn.disabled = (idx < 0 || idx >= tabs.length - 1);

    syncTabLabelModeMenuUI(menu);
    _positionContextMenu(menu, clientX, clientY, 'tab', tab.id);
  }

  function openEmptyBarContextMenu(clientX, clientY) {
    const menu = document.getElementById('workspaceTabContextMenu');
    if (!menu) return;

    const titleEl = document.getElementById('tabCtxTitle');
    if (titleEl) titleEl.textContent = '하단 탭 바';

    const tabSec = document.getElementById('tabCtxTabSection');
    const emptySec = document.getElementById('tabCtxEmptySection');
    if (tabSec) tabSec.hidden = true;
    if (emptySec) emptySec.hidden = false;

    const resetBtn = document.getElementById('tabCtxResetAllBtn');
    const isAlreadyDefaultSingle = (tabs.length === 1 && tabs[0].view === 'library'
      && tabs[0].library.activeCollectionId === null && !tabs[0].library.searchQuery
      && (!tabs[0].library.selectedMarkers || tabs[0].library.selectedMarkers.length === 0));
    if (resetBtn) resetBtn.disabled = isAlreadyDefaultSingle;

    syncTabLabelModeMenuUI(menu);
    _positionContextMenu(menu, clientX, clientY, 'empty', null);
  }

  function normalizeTabBarLabelMode(mode) {
    return (mode === 'compact' || mode === 'icon') ? mode : 'full';
  }

  function getTabBarLabelMode() {
    const attr = document.documentElement.getAttribute('data-tabbar-label-mode');
    if (attr === 'compact' || attr === 'icon') return attr;
    try {
      return normalizeTabBarLabelMode(localStorage.getItem(TABBAR_LABEL_MODE_KEY));
    } catch (_) {
      return 'full';
    }
  }

  function syncTabLabelModeMenuUI(menuEl) {
    const menu = menuEl || document.getElementById('workspaceTabContextMenu');
    if (!menu) return;
    const mode = getTabBarLabelMode();
    menu.querySelectorAll('[data-tab-label-mode]').forEach(btn => {
      const isMatch = btn.getAttribute('data-tab-label-mode') === mode;
      btn.classList.toggle('is-active', isMatch);
      btn.setAttribute('aria-checked', isMatch ? 'true' : 'false');
    });
  }

  function setTabBarLabelMode(mode, persist = true) {
    const normalized = normalizeTabBarLabelMode(mode);
    if (normalized === 'full') {
      document.documentElement.removeAttribute('data-tabbar-label-mode');
    } else {
      document.documentElement.setAttribute('data-tabbar-label-mode', normalized);
    }
    if (persist) {
      try {
        if (normalized === 'full') {
          localStorage.removeItem(TABBAR_LABEL_MODE_KEY);
        } else {
          localStorage.setItem(TABBAR_LABEL_MODE_KEY, normalized);
        }
      } catch (_) { }
    }
    const seg = document.getElementById('settingTabBarLabelModeSegment');
    if (seg) {
      seg.querySelectorAll('.btn-segment').forEach(btn => {
        btn.classList.toggle('active', btn.dataset.tabbarLabelMode === normalized);
      });
    }
    syncTabLabelModeMenuUI();
    const tip = document.querySelector('.pd-tooltip');
    if (tip) tip.classList.remove('active');
    renderTabBar();
  }

  function isTabBarHidden() {
    if (document.documentElement.getAttribute('data-tabbar-hidden') === 'on') return true;
    try {
      return localStorage.getItem(TABBAR_HIDDEN_KEY) === 'true';
    } catch (_) {
      return false;
    }
  }

  function setTabBarHidden(hidden, persist = true) {
    const shouldHide = !!hidden;
    if (shouldHide) {
      document.documentElement.setAttribute('data-tabbar-hidden', 'on');
    } else {
      document.documentElement.removeAttribute('data-tabbar-hidden');
    }
    if (persist) {
      try {
        if (shouldHide) {
          localStorage.setItem(TABBAR_HIDDEN_KEY, 'true');
        } else {
          localStorage.removeItem(TABBAR_HIDDEN_KEY);
        }
      } catch (_) { }
    }
    const restoreFab = document.getElementById('tabbarRestoreFAB');
    if (restoreFab) {
      restoreFab.hidden = !shouldHide;
    }
    const seg = document.getElementById('settingTabBarStateSegment');
    if (seg) {
      const targetVal = shouldHide ? 'hidden' : 'visible';
      seg.querySelectorAll('.btn-segment').forEach(btn => {
        btn.classList.toggle('active', btn.dataset.tabbarState === targetVal);
      });
    }
    if (typeof global.syncSidebarEdgeFABVisibility === 'function') {
      global.syncSidebarEdgeFABVisibility();
    }
    if (typeof global.notifyPdfViewerResize === 'function') {
      requestAnimationFrame(() => global.notifyPdfViewerResize());
    }
  }

  function bindTabBarUI() {
    if (uiBound) return;
    uiBound = true;

    const bar = document.getElementById('workspaceTabBar');
    const strip = document.getElementById('workspaceTabsScroll');
    const addBtn = document.getElementById('btnWorkspaceTabAdd');
    const hideBtn = document.getElementById('btnWorkspaceTabBarHide');
    const restoreBtn = document.getElementById('btnTabBarRestore');
    const tabMenu = document.getElementById('workspaceTabContextMenu');

    // 저장된 하단 탭 바 숨김 상태 및 표기 방식 반영 (복원 FAB·설정 토글 동기화 포함)
    let initialHidden = false;
    let initialLabelMode = 'full';
    try {
      initialHidden = (localStorage.getItem(TABBAR_HIDDEN_KEY) === 'true');
      initialLabelMode = normalizeTabBarLabelMode(localStorage.getItem(TABBAR_LABEL_MODE_KEY));
    } catch (_) { }
    setTabBarHidden(initialHidden, false);
    setTabBarLabelMode(initialLabelMode, false);

    if (strip && typeof ResizeObserver === 'function') {
      const tabTitleOverflowObserver = new ResizeObserver(() => {
        updateTabTitleOverflowMasks();
      });
      tabTitleOverflowObserver.observe(strip);
    }
    if (document.fonts && document.fonts.ready && typeof document.fonts.ready.then === 'function') {
      document.fonts.ready.then(updateTabTitleOverflowMasks).catch(() => {});
    }

    if (hideBtn) {
      hideBtn.addEventListener('click', () => {
        closeTabContextMenu();
        setTabBarHidden(true, true);
      });
    }
    if (restoreBtn) {
      restoreBtn.addEventListener('click', () => {
        setTabBarHidden(false, true);
      });
    }

    // Pointer-based drag reordering state
    let dragState = null;
    let suppressNextTabClick = false;

    const getDropIndicator = () => {
      if (!strip) return null;
      let ind = strip.querySelector('.workspace-tab-drop-indicator');
      if (!ind) {
        ind = document.createElement('div');
        ind.className = 'workspace-tab-drop-indicator';
        ind.hidden = true;
        strip.appendChild(ind);
      }
      return ind;
    };

    const clearDropMarkers = () => {
      if (!strip) return;
      strip.querySelectorAll('.workspace-tab.is-dragging').forEach(el => {
        el.classList.remove('is-dragging');
      });
      const ind = strip.querySelector('.workspace-tab-drop-indicator');
      if (ind) ind.hidden = true;
    };

    const onDragMove = (e) => {
      if (!dragState || !strip) return;
      if (!dragState.started) {
        if (Math.abs(e.clientX - dragState.startX) < 6) return;
        dragState.started = true;
        closeTabContextMenu();
        const srcEl = strip.querySelector(`.workspace-tab[data-tab-id="${CSS.escape(dragState.sourceId)}"]`);
        if (srcEl) srcEl.classList.add('is-dragging');
      }
      const ind = getDropIndicator();
      const tabEls = Array.from(strip.querySelectorAll('.workspace-tab'));
      let targetEl = null;
      let after = false;
      for (const el of tabEls) {
        const r = el.getBoundingClientRect();
        if (e.clientX >= r.left && e.clientX <= r.right) {
          targetEl = el;
          after = (e.clientX > r.left + r.width / 2);
          break;
        }
      }
      if (!targetEl && tabEls.length > 0) {
        const firstR = tabEls[0].getBoundingClientRect();
        const lastR = tabEls[tabEls.length - 1].getBoundingClientRect();
        if (e.clientX < firstR.left) {
          targetEl = tabEls[0];
          after = false;
        } else if (e.clientX > lastR.right) {
          targetEl = tabEls[tabEls.length - 1];
          after = true;
        }
      }
      if (targetEl) {
        const tid = targetEl.getAttribute('data-tab-id');
        if (tid && tid !== dragState.sourceId) {
          dragState.targetId = tid;
          dragState.insertAfter = after;
          if (ind) {
            const x = after
              ? (targetEl.offsetLeft + targetEl.offsetWidth + 1)
              : Math.max(2, targetEl.offsetLeft - 1);
            ind.style.left = `${Math.round(x)}px`;
            ind.hidden = false;
          }
        } else {
          dragState.targetId = null;
          if (ind) ind.hidden = true;
        }
      } else if (ind) {
        ind.hidden = true;
      }
    };

    const onDragEnd = () => {
      if (!dragState) return;
      const ds = dragState;
      dragState = null;
      window.removeEventListener('pointermove', onDragMove);
      window.removeEventListener('pointerup', onDragEnd);
      window.removeEventListener('pointercancel', onDragEnd);
      window.removeEventListener('blur', onDragEnd);
      clearDropMarkers();
      if (ds.started) {
        suppressNextTabClick = true;
        setTimeout(() => { suppressNextTabClick = false; }, 0);
        if (ds.targetId && ds.targetId !== ds.sourceId) {
          reorderTab(ds.sourceId, ds.targetId, ds.insertAfter);
        }
      }
    };

    if (strip) {
      strip.addEventListener('pointerdown', (e) => {
        if (e.button !== 0 || tabs.length <= 1) return;
        if (e.target.closest('.btn-workspace-tab-close')) return;
        const tabEl = e.target.closest('.workspace-tab');
        if (!tabEl) return;
        const tid = tabEl.getAttribute('data-tab-id');
        if (!tid) return;
        dragState = { sourceId: tid, startX: e.clientX, started: false, targetId: null, insertAfter: false };
        window.addEventListener('pointermove', onDragMove);
        window.addEventListener('pointerup', onDragEnd);
        window.addEventListener('pointercancel', onDragEnd);
        window.addEventListener('blur', onDragEnd);
      });

      strip.addEventListener('click', (e) => {
        if (suppressNextTabClick) {
          suppressNextTabClick = false;
          return;
        }
        closeTabContextMenu();
        const closeBtn = e.target.closest('.btn-workspace-tab-close');
        if (closeBtn) {
          e.stopPropagation();
          const cid = closeBtn.getAttribute('data-close-tab-id');
          if (cid) closeTab(cid);
          return;
        }
        const tabEl = e.target.closest('.workspace-tab');
        if (tabEl) {
          const tid = tabEl.getAttribute('data-tab-id');
          if (tid) activateTab(tid);
        }
      });

      // Middle-click on tab closes it
      strip.addEventListener('auxclick', (e) => {
        if (e.button !== 1) return;
        const tabEl = e.target.closest('.workspace-tab');
        if (!tabEl) return;
        e.preventDefault();
        closeTabContextMenu();
        const tid = tabEl.getAttribute('data-tab-id');
        if (tid) closeTab(tid);
      });

      // Horizontal mouse-wheel scroll on tab strip
      strip.addEventListener('wheel', (e) => {
        if (e.altKey) return;
        if (Math.abs(e.deltaY) > Math.abs(e.deltaX) && strip.scrollWidth > strip.clientWidth) {
          e.preventDefault();
          strip.scrollLeft += e.deltaY;
        }
      }, { passive: false });
    }

    // Global Alt + Mouse Wheel tab switching (wheel up = previous tab, wheel down = next tab)
    window.addEventListener('wheel', (e) => {
      if (!e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
      if (!canSwitchTabs()) return;
      if (Math.abs(e.deltaY) < Math.abs(e.deltaX)) return;
      e.preventDefault();
      altWheelTriggered = true;
      handleAltWheel(e.deltaY, e.deltaMode);
    }, { passive: false, capture: true });

    window.addEventListener('keyup', (e) => {
      if (e.key === 'Alt' && altWheelTriggered) {
        altWheelTriggered = false;
        e.preventDefault();
      }
    }, true);

    window.addEventListener('blur', () => {
      altWheelTriggered = false;
      altWheelAccum = 0;
    });

    // Right-click on any tab OR empty tab bar space (+ button & trailing bar area)
    if (bar) {
      bar.addEventListener('contextmenu', (e) => {
        e.preventDefault();
        e.stopPropagation();
        if (e.target.closest('.btn-workspace-sidebar-toggle')) {
          closeTabContextMenu();
          return;
        }
        const tabEl = e.target.closest('.workspace-tab');
        if (tabEl) {
          const tid = tabEl.getAttribute('data-tab-id');
          if (tid) {
            openTabContextMenu(tid, e.clientX, e.clientY);
            return;
          }
        }
        openEmptyBarContextMenu(e.clientX, e.clientY);
      });
    }

    if (tabMenu) {
      tabMenu.addEventListener('click', (e) => {
        const item = e.target.closest('[data-tab-action]');
        if (!item || item.disabled) return;
        const action = item.getAttribute('data-tab-action');
        const targetId = tabCtxTargetId;
        const mode = tabCtxMode;
        const tab = targetId ? tabs.find(t => t.id === targetId) : null;
        closeTabContextMenu();

        if (action === 'set-label-mode') {
          const nextMode = item.getAttribute('data-tab-label-mode');
          if (nextMode) setTabBarLabelMode(nextMode, true);
          return;
        }
        if (action === 'new-tab') {
          openNewTab({ view: 'library' });
          return;
        }
        if (action === 'reset-all-tabs') {
          resetAllTabsToLibrary();
          return;
        }
        if (mode !== 'tab' || !tab) return;

        if (action === 'close-tab') {
          closeTab(tab.id);
        } else if (action === 'close-others') {
          closeOtherTabs(tab.id);
        } else if (action === 'close-right') {
          closeTabsToRight(tab.id);
        } else if (action === 'open-paper-detail' && tab.view === 'reader' && tab.reader && tab.reader.paperId) {
          openNewTab({ view: 'detail', detail: { paperId: tab.reader.paperId } }, { insertAdjacent: true });
        }
      });
    }

    if (addBtn) {
      addBtn.addEventListener('click', () => {
        closeTabContextMenu();
        openNewTab({ view: 'library' });
      });
    }

    // Keyboard shortcuts (web-safe Alt combinations, avoiding Chrome/Edge reserved Ctrl+W/T/Tab)
    document.addEventListener('keydown', (e) => {
      handleKeydown(e);
    });

    window.addEventListener('beforeunload', () => {
      captureActiveTabSnapshot();
      persistImmediate();
    });

    renderTabBar();
  }

  const WorkspaceTabs = {
    bindTabBarUI,
    hydrateForLibrary,
    reconcileCollections,
    refreshTitles,
    syncActiveTabSearchQuery,
    renderTabBar,
    getTabs,
    getActiveTab,
    findReaderTabByPaperId,
    findDetailTabByPaperId,
    findCollectionDetailTabById,
    findAddonPageTab,
    openAddonPage,
    closeAddonPages,
    updateAddonPageTab,
    activateSingletonTabIfOpen,
    activateTab,
    openNewTab,
    closeTab,
    closeOtherTabs,
    closeTabsToRight,
    resetAllTabsToLibrary,
    reorderTab,
    openTabContextMenu,
    openEmptyBarContextMenu,
    closeTabContextMenu,
    forceCloseReaderTab,
    ensureNonReaderTabForNavigation,
    handlePaperDeleted,
    handleCollectionDeleted,
    handleKeydown,
    canSwitchTabs,
    handleAltWheel,
    switchRelativeTab,
    goBack,
    goForward,
    canGoBack,
    canGoForward,
    recordNavigation,
    captureActiveTabSnapshot,
    armHistorySentinel,
    rearmHistorySentinel,
    hasSettingsTabOpen,
    isSettingsFormHydrated,
    markSettingsFormHydrated,
    getActiveLibraryScrollTop,
    setActiveLibraryScrollTop,
    isSwitching: () => isSwitchingTab,
    isApplyingHistory: () => isApplyingHistory,
    isTabBarHidden,
    setTabBarHidden,
    getTabBarLabelMode,
    setTabBarLabelMode,
    persistImmediate,
  };

  global.WorkspaceTabs = WorkspaceTabs;
  global.getActiveLibraryScrollTop = getActiveLibraryScrollTop;
  global.setActiveLibraryScrollTop = setActiveLibraryScrollTop;
})(window);
