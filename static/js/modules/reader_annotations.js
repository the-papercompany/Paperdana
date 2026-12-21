/**
 * Paperdana Reader Annotations Module (reader_annotations.js)
 * 리더 메모창의 '보기' 탭 두 개 — '주석'(PDF 주석 거울 목록, 261108 PDF 인덱싱 계획 §7.4)과
 * '검색 일치'(v0.10.5: 앱 검색어가 걸려 있을 때 이 논문의 본문 일치 쪽 목록).
 *
 * - 메모 탭(간단 메모 / 컬렉션 메모)의 상태(readerNotesActiveTab)는 건드리지 않는다.
 *   보기 탭은 그 위에 얹는 읽기 전용 보기이며, 열리면 메모 본문·편집 토글을 CSS 로 가리고 목록을 보인다.
 * - 두 보기 탭은 아이콘과 개수만 (쓰는 탭 = 아이콘 + 이름, 보는 탭 = 아이콘 + 개수). 이름은 툴팁.
 * - '검색 일치' 탭은 항상 보인다(v0.10.6, 리더 안의 검색 도구). 2층 바 한 줄 `[아이콘] 검색 일치 [입력칸 ✕] [n곳]`.
 *   입력칸의 검색어는 앱 전체와 공유한다(앱 검색창에 반영, 리더를 나가도 유지, PDF 화면 강조도 함께 바꿈).
 *   범위가 '서지만'인데 입력칸에 직접 치면 '본문도'로 옮기고 토스트로 한 번 알린다(열어 보기만 하면 그대로).
 * - 주석 목록은 쪽별로 묶고 논리 쪽("133쪽")으로 표기한다. 잉크·도장처럼 글이 없는 주석은 쪽마다 한 줄.
 * - 항목을 누르면 jumpPdfToPage() 로 그 쪽으로 간다. 지금 보고 있는 쪽의 줄은 옅게 표시한다.
 * - PDF 주석을 저장하면(paperdana:pdf_saved) 목록을 다시 불러온다.
 */

(function (global) {
  'use strict';

  const KIND_LABELS = {
    highlight: '형광펜', underline: '밑줄', squiggly: '물결 밑줄', strikeout: '취소선',
    note: '메모', freetext: '글상자', ink: '잉크', stamp: '도장', other: '주석',
  };
  const TEXTLESS_KINDS = new Set(['ink', 'stamp', 'other']);

  let openKind = null;          // null | 'annots' | 'hits'
  let paperId = null;
  let reqSeq = 0;
  let hitsData = null;          // { paperId, query, data }
  let currentPage = null;
  let hitsInputTimer = null;
  let readerSearchQuery = '';   // PDF 탭 전용 검색어 (서가 state.searchQuery와 독립)

  function esc(str) {
    if (typeof escapeHtml === 'function') return escapeHtml(str);
    return String(str == null ? '' : str).replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
  }

  function icon(name, size) {
    const s = size || 13;
    return typeof lucideIcon === 'function' ? lucideIcon(name, `width="${s}" height="${s}"`) : '';
  }

  function els() {
    return {
      pane: document.getElementById('readerNotesPane'),
      panel: document.getElementById('readerAnnotsPanel'),
      tab: document.getElementById('btnReaderTabAnnots'),
      tabCount: document.getElementById('readerTabAnnotsCount'),
      hitsTab: document.getElementById('btnReaderTabHits'),
      hitsCount: document.getElementById('readerTabHitsCount'),
      hitsSearch: document.getElementById('readerHitsSearch'),
      hitsInput: document.getElementById('readerHitsInput'),
      hitsClear: document.getElementById('readerHitsClear'),
      hitsSearchCount: document.getElementById('readerHitsCount'),
      btnPaper: document.getElementById('btnReaderTabPaper'),
      btnCol: document.getElementById('btnReaderTabCol'),
      headerTitle: document.getElementById('readerNotesHeaderTitle'),
      headerSub: document.getElementById('readerNotesHeaderSub'),
      iconWrap: document.getElementById('readerNotesHeaderIconWrap'),
      colSelect: document.getElementById('readerTabColSelect'),
      colBadge: document.getElementById('readerColMembershipBadge'),
    };
  }

  function currentPaper() {
    return (typeof currentReaderPaper !== 'undefined' && currentReaderPaper) || state.selectedPaper || null;
  }

  /** PDF 탭 전용 검색어 (서가 state.searchQuery를 오염시키지 않음) */
  function readerQuery() {
    return (readerSearchQuery || '').trim();
  }

  function setReaderQuery(q) {
    readerSearchQuery = (q || '').trim();
    const e = els();
    if (e.hitsInput && document.activeElement !== e.hitsInput) {
      e.hitsInput.value = readerSearchQuery;
    }
    syncClearButton();
  }

  function setHeader(kind, sub) {
    const e = els();
    const isHits = kind === 'hits';
    if (e.iconWrap) e.iconWrap.innerHTML = icon(isHits ? 'text-search' : 'highlighter', 18);
    if (e.colSelect) {
      if (window.PaperdanaCollectionSelect && typeof window.PaperdanaCollectionSelect.setVisible === 'function') {
        window.PaperdanaCollectionSelect.setVisible(e.colSelect, false);
      } else {
        e.colSelect.style.display = 'none';
      }
    }
    if (e.colBadge) {
      e.colBadge.style.display = 'none';
      e.colBadge.classList.remove('is-assigned', 'is-unassigned');
      e.colBadge.textContent = '';
    }
    if (e.headerTitle) {
      e.headerTitle.style.display = '';
      e.headerTitle.textContent = isHits ? '검색 일치' : 'PDF 주석';
      e.headerTitle.removeAttribute('title');
    }
    if (e.pane) e.pane.classList.toggle('is-hits-view', isHits);
    if (e.hitsSearch) e.hitsSearch.hidden = !isHits;
    if (e.headerSub) {
      // '검색 일치'는 한 줄(입력칸)이라 부제 줄을 쓰지 않는다
      e.headerSub.style.display = isHits ? 'none' : '';
      if (!isHits) e.headerSub.textContent = sub == null ? '불러오는 중…' : sub;
      e.headerSub.removeAttribute('title');
    }
    if (isHits) {
      if (e.hitsInput && document.activeElement !== e.hitsInput) e.hitsInput.value = readerQuery();
      syncClearButton();
    }
  }

  function setHitsSearchCount(n) {
    const e = els();
    if (!e.hitsSearchCount) return;
    if (n == null) {
      e.hitsSearchCount.textContent = '';
      e.hitsSearchCount.classList.remove('is-zero');
      return;
    }
    e.hitsSearchCount.textContent = `${n}곳`;
    e.hitsSearchCount.classList.toggle('is-zero', n === 0);
  }

  function syncClearButton() {
    const e = els();
    if (e.hitsClear && e.hitsInput) e.hitsClear.hidden = !e.hitsInput.value;
  }

  function setTabCount(count) {
    const e = els();
    if (e.tabCount) e.tabCount.textContent = count ? String(count) : '';
  }

  /** '검색 일치' 탭은 항상 보이고(v0.10.6), 검색어가 있을 때만 개수를 붙인다 */
  function setHitsTab(count) {
    const e = els();
    if (e.hitsCount) e.hitsCount.textContent = count > 0 ? String(count) : '';
  }

  // ── 목록 그리기 ─────────────────────────────────────────────────────────
  function groupByPage(items) {
    const pages = new Map();
    items.forEach(a => {
      const key = a.page;
      if (!pages.has(key)) pages.set(key, { page: a.page, logical: a.logical_page, rows: [], textless: {} });
      const g = pages.get(key);
      const hasText = (a.quote && a.quote.trim()) || (a.comment && a.comment.trim());
      if (!hasText && TEXTLESS_KINDS.has(a.kind)) {
        g.textless[a.kind] = (g.textless[a.kind] || 0) + 1;
      } else {
        g.rows.push(a);
      }
    });
    return Array.from(pages.values()).sort((x, y) => x.page - y.page);
  }

  function formatRectAttr(rect) {
    if (!Array.isArray(rect) || rect.length !== 4) return '';
    const nums = rect.map(Number);
    if (nums.some(n => !Number.isFinite(n))) return '';
    return ` data-rect="${nums.map(n => n.toFixed(2)).join(',')}"`;
  }

  function parseRectAttr(el) {
    if (!el || !el.dataset || !el.dataset.rect) return null;
    const parts = String(el.dataset.rect).split(',').map(Number);
    if (parts.length !== 4 || parts.some(n => !Number.isFinite(n))) return null;
    return parts;
  }

  function safeCssColor(raw, fallback) {
    const s = String(raw || '').trim();
    if (/^#[0-9a-fA-F]{3,8}$/.test(s)) return s;
    if (/^rgba?\(\s*\d{1,3}\s*,\s*\d{1,3}\s*,\s*\d{1,3}(?:\s*,\s*(?:0|1|0?\.\d+))?\s*\)$/.test(s)) return s;
    if (/^var\(--[a-zA-Z0-9_-]+\)$/.test(s)) return s;
    return fallback;
  }

  function rowHtml(a) {
    const dot = `<span class="ra-dot" style="background:${safeCssColor(a.color, 'var(--text-dim)')}"></span>`;
    const quote = a.quote && a.quote.trim()
      ? `<span class="ra-quote">${esc(a.quote.trim())}</span>` : '';
    const comment = a.comment && a.comment.trim()
      ? `<span class="ra-comment">${esc(a.comment.trim())}</span>` : '';
    return `
      <button type="button" class="ra-item" data-page="${a.page}"${formatRectAttr(a.rect)}>
        ${dot}
        <span class="ra-body">${quote}${comment}</span>
      </button>`;
  }

  /** 쪽별로 묶은 주석 목록 HTML (리더 주석 탭 · 상세 페이지 사이드바가 함께 쓴다, v0.10.3). 항목마다 data-page. */
  function listHtml(items) {
    const groups = groupByPage(items || []);
    return groups.map(g => {
      const textless = Object.keys(g.textless).map(k =>
        `<button type="button" class="ra-item ra-item-textless" data-page="${g.page}">
           ${icon(k === 'ink' ? 'pen-tool' : 'stamp', 12)}<span>${esc(KIND_LABELS[k] || KIND_LABELS.other)} 주석 ${g.textless[k]}개</span>
         </button>`).join('');
      return `
        <section class="ra-page">
          <button type="button" class="ra-page-head" data-page="${g.page}">
            <span class="ra-page-logical">${esc(g.logical)}쪽</span>
            ${String(g.logical) !== String(g.page) ? `<span class="ra-page-phys">(${g.page}p)</span>` : ''}
          </button>
          ${g.rows.map(rowHtml).join('')}
          ${textless}
        </section>`;
    }).join('');
  }

  function renderAnnots(data) {
    const e = els();
    if (!e.panel) return;
    const items = (data && data.annotations) || [];
    if (!data || data.available === false) {
      e.panel.innerHTML = `<div class="ra-empty">PDF 주석을 읽을 수 없습니다. (파일 없음·암호 걸림·손상)</div>`;
      return;
    }
    if (!items.length) {
      e.panel.innerHTML = `<div class="ra-empty">이 PDF에는 주석이 없습니다.<br>형광펜이나 메모를 달고 저장하면 여기에 쪽 순서로 모입니다.</div>`;
      return;
    }
    e.panel.innerHTML = listHtml(items);
    markCurrentPage();
  }

  function renderHits(data) {
    const e = els();
    if (!e.panel) return;
    const hits = (data && data.hits) || [];
    const p = currentPaper();
    if (!readerQuery()) {
      e.panel.innerHTML = `<div class="ra-empty">검색어 입력 시 이 논문 본문에서 찾음</div>`;
      return;
    }
    if (!hits.length || !p) {
      e.panel.innerHTML = `<div class="ra-empty">이 논문에 본문 일치 없음</div>`;
      return;
    }
    const rows = global.FulltextInspector && typeof global.FulltextInspector.hitRowsHtml === 'function'
      ? global.FulltextInspector.hitRowsHtml(p.id, hits) : '';
    e.panel.innerHTML = `<div class="ft-hits ra-hits">${rows}</div>`;
    markCurrentPage();
  }

  /** 지금 보고 있는 쪽의 줄을 옅게 표시 */
  function markCurrentPage() {
    const e = els();
    if (!e.panel || !openKind) return;
    e.panel.querySelectorAll('[data-page]').forEach(el => {
      el.classList.toggle('is-current-page', currentPage != null && Number(el.dataset.page) === currentPage);
    });
  }

  function fetchHits(p) {
    const q = readerQuery();
    if (!q || !p) return Promise.resolve(null);
    if (hitsData && hitsData.paperId === p.id && hitsData.query === q) return Promise.resolve(hitsData.data);
    const params = new URLSearchParams({ q });
    return fetch(`/api/papers/${p.id}/search-hits?${params.toString()}`)
      .then(r => (r.ok ? r.json() : null))
      .then(d => {
        if (d) hitsData = { paperId: p.id, query: q, data: d };
        return d;
      })
      .catch(() => null);
  }

  async function load() {
    const p = currentPaper();
    const e = els();
    if (!p || !e.panel || !openKind) return;
    paperId = p.id;
    const seq = ++reqSeq;
    const kind = openKind;
    setHeader(kind, null);
    e.panel.innerHTML = `<div class="ra-empty">불러오는 중…</div>`;
    try {
      if (kind === 'hits') {
        const q = readerQuery();
        const data = await fetchHits(p);
        if (seq !== reqSeq) return;
        const n = data && data.hits ? data.hits.length : 0;
        setHitsTab(q ? n : 0);
        setHitsSearchCount(q ? n : null);
        renderHits(data);
        return;
      }
      const res = await fetch(`/api/papers/${p.id}/annotations`);
      if (seq !== reqSeq) return;
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      if (seq !== reqSeq) return;
      setTabCount(data.count);
      setHeader('annots', `${data.count}개`);
      renderAnnots(data);
    } catch (err) {
      if (seq !== reqSeq) return;
      console.warn('[ReaderAnnotations] load failed', err);
      e.panel.innerHTML = `<div class="ra-empty">목록을 불러오지 못했습니다.</div>`;
    }
  }

  // ── 열기·닫기 ───────────────────────────────────────────────────────────
  async function openTab(kind) {
    const next = kind === 'hits' ? 'hits' : 'annots';
    const e = els();
    if (!e.pane || !e.panel) return;
    // 메모를 쓰던 중이면 먼저 저장하고 보기 모드로 돌린다 (보기 탭은 읽기 전용)
    if (typeof setReaderNotesMode === 'function' && typeof readerNotesMode !== 'undefined' && readerNotesMode === 'edit') {
      setReaderNotesMode('preview');
    }
    openKind = next;
    e.pane.classList.add('is-annots-tab');
    if (next === 'hits') setHeader('hits');
    e.panel.hidden = false;
    if (e.tab) e.tab.classList.toggle('active', next === 'annots');
    if (e.hitsTab) e.hitsTab.classList.toggle('active', next === 'hits');
    if (e.btnPaper) e.btnPaper.classList.remove('active');
    if (e.btnCol) e.btnCol.classList.remove('active');
    await load();
    // 검색어가 없으면 바로 칠 수 있게
    if (next === 'hits' && !readerQuery() && e.hitsInput) e.hitsInput.focus({ preventScroll: true });
  }

  function closeTab() {
    const e = els();
    if (!openKind) return;
    openKind = null;
    if (e.pane) e.pane.classList.remove('is-annots-tab', 'is-hits-view');
    if (e.hitsSearch) e.hitsSearch.hidden = true;
    if (e.panel) e.panel.hidden = true;
    if (e.tab) e.tab.classList.remove('active');
    if (e.hitsTab) e.hitsTab.classList.remove('active');
    const active = typeof readerNotesActiveTab !== 'undefined' ? readerNotesActiveTab : 'paper';
    if (e.btnPaper) e.btnPaper.classList.toggle('active', active === 'paper');
    if (e.btnCol) e.btnCol.classList.toggle('active', active === 'collection');
    if (typeof updateReaderNotesHeaderContext === 'function') updateReaderNotesHeaderContext(currentPaper());
  }

  /** 리더가 새 논문으로 열릴 때: 탭을 닫고 개수 배지만 새로 받는다 ('검색 일치' 탭은 일치가 있을 때만 보임). */
  function reset(paper) {
    clearTimeout(hitsInputTimer);
    hitsInputTimer = null;
    closeTab();
    reqSeq++;
    paperId = paper ? paper.id : null;
    currentPage = null;
    setTabCount(0);
    setHitsTab(0);
    const e = els();
    if (e.panel) e.panel.innerHTML = '';
    const seq = reqSeq;
    if (paper && paper.id) {
      fetch(`/api/papers/${paper.id}/annotations`).then(r => (r.ok ? r.json() : null)).then(d => {
        if (d && seq === reqSeq) setTabCount(d.count);
      }).catch(() => {});
    }
    if (paper && readerQuery()) {
      fetchHits(paper).then(d => {
        if (seq === reqSeq) setHitsTab(d && d.hits ? d.hits.length : 0);
      });
    }
  }

  function reload(changedPaperId) {
    if (changedPaperId != null && paperId != null && changedPaperId !== paperId) return;
    if (openKind) {
      load();
    } else {
      const p = currentPaper();
      if (p) reset(p);
    }
  }

  // ── 리더 안 검색 (v0.10.6) ─────────────────────────────────────────────
  /** PDF 화면 강조도 같은 검색어로 (PDF.js 찾기에 전달, 빈 검색어면 강조 끔) */
  function syncPdfFind(query) {
    try {
      const frame = (typeof global.getActivePdfFrame === 'function')
        ? global.getActivePdfFrame()
        : document.getElementById('pdfFrame');
      const app = frame && frame.contentWindow && frame.contentWindow.PDFViewerApplication;
      if (!app || !app.eventBus) return;
      const terms = query && global.FulltextInspector && typeof global.FulltextInspector.highlightTerms === 'function'
        ? global.FulltextInspector.highlightTerms(query) : (query || '');
      app.eventBus.dispatch('find', {
        source: null, type: '', query: terms, caseSensitive: false, entireWord: false,
        highlightAll: true, findPrevious: false, matchDiacritics: false,
      });
    } catch (err) {
      console.debug('[ReaderAnnotations] pdf find sync skipped', err);
    }
  }

  /**
   * PDF 리더 내부 '검색 일치' 입력칸에서 검색어를 바꿨을 때.
   * 멀티탭에서 서가 검색(state.searchQuery / dom.searchInput / loadPapers)을 덮지 않고
   * 현재 PDF 탭의 검색 일치 및 PDF.js 강조만 독립 갱신한다.
   */
  function applyReaderQuery(raw, typed) {
    const query = (raw || '').trim();
    if (query === readerQuery() && hitsData) return;
    readerSearchQuery = query;
    if (global.WorkspaceTabs && typeof global.WorkspaceTabs.getActiveTab === 'function') {
      const tab = global.WorkspaceTabs.getActiveTab();
      if (tab && tab.reader) tab.reader.search = query;
    }
    hitsData = null;
    syncPdfFind(query);
    if (typeof global.renderReaderNotesPreview === 'function') {
      global.renderReaderNotesPreview();
    }
    const p = currentPaper();
    const targetPid = p ? p.id : null;
    if (openKind === 'hits') {
      load();
    } else {
      if (p && query) {
        const qSnap = query;
        fetchHits(p).then(d => {
          const cur = currentPaper();
          if (cur && cur.id === targetPid && readerQuery() === qSnap) {
            setHitsTab(d && d.hits ? d.hits.length : 0);
          }
        });
      } else setHitsTab(0);
    }
  }

  function bindHitsInput() {
    const e = els();
    if (!e.hitsInput || e.hitsInput.dataset.bound === '1') return;
    e.hitsInput.dataset.bound = '1';
    e.hitsInput.addEventListener('input', () => {
      syncClearButton();
      clearTimeout(hitsInputTimer);
      hitsInputTimer = setTimeout(() => applyReaderQuery(e.hitsInput.value, true), 250);
    });
    e.hitsInput.addEventListener('keydown', (ev) => {
      // 입력 중 글자가 리더·서가 단축키로 새지 않게 (Esc 는 리더 닫기 그대로)
      if (ev.key !== 'Escape') ev.stopPropagation();
      if (ev.key === 'Enter' && !ev.isComposing) {
        ev.preventDefault();
        clearTimeout(hitsInputTimer);
        applyReaderQuery(e.hitsInput.value, true);
      }
    });
    if (e.hitsClear) {
      e.hitsClear.addEventListener('click', (ev) => {
        ev.preventDefault();
        ev.stopPropagation();
        clearTimeout(hitsInputTimer);
        e.hitsInput.value = '';
        syncClearButton();
        applyReaderQuery('', true);
        e.hitsInput.focus({ preventScroll: true });
      });
    }
  }

  /** PDF 쪽이 바뀔 때 pdf_viewer.js 가 부른다: 목록에서 지금 쪽의 줄을 옅게 표시 */
  function onPageChanged(page) {
    currentPage = Number(page) || null;
    markCurrentPage();
  }

  function bindOnce() {
    bindHitsInput();
    const e = els();
    if (e.tab && !e.tab.dataset.bound) {
      e.tab.dataset.bound = 'true';
      e.tab.addEventListener('click', () => { if (openKind !== 'annots') openTab('annots'); });
    }
    if (e.hitsTab && !e.hitsTab.dataset.bound) {
      e.hitsTab.dataset.bound = 'true';
      e.hitsTab.addEventListener('click', () => { if (openKind !== 'hits') openTab('hits'); });
    }
    if (e.panel && !e.panel.dataset.bound) {
      e.panel.dataset.bound = 'true';
      e.panel.addEventListener('click', (ev) => {
        const item = ev.target.closest('[data-page]');
        if (!item) return;
        ev.preventDefault();
        ev.stopPropagation();
        const page = Number(item.dataset.page) || 1;
        const rect = parseRectAttr(item);
        if (typeof jumpPdfToPage === 'function') jumpPdfToPage(page, rect);
      });
    }
  }

  global.ReaderAnnotations = {
    isOpen: () => !!openKind,
    getOpenKind: () => openKind,
    open: openTab,
    close: closeTab,
    reset,
    reload,
    bindOnce,
    listHtml,
    parseRectAttr,
    onPageChanged,
    getReaderQuery: readerQuery,
    setReaderQuery,
  };
})(window);
