/**
 * Paperdana Mobile WebApp — Shelf Feed, Scope Chips (전체/최근 읽음/숨긴 글), Reading Progress & Pull-to-Refresh
 */
(function (global) {
  'use strict';

  const M = global.MobileApp;
  const {
    Core,
    state,
    el,
    escapeHtml,
    iconHtml,
    refreshIcons,
    getMarkerName,
    getMarkerLabel,
    getMemoSearchTerms,
    isMemoHit,
    formatAuthorDisplay,
    formatYearDisplay,
    formatCardVenue,
    renderCollectionIconHtml,
    findCollectionById,
    formatReadingProgressLabel,
    showMobileToast,
    SUBCOL_STORAGE_KEY,
  } = M;

  let loadPapersAbortController = null;
  let loadScopeAbortController = null;

  function updateHeaderVaultUI() {
    if (el.headerVaultName) {
      const name = (state.currentLibrary && state.currentLibrary.name)
        || (state.settings && state.settings.library_name)
        || '서재';
      el.headerVaultName.textContent = name;
      if (el.btnHeaderVault) {
        el.btnHeaderVault.setAttribute('aria-label', `현재 서재: ${name} (탭하여 전환)`);
      }
    }
    const isRo = Boolean(state.currentLibrary && state.currentLibrary.is_read_only);
    state.isReadOnly = isRo;
    if (el.mobileReadonlyBanner) {
      el.mobileReadonlyBanner.classList.toggle('hidden', !isRo);
    }
    if (el.btnOpenUpload) {
      el.btnOpenUpload.disabled = isRo;
      el.btnOpenUpload.setAttribute('aria-label', isRo ? '읽기 전용 서재에서는 업로드할 수 없습니다' : '새 PDF 추가');
    }
  }

  function updateSearchScopeUI() {
    if (!el.mobileSearchScopeSeg) return;
    el.mobileSearchScopeSeg.querySelectorAll('.scope-seg-btn').forEach(btn => {
      const isAct = btn.dataset.scope === state.searchScope;
      btn.classList.toggle('active', isAct);
      btn.setAttribute('aria-pressed', isAct ? 'true' : 'false');
    });
  }

  function updateMarkerChipsUI() {
    if (!el.markerChipBar) return;
    const selected = state.selectedMarkers;

    if (el.mobileFilterModeToggle) {
      el.mobileFilterModeToggle.classList.remove('hidden');
      el.mobileFilterModeToggle.classList.toggle('is-inactive', selected.size < 2);
      el.mobileFilterModeToggle.querySelectorAll('.btn-mode').forEach(btn => {
        btn.classList.toggle('active', btn.dataset.mode === state.markerMode);
      });
    }

    const chips = el.markerChipBar.querySelectorAll('.marker-chip');
    chips.forEach(chip => {
      const marker = chip.dataset.marker;
      if (!marker) return;
      chip.classList.toggle('active', selected.has(marker));

      const customLabel = state.settings?.marker_labels?.[marker];
      const defaultName = getMarkerName(marker);
      const resolvedLabel = customLabel ? customLabel.trim() : '';

      const textEl = chip.querySelector('.chip-text');
      if (textEl) {
        if (resolvedLabel) {
          textEl.textContent = resolvedLabel;
          textEl.classList.remove('hidden');
        } else {
          textEl.textContent = '';
          textEl.classList.add('hidden');
        }
      }
      chip.setAttribute('aria-label', resolvedLabel ? `${resolvedLabel} (${defaultName})` : `${getMarkerLabel(marker)} (${defaultName})`);
    });

    updateSearchActiveDot();
  }

  function updateSearchActiveDot() {
    if (!el.searchActiveDot) return;
    const hasActiveFilter = (state.selectedMarkers && state.selectedMarkers.size > 0)
      || Boolean((state.searchQuery || '').trim());
    el.searchActiveDot.classList.toggle('hidden', !hasActiveFilter);
  }

  function setFeedCountText(text) {
    if (el.feedStatusCount) el.feedStatusCount.textContent = text;
    if (el.shelfScopeCount) el.shelfScopeCount.textContent = text;
  }

  function updateShelfScopeUI() {
    if (!el.shelfScopeBar) return;
    const tab = state.currentTab;
    const isUncat = tab === 'uncategorized';
    const isCollection = tab === 'collection' && state.activeCollectionId !== null;
    const showBar = (tab === 'all' || isCollection) && !isUncat;
    el.shelfScopeBar.classList.toggle('hidden', !showBar);
    if (el.feedStatusBanner) {
      el.feedStatusBanner.classList.toggle('hidden', showBar);
    }

    if (el.activeCollectionChipWrap) {
      if (isCollection) {
        const colObj = findCollectionById(state.activeCollectionId);
        const iconKey = state.activeCollectionIcon || (colObj && colObj.icon) || 'folder-open';
        const colName = state.activeCollectionName || (colObj && colObj.name) || '컬렉션';
        if (el.activeCollectionChipIcon) {
          el.activeCollectionChipIcon.innerHTML = renderCollectionIconHtml(iconKey, 13);
        }
        if (el.activeCollectionChipName) {
          el.activeCollectionChipName.textContent = colName;
        }
        el.activeCollectionChipWrap.classList.remove('hidden');
        refreshIcons(el.activeCollectionChipWrap);
      } else {
        el.activeCollectionChipWrap.classList.add('hidden');
      }
    }

    if (el.shelfScopeChips) {
      const hMode = getEffectiveHiddenMode();
      el.shelfScopeChips.querySelectorAll('.shelf-scope-chip').forEach(btn => {
        const sc = btn.dataset.shelfScope;
        const isActive = !isCollection && tab === 'all' && state.shelfScope === sc;
        btn.classList.toggle('active', isActive);
        btn.setAttribute('aria-selected', isActive ? 'true' : 'false');
        if (sc === 'all') {
          const labelSpan = btn.querySelector('span');
          if (labelSpan) {
            labelSpan.textContent = hMode === 'only' ? '숨긴 글' : '전체';
          }
        }
      });
    }
  }

  function getEffectiveHiddenMode() {
    if (state.settings && typeof state.settings.hidden_papers_mode === 'string') {
      return state.settings.hidden_papers_mode;
    }
    if (state.settings && state.settings.show_hidden_papers === true) {
      return 'show';
    }
    return 'off';
  }

  function buildHiddenQuerySuffix() {
    const mode = getEffectiveHiddenMode();
    if (mode === 'only') return '&only_hidden=true';
    if (mode === 'show') return '&include_hidden=true';
    return '';
  }

  async function loadSettings() {
    const res = await fetch('/api/settings');
    if (!res.ok) {
      const err = new Error('설정 로딩 실패: ' + res.status);
      err.status = res.status;
      throw err;
    }
    const loaded = await res.json();
    try {
      const localSub = localStorage.getItem(SUBCOL_STORAGE_KEY);
      if (localSub === 'true' || localSub === 'false') {
        loaded.include_subcollections = (localSub === 'true');
      }
      const localHidden = localStorage.getItem('paperdana_mobile_hidden_mode');
      if (localHidden === 'off' || localHidden === 'show' || localHidden === 'only') {
        loaded.hidden_papers_mode = localHidden;
      }
    } catch (_) {}
    state.settings = loaded;
    let savedThumbHeight = null;
    try { savedThumbHeight = localStorage.getItem('paperdana_thumbnail_height'); } catch (_) {}
    if (!savedThumbHeight && loaded.thumbnail_height && typeof M.applyThumbnailHeight === 'function') {
      M.applyThumbnailHeight(loaded.thumbnail_height);
    }
    updateMarkerChipsUI();
    updateSearchScopeUI();
    updateHeaderVaultUI();
    return state.settings;
  }

  async function loadLibraries() {
    try {
      const res = await fetch('/api/libraries');
      if (!res.ok) return;
      const data = await res.json();
      state.currentLibrary = data.current;
      state.isLocalHost = data.is_local !== false;
      state.multiLibraryEnabled = Boolean(data.multi_library_enabled);
      state.noSharedLibrary = Boolean(data.no_shared_library);
      try {
        document.documentElement.setAttribute('data-multi-library', state.multiLibraryEnabled ? '1' : '0');
      } catch (_) {}
      if (data.current) {
        state.activeLibraryId = data.current.id || '';
        state.activeLibraryPath = data.current.path || '';
        if (Core && typeof Core.setStoredActiveLibraryId === 'function') {
          Core.setStoredActiveLibraryId(data.current.id || '', data.current.path || '');
        } else {
          try { localStorage.setItem('paperdana_active_lib_id', data.current.id || ''); } catch (_) {}
          try { localStorage.setItem('paperdana_active_lib_path', data.current.path || ''); } catch (_) {}
        }
      } else if (data.no_shared_library && typeof M.showMobileToast === 'function') {
        M.showMobileToast('현재 원격으로 공유된 서재가 없습니다.', 'info');
      }
      if (Array.isArray(data.accessible_libraries) && data.accessible_libraries.length > 0) {
        state.libraries = data.accessible_libraries;
      } else {
        state.libraries = [
          ...(data.recent_libraries || []),
          ...(data.discovered_libraries || [])
        ].filter((v, i, a) => a.findIndex(t => (t.id && v.id) ? t.id === v.id : t.path === v.path) === i);
      }
      updateHeaderVaultUI();
      if (state.currentTab === 'settings' && typeof M.renderMobileSettingsContent === 'function') {
        M.renderMobileSettingsContent();
      }
      return !data.needs_setup;
    } catch (e) {
      console.warn('Failed to load libraries', e);
      return false;
    }
  }

  async function loadCollections() {
    try {
      const res = await fetch('/api/collections');
      if (!res.ok) return;
      const data = await res.json();
      state.collections = data.collections || [];
      if (state.activeCollectionId !== null) {
        const col = findCollectionById(state.activeCollectionId);
        if (col) {
          state.activeCollectionName = col.name || state.activeCollectionName;
          state.activeCollectionIcon = col.icon || state.activeCollectionIcon;
        }
      }
      updateShelfScopeUI();
    } catch (e) {
      console.warn('Failed to load collections', e);
    }
  }

  async function loadRecentReadPapers() {
    if (loadScopeAbortController) {
      loadScopeAbortController.abort();
    }
    const controller = new AbortController();
    loadScopeAbortController = controller;

    if (el.feedLoadingSpinner) el.feedLoadingSpinner.classList.remove('hidden');
    setFeedCountText('불러오는 중...');
    try {
      const hiddenSuffix = buildHiddenQuerySuffix();
      const recentDays = typeof M.getEffectiveRecentReadDays === 'function' ? M.getEffectiveRecentReadDays() : 7;
      const url = `/api/papers?only_recent_read=true&sort=last_read&recent_read_days=${encodeURIComponent(recentDays)}&summary=true${hiddenSuffix}`;
      const res = await fetch(url, { signal: controller.signal });
      if (!res.ok) throw new Error('응답 오류: ' + res.status);
      const data = await res.json();
      state.recentReadPapers = data.papers || [];
      applyFiltersAndRender();
    } catch (e) {
      if (e && e.name === 'AbortError') return;
      console.warn('Failed to load recent read papers', e);
      state.recentReadPapers = [];
      applyFiltersAndRender();
    } finally {
      if (loadScopeAbortController === controller && el.feedLoadingSpinner) {
        el.feedLoadingSpinner.classList.add('hidden');
      }
    }
  }

  async function loadPapers() {
    if (loadPapersAbortController) {
      loadPapersAbortController.abort();
    }
    const controller = new AbortController();
    loadPapersAbortController = controller;

    if (el.feedLoadingSpinner) el.feedLoadingSpinner.classList.remove('hidden');
    setFeedCountText('불러오는 중...');
    try {
      const hiddenSuffix = buildHiddenQuerySuffix();
      const url = `/api/papers?summary=true&sort=${encodeURIComponent(state.sortBy)}${hiddenSuffix}`;
      const res = await fetch(url, { signal: controller.signal });
      if (!res.ok) throw new Error('응답 오류: ' + res.status);
      const data = await res.json();
      state.allPapers = data.papers || [];
      state.loadedSort = state.sortBy;
      if (state.currentTab === 'all' && state.shelfScope === 'recent_read') {
        await loadRecentReadPapers();
        return;
      }
      applyFiltersAndRender();
    } catch (e) {
      if (e && e.name === 'AbortError') return;
      console.error('Failed to load papers', e);
      setFeedCountText('로딩 실패');
    } finally {
      if (loadPapersAbortController === controller && el.feedLoadingSpinner) {
        el.feedLoadingSpinner.classList.add('hidden');
      }
    }
  }

  function setShelfScope(scope) {
    const valid = scope === 'recent_read' ? 'recent_read' : 'all';
    state.shelfScope = valid;
    state.currentTab = 'all';
    state.lastFeedTab = 'all';
    state.activeCollectionId = null;
    state.activeCollectionName = '';
    state.activeCollectionIcon = '';
    if (typeof M.closeMobileSettingsView === 'function') M.closeMobileSettingsView();
    if (typeof M.closeMobileSearchView === 'function') M.closeMobileSearchView();
    if (typeof M.updateBottomNavTabs === 'function') M.updateBottomNavTabs();
    updateShelfScopeUI();

    if (valid === 'recent_read') {
      loadRecentReadPapers();
    } else {
      applyFiltersAndRender();
    }
  }

  function paperMatchesMarker(p, marker) {
    if (marker === 'star') return p.is_starred === 1;
    if (marker === 'heart') return p.is_favorite === 1;
    if (marker === 'circle') return p.is_circle === 1;
    if (marker === 'check') return p.is_checked === 1;
    if (marker === 'cross') return p.is_cross === 1;
    if (marker === 'memo') return Boolean(p.has_notes || (p.notes && p.notes.trim() !== ''));
    if (marker === 'attachment') return Boolean(p.has_attachment || (p.attachments && p.attachments.length > 0));
    if (marker === 'missing') return Boolean(p.is_missing);
    return true;
  }

  function parseSortableYear(raw) {
    const n = parseInt(String(raw || '').trim(), 10);
    return Number.isFinite(n) && n > 0 ? n : null;
  }

  function sortPaperListClient(list, sortBy) {
    const cmpText = (aVal, bVal, desc = false) => {
      const aStr = String(aVal || '').trim();
      const bStr = String(bVal || '').trim();
      if (!aStr && !bStr) return 0;
      if (!aStr) return 1;
      if (!bStr) return -1;
      const r = aStr.localeCompare(bStr, 'ko');
      return desc ? -r : r;
    };

    if (sortBy === 'last_read') {
      list.sort((a, b) => {
        const ra = String(a.last_read_at || '');
        const rb = String(b.last_read_at || '');
        if (!ra && !rb) return (b.id || 0) - (a.id || 0);
        if (!ra) return 1;
        if (!rb) return -1;
        return rb.localeCompare(ra) || (b.id || 0) - (a.id || 0);
      });
    } else if (sortBy === 'title') {
      list.sort((a, b) => cmpText(a.title || a.filename, b.title || b.filename, false));
    } else if (sortBy === 'title_desc') {
      list.sort((a, b) => cmpText(a.title || a.filename, b.title || b.filename, true));
    } else if (sortBy === 'author') {
      list.sort((a, b) => cmpText(a.authors, b.authors, false));
    } else if (sortBy === 'author_desc') {
      list.sort((a, b) => cmpText(a.authors, b.authors, true));
    } else if (sortBy === 'journal') {
      list.sort((a, b) => cmpText(a.journal, b.journal, false));
    } else if (sortBy === 'journal_desc') {
      list.sort((a, b) => cmpText(a.journal, b.journal, true));
    } else if (sortBy === 'year_desc') {
      list.sort((a, b) => {
        const ya = parseSortableYear(a.year);
        const yb = parseSortableYear(b.year);
        if (ya === null && yb === null) return (b.id || 0) - (a.id || 0);
        if (ya === null) return 1;
        if (yb === null) return -1;
        return yb - ya || (b.id || 0) - (a.id || 0);
      });
    } else if (sortBy === 'year_asc') {
      list.sort((a, b) => {
        const ya = parseSortableYear(a.year);
        const yb = parseSortableYear(b.year);
        if (ya === null && yb === null) return (a.id || 0) - (b.id || 0);
        if (ya === null) return 1;
        if (yb === null) return -1;
        return ya - yb || (a.id || 0) - (b.id || 0);
      });
    } else if (sortBy === 'oldest') {
      list.sort((a, b) => (a.id || 0) - (b.id || 0));
    } else {
      list.sort((a, b) => (b.id || 0) - (a.id || 0));
    }
  }

  function applyFiltersAndRender() {
    updateShelfScopeUI();
    updateSearchActiveDot();

    const tab = state.currentTab;
    if (tab === 'search' || tab === 'settings') {
      return;
    }

    let list;
    let emptyMsg = '해당하는 조건의 글이 없습니다';

    if (tab === 'uncategorized') {
      list = (state.allPapers || []).filter(p => !p.collections || p.collections.length === 0);
      if (el.feedStatusTitle) el.feedStatusTitle.textContent = '미분류';
    } else if (tab === 'collection' && state.activeCollectionId !== null) {
      const incSub = state.settings?.include_subcollections !== false;
      const targetIds = [Number(state.activeCollectionId)];
      if (incSub && state.collections && state.collections.length > 0) {
        const findDescendants = (parentId) => {
          const children = state.collections.filter(c => Number(c.parent_id) === Number(parentId));
          children.forEach(c => {
            targetIds.push(Number(c.id));
            findDescendants(c.id);
          });
        };
        findDescendants(state.activeCollectionId);
      }
      list = (state.allPapers || []).filter(p => (p.collections || []).some(c => targetIds.includes(Number(c.id))));
      if (el.feedStatusTitle) el.feedStatusTitle.textContent = state.activeCollectionName || '컬렉션';
    } else if (state.shelfScope === 'recent_read') {
      list = Array.isArray(state.recentReadPapers) ? state.recentReadPapers.slice() : [];
      if (el.feedStatusTitle) el.feedStatusTitle.textContent = '최근 읽음';
      emptyMsg = '최근 읽은 글이 아직 없습니다';
    } else {
      list = (state.allPapers || []).slice();
      const hMode = getEffectiveHiddenMode();
      if (el.feedStatusTitle) {
        el.feedStatusTitle.textContent = hMode === 'only' ? '숨긴 글' : '전체 글';
      }
    }

    if (state.shelfScope === 'recent_read' && tab === 'all') {
      sortPaperListClient(list, 'last_read');
    } else {
      const serverAlreadySorted = (tab === 'all' && state.shelfScope === 'all') && (state.loadedSort === state.sortBy);
      if (!serverAlreadySorted) {
        sortPaperListClient(list, state.sortBy);
      }
    }

    state.filteredPapers = list;
    setFeedCountText(`${list.length}편`);
    if (el.emptyFeedText) el.emptyFeedText.textContent = emptyMsg;

    renderFeed(true);
  }

  function isPaperRecent(p) {
    if (!p || !p.created_at) return false;
    if (state.settings && state.settings.highlight_recent_papers === false) return false;
    let thresholdSec = 300;
    if (state.settings && state.settings.recent_papers_threshold !== undefined) {
      const parsed = parseInt(state.settings.recent_papers_threshold, 10);
      if (!Number.isNaN(parsed) && parsed > 0) thresholdSec = parsed;
    }
    let raw = String(p.created_at).trim();
    if (/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(raw)) {
      raw = raw.replace(' ', 'T') + 'Z';
    } else if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}$/.test(raw)) {
      raw += 'Z';
    }
    const ts = Date.parse(raw);
    if (Number.isNaN(ts)) return false;
    const ageSec = (Date.now() - ts) / 1000;
    return ageSec >= -60 && ageSec <= thresholdSec;
  }

  function buildStatusBadgesHtml(p) {
    const badges = [];
    if (isPaperRecent(p)) {
      badges.push(`<span class="status-badge is-recent" aria-label="최근 추가된 글">${iconHtml('flame', 'width="12" height="12"')}</span>`);
    }
    if (p.is_missing) {
      badges.push(`<span class="status-badge is-missing" aria-label="원본 PDF 파일 누락">${iconHtml('triangle-alert', 'width="12" height="12"')}</span>`);
    }
    if (p.is_hidden) {
      badges.push(`<span class="status-badge is-hidden" aria-label="숨긴 글">${iconHtml('eye-off', 'width="12" height="12"')}</span>`);
    }
    return badges.join('');
  }

  function buildBodyHitChipHtml(p) {
    const h = p && p.search_hits;
    if (!h) return '';
    const bodyPlaces = Number(h.body_places) || 0;
    const annotCount = Number(h.annot_count) || 0;
    const total = bodyPlaces + annotCount;
    if (total <= 0) return '';
    const titleParts = [];
    if (bodyPlaces > 0) titleParts.push(`본문 ${bodyPlaces}`);
    if (annotCount > 0) titleParts.push(`주석 ${annotCount}`);
    return `<span class="sys-chip chip-bodyhit" aria-label="${escapeHtml(titleParts.join(' · '))}">${iconHtml('text-search', 'width="13" height="13"')}</span>`;
  }

  function buildMetaHitChipHtml(p) {
    if (state.currentTab !== 'search') return '';
    const q = String(state.searchQuery || '').trim();
    if (!q || !Core || typeof Core.parseMetaHighlightSpec !== 'function' || typeof Core.getHiddenMetaHitInfo !== 'function') {
      return '';
    }
    const spec = Core.parseMetaHighlightSpec(q);
    if (!spec || !spec.active) return '';
    const info = Core.getHiddenMetaHitInfo(p, spec, ['title', 'authors', 'year', 'journal']);
    if (!info) return '';
    const tip = escapeHtml(info.tooltip);
    return `<span class="sys-chip chip-metahit" role="button" tabindex="0" aria-label="${tip}" data-tooltip="${tip}">${iconHtml('search-check', 'width="13" height="13"')}</span>`;
  }

  function buildCustomMarkersHtml(p) {
    let html = '';
    if (p.is_starred) html += iconHtml('star', 'class="marker-tag-icon star"');
    if (p.is_favorite) html += iconHtml('heart', 'class="marker-tag-icon heart"');
    if (p.is_circle) html += iconHtml('circle', 'class="marker-tag-icon circle"');
    if (p.is_cross) html += iconHtml('x', 'class="marker-tag-icon cross"');
    if (p.is_checked) html += iconHtml('check', 'class="marker-tag-icon check"');
    return html;
  }

  function buildSystemIndicatorsHtml(p) {
    const memoTerms = getMemoSearchTerms(state.searchQuery);
    const isNotesHit = !!(p.notes_hit || (memoTerms.length > 0 && isMemoHit(p, memoTerms)));
    const hasNotes = Boolean(p.has_notes || (p.notes && String(p.notes).trim()));
    const hasWebLinks = Boolean(p.link_url || p.google_doc_url || (p.web_links && p.web_links.length > 0));
    const hasLinkedFiles = Boolean(
      p.has_attachment || p.attachment || p.has_attachments || p.has_linked_files || (p.attachments && p.attachments.length > 0) || hasWebLinks
    );
    const showReadingProgress = state.currentTab === 'all' && state.shelfScope === 'recent_read';
    const progressLabel = showReadingProgress ? formatReadingProgressLabel(p) : '';
    let html = '';
    if (progressLabel) {
      html += `<span class="reading-progress-badge" aria-label="읽기 진도 ${escapeHtml(progressLabel)}">${escapeHtml(progressLabel)}</span>`;
    }
    if (hasNotes) {
      html += `<span class="sys-chip chip-notes${isNotesHit ? ' is-hit' : ''}" aria-label="간단 메모">${iconHtml('notepad-text', `class="marker-tag-icon memo${isNotesHit ? ' is-hit' : ''}"`)}</span>`;
    }
    if (hasLinkedFiles) {
      html += `<span class="sys-chip chip-files" aria-label="연결 문서">${iconHtml('paperclip', 'class="marker-tag-icon attachment"')}</span>`;
    }
    html += buildMetaHitChipHtml(p);
    html += buildBodyHitChipHtml(p);
    return html;
  }

  function renderCardHtml(p) {
    const title = escapeHtml(p.title || p.filename || '제목 없음');
    const author = formatAuthorDisplay(p.authors);
    const year = formatYearDisplay(p.year);
    const journalText = escapeHtml(formatCardVenue(p));
    const rawThumbUrl = `/api/papers/${p.id}/thumbnail?t=${encodeURIComponent(p.updated_at || p.file_hash || '')}`;
    const thumbUrl = (Core && typeof Core.withLibParam === 'function') ? Core.withLibParam(rawThumbUrl) : rawThumbUrl;
    const customMarkersHtml = buildCustomMarkersHtml(p);
    const sysIndicatorsHtml = buildSystemIndicatorsHtml(p);
    const statusBadgesHtml = buildStatusBadgesHtml(p);
    const extraCls = `${p.is_missing ? ' card-missing' : ''}${p.is_hidden ? ' card-hidden' : ''}`;

    return `
      <div class="grid-card${extraCls}" data-paper-id="${p.id}">
        <div class="card-poster-wrap">
          ${statusBadgesHtml ? `<div class="card-status-badges">${statusBadgesHtml}</div>` : ''}
          ${customMarkersHtml ? `<div class="card-marker-capsule">${customMarkersHtml}</div>` : ''}
          <img class="card-poster-img" src="${thumbUrl}" alt="" loading="lazy" decoding="async">
        </div>
        <div class="card-body">
          <div class="card-title">${title}</div>
          <div class="card-author-row">
            <span class="card-author">${author}</span>
            <span class="card-year-sep">•</span>
            <span class="card-year">${year}</span>
          </div>
          <div class="card-meta-row">
            ${journalText ? `<p class="card-journal">${journalText}</p>` : '<span class="card-journal-empty"></span>'}
            ${sysIndicatorsHtml ? `<div class="card-system-indicators">${sysIndicatorsHtml}</div>` : ''}
          </div>
        </div>
      </div>
    `;
  }

  function renderListRowHtml(p) {
    const title = escapeHtml(p.title || p.filename || '제목 없음');
    const author = formatAuthorDisplay(p.authors);
    const year = formatYearDisplay(p.year);
    const journalText = escapeHtml(formatCardVenue(p));
    const customMarkersHtml = buildCustomMarkersHtml(p);
    const sysIndicatorsHtml = buildSystemIndicatorsHtml(p);
    const statusBadgesHtml = buildStatusBadgesHtml(p);
    const extraCls = `${p.is_missing ? ' card-missing' : ''}${p.is_hidden ? ' card-hidden' : ''}`;

    return `
      <div class="list-row${extraCls}" data-paper-id="${p.id}">
        <div class="list-card-main">
          <div class="list-row-top">
            <div class="list-title-left">
              ${statusBadgesHtml ? `<div class="list-col-status">${statusBadgesHtml}</div>` : ''}
              <div class="list-col-title">
                <span class="list-title-text">${title}</span>
              </div>
            </div>
            ${customMarkersHtml ? `<div class="list-title-right"><div class="list-col-markers">${customMarkersHtml}</div></div>` : ''}
          </div>
          <div class="list-row-bottom">
            <div class="list-meta-left">
              <span class="list-col-author">${author}</span>
              <span class="list-meta-sep">•</span>
              <span class="list-col-year">${year}</span>
              ${journalText ? `<span class="list-meta-sep">•</span><span class="list-col-journal">${journalText}</span>` : ''}
            </div>
            ${sysIndicatorsHtml ? `<div class="list-meta-right"><div class="card-system-indicators">${sysIndicatorsHtml}</div></div>` : ''}
          </div>
        </div>
      </div>
    `;
  }

  function renderFeed(reset = false) {
    if (!el.paperFeed) return;
    if (reset) {
      el.paperFeed.innerHTML = '';
      state.renderedCount = 0;
      global.scrollTo(0, 0);
    }

    if (state.filteredPapers.length === 0) {
      if (el.emptyFeedView) el.emptyFeedView.classList.remove('hidden');
      if (el.feedSentinel) el.feedSentinel.classList.add('hidden');
      return;
    }

    if (el.emptyFeedView) el.emptyFeedView.classList.add('hidden');
    if (el.feedSentinel) el.feedSentinel.classList.remove('hidden');

    const nextChunk = state.filteredPapers.slice(
      state.renderedCount,
      state.renderedCount + state.chunkSize
    );

    if (nextChunk.length === 0) {
      if (el.feedSentinel) el.feedSentinel.classList.add('hidden');
      return;
    }

    const html = nextChunk.map(paper => (
      state.viewMode === 'grid' ? renderCardHtml(paper) : renderListRowHtml(paper)
    )).join('');

    el.paperFeed.insertAdjacentHTML('beforeend', html);
    state.renderedCount += nextChunk.length;

    refreshIcons(el.paperFeed);

    if (state.renderedCount >= state.filteredPapers.length && el.feedSentinel) {
      el.feedSentinel.classList.add('hidden');
    }
  }

  function updateMobilePaperItemInDom(paperId) {
    const paper = M.findMobilePaper(paperId);
    if (!paper) return;
    if (state.currentTab === 'search' && typeof M.renderMobileSearchResults === 'function') {
      M.renderMobileSearchResults();
      return;
    }
    if (!el.paperFeed) return;
    const existing = el.paperFeed.querySelector(`[data-paper-id="${paperId}"]`);
    if (!existing) return;
    const html = state.viewMode === 'grid' ? renderCardHtml(paper) : renderListRowHtml(paper);
    const temp = document.createElement('div');
    temp.innerHTML = html.trim();
    const nextNode = temp.firstElementChild;
    if (nextNode) {
      existing.replaceWith(nextNode);
      refreshIcons(nextNode);
    }
  }

  function applyFieldFilterFromDetail(queryStr) {
    const clean = String(queryStr || '').trim();
    if (!clean) return;
    if (typeof M.closeMobileDetailView === 'function') {
      M.closeMobileDetailView();
    }
    if (typeof M.closeMobileSettingsView === 'function') {
      M.closeMobileSettingsView();
    }
    if (typeof M.openMobileSearchView === 'function') {
      M.openMobileSearchView({ query: clean, preserveCollection: false });
    }
  }

  function setupInfiniteScroll() {
    if (!('IntersectionObserver' in global) || !el.feedSentinel) return;
    const observer = new IntersectionObserver((entries) => {
      if (entries[0].isIntersecting && state.renderedCount < state.filteredPapers.length) {
        renderFeed(false);
      }
    }, { rootMargin: '240px 0px' });
    observer.observe(el.feedSentinel);
  }

  function setupPullToRefresh() {
    const container = el.feedContainer;
    const indicator = el.pullRefreshIndicator;
    if (!container || !indicator) return;

    const THRESHOLD = 64;
    const MAX_PULL = 84;
    let startY = 0;
    let startX = 0;
    let pulling = false;
    let refreshing = false;
    let currentDy = 0;

    const isAnyOverlayOpen = () => {
      const checkOpen = (node) => node && !node.classList.contains('closed');
      return checkOpen(el.bottomSheetModal)
        || checkOpen(el.paperDetailViewMobile)
        || checkOpen(el.mobileEditMetaView)
        || checkOpen(el.pdfViewerModal)
        || checkOpen(el.adminAuthModal);
    };

    const resetIndicator = () => {
      indicator.classList.remove('is-pulling', 'is-ready', 'is-refreshing');
      indicator.style.transform = '';
      if (el.pullRefreshLabel) el.pullRefreshLabel.textContent = '당겨서 새로고침';
    };

    container.addEventListener('touchstart', (e) => {
      if (refreshing || e.touches.length !== 1) return;
      if (state.currentTab === 'search' || state.currentTab === 'settings') return;
      if (isAnyOverlayOpen()) return;
      if (global.scrollY > 2) return;
      startY = e.touches[0].clientY;
      startX = e.touches[0].clientX;
      pulling = true;
      currentDy = 0;
    }, { passive: true });

    container.addEventListener('touchmove', (e) => {
      if (!pulling || refreshing || e.touches.length !== 1) return;
      if (global.scrollY > 2) {
        pulling = false;
        resetIndicator();
        return;
      }
      const dy = e.touches[0].clientY - startY;
      const dx = Math.abs(e.touches[0].clientX - startX);
      if (dy <= 0 || dx > dy) {
        if (currentDy > 0) resetIndicator();
        pulling = false;
        return;
      }
      currentDy = Math.min(MAX_PULL, dy * 0.55);
      if (currentDy > 10) {
        indicator.classList.add('is-pulling');
        indicator.style.transform = `translate3d(0, ${Math.round(currentDy)}px, 0)`;
        const ready = currentDy >= THRESHOLD;
        indicator.classList.toggle('is-ready', ready);
        if (el.pullRefreshLabel) {
          el.pullRefreshLabel.textContent = ready ? '놓아서 새로고침' : '당겨서 새로고침';
        }
      }
    }, { passive: true });

    container.addEventListener('touchend', async () => {
      if (!pulling) return;
      pulling = false;
      if (currentDy >= THRESHOLD && !refreshing) {
        refreshing = true;
        indicator.classList.add('is-refreshing');
        indicator.style.transform = `translate3d(0, ${THRESHOLD - 10}px, 0)`;
        if (el.pullRefreshLabel) el.pullRefreshLabel.textContent = '새로고침 중...';
        try {
          await Promise.all([loadCollections(), loadPapers()]);
        } finally {
          refreshing = false;
          setTimeout(resetIndicator, 180);
        }
      } else {
        resetIndicator();
      }
      currentDy = 0;
    }, { passive: true });

    container.addEventListener('touchcancel', () => {
      pulling = false;
      currentDy = 0;
      if (!refreshing) resetIndicator();
    }, { passive: true });
  }

  function setupMobileSync() {
    let lastMobileCheckTime = 0;
    const checkMobileSync = async () => {
      const now = Date.now();
      if (now - lastMobileCheckTime < 5000) return;
      if (document.visibilityState !== 'visible') return;

      try {
        const res = await fetch('/api/system/sync-status');
        if (!res.ok) return;
        const data = await res.json();
        lastMobileCheckTime = Date.now();

        const curLibId = state.activeLibraryId
          || (Core && typeof Core.getStoredActiveLibraryId === 'function' ? Core.getStoredActiveLibraryId() : '')
          || localStorage.getItem('paperdana_active_lib_id')
          || '';
        const mobNotesInput = document.getElementById('mobileDetailNotesInput');
        const isEditingMobNotes = Boolean(mobNotesInput && !mobNotesInput.classList.contains('hidden'));
        const isEditing = isEditingMobNotes || Boolean(document.activeElement && (document.activeElement.tagName === 'INPUT' || document.activeElement.tagName === 'TEXTAREA'));
        const isPdfOpen = el.pdfViewerModal && !el.pdfViewerModal.classList.contains('closed');
        const editMetaView = document.getElementById('mobileEditMetaView');
        const isEditMetaOpen = editMetaView && !editMetaView.classList.contains('closed');

        if (!curLibId && data.library_id) {
          state.activeLibraryId = data.library_id;
          if (Core && typeof Core.setStoredActiveLibraryId === 'function') {
            Core.setStoredActiveLibraryId(data.library_id);
          } else {
            try { sessionStorage.setItem('paperdana_tab_lib_id', data.library_id); } catch (_) {}
            try { localStorage.setItem('paperdana_active_lib_id', data.library_id); } catch (_) {}
          }
        } else if (data.library_id && curLibId && data.library_id !== curLibId) {
          if (!isEditing && !isPdfOpen && !isEditMetaOpen) {
            state.activeLibraryId = data.library_id;
            if (Core && typeof Core.setStoredActiveLibraryId === 'function') {
              Core.setStoredActiveLibraryId(data.library_id);
            } else {
              try { sessionStorage.setItem('paperdana_tab_lib_id', data.library_id); } catch (_) {}
              try { localStorage.setItem('paperdana_active_lib_id', data.library_id); } catch (_) {}
            }
            try {
              const nextUrl = new URL(global.location.href);
              if (nextUrl.searchParams.has('lib')) {
                nextUrl.searchParams.delete('lib');
                global.location.replace(nextUrl.toString());
                return;
              }
            } catch (_) {}
            global.location.reload();
            return;
          }
          if ((isPdfOpen || isEditMetaOpen || isEditing) && typeof showMobileToast === 'function') {
            showMobileToast('서재가 전환되었습니다. 작업을 마친 뒤 새로고침하세요.', 'warning', 4500);
          }
        }

        if (state.lastSyncEpoch !== null && data.library_epoch > state.lastSyncEpoch) {
          state.lastSyncEpoch = data.library_epoch;
          const isSelfChange = Boolean(
            data.last_modifying_client_id &&
            global.CLIENT_INSTANCE_ID &&
            data.last_modifying_client_id === global.CLIENT_INSTANCE_ID
          );
          if (!isSelfChange) {
            loadPapers();
            loadCollections();
          }
        } else if (state.lastSyncEpoch === null) {
          state.lastSyncEpoch = data.library_epoch;
        }
      } catch (_) {}
    };

    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') checkMobileSync();
    });
    global.addEventListener('focus', checkMobileSync);
    setInterval(() => {
      if (document.visibilityState === 'visible') checkMobileSync();
    }, 15000);
  }

  Object.assign(M, {
    updateHeaderVaultUI,
    updateSearchScopeUI,
    updateMarkerChipsUI,
    updateSearchActiveDot,
    updateShelfScopeUI,
    getEffectiveHiddenMode,
    buildHiddenQuerySuffix,
    loadSettings,
    loadLibraries,
    loadCollections,
    loadRecentReadPapers,
    loadPapers,
    setShelfScope,
    paperMatchesMarker,
    sortPaperListClient,
    buildStatusBadgesHtml,
    buildCustomMarkersHtml,
    buildSystemIndicatorsHtml,
    applyFiltersAndRender,
    applyFieldFilterFromDetail,
    renderFeed,
    updateMobilePaperItemInDom,
    setupInfiniteScroll,
    setupPullToRefresh,
    setupMobileSync,
  });
})(window);
