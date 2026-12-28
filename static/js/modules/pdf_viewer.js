/**
 * Paperdana In-App PDF Reader Modal Module (pdf_viewer.js)
 * Provides 100% viewport headerless PDF reader, split research notes pane,
 * collection notes integration, page deep-linking, and floating controls.
 */

/* ==========================================================================
   In-App PDF Reader Modal (Headerless 100% Viewport, Split Notes & Floating FAB)
   ========================================================================== */
let currentReaderPaper = null;
let readerNotesDebounceTimer = null;
let readerNotesDirty = false;
let isResizingReaderSplit = false;
let isReaderNotesOpen = false;
let isReaderListenersInitialized = false;
let readerOpenSeq = 0;
let readerInitialJumpHandler = null;
let readerInitialJumpTimer = null;

const MAX_CACHED_PDF_FRAMES = 4;
const MAX_DIRTY_PDF_FRAMES = 8;
const readerFramePool = new Map(); // paperId(number) -> FrameEntry
let activeReaderPaperId = null;
let unsavedModalTargetContext = null; // { paperId, tabId, onResolved }

function _isViewerLocalProgressOnly() {
  return (typeof window.PaperdanaCore !== 'undefined' && typeof window.PaperdanaCore.hasCapability === 'function')
    && !window.PaperdanaCore.hasCapability('edit_notes');
}

function _resolvePaperStartPage(paper) {
  if (!paper) return 1;
  if (_isViewerLocalProgressOnly()) {
    if (typeof PaperdanaCore !== 'undefined' && typeof PaperdanaCore.getLocalViewerProgress === 'function') {
      return PaperdanaCore.getLocalViewerProgress(paper.id) || 1;
    }
    return 1;
  }
  return paper.last_read_page || 1;
}

function _savePaperReadingProgress(paperId, page) {
  if (!paperId || !page) return;
  if (_isViewerLocalProgressOnly()) {
    if (typeof PaperdanaCore !== 'undefined' && typeof PaperdanaCore.setLocalViewerProgress === 'function') {
      PaperdanaCore.setLocalViewerProgress(paperId, page);
    }
    return;
  }
  fetch(`/api/papers/${paperId}/reading-progress`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ page: page })
  }).catch(() => {});
}

function isEntryActive(entry) {
  return !!(entry && isPdfReaderActive() && Number(entry.paperId) === Number(activeReaderPaperId));
}

function findFrameEntryByWindow(win) {
  if (!win) return null;
  for (const entry of readerFramePool.values()) {
    if (entry && entry.iframe && entry.iframe.contentWindow === win) {
      return entry;
    }
  }
  return null;
}

function isFrameEntryDirty(entry) {
  if (!entry || !entry.iframe) return false;
  try {
    const win = entry.iframe.contentWindow;
    if (!win) return !!entry.isDirtyAnnotations;
    if (typeof win.paperdanaHasUnsavedAnnotations === 'function') {
      return !!win.paperdanaHasUnsavedAnnotations();
    }
    if (win.PDFViewerApplication && win.PDFViewerApplication._annotationStorageModified) {
      return true;
    }
  } catch (_) { }
  return !!entry.isDirtyAnnotations;
}

function isFrameEntrySaving(entry) {
  if (!entry || !entry.iframe) return false;
  try {
    const win = entry.iframe.contentWindow;
    if (win && win.paperdanaIsSavingPdf) return true;
  } catch (_) { }
  return !!entry.isSavingAnnotations;
}

function hasUnsavedAnnotationsForPaper(paperId) {
  const entry = readerFramePool.get(Number(paperId));
  return entry ? isFrameEntryDirty(entry) : false;
}
window.hasUnsavedAnnotationsForPaper = hasUnsavedAnnotationsForPaper;

function hasAnyUnsavedReaderAnnotations() {
  for (const entry of readerFramePool.values()) {
    if (isFrameEntryDirty(entry)) return true;
  }
  return hasUnsavedReaderAnnotations();
}
window.hasAnyUnsavedReaderAnnotations = hasAnyUnsavedReaderAnnotations;

const pdfSaveProgressMap = new Map();

function clearPdfSaveProgressToast(paperId, dismissToast = true) {
  const key = Number(paperId) || 0;
  const entry = pdfSaveProgressMap.get(key);
  if (!entry) return null;
  pdfSaveProgressMap.delete(key);
  if (entry.timer) {
    clearTimeout(entry.timer);
    entry.timer = null;
  }
  if (dismissToast && entry.toast && typeof entry.toast.dismiss === 'function') {
    entry.toast.dismiss();
  }
  return entry.toast;
}

function beginPdfSaveProgressToast(paperId) {
  const key = Number(paperId) || 0;
  clearPdfSaveProgressToast(key, true);
  const entry = { timer: null, toast: null };
  entry.timer = setTimeout(() => {
    entry.timer = null;
    if (typeof createProgressToast === 'function') {
      const pt = createProgressToast('PDF 주석 저장 중...');
      pt.update('PDF 주석 저장 중...', 'indeterminate');
      entry.toast = pt;
    }
  }, 350);
  pdfSaveProgressMap.set(key, entry);
}

function finishPdfSaveProgressToast(paperId, finalMessage, type = 'success') {
  const activeToast = clearPdfSaveProgressToast(paperId, false);
  if (activeToast && typeof activeToast.complete === 'function') {
    activeToast.complete(finalMessage, type);
  } else {
    showToast(finalMessage, type);
  }
}

function evictReaderFrame(paperId) {
  const pid = Number(paperId);
  clearPdfSaveProgressToast(pid, true);
  const entry = readerFramePool.get(pid);
  if (!entry) return;

  if (entry.initialJumpTimer) {
    clearTimeout(entry.initialJumpTimer);
    entry.initialJumpTimer = null;
  }
  if (entry.rectFocusTimer) {
    clearTimeout(entry.rectFocusTimer);
    entry.rectFocusTimer = null;
  }
  if (entry.initialJumpHandler && entry.iframe) {
    try { entry.iframe.removeEventListener('load', entry.initialJumpHandler); } catch (_) { }
    entry.initialJumpHandler = null;
  }

  // 3-step PDF.js worker & canvas memory release: (1) save reading progress -> (2) PDFViewerApplication.close() -> (3) about:blank + remove()
  try {
    const cw = entry.iframe && entry.iframe.contentWindow;
    const app = cw && cw.PDFViewerApplication;
    if (app) {
      const curPage = app.page;
      if (curPage && entry.paper && curPage !== entry.paper.last_read_page) {
        entry.paper.last_read_page = curPage;
        _savePaperReadingProgress(pid, curPage);
      }
      if (typeof app.close === 'function') {
        try { app.close(); } catch (_) { }
      }
    }
  } catch (_) { }

  if (entry.iframe) {
    try { entry.iframe.src = 'about:blank'; } catch (_) { }
    try { entry.iframe.remove(); } catch (_) { }
  }
  readerFramePool.delete(pid);
  if (Number(activeReaderPaperId) === pid) {
    activeReaderPaperId = null;
  }
}

function activateReaderFrameEntry(entry) {
  if (!entry || !entry.iframe) return;
  for (const e of readerFramePool.values()) {
    if (!e || !e.iframe) continue;
    const active = (e === entry);
    e.iframe.classList.toggle('is-active-frame', active);
    e.iframe.inert = !active;
  }
  entry.lastUsedAt = Date.now();
  activeReaderPaperId = Number(entry.paperId);
  if (typeof dom !== 'undefined') {
    dom.pdfFrame = entry.iframe;
  }
  currentReaderPaper = entry.paper;
  window._lastPdfCopyInfo = entry.lastPdfCopyInfo || window._lastPdfCopyInfo;
  // 실제 프레임 폭이 변했을 때만 PDF.js resize 전달 (불필요한 텍스트/캔버스 재계산 방지)
  requestAnimationFrame(() => {
    try {
      const w = entry.iframe ? entry.iframe.clientWidth : 0;
      if (w > 0 && entry.lastViewportWidth !== w) {
        entry.lastViewportWidth = w;
        const cw = entry.iframe && entry.iframe.contentWindow;
        if (cw) cw.dispatchEvent(new Event('resize'));
      }
    } catch (_) { }
  });
}

function ensurePoolCapacityFor(targetPaperId) {
  const pid = Number(targetPaperId);
  if (readerFramePool.has(pid)) return true;
  if (readerFramePool.size < MAX_CACHED_PDF_FRAMES) return true;

  // Prefer evicting oldest inactive clean frame
  const candidates = Array.from(readerFramePool.values())
    .filter(e => Number(e.paperId) !== pid && Number(e.paperId) !== Number(activeReaderPaperId))
    .filter(e => !isFrameEntryDirty(e) && !isFrameEntrySaving(e))
    .sort((a, b) => (a.lastUsedAt || 0) - (b.lastUsedAt || 0));

  while (readerFramePool.size >= MAX_CACHED_PDF_FRAMES && candidates.length > 0) {
    const victim = candidates.shift();
    evictReaderFrame(victim.paperId);
  }

  if (readerFramePool.size >= MAX_DIRTY_PDF_FRAMES) {
    if (typeof showToast === 'function') {
      showToast('저장되지 않은 PDF 주석이 너무 많습니다. 기존 PDF를 저장하거나 닫은 뒤 열어 주세요.', 'warning', 3200);
    }
    return false;
  }
  return true;
}

function invalidateReaderFrame(paperId, options) {
  const opts = options || {};
  const pid = Number(paperId);
  if (!Number.isFinite(pid) || pid <= 0) return;
  const wasActive = isPdfReaderActive() && Number(activeReaderPaperId) === pid;
  const entry = readerFramePool.get(pid);
  const savedPage = (entry && entry.lastPage) || (entry && entry.paper && entry.paper.last_read_page) || 1;
  evictReaderFrame(pid);

  if (opts.closeTabs && window.WorkspaceTabs && typeof window.WorkspaceTabs.handlePaperDeleted === 'function') {
    window.WorkspaceTabs.handlePaperDeleted(pid);
    return;
  }
  if (wasActive && opts.reloadIfActive) {
    const pInList = (window.state && Array.isArray(window.state.papers))
      ? window.state.papers.find(p => Number(p.id) === pid)
      : null;
    if (pInList) {
      openReaderModal(pInList, savedPage, { forceReload: true, fromTabRestore: true });
    }
  }
}
window.invalidateReaderFrame = invalidateReaderFrame;

function clearAllReaderFrames() {
  for (const pid of Array.from(readerFramePool.keys())) {
    evictReaderFrame(pid);
  }
  activeReaderPaperId = null;
  currentReaderPaper = null;
}
window.clearAllReaderFrames = clearAllReaderFrames;

function isPdfReaderActive() {
  return !!(window.state && window.state.currentView === 'reader' && currentReaderPaper);
}
window.isPdfReaderActive = isPdfReaderActive;

function getActivePdfFrame() {
  const entry = activeReaderPaperId ? readerFramePool.get(Number(activeReaderPaperId)) : null;
  if (entry && entry.iframe) return entry.iframe;
  return (typeof dom !== 'undefined' && dom.pdfFrame)
    || document.querySelector('#readerFramePool .reader-pdf-frame.is-active-frame')
    || document.getElementById('pdfFrame');
}
window.getActivePdfFrame = getActivePdfFrame;

function getCurrentReaderPaper() {
  return currentReaderPaper;
}
window.getCurrentReaderPaper = getCurrentReaderPaper;

function getCurrentReaderPage() {
  try {
    const frame = getActivePdfFrame();
    const p = frame && frame.contentWindow && frame.contentWindow.PDFViewerApplication && frame.contentWindow.PDFViewerApplication.page;
    if (p && p >= 1) return p;
  } catch (_) { }
  return (currentReaderPaper && currentReaderPaper.last_read_page) || 1;
}
window.getCurrentReaderPage = getCurrentReaderPage;

function clearPendingInitialJump() {
  if (readerInitialJumpTimer !== null) {
    clearTimeout(readerInitialJumpTimer);
    readerInitialJumpTimer = null;
  }
  if (readerInitialJumpHandler && typeof dom !== 'undefined' && dom.pdfFrame) {
    dom.pdfFrame.removeEventListener('load', readerInitialJumpHandler);
  }
  readerInitialJumpHandler = null;
}

// Reader Notes Tabs state (Paper Notes vs Collection Notes)
let readerNotesActiveTab = 'paper'; // 'paper' | 'collection'
let readerActiveColId = null;
let readerColNotesCache = {};

function isBlockingNotesSaveResult(res) {
  return res === 'conflict' || res === 'cancelled' || res === 'error' || res === 'library_mismatch';
}

function syncReaderCollectionNotesFromExternal(colId, newNotes, options = null) {
  const cid = Number(colId);
  if (!Number.isFinite(cid) || cid <= 0) return;
  const text = typeof newNotes === 'string' ? newNotes : '';
  readerColNotesCache[cid] = text;
  const cacheOnly = !!(options && options.cacheOnly);
  if (cacheOnly) return;
  if (readerNotesActiveTab === 'collection'
    && Number(readerActiveColId) === cid
    && typeof dom !== 'undefined' && dom && dom.readerNotesTextarea) {
    dom.readerNotesTextarea.value = text;
    readerNotesDirty = false;
    if (typeof renderReaderNotesPreview === 'function') {
      renderReaderNotesPreview();
    }
  }
}
window.syncReaderCollectionNotesFromExternal = syncReaderCollectionNotesFromExternal;

async function ensureFullPaperLoaded(paperOrId) {
  if (!paperOrId) return null;
  const paperId = (typeof paperOrId === 'object' && paperOrId !== null) ? paperOrId.id : paperOrId;
  if (!paperId) return (typeof paperOrId === 'object') ? paperOrId : null;

  // 1. If object passed and already has notes defined, use it directly
  if (typeof paperOrId === 'object' && paperOrId !== null && paperOrId.notes !== undefined) {
    return paperOrId;
  }

  // 2. If state.selectedPaper matches and has notes defined, use it
  if (window.state && window.state.selectedPaper && window.state.selectedPaper.id === paperId && window.state.selectedPaper.notes !== undefined) {
    return window.state.selectedPaper;
  }

  // 3. If in state.papers and has notes defined
  const pInList = (window.state && window.state.papers || []).find(p => p.id === paperId);
  if (pInList && pInList.notes !== undefined) {
    return pInList;
  }

  // 4. Fetch full paper from server
  try {
    const res = await fetch(`/api/papers/${paperId}`);
    if (res.ok) {
      const fullPaper = await res.json();
      if (pInList && fullPaper) {
        pInList.notes = fullPaper.notes;
        pInList.has_notes = !!(fullPaper.notes && fullPaper.notes.trim());
      }
      return fullPaper;
    }
  } catch (err) {
    console.error(`[ensureFullPaperLoaded] Failed to fetch paper #${paperId}:`, err);
  }

  return (typeof paperOrId === 'object') ? paperOrId : pInList;
}
window.ensureFullPaperLoaded = ensureFullPaperLoaded;

function restoreNotesFromSnapshot(paperId, targetContext = 'reader') {
  try {
    const snapshot = localStorage.getItem(`paperdana_notes_snapshot_${paperId}`);
    if (snapshot === null) {
      showToast('복구할 직전 스냅샷 없음', 'info');
      return;
    }
    if (targetContext === 'reader') {
      if (dom.readerNotesTextarea) {
        dom.readerNotesTextarea.value = snapshot;
        readerNotesDirty = true;
        renderReaderNotesPreview();
        saveCurrentReaderActiveNotesImmediate();
      }
    } else {
      if (dom.notesInput) {
        dom.notesInput.value = snapshot;
        if (typeof window.saveDetailNotesImmediate === 'function') {
          window.saveDetailNotesImmediate();
        } else if (typeof saveDetailNotesImmediate === 'function') {
          saveDetailNotesImmediate();
        }
      }
      if (window.state && window.state.selectedPaper && window.state.selectedPaper.id === paperId) {
        window.state.selectedPaper.notes = snapshot;
        window.state.selectedPaper.has_notes = !!snapshot.trim();
        if (typeof renderNotes === 'function') renderNotes(snapshot);
      }
    }
    showToast('직전 메모 복구됨', 'info', 1800);
  } catch (err) {
    console.error('Failed to restore notes snapshot:', err);
  }
}
window.restoreNotesFromSnapshot = restoreNotesFromSnapshot;

function getAssignedCollectionsForPaper(paper) {
  if (!paper) return [];
  const rawCols = paper.collections || [];
  const idSet = new Set();
  const result = [];

  rawCols.forEach(c => {
    const id = (typeof c === 'object' && c !== null) ? c.id : c;
    if (id && !idSet.has(id)) {
      idSet.add(id);
      const fullCol = (state.collections || []).find(col => col.id === id);
      if (fullCol) {
        result.push(fullCol);
      } else if (typeof c === 'object') {
        result.push(c);
      }
    }
  });

  result.sort((a, b) => (a.sort_order || 0) - (b.sort_order || 0) || a.id - b.id);
  return result;
}

/**
 * 리더 메모창 컬렉션 드롭다운에 사용할 소속 컬렉션과 미소속(다른) 컬렉션 목록을 반환한다.
 */
function getAllCollectionsForReaderNotes(paper) {
  const assignedCols = getAssignedCollectionsForPaper(paper);
  const assignedIds = new Set(assignedCols.map(c => c.id));
  const libraryCols = [...(state.collections || [])].sort(
    (a, b) => (a.sort_order || 0) - (b.sort_order || 0) || a.id - b.id
  );
  const otherCols = libraryCols.filter(c => c && c.id && !assignedIds.has(c.id));
  const allCols = [...assignedCols, ...otherCols];
  return { assignedCols, otherCols, allCols };
}

function getPaperAuthorYearLabel(paper) {
  if (!paper) return '개별 글';
  let author = (paper.authors || paper.author || '').trim();
  if (author) {
    const split = author.split(/[,;\/]/);
    if (split.length > 1) {
      author = split[0].trim() + ' 외';
    }
  }
  const year = paper.year ? String(paper.year).trim() : '';
  if (author && year) {
    return `${author}, ${year}`;
  } else if (author) {
    return author;
  } else if (year) {
    return `${year}년`;
  } else {
    return paper.title ? (paper.title.slice(0, 10) + '...') : '개별 글';
  }
}

function syncReaderColSelectWidth(colSelect) {
  if (!colSelect || colSelect.style.display === 'none') return;
  const opt = colSelect.options[colSelect.selectedIndex];
  const label = opt ? (opt.textContent || '') : '';
  if (!label) {
    colSelect.style.width = '';
    return;
  }
  const cs = window.getComputedStyle(colSelect);
  const canvas = syncReaderColSelectWidth._canvas || (syncReaderColSelectWidth._canvas = document.createElement('canvas'));
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  ctx.font = cs.font || `${cs.fontWeight} ${cs.fontSize} ${cs.fontFamily}`;
  const textW = ctx.measureText(label).width;
  const padL = parseFloat(cs.paddingLeft) || 8;
  const padR = parseFloat(cs.paddingRight) || 8;
  const arrowAllowance = 22;
  colSelect.style.width = `${Math.ceil(textW + padL + padR + arrowAllowance)}px`;
}

function updateReaderNotesHeaderContext(paper = null) {
  const p = paper || currentReaderPaper || state.selectedPaper;
  const { assignedCols, allCols } = getAllCollectionsForReaderNotes(p);
  const iconWrap = document.getElementById('readerNotesHeaderIconWrap');
  const headerTitle = document.getElementById('readerNotesHeaderTitle');
  const headerSub = document.getElementById('readerNotesHeaderSub');
  const colSelect = document.getElementById('readerTabColSelect');
  const colBadge = document.getElementById('readerColMembershipBadge');

  if (readerNotesActiveTab === 'collection') {
    const colObj = allCols.find(c => c.id === readerActiveColId) || allCols[0];
    const isAssigned = !!(colObj && assignedCols.some(c => c.id === colObj.id));
    const iconName = normalizeCollectionIcon(colObj ? colObj.icon : 'bookmark');
    if (iconWrap) {
      const iconCls = isAssigned ? 'notes-header-icon col-mode-icon' : 'notes-header-icon col-mode-icon is-unassigned';
      iconWrap.innerHTML = `<i data-lucide="${iconName}" class="${iconCls}" width="18" height="18"></i>`;
      if (typeof renderLucideIcons === 'function') renderLucideIcons(iconWrap);
    }
    if (allCols.length >= 2 && colSelect) {
      if (headerTitle) headerTitle.style.display = 'none';
      if (readerActiveColId) colSelect.value = String(readerActiveColId);
      if (window.PaperdanaCollectionSelect && typeof window.PaperdanaCollectionSelect.setVisible === 'function') {
        window.PaperdanaCollectionSelect.setVisible(colSelect, true);
        window.PaperdanaCollectionSelect.refreshTrigger(colSelect);
      } else {
        colSelect.style.display = '';
        syncReaderColSelectWidth(colSelect);
      }
    } else {
      if (colSelect) {
        if (window.PaperdanaCollectionSelect && typeof window.PaperdanaCollectionSelect.setVisible === 'function') {
          window.PaperdanaCollectionSelect.setVisible(colSelect, false);
        } else {
          colSelect.style.display = 'none';
        }
      }
      if (headerTitle) {
        headerTitle.style.display = '';
        const cName = colObj ? colObj.name : '컬렉션 메모';
        headerTitle.textContent = cName;
        headerTitle.removeAttribute('title');
      }
    }
    if (colBadge) {
      colBadge.style.display = '';
      colBadge.classList.toggle('is-assigned', isAssigned);
      colBadge.classList.toggle('is-unassigned', !isAssigned);
      colBadge.textContent = isAssigned ? '소속' : '미소속';
      colBadge.removeAttribute('title');
      colBadge.removeAttribute('data-tooltip');
    }
    if (headerSub) {
      headerSub.style.display = 'none';
      headerSub.textContent = '';
      headerSub.removeAttribute('title');
    }
  } else {
    if (iconWrap) {
      iconWrap.innerHTML = '<i data-lucide="notepad-text" class="notes-header-icon" width="18" height="18"></i>';
      if (typeof renderLucideIcons === 'function') renderLucideIcons(iconWrap);
    }
    if (colSelect) {
      if (window.PaperdanaCollectionSelect && typeof window.PaperdanaCollectionSelect.setVisible === 'function') {
        window.PaperdanaCollectionSelect.setVisible(colSelect, false);
      } else {
        colSelect.style.display = 'none';
      }
    }
    if (colBadge) {
      colBadge.style.display = 'none';
      colBadge.classList.remove('is-assigned', 'is-unassigned');
      colBadge.textContent = '';
    }
    if (headerTitle) {
      headerTitle.style.display = '';
      let citationStr = '';
      if (p && typeof formatSinglePaperCitation === 'function') {
        citationStr = (formatSinglePaperCitation(p, false) || '').trim();
      }
      if (!citationStr) {
        citationStr = getPaperAuthorYearLabel(p);
      }
      headerTitle.textContent = citationStr;
      headerTitle.removeAttribute('title');
    }
    if (headerSub) {
      headerSub.style.display = '';
      const idVal = (p && p.id !== undefined && p.id !== null) ? p.id : '-';
      const subText = `DB ID: ${idVal}`;
      headerSub.textContent = subText;
      headerSub.removeAttribute('title');
    }
  }
}

function setupReaderNotesTabStrip(paper, preferredTab = null, preferredColId = null) {
  const { assignedCols, otherCols, allCols } = getAllCollectionsForReaderNotes(paper);
  const canKeepCollection = preferredTab === 'collection' && preferredColId && allCols.some(c => c.id === preferredColId);
  readerNotesActiveTab = canKeepCollection ? 'collection' : 'paper';

  const btnPaper = document.getElementById('btnReaderTabPaper') || dom.btnReaderTabPaper;
  if (btnPaper) btnPaper.classList.toggle('active', readerNotesActiveTab === 'paper');

  const paperLabelEl = document.getElementById('readerTabPaperLabel') || dom.readerTabPaperLabel;
  if (paperLabelEl) paperLabelEl.textContent = '메모';

  const container = document.getElementById('readerTabCollectionContainer') || dom.readerTabCollectionContainer;
  const colSelect = document.getElementById('readerTabColSelect');

  if (container) {
    if (allCols.length === 0) {
      readerActiveColId = null;
      container.innerHTML = `
        <button type="button" class="btn-reader-notes-tab is-disabled" disabled aria-label="등록된 컬렉션이 없습니다">
          <i data-lucide="bookmark" width="13" height="13"></i>
          <span class="tab-label">컬렉션</span>
        </button>
      `;
      if (colSelect) {
        colSelect.innerHTML = '';
        if (window.PaperdanaCollectionSelect && typeof window.PaperdanaCollectionSelect.setVisible === 'function') {
          window.PaperdanaCollectionSelect.setVisible(colSelect, false);
        } else {
          colSelect.style.display = 'none';
        }
      }
    } else {
      let defaultCol = assignedCols[0] || allCols[0];
      if (preferredColId && allCols.some(c => c.id === preferredColId)) {
        defaultCol = allCols.find(c => c.id === preferredColId);
      } else if (state.activeCollection && assignedCols.some(c => c.id === state.activeCollection.id)) {
        defaultCol = assignedCols.find(c => c.id === state.activeCollection.id);
      } else if (state.activeCollection && allCols.some(c => c.id === state.activeCollection.id)) {
        defaultCol = allCols.find(c => c.id === state.activeCollection.id);
      }
      readerActiveColId = defaultCol.id;
      container.innerHTML = `
        <button type="button" class="btn-reader-notes-tab${readerNotesActiveTab === 'collection' ? ' active' : ''}" id="btnReaderTabCol" data-tab="collection" data-col-id="${defaultCol.id}">
          <i data-lucide="bookmark" width="13" height="13"></i>
          <span class="tab-label" id="readerTabColLabel">컬렉션</span>
        </button>
      `;
      if (colSelect) {
        const PCS = window.PaperdanaCollectionSelect;
        if (PCS && typeof PCS.sync === 'function') {
          const flat = PCS.flattenTree(allCols);
          const assignedSet = new Set(assignedCols.map(c => Number(c.id)));
          const assignedTree = flat.filter(({ col }) => assignedSet.has(Number(col.id)));
          const otherTree = flat.filter(({ col }) => !assignedSet.has(Number(col.id)));
          const toEntry = ({ col, depth }) => ({
            value: String(col.id),
            label: String(col.name || ''),
            icon: col.icon || 'bookmark',
            isCollection: true,
            depth,
          });
          const entries = [];
          if (assignedTree.length > 0) {
            entries.push({ type: 'group', label: '소속 컬렉션' });
            assignedTree.forEach(x => entries.push(toEntry(x)));
          }
          if (otherTree.length > 0) {
            entries.push({ type: 'group', label: '다른 컬렉션' });
            otherTree.forEach(x => entries.push(toEntry(x)));
          }
          PCS.sync(colSelect, entries, {
            value: String(defaultCol.id),
            variant: 'reader',
            hideTriggerIcon: true,
            ariaLabel: '컬렉션 메모 선택',
          });
        } else {
          const renderOpt = (c) => `<option value="${c.id}" ${c.id === defaultCol.id ? 'selected' : ''}>${escapeHtml(c.name)}</option>`;
          let optionsHtml = '';
          if (assignedCols.length > 0) {
            optionsHtml += `<optgroup label="소속 컬렉션">${assignedCols.map(renderOpt).join('')}</optgroup>`;
          }
          if (otherCols.length > 0) {
            optionsHtml += `<optgroup label="다른 컬렉션">${otherCols.map(renderOpt).join('')}</optgroup>`;
          }
          colSelect.innerHTML = optionsHtml;
        }
      }
    }
  }

  updateReaderNotesHeaderContext(paper);

  // Bind collection tab click
  const btnCol = document.getElementById('btnReaderTabCol');
  if (btnCol) {
    btnCol.addEventListener('click', async () => {
      if (window.ReaderAnnotations && window.ReaderAnnotations.isOpen()) {
        window.ReaderAnnotations.close();
        if (readerNotesActiveTab === 'collection') return;
      }
      await switchReaderNotesTab('collection');
    });
  }

  // Bind collection select dropdown change (in 2nd-tier header)
  if (colSelect && !colSelect.dataset.bound) {
    colSelect.dataset.bound = 'true';
    colSelect.addEventListener('change', async (e) => {
      const newColId = parseInt(e.target.value, 10);
      if (!newColId || newColId === readerActiveColId) return;

      const colObj = (state.collections || []).find(c => c.id === newColId);
      if (colObj) {
        if (readerNotesDebounceTimer) {
          clearTimeout(readerNotesDebounceTimer);
          readerNotesDebounceTimer = null;
        }

        if (readerNotesActiveTab === 'collection' && readerActiveColId && readerNotesDirty
          && (!window.PaperdanaCore || typeof window.PaperdanaCore.hasCapability !== 'function' || window.PaperdanaCore.hasCapability('edit_notes'))) {
          const saveRes = await saveReaderCollectionNotesImmediate(readerActiveColId);
          if (isBlockingNotesSaveResult(saveRes)) {
            if (colSelect) colSelect.value = String(readerActiveColId);
            return;
          }
        }

        readerActiveColId = newColId;
        const currentBtnCol = document.getElementById('btnReaderTabCol');
        if (currentBtnCol) {
          currentBtnCol.setAttribute('data-col-id', newColId);
        }
        updateReaderNotesHeaderContext(currentReaderPaper || state.selectedPaper);

        if (readerNotesActiveTab === 'collection') {
          await loadReaderCollectionNotes(newColId);
        } else {
          await switchReaderNotesTab('collection');
        }
      }
    });
  }

  const strip = document.getElementById('readerNotesTabStrip');
  if (strip && typeof renderLucideIcons === 'function') {
    renderLucideIcons(strip);
  }
}

async function switchReaderNotesTab(targetTab) {
  if (readerNotesActiveTab === targetTab) return;

  const btnPaper = document.getElementById('btnReaderTabPaper') || dom.btnReaderTabPaper;
  const btnCol = document.getElementById('btnReaderTabCol');

  const canEditNotes = (!window.PaperdanaCore || typeof window.PaperdanaCore.hasCapability !== 'function' || window.PaperdanaCore.hasCapability('edit_notes'));

  if (targetTab === 'collection') {
    if (!readerActiveColId) return false;
    if (readerNotesDebounceTimer) {
      clearTimeout(readerNotesDebounceTimer);
      readerNotesDebounceTimer = null;
    }
    if (readerNotesDirty && canEditNotes) {
      const saveRes = await saveReaderNotesImmediate();
      if (isBlockingNotesSaveResult(saveRes)) return false;
    }

    readerNotesActiveTab = 'collection';
    if (btnPaper) btnPaper.classList.remove('active');
    if (btnCol) btnCol.classList.add('active');

    updateReaderNotesHeaderContext(currentReaderPaper || state.selectedPaper);
    await loadReaderCollectionNotes(readerActiveColId);
  } else {
    if (readerNotesDebounceTimer) {
      clearTimeout(readerNotesDebounceTimer);
      readerNotesDebounceTimer = null;
    }
    if (readerNotesDirty && canEditNotes) {
      const saveRes = await saveReaderCollectionNotesImmediate();
      if (isBlockingNotesSaveResult(saveRes)) return false;
    }

    readerNotesActiveTab = 'paper';
    if (btnPaper) btnPaper.classList.add('active');
    if (btnCol) btnCol.classList.remove('active');

    updateReaderNotesHeaderContext(currentReaderPaper || state.selectedPaper);

    const paperNotes = currentReaderPaper ? (currentReaderPaper.notes || '') : '';
    if (dom.readerNotesTextarea) dom.readerNotesTextarea.value = paperNotes;
    if (typeof window.setNotesSavedStatus === 'function') {
      window.setNotesSavedStatus(dom.readerNotesSavedStatus, 'idle');
    }
    readerNotesDirty = false;
    renderReaderNotesPreview();
  }
}

async function saveReaderCollectionNotesImmediate(targetColId = null, force = false) {
  if (window.PaperdanaCore && typeof window.PaperdanaCore.hasCapability === 'function' && !window.PaperdanaCore.hasCapability('edit_notes')) {
    return 'skipped';
  }
  if (!readerNotesDirty && !force) {
    return 'clean';
  }
  const colId = targetColId || readerActiveColId;
  if (!colId) return 'skipped';
  const newNotes = dom.readerNotesTextarea ? dom.readerNotesTextarea.value : '';

  if (typeof window.setNotesSavedStatus === 'function') {
    window.setNotesSavedStatus(dom.readerNotesSavedStatus, 'saving', '저장 중...');
  }

  try {
    const res = await fetch(`/api/collections/${colId}/notes`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ notes: newNotes })
    });
    if (!res.ok) throw new Error('Collection notes save failed');

    let stillDirtyAfterSave = false;
    if (!targetColId || Number(targetColId) === Number(readerActiveColId)) {
      const currentVal = (readerNotesActiveTab === 'collection' && dom.readerNotesTextarea)
        ? dom.readerNotesTextarea.value
        : newNotes;
      if (currentVal === newNotes) {
        readerNotesDirty = false;
      } else {
        stillDirtyAfterSave = true;
      }
    }
    readerColNotesCache[colId] = newNotes;
    const col = (state.collections || []).find(c => c.id === colId);
    if (col) {
      col.notes = newNotes;
    }
    // 컬렉션 상세 페이지가 같은 컬렉션을 열고 있으면 즉시 미러링
    if (typeof window.syncCollectionDetailNotesFromExternal === 'function') {
      window.syncCollectionDetailNotesFromExternal(colId, newNotes);
    }

    if (!stillDirtyAfterSave && typeof window.setNotesSavedStatus === 'function') {
      window.setNotesSavedStatus(dom.readerNotesSavedStatus, 'saved', '저장됨');
    }
    // RFC-2026-ADDON-003: Notify add-on listeners on save
    try {
      window.dispatchEvent(new CustomEvent('paperdana:reader_save', {
        detail: {
          target: 'collection_notes',
          paper: {
            id: currentReaderPaper ? currentReaderPaper.id : 0,
            title: (currentReaderPaper && currentReaderPaper.title) || ''
          }
        }
      }));
    } catch (e) { }
    return 'saved';
  } catch (err) {
    console.error('[Collection Notes Save Error]', err);
    if (typeof window.setNotesSavedStatus === 'function') {
      window.setNotesSavedStatus(dom.readerNotesSavedStatus, 'error', '저장 실패');
    }
    return 'error';
  }
}

async function loadReaderCollectionNotes(colId) {
  if (!colId) return '';
  if (readerColNotesCache[colId] !== undefined) {
    const cached = readerColNotesCache[colId];
    if (readerNotesActiveTab === 'collection' && readerActiveColId === colId) {
      if (dom.readerNotesTextarea) dom.readerNotesTextarea.value = cached;
      readerNotesDirty = false;
      if (typeof window.setNotesSavedStatus === 'function') {
        window.setNotesSavedStatus(dom.readerNotesSavedStatus, 'idle');
      }
      renderReaderNotesPreview();
    }
    return cached;
  }

  if (typeof window.setNotesSavedStatus === 'function') {
    window.setNotesSavedStatus(dom.readerNotesSavedStatus, 'saving', '불러오는 중...');
  }

  try {
    const res = await fetch(`/api/collections/${colId}/notes`);
    if (res.ok) {
      const data = await res.json();
      const notes = data.notes || '';
      readerColNotesCache[colId] = notes;
      const col = (state.collections || []).find(c => c.id === colId);
      if (col) col.notes = notes;

      // Guard against stale async completion after user switched tab or collection
      if (readerNotesActiveTab !== 'collection' || readerActiveColId !== colId) {
        return notes;
      }

      if (dom.readerNotesTextarea) dom.readerNotesTextarea.value = notes;
      readerNotesDirty = false;
      if (typeof window.setNotesSavedStatus === 'function') {
        window.setNotesSavedStatus(dom.readerNotesSavedStatus, 'idle');
      }
      renderReaderNotesPreview();
      return notes;
    }
  } catch (err) {
    console.warn('[loadReaderCollectionNotes error]', err);
  }
  return '';
}

async function saveCurrentReaderActiveNotesImmediate() {
  if (readerNotesActiveTab === 'collection') {
    return await saveReaderCollectionNotesImmediate();
  } else {
    return await saveReaderNotesImmediate();
  }
}
window.saveCurrentReaderActiveNotesImmediate = saveCurrentReaderActiveNotesImmediate;

function renderReaderNotesPreview() {
  const textarea = dom.readerNotesTextarea || document.getElementById('readerNotesTextarea');
  const preview = dom.readerNotesPreview || document.getElementById('readerNotesPreview');
  if (preview && readerNotesMode === 'preview') {
    const text = textarea ? textarea.value : '';
    preview.innerHTML = renderNotesMarkdownToHtml(text);
    if (typeof renderLucideIcons === 'function') {
      renderLucideIcons(preview);
    }
    if (typeof highlightMemoSearchTerms === 'function' && typeof getMemoSearchTerms === 'function') {
      const rq = (window.ReaderAnnotations && typeof window.ReaderAnnotations.getReaderQuery === 'function')
        ? window.ReaderAnnotations.getReaderQuery()
        : '';
      highlightMemoSearchTerms(preview, getMemoSearchTerms(rq));
    }
  }
}
window.renderReaderNotesPreview = renderReaderNotesPreview;

function triggerPdfSaveFromViewer(targetFrame = null) {
  const frame = targetFrame || getActivePdfFrame();
  if (!frame) return;
  try {
    const cw = frame.contentWindow;
    if (cw && cw.PDFViewerApplication && typeof cw.PDFViewerApplication.downloadOrSave === 'function') {
      cw.PDFViewerApplication.downloadOrSave();
    }
  } catch (e) {
    console.warn('[Trigger PDF Save]', e);
  }
}

function computeReaderRightInsetPx(stageOverride) {
  if (window.innerWidth <= 1024) return 0;
  const stage = (stageOverride !== undefined)
    ? Number(stageOverride)
    : Number((window.state && window.state.rightSidebarStage) || document.getElementById('appSidebarRight')?.getAttribute('data-right-sidebar-stage') || 1);
  if (stage !== 1) return 0;
  const rootStyle = getComputedStyle(document.documentElement);
  const fullW = (window.RightSidebarWidth && typeof window.RightSidebarWidth.getApplied === 'function')
    ? Number(window.RightSidebarWidth.getApplied())
    : (parseFloat(rootStyle.getPropertyValue('--sidebar-right-full-w')) || 380);
  const railW = parseFloat(rootStyle.getPropertyValue('--rail-w')) || 46;
  return Math.max(0, Math.round(fullW - railW));
}

function applyRightInsetToFrame(frame, insetPx, resizing, stageOverride) {
  if (!frame) return;
  try {
    const doc = frame.contentDocument;
    const docEl = doc && doc.documentElement;
    if (!docEl) return;
    if (resizing) docEl.setAttribute('data-pd-resizing', '1');
    else docEl.removeAttribute('data-pd-resizing');
    docEl.style.setProperty('--pd-reader-right-inset', `${insetPx}px`);
    const notesBtn = doc.getElementById('pdReaderNotesToggleBtn');
    if (notesBtn) {
      const effectiveStage = (stageOverride !== undefined)
        ? Number(stageOverride)
        : Number((window.state && window.state.rightSidebarStage) || document.getElementById('appSidebarRight')?.getAttribute('data-right-sidebar-stage') || 1);
      const addonOpen = !!(window.Addons && typeof window.Addons.overlayOpen === 'function' && window.Addons.overlayOpen());
      const notesOpen = (effectiveStage === 1) && !addonOpen;
      notesBtn.classList.toggle('toggled', notesOpen);
      notesBtn.setAttribute('aria-expanded', notesOpen ? 'true' : 'false');
    }
  } catch (_) { }
}

function syncPdfViewerRightInset(opts = {}) {
  const o = opts || {};
  const insetPx = computeReaderRightInsetPx(o.stage);
  const resizing = Boolean(o.resizing || o.instant);
  try {
    if (typeof readerFramePool !== 'undefined' && readerFramePool && readerFramePool.size > 0) {
      readerFramePool.forEach((entry) => {
        if (entry && entry.iframe) applyRightInsetToFrame(entry.iframe, insetPx, resizing, o.stage);
      });
    } else {
      const frame = getActivePdfFrame();
      if (frame) applyRightInsetToFrame(frame, insetPx, resizing, o.stage);
    }
  } catch (_) { }
  if (o.notify) {
    notifyPdfViewerResize();
  }
}
window.syncPdfViewerRightInset = syncPdfViewerRightInset;

function notifyPdfViewerResize() {
  const activeEntry = activeReaderPaperId ? readerFramePool.get(Number(activeReaderPaperId)) : null;
  const frame = (activeEntry && activeEntry.iframe) || getActivePdfFrame();
  if (!frame) return;
  try {
    applyRightInsetToFrame(frame, computeReaderRightInsetPx(), false);
    if (activeEntry && frame.clientWidth > 0) {
      activeEntry.lastViewportWidth = frame.clientWidth;
    }
    const cw = frame.contentWindow;
    if (cw && cw.PDFViewerApplication && cw.PDFViewerApplication.eventBus) {
      cw.PDFViewerApplication.eventBus.dispatch('resize', { source: window });
    }
  } catch (e) { }
}
function invalidatePdfReaderCache(paperIds) {
  const ids = Array.isArray(paperIds) ? paperIds : [paperIds];
  const targets = new Set(ids.map((x) => Number(x)).filter((n) => Number.isFinite(n) && n > 0));
  if (targets.size === 0) return;

  targets.forEach((pid) => {
    const entry = readerFramePool.get(pid);
    const savedPage = entry ? (entry.lastPage || 1) : 1;
    const isActiveReader = Boolean(
      window.state
      && window.state.currentView === 'reader'
      && currentReaderPaper
      && Number(currentReaderPaper.id) === pid
    );
    if (readerFramePool.has(pid)) {
      evictReaderFrame(pid);
    }
    if (isActiveReader) {
      openReaderModal(pid, savedPage, { forceReload: true });
    }
  });
}
window.invalidatePdfReaderCache = invalidatePdfReaderCache;
window.notifyPdfViewerResize = notifyPdfViewerResize;

function _syncCachedPaperFields(dst, src) {
  if (!dst || !src || dst === src) return;
  const keys = [
    'title', 'authors', 'author', 'year', 'journal', 'pages', 'page_offset',
    'notes', 'has_notes', 'rev', 'updated_at', 'collections', 'file_hash',
    'file_size', 'has_pdf_annotations', 'total_pages', 'last_read_page', 'filename'
  ];
  for (const k of keys) {
    if (src[k] !== undefined) dst[k] = src[k];
  }
}

async function openReaderModal(paper, targetPage = 1, options = {}) {
  if (!paper) return;
  if (typeof paper === 'number' || typeof paper === 'string') {
    const numericId = Number(paper);
    if (!Number.isFinite(numericId) || numericId <= 0) return;
    const found = (window.state && Array.isArray(window.state.papers))
      ? window.state.papers.find(x => Number(x.id) === numericId)
      : null;
    paper = found || { id: numericId };
  }
  const opts = options || {};
  const pid = Number(paper.id);
  if (!Number.isFinite(pid) || pid <= 0) return;

  const pInListEarly = (window.state && Array.isArray(window.state.papers))
    ? window.state.papers.find(p => Number(p.id) === pid)
    : null;
  const freshHashEarly = String((pInListEarly && pInListEarly.file_hash) || paper.file_hash || '').toLowerCase();
  const pooledEarly = readerFramePool.get(pid);
  const hasStaleCachedPdf = Boolean(
    pooledEarly && freshHashEarly && pooledEarly.loadedFileHash && pooledEarly.loadedFileHash !== freshHashEarly
  );
  if (hasStaleCachedPdf) {
    evictReaderFrame(pid);
  }

  // 중복 PDF 탭 방지: 다른 탭에 이미 같은 논문의 PDF가 열려 있으면 새 탭/중복 iframe을 만들지 않고 그 탭으로 점프
  if (!opts.fromTabRestore && !opts.forceReload && pid > 0
      && window.WorkspaceTabs && typeof window.WorkspaceTabs.findReaderTabByPaperId === 'function') {
    const existingTab = window.WorkspaceTabs.findReaderTabByPaperId(pid);
    const activeTab = typeof window.WorkspaceTabs.getActiveTab === 'function' ? window.WorkspaceTabs.getActiveTab() : null;
    if (existingTab && (!activeTab || existingTab.id !== activeTab.id)) {
      const explicitRect = (Array.isArray(opts.rect) && opts.rect.length === 4) ? opts.rect : null;
      await window.WorkspaceTabs.activateTab(existingTab.id);
      if (targetPage > 1 || explicitRect || opts.explicitJump) {
        jumpPdfToPage(targetPage || 1, explicitRect);
      }
      if (opts.tab === 'annots' && window.ReaderAnnotations) {
        toggleReaderNotes(true);
        window.ReaderAnnotations.open();
      }
      if (typeof opts.search === 'string' && opts.search && window.ReaderAnnotations) {
        if (typeof window.ReaderAnnotations.setReaderQuery === 'function') {
          window.ReaderAnnotations.setReaderQuery(opts.search);
        }
        renderReaderNotesPreview();
      }
      return;
    }
  }

  // 기존 활성 리더와 다른 논문으로 직접 전환 시 미저장 메모 플러시
  if (currentReaderPaper && Number(currentReaderPaper.id) !== pid && (readerNotesDirty || readerNotesDebounceTimer)) {
    if (readerNotesDebounceTimer) {
      clearTimeout(readerNotesDebounceTimer);
      readerNotesDebounceTimer = null;
    }
    let saveRes = 'error';
    try { saveRes = await saveCurrentReaderActiveNotesImmediate(); } catch (_) { }
    if (isBlockingNotesSaveResult(saveRes)) return false;
  }

  const openSeq = ++readerOpenSeq;
  clearPendingInitialJump();
  // options.search: 본문 검색에서 들어올 때 리더가 강조할 검색어 (261108 PDF 인덱싱 계획 §7.4)
  const readerSearch = typeof opts.search === 'string' ? opts.search : '';

  // Pre-load safety guard: ensure paper has full notes
  if (paper.notes === undefined && paper.id) {
    const full = await ensureFullPaperLoaded(paper);
    if (openSeq !== readerOpenSeq) return;
    if (full) paper = full;
  }

  const pInList = (window.state && Array.isArray(window.state.papers))
    ? window.state.papers.find(p => Number(p.id) === pid)
    : null;
  if (pInList && pInList !== paper) {
    const revNewer = pInList.rev !== undefined && (paper.rev === undefined || pInList.rev > paper.rev);
    const hashChanged = Boolean(pInList.file_hash && pInList.file_hash !== paper.file_hash);
    if (revNewer || hashChanged) {
      _syncCachedPaperFields(paper, pInList);
    }
  }

  const desiredHash = String(paper.file_hash || '').toLowerCase();
  const existingPoolEntry = readerFramePool.get(pid);
  const hashMismatch = Boolean(
    existingPoolEntry && desiredHash && existingPoolEntry.loadedFileHash && existingPoolEntry.loadedFileHash !== desiredHash
  );
  const forceReload = !!opts.forceReload || hashMismatch;
  if (forceReload && readerFramePool.has(pid)) {
    evictReaderFrame(pid);
  }

  let entry = !forceReload ? readerFramePool.get(pid) : null;
  const isCacheHit = !!(entry && entry.iframe && entry.iframe.isConnected);
  const now = Date.now();
  const pdfViewApi = `/api/papers/${paper.id}/view?t=${now}`;
  const defaultStartPage = _resolvePaperStartPage(paper);
  const effectivePage = isCacheHit
    ? ((opts.fromTabRestore && !opts.explicitJump) ? (entry.lastPage || defaultStartPage) : ((targetPage && targetPage >= 1) ? targetPage : (entry.lastPage || defaultStartPage)))
    : ((targetPage && targetPage >= 1) ? targetPage : defaultStartPage);
  // 테마 전달은 공용 헬퍼 1곳에서만 결정한다 (모바일과 규칙 일치).
  const pdfJsViewerUrl = buildPdfJsViewerUrl(pdfViewApi, { cacheBust: now, page: effectivePage, baseHash: paper.file_hash, search: readerSearch });

  if (!isCacheHit) {
    if (!ensurePoolCapacityFor(pid)) return false;
    const poolEl = document.getElementById('readerFramePool');
    const legacyFrame = document.getElementById('pdfFrame');
    if (legacyFrame && !legacyFrame.dataset.readerPaperId) {
      try { legacyFrame.remove(); } catch (_) { }
    }
    const iframe = document.createElement('iframe');
    iframe.className = 'reader-pdf-frame';
    iframe.setAttribute('frameborder', '0');
    iframe.dataset.readerPaperId = String(pid);
    if (poolEl) {
      poolEl.appendChild(iframe);
    }
    entry = {
      paperId: pid,
      paper: paper,
      loadedFileHash: desiredHash,
      iframe: iframe,
      lastUsedAt: now,
      lastPage: effectivePage,
      isDirtyAnnotations: false,
      isSavingAnnotations: false,
      pendingCloseTabId: null,
      lastPdfCopyInfo: null,
      openSeq: openSeq,
      initialJumpHandler: null,
      initialJumpTimer: null,
      rectFocusSeq: 0,
      rectFocusTimer: null,
      lastSearch: readerSearch,
    };
    readerFramePool.set(pid, entry);
    activateReaderFrameEntry(entry);
    iframe.addEventListener('load', () => {
      attachPdfFrameKeyListeners(entry);
      applyRightInsetToFrame(iframe, computeReaderRightInsetPx(), true);
      requestAnimationFrame(() => {
        applyRightInsetToFrame(iframe, computeReaderRightInsetPx(), false);
        notifyPdfViewerResize();
      });
    });
    iframe.src = pdfJsViewerUrl;
  } else {
    _syncCachedPaperFields(entry.paper, paper);
    // 동일 논문이 상세 탭/목록에서 더 높은 rev로 갱신되었으면 풀 캐시에 즉시 반영
    const fresherSources = [];
    if (state.selectedPaper && Number(state.selectedPaper.id) === pid) fresherSources.push(state.selectedPaper);
    const pInList = (state.papers || []).find(p => Number(p.id) === pid);
    if (pInList) fresherSources.push(pInList);
    for (const src of fresherSources) {
      if (src.notes === undefined) continue;
      const curRev = Number.isInteger(entry.paper.rev) ? entry.paper.rev : -1;
      const srcRev = Number.isInteger(src.rev) ? src.rev : -1;
      if (srcRev > curRev) {
        entry.paper.notes = src.notes;
        entry.paper.rev = src.rev;
        if (src.updated_at) entry.paper.updated_at = src.updated_at;
        entry.paper.has_notes = !!(src.notes && String(src.notes).trim());
      }
    }
    entry.openSeq = openSeq;
    entry.lastSearch = readerSearch;
    activateReaderFrameEntry(entry);
  }

  paper = entry.paper;
  currentReaderPaper = paper;
  readerNotesDirty = false;

  const titleText = paper.title || paper.filename || '무제 논문';
  if (dom.readerTitle) dom.readerTitle.textContent = titleText;

  const isRestore = !!opts.fromTabRestore;
  const restoredNotesOpen = (isRestore && typeof opts.notesOpen === 'boolean') ? opts.notesOpen : null;
  const restoredNotesTab = (isRestore && ['paper', 'collection', 'annots', 'hits'].includes(opts.notesTab)) ? opts.notesTab : null;
  const restoredActiveColId = (isRestore && Number.isFinite(Number(opts.activeColId)) && Number(opts.activeColId) > 0)
    ? Number(opts.activeColId)
    : null;
  const restoredNotesMode = (isRestore && opts.notesMode === 'edit') ? 'edit' : 'preview';
  const restoredLeftSidebarStage = (isRestore && [1, 2, 3].includes(Number(opts.leftSidebarStage)))
    ? Number(opts.leftSidebarStage)
    : null;

  // Setup Top Tab Strip (Paper Notes vs Collection Notes)
  const prevTab = isRestore
    ? ((restoredNotesTab === 'collection') ? 'collection' : 'paper')
    : readerNotesActiveTab;
  const prevColId = isRestore ? restoredActiveColId : readerActiveColId;
  setupReaderNotesTabStrip(paper, prevTab, prevColId);
  // 261108 PDF 인덱싱 계획 §7.4: '주석' 탭은 논문을 열 때마다 닫힌 상태로 시작하고 개수만 새로 받는다
  if (window.ReaderAnnotations) {
    window.ReaderAnnotations.bindOnce();
    if (typeof window.ReaderAnnotations.setReaderQuery === 'function') {
      window.ReaderAnnotations.setReaderQuery(readerSearch);
    }
    window.ReaderAnnotations.reset(paper);
  }

  if (readerNotesActiveTab === 'collection' && readerActiveColId) {
    loadReaderCollectionNotes(readerActiveColId);
  } else {
    // Load existing paper notes
    const notesText = paper.notes || '';
    if (dom.readerNotesTextarea) dom.readerNotesTextarea.value = notesText;
    if (typeof window.setNotesSavedStatus === 'function') {
      window.setNotesSavedStatus(dom.readerNotesSavedStatus, 'idle');
    }
    readerNotesDirty = false;
  }
  const canEditNotes = !window.PaperdanaCore || typeof window.PaperdanaCore.hasCapability !== 'function' || window.PaperdanaCore.hasCapability('edit_notes');
  const openAnnotsTab = !!(opts.tab === 'annots' && window.ReaderAnnotations);
  const openRestoredAuxTab = !!(!openAnnotsTab && isRestore && (restoredNotesTab === 'annots' || restoredNotesTab === 'hits') && window.ReaderAnnotations);
  const wantEditMode = !!(restoredNotesMode === 'edit' && !openAnnotsTab && !openRestoredAuxTab && canEditNotes);
  setReaderNotesMode(wantEditMode ? 'edit' : 'preview', false);
  window._lastPdfCopyInfo = entry.lastPdfCopyInfo || null;

  // Integrated PDF Reader View (#readerView):
  // 애드온 인스펙터(citemap/crossread 등)에서 열었으면 오버레이를 유지해 PDF와 나란히 볼 수 있게 하고,
  // 일반 진입이거나 주석 탭 명시 요청이면 오버레이를 닫아 통합 메모장(#sidebarRightReaderSlot)을 표시한다.
  const keepAddonOverlay = !openAnnotsTab && (
    (opts.preserveAddonOverlay === true) ||
    !!(window.Addons && typeof window.Addons.overlayOpen === 'function' && window.Addons.overlayOpen())
  );
  if (!keepAddonOverlay && window.Addons && typeof window.Addons.dismissOverlay === 'function') {
    window.Addons.dismissOverlay();
  }

  if (typeof switchView === 'function') {
    switchView('reader', false, { readerLeftSidebarStage: restoredLeftSidebarStage });
  }
  if (typeof updateHistory === 'function') {
    updateHistory('reader', paper.id, null, !!opts.fromTabRestore);
  }

  // 탭 전환 복귀(fromTabRestore) 시에는 해당 탭의 직전 메모 패널 상태(notesOpen)를 우선 복원하고,
  // 새 PDF 탭 최초 오픈 시에만 전역 설정(paperdana_reader_auto_notes)을 적용한다.
  const autoOpenNotes = localStorage.getItem('paperdana_reader_auto_notes') === 'true';
  const shouldOpenNotes = openAnnotsTab
    ? true
    : (restoredNotesOpen !== null ? restoredNotesOpen : autoOpenNotes);
  if (!keepAddonOverlay) {
    toggleReaderNotes(shouldOpenNotes);
  }
  if (openAnnotsTab) {
    window.ReaderAnnotations.open('annots');
  } else if (openRestoredAuxTab && shouldOpenNotes && !keepAddonOverlay) {
    window.ReaderAnnotations.open(restoredNotesTab);
  }

  const targetRect = (Array.isArray(opts.rect) && opts.rect.length === 4) ? opts.rect : null;
  if (isCacheHit) {
    const shouldJump = (!opts.fromTabRestore && ((targetPage && targetPage > 1) || targetRect))
      || !!opts.explicitJump || !!targetRect;
    if (shouldJump) {
      jumpPdfToPage(targetPage || effectivePage || 1, targetRect);
    }
    initReaderListenersOnce();
    attachPdfFrameKeyListeners(entry);
    updateReaderLogicalPageDisplay(getCurrentReaderPhysicalPage() || effectivePage || 1);
    try {
      window.dispatchEvent(new CustomEvent('paperdana:reader_open', {
        detail: {
          paper: currentReaderPaper,
          page: getCurrentReaderPhysicalPage() || effectivePage || 1,
          total: getCurrentReaderTotalPages() || (currentReaderPaper && currentReaderPaper.total_pages) || 0
        }
      }));
    } catch (e) {
      console.warn('[Reader Open Event Error]', e);
    }
    return;
  }

  if (dom.pdfFrame && ((effectivePage && effectivePage > 1) || targetRect)) {
    const targetPaperId = paper.id;
    const targetEntry = entry;
    readerInitialJumpHandler = () => {
      let decodedSrc = dom.pdfFrame ? dom.pdfFrame.src : '';
      try { decodedSrc = decodeURIComponent(decodedSrc); } catch (_) { }
      if (openSeq !== readerOpenSeq || !dom.pdfFrame || dom.pdfFrame.src === 'about:blank' || !decodedSrc.includes(`/api/papers/${targetPaperId}/view`)) {
        clearPendingInitialJump();
        return;
      }
      clearPendingInitialJump();
      const runJump = () => {
        if (openSeq === readerOpenSeq && currentReaderPaper && currentReaderPaper.id === targetPaperId && isEntryActive(targetEntry)) {
          jumpPdfToPage(effectivePage || 1, targetRect);
        }
      };
      const cw = dom.pdfFrame.contentWindow;
      const app = cw && cw.PDFViewerApplication;
      if (app && app.pdfDocument && app.pagesCount > 0) {
        readerInitialJumpTimer = setTimeout(() => { readerInitialJumpTimer = null; runJump(); }, 180);
      } else if (app && app.initializedPromise) {
        let fired = false;
        const triggerOnce = (delayMs) => {
          if (fired) return;
          fired = true;
          if (readerInitialJumpTimer) clearTimeout(readerInitialJumpTimer);
          readerInitialJumpTimer = setTimeout(() => { readerInitialJumpTimer = null; runJump(); }, delayMs);
        };
        app.initializedPromise.then(() => {
          if (openSeq !== readerOpenSeq) return;
          if (app.pdfDocument && app.pagesCount > 0) {
            triggerOnce(180);
          } else if (app.eventBus && typeof app.eventBus.on === 'function') {
            app.eventBus.on('pagesloaded', () => triggerOnce(200), { once: true });
          }
        }).catch(() => triggerOnce(350));
        // 안전 폴백: 이벤트 누락 시에도 1.2초 후 진입
        readerInitialJumpTimer = setTimeout(() => triggerOnce(0), 1200);
      } else {
        readerInitialJumpTimer = setTimeout(() => { readerInitialJumpTimer = null; runJump(); }, 400);
      }
      targetEntry.initialJumpTimer = readerInitialJumpTimer;
    };
    targetEntry.initialJumpHandler = readerInitialJumpHandler;
    dom.pdfFrame.addEventListener('load', readerInitialJumpHandler);
  }

  initReaderListenersOnce();
  syncPdfViewerRightInset({ instant: true });
  updateReaderLogicalPageDisplay(effectivePage || 1);

  // RFC-2026-ADDON-002: Notify extensions after PDF.js frame finishes loading (with fallback timeout)
  // so addon asset requests do not contend with core viewer.css / pdfjs_theme.css on cold cache.
  const dispatchReaderOpen = () => {
    if (openSeq !== readerOpenSeq) return;
    try {
      window.dispatchEvent(new CustomEvent('paperdana:reader_open', {
        detail: {
          paper: currentReaderPaper,
          page: effectivePage || 1,
          total: (currentReaderPaper && currentReaderPaper.total_pages) || 0
        }
      }));
    } catch (e) {
      console.warn('[Reader Open Event Error]', e);
    }
  };
  if (dom.pdfFrame) {
    const loadFrame = dom.pdfFrame;
    let dispatched = false;
    let fallbackTimer = null;
    const fireOnce = () => {
      if (dispatched) return;
      dispatched = true;
      if (fallbackTimer) {
        clearTimeout(fallbackTimer);
        fallbackTimer = null;
      }
      loadFrame.removeEventListener('load', fireOnce);
      dispatchReaderOpen();
    };
    loadFrame.addEventListener('load', fireOnce);
    fallbackTimer = setTimeout(fireOnce, 1500);
  } else {
    dispatchReaderOpen();
  }
}

let pendingCloseReaderAfterSave = false;

function hasUnsavedReaderAnnotations() {
  try {
    const frame = getActivePdfFrame();
    const win = frame && frame.contentWindow;
    if (!win) return false;

    // 1. Check bridge helper
    if (typeof win.paperdanaHasUnsavedAnnotations === 'function') {
      return !!win.paperdanaHasUnsavedAnnotations();
    }

    // 2. Direct inspection of PDFViewerApplication in iframe
    const app = win.PDFViewerApplication;
    if (app && app._annotationStorageModified) {
      return true;
    }
  } catch (err) {
    console.warn('[hasUnsavedReaderAnnotations check error]', err);
  }
  return false;
}

function _discardReaderUnsavedAndResolve(ctx) {
  const targetEntry = (ctx && ctx.paperId) ? readerFramePool.get(Number(ctx.paperId)) : null;
  const targetFrame = (targetEntry && targetEntry.iframe) || getActivePdfFrame();
  try {
    if (targetFrame && targetFrame.contentWindow && typeof targetFrame.contentWindow.paperdanaResetUnsavedAnnotations === 'function') {
      targetFrame.contentWindow.paperdanaResetUnsavedAnnotations();
    }
  } catch (err) {
    console.warn('[paperdanaResetUnsavedAnnotations error]', err);
  }
  if (targetEntry) {
    targetEntry.isDirtyAnnotations = false;
    targetEntry.pendingCloseTabId = null;
  }
  unsavedModalTargetContext = null;
  if (ctx && typeof ctx.onResolved === 'function') {
    ctx.onResolved();
  } else {
    closeReaderModal();
  }
}

async function _saveReaderUnsavedAndClose(ctx) {
  unsavedModalTargetContext = null;
  if (ctx && ctx.paperId) {
    const targetEntry = readerFramePool.get(Number(ctx.paperId));
    if (targetEntry) {
      if (isEntryActive(targetEntry)) {
        const saveRes = await saveCurrentReaderActiveNotesImmediate();
        if (isBlockingNotesSaveResult(saveRes)) return;
      }
      targetEntry.pendingCloseTabId = ctx.tabId || null;
      targetEntry.isSavingAnnotations = true;
      triggerPdfSaveFromViewer(targetEntry.iframe);
      return;
    }
  }
  const saveRes = await saveCurrentReaderActiveNotesImmediate();
  if (isBlockingNotesSaveResult(saveRes)) return;
  pendingCloseReaderAfterSave = true;
  triggerPdfSaveFromViewer();
}

function openReaderUnsavedModal(context = null) {
  const ctx = context || null;
  unsavedModalTargetContext = ctx;
  if (typeof openSystemConfirmModal !== 'function') {
    _discardReaderUnsavedAndResolve(ctx);
    return;
  }
  openSystemConfirmModal({
    title: '저장되지 않은 변경사항',
    body: '저장하지 않고 닫으면 편집한 주석과 메모가 사라집니다.',
    altText: '저장하지 않고 닫기',
    altClass: 'btn-secondary btn-danger-outline',
    altPosition: 'left',
    cancelText: '취소',
    confirmText: '저장하고 닫기',
    confirmClass: 'btn-primary',
    onAlt: () => _discardReaderUnsavedAndResolve(ctx),
    onConfirm: () => _saveReaderUnsavedAndClose(ctx),
    onCancel: () => {
      unsavedModalTargetContext = null;
    },
  });
}

function openReaderUnsavedModalFor(paperId, tabId, onResolved) {
  openReaderUnsavedModal({
    paperId: Number(paperId),
    tabId: tabId || null,
    onResolved: typeof onResolved === 'function' ? onResolved : null,
  });
}
window.openReaderUnsavedModalFor = openReaderUnsavedModalFor;

function hideReaderUnsavedModal() {
  unsavedModalTargetContext = null;
}

function isReaderPdfSaving(paperId = null) {
  try {
    const entry = paperId ? readerFramePool.get(Number(paperId)) : null;
    if (entry) return isFrameEntrySaving(entry);
    const frame = getActivePdfFrame();
    const win = frame && frame.contentWindow;
    return !!(win && win.paperdanaIsSavingPdf);
  } catch (_) {
    return false;
  }
}
window.isReaderPdfSaving = isReaderPdfSaving;

function requestCloseReaderModal() {
  if (isReaderPdfSaving()) {
    pendingCloseReaderAfterSave = true;
    showToast('PDF 주석 저장 중... 완료 시 자동 닫힘', 'info');
    return;
  }
  if (hasUnsavedReaderAnnotations()) {
    openReaderUnsavedModal();
    return;
  }
  closeReaderModal();
}

async function closeReaderModal() {
  hideReaderUnsavedModal();
  pendingCloseReaderAfterSave = false;

  if (readerNotesDebounceTimer) {
    clearTimeout(readerNotesDebounceTimer);
    readerNotesDebounceTimer = null;
  }
  const saveResult = await saveCurrentReaderActiveNotesImmediate();
  if (isBlockingNotesSaveResult(saveResult)) {
    return false;
  }

  // Ensure detail view notes and state are refreshed immediately
  if (currentReaderPaper && state.selectedPaper && state.selectedPaper.id === currentReaderPaper.id) {
    if (currentReaderPaper.notes !== undefined) {
      const notesVal = (saveResult === 'cancelled')
        ? currentReaderPaper.notes
        : ((readerNotesActiveTab === 'paper' && dom.readerNotesTextarea)
          ? dom.readerNotesTextarea.value
          : currentReaderPaper.notes);
      state.selectedPaper.notes = notesVal;
      state.selectedPaper.has_notes = !!(notesVal && notesVal.trim());
      renderNotes(notesVal);
      if (dom.notesInput) dom.notesInput.value = notesVal;
    }
  }

  // Exit integrated reader view
  const wasReaderView = !!(window.state && window.state.currentView === 'reader');

  // RFC-2026-ADDON-003: Notify memo visibility change when reader closes
  const wasNotesOpen = isReaderNotesOpen;
  isReaderNotesOpen = false;
  if (wasNotesOpen) {
    try {
      window.dispatchEvent(new CustomEvent('paperdana:memo_visibility_change', {
        detail: { isOpen: false }
      }));
    } catch (e) { }
  }

  // Save last read page progress if changed
  try {
    const activeFrame = getActivePdfFrame();
    if (activeFrame && activeFrame.contentWindow && activeFrame.contentWindow.PDFViewerApplication) {
      const curPage = activeFrame.contentWindow.PDFViewerApplication.page;
      if (curPage && currentReaderPaper && curPage !== currentReaderPaper.last_read_page) {
        currentReaderPaper.last_read_page = curPage;
        const pid = currentReaderPaper.id;
        _savePaperReadingProgress(pid, curPage);
      }
    }
  } catch (_) { }

  const closedPaper = currentReaderPaper;
  const closedPaperId = closedPaper ? Number(closedPaper.id) : null;

  readerOpenSeq++;
  if (closedPaperId) {
    evictReaderFrame(closedPaperId);
  }
  clearPendingInitialJump();
  if (dom.pdfFrame) dom.pdfFrame.src = 'about:blank';
  dom.pdfFrame = null;

  currentReaderPaper = null;

  // RFC-2026-ADDON-002: Notify extensions that reader closed
  try {
    window.dispatchEvent(new CustomEvent('paperdana:reader_close', {
      detail: { paper: closedPaper }
    }));
  } catch (e) {
    console.warn('[Reader Close Event Error]', e);
  }

  if (closedPaper) {
    const pId = closedPaper.id;
    const pInList = (state.papers || []).find(p => p.id === pId);
    if (pInList) updateCardMarkersInGrid(pId, pInList);
  }

  // Exit fullscreen if active
  if (document.fullscreenElement) {
    try { await document.exitFullscreen(); } catch (e) { }
  }

  if (wasReaderView) {
    if (window.WorkspaceTabs && typeof window.WorkspaceTabs.goBack === 'function') {
      await window.WorkspaceTabs.goBack();
    } else if (typeof switchView === 'function') {
      switchView('library', false);
    }
  }
}

let readerNotesWantedOpen = false;

function syncReaderNotesVisibilityFromStage(rightStage) {
  if (!isPdfReaderActive()) return;
  if (Number(rightStage) === 2) readerNotesCollapsedReturnStage = null;
  const addonOpen = !!(window.Addons && typeof window.Addons.overlayOpen === 'function' && window.Addons.overlayOpen());
  const nextOpen = (Number(rightStage) === 1) && !addonOpen;
  if (!addonOpen) {
    readerNotesWantedOpen = nextOpen;
  }
  if (isReaderNotesOpen !== nextOpen) {
    isReaderNotesOpen = nextOpen;
    try {
      window.dispatchEvent(new CustomEvent('paperdana:memo_visibility_change', {
        detail: { isOpen: nextOpen }
      }));
    } catch (e) { }
  }
  if (nextOpen) {
    syncReaderColSelectWidth(document.getElementById('readerTabColSelect'));
  }
  syncPdfViewerRightInset({ stage: rightStage });
  setTimeout(notifyPdfViewerResize, 240);
}
window.syncReaderNotesVisibilityFromStage = syncReaderNotesVisibilityFromStage;

let readerNotesCollapsedReturnStage = null;

function toggleReaderNotes(forceState, animateOverride) {
  if (!isPdfReaderActive() && forceState !== false) return;
  const addonOpen = !!(window.Addons && typeof window.Addons.overlayOpen === 'function' && window.Addons.overlayOpen());
  const prevStage = Number((window.state && window.state.rightSidebarStage) || 2);
  const currentlyOpen = (prevStage === 1) && !addonOpen;
  const willOpen = (forceState !== undefined) ? !!forceState : !currentlyOpen;
  readerNotesWantedOpen = willOpen;
  const shouldAnimate = (animateOverride !== undefined)
    ? !!animateOverride
    : !(window.WorkspaceTabs && (window.WorkspaceTabs.isSwitching() || window.WorkspaceTabs.isApplyingHistory()));

  if (willOpen) {
    if (prevStage === 3) readerNotesCollapsedReturnStage = 3;
    else if (prevStage === 2) readerNotesCollapsedReturnStage = null;
  }

  const targetStage = willOpen ? 1 : (readerNotesCollapsedReturnStage === 3 ? 3 : 2);
  if (!willOpen) {
    readerNotesCollapsedReturnStage = null;
  }

  if (willOpen && addonOpen && window.Addons && typeof window.Addons.dismissOverlay === 'function') {
    window.Addons.dismissOverlay();
  }

  if (typeof window.setRightSidebarStage === 'function') {
    window.setRightSidebarStage(targetStage, shouldAnimate, false);
  }
  if (typeof window.renderRightSidebarInspector === 'function') {
    window.renderRightSidebarInspector();
  }
  syncReaderNotesVisibilityFromStage(targetStage);

  if (willOpen && dom.readerNotesTextarea && readerNotesMode === 'edit') {
    dom.readerNotesTextarea.focus();
  }
}

// RFC-2026-ADDON-003: Check if reader memo pane is currently open
function checkIsReaderNotesOpen() {
  const addonOpen = !!(window.Addons && typeof window.Addons.overlayOpen === 'function' && window.Addons.overlayOpen());
  return !!(isPdfReaderActive() && window.state && window.state.rightSidebarStage === 1 && !addonOpen);
}
window.isReaderNotesOpen = checkIsReaderNotesOpen;

// WorkspaceTabs: 탭 전환 시 현재 리더의 메모 패널 상태(열림/탭/컬렉션/편집모드) 스냅샷 반환
function getReaderNotesUiState() {
  const addonOpen = !!(window.Addons && typeof window.Addons.overlayOpen === 'function' && window.Addons.overlayOpen());
  const annotsKind = (window.ReaderAnnotations && typeof window.ReaderAnnotations.getOpenKind === 'function')
    ? window.ReaderAnnotations.getOpenKind()
    : null;
  const notesTab = (annotsKind === 'annots' || annotsKind === 'hits')
    ? annotsKind
    : (readerNotesActiveTab === 'collection' ? 'collection' : 'paper');
  return {
    notesOpen: addonOpen ? !!readerNotesWantedOpen : checkIsReaderNotesOpen(),
    notesTab,
    activeColId: (readerActiveColId && Number(readerActiveColId) > 0) ? Number(readerActiveColId) : null,
    notesMode: (readerNotesMode === 'edit') ? 'edit' : 'preview',
  };
}
window.getReaderNotesUiState = getReaderNotesUiState;

// RFC-2026-ADDON-003: Get PDF viewport bounds and margins
function getReaderViewportBounds() {
  const pane = document.getElementById('readerPdfPane') || dom.readerPdfPane || (dom.pdfFrame && dom.pdfFrame.parentElement);
  const rect = pane ? pane.getBoundingClientRect() : { width: 0, height: 0, left: 0, top: 0 };
  let margins = { top: 0, bottom: 0, left: 0, right: 0 };

  try {
    const frame = getActivePdfFrame();
    const cw = frame && frame.contentWindow;
    if (cw && cw.document) {
      const curPageNum = (cw.PDFViewerApplication && cw.PDFViewerApplication.page) || 1;
      const pageEl = cw.document.querySelector(`.page[data-page-number="${curPageNum}"]`) || cw.document.querySelector('.page');
      if (pageEl) {
        const pRect = pageEl.getBoundingClientRect();
        margins = {
          top: Math.max(0, Math.round(pRect.top)),
          bottom: Math.max(0, Math.round(rect.height - pRect.bottom)),
          left: Math.max(0, Math.round(pRect.left)),
          right: Math.max(0, Math.round(rect.width - pRect.right))
        };
      }
    }
  } catch (e) { }

  return {
    width: Math.round(rect.width),
    height: Math.round(rect.height),
    margins: margins
  };
}
window.getReaderViewportBounds = getReaderViewportBounds;

function toggleReaderFullscreen() {
  if (!document.fullscreenElement) {
    document.documentElement.requestFullscreen().catch(() => { });
  } else {
    document.exitFullscreen().catch(() => { });
  }
}

window.evictReaderFrame = evictReaderFrame;

function syncPaperToReaderPool(paperId, patch) {
  const entry = readerFramePool.get(Number(paperId));
  if (!entry || !entry.paper || !patch) return;
  _syncCachedPaperFields(entry.paper, patch);
}
window.syncPaperToReaderPool = syncPaperToReaderPool;

async function saveReaderNotesImmediate(force = false, snapshotOverride = null) {
  if (window.PaperdanaCore && typeof window.PaperdanaCore.hasCapability === 'function' && !window.PaperdanaCore.hasCapability('edit_notes')) {
    return 'skipped';
  }
  // FE-P0-03: 비동기 저장·409 충돌 모달 해소 완료 전까지 currentReaderPaper가 null로 지워지지 않도록 스냅샷 확보
  const paper = currentReaderPaper;
  const targetPaper = (snapshotOverride && snapshotOverride.paper) || paper;
  if (!targetPaper) return 'skipped';
  // Guard 1: Do not save if notes was never loaded
  if (targetPaper.notes === undefined) {
    console.warn('[saveReaderNotesImmediate] Skipped save: currentReaderPaper.notes is undefined');
    return 'skipped';
  }
  // Guard 2: Dirty check
  if (!readerNotesDirty && !force && !snapshotOverride) {
    return 'clean';
  }
  const paperId = targetPaper.id;
  const newNotes = (snapshotOverride && snapshotOverride.notesText !== undefined)
    ? snapshotOverride.notesText
    : (dom.readerNotesTextarea ? dom.readerNotesTextarea.value : '');

  // Guard 3: Content equality check
  if (targetPaper.notes === newNotes && !force) {
    let stillDirtyAfterSave = false;
    if (currentReaderPaper && currentReaderPaper.id === paperId && readerNotesActiveTab === 'paper') {
      const currentVal = dom.readerNotesTextarea ? dom.readerNotesTextarea.value : newNotes;
      if (currentVal === newNotes) {
        readerNotesDirty = false;
      } else {
        stillDirtyAfterSave = true;
      }
    }
    return 'clean';
  }

  const prevNotes = targetPaper.notes || '';
  // Local Snapshot: Backup previous notes before overwriting
  if (prevNotes.trim()) {
    try {
      localStorage.setItem(`paperdana_notes_snapshot_${paperId}`, prevNotes);
    } catch (e) { }
  }

  // Check for mass deletion (e.g. prev >= 30 chars and dropped by > 50%)
  const isMassDeletion = (prevNotes.length >= 30 && newNotes.length < prevNotes.length * 0.5);

  if (currentReaderPaper && currentReaderPaper.id === paperId) {
    if (typeof window.setNotesSavedStatus === 'function') {
      window.setNotesSavedStatus(dom.readerNotesSavedStatus, 'saving', '저장 중...');
    }
  }

  try {
    // DAT-02 (261107): 정수 리비전(rev)으로 낙관적 동시성 제어. base_updated_at 은 구버전 서버 호환용.
    const payload = {
      notes: newNotes,
      base_rev: Number.isInteger(targetPaper.rev) ? targetPaper.rev : null,
      base_updated_at: targetPaper.updated_at || null,
      force: force
    };
    const res = await fetch(`/api/papers/${paperId}/notes`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });

    if (res.status === 409) {
      const errData = await res.json();
      if (errData && errData.error_code === 'LIBRARY_MISMATCH') {
        // 서재 불일치: 메모 충돌 창 대신 '서재 전환 감지' 창이 처리한다(되돌리면 readerNotesDirty 상태로 이어서 저장).
        if (currentReaderPaper && currentReaderPaper.id === paperId && typeof window.setNotesSavedStatus === 'function') {
          window.setNotesSavedStatus(dom.readerNotesSavedStatus, 'error', '저장 보류 (서재 불일치)');
        }
        return 'library_mismatch';
      }
      if (currentReaderPaper && currentReaderPaper.id === paperId && typeof window.setNotesSavedStatus === 'function') {
        window.setNotesSavedStatus(dom.readerNotesSavedStatus, 'error', '충돌 감지');
      }
      if (typeof window.openNotesConflictModal === 'function') {
        const capturedSnapshot = { paper: targetPaper, notesText: newNotes };
        return await new Promise((resolve) => {
          window.openNotesConflictModal({
            paperId: paperId,
            clientNotes: newNotes,
            serverNotes: errData.detail?.server_notes || '',
            onForce: () => {
              saveReaderNotesImmediate(true, capturedSnapshot).then(resolve, () => resolve('error'));
            },
            onAcceptServer: (serverNotes) => {
              targetPaper.notes = serverNotes;
              if (errData.detail?.server_updated_at) targetPaper.updated_at = errData.detail.server_updated_at;
              if (Number.isInteger(errData.detail?.server_rev)) targetPaper.rev = errData.detail.server_rev;
              syncPaperToReaderPool(paperId, {
                notes: serverNotes,
                updated_at: targetPaper.updated_at,
                rev: targetPaper.rev,
                has_notes: !!(serverNotes && serverNotes.trim()),
              });
              if (currentReaderPaper && currentReaderPaper.id === paperId) {
                if (dom.readerNotesTextarea) dom.readerNotesTextarea.value = serverNotes;
                readerNotesDirty = false;
                if (typeof window.setNotesSavedStatus === 'function') {
                  window.setNotesSavedStatus(dom.readerNotesSavedStatus, 'saved', '최신본 동기화');
                }
              }
              if (state.selectedPaper && state.selectedPaper.id === paperId) {
                state.selectedPaper.notes = serverNotes;
                if (targetPaper.updated_at) state.selectedPaper.updated_at = targetPaper.updated_at;
                if (Number.isInteger(targetPaper.rev)) state.selectedPaper.rev = targetPaper.rev;
                state.selectedPaper.has_notes = !!(serverNotes && serverNotes.trim());
                renderNotes(serverNotes);
                if (dom.notesInput) dom.notesInput.value = serverNotes;
              }
              resolve('accepted_server');
            },
            onCancel: () => {
              resolve('cancelled');
            }
          });
        });
      }
      return 'conflict';
    }

    if (!res.ok) throw new Error('Notes save failed');
    const resData = await res.json();
    if (resData.updated_at) targetPaper.updated_at = resData.updated_at;
    if (Number.isInteger(resData.rev)) targetPaper.rev = resData.rev;
    targetPaper.notes = newNotes;
    syncPaperToReaderPool(paperId, {
      notes: newNotes,
      updated_at: targetPaper.updated_at,
      rev: targetPaper.rev,
      has_notes: !!newNotes.trim(),
    });

    let stillDirtyAfterSave = false;
    if (currentReaderPaper && currentReaderPaper.id === paperId && readerNotesActiveTab === 'paper') {
      const currentVal = dom.readerNotesTextarea ? dom.readerNotesTextarea.value : newNotes;
      if (currentVal === newNotes) {
        readerNotesDirty = false;
      } else {
        stillDirtyAfterSave = true;
      }
    }
    if (state.selectedPaper && state.selectedPaper.id === paperId) {
      state.selectedPaper.notes = newNotes;
      // DAT-02: 상세 화면 객체의 리비전도 맞춰야 다음 상세 저장이 거짓 충돌을 내지 않는다.
      if (Number.isInteger(resData.rev)) state.selectedPaper.rev = resData.rev;
      if (resData.updated_at) state.selectedPaper.updated_at = resData.updated_at;
      state.selectedPaper.has_notes = !!newNotes.trim();
      renderNotes(newNotes);
      if (dom.notesInput) {
        dom.notesInput.value = newNotes;
      }
    }
    const pInList = (state.papers || []).find(p => p.id === paperId);
    if (pInList) {
      pInList.notes = newNotes;
      if (Number.isInteger(resData.rev)) pInList.rev = resData.rev;
      if (resData.updated_at) pInList.updated_at = resData.updated_at;
      pInList.has_notes = !!newNotes.trim();
      updateCardMarkersInGrid(paperId, pInList);
    }
    if (typeof syncLatestLibraryEpoch === 'function') {
      syncLatestLibraryEpoch();
    }

    // RFC-2026-ADDON-003: Notify add-on listeners on save
    try {
      window.dispatchEvent(new CustomEvent('paperdana:reader_save', {
        detail: {
          target: 'notes',
          paper: {
            id: paperId,
            title: targetPaper.title || ''
          }
        }
      }));
    } catch (e) { }

    if (!stillDirtyAfterSave && currentReaderPaper && currentReaderPaper.id === paperId) {
      if (typeof window.setNotesSavedStatus === 'function') {
        if (isMassDeletion) {
          window.setNotesSavedStatus(dom.readerNotesSavedStatus, 'saved', {
            text: '저장됨',
            onRestore: () => restoreNotesFromSnapshot(paperId, 'reader')
          });
        } else {
          window.setNotesSavedStatus(dom.readerNotesSavedStatus, 'saved', '저장됨');
        }
      }
    }
    return 'saved';
  } catch (err) {
    console.error('[Reader Notes Save Error]', err);
    if (currentReaderPaper && currentReaderPaper.id === paperId) {
      if (typeof window.setNotesSavedStatus === 'function') {
        window.setNotesSavedStatus(dom.readerNotesSavedStatus, 'error', '저장 실패');
      }
    }
    return 'error';
  }
}

let readerNotesMode = 'preview'; // 'edit' | 'preview'

let pdfRectFocusSeq = 0;
let pdfRectFocusTimer = null;

function clearPdfAnnotationFocusRing(doc) {
  if (!doc) return;
  doc.querySelectorAll('.pd-annot-focus-ring').forEach(el => el.remove());
}

function focusPdfAnnotationRect(cw, pageNum, rect, seq, attempt = 0, entry = null) {
  const expectedSeq = entry ? entry.rectFocusSeq : pdfRectFocusSeq;
  if (seq !== expectedSeq || !cw || !cw.PDFViewerApplication || !Array.isArray(rect) || rect.length !== 4) return;
  if (entry && !isEntryActive(entry)) return;
  try {
    const app = cw.PDFViewerApplication;
    const pdfViewer = app.pdfViewer;
    const doc = cw.document;
    if (!app.pdfDocument || !app.pagesCount) {
      if (attempt < 40) {
        const t = setTimeout(() => focusPdfAnnotationRect(cw, pageNum, rect, seq, attempt + 1, entry), 120);
        if (entry) entry.rectFocusTimer = t; else pdfRectFocusTimer = t;
      }
      return;
    }

    const pv = (pdfViewer && typeof pdfViewer.getPageView === 'function') ? pdfViewer.getPageView(pageNum - 1) : null;
    const pageDiv = (pv && pv.div) || (doc && doc.querySelector(`.page[data-page-number="${pageNum}"]`));
    const vp = pv && pv.viewport;

    let pagePtW = 0;
    let pagePtH = 0;
    if (vp) {
      if (vp.rawDims && vp.rawDims.pageWidth > 0 && vp.rawDims.pageHeight > 0) {
        const rot = ((vp.rotation || 0) % 360 + 360) % 360;
        pagePtW = (rot === 90 || rot === 270) ? vp.rawDims.pageHeight : vp.rawDims.pageWidth;
        pagePtH = (rot === 90 || rot === 270) ? vp.rawDims.pageWidth : vp.rawDims.pageHeight;
      } else if (vp.scale > 0) {
        const unitScale = vp.scale * (vp.userUnit || 1);
        pagePtW = vp.width / unitScale;
        pagePtH = vp.height / unitScale;
      }
    }

    const pageReady = !!(pageDiv && doc && pageDiv.clientHeight >= 20 && pagePtW > 0 && pagePtH > 0);
    const renderedEnough = !!(pv && (pv.renderingState === 3 || (pv.pdfPage && attempt >= 6) || attempt >= 12));
    if (!pageReady || !renderedEnough) {
      if (attempt < 40) {
        const t = setTimeout(() => focusPdfAnnotationRect(cw, pageNum, rect, seq, attempt + 1, entry), 100);
        if (entry) entry.rectFocusTimer = t; else pdfRectFocusTimer = t;
      }
      return;
    }

    const [x0, y0, x1, y1] = rect.map(Number);
    if ([x0, y0, x1, y1].some(n => !Number.isFinite(n))) return;

    const fx0 = Math.max(0, Math.min(1, x0 / pagePtW));
    const fy0 = Math.max(0, Math.min(1, y0 / pagePtH));
    const fx1 = Math.max(fx0, Math.min(1, x1 / pagePtW));
    const fy1 = Math.max(fy0, Math.min(1, y1 / pagePtH));

    const container = doc.getElementById('viewerContainer');
    if (container) {
      const pageRect = pageDiv.getBoundingClientRect();
      const contRect = container.getBoundingClientRect();
      const rectMidY = pageDiv.clientHeight * ((fy0 + fy1) / 2);
      const rectMidX = pageDiv.clientWidth * ((fx0 + fx1) / 2);
      const targetTop = container.scrollTop + (pageRect.top - contRect.top) + rectMidY - (container.clientHeight * 0.42);
      const targetLeft = container.scrollLeft + (pageRect.left - contRect.left) + rectMidX - (container.clientWidth * 0.5);
      container.scrollTo({
        top: Math.max(0, targetTop),
        left: Math.max(0, targetLeft),
        behavior: 'smooth',
      });
    }

    clearPdfAnnotationFocusRing(doc);
    const ring = doc.createElement('div');
    ring.className = 'pd-annot-focus-ring';
    ring.style.left = `${(fx0 * 100).toFixed(3)}%`;
    ring.style.top = `${(fy0 * 100).toFixed(3)}%`;
    ring.style.width = `${Math.max((fx1 - fx0) * 100, 1.5).toFixed(3)}%`;
    ring.style.height = `${Math.max((fy1 - fy0) * 100, 1.5).toFixed(3)}%`;
    pageDiv.appendChild(ring);

    setTimeout(() => {
      if (ring.parentNode) ring.remove();
    }, 1850);
  } catch (err) {
    console.warn('[focusPdfAnnotationRect Error]', err);
  }
}

function jumpPdfToPage(pageNum, rect = null) {
  const activeEntry = activeReaderPaperId ? readerFramePool.get(Number(activeReaderPaperId)) : null;
  const frame = (activeEntry && activeEntry.iframe) || getActivePdfFrame();
  if (!frame || !frame.contentWindow) return;
  try {
    const cw = frame.contentWindow;
    if (cw && cw.PDFViewerApplication) {
      const app = cw.PDFViewerApplication;
      const maxPages = app.pagesCount || Infinity;
      if (pageNum < 1 || pageNum > maxPages) {
        showToast(`쪽수 범위 초과 (1~${maxPages}쪽)`, 'warning');
        return;
      }
      let mySeq;
      if (activeEntry) {
        activeEntry.rectFocusSeq = (activeEntry.rectFocusSeq || 0) + 1;
        mySeq = activeEntry.rectFocusSeq;
        if (activeEntry.rectFocusTimer) {
          clearTimeout(activeEntry.rectFocusTimer);
          activeEntry.rectFocusTimer = null;
        }
      } else {
        pdfRectFocusSeq += 1;
        mySeq = pdfRectFocusSeq;
        if (pdfRectFocusTimer) {
          clearTimeout(pdfRectFocusTimer);
          pdfRectFocusTimer = null;
        }
      }
      const hasValidRect = Array.isArray(rect) && rect.length === 4;
      const curPage = (app.pdfViewer && app.pdfViewer.currentPageNumber) || app.page || 0;
      if (!app.pdfDocument) {
        // 문서 로딩 중이면 pagesloaded 이후 이동 + 포커스
        if (hasValidRect) {
          const t = setTimeout(() => {
            const expected = activeEntry ? activeEntry.rectFocusSeq : pdfRectFocusSeq;
            if (mySeq === expected && app.pdfDocument) {
              app.page = pageNum;
              focusPdfAnnotationRect(cw, pageNum, rect, mySeq, 0, activeEntry);
            }
          }, 200);
          if (activeEntry) activeEntry.rectFocusTimer = t; else pdfRectFocusTimer = t;
        }
        return;
      }
      if (!hasValidRect || curPage !== pageNum) {
        app.page = pageNum;
      }
      if (hasValidRect) {
        const delayMs = (curPage === pageNum) ? 20 : 120;
        const t = setTimeout(() => focusPdfAnnotationRect(cw, pageNum, rect, mySeq, 0, activeEntry), delayMs);
        if (activeEntry) activeEntry.rectFocusTimer = t; else pdfRectFocusTimer = t;
      }
    }
  } catch (err) {
    console.warn('[jumpPdfToPage Error]', err);
  }
}

function renderNotesMarkdownToHtml(md) {
  if (!md || !md.trim()) {
    return '<p class="notes-empty-hint" style="color: var(--text-muted); font-style: italic; margin: 0; cursor: text;">더블클릭하여 메모 작성 (실시간 자동 저장 · 마크다운 지원)</p>';
  }
  return PaperdanaCore.renderMarkdown(md, {
    allowDeepLinks: true,
    httpsOnly: false,
    headingOffset: 0,
    hardLineBreaks: true,
    ulClass: 'notes-ul',
    olClass: 'notes-ol',
    wrapperClass: 'notes-md-content',
  });
}

// Global Handler for Notes Deep Link Clicks (supports [[id#pg]], [[id]], [#pg], [text](id#pg), etc.)
async function handleNotesDeepLinkClick(e, fallbackPaper = null) {
  const deepLink = e.target.closest('.pdf-deep-link');
  if (!deepLink) return false;

  e.preventDefault();
  e.stopPropagation();

  const targetPaperId = deepLink.getAttribute('data-paper-id') ? parseInt(deepLink.getAttribute('data-paper-id'), 10) : null;
  let pageNum = deepLink.getAttribute('data-page') ? parseInt(deepLink.getAttribute('data-page'), 10) : 1;

  // Case 1: Target Paper ID is explicitly specified
  if (targetPaperId) {
    const isReaderOpen = isPdfReaderActive();
    const isCurrentInReader = isReaderOpen && currentReaderPaper && (currentReaderPaper.id === targetPaperId);

    if (isCurrentInReader) {
      if (pageNum && Number.isFinite(pageNum)) {
        jumpPdfToPage(pageNum);
      }
      return true;
    }

    // Target is a different paper (or reader is not active)
    // 1. Flush pending detail notes first if detail view is active
    if (typeof window.saveDetailNotesImmediate === 'function') {
      try { await window.saveDetailNotesImmediate(); } catch (e) { }
    } else if (typeof saveDetailNotesImmediate === 'function') {
      try { await saveDetailNotesImmediate(); } catch (e) { }
    }

    // 2. Ensure full target paper is loaded (with full notes)
    let targetPaper = await ensureFullPaperLoaded(targetPaperId);

    if (targetPaper) {
      if (isReaderOpen && typeof saveCurrentReaderActiveNotesImmediate === 'function') {
        await saveCurrentReaderActiveNotesImmediate();
      }
      // 다른 논문 딥링크: 이미 열린 PDF 탭이 있으면 점프, 아니면 현재 PDF 탭을 보호하며 새 PDF 탭으로 오픈
      if (window.WorkspaceTabs && typeof window.WorkspaceTabs.findReaderTabByPaperId === 'function') {
        const existingTab = window.WorkspaceTabs.findReaderTabByPaperId(targetPaper.id);
        if (existingTab) {
          await window.WorkspaceTabs.activateTab(existingTab.id);
          if (pageNum && Number.isFinite(pageNum)) {
            jumpPdfToPage(pageNum);
          }
          return true;
        }
        if (typeof window.WorkspaceTabs.openNewTab === 'function') {
          await window.WorkspaceTabs.openNewTab({
            view: 'reader',
            reader: { paperId: targetPaper.id, page: pageNum || 1 },
          }, { insertAdjacent: true });
          return true;
        }
      }
      await openReaderModal(targetPaper, pageNum || 1);
    } else {
      showToast(`논문 #${targetPaperId} 없음`, 'warning');
    }
    return true;
  }

  // Case 2: Only page is specified (no paper ID)
  let currentPaper = fallbackPaper || currentReaderPaper || state.selectedPaper;
  const isReaderOpen = isPdfReaderActive();

  if (currentPaper && isReaderOpen) {
    if (pageNum && Number.isFinite(pageNum)) {
      jumpPdfToPage(pageNum);
    }
    return true;
  } else if (currentPaper) {
    if (typeof window.saveDetailNotesImmediate === 'function') {
      try { await window.saveDetailNotesImmediate(); } catch (e) { }
    } else if (typeof saveDetailNotesImmediate === 'function') {
      try { await saveDetailNotesImmediate(); } catch (e) { }
    }
    currentPaper = await ensureFullPaperLoaded(currentPaper);
    await openReaderModal(currentPaper, pageNum || 1);
    return true;
  } else {
    showToast('대상 논문이 지정되지 않은 쪽수 링크 (예: [[10#15]])', 'info');
    return true;
  }
}

// --- Logical Page Numbering & Offset Helpers ---
function getCurrentReaderPhysicalPage() {
  try {
    if (dom.pdfFrame && dom.pdfFrame.contentWindow && dom.pdfFrame.contentWindow.PDFViewerApplication) {
      const app = dom.pdfFrame.contentWindow.PDFViewerApplication;
      return (app.pdfViewer && app.pdfViewer.currentPageNumber) || app.page || 1;
    }
  } catch (e) { }
  return 1;
}

function getCurrentReaderTotalPages() {
  try {
    if (dom.pdfFrame && dom.pdfFrame.contentWindow && dom.pdfFrame.contentWindow.PDFViewerApplication) {
      const app = dom.pdfFrame.contentWindow.PDFViewerApplication;
      return app.pagesCount || 0;
    }
  } catch (e) { }
  if (currentReaderPaper && currentReaderPaper.total_pages) {
    return currentReaderPaper.total_pages;
  }
  return 0;
}

function getLogicalPageNumber(paper, physicalPage) {
  const p = paper || currentReaderPaper || state.selectedPaper;
  const phys = parseInt(physicalPage, 10) || 1;
  if (!p) return phys;

  // 1. Explicit user offset stored in DB
  if (p.page_offset !== null && p.page_offset !== undefined) {
    return phys + parseInt(p.page_offset, 10);
  }

  // 2. Fallback: Parse first number from paper.pages (e.g. "115-140", "115~140" -> 115)
  if (p.pages) {
    const match = String(p.pages).match(/(\d+)/);
    if (match) {
      const startLog = parseInt(match[1], 10);
      if (!isNaN(startLog) && startLog > 0) {
        const defaultOffset = startLog - 1; // Assuming physical 1 = startLog
        return phys + defaultOffset;
      }
    }
  }

  return phys;
}

function getLogicalPageLabel(paper, physicalPage) {
  const logNum = getLogicalPageNumber(paper, physicalPage);
  return `${logNum}쪽`;
}

function updateReaderLogicalPageDisplay(physicalPage = null) {
  const p = currentReaderPaper || state.selectedPaper;
  const phys = physicalPage || getCurrentReaderPhysicalPage();
  const logNum = getLogicalPageNumber(p, phys);

  const textEl = document.getElementById('readerLogicalPageText');
  const subEl = document.getElementById('readerPhysicalPageSub');
  const physGuideEl = document.getElementById('pageSyncCurrentPhys');

  if (textEl) textEl.textContent = `${logNum}쪽`;
  if (subEl) subEl.textContent = `(${phys}p)`;
  if (physGuideEl) physGuideEl.textContent = String(phys);
}
window.updateReaderLogicalPageDisplay = updateReaderLogicalPageDisplay;
window.getLogicalPageLabel = getLogicalPageLabel;
window.getLogicalPageNumber = getLogicalPageNumber;
window.getCurrentReaderPaper = () => currentReaderPaper;
window.getCurrentReaderPhysicalPage = getCurrentReaderPhysicalPage;
window.getCurrentReaderTotalPages = getCurrentReaderTotalPages;

// Global Handler to Insert or Copy Current Page Citation Tag ([label](id#page)) with Smart Wrapping
function insertCurrentPageCitationTag(targetTextarea = null) {
  const paper = currentReaderPaper || state.selectedPaper;
  if (!paper || !paper.id) {
    showToast('선택된 논문 없음', 'warning');
    return false;
  }

  let currentPage = 1;
  try {
    if (dom.pdfFrame && dom.pdfFrame.contentWindow && dom.pdfFrame.contentWindow.PDFViewerApplication) {
      const app = dom.pdfFrame.contentWindow.PDFViewerApplication;
      currentPage = (app.pdfViewer && app.pdfViewer.currentPageNumber) || app.page || 1;
    }
  } catch (e) {
    console.warn('Could not get page from pdfFrame:', e);
  }

  const targetRef = `${paper.id}#${currentPage}`;
  const logLabel = getLogicalPageLabel(paper, currentPage);

  const colDetailTa = document.getElementById('colDetailNotesInput');
  let textarea = targetTextarea;
  if (!textarea) {
    if (document.activeElement === dom.readerNotesTextarea) {
      textarea = dom.readerNotesTextarea;
    } else if (colDetailTa && document.activeElement === colDetailTa) {
      textarea = colDetailTa;
    } else if (document.activeElement === dom.notesInput) {
      textarea = dom.notesInput;
    } else if (isPdfReaderActive()) {
      if (typeof toggleReaderNotes === 'function' && !checkIsReaderNotesOpen()) {
        toggleReaderNotes(true);
      }
      textarea = dom.readerNotesTextarea;
    } else if (state.currentView === 'collection' && colDetailTa) {
      textarea = colDetailTa;
    } else if (state.currentView === 'detail' || (dom.paperDetailView && dom.paperDetailView.style.display !== 'none')) {
      textarea = dom.notesInput;
    }
  }

  const canEditNotes = !(window.PaperdanaCore && typeof window.PaperdanaCore.hasCapability === 'function')
    || window.PaperdanaCore.hasCapability('edit_notes');

  if (textarea && canEditNotes) {
    // If target view is in preview mode, switch to edit mode so the textarea is visible and editable
    if (textarea === dom.readerNotesTextarea && readerNotesMode === 'preview') {
      setReaderNotesMode('edit');
    } else if (colDetailTa && textarea === colDetailTa && typeof window.setCollectionDetailNotesMode === 'function') {
      window.setCollectionDetailNotesMode('edit');
    } else if (textarea === dom.notesInput && detailNotesMode === 'preview') {
      setDetailNotesMode('edit');
    }

    const start = textarea.selectionStart !== undefined ? textarea.selectionStart : textarea.value.length;
    const end = textarea.selectionEnd !== undefined ? textarea.selectionEnd : textarea.value.length;
    const val = textarea.value;
    const selectedText = (start !== end) ? val.substring(start, end) : '';

    let insertedText = '';
    let newCursorPos = 0;

    if (selectedText) {
      // Smart Wrapping: wrap selected text into [selectedText](id#pg)
      insertedText = `[${selectedText}](${targetRef})`;
      textarea.value = val.substring(0, start) + insertedText + val.substring(end);
      newCursorPos = start + insertedText.length;
    } else {
      // Logical page label auto-inserted: [118쪽](id#pg) -> cursor placed right after )
      insertedText = `[${logLabel}](${targetRef})`;
      textarea.value = val.substring(0, start) + insertedText + val.substring(end);
      newCursorPos = start + insertedText.length;
    }

    textarea.focus();
    textarea.selectionStart = newCursorPos;
    textarea.selectionEnd = newCursorPos;
    textarea.dispatchEvent(new Event('input', { bubbles: true }));

    const toastMsg = selectedText
      ? `선택 텍스트에 쪽수 링크(${currentPage}쪽) 부착`
      : `쪽수 링크(${currentPage}쪽) 삽입 완료`;
    showToast(toastMsg, 'info', 1500);
    return true;
  } else {
    const copyTag = `[${logLabel}](${targetRef})`;
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(copyTag).then(() => {
        showToast(`쪽수 링크 ${copyTag} 복사 완료`, 'info', 1500);
      }).catch(err => {
        showToast(`클립보드 복사 실패`, 'error');
      });
      return true;
    }
  }
  return false;
}

function setReaderNotesMode(mode, doSave = true) {
  const isPreview = mode === 'preview';
  // 주석 탭에서 편집을 청하면(Ctrl+E·더블클릭) 메모 탭으로 돌아간다
  if (!isPreview && window.ReaderAnnotations && window.ReaderAnnotations.isOpen()) {
    window.ReaderAnnotations.close();
  }
  const btnEdit = dom.btnNotesModeEdit || document.getElementById('btnNotesModeEdit');
  const btnPreview = dom.btnNotesModePreview || document.getElementById('btnNotesModePreview');
  const textarea = dom.readerNotesTextarea || document.getElementById('readerNotesTextarea');
  const preview = dom.readerNotesPreview || document.getElementById('readerNotesPreview');
  const toolbarHost = document.getElementById('readerNotesToolbarHost');

  // Capture scroll ratio from currently visible view before switching
  let scrollRatio = null;
  if (isPreview && textarea && textarea.style.display !== 'none') {
    const maxScroll = textarea.scrollHeight - textarea.clientHeight;
    scrollRatio = maxScroll > 0 ? (textarea.scrollTop / maxScroll) : 0;
  } else if (!isPreview && preview && preview.style.display !== 'none') {
    const maxScroll = preview.scrollHeight - preview.clientHeight;
    scrollRatio = maxScroll > 0 ? (preview.scrollTop / maxScroll) : 0;
  }

  readerNotesMode = mode;
  if (btnEdit) btnEdit.classList.toggle('active', !isPreview);
  if (btnPreview) btnPreview.classList.toggle('active', isPreview);

  if (isPreview) {
    if (doSave && textarea) {
      if (readerNotesDebounceTimer) {
        clearTimeout(readerNotesDebounceTimer);
        readerNotesDebounceTimer = null;
      }
      saveCurrentReaderActiveNotesImmediate();
    }
    if (textarea) textarea.style.display = 'none';
    if (toolbarHost) toolbarHost.style.display = 'none';
    if (preview) {
      preview.style.display = 'block';
      const text = textarea ? textarea.value : '';
      preview.innerHTML = renderNotesMarkdownToHtml(text);
      if (typeof renderLucideIcons === 'function') {
        renderLucideIcons(preview);
      }
      if (typeof highlightMemoSearchTerms === 'function' && typeof getMemoSearchTerms === 'function') {
        const rq = (window.ReaderAnnotations && typeof window.ReaderAnnotations.getReaderQuery === 'function')
          ? window.ReaderAnnotations.getReaderQuery()
          : '';
        highlightMemoSearchTerms(preview, getMemoSearchTerms(rq));
      }
      if (scrollRatio !== null) {
        requestAnimationFrame(() => {
          const targetMax = preview.scrollHeight - preview.clientHeight;
          if (targetMax > 0) preview.scrollTop = Math.round(targetMax * scrollRatio);
        });
      }
    }
  } else {
    if (preview) preview.style.display = 'none';
    if (textarea) {
      if (toolbarHost) {
        if (typeof window.attachMarkdownToolbar === 'function') {
          window.attachMarkdownToolbar(textarea, toolbarHost);
        }
        toolbarHost.style.display = 'flex';
      }
      textarea.style.display = 'block';
      textarea.focus();
      if (scrollRatio !== null) {
        requestAnimationFrame(() => {
          const targetMax = textarea.scrollHeight - textarea.clientHeight;
          if (targetMax > 0) textarea.scrollTop = Math.round(targetMax * scrollRatio);
        });
      }
    }
  }
}

function toggleReaderNotesMode() {
  setReaderNotesMode(readerNotesMode === 'edit' ? 'preview' : 'edit');
}

// 7-1. Fallback copy event listener & Keydown listener inside PDF iframe
function attachPdfFrameKeyListeners(entry = null) {
  const frameEntry = entry || (activeReaderPaperId ? readerFramePool.get(Number(activeReaderPaperId)) : null);
  const frame = (frameEntry && frameEntry.iframe) || getActivePdfFrame();
  if (!frame) return;
  try {
    const cw = frame.contentWindow;
    if (!cw || !cw.document) return;
    const frameHref = String((cw.location && cw.location.href) || '');
    if (!frameHref || frameHref === 'about:blank' || cw.document.readyState === 'loading') return;
    if (!cw.PDFViewerApplication) return;
    if (!cw.PDFViewerApplication.eventBus) {
      if (cw.PDFViewerApplication.initializedPromise && !cw._paperdanaKeyListenersPendingInit) {
        cw._paperdanaKeyListenersPendingInit = true;
        cw.PDFViewerApplication.initializedPromise
          .then(() => attachPdfFrameKeyListeners(frameEntry))
          .catch(() => {});
      }
      return;
    }
    if (cw._paperdanaKeyListenersAttached) return;
    cw._paperdanaKeyListenersAttached = true;

    const isThisActive = () => (frameEntry ? isEntryActive(frameEntry) : isPdfReaderActive());
    const getEntryPaper = () => (frameEntry ? frameEntry.paper : currentReaderPaper);

    // PDF Viewer click maintains notes Edit mode so user can freely select text or read while taking notes.

    // Synchronize logical page display on PDF page change
    if (cw.PDFViewerApplication && cw.PDFViewerApplication.eventBus) {
      const bus = cw.PDFViewerApplication.eventBus;

      bus.on('pagechanging', (evt) => {
        if (evt && evt.pageNumber) {
          if (frameEntry) {
            frameEntry.lastPage = evt.pageNumber;
            if (frameEntry.paper) frameEntry.paper.last_read_page = evt.pageNumber;
          }
          if (!isThisActive()) return;
          updateReaderLogicalPageDisplay(evt.pageNumber);
          if (window.ReaderAnnotations) window.ReaderAnnotations.onPageChanged(evt.pageNumber);
          try {
            const p = getEntryPaper();
            const total = (cw.PDFViewerApplication && cw.PDFViewerApplication.pagesCount) || (p && p.total_pages) || 0;
            window.dispatchEvent(new CustomEvent('paperdana:reader_page_change', {
              detail: { page: evt.pageNumber, total, paper: p }
            }));
          } catch (e) { }
        }
      });

      // RFC-2026-ADDON-003: Zoom Change Listener
      bus.on('scalechanging', (evt) => {
        if (!isThisActive()) return;
        const scale = (evt && (evt.presetValue || evt.scale)) || 1.0;
        try {
          window.dispatchEvent(new CustomEvent('paperdana:reader_zoom_change', {
            detail: { scale }
          }));
        } catch (e) { }
      });

      // RFC-2026-ADDON-003: Tool Change & Color State
      let currentToolName = 'none';
      let currentToolColor = undefined;

      const notifyToolState = (name, active, color) => {
        currentToolName = name;
        if (color !== undefined) currentToolColor = color;
        if (!isThisActive()) return;
        try {
          window.dispatchEvent(new CustomEvent('paperdana:reader_tool_change', {
            detail: {
              name,
              active,
              color: active ? currentToolColor : undefined
            }
          }));
        } catch (e) { }
      };

      bus.on('annotationeditormodechanged', (evt) => {
        const mode = evt ? evt.mode : 0;
        if (mode === 9) { // HIGHLIGHT
          notifyToolState('highlighter', true, currentToolColor);
        } else if (mode === 15) { // INK / DRAW
          notifyToolState('draw', true, currentToolColor);
        } else if (mode === 3) { // FREETEXT
          notifyToolState('text', true, currentToolColor);
        } else if (mode === 0 || mode === -1) {
          notifyToolState('select', false, undefined);
        } else {
          notifyToolState('none', false, undefined);
        }
      });

      bus.on('annotationeditorstateschanged', () => {
        if (frameEntry && isFrameEntryDirty(frameEntry)) {
          frameEntry.isDirtyAnnotations = true;
          if (window.WorkspaceTabs && typeof window.WorkspaceTabs.renderTabBar === 'function') {
            window.WorkspaceTabs.renderTabBar();
          }
        }
      });

      bus.on('switchannotationeditorparams', (evt) => {
        if (!evt) return;
        const type = evt.type;
        const value = evt.value;
        // PDF.js AnnotationEditorParamsType: HIGHLIGHT_DEFAULT_COLOR(31), HIGHLIGHT_COLOR(33/31), INK_COLOR(21), FREETEXT_COLOR(11)
        if (type === 31 || type === 33) {
          if (value) {
            currentToolColor = value;
            if (currentToolName === 'highlighter') {
              notifyToolState('highlighter', true, value);
            }
          }
        } else if (type === 21) {
          if (value) {
            currentToolColor = value;
            if (currentToolName === 'draw' || currentToolName === 'ink') {
              notifyToolState('draw', true, value);
            }
          }
        } else if (type === 11) {
          if (value) {
            currentToolColor = value;
            if (currentToolName === 'text') {
              notifyToolState('text', true, value);
            }
          }
        }
      });

      bus.on('annotationeditorparamschanged', (evt) => {
        if (!evt || !Array.isArray(evt.details)) return;
        for (const [type, value] of evt.details) {
          if (type === 31 /* HIGHLIGHT_COLOR */) {
            currentToolColor = value;
            if (currentToolName === 'highlighter') {
              notifyToolState('highlighter', true, value);
            }
          } else if (type === 21 /* INK_COLOR */) {
            currentToolColor = value;
            if (currentToolName === 'draw' || currentToolName === 'ink') {
              notifyToolState('draw', true, value);
            }
          }
        }
      });

      bus.on('mainhighlightcolorpickerupdatecolor', (evt) => {
        if (evt && evt.value) {
          currentToolColor = evt.value;
          if (currentToolName === 'highlighter') {
            notifyToolState('highlighter', true, evt.value);
          }
        }
      });

      bus.on('cursortoolchanged', (evt) => {
        if (currentToolName === 'none' || currentToolName === 'select') {
          const tool = evt ? evt.tool : 0;
          if (tool === 0) {
            notifyToolState('select', true, undefined);
          } else {
            notifyToolState('none', false, undefined);
          }
        }
      });

      bus.on('documentloaded', () => {
        if (!isThisActive()) return;
        try {
          const page = getCurrentReaderPhysicalPage();
          const total = getCurrentReaderTotalPages();
          window.dispatchEvent(new CustomEvent('paperdana:reader_page_change', {
            detail: { page, total, paper: getEntryPaper() }
          }));
          const initialScale = (cw.PDFViewerApplication.pdfViewer && (cw.PDFViewerApplication.pdfViewer.currentScaleValue || cw.PDFViewerApplication.pdfViewer.currentScale)) || 1.0;
          window.dispatchEvent(new CustomEvent('paperdana:reader_zoom_change', {
            detail: { scale: initialScale }
          }));
          notifyToolState('select', true, undefined);
        } catch (e) { }
      });
    }

    // RFC-2026-ADDON-003: Scroll state tracking inside PDF viewer
    const viewerContainer = cw.document.getElementById('viewerContainer');
    if (viewerContainer && !viewerContainer._paperdanaScrollListening) {
      viewerContainer._paperdanaScrollListening = true;
      let lastScrollTop = viewerContainer.scrollTop;
      let lastScrollTime = performance.now();
      let scrollStopTimer = null;
      let wasFast = false;

      viewerContainer.addEventListener('scroll', () => {
        if (!isThisActive()) return;
        const now = performance.now();
        const currentScrollTop = viewerContainer.scrollTop;
        const dt = (now - lastScrollTime) / 1000;
        const dy = currentScrollTop - lastScrollTop;
        const velocity = dt > 0 ? Math.abs(dy / dt) : 0;
        const direction = dy >= 0 ? 'down' : 'up';
        const isFast = velocity > 1200;

        lastScrollTop = currentScrollTop;
        lastScrollTime = now;

        if (isFast || wasFast) {
          wasFast = isFast;
          try {
            window.dispatchEvent(new CustomEvent('paperdana:reader_scroll_change', {
              detail: { isFast, direction, velocity: Math.round(velocity), scrollTop: currentScrollTop }
            }));
          } catch (e) { }
        }

        if (scrollStopTimer) clearTimeout(scrollStopTimer);
        scrollStopTimer = setTimeout(() => {
          if (wasFast) {
            wasFast = false;
            if (!isThisActive()) return;
            try {
              window.dispatchEvent(new CustomEvent('paperdana:reader_scroll_change', {
                detail: { isFast: false, direction, velocity: 0, scrollTop: viewerContainer.scrollTop }
              }));
            } catch (e) { }
          }
        }, 150);
      }, { passive: true });
    }

    // Copy event listener inside PDF viewer
    cw.document.addEventListener('copy', () => {
      const sel = cw.getSelection ? cw.getSelection() : null;
      const text = sel ? sel.toString().trim() : '';
      if (!text) return;
      const app = cw.PDFViewerApplication;
      const pageNum = (app && app.pdfViewer) ? (app.pdfViewer.currentPageNumber || app.page || 1) : 1;
      const p = getEntryPaper() || state.selectedPaper;
      const copyInfo = {
        text: text,
        page: pageNum,
        paperId: p ? p.id : null,
        timestamp: Date.now()
      };
      if (frameEntry) frameEntry.lastPdfCopyInfo = copyInfo;
      if (isThisActive()) {
        window._lastPdfCopyInfo = copyInfo;
      }
    });

    // Keydown listener inside PDF viewer iframe (for Ctrl+M, Ctrl+E, Ctrl+S, Esc, Ctrl+Shift+V, Alt+Tab shortcuts)
    cw.document.addEventListener('keydown', (e) => {
      if (!isThisActive()) return;

      // Workspace Tabs Alt shortcuts forwarded from PDF iframe
      if (e.altKey && !e.ctrlKey && !e.metaKey && window.WorkspaceTabs && typeof window.WorkspaceTabs.handleKeydown === 'function') {
        if (window.WorkspaceTabs.handleKeydown(e)) {
          return;
        }
      }

      const isCmdOrCtrl = e.ctrlKey || e.metaKey;
      const isM = e.key === 'm' || e.key === 'M' || e.code === 'KeyM';
      const isE = e.key === 'e' || e.key === 'E' || e.code === 'KeyE';
      const isS = e.key === 's' || e.key === 'S' || e.code === 'KeyS';
      const isEscape = e.key === 'Escape' || e.code === 'Escape';
      const isEnter = e.key === 'Enter' || e.code === 'Enter';

      // 0. Ctrl + Shift + V: Insert current page citation tag into reader notes
      const isV = e.key === 'v' || e.key === 'V' || e.code === 'KeyV';
      if (isCmdOrCtrl && e.shiftKey && isV) {
        e.preventDefault();
        e.stopPropagation();
        insertCurrentPageCitationTag(dom.readerNotesTextarea);
        return;
      }

      // 1. Ctrl + M: Toggle reader notes pane
      if (isCmdOrCtrl && isM) {
        e.preventDefault();
        e.stopPropagation();
        toggleReaderNotes();
        return;
      }

      // 2. Ctrl + E: Toggle reader notes mode (edit <-> preview)
      if (isCmdOrCtrl && isE) {
        e.preventDefault();
        e.stopPropagation();
        toggleReaderNotesMode();
        return;
      }

      // 3. Ctrl + S (without Shift): Save notes and PDF
      if (isCmdOrCtrl && !e.shiftKey && isS) {
        e.preventDefault();
        e.stopPropagation();
        saveCurrentReaderActiveNotesImmediate();
        triggerPdfSaveFromViewer(frame);
        return;
      }

      // 4. Ctrl + Enter: Quick save and preview
      if (isCmdOrCtrl && isEnter) {
        e.preventDefault();
        e.stopPropagation();
        if (readerNotesDebounceTimer) clearTimeout(readerNotesDebounceTimer);
        saveCurrentReaderActiveNotesImmediate();
        setReaderNotesMode('preview', false);
        return;
      }

      // 5. Escape: In-reader Esc is prevented from closing modal to protect reading/typing flow
      if (isEscape && !e.shiftKey && !e.ctrlKey && !e.altKey) {
        return;
      }
    }, true);
  } catch (err) {
    console.warn('[attachPdfFrameKeyListeners error]', err);
  }
}

function initReaderListenersOnce() {
  if (isReaderListenersInitialized) return;
  isReaderListenersInitialized = true;

  // 1-1. Reader Unsaved Annotations Modal Buttons
  // 1. Reader Unsaved Confirm Modal은 공용 #systemConfirmModal로 통합됨

  // 4. Notes Save button
  const btnSaveNotes = dom.btnSaveReaderNotes || document.getElementById('btnSaveReaderNotes');
  if (btnSaveNotes) {
    btnSaveNotes.addEventListener('click', () => saveReaderNotesImmediate());
  }

  // 4-1. Notes Mode Segmented Control (Edit vs Preview)
  const btnModeEdit = dom.btnNotesModeEdit || document.getElementById('btnNotesModeEdit');
  if (btnModeEdit) {
    btnModeEdit.addEventListener('click', () => setReaderNotesMode('edit'));
  }
  const btnModePreview = dom.btnNotesModePreview || document.getElementById('btnNotesModePreview');
  if (btnModePreview) {
    btnModePreview.addEventListener('click', () => setReaderNotesMode('preview'));
  }

  // 4-2. Markdown Preview Deep Link Click Delegation & Double-Click to Edit
  const notesPreview = dom.readerNotesPreview || document.getElementById('readerNotesPreview');
  if (notesPreview) {
    notesPreview.addEventListener('click', async (e) => {
      await handleNotesDeepLinkClick(e, currentReaderPaper || state.selectedPaper);
    });
    notesPreview.addEventListener('dblclick', (e) => {
      if (e.target.closest('a, button, input, select, .pdf-deep-link')) return;
      setReaderNotesMode('edit');
    });
  }

  // 4-2b. Clicking Notes Header / Top Strip Empty Space returns from Edit to Preview Mode
  // 단, 메모 textarea 내부에서 드래그하다 바깥(헤더/탭스트립)에서 놓아 발생한 click은 무시한다.
  let readerNotesPointerDownInEditor = false;
  document.addEventListener('pointerdown', (e) => {
    if (readerNotesMode !== 'edit') {
      readerNotesPointerDownInEditor = false;
      return;
    }
    readerNotesPointerDownInEditor = Boolean(e.target && e.target.closest('#readerNotesTextarea, #readerNotesToolbarHost'));
  }, true);

  const notesHeaderEl = document.getElementById('readerNotesHeader');
  const notesTabStripEl = document.getElementById('readerNotesTabStrip');
  [notesHeaderEl, notesTabStripEl].forEach((barEl) => {
    if (!barEl) return;
    barEl.addEventListener('click', (e) => {
      if (readerNotesMode !== 'edit') return;
      if (readerNotesPointerDownInEditor) {
        readerNotesPointerDownInEditor = false;
        return;
      }
      if (e.target.closest('button, select, option, input, a, #notesModeToggle')) return;
      setReaderNotesMode('preview');
    });
  });

  // 4-2c. Logical Page Calibrator Popover & One-click Page Tag Button
  const btnPageSyncDisplay = document.getElementById('btnPageSyncDisplay');
  const pageSyncPopover = document.getElementById('pageSyncPopover');
  const btnClosePageSyncPopover = document.getElementById('btnClosePageSyncPopover');
  const btnApplyLogicalPage = document.getElementById('btnApplyLogicalPage');
  const btnResetLogicalPage = document.getElementById('btnResetLogicalPage');
  const inputLogicalPage = document.getElementById('inputLogicalPageNumber');
  const btnInsertPageTag = document.getElementById('btnInsertPageTag');

  if (btnPageSyncDisplay && pageSyncPopover) {
    btnPageSyncDisplay.addEventListener('click', (e) => {
      e.stopPropagation();
      const isVisible = pageSyncPopover.style.display !== 'none';
      if (isVisible) {
        pageSyncPopover.style.display = 'none';
      } else {
        const p = currentReaderPaper || state.selectedPaper;
        const phys = getCurrentReaderPhysicalPage();
        const curLog = getLogicalPageNumber(p, phys);
        const physGuideEl = document.getElementById('pageSyncCurrentPhys');
        if (physGuideEl) physGuideEl.textContent = String(phys);
        if (inputLogicalPage) {
          inputLogicalPage.value = curLog;
          pageSyncPopover.style.display = 'flex';
          setTimeout(() => {
            inputLogicalPage.focus();
            inputLogicalPage.select();
          }, 50);
        } else {
          pageSyncPopover.style.display = 'flex';
        }
      }
    });

    if (btnClosePageSyncPopover) {
      btnClosePageSyncPopover.addEventListener('click', (e) => {
        e.stopPropagation();
        pageSyncPopover.style.display = 'none';
      });
    }

    if (btnApplyLogicalPage && inputLogicalPage) {
      const applyCalibration = async () => {
        if (window.PaperdanaCore && typeof window.PaperdanaCore.hasCapability === 'function' && !window.PaperdanaCore.hasCapability('edit_biblio')) {
          showToast('쪽수 보정 권한이 없습니다', 'warning');
          return;
        }
        const targetLog = parseInt(inputLogicalPage.value, 10);
        if (isNaN(targetLog) || targetLog <= 0) {
          showToast('올바른 쪽수를 입력', 'warning');
          return;
        }
        const p = currentReaderPaper || state.selectedPaper;
        if (!p || !p.id) return;
        const phys = getCurrentReaderPhysicalPage();
        const newOffset = targetLog - phys;

        try {
          const res = await fetch(`/api/papers/${p.id}/page-offset`, {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ page_offset: newOffset })
          });
          if (!res.ok) throw new Error('Failed to update page offset');
          p.page_offset = newOffset;
          const pInList = (state.papers || []).find(x => x.id === p.id);
          if (pInList) pInList.page_offset = newOffset;

          updateReaderLogicalPageDisplay(phys);
          pageSyncPopover.style.display = 'none';
          if (typeof syncLatestLibraryEpoch === 'function') syncLatestLibraryEpoch();
          showToast(`쪽수 기준점 보정 (${phys}→${targetLog}쪽)`, 'info');
        } catch (err) {
          console.warn('[Apply Logical Page Error]', err);
          showToast('쪽수 기준점 저장 실패', 'error');
        }
      };

      btnApplyLogicalPage.addEventListener('click', (e) => {
        e.stopPropagation();
        applyCalibration();
      });

      inputLogicalPage.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          e.stopPropagation();
          applyCalibration();
        } else if (e.key === 'Escape') {
          e.preventDefault();
          e.stopPropagation();
          pageSyncPopover.style.display = 'none';
        }
      });
    }

    if (btnResetLogicalPage) {
      btnResetLogicalPage.addEventListener('click', async (e) => {
        e.stopPropagation();
        if (window.PaperdanaCore && typeof window.PaperdanaCore.hasCapability === 'function' && !window.PaperdanaCore.hasCapability('edit_biblio')) {
          showToast('쪽수 보정 권한이 없습니다', 'warning');
          return;
        }
        const p = currentReaderPaper || state.selectedPaper;
        if (!p || !p.id) return;
        const phys = getCurrentReaderPhysicalPage();
        try {
          const res = await fetch(`/api/papers/${p.id}/page-offset`, {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ page_offset: null })
          });
          if (!res.ok) throw new Error('Failed to reset page offset');
          p.page_offset = null;
          const pInList = (state.papers || []).find(x => x.id === p.id);
          if (pInList) pInList.page_offset = null;

          updateReaderLogicalPageDisplay(phys);
          pageSyncPopover.style.display = 'none';
          if (typeof syncLatestLibraryEpoch === 'function') syncLatestLibraryEpoch();
          showToast('서지정보 기본 쪽수로 복원', 'info');
        } catch (err) {
          console.warn('[Reset Logical Page Error]', err);
          showToast('쪽수 기본값 복원 실패', 'error');
        }
      });
    }

    // Dismiss popover on outside click
    document.addEventListener('click', (e) => {
      if (pageSyncPopover.style.display !== 'none' && !e.target.closest('#readerPageSyncPill')) {
        pageSyncPopover.style.display = 'none';
      }
    });
  }

  if (btnInsertPageTag) {
    btnInsertPageTag.addEventListener('click', () => {
      insertCurrentPageCitationTag(dom.readerNotesTextarea);
    });
  }

  // 4-3. Smart Citation Auto-Tagging Toggle (Default: ON unless explicitly disabled)
  const chkAutoTag = dom.chkAutoTagPdfCitations || document.getElementById('chkAutoTagPdfCitations');
  const btnAutoTag = document.getElementById('btnAutoTagPdfCitations');
  if (chkAutoTag) {
    const savedVal = localStorage.getItem('paperdana_autotag_pdf_citation');
    chkAutoTag.checked = (savedVal !== 'false');
    const syncAutoTagBtn = () => {
      if (!btnAutoTag) return;
      btnAutoTag.classList.toggle('active', chkAutoTag.checked);
      btnAutoTag.setAttribute('aria-pressed', chkAutoTag.checked ? 'true' : 'false');
    };
    syncAutoTagBtn();
    chkAutoTag.addEventListener('change', () => {
      localStorage.setItem('paperdana_autotag_pdf_citation', chkAutoTag.checked ? 'true' : 'false');
      syncAutoTagBtn();
    });
    if (btnAutoTag && !btnAutoTag.dataset.bound) {
      btnAutoTag.dataset.bound = 'true';
      btnAutoTag.addEventListener('click', () => {
        chkAutoTag.checked = !chkAutoTag.checked;
        localStorage.setItem('paperdana_autotag_pdf_citation', chkAutoTag.checked ? 'true' : 'false');
        syncAutoTagBtn();
      });
    }
  }

  // Helper for resilient text matching across whitespace & unicode differences
  function cleanTextForMatching(str) {
    if (!str) return '';
    return str
      .replace(/[\u00a0\u1680\u180e\u2000-\u200b\u202f\u205f\u3000\ufeff]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
  }

  // 5. Fullscreen button in FAB
  const btnFullscreen = dom.btnReaderFullscreen || document.getElementById('btnReaderFullscreen');
  if (btnFullscreen) {
    btnFullscreen.addEventListener('click', toggleReaderFullscreen);
  }

  // Bind top tab strip paper tab button once
  const btnPaperTab = document.getElementById('btnReaderTabPaper') || dom.btnReaderTabPaper;
  if (btnPaperTab && !btnPaperTab.dataset.bound) {
    btnPaperTab.dataset.bound = 'true';
    btnPaperTab.addEventListener('click', async () => {
      if (window.ReaderAnnotations && window.ReaderAnnotations.isOpen()) {
        window.ReaderAnnotations.close();
        if (readerNotesActiveTab === 'paper') return;
      }
      await switchReaderNotesTab('paper');
    });
  }

  // 7. Live Notes Auto-save (Debounce 800ms) & Ctrl+S / Ctrl+Enter / Ctrl+E / Paste Interception
  const notesTextarea = dom.readerNotesTextarea || document.getElementById('readerNotesTextarea');
  if (notesTextarea) {
    let memoTypingDebounceTimer = null;
    let isCurrentlyTyping = false;

    notesTextarea.addEventListener('input', () => {
      readerNotesDirty = true;
      if (typeof window.setNotesSavedStatus === 'function') {
        window.setNotesSavedStatus(dom.readerNotesSavedStatus, 'saving', '저장 중...');
      }
      if (readerNotesDebounceTimer) clearTimeout(readerNotesDebounceTimer);
      readerNotesDebounceTimer = setTimeout(() => {
        saveCurrentReaderActiveNotesImmediate();
      }, 800);

      // RFC-2026-ADDON-003: Memo typing state tracking (true on typing, false 1.5s after pause)
      if (!isCurrentlyTyping) {
        isCurrentlyTyping = true;
        try {
          window.dispatchEvent(new CustomEvent('paperdana:memo_typing_change', {
            detail: { isTyping: true }
          }));
        } catch (e) { }
      }
      if (memoTypingDebounceTimer) clearTimeout(memoTypingDebounceTimer);
      memoTypingDebounceTimer = setTimeout(() => {
        isCurrentlyTyping = false;
        try {
          window.dispatchEvent(new CustomEvent('paperdana:memo_typing_change', {
            detail: { isTyping: false }
          }));
        } catch (e) { }
      }, 1500);
    });

    notesTextarea.addEventListener('blur', () => {
      if (isCurrentlyTyping) {
        isCurrentlyTyping = false;
        if (memoTypingDebounceTimer) clearTimeout(memoTypingDebounceTimer);
        try {
          window.dispatchEvent(new CustomEvent('paperdana:memo_typing_change', {
            detail: { isTyping: false }
          }));
        } catch (e) { }
      }
    });

    // Helper: join PDF visual line wraps cleanly while preserving paragraph breaks and hyphens
    const joinPdfWrappedLines = (rawText) => {
      // 한국어 조사·어미 예외 부착 패턴 (1음절 조사는 단독 어절 끝일 때만, 2음절+ 조사·어미는 결합형 포함)
      const KO_PARTICLE_START_RE = /^(?:에서는|에서도|에서만|에서의|에서|에게서|에게도|에게로|에게|으로는|으로도|으로의|으로|부터|까지|처럼|만큼|보다|조차|마저|밖에|이나|이라도|에는|에도|에만|로는|로부터|와의|과의|과는|와는|라는|이라는|이라고|이다|였다고|였다|입니다|습니다|면서|으며|이고|이며|은|는|이|가|을|를|의|에|로|과|와|도|만)(?:$|[\s.,!?;:)\]}"'’”])/;
      const paragraphs = String(rawText || '').trim().split(/\r?\n[ \t]*\r?\n+/);
      return paragraphs
        .map((para) => {
          const rawLines = para.split(/\r?\n/);
          let acc = '';
          let prevHadTrailingSpace = false;
          for (const rawLine of rawLines) {
            const hasTrailingSpace = /[ \t]+$/.test(rawLine);
            const cur = rawLine.trim();
            if (!cur) continue;
            if (!acc) {
              acc = cur;
            } else if (/[A-Za-z]-$/.test(acc) && /^[a-z]/.test(cur)) {
              acc = acc.slice(0, -1) + cur;
            } else if (prevHadTrailingSpace) {
              acc += ' ' + cur;
            } else if (/^[.,!?;:)\]}"'’”]/.test(cur)) {
              acc += cur;
            } else if (/[가-힣0-9)]$/.test(acc) && KO_PARTICLE_START_RE.test(cur)) {
              acc += cur;
            } else if (/[一-龥ぁ-んァ-ヶ]$/.test(acc) && /^[一-龥ぁ-んァ-ヶ]/.test(cur)) {
              acc += cur;
            } else {
              acc += ' ' + cur;
            }
            prevHadTrailingSpace = hasTrailingSpace;
          }
          return acc;
        })
        .filter(Boolean);
    };

    // Helper: format > quote [logicalLabel](id#phys) for both edit-mode & preview-mode paste
    const buildPdfCitationPaste = (pastedText, copyInfo) => {
      const joinedParagraphs = joinPdfWrappedLines(pastedText);
      const quoteBlock = joinedParagraphs.map(p => `> ${p}`).join('\n>\n');
      const paperId = copyInfo.paperId || (currentReaderPaper ? currentReaderPaper.id : (state.selectedPaper ? state.selectedPaper.id : null));
      const pTarget = (paperId && Array.isArray(state.papers) ? state.papers.find(x => x.id === paperId) : null)
        || currentReaderPaper
        || state.selectedPaper;
      const logLabel = getLogicalPageLabel(pTarget, copyInfo.page);
      const citationTag = paperId ? ` [${logLabel}](${paperId}#${copyInfo.page})\n\n` : ` [${logLabel}]\n\n`;
      return { formattedText: quoteBlock + citationTag, logLabel };
    };

    // Paste event interception: Smart PDF Citation Tagging
    notesTextarea.addEventListener('paste', (e) => {
      const chk = dom.chkAutoTagPdfCitations || document.getElementById('chkAutoTagPdfCitations');
      const isAutoTagEnabled = chk ? chk.checked : (localStorage.getItem('paperdana_autotag_pdf_citation') !== 'false');
      if (!isAutoTagEnabled) return;

      const pastedText = (e.clipboardData || window.clipboardData).getData('text');
      if (!pastedText || !pastedText.trim()) return;

      // 1. Check tracked copy info
      let copyInfo = window._lastPdfCopyInfo;

      // 2. Fallback: inspect current selection in PDF.js iframe directly if copyInfo is missing
      if (!copyInfo || !copyInfo.text) {
        try {
          const cw = dom.pdfFrame && dom.pdfFrame.contentWindow;
          if (cw) {
            const sel = cw.getSelection ? cw.getSelection() : null;
            const selText = sel ? sel.toString().trim() : '';
            if (selText) {
              const anchor = sel ? (sel.anchorNode || sel.focusNode) : null;
              const pageEl = anchor ? (anchor.nodeType === 1 ? anchor : anchor.parentElement)?.closest('.page[data-page-number]') : null;
              const app = cw.PDFViewerApplication;
              let pNum = 1;
              if (pageEl && pageEl.dataset.pageNumber) {
                pNum = parseInt(pageEl.dataset.pageNumber, 10);
              } else if (app && app.pdfViewer) {
                pNum = app.pdfViewer.currentPageNumber || app.page || 1;
              }
              copyInfo = { text: selText, page: pNum, timestamp: Date.now() };
              window._lastPdfCopyInfo = copyInfo;
            }
          }
        } catch (err) { }
      }

      if (!copyInfo || !copyInfo.page || !copyInfo.text) return;

      // Verification: must be copied within recent 10 minutes
      const isRecent = (Date.now() - copyInfo.timestamp) < 10 * 60 * 1000;
      if (!isRecent) return;

      const normCopied = cleanTextForMatching(copyInfo.text);
      const normPasted = cleanTextForMatching(pastedText);

      // Robust matching: exact, inclusion, or prefix matching (first 12 chars)
      const isMatch = normCopied === normPasted ||
        normPasted.includes(normCopied) ||
        normCopied.includes(normPasted) ||
        (normCopied.length >= 8 && normPasted.startsWith(normCopied.slice(0, 12))) ||
        (normPasted.length >= 8 && normCopied.startsWith(normPasted.slice(0, 12)));

      if (isMatch) {
        e.preventDefault();

        const { formattedText, logLabel } = buildPdfCitationPaste(pastedText, copyInfo);

        const start = notesTextarea.selectionStart;
        const end = notesTextarea.selectionEnd;
        const val = notesTextarea.value;
        notesTextarea.value = val.substring(0, start) + formattedText + val.substring(end);
        const newPos = start + formattedText.length;
        notesTextarea.selectionStart = newPos;
        notesTextarea.selectionEnd = newPos;
        notesTextarea.focus();

        notesTextarea.dispatchEvent(new Event('input', { bubbles: true }));
        showToast(`인용 태그 ${logLabel} 부착 완료`, 'info', 1800);
      }
    });

    // Bonus: Paste (Ctrl+V) while Notes Pane is in Preview mode switches to Edit mode and appends
    document.addEventListener('paste', (e) => {
      if (!isPdfReaderActive() || !checkIsReaderNotesOpen()) return;
      if (readerNotesMode !== 'preview') return;
      if (window.PaperdanaCore && typeof window.PaperdanaCore.hasCapability === 'function' && !window.PaperdanaCore.hasCapability('edit_notes')) return;
      const activeEl = document.activeElement;
      if (activeEl && (activeEl.tagName === 'INPUT' || activeEl.tagName === 'TEXTAREA' || activeEl.isContentEditable)) return;

      const pastedText = (e.clipboardData || window.clipboardData)?.getData('text');
      if (!pastedText || !pastedText.trim()) return;

      e.preventDefault();
      setReaderNotesMode('edit', false);

      const curVal = notesTextarea.value || '';
      const prefix = (curVal.length > 0 && !curVal.endsWith('\n')) ? '\n\n' : '';
      notesTextarea.selectionStart = curVal.length;
      notesTextarea.selectionEnd = curVal.length;

      // Check if Smart PDF Citation Tagging applies
      const chk = dom.chkAutoTagPdfCitations || document.getElementById('chkAutoTagPdfCitations');
      const isAutoTagEnabled = chk ? chk.checked : (localStorage.getItem('paperdana_autotag_pdf_citation') !== 'false');
      let copyInfo = window._lastPdfCopyInfo;
      let insertedSmart = false;
      if (isAutoTagEnabled && copyInfo && copyInfo.page && copyInfo.text && (Date.now() - copyInfo.timestamp) < 10 * 60 * 1000) {
        const normCopied = cleanTextForMatching(copyInfo.text);
        const normPasted = cleanTextForMatching(pastedText);
        const isMatch = normCopied === normPasted ||
          normPasted.includes(normCopied) ||
          normCopied.includes(normPasted) ||
          (normCopied.length >= 8 && normPasted.startsWith(normCopied.slice(0, 12))) ||
          (normPasted.length >= 8 && normCopied.startsWith(normPasted.slice(0, 12)));
        if (isMatch) {
          const { formattedText: bodyQuote, logLabel } = buildPdfCitationPaste(pastedText, copyInfo);
          const formattedText = prefix + bodyQuote;
          notesTextarea.value = curVal + formattedText;
          notesTextarea.selectionStart = notesTextarea.value.length;
          notesTextarea.selectionEnd = notesTextarea.value.length;
          notesTextarea.focus();
          notesTextarea.dispatchEvent(new Event('input', { bubbles: true }));
          showToast(`인용 태그 ${logLabel} 부착 완료`, 'info', 1800);
          insertedSmart = true;
        }
      }
      if (!insertedSmart) {
        notesTextarea.value = curVal + prefix + pastedText;
        notesTextarea.selectionStart = notesTextarea.value.length;
        notesTextarea.selectionEnd = notesTextarea.value.length;
        notesTextarea.focus();
        notesTextarea.dispatchEvent(new Event('input', { bubbles: true }));
      }
    });

    notesTextarea.addEventListener('keydown', (e) => {
      const isCmdOrCtrl = e.ctrlKey || e.metaKey;
      const isM = e.key === 'm' || e.key === 'M' || e.code === 'KeyM';
      const isS = e.key === 's' || e.key === 'S' || e.code === 'KeyS';
      const isE = e.key === 'e' || e.key === 'E' || e.code === 'KeyE';
      const isEnter = e.key === 'Enter' || e.code === 'Enter';

      const isV = e.key === 'v' || e.key === 'V' || e.code === 'KeyV';
      if (isCmdOrCtrl && e.shiftKey && isV) {
        e.preventDefault();
        e.stopPropagation();
        insertCurrentPageCitationTag(notesTextarea);
        return;
      }

      const isC = e.key === 'c' || e.key === 'C' || e.code === 'KeyC';
      if (isCmdOrCtrl && e.shiftKey && isC) {
        e.preventDefault();
        e.stopPropagation();
        const isSwapped = localStorage.getItem('paperdana_swap_citation_shortcuts') === 'true';
        copySelectedPapersBiblio(isSwapped ? true : false);
        return;
      }
      if (isCmdOrCtrl && e.altKey && isC) {
        e.preventDefault();
        e.stopPropagation();
        const isSwapped = localStorage.getItem('paperdana_swap_citation_shortcuts') === 'true';
        copySelectedPapersBiblio(isSwapped ? false : true);
        return;
      }

      if (isCmdOrCtrl && isM) {
        e.preventDefault();
        e.stopPropagation();
        toggleReaderNotes();
        return;
      }
      if (isCmdOrCtrl && isE) {
        e.preventDefault();
        e.stopPropagation();
        toggleReaderNotesMode();
        return;
      }
      if (isCmdOrCtrl && isEnter) {
        e.preventDefault();
        e.stopPropagation();
        if (readerNotesDebounceTimer) clearTimeout(readerNotesDebounceTimer);
        saveCurrentReaderActiveNotesImmediate();
        setReaderNotesMode('preview', false);
        return;
      }
      if (isCmdOrCtrl && isS) {
        e.preventDefault();
        e.stopPropagation();
        if (readerNotesDebounceTimer) clearTimeout(readerNotesDebounceTimer);
        saveCurrentReaderActiveNotesImmediate();
        setReaderNotesMode('preview', false);
        return;
      }
    });
  }

  // 9. PDF.js Bridge Message Handler (event.source-isolated for Multi-PDF Pool)
  window.addEventListener('message', (event) => {
    if (event.origin !== window.location.origin) return;
    if (!event.data || typeof event.data !== 'object') return;
    const sourceEntry = findFrameEntryByWindow(event.source);
    if (!sourceEntry) return;
    const isActiveSource = isEntryActive(sourceEntry);

    if (event.data.type === 'paperdana:pdf_saving') {
      const savingPaperId = Number(event.data.paperId || (sourceEntry && sourceEntry.paperId));
      if (sourceEntry) {
        sourceEntry.isSavingAnnotations = true;
      }
      if (isActiveSource && typeof window.setNotesSavedStatus === 'function') {
        window.setNotesSavedStatus(dom.readerNotesSavedStatus, 'saving', 'PDF 저장 중...');
      }
      beginPdfSaveProgressToast(savingPaperId);
    } else if (event.data.type === 'paperdana:pdf_saved') {
      const paperId = Number(event.data.paperId || (sourceEntry && sourceEntry.paperId));
      const { file_size, file_hash, has_pdf_annotations } = event.data;
      if (sourceEntry) {
        sourceEntry.isDirtyAnnotations = false;
        sourceEntry.isSavingAnnotations = false;
        if (file_hash) sourceEntry.loadedFileHash = String(file_hash).toLowerCase();
        if (sourceEntry.paper) {
          if (file_size) sourceEntry.paper.file_size = file_size;
          if (file_hash) sourceEntry.paper.file_hash = file_hash;
          if (has_pdf_annotations !== undefined) sourceEntry.paper.has_pdf_annotations = has_pdf_annotations;
        }
      }
      if (currentReaderPaper && Number(currentReaderPaper.id) === paperId) {
        if (file_size) currentReaderPaper.file_size = file_size;
        if (file_hash) currentReaderPaper.file_hash = file_hash;
        if (has_pdf_annotations !== undefined) currentReaderPaper.has_pdf_annotations = has_pdf_annotations;
      }
      const pInList = (state.papers || []).find(p => Number(p.id) === paperId);
      if (pInList) {
        if (file_size) pInList.file_size = file_size;
        if (file_hash) pInList.file_hash = file_hash;
        if (has_pdf_annotations !== undefined) pInList.has_pdf_annotations = has_pdf_annotations;
      }
      // 상세 뷰가 같은 논문을 열고 있으면 '파일 내 주석' 행만 즉시 갱신한다.
      // (0 도 유효한 값이므로 truthy 검사가 아니라 undefined 검사여야 한다.
      //  주석을 모두 지우고 저장한 경우 0 으로 되돌아가는 것이 핵심이다.)
      if (has_pdf_annotations !== undefined) {
        if (state.selectedPaper && Number(state.selectedPaper.id) === paperId) {
          state.selectedPaper.has_pdf_annotations = has_pdf_annotations;
        }
        if (state.selectedPaper && Number(state.selectedPaper.id) === paperId && typeof renderDetailFileAnnotations === 'function') {
          renderDetailFileAnnotations(state.selectedPaper);
        }
      }
      if (window.ReaderAnnotations && isActiveSource) window.ReaderAnnotations.reload(paperId);
      if (window.FulltextInspector) window.FulltextInspector.invalidateDetail(paperId);
      finishPdfSaveProgressToast(paperId, 'PDF 주석 저장 완료', 'success');
      if (isActiveSource && typeof window.setNotesSavedStatus === 'function') {
        window.setNotesSavedStatus(dom.readerNotesSavedStatus, 'saved', 'PDF 저장됨');
      }
      if (window.WorkspaceTabs && typeof window.WorkspaceTabs.renderTabBar === 'function') {
        window.WorkspaceTabs.renderTabBar();
      }
      // RFC-2026-ADDON-003: Notify add-on listeners on PDF save
      try {
        window.dispatchEvent(new CustomEvent('paperdana:reader_save', {
          detail: {
            target: 'pdf',
            paper: {
              id: paperId,
              title: (sourceEntry && sourceEntry.paper && sourceEntry.paper.title) || (pInList && pInList.title) || ''
            }
          }
        }));
      } catch (e) { }
      if (sourceEntry && sourceEntry.pendingCloseTabId) {
        const closeTabId = sourceEntry.pendingCloseTabId;
        sourceEntry.pendingCloseTabId = null;
        if (window.WorkspaceTabs && typeof window.WorkspaceTabs.forceCloseReaderTab === 'function') {
          window.WorkspaceTabs.forceCloseReaderTab(closeTabId);
        }
      } else if (pendingCloseReaderAfterSave && isActiveSource) {
        pendingCloseReaderAfterSave = false;
        closeReaderModal();
      }
    } else if (event.data.type === 'paperdana:pdf_conflict') {
      if (sourceEntry) {
        sourceEntry.pendingCloseTabId = null;
        sourceEntry.isSavingAnnotations = false;
      }
      pendingCloseReaderAfterSave = false;
      const targetPaperId = Number(event.data.paperId || (sourceEntry && sourceEntry.paperId));
      clearPdfSaveProgressToast(targetPaperId, true);
      const { base_hash, current_file_hash } = event.data;
      const targetEntry = sourceEntry;
      const targetPaper = (targetEntry && targetEntry.paper)
        || (state.papers || []).find(p => Number(p.id) === targetPaperId)
        || currentReaderPaper;
      if (typeof window.openPdfConflictModal === 'function') {
        window.openPdfConflictModal({
          paperId: targetPaperId,
          baseHash: base_hash,
          serverHash: current_file_hash,
          onForce: () => {
            try {
              const targetWin = (targetEntry && targetEntry.iframe && targetEntry.iframe.contentWindow)
                || (dom.pdfFrame && dom.pdfFrame.contentWindow);
              if (targetWin) {
                targetWin.postMessage({
                  type: 'paperdana:force_save_pdf'
                }, window.location.origin);
              }
            } catch (err) {
              console.warn('[PDF Force Save PostMessage Error]', err);
            }
          },
          onReload: () => {
            const curPage = (targetEntry && targetEntry.lastPage) || (targetPaper && targetPaper.last_read_page) || 1;
            const stillActive = targetEntry ? isEntryActive(targetEntry) : (currentReaderPaper && Number(currentReaderPaper.id) === targetPaperId);
            evictReaderFrame(targetPaperId);
            if (stillActive && targetPaper) {
              openReaderModal(targetPaper, curPage, { forceReload: true, fromTabRestore: true });
            }
          }
        });
      }
    } else if (event.data.type === 'paperdana:pdf_save_error') {
      const errPaperId = Number(event.data.paperId || (sourceEntry && sourceEntry.paperId));
      if (sourceEntry) {
        sourceEntry.pendingCloseTabId = null;
        sourceEntry.isSavingAnnotations = false;
      }
      pendingCloseReaderAfterSave = false;
      finishPdfSaveProgressToast(errPaperId, 'PDF 저장 실패', 'error');
      if (isActiveSource && typeof window.setNotesSavedStatus === 'function') {
        window.setNotesSavedStatus(dom.readerNotesSavedStatus, 'error', 'PDF 저장 실패');
      }
    } else if (event.data.type === 'paperdana:pdf_copied') {
      const { text, page, timestamp } = event.data;
      if (text) {
        const pid = Number(event.data.paperId) || (sourceEntry && sourceEntry.paperId) || (currentReaderPaper && currentReaderPaper.id) || (state.selectedPaper && state.selectedPaper.id) || null;
        const copyInfo = {
          text: text,
          page: page || 1,
          paperId: pid,
          timestamp: timestamp || Date.now()
        };
        if (sourceEntry) sourceEntry.lastPdfCopyInfo = copyInfo;
        if (!sourceEntry || isActiveSource) {
          window._lastPdfCopyInfo = copyInfo;
        }
      }
    } else if (event.data.type === 'paperdana:pdf_text_select') {
      if (!isActiveSource) return;
      const text = typeof event.data.text === 'string' ? event.data.text : '';
      const rawRect = event.data.rect && typeof event.data.rect === 'object' ? event.data.rect : null;
      let absRect = null;
      if (rawRect) {
        const frameEl = (sourceEntry && sourceEntry.iframe) || getActivePdfFrame();
        const frameRect = frameEl ? frameEl.getBoundingClientRect() : { left: 0, top: 0 };
        const round1 = (n) => Math.round(n * 10) / 10;
        absRect = {
          left: round1(frameRect.left + Number(rawRect.left || 0)),
          top: round1(frameRect.top + Number(rawRect.top || 0)),
          right: round1(frameRect.left + Number(rawRect.right || 0)),
          bottom: round1(frameRect.top + Number(rawRect.bottom || 0)),
          width: round1(Number(rawRect.width || 0)),
          height: round1(Number(rawRect.height || 0)),
        };
      }
      window.dispatchEvent(new CustomEvent('paperdana:reader_text_select', {
        detail: {
          text,
          rect: absRect,
          page: Number(event.data.page) || getCurrentReaderPhysicalPage() || 1,
          paper: currentReaderPaper ? Object.assign({}, currentReaderPaper) : null,
        }
      }));
    } else if (event.data.type === 'paperdana:page_changed') {
      const paperId = Number(event.data.paperId || (sourceEntry && sourceEntry.paperId));
      const { page } = event.data;
      if (paperId && page) {
        if (sourceEntry) {
          sourceEntry.lastPage = page;
          if (sourceEntry.paper) sourceEntry.paper.last_read_page = page;
        }
        if (currentReaderPaper && Number(currentReaderPaper.id) === paperId) {
          currentReaderPaper.last_read_page = page;
        }
        const pInList = (state.papers || []).find(p => Number(p.id) === paperId);
        if (pInList) {
          pInList.last_read_page = page;
          pInList.last_read_at = new Date().toISOString();
          if (typeof updateCardAttachmentInGrid === 'function') {
            updateCardAttachmentInGrid(paperId, pInList);
          }
        }
        _savePaperReadingProgress(paperId, page);
        if (isActiveSource) {
          updateReaderLogicalPageDisplay(page);
          try {
            const total = getCurrentReaderTotalPages();
            window.dispatchEvent(new CustomEvent('paperdana:reader_page_change', {
              detail: { page: page, total, paper: currentReaderPaper }
            }));
          } catch (e) { }
        }
      }
    } else if (event.data.type === 'paperdana:toggle_sidebar') {
      if (event.data.hiddenMode) {
        if (event.data.side === 'left' && typeof window.toggleLeftSidebarHiddenShortcut === 'function') {
          window.toggleLeftSidebarHiddenShortcut();
        } else if (event.data.side === 'right' && typeof window.toggleRightSidebarHiddenShortcut === 'function') {
          window.toggleRightSidebarHiddenShortcut();
        }
      } else {
        if (event.data.side === 'left' && typeof window.toggleLeftSidebarShortcut === 'function') {
          window.toggleLeftSidebarShortcut();
        } else if (event.data.side === 'right' && typeof window.toggleRightSidebarShortcut === 'function') {
          window.toggleRightSidebarShortcut();
        }
      }
    } else if (event.data.type === 'paperdana:alt_wheel_tab') {
      if (window.WorkspaceTabs && typeof window.WorkspaceTabs.handleAltWheel === 'function') {
        window.WorkspaceTabs.handleAltWheel(event.data.deltaY, event.data.deltaMode || 0);
      }
    } else if (event.data.type === 'paperdana:toggle_reader_notes') {
      toggleReaderNotes();
    } else if (event.data.type === 'paperdana:request_close_tab') {
      const pid = Number(event.data.paperId || (sourceEntry && sourceEntry.paperId));
      if (window.WorkspaceTabs && typeof window.WorkspaceTabs.closeTab === 'function') {
        const targetTab = (pid > 0 && typeof window.WorkspaceTabs.findReaderTabByPaperId === 'function')
          ? window.WorkspaceTabs.findReaderTabByPaperId(pid)
          : (typeof window.WorkspaceTabs.getActiveTab === 'function' ? window.WorkspaceTabs.getActiveTab() : null);
        if (targetTab) {
          window.WorkspaceTabs.closeTab(targetTab.id);
        }
      } else {
        requestCloseReaderModal();
      }
    }
  });
}

