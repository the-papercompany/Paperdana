/**
 * Paperdana Mobile WebApp — Bottom Sheets (Borderless Inspector, Vaults, Collections, Upload & Actions)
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
    getMarkerLabel,
    renderCollectionIconHtml,
    formatAuthorDisplay,
    formatBiblioYear,
    formatCardVenue,
    getReaderHighlightTerms,
    pushOverlayHistoryState,
    popOverlayHistoryIfNeeded,
    SUBCOL_STORAGE_KEY,
  } = M;

  let inspectorSeq = 0;
  let swipeInitialized = false;

  function setupBottomSheetSwipe() {
    if (swipeInitialized || !el.bottomSheetModal) return;
    const container = el.bottomSheetModal.querySelector('.sheet-container');
    const grabber = el.bottomSheetModal.querySelector('.sheet-grabber-wrap');
    const header = el.bottomSheetModal.querySelector('.sheet-header');
    if (!container) return;
    swipeInitialized = true;

    let startY = 0;
    let deltaY = 0;
    let dragging = false;

    const onStart = (e) => {
      if (!e.touches || e.touches.length !== 1) return;
      if (e.target.closest('button')) return;
      startY = e.touches[0].clientY;
      deltaY = 0;
      dragging = true;
      container.classList.add('is-dragging');
    };

    const onMove = (e) => {
      if (!dragging || !e.touches || e.touches.length !== 1) return;
      const curY = e.touches[0].clientY;
      deltaY = Math.max(0, curY - startY);
      if (deltaY > 0) {
        container.style.transform = `translateY(${deltaY}px)`;
      }
    };

    const onEnd = () => {
      if (!dragging) return;
      dragging = false;
      container.classList.remove('is-dragging');
      container.style.transform = '';
      if (deltaY >= 90) {
        closeBottomSheet();
      }
      deltaY = 0;
    };

    [grabber, header].forEach((handle) => {
      if (!handle) return;
      handle.addEventListener('touchstart', onStart, { passive: true });
      handle.addEventListener('touchmove', onMove, { passive: true });
      handle.addEventListener('touchend', onEnd, { passive: true });
      handle.addEventListener('touchcancel', onEnd, { passive: true });
    });
  }

  function openBottomSheet(title, bodyHtml, opts = {}) {
    setupBottomSheetSwipe();
    const wasClosed = el.bottomSheetModal.classList.contains('closed');
    const container = el.bottomSheetModal.querySelector('.sheet-container');
    const headerEl = document.getElementById('sheetHeader');
    const footerEl = document.getElementById('sheetFooter');
    const hideHeader = Boolean(opts.hideHeader);

    el.sheetTitle.textContent = title;
    if (container) container.classList.toggle('is-headerless', hideHeader);
    if (headerEl) headerEl.classList.toggle('hidden', hideHeader);

    el.sheetBody.innerHTML = bodyHtml;
    if (footerEl) {
      if (opts.footerHtml) {
        footerEl.innerHTML = opts.footerHtml;
        footerEl.classList.remove('hidden');
      } else {
        footerEl.innerHTML = '';
        footerEl.classList.add('hidden');
      }
    }

    el.bottomSheetModal.classList.remove('closed');
    el.bottomSheetModal.setAttribute('aria-hidden', 'false');
    refreshIcons(container || el.sheetBody);
    if (wasClosed) {
      pushOverlayHistoryState('sheet');
    }
  }

  function closeBottomSheet(opts = {}) {
    inspectorSeq++;
    const wasOpen = !el.bottomSheetModal.classList.contains('closed');
    if (document.activeElement && el.bottomSheetModal.contains(document.activeElement)) {
      try { document.activeElement.blur(); } catch (_) {}
    }
    el.bottomSheetModal.classList.add('closed');
    el.bottomSheetModal.setAttribute('aria-hidden', 'true');
    state.activePaperDetail = null;
    if (wasOpen) {
      popOverlayHistoryIfNeeded('sheet', {
        skipHistory: Boolean(opts.skipHistory),
        replaceHistory: Boolean(opts.replaceHistory),
      });
    }
  }

  async function togglePaperMarker(paperId, markerType, btnElem) {
    if (state.isReadOnly || (typeof Core.hasCapability === 'function' && !Core.hasCapability('edit_biblio'))) {
      M.showMobileToast('읽기 전용 권한에서는 마커를 변경할 수 없습니다.', 'warning');
      return;
    }
    try {
      const res = await fetch(`/api/papers/${paperId}/markers`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ marker: markerType })
      });
      if (!res.ok) throw new Error('마커 변경 실패');
      const data = await res.json();

      M.syncPaperAcrossState({
        id: paperId,
        is_starred: data.is_starred,
        is_favorite: data.is_favorite,
        is_checked: data.is_checked,
        is_circle: data.is_circle,
        is_cross: data.is_cross,
      });

      if (btnElem) btnElem.classList.toggle('active', data.value === 1);
      M.updateMobilePaperItemInDom(paperId);
    } catch (e) {
      console.error(e);
      M.showMobileToast('마커 변경에 실패했습니다.', 'error');
    }
  }

  function renderNotesPreviewHtml(notesText) {
    const clean = String(notesText || '').trim();
    if (!clean) {
      return '';
    }
    if (Core && typeof Core.renderMarkdown === 'function') {
      return Core.renderMarkdown(clean, {
        allowDeepLinks: true,
        hardLineBreaks: true,
        wrapperClass: 'markdown-body inspector-md-preview'
      });
    }
    return `<div class="inspector-plain-note">${escapeHtml(clean)}</div>`;
  }

  function renderSheetMetaSectionsHtml(paper, opts = {}) {
    if (!paper) return '';
    const notesClean = String(paper.notes || '').trim();
    const abstractClean = String(paper.abstract || '').trim();
    const isPendingFull = (paper.notes === undefined);
    const showPendingNotes = isPendingFull && Boolean(paper.has_notes);
    const showPendingAbstract = (paper.abstract === undefined) && Boolean(paper.has_abstract);

    let html = '';
    if (notesClean || showPendingNotes) {
      const notesInner = showPendingNotes
        ? '<p class="inspector-loading-note">불러오는 중...</p>'
        : renderNotesPreviewHtml(notesClean);
      html += `
        <div class="sheet-notes-section">
          <div class="sheet-section-header">
            <span>간단 메모</span>
          </div>
          <div id="sheetInspectorNotesPreview" class="sheet-notes-preview-box">${notesInner}</div>
        </div>
      `;
    }

    if (abstractClean) {
      html += `
        <div class="sheet-notes-section sheet-abstract-section">
          <div class="sheet-section-header">
            <span>초록</span>
          </div>
          <p class="inspector-plain-note">${escapeHtml(abstractClean)}</p>
        </div>
      `;
    }

    if (!html && !showPendingNotes && !showPendingAbstract && !opts.hasSearchHits) {
      html = '<p class="inspector-empty-note">논문 초록이나 작성된 간단 메모가 없음</p>';
    }
    return html;
  }

  function bindDeepLinksInContainer(container, fallbackPaperId, onBeforeJump) {
    if (!container) return;
    container.addEventListener('click', (e) => {
      const link = e.target.closest('a.pdf-deep-link');
      if (!link) return;
      e.preventDefault();
      const targetPid = parseInt(link.dataset.paperId || fallbackPaperId, 10);
      const targetPage = parseInt(link.dataset.page || '1', 10) || 1;
      if (!targetPid) return;
      const p = M.findMobilePaper(targetPid);
      const fname = (p && (p.title || p.filename)) || 'PDF 열람';
      if (typeof onBeforeJump === 'function') onBeforeJump();
      M.openPdfViewer(targetPid, fname, { page: targetPage });
    });
  }

  function renderHitSegmentsHtml(segments, fallbackText, hlTermsStr) {
    if (Array.isArray(segments) && segments.length > 0) {
      return segments.map(seg => (seg && seg.hit
        ? `<mark class="search-hit">${escapeHtml(seg.t || '')}</mark>`
        : escapeHtml((seg && seg.t) || ''))).join('');
    }
    const escaped = escapeHtml(String(fallbackText || '').trim());
    const terms = String(hlTermsStr || '')
      .split(/\s+/)
      .map(t => t.trim())
      .filter(t => t.length >= 1)
      .slice(0, 6);
    if (!terms.length) return escaped;
    const escapedTerms = terms.map(t => escapeHtml(t).replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
    try {
      const re = new RegExp(`(${escapedTerms.join('|')})`, 'gi');
      return escaped.replace(re, '<mark class="search-hit">$1</mark>');
    } catch (_) {
      return escaped;
    }
  }

  function shouldQueryPaperSearchHits(paper, q) {
    const cleanQ = String(q || '').trim();
    if (!cleanQ) return false;
    const hasCardHits = Boolean(
      paper && paper.search_hits && (Number(paper.search_hits.body_places) > 0 || Number(paper.search_hits.annot_count) > 0)
    );
    if (hasCardHits || (paper && paper.notes_hit)) return true;
    const hasScopePrefix = /(?:^|\s)(?:body|본문|annot|주석|memo|메모|notes?|n):/i.test(cleanQ);
    return state.searchScope === 'all' || hasScopePrefix;
  }

  function renderSearchHitsInto(container, paper, hitsData, opts = {}) {
    if (!container) return false;
    const hits = (hitsData && Array.isArray(hitsData.hits)) ? hitsData.hits : [];
    if (hits.length === 0) {
      container.classList.add('hidden');
      container.innerHTML = '';
      return false;
    }

    const q = (state.searchQuery || '').trim();
    const hlTerms = getReaderHighlightTerms(q);
    const INITIAL_LIMIT = opts.initialLimit || 8;
    const moreBtnId = opts.moreBtnId || 'btnSheetShowAllHits';
    const isDetailMode = Boolean(opts.isDetail);
    const totalCount = hits.length;

    const renderSlice = (showAll) => {
      const visibleHits = showAll ? hits : hits.slice(0, INITIAL_LIMIT);
      const itemsHtml = visibleHits.map(h => {
        const source = h.source || h.kind || 'body';
        const isMemo = source === 'memo';
        const isAnnot = source === 'annot';
        const pageNum = parseInt(h.page, 10) || 1;
        const pageDisp = escapeHtml(h.logical_page || String(pageNum));
        const snippetHtml = renderHitSegmentsHtml(h.segments, h.snippet || '', hlTerms);
        const pageLabelHtml = isMemo
          ? `${iconHtml('notepad-text', 'width="12" height="12"')}<span>메모</span>`
          : (isAnnot
            ? `<span class="ft-annot-dot"></span><span>${pageDisp}쪽</span>`
            : `<span>${pageDisp}쪽</span>`);
        return `
          <button type="button" class="sheet-hit-item${h.same_page === false ? ' is-split' : ''}" data-hit-source="${escapeHtml(source)}" data-hit-page="${pageNum}">
            <span class="sheet-hit-page${isAnnot ? ' is-annot' : ''}${isMemo ? ' is-memo' : ''}">${pageLabelHtml}</span>
            <span class="sheet-hit-snippet">${snippetHtml}</span>
          </button>
        `;
      }).join('');

      const remaining = totalCount - visibleHits.length;
      const moreBtnHtml = (!showAll && remaining > 0)
        ? `<button type="button" class="sheet-hits-more-btn" id="${moreBtnId}">외 ${remaining}곳 더보기</button>`
        : '';

      const headerHtml = isDetailMode
        ? `
          <div class="detail-section-header">
            <div class="detail-section-title-wrap">
              ${iconHtml('text-search', 'width="16" height="16"')}
              <span>본문 일치 (${totalCount}곳)</span>
            </div>
          </div>
        `
        : `
          <div class="sheet-section-header">
            <span>본문 일치 (${totalCount}곳)</span>
          </div>
        `;

      container.innerHTML = `
        ${headerHtml}
        <div class="sheet-hits-list">${itemsHtml}</div>
        ${moreBtnHtml}
      `;
      container.classList.remove('hidden');
      refreshIcons(container);

      container.querySelectorAll('.sheet-hit-item').forEach(btn => {
        btn.addEventListener('click', () => {
          const source = btn.dataset.hitSource || 'body';
          if (source === 'memo') {
            if (typeof opts.onMemoHit === 'function') opts.onMemoHit();
            return;
          }
          const pg = parseInt(btn.dataset.hitPage || '1', 10) || 1;
          if (typeof opts.onBeforeOpenPdf === 'function') opts.onBeforeOpenPdf();
          M.openPdfViewer(paper.id, paper.title || paper.filename, { page: pg, search: hlTerms });
        });
      });

      const moreBtn = document.getElementById(moreBtnId);
      if (moreBtn) {
        moreBtn.addEventListener('click', () => renderSlice(true));
      }
    };

    renderSlice(false);
    return true;
  }

  async function hydrateInspectorSheetAsync(paper, seq) {
    const hitsBox = document.getElementById('sheetSearchHitsBox');
    const q = (state.searchQuery || '').trim();
    const hasKnownHits = Boolean(
      (paper.search_hits && (Number(paper.search_hits.body_places) > 0 || Number(paper.search_hits.annot_count) > 0))
      || paper.notes_hit
    );
    if (hitsBox && shouldQueryPaperSearchHits(paper, q)) {
      if (hasKnownHits) hitsBox.classList.remove('hidden');
      try {
        const res = await fetch(`/api/papers/${paper.id}/search-hits?q=${encodeURIComponent(q)}`);
        if (seq !== inspectorSeq || !state.activePaperDetail || Number(state.activePaperDetail.id) !== Number(paper.id)) return;
        if (res.ok) {
          const data = await res.json();
          renderSearchHitsInto(hitsBox, paper, data, {
            initialLimit: 8,
            moreBtnId: 'btnSheetShowAllHits',
            onBeforeOpenPdf: () => closeBottomSheet({ replaceHistory: true }),
            onMemoHit: () => {
              const notesBoxEl = document.getElementById('sheetInspectorNotesPreview');
              if (notesBoxEl && notesBoxEl.scrollIntoView) {
                notesBoxEl.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
              }
            }
          });
        } else {
          hitsBox.classList.add('hidden');
        }
      } catch (_) {
        if (seq === inspectorSeq) hitsBox.classList.add('hidden');
      }
    }

    const metaBodyEl = document.getElementById('sheetInspectorMetaBody');
    if (metaBodyEl && (paper.notes === undefined || paper.abstract === undefined)) {
      try {
        const res = await fetch(`/api/papers/${paper.id}`);
        if (seq !== inspectorSeq || !state.activePaperDetail || Number(state.activePaperDetail.id) !== Number(paper.id)) return;
        if (res.ok) {
          const full = await res.json();
          M.syncPaperAcrossState(full);
          const hasVisibleHits = Boolean(hitsBox && !hitsBox.classList.contains('hidden'));
          metaBodyEl.innerHTML = renderSheetMetaSectionsHtml(full, { hasSearchHits: hasVisibleHits });
          refreshIcons(metaBodyEl);
          const notesBox = document.getElementById('sheetInspectorNotesPreview');
          bindDeepLinksInContainer(notesBox, paper.id, () => closeBottomSheet({ replaceHistory: true }));
        }
      } catch (_) {}
    }
  }

  function openPaperDetailSheet(paperId) {
    const paper = M.findMobilePaper(paperId);
    if (!paper) return;
    state.activePaperDetail = paper;
    const seq = ++inspectorSeq;

    const title = escapeHtml(paper.title || paper.filename || '제목 없음');
    const author = formatAuthorDisplay(paper.authors);
    const year = escapeHtml(formatBiblioYear(paper.year, paper.month));
    const journalText = escapeHtml(formatCardVenue(paper));

    const metaParts = [`<span class="author">${author}</span>`];
    if (year) metaParts.push(`<span class="year">${year}</span>`);
    if (journalText) metaParts.push(`<span class="journal">${journalText}</span>`);

    const starLabel = escapeHtml(getMarkerLabel('star'));
    const heartLabel = escapeHtml(getMarkerLabel('heart'));
    const circleLabel = escapeHtml(getMarkerLabel('circle'));
    const checkLabel = escapeHtml(getMarkerLabel('check'));
    const crossLabel = escapeHtml(getMarkerLabel('cross'));

    const q = (state.searchQuery || '').trim();
    const expectsHits = Boolean(shouldQueryPaperSearchHits(paper, q));
    const initialMetaHtml = renderSheetMetaSectionsHtml(paper, { hasSearchHits: expectsHits });

    const bodyHtml = `
      <div class="sheet-markers-bar is-compact">
        <button type="button" class="marker-toggle-btn star ${paper.is_starred ? 'active' : ''}" data-marker-type="star" aria-label="${starLabel}">
          ${iconHtml('star', 'width="14" height="14"')}
        </button>
        <button type="button" class="marker-toggle-btn heart ${paper.is_favorite ? 'active' : ''}" data-marker-type="heart" aria-label="${heartLabel}">
          ${iconHtml('heart', 'width="14" height="14"')}
        </button>
        <button type="button" class="marker-toggle-btn circle ${paper.is_circle ? 'active' : ''}" data-marker-type="circle" aria-label="${circleLabel}">
          ${iconHtml('circle', 'width="14" height="14"')}
        </button>
        <button type="button" class="marker-toggle-btn cross ${paper.is_cross ? 'active' : ''}" data-marker-type="cross" aria-label="${crossLabel}">
          ${iconHtml('x', 'width="14" height="14"')}
        </button>
        <button type="button" class="marker-toggle-btn check ${paper.is_checked ? 'active' : ''}" data-marker-type="check" aria-label="${checkLabel}">
          ${iconHtml('check', 'width="14" height="14"')}
        </button>
      </div>

      <div class="inspector-head-zone">
        <h4 class="sheet-meta-title">${title}</h4>
        <div class="sheet-meta-inline">${metaParts.join('<span class="biblio-sep">•</span>')}</div>
      </div>

      <div id="sheetSearchHitsBox" class="sheet-search-hits-box hidden">
        <div class="sheet-section-header"><span>본문 일치 불러오는 중...</span></div>
      </div>

      <div id="sheetInspectorMetaBody">${initialMetaHtml}</div>
    `;

    const footerHtml = `
      <div class="sheet-inspector-actions">
        <button type="button" class="sheet-open-pdf-btn" id="btnSheetOpenPdf" data-paper-id="${paper.id}" data-filename="${escapeHtml(paper.filename || '')}" ${paper.is_missing ? 'disabled' : ''}>
          ${iconHtml('book-open-text', 'width="16" height="16"')}
          <span>${paper.is_missing ? '원본 PDF 없음' : '바로 읽기'}</span>
        </button>
        <button type="button" class="sheet-detail-entry-btn" id="btnSheetOpenFullDetail">
          <span>상세 보기</span>
        </button>
        <button type="button" class="sheet-close-action-btn" id="btnSheetCloseInspector">
          <span>닫기</span>
        </button>
      </div>
    `;

    openBottomSheet('글 요약', bodyHtml, { hideHeader: true, footerHtml });

    const btnOpenPdf = document.getElementById('btnSheetOpenPdf');
    if (btnOpenPdf && !paper.is_missing) {
      btnOpenPdf.addEventListener('click', () => {
        closeBottomSheet({ replaceHistory: true });
        M.openPdfViewer(paper.id, paper.title || paper.filename);
      });
    }

    const btnOpenDetail = document.getElementById('btnSheetOpenFullDetail');
    if (btnOpenDetail) {
      btnOpenDetail.addEventListener('click', () => {
        closeBottomSheet({ replaceHistory: true });
        M.openMobileDetailView(paper.id);
      });
    }

    const btnCloseInspector = document.getElementById('btnSheetCloseInspector');
    if (btnCloseInspector) {
      btnCloseInspector.addEventListener('click', () => closeBottomSheet());
    }

    el.sheetBody.querySelectorAll('.marker-toggle-btn').forEach(btn => {
      btn.addEventListener('click', async () => {
        await togglePaperMarker(paper.id, btn.dataset.markerType, btn);
      });
    });

    const notesBox = document.getElementById('sheetInspectorNotesPreview');
    bindDeepLinksInContainer(notesBox, paper.id, () => closeBottomSheet({ replaceHistory: true }));

    hydrateInspectorSheetAsync(paper, seq);
  }

  function reloadWithoutStaleLibQuery() {
    try {
      const nextUrl = new URL(global.location.href);
      if (nextUrl.searchParams.has('lib')) {
        nextUrl.searchParams.delete('lib');
        global.location.replace(nextUrl.toString());
        return;
      }
    } catch (_) {}
    global.location.reload();
  }

  async function switchVault(path, explicitLibId = '') {
    try {
      const targetStr = String(path || '').trim();
      const isLibId = targetStr.startsWith('lib_');
      const resolvedId = String(explicitLibId || (isLibId ? targetStr : '')).trim();
      const isLocalHost = state.isLocalHost !== false;
      const inAccessible = (state.libraries || []).some(l => l && l.id && l.id === resolvedId);

      // 원격 접속(열람자/편집자/관리자 포함)에서는 서버 기본 서재를 바꾸지 않고 이 창/기기의 서재만 전환
      if (resolvedId && !isLocalHost && inAccessible) {
        state.activeLibraryId = resolvedId;
        state.activeLibraryPath = '';
        if (Core && typeof Core.setStoredActiveLibraryId === 'function') {
          Core.setStoredActiveLibraryId(resolvedId, '');
        } else {
          try { sessionStorage.setItem('paperdana_tab_lib_id', resolvedId); } catch (_) {}
          try { localStorage.setItem('paperdana_active_lib_id', resolvedId); } catch (_) {}
        }
        closeBottomSheet();
        reloadWithoutStaleLibQuery();
        return;
      }

      const switchOpts = {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          path: isLibId ? '' : targetStr,
          library_id: isLibId ? targetStr : ''
        })
      };
      let res = await fetch('/api/libraries/switch', switchOpts);
      if (res.status === 403) {
        const errPeek = await res.clone().json().catch(() => ({}));
        const detail = String(errPeek.detail || '');
        if (!detail.includes('잠겨') && typeof global.promptAdminAuthModal === 'function') {
          try {
            const entered = await global.promptAdminAuthModal();
            if (entered) {
              switchOpts.headers = { ...switchOpts.headers, 'Authorization': `Bearer ${entered}` };
              res = await fetch('/api/libraries/switch', switchOpts);
            }
          } catch (_) {}
        }
      }
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        M.showMobileToast(err.detail || '서재 전환에 실패했습니다.', 'error');
        return;
      }
      const data = await res.json().catch(() => ({}));
      const switchedLib = (data && (data.library || data.current)) || null;
      if (switchedLib) {
        state.activeLibraryId = switchedLib.id || '';
        state.activeLibraryPath = switchedLib.path || path;
        if (Core && typeof Core.setStoredActiveLibraryId === 'function') {
          Core.setStoredActiveLibraryId(state.activeLibraryId, state.activeLibraryPath);
        } else {
          try { sessionStorage.setItem('paperdana_tab_lib_id', state.activeLibraryId); } catch (_) {}
          try { localStorage.setItem('paperdana_active_lib_id', state.activeLibraryId); } catch (_) {}
          try { localStorage.setItem('paperdana_active_lib_path', state.activeLibraryPath); } catch (_) {}
        }
      }
      closeBottomSheet();
      reloadWithoutStaleLibQuery();
    } catch (_) {
      M.showMobileToast('서재 전환 중 오류가 발생했습니다.', 'error');
    }
  }

  function openSortSheet() {
    const options = Array.isArray(M.SORT_OPTIONS) ? M.SORT_OPTIONS : [];
    const listHtml = options.map(opt => {
      const isCurrent = state.sortBy === opt.value;
      return `
        <button type="button" class="sheet-item-btn ${isCurrent ? 'active' : ''}" data-action="select-sort" data-sort="${escapeHtml(opt.value)}">
          <div class="sheet-item-left">
            <span>${escapeHtml(opt.label)}</span>
          </div>
          ${isCurrent ? iconHtml('check', 'width="16" height="16"') : ''}
        </button>
      `;
    }).join('');

    openBottomSheet('정렬', `<div class="sheet-item-list">${listHtml}</div>`);

    el.sheetBody.querySelectorAll('[data-action="select-sort"]').forEach(btn => {
      btn.addEventListener('click', () => {
        const nextSort = btn.dataset.sort || 'newest';
        state.sortBy = nextSort;
        try { localStorage.setItem('paperdana_mobile_sort', nextSort); } catch (_) {}
        closeBottomSheet();
        if (state.currentTab === 'all' && state.shelfScope === 'recent_read') {
          state.shelfScope = 'all';
        }
        M.applyFiltersAndRender();
      });
    });
  }

  function openVaultSheet() {
    const canAdmin = !(typeof Core.hasCapability === 'function' && !Core.hasCapability('system_admin'));
    const canMultiSwitch = Boolean(state.multiLibraryEnabled) || (Array.isArray(state.libraries) && state.libraries.length >= 2);
    if (!canAdmin && !canMultiSwitch) {
      return;
    }
    const currPath = state.currentLibrary ? state.currentLibrary.path : '';
    const currId = state.currentLibrary ? state.currentLibrary.id : '';
    const listHtml = (state.libraries || []).map(lib => {
      const isCurrent = lib.is_current || (currId && lib.id ? lib.id === currId : (currPath && lib.path === currPath));
      const switchKey = lib.path || lib.id || '';
      return `
        <button type="button" class="sheet-item-btn ${isCurrent ? 'active' : ''}" data-action="switch-vault" data-path="${escapeHtml(switchKey)}" data-id="${escapeHtml(lib.id || '')}">
          <div class="sheet-item-left">
            ${iconHtml('landmark', 'width="16" height="16"')}
            <span>${escapeHtml(lib.name || lib.path || lib.id)}</span>
          </div>
          ${isCurrent ? iconHtml('check', 'width="16" height="16"') : ''}
        </button>
      `;
    }).join('');

    const bodyHtml = `
      <div class="sheet-item-list">
        ${listHtml || '<p class="sheet-empty-hint">등록된 서재가 없습니다</p>'}
      </div>
    `;

    openBottomSheet('서재 전환', bodyHtml);

    el.sheetBody.querySelectorAll('[data-action="switch-vault"]').forEach(btn => {
      btn.addEventListener('click', async () => {
        const pathOrId = btn.dataset.path || btn.dataset.id || '';
        await switchVault(pathOrId, btn.dataset.id || '');
      });
    });
  }

  function openCollectionSheet() {
    const incSub = state.settings?.include_subcollections !== false;
    const childrenMap = {};
    (state.collections || []).forEach(c => {
      const pId = c.parent_id;
      if (!childrenMap[pId]) childrenMap[pId] = [];
      childrenMap[pId].push(c);
    });

    function renderBranchHtml(parentId) {
      const items = childrenMap[parentId] || [];
      return items.map(col => {
        const hasChildren = !!(childrenMap[col.id] && childrenMap[col.id].length > 0);
        const isExpanded = state.expandedColIds.has(col.id);
        const isSelected = state.activeCollectionId === col.id;

        const iconMarkup = renderCollectionIconHtml(col.icon, 16);
        const displayCount = incSub
          ? (col.total_count ?? col.direct_count ?? col.paper_count ?? 0)
          : (col.direct_count ?? col.total_count ?? col.paper_count ?? 0);

        return `
          <div class="col-tree-branch" data-branch-id="${col.id}">
            <div class="col-tree-row ${isSelected ? 'active' : ''}" data-id="${col.id}" data-name="${escapeHtml(col.name)}">
              <div class="col-tree-left">
                <span class="col-tree-arrow ${hasChildren ? '' : 'invisible'} ${isExpanded ? 'expanded' : ''}" data-action="toggle-expand" data-id="${col.id}">
                  ${iconHtml('chevron-right', 'width="14" height="14"')}
                </span>
                <span class="col-tree-icon">${iconMarkup}</span>
                <span class="col-tree-name">${escapeHtml(col.name)}</span>
              </div>
              <span class="col-tree-count">${displayCount}</span>
            </div>
            ${hasChildren ? `
              <div class="col-tree-children ${isExpanded ? '' : 'hidden'}" id="children-${col.id}">
                ${renderBranchHtml(col.id)}
              </div>
            ` : ''}
          </div>
        `;
      }).join('');
    }

    const treeHtml = renderBranchHtml(null);

    const totalPapersCount = Array.isArray(state.allPapers) ? state.allPapers.length : 0;
    const uncatCount = Array.isArray(state.allPapers)
      ? state.allPapers.filter(p => !p.collections || p.collections.length === 0).length
      : 0;

    const bodyHtml = `
      <div class="col-tree-container">
        <div class="col-subcollections-toggle-bar">
          <span>하위 컬렉션 글 포함</span>
          <button type="button" class="col-toggle-btn ${incSub ? 'active' : ''}" id="btnToggleSubcolMobile">
            ${iconHtml(incSub ? 'folder-tree' : 'folder', 'width="14" height="14"')}
            <span>${incSub ? '켜기' : '끄기'}</span>
          </button>
        </div>

        <div class="col-tree-row ${state.currentTab === 'all' && state.activeCollectionId === null ? 'active' : ''}" data-id="all" data-name="전체 글">
          <div class="col-tree-left">
            <span class="col-tree-arrow invisible">${iconHtml('chevron-right', 'width="14" height="14"')}</span>
            <span class="col-tree-icon">${iconHtml('library', 'width="16" height="16"')}</span>
            <span class="col-tree-name">전체 글</span>
          </div>
          <span class="col-tree-count">${totalPapersCount}</span>
        </div>

        <div class="col-tree-row ${state.currentTab === 'uncategorized' ? 'active' : ''}" data-id="uncategorized" data-name="미분류">
          <div class="col-tree-left">
            <span class="col-tree-arrow invisible">${iconHtml('chevron-right', 'width="14" height="14"')}</span>
            <span class="col-tree-icon">${iconHtml('bookmark-off', 'width="16" height="16"')}</span>
            <span class="col-tree-name">미분류</span>
          </div>
          <span class="col-tree-count">${uncatCount}</span>
        </div>

        <div class="col-tree-divider"></div>

        ${treeHtml || '<p class="sheet-empty-hint">생성된 컬렉션이 없습니다</p>'}
      </div>
    `;

    openBottomSheet('컬렉션', bodyHtml);

    const btnToggleSub = document.getElementById('btnToggleSubcolMobile');
    if (btnToggleSub) {
      btnToggleSub.addEventListener('click', () => {
        const nextState = !(state.settings?.include_subcollections !== false);
        if (!state.settings) state.settings = {};
        state.settings.include_subcollections = nextState;
        try { localStorage.setItem(SUBCOL_STORAGE_KEY, nextState ? 'true' : 'false'); } catch (_) {}
        M.applyFiltersAndRender();
        openCollectionSheet();
      });
    }

    const treeContainer = el.sheetBody ? el.sheetBody.querySelector('.col-tree-container') : null;
    if (treeContainer) {
      treeContainer.addEventListener('click', (e) => {
        const arrowBtn = e.target.closest('[data-action="toggle-expand"]');
        if (arrowBtn) {
          e.stopPropagation();
          const colId = parseInt(arrowBtn.dataset.id, 10);
          const childrenBox = document.getElementById(`children-${colId}`);
          if (!childrenBox) return;

          const isExpanded = state.expandedColIds.has(colId);
          if (isExpanded) {
            state.expandedColIds.delete(colId);
            arrowBtn.classList.remove('expanded');
            childrenBox.classList.add('hidden');
          } else {
            state.expandedColIds.add(colId);
            arrowBtn.classList.add('expanded');
            childrenBox.classList.remove('hidden');
          }
          return;
        }

        const row = e.target.closest('.col-tree-row');
        if (row) {
          if (typeof M.closeMobileSettingsView === 'function') {
            M.closeMobileSettingsView();
          }
          if (typeof M.closeMobileSearchView === 'function') {
            M.closeMobileSearchView();
          }
          const colId = row.dataset.id;
          if (colId === 'all') {
            state.currentTab = 'all';
            state.lastFeedTab = 'all';
            state.shelfScope = 'all';
            state.activeCollectionId = null;
            state.activeCollectionName = '';
            state.activeCollectionIcon = '';
          } else if (colId === 'uncategorized') {
            state.currentTab = 'uncategorized';
            state.lastFeedTab = 'uncategorized';
            state.activeCollectionId = null;
            state.activeCollectionName = '';
            state.activeCollectionIcon = '';
          } else {
            const parsedId = parseInt(colId, 10);
            const colObj = typeof M.findCollectionById === 'function' ? M.findCollectionById(parsedId) : null;
            state.currentTab = 'collection';
            state.lastFeedTab = 'collection';
            state.shelfScope = 'all';
            state.activeCollectionId = parsedId;
            state.activeCollectionName = row.dataset.name || (colObj && colObj.name) || '컬렉션';
            state.activeCollectionIcon = (colObj && colObj.icon) || '';
            state.searchCollectionDismissedKey = '';
          }
          M.updateBottomNavTabs();
          closeBottomSheet();
          M.applyFiltersAndRender();
        }
      });
    }
  }

  function buildCollectionOptionsFlat() {
    const childrenMap = {};
    (state.collections || []).forEach(c => {
      const pId = c.parent_id;
      if (!childrenMap[pId]) childrenMap[pId] = [];
      childrenMap[pId].push(c);
    });
    const out = [];
    function walk(parentId, depth) {
      (childrenMap[parentId] || []).forEach(col => {
        const prefix = depth > 0 ? `${'\u00A0'.repeat(depth * 2)}└ ` : '';
        out.push({ id: col.id, label: `${prefix}${col.name || ''}`, rawName: col.name || '' });
        walk(col.id, depth + 1);
      });
    }
    walk(null, 0);
    return out;
  }

  function openUploadPdfSheet() {
    if (state.isReadOnly || (typeof Core.hasCapability === 'function' && !Core.hasCapability('upload_pdf'))) {
      M.showMobileToast('읽기 전용 권한에서는 PDF를 추가할 수 없습니다.', 'warning');
      return;
    }
    const colOpts = buildCollectionOptionsFlat();
    const defaultColId = (state.currentTab === 'collection' && state.activeCollectionId !== null)
      ? String(state.activeCollectionId)
      : '';
    const optionsHtml = colOpts.map(opt => (
      `<option value="${opt.id}" ${defaultColId === String(opt.id) ? 'selected' : ''}>${escapeHtml(opt.label)}</option>`
    )).join('');

    const bodyHtml = `
      <div class="upload-sheet-wrap">
        <input type="file" id="mobileUploadFileInput" accept=".pdf,application/pdf" multiple class="hidden">
        <button type="button" id="btnPickUploadFiles" class="upload-drop-btn">
          ${iconHtml('upload', 'width="20" height="20"')}
          <span class="upload-drop-title">PDF 파일 선택</span>
        </button>

        <div id="mobileUploadFileList" class="upload-file-list hidden"></div>

        <div class="sheet-field-card">
          <label for="mobileUploadCollectionSelect" class="sheet-field-label">컬렉션</label>
          <select id="mobileUploadCollectionSelect" class="sheet-select">
            <option value="" ${defaultColId === '' ? 'selected' : ''}>미분류</option>
            ${optionsHtml}
          </select>
        </div>

        <button type="button" id="btnSubmitMobileUpload" class="sheet-open-pdf-btn" disabled>
          ${iconHtml('file-plus-corner', 'width="16" height="16"')}
          <span>업로드</span>
        </button>

        <div id="mobileUploadResultBox" class="upload-result-box hidden"></div>
      </div>
    `;

    openBottomSheet('새 PDF 추가', bodyHtml);

    const fileInput = document.getElementById('mobileUploadFileInput');
    const pickBtn = document.getElementById('btnPickUploadFiles');
    const fileListEl = document.getElementById('mobileUploadFileList');
    const colSelect = document.getElementById('mobileUploadCollectionSelect');
    const submitBtn = document.getElementById('btnSubmitMobileUpload');
    const resultBox = document.getElementById('mobileUploadResultBox');
    let selectedFiles = [];

    function renderSelectedFiles() {
      if (!fileListEl || !submitBtn) return;
      if (selectedFiles.length === 0) {
        fileListEl.classList.add('hidden');
        fileListEl.innerHTML = '';
        submitBtn.disabled = true;
        return;
      }
      fileListEl.classList.remove('hidden');
      fileListEl.innerHTML = selectedFiles.map(f => `
        <div class="upload-file-item">
          <span class="upload-file-name">${escapeHtml(f.name)}</span>
          <span class="upload-file-size">${escapeHtml(M.formatFileSize(f.size))}</span>
        </div>
      `).join('');
      submitBtn.disabled = false;
    }

    if (pickBtn && fileInput) {
      pickBtn.addEventListener('click', () => fileInput.click());
      fileInput.addEventListener('change', () => {
        selectedFiles = Array.from(fileInput.files || []).filter(f => f.name && f.name.toLowerCase().endsWith('.pdf'));
        if (fileInput.files && fileInput.files.length > 0 && selectedFiles.length === 0) {
          M.showMobileToast('PDF 파일만 업로드할 수 있습니다.', 'error');
        }
        renderSelectedFiles();
      });
    }

    if (submitBtn) {
      submitBtn.addEventListener('click', async () => {
        if (!selectedFiles.length) return;
        submitBtn.disabled = true;
        submitBtn.textContent = '업로드 중...';
        if (resultBox) {
          resultBox.classList.add('hidden');
          resultBox.innerHTML = '';
        }

        const formData = new FormData();
        selectedFiles.forEach(f => formData.append('files', f));
        if (colSelect && colSelect.value) {
          formData.append('collection_id', colSelect.value);
        }

        try {
          const res = await fetch('/api/upload', {
            method: 'POST',
            body: formData
          });
          const data = await res.json().catch(() => ({}));
          if (!res.ok) {
            throw new Error(data.detail || '업로드에 실패했습니다.');
          }

          await M.loadCollections();
          await M.loadPapers();

          if (resultBox) {
            let extraBtnHtml = '';
            let targetPaperId = null;

            if (data.count === 1 && Array.isArray(data.files) && data.files[0]) {
              const fn = data.files[0];
              const newlyAdded = (state.allPapers || []).find(p => p.filename === fn);
              if (newlyAdded) {
                targetPaperId = newlyAdded.id;
                extraBtnHtml = `
                  <button type="button" class="sheet-detail-entry-btn upload-result-cta" id="btnUploadGoDetail">
                    <span>상세 보기</span>
                    ${iconHtml('arrow-right', 'width="15" height="15"')}
                  </button>
                `;
              }
            } else if (data.count === 0 && Array.isArray(data.skipped_files) && data.skipped_files.length === 1 && data.skipped_files[0].existing_id) {
              targetPaperId = data.skipped_files[0].existing_id;
              extraBtnHtml = `
                <button type="button" class="sheet-detail-entry-btn upload-result-cta" id="btnUploadGoDetail">
                  <span>기존 글 보기</span>
                  ${iconHtml('arrow-right', 'width="15" height="15"')}
                </button>
              `;
            }

            resultBox.innerHTML = `
              <p class="upload-result-msg">${escapeHtml(data.message || '업로드 완료')}</p>
              ${extraBtnHtml}
            `;
            resultBox.classList.remove('hidden');
            refreshIcons(resultBox);

            const goBtn = document.getElementById('btnUploadGoDetail');
            if (goBtn && targetPaperId) {
              goBtn.addEventListener('click', () => {
                closeBottomSheet({ replaceHistory: true });
                M.openMobileDetailView(targetPaperId);
              });
            }
          }

          selectedFiles = [];
          if (fileInput) fileInput.value = '';
          renderSelectedFiles();
          submitBtn.innerHTML = `${iconHtml('file-plus-corner', 'width="16" height="16"')}<span>업로드</span>`;
          refreshIcons(submitBtn);
        } catch (err) {
          M.showMobileToast((err && err.message) || '업로드 중 오류가 발생했습니다.', 'error');
          submitBtn.disabled = false;
          submitBtn.innerHTML = `${iconHtml('file-plus-corner', 'width="16" height="16"')}<span>업로드</span>`;
          refreshIcons(submitBtn);
        }
      });
    }
  }

  function openPaperCollectionsAssignSheet(paperId) {
    if (state.isReadOnly || (typeof Core.hasCapability === 'function' && !Core.hasCapability('edit_biblio'))) {
      M.showMobileToast('읽기 전용 권한에서는 컬렉션을 변경할 수 없습니다.', 'warning');
      return;
    }
    const paper = M.findMobilePaper(paperId);
    if (!paper) return;
    const assignedIds = new Set((paper.collections || []).map(c => Number(c.id)));
    const colOpts = buildCollectionOptionsFlat();

    const listHtml = colOpts.map(opt => {
      const checked = assignedIds.has(Number(opt.id)) ? 'checked' : '';
      return `
        <label class="assign-col-item">
          <input type="checkbox" class="assign-col-checkbox" value="${opt.id}" ${checked}>
          <span class="assign-col-name">${escapeHtml(opt.label)}</span>
        </label>
      `;
    }).join('');

    const bodyHtml = `
      <div class="assign-col-wrap">
        <div class="assign-col-list">
          ${listHtml || '<p class="sheet-empty-hint">생성된 컬렉션이 없습니다</p>'}
        </div>
        <button type="button" id="btnSaveMobileColAssign" class="sheet-open-pdf-btn">
          ${iconHtml('check', 'width="16" height="16"')}
          <span>저장</span>
        </button>
      </div>
    `;

    openBottomSheet('소속 컬렉션 변경', bodyHtml);

    const saveBtn = document.getElementById('btnSaveMobileColAssign');
    if (saveBtn) {
      saveBtn.addEventListener('click', async () => {
        const selectedIds = Array.from(el.sheetBody.querySelectorAll('.assign-col-checkbox:checked'))
          .map(chk => parseInt(chk.value, 10))
          .filter(n => !Number.isNaN(n));
        saveBtn.disabled = true;
        saveBtn.textContent = '저장 중...';
        try {
          const res = await fetch(`/api/papers/${paperId}/collections`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ collection_ids: selectedIds })
          });
          const data = await res.json().catch(() => ({}));
          if (!res.ok) throw new Error(data.detail || '컬렉션 저장 실패');

          M.syncPaperAcrossState({ id: paperId, collections: data.collections || [] });
          await M.loadCollections();
          M.applyFiltersAndRender();
          if (state.activeFullDetailPaper && Number(state.activeFullDetailPaper.id) === Number(paperId)) {
            M.refreshMobileDetailViewIfOpen(paperId);
          }
          closeBottomSheet();
          M.showMobileToast('소속 컬렉션이 저장되었습니다.', 'success');
        } catch (err) {
          M.showMobileToast((err && err.message) || '컬렉션 변경 실패', 'error');
          saveBtn.disabled = false;
          saveBtn.innerHTML = `${iconHtml('check', 'width="16" height="16"')}<span>저장</span>`;
          refreshIcons(saveBtn);
        }
      });
    }
  }

  function openMobilePaperActionsSheet(paperId) {
    const paper = M.findMobilePaper(paperId);
    if (!paper) return;
    const isHidden = Boolean(paper.is_hidden);
    const hasCap = (cap) => (typeof Core.hasCapability === 'function' ? Core.hasCapability(cap) : true);
    const canExport = hasCap('export_library');
    const canEdit = hasCap('edit_biblio');
    const canSoftDel = hasCap('soft_delete');

    const bodyHtml = `
      <div class="sheet-item-list">
        <button type="button" class="sheet-item-btn" id="btnActionCopyCitation">
          <div class="sheet-item-left">
            ${iconHtml('copy', 'width="16" height="16"')}
            <span>서지정보 복사</span>
          </div>
        </button>

        ${canExport ? `
        <button type="button" class="sheet-item-btn" id="btnActionSharePdf" ${paper.is_missing ? 'disabled' : ''}>
          <div class="sheet-item-left">
            ${iconHtml('share-2', 'width="16" height="16"')}
            <span>PDF 공유</span>
          </div>
        </button>
        <button type="button" class="sheet-item-btn" id="btnActionDownloadPdf" ${paper.is_missing ? 'disabled' : ''}>
          <div class="sheet-item-left">
            ${iconHtml('download', 'width="16" height="16"')}
            <span>PDF 다운로드</span>
          </div>
        </button>` : ''}

        ${canEdit ? `
        <button type="button" class="sheet-item-btn" id="btnActionAssignCol">
          <div class="sheet-item-left">
            ${iconHtml('bookmark', 'width="16" height="16"')}
            <span>소속 컬렉션 변경</span>
          </div>
          ${iconHtml('chevron-right', 'width="15" height="15"')}
        </button>

        <button type="button" class="sheet-item-btn" id="btnActionEditMeta">
          <div class="sheet-item-left">
            ${iconHtml('square-pen', 'width="16" height="16"')}
            <span>서지정보 수정</span>
          </div>
          ${iconHtml('chevron-right', 'width="15" height="15"')}
        </button>

        <button type="button" class="sheet-item-btn" id="btnActionToggleHidden">
          <div class="sheet-item-left">
            ${iconHtml(isHidden ? 'eye' : 'eye-off', 'width="16" height="16"')}
            <span>${isHidden ? '글 숨김 해제' : '글 숨기기'}</span>
          </div>
        </button>` : ''}

        ${canSoftDel ? `
        <button type="button" class="sheet-item-btn sheet-item-danger" id="btnActionMoveToTrash">
          <div class="sheet-item-left">
            ${iconHtml('trash-2', 'width="16" height="16"')}
            <span>휴지통으로 이동</span>
          </div>
        </button>

        <div id="mobileTrashConfirmBox" class="trash-confirm-box hidden">
          <p class="trash-confirm-text">이 글을 휴지통으로 이동할까요?</p>
          <div class="trash-confirm-actions">
            <button type="button" class="btn btn-secondary" id="btnCancelMobileTrash">취소</button>
            <button type="button" class="btn btn-danger-solid" id="btnConfirmMobileTrash">휴지통으로 이동</button>
          </div>
        </div>` : ''}
      </div>
    `;

    openBottomSheet('글 관리', bodyHtml);

    const btnCite = document.getElementById('btnActionCopyCitation');
    if (btnCite) {
      btnCite.addEventListener('click', async () => {
        closeBottomSheet();
        await M.copyPaperCitation(paperId);
      });
    }

    const btnShare = document.getElementById('btnActionSharePdf');
    if (btnShare) {
      btnShare.addEventListener('click', () => {
        closeBottomSheet();
        if (typeof M.sharePaperPdf === 'function') M.sharePaperPdf(paperId, paper.filename);
        else M.downloadOrSharePaperPdf(paperId, paper.filename);
      });
    }

    const btnDl = document.getElementById('btnActionDownloadPdf');
    if (btnDl) {
      btnDl.addEventListener('click', () => {
        closeBottomSheet();
        M.downloadOrSharePaperPdf(paperId, paper.filename);
      });
    }

    const btnCol = document.getElementById('btnActionAssignCol');
    if (btnCol) {
      btnCol.addEventListener('click', () => openPaperCollectionsAssignSheet(paperId));
    }

    const btnEdit = document.getElementById('btnActionEditMeta');
    if (btnEdit) {
      btnEdit.addEventListener('click', () => {
        closeBottomSheet({ replaceHistory: true });
        M.openMobileEditMetaView(paperId);
      });
    }

    const btnHidden = document.getElementById('btnActionToggleHidden');
    if (btnHidden) {
      btnHidden.addEventListener('click', async () => {
        if (state.isReadOnly || (typeof Core.hasCapability === 'function' && !Core.hasCapability('edit_biblio'))) {
          M.showMobileToast('읽기 전용 권한에서는 숨김 상태를 변경할 수 없습니다.', 'warning');
          return;
        }
        btnHidden.disabled = true;
        try {
          const res = await fetch(`/api/papers/${paperId}/hidden`, {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({})
          });
          const data = await res.json().catch(() => ({}));
          if (!res.ok) throw new Error(data.detail || '숨김 상태 변경 실패');

          const newHidden = Boolean(data.is_hidden);
          M.syncPaperAcrossState({ id: paperId, is_hidden: newHidden ? 1 : 0 });
          await M.loadPapers();
          if (state.currentTab === 'search' && typeof M.runMobileServerSearch === 'function') {
            M.runMobileServerSearch(state.searchQuery);
          }
          if (newHidden) {
            closeBottomSheet({ skipHistory: true });
            M.closeMobileDetailView({ skipHistory: true });
            if (typeof M.popOverlayHistoryLayers === 'function') {
              M.popOverlayHistoryLayers(['sheet', 'detail']);
            }
            M.showMobileToast('글을 숨겼습니다.', 'success');
          } else {
            closeBottomSheet();
            M.refreshMobileDetailViewIfOpen(paperId);
            M.showMobileToast('글 숨김을 해제했습니다.', 'success');
          }
        } catch (err) {
          M.showMobileToast((err && err.message) || '숨김 처리 실패', 'error');
          btnHidden.disabled = false;
        }
      });
    }

    const btnTrash = document.getElementById('btnActionMoveToTrash');
    const confirmBox = document.getElementById('mobileTrashConfirmBox');
    const btnCancelTrash = document.getElementById('btnCancelMobileTrash');
    const btnConfirmTrash = document.getElementById('btnConfirmMobileTrash');

    if (btnTrash && confirmBox) {
      btnTrash.addEventListener('click', () => {
        if (state.isReadOnly) {
          M.showMobileToast('읽기 전용 서재에서는 글을 삭제할 수 없습니다.', 'warning');
          return;
        }
        confirmBox.classList.remove('hidden');
      });
    }
    if (btnCancelTrash && confirmBox) {
      btnCancelTrash.addEventListener('click', () => {
        confirmBox.classList.add('hidden');
      });
    }
    if (btnConfirmTrash) {
      btnConfirmTrash.addEventListener('click', async () => {
        btnConfirmTrash.disabled = true;
        btnConfirmTrash.textContent = '이동 중...';
        try {
          const res = await fetch(`/api/papers/${paperId}?permanent=false`, {
            method: 'DELETE'
          });
          const data = await res.json().catch(() => ({}));
          if (!res.ok) throw new Error(data.detail || '휴지통 이동 실패');

          M.removePaperFromState(paperId);
          await M.loadCollections();
          M.applyFiltersAndRender();
          if (state.currentTab === 'search' && typeof M.renderMobileSearchResults === 'function') {
            M.renderMobileSearchResults();
          }
          closeBottomSheet({ skipHistory: true });
          M.closeMobileDetailView({ skipHistory: true });
          if (typeof M.popOverlayHistoryLayers === 'function') {
            M.popOverlayHistoryLayers(['sheet', 'detail']);
          }
          M.showMobileToast('글을 휴지통으로 이동했습니다.', 'success', 5500, {
            label: '실행 취소',
            onClick: async () => {
              try {
                const restoreRes = await fetch(`/api/papers/${paperId}/restore`, { method: 'POST' });
                if (!restoreRes.ok) throw new Error('복원 실패');
                await M.loadCollections();
                await M.loadPapers();
                if (state.currentTab === 'search' && typeof M.runMobileServerSearch === 'function') {
                  M.runMobileServerSearch(state.searchQuery);
                }
                M.showMobileToast('휴지통 이동을 취소했습니다.', 'info');
              } catch (_) {
                M.showMobileToast('복원에 실패했습니다.', 'error');
              }
            }
          });
        } catch (err) {
          M.showMobileToast((err && err.message) || '휴지통 이동 실패', 'error');
          btnConfirmTrash.disabled = false;
          btnConfirmTrash.textContent = '휴지통으로 이동';
        }
      });
    }
  }

  Object.assign(M, {
    openBottomSheet,
    closeBottomSheet,
    togglePaperMarker,
    bindDeepLinksInContainer,
    shouldQueryPaperSearchHits,
    renderHitSegmentsHtml,
    renderSearchHitsInto,
    openPaperDetailSheet,
    openSortSheet,
    openUploadPdfSheet,
    openPaperCollectionsAssignSheet,
    openMobilePaperActionsSheet,
    openVaultSheet,
    switchVault,
    openCollectionSheet,
    openSettingsSheet: () => {
      if (typeof M.openMobileSettingsView === 'function') {
        M.openMobileSettingsView();
      }
    },
  });
})(window);
