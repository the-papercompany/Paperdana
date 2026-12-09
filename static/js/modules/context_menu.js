/* ==========================================================================
   Paperdana - Unified Context Menu Manager & Global Context Policy
   ========================================================================== */
(function (global) {
  'use strict';

  const DEFAULT_PADDING = 12;
  const ANCHOR_GAP = 4;
  const ABOVE_CURSOR_GAP = 6;
  const ANCHOR_REOPEN_GUARD_MS = 320;
  const NON_TEXT_INPUT_TYPES = new Set([
    'button', 'checkbox', 'color', 'file', 'hidden', 'image', 'radio', 'range', 'reset', 'submit'
  ]);

  let activeState = null;
  let lastAnchorClose = null;
  let editCtx = null;
  let initialized = false;
  const popoverClosers = new Set();

  function isElementVisible(el, boundaryEl) {
    if (!el) return false;
    let cur = el;
    while (cur && cur !== boundaryEl) {
      if (cur.hidden) return false;
      if (cur.style && cur.style.display === 'none') return false;
      if (typeof global.getComputedStyle === 'function') {
        const cs = global.getComputedStyle(cur);
        if (cs && (cs.display === 'none' || cs.visibility === 'hidden')) return false;
      }
      cur = cur.parentElement;
    }
    return true;
  }

  function isItemEnabled(el) {
    if (!el) return false;
    if (el.disabled) return false;
    if (el.getAttribute('aria-disabled') === 'true') return false;
    if (el.classList.contains('disabled')) return false;
    return true;
  }

  function getNavigableItems(container, excludeSubmenuDescendants) {
    if (!container) return [];
    const all = Array.from(container.querySelectorAll('.context-menu-item'));
    return all.filter((item) => {
      if (excludeSubmenuDescendants) {
        const sub = item.closest('.context-submenu');
        if (sub && container.contains(sub) && sub !== container) return false;
      }
      return isElementVisible(item, container) && isItemEnabled(item);
    });
  }

  function clearKbFocus(menuEl) {
    if (!menuEl) return;
    menuEl.querySelectorAll('.context-menu-item.is-kb-focus').forEach((el) => {
      el.classList.remove('is-kb-focus');
    });
  }

  function closeAllSubmenus(menuEl) {
    if (!menuEl) return;
    menuEl.querySelectorAll('.context-menu-submenu-wrap.is-submenu-open').forEach((wrap) => {
      wrap.classList.remove('is-submenu-open');
      const trigger = wrap.querySelector(':scope > .context-menu-item.has-submenu');
      if (trigger) trigger.setAttribute('aria-expanded', 'false');
    });
    if (activeState && activeState.menuEl === menuEl) {
      activeState.openSubmenuWrap = null;
    }
  }

  function positionSubmenu(submenuWrap) {
    if (!submenuWrap) return;
    const submenu = submenuWrap.querySelector(':scope > .context-submenu') || submenuWrap.querySelector('.context-submenu');
    if (!submenu) return;
    submenu.classList.remove('flip-left', 'flip-up');
    submenu.style.top = '';

    const wrapRect = submenuWrap.getBoundingClientRect();
    if (!wrapRect.width && !wrapRect.height) return;

    const subWidth = submenu.offsetWidth || 160;
    const subHeight = submenu.offsetHeight || 220;
    const pad = DEFAULT_PADDING;

    if (wrapRect.right + subWidth > global.innerWidth - pad) {
      submenu.classList.add('flip-left');
    } else {
      submenu.classList.remove('flip-left');
    }

    if (wrapRect.top + subHeight > global.innerHeight - pad) {
      if (wrapRect.bottom - subHeight >= pad) {
        submenu.classList.add('flip-up');
        submenu.style.top = '';
      } else {
        submenu.classList.remove('flip-up');
        const maxTop = (global.innerHeight - pad) - wrapRect.top - subHeight;
        submenu.style.top = `${Math.round(maxTop)}px`;
      }
    } else {
      submenu.classList.remove('flip-up');
      submenu.style.top = '0px';
    }
  }

  function bindSubmenus(menuEl) {
    if (!menuEl) return;
    menuEl.querySelectorAll('.context-menu-submenu-wrap').forEach((wrap) => {
      const trigger = wrap.querySelector(':scope > .context-menu-item.has-submenu');
      if (trigger) {
        trigger.setAttribute('aria-haspopup', 'menu');
        trigger.setAttribute('aria-expanded', 'false');
      }
      if (wrap.dataset.ctxSubmenuBound !== '1') {
        wrap.dataset.ctxSubmenuBound = '1';
        wrap.addEventListener('mouseenter', () => {
          if (!activeState || activeState.menuEl !== menuEl) return;
          positionSubmenu(wrap);
        });
      }
      positionSubmenu(wrap);
    });
  }

  function bindMenuPointerSync(menuEl) {
    if (!menuEl || menuEl.dataset.ctxPointerBound === '1') return;
    menuEl.dataset.ctxPointerBound = '1';
    menuEl.addEventListener('mousemove', (e) => {
      if (!activeState || activeState.menuEl !== menuEl) return;
      const item = e.target.closest('.context-menu-item');
      if (!item || !menuEl.contains(item) || !isItemEnabled(item)) return;
      if (activeState.focusedItem !== item) {
        clearKbFocus(menuEl);
        activeState.focusedItem = item;
      }
    });
  }

  function focusItem(menuEl, item, shouldFocusDom) {
    if (!menuEl || !item) return;
    clearKbFocus(menuEl);
    item.classList.add('is-kb-focus');
    if (activeState && activeState.menuEl === menuEl) {
      activeState.focusedItem = item;
    }
    if (shouldFocusDom) {
      if (item.tagName !== 'BUTTON' && !item.hasAttribute('tabindex')) {
        item.setAttribute('tabindex', '-1');
      }
      try {
        item.focus({ preventScroll: true });
      } catch (_) {
        item.focus();
      }
    }
  }

  function openSubmenuForWrap(menuEl, wrap, focusFirst) {
    if (!menuEl || !wrap) return false;
    closeAllSubmenus(menuEl);
    wrap.classList.add('is-submenu-open');
    const trigger = wrap.querySelector(':scope > .context-menu-item.has-submenu');
    if (trigger) trigger.setAttribute('aria-expanded', 'true');
    positionSubmenu(wrap);
    if (activeState && activeState.menuEl === menuEl) {
      activeState.openSubmenuWrap = wrap;
    }
    if (focusFirst) {
      const submenu = wrap.querySelector(':scope > .context-submenu') || wrap.querySelector('.context-submenu');
      const subItems = getNavigableItems(submenu, false);
      if (subItems.length > 0) {
        focusItem(menuEl, subItems[0], true);
      }
    }
    return true;
  }

  function closePopovers() {
    popoverClosers.forEach((fn) => {
      try {
        fn();
      } catch (err) {
        console.debug('[ContextMenu] popover closer error:', err);
      }
    });
  }

  function registerPopoverCloser(fn) {
    if (typeof fn === 'function') {
      popoverClosers.add(fn);
    }
  }

  function close(menuEl) {
    if (!activeState) {
      if (menuEl) {
        closeAllSubmenus(menuEl);
        clearKbFocus(menuEl);
        menuEl.hidden = true;
        menuEl.style.display = '';
      }
      return;
    }
    if (menuEl && activeState.menuEl !== menuEl) {
      closeAllSubmenus(menuEl);
      clearKbFocus(menuEl);
      menuEl.hidden = true;
      menuEl.style.display = '';
      return;
    }
    const closing = activeState;
    activeState = null;

    if (closing.menuEl) {
      closeAllSubmenus(closing.menuEl);
      clearKbFocus(closing.menuEl);
      closing.menuEl.hidden = true;
      closing.menuEl.style.display = '';
    }
    if (typeof closing.onClose === 'function') {
      try {
        closing.onClose();
      } catch (err) {
        console.debug('[ContextMenu] onClose error:', err);
      }
    }
  }

  function closeAll() {
    close();
  }

  function isOpen(menuEl) {
    if (!activeState || !activeState.menuEl || activeState.menuEl.hidden) return false;
    if (menuEl) return activeState.menuEl === menuEl;
    return true;
  }

  function getActiveMenu() {
    return isOpen() ? activeState.menuEl : null;
  }

  function open(menuEl, options) {
    if (!menuEl) return false;
    const opts = options || {};
    const anchorEl = opts.anchorEl || null;
    const placement = opts.placement || (anchorEl ? 'anchor' : 'cursor');

    // Prevent flicker-reopen when clicking the same anchor button (e.g. collection ⋮)
    if (
      anchorEl &&
      opts.isAnchorToggle !== false &&
      lastAnchorClose &&
      lastAnchorClose.menuEl === menuEl &&
      lastAnchorClose.anchorEl === anchorEl &&
      (Date.now() - lastAnchorClose.at) < ANCHOR_REOPEN_GUARD_MS
    ) {
      lastAnchorClose = null;
      return false;
    }
    lastAnchorClose = null;

    closeAll();
    if (opts.preservePopovers !== true) {
      closePopovers();
    }

    if (!menuEl.getAttribute('role')) {
      menuEl.setAttribute('role', 'menu');
    }

    // Show off-position briefly to measure actual rendered size
    menuEl.style.display = '';
    menuEl.hidden = false;
    menuEl.style.left = '0px';
    menuEl.style.top = '0px';

    if (global.PaperdanaCore && typeof global.PaperdanaCore.pruneOrphanDividers === 'function') {
      global.PaperdanaCore.pruneOrphanDividers(menuEl);
    }

    const rect = menuEl.getBoundingClientRect();
    const mw = Math.max(rect.width || 0, menuEl.offsetWidth || 0) || 195;
    const mh = Math.max(rect.height || 0, menuEl.offsetHeight || 0) || 200;
    const vw = global.innerWidth || document.documentElement.clientWidth || 1280;
    const vh = global.innerHeight || document.documentElement.clientHeight || 720;
    const pad = Number.isFinite(opts.padding) ? opts.padding : DEFAULT_PADDING;

    let left = pad;
    let top = pad;

    if (placement === 'anchor' && anchorEl && typeof anchorEl.getBoundingClientRect === 'function') {
      const aRect = anchorEl.getBoundingClientRect();
      const gap = Number.isFinite(opts.offset) ? opts.offset : ANCHOR_GAP;
      left = aRect.left;
      if (aRect.bottom + gap + mh > vh - pad) {
        top = Math.max(pad, aRect.top - mh - gap);
      } else {
        top = aRect.bottom + gap;
      }
      left = Math.max(pad, Math.min(vw - mw - pad, left));
      top = Math.max(pad, Math.min(vh - mh - pad, top));
    } else if (placement === 'above-cursor') {
      const gap = Number.isFinite(opts.offset) ? opts.offset : ABOVE_CURSOR_GAP;
      const cx = Number.isFinite(opts.x) ? opts.x : pad;
      const cy = Number.isFinite(opts.y) ? opts.y : vh - pad;
      left = Math.max(pad, Math.min(vw - mw - pad, cx));
      top = Math.max(pad, Math.min(vh - mh - pad, cy - mh - gap));
    } else {
      const cx = Number.isFinite(opts.x) ? opts.x : pad;
      const cy = Number.isFinite(opts.y) ? opts.y : pad;
      left = Math.max(pad, Math.min(vw - mw - pad, cx));
      top = Math.max(pad, Math.min(vh - mh - pad, cy));
    }

    menuEl.style.left = `${Math.round(left)}px`;
    menuEl.style.top = `${Math.round(top)}px`;

    activeState = {
      menuEl,
      anchorEl,
      closeOnScroll: opts.closeOnScroll !== false,
      onClose: typeof opts.onClose === 'function' ? opts.onClose : null,
      focusedItem: null,
      openSubmenuWrap: null,
    };

    bindSubmenus(menuEl);
    bindMenuPointerSync(menuEl);
    return true;
  }

  /* --------------------------------------------------------------------------
     Lightweight Built-in Text Edit Context Menu (#textEditContextMenu)
     -------------------------------------------------------------------------- */
  function isEditableTextControl(el) {
    if (!el || el.nodeType !== 1) return false;
    if (el.tagName === 'TEXTAREA') return !el.disabled;
    if (el.tagName === 'INPUT') {
      if (el.disabled) return false;
      const type = String(el.type || 'text').toLowerCase();
      return !NON_TEXT_INPUT_TYPES.has(type);
    }
    return Boolean(el.isContentEditable || el.closest('[contenteditable="true"], [contenteditable=""]'));
  }

  function getSelectionInfo(target) {
    const editableEl = target && target.closest
      ? target.closest('textarea, input, [contenteditable="true"], [contenteditable=""]')
      : null;

    if (editableEl && isEditableTextControl(editableEl)) {
      const isInputOrTextarea = editableEl.tagName === 'INPUT' || editableEl.tagName === 'TEXTAREA';
      const isPassword = editableEl.tagName === 'INPUT' && String(editableEl.type || '').toLowerCase() === 'password';
      const isReadOnly = Boolean(editableEl.readOnly || editableEl.getAttribute('aria-readonly') === 'true');

      if (isInputOrTextarea) {
        let start = 0;
        let end = 0;
        let supportsRange = false;
        try {
          if (typeof editableEl.selectionStart === 'number' && typeof editableEl.selectionEnd === 'number') {
            start = editableEl.selectionStart;
            end = editableEl.selectionEnd;
            supportsRange = true;
          }
        } catch (_) {
          // input[type="number"], input[type="email"] 등 selectionStart 미지원 입력
          const len = String(editableEl.value || '').length;
          start = len;
          end = len;
          supportsRange = false;
        }
        const selectedText = supportsRange && end > start ? editableEl.value.slice(start, end) : '';
        return {
          isEditable: true,
          isInputOrTextarea: true,
          supportsRange,
          isReadOnly,
          isPassword,
          targetEl: editableEl,
          selectedText,
          hasSelection: selectedText.length > 0,
          hasContent: editableEl.value.length > 0,
          selStart: start,
          selEnd: end,
          savedRange: null,
        };
      }

      const sel = global.getSelection ? global.getSelection() : null;
      const selectedText = sel ? sel.toString() : '';
      const savedRange = (sel && sel.rangeCount > 0) ? sel.getRangeAt(0).cloneRange() : null;
      return {
        isEditable: true,
        isInputOrTextarea: false,
        isReadOnly,
        isPassword: false,
        targetEl: editableEl,
        selectedText,
        hasSelection: selectedText.length > 0,
        hasContent: (editableEl.textContent || '').length > 0,
        selStart: 0,
        selEnd: 0,
        savedRange,
      };
    }

    const sel = global.getSelection ? global.getSelection() : null;
    const selectedText = sel ? sel.toString() : '';
    if (selectedText.trim().length > 0) {
      return {
        isEditable: false,
        isInputOrTextarea: false,
        isReadOnly: true,
        isPassword: false,
        targetEl: target,
        selectedText,
        hasSelection: true,
        hasContent: true,
        selStart: 0,
        selEnd: 0,
        savedRange: (sel && sel.rangeCount > 0) ? sel.getRangeAt(0).cloneRange() : null,
      };
    }

    return null;
  }

  let shellClipboardSeq = 0;
  let shellClipboardBound = false;
  const shellClipboardPending = new Map();

  function hasShellClipboardBridge() {
    const shell = global.__PAPERDANA_DESKTOP_SHELL__;
    const wv = global.chrome && global.chrome.webview;
    return Boolean(
      shell &&
      shell.clipboardBridge === true &&
      wv &&
      typeof wv.postMessage === 'function' &&
      typeof wv.addEventListener === 'function'
    );
  }

  function ensureShellClipboardBridge() {
    if (shellClipboardBound || !hasShellClipboardBridge()) return;
    shellClipboardBound = true;
    global.chrome.webview.addEventListener('message', (evt) => {
      const data = evt && evt.data;
      if (!data || typeof data !== 'object') return;
      if (data.type !== 'paperdana:clipboard_read_result' && data.type !== 'paperdana:clipboard_write_result') {
        return;
      }
      const reqId = String(data.id || '');
      const pending = shellClipboardPending.get(reqId);
      if (!pending) return;
      shellClipboardPending.delete(reqId);
      clearTimeout(pending.timer);
      pending.resolve(data);
    });
  }

  function requestShellClipboard(type, extra) {
    if (!hasShellClipboardBridge()) return Promise.resolve(null);
    ensureShellClipboardBridge();
    return new Promise((resolve) => {
      const id = `pd-clip-${++shellClipboardSeq}`;
      const timer = setTimeout(() => {
        if (shellClipboardPending.delete(id)) {
          resolve(null);
        }
      }, 1500);
      shellClipboardPending.set(id, { resolve, timer });
      try {
        global.chrome.webview.postMessage(Object.assign({ type, id }, extra || {}));
      } catch (_) {
        if (shellClipboardPending.delete(id)) {
          clearTimeout(timer);
          resolve(null);
        }
      }
    });
  }

  function isLoopbackHost() {
    try {
      const h = String((global.location && global.location.hostname) || '').toLowerCase();
      return h === '127.0.0.1' || h === 'localhost' || h === '[::1]' || h === '::1';
    } catch (_) {
      return false;
    }
  }

  function fallbackTextareaCopy(text) {
    try {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.setAttribute('readonly', '');
      ta.style.position = 'fixed';
      ta.style.top = '-9999px';
      ta.style.left = '-9999px';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.focus({ preventScroll: true });
      ta.select();
      const ok = Boolean(document.execCommand && document.execCommand('copy'));
      document.body.removeChild(ta);
      return ok;
    } catch (_) {
      return false;
    }
  }

  async function writeClipboardText(text) {
    if (!text) return false;
    if (hasShellClipboardBridge()) {
      const res = await requestShellClipboard('paperdana:clipboard_write', { text });
      if (res && res.ok === true) return true;
    }
    if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
      try {
        await navigator.clipboard.writeText(text);
        return true;
      } catch (_) {
        // Fallback below
      }
    }
    if (fallbackTextareaCopy(text)) {
      return true;
    }
    if (isLoopbackHost() && typeof fetch === 'function') {
      try {
        const res = await fetch('/api/system/clipboard/write', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-Paperdana-Clipboard-Action': 'write',
          },
          body: JSON.stringify({ text }),
        });
        if (res.ok) {
          const data = await res.json().catch(() => null);
          if (data && data.ok === true) return true;
        }
      } catch (_) {}
    }
    return false;
  }

  async function readClipboardTextLocalFallback() {
    if (!isLoopbackHost() || typeof fetch !== 'function') return null;
    try {
      const res = await fetch('/api/system/clipboard/read', {
        method: 'POST',
        headers: {
          'X-Paperdana-Clipboard-Action': 'read',
        },
      });
      if (!res.ok) return null;
      const data = await res.json().catch(() => null);
      if (data && data.ok === true && typeof data.text === 'string') {
        return data.text;
      }
    } catch (_) {}
    return null;
  }

  function restoreEditableSelection(ctx) {
    if (!ctx || !ctx.targetEl) return;
    try {
      ctx.targetEl.focus({ preventScroll: true });
    } catch (_) {
      ctx.targetEl.focus();
    }
    if (ctx.isInputOrTextarea && ctx.supportsRange !== false && typeof ctx.targetEl.setSelectionRange === 'function') {
      try {
        ctx.targetEl.setSelectionRange(ctx.selStart, ctx.selEnd);
      } catch (_) {}
    } else if (ctx.savedRange && global.getSelection) {
      try {
        const sel = global.getSelection();
        sel.removeAllRanges();
        sel.addRange(ctx.savedRange);
      } catch (_) {}
    }
  }

  function insertTextIntoTarget(ctx, text) {
    if (!ctx || !ctx.targetEl) return false;
    restoreEditableSelection(ctx);
    if (ctx.isInputOrTextarea) {
      const el = ctx.targetEl;
      let start = ctx.selStart;
      let end = ctx.selEnd;
      let canRange = ctx.supportsRange !== false;
      if (canRange) {
        try {
          if (typeof el.selectionStart === 'number') start = el.selectionStart;
          if (typeof el.selectionEnd === 'number') end = el.selectionEnd;
        } catch (_) {
          canRange = false;
        }
      }
      const prevVal = String(el.value || '');
      const expectedVal = canRange
        ? prevVal.slice(0, start) + text + prevVal.slice(end)
        : prevVal + text;

      // Undo 스택 보존을 위해 execCommand('insertText'/'delete') 우선 시도
      if (canRange && document.activeElement === el && typeof document.execCommand === 'function') {
        try {
          const applied = text === ''
            ? Boolean(document.execCommand('delete', false))
            : Boolean(document.execCommand('insertText', false, text));
          if (applied && el.value === expectedVal) {
            return true;
          }
        } catch (_) {}
      }

      if (canRange && typeof el.setRangeText === 'function') {
        try {
          el.setRangeText(text, start, end, 'end');
        } catch (_) {
          el.value = expectedVal;
        }
      } else {
        el.value = expectedVal;
        if (canRange && typeof el.setSelectionRange === 'function') {
          const caret = start + text.length;
          try { el.setSelectionRange(caret, caret); } catch (_) {}
        }
      }
      el.dispatchEvent(new Event('input', { bubbles: true }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
      return true;
    }
    if (document.execCommand) {
      try {
        return text === ''
          ? Boolean(document.execCommand('delete', false))
          : Boolean(document.execCommand('insertText', false, text));
      } catch (_) {}
    }
    return false;
  }

  async function executeEditAction(action, ctx) {
    if (!ctx) return;
    if (action === 'copy') {
      if (ctx.hasSelection && !ctx.isPassword) {
        await writeClipboardText(ctx.selectedText);
        if (ctx.isEditable) restoreEditableSelection(ctx);
      }
      return;
    }
    if (action === 'cut') {
      if (!ctx.isEditable || ctx.isReadOnly || !ctx.hasSelection || ctx.isPassword) return;
      const copied = await writeClipboardText(ctx.selectedText);
      if (copied) {
        insertTextIntoTarget(ctx, '');
      }
      return;
    }
    if (action === 'paste') {
      if (!ctx.isEditable || ctx.isReadOnly) return;
      restoreEditableSelection(ctx);
      if (hasShellClipboardBridge()) {
        const res = await requestShellClipboard('paperdana:clipboard_read');
        if (res && res.ok === true && typeof res.text === 'string') {
          insertTextIntoTarget(ctx, res.text);
          return;
        }
      }
      if (navigator.clipboard && typeof navigator.clipboard.readText === 'function') {
        try {
          const clipText = await navigator.clipboard.readText();
          if (typeof clipText === 'string') {
            insertTextIntoTarget(ctx, clipText);
            return;
          }
        } catch (_) {
          // Fallback below
        }
      }
      let pasted = false;
      try {
        restoreEditableSelection(ctx);
        pasted = Boolean(document.execCommand && document.execCommand('paste'));
      } catch (_) {
        pasted = false;
      }
      if (pasted) return;
      const localClipText = await readClipboardTextLocalFallback();
      if (typeof localClipText === 'string') {
        insertTextIntoTarget(ctx, localClipText);
        return;
      }
      if (typeof global.showToast === 'function') {
        global.showToast('브라우저 보안 정책으로 붙여넣기가 제한되었습니다. Ctrl+V를 사용해 주세요.', 'info', 2600);
      }
      return;
    }
    if (action === 'select-all') {
      if (!ctx.isEditable || !ctx.targetEl) return;
      try {
        ctx.targetEl.focus({ preventScroll: true });
      } catch (_) {
        ctx.targetEl.focus();
      }
      if (ctx.isInputOrTextarea && typeof ctx.targetEl.select === 'function') {
        ctx.targetEl.select();
      } else if (global.getSelection && document.createRange) {
        const range = document.createRange();
        range.selectNodeContents(ctx.targetEl);
        const sel = global.getSelection();
        sel.removeAllRanges();
        sel.addRange(range);
      }
    }
  }

  function openTextEditContextMenu(e, info) {
    const menu = document.getElementById('textEditContextMenu');
    if (!menu || !info) return false;

    const btnCut = document.getElementById('textEditCtxCut');
    const btnCopy = document.getElementById('textEditCtxCopy');
    const btnPaste = document.getElementById('textEditCtxPaste');
    const divider = document.getElementById('textEditCtxDivider');
    const btnSelectAll = document.getElementById('textEditCtxSelectAll');

    if (info.isEditable) {
      if (btnCut) {
        btnCut.hidden = false;
        btnCut.disabled = !info.hasSelection || info.isReadOnly || info.isPassword;
      }
      if (btnCopy) {
        btnCopy.hidden = false;
        btnCopy.disabled = !info.hasSelection || info.isPassword;
      }
      if (btnPaste) {
        btnPaste.hidden = false;
        btnPaste.disabled = info.isReadOnly;
      }
      if (divider) divider.hidden = false;
      if (btnSelectAll) {
        btnSelectAll.hidden = false;
        btnSelectAll.disabled = !info.hasContent;
      }
    } else {
      if (btnCut) btnCut.hidden = true;
      if (btnCopy) {
        btnCopy.hidden = false;
        btnCopy.disabled = !info.hasSelection;
      }
      if (btnPaste) btnPaste.hidden = true;
      if (divider) divider.hidden = true;
      if (btnSelectAll) btnSelectAll.hidden = true;
    }

    editCtx = info;
    return open(menu, {
      x: e.clientX,
      y: e.clientY,
      placement: 'cursor',
      closeOnScroll: true,
      preservePopovers: true,
      onClose: () => {
        editCtx = null;
      },
    });
  }

  function bindTextEditMenu() {
    const menu = document.getElementById('textEditContextMenu');
    if (!menu || menu.dataset.bound === '1') return;
    menu.dataset.bound = '1';

    // Keep text selection & input focus intact while clicking menu items,
    // and prevent outside-click listeners from closing underlying popovers (e.g. #addonGithubPopover).
    menu.addEventListener('pointerdown', (e) => {
      e.stopPropagation();
    });

    menu.addEventListener('mousedown', (e) => {
      e.preventDefault();
      e.stopPropagation();
    });

    menu.addEventListener('click', (e) => {
      e.stopPropagation();
      const btn = e.target.closest('[data-edit-action]');
      if (!btn || btn.disabled) return;
      const action = btn.getAttribute('data-edit-action');
      const snapshot = editCtx;
      close(menu);
      if (action && snapshot) {
        executeEditAction(action, snapshot);
      }
    });
  }

  /* --------------------------------------------------------------------------
     Global Keyboard, Pointer, Scroll & Default-ContextMenu Guard
     -------------------------------------------------------------------------- */
  function handleGlobalKeydownCapture(e) {
    if (!isOpen()) return;
    const menuEl = activeState.menuEl;

    if (e.key === 'Escape' || e.code === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      if (typeof e.stopImmediatePropagation === 'function') {
        e.stopImmediatePropagation();
      }
      e._modalDismissed = true;
      closeAll();
      return;
    }

    if (e.key === 'Tab') {
      closeAll();
      return;
    }

    const openWrap = activeState.openSubmenuWrap;
    const activeSubmenu = openWrap
      ? (openWrap.querySelector(':scope > .context-submenu') || openWrap.querySelector('.context-submenu'))
      : null;
    const inSubmenu = Boolean(activeSubmenu && activeState.focusedItem && activeSubmenu.contains(activeState.focusedItem));
    const currentList = inSubmenu
      ? getNavigableItems(activeSubmenu, false)
      : getNavigableItems(menuEl, true);

    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      e.stopPropagation();
      if (currentList.length === 0) return;
      const curIdx = currentList.indexOf(activeState.focusedItem);
      const delta = e.key === 'ArrowDown' ? 1 : -1;
      const nextIdx = curIdx < 0
        ? (delta > 0 ? 0 : currentList.length - 1)
        : (curIdx + delta + currentList.length) % currentList.length;
      if (!inSubmenu && openWrap) {
        closeAllSubmenus(menuEl);
      }
      focusItem(menuEl, currentList[nextIdx], true);
      return;
    }

    if (e.key === 'Home' || e.key === 'End') {
      e.preventDefault();
      e.stopPropagation();
      if (currentList.length === 0) return;
      if (!inSubmenu && openWrap) {
        closeAllSubmenus(menuEl);
      }
      const target = e.key === 'Home' ? currentList[0] : currentList[currentList.length - 1];
      focusItem(menuEl, target, true);
      return;
    }

    if (e.key === 'ArrowRight') {
      e.preventDefault();
      e.stopPropagation();
      const focused = activeState.focusedItem;
      if (focused && focused.classList.contains('has-submenu')) {
        const wrap = focused.closest('.context-menu-submenu-wrap');
        if (wrap) openSubmenuForWrap(menuEl, wrap, true);
      }
      return;
    }

    if (e.key === 'ArrowLeft') {
      e.preventDefault();
      e.stopPropagation();
      if (openWrap) {
        const trigger = openWrap.querySelector(':scope > .context-menu-item.has-submenu');
        closeAllSubmenus(menuEl);
        if (trigger) focusItem(menuEl, trigger, true);
      }
      return;
    }

    if (e.key === 'Enter' || e.key === ' ') {
      const focused = activeState.focusedItem;
      if (focused && menuEl.contains(focused)) {
        e.preventDefault();
        e.stopPropagation();
        if (focused.classList.contains('has-submenu')) {
          const wrap = focused.closest('.context-menu-submenu-wrap');
          if (wrap) openSubmenuForWrap(menuEl, wrap, true);
        } else if (isItemEnabled(focused)) {
          focused.click();
        }
      }
    }
  }

  function init() {
    if (initialized) return;
    initialized = true;

    bindTextEditMenu();

    // Capture-phase keyboard handler: menus own Esc / Arrows / Enter before shelf shortcuts
    document.addEventListener('keydown', handleGlobalKeydownCapture, true);

    // Outside pointerdown closes active context menu (with anchor toggle guard)
    document.addEventListener('pointerdown', (e) => {
      if (!isOpen()) return;
      if (activeState.menuEl.contains(e.target)) return;
      if (activeState.anchorEl && activeState.anchorEl.contains(e.target)) {
        lastAnchorClose = {
          menuEl: activeState.menuEl,
          anchorEl: activeState.anchorEl,
          at: Date.now(),
        };
      }
      closeAll();
    }, true);

    global.addEventListener('resize', () => {
      if (isOpen()) closeAll();
    });

    global.addEventListener('blur', () => {
      if (isOpen()) closeAll();
    });

    global.addEventListener('scroll', (e) => {
      if (!isOpen() || !activeState.closeOnScroll) return;
      if (e.target && e.target !== document && e.target !== global && activeState.menuEl.contains(e.target)) {
        return;
      }
      closeAll();
    }, true);

    // Global bubbling contextmenu policy: suppress browser/WebView2 default menu everywhere
    // in the main document, and offer lightweight #textEditContextMenu for inputs/text selections.
    document.addEventListener('contextmenu', (e) => {
      if (e.defaultPrevented) return;
      e.preventDefault();

      // Right-clicking inside an already-open custom context menu should not open another menu
      if (e.target && e.target.closest && e.target.closest('.card-context-menu')) {
        return;
      }

      const info = getSelectionInfo(e.target);
      if (info) {
        openTextEditContextMenu(e, info);
      } else {
        closeAll();
      }
    });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init, { once: true });
  } else {
    init();
  }

  global.ContextMenu = {
    open,
    close,
    closeAll,
    closePopovers,
    registerPopoverCloser,
    isOpen,
    getActiveMenu,
    positionSubmenu,
  };
})(window);
