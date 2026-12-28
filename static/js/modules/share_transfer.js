/* Paperdana Share · Export · Reimport · LAN QR Transfer Controller */
(function (global) {
  'use strict';

  const pendingNativeCalls = new Map();
  let nativeListenerBound = false;
  let currentReimportBatch = null;
  let currentQrSession = null;
  let currentP2PSession = null;
  let currentQrUrl = '';
  let lastQrTransferTarget = null;
  let qrLanExpiresAtMs = 0;
  let qrPollTimer = null;
  let qrCountdownTimer = null;
  let qrProgressHideTimer = null;

  function isDesktopNativeShareAvailable() {
    const shell = global.__PAPERDANA_DESKTOP_SHELL__;
    return Boolean(
      shell &&
      shell.nativeShareBridge &&
      !shell.isRemote &&
      global.chrome &&
      global.chrome.webview &&
      typeof global.chrome.webview.postMessage === 'function'
    );
  }

  function isMacDesktopShell() {
    const shell = global.__PAPERDANA_DESKTOP_SHELL__;
    return Boolean(isDesktopNativeShareAvailable() && shell && shell.platform === 'darwin');
  }

  function supportsWebFileShare() {
    return Boolean(
      typeof navigator !== 'undefined' &&
      typeof navigator.share === 'function' &&
      typeof navigator.canShare === 'function'
    );
  }

  function ensureNativeBridgeListener() {
    if (nativeListenerBound) return;
    if (!global.chrome || !global.chrome.webview || typeof global.chrome.webview.addEventListener !== 'function') {
      return;
    }
    nativeListenerBound = true;
    global.chrome.webview.addEventListener('message', (ev) => {
      const data = ev && ev.data;
      if (!data || typeof data !== 'object') return;
      if (data.type === 'paperdana:native_share_result') {
        const reqId = String(data.id || '');
        const entry = pendingNativeCalls.get(reqId);
        if (entry) {
          clearTimeout(entry.timer);
          pendingNativeCalls.delete(reqId);
          entry.resolve(data);
        }
      }
    });
  }

  function invokeNativeShell(type, payload, timeoutMs) {
    ensureNativeBridgeListener();
    if (!isDesktopNativeShareAvailable()) {
      return Promise.resolve({ ok: false, error: 'bridge_unavailable' });
    }
    const id = `ns_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        pendingNativeCalls.delete(id);
        resolve({ ok: false, error: 'timeout' });
      }, timeoutMs || 30000);
      pendingNativeCalls.set(id, { resolve, timer });
      try {
        global.chrome.webview.postMessage(Object.assign({ type, id }, payload || {}));
      } catch (_) {
        clearTimeout(timer);
        pendingNativeCalls.delete(id);
        resolve({ ok: false, error: 'post_failed' });
      }
    });
  }

  function notify(msg, kind, duration) {
    if (typeof global.showToast === 'function') {
      global.showToast(msg, kind || 'info', duration);
    }
  }

  function formatBytes(bytes) {
    const n = Number(bytes || 0);
    if (!Number.isFinite(n) || n <= 0) return '0 KB';
    if (n < 1024 * 1024) return `${Math.max(1, Math.round(n / 1024))} KB`;
    return `${(n / (1024 * 1024)).toFixed(1)} MB`;
  }

  async function refreshMainViews(changedPaperIds) {
    if (typeof global.loadPapers === 'function') await global.loadPapers();
    if (typeof global.loadCollections === 'function') await global.loadCollections();
    if (typeof global.loadStats === 'function') await global.loadStats();

    const idList = Array.isArray(changedPaperIds)
      ? changedPaperIds.map((x) => Number(x)).filter((n) => Number.isFinite(n) && n > 0)
      : [];
    if (idList.length > 0 && typeof global.invalidatePdfReaderCache === 'function') {
      global.invalidatePdfReaderCache(idList);
    }
    if (
      idList.length > 0
      && global.state
      && global.state.currentView === 'detail'
      && idList.includes(Number(global.state.activeDetailPaperId))
      && typeof global.openPaperDetail === 'function'
    ) {
      const fresh = Array.isArray(global.state.papers)
        ? global.state.papers.find((p) => Number(p.id) === Number(global.state.activeDetailPaperId))
        : null;
      if (fresh) {
        global.openPaperDetail(fresh);
      }
    }
  }

  async function prepareSharePaths(target, action) {
    const body = {
      action: action || 'copy',
      include_sub: target.includeSub !== false,
    };
    if (target.collectionId) {
      body.collection_id = Number(target.collectionId);
    } else if (Array.isArray(target.paperIds) && target.paperIds.length > 0) {
      body.paper_ids = target.paperIds.map((x) => Number(x));
    }
    const res = await fetch('/api/share/prepare', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(data.detail || '공유 파일 준비에 실패했습니다.');
    }
    return data;
  }

  async function copyFiles(target) {
    if (!isDesktopNativeShareAvailable()) {
      notify('파일 복사는 PC 데스크톱 앱에서 사용할 수 있습니다.', 'warning');
      return;
    }
    try {
      const staged = await prepareSharePaths(target, 'copy');
      const res = await invokeNativeShell('paperdana:copy_files', { paths: staged.paths }, 15000);
      if (res && res.ok) {
        notify(`PDF ${staged.count}편을 클립보드에 복사했습니다. (Ctrl+V로 첨부)`, 'success');
      } else {
        notify('클립보드 파일 복사에 실패했습니다.', 'error');
      }
    } catch (err) {
      notify((err && err.message) || '파일 복사에 실패했습니다.', 'error');
    }
  }

  async function revealFiles(target) {
    if (!isDesktopNativeShareAvailable()) {
      notify('폴더에서 보기는 PC 데스크톱 앱에서 사용할 수 있습니다.', 'warning');
      return;
    }
    try {
      const staged = await prepareSharePaths(target, 'reveal');
      const res = await invokeNativeShell('paperdana:reveal_files', { paths: staged.paths }, 10000);
      if (!res || !res.ok) {
        notify('파일 폴더를 열지 못했습니다.', 'error');
      }
    } catch (err) {
      notify((err && err.message) || '파일 폴더를 열지 못했습니다.', 'error');
    }
  }

  async function composeEmail(target) {
    if (!isMacDesktopShell()) {
      notify('이메일 첨부는 macOS 데스크톱 앱에서 사용할 수 있습니다.', 'warning');
      return;
    }
    try {
      const staged = await prepareSharePaths(target, 'email');
      if (staged.exceeds_email_limit) {
        notify(`파일 용량(${formatBytes(staged.total_bytes)})이 25MB를 초과해 메일 첨부가 제한될 수 있습니다.`, 'warning', 4500);
      }
      const res = await invokeNativeShell('paperdana:compose_email', {
        paths: staged.paths,
        subject: staged.bundle_label || 'Paperdana 논문 공유',
      }, 60000);
      if (!res || !res.ok) {
        notify('기본 메일 앱을 열 수 없습니다.', 'warning');
      }
    } catch (err) {
      notify((err && err.message) || '이메일 첨부 준비에 실패했습니다.', 'error');
    }
  }

  async function nativeShare(target) {
    if (isMacDesktopShell()) {
      try {
        const staged = await prepareSharePaths(target, 'share');
        const res = await invokeNativeShell('paperdana:native_share', {
          paths: staged.paths,
          title: staged.bundle_label || 'Paperdana 논문 공유',
        }, 30000);
        if (!res || !res.ok) {
          notify('시스템 공유 메뉴를 열지 못했습니다.', 'warning');
        }
      } catch (err) {
        notify((err && err.message) || '공유 준비에 실패했습니다.', 'error');
      }
      return;
    }

    if (supportsWebFileShare() && Array.isArray(target.paperIds) && target.paperIds.length === 1) {
      const pid = target.paperIds[0];
      try {
        const dlUrl = (global.PaperdanaCore && typeof global.PaperdanaCore.withLibParam === 'function')
          ? global.PaperdanaCore.withLibParam(`/api/papers/${pid}/download`)
          : `/api/papers/${pid}/download`;
        const resp = await fetch(dlUrl);
        if (!resp.ok) throw new Error('PDF를 불러오지 못했습니다.');
        const blob = await resp.blob();
        const paper = (global.state && Array.isArray(global.state.papers))
          ? global.state.papers.find((p) => p.id === pid)
          : null;
        const fname = (paper && paper.filename) || `paper_${pid}.pdf`;
        const file = new File([blob], fname, { type: 'application/pdf' });
        if (navigator.canShare({ files: [file] })) {
          await navigator.share({ title: (paper && paper.title) || fname, files: [file] });
          return;
        }
      } catch (err) {
        if (err && err.name === 'AbortError') return;
      }
    }

    notify('이 환경에서는 시스템 공유를 지원하지 않아 PDF 저장 또는 QR 전송을 이용해 주세요.', 'info');
  }

  // ============================================================================
  // 3-Tier Reimport Review Modal + Upload Integration + 1-Gen Undo
  // ============================================================================

  function showUndoReplaceToast(replacedPapers, summaryMessage) {
    if (!Array.isArray(replacedPapers) || replacedPapers.length !== 1 || !replacedPapers[0].backup_created) {
      notify(summaryMessage, 'success');
      return;
    }
    const pid = replacedPapers[0].paper_id;
    const container = document.getElementById('toastContainer');
    if (!container) {
      notify(summaryMessage, 'success');
      return;
    }
    const toast = document.createElement('div');
    toast.className = 'toast toast-success reimport-undo-toast';
    const textSpan = document.createElement('span');
    textSpan.textContent = summaryMessage;
    const undoBtn = document.createElement('button');
    undoBtn.type = 'button';
    undoBtn.className = 'reimport-undo-btn';
    undoBtn.textContent = '되돌리기';
    undoBtn.addEventListener('click', async () => {
      undoBtn.disabled = true;
      try {
        const res = await fetch(`/api/papers/${pid}/restore-replaced`, { method: 'POST' });
        const d = await res.json().catch(() => ({}));
        if (res.ok) {
          toast.remove();
          notify(d.message || '직전 원본 PDF로 되돌렸습니다.', 'info');
          await refreshMainViews([pid]);
        } else {
          notify(d.detail || '되돌리기에 실패했습니다.', 'error');
        }
      } catch (_) {
        notify('되돌리기 중 오류가 발생했습니다.', 'error');
      }
    });
    toast.appendChild(textSpan);
    toast.appendChild(undoBtn);
    container.appendChild(toast);
    setTimeout(() => {
      toast.classList.add('fade-out');
      setTimeout(() => toast.remove(), 260);
    }, 9000);
  }

  function matchTierBadgeLabel(item) {
    if (item.conflict) return { text: '양쪽 수정 충돌', cls: 'is-conflict' };
    if (item.match_tier === 'uid') return { text: 'ID 일치', cls: 'is-exact' };
    if (item.match_tier === 'fingerprint') return { text: '본문 일치', cls: 'is-high' };
    if (item.match_tier === 'scan_candidate') return { text: '후보 확인', cls: 'is-candidate' };
    if (item.match_tier === 'identical') return { text: '동일 파일', cls: 'is-muted' };
    return { text: '신규 논문', cls: 'is-new' };
  }

  function closeReimportReviewModal(cancelServerBatch) {
    const modal = document.getElementById('reimportReviewModal');
    if (modal) {
      modal.classList.remove('active');
      modal.hidden = true;
    }
    const batch = currentReimportBatch;
    currentReimportBatch = null;
    if (cancelServerBatch && batch && batch.batch_id) {
      fetch(`/api/reimport/${encodeURIComponent(batch.batch_id)}`, { method: 'DELETE' }).catch(() => {});
    }
  }

  function openReimportReviewModal(analysisData) {
    const modal = document.getElementById('reimportReviewModal');
    const summaryEl = document.getElementById('reimportSummaryStrip');
    const listEl = document.getElementById('reimportReviewList');
    if (!modal || !listEl) return;

    currentReimportBatch = analysisData;
    const items = Array.isArray(analysisData.items) ? analysisData.items : [];
    const sum = analysisData.summary || {};

    if (summaryEl) {
      const chips = [];
      if (sum.replace) chips.push(`<span class="reimport-sum-chip">교체 ${sum.replace}편</span>`);
      if (sum.conflict) chips.push(`<span class="reimport-sum-chip is-warn">충돌 ${sum.conflict}편</span>`);
      if (sum.candidate) chips.push(`<span class="reimport-sum-chip is-warn">후보 ${sum.candidate}편</span>`);
      if (sum.new) chips.push(`<span class="reimport-sum-chip">신규 ${sum.new}편</span>`);
      if (sum.unchanged) chips.push(`<span class="reimport-sum-chip is-muted">동일 ${sum.unchanged}편</span>`);
      summaryEl.innerHTML = chips.join('');
    }

    listEl.innerHTML = '';
    items.forEach((item) => {
      const row = document.createElement('div');
      row.className = 'reimport-item-row';
      row.dataset.itemId = item.item_id;

      const badge = matchTierBadgeLabel(item);
      const info = document.createElement('div');
      info.className = 'reimport-item-info';

      const topLine = document.createElement('div');
      topLine.className = 'reimport-item-top';

      const bSpan = document.createElement('span');
      bSpan.className = `reimport-tier-badge ${badge.cls}`;
      bSpan.textContent = badge.text;
      topLine.appendChild(bSpan);

      if (item.has_pdf_annotations) {
        const aSpan = document.createElement('span');
        aSpan.className = 'reimport-annot-badge';
        aSpan.textContent = '주석 감지';
        topLine.appendChild(aSpan);
      }

      const fileNameSpan = document.createElement('span');
      fileNameSpan.className = 'reimport-incoming-name';
      fileNameSpan.textContent = `${item.original_filename} (${formatBytes(item.file_size)})`;
      topLine.appendChild(fileNameSpan);

      info.appendChild(topLine);

      const targetLine = document.createElement('div');
      targetLine.className = 'reimport-target-line';
      if (item.matched_paper) {
        const mp = item.matched_paper;
        const metaParts = [mp.title || mp.filename];
        if (mp.authors) metaParts.push(mp.authors);
        if (mp.year) metaParts.push(mp.year);
        targetLine.textContent = `대상 논문: ${metaParts.join(' · ')}`;
      } else {
        targetLine.textContent = '일치하는 기존 논문 없음';
      }
      info.appendChild(targetLine);

      const ctrl = document.createElement('div');
      ctrl.className = 'reimport-item-control';

      const sel = document.createElement('select');
      sel.className = 'settings-select reimport-action-select';
      sel.setAttribute('aria-label', '재반입 처리 방식');
      sel.dataset.itemId = item.item_id;

      if (item.match_tier === 'identical') {
        const opt = document.createElement('option');
        opt.value = 'skip';
        opt.textContent = '건너뛰기 (동일)';
        sel.appendChild(opt);
        sel.disabled = true;
      } else if (item.matched_paper) {
        const options = [
          { value: 'replace', label: 'PDF 교체' },
          { value: 'attach_copy', label: '첨부파일로 보관' },
          { value: 'import_new', label: '새 논문으로 등록' },
          { value: 'skip', label: '건너뛰기' },
        ];
        options.forEach((o) => {
          const opt = document.createElement('option');
          opt.value = o.value;
          opt.textContent = o.label;
          if (o.value === item.default_action) opt.selected = true;
          sel.appendChild(opt);
        });
      } else {
        const options = [
          { value: 'import_new', label: '새 논문으로 등록' },
          { value: 'skip', label: '건너뛰기' },
        ];
        options.forEach((o) => {
          const opt = document.createElement('option');
          opt.value = o.value;
          opt.textContent = o.label;
          if (o.value === item.default_action) opt.selected = true;
          sel.appendChild(opt);
        });
      }

      ctrl.appendChild(sel);
      row.appendChild(info);
      row.appendChild(ctrl);
      listEl.appendChild(row);
    });

    modal.hidden = false;
    modal.classList.add('active');
    if (typeof global.lucide !== 'undefined' && typeof global.lucide.createIcons === 'function') {
      global.lucide.createIcons();
    }
  }

  async function commitCurrentReimportModal() {
    if (!currentReimportBatch || !currentReimportBatch.batch_id) return;
    const applyBtn = document.getElementById('btnApplyReimportReview');
    const selects = document.querySelectorAll('#reimportReviewList .reimport-action-select');
    const itemsById = new Map((currentReimportBatch.items || []).map((it) => [it.item_id, it]));
    const decisions = [];
    selects.forEach((sel) => {
      const iid = sel.dataset.itemId;
      const it = itemsById.get(iid);
      decisions.push({
        item_id: iid,
        action: sel.value,
        target_paper_id: it && it.matched_paper ? it.matched_paper.id : null,
      });
    });

    if (applyBtn) applyBtn.disabled = true;
    try {
      const res = await fetch('/api/reimport/commit', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          batch_id: currentReimportBatch.batch_id,
          decisions,
          collection_id: currentReimportBatch.collection_id || null,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        notify(data.detail || '반영에 실패했습니다.', 'error');
        return;
      }
      closeReimportReviewModal(false);
      showUndoReplaceToast(data.replaced_papers || [], data.message || '반영했습니다.');
      const changedIds = [
        ...(data.replaced_papers || []).map((r) => Number(r && r.paper_id)),
        ...(decisions || [])
          .filter((d) => d.action === 'replace' || d.action === 'attach')
          .map((d) => Number(d.target_paper_id)),
      ].filter((n) => Number.isFinite(n) && n > 0);
      await refreshMainViews(changedIds);
    } catch (_) {
      notify('재반입 처리 중 오류가 발생했습니다.', 'error');
    } finally {
      if (applyBtn) applyBtn.disabled = false;
    }
  }

  async function analyzeAndHandleUpload(pdfFiles, activeColId) {
    const fd = new FormData();
    pdfFiles.forEach((f) => fd.append('files', f));
    if (activeColId) fd.append('collection_id', String(activeColId));

    const res = await fetch('/api/reimport/analyze', {
      method: 'POST',
      body: fd,
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(data.detail || 'PDF 분석에 실패했습니다.');
    }

    if (data.has_reimport_candidates) {
      openReimportReviewModal(data);
      return { openedModal: true, data };
    }

    const decisions = (data.items || []).map((it) => ({
      item_id: it.item_id,
      action: it.default_action,
      target_paper_id: it.matched_paper ? it.matched_paper.id : null,
    }));
    const commitRes = await fetch('/api/reimport/commit', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        batch_id: data.batch_id,
        decisions,
        collection_id: activeColId || null,
      }),
    });
    const commitData = await commitRes.json().catch(() => ({}));
    if (!commitRes.ok) {
      throw new Error(commitData.detail || 'PDF 등록에 실패했습니다.');
    }
    return { openedModal: false, commitData };
  }

  // ============================================================================
  // HTTPS WebRTC P2P & Offline LAN QR Transfer Modal
  // ============================================================================

  function stopQrTimers() {
    if (qrPollTimer) {
      clearInterval(qrPollTimer);
      qrPollTimer = null;
    }
    if (qrCountdownTimer) {
      clearInterval(qrCountdownTimer);
      qrCountdownTimer = null;
    }
    if (qrProgressHideTimer) {
      clearTimeout(qrProgressHideTimer);
      qrProgressHideTimer = null;
    }
  }

  function formatQrCountdown(remSec) {
    const sec = Math.max(0, Math.ceil(Number(remSec) || 0));
    const m = Math.floor(sec / 60);
    const s = sec % 60;
    return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')} 남음`;
  }

  function setQrExpiredUI(expired, message) {
    const wrap = document.getElementById('qrTransferCanvasWrap');
    const refreshBtn = document.getElementById('btnRefreshQrTransfer');
    const copyBtn = document.getElementById('btnCopyQrTransferUrl');
    if (wrap) wrap.classList.toggle('is-expired', Boolean(expired));
    if (refreshBtn) refreshBtn.hidden = !expired;
    if (copyBtn) copyBtn.disabled = Boolean(expired);
    if (expired) {
      currentQrUrl = '';
      stopQrTimers();
      setQrStatusUI('error', message || '만료됨');
    }
  }

  function setQrStatusUI(stateKind, text) {
    const line = document.getElementById('qrTransferStatusLine');
    const txt = document.getElementById('qrTransferMetaText');
    if (line) {
      line.classList.remove('is-waiting', 'is-connecting', 'is-connected', 'is-error');
      line.classList.add(`is-${stateKind || 'waiting'}`);
    }
    if (txt && typeof text === 'string') txt.textContent = text;
  }

  function setQrProgressUI(info) {
    const wrap = document.getElementById('qrTransferProgressWrap');
    const label = document.getElementById('qrTransferProgressLabel');
    const pctEl = document.getElementById('qrTransferProgressPct');
    const fill = document.getElementById('qrTransferProgressFill');
    if (!wrap) return;
    if (qrProgressHideTimer) {
      clearTimeout(qrProgressHideTimer);
      qrProgressHideTimer = null;
    }
    if (!info) {
      wrap.hidden = true;
      return;
    }
    wrap.hidden = false;
    if (label) {
      label.textContent = info.filename || 'PDF';
    }
    if (pctEl) pctEl.textContent = `${info.percent}%`;
    if (fill) {
      fill.style.width = `${Math.max(0, Math.min(100, info.percent))}%`;
      fill.classList.toggle('is-done', info.percent >= 100);
    }
    if (info.percent >= 100) {
      qrProgressHideTimer = setTimeout(() => {
        wrap.hidden = true;
      }, 1800);
    }
  }

  function closeQrTransferModal(revokeServerSession) {
    stopQrTimers();
    const modal = document.getElementById('qrTransferModal');
    if (modal) {
      modal.classList.remove('active');
      modal.hidden = true;
    }
    if (currentP2PSession) {
      try { currentP2PSession.close(); } catch (_) {}
      currentP2PSession = null;
    }
    const sess = currentQrSession;
    currentQrSession = null;
    if (revokeServerSession && sess && sess.token) {
      fetch(`/api/transfer/sessions/${encodeURIComponent(sess.token)}`, { method: 'DELETE' }).catch(() => {});
    }
  }

  async function pollQrSessionStatus() {
    if (!currentQrSession || !currentQrSession.token) return;
    try {
      const res = await fetch(`/api/transfer/sessions/${encodeURIComponent(currentQrSession.token)}/status`);
      if (!res.ok) {
        setQrExpiredUI(true);
        return;
      }
      const st = await res.json();
      const remSec = Math.max(0, Number(st.remaining_sec) || 0);
      if (remSec <= 0) {
        setQrExpiredUI(true);
        return;
      }
      qrLanExpiresAtMs = Date.now() + remSec * 1000;
      const recvWrap = document.getElementById('qrTransferReceivedWrap');
      const recvText = document.getElementById('qrTransferReceivedText');
      const pullBtn = document.getElementById('btnPullQrUploads');
      if (st.uploaded_count > 0) {
        if (recvWrap) recvWrap.hidden = false;
        if (recvText) recvText.textContent = `수신된 PDF ${st.uploaded_count}편`;
        if (pullBtn) pullBtn.disabled = false;
      } else {
        if (recvWrap) recvWrap.hidden = true;
      }
    } catch (_) {
      // ignore transient poll error
    }
  }

  async function openLanFallbackQrTransfer(target) {
    const modal = document.getElementById('qrTransferModal');
    if (!modal) return;

    lastQrTransferTarget = { ...(target || {}), mode: 'send' };

    const body = {
      include_sub: target.includeSub !== false,
      allow_upload: true,
    };
    if (target.collectionId) {
      body.collection_id = Number(target.collectionId);
    } else if (Array.isArray(target.paperIds) && target.paperIds.length > 0) {
      body.paper_ids = target.paperIds.map((x) => Number(x));
    }

    const res = await fetch('/api/transfer/sessions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      notify(data.detail || 'QR 전송 세션을 생성하지 못했습니다.', 'error');
      return;
    }

    currentQrSession = data;
    currentQrUrl = data.url || '';
    const titleEl = document.getElementById('qrTransferTitleText');
    const targetEl = document.getElementById('qrTransferTargetName');
    const lanWarn = document.getElementById('qrTransferLanWarn');
    const recvWrap = document.getElementById('qrTransferReceivedWrap');
    const canvas = document.getElementById('qrTransferCanvas');

    if (titleEl) titleEl.textContent = 'QR로 전송';
    if (targetEl) {
      const cnt = Number(data.file_count || 0);
      const lbl = String(data.bundle_label || '').trim();
      targetEl.textContent = cnt > 1 ? `${lbl || '선택한 논문'} (${cnt}편)` : lbl;
      targetEl.hidden = !targetEl.textContent;
    }
    if (lanWarn) lanWarn.hidden = Boolean(data.lan_enabled);
    if (recvWrap) recvWrap.hidden = true;
    const ttlSec = Math.max(1, Number(data.ttl_sec) || 900);
    qrLanExpiresAtMs = Date.now() + ttlSec * 1000;
    setQrExpiredUI(false);
    setQrStatusUI('waiting', formatQrCountdown(ttlSec));
    setQrProgressUI(null);

    if (canvas && global.PaperdanaQr && typeof global.PaperdanaQr.renderToCanvas === 'function') {
      global.PaperdanaQr.renderToCanvas(canvas, data.url, { size: 204 });
    }

    modal.hidden = false;
    modal.classList.add('active');
    stopQrTimers();
    qrCountdownTimer = setInterval(() => {
      const remSec = Math.ceil((qrLanExpiresAtMs - Date.now()) / 1000);
      if (remSec <= 0) {
        setQrExpiredUI(true);
      } else {
        setQrStatusUI('waiting', formatQrCountdown(remSec));
      }
    }, 1000);
    qrPollTimer = setInterval(pollQrSessionStatus, 3000);
    if (typeof global.lucide !== 'undefined' && typeof global.lucide.createIcons === 'function') {
      global.lucide.createIcons();
    }
  }

  async function openQrTransfer(target) {
    const modal = document.getElementById('qrTransferModal');
    if (!modal) return;

    const opts = target || {};
    const mode = opts.mode === 'receive' ? 'receive' : 'send';
    lastQrTransferTarget = { ...opts, mode };
    const body = {
      mode,
      include_sub: opts.includeSub !== false,
      allow_upload: true,
    };
    if (mode === 'send') {
      if (opts.collectionId) {
        body.collection_id = Number(opts.collectionId);
      } else if (Array.isArray(opts.paperIds) && opts.paperIds.length > 0) {
        body.paper_ids = opts.paperIds.map((x) => Number(x));
      }
    }

    // Tear down any existing transfer session first
    stopQrTimers();
    if (currentP2PSession) {
      try { currentP2PSession.close(); } catch (_) {}
      currentP2PSession = null;
    }
    if (currentQrSession && currentQrSession.token) {
      fetch(`/api/transfer/sessions/${encodeURIComponent(currentQrSession.token)}`, { method: 'DELETE' }).catch(() => {});
      currentQrSession = null;
    }

    try {
      const res = await fetch('/api/transfer/p2p/rooms', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        notify(data.detail || 'QR 전송 세션을 생성하지 못했습니다.', 'error');
        return;
      }

      if (!data.p2p) {
        if (data.offline && data.lan_fallback_available && mode === 'send') {
          notify('오프라인 상태여서 같은 Wi-Fi LAN 모드로 전환합니다.', 'info');
          await openLanFallbackQrTransfer(opts);
          return;
        }
        notify(data.detail || 'QR 전송 서버에 연결할 수 없습니다.', 'warning');
        return;
      }

      currentQrUrl = data.qr_url || '';
      const titleEl = document.getElementById('qrTransferTitleText');
      const targetEl = document.getElementById('qrTransferTargetName');
      const lanWarn = document.getElementById('qrTransferLanWarn');
      const recvWrap = document.getElementById('qrTransferReceivedWrap');
      const canvas = document.getElementById('qrTransferCanvas');

      if (titleEl) {
        titleEl.textContent = mode === 'receive' ? 'QR로 받기' : 'QR로 전송';
      }
      if (targetEl) {
        if (mode === 'receive') {
          targetEl.textContent = '';
          targetEl.hidden = true;
        } else {
          const cnt = Number(data.file_count || 0);
          const lbl = String(data.bundle_label || '').trim();
          targetEl.textContent = cnt > 1 ? `${lbl || '선택한 논문'} (${cnt}편)` : lbl;
          targetEl.hidden = !targetEl.textContent;
        }
      }
      const ttlSec = Math.max(1, Number(data.ttl_sec) || 900);
      const expiresAtMs = Date.now() + ttlSec * 1000;
      const getRemainingSec = () => Math.ceil((expiresAtMs - Date.now()) / 1000);
      let isWaitingState = true;
      let isExpiredState = false;
      const markExpired = (reason) => {
        if (isExpiredState) return;
        isExpiredState = true;
        isWaitingState = false;
        setQrExpiredUI(true, reason);
      };
      setQrExpiredUI(false);
      setQrStatusUI('waiting', formatQrCountdown(ttlSec));
      if (lanWarn) lanWarn.hidden = true;
      if (recvWrap) recvWrap.hidden = true;
      setQrProgressUI(null);

      if (canvas && global.PaperdanaQr && typeof global.PaperdanaQr.renderToCanvas === 'function') {
        global.PaperdanaQr.renderToCanvas(canvas, data.qr_url, { size: 204 });
      }

      modal.hidden = false;
      modal.classList.add('active');
      qrCountdownTimer = setInterval(() => {
        if (isExpiredState || !isWaitingState) return;
        const remSec = getRemainingSec();
        if (remSec <= 0) {
          markExpired();
        } else {
          setQrStatusUI('waiting', formatQrCountdown(remSec));
        }
      }, 1000);

      if (global.PaperdanaP2PTransfer && typeof global.PaperdanaP2PTransfer.createHostSession === 'function') {
        currentP2PSession = global.PaperdanaP2PTransfer.createHostSession(data, {
          onStatus: (kind, text) => {
            if (isExpiredState) return;
            if (kind === 'waiting') {
              const remSec = getRemainingSec();
              if (remSec <= 0) {
                markExpired();
                return;
              }
              isWaitingState = true;
              setQrStatusUI('waiting', text || formatQrCountdown(remSec));
              return;
            }
            isWaitingState = false;
            setQrStatusUI(kind, text);
          },
          onProgress: (info) => {
            setQrProgressUI(info);
          },
          onExpired: (reason) => {
            markExpired(reason);
          },
          onFilesReceived: async (files, notifyReimportReady) => {
            try {
              const activeCol = global.state && global.state.activeCollectionId && global.state.activeCollectionId !== 'all'
                ? global.state.activeCollectionId
                : null;
              const result = await analyzeAndHandleUpload(files, activeCol);
              if (typeof notifyReimportReady === 'function') {
                notifyReimportReady(files.length);
              }
              if (result && result.openedModal) {
                const p2pToClose = currentP2PSession;
                currentP2PSession = null;
                closeQrTransferModal(false);
                if (p2pToClose) {
                  setTimeout(() => {
                    try { p2pToClose.close(); } catch (_) {}
                  }, 450);
                }
              } else if (result && result.commitData) {
                notify(result.commitData.message || `PDF ${files.length}편을 서재에 추가했습니다.`, 'success');
                await refreshMainViews();
              }
            } catch (err) {
              notify((err && err.message) || '수신한 PDF 분석에 실패했습니다.', 'error');
            }
          },
        });
      }

      if (typeof global.lucide !== 'undefined' && typeof global.lucide.createIcons === 'function') {
        global.lucide.createIcons();
      }
    } catch (_) {
      notify('QR 전송 세션 생성 중 오류가 발생했습니다.', 'error');
    }
  }

  function openQrReceive() {
    openQrTransfer({ mode: 'receive' });
  }

  async function pullQrUploadsAndReview() {
    if (!currentQrSession || !currentQrSession.token) return;
    try {
      const res = await fetch(`/api/transfer/sessions/${encodeURIComponent(currentQrSession.token)}/pull-uploads`, {
        method: 'POST',
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        notify(data.detail || '수신된 파일을 불러오지 못했습니다.', 'error');
        return;
      }
      if (!data.batch_id || !Array.isArray(data.items) || data.items.length === 0) {
        notify('수신된 PDF가 없습니다.', 'info');
        return;
      }
      closeQrTransferModal(false);
      openReimportReviewModal(data);
    } catch (_) {
      notify('수신 파일 분석 중 오류가 발생했습니다.', 'error');
    }
  }

  // ============================================================================
  // DOM Wiring & Visibility Sync
  // ============================================================================

  function syncMenuVisibility() {
    const nativeOk = isDesktopNativeShareAvailable();
    const macOk = isMacDesktopShell();
    const webShareOk = supportsWebFileShare();

    document.querySelectorAll('[data-share-local-only="1"]').forEach((el) => {
      el.hidden = !nativeOk;
    });
    document.querySelectorAll('[data-share-macos-only="1"]').forEach((el) => {
      el.hidden = !macOk;
    });
    document.querySelectorAll('[data-share-macos-or-web="1"]').forEach((el) => {
      el.hidden = !(macOk || (!nativeOk && webShareOk));
    });
  }

  function initDomBindings() {
    const btnCancelReimport = document.getElementById('btnCancelReimportReview');
    if (btnCancelReimport) {
      btnCancelReimport.addEventListener('click', () => closeReimportReviewModal(true));
    }
    const btnApplyReimport = document.getElementById('btnApplyReimportReview');
    if (btnApplyReimport) {
      btnApplyReimport.addEventListener('click', commitCurrentReimportModal);
    }
    const reimportBackdrop = document.getElementById('reimportReviewModal');
    if (reimportBackdrop) {
      reimportBackdrop.addEventListener('click', (e) => {
        if (e.target === reimportBackdrop) closeReimportReviewModal(true);
      });
    }

    const btnCloseQr = document.getElementById('btnCloseQrTransferModal');
    if (btnCloseQr) {
      btnCloseQr.addEventListener('click', () => closeQrTransferModal(true));
    }
    const btnRefreshQr = document.getElementById('btnRefreshQrTransfer');
    if (btnRefreshQr) {
      btnRefreshQr.addEventListener('click', () => {
        if (!lastQrTransferTarget) return;
        btnRefreshQr.disabled = true;
        openQrTransfer(lastQrTransferTarget).finally(() => {
          btnRefreshQr.disabled = false;
        });
      });
    }
    const btnCopyQrUrl = document.getElementById('btnCopyQrTransferUrl');
    if (btnCopyQrUrl) {
      btnCopyQrUrl.addEventListener('click', async () => {
        if (!currentQrUrl) return;
        try {
          if (global.PaperdanaCore && typeof global.PaperdanaCore.copyText === 'function') {
            await global.PaperdanaCore.copyText(currentQrUrl);
          } else if (navigator.clipboard && navigator.clipboard.writeText) {
            await navigator.clipboard.writeText(currentQrUrl);
          }
          notify('링크를 복사했습니다.', 'success');
        } catch (_) {
          notify('링크를 복사하지 못했습니다.', 'warning');
        }
      });
    }
    const btnPullQr = document.getElementById('btnPullQrUploads');
    if (btnPullQr) {
      btnPullQr.addEventListener('click', pullQrUploadsAndReview);
    }
    const btnOpenRemoteFromQr = document.getElementById('btnOpenRemoteFromQr');
    if (btnOpenRemoteFromQr) {
      btnOpenRemoteFromQr.addEventListener('click', () => {
        closeQrTransferModal(false);
        const remoteBtn = document.getElementById('btnOpenRemoteAccessConfig');
        if (remoteBtn) remoteBtn.click();
      });
    }

    ['btnRightRailReceiveQr', 'btnRightFullReceiveQr', 'btnEmptyStateReceiveQr'].forEach((id) => {
      const el = document.getElementById(id);
      if (el) el.addEventListener('click', openQrReceive);
    });

    const detailPaperBindings = [
      ['btnDetailActionCopyFiles', copyFiles],
      ['btnDetailActionQr', openQrTransfer],
    ];
    detailPaperBindings.forEach(([id, fn]) => {
      const el = document.getElementById(id);
      if (!el) return;
      el.addEventListener('click', () => {
        const pid = global.state && (global.state.activeDetailPaperId || (global.state.selectedPaper && global.state.selectedPaper.id));
        if (pid) fn({ paperIds: [pid] });
      });
    });

    const detailColBindings = [
      ['btnColDetailCopyFiles', copyFiles],
      ['btnColDetailQr', openQrTransfer],
    ];
    detailColBindings.forEach(([id, fn]) => {
      const el = document.getElementById(id);
      if (!el) return;
      el.addEventListener('click', () => {
        const cid = global.state && global.state.activeCollectionDetailId;
        if (cid) fn({ collectionId: cid, includeSub: true });
      });
    });

    document.addEventListener('keydown', (e) => {
      if (e.key !== 'Escape') return;
      const rm = document.getElementById('reimportReviewModal');
      if (rm && rm.classList.contains('active')) {
        closeReimportReviewModal(true);
        return;
      }
      const qm = document.getElementById('qrTransferModal');
      if (qm && qm.classList.contains('active')) {
        closeQrTransferModal(true);
      }
    });

    syncMenuVisibility();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', initDomBindings);
  } else {
    initDomBindings();
  }

  global.PaperdanaShareTransfer = {
    isDesktopNativeShareAvailable,
    syncMenuVisibility,
    copyFiles,
    nativeShare,
    composeEmail,
    revealFiles,
    openQrTransfer,
    openQrReceive,
    analyzeAndHandleUpload,
    openReimportReviewModal,
    closeReimportReviewModal,
  };
})(window);
