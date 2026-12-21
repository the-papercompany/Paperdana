/**
 * Paperdana PDF.js Bridge
 * - Intercepts save/download actions and routes them to Paperdana backend: PUT /api/papers/{paper_id}/pdf
 * - Binds Ctrl+S / Cmd+S inside PDF.js viewer
 * - Posts synchronization messages to parent window when embedded in iframe
 * - Provides non-intrusive toast notifications for standalone new-tab reading
 */
(function () {
  function getPaperIdFromUrl() {
    try {
      const params = new URLSearchParams(window.location.search);
      const fileUrl = params.get('file');
      if (!fileUrl) return null;
      const match = fileUrl.match(/\/api\/papers\/(\d+)\/view/);
      return match ? match[1] : null;
    } catch (e) {
      return null;
    }
  }

  function getLibraryIdFromUrl() {
    try {
      const params = new URLSearchParams(window.location.search);
      const direct = (params.get('lib') || '').trim();
      if (direct) return direct;
      const fileUrl = params.get('file') || '';
      if (fileUrl && fileUrl.includes('?')) {
        const inner = new URLSearchParams(fileUrl.slice(fileUrl.indexOf('?') + 1));
        const fromFile = (inner.get('lib') || '').trim();
        if (fromFile) return fromFile;
      }
    } catch (_) {}
    return '';
  }

  const paperId = getPaperIdFromUrl();
  const viewerLibraryId = getLibraryIdFromUrl();
  if (!paperId) {
    // If not a Paperdana paper view, don't interfere
    return;
  }

  // ---------------------------------------------------------------------------
  // 부모 앱 사이드바와 동일한 질감(data-texture / data-texture-chrome / --bg-texture-*)
  // 실시간 동기화: 헤더(#toolbarContainer) 및 좌측 사이드바(#viewsManager) 적용
  // ---------------------------------------------------------------------------
  let parentTextureObserver = null;
  let parentBodyClassObserver = null;
  let pendingDeferredResize = false;
  let deferredResizeFallbackTimer = null;

  function isParentSidebarTransitioning() {
    try {
      if (!window.parent || window.parent === window) return false;
      const pBody = window.parent.document && window.parent.document.body;
      return !!(pBody && pBody.classList && pBody.classList.contains('sidebar-transitioning'));
    } catch (_) {
      return false;
    }
  }
  function syncTextureFromParent() {
    try {
      if (!window.parent || window.parent === window) return;
      const pHtml = window.parent.document && window.parent.document.documentElement;
      const myHtml = document.documentElement;
      if (!pHtml || !myHtml) return;

      ['data-texture', 'data-texture-chrome', 'data-texture-strength'].forEach((attr) => {
        const val = pHtml.getAttribute(attr);
        if (val !== null) myHtml.setAttribute(attr, val);
        else myHtml.removeAttribute(attr);
      });

      const parentVaultReadOnly = Boolean(
        (window.parent.libraryState && window.parent.libraryState.current && window.parent.libraryState.current.read_only)
        || (window.parent.state && window.parent.state.isReadOnly)
      );
      const parentUploadBlocked = pHtml.getAttribute('data-can-upload-pdf') === '0';
      if (parentUploadBlocked || parentVaultReadOnly) {
        myHtml.setAttribute('data-pdf-readonly', '1');
      } else if (pHtml.hasAttribute('data-remote-role') || new URLSearchParams(window.location.search).get('paperdana_readonly') !== '1') {
        myHtml.removeAttribute('data-pdf-readonly');
      }

      const cs = window.parent.getComputedStyle(pHtml);
      ['--bg-texture-image', '--bg-texture-opacity', '--bg-texture-strength', '--bg-texture-blend'].forEach((prop) => {
        const val = cs.getPropertyValue(prop).trim();
        if (val) myHtml.style.setProperty(prop, val);
        else myHtml.style.removeProperty(prop);
      });
    } catch (_) {}
  }

  function bindParentTextureObserver() {
    syncTextureFromParent();
    try {
      if (!window.parent || window.parent === window) return;
      const pHtml = window.parent.document && window.parent.document.documentElement;
      if (!pHtml || typeof MutationObserver !== 'function') return;
      if (parentTextureObserver) parentTextureObserver.disconnect();
      parentTextureObserver = new MutationObserver(() => {
        syncTextureFromParent();
        requestAnimationFrame(syncTextureFromParent);
      });
      parentTextureObserver.observe(pHtml, {
        attributes: true,
        attributeFilter: ['data-texture', 'data-texture-chrome', 'data-texture-strength', 'data-theme', 'data-theme-style', 'data-can-upload-pdf', 'data-viewer-readonly', 'data-remote-role'],
      });
      window.addEventListener('pagehide', () => {
        try { if (parentTextureObserver) parentTextureObserver.disconnect(); } catch (_) {}
      }, { once: true });
    } catch (_) {}
  }
  bindParentTextureObserver();

  // FE-06: 단독 새 탭 모드(부모 iframe 없음)에서 저장된 토큰/디바이스 헤더 준비 및 /api/auth/status 읽기 전용 프로브
  function getStandaloneAuthHeaders() {
    const out = {};
    try {
      const tok = sessionStorage.getItem('paperdana_admin_token') || '';
      if (tok) out['Authorization'] = `Bearer ${tok}`;
    } catch (_) {}
    try {
      const devId = localStorage.getItem('paperdana_device_id') || '';
      if (devId) out['X-Paperdana-Device-Id'] = devId;
    } catch (_) {}
    if (viewerLibraryId) {
      out['X-Paperdana-Library-Id'] = encodeURIComponent(viewerLibraryId);
    }
    return out;
  }

  function initStandaloneAuthProbe() {
    if (window.parent && window.parent !== window) return;
    try {
      fetch('/api/auth/status', {
        credentials: 'include',
        headers: getStandaloneAuthHeaders(),
      })
        .then((res) => (res.ok ? res.json() : null))
        .then((data) => {
          if (!data || typeof data !== 'object') return;
          const canUpload = (data.is_local || data.is_admin)
            ? true
            : (data.capabilities && typeof data.capabilities.upload_pdf === 'boolean'
              ? data.capabilities.upload_pdf
              : !data.viewer_readonly);
          if (!canUpload) {
            document.documentElement.setAttribute('data-pdf-readonly', '1');
          }
        })
        .catch(() => {});
    } catch (_) {}
  }
  initStandaloneAuthProbe();

  function getBaseHashFromUrl() {
    try {
      const params = new URLSearchParams(window.location.search);
      return params.get('base_hash') || null;
    } catch (e) {
      return null;
    }
  }

  let currentBaseHash = getBaseHashFromUrl();

  // ---------------------------------------------------------------------------
  // 좌측 사이드바(페이지 관리) 자동 열림 차단
  // ---------------------------------------------------------------------------
  // PDF.js 가 사이드바를 스스로 여는 경로는 두 가지뿐이다.
  //   ① ViewHistory 복원 — localStorage["pdfjs.history"] 에 파일 지문별로
  //      저장된 sidebarView (viewer.mjs:19762-19767)
  //   ② PDF 카탈로그의 /PageMode — UseThumbs / UseOutlines 등
  //      (viewer.mjs:19775-19777)
  // 두 경로 모두 `sidebarView === SidebarView.UNKNOWN` 일 때만 발동하므로,
  // sidebarViewOnLoad 를 NONE(0) 으로 고정하면 둘 다 무력화된다.
  //   → ① 에서 stored.sidebarView 를 덮어쓰지 않고,
  //   → ② 의 pageMode 폴백도 UNKNOWN 이 아니라서 건너뛰며,
  //   → ViewsManager.setInitialView(0) 은 "열지 않고 반환"한다
  //      (viewer.mjs:18565-18568).
  //
  // 주의: pagemode 해시 파라미터를 URL 에 붙이는 방식은 반대 효과(강제 열기)라
  // 쓸 수 없고, 이 버전의 viewer.mjs 는 쿼리스트링으로 AppOptions 를 받지
  // 않는다(run() 이 query 에서 읽는 값은 file 하나뿐). 따라서 옵션 API 로
  // 직접 지정한다.
  //
  // 실행 시점: viewer.html 에서 이 스크립트는 viewer.mjs **다음** 모듈이라
  // window.PDFViewerApplicationOptions 는 이미 존재한다. 값이 실제로 읽히는
  // setDocument 는 PDF 네트워크 로딩 이후이므로 여기서 지정하면 충분하다.
  // 사용자가 툴바에서 직접 여는 것은 막지 않는다.
  //
  // sidebarViewOnLoad 는 OptionKind.PREFERENCE 에도 속해서, pdfjs.preferences
  // 복원(BasePreferences)이 localStorage 값을 되돌려 놓을 수 있다. 그래서
  // 복원이 끝난 initializedPromise 뒤에 한 번 더 확정한다(값이 같아 멱등).
  // 즉시 호출은 initializedPromise 를 못 쓰는 경우의 폴백이다.
  // 서버가 viewer.html 에 주입한 내용 해시(&h=) 기반 워커 URL 을 PDF.js 에 적용한다.
  // modulepreload 링크와 동일한 URL 로 일치시켜 2.2 MB 워커의 immutable 캐시 적중과
  // PDF.js 업그레이드 시 즉시 캐시 무효화를 동시에 보장한다.
  try {
    const workerSrc = document.documentElement && document.documentElement.dataset && document.documentElement.dataset.pdfWorkerSrc;
    const appOptions = window.PDFViewerApplicationOptions;
    if (workerSrc && appOptions && typeof appOptions.set === 'function') {
      appOptions.set('workerSrc', workerSrc);
    }
  } catch (e) {}

  function forceSidebarClosed() {
    try {
      const appOptions = window.PDFViewerApplicationOptions;
      if (appOptions && typeof appOptions.set === 'function') {
        appOptions.set('sidebarViewOnLoad', 0);
      }
    } catch (e) {}
  }

  let hasInitializedPromise = false;
  try {
    const viewerApp = window.PDFViewerApplication;
    if (viewerApp && viewerApp.initializedPromise) {
      hasInitializedPromise = true;
      viewerApp.initializedPromise.then(forceSidebarClosed).catch(() => {});
    }
  } catch (e) {}
  if (!hasInitializedPromise) {
    forceSidebarClosed();
  }

  let isSaving = false;
  let forceNextSave = false;
  let lastStandaloneSaveBlob = null;
  let lastStandaloneSaveFilename = '';
  let standaloneDownloadFn = null;

  // ---------------------------------------------------------------------------
  // L1 Guard: BroadcastChannel & Dynamic Conflict Notice Banner
  // ---------------------------------------------------------------------------
  let pdfChannel = null;
  function showConflictNoticeBanner(message) {
    let banner = document.getElementById('paperdana-conflict-banner');
    if (!banner) {
      banner = document.createElement('div');
      banner.id = 'paperdana-conflict-banner';
      banner.style.cssText = [
        'position: fixed',
        'top: 36px',
        'left: 50%',
        'transform: translateX(-50%)',
        'z-index: 100003',
        'padding: 8px 16px',
        'border-radius: 6px',
        'font-size: 13px',
        'font-weight: 500',
        'color: #fdf6e3',
        'background-color: #cb4b16',
        'box-shadow: 0 4px 14px rgba(0,0,0,0.25)',
        'display: flex',
        'align-items: center',
        'gap: 10px',
        'pointer-events: auto',
        'font-family: var(--font-sans, "Pretendard", "Outfit", -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif)'
      ].join(';');

      const textSpan = document.createElement('span');
      textSpan.id = 'paperdana-conflict-banner-text';
      banner.appendChild(textSpan);

      const reloadBtn = document.createElement('button');
      reloadBtn.type = 'button';
      reloadBtn.textContent = '최신본 다시 열기';
      reloadBtn.style.cssText = [
        'background: rgba(253, 246, 227, 0.2)',
        'border: 1px solid rgba(253, 246, 227, 0.4)',
        'color: #fdf6e3',
        'padding: 3px 8px',
        'border-radius: 4px',
        'font-size: 12px',
        'cursor: pointer'
      ].join(';');
      reloadBtn.onclick = () => {
        window.location.reload();
      };
      banner.appendChild(reloadBtn);

      const closeBtn = document.createElement('button');
      closeBtn.type = 'button';
      closeBtn.textContent = '✕';
      closeBtn.style.cssText = [
        'background: transparent',
        'border: none',
        'color: #fdf6e3',
        'font-size: 14px',
        'cursor: pointer',
        'padding: 0 4px'
      ].join(';');
      closeBtn.onclick = () => {
        banner.style.display = 'none';
      };
      banner.appendChild(closeBtn);

      document.body.appendChild(banner);
    }

    const tSpan = document.getElementById('paperdana-conflict-banner-text');
    if (tSpan) tSpan.textContent = message || '다른 창에서 이 논문이 수정되었습니다.';
    banner.style.display = 'flex';
  }

  function showPermissionDeniedBanner(message) {
    let banner = document.getElementById('paperdana-perm-denied-banner');
    if (!banner) {
      banner = document.createElement('div');
      banner.id = 'paperdana-perm-denied-banner';
      banner.style.cssText = [
        'position: fixed',
        'top: 36px',
        'left: 50%',
        'transform: translateX(-50%)',
        'z-index: 100003',
        'padding: 8px 16px',
        'border-radius: 6px',
        'font-size: 13px',
        'font-weight: 500',
        'color: #fdf6e3',
        'background-color: #b58900',
        'box-shadow: 0 4px 14px rgba(0,0,0,0.28)',
        'display: flex',
        'align-items: center',
        'gap: 10px',
        'pointer-events: auto',
        'font-family: var(--font-sans, "Pretendard", "Outfit", -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif)'
      ].join(';');

      const textSpan = document.createElement('span');
      textSpan.id = 'paperdana-perm-denied-text';
      banner.appendChild(textSpan);

      const downloadBtn = document.createElement('button');
      downloadBtn.type = 'button';
      downloadBtn.textContent = '이 기기에 PDF 내려받기';
      downloadBtn.style.cssText = [
        'background: rgba(253, 246, 227, 0.2)',
        'border: 1px solid rgba(253, 246, 227, 0.45)',
        'color: #fdf6e3',
        'padding: 3px 8px',
        'border-radius: 4px',
        'font-size: 12px',
        'cursor: pointer'
      ].join(';');
      downloadBtn.addEventListener('click', () => {
        if (!lastStandaloneSaveBlob) return;
        const fname = lastStandaloneSaveFilename || `paper_${paperId}.pdf`;
        if (typeof standaloneDownloadFn === 'function') {
          standaloneDownloadFn(lastStandaloneSaveBlob, '', fname);
        } else {
          const url = URL.createObjectURL(lastStandaloneSaveBlob);
          const a = document.createElement('a');
          a.href = url;
          a.download = fname;
          document.body.appendChild(a);
          a.click();
          a.remove();
          setTimeout(() => URL.revokeObjectURL(url), 5000);
        }
      });
      banner.appendChild(downloadBtn);

      const closeBtn = document.createElement('button');
      closeBtn.type = 'button';
      closeBtn.textContent = '닫기';
      closeBtn.style.cssText = [
        'background: transparent',
        'border: none',
        'color: #fdf6e3',
        'padding: 2px 6px',
        'font-size: 12px',
        'cursor: pointer',
        'opacity: 0.85'
      ].join(';');
      closeBtn.addEventListener('click', () => { banner.style.display = 'none'; });
      banner.appendChild(closeBtn);

      document.body.appendChild(banner);
    }
    const textEl = banner.querySelector('#paperdana-perm-denied-text');
    if (textEl) {
      textEl.textContent = message || '저장 권한이 없어 서버에 저장하지 못했습니다.';
    }
    banner.style.display = 'flex';
  }

  function showAuthExpiredBanner() {
    let banner = document.getElementById('paperdana-auth-expired-banner');
    if (!banner) {
      banner = document.createElement('div');
      banner.id = 'paperdana-auth-expired-banner';
      banner.style.cssText = [
        'position: fixed',
        'top: 36px',
        'left: 50%',
        'transform: translateX(-50%)',
        'z-index: 100003',
        'padding: 8px 16px',
        'border-radius: 6px',
        'font-size: 13px',
        'font-weight: 500',
        'color: #fdf6e3',
        'background-color: #dc322f',
        'box-shadow: 0 4px 14px rgba(0,0,0,0.28)',
        'display: flex',
        'align-items: center',
        'gap: 10px',
        'pointer-events: auto',
        'font-family: var(--font-sans, "Pretendard", "Outfit", -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif)'
      ].join(';');

      const textSpan = document.createElement('span');
      textSpan.textContent = '로그인이 만료되어 서버에 저장하지 못했습니다.';
      banner.appendChild(textSpan);

      const loginBtn = document.createElement('button');
      loginBtn.type = 'button';
      loginBtn.textContent = '새 창에서 로그인';
      loginBtn.style.cssText = [
        'background: rgba(253, 246, 227, 0.2)',
        'border: 1px solid rgba(253, 246, 227, 0.45)',
        'color: #fdf6e3',
        'padding: 3px 8px',
        'border-radius: 4px',
        'font-size: 12px',
        'cursor: pointer'
      ].join(';');
      loginBtn.addEventListener('click', () => {
        window.open('/', '_blank', 'noopener');
      });
      banner.appendChild(loginBtn);

      const downloadBtn = document.createElement('button');
      downloadBtn.type = 'button';
      downloadBtn.textContent = '이 기기에 PDF 내려받기';
      downloadBtn.style.cssText = [
        'background: rgba(253, 246, 227, 0.2)',
        'border: 1px solid rgba(253, 246, 227, 0.45)',
        'color: #fdf6e3',
        'padding: 3px 8px',
        'border-radius: 4px',
        'font-size: 12px',
        'cursor: pointer'
      ].join(';');
      downloadBtn.addEventListener('click', () => {
        if (!lastStandaloneSaveBlob) return;
        const fname = lastStandaloneSaveFilename || `paper_${paperId}.pdf`;
        if (typeof standaloneDownloadFn === 'function') {
          standaloneDownloadFn(lastStandaloneSaveBlob, '', fname);
        } else {
          const url = URL.createObjectURL(lastStandaloneSaveBlob);
          const a = document.createElement('a');
          a.href = url;
          a.download = fname;
          document.body.appendChild(a);
          a.click();
          a.remove();
          setTimeout(() => URL.revokeObjectURL(url), 1000);
        }
      });
      banner.appendChild(downloadBtn);

      const closeBtn = document.createElement('button');
      closeBtn.type = 'button';
      closeBtn.textContent = '✕';
      closeBtn.style.cssText = [
        'background: transparent',
        'border: none',
        'color: #fdf6e3',
        'font-size: 14px',
        'cursor: pointer',
        'padding: 0 4px'
      ].join(';');
      closeBtn.addEventListener('click', () => {
        banner.style.display = 'none';
      });
      banner.appendChild(closeBtn);

      document.body.appendChild(banner);
    }
    banner.style.display = 'flex';
  }

  try {
    if (typeof BroadcastChannel !== 'undefined' && paperId) {
      pdfChannel = new BroadcastChannel(`paperdana-pdf-${paperId}`);
      pdfChannel.onmessage = (evt) => {
        const msg = evt.data;
        if (!msg || typeof msg !== 'object') return;
        if (msg.type === 'pdf_saved') {
          if (msg.file_hash) {
            currentBaseHash = msg.file_hash;
          }
          showConflictNoticeBanner('다른 창에서 이 논문이 저장되었습니다.');
        }
      };
    }
  } catch (e) {
    console.warn('[PDF BroadcastChannel init error]', e);
  }

  // ---------------------------------------------------------------------------
  // 1-1 / 1-2 / 1-6: 토스트 — 부모 위임 + 폴백
  // ---------------------------------------------------------------------------
  // 부모(데스크톱·모바일 앱)에는 이미 통합 토스트 시스템이 있고 저장 결과도
  // paperdana:pdf_saved / pdf_save_error 메시지로 부모가 받아 표시한다.
  // iframe 이 진행 중 토스트나 완료 토스트를 따로 그리면 위치·규격이 다른
  // 2중 토스트가 겹쳐 보이므로, 부모가 표시를 담당할 수 있으면 iframe 은
  // 아무 토스트도 그리지 않는다(새 탭 단독 열기일 때만 폴백 표시).
  function canParentToast() {
    try {
      if (!window.parent || window.parent === window) return false;
      if (typeof window.parent.showToast === 'function') return true;
      if (window.parent.MobileApp && typeof window.parent.MobileApp.showMobileToast === 'function') return true;
      return false;
    } catch (e) {
      // cross-origin 이면 접근 자체가 throw 된다.
      return false;
    }
  }

  let viewerToastTimer = null;

  function showViewerToast(msg, isSuccess = true) {
    if (canParentToast()) return;

    let toast = document.getElementById('paperdana-viewer-toast');
    if (!toast) {
      toast = document.createElement('div');
      toast.id = 'paperdana-viewer-toast';
      toast.style.cssText = [
        'position: fixed',
        'bottom: 24px',
        'right: 24px',
        'padding: 10px 18px',
        'border-radius: 8px',
        // 1-2: PDF.js 내부 최상위 레이어는 #loadingBar 의 z-index 100000 이고
        // (viewer.css:7109), 편집기 오버레이는 100001 이다. 폴백은 로딩 바를
        // 덮어야 저장 완료가 보이므로 그 위에 둔다. iframe 내부 문서이므로
        // 부모의 전역 스케일과는 무관하다.
        'z-index: 100002',
        'font-weight: 500',
        'font-size: 13px',
        'box-shadow: 0 4px 16px rgba(0,0,0,0.25)',
        'transition: all 0.25s ease',
        // 1-6: system-ui 하드코딩 대신 앱 토큰을 우선 사용하고,
        // iframe 은 부모 CSS 변수를 상속받지 못하므로 폴백 체인을 남긴다.
        'font-family: var(--font-sans, "Pretendard", "Outfit", -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif)',
        'pointer-events: none',
        'opacity: 0',
        'transform: translateY(10px)'
      ].join(';');
      document.body.appendChild(toast);
    }
    if (viewerToastTimer) {
      clearTimeout(viewerToastTimer);
      viewerToastTimer = null;
    }
    toast.textContent = msg;
    // Solarized 팔레트에 맞춘 상태색. Tailwind 기본값(#10b981/#ef4444)은
    // 앱 토큰과 어긋나므로 green/red 계열을 Solarized 로 맞춘다.
    toast.style.backgroundColor = isSuccess ? '#859900' : '#dc322f';
    toast.style.color = '#fdf6e3';
    toast.style.opacity = '1';
    toast.style.transform = 'translateY(0)';
    viewerToastTimer = setTimeout(() => {
      toast.style.opacity = '0';
      toast.style.transform = 'translateY(10px)';
      viewerToastTimer = null;
    }, 3200);
  }

  function setSavingButtonUI(saving) {
    try {
      const btn = document.getElementById('downloadButton');
      if (btn) {
        btn.classList.toggle('is-paperdana-saving', Boolean(saving));
        btn.setAttribute('aria-busy', saving ? 'true' : 'false');
      }
    } catch (_) {}
  }

  function isPdfViewerReadOnly() {
    try {
      if (document.documentElement.getAttribute('data-pdf-readonly') === '1') return true;
      if (window.parent && window.parent !== window && typeof window.parent.hasCapability === 'function') {
        return !window.parent.hasCapability('upload_pdf');
      }
    } catch (_) {}
    return false;
  }

  async function saveAnnotatedPdfToServer(data, filename) {
    if (isPdfViewerReadOnly()) {
      showViewerToast('열람자 권한에서는 PDF 주석을 저장할 수 없습니다.', false);
      return false;
    }
    if (isSaving) return false;
    isSaving = true;
    window.paperdanaIsSavingPdf = true;
    setSavingButtonUI(true);
    let savedOk = false;

    showViewerToast('PDF 주석 저장 중...', true);
    try {
      const targetOrigin = (window.location && window.location.origin && window.location.origin !== 'null') ? window.location.origin : '*';
      if (window.parent && window.parent !== window) {
        window.parent.postMessage({
          type: 'paperdana:pdf_saving',
          paperId: parseInt(paperId, 10)
        }, targetOrigin);
      }
    } catch (_) {}

    try {
      let blob;
      if (data instanceof Blob) {
        blob = data;
      } else if (data instanceof Uint8Array || ArrayBuffer.isView(data)) {
        blob = new Blob([data], { type: 'application/pdf' });
      } else if (data instanceof ArrayBuffer) {
        blob = new Blob([data], { type: 'application/pdf' });
      } else {
        throw new Error('유효하지 않은 PDF 바이너리 형식입니다.');
      }

      const formData = new FormData();
      formData.append('file', blob, filename || 'annotated.pdf');

      const isForced = forceNextSave;
      forceNextSave = false;
      if (isForced) {
        formData.append('force', 'true');
      } else if (currentBaseHash) {
        formData.append('base_hash', currentBaseHash);
      }

      const headers = {};
      if (currentBaseHash && !isForced) {
        headers['X-Paperdana-Base-Hash'] = currentBaseHash;
      }
      try {
        const parentState = (window.parent && window.parent !== window && window.parent.state) ? window.parent.state : null;
        const parentLibId = (parentState && parentState.activeLibraryId) || '';
        const curLibId = viewerLibraryId || parentLibId || localStorage.getItem('paperdana_active_lib_id') || '';
        const sameAsParent = !viewerLibraryId || !parentLibId || viewerLibraryId === parentLibId;
        const curLibPath = sameAsParent
          ? ((parentState && parentState.activeLibraryPath) || localStorage.getItem('paperdana_active_lib_path') || '')
          : '';
        if (curLibId) headers['X-Paperdana-Library-Id'] = encodeURIComponent(String(curLibId).trim());
        if (curLibPath) headers['X-Paperdana-Library-Path'] = encodeURIComponent(String(curLibPath).trim());
      } catch (e) {}

      const hasParentFetch = (window.parent && window.parent !== window && typeof window.parent.paperdanaFetch === 'function');
      if (!hasParentFetch) {
        Object.assign(headers, getStandaloneAuthHeaders());
      }
      const fetcher = hasParentFetch
        ? window.parent.paperdanaFetch
        : fetch;
      const res = await fetcher(`/api/papers/${paperId}/pdf`, {
        method: 'PUT',
        credentials: 'include',
        headers,
        body: formData
      });

      const resData = await res.json().catch(() => ({}));
      if (res.status === 409 && resData && resData.error_code === 'LIBRARY_MISMATCH') {
        try {
          if (window.parent && window.parent !== window && typeof window.parent.handleLibraryMismatchConflict === 'function') {
            window.parent.handleLibraryMismatchConflict(resData);
          }
        } catch (e) {}
        throw new Error(resData.detail || '다른 창에서 활성 서재가 변경되어 저장이 차단되었습니다.');
      }
      if (res.status === 409 && resData && resData.error_code === 'PDF_STALE_BASE') {
        const targetOrigin = (window.location && window.location.origin && window.location.origin !== 'null') ? window.location.origin : '*';
        if (window.parent && window.parent !== window) {
          window.parent.postMessage({
            type: 'paperdana:pdf_conflict',
            paperId: parseInt(paperId, 10),
            base_hash: resData.base_hash || currentBaseHash,
            current_file_hash: resData.current_file_hash
          }, targetOrigin);
        } else {
          showConflictNoticeBanner('다른 창이나 기기에서 먼저 저장되어 주석 저장이 중단되었습니다.');
        }
        throw new Error('다른 기기 또는 창에서 파일이 먼저 변경되었습니다.');
      }
      if (!res.ok) {
        if (!window.parent || window.parent === window) {
          if (res.status === 401) {
            lastStandaloneSaveBlob = blob;
            lastStandaloneSaveFilename = filename || `paper_${paperId}.pdf`;
            showAuthExpiredBanner();
          } else if (res.status === 403) {
            lastStandaloneSaveBlob = blob;
            lastStandaloneSaveFilename = filename || `paper_${paperId}.pdf`;
            document.documentElement.setAttribute('data-pdf-readonly', '1');
            showPermissionDeniedBanner(resData.detail || '저장 권한이 없어 서버에 저장하지 못했습니다.');
          }
        }
        throw new Error(resData.detail || resData.message || `HTTP ${res.status} 오류`);
      }

      savedOk = true;

      if (resData.file_hash) {
        currentBaseHash = resData.file_hash;
      }

      try {
        if (pdfChannel) {
          pdfChannel.postMessage({
            type: 'pdf_saved',
            paperId: parseInt(paperId, 10),
            file_hash: currentBaseHash
          });
        }
      } catch (_) {}

      showViewerToast('✓ PDF 주석 저장됨', true);
      setDirtyState(false);
      try {
        const app = window.PDFViewerApplication;
        if (app) {
          delete app._annotationStorageModified;
          if (app.pdfDocument && app.pdfDocument.annotationStorage) {
            app.pdfDocument.annotationStorage.resetModified();
          }
        }
      } catch (e) {}

      // Notify parent window if embedded in iframe
      const targetOrigin = (window.location && window.location.origin && window.location.origin !== 'null') ? window.location.origin : '*';
      if (window.parent && window.parent !== window) {
        window.parent.postMessage({
          type: 'paperdana:pdf_saved',
          paperId: parseInt(paperId, 10),
          file_size: resData.file_size,
          file_hash: resData.file_hash,
          // 서버가 저장 직후 PDF를 다시 훑어 판정한 주석 유무(0/1).
          // 상세 뷰의 '파일 내 주석' 행을 새로고침 없이 갱신하는 데 쓴다.
          has_pdf_annotations: resData.has_pdf_annotations
        }, targetOrigin);
      }
    } catch (err) {
      console.error('[Paperdana Bridge Save Error]', err);
      showViewerToast(`✕ 저장 실패`, false);
      const targetOrigin = (window.location && window.location.origin && window.location.origin !== 'null') ? window.location.origin : '*';
      if (window.parent && window.parent !== window) {
        window.parent.postMessage({
          type: 'paperdana:pdf_save_error',
          paperId: parseInt(paperId, 10),
          error: err.message
        }, targetOrigin);
      }
    } finally {
      isSaving = false;
      window.paperdanaIsSavingPdf = false;
      setSavingButtonUI(false);
    }
    return savedOk;
  }

  // ---------------------------------------------------------------------------
  // 0-6: 테마 실시간 동기화 (PLAN-261019-PDFJS §0-6)
  // ---------------------------------------------------------------------------
  // 첫 페인트는 서버가 <html data-pdf-theme> 를 치환해 결정한다(FOUC 없음).
  // 그러나 리더를 열어둔 채 부모에서 테마를 바꾸면 iframe 은 옛 팔레트로 남는다.
  // 부모가 paperdana:theme_changed 를 보내면 dataset 만 갱신하면 되고,
  // pdfjs_theme.css 의 html[data-pdf-theme] 규칙이 즉시 재적용된다.
  const PDFJS_THEME_ALLOWLIST = ['light', 'dark'];
  const PDFJS_STYLE_ALLOWLIST = ['solarized', 'clean', 'obsidian', 'dana', 'latte'];

  function applyPdfTheme(themeId, styleId) {
    const root = document.documentElement;
    const nextTheme = PDFJS_THEME_ALLOWLIST.indexOf(themeId) !== -1 ? themeId : 'light';
    const nextStyle = PDFJS_STYLE_ALLOWLIST.indexOf(styleId) !== -1 ? styleId : (root.dataset.pdfStyle || 'solarized');
    if (root.dataset.pdfTheme === nextTheme && root.dataset.pdfStyle === nextStyle) return;

    // 밀도 프리셋 선택을 보존하기 위해 헬퍼 스타일(html)로 transition 을 잠깐 끈다.
    // 테마 변수는 색만 바꾸므로 transition 이 필요 없고, 오히려 색이 서서히
    // 번지는 인상을 준다.
    const prevTransition = root.style.transition;
    root.style.transition = 'none';
    root.dataset.pdfTheme = nextTheme;
    root.dataset.pdfStyle = nextStyle;
    // 강제 리플로우로 transition:none 을 확정한 뒤 원복한다.
    void root.offsetHeight;
    root.style.transition = prevTransition;
  }

  window.addEventListener('message', (event) => {
    if (event.origin !== window.location.origin) return;
    if (event.source !== window.parent) return;
    const data = event.data;
    if (!data || typeof data !== 'object') return;
    if (data.type === 'paperdana:theme_changed') {
      applyPdfTheme(data.theme, data.style);
    } else if (data.type === 'paperdana:toggle_toolbar') {
      if (data.open) {
        document.documentElement.dataset.mobileToolbar = 'open';
      } else {
        delete document.documentElement.dataset.mobileToolbar;
      }
    } else if (data.type === 'paperdana:force_save_pdf') {
      forceNextSave = true;
      const app = window.PDFViewerApplication;
      if (app && typeof app.downloadOrSave === 'function') {
        app.downloadOrSave();
      }
    }
  });

  let isDirty = false;
  let lastSavedSerializableHash = '';
  const SAVE_LABEL = '저장 (서버 원본에 덮어쓰기)';
  const SAVE_HINT = `${SAVE_LABEL} — Ctrl+S`;
  const SAVE_DIRTY_HINT = '저장되지 않은 주석 있음 — Ctrl+S로 저장';

  function getSerializableAnnotationState(app) {
    try {
      const targetApp = app || window.PDFViewerApplication;
      const storage = targetApp && targetApp.pdfDocument && targetApp.pdfDocument.annotationStorage;
      if (!storage || storage.size === 0) {
        return { hasChanges: false, hash: '' };
      }
      const ser = storage.serializable;
      const count = (ser && ser.map && typeof ser.map.size === 'number') ? ser.map.size : 0;
      const hash = (ser && typeof ser.hash === 'string') ? ser.hash : '';
      return {
        hasChanges: count > 0 && hash !== lastSavedSerializableHash,
        hash,
      };
    } catch (_) {
      return { hasChanges: Boolean(isDirty), hash: '' };
    }
  }

  function syncDirtyStateFromStorage(app) {
    const targetApp = app || window.PDFViewerApplication;
    const snap = getSerializableAnnotationState(targetApp);
    if (!snap.hasChanges && targetApp && targetApp._annotationStorageModified) {
      delete targetApp._annotationStorageModified;
    }
    setDirtyState(snap.hasChanges);
    return snap.hasChanges;
  }

  function syncSaveButtonDirtyUI() {
    const downloadBtn = document.getElementById('downloadButton');
    if (downloadBtn) {
      downloadBtn.classList.toggle('is-paperdana-dirty', Boolean(isDirty));
      const hint = isDirty ? SAVE_DIRTY_HINT : SAVE_HINT;
      downloadBtn.setAttribute('title', hint);
      downloadBtn.setAttribute('aria-label', hint);
    }
    const secDownloadBtn = document.getElementById('secondaryDownload');
    if (secDownloadBtn) {
      secDownloadBtn.classList.toggle('is-paperdana-dirty', Boolean(isDirty));
      secDownloadBtn.setAttribute('title', isDirty ? SAVE_DIRTY_HINT : SAVE_HINT);
    }
  }

  function setDirtyState(nextDirty) {
    isDirty = Boolean(nextDirty);
    syncSaveButtonDirtyUI();
  }

  // Suppress browser native beforeunload alert when embedded in Paperdana iframe
  if (window.parent && window.parent !== window) {
    window.addEventListener('beforeunload', (e) => {
      e.stopImmediatePropagation();
    }, true);
  }

  // Hook PDFViewerApplication once loaded
  function hookViewerApp() {
    const app = window.PDFViewerApplication;
    if (app && app.downloadManager && app.downloadManager.download) {
      if (!app._paperdanaHooked) {
        app._paperdanaHooked = true;
        const originalDownload = app.downloadManager.download.bind(app.downloadManager);
        standaloneDownloadFn = originalDownload;
        app.downloadManager.download = async function (data, url, filename) {
          if (data) {
            const preSaveSnap = getSerializableAnnotationState(app);
            const savedOk = await saveAnnotatedPdfToServer(data, filename);
            if (savedOk) {
              lastSavedSerializableHash = preSaveSnap.hash;
              const postSaveSnap = getSerializableAnnotationState(app);
              if (postSaveSnap.hash === preSaveSnap.hash) {
                isDirty = false;
                if (app._annotationStorageModified) delete app._annotationStorageModified;
              } else {
                isDirty = true;
              }
              syncSaveButtonDirtyUI();
            }
          } else {
            originalDownload(data, url, filename);
          }
        };

        // Override PDF.js internal _hasChanges to never trigger native prompt inside iframe
        app._hasChanges = function () {
          if (window.parent && window.parent !== window) {
            return false;
          }
          return isDirty;
        };

        const hookStorage = () => {
          if (app.pdfDocument && app.pdfDocument.annotationStorage) {
            const storage = app.pdfDocument.annotationStorage;
            const origSet = storage.onSetModified;
            storage.onSetModified = () => {
              if (origSet) origSet();
              // 형광펜/편집기 진입만으로 기존 주석이 역직렬화되어 storage.setValue가 호출될 수 있으므로
              // 실제 직렬화될 변경분(storage.serializable.map.size > 0)이 있을 때만 dirty를 켠다.
              syncDirtyStateFromStorage(app);
            };
            const origReset = storage.onResetModified;
            storage.onResetModified = () => {
              if (origReset) origReset();
              syncDirtyStateFromStorage(app);
            };
          } else {
            setTimeout(hookStorage, 250);
          }
        };
        hookStorage();

        if (app.eventBus && typeof app.eventBus.on === 'function') {
          const onEditorStateChange = () => {
            syncDirtyStateFromStorage(app);
          };
          app.eventBus.on('editingstateschanged', onEditorStateChange);
          app.eventBus.on('annotationeditorstateschanged', onEditorStateChange);
        }

        // 1-3: 저장 어포던스 — 이 뷰어에서 downloadButton 은 파일을 내려받는
        // 버튼이 아니라 서버 원본을 덮어쓰는 버튼이다. 툴팁만 바꾸면
        // 스크린리더는 여전히 로케일 기본값("저장")만 읽고, 아이콘은
        // 다운로드 화살표로 남아 의미가 어긋난다.
        // downloadButton 은 아이콘 전용(자식 span 이 비어 있음)이라
        // aria-label 이 필수다.
        syncSaveButtonDirtyUI();
        const SCALE_LABEL_OVERRIDES = {
          pageFitOption: '한 페이지',
          pageWidthOption: '너비 맞춤',
        };
        const FINDBAR_LABEL_OVERRIDES = {
          findHighlightAll: '모두 강조',
          findMatchCase: '대소문자',
          findMatchDiacritics: '발음 기호',
          findEntireWord: '단어 단위',
        };
        const applyKoreanLabelOverrides = () => {
          Object.entries(SCALE_LABEL_OVERRIDES).forEach(([optId, label]) => {
            const opt = document.getElementById(optId);
            if (opt) {
              opt.removeAttribute('data-l10n-id');
              if (opt.textContent !== label) opt.textContent = label;
            }
          });
          Object.entries(FINDBAR_LABEL_OVERRIDES).forEach(([inputId, label]) => {
            const lbl = document.querySelector(`#findbar label[for="${inputId}"]`);
            if (lbl) {
              lbl.removeAttribute('data-l10n-id');
              if (lbl.textContent !== label) lbl.textContent = label;
            }
          });
        };
        applyKoreanLabelOverrides();
        if (app.initializedPromise && typeof app.initializedPromise.then === 'function') {
          app.initializedPromise.then(applyKoreanLabelOverrides).catch(() => {});
        }
        if (document.l10n && document.l10n.ready && typeof document.l10n.ready.then === 'function') {
          document.l10n.ready.then(applyKoreanLabelOverrides).catch(() => {});
        }
        if (app.eventBus && typeof app.eventBus.on === 'function') {
          app.eventBus.on('localized', applyKoreanLabelOverrides);
        }
        // Fluent 비동기 번역이 직후에 덮어쓰는 레이스까지 완전히 차단
        try {
          const scaleEl = document.getElementById('scaleSelect');
          const findbarEl = document.getElementById('findbar');
          if (typeof MutationObserver === 'function') {
            const l10nGuard = new MutationObserver(() => {
              applyKoreanLabelOverrides();
            });
            if (scaleEl) l10nGuard.observe(scaleEl, { childList: true, subtree: true, characterData: true });
            if (findbarEl) l10nGuard.observe(findbarEl, { childList: true, subtree: true, characterData: true });
            setTimeout(() => { try { l10nGuard.disconnect(); } catch (_) {} }, 4000);
          }
        } catch (_) {}
        const secDownloadBtn = document.getElementById('secondaryDownload');
        if (secDownloadBtn) {
          secDownloadBtn.setAttribute('title', isDirty ? SAVE_DIRTY_HINT : SAVE_HINT);
          // 보조 툴바 버튼은 라벨 텍스트를 실제로 렌더링하므로
          // 화면 문구도 "저장"으로 고정한다(로케일이 en 이어도 동일).
          const secLabel = secDownloadBtn.querySelector('span');
          if (secLabel) secLabel.textContent = SAVE_LABEL;
          secDownloadBtn.setAttribute('aria-label', SAVE_LABEL);
        }

        // 1-4: 숨김 버튼 — 인라인 style 대신 클래스로 처리한다.
        // CSP 상 인라인 style 속성 자체는 허용되지만(style-src 는 <style>·
        // style= 를 막고, JS 의 el.style 은 막지 않는다), 이 프로젝트의
        // 규약은 "JS 로 상태를 바꾸지 말고 클래스로 표현"이다.
        const secOpenFile = document.getElementById('secondaryOpenFile');
        if (secOpenFile) secOpenFile.classList.add('is-paperdana-hidden');

        // Update highlight button tooltip with shortcut hint
        const highlightBtn = document.getElementById('editorHighlightButton');
        if (highlightBtn) {
          highlightBtn.setAttribute('title', '형광펜 토글 (H)');
        }

        // 1-4b: 통합 리더 내 임베드 시 상단 툴바 우측 끝에 Paperdana 전용 버튼([메모 토글] [PDF 닫기]) 주입 (PDF.js 원본 무수정)
        if (window.parent && window.parent !== window && !document.getElementById('pdReaderCloseBtn')) {
          const rightToolbar = document.getElementById('toolbarViewerRight');
          if (rightToolbar) {
            const sep = document.createElement('div');
            sep.className = 'verticalToolbarSeparator';
            rightToolbar.appendChild(sep);

            const notesToggleBtn = document.createElement('button');
            notesToggleBtn.id = 'pdReaderNotesToggleBtn';
            notesToggleBtn.className = 'toolbarButton';
            notesToggleBtn.type = 'button';
            notesToggleBtn.setAttribute('title', '메모 패널 토글 (])');
            notesToggleBtn.setAttribute('aria-label', '메모 패널 토글');
            let initialNotesOpen = false;
            try {
              const parentRight = window.parent.document && window.parent.document.getElementById('appSidebarRight');
              initialNotesOpen = !!(parentRight && parentRight.getAttribute('data-right-sidebar-stage') === '1');
            } catch (_) {}
            notesToggleBtn.classList.toggle('toggled', initialNotesOpen);
            notesToggleBtn.setAttribute('aria-expanded', initialNotesOpen ? 'true' : 'false');
            const notesSpan = document.createElement('span');
            notesSpan.textContent = '메모 패널';
            notesToggleBtn.appendChild(notesSpan);
            notesToggleBtn.addEventListener('click', () => {
              try {
                const targetOrigin = (window.location && window.location.origin && window.location.origin !== 'null') ? window.location.origin : '*';
                window.parent.postMessage({
                  type: 'paperdana:toggle_reader_notes',
                  paperId: getPaperIdFromUrl()
                }, targetOrigin);
              } catch (_) {}
            });
            rightToolbar.appendChild(notesToggleBtn);

            const closeTabBtn = document.createElement('button');
            closeTabBtn.id = 'pdReaderCloseBtn';
            closeTabBtn.className = 'toolbarButton';
            closeTabBtn.type = 'button';
            closeTabBtn.setAttribute('title', 'PDF 닫기 (Alt+W)');
            closeTabBtn.setAttribute('aria-label', 'PDF 닫기');
            const closeSpan = document.createElement('span');
            closeSpan.textContent = 'PDF 닫기';
            closeTabBtn.appendChild(closeSpan);
            closeTabBtn.addEventListener('click', () => {
              try {
                const targetOrigin = (window.location && window.location.origin && window.location.origin !== 'null') ? window.location.origin : '*';
                window.parent.postMessage({
                  type: 'paperdana:request_close_tab',
                  paperId: getPaperIdFromUrl()
                }, targetOrigin);
              } catch (_) {}
            });
            rightToolbar.appendChild(closeTabBtn);
          }
        }

        // 사이드바 전환(0.22s) 중 중간 resize 폭탄 억제 → 종료 시 1회만 일괄 반영 (A안)
        if (app.eventBus && typeof app.eventBus.dispatch === 'function' && !app.eventBus._pdResizeGuarded) {
          app.eventBus._pdResizeGuarded = true;
          const origDispatch = app.eventBus.dispatch.bind(app.eventBus);

          const flushDeferredResize = () => {
            if (deferredResizeFallbackTimer) {
              clearTimeout(deferredResizeFallbackTimer);
              deferredResizeFallbackTimer = null;
            }
            if (!pendingDeferredResize) return;
            pendingDeferredResize = false;
            try {
              origDispatch('resize', { source: window });
            } catch (_) {}
          };

          app.eventBus.dispatch = function (eventName, data) {
            if (eventName === 'resize' && isParentSidebarTransitioning()) {
              pendingDeferredResize = true;
              if (!deferredResizeFallbackTimer) {
                deferredResizeFallbackTimer = setTimeout(() => {
                  deferredResizeFallbackTimer = null;
                  if (!isParentSidebarTransitioning()) flushDeferredResize();
                }, 420);
              }
              return;
            }
            return origDispatch(eventName, data);
          };

          try {
            if (window.parent && window.parent !== window && typeof MutationObserver === 'function') {
              const pBody = window.parent.document && window.parent.document.body;
              if (pBody) {
                if (parentBodyClassObserver) parentBodyClassObserver.disconnect();
                parentBodyClassObserver = new MutationObserver(() => {
                  if (!isParentSidebarTransitioning() && pendingDeferredResize) {
                    requestAnimationFrame(flushDeferredResize);
                  }
                });
                parentBodyClassObserver.observe(pBody, {
                  attributes: true,
                  attributeFilter: ['class'],
                });
                window.addEventListener('pagehide', () => {
                  try { if (parentBodyClassObserver) parentBodyClassObserver.disconnect(); } catch (_) {}
                }, { once: true });
              }
            }
          } catch (_) {}
        }

        // 1-5: 독서 진행률(마지막 읽은 페이지) 추적 — pagechanging 이벤트 리스너
        let lastTrackedPage = 1;
        let pageDebounceTimer = null;
        if (app.eventBus && typeof app.eventBus.on === 'function') {
          app.eventBus.on('pagechanging', (evt) => {
            const pageNum = evt.pageNumber;
            if (!pageNum || pageNum === lastTrackedPage) return;
            lastTrackedPage = pageNum;
            clearTimeout(pageDebounceTimer);
            pageDebounceTimer = setTimeout(() => {
              try {
                const targetOrigin = (window.location && window.location.origin && window.location.origin !== 'null') ? window.location.origin : '*';
                if (window.parent && window.parent !== window) {
                  window.parent.postMessage({
                    type: 'paperdana:page_changed',
                    paperId: parseInt(paperId, 10),
                    page: pageNum
                  }, targetOrigin);
                }
              } catch (_) {}
            }, 1500);
          });
        }
      }
    } else {
      setTimeout(hookViewerApp, 150);
    }
  }

  // Keyboard Shortcut Interceptions in viewer window (capture phase)
  window.addEventListener('keydown', (e) => {
    const isCmdOrCtrl = e.ctrlKey || e.metaKey;

    // 1. Block Ctrl+O / Cmd+O to prevent accidental file replacement and vault corruption
    const isO = e.key === 'o' || e.key === 'O' || e.code === 'KeyO';
    if (isCmdOrCtrl && isO) {
      e.preventDefault();
      e.stopPropagation();
      return;
    }

    // 2. Ctrl+S / Cmd+S (without Shift): Save notes in parent + Save PDF to server
    const isS = e.key === 's' || e.key === 'S' || e.code === 'KeyS';
    if (isCmdOrCtrl && !e.shiftKey && isS) {
      e.preventDefault();
      e.stopPropagation();
      if (isPdfViewerReadOnly()) {
        return;
      }
      try {
        if (window.parent && window.parent !== window && typeof window.parent.saveCurrentReaderActiveNotesImmediate === 'function') {
          window.parent.saveCurrentReaderActiveNotesImmediate();
        }
      } catch (_) {}
      const app = window.PDFViewerApplication;
      if (app && typeof app.downloadOrSave === 'function') {
        app.downloadOrSave();
      }
      return;
    }

    // 3. '[' / ']' (outside inputs) or Ctrl+[ / Ctrl+] (anywhere): Toggle Left / Right Sidebar in parent
    //    With Shift: Toggle full hidden (Stage 3)
    const isBracketLeft = (e.code === 'BracketLeft' || e.key === '[' || e.key === '{');
    const isBracketRight = (e.code === 'BracketRight' || e.key === ']' || e.key === '}');
    if (!e.altKey && (isBracketLeft || isBracketRight)) {
      const activeEl = document.activeElement;
      const isInput = activeEl && (
        activeEl.tagName === 'INPUT' ||
        activeEl.tagName === 'TEXTAREA' ||
        activeEl.isContentEditable ||
        activeEl.classList?.contains('input')
      );
      if (isCmdOrCtrl || !isInput) {
        e.preventDefault();
        e.stopPropagation();
        try {
          const targetOrigin = (window.location && window.location.origin && window.location.origin !== 'null') ? window.location.origin : '*';
          if (window.parent && window.parent !== window) {
            window.parent.postMessage({
              type: 'paperdana:toggle_sidebar',
              side: isBracketLeft ? 'left' : 'right',
              hiddenMode: Boolean(e.shiftKey),
            }, targetOrigin);
          }
        } catch (_) {}
        return;
      }
    }

    // 4. 'H' key (alone): Toggle Highlight / 형광펜 editor mode
    // (Replaces default Hand tool shortcut 'H' with Highlight tool toggle)
    const isH = (e.key === 'h' || e.key === 'H' || e.code === 'KeyH');
    if (isH && !isCmdOrCtrl && !e.altKey && !e.shiftKey) {
      if (isPdfViewerReadOnly()) {
        return;
      }
      const activeEl = document.activeElement;
      const isInput = activeEl && (
        activeEl.tagName === 'INPUT' ||
        activeEl.tagName === 'TEXTAREA' ||
        activeEl.isContentEditable ||
        activeEl.classList?.contains('input')
      );
      if (!isInput) {
        e.preventDefault();
        e.stopPropagation();
        const highlightBtn = document.getElementById('editorHighlightButton');
        if (highlightBtn && !highlightBtn.disabled) {
          highlightBtn.click();
        }
        return;
      }
    }
  }, true);

  function resolveSelectionPage(sel) {
    let pageNum = 1;
    const anchor = sel ? (sel.anchorNode || sel.focusNode) : null;
    const pageEl = anchor ? (anchor.nodeType === 1 ? anchor : anchor.parentElement)?.closest('.page[data-page-number]') : null;
    if (pageEl && pageEl.dataset.pageNumber) {
      pageNum = parseInt(pageEl.dataset.pageNumber, 10);
    } else {
      const app = window.PDFViewerApplication;
      pageNum = (app && app.pdfViewer) ? (app.pdfViewer.currentPageNumber || app.page || 1) : 1;
    }
    return pageNum || 1;
  }

  function postToParent(payload) {
    try {
      const targetOrigin = (window.location && window.location.origin && window.location.origin !== 'null') ? window.location.origin : '*';
      if (window.parent && window.parent !== window) {
        window.parent.postMessage(payload, targetOrigin);
      }
    } catch (err) {}
  }

  // Track copy events from PDF text layer to enable smart citation tagging in Paperdana notes
  function handlePdfCopyEvent() {
    try {
      const sel = window.getSelection ? window.getSelection() : document.getSelection();
      let text = sel ? sel.toString().trim() : '';
      if (!text) return;

      const pageNum = resolveSelectionPage(sel);
      const pid = (typeof getPaperIdFromUrl === 'function') ? getPaperIdFromUrl() : null;
      const copyData = {
        text: text,
        page: pageNum,
        paperId: pid || null,
        timestamp: Date.now()
      };

      // PostMessage to parent with paperId (부모 수신부가 event.source 및 활성 프레임 검증 후 단일 관리)
      postToParent({
        type: 'paperdana:pdf_copied',
        paperId: pid || null,
        text: text,
        page: pageNum,
        timestamp: copyData.timestamp
      });
    } catch (e) {
      console.warn('[Paperdana Bridge Copy Error]', e);
    }
  }

  // Track PDF text selection changes (for dictionary/lookup popover add-ons)
  let hadTextSelection = false;
  let textSelectRaf = 0;

  function emitPdfTextSelect() {
    textSelectRaf = 0;
    try {
      const sel = window.getSelection ? window.getSelection() : document.getSelection();
      const text = (sel && !sel.isCollapsed) ? sel.toString().trim() : '';
      const pid = (typeof getPaperIdFromUrl === 'function') ? getPaperIdFromUrl() : null;

      if (!text) {
        if (!hadTextSelection) return;
        hadTextSelection = false;
        postToParent({
          type: 'paperdana:pdf_text_select',
          paperId: pid || null,
          text: '',
          rect: null,
          page: resolveSelectionPage(sel),
        });
        return;
      }

      if (!sel.rangeCount) return;
      const anchor = sel.anchorNode || sel.focusNode;
      const anchorEl = anchor ? (anchor.nodeType === 1 ? anchor : anchor.parentElement) : null;
      if (anchorEl && !anchorEl.closest('#viewer')) return;

      const raw = sel.getRangeAt(0).getBoundingClientRect();
      if (!raw || (raw.width === 0 && raw.height === 0)) return;

      hadTextSelection = true;
      postToParent({
        type: 'paperdana:pdf_text_select',
        paperId: pid || null,
        text: text.slice(0, 2000),
        rect: {
          left: raw.left,
          top: raw.top,
          right: raw.right,
          bottom: raw.bottom,
          width: raw.width,
          height: raw.height,
        },
        page: resolveSelectionPage(sel),
      });
    } catch (err) {}
  }

  function schedulePdfTextSelect() {
    if (textSelectRaf) cancelAnimationFrame(textSelectRaf);
    textSelectRaf = requestAnimationFrame(emitPdfTextSelect);
  }

  // Alt + Mouse Wheel: Forward tab switching to parent Paperdana WorkspaceTabs
  let altWheelTriggeredInIframe = false;
  window.addEventListener('wheel', (e) => {
    if (!e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
    if (Math.abs(e.deltaY) < Math.abs(e.deltaX)) return;
    let canSwitch = false;
    try {
      canSwitch = !!(
        window.parent &&
        window.parent !== window &&
        window.parent.WorkspaceTabs &&
        typeof window.parent.WorkspaceTabs.canSwitchTabs === 'function' &&
        window.parent.WorkspaceTabs.canSwitchTabs()
      );
    } catch (_) {}
    if (!canSwitch) return;
    e.preventDefault();
    e.stopPropagation();
    altWheelTriggeredInIframe = true;
    try {
      const targetOrigin = (window.location && window.location.origin && window.location.origin !== 'null') ? window.location.origin : '*';
      window.parent.postMessage({
        type: 'paperdana:alt_wheel_tab',
        deltaY: e.deltaY,
        deltaMode: e.deltaMode || 0
      }, targetOrigin);
    } catch (_) {}
  }, { passive: false, capture: true });

  window.addEventListener('keyup', (e) => {
    if (e.key === 'Alt' && altWheelTriggeredInIframe) {
      altWheelTriggeredInIframe = false;
      e.preventDefault();
    }
  }, true);

  // Bind to capture phase on document once (avoid duplicate copy firing on window + document)
  document.addEventListener('copy', handlePdfCopyEvent, true);
  document.addEventListener('mouseup', schedulePdfTextSelect, true);
  document.addEventListener('keyup', (e) => {
    if (e.shiftKey || e.key === 'Escape') schedulePdfTextSelect();
  }, true);

  // Expose state query functions for Paperdana modal
  window.paperdanaHasUnsavedAnnotations = function () {
    try {
      const app = window.PDFViewerApplication;
      if (app && app.pdfDocument && app.pdfDocument.annotationStorage) {
        return syncDirtyStateFromStorage(app);
      }
      if (app && app._annotationStorageModified) return true;
    } catch (e) {}
    return Boolean(isDirty);
  };

  window.paperdanaResetUnsavedAnnotations = function () {
    lastSavedSerializableHash = '';
    setDirtyState(false);
    try {
      const app = window.PDFViewerApplication;
      if (app) {
        delete app._annotationStorageModified;
        if (app.pdfDocument && app.pdfDocument.annotationStorage) {
          app.pdfDocument.annotationStorage.resetModified();
          if (typeof app.pdfDocument.annotationStorage.reset === 'function') {
            app.pdfDocument.annotationStorage.reset();
          } else if (app.pdfDocument.annotationStorage._storage) {
            app.pdfDocument.annotationStorage._storage.clear();
          }
        }
      }
    } catch (e) {}
  };

  let annotFocusSeq = 0;
  let annotFocusTimer = null;

  window.paperdanaFocusAnnotRect = function (pageNum, rect) {
    const pg = parseInt(pageNum, 10);
    if (!pg || pg < 1 || !Array.isArray(rect) || rect.length !== 4) return;
    const coords = rect.map(Number);
    if (coords.some(n => !Number.isFinite(n))) return;

    annotFocusSeq += 1;
    const mySeq = annotFocusSeq;
    if (annotFocusTimer) {
      clearTimeout(annotFocusTimer);
      annotFocusTimer = null;
    }

    const attemptFocus = (attempt) => {
      if (mySeq !== annotFocusSeq) return;
      try {
        const app = window.PDFViewerApplication;
        const pdfViewer = app && app.pdfViewer;
        if (!app || !app.pdfDocument || !app.pagesCount) {
          if (attempt < 40) {
            annotFocusTimer = setTimeout(() => attemptFocus(attempt + 1), 120);
          }
          return;
        }
        const safePage = Math.max(1, Math.min(app.pagesCount, pg));
        if (app.page !== safePage) {
          app.page = safePage;
        }
        const pv = (pdfViewer && typeof pdfViewer.getPageView === 'function')
          ? pdfViewer.getPageView(safePage - 1)
          : null;
        const pageDiv = (pv && pv.div) || document.querySelector(`.page[data-page-number="${safePage}"]`);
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

        const pageReady = !!(pageDiv && pageDiv.clientHeight >= 20 && pagePtW > 0 && pagePtH > 0);
        const renderedEnough = !!(pv && (pv.renderingState === 3 || (pv.pdfPage && attempt >= 6) || attempt >= 12));
        if (!pageReady || !renderedEnough) {
          if (attempt < 40) {
            annotFocusTimer = setTimeout(() => attemptFocus(attempt + 1), 100);
          }
          return;
        }

        const [x0, y0, x1, y1] = coords;
        const fx0 = Math.max(0, Math.min(1, x0 / pagePtW));
        const fy0 = Math.max(0, Math.min(1, y0 / pagePtH));
        const fx1 = Math.max(fx0, Math.min(1, x1 / pagePtW));
        const fy1 = Math.max(fy0, Math.min(1, y1 / pagePtH));

        const container = document.getElementById('viewerContainer');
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

        document.querySelectorAll('.pd-annot-focus-ring').forEach((n) => n.remove());
        const ring = document.createElement('div');
        ring.className = 'pd-annot-focus-ring';
        ring.style.left = `${(fx0 * 100).toFixed(3)}%`;
        ring.style.top = `${(fy0 * 100).toFixed(3)}%`;
        ring.style.width = `${Math.max((fx1 - fx0) * 100, 1.5).toFixed(3)}%`;
        ring.style.height = `${Math.max((fy1 - fy0) * 100, 1.5).toFixed(3)}%`;
        pageDiv.appendChild(ring);

        setTimeout(() => {
          if (ring.parentNode) ring.remove();
        }, 1850);
      } catch (_) {}
    };

    attemptFocus(0);
  };

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', hookViewerApp);
  } else {
    hookViewerApp();
  }
})();
