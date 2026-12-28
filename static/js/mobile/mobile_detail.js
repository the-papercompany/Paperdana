/**
 * Paperdana Mobile WebApp — Full-Screen Detail View (Borderless Desktop Document DNA + OCC Notes + Edit Meta)
 */
(function (global) {
  'use strict';

  const M = global.MobileApp;
  const {
    Core,
    state,
    el,
    escapeHtml,
    safeExternalHref,
    iconHtml,
    refreshIcons,
    getMarkerLabel,
    renderCollectionIconHtml,
    formatAuthorDisplay,
    formatBiblioYear,
    formatDateTimeString,
    getPaperJournalText,
    splitAuthors,
    pushOverlayHistoryState,
    popOverlayHistoryIfNeeded,
  } = M;

  const DOC_TYPE_LABELS = {
    journal: '학술지 논문',
    article: '학술지 논문',
    book_chapter: '단행본 내 논문',
    book: '단행본',
    conference: '학회 발표',
    thesis: '학위 논문',
    report: '연구 보고서',
    other: '기타 자료',
  };

  const ANNOT_KIND_LABELS = {
    highlight: '하이라이트',
    underline: '밑줄',
    strikeout: '취소선',
    squiggly: '물결선',
    text: '메모',
    freetext: '텍스트',
    ink: '필기',
    other: '주석',
  };

  let detailLoadSeq = 0;
  let attachLoadSeq = 0;
  let detailHitsSeq = 0;
  let detailHitsCache = { key: '', data: null };
  let detailAnnotsSeq = 0;
  let detailAnnotsCache = { key: '', data: null };
  let editingMetaPaper = null;
  let initialEditMetaSnapshot = null;
  let autoLookupSeq = 0;
  let autoLookupController = null;
  let isSavingMetaLock = false;

  async function savePaperNotes(paperId, newNotes, statusElem, saveOpts = {}) {
    const forceOverwrite = Boolean(saveOpts && saveOpts.force);
    const useKeepalive = Boolean(saveOpts && saveOpts.keepalive);
    if (state.isReadOnly || (typeof Core.hasCapability === 'function' && !Core.hasCapability('edit_notes'))) {
      if (statusElem) {
        statusElem.className = 'notes-save-status is-warning';
        statusElem.textContent = '읽기 전용';
      }
      M.showMobileToast('읽기 전용 권한에서는 메모를 저장할 수 없습니다.', 'warning');
      return;
    }
    try {
      const paper = M.findMobilePaper(paperId);
      const res = await fetch(`/api/papers/${paperId}/notes`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        ...(useKeepalive ? { keepalive: true } : {}),
        body: JSON.stringify({
          notes: newNotes,
          base_rev: (paper && Number.isInteger(paper.rev)) ? paper.rev : null,
          ...(forceOverwrite ? { force: true } : {})
        })
      });
      if (res.status === 409) {
        const errData = await res.json().catch(() => ({}));
        const detail = (errData && typeof errData.detail === 'object' && errData.detail) ? errData.detail : errData;
        if (detail && detail.error_code === 'LIBRARY_MISMATCH') {
          if (statusElem) {
            statusElem.className = 'notes-save-status is-warning';
            statusElem.textContent = '서재 불일치';
          }
          return;
        }
        if (statusElem) {
          statusElem.className = 'notes-save-status is-warning';
          statusElem.textContent = '저장 충돌';
        }
        const serverNotes = typeof detail.server_notes === 'string' ? detail.server_notes : null;
        const serverRev = Number.isInteger(detail.server_rev) ? detail.server_rev : null;
        if (typeof M.openBottomSheet === 'function') {
          const bodyHtml = `
            <div class="mobile-reader-unsaved-body">
              <p class="mobile-reader-unsaved-desc">
                다른 기기에서 메모가 먼저 수정되었습니다. 어떻게 처리할까요?
              </p>
              <div class="mobile-reader-unsaved-actions">
                <button type="button" class="btn btn-primary" id="btnMobNotesConflictReload">서버 최신 메모 불러오기</button>
                <button type="button" class="btn btn-secondary btn-danger-outline" id="btnMobNotesConflictOverwrite">내 메모로 덮어쓰기</button>
              </div>
            </div>
          `;
          M.openBottomSheet('메모 저장 충돌', bodyHtml);
          const btnReload = document.getElementById('btnMobNotesConflictReload');
          if (btnReload) {
            btnReload.addEventListener('click', () => {
              M.closeBottomSheet();
              if (serverNotes !== null) {
                M.syncPaperAcrossState({
                  id: paperId,
                  notes: serverNotes,
                  has_notes: Boolean(serverNotes.trim()),
                  ...(serverRev !== null ? { rev: serverRev } : {})
                });
                if (state.activeFullDetailPaper && Number(state.activeFullDetailPaper.id) === Number(paperId)) {
                  const inputEl = document.getElementById('mobileDetailNotesInput');
                  const previewEl = document.getElementById('mobileDetailNotesPreview');
                  if (inputEl) inputEl.value = serverNotes;
                  if (previewEl) {
                    previewEl.innerHTML = renderDetailMarkdownPreview(serverNotes);
                    refreshIcons(previewEl);
                  }
                  if (statusElem) {
                    statusElem.className = 'notes-save-status is-saved';
                    statusElem.textContent = '최신본 반영됨';
                  }
                }
              }
            });
          }
          const btnOverwrite = document.getElementById('btnMobNotesConflictOverwrite');
          if (btnOverwrite) {
            btnOverwrite.addEventListener('click', async () => {
              M.closeBottomSheet();
              await savePaperNotes(paperId, newNotes, statusElem, { force: true });
            });
          }
        } else {
          M.showMobileToast('다른 기기에서 먼저 수정되어 메모가 저장되지 않았습니다.', 'warning', 5000);
        }
        return;
      }
      if (!res.ok) throw new Error('메모 저장 실패');
      const saved = await res.json().catch(() => ({}));
      M.syncPaperAcrossState({
        id: paperId,
        notes: newNotes,
        has_notes: Boolean(newNotes && newNotes.trim()),
        ...(Number.isInteger(saved.rev) ? { rev: saved.rev } : {})
      });
      if (statusElem) {
        statusElem.className = 'notes-save-status is-saved';
        statusElem.textContent = '저장됨';
      }
      M.updateMobilePaperItemInDom(paperId);
    } catch (e) {
      if (statusElem) {
        statusElem.className = 'notes-save-status is-error';
        statusElem.textContent = '저장 실패';
      }
      console.error(e);
    }
  }

  function flushPendingDetailNotes(statusElemOverride = null, flushOpts = {}) {
    if (state.notesSaveTimer) {
      clearTimeout(state.notesSaveTimer);
      state.notesSaveTimer = null;
      const closingPaper = state.activeFullDetailPaper;
      const notesInput = document.getElementById('mobileDetailNotesInput');
      const statusEl = statusElemOverride || document.getElementById('mobileDetailNotesStatus');
      if (closingPaper && notesInput && notesInput.value !== (closingPaper.notes || '')) {
        savePaperNotes(closingPaper.id, notesInput.value, statusEl, { keepalive: Boolean(flushOpts && flushOpts.keepalive) });
      } else if (statusEl && statusEl.textContent === '저장 중...') {
        statusEl.className = 'notes-save-status is-saved';
        statusEl.textContent = '저장됨';
      }
    }
  }

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') {
      flushPendingDetailNotes(null, { keepalive: true });
    }
  });
  global.addEventListener('pagehide', () => {
    flushPendingDetailNotes(null, { keepalive: true });
  });

  function renderDetailMarkdownPreview(notesText) {
    const clean = String(notesText || '').trim();
    if (!clean) {
      return '<p class="detail-empty-note">작성된 메모가 없습니다</p>';
    }
    if (Core && typeof Core.renderMarkdown === 'function') {
      return Core.renderMarkdown(clean, {
        allowDeepLinks: true,
        hardLineBreaks: true,
        wrapperClass: 'markdown-body detail-md-body'
      });
    }
    return `<div class="detail-plain-note">${escapeHtml(clean)}</div>`;
  }

  function parseExtraMetaObject(raw) {
    if (!raw) return {};
    if (typeof raw === 'object') return raw;
    try {
      const parsed = JSON.parse(raw);
      return (parsed && typeof parsed === 'object') ? parsed : {};
    } catch (_) {
      return {};
    }
  }

  function quoteFilterVal(prefix, raw) {
    const val = String(raw || '').trim();
    if (!val) return '';
    return /\s/.test(val) ? `${prefix}:"${val}"` : `${prefix}:${val}`;
  }

  function getDetailMetaSpec() {
    if (state.currentTab !== 'search') return null;
    const q = String(state.searchQuery || '').trim();
    if (!q || !Core || typeof Core.parseMetaHighlightSpec !== 'function') return null;
    const spec = Core.parseMetaHighlightSpec(q);
    return (spec && spec.active) ? spec : null;
  }

  function hlDetailField(rawText, fieldName, spec) {
    const str = rawText === null || rawText === undefined ? '' : String(rawText);
    if (!str) return '';
    const activeSpec = spec !== undefined ? spec : getDetailMetaSpec();
    if (activeSpec && activeSpec.active && Core && typeof Core.getMetaHighlightTerms === 'function' && typeof Core.highlightMetaTextHtml === 'function') {
      const terms = Core.getMetaHighlightTerms(activeSpec, fieldName);
      if (terms.length) return Core.highlightMetaTextHtml(str, terms).html;
    }
    return escapeHtml(str);
  }

  function buildInlineBiblioBarHtml(paper, metaSpec) {
    const segments = [];

    const authors = splitAuthors(paper.authors);
    if (authors.length > 0) {
      const authorsHtml = authors.map(a => {
        const q = quoteFilterVal('a', a);
        return `<button type="button" class="biblio-link is-author" data-filter-query="${escapeHtml(q)}">${hlDetailField(a, 'authors', metaSpec)}</button>`;
      }).join('<span class="biblio-plain-text">, </span>');
      segments.push(authorsHtml);
    } else {
      segments.push(`<span class="biblio-plain-text">${formatAuthorDisplay(paper.authors)}</span>`);
    }

    const extraMeta = parseExtraMetaObject(paper.extra_meta);
    const translator = String(paper.translator || extraMeta.translator || '').trim();
    if (translator) {
      segments.push(`<span class="biblio-plain-text biblio-translator">(${escapeHtml(translator)} 역)</span>`);
    }

    const biblioYear = formatBiblioYear(paper.year, paper.month);
    const cleanYearOnly = paper.year && paper.year !== 'Unknown' ? String(paper.year).replace(/[년\s]/g, '').trim() : '';
    if (biblioYear && cleanYearOnly) {
      segments.push(`<button type="button" class="biblio-link is-year" data-filter-query="${escapeHtml(`y:${cleanYearOnly}`)}">${hlDetailField(biblioYear, 'year', metaSpec)}</button>`);
    } else if (biblioYear) {
      segments.push(`<span class="biblio-link is-year">${escapeHtml(biblioYear)}</span>`);
    }

    const journalText = getPaperJournalText(paper);
    const cleanJournal = String(paper.journal || '').trim();
    if (journalText) {
      if (cleanJournal) {
        const jq = quoteFilterVal('j', cleanJournal);
        segments.push(`<button type="button" class="biblio-link is-journal" data-filter-query="${escapeHtml(jq)}">${hlDetailField(journalText, 'journal', metaSpec)}</button>`);
      } else {
        segments.push(`<span class="biblio-link is-journal">${hlDetailField(journalText, 'journal', metaSpec)}</span>`);
      }
    }

    const publisher = String(paper.publisher || '').trim();
    const publishCity = String(paper.publish_city || extraMeta.publish_city || '').trim();
    const publisherDisplay = (publishCity && publisher)
      ? `${publishCity}: ${publisher}`
      : (publishCity || publisher);
    if (publisherDisplay) {
      segments.push(`<span class="biblio-plain-text">${hlDetailField(publisherDisplay, 'publisher', metaSpec)}</span>`);
    }

    const copyBtnHtml = `
      <button type="button" class="btn-copy-biblio-icon" id="btnDetailCopyCitation" aria-label="서지정보 복사">
        ${iconHtml('copy', 'width="14" height="14"')}
      </button>
    `;

    return segments.join('<span class="biblio-sep">•</span>') + copyBtnHtml;
  }

  function buildKeywordsChipsHtml(rawKeywords, metaSpec) {
    const clean = String(rawKeywords || '').trim();
    if (!clean) return '';
    const tokens = clean.split(/[,;·•]+/).map(k => k.trim()).filter(Boolean);
    if (!tokens.length) return '';
    return tokens.map(kw => {
      const q = quoteFilterVal('k', kw);
      return `<button type="button" class="detail-tag-chip" data-filter-query="${escapeHtml(q)}">${hlDetailField(kw, 'keywords', metaSpec)}</button>`;
    }).join('');
  }

  const MOBILE_LANGUAGE_LABELS = {
    ko: '한국어', en: '영어', ja: '일본어', zh: '중국어',
    fr: '프랑스어', de: '독일어', es: '스페인어', ru: '러시아어',
    it: '이탈리아어', pt: '포르투갈어', ar: '아랍어', vi: '베트남어',
    th: '태국어', mn: '몽골어', id: '인도네시아어', tr: '튀르키예어',
    nl: '네덜란드어', pl: '폴란드어', sv: '스웨덴어'
  };

  function buildSubBiblioRowsHtml(paper) {
    const dtLabel = paper.doc_type ? (DOC_TYPE_LABELS[paper.doc_type] || paper.doc_type) : '-';
    const rawLang = String(paper.language || '').trim();
    const langVal = rawLang ? escapeHtml(MOBILE_LANGUAGE_LABELS[rawLang.toLowerCase()] || rawLang) : '-';
    const rawDoi = String(paper.doi || '').trim();
    const doiHtml = rawDoi
      ? `<a href="${safeExternalHref(rawDoi.startsWith('http') ? rawDoi : `https://doi.org/${rawDoi}`)}" target="_blank" rel="noopener noreferrer">${escapeHtml(rawDoi)}</a>`
      : '-';

    const urls = String(paper.url || '').split('\n').map(u => u.trim()).filter(Boolean);
    const urlHtml = urls.length
      ? urls.map(u => `<div><a href="${safeExternalHref(u)}" target="_blank" rel="noopener noreferrer">${escapeHtml(u)}</a></div>`).join('')
      : '-';

    const rows = [
      `<div class="detail-kv-row"><span class="kv-label">자료 형태</span><span class="kv-val">${escapeHtml(dtLabel)}</span></div>`,
      `<div class="detail-kv-row"><span class="kv-label">언어</span><span class="kv-val">${langVal}</span></div>`,
      `<div class="detail-kv-row"><span class="kv-label">DOI</span><span class="kv-val">${doiHtml}</span></div>`,
      `<div class="detail-kv-row"><span class="kv-label">URL</span><span class="kv-val">${urlHtml}</span></div>`,
    ];
    const extraMeta = parseExtraMetaObject(paper.extra_meta);
    const translatorVal = String(paper.translator || extraMeta.translator || '').trim();
    if (translatorVal) {
      rows.push(`<div class="detail-kv-row"><span class="kv-label">역자</span><span class="kv-val">${escapeHtml(translatorVal)}</span></div>`);
    }
    const publishCityVal = String(paper.publish_city || extraMeta.publish_city || '').trim();
    if (publishCityVal) {
      rows.push(`<div class="detail-kv-row"><span class="kv-label">출판도시</span><span class="kv-val">${escapeHtml(publishCityVal)}</span></div>`);
    }
    const isbnVal = String(paper.isbn || '').trim();
    if (isbnVal) {
      rows.push(`<div class="detail-kv-row"><span class="kv-label">ISBN</span><span class="kv-val">${escapeHtml(isbnVal)}</span></div>`);
    }
    const rawTags = String(paper.tags || paper.custom_tags || '').trim();
    if (rawTags) {
      rows.push(`<div class="detail-kv-row"><span class="kv-label">태그</span><span class="kv-val">${hlDetailField(rawTags, 'tags')}</span></div>`);
    }
    return rows.join('');
  }

  function buildPdfFileRowsHtml(paper, metaSpec) {
    const filenameVal = paper.filename ? hlDetailField(paper.filename, 'filename', metaSpec) : '-';
    const pagesVal = paper.page_count ? `${escapeHtml(String(paper.page_count))}쪽` : '-';
    const sizeVal = paper.file_size ? escapeHtml(M.formatFileSize(paper.file_size)) : '-';
    const annotVal = paper.has_pdf_annotations === undefined ? '-' : (paper.has_pdf_annotations ? '있음' : '없음');
    return `
      <div class="detail-kv-row"><span class="kv-label">파일 이름</span><span class="kv-val">${filenameVal}</span></div>
      <div class="detail-kv-row"><span class="kv-label">페이지 수</span><span class="kv-val">${pagesVal}</span></div>
      <div class="detail-kv-row"><span class="kv-label">파일 용량</span><span class="kv-val">${sizeVal}</span></div>
      <div class="detail-kv-row"><span class="kv-label">파일 내 주석</span><span class="kv-val">${annotVal}</span></div>
    `;
  }

  function buildDbMetaRowsHtml(paper) {
    const rows = [
      `<div class="detail-kv-row"><span class="kv-label">DB ID</span><span class="kv-val">#${paper.id}</span></div>`,
      `<div class="detail-kv-row"><span class="kv-label">등록일시</span><span class="kv-val">${escapeHtml(formatDateTimeString(paper.created_at))}</span></div>`,
      `<div class="detail-kv-row"><span class="kv-label">갱신일시</span><span class="kv-val">${escapeHtml(formatDateTimeString(paper.updated_at))}</span></div>`,
    ];
    return rows.join('');
  }

  function renderDetailViewContent(paper, opts = {}) {
    if (!el.mobileDetailBody) return;
    const metaSpec = getDetailMetaSpec();
    const title = hlDetailField(paper.title || paper.filename || '제목 없음', paper.title ? 'title' : 'filename', metaSpec);
    const subtitle = paper.subtitle ? hlDetailField(paper.subtitle, 'subtitle', metaSpec) : '';
    const abstractRaw = String(paper.abstract || '').trim();
    const abstractTerms = (metaSpec && Core && typeof Core.getMetaHighlightTerms === 'function')
      ? Core.getMetaHighlightTerms(metaSpec, 'abstract') : [];
    const abstractHl = (abstractRaw && abstractTerms.length && Core && typeof Core.highlightMetaTextHtml === 'function')
      ? Core.highlightMetaTextHtml(abstractRaw, abstractTerms)
      : { html: escapeHtml(abstractRaw), hasHit: false };
    const abstractText = abstractHl.html;
    // 검색어가 초록에 일치하면 바로 보이도록 접기 해제
    const shouldClampAbstract = abstractRaw.length > 180 && !abstractHl.hasHit;
    const notes = paper.notes || '';
    const keywordsHtml = buildKeywordsChipsHtml(paper.keywords, metaSpec);

    if (el.btnMobileDetailReadPdf) {
      el.btnMobileDetailReadPdf.disabled = Boolean(paper.is_missing);
    }

    const starLabel = escapeHtml(getMarkerLabel('star'));
    const heartLabel = escapeHtml(getMarkerLabel('heart'));
    const circleLabel = escapeHtml(getMarkerLabel('circle'));
    const checkLabel = escapeHtml(getMarkerLabel('check'));
    const crossLabel = escapeHtml(getMarkerLabel('cross'));

    const colsHtml = Array.isArray(paper.collections) && paper.collections.length > 0
      ? paper.collections.map(c => `
          <span class="collection-badge">
            ${renderCollectionIconHtml(c.icon, 13)}
            <span>${escapeHtml(c.name || '')}</span>
          </span>
        `).join('')
      : '<span class="detail-col-empty">소속 컬렉션 없음</span>';

    const missingBannerHtml = paper.is_missing ? `
      <div class="detail-missing-banner" role="alert">
        ${iconHtml('triangle-alert', 'width="16" height="16"')}
        <span>원본 PDF를 찾을 수 없음</span>
      </div>
    ` : '';

    el.mobileDetailBody.innerHTML = `
      ${missingBannerHtml}

      <div class="detail-head-zone">
        <h1 class="detail-paper-title">${title}</h1>
        ${subtitle ? `<p class="detail-paper-subtitle">${subtitle}</p>` : ''}
        <div class="detail-biblio-bar">
          ${buildInlineBiblioBarHtml(paper, metaSpec)}
        </div>
      </div>

      <div class="detail-markers-row">
        <div class="sheet-markers-bar">
          <button type="button" class="marker-toggle-btn star ${paper.is_starred ? 'active' : ''}" data-marker-type="star" aria-label="${starLabel}">
            ${iconHtml('star', 'width="17" height="17"')}
          </button>
          <button type="button" class="marker-toggle-btn heart ${paper.is_favorite ? 'active' : ''}" data-marker-type="heart" aria-label="${heartLabel}">
            ${iconHtml('heart', 'width="17" height="17"')}
          </button>
          <button type="button" class="marker-toggle-btn circle ${paper.is_circle ? 'active' : ''}" data-marker-type="circle" aria-label="${circleLabel}">
            ${iconHtml('circle', 'width="17" height="17"')}
          </button>
          <button type="button" class="marker-toggle-btn cross ${paper.is_cross ? 'active' : ''}" data-marker-type="cross" aria-label="${crossLabel}">
            ${iconHtml('x', 'width="17" height="17"')}
          </button>
          <button type="button" class="marker-toggle-btn check ${paper.is_checked ? 'active' : ''}" data-marker-type="check" aria-label="${checkLabel}">
            ${iconHtml('check', 'width="17" height="17"')}
          </button>
          <span class="marker-bar-divider" aria-hidden="true"></span>
          <button type="button" class="marker-toggle-btn hide ${paper.is_hidden ? 'active' : ''}" id="btnDetailToggleHide" aria-label="${paper.is_hidden ? '글 숨김 해제' : '숨기기'}">
            ${iconHtml('eye-off', 'width="16" height="16"')}
          </button>
        </div>
      </div>

      <div id="mobileDetailSearchHitsSection" class="detail-section-block hidden"></div>

      <div class="detail-section-block">
        <div class="detail-section-header">
          <div class="detail-section-title-wrap">
            ${iconHtml('notepad-text', 'width="16" height="16"')}
            <span>간단 메모</span>
          </div>
        </div>
        <div id="mobileDetailNotesPreview" class="detail-notes-preview">${renderDetailMarkdownPreview(notes)}</div>
        <div id="mobileDetailNotesToolbarHost" class="md-toolbar-host md-toolbar-host-mobile hidden"></div>
        <textarea id="mobileDetailNotesInput" class="sheet-notes-textarea detail-notes-editor hidden">${escapeHtml(notes)}</textarea>
        <div class="notes-bottom-footer">
          <div class="notes-mode-segmented-control" role="group" aria-label="메모장 모드">
            <button type="button" class="btn-notes-mode" id="btnDetailNotesEdit" aria-label="편집 모드">
              ${iconHtml('pencil', 'width="13" height="13"')}
            </button>
            <button type="button" class="btn-notes-mode active" id="btnDetailNotesPreview" aria-label="보기 모드">
              ${iconHtml('eye', 'width="13" height="13"')}
            </button>
          </div>
          <span id="mobileDetailNotesStatus" class="notes-save-status"></span>
        </div>
      </div>

      <div id="mobileDetailAnnotationsSection" class="detail-section-block hidden"></div>

      <div class="detail-section-block" id="mobileDetailAttachmentsSection">
        <div class="detail-section-header">
          <div class="detail-section-title-wrap">
            ${iconHtml('paperclip', 'width="16" height="16"')}
            <span>연결 문서</span>
          </div>
          <input type="file" id="mobileDetailAttachInput" class="hidden">
          <button type="button" class="btn-section-quick-add" id="btnMobileAddAttachment">
            ${iconHtml('plus', 'width="13" height="13"')}
            <span>문서 연결</span>
          </button>
        </div>
        <div id="mobileDetailAttachmentsList" class="detail-attachments-list">
          <p class="detail-empty-note">불러오는 중...</p>
        </div>
      </div>

      ${abstractText ? `
        <div class="detail-section-block">
          <div class="detail-section-header">
            <div class="detail-section-title-wrap">
              ${iconHtml('summary', 'width="16" height="16"')}
              <span>초록</span>
            </div>
            ${shouldClampAbstract ? '<button type="button" class="btn-section-quick-add" id="btnToggleDetailAbstract">더보기</button>' : ''}
          </div>
          <p id="mobileDetailAbstractText" class="detail-abstract-text${shouldClampAbstract ? ' is-clamped' : ''}">${abstractText}</p>
        </div>
      ` : ''}

      ${keywordsHtml ? `
        <div class="detail-section-block">
          <div class="detail-section-header">
            <div class="detail-section-title-wrap">
              ${iconHtml('key-round', 'width="16" height="16"')}
              <span>키워드</span>
            </div>
          </div>
          <div class="detail-keywords-row">${keywordsHtml}</div>
        </div>
      ` : ''}

      <div class="detail-section-block">
        <div class="detail-section-header">
          <div class="detail-section-title-wrap">
            ${iconHtml('bookmark', 'width="16" height="16"')}
            <span>소속 컬렉션</span>
          </div>
        </div>
        <div class="detail-cols-row">
          ${colsHtml}
          <button type="button" class="btn-add-collection-chip" id="btnDetailEditCollections" aria-label="소속 컬렉션 변경">
            ${iconHtml('plus', 'width="13" height="13"')}
          </button>
        </div>
      </div>

      <div class="detail-section-block">
        <div class="detail-section-header">
          <div class="detail-section-title-wrap">
            ${iconHtml('book-text', 'width="16" height="16"')}
            <span>부가 서지정보</span>
          </div>
        </div>
        <div class="detail-kv-list">${buildSubBiblioRowsHtml(paper)}</div>
      </div>

      <div class="detail-section-block">
        <div class="detail-section-header">
          <div class="detail-section-title-wrap">
            ${iconHtml('file', 'width="16" height="16"')}
            <span>PDF 파일 정보</span>
          </div>
          <div class="detail-section-actions">
            <button type="button" class="btn-section-quick-add" id="btnDetailSharePdf" ${paper.is_missing ? 'disabled' : ''}>
              ${iconHtml('share-2', 'width="13" height="13"')}
              <span>공유</span>
            </button>
            <button type="button" class="btn-section-quick-add" id="btnDetailDownloadPdf" ${paper.is_missing ? 'disabled' : ''}>
              ${iconHtml('download', 'width="13" height="13"')}
              <span>다운로드</span>
            </button>
          </div>
        </div>
        <div class="detail-kv-list">${buildPdfFileRowsHtml(paper, metaSpec)}</div>
      </div>

      <details class="detail-advanced-card" id="mobileDetailAdvancedCard">
        <summary class="detail-advanced-summary">
          <span class="detail-section-title-wrap">
            ${iconHtml('database', 'width="16" height="16"')}
            <span>Paperdana DB 등록 정보</span>
          </span>
          ${iconHtml('chevron-down', 'width="15" height="15"')}
        </summary>
        <div class="detail-advanced-body">
          <div class="detail-kv-list">${buildDbMetaRowsHtml(paper)}</div>
        </div>
      </details>
    `;

    refreshIcons(el.mobileDetailBody);

    // 검색 중이면 메모 프리뷰에도 검색어 강조 적용
    const notesPreviewEl = document.getElementById('mobileDetailNotesPreview');
    if (notesPreviewEl && metaSpec && Core && typeof Core.getMetaHighlightTerms === 'function' && typeof Core.highlightMetaDomText === 'function') {
      const memoTerms = Core.getMetaHighlightTerms(metaSpec, 'memo');
      if (memoTerms.length) Core.highlightMetaDomText(notesPreviewEl, memoTerms);
    }

    el.mobileDetailBody.querySelectorAll('[data-filter-query]').forEach(chip => {
      chip.addEventListener('click', () => {
        const q = chip.dataset.filterQuery;
        if (q && typeof M.applyFieldFilterFromDetail === 'function') {
          M.applyFieldFilterFromDetail(q);
        }
      });
    });

    const btnCite = document.getElementById('btnDetailCopyCitation');
    if (btnCite) {
      btnCite.addEventListener('click', () => M.copyPaperCitation(paper.id));
    }

    const btnSharePdf = document.getElementById('btnDetailSharePdf');
    if (btnSharePdf) {
      btnSharePdf.addEventListener('click', () => {
        if (typeof M.sharePaperPdf === 'function') M.sharePaperPdf(paper.id, paper.filename);
        else M.downloadOrSharePaperPdf(paper.id, paper.filename);
      });
    }

    const btnDlPdf = document.getElementById('btnDetailDownloadPdf');
    if (btnDlPdf) {
      btnDlPdf.addEventListener('click', () => M.downloadOrSharePaperPdf(paper.id, paper.filename));
    }

    const btnColEdit = document.getElementById('btnDetailEditCollections');
    if (btnColEdit) {
      btnColEdit.addEventListener('click', () => M.openPaperCollectionsAssignSheet(paper.id));
    }

    const btnToggleHide = document.getElementById('btnDetailToggleHide');
    if (btnToggleHide) {
      btnToggleHide.addEventListener('click', async () => {
        if (state.isReadOnly || (typeof Core.hasCapability === 'function' && !Core.hasCapability('edit_biblio'))) {
          M.showMobileToast('읽기 전용 권한에서는 숨김 상태를 변경할 수 없습니다.', 'warning');
          return;
        }
        try {
          const res = await fetch(`/api/papers/${paper.id}/hidden`, {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({})
          });
          const data = await res.json().catch(() => ({}));
          if (!res.ok) throw new Error(data.detail || '숨김 상태 변경 실패');
          const newHidden = Boolean(data.is_hidden);
          M.syncPaperAcrossState({ id: paper.id, is_hidden: newHidden ? 1 : 0 });
          btnToggleHide.classList.toggle('active', newHidden);
          await M.loadPapers();
          if (state.currentTab === 'search' && typeof M.runMobileServerSearch === 'function') {
            M.runMobileServerSearch(state.searchQuery);
          }
          M.showMobileToast(newHidden ? '글을 숨겼습니다.' : '글 숨김을 해제했습니다.', 'success');
        } catch (err) {
          M.showMobileToast((err && err.message) || '숨김 처리 실패', 'error');
        }
      });
    }

    const btnAbstractToggle = document.getElementById('btnToggleDetailAbstract');
    const abstractEl = document.getElementById('mobileDetailAbstractText');
    if (btnAbstractToggle && abstractEl) {
      btnAbstractToggle.addEventListener('click', () => {
        const clamped = abstractEl.classList.toggle('is-clamped');
        btnAbstractToggle.textContent = clamped ? '더보기' : '접기';
      });
    }

    const attachInput = document.getElementById('mobileDetailAttachInput');
    const btnAddAttach = document.getElementById('btnMobileAddAttachment');
    if (btnAddAttach && attachInput) {
      btnAddAttach.addEventListener('click', () => {
        if (state.isReadOnly || (typeof Core.hasCapability === 'function' && !Core.hasCapability('upload_pdf'))) {
          M.showMobileToast('읽기 전용 권한에서는 문서를 연결할 수 없습니다.', 'warning');
          return;
        }
        attachInput.click();
      });
      attachInput.addEventListener('change', async () => {
        const f = attachInput.files && attachInput.files[0];
        if (!f) return;
        await uploadMobileAttachment(paper.id, f, btnAddAttach);
        attachInput.value = '';
      });
    }

    if (opts.skipAttachmentsFetch && Array.isArray(paper.attachments)) {
      renderLinkedDocsList(paper.id, paper.attachments, paper.web_links || []);
    } else {
      loadMobileLinkedDocs(paper.id);
    }

    el.mobileDetailBody.querySelectorAll('.marker-toggle-btn[data-marker-type]').forEach(btn => {
      btn.addEventListener('click', async () => {
        await M.togglePaperMarker(paper.id, btn.dataset.markerType, btn);
      });
    });

    const previewEl = document.getElementById('mobileDetailNotesPreview');
    const toolbarHost = document.getElementById('mobileDetailNotesToolbarHost');
    const inputEl = document.getElementById('mobileDetailNotesInput');
    const btnEditMode = document.getElementById('btnDetailNotesEdit');
    const btnPreviewMode = document.getElementById('btnDetailNotesPreview');
    const statusEl = document.getElementById('mobileDetailNotesStatus');

    if (inputEl && toolbarHost && typeof window.attachMarkdownToolbar === 'function') {
      window.attachMarkdownToolbar(inputEl, toolbarHost);
    }

    M.bindDeepLinksInContainer(previewEl, paper.id);

    const switchToEdit = () => {
      if (state.isReadOnly || (typeof Core.hasCapability === 'function' && !Core.hasCapability('edit_notes'))) {
        M.showMobileToast('읽기 전용 권한에서는 메모를 편집할 수 없습니다.', 'warning');
        return;
      }
      if (!previewEl || !inputEl) return;
      previewEl.classList.add('hidden');
      if (toolbarHost) toolbarHost.classList.remove('hidden');
      inputEl.classList.remove('hidden');
      if (btnEditMode) btnEditMode.classList.add('active');
      if (btnPreviewMode) btnPreviewMode.classList.remove('active');
      inputEl.focus();
    };

    const switchToPreview = () => {
      if (!previewEl || !inputEl) return;
      flushPendingDetailNotes(statusEl);
      previewEl.innerHTML = renderDetailMarkdownPreview(inputEl.value);
      refreshIcons(previewEl);
      if (toolbarHost) toolbarHost.classList.add('hidden');
      inputEl.classList.add('hidden');
      previewEl.classList.remove('hidden');
      if (btnEditMode) btnEditMode.classList.remove('active');
      if (btnPreviewMode) btnPreviewMode.classList.add('active');
    };

    if (btnEditMode) btnEditMode.addEventListener('click', switchToEdit);
    if (btnPreviewMode) btnPreviewMode.addEventListener('click', switchToPreview);

    if (inputEl) {
      inputEl.addEventListener('input', () => {
        if (statusEl) {
          statusEl.className = 'notes-save-status';
          statusEl.textContent = '저장 중...';
        }
        clearTimeout(state.notesSaveTimer);
        state.notesSaveTimer = setTimeout(async () => {
          await savePaperNotes(paper.id, inputEl.value, statusEl);
        }, 500);
      });
    }

    hydrateDetailSearchHits(paper);
    hydrateDetailAnnotations(paper, { force: Boolean(opts.forceAnnotations) });
  }

  function sanitizeAnnotColor(raw) {
    const s = String(raw || '').trim();
    return /^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i.test(s) ? s : '';
  }

  function parseAnnotRectAttr(raw) {
    if (!raw) return null;
    const nums = String(raw).split(',').map(v => Number(v));
    if (nums.length !== 4 || nums.some(n => !Number.isFinite(n))) return null;
    return nums;
  }

  function renderDetailAnnotationsInto(sectionEl, paper, data) {
    if (!sectionEl) return;
    const list = (data && Array.isArray(data.annotations)) ? data.annotations : [];
    if (list.length === 0) {
      sectionEl.classList.add('hidden');
      sectionEl.innerHTML = '';
      return;
    }

    const INITIAL_LIMIT = 5;
    const total = list.length;

    const renderSlice = (showAll) => {
      const visible = showAll || total <= INITIAL_LIMIT + 1 ? list : list.slice(0, INITIAL_LIMIT);
      const itemsHtml = visible.map(item => {
        const pageNum = parseInt(item.page, 10) || 1;
        const pageDisp = escapeHtml(item.logical_page || String(pageNum));
        const kindKey = String(item.kind || 'other').toLowerCase();
        const kindLabel = escapeHtml(ANNOT_KIND_LABELS[kindKey] || '주석');
        const safeColor = sanitizeAnnotColor(item.color);
        const quote = escapeHtml(String(item.quote || '').trim());
        const comment = escapeHtml(String(item.comment || '').trim());
        const rectAttr = Array.isArray(item.rect) && item.rect.length === 4
          ? escapeHtml(item.rect.join(','))
          : '';
        const dotStyle = safeColor ? ` style="background-color: ${safeColor}"` : '';
        return `
          <button type="button" class="detail-annot-item" data-annot-page="${pageNum}" data-annot-rect="${rectAttr}">
            <div class="detail-annot-meta">
              <span class="detail-annot-swatch${safeColor ? '' : ' is-default'}"${dotStyle}></span>
              <span class="detail-annot-page">${pageDisp}쪽</span>
              <span class="detail-annot-kind">${kindLabel}</span>
            </div>
            ${quote ? `<p class="detail-annot-quote">${quote}</p>` : ''}
            ${comment ? `<p class="detail-annot-comment">${comment}</p>` : ''}
            ${!quote && !comment ? `<p class="detail-annot-empty-text">(${kindLabel})</p>` : ''}
          </button>
        `;
      }).join('');

      const remaining = total - visible.length;
      const moreHtml = (!showAll && remaining > 0)
        ? `<button type="button" class="sheet-hits-more-btn" id="btnDetailShowAllAnnots">주석 ${remaining}건 더보기</button>`
        : '';

      sectionEl.innerHTML = `
        <div class="detail-section-header">
          <div class="detail-section-title-wrap">
            ${iconHtml('highlighter', 'width="16" height="16"')}
            <span>PDF 주석</span>
            <span class="detail-annot-count-badge">${total}</span>
          </div>
        </div>
        <div class="detail-annot-list">${itemsHtml}</div>
        ${moreHtml}
      `;
      sectionEl.classList.remove('hidden');
      refreshIcons(sectionEl);

      sectionEl.querySelectorAll('.detail-annot-item').forEach(btn => {
        btn.addEventListener('click', () => {
          const pg = parseInt(btn.dataset.annotPage || '1', 10) || 1;
          const rect = parseAnnotRectAttr(btn.dataset.annotRect);
          M.openPdfViewer(paper.id, paper.title || paper.filename, { page: pg, rect });
        });
      });

      const moreBtn = sectionEl.querySelector('#btnDetailShowAllAnnots');
      if (moreBtn) {
        moreBtn.addEventListener('click', () => renderSlice(true));
      }
    };

    renderSlice(false);
  }

  async function hydrateDetailAnnotations(paper, opts = {}) {
    const sectionEl = document.getElementById('mobileDetailAnnotationsSection');
    if (!sectionEl) return;
    if (!paper || paper.is_missing) {
      sectionEl.classList.add('hidden');
      sectionEl.innerHTML = '';
      return;
    }

    const cacheKey = `${paper.id}|${paper.file_hash || ''}`;
    if (!opts.force && detailAnnotsCache.key === cacheKey && detailAnnotsCache.data) {
      renderDetailAnnotationsInto(sectionEl, paper, detailAnnotsCache.data);
      return;
    }

    const seq = ++detailAnnotsSeq;
    try {
      const res = await fetch(`/api/papers/${paper.id}/annotations`);
      if (seq !== detailAnnotsSeq || !state.activeFullDetailPaper || Number(state.activeFullDetailPaper.id) !== Number(paper.id)) {
        return;
      }
      if (!res.ok) return;
      const data = await res.json();
      detailAnnotsCache = { key: cacheKey, data };
      renderDetailAnnotationsInto(sectionEl, paper, data);
    } catch (_) {}
  }

  async function hydrateDetailSearchHits(paper) {
    const sectionEl = document.getElementById('mobileDetailSearchHitsSection');
    if (!sectionEl || typeof M.renderSearchHitsInto !== 'function' || typeof M.shouldQueryPaperSearchHits !== 'function') {
      return;
    }
    const q = (state.searchQuery || '').trim();
    if (!M.shouldQueryPaperSearchHits(paper, q)) {
      sectionEl.classList.add('hidden');
      sectionEl.innerHTML = '';
      return;
    }

    const cacheKey = `${paper.id}|${q}`;
    const renderIntoDetail = (hitsData) => {
      M.renderSearchHitsInto(sectionEl, paper, hitsData, {
        initialLimit: 8,
        moreBtnId: 'btnDetailShowAllHits',
        isDetail: true,
        onMemoHit: () => {
          const notesEl = document.getElementById('mobileDetailNotesPreview');
          if (notesEl && notesEl.scrollIntoView) {
            notesEl.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
          }
        }
      });
    };

    if (detailHitsCache.key === cacheKey && detailHitsCache.data) {
      renderIntoDetail(detailHitsCache.data);
      return;
    }

    const seq = ++detailHitsSeq;
    try {
      const res = await fetch(`/api/papers/${paper.id}/search-hits?q=${encodeURIComponent(q)}`);
      if (seq !== detailHitsSeq || !state.activeFullDetailPaper || Number(state.activeFullDetailPaper.id) !== Number(paper.id)) {
        return;
      }
      if (!res.ok) return;
      const data = await res.json();
      detailHitsCache = { key: cacheKey, data };
      renderIntoDetail(data);
    } catch (_) {}
  }

  async function openMobileDetailView(paperId) {
    const paper = M.findMobilePaper(paperId);
    if (!paper || !el.paperDetailViewMobile) return;

    const seq = ++detailLoadSeq;
    const wasClosed = el.paperDetailViewMobile.classList.contains('closed');
    state.activeFullDetailPaper = paper;

    if (el.btnMobileDetailReadPdf) {
      el.btnMobileDetailReadPdf.dataset.paperId = String(paper.id);
      el.btnMobileDetailReadPdf.dataset.title = paper.title || paper.filename || '';
      el.btnMobileDetailReadPdf.dataset.filename = paper.filename || paper.title || '';
      el.btnMobileDetailReadPdf.disabled = Boolean(paper.is_missing);
    }

    renderDetailViewContent(paper, { skipAttachmentsFetch: false });
    el.paperDetailViewMobile.classList.remove('closed');
    el.paperDetailViewMobile.setAttribute('aria-hidden', 'false');
    if (el.mobileDetailBody) el.mobileDetailBody.scrollTop = 0;
    if (wasClosed) {
      pushOverlayHistoryState('detail');
    }

    try {
      const res = await fetch(`/api/papers/${paperId}`);
      if (!res.ok) return;
      const full = await res.json();
      if (seq !== detailLoadSeq || !state.activeFullDetailPaper || Number(state.activeFullDetailPaper.id) !== Number(paperId)) {
        return;
      }
      M.syncPaperAcrossState(full);
      const inputEl = document.getElementById('mobileDetailNotesInput');
      const isEditingNotes = inputEl && !inputEl.classList.contains('hidden');
      if (!isEditingNotes) {
        const hadLinked = Array.isArray(state.activeFullDetailPaper.attachments);
        renderDetailViewContent(state.activeFullDetailPaper, { skipAttachmentsFetch: hadLinked });
      }
    } catch (_) {}
  }

  function renderLinkedDocsList(paperId, attachments, webLinks) {
    const listEl = document.getElementById('mobileDetailAttachmentsList');
    if (!listEl) return;
    const atts = Array.isArray(attachments) ? attachments : [];
    const links = Array.isArray(webLinks) ? webLinks : [];

    if (atts.length === 0 && links.length === 0) {
      listEl.innerHTML = '<p class="detail-empty-note">연결된 문서가 없습니다</p>';
      return;
    }

    const attRows = atts.map(att => {
      const name = escapeHtml(att.original_name || att.filename || '첨부 문서');
      const ext = escapeHtml((att.file_ext || '').toUpperCase() || 'FILE');
      const sizeStr = escapeHtml(M.formatFileSize(att.file_size || 0));
      const rawViewUrl = `/api/papers/${paperId}/attachments/${att.id}/view`;
      const viewUrl = (Core && typeof Core.withLibParam === 'function') ? Core.withLibParam(rawViewUrl) : rawViewUrl;
      const dlUrl = `/api/papers/${paperId}/attachments/${att.id}/download`;
      return `
        <div class="detail-attachment-row">
          <a href="${viewUrl}" target="_blank" rel="noopener noreferrer" class="detail-attachment-link">
            <span class="detail-att-ext">${ext}</span>
            <span class="detail-att-meta">
              <span class="detail-att-name">${name}</span>
              <span class="detail-att-size">${sizeStr}</span>
            </span>
          </a>
          <button type="button" class="icon-btn detail-att-dl-btn" data-att-download="${dlUrl}" data-att-name="${name}" aria-label="다운로드">
            ${iconHtml('download', 'width="15" height="15"')}
          </button>
        </div>
      `;
    });

    const linkRows = links.map(wl => {
      const href = safeExternalHref(wl.url || '');
      const title = escapeHtml(wl.title || wl.url || '웹 링크');
      const urlText = escapeHtml(wl.url || '');
      return `
        <div class="detail-attachment-row">
          <a href="${href}" target="_blank" rel="noopener noreferrer" class="detail-attachment-link">
            <span class="detail-att-ext">LINK</span>
            <span class="detail-att-meta">
              <span class="detail-att-name">${title}</span>
              <span class="detail-att-size">${urlText}</span>
            </span>
          </a>
          <a href="${href}" target="_blank" rel="noopener noreferrer" class="icon-btn detail-att-dl-btn" aria-label="새 탭 열기">
            ${iconHtml('external-link', 'width="15" height="15"')}
          </a>
        </div>
      `;
    });

    listEl.innerHTML = [...attRows, ...linkRows].join('');
    listEl.querySelectorAll('[data-att-download]').forEach(btn => {
      btn.addEventListener('click', () => {
        if (typeof Core.hasCapability === 'function' && !Core.hasCapability('export_library')) {
          M.showMobileToast('다운로드 권한이 없습니다.', 'warning');
          return;
        }
        const url = btn.getAttribute('data-att-download');
        const fname = btn.getAttribute('data-att-name') || 'attachment';
        if (url && typeof Core.downloadApiFile === 'function') {
          Core.downloadApiFile(url, { fallbackFilename: fname });
        }
      });
    });
    refreshIcons(listEl);
  }

  async function loadMobileLinkedDocs(paperId) {
    const seq = ++attachLoadSeq;
    try {
      const [attRes, wlRes] = await Promise.all([
        fetch(`/api/papers/${paperId}/attachments`),
        fetch(`/api/papers/${paperId}/web-links`).catch(() => null),
      ]);
      if (seq !== attachLoadSeq || !state.activeFullDetailPaper || Number(state.activeFullDetailPaper.id) !== Number(paperId)) {
        return;
      }
      const attData = attRes && attRes.ok ? await attRes.json().catch(() => ({})) : {};
      const wlData = wlRes && wlRes.ok ? await wlRes.json().catch(() => ({})) : {};
      const atts = attData.attachments || [];
      const links = wlData.links || [];
      M.syncPaperAcrossState({
        id: paperId,
        attachments: atts,
        web_links: links,
        has_attachment: atts.length > 0 || links.length > 0
      });
      renderLinkedDocsList(paperId, atts, links);
    } catch (_) {
      const listEl = document.getElementById('mobileDetailAttachmentsList');
      if (listEl && seq === attachLoadSeq) {
        listEl.innerHTML = '<p class="detail-empty-note">연결 문서를 불러오지 못했습니다</p>';
      }
    }
  }

  async function uploadMobileAttachment(paperId, file, btnEl) {
    if (btnEl) {
      btnEl.disabled = true;
      btnEl.textContent = '연결 중...';
    }
    const fd = new FormData();
    fd.append('file', file);
    try {
      const res = await fetch(`/api/papers/${paperId}/attachments`, {
        method: 'POST',
        body: fd
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.detail || '문서 연결 실패');
      const atts = data.attachments || [];
      const curLinks = (state.activeFullDetailPaper && state.activeFullDetailPaper.web_links) || [];
      M.syncPaperAcrossState({ id: paperId, attachments: atts, has_attachment: atts.length > 0 || curLinks.length > 0 });
      renderLinkedDocsList(paperId, atts, curLinks);
      M.updateMobilePaperItemInDom(paperId);
      M.showMobileToast('문서가 연결되었습니다.', 'success');
    } catch (err) {
      M.showMobileToast((err && err.message) || '문서 연결에 실패했습니다.', 'error');
    } finally {
      if (btnEl) {
        btnEl.disabled = false;
        btnEl.innerHTML = `${iconHtml('plus', 'width="13" height="13"')}<span>문서 연결</span>`;
        refreshIcons(btnEl);
      }
    }
  }

  function refreshMobileDetailViewIfOpen(paperId, opts = {}) {
    if (!el.paperDetailViewMobile || el.paperDetailViewMobile.classList.contains('closed')) return;
    if (!state.activeFullDetailPaper || Number(state.activeFullDetailPaper.id) !== Number(paperId)) return;
    const notesInput = document.getElementById('mobileDetailNotesInput');
    const isEditingNotes = Boolean(notesInput && !notesInput.classList.contains('hidden'));
    if (isEditingNotes) return;
    if (opts.forceAnnotations) {
      detailAnnotsCache = { key: '', data: null };
    }
    const hadLinked = Array.isArray(state.activeFullDetailPaper.attachments);
    renderDetailViewContent(state.activeFullDetailPaper, {
      skipAttachmentsFetch: hadLinked,
      forceAnnotations: Boolean(opts.forceAnnotations),
    });
  }

  function closeMobileDetailView(opts = {}) {
    if (!el.paperDetailViewMobile) return;
    detailLoadSeq++;
    attachLoadSeq++;
    detailAnnotsSeq++;
    flushPendingDetailNotes();
    const wasOpen = !el.paperDetailViewMobile.classList.contains('closed');
    if (document.activeElement && el.paperDetailViewMobile.contains(document.activeElement)) {
      try { document.activeElement.blur(); } catch (_) {}
    }
    el.paperDetailViewMobile.classList.add('closed');
    el.paperDetailViewMobile.setAttribute('aria-hidden', 'true');
    state.activeFullDetailPaper = null;
    if (wasOpen) {
      popOverlayHistoryIfNeeded('detail', { skipHistory: Boolean(opts.skipHistory) });
    }
  }

  // ==========================================================================
  // Full-Screen Metadata Editor (#editMetaModal Exact Label & Zero-Fluff Parity)
  // ==========================================================================
  function getEditMetaFieldValues() {
    const val = (id) => (document.getElementById(id)?.value || '').trim();
    return {
      title: val('mobEditTitle'),
      subtitle: val('mobEditSubtitle'),
      authors: val('mobEditAuthors'),
      year: val('mobEditYear'),
      month: val('mobEditMonth'),
      journal: val('mobEditJournal'),
      volume: val('mobEditVolume'),
      issue: val('mobEditIssue'),
      pages: val('mobEditPages'),
      publisher: val('mobEditPublisher'),
      publish_city: val('mobEditPublishCity'),
      translator: val('mobEditTranslator'),
      doc_type: document.getElementById('mobEditDocType')?.value || '',
      language: document.getElementById('mobEditLanguage')?.value || '',
      doi: val('mobEditDoi'),
      issn: val('mobEditIssn'),
      isbn: val('mobEditIsbn'),
      url: val('mobEditUrl'),
      keywords: val('mobEditKeywords'),
      abstract: val('mobEditAbstract'),
    };
  }

  function isMobileEditMetaDirty() {
    if (!initialEditMetaSnapshot) return false;
    return initialEditMetaSnapshot !== JSON.stringify(getEditMetaFieldValues());
  }

  function applyMobileEditMetaDocTypeMode() {
    const rawType = (document.getElementById('mobEditDocType')?.value || '').trim().toLowerCase();
    const isBook = (rawType === 'book' || rawType === 'monograph');
    const isBookChapter = (rawType === 'book_chapter');
    const isBookLike = isBook || isBookChapter;

    const setGroup = (groupId, labelId, text, adapted, hasRequired = false) => {
      const grp = document.getElementById(groupId);
      if (grp) grp.classList.toggle('is-book-adapted', Boolean(adapted));
      const labelEl = document.getElementById(labelId);
      if (!labelEl) return;
      if (hasRequired) {
        labelEl.innerHTML = `${escapeHtml(text)}<span class="required-mark">*</span>`;
      } else {
        labelEl.textContent = text;
      }
    };

    setGroup('mobEditTitleGroup', 'mobEditTitleLabel', isBook ? '책 제목' : '글 제목', isBook, true);
    setGroup('mobEditJournalGroup', 'mobEditJournalLabel', isBook ? '총서명' : (isBookChapter ? '수록 도서명' : '학술지 · 도서'), isBookLike);
    setGroup('mobEditPagesGroup', 'mobEditPagesLabel', isBook ? '총 쪽수' : '페이지', isBook);
    setGroup('mobEditIsbnGroup', 'mobEditIsbnLabel', '도서 ISBN', isBookLike);
    setGroup('mobEditTranslatorGroup', 'mobEditTranslatorLabel', '역자', isBookLike);
    setGroup('mobEditPublishCityGroup', 'mobEditPublishCityLabel', '출판도시', isBookLike);
  }

  function renderMobileEditMetaForm(paper) {
    if (!el.mobileEditMetaBody) return;
    const extraMeta = parseExtraMetaObject(paper.extra_meta);
    const yearVal = paper.year && paper.year !== 'Unknown' ? String(paper.year) : '';
    const authorVal = paper.authors && paper.authors !== 'Unknown' ? paper.authors : '';
    const rawDocType = paper.doc_type || '';
    const docTypeVal = rawDocType === 'article' ? 'journal' : rawDocType;
    let lookupPrefill = '';
    const cleanDoi = (paper.doi || '').trim();
    if (cleanDoi) {
      lookupPrefill = cleanDoi.startsWith('http') ? cleanDoi : `https://doi.org/${cleanDoi}`;
    } else if (paper.url) {
      lookupPrefill = paper.url.split('\n')[0].trim();
    }

    el.mobileEditMetaBody.innerHTML = `
      <div class="edit-meta-mobile-form">
        <div class="edit-meta-lookup-row">
          <input type="text" id="mobEditAutoLookupInput" class="form-input" value="${escapeHtml(lookupPrefill)}" placeholder="KCI, RISS, KISS, DBpia URL, DOI 또는 ISBN">
          <button type="button" id="btnMobAutoLookup" class="btn btn-primary edit-lookup-btn">
            ${iconHtml('zap', 'width="14" height="14"')}
            <span>자동 완성</span>
          </button>
        </div>

        <div class="mob-form-group" id="mobEditTitleGroup">
          <label for="mobEditTitle" id="mobEditTitleLabel">글 제목<span class="required-mark">*</span></label>
          <input type="text" id="mobEditTitle" class="form-input" value="${escapeHtml(paper.title || '')}">
        </div>
        <div class="mob-form-group">
          <label for="mobEditSubtitle">부제</label>
          <input type="text" id="mobEditSubtitle" class="form-input" value="${escapeHtml(paper.subtitle || '')}">
        </div>
        <div class="mob-form-group">
          <label for="mobEditAuthors">글쓴이</label>
          <input type="text" id="mobEditAuthors" class="form-input" value="${escapeHtml(authorVal)}">
        </div>
        <div class="mob-form-row-2">
          <div class="mob-form-group">
            <label for="mobEditYear">연도</label>
            <input type="text" id="mobEditYear" class="form-input" value="${escapeHtml(yearVal)}">
          </div>
          <div class="mob-form-group" id="mobEditPagesGroup">
            <label for="mobEditPages" id="mobEditPagesLabel">페이지</label>
            <input type="text" id="mobEditPages" class="form-input" value="${escapeHtml(paper.pages || '')}">
          </div>
        </div>
        <div class="mob-form-group" id="mobEditJournalGroup">
          <label for="mobEditJournal" id="mobEditJournalLabel">학술지 · 도서</label>
          <input type="text" id="mobEditJournal" class="form-input" value="${escapeHtml(paper.journal || paper.tags || '')}">
        </div>
        <div class="mob-form-row-2">
          <div class="mob-form-group">
            <label for="mobEditVolume">권 (Vol.)</label>
            <input type="text" id="mobEditVolume" class="form-input" value="${escapeHtml(paper.volume || '')}">
          </div>
          <div class="mob-form-group">
            <label for="mobEditIssue">호 (No.)</label>
            <input type="text" id="mobEditIssue" class="form-input" value="${escapeHtml(paper.issue || '')}">
          </div>
        </div>
        <div class="mob-form-group">
          <label for="mobEditPublisher">발행처</label>
          <input type="text" id="mobEditPublisher" class="form-input" value="${escapeHtml(paper.publisher || '')}">
        </div>
        <div class="mob-form-group">
          <label for="mobEditKeywords">키워드</label>
          <input type="text" id="mobEditKeywords" class="form-input" value="${escapeHtml(paper.keywords || '')}">
        </div>

        <div class="credits-card collapsible-card" id="mobEditExtraCard">
          <div class="credits-card-header collapsible-header" id="mobEditExtraHeader" role="button" tabindex="0" aria-expanded="false">
            <div class="collapsible-title-wrap">
              <span class="credits-card-label">부가 서지정보</span>
            </div>
            <div class="collapsible-toggle-wrap">
              ${iconHtml('chevron-down', 'class="collapsible-chevron" width="14" height="14"')}
            </div>
          </div>
          <div class="collapsible-body mob-edit-extra-body">
            <div class="mob-form-row-2">
              <div class="mob-form-group">
                <label for="mobEditMonth">월</label>
                <input type="text" id="mobEditMonth" class="form-input" value="${escapeHtml(paper.month || '')}">
              </div>
              <div class="mob-form-group">
                <label for="mobEditLanguage">언어</label>
                <select id="mobEditLanguage" class="sheet-select">
                  <option value="">-</option>
                  <option value="ko">한국어 (ko)</option>
                  <option value="ja">일본어 (ja)</option>
                  <option value="zh">중국어 (zh)</option>
                  <option value="en">영어 (en)</option>
                  <option value="de">독일어 (de)</option>
                  <option value="fr">프랑스어 (fr)</option>
                  <option value="es">스페인어 (es)</option>
                  <option value="ru">러시아어 (ru)</option>
                  <option value="other">기타</option>
                </select>
              </div>
            </div>
            <div class="mob-form-group">
              <label for="mobEditDocType">자료 형태</label>
              <select id="mobEditDocType" class="sheet-select">
                <option value="">-</option>
                <option value="journal">학술지 논문</option>
                <option value="book_chapter">단행본 내 논문</option>
                <option value="book">단행본</option>
                <option value="conference">학회 발표</option>
                <option value="thesis">학위 논문</option>
                <option value="report">연구 보고서</option>
                <option value="other">기타 자료</option>
              </select>
            </div>
            <div class="mob-form-row-2">
              <div class="mob-form-group">
                <label for="mobEditIssn">학술지 ISSN</label>
                <input type="text" id="mobEditIssn" class="form-input" value="${escapeHtml(paper.issn || '')}">
              </div>
              <div class="mob-form-group" id="mobEditIsbnGroup">
                <label for="mobEditIsbn" id="mobEditIsbnLabel">도서 ISBN</label>
                <input type="text" id="mobEditIsbn" class="form-input" value="${escapeHtml(paper.isbn || '')}">
              </div>
            </div>
            <div class="mob-form-row-2">
              <div class="mob-form-group" id="mobEditTranslatorGroup">
                <label for="mobEditTranslator" id="mobEditTranslatorLabel">역자</label>
                <input type="text" id="mobEditTranslator" class="form-input" value="${escapeHtml(paper.translator || extraMeta.translator || '')}">
              </div>
              <div class="mob-form-group" id="mobEditPublishCityGroup">
                <label for="mobEditPublishCity" id="mobEditPublishCityLabel">출판도시</label>
                <input type="text" id="mobEditPublishCity" class="form-input" value="${escapeHtml(paper.publish_city || extraMeta.publish_city || '')}">
              </div>
            </div>
            <div class="mob-form-group">
              <label for="mobEditDoi">DOI 식별자</label>
              <input type="text" id="mobEditDoi" class="form-input" value="${escapeHtml(paper.doi || '')}">
            </div>
            <div class="mob-form-group">
              <label for="mobEditUrl">학술 DB의 URL</label>
              <textarea id="mobEditUrl" class="sheet-notes-textarea mob-edit-textarea" rows="3">${escapeHtml(paper.url || '')}</textarea>
            </div>
            <div class="mob-form-group">
              <label for="mobEditAbstract">초록</label>
              <textarea id="mobEditAbstract" class="sheet-notes-textarea mob-edit-textarea" rows="4">${escapeHtml(paper.abstract || '')}</textarea>
            </div>
          </div>
        </div>

        <div class="mob-edit-footer-block">
          <label class="mob-sync-pdf-label">
            <input type="checkbox" id="mobEditSyncPdf">
            <span>PDF 메타데이터에 서지정보 주입</span>
          </label>
          <div class="mob-edit-footer-actions">
            <button type="button" id="btnMobResetEditMeta" class="btn btn-secondary">
              ${iconHtml('trash-2', 'width="14" height="14"')}
              <span>입력 초기화</span>
            </button>
            <button type="button" id="btnMobCancelEditMeta" class="btn btn-secondary">취소</button>
            <button type="button" id="btnMobSaveEditMetaBottom" class="btn btn-primary">저장</button>
          </div>
        </div>

        <div id="mobEditDirtyConfirmBox" class="trash-confirm-box hidden">
          <p class="trash-confirm-text">저장되지 않은 변경사항이 있습니다. 닫을까요?</p>
          <div class="trash-confirm-actions">
            <button type="button" class="btn btn-secondary" id="btnMobDirtyKeep">취소</button>
            <button type="button" class="btn btn-danger-solid" id="btnMobDirtyDiscard">저장하지 않고 닫기</button>
          </div>
        </div>
      </div>
    `;

    const langSelect = document.getElementById('mobEditLanguage');
    if (langSelect) {
      const lang = paper.language || '';
      if (lang && !Array.from(langSelect.options).some(o => o.value === lang)) {
        const opt = document.createElement('option');
        opt.value = lang;
        opt.textContent = lang;
        langSelect.appendChild(opt);
      }
      langSelect.value = lang;
    }
    const docTypeSelect = document.getElementById('mobEditDocType');
    if (docTypeSelect) {
      docTypeSelect.value = docTypeVal;
      docTypeSelect.addEventListener('change', applyMobileEditMetaDocTypeMode);
    }
    applyMobileEditMetaDocTypeMode();

    refreshIcons(el.mobileEditMetaBody);

    const extraCard = document.getElementById('mobEditExtraCard');
    const extraHeader = document.getElementById('mobEditExtraHeader');
    if (extraCard && extraHeader) {
      const toggle = () => {
        const exp = extraCard.classList.toggle('is-expanded');
        extraHeader.setAttribute('aria-expanded', exp ? 'true' : 'false');
      };
      extraHeader.addEventListener('click', toggle);
      extraHeader.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          toggle();
        }
      });
    }

    const btnLookup = document.getElementById('btnMobAutoLookup');
    if (btnLookup) btnLookup.addEventListener('click', handleMobileAutoLookup);

    const btnReset = document.getElementById('btnMobResetEditMeta');
    if (btnReset) {
      btnReset.addEventListener('click', () => {
        [
          'mobEditAutoLookupInput', 'mobEditTitle', 'mobEditSubtitle', 'mobEditAuthors',
          'mobEditYear', 'mobEditMonth', 'mobEditJournal', 'mobEditVolume', 'mobEditIssue',
          'mobEditPages', 'mobEditPublisher', 'mobEditTranslator', 'mobEditPublishCity',
          'mobEditKeywords', 'mobEditIssn', 'mobEditIsbn',
          'mobEditDoi', 'mobEditUrl', 'mobEditAbstract'
        ].forEach(id => {
          const node = document.getElementById(id);
          if (node) node.value = '';
        });
        if (langSelect) langSelect.value = '';
        if (docTypeSelect) docTypeSelect.value = '';
        M.showMobileToast('서지정보 입력란 초기화 완료', 'info');
      });
    }

    const btnCancel = document.getElementById('btnMobCancelEditMeta');
    if (btnCancel) btnCancel.addEventListener('click', () => requestCloseMobileEditMeta());

    const btnSaveBottom = document.getElementById('btnMobSaveEditMetaBottom');
    if (btnSaveBottom) btnSaveBottom.addEventListener('click', handleSaveMobileEditMeta);

    const btnKeep = document.getElementById('btnMobDirtyKeep');
    const btnDiscard = document.getElementById('btnMobDirtyDiscard');
    const dirtyBox = document.getElementById('mobEditDirtyConfirmBox');
    if (btnKeep && dirtyBox) {
      btnKeep.addEventListener('click', () => dirtyBox.classList.add('hidden'));
    }
    if (btnDiscard) {
      btnDiscard.addEventListener('click', () => closeMobileEditMetaView());
    }
  }

  async function handleMobileAutoLookup() {
    const inputEl = document.getElementById('mobEditAutoLookupInput');
    const btnLookup = document.getElementById('btnMobAutoLookup');
    const query = (inputEl?.value || '').trim();
    if (!query) {
      M.showMobileToast('조회할 URL 또는 DOI를 입력하세요.', 'info');
      if (inputEl) inputEl.focus();
      return;
    }

    const reqSeq = ++autoLookupSeq;
    const targetPaper = editingMetaPaper;
    if (autoLookupController) {
      try { autoLookupController.abort(); } catch (_) {}
    }
    autoLookupController = typeof AbortController === 'function' ? new AbortController() : null;

    if (btnLookup) {
      btnLookup.disabled = true;
      btnLookup.textContent = '조회 중...';
    }

    try {
      const res = await fetch('/api/metadata/lookup', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ query }),
        signal: autoLookupController ? autoLookupController.signal : undefined
      });
      if (reqSeq !== autoLookupSeq || !el.mobileEditMetaView || el.mobileEditMetaView.classList.contains('closed') || editingMetaPaper !== targetPaper) {
        return;
      }
      const result = await res.json().catch(() => ({}));
      if (reqSeq !== autoLookupSeq || !el.mobileEditMetaView || el.mobileEditMetaView.classList.contains('closed') || editingMetaPaper !== targetPaper) {
        return;
      }

      if (res.ok && result.success) {
        const data = result.data || {};
        const setVal = (id, v) => {
          const node = document.getElementById(id);
          if (node && v !== undefined && v !== null) node.value = v;
        };
        if (data.title) setVal('mobEditTitle', data.title);
        if (data.authors) setVal('mobEditAuthors', data.authors);
        if (data.journal) setVal('mobEditJournal', data.journal);
        if (data.publisher) setVal('mobEditPublisher', data.publisher);
        if (data.year) setVal('mobEditYear', data.year);
        if (data.pages) setVal('mobEditPages', data.pages);
        setVal('mobEditVolume', data.volume || '');
        setVal('mobEditIssue', data.issue || '');
        setVal('mobEditSubtitle', data.subtitle || '');
        if (data.month) setVal('mobEditMonth', data.month);
        if (data.abstract) setVal('mobEditAbstract', data.abstract);

        const langSelect = document.getElementById('mobEditLanguage');
        if (data.language && langSelect) {
          if (!Array.from(langSelect.options).some(o => o.value === data.language)) {
            const opt = document.createElement('option');
            opt.value = data.language;
            opt.textContent = data.language;
            langSelect.appendChild(opt);
          }
          langSelect.value = data.language;
        }
        const docTypeSelect = document.getElementById('mobEditDocType');
        if (data.doc_type && docTypeSelect) {
          docTypeSelect.value = data.doc_type === 'article' ? 'journal' : data.doc_type;
        }
        applyMobileEditMetaDocTypeMode();

        const extractedDoi = data.doi || (result.type === 'doi' ? query : '');
        if (extractedDoi) setVal('mobEditDoi', extractedDoi);
        if (data.issn) setVal('mobEditIssn', data.issn);
        if (data.isbn) setVal('mobEditIsbn', data.isbn);
        const incomingExtra = parseExtraMetaObject(data.extra_meta);
        const translatorVal = data.translator || incomingExtra.translator;
        if (translatorVal) setVal('mobEditTranslator', translatorVal);
        const publishCityVal = data.publish_city || incomingExtra.publish_city;
        if (publishCityVal) setVal('mobEditPublishCity', publishCityVal);

        const urlEl = document.getElementById('mobEditUrl');
        if (urlEl) {
          const isDoiUrl = (u) => /^(https?:\/\/)?(dx\.)?doi\.org\//i.test((u || '').trim());
          const existingUrls = urlEl.value.split('\n').map(u => u.trim()).filter(Boolean);
          const incomingUrls = (result.all_urls && result.all_urls.length > 0)
            ? result.all_urls
            : (data.url ? [data.url] : []);
          const cleanIncoming = incomingUrls.filter(u => !isDoiUrl(u));
          const merged = Array.from(new Set([...existingUrls, ...cleanIncoming]));
          if (merged.length > 0) urlEl.value = merged.join('\n');
        }

        const siteName = result.source_site || '학술 DB';
        M.showMobileToast(`[${siteName}] 서지정보 가져오기 완료`, 'success');
      } else {
        M.showMobileToast(result.detail || result.error || '서지정보 조회 실패', 'error');
      }
    } catch (err) {
      if (err && err.name === 'AbortError') return;
      if (reqSeq === autoLookupSeq) M.showMobileToast('서지정보 조회 중 오류 발생', 'error');
    } finally {
      if (reqSeq === autoLookupSeq && btnLookup) {
        btnLookup.disabled = false;
        btnLookup.innerHTML = `${iconHtml('zap', 'width="14" height="14"')}<span>자동 완성</span>`;
        refreshIcons(btnLookup);
      }
    }
  }

  async function handleSaveMobileEditMeta(saveOpts = {}) {
    const forceOverwrite = Boolean(saveOpts && saveOpts.force);
    if (isSavingMetaLock || !editingMetaPaper) return;
    if (state.isReadOnly || (typeof Core.hasCapability === 'function' && !Core.hasCapability('edit_biblio'))) {
      M.showMobileToast('읽기 전용 권한에서는 서지정보를 수정할 수 없습니다.', 'warning');
      return;
    }
    const updates = getEditMetaFieldValues();
    if (!updates.title) {
      M.showMobileToast('글 제목을 입력하세요.', 'error');
      const titleInput = document.getElementById('mobEditTitle');
      if (titleInput) titleInput.focus();
      return;
    }

    isSavingMetaLock = true;
    const topSave = el.btnSaveMobileEditMetaTop;
    const botSave = document.getElementById('btnMobSaveEditMetaBottom');
    if (topSave) { topSave.disabled = true; topSave.textContent = '저장 중...'; }
    if (botSave) { botSave.disabled = true; botSave.textContent = '저장 중...'; }

    const syncPdf = Boolean(document.getElementById('mobEditSyncPdf')?.checked);
    const payload = {
      ...updates,
      sync_pdf_metadata: syncPdf,
      ...(typeof editingMetaPaper.rev === 'number' ? { base_rev: editingMetaPaper.rev } : {}),
      ...(editingMetaPaper.updated_at ? { base_updated_at: String(editingMetaPaper.updated_at) } : {}),
      ...(forceOverwrite ? { force: true } : {}),
    };

    try {
      const res = await fetch(`/api/papers/${editingMetaPaper.id}/edit`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });
      const result = await res.json().catch(() => ({}));
      if (res.status === 409 && result && result.detail && result.detail.error_code === 'CONCURRENT_MODIFICATION') {
        const serverPaper = result.detail.server_paper || null;
        if (typeof M.openBottomSheet === 'function') {
          const bodyHtml = `
            <div class="mobile-reader-unsaved-body">
              <p class="mobile-reader-unsaved-desc">
                다른 기기에서 이 논문의 서지정보가 먼저 변경되었습니다. 어떻게 처리할까요?
              </p>
              <div class="mobile-reader-unsaved-actions">
                <button type="button" class="btn btn-primary" id="btnMobMetaConflictReload">최신 내용 불러오기</button>
                <button type="button" class="btn btn-secondary btn-danger-outline" id="btnMobMetaConflictOverwrite">현재 내용으로 덮어쓰기</button>
              </div>
            </div>
          `;
          M.openBottomSheet('서지정보 수정 충돌', bodyHtml);
          const btnReload = document.getElementById('btnMobMetaConflictReload');
          if (btnReload) {
            btnReload.addEventListener('click', () => {
              M.closeBottomSheet();
              if (serverPaper) {
                M.syncPaperAcrossState(serverPaper);
                openMobileEditMetaView(serverPaper.id);
              }
            });
          }
          const btnOverwrite = document.getElementById('btnMobMetaConflictOverwrite');
          if (btnOverwrite) {
            btnOverwrite.addEventListener('click', async () => {
              M.closeBottomSheet();
              await handleSaveMobileEditMeta({ force: true });
            });
          }
        } else {
          M.showMobileToast('다른 기기에서 서지정보가 먼저 수정되었습니다.', 'warning', 5000);
        }
        return;
      }
      if (!res.ok) throw new Error((result.detail && result.detail.message) || result.detail || '서지정보 저장 실패');

      if (result.paper) {
        M.syncPaperAcrossState(result.paper);
      } else {
        M.syncPaperAcrossState({ id: editingMetaPaper.id, ...updates });
      }
      const savedId = editingMetaPaper.id;
      M.updateMobilePaperItemInDom(savedId);
      refreshMobileDetailViewIfOpen(savedId);
      closeMobileEditMetaView();

      if (syncPdf && result.pdf_meta_synced) {
        M.showMobileToast('서지 저장 및 PDF 메타 주입 완료', 'success');
      } else if (syncPdf && result.skip_reason) {
        M.showMobileToast('서지 저장 완료 (보호된 PDF 건너뜀)', 'success');
      } else {
        M.showMobileToast('서지정보가 저장되었습니다.', 'success');
      }
    } catch (err) {
      M.showMobileToast((err && err.message) || '서지정보 저장 실패', 'error');
    } finally {
      isSavingMetaLock = false;
      if (topSave) { topSave.disabled = false; topSave.textContent = '저장'; }
      if (botSave) { botSave.disabled = false; botSave.textContent = '저장'; }
    }
  }

  function openMobileEditMetaView(paperId) {
    if (state.isReadOnly || (typeof Core.hasCapability === 'function' && !Core.hasCapability('edit_biblio'))) {
      M.showMobileToast('읽기 전용 권한에서는 서지정보를 수정할 수 없습니다.', 'warning');
      return;
    }
    const paper = M.findMobilePaper(paperId);
    if (!paper || !el.mobileEditMetaView) return;
    autoLookupSeq++;
    if (autoLookupController) {
      try { autoLookupController.abort(); } catch (_) {}
      autoLookupController = null;
    }
    editingMetaPaper = paper;
    const wasClosed = el.mobileEditMetaView.classList.contains('closed');
    renderMobileEditMetaForm(paper);
    initialEditMetaSnapshot = JSON.stringify(getEditMetaFieldValues());

    el.mobileEditMetaView.classList.remove('closed');
    el.mobileEditMetaView.setAttribute('aria-hidden', 'false');
    if (el.mobileEditMetaBody) el.mobileEditMetaBody.scrollTop = 0;
    if (wasClosed) {
      pushOverlayHistoryState('editmeta');
    }
  }

  function closeMobileEditMetaView(opts = {}) {
    if (!el.mobileEditMetaView) return;
    autoLookupSeq++;
    if (autoLookupController) {
      try { autoLookupController.abort(); } catch (_) {}
      autoLookupController = null;
    }
    const wasOpen = !el.mobileEditMetaView.classList.contains('closed');
    if (document.activeElement && el.mobileEditMetaView.contains(document.activeElement)) {
      try { document.activeElement.blur(); } catch (_) {}
    }
    el.mobileEditMetaView.classList.add('closed');
    el.mobileEditMetaView.setAttribute('aria-hidden', 'true');
    editingMetaPaper = null;
    initialEditMetaSnapshot = null;
    if (wasOpen) {
      popOverlayHistoryIfNeeded('editmeta', { skipHistory: Boolean(opts.skipHistory) });
    }
  }

  function requestCloseMobileEditMeta(opts = {}) {
    if (isMobileEditMetaDirty()) {
      const dirtyBox = document.getElementById('mobEditDirtyConfirmBox');
      if (dirtyBox) {
        dirtyBox.classList.remove('hidden');
        dirtyBox.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
        if (opts.skipHistory) pushOverlayHistoryState('editmeta', { force: true });
        return;
      }
    }
    closeMobileEditMetaView(opts);
  }

  Object.assign(M, {
    savePaperNotes,
    flushPendingDetailNotes,
    openMobileDetailView,
    refreshMobileDetailViewIfOpen,
    closeMobileDetailView,
    openMobileEditMetaView,
    closeMobileEditMetaView,
    requestCloseMobileEditMeta,
    handleSaveMobileEditMeta,
  });
})(window);
