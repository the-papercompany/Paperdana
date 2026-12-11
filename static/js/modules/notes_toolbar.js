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
 * - 제목 레벨(H1~H3) 상호 교체, Enter 목록·인용 자동 이어쓰기, Tab/Shift+Tab 들여쓰기 지원.
 */
(function (global) {
  'use strict';

  function getToolbarIconHtml(action) {
    if (typeof global.lucideIcon !== 'function') return '';
    const attrs = 'width="13" height="13"';
    switch (action) {
      case 'h1': return global.lucideIcon('heading-1', attrs);
      case 'h2': return global.lucideIcon('heading-2', attrs);
      case 'h3': return global.lucideIcon('heading-3', attrs);
      case 'bold': return global.lucideIcon('bold', attrs);
      case 'italic': return global.lucideIcon('italic', attrs);
      case 'underline': return global.lucideIcon('underline', attrs);
      case 'strikethrough': return global.lucideIcon('strikethrough', attrs);
      case 'code': return global.lucideIcon('code', attrs);
      case 'hr': return global.lucideIcon('minus', attrs);
      case 'table': return global.lucideIcon('table', attrs);
      case 'link': return global.lucideIcon('link', attrs);
      default: return '';
    }
  }

  const TOOLBAR_ITEMS = [
    { action: 'h1', label: '제목 1 (#)', group: 'heading' },
    { action: 'h2', label: '제목 2 (##)', group: 'heading' },
    { action: 'h3', label: '제목 3 (###)', group: 'heading' },
    { action: 'bold', label: '굵게 (Ctrl+B)', group: 'inline' },
    { action: 'italic', label: '기울임 (Ctrl+I)', group: 'inline' },
    { action: 'underline', label: '밑줄 (Ctrl+U)', group: 'inline' },
    { action: 'strikethrough', label: '취소선 (Ctrl+Shift+X)', group: 'inline' },
    { action: 'code', label: '코드', group: 'insert' },
    { action: 'hr', label: '구분선 (---)', group: 'insert' },
    { action: 'table', label: '표 삽입', group: 'insert' },
    { action: 'link', label: '링크 (Ctrl+K)', group: 'insert' },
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

  function getSelectedLineBounds(val, start, end) {
    const lineStart = start > 0 ? (val.lastIndexOf('\n', start - 1) + 1) : 0;
    let lineEnd = val.indexOf('\n', end);
    if (lineEnd === -1) lineEnd = val.length;
    // 선택 끝이 다음 줄 맨 앞(\n 직후)이면 그 줄은 포함하지 않음
    if (end > start && val[end - 1] === '\n') {
      lineEnd = end - 1;
    }
    return { lineStart, lineEnd };
  }

  function applyHeadingAction(textarea, level) {
    const val = textarea.value || '';
    const start = textarea.selectionStart || 0;
    const end = textarea.selectionEnd || 0;
    const prefix = '#'.repeat(Math.max(1, Math.min(6, level))) + ' ';
    const { lineStart, lineEnd } = getSelectedLineBounds(val, start, end);

    const block = val.slice(lineStart, lineEnd);
    const lines = block.split('\n');
    const nonEmpty = lines.filter((l) => l.length > 0);
    const allHaveSame = nonEmpty.length > 0 && nonEmpty.every((l) => l.startsWith(prefix));

    let singleLineDelta = 0;
    const updatedLines = lines.map((line, idx) => {
      if (allHaveSame) {
        const next = line.startsWith(prefix) ? line.slice(prefix.length) : line;
        if (idx === 0) singleLineDelta = next.length - line.length;
        return next;
      }
      if (!line && lines.length > 1) return line;
      const stripped = line.replace(/^#{1,6}\s+/, '');
      const next = prefix + stripped;
      if (idx === 0) singleLineDelta = next.length - line.length;
      return next;
    });

    const replacement = updatedLines.join('\n');
    const newStart = (start === end)
      ? Math.max(lineStart, start + singleLineDelta)
      : lineStart;
    const newEnd = (start === end)
      ? newStart
      : lineStart + replacement.length;

    replaceRangeUndoSafe(textarea, lineStart, lineEnd, replacement, newStart, newEnd);
  }

  function applyLinePrefix(textarea, prefix) {
    const val = textarea.value || '';
    const start = textarea.selectionStart || 0;
    const end = textarea.selectionEnd || 0;
    const { lineStart, lineEnd } = getSelectedLineBounds(val, start, end);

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

  function applyHorizontalRule(textarea) {
    const val = textarea.value || '';
    const start = textarea.selectionStart || 0;
    const end = textarea.selectionEnd || 0;
    const before = val.slice(0, start);
    const after = val.slice(end);

    let lead = '\n\n';
    if (!before.length || before.endsWith('\n\n')) lead = '';
    else if (before.endsWith('\n')) lead = '\n';

    let trail = '\n\n';
    if (after.startsWith('\n\n')) trail = '';
    else if (after.startsWith('\n')) trail = '\n';

    const inserted = `${lead}---${trail}`;
    const caret = start + inserted.length;
    replaceRangeUndoSafe(textarea, start, end, inserted, caret, caret);
  }

  function applyTableAction(textarea) {
    const val = textarea.value || '';
    const start = textarea.selectionStart || 0;
    const end = textarea.selectionEnd || 0;
    const before = val.slice(0, start);
    const after = val.slice(end);

    let lead = '\n\n';
    if (!before.length || before.endsWith('\n\n')) lead = '';
    else if (before.endsWith('\n')) lead = '\n';

    const trail = (!after.length || after.startsWith('\n')) ? '' : '\n\n';
    const firstHeader = '열 1';
    const tpl = `| ${firstHeader} | 열 2 |\n| --- | --- |\n| 내용 | 내용 |`;
    const inserted = `${lead}${tpl}${trail}`;
    const selStart = start + lead.length + 2;
    const selEnd = selStart + firstHeader.length;
    replaceRangeUndoSafe(textarea, start, end, inserted, selStart, selEnd);
  }

  function applyLinkAction(textarea) {
    const val = textarea.value || '';
    const start = textarea.selectionStart || 0;
    const end = textarea.selectionEnd || 0;
    const selected = val.slice(start, end);

    if (!selected) {
      const label = '링크';
      const url = 'https://';
      const inserted = `[${label}](${url})`;
      replaceRangeUndoSafe(textarea, start, end, inserted, start + 1, start + 1 + label.length);
      return;
    }

    const trimmed = selected.trim();
    if (/^https?:\/\/\S+$/i.test(trimmed)) {
      const label = '링크';
      const inserted = `[${label}](${trimmed})`;
      replaceRangeUndoSafe(textarea, start, end, inserted, start + 1, start + 1 + label.length);
      return;
    }

    const url = 'https://';
    const inserted = `[${selected}](${url})`;
    const urlStart = start + 1 + selected.length + 2;
    replaceRangeUndoSafe(textarea, start, end, inserted, urlStart, urlStart + url.length);
  }

  function applyMarkdownAction(textarea, action) {
    if (!textarea || textarea.readOnly || textarea.disabled) return;
    switch (action) {
      case 'h1': applyHeadingAction(textarea, 1); break;
      case 'h2':
      case 'heading': applyHeadingAction(textarea, 2); break;
      case 'h3': applyHeadingAction(textarea, 3); break;
      case 'bold': applyInlineWrap(textarea, '**', '텍스트'); break;
      case 'italic': applyInlineWrap(textarea, '*', '텍스트'); break;
      case 'underline': applyInlineWrap(textarea, '++', '텍스트'); break;
      case 'strikethrough': applyInlineWrap(textarea, '~~', '텍스트'); break;
      case 'bullet': applyLinePrefix(textarea, '- '); break;
      case 'checklist': applyLinePrefix(textarea, '- [ ] '); break;
      case 'quote': applyLinePrefix(textarea, '> '); break;
      case 'code': applyCodeAction(textarea); break;
      case 'hr': applyHorizontalRule(textarea); break;
      case 'table': applyTableAction(textarea); break;
      case 'link': applyLinkAction(textarea); break;
      default: break;
    }
  }

  function handleListContinueOnEnter(textarea) {
    const val = textarea.value || '';
    const start = textarea.selectionStart || 0;
    const end = textarea.selectionEnd || 0;
    if (start !== end) return false;

    const lineStart = val.lastIndexOf('\n', Math.max(0, start - 1)) + 1;
    let lineEnd = val.indexOf('\n', start);
    if (lineEnd === -1) lineEnd = val.length;
    const beforeCaret = val.slice(lineStart, start);
    const atLineEnd = (start === lineEnd);

    // 1) 체크박스 목록: - [ ] / * [x]
    const mCheck = beforeCaret.match(/^(\s*)([-*])\s+\[[ xX]\]\s+(.*)$/);
    if (mCheck) {
      if (!mCheck[3].trim() && atLineEnd) {
        replaceRangeUndoSafe(textarea, lineStart, lineEnd, '', lineStart, lineStart);
        return true;
      }
      const nextPrefix = `\n${mCheck[1]}${mCheck[2]} [ ] `;
      const pos = start + nextPrefix.length;
      replaceRangeUndoSafe(textarea, start, end, nextPrefix, pos, pos);
      return true;
    }

    // 2) 글머리 목록: - / *
    const mBullet = beforeCaret.match(/^(\s*)([-*])\s+(.*)$/);
    if (mBullet) {
      if (!mBullet[3].trim() && atLineEnd) {
        replaceRangeUndoSafe(textarea, lineStart, lineEnd, '', lineStart, lineStart);
        return true;
      }
      const nextPrefix = `\n${mBullet[1]}${mBullet[2]} `;
      const pos = start + nextPrefix.length;
      replaceRangeUndoSafe(textarea, start, end, nextPrefix, pos, pos);
      return true;
    }

    // 3) 번호 목록: 1. / 2. ...
    const mOrdered = beforeCaret.match(/^(\s*)(\d+)\.\s+(.*)$/);
    if (mOrdered) {
      if (!mOrdered[3].trim() && atLineEnd) {
        replaceRangeUndoSafe(textarea, lineStart, lineEnd, '', lineStart, lineStart);
        return true;
      }
      const nextNum = (parseInt(mOrdered[2], 10) || 1) + 1;
      const nextPrefix = `\n${mOrdered[1]}${nextNum}. `;
      const pos = start + nextPrefix.length;
      replaceRangeUndoSafe(textarea, start, end, nextPrefix, pos, pos);
      return true;
    }

    // 4) 인용문: > ...
    const mQuote = beforeCaret.match(/^(\s*)(>+)\s?(.*)$/);
    if (mQuote) {
      if (!mQuote[3].trim() && atLineEnd) {
        replaceRangeUndoSafe(textarea, lineStart, lineEnd, '', lineStart, lineStart);
        return true;
      }
      const nextPrefix = `\n${mQuote[1]}${mQuote[2]} `;
      const pos = start + nextPrefix.length;
      replaceRangeUndoSafe(textarea, start, end, nextPrefix, pos, pos);
      return true;
    }

    return false;
  }

  function handleIndentOnTab(textarea, isOutdent) {
    const val = textarea.value || '';
    const start = textarea.selectionStart || 0;
    const end = textarea.selectionEnd || 0;
    const { lineStart, lineEnd } = getSelectedLineBounds(val, start, end);
    const block = val.slice(lineStart, lineEnd);
    const isMultiLine = block.includes('\n');
    const isStructuredLine = /^\s*(?:[-*]\s+|\d+\.\s+|>\s?)/.test(block);

    if (!isMultiLine && !isStructuredLine && start === end && !isOutdent) {
      replaceRangeUndoSafe(textarea, start, end, '  ', start + 2, start + 2);
      return;
    }

    const lines = block.split('\n');
    let firstLineDelta = 0;
    const updated = lines.map((line, idx) => {
      if (isOutdent) {
        let next = line;
        if (line.startsWith('  ')) next = line.slice(2);
        else if (line.startsWith('\t') || line.startsWith(' ')) next = line.slice(1);
        if (idx === 0) firstLineDelta = next.length - line.length;
        return next;
      }
      if (!line && lines.length > 1) return line;
      const next = '  ' + line;
      if (idx === 0) firstLineDelta = 2;
      return next;
    });

    const replacement = updated.join('\n');
    if (replacement === block) return;
    const newStart = (start === end)
      ? Math.max(lineStart, start + firstLineDelta)
      : lineStart;
    const newEnd = (start === end)
      ? newStart
      : lineStart + replacement.length;

    replaceRangeUndoSafe(textarea, lineStart, lineEnd, replacement, newStart, newEnd);
  }

  function bindMarkdownShortcuts(textarea) {
    if (!textarea || textarea.dataset.mdShortcutsBound === '1') return;
    textarea.dataset.mdShortcutsBound = '1';
    textarea.addEventListener('keydown', (e) => {
      if (textarea.readOnly || textarea.disabled) return;
      if (e.isComposing || e.keyCode === 229) return;

      const isCmdOrCtrl = e.ctrlKey || e.metaKey;

      // Enter: 목록·체크박스·인용 자동 이어쓰기 및 빈 항목 빠져나오기
      if (e.key === 'Enter' && !isCmdOrCtrl && !e.altKey && !e.shiftKey) {
        if (handleListContinueOnEnter(textarea)) {
          e.preventDefault();
          e.stopPropagation();
        }
        return;
      }

      // Tab / Shift+Tab: 2칸 들여쓰기·내어쓰기
      if (e.key === 'Tab' && !isCmdOrCtrl && !e.altKey) {
        e.preventDefault();
        e.stopPropagation();
        handleIndentOnTab(textarea, !!e.shiftKey);
        return;
      }

      if (!isCmdOrCtrl || e.altKey) return;
      const key = (e.key || '').toLowerCase();

      if (e.shiftKey) {
        if (key === 'x' || e.code === 'KeyX') {
          e.preventDefault();
          e.stopPropagation();
          applyMarkdownAction(textarea, 'strikethrough');
        }
        return;
      }

      if (key === 'b' || e.code === 'KeyB') {
        e.preventDefault();
        e.stopPropagation();
        applyMarkdownAction(textarea, 'bold');
      } else if (key === 'i' || e.code === 'KeyI') {
        e.preventDefault();
        e.stopPropagation();
        applyMarkdownAction(textarea, 'italic');
      } else if (key === 'u' || e.code === 'KeyU') {
        e.preventDefault();
        e.stopPropagation();
        applyMarkdownAction(textarea, 'underline');
      } else if (key === 'k' || e.code === 'KeyK') {
        e.preventDefault();
        e.stopPropagation();
        applyMarkdownAction(textarea, 'link');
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

    let prevGroup = null;
    for (let i = 0; i < TOOLBAR_ITEMS.length; i++) {
      const item = TOOLBAR_ITEMS[i];
      if (prevGroup && item.group !== prevGroup) {
        const div = document.createElement('span');
        div.className = 'md-toolbar-divider';
        div.setAttribute('aria-hidden', 'true');
        bar.appendChild(div);
      }
      prevGroup = item.group;

      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'btn-md-tool';
      btn.setAttribute('data-md-action', item.action);
      btn.setAttribute('aria-label', item.label);
      btn.setAttribute('data-tooltip', item.label);
      btn.setAttribute('data-tooltip-pos', 'bottom');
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
