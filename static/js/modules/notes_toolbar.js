/**
 * Paperdana — 편집 모드 전용 미니 마크다운 툴바 (notes_toolbar.js)
 *
 * 공용 경량 모듈로 아래 4개 메모 에디터에 동일하게 부착된다:
 *   1) 데스크톱 논문 상세 (#notesInput)
 *   2) 데스크톱 컬렉션 상세 (#colDetailNotesInput)
 *   3) 데스크톱 PDF 리더 통합 메모장 (#readerNotesTextarea)
 *   4) 모바일 논문 상세 (#mobileDetailNotesInput)
 *
 * 원칙:
 * - 편집 모드에서만 노출(보기 모드에서는 호스트/래퍼 숨김).
 * - mousedown preventDefault 로 텍스트 선택·포커스 유지.
 * - Undo 스택 보존을 위해 execCommand('insertText') 우선 적용 후 setRangeText 폴백 + input 이벤트 디스패치.
 */
(function (global) {
  'use strict';

  function getToolbarIconHtml(action) {
    if (typeof global.lucideIcon !== 'function') return '';
    const attrs = 'width="13" height="13"';
    switch (action) {
      case 'bold': return global.lucideIcon('bold', attrs);
      case 'italic': return global.lucideIcon('italic', attrs);
      case 'heading': return global.lucideIcon('heading-2', attrs);
      case 'bullet': return global.lucideIcon('list', attrs);
      case 'checklist': return global.lucideIcon('list-todo', attrs);
      case 'quote': return global.lucideIcon('quote', attrs);
      case 'code': return global.lucideIcon('code', attrs);
      default: return '';
    }
  }

  const TOOLBAR_ITEMS = [
    { action: 'bold', label: '굵게 (Ctrl+B)' },
    { action: 'italic', label: '기울임 (Ctrl+I)' },
    { action: 'heading', label: '소제목' },
    { action: 'bullet', label: '글머리 목록' },
    { action: 'checklist', label: '체크박스' },
    { action: 'quote', label: '인용' },
    { action: 'code', label: '인라인 코드' },
  ];

  function replaceRangeUndoSafe(textarea, start, end, text, selectStart, selectEnd) {
    const prevScrollTop = textarea.scrollTop;
    textarea.focus();
    textarea.setSelectionRange(start, end);

    let applied = false;
    try {
      if (typeof document.execCommand === 'function') {
        applied = document.execCommand('insertText', false, text);
      }
    } catch (_) {
      applied = false;
    }

    if (!applied) {
      if (typeof textarea.setRangeText === 'function') {
        textarea.setRangeText(text, start, end, 'end');
      } else {
        const val = textarea.value || '';
        textarea.value = val.slice(0, start) + text + val.slice(end);
      }
    }

    if (typeof selectStart === 'number' && typeof selectEnd === 'number') {
      textarea.setSelectionRange(selectStart, selectEnd);
    }
    textarea.scrollTop = prevScrollTop;
    textarea.dispatchEvent(new Event('input', { bubbles: true }));
  }

  function applyInlineWrap(textarea, marker, placeholder) {
    const val = textarea.value || '';
    const start = textarea.selectionStart || 0;
    const end = textarea.selectionEnd || 0;
    const mLen = marker.length;

    if (start === end) {
      const inserted = marker + placeholder + marker;
      replaceRangeUndoSafe(textarea, start, end, inserted, start + mLen, start + mLen + placeholder.length);
      return;
    }

    const selected = val.slice(start, end);
    // 이미 바깥쪽이 동일 마커로 감싸져 있으면 토글 해제
    if (start >= mLen && val.slice(start - mLen, start) === marker && val.slice(end, end + mLen) === marker) {
      replaceRangeUndoSafe(textarea, start - mLen, end + mLen, selected, start - mLen, end - mLen);
      return;
    }
    // 선택 자체에 양끝 마커가 포함돼 있으면 토글 해제
    if (selected.length >= mLen * 2 && selected.startsWith(marker) && selected.endsWith(marker)) {
      const inner = selected.slice(mLen, selected.length - mLen);
      replaceRangeUndoSafe(textarea, start, end, inner, start, start + inner.length);
      return;
    }

    const wrapped = marker + selected + marker;
    replaceRangeUndoSafe(textarea, start, end, wrapped, start + mLen, start + mLen + selected.length);
  }

  function applyLinePrefix(textarea, prefix) {
    const val = textarea.value || '';
    const start = textarea.selectionStart || 0;
    const end = textarea.selectionEnd || 0;

    const lineStart = val.lastIndexOf('\n', Math.max(0, start - 1)) + 1;
    let lineEnd = val.indexOf('\n', end);
    if (lineEnd === -1) lineEnd = val.length;
    // 선택 끝이 다음 줄 맨 앞(\n 직후)이면 그 줄은 포함하지 않음
    if (end > start && val[end - 1] === '\n') {
      lineEnd = end - 1;
    }

    const block = val.slice(lineStart, lineEnd);
    const lines = block.split('\n');
    const nonEmpty = lines.filter((l) => l.length > 0);
    const allHavePrefix = nonEmpty.length > 0 && nonEmpty.every((l) => l.startsWith(prefix));

    const updatedLines = lines.map((line) => {
      if (allHavePrefix) {
        return line.startsWith(prefix) ? line.slice(prefix.length) : line;
      }
      if (!line && lines.length > 1) return line;
      return prefix + line;
    });

    const replacement = updatedLines.join('\n');
    const newStart = (start === end)
      ? Math.max(lineStart, start + (allHavePrefix ? -prefix.length : prefix.length))
      : lineStart;
    const newEnd = (start === end)
      ? newStart
      : lineStart + replacement.length;

    replaceRangeUndoSafe(textarea, lineStart, lineEnd, replacement, newStart, newEnd);
  }

  function applyCodeAction(textarea) {
    const val = textarea.value || '';
    const start = textarea.selectionStart || 0;
    const end = textarea.selectionEnd || 0;
    const selected = val.slice(start, end);
    if (selected.includes('\n')) {
      const fence = '```';
      if (selected.startsWith(fence + '\n') && selected.endsWith('\n' + fence)) {
        const inner = selected.slice(fence.length + 1, selected.length - fence.length - 1);
        replaceRangeUndoSafe(textarea, start, end, inner, start, start + inner.length);
        return;
      }
      const wrapped = `${fence}\n${selected}\n${fence}`;
      replaceRangeUndoSafe(textarea, start, end, wrapped, start + fence.length + 1, start + fence.length + 1 + selected.length);
      return;
    }
    applyInlineWrap(textarea, '`', '코드');
  }

  function applyMarkdownAction(textarea, action) {
    if (!textarea || textarea.readOnly || textarea.disabled) return;
    switch (action) {
      case 'bold': applyInlineWrap(textarea, '**', '텍스트'); break;
      case 'italic': applyInlineWrap(textarea, '*', '텍스트'); break;
      case 'heading': applyLinePrefix(textarea, '## '); break;
      case 'bullet': applyLinePrefix(textarea, '- '); break;
      case 'checklist': applyLinePrefix(textarea, '- [ ] '); break;
      case 'quote': applyLinePrefix(textarea, '> '); break;
      case 'code': applyCodeAction(textarea); break;
      default: break;
    }
  }

  function bindMarkdownShortcuts(textarea) {
    if (!textarea || textarea.dataset.mdShortcutsBound === '1') return;
    textarea.dataset.mdShortcutsBound = '1';
    textarea.addEventListener('keydown', (e) => {
      if (textarea.readOnly || textarea.disabled) return;
      const isCmdOrCtrl = e.ctrlKey || e.metaKey;
      if (!isCmdOrCtrl || e.altKey || e.shiftKey) return;
      const key = (e.key || '').toLowerCase();
      if (key === 'b' || e.code === 'KeyB') {
        e.preventDefault();
        e.stopPropagation();
        applyMarkdownAction(textarea, 'bold');
      } else if (key === 'i' || e.code === 'KeyI') {
        e.preventDefault();
        e.stopPropagation();
        applyMarkdownAction(textarea, 'italic');
      }
    });
  }

  function attachMarkdownToolbar(textareaEl, containerEl) {
    if (!textareaEl || !containerEl) return null;
    bindMarkdownShortcuts(textareaEl);

    if (containerEl.dataset.mdToolbarAttached === '1') {
      return containerEl.querySelector('.md-mini-toolbar');
    }
    containerEl.dataset.mdToolbarAttached = '1';

    const bar = document.createElement('div');
    bar.className = 'md-mini-toolbar';
    bar.setAttribute('role', 'toolbar');
    bar.setAttribute('aria-label', '마크다운 서식');

    for (let i = 0; i < TOOLBAR_ITEMS.length; i++) {
      const item = TOOLBAR_ITEMS[i];
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'btn-md-tool';
      btn.setAttribute('data-md-action', item.action);
      btn.setAttribute('aria-label', item.label);
      btn.innerHTML = getToolbarIconHtml(item.action);
      btn.addEventListener('mousedown', (e) => {
        // 텍스트 영역 포커스 및 선택 영역 유지
        e.preventDefault();
      });
      btn.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        applyMarkdownAction(textareaEl, item.action);
      });
      bar.appendChild(btn);
    }

    containerEl.innerHTML = '';
    containerEl.appendChild(bar);
    return bar;
  }

  global.attachMarkdownToolbar = attachMarkdownToolbar;
  global.PaperdanaNotesToolbar = {
    attach: attachMarkdownToolbar,
    applyAction: applyMarkdownAction,
    ITEMS: TOOLBAR_ITEMS,
  };
})(window);
