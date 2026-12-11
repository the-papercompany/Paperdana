/**
 * Paperdana Collection Detail View Module (collection_detail.js) — A3
 * Dedicated 2-column editorial detail page for a collection (#collectionDetailView),
 * replacing #collectionNotesModal:
 * - Breadcrumb navigation & full-width head zone with quick actions
 * - Collection Markdown notes (auto-save, deep-links, reader sync, format export)
 * - Collection attachments (drag-drop upload, OS/browser open, downloadApiFile, delete)
 * - Compact papers summary list (direct/subcollections scope, sort, jump to detail/reader)
 * - Right sticky column: subcollections, metadata summary, safe delete
 */

(function (global) {
  'use strict';

  let activeColId = null;
  let detailReqSeq = 0;
  let lastAttCount = 0;
  let editingWebLinkId = null;
  let editingWebLinkTitle = '';
  let notesMode = 'preview';
  let notesDebounceTimer = null;
  let papersScope = 'sub'; // 'direct' | 'sub'
  let papersSort = 'year_desc';
  let papersOffset = 0;
  let papersHasMore = false;
  let papersLoadingMore = false;
  let uiBound = false;

  const PAPERS_INITIAL_LIMIT = 10;
  const PAPERS_MORE_STEP = 20;

  const MARKER_META = [
    { key: 'is_starred', icon: 'star', cls: 'marker-svg-star' },
    { key: 'is_favorite', icon: 'heart', cls: 'marker-svg-heart' },
    { key: 'is_circle', icon: 'circle', cls: 'marker-svg-circle' },
    { key: 'is_cross', icon: 'x', cls: 'marker-svg-cross' },
    { key: 'is_checked', icon: 'check', cls: 'marker-svg-check' },
  ];

  function $(id) {
    return document.getElementById(id);
  }

  function esc(str) {
    if (typeof global.escapeHtml === 'function') return global.escapeHtml(str);
    return String(str == null ? '' : str).replace(/[&<>"']/g, ch => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
    }[ch]));
  }

  function iconHtml(name, size = 16) {
    if (typeof global.renderCollectionIconHtml === 'function') {
      return global.renderCollectionIconHtml(name, size);
    }
    if (typeof global.lucideIcon === 'function') {
      return global.lucideIcon(name || 'folder-open', `width="${size}" height="${size}"`);
    }
    return '';
  }

  function findCollectionById(colId) {
    const cid = Number(colId);
    if (!Number.isFinite(cid) || cid <= 0) return null;
    const list = (global.state && Array.isArray(global.state.collections)) ? global.state.collections : [];
    return list.find(c => Number(c.id) === cid) || null;
  }

  function getAncestorChain(col) {
    const chain = [];
    const visited = new Set();
    let cur = col;
    while (cur && !visited.has(cur.id)) {
      visited.add(cur.id);
      chain.unshift(cur);
      cur = cur.parent_id ? findCollectionById(cur.parent_id) : null;
    }
    return chain;
  }

  function getDirectChildren(colId) {
    const cid = Number(colId);
    const list = (global.state && Array.isArray(global.state.collections)) ? global.state.collections : [];
    return list.filter(c => Number(c.parent_id) === cid);
  }

  function formatDateSafe(val) {
    if (!val) return '-';
    if (typeof global.formatDateTimeString === 'function') {
      return global.formatDateTimeString(val) || '-';
    }
    return String(val).replace('T', ' ').slice(0, 16);
  }

  function getActiveCollectionDetailNotesText() {
    const ta = $('colDetailNotesInput');
    return ta ? ta.value : '';
  }

  function updateColDetailExportButtons(notesText) {
    const hasText = Boolean(String(notesText || '').trim());
    const trigger = $('btnExportColDetailNotesTrigger');
    const strip = $('colDetailNotesSatelliteStrip');
    if (trigger) trigger.disabled = !hasText;
    if (strip) {
      strip.querySelectorAll('[data-col-export-format]').forEach((btn) => {
        btn.disabled = !hasText;
      });
    }
  }

  function renderNotesPreview() {
    const ta = $('colDetailNotesInput');
    const preview = $('colDetailNotesRendered');
    if (!preview) return;
    const text = ta ? ta.value : '';
    if (!text.trim()) {
      preview.innerHTML = '<p class="notes-empty-hint">더블클릭하여 메모 작성 (실시간 자동 저장 · 마크다운 지원)</p>';
      return;
    }
    if (typeof global.renderNotesMarkdownToHtml === 'function') {
      preview.innerHTML = global.renderNotesMarkdownToHtml(text);
    } else {
      preview.textContent = text;
    }
    if (typeof global.renderLucideIcons === 'function') {
      global.renderLucideIcons(preview);
    }
  }

  function hasCap(cap) {
    return !(global.PaperdanaCore && typeof global.PaperdanaCore.hasCapability === 'function')
      || global.PaperdanaCore.hasCapability(cap);
  }

  function setNotesMode(mode) {
    const requestedEdit = (mode === 'edit') && hasCap('edit_notes');
    notesMode = requestedEdit ? 'edit' : 'preview';
    const isPreview = notesMode === 'preview';
    const btnEdit = $('btnColDetailNotesModeEdit');
    const btnPreview = $('btnColDetailNotesModePreview');
    const wrap = $('colDetailNotesEditorWrap');
    const ta = $('colDetailNotesInput');
    const preview = $('colDetailNotesRendered');

    if (btnEdit) btnEdit.classList.toggle('active', !isPreview);
    if (btnPreview) btnPreview.classList.toggle('active', isPreview);

    if (isPreview) {
      if (wrap) wrap.style.display = 'none';
      if (preview) {
        preview.style.display = 'block';
        renderNotesPreview();
      }
    } else {
      if (preview) preview.style.display = 'none';
      if (wrap) wrap.style.display = 'flex';
      if (ta) {
        if (typeof global.attachMarkdownToolbar === 'function') {
          const tbHost = $('colDetailNotesToolbarHost');
          if (tbHost) global.attachMarkdownToolbar(ta, tbHost);
        }
        ta.focus();
      }
    }
  }

  async function saveCollectionDetailNotesImmediate() {
    if (!hasCap('edit_notes')) return 'skipped';
    if (!activeColId) return;
    const cid = activeColId;
    const ta = $('colDetailNotesInput');
    const newNotes = ta ? ta.value : '';
    const statusEl = $('colDetailNotesSavedStatus');
    const setStatus = (mode, text) => {
      if (typeof global.setNotesSavedStatus === 'function') global.setNotesSavedStatus(statusEl, mode, text);
    };

    setStatus('saving', '저장 중...');

    try {
      const res = await fetch(`/api/collections/${cid}/notes`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ notes: newNotes }),
      });
      if (!res.ok) throw new Error('Collection notes save failed');

      if (typeof global.readerColNotesCache === 'object' && global.readerColNotesCache) {
        global.readerColNotesCache[cid] = newNotes;
      }
      const col = findCollectionById(cid);
      if (col) col.notes = newNotes;

      // Sync with PDF reader collection notes pane if viewing the same collection
      if (typeof global.readerNotesActiveTab !== 'undefined'
        && global.readerNotesActiveTab === 'collection'
        && Number(global.readerActiveColId) === cid
        && global.dom && global.dom.readerNotesTextarea) {
        global.dom.readerNotesTextarea.value = newNotes;
        if (typeof global.renderReaderNotesPreview === 'function') {
          global.renderReaderNotesPreview();
        }
      }

      updateColDetailExportButtons(newNotes);
      setStatus('saved', '저장됨');
    } catch (err) {
      console.error('[CollectionDetail Notes Save Error]', err);
      setStatus('error', '저장 실패');
    }
  }

  async function flushCollectionDetailNotes() {
    if (notesDebounceTimer) {
      clearTimeout(notesDebounceTimer);
      notesDebounceTimer = null;
      await saveCollectionDetailNotesImmediate();
    }
  }

  function renderHeaderAndMeta(col, attCount = null) {
    if (!col) return;
    const chain = getAncestorChain(col);
    const children = getDirectChildren(col.id);
    const depth = (col.depth !== undefined && col.depth !== null)
      ? Number(col.depth)
      : Math.max(0, chain.length - 1);

    // Top bar icon & breadcrumb
    const crumbIcon = $('colDetailBreadcrumbIcon');
    if (crumbIcon) crumbIcon.innerHTML = iconHtml(col.icon, 16);

    const crumbEl = $('colDetailBreadcrumb');
    if (crumbEl) {
      const sep = `<span class="crumb-sep">${typeof global.lucideIcon === 'function' ? global.lucideIcon('chevron-right', 'width="14" height="14"') : '›'}</span>`;
      const parts = [
        `<button type="button" class="col-detail-crumb-link" data-crumb-shelf="all">전체 글</button>`
      ];
      chain.slice(0, -1).forEach((anc) => {
        parts.push(sep);
        parts.push(`<button type="button" class="col-detail-crumb-link" data-crumb-col-detail="${anc.id}">${esc(anc.name)}</button>`);
      });
      parts.push(sep);
      parts.push(`<span class="crumb-title">${esc(col.name)}</span>`);
      crumbEl.innerHTML = parts.join('');
    }

    // Head zone
    const headIcon = $('colDetailHeadIcon');
    if (headIcon) headIcon.innerHTML = iconHtml(col.icon, 22);
    const titleEl = $('colDetailTitle');
    if (titleEl) titleEl.textContent = col.name || '컬렉션';

    const descEl = $('colDetailDescription');
    if (descEl) {
      const desc = String(col.description || '').trim();
      descEl.textContent = desc;
      descEl.style.display = desc ? 'block' : 'none';
    }

    if (attCount !== null) {
      lastAttCount = Number(attCount) || 0;
    }
    const directCount = Number(col.direct_count || 0);
    const totalCount = Number(col.total_count || directCount);
    const attVal = lastAttCount;

    const statsItems = [`<span class="col-stat-primary">직속 ${directCount}편</span>`];
    if (children.length > 0 || totalCount !== directCount) {
      statsItems.push(`<span class="col-stat-item">하위 포함 ${totalCount}편</span>`);
    }
    if (children.length > 0) {
      statsItems.push(`<span class="col-stat-item">하위 컬렉션 ${children.length}개</span>`);
    }
    statsItems.push(`<span class="col-stat-item">연결 문서 ${attVal}건</span>`);

    const statsEl = $('colDetailStatsLine');
    if (statsEl) statsEl.innerHTML = statsItems.join('<span class="biblio-sep">•</span>');

    // Right sidebar metadata card (4 core rows) + DB <details> card
    const parentEl = $('colDetailMetaParent');
    if (parentEl) {
      parentEl.textContent = chain.length > 1
        ? chain.slice(0, -1).map(c => c.name).join(' › ')
        : '-';
    }
    const directEl = $('colDetailMetaDirectCount');
    if (directEl) directEl.textContent = `${directCount}편`;
    const totalEl = $('colDetailMetaTotalCount');
    if (totalEl) totalEl.textContent = `${totalCount}편`;
    const attMetaEl = $('colDetailMetaAttCount');
    if (attMetaEl) attMetaEl.textContent = `${attVal}건`;
    const dbIdEl = $('colDetailDbId');
    if (dbIdEl) dbIdEl.textContent = `#${col.id}`;
    const createdEl = $('colDetailMetaCreated');
    if (createdEl) createdEl.textContent = formatDateSafe(col.created_at);
    const updatedEl = $('colDetailMetaUpdated');
    if (updatedEl) updatedEl.textContent = formatDateSafe(col.updated_at);

    // Subcollections card (hide entire card on leaf 3rd-level collections with 0 children)
    const subcolsCard = $('colDetailSubcolsCard');
    if (subcolsCard) {
      subcolsCard.style.display = (depth >= 2 && children.length === 0) ? 'none' : '';
    }
    const btnAddSub = $('btnColDetailAddSub');
    if (btnAddSub) {
      btnAddSub.disabled = depth >= 2;
      btnAddSub.style.display = depth >= 2 ? 'none' : '';
    }
    renderSubcollectionsList(children);

    // Scope segment visibility (hide when no children)
    const scopeSeg = $('colDetailPapersScopeSegment');
    if (scopeSeg) {
      scopeSeg.style.display = children.length > 0 ? '' : 'none';
      scopeSeg.querySelectorAll('[data-col-scope]').forEach((b) => {
        b.classList.toggle('active', b.getAttribute('data-col-scope') === papersScope);
      });
    }
  }

  function renderSubcollectionsList(children) {
    const listEl = $('colDetailSubcolsList');
    const emptyEl = $('colDetailSubcolsEmpty');
    if (!listEl) return;
    listEl.innerHTML = '';

    if (!children || children.length === 0) {
      if (emptyEl) emptyEl.style.display = 'block';
      return;
    }
    if (emptyEl) emptyEl.style.display = 'none';

    const incSub = global.state?.settings?.include_subcollections !== false;
    children.forEach((child) => {
      const cnt = incSub ? Number(child.total_count || 0) : Number(child.direct_count || 0);
      const row = document.createElement('div');
      row.className = 'col-detail-subcol-item';
      row.innerHTML = `
        <button type="button" class="col-detail-subcol-main" data-open-subcol-detail="${child.id}">
          ${iconHtml(child.icon, 15)}
          <span class="col-detail-subcol-name">${esc(child.name)}</span>
        </button>
        <div class="col-detail-subcol-right">
          <span class="col-detail-subcol-count">${cnt}</span>
          <button type="button" class="col-detail-subcol-shelf-btn" data-open-subcol-shelf="${child.id}" aria-label="${esc(child.name)} 서가에서 보기">
            ${typeof global.lucideIcon === 'function' ? global.lucideIcon('square-library', 'width="13" height="13"') : ''}
          </button>
        </div>
      `;
      row.querySelector('[data-open-subcol-detail]')?.addEventListener('click', (e) => {
        if ((e.ctrlKey || e.metaKey) && global.WorkspaceTabs && typeof global.WorkspaceTabs.openNewTab === 'function') {
          global.WorkspaceTabs.openNewTab({ view: 'collection', collectionDetail: { collectionId: child.id } });
          return;
        }
        openCollectionDetailView(child.id);
      });
      row.querySelector('[data-open-subcol-shelf]')?.addEventListener('click', (e) => {
        e.stopPropagation();
        if (typeof global.selectCollection === 'function') {
          global.selectCollection(child.id);
        }
      });
      listEl.appendChild(row);
    });
  }

  function getColWebLinkDetails(url) {
    if (typeof global.getWebLinkDetails === 'function') {
      return global.getWebLinkDetails(url);
    }
    const clean = String(url || '').trim();
    if (!clean) return { badge: 'LINK', label: '연결된 웹 링크', url: '' };
    if (clean.includes('docs.google.com')) return { badge: 'DOCS', label: 'Google Docs 문서', url: clean };
    if (clean.includes('notion.so') || clean.includes('notion.site')) return { badge: 'NOTION', label: 'Notion 페이지', url: clean };
    if (clean.includes('github.com')) return { badge: 'GITHUB', label: 'GitHub 저장소', url: clean };
    if (clean.includes('overleaf.com')) return { badge: 'TEX', label: 'Overleaf 문서', url: clean };
    return { badge: 'LINK', label: '연결된 웹 링크', url: clean };
  }

  function closeColWebLinkDrawer() {
    editingWebLinkId = null;
    editingWebLinkTitle = '';
    const drawer = $('colDetailWebLinkDrawer');
    const urlInput = $('colDetailWebLinkUrlInput');
    const saveBtn = $('btnColDetailSaveWebLink');
    if (drawer) drawer.style.display = 'none';
    if (urlInput) urlInput.value = '';
    if (saveBtn) saveBtn.textContent = '연결';
  }

  function openColWebLinkDrawer(editLink = null) {
    const drawer = $('colDetailWebLinkDrawer');
    const urlInput = $('colDetailWebLinkUrlInput');
    const saveBtn = $('btnColDetailSaveWebLink');
    const dropzone = $('colDetailAttachmentsDropzone');
    if (!drawer) return;
    if (dropzone) dropzone.style.display = 'none';

    if (editLink) {
      editingWebLinkId = Number(editLink.id);
      editingWebLinkTitle = editLink.title || '';
      if (urlInput) urlInput.value = editLink.url || '';
      if (saveBtn) saveBtn.textContent = '수정';
    } else {
      editingWebLinkId = null;
      editingWebLinkTitle = '';
      if (urlInput) urlInput.value = '';
      if (saveBtn) saveBtn.textContent = '연결';
    }
    drawer.style.display = 'flex';
    if (urlInput) {
      urlInput.focus();
      urlInput.select();
    }
    drawer.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  }

  async function saveCollectionWebLinkFromDrawer() {
    if (!activeColId) return;
    const cid = activeColId;
    const urlInput = $('colDetailWebLinkUrlInput');
    let url = urlInput ? urlInput.value.trim() : '';
    if (!url) {
      if (typeof global.showToast === 'function') global.showToast('웹 링크 URL 입력 필요', 'warning');
      return;
    }
    if (!/^https?:\/\//i.test(url)) {
      url = 'https://' + url;
    }
    const isEdit = Boolean(editingWebLinkId);
    const endpoint = isEdit
      ? `/api/collections/${cid}/web-links/${editingWebLinkId}`
      : `/api/collections/${cid}/web-links`;
    const method = isEdit ? 'PUT' : 'POST';
    const body = isEdit
      ? { url, title: editingWebLinkTitle || '' }
      : { url };

    try {
      const res = await fetch(endpoint, {
        method,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      if (!res.ok) {
        const errData = await res.json().catch(() => null);
        throw new Error(errData?.detail || '저장 실패');
      }
      closeColWebLinkDrawer();
      if (typeof global.showToast === 'function') {
        global.showToast(isEdit ? '웹 링크 수정 완료' : '웹 링크 연결 완료', 'success');
      }
      await refreshCollectionDetailAttachments(cid, detailReqSeq);
    } catch (err) {
      console.error('[saveCollectionWebLinkFromDrawer error]', err);
      if (typeof global.showToast === 'function') {
        global.showToast(isEdit ? '웹 링크 수정 실패' : '웹 링크 연결 실패', 'error');
      }
    }
  }

  async function refreshCollectionDetailAttachments(colId = activeColId, reqSeq = detailReqSeq) {
    const cid = Number(colId);
    if (!cid) return;
    const listEl = $('colDetailAttachmentsList');

    try {
      const [attRes, linkRes] = await Promise.all([
        fetch(`/api/collections/${cid}/attachments`),
        fetch(`/api/collections/${cid}/web-links`),
      ]);
      if (activeColId !== cid || reqSeq !== detailReqSeq) return;
      if (!attRes.ok) throw new Error('Failed to load collection attachments');
      const attData = await attRes.json();
      const linkData = linkRes.ok ? await linkRes.json() : { links: [] };
      if (activeColId !== cid || reqSeq !== detailReqSeq) return;
      const attachments = attData.attachments || [];
      const webLinks = linkData.links || [];
      const totalResources = attachments.length + webLinks.length;

      const col = findCollectionById(cid);
      if (col) renderHeaderAndMeta(col, totalResources);

      if (!listEl) return;
      listEl.innerHTML = '';

      if (totalResources === 0) {
        listEl.style.display = 'none';
        return;
      }
      listEl.style.display = 'flex';

      attachments.forEach((att) => {
        const card = document.createElement('div');
        card.className = 'attachment-card';
        card.setAttribute('data-att-id', att.id);

        const ext = (att.file_ext || att.file_extension || '').toLowerCase().replace(/^\./, '');
        const safeExt = String(ext || '').replace(/[^a-z0-9]/gi, '').toLowerCase();
        const displayName = att.original_name || att.original_filename || att.filename || '문서';
        const sizeStr = (typeof global.formatFileSize === 'function')
          ? global.formatFileSize(att.file_size)
          : (typeof global.formatStorageBytes === 'function')
            ? global.formatStorageBytes(att.file_size)
            : `${Math.round((att.file_size || 0) / 1024)} KB`;
        const dateStr = formatDateSafe(att.updated_at || att.created_at);

        card.innerHTML = `
          <div class="attachment-info-col">
            <span class="attachment-ext-badge ext-${safeExt}">${safeExt ? safeExt.toUpperCase() : 'DOC'}</span>
            <div class="attachment-text-wrap">
              <span class="attachment-filename">${esc(displayName)}</span>
              <span class="attachment-meta">${esc(sizeStr)}${dateStr && dateStr !== '-' ? ' • ' + esc(dateStr) + ' 등록' : ''}</span>
            </div>
          </div>
          <div class="attachment-actions">
            <button type="button" class="btn-attachment-action btn-attachment-open" aria-label="열기">
              ${typeof global.lucideIcon === 'function' ? global.lucideIcon('external-link', 'width="14" height="14"') : ''}
            </button>
            <button type="button" class="btn-attachment-action btn-attachment-download" aria-label="다운로드">
              ${typeof global.lucideIcon === 'function' ? global.lucideIcon('download', 'width="14" height="14"') : ''}
            </button>
            <button type="button" class="btn-attachment-action btn-attachment-delete btn-danger" aria-label="삭제">
              ${typeof global.lucideIcon === 'function' ? global.lucideIcon('trash-2', 'width="14" height="14"') : ''}
            </button>
          </div>
        `;

        card.querySelector('.btn-attachment-open')?.addEventListener('click', async (e) => {
          e.stopPropagation();
          if (!e.altKey && global.Addons && typeof global.Addons.openAttachmentInViewer === 'function') {
            const opened = global.Addons.openAttachmentInViewer({
              kind: 'collection',
              id: Number(att.id),
              collectionId: Number(cid),
              name: displayName || att.filename || '',
              ext: att.file_ext || '',
              ownerTitle: (col && col.name) ? col.name : '',
            });
            if (opened) return;
          }
          const rawViewUrl = `/api/collections/${cid}/attachments/${att.id}/view`;
          const viewUrl = (global.PaperdanaCore && typeof global.PaperdanaCore.withLibParam === 'function')
            ? global.PaperdanaCore.withLibParam(rawViewUrl)
            : rawViewUrl;
          const isLocalHost = ['localhost', '127.0.0.1', '::1'].includes(window.location.hostname);
          if (!isLocalHost) {
            window.open(viewUrl, '_blank');
            return;
          }
          try {
            const resOpen = await fetch(`/api/collections/${cid}/attachments/${att.id}/open-system`, { method: 'POST' });
            if (!resOpen.ok) {
              window.open(viewUrl, '_blank');
            }
          } catch (_) {
            window.open(viewUrl, '_blank');
          }
        });

        card.querySelector('.btn-attachment-download')?.addEventListener('click', async (e) => {
          e.stopPropagation();
          const dlUrl = `/api/collections/${cid}/attachments/${att.id}/download`;
          if (global.PaperdanaCore && typeof global.PaperdanaCore.downloadApiFile === 'function') {
            await global.PaperdanaCore.downloadApiFile(dlUrl, { fallbackFilename: displayName });
          } else {
            window.location.assign(dlUrl);
          }
        });

        card.querySelector('.btn-attachment-delete')?.addEventListener('click', async (e) => {
          e.stopPropagation();
          if (!hasCap('permanent_delete')) return;
          const ok = await global.confirmAsync({
            title: '연결 문서 삭제',
            body: `'${esc(displayName)}' 문서를 삭제할까요?<br><small>디스크의 연결 파일도 함께 삭제됩니다.</small>`,
            confirmText: '삭제',
            confirmClass: 'btn-danger',
          });
          if (!ok) return;
          try {
            const delRes = await fetch(`/api/collections/${cid}/attachments/${att.id}`, { method: 'DELETE' });
            if (delRes.ok) {
              if (typeof global.showToast === 'function') global.showToast('문서 삭제 완료', 'info');
              await refreshCollectionDetailAttachments(cid, detailReqSeq);
            } else if (typeof global.showToast === 'function') {
              global.showToast('삭제 실패', 'error');
            }
          } catch (_) {
            if (typeof global.showToast === 'function') global.showToast('삭제 중 오류 발생', 'error');
          }
        });

        listEl.appendChild(card);
      });

      webLinks.forEach((link) => {
        const rawUrl = String(link.url || '').trim();
        if (!rawUrl) return;
        const details = getColWebLinkDetails(rawUrl);
        const titleText = link.title && link.title !== '외부 웹 링크' ? link.title : details.label;
        const safeHref = (typeof global.safeExternalHref === 'function')
          ? global.safeExternalHref(rawUrl)
          : (/^https?:\/\//i.test(rawUrl) ? esc(rawUrl) : '#');
        const card = document.createElement('div');
        card.className = 'weblink-card';
        card.setAttribute('data-col-link-id', String(link.id));

        card.innerHTML = `
          <div class="weblink-info-col">
            <span class="weblink-ext-badge badge-${esc(details.badge.toLowerCase())}">${esc(details.badge)}</span>
            <div class="weblink-text-wrap">
              <a href="${safeHref}" target="_blank" rel="noopener noreferrer" class="weblink-title-link">${esc(titleText)}</a>
              <span class="weblink-url-sub">${esc(rawUrl)}</span>
            </div>
          </div>
          <div class="weblink-actions">
            <a href="${safeHref}" target="_blank" rel="noopener noreferrer" class="btn-attachment-action btn-attachment-open" aria-label="새 탭에서 열기">
              ${typeof global.lucideIcon === 'function' ? global.lucideIcon('external-link', 'width="14" height="14"') : ''}
            </a>
            <button type="button" class="btn-attachment-action btn-attachment-replace" aria-label="수정">
              ${typeof global.lucideIcon === 'function' ? global.lucideIcon('square-pen', 'width="14" height="14"') : ''}
            </button>
            <button type="button" class="btn-attachment-action btn-attachment-delete btn-danger" aria-label="삭제">
              ${typeof global.lucideIcon === 'function' ? global.lucideIcon('trash-2', 'width="14" height="14"') : ''}
            </button>
          </div>
        `;

        card.querySelector('.btn-attachment-replace')?.addEventListener('click', (e) => {
          e.stopPropagation();
          if (!hasCap('edit_biblio')) return;
          openColWebLinkDrawer({ id: link.id, url: rawUrl, title: link.title || '' });
        });

        card.querySelector('.btn-attachment-delete')?.addEventListener('click', async (e) => {
          e.stopPropagation();
          if (!hasCap('permanent_delete')) return;
          const ok = await global.confirmAsync({
            title: '웹 링크 삭제',
            body: `'${esc(titleText)}' 웹 링크 연결을 해제할까요?`,
            confirmText: '삭제',
            confirmClass: 'btn-danger',
          });
          if (!ok) return;
          try {
            const delRes = await fetch(`/api/collections/${cid}/web-links/${link.id}`, { method: 'DELETE' });
            if (delRes.ok) {
              if (typeof global.showToast === 'function') global.showToast('웹 링크 삭제 완료', 'info');
              await refreshCollectionDetailAttachments(cid, detailReqSeq);
            } else if (typeof global.showToast === 'function') {
              global.showToast('웹 링크 삭제 실패', 'error');
            }
          } catch (_) {
            if (typeof global.showToast === 'function') global.showToast('삭제 중 오류 발생', 'error');
          }
        });

        listEl.appendChild(card);
      });

      if (typeof global.renderLucideIcons === 'function') {
        global.renderLucideIcons(listEl);
      }
    } catch (err) {
      console.error('[refreshCollectionDetailAttachments error]', err);
    }
  }

  async function uploadCollectionDetailFiles(files) {
    if (!activeColId || !files || files.length === 0) return;
    const cid = activeColId;
    let okCount = 0;

    for (let i = 0; i < files.length; i++) {
      const file = files[i];
      const formData = new FormData();
      formData.append('file', file);
      try {
        const res = await fetch(`/api/collections/${cid}/attachments`, {
          method: 'POST',
          body: formData,
        });
        if (res.ok) {
          okCount++;
        } else if (typeof global.showToast === 'function') {
          global.showToast(`'${file.name}' 업로드 실패`, 'error');
        }
      } catch (_) {
        if (typeof global.showToast === 'function') {
          global.showToast(`'${file.name}' 업로드 오류`, 'error');
        }
      }
    }

    if (okCount > 0) {
      const dropzoneEl = $('colDetailAttachmentsDropzone');
      if (dropzoneEl) dropzoneEl.style.display = 'none';
      if (typeof global.showToast === 'function') {
        global.showToast('문서 등록 완료', 'success');
      }
    }
    await refreshCollectionDetailAttachments(cid, detailReqSeq);
  }

  function paperBadgeIcon(type, fallbackLucide) {
    if (typeof global.getMarkerSvg === 'function') {
      return global.getMarkerSvg(type);
    }
    if (typeof global.lucideIcon === 'function') {
      return global.lucideIcon(fallbackLucide, `class="marker-svg marker-svg-${type}"`);
    }
    return '';
  }

  function createCollectionPaperRowElement(p) {
    const row = document.createElement('div');
    row.className = 'col-detail-paper-row';
    if (p.is_missing) row.classList.add('is-missing');
    if (p.is_hidden) row.classList.add('is-hidden');
    row.setAttribute('data-paper-id', String(p.id));

    const titleStr = p.title || p.filename || '제목 없음';
    const authorStr = (p.authors && String(p.authors).trim()) ? String(p.authors).trim() : '';
    const yearStr = (typeof global.formatBiblioYear === 'function')
      ? String(global.formatBiblioYear(p.year, p.month) || '').trim()
      : (p.year ? String(p.year).trim() : '');
    const venueStr = (typeof global.formatCardVenue === 'function')
      ? String(global.formatCardVenue(p) || '').trim()
      : (global.PaperdanaCore && typeof global.PaperdanaCore.formatCardVenue === 'function')
        ? String(global.PaperdanaCore.formatCardVenue(p) || '').trim()
        : String(p.journal || p.publisher || '').trim();

    const metaChunks = [];
    if (authorStr) {
      metaChunks.push(`<span class="col-detail-paper-authors">${esc(authorStr)}</span>`);
    }
    if (yearStr) {
      metaChunks.push(`<span class="col-detail-paper-year">${esc(yearStr)}</span>`);
    }
    if (venueStr) {
      metaChunks.push(`<span class="col-detail-paper-journal">${esc(venueStr)}</span>`);
    }
    const metaHtml = metaChunks.join('<span class="col-detail-paper-sep">•</span>');

    const isRecent = (typeof global.isPaperRecent === 'function') ? Boolean(global.isPaperRecent(p)) : false;
    const statusBadgesHtml = [
      isRecent ? `<span class="badge-recent-indicator" data-tooltip="최근 추가된 논문">${paperBadgeIcon('flame', 'flame')}</span>` : '',
      p.is_missing ? `<span class="badge-missing-indicator" data-tooltip="원본 파일 누락">${paperBadgeIcon('missing', 'triangle-alert')}</span>` : '',
      p.is_hidden ? `<span class="badge-hidden-indicator" data-tooltip="숨김 처리된 논문">${paperBadgeIcon('hidden', 'eye-off')}</span>` : '',
      p.is_deleted ? `<span class="badge-deleted-indicator" data-tooltip="휴지통">${paperBadgeIcon('delete', 'trash-2')}</span>` : '',
    ].join('');

    const markersHtml = MARKER_META
      .filter(m => p[m.key])
      .map(m => (typeof global.lucideIcon === 'function'
        ? global.lucideIcon(m.icon, `width="13" height="13" class="${m.cls}"`)
        : ''))
      .join('');

    const hasNotes = Boolean(p.has_notes || (p.notes && String(p.notes).trim().length > 0));
    const hasWebLinks = Boolean(p.link_url || p.google_doc_url || (Array.isArray(p.web_links) && p.web_links.length > 0));
    const hasLinkedFiles = Boolean(p.has_attachment || p.attachment || p.has_attachments || p.has_linked_files || hasWebLinks);
    const linkedFileName = p.attachment_name || (p.attachment && p.attachment.original_name) || (hasWebLinks ? '연결 웹 링크 등록됨' : '');
    const notesText = String(p.notes_snippet || p.notes || '').trim();
    const notesPreview = notesText.slice(0, 80) + (notesText.length > 80 ? '...' : '');
    const notesTooltip = notesPreview ? `메모: ${esc(notesPreview)}` : '간단 메모 있음';

    const notesChip = hasNotes
      ? `<span class="sys-chip chip-notes" data-tooltip="${notesTooltip}">${paperBadgeIcon('memo', 'notepad-text')}</span>`
      : '';
    const filesChip = hasLinkedFiles
      ? `<span class="sys-chip chip-files" data-tooltip="첨부: ${esc(linkedFileName || '별도 문서 연결됨')}">${paperBadgeIcon('attachment', 'paperclip')}</span>`
      : '';
    const slot = '<span class="sys-chip sys-chip-slot" aria-hidden="true"></span>';
    const indicatorsHtml = (notesChip || filesChip)
      ? `<div class="col-detail-paper-indicators">${notesChip || slot}${filesChip || slot}</div>`
      : '';

    const hasPdf = !p.is_missing && Boolean(p.filename || p.file_path);
    const readBtnHtml = hasPdf
      ? `<button type="button" class="col-detail-paper-read-btn" data-read-paper="${p.id}" aria-label="바로 읽기">${typeof global.lucideIcon === 'function' ? global.lucideIcon('book-open-text', 'width="14" height="14"') : ''}</button>`
      : '';

    row.innerHTML = `
      <div class="col-detail-paper-main">
        <div class="col-detail-paper-top">
          ${statusBadgesHtml ? `<div class="col-detail-paper-status">${statusBadgesHtml}</div>` : ''}
          <span class="col-detail-paper-title">${esc(titleStr)}</span>
          ${markersHtml ? `<div class="col-detail-paper-markers">${markersHtml}</div>` : ''}
        </div>
        ${(metaHtml || indicatorsHtml) ? `
          <div class="col-detail-paper-bottom">
            <div class="col-detail-paper-meta">${metaHtml}</div>
            ${indicatorsHtml}
          </div>
        ` : ''}
      </div>
      ${readBtnHtml}
    `;

    row.addEventListener('click', (e) => {
      if (e.target.closest('[data-read-paper]')) return;
      if ((e.ctrlKey || e.metaKey) && global.WorkspaceTabs && typeof global.WorkspaceTabs.openNewTab === 'function') {
        global.WorkspaceTabs.openNewTab({ view: 'detail', detail: { paperId: p.id } });
        return;
      }
      if (typeof global.openDetailModal === 'function') {
        global.openDetailModal(p.id);
      }
    });

    row.addEventListener('auxclick', (e) => {
      if (e.button !== 1) return;
      e.preventDefault();
      if (global.WorkspaceTabs && typeof global.WorkspaceTabs.openNewTab === 'function') {
        global.WorkspaceTabs.openNewTab({ view: 'detail', detail: { paperId: p.id } });
      }
    });

    row.querySelector('[data-read-paper]')?.addEventListener('click', (e) => {
      e.stopPropagation();
      if (typeof global.openReaderModal === 'function') {
        global.openReaderModal(p);
      }
    });

    return row;
  }

  function updatePapersFooter(cid, incSub) {
    const footerEl = $('colDetailPapersFooter');
    const moreBtn = $('btnColDetailPapersMore');
    const moreLabel = $('colDetailPapersMoreLabel');
    if (!footerEl) return;

    if (!papersHasMore) {
      footerEl.style.display = 'none';
      return;
    }

    const col = findCollectionById(cid);
    const knownTotal = col
      ? Number(incSub ? (col.total_count ?? col.direct_count ?? 0) : (col.direct_count ?? 0))
      : 0;
    const remaining = knownTotal > papersOffset ? (knownTotal - papersOffset) : 0;

    if (moreBtn) {
      moreBtn.disabled = papersLoadingMore;
    }
    if (moreLabel) {
      if (papersLoadingMore) {
        moreLabel.textContent = '불러오는 중...';
      } else if (remaining > 0 && remaining < PAPERS_MORE_STEP) {
        moreLabel.textContent = `${remaining}편 더 보기`;
      } else {
        moreLabel.textContent = `${PAPERS_MORE_STEP}편 더 보기`;
      }
    }
    footerEl.style.display = 'flex';
  }

  async function fetchCollectionPapersBatch(cid, reqSeq, append = false) {
    const listEl = $('colDetailPapersList');
    const emptyEl = $('colDetailPapersEmpty');
    if (!listEl) return;

    const children = getDirectChildren(cid);
    const incSub = children.length > 0 ? (papersScope === 'sub') : false;
    const batchSize = append ? PAPERS_MORE_STEP : PAPERS_INITIAL_LIMIT;
    const reqOffset = append ? papersOffset : 0;
    const hiddenMode = global.state?.settings?.hidden_papers_mode || (global.state?.settings?.show_hidden_papers ? 'show' : 'off');
    const params = new URLSearchParams({
      collection_id: String(cid),
      include_subcollections: incSub ? 'true' : 'false',
      sort: papersSort || 'year_desc',
      summary: 'true',
      limit: String(batchSize + 1),
      offset: String(reqOffset),
    });
    if (hiddenMode === 'only') params.set('only_hidden', 'true');
    else if (hiddenMode === 'show') params.set('include_hidden', 'true');

    if (append) {
      papersLoadingMore = true;
      updatePapersFooter(cid, incSub);
    }

    try {
      const res = await fetch(`/api/papers?${params.toString()}`);
      if (activeColId !== cid || reqSeq !== detailReqSeq) return;
      if (!res.ok) throw new Error('Failed to load collection papers');
      const data = await res.json();
      if (activeColId !== cid || reqSeq !== detailReqSeq) return;
      const rawPapers = Array.isArray(data) ? data : (data.papers || []);
      const hasMore = rawPapers.length > batchSize;
      const batch = hasMore ? rawPapers.slice(0, batchSize) : rawPapers;

      if (!append) {
        listEl.innerHTML = '';
        papersOffset = 0;
      }

      if (!append && batch.length === 0) {
        papersHasMore = false;
        if (emptyEl) emptyEl.style.display = 'block';
        updatePapersFooter(cid, incSub);
        return;
      }
      if (emptyEl) emptyEl.style.display = 'none';

      const frag = document.createDocumentFragment();
      batch.forEach((p) => {
        frag.appendChild(createCollectionPaperRowElement(p));
      });
      listEl.appendChild(frag);
      papersOffset += batch.length;
      papersHasMore = hasMore;

      if (typeof global.renderLucideIcons === 'function') {
        global.renderLucideIcons(listEl);
      }
    } catch (err) {
      console.error('[refreshCollectionDetailPapers error]', err);
    } finally {
      if (activeColId === cid && reqSeq === detailReqSeq) {
        papersLoadingMore = false;
        updatePapersFooter(cid, incSub);
      }
    }
  }

  async function refreshCollectionDetailPapers(colId = activeColId, reqSeq = detailReqSeq) {
    const cid = Number(colId);
    if (!cid) return;
    papersOffset = 0;
    papersHasMore = false;
    papersLoadingMore = false;
    await fetchCollectionPapersBatch(cid, reqSeq, false);
  }

  async function loadCollectionDetailData(colId, reqSeq) {
    const cid = Number(colId);
    const ta = $('colDetailNotesInput');
    const statusEl = $('colDetailNotesSavedStatus');
    const setStatus = (mode, text) => {
      if (typeof global.setNotesSavedStatus === 'function') global.setNotesSavedStatus(statusEl, mode, text);
    };

    setStatus('saving', '불러오는 중...');

    const notesPromise = (async () => {
      try {
        const res = await fetch(`/api/collections/${cid}/notes`);
        if (activeColId !== cid || reqSeq !== detailReqSeq) return;
        if (res.ok) {
          const data = await res.json();
          if (activeColId !== cid || reqSeq !== detailReqSeq) return;
          const notes = data.notes || '';
          if (ta) ta.value = notes;
          if (typeof global.readerColNotesCache === 'object' && global.readerColNotesCache) {
            global.readerColNotesCache[cid] = notes;
          }
          const col = findCollectionById(cid);
          if (col) col.notes = notes;
          if (notesMode === 'preview') renderNotesPreview();
          updateColDetailExportButtons(notes);
          setStatus('idle');
        }
      } catch (err) {
        console.warn('[loadCollectionDetailData notes err]', err);
        setStatus('error', '불러오기 실패');
      }
    })();

    await Promise.all([
      notesPromise,
      refreshCollectionDetailAttachments(cid, reqSeq),
      refreshCollectionDetailPapers(cid, reqSeq),
    ]);
  }

  function bindCollectionDetailUI() {
    if (uiBound) return;
    uiBound = true;

    // Back button
    $('btnBackFromColDetail')?.addEventListener('click', () => {
      closeCollectionDetailView();
    });

    // Breadcrumb clicks (delegated)
    $('colDetailBreadcrumb')?.addEventListener('click', (e) => {
      const shelfBtn = e.target.closest('[data-crumb-shelf]');
      if (shelfBtn) {
        if (typeof global.selectCollection === 'function') global.selectCollection(null);
        return;
      }
      const colBtn = e.target.closest('[data-crumb-col-detail]');
      if (colBtn) {
        const cid = Number(colBtn.getAttribute('data-crumb-col-detail'));
        if (cid > 0) openCollectionDetailView(cid);
      }
    });

    // Bottom Floating Action Bar & subcollection actions
    $('btnColDetailOpenShelf')?.addEventListener('click', () => {
      if (activeColId && typeof global.selectCollection === 'function') {
        global.selectCollection(activeColId);
      }
    });
    $('btnColDetailEdit')?.addEventListener('click', () => {
      const col = findCollectionById(activeColId);
      if (col && typeof global.openCollectionEditModal === 'function') {
        global.openCollectionEditModal(col);
      }
    });
    $('btnColDetailDownloadPackage')?.addEventListener('click', () => {
      const col = findCollectionById(activeColId);
      if (col && typeof global.handleDownloadCollection === 'function') {
        global.handleDownloadCollection(col, 'package');
      }
    });
    $('btnColDetailDownloadPdf')?.addEventListener('click', () => {
      const col = findCollectionById(activeColId);
      if (col && typeof global.handleDownloadCollection === 'function') {
        global.handleDownloadCollection(col, 'pdf');
      }
    });
    $('btnColDetailAddSub')?.addEventListener('click', () => {
      if (!hasCap('edit_biblio')) return;
      const col = findCollectionById(activeColId);
      if (!col) return;
      const depth = col.depth !== undefined ? Number(col.depth) : Math.max(0, getAncestorChain(col).length - 1);
      if (depth >= 2) {
        if (typeof global.showToast === 'function') global.showToast('컬렉션 최대 3단계(대/중/소) 제한', 'warning');
        return;
      }
      if (typeof global.openCollectionModal === 'function') {
        global.openCollectionModal(col.id);
      }
    });
    $('btnColDetailDelete')?.addEventListener('click', () => {
      const col = findCollectionById(activeColId);
      if (col && typeof global.promptDeleteCollection === 'function') {
        global.promptDeleteCollection(col);
      }
    });

    // Notes mode toggle
    $('btnColDetailNotesModeEdit')?.addEventListener('click', () => setNotesMode('edit'));
    $('btnColDetailNotesModePreview')?.addEventListener('click', () => setNotesMode('preview'));

    // Notes preview click / dblclick (Matched 1:1 to #paperDetailView)
    const notesRenderedEl = $('colDetailNotesRendered');
    if (notesRenderedEl) {
      notesRenderedEl.addEventListener('click', async (e) => {
        if (e.target.closest('.notes-empty-hint')) {
          setNotesMode('edit');
          return;
        }
        if (typeof global.handleNotesDeepLinkClick === 'function') {
          await global.handleNotesDeepLinkClick(e, null);
        }
      });
      notesRenderedEl.addEventListener('dblclick', (e) => {
        if (e.target.closest('a, button, input, select, .pdf-deep-link')) return;
        e.preventDefault();
        setNotesMode('edit');
      });
    }

    // Notes textarea auto-save & shortcuts
    const ta = $('colDetailNotesInput');
    if (ta) {
      ta.addEventListener('input', () => {
        const statusEl = $('colDetailNotesSavedStatus');
        if (typeof global.setNotesSavedStatus === 'function') {
          global.setNotesSavedStatus(statusEl, 'saving', '저장 중...');
        }
        if (notesDebounceTimer) clearTimeout(notesDebounceTimer);
        notesDebounceTimer = setTimeout(async () => {
          notesDebounceTimer = null;
          await saveCollectionDetailNotesImmediate();
        }, 800);
        updateColDetailExportButtons(ta.value);
      });

      ta.addEventListener('keydown', async (e) => {
        const isCmdOrCtrl = e.ctrlKey || e.metaKey;
        const isV = e.key === 'v' || e.key === 'V' || e.code === 'KeyV';
        if (isCmdOrCtrl && e.shiftKey && isV) {
          e.preventDefault();
          if (typeof global.insertCurrentPageCitationTag === 'function') {
            global.insertCurrentPageCitationTag(ta);
          }
          return;
        }
        if (isCmdOrCtrl && (e.key === 's' || e.key === 'S' || e.key === 'Enter')) {
          e.preventDefault();
          if (notesDebounceTimer) {
            clearTimeout(notesDebounceTimer);
            notesDebounceTimer = null;
          }
          await saveCollectionDetailNotesImmediate();
          setNotesMode('preview');
        } else if (isCmdOrCtrl && (e.key === 'e' || e.key === 'E')) {
          e.preventDefault();
          setNotesMode(notesMode === 'edit' ? 'preview' : 'edit');
        }
      });
    }

    // Satellite export strip
    const satGroup = $('colDetailNotesSatelliteGroup');
    const satTrigger = $('btnExportColDetailNotesTrigger');
    if (satTrigger && satGroup) {
      satTrigger.addEventListener('click', (e) => {
        e.stopPropagation();
        satGroup.classList.toggle('expanded');
      });
      document.addEventListener('click', (e) => {
        if (!satGroup.contains(e.target)) satGroup.classList.remove('expanded');
      });
    }
    $('colDetailNotesSatelliteStrip')?.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-col-export-format]');
      if (!btn || btn.disabled || !activeColId) return;
      const fmt = btn.getAttribute('data-col-export-format');
      if (satGroup) satGroup.classList.remove('expanded');
      if (typeof global.openConvertNotesModal === 'function') {
        global.openConvertNotesModal(fmt, 'collection', activeColId);
      }
    });

    // Attachments & Web Links upload (buttons toggle drawers mutually exclusively, 1:1 with #paperDetailView)
    const fileInput = $('colDetailFileInput');
    const dropzoneEl = $('colDetailAttachmentsDropzone');
    const webLinkDrawer = $('colDetailWebLinkDrawer');
    const webLinkInput = $('colDetailWebLinkUrlInput');

    $('btnColDetailAddFile')?.addEventListener('click', () => {
      if (!hasCap('upload_pdf')) return;
      if (!dropzoneEl) {
        if (fileInput) fileInput.click();
        return;
      }
      const isVisible = dropzoneEl.style.display !== 'none';
      dropzoneEl.style.display = isVisible ? 'none' : 'flex';
      if (!isVisible) {
        closeColWebLinkDrawer();
        dropzoneEl.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
      }
    });
    dropzoneEl?.addEventListener('click', () => fileInput && fileInput.click());

    $('btnColDetailAddWebLink')?.addEventListener('click', () => {
      if (!hasCap('edit_biblio')) return;
      if (!webLinkDrawer) return;
      const isVisible = webLinkDrawer.style.display !== 'none' && !editingWebLinkId;
      if (isVisible) {
        closeColWebLinkDrawer();
      } else {
        openColWebLinkDrawer(null);
      }
    });
    $('btnColDetailCancelWebLink')?.addEventListener('click', () => {
      closeColWebLinkDrawer();
    });
    $('btnColDetailSaveWebLink')?.addEventListener('click', () => {
      saveCollectionWebLinkFromDrawer();
    });
    if (webLinkInput) {
      webLinkInput.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          saveCollectionWebLinkFromDrawer();
        } else if (e.key === 'Escape') {
          e.preventDefault();
          e.stopPropagation();
          closeColWebLinkDrawer();
        }
      });
    }
    if (fileInput) {
      fileInput.addEventListener('change', async (e) => {
        if (e.target.files && e.target.files.length > 0 && activeColId) {
          await uploadCollectionDetailFiles(e.target.files);
          fileInput.value = '';
        }
      });
    }

    const attSection = $('colDetailAttachmentsSection');
    if (attSection) {
      attSection.addEventListener('dragover', (e) => {
        if (typeof PaperdanaCore !== 'undefined' && typeof PaperdanaCore.hasCapability === 'function' && !PaperdanaCore.hasCapability('upload_pdf')) return;
        e.preventDefault();
        attSection.classList.add('drag-over');
      });
      attSection.addEventListener('dragleave', (e) => {
        if (!attSection.contains(e.relatedTarget)) {
          attSection.classList.remove('drag-over');
        }
      });
      attSection.addEventListener('drop', async (e) => {
        if (typeof PaperdanaCore !== 'undefined' && typeof PaperdanaCore.hasCapability === 'function' && !PaperdanaCore.hasCapability('upload_pdf')) return;
        e.preventDefault();
        attSection.classList.remove('drag-over');
        if (e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files.length > 0 && activeColId) {
          await uploadCollectionDetailFiles(e.dataTransfer.files);
        }
      });
    }

    // Papers scope & sort controls
    $('colDetailPapersScopeSegment')?.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-col-scope]');
      if (!btn || !activeColId) return;
      const nextScope = btn.getAttribute('data-col-scope') === 'direct' ? 'direct' : 'sub';
      if (nextScope === papersScope) return;
      papersScope = nextScope;
      $('colDetailPapersScopeSegment').querySelectorAll('[data-col-scope]').forEach((b) => {
        b.classList.toggle('active', b.getAttribute('data-col-scope') === papersScope);
      });
      refreshCollectionDetailPapers(activeColId, detailReqSeq);
    });

    $('colDetailPapersSort')?.addEventListener('change', (e) => {
      papersSort = e.target.value || 'year_desc';
      if (activeColId) refreshCollectionDetailPapers(activeColId, detailReqSeq);
    });

    $('btnColDetailPapersMore')?.addEventListener('click', () => {
      if (!activeColId || !papersHasMore || papersLoadingMore) return;
      fetchCollectionPapersBatch(activeColId, detailReqSeq, true);
    });
  }

  async function openCollectionDetailView(colId, pushHistory = true, fromTabApply = false) {
    const cid = Number(colId);
    if (!Number.isFinite(cid) || cid <= 0) return;

    bindCollectionDetailUI();

    // Flush unsaved notes from previously opened collection detail
    if (activeColId && activeColId !== cid) {
      await flushCollectionDetailNotes();
    }

    // If launched from a reader tab directly, ensure we navigate in a non-reader tab
    if (!fromTabApply && global.WorkspaceTabs && typeof global.WorkspaceTabs.ensureNonReaderTabForNavigation === 'function') {
      const handled = await global.WorkspaceTabs.ensureNonReaderTabForNavigation({
        view: 'collection',
        collectionDetail: { collectionId: cid },
      });
      if (handled) return;
    }

    if ((!global.state || !Array.isArray(global.state.collections) || global.state.collections.length === 0)
      && typeof global.loadCollections === 'function') {
      await global.loadCollections();
    }

    const col = findCollectionById(cid);
    if (!col) {
      if (typeof global.showToast === 'function') global.showToast('컬렉션을 찾을 수 없습니다.', 'warning');
      if (typeof global.switchView === 'function') global.switchView('library', false);
      return;
    }

    const reqSeq = ++detailReqSeq;
    activeColId = cid;
    lastAttCount = 0;
    const dz = $('colDetailAttachmentsDropzone');
    if (dz) dz.style.display = 'none';
    closeColWebLinkDrawer();
    if (global.state) {
      global.state.activeDetailCollectionId = cid;
      global.state.activeCollectionId = cid;
      global.state.activeCollection = col;
    }

    papersScope = (global.state?.settings?.include_subcollections !== false) ? 'sub' : 'direct';
    const sortEl = $('colDetailPapersSort');
    if (sortEl) sortEl.value = papersSort;

    if (typeof global.switchView === 'function') {
      global.switchView('collection', false);
    }

    renderHeaderAndMeta(col);

    // Clear stale notes/list immediately while fresh data fetches
    const ta = $('colDetailNotesInput');
    if (ta) ta.value = col.notes || '';
    setNotesMode('preview');
    updateColDetailExportButtons(col.notes || '');

    const vp = $('collectionDetailScrollViewport');
    if (vp && !fromTabApply) vp.scrollTop = 0;

    if (typeof global.updateHistory === 'function') {
      global.updateHistory('collection', null, cid, !pushHistory);
    }
    if (!fromTabApply && global.WorkspaceTabs && typeof global.WorkspaceTabs.recordNavigation === 'function') {
      global.WorkspaceTabs.recordNavigation('collection-detail');
    }
    if (typeof global.renderLucideIcons === 'function') {
      const root = $('collectionDetailView');
      if (root) global.renderLucideIcons(root);
    }

    await loadCollectionDetailData(cid, reqSeq);
  }

  async function closeCollectionDetailView() {
    const cid = activeColId;
    await flushCollectionDetailNotes();

    if (global.WorkspaceTabs && typeof global.WorkspaceTabs.canGoBack === 'function' && global.WorkspaceTabs.canGoBack()) {
      await global.WorkspaceTabs.goBack();
      return;
    }
    if (cid && findCollectionById(cid) && typeof global.selectCollection === 'function') {
      global.selectCollection(cid);
    } else if (typeof global.switchView === 'function') {
      global.switchView('library', true);
    }
  }

  function refreshActiveCollectionDetailIfOpen(colId = null) {
    if (!global.state || global.state.currentView !== 'collection' || !activeColId) return;
    if (colId !== null && Number(colId) !== activeColId) {
      // Child collection might have been created/edited/deleted under activeColId
      const cur = findCollectionById(activeColId);
      if (cur) {
        renderHeaderAndMeta(cur);
        refreshCollectionDetailPapers(activeColId, detailReqSeq);
      }
      return;
    }
    const col = findCollectionById(activeColId);
    if (!col) {
      closeCollectionDetailView();
      return;
    }
    renderHeaderAndMeta(col);
    if (global.WorkspaceTabs && typeof global.WorkspaceTabs.renderTabBar === 'function') {
      global.WorkspaceTabs.renderTabBar();
    }
  }

  function syncCollectionDetailNotesFromExternal(colId, newNotes) {
    if (!activeColId || Number(colId) !== activeColId) return;
    const ta = $('colDetailNotesInput');
    if (ta && ta.value !== newNotes) {
      ta.value = newNotes;
      if (notesMode === 'preview') renderNotesPreview();
      updateColDetailExportButtons(newNotes);
    }
  }

  function toggleCollectionDetailNotesMode() {
    setNotesMode(notesMode === 'edit' ? 'preview' : 'edit');
  }

  async function saveAndPreviewCollectionDetailNotes() {
    if (notesDebounceTimer) {
      clearTimeout(notesDebounceTimer);
      notesDebounceTimer = null;
    }
    await saveCollectionDetailNotesImmediate();
    setNotesMode('preview');
  }

  // Exports
  global.openCollectionDetailView = openCollectionDetailView;
  global.closeCollectionDetailView = closeCollectionDetailView;
  global.flushCollectionDetailNotes = flushCollectionDetailNotes;
  global.refreshCollectionDetailAttachments = refreshCollectionDetailAttachments;
  global.refreshActiveCollectionDetailIfOpen = refreshActiveCollectionDetailIfOpen;
  global.getActiveCollectionDetailNotesText = getActiveCollectionDetailNotesText;
  global.syncCollectionDetailNotesFromExternal = syncCollectionDetailNotesFromExternal;
  global.setCollectionDetailNotesMode = setNotesMode;
  global.toggleCollectionDetailNotesMode = toggleCollectionDetailNotesMode;
  global.saveAndPreviewCollectionDetailNotes = saveAndPreviewCollectionDetailNotes;
  // Backward-compatible alias for legacy callers/addons
  global.openCollectionNotesModal = openCollectionDetailView;
  global.closeCollectionNotesModal = closeCollectionDetailView;

})(window);
