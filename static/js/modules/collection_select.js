/**
 * Paperdana Unified Collection Select (collection_select.js)
 * Single Source of Truth for all collection dropdowns across core views, modals,
 * PDF reader notes, and addons (Option A: individual Lucide icons + clean CSS depth
 * indentation + floating paper-texture popover, synced 1:1 with hidden native <select>).
 */
(function (global) {
  'use strict';

  const registry = new WeakMap(); // selectEl -> { selectEl, triggerEl, entries, opts, visible }
  let menuEl = null;
  let activeSelectEl = null;
  let globalEventsBound = false;

  function esc(val) {
    if (global.PaperdanaCore && typeof global.PaperdanaCore.escapeHtml === 'function') {
      return global.PaperdanaCore.escapeHtml(val);
    }
    return String(val == null ? '' : val)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function iconMarkupFor(item, size) {
    const s = size || 14;
    if (!item || !item.icon) return '';
    if (item.isCollection && typeof global.renderCollectionIconHtml === 'function') {
      return global.renderCollectionIconHtml(item.icon, s);
    }
    if (typeof global.lucideIcon === 'function') {
      return global.lucideIcon(String(item.icon), `width="${s}" height="${s}"`);
    }
    return '';
  }

  /**
   * 평면 컬렉션 배열을 parent_id 기준 DFS 트리로 정렬하고 정확한 depth(0/1/2)를 부여한다.
   */
  function flattenTree(collections) {
    const list = Array.isArray(collections) ? collections : [];
    if (!list.length) return [];
    const byId = new Map();
    list.forEach((c) => {
      if (c && c.id !== undefined && c.id !== null) {
        byId.set(Number(c.id), c);
      }
    });
    const byParent = new Map();
    list.forEach((c) => {
      if (!c || c.id === undefined || c.id === null) return;
      const pid = (c.parent_id !== null && c.parent_id !== undefined && byId.has(Number(c.parent_id)) && Number(c.parent_id) !== Number(c.id))
        ? Number(c.parent_id)
        : 0;
      if (!byParent.has(pid)) byParent.set(pid, []);
      byParent.get(pid).push(c);
    });

    const out = [];
    const visited = new Set();
    const walk = (pid, depth) => {
      const children = byParent.get(pid) || [];
      children.forEach((c) => {
        const cid = Number(c.id);
        if (visited.has(cid)) return;
        visited.add(cid);
        out.push({ col: c, depth });
        walk(cid, depth + 1);
      });
    };
    walk(0, 0);
    // 순환 참조 등 잔여 항목 방어
    list.forEach((c) => {
      const cid = Number(c && c.id);
      if (!Number.isFinite(cid) || visited.has(cid)) return;
      visited.add(cid);
      out.push({ col: c, depth: Number.isFinite(Number(c.depth)) ? Math.max(0, Number(c.depth)) : 0 });
    });
    return out;
  }

  /**
   * 컬렉션 목록을 표준 엔트리 배열로 변환한다.
   */
  function buildCollectionEntries(collections, opts) {
    const o = opts || {};
    const prefix = typeof o.valuePrefix === 'string' ? o.valuePrefix : '';
    const invalidIds = o.invalidIds instanceof Set ? o.invalidIds : null;
    const maxAllowedDepth = Number.isFinite(Number(o.maxAllowedDepth)) ? Number(o.maxAllowedDepth) : null;
    const disabledNote = typeof o.disabledNote === 'string' ? o.disabledNote : '최대 깊이';

    return flattenTree(collections)
      .filter(({ col }) => !invalidIds || !invalidIds.has(Number(col.id)))
      .map(({ col, depth }) => {
        const disabled = (maxAllowedDepth !== null && depth > maxAllowedDepth);
        return {
          value: prefix + String(col.id),
          label: String(col.name || ''),
          icon: col.icon || 'folder-open',
          isCollection: true,
          depth,
          disabled,
          note: disabled ? disabledNote : '',
        };
      });
  }

  function findOptionEntry(entries, value) {
    const target = String(value == null ? '' : value);
    for (const item of entries) {
      if (!item || item.type === 'group' || item.type === 'divider') continue;
      if (String(item.value) === target) return item;
    }
    return null;
  }

  function findFirstEnabledEntry(entries) {
    for (const item of entries) {
      if (!item || item.type === 'group' || item.type === 'divider' || item.disabled) continue;
      return item;
    }
    return null;
  }

  function ensureMenuEl() {
    if (menuEl && menuEl.isConnected) return menuEl;
    menuEl = document.createElement('div');
    menuEl.className = 'pd-col-select-menu paperdana-floating-surface';
    menuEl.setAttribute('role', 'listbox');
    menuEl.hidden = true;
    const scrollEl = document.createElement('div');
    scrollEl.className = 'pd-col-select-scroll';
    menuEl.appendChild(scrollEl);
    document.body.appendChild(menuEl);

    menuEl.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-pd-col-val]');
      if (!btn || btn.disabled || !activeSelectEl) return;
      const val = btn.dataset.pdColVal;
      selectValue(activeSelectEl, val, true);
      close();
    });

    menuEl.addEventListener('keydown', (e) => {
      if (!activeSelectEl || menuEl.hidden) return;
      const items = Array.from(menuEl.querySelectorAll('.pd-col-select-item:not(:disabled)'));
      if (!items.length) return;
      const curIdx = items.indexOf(document.activeElement);
      if (e.key === 'Escape') {
        e.preventDefault();
        const trig = registry.get(activeSelectEl)?.triggerEl;
        close();
        if (trig) trig.focus();
      } else if (e.key === 'ArrowDown') {
        e.preventDefault();
        items[(curIdx + 1) % items.length].focus();
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        items[(curIdx - 1 + items.length) % items.length].focus();
      } else if (e.key === 'Home') {
        e.preventDefault();
        items[0].focus();
      } else if (e.key === 'End') {
        e.preventDefault();
        items[items.length - 1].focus();
      } else if (e.key === 'Tab') {
        close();
      }
    });

    if (!globalEventsBound) {
      globalEventsBound = true;
      document.addEventListener('mousedown', (e) => {
        if (!activeSelectEl || !menuEl || menuEl.hidden) return;
        if (e.target && e.target.closest && e.target.closest('#textEditContextMenu')) return;
        const rec = registry.get(activeSelectEl);
        if (menuEl.contains(e.target) || (rec && rec.triggerEl && rec.triggerEl.contains(e.target))) return;
        close();
      }, true);
      window.addEventListener('resize', () => { if (activeSelectEl) close(); });
      document.addEventListener('scroll', (e) => {
        if (!activeSelectEl || !menuEl || menuEl.hidden) return;
        if (menuEl.contains(e.target)) return;
        close();
      }, true);
    }
    return menuEl;
  }

  function close() {
    if (menuEl) {
      menuEl.hidden = true;
      const sc = menuEl.querySelector('.pd-col-select-scroll');
      if (sc) sc.innerHTML = '';
    }
    if (activeSelectEl) {
      const rec = registry.get(activeSelectEl);
      if (rec && rec.triggerEl) {
        rec.triggerEl.classList.remove('is-open');
        rec.triggerEl.setAttribute('aria-expanded', 'false');
      }
      activeSelectEl = null;
    }
  }

  function positionMenu(triggerEl) {
    const menu = ensureMenuEl();
    const rect = triggerEl.getBoundingClientRect();
    const minW = Math.max(Math.round(rect.width), 208);
    const maxW = Math.min(360, window.innerWidth - 16);
    menu.style.minWidth = `${Math.min(minW, maxW)}px`;
    menu.style.maxWidth = `${maxW}px`;
    menu.style.maxHeight = 'none';
    menu.style.left = '0px';
    menu.style.top = '0px';
    menu.hidden = false;

    const mRect = menu.getBoundingClientRect();
    const spaceBelow = window.innerHeight - rect.bottom - 10;
    const spaceAbove = rect.top - 10;
    let top;
    if (spaceBelow >= Math.min(mRect.height, 220) || spaceBelow >= spaceAbove) {
      top = rect.bottom + 6;
      menu.style.maxHeight = `${Math.max(140, Math.min(320, spaceBelow))}px`;
    } else {
      const allowedH = Math.max(140, Math.min(320, spaceAbove));
      menu.style.maxHeight = `${allowedH}px`;
      const finalH = Math.min(mRect.height, allowedH);
      top = Math.max(8, rect.top - finalH - 6);
    }
    let left = rect.left;
    const finalW = menu.getBoundingClientRect().width;
    if (left + finalW > window.innerWidth - 8) {
      left = Math.max(8, rect.right - finalW);
    }
    menu.style.left = `${Math.round(left)}px`;
    menu.style.top = `${Math.round(top)}px`;
  }

  function open(selectEl) {
    const rec = registry.get(selectEl);
    if (!rec || !rec.triggerEl || rec.triggerEl.disabled) return;
    if (activeSelectEl === selectEl && menuEl && !menuEl.hidden) {
      close();
      return;
    }
    close();

    const menu = ensureMenuEl();
    activeSelectEl = selectEl;
    const curVal = String(selectEl.value == null ? '' : selectEl.value);
    const checkIcon = typeof global.lucideIcon === 'function' ? global.lucideIcon('check', 'width="13" height="13"') : '';

    const htmlParts = [];
    rec.entries.forEach((item) => {
      if (!item) return;
      if (item.type === 'divider') {
        htmlParts.push('<div class="pd-col-select-divider" role="separator"></div>');
        return;
      }
      if (item.type === 'group') {
        htmlParts.push(`<div class="pd-col-select-group-label" role="presentation">${esc(item.label || '')}</div>`);
        return;
      }
      const val = String(item.value == null ? '' : item.value);
      const isSelected = val === curVal;
      const depth = Math.max(0, Math.min(4, Number(item.depth) || 0));
      const iconHtml = iconMarkupFor(item, 14);
      htmlParts.push(`
        <button type="button"
          class="pd-col-select-item${isSelected ? ' is-selected' : ''}${item.disabled ? ' is-disabled' : ''}"
          role="option"
          aria-selected="${isSelected ? 'true' : 'false'}"
          data-pd-col-val="${esc(val)}"
          style="--pd-depth:${depth}"
          ${item.disabled ? 'disabled' : ''}>
          ${iconHtml ? `<span class="pd-col-select-item-icon" aria-hidden="true">${iconHtml}</span>` : ''}
          <span class="pd-col-select-item-label">${esc(item.label || '')}</span>
          ${item.note ? `<span class="pd-col-select-item-note">${esc(item.note)}</span>` : ''}
          ${isSelected ? `<span class="pd-col-select-item-check" aria-hidden="true">${checkIcon}</span>` : ''}
        </button>`);
    });

    const scrollEl = menu.querySelector('.pd-col-select-scroll') || menu;
    scrollEl.innerHTML = htmlParts.length
      ? htmlParts.join('')
      : '<div class="pd-col-select-empty">선택할 컬렉션이 없습니다</div>';
    scrollEl.scrollTop = 0;

    rec.triggerEl.classList.add('is-open');
    rec.triggerEl.setAttribute('aria-expanded', 'true');
    positionMenu(rec.triggerEl);

    const selectedBtn = scrollEl.querySelector('.pd-col-select-item.is-selected:not(:disabled)')
      || scrollEl.querySelector('.pd-col-select-item:not(:disabled)');
    if (selectedBtn) {
      selectedBtn.scrollIntoView({ block: 'nearest' });
      selectedBtn.focus({ preventScroll: true });
    }
  }

  function renderTrigger(selectEl) {
    const rec = registry.get(selectEl);
    if (!rec || !rec.triggerEl) return;
    const curVal = String(selectEl.value == null ? '' : selectEl.value);
    const active = findOptionEntry(rec.entries, curVal);
    const label = active ? active.label : (rec.opts.placeholder || '선택');
    const showIcon = !rec.opts.hideTriggerIcon;
    const iconHtml = (showIcon && active) ? iconMarkupFor(active, 14) : '';
    const chevHtml = typeof global.lucideIcon === 'function'
      ? global.lucideIcon('chevron-down', 'width="13" height="13"')
      : '';

    rec.triggerEl.innerHTML = `
      ${iconHtml ? `<span class="pd-col-select-trigger-icon" aria-hidden="true">${iconHtml}</span>` : ''}
      <span class="pd-col-select-trigger-label">${esc(label)}</span>
      <span class="pd-col-select-trigger-chev" aria-hidden="true">${chevHtml}</span>`;
    rec.triggerEl.disabled = !!selectEl.disabled;
  }

  function selectValue(selectEl, value, emitChange) {
    const prev = String(selectEl.value == null ? '' : selectEl.value);
    const next = String(value == null ? '' : value);
    selectEl.value = next;
    renderTrigger(selectEl);
    if (emitChange && prev !== next) {
      selectEl.dispatchEvent(new Event('change', { bubbles: true }));
    }
  }

  function populateNativeSelect(selectEl, entries, desiredVal) {
    let html = '';
    let inOptgroup = false;
    entries.forEach((item) => {
      if (!item || item.type === 'divider') return;
      if (item.type === 'group') {
        if (inOptgroup) html += '</optgroup>';
        html += `<optgroup label="${esc(item.label || '')}">`;
        inOptgroup = true;
        return;
      }
      const depth = Math.max(0, Math.min(4, Number(item.depth) || 0));
      const pad = depth > 0 ? '\u3000'.repeat(depth) : '';
      const val = String(item.value == null ? '' : item.value);
      const note = item.note ? ` (${item.note})` : '';
      html += `<option value="${esc(val)}"${item.disabled ? ' disabled' : ''}>${esc(pad + (item.label || '') + note)}</option>`;
    });
    if (inOptgroup) html += '</optgroup>';
    selectEl.innerHTML = html;

    const match = findOptionEntry(entries, desiredVal);
    if (match && !match.disabled) {
      selectEl.value = String(match.value);
    } else {
      const first = findFirstEnabledEntry(entries);
      if (first) selectEl.value = String(first.value);
    }
  }

  function ensureTriggerEl(selectEl, opts) {
    let rec = registry.get(selectEl);
    if (rec && rec.triggerEl && rec.triggerEl.isConnected) {
      return rec;
    }
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.setAttribute('role', 'combobox');
    btn.setAttribute('aria-haspopup', 'listbox');
    btn.setAttribute('aria-expanded', 'false');
    const ariaLabel = (opts && opts.ariaLabel) || selectEl.getAttribute('aria-label') || '컬렉션 선택';
    btn.setAttribute('aria-label', ariaLabel);

    selectEl.hidden = true;
    selectEl.dataset.pdColSelectEnhanced = '1';
    if (selectEl.parentNode) {
      selectEl.parentNode.insertBefore(btn, selectEl.nextSibling);
    }

    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      open(selectEl);
    });
    btn.addEventListener('keydown', (e) => {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp' || e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        open(selectEl);
      }
    });

    rec = { selectEl, triggerEl: btn, entries: [], opts: opts || {}, visible: true };
    registry.set(selectEl, rec);
    return rec;
  }

  function applyTriggerClasses(triggerEl, opts) {
    const o = opts || {};
    const variant = o.variant || 'default';
    triggerEl.className = 'pd-col-select-trigger'
      + (variant !== 'default' ? ` is-${variant}` : '')
      + (o.fullWidth ? ' is-full' : '')
      + (o.extraClass ? ` ${o.extraClass}` : '');
  }

  /**
   * 원본 <select>와 커스텀 컬렉션 피커를 한 번에 동기화한다.
   */
  function sync(selectEl, entries, opts) {
    if (!selectEl) return null;
    const o = opts || {};
    const list = Array.isArray(entries) ? entries : [];
    const desiredVal = (o.value !== undefined && o.value !== null) ? String(o.value) : selectEl.value;
    populateNativeSelect(selectEl, list, desiredVal);

    const rec = ensureTriggerEl(selectEl, o);
    rec.entries = list;
    rec.opts = o;
    applyTriggerClasses(rec.triggerEl, o);
    if (o.ariaLabel) rec.triggerEl.setAttribute('aria-label', o.ariaLabel);
    if (typeof o.visible === 'boolean') {
      rec.visible = o.visible;
      rec.triggerEl.hidden = !o.visible;
    } else if (selectEl.style.display === 'none') {
      rec.visible = false;
      rec.triggerEl.hidden = true;
    }
    renderTrigger(selectEl);
    return rec.triggerEl;
  }

  function setVisible(selectEl, visible) {
    if (!selectEl) return;
    const show = !!visible;
    const rec = registry.get(selectEl);
    if (rec && rec.triggerEl) {
      rec.visible = show;
      rec.triggerEl.hidden = !show;
      if (!show && activeSelectEl === selectEl) close();
    } else {
      selectEl.style.display = show ? '' : 'none';
    }
  }

  function refreshTrigger(selectEl) {
    if (!selectEl) return;
    renderTrigger(selectEl);
  }

  global.PaperdanaCollectionSelect = {
    flattenTree,
    buildCollectionEntries,
    sync,
    setVisible,
    refreshTrigger,
    close,
  };
})(window);
