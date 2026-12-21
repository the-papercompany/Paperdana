/**
 * Paperdana Mobile WebApp — Dedicated Full-Page Search View (#mobileSearchView)
 * Features:
 *   · Collection-linked search banner ([○○ 안에서 검색 중 ×]) with 1-tap dismiss
 *   · One-tap prefix chips (저자:, 연도:, 학술지:, 본문:, 주석:, 메모:, 유형:)
 *   · Recent searches (localStorage) + Multi-marker AND/OR + Scope toggle
 *   · Live snippet-direct result cards via GET /api/papers + GET /api/fulltext/passages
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
    getMemoSearchTerms,
    getReaderHighlightTerms,
    isMemoHit,
    formatAuthorDisplay,
    formatYearDisplay,
    formatCardVenue,
    renderCollectionIconHtml,
    findCollectionById,
    setSearchScope,
    readRecentSearches,
    addRecentSearch,
    removeRecentSearch,
    clearRecentSearches,
  } = M;

  let searchDebounceTimer = null;
  let searchAbortController = null;
  let searchSeq = 0;
  const SEARCH_CHUNK_SIZE = 25;
  const PASSAGES_PAGE_SIZE = 30;
  let searchRenderedCount = 0;
  let searchPassagesOffset = 0;
  let searchPassagesHasMore = false;
  let searchPassagesLoading = false;
  let searchSentinelEl = null;
  let searchSentinelObserver = null;

  function clearSearchDebounce() {
    if (searchDebounceTimer) {
      clearTimeout(searchDebounceTimer);
      searchDebounceTimer = null;
    }
  }

  function abortOngoingSearch() {
    clearSearchDebounce();
    if (searchAbortController) {
      searchAbortController.abort();
      searchAbortController = null;
    }
  }

  function hasActiveSearchFilter() {
    return Boolean((state.searchQuery || '').trim()) || (state.selectedMarkers && state.selectedMarkers.size > 0);
  }

  function syncSearchCollectionContext(opts = {}) {
    if (opts.preserveCollection === false) {
      state.searchCollectionId = null;
      state.searchCollectionName = '';
      state.searchCollectionIcon = '';
      renderSearchCollectionBanner();
      return;
    }

    if (state.activeCollectionId !== null && Number(state.activeCollectionId) > 0) {
      const colKey = String(state.activeCollectionId);
      if (state.searchCollectionDismissedKey !== colKey) {
        const colObj = findCollectionById(state.activeCollectionId);
        state.searchCollectionId = Number(state.activeCollectionId);
        state.searchCollectionName = state.activeCollectionName || (colObj && colObj.name) || '컬렉션';
        state.searchCollectionIcon = state.activeCollectionIcon || (colObj && colObj.icon) || 'folder-open';
      } else {
        state.searchCollectionId = null;
        state.searchCollectionName = '';
        state.searchCollectionIcon = '';
      }
    } else {
      state.searchCollectionId = null;
      state.searchCollectionName = '';
      state.searchCollectionIcon = '';
    }
    renderSearchCollectionBanner();
  }

  function renderSearchCollectionBanner() {
    if (!el.mobileSearchCollectionBanner) return;
    if (state.searchCollectionId && Number(state.searchCollectionId) > 0) {
      if (el.mobileSearchCollectionIcon) {
        el.mobileSearchCollectionIcon.innerHTML = renderCollectionIconHtml(state.searchCollectionIcon || 'folder-open', 14);
      }
      if (el.mobileSearchCollectionText) {
        el.mobileSearchCollectionText.textContent = `${state.searchCollectionName || '컬렉션'} 안에서 검색 중`;
      }
      el.mobileSearchCollectionBanner.classList.remove('hidden');
      refreshIcons(el.mobileSearchCollectionBanner);
    } else {
      el.mobileSearchCollectionBanner.classList.add('hidden');
    }
  }

  function renderRecentSearches() {
    if (!el.mobileRecentSearches) return;
    if (hasActiveSearchFilter()) {
      el.mobileRecentSearches.classList.add('hidden');
      el.mobileRecentSearches.innerHTML = '';
      return;
    }

    const recent = readRecentSearches();
    el.mobileRecentSearches.classList.remove('hidden');
    if (recent.length === 0) {
      el.mobileRecentSearches.innerHTML = `
        <div class="search-empty-guide">
          ${iconHtml('search', 'width="28" height="28" class="search-guide-icon"')}
          <p class="search-guide-title">최근 검색어가 없습니다</p>
        </div>
      `;
      refreshIcons(el.mobileRecentSearches);
      return;
    }

    const itemsHtml = recent.map(term => `
      <div class="recent-search-item">
        <button type="button" class="recent-search-trigger" data-recent-query="${escapeHtml(term)}">
          ${iconHtml('history', 'width="14" height="14"')}
          <span>${escapeHtml(term)}</span>
        </button>
        <button type="button" class="recent-search-remove" data-remove-recent="${escapeHtml(term)}" aria-label="최근 검색어 삭제">
          ${iconHtml('x', 'width="13" height="13"')}
        </button>
      </div>
    `).join('');

    el.mobileRecentSearches.innerHTML = `
      <div class="recent-searches-header">
        <span class="recent-searches-title">최근 검색어</span>
        <button type="button" class="recent-searches-clear" id="btnClearAllRecentSearches">전체 지우기</button>
      </div>
      <div class="recent-searches-list">${itemsHtml}</div>
    `;
    refreshIcons(el.mobileRecentSearches);
  }

  function buildSearchQueryParams(trimmedQuery) {
    const params = new URLSearchParams();
    if (trimmedQuery) {
      params.set('search', trimmedQuery);
      params.set('search_scope', state.searchScope || 'all');
    }
    if (state.sortBy) {
      params.set('sort', state.sortBy);
    }
    const markers = Array.from(state.selectedMarkers || []);
    if (markers.length > 0) {
      params.set('markers', markers.join(','));
      params.set('marker_mode', state.markerMode || 'and');
    }
    if (state.searchCollectionId && Number(state.searchCollectionId) > 0) {
      params.set('collection_id', String(state.searchCollectionId));
      const incSub = state.settings?.include_subcollections !== false;
      params.set('include_subcollections', incSub ? 'true' : 'false');
    }
    const hMode = typeof M.getEffectiveHiddenMode === 'function' ? M.getEffectiveHiddenMode() : 'off';
    if (hMode === 'only') params.set('only_hidden', 'true');
    else if (hMode === 'show') params.set('include_hidden', 'true');
    return params;
  }

  function shouldFetchPassages(trimmedQuery) {
    if (!trimmedQuery) return false;
    if (state.searchScope === 'all') return true;
    return /(?:^|\s)(?:body|본문|annot|주석|memo|메모|notes?|n):/i.test(trimmedQuery);
  }

  function renderSearchResultCardHtml(paper) {
    const q = String(state.searchQuery || '').trim();
    const metaSpec = (q && Core && typeof Core.parseMetaHighlightSpec === 'function')
      ? Core.parseMetaHighlightSpec(q)
      : null;
    const hlMeta = (rawText, fieldName) => {
      const str = rawText === null || rawText === undefined ? '' : String(rawText);
      if (!str) return { html: '', attrs: '' };
      if (metaSpec && metaSpec.active && typeof Core.getMetaHighlightTerms === 'function' && typeof Core.highlightMetaTextHtml === 'function') {
        const terms = Core.getMetaHighlightTerms(metaSpec, fieldName);
        if (terms.length) {
          const res = Core.highlightMetaTextHtml(str, terms);
          if (res.hasHit) {
            return {
              html: res.html,
              attrs: ` data-meta-hl-field="${fieldName}" data-meta-hl-raw="${escapeHtml(str)}"`
            };
          }
        }
      }
      return { html: escapeHtml(str), attrs: '' };
    };

    const rawTitle = paper.title || paper.filename || '제목 없음';
    const titleHl = hlMeta(rawTitle, paper.title ? 'title' : 'filename');
    const rawAuthor = typeof paper.authors === 'string' ? paper.authors.trim() : '';
    const isUnkAuthor = (Core && typeof Core.isUnknownAuthorValue === 'function')
      ? Core.isUnknownAuthorValue(rawAuthor)
      : (!rawAuthor || rawAuthor.toLowerCase() === 'unknown' || rawAuthor === '저자 미상' || rawAuthor === '(저자 미상)');
    const authorHl = isUnkAuthor ? { html: formatAuthorDisplay(paper.authors), attrs: '' } : hlMeta(rawAuthor, 'authors');
    const rawYear = paper.year !== null && paper.year !== undefined ? String(paper.year).trim() : '';
    const isUnkYear = !rawYear || rawYear.toLowerCase() === 'unknown' || rawYear === '미상' || rawYear === '연도 미상' || rawYear === '(연도 미상)';
    const yearHl = isUnkYear ? { html: formatYearDisplay(paper.year), attrs: '' } : hlMeta(rawYear, 'year');
    const rawVenue = formatCardVenue(paper);
    const journalHl = rawVenue ? hlMeta(rawVenue, 'journal') : { html: '', attrs: '' };

    const statusBadgesHtml = typeof M.buildStatusBadgesHtml === 'function' ? M.buildStatusBadgesHtml(paper) : '';
    const customMarkersHtml = typeof M.buildCustomMarkersHtml === 'function' ? M.buildCustomMarkersHtml(paper) : '';
    const sysIndicatorsHtml = typeof M.buildSystemIndicatorsHtml === 'function' ? M.buildSystemIndicatorsHtml(paper) : '';
    const extraCls = `${paper.is_missing ? ' card-missing' : ''}${paper.is_hidden ? ' card-hidden' : ''}`;

    const passage = state.searchPassagesMap ? state.searchPassagesMap.get(Number(paper.id)) : null;
    const hits = (passage && Array.isArray(passage.hits)) ? passage.hits.slice(0, 3) : [];
    const hlTerms = getReaderHighlightTerms(state.searchQuery || '');

    let snippetsHtml = '';
    if (hits.length > 0 && typeof M.renderHitSegmentsHtml === 'function') {
      const rowsHtml = hits.map(h => {
        const source = h.source || h.kind || 'body';
        const isMemo = source === 'memo';
        const isAnnot = source === 'annot';
        const pageNum = parseInt(h.page, 10) || 1;
        const pageDisp = escapeHtml(h.logical_page || String(pageNum));
        const snippetHtml = M.renderHitSegmentsHtml(h.segments, h.snippet || '', hlTerms);
        const pageLabelHtml = isMemo
          ? `${iconHtml('notepad-text', 'width="11" height="11"')}<span>메모</span>`
          : (isAnnot
            ? `<span class="ft-annot-dot"></span><span>${pageDisp}쪽</span>`
            : `<span>${pageDisp}쪽</span>`);
        return `
          <button type="button" class="search-snippet-item${h.same_page === false ? ' is-split' : ''}" data-snippet-paper-id="${paper.id}" data-hit-source="${escapeHtml(source)}" data-hit-page="${pageNum}">
            <span class="sheet-hit-page${isAnnot ? ' is-annot' : ''}${isMemo ? ' is-memo' : ''}">${pageLabelHtml}</span>
            <span class="sheet-hit-snippet">${snippetHtml}</span>
          </button>
        `;
      }).join('');

      const moreHtml = passage && passage.more
        ? `<button type="button" class="search-snippet-more-btn" data-snippet-more-id="${paper.id}">일치 내용 더보기</button>`
        : '';

      snippetsHtml = `<div class="search-result-snippets">${rowsHtml}${moreHtml}</div>`;
    }

    return `
      <article class="search-result-card${extraCls}" data-search-card-id="${paper.id}">
        <div class="search-result-main" data-paper-id="${paper.id}" role="button" tabindex="0">
          <div class="list-row-top">
            <div class="list-title-left">
              ${statusBadgesHtml ? `<div class="list-col-status">${statusBadgesHtml}</div>` : ''}
              <div class="list-col-title">
                <span class="list-title-text"${titleHl.attrs}>${titleHl.html}</span>
              </div>
            </div>
            ${customMarkersHtml ? `<div class="list-title-right"><div class="list-col-markers">${customMarkersHtml}</div></div>` : ''}
          </div>
          <div class="list-row-bottom">
            <div class="list-meta-left">
              <span class="list-col-author"${authorHl.attrs}>${authorHl.html}</span>
              <span class="list-meta-sep">•</span>
              <span class="list-col-year"${yearHl.attrs}>${yearHl.html}</span>
              ${rawVenue ? `<span class="list-meta-sep">•</span><span class="list-col-journal"${journalHl.attrs}>${journalHl.html}</span>` : ''}
            </div>
            ${sysIndicatorsHtml ? `<div class="list-meta-right"><div class="card-system-indicators">${sysIndicatorsHtml}</div></div>` : ''}
          </div>
        </div>
        ${snippetsHtml}
      </article>
    `;
  }

  function ensureSearchSentinel() {
    if (!el.mobileSearchResults || !el.mobileSearchResults.parentNode) return null;
    if (!searchSentinelEl) {
      searchSentinelEl = document.createElement('div');
      searchSentinelEl.id = 'mobileSearchSentinel';
      searchSentinelEl.className = 'feed-sentinel hidden';
      el.mobileSearchResults.insertAdjacentElement('afterend', searchSentinelEl);
    }
    if (!searchSentinelObserver && 'IntersectionObserver' in global) {
      searchSentinelObserver = new IntersectionObserver((entries) => {
        if (!entries[0] || !entries[0].isIntersecting) return;
        const papers = Array.isArray(state.serverSearchPapers) ? state.serverSearchPapers : [];
        if (searchRenderedCount < papers.length) {
          renderMobileSearchResults(true);
        }
      }, { rootMargin: '240px 0px' });
      searchSentinelObserver.observe(searchSentinelEl);
    }
    return searchSentinelEl;
  }

  async function loadMoreSearchPassagesIfNeeded(mySeq) {
    if (mySeq !== undefined && mySeq !== searchSeq) return;
    const trimmed = String(state.searchQuery || '').trim();
    if (!trimmed || !shouldFetchPassages(trimmed) || !searchPassagesHasMore || searchPassagesLoading) return;
    if (searchRenderedCount <= searchPassagesOffset) return;
    searchPassagesLoading = true;
    try {
      const params = buildSearchQueryParams(trimmed);
      params.set('offset', String(searchPassagesOffset));
      params.set('limit', String(PASSAGES_PAGE_SIZE));
      const res = await fetch(`/api/fulltext/passages?${params.toString()}`, {
        signal: searchAbortController ? searchAbortController.signal : undefined
      });
      if (mySeq !== searchSeq || !res.ok) return;
      const data = await res.json().catch(() => null);
      if (mySeq !== searchSeq || !data || !Array.isArray(data.items)) return;

      const items = data.items;
      searchPassagesOffset += items.length;
      searchPassagesHasMore = Boolean(data.has_more || items.length >= PASSAGES_PAGE_SIZE);

      const updatedIds = [];
      items.forEach(item => {
        const pid = Number(item.paper_id || (item.paper && item.paper.id) || 0);
        if (pid > 0) {
          state.searchPassagesMap.set(pid, item);
          updatedIds.push(pid);
        }
      });

      // 이미 렌더링된 카드 중 스니펫이 새로 도착한 카드만 부분 갱신
      if (mySeq === searchSeq && el.mobileSearchResults && updatedIds.length > 0) {
        const papers = Array.isArray(state.serverSearchPapers) ? state.serverSearchPapers : [];
        const byId = new Map(papers.map(p => [Number(p.id), p]));
        updatedIds.forEach(pid => {
          const cardEl = el.mobileSearchResults.querySelector(`.search-result-card[data-search-card-id="${pid}"]`);
          const paperObj = byId.get(pid);
          if (cardEl && paperObj && !cardEl.querySelector('.search-result-snippets')) {
            const tpl = document.createElement('template');
            tpl.innerHTML = renderSearchResultCardHtml(paperObj).trim();
            const nextCard = tpl.content.firstElementChild;
            if (nextCard) {
              cardEl.replaceWith(nextCard);
              refreshIcons(nextCard);
            }
          }
        });
      }
    } catch (_) {
      // AbortError 등은 무시
    } finally {
      searchPassagesLoading = false;
    }
  }

  function renderMobileSearchResults(append = false) {
    if (!el.mobileSearchResults) return;
    if (typeof M.updateSearchActiveDot === 'function') M.updateSearchActiveDot();
    const sentinel = ensureSearchSentinel();

    if (!hasActiveSearchFilter()) {
      el.mobileSearchResults.innerHTML = '';
      searchRenderedCount = 0;
      if (sentinel) sentinel.classList.add('hidden');
      if (el.mobileSearchStatusRow) el.mobileSearchStatusRow.classList.add('hidden');
      if (el.mobileSearchEmpty) el.mobileSearchEmpty.classList.add('hidden');
      renderRecentSearches();
      return;
    }

    if (el.mobileRecentSearches) {
      el.mobileRecentSearches.classList.add('hidden');
      el.mobileRecentSearches.innerHTML = '';
    }

    const papers = Array.isArray(state.serverSearchPapers) ? state.serverSearchPapers : [];

    if (!append) {
      el.mobileSearchResults.innerHTML = '';
      searchRenderedCount = 0;

      // Highlight memo filter chip if any matching paper has a notes hit
      const memoTerms = getMemoSearchTerms(state.searchQuery);
      const anyMemoHit = Boolean((state.searchQuery || '').trim())
        && papers.some(p => Boolean(p.notes_hit || (memoTerms.length > 0 && isMemoHit(p, memoTerms))));
      if (el.markerChipBar) {
        const memoChip = el.markerChipBar.querySelector('.marker-chip[data-marker="memo"]');
        if (memoChip) memoChip.classList.toggle('is-hit', anyMemoHit);
      }

      if (el.mobileSearchStatusRow) {
        el.mobileSearchStatusRow.classList.remove('hidden');
        if (el.mobileSearchStatusCount) el.mobileSearchStatusCount.textContent = `${papers.length}편`;
      }
    }

    if (papers.length === 0) {
      el.mobileSearchResults.innerHTML = '';
      searchRenderedCount = 0;
      if (sentinel) sentinel.classList.add('hidden');
      if (el.mobileSearchEmpty) el.mobileSearchEmpty.classList.remove('hidden');
      return;
    }

    if (el.mobileSearchEmpty) el.mobileSearchEmpty.classList.add('hidden');
    const nextChunk = papers.slice(searchRenderedCount, searchRenderedCount + SEARCH_CHUNK_SIZE);
    if (nextChunk.length > 0) {
      const tpl = document.createElement('template');
      tpl.innerHTML = nextChunk.map(renderSearchResultCardHtml).join('');
      const frag = tpl.content;
      const insertedEls = Array.from(frag.children);
      el.mobileSearchResults.appendChild(frag);
      insertedEls.forEach(node => refreshIcons(node));
      searchRenderedCount += nextChunk.length;
    }

    if (sentinel) {
      sentinel.classList.toggle('hidden', searchRenderedCount >= papers.length);
    }
    scheduleMobileSearchWindowing();
    if (append) {
      loadMoreSearchPassagesIfNeeded(searchSeq);
    }
  }

  let mobileWindowingRaf = 0;
  function scheduleMobileSearchWindowing() {
    if (!el.mobileSearchResults || !Core || typeof Core.applySmartSearchWindowing !== 'function') return;
    const q = String(state.searchQuery || '').trim();
    if (!q) return;
    if (mobileWindowingRaf) cancelAnimationFrame(mobileWindowingRaf);
    mobileWindowingRaf = requestAnimationFrame(() => {
      mobileWindowingRaf = 0;
      if (!el.mobileSearchResults) return;
      Core.applySmartSearchWindowing(el.mobileSearchResults, state.searchQuery);
    });
  }

  async function runMobileServerSearch(rawQuery, opts = {}) {
    const trimmed = String(rawQuery !== undefined ? rawQuery : (state.searchQuery || '')).trim();
    state.searchQuery = trimmed;
    const hasFilter = hasActiveSearchFilter();

    if (typeof M.updateSearchActiveDot === 'function') M.updateSearchActiveDot();

    if (!hasFilter) {
      abortOngoingSearch();
      state.serverSearchPapers = null;
      state.serverSearchQuery = '';
      state.serverSearchScope = state.searchScope;
      state.serverSearchSort = '';
      state.searchPassagesMap = new Map();
      if (el.mobileSearchLoading) el.mobileSearchLoading.classList.add('hidden');
      renderMobileSearchResults();
      return;
    }

    if (searchAbortController) {
      searchAbortController.abort();
    }
    const controller = new AbortController();
    searchAbortController = controller;
    const mySeq = ++searchSeq;

    if (el.mobileSearchLoading) el.mobileSearchLoading.classList.remove('hidden');
    if (el.mobileSearchEmpty) el.mobileSearchEmpty.classList.add('hidden');
    if (el.mobileSearchStatusRow) {
      el.mobileSearchStatusRow.classList.remove('hidden');
      if (el.mobileSearchStatusCount) el.mobileSearchStatusCount.textContent = '검색 중...';
    }

    const params = buildSearchQueryParams(trimmed);
    const papersParams = new URLSearchParams(params.toString());
    papersParams.set('summary', 'true');
    const papersUrl = `/api/papers?${papersParams.toString()}`;

    const wantPassages = shouldFetchPassages(trimmed);
    let passagesPromise = Promise.resolve(null);
    if (wantPassages) {
      const passagesParams = new URLSearchParams(params.toString());
      passagesParams.set('offset', '0');
      passagesParams.set('limit', '30');
      passagesPromise = fetch(`/api/fulltext/passages?${passagesParams.toString()}`, { signal: controller.signal })
        .then(r => (r.ok ? r.json() : null))
        .catch(() => null);
    }

    try {
      const [papersRes, passagesData] = await Promise.all([
        fetch(papersUrl, { signal: controller.signal }),
        passagesPromise,
      ]);
      if (mySeq !== searchSeq) return;
      if (!papersRes.ok) throw new Error('응답 오류: ' + papersRes.status);
      const data = await papersRes.json();
      if (mySeq !== searchSeq) return;

      state.serverSearchPapers = data.papers || [];
      state.serverSearchQuery = trimmed;
      state.serverSearchScope = state.searchScope;
      state.serverSearchSort = state.sortBy;

      const nextMap = new Map();
      const passageItems = (passagesData && Array.isArray(passagesData.items)) ? passagesData.items : [];
      passageItems.forEach(item => {
        const pid = Number(item.paper_id || (item.paper && item.paper.id) || 0);
        if (pid > 0) nextMap.set(pid, item);
      });
      state.searchPassagesMap = nextMap;
      searchPassagesOffset = passageItems.length;
      searchPassagesHasMore = Boolean(
        wantPassages && passagesData && (passagesData.has_more || passageItems.length >= PASSAGES_PAGE_SIZE)
      );
      searchPassagesLoading = false;

      if (trimmed && (opts.saveRecent || state.serverSearchPapers.length > 0)) {
        addRecentSearch(trimmed);
      }
      renderMobileSearchResults();
    } catch (e) {
      if (e && e.name === 'AbortError') return;
      console.warn('Mobile search failed:', e);
      if (mySeq !== searchSeq) return;
      state.serverSearchPapers = [];
      state.searchPassagesMap = new Map();
      renderMobileSearchResults();
    } finally {
      if (searchAbortController === controller && el.mobileSearchLoading) {
        el.mobileSearchLoading.classList.add('hidden');
      }
    }
  }

  function scheduleSearch(val) {
    clearSearchDebounce();
    state.searchQuery = val;
    if (typeof M.updateSearchActiveDot === 'function') M.updateSearchActiveDot();
    searchDebounceTimer = setTimeout(() => {
      runMobileServerSearch(val);
    }, 280);
  }

  function openMobileSearchView(opts = {}) {
    if (typeof M.closeMobileSettingsView === 'function') {
      M.closeMobileSettingsView();
    }
    if (el.feedContainer) el.feedContainer.classList.add('hidden');
    if (el.mobileSearchView) el.mobileSearchView.classList.remove('hidden');

    state.currentTab = 'search';
    syncSearchCollectionContext(opts);
    if (typeof M.updateBottomNavTabs === 'function') M.updateBottomNavTabs();
    if (typeof M.updateSearchScopeUI === 'function') M.updateSearchScopeUI();
    if (typeof M.updateMarkerChipsUI === 'function') M.updateMarkerChipsUI();

    if (typeof opts.query === 'string') {
      const cleanQ = opts.query.trim();
      state.searchQuery = cleanQ;
      if (el.mobileSearchInput) el.mobileSearchInput.value = cleanQ;
      if (el.btnClearSearchInput) el.btnClearSearchInput.classList.toggle('hidden', !cleanQ);
      runMobileServerSearch(cleanQ, { saveRecent: Boolean(cleanQ) });
    } else if (hasActiveSearchFilter()) {
      if (el.mobileSearchInput) el.mobileSearchInput.value = state.searchQuery || '';
      if (el.btnClearSearchInput) el.btnClearSearchInput.classList.toggle('hidden', !state.searchQuery);
      runMobileServerSearch(state.searchQuery || '');
    } else {
      if (el.mobileSearchInput) el.mobileSearchInput.value = '';
      if (el.btnClearSearchInput) el.btnClearSearchInput.classList.add('hidden');
      renderMobileSearchResults();
      if (opts.autoFocus !== false && el.mobileSearchInput) {
        setTimeout(() => {
          try { el.mobileSearchInput.focus(); } catch (_) {}
        }, 60);
      }
    }
    global.scrollTo(0, 0);
  }

  function closeMobileSearchView() {
    if (el.mobileSearchView) el.mobileSearchView.classList.add('hidden');
    if (el.feedContainer) el.feedContainer.classList.remove('hidden');
  }

  function insertSearchPrefix(prefix) {
    if (!el.mobileSearchInput || !prefix) return;
    const input = el.mobileSearchInput;
    const cur = input.value || '';
    const start = typeof input.selectionStart === 'number' ? input.selectionStart : cur.length;
    const end = typeof input.selectionEnd === 'number' ? input.selectionEnd : cur.length;
    const before = cur.slice(0, start);
    const after = cur.slice(end);
    const needSpace = before.length > 0 && !/\s$/.test(before);
    const insertStr = (needSpace ? ' ' : '') + prefix;
    const nextVal = before + insertStr + after;
    input.value = nextVal;
    const nextPos = before.length + insertStr.length;
    if (el.btnClearSearchInput) el.btnClearSearchInput.classList.toggle('hidden', !nextVal);
    input.focus();
    try { input.setSelectionRange(nextPos, nextPos); } catch (_) {}
    state.searchQuery = nextVal;
    if (typeof M.updateSearchActiveDot === 'function') M.updateSearchActiveDot();
  }

  function bindSearchEvents() {
    if (el.btnClearSearchCollection) {
      el.btnClearSearchCollection.addEventListener('click', () => {
        if (state.searchCollectionId) {
          state.searchCollectionDismissedKey = String(state.searchCollectionId);
        }
        state.searchCollectionId = null;
        state.searchCollectionName = '';
        state.searchCollectionIcon = '';
        renderSearchCollectionBanner();
        if (hasActiveSearchFilter()) {
          runMobileServerSearch(state.searchQuery);
        }
      });
    }

    if (el.mobileSearchInput) {
      el.mobileSearchInput.addEventListener('input', (e) => {
        const val = e.target.value;
        if (el.btnClearSearchInput) el.btnClearSearchInput.classList.toggle('hidden', !val);
        scheduleSearch(val);
      });
      el.mobileSearchInput.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          clearSearchDebounce();
          const val = el.mobileSearchInput.value.trim();
          runMobileServerSearch(val, { saveRecent: Boolean(val) });
          el.mobileSearchInput.blur();
        }
      });
    }

    if (el.btnClearSearchInput) {
      el.btnClearSearchInput.addEventListener('click', () => {
        clearSearchDebounce();
        if (el.mobileSearchInput) el.mobileSearchInput.value = '';
        el.btnClearSearchInput.classList.add('hidden');
        state.searchQuery = '';
        runMobileServerSearch('');
        if (el.mobileSearchInput) el.mobileSearchInput.focus();
      });
    }

    if (el.mobileSearchScopeSeg) {
      el.mobileSearchScopeSeg.addEventListener('click', (e) => {
        const btn = e.target.closest('[data-scope]');
        if (!btn) return;
        const nextScope = btn.dataset.scope;
        if (nextScope === state.searchScope) return;
        setSearchScope(nextScope);
        if (typeof M.updateSearchScopeUI === 'function') M.updateSearchScopeUI();
        if (hasActiveSearchFilter()) {
          runMobileServerSearch(state.searchQuery);
        }
      });
    }

    if (el.btnResetAllFilters) {
      el.btnResetAllFilters.addEventListener('click', () => {
        clearSearchDebounce();
        state.searchQuery = '';
        state.selectedMarkers.clear();
        state.markerMode = 'and';
        if (el.mobileSearchInput) el.mobileSearchInput.value = '';
        if (el.btnClearSearchInput) el.btnClearSearchInput.classList.add('hidden');
        if (typeof M.updateMarkerChipsUI === 'function') M.updateMarkerChipsUI();
        runMobileServerSearch('');
      });
    }

    if (el.searchPrefixBar) {
      el.searchPrefixBar.addEventListener('click', (e) => {
        const chip = e.target.closest('[data-prefix]');
        if (!chip) return;
        insertSearchPrefix(chip.dataset.prefix);
      });
    }

    if (el.markerChipBar) {
      el.markerChipBar.addEventListener('click', (e) => {
        const modeBtn = e.target.closest('.filter-mode-toggle [data-mode]');
        if (modeBtn) {
          state.markerMode = modeBtn.dataset.mode === 'or' ? 'or' : 'and';
          if (typeof M.updateMarkerChipsUI === 'function') M.updateMarkerChipsUI();
          runMobileServerSearch(state.searchQuery);
          return;
        }
        const chip = e.target.closest('.marker-chip');
        if (!chip) return;
        const marker = chip.dataset.marker;
        if (!marker) return;
        if (state.selectedMarkers.has(marker)) {
          state.selectedMarkers.delete(marker);
        } else {
          state.selectedMarkers.add(marker);
        }
        if (typeof M.updateMarkerChipsUI === 'function') M.updateMarkerChipsUI();
        runMobileServerSearch(state.searchQuery);
      });
    }

    if (el.mobileRecentSearches) {
      el.mobileRecentSearches.addEventListener('click', (e) => {
        const clearAllBtn = e.target.closest('#btnClearAllRecentSearches');
        if (clearAllBtn) {
          clearRecentSearches();
          renderRecentSearches();
          return;
        }
        const removeBtn = e.target.closest('[data-remove-recent]');
        if (removeBtn) {
          e.stopPropagation();
          removeRecentSearch(removeBtn.dataset.removeRecent);
          renderRecentSearches();
          return;
        }
        const triggerBtn = e.target.closest('[data-recent-query]');
        if (triggerBtn) {
          const q = triggerBtn.dataset.recentQuery || '';
          if (el.mobileSearchInput) el.mobileSearchInput.value = q;
          if (el.btnClearSearchInput) el.btnClearSearchInput.classList.toggle('hidden', !q);
          runMobileServerSearch(q, { saveRecent: true });
        }
      });
    }

    if (el.mobileSearchResults) {
      el.mobileSearchResults.addEventListener('click', (e) => {
        const metaHitChip = e.target.closest('.chip-metahit');
        if (metaHitChip) {
          e.stopPropagation();
          const tip = metaHitChip.getAttribute('data-tooltip') || metaHitChip.getAttribute('aria-label') || '';
          if (tip && typeof M.showMobileToast === 'function') {
            M.showMobileToast(tip, 'info', 3500);
          }
          return;
        }

        const snippetBtn = e.target.closest('.search-snippet-item');
        if (snippetBtn) {
          e.stopPropagation();
          const pid = parseInt(snippetBtn.dataset.snippetPaperId || '0', 10);
          const src = snippetBtn.dataset.hitSource || 'body';
          const page = parseInt(snippetBtn.dataset.hitPage || '1', 10) || 1;
          if (!pid) return;
          if (src === 'memo') {
            M.openMobileDetailView(pid);
            return;
          }
          const paper = M.findMobilePaper(pid);
          const displayTitle = (paper && (paper.title || paper.filename)) || 'PDF 열람';
          const hlTerms = getReaderHighlightTerms(state.searchQuery || '');
          M.openPdfViewer(pid, displayTitle, { page, search: hlTerms });
          return;
        }

        const moreBtn = e.target.closest('.search-snippet-more-btn');
        if (moreBtn) {
          e.stopPropagation();
          const pid = parseInt(moreBtn.dataset.snippetMoreId || '0', 10);
          if (pid) M.openPaperDetailSheet(pid);
          return;
        }

        const mainCard = e.target.closest('.search-result-main[data-paper-id]');
        if (mainCard) {
          const pid = parseInt(mainCard.dataset.paperId || '0', 10);
          if (pid) M.openPaperDetailSheet(pid);
        }
      });
    }

    let resizeTimer = null;
    global.addEventListener('resize', () => {
      if (state.currentTab !== 'search' || !(state.searchQuery || '').trim()) return;
      if (resizeTimer) clearTimeout(resizeTimer);
      resizeTimer = setTimeout(() => {
        resizeTimer = null;
        scheduleMobileSearchWindowing();
      }, 100);
    });
  }

  Object.assign(M, {
    clearSearchDebounce,
    abortOngoingSearch,
    scheduleSearch,
    runMobileServerSearch,
    openMobileSearchView,
    closeMobileSearchView,
    renderMobileSearchResults,
    bindSearchEvents,
  });
})(window);
