/**
 * sheet_view.js — 데스크톱 서가 '시트형' 레이아웃 모듈 (A4, v0.12.47)
 * ---------------------------------------------------------------------------
 * - 열 순서·표시 여부·너비(px)는 기기별 localStorage('paperdana_sheet_columns')에 저장한다.
 * - 기본 열: [고정 상태 슬롯] + 저자 | 연도 | 제목 | 학술지 | 마커 | 시스템 표시
 * - 추가 열: 부제, 발행처, 발행월, 권·호, 페이지, 자료유형, 언어, 키워드, 태그, 컬렉션, DOI, 쪽수, 파일 크기, 파일명, 추가일, 수정일
 * - 헤더 고정(sticky), 클릭 정렬, 드래그 열 순서 변경, 경계선 드래그 너비 조절, '+' 열 관리 팝오버 제공.
 */
(function (global) {
  'use strict';

  const STORAGE_KEY = 'paperdana_sheet_columns';
  const CONFIG_VERSION = 3;
  const STATUS_COL_WIDTH = 34;
  const PICKER_COL_WIDTH = 38;
  const SYSTEM_HIT_MIN_WIDTH = 88;
  const SYSTEM_DUAL_HIT_MIN_WIDTH = 112;

  const COL_TO_HIGHLIGHT_FIELD = {
    title: 'title',
    subtitle: 'subtitle',
    author: 'authors',
    year: 'year',
    journal: 'journal',
    volume_issue: 'volume',
    publisher: 'publisher',
    keywords: 'keywords',
    tags: 'tags',
    filename: 'filename',
  };

  const DEFAULT_COLUMNS = ['author', 'year', 'title', 'journal', 'markers', 'system'];

  const COLUMN_DEFS = [
    { id: 'author', label: '저자', defaultWidth: 80, minWidth: 68, sortAsc: 'author', sortDesc: 'author_desc', defaultSort: 'author' },
    { id: 'year', label: '연도', defaultWidth: 65, minWidth: 54, sortAsc: 'year_asc', sortDesc: 'year_desc', defaultSort: 'year_desc' },
    { id: 'title', label: '제목', defaultWidth: 320, minWidth: 140, sortAsc: 'title', sortDesc: 'title_desc', defaultSort: 'title' },
    { id: 'journal', label: '학술지', defaultWidth: 155, minWidth: 80, sortAsc: 'journal', sortDesc: 'journal_desc', defaultSort: 'journal' },
    { id: 'markers', label: '커스텀 마커', defaultWidth: 132, minWidth: 128 },
    { id: 'system', label: '시스템 마커', defaultWidth: 88, minWidth: 68 },
    { id: 'subtitle', label: '부제', defaultWidth: 210, minWidth: 90 },
    { id: 'publisher', label: '발행처', defaultWidth: 150, minWidth: 80 },
    { id: 'month', label: '발행월', defaultWidth: 68, minWidth: 54 },
    { id: 'volume_issue', label: '권·호', defaultWidth: 86, minWidth: 64 },
    { id: 'pages', label: '페이지', defaultWidth: 90, minWidth: 60 },
    { id: 'doc_type', label: '자료유형', defaultWidth: 112, minWidth: 76 },
    { id: 'language', label: '언어', defaultWidth: 80, minWidth: 60 },
    { id: 'keywords', label: '키워드', defaultWidth: 185, minWidth: 80 },
    { id: 'tags', label: '태그', defaultWidth: 150, minWidth: 80 },
    { id: 'collections', label: '컬렉션', defaultWidth: 175, minWidth: 80 },
    { id: 'doi', label: 'DOI', defaultWidth: 170, minWidth: 80 },
    { id: 'page_count', label: '쪽수', defaultWidth: 66, minWidth: 54 },
    { id: 'file_size', label: '크기', defaultWidth: 84, minWidth: 64 },
    { id: 'filename', label: '파일명', defaultWidth: 210, minWidth: 90 },
    { id: 'created_at', label: '추가일', defaultWidth: 136, minWidth: 96, sortAsc: 'oldest', sortDesc: 'newest', defaultSort: 'newest' },
    { id: 'updated_at', label: '수정일', defaultWidth: 136, minWidth: 96 }
  ];

  const COLUMN_MAP = Object.fromEntries(COLUMN_DEFS.map(c => [c.id, c]));

  function _esc(v) {
    if (global.PaperdanaCore && typeof global.PaperdanaCore.escapeHtml === 'function') {
      return global.PaperdanaCore.escapeHtml(v);
    }
    if (typeof global.escapeHtml === 'function') return global.escapeHtml(v);
    return String(v ?? '').replace(/[&<>"']/g, ch => (
      { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]
    ));
  }

  function buildDefaultConfig() {
    const widths = {};
    for (const def of COLUMN_DEFS) widths[def.id] = def.defaultWidth;
    return {
      version: CONFIG_VERSION,
      order: DEFAULT_COLUMNS.slice(),
      widths
    };
  }

  function sanitizeConfig(raw) {
    const defCfg = buildDefaultConfig();
    if (!raw || typeof raw !== 'object') return defCfg;

    const seen = new Set();
    const order = [];
    if (Array.isArray(raw.order)) {
      for (const id of raw.order) {
        if (typeof id === 'string' && COLUMN_MAP[id] && !seen.has(id)) {
          seen.add(id);
          order.push(id);
        }
      }
    }
    if (order.length === 0) {
      order.push(...DEFAULT_COLUMNS);
    }

    const widths = { ...defCfg.widths };
    if (raw.widths && typeof raw.widths === 'object') {
      for (const [id, val] of Object.entries(raw.widths)) {
        const def = COLUMN_MAP[id];
        if (!def) continue;
        const num = Number(val);
        if (Number.isFinite(num) && num > 0) {
          widths[id] = Math.max(def.minWidth, Math.min(1200, Math.round(num)));
        }
      }
    }
    return { version: CONFIG_VERSION, order, widths };
  }

  function getConfig() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (!parsed || Number(parsed.version) !== CONFIG_VERSION) {
          const fresh = buildDefaultConfig();
          localStorage.setItem(STORAGE_KEY, JSON.stringify(fresh));
          return fresh;
        }
        return sanitizeConfig(parsed);
      }
    } catch (_) { }
    return buildDefaultConfig();
  }

  function saveConfig(cfg) {
    const clean = sanitizeConfig(cfg);
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(clean));
    } catch (_) { }
    return clean;
  }

  function resetConfig() {
    const def = buildDefaultConfig();
    try {
      localStorage.removeItem(STORAGE_KEY);
    } catch (_) { }
    return def;
  }

  function getVisibleColumnDefs(cfg) {
    const c = cfg || getConfig();
    return c.order.map(id => COLUMN_MAP[id]).filter(Boolean);
  }

  function getVisibleMetaFields(cfg) {
    const c = cfg || getConfig();
    const fields = [];
    for (const id of c.order) {
      const mapped = COL_TO_HIGHLIGHT_FIELD[id];
      if (mapped && !fields.includes(mapped)) fields.push(mapped);
    }
    return fields;
  }

  function buildGridTemplateColumns(hitColCountOrBool, cfg) {
    const c = cfg || getConfig();
    const hitCount = typeof hitColCountOrBool === 'number'
      ? hitColCountOrBool
      : (hitColCountOrBool ? 1 : 0);
    const tracks = [`${STATUS_COL_WIDTH}px`];
    for (const id of c.order) {
      const def = COLUMN_MAP[id];
      if (!def) continue;
      let w = Math.max(def.minWidth, c.widths[id] || def.defaultWidth);
      if (id === 'system' && hitCount >= 2) w = Math.max(w, SYSTEM_DUAL_HIT_MIN_WIDTH);
      else if (id === 'system' && hitCount === 1) w = Math.max(w, SYSTEM_HIT_MIN_WIDTH);
      if (id === 'system' && global.state && global.state.activeCollectionId === null && global.state.onlyRecentRead) {
        w = Math.max(w, 136);
      }
      tracks.push(`${w}px`);
    }
    tracks.push(`minmax(${PICKER_COL_WIDTH}px, 1fr)`);
    return tracks.join(' ');
  }

  function applyGridCssVars(gridEl, hasBodyHitCol, cfg) {
    if (!gridEl) return;
    gridEl.style.setProperty('--sheet-grid-cols', buildGridTemplateColumns(hasBodyHitCol, cfg));
  }

  function getSortDirectionForCol(def, sortBy) {
    if (!def || !def.sortAsc || !sortBy) return '';
    if (sortBy === def.sortAsc) return 'asc';
    if (sortBy === def.sortDesc) return 'desc';
    return '';
  }

  function getNextSortValueForCol(def, currentSortBy) {
    if (!def || !def.sortAsc) return null;
    if (currentSortBy === def.sortAsc) return def.sortDesc;
    if (currentSortBy === def.sortDesc) return def.sortAsc;
    return def.defaultSort || def.sortDesc || def.sortAsc;
  }

  function formatCellText(colId, paper, ctx) {
    switch (colId) {
      case 'author': {
        if (ctx && ctx.authorsText !== undefined) {
          return { text: ctx.authorUnknown ? '(저자 미상)' : ctx.authorsText, dim: ctx.authorUnknown };
        }
        const rawA = typeof paper.authors === 'string' ? paper.authors.trim() : '';
        const unkA = !rawA || rawA.toLowerCase() === 'unknown' || rawA === '저자 미상' || rawA === '(저자 미상)';
        return { text: unkA ? '(저자 미상)' : rawA, dim: unkA };
      }
      case 'year': {
        if (ctx && ctx.yearText !== undefined) {
          return { text: ctx.yearUnknown ? '미상' : ctx.yearText, dim: ctx.yearUnknown };
        }
        const rawY = paper.year !== null && paper.year !== undefined ? String(paper.year).trim() : '';
        const unkY = !rawY || rawY.toLowerCase() === 'unknown' || rawY === '미상' || rawY === '연도 미상' || rawY === '(연도 미상)';
        return { text: unkY ? '미상' : rawY, dim: unkY };
      }
      case 'title':
        return { text: (paper.title && String(paper.title).trim()) || paper.filename || '(제목 없음)', dim: false };
      case 'subtitle':
        return { text: (paper.subtitle && String(paper.subtitle).trim()) || '', dim: false };
      case 'journal': {
        if (ctx && ctx.journalCite !== undefined) {
          return { text: ctx.journalCite || '', dim: false };
        }
        const venue = typeof global.formatCardVenue === 'function' ? global.formatCardVenue(paper) : (paper.journal || '');
        return { text: venue || '', dim: false };
      }
      case 'publisher':
        return { text: (paper.publisher && String(paper.publisher).trim()) || '', dim: false };
      case 'month':
        return { text: paper.month !== null && paper.month !== undefined ? String(paper.month).trim() : '', dim: false };
      case 'volume_issue': {
        const vol = paper.volume !== null && paper.volume !== undefined ? String(paper.volume).trim() : '';
        const iss = paper.issue !== null && paper.issue !== undefined ? String(paper.issue).trim() : '';
        if (vol && iss) return { text: `${vol}-${iss}`, dim: false };
        return { text: vol || iss || '', dim: false };
      }
      case 'pages':
        return { text: (paper.pages && String(paper.pages).trim()) || '', dim: false };
      case 'doc_type': {
        const dt = paper.doc_type ? String(paper.doc_type).trim() : '';
        const labels = ctx.docTypeLabels || {};
        return { text: labels[dt] || dt, dim: false };
      }
      case 'language': {
        const lang = paper.language ? String(paper.language).trim().toLowerCase() : '';
        const labels = ctx.languageLabels || {};
        return { text: labels[lang] || lang, dim: false };
      }
      case 'keywords':
        return { text: (paper.keywords && String(paper.keywords).trim()) || '', dim: false };
      case 'tags':
        return { text: (paper.tags && String(paper.tags).trim()) || '', dim: false };
      case 'collections':
        if (Array.isArray(paper.collections) && paper.collections.length) {
          return { text: paper.collections.map(c => c.name).filter(Boolean).join(', '), dim: false };
        }
        return { text: '', dim: false };
      case 'doi':
        return { text: (paper.doi && String(paper.doi).trim()) || '', dim: false };
      case 'page_count':
        return { text: paper.page_count ? `${paper.page_count}p` : '', dim: false };
      case 'file_size':
        if (paper.file_size && typeof global.formatFileSize === 'function') {
          return { text: global.formatFileSize(paper.file_size), dim: false };
        }
        return { text: '', dim: false };
      case 'filename':
        return { text: paper.filename || '', dim: false };
      case 'created_at':
        if (paper.created_at && typeof global.formatDateTimeString === 'function') {
          return { text: global.formatDateTimeString(paper.created_at, false), dim: false };
        }
        return { text: paper.created_at || '', dim: false };
      case 'updated_at':
        if (paper.updated_at && typeof global.formatDateTimeString === 'function') {
          return { text: global.formatDateTimeString(paper.updated_at, false), dim: false };
        }
        return { text: paper.updated_at || '', dim: false };
      default:
        return { text: '', dim: false };
    }
  }

  function renderRowInnerHtml(paper, ctx, cfg) {
    const c = cfg || getConfig();
    const statusHtml = `
      <div class="sheet-cell sheet-cell-status">
        <div class="list-col-status">${ctx.statusBadgesHtml}</div>
      </div>`;

    const cellsHtml = c.order.map(id => {
      const def = COLUMN_MAP[id];
      if (!def) return '';
      if (id === 'markers') {
        return `
          <div class="sheet-cell sheet-cell-markers" data-col="markers">
            <div class="list-col-markers">
              ${ctx.sheetMarkersStripHtml || ctx.markerCapsuleHtml || ''}
            </div>
          </div>`;
      }
      if (id === 'system') {
        return `
          <div class="sheet-cell sheet-cell-system" data-col="system">
            <div class="list-col-system">
              ${ctx.systemIndicatorsHtml}
            </div>
          </div>`;
      }
      const { text, dim } = formatCellText(id, paper, ctx);
      const escText = _esc(text);
      const emptyCls = !text ? ' is-empty' : (dim ? ' is-unknown' : '');
      const hlField = COL_TO_HIGHLIGHT_FIELD[id];
      let innerHtml = text ? escText : '—';
      let hlAttrs = '';
      if (text && !dim && hlField && ctx && ctx.metaSpec && ctx.metaSpec.active
          && typeof global.getMetaHighlightTerms === 'function'
          && typeof global.highlightMetaTextHtml === 'function') {
        const terms = global.getMetaHighlightTerms(ctx.metaSpec, hlField);
        if (terms.length) {
          const hl = global.highlightMetaTextHtml(text, terms);
          if (hl.hasHit) {
            innerHtml = hl.html;
            hlAttrs = ` data-meta-hl-field="${hlField}" data-meta-hl-raw="${escText}"`;
          }
        }
      }
      return `
        <div class="sheet-cell sheet-cell-${id}${emptyCls}" data-col="${id}">
          <span class="sheet-cell-text"${hlAttrs}>${innerHtml}</span>
        </div>`;
    }).join('');

    return `${statusHtml}${cellsHtml}<div class="sheet-cell sheet-cell-filler" aria-hidden="true"></div>`;
  }

  let _measureCanvasCtx = null;
  function getMeasureCtx() {
    if (_measureCanvasCtx) return _measureCanvasCtx;
    if (typeof document === 'undefined' || !document.createElement) return null;
    try {
      const canvas = document.createElement('canvas');
      _measureCanvasCtx = canvas.getContext('2d');
      return _measureCanvasCtx;
    } catch (_) {
      return null;
    }
  }

  function computeAutoFitWidth(colId, gridEl, papers, helperCtx) {
    const def = COLUMN_MAP[colId];
    if (!def) return 120;
    if (colId === 'markers' || colId === 'system') {
      return def.defaultWidth;
    }

    const ctx2d = getMeasureCtx();
    const headerCell = gridEl ? gridEl.querySelector(`.sheet-header-cell[data-col="${colId}"]`) : null;
    const sampleCell = gridEl ? gridEl.querySelector(`.sheet-row .sheet-cell-${colId} .sheet-cell-text`) : null;

    let headerFont = '600 12.5px Pretendard, sans-serif';
    let cellFont = (colId === 'title' || colId === 'author' || colId === 'year')
      ? '600 13.5px Pretendard, sans-serif'
      : '400 13.5px Pretendard, sans-serif';
    if (typeof global.getComputedStyle === 'function') {
      if (headerCell) {
        const hs = global.getComputedStyle(headerCell);
        if (hs && hs.font) headerFont = hs.font;
      }
      if (sampleCell) {
        const cs = global.getComputedStyle(sampleCell);
        if (cs && cs.font) cellFont = cs.font;
      }
    }

    const measurePx = (str, font) => {
      if (!str) return 0;
      if (ctx2d) {
        ctx2d.font = font;
        return ctx2d.measureText(str).width;
      }
      return String(str).length * 9;
    };

    // 헤더 너비 (+ 정렬 화살표 여유) + 셀 좌우 패딩
    let maxPx = measurePx(def.label, headerFont) + (def.sortAsc ? 40 : 24);

    // 대용량 서가에서도 즉시 계산되도록 전체 논문 중 문자열 길이 상위 15개만 정밀 측정
    const paperList = Array.isArray(papers) ? papers : [];
    const topTexts = [];
    let minTopLen = 0;
    const ctx = helperCtx || {};
    for (let i = 0; i < paperList.length; i++) {
      const { text } = formatCellText(colId, paperList[i], ctx);
      if (!text) continue;
      if (topTexts.length < 15) {
        topTexts.push(text);
        if (topTexts.length === 15) {
          topTexts.sort((a, b) => a.length - b.length);
          minTopLen = topTexts[0].length;
        }
      } else if (text.length > minTopLen) {
        topTexts[0] = text;
        topTexts.sort((a, b) => a.length - b.length);
        minTopLen = topTexts[0].length;
      }
    }

    for (const t of topTexts) {
      const w = measurePx(t, cellFont) + 24;
      if (w > maxPx) maxPx = w;
    }

    return Math.max(def.minWidth, Math.min(640, Math.ceil(maxPx)));
  }

  function renderHeaderElement(sortBy, cfg) {
    const c = cfg || getConfig();
    const header = document.createElement('div');
    header.className = 'sheet-header';
    header.setAttribute('role', 'row');

    const colsHtml = c.order.map(id => {
      const def = COLUMN_MAP[id];
      if (!def) return '';
      const sortDir = getSortDirectionForCol(def, sortBy);
      const sortableCls = def.sortAsc ? ' is-sortable' : '';
      const sortedCls = sortDir ? ` is-sorted is-sorted-${sortDir}` : '';
      const sortIconHtml = sortDir === 'asc'
        ? `<span class="sheet-sort-icon">${lucideIcon('arrow-up', 'width="12" height="12"')}</span>`
        : (sortDir === 'desc'
          ? `<span class="sheet-sort-icon">${lucideIcon('arrow-down', 'width="12" height="12"')}</span>`
          : '');

      return `
        <div class="sheet-header-cell sheet-header-${id}${sortableCls}${sortedCls}"
             data-col="${id}" draggable="true" role="columnheader">
          <span class="sheet-header-label">${_esc(def.label)}</span>
          ${sortIconHtml}
          <span class="sheet-col-resizer" data-resize-col="${id}"></span>
        </div>`;
    }).join('');

    header.innerHTML = `
      <div class="sheet-header-cell sheet-header-status" role="columnheader" aria-label="상태"></div>
      ${colsHtml}
      <div class="sheet-header-cell sheet-header-picker">
        <button type="button" class="btn-sheet-col-picker" id="btnSheetColPicker" aria-label="시트 열 추가·제외">
          ${lucideIcon('plus', 'width="14" height="14"')}
        </button>
      </div>`;
    return header;
  }

  let activePopoverEl = null;
  let activeOutsideHandler = null;
  let activeKeyHandler = null;
  let activeScrollHandler = null;
  let suppressNextHeaderClickUntil = 0;

  function closeColumnPickerPopover() {
    if (activePopoverEl && activePopoverEl.parentNode) {
      activePopoverEl.remove();
    }
    activePopoverEl = null;
    if (activeOutsideHandler) {
      document.removeEventListener('mousedown', activeOutsideHandler, true);
      activeOutsideHandler = null;
    }
    if (activeKeyHandler) {
      document.removeEventListener('keydown', activeKeyHandler);
      activeKeyHandler = null;
    }
    if (activeScrollHandler) {
      window.removeEventListener('resize', activeScrollHandler);
      activeScrollHandler = null;
    }
  }

  function syncColumnPickerPopoverUI(popover, cfg) {
    if (!popover || !cfg) return;
    const activeSet = new Set(cfg.order);
    const titleEl = popover.querySelector('.sheet-col-picker-title');
    if (titleEl) {
      titleEl.textContent = `시트 표시 열 (${cfg.order.length}/${COLUMN_DEFS.length})`;
    }
    popover.querySelectorAll('.sheet-col-picker-item').forEach(item => {
      const chk = item.querySelector('.sheet-col-picker-chk');
      const box = item.querySelector('.sheet-col-picker-box');
      if (!chk) return;
      const checked = activeSet.has(chk.value);
      chk.checked = checked;
      chk.disabled = checked && cfg.order.length <= 1;
      item.classList.toggle('is-checked', checked);
      if (box) {
        box.innerHTML = checked ? lucideIcon('check', 'width="11" height="11"') : '';
      }
    });
  }

  function openColumnPickerPopover(anchorBtn, callbacks, coords = null) {
    if (window.ContextMenu && typeof window.ContextMenu.closeAll === 'function') {
      window.ContextMenu.closeAll();
    }
    if (activePopoverEl) {
      const wasSameAnchor = !coords && activePopoverEl._anchorBtn && activePopoverEl._anchorBtn.id === anchorBtn.id;
      closeColumnPickerPopover();
      if (wasSameAnchor) return;
    }

    const cfg = getConfig();
    const activeSet = new Set(cfg.order);

    const popover = document.createElement('div');
    popover.className = 'sheet-col-picker-popover';
    popover.id = 'sheetColPickerPopover';
    popover._anchorBtn = anchorBtn;

    const listItemsHtml = COLUMN_DEFS.map(def => {
      const checked = activeSet.has(def.id);
      const disableLast = checked && cfg.order.length <= 1;
      return `
        <label class="sheet-col-picker-item${checked ? ' is-checked' : ''}">
          <input type="checkbox" class="sheet-col-picker-chk" value="${def.id}"
                 ${checked ? 'checked' : ''} ${disableLast ? 'disabled' : ''}>
          <span class="sheet-col-picker-box">${checked ? lucideIcon('check', 'width="11" height="11"') : ''}</span>
          <span class="sheet-col-picker-name">${_esc(def.label)}</span>
        </label>`;
    }).join('');

    popover.innerHTML = `
      <div class="sheet-col-picker-head">
        <span class="sheet-col-picker-title">시트 표시 열 (${cfg.order.length}/${COLUMN_DEFS.length})</span>
        <button type="button" class="btn-sheet-col-reset" id="btnResetSheetCols">
          ${lucideIcon('rotate-ccw', 'width="12" height="12"')}
          <span>기본값</span>
        </button>
      </div>
      <div class="sheet-col-picker-list">
        ${listItemsHtml}
      </div>`;

    document.body.appendChild(popover);
    activePopoverEl = popover;

    const popRect = popover.getBoundingClientRect();
    let left;
    let top;
    if (coords && Number.isFinite(coords.x) && Number.isFinite(coords.y)) {
      left = Math.max(12, Math.min(window.innerWidth - popRect.width - 12, coords.x));
      top = Math.max(12, Math.min(window.innerHeight - popRect.height - 12, coords.y));
    } else {
      const rect = anchorBtn.getBoundingClientRect();
      left = Math.max(12, Math.min(window.innerWidth - popRect.width - 12, rect.right - popRect.width));
      top = Math.min(window.innerHeight - popRect.height - 12, rect.bottom + 6);
    }
    popover.style.left = `${Math.round(left)}px`;
    popover.style.top = `${Math.round(top)}px`;

    popover.querySelectorAll('.sheet-col-picker-chk').forEach(chk => {
      chk.addEventListener('change', () => {
        const cur = getConfig();
        const colId = chk.value;
        if (chk.checked) {
          if (!cur.order.includes(colId)) {
            cur.order.push(colId);
          }
        } else {
          if (cur.order.length <= 1) {
            chk.checked = true;
            return;
          }
          cur.order = cur.order.filter(id => id !== colId);
        }
        const saved = saveConfig(cur);
        syncColumnPickerPopoverUI(popover, saved);
        if (callbacks && typeof callbacks.onColumnsChanged === 'function') {
          callbacks.onColumnsChanged();
        }
      });
    });

    const resetBtn = popover.querySelector('#btnResetSheetCols');
    if (resetBtn) {
      resetBtn.addEventListener('click', () => {
        const def = resetConfig();
        syncColumnPickerPopoverUI(popover, def);
        if (callbacks && typeof callbacks.onColumnsChanged === 'function') {
          callbacks.onColumnsChanged();
        }
      });
    }

    activeOutsideHandler = (ev) => {
      if (popover.contains(ev.target) || (ev.target && ev.target.closest && ev.target.closest('#btnSheetColPicker'))) return;
      closeColumnPickerPopover();
    };
    activeKeyHandler = (ev) => {
      if (ev.key === 'Escape') closeColumnPickerPopover();
    };
    activeScrollHandler = () => closeColumnPickerPopover();

    document.addEventListener('mousedown', activeOutsideHandler, true);
    document.addEventListener('keydown', activeKeyHandler);
    window.addEventListener('resize', activeScrollHandler);
  }

  function attachHeaderListeners(gridEl, headerEl, hasBodyHitCol, callbacks) {
    if (!gridEl || !headerEl) return;

    // 1) '+' 열 관리 팝오버 버튼 & 헤더 행 우클릭
    const pickerBtn = headerEl.querySelector('#btnSheetColPicker');
    if (pickerBtn) {
      pickerBtn.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        openColumnPickerPopover(pickerBtn, callbacks);
      });
    }
    headerEl.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      e.stopPropagation();
      openColumnPickerPopover(pickerBtn || headerEl, callbacks, { x: e.clientX, y: e.clientY });
    });

    // 2) 경계선 드래그 너비 조절 & 더블클릭 기본 너비 복원
    headerEl.querySelectorAll('.sheet-col-resizer').forEach(resizer => {
      resizer.addEventListener('mousedown', (e) => {
        if (e.button !== 0) return;
        e.preventDefault();
        e.stopPropagation();
        const colId = resizer.dataset.resizeCol;
        const def = COLUMN_MAP[colId];
        if (!def) return;

        const cfg = getConfig();
        const startWidth = Math.max(def.minWidth, cfg.widths[colId] || def.defaultWidth);
        const startX = e.clientX;
        const headerCell = resizer.closest('.sheet-header-cell');
        if (headerCell) headerCell.setAttribute('draggable', 'false');
        document.body.classList.add('is-sheet-resizing');
        resizer.classList.add('is-active');

        const onMove = (moveEv) => {
          const delta = moveEv.clientX - startX;
          cfg.widths[colId] = Math.max(def.minWidth, Math.min(1000, Math.round(startWidth + delta)));
          applyGridCssVars(gridEl, hasBodyHitCol, cfg);
        };

        const onUp = () => {
          document.removeEventListener('mousemove', onMove);
          document.removeEventListener('mouseup', onUp);
          document.body.classList.remove('is-sheet-resizing');
          resizer.classList.remove('is-active');
          if (headerCell) headerCell.setAttribute('draggable', 'true');
          suppressNextHeaderClickUntil = Date.now() + 200;
          saveConfig(cfg);
          if (typeof global.scheduleSmartSearchWindowing === 'function') {
            global.scheduleSmartSearchWindowing();
          }
        };

        document.addEventListener('mousemove', onMove);
        document.addEventListener('mouseup', onUp);
      });

      resizer.addEventListener('dblclick', (e) => {
        e.preventDefault();
        e.stopPropagation();
        const colId = resizer.dataset.resizeCol;
        const def = COLUMN_MAP[colId];
        if (!def) return;
        const cfg = getConfig();
        const papers = (callbacks && typeof callbacks.getPapers === 'function') ? callbacks.getPapers() : [];
        const helperCtx = (callbacks && typeof callbacks.getCellContext === 'function') ? callbacks.getCellContext() : {};
        cfg.widths[colId] = computeAutoFitWidth(colId, gridEl, papers, helperCtx);
        saveConfig(cfg);
        applyGridCssVars(gridEl, hasBodyHitCol, cfg);
        suppressNextHeaderClickUntil = Date.now() + 200;
        if (typeof global.scheduleSmartSearchWindowing === 'function') {
          global.scheduleSmartSearchWindowing();
        }
      });
    });

    // 3) 열 헤더 드래그 순서 변경 & 클릭 정렬
    let dragSourceCol = null;

    headerEl.querySelectorAll('.sheet-header-cell[data-col]').forEach(cell => {
      cell.addEventListener('dragstart', (e) => {
        if (e.target.closest('.sheet-col-resizer')) {
          e.preventDefault();
          return;
        }
        e.stopPropagation();
        dragSourceCol = cell.dataset.col;
        cell.classList.add('is-dragging');
        if (e.dataTransfer) {
          e.dataTransfer.effectAllowed = 'move';
          e.dataTransfer.setData('application/x-paperdana-sheet-col', dragSourceCol);
        }
      });

      cell.addEventListener('dragend', (e) => {
        e.stopPropagation();
        dragSourceCol = null;
        headerEl.querySelectorAll('.sheet-header-cell').forEach(c => {
          c.classList.remove('is-dragging', 'is-drop-before', 'is-drop-after');
        });
      });

      cell.addEventListener('dragover', (e) => {
        if (!dragSourceCol || dragSourceCol === cell.dataset.col) return;
        e.preventDefault();
        e.stopPropagation();
        const rect = cell.getBoundingClientRect();
        const after = (e.clientX - rect.left) > (rect.width / 2);
        cell.classList.toggle('is-drop-before', !after);
        cell.classList.toggle('is-drop-after', after);
      });

      cell.addEventListener('dragleave', () => {
        cell.classList.remove('is-drop-before', 'is-drop-after');
      });

      cell.addEventListener('drop', (e) => {
        const targetCol = cell.dataset.col;
        if (!dragSourceCol || !targetCol || dragSourceCol === targetCol) return;
        e.preventDefault();
        e.stopPropagation();

        const rect = cell.getBoundingClientRect();
        const insertAfter = (e.clientX - rect.left) > (rect.width / 2);
        const cfg = getConfig();
        const withoutSrc = cfg.order.filter(id => id !== dragSourceCol);
        const targetIdx = withoutSrc.indexOf(targetCol);
        if (targetIdx < 0) return;

        withoutSrc.splice(insertAfter ? targetIdx + 1 : targetIdx, 0, dragSourceCol);
        cfg.order = withoutSrc;
        dragSourceCol = null;
        suppressNextHeaderClickUntil = Date.now() + 200;
        saveConfig(cfg);
        if (callbacks && typeof callbacks.onColumnsChanged === 'function') {
          callbacks.onColumnsChanged();
        }
      });

      cell.addEventListener('click', (e) => {
        if (Date.now() < suppressNextHeaderClickUntil) return;
        if (e.target.closest('.sheet-col-resizer')) return;
        const colId = cell.dataset.col;
        const def = COLUMN_MAP[colId];
        if (!def || !def.sortAsc) return;
        const curSort = callbacks && typeof callbacks.getCurrentSort === 'function'
          ? callbacks.getCurrentSort()
          : '';
        const nextSort = getNextSortValueForCol(def, curSort);
        if (nextSort && callbacks && typeof callbacks.onSortChange === 'function') {
          callbacks.onSortChange(nextSort);
        }
      });
    });
  }

  if (global.ContextMenu && typeof global.ContextMenu.registerPopoverCloser === 'function') {
    global.ContextMenu.registerPopoverCloser(closeColumnPickerPopover);
  }

  global.SheetView = {
    STORAGE_KEY,
    DEFAULT_COLUMNS,
    COLUMN_DEFS,
    getConfig,
    saveConfig,
    resetConfig,
    getVisibleColumnDefs,
    getVisibleMetaFields,
    buildGridTemplateColumns,
    applyGridCssVars,
    getSortDirectionForCol,
    getNextSortValueForCol,
    computeAutoFitWidth,
    renderRowInnerHtml,
    renderHeaderElement,
    closeColumnPickerPopover,
    attachHeaderListeners
  };
})(window);
