/**
 * Paperdana Citations & Filename Format Module (citations.js)
 * Handles custom citation formats, citation builder UI, and smart filename template rules.
 */

// Citation System Presets & Sample Data (Dual Samples)
const SAMPLE_PAPERS = [
  {
    sample_num: 1,
    title: "종이 서가에서 디지털 서재로",
    subtitle: "오늘날 연구자가 문헌을 정리하는 법",
    authors: "최다나",
    year: "2027",
    month: "1",
    journal: "페이퍼연구",
    volume: "",
    issue: "7",
    pages: "3-29",
    publisher: "페이퍼컴퍼니",
    is_starred: 0,
    is_favorite: 1,
    is_circle: 0,
    is_cross: 0,
    is_checked: 0
  },
  {
    sample_num: 2,
    title: "인문학 연구자의 주석과 메모 습관",
    subtitle: "종이 노트와 PDF 리더의 비교",
    authors: "김페퍼, 최다나",
    year: "2026",
    month: "10",
    journal: "페이퍼다나회보",
    volume: "10",
    issue: "4",
    pages: "101-128",
    publisher: "페이퍼컴퍼니",
    is_starred: 1,
    is_favorite: 0,
    is_circle: 0,
    is_cross: 0,
    is_checked: 1
  }
];


/* ==========================================================================
   Citation Format & Builder Functions
   ========================================================================== */

function renderCitationSettingsSection() {
  if (!dom.citationFormatsContainer) return;

  let currentActiveId = state.settings?.active_citation_format || 'preset_default';
  if (currentActiveId === 'preset_kci') currentActiveId = 'preset_default';
  const customFormats = state.settings?.custom_citation_formats || [];

  let html = '';

  // 1. Preset Formats
  Object.values(DEFAULT_CITATION_PRESETS).forEach(preset => {
    const isActive = preset.id === currentActiveId;
    const preview = renderCitationTemplate(preset.template, SAMPLE_PAPER_DATA);
    html += `
      <div class="citation-format-card ${isActive ? 'active' : ''}" data-format-id="${preset.id}">
        <input type="radio" name="activeCitationFormat" class="citation-format-radio" value="${preset.id}" ${isActive ? 'checked' : ''}>
        <div class="citation-format-info">
          <div class="citation-format-header-row">
            <span class="citation-format-name">${escapeHtml(preset.name)}</span>
            <span class="citation-format-badge preset">프리셋</span>
          </div>
          <div class="citation-format-preview-text">${escapeHtml(preview)}</div>
        </div>
      </div>
    `;
  });

  // 2. Custom Formats
  customFormats.forEach(custom => {
    const isActive = custom.id === currentActiveId;
    const safeCustomId = escapeHtml(custom.id);
    const preview = renderCitationTemplate(custom.template, SAMPLE_PAPER_DATA);
    html += `
      <div class="citation-format-card ${isActive ? 'active' : ''}" data-format-id="${safeCustomId}">
        <input type="radio" name="activeCitationFormat" class="citation-format-radio" value="${safeCustomId}" ${isActive ? 'checked' : ''}>
        <div class="citation-format-info">
          <div class="citation-format-header-row">
            <span class="citation-format-name">${escapeHtml(custom.name)}</span>
            <span class="citation-format-badge custom">커스텀</span>
          </div>
          <div class="citation-format-preview-text">${escapeHtml(preview)}</div>
        </div>
        <div class="citation-format-actions">
          <button type="button" class="btn-citation-edit" data-edit-id="${safeCustomId}" data-tooltip="형식 수정" aria-label="형식 수정">
            ${lucideIcon('pencil', `width="13" height="13"`)}

          </button>
          <button type="button" class="btn-citation-delete" data-delete-id="${safeCustomId}" data-tooltip="형식 삭제" aria-label="형식 삭제">
            ${lucideIcon('trash-2', `width="13" height="13"`)}

          </button>
        </div>
      </div>
    `;
  });

  dom.citationFormatsContainer.innerHTML = html;

  // Bind click on card to select
  dom.citationFormatsContainer.querySelectorAll('.citation-format-card').forEach(card => {
    card.addEventListener('click', (e) => {
      if (e.target.closest('.citation-format-actions')) return;
      const formatId = card.dataset.formatId;
      if (!formatId) return;

      if (!state.settings) state.settings = {};
      state.settings.active_citation_format = formatId;

      dom.citationFormatsContainer.querySelectorAll('.citation-format-card').forEach(c => {
        const match = c.dataset.formatId === formatId;
        c.classList.toggle('active', match);
        const radio = c.querySelector('.citation-format-radio');
        if (radio) radio.checked = match;
      });
      triggerAutoSaveSettings(0);
    });
  });

  // Bind edit buttons
  dom.citationFormatsContainer.querySelectorAll('.btn-citation-edit').forEach(btn => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      const id = btn.dataset.editId;
      openCustomCitationModal(id);
    });
  });

  // Bind delete buttons
  dom.citationFormatsContainer.querySelectorAll('.btn-citation-delete').forEach(btn => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      const id = btn.dataset.deleteId;
      deleteCustomCitationFormat(id);
    });
  });
}

function openCustomCitationModal(formatId = null) {
  if (!dom.customCitationModal) return;
  // v0.10.12: 정보 창에서 저장하지 않은 변경이 있으면, 입력칸을 덮어쓰기 전에 먼저 확인
  if (window.SettingsSidePanel && !window.SettingsSidePanel.beforeOpen(() => openCustomCitationModal(formatId))) return;

  if (formatId) {
    const customList = state.settings?.custom_citation_formats || [];
    const found = customList.find(c => c.id === formatId);
    if (!found) {
      showToast('해당 인용 형식을 찾을 수 없음', 'error');
      return;
    }
    if (dom.citationModalTitle) dom.citationModalTitle.textContent = '커스텀 인용 형식 수정';
    if (dom.inputCitationId) dom.inputCitationId.value = found.id;
    if (dom.inputCitationName) dom.inputCitationName.value = found.name;
    if (dom.inputCitationTemplate) dom.inputCitationTemplate.value = found.template;
    if (dom.btnDeleteCitationFormat) {
      dom.btnDeleteCitationFormat.style.display = 'inline-flex';
      dom.btnDeleteCitationFormat.dataset.id = found.id;
    }
  } else {
    if (dom.citationModalTitle) dom.citationModalTitle.textContent = '새 커스텀 인용 형식 만들기';
    if (dom.inputCitationId) dom.inputCitationId.value = '';
    if (dom.inputCitationName) dom.inputCitationName.value = '';
    if (dom.inputCitationTemplate) dom.inputCitationTemplate.value = '{저자}, {연도} 「{제목}」 『{학술지}』 {권호_단축}, {발행처}';
    if (dom.btnDeleteCitationFormat) {
      dom.btnDeleteCitationFormat.style.display = 'none';
      dom.btnDeleteCitationFormat.dataset.id = '';
    }
  }

  updateCitationLivePreview();
  dom.customCitationModal.classList.add('active');
  dom.customCitationModal.style.display = 'flex';
  if (dom.inputCitationName) dom.inputCitationName.focus();
  // A1 (v0.10.11): 설정 화면이면 모달 대신 정보 창에 연다
  if (window.SettingsSidePanel) window.SettingsSidePanel.adopt(dom.customCitationModal, closeCustomCitationModal, '인용 형식');
}

function closeCustomCitationModal() {
  if (window.SettingsSidePanel) window.SettingsSidePanel.release(dom.customCitationModal);
  if (dom.customCitationModal) {
    dom.customCitationModal.classList.remove('active');
    dom.customCitationModal.style.display = 'none';
  }
}

function updateCitationLivePreview() {
  const tmpl = dom.inputCitationTemplate ? dom.inputCitationTemplate.value : '';
  if (!tmpl.trim()) {
    if (dom.citationLivePreview1) dom.citationLivePreview1.textContent = '형식을 입력하면 여기에 보입니다';
    if (dom.citationLivePreview2) dom.citationLivePreview2.textContent = '형식을 입력하면 여기에 보입니다';
    return;
  }
  const rendered1 = renderCitationTemplate(tmpl, SAMPLE_PAPERS[0]);
  const rendered2 = renderCitationTemplate(tmpl, SAMPLE_PAPERS[1]);

  if (dom.citationLivePreview1) {
    dom.citationLivePreview1.textContent = rendered1 || '(표시할 서지 내용이 없습니다)';
  }
  if (dom.citationLivePreview2) {
    dom.citationLivePreview2.textContent = rendered2 || '(표시할 서지 내용이 없습니다)';
  }
}

function insertTokenAtCursor(token) {
  if (!dom.inputCitationTemplate) return;
  const el = dom.inputCitationTemplate;
  const start = el.selectionStart || 0;
  const end = el.selectionEnd || 0;
  const val = el.value;
  el.value = val.substring(0, start) + token + val.substring(end);
  const newPos = start + token.length;
  el.selectionStart = newPos;
  el.selectionEnd = newPos;
  el.focus();
  updateCitationLivePreview();
}

function saveCustomCitationFormat() {
  const name = dom.inputCitationName ? dom.inputCitationName.value.trim() : '';
  const template = dom.inputCitationTemplate ? dom.inputCitationTemplate.value.trim() : '';
  const id = dom.inputCitationId ? dom.inputCitationId.value.trim() : '';

  if (!name) {
    showToast('인용 형식 이름을 입력', 'warning');
    if (dom.inputCitationName) dom.inputCitationName.focus();
    return;
  }
  if (!template) {
    showToast('인용 서식 템플릿을 입력', 'warning');
    if (dom.inputCitationTemplate) dom.inputCitationTemplate.focus();
    return;
  }

  if (!state.settings) state.settings = {};
  if (!Array.isArray(state.settings.custom_citation_formats)) {
    state.settings.custom_citation_formats = [];
  }

  let targetId = id;
  if (targetId) {
    // Update existing
    const idx = state.settings.custom_citation_formats.findIndex(c => c.id === targetId);
    if (idx !== -1) {
      state.settings.custom_citation_formats[idx] = { id: targetId, name, template };
    } else {
      state.settings.custom_citation_formats.push({ id: targetId, name, template });
    }
  } else {
    // Create new
    targetId = 'custom_' + Date.now();
    state.settings.custom_citation_formats.push({ id: targetId, name, template });
  }

  // Set as active format
  state.settings.active_citation_format = targetId;

  closeCustomCitationModal();
  renderCitationSettingsSection();
  savePartialSettings({
    custom_citation_formats: state.settings.custom_citation_formats,
    active_citation_format: targetId
  });
  showToast(`'${name}' 인용 형식 저장 완료`, 'success');
}

async function deleteCustomCitationFormat(formatId) {
  if (!formatId) return;
  const customList = state.settings?.custom_citation_formats || [];
  const target = customList.find(c => c.id === formatId);
  const targetName = target ? target.name : '해당';

  const ok = await confirmAsync({
    title: '인용 형식 삭제',
    subtitle: targetName,
    body: `'${escapeHtml(targetName)}' 인용 형식을 삭제하시겠습니까?`,
    confirmText: '삭제',
    confirmClass: 'btn-danger'
  });
  if (!ok) return;

  state.settings.custom_citation_formats = customList.filter(c => c.id !== formatId);
  if (state.settings.active_citation_format === formatId) {
    state.settings.active_citation_format = 'preset_default';
  }

  closeCustomCitationModal();
  renderCitationSettingsSection();
  savePartialSettings({
    custom_citation_formats: state.settings.custom_citation_formats,
    active_citation_format: state.settings.active_citation_format
  });
  showToast(`'${targetName}' 인용 형식 삭제 완료`, 'info');
}

function exportCitationFormats() {
  const customFormats = state.settings?.custom_citation_formats || [];
  if (customFormats.length === 0) {
    showToast('내보낼 커스텀 인용 형식 없음', 'info');
    return;
  }

  PaperdanaCore.downloadApiFile('/api/export/formats/citation', {
    fallbackFilename: 'paperdana_citation_formats.json',
    triggerEl: document.getElementById('btnExportCitationFormats'),
  });
}

function importCitationFormats(file) {
  if (!file) return;
  const reader = new FileReader();
  reader.onload = (e) => {
    try {
      const data = JSON.parse(e.target.result);
      let importedList = [];
      if (Array.isArray(data)) {
        importedList = data;
      } else if (data && Array.isArray(data.formats)) {
        importedList = data.formats;
      } else {
        throw new Error('유효한 인용 형식 목록이 포함되어 있지 않습니다.');
      }

      if (!state.settings) state.settings = {};
      if (!Array.isArray(state.settings.custom_citation_formats)) {
        state.settings.custom_citation_formats = [];
      }

      let addedCount = 0;
      importedList.forEach(item => {
        if (!item.name || !item.template) return;
        const newId = 'custom_' + Date.now() + '_' + Math.random().toString(36).substring(2, 6);
        state.settings.custom_citation_formats.push({
          id: newId,
          name: item.name,
          template: item.template
        });
        addedCount++;
      });

      if (addedCount > 0) {
        renderCitationSettingsSection();
        savePartialSettings({ custom_citation_formats: state.settings.custom_citation_formats });
        showToast(`인용 형식 가져오기 완료 (${addedCount}개)`, 'success');
      } else {
        showToast('가져올 수 있는 유효한 인용 형식 없음', 'warning');
      }
    } catch (err) {
      showToast('파일 가져오기 오류: ' + err.message, 'error');
    }
  };
  reader.readAsText(file);
}

function initCitationEvents() {
  // New modal button
  if (dom.btnOpenNewCitationModal) {
    dom.btnOpenNewCitationModal.addEventListener('click', () => openCustomCitationModal(null));
  }

  // Close buttons
  if (dom.btnCloseCitationModal) {
    dom.btnCloseCitationModal.addEventListener('click', closeCustomCitationModal);
  }
  if (dom.btnCancelCitationModal) {
    dom.btnCancelCitationModal.addEventListener('click', closeCustomCitationModal);
  }

  // Save button
  if (dom.btnSaveCitationFormat) {
    dom.btnSaveCitationFormat.addEventListener('click', saveCustomCitationFormat);
  }

  // Modal delete button
  if (dom.btnDeleteCitationFormat) {
    dom.btnDeleteCitationFormat.addEventListener('click', () => {
      const id = dom.btnDeleteCitationFormat.dataset.id;
      if (id) deleteCustomCitationFormat(id);
    });
  }

  // Template input live preview
  if (dom.inputCitationTemplate) {
    dom.inputCitationTemplate.addEventListener('input', updateCitationLivePreview);
    dom.inputCitationTemplate.addEventListener('keyup', updateCitationLivePreview);
  }

  // Token pills bar
  if (dom.citationTokenPills) {
    dom.citationTokenPills.addEventListener('click', (e) => {
      const btn = e.target.closest('.btn-token-pill');
      if (!btn) return;
      const token = btn.dataset.token;
      if (token) insertTokenAtCursor(token);
    });
  }

  // Export / Import
  if (dom.btnExportCitationFormats) {
    dom.btnExportCitationFormats.addEventListener('click', exportCitationFormats);
  }
  if (dom.btnImportCitationFormats && dom.citationImportFileInput) {
    dom.btnImportCitationFormats.addEventListener('click', () => {
      dom.citationImportFileInput.value = '';
      dom.citationImportFileInput.click();
    });
    dom.citationImportFileInput.addEventListener('change', (e) => {
      if (e.target.files && e.target.files[0]) {
        importCitationFormats(e.target.files[0]);
      }
    });
  }
}

/* ==========================================================================
   Filename Format & Builder Functions
   ========================================================================== */

function renderFilenameSettingsSection() {
  if (!dom.filenameFormatsContainer) return;

  const currentActiveId = state.settings?.active_filename_format || 'preset_default';
  const customFormats = state.settings?.custom_filename_formats || [];

  let html = '';

  // 1. Preset Formats
  Object.values(DEFAULT_FILENAME_PRESETS).forEach(preset => {
    const isActive = preset.id === currentActiveId;
    const preview = renderFilenameTemplate(preset.template, SAMPLE_PAPER_DATA);
    html += `
      <div class="citation-format-card ${isActive ? 'active' : ''}" data-format-id="${preset.id}">
        <input type="radio" name="activeFilenameFormat" class="citation-format-radio" value="${preset.id}" ${isActive ? 'checked' : ''}>
        <div class="citation-format-info">
          <div class="citation-format-header-row">
            <span class="citation-format-name">${escapeHtml(preset.name)}</span>
            <span class="citation-format-badge preset">프리셋</span>
          </div>
          <div class="citation-format-preview-text">${escapeHtml(preview)}</div>
        </div>
      </div>
    `;
  });

  // 2. Custom Formats
  customFormats.forEach(custom => {
    const isActive = custom.id === currentActiveId;
    const safeCustomId = escapeHtml(custom.id);
    const preview = renderFilenameTemplate(custom.template, SAMPLE_PAPER_DATA);
    html += `
      <div class="citation-format-card ${isActive ? 'active' : ''}" data-format-id="${safeCustomId}">
        <input type="radio" name="activeFilenameFormat" class="citation-format-radio" value="${safeCustomId}" ${isActive ? 'checked' : ''}>
        <div class="citation-format-info">
          <div class="citation-format-header-row">
            <span class="citation-format-name">${escapeHtml(custom.name)}</span>
            <span class="citation-format-badge custom">커스텀</span>
          </div>
          <div class="citation-format-preview-text">${escapeHtml(preview)}</div>
        </div>
        <div class="citation-format-actions">
          <button type="button" class="btn-citation-edit" data-edit-id="${safeCustomId}" data-tooltip="형식 수정" aria-label="형식 수정">
            ${lucideIcon('pencil', `width="13" height="13"`)}

          </button>
          <button type="button" class="btn-citation-delete" data-delete-id="${safeCustomId}" data-tooltip="형식 삭제" aria-label="형식 삭제">
            ${lucideIcon('trash-2', `width="13" height="13"`)}

          </button>
        </div>
      </div>
    `;
  });

  dom.filenameFormatsContainer.innerHTML = html;

  // Bind click on card to select
  dom.filenameFormatsContainer.querySelectorAll('.citation-format-card').forEach(card => {
    card.addEventListener('click', (e) => {
      if (e.target.closest('.citation-format-actions')) return;
      const formatId = card.dataset.formatId;
      if (!formatId) return;

      if (!state.settings) state.settings = {};
      state.settings.active_filename_format = formatId;

      dom.filenameFormatsContainer.querySelectorAll('.citation-format-card').forEach(c => {
        const match = c.dataset.formatId === formatId;
        c.classList.toggle('active', match);
        const radio = c.querySelector('.citation-format-radio');
        if (radio) radio.checked = match;
      });
      triggerAutoSaveSettings(0);
    });
  });

  // Bind edit buttons
  dom.filenameFormatsContainer.querySelectorAll('.btn-citation-edit').forEach(btn => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      const id = btn.dataset.editId;
      openCustomFilenameModal(id);
    });
  });

  // Bind delete buttons
  dom.filenameFormatsContainer.querySelectorAll('.btn-citation-delete').forEach(btn => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      const id = btn.dataset.deleteId;
      deleteCustomFilenameFormat(id);
    });
  });
}

function openCustomFilenameModal(formatId = null) {
  if (!dom.customFilenameModal) return;
  // v0.10.12: 정보 창에서 저장하지 않은 변경이 있으면, 입력칸을 덮어쓰기 전에 먼저 확인
  if (window.SettingsSidePanel && !window.SettingsSidePanel.beforeOpen(() => openCustomFilenameModal(formatId))) return;

  if (formatId) {
    const customList = state.settings?.custom_filename_formats || [];
    const found = customList.find(c => c.id === formatId);
    if (!found) {
      showToast('해당 파일 이름 형식을 찾을 수 없음', 'error');
      return;
    }
    if (dom.filenameModalTitle) dom.filenameModalTitle.textContent = '커스텀 파일 이름 형식 수정';
    if (dom.inputFilenameId) dom.inputFilenameId.value = found.id;
    if (dom.inputFilenameName) dom.inputFilenameName.value = found.name;
    if (dom.inputFilenameTemplate) dom.inputFilenameTemplate.value = found.template;
    if (dom.btnDeleteFilenameFormat) {
      dom.btnDeleteFilenameFormat.style.display = 'inline-flex';
      dom.btnDeleteFilenameFormat.dataset.id = found.id;
    }
  } else {
    if (dom.filenameModalTitle) dom.filenameModalTitle.textContent = '새 커스텀 파일 이름 형식 만들기';
    if (dom.inputFilenameId) dom.inputFilenameId.value = '';
    if (dom.inputFilenameName) dom.inputFilenameName.value = '';
    if (dom.inputFilenameTemplate) dom.inputFilenameTemplate.value = '{저자} ({연도}) - {제목}';
    if (dom.btnDeleteFilenameFormat) {
      dom.btnDeleteFilenameFormat.style.display = 'none';
      dom.btnDeleteFilenameFormat.dataset.id = '';
    }
  }

  updateFilenameLivePreview();
  dom.customFilenameModal.classList.add('active');
  dom.customFilenameModal.style.display = 'flex';
  if (dom.inputFilenameName) dom.inputFilenameName.focus();
  // A1 (v0.10.11): 설정 화면이면 모달 대신 정보 창에 연다
  if (window.SettingsSidePanel) window.SettingsSidePanel.adopt(dom.customFilenameModal, closeCustomFilenameModal, '파일 이름 형식');
}

function closeCustomFilenameModal() {
  if (window.SettingsSidePanel) window.SettingsSidePanel.release(dom.customFilenameModal);
  if (dom.customFilenameModal) {
    dom.customFilenameModal.classList.remove('active');
    dom.customFilenameModal.style.display = 'none';
  }
}

function updateFilenameLivePreview() {
  const tmpl = dom.inputFilenameTemplate ? dom.inputFilenameTemplate.value : '';
  if (!tmpl.trim()) {
    if (dom.filenameLivePreview1) dom.filenameLivePreview1.textContent = '형식을 입력하면 여기에 보입니다';
    if (dom.filenameLivePreview2) dom.filenameLivePreview2.textContent = '형식을 입력하면 여기에 보입니다';
    return;
  }
  const rendered1 = renderFilenameTemplate(tmpl, SAMPLE_PAPERS[0]);
  const rendered2 = renderFilenameTemplate(tmpl, SAMPLE_PAPERS[1]);

  if (dom.filenameLivePreview1) {
    dom.filenameLivePreview1.textContent = rendered1;
  }
  if (dom.filenameLivePreview2) {
    dom.filenameLivePreview2.textContent = rendered2;
  }
}

function insertFilenameTokenAtCursor(token) {
  if (!dom.inputFilenameTemplate) return;
  const el = dom.inputFilenameTemplate;
  const start = el.selectionStart || 0;
  const end = el.selectionEnd || 0;
  const val = el.value;
  el.value = val.substring(0, start) + token + val.substring(end);
  const newPos = start + token.length;
  el.selectionStart = newPos;
  el.selectionEnd = newPos;
  el.focus();
  updateFilenameLivePreview();
}

function saveCustomFilenameFormat() {
  const name = dom.inputFilenameName ? dom.inputFilenameName.value.trim() : '';
  const template = dom.inputFilenameTemplate ? dom.inputFilenameTemplate.value.trim() : '';
  const id = dom.inputFilenameId ? dom.inputFilenameId.value.trim() : '';

  if (!name) {
    showToast('파일 이름 형식 이름을 입력', 'warning');
    if (dom.inputFilenameName) dom.inputFilenameName.focus();
    return;
  }
  if (!template) {
    showToast('파일 이름 서식 템플릿을 입력', 'warning');
    if (dom.inputFilenameTemplate) dom.inputFilenameTemplate.focus();
    return;
  }

  if (!state.settings) state.settings = {};
  if (!Array.isArray(state.settings.custom_filename_formats)) {
    state.settings.custom_filename_formats = [];
  }
  const list = state.settings.custom_filename_formats;

  let targetId = id;
  if (id) {
    const idx = list.findIndex(c => c.id === id);
    if (idx !== -1) {
      list[idx].name = name;
      list[idx].template = template;
    } else {
      list.push({ id, name, template });
    }
  } else {
    targetId = 'custom_fn_' + Date.now();
    list.push({ id: targetId, name, template });
  }

  state.settings.active_filename_format = targetId;
  closeCustomFilenameModal();
  renderFilenameSettingsSection();
  savePartialSettings({ custom_filename_formats: list, active_filename_format: targetId });
  showToast('파일 이름 형식 저장 완료', 'success');
}

async function deleteCustomFilenameFormat(formatId) {
  const ok = await confirmAsync({
    title: '파일 이름 형식 삭제',
    body: '이 커스텀 파일 이름 형식을 삭제하시겠습니까?',
    confirmText: '삭제',
    confirmClass: 'btn-danger'
  });
  if (!ok) return;
  if (!state.settings || !Array.isArray(state.settings.custom_filename_formats)) return;

  state.settings.custom_filename_formats = state.settings.custom_filename_formats.filter(c => c.id !== formatId);
  if (state.settings.active_filename_format === formatId) {
    state.settings.active_filename_format = 'preset_default';
  }

  closeCustomFilenameModal();
  renderFilenameSettingsSection();
  savePartialSettings({
    custom_filename_formats: state.settings.custom_filename_formats,
    active_filename_format: state.settings.active_filename_format
  });
  showToast('파일 이름 형식 삭제 완료', 'info');
}

function exportFilenameFormats() {
  const customFormats = state.settings?.custom_filename_formats || [];
  if (customFormats.length === 0) {
    showToast('내보낼 커스텀 파일 이름 형식 없음', 'warning');
    return;
  }

  PaperdanaCore.downloadApiFile('/api/export/formats/filename', {
    fallbackFilename: 'paperdana_filename_formats.json',
    triggerEl: document.getElementById('btnExportFilenameFormats'),
  });
}

function importFilenameFormats(file) {
  if (!file) return;
  const reader = new FileReader();
  reader.onload = (e) => {
    try {
      const data = JSON.parse(e.target.result);
      let importedList = [];
      if (Array.isArray(data)) {
        importedList = data;
      } else if (data && Array.isArray(data.formats)) {
        importedList = data.formats;
      } else {
        throw new Error('유효한 파일 이름 형식 목록이 포함되어 있지 않습니다.');
      }

      if (!state.settings) state.settings = {};
      if (!Array.isArray(state.settings.custom_filename_formats)) {
        state.settings.custom_filename_formats = [];
      }

      let addedCount = 0;
      importedList.forEach(item => {
        if (!item.name || !item.template) return;
        const newId = 'custom_fn_' + Date.now() + '_' + Math.random().toString(36).substring(2, 6);
        state.settings.custom_filename_formats.push({
          id: newId,
          name: item.name,
          template: item.template
        });
        addedCount++;
      });

      if (addedCount > 0) {
        renderFilenameSettingsSection();
        savePartialSettings({ custom_filename_formats: state.settings.custom_filename_formats });
        showToast(`파일 이름 형식 가져오기 완료 (${addedCount}개)`, 'success');
      } else {
        showToast('가져올 수 있는 유효한 파일 이름 형식 없음', 'warning');
      }
    } catch (err) {
      showToast('파일 가져오기 오류: ' + err.message, 'error');
    }
  };
  reader.readAsText(file);
}

function initFilenameEvents() {
  if (dom.btnOpenNewFilenameModal) {
    dom.btnOpenNewFilenameModal.addEventListener('click', () => openCustomFilenameModal(null));
  }
  const btnApplyAll = dom.btnApplyAllPdfRename || document.getElementById('btnApplyAllPdfRename');
  if (btnApplyAll) {
    btnApplyAll.addEventListener('click', () => {
      const allPapers = state.papers || [];
      if (allPapers.length === 0) {
        showToast('서재에 등록된 논문 없음', 'info');
        return;
      }
      state._isAllPapersBulkRename = true;
      state.selectedPaperIds = new Set(allPapers.map(p => p.id));
      if (typeof openBulkRenameModal === 'function') {
        openBulkRenameModal();
      }
    });
  }
  if (dom.btnCloseFilenameModal) {
    dom.btnCloseFilenameModal.addEventListener('click', closeCustomFilenameModal);
  }
  if (dom.btnCancelFilenameModal) {
    dom.btnCancelFilenameModal.addEventListener('click', closeCustomFilenameModal);
  }
  if (dom.btnSaveFilenameFormat) {
    dom.btnSaveFilenameFormat.addEventListener('click', saveCustomFilenameFormat);
  }
  if (dom.btnDeleteFilenameFormat) {
    dom.btnDeleteFilenameFormat.addEventListener('click', () => {
      const id = dom.btnDeleteFilenameFormat.dataset.id;
      if (id) deleteCustomFilenameFormat(id);
    });
  }
  if (dom.inputFilenameTemplate) {
    dom.inputFilenameTemplate.addEventListener('input', updateFilenameLivePreview);
    dom.inputFilenameTemplate.addEventListener('keyup', updateFilenameLivePreview);
  }
  if (dom.filenameTokenPills) {
    dom.filenameTokenPills.addEventListener('click', (e) => {
      const btn = e.target.closest('.btn-token-pill');
      if (!btn) return;
      const token = btn.dataset.token;
      if (token) insertFilenameTokenAtCursor(token);
    });
  }
  if (dom.btnExportFilenameFormats) {
    dom.btnExportFilenameFormats.addEventListener('click', exportFilenameFormats);
  }
  if (dom.btnImportFilenameFormats && dom.filenameImportFileInput) {
    dom.btnImportFilenameFormats.addEventListener('click', () => {
      dom.filenameImportFileInput.value = '';
      dom.filenameImportFileInput.click();
    });
    dom.filenameImportFileInput.addEventListener('change', (e) => {
      if (e.target.files && e.target.files[0]) {
        importFilenameFormats(e.target.files[0]);
      }
    });
  }
}
