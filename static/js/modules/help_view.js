/**
 * Paperdana Help View Module (help_view.js)
 * Manages the unified Guide & Help view (#helpView: General, Search, Shortcuts, Markdown),
 * right sidebar section TOC (.ssp-toc) with scrollspy, and interactive shortcut preferences.
 */

(function (global) {
  'use strict';

  const HELP_TABS = {
    general: 'panelHelpGeneral',
    search: 'panelHelpSearch',
    shortcuts: 'panelHelpShortcuts',
    markdown: 'panelHelpMarkdown',
    credits: 'panelHelpCredits',
  };

  let tocBound = false;
  let tabsBound = false;
  let feedbackBound = false;
  let feedbackDiagCache = null;
  let feedbackCategory = 'question';
  let pinnedSectionId = null;
  let spyRaf = null;

  function $(id) {
    return document.getElementById(id);
  }

  function esc(str) {
    if (typeof global.escapeHtml === 'function') return global.escapeHtml(str);
    return String(str == null ? '' : str).replace(/[&<>"']/g, ch => ({
      '&': '&amp;',
      '<': '&lt;',
      '>': '&gt;',
      '"': '&quot;',
      "'": '&#39;',
    }[ch]));
  }

  function getSubFromTabId(targetPanelId) {
    for (const [sub, pid] of Object.entries(HELP_TABS)) {
      if (pid === targetPanelId) return sub;
    }
    return 'general';
  }

  function getTabIdFromSub(sub) {
    const clean = String(sub || '').trim().toLowerCase();
    return HELP_TABS[clean] || 'panelHelpGeneral';
  }

  function activePanel() {
    return document.querySelector('#helpView .settings-tab-panel.active');
  }

  function scrollViewport() {
    return $('helpScrollViewport');
  }

  function contentEl() {
    return (typeof dom !== 'undefined' && dom.sidebarRightContent) || $('sidebarRightContent');
  }

  function tocLabel() {
    const tabBtn = document.querySelector('#helpTabNav .btn-settings-tab.active span');
    return tabBtn ? tabBtn.textContent.trim() : '안내';
  }

  function renderHeader() {
    const el = $('sidebarRightHeaderTitle');
    if (!el || typeof state === 'undefined' || state.currentView !== 'help') return;
    el.removeAttribute('data-tooltip');
    el.innerHTML = `<div class="addon-header-nav"><button type="button" class="addon-header-icon-btn is-close" data-inspector-collapse="1" data-tooltip="인스펙터 접기" data-tooltip-pos="bottom" aria-label="인스펙터 접기">${icon('x', 15)}</button></div><span class="ssp-header-title">${esc(tocLabel())}</span>`;
  }

  function sections() {
    const panel = activePanel();
    return panel ? Array.from(panel.querySelectorAll('.settings-section:not([data-toc-skip="true"])')) : [];
  }

  function markCurrentSection() {
    const host = contentEl();
    const vp = scrollViewport();
    if (!host || !vp || typeof state === 'undefined' || state.currentView !== 'help') return;
    const list = sections();
    let currentId = null;
    if (pinnedSectionId && list.some(sec => sec.id === pinnedSectionId)) {
      currentId = pinnedSectionId;
    } else {
      const vpTop = vp.getBoundingClientRect().top;
      const maxScroll = Math.max(0, vp.scrollHeight - vp.clientHeight);
      const remaining = Math.max(0, maxScroll - vp.scrollTop);
      if (maxScroll <= 4 || vp.scrollTop <= 4) {
        if (list.length) currentId = list[0].id;
      } else if (remaining <= 4) {
        if (list.length) currentId = list[list.length - 1].id;
      } else {
        const zone = Math.min(vp.clientHeight * 0.6, maxScroll / 2);
        let ratio = 1 / 3;
        if (zone > 0) {
          if (remaining < zone) ratio += (1 - remaining / zone) * (0.95 - 1 / 3);
          else if (vp.scrollTop < zone) ratio -= (1 - vp.scrollTop / zone) * (1 / 3 - 0.05);
        }
        const line = vpTop + vp.clientHeight * ratio;
        list.forEach(sec => {
          if (sec.getBoundingClientRect().top <= line) currentId = sec.id;
        });
        if (!currentId && list.length) currentId = list[0].id;
      }
    }
    host.querySelectorAll('.ssp-toc-item').forEach(btn => {
      btn.classList.toggle('is-current', btn.dataset.helpSection === currentId);
    });
  }

  function renderInspector(host) {
    const targetHost = host || contentEl();
    if (!targetHost || typeof state === 'undefined' || state.currentView !== 'help') return;
    bindTocOnce();
    const curPanel = activePanel();
    const list = sections();
    if (pinnedSectionId && !list.some(sec => sec.id === pinnedSectionId)) pinnedSectionId = null;

    const items = list.map((sec, i) => {
      const titleEl = sec.querySelector('.settings-section-title');
      const name = (sec.dataset.tocLabel && sec.dataset.tocLabel.trim())
        || (titleEl ? (titleEl.querySelector('span:not(.discord-brand-icon)') || titleEl).textContent.trim() : `섹션 ${i + 1}`);
      const iconEl = titleEl ? titleEl.querySelector('svg, i[data-lucide], .discord-brand-icon') : null;
      const iconImgSrc = sec.dataset.tocIconImg ? sec.dataset.tocIconImg.trim() : '';
      const iconHtml = iconImgSrc
        ? `<img src="${esc(iconImgSrc)}" alt="" class="ssp-toc-icon-img" width="16" height="16">`
        : (iconEl ? iconEl.outerHTML : '');
      if (!sec.id && curPanel) sec.id = `helpSection_${curPanel.id}_${i}`;
      return `<button type="button" class="ssp-toc-item" data-help-section="${esc(sec.id)}">
        <span class="ssp-toc-icon">${iconHtml}</span><span class="ssp-toc-name">${esc(name)}</span>
      </button>`;
    }).join('');

    targetHost.innerHTML = `
      <div class="settings-side-panel ssp-toc">
        <div class="ssp-toc-list">${items || '<span class="ssp-toc-empty">섹션 없음</span>'}</div>
      </div>`;
    renderHeader();
    if (typeof global.renderLucideIcons === 'function') {
      try { global.renderLucideIcons(targetHost); } catch (_) {}
    } else if (global.lucide && typeof global.lucide.createIcons === 'function') {
      try { global.lucide.createIcons({ root: targetHost }); } catch (_) {}
    }
    markCurrentSection();
  }

  function bindTocOnce() {
    if (tocBound) return;
    tocBound = true;
    const host = contentEl();
    if (host) {
      host.addEventListener('click', (e) => {
        if (typeof state === 'undefined' || state.currentView !== 'help') return;
        const item = e.target.closest('[data-help-section]');
        if (!item) return;
        e.preventDefault();
        e.stopPropagation();
        const sec = $(item.dataset.helpSection);
        if (!sec) return;
        pinnedSectionId = sec.id;
        markCurrentSection();
        const vp = scrollViewport();
        if (vp) {
          const vpTop = vp.getBoundingClientRect().top;
          const bar = $('helpTopBar');
          const barBottom = bar ? Math.max(0, bar.getBoundingClientRect().bottom - vpTop) : 0;
          const offset = barBottom + 24;
          const top = vp.scrollTop + sec.getBoundingClientRect().top - vpTop - offset;
          vp.scrollTo({ top: Math.max(0, top), behavior: 'smooth' });
        } else {
          sec.scrollIntoView({ block: 'start', behavior: 'smooth' });
        }
      });
    }

    const vp = scrollViewport();
    if (vp) {
      const unpin = () => { pinnedSectionId = null; };
      vp.addEventListener('wheel', unpin, { passive: true });
      vp.addEventListener('touchstart', unpin, { passive: true });
      vp.addEventListener('keydown', unpin);
      vp.addEventListener('pointerdown', unpin);
      vp.addEventListener('scroll', () => {
        if (spyRaf) return;
        spyRaf = requestAnimationFrame(() => {
          spyRaf = null;
          markCurrentSection();
        });
      }, { passive: true });
    }
  }

  function updateCitationShortcutsUI() {
    const checkbox = $('swapCitationShortcutsCheckbox');
    const isSwapped = localStorage.getItem('paperdana_swap_citation_shortcuts') === 'true';
    if (checkbox) checkbox.checked = isSwapped;

    const stdKeys = $('shortcutStandardKeys');
    const hwpKeys = $('shortcutHwpKeys');
    if (isSwapped) {
      if (stdKeys) stdKeys.innerHTML = '<kbd class="kbd-key">Ctrl</kbd> + <kbd class="kbd-key">Alt</kbd> + <kbd class="kbd-key">C</kbd>';
      if (hwpKeys) hwpKeys.innerHTML = '<kbd class="kbd-key">Ctrl</kbd> + <kbd class="kbd-key">Shift</kbd> + <kbd class="kbd-key">C</kbd>';
    } else {
      if (stdKeys) stdKeys.innerHTML = '<kbd class="kbd-key">Ctrl</kbd> + <kbd class="kbd-key">Shift</kbd> + <kbd class="kbd-key">C</kbd>';
      if (hwpKeys) hwpKeys.innerHTML = '<kbd class="kbd-key">Ctrl</kbd> + <kbd class="kbd-key">Alt</kbd> + <kbd class="kbd-key">C</kbd>';
    }

    const editMetaMBox = $('shortcutAllowEditMetaMCheckbox');
    const allowEditMetaM = localStorage.getItem('paperdana_shortcut_edit_meta_m') === 'true';
    if (editMetaMBox) editMetaMBox.checked = allowEditMetaM;
    const editMetaWrap = $('shortcutEditMetaKeyWrap');
    if (editMetaWrap) {
      editMetaWrap.innerHTML = allowEditMetaM
        ? '<kbd class="kbd-key">E</kbd> <span class="shortcut-mnemonic">(Edit)</span> <span class="shortcut-alt-hint">또는 <kbd class="kbd-key">M</kbd> <span class="shortcut-mnemonic">(Modify)</span></span>'
        : '<kbd class="kbd-key">E</kbd> <span class="shortcut-mnemonic">(Edit)</span>';
    }
  }

  function initCitationShortcutsSwapListeners() {
    const checkbox = $('swapCitationShortcutsCheckbox');
    if (checkbox && !checkbox.dataset.hasListener) {
      checkbox.dataset.hasListener = 'true';
      checkbox.addEventListener('change', (e) => {
        localStorage.setItem('paperdana_swap_citation_shortcuts', e.target.checked ? 'true' : 'false');
        updateCitationShortcutsUI();
      });
    }

    const editMetaMBox = $('shortcutAllowEditMetaMCheckbox');
    if (editMetaMBox && !editMetaMBox.dataset.hasListener) {
      editMetaMBox.dataset.hasListener = 'true';
      editMetaMBox.addEventListener('change', (e) => {
        localStorage.setItem('paperdana_shortcut_edit_meta_m', e.target.checked ? 'true' : 'false');
        updateCitationShortcutsUI();
      });
    }
  }

  function bindTabsOnce() {
    if (tabsBound) return;
    tabsBound = true;
    const nav = $('helpTabNav');
    if (nav) {
      nav.addEventListener('click', (e) => {
        const btn = e.target.closest('.btn-settings-tab[data-help-tab]');
        if (!btn) return;
        const targetPanelId = btn.dataset.helpTab;
        if (targetPanelId) switchHelpTab(targetPanelId, true);
      });
    }
    const backBtn = $('btnBackFromHelp');
    if (backBtn) {
      backBtn.addEventListener('click', () => handleExitHelpView());
    }
    initCitationShortcutsSwapListeners();
    initFeedbackFormOnce();
  }

  const CHANNEL_LABELS = {
    direct: '설치 파일',
    msstore: 'Microsoft Store',
    docker: 'Docker',
  };

  const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

  function validateFeedbackEmailInput(showError = true) {
    const emailEl = $('feedbackEmailInput');
    const errEl = $('feedbackEmailError');
    if (!emailEl) return true;
    const val = emailEl.value.trim();
    const valid = !val || EMAIL_RE.test(val);
    if (errEl) errEl.hidden = valid || !showError;
    emailEl.classList.toggle('is-invalid', !valid && showError);
    emailEl.setAttribute('aria-invalid', (!valid && showError) ? 'true' : 'false');
    return valid;
  }

  function getClientErrorLogExcerpt() {
    if (global.PaperdanaErrorLog && typeof global.PaperdanaErrorLog.format === 'function') {
      return global.PaperdanaErrorLog.format(25);
    }
    return '';
  }

  function hasAnyErrorLogSupport(diag) {
    const d = diag || {};
    return Boolean(d.can_include_log || getClientErrorLogExcerpt());
  }

  function formatDiagnosticsSummary(diag, includeLog) {
    const d = diag || {};
    const ver = d.version || (typeof state !== 'undefined' && state.appVersion) || '?';
    const bld = d.build ? ` (Build ${d.build})` : '';
    const rawCh = String(d.channel || (typeof state !== 'undefined' && state.distributionChannel) || '').trim().toLowerCase();
    const chLabel = CHANNEL_LABELS[rawCh] || (rawCh || '확인 불가');
    const osText = d.os_detail || d.os || '?';
    const shellText = (typeof window !== 'undefined' && window.__PAPERDANA_DESKTOP_SHELL__) ? '전용 앱 창' : '웹 브라우저';
    const lines = [
      `앱 버전: v${ver}${bld}`,
      `설치 방식: ${chLabel}`,
      `실행 환경: ${osText} / ${shellText}`,
    ];
    if (includeLog && hasAnyErrorLogSupport(d)) {
      const serverLog = (d.can_include_log && d.log_excerpt) ? String(d.log_excerpt).trim() : '';
      const clientLog = getClientErrorLogExcerpt();
      if (serverLog) {
        lines.push('');
        lines.push('[서버 최근 오류 로그]');
        lines.push(serverLog);
      }
      if (clientLog) {
        lines.push('');
        lines.push('[화면 최근 오류 · 경고]');
        lines.push(clientLog);
      }
      if (!serverLog && !clientLog) {
        lines.push('');
        lines.push('[최근 오류 로그 발췌]');
        lines.push('(기록된 오류 로그 없음)');
      }
    }
    return lines.join('\n');
  }

  function updateFeedbackDiagnosticsPreview() {
    const previewEl = $('feedbackDiagnosticsPreview');
    const logRow = $('feedbackIncludeLogRow');
    const logChk = $('feedbackIncludeLogCheckbox');
    const d = feedbackDiagCache || {};
    const canShowLog = hasAnyErrorLogSupport(d);
    if (logRow) {
      logRow.hidden = !canShowLog;
      if (!canShowLog && logChk) logChk.checked = false;
    }
    if (previewEl) {
      const includeLog = Boolean(logChk && logChk.checked && canShowLog);
      previewEl.textContent = formatDiagnosticsSummary(d, includeLog);
    }
  }

  const FEEDBACK_HISTORY_KEY = 'paperdana_feedback_history';
  const FEEDBACK_HISTORY_LIMIT = 10;
  const FEEDBACK_META = {
    question: { icon: 'message-circle-question-mark', label: '사용 문의' },
    bug: { icon: 'bug', label: '버그 제보' },
    feature: { icon: 'lightbulb', label: '기능 제안' },
  };

  function loadFeedbackHistory() {
    try {
      const raw = localStorage.getItem(FEEDBACK_HISTORY_KEY);
      if (!raw) return [];
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? parsed.filter(item => item && typeof item.message === 'string') : [];
    } catch (_) {
      return [];
    }
  }

  function writeFeedbackHistory(items) {
    try {
      localStorage.setItem(FEEDBACK_HISTORY_KEY, JSON.stringify(items.slice(0, FEEDBACK_HISTORY_LIMIT)));
    } catch (_) {}
  }

  function saveFeedbackHistoryEntry(entry) {
    const items = loadFeedbackHistory();
    items.unshift({
      id: entry && entry.id ? entry.id : null,
      category: (entry && entry.category) || 'question',
      message: String((entry && entry.message) || ''),
      createdAt: (entry && entry.createdAt) || new Date().toISOString(),
    });
    writeFeedbackHistory(items);
  }

  function deleteFeedbackHistoryEntry(index) {
    const items = loadFeedbackHistory();
    if (index < 0 || index >= items.length) return;
    items.splice(index, 1);
    writeFeedbackHistory(items);
    renderFeedbackHistory();
  }

  function formatHistoryTimestamp(iso) {
    try {
      const dt = new Date(iso);
      if (Number.isNaN(dt.getTime())) return '';
      const pad = n => String(n).padStart(2, '0');
      return `${dt.getFullYear()}-${pad(dt.getMonth() + 1)}-${pad(dt.getDate())} ${pad(dt.getHours())}:${pad(dt.getMinutes())}`;
    } catch (_) {
      return '';
    }
  }

  function renderFeedbackHistory() {
    const listEl = $('feedbackHistoryList');
    const badgeEl = $('feedbackHistoryCountBadge');
    const items = loadFeedbackHistory();
    if (badgeEl) {
      badgeEl.textContent = `최근 보낸 문의 ${items.length}건`;
    }
    if (!listEl) return;
    if (!items.length) {
      listEl.innerHTML = '<li class="devices-list-empty">아직 보낸 문의가 없습니다.</li>';
      return;
    }

    listEl.innerHTML = items.map((item, idx) => {
      const meta = FEEDBACK_META[item.category] || FEEDBACK_META.question;
      const refText = item.id ? `#${item.id}` : '접수 완료';
      const timeText = formatHistoryTimestamp(item.createdAt);
      const timePart = timeText ? `<span class="device-item-sep">|</span><span class="device-item-activity">${esc(timeText)}</span>` : '';
      const iconHtml = (typeof global.lucideIcon === 'function')
        ? global.lucideIcon(meta.icon, 'class="device-item-icon feedback-history-icon" width="14" height="14"')
        : `<i data-lucide="${esc(meta.icon)}" class="device-item-icon feedback-history-icon" width="14" height="14"></i>`;
      const delIconHtml = (typeof global.lucideIcon === 'function')
        ? global.lucideIcon('trash-2', 'width="13" height="13"')
        : '<i data-lucide="trash-2" width="13" height="13"></i>';
      return `<li class="device-item feedback-history-item">
        <div class="device-item-content">
          <div class="device-item-row-primary">
            <span class="device-item-basename">${esc(refText)}</span>
            <span class="device-item-sep">|</span>
            <span class="feedback-history-type">${iconHtml}<span class="device-item-browser">${esc(meta.label)}</span></span>
            ${timePart}
          </div>
          <div class="feedback-history-message">${esc(item.message)}</div>
        </div>
        <div class="device-item-actions">
          <button type="button" class="btn-action-sm btn-action-delete" data-action="delete-feedback-history" data-index="${idx}" aria-label="기록 삭제">${delIconHtml}</button>
        </div>
      </li>`;
    }).join('');

    if (typeof global.refreshLucideIcons === 'function') {
      global.refreshLucideIcons(listEl);
    } else if (global.lucide && typeof global.lucide.createIcons === 'function') {
      try { global.lucide.createIcons({ root: listEl }); } catch (_) {}
    }
  }

  async function loadFeedbackDiagnostics() {
    try {
      const res = await fetch('/api/system/feedback-diagnostics', { cache: 'no-store' });
      if (res.ok) {
        feedbackDiagCache = await res.json();
      }
    } catch (_) {
      // Fallback to client-known version/channel metadata
    }
    updateFeedbackDiagnosticsPreview();
  }

  function setFeedbackStatus(msg, isError = false) {
    const el = $('feedbackSubmitStatus');
    if (!el) return;
    if (!msg) {
      el.textContent = '';
      el.hidden = true;
      el.classList.remove('is-error');
      return;
    }
    el.textContent = msg;
    el.classList.toggle('is-error', Boolean(isError));
    el.hidden = false;
  }

  function initFeedbackFormOnce() {
    if (feedbackBound) return;
    feedbackBound = true;

    const copyEmailBtn = $('btnCopyCreditsEmail');
    if (copyEmailBtn) {
      copyEmailBtn.addEventListener('click', async () => {
        const email = copyEmailBtn.dataset.email || 'dana@paperdana.com';
        try {
          if (navigator.clipboard && navigator.clipboard.writeText) {
            await navigator.clipboard.writeText(email);
          } else {
            const ta = document.createElement('textarea');
            ta.value = email;
            ta.setAttribute('readonly', '');
            ta.style.position = 'fixed';
            ta.style.opacity = '0';
            document.body.appendChild(ta);
            ta.select();
            document.execCommand('copy');
            document.body.removeChild(ta);
          }
          if (typeof global.showToast === 'function') {
            global.showToast(`이메일 주소가 복사되었습니다: ${email}`, 'success');
          }
        } catch (_) {
          if (typeof global.showToast === 'function') {
            global.showToast('클립보드 복사에 실패했습니다.', 'error');
          }
        }
      });
    }

    const seg = $('feedbackCategorySegment');
    if (seg) {
      seg.addEventListener('click', (e) => {
        const btn = e.target.closest('.btn-segment[data-category]');
        if (!btn) return;
        feedbackCategory = btn.dataset.category || 'bug';
        seg.querySelectorAll('.btn-segment').forEach(b => {
          const active = b === btn;
          b.classList.toggle('active', active);
          b.setAttribute('aria-pressed', active ? 'true' : 'false');
        });
      });
    }

    const logChk = $('feedbackIncludeLogCheckbox');
    if (logChk) {
      logChk.addEventListener('change', updateFeedbackDiagnosticsPreview);
    }

    const emailEl = $('feedbackEmailInput');
    if (emailEl) {
      emailEl.addEventListener('blur', () => validateFeedbackEmailInput(true));
      emailEl.addEventListener('input', () => {
        if (validateFeedbackEmailInput(false)) {
          validateFeedbackEmailInput(true);
        }
      });
    }

    const copyBtn = $('btnCopyFeedbackDiagnostics');
    if (copyBtn) {
      copyBtn.addEventListener('click', async () => {
        const includeLog = Boolean(logChk && logChk.checked && hasAnyErrorLogSupport(feedbackDiagCache));
        const text = formatDiagnosticsSummary(feedbackDiagCache, includeLog);
        let copied = false;
        try {
          if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
            await navigator.clipboard.writeText(text);
            copied = true;
          }
        } catch (_) {
          copied = false;
        }
        if (!copied) {
          const ta = document.createElement('textarea');
          ta.value = text;
          ta.setAttribute('readonly', '');
          ta.style.position = 'fixed';
          ta.style.opacity = '0';
          document.body.appendChild(ta);
          ta.select();
          try { copied = document.execCommand('copy'); } catch (_) { copied = false; }
          document.body.removeChild(ta);
        }
        if (typeof global.showToast === 'function') {
          global.showToast(copied ? '진단 정보를 복사했습니다.' : '클립보드 복사에 실패했습니다.', copied ? 'success' : 'error');
        }
      });
    }

    const historyListEl = $('feedbackHistoryList');
    if (historyListEl) {
      historyListEl.addEventListener('click', (e) => {
        const delBtn = e.target.closest('[data-action="delete-feedback-history"]');
        if (!delBtn) return;
        const idx = Number.parseInt(delBtn.dataset.index || '-1', 10);
        if (idx >= 0) deleteFeedbackHistoryEntry(idx);
      });
    }

    const submitBtn = $('btnSubmitFeedback');
    if (submitBtn) {
      submitBtn.addEventListener('click', async () => {
        const msgEl = $('feedbackMessageInput');
        const emailEl = $('feedbackEmailInput');
        const message = msgEl ? msgEl.value.trim() : '';
        const contactEmail = emailEl ? emailEl.value.trim() : '';
        if (message.length < 2) {
          setFeedbackStatus('내용을 2자 이상 입력해 주세요.', true);
          if (msgEl) msgEl.focus();
          return;
        }
        if (!validateFeedbackEmailInput(true)) {
          setFeedbackStatus('회신 이메일 형식이 올바르지 않습니다.', true);
          if (emailEl) emailEl.focus();
          return;
        }

        const originalHtml = submitBtn.innerHTML;
        submitBtn.disabled = true;
        submitBtn.textContent = '전송 중...';
        setFeedbackStatus('');

        try {
          const includeLog = Boolean(logChk && logChk.checked && hasAnyErrorLogSupport(feedbackDiagCache));
          const clientLogExcerpt = includeLog ? getClientErrorLogExcerpt() : '';
          const res = await fetch('/api/system/feedback', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              category: feedbackCategory,
              message,
              contact_email: contactEmail,
              include_log: includeLog,
              is_webview: Boolean(window.__PAPERDANA_DESKTOP_SHELL__),
              client_log_excerpt: clientLogExcerpt,
            }),
          });
          const data = await res.json().catch(() => ({}));
          if (!res.ok || !data.success) {
            const errMsg = data.detail || '전송에 실패했습니다. 진단 정보를 복사해 이메일로 보내주세요.';
            setFeedbackStatus(errMsg, true);
            if (typeof global.showToast === 'function') global.showToast(errMsg, 'error');
            return;
          }
          if (msgEl) msgEl.value = '';
          saveFeedbackHistoryEntry({
            id: data.id || null,
            category: feedbackCategory,
            message,
            createdAt: new Date().toISOString(),
          });
          renderFeedbackHistory();
          const refLabel = data.id ? `(접수번호 #${data.id})` : '';
          const okMsg = `문의 내용${refLabel}이 전송되었습니다.`;
          setFeedbackStatus(okMsg, false);
          if (typeof global.showToast === 'function') global.showToast(okMsg, 'success');
        } catch (_) {
          const netMsg = '네트워크 오류로 전송하지 못했습니다. 진단 정보를 복사해 이메일로 보내주세요.';
          setFeedbackStatus(netMsg, true);
          if (typeof global.showToast === 'function') global.showToast(netMsg, 'error');
        } finally {
          submitBtn.disabled = false;
          submitBtn.innerHTML = originalHtml;
          if (typeof global.refreshLucideIcons === 'function') {
            global.refreshLucideIcons(submitBtn);
          } else if (global.lucide && typeof global.lucide.createIcons === 'function') {
            try { global.lucide.createIcons({ root: submitBtn }); } catch (_) {}
          }
        }
      });
    }
  }

  function switchHelpTab(tabOrPanelId, replaceHistory = true) {
    bindTabsOnce();
    const targetPanelId = HELP_TABS[tabOrPanelId] ? HELP_TABS[tabOrPanelId] : getTabIdFromSub(getSubFromTabId(tabOrPanelId));
    const nav = $('helpTabNav');
    if (nav) {
      nav.querySelectorAll('.btn-settings-tab[data-help-tab]').forEach(b => {
        b.classList.toggle('active', b.dataset.helpTab === targetPanelId);
      });
    }

    document.querySelectorAll('#helpView .settings-tab-panel').forEach(panel => {
      panel.classList.toggle('active', panel.id === targetPanelId);
    });

    pinnedSectionId = null;
    const vp = scrollViewport();
    if (vp) vp.scrollTop = 0;

    if (targetPanelId === 'panelHelpShortcuts') {
      updateCitationShortcutsUI();
      initCitationShortcutsSwapListeners();
    }
    if (targetPanelId === 'panelHelpCredits') {
      initFeedbackFormOnce();
      renderFeedbackHistory();
      loadFeedbackDiagnostics();
    }

    if (replaceHistory) {
      const sub = getSubFromTabId(targetPanelId);
      const targetHash = `#help/${sub}`;
      if (window.location.hash !== targetHash) {
        const baseState = { view: 'help', tab: targetPanelId };
        const tagged = (typeof PaperdanaCore !== 'undefined' && typeof PaperdanaCore.tagHistoryState === 'function')
          ? PaperdanaCore.tagHistoryState(baseState)
          : baseState;
        history.replaceState(tagged, '', targetHash);
      }
    }

    if (typeof state !== 'undefined' && state.currentView === 'help') {
      renderInspector();
    }
  }

  function openHelpView(initialTab = null, pushHistory = true) {
    if (global.WorkspaceTabs && typeof global.WorkspaceTabs.activateSingletonTabIfOpen === 'function') {
      const sub = (typeof initialTab === 'string' && initialTab)
        ? (HELP_TABS[initialTab] ? initialTab : getSubFromTabId(initialTab))
        : null;
      if (global.WorkspaceTabs.activateSingletonTabIfOpen('help', { helpTab: sub })) return;
    }
    bindTabsOnce();
    updateCitationShortcutsUI();
    initCitationShortcutsSwapListeners();

    let tabToOpen = initialTab;
    if (!tabToOpen) {
      const hash = window.location.hash || '';
      if (hash.startsWith('#help/')) {
        tabToOpen = getTabIdFromSub(hash.replace('#help/', '').trim());
      } else {
        tabToOpen = 'panelHelpGeneral';
      }
    } else if (HELP_TABS[tabToOpen]) {
      tabToOpen = HELP_TABS[tabToOpen];
    }

    const performOpen = () => {
      if (typeof global.enterManagementView === 'function') {
        global.enterManagementView('help', {
          targetHash: `#help/${getSubFromTabId(tabToOpen)}`,
          pushHistory,
        });
      } else if (typeof global.switchView === 'function') {
        global.switchView('help', pushHistory);
      }
      switchHelpTab(tabToOpen, false);
      const viewEl = $('helpView');
      if (viewEl && global.lucide && typeof global.lucide.createIcons === 'function') {
        try { global.lucide.createIcons({ root: viewEl }); } catch (_) {}
      }
    };

    if (typeof state !== 'undefined' && state.currentView === 'settings' && typeof global.confirmLeaveSettingsIfDirty === 'function') {
      global.confirmLeaveSettingsIfDirty(() => {
        if (typeof global.rollbackThemePreview === 'function') global.rollbackThemePreview();
        performOpen();
      });
      return;
    }
    performOpen();
  }

  function handleExitHelpView() {
    if (typeof global.exitManagementView === 'function') {
      global.exitManagementView();
    } else if (typeof global.switchView === 'function') {
      global.switchView('library', true);
    }
  }

  function openHelpFeedbackSection(opts) {
    const o = (opts && typeof opts === 'object') ? opts : {};
    openHelpView('credits');
    if (activePanel()?.id !== 'panelHelpCredits') {
      switchHelpTab('panelHelpCredits', true);
    }
    const sec = $('helpSectionFeedback');
    const header = $('helpFeedbackHeader');
    if (sec) sec.classList.add('is-expanded');
    if (header) header.setAttribute('aria-expanded', 'true');
    if (o.category) {
      const seg = $('feedbackCategorySegment');
      const targetBtn = seg ? seg.querySelector(`.btn-segment[data-category="${o.category}"]`) : null;
      if (targetBtn) targetBtn.click();
    }
    if (o.includeLog) {
      const logChk = $('feedbackIncludeLogCheckbox');
      if (logChk) logChk.checked = true;
    }
    loadFeedbackDiagnostics();
    requestAnimationFrame(() => {
      const vp = scrollViewport();
      if (sec && vp) {
        const vpTop = vp.getBoundingClientRect().top;
        const bar = $('helpTopBar');
        const barBottom = bar ? Math.max(0, bar.getBoundingClientRect().bottom - vpTop) : 0;
        const top = vp.scrollTop + sec.getBoundingClientRect().top - vpTop - (barBottom + 24);
        vp.scrollTo({ top: Math.max(0, top), behavior: 'smooth' });
      } else if (sec && typeof sec.scrollIntoView === 'function') {
        sec.scrollIntoView({ block: 'start', behavior: 'smooth' });
      }
      const msgEl = $('feedbackMessageInput');
      if (msgEl) msgEl.focus();
    });
  }

  global.HelpView = {
    open: openHelpView,
    openFeedback: openHelpFeedbackSection,
    switchTab: switchHelpTab,
    exit: handleExitHelpView,
    renderInspector,
    onLeave: () => { pinnedSectionId = null; },
    getSubFromTabId,
    getTabIdFromSub,
    updateCitationShortcutsUI,
  };

  global.openHelpView = openHelpView;
  global.openHelpFeedbackSection = openHelpFeedbackSection;
  global.switchHelpTab = switchHelpTab;
  global.handleExitHelpView = handleExitHelpView;
  global.updateCitationShortcutsUI = updateCitationShortcutsUI;
})(window);
