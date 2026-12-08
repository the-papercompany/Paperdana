/**
 * Paperdana Global Keyboard Shortcuts & Accessible Focus Management (shortcuts.js)
 * Manages modal focus trapping, restoration, and global keyboard shortcuts (Escape, etc.)
 */

(function (global) {
  'use strict';

  // WeakMap to store modal focus restoration cleanup functions
  const _activeFocusTrapCleanups = new WeakMap();

  function trapModalFocus(modalEl) {
    if (!modalEl || _activeFocusTrapCleanups.has(modalEl)) return;

    const previouslyFocused = document.activeElement;
    const focusableSelector = 'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

    function handleKeyDown(e) {
      if (e.key !== 'Tab') return;
      const focusable = Array.from(modalEl.querySelectorAll(focusableSelector)).filter(el => el.offsetParent !== null);
      if (focusable.length === 0) {
        e.preventDefault();
        return;
      }
      const first = focusable[0];
      const last = focusable[focusable.length - 1];

      if (e.shiftKey) {
        if (document.activeElement === first || !modalEl.contains(document.activeElement)) {
          e.preventDefault();
          last.focus();
        }
      } else {
        if (document.activeElement === last || !modalEl.contains(document.activeElement)) {
          e.preventDefault();
          first.focus();
        }
      }
    }

    modalEl.addEventListener('keydown', handleKeyDown);

    requestAnimationFrame(() => {
      const focusable = Array.from(modalEl.querySelectorAll(focusableSelector)).filter(el => el.offsetParent !== null);
      if (focusable.length > 0) {
        focusable[0].focus();
      }
    });

    _activeFocusTrapCleanups.set(modalEl, () => {
      modalEl.removeEventListener('keydown', handleKeyDown);
      if (previouslyFocused && typeof previouslyFocused.focus === 'function') {
        try { previouslyFocused.focus(); } catch (_) { }
      }
    });
  }

  function releaseModalFocus(modalEl) {
    if (!modalEl) return;
    const cleanup = _activeFocusTrapCleanups.get(modalEl);
    if (cleanup) {
      cleanup();
      _activeFocusTrapCleanups.delete(modalEl);
    }
  }

  function initModalFocusObserver() {
    if (typeof MutationObserver === 'undefined') return;
    const backdrops = document.querySelectorAll('.modal-backdrop');
    if (!backdrops.length) return;
    const syncTrap = (el) => {
      if (!el || el.id === 'updateProgressModal') return;
      const isOpen = el.classList.contains('active')
        && !el.classList.contains('is-in-side-panel')
        && el.style.display !== 'none';
      if (isOpen) {
        trapModalFocus(el);
      } else {
        releaseModalFocus(el);
      }
    };
    const obs = new MutationObserver((mutations) => {
      for (const m of mutations) {
        if (m.target && m.target.classList && m.target.classList.contains('modal-backdrop')) {
          syncTrap(m.target);
        }
      }
    });
    backdrops.forEach((el) => {
      obs.observe(el, { attributes: true, attributeFilter: ['class', 'style'] });
    });
  }

  function initGlobalShortcuts() {
    initModalFocusObserver();
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        if (dom.adminAuthModal && (dom.adminAuthModal.classList.contains('active') || dom.adminAuthModal.style.display !== 'none')) {
          e._modalDismissed = true;
          if (typeof closeAdminAuthModal === 'function') closeAdminAuthModal(null);
          return;
        }
        if (dom.systemConfirmModal && dom.systemConfirmModal.classList.contains('active')) {
          e._modalDismissed = true;
          if (typeof closeSystemConfirmModal === 'function') closeSystemConfirmModal(false);
          return;
        }
        const editConflict = document.getElementById('editConflictModal');
        if (editConflict && (editConflict.classList.contains('active') || editConflict.style.display === 'flex')) {
          e._modalDismissed = true;
          if (typeof window.closeNotesConflictModal === 'function') window.closeNotesConflictModal();
          else {
            editConflict.classList.remove('active');
            editConflict.style.display = 'none';
          }
          return;
        }
        const pdfConflict = document.getElementById('pdfConflictModal');
        if (pdfConflict && (pdfConflict.classList.contains('active') || pdfConflict.style.display === 'flex')) {
          e._modalDismissed = true;
          if (typeof window.closePdfConflictModal === 'function') window.closePdfConflictModal();
          else {
            pdfConflict.classList.remove('active');
            pdfConflict.style.display = 'none';
          }
          return;
        }
        if (window.SettingsSidePanel && typeof window.SettingsSidePanel.isOpen === 'function' && window.SettingsSidePanel.isOpen()) {
          e._modalDismissed = true;
          window.SettingsSidePanel.requestClose();
          return;
        }
        if (dom.remoteAccessConfigModal && (dom.remoteAccessConfigModal.classList.contains('active') || dom.remoteAccessConfigModal.style.display !== 'none')) {
          e._modalDismissed = true;
          if (typeof closeRemoteAccessConfigModal === 'function') closeRemoteAccessConfigModal();
          return;
        }
        if (dom.settingsBundleExportModal && (dom.settingsBundleExportModal.classList.contains('active') || dom.settingsBundleExportModal.style.display !== 'none')) {
          e._modalDismissed = true;
          if (typeof closeSettingsBundleExportModal === 'function') closeSettingsBundleExportModal();
          return;
        }
        if (dom.settingsBundleImportModal && (dom.settingsBundleImportModal.classList.contains('active') || dom.settingsBundleImportModal.style.display !== 'none')) {
          e._modalDismissed = true;
          if (typeof closeSettingsBundleImportModal === 'function') closeSettingsBundleImportModal();
          return;
        }
        const libModal = dom.libraryModalBackdrop || document.getElementById('libraryModalBackdrop');
        if (libModal && (libModal.classList.contains('active') || libModal.style.display !== 'none')) {
          e._modalDismissed = true;
          if (typeof closeLibraryModal === 'function') closeLibraryModal();
          else {
            libModal.style.display = 'none';
            libModal.classList.remove('active');
          }
          return;
        }
        if (dom.modalConvertNotes && dom.modalConvertNotes.classList.contains('active')) {
          e._modalDismissed = true;
          if (typeof closeConvertNotesModal === 'function') closeConvertNotesModal();
          return;
        }
        const customCitModal = dom.customCitationModal || document.getElementById('customCitationModal');
        if (customCitModal && customCitModal.classList.contains('active')) {
          e._modalDismissed = true;
          if (typeof closeCustomCitationModal === 'function') closeCustomCitationModal();
          return;
        }
        const customFnModal = dom.customFilenameModal || document.getElementById('customFilenameModal');
        if (customFnModal && customFnModal.classList.contains('active')) {
          e._modalDismissed = true;
          if (typeof closeCustomFilenameModal === 'function') closeCustomFilenameModal();
          return;
        }
        const bulkEditModal = document.getElementById('bulkEditMetaModal');
        if (bulkEditModal && bulkEditModal.classList.contains('active')) {
          e._modalDismissed = true;
          if (typeof requestCloseBulkEditMetaModal === 'function') {
            requestCloseBulkEditMetaModal();
          } else if (typeof closeBulkEditMetaModal === 'function') {
            closeBulkEditMetaModal();
          }
          return;
        }
        const bulkRenameModalEl = document.getElementById('bulkRenameModal');
        if (bulkRenameModalEl && bulkRenameModalEl.classList.contains('active')) {
          e._modalDismissed = true;
          if (typeof closeBulkRenameModal === 'function') closeBulkRenameModal();
          return;
        }
        const mergeModal = document.getElementById('mergeVaultModal');
        if (mergeModal && (mergeModal.classList.contains('active') || mergeModal.style.display === 'flex')) {
          e._modalDismissed = true;
          if (typeof window.closeMergeVaultModal === 'function') window.closeMergeVaultModal();
          return;
        }
        const transferModal = document.getElementById('transferPapersModal');
        if (transferModal && transferModal.classList.contains('active')) {
          e._modalDismissed = true;
          if (typeof closeTransferModal === 'function') closeTransferModal();
          return;
        }
        const pkgImportModal = document.getElementById('modalPackageImport');
        if (pkgImportModal && pkgImportModal.classList.contains('active')) {
          e._modalDismissed = true;
          if (typeof closePackageImportModal === 'function') closePackageImportModal(true);
          return;
        }
        const biblioImportModal = document.getElementById('modalBiblioImport');
        if (biblioImportModal && biblioImportModal.classList.contains('active')) {
          e._modalDismissed = true;
          if (typeof closeBiblioImportModal === 'function') closeBiblioImportModal();
          return;
        }
        const dupModal = document.getElementById('modalDuplicateHashes');
        if (dupModal && dupModal.classList.contains('active')) {
          e._modalDismissed = true;
          if (typeof closeDuplicateModal === 'function') closeDuplicateModal();
          return;
        }
        if (typeof window.isPdfReaderActive === 'function' && window.isPdfReaderActive()) {
          // 연구 및 메모 입력 흐름 보호: PDF 리더 탭은 Esc 키로 닫히거나 서가로 덮어써지지 않음
          e._modalDismissed = true;
          return;
        }
        if (dom.paperCollsModal && dom.paperCollsModal.classList.contains('active')) {
          e._modalDismissed = true;
          if (typeof closePaperCollsModal === 'function') closePaperCollsModal();
          return;
        }
        if (dom.collectionModal && dom.collectionModal.classList.contains('active')) {
          e._modalDismissed = true;
          if (typeof closeCollectionModal === 'function') closeCollectionModal();
          return;
        }
        if (dom.renameModal && dom.renameModal.classList.contains('active')) {
          e._modalDismissed = true;
          if (typeof closeRenameModal === 'function') closeRenameModal();
          return;
        }
        if (dom.editMetaModal && dom.editMetaModal.classList.contains('active')) {
          e._modalDismissed = true;
          if (typeof requestCloseEditMetaModal === 'function') {
            requestCloseEditMetaModal();
          } else if (typeof closeEditMetaModal === 'function') {
            closeEditMetaModal();
          }
          return;
        }

        if (state.currentView === 'settings') {
          if (typeof handleExitSettingsView === 'function') handleExitSettingsView();
          return;
        }

        if (state.currentView === 'addons') {
          if (typeof handleExitAddonsView === 'function') handleExitAddonsView();
          return;
        }

        if (state.currentView === 'help') {
          if (typeof handleExitHelpView === 'function') handleExitHelpView();
          return;
        }

        if (state.currentView === 'detail') {
          if (typeof closeDetailModal === 'function') closeDetailModal(true);
          return;
        }

        if (state.currentView === 'collection') {
          if (typeof closeCollectionDetailView === 'function') closeCollectionDetailView();
          return;
        }

        if (state.currentView === 'reader') {
          return;
        }

        if (state.currentView !== 'library') {
          if (typeof switchView === 'function') switchView('library');
        }
      }
    });
  }

  // Export to global scope
  global.trapModalFocus = trapModalFocus;
  global.releaseModalFocus = releaseModalFocus;
  global.initGlobalShortcuts = initGlobalShortcuts;

})(window);
