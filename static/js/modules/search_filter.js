/**
 * Paperdana Search & Filter Capsule Module (search_filter.js)
 * Manages search inputs, modular capsule FAB toggles, multi-marker filtering (AND/OR),
 * reset triggers, and field-specific filtering (author, journal, year, tag, etc.).
 */

(function (global) {
  'use strict';

  let searchTimeout = null;

  // ── 검색 범위 (261108 PDF 인덱싱 계획 §7.1, §9) ───────────────────────────
  // 'meta' = 서지만, 'all' = 본문도(서지 + 본문 + 주석). 기기별 저장, 기본값 '본문도'.
  // 검색창 좌우 아이콘 세그먼트와 설정 > 검색 '검색 범위' 행이 같은 값을 공유한다.
  const SEARCH_SCOPE_KEY = 'paperdana_search_scope';
  let fulltextStatusCache = { at: 0, data: null };

  function readStoredSearchScope() {
    try {
      return localStorage.getItem(SEARCH_SCOPE_KEY) === 'meta' ? 'meta' : 'all';
    } catch (e) {
      return 'all';
    }
  }

  function getSearchScope() {
    if (state.searchScope !== 'meta' && state.searchScope !== 'all') {
      state.searchScope = readStoredSearchScope();
    }
    return state.searchScope;
  }

  function hasScopePrefix(query) {
    return global.PaperdanaCore && typeof global.PaperdanaCore.hasScopePrefix === 'function'
      ? global.PaperdanaCore.hasScopePrefix(query)
      : false;
  }

  function syncSearchScopeUI() {
    const scope = getSearchScope();
    const seg = document.getElementById('searchScopeSegment');
    if (seg) {
      seg.querySelectorAll('.search-scope-opt').forEach(opt => {
        const on = opt.dataset.scope === scope;
        opt.classList.toggle('active', on);
        opt.setAttribute('aria-checked', on ? 'true' : 'false');
      });
      const overridden = hasScopePrefix(state.searchQuery);
      seg.classList.toggle('is-overridden', overridden);
      // v0.10.2: 칸마다 짧은 툴팁 ("서지만 검색" / "본문도 검색"). 접두어가 범위를 정하면 그 사실만 알린다
      seg.querySelectorAll('.search-scope-opt').forEach(opt => {
        const base = opt.dataset.scope === 'meta' ? '서지만 검색' : '본문도 검색';
        opt.setAttribute('data-tooltip', overridden ? '범위 접두어(m: · b: · h:)로 지정됨' : base);
      });
    }
    const settingSeg = document.getElementById('settingSearchScopeSegment');
    if (settingSeg) {
      settingSeg.querySelectorAll('.btn-segment').forEach(btn => {
        btn.classList.toggle('active', btn.dataset.scope === scope);
      });
    }
  }

  function setSearchScope(scope, options) {
    const opts = options || {};
    const next = scope === 'meta' ? 'meta' : 'all';
    const changed = state.searchScope !== next;
    state.searchScope = next;
    try { localStorage.setItem(SEARCH_SCOPE_KEY, next); } catch (e) { }
    syncSearchScopeUI();
    syncSearchPlaceholder();
    if (changed && state.currentView === 'detail' && global.FulltextInspector) global.FulltextInspector.onDetailQueryChanged();
    if (changed && opts.reload !== false && state.searchQuery && state.searchQuery.trim()) {
      loadPapers();
    }
  }

  function refreshFulltextStatus(force) {
    const now = Date.now();
    if (!force && now - fulltextStatusCache.at < 30000) return;
    fulltextStatusCache.at = now;
    fetch('/api/fulltext/status').then(r => (r.ok ? r.json() : null)).then(d => {
      if (d) {
        fulltextStatusCache.data = d;
        global.__fulltextStatus = d;
        syncSearchScopeUI();
      }
    }).catch(() => {});
  }

  function setupSearchScopeControls() {
    getSearchScope();
    const seg = document.getElementById('searchScopeSegment');
    if (seg) {
      seg.addEventListener('click', (e) => {
        e.preventDefault();
        // 좌우 아이콘 칸: 누른 칸의 범위로 (칸 밖 여백을 누르면 전환)
        const opt = e.target.closest('.search-scope-opt');
        const toggled = getSearchScope() === 'all' ? 'meta' : 'all';
        const narrow = window.matchMedia && window.matchMedia('(max-width: 520px)').matches;
        setSearchScope(opt && !narrow ? opt.dataset.scope : toggled);
      });
      seg.addEventListener('keydown', (e) => {
        if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') { e.preventDefault(); setSearchScope('meta'); }
        else if (e.key === 'ArrowRight' || e.key === 'ArrowDown') { e.preventDefault(); setSearchScope('all'); }
        else if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          setSearchScope(getSearchScope() === 'all' ? 'meta' : 'all');
        }
      });
      seg.addEventListener('mouseenter', () => refreshFulltextStatus(false));
    }
    const settingSeg = document.getElementById('settingSearchScopeSegment');
    if (settingSeg) {
      settingSeg.addEventListener('click', (e) => {
        const btn = e.target.closest('.btn-segment');
        if (!btn) return;
        setSearchScope(btn.dataset.scope);
      });
    }
    syncSearchScopeUI();
    refreshFulltextStatus(true);
  }

  function updateSearchUI() {
    const searchBar = dom.searchInput
      ? (dom.searchInput.closest('.search-bar') || dom.searchInput.closest('.capsule-search-input'))
      : null;
    const hasQuery = !!(state.searchQuery && state.searchQuery.trim());
    if (searchBar) {
      searchBar.classList.toggle('has-query', hasQuery);
    }
    if (dom.clearSearchBtn) {
      dom.clearSearchBtn.style.display = hasQuery ? 'flex' : 'none';
    }
    if (dom.btnFilterAll) {
      const hasAny = (state.selectedMarkers && state.selectedMarkers.size > 0) || hasQuery;
      dom.btnFilterAll.classList.toggle('active', hasAny);
      dom.btnFilterAll.classList.toggle('dim', !hasAny);
    }
    updateFilterActiveDot();
    syncSearchScopeUI();
    const hasMemoHit = !!(state.papers || []).some(p => p.notes_hit);
    document.querySelectorAll('.marker-chip[data-marker="memo"]').forEach(chip => {
      chip.classList.toggle('is-hit', hasMemoHit);
    });
    if (global.WorkspaceTabs && typeof global.WorkspaceTabs.syncActiveTabSearchQuery === 'function') {
      global.WorkspaceTabs.syncActiveTabSearchQuery();
    }
  }

  function updateFilterActiveDot() {
    const isReader = state.currentView === 'reader';
    const hasFilter = !!(state.searchQuery && state.searchQuery.trim()) || (state.selectedMarkers && state.selectedMarkers.size > 0);
    document.querySelectorAll('.search-filter-clear-badge').forEach(badge => {
      const showBadge = hasFilter && !isReader;
      badge.classList.toggle('has-filter', showBadge);
      badge.classList.toggle('active', showBadge);
      badge.style.display = showBadge ? 'flex' : 'none';
    });
    const dot = dom.searchFilterDot || document.getElementById('searchFilterDot');
    if (dot) {
      dot.style.display = hasFilter ? 'block' : 'none';
    }
    if (dom.searchFilterFAB) {
      dom.searchFilterFAB.classList.toggle('has-filter', hasFilter);
    }
    const emptyResetBtn = document.getElementById('btnEmptyStateResetFilter');
    if (emptyResetBtn) {
      emptyResetBtn.disabled = !hasFilter;
    }
  }

  function clearAllFilters() {
    let changed = false;
    if (state.selectedMarkers && state.selectedMarkers.size > 0) {
      state.selectedMarkers.clear();
      document.querySelectorAll('.marker-chips-group .marker-chip').forEach(c => c.classList.remove('active'));
      updateMarkerUI();
      changed = true;
    }
    if ((dom.searchInput && dom.searchInput.value) || (state.searchQuery && state.searchQuery.trim())) {
      if (dom.searchInput) dom.searchInput.value = '';
      state.searchQuery = '';
      updateSearchUI();
      changed = true;
    }
    if (changed) {
      document.querySelectorAll('.marker-chip[data-marker="memo"]').forEach(chip => chip.classList.remove('is-hit'));
      loadPapers();
      if (typeof showToast === 'function') {
        showToast('검색 및 필터가 초기화되었습니다.', 'info');
      }
    }
    const tip = document.querySelector('.pd-tooltip');
    if (tip) tip.classList.remove('active', 'visible');
  }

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
      dom.filterModeToggle.setAttribute('data-tooltip', isModeDisabled ? '마커 2개 이상 선택 시 활성화' : '마커 결합 모드');
    }
    updateFilterActiveDot();
  }

  function formatFieldFilterToken(prefix, value) {
    const clean = String(value == null ? '' : value).trim().replace(/^"+|"+$/g, '');
    if (!clean) return '';
    return /\s/.test(clean) ? `${prefix}"${clean}"` : `${prefix}${clean}`;
  }

  function applyChipFilterQuery(query) {
    if (!query) return;
    if (state.currentView === 'reader' && global.WorkspaceTabs && typeof global.WorkspaceTabs.ensureNonReaderTabForNavigation === 'function') {
      global.WorkspaceTabs.ensureNonReaderTabForNavigation({
        view: 'library',
        library: { searchQuery: query, scrollTop: 0 },
      });
      return;
    }
    if (typeof closeDetailModal === 'function') closeDetailModal(false);
    if (typeof switchView === 'function') switchView('library', false);
    state.searchQuery = query;
    if (dom.searchInput) dom.searchInput.value = query;
    updateSearchUI();
    if (typeof updateHistory === 'function') updateHistory('library', null, state.activeCollectionId, false);
    if (typeof loadPapers === 'function') loadPapers();
  }

  function filterByAuthor(authorName) {
    applyChipFilterQuery(formatFieldFilterToken('author:', authorName));
  }

  function filterByJournal(journalName) {
    applyChipFilterQuery(formatFieldFilterToken('journal:', journalName));
  }

  function filterByJournalAndVol(journalName, volPart) {
    const jTok = formatFieldFilterToken('journal:', journalName);
    const vTok = formatFieldFilterToken('vol:', volPart);
    applyChipFilterQuery([jTok, vTok].filter(Boolean).join(' '));
  }

  function filterByYear(year) {
    applyChipFilterQuery(formatFieldFilterToken('year:', year));
  }

  function filterByPublisher(pubName) {
    applyChipFilterQuery(formatFieldFilterToken('publisher:', pubName));
  }

  function filterBySubjectKeyword(kw) {
    applyChipFilterQuery(formatFieldFilterToken('keywords:', kw));
  }

  function filterByTag(tag) {
    applyChipFilterQuery(formatFieldFilterToken('tag:', tag));
  }

  /** 임의 검색어로 서가를 거른다 (설정 '색인 안 됨 n편', 인스펙터 맨 아래 안내 누름 등). */
  function filterBySearchQuery(query, toastMsg) {
    if (state.currentView === 'reader' && global.WorkspaceTabs && typeof global.WorkspaceTabs.ensureNonReaderTabForNavigation === 'function') {
      global.WorkspaceTabs.ensureNonReaderTabForNavigation({
        view: 'library',
        library: { searchQuery: query, scrollTop: 0 },
      });
      if (toastMsg && typeof showToast === 'function') showToast(toastMsg, 'info');
      return;
    }
    if (typeof closeDetailModal === 'function') closeDetailModal(false);
    if (typeof switchView === 'function') switchView('library', false);
    state.searchQuery = query;
    if (dom.searchInput) dom.searchInput.value = query;
    updateSearchUI();
    if (typeof updateHistory === 'function') updateHistory('library', null, state.activeCollectionId, false);
    if (typeof loadPapers === 'function') loadPapers();
    if (toastMsg && typeof showToast === 'function') showToast(toastMsg, 'info');
  }

  function filterByKeyword(tagOrKw) {
    filterByTag(tagOrKw);
  }

  function filterByMemo(memoVal) {
    applyChipFilterQuery(formatFieldFilterToken('memo:', memoVal));
  }

  // ── 상세 페이지 검색 (v0.10.5) ───────────────────────────────────────────
  /** 상세 페이지에서 입력한 검색이 '이 논문 안 찾기'인가: 본문도 범위이고 서지 전용 접두어(m:)가 아님 */
  function isDetailInPaperSearch() {
    const q = (state.searchQuery || '').trim();
    if (!q) return false;
    // 본문·주석 접두어가 명시되어 있으면 이 논문 안에서 찾기
    if (typeof hasBodyOrAnnotPrefix === 'function' && hasBodyOrAnnotPrefix(q)) return true;
    // 서지 또는 메타데이터 전용 접두어(memo:, author:, tag:, 한국어·단축 포함)가 있으면 서재 전체 검색
    if (typeof hasMetaOrFieldPrefix === 'function' && hasMetaOrFieldPrefix(q)) return false;
    return getSearchScope() === 'all';
  }

  function runDetailInPaperSearch() {
    if (global.FulltextInspector) global.FulltextInspector.onDetailQueryChanged();
    if (dom.notesRendered && state.selectedPaper && typeof renderNotes === 'function') {
      renderNotes(state.selectedPaper.notes || '');
    }
    // 서가 목록도 같은 검색어로 뒤에서 미리 받아 둔다 (서가로 돌아가면 결과가 이미 맞춰져 있게)
    loadPapers();
  }

  /** 검색창 안내 문구: 상세 페이지에서는 지금 어디를 찾는지 알려 준다 */
  function syncSearchPlaceholder() {
    if (!dom.searchInput) return;
    if (state.currentView === 'detail') {
      dom.searchInput.placeholder = getSearchScope() === 'all' ? '이 논문 본문에서 찾기' : '서재 전체에서 찾기';
    } else {
      dom.searchInput.placeholder = '';
    }
  }

  function setupSearchAndFilterListeners() {
    setupSearchScopeControls();
    // 1. Search Input Event Listeners
    if (dom.searchInput) {
      dom.searchInput.addEventListener('input', (e) => {
        // PDF 탭 보호 + 한글 IME 조합 보호: 리더 뷰에서는 입력 중 강제 전환하지 않고 Enter 확정 시 서가 탭으로 라우팅
        if (state.currentView === 'reader') {
          const hasText = !!(e.target.value && e.target.value.trim());
          if (dom.clearSearchBtn) dom.clearSearchBtn.style.display = hasText ? 'flex' : 'none';
          return;
        }
        if (state.currentView === 'settings') {
          const allowed = confirmLeaveSettingsIfDirty(() => {
            state.searchQuery = e.target.value.trim();
            updateSearchUI();
            if (state.currentView !== 'library') switchView('library');
            loadPapers();
          });
          if (!allowed) {
            e.target.value = state.searchQuery || '';
            return;
          }
        }
        state.searchQuery = e.target.value.trim();
        updateSearchUI();
        // v0.10.5: 상세 페이지에서 검색어를 비우거나 '본문도 검색'이면 서가로 나가지 않고 상세 화면에 머문다.
        // '서지만 검색'·필드 접두어 등 비어 있지 않은 서재 전체 검색일 때만 서가로 이동한다.
        if (state.currentView === 'detail' && (!state.searchQuery || isDetailInPaperSearch())) {
          clearTimeout(searchTimeout);
          searchTimeout = setTimeout(runDetailInPaperSearch, 250);
          return;
        }
        if (state.currentView !== 'library' && state.searchQuery) {
          switchView('library');
        }
        clearTimeout(searchTimeout);
        searchTimeout = setTimeout(() => {
          loadPapers();
        }, 250);
      });

      dom.searchInput.addEventListener('keydown', (e) => {
        if (e.isComposing || e.keyCode === 229) return;
        if (e.key === 'Enter') {
          e.preventDefault();
          clearTimeout(searchTimeout);
          if (state.currentView === 'reader') {
            const q = dom.searchInput.value.trim();
            if (global.WorkspaceTabs && typeof global.WorkspaceTabs.ensureNonReaderTabForNavigation === 'function') {
              global.WorkspaceTabs.ensureNonReaderTabForNavigation({
                view: 'library',
                library: { searchQuery: q, scrollTop: 0 },
              });
            }
            return;
          }
          // 상세 페이지: 검색어가 비었거나 본문도 검색이면 상세 페이지에 머문다 (v0.10.5)
          if (state.currentView === 'detail' && (!state.searchQuery || isDetailInPaperSearch())) {
            runDetailInPaperSearch();
            return;
          }
          loadPapers();
        }
      });
    }

    if (dom.clearSearchBtn) {
      dom.clearSearchBtn.addEventListener('click', () => {
        clearTimeout(searchTimeout);
        if (dom.searchInput) dom.searchInput.value = '';
        state.searchQuery = '';
        updateSearchUI();
        if (state.currentView === 'detail') {
          runDetailInPaperSearch();
        } else {
          loadPapers();
        }
        if (dom.searchInput) dom.searchInput.focus({ preventScroll: true });
      });
    }

    // 2. Search & Filter Toggle & Dismiss (우측 미니 레일, 확장 헤더, 숨김 시 상단 검색 FAB)
    const syncSearchTriggerOpenState = (isOpen) => {
      dom.btnRightRailSearch?.classList.toggle('open', isOpen);
      dom.btnRightRailSearch?.classList.toggle('active', isOpen);
      dom.btnRightFullSearch?.classList.toggle('open', isOpen);
      dom.btnRightFullSearch?.classList.toggle('active', isOpen);
      dom.btnRightHiddenSearch?.classList.toggle('open', isOpen);
      dom.btnRightHiddenSearch?.classList.toggle('active', isOpen);
      if (!isOpen) dom.btnFabSearchTrigger?.classList.remove('open');
    };

    const bindSearchTrigger = (btn) => {
      if (!btn || !dom.searchFilterFAB) return;
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        if (btn.disabled || state.currentView === 'reader') return;
        const isOpen = dom.searchFilterFAB.classList.toggle('active');
        syncSearchTriggerOpenState(isOpen);
        if (isOpen) {
          dom.searchFilterFAB.style.top = '';
          dom.searchFilterFAB.style.right = '';
          if (dom.searchInput) {
            setTimeout(() => {
              const capsule = dom.searchInput.closest('.capsule-search-input');
              if (capsule) capsule.scrollLeft = 0;
              dom.searchInput.focus({ preventScroll: true });
              if (capsule) capsule.scrollLeft = 0;
            }, 220);
          }
        }
      });
    };

    bindSearchTrigger(dom.btnRightRailSearch || dom.btnFabSearchTrigger);
    bindSearchTrigger(dom.btnRightFullSearch);
    bindSearchTrigger(dom.btnRightHiddenSearch);

    let isMouseDownInsideSearchFilter = false;
    const isSearchTrigger = (el) => !!(
      dom.btnRightRailSearch?.contains(el) ||
      dom.btnRightFullSearch?.contains(el) ||
      dom.btnRightHiddenSearch?.contains(el) ||
      dom.btnFabSearchTrigger?.contains(el)
    );

    document.addEventListener('mousedown', (e) => {
      isMouseDownInsideSearchFilter = !!(
        dom.searchFilterFAB?.contains(e.target) || isSearchTrigger(e.target)
      );
    });

    window.addEventListener('mouseup', () => {
      // mouseup 직후 동기 발생하는 click 이벤트 처리 뒤 플래그 초기화
      setTimeout(() => {
        isMouseDownInsideSearchFilter = false;
      }, 0);
    });

    window.addEventListener('blur', () => {
      isMouseDownInsideSearchFilter = false;
    });

    document.addEventListener('click', (e) => {
      if (e.target && e.target.closest && e.target.closest('#textEditContextMenu')) {
        return;
      }
      // 검색창 내부에서 시작된 드래그/선택은 바깥에서 떼어 click이 발생해도 닫지 않는다
      if (isMouseDownInsideSearchFilter) {
        isMouseDownInsideSearchFilter = false;
        return;
      }
      if (dom.searchFilterFAB && dom.searchFilterFAB.classList.contains('active')) {
        if (!dom.searchFilterFAB.contains(e.target) && !isSearchTrigger(e.target)) {
          dom.searchFilterFAB.classList.remove('active');
          syncSearchTriggerOpenState(false);
        }
      }
    });

    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && !e._modalDismissed && dom.searchFilterFAB && dom.searchFilterFAB.classList.contains('active')) {
        e._modalDismissed = true;
        dom.searchFilterFAB.classList.remove('active');
        syncSearchTriggerOpenState(false);
      }
    });

    // 3. Marker Chips Multi-Selection
    const markerContainer = dom.searchFilterCapsule || dom.markerFilterContainer || document.getElementById('markerChipsGroup');
    if (markerContainer) {
      markerContainer.addEventListener('click', (e) => {
        const chip = e.target.closest('.marker-chip');
        if (!chip) return;

        const marker = chip.getAttribute('data-marker');
        if (!marker || marker === 'all') return;

        if (state.currentView === 'reader' && global.WorkspaceTabs && typeof global.WorkspaceTabs.ensureNonReaderTabForNavigation === 'function') {
          const nextMarkers = new Set(state.selectedMarkers || []);
          if (nextMarkers.has(marker)) nextMarkers.delete(marker);
          else nextMarkers.add(marker);
          global.WorkspaceTabs.ensureNonReaderTabForNavigation({
            view: 'library',
            library: { selectedMarkers: Array.from(nextMarkers), scrollTop: 0 },
          });
          return;
        }

        if (state.selectedMarkers.has(marker)) {
          state.selectedMarkers.delete(marker);
          chip.classList.remove('active');
        } else {
          state.selectedMarkers.add(marker);
          chip.classList.add('active');
        }

        updateMarkerUI();
        loadPapers();
      });
    }

    // 4. Unified Reset Filter Button (search-x in Search Drawer)
    if (dom.btnFilterAll) {
      dom.btnFilterAll.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        clearAllFilters();
      });
    }

    // 4-1. Top-Right Rail Search Filter Clear Badge (Indicator + Reset)
    document.querySelectorAll('.search-filter-clear-badge').forEach(clearBadge => {
      clearBadge.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        clearAllFilters();
      });
    });

    // 5. AND / OR Mode Toggle
    if (dom.filterModeToggle) {
      dom.filterModeToggle.addEventListener('click', (e) => {
        if (state.selectedMarkers.size < 2 || dom.filterModeToggle.classList.contains('disabled')) {
          return;
        }
        const btn = e.target.closest('.btn-mode');
        if (!btn) return;
        const mode = btn.getAttribute('data-mode');
        if (!mode || state.markerMode === mode) return;

        state.markerMode = mode;
        dom.filterModeToggle.querySelectorAll('.btn-mode').forEach(b => {
          b.classList.toggle('active', b.getAttribute('data-mode') === mode);
        });

        if (state.selectedMarkers.size > 0) {
          loadPapers();
        }
      });
    }
  }

  // Global namespace exports
  global.clearAllFilters = clearAllFilters;
  global.updateSearchUI = updateSearchUI;
  global.updateFilterActiveDot = updateFilterActiveDot;
  global.updateMarkerUI = updateMarkerUI;
  global.filterByAuthor = filterByAuthor;
  global.filterByJournal = filterByJournal;
  global.filterByJournalAndVol = filterByJournalAndVol;
  global.filterByYear = filterByYear;
  global.filterByPublisher = filterByPublisher;
  global.filterBySubjectKeyword = filterBySubjectKeyword;
  global.filterByTag = filterByTag;
  global.filterBySearchQuery = filterBySearchQuery;
  global.filterByKeyword = filterByKeyword;
  global.filterByMemo = filterByMemo;
  global.setupSearchAndFilterListeners = setupSearchAndFilterListeners;
  global.getSearchScope = getSearchScope;
  global.setSearchScope = setSearchScope;
  global.syncSearchPlaceholder = syncSearchPlaceholder;
  global.syncSearchScopeUI = syncSearchScopeUI;
  global.hasSearchScopePrefix = hasScopePrefix;
  global.refreshFulltextStatus = refreshFulltextStatus;

})(window);

