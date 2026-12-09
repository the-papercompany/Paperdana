/**
 * Paperdana Settings Side Panel Module (settings_side_panel.js) — 후속 과제 A1 1차 (v0.10.11)
 * 설정 화면의 정보 창(오른쪽 사이드바).
 *
 * - 평소: 지금 탭의 **섹션 목차**. 누르면 그 섹션으로 이동하고, 본문을 스크롤하면 지금 섹션을 표시한다.
 * - 자세히 설정: 행 하나를 자세히 펼치는 모달(원격 접속 보안 설정 · 인용 형식 · 파일 이름 형식)을
 *   화면을 막는 모달 대신 정보 창 안에 연다. 모달의 화면(.modal-dialog)을 그대로 옮겨 다는 방식이라
 *   입력 처리·검증·저장 로직은 바뀌지 않는다. 열기 함수 끝에서 adopt(), 닫기 함수 처음에서 release().
 *   - 정보 창이 미니·숨김이거나 '오른쪽 사이드바 확장'이 수동이어도 이때는 확장하고, 닫으면 원래 단계로.
 *   - 그 자세히 설정을 연 본문 행은 호박색으로 옅게 칠한다(서가 카드 강조와 같은 원리).
 *   - 저장/취소 버튼으로만 확정한다(자동 저장 없음). 저장하지 않고 다른 곳으로 가면 확인을 받는다.
 * - 설정 화면 밖에서 열면 모달로 둔다. 좁은 창(1024px 이하)에서는 겹쳐 뜨는 정보 창에 연다 (v0.10.19).
 */

(function (global) {
  'use strict';

  let current = null;          // { modal, dialog, parent, next, prevStage, originRow, snapshot, closeFn, label }
  let lastPointerRow = null;   // 설정 본문에서 마지막으로 누른 행 (자세히 설정을 연 곳)
  let switching = false;       // 다른 자세히 설정으로 바꾸는 중 (release 에서 정보 창을 접지 않는다)
  let closingViaBack = false;  // '← ○○ 목차'로 닫는 중 (v0.10.20: 수동이어도 펼친 채 목차를 보여 준다)
  let tocBound = false;
  let pinnedSectionId = null;   // 목차에서 누른 섹션 (사용자가 직접 스크롤하기 전까지 그 섹션을 강조)
  let spyRaf = null;

  function $(id) { return document.getElementById(id); }

  function esc(str) {
    if (typeof escapeHtml === 'function') return escapeHtml(str);
    return String(str == null ? '' : str).replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
  }

  function icon(name, size) {
    const s = size || 14;
    return typeof lucideIcon === 'function' ? lucideIcon(name, `width="${s}" height="${s}"`) : '';
  }

  function contentEl() {
    return (typeof dom !== 'undefined' && dom.sidebarRightContent) || $('sidebarRightContent');
  }

  function scrollViewport() {
    return $('settingsScrollViewport');
  }

  function activePanel() {
    return document.querySelector('#settingsView .settings-tab-panel.active');
  }

  // ── 사이드바 머리 띠 · 바닥 띠 (v0.10.18) ───────────────────────────────
  // 목차: 머리 띠 가운데 칸 = '○○ 목차'(글자). 자세히 설정: 같은 자리가 '← ○○ 목차' 단추
  // (상세 페이지의 '← 서재 전체'와 같은 방식 — 돌아갈 곳의 이름을 쓴다).
  // 저장·취소: 모달 안의 버튼 줄을 사이드바 바닥 띠로 옮겨 단다 (테마 등 도구 아이콘 자리). 닫으면 제자리로.
  function tocLabel() {
    const tabBtn = document.querySelector('#settingsTabNav .btn-settings-tab.active span');
    return tabBtn ? tabBtn.textContent.trim() : '설정';
  }

  function renderHeader() {
    const el = $('sidebarRightHeaderTitle');
    if (!el || state.currentView !== 'settings') return;
    el.removeAttribute('data-tooltip');
    el.innerHTML = current
      ? `<button type="button" class="ssp-header-back" data-ssp-back="1">${icon('arrow-left', 14)}<span>${esc(tocLabel())}</span></button>`
      : `<div class="addon-header-nav"><button type="button" class="addon-header-icon-btn is-close" data-inspector-collapse="1" data-tooltip="인스펙터 접기" data-tooltip-pos="bottom" aria-label="인스펙터 접기">${icon('x', 15)}</button></div><span class="ssp-header-title">${esc(tocLabel())}</span>`;
    if (el.dataset.sspBound !== '1') {
      el.dataset.sspBound = '1';
      el.addEventListener('click', (e) => {
        if (state.currentView !== 'settings' || !e.target.closest('[data-ssp-back]')) return;
        e.preventDefault();
        e.stopPropagation();
        requestClose();
      });
    }
  }

  function footerEl() {
    return $('sidebarRightFooter');
  }

  function dialogFooter(dialog) {
    return Array.from(dialog.children).find(el => el.classList.contains('modal-actions-footer') || el.classList.contains('modal-footer')) || null;
  }

  function adoptFooter(c) {
    const bar = footerEl();
    const footer = dialogFooter(c.dialog);
    if (!bar || !footer) return;
    c.footer = footer;
    c.footerNext = footer.nextSibling;
    let slot = bar.querySelector('.ssp-footer-slot[data-ssp-footer]');
    if (!slot) {
      slot = document.createElement('div');
      slot.className = 'ssp-footer-slot';
      slot.dataset.sspFooter = '1';
      bar.appendChild(slot);
    }
    slot.appendChild(footer);
    bar.classList.add('is-ssp-editing');
  }

  function releaseFooter(c) {
    const bar = footerEl();
    if (c.footer) {
      if (c.footerNext && c.footerNext.parentNode === c.dialog) c.dialog.insertBefore(c.footer, c.footerNext);
      else c.dialog.appendChild(c.footer);
    }
    if (bar) {
      const slot = bar.querySelector('.ssp-footer-slot[data-ssp-footer]');
      if (slot) slot.remove();
      if (!bar.querySelector('.ssp-footer-slot')) bar.classList.remove('is-ssp-editing');
    }
  }

  // v0.10.19: 좁은 창(1024px 이하)에서도 팝업 모달 대신 정보 창으로 — 이때 펼친 정보 창은 본문 위에 겹쳐 뜬다
  function canAdopt() {
    return state.currentView === 'settings' && !!contentEl();
  }

  // ── 폼 값 스냅샷 (저장하지 않은 변경 감지) ───────────────────────────────
  function snapshot(root) {
    return Array.from(root.querySelectorAll('input, textarea, select')).map(el => {
      if (el.type === 'checkbox' || el.type === 'radio') return `${el.id || el.name}:${el.checked}`;
      return `${el.id || el.name}:${el.value}`;
    }).join('|');
  }

  function isDirty() {
    return !!(current && snapshot(current.dialog) !== current.snapshot);
  }

  // ── 자세히 설정: 모달 화면을 정보 창으로 ─────────────────────────────────
  /**
   * 모달 열기 함수 끝에서 부른다. 설정 화면·넓은 창일 때만 정보 창으로 옮겨 단다.
   * @param {HTMLElement} modal  .modal-backdrop
   * @param {Function} closeFn   그 모달의 닫기 함수 (취소·목차로 돌아가기에서 부른다)
   * @param {string} label       확인 창에 쓸 이름 (예: '보안 설정')
   */
  function adopt(modal, closeFn, label) {
    if (!modal || !canAdopt()) return false;
    // v0.10.12~13: 같은 모달을 다시 열 때(예: 인용 형식 '수정' 중에 '새로 만들기') — 열기 함수가 배경 막을 다시 띄우고
    // 입력칸을 새 내용으로 채웠으므로, 막을 다시 숨기고 정보 창 내용·원래 행 강조를 새 것으로 바꾼다.
    // 이 확인은 반드시 '모달 안의 화면 찾기'보다 먼저 해야 한다 — 화면은 이미 정보 창으로 옮겨져 모달 안에 없다.
    // (v0.10.12 는 화면 찾기에서 먼저 빠져나가 이 처리가 한 번도 돌지 않았다: 검은 막만 남던 원인)
    if (current && current.modal === modal) {
      const dialog = current.dialog;
      modal.style.display = 'none';
      if (current.originRow) current.originRow.classList.remove('is-side-panel-origin');
      current.originRow = lastPointerRow;
      if (current.originRow) current.originRow.classList.add('is-side-panel-origin');
      current.closeFn = closeFn;
      current.label = label || current.label;
      current.snapshot = snapshot(dialog);
      const hostSame = contentEl();
      if (hostSame) hostSame.scrollTop = 0;
      focusFirst(dialog);
      return true;
    }
    const dialog = modal.querySelector('.modal-dialog');
    if (!dialog) return false;
    // 애드온 작업/설정 패널이 인스펙터를 점유 중이면 먼저 닫아 본문·푸터 충돌을 방지한다
    if (global.Addons && typeof global.Addons.overlayOpen === 'function' && global.Addons.overlayOpen()
      && typeof global.Addons.dismissOverlay === 'function') {
      global.Addons.dismissOverlay();
    }
    // 다른 자세히 설정이 열려 있으면 먼저 닫는다 (저장하지 않은 변경은 beforeOpen 에서 이미 확인했다).
    // 바꾸는 동안에는 정보 창을 접지 않고, 처음 열기 전의 단계를 그대로 이어받는다.
    let inheritedStage = null;
    if (current) {
      const prev = current;
      inheritedStage = prev.prevStage;
      switching = true;
      try {
        prev.closeFn();
      } finally {
        switching = false;
      }
    }
    const host = contentEl();
    current = {
      modal,
      dialog,
      parent: dialog.parentNode,
      next: dialog.nextSibling,
      prevStage: inheritedStage != null ? inheritedStage : state.rightSidebarStage,
      originRow: lastPointerRow,
      closeFn,
      label: label || '자세히 설정',
      snapshot: '',
    };
    modal.classList.add('is-in-side-panel');
    // 모달 배경(화면을 막는 반투명 막)은 숨긴다. 'active' 표시는 남겨 Esc 닫기 등 기존 흐름이 그대로 동작하게 한다
    modal.style.display = 'none';
    host.innerHTML = `
      <div class="settings-side-panel ssp-detail">
        <div class="ssp-dialog-slot"></div>
      </div>`;
    host.querySelector('.ssp-dialog-slot').appendChild(dialog);
    adoptFooter(current);
    renderHeader();
    current.snapshot = snapshot(dialog);
    host.scrollTop = 0;
    if (current.originRow) current.originRow.classList.add('is-side-panel-origin');
    // 수동이어도 이때는 확장한다 (누르고도 반응이 없으면 직관적이지 않다)
    if (state.rightSidebarStage !== 1 && typeof setRightSidebarStage === 'function') setRightSidebarStage(1, true, false);
    focusFirst(dialog);
    return true;
  }

  function focusFirst(dialog) {
    requestAnimationFrame(() => {
      const first = dialog.querySelector('input:not([type="hidden"]):not([disabled]), textarea, select');
      if (first) first.focus({ preventScroll: true });
    });
  }

  /**
   * 모달 열기 함수 맨 앞에서 부른다 (v0.10.12). 정보 창의 자세히 설정을 저장하지 않은 채
   * 다른 형식·'새로 만들기'를 누르면, 입력칸이 덮어써지기 전에 먼저 확인한다.
   * @param {Function} retry  확인 후 다시 부를 열기 (원래 인자 그대로)
   * @returns {boolean} 지금 바로 열어도 되면 true
   */
  function beforeOpen(retry) {
    if (!current || !canAdopt() || !isDirty() || typeof openSystemConfirmModal !== 'function') return true;
    const c = current;
    openSystemConfirmModal({
      title: '저장하지 않은 변경',
      subtitle: `'${c.label}'에서 바꾼 내용이 아직 저장되지 않았습니다.`,
      body: '저장하지 않고 다른 항목을 열면 바꾼 내용은 사라집니다.',
      confirmText: '버리고 열기',
      confirmClass: 'btn-danger',
      onConfirm: () => {
        if (current === c) c.snapshot = snapshot(c.dialog);   // 버리기로 했으니 깨끗한 상태로 보고 연다
        retry();
      },
    });
    return false;
  }

  /** 모달 닫기 함수 처음에서 부른다. 정보 창에 옮겨 두었던 화면을 모달 자리로 되돌린다. */
  function release(modal) {
    if (!current || (modal && current.modal !== modal)) return;
    const c = current;
    current = null;
    releaseFooter(c);
    if (c.next && c.next.parentNode === c.parent) c.parent.insertBefore(c.dialog, c.next);
    else c.parent.appendChild(c.dialog);
    c.modal.classList.remove('is-in-side-panel');
    if (c.originRow) c.originRow.classList.remove('is-side-panel-origin');
    if (switching) return;   // 다른 자세히 설정으로 바꾸는 중: 접지 않고 새 화면이 곧 들어온다
    // 빈 틀이 남지 않게 먼저 목차로 되돌린다.
    // v0.10.20: 목차도 '보여 줄 것'이다 — 자동이면 접지 않는다. 수동이면 '← ○○ 목차'(목차로 가겠다는 뜻)는 펼친 채,
    // 취소·저장(끝냈다는 뜻)만 열기 전 단계로 되돌린다 (수동 = 사용자가 둔 대로).
    const viaBack = closingViaBack;
    closingViaBack = false;
    renderToc();
    // 좁은 창(1024px 이하)에서는 펼친 정보 창이 설정 본문을 덮으므로, 자동이어도 취소·저장이면 되돌린다
    const keepForAuto = state.autoExpandRightSidebar && window.innerWidth > 1024;
    if (keepForAuto || viaBack) return;
    if (c.prevStage && c.prevStage !== 1 && state.rightSidebarStage === 1 && typeof setRightSidebarStage === 'function') {
      setRightSidebarStage(c.prevStage, true, false);
    }
  }

  /** 목차로 돌아가기 · 다른 화면/애드온 패널로 가기: 저장하지 않은 변경이 있으면 확인 */
  function requestClose(onClosed, opts) {
    if (!current) {
      if (onClosed) onClosed();
      return;
    }
    const c = current;
    const forOverlay = !!(opts && opts.forOverlay);
    const doClose = () => {
      if (forOverlay) {
        switching = true;   // 다른 오버레이(애드온 패널 등)로 전환: 목차 깜빡임·사이드바 접힘 없이 깔끔히 반환
      } else {
        closingViaBack = true;   // release() 에서 '목차로 돌아가기'로 본다 (취소·저장과 구별)
      }
      try {
        c.closeFn();
      } finally {
        switching = false;
        closingViaBack = false;
      }
      if (onClosed) onClosed();
    };
    if (!isDirty() || typeof openSystemConfirmModal !== 'function') {
      doClose();
      return;
    }
    openSystemConfirmModal({
      title: '저장하지 않은 변경',
      subtitle: `'${c.label}'에서 바꾼 내용이 아직 저장되지 않았습니다.`,
      body: '저장하지 않고 닫으면 바꾼 내용은 사라집니다.',
      confirmText: '버리고 닫기',
      confirmClass: 'btn-danger',
      onConfirm: doClose,
    });
  }

  /** 애드온 패널 등 다른 인스펙터 오버레이가 직접 열릴 때 안전하게 모달 DOM·푸터를 원복한다 */
  function dismissForOverlay() {
    if (!current) return;
    const c = current;
    if (isDirty() && typeof showToast === 'function') showToast(`'${c.label}' 변경사항 저장 생략`, 'info');
    switching = true;
    try {
      c.closeFn();
    } finally {
      switching = false;
    }
  }

  /** 설정 화면을 떠날 때 (app.js switchView): 열려 있던 자세히 설정을 닫는다 */
  function onLeaveSettings() {
    if (!current) return;
    const c = current;
    if (isDirty() && typeof showToast === 'function') showToast(`'${c.label}' 변경사항 저장 생략`, 'info');
    c.closeFn();
  }

  // ── 목차 ────────────────────────────────────────────────────────────────
  function sections() {
    const panel = activePanel();
    return panel ? Array.from(panel.querySelectorAll('.settings-section')) : [];
  }

  function renderToc() {
    const host = contentEl();
    if (!host || state.currentView !== 'settings' || current) return;
    if (pinnedSectionId && !sections().some(sec => sec.id === pinnedSectionId)) pinnedSectionId = null;
    const items = sections().map((sec, i) => {
      const titleEl = sec.querySelector('.settings-section-title');
      const name = titleEl ? (titleEl.querySelector('span') || titleEl).textContent.trim() : `섹션 ${i + 1}`;
      const iconEl = titleEl ? titleEl.querySelector('svg, i[data-lucide]') : null;
      const iconHtml = iconEl ? iconEl.outerHTML : '';
      if (!sec.id) sec.id = `settingsSection_${activePanel().id}_${i}`;
      return `<button type="button" class="ssp-toc-item" data-ssp-section="${esc(sec.id)}">
        <span class="ssp-toc-icon">${iconHtml}</span><span class="ssp-toc-name">${esc(name)}</span>
      </button>`;
    }).join('');
    // v0.10.18: '○○ 목차' 제목은 사이드바 머리 띠로 올렸다
    host.innerHTML = `
      <div class="settings-side-panel ssp-toc">
        <div class="ssp-toc-list">${items || '<span class="ssp-toc-empty">섹션 없음</span>'}</div>
      </div>`;
    renderHeader();
    if (typeof lucide !== 'undefined' && lucide.createIcons) {
      try { lucide.createIcons({ root: host }); } catch (e) { /* 이미 svg 로 바뀐 아이콘은 그대로 */ }
    }
    markCurrentSection();
  }

  function markCurrentSection() {
    const host = contentEl();
    const vp = scrollViewport();
    if (!host || !vp || current) return;
    // v0.10.15: 맨 아래쪽 섹션은 머리가 화면 위까지 올라가기 전에 스크롤이 끝나 강조되지 않던 문제 —
    // (1) 목차에서 누른 섹션은 스크롤이 어디서 멈추든 그 섹션, (2) 판정선을 화면 위쪽 1/3 지점으로,
    // (3) 맨 아래까지 내려오면 마지막 섹션.
    const list = sections();
    let currentId = null;
    if (pinnedSectionId && list.some(sec => sec.id === pinnedSectionId)) {
      currentId = pinnedSectionId;
    } else {
      // 판정선: 평소에는 화면 위쪽 1/3, 끝에 가까워질수록(남은 스크롤이 화면 높이의 60% 아래) 바닥 쪽으로 미끄러진다.
      // 머리가 위까지 못 올라가는 마지막 몇 섹션도 차례로 강조된다.
      // 맨 위에 가까울 때도 대칭으로: 짧은 첫 섹션은 맨 위에서 이미 다음 섹션 머리가 1/3 선을 넘어 있어 강조되지 않았다.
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
          if (remaining < zone) ratio += (1 - remaining / zone) * (0.95 - 1 / 3);          // 끝 쪽: 바닥으로
          else if (vp.scrollTop < zone) ratio -= (1 - vp.scrollTop / zone) * (1 / 3 - 0.05); // 처음 쪽: 위로
        }
        const line = vpTop + vp.clientHeight * ratio;
        list.forEach(sec => {
          if (sec.getBoundingClientRect().top <= line) currentId = sec.id;
        });
        if (!currentId && list.length) currentId = list[0].id;
      }
    }
    host.querySelectorAll('.ssp-toc-item').forEach(btn => {
      btn.classList.toggle('is-current', btn.dataset.sspSection === currentId);
    });
  }

  function bindOnce() {
    if (tocBound) return;
    tocBound = true;
    const host = contentEl();
    if (host) {
      host.addEventListener('click', (e) => {
        if (state.currentView !== 'settings') return;
        const item = e.target.closest('[data-ssp-section]');
        if (item) {
          e.preventDefault();
          e.stopPropagation();
          const sec = $(item.dataset.sspSection);
          if (sec) {
            pinnedSectionId = sec.id;
            markCurrentSection();
            // v0.10.16: 섹션 머리를 화면 맨 위가 아니라 떠 있는 상단 도킹 바 아래(맨 위에 있을 때 첫 섹션과 같은 간격)에 멈춘다
            const vp = scrollViewport();
            if (vp) {
              const vpTop = vp.getBoundingClientRect().top;
              const bar = document.getElementById('settingsTopBar');
              const barBottom = bar ? Math.max(0, bar.getBoundingClientRect().bottom - vpTop) : 0;
              const offset = barBottom + 24;
              const top = vp.scrollTop + sec.getBoundingClientRect().top - vpTop - offset;
              vp.scrollTo({ top: Math.max(0, top), behavior: 'smooth' });
            } else {
              sec.scrollIntoView({ block: 'start', behavior: 'smooth' });
            }
          }
        }
      });
    }
    // 자세히 설정을 연 본문 행을 기억한다 (열기 함수는 누른 버튼을 모른다)
    const view = $('settingsView');
    if (view) {
      view.addEventListener('pointerdown', (e) => {
        // 강조할 '원래 자리': 형식 카드의 수정 버튼이면 그 카드, '새 … 만들기'면 그 버튼, 그 밖엔 설정 행
        // (v0.10.13: 카드 안 버튼이 섹션 전체로 잡혀 강조가 옅게 퍼져 보이지 않던 것)
        lastPointerRow = e.target.closest('.citation-format-card')
          || e.target.closest('button[id^="btnOpenNew"]')
          || e.target.closest('.settings-row')
          || e.target.closest('.settings-section')
          || null;
      }, true);
    }
    const vp = scrollViewport();
    if (vp) {
      // 사용자가 직접 스크롤을 시작하면 '누른 섹션' 고정을 풀고 자동 판정으로 돌아간다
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
    // 탭 전환은 settings_view.js switchSettingsTab() 이 onTabChanged() 를 부른다 (v0.10.15: 버튼 클릭뿐 아니라
    // 링크·뒤로 가기 등 코드로 바꿀 때도 목차가 그 탭 것으로 바뀌게)
  }

  /** 설정 탭이 바뀌었을 때 (switchSettingsTab 끝에서 부른다) */
  function onTabChanged() {
    pinnedSectionId = null;
    if (state.currentView !== 'settings') return;
    if (global.Addons && typeof global.Addons.overlayOpen === 'function' && global.Addons.overlayOpen()
      && typeof global.Addons.dismissOverlay === 'function') {
      global.Addons.dismissOverlay();
    }
    if (current) requestClose(renderToc);
    else renderToc();
  }

  /** renderRightSidebarInspector() 가 설정 화면일 때 부른다 */
  function render(host) {
    bindOnce();
    if (current) { renderHeader(); return; }   // 자세히 설정이 열려 있으면 내용은 그대로 둔다
    renderToc(host);
  }

  global.SettingsSidePanel = {
    adopt,
    release,
    beforeOpen,
    requestClose,
    dismissForOverlay,
    onLeaveSettings,
    render,
    onTabChanged,
    isOpen: () => !!current,
    isDirty,
  };
})(window);
