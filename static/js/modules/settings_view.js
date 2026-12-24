/**
 * Paperdana Settings, Confirmation & System Admin Module (settings_view.js)
 * Manages settings category navigation, system confirmation modal, admin auth modal,
 * remote access configuration, network & port checking, auto-save, and system updates.
 */

(function (global) {
  'use strict';

function getSubFromTabId(targetPanelId) {
  if (targetPanelId === 'panelDisplay' || targetPanelId === 'panelTheme') return 'display';
  if (targetPanelId === 'panelLibrary' || targetPanelId === 'panelPersonal') return 'library';
  if (targetPanelId === 'panelData') return 'data';
  if (targetPanelId === 'panelServer' || targetPanelId === 'panelSystem') return 'server';
  return 'display';
}

function getTabIdFromSub(sub) {
  if (sub === 'display' || sub === 'design' || sub === 'theme') return 'panelDisplay';
  if (sub === 'library' || sub === 'personal') return 'panelLibrary';
  if (sub === 'data') return 'panelData';
  if (sub === 'server' || sub === 'system') return 'panelServer';
  return 'panelDisplay';
}

function renderSystemUpdateResult(data) {
  if (!data || !data.success) return;

  state.updateInfo = data;

  const isStore = Boolean(data.managed_by_store || state.isStoreBuild);
  const currentBuildBadge = dom.sysCurrentBuildBadge || document.getElementById('sysCurrentBuildBadge');
  if (currentBuildBadge && isStore) {
    currentBuildBadge.textContent = '';
    currentBuildBadge.style.display = 'none';
  }
  const storeBadge = document.getElementById('sysStoreUpdateBadge');
  if (storeBadge) {
    if (isStore && data.has_update && data.remote_version) {
      storeBadge.textContent = '새 버전';
      storeBadge.hidden = false;
    } else {
      storeBadge.textContent = '';
      storeBadge.hidden = true;
    }
  }
  const storeBtn = document.getElementById('btnOpenMicrosoftStore');
  if (storeBtn && typeof data.store_url === 'string' && data.store_url.startsWith('ms-windows-store://')) {
    storeBtn.href = data.store_url;
  }

  // (1) "최신 버전" 우측에 주 버전 및 빌드넘버 표시 (스토어판은 빌드넘버가 없으므로 버전만 표시)
  const latestContainer = document.getElementById('sysLatestVersionContainer');
  if (latestContainer) {
    const curV = String(data.current_version || '');
    const remV = String(data.remote_version || curV);
    const curB = String(data.current_build || '');
    // 빌드넘버를 모를 때 '-' 를 찍지 않는다(공란 유지). 값이 있을 때만 pill 을 붙인다.
    const remB = isStore ? String(data.remote_build || '') : String(data.remote_build || curB || '');
    const buildPillHtml = remB
      ? `<span class="sys-build-pill">Build ${escapeHtml(remB)}</span>`
      : '';
    latestContainer.innerHTML = `
      <div class="sys-version-display sys-latest-version-display">
        <span class="sys-version-num">v${escapeHtml(remV)}</span>
        ${buildPillHtml}
      </div>
    `;
  }

  const notesBox = document.getElementById('sysReleaseNotesBox');
  const notesTitle = document.getElementById('sysReleaseNotesTitle');
  const notesList = document.getElementById('sysReleaseNotesList');
  const notesArr = Array.isArray(data.release_notes)
    ? data.release_notes.map(x => String(x || '').trim()).filter(Boolean)
    : [];
  if (notesBox && notesList) {
    if (notesArr.length > 0) {
      if (notesTitle) {
        const verLabel = data.remote_version ? `v${data.remote_version} ` : '';
        notesTitle.textContent = `${verLabel}주요 변경 사항`;
      }
      notesList.innerHTML = notesArr.map(line => `<li>${escapeHtml(line)}</li>`).join('');
      notesBox.style.display = 'block';
    } else {
      notesList.innerHTML = '';
      notesBox.style.display = 'none';
    }
  }

  if (dom.sysUpdateBanner) {
    dom.sysUpdateBanner.classList.remove('update-available', 'no-update', 'update-error');
  }

  if (!isStore) {
    if (data.has_update) {
      if (dom.sysUpdateBanner) dom.sysUpdateBanner.classList.add('update-available');
      if (dom.sysUpdateIcon) {
        dom.sysUpdateIcon.innerHTML = `
          ${lucideIcon('rocket', `width="20" height="20" stroke="var(--accent-blue)"`)}
        `;
      }
      if (dom.sysUpdateTitle) {
        dom.sysUpdateTitle.textContent = `새로운 버전 발견! (v${data.remote_version}${data.remote_build ? ' · Build ' + data.remote_build : ''})`;
      }
      const canAutoUpdate = data.can_auto_update !== false;
      if (dom.sysUpdateDesc) {
        const descParts = [];
        if (data.token_saved) {
          descParts.push('• <span style="color:var(--accent-green)">입력하신 GitHub 토큰이 유효하여 자동 저장되었습니다.</span>');
        }
        if (!canAutoUpdate) {
          const rawDlUrl = data.download_url || 'https://paperdana.com';
          const safeDlUrl = (window.PaperdanaCore && typeof window.PaperdanaCore.safeExternalHref === 'function')
            ? (window.PaperdanaCore.safeExternalHref(rawDlUrl) || 'https://paperdana.com')
            : (/^https?:\/\//i.test(String(rawDlUrl).trim()) ? String(rawDlUrl).trim() : 'https://paperdana.com');
          const dlUrl = escapeHtml(safeDlUrl);
          descParts.push(`• 수동 설치 환경에서는 자동 설치를 지원하지 않습니다. <a href="${dlUrl}" target="_blank" rel="noopener noreferrer" style="color:var(--accent-blue);font-weight:600;">공식 다운로드 페이지</a>에서 최신 버전을 받아 적용해 주세요.`);
        }
        dom.sysUpdateDesc.innerHTML = descParts.join('<br>');
        dom.sysUpdateDesc.style.display = descParts.length ? 'block' : 'none';
      }
      if (dom.btnApplyUpdateWeb) {
        dom.btnApplyUpdateWeb.disabled = !canAutoUpdate;
        dom.btnApplyUpdateWeb.innerHTML = `
          <span id="btnApplyUpdateText">${canAutoUpdate ? '지금 업데이트' : '수동 다운로드 필요'}</span>
        `;
      }
    } else {
      if (dom.sysUpdateBanner) dom.sysUpdateBanner.classList.add('no-update');
      if (dom.sysUpdateIcon) {
        dom.sysUpdateIcon.innerHTML = `
          ${lucideIcon('check', `width="20" height="20" stroke="var(--accent-blue)"`)}
        `;
      }
      if (dom.sysUpdateTitle) {
        dom.sysUpdateTitle.textContent = `이미 최신 버전을 사용 중입니다 (v${data.current_version})`;
      }
      if (dom.sysUpdateDesc) {
        const tokenMsg = data.token_saved ? `• <span style="color:var(--accent-green)">입력하신 GitHub 토큰이 정상 확인되어 자동 저장되었습니다.</span>` : '';
        dom.sysUpdateDesc.innerHTML = tokenMsg;
        dom.sysUpdateDesc.style.display = tokenMsg ? 'block' : 'none';
      }
      if (dom.btnApplyUpdateWeb) {
        dom.btnApplyUpdateWeb.disabled = false;
        dom.btnApplyUpdateWeb.innerHTML = `
          <span id="btnApplyUpdateText">최신 버전 다시 적용</span>
        `;
      }
    }
  }

  if (typeof global.syncUpdateNotificationUI === 'function') {
    global.syncUpdateNotificationUI(data);
  }
}

function switchSettingsTab(targetPanelId, replaceHistory = true) {
  if (targetPanelId === 'panelPersonal') targetPanelId = 'panelLibrary';
  else if (targetPanelId === 'panelTheme' || targetPanelId === 'panelDesign') targetPanelId = 'panelDisplay';
  else if (targetPanelId === 'panelSystem') targetPanelId = 'panelServer';
  if (!targetPanelId) targetPanelId = 'panelDisplay';

  // FE-P1-04: 우측 정보 창에서 자세히 설정을 편집 중이면 탭 DOM/해시 전환 전 미저장 확인
  if (window.SettingsSidePanel && typeof window.SettingsSidePanel.isOpen === 'function' && window.SettingsSidePanel.isOpen() &&
      typeof window.SettingsSidePanel.isDirty === 'function' && window.SettingsSidePanel.isDirty()) {
    window.SettingsSidePanel.requestClose(() => switchSettingsTab(targetPanelId, replaceHistory));
    return;
  }

  const nav = dom.settingsTabNav || document.getElementById('settingsTabNav');
  if (nav) {
    nav.querySelectorAll('.btn-settings-tab').forEach(b => {
      b.classList.toggle('active', b.dataset.tab === targetPanelId);
    });
  }

  // 설정 화면의 탭 패널만 (추가 기능 화면도 같은 클래스를 쓴다 — 전에는 그쪽 패널까지 꺼 빈 화면이 됐다)
  document.querySelectorAll('#settingsView .settings-tab-panel').forEach(panel => {
    panel.classList.toggle('active', panel.id === targetPanelId);
  });
  // A1: 설정 화면 정보 창의 목차도 그 탭 것으로 (v0.10.15)
  if (window.SettingsSidePanel) window.SettingsSidePanel.onTabChanged();

  if (targetPanelId === 'panelData') {
    loadBackups();
    loadTrashPapers();
    loadStorageBreakdown();
    populateExportScopeCollections();
    if (window.FulltextSettings) window.FulltextSettings.onPanelShown();
  }
  if (targetPanelId === 'panelServer' || targetPanelId === 'panelSystem') {
    loadNetworkInfo();
    if (window.PaperdanaAccount) window.PaperdanaAccount.refreshAccountSettingsUI();
    if (state.updateInfo && state.updateInfo.success) {
      renderSystemUpdateResult(state.updateInfo);
    }
  }

  // Reset scroll to top upon switching setting category tabs
  const scrollContainer = document.getElementById('settingsScrollViewport') || document.querySelector('#settingsView .settings-page-container') || document.querySelector('.main-scroll-viewport') || document.querySelector('.main-content') || window;
  if (scrollContainer.scrollTo) {
    scrollContainer.scrollTo({ top: 0, behavior: 'instant' });
  } else if (scrollContainer.scrollTop !== undefined) {
    scrollContainer.scrollTop = 0;
  }
  window.scrollTo({ top: 0, behavior: 'instant' });

  if (replaceHistory) {
    const sub = getSubFromTabId(targetPanelId);
    const targetHash = `#settings/${sub}`;
    if (window.location.hash !== targetHash) {
      const baseState = { view: 'settings', tab: targetPanelId };
      const tagged = (typeof PaperdanaCore !== 'undefined' && typeof PaperdanaCore.tagHistoryState === 'function')
        ? PaperdanaCore.tagHistoryState(baseState)
        : baseState;
      history.replaceState(tagged, '', targetHash);
    }
  }
}

function initSettingsTabs() {
  const nav = dom.settingsTabNav || document.getElementById('settingsTabNav');
  if (!nav) return;

  nav.addEventListener('click', (e) => {
    const btn = e.target.closest('.btn-settings-tab');
    if (!btn) return;
    const targetPanelId = btn.dataset.tab;
    if (!targetPanelId) return;

    switchSettingsTab(targetPanelId, true);
  });

  const btnSwitchMobile = document.getElementById('btnSwitchToMobileView');
  if (btnSwitchMobile && !btnSwitchMobile.dataset.bound) {
    btnSwitchMobile.dataset.bound = '1';
    btnSwitchMobile.addEventListener('click', () => {
      window.location.href = '/api/system/view-mode?mode=mobile';
    });
  }
}

function syncDesignLayoutOptionsVisibility(layout) {
  const panel = document.getElementById('panelDisplay') || document.getElementById('panelTheme');
  if (panel) {
    panel.classList.toggle('is-list-mode', layout === 'list');
    panel.classList.toggle('is-sheet-mode', layout === 'sheet');
  }
  const heightTitleEl = document.getElementById('settingListHeightTitle');
  if (heightTitleEl) {
    heightTitleEl.textContent = (layout === 'sheet') ? '시트 행 높이' : '리스트 높이';
  }
}

// [Modularized] Citation Format & Filename Builder functions moved to static/js/modules/citations.js
// ==========================================================================
// Full-Screen System Progress Overlay Helper (Guaranteed Top-Level Execution)
// ==========================================================================
async function pingWithTimeout(url = '/api/system/ping', timeoutMs = 1800) {
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    const res = await fetch(url, { cache: 'no-store', signal: controller.signal });
    clearTimeout(timer);
    return res;
  } catch (_) {
    return null;
  }
}

function showSystemProgressOverlay(title, desc) {
  const modal = document.getElementById('updateProgressModal');
  if (!modal) return;
  modal.classList.add('active');
  modal.style.display = 'flex';
  modal.style.opacity = '1';
  modal.style.pointerEvents = 'auto';

  if (window.lucide && typeof lucide.createIcons === 'function') {
    try { lucide.createIcons({ root: modal }); } catch (e) { }
  }

  const titleEl = document.getElementById('updateProgressTitle');
  if (titleEl) titleEl.textContent = title;

  const descEl = document.getElementById('updateProgressDesc');
  if (descEl) descEl.innerHTML = desc;

  const pillEl = document.getElementById('updateStatusPill');
  if (pillEl) pillEl.style.display = 'none';
}

function hideSystemProgressOverlay() {
  const modal = document.getElementById('updateProgressModal');
  if (!modal) return;
  modal.classList.remove('active');
  modal.style.display = 'none';
  modal.style.opacity = '0';
  modal.style.pointerEvents = 'none';
}



// ==========================================================================
// System Confirmation Modal (Update & Server Restart)
// ==========================================================================
let systemConfirmCallback = null;
let systemCancelCallback = null;
let systemAltCallback = null;
let _systemConfirmActive = false;
const _systemConfirmQueue = [];

function _drainSystemConfirmQueue() {
  if (_systemConfirmActive || _systemConfirmQueue.length === 0) return;
  const nextOpts = _systemConfirmQueue.shift();
  setTimeout(() => {
    if (!_systemConfirmActive) openSystemConfirmModal(nextOpts);
    else _systemConfirmQueue.unshift(nextOpts);
  }, 0);
}

function _sanitizeConfirmModalHtml(rawHtml) {
  try {
    const parser = new DOMParser();
    const doc = parser.parseFromString(`<div>${rawHtml}</div>`, 'text/html');
    const root = doc.body && doc.body.firstElementChild;
    if (!root) return '';
    const forbiddenTags = new Set(['script', 'iframe', 'object', 'embed', 'style', 'link', 'meta', 'form', 'base', 'svg', 'math']);
    const walk = (node) => {
      for (const child of Array.from(node.childNodes)) {
        if (child.nodeType === Node.ELEMENT_NODE) {
          const tag = child.tagName.toLowerCase();
          if (forbiddenTags.has(tag)) {
            child.remove();
            continue;
          }
          for (const attr of Array.from(child.attributes)) {
            const name = attr.name.toLowerCase();
            const val = String(attr.value || '').trim();
            if (name.startsWith('on') || name === 'srcdoc' || name === 'formaction') {
              child.removeAttribute(attr.name);
            } else if ((name === 'href' || name === 'src') && !/^(?:https?:\/\/|\/|#)/i.test(val)) {
              child.removeAttribute(attr.name);
            }
          }
          walk(child);
        }
      }
    };
    walk(root);
    return root.innerHTML;
  } catch (_) {
    return escapeHtml(String(rawHtml || ''));
  }
}

function openSystemConfirmModal(opts) {
  const { title, subtitle, body, confirmText = '확인', altText = null, cancelText = '취소', showCancel = true, confirmClass = 'btn-primary', altClass = 'btn-secondary', altPosition = 'right', allowHtml = true, onConfirm, onAlt, onCancel } = opts || {};
  if (!dom.systemConfirmModal) {
    if (typeof onConfirm === 'function') onConfirm();
    return;
  }
  if (_systemConfirmActive) {
    _systemConfirmQueue.push(opts);
    return;
  }
  _systemConfirmActive = true;
  if (dom.systemConfirmTitle) dom.systemConfirmTitle.textContent = title;
  if (dom.systemConfirmSubtitle) {
    if (subtitle) {
      dom.systemConfirmSubtitle.textContent = subtitle;
      dom.systemConfirmSubtitle.style.display = 'block';
    } else {
      dom.systemConfirmSubtitle.textContent = '';
      dom.systemConfirmSubtitle.style.display = 'none';
    }
  }
  if (dom.systemConfirmBody) {
    // SEC-09 + FE-13: Trust only sanitized structured HTML when allowHtml is enabled; fallback to textContent
    if (allowHtml && typeof body === 'string' && /<[a-z][\s\S]*>/i.test(body)) {
      dom.systemConfirmBody.innerHTML = _sanitizeConfirmModalHtml(body);
    } else {
      dom.systemConfirmBody.textContent = body || '';
    }
  }
  if (dom.btnProceedSystemConfirm) {
    dom.btnProceedSystemConfirm.textContent = confirmText;
    dom.btnProceedSystemConfirm.className = `btn ${confirmClass}`;
  }
  if (dom.btnCancelSystemConfirm) {
    dom.btnCancelSystemConfirm.textContent = cancelText;
    dom.btnCancelSystemConfirm.style.display = showCancel ? 'inline-flex' : 'none';
  }
  const btnAlt = dom.btnAltSystemConfirm || document.getElementById('btnAltSystemConfirm');
  if (btnAlt) {
    if (altText) {
      btnAlt.textContent = altText;
      btnAlt.className = `btn ${altClass}${altPosition === 'left' ? ' modal-btn-left' : ''}`;
      btnAlt.style.display = 'inline-flex';
    } else {
      btnAlt.className = 'btn btn-secondary';
      btnAlt.style.display = 'none';
    }
  }
  systemConfirmCallback = onConfirm;
  systemAltCallback = onAlt;
  systemCancelCallback = onCancel;
  dom.systemConfirmModal.classList.add('active');
  dom.systemConfirmModal.style.display = 'flex';
  dom.systemConfirmModal.style.opacity = '1';
  dom.systemConfirmModal.style.pointerEvents = 'auto';
  trapModalFocus(dom.systemConfirmModal);
}

function closeSystemConfirmModal(isConfirmed = false) {
  if (!dom.systemConfirmModal) return;
  releaseModalFocus(dom.systemConfirmModal);
  dom.systemConfirmModal.classList.remove('active');
  dom.systemConfirmModal.style.display = 'none';
  dom.systemConfirmModal.style.opacity = '0';
  dom.systemConfirmModal.style.pointerEvents = 'none';
  const cancelCb = systemCancelCallback;
  systemConfirmCallback = null;
  systemCancelCallback = null;
  systemAltCallback = null;
  _systemConfirmActive = false;
  const btnAlt = dom.btnAltSystemConfirm || document.getElementById('btnAltSystemConfirm');
  if (btnAlt) btnAlt.style.display = 'none';
  if (!isConfirmed && typeof cancelCb === 'function') {
    cancelCb();
  }
  _drainSystemConfirmQueue();
}

function confirmAsync({ title, subtitle = '', body, message = '', confirmText = '확인', cancelText = '취소', confirmClass = 'btn-primary' }) {
  const content = body !== undefined ? body : (message ? `<p style="white-space: pre-line; line-height: 1.6; margin: 0; color: var(--text-main); font-size: 0.95rem;">${escapeHtml(message)}</p>` : '');
  return new Promise((resolve) => {
    openSystemConfirmModal({
      title,
      subtitle,
      body: content,
      confirmText,
      cancelText,
      showCancel: true,
      confirmClass,
      onConfirm: () => resolve(true),
      onCancel: () => resolve(false)
    });
  });
}

function promptSubcollectionDownloadAsync({ title, subtitle = '', body }) {
  return new Promise((resolve) => {
    openSystemConfirmModal({
      title,
      subtitle,
      body,
      confirmText: '하위 컬렉션 포함',
      altText: '직속 논문만',
      cancelText: '취소',
      confirmClass: 'btn-primary',
      altClass: 'btn-secondary',
      onConfirm: () => resolve('sub'),
      onAlt: () => resolve('direct'),
      onCancel: () => resolve('cancel')
    });
  });
}

function alertAsync({ title, subtitle = '', body, message = '', confirmText = '확인', confirmClass = 'btn-primary' }) {
  const content = body !== undefined ? body : (message ? `<p style="white-space: pre-line; line-height: 1.6; margin: 0; color: var(--text-main); font-size: 0.95rem;">${escapeHtml(message)}</p>` : '');
  return new Promise((resolve) => {
    openSystemConfirmModal({
      title,
      subtitle,
      body: content,
      confirmText,
      showCancel: false,
      confirmClass,
      onConfirm: () => resolve(true),
      onCancel: () => resolve(true)
    });
  });
}

function handleLibraryMismatchConflict(errData) {
  // 다중 서재 동시 서빙: 409 LIBRARY_MISMATCH 는 이 창의 서재가 삭제·이동되었거나 더 이상 열 수 없는 예외 상태다.
  if (typeof window.handleLibraryUnavailable === 'function') {
    window.handleLibraryUnavailable('not_found', {
      fromConflict: true,
      fallbackLibraryId: (errData && errData.current_library_id) || '',
      fallbackLibraryPath: (errData && errData.current_library_path) || ''
    });
    return;
  }
  if (typeof showToast === 'function') {
    showToast('현재 서재를 찾을 수 없어 새로고침합니다.', 'warning');
  }
  setTimeout(() => { window.location.reload(); }, 400);
}

function initSystemConfirmListeners() {
  if (dom.closeSystemConfirmModalBtn) {
    dom.closeSystemConfirmModalBtn.addEventListener('click', () => closeSystemConfirmModal(false));
  }
  if (dom.btnCancelSystemConfirm) {
    dom.btnCancelSystemConfirm.addEventListener('click', () => closeSystemConfirmModal(false));
  }
  const btnAlt = dom.btnAltSystemConfirm || document.getElementById('btnAltSystemConfirm');
  if (btnAlt) {
    btnAlt.addEventListener('click', () => {
      const cb = systemAltCallback;
      closeSystemConfirmModal(true);
      if (typeof cb === 'function') {
        cb();
      }
    });
  }
  if (dom.btnProceedSystemConfirm) {
    dom.btnProceedSystemConfirm.addEventListener('click', () => {
      const cb = systemConfirmCallback;
      closeSystemConfirmModal(true);
      if (typeof cb === 'function') {
        cb();
      }
    });
  }
  setupBackdropDismiss(dom.systemConfirmModal, () => closeSystemConfirmModal(false));
}

function confirmLeaveSettingsIfDirty(onConfirmLeave) {
  if (window.SettingsSidePanel && typeof window.SettingsSidePanel.isDirty === 'function' && window.SettingsSidePanel.isDirty()) {
    window.SettingsSidePanel.requestClose(() => {
      if (typeof onConfirmLeave === 'function') {
        onConfirmLeave();
      }
    });
    return false;
  }
  if (typeof onConfirmLeave === 'function') {
    onConfirmLeave();
  }
  return true;
}

function navigateBackFromSettings() {
  if (typeof global.exitManagementView === 'function') {
    global.exitManagementView();
    return;
  }
  const prevView = (state.previousView === 'detail' || (state.previousLibraryHash && state.previousLibraryHash.startsWith('#paper-')))
    ? 'detail'
    : 'library';
  switchView(prevView, false);
}

function handleExitSettingsView() {
  if (typeof global.exitManagementView === 'function') {
    global.exitManagementView();
    return;
  }
  confirmLeaveSettingsIfDirty(() => {
    rollbackThemePreview();
    navigateBackFromSettings();
  });
}

function resetSingleSection(section) {
  let recentHighlightDirty = false;
  switch (section) {
    case 'library-browsing':
      // 서재 이름은 '보는 방식'이 아니라 이 서재가 누구인지를 나타내는 값이라 기본값 복원에서 건드리지 않는다 (v0.10.1)
      if (dom.settingIncludeSubcollectionsSegment) {
        dom.settingIncludeSubcollectionsSegment.querySelectorAll('.btn-segment').forEach(btn => {
          const bMode = btn.dataset.includeSub || 'on';
          btn.classList.toggle('active', bMode === 'on');
        });
      }
      if (dom.settingHiddenPapersSegment) {
        dom.settingHiddenPapersSegment.querySelectorAll('.btn-segment').forEach(btn => {
          const bMode = btn.dataset.hiddenMode || btn.dataset.value || 'off';
          btn.classList.toggle('active', bMode === 'off');
        });
      }
      try { localStorage.setItem('paperdana_shelf_dblclick_action', 'read'); } catch (e) { }
      if (typeof window.syncShelfDblclickActionUI === 'function') {
        window.syncShelfDblclickActionUI('read');
      }
      showToast('[서재 탐색] 기본값 복원 완료', 'info');
      break;

    case 'recent-read':
      if (dom.settingRecentReadDaysSegment) {
        dom.settingRecentReadDaysSegment.querySelectorAll('.btn-segment').forEach(btn => {
          btn.classList.toggle('active', btn.dataset.days === '7');
        });
      }
      showToast('[최근 읽음] 기본값 복원 완료', 'info');
      break;

    case 'formats':
      if (!state.settings) state.settings = {};
      state.settings.active_citation_format = 'preset_default';
      state.settings.active_filename_format = 'preset_default';
      if (typeof renderCitationSettingsSection === 'function') renderCitationSettingsSection();
      if (typeof renderFilenameSettingsSection === 'function') renderFilenameSettingsSection();
      showToast('[표준 형식] 기본값 복원 완료', 'info');
      break;

    case 'markers':
      if (dom.settingMarkerStar) dom.settingMarkerStar.value = '';
      if (dom.settingMarkerHeart) dom.settingMarkerHeart.value = '';
      if (dom.settingMarkerCircle) dom.settingMarkerCircle.value = '';
      if (dom.settingMarkerCross) dom.settingMarkerCross.value = '';
      if (dom.settingMarkerCheck) dom.settingMarkerCheck.value = '';
      if (dom.settingMarkerMemo) dom.settingMarkerMemo.value = '';
      if (dom.settingMarkerAttachment) dom.settingMarkerAttachment.value = '';
      if (dom.settingMarkerMissing) dom.settingMarkerMissing.value = '';
      showToast('[마커 레이블] 기본값 복원 완료', 'info');
      break;

    case 'app-theme':
      if (dom.settingAppThemeSegment) {
        dom.settingAppThemeSegment.querySelectorAll('.btn-segment').forEach(btn => {
          btn.classList.toggle('active', toDomThemeId(btn.dataset.theme) === 'light');
        });
      }
      if (dom.settingAppThemeStyle) {
        if (typeof syncThemeStyleOptions === 'function') syncThemeStyleOptions('light');
        dom.settingAppThemeStyle.value = 'latte';
      }
      applyThemeStyle('latte', true, 'light');
      if (typeof window.applyMarkerPaletteMode === 'function') {
        window.applyMarkerPaletteMode('colorful', true);
      }
      if (dom.settingInvertDarkThumbnails) {
        dom.settingInvertDarkThumbnails.checked = true;
      }
      const rstInvOn = document.getElementById('btnInvertDarkThumbnailsOn');
      const rstInvOff = document.getElementById('btnInvertDarkThumbnailsOff');
      if (rstInvOn) rstInvOn.classList.add('active');
      if (rstInvOff) rstInvOff.classList.remove('active');
      document.documentElement.setAttribute('data-dark-thumbnail-invert', 'true');
      try {
        localStorage.setItem('paperdana_dark_thumbnail_invert', 'true');
      } catch (e) { }
      // 배경 질감은 기본값이 "꺼짐"이므로 다른 항목과 방향이 반대다.
      if (dom.settingTexturePreset) dom.settingTexturePreset.value = TEXTURE_NONE;
      applyTextureValue(TEXTURE_NONE, false);
      // 적용 표면도 "모두 켜짐"이 기본값이다 (저장된 끈 표면 목록을 비운다).
      setTextureScopeOff(new Set());
      applyTextureScope();
      // 강도도 "보통"이 기본값이다 (저장 키를 지워 기본 상태로 되돌린다).
      setTextureStrength(TEXTURE_STRENGTH_DEFAULT);
      applyTheme('light', true);
      showToast('[테마 및 스타일] 기본값 복원 완료', 'info');
      break;

    case 'search':
      // 검색 범위 복원 (본문도) — 검색창 세그먼트와 같은 값 (261108 PDF 인덱싱 계획 §7.1, v0.10.1 '검색' 섹션 신설)
      if (typeof setSearchScope === 'function') setSearchScope('all', { reload: !!state.searchQuery });
      showToast('[검색] 기본값 복원 완료', 'info');
      break;

    case 'sidebar':
      if (typeof window.setSidebarStage === 'function') {
        window.setSidebarStage(1);
      }
      if (typeof window.setRightSidebarHidden === 'function') {
        window.setRightSidebarHidden(false);
      }
      document.documentElement.removeAttribute('data-mini-rail');
      document.documentElement.removeAttribute('data-mini-rail-btn');
      try {
        localStorage.removeItem('paperdana_mini_rail');
        localStorage.removeItem('paperdana_mini_rail_btn');
      } catch (e) { }
      // 펼친 오른쪽 사이드바 너비 = 380px (v0.10.64)
      if (window.RightSidebarWidth) window.RightSidebarWidth.reset();
      if (dom.settingLeftSidebarSegment) {
        dom.settingLeftSidebarSegment.querySelectorAll('.btn-segment').forEach(b => {
          b.classList.toggle('active', Number(b.dataset.stage) === 1);
        });
      }
      if (dom.settingRightSidebarSegment) {
        dom.settingRightSidebarSegment.querySelectorAll('.btn-segment').forEach(b => {
          b.classList.toggle('active', b.dataset.mode === 'mini');
        });
      }
      // 기본값 = 켜짐 (v0.10.1). 저장값을 지우면 '꺼짐이라고 적혀 있지 않음' = 켜짐이 된다
      try { localStorage.removeItem('paperdana_auto_expand_right_sidebar'); } catch (e) { }
      if (typeof state !== 'undefined' && state) {
        state.autoExpandRightSidebar = true;
        state.isRightSidebarAutoPeeking = false;
        state.prevRightSidebarStageBeforeAutoPeek = null;
      }
      if (dom.settingAutoExpandRightSidebarSegment) {
        dom.settingAutoExpandRightSidebarSegment.querySelectorAll('.btn-segment').forEach(b => {
          b.classList.toggle('active', b.dataset.autoExpand === 'true');
        });
      }
      if (dom.settingMiniRailSegment) {
        dom.settingMiniRailSegment.querySelectorAll('.btn-segment').forEach(b => {
          b.classList.toggle('active', (b.dataset.miniRail || 'normal') === 'normal');
        });
      }
      if (typeof window.applyMiniRailBtnSize === 'function') {
        window.applyMiniRailBtnSize('md', false);
      }
      if (typeof window.resetRailButtonSettings === 'function') {
        window.resetRailButtonSettings();
      }
      if (typeof window.repositionCapsules === 'function') {
        window.repositionCapsules();
      }
      if (typeof window.updateQuickSidebarFABUI === 'function') {
        window.updateQuickSidebarFABUI();
      }
      showToast('[사이드바] 기본값 복원 완료', 'info');
      break;

    case 'topbar':
      try {
        localStorage.removeItem('paperdana_topbar_mode');
        localStorage.removeItem('paperdana_topbar_prev_active');
      } catch (e) { }
      if (window.PaperdanaTopBar && typeof window.PaperdanaTopBar.setMode === 'function') {
        window.PaperdanaTopBar.setMode('on', true);
      } else {
        document.documentElement.removeAttribute('data-topbar-mode');
        const restoreFab = document.getElementById('topbarRestoreFAB');
        if (restoreFab) restoreFab.hidden = true;
      }
      if (dom.settingTopBarModeSegment) {
        dom.settingTopBarModeSegment.querySelectorAll('.btn-segment').forEach(b => {
          b.classList.toggle('active', b.dataset.topbarMode === 'on');
        });
      }
      showToast('[상단 도킹바] 기본값 복원 완료', 'info');
      break;

    case 'tabbar':
      try {
        localStorage.removeItem('paperdana_tabbar_hidden');
        localStorage.removeItem('paperdana_tabbar_label_mode');
      } catch (e) { }
      if (window.WorkspaceTabs && typeof window.WorkspaceTabs.setTabBarHidden === 'function') {
        window.WorkspaceTabs.setTabBarHidden(false, true);
      } else {
        document.documentElement.removeAttribute('data-tabbar-hidden');
        const restoreFab = document.getElementById('tabbarRestoreFAB');
        if (restoreFab) restoreFab.hidden = true;
      }
      if (window.WorkspaceTabs && typeof window.WorkspaceTabs.setTabBarLabelMode === 'function') {
        window.WorkspaceTabs.setTabBarLabelMode('full', true);
      } else {
        document.documentElement.removeAttribute('data-tabbar-label-mode');
      }
      if (dom.settingTabBarStateSegment) {
        dom.settingTabBarStateSegment.querySelectorAll('.btn-segment').forEach(b => {
          b.classList.toggle('active', b.dataset.tabbarState === 'visible');
        });
      }
      if (dom.settingTabBarLabelModeSegment) {
        dom.settingTabBarLabelModeSegment.querySelectorAll('.btn-segment').forEach(b => {
          b.classList.toggle('active', b.dataset.tabbarLabelMode === 'full');
        });
      }
      showToast('[하단 탭 바] 기본값 복원 완료', 'info');
      break;

    case 'view-layout':
      // 1) 기본 보기 형식 복원 (카드형)
      if (dom.settingViewLayoutSegment) {
        dom.settingViewLayoutSegment.querySelectorAll('.btn-segment').forEach(btn => {
          btn.classList.toggle('active', btn.dataset.layout === 'card');
        });
      }
      try { localStorage.setItem('paperdana_view_layout', 'card'); } catch (e) { }
      if (state.settings) state.settings.view_layout = 'card';
      if (window.SheetView) window.SheetView.resetConfig();

      // 2) 카드 크기 및 리스트 너비 복원 (보통)
      if (dom.settingCardSizeSegment) {
        dom.settingCardSizeSegment.querySelectorAll('.btn-segment').forEach(btn => {
          btn.classList.toggle('active', btn.dataset.size === 'medium');
        });
      }
      try { localStorage.setItem('paperdana_card_size', 'medium'); } catch (e) { }
      if (state.settings) state.settings.card_size = 'medium';

      if (typeof applyListContentWidth === 'function') {
        applyListContentWidth('medium', true);
      }
      if (state.settings) state.settings.list_width = 'medium';
      if (typeof applySheetContentWidth === 'function') {
        applySheetContentWidth('medium', true);
      }
      if (state.settings) state.settings.sheet_width = 'medium';
      if (typeof applyListRowHeight === 'function') {
        applyListRowHeight('medium', true);
      }
      if (state.settings) state.settings.list_row_height = 'medium';

      // 3) 표지 썸네일 비율 복원 (보통)
      if (dom.settingThumbnailHeightSegment) {
        dom.settingThumbnailHeightSegment.querySelectorAll('.btn-segment').forEach(btn => {
          btn.classList.toggle('active', btn.dataset.height === 'medium');
        });
      }
      try { localStorage.setItem('paperdana_thumbnail_height', 'medium'); } catch (e) { }
      if (state.settings) state.settings.thumbnail_height = 'medium';

      // 4) 카드 노출 서지 정보 4종 모두 복원 (전체 체크)
      if (dom.chkDisplayThumbnail) dom.chkDisplayThumbnail.checked = true;
      if (dom.settingShowAuthor) dom.settingShowAuthor.checked = true;
      if (dom.settingShowYear) dom.settingShowYear.checked = true;
      if (dom.settingShowJournal) dom.settingShowJournal.checked = true;
      if (dom.settingThumbSizeSection) dom.settingThumbSizeSection.classList.remove('disabled');
      try {
        localStorage.setItem('paperdana_card_display', JSON.stringify({
          show_thumbnail: true,
          show_author: true,
          show_year: true,
          show_journal: true
        }));
      } catch (e) { }
      if (state.settings) {
        state.settings.card_display = {
          show_thumbnail: true,
          show_author: true,
          show_year: true,
          show_journal: true
        };
      }

      // 5) 최근 추가된 글 강조 복원 (켜기 / 5분)
      recentHighlightDirty = Boolean(
        state.settings && (
          state.settings.highlight_recent_papers === false ||
          (state.settings.recent_papers_threshold !== undefined && Number(state.settings.recent_papers_threshold) !== 300)
        )
      );
      if (dom.settingHighlightRecentSegment) {
        dom.settingHighlightRecentSegment.querySelectorAll('.btn-segment').forEach(btn => {
          btn.classList.toggle('active', btn.dataset.recent === 'on');
        });
      }
      if (dom.settingRecentThresholdSegment) {
        dom.settingRecentThresholdSegment.querySelectorAll('.btn-segment').forEach(btn => {
          btn.classList.toggle('active', btn.dataset.seconds === '300');
        });
      }
      if (dom.settingRecentThresholdRow) {
        dom.settingRecentThresholdRow.style.display = '';
      }
      if (state.settings) {
        state.settings.highlight_recent_papers = true;
        state.settings.recent_papers_threshold = 300;
      }

      // 6) 서가 정렬 순서 복원 (발행연도 최신순)
      if (dom.settingDefaultSort) dom.settingDefaultSort.value = 'year_desc';
      try { localStorage.setItem('paperdana_default_sort', 'year_desc'); } catch (e) { }
      if (state.settings) state.settings.default_sort = 'year_desc';

      // 7) 상세 페이지 너비 복원 (보통). 상세 전용 · 기기별(localStorage) 값이다 (v0.10.1: '상세 보기' 섹션을 합침)
      if (dom.settingDetailWidthSegment) {
        dom.settingDetailWidthSegment.querySelectorAll('.btn-segment').forEach(btn => {
          btn.classList.toggle('active', btn.dataset.width === 'medium');
        });
      }
      applyDetailContentWidth('medium', true);
      if (state.settings) state.settings.detail_content_width = 'medium';

      applySettings();
      if (state.papers) renderGrid(state.papers);
      syncDesignLayoutOptionsVisibility('card');
      updateQuickViewFABUI();
      showToast('[보기] 기본값 복원 완료', 'info');
      break;

    case 'pdf-reader':
      // PDF 메모 자동 열기 복원 (끄기). 서가 정렬 순서는 v0.10.1 부터 '보기' 섹션 복원이 맡는다 (행이 그 섹션에 있다)
      try { localStorage.setItem('paperdana_reader_auto_notes', 'false'); } catch (e) { }
      const rstBtnOn = document.getElementById('btnReaderAutoNotesOn');
      const rstBtnOff = document.getElementById('btnReaderAutoNotesOff');
      if (rstBtnOn && rstBtnOff) {
        rstBtnOff.classList.add('active');
        rstBtnOn.classList.remove('active');
      }
      showToast('[PDF 리더] 기본값 복원 완료', 'info');
      break;

    case 'fulltext-index':
      // 261108 PDF 인덱싱 계획 §7.5: '색인 사용 = 켜기' 하나만 되돌린다 (재색인·파일 삭제 없음)
      if (window.FulltextSettings) window.FulltextSettings.reset();
      showToast('[PDF 본문 색인] 기본값 복원 완료', 'info');
      break;

    case 'always-rescan-refresh':
      if (dom.settingAlwaysRescanRefreshSegment) {
        dom.settingAlwaysRescanRefreshSegment.querySelectorAll('.btn-segment').forEach(btn => {
          const bMode = btn.dataset.rescan || 'off';
          btn.classList.toggle('active', bMode === 'off');
        });
      }
      if (dom.settingOpenInAppWindowSegment) {
        dom.settingOpenInAppWindowSegment.querySelectorAll('.btn-segment').forEach(btn => {
          btn.classList.toggle('active', btn.dataset.appWindow === 'on');
        });
      }
      if (dom.settingCloseBehaviorSegment) {
        const defClose = state.defaultCloseBehavior === 'tray' ? 'tray' : 'exit';
        dom.settingCloseBehaviorSegment.querySelectorAll('.btn-segment').forEach(btn => {
          btn.classList.toggle('active', btn.dataset.closeBehavior === defClose);
        });
      }
      syncCloseBehaviorRowState(true);
      showToast('[앱 동작 방식] 기본값 복원 완료', 'info');
      break;

    case 'telemetry':
      if (dom.settingTelemetrySegment) {
        dom.settingTelemetrySegment.querySelectorAll('.btn-segment').forEach(btn => {
          const isOn = (btn.dataset.telemetry === 'on');
          btn.classList.toggle('active', isOn);
        });
      }
      showToast('[익명 사용 통계] 기본값 복원 완료', 'info');
      break;

    case 'server-port':
      if (dom.settingServerPort) dom.settingServerPort.value = 8282;
      if (dom.portCheckFeedback) {
        dom.portCheckFeedback.innerHTML = `<span class="port-hint">[네트워크 및 접속] - 기본값 복원 (8282)</span>`;
      }
      showToast('[네트워크] 기본값 복원 완료 (8282)', 'info');
      break;

    case 'attachment-limits':
      const inWarn = document.getElementById('inputRangeWarning');
      const inBlock = document.getElementById('inputRangeBlock');
      if (inWarn) inWarn.value = 50;
      if (inBlock) inBlock.value = 100;
      if (typeof updateDualRangeUI === 'function') updateDualRangeUI();
      showToast('[연결 문서] 기본값 복원 완료', 'info');
      break;
  }
  const serverBackedSections = new Set([
    'library-browsing',
    'recent-read',
    'markers',
    'formats',
    'fulltext-index',
    'always-rescan-refresh',
    'server-port',
    'telemetry',
    'attachment-limits'
  ]);
  if (serverBackedSections.has(section)) {
    triggerAutoSaveSettings(0);
  } else if (section === 'view-layout' && recentHighlightDirty && typeof savePartialSettings === 'function') {
    savePartialSettings({ highlight_recent_papers: true, recent_papers_threshold: 300 });
  }
}

function resetTabSettings(tabKey) {
  if (tabKey === 'panelDisplay') {
    openSystemConfirmModal({
      title: '화면 보기 설정 기본값 복원',
      subtitle: '',
      body: '화면 보기 탭의 모든 설정을 기본값으로 되돌릴까요?',
      confirmText: '전체 기본값 복원',
      confirmClass: 'btn-danger',
      onConfirm: () => {
        resetSingleSection('app-theme');
        resetSingleSection('view-layout');
        resetSingleSection('search');
        resetSingleSection('sidebar');
        resetSingleSection('pdf-reader');
        showToast('화면 보기 설정 전체 초기화 완료', 'info');
      }
    });
  } else if (tabKey === 'panelLibrary') {
    openSystemConfirmModal({
      title: '서재 규칙 설정 기본값 복원',
      subtitle: '',
      body: '서재 규칙 탭의 모든 설정을 기본값으로 되돌릴까요?',
      confirmText: '전체 기본값 복원',
      confirmClass: 'btn-danger',
      onConfirm: () => {
        resetSingleSection('library-browsing');
        resetSingleSection('recent-read');
        resetSingleSection('markers');
        resetSingleSection('formats');
        resetSingleSection('attachment-limits');
        triggerAutoSaveSettings(0);
        showToast('서재 규칙 설정 전체 초기화 완료', 'info');
      }
    });
  }
}


async function checkPortAvailability() {
  if (!dom.settingServerPort) return;
  const port = parseInt(dom.settingServerPort.value, 10);
  if (isNaN(port) || port < 1024 || port > 65535) {
    if (dom.portCheckFeedback) {
      dom.portCheckFeedback.innerHTML = `<span class="port-status-err">${lucideIcon('triangle-alert', 'width="14" height="14" style="vertical-align: -2px; margin-right: 4px;"')}1024에서 65535 사이의 유효한 포트 번호를 입력하세요.</span>`;
    }
    return;
  }

  if (dom.portCheckFeedback) {
    dom.portCheckFeedback.innerHTML = `<span class="port-hint">포트 사용 가능 여부 확인 중...</span>`;
  }

  try {
    const res = await fetch(`/api/settings/check-port?port=${port}`);
    if (res.ok) {
      const data = await res.json();
      if (dom.portCheckFeedback) {
        if (data.is_current) {
          dom.portCheckFeedback.innerHTML = `<span class="port-status-ok">${lucideIcon('check', 'width="14" height="14" style="vertical-align: -2px; margin-right: 4px;"')}${escapeHtml(data.message)}</span>`;
        } else if (data.available) {
          dom.portCheckFeedback.innerHTML = `<span class="port-status-ok">${lucideIcon('check', 'width="14" height="14" style="vertical-align: -2px; margin-right: 4px;"')}포트 ${port}번은 사용 가능합니다.</span>`;
        } else {
          dom.portCheckFeedback.innerHTML = `<span class="port-status-err">${lucideIcon('x', 'width="14" height="14" style="vertical-align: -2px; margin-right: 4px;"')}포트 ${port}번은 이미 다른 프로그램에서 사용 중입니다.</span>`;
        }
      }
    } else {
      const err = await res.json().catch(() => ({}));
      if (dom.portCheckFeedback) {
        dom.portCheckFeedback.innerHTML = `<span class="port-status-err">${lucideIcon('triangle-alert', 'width="14" height="14" style="vertical-align: -2px; margin-right: 4px;"')}${escapeHtml(err.detail || '확인 실패')}</span>`;
      }
    }
  } catch (e) {
    if (dom.portCheckFeedback) {
      dom.portCheckFeedback.innerHTML = `<span class="port-status-err">${lucideIcon('triangle-alert', 'width="14" height="14" style="vertical-align: -2px; margin-right: 4px;"')}애플리케이션 통신 중 오류가 발생했습니다.</span>`;
    }
  }
}

async function loadNetworkInfo() {
  const netServerLanIpText = document.getElementById('netServerLanIpText');
  const netServerWanIpText = document.getElementById('netServerWanIpText');
  const netClientLanIpText = document.getElementById('netClientLanIpText');
  const netClientWanIpText = document.getElementById('netClientWanIpText');
  const netConnectionStatusBadge = document.getElementById('netConnectionStatusBadge');
  const sysRemoteAccessBadge = document.getElementById('sysRemoteAccessBadge');
  const sysRemoteAuthBadge = document.getElementById('sysRemoteAuthBadge');
  const sysRemoteAccessIcon = document.getElementById('sysRemoteAccessIcon');
  const btnOpenRemoteConfigModal = document.getElementById('btnOpenRemoteConfigModal');
  const sysMobileUrlText = document.getElementById('sysMobileUrlText');
  if (!netServerLanIpText && !netClientLanIpText) return;

  try {
    const res = await fetch('/api/system/network-info');
    if (!res.ok) throw new Error('네트워크 정보 조회 실패');
    const data = await res.json();
    let serverLan = data.server_lan_ip || data.server_ip || '127.0.0.1';
    let serverWan = data.server_wan_ip || '확인 불가';
    let clientLan = data.client_lan_ip || data.client_ip || '127.0.0.1';
    let clientWan = data.client_wan_ip || serverWan;

    const isSamePc = data.connection_type === 'same_pc';
    const isSameNetwork = data.connection_type === 'same_network';

    // 1. 서버 IP: 기준점이므로 모두 main으로 통일 (에러/오류일 때만 color-error)
    if (netServerLanIpText) {
      if (serverLan.includes('오류')) {
        serverLan = '오류: 확인 불가';
        netServerLanIpText.textContent = serverLan;
        netServerLanIpText.className = 'net-ip-val color-error';
      } else {
        netServerLanIpText.textContent = serverLan;
        netServerLanIpText.className = 'net-ip-val color-main';
      }
    }

    if (netServerWanIpText) {
      if (serverWan.includes('오류') || serverWan.includes('오프라인') || serverWan === '확인 불가') {
        serverWan = '오류: 확인 불가';
        netServerWanIpText.textContent = serverWan;
        netServerWanIpText.className = 'net-ip-val color-error';
      } else {
        netServerWanIpText.textContent = serverWan;
        netServerWanIpText.className = 'net-ip-val color-main';
      }
    }

    // 2. 기기 IP: 서버 IP와 차이가 있을 때만 색상으로 강조
    // - 동일하면: main
    // - 내부만 다르고 동일 네트워크: 내부만 세컨더리(color-lan), 외부는 main
    // - 외부 접속: 외부 앰버(color-wan), 내부 사설 IP는 확인 불가(color-wan)
    // - 에러/오류일 경우만: '오류: 확인 불가'(color-error)
    const isExternal = data.connection_type === 'external';
    if (netClientLanIpText) {
      if (isExternal || clientLan === '확인 불가') {
        clientLan = '확인 불가';
        netClientLanIpText.textContent = clientLan;
        netClientLanIpText.className = 'net-ip-val color-wan';
      } else if (clientLan.includes('오류') || clientLan === '알 수 없음') {
        clientLan = '오류: 확인 불가';
        netClientLanIpText.textContent = clientLan;
        netClientLanIpText.className = 'net-ip-val color-error';
      } else {
        netClientLanIpText.textContent = clientLan;
        if (isSamePc) {
          netClientLanIpText.className = 'net-ip-val color-main';
        } else if (isSameNetwork) {
          netClientLanIpText.className = 'net-ip-val color-lan';
        } else {
          netClientLanIpText.className = 'net-ip-val color-error';
        }
      }
    }

    if (netClientWanIpText) {
      if (clientWan.includes('오류') || clientWan === '확인 불가') {
        clientWan = '오류: 확인 불가';
        netClientWanIpText.textContent = clientWan;
        netClientWanIpText.className = 'net-ip-val color-error';
      } else if (clientWan.includes('비공개') || clientWan.includes('내부망')) {
        netClientWanIpText.textContent = clientWan;
        netClientWanIpText.className = 'net-ip-val color-muted';
      } else {
        netClientWanIpText.textContent = clientWan;
        if (isSamePc || isSameNetwork) {
          netClientWanIpText.className = 'net-ip-val color-main';
        } else {
          netClientWanIpText.className = 'net-ip-val color-wan';
        }
      }
    }

    // 3. 기기 접속 상태 배지 (텍스트만 표시)
    if (netConnectionStatusBadge) {
      netConnectionStatusBadge.className = 'net-status-badge ' + (data.badge_class || '');
      netConnectionStatusBadge.innerHTML = `<span>${escapeHtml(data.connection_label || '확인 완료')}</span>`;
    }

    // 4. 원격 접속 요약 행 (같은 네트워크 접속, 접근 권한)
    const setSummaryBadge = (el, text, color) => {
      if (!el) return;
      el.style.color = color;
      el.style.background = 'transparent';
      el.style.border = 'none';
      el.innerHTML = `<span>${escapeHtml(text)}</span>`;
    };
    const allowLan = Boolean(state.settings?.allow_lan_direct !== undefined ? state.settings.allow_lan_direct : data.is_firewall_allowed);
    const allowNoAuth = Boolean(state.settings?.allow_remote_no_auth);
    const isArchiveMode = Boolean(state.settings?.remote_archive_mode);
    const keyCount = Number(state.settings?.access_keys_count || 0);

    setSummaryBadge(
      sysRemoteAccessBadge,
      allowLan ? '허용' : '허용 안 함',
      allowLan ? 'var(--accent-secondary)' : 'var(--accent-blue)'
    );

    const policyLabel = !allowNoAuth
      ? '비공개'
      : (isArchiveMode ? '열람 공개' : '전체 허용');
    const policyText = keyCount > 0 ? `${policyLabel} (키 ${keyCount}개)` : policyLabel;
    const policyColor = (!allowNoAuth || isArchiveMode)
      ? 'var(--accent-blue)'
      : 'var(--warning-amber-text)';
    setSummaryBadge(sysRemoteAuthBadge, policyText, policyColor);

    const isExternalConnection = (data.connection_type === 'external') || serverLan.includes('비공개');
    const sysNetworkUrlLabel = document.getElementById('sysNetworkUrlLabel');
    let fullRemoteUrl = '';
    if (isExternalConnection) {
      if (sysNetworkUrlLabel) sysNetworkUrlLabel.textContent = '외부 네트워크 접속 주소';
      fullRemoteUrl = window.location.origin;
    } else {
      if (sysNetworkUrlLabel) sysNetworkUrlLabel.textContent = '동일 네트워크 접속 주소';
      fullRemoteUrl = `http://${serverLan}:${data.server_port}`;
    }
    if (sysMobileUrlText) {
      sysMobileUrlText.textContent = fullRemoteUrl;
    }

    const remoteUrlBadgeWrap = document.getElementById('remoteUrlBadgeWrap');
    if (remoteUrlBadgeWrap) {
      remoteUrlBadgeWrap.removeAttribute('title');
    }

    const btnCopyRemoteUrl = document.getElementById('btnCopyRemoteUrl');
    if (btnCopyRemoteUrl && !btnCopyRemoteUrl.dataset.bound) {
      btnCopyRemoteUrl.dataset.bound = 'true';
      btnCopyRemoteUrl.addEventListener('click', () => {
        const textToCopy = sysMobileUrlText ? sysMobileUrlText.textContent : fullRemoteUrl;
        if (navigator.clipboard && navigator.clipboard.writeText) {
          navigator.clipboard.writeText(textToCopy).then(() => {
            showToast('원격 접속 주소 복사 완료', 'success');
          }).catch(() => {
            showToast('클립보드 복사 실패', 'error');
          });
        }
      });
    }

    if (btnOpenRemoteConfigModal && !btnOpenRemoteConfigModal.dataset.bound) {
      btnOpenRemoteConfigModal.dataset.bound = 'true';
      btnOpenRemoteConfigModal.addEventListener('click', () => {
        openRemoteAccessConfigModal();
      });
    }

  } catch (err) {
    const setError = (el) => {
      if (el) {
        el.textContent = '오류: 확인 불가';
        el.className = 'net-ip-val color-error';
      }
    };
    setError(netServerLanIpText);
    setError(netServerWanIpText);
    setError(netClientLanIpText);
    setError(netClientWanIpText);
    if (netConnectionStatusBadge) {
      netConnectionStatusBadge.innerHTML = `<span style="color:var(--accent-red)">오류: ${escapeHtml(err.message)}</span>`;
    }
    [sysRemoteAccessBadge, sysRemoteAuthBadge].forEach(el => {
      if (el) el.innerHTML = `<span style="color:var(--accent-red)">확인 불가</span>`;
    });
  } finally {
    loadConnectedDevices();
  }
}

async function loadConnectedDevices() {
  // Lucide icons referenced dynamically for connected devices:
  // lucideIcon('tablet') lucideIcon('smartphone') lucideIcon('monitor') lucideIcon('unplug')
  const listBody = document.getElementById('connectedDevicesList');
  const countBadge = document.getElementById('connectedDevicesCountBadge');
  if (!listBody) return;

  try {
    const res = await fetch('/api/system/connected-devices');
    if (!res.ok) throw new Error('기기 목록 조회 실패');
    const data = await res.json();
    const devices = data.devices || [];

    // Helper: Determine online status reliably even if backend hasn't been restarted
    const checkOnline = (d) => {
      if (typeof d.is_online === 'boolean') return d.is_online;
      if (d.is_current) return true;
      if (d.last_seen_epoch) {
        return (Date.now() / 1000 - d.last_seen_epoch) <= 180;
      }
      if (d.last_seen_relative) {
        const rel = String(d.last_seen_relative);
        return rel.includes('방금') || rel.includes('초') || rel.includes('1분') || rel.includes('2분') || rel.includes('3분');
      }
      return true;
    };

    const totalCount = devices.length;
    const onlineCount = (typeof data.online_count === 'number')
      ? data.online_count
      : devices.filter(checkOnline).length;

    if (countBadge) {
      if (onlineCount < totalCount) {
        countBadge.textContent = `${onlineCount}대 온라인 (총 ${totalCount}대)`;
      } else {
        countBadge.textContent = `${totalCount}대 접속 중`;
      }
    }

    if (devices.length === 0) {
      listBody.innerHTML = `<li class="devices-list-empty">현재 접속 중인 기기가 없습니다.</li>`;
      return;
    }

    listBody.innerHTML = devices.map(d => {
      // Robustly parse base_name and browser (even if server returns old "Name (Browser)" format)
      let baseName = d.base_name || '';
      let browser = d.browser || '';
      const rawDevName = (d.device_name || '').trim();

      if (!baseName || !browser) {
        const match = rawDevName.match(/^(.*?)\s*\(([^)]+)\)$/);
        if (match) {
          baseName = baseName || match[1].trim();
          browser = browser || match[2].trim();
        } else {
          baseName = baseName || rawDevName || '기타 기기';
        }
      }

      // Robustly map connection label
      let rawConn = '외부 접속';
      if (d.connection_type === 'same_pc') {
        rawConn = '로컬 서버';
      } else if (d.connection_type === 'same_network') {
        rawConn = '내부 접속';
      }

      const ip = escapeHtml(d.ip || '-');
      const relTime = escapeHtml(d.last_seen_relative || '방금 전');
      const icon = d.icon_name || 'monitor';
      const isOnline = checkOnline(d);
      const statusLabel = isOnline ? '온라인' : '오프라인';
      const statusCls = isOnline ? 'is-online' : 'is-offline';
      const connCls = d.conn_cls || 'is-same-pc';
      const isCurrent = Boolean(d.is_current);
      const isServer = d.connection_type === 'same_pc';

      const currentCls = isCurrent ? ' is-current-device' : '';
      const offlineCls = !isOnline ? ' is-offline' : '';

      // Requirement: Server machine badge "로컬 서버" (accent-blue), Current device badge "현재 기기" (colored by conn type)
      let badgesHtml = '';
      if (isServer) {
        badgesHtml += `<span class="device-badge device-badge-server">로컬 서버</span>`;
      }
      if (isCurrent) {
        badgesHtml += `<span class="device-badge device-badge-current ${connCls}">현재 기기</span>`;
      }

      // Requirement: (아이콘) 로컬(서버 PC) - Windows PC (Chrome)
      // (아이콘) 및 접속방식 텍스트 색상은 서버(블루)/동일(청록)/외부(주황) 색상 적용
      let rowPrimaryContent = `
        <span class="device-item-icon ${connCls}">
          ${lucideIcon(icon, 'width="15" height="15"')}
        </span>
        <span class="device-item-conn-label ${connCls}">${escapeHtml(rawConn)}</span>
        <span class="device-item-sep">-</span>
        <span class="device-item-basename">${escapeHtml(baseName)}</span>
      `;
      if (browser) {
        rowPrimaryContent += `
          <span class="device-item-browser">(${escapeHtml(browser)})</span>
        `;
      }

      const roleMap = { admin: '관리자', editor: '편집자', viewer: '열람자' };
      const roleLabelText = roleMap[d.role] || '';
      const keyTagText = d.key_label && d.key_label !== roleLabelText
        ? `${d.key_label}${roleLabelText ? ` · ${roleLabelText}` : ''}`
        : roleLabelText;
      const roleMetaHtml = (!isServer && keyTagText)
        ? `<span class="device-item-sep">·</span><span class="device-item-role">${escapeHtml(keyTagText)}</span>`
        : '';

      // Requirement: [도트******] ["온라인" or "오프라인"******] · [접속 IP] · [활동 상태, 시각("최근 활동: ~"]
      // ****** 온라인=블루, 오프라인=회색
      const rowSecondaryContent = `
        <span class="device-status-wrap ${statusCls} ${connCls}">
          <span class="device-status-dot" aria-hidden="true"></span>
          <span class="device-status-text">${statusLabel}</span>
        </span>
        <span class="device-item-sep">·</span>
        <span class="device-item-ip">${ip}</span>
        ${roleMetaHtml}
        <span class="device-item-sep">·</span>
        <span class="device-item-activity">최근 활동: ${relTime}</span>
      `;

      // Requirement: Badges or Unplug button on the right end at same vertical height (26px)
      const canDisconnect = !isCurrent && !isServer;
      let rightContent = '';
      if (badgesHtml) {
        rightContent = `<div class="device-item-actions">${badgesHtml}</div>`;
      } else if (canDisconnect) {
        rightContent = `
          <div class="device-item-actions">
            <button type="button" class="btn-action-sm btn-action-delete" data-action="disconnect-device" data-device-id="${escapeHtml(d.device_id)}" data-device-name="${escapeHtml(baseName)}" title="이 기기 연결 끊기" aria-label="이 기기 연결 끊기">
              ${lucideIcon('unplug', 'width="13" height="13"')}
            </button>
          </div>
        `;
      }

      return `
        <li class="device-item${currentCls}${offlineCls}">
          <div class="device-item-content">
            <div class="device-item-row-primary">
              ${rowPrimaryContent}
            </div>
            <div class="device-item-row-secondary">
              ${rowSecondaryContent}
            </div>
          </div>
          ${rightContent}
        </li>
      `;
    }).join('');

    initConnectedDevicesActions();
  } catch (err) {
    if (listBody) {
      listBody.innerHTML = `<li class="devices-list-empty" style="color:var(--accent-red)">기기 목록을 불러오지 못했습니다.</li>`;
    }
  }
}

function initConnectedDevicesActions() {
  const devList = document.getElementById('connectedDevicesList');
  if (devList && !devList._disconnectBound) {
    devList._disconnectBound = true;
    devList.addEventListener('click', async (e) => {
      const btn = e.target.closest('[data-action="disconnect-device"]');
      if (!btn) return;
      const deviceId = btn.getAttribute('data-device-id');
      const deviceName = btn.getAttribute('data-device-name') || '선택한 기기';
      if (!deviceId) return;

      const ok = await confirmAsync({
        title: '기기 연결 끊기',
        body: `<b>${escapeHtml(deviceName)}</b>의 연결을 끊을까요? 다시 접속하려면 접속 키가 필요합니다.`,
        confirmText: '연결 끊기',
        confirmClass: 'btn-danger'
      });
      if (!ok) return;

      try {
        const res = await adminFetch(`/api/system/connected-devices/${encodeURIComponent(deviceId)}/disconnect`, {
          method: 'POST'
        });
        if (!res.ok) {
          const errData = await res.json().catch(() => ({}));
          throw new Error(errData.detail || '기기 연결 해제 실패');
        }
        showToast(`기기(${deviceName}) 연결 해제 완료`, 'success');
        await loadConnectedDevices();
      } catch (err) {
        showToast('오류 발생', 'error');
      }
    });
  }

  const btnDisconnectAll = document.getElementById('btnDisconnectAllOtherDevices');
  if (btnDisconnectAll && !btnDisconnectAll._disconnectBound) {
    btnDisconnectAll._disconnectBound = true;
    btnDisconnectAll.addEventListener('click', async () => {
      const ok = await confirmAsync({
        title: '다른 기기 모두 연결 끊기',
        body: '현재 기기와 서버 PC를 제외한 모든 기기의 연결을 끊을까요? 해당 기기들은 다시 로그인해야 합니다.',
        confirmText: '모두 연결 끊기',
        confirmClass: 'btn-danger'
      });
      if (!ok) return;

      try {
        const res = await adminFetch('/api/system/connected-devices/disconnect-all', {
          method: 'POST'
        });
        if (!res.ok) {
          const errData = await res.json().catch(() => ({}));
          throw new Error(errData.detail || '기기 연결 해제 실패');
        }
        const data = await res.json();
        showToast(`다른 기기 ${data.disconnected_count || 0}대 연결 해제 완료`, 'success');
        await loadConnectedDevices();
      } catch (err) {
        showToast('오류 발생', 'error');
      }
    });
  }
}

function populateExportScopeCollections() {
  const PCS = window.PaperdanaCollectionSelect;
  if (PCS && typeof PCS.sync === 'function') {
    const colEntries = PCS.buildCollectionEntries(state.collections || [], { valuePrefix: 'col_' });
    const entries = [
      { value: 'all', label: '전체 서재 (모든 논문)', icon: 'library', depth: 0 },
      { value: 'uncategorized', label: '미분류 논문만', icon: 'bookmark-off', depth: 0 },
      ...(colEntries.length ? [{ type: 'group', label: '컬렉션별' }, ...colEntries] : []),
    ];
    const exportSel = document.getElementById('exportScopeSelect');
    if (exportSel) PCS.sync(exportSel, entries, { fullWidth: true, ariaLabel: '서지정보 내보내기 대상 범위' });
    const pkgSel = document.getElementById('packageExportScopeSelect');
    if (pkgSel) PCS.sync(pkgSel, entries, { fullWidth: true, ariaLabel: '패키지 내보내기 대상 범위' });
    return;
  }

  const optionsHtml = (state.collections || []).map(c => `
    <option value="col_${c.id}">${escapeHtml(c.name)}</option>
  `).join('');
  const group = document.getElementById('exportScopeCollectionGroup');
  if (group) group.innerHTML = optionsHtml;
  const pkgGroup = document.getElementById('packageExportScopeCollectionGroup');
  if (pkgGroup) pkgGroup.innerHTML = optionsHtml;
}

function initBiblioExportUI() {
  const segNotes = document.getElementById('exportIncludeNotesSegment');
  const chkNotes = document.getElementById('chkExportIncludeNotes');
  if (segNotes) {
    segNotes.addEventListener('click', (e) => {
      const btn = e.target.closest('.btn-segment');
      if (!btn) return;
      segNotes.querySelectorAll('.btn-segment').forEach(b => b.classList.remove('active'));
      btn.classList.add('active');
      if (chkNotes) {
        chkNotes.checked = (btn.dataset.notesVal === 'on');
      }
    });
  }

  const btnXlsx = document.getElementById('btnExportBiblioXlsx');
  const btnCsv = document.getElementById('btnExportBiblioCsv');
  const btnRis = document.getElementById('btnExportBiblioRis');
  const btnBib = document.getElementById('btnExportBiblioBib');
  const scopeSelect = document.getElementById('exportScopeSelect');

  function getExportScopeQuery() {
    const selVal = scopeSelect ? scopeSelect.value : 'all';
    let scope = 'all';
    let colParam = '';
    if (selVal === 'uncategorized') {
      scope = 'uncategorized';
    } else if (selVal && selVal.startsWith('col_')) {
      scope = 'collection';
      colParam = `&collection_id=${encodeURIComponent(selVal.replace('col_', ''))}`;
    }
    const chkNotes = document.getElementById('chkExportIncludeNotes');
    const notesParam = (chkNotes && chkNotes.checked) ? '&include_notes=true' : '&include_notes=false';
    return { scope, colParam, notesParam };
  }

  const triggerBiblioExport = (format, triggerEl) => {
    const { scope, colParam, notesParam } = getExportScopeQuery();
    const url = `/api/export/biblio?scope=${scope}${colParam}${notesParam}&format=${format}`;
    PaperdanaCore.downloadApiFile(url, {
      fallbackFilename: `Paperdana_biblio.${format}`,
      triggerEl,
    });
  };

  if (btnXlsx) {
    btnXlsx.addEventListener('click', () => triggerBiblioExport('xlsx', btnXlsx));
  }

  if (btnCsv) {
    btnCsv.addEventListener('click', () => triggerBiblioExport('csv', btnCsv));
  }

  if (btnRis) {
    btnRis.addEventListener('click', () => triggerBiblioExport('ris', btnRis));
  }

  if (btnBib) {
    btnBib.addEventListener('click', () => triggerBiblioExport('bib', btnBib));
  }


  // Initialize external bibliographic importer UI & Paperdana package (.zip v2) UI
  if (typeof global.initBiblioImportUI === 'function') {
    global.initBiblioImportUI();
  }
  if (typeof global.initPackageImportExportUI === 'function') {
    global.initPackageImportExportUI();
  }
}

let autoSaveTimer = null;
function triggerAutoSaveSettings(delayMs = 0) {
  if (autoSaveTimer) clearTimeout(autoSaveTimer);
  if (delayMs > 0) {
    autoSaveTimer = setTimeout(() => {
      saveUserSettings(false, true);
    }, delayMs);
  } else {
    saveUserSettings(false, true);
  }
}

function initSettingsAutoSave() {
  // 1. Text Inputs (change event)
  const autoSaveInputs = [
    dom.settingLibraryName,
    dom.settingMarkerStar,
    dom.settingMarkerHeart,
    dom.settingMarkerCircle,
    dom.settingMarkerCross,
    dom.settingMarkerCheck,
    dom.settingMarkerMemo,
    dom.settingMarkerAttachment,
    dom.settingMarkerMissing,
    dom.settingUpdateRepo,
    dom.settingGithubToken
  ];
  autoSaveInputs.forEach(inp => {
    if (inp) {
      inp.addEventListener('change', () => triggerAutoSaveSettings(0));
    }
  });

  // 2. Checkboxes (Device-Scoped card_display — localStorage 즉시 저장, 원격 관리자 인증 불필요)
  const autoSaveChecks = [
    dom.chkDisplayThumbnail,
    dom.settingShowAuthor,
    dom.settingShowYear,
    dom.settingShowJournal
  ];
  autoSaveChecks.forEach(chk => {
    if (chk) {
      chk.addEventListener('change', () => {
        if (chk === dom.chkDisplayThumbnail && dom.settingThumbSizeSection) {
          dom.settingThumbSizeSection.classList.toggle('disabled', !dom.chkDisplayThumbnail.checked);
        }
        const nextDisplay = {
          show_thumbnail: dom.chkDisplayThumbnail ? dom.chkDisplayThumbnail.checked : true,
          show_author: dom.settingShowAuthor ? dom.settingShowAuthor.checked : true,
          show_year: dom.settingShowYear ? dom.settingShowYear.checked : true,
          show_journal: dom.settingShowJournal ? dom.settingShowJournal.checked : true
        };
        try { localStorage.setItem('paperdana_card_display', JSON.stringify(nextDisplay)); } catch (err) { }
        if (typeof state !== 'undefined') {
          if (!state.settings) state.settings = {};
          state.settings.card_display = nextDisplay;
        }
        if (typeof applySettings === 'function') applySettings();
      });
    }
  });

  // 3. Dropdowns (Device-Scoped default_sort)
  if (dom.settingDefaultSort) {
    dom.settingDefaultSort.addEventListener('change', () => {
      const nextSort = dom.settingDefaultSort.value;
      try { localStorage.setItem('paperdana_default_sort', nextSort); } catch (err) { }
      if (typeof state !== 'undefined') {
        state.sortBy = nextSort;
        if (state.settings) state.settings.default_sort = nextSort;
      }
      if (dom.sortSelect) dom.sortSelect.value = nextSort;
      if (typeof updateQuickSortFABUI === 'function') updateQuickSortFABUI();
      if (typeof loadPapers === 'function') loadPapers();
    });
  }

  // 4. Server Port (Sensitive Setting: requires confirmation on change)
  if (dom.settingServerPort) {
    dom.settingServerPort.addEventListener('change', async () => {
      const port = parseInt(dom.settingServerPort.value, 10);
      const curPort = state.settings?.server_port || 8282;
      if (isNaN(port) || port < 1024 || port > 65535) {
        showToast('가능한 포트 번호 범위: 1024~65535', 'error');
        dom.settingServerPort.value = curPort;
        return;
      }
      if (port === curPort) return;
      const confirmed = await confirmAsync({
        title: '포트 번호 변경',
        body: `<p style="white-space: pre-line; line-height: 1.6; margin: 0; color: var(--text-main); font-size: 0.95rem;">${port}로 변경하겠습니까?\n외부 접속의 경우 재접속하지 못할 수도 있습니다.</p>`,
        confirmText: '포트 변경',
        confirmClass: 'btn-primary'
      });
      if (confirmed) {
        if (dom.portCheckFeedback) {
          dom.portCheckFeedback.innerHTML = `<span class="port-status-ok">${lucideIcon('check', 'width="14" height="14" style="vertical-align: -2px; margin-right: 4px;"')}포트 ${port}번으로 설정되었습니다. 애플리케이션 재시작 시 적용됩니다.</span>`;
        }
        await saveUserSettings(false, false);
      } else {
        dom.settingServerPort.value = curPort;
      }
    });
  }
}

// ==========================================
// Admin Authentication & Remote Management (Level 3)
// ==========================================
let pendingAdminAuthResolve = null;
let pendingAdminAuthReject = null;
let activeAdminAuthPromise = null;

function promptAdminAuthModal(customOpts = {}) {
  // FE-P0-02: 동시 401/403 경합 시 단일 비행 Promise 를 공유하여 선행 Promise 영구 Hang 차단
  if (activeAdminAuthPromise) {
    return activeAdminAuthPromise;
  }
  window._isPromptingAdminAuth = true;
  activeAdminAuthPromise = new Promise((resolve, reject) => {
    pendingAdminAuthResolve = resolve;
    pendingAdminAuthReject = reject;

    if (dom.adminAuthModal) {
      if (dom.inputAdminAuthPassword) dom.inputAdminAuthPassword.value = '';
      if (dom.adminAuthErrorFeedback) dom.adminAuthErrorFeedback.style.display = 'none';

      const titleEl = document.getElementById('adminAuthModalTitle');
      const descEl = document.getElementById('adminAuthModalDesc');
      if (titleEl && customOpts.title) {
        titleEl.innerHTML = `<i data-lucide="unplug" width="20" height="20" style="color: var(--accent-red, #dc322f);"></i> ${escapeHtml(customOpts.title)}`;
      } else if (titleEl) {
        titleEl.innerHTML = `<i data-lucide="lock" width="20" height="20" style="color: var(--accent-blue);"></i> 원격 접속 인증`;
      }
      if (descEl && customOpts.desc) {
        descEl.textContent = customOpts.desc;
        descEl.style.display = '';
      } else if (descEl) {
        descEl.textContent = '';
        descEl.style.display = 'none';
      }

      dom.adminAuthModal.classList.add('active');
      dom.adminAuthModal.style.display = 'flex';
      dom.adminAuthModal.style.opacity = '1';
      dom.adminAuthModal.style.pointerEvents = 'auto';

      if (window.lucide && typeof lucide.createIcons === 'function') {
        try { lucide.createIcons({ root: dom.adminAuthModal }); } catch (e) { }
      }

      trapModalFocus(dom.adminAuthModal);
      setTimeout(() => {
        if (dom.inputAdminAuthPassword) dom.inputAdminAuthPassword.focus();
      }, 60);
    } else {
      window._isPromptingAdminAuth = false;
      pendingAdminAuthResolve = null;
      pendingAdminAuthReject = null;
      reject(new Error('관리자 인증 모달을 찾을 수 없습니다.'));
    }
  }).finally(() => {
    activeAdminAuthPromise = null;
  });
  return activeAdminAuthPromise;
}

function closeAdminAuthModal(result = null) {
  window._isPromptingAdminAuth = false;
  if (dom.adminAuthModal) {
    releaseModalFocus(dom.adminAuthModal);
    dom.adminAuthModal.classList.remove('active');
    dom.adminAuthModal.style.display = 'none';
    dom.adminAuthModal.style.opacity = '0';
    dom.adminAuthModal.style.pointerEvents = 'none';
  }
  const resolveFn = pendingAdminAuthResolve;
  const rejectFn = pendingAdminAuthReject;
  pendingAdminAuthResolve = null;
  pendingAdminAuthReject = null;
  activeAdminAuthPromise = null;
  if (result !== null && resolveFn) {
    resolveFn(result);
  } else if (result === null && rejectFn) {
    rejectFn(new Error('인증이 취소되었습니다.'));
  }
}

window.promptAdminAuthModal = promptAdminAuthModal;
window.closeAdminAuthModal = closeAdminAuthModal;

async function handleAdminAuthSubmit() {
  const pwd = dom.inputAdminAuthPassword ? dom.inputAdminAuthPassword.value.trim() : '';
  if (!pwd) {
    if (dom.adminAuthErrorFeedback) {
      dom.adminAuthErrorFeedback.textContent = '접속 키를 입력해주세요.';
      dom.adminAuthErrorFeedback.style.display = 'block';
    }
    return;
  }

  if (dom.btnSubmitAdminAuth) dom.btnSubmitAdminAuth.disabled = true;
  try {
    // 1. First authenticate session and obtain pd_session cookie via /api/auth/login
    const res = await fetch('/api/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token: pwd })
    });
    const data = await res.json().catch(() => ({}));
    if (res.ok && (data.status === 'success' || data.success)) {
      // H-01 / SEC-04: 저장 경로는 setStoredAdminToken 단일 창구만 사용하며 서버 발급 세션 토큰(data.token)을 우선 저장
      const sessionTok = data.token || pwd;
      if (typeof PaperdanaCore !== 'undefined' && PaperdanaCore.setStoredAdminToken) {
        PaperdanaCore.setStoredAdminToken(sessionTok);
      } else {
        try {
          sessionStorage.setItem('paperdana_admin_token', sessionTok);
        } catch (_) {}
      }
      closeAdminAuthModal(sessionTok);
      showToast('접속 인증 완료', 'success');
      if (typeof window.refreshRemoteAdminStatus === 'function') {
        window.refreshRemoteAdminStatus();
      }

      // Reload library and papers after authentication
      try {
        const ready = await loadLibraries();
        if (ready) {
          await loadSettings();
          loadCollections();
          await loadPapers();
          loadStats();
        }
      } catch (_) {}
    } else {
      if (dom.adminAuthErrorFeedback) {
        dom.adminAuthErrorFeedback.textContent = data.detail || '접속 키가 올바르지 않습니다.';
        dom.adminAuthErrorFeedback.style.display = 'block';
      }
      if (dom.inputAdminAuthPassword) dom.inputAdminAuthPassword.focus();
    }
  } catch (err) {
    if (dom.adminAuthErrorFeedback) {
      dom.adminAuthErrorFeedback.textContent = '인증 확인 중 네트워크 오류가 발생했습니다.';
      dom.adminAuthErrorFeedback.style.display = 'block';
    }
  } finally {
    if (dom.btnSubmitAdminAuth) dom.btnSubmitAdminAuth.disabled = false;
  }
}

async function adminFetch(url, options = {}) {
  const opts = { ...options };
  const silentAuth = Boolean(opts.silentAuth);
  delete opts.silentAuth;
  opts.headers = { ...(opts.headers || {}) };

  let token = '';
  try {
    // H-01: localStorage 직접 읽기 제거
    token = (typeof PaperdanaCore !== 'undefined' && PaperdanaCore.getStoredAdminToken)
      ? PaperdanaCore.getStoredAdminToken()
      : (sessionStorage.getItem('paperdana_admin_token') || '');
  } catch (_) {}

  if (token && !opts.headers['Authorization'] && !opts.headers['authorization']) {
    opts.headers['Authorization'] = `Bearer ${token}`;
  }

  let res = await fetch(url, opts);

  // 1. Handle 401 Unauthorized (Level 2 opt-in remote auth middleware)
  //    공용 인터셉터(paperdana_core)가 이미 처리한 응답(인증 모달 표시·REMOTE_LOCKED 안내)은 다시 묻지 않는다.
  if (res.status === 401 && !res._authPrompted) {
    if (silentAuth) return res;
    try {
      const enteredToken = await promptAdminAuthModal();
      if (enteredToken) {
        opts.headers['Authorization'] = `Bearer ${enteredToken}`;
        res = await fetch(url, opts);
      }
    } catch (cancelErr) {
      return res;
    }
  }

  // 2. Handle 403 Forbidden (Level 3 sensitive system actions or locked state)
  if (res.status === 403) {
    if (silentAuth) return res;
    const cloned = res.clone();
    let isAuthIssue = false;
    let isLockedNoPassword = false;
    let detailMsg = '';
    try {
      const errJson = await cloned.json();
      if (errJson && errJson.detail) {
        detailMsg = String(errJson.detail);
        if (detailMsg.includes('잠겨') || detailMsg.includes('설정하거나 원격 무암호')) {
          isLockedNoPassword = true;
        } else if (detailMsg.includes('권한') || detailMsg.includes('비밀번호') || detailMsg.includes('키') || detailMsg.includes('토큰') || detailMsg.includes('인증')) {
          isAuthIssue = true;
        }
      }
    } catch (_) {}

    if (isLockedNoPassword) {
      showToast('원격 관리 잠김: 서버 PC에서 관리자 키 설정 필요', 'warning');
      return res;
    }

    if (isAuthIssue || !token) {
      try {
        const enteredToken = await promptAdminAuthModal();
        if (enteredToken) {
          opts.headers['Authorization'] = `Bearer ${enteredToken}`;
          res = await fetch(url, opts);
        }
      } catch (cancelErr) {
        return res;
      }
    }
  }
  return res;
}
window.adminFetch = adminFetch;

async function openRemoteAccessConfigModal() {
  if (!dom.remoteAccessConfigModal) return;
  // v0.10.12: 정보 창에서 저장하지 않은 변경이 있으면, 입력칸을 덮어쓰기 전에 먼저 확인
  if (window.SettingsSidePanel && !window.SettingsSidePanel.beforeOpen(() => openRemoteAccessConfigModal())) return;

  _bindRemoteRolesModalOnce();

  try {
    const res = await fetch('/api/settings');
    if (res.ok) {
      state.settings = await res.json();
      // 서버 응답은 기기별(device-scoped) 키를 서버 기본값('card' 등)으로 덮어쓴다.
      // 여기서 다시 applySettings() 로 localStorage 기준 값을 복원해야
      // 리스트형이 카드형으로 되돌아가는 버그를 막을 수 있다.
      if (typeof applySettings === 'function') applySettings();
    }
  } catch (e) {}

  const allowLan = Boolean(state.settings?.allow_lan_direct);
  const allowNoAuth = Boolean(state.settings?.allow_remote_no_auth);
  const isArchive = Boolean(state.settings?.remote_archive_mode);

  if (dom.modalAllowLanDirect) dom.modalAllowLanDirect.checked = allowLan;
  const lanOff = document.getElementById('modalAllowLanOff');
  if (lanOff) lanOff.checked = !allowLan;
  if (dom.modalAccessPolicyPrivate) dom.modalAccessPolicyPrivate.checked = !allowNoAuth;
  if (dom.modalAccessPolicyPublicRead) dom.modalAccessPolicyPublicRead.checked = allowNoAuth && isArchive;
  if (dom.modalAccessPolicyOpen) dom.modalAccessPolicyOpen.checked = allowNoAuth && !isArchive;

  const issueForm = document.getElementById('remoteKeyIssueForm');
  const oneTimeBox = document.getElementById('remoteKeyOneTimeBox');
  const oneTimeCode = document.getElementById('remoteKeyOneTimeCode');
  const permsDetails = document.getElementById('remoteRolesPermsDetails');
  const keyLabelInput = document.getElementById('inputNewAccessKeyLabel');
  const keyCustomInput = document.getElementById('inputNewAccessKeyCustom');
  const keyAutoRadio = document.getElementById('newKeyModeAuto');
  const keyFeedback = document.getElementById('remoteKeyIssueFeedback');
  if (issueForm) issueForm.hidden = true;
  if (keyLabelInput) keyLabelInput.value = '';
  if (keyCustomInput) {
    keyCustomInput.value = '';
    keyCustomInput.hidden = true;
  }
  if (keyAutoRadio) keyAutoRadio.checked = true;
  if (keyFeedback) {
    keyFeedback.className = 'remote-cfg-feedback';
    keyFeedback.textContent = '';
  }
  if (oneTimeBox) oneTimeBox.hidden = true;
  if (oneTimeCode) oneTimeCode.textContent = '';
  if (permsDetails) permsDetails.open = false;

  _remoteRolesDraftPerms = _buildDraftPermsFromSettings(state.settings?.role_permissions);
  _renderRemoteRolePermsTable();
  syncRemoteCfgSegments();

  // 261107 D-8: 시스템 관리 작업에는 관리자 키가 필요하므로 입력칸은 항상 노출한다.
  if (dom.modalPasswordFieldsWrap) {
    dom.modalPasswordFieldsWrap.style.display = 'block';
  }

  // 261107 SEC-01: 허용 도메인 (Cloudflare 터널, Tailscale)
  const allowedHostsInput = document.getElementById('modalSettingAllowedHosts');
  if (allowedHostsInput) {
    const hosts = Array.isArray(state.settings?.allowed_hosts) ? state.settings.allowed_hosts : [];
    allowedHostsInput.value = hosts.join(', ');
  }

  if (dom.modalSettingAccessToken) {
    dom.modalSettingAccessToken.value = '';
    dom.modalSettingAccessToken.type = 'password';
    // v0.10.18: 이미 등록돼 있으면 안내 줄 대신 입력칸 흐린 글자로
    dom.modalSettingAccessToken.placeholder = state.settings?.has_access_token ? '등록됨 (바꿀 때만 입력)' : '8자 이상';
  }
  if (dom.modalSettingAccessTokenConfirm) {
    dom.modalSettingAccessTokenConfirm.value = '';
    dom.modalSettingAccessTokenConfirm.type = 'password';
  }

  updateModalPasswordFeedback();
  dom.remoteAccessConfigModal.classList.add('active');
  dom.remoteAccessConfigModal.style.display = 'flex';
  dom.remoteAccessConfigModal.style.opacity = '1';
  dom.remoteAccessConfigModal.style.pointerEvents = 'auto';

  if (window.lucide && typeof lucide.createIcons === 'function') {
    try { lucide.createIcons({ root: dom.remoteAccessConfigModal }); } catch (e) { }
  }

  trapModalFocus(dom.remoteAccessConfigModal);
  // A1 (v0.10.11): 설정 화면이면 모달 대신 정보 창에 연다
  if (window.SettingsSidePanel) window.SettingsSidePanel.adopt(dom.remoteAccessConfigModal, closeRemoteAccessConfigModal, '권한 설정');
  await Promise.all([loadRemoteAccessKeys(), loadRemoteSharedLibraries()]);
}

async function loadRemoteSharedLibraries() {
  const listEl = document.getElementById('remoteSharedLibsList');
  const tagEl = document.getElementById('remoteSharedLibsStatusTag');
  if (!listEl) return;
  try {
    const doFetch = window.adminFetch || fetch;
    const res = await doFetch('/api/libraries');
    if (!res.ok) {
      listEl.innerHTML = '<div class="remote-shared-lib-empty">서재 목록을 불러올 수 없습니다.</div>';
      return;
    }
    const data = await res.json();
    const libs = Array.isArray(data.accessible_libraries) ? data.accessible_libraries : [];
    const renderList = (items) => {
      const sharedCount = items.filter(l => !!l.is_shared).length;
      if (tagEl) tagEl.textContent = sharedCount > 0 ? `${sharedCount}개 공유` : '공유 없음';
      if (!items.length) {
        listEl.innerHTML = '<div class="remote-shared-lib-empty">등록된 서재가 없습니다.</div>';
        return;
      }
      listEl.innerHTML = '';
      items.forEach((lib) => {
        const row = document.createElement('div');
        row.className = 'remote-shared-lib-row';

        const info = document.createElement('div');
        info.className = 'remote-shared-lib-info';
        const nameEl = document.createElement('span');
        nameEl.className = 'remote-shared-lib-name';
        nameEl.textContent = lib.name || lib.id || '서재';
        const metaEl = document.createElement('span');
        metaEl.className = 'remote-shared-lib-meta';
        const countLabel = `${Number(lib.papers_count || 0)}편`;
        metaEl.textContent = lib.is_default ? `${countLabel} · 기본 서재` : countLabel;
        info.appendChild(nameEl);
        info.appendChild(metaEl);

        const actions = document.createElement('div');
        actions.className = 'remote-shared-lib-actions';

        if (items.length >= 2 && !lib.is_default && lib.id) {
          const defBtn = document.createElement('button');
          defBtn.type = 'button';
          defBtn.className = 'remote-shared-lib-default-btn';
          defBtn.textContent = '기본 지정';
          defBtn.setAttribute('aria-label', `${lib.name || '서재'} 기본 서재로 지정`);
          defBtn.addEventListener('click', async () => {
            defBtn.disabled = true;
            try {
              const swRes = await doFetch('/api/libraries/switch', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ library_id: lib.id }),
              });
              if (!swRes.ok) {
                const err = await swRes.json().catch(() => ({}));
                throw new Error(err.detail || '기본 서재 변경에 실패했습니다.');
              }
              await loadRemoteSharedLibraries();
              if (typeof window.loadLibraries === 'function') {
                window.loadLibraries().catch(() => {});
              }
              showToast(`'${lib.name || '서재'}' 서재를 기본 서재로 지정했습니다`, 'success');
            } catch (err) {
              defBtn.disabled = false;
              showToast(err.message || '기본 서재 변경에 실패했습니다.', 'error');
            }
          });
          actions.appendChild(defBtn);
        }

        const label = document.createElement('label');
        label.className = 'remote-shared-lib-toggle';
        const chk = document.createElement('input');
        chk.type = 'checkbox';
        chk.checked = !!lib.is_shared;
        chk.setAttribute('aria-label', `${lib.name || '서재'} 원격 공유`);
        const txt = document.createElement('span');
        txt.textContent = lib.is_shared ? '공유' : '비공유';
        label.appendChild(chk);
        label.appendChild(txt);

        chk.addEventListener('change', async () => {
          const desired = Boolean(chk.checked);
          chk.disabled = true;
          try {
            const patchRes = await doFetch(`/api/libraries/${encodeURIComponent(lib.id)}/sharing`, {
              method: 'PATCH',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ shared: desired }),
            });
            if (!patchRes.ok) {
              const err = await patchRes.json().catch(() => ({}));
              throw new Error(err.detail || '공유 설정 변경 실패');
            }
            lib.is_shared = desired;
            txt.textContent = desired ? '공유' : '비공유';
            const nextCount = items.filter(l => !!l.is_shared).length;
            if (tagEl) tagEl.textContent = nextCount > 0 ? `${nextCount}개 공유` : '공유 없음';
            if (typeof window.loadLibraries === 'function') {
              window.loadLibraries().catch(() => {});
            }
            showToast(`'${lib.name || '서재'}' 원격 공유 ${desired ? '켜짐' : '꺼짐'}`, 'success');
          } catch (err) {
            chk.checked = !desired;
            showToast(err.message || '원격 공유 설정 변경에 실패했습니다.', 'error');
          } finally {
            chk.disabled = false;
          }
        });

        actions.appendChild(label);
        row.appendChild(info);
        row.appendChild(actions);
        listEl.appendChild(row);
      });
    };
    renderList(libs);
  } catch (err) {
    listEl.innerHTML = '<div class="remote-shared-lib-empty">서재 목록을 불러올 수 없습니다.</div>';
  }
}

function closeRemoteAccessConfigModal() {
  const oneTimeCode = document.getElementById('remoteKeyOneTimeCode');
  if (oneTimeCode) oneTimeCode.textContent = '';
  if (window.SettingsSidePanel) window.SettingsSidePanel.release(dom.remoteAccessConfigModal);
  if (dom.remoteAccessConfigModal) {
    releaseModalFocus(dom.remoteAccessConfigModal);
    dom.remoteAccessConfigModal.classList.remove('active');
    dom.remoteAccessConfigModal.style.display = 'none';
    dom.remoteAccessConfigModal.style.opacity = '0';
    dom.remoteAccessConfigModal.style.pointerEvents = 'none';
  }
}

// v0.10.18: 라디오를 감싼 선택 단추(label.btn-segment)에 고른 쪽 표시
function syncRemoteCfgSegments() {
  ['remoteLanSegment', 'remoteAccessPolicySegment', 'newKeyGenModeSegment'].forEach(id => {
    const group = document.getElementById(id);
    if (!group) return;
    group.querySelectorAll('.btn-segment').forEach(label => {
      const input = label.querySelector('input');
      label.classList.toggle('active', !!(input && input.checked));
    });
  });
}

// v0.10.18: 필요할 때만 짧은 한 줄. 아무것도 입력하지 않았으면 비운다(등록 여부는 입력칸 흐린 글자가 알려 준다)
function updateModalPasswordFeedback() {
  const el = dom.modalPasswordFeedback;
  if (!el) return;
  const pwd = dom.modalSettingAccessToken ? dom.modalSettingAccessToken.value : '';
  const confirm = dom.modalSettingAccessTokenConfirm ? dom.modalSettingAccessTokenConfirm.value : '';
  const show = (kind, iconName, text) => {
    el.className = `remote-cfg-feedback is-${kind}`;
    el.innerHTML = `${lucideIcon(iconName, 'width="13" height="13"')}<span>${text}</span>`;
  };
  if (!pwd && !confirm) {
    el.className = 'remote-cfg-feedback';
    el.innerHTML = '';
    return;
  }
  if (pwd.length < 8) return show('error', 'circle-alert', `8자 이상 (${pwd.length}/8)`);
  if (!confirm) return show('warn', 'info', '확인을 입력하세요');
  if (pwd !== confirm) return show('error', 'circle-alert', '일치하지 않습니다');
  show('ok', 'check', '일치합니다');
}

async function saveRemoteAccessConfig() {
  const allowLan = dom.modalAllowLanDirect ? dom.modalAllowLanDirect.checked : false;
  const prevAllowLan = Boolean(state.settings?.allow_lan_direct);
  const isPublicRead = Boolean(dom.modalAccessPolicyPublicRead && dom.modalAccessPolicyPublicRead.checked);
  const isOpen = Boolean(dom.modalAccessPolicyOpen && dom.modalAccessPolicyOpen.checked);
  const allowNoAuth = isPublicRead || isOpen;
  const remoteArchiveMode = isPublicRead
    ? true
    : (isOpen ? false : Boolean(state.settings?.remote_archive_mode));
  const pwd = dom.modalSettingAccessToken ? dom.modalSettingAccessToken.value.trim() : '';
  const pwdConfirm = dom.modalSettingAccessTokenConfirm ? dom.modalSettingAccessTokenConfirm.value.trim() : '';
  const hasExisting = Boolean(state.settings?.has_access_token);

  // 261107 D-2: LAN 직접 접속은 관리자 키가 있어야 켤 수 있다.
  const passwordRequired = !allowNoAuth || allowLan;
  if (allowLan && !hasExisting && !pwd) {
    showToast('같은 네트워크 접속: 8자 이상 관리자 키 필수', 'warning');
    if (dom.modalSettingAccessToken) dom.modalSettingAccessToken.focus();
    return;
  }
  if (passwordRequired || pwd || pwdConfirm) {
    if (pwd || pwdConfirm) {
      if (pwd.length < 8) {
        showToast('최소 8자 이상의 관리자 키 필요', 'warning');
        if (dom.modalSettingAccessToken) dom.modalSettingAccessToken.focus();
        return;
      }
      if (pwd !== pwdConfirm) {
        showToast('관리자 키 확인 불일치', 'warning');
        if (dom.modalSettingAccessTokenConfirm) dom.modalSettingAccessTokenConfirm.focus();
        return;
      }
    } else if (!hasExisting) {
      showToast('비공개 모드: 8자 이상 관리자 키 필수', 'warning');
      if (dom.modalSettingAccessToken) dom.modalSettingAccessToken.focus();
      return;
    }
  }

  const prevAllowedHosts = Array.isArray(state.settings?.allowed_hosts)
    ? state.settings.allowed_hosts.filter(Boolean)
    : [];
  const prevRemoteActive = prevAllowLan || prevAllowedHosts.length > 0;
  const payload = {
    allow_lan_direct: allowLan,
    allow_remote_no_auth: allowNoAuth,
    remote_archive_mode: remoteArchiveMode,
    role_permissions: _computeRolePermsOverrides(_remoteRolesDraftPerms),
  };
  if (pwd) {
    payload.access_token = pwd;
  }
  const allowedHostsField = document.getElementById('modalSettingAllowedHosts');
  if (allowedHostsField) {
    payload.allowed_hosts = allowedHostsField.value
      .split(/[\s,]+/)
      .map(h => h.trim())
      .filter(Boolean);
  }
  const nextAllowedHosts = Array.isArray(payload.allowed_hosts) ? payload.allowed_hosts : prevAllowedHosts;
  const nextRemoteActive = allowLan || nextAllowedHosts.length > 0;

  if (dom.btnSaveRemoteConfig) dom.btnSaveRemoteConfig.disabled = true;

  try {
    const res = await adminFetch('/api/settings', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });

    if (res.ok) {
      const updated = await res.json();
      state.settings = Object.assign({}, state.settings || {}, updated);
      // 서버 응답이 기기별(device-scoped) 보기 설정을 서버 기본값으로 덮으므로 즉시 재적용한다
      // (리스트형 → 카드형 되돌아감 방지).
      if (typeof applySettings === 'function') applySettings();
      // SEC-04 (261107): 비밀번호 변경 시 서버가 새 pd_session 쿠키를 발급하므로 원시 비밀번호를 sessionStorage 에 보관하지 않는다.
      if (pwd) {
        if (typeof PaperdanaCore !== 'undefined' && PaperdanaCore.setStoredAdminToken) {
          PaperdanaCore.setStoredAdminToken('');
        } else {
          try {
            sessionStorage.removeItem('paperdana_admin_token');
          } catch (_) {}
        }
      }
      closeRemoteAccessConfigModal();
      await loadNetworkInfo();
      if (typeof window.refreshRemoteAdminStatus === 'function') {
        await window.refreshRemoteAdminStatus();
      }
      showToast('권한 설정을 저장했습니다', 'success');

      const promptRestartIfNeeded = () => {
        if (allowLan === prevAllowLan) return;
        openSystemConfirmModal({
          title: '애플리케이션 재시작',
          body: '네트워크 바인딩 설정을 적용하려면 재시작해야 합니다. 지금 재시작할까요?',
          confirmText: '지금 재시작',
          cancelText: '나중에',
          onConfirm: () => {
            if (dom.btnRestartServerWeb) {
              dom.btnRestartServerWeb.click();
            }
          }
        });
      };

      const curCloseBehavior = (state.settings?.close_behavior === 'tray' || state.settings?.close_behavior === 'exit')
        ? state.settings.close_behavior
        : (state.defaultCloseBehavior === 'tray' ? 'tray' : 'exit');
      const shouldPromptTraySwitch = (
        !prevRemoteActive &&
        nextRemoteActive &&
        !state.isDocker &&
        !state.isHeadless &&
        (state.settings?.open_in_app_window !== false) &&
        curCloseBehavior === 'exit'
      );

      if (shouldPromptTraySwitch) {
        setTimeout(() => {
          openSystemConfirmModal({
            title: '트레이 상주로 전환할까요?',
            body: "원격 접속을 활성화했습니다. 창 닫기 동작을 '트레이 상주'로 변경하면 창을 닫아도 서버가 계속 실행되어 외부 기기에서 접속할 수 있습니다.",
            confirmText: '트레이 상주로 변경',
            cancelText: '완전 종료 유지',
            onConfirm: async () => {
              try {
                const r2 = await adminFetch('/api/settings', {
                  method: 'POST',
                  headers: { 'Content-Type': 'application/json' },
                  body: JSON.stringify({ close_behavior: 'tray' })
                });
                if (r2.ok) {
                  state.settings = await r2.json();
                  if (typeof applySettings === 'function') applySettings();
                  if (dom.settingCloseBehaviorSegment) {
                    dom.settingCloseBehaviorSegment.querySelectorAll('.btn-segment').forEach(btn => {
                      btn.classList.toggle('active', btn.dataset.closeBehavior === 'tray');
                    });
                  }
                  showToast('창 닫기 동작: 트레이 상주', 'success');
                }
              } catch (_) {
                showToast('창 닫기 동작 변경 실패', 'error');
              }
              promptRestartIfNeeded();
            },
            onCancel: () => {
              promptRestartIfNeeded();
            }
          });
        }, 300);
      } else if (allowLan !== prevAllowLan) {
        setTimeout(promptRestartIfNeeded, 300);
      }
    } else {
      const err = await res.json().catch(() => ({}));
      showToast(`설정 저장 실패`, 'error');
    }
  } catch (err) {
    showToast(`저장 요청 중 오류 발생`, 'error');
  } finally {
    if (dom.btnSaveRemoteConfig) dom.btnSaveRemoteConfig.disabled = false;
  }
}

// ==============================================================================
// Remote Roles & Access Keys Modal (#remoteRolesModal — Option B)
// ==============================================================================
const REMOTE_CUSTOMIZABLE_CAPABILITIES = [
  { key: 'export_library', label: 'PDF · 패키지 · 서지 반출', editorDefault: true, viewerDefault: true },
  { key: 'edit_biblio', label: '서지 · 마커 · 컬렉션 편집', editorDefault: true, viewerDefault: false },
  { key: 'edit_notes', label: '메모 · 읽기 위치 · 웹 링크', editorDefault: true, viewerDefault: false },
  { key: 'upload_pdf', label: 'PDF 업로드 · 교체 · 주석', editorDefault: true, viewerDefault: false },
  { key: 'soft_delete', label: '휴지통 이동 · 복원', editorDefault: true, viewerDefault: false },
  { key: 'run_write_addons', label: '쓰기형 애드온 (OCR · 서지)', editorDefault: true, viewerDefault: false },
  { key: 'permanent_delete', label: '휴지통 비우기 · 영구 삭제', editorDefault: false, viewerDefault: false },
];

let _remoteRolesBound = false;
let _remoteRolesDraftPerms = { editor: {}, viewer: {} };
let _remoteKeysHasAdminPassword = false;

function _buildDraftPermsFromSettings(rawOverrides) {
  const src = (rawOverrides && typeof rawOverrides === 'object') ? rawOverrides : {};
  const draft = { editor: {}, viewer: {} };
  REMOTE_CUSTOMIZABLE_CAPABILITIES.forEach(item => {
    const edSrc = src.editor && typeof src.editor === 'object' ? src.editor : {};
    const vwSrc = src.viewer && typeof src.viewer === 'object' ? src.viewer : {};
    draft.editor[item.key] = (item.key in edSrc) ? Boolean(edSrc[item.key]) : item.editorDefault;
    draft.viewer[item.key] = (item.key in vwSrc) ? Boolean(vwSrc[item.key]) : item.viewerDefault;
  });
  return draft;
}

function _computeRolePermsOverrides(draft) {
  const out = {};
  ['editor', 'viewer'].forEach(role => {
    const diff = {};
    REMOTE_CUSTOMIZABLE_CAPABILITIES.forEach(item => {
      const defVal = role === 'editor' ? item.editorDefault : item.viewerDefault;
      const curVal = Boolean(draft[role] && draft[role][item.key]);
      if (curVal !== defVal) {
        diff[item.key] = curVal;
      }
    });
    if (Object.keys(diff).length > 0) {
      out[role] = diff;
    }
  });
  return out;
}

function _renderRemoteRolePermsTable() {
  const tbody = document.getElementById('remoteRolePermsTableBody');
  const statusTag = document.getElementById('remoteRolesPermsStatusTag');
  if (!tbody) return;
  tbody.innerHTML = REMOTE_CUSTOMIZABLE_CAPABILITIES.map(item => {
    const edChecked = _remoteRolesDraftPerms.editor[item.key] ? 'checked' : '';
    const vwChecked = _remoteRolesDraftPerms.viewer[item.key] ? 'checked' : '';
    return `
      <tr>
        <td>${escapeHtml(item.label)}</td>
        <td><input type="checkbox" data-role-perm="editor" data-cap-key="${item.key}" ${edChecked} aria-label="편집자 ${escapeHtml(item.label)}"></td>
        <td><input type="checkbox" data-role-perm="viewer" data-cap-key="${item.key}" ${vwChecked} aria-label="열람자 ${escapeHtml(item.label)}"></td>
      </tr>
    `;
  }).join('');

  if (statusTag) {
    const ov = _computeRolePermsOverrides(_remoteRolesDraftPerms);
    const isCustom = Object.keys(ov).length > 0;
    statusTag.textContent = isCustom ? '사용자 지정' : '기본 3계층';
    statusTag.style.color = isCustom ? 'var(--accent-blue)' : 'var(--text-muted)';
  }
}

function _formatAccessKeyLastUsed(isoStr) {
  if (!isoStr) return '미사용';
  const ts = Date.parse(isoStr);
  if (Number.isNaN(ts)) return '미사용';
  const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (diffSec < 60) return '방금 사용';
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)}분 전`;
  if (diffSec < 86400) return `${Math.floor(diffSec / 3600)}시간 전`;
  return `${Math.floor(diffSec / 86400)}일 전`;
}

function _renderRemoteAccessKeysList(keys) {
  const listEl = document.getElementById('remoteAccessKeysList');
  if (!listEl) return;
  const items = Array.isArray(keys) ? keys : [];
  if (items.length === 0) {
    listEl.innerHTML = '<li class="remote-keys-empty">발급된 접속 키가 없습니다.</li>';
    return;
  }
  listEl.innerHTML = items.map(k => {
    const isEditor = k.role === 'editor';
    const roleLabel = isEditor ? '편집자' : '열람자';
    const nextRole = isEditor ? 'viewer' : 'editor';
    const nextRoleLabel = isEditor ? '열람자로' : '편집자로';
    const metaText = k.readonly ? '환경변수' : _formatAccessKeyLastUsed(k.last_used_at);
    const actionsHtml = k.readonly
      ? '<span class="remote-key-role-badge">읽기 전용</span>'
      : `
        <button type="button" class="btn btn-secondary btn-sm" data-key-action="toggle-role" data-key-id="${escapeHtml(k.id)}" data-next-role="${nextRole}" data-key-label="${escapeHtml(k.label)}">${nextRoleLabel}</button>
        <button type="button" class="btn btn-secondary btn-sm" data-key-action="revoke" data-key-id="${escapeHtml(k.id)}" data-key-label="${escapeHtml(k.label)}" aria-label="${escapeHtml(k.label)} 폐기">${lucideIcon('trash-2', 'width="13" height="13"')}</button>
      `;
    return `
      <li class="remote-key-row">
        <div class="remote-key-row-top">
          <div class="remote-key-row-main">
            <span class="remote-key-role-badge ${isEditor ? 'is-editor' : ''}">${roleLabel}</span>
            <span class="remote-key-label-text">${escapeHtml(k.label)}</span>
          </div>
          <span class="remote-key-meta-text">${escapeHtml(metaText)}</span>
        </div>
        <div class="remote-key-row-actions">${actionsHtml}</div>
      </li>
    `;
  }).join('');
}

async function loadRemoteAccessKeys() {
  const listEl = document.getElementById('remoteAccessKeysList');
  const noAdminNotice = document.getElementById('remoteKeysNoAdminNotice');
  const btnToggle = document.getElementById('btnToggleIssueKeyForm');
  try {
    const res = await adminFetch('/api/auth/keys');
    if (!res.ok) {
      if (listEl) listEl.innerHTML = '<li class="remote-keys-empty">접속 키 목록을 불러오지 못했습니다.</li>';
      return;
    }
    const data = await res.json();
    _remoteKeysHasAdminPassword = Boolean(data.has_admin_password);
    if (noAdminNotice) noAdminNotice.hidden = _remoteKeysHasAdminPassword;
    if (btnToggle) btnToggle.disabled = !_remoteKeysHasAdminPassword;
    const keys = Array.isArray(data.keys) ? data.keys : [];
    _renderRemoteAccessKeysList(keys);
    if (state.settings) {
      state.settings.access_keys_count = keys.length;
    }
  } catch (_) {
    if (listEl) listEl.innerHTML = '<li class="remote-keys-empty">접속 키 목록을 불러오지 못했습니다.</li>';
  }
}

function _bindRemoteRolesModalOnce() {
  if (_remoteRolesBound) return;
  _remoteRolesBound = true;

  const modal = document.getElementById('remoteAccessConfigModal');
  const btnToggleForm = document.getElementById('btnToggleIssueKeyForm');
  const issueForm = document.getElementById('remoteKeyIssueForm');
  const btnCancelIssue = document.getElementById('btnCancelIssueKey');
  const btnSubmitIssue = document.getElementById('btnSubmitIssueKey');
  const inputLabel = document.getElementById('inputNewAccessKeyLabel');
  const selectRole = document.getElementById('selectNewAccessKeyRole');
  const inputCustom = document.getElementById('inputNewAccessKeyCustom');
  const feedbackEl = document.getElementById('remoteKeyIssueFeedback');
  const oneTimeBox = document.getElementById('remoteKeyOneTimeBox');
  const oneTimeCode = document.getElementById('remoteKeyOneTimeCode');
  const btnCopyOneTime = document.getElementById('btnCopyOneTimeKey');
  const btnDismissOneTime = document.getElementById('btnDismissOneTimeKey');
  const keysList = document.getElementById('remoteAccessKeysList');
  const permsBody = document.getElementById('remoteRolePermsTableBody');
  const btnResetPerms = document.getElementById('btnResetRolePermsDefault');

  if (modal) {
    modal.querySelectorAll('input[name="newKeyGenMode"].remote-cfg-radio').forEach(r => {
      r.addEventListener('change', () => {
        syncRemoteCfgSegments();
        if (inputCustom) {
          const isCustom = r.value === 'custom' && r.checked;
          inputCustom.hidden = !isCustom;
          if (isCustom) inputCustom.focus();
        }
      });
    });
  }

  const resetIssueForm = () => {
    if (inputLabel) inputLabel.value = '';
    if (selectRole) {
      const isPublicRead = Boolean(dom.modalAccessPolicyPublicRead && dom.modalAccessPolicyPublicRead.checked);
      selectRole.value = isPublicRead ? 'editor' : 'viewer';
    }
    const autoRadio = document.getElementById('newKeyModeAuto');
    if (autoRadio) autoRadio.checked = true;
    if (inputCustom) {
      inputCustom.value = '';
      inputCustom.hidden = true;
    }
    if (feedbackEl) {
      feedbackEl.className = 'remote-cfg-feedback';
      feedbackEl.textContent = '';
    }
    syncRemoteCfgSegments();
  };

  if (btnToggleForm && issueForm) {
    btnToggleForm.addEventListener('click', () => {
      const opening = issueForm.hidden;
      issueForm.hidden = !opening;
      if (opening) {
        resetIssueForm();
        if (inputLabel) inputLabel.focus();
      }
    });
  }

  if (btnCancelIssue && issueForm) {
    btnCancelIssue.addEventListener('click', () => {
      issueForm.hidden = true;
      resetIssueForm();
    });
  }

  if (btnSubmitIssue) {
    btnSubmitIssue.addEventListener('click', async () => {
      const label = (inputLabel ? inputLabel.value : '').trim();
      const role = selectRole ? selectRole.value : 'viewer';
      const customRadio = document.getElementById('newKeyModeCustom');
      const isCustom = Boolean(customRadio && customRadio.checked);
      const customKey = isCustom && inputCustom ? inputCustom.value.trim() : '';

      if (!label) {
        if (feedbackEl) {
          feedbackEl.className = 'remote-cfg-feedback is-error';
          feedbackEl.textContent = '접속 키 라벨을 입력해 주세요.';
        }
        if (inputLabel) inputLabel.focus();
        return;
      }
      if (isCustom && customKey.length < 8) {
        if (feedbackEl) {
          feedbackEl.className = 'remote-cfg-feedback is-error';
          feedbackEl.textContent = '접속 키는 최소 8자 이상이어야 합니다.';
        }
        if (inputCustom) inputCustom.focus();
        return;
      }

      btnSubmitIssue.disabled = true;
      try {
        const body = { label, role };
        if (isCustom) body.custom_key = customKey;
        const res = await adminFetch('/api/auth/keys', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body)
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
          if (feedbackEl) {
            feedbackEl.className = 'remote-cfg-feedback is-error';
            feedbackEl.textContent = data.detail || '접속 키 발급에 실패했습니다.';
          }
          return;
        }
        if (issueForm) issueForm.hidden = true;
        resetIssueForm();
        if (oneTimeBox && oneTimeCode && data.plain_key) {
          oneTimeCode.textContent = data.plain_key;
          oneTimeBox.hidden = false;
        }
        await loadRemoteAccessKeys();
        await loadNetworkInfo();
        showToast('접속 키를 발급했습니다', 'success');
      } catch (_) {
        if (feedbackEl) {
          feedbackEl.className = 'remote-cfg-feedback is-error';
          feedbackEl.textContent = '접속 키 발급 요청 중 오류가 발생했습니다.';
        }
      } finally {
        btnSubmitIssue.disabled = false;
      }
    });
  }

  if (btnCopyOneTime && oneTimeCode) {
    btnCopyOneTime.addEventListener('click', () => {
      const val = oneTimeCode.textContent || '';
      if (!val || !navigator.clipboard) return;
      navigator.clipboard.writeText(val).then(() => {
        showToast('접속 키를 복사했습니다', 'success');
      }).catch(() => {
        showToast('클립보드 복사 실패', 'error');
      });
    });
  }

  if (btnDismissOneTime && oneTimeBox && oneTimeCode) {
    btnDismissOneTime.addEventListener('click', () => {
      oneTimeCode.textContent = '';
      oneTimeBox.hidden = true;
    });
  }

  if (keysList) {
    keysList.addEventListener('click', async (e) => {
      const btn = e.target.closest('[data-key-action]');
      if (!btn) return;
      const action = btn.getAttribute('data-key-action');
      const keyId = btn.getAttribute('data-key-id');
      const keyLabel = btn.getAttribute('data-key-label') || '접속 키';
      if (!keyId) return;

      if (action === 'toggle-role') {
        const nextRole = btn.getAttribute('data-next-role');
        const nextName = nextRole === 'editor' ? '편집자' : '열람자';
        btn.disabled = true;
        try {
          const res = await adminFetch(`/api/auth/keys/${encodeURIComponent(keyId)}`, {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ role: nextRole })
          });
          if (res.ok) {
            await loadRemoteAccessKeys();
            await loadNetworkInfo();
            showToast(`${keyLabel} 역할을 ${nextName}로 변경했습니다`, 'success');
          } else {
            const err = await res.json().catch(() => ({}));
            showToast(err.detail || '역할 변경 실패', 'error');
          }
        } finally {
          btn.disabled = false;
        }
      } else if (action === 'revoke') {
        openSystemConfirmModal({
          title: '접속 키 폐기',
          body: `'${keyLabel}' 접속 키를 폐기할까요? 이 키로 연결된 기기는 즉시 로그아웃됩니다.`,
          confirmText: '폐기',
          confirmClass: 'btn-danger-solid',
          onConfirm: async () => {
            const res = await adminFetch(`/api/auth/keys/${encodeURIComponent(keyId)}`, {
              method: 'DELETE'
            });
            if (res.ok) {
              await loadRemoteAccessKeys();
              await loadNetworkInfo();
              showToast(`${keyLabel} 접속 키를 폐기했습니다`, 'success');
            } else {
              const err = await res.json().catch(() => ({}));
              showToast(err.detail || '접속 키 폐기 실패', 'error');
            }
          }
        });
      }
    });
  }

  if (permsBody) {
    permsBody.addEventListener('change', (e) => {
      const cb = e.target.closest('input[data-role-perm]');
      if (!cb) return;
      const role = cb.getAttribute('data-role-perm');
      const capKey = cb.getAttribute('data-cap-key');
      if (role && capKey && _remoteRolesDraftPerms[role]) {
        _remoteRolesDraftPerms[role][capKey] = Boolean(cb.checked);
        const statusTag = document.getElementById('remoteRolesPermsStatusTag');
        if (statusTag) {
          const isCustom = Object.keys(_computeRolePermsOverrides(_remoteRolesDraftPerms)).length > 0;
          statusTag.textContent = isCustom ? '사용자 지정' : '기본 3계층';
          statusTag.style.color = isCustom ? 'var(--accent-blue)' : 'var(--text-muted)';
        }
      }
    });
  }

  if (btnResetPerms) {
    btnResetPerms.addEventListener('click', () => {
      _remoteRolesDraftPerms = _buildDraftPermsFromSettings({});
      _renderRemoteRolePermsTable();
    });
  }
}

function initSystemUpdateUI() {
  const bindSecretToggle = (btn, input, itemLabel, shortLabel) => {
    if (!btn || !input) return;
    // 토글 버튼은 다른 아이콘 버튼(경로 복사·주소 복사)과 동일하게
    // data-tooltip + aria-label + aria-pressed 조합으로 상태를 노출한다.
    // (title 은 브라우저 기본 툴팁이 떠 커스텀 툴팁과 겹치므로 쓰지 않는다.)
    const syncState = (visible) => {
      const action = visible ? '숨기기' : '표시';
      btn.setAttribute('data-tooltip', `${shortLabel} ${action}`);
      btn.setAttribute('aria-label', `${itemLabel} ${action}`);
      btn.setAttribute('aria-pressed', String(visible));
    };
    btn.addEventListener('click', () => {
      const isPwd = input.type === 'password';
      input.type = isPwd ? 'text' : 'password';
      syncState(isPwd);
    });
  };

  bindSecretToggle(dom.btnToggleTokenVisibility, dom.settingGithubToken, 'GitHub 토큰', '토큰');
  bindSecretToggle(
    document.getElementById('btnToggleNlApiKeyVisibility'),
    document.getElementById('settingNlApiKey'),
    '국립중앙도서관 API 키',
    '키'
  );

  // 커스텀 업데이트 저장소 토글 및 연결 확인
  function normalizeCustomRepoInput(raw) {
    let s = String(raw || '').trim();
    if (/^https?:\/\/github\.com\//i.test(s)) {
      const parts = s.replace(/^https?:\/\/github\.com\//i, '').split(/[?#]/)[0].split('/').filter(Boolean);
      if (parts.length >= 2) {
        s = `${parts[0]}/${parts[1].replace(/\.git$/i, '')}`;
      }
    }
    return s;
  }

  function clearCustomRepoCheckStatus() {
    if (!dom.customRepoCheckStatus) return;
    dom.customRepoCheckStatus.textContent = '';
    dom.customRepoCheckStatus.classList.remove('is-ok', 'is-error');
  }

  if (dom.settingUseCustomRepoSegment) {
    dom.settingUseCustomRepoSegment.addEventListener('click', (e) => {
      const btn = e.target.closest('.btn-segment');
      if (!btn) return;
      const enabled = (btn.dataset.customRepo === 'on');
      dom.settingUseCustomRepoSegment.querySelectorAll('.btn-segment').forEach(b => {
        b.classList.toggle('active', b === btn);
      });
      syncCustomUpdateRepoUI(enabled);
      clearCustomRepoCheckStatus();
      triggerAutoSaveSettings(0);
    });
  }

  if (dom.settingUpdateRepo) {
    dom.settingUpdateRepo.addEventListener('input', clearCustomRepoCheckStatus);
    dom.settingUpdateRepo.addEventListener('blur', () => {
      const norm = normalizeCustomRepoInput(dom.settingUpdateRepo.value);
      if (norm !== dom.settingUpdateRepo.value) {
        dom.settingUpdateRepo.value = norm;
      }
    });
  }
  if (dom.settingGithubToken) {
    dom.settingGithubToken.addEventListener('input', clearCustomRepoCheckStatus);
  }

  if (dom.btnVerifyUpdateRepo) {
    dom.btnVerifyUpdateRepo.addEventListener('click', async () => {
      const btn = dom.btnVerifyUpdateRepo;
      const statusEl = dom.customRepoCheckStatus;
      const repoVal = normalizeCustomRepoInput(dom.settingUpdateRepo ? dom.settingUpdateRepo.value : '');
      if (dom.settingUpdateRepo && repoVal !== dom.settingUpdateRepo.value) {
        dom.settingUpdateRepo.value = repoVal;
      }
      const rawTok = dom.settingGithubToken ? dom.settingGithubToken.value.trim() : '';
      const tokVal = rawTok.includes('*') ? '' : rawTok;

      btn.disabled = true;
      btn.textContent = '확인 중...';
      if (statusEl) {
        statusEl.textContent = '연결 확인 중...';
        statusEl.classList.remove('is-ok', 'is-error');
      }
      try {
        const res = await adminFetch('/api/system/verify-update-repo', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ repo: repoVal, github_token: tokVal })
        });
        const data = await res.json();
        if (data.repo && dom.settingUpdateRepo && dom.settingUpdateRepo.value.trim() !== data.repo) {
          dom.settingUpdateRepo.value = data.repo;
        }
        if (statusEl) {
          statusEl.textContent = data.message || (data.accessible ? '접근 가능' : '접근 불가');
          statusEl.classList.toggle('is-ok', !!data.accessible);
          statusEl.classList.toggle('is-error', !data.accessible);
        }
      } catch (err) {
        if (statusEl) {
          statusEl.textContent = '네트워크 연결 실패';
          statusEl.classList.remove('is-ok');
          statusEl.classList.add('is-error');
        }
      } finally {
        btn.disabled = false;
        btn.textContent = '확인';
      }
    });
  }

  // Remote Access Config Modal Bindings
  if (dom.btnOpenRemoteConfigModal && !dom.btnOpenRemoteConfigModal.dataset.bound) {
    dom.btnOpenRemoteConfigModal.dataset.bound = 'true';
    dom.btnOpenRemoteConfigModal.addEventListener('click', openRemoteAccessConfigModal);
  }
  if (dom.btnCloseRemoteConfigModal) {
    dom.btnCloseRemoteConfigModal.addEventListener('click', closeRemoteAccessConfigModal);
  }
  if (dom.btnCancelRemoteConfig) {
    dom.btnCancelRemoteConfig.addEventListener('click', closeRemoteAccessConfigModal);
  }
  if (dom.btnSaveRemoteConfig) {
    dom.btnSaveRemoteConfig.addEventListener('click', saveRemoteAccessConfig);
  }
  // v0.10.18: 선택 단추 표시 갱신. 261107 D-8: 무암호(관리할 때만)에서도 비밀번호 칸은 숨기지 않는다.
  document.querySelectorAll('#remoteAccessConfigModal .remote-cfg-radio').forEach(input => {
    input.addEventListener('change', () => {
      syncRemoteCfgSegments();
      updateModalPasswordFeedback();
    });
  });
  if (dom.modalSettingAccessToken) {
    dom.modalSettingAccessToken.addEventListener('input', updateModalPasswordFeedback);
  }
  if (dom.modalSettingAccessTokenConfirm) {
    dom.modalSettingAccessTokenConfirm.addEventListener('input', updateModalPasswordFeedback);
  }
  if (dom.btnToggleModalAccessToken && dom.modalSettingAccessToken) {
    dom.btnToggleModalAccessToken.addEventListener('click', () => {
      const isPwd = dom.modalSettingAccessToken.type === 'password';
      dom.modalSettingAccessToken.type = isPwd ? 'text' : 'password';
      dom.btnToggleModalAccessToken.setAttribute('aria-label', isPwd ? '관리자 키 숨기기' : '관리자 키 표시');
    });
  }
  if (dom.btnToggleModalAccessTokenConfirm && dom.modalSettingAccessTokenConfirm) {
    dom.btnToggleModalAccessTokenConfirm.addEventListener('click', () => {
      const isPwd = dom.modalSettingAccessTokenConfirm.type === 'password';
      dom.modalSettingAccessTokenConfirm.type = isPwd ? 'text' : 'password';
      dom.btnToggleModalAccessTokenConfirm.setAttribute('aria-label', isPwd ? '관리자 키 확인 숨기기' : '관리자 키 확인 표시');
    });
  }
  setupBackdropDismiss(dom.remoteAccessConfigModal, closeRemoteAccessConfigModal);

  // Settings Bundle Export/Import Modal Bindings (A5)
  if (dom.btnOpenSettingsBundleExport && !dom.btnOpenSettingsBundleExport.dataset.bound) {
    dom.btnOpenSettingsBundleExport.dataset.bound = 'true';
    dom.btnOpenSettingsBundleExport.addEventListener('click', openSettingsBundleExportModal);
  }
  if (dom.btnCloseSettingsBundleExportModal) {
    dom.btnCloseSettingsBundleExportModal.addEventListener('click', closeSettingsBundleExportModal);
  }
  if (dom.btnCancelSettingsBundleExport) {
    dom.btnCancelSettingsBundleExport.addEventListener('click', closeSettingsBundleExportModal);
  }
  if (dom.btnConfirmSettingsBundleExport) {
    dom.btnConfirmSettingsBundleExport.addEventListener('click', exportSettingsBundle);
  }
  setupBackdropDismiss(dom.settingsBundleExportModal, closeSettingsBundleExportModal);

  if (dom.btnOpenSettingsBundleImport && !dom.btnOpenSettingsBundleImport.dataset.bound) {
    dom.btnOpenSettingsBundleImport.dataset.bound = 'true';
    dom.btnOpenSettingsBundleImport.addEventListener('click', triggerSettingsBundleFilePick);
  }
  const btnChooseAnotherBundle = document.getElementById('btnChooseAnotherBundleFile');
  if (btnChooseAnotherBundle && !btnChooseAnotherBundle.dataset.bound) {
    btnChooseAnotherBundle.dataset.bound = 'true';
    btnChooseAnotherBundle.addEventListener('click', triggerSettingsBundleFilePick);
  }
  if (dom.inputSettingsBundleFile && !dom.inputSettingsBundleFile.dataset.bound) {
    dom.inputSettingsBundleFile.dataset.bound = 'true';
    dom.inputSettingsBundleFile.addEventListener('change', handleSettingsBundleFileChange);
  }
  if (dom.btnCloseSettingsBundleImportModal) {
    dom.btnCloseSettingsBundleImportModal.addEventListener('click', closeSettingsBundleImportModal);
  }
  if (dom.btnCancelSettingsBundleImport) {
    dom.btnCancelSettingsBundleImport.addEventListener('click', closeSettingsBundleImportModal);
  }
  if (dom.btnConfirmSettingsBundleImport) {
    dom.btnConfirmSettingsBundleImport.addEventListener('click', applyImportedSettingsBundle);
  }
  setupBackdropDismiss(dom.settingsBundleImportModal, closeSettingsBundleImportModal);

  // Admin Auth Modal Bindings
  if (dom.btnCloseAdminAuthModal) {
    dom.btnCloseAdminAuthModal.addEventListener('click', () => closeAdminAuthModal(null));
  }
  if (dom.btnCancelAdminAuth) {
    dom.btnCancelAdminAuth.addEventListener('click', () => closeAdminAuthModal(null));
  }
  if (dom.btnSubmitAdminAuth) {
    dom.btnSubmitAdminAuth.addEventListener('click', handleAdminAuthSubmit);
  }
  if (dom.inputAdminAuthPassword) {
    dom.inputAdminAuthPassword.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') handleAdminAuthSubmit();
    });
  }
  if (dom.btnToggleAdminAuthPassword && dom.inputAdminAuthPassword) {
    dom.btnToggleAdminAuthPassword.addEventListener('click', () => {
      const isPwd = dom.inputAdminAuthPassword.type === 'password';
      dom.inputAdminAuthPassword.type = isPwd ? 'text' : 'password';
      dom.btnToggleAdminAuthPassword.setAttribute('aria-label', isPwd ? '접속 키 숨기기' : '접속 키 표시');
    });
  }
  setupBackdropDismiss(dom.adminAuthModal, () => closeAdminAuthModal(null));

  async function runManualUpdateCheck(btn, idleInnerHtml, isStoreTrigger = false) {
    if (!btn || btn.disabled) return;
    // 두 업데이트 버튼은 아이콘 없이 텍스트만 유지한다.
    // (아이콘은 카드 제목의 rocket 하나로 집약)
    btn.disabled = true;
    btn.innerHTML = '<span>확인 중...</span>';

    try {
      const rawInputToken = (!isStoreTrigger && dom.settingGithubToken) ? dom.settingGithubToken.value.trim() : '';
      const inputToken = rawInputToken.includes('*') ? '' : rawInputToken;
      const headers = inputToken ? { 'X-GitHub-Token': inputToken } : {};
      const res = await adminFetch('/api/system/check-update', { headers });
      const data = await res.json();

      if (!isStoreTrigger) {
        if (dom.sysUpdateFeedback) {
          dom.sysUpdateFeedback.style.display = 'block';
        }
        if (dom.sysUpdateBanner) {
          dom.sysUpdateBanner.classList.remove('update-available', 'no-update', 'update-error');
        }
      }

      if (data.success) {
        if (data.has_update) {
          try { localStorage.removeItem('paperdana_dismissed_update_version'); } catch (_) { }
        }
        if (typeof global.cacheSystemUpdateInfo === 'function') {
          global.cacheSystemUpdateInfo(data);
        }
        renderSystemUpdateResult(data);
        if (data.has_update) {
          showToast(data.token_saved ? `토큰 저장 완료 (새 v${data.remote_version} 발견)` : `새 v${data.remote_version} 업데이트 발견`, 'info');
        } else {
          showToast(data.token_saved ? 'GitHub 토큰 저장 완료' : '현재 최신 버전입니다.', 'success');
        }
      } else {
        if (!isStoreTrigger) {
          if (dom.sysUpdateBanner) dom.sysUpdateBanner.classList.add('update-error');
          if (dom.sysUpdateIcon) {
            dom.sysUpdateIcon.innerHTML = `
              ${lucideIcon('circle-alert', `width="20" height="20" stroke="var(--accent-red)"`)}
            `;
          }
          if (dom.sysUpdateTitle) {
            dom.sysUpdateTitle.textContent = '업데이트 확인 실패';
          }
          if (dom.sysUpdateDesc) {
            dom.sysUpdateDesc.textContent = data.error || '원격 GitHub 저장소와의 통신 중 오류가 발생했습니다. 토큰 또는 네트워크 상태를 확인하세요.';
          }
          if (dom.btnApplyUpdateWeb) {
            dom.btnApplyUpdateWeb.disabled = true;
          }
          const notesBoxErr = document.getElementById('sysReleaseNotesBox');
          if (notesBoxErr) notesBoxErr.style.display = 'none';
        }
        showToast('업데이트 확인 실패: ' + (data.error || '오류 발생'), 'error');
      }
    } catch (err) {
      if (!isStoreTrigger) {
        const notesBoxCatch = document.getElementById('sysReleaseNotesBox');
        if (notesBoxCatch) notesBoxCatch.style.display = 'none';
        if (dom.btnApplyUpdateWeb) dom.btnApplyUpdateWeb.disabled = true;
        if (dom.sysUpdateFeedback) dom.sysUpdateFeedback.style.display = 'block';
        if (dom.sysUpdateBanner) {
          dom.sysUpdateBanner.classList.remove('update-available', 'no-update');
          dom.sysUpdateBanner.classList.add('update-error');
        }
        if (dom.sysUpdateTitle) dom.sysUpdateTitle.textContent = '애플리케이션 통신 오류';
        if (dom.sysUpdateDesc) dom.sysUpdateDesc.textContent = '업데이트 확인 요청 중 네트워크 오류가 발생했습니다: ' + err.message;
      }
      showToast('네트워크 오류 발생', 'error');
    } finally {
      btn.disabled = false;
      btn.innerHTML = idleInnerHtml;
    }
  }

  if (dom.btnCheckUpdateWeb) {
    dom.btnCheckUpdateWeb.addEventListener('click', () => {
      runManualUpdateCheck(dom.btnCheckUpdateWeb, '<span id="btnCheckUpdateText">최신 버전 확인</span>', false);
    });
  }
  if (dom.btnCheckUpdateStore) {
    dom.btnCheckUpdateStore.addEventListener('click', () => {
      runManualUpdateCheck(dom.btnCheckUpdateStore, '<span id="btnCheckUpdateStoreText">최신 버전 확인</span>', true);
    });
  }


  const btnOpenFeedbackFromSettings = document.getElementById('btnOpenFeedbackFromSettings');
  if (btnOpenFeedbackFromSettings && !btnOpenFeedbackFromSettings.dataset.bound) {
    btnOpenFeedbackFromSettings.dataset.bound = 'true';
    btnOpenFeedbackFromSettings.addEventListener('click', () => {
      if (typeof global.openHelpFeedbackSection === 'function') {
        global.openHelpFeedbackSection();
      } else if (typeof global.openHelpView === 'function') {
        global.openHelpView('credits');
      }
    });
  }

  if (dom.btnApplyUpdateWeb) {
    dom.btnApplyUpdateWeb.addEventListener('click', () => {
      openSystemConfirmModal({
        title: 'Paperdana 업데이트',
        subtitle: '최신 버전을 적용하고 애플리케이션을 재시작합니다.',
        body: '소요 시간은 약 15~30초이며 완료 후 페이지가 새로고침됩니다.',
        confirmText: '업데이트 시작',
        confirmClass: 'btn-primary',
        onConfirm: async () => {
          try {
            dom.btnApplyUpdateWeb.disabled = true;

            let currentBuild = '';
            try {
              const prePing = await fetch('/api/system/ping', { cache: 'no-store' });
              if (prePing.ok) {
                const preData = await prePing.json();
                currentBuild = preData.build || '';
              }
            } catch (_) { }

            const rawInputToken = dom.settingGithubToken ? dom.settingGithubToken.value.trim() : '';
            const inputToken = rawInputToken.includes('*') ? '' : rawInputToken;
            const headers = inputToken ? { 'X-GitHub-Token': inputToken } : {};
            const res = await adminFetch('/api/system/update', { method: 'POST', headers });
            if (!res.ok) {
              const err = await res.json().catch(() => ({}));
              showToast(`업데이트 시작 실패`, 'error');
              dom.btnApplyUpdateWeb.disabled = false;
              return;
            }

            // Show full-screen overlay once update process has officially started
            window._isBypassingUnloadGuard = true;

            // Compute version diff description: {현재 버전} {현재 빌드} → {최신 버전} {최신 빌드}
            let versionDesc = '최신 버전을 적용하고 애플리케이션을 재시작하는 중입니다.';
            const curV = state.updateInfo?.current_version || (dom.sysCurrentVersionBadge ? dom.sysCurrentVersionBadge.textContent.replace(/^v/, '') : '');
            const curB = state.updateInfo?.current_build || (dom.sysCurrentBuildBadge ? dom.sysCurrentBuildBadge.textContent.replace(/^Build\s*/i, '') : '');
            const remV = state.updateInfo?.remote_version || '';
            const remB = state.updateInfo?.remote_build || '';

            if (curV && remV) {
              const fromStr = curB ? `v${curV} (${curB})` : `v${curV}`;
              const toStr = remB ? `v${remV} (${remB})` : `v${remV}`;
              versionDesc = `<span class="update-version-diff"><span class="update-version-from">${escapeHtml(fromStr)}</span><span class="update-version-arrow">→</span><strong class="update-version-to">${escapeHtml(toStr)}</strong></span>`;
            }

            showSystemProgressOverlay('업데이트 중...', versionDesc);

            // Run animated polling (업데이트 시에는 포트가 변경되지 않으므로 상대 경로 핑 및 새로고침 유지)
            let elapsed = 0;
            let isReconnected = false;
            let serverWentDown = false;
            let consecutivePings = 0;

            const updateInterval = setInterval(async () => {
              elapsed += 1;

              if (elapsed >= 3 && !isReconnected) {
                let pingSuccess = false;

                try {
                  const pingRes = await pingWithTimeout('/api/system/ping', 1800);
                  if (pingRes && pingRes.ok) {
                    const pingData = await pingRes.json();
                    const isNewBuild = currentBuild && pingData.build && (pingData.build !== currentBuild);
                    if (pingData.status === 'ok' && (serverWentDown || isNewBuild || elapsed >= 14)) {
                      pingSuccess = true;
                    }
                  } else {
                    serverWentDown = true;
                    consecutivePings = 0;
                  }
                } catch (e) {
                  serverWentDown = true;
                  consecutivePings = 0;
                }

                if (pingSuccess) {
                  consecutivePings += 1;
                  if (consecutivePings >= 2) {
                    isReconnected = true;
                    clearInterval(updateInterval);
                    window._isBypassingUnloadGuard = true;
                    if (dom.updateProgressTitle) dom.updateProgressTitle.textContent = '업데이트 완료';
                    if (dom.updateProgressDesc) dom.updateProgressDesc.textContent = '페이지를 새로고침합니다.';
                    setTimeout(() => {
                      if (window.location.hash.startsWith('#settings')) {
                        history.replaceState(null, '', `${window.location.pathname}${window.location.search}#library`);
                      }
                      window.location.reload(true);
                    }, 1200);
                    return;
                  }
                }
              }

              if (elapsed >= 60 && !isReconnected) {
                clearInterval(updateInterval);
                if (dom.updateProgressDesc) {
                  dom.updateProgressDesc.innerHTML = '애플리케이션 응답이 지연되고 있습니다. 브라우저를 <a href="#" role="button" class="manual-reload-link" style="color:var(--accent-blue);font-weight:600;">새로고침</a>하세요.';
                  const reloadLink = dom.updateProgressDesc.querySelector('.manual-reload-link');
                  if (reloadLink) {
                    reloadLink.onclick = (e) => {
                      e.preventDefault();
                      window._isBypassingUnloadGuard = true;
                      if (window.location.hash.startsWith('#settings')) {
                        history.replaceState(null, '', `${window.location.pathname}${window.location.search}#library`);
                      }
                      window.location.reload();
                    };
                  }
                }
              }
            }, 1000);

          } catch (err) {
            hideSystemProgressOverlay();
            showToast(`업데이트 요청 중 오류 발생`, 'error');
            dom.btnApplyUpdateWeb.disabled = false;
          }
        }
      });
    });
  }

  // Server Restart button handler
  if (dom.btnRestartServerWeb) {
    dom.btnRestartServerWeb.addEventListener('click', () => {
      openSystemConfirmModal({
        title: 'Paperdana 재시작',
        body: '재시작 후 페이지가 새로고침됩니다(약 10~15초 소요). 지금 재시작할까요?',
        confirmText: '애플리케이션 재시작',
        confirmClass: 'btn-primary',
        onConfirm: async () => {
          try {
            dom.btnRestartServerWeb.disabled = true;

            // Target port determination: 도메인/역방향 프록시 접속 시에는 포트 강제 리다이렉트 금지
            const hasExplicitPort = Boolean(window.location.port);
            const currentBrowserPort = hasExplicitPort ? parseInt(window.location.port, 10) : null;
            const savedPort = state.settings?.server_port || 8282;
            const rawInputPort = dom.settingServerPort ? parseInt(dom.settingServerPort.value, 10) : savedPort;
            const effectivePort = (!isNaN(rawInputPort) && rawInputPort >= 1024 && rawInputPort <= 65535) ? rawInputPort : savedPort;

            // If user edited port in input field but hasn't saved yet, save it before requesting restart
            if (effectivePort !== savedPort) {
              if (state.settings) state.settings.server_port = effectivePort;
              await saveUserSettings(false, false);
            }

            // 디버그 샌드박스(tray_app.py)는 기본 설정 포트 8282를 자동으로 8283으로 격리 기동한다
            const isDevSandbox = Boolean(
              state.isDevWorkspace ||
              (window.__PAPERDANA_DESKTOP_SHELL__ && window.__PAPERDANA_DESKTOP_SHELL__.isDebug)
            );
            const expectedRestartPort = (isDevSandbox && effectivePort === 8282) ? 8283 : effectivePort;

            const isPortChanged = Boolean(
              hasExplicitPort &&
              currentBrowserPort &&
              expectedRestartPort &&
              expectedRestartPort !== currentBrowserPort
            );
            const targetPort = isPortChanged ? expectedRestartPort : null;

            const res = await adminFetch('/api/system/restart', { method: 'POST' });
            if (!res.ok) {
              const err = await res.json().catch(() => ({}));
              showToast(`애플리케이션 재시작 요청 실패`, 'error');
              dom.btnRestartServerWeb.disabled = false;
              return;
            }

            // Show full-screen overlay once restart request is successfully sent
            window._isBypassingUnloadGuard = true;
            showSystemProgressOverlay('애플리케이션 재시작 중...', '애플리케이션이 준비되면 페이지가 새로고침됩니다.');

            let elapsed = 0;
            let isReconnected = false;
            let serverWentDown = false;
            let consecutivePings = 0;

            const restartInterval = setInterval(async () => {
              elapsed += 1;

              if (elapsed >= 2 && !isReconnected) {
                let pingSuccess = false;

                // If port changed, ping new port first
                if (isPortChanged) {
                  try {
                    const newPingUrl = `${window.location.protocol}//${window.location.hostname}:${targetPort}/api/system/ping`;
                    const pingResNew = await pingWithTimeout(newPingUrl, 1800);
                    if (pingResNew && pingResNew.ok) {
                      const pingDataNew = await pingResNew.json();
                      if (pingDataNew.status === 'ok') pingSuccess = true;
                    }
                  } catch (e) { }
                }

                // If new port ping did not succeed, try standard relative ping
                if (!pingSuccess) {
                  try {
                    const pingRes = await pingWithTimeout('/api/system/ping', 1800);
                    if (pingRes && pingRes.ok) {
                      const pingData = await pingRes.json();
                      if (pingData.status === 'ok' && (serverWentDown || elapsed >= 8)) {
                        pingSuccess = true;
                      }
                    } else {
                      serverWentDown = true;
                      consecutivePings = 0;
                    }
                  } catch (e) {
                    serverWentDown = true;
                    consecutivePings = 0;
                  }
                }

                if (pingSuccess) {
                  consecutivePings += 1;
                  if (consecutivePings >= 2) {
                    isReconnected = true;
                    clearInterval(restartInterval);
                    window._isBypassingUnloadGuard = true;
                    if (dom.updateProgressTitle) dom.updateProgressTitle.textContent = '재시작 완료';
                    if (dom.updateProgressDesc) dom.updateProgressDesc.textContent = isPortChanged ? `새 포트(${targetPort})로 이동합니다.` : '페이지를 새로고침합니다.';
                    setTimeout(() => {
                      const targetHash = window.location.hash.startsWith('#settings') ? '#library' : window.location.hash;
                      if (isPortChanged) {
                        const newUrl = `${window.location.protocol}//${window.location.hostname}:${targetPort}${window.location.pathname}${window.location.search}${targetHash}`;
                        window.location.href = newUrl;
                      } else {
                        if (window.location.hash.startsWith('#settings')) {
                          history.replaceState(null, '', `${window.location.pathname}${window.location.search}#library`);
                        }
                        window.location.reload(true);
                      }
                    }, 1200);
                    return;
                  }
                }
              }

              if (elapsed >= 40 && !isReconnected) {
                clearInterval(restartInterval);
                if (dom.updateProgressDesc) {
                  const retryUrl = isPortChanged ? `${window.location.protocol}//${window.location.hostname}:${targetPort}` : window.location.href;
                  const retryLabel = isPortChanged ? '새 주소로 접속' : '새로고침';
                  dom.updateProgressDesc.textContent = '';
                  dom.updateProgressDesc.appendChild(document.createTextNode('애플리케이션 응답이 지연되고 있습니다. 브라우저를 '));
                  const retryLink = document.createElement('a');
                  retryLink.href = retryUrl;
                  retryLink.style.color = 'var(--accent-blue)';
                  retryLink.style.fontWeight = '600';
                  retryLink.textContent = retryLabel;
                  dom.updateProgressDesc.appendChild(retryLink);
                  dom.updateProgressDesc.appendChild(document.createTextNode('하세요.'));
                }
              }
            }, 1000);

          } catch (err) {
            hideSystemProgressOverlay();
            showToast(`애플리케이션 재시작 요청 중 오류 발생`, 'error');
            dom.btnRestartServerWeb.disabled = false;
          }
        }
      });
    });
  }
}

/* ==========================================================================
   Settings Form Population & Modal Control (Transferred from citations.js)
   ========================================================================== */

function populateSettingsForm(settings) {
  const s = settings || {
    server_port: 8282,
    active_port: 8282,
    marker_labels: { star: '', heart: '', circle: '', cross: '', check: '', memo: '', attachment: '', missing: '' },
    card_display: { show_author: true, show_year: true, show_journal: true },
    card_size: 'medium',
    thumbnail_height: 'medium',
    default_sort: 'year_desc'
  };

  const libName = s.library_name || libraryState.current?.name || '';
  if (dom.settingLibraryName) dom.settingLibraryName.value = libName;

  const ml = s.marker_labels || {};
  if (dom.settingMarkerStar) dom.settingMarkerStar.value = ml.star !== undefined && ml.star !== null ? ml.star : '';
  if (dom.settingMarkerHeart) dom.settingMarkerHeart.value = ml.heart !== undefined && ml.heart !== null ? ml.heart : '';
  if (dom.settingMarkerCircle) dom.settingMarkerCircle.value = ml.circle !== undefined && ml.circle !== null ? ml.circle : '';
  if (dom.settingMarkerCross) dom.settingMarkerCross.value = ml.cross !== undefined && ml.cross !== null ? ml.cross : '';
  if (dom.settingMarkerCheck) dom.settingMarkerCheck.value = ml.check !== undefined && ml.check !== null ? ml.check : '';
  if (dom.settingMarkerMemo) dom.settingMarkerMemo.value = ml.memo !== undefined && ml.memo !== null ? ml.memo : '';
  if (dom.settingMarkerAttachment) dom.settingMarkerAttachment.value = ml.attachment !== undefined && ml.attachment !== null ? ml.attachment : '';
  if (dom.settingMarkerMissing) dom.settingMarkerMissing.value = ml.missing !== undefined && ml.missing !== null ? ml.missing : '';

  let localCardDisplay = null;
  try {
    const rawCd = localStorage.getItem('paperdana_card_display');
    if (rawCd) localCardDisplay = JSON.parse(rawCd);
  } catch (_) { }
  const cd = localCardDisplay || s.card_display || {};
  if (dom.settingShowAuthor) dom.settingShowAuthor.checked = cd.show_author !== false;
  if (dom.settingShowYear) dom.settingShowYear.checked = cd.show_year !== false;
  if (dom.settingShowJournal) dom.settingShowJournal.checked = cd.show_journal !== false;

  const size = localStorage.getItem('paperdana_card_size') || s.card_size || 'medium';
  if (dom.settingCardSizeSegment) {
    dom.settingCardSizeSegment.querySelectorAll('.btn-segment').forEach(btn => {
      btn.classList.toggle('active', btn.dataset.size === size);
    });
  }

  // Thumbnail Height (small, medium, large, xlarge)
  let rawThumbHeight = localStorage.getItem('paperdana_thumbnail_height') || s.thumbnail_height || 'medium';
  if (rawThumbHeight === 'low') rawThumbHeight = 'small';
  else if (rawThumbHeight === 'high') rawThumbHeight = 'xlarge';
  else if (rawThumbHeight === 'none') rawThumbHeight = 'medium';

  if (dom.settingThumbnailHeightSegment) {
    dom.settingThumbnailHeightSegment.querySelectorAll('.btn-segment').forEach(btn => {
      btn.classList.toggle('active', btn.dataset.height === rawThumbHeight);
    });
  }

  // Thumbnail Visibility checkbox
  const isThumbVisible = (cd.show_thumbnail !== false && cd.hide_thumbnails !== true);
  if (dom.chkDisplayThumbnail) {
    dom.chkDisplayThumbnail.checked = isThumbVisible;
  }
  if (dom.settingThumbSizeSection) {
    dom.settingThumbSizeSection.classList.toggle('disabled', !isThumbVisible);
  }

  // 서가 리스트형·시트형 너비 및 높이 (기기별, 상호 분리 저장)
  const listWidth = localStorage.getItem('paperdana_list_width') || 'medium';
  if (dom.settingListWidthSegment) {
    dom.settingListWidthSegment.querySelectorAll('.btn-segment').forEach(btn => {
      btn.classList.toggle('active', btn.dataset.width === listWidth);
    });
  }
  const sheetWidth = localStorage.getItem('paperdana_sheet_width') || 'medium';
  if (dom.settingSheetWidthSegment) {
    dom.settingSheetWidthSegment.querySelectorAll('.btn-segment').forEach(btn => {
      btn.classList.toggle('active', btn.dataset.width === sheetWidth);
    });
  }
  const listHeight = localStorage.getItem('paperdana_list_row_height') || 'medium';
  if (dom.settingListHeightSegment) {
    dom.settingListHeightSegment.querySelectorAll('.btn-segment').forEach(btn => {
      btn.classList.toggle('active', btn.dataset.height === listHeight);
    });
  }

  // 상세 보기 화면 너비 (기기별, 상세 전용)
  const detailWidth = localStorage.getItem('paperdana_detail_content_width') || 'medium';
  if (dom.settingDetailWidthSegment) {
    dom.settingDetailWidthSegment.querySelectorAll('.btn-segment').forEach(btn => {
      btn.classList.toggle('active', btn.dataset.width === detailWidth);
    });
  }

  // 왼쪽 사이드바 (기기별, 단계 1: 전체, 2: 축소, 3: 숨김)
  const leftStage = (typeof state !== 'undefined' && state.sidebarStage) || (Number(localStorage.getItem('paperdana_sidebar_stage')) || 1);
  if (dom.settingLeftSidebarSegment) {
    dom.settingLeftSidebarSegment.querySelectorAll('.btn-segment').forEach(btn => {
      btn.classList.toggle('active', Number(btn.dataset.stage) === leftStage);
    });
  }

  // 오른쪽 사이드바 (기기별, 1: 전체, 2: 축소, 3: 숨김)
  const rightStage = (typeof state !== 'undefined' && state.rightSidebarStage) || (Number(localStorage.getItem('paperdana_right_sidebar_stage')) || (localStorage.getItem('paperdana_right_sidebar_hidden') === 'true' ? 3 : 2));
  const rightMode = (rightStage === 1) ? 'full' : ((rightStage === 3) ? 'hidden' : 'mini');
  if (dom.settingRightSidebarSegment) {
    dom.settingRightSidebarSegment.querySelectorAll('.btn-segment').forEach(btn => {
      btn.classList.toggle('active', btn.dataset.mode === rightMode);
    });
  }

  // 오른쪽 사이드바 자동 펼치기 (기기별)
  const autoExpand = (localStorage.getItem('paperdana_auto_expand_right_sidebar') !== 'false');
  if (dom.settingAutoExpandRightSidebarSegment) {
    dom.settingAutoExpandRightSidebarSegment.querySelectorAll('.btn-segment').forEach(btn => {
      btn.classList.toggle('active', (btn.dataset.autoExpand === 'true') === autoExpand);
    });
  }

  // 상단 도킹바 표시 모드 (기기별, 기본값: 켜기)
  const topBarMode = (window.PaperdanaTopBar && typeof window.PaperdanaTopBar.getMode === 'function')
    ? window.PaperdanaTopBar.getMode()
    : (localStorage.getItem('paperdana_topbar_mode') || 'on');
  if (dom.settingTopBarModeSegment) {
    const validTopMode = (topBarMode === 'auto' || topBarMode === 'off') ? topBarMode : 'on';
    dom.settingTopBarModeSegment.querySelectorAll('.btn-segment').forEach(btn => {
      btn.classList.toggle('active', btn.dataset.topbarMode === validTopMode);
    });
  }

  // 하단 탭 바 상태 및 표기 방식 (기기별, 기본값: 보임 / 전체)
  const tabBarHidden = (window.WorkspaceTabs && typeof window.WorkspaceTabs.isTabBarHidden === 'function')
    ? window.WorkspaceTabs.isTabBarHidden()
    : (localStorage.getItem('paperdana_tabbar_hidden') === 'true');
  if (dom.settingTabBarStateSegment) {
    const targetVal = tabBarHidden ? 'hidden' : 'visible';
    dom.settingTabBarStateSegment.querySelectorAll('.btn-segment').forEach(btn => {
      btn.classList.toggle('active', btn.dataset.tabbarState === targetVal);
    });
  }
  const tabBarLabelMode = (window.WorkspaceTabs && typeof window.WorkspaceTabs.getTabBarLabelMode === 'function')
    ? window.WorkspaceTabs.getTabBarLabelMode()
    : (localStorage.getItem('paperdana_tabbar_label_mode') || 'full');
  if (dom.settingTabBarLabelModeSegment) {
    const targetMode = (tabBarLabelMode === 'compact' || tabBarLabelMode === 'icon') ? tabBarLabelMode : 'full';
    dom.settingTabBarLabelModeSegment.querySelectorAll('.btn-segment').forEach(btn => {
      btn.classList.toggle('active', btn.dataset.tabbarLabelMode === targetMode);
    });
  }

  // 로고 글꼴 (v0.10.17, 기기별 실험 기능)
  const brandKo = (localStorage.getItem('paperdana_brand_wordmark') === 'ko');
  if (dom.settingBrandWordmarkSegment) {
    dom.settingBrandWordmarkSegment.querySelectorAll('.btn-segment').forEach(btn => {
      btn.classList.toggle('active', (btn.dataset.brandWordmark === 'ko') === brandKo);
    });
  }

  // 서가 항목 모서리 둥글기 (기기별 테스트 기능)
  const rawLibRadius = localStorage.getItem('paperdana_library_radius');
  const libRadius = (rawLibRadius === 'none' || rawLibRadius === 'large' || rawLibRadius === 'xlarge')
    ? rawLibRadius
    : 'default';
  if (dom.settingLibraryRadiusSegment) {
    dom.settingLibraryRadiusSegment.querySelectorAll('.btn-segment').forEach(btn => {
      btn.classList.toggle('active', (btn.dataset.libraryRadius || 'default') === libRadius);
    });
  }

  // 미니 사이드바 너비 & 버튼 크기 (기기별, 사이드바 전용)
  const miniRail = localStorage.getItem('paperdana_mini_rail') || 'normal';
  if (dom.settingMiniRailSegment) {
    dom.settingMiniRailSegment.querySelectorAll('.btn-segment').forEach(btn => {
      btn.classList.toggle('active', (btn.dataset.miniRail || 'normal') === miniRail);
    });
  }
  if (typeof window.applyMiniRailBtnSize === 'function') {
    window.applyMiniRailBtnSize(localStorage.getItem('paperdana_mini_rail_btn') || 'md', false);
  }

  // 오른쪽 사이드바 버튼 고정 (v0.10.65)
  if (typeof window.syncSettingsRailButtonsUI === 'function') {
    window.syncSettingsRailButtonsUI();
  }

  const layout = localStorage.getItem('paperdana_view_layout') || s.view_layout || 'card';
  if (dom.settingViewLayoutSegment) {
    dom.settingViewLayoutSegment.querySelectorAll('.btn-segment').forEach(btn => {
      btn.classList.toggle('active', btn.dataset.layout === layout);
    });
  }
  syncDesignLayoutOptionsVisibility(layout);

  const localTheme = localStorage.getItem('paperdana_theme');
  const appTheme = toDomThemeId(localTheme || document.documentElement.getAttribute('data-theme') || s.theme || 'light');
  if (dom.settingAppThemeSegment) {
    dom.settingAppThemeSegment.querySelectorAll('.btn-segment').forEach(btn => {
      const bTheme = toDomThemeId(btn.dataset.theme || '');
      btn.classList.toggle('active', bTheme === appTheme);
    });
  }
  if (dom.settingAppThemeStyle) {
    if (typeof syncThemeStyleOptions === 'function') syncThemeStyleOptions(appTheme);
    dom.settingAppThemeStyle.value = getThemeStyleValue(appTheme);
  }
  if (dom.settingInvertDarkThumbnails) {
    const localInvert = localStorage.getItem('paperdana_dark_thumbnail_invert');
    const isInv = localInvert !== null
      ? (localInvert === 'true')
      : (s.invert_dark_thumbnails !== false);
    dom.settingInvertDarkThumbnails.checked = isInv;
    const btnOn = document.getElementById('btnInvertDarkThumbnailsOn');
    const btnOff = document.getElementById('btnInvertDarkThumbnailsOff');
    if (btnOn) btnOn.classList.toggle('active', isInv);
    if (btnOff) btnOff.classList.toggle('active', !isInv);
  }
  if (dom.settingTexturePreset) {
    // 값 해석은 app.js 의 헬퍼 한 곳에서만 한다 (화이트리스트 검증 포함).
    dom.settingTexturePreset.value = getTextureValue();
  }
  if (dom.settingBackgroundTexture) {
    dom.settingBackgroundTexture.checked = isTextureEnabled(getTextureValue());
  }
  // 적용 표면 3종(기기별) 체크 상태와 disabled 를 저장 값에 맞춘다.
  applyTextureScope();
  // 강도 세그먼트 active 와 disabled 를 저장 값에 맞춘다.
  applyTextureStrength(getTextureStrength());

  const localSort = localStorage.getItem('paperdana_default_sort');
  if (dom.settingDefaultSort) dom.settingDefaultSort.value = localSort || s.default_sort || 'year_desc';

  // 최근 추가된 글 강조 (기본값: 켜기)
  const isHighlightRecent = (s.highlight_recent_papers !== false);
  if (dom.settingHighlightRecentSegment) {
    dom.settingHighlightRecentSegment.querySelectorAll('.btn-segment').forEach(btn => {
      const mode = btn.dataset.recent || 'on';
      btn.classList.toggle('active', isHighlightRecent ? (mode === 'on') : (mode === 'off'));
    });
  }
  if (dom.settingRecentThresholdRow) {
    dom.settingRecentThresholdRow.style.display = isHighlightRecent ? '' : 'none';
  }

  // 최근 추가된 글 시간 기준 (기본값: 300초 = 5분)
  const recentThreshold = String(s.recent_papers_threshold || 300);
  if (dom.settingRecentThresholdSegment) {
    dom.settingRecentThresholdSegment.querySelectorAll('.btn-segment').forEach(btn => {
      btn.classList.toggle('active', btn.dataset.seconds === recentThreshold);
    });
  }

  // PDF 바로 읽기 간단 메모창 자동 열림 동기화
  const isAutoNotesOn = localStorage.getItem('paperdana_reader_auto_notes') === 'true';
  const btnAutoNotesOff = document.getElementById('btnReaderAutoNotesOff');
  const btnAutoNotesOn = document.getElementById('btnReaderAutoNotesOn');
  if (btnAutoNotesOff && btnAutoNotesOn) {
    btnAutoNotesOn.classList.toggle('active', isAutoNotesOn);
    btnAutoNotesOff.classList.toggle('active', !isAutoNotesOn);
  }

  const hiddenMode = s.hidden_papers_mode || (s.show_hidden_papers ? 'show' : 'off');
  if (dom.settingHiddenPapersSegment) {
    dom.settingHiddenPapersSegment.querySelectorAll('.btn-segment').forEach(btn => {
      const bMode = btn.dataset.hiddenMode || btn.dataset.value || 'off';
      btn.classList.toggle('active', bMode === hiddenMode);
    });
  }

  const incSub = s.include_subcollections !== false ? 'on' : 'off';
  if (dom.settingIncludeSubcollectionsSegment) {
    dom.settingIncludeSubcollectionsSegment.querySelectorAll('.btn-segment').forEach(btn => {
      const bMode = btn.dataset.includeSub || 'on';
      btn.classList.toggle('active', bMode === incSub);
    });
  }
  if (typeof window.syncShelfDblclickActionUI === 'function') {
    window.syncShelfDblclickActionUI();
  }

  const recentReadDays = (s.recent_read_days !== undefined && s.recent_read_days !== null)
    ? String(s.recent_read_days)
    : '7';
  if (dom.settingRecentReadDaysSegment) {
    dom.settingRecentReadDaysSegment.querySelectorAll('.btn-segment').forEach(btn => {
      btn.classList.toggle('active', btn.dataset.days === recentReadDays);
    });
  }

  const rescanMode = s.always_rescan_refresh === 'on' ? 'on' : 'off';
  if (dom.settingAlwaysRescanRefreshSegment) {
    dom.settingAlwaysRescanRefreshSegment.querySelectorAll('.btn-segment').forEach(btn => {
      const bMode = btn.dataset.rescan || 'off';
      btn.classList.toggle('active', bMode === rescanMode);
    });
  }

  const openInAppWin = (s.open_in_app_window !== false);
  if (dom.settingOpenInAppWindowSegment) {
    dom.settingOpenInAppWindowSegment.querySelectorAll('.btn-segment').forEach(btn => {
      const isOn = (btn.dataset.appWindow === 'on');
      btn.classList.toggle('active', isOn === openInAppWin);
    });
  }

  const closeBehavior = (s.close_behavior === 'tray' || s.close_behavior === 'exit')
    ? s.close_behavior
    : (state.defaultCloseBehavior === 'tray' ? 'tray' : 'exit');
  if (dom.settingCloseBehaviorSegment) {
    dom.settingCloseBehaviorSegment.querySelectorAll('.btn-segment').forEach(btn => {
      btn.classList.toggle('active', btn.dataset.closeBehavior === closeBehavior);
    });
  }
  syncCloseBehaviorRowState(openInAppWin);
  syncDesktopWindowSettingsVisibility();

  const telemetryEnabled = (s.telemetry_enabled !== false);
  if (dom.settingTelemetrySegment) {
    dom.settingTelemetrySegment.querySelectorAll('.btn-segment').forEach(btn => {
      const isOn = (btn.dataset.telemetry === 'on');
      btn.classList.toggle('active', isOn === telemetryEnabled);
    });
  }

  // Port settings
  const configuredPort = s.server_port || 8282;
  if (dom.settingServerPort) dom.settingServerPort.value = configuredPort;
  if (dom.portCheckFeedback) {
    dom.portCheckFeedback.innerHTML = '';
  }

  // Custom update repo & GitHub token
  const useCustomRepo = !!s.use_custom_update_repo;
  const nlApiKeyInput = document.getElementById('settingNlApiKey');
  if (nlApiKeyInput) nlApiKeyInput.value = s.nl_api_key || '';
  if (dom.settingUseCustomRepoSegment) {
    dom.settingUseCustomRepoSegment.querySelectorAll('.btn-segment').forEach(btn => {
      const isOn = (btn.dataset.customRepo === 'on');
      btn.classList.toggle('active', isOn === useCustomRepo);
    });
  }
  if (dom.settingUpdateRepo) dom.settingUpdateRepo.value = s.update_repo || '';
  if (dom.settingGithubToken) dom.settingGithubToken.value = s.github_token || '';
  syncCustomUpdateRepoUI(useCustomRepo);
  if (dom.customRepoCheckStatus) {
    dom.customRepoCheckStatus.textContent = '';
    dom.customRepoCheckStatus.classList.remove('is-ok', 'is-error');
  }

  // Attachment Limit Dual Slider
  const warnMb = s.attachment_limit_warning_mb !== undefined ? s.attachment_limit_warning_mb : 50;
  const blockMb = s.attachment_limit_block_mb !== undefined ? s.attachment_limit_block_mb : 100;
  if (dom.inputRangeWarning) dom.inputRangeWarning.value = warnMb;
  if (dom.inputRangeBlock) dom.inputRangeBlock.value = blockMb;
  updateDualRangeUI();

  // Citation Formats & Filename Formats
  renderCitationSettingsSection();
  renderFilenameSettingsSection();
}

function openSettingsModal(initialTab = null) {
  if (window.WorkspaceTabs && typeof window.WorkspaceTabs.activateSingletonTabIfOpen === 'function') {
    if (window.WorkspaceTabs.activateSingletonTabIfOpen('settings', { settingsTab: initialTab })) return;
  }
  const curTheme = document.documentElement.getAttribute('data-theme')
    || localStorage.getItem('paperdana_theme')
    || (state.settings && state.settings.theme)
    || 'light';
  state.originalTheme = toDomThemeId(curTheme);

  let tabToOpen = initialTab;
  if (!tabToOpen) {
    const hash = window.location.hash;
    if (hash.startsWith('#settings/')) {
      const sub = hash.replace('#settings/', '').trim();
      tabToOpen = getTabIdFromSub(sub);
    } else {
      tabToOpen = 'panelDisplay';
    }
  }

  const sub = getSubFromTabId(tabToOpen);
  const targetHash = `#settings/${sub}`;

  const shouldPopulate = !(window.WorkspaceTabs && typeof window.WorkspaceTabs.isSettingsFormHydrated === 'function' && window.WorkspaceTabs.isSettingsFormHydrated());
  if (shouldPopulate) {
    populateSettingsForm(state.settings);
    if (window.WorkspaceTabs && typeof window.WorkspaceTabs.markSettingsFormHydrated === 'function') {
      window.WorkspaceTabs.markSettingsFormHydrated(true);
    }
  }
  if (typeof global.enterManagementView === 'function') {
    global.enterManagementView('settings', { targetHash, pushHistory: true });
  } else {
    state.settingsOpenedFromApp = true;
    switchView('settings', false);
  }

  switchSettingsTab(tabToOpen, false);
}

function closeSettingsModal() {
  handleExitSettingsView();
}

function syncCustomUpdateRepoUI(enabled) {
  const show = !!enabled;
  const rows = [dom.rowCustomUpdateRepo, dom.rowCustomGithubToken, dom.rowCustomRepoVerify];
  rows.forEach(r => {
    if (r) r.style.display = show ? 'flex' : 'none';
  });
}

function hasSettingsChanged(options) {
  const opts = options || {};
  const includeBg = !!(opts.includeBackgroundTab && window.WorkspaceTabs && typeof window.WorkspaceTabs.hasSettingsTabOpen === 'function' && window.WorkspaceTabs.hasSettingsTabOpen() && window.WorkspaceTabs.isSettingsFormHydrated());
  if (typeof state === 'undefined' || (!includeBg && state.currentView !== 'settings')) return false;
  if (!state.settings) return false;
  const s = state.settings;

  // 1. 서재명
  const curLibName = dom.settingLibraryName ? dom.settingLibraryName.value.trim() : '';
  const savedLibName = s.library_name || libraryState.current?.name || '';
  if (curLibName !== savedLibName) return true;

  // 2. 마커 라벨 (커스텀 5종 + 시스템 3종)
  const ml = s.marker_labels || {};
  const starVal = dom.settingMarkerStar ? dom.settingMarkerStar.value.trim() : '';
  if (starVal !== (ml.star !== undefined && ml.star !== null ? ml.star : '')) return true;

  const heartVal = dom.settingMarkerHeart ? dom.settingMarkerHeart.value.trim() : '';
  if (heartVal !== (ml.heart !== undefined && ml.heart !== null ? ml.heart : '')) return true;

  const circleVal = dom.settingMarkerCircle ? dom.settingMarkerCircle.value.trim() : '';
  if (circleVal !== (ml.circle !== undefined && ml.circle !== null ? ml.circle : '')) return true;

  const crossVal = dom.settingMarkerCross ? dom.settingMarkerCross.value.trim() : '';
  if (crossVal !== (ml.cross !== undefined && ml.cross !== null ? ml.cross : '')) return true;

  const checkVal = dom.settingMarkerCheck ? dom.settingMarkerCheck.value.trim() : '';
  if (checkVal !== (ml.check !== undefined && ml.check !== null ? ml.check : '')) return true;

  const memoVal = dom.settingMarkerMemo ? dom.settingMarkerMemo.value.trim() : '';
  if (memoVal !== (ml.memo !== undefined && ml.memo !== null ? ml.memo : '')) return true;

  const attachVal = dom.settingMarkerAttachment ? dom.settingMarkerAttachment.value.trim() : '';
  if (attachVal !== (ml.attachment !== undefined && ml.attachment !== null ? ml.attachment : '')) return true;

  const missingVal = dom.settingMarkerMissing ? dom.settingMarkerMissing.value.trim() : '';
  if (missingVal !== (ml.missing !== undefined && ml.missing !== null ? ml.missing : '')) return true;

  // 3. 카드 표시 항목 (저자, 연도, 학술지 - Device Scoped)
  let localCardDisplay = null;
  try {
    const rawCd = localStorage.getItem('paperdana_card_display');
    if (rawCd) localCardDisplay = JSON.parse(rawCd);
  } catch (_) { }
  const cd = localCardDisplay || s.card_display || {};
  const savedAuthor = cd.show_author !== false;
  if (dom.settingShowAuthor && dom.settingShowAuthor.checked !== savedAuthor) return true;

  const savedYear = cd.show_year !== false;
  if (dom.settingShowYear && dom.settingShowYear.checked !== savedYear) return true;

  const savedJournal = cd.show_journal !== false;
  if (dom.settingShowJournal && dom.settingShowJournal.checked !== savedJournal) return true;

  // 3-0. 화면 전체 테마 (라이트 / 다크 - Device Scoped)
  const localTheme = localStorage.getItem('paperdana_theme');
  const fallbackTheme = toDomThemeId(localTheme || document.documentElement.getAttribute('data-theme') || s.theme || 'light');
  const activeAppThemeBtn = dom.settingAppThemeSegment ? dom.settingAppThemeSegment.querySelector('.btn-segment.active') : null;
  const curAppTheme = activeAppThemeBtn ? toDomThemeId(activeAppThemeBtn.dataset.theme) : fallbackTheme;
  const savedAppTheme = fallbackTheme;
  if (curAppTheme !== savedAppTheme) return true;

  // 3-0-0. 서브 테마 (Device Scoped)
  const curAppThemeStyle = dom.settingAppThemeStyle ? dom.settingAppThemeStyle.value : 'dana';
  const savedAppThemeStyle = getThemeStyleValue(curAppTheme);
  if (curAppThemeStyle !== savedAppThemeStyle) return true;

  // 3-0-1. 다크 테마 썸네일 색상 반전 (Device Scoped)
  const localInvert = localStorage.getItem('paperdana_dark_thumbnail_invert');
  const savedInvertThumb = localInvert !== null ? (localInvert === 'true') : (s.invert_dark_thumbnails !== false);
  if (dom.settingInvertDarkThumbnails && dom.settingInvertDarkThumbnails.checked !== savedInvertThumb) return true;

  // 3-0-2. 배경 질감 (Device Scoped, 테마와 직교)
  const savedTextureValue = getTextureValue();
  if (dom.settingTexturePreset && dom.settingTexturePreset.value !== savedTextureValue) return true;
  const savedTexture = isTextureEnabled(savedTextureValue);
  if (dom.settingBackgroundTexture && dom.settingBackgroundTexture.checked !== savedTexture) return true;
  // 3-0-3. 적용 표면 (Device Scoped, 질감이 꺼져 있으면 비교 대상이 아니다)
  if (savedTexture) {
    const savedScopeOff = getTextureScopeOff();
    const scopeInputs = [
      [dom.settingTextureScopeBg, 'bg'],
      [dom.settingTextureScopeChrome, 'chrome'],
      [dom.settingTextureScopeFloating, 'floating']
    ];
    for (const [input, surface] of scopeInputs) {
      if (input && input.checked === savedScopeOff.has(surface)) return true;
    }
    // 3-0-4. 강도 (Device Scoped, localStorage 에 즉시 반영되므로 실질적으로는
    // 항상 일치하지만, 다른 탭에서 바뀐 경우를 잡기 위해 함께 본다.)
    const savedStrength = getTextureStrength();
    const activeStrengthBtn = dom.settingTextureStrengthSegment
      ? dom.settingTextureStrengthSegment.querySelector('.btn-segment.active')
      : null;
    if (activeStrengthBtn && activeStrengthBtn.dataset.strength !== savedStrength) return true;
  }

  // 3-1. 보기 레이아웃 (카드형 / 리스트형 - Device Scoped)
  const activeLayoutBtn = dom.settingViewLayoutSegment ? dom.settingViewLayoutSegment.querySelector('.btn-segment.active') : null;
  const curLayout = activeLayoutBtn ? activeLayoutBtn.dataset.layout : 'card';
  const savedLayout = localStorage.getItem('paperdana_view_layout') || s.view_layout || 'card';
  if (curLayout !== savedLayout) return true;

  // 3-1-2. 서가 리스트형·시트형 너비 및 높이 (Device Scoped)
  const activeListWidthBtn = dom.settingListWidthSegment ? dom.settingListWidthSegment.querySelector('.btn-segment.active') : null;
  const curListWidth = activeListWidthBtn ? activeListWidthBtn.dataset.width : 'medium';
  const savedListWidth = localStorage.getItem('paperdana_list_width') || 'medium';
  if (curListWidth !== savedListWidth) return true;

  const activeSheetWidthBtn = dom.settingSheetWidthSegment ? dom.settingSheetWidthSegment.querySelector('.btn-segment.active') : null;
  const curSheetWidth = activeSheetWidthBtn ? activeSheetWidthBtn.dataset.width : 'medium';
  const savedSheetWidth = localStorage.getItem('paperdana_sheet_width') || 'medium';
  if (curSheetWidth !== savedSheetWidth) return true;

  const activeListHeightBtn = dom.settingListHeightSegment ? dom.settingListHeightSegment.querySelector('.btn-segment.active') : null;
  const curListHeight = activeListHeightBtn ? activeListHeightBtn.dataset.height : 'medium';
  const savedListHeight = localStorage.getItem('paperdana_list_row_height') || 'medium';
  if (curListHeight !== savedListHeight) return true;

  // 3-2. 상세 보기 화면 너비 (Device Scoped, 상세 전용)
  const activeDetailWidthBtn = dom.settingDetailWidthSegment ? dom.settingDetailWidthSegment.querySelector('.btn-segment.active') : null;
  const curDetailWidth = activeDetailWidthBtn ? activeDetailWidthBtn.dataset.width : 'medium';
  const savedDetailWidth = localStorage.getItem('paperdana_detail_content_width') || 'medium';
  if (curDetailWidth !== savedDetailWidth) return true;

  // 4. 서가 카드 크기 (Device Scoped)
  const activeSizeBtn = dom.settingCardSizeSegment ? dom.settingCardSizeSegment.querySelector('.btn-segment.active') : null;
  const curSize = activeSizeBtn ? activeSizeBtn.dataset.size : 'medium';
  const savedSize = localStorage.getItem('paperdana_card_size') || s.card_size || 'medium';
  if (curSize !== savedSize) return true;

  // 4-1. 썸네일 크기 (small, medium, large, xlarge - Device Scoped)
  let localThumb = localStorage.getItem('paperdana_thumbnail_height') || s.thumbnail_height || 'medium';
  if (localThumb === 'low') localThumb = 'small';
  else if (localThumb === 'high') localThumb = 'xlarge';
  else if (localThumb === 'none') localThumb = 'medium';
  const activeHeightBtn = dom.settingThumbnailHeightSegment ? dom.settingThumbnailHeightSegment.querySelector('.btn-segment.active') : null;
  const curHeight = activeHeightBtn ? activeHeightBtn.dataset.height : 'medium';
  if (curHeight !== localThumb) return true;

  // 4-2. 썸네일 표시 유무
  if (dom.chkDisplayThumbnail) {
    const curThumbVis = dom.chkDisplayThumbnail.checked;
    const savedThumbVis = (cd.show_thumbnail !== false && cd.hide_thumbnails !== true);
    if (curThumbVis !== savedThumbVis) return true;
  }

  // 5. 기본 정렬 (Device Scoped)
  const curSort = dom.settingDefaultSort ? dom.settingDefaultSort.value : 'year_desc';
  const savedSort = localStorage.getItem('paperdana_default_sort') || s.default_sort || 'year_desc';
  if (curSort !== savedSort) return true;

  // 5-0. 최근 추가된 글 강조 및 시간 기준
  const activeRecentBtn = dom.settingHighlightRecentSegment ? dom.settingHighlightRecentSegment.querySelector('.btn-segment.active') : null;
  const curRecentMode = activeRecentBtn ? (activeRecentBtn.dataset.recent === 'on') : true;
  const savedRecentMode = (s.highlight_recent_papers !== false);
  if (curRecentMode !== savedRecentMode) return true;

  const activeThresholdBtn = dom.settingRecentThresholdSegment ? dom.settingRecentThresholdSegment.querySelector('.btn-segment.active') : null;
  const curThreshold = activeThresholdBtn ? parseInt(activeThresholdBtn.dataset.seconds, 10) : 300;
  const savedThreshold = parseInt(s.recent_papers_threshold || 300, 10);
  if (curThreshold !== savedThreshold) return true;

  // 5-1. 숨긴 글 표시 모드
  const activeHiddenBtn = dom.settingHiddenPapersSegment ? dom.settingHiddenPapersSegment.querySelector('.btn-segment.active') : null;
  const curHiddenMode = activeHiddenBtn ? (activeHiddenBtn.dataset.hiddenMode || activeHiddenBtn.dataset.value || 'off') : 'off';
  const savedHiddenMode = s.hidden_papers_mode || (s.show_hidden_papers ? 'show' : 'off');
  if (curHiddenMode !== savedHiddenMode) return true;

  // 5-2. 하위 컬렉션 항목 표시
  const activeIncSubBtn = dom.settingIncludeSubcollectionsSegment ? dom.settingIncludeSubcollectionsSegment.querySelector('.btn-segment.active') : null;
  const curIncSub = activeIncSubBtn ? (activeIncSubBtn.dataset.includeSub || 'on') : 'on';
  const savedIncSub = s.include_subcollections !== false ? 'on' : 'off';
  if (curIncSub !== savedIncSub) return true;

  // 5-2b. 최근 읽음 시간 기준
  const activeRecentDaysBtn = dom.settingRecentReadDaysSegment ? dom.settingRecentReadDaysSegment.querySelector('.btn-segment.active') : null;
  const curRecentDays = activeRecentDaysBtn ? parseInt(activeRecentDaysBtn.dataset.days, 10) : 7;
  const savedRecentDays = (s.recent_read_days !== undefined && s.recent_read_days !== null)
    ? parseInt(s.recent_read_days, 10)
    : 7;
  if (curRecentDays !== savedRecentDays) return true;

  // 5-3. 페이지 새로고침하여 항상 전체 스캔 & 실행 창 방식
  const activeRescanBtn = dom.settingAlwaysRescanRefreshSegment ? dom.settingAlwaysRescanRefreshSegment.querySelector('.btn-segment.active') : null;
  const curRescan = activeRescanBtn ? (activeRescanBtn.dataset.rescan || 'off') : 'off';
  const savedRescan = (s.always_rescan_refresh === 'on') ? 'on' : 'off';
  if (curRescan !== savedRescan) return true;

  const activeAppWinBtn = dom.settingOpenInAppWindowSegment ? dom.settingOpenInAppWindowSegment.querySelector('.btn-segment.active') : null;
  const curAppWin = activeAppWinBtn ? (activeAppWinBtn.dataset.appWindow !== 'off') : true;
  const savedAppWin = (s.open_in_app_window !== false);
  if (curAppWin !== savedAppWin) return true;

  const defCloseBehavior = state.defaultCloseBehavior === 'tray' ? 'tray' : 'exit';
  const activeCloseBtn = dom.settingCloseBehaviorSegment ? dom.settingCloseBehaviorSegment.querySelector('.btn-segment.active') : null;
  const curCloseBehavior = activeCloseBtn ? (activeCloseBtn.dataset.closeBehavior || defCloseBehavior) : defCloseBehavior;
  const savedCloseBehavior = (s.close_behavior === 'tray' || s.close_behavior === 'exit') ? s.close_behavior : defCloseBehavior;
  if (curCloseBehavior !== savedCloseBehavior) return true;

  // 5-4. 익명 사용 통계 보내기
  const activeTelemetryBtn = dom.settingTelemetrySegment ? dom.settingTelemetrySegment.querySelector('.btn-segment.active') : null;
  const curTelemetry = activeTelemetryBtn ? (activeTelemetryBtn.dataset.telemetry === 'on') : true;
  const savedTelemetry = (s.telemetry_enabled !== false);
  if (curTelemetry !== savedTelemetry) return true;

  // 6. 애플리케이션 포트
  const curPort = dom.settingServerPort ? dom.settingServerPort.value.trim() : '8282';
  if (curPort !== String(s.server_port || 8282)) return true;

  // 7. 커스텀 업데이트 저장소 및 GitHub 토큰
  const activeCustomRepoBtn = dom.settingUseCustomRepoSegment ? dom.settingUseCustomRepoSegment.querySelector('.btn-segment.active') : null;
  const curUseCustomRepo = activeCustomRepoBtn ? (activeCustomRepoBtn.dataset.customRepo === 'on') : false;
  if (curUseCustomRepo !== !!s.use_custom_update_repo) return true;
  const curNlApiKey = (document.getElementById('settingNlApiKey')?.value || '').trim();
  if (curNlApiKey !== String(s.nl_api_key || '').trim()) return true;

  const curUpdateRepo = dom.settingUpdateRepo ? dom.settingUpdateRepo.value.trim() : '';
  if (curUpdateRepo !== String(s.update_repo || '')) return true;

  const curToken = dom.settingGithubToken ? dom.settingGithubToken.value.trim() : '';
  if (curToken !== String(s.github_token || '')) return true;

  // 8. 표준 인용 형식 및 커스텀 목록
  const curActiveCite = state.settings?.active_citation_format || 'preset_default';
  const savedActiveCite = s.active_citation_format || 'preset_default';
  if (curActiveCite !== savedActiveCite) return true;

  const curCustomCites = JSON.stringify(state.settings?.custom_citation_formats || []);
  const savedCustomCites = JSON.stringify(s.custom_citation_formats || []);
  if (curCustomCites !== savedCustomCites) return true;

  // 9. 표준 파일 이름 형식 및 커스텀 목록
  const curActiveFn = state.settings?.active_filename_format || 'preset_default';
  const savedActiveFn = s.active_filename_format || 'preset_default';
  if (curActiveFn !== savedActiveFn) return true;

  const curCustomFns = JSON.stringify(state.settings?.custom_filename_formats || []);
  const savedCustomFns = JSON.stringify(s.custom_filename_formats || []);
  if (curCustomFns !== savedCustomFns) return true;

  return false;
}

function openUnsavedSettingsModal() {
  openSystemConfirmModal({
    title: '저장되지 않은 변경사항',
    body: '변경한 설정을 저장하고 나갈까요?',
    altText: '저장 안 함',
    altClass: 'btn-secondary btn-danger-outline',
    altPosition: 'left',
    cancelText: '계속 편집',
    confirmText: '저장 후 나가기',
    confirmClass: 'btn-primary',
    onAlt: () => {
      rollbackThemePreview();
      populateSettingsForm(state.settings);
      if (typeof state.pendingSettingsAction === 'function') {
        const action = state.pendingSettingsAction;
        state.pendingSettingsAction = null;
        action();
      } else if (typeof navigateBackFromSettings === 'function') {
        navigateBackFromSettings();
      } else {
        switchView('library', false);
      }
    },
    onConfirm: async () => {
      await saveUserSettings(false);
      if (typeof state.pendingSettingsAction === 'function') {
        const action = state.pendingSettingsAction;
        state.pendingSettingsAction = null;
        action();
      } else if (typeof navigateBackFromSettings === 'function') {
        navigateBackFromSettings();
      } else {
        switchView('library', false);
      }
    },
    onCancel: () => {
      state.pendingSettingsAction = null;
    },
  });
}

function closeUnsavedSettingsModal() {
  closeSystemConfirmModal(false);
}



async function saveUserSettings(closeAfterSave = false, silent = false) {
  const oldHiddenMode = state.settings?.hidden_papers_mode ?? (state.settings?.show_hidden_papers ? 'show' : 'off');
  const oldIncSub = state.settings?.include_subcollections !== false;
  const oldDefaultSort = state.settings?.default_sort || 'year_desc';
  const oldRecentReadDays = (state.settings?.recent_read_days !== undefined && state.settings?.recent_read_days !== null)
    ? parseInt(state.settings.recent_read_days, 10)
    : 7;
  const activeSizeBtn = dom.settingCardSizeSegment ? dom.settingCardSizeSegment.querySelector('.btn-segment.active') : null;
  const activeHeightBtn = dom.settingThumbnailHeightSegment ? dom.settingThumbnailHeightSegment.querySelector('.btn-segment.active') : null;
  const activeLayoutBtn = dom.settingViewLayoutSegment ? dom.settingViewLayoutSegment.querySelector('.btn-segment.active') : null;
  const activeAppThemeBtn = dom.settingAppThemeSegment ? dom.settingAppThemeSegment.querySelector('.btn-segment.active') : null;
  const activeHiddenBtn = dom.settingHiddenPapersSegment ? dom.settingHiddenPapersSegment.querySelector('.btn-segment.active') : null;
  const curHiddenMode = activeHiddenBtn ? (activeHiddenBtn.dataset.hiddenMode || activeHiddenBtn.dataset.value || 'off') : 'off';
  const activeIncSubBtn = dom.settingIncludeSubcollectionsSegment ? dom.settingIncludeSubcollectionsSegment.querySelector('.btn-segment.active') : null;
  const curIncSub = activeIncSubBtn ? (activeIncSubBtn.dataset.includeSub || 'on') : 'on';
  const curAppTheme = activeAppThemeBtn
    ? toStorageThemeId(activeAppThemeBtn.dataset.theme)
    : toStorageThemeId(localStorage.getItem('paperdana_theme') || document.documentElement.getAttribute('data-theme') || 'light');
  const activeRescanBtn = dom.settingAlwaysRescanRefreshSegment ? dom.settingAlwaysRescanRefreshSegment.querySelector('.btn-segment.active') : null;
  const curRescan = activeRescanBtn ? (activeRescanBtn.dataset.rescan || 'off') : 'off';
  const inputPort = dom.settingServerPort ? parseInt(dom.settingServerPort.value, 10) : 8282;

  if (isNaN(inputPort) || inputPort < 1024 || inputPort > 65535) {
    if (!silent) showToast('가능한 포트 번호 범위: 1024~65535', 'error');
    if (dom.settingServerPort) dom.settingServerPort.focus();
    return;
  }

  const rawLibName = dom.settingLibraryName ? dom.settingLibraryName.value : '';
  const inputLibName = rawLibName.replace(/[\\/:*?"<>|\x00-\x1f]/g, '').trim().slice(0, 30);

  const payload = {
    library_name: inputLibName,
    theme: curAppTheme,
    server_port: inputPort,
    hidden_papers_mode: curHiddenMode,
    show_hidden_papers: (curHiddenMode !== 'off'),
    include_subcollections: (curIncSub === 'on'),
    recent_read_days: (dom.settingRecentReadDaysSegment && dom.settingRecentReadDaysSegment.querySelector('.btn-segment.active'))
      ? parseInt(dom.settingRecentReadDaysSegment.querySelector('.btn-segment.active').dataset.days, 10)
      : (state.settings?.recent_read_days !== undefined ? parseInt(state.settings.recent_read_days, 10) : 7),
    always_rescan_refresh: curRescan,
    open_in_app_window: (dom.settingOpenInAppWindowSegment && dom.settingOpenInAppWindowSegment.querySelector('.btn-segment.active'))
      ? (dom.settingOpenInAppWindowSegment.querySelector('.btn-segment.active').dataset.appWindow !== 'off')
      : (state.settings?.open_in_app_window !== false),
    close_behavior: (dom.settingCloseBehaviorSegment && dom.settingCloseBehaviorSegment.querySelector('.btn-segment.active'))
      ? (dom.settingCloseBehaviorSegment.querySelector('.btn-segment.active').dataset.closeBehavior || (state.defaultCloseBehavior === 'tray' ? 'tray' : 'exit'))
      : (state.settings?.close_behavior || (state.defaultCloseBehavior === 'tray' ? 'tray' : 'exit')),
    telemetry_enabled: (dom.settingTelemetrySegment && dom.settingTelemetrySegment.querySelector('.btn-segment.active'))
      ? (dom.settingTelemetrySegment.querySelector('.btn-segment.active').dataset.telemetry === 'on')
      : (state.settings?.telemetry_enabled !== false),
    marker_labels: {
      star: dom.settingMarkerStar ? dom.settingMarkerStar.value.trim().slice(0, 10) : '',
      heart: dom.settingMarkerHeart ? dom.settingMarkerHeart.value.trim().slice(0, 10) : '',
      circle: dom.settingMarkerCircle ? dom.settingMarkerCircle.value.trim().slice(0, 10) : '',
      cross: dom.settingMarkerCross ? dom.settingMarkerCross.value.trim().slice(0, 10) : '',
      check: dom.settingMarkerCheck ? dom.settingMarkerCheck.value.trim().slice(0, 10) : '',
      memo: dom.settingMarkerMemo ? dom.settingMarkerMemo.value.trim().slice(0, 10) : '',
      attachment: dom.settingMarkerAttachment ? dom.settingMarkerAttachment.value.trim().slice(0, 10) : '',
      missing: dom.settingMarkerMissing ? dom.settingMarkerMissing.value.trim().slice(0, 10) : ''
    },
    card_display: {
      show_thumbnail: dom.chkDisplayThumbnail ? dom.chkDisplayThumbnail.checked : true,
      show_author: dom.settingShowAuthor ? dom.settingShowAuthor.checked : true,
      show_year: dom.settingShowYear ? dom.settingShowYear.checked : true,
      show_journal: dom.settingShowJournal ? dom.settingShowJournal.checked : true
    },
    // 리스트/상세 전용 · 기기별. 서버는 DEVICE_SCOPED_SETTING_KEYS 로 무시한다.
    list_width: (dom.settingListWidthSegment && dom.settingListWidthSegment.querySelector('.btn-segment.active'))
      ? dom.settingListWidthSegment.querySelector('.btn-segment.active').dataset.width
      : 'medium',
    sheet_width: (dom.settingSheetWidthSegment && dom.settingSheetWidthSegment.querySelector('.btn-segment.active'))
      ? dom.settingSheetWidthSegment.querySelector('.btn-segment.active').dataset.width
      : 'medium',
    list_row_height: (dom.settingListHeightSegment && dom.settingListHeightSegment.querySelector('.btn-segment.active'))
      ? dom.settingListHeightSegment.querySelector('.btn-segment.active').dataset.height
      : 'medium',
    detail_content_width: (dom.settingDetailWidthSegment && dom.settingDetailWidthSegment.querySelector('.btn-segment.active'))
      ? dom.settingDetailWidthSegment.querySelector('.btn-segment.active').dataset.width
      : 'medium',
    card_size: activeSizeBtn ? activeSizeBtn.dataset.size : 'medium',
    thumbnail_height: activeHeightBtn ? activeHeightBtn.dataset.height : 'medium',
    view_layout: activeLayoutBtn ? activeLayoutBtn.dataset.layout : 'card',
    default_sort: dom.settingDefaultSort ? dom.settingDefaultSort.value : 'year_desc',
    highlight_recent_papers: (dom.settingHighlightRecentSegment && dom.settingHighlightRecentSegment.querySelector('.btn-segment.active'))
      ? (dom.settingHighlightRecentSegment.querySelector('.btn-segment.active').dataset.recent !== 'off')
      : true,
    recent_papers_threshold: (dom.settingRecentThresholdSegment && dom.settingRecentThresholdSegment.querySelector('.btn-segment.active'))
      ? (parseInt(dom.settingRecentThresholdSegment.querySelector('.btn-segment.active').dataset.seconds, 10) || 300)
      : 300,
    invert_dark_thumbnails: dom.settingInvertDarkThumbnails ? dom.settingInvertDarkThumbnails.checked : true,
    // 현재 선택된 프리셋 값을 그대로 보낸다 (없음/닥나무 종이/부드러운 석고/잔결 종이/주름진 종이).
    // 허용 목록 검증은 app.js 의 normalizeTextureValue 가 한다.
    background_texture: (dom.settingTexturePreset && dom.settingTexturePreset.value)
      || ((dom.settingBackgroundTexture && dom.settingBackgroundTexture.checked) ? TEXTURE_MULBERRY_PAPER : TEXTURE_NONE),
    use_custom_update_repo: (dom.settingUseCustomRepoSegment && dom.settingUseCustomRepoSegment.querySelector('.btn-segment.active'))
      ? (dom.settingUseCustomRepoSegment.querySelector('.btn-segment.active').dataset.customRepo === 'on')
      : !!state.settings?.use_custom_update_repo,
    update_repo: dom.settingUpdateRepo ? dom.settingUpdateRepo.value.trim() : (state.settings?.update_repo || ''),
    github_token: dom.settingGithubToken ? dom.settingGithubToken.value.trim() : (state.settings?.github_token || ''),
    nl_api_key: (document.getElementById('settingNlApiKey')?.value || '').trim(),
    active_citation_format: (state.settings?.active_citation_format === 'preset_kci' ? 'preset_default' : (state.settings?.active_citation_format || 'preset_default')),
    custom_citation_formats: state.settings?.custom_citation_formats || [],
    active_filename_format: state.settings?.active_filename_format || 'preset_default',
    custom_filename_formats: state.settings?.custom_filename_formats || [],
    attachment_limit_warning_mb: dom.inputRangeWarning ? parseInt(dom.inputRangeWarning.value, 10) : (state.settings?.attachment_limit_warning_mb || 50),
    attachment_limit_block_mb: dom.inputRangeBlock ? parseInt(dom.inputRangeBlock.value, 10) : (state.settings?.attachment_limit_block_mb || 100)
  };

  const oldPort = state.settings?.server_port || 8282;

  try {
    const res = await adminFetch('/api/settings', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });
    if (res.ok) {
      state.settings = await res.json();
      state.settings.theme = curAppTheme;
      state.originalTheme = curAppTheme;
      try {
        if (payload.theme) localStorage.setItem('paperdana_theme', payload.theme);
        if (dom.settingAppThemeStyle) {
          localStorage.setItem('paperdana_theme_style', dom.settingAppThemeStyle.value);
          localStorage.setItem('paperdana_theme_style_' + toDomThemeId(curAppTheme), dom.settingAppThemeStyle.value);
        }
        if (payload.card_size) localStorage.setItem('paperdana_card_size', payload.card_size);
        if (payload.thumbnail_height) localStorage.setItem('paperdana_thumbnail_height', payload.thumbnail_height);
        if (payload.view_layout) localStorage.setItem('paperdana_view_layout', payload.view_layout);
        if (payload.list_width) localStorage.setItem('paperdana_list_width', payload.list_width);
        if (payload.sheet_width) localStorage.setItem('paperdana_sheet_width', payload.sheet_width);
        if (payload.list_row_height) localStorage.setItem('paperdana_list_row_height', payload.list_row_height);
        if (payload.default_sort) localStorage.setItem('paperdana_default_sort', payload.default_sort);
        if (typeof payload.invert_dark_thumbnails === 'boolean') {
          localStorage.setItem('paperdana_dark_thumbnail_invert', payload.invert_dark_thumbnails ? 'true' : 'false');
        }
        if (payload.background_texture) localStorage.setItem('paperdana_bg_texture', payload.background_texture);
        if (payload.card_display) {
          localStorage.setItem('paperdana_card_display', JSON.stringify(payload.card_display));
          state.settings.card_display = payload.card_display;
        }
      } catch (err) { }
      applySettings();
      applyTheme(curAppTheme, false);

      if (closeAfterSave) {
        state.pendingSettingsAction = null;
        navigateBackFromSettings();
      } else if (!silent) {
        populateSettingsForm(state.settings);
      }

      if (!silent) {
        if (inputPort !== oldPort) {
          showToast(`설정 저장 완료 (포트 ${inputPort} — 재시작 필요)`, 'info', 7000);
        } else {
          showToast(closeAfterSave ? '환경설정 저장 완료 (서재 이동)' : '환경설정 저장 완료', 'success');
        }
      }
      // 사이드바 / 그리드 재조회는 데이터 쿼리 범위나 정렬이 실제로 바뀐 경우에만 선별 실행
      // (기기 전용 테마/배경/카드크기/레이아웃/노출정보 등 변경 시 불필요한 재조회 및 사이드바 깜빡임 원천 차단)
      const affectsCollections = (curHiddenMode !== oldHiddenMode) || ((curIncSub === 'on') !== oldIncSub);
      const affectsRecentRead = (state.activeCollectionId === null && !!state.onlyRecentRead && payload.recent_read_days !== oldRecentReadDays);
      const affectsPapers = affectsCollections || affectsRecentRead || (payload.default_sort !== oldDefaultSort);

      if (affectsPapers) await loadPapers();
      if (affectsCollections) await loadCollections();
      if (affectsPapers) await loadStats();
      updateFabHiddenIndicator();
    } else {
      const errData = await res.json().catch(() => ({}));
      showToast(`설정 저장 실패`, 'error');
    }
  } catch (e) {
    showToast('애플리케이션 연결 중 오류 발생', 'error');
  }
}

/* ==========================================================================
   API Calls & Data Handling
   ========================================================================== */

  // Global namespace exports
  global.getSubFromTabId = getSubFromTabId;
  global.getTabIdFromSub = getTabIdFromSub;
  global.switchSettingsTab = switchSettingsTab;
  global.initSettingsTabs = initSettingsTabs;
  global.syncDesignLayoutOptionsVisibility = syncDesignLayoutOptionsVisibility;
  global.showSystemProgressOverlay = showSystemProgressOverlay;
  global.hideSystemProgressOverlay = hideSystemProgressOverlay;
  global.openSystemConfirmModal = openSystemConfirmModal;
  global.closeSystemConfirmModal = closeSystemConfirmModal;
  global.confirmAsync = confirmAsync;
  global.promptSubcollectionDownloadAsync = promptSubcollectionDownloadAsync;
  global.alertAsync = alertAsync;
  global.handleLibraryMismatchConflict = handleLibraryMismatchConflict;
  global.initSystemConfirmListeners = initSystemConfirmListeners;
  global.confirmLeaveSettingsIfDirty = confirmLeaveSettingsIfDirty;
  global.renderSystemUpdateResult = renderSystemUpdateResult;
/* ==========================================================================
   Settings Bundle Export & Import (A5)
   ========================================================================== */

const CLIENT_BUNDLE_LOCAL_KEYS = [
  'paperdana_theme',
  'paperdana_theme_style',
  'paperdana_theme_style_light',
  'paperdana_theme_style_dark',
  'paperdana_dark_thumbnail_invert',
  'paperdana_marker_palette',
  'paperdana_bg_texture',
  'paperdana_bg_texture_strength',
  'paperdana_bg_texture_scope_off',
  'paperdana_view_layout',
  'paperdana_card_size',
  'paperdana_thumbnail_height',
  'paperdana_card_display',
  'paperdana_list_width',
  'paperdana_list_row_height',
  'paperdana_sheet_width',
  'paperdana_sheet_columns',
  'paperdana_detail_content_width',
  'paperdana_default_sort',
  'paperdana_search_scope',
  'paperdana_sidebar_stage',
  'paperdana_right_sidebar_stage',
  'paperdana_right_sidebar_hidden',
  'paperdana_auto_expand_right_sidebar',
  'paperdana_mini_rail',
  'paperdana_mini_rail_btn',
  'paperdana_right_sidebar_full_w',
  'pd_rail_button_settings',
  'pd_rail_lower_buttons',
  'paperdana_topbar_mode',
  'paperdana_tabbar_hidden',
  'paperdana_tabbar_label_mode',
  'paperdana_reader_auto_notes',
  'paperdana_shelf_dblclick_action',
  'paperdana_reader_dock_collapsed',
  'paperdana_shortcut_edit_meta_m',
  'paperdana_swap_citation_shortcuts',
  'paperdana_autotag_pdf_citation',
  'paperdana_brand_wordmark',
  'paperdana_library_radius',
];

const CLIENT_BUNDLE_DEFAULT_FALLBACKS = {
  paperdana_topbar_mode: 'on',
  paperdana_tabbar_hidden: 'false',
  paperdana_tabbar_label_mode: 'full',
};

let pendingSettingsBundle = null;

function collectClientBundleValues() {
  const out = {};
  CLIENT_BUNDLE_LOCAL_KEYS.forEach(key => {
    try {
      const val = localStorage.getItem(key);
      if (val !== null) {
        out[key] = val;
      } else if (Object.prototype.hasOwnProperty.call(CLIENT_BUNDLE_DEFAULT_FALLBACKS, key)) {
        out[key] = CLIENT_BUNDLE_DEFAULT_FALLBACKS[key];
      }
    } catch (_) { }
  });
  return out;
}

function applyClientBundleValues(clientMap) {
  if (!clientMap || typeof clientMap !== 'object') return;
  const allowed = new Set(CLIENT_BUNDLE_LOCAL_KEYS);
  Object.entries(clientMap).forEach(([key, val]) => {
    if (!allowed.has(key) || typeof val !== 'string') return;
    try {
      localStorage.setItem(key, val);
    } catch (_) { }
  });
}

function renderBundleSubRows(listEl, rows) {
  if (!listEl) return;
  if (!Array.isArray(rows) || rows.length === 0) {
    listEl.innerHTML = '<div class="settings-bundle-subrow"><span class="settings-bundle-sublabel">변경 없음</span></div>';
    return;
  }
  listEl.innerHTML = rows.map(row => `
    <div class="settings-bundle-subrow">
      <span class="settings-bundle-sublabel"><span class="settings-sub-bullet">•</span><span>${escapeHtml(row.label || '')}</span></span>
      <span class="settings-bundle-subval">${escapeHtml(row.value || '')}</span>
    </div>
  `).join('');
}

function formatStageLabel(stage, isRight) {
  if (stage === 1) return '전체';
  if (stage === 3) return '숨김';
  return isRight ? '미니' : '축소';
}

function formatThemeStyleLabel(styleVal) {
  const map = {
    latte: '다나 & 페퍼 - 라떼',
    dana: '다나 & 페퍼 - 레드',
    solarized: '솔라라이즈드',
    clean: '클린 모던',
    obsidian: '옵시디언 차콜',
  };
  return map[styleVal] || '다나 & 페퍼 - 라떼';
}

function formatTextureLabel(texVal, strengthVal) {
  const texMap = {
    none: '없음',
    'gray-texture': '잔결 종이',
    'white-paper': '주름진 종이',
    'mulberry-paper': '닥나무 종이',
    'soft-plaster': '부드러운 석고',
  };
  const label = texMap[texVal] || (texVal && texVal !== 'none' ? texVal : '없음');
  if (label === '없음') return '없음';
  const strMap = { weak: '약하게', normal: '보통', strong: '진하게' };
  const sLabel = strMap[strengthVal];
  return sLabel && strengthVal !== 'normal' ? `${label} · ${sLabel}` : label;
}

function formatBundleSortLabel(sortVal) {
  const map = {
    year_desc: '발행연도 (최신순)',
    year_asc: '발행연도 (과거순)',
    title: '제목 (A→Z)',
    title_desc: '제목 (Z→A)',
    author: '저자 (A→Z)',
    author_desc: '저자 (Z→A)',
    journal: '학술지 (A→Z)',
    journal_desc: '학술지 (Z→A)',
  };
  return map[sortVal] || '발행연도 (최신순)';
}

function formatRecentThresholdLabel(enabled, seconds) {
  if (!enabled) return '꺼짐';
  const sec = Number(seconds) || 300;
  if (sec < 3600) return `${Math.round(sec / 60)}분`;
  if (sec < 86400) return `${Math.round(sec / 3600)}시간`;
  return `${Math.round(sec / 86400)}일`;
}

function populateSettingsBundleExportSummary() {
  const s = state.settings || {};
  const ls = (k, fallback = '') => {
    try {
      const v = localStorage.getItem(k);
      return v !== null ? v : fallback;
    } catch (_) {
      return fallback;
    }
  };

  // 1. 화면 보기
  const themeRaw = ls('paperdana_theme', s.theme || 'light');
  const isDark = themeRaw === 'dark' || themeRaw === 'solarized-dark';
  const themeStyle = ls(
    isDark ? 'paperdana_theme_style_dark' : 'paperdana_theme_style_light',
    ls('paperdana_theme_style', 'latte'),
  );
  const tex = ls('paperdana_bg_texture', 'none');
  const texStrength = ls('paperdana_bg_texture_strength', 'normal');
  const layout = ls('paperdana_view_layout', s.view_layout || 'card');
  const sizeKey = layout === 'list' ? 'paperdana_list_width' : (layout === 'sheet' ? 'paperdana_sheet_width' : 'paperdana_card_size');
  const sizeMap = { small: 'S', medium: 'M', large: 'L', xlarge: 'XL' };
  const layoutLabelMap = { card: '카드형', list: '리스트형', sheet: '시트형' };
  const sortVal = ls('paperdana_default_sort', s.default_sort || 'year_desc');
  const leftStage = Number(ls('paperdana_sidebar_stage', '1')) || 1;
  const rightStage = Number(ls('paperdana_right_sidebar_stage', ls('paperdana_right_sidebar_hidden') === 'true' ? '3' : '2')) || 2;
  const autoNotes = ls('paperdana_reader_auto_notes', 'false') === 'true';
  const scopeVal = ls('paperdana_search_scope', 'all');
  const topbarMode = ls('paperdana_topbar_mode', 'on');
  const topbarLabelMap = { off: '끄기', auto: '자동', on: '켜기' };
  const tabbarHidden = ls('paperdana_tabbar_hidden', 'false') === 'true';
  const tabbarLabel = ls('paperdana_tabbar_label_mode', 'full');
  const tabbarLabelMap = { full: '전체', compact: '간략', icon: '아이콘만' };

  renderBundleSubRows(document.getElementById('bundleExportDisplayList'), [
    { label: '테마', value: `${isDark ? '다크' : '라이트'} · ${formatThemeStyleLabel(themeStyle)}` },
    { label: '배경 텍스처', value: formatTextureLabel(tex, texStrength) },
    { label: '보기 방식', value: `${layoutLabelMap[layout] || '카드형'} (${sizeMap[ls(sizeKey, 'medium')] || 'M'})` },
    { label: '서가 정렬 순서', value: formatBundleSortLabel(sortVal) },
    { label: '사이드바', value: `왼 ${formatStageLabel(leftStage, false)} · 오 ${formatStageLabel(rightStage, true)}` },
    { label: '상단 · 하단 바', value: `상단 ${topbarLabelMap[topbarMode] || '켜기'} · 탭 ${tabbarHidden ? '숨김' : (tabbarLabelMap[tabbarLabel] || '전체')}` },
    { label: '최근 추가 강조', value: formatRecentThresholdLabel(s.highlight_recent_papers !== false, s.recent_papers_threshold) },
    { label: '검색 범위', value: scopeVal === 'meta' ? '서지만 검색' : '본문도 검색' },
    { label: 'PDF 메모창', value: autoNotes ? '자동 열림' : '닫힘' },
  ]);

  // 2. 서재 규칙
  const hiddenMap = { off: '제외', show: '포함', only: '숨긴 글만' };
  const recentDaysMap = { 0: '전체', 1: '1일', 7: '1주', 30: '1개월' };
  const recentDaysVal = (s.recent_read_days !== undefined && s.recent_read_days !== null) ? Number(s.recent_read_days) : 7;
  const defaultMarkers = { star: '중요', heart: '즐겨찾기', circle: '완료', cross: '보류', check: '체크', memo: '간단 메모', attachment: '연결 문서', missing: '파일 오류' };
  const ml = s.marker_labels || {};
  const customMarkerCount = Object.keys(defaultMarkers).filter(k => ml[k] && ml[k] !== defaultMarkers[k]).length;
  const customCites = Array.isArray(s.custom_citation_formats) ? s.custom_citation_formats : [];
  const activeCiteId = s.active_citation_format || 'preset_default';
  const citePresets = typeof DEFAULT_CITATION_PRESETS !== 'undefined' ? DEFAULT_CITATION_PRESETS : {};
  const activeCiteName = customCites.find(c => c.id === activeCiteId)?.name || citePresets[activeCiteId]?.name || '기본';
  const customFns = Array.isArray(s.custom_filename_formats) ? s.custom_filename_formats : [];
  const activeFnId = s.active_filename_format || 'preset_default';
  const fnPresets = typeof DEFAULT_FILENAME_PRESETS !== 'undefined' ? DEFAULT_FILENAME_PRESETS : {};
  const activeFnName = customFns.find(c => c.id === activeFnId)?.name || fnPresets[activeFnId]?.name || '기본';
  const warnMb = s.attachment_limit_warning_mb ?? 50;
  const blockMb = s.attachment_limit_block_mb ?? 100;

  renderBundleSubRows(document.getElementById('bundleExportLibraryList'), [
    { label: '하위 컬렉션', value: s.include_subcollections !== false ? '포함' : '직속만' },
    { label: '숨긴 글', value: hiddenMap[s.hidden_papers_mode || 'off'] || '제외' },
    { label: '최근 읽음 기준', value: recentDaysMap[recentDaysVal] || '1주' },
    { label: '마커 라벨', value: customMarkerCount > 0 ? `수정 ${customMarkerCount}개` : '기본값' },
    { label: '인용 형식', value: customCites.length > 0 ? `${activeCiteName} (커스텀 ${customCites.length})` : activeCiteName },
    { label: '파일 이름 형식', value: customFns.length > 0 ? `${activeFnName} (커스텀 ${customFns.length})` : activeFnName },
    { label: '첨부 용량 제한', value: `${warnMb}MB / ${blockMb}MB` },
  ]);

  // 3. 데이터 관리
  renderBundleSubRows(document.getElementById('bundleExportDataList'), [
    { label: 'PDF 본문 색인', value: s.fulltext_index_enabled ? '켜짐' : '꺼짐' },
  ]);

  // 4. 애플리케이션
  renderBundleSubRows(document.getElementById('bundleExportAppList'), [
    { label: '서버 포트', value: String(s.server_port || 8282) },
    { label: '같은 네트워크 접속', value: s.allow_lan_direct ? '허용' : '허용 안 함' },
    { label: '접근 권한', value: s.allow_remote_no_auth ? (s.remote_archive_mode ? '열람 공개' : '전체 허용') : '비공개' },
    { label: '업데이트 저장소', value: s.use_custom_update_repo && s.update_repo ? s.update_repo : '기본값' },
    { label: '익명 사용 통계', value: s.telemetry_enabled !== false ? '켜짐' : '꺼짐' },
    { label: '실행 창 방식', value: s.open_in_app_window !== false ? '독립 앱 창' : '브라우저 탭' },
    { label: '창 닫기 동작', value: (s.close_behavior || state.defaultCloseBehavior || 'exit') === 'tray' ? '트레이 상주' : '완전 종료' },
    { label: '새로고침 시 스캔', value: s.always_rescan_refresh === 'on' ? '항상' : '변경 감지 시' },
    { label: '로고 글꼴', value: ls('paperdana_brand_wordmark') === 'ko' ? '페이퍼다나' : 'Paperdana' },
    {
      label: '서가 항목 모서리',
      value: ({ none: '없음', large: '크게', xlarge: '더 크게' })[ls('paperdana_library_radius')] || '기본',
    },
  ]);
}

function showAdoptedSettingsModal(modalEl, closeFn, label) {
  if (!modalEl) return;
  modalEl.classList.add('active');
  modalEl.style.display = 'flex';
  modalEl.style.opacity = '1';
  modalEl.style.pointerEvents = 'auto';
  if (window.lucide && typeof lucide.createIcons === 'function') {
    try { lucide.createIcons({ root: modalEl }); } catch (_) { }
  }
  trapModalFocus(modalEl);
  if (window.SettingsSidePanel) window.SettingsSidePanel.adopt(modalEl, closeFn, label);
}

function hideAdoptedSettingsModal(modalEl) {
  if (window.SettingsSidePanel) window.SettingsSidePanel.release(modalEl);
  if (!modalEl) return;
  releaseModalFocus(modalEl);
  modalEl.classList.remove('active');
  modalEl.style.display = 'none';
  modalEl.style.opacity = '0';
  modalEl.style.pointerEvents = 'none';
}

let settingsBundleExportMode = 'file';

async function openSettingsBundleExportModal(modeOrEvent) {
  if (!dom.settingsBundleExportModal) return;
  const mode = modeOrEvent === 'cloud' ? 'cloud' : 'file';
  if (window.SettingsSidePanel && !window.SettingsSidePanel.beforeOpen(() => openSettingsBundleExportModal(mode))) return;
  settingsBundleExportMode = mode;

  try {
    const res = await fetch('/api/settings');
    if (res.ok) {
      state.settings = await res.json();
      if (typeof applySettings === 'function') applySettings();
    }
  } catch (_) { }

  const chkDisplay = document.getElementById('chkExportDisplay');
  const chkLibrary = document.getElementById('chkExportLibrary');
  const chkData = document.getElementById('chkExportData');
  const chkApp = document.getElementById('chkExportApp');
  if (chkDisplay) chkDisplay.checked = true;
  if (chkLibrary) chkLibrary.checked = true;
  if (chkData) chkData.checked = false;
  if (chkApp) chkApp.checked = false;

  const titleSpan = dom.settingsBundleExportModal.querySelector('.modal-header h3 span');
  const modalTitle = mode === 'cloud' ? '계정에 설정 백업' : '설정 묶음 내보내기';
  if (titleSpan) titleSpan.textContent = modalTitle;
  if (dom.btnConfirmSettingsBundleExport) {
    dom.btnConfirmSettingsBundleExport.textContent = mode === 'cloud' ? '계정에 저장' : '내보내기';
  }

  populateSettingsBundleExportSummary();
  showAdoptedSettingsModal(dom.settingsBundleExportModal, closeSettingsBundleExportModal, modalTitle);
}

function closeSettingsBundleExportModal() {
  settingsBundleExportMode = 'file';
  hideAdoptedSettingsModal(dom.settingsBundleExportModal);
}

async function exportSettingsBundle() {
  const includeDisplay = Boolean(document.getElementById('chkExportDisplay')?.checked);
  const includeLibrary = Boolean(document.getElementById('chkExportLibrary')?.checked);
  const includeData = Boolean(document.getElementById('chkExportData')?.checked);
  const includeApp = Boolean(document.getElementById('chkExportApp')?.checked);

  if (!includeDisplay && !includeLibrary && !includeData && !includeApp) {
    showToast(settingsBundleExportMode === 'cloud' ? '저장할 설정 탭을 하나 이상 선택해주세요.' : '내보낼 설정 탭을 하나 이상 선택해주세요.', 'warning');
    return;
  }

  if (dom.btnConfirmSettingsBundleExport) dom.btnConfirmSettingsBundleExport.disabled = true;
  try {
    const payload = {
      include_display: includeDisplay,
      include_library: includeLibrary,
      include_data: includeData,
      include_application: includeApp,
      client_values: (includeDisplay || includeApp) ? collectClientBundleValues() : null,
    };

    if (settingsBundleExportMode === 'cloud') {
      const res = await adminFetch('/api/account/settings-backup/upload', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.ok) {
        throw new Error(data.msg || data.detail || '설정을 계정에 저장하지 못했습니다.');
      }
      closeSettingsBundleExportModal();
      showToast('설정을 계정에 저장했습니다.', 'success');
      if (window.PaperdanaAccount && typeof window.PaperdanaAccount.refreshSettingsBackupMeta === 'function') {
        window.PaperdanaAccount.refreshSettingsBackupMeta().catch(() => {});
      }
      return;
    }

    const res = await adminFetch('/api/settings/bundle/export', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(data.detail || '설정 묶음을 내보내지 못했습니다.');
    }

    const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const stamp = new Date().toISOString().slice(0, 10).replace(/-/g, '');
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = `paperdana-settings-bundle-${stamp}.json`;
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);

    closeSettingsBundleExportModal();
    showToast('설정 묶음 파일로 내보냈습니다.', 'success');
  } catch (err) {
    showToast(err.message || (settingsBundleExportMode === 'cloud' ? '설정 백업 저장에 실패했습니다.' : '설정 묶음 내보내기에 실패했습니다.'), 'error');
  } finally {
    if (dom.btnConfirmSettingsBundleExport) dom.btnConfirmSettingsBundleExport.disabled = false;
  }
}

function triggerSettingsBundleFilePick() {
  if (!dom.inputSettingsBundleFile) return;
  if (window.SettingsSidePanel && !window.SettingsSidePanel.beforeOpen(() => triggerSettingsBundleFilePick())) return;
  dom.inputSettingsBundleFile.value = '';
  dom.inputSettingsBundleFile.click();
}

function renderBundleDiffSection(cardId, checkboxId, badgeId, listId, sectionSummary, defaultChecked) {
  const card = document.getElementById(cardId);
  const chk = document.getElementById(checkboxId);
  const badge = document.getElementById(badgeId);
  const listEl = document.getElementById(listId);
  if (!card || !chk || !badge || !listEl) return;

  if (!sectionSummary || !sectionSummary.available) {
    card.style.display = 'none';
    chk.checked = false;
    chk.disabled = true;
    listEl.innerHTML = '';
    badge.textContent = '';
    return;
  }

  card.style.display = '';
  chk.disabled = false;
  chk.checked = Boolean(defaultChecked);

  const changes = Array.isArray(sectionSummary.changes) ? sectionSummary.changes : [];
  badge.textContent = changes.length > 0 ? `변경 ${changes.length}건` : '동일';
  if (changes.length === 0) {
    renderBundleSubRows(listEl, [{ label: '현재 설정과 같음', value: '-' }]);
    return;
  }

  renderBundleSubRows(
    listEl,
    changes.map(item => ({ label: item.label || item.key || '', value: item.summary || '' })),
  );
}

function openSettingsBundleImportModal(summary, fileName, opts) {
  if (!dom.settingsBundleImportModal) return;
  const isCloud = Boolean(opts && opts.isCloud);
  const metaEl = document.getElementById('settingsBundleImportMeta');
  if (metaEl) {
    const ver = summary.app_version ? `(v${summary.app_version})` : '';
    const datePart = summary.exported_at ? String(summary.exported_at).slice(0, 10).replace(/-/g, '.') : '';
    metaEl.textContent = [fileName, datePart, ver].filter(Boolean).join(' ');
  }
  const chooseAnotherBtn = document.getElementById('btnChooseAnotherBundleFile');
  if (chooseAnotherBtn) {
    chooseAnotherBtn.style.display = isCloud ? 'none' : '';
  }
  const titleSpan = dom.settingsBundleImportModal.querySelector('.modal-header h3 span');
  const modalTitle = isCloud ? '계정 설정 불러오기' : '설정 묶음 가져오기';
  if (titleSpan) titleSpan.textContent = modalTitle;

  const warnBox = document.getElementById('settingsBundleImportWarnings');
  const warnings = Array.isArray(summary.application?.warnings) ? summary.application.warnings : [];
  if (warnBox) {
    if (warnings.length > 0) {
      warnBox.style.display = 'block';
      warnBox.innerHTML = warnings.map(w => `<div>${escapeHtml(w)}</div>`).join('');
    } else {
      warnBox.style.display = 'none';
      warnBox.innerHTML = '';
    }
  }

  const hasDisplay = Boolean(summary.display?.available);
  const hasLibrary = Boolean(summary.library?.available);
  const hasData = Boolean(summary.data?.available);
  const hasApp = Boolean(summary.application?.available);

  renderBundleDiffSection('bundleImportCardDisplay', 'chkImportDisplay', 'bundleBadgeDisplay', 'bundlePreviewDisplayList', summary.display, hasDisplay);
  renderBundleDiffSection('bundleImportCardLibrary', 'chkImportLibrary', 'bundleBadgeLibrary', 'bundlePreviewLibraryList', summary.library, hasLibrary);
  renderBundleDiffSection('bundleImportCardData', 'chkImportData', 'bundleBadgeData', 'bundlePreviewDataList', summary.data, hasData && !hasDisplay && !hasLibrary);
  renderBundleDiffSection('bundleImportCardApp', 'chkImportApp', 'bundleBadgeApp', 'bundlePreviewAppList', summary.application, hasApp && !hasDisplay && !hasLibrary && !hasData);

  showAdoptedSettingsModal(dom.settingsBundleImportModal, closeSettingsBundleImportModal, modalTitle);
}

async function openCloudSettingsBackupRestore() {
  if (!dom.settingsBundleImportModal) return;
  if (window.SettingsSidePanel && !window.SettingsSidePanel.beforeOpen(() => openCloudSettingsBackupRestore())) return;
  try {
    const res = await adminFetch('/api/account/settings-backup/preview', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ current_client_values: collectClientBundleValues() }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data.ok || !data.bundle || !data.summary) {
      throw new Error(data.msg || data.detail || '계정에 저장된 설정 백업을 불러오지 못했습니다.');
    }
    pendingSettingsBundle = data.bundle;
    openSettingsBundleImportModal(data.summary, '계정 백업', { isCloud: true });
  } catch (err) {
    pendingSettingsBundle = null;
    showToast(err.message || '설정 백업을 불러오지 못했습니다.', 'error');
  }
}

function closeSettingsBundleImportModal() {
  pendingSettingsBundle = null;
  hideAdoptedSettingsModal(dom.settingsBundleImportModal);
}

async function handleSettingsBundleFileChange(e) {
  const file = e.target?.files?.[0];
  if (!file) return;
  try {
    const rawText = await file.text();
    const parsed = JSON.parse(rawText);
    const res = await adminFetch('/api/settings/bundle/preview', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        bundle: parsed,
        current_client_values: collectClientBundleValues(),
      }),
    });
    const summary = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(summary.detail || '설정 묶음 파일을 읽지 못했습니다.');
    }
    pendingSettingsBundle = parsed;
    openSettingsBundleImportModal(summary, file.name);
  } catch (err) {
    pendingSettingsBundle = null;
    showToast(err.message || '올바른 Paperdana 설정 묶음 JSON 파일이 아닙니다.', 'error');
  } finally {
    if (dom.inputSettingsBundleFile) dom.inputSettingsBundleFile.value = '';
  }
}

function syncImportedClientPreferences() {
  if (typeof applySettings === 'function') applySettings();
  if (typeof window.applyMarkerPaletteMode === 'function') {
    window.applyMarkerPaletteMode(localStorage.getItem('paperdana_marker_palette') || 'colorful', false);
  }
  if (typeof applyTextureValue === 'function' && typeof getTextureValue === 'function') {
    applyTextureValue(getTextureValue(), false);
  }
  if (typeof window.syncShelfDblclickActionUI === 'function') {
    window.syncShelfDblclickActionUI();
  }
  if (typeof applyDetailContentWidth === 'function') {
    applyDetailContentWidth(localStorage.getItem('paperdana_detail_content_width') || 'medium', false);
  }
  if (typeof setSidebarStage === 'function') {
    const leftStage = Number(localStorage.getItem('paperdana_sidebar_stage')) || 1;
    setSidebarStage(leftStage, false);
  }
  if (typeof setRightSidebarStage === 'function') {
    const rightStage = Number(localStorage.getItem('paperdana_right_sidebar_stage'))
      || (localStorage.getItem('paperdana_right_sidebar_hidden') === 'true' ? 3 : 2);
    setRightSidebarStage(rightStage, false);
  }
  if (typeof state !== 'undefined' && state) {
    const autoExpandRaw = localStorage.getItem('paperdana_auto_expand_right_sidebar');
    if (autoExpandRaw !== null) {
      state.autoExpandRightSidebar = autoExpandRaw !== 'false';
    }
  }
  if (typeof applyMiniRail === 'function') {
    applyMiniRail(localStorage.getItem('paperdana_mini_rail') || 'normal', false);
  }
  if (typeof applyMiniRailBtnSize === 'function') {
    applyMiniRailBtnSize(localStorage.getItem('paperdana_mini_rail_btn') || 'md', false);
  }
  if (window.RightSidebarWidth && typeof window.RightSidebarWidth.setPreferred === 'function') {
    const savedW = Number(localStorage.getItem('paperdana_right_sidebar_full_w'));
    if (Number.isFinite(savedW) && savedW > 0) {
      window.RightSidebarWidth.setPreferred(savedW, { save: false });
    }
  }
  if (typeof window.applyRailButtons === 'function') window.applyRailButtons();
  if (typeof window.syncSettingsRailButtonsUI === 'function') window.syncSettingsRailButtonsUI();
  if (window.PaperdanaTopBar && typeof window.PaperdanaTopBar.setMode === 'function') {
    window.PaperdanaTopBar.setMode(localStorage.getItem('paperdana_topbar_mode') || 'on', false);
  }
  if (window.WorkspaceTabs && typeof window.WorkspaceTabs.setTabBarHidden === 'function') {
    window.WorkspaceTabs.setTabBarHidden(localStorage.getItem('paperdana_tabbar_hidden') === 'true', false);
  }
  if (window.WorkspaceTabs && typeof window.WorkspaceTabs.setTabBarLabelMode === 'function') {
    window.WorkspaceTabs.setTabBarLabelMode(localStorage.getItem('paperdana_tabbar_label_mode') || 'full', false);
  }
  if (typeof setSearchScope === 'function') {
    const scope = localStorage.getItem('paperdana_search_scope');
    if (scope === 'meta' || scope === 'all') setSearchScope(scope, { reload: false });
  }
  if (localStorage.getItem('paperdana_brand_wordmark') === 'ko') {
    document.documentElement.setAttribute('data-brand-wordmark', 'ko');
  } else {
    document.documentElement.removeAttribute('data-brand-wordmark');
  }
  if (typeof applyLibraryRadiusMode === 'function') {
    applyLibraryRadiusMode(localStorage.getItem('paperdana_library_radius') || 'default', false);
  }
  populateSettingsForm(state.settings);
  if (typeof loadNetworkInfo === 'function') loadNetworkInfo();
  if (typeof renderPapers === 'function' && Array.isArray(state.papers)) renderPapers();
}

async function applyImportedSettingsBundle() {
  if (!pendingSettingsBundle) return;
  const applyDisplay = Boolean(document.getElementById('chkImportDisplay')?.checked);
  const applyLibrary = Boolean(document.getElementById('chkImportLibrary')?.checked);
  const applyData = Boolean(document.getElementById('chkImportData')?.checked);
  const applyApp = Boolean(document.getElementById('chkImportApp')?.checked);

  if (!applyDisplay && !applyLibrary && !applyData && !applyApp) {
    showToast('가져올 설정 탭을 하나 이상 선택해주세요.', 'warning');
    return;
  }

  if (dom.btnConfirmSettingsBundleImport) dom.btnConfirmSettingsBundleImport.disabled = true;
  try {
    const res = await adminFetch('/api/settings/bundle/import', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        bundle: pendingSettingsBundle,
        apply_display: applyDisplay,
        apply_library: applyLibrary,
        apply_data: applyData,
        apply_application: applyApp,
      }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(data.detail || '설정 묶음을 적용하지 못했습니다.');
    }

    if (data.settings) {
      state.settings = data.settings;
    }
    if (data.client_values) {
      applyClientBundleValues(data.client_values);
    }

    closeSettingsBundleImportModal();
    syncImportedClientPreferences();
    showToast('설정 묶음을 가져와 적용했습니다.', 'success');

    if (data.requires_restart) {
      setTimeout(() => {
        openSystemConfirmModal({
          title: '애플리케이션 재시작',
          body: '포트 또는 원격 접속 설정을 적용하려면 재시작해야 합니다. 지금 재시작할까요?',
          confirmText: '지금 재시작',
          cancelText: '나중에',
          onConfirm: () => {
            if (dom.btnRestartServerWeb) dom.btnRestartServerWeb.click();
          },
        });
      }, 250);
    }
  } catch (err) {
    showToast(err.message || '설정 묶음 적용에 실패했습니다.', 'error');
  } finally {
    if (dom.btnConfirmSettingsBundleImport) dom.btnConfirmSettingsBundleImport.disabled = false;
  }
}

  function syncDesktopWindowSettingsVisibility() {
    const hideDesktopWindowRows = Boolean(state.isDocker || state.isHeadless);
    if (dom.rowSettingOpenInAppWindow) {
      dom.rowSettingOpenInAppWindow.style.display = hideDesktopWindowRows ? 'none' : '';
    }
    if (dom.rowSettingCloseBehavior) {
      dom.rowSettingCloseBehavior.style.display = hideDesktopWindowRows ? 'none' : '';
    }
  }

  function syncCloseBehaviorRowState(openInAppWin) {
    const isEnabled = openInAppWin !== false;
    if (dom.rowSettingCloseBehavior) {
      dom.rowSettingCloseBehavior.classList.toggle('settings-row-disabled', !isEnabled);
      dom.rowSettingCloseBehavior.setAttribute('aria-disabled', isEnabled ? 'false' : 'true');
    }
    if (dom.settingCloseBehaviorSegment) {
      dom.settingCloseBehaviorSegment.querySelectorAll('.btn-segment').forEach(btn => {
        btn.disabled = !isEnabled;
      });
    }
  }

  global.syncDesktopWindowSettingsVisibility = syncDesktopWindowSettingsVisibility;
  global.syncCloseBehaviorRowState = syncCloseBehaviorRowState;
  global.navigateBackFromSettings = navigateBackFromSettings;
  global.handleExitSettingsView = handleExitSettingsView;
  global.resetSingleSection = resetSingleSection;
  global.resetTabSettings = resetTabSettings;
  global.checkPortAvailability = checkPortAvailability;
  global.loadNetworkInfo = loadNetworkInfo;
  global.loadConnectedDevices = loadConnectedDevices;
  global.populateExportScopeCollections = populateExportScopeCollections;
  global.initBiblioExportUI = initBiblioExportUI;
  global.triggerAutoSaveSettings = triggerAutoSaveSettings;
  global.initSettingsAutoSave = initSettingsAutoSave;
  global.promptAdminAuthModal = promptAdminAuthModal;
  global.closeAdminAuthModal = closeAdminAuthModal;
  global.handleAdminAuthSubmit = handleAdminAuthSubmit;
  global.adminFetch = adminFetch;
  global.openRemoteAccessConfigModal = openRemoteAccessConfigModal;
  global.closeRemoteAccessConfigModal = closeRemoteAccessConfigModal;
  global.openSettingsBundleExportModal = openSettingsBundleExportModal;
  global.closeSettingsBundleExportModal = closeSettingsBundleExportModal;
  global.openSettingsBundleImportModal = openSettingsBundleImportModal;
  global.closeSettingsBundleImportModal = closeSettingsBundleImportModal;
  global.openCloudSettingsBackupRestore = openCloudSettingsBackupRestore;
  global.updateModalPasswordFeedback = updateModalPasswordFeedback;
  global.saveRemoteAccessConfig = saveRemoteAccessConfig;
  global.initSystemUpdateUI = initSystemUpdateUI;
  global.populateSettingsForm = populateSettingsForm;
  global.openSettingsModal = openSettingsModal;
  global.closeSettingsModal = closeSettingsModal;
  global.hasSettingsChanged = hasSettingsChanged;
  global.openUnsavedSettingsModal = openUnsavedSettingsModal;
  global.closeUnsavedSettingsModal = closeUnsavedSettingsModal;
  global.saveUserSettings = saveUserSettings;

})(window);
