/**
 * Paperdana Fulltext Inspector Module (fulltext_inspector.js)
 * 본문 검색 결과를 우측 인스펙터와 서가 카드에 연결한다 (261108 PDF 인덱싱 계획 §7.2~7.4).
 *
 * - 카드: 시스템 인디케이터 묶음에 '본문 일치' 아이콘 칩 하나 (검색 중에만, 숫자는 툴팁에만)
 * - 사이드바 머리 띠 가운데 칸: "검색어 · n편" (v0.10.1). 논문을 고른 상태에서 누르면 검색 결과로 돌아간다
 * - 인스펙터 미선택: 검색 결과 전체의 문맥 목록 (논문별, 20편씩 이어 받기).
 *   맨 아래에 '색인 안 된 PDF는 본문 검색에서 빠짐' 안내 (누르면 'index:no'로 거름)
 * - 인스펙터 단일 선택: 제목·서지 아래, 간단 메모 위에 '본문 일치' 절 (그 논문의 일치 쪽 전체)
 * - 목록 제목 호버: 서가 카드를 호박색으로 옅게 칠하고, 잠깐 머물면 화면 밖 카드로 스크롤
 * - 스니펫 클릭: 리더가 그 쪽으로 열리고 검색어를 강조
 * - 자동 펼치기: 기존 '오른쪽 사이드바 자동 펼치기' 설정을 따른다.
 *   v0.13.4: 수동 모드에서도 스니펫(본문·주석·메모) 매칭이 있는 검색 시 인스펙터를
 *   임시로 펼치고(Peek), 검색어가 사라지면 복원한다. 검색 중 직접 접으면 같은 검색어
 *   세션 동안은 다시 열지 않는다.
 * - 상세 페이지 사이드바 (v0.10.3): '이 PDF 안' 칸 — 검색 중이면 이 논문의 '본문 일치', 그 아래 'PDF 주석'.
 *   자동 펼치기가 켜져 있으면 보여 줄 것이 있을 때만 펼친다
 *
 * 스니펫은 서버가 [{t, hit}] 조각으로 주며, 여기서 조각마다 이스케이프한 뒤 hit 만 <mark> 로 감싼다.
 */

(function (global) {
  'use strict';

  const PAGE_SIZE = 20;
  const HOVER_SCROLL_DELAY_MS = 400;   // 목록 제목 위에 이만큼 머물러야 서가가 그 카드로 스크롤한다
  let contextSeq = 0;
  let paperHitsSeq = 0;
  let contextState = { key: '', nextOffset: null, loading: false };
  let savedContextScroll = { key: '', top: 0 };
  let hoverTimer = null;

  function esc(str) {
    if (typeof escapeHtml === 'function') return escapeHtml(str);
    if (global.PaperdanaCore && PaperdanaCore.escapeHtml) return PaperdanaCore.escapeHtml(str);
    return String(str == null ? '' : str).replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
  }

  function icon(name, attrs) {
    return typeof lucideIcon === 'function' ? lucideIcon(name, attrs || 'width="14" height="14"') : '';
  }

  function renderSegments(segments) {
    return (segments || []).map(seg => (seg.hit
      ? `<mark class="search-hit">${esc(seg.t)}</mark>`
      : esc(seg.t))).join('');
  }

  // ── 검색 문맥 판정 ───────────────────────────────────────────────────────
  function currentQuery() {
    return (state.searchQuery || '').trim();
  }

  function isContextActive() {
    const q = currentQuery();
    if (!q || state.currentView !== 'library') return false;
    const scope = typeof getSearchScope === 'function' ? getSearchScope() : 'all';
    const prefixed = typeof hasSearchScopePrefix === 'function' ? hasSearchScopePrefix(q) : false;
    return scope === 'all' || prefixed;
  }

  function fulltextPaperCount() {
    return (state.papers || []).filter(p => p.search_hits || p.notes_hit).length;
  }

  /** 리더 강조용 낱말: 필드 접두어 토큰을 빼고, 범위 접두어는 벗기고, 따옴표를 지운다. */
  function highlightTerms(query) {
    return typeof getReaderHighlightTerms === 'function' ? getReaderHighlightTerms(query) : '';
  }

  // ── 카드 칩 ──────────────────────────────────────────────────────────────
  function hitTooltip(h) {
    const parts = [];
    if (h.body_places) {
      parts.push(`본문 ${h.body_places}곳 일치`);
      if (h.same_page === false && h.body_places > 0) parts.push('검색어가 서로 다른 쪽에 나뉘어 있음');
    }
    if (h.annot_count) parts.push(`주석 ${h.annot_count}개`);
    return parts.join(' · ');
  }

  function buildBodyHitChipHtml(paper) {
    const h = paper && paper.search_hits;
    if (!h || !(h.body_places > 0 || h.annot_count > 0)) return '';
    return `<span class="sys-chip chip-bodyhit" data-tooltip="${esc(hitTooltip(h))}">${icon('text-search', 'width="14" height="14"')}</span>`;
  }

  // ── 목록과 같은 검색·필터 매개변수 ─────────────────────────────────────────
  function buildSearchParams() {
    const params = new URLSearchParams();
    params.append('search', currentQuery());
    params.append('search_scope', typeof getSearchScope === 'function' ? getSearchScope() : 'all');
    if (state.sortBy) params.append('sort', state.sortBy);
    if (state.selectedMarkers && state.selectedMarkers.size > 0) {
      params.append('markers', Array.from(state.selectedMarkers).join(','));
      params.append('marker_mode', state.markerMode || 'and');
    }
    if (state.activeCollectionId === -1) {
      params.append('uncategorized', 'true');
    } else if (state.activeCollectionId && state.activeCollectionId > 0) {
      params.append('collection_id', state.activeCollectionId);
      params.append('include_subcollections', state.settings?.include_subcollections !== false ? 'true' : 'false');
    }
    params.append('include_missing', 'true');
    const hiddenMode = state.settings?.hidden_papers_mode || (state.settings?.show_hidden_papers ? 'show' : 'off');
    if (hiddenMode === 'only') params.append('only_hidden', 'true');
    else if (hiddenMode === 'show') params.append('include_hidden', 'true');
    return params;
  }

  // ── 리더 열기 ────────────────────────────────────────────────────────────
  function findPaper(paperId) {
    return (state.papers || []).find(p => p.id === paperId)
      || (state.selectedPaper && state.selectedPaper.id === paperId ? state.selectedPaper : null);
  }

  function openReaderAtHit(paperId, page) {
    const paper = findPaper(paperId);
    if (!paper || typeof openReaderModal !== 'function') return;
    openReaderModal(paper, page, { search: highlightTerms(currentQuery()) });
  }

  function selectPaper(paperId) {
    const contentEl = dom.sidebarRightContent || document.getElementById('sidebarRightContent');
    if (contentEl && contentEl.querySelector('.ft-context-list')) {
      savedContextScroll = { key: contextState.key, top: contentEl.scrollTop };
    }
    state.selectedPaperIds.clear();
    state.selectedPaperIds.add(paperId);
    state.lastSelectedPaperId = paperId;
    if (typeof updateSelectionUI === 'function') updateSelectionUI();
    // 문맥 목록에서 내려가 있던 스크롤을 맨 위로: 제목과 '본문 일치' 절이 바로 보이게
    if (contentEl) contentEl.scrollTop = 0;
    const card = dom.paperGrid && dom.paperGrid.querySelector(`.paper-card[data-id="${paperId}"]`);
    if (card && card.scrollIntoView) card.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  }

  function safeCssColor(raw, fallback) {
    const s = String(raw || '').trim();
    if (/^#[0-9a-fA-F]{3,8}$/.test(s)) return s;
    if (/^rgba?\(\s*\d{1,3}\s*,\s*\d{1,3}\s*,\s*\d{1,3}(?:\s*,\s*(?:0|1|0?\.\d+))?\s*\)$/.test(s)) return s;
    if (/^var\(--[a-zA-Z0-9_-]+\)$/.test(s)) return s;
    return fallback;
  }

  function hitRowHtml(paperId, hit) {
    const isMemo = hit.source === 'memo';
    const dot = isMemo
      ? `${icon('notepad-text', 'width="12" height="12" class="ft-hit-dot memo"')}`
      : (hit.source === 'annot'
        ? `<span class="ft-annot-dot" style="background:${safeCssColor(hit.color, 'var(--highlight-amber)')}"></span>`
        : '');
    const pageLabel = isMemo ? `${dot}메모` : `${dot}${esc(hit.logical_page)}쪽`;
    return `
      <button type="button" class="ft-hit${hit.same_page === false ? ' is-split' : ''}${isMemo ? ' ft-hit-memo' : ''}" data-paper-id="${paperId}" data-page="${hit.page}" data-source="${esc(hit.source || 'body')}">
        <span class="ft-hit-page">${pageLabel}</span>
        <span class="ft-hit-text">${renderSegments(hit.segments)}</span>
      </button>`;
  }

  // ── 인스펙터: 미선택 문맥 목록 ───────────────────────────────────────────
  // 맨 위 안내는 '지금 이 검색의 결과가 완전하지 않다'는 것만 (편수 없이: 컬렉션 안 검색과 모수가 어긋나므로)
  function noticesHtml(info) {
    const notes = [];
    if (info && info.fulltext_ready === false) {
      notes.push('본문 색인이 꺼져 있어 서지에서만 찾았습니다');
    }
    const st = global.__fulltextStatus;
    if (st && st.enabled && (st.pending > 0 || st.rebuild_requested)) {
      notes.push('본문 색인 중이라 결과가 일부 빠질 수 있습니다');
    }
    if (!notes.length) return '';
    return `<div class="ft-notices">${notes.map(n => `<div class="ft-notice">${icon('info', 'width="13" height="13"')}<span>${esc(n)}</span></div>`).join('')}</div>`;
  }

  // 맨 아래 안내: 색인 안 된 PDF(텍스트 없음·암호·실패)가 서재에 있을 때만. 누르면 'index:no'로 거른다.
  function notIndexedFootHtml() {
    const st = global.__fulltextStatus;
    const n = st ? (st.no_text || 0) + (st.encrypted || 0) + (st.failed || 0) : 0;
    if (!n) return '';
    return `<button type="button" class="ft-foot-link" data-ft-not-indexed="1" data-tooltip="색인 안 된 PDF만 보기">${icon('info', 'width="13" height="13"')}<span>색인 안 된 PDF는 본문 검색에서 빠짐</span></button>`;
  }

  // ── 사이드바 머리 띠 가운데 칸 ──────────────────────────────────────────
  function headerTitleEl() {
    return document.getElementById('sidebarRightHeaderTitle');
  }

  /** 검색 문맥이면 "검색어 · n편", 아니면 비운다. 논문을 고른 상태에서는 누르면 검색 결과로 돌아간다. */
  function updateHeaderTitle() {
    const el = headerTitleEl();
    if (!el) return;
    // v0.10.18: 설정 화면의 머리 띠는 SettingsSidePanel 이, v0.10.28: 추가 기능 화면은 Addons 가 맡는다
    if (state.currentView === 'settings' || state.currentView === 'addons') return;
    if (window.Addons && window.Addons.overlayOpen()) return;   // 추가 기능 패널(예: OCR)이 머리 띠를 맡는다
    if (state.currentView === 'detail') {
      // 상세 페이지: 검색 중이면 좌 [←](서재 전체) + 우 "검색어 · 이 논문 n곳", 비검색이면 좌 [×](접기) + 우 "이 PDF 안"
      const d = detailCache;
      const paper = state.selectedPaper;
      const hits = d && paper && d.paperId === paper.id && d.hits ? d.hits : null;
      el.removeAttribute('data-tooltip');
      if (!searchQueryActive() || !hits) {
        el.innerHTML = `
        <div class="addon-header-nav">
          <button type="button" class="addon-header-icon-btn is-close" data-inspector-collapse="1" data-tooltip="인스펙터 접기" data-tooltip-pos="bottom" aria-label="인스펙터 접기">
            ${icon('x', 'width="15" height="15"')}
          </button>
        </div>
        <span class="ssp-header-title inspector-header-label">이 PDF 안</span>`;
        return;
      }
      const places = (hits.body_places || 0) + (hits.annot_count || 0);
      el.innerHTML = `
      <div class="addon-header-nav">
        <button type="button" class="addon-header-icon-btn is-back" data-ft-all-library="1" data-tooltip="서재 전체에서 이 검색어 보기" data-tooltip-pos="bottom" aria-label="서재 전체에서 이 검색어 보기">
          ${icon('arrow-left', 'width="15" height="15"')}
        </button>
      </div>
      <span class="ft-header-title">
        <span class="ft-header-query">${esc(currentQuery())}</span>
        <span class="ft-header-count">· 이 논문 ${places}곳</span>
      </span>`;
      return;
    }
    if (!isContextActive()) {
      if (typeof window.renderInspectorHeaderNav === 'function') {
        window.renderInspectorHeaderNav(el);
      } else {
        el.innerHTML = '';
        el.removeAttribute('data-tooltip');
      }
      return;
    }
    const total = (state.papers || []).length;
    const ftCount = fulltextPaperCount();
    const selected = state.selectedPaperIds ? state.selectedPaperIds.size : 0;
    const tip = `결과 ${total}편${ftCount ? ` · 본문 일치 ${ftCount}편` : ''}${selected ? ' · 누르면 검색 결과로' : ''}`;
    el.removeAttribute('data-tooltip');
    if (selected) {
      el.innerHTML = `
      <div class="addon-header-nav">
        <button type="button" class="addon-header-icon-btn is-back" data-ft-back="1" data-tooltip="검색 결과 목록으로" data-tooltip-pos="bottom" aria-label="검색 결과 목록으로">
          ${icon('arrow-left', 'width="15" height="15"')}
        </button>
      </div>
      <button type="button" class="ft-header-title is-back" data-ft-back="1" data-tooltip="${esc(tip)}" data-tooltip-pos="bottom">
        <span class="ft-header-query">${esc(currentQuery())}</span>
        <span class="ft-header-count">· ${total}편</span>
      </button>`;
    } else {
      el.innerHTML = `
      <div class="addon-header-nav">
        <button type="button" class="addon-header-icon-btn is-close" data-inspector-collapse="1" data-tooltip="인스펙터 접기" data-tooltip-pos="bottom" aria-label="인스펙터 접기">
          ${icon('x', 'width="15" height="15"')}
        </button>
      </div>
      <span class="ft-header-title" data-tooltip="${esc(tip)}" data-tooltip-pos="bottom">
        <span class="ft-header-query">${esc(currentQuery())}</span>
        <span class="ft-header-count">· ${total}편</span>
      </span>`;
    }
  }

  function metaHtml(item) {
    const parts = [];
    if (item.authors) parts.push(`<span class="ft-meta-author">${esc(item.authors)}</span>`);
    if (item.year) parts.push(`<span class="ft-meta-year">${esc(item.year)}</span>`);
    // v0.10.2: 학술지 권(호)까지 한 줄에 (서가 카드와 같은 표기)
    if (item.journal_cite) parts.push(`<span class="ft-meta-journal">${esc(item.journal_cite)}</span>`);
    return parts.join('<span class="ft-meta-sep"> · </span>');
  }

  function contextItemHtml(item) {
    const meta = metaHtml(item);
    const rows = (item.hits || []).map(h => hitRowHtml(item.paper_id, h)).join('');
    const total = (item.body_places || 0) + (item.annot_count || 0) + (item.memo_count || 0);
    const shown = (item.hits || []).length;
    const more = total > shown
      ? `<button type="button" class="ft-more" data-select-paper="${item.paper_id}">+ ${total - shown}곳 더</button>`
      : '';
    return `
      <div class="ft-paper" data-paper-id="${item.paper_id}">
        <button type="button" class="ft-paper-title" data-select-paper="${item.paper_id}">
          <span class="ft-paper-name">${esc(item.title)}</span>
          ${meta ? `<span class="ft-paper-meta">${meta}</span>` : ''}
        </button>
        <div class="ft-hits">${rows}</div>
        ${more}
      </div>`;
  }

  async function loadContextPage(contentEl, offset, reqSeq) {
    contextState.loading = true;
    const params = buildSearchParams();
    params.append('offset', String(offset));
    params.append('limit', String(PAGE_SIZE));
    try {
      const res = await fetch(`/api/fulltext/passages?${params.toString()}`);
      if (reqSeq !== contextSeq || !res.ok) return null;
      const data = await res.json();
      if (reqSeq !== contextSeq) return null;
      return data;
    } catch (err) {
      console.warn('[FulltextInspector] passages fetch failed', err);
      return null;
    } finally {
      if (reqSeq === contextSeq) {
        contextState.loading = false;
      }
    }
  }

  async function renderContextList(contentEl) {
    const reqSeq = ++contextSeq;
    const q = currentQuery();
    contextState = { key: `${q}|${typeof getSearchScope === 'function' ? getSearchScope() : ''}`, nextOffset: null, loading: false };
    const info = state.searchInfo || {};
    const ftCount = fulltextPaperCount();
    updateHeaderTitle();
    contentEl.innerHTML = `
      <div class="ft-context">
        ${noticesHtml(info)}
        <div class="ft-context-list"></div>
        <div class="ft-context-empty"></div>
        <div class="ft-context-foot">${notIndexedFootHtml()}</div>
      </div>`;
    const list = contentEl.querySelector('.ft-context-list');
    const empty = contentEl.querySelector('.ft-context-empty');
    if (!ftCount) {
      empty.innerHTML = `<span class="ft-empty">본문·주석에서 일치한 논문이 없습니다.</span>`;
      return;
    }
    const data = await loadContextPage(contentEl, 0, reqSeq);
    if (!data || reqSeq !== contextSeq) return;
    list.innerHTML = (data.items || []).map(contextItemHtml).join('');
    contextState.nextOffset = data.next_offset;
    // 개별 논문에서 돌아왔으면 보던 자리로 (같은 검색일 때만)
    if (savedContextScroll.key === contextState.key && savedContextScroll.top > 0) {
      contentEl.scrollTop = savedContextScroll.top;
    }
    savedContextScroll = { key: '', top: 0 };
  }

  async function loadMoreContext(contentEl) {
    if (contextState.loading || contextState.nextOffset == null) return;
    const reqSeq = contextSeq;
    const list = contentEl.querySelector('.ft-context-list');
    if (!list) return;
    const data = await loadContextPage(contentEl, contextState.nextOffset, reqSeq);
    if (!data || reqSeq !== contextSeq) return;
    list.insertAdjacentHTML('beforeend', (data.items || []).map(contextItemHtml).join(''));
    contextState.nextOffset = data.next_offset;
  }

  // ── 인스펙터: 단일 선택 '본문 일치' 절 ──────────────────────────────────
  function sectionHeadHtml(summary) {
    return `
      <div class="detail-section-header ft-section-head">
        <div class="detail-section-title-wrap">
          ${icon('text-search', 'width="16" height="16" class="section-lucide-icon"')}
          <h3 class="detail-section-title">본문 일치</h3>
        </div>
        ${summary ? `<span class="ft-section-summary">${esc(summary)}</span>` : ''}
      </div>`;
  }

  /** '본문 일치' 절을 제목·서지(head zone) 바로 아래, 간단 메모 위에 둔다. */
  function placeHitsSection(contentEl, section) {
    const host = contentEl.querySelector('.sidebar-right-inspector') || contentEl;
    const head = host.querySelector('.inspector-head-zone');
    if (head && head.parentNode === host) host.insertBefore(section, head.nextSibling);
    else host.insertBefore(section, host.firstChild);
  }

  async function attachPaperHits(contentEl, paperId) {
    const reqSeq = ++paperHitsSeq;
    updateHeaderTitle();
    let section = contentEl.querySelector('.ft-paper-hits');
    if (!section) {
      section = document.createElement('div');
      section.className = 'detail-section-block inspector-section-block ft-paper-hits';
      placeHitsSection(contentEl, section);
    }
    section.innerHTML = `${sectionHeadHtml('')}<div class="ft-loading">불러오는 중…</div>`;
    try {
      const params = new URLSearchParams({ q: currentQuery() });
      const res = await fetch(`/api/papers/${paperId}/search-hits?${params.toString()}`);
      if (reqSeq !== paperHitsSeq || !res.ok) return;
      const data = await res.json();
      if (reqSeq !== paperHitsSeq) return;
      const hits = data.hits || [];
      if (!hits.length) {
        section.remove();
        return;
      }
      const summary = [
        data.body_places ? `본문 ${data.body_places}곳` : '',
        data.same_page_places ? `같은 쪽 ${data.same_page_places}곳` : '',
        data.annot_count ? `주석 ${data.annot_count}개` : '',
        data.memo_count ? `메모 ${data.memo_count}곳` : '',
      ].filter(Boolean).join(' · ');
      const first = hits.slice(0, PAGE_SIZE).map(h => hitRowHtml(paperId, h)).join('');
      const rest = hits.slice(PAGE_SIZE).map(h => hitRowHtml(paperId, h)).join('');
      section.innerHTML = `
        ${sectionHeadHtml(summary)}
        <div class="ft-hits">${first}</div>
        ${rest ? `<div class="ft-hits ft-hits-rest" hidden>${rest}</div><button type="button" class="ft-more" data-ft-expand="1">+ ${hits.length - PAGE_SIZE}곳 더 보기</button>` : ''}`;
    } catch (err) {
      console.warn('[FulltextInspector] search-hits fetch failed', err);
      if (reqSeq === paperHitsSeq) {
        section.remove();
      }
    }
  }

  function multiSelectNote(contentEl) {
    const ids = Array.from(state.selectedPaperIds || []);
    const n = (state.papers || []).filter(p => ids.includes(p.id) && p.search_hits).length;
    const empty = contentEl.querySelector('.sidebar-inspector-empty');
    if (empty && n > 0) {
      empty.insertAdjacentHTML('beforeend', `<span class="ft-multi-note">선택 ${ids.length}편 중 본문 일치 ${n}편</span>`);
    }
  }

  function clearHover() {
    if (hoverTimer) {
      clearTimeout(hoverTimer);
      hoverTimer = null;
    }
    document.querySelectorAll('.paper-card.is-context-hover').forEach(c => c.classList.remove('is-context-hover'));
  }

  /** 카드가 서가 스크롤 영역 안에 보이는가 (조금이라도 보이면 보이는 것으로 친다). */
  function isCardVisible(card) {
    const rect = card.getBoundingClientRect();
    let scroller = card.parentElement;
    while (scroller && scroller !== document.body) {
      const oy = getComputedStyle(scroller).overflowY;
      if ((oy === 'auto' || oy === 'scroll') && scroller.scrollHeight > scroller.clientHeight) break;
      scroller = scroller.parentElement;
    }
    const box = scroller && scroller !== document.body
      ? scroller.getBoundingClientRect() : { top: 0, bottom: window.innerHeight };
    return rect.bottom > box.top + 8 && rect.top < box.bottom - 8;
  }

  // 머리 띠 가운데 칸 누름: 논문을 고른 상태면 선택을 풀어 검색 결과 목록으로 돌아간다
  function bindHeaderTitle() {
    const el = headerTitleEl();
    if (!el || el.dataset.ftBound === '1') return;
    el.dataset.ftBound = '1';
    el.addEventListener('click', (e) => {
      const collapseBtn = e.target.closest('[data-inspector-collapse]');
      if (collapseBtn) {
        e.preventDefault();
        e.stopPropagation();
        if (typeof window.collapseRightInspectorFromHeader === 'function') {
          window.collapseRightInspectorFromHeader();
        }
        return;
      }
      const all = e.target.closest('[data-ft-all-library]');
      if (all) {
        e.preventDefault();
        e.stopPropagation();
        goToLibraryResults();
        return;
      }
      const btn = e.target.closest('[data-ft-back="1"]');
      if (!btn) return;
      e.preventDefault();
      e.stopPropagation();
      if (typeof clearCardSelection === 'function') clearCardSelection();
    });
  }

  // ── 이벤트 위임 (인스펙터 영역 하나에 한 번만) ─────────────────────────────
  function bindContainer(contentEl) {
    bindHeaderTitle();
    if (!contentEl || contentEl.dataset.ftBound === '1') return;
    contentEl.dataset.ftBound = '1';
    contentEl.addEventListener('click', (e) => {
      // v0.10.2: 인스펙터 안에서 처리한 클릭은 문서로 퍼뜨리지 않는다. 다시 그린 뒤 사라진 요소를
      // '빈 공간 클릭'으로 오인한 선택 해제 처리기가 방금 고른 논문을 곧바로 풀어 버리던 문제.
      const hit = e.target.closest('.ft-hit');
      if (hit) {
        e.preventDefault();
        e.stopPropagation();
        const pId = Number(hit.dataset.paperId);
        if (hit.dataset.source === 'memo') {
          if (state.currentView === 'detail') {
            const memoEl = document.getElementById('notesRendered') || document.querySelector('.notes-rendered');
            if (memoEl) memoEl.scrollIntoView({ block: 'center', behavior: 'smooth' });
          } else {
            selectPaper(pId);
            setTimeout(() => {
              const memoSec = contentEl.querySelector('.inspector-notes-section');
              if (memoSec) memoSec.scrollIntoView({ block: 'center', behavior: 'smooth' });
            }, 60);
          }
          return;
        }
        openReaderAtHit(pId, Number(hit.dataset.page) || 1);
        return;
      }
      const ann = e.target.closest('.ft-detail-annots [data-page]');
      if (ann) {
        e.preventDefault();
        e.stopPropagation();
        const paper = state.selectedPaper;
        if (paper && typeof openReaderModal === 'function') {
          const rect = (global.ReaderAnnotations && typeof global.ReaderAnnotations.parseRectAttr === 'function')
            ? global.ReaderAnnotations.parseRectAttr(ann)
            : null;
          openReaderModal(paper, Number(ann.dataset.page) || 1, { tab: 'annots', rect });
        }
        return;
      }
      const sel = e.target.closest('[data-select-paper]');
      if (sel) {
        e.preventDefault();
        e.stopPropagation();
        selectPaper(Number(sel.dataset.selectPaper));
        return;
      }
      const foot = e.target.closest('[data-ft-not-indexed]');
      if (foot) {
        e.preventDefault();
        e.stopPropagation();
        if (typeof filterBySearchQuery === 'function') filterBySearchQuery('index:no', '색인 안 된 PDF만 보여 줍니다.');
        return;
      }
      const expand = e.target.closest('[data-ft-expand]');
      if (expand) {
        e.stopPropagation();
        const rest = expand.parentElement.querySelector('.ft-hits-rest');
        if (rest) rest.hidden = false;
        expand.remove();
      }
    });
    contentEl.addEventListener('mouseover', (e) => {
      // v0.10.9: 제목뿐 아니라 그 논문 묶음 전체(메타·스니펫·'+ n곳 더')에서 같은 카드를 가리킨다
      const block = e.target.closest('.ft-paper[data-paper-id]');
      const card = block && dom.paperGrid
        ? dom.paperGrid.querySelector(`.paper-card[data-id="${block.dataset.paperId}"]`) : null;
      if (card && card.classList.contains('is-context-hover')) return;
      clearHover();
      if (!card) return;
      card.classList.add('is-context-hover');
      // 잠깐 머물렀을 때만, 그리고 화면 밖에 있을 때만 서가를 그 카드로 (떼어도 되돌리지 않는다)
      hoverTimer = setTimeout(() => {
        hoverTimer = null;
        if (card.isConnected && !isCardVisible(card)) card.scrollIntoView({ block: 'center', behavior: 'smooth' });
      }, HOVER_SCROLL_DELAY_MS);
    });
    contentEl.addEventListener('mouseleave', clearHover);
    contentEl.addEventListener('scroll', () => {
      if (!contentEl.querySelector('.ft-context-list')) return;
      if (contentEl.scrollTop + contentEl.clientHeight >= contentEl.scrollHeight - 120) {
        loadMoreContext(contentEl);
      }
    });
  }

  // ── 검색 결과 갱신 뒤: 인스펙터 다시 그리기 + 자동 펼치기 ─────────────────
  // v0.13.4: 수동 모드에서도 '스니펫 매칭 있는 검색'만 조건부 Auto-Peek 한다.
  // 자동 모드(autoExpandRightSidebar=true)는 기존 동작 그대로 유지한다.
  function canPeekForSearch(query) {
    if (state.currentView !== 'library') return false;
    if (window.innerWidth <= 1024) return false;
    if (state.rightSidebarStage === 1) return false;
    if (state.isRightSidebarAutoPeeking) return false;
    // 사용자가 검색 중 직접 접은 검색어 세션: 재확장 억제
    if (state.searchPeekSuppressedQuery && state.searchPeekSuppressedQuery === query) return false;
    return true;
  }
  function refreshStatus() {
    // 상태 조회는 search_filter.js 의 30초 캐시를 함께 쓴다 (global.__fulltextStatus 에 담김)
    if (typeof refreshFulltextStatus === 'function') refreshFulltextStatus(false);
  }

  function onSearchResultsUpdated() {
    const active = isContextActive();
    const hasHits = active && fulltextPaperCount() > 0;
    const noSelection = !state.selectedPaperIds || state.selectedPaperIds.size === 0;
    if (active) refreshStatus();

    // v0.10.14: 검색 문맥(보여 줄 것)이 사라지면 닫는다 — 직접 확장해 둔 경우도 같다 (선택이 없을 때만)
    const prevContextShown = !!state.lastSearchContextShown;
    state.lastSearchContextShown = hasHits;

    // v0.13.4: 억제 상태는 검색어 세션에 한정 — 검색어가 바뀌거나 비우면 해제한다
    const query = currentQuery();
    if (state.searchPeekSuppressedQuery && state.searchPeekSuppressedQuery !== query) {
      state.searchPeekSuppressedQuery = '';
    }
    if (!query) state.searchPeekSuppressedQuery = '';

    // 자동 모드: 기존 동작 그대로 / 수동 모드: 스니펫 매칭 있는 검색만 조건부 Auto-Peek
    const autoMode = !!state.autoExpandRightSidebar;
    if ((autoMode || (hasHits && active)) && state.currentView === 'library') {
      if (hasHits && !autoMode) {
        // 수동 모드 검색 기반 Peek: 좁은 창·이미 확장·억제 세션일 때만 건너뜀
        if (canPeekForSearch(query)) {
          state.prevRightSidebarStageBeforeAutoPeek = state.rightSidebarStage;
          state.isRightSidebarAutoPeeking = true;
          if (typeof setRightSidebarStage === 'function') setRightSidebarStage(1, true, false);
        }
      } else if (hasHits) {
        // 자동 모드: 기존 동작 그대로 유지
        if (state.rightSidebarStage !== 1 && !state.isRightSidebarAutoPeeking) {
          state.prevRightSidebarStageBeforeAutoPeek = state.rightSidebarStage;
          state.isRightSidebarAutoPeeking = true;
          if (typeof setRightSidebarStage === 'function') setRightSidebarStage(1, true, false);
        }
      } else if (!hasHits && noSelection && prevContextShown && state.rightSidebarStage === 1) {
        const orig = state.isRightSidebarAutoPeeking ? (state.prevRightSidebarStageBeforeAutoPeek || 2) : 2;
        state.isRightSidebarAutoPeeking = false;
        state.prevRightSidebarStageBeforeAutoPeek = null;
        if (typeof setRightSidebarStage === 'function') setRightSidebarStage(orig, true, false);
      }
    }
    if (typeof renderRightSidebarInspector === 'function') renderRightSidebarInspector();
  }

  // ── 상세 페이지 사이드바: '이 PDF 안' 칸 (v0.10.3) ─────────────────────────
  // 상세 페이지는 이미 이 논문 한 편을 보고 있으므로 사이드바는 이 PDF 안에 있는 것을 보여 준다.
  //   검색 중 + 일치 있음 → '본문 일치' 목록, 그 아래 'PDF 주석'
  //   검색 없음 + 주석 있음 → 'PDF 주석'
  //   둘 다 없음 → 안내 한 줄
  let detailCache = null;          // { paperId, query, hits, annots }
  let detailInflight = null;       // { key, promise }
  let detailRenderSeq = 0;

  /** 서가 밖(상세 페이지)에서도 쓰는 '본문도 검색이 걸려 있는가' 판정 */
  function searchQueryActive() {
    const q = currentQuery();
    if (!q) return false;
    const scope = typeof getSearchScope === 'function' ? getSearchScope() : 'all';
    const prefixed = typeof hasSearchScopePrefix === 'function' ? hasSearchScopePrefix(q) : false;
    return scope === 'all' || prefixed;
  }

  function getJson(url) {
    return fetch(url).then(r => (r.ok ? r.json() : null)).catch(() => null);
  }

  function loadDetailData(paper) {
    const q = searchQueryActive() ? currentQuery() : '';
    const key = `${paper.id}|${q}`;
    if (detailCache && `${detailCache.paperId}|${detailCache.query}` === key) return Promise.resolve(detailCache);
    if (detailInflight && detailInflight.key === key) return detailInflight.promise;
    const promise = Promise.all([
      q ? getJson(`/api/papers/${paper.id}/search-hits?${new URLSearchParams({ q }).toString()}`) : Promise.resolve(null),
      getJson(`/api/papers/${paper.id}/annotations`),
    ]).then(([hits, annots]) => {
      const data = { paperId: paper.id, query: q, hits, annots };
      if (detailInflight && detailInflight.key === key) {
        detailCache = data;
        detailInflight = null;
      }
      return data;
    });
    detailInflight = { key, promise };
    return promise;
  }

  function detailHitCount(d) {
    return d && d.hits && d.hits.hits ? d.hits.hits.length : 0;
  }

  function detailAnnotCount(d) {
    return d && d.annots && d.annots.available !== false ? (d.annots.count || 0) : 0;
  }

  function detailHasContent(d) {
    return detailHitCount(d) > 0 || detailAnnotCount(d) > 0;
  }

  function detailPanelHtml(paper, d) {
    const parts = [];
    const hits = d.hits && d.hits.hits ? d.hits.hits : [];
    if (d.query && hits.length) {
      const summary = [
        d.hits.body_places ? `본문 ${d.hits.body_places}곳` : '',
        d.hits.same_page_places ? `같은 쪽 ${d.hits.same_page_places}곳` : '',
        d.hits.annot_count ? `주석 ${d.hits.annot_count}개` : '',
        d.hits.memo_count ? `메모 ${d.hits.memo_count}곳` : '',
      ].filter(Boolean).join(' · ');
      const first = hits.slice(0, PAGE_SIZE).map(h => hitRowHtml(paper.id, h)).join('');
      const rest = hits.slice(PAGE_SIZE).map(h => hitRowHtml(paper.id, h)).join('');
      parts.push(`
        <div class="detail-section-block inspector-section-block ft-paper-hits">
          ${sectionHeadHtml(summary)}
          <div class="ft-hits">${first}</div>
          ${rest ? `<div class="ft-hits ft-hits-rest" hidden>${rest}</div><button type="button" class="ft-more" data-ft-expand="1">+ ${hits.length - PAGE_SIZE}곳 더 보기</button>` : ''}
        </div>`);
    } else if (d.query) {
      parts.push(`<div class="ft-notices"><div class="ft-notice">${icon('info', 'width="13" height="13"')}<span>이 논문에 본문 일치 없음</span></div></div>`);
    }
    const annCount = detailAnnotCount(d);
    if (annCount > 0 && global.ReaderAnnotations && typeof global.ReaderAnnotations.listHtml === 'function') {
      parts.push(`
        <div class="detail-section-block inspector-section-block ft-detail-annots">
          <div class="detail-section-header ft-section-head">
            <div class="detail-section-title-wrap">
              ${icon('highlighter', 'width="16" height="16" class="section-lucide-icon"')}
              <h3 class="detail-section-title">PDF 주석</h3>
            </div>
            <span class="ft-section-summary">${annCount}개</span>
          </div>
          <div class="ft-detail-annots-list">${global.ReaderAnnotations.listHtml(d.annots.annotations || [])}</div>
        </div>`);
    }
    // 보여 줄 것이 없으면 안쪽 상자 없이 내용 칸에 바로 (서가 '선택된 항목 없음'과 같은 방식 → 위아래 가운데, v0.10.4)
    if (!hits.length && !annCount) {
      return `<div class="sidebar-inspector-empty"><span class="inspector-empty-text">이 PDF에 ${d.query ? '검색 일치·' : ''}주석 없음</span></div>`;
    }
    return `<div class="sidebar-right-inspector ft-detail">${parts.join('')}</div>`;
  }

  /** 상세 페이지일 때 renderRightSidebarInspector() 가 부른다. */
  async function renderDetail(contentEl) {
    bindContainer(contentEl);
    const paper = state.selectedPaper;
    const seq = ++detailRenderSeq;
    if (!paper || !paper.id) {
      contentEl.innerHTML = `<div class="sidebar-inspector-empty"><span class="inspector-empty-text">선택된 항목 없음</span></div>`;
      updateHeaderTitle();
      return;
    }
    const cached = detailCache && detailCache.paperId === paper.id
      && detailCache.query === (searchQueryActive() ? currentQuery() : '');
    if (!cached) contentEl.innerHTML = `<div class="sidebar-right-inspector ft-detail"><div class="ft-loading">불러오는 중…</div></div>`;
    const d = await loadDetailData(paper);
    if (seq !== detailRenderSeq || state.currentView !== 'detail' || !state.selectedPaper || state.selectedPaper.id !== paper.id) return;
    if (window.Addons && window.Addons.overlayOpen()) return;   // 기다리는 동안 추가 기능 패널이 열렸다
    contentEl.innerHTML = detailPanelHtml(paper, d);
    contentEl.scrollTop = 0;
    updateHeaderTitle();
  }

  /**
   * 상세 페이지를 연 직후 openDetailModal() 이 부른다. 자동 펼치기가 켜져 있으면
   * 보여 줄 것(검색 일치·주석)이 있을 때만 펼치고, 없으면 접는다. 꺼져 있으면 사용자가 둔 그대로.
   */
  async function onDetailOpened(paper) {
    if (!paper) return;
    const d = await loadDetailData(paper);
    if (state.currentView !== 'detail' || !state.selectedPaper || state.selectedPaper.id !== paper.id) return;
    if (state.autoExpandRightSidebar && typeof setRightSidebarStage === 'function') {
      if (detailHasContent(d)) {
        if (state.rightSidebarStage !== 1) setRightSidebarStage(1, true, false);
      } else if (state.rightSidebarStage === 1) {
        setRightSidebarStage(2, true, false);
      }
    }
    if (typeof renderRightSidebarInspector === 'function') renderRightSidebarInspector();
  }

  /** 상세 페이지에서 '← 서재 전체': 같은 검색어로 서가의 서재 전체 결과로 나간다 (v0.10.5) */
  function goToLibraryResults() {
    if (typeof closeDetailModal === 'function') closeDetailModal(true);
    else if (typeof switchView === 'function') switchView('library');
    if (typeof loadPapers === 'function') loadPapers();
  }

  /**
   * 상세 페이지에서 검색어가 바뀌었을 때 (v0.10.5, search_filter.js 가 부른다).
   * '본문도 검색'이면 서가로 나가지 않고 이 논문 안에서 찾는다 — 사이드바 '이 PDF 안' 칸을 다시 그리고,
   * 자동 펼치기가 켜져 있으면 일치가 있을 때 펼친다.
   */
  async function onDetailQueryChanged() {
    if (state.currentView !== 'detail' || !state.selectedPaper) return;
    detailCache = null;
    detailInflight = null;
    const paper = state.selectedPaper;
    const d = await loadDetailData(paper);
    if (state.currentView !== 'detail' || !state.selectedPaper || state.selectedPaper.id !== paper.id) return;
    if (state.autoExpandRightSidebar && detailHasContent(d) && state.rightSidebarStage !== 1
      && typeof setRightSidebarStage === 'function') {
      setRightSidebarStage(1, true, false);
    }
    if (typeof renderRightSidebarInspector === 'function') renderRightSidebarInspector();
  }

  /** 리더 '검색 일치' 탭 등 서가 밖에서 쓰는 '지금 걸린 본문도 검색어' (없으면 '') */
  function activeQuery() {
    return searchQueryActive() ? currentQuery() : '';
  }

  /** 스니펫 줄 HTML 묶음 (리더 '검색 일치' 탭이 함께 쓴다) */
  function hitRowsHtml(paperId, hits) {
    return (hits || []).map(h => hitRowHtml(paperId, h)).join('');
  }

  /** 주석 저장 등으로 이 논문의 PDF 내용이 바뀌었을 때: 캐시를 버리고 상세 사이드바를 다시 그린다. */
  function invalidateDetail(paperId) {
    if (detailCache && (paperId == null || detailCache.paperId === paperId)) detailCache = null;
    detailInflight = null;
    if (state.currentView === 'detail' && typeof renderRightSidebarInspector === 'function') renderRightSidebarInspector();
  }

  /** selection.js 의 '선택 0건이면 되돌림' 규칙에 쓰인다: 검색 문맥이 살아 있으면 펼친 상태를 유지한다. */
  function keepsInspectorOpen() {
    return isContextActive() && fulltextPaperCount() > 0;
  }

  global.FulltextInspector = {
    isContextActive,
    keepsInspectorOpen,
    renderContextList,
    attachPaperHits,
    placeHitsSection,
    updateHeaderTitle,
    renderDetail,
    onDetailOpened,
    invalidateDetail,
    onDetailQueryChanged,
    activeQuery,
    hitRowsHtml,
    multiSelectNote,
    bindContainer,
    onSearchResultsUpdated,
    highlightTerms,
  };
  global.buildBodyHitChipHtml = buildBodyHitChipHtml;
})(window);
