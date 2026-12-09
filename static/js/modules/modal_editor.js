/**
 * Paperdana Metadata & Rename Modals Module (modal_editor.js)
 * Manages metadata editing (single & bulk), filename renaming (single & bulk),
 * and paper collections assignment modal.
 */

(function (global) {
  'use strict';

/* ==========================================================================
   Metadata Edit Modal Logic
   ========================================================================== */
function switchEditMetaTab(tabName) {
  if (!dom.editTabBtnBasic || !dom.editPaneBasic) return;
  if (tabName === 'basic') {
    dom.editTabBtnBasic.classList.add('active');
    if (dom.editTabBtnDetail) dom.editTabBtnDetail.classList.remove('active');
    dom.editPaneBasic.classList.add('active');
    if (dom.editPaneDetail) dom.editPaneDetail.classList.remove('active');
  } else {
    dom.editTabBtnBasic.classList.remove('active');
    if (dom.editTabBtnDetail) dom.editTabBtnDetail.classList.add('active');
    dom.editPaneBasic.classList.remove('active');
    if (dom.editPaneDetail) dom.editPaneDetail.classList.add('active');
  }
}

let editingMetaPaper = null;
let initialEditMetaSnapshot = null;

function captureEditMetaFormSnapshot() {
  return JSON.stringify({
    title: (dom.editTitleInput?.value || '').trim(),
    subtitle: (dom.editSubtitleInput?.value || '').trim(),
    author: (dom.editAuthorInput?.value || '').trim(),
    journal: (dom.editJournalInput?.value || '').trim(),
    publisher: (dom.editPublisherInput?.value || '').trim(),
    publish_city: (dom.editPublishCityInput?.value || '').trim(),
    translator: (dom.editTranslatorInput?.value || '').trim(),
    year: (dom.editYearInput?.value || '').trim(),
    pages: (dom.editPagesInput?.value || '').trim(),
    volume: (dom.editVolumeInput?.value || '').trim(),
    issue: (dom.editIssueInput?.value || '').trim(),
    doc_type: (dom.editDocTypeSelect?.value || '').trim(),
    language: (dom.editLanguageInput?.value || '').trim(),
    month: (dom.editMonthInput?.value || '').trim(),
    doi: (dom.editDoiInput?.value || '').trim(),
    issn: (dom.editIssnInput?.value || '').trim(),
    isbn: (dom.editIsbnInput?.value || '').trim(),
    url: (dom.editUrlInput?.value || '').trim(),
    keywords: (dom.editKeywordsInput?.value || '').trim(),
    abstract: (dom.editAbstractInput?.value || '').trim()
  });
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

let lastEditMetaDocTypeMode = '';

function applyEditMetaDocTypeMode(options = {}) {
  const { flash = false } = options;
  const rawType = (dom.editDocTypeSelect?.value || '').trim().toLowerCase();
  const mode = (rawType === 'book' || rawType === 'monograph')
    ? 'book'
    : (rawType === 'book_chapter' ? 'book_chapter' : 'default');
  const isBookLike = (mode === 'book' || mode === 'book_chapter');

  const issnVal = (dom.editIssnInput?.value || '').trim();
  const translatorVal = (dom.editTranslatorInput?.value || '').trim();
  const publishCityVal = (dom.editPublishCityInput?.value || '').trim();

  // 1. 자료 유형별 라벨 전환 (글쓴이·권은 유지, 입력값·placeholder는 건드리지 않음)
  const labelBindings = [
    {
      el: document.getElementById('editTitleLabel'),
      html: mode === 'book' ? '책 제목<span class="required">*</span>' : '글 제목<span class="required">*</span>'
    },
    {
      el: document.getElementById('editJournalLabel'),
      text: mode === 'book' ? '총서명' : (mode === 'book_chapter' ? '수록 도서명' : '학술지 · 도서')
    },
    {
      el: document.getElementById('editPagesLabel'),
      text: mode === 'book' ? '총 쪽수' : '페이지'
    }
  ];

  labelBindings.forEach((b) => {
    if (!b.el) return;
    if (b.html !== undefined) {
      b.el.innerHTML = b.html;
    } else if (b.text !== undefined) {
      b.el.textContent = b.text;
    }
  });

  // 2. 3행(ISSN ↔ 역자) 및 4행(발행처 4칸 ↔ 발행처 2 + 출판도시 2) 조건부 슬롯 전환
  //    이미 값이 들어있는 칸은 어떤 유형에서도 숨기지 않아 실수로 인한 데이터 유실/은닉을 방지한다.
  const issnGroup = document.getElementById('editIssnGroup');
  const translatorGroup = document.getElementById('editTranslatorGroup');
  const publisherGroup = document.getElementById('editPublisherGroup');
  const publishCityGroup = document.getElementById('editPublishCityGroup');

  const showTranslator = isBookLike || Boolean(translatorVal);
  const showIssn = !isBookLike || Boolean(issnVal);
  const showPublishCity = isBookLike || Boolean(publishCityVal);

  if (issnGroup) issnGroup.style.display = showIssn ? '' : 'none';
  if (translatorGroup) translatorGroup.style.display = showTranslator ? '' : 'none';
  if (publishCityGroup) publishCityGroup.style.display = showPublishCity ? '' : 'none';
  if (publisherGroup) {
    publisherGroup.classList.toggle('span-2', showPublishCity);
    publisherGroup.classList.toggle('span-4', !showPublishCity);
  }

  // 3. 단행본 / 단행본 내 논문 전환 시 실제로 바뀐 항목만 담백하게 표시
  const adaptedIds = mode === 'book'
    ? ['editTitleGroup', 'editIsbnGroup', 'editJournalGroup', 'editPagesGroup', 'editTranslatorGroup', 'editPublishCityGroup']
    : (mode === 'book_chapter'
      ? ['editIsbnGroup', 'editJournalGroup', 'editTranslatorGroup', 'editPublishCityGroup']
      : []);

  const allManagedGroupIds = [
    'editTitleGroup', 'editIsbnGroup', 'editJournalGroup',
    'editPagesGroup', 'editTranslatorGroup', 'editPublishCityGroup'
  ];

  const modeChanged = (mode !== lastEditMetaDocTypeMode);
  lastEditMetaDocTypeMode = mode;

  allManagedGroupIds.forEach((gid) => {
    const grp = document.getElementById(gid);
    if (!grp) return;
    const isAdapted = adaptedIds.includes(gid);
    grp.classList.toggle('is-book-adapted', isAdapted);
    grp.classList.remove('is-book-changed-flash');
    if (flash && modeChanged && isAdapted) {
      // reflow 후 flash 클래스 재적용으로 드롭다운 전환 즉시 시선 유도
      void grp.offsetWidth;
      grp.classList.add('is-book-changed-flash');
    }
  });
}

function isEditMetaFormDirty() {
  if (!initialEditMetaSnapshot) return false;
  return initialEditMetaSnapshot !== captureEditMetaFormSnapshot();
}

let autoLookupSeq = 0;
let autoLookupController = null;

function openEditMetaModal(paper) {
  if (!paper) return;
  autoLookupSeq++;
  if (autoLookupController) {
    try { autoLookupController.abort(); } catch (_) { }
    autoLookupController = null;
  }
  editingMetaPaper = paper;
  if (state.currentView === 'detail' || (state.selectedPaper && state.selectedPaper.id === paper.id)) {
    state.selectedPaper = paper;
  }

  // 항상 기본 서지정보 탭으로 리셋
  switchEditMetaTab('basic');

  // 기존 등록된 DOI 또는 URL이 있으면 상단 자동 완성 입력칸에 프리필 (사용자 UX: DOI가 있으면 바로 https://doi.org/... 또는 DOI 자체 프리필)
  if (dom.editAutoLookupInput) {
    const cleanDoi = (paper.doi || '').trim();
    if (cleanDoi) {
      dom.editAutoLookupInput.value = cleanDoi.startsWith('http') ? cleanDoi : `https://doi.org/${cleanDoi}`;
    } else if (paper.url) {
      dom.editAutoLookupInput.value = paper.url.split('\n')[0].trim();
    } else {
      dom.editAutoLookupInput.value = '';
    }
  }

  // Tab 1: 기본 서지정보
  const yearVal = paper.year && paper.year !== 'Unknown' ? paper.year : '';
  const syncPdfCheckEl = document.getElementById('editMetaSyncPdfCheckbox');
  if (syncPdfCheckEl) syncPdfCheckEl.checked = false;

  dom.editTitleInput.value = paper.title || '';
  dom.editAuthorInput.value = paper.authors && paper.authors !== 'Unknown' ? paper.authors : '';
  dom.editJournalInput.value = paper.journal || paper.tags || '';
  dom.editPublisherInput.value = paper.publisher || '';
  dom.editYearInput.value = yearVal;
  if (dom.editDetailYearInput) dom.editDetailYearInput.value = yearVal;
  dom.editPagesInput.value = paper.pages || '';
  dom.editVolumeInput.value = paper.volume || '';
  dom.editIssueInput.value = paper.issue || '';
  // 언어는 저장 시점에 ISO 639-1 코드로 정규화되어 있으므로 그대로 표시한다.
  if (dom.editLanguageInput) {
    const lang = paper.language || '';
    if (dom.editLanguageInput.tagName === 'SELECT' && lang && !Array.from(dom.editLanguageInput.options).some(o => o.value === lang)) {
      const opt = document.createElement('option');
      opt.value = lang;
      opt.textContent = `${lang} (사용자 지정)`;
      dom.editLanguageInput.appendChild(opt);
    }
    dom.editLanguageInput.value = lang;
  }

  // Tab 2: 상세 및 부가 정보
  const extraMeta = parseExtraMetaObject(paper.extra_meta);
  dom.editSubtitleInput.value = paper.subtitle || '';
  const rawDocType = paper.doc_type || '';
  dom.editDocTypeSelect.value = (rawDocType === 'article') ? 'journal' : rawDocType;
  dom.editMonthInput.value = paper.month || '';
  dom.editDoiInput.value = paper.doi || '';
  dom.editIssnInput.value = paper.issn || '';
  dom.editIsbnInput.value = paper.isbn || '';
  if (dom.editTranslatorInput) dom.editTranslatorInput.value = extraMeta.translator || '';
  if (dom.editPublishCityInput) dom.editPublishCityInput.value = extraMeta.publish_city || '';
  dom.editUrlInput.value = paper.url || '';
  dom.editKeywordsInput.value = paper.keywords || '';
  dom.editAbstractInput.value = paper.abstract || '';

  lastEditMetaDocTypeMode = '';
  applyEditMetaDocTypeMode({ flash: false });

  dom.editMetaModal.classList.add('active');
  initialEditMetaSnapshot = captureEditMetaFormSnapshot();
}

function closeEditMetaModal() {
  autoLookupSeq++;
  if (autoLookupController) {
    try { autoLookupController.abort(); } catch (_) { }
    autoLookupController = null;
  }
  dom.editMetaModal.classList.remove('active');
  editingMetaPaper = null;
  initialEditMetaSnapshot = null;
}

async function requestCloseEditMetaModal() {
  if (isEditMetaFormDirty()) {
    const doConfirm = window.confirmAsync || (typeof confirmAsync === 'function' ? confirmAsync : null);
    if (doConfirm) {
      const ok = await doConfirm({
        title: '서지정보 수정 취소',
        subtitle: '',
        body: '저장하지 않은 변경사항이 있습니다. 닫을까요?',
        confirmText: '수정 취소 및 닫기',
        confirmClass: 'btn-danger',
        cancelText: '계속 편집'
      });
      if (!ok) return;
    }
  }
  closeEditMetaModal();
}

function handleResetEditMeta() {
  dom.editTitleInput.value = '';
  dom.editSubtitleInput.value = '';
  dom.editAuthorInput.value = '';
  dom.editJournalInput.value = '';
  dom.editPublisherInput.value = '';
  dom.editYearInput.value = '';
  if (dom.editDetailYearInput) dom.editDetailYearInput.value = '';
  dom.editMonthInput.value = '';
  dom.editPagesInput.value = '';
  dom.editVolumeInput.value = '';
  dom.editIssueInput.value = '';
  dom.editDocTypeSelect.value = '';
  if (dom.editLanguageInput) dom.editLanguageInput.value = '';
  dom.editKeywordsInput.value = '';
  dom.editAbstractInput.value = '';
  dom.editDoiInput.value = '';
  dom.editIssnInput.value = '';
  dom.editIsbnInput.value = '';
  if (dom.editTranslatorInput) dom.editTranslatorInput.value = '';
  if (dom.editPublishCityInput) dom.editPublishCityInput.value = '';
  dom.editUrlInput.value = '';
  dom.editAutoLookupInput.value = '';
  applyEditMetaDocTypeMode({ flash: false });
  showToast('서지정보 입력란 초기화 완료', 'info');
}

async function handleAutoLookup() {
  const query = dom.editAutoLookupInput.value.trim();
  if (!query) {
    showToast('조회할 웹 URL 또는 DOI 식별자를 입력', 'info');
    dom.editAutoLookupInput.focus();
    return;
  }

  const reqSeq = ++autoLookupSeq;
  const targetPaper = editingMetaPaper;
  if (autoLookupController) {
    try { autoLookupController.abort(); } catch (_) { }
  }
  autoLookupController = typeof AbortController === 'function' ? new AbortController() : null;

  dom.btnAutoLookup.disabled = true;
  dom.btnAutoLookup.innerHTML = `<span>가져오는 중...</span>`;

  try {
    const res = await fetch('/api/metadata/lookup', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ query }),
      signal: autoLookupController ? autoLookupController.signal : undefined
    });
    if (reqSeq !== autoLookupSeq || !dom.editMetaModal.classList.contains('active') || editingMetaPaper !== targetPaper) {
      return;
    }
    const result = await res.json();
    if (reqSeq !== autoLookupSeq || !dom.editMetaModal.classList.contains('active') || editingMetaPaper !== targetPaper) {
      return;
    }

    if (res.ok && result.success) {
      const data = result.data || {};

      // 1. 기본 서지정보 채우기 (Tab 1)
      if (data.title) dom.editTitleInput.value = data.title;
      if (data.authors) dom.editAuthorInput.value = data.authors;
      if (data.journal) dom.editJournalInput.value = data.journal;
      if (data.publisher) dom.editPublisherInput.value = data.publisher;
      if (data.year) {
        dom.editYearInput.value = data.year;
        if (dom.editDetailYearInput) dom.editDetailYearInput.value = data.year;
      }
      if (data.pages) dom.editPagesInput.value = data.pages;
      dom.editVolumeInput.value = data.volume || '';
      dom.editIssueInput.value = data.issue || '';
      // 자동 수집 경로(Crossref·학술DB 스크래퍼·ISBN)는 이제 language 를 함께 돌려준다.
      if (data.language && dom.editLanguageInput) {
        const autoLang = data.language;
        if (dom.editLanguageInput.tagName === 'SELECT' && !Array.from(dom.editLanguageInput.options).some(o => o.value === autoLang)) {
          const opt = document.createElement('option');
          opt.value = autoLang;
          opt.textContent = `${autoLang} (자동 수집)`;
          dom.editLanguageInput.appendChild(opt);
        }
        dom.editLanguageInput.value = autoLang;
      }

      // 2. 상세 정보 채우기 (Tab 2)
      dom.editSubtitleInput.value = data.subtitle || '';
      if (data.month) dom.editMonthInput.value = data.month;
      if (data.doc_type) dom.editDocTypeSelect.value = (data.doc_type === 'article') ? 'journal' : data.doc_type;
      if (data.abstract) dom.editAbstractInput.value = data.abstract;

      // 3. DOI, ISSN, ISBN, 역자, 출판도시, URL 자동 배치
      const extractedDoi = data.doi || (result.type === 'doi' ? query : '');
      if (extractedDoi) {
        dom.editDoiInput.value = extractedDoi;
      }
      if (data.issn) dom.editIssnInput.value = data.issn;
      if (data.isbn) dom.editIsbnInput.value = data.isbn;
      const incomingExtra = parseExtraMetaObject(data.extra_meta);
      const autoTranslator = data.translator || incomingExtra.translator || '';
      const autoCity = data.publish_city || incomingExtra.publish_city || '';
      if (autoTranslator && dom.editTranslatorInput) dom.editTranslatorInput.value = autoTranslator;
      if (autoCity && dom.editPublishCityInput) dom.editPublishCityInput.value = autoCity;
      applyEditMetaDocTypeMode({ flash: true });

      // DOI URL (doi.org / dx.doi.org) 필터링: 식별자가 별도 필드에 있으므로 URL 필드에 doi.org 링크 중복 저장 방지
      const isDoiUrl = (u) => /^(https?:\/\/)?(dx\.)?doi\.org\//i.test((u || '').trim());
      const existingUrls = dom.editUrlInput.value.split('\n').map(u => u.trim()).filter(Boolean);
      const incomingUrls = (result.all_urls && result.all_urls.length > 0)
        ? result.all_urls
        : (data.url ? [data.url] : []);
      const cleanIncomingUrls = incomingUrls.filter(u => !isDoiUrl(u));
      const mergedUrls = Array.from(new Set([...existingUrls, ...cleanIncomingUrls]));
      if (mergedUrls.length > 0) {
        dom.editUrlInput.value = mergedUrls.join('\n');
      }

      const siteName = result.source_site || '학술 DB';
      showToast(`[${siteName}] 서지정보 가져오기 완료`, 'success');
    } else {
      showToast(result.detail || result.error || '서지정보 조회 실패', 'error');
    }
  } catch (err) {
    if (err && err.name === 'AbortError') return;
    if (reqSeq === autoLookupSeq) {
      showToast('서지정보 조회 통신 중 오류 발생', 'error');
    }
  } finally {
    if (reqSeq === autoLookupSeq && dom.btnAutoLookup) {
      dom.btnAutoLookup.disabled = false;
      dom.btnAutoLookup.innerHTML = `
        ${lucideIcon('zap', `width="14" height="14"`)}
        <span>자동 완성</span>
      `;
    }
  }
}

let isSavingMetadataLock = false;

async function handleSaveMetadata(saveOpts = {}) {
  const forceOverwrite = !!(saveOpts && saveOpts.force);
  if (isSavingMetadataLock) return;
  const targetPaper = editingMetaPaper || state.selectedPaper;
  if (!targetPaper) return;

  const titleVal = dom.editTitleInput.value.trim();
  if (!titleVal) {
    showToast('논문 제목을 입력', 'info');
    switchEditMetaTab('basic');
    dom.editTitleInput.focus();
    return;
  }

  isSavingMetadataLock = true;
  if (dom.saveEditMetaBtn) {
    dom.saveEditMetaBtn.disabled = true;
    dom.saveEditMetaBtn.innerHTML = `<span>저장 중...</span>`;
  }

  const syncPdfEl = document.getElementById('editMetaSyncPdfCheckbox');
  const syncPdf = !!(syncPdfEl && syncPdfEl.checked);

  const updates = {
    title: dom.editTitleInput.value.trim(),
    subtitle: dom.editSubtitleInput.value.trim(),
    authors: dom.editAuthorInput.value.trim(),
    year: dom.editYearInput.value.trim(),
    month: dom.editMonthInput.value.trim(),
    journal: dom.editJournalInput.value.trim(),
    volume: dom.editVolumeInput.value.trim(),
    issue: dom.editIssueInput.value.trim(),
    pages: dom.editPagesInput.value.trim(),
    publisher: dom.editPublisherInput.value.trim(),
    doc_type: dom.editDocTypeSelect.value,
    language: dom.editLanguageInput ? dom.editLanguageInput.value : '',
    doi: dom.editDoiInput.value.trim(),
    issn: dom.editIssnInput.value.trim(),
    isbn: dom.editIsbnInput.value.trim(),
    translator: dom.editTranslatorInput ? dom.editTranslatorInput.value.trim() : '',
    publish_city: dom.editPublishCityInput ? dom.editPublishCityInput.value.trim() : '',
    url: dom.editUrlInput.value.trim(),
    keywords: dom.editKeywordsInput.value.trim(),
    abstract: dom.editAbstractInput.value.trim()
  };

  const payload = {
    ...updates,
    sync_pdf_metadata: syncPdf,
    ...(typeof targetPaper.rev === 'number' ? { base_rev: targetPaper.rev } : {}),
    ...(targetPaper.updated_at ? { base_updated_at: String(targetPaper.updated_at) } : {}),
    ...(forceOverwrite ? { force: true } : {}),
  };

  try {
    const res = await fetch(`/api/papers/${targetPaper.id}/edit`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });
    const result = await res.json();

    if (res.ok) {
      if (syncPdf) {
        if (result.pdf_meta_synced) {
          showToast('서지 저장 및 PDF 메타 주입 완료', 'success');
        } else if (result.skip_reason) {
          showToast('서지 저장 완료 (보호된 PDF 건너뜀)', 'info');
        } else {
          showToast('서지정보 저장 완료', 'success');
        }
      } else {
        showToast('서지정보 저장 완료', 'success');
      }

      if (state.currentView === 'detail' || (state.selectedPaper && state.selectedPaper.id === result.paper.id)) {
        state.selectedPaper = result.paper;
      }

      // Update in global papers list and grid card
      const pIdx = (state.papers || []).findIndex(p => p.id === result.paper.id);
      if (pIdx !== -1) {
        state.papers[pIdx] = { ...state.papers[pIdx], ...result.paper };
      }
      const cgIdx = (typeof currentGridPapers !== 'undefined' && currentGridPapers) ? currentGridPapers.findIndex(p => p.id === result.paper.id) : -1;
      if (cgIdx !== -1) {
        currentGridPapers[cgIdx] = { ...currentGridPapers[cgIdx], ...result.paper };
      }

      const updatedPaper = (pIdx !== -1) ? state.papers[pIdx] : result.paper;
      updatePaperCardInGrid(result.paper.id, updatedPaper);

      closeEditMetaModal();
      if (state.currentView === 'detail') {
        state.shelfNeedsRefresh = true;
        await openDetailModal(result.paper.id, false, true);
      } else {
        const mainContent = (typeof getLibraryScrollContainer === 'function' ? getLibraryScrollContainer() : null)
          || document.querySelector('.main-content');
        if (mainContent) {
          if (typeof window.setActiveLibraryScrollTop === 'function') window.setActiveLibraryScrollTop(mainContent.scrollTop);
          else state.libraryScrollTop = mainContent.scrollTop;
        }
        await loadPapers(true);
      }
    } else if (res.status === 409 && result && result.detail && result.detail.error_code === 'CONCURRENT_MODIFICATION') {
      const serverPaper = result.detail.server_paper || null;
      if (typeof openSystemConfirmModal === 'function') {
        openSystemConfirmModal({
          title: '서지정보 수정 충돌',
          subtitle: targetPaper.title || '',
          body: '다른 기기나 창에서 이 논문의 서지정보가 먼저 변경되었습니다. 지금 입력한 내용으로 덮어쓸까요? 취소를 누르면 최신 서버 내용으로 다시 불러옵니다.',
          confirmText: '현재 내용으로 덮어쓰기',
          cancelText: '최신 내용 불러오기',
          confirmClass: 'btn-primary',
          onConfirm: () => {
            handleSaveMetadata({ force: true });
          },
          onCancel: () => {
            if (serverPaper) {
              editingMetaPaper = serverPaper;
              if (state.selectedPaper && state.selectedPaper.id === serverPaper.id) {
                state.selectedPaper = serverPaper;
              }
              if (typeof openEditMetaModal === 'function') {
                openEditMetaModal(serverPaper);
              }
            }
          },
        });
      } else {
        showToast('다른 기기에서 서지정보가 먼저 수정되었습니다. 새로고침 후 다시 시도해 주세요.', 'warning');
      }
    } else {
      const detailMsg = Array.isArray(result.detail)
        ? result.detail.map(d => d.msg || JSON.stringify(d)).join(', ')
        : (result.detail || '오류 발생');
      showToast(`저장 실패`, 'error');
    }
  } catch (err) {
    console.error('[handleSaveMetadata] 저장 실패:', err);
    showToast('서지정보 저장 중 오류 발생', 'error');
  } finally {
    isSavingMetadataLock = false;
    if (dom.saveEditMetaBtn) {
      dom.saveEditMetaBtn.disabled = false;
      dom.saveEditMetaBtn.innerHTML = `<span>\uC800\uC7A5</span>`;
    }
  }
}

/* ==========================================================================
   Smart Rename Modal Logic
   ========================================================================== */
let renamingPaperId = null;
let renameModalSeq = 0;

async function openRenameModal(paperId) {
  if (!paperId) return;
  const seq = ++renameModalSeq;
  renamingPaperId = paperId;
  try {
    const res = await fetch(`/api/papers/${paperId}/suggest-name`);
    if (!res.ok) throw new Error('Failed to get name suggestions');
    const data = await res.json();
    if (seq !== renameModalSeq) return;

    renamingPaperId = paperId;
    state.suggestedNames = data.suggestions || [];
    dom.currentRenameFilename.textContent = data.current_filename;

    // Render chips
    dom.formatChips.innerHTML = '';
    state.suggestedNames.forEach((sug, idx) => {
      const chip = document.createElement('div');
      chip.className = `format-chip ${idx === 0 ? 'active' : ''}`;
      chip.innerHTML = `
        <span class="chip-name">${escapeHtml(sug.name)}</span>
        <span class="chip-val">${escapeHtml(sug.filename)}</span>
      `;
      chip.addEventListener('click', () => {
        if (dom.formatChips) {
          dom.formatChips.querySelectorAll('.format-chip').forEach(c => c.classList.remove('active'));
        }
        chip.classList.add('active');
        dom.customFilenameInput.value = sug.filename;
        updateRenamePreview(sug.filename);
      });
      dom.formatChips.appendChild(chip);
    });

    // Default input to first suggestion
    const initialName = state.suggestedNames.length > 0 ? state.suggestedNames[0].filename : data.current_filename;
    dom.customFilenameInput.value = initialName;
    updateRenamePreview(initialName);

    dom.renameModal.classList.add('active');
  } catch (err) {
    showToast('이름 제안 불러오기 실패', 'error');
  }
}

function updateRenamePreview(val) {
  let cleaned = (val || '').replace(/[\\/*?:"<>|]/g, '').trim();
  if (!cleaned) {
    dom.renamePreviewText.innerHTML = '<span style="color: var(--text-dim);">(파일명을 입력해주세요)</span>';
    delete dom.renamePreviewText.dataset.cleanedFilename;
    return;
  }
  // .pdf 확장자 대소문자 무관 유지 보장
  if (!cleaned.toLowerCase().endsWith('.pdf')) {
    cleaned += '.pdf';
  }
  const currentName = (dom.currentRenameFilename ? dom.currentRenameFilename.textContent : '').trim();
  const isUnchanged = (cleaned.toLowerCase() === currentName.toLowerCase());
  const badgeHtml = isUnchanged
    ? '<span class="bulk-rename-status-badge status-unchanged" style="margin-left: 8px;">유지</span>'
    : '<span class="bulk-rename-status-badge status-ready" style="margin-left: 8px;">신규</span>';

  dom.renamePreviewText.innerHTML = `<span style="color: var(--accent-cyan); font-weight: 600;">${escapeHtml(cleaned)}</span>${badgeHtml}`;
  dom.renamePreviewText.dataset.cleanedFilename = cleaned;
}

async function handleConfirmRename() {
  const targetId = renamingPaperId;
  if (!targetId) return;
  const newName = dom.renamePreviewText.dataset.cleanedFilename || dom.renamePreviewText.textContent.trim();

  if (!newName || newName === '(파일명을 입력해주세요)') {
    showToast('올바른 파일 이름을 입력', 'error');
    return;
  }

  dom.confirmRenameBtn.disabled = true;
  dom.confirmRenameBtn.innerHTML = `<span>변경 중...</span>`;

  try {
    const res = await fetch(`/api/papers/${targetId}/rename`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ new_filename: newName })
    });
    const result = await res.json();

    if (res.ok) {
      showToast(`'${newName}' 파일명 변경 완료`, 'success');
      if (state.selectedPaper && state.selectedPaper.id === targetId) {
        state.selectedPaper = result.paper;
        // Update detail modal only if currently showing the renamed paper
        dom.detailFilename.textContent = result.paper.filename;
        if (dom.btnDownload) {
          dom.btnDownload.href = `/api/papers/${result.paper.id}/download`;
          dom.btnDownload.setAttribute('download', result.paper.filename);
        }
      }
      closeRenameModal();

      // Reload library cards
      const pIdx = (state.papers || []).findIndex(p => p.id === result.paper.id);
      if (pIdx !== -1) {
        state.papers[pIdx] = { ...state.papers[pIdx], ...result.paper };
      }
      updatePaperCardInGrid(result.paper.id, pIdx !== -1 ? state.papers[pIdx] : result.paper);
      state.shelfNeedsRefresh = true;
      await loadPapers();
    } else {
      showToast(`이름 변경 실패`, 'error');
    }
  } catch (err) {
    showToast('이름 변경 중 통신 오류 발생', 'error');
  } finally {
    dom.confirmRenameBtn.disabled = false;
    dom.confirmRenameBtn.innerHTML = `<span>이름 변경 적용</span>`;
  }
}

function closeRenameModal() {
  renamingPaperId = null;
  ++renameModalSeq;
  dom.renameModal.classList.remove('active');
}

async function handleRescanMetadata() {
  if (!state.selectedPaper) return;
  const paper = state.selectedPaper;
  if (paper.is_missing) {
    showToast('원본 파일이 없어 썸네일 재생성 불가', 'warning');
    return;
  }

  const confirmed = await confirmAsync({
    title: '썸네일 재생성',
    subtitle: paper.title || paper.filename,
    body: 'PDF 첫 페이지에서 표지 이미지를 다시 추출할까요?',
    confirmText: '재생성 시작',
    confirmClass: 'btn-primary'
  });
  if (!confirmed) return;

  const btn = dom.btnRescanMetadata;
  const originalHtml = btn ? btn.innerHTML : '';
  if (btn) {
    btn.disabled = true;
    btn.innerHTML = `
      ${lucideIcon('loader-circle', `width="14" height="14" style="animation: spinAnimation 0.9s linear infinite;"`)}
      <span>재생성 중...</span>
    `;
  }

  try {
    const res = await fetch(`/api/papers/${paper.id}/rescan?thumbnail_only=true`, { method: 'POST' });
    const data = await res.json();
    if (!res.ok) throw new Error(data.detail || '재생성 처리에 실패했습니다.');

    showToast('썸네일 재생성 완료', 'success');

    // Refresh modal with pushHistory = false
    await openDetailModal(paper.id, false);
    // Explicitly burst poster image cache with Date.now()
    if (dom.detailPosterImg) {
      const rawThumb = `/api/papers/${paper.id}/thumbnail?t=${Date.now()}`;
      dom.detailPosterImg.src = (window.PaperdanaCore && typeof window.PaperdanaCore.withLibParam === 'function')
        ? window.PaperdanaCore.withLibParam(rawThumb)
        : rawThumb;
    }
    const pIdx = (state.papers || []).findIndex(p => p.id === paper.id);
    if (pIdx !== -1) {
      state.papers[pIdx] = { ...state.papers[pIdx], updated_at: new Date().toISOString() };
      updatePaperCardInGrid(paper.id, state.papers[pIdx]);
    }
    state.shelfNeedsRefresh = true;
    // Refresh library list in background
    loadPapers();
  } catch (err) {
    showToast(`재생성 오류`, 'error');
  } finally {
    if (btn) {
      btn.disabled = false;
      btn.innerHTML = originalHtml;
    }
  }
}


function openPaperCollsModal() {
  let targetPapers = [];
  if (state.currentView === 'detail' && state.selectedPaper) {
    targetPapers = [state.selectedPaper];
  } else if (state.selectedPaperIds && state.selectedPaperIds.size > 0) {
    targetPapers = (state.papers || []).filter(p => state.selectedPaperIds.has(p.id));
  } else if (state.selectedPaper) {
    targetPapers = [state.selectedPaper];
  }
  if (targetPapers.length === 0) return;

  state._targetCollsPapers = targetPapers;

  const isSingle = (targetPapers.length === 1);
  const titleEl = document.getElementById('paperCollsModalTitle');
  const subTitleEl = document.getElementById('paperCollsModalSubtitle');
  if (titleEl) {
    titleEl.textContent = isSingle ? '소속 컬렉션 지정' : '소속 컬렉션 일괄 지정';
  }
  if (subTitleEl) {
    subTitleEl.textContent = isSingle
      ? '복수 선택 가능'
      : `선택된 ${targetPapers.length}편`;
  }

  dom.paperCollsChecklist.innerHTML = '';

  if (state.collections.length === 0) {
    dom.paperCollsChecklist.innerHTML = '<p style="text-align: center; color: var(--text-dim); padding: 1rem; font-size: 0.85rem;">등록된 컬렉션이 없습니다.<br>왼쪽 사이드바에서 먼저 만들어 주세요.</p>';
    dom.paperCollsModal.classList.add('active');
    return;
  }

  state.collections.forEach(col => {
    const item = document.createElement('label');
    item.className = 'paper-coll-check-item';

    const checkbox = document.createElement('input');
    checkbox.type = 'checkbox';
    checkbox.value = col.id;

    let assignedCount = 0;
    targetPapers.forEach(p => {
      const collIds = (p.collections || []).map(c => c.id);
      if (collIds.includes(col.id)) assignedCount++;
    });

    if (assignedCount === targetPapers.length) {
      checkbox.checked = true;
      checkbox.indeterminate = false;
      checkbox.dataset.origState = 'all';
    } else if (assignedCount > 0) {
      checkbox.checked = false;
      checkbox.indeterminate = true;
      checkbox.dataset.origState = 'some';
    } else {
      checkbox.checked = false;
      checkbox.indeterminate = false;
      checkbox.dataset.origState = 'none';
    }

    checkbox.addEventListener('click', () => {
      if (checkbox.dataset.origState === 'some') {
        if (!checkbox.dataset.userAction) {
          checkbox.indeterminate = false;
          checkbox.checked = true;
          checkbox.dataset.userAction = 'check';
        } else if (checkbox.dataset.userAction === 'check') {
          checkbox.indeterminate = false;
          checkbox.checked = false;
          checkbox.dataset.userAction = 'uncheck';
        } else {
          checkbox.indeterminate = true;
          checkbox.checked = false;
          delete checkbox.dataset.userAction;
        }
      }
    });

    const iconSpan = document.createElement('span');
    iconSpan.style.cssText = 'display: inline-flex; align-items: center; justify-content: center; width: 18px; height: 18px; margin-right: 0.35rem; color: var(--text-muted);';
    iconSpan.innerHTML = renderCollectionIconHtml(col.icon, 16);

    const nameSpan = document.createElement('span');
    nameSpan.textContent = col.name;

    if (!isSingle && assignedCount > 0 && assignedCount < targetPapers.length) {
      const badgeSpan = document.createElement('span');
      badgeSpan.style.cssText = 'font-size: 0.72rem; color: var(--text-dim); margin-left: 6px;';
      badgeSpan.textContent = `(${assignedCount}/${targetPapers.length}편)`;
      nameSpan.appendChild(badgeSpan);
    }

    item.appendChild(checkbox);
    item.appendChild(iconSpan);
    item.appendChild(nameSpan);
    dom.paperCollsChecklist.appendChild(item);
  });

  dom.paperCollsModal.classList.add('active');
}

function closePaperCollsModal() {
  if (dom.paperCollsModal) dom.paperCollsModal.classList.remove('active');
  state._targetCollsPapers = null;
}

async function handleSavePaperColls() {
  const targetPapers = state._targetCollsPapers || (state.selectedPaper ? [state.selectedPaper] : []);
  if (targetPapers.length === 0) return;

  const targetIds = targetPapers.map(p => p.id);
  const isSingle = (targetPapers.length === 1);

  try {
    dom.savePaperCollsBtn.disabled = true;
    dom.savePaperCollsBtn.textContent = '적용 중...';

    if (isSingle) {
      // 1편 단일 지정: 확실한 전체 교체 방식 (기존 단일 API /api/papers/{id}/collections 호출)
      const checkedBoxes = dom.paperCollsChecklist.querySelectorAll('input[type="checkbox"]:checked');
      const selectedColIds = Array.from(checkedBoxes).map(cb => Number(cb.value));
      const paperId = targetIds[0];

      const res = await fetch(`/api/papers/${paperId}/collections`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ collection_ids: selectedColIds })
      });
      if (!res.ok) {
        const errData = await res.json().catch(() => ({}));
        throw new Error(errData.detail || '컬렉션 설정 저장에 실패했습니다.');
      }
      const data = await res.json();
      const updatedColls = data.collections || [];

      // Local state sync
      const targetPaper = targetPapers[0];
      if (targetPaper) targetPaper.collections = updatedColls;
      const pInList = (state.papers || []).find(x => x.id === paperId);
      if (pInList) pInList.collections = updatedColls;

      if (state.selectedPaper && state.selectedPaper.id === paperId) {
        state.selectedPaper.collections = updatedColls;
        renderDetailCollections(updatedColls);
      }
    } else {
      // 다수 일괄 지정: 3-상태 기반 add/remove diff 적용
      const checkboxes = dom.paperCollsChecklist.querySelectorAll('input[type="checkbox"]');
      const addIds = [];
      const removeIds = [];

      checkboxes.forEach(cb => {
        const colId = Number(cb.value);
        const orig = cb.dataset.origState || 'none';
        if (cb.checked) {
          if (orig !== 'all') addIds.push(colId);
        } else if (!cb.indeterminate) {
          if (orig !== 'none') removeIds.push(colId);
        }
      });

      if (addIds.length === 0 && removeIds.length === 0) {
        closePaperCollsModal();
        return;
      }

      // 다수 일괄 지정: 원자적 벌크 엔드포인트 단 1회 호출 (마커와 동일한 초고속 일괄 처리)
      const bulkRes = await fetch('/api/papers/bulk/collections', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          paper_ids: targetIds.map(Number),
          add_collection_ids: addIds.map(Number),
          remove_collection_ids: removeIds.map(Number)
        })
      });

      if (bulkRes.status === 404 || bulkRes.status === 422) {
        // 서버 프로세스 미재시작 시: 기존 단일 API 순차 호출로 안전한 자동 폴백
        for (const pid of targetIds) {
          const p = (state.papers || []).find(x => x.id === pid) || targetPapers.find(x => x.id === pid);
          const currentColIds = (p && p.collections) ? p.collections.map(c => Number(c.id)) : [];
          let nextColIds = currentColIds.filter(cid => !removeIds.includes(cid));
          addIds.forEach(aid => {
            if (!nextColIds.includes(aid)) nextColIds.push(aid);
          });

          const res = await fetch(`/api/papers/${pid}/collections`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ collection_ids: nextColIds.map(Number) })
          });

          if (!res.ok) {
            const errData = await res.json().catch(() => ({}));
            let errMsg = '컬렉션 설정 저장에 실패했습니다.';
            if (typeof errData.detail === 'string') {
              errMsg = errData.detail;
            } else if (Array.isArray(errData.detail)) {
              errMsg = errData.detail.map(d => (d && d.msg) ? d.msg : JSON.stringify(d)).join(', ');
            } else if (errData.detail && typeof errData.detail === 'object') {
              errMsg = JSON.stringify(errData.detail);
            }
            throw new Error(errMsg);
          }
        }
      } else if (!bulkRes.ok) {
        const errData = await bulkRes.json().catch(() => ({}));
        let errMsg = '컬렉션 일괄 설정 저장에 실패했습니다.';
        if (typeof errData.detail === 'string') {
          errMsg = errData.detail;
        } else if (Array.isArray(errData.detail)) {
          errMsg = errData.detail.map(d => (d && d.msg) ? d.msg : JSON.stringify(d)).join(', ');
        } else if (errData.detail && typeof errData.detail === 'object') {
          errMsg = JSON.stringify(errData.detail);
        }
        throw new Error(errMsg);
      }

      // Local state sync
      const colObjMap = new Map((state.collections || []).map(c => [c.id, c]));
      targetPapers.forEach(p => {
        let cur = (p.collections || []).filter(c => !removeIds.includes(c.id));
        addIds.forEach(aid => {
          if (!cur.some(c => c.id === aid) && colObjMap.has(aid)) {
            cur.push(colObjMap.get(aid));
          }
        });
        p.collections = cur;

        const pInList = (state.papers || []).find(x => x.id === p.id);
        if (pInList) pInList.collections = cur;
      });

      if (state.selectedPaper && targetIds.includes(state.selectedPaper.id)) {
        renderDetailCollections(state.selectedPaper.collections);
      }
    }

    closePaperCollsModal();
    showToast(isSingle ? '소속 컬렉션 지정 완료' : `${targetIds.length}편 컬렉션 일괄 지정 완료`, 'success');
    await loadCollections();

    // If viewing a specific collection or uncategorized, reload paper view
    if (state.activeCollectionId !== null) {
      await loadPapers();
    }
  } catch (err) {
    showToast(`컬렉션 설정 저장 실패`, 'error');
  } finally {
    dom.savePaperCollsBtn.disabled = false;
    dom.savePaperCollsBtn.textContent = '적용하기';
  }
}

function openBulkEditMetaModal() {
  const targetIds = state.selectedPaperIds ? Array.from(state.selectedPaperIds) : [];
  if (targetIds.length === 0) {
    showToast('선택된 논문 없음', 'warning');
    return;
  }

  const modal = document.getElementById('bulkEditMetaModal');
  const subtitle = document.getElementById('bulkEditMetaModalSubtitle');
  if (subtitle) {
    subtitle.innerHTML = `선택한 <strong>${targetIds.length}편</strong>에서 체크한 항목만 덮어씁니다.`;
  }

  if (modal) {
    const checkboxes = modal.querySelectorAll('.bulk-field-checkbox');
    checkboxes.forEach(cb => {
      cb.checked = false;
      const targetId = cb.getAttribute('data-target');
      const input = targetId ? document.getElementById(targetId) : null;
      if (input) {
        input.disabled = true;
        if (input.tagName === 'SELECT') {
          input.selectedIndex = 0;
        } else {
          input.value = '';
        }
      }
    });
    const bulkSyncPdfCheck = document.getElementById('bulkMetaSyncPdfCheckbox');
    if (bulkSyncPdfCheck) bulkSyncPdfCheck.checked = false;
    lastBulkEditMetaDocTypeMode = '';
    applyBulkEditMetaDocTypeMode();
    modal.classList.add('active');
  }
}

let lastBulkEditMetaDocTypeMode = '';

function applyBulkEditMetaDocTypeMode(options = {}) {
  const { flash = false } = options;
  const docTypeCheck = document.getElementById('checkBulkDocType');
  const rawType = docTypeCheck && docTypeCheck.checked
    ? (document.getElementById('bulkMetaDocType')?.value || '').trim().toLowerCase()
    : '';
  const mode = (rawType === 'book' || rawType === 'monograph')
    ? 'book'
    : (rawType === 'book_chapter' ? 'book_chapter' : 'default');
  const isBookLike = (mode === 'book' || mode === 'book_chapter');

  const setLabelText = (id, text) => {
    const el = document.getElementById(id);
    if (el) el.textContent = text;
  };

  setLabelText('bulkMetaTitleLabel', mode === 'book' ? '책 제목' : '글 제목');
  setLabelText('bulkMetaJournalLabel', mode === 'book' ? '총서명' : (mode === 'book_chapter' ? '수록 도서명' : '학술지 · 도서'));
  setLabelText('bulkMetaPagesLabel', mode === 'book' ? '총 쪽수' : '페이지');

  const issnGroup = document.getElementById('bulkIssnGroup');
  const issnInput = document.getElementById('bulkMetaIssn');
  const issnCheck = document.getElementById('checkBulkIssn');
  const translatorGroup = document.getElementById('bulkTranslatorGroup');
  const translatorInput = document.getElementById('bulkMetaTranslator');
  const translatorCheck = document.getElementById('checkBulkTranslator');

  const hasIssn = Boolean((issnInput?.value || '').trim()) || Boolean(issnCheck?.checked);
  const hasTranslator = Boolean((translatorInput?.value || '').trim()) || Boolean(translatorCheck?.checked);

  if (translatorGroup) translatorGroup.style.display = (isBookLike || hasTranslator) ? '' : 'none';
  if (issnGroup) issnGroup.style.display = (!isBookLike || hasIssn) ? '' : 'none';

  const publisherGroup = document.getElementById('bulkPublisherGroup');
  const publishCityGroup = document.getElementById('bulkPublishCityGroup');
  const publishCityInput = document.getElementById('bulkMetaPublishCity');
  const publishCityCheck = document.getElementById('checkBulkPublishCity');
  const hasPublishCity = Boolean((publishCityInput?.value || '').trim()) || Boolean(publishCityCheck?.checked);
  const showPublishCity = isBookLike || hasPublishCity;

  if (publishCityGroup) publishCityGroup.style.display = showPublishCity ? '' : 'none';
  if (publisherGroup) {
    publisherGroup.classList.toggle('span-2', showPublishCity);
    publisherGroup.classList.toggle('span-4', !showPublishCity);
  }

  const adaptedIds = mode === 'book'
    ? ['bulkTitleGroup', 'bulkIsbnGroup', 'bulkJournalGroup', 'bulkPagesGroup', 'bulkTranslatorGroup', 'bulkPublishCityGroup']
    : (mode === 'book_chapter'
      ? ['bulkIsbnGroup', 'bulkJournalGroup', 'bulkTranslatorGroup', 'bulkPublishCityGroup']
      : []);

  const allManagedGroupIds = [
    'bulkTitleGroup', 'bulkIsbnGroup', 'bulkJournalGroup',
    'bulkPagesGroup', 'bulkTranslatorGroup', 'bulkPublishCityGroup'
  ];

  const modeChanged = (mode !== lastBulkEditMetaDocTypeMode);
  lastBulkEditMetaDocTypeMode = mode;

  allManagedGroupIds.forEach((gid) => {
    const grp = document.getElementById(gid);
    if (!grp) return;
    const isAdapted = adaptedIds.includes(gid);
    grp.classList.toggle('is-book-adapted', isAdapted);
    grp.classList.remove('is-book-changed-flash');
    if (flash && modeChanged && isAdapted) {
      void grp.offsetWidth;
      grp.classList.add('is-book-changed-flash');
    }
  });
}

function closeBulkEditMetaModal() {
  const modal = document.getElementById('bulkEditMetaModal');
  if (modal) modal.classList.remove('active');
}

function isBulkEditMetaFormDirty() {
  const modal = document.getElementById('bulkEditMetaModal');
  if (!modal) return false;
  const checkedBoxes = modal.querySelectorAll('.bulk-field-checkbox:checked');
  if (checkedBoxes.length > 0) return true;
  const bulkSyncPdfCheck = document.getElementById('bulkMetaSyncPdfCheckbox');
  if (bulkSyncPdfCheck && bulkSyncPdfCheck.checked) return true;
  const inputs = modal.querySelectorAll('.form-input');
  for (const inp of inputs) {
    if (inp.value && inp.value.trim().length > 0) return true;
  }
  return false;
}

async function requestCloseBulkEditMetaModal() {
  if (isBulkEditMetaFormDirty()) {
    const doConfirm = window.confirmAsync || (typeof confirmAsync === 'function' ? confirmAsync : null);
    if (doConfirm) {
      const ok = await doConfirm({
        title: '일괄 서지정보 수정 취소',
        subtitle: '',
        body: '작성 중인 내용이 있습니다. 닫을까요?',
        confirmText: '수정 취소 및 닫기',
        confirmClass: 'btn-danger',
        cancelText: '계속 편집'
      });
      if (!ok) return;
    }
  }
  closeBulkEditMetaModal();
}

async function handleSaveBulkEditMeta() {
  const targetIds = state.selectedPaperIds ? Array.from(state.selectedPaperIds) : [];
  if (targetIds.length === 0) return;

  const modal = document.getElementById('bulkEditMetaModal');
  if (!modal) return;

  const checkedBoxes = modal.querySelectorAll('.bulk-field-checkbox:checked');
  const bulkSyncPdfCheck = document.getElementById('bulkMetaSyncPdfCheckbox');
  const syncPdf = !!(bulkSyncPdfCheck && bulkSyncPdfCheck.checked);

  if (checkedBoxes.length === 0 && !syncPdf) {
    showToast('일괄 적용할 항목을 선택하세요.', 'warning');
    return;
  }

  const updates = {};
  checkedBoxes.forEach(cb => {
    const field = cb.getAttribute('data-field');
    const targetId = cb.getAttribute('data-target');
    const input = targetId ? document.getElementById(targetId) : null;
    if (field && input) {
      let val = input.value;
      if (typeof val === 'string') val = val.trim();
      updates[field] = val;
    }
  });

  const saveBtn = document.getElementById('saveBulkEditMetaBtn');
  const cancelBtn = document.getElementById('cancelBulkEditMetaBtn');
  const closeBtn = document.getElementById('closeBulkEditMetaModalBtn');
  try {
    const total = targetIds.length;
    let chunkSize = 1;
    if (total > 200) {
      chunkSize = 25;
    } else if (total > 60) {
      chunkSize = 10;
    } else if (total > 30) {
      chunkSize = 5;
    } else if (total > 15) {
      chunkSize = 2;
    } else {
      chunkSize = 1;
    }

    if (saveBtn) {
      saveBtn.disabled = true;
      saveBtn.innerHTML = `<span>\uCC98\uB9AC \uC911... (0/${total})</span>`;
    }
    if (cancelBtn) cancelBtn.disabled = true;
    if (closeBtn) closeBtn.disabled = true;

    // 초기 (0/N) 상태가 화면에 렌더링되도록 1프레임 양보
    await new Promise(r => setTimeout(r, 20));

    let processed = 0;
    let totalSynced = 0;
    let totalSkipped = 0;

    for (let i = 0; i < total; i += chunkSize) {
      const chunk = targetIds.slice(i, i + chunkSize);

      const res = await fetch('/api/papers/bulk/metadata', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          paper_ids: chunk,
          fields: Object.keys(updates).length > 0 ? updates : null,
          sync_pdf_metadata: syncPdf
        })
      });

      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err.detail || '\uC77C\uAD04 \uC11C\uC9C0\uC815\uBCF4 \uCC98\uB9AC \uC2E4\uD328');
      }

      const data = await res.json();
      totalSynced += (data.pdf_meta_synced_count || 0);
      totalSkipped += (data.pdf_meta_skipped_count || 0);

      processed = Math.min(i + chunk.length, total);
      if (saveBtn) {
        saveBtn.innerHTML = `<span>\uCC98\uB9AC \uC911... (${processed}/${total})</span>`;
      }
      // 브라우저 렌더러가 숫자가 카운트업되는 각 단계를 화면에 페인팅할 수 있도록 마이크로 딜레이
      await new Promise(r => setTimeout(r, 25));
    }

    // 최종 카운트(N/N)가 완료되었음을 사용자가 인지할 수 있도록 짧은 지연
    await new Promise(r => setTimeout(r, 120));

    closeBulkEditMetaModal();

    if (syncPdf) {
      if (totalSkipped > 0) {
        showToast(`${totalSynced}/${targetIds.length}편 메타 주입 (${totalSkipped}편 건너뜀)`, 'info');
      } else {
        showToast(`${targetIds.length}편 서지 저장 및 메타 주입 완료`, 'success');
      }
    } else {
      showToast(`${targetIds.length}편 서지 일괄 수정 완료`, 'success');
    }
    const mainContent = (typeof getLibraryScrollContainer === 'function' ? getLibraryScrollContainer() : null)
      || document.querySelector('.main-content');
    if (mainContent) {
      if (typeof window.setActiveLibraryScrollTop === 'function') window.setActiveLibraryScrollTop(mainContent.scrollTop);
      else state.libraryScrollTop = mainContent.scrollTop;
    }
    await loadPapers(true);
  } catch (err) {
    showToast(`일괄 수정 실패`, 'error');
  } finally {
    if (saveBtn) {
      saveBtn.disabled = false;
      saveBtn.innerHTML = '<span>\uC77C\uAD04 \uC801\uC6A9</span>';
    }
    if (cancelBtn) cancelBtn.disabled = false;
    if (closeBtn) closeBtn.disabled = false;
  }
}

function initBulkEditMetaModal() {
  const modal = document.getElementById('bulkEditMetaModal');
  if (!modal) return;

  const closeBtn = document.getElementById('closeBulkEditMetaModalBtn');
  const cancelBtn = document.getElementById('cancelBulkEditMetaBtn');
  const saveBtn = document.getElementById('saveBulkEditMetaBtn');
  const resetBtn = document.getElementById('resetBulkMetaBtn');

  if (closeBtn) closeBtn.addEventListener('click', requestCloseBulkEditMetaModal);
  if (cancelBtn) cancelBtn.addEventListener('click', requestCloseBulkEditMetaModal);
  if (saveBtn) saveBtn.addEventListener('click', handleSaveBulkEditMeta);

  if (resetBtn) {
    resetBtn.addEventListener('click', () => {
      const checkboxes = modal.querySelectorAll('.bulk-field-checkbox');
      checkboxes.forEach(cb => {
        cb.checked = false;
        const targetId = cb.getAttribute('data-target');
        const input = targetId ? document.getElementById(targetId) : null;
        if (input) {
          input.disabled = true;
          if (input.tagName === 'SELECT') {
            input.selectedIndex = 0;
          } else {
            input.value = '';
          }
        }
      });
      const bulkSyncPdfCheck = document.getElementById('bulkMetaSyncPdfCheckbox');
      if (bulkSyncPdfCheck) bulkSyncPdfCheck.checked = false;
      applyBulkEditMetaDocTypeMode();
    });
  }

  const bulkDocTypeSelect = document.getElementById('bulkMetaDocType');
  if (bulkDocTypeSelect) {
    bulkDocTypeSelect.addEventListener('change', () => applyBulkEditMetaDocTypeMode({ flash: true }));
  }

  const checkboxes = modal.querySelectorAll('.bulk-field-checkbox');
  checkboxes.forEach(cb => {
    const targetId = cb.getAttribute('data-target');
    const input = targetId ? document.getElementById(targetId) : null;
    if (input) {
      cb.addEventListener('change', () => {
        input.disabled = !cb.checked;
        if (cb.checked) {
          input.focus();
        }
        if (['checkBulkDocType', 'checkBulkIssn', 'checkBulkTranslator', 'checkBulkPublishCity'].includes(cb.id)) {
          applyBulkEditMetaDocTypeMode({ flash: cb.id === 'checkBulkDocType' && cb.checked });
        }
      });
    }
  });

  // 서지정보 일괄 수정은 민감한 폼 입력이므로 실수로 인한 유실 방지를 위해 배경 클릭 닫기를 비활성화함
}

/* ==========================================================================
   Bulk Rename Modal Logic (Multiple Selection)
   ========================================================================== */
function generateBulkPresetFilename(paper, presetId) {
  let template = '{저자} ({연도}) - {제목}';
  if (DEFAULT_FILENAME_PRESETS[presetId]) {
    template = DEFAULT_FILENAME_PRESETS[presetId].template;
  } else {
    const customList = state.settings?.custom_filename_formats || [];
    const found = customList.find(c => c.id === presetId);
    if (found && found.template) {
      template = found.template;
    }
  }
  return renderFilenameTemplate(template, paper);
}

function computeBulkRenameItems(targetPapers, presetId) {
  const targetIdSet = new Set(targetPapers.map(p => p.id));
  // 변경 대상이 아닌 다른 논문들의 기존 파일명 목록 (디스크 충돌 방지용)
  const otherExistingNames = new Set(
    (state.papers || [])
      .filter(p => !targetIdSet.has(p.id) && p.filename)
      .map(p => p.filename.toLowerCase())
  );

  const usedNamesLower = new Set();
  const items = [];

  targetPapers.forEach(paper => {
    const oldName = paper.filename || '';
    const baseCandidate = generateBulkPresetFilename(paper, presetId);
    let finalName = baseCandidate;
    let counter = 1;
    const stem = baseCandidate.endsWith('.pdf') ? baseCandidate.slice(0, -4) : baseCandidate;

    // 본인 파일명과 다르다면, 다른 논문이 이미 쓰고 있거나 이번 일괄 변경 목록 내에서 중복되는지 검사하여 순번 부여
    while (
      (finalName.toLowerCase() !== oldName.toLowerCase() && otherExistingNames.has(finalName.toLowerCase())) ||
      usedNamesLower.has(finalName.toLowerCase())
    ) {
      finalName = `${stem} (${counter}).pdf`;
      counter++;
    }

    usedNamesLower.add(finalName.toLowerCase());

    let status = 'ready';
    let statusText = '정상';
    if (finalName.toLowerCase() === oldName.toLowerCase()) {
      status = 'unchanged';
      statusText = '유지';
    } else if (counter > 1) {
      status = 'numbered';
      statusText = `순번(${counter - 1})`;
    }

    items.push({
      paper_id: paper.id,
      old_filename: oldName,
      new_filename: finalName,
      status: status,
      statusText: statusText
    });
  });

  return items;
}

let currentBulkRenameItems = [];

function renderBulkRenamePreview() {
  const targetPapers = state._targetBulkRenamePapers || 
    (state.selectedPaperIds ? (state.papers || []).filter(p => state.selectedPaperIds.has(p.id)) : []);
  const presetId = state.activeBulkRenamePreset || (state.settings?.active_filename_format || 'preset_default');

  currentBulkRenameItems = computeBulkRenameItems(targetPapers, presetId);

  const countBadge = document.getElementById('bulkRenameCountBadge');
  if (countBadge) countBadge.textContent = String(targetPapers.length);

  const btnText = document.getElementById('confirmBulkRenameBtnText');
  if (btnText) btnText.textContent = `일괄 변경 적용 (${targetPapers.length}편)`;

  const tbody = document.getElementById('bulkRenameTableBody');
  if (!tbody) return;

  if (currentBulkRenameItems.length === 0) {
    tbody.innerHTML = `<tr><td colspan="4" style="text-align: center; color: var(--text-dim); padding: 1.5rem;">선택된 논문이 없습니다.</td></tr>`;
    return;
  }

  tbody.innerHTML = currentBulkRenameItems.map((item, idx) => `
    <tr>
      <td style="text-align: center; color: var(--text-dim); font-size: 0.74rem;">${idx + 1}</td>
      <td><span class="bulk-rename-old-name">${escapeHtml(item.old_filename)}</span></td>
      <td><span class="bulk-rename-new-name">${escapeHtml(item.new_filename)}</span></td>
      <td style="text-align: center;">
        <span class="bulk-rename-status-badge status-${item.status}">${escapeHtml(item.statusText)}</span>
      </td>
    </tr>
  `).join('');
}

function openBulkRenameModal() {
  const targetIds = state.selectedPaperIds ? Array.from(state.selectedPaperIds) : [];
  if (targetIds.length === 0) {
    showToast('선택된 논문 없음', 'warning');
    return;
  }

  const targetPapers = (state.papers || []).filter(p => targetIds.includes(p.id));
  state._targetBulkRenamePapers = targetPapers;

  const modal = document.getElementById('bulkRenameModal');
  const subtitle = document.getElementById('bulkRenameModalSubtitle');
  if (subtitle) {
    subtitle.innerHTML = `선택한 <strong>${targetPapers.length}편</strong>`;
  }

  // 표준 파일 이름 형식 및 사용자 커스텀 프리셋 목록 동적 구성
  const activeFnId = state.settings?.active_filename_format || 'preset_default';
  const customList = state.settings?.custom_filename_formats || [];
  const allPresets = [
    ...Object.values(DEFAULT_FILENAME_PRESETS),
    ...customList
  ];

  const hasActive = allPresets.some(p => p.id === activeFnId);
  state.activeBulkRenamePreset = hasActive ? activeFnId : (allPresets[0]?.id || 'preset_default');

  const chipsContainer = document.getElementById('bulkFormatChips');
  if (chipsContainer) {
    chipsContainer.innerHTML = '';
    const samplePaper = {
      title: '논문제목',
      authors: '홍길동',
      year: '2026',
      journal: '학술지명',
      volume: '10',
      issue: '2'
    };

    allPresets.forEach(preset => {
      const chip = document.createElement('div');
      chip.className = `format-chip ${preset.id === state.activeBulkRenamePreset ? 'active' : ''}`;
      chip.setAttribute('data-preset', preset.id);

      const previewFn = renderFilenameTemplate(preset.template, samplePaper);
      chip.innerHTML = `
        <span class="chip-name">${escapeHtml(preset.name)}</span>
        <span class="chip-val">${escapeHtml(previewFn)}</span>
      `;
      chipsContainer.appendChild(chip);
    });
  }

  renderBulkRenamePreview();
  if (modal) modal.classList.add('active');
}

function closeBulkRenameModal() {
  const modal = document.getElementById('bulkRenameModal');
  if (modal) modal.classList.remove('active');
  state._targetBulkRenamePapers = null;
  if (state._isAllPapersBulkRename) {
    state._isAllPapersBulkRename = false;
    if (typeof clearCardSelection === 'function') clearCardSelection();
  }
}

async function handleConfirmBulkRename() {
  if (!currentBulkRenameItems || currentBulkRenameItems.length === 0) return;

  const changedItems = currentBulkRenameItems.filter(item => item.old_filename !== item.new_filename);
  if (changedItems.length === 0) {
    showToast('이미 모든 파일명이 규칙과 일치합니다.', 'info');
    closeBulkRenameModal();
    return;
  }

  const confirmBtn = document.getElementById('confirmBulkRenameBtn');
  const btnText = document.getElementById('confirmBulkRenameBtnText');

  try {
    if (confirmBtn) confirmBtn.disabled = true;
    if (btnText) btnText.textContent = '일괄 변경 중...';

    const payloadItems = currentBulkRenameItems.map(it => ({
      paper_id: Number(it.paper_id),
      new_filename: String(it.new_filename || '').trim()
    }));

    const res = await fetch('/api/papers/bulk/rename', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ items: payloadItems })
    });

    if (res.status === 404) {
      // 서버 프로세스 미재시작 시: 변경이 필요한 항목에 대해 기존 단일 rename 엔드포인트 순차 호출 폴백
      for (const item of changedItems) {
        const renameRes = await fetch(`/api/papers/${Number(item.paper_id)}/rename`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ new_filename: item.new_filename })
        });
        if (!renameRes.ok) {
          const renameErr = await renameRes.json().catch(() => ({}));
          throw new Error(renameErr.detail || `${item.old_filename} 변경에 실패했습니다.`);
        }
      }
    } else if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      let errMsg = '파일명 일괄 변경에 실패했습니다.';
      if (typeof err.detail === 'string') {
        errMsg = err.detail;
      } else if (Array.isArray(err.detail)) {
        errMsg = err.detail.map(d => (d && d.msg) ? d.msg : JSON.stringify(d)).join(', ');
      } else if (err.detail && typeof err.detail === 'object') {
        errMsg = JSON.stringify(err.detail);
      }
      throw new Error(errMsg);
    } else {
      const data = await res.json().catch(() => ({}));
      if (data && Array.isArray(data.results)) {
        const errors = data.results.filter(r => r.status === 'error');
        if (errors.length > 0) {
          showToast(`디스크 반영 ${errors.length}건 실패`, 'warning');
        }
      }
    }

    closeBulkRenameModal();
    if (state._isAllPapersBulkRename) {
      state._isAllPapersBulkRename = false;
      if (typeof clearCardSelection === 'function') clearCardSelection();
    }
    showToast(`${changedItems.length}편 파일명 일괄 변경 완료`, 'success');
    const mainContent = (typeof getLibraryScrollContainer === 'function' ? getLibraryScrollContainer() : null)
      || document.querySelector('.main-content');
    if (mainContent) {
      if (typeof window.setActiveLibraryScrollTop === 'function') window.setActiveLibraryScrollTop(mainContent.scrollTop);
      else state.libraryScrollTop = mainContent.scrollTop;
    }
    await loadPapers(true);
  } catch (err) {
    showToast(`일괄 변경 실패`, 'error');
  } finally {
    if (confirmBtn) confirmBtn.disabled = false;
    if (btnText) btnText.textContent = `일괄 변경 적용 (${currentBulkRenameItems.length}편)`;
  }
}

function initBulkRenameModal() {
  const modal = document.getElementById('bulkRenameModal');
  if (!modal) return;

  const closeBtn = document.getElementById('closeBulkRenameModalBtn');
  const cancelBtn = document.getElementById('cancelBulkRenameBtn');
  const confirmBtn = document.getElementById('confirmBulkRenameBtn');

  if (closeBtn) closeBtn.addEventListener('click', closeBulkRenameModal);
  if (cancelBtn) cancelBtn.addEventListener('click', closeBulkRenameModal);
  if (confirmBtn) confirmBtn.addEventListener('click', handleConfirmBulkRename);
  setupBackdropDismiss(modal, closeBulkRenameModal);

  const chipsContainer = document.getElementById('bulkFormatChips');
  if (chipsContainer) {
    chipsContainer.addEventListener('click', (e) => {
      const chip = e.target.closest('.format-chip');
      if (!chip) return;
      chipsContainer.querySelectorAll('.format-chip').forEach(c => c.classList.remove('active'));
      chip.classList.add('active');
      state.activeBulkRenamePreset = chip.getAttribute('data-preset') || (state.settings?.active_filename_format || 'preset_default');
      renderBulkRenamePreview();
    });
  }
}


  // Global namespace exports
  global.switchEditMetaTab = switchEditMetaTab;
  global.applyEditMetaDocTypeMode = applyEditMetaDocTypeMode;
  global.openEditMetaModal = openEditMetaModal;
  global.closeEditMetaModal = closeEditMetaModal;
  global.handleResetEditMeta = handleResetEditMeta;
  global.handleAutoLookup = handleAutoLookup;
  global.handleSaveMetadata = handleSaveMetadata;
  global.openRenameModal = openRenameModal;
  global.updateRenamePreview = updateRenamePreview;
  global.handleConfirmRename = handleConfirmRename;
  global.closeRenameModal = closeRenameModal;
  global.handleRescanMetadata = handleRescanMetadata;

  global.openPaperCollsModal = openPaperCollsModal;
  global.closePaperCollsModal = closePaperCollsModal;
  global.handleSavePaperColls = handleSavePaperColls;

  global.requestCloseEditMetaModal = requestCloseEditMetaModal;
  global.openBulkEditMetaModal = openBulkEditMetaModal;
  global.closeBulkEditMetaModal = closeBulkEditMetaModal;
  global.requestCloseBulkEditMetaModal = requestCloseBulkEditMetaModal;
  global.handleSaveBulkEditMeta = handleSaveBulkEditMeta;
  global.initBulkEditMetaModal = initBulkEditMetaModal;
  global.generateBulkPresetFilename = generateBulkPresetFilename;
  global.computeBulkRenameItems = computeBulkRenameItems;
  global.renderBulkRenamePreview = renderBulkRenamePreview;
  global.openBulkRenameModal = openBulkRenameModal;
  global.closeBulkRenameModal = closeBulkRenameModal;
  global.handleConfirmBulkRename = handleConfirmBulkRename;
  global.initBulkRenameModal = initBulkRenameModal;

})(window);
