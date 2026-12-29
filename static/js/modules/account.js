/* ==========================================================================
   Paperdana Core Account & Entitlements Client Module
   - BFF wrapper for /api/account/* and /api/entitlements/*
   - Shared event bus for Core Settings UI and official Add-on SDK bridge
   - Inline Device Authorization flow inside #sectionPaperdanaAccount
   ========================================================================== */

(function (global) {
  'use strict';

  const PROVIDER_LABELS = {
    google: '구글',
    kakao: '카카오',
    naver: '네이버',
  };

  const accountListeners = new Set();
  const entitlementListeners = new Set(); // { addonId, cb }
  const currencyListeners = new Set();    // { addonId, cb }

  let cachedStatus = null;
  let activeLoginSession = null; // { deviceId, userCode, verifyUrl, expiresAt, intervalSec, pollTimer, countdownTimer, inFlight }
  let modalBound = false;
  let settingsBound = false;

  function req(url, options) {
    return (global.adminFetch || fetch)(url, options || {});
  }

  function safeExternalUrl(raw) {
    try {
      const u = new URL(String(raw || ''));
      if (u.protocol === 'https:' || (u.protocol === 'http:' && (u.hostname === '127.0.0.1' || u.hostname === 'localhost'))) {
        return u.href;
      }
    } catch (_e) {
      return '';
    }
    return '';
  }

  function resolveManageUrl(raw) {
    const safe = safeExternalUrl(raw || 'https://auth.paperdana.com/account');
    if (!safe) return '';
    try {
      const u = new URL(safe);
      if (!u.pathname || u.pathname === '/') {
        u.pathname = '/account';
      }
      return u.href;
    } catch (_e) {
      return safe;
    }
  }

  function emitAccountChange(status) {
    cachedStatus = status ? Object.assign({}, status) : null;
    for (const cb of Array.from(accountListeners)) {
      try { cb(status ? Object.assign({}, status) : null); } catch (_e) { /* isolate */ }
    }
    try {
      renderAccountSettingsSection(cachedStatus);
    } catch (_e) { /* ignore */ }
  }

  function emitEntitlementChange(addonId, data) {
    const aid = String(addonId || '');
    const snap = data ? Object.assign({}, data, { ownedIds: Array.isArray(data.ownedIds) ? data.ownedIds.slice() : [] }) : null;
    for (const entry of Array.from(entitlementListeners)) {
      if (!entry.addonId || entry.addonId === aid) {
        try { entry.cb(snap, aid); } catch (_e) { /* isolate */ }
      }
    }
  }

  function emitCurrencyChange(addonId, data) {
    const aid = String(addonId || '');
    const snap = data ? Object.assign({}, data) : null;
    for (const entry of Array.from(currencyListeners)) {
      if (!entry.addonId || entry.addonId === aid) {
        try { entry.cb(snap, aid); } catch (_e) { /* isolate */ }
      }
    }
  }

  async function parseJsonSafe(res) {
    try {
      return await res.json();
    } catch (_e) {
      return {};
    }
  }

  async function getStatus(opts) {
    const doSync = Boolean(opts && opts.sync);
    const url = doSync ? '/api/account/status?sync=1' : '/api/account/status';
    try {
      const res = await fetch(url, { cache: 'no-store' });
      if (!res.ok) {
        return cachedStatus || { signedIn: false, provider: null, label: '', userId: null, offline: true };
      }
      const data = await parseJsonSafe(res);
      const prev = cachedStatus;
      cachedStatus = data;
      if (
        prev &&
        (prev.signedIn !== data.signedIn
          || prev.nickname !== data.nickname
          || prev.avatarUrl !== data.avatarUrl
          || prev.provider !== data.provider
          || prev.emailMasked !== data.emailMasked)
      ) {
        for (const cb of Array.from(accountListeners)) {
          try { cb(Object.assign({}, data)); } catch (_e) { /* isolate */ }
        }
      }
      return Object.assign({}, data);
    } catch (_e) {
      return cachedStatus || { signedIn: false, provider: null, label: '', userId: null, offline: true };
    }
  }

  async function startLogin() {
    const res = await req('/api/account/login/start', { method: 'POST' });
    const data = await parseJsonSafe(res);
    if (!res.ok) {
      throw new Error(data.detail || `로그인 시작에 실패했습니다 (HTTP ${res.status})`);
    }
    return data;
  }

  async function pollLogin(deviceId) {
    const res = await req('/api/account/login/poll', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ deviceId: String(deviceId || '') }),
    });
    const data = await parseJsonSafe(res);
    if (!res.ok) {
      throw new Error(data.detail || `로그인 상태 확인에 실패했습니다 (HTTP ${res.status})`);
    }
    if (data && data.status === 'approved' && data.account) {
      emitAccountChange(data.account);
    }
    return data;
  }

  async function logout() {
    const res = await req('/api/account/logout', { method: 'POST' });
    const data = await parseJsonSafe(res);
    if (!res.ok) {
      throw new Error(data.detail || `로그아웃에 실패했습니다 (HTTP ${res.status})`);
    }
    const nextStatus = (data && data.account) || { signedIn: false, provider: null, label: '', nickname: '', emailMasked: '', userId: null, avatarUrl: null, offline: false };
    emitAccountChange(nextStatus);
    emitEntitlementChange('', { ownedIds: [], verifiedAt: null, expiresAt: null, offline: false, signedIn: false, expired: false });
    emitCurrencyChange('', { signedIn: false, offline: false, balance: 0, todayKst: null, checkedInToday: false, checkinStreak: 0, nextStreakDay: 1, claimedToday: {} });
    return nextStatus;
  }

  async function updateNickname(nickname) {
    const res = await req('/api/account/profile', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ nickname: String(nickname || '') }),
    });
    const data = await parseJsonSafe(res);
    if (!res.ok) {
      return { ok: false, msg: data.detail || `닉네임 변경에 실패했습니다 (HTTP ${res.status})` };
    }
    if (data && data.ok && data.account) {
      emitAccountChange(data.account);
    }
    return data;
  }

  async function getEntitlements(addonId) {
    const aid = String(addonId || '').trim();
    const res = await fetch(`/api/entitlements/${encodeURIComponent(aid)}`);
    const data = await parseJsonSafe(res);
    if (!res.ok) {
      throw new Error(data.detail || `소유권 조회에 실패했습니다 (HTTP ${res.status})`);
    }
    return data;
  }

  async function refreshEntitlements(addonId) {
    const aid = String(addonId || '').trim();
    const res = await req(`/api/entitlements/${encodeURIComponent(aid)}/refresh`, { method: 'POST' });
    const data = await parseJsonSafe(res);
    if (!res.ok) {
      throw new Error(data.detail || `소유권 갱신에 실패했습니다 (HTTP ${res.status})`);
    }
    emitEntitlementChange(aid, data);
    return data;
  }

  async function redeemPromoKey(addonId, code) {
    const aid = String(addonId || '').trim();
    const res = await req(`/api/entitlements/${encodeURIComponent(aid)}/redeem`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code: String(code || '') }),
    });
    const data = await parseJsonSafe(res);
    if (!res.ok) {
      return { ok: false, unlockedIds: [], msg: data.detail || `프로모션 KEY 등록에 실패했습니다 (HTTP ${res.status})`, reason: 'http_error' };
    }
    if (data && data.ok) {
      if (Array.isArray(data.unlockedIds) && data.unlockedIds.length > 0) {
        try {
          const ownedSnap = await getEntitlements(aid);
          emitEntitlementChange(aid, ownedSnap);
        } catch (_e) {
          emitEntitlementChange(aid, { ownedIds: data.ownedIds || [], verifiedAt: null, offline: false, signedIn: true });
        }
      }
      if (Number(data.grantedPaper) > 0) {
        try {
          const walletSnap = await getCurrencyWallet(aid);
          emitCurrencyChange(aid, walletSnap);
        } catch (_e) {
          emitCurrencyChange(aid, { signedIn: true, offline: false, balance: Number(data.balance) || 0 });
        }
      }
    }
    return data;
  }

  async function openCheckout(addonId, productId) {
    const aid = String(addonId || '').trim();
    const res = await req(`/api/entitlements/${encodeURIComponent(aid)}/checkout`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ productId: String(productId || '') }),
    });
    const data = await parseJsonSafe(res);
    if (!res.ok) {
      return { ok: false, reason: 'http_error', msg: data.detail || `결제 세션 생성에 실패했습니다 (HTTP ${res.status})` };
    }
    if (data && data.ok && data.checkoutUrl) {
      const safeUrl = safeExternalUrl(data.checkoutUrl);
      if (!safeUrl) {
        return { ok: false, reason: 'invalid_url', msg: '허용되지 않은 결제 주소입니다.' };
      }
      window.open(safeUrl, '_blank', 'noopener,noreferrer');
      return { ok: true, checkoutUrl: safeUrl };
    }
    return data;
  }

  async function getCurrencyWallet(addonId) {
    const aid = String(addonId || '').trim();
    const res = await fetch(`/api/currency/${encodeURIComponent(aid)}/wallet`, { cache: 'no-store' });
    const data = await parseJsonSafe(res);
    if (!res.ok) {
      throw new Error(data.detail || `재화 조회에 실패했습니다 (HTTP ${res.status})`);
    }
    return data;
  }

  async function checkinCurrency(addonId) {
    const aid = String(addonId || '').trim();
    const res = await req(`/api/currency/${encodeURIComponent(aid)}/checkin`, { method: 'POST' });
    const data = await parseJsonSafe(res);
    if (!res.ok) {
      return { ok: false, grantedPaper: 0, msg: data.detail || `출석 처리에 실패했습니다 (HTTP ${res.status})`, reason: 'http_error' };
    }
    if (data && data.ok) {
      try {
        const walletSnap = await getCurrencyWallet(aid);
        emitCurrencyChange(aid, walletSnap);
      } catch (_e) {
        emitCurrencyChange(aid, {
          signedIn: true,
          offline: false,
          balance: Number(data.balance) || 0,
          todayKst: data.todayKst || null,
          checkedInToday: true,
          checkinStreak: Number(data.checkinStreak) || 0,
          nextStreakDay: Number(data.nextStreakDay) || 1,
        });
      }
    }
    return data;
  }

  async function claimCurrencyReward(addonId, claimType, meta) {
    const aid = String(addonId || '').trim();
    const payload = { claimType: String(claimType || '').trim() };
    if (meta && typeof meta === 'object') payload.meta = meta;
    const res = await req(`/api/currency/${encodeURIComponent(aid)}/claim`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    const data = await parseJsonSafe(res);
    if (!res.ok) {
      return { ok: false, grantedPaper: 0, msg: data.detail || `보상 수령에 실패했습니다 (HTTP ${res.status})`, reason: 'http_error' };
    }
    if (data && data.ok) {
      try {
        const walletSnap = await getCurrencyWallet(aid);
        emitCurrencyChange(aid, walletSnap);
      } catch (_e) {
        emitCurrencyChange(aid, { signedIn: true, offline: false, balance: Number(data.balance) || 0 });
      }
    }
    return data;
  }

  async function exchangeCurrency(addonId, productId) {
    const aid = String(addonId || '').trim();
    const res = await req(`/api/currency/${encodeURIComponent(aid)}/exchange`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ productId: String(productId || '').trim() }),
    });
    const data = await parseJsonSafe(res);
    if (!res.ok) {
      return { ok: false, msg: data.detail || `복장 교환에 실패했습니다 (HTTP ${res.status})`, reason: 'http_error' };
    }
    if (data && data.ok) {
      try {
        const walletSnap = await getCurrencyWallet(aid);
        emitCurrencyChange(aid, walletSnap);
      } catch (_e) {
        emitCurrencyChange(aid, { signedIn: true, offline: false, balance: Number(data.balance) || 0 });
      }
      try {
        const ownedSnap = await getEntitlements(aid);
        emitEntitlementChange(aid, ownedSnap);
      } catch (_e) {
        emitEntitlementChange(aid, { ownedIds: data.ownedIds || [], verifiedAt: null, offline: false, signedIn: true });
      }
    }
    return data;
  }

  function onAccountChange(cb) {
    if (typeof cb !== 'function') return () => {};
    accountListeners.add(cb);
    return () => { accountListeners.delete(cb); };
  }

  function onEntitlementChange(addonId, cb) {
    if (typeof cb !== 'function') return () => {};
    const entry = { addonId: String(addonId || ''), cb };
    entitlementListeners.add(entry);
    return () => { entitlementListeners.delete(entry); };
  }

  function onCurrencyChange(addonId, cb) {
    if (typeof cb !== 'function') return () => {};
    const entry = { addonId: String(addonId || ''), cb };
    currencyListeners.add(entry);
    return () => { currencyListeners.delete(entry); };
  }

  // ── Inline Device Login Flow (#sectionPaperdanaAccount) ────────────────────

  function clearActiveLoginTimers() {
    if (!activeLoginSession) return;
    if (activeLoginSession.pollTimer) {
      clearTimeout(activeLoginSession.pollTimer);
      activeLoginSession.pollTimer = null;
    }
    if (activeLoginSession.countdownTimer) {
      clearInterval(activeLoginSession.countdownTimer);
      activeLoginSession.countdownTimer = null;
    }
  }

  function closeLoginModal(resolvedResult) {
    const prev = activeLoginSession;
    clearActiveLoginTimers();
    activeLoginSession = null;
    const inlineEl = document.getElementById('accountLoginInline');
    if (inlineEl) inlineEl.style.display = 'none';
    renderAccountSettingsSection(cachedStatus);
    if (prev && typeof prev.resolve === 'function') {
      prev.resolve(resolvedResult || { status: 'cancelled' });
    }
  }

  function formatRemain(sec) {
    const s = Math.max(0, Math.floor(sec));
    const m = Math.floor(s / 60);
    const r = s % 60;
    return `${m}:${String(r).padStart(2, '0')}`;
  }

  function setInlineLoginState({ code, statusText, verifyUrl, canOpen }) {
    const rowTitleEl = document.getElementById('accountStatusRowTitle');
    const inlineEl = document.getElementById('accountLoginInline');
    const connectBtn = document.getElementById('btnAccountConnect');
    const signedOutText = document.getElementById('accountSignedOutText');
    const codeEl = document.getElementById('accountLoginUserCode');
    const openBtn = document.getElementById('btnOpenAccountVerifyUrl');
    const copyBtn = document.getElementById('btnCopyAccountUserCode');

    if (connectBtn) connectBtn.style.display = 'none';
    if (signedOutText) signedOutText.style.display = 'none';
    if (inlineEl) inlineEl.style.display = 'grid';
    if (rowTitleEl && statusText !== undefined) rowTitleEl.textContent = statusText;
    if (codeEl && code !== undefined) codeEl.textContent = code || '----';
    if (openBtn) {
      openBtn.disabled = !canOpen || !verifyUrl;
      openBtn.dataset.verifyUrl = verifyUrl || '';
    }
    if (copyBtn) {
      copyBtn.disabled = !code || code === '----';
    }
  }

  function bindLoginModalListeners() {
    if (modalBound) return;
    const inlineEl = document.getElementById('accountLoginInline');
    if (!inlineEl) return;
    modalBound = true;

    const cancelBtn = document.getElementById('btnCancelAccountLogin');
    const openBtn = document.getElementById('btnOpenAccountVerifyUrl');
    const copyBtn = document.getElementById('btnCopyAccountUserCode');

    if (cancelBtn) {
      cancelBtn.addEventListener('click', () => closeLoginModal({ status: 'cancelled' }));
    }
    if (openBtn) {
      openBtn.addEventListener('click', () => {
        const safeUrl = safeExternalUrl(openBtn.dataset.verifyUrl || '');
        if (safeUrl) {
          window.open(safeUrl, '_blank', 'noopener,noreferrer');
        }
      });
    }
    if (copyBtn) {
      copyBtn.addEventListener('click', async () => {
        const code = (activeLoginSession && activeLoginSession.userCode) || '';
        if (!code) return;
        let ok = false;
        if (typeof global.copyTextWithFallback === 'function') {
          ok = await global.copyTextWithFallback(code);
        } else if (navigator.clipboard && navigator.clipboard.writeText) {
          try { await navigator.clipboard.writeText(code); ok = true; } catch (_e) { ok = false; }
        }
        if (ok && typeof global.showToast === 'function') {
          global.showToast('인증 코드를 복사했습니다.', 'success');
        }
      });
    }
  }

  function isAccountSettingsVisible() {
    const view = document.getElementById('settingsView');
    const panelServer = document.getElementById('panelServer');
    return Boolean(
      view && view.style.display !== 'none'
      && panelServer && panelServer.classList.contains('active'),
    );
  }

  function notifyLoginFlowStatus(msg, level) {
    if (cachedStatus && cachedStatus.signedIn) return;
    if (!isAccountSettingsVisible()) return;
    if (typeof global.showToast === 'function') {
      global.showToast(msg, level || 'info');
    }
  }

  function scheduleNextPoll(session) {
    if (!activeLoginSession || activeLoginSession !== session) return;
    session.pollTimer = setTimeout(async () => {
      if (!activeLoginSession || activeLoginSession !== session) return;
      if (Date.now() >= session.expiresAt) {
        notifyLoginFlowStatus('간편 로그인 인증 코드 시간이 만료되었습니다. 다시 시도해 주세요.', 'info');
        closeLoginModal({ status: 'expired' });
        return;
      }
      if (session.inFlight) {
        scheduleNextPoll(session);
        return;
      }
      session.inFlight = true;
      try {
        const res = await pollLogin(session.deviceId);
        if (!activeLoginSession || activeLoginSession !== session) return;
        if (res && res.status === 'approved') {
          if (typeof global.showToast === 'function') {
            global.showToast('간편 로그인을 완료했습니다.', 'success');
          }
          closeLoginModal(res);
          return;
        }
        if (res && (res.status === 'expired' || res.status === 'denied')) {
          notifyLoginFlowStatus(
            res.status === 'denied' ? '간편 로그인이 취소되었습니다.' : '간편 로그인 인증 코드 시간이 만료되었습니다.',
            'info',
          );
          closeLoginModal({ status: res.status });
          return;
        }
      } catch (_err) {
        // 일시적 네트워크 오류는 만료 전까지 계속 재시도
      } finally {
        session.inFlight = false;
      }
      scheduleNextPoll(session);
    }, Math.max(1000, (session.intervalSec || 3) * 1000));
  }

  function focusAccountSettingsSection(opts) {
    if (!isAccountSettingsVisible() && typeof global.openSettingsModal === 'function') {
      global.openSettingsModal('panelServer');
    }
    setTimeout(() => {
      const sec = document.getElementById('sectionPaperdanaAccount');
      if (sec && typeof sec.scrollIntoView === 'function') {
        sec.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }
      if (opts && opts.focusConnectBtn) {
        const btn = document.getElementById('btnAccountConnect');
        if (btn && btn.style.display !== 'none') btn.focus();
      }
    }, 80);
  }

  async function openLoginModal(options) {
    const autoOpen = Boolean(options && options.autoOpen);
    bindLoginModalListeners();
    focusAccountSettingsSection();

    // If a login session is already active, focus its inline controls (and only re-open browser if requested)
    if (activeLoginSession && activeLoginSession.verifyUrl && Date.now() < activeLoginSession.expiresAt) {
      if (autoOpen) {
        window.open(activeLoginSession.verifyUrl, '_blank', 'noopener,noreferrer');
      }
      return new Promise((resolve) => {
        const prevResolve = activeLoginSession.resolve;
        activeLoginSession.resolve = (res) => {
          if (typeof prevResolve === 'function') prevResolve(res);
          resolve(res);
        };
      });
    }

    if (activeLoginSession) {
      closeLoginModal({ status: 'cancelled' });
    }

    setInlineLoginState({
      code: '----',
      statusText: '코드 발급 중...',
      verifyUrl: '',
      canOpen: false,
    });

    return new Promise(async (resolve) => {
      const session = {
        deviceId: '',
        userCode: '',
        verifyUrl: '',
        expiresAt: 0,
        intervalSec: 3,
        pollTimer: null,
        countdownTimer: null,
        inFlight: false,
        resolve,
      };
      activeLoginSession = session;

      try {
        const data = await startLogin();
        if (activeLoginSession !== session) return;
        const safeUrl = safeExternalUrl(data.verifyUrl);
        if (!safeUrl) {
          throw new Error('허용되지 않은 인증 주소입니다.');
        }
        session.deviceId = data.deviceId;
        session.userCode = data.userCode;
        session.verifyUrl = safeUrl;
        session.intervalSec = Math.max(1, Number(data.intervalSec) || 3);
        session.expiresAt = Date.now() + (Math.max(30, Number(data.expiresIn) || 300) * 1000);

        const updateCountdown = () => {
          if (activeLoginSession !== session) return;
          const remainSec = Math.ceil((session.expiresAt - Date.now()) / 1000);
          if (remainSec <= 0) {
            notifyLoginFlowStatus('간편 로그인 인증 코드 시간이 만료되었습니다. 다시 시도해 주세요.', 'info');
            closeLoginModal({ status: 'expired' });
            return;
          }
          setInlineLoginState({
            code: session.userCode,
            statusText: `승인 대기 (${formatRemain(remainSec)})`,
            verifyUrl: session.verifyUrl,
            canOpen: true,
          });
        };

        updateCountdown();
        session.countdownTimer = setInterval(updateCountdown, 1000);
        scheduleNextPoll(session);
        if (autoOpen) {
          window.open(safeUrl, '_blank', 'noopener,noreferrer');
        }
      } catch (err) {
        if (activeLoginSession !== session) return;
        if (typeof global.showToast === 'function') {
          global.showToast((err && err.message) || '중앙 계정 서버에 연결할 수 없습니다.', 'error');
        }
        closeLoginModal({ status: 'error' });
      }
    });
  }

  // ── Core Settings Section & Left Sidebar Account Slot / Popover ────────────

  let popoverOpenAnchor = null; // HTMLElement currently anchoring #sidebarAccountPopover

  function formatProviderIdentity(st) {
    const provName = PROVIDER_LABELS[String(st.provider || '').toLowerCase()] || '계정';
    const base = st.emailMasked ? `${provName} (${st.emailMasked})` : provName;
    return st.offline ? `${base} · 오프라인` : base;
  }

  function setAvatarPair(imgEl, fallbackEl, avatarUrl) {
    const hasImg = Boolean(avatarUrl && String(avatarUrl).startsWith('/api/account/avatar'));
    if (imgEl) {
      if (hasImg) {
        imgEl.src = avatarUrl;
        imgEl.style.display = '';
      } else {
        imgEl.removeAttribute('src');
        imgEl.style.display = 'none';
      }
    }
    if (fallbackEl) {
      fallbackEl.style.display = hasImg ? 'none' : '';
    }
  }

  function closeSidebarAccountPopover() {
    const pop = document.getElementById('sidebarAccountPopover');
    if (pop) pop.style.display = 'none';
    const btnFull = document.getElementById('btnSidebarAccount');
    const btnMini = document.getElementById('btnSidebarAccountMini');
    if (btnFull) {
      btnFull.classList.remove('is-open');
      btnFull.setAttribute('aria-expanded', 'false');
    }
    if (btnMini) {
      btnMini.classList.remove('active');
      btnMini.setAttribute('aria-expanded', 'false');
    }
    popoverOpenAnchor = null;
  }

  function openSidebarAccountPopover(anchorEl, isMini) {
    const pop = document.getElementById('sidebarAccountPopover');
    if (!pop || !anchorEl) return;
    if (popoverOpenAnchor === anchorEl && pop.style.display !== 'none') {
      closeSidebarAccountPopover();
      return;
    }
    if (global.ContextMenu && typeof global.ContextMenu.closeAll === 'function') {
      global.ContextMenu.closeAll();
    } else {
      closeSidebarAccountPopover();
    }
    pop.style.display = 'flex';
    pop.style.visibility = 'hidden';

    const rect = anchorEl.getBoundingClientRect();
    if (!isMini && rect.width > 180) {
      pop.style.width = `${Math.round(rect.width)}px`;
    } else {
      pop.style.width = '';
    }
    const popRect = pop.getBoundingClientRect();
    const pad = 10;
    const fullGap = 10;
    let left = rect.left;
    let top = rect.top - popRect.height - fullGap;

    if (isMini) {
      const sidebarEl = anchorEl.closest('.app-sidebar');
      const railRight = sidebarEl ? sidebarEl.getBoundingClientRect().right : rect.right;
      left = railRight + 8;
      top = Math.min(window.innerHeight - popRect.height - pad, Math.max(pad, rect.bottom - popRect.height));
    } else {
      left = Math.max(pad, Math.min(rect.left, window.innerWidth - popRect.width - pad));
      if (top < pad) top = rect.bottom + fullGap;
    }

    pop.style.left = `${Math.round(left)}px`;
    pop.style.top = `${Math.round(top)}px`;
    pop.style.visibility = '';

    anchorEl.setAttribute('aria-expanded', 'true');
    if (isMini) anchorEl.classList.add('active');
    else anchorEl.classList.add('is-open');
    popoverOpenAnchor = anchorEl;
  }

  function triggerLogoutConfirm() {
    const proceed = async () => {
      try {
        await logout();
        if (typeof global.showToast === 'function') {
          global.showToast('로그아웃했습니다.', 'info');
        }
      } catch (err) {
        if (typeof global.showToast === 'function') {
          global.showToast((err && err.message) || '로그아웃에 실패했습니다.', 'error');
        }
      }
    };

    if (typeof global.openSystemConfirmModal === 'function') {
      global.openSystemConfirmModal({
        title: '로그아웃',
        subtitle: '간편 로그인',
        body: '이 PC에서 간편 로그인을 해제합니다. 로컬 서재와 문헌 데이터는 유지됩니다.',
        allowHtml: false,
        confirmText: '로그아웃',
        confirmClass: 'btn-danger',
        onConfirm: proceed,
      });
    } else {
      proceed();
    }
  }

  function renderSidebarAccountSlot(st, canAdmin) {
    const footerWrap = document.getElementById('sidebarFooterAccount');
    const miniWrap = document.getElementById('miniSidebarAccountGroup');
    const btnFull = document.getElementById('btnSidebarAccount');
    const nameEl = document.getElementById('sidebarAccountName');
    const subEl = document.getElementById('sidebarAccountSub');
    const btnMini = document.getElementById('btnSidebarAccountMini');

    const popNick = document.getElementById('sidebarAccountPopoverNick');
    const popSub = document.getElementById('sidebarAccountPopoverSub');
    const popEditBtn = document.getElementById('btnPopoverEditNickname');
    const popManageLink = document.getElementById('btnPopoverManageAccount');
    const popLogoutDiv = document.getElementById('sidebarAccountPopoverLogoutDivider');
    const popLogoutBtn = document.getElementById('btnPopoverLogout');

    // Non-admin remote viewer without signed-in account: hide login entry cleanly
    const visible = Boolean(st.signedIn || canAdmin);
    if (footerWrap) footerWrap.style.display = visible ? '' : 'none';
    if (miniWrap) miniWrap.style.display = visible ? '' : 'none';

    if (st.signedIn) {
      const nick = st.nickname || st.label || '사용자';
      const provName = PROVIDER_LABELS[String(st.provider || '').toLowerCase()] || '계정';
      const subBase = st.emailMasked ? `${provName} ${st.emailMasked}` : provName;
      const subLine = st.offline ? `${subBase} · 오프라인` : subBase;
      const identityText = formatProviderIdentity(st);
      const safeManage = resolveManageUrl(st.manageUrl);

      setAvatarPair(
        document.getElementById('sidebarAccountAvatar'),
        document.getElementById('sidebarAccountAvatarFallback'),
        st.avatarUrl,
      );
      setAvatarPair(
        document.getElementById('sidebarAccountMiniAvatar'),
        document.getElementById('sidebarAccountMiniFallback'),
        st.avatarUrl,
      );
      setAvatarPair(
        document.getElementById('sidebarAccountPopoverAvatar'),
        document.getElementById('sidebarAccountPopoverAvatarFallback'),
        st.avatarUrl,
      );

      if (nameEl) nameEl.textContent = nick;
      if (subEl) subEl.textContent = subLine;
      if (btnFull) {
        btnFull.classList.add('is-signed-in');
        btnFull.setAttribute('data-tooltip', nick);
        btnFull.setAttribute('aria-label', `${nick} 계정 메뉴`);
      }
      if (btnMini) {
        btnMini.classList.add('is-signed-in');
        btnMini.setAttribute('data-tooltip', nick);
        btnMini.setAttribute('aria-label', `${nick} 계정 메뉴`);
      }
      if (popNick) popNick.textContent = nick;
      if (popSub) popSub.textContent = identityText;
      if (popEditBtn) popEditBtn.style.display = canAdmin ? '' : 'none';
      if (popManageLink) {
        if (safeManage) {
          popManageLink.href = safeManage;
          popManageLink.style.display = '';
        } else {
          popManageLink.style.display = 'none';
        }
      }
      if (popLogoutDiv) popLogoutDiv.style.display = canAdmin ? '' : 'none';
      if (popLogoutBtn) popLogoutBtn.style.display = canAdmin ? '' : 'none';
    } else {
      closeSidebarAccountPopover();
      setAvatarPair(
        document.getElementById('sidebarAccountAvatar'),
        document.getElementById('sidebarAccountAvatarFallback'),
        null,
      );
      setAvatarPair(
        document.getElementById('sidebarAccountMiniAvatar'),
        document.getElementById('sidebarAccountMiniFallback'),
        null,
      );
      if (nameEl) nameEl.textContent = '간편 로그인';
      if (subEl) subEl.textContent = '부가 기능 연결';
      if (btnFull) {
        btnFull.classList.remove('is-signed-in');
        btnFull.setAttribute('data-tooltip', '간편 로그인');
        btnFull.setAttribute('aria-label', '간편 로그인');
      }
      if (btnMini) {
        btnMini.classList.remove('is-signed-in');
        btnMini.setAttribute('data-tooltip', '간편 로그인');
        btnMini.setAttribute('aria-label', '간편 로그인');
      }
    }
  }

  function renderAccountSettingsSection(status) {
    const rowTitleEl = document.getElementById('accountStatusRowTitle');
    const signedOutTextEl = document.getElementById('accountSignedOutText');
    const identityDisplayEl = document.getElementById('accountIdentityDisplay');
    const avatarEl = document.getElementById('accountStatusAvatar');
    const avatarFallbackEl = document.getElementById('accountStatusAvatarFallback');
    const labelEl = document.getElementById('accountStatusLabelText');
    const connectBtn = document.getElementById('btnAccountConnect');
    const inlineEl = document.getElementById('accountLoginInline');
    const logoutBtn = document.getElementById('btnAccountLogout');
    const manageLink = document.getElementById('linkAccountManage');
    const nickRow = document.getElementById('rowAccountNickname');
    const nickInput = document.getElementById('inputAccountNickname');
    const backupRow = document.getElementById('rowAccountSettingsBackup');

    const st = status || { signedIn: false, provider: null, label: '', nickname: '', emailMasked: '', avatarUrl: null, offline: false };
    const canAdmin = !(global.PaperdanaCore && typeof global.PaperdanaCore.hasCapability === 'function')
      || global.PaperdanaCore.hasCapability('system_admin');

    renderSidebarAccountSlot(st, canAdmin);
    if (!labelEl) return;

    if (st.signedIn) {
      if (rowTitleEl) rowTitleEl.textContent = '로그인 계정';
      if (signedOutTextEl) signedOutTextEl.style.display = 'none';
      if (connectBtn) connectBtn.style.display = 'none';
      if (inlineEl) inlineEl.style.display = 'none';
      if (identityDisplayEl) identityDisplayEl.style.display = '';
      if (logoutBtn) logoutBtn.style.display = canAdmin ? '' : 'none';
      setAvatarPair(avatarEl, avatarFallbackEl, st.avatarUrl);
      labelEl.textContent = formatProviderIdentity(st);
      if (nickRow) nickRow.style.display = canAdmin ? '' : 'none';
      if (backupRow) backupRow.style.display = canAdmin ? '' : 'none';
      if (nickInput && document.activeElement !== nickInput) {
        nickInput.value = st.nickname || st.label || '';
      }
      if (manageLink) {
        const safeManage = resolveManageUrl(st.manageUrl);
        if (safeManage) {
          manageLink.href = safeManage;
          manageLink.style.display = '';
        } else {
          manageLink.style.display = 'none';
        }
      }
    } else {
      if (identityDisplayEl) identityDisplayEl.style.display = 'none';
      setAvatarPair(avatarEl, avatarFallbackEl, null);
      labelEl.textContent = '';
      if (nickRow) nickRow.style.display = 'none';
      if (backupRow) backupRow.style.display = 'none';
      if (nickInput) nickInput.value = '';
      if (manageLink) manageLink.style.display = 'none';
      if (activeLoginSession) {
        if (connectBtn) connectBtn.style.display = 'none';
        if (signedOutTextEl) signedOutTextEl.style.display = 'none';
        if (inlineEl) inlineEl.style.display = 'grid';
      } else {
        if (rowTitleEl) rowTitleEl.textContent = '로그인 상태';
        if (inlineEl) inlineEl.style.display = 'none';
        if (connectBtn) connectBtn.style.display = canAdmin ? '' : 'none';
        if (signedOutTextEl) signedOutTextEl.style.display = canAdmin ? 'none' : '';
      }
    }
  }

  let lastSyncRequestedAt = 0;
  let pendingManageReturnSync = false;

  function formatBackupTimestamp(tsSec) {
    const n = Number(tsSec);
    if (!Number.isFinite(n) || n <= 0) return '';
    const d = new Date(n * 1000);
    const yyyy = d.getFullYear();
    const mm = String(d.getMonth() + 1).padStart(2, '0');
    const dd = String(d.getDate()).padStart(2, '0');
    const hh = String(d.getHours()).padStart(2, '0');
    const min = String(d.getMinutes()).padStart(2, '0');
    return `${yyyy}.${mm}.${dd} ${hh}:${min}`;
  }

  async function refreshSettingsBackupMeta() {
    const metaEl = document.getElementById('accountBackupMetaText');
    const restoreBtn = document.getElementById('btnAccountBackupRestore');
    if (!metaEl && !restoreBtn) return null;
    if (!cachedStatus || !cachedStatus.signedIn) {
      if (metaEl) metaEl.textContent = '백업 없음';
      if (restoreBtn) restoreBtn.disabled = true;
      return null;
    }
    try {
      const res = await fetch('/api/account/settings-backup/meta', { cache: 'no-store' });
      const data = await parseJsonSafe(res);
      if (!res.ok || data.offline) {
        if (metaEl) metaEl.textContent = '오프라인';
        if (restoreBtn) restoreBtn.disabled = true;
        return data;
      }
      if (data.exists) {
        const tsStr = formatBackupTimestamp(data.updatedAt);
        const ver = data.appVersion ? `(v${data.appVersion})` : '';
        if (metaEl) metaEl.textContent = [tsStr, ver].filter(Boolean).join(' ') || '백업 있음';
        if (restoreBtn) restoreBtn.disabled = false;
      } else {
        if (metaEl) metaEl.textContent = '백업 없음';
        if (restoreBtn) restoreBtn.disabled = true;
      }
      return data;
    } catch (_e) {
      if (metaEl) metaEl.textContent = '확인 불가';
      if (restoreBtn) restoreBtn.disabled = true;
      return null;
    }
  }

  function hasSystemAdminCapability() {
    return !(global.PaperdanaCore && typeof global.PaperdanaCore.hasCapability === 'function')
      || global.PaperdanaCore.hasCapability('system_admin');
  }

  function syncAuthCapabilities() {
    renderAccountSettingsSection(cachedStatus);
  }

  async function refreshAccountSettingsUI(opts) {
    const doSync = Boolean(!opts || opts.sync !== false);
    if (doSync) lastSyncRequestedAt = Date.now();
    const st = await getStatus({ sync: doSync });
    renderAccountSettingsSection(st);
    if (st && st.signedIn && doSync) {
      refreshSettingsBackupMeta().catch(() => { /* ignore */ });
    }
    return st;
  }

  function initAccountSettingsUI() {
    bindLoginModalListeners();
    if (settingsBound) return;
    settingsBound = true;

    const connectBtn = document.getElementById('btnAccountConnect');
    const logoutBtn = document.getElementById('btnAccountLogout');
    const saveNickBtn = document.getElementById('btnSaveAccountNickname');
    const nickInput = document.getElementById('inputAccountNickname');
    const backupSaveBtn = document.getElementById('btnAccountBackupSave');
    const backupRestoreBtn = document.getElementById('btnAccountBackupRestore');

    const btnSidebarFull = document.getElementById('btnSidebarAccount');
    const btnSidebarMini = document.getElementById('btnSidebarAccountMini');
    const pop = document.getElementById('sidebarAccountPopover');
    const popEditBtn = document.getElementById('btnPopoverEditNickname');
    const popManageLink = document.getElementById('btnPopoverManageAccount');
    const popLogoutBtn = document.getElementById('btnPopoverLogout');

    const startLoginFromSettings = () => {
      openLoginModal({ autoOpen: true }).catch((err) => {
        if (typeof global.showToast === 'function') {
          global.showToast((err && err.message) || '간편 로그인을 시작하지 못했습니다.', 'error');
        }
      });
    };

    if (saveNickBtn && nickInput) {
      const doSaveNick = async () => {
        saveNickBtn.disabled = true;
        try {
          const res = await updateNickname(nickInput.value);
          if (res && res.ok) {
            if (typeof global.showToast === 'function') global.showToast('닉네임을 변경했습니다.', 'success');
          } else if (typeof global.showToast === 'function') {
            global.showToast((res && res.msg) || '닉네임 변경에 실패했습니다.', 'error');
          }
        } finally {
          saveNickBtn.disabled = false;
        }
      };
      saveNickBtn.addEventListener('click', doSaveNick);
      nickInput.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          doSaveNick();
        }
      });
    }

    if (connectBtn) {
      connectBtn.addEventListener('click', startLoginFromSettings);
    }

    if (logoutBtn) {
      logoutBtn.addEventListener('click', triggerLogoutConfirm);
    }

    if (backupSaveBtn) {
      backupSaveBtn.addEventListener('click', () => {
        if (typeof global.openSettingsBundleExportModal === 'function') {
          global.openSettingsBundleExportModal('cloud');
        }
      });
    }

    if (backupRestoreBtn) {
      backupRestoreBtn.addEventListener('click', () => {
        if (typeof global.openCloudSettingsBackupRestore === 'function') {
          global.openCloudSettingsBackupRestore();
        }
      });
    }

    if (btnSidebarFull) {
      btnSidebarFull.addEventListener('click', (e) => {
        e.stopPropagation();
        if (cachedStatus && cachedStatus.signedIn) {
          openSidebarAccountPopover(btnSidebarFull, false);
        } else if (hasSystemAdminCapability()) {
          focusAccountSettingsSection({ focusConnectBtn: true });
        } else {
          syncAuthCapabilities();
        }
      });
    }

    if (btnSidebarMini) {
      btnSidebarMini.addEventListener('click', (e) => {
        e.stopPropagation();
        if (cachedStatus && cachedStatus.signedIn) {
          openSidebarAccountPopover(btnSidebarMini, true);
        } else if (hasSystemAdminCapability()) {
          focusAccountSettingsSection({ focusConnectBtn: true });
        } else {
          syncAuthCapabilities();
        }
      });
    }

    if (popEditBtn) {
      popEditBtn.addEventListener('click', () => {
        closeSidebarAccountPopover();
        if (typeof global.openSettingsModal === 'function') {
          global.openSettingsModal('panelServer');
        }
        setTimeout(() => {
          const sec = document.getElementById('sectionPaperdanaAccount');
          const inp = document.getElementById('inputAccountNickname');
          if (sec && typeof sec.scrollIntoView === 'function') {
            sec.scrollIntoView({ behavior: 'smooth', block: 'start' });
          }
          if (inp) {
            inp.focus();
            if (typeof inp.select === 'function') inp.select();
          }
        }, 120);
      });
    }

    const manageLink = document.getElementById('linkAccountManage');
    if (manageLink) {
      manageLink.addEventListener('click', () => {
        pendingManageReturnSync = true;
      });
    }

    if (popManageLink) {
      popManageLink.addEventListener('click', () => {
        pendingManageReturnSync = true;
        closeSidebarAccountPopover();
      });
    }

    const syncOnReturnIfNeeded = () => {
      if (!cachedStatus || !cachedStatus.signedIn) return;
      const now = Date.now();
      if (pendingManageReturnSync || (now - lastSyncRequestedAt) >= 2000) {
        pendingManageReturnSync = false;
        refreshAccountSettingsUI({ sync: true }).catch(() => { /* ignore */ });
      }
    };
    window.addEventListener('focus', syncOnReturnIfNeeded);
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') syncOnReturnIfNeeded();
    });

    if (popLogoutBtn) {
      popLogoutBtn.addEventListener('click', () => {
        closeSidebarAccountPopover();
        triggerLogoutConfirm();
      });
    }

    if (global.ContextMenu && typeof global.ContextMenu.registerPopoverCloser === 'function') {
      global.ContextMenu.registerPopoverCloser(closeSidebarAccountPopover);
    }

    document.addEventListener('pointerdown', (e) => {
      if (!popoverOpenAnchor || !pop || pop.style.display === 'none') return;
      if (pop.contains(e.target) || popoverOpenAnchor.contains(e.target)) return;
      closeSidebarAccountPopover();
    });
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && popoverOpenAnchor) {
        closeSidebarAccountPopover();
      }
    });
    window.addEventListener('resize', () => {
      if (popoverOpenAnchor) closeSidebarAccountPopover();
    });
    document.addEventListener('paperdana:auth-capabilities-changed', syncAuthCapabilities);

    // Populate sidebar account slot immediately from local cache, then background-sync from central server
    refreshAccountSettingsUI({ sync: false })
      .then((st) => {
        if (st && st.signedIn) {
          return refreshAccountSettingsUI({ sync: true });
        }
        return st;
      })
      .catch(() => { /* ignore offline startup */ });
  }

  global.PaperdanaAccount = {
    getStatus,
    startLogin,
    pollLogin,
    logout,
    updateNickname,
    getEntitlements,
    refreshEntitlements,
    redeemPromoKey,
    openCheckout,
    getCurrencyWallet,
    checkinCurrency,
    claimCurrencyReward,
    exchangeCurrency,
    openLoginModal,
    closeLoginModal,
    onAccountChange,
    onEntitlementChange,
    onCurrencyChange,
    initAccountSettingsUI,
    refreshAccountSettingsUI,
    syncAuthCapabilities,
    refreshSettingsBackupMeta,
  };
})(window);
