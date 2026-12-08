/**
 * Paperdana — External Bibliographic Import & Dry-Run Diff Controller
 * Handles RIS, BibTeX, and Spreadsheet (CSV/XLSX) dry-run analysis and commit.
 */
(function (global) {
  'use strict';

  let currentFile = null;
  let currentFormat = null;
  let currentDiffData = null;
  let activeFilter = 'all';
  let selectedIndices = new Set();
  let dryRunSeq = 0;
  let dryRunController = null;

  const FIELD_LABELS = {
    title: '제목',
    subtitle: '부제',
    authors: '저자',
    year: '발행연도',
    month: '발행월',
    journal: '학술지/간행물',
    volume: '권(Vol)',
    issue: '호(No)',
    pages: '페이지',
    publisher: '발행처',
    doc_type: '자료형태',
    doi: 'DOI',
    url: 'URL',
    isbn: 'ISBN',
    issn: 'ISSN',
    language: '언어',
    abstract: '초록',
    keywords: '주제어(키워드)',
    notes: '간단 메모',
    tags: '태그'
  };

  // FED-01: Use unified PaperdanaCore.escapeHtml (Single Source of Truth)
  const escapeHtml = (global.PaperdanaCore && global.PaperdanaCore.escapeHtml) || function (str) {
    if (str === null || str === undefined) return '';
    return String(str).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#039;');
  };

  function initBiblioImportUI() {
    const btnTrigger = document.getElementById('btnTriggerBiblioImport');
    const fileInput = document.getElementById('inputBiblioImportFile');
    const modal = document.getElementById('modalBiblioImport');
    const btnClose = document.getElementById('btnCloseBiblioImportModal');
    const btnCancel = document.getElementById('btnCancelBiblioImportModal');
    const btnCommit = document.getElementById('btnApplyBiblioImportCommit');
    const segmentGroup = document.getElementById('biblioImportSegmentGroup');
    const chkSelectAll = document.getElementById('chkBiblioImportSelectAll');

    if (btnTrigger && fileInput) {
      btnTrigger.addEventListener('click', () => {
        fileInput.value = '';
        fileInput.click();
      });

      fileInput.addEventListener('change', async (e) => {
        const file = e.target.files && e.target.files[0];
        if (!file) return;
        await handleFileSelected(file);
      });
    }

    if (btnClose) {
      btnClose.addEventListener('click', closeBiblioImportModal);
    }
    if (btnCancel) {
      btnCancel.addEventListener('click', closeBiblioImportModal);
    }

    if (modal) {
      modal.addEventListener('click', (e) => {
        if (e.target === modal) {
          closeBiblioImportModal();
        }
      });
    }

    if (segmentGroup) {
      segmentGroup.addEventListener('click', (e) => {
        const btn = e.target.closest('.btn-segment');
        if (!btn) return;
        segmentGroup.querySelectorAll('.btn-segment').forEach(b => b.classList.remove('active'));
        btn.classList.add('active');
        activeFilter = btn.dataset.filter || 'all';
        renderBiblioImportList();
      });
    }

    if (chkSelectAll) {
      chkSelectAll.addEventListener('change', (e) => {
        const checked = e.target.checked;
        if (!currentDiffData || !currentDiffData.items) return;

        currentDiffData.items.forEach(item => {
          if (item.action === 'error' || item.action === 'unchanged') return;
          if (checked) {
            selectedIndices.add(item.index);
          } else {
            selectedIndices.delete(item.index);
          }
        });
        updateSelectionUI();
        renderBiblioImportList();
      });
    }

    if (btnCommit) {
      btnCommit.addEventListener('click', handleCommitImport);
    }

    const btnToggleNew = document.getElementById('btnToggleBiblioNewItems');
    if (btnToggleNew) {
      btnToggleNew.addEventListener('click', () => {
        if (!currentDiffData || !Array.isArray(currentDiffData.items)) return;
        const newItems = currentDiffData.items.filter(it => it.action === 'new');
        if (newItems.length === 0) return;
        const allNewSelected = newItems.every(it => selectedIndices.has(it.index));
        newItems.forEach(it => {
          if (allNewSelected) selectedIndices.delete(it.index);
          else selectedIndices.add(it.index);
        });
        updateSelectionUI();
        renderBiblioImportList();
      });
    }
  }

  async function handleFileSelected(file) {
    currentFile = file;
    const nameLower = file.name.toLowerCase();

    if (nameLower.endsWith('.ris')) {
      currentFormat = 'ris';
    } else if (nameLower.endsWith('.bib') || nameLower.endsWith('.bibtex')) {
      currentFormat = 'bibtex';
    } else if (nameLower.endsWith('.xlsx') || nameLower.endsWith('.csv')) {
      currentFormat = 'sheet';
    } else {
      if (typeof showToast === 'function') {
        showToast('지원하지 않는 서지 형식', 'warning');
      }
      return;
    }

    openBiblioImportModal();
    setModalLoading(true);

    const reqSeq = ++dryRunSeq;
    if (dryRunController) {
      try { dryRunController.abort(); } catch (_) { }
    }
    dryRunController = typeof AbortController === 'function' ? new AbortController() : null;

    try {
      const formData = new FormData();
      formData.append('file', file);

      const endpoint = `/api/import/${currentFormat}/dry-run`;
      const res = await fetch(endpoint, {
        method: 'POST',
        body: formData,
        signal: dryRunController ? dryRunController.signal : undefined
      });
      if (reqSeq !== dryRunSeq) return;

      if (!res.ok) {
        const errJson = await res.json().catch(() => ({}));
        throw new Error(errJson.detail || `서지 분석 실패 (${res.status})`);
      }

      const diffResult = await res.json();
      if (reqSeq !== dryRunSeq) return;
      currentDiffData = diffResult;

      // D2 (2026-12-04): 이미 서재에 매칭된 기존 논문(update)만 기본 체크하고,
      // PDF가 없는 신규 항목(new)은 실수 유입 방지를 위해 기본 체크 해제 상태로 둔다.
      selectedIndices.clear();
      if (Array.isArray(diffResult.items)) {
        diffResult.items.forEach(it => {
          if (it.action === 'update') {
            selectedIndices.add(it.index);
          }
        });
      }

      const warnBanner = document.getElementById('biblioImportWarningBanner');
      if (warnBanner) {
        const warns = Array.isArray(diffResult.warnings) ? diffResult.warnings.filter(Boolean) : [];
        if (warns.length > 0) {
          warnBanner.innerHTML = warns.map(w => `<div>• ${escapeHtml(w)}</div>`).join('');
          warnBanner.style.display = 'block';
        } else {
          warnBanner.innerHTML = '';
          warnBanner.style.display = 'none';
        }
      }

      setModalLoading(false);
      updateSummaryUI();
      renderBiblioImportList();
      updateSelectionUI();

    } catch (err) {
      if ((err && err.name === 'AbortError') || reqSeq !== dryRunSeq) return;
      setModalLoading(false);
      if (typeof showToast === 'function') {
        showToast((err && err.message) ? err.message : '서지 데이터 분석 중 오류 발생', 'danger');
      }
      closeBiblioImportModal();
    }
  }

  function openBiblioImportModal() {
    const modal = document.getElementById('modalBiblioImport');
    if (modal) {
      modal.style.display = 'flex';
      modal.classList.add('active', 'is-open');
    }
    const fileDesc = document.getElementById('biblioImportFileDesc');
    if (fileDesc && currentFile) {
      fileDesc.textContent = `[${currentFile.name}] 서지 분석을 마쳤습니다. 변경사항을 검토한 뒤 선택한 항목만 반영합니다.`;
    }
    activeFilter = 'all';
    const seg = document.getElementById('biblioImportSegmentGroup');
    if (seg) {
      seg.querySelectorAll('.btn-segment').forEach(b => {
        b.classList.toggle('active', b.dataset.filter === 'all');
      });
    }
  }

  function closeBiblioImportModal() {
    dryRunSeq++;
    if (dryRunController) {
      try { dryRunController.abort(); } catch (_) { }
      dryRunController = null;
    }
    const modal = document.getElementById('modalBiblioImport');
    if (modal) {
      modal.style.display = 'none';
      modal.classList.remove('active', 'is-open');
    }
    currentFile = null;
    currentFormat = null;
    currentDiffData = null;
    selectedIndices.clear();
  }

  function setModalLoading(isLoading) {
    const loadingState = document.getElementById('biblioImportLoadingState');
    const list = document.getElementById('biblioImportList');
    if (loadingState) loadingState.style.display = isLoading ? 'flex' : 'none';
    if (list) list.style.display = isLoading ? 'none' : 'flex';
  }

  function updateSummaryUI() {
    if (!currentDiffData) return;
    const cAll = document.getElementById('biblioCountAll');
    const cNew = document.getElementById('biblioCountNew');
    const cUpdate = document.getElementById('biblioCountUpdate');
    const cError = document.getElementById('biblioCountError');

    const totalCount = currentDiffData.total_records ?? currentDiffData.total ?? (Array.isArray(currentDiffData.items) ? currentDiffData.items.length : 0);
    if (cAll) cAll.textContent = totalCount;
    if (cNew) cNew.textContent = currentDiffData.new_count || 0;
    if (cUpdate) cUpdate.textContent = currentDiffData.update_count || 0;
    if (cError) cError.textContent = currentDiffData.error_count || 0;
  }

  function updateSelectionUI() {
    const summaryText = document.getElementById('biblioImportSummaryText');
    const btnCommit = document.getElementById('btnApplyBiblioImportCommit');
    const chkSelectAll = document.getElementById('chkBiblioImportSelectAll');

    const count = selectedIndices.size;
    if (summaryText) {
      summaryText.textContent = `${count}개 항목 선택됨`;
    }
    if (btnCommit) {
      btnCommit.textContent = count > 0 ? `선택한 ${count}개 서지정보 반영` : '반영할 서지정보 선택';
      btnCommit.disabled = count === 0;
    }

    if (chkSelectAll && currentDiffData && currentDiffData.items) {
      const eligible = currentDiffData.items.filter(it => it.action === 'new' || it.action === 'update');
      if (eligible.length === 0) {
        chkSelectAll.checked = false;
        chkSelectAll.indeterminate = false;
      } else {
        const selectedCount = eligible.filter(it => selectedIndices.has(it.index)).length;
        chkSelectAll.checked = selectedCount === eligible.length;
        chkSelectAll.indeterminate = selectedCount > 0 && selectedCount < eligible.length;
      }
    }

    const btnToggleNew = document.getElementById('btnToggleBiblioNewItems');
    if (btnToggleNew && currentDiffData && Array.isArray(currentDiffData.items)) {
      const newItems = currentDiffData.items.filter(it => it.action === 'new');
      if (newItems.length > 0) {
        const allNewSelected = newItems.every(it => selectedIndices.has(it.index));
        btnToggleNew.style.display = '';
        btnToggleNew.textContent = allNewSelected
          ? `신규 ${newItems.length}건 해제`
          : `신규 ${newItems.length}건 선택`;
      } else {
        btnToggleNew.style.display = 'none';
      }
    }
  }

  function renderBiblioImportList() {
    const list = document.getElementById('biblioImportList');
    if (!list) return;

    if (!currentDiffData || !Array.isArray(currentDiffData.items) || currentDiffData.items.length === 0) {
      list.innerHTML = `
        <div class="biblio-import-empty-state">
          <i data-lucide="inbox" width="36" height="36"></i>
          <span>분석된 서지 데이터가 없습니다.</span>
        </div>
      `;
      if (window.lucide && typeof window.lucide.createIcons === 'function') {
        window.lucide.createIcons({ root: list });
      }
      return;
    }

    const filteredItems = currentDiffData.items.filter(it => {
      if (activeFilter === 'all') return true;
      return it.action === activeFilter;
    });

    if (filteredItems.length === 0) {
      list.innerHTML = `
        <div class="biblio-import-empty-state">
          <span>해당 분류(${activeFilter})에 해당하는 항목이 없습니다.</span>
        </div>
      `;
      return;
    }

    let html = '';
    filteredItems.forEach(item => {
      const rec = item.record || {};
      const isSelected = selectedIndices.has(item.index);
      const isError = item.action === 'error';
      const isUnchanged = item.action === 'unchanged';
      const canSelect = !isError && !isUnchanged;

      let badgeClass = 'badge-diff-unchanged';
      let badgeLabel = '변경 없음';
      if (item.action === 'new') {
        badgeClass = 'badge-diff-new';
        badgeLabel = '신규 추가';
      } else if (item.action === 'update') {
        badgeClass = 'badge-diff-update';
        badgeLabel = '서지 갱신';
      } else if (item.action === 'error') {
        badgeClass = 'badge-diff-error';
        badgeLabel = '오류';
      }

      let metaParts = [];
      if (rec.authors) metaParts.push(rec.authors);
      if (rec.year) metaParts.push(rec.year);
      if (rec.journal) metaParts.push(rec.journal);
      const metaSubtitle = metaParts.join(' · ');

      let matchReasonHtml = '';
      if (item.match_reason) {
        matchReasonHtml = `<span class="biblio-diff-match-info">${escapeHtml(item.match_reason)}</span>`;
      }

      let diffRowsHtml = '';
      if (item.action === 'update' && item.diff && typeof item.diff === 'object') {
        const diffEntries = Object.entries(item.diff);
        if (diffEntries.length > 0) {
          diffRowsHtml = '<div class="biblio-diff-table">';
          diffEntries.forEach(([field, chg]) => {
            const fName = FIELD_LABELS[field] || field;
            const oldV = chg.old ? escapeHtml(chg.old) : '(비어있음)';
            const newV = chg.new ? escapeHtml(chg.new) : '(비어있음)';
            diffRowsHtml += `
              <div class="biblio-diff-row">
                <span class="diff-field-name">${escapeHtml(fName)}</span>
                <span class="diff-val-old">${oldV}</span>
                <i data-lucide="arrow-right" width="12" height="12" class="diff-arrow"></i>
                <span class="diff-val-new">${newV}</span>
              </div>
            `;
          });
          diffRowsHtml += '</div>';
        }
      }

      let errorHtml = '';
      if (isError && item.error_message) {
        errorHtml = `<div class="biblio-error-box">${escapeHtml(item.error_message)}</div>`;
      }

      let pdfMissingTagHtml = '';
      if (item.action === 'new') {
        pdfMissingTagHtml = `<span class="biblio-pdf-missing-tag">PDF 미연결 서지 항목</span>`;
      }

      html += `
        <div class="biblio-diff-item ${isSelected ? '' : 'is-unselected'}" data-index="${item.index}">
          <label class="biblio-diff-check-wrap">
            <input type="checkbox" class="chk-biblio-diff-item" data-index="${item.index}" ${canSelect ? '' : 'disabled'} ${isSelected ? 'checked' : ''}>
          </label>
          <div class="biblio-diff-content">
            <div class="biblio-diff-header">
              <span class="biblio-action-badge ${badgeClass}">${badgeLabel}</span>
              ${pdfMissingTagHtml}
              <h4 class="biblio-diff-title">${escapeHtml(rec.title || item.paper_title || item.target_title || '(제목 없음)')}</h4>
              ${matchReasonHtml}
            </div>
            ${metaSubtitle ? `<span class="biblio-diff-meta">${escapeHtml(metaSubtitle)}</span>` : ''}
            ${diffRowsHtml}
            ${errorHtml}
          </div>
        </div>
      `;
    });

    list.innerHTML = html;

    // Bind item checkboxes
    list.querySelectorAll('.chk-biblio-diff-item').forEach(chk => {
      chk.addEventListener('change', (e) => {
        const idx = Number(e.target.dataset.index);
        const itemCard = e.target.closest('.biblio-diff-item');
        if (e.target.checked) {
          selectedIndices.add(idx);
          if (itemCard) itemCard.classList.remove('is-unselected');
        } else {
          selectedIndices.delete(idx);
          if (itemCard) itemCard.classList.add('is-unselected');
        }
        updateSelectionUI();
      });
    });

    if (window.lucide && typeof window.lucide.createIcons === 'function') {
      window.lucide.createIcons({ root: list });
    }
  }

  async function handleCommitImport() {
    if (!currentDiffData || !Array.isArray(currentDiffData.items)) return;
    if (selectedIndices.size === 0) {
      if (typeof showToast === 'function') {
        showToast('반영할 서지 항목 선택 필요', 'warning');
      }
      return;
    }

    const itemsToCommit = currentDiffData.items.filter(it => selectedIndices.has(it.index));
    const btnCommit = document.getElementById('btnApplyBiblioImportCommit');
    const originalText = btnCommit ? btnCommit.textContent : '';

    try {
      if (btnCommit) {
        btnCommit.disabled = true;
        btnCommit.textContent = '반영 중...';
      }

      const commitEndpoint = `/api/import/${currentFormat}/commit`;
      const res = await fetch(commitEndpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ items: itemsToCommit })
      });

      if (!res.ok) {
        const errJson = await res.json().catch(() => ({}));
        throw new Error(errJson.detail || `서지정보 반영 실패 (${res.status})`);
      }

      const result = await res.json();
      const updates = result.applied_updates || 0;
      const news = result.applied_news || 0;
      const totalApplied = updates + news;

      if (typeof showToast === 'function') {
        showToast(`서지 반영 완료 (${totalApplied}건)`, 'success');
      }

      closeBiblioImportModal();

      // Refresh paper list in main view
      if (typeof global.loadPapers === 'function') {
        global.loadPapers();
      }
      if (typeof global.loadCollections === 'function') {
        global.loadCollections();
      }

    } catch (err) {
      if (btnCommit) {
        btnCommit.disabled = false;
        btnCommit.textContent = originalText;
      }
      if (typeof showToast === 'function') {
        showToast((err && err.message) ? err.message : '서지정보 반영 중 오류 발생', 'danger');
      }
    }
  }

  // Export module globally
  global.initBiblioImportUI = initBiblioImportUI;
  global.handleBiblioFileSelected = handleFileSelected;
  global.closeBiblioImportModal = closeBiblioImportModal;

})(window);

