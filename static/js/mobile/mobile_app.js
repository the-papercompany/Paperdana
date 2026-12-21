/**
 * Paperdana Mobile WebApp — Entrypoint, DOM Cache, 5-Tab Navigation, Auth Modal & Event Bindings
 */
(function (global) {
  'use strict';

  const M = global.MobileApp;
  const {
    Core,
    state,
    el,
    historyCtrl,
    escapeHtml,
    iconHtml,
    refreshIcons,
    applyTheme,
    applyTexture,
    showMobileToast,
    pushOverlayHistoryState,
    popOverlayHistoryIfNeeded,
  } = M;

  M.deferredInstallPrompt = null;

  function cacheDom() {
    el.header = document.getElementById('mobileHeader');
    el.btnLogoHome = document.getElementById('btnLogoHome');
    el.btnHeaderVault = document.getElementById('btnHeaderVault');
    el.headerVaultName = document.getElementById('headerVaultName');
    el.btnOpenUpload = document.getElementById('btnOpenUpload');
    el.btnToggleViewMode = document.getElementById('btnToggleViewMode');
    el.btnOpenSort = document.getElementById('btnOpenSort');
    el.searchActiveDot = document.getElementById('searchActiveDot');

    el.pullRefreshIndicator = document.getElementById('pullRefreshIndicator');
    el.pullRefreshLabel = document.getElementById('pullRefreshLabel');

    el.feedContainer = document.getElementById('mobileFeedContainer');
    el.mobileReadonlyBanner = document.getElementById('mobileReadonlyBanner');
    el.shelfScopeBar = document.getElementById('shelfScopeBar');
    el.activeCollectionChipWrap = document.getElementById('activeCollectionChipWrap');
    el.activeCollectionChipIcon = document.getElementById('activeCollectionChipIcon');
    el.activeCollectionChipName = document.getElementById('activeCollectionChipName');
    el.btnClearActiveCollection = document.getElementById('btnClearActiveCollection');
    el.shelfScopeChips = document.getElementById('shelfScopeChips');
    el.shelfScopeCount = document.getElementById('shelfScopeCount');
    el.feedStatusBanner = document.getElementById('feedStatusBanner');
    el.feedStatusTitle = document.getElementById('feedStatusTitle');
    el.feedStatusCount = document.getElementById('feedStatusCount');
    el.paperFeed = document.getElementById('paperFeed');
    el.feedSentinel = document.getElementById('feedSentinel');
    el.feedLoadingSpinner = document.getElementById('feedLoadingSpinner');
    el.emptyFeedView = document.getElementById('emptyFeedView');
    el.emptyFeedText = document.getElementById('emptyFeedText');

    el.mobileSearchView = document.getElementById('mobileSearchView');
    el.mobileSearchCollectionBanner = document.getElementById('mobileSearchCollectionBanner');
    el.mobileSearchCollectionIcon = document.getElementById('mobileSearchCollectionIcon');
    el.mobileSearchCollectionText = document.getElementById('mobileSearchCollectionText');
    el.btnClearSearchCollection = document.getElementById('btnClearSearchCollection');
    el.mobileSearchInput = document.getElementById('mobileSearchInput');
    el.btnClearSearchInput = document.getElementById('btnClearSearchInput');
    el.mobileSearchScopeSeg = document.getElementById('mobileSearchScopeSeg');
    el.btnResetAllFilters = document.getElementById('btnResetAllFilters');
    el.searchPrefixBar = document.getElementById('searchPrefixBar');
    el.markerChipBar = document.getElementById('markerChipBar');
    el.mobileFilterModeToggle = document.getElementById('mobileFilterModeToggle');
    el.mobileRecentSearches = document.getElementById('mobileRecentSearches');
    el.mobileSearchStatusRow = document.getElementById('mobileSearchStatusRow');
    el.mobileSearchStatusTitle = document.getElementById('mobileSearchStatusTitle');
    el.mobileSearchStatusCount = document.getElementById('mobileSearchStatusCount');
    el.mobileSearchLoading = document.getElementById('mobileSearchLoading');
    el.mobileSearchResults = document.getElementById('mobileSearchResults');
    el.mobileSearchEmpty = document.getElementById('mobileSearchEmpty');

    el.mobileSettingsView = document.getElementById('mobileSettingsView');
    el.mobileSettingsTabs = document.getElementById('mobileSettingsTabs');
    el.mobileSettingsContent = document.getElementById('mobileSettingsContent');

    el.bottomNav = document.getElementById('bottomNav');
    el.navBtns = el.bottomNav.querySelectorAll('.nav-btn');

    el.paperDetailViewMobile = document.getElementById('paperDetailViewMobile');
    el.btnBackFromMobileDetail = document.getElementById('btnBackFromMobileDetail');
    el.btnMobileDetailReadPdf = document.getElementById('btnMobileDetailReadPdf');
    el.btnMobileDetailEditMeta = document.getElementById('btnMobileDetailEditMeta');
    el.btnMobileDetailMore = document.getElementById('btnMobileDetailMore');
    el.mobileDetailBody = document.getElementById('mobileDetailBody');

    el.mobileEditMetaView = document.getElementById('mobileEditMetaView');
    el.btnBackFromMobileEditMeta = document.getElementById('btnBackFromMobileEditMeta');
    el.btnSaveMobileEditMetaTop = document.getElementById('btnSaveMobileEditMetaTop');
    el.mobileEditMetaBody = document.getElementById('mobileEditMetaBody');

    el.bottomSheetModal = document.getElementById('bottomSheetModal');
    el.sheetBackdrop = document.getElementById('sheetBackdrop');
    el.sheetTitle = document.getElementById('sheetTitle');
    el.sheetBody = document.getElementById('sheetBody');
    el.btnCloseSheet = document.getElementById('btnCloseSheet');

    el.pdfViewerModal = document.getElementById('pdfViewerModal');
    el.pdfViewerTitle = document.getElementById('pdfViewerTitle');
    el.pdfViewerIframe = document.getElementById('pdfViewerIframe');
    el.btnClosePdf = document.getElementById('btnClosePdf');
    el.btnTogglePdfToolbar = document.getElementById('btnTogglePdfToolbar');
    el.mobileReaderUnsavedModal = document.getElementById('mobileReaderUnsavedModal');
    el.mobileReaderUnsavedBackdrop = document.getElementById('mobileReaderUnsavedBackdrop');
    el.btnCloseMobileReaderUnsaved = document.getElementById('btnCloseMobileReaderUnsaved');
    el.btnMobileSaveAndCloseReader = document.getElementById('btnMobileSaveAndCloseReader');
    el.btnMobileDiscardReader = document.getElementById('btnMobileDiscardReader');
    el.btnMobileCancelCloseReader = document.getElementById('btnMobileCancelCloseReader');

    el.mobileReaderConflictModal = document.getElementById('mobileReaderConflictModal');
    el.mobileReaderConflictBackdrop = document.getElementById('mobileReaderConflictBackdrop');
    el.btnCloseMobileReaderConflict = document.getElementById('btnCloseMobileReaderConflict');
    el.btnMobileConflictReload = document.getElementById('btnMobileConflictReload');
    el.btnMobileConflictOverwrite = document.getElementById('btnMobileConflictOverwrite');

    el.adminAuthModal = document.getElementById('adminAuthModal');
    el.adminAuthBackdrop = document.getElementById('adminAuthBackdrop');
    el.btnCloseAdminAuthModal = document.getElementById('btnCloseAdminAuthModal');
    el.inputAdminAuthPassword = document.getElementById('inputAdminAuthPassword');
    el.btnToggleAdminAuthPassword = document.getElementById('btnToggleAdminAuthPassword');
    el.adminAuthErrorFeedback = document.getElementById('adminAuthErrorFeedback');
    el.btnCancelAdminAuth = document.getElementById('btnCancelAdminAuth');
    el.btnSubmitAdminAuth = document.getElementById('btnSubmitAdminAuth');
  }

  function updateViewModeUI() {
    if (!el.paperFeed || !el.btnToggleViewMode) return;
    const ratioCls = `thumb-ratio-${state.thumbnailHeight || 'medium'}`;
    if (state.viewMode === 'grid') {
      el.paperFeed.className = `paper-feed view-grid ${ratioCls}`;
      el.btnToggleViewMode.innerHTML = iconHtml('list', 'class="view-icon" width="18" height="18"');
      el.btnToggleViewMode.setAttribute('aria-label', '리스트형');
    } else {
      el.paperFeed.className = `paper-feed view-list ${ratioCls}`;
      el.btnToggleViewMode.innerHTML = iconHtml('layout-grid', 'class="view-icon" width="18" height="18"');
      el.btnToggleViewMode.setAttribute('aria-label', '카드형');
    }
    refreshIcons(el.btnToggleViewMode);
  }

  function setViewMode(mode) {
    state.viewMode = mode === 'list' ? 'list' : 'grid';
    try { localStorage.setItem('paperdana_mobile_view_mode', state.viewMode); } catch (_) {}
    updateViewModeUI();
    M.renderFeed(true);
  }

  function toggleViewMode() {
    setViewMode(state.viewMode === 'grid' ? 'list' : 'grid');
  }

  function updateHeaderActionsForTab() {
    const isFeedTab = state.currentTab !== 'settings' && state.currentTab !== 'search';
    if (el.btnToggleViewMode) el.btnToggleViewMode.classList.toggle('hidden', !isFeedTab);
    if (el.btnOpenSort) el.btnOpenSort.classList.toggle('hidden', !isFeedTab);
  }

  function updateBottomNavTabs() {
    if (el.navBtns) {
      el.navBtns.forEach(btn => {
        btn.classList.toggle('active', btn.dataset.tab === state.currentTab);
      });
    }
    updateHeaderActionsForTab();
  }

  // Admin & Remote Access Authentication Modal
  let pendingMobileAuthResolve = null;
  let pendingMobileAuthReject = null;
  let activeMobileAuthPromise = null;

  function promptAdminAuthModal(customOpts = {}) {
    if (activeMobileAuthPromise) {
      return activeMobileAuthPromise;
    }
    activeMobileAuthPromise = new Promise((resolve, reject) => {
      pendingMobileAuthResolve = resolve;
      pendingMobileAuthReject = reject;

      if (el.adminAuthModal) {
        const wasClosed = el.adminAuthModal.classList.contains('closed');
        if (el.inputAdminAuthPassword) el.inputAdminAuthPassword.value = '';
        if (el.adminAuthErrorFeedback) el.adminAuthErrorFeedback.style.display = 'none';

        const titleEl = document.getElementById('adminAuthModalTitle');
        const descEl = document.getElementById('adminAuthModalDesc');
        if (titleEl && customOpts.title) {
          titleEl.innerHTML = `<i data-lucide="unplug" width="20" height="20"></i> ${escapeHtml(customOpts.title)}`;
        } else if (titleEl) {
          titleEl.innerHTML = `<i data-lucide="lock" width="20" height="20"></i> 원격 접속 인증`;
        }
        if (descEl && customOpts.desc) {
          descEl.textContent = customOpts.desc;
          descEl.style.display = '';
        } else if (descEl) {
          descEl.textContent = '';
          descEl.style.display = 'none';
        }

        el.adminAuthModal.classList.remove('closed');
        el.adminAuthModal.setAttribute('aria-hidden', 'false');
        refreshIcons(el.adminAuthModal);
        if (wasClosed) {
          pushOverlayHistoryState('auth');
        }
        setTimeout(() => {
          if (el.inputAdminAuthPassword) el.inputAdminAuthPassword.focus();
        }, 80);
      } else {
        pendingMobileAuthResolve = null;
        pendingMobileAuthReject = null;
        reject(new Error('인증 모달을 찾을 수 없습니다.'));
      }
    }).finally(() => {
      activeMobileAuthPromise = null;
    });
    return activeMobileAuthPromise;
  }

  function closeAdminAuthModal(result = null, opts = {}) {
    const wasOpen = el.adminAuthModal && !el.adminAuthModal.classList.contains('closed');
    if (el.adminAuthModal) {
      el.adminAuthModal.classList.add('closed');
      el.adminAuthModal.setAttribute('aria-hidden', 'true');
    }
    if (wasOpen) {
      popOverlayHistoryIfNeeded('auth', { skipHistory: Boolean(opts.skipHistory) });
    }
    const resolveFn = pendingMobileAuthResolve;
    const rejectFn = pendingMobileAuthReject;
    pendingMobileAuthResolve = null;
    pendingMobileAuthReject = null;
    activeMobileAuthPromise = null;
    if (result !== null && resolveFn) {
      resolveFn(result);
    } else if (result === null && rejectFn) {
      rejectFn(new Error('인증이 취소되었습니다.'));
    }
  }

  global.promptAdminAuthModal = promptAdminAuthModal;
  global.closeAdminAuthModal = closeAdminAuthModal;

  async function handleAdminAuthSubmit() {
    const pwd = el.inputAdminAuthPassword ? el.inputAdminAuthPassword.value.trim() : '';
    if (!pwd) {
      if (el.adminAuthErrorFeedback) {
        el.adminAuthErrorFeedback.textContent = '접속 키를 입력해주세요.';
        el.adminAuthErrorFeedback.style.display = 'block';
      }
      return;
    }

    if (el.btnSubmitAdminAuth) {
      el.btnSubmitAdminAuth.disabled = true;
      el.btnSubmitAdminAuth.textContent = '인증 중...';
    }

    try {
      const res = await fetch('/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ token: pwd })
      });
      const data = await res.json().catch(() => ({}));

      if (res.ok && (data.status === 'success' || data.success)) {
        const sessionTok = data.token || pwd;
        if (typeof Core.setStoredAdminToken === 'function') {
          Core.setStoredAdminToken(sessionTok);
        } else {
          try { sessionStorage.setItem('paperdana_admin_token', sessionTok); } catch (_) {}
        }
        closeAdminAuthModal(sessionTok);

        const prevRole = _mobileRoleState.role;
        const needInitialBoot = !_mobileBooted && !_mobileBootInProgress;
        if (_mobileBootInProgress) {
          // initApp()가 paperdanaFetch 재시도 후 나머지 부트 시퀀스를 이어서 수행한다.
          return;
        }
        try { await refreshMobileRoleStatus(); } catch (_) {}
        startMobileBackgroundTasks();
        if (needInitialBoot || prevRole !== _mobileRoleState.role) {
          const retryAuthBtn = document.getElementById('btnRetryMobileAuth');
          if (retryAuthBtn) retryAuthBtn.remove();
          try { await M.loadSettings(); } catch (_) {}
          const libReady = await M.loadLibraries();
          if (libReady !== false) {
            await M.loadCollections();
            M.loadPapers();
          }
          _mobileBooted = true;
        }
      } else {
        if (el.adminAuthErrorFeedback) {
          el.adminAuthErrorFeedback.textContent = data.detail || '접속 키가 올바르지 않습니다.';
          el.adminAuthErrorFeedback.style.display = 'block';
        }
        if (el.inputAdminAuthPassword) {
          el.inputAdminAuthPassword.focus();
          el.inputAdminAuthPassword.select();
        }
      }
    } catch (_) {
      if (el.adminAuthErrorFeedback) {
        el.adminAuthErrorFeedback.textContent = '인증 확인 중 네트워크 오류가 발생했습니다.';
        el.adminAuthErrorFeedback.style.display = 'block';
      }
    } finally {
      if (el.btnSubmitAdminAuth) {
        el.btnSubmitAdminAuth.disabled = false;
        el.btnSubmitAdminAuth.textContent = '인증 및 진행';
      }
    }
  }

  function setupPwaSupport() {
    global.addEventListener('beforeinstallprompt', (e) => {
      e.preventDefault();
      M.deferredInstallPrompt = e;
      if (state.currentTab === 'settings' && typeof M.renderMobileSettingsContent === 'function') {
        M.renderMobileSettingsContent();
      }
    });

    global.addEventListener('appinstalled', () => {
      M.deferredInstallPrompt = null;
      if (state.currentTab === 'settings' && typeof M.renderMobileSettingsContent === 'function') {
        M.renderMobileSettingsContent();
      }
      showMobileToast('홈 화면에 Paperdana 앱이 설치되었습니다.', 'success');
    });

    global.addEventListener('popstate', () => {
      if (historyCtrl.ignoreNextPopState) {
        historyCtrl.ignoreNextPopState = false;
        return;
      }
      historyCtrl.isHandlingPopState = true;
      try {
        if (el.mobileReaderConflictModal && !el.mobileReaderConflictModal.classList.contains('closed')) {
          M.hideMobileReaderConflictModal();
          pushOverlayHistoryState('pdf', { force: true });
          return;
        }
        if (el.mobileReaderUnsavedModal && !el.mobileReaderUnsavedModal.classList.contains('closed')) {
          M.hideMobileReaderUnsavedModal();
          pushOverlayHistoryState('pdf', { force: true });
          return;
        }
        if (el.adminAuthModal && !el.adminAuthModal.classList.contains('closed')) {
          closeAdminAuthModal(null, { skipHistory: true });
          return;
        }
        if (el.pdfViewerModal && !el.pdfViewerModal.classList.contains('closed')) {
          M.closePdfViewer({ skipHistory: true });
          return;
        }
        if (el.bottomSheetModal && !el.bottomSheetModal.classList.contains('closed')) {
          M.closeBottomSheet({ skipHistory: true });
          return;
        }
        if (el.mobileEditMetaView && !el.mobileEditMetaView.classList.contains('closed')) {
          M.requestCloseMobileEditMeta({ skipHistory: true });
          return;
        }
        if (el.paperDetailViewMobile && !el.paperDetailViewMobile.classList.contains('closed')) {
          M.closeMobileDetailView({ skipHistory: true });
          return;
        }
      } finally {
        historyCtrl.isHandlingPopState = false;
      }
    });
  }

  function resetToHomeFeed() {
    if (typeof M.abortOngoingSearch === 'function') M.abortOngoingSearch();
    if (typeof M.closeMobileSettingsView === 'function') M.closeMobileSettingsView();
    if (typeof M.closeMobileSearchView === 'function') M.closeMobileSearchView();
    state.currentTab = 'all';
    state.lastFeedTab = 'all';
    state.shelfScope = 'all';
    state.activeCollectionId = null;
    state.activeCollectionName = '';
    state.activeCollectionIcon = '';
    state.selectedMarkers.clear();
    state.markerMode = 'and';
    state.searchQuery = '';
    state.serverSearchPapers = null;
    state.serverSearchQuery = '';
    state.searchPassagesMap = new Map();
    if (el.mobileSearchInput) el.mobileSearchInput.value = '';
    if (el.btnClearSearchInput) el.btnClearSearchInput.classList.add('hidden');
    M.updateMarkerChipsUI();
    updateBottomNavTabs();
    M.applyFiltersAndRender();
  }

  function bindEvents() {
    if (el.btnLogoHome) {
      el.btnLogoHome.addEventListener('click', resetToHomeFeed);
      el.btnLogoHome.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          resetToHomeFeed();
        }
      });
    }

    if (el.btnHeaderVault) {
      el.btnHeaderVault.addEventListener('click', () => M.openVaultSheet());
    }

    if (el.btnOpenUpload) {
      el.btnOpenUpload.addEventListener('click', () => M.openUploadPdfSheet());
    }

    if (el.btnToggleViewMode) {
      el.btnToggleViewMode.addEventListener('click', toggleViewMode);
    }

    if (el.btnOpenSort) {
      el.btnOpenSort.addEventListener('click', () => {
        if (typeof M.openSortSheet === 'function') M.openSortSheet();
      });
    }

    if (el.shelfScopeChips) {
      el.shelfScopeChips.addEventListener('click', (e) => {
        const btn = e.target.closest('[data-shelf-scope]');
        if (!btn) return;
        M.setShelfScope(btn.dataset.shelfScope);
      });
    }

    if (el.btnClearActiveCollection) {
      el.btnClearActiveCollection.addEventListener('click', () => {
        M.setShelfScope('all');
      });
    }

    if (el.mobileSettingsTabs) {
      el.mobileSettingsTabs.addEventListener('click', (e) => {
        const tabBtn = e.target.closest('[data-settings-tab]');
        if (!tabBtn) return;
        state.settingsTab = tabBtn.dataset.settingsTab;
        M.renderMobileSettingsContent();
      });
    }

    if (el.paperFeed) {
      el.paperFeed.addEventListener('click', (e) => {
        const card = e.target.closest('[data-paper-id]');
        if (card) {
          const paperId = parseInt(card.dataset.paperId, 10);
          M.openPaperDetailSheet(paperId);
        }
      });

      el.paperFeed.addEventListener('error', (e) => {
        const target = e.target;
        if (target && target.tagName === 'IMG' && target.classList.contains('card-poster-img')) {
          if (!target.src.endsWith('/static/img/default_cover.svg')) {
            target.src = '/static/img/default_cover.svg';
          }
        }
      }, true);
    }

    if (el.bottomNav) {
      el.bottomNav.addEventListener('click', (e) => {
        const btn = e.target.closest('.nav-btn');
        if (!btn) return;
        const tab = btn.dataset.tab;
        if (tab === 'all') {
          if (typeof M.closeMobileSettingsView === 'function') M.closeMobileSettingsView();
          if (typeof M.closeMobileSearchView === 'function') M.closeMobileSearchView();
          state.currentTab = 'all';
          state.lastFeedTab = 'all';
          state.activeCollectionId = null;
          state.activeCollectionName = '';
          state.activeCollectionIcon = '';
          updateBottomNavTabs();
          M.applyFiltersAndRender();
        } else if (tab === 'uncategorized') {
          if (typeof M.closeMobileSettingsView === 'function') M.closeMobileSettingsView();
          if (typeof M.closeMobileSearchView === 'function') M.closeMobileSearchView();
          state.currentTab = 'uncategorized';
          state.lastFeedTab = 'uncategorized';
          state.activeCollectionId = null;
          state.activeCollectionName = '';
          state.activeCollectionIcon = '';
          updateBottomNavTabs();
          M.applyFiltersAndRender();
        } else if (tab === 'collection') {
          M.openCollectionSheet();
        } else if (tab === 'search') {
          if (typeof M.openMobileSearchView === 'function') {
            M.openMobileSearchView();
          }
        } else if (tab === 'settings') {
          if (typeof M.closeMobileSearchView === 'function') M.closeMobileSearchView();
          M.openMobileSettingsView();
        }
      });
    }

    if (el.btnBackFromMobileDetail) {
      el.btnBackFromMobileDetail.addEventListener('click', () => M.closeMobileDetailView());
    }
    if (el.btnMobileDetailReadPdf) {
      el.btnMobileDetailReadPdf.addEventListener('click', () => {
        const pid = parseInt(el.btnMobileDetailReadPdf.dataset.paperId || '0', 10);
        if (pid) M.openPdfViewer(pid, el.btnMobileDetailReadPdf.dataset.title || el.btnMobileDetailReadPdf.dataset.filename);
      });
    }
    if (el.btnMobileDetailEditMeta) {
      el.btnMobileDetailEditMeta.addEventListener('click', () => {
        const pid = parseInt(el.btnMobileDetailReadPdf?.dataset.paperId || '0', 10);
        if (pid) M.openMobileEditMetaView(pid);
      });
    }
    if (el.btnMobileDetailMore) {
      el.btnMobileDetailMore.addEventListener('click', () => {
        const pid = parseInt(el.btnMobileDetailReadPdf?.dataset.paperId || '0', 10);
        if (pid) M.openMobilePaperActionsSheet(pid);
      });
    }

    if (el.btnBackFromMobileEditMeta) {
      el.btnBackFromMobileEditMeta.addEventListener('click', () => M.requestCloseMobileEditMeta());
    }
    if (el.btnSaveMobileEditMetaTop) {
      el.btnSaveMobileEditMetaTop.addEventListener('click', () => M.handleSaveMobileEditMeta());
    }

    if (el.btnCloseSheet) el.btnCloseSheet.addEventListener('click', () => M.closeBottomSheet());
    if (el.sheetBackdrop) el.sheetBackdrop.addEventListener('click', () => M.closeBottomSheet());
    if (el.btnClosePdf) el.btnClosePdf.addEventListener('click', () => M.closePdfViewer());
    if (el.btnTogglePdfToolbar) el.btnTogglePdfToolbar.addEventListener('click', () => M.toggleMobilePdfToolbar());

    if (el.mobileReaderUnsavedBackdrop) el.mobileReaderUnsavedBackdrop.addEventListener('click', () => M.hideMobileReaderUnsavedModal());
    if (el.btnCloseMobileReaderUnsaved) el.btnCloseMobileReaderUnsaved.addEventListener('click', () => M.hideMobileReaderUnsavedModal());
    if (el.btnMobileCancelCloseReader) el.btnMobileCancelCloseReader.addEventListener('click', () => M.hideMobileReaderUnsavedModal());
    if (el.btnMobileSaveAndCloseReader) el.btnMobileSaveAndCloseReader.addEventListener('click', () => M.saveAndCloseMobileReader());
    if (el.btnMobileDiscardReader) el.btnMobileDiscardReader.addEventListener('click', () => M.discardAndCloseMobileReader());

    if (el.mobileReaderConflictBackdrop) el.mobileReaderConflictBackdrop.addEventListener('click', () => M.hideMobileReaderConflictModal());
    if (el.btnCloseMobileReaderConflict) el.btnCloseMobileReaderConflict.addEventListener('click', () => M.hideMobileReaderConflictModal());
    if (el.btnMobileConflictReload) el.btnMobileConflictReload.addEventListener('click', () => M.reloadMobileReaderAfterConflict());
    if (el.btnMobileConflictOverwrite) el.btnMobileConflictOverwrite.addEventListener('click', () => M.overwriteMobileReaderAfterConflict());

    global.addEventListener('message', M.handlePdfViewerMessage);

    if (el.btnCloseAdminAuthModal) el.btnCloseAdminAuthModal.addEventListener('click', () => closeAdminAuthModal(null));
    if (el.btnCancelAdminAuth) el.btnCancelAdminAuth.addEventListener('click', () => closeAdminAuthModal(null));
    if (el.adminAuthBackdrop) el.adminAuthBackdrop.addEventListener('click', () => closeAdminAuthModal(null));
    if (el.btnSubmitAdminAuth) el.btnSubmitAdminAuth.addEventListener('click', handleAdminAuthSubmit);
    if (el.inputAdminAuthPassword) {
      el.inputAdminAuthPassword.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          handleAdminAuthSubmit();
        }
      });
    }
    if (el.btnToggleAdminAuthPassword && el.inputAdminAuthPassword) {
      el.btnToggleAdminAuthPassword.addEventListener('click', () => {
        const isPwd = el.inputAdminAuthPassword.type === 'password';
        el.inputAdminAuthPassword.type = isPwd ? 'text' : 'password';
        el.btnToggleAdminAuthPassword.innerHTML = iconHtml(isPwd ? 'eye-off' : 'eye', 'width="16" height="16"');
        refreshIcons(el.btnToggleAdminAuthPassword);
      });
    }

    if (typeof M.bindSearchEvents === 'function') {
      M.bindSearchEvents();
    }
  }

  function handleMobileUniversalBack() {
    if (el.mobileReaderConflictModal && !el.mobileReaderConflictModal.classList.contains('closed')) {
      M.hideMobileReaderConflictModal();
      return true;
    }
    if (el.mobileReaderUnsavedModal && !el.mobileReaderUnsavedModal.classList.contains('closed')) {
      M.hideMobileReaderUnsavedModal();
      return true;
    }
    if (el.adminAuthModal && !el.adminAuthModal.classList.contains('closed')) {
      closeAdminAuthModal(null);
      return true;
    }
    if (el.pdfViewerModal && !el.pdfViewerModal.classList.contains('closed')) {
      M.closePdfViewer();
      return true;
    }
    if (el.bottomSheetModal && !el.bottomSheetModal.classList.contains('closed')) {
      M.closeBottomSheet();
      return true;
    }
    if (el.mobileEditMetaView && !el.mobileEditMetaView.classList.contains('closed')) {
      M.requestCloseMobileEditMeta();
      return true;
    }
    if (el.paperDetailViewMobile && !el.paperDetailViewMobile.classList.contains('closed')) {
      M.closeMobileDetailView();
      return true;
    }
    if (el.mobileSearchView && !el.mobileSearchView.classList.contains('hidden')) {
      if (typeof M.closeMobileSearchView === 'function') M.closeMobileSearchView();
      state.currentTab = state.lastFeedTab || 'all';
      updateBottomNavTabs();
      M.applyFiltersAndRender();
      return true;
    }
    if (el.mobileSettingsView && !el.mobileSettingsView.classList.contains('hidden')) {
      M.closeMobileSettingsView();
      state.currentTab = state.lastFeedTab || 'all';
      updateBottomNavTabs();
      M.applyFiltersAndRender();
      return true;
    }
    return false;
  }

  let _mobileRoleState = { isLocal: true, role: 'local', authRequired: false, authenticated: false };
  let _mobileBooted = false;
  let _mobileBootInProgress = false;
  let _mobileBgStarted = false;

  function startMobileBackgroundTasks() {
    if (_mobileBgStarted) return;
    _mobileBgStarted = true;
    setInterval(() => {
      if (document.visibilityState === 'visible') {
        fetch('/api/system/heartbeat', { method: 'POST' }).catch(() => {});
      }
    }, 30000);
    M.setupMobileSync();
    if (typeof PaperdanaCore !== 'undefined' && typeof PaperdanaCore.startServerConnectionMonitor === 'function') {
      PaperdanaCore.startServerConnectionMonitor({ showToast: showMobileToast });
    }
  }

  async function refreshMobileRoleStatus() {
    try {
      const headers = {};
      const tok = (typeof Core.getStoredAdminToken === 'function') ? Core.getStoredAdminToken() : '';
      if (tok) headers['Authorization'] = `Bearer ${tok}`;
      const res = await fetch('/api/auth/status', { headers });
      if (!res.ok) return null;
      const data = await res.json();
      _mobileRoleState = {
        isLocal: Boolean(data.is_local),
        role: String(data.role || (data.is_local ? 'local' : (data.is_admin ? 'admin' : 'viewer'))),
        authRequired: Boolean(data.auth_required),
        authenticated: Boolean(data.authenticated),
      };
      if (typeof Core.setRemoteAuthCapabilities === 'function') {
        Core.setRemoteAuthCapabilities(data);
      }
      const pill = document.getElementById('mobileRolePill');
      if (pill) {
        const show = !_mobileRoleState.isLocal
          && (_mobileRoleState.role === 'admin' || _mobileRoleState.role === 'editor' || _mobileRoleState.role === 'viewer');
        pill.hidden = !show;
        if (show) {
          const map = {
            admin: { text: '관리자', cls: 'is-admin', aria: '원격 관리자 — 눌러서 로그아웃' },
            editor: { text: '편집자', cls: 'is-editor', aria: '원격 편집자 — 눌러서 권한 전환' },
            viewer: { text: '열람자', cls: 'is-viewer', aria: '원격 열람자 — 눌러서 권한 전환' },
          };
          const meta = map[_mobileRoleState.role] || map.viewer;
          pill.textContent = meta.text;
          pill.className = `mobile-role-pill ${meta.cls}`;
          pill.setAttribute('aria-label', meta.aria);
        }
      }
      return data;
    } catch (_) {
      return null;
    }
  }

  async function performMobileLogout() {
    const headers = {};
    const tok = (typeof Core.getStoredAdminToken === 'function') ? Core.getStoredAdminToken() : '';
    if (tok) headers['Authorization'] = `Bearer ${tok}`;
    try { await fetch('/api/auth/logout', { method: 'POST', headers }); } catch (_) {}
    if (typeof Core.setStoredAdminToken === 'function') Core.setStoredAdminToken('');
    showMobileToast('로그아웃 완료', 'info');
    const next = await refreshMobileRoleStatus();
    if (next && next.auth_required && !next.authenticated) {
      promptAdminAuthModal({ title: '원격 접속 인증', desc: '접속 키를 입력해 주세요.' }).catch(() => {});
    }
  }

  async function handleMobileRolePillClick() {
    if (_mobileRoleState.isLocal) return;
    if (_mobileRoleState.role === 'admin') {
      await performMobileLogout();
      return;
    }
    if (_mobileRoleState.authenticated && typeof M.openBottomSheet === 'function') {
      const roleLabel = _mobileRoleState.role === 'editor' ? '편집자' : '열람자';
      const bodyHtml = `
        <div class="sheet-item-list">
          <button type="button" class="sheet-item-btn" id="btnMobileRoleSwitch">
            <div class="sheet-item-left">
              ${iconHtml('key-round', 'width="16" height="16"')}
              <span>권한 전환 (다른 키 입력)</span>
            </div>
          </button>
          <button type="button" class="sheet-item-btn sheet-item-danger" id="btnMobileRoleLogout">
            <div class="sheet-item-left">
              ${iconHtml('log-out', 'width="16" height="16"')}
              <span>로그아웃</span>
            </div>
          </button>
        </div>
      `;
      M.openBottomSheet(`현재 권한: ${roleLabel}`, bodyHtml);
      const btnSwitch = document.getElementById('btnMobileRoleSwitch');
      if (btnSwitch) {
        btnSwitch.addEventListener('click', () => {
          M.closeBottomSheet();
          promptAdminAuthModal({
            title: '권한 전환',
            desc: _mobileRoleState.role === 'editor'
              ? '관리자 키를 입력해 주세요.'
              : '편집자 키 또는 관리자 키를 입력해 주세요.'
          }).catch(() => {});
        });
      }
      const btnLogout = document.getElementById('btnMobileRoleLogout');
      if (btnLogout) {
        btnLogout.addEventListener('click', async () => {
          M.closeBottomSheet();
          await performMobileLogout();
        });
      }
      return;
    }
    promptAdminAuthModal({
      title: '권한 전환',
      desc: _mobileRoleState.role === 'editor'
        ? '관리자 키를 입력해 주세요.'
        : '편집자 키 또는 관리자 키를 입력해 주세요.'
    }).catch(() => {});
  }

  async function initApp() {
    cacheDom();
    const rolePillEl = document.getElementById('mobileRolePill');
    if (rolePillEl && !rolePillEl.dataset.bound) {
      rolePillEl.dataset.bound = '1';
      rolePillEl.addEventListener('click', handleMobileRolePillClick);
    }
    if (global.PaperdanaCore) {
      global.PaperdanaCore.handleUniversalBack = handleMobileUniversalBack;
    }
    applyTheme(state.theme, state.themeStyle);
    applyTexture(state.texture);
    updateViewModeUI();
    M.updateSearchScopeUI();
    updateBottomNavTabs();
    bindEvents();
    M.setupInfiniteScroll();
    M.setupPullToRefresh();
    setupPwaSupport();
    refreshIcons(document.body);

    _mobileBootInProgress = true;
    try {
      try {
        await M.loadSettings();
      } catch (err) {
        const isAuthErr = Boolean(err && err.status === 401);
        if (el.feedStatusCount) {
          el.feedStatusCount.textContent = isAuthErr ? '인증 필요' : '연결 대기';
        }
        if (isAuthErr) {
          try { await refreshMobileRoleStatus(); } catch (_) {}
          if (el.emptyFeedView) {
            el.emptyFeedView.classList.remove('hidden');
            if (el.emptyFeedText) {
              el.emptyFeedText.textContent = '원격 접속 인증이 필요합니다';
            }
            if (!document.getElementById('btnRetryMobileAuth')) {
              const btn = document.createElement('button');
              btn.type = 'button';
              btn.id = 'btnRetryMobileAuth';
              btn.className = 'btn btn-primary';
              btn.textContent = '원격 접속 인증';
              btn.addEventListener('click', () => {
                promptAdminAuthModal({ title: '원격 접속 인증', desc: '접속 키를 입력해 주세요.' }).catch(() => {});
              });
              el.emptyFeedView.appendChild(btn);
            }
          }
        }
        return;
      }

      const retryAuthBtn = document.getElementById('btnRetryMobileAuth');
      if (retryAuthBtn) retryAuthBtn.remove();

      await refreshMobileRoleStatus();

      const libReady = await M.loadLibraries();
      if (libReady !== false) {
        M.loadCollections();
        M.loadPapers();
      }
      _mobileBooted = true;
      startMobileBackgroundTasks();
    } finally {
      _mobileBootInProgress = false;
    }
  }

  M.updateBottomNavTabs = updateBottomNavTabs;
  M.updateHeaderActionsForTab = updateHeaderActionsForTab;
  M.setViewMode = setViewMode;

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', initApp);
  } else {
    initApp();
  }
})(window);
