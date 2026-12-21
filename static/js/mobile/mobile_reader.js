/**
 * Paperdana Mobile WebApp — Full-Screen PDF.js Reader Controller
 * Includes: Toolbar Toggle, Real-time Reading Progress Sync, Unsaved Guard & Conflict Recovery
 */
(function (global) {
  'use strict';

  const M = global.MobileApp;
  const Core = M.Core || global.PaperdanaCore || {};
  const {
    state,
    el,
    iconHtml,
    refreshIcons,
    buildPdfJsViewerUrl,
    pushOverlayHistoryState,
    popOverlayHistoryIfNeeded,
  } = M;

  let currentReaderPaper = null;
  let pendingCloseReaderAfterSave = false;
  let isMobileToolbarOpen = false;
  let pageSyncTimer = null;
  let pendingAnnotFocus = null;
  let iframeLoadBound = false;
  let pdfSaveProgressTimer = null;
  let pdfSaveProgressToast = null;

  function clearMobilePdfSaveProgress(dismissToast = true) {
    if (pdfSaveProgressTimer) {
      clearTimeout(pdfSaveProgressTimer);
      pdfSaveProgressTimer = null;
    }
    const toast = pdfSaveProgressToast;
    pdfSaveProgressToast = null;
    if (dismissToast && toast && typeof toast.dismiss === 'function') {
      toast.dismiss();
    }
    return toast;
  }

  function beginMobilePdfSaveProgress() {
    clearMobilePdfSaveProgress(true);
    pdfSaveProgressTimer = setTimeout(() => {
      pdfSaveProgressTimer = null;
      if (typeof M.createMobileProgressToast === 'function') {
        const pt = M.createMobileProgressToast('PDF 주석 저장 중...');
        pt.update('PDF 주석 저장 중...', 'indeterminate');
        pdfSaveProgressToast = pt;
      } else {
        pdfSaveProgressToast = M.showMobileToast('PDF 주석 저장 중...', 'info', 0);
      }
    }, 350);
  }

  function finishMobilePdfSaveProgress(finalMessage, type = 'success') {
    const activeToast = clearMobilePdfSaveProgress(false);
    if (activeToast && typeof activeToast.complete === 'function') {
      activeToast.complete(finalMessage, type);
    } else {
      M.showMobileToast(finalMessage, type);
    }
  }

  function applyPendingAnnotFocus() {
    if (!pendingAnnotFocus) return;
    const target = pendingAnnotFocus;
    pendingAnnotFocus = null;
    if (!Array.isArray(target.rect) || target.rect.length !== 4) return;
    let attempts = 0;
    const maxAttempts = 15;
    const tryFocus = () => {
      try {
        if (!el.pdfViewerModal || el.pdfViewerModal.classList.contains('closed')) return;
        const win = getReaderFrameWindow();
        const app = win && win.PDFViewerApplication;
        const ready = Boolean(
          win &&
          typeof win.paperdanaFocusAnnotRect === 'function' &&
          app && app.pdfViewer && app.pdfViewer.pagesCount > 0
        );
        if (ready) {
          win.paperdanaFocusAnnotRect(target.page, target.rect);
          return;
        }
      } catch (_) {}
      attempts += 1;
      if (attempts < maxAttempts) {
        setTimeout(tryFocus, 140);
      }
    };
    setTimeout(tryFocus, 140);
  }

  function ensureReaderIframeLoadListener() {
    if (iframeLoadBound || !el.pdfViewerIframe) return;
    iframeLoadBound = true;
    el.pdfViewerIframe.addEventListener('load', () => {
      if (el.pdfViewerModal && !el.pdfViewerModal.classList.contains('closed')) {
        applyPendingAnnotFocus();
      }
    });
  }

  function getReaderFrameWindow() {
    try {
      return el.pdfViewerIframe ? el.pdfViewerIframe.contentWindow : null;
    } catch (_) {
      return null;
    }
  }

  function isReaderPdfSaving() {
    try {
      const win = getReaderFrameWindow();
      return !!(win && win.paperdanaIsSavingPdf);
    } catch (_) {
      return false;
    }
  }

  function hasUnsavedReaderAnnotations() {
    try {
      const win = getReaderFrameWindow();
      if (!win) return false;
      if (typeof win.paperdanaHasUnsavedAnnotations === 'function') {
        return !!win.paperdanaHasUnsavedAnnotations();
      }
      const app = win.PDFViewerApplication;
      return !!(app && app._annotationStorageModified);
    } catch (_) {
      return false;
    }
  }

  function syncToolbarButtonUI() {
    if (!el.btnTogglePdfToolbar) return;
    el.btnTogglePdfToolbar.classList.toggle('active', isMobileToolbarOpen);
    el.btnTogglePdfToolbar.setAttribute('aria-pressed', isMobileToolbarOpen ? 'true' : 'false');
    el.btnTogglePdfToolbar.setAttribute('aria-label', isMobileToolbarOpen ? '도구 바 접기' : '도구 바 펼치기');
    el.btnTogglePdfToolbar.innerHTML = isMobileToolbarOpen
      ? iconHtml('square-chevron-up', 'width="18" height="18"')
      : iconHtml('square-chevron-down', 'width="18" height="18"');
    if (typeof refreshIcons === 'function') {
      refreshIcons(el.btnTogglePdfToolbar);
    }
  }

  function toggleMobilePdfToolbar(explicitOpen) {
    const next = typeof explicitOpen === 'boolean' ? explicitOpen : !isMobileToolbarOpen;
    isMobileToolbarOpen = next;
    syncToolbarButtonUI();
    try {
      const win = getReaderFrameWindow();
      if (win) {
        win.postMessage({ type: 'paperdana:toggle_toolbar', open: next }, global.location.origin);
      }
    } catch (_) {}
  }

  function openMobileReaderUnsavedModal() {
    if (!el.mobileReaderUnsavedModal) return;
    el.mobileReaderUnsavedModal.classList.remove('closed');
    el.mobileReaderUnsavedModal.setAttribute('aria-hidden', 'false');
    if (M.refreshIcons) M.refreshIcons(el.mobileReaderUnsavedModal);
  }

  function hideMobileReaderUnsavedModal() {
    if (!el.mobileReaderUnsavedModal) return;
    el.mobileReaderUnsavedModal.classList.add('closed');
    el.mobileReaderUnsavedModal.setAttribute('aria-hidden', 'true');
  }

  function openMobileReaderConflictModal() {
    if (!el.mobileReaderConflictModal) return;
    el.mobileReaderConflictModal.classList.remove('closed');
    el.mobileReaderConflictModal.setAttribute('aria-hidden', 'false');
    if (M.refreshIcons) M.refreshIcons(el.mobileReaderConflictModal);
  }

  function hideMobileReaderConflictModal() {
    if (!el.mobileReaderConflictModal) return;
    el.mobileReaderConflictModal.classList.add('closed');
    el.mobileReaderConflictModal.setAttribute('aria-hidden', 'true');
  }

  function getCurrentReaderPageNumber() {
    try {
      const win = getReaderFrameWindow();
      const app = win && win.PDFViewerApplication;
      const curPage = app && (app.page || (app.pdfViewer && app.pdfViewer.currentPageNumber));
      return (curPage && Number(curPage) > 0) ? Number(curPage) : undefined;
    } catch (_) {
      return undefined;
    }
  }

  function renderMobilePdfHeaderTitle(targetPaper, fallbackTitle) {
    if (!el.pdfViewerTitle) return;
    const paperTitle = (targetPaper && targetPaper.title && String(targetPaper.title).trim()) || '';
    const fallback = (fallbackTitle && String(fallbackTitle).trim()) || '';
    const paperFile = (targetPaper && targetPaper.filename && String(targetPaper.filename).trim()) || '';
    const displayTitle = paperTitle || fallback || paperFile || 'PDF 열람';

    const rawAuthor = (targetPaper && typeof targetPaper.authors === 'string') ? targetPaper.authors.trim() : '';
    const authorUnknown = !rawAuthor || /^(unknown|저자 미상|\(저자 미상\))$/i.test(rawAuthor);
    const rawYear = (targetPaper && targetPaper.year !== null && targetPaper.year !== undefined)
      ? String(targetPaper.year).trim()
      : '';
    const yearUnknown = !rawYear || /^(unknown|미상|연도 미상|\(연도 미상\))$/i.test(rawYear);

    const metaParts = [];
    if (!authorUnknown) metaParts.push(rawAuthor);
    if (!yearUnknown) metaParts.push(rawYear);
    const metaSuffix = metaParts.length > 0 ? `(${metaParts.join(' · ')})` : '';

    el.pdfViewerTitle.textContent = '';
    const titleSpan = document.createElement('span');
    titleSpan.className = 'pdf-viewer-title-text';
    titleSpan.textContent = displayTitle;
    el.pdfViewerTitle.appendChild(titleSpan);

    if (metaSuffix) {
      const metaSpan = document.createElement('span');
      metaSpan.className = 'pdf-viewer-title-meta';
      metaSpan.textContent = metaSuffix;
      el.pdfViewerTitle.appendChild(metaSpan);
    }
  }

  function openPdfViewer(paperId, titleOrFallback, opts = {}) {
    const targetPaper = M.findMobilePaper(paperId);
    if (targetPaper && targetPaper.is_missing) {
      M.showMobileToast('원본 PDF 파일이 누락되어 열 수 없습니다.', 'warning');
      return;
    }

    const wasClosed = el.pdfViewerModal.classList.contains('closed');
    const now = Date.now();
    const pdfUrl = `/api/papers/${paperId}/view`;
    currentReaderPaper = targetPaper ? { ...targetPaper } : { id: Number(paperId) };
    pendingCloseReaderAfterSave = false;
    isMobileToolbarOpen = false;
    syncToolbarButtonUI();
    hideMobileReaderUnsavedModal();
    hideMobileReaderConflictModal();

    const baseHash = opts.baseHash !== undefined
      ? opts.baseHash
      : (targetPaper ? targetPaper.file_hash : '');
    const canPersistServerProgress = (typeof Core.hasCapability === 'function')
      ? Core.hasCapability('edit_notes')
      : true;
    let savedReadPage = targetPaper && targetPaper.last_read_page ? Number(targetPaper.last_read_page) : 0;
    if (!canPersistServerProgress && targetPaper && typeof Core.getLocalViewerProgress === 'function') {
      const localEntry = Core.getLocalViewerProgress(targetPaper.id);
      const localPage = (localEntry && typeof localEntry === 'object')
        ? Number(localEntry.page)
        : Number(localEntry);
      if (Number.isFinite(localPage) && localPage > 0) {
        savedReadPage = localPage;
      }
    }
    const effectivePage = (opts.page && Number(opts.page) > 0)
      ? Number(opts.page)
      : (savedReadPage > 1 ? savedReadPage : undefined);

    const viewerUrl = buildPdfJsViewerUrl(pdfUrl, {
      cacheBust: now,
      embed: 'mobile',
      baseHash: baseHash,
      page: effectivePage,
      search: opts.search,
      readonly: Boolean(state && state.isReadOnly)
    });

    renderMobilePdfHeaderTitle(targetPaper, titleOrFallback);
    ensureReaderIframeLoadListener();
    pendingAnnotFocus = (Array.isArray(opts.rect) && opts.rect.length === 4)
      ? { page: effectivePage || 1, rect: opts.rect }
      : null;
    el.pdfViewerIframe.src = viewerUrl;
    el.pdfViewerModal.classList.remove('closed');
    el.pdfViewerModal.setAttribute('aria-hidden', 'false');
    if (wasClosed) {
      pushOverlayHistoryState('pdf');
    }
  }

  function persistReadingProgress(paperId, pageNum) {
    const pid = Number(paperId);
    const pg = Number(pageNum);
    if (!pid || !pg || pg < 1) return;
    const isCurrent = Boolean(currentReaderPaper && Number(currentReaderPaper.id) === pid);
    const existingPaper = isCurrent ? currentReaderPaper : M.findMobilePaper(pid);
    const prevPage = existingPaper ? (Number(existingPaper.last_read_page) || 0) : 0;
    const hasReadHistory = Boolean(
      (existingPaper && existingPaper.last_read_at && String(existingPaper.last_read_at).trim())
      || prevPage > 1
    );
    // 처음 연 글을 1쪽에서 바로 닫으면 최근 읽음에 등록하지 않는다 (최소 2쪽 이상 이동 시 기록)
    if (pg <= 1 && !hasReadHistory) return;
    if (isCurrent) {
      if (prevPage === pg && hasReadHistory) return;
      currentReaderPaper.last_read_page = pg;
      currentReaderPaper.last_read_at = new Date().toISOString();
    }
    const optimisticTs = new Date().toISOString();
    M.syncPaperAcrossState({ id: pid, last_read_page: pg, last_read_at: optimisticTs });
    if (typeof M.updateMobilePaperItemInDom === 'function') {
      M.updateMobilePaperItemInDom(pid);
    }
    if (typeof Core.hasCapability === 'function' && !Core.hasCapability('edit_notes')) {
      if (typeof Core.setLocalViewerProgress === 'function') {
        Core.setLocalViewerProgress(pid, pg);
      }
      return;
    }
    fetch(`/api/papers/${pid}/reading-progress`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ page: pg })
    })
      .then(res => (res.ok ? res.json() : null))
      .then(data => {
        if (data && data.last_read_at) {
          M.syncPaperAcrossState({ id: pid, last_read_page: data.last_read_page || pg, last_read_at: data.last_read_at });
        }
      })
      .catch(() => {});
  }

  function syncReadingProgressOnClose() {
    if (pageSyncTimer) {
      clearTimeout(pageSyncTimer);
      pageSyncTimer = null;
    }
    if (!currentReaderPaper || !currentReaderPaper.id) return;
    const curPage = getCurrentReaderPageNumber();
    if (curPage) {
      persistReadingProgress(currentReaderPaper.id, curPage);
    }
  }

  function forceClosePdfViewer(opts = {}) {
    const wasOpen = !el.pdfViewerModal.classList.contains('closed');
    clearMobilePdfSaveProgress(true);
    hideMobileReaderUnsavedModal();
    hideMobileReaderConflictModal();
    pendingCloseReaderAfterSave = false;
    isMobileToolbarOpen = false;
    syncToolbarButtonUI();
    if (wasOpen) {
      syncReadingProgressOnClose();
    }
    el.pdfViewerModal.classList.add('closed');
    el.pdfViewerModal.setAttribute('aria-hidden', 'true');
    el.pdfViewerIframe.src = 'about:blank';
    currentReaderPaper = null;
    if (wasOpen) {
      popOverlayHistoryIfNeeded('pdf', { skipHistory: Boolean(opts.skipHistory) });
    }
  }

  function closePdfViewer(opts = {}) {
    if (!el.pdfViewerModal || el.pdfViewerModal.classList.contains('closed')) return;

    if (isReaderPdfSaving()) {
      pendingCloseReaderAfterSave = true;
      if (opts.skipHistory) {
        pushOverlayHistoryState('pdf', { force: true });
      }
      M.showMobileToast('PDF 주석 저장 중입니다. 완료 시 자동으로 닫힙니다.', 'info');
      return;
    }

    if (hasUnsavedReaderAnnotations()) {
      if (opts.skipHistory) {
        pushOverlayHistoryState('pdf', { force: true });
      }
      openMobileReaderUnsavedModal();
      return;
    }

    forceClosePdfViewer(opts);
  }

  function saveAndCloseMobileReader() {
    pendingCloseReaderAfterSave = true;
    hideMobileReaderUnsavedModal();
    try {
      const win = getReaderFrameWindow();
      const app = win && win.PDFViewerApplication;
      if (app && typeof app.downloadOrSave === 'function') {
        app.downloadOrSave();
        return;
      }
      if (win) {
        win.postMessage({ type: 'paperdana:force_save_pdf' }, global.location.origin);
        return;
      }
    } catch (_) {}
    pendingCloseReaderAfterSave = false;
    M.showMobileToast('PDF 저장을 시작할 수 없습니다.', 'error');
  }

  function discardAndCloseMobileReader() {
    try {
      const win = getReaderFrameWindow();
      if (win && typeof win.paperdanaResetUnsavedAnnotations === 'function') {
        win.paperdanaResetUnsavedAnnotations();
      }
    } catch (_) {}
    forceClosePdfViewer();
  }

  async function reloadMobileReaderAfterConflict() {
    hideMobileReaderConflictModal();
    if (!currentReaderPaper || !currentReaderPaper.id) return;
    const pid = currentReaderPaper.id;
    const curPage = getCurrentReaderPageNumber();
    const titleOrFallback = currentReaderPaper.title || currentReaderPaper.filename || 'PDF 열람';
    let freshHash = currentReaderPaper.file_hash || '';
    try {
      const res = await fetch(`/api/papers/${pid}`);
      if (res.ok) {
        const fresh = await res.json();
        M.syncPaperAcrossState(fresh);
        freshHash = fresh.file_hash || freshHash;
      }
    } catch (_) {}
    openPdfViewer(pid, titleOrFallback, { page: curPage, baseHash: freshHash });
    M.showMobileToast('최신본을 다시 열었습니다.', 'info');
  }

  function overwriteMobileReaderAfterConflict() {
    hideMobileReaderConflictModal();
    try {
      const win = getReaderFrameWindow();
      if (win) {
        win.postMessage({ type: 'paperdana:force_save_pdf' }, global.location.origin);
        return;
      }
    } catch (_) {}
    M.showMobileToast('덮어쓰기 요청을 전달하지 못했습니다.', 'error');
  }

  function handlePdfViewerMessage(event) {
    if (event.origin !== global.location.origin) return;
    const data = event.data;
    if (!data || typeof data !== 'object') return;

    if (data.type === 'paperdana:page_changed') {
      const pid = data.paperId || (currentReaderPaper && currentReaderPaper.id);
      const pg = parseInt(data.page, 10);
      if (pid && pg > 0) {
        if (pageSyncTimer) clearTimeout(pageSyncTimer);
        pageSyncTimer = setTimeout(() => {
          persistReadingProgress(pid, pg);
        }, 800);
      }
      return;
    }

    if (data.type === 'paperdana:pdf_saving') {
      beginMobilePdfSaveProgress();
      return;
    }

    if (data.type === 'paperdana:pdf_saved') {
      const { paperId, file_size, file_hash, has_pdf_annotations } = data;
      const patch = {
        id: paperId,
        ...(file_size ? { file_size } : {}),
        ...(file_hash ? { file_hash } : {}),
        ...(has_pdf_annotations !== undefined ? { has_pdf_annotations } : {}),
      };
      M.syncPaperAcrossState(patch);
      if (currentReaderPaper && Number(currentReaderPaper.id) === Number(paperId) && file_hash) {
        currentReaderPaper.file_hash = file_hash;
      }
      if (typeof M.refreshMobileDetailViewIfOpen === 'function') {
        M.refreshMobileDetailViewIfOpen(paperId, { forceAnnotations: true });
      }
      finishMobilePdfSaveProgress('PDF 주석이 원본 파일에 저장되었습니다.', 'success');
      if (pendingCloseReaderAfterSave) {
        pendingCloseReaderAfterSave = false;
        forceClosePdfViewer();
      }
    } else if (data.type === 'paperdana:pdf_save_error') {
      pendingCloseReaderAfterSave = false;
      finishMobilePdfSaveProgress(data.error || 'PDF 저장에 실패했습니다.', 'error');
    } else if (data.type === 'paperdana:pdf_conflict') {
      clearMobilePdfSaveProgress(true);
      pendingCloseReaderAfterSave = false;
      openMobileReaderConflictModal();
    }
  }

  Object.assign(M, {
    openPdfViewer,
    closePdfViewer,
    forceClosePdfViewer,
    toggleMobilePdfToolbar,
    hasUnsavedReaderAnnotations,
    isReaderPdfSaving,
    openMobileReaderUnsavedModal,
    hideMobileReaderUnsavedModal,
    openMobileReaderConflictModal,
    hideMobileReaderConflictModal,
    reloadMobileReaderAfterConflict,
    overwriteMobileReaderAfterConflict,
    saveAndCloseMobileReader,
    discardAndCloseMobileReader,
    handlePdfViewerMessage,
  });
})(window);
