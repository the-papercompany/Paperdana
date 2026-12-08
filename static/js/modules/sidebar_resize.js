/**
 * Paperdana Right Sidebar Width Module (sidebar_resize.js) — v0.10.5
 * 펼친 오른쪽 사이드바(인스펙터) 너비를 드래그와 설정 숫자 칸으로 바꾼다.
 *
 * - '원하는 너비'(기기별 localStorage)와 '실제 너비'를 나눈다.
 *   실제 = 원하는 너비를 지금 창에서 펼칠 수 있는 범위 [MIN, max] 안으로 줄인 값.
 *   max = min(창 폭의 절반, 창 폭 − 왼쪽 사이드바 폭 − 서가 최소 폭). 창이 1024px 이하(좁은 화면 배치,
 *   사이드바가 서가 위에 겹쳐 뜸)면 창 폭 − 여백.
 *   창이 다시 넓어지면 원하는 너비로 돌아온다 (창 크기 때문에 사용자가 정한 값이 지워지지 않는다).
 * - 실제 너비는 CSS 변수 --sidebar-right-full-w 하나로 화면 전체에 퍼진다 (layout.css).
 * - 손잡이: 펼친 사이드바의 왼쪽 경계. 끄는 동안 카드가 다시 줄을 맞춰도 기준 카드는 제자리
 *   (app.js captureGridAnchor/restoreGridAnchor). 두 번 누르면 기본 380px.
 * - 설정 > 사이드바 > '펼친 오른쪽 사이드바 너비' 칸과 하위 행 '펼칠 수 있는 범위'가 같은 값을 보인다.
 */

(function (global) {
  'use strict';

  const STORAGE_KEY = 'paperdana_right_sidebar_full_w';
  const DEFAULT_W = 380;
  const MIN_W = 380;
  const INPUT_MAX = 1600;          // 설정 칸이 받는 상한 (큰 모니터로 옮겨 쓰는 경우를 위해 넉넉하게)
  const LIBRARY_MIN_W = 480;       // 서가에 보통 크기 카드 두 장이 나란히 남는 폭(여백 포함)
  const READER_MIN_W = 360;        // PDF 리더 뷰에서 중앙 PDF 최소 보장 폭 (좌측 숨김 시 메모창 화면 절반까지 확장)
  const NARROW_LAYOUT_MAX = 1024;  // layout.css 의 좁은 화면 배치 경계
  const NARROW_MARGIN = 24;
  const COLLAPSE_OVERSCROLL_PX = 100; // 최소 너비(380px)보다 오른쪽으로 이 이상 강하게 당기면 놓을 때 미니로 닫기

  let preferred = DEFAULT_W;
  let applied = DEFAULT_W;
  let rafId = null;
  let dragging = null;             // { anchor }
  let suppressNextHandleClickUntil = 0; // 드래그 종료 직후 리사이즈 핸들에 발생하는 유령 click 차단

  function readPreferred() {
    try {
      const v = Number(localStorage.getItem(STORAGE_KEY));
      return Number.isFinite(v) && v >= MIN_W ? Math.min(v, INPUT_MAX) : DEFAULT_W;
    } catch (e) {
      return DEFAULT_W;
    }
  }

  function savePreferred() {
    try {
      if (preferred === DEFAULT_W) localStorage.removeItem(STORAGE_KEY);
      else localStorage.setItem(STORAGE_KEY, String(preferred));
    } catch (e) { /* 저장 실패해도 이번 세션은 그대로 쓴다 */ }
  }

  function leftSidebarWidth() {
    const el = document.getElementById('appSidebar');
    return el ? el.getBoundingClientRect().width : 0;
  }

  function isNarrowLayout() {
    return window.innerWidth <= NARROW_LAYOUT_MAX;
  }

  /** 지금 창에서 펼칠 수 있는 최대 폭 */
  function currentMax() {
    const vw = window.innerWidth;
    if (isNarrowLayout()) return Math.max(MIN_W, vw - NARROW_MARGIN);
    const byHalf = Math.floor(vw / 2);
    const isReader = (typeof global.state !== 'undefined' && global.state && global.state.currentView === 'reader');
    const centerMin = isReader ? READER_MIN_W : LIBRARY_MIN_W;
    const byLibrary = Math.floor(vw - leftSidebarWidth() - centerMin);
    return Math.max(MIN_W, Math.min(byHalf, byLibrary));
  }

  function clampApplied(w) {
    return Math.round(Math.min(Math.max(w, MIN_W), currentMax()));
  }

  function apply() {
    applied = clampApplied(preferred);
    document.documentElement.style.setProperty('--sidebar-right-full-w', `${applied}px`);
    if (typeof global.syncPdfViewerRightInset === 'function') {
      global.syncPdfViewerRightInset({ resizing: Boolean(dragging && dragging.started) });
    }
    syncSettingsUI();
  }

  function scheduleApply() {
    if (rafId) return;
    rafId = requestAnimationFrame(() => {
      rafId = null;
      apply();
    });
  }

  function setPreferred(w, opts) {
    const o = opts || {};
    const n = Math.round(Number(w));
    if (!Number.isFinite(n)) return;
    preferred = Math.min(Math.max(n, MIN_W), INPUT_MAX);
    if (o.save !== false) savePreferred();
    apply();
  }

  function reset() {
    setPreferred(DEFAULT_W);
  }

  // ── 설정 화면 ─────────────────────────────────────────────────────────
  function syncSettingsUI() {
    const input = document.getElementById('settingRightSidebarWidthInput');
    if (input && document.activeElement !== input) input.value = String(preferred);
    const range = document.getElementById('settingRightSidebarWidthRange');
    if (!range) return;
    if (isNarrowLayout()) {
      range.textContent = '좁은 화면에서는 서가 위에 겹쳐 확장됨';
      return;
    }
    const max = currentMax();
    let text = `${MIN_W} ~ ${max}px (지금 창 기준)`;
    if (preferred > max) text += ` · 지금은 ${applied}px로 확장됨`;
    range.textContent = text;
  }

  function bindSettings() {
    const input = document.getElementById('settingRightSidebarWidthInput');
    if (!input || input.dataset.bound === '1') return;
    input.dataset.bound = '1';
    const commit = () => {
      const v = Number(input.value);
      if (!Number.isFinite(v) || !input.value.trim()) {
        input.value = String(preferred);
        return;
      }
      setPreferred(v);
      input.value = String(preferred);
    };
    input.addEventListener('change', commit);
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        commit();
        input.blur();
      }
    });
  }

  // ── 드래그 손잡이 ─────────────────────────────────────────────────────
  function sidebarEl() {
    return document.getElementById('appSidebarRight');
  }

  const DRAG_THRESHOLD = 4; // px: 클릭 및 더블클릭 시 손떨림으로 인한 찔끔 이동 및 dblclick 취소 방지

  function onPointerMove(e) {
    if (!dragging) return;
    if (!dragging.started) {
      if (Math.abs(e.clientX - dragging.startX) < DRAG_THRESHOLD) {
        return;
      }
      dragging.started = true;
      document.body.classList.add('is-resizing-right-sidebar');
    }
    const sidebar = sidebarEl();
    const right = sidebar ? sidebar.getBoundingClientRect().right : window.innerWidth;
    const rawWidth = Math.round(right - e.clientX);
    const effectiveMinW = isNarrowLayout()
      ? Math.min(MIN_W, Math.round(window.innerWidth * 0.92))
      : MIN_W;
    const shouldCollapse = rawWidth <= (effectiveMinW - COLLAPSE_OVERSCROLL_PX);
    if (dragging.willCollapse !== shouldCollapse) {
      dragging.willCollapse = shouldCollapse;
      document.body.classList.toggle('is-right-sidebar-collapse-armed', shouldCollapse);
    }
    preferred = Math.min(Math.max(rawWidth, MIN_W), currentMax());
    if (rafId) return;
    rafId = requestAnimationFrame(() => {
      rafId = null;
      apply();
      if (dragging && dragging.anchor && typeof global.restoreGridAnchor === 'function') {
        global.restoreGridAnchor(dragging.anchor);
      }
    });
  }

  function onPointerUp(ev) {
    if (!dragging) return;
    const wasDragging = dragging.started;
    const isCancel = !!(ev && ev.type === 'pointercancel');
    const willCollapse = Boolean(dragging.willCollapse);
    const initialPreferred = dragging.initialPreferred;
    const anchor = dragging.anchor;
    const pointerId = dragging.pointerId;
    const handle = document.getElementById('sidebarRightResizeHandle');
    dragging = null;
    document.body.classList.remove('is-resizing-right-sidebar');
    document.body.classList.remove('is-right-sidebar-collapse-armed');
    if (handle && pointerId !== undefined && typeof handle.releasePointerCapture === 'function') {
      try {
        if (handle.hasPointerCapture && handle.hasPointerCapture(pointerId)) {
          handle.releasePointerCapture(pointerId);
        }
      } catch (_) { }
    }
    window.removeEventListener('pointermove', onPointerMove);
    window.removeEventListener('pointerup', onPointerUp);
    window.removeEventListener('pointercancel', onPointerUp);
    window.removeEventListener('blur', onPointerUp);
    if (wasDragging) {
      // pointerup 직후 브라우저가 리사이즈 핸들에 click 을 발사해 미니→확장으로 되돌리는 오동작 차단
      suppressNextHandleClickUntil = Date.now() + 400;
    }
    if (wasDragging && !isCancel && willCollapse) {
      // 닫기 직전의 선호 너비는 보존하되, 닫힘 애니메이션 중 폭이 튀지 않도록 전환 완료 뒤 변수 복원
      if (Number.isFinite(initialPreferred)) {
        preferred = initialPreferred;
        savePreferred();
      }
      if (typeof state !== 'undefined' && state) {
        state.isRightSidebarAutoPeeking = false;
        state.prevRightSidebarStageBeforeAutoPeek = null;
      }
      const setStage = typeof global.setRightSidebarStage === 'function'
        ? global.setRightSidebarStage
        : (typeof setRightSidebarStage === 'function' ? setRightSidebarStage : null);
      if (setStage) {
        setStage(2, true);
      }
      setTimeout(() => {
        if (!dragging) apply();
      }, 300);
      if (anchor && typeof global.restoreGridAnchor === 'function') {
        requestAnimationFrame(() => global.restoreGridAnchor(anchor));
      }
      return;
    }
    if (wasDragging && !isCancel) {
      savePreferred();
      apply();
      if (anchor && typeof global.restoreGridAnchor === 'function') {
        requestAnimationFrame(() => global.restoreGridAnchor(anchor));
      }
      if (typeof global.syncPdfViewerRightInset === 'function') {
        global.syncPdfViewerRightInset({ resizing: false });
      }
      if (typeof global.notifyPdfViewerResize === 'function' && global.state && global.state.currentView === 'reader') {
        requestAnimationFrame(() => global.notifyPdfViewerResize());
      }
    } else if (wasDragging && isCancel) {
      if (Number.isFinite(initialPreferred)) {
        preferred = initialPreferred;
      }
      apply();
    }
  }

  function bindHandle() {
    const handle = document.getElementById('sidebarRightResizeHandle');
    if (!handle || handle.dataset.bound === '1') return;
    handle.dataset.bound = '1';
    handle.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      const sidebar = sidebarEl();
      if (!sidebar || !sidebar.classList.contains('sidebar-expanded')) return;
      e.preventDefault();
      if (typeof handle.setPointerCapture === 'function' && e.pointerId !== undefined) {
        try { handle.setPointerCapture(e.pointerId); } catch (_) { }
      }
      dragging = {
        startX: e.clientX,
        started: false,
        willCollapse: false,
        initialPreferred: preferred,
        pointerId: e.pointerId,
        anchor: typeof global.captureGridAnchor === 'function' ? global.captureGridAnchor() : null,
      };
      window.addEventListener('pointermove', onPointerMove);
      window.addEventListener('pointerup', onPointerUp);
      window.addEventListener('pointercancel', onPointerUp);
      window.addEventListener('blur', onPointerUp);
    });
    handle.addEventListener('lostpointercapture', onPointerUp);
    handle.addEventListener('dblclick', (e) => {
      e.preventDefault();
      const anchor = typeof global.captureGridAnchor === 'function' ? global.captureGridAnchor() : null;
      reset();
      if (anchor && typeof global.restoreGridAnchor === 'function') {
        requestAnimationFrame(() => global.restoreGridAnchor(anchor));
      }
      if (typeof global.syncPdfViewerRightInset === 'function') {
        global.syncPdfViewerRightInset({ resizing: false });
      }
      if (typeof global.notifyPdfViewerResize === 'function' && global.state && global.state.currentView === 'reader') {
        requestAnimationFrame(() => global.notifyPdfViewerResize());
      }
    });
  }

  // ── 경계선 클릭으로 크기 전환 (v0.10.14, A안 확장 패널 축소) ───────────
  // 왼쪽: 확장 ↔ 미니.
  // 오른쪽 미니: 미니 → 확장.
  // 오른쪽 확장: 미니와 확장 사이 경계선(sidebarRightRailEdgeHandle) 클릭 시 확장 → 미니 축소.
  //             (서재 쪽 경계선 sidebarRightResizeHandle 은 끌기 = 너비 조절, 두 번 누르기 = 380px 초기화)
  function bindEdgeClicks() {
    const left = document.getElementById('sidebarLeftEdgeHandle');
    if (left && left.dataset.bound !== '1') {
      left.dataset.bound = '1';
      left.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        if (typeof global.setSidebarStage !== 'function') return;
        const stage = Number(state.sidebarStage) || 1;
        if (stage === 1) global.setSidebarStage(2);
        else if (stage === 2) global.setSidebarStage(1);
      });
    }
    const right = document.getElementById('sidebarRightResizeHandle');
    if (right && right.dataset.edgeBound !== '1') {
      right.dataset.edgeBound = '1';
      right.addEventListener('click', (e) => {
        if (Date.now() < suppressNextHandleClickUntil) {
          e.preventDefault();
          e.stopPropagation();
          return;
        }
        const sidebar = sidebarEl();
        if (!sidebar || sidebar.classList.contains('sidebar-expanded')) return;
        e.preventDefault();
        e.stopPropagation();
        const setStage = typeof global.setRightSidebarStage === 'function' ? global.setRightSidebarStage : (typeof setRightSidebarStage === 'function' ? setRightSidebarStage : null);
        if (Number(state.rightSidebarStage) === 2 && setStage) setStage(1, true);
      });
    }
    const railEdge = document.getElementById('sidebarRightRailEdgeHandle');
    if (railEdge && railEdge.dataset.bound !== '1') {
      railEdge.dataset.bound = '1';
      railEdge.addEventListener('click', (e) => {
        const sidebar = sidebarEl();
        if (!sidebar) return;
        e.preventDefault();
        e.stopPropagation();
        const setStage = typeof global.setRightSidebarStage === 'function' ? global.setRightSidebarStage : (typeof setRightSidebarStage === 'function' ? setRightSidebarStage : null);
        if (!setStage) return;
        if (sidebar.classList.contains('sidebar-expanded')) {
          if (typeof state !== 'undefined') {
            state.isRightSidebarAutoPeeking = false;
            state.prevRightSidebarStageBeforeAutoPeek = null;
          }
          setStage(2, true);
        } else if (Number(state.rightSidebarStage) === 2) {
          setStage(1, true);
        }
      });
    }
  }

  function init() {
    preferred = readPreferred();
    apply();
    bindHandle();
    bindEdgeClicks();
    bindSettings();
    window.addEventListener('resize', scheduleApply);
    // 왼쪽 사이드바를 여닫으면 펼칠 수 있는 최대 폭이 바뀐다
    const left = document.getElementById('appSidebar');
    if (left && typeof ResizeObserver === 'function') {
      new ResizeObserver(scheduleApply).observe(left);
    }
  }

  global.RightSidebarWidth = {
    init,
    apply,
    reset,
    setPreferred,
    getPreferred: () => preferred,
    getApplied: () => applied,
    currentMax,
    syncSettingsUI,
    MIN_W,
    DEFAULT_W,
  };

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})(window);
