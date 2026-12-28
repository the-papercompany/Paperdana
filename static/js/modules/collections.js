/**
 * Paperdana Collections & Sidebar Tree Module (collections.js)
 * Handles hierarchical collection trees, collection CRUD, drag-and-drop targets,
 * context menus, notes, and collection attachment management.
 */

/* ==========================================================================
   Collections Management & Sidebar Tree
   ========================================================================== */
async function loadCollections(forceRender = false) {
  try {
    const hiddenMode = state.settings?.hidden_papers_mode || (state.settings?.show_hidden_papers ? 'show' : 'off');
    let hiddenParam = '';
    if (hiddenMode === 'only') {
      hiddenParam = '?only_hidden=true';
    } else if (hiddenMode === 'show') {
      hiddenParam = '?include_hidden=true';
    }
    const res = await fetch(`/api/collections${hiddenParam}`);
    if (!res.ok) throw new Error('Failed to load collections');
    const data = await res.json();
    state.collections = data.collections || [];
    state.uncategorizedCount = data.uncategorized_count || 0;

    // Update system nav badges
    if (dom.navAllCount && data.total_count !== undefined) {
      dom.navAllCount.textContent = data.total_count;
      if (dom.navAllPapers) {
        dom.navAllPapers.setAttribute('data-tooltip', `전체 글 (${data.total_count})`);
        dom.navAllPapers.setAttribute('data-tooltip-pos', 'right');
      }
    }
    if (dom.navUncategorizedCount) {
      dom.navUncategorizedCount.textContent = state.uncategorizedCount;
      if (dom.navUncategorized) {
        dom.navUncategorized.setAttribute('data-tooltip', `미분류 (${state.uncategorizedCount})`);
        dom.navUncategorized.setAttribute('data-tooltip-pos', 'right');
      }
    }

    const currentRows = dom.collectionsTree ? Array.from(dom.collectionsTree.querySelectorAll('.collection-tree-row')) : [];
    const currentDomIds = currentRows.map(r => Number(r.getAttribute('data-id')));
    // Depth-first 순회로 실제 트리 DOM 렌더 순서와 동일한 ID 배열 도출 (구조 비교 결함 방지)
    const expectedIds = [];
    if (state.collections && state.collections.length > 0) {
      const childrenMap = {};
      state.collections.forEach(c => {
        const pId = c.parent_id ?? null;
        if (!childrenMap[pId]) childrenMap[pId] = [];
        childrenMap[pId].push(c);
      });
      function walk(pId) {
        const items = childrenMap[pId] || [];
        items.forEach(c => {
          expectedIds.push(c.id);
          walk(c.id);
        });
      }
      walk(null);
    }
    const isSameStructure = currentDomIds.length === expectedIds.length &&
      currentDomIds.every((id, i) => id === expectedIds[i]);

    if (!forceRender && isSameStructure && currentDomIds.length > 0) {
      updateCollectionTreeCountsOnly();
    } else {
      renderCollectionsTree();
    }
    populateCollectionParentSelect();
    populateExportScopeCollections();
  } catch (err) {
    console.error('Error loading collections:', err);
  }
}

async function handleMoveCollection(collectionId, direction) {
  try {
    const res = await fetch(`/api/collections/${collectionId}/move?direction=${direction}`, {
      method: 'POST'
    });
    if (!res.ok) {
      const err = await res.json();
      throw new Error(err.detail || '이동 실패');
    }
    await loadCollections();
  } catch (err) {
    console.error('Error moving collection:', err);
    showToast('컬렉션 순서 변경 실패', 'error');
  }
}

/* ==========================================================================
   Collection Context Menu (Slim 3-Dots Dropdown)
   ========================================================================== */
let currentColMenuTarget = null;

function closeColContextMenu() {
  const menu = dom.colContextMenu || document.getElementById('colContextMenu');
  if (window.ContextMenu && typeof window.ContextMenu.close === 'function') {
    window.ContextMenu.close(menu);
  } else if (menu) {
    menu.hidden = true;
    menu.style.display = '';
  }
  if (currentColMenuTarget && currentColMenuTarget.rowEl) {
    currentColMenuTarget.rowEl.classList.remove('menu-open');
  }
  currentColMenuTarget = null;
}

function openColContextMenu(e, col, idx, totalItems, rowEl, btnEl) {
  const menu = dom.colContextMenu || document.getElementById('colContextMenu');
  if (!menu) return;
  if (window.PaperdanaShareTransfer && typeof window.PaperdanaShareTransfer.syncMenuVisibility === 'function') {
    window.PaperdanaShareTransfer.syncMenuVisibility();
  }

  const isFirst = (idx === 0);
  const isLast = (idx === totalItems - 1);

  const btnSub = dom.colCtxAddSub || document.getElementById('colCtxAddSub');
  const depth = (col.depth !== undefined) ? col.depth : 0;
  if (btnSub) {
    if (depth >= 2) {
      btnSub.disabled = true;
      btnSub.classList.add('disabled');
    } else {
      btnSub.disabled = false;
      btnSub.classList.remove('disabled');
    }
  }

  const btnUp = dom.colCtxMoveUp || document.getElementById('colCtxMoveUp');
  const btnDown = dom.colCtxMoveDown || document.getElementById('colCtxMoveDown');
  if (btnUp) {
    btnUp.disabled = isFirst;
  }
  if (btnDown) {
    btnDown.disabled = isLast;
  }

  const headerIcon = document.getElementById('colCtxHeaderIcon');
  const headerTitle = document.getElementById('colCtxHeaderTitle');
  if (headerIcon) {
    headerIcon.innerHTML = renderCollectionIconHtml(col.icon, 13);
  }
  if (headerTitle) {
    headerTitle.textContent = col.name || '컬렉션';
    headerTitle.removeAttribute('title');
  }

  const isAnchorClick = Boolean(btnEl && e && e.type === 'click');
  const opened = (window.ContextMenu && typeof window.ContextMenu.open === 'function')
    ? window.ContextMenu.open(menu, {
      x: e ? e.clientX : 8,
      y: e ? e.clientY : 8,
      anchorEl: isAnchorClick ? btnEl : null,
      placement: isAnchorClick ? 'anchor' : 'cursor',
      onClose: () => {
        if (rowEl) rowEl.classList.remove('menu-open');
        currentColMenuTarget = null;
      },
    })
    : false;

  if (opened) {
    currentColMenuTarget = { col, idx, totalItems, rowEl, btnEl };
    if (rowEl) rowEl.classList.add('menu-open');
  }
}

async function promptDeleteCollection(col) {
  if (!col) return;
  const ok = await confirmAsync({
    title: '컬렉션 삭제',
    subtitle: col.name,
    body: '하위 컬렉션도 함께 삭제됩니다. 논문 파일과 서지정보는 유지됩니다.',
    confirmText: '컬렉션 삭제',
    confirmClass: 'btn-danger'
  });
  if (!ok) return;

  try {
    const res = await fetch(`/api/collections/${col.id}`, { method: 'DELETE' });
    if (!res.ok) throw new Error('Delete failed');

    state.expandedCollectionIds.delete(col.id);
    saveExpandedCollections();

    showToast(`'${col.name}' 컬렉션 삭제 완료`, 'success');
    closeCollectionModal();

    if (window.WorkspaceTabs && typeof window.WorkspaceTabs.handleCollectionDeleted === 'function') {
      await window.WorkspaceTabs.handleCollectionDeleted(col.id);
    }
    if (state.activeCollectionId === col.id && state.currentView === 'library') {
      selectCollection(null);
    }

    await loadCollections();
    if (typeof window.refreshActiveCollectionDetailIfOpen === 'function') {
      window.refreshActiveCollectionDetailIfOpen();
    }
    await loadPapers();
  } catch (err) {
    showToast('컬렉션 삭제 중 오류 발생', 'error');
  }
}

async function handleDownloadCollection(col, downloadType = 'package') {
  if (!col) return;
  const colName = col.name || '컬렉션';
  const typeLabel = downloadType === 'pdf' ? 'PDF' : '패키지';

  const hasSub = (state.collections || []).some(c => c.parent_id === col.id);
  let includeSub = false;

  if (hasSub) {
    const choice = await promptSubcollectionDownloadAsync({
      title: `[${colName}] ${typeLabel} 다운로드`,
      subtitle: '',
      body: `<b>${escapeHtml(colName)}</b>에 하위 컬렉션이 있습니다. 포함 범위를 선택하세요.`
    });
    if (choice === 'cancel') {
      return;
    }
    includeSub = (choice === 'sub');
  }

  const dlUrl = `/api/export/collections/${col.id}?type=${downloadType}&include_sub=${includeSub}`;
  const fallbackName = `Paperdana_${colName}_${typeLabel}.zip`;
  if (window.PaperdanaCore && typeof window.PaperdanaCore.downloadApiFile === 'function') {
    await window.PaperdanaCore.downloadApiFile(dlUrl, { fallbackFilename: fallbackName });
    return;
  }

  try {
    const res = await fetch(dlUrl);
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw new Error(err.detail || '다운로드 생성 실패');
    }
    const blob = await res.blob();
    const disposition = res.headers.get('content-disposition');
    let filename = fallbackName;
    if (disposition && disposition.includes("filename*=UTF-8''")) {
      filename = decodeURIComponent(disposition.split("filename*=UTF-8''")[1].split(';')[0]);
    } else if (disposition && disposition.includes('filename=')) {
      filename = disposition.split('filename=')[1].split(';')[0].replace(/["']/g, '');
    }

    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
    showToast(`[${colName}] ${typeLabel} 다운로드 완료`, 'success');
  } catch (err) {
    showToast(`다운로드 오류`, 'error');
  }
}

async function handleBulkDownloadPapers(downloadType = 'package') {
  const targetIds = state.selectedPaperIds ? Array.from(state.selectedPaperIds) : [];
  if (targetIds.length === 0) {
    showToast('선택된 논문 없음', 'warning');
    return;
  }

  const typeLabel = downloadType === 'pdf' ? 'PDF 일괄' : '패키지 일괄';
  const fallbackName = `Paperdana_선택_${targetIds.length}편_${downloadType === 'pdf' ? 'PDF' : '패키지'}.zip`;
  const fetchOptions = {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ paper_ids: targetIds, type: downloadType })
  };

  if (window.PaperdanaCore && typeof window.PaperdanaCore.downloadApiFile === 'function') {
    await window.PaperdanaCore.downloadApiFile('/api/export/papers', {
      fallbackFilename: fallbackName,
      fetchOptions
    });
    return;
  }

  try {
    const res = await fetch('/api/export/papers', fetchOptions);
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw new Error(err.detail || '다운로드 생성 실패');
    }
    const blob = await res.blob();
    const disposition = res.headers.get('content-disposition');
    let filename = fallbackName;
    if (disposition && disposition.includes("filename*=UTF-8''")) {
      filename = decodeURIComponent(disposition.split("filename*=UTF-8''")[1].split(';')[0]);
    } else if (disposition && disposition.includes('filename=')) {
      filename = disposition.split('filename=')[1].split(';')[0].replace(/["']/g, '');
    }

    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
    showToast(`${typeLabel} 다운로드 완료`, 'success');
  } catch (err) {
    showToast(`다운로드 오류`, 'error');
  }
}

/* ==========================================================================
   Collection Lucide Icons System
   ========================================================================== */
// 키 = lucide 아이콘 이름 (static/js/lucide.js). 경로 데이터는 절대 직접 적지 않는다.
const COLLECTION_ICONS = {
  // 1그룹
  'folder-open': { label: '열린 폴더' },
  'book': { label: '도서' },
  'inbox': { label: '수신함' },
  'archive': { label: '보관소' },
  'newspaper': { label: '신문' },
  'layers': { label: '레이어' },
  'scroll': { label: '두루마리' },
  'square-library': { label: '서고' },

  // 2그룹
  'map-pin': { label: '위치핀' },
  'image': { label: '이미지' },
  'link': { label: '링크' },
  'quote': { label: '인용구' },
  'compass': { label: '나침반' },
  'pen-tool': { label: '펜도구' },
  'feather': { label: '깃펜' },
  'stamp': { label: '스탬프' },

  // 3그룹
  'pin': { label: '고정핀' },
  'bell': { label: '알림' },
  'tag': { label: '태그' },
  'briefcase': { label: '서류가방' },
  'lightbulb': { label: '아이디어' },
  'hourglass': { label: '모래시계' },
  'graduation-cap': { label: '학위' },
  'funnel': { label: '필터' },

  // 4그룹
  'star': { label: '별표' },
  'rocket': { label: '로켓' },
  'sparkles': { label: '반짝임' },
  'zap': { label: '번개' },
  'flame': { label: '불꽃' },
  'crown': { label: '왕관' },
  'trophy': { label: '트로피' },
  'gem': { label: '보석' },

  // 호환용 레거시 프리셋 키 유지
  'folder': { label: '기본 폴더' },
  'folder-tree': { label: '폴더 트리' },
  'folders': { label: '다중 폴더' },
  'folder-search': { label: '검색 폴더' },
  'folder-clock': { label: '진행 폴더' },
  'folder-archive': { label: '보관 폴더' },
  'folder-check': { label: '완료 폴더' },
  'folder-x': { label: '임시 폴더' },
  'bookmark': { label: '북마크' },
  'library': { label: '도서관' },
  'library-big': { label: '문헌 총서' },
  'atom': { label: '기초과학' },
  'microscope': { label: '실험/연구' }
};

const LEGACY_COLLECTION_ICON_MAP = {
  '📁': 'folder-open',
  '🏛️': 'library',
  '🚀': 'rocket',
  '👥': 'folder',
  '🔬': 'microscope',
  '🎓': 'graduation-cap',
  '💡': 'lightbulb',
  '📜': 'bookmark',
  '🏷️': 'bookmark',
  '⭐': 'sparkles'
};

function normalizeCollectionIcon(iconKey) {
  if (!iconKey) return 'folder-open';
  const raw = String(iconKey).trim();
  if (COLLECTION_ICONS[raw]) return raw;
  if (LEGACY_COLLECTION_ICON_MAP[raw]) return LEGACY_COLLECTION_ICON_MAP[raw];
  if (/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(raw)) return raw;
  return 'folder-open';
}

function renderCollectionIconHtml(iconKey, size = 16, extraClass = '') {
  const normalized = normalizeCollectionIcon(iconKey);
  const attrs = `class="lucide-icon lucide-${normalized} ${extraClass}" width="${size}" height="${size}"`;
  if (typeof window.lucideIconLazy === 'function') {
    return window.lucideIconLazy(normalized, attrs);
  }
  return lucideIcon(normalized, attrs);
}

/** 하위 컬렉션을 보유한(펼침/접기 대상인) 모든 상위 컬렉션 ID 배열을 반환한다. */
function getExpandableCollectionIds() {
  const cols = state.collections || [];
  if (cols.length === 0) return [];
  const parentIdSet = new Set();
  cols.forEach(c => {
    if (c.parent_id !== null && c.parent_id !== undefined) {
      parentIdSet.add(Number(c.parent_id));
    }
  });
  return cols
    .filter(c => parentIdSet.has(Number(c.id)))
    .map(c => Number(c.id));
}

/** 컬렉션 일괄 펼침/접기 스마트 버튼(풀사이즈 헤더 + 미니 호버 캡슐)의 아이콘·툴팁·노출 여부를 동기화한다. */
function updateExpandAllCollectionsUI() {
  const expandableIds = getExpandableCollectionIds();
  const hasExpandable = expandableIds.length > 0;
  const allExpanded = hasExpandable && expandableIds.every(id => state.expandedCollectionIds.has(id));

  const labelText = allExpanded ? '모든 컬렉션 접기' : '모든 컬렉션 펼치기';
  const iconSvg = allExpanded
    ? lucideIcon('list-chevrons-down-up', 'width="16" height="16"')
    : lucideIcon('list-chevrons-up-down', 'width="16" height="16"');

  [dom.btnToggleExpandAllCollections, dom.btnMiniToggleExpandAllCollections].forEach(btn => {
    if (!btn) return;
    if (!hasExpandable) {
      btn.style.display = 'none';
      return;
    }
    btn.style.display = 'inline-flex';
    btn.innerHTML = iconSvg;
    btn.setAttribute('aria-label', labelText);
    btn.setAttribute('data-tooltip', labelText);
  });
}

/** 모든 하위 보유 컬렉션을 일괄 펼치거나(하나라도 닫혀 있을 때) 일괄 접는다(모두 펼쳐져 있을 때). */
function toggleExpandAllCollections() {
  const expandableIds = getExpandableCollectionIds();
  if (expandableIds.length === 0) return;

  const allExpanded = expandableIds.every(id => state.expandedCollectionIds.has(id));
  const shouldExpand = !allExpanded;

  expandableIds.forEach(id => {
    if (shouldExpand) {
      state.expandedCollectionIds.add(id);
    } else {
      state.expandedCollectionIds.delete(id);
    }
  });
  saveExpandedCollections();

  // DOM 재구축 없이 현재 트리 요소들의 열림/닫힘 상태를 인플레이스로 즉시 전환
  if (dom.collectionsTree) {
    expandableIds.forEach(id => {
      const branchWrap = dom.collectionsTree.querySelector(`.collection-branch-wrap[data-col-id="${id}"]`);
      if (!branchWrap) return;
      const row = branchWrap.querySelector(`:scope > .collection-tree-row`);
      const childrenContainer = branchWrap.querySelector(`:scope > .collection-children-wrap`);
      if (childrenContainer) {
        childrenContainer.style.display = shouldExpand ? 'flex' : 'none';
      }
      if (row) {
        const arrow = row.querySelector('.tree-toggle-arrow');
        if (arrow) arrow.classList.toggle('expanded', shouldExpand);
        const miniIndicator = row.querySelector('.col-mini-indicator');
        if (miniIndicator) {
          miniIndicator.classList.toggle('expanded', shouldExpand);
          miniIndicator.innerHTML = lucideIcon(shouldExpand ? 'minus' : 'plus', 'width="6" height="6"');
        }
      }
    });
  }

  updateExpandAllCollectionsUI();
}

function updateSubcollectionsToggleUI() {
  const incSub = state.settings?.include_subcollections !== false;
  const stateStr = incSub ? 'on' : 'off';
  const tooltipText = incSub
    ? '하위 컬렉션 글 포함 중 (클릭 시 제외)'
    : '하위 컬렉션 글 제외 중 (클릭 시 포함)';

  if (dom.btnToggleSubcollections && dom.btnToggleSubcollections.dataset.incSub !== stateStr) {
    dom.btnToggleSubcollections.dataset.incSub = stateStr;
    const iconKey = incSub ? 'folder-tree' : 'folder';
    const iconSvg = renderCollectionIconHtml(iconKey, 16);
    dom.btnToggleSubcollections.innerHTML = iconSvg;
    dom.btnToggleSubcollections.setAttribute('aria-label', tooltipText);
    dom.btnToggleSubcollections.setAttribute('data-tooltip', tooltipText);
    dom.btnToggleSubcollections.classList.toggle('active', incSub);
  }
  if (dom.btnMiniToggleSubcollections && dom.btnMiniToggleSubcollections.dataset.incSub !== stateStr) {
    dom.btnMiniToggleSubcollections.dataset.incSub = stateStr;
    const iconKey = incSub ? 'folder-tree' : 'folder';
    const iconSvg = renderCollectionIconHtml(iconKey, 16);
    dom.btnMiniToggleSubcollections.innerHTML = iconSvg;
    dom.btnMiniToggleSubcollections.setAttribute('aria-label', tooltipText);
    dom.btnMiniToggleSubcollections.setAttribute('data-tooltip', tooltipText);
  }

  if (dom.sidebarColBookmarkIcon) {
    dom.sidebarColBookmarkIcon.removeAttribute('aria-label');
    dom.sidebarColBookmarkIcon.removeAttribute('data-tooltip');
    dom.sidebarColBookmarkIcon.removeAttribute('data-tooltip-pos');
  }

  updateExpandAllCollectionsUI();
}

async function toggleSubcollectionsSetting() {
  const curIncSub = state.settings?.include_subcollections !== false;
  const nextIncSub = !curIncSub;
  if (!state.settings) state.settings = {};
  state.settings.include_subcollections = nextIncSub;

  // 1. 로컬 브라우저 상태 저장 + 인증된 관리자/본체일 때만 서버 전역 설정 동기화 (원격 비관리자는 암호 모달 생략)
  await savePartialSettings({ include_subcollections: nextIncSub }, { silentAuth: true });

  // 2. 버튼 및 아이콘 UI 갱신
  updateSubcollectionsToggleUI();

  // 3. 컬렉션 트리 개수 뱃지 인플레이스 즉시 갱신 (전체 트리 재구축 없이 깜빡임 0)
  updateCollectionTreeCountsOnly();

  // 4. 서가(메인 뷰) 논문 목록 재필터링/재로드
  if (state.currentView === 'library') {
    await loadPapers();
  }

  // 5. 설정 화면 세그먼트 버튼 동기화
  if (dom.settingIncludeSubcollectionsSegment) {
    dom.settingIncludeSubcollectionsSegment.querySelectorAll('.btn-segment').forEach(btn => {
      const bMode = btn.dataset.includeSub || 'on';
      btn.classList.toggle('active', bMode === (nextIncSub ? 'on' : 'off'));
    });
  }
}


function renderCollectionsTree() {
  if (!dom.collectionsTree) return;
  dom.collectionsTree.innerHTML = '';

  // 1. 컬렉션이 있을 때만 트리 구조 빌드 및 렌더링
  if (state.collections.length > 0) {
    const childrenMap = {};
    state.collections.forEach(c => {
      const pId = c.parent_id;
      if (!childrenMap[pId]) childrenMap[pId] = [];
      childrenMap[pId].push(c);
    });

    // Recursive render function
    function renderBranch(parentId, container, depth = 0) {
      const items = childrenMap[parentId] || [];
      items.forEach((col, idx) => {
        col.depth = depth;
        const hasChildren = !!(childrenMap[col.id] && childrenMap[col.id].length > 0);
        const isExpanded = state.expandedCollectionIds.has(col.id);

        const branchWrap = document.createElement('div');
        branchWrap.className = 'collection-branch-wrap';
        branchWrap.setAttribute('data-col-id', col.id);
        branchWrap.setAttribute('data-depth', depth);

        const row = document.createElement('div');
        row.className = 'collection-tree-row';
        if (state.activeCollectionId === col.id) row.classList.add('active');
        row.style.setProperty('--depth', depth);
        row.setAttribute('data-id', col.id);
        row.setAttribute('data-depth', depth);

        // Pre-create children container if this branch has children
        let childrenContainer = null;
        let miniIndicator = null;
        let miniChildDot = null;
        if (hasChildren) {
          childrenContainer = document.createElement('div');
          childrenContainer.className = 'collection-children-wrap';
          childrenContainer.setAttribute('data-parent-depth', depth);
          childrenContainer.style.display = isExpanded ? 'flex' : 'none';

          // Mini sidebar hierarchy indicator (Plus / Minus indicator on top-left of icon)
          miniIndicator = document.createElement('span');
          miniIndicator.className = `col-mini-indicator depth-${depth} ${isExpanded ? 'expanded' : ''}`;
          miniIndicator.setAttribute('aria-hidden', 'true');
          miniIndicator.innerHTML = lucideIcon(isExpanded ? 'minus' : 'plus', 'width="6" height="6"');
        }
        if (depth >= 1) {
          // Mini sidebar parent-membership dot on left-center (depth 1 = blue, depth 2 = emerald/cyan)
          miniChildDot = document.createElement('span');
          miniChildDot.className = `col-mini-child-dot depth-${depth}`;
          miniChildDot.setAttribute('aria-hidden', 'true');
        }

        // Arrow toggle for tree (Smooth rotating chevron-right)
        const arrow = document.createElement('span');
        arrow.className = `tree-toggle-arrow ${hasChildren ? '' : 'hidden'} ${isExpanded ? 'expanded' : ''}`;
        arrow.innerHTML = lucideIcon('chevron-right', 'width="12" height="12"');

        const toggleBranch = (e) => {
          if (e) e.stopPropagation();
          if (!hasChildren) return;
          const wasExpanded = state.expandedCollectionIds.has(col.id);
          if (wasExpanded) {
            state.expandedCollectionIds.delete(col.id);
            arrow.classList.remove('expanded');
            if (childrenContainer) childrenContainer.style.display = 'none';
            if (miniIndicator) {
              miniIndicator.classList.remove('expanded');
              miniIndicator.innerHTML = lucideIcon('plus', 'width="6" height="6"');
            }
          } else {
            state.expandedCollectionIds.add(col.id);
            arrow.classList.add('expanded');
            if (childrenContainer) childrenContainer.style.display = 'flex';
            if (miniIndicator) {
              miniIndicator.classList.add('expanded');
              miniIndicator.innerHTML = lucideIcon('minus', 'width="6" height="6"');
            }
          }
          saveExpandedCollections();
          updateExpandAllCollectionsUI();
        };

        arrow.addEventListener('click', toggleBranch);

        // Icon & Name
        const iconSpan = document.createElement('span');
        iconSpan.className = 'col-icon';
        iconSpan.setAttribute('data-icon-key', String(col.icon || ''));
        iconSpan.innerHTML = renderCollectionIconHtml(col.icon, 16);

        const nameSpan = document.createElement('span');
        nameSpan.className = 'col-name';
        nameSpan.textContent = col.name;

        // Count badge
        const countSpan = document.createElement('span');
        countSpan.className = 'col-count';
        const incSub = state.settings?.include_subcollections !== false;
        const countVal = (incSub ? (col.total_count || 0) : (col.direct_count || 0));
        countSpan.textContent = countVal;

        // Breadcrumb Tooltip (Right-aligned, displays hierarchy path like 'Parent › Child (count)')
        const breadcrumbParts = [];
        let curCol = col;
        while (curCol) {
          breadcrumbParts.unshift(curCol.name);
          curCol = curCol.parent_id ? (state.collections || []).find(c => c.id === curCol.parent_id) : null;
        }
        row.setAttribute('data-tooltip', `${breadcrumbParts.join(' › ')} (${countVal})`);
        row.setAttribute('data-tooltip-pos', 'right');

        // Hover Quick Action: Open Collection Detail Page (1-click / Ctrl+click or Middle-click for new tab)
        const btnDetail = document.createElement('button');
        btnDetail.type = 'button';
        btnDetail.className = 'btn-col-detail';
        btnDetail.setAttribute('aria-label', `${col.name} 컬렉션 상세`);
        btnDetail.innerHTML = '' + lucideIcon('bookmark-check', 'width="14" height="14"') + '';
        btnDetail.addEventListener('click', (e) => {
          e.stopPropagation();
          if ((e.ctrlKey || e.metaKey) && window.WorkspaceTabs && typeof window.WorkspaceTabs.openNewTab === 'function') {
            window.WorkspaceTabs.openNewTab({ view: 'collection', collectionDetail: { collectionId: col.id } });
            return;
          }
          if (typeof window.openCollectionDetailView === 'function') {
            window.openCollectionDetailView(col.id);
          }
        });
        btnDetail.addEventListener('auxclick', (e) => {
          if (e.button !== 1) return;
          e.preventDefault();
          e.stopPropagation();
          if (window.WorkspaceTabs && typeof window.WorkspaceTabs.openNewTab === 'function') {
            window.WorkspaceTabs.openNewTab({ view: 'collection', collectionDetail: { collectionId: col.id } });
          }
        });

        // Slim 3-dots More Button
        const btnMore = document.createElement('button');
        btnMore.type = 'button';
        btnMore.className = 'btn-col-more';
        btnMore.setAttribute('aria-label', `${col.name} 컬렉션 메뉴`);
        btnMore.innerHTML = '' + lucideIcon('ellipsis', 'width="14" height="14"') + '';
        btnMore.addEventListener('click', (e) => {
          e.stopPropagation();
          openColContextMenu(e, col, idx, items.length, row, btnMore);
        });

        row.appendChild(arrow);
        row.appendChild(iconSpan);
        if (miniIndicator) row.appendChild(miniIndicator);
        if (miniChildDot) row.appendChild(miniChildDot);
        row.appendChild(nameSpan);
        row.appendChild(countSpan);
        row.appendChild(btnDetail);
        row.appendChild(btnMore);

        // Context menu on right click
        row.addEventListener('contextmenu', (e) => {
          e.preventDefault();
          e.stopPropagation();
          openColContextMenu(e, col, idx, items.length, row, btnMore);
        });

        // Select collection on click (Ctrl/Cmd+click opens in a new workspace tab)
        row.addEventListener('click', (e) => {
          if ((e.ctrlKey || e.metaKey) && window.WorkspaceTabs && typeof window.WorkspaceTabs.openNewTab === 'function') {
            e.preventDefault();
            e.stopPropagation();
            window.WorkspaceTabs.openNewTab({ view: 'library', library: { activeCollectionId: col.id } });
            return;
          }
          selectCollection(col.id);
        });

        // Middle-click opens collection in a new workspace tab
        row.addEventListener('auxclick', (e) => {
          if (e.button !== 1) return;
          e.preventDefault();
          e.stopPropagation();
          if (window.WorkspaceTabs && typeof window.WorkspaceTabs.openNewTab === 'function') {
            window.WorkspaceTabs.openNewTab({ view: 'library', library: { activeCollectionId: col.id } });
          }
        });

        // Double-click to toggle sub-tree expand/collapse (works in full & mini sidebar)
        row.addEventListener('dblclick', (e) => {
          if (hasChildren) {
            e.preventDefault();
            toggleBranch(e);
          }
        });

        // Drag & Drop: Allow dropping papers directly onto this collection
        row.addEventListener('dragover', (e) => {
          if (typeof PaperdanaCore !== 'undefined' && typeof PaperdanaCore.hasCapability === 'function' && !PaperdanaCore.hasCapability('edit_biblio')) return;
          e.preventDefault();
          e.dataTransfer.dropEffect = 'copy';
          row.classList.add('drag-over');
        });
        row.addEventListener('dragleave', () => {
          row.classList.remove('drag-over');
        });
        row.addEventListener('drop', async (e) => {
          if (typeof PaperdanaCore !== 'undefined' && typeof PaperdanaCore.hasCapability === 'function' && !PaperdanaCore.hasCapability('edit_biblio')) return;
          e.preventDefault();
          row.classList.remove('drag-over');
          const rawData = e.dataTransfer.getData('text/plain');
          if (!rawData) return;
          let isBulk = false;
          let paperIds = [];
          try {
            const parsed = JSON.parse(rawData);
            if (parsed && parsed.type === 'bulk-papers' && Array.isArray(parsed.ids)) {
              isBulk = true;
              paperIds = parsed.ids;
            }
          } catch (err) { }

          if (isBulk) {
            await handleBulkAddPapersToCollection(paperIds, col.id, col.name);
          } else {
            await handleAddPaperToCollection(Number(rawData), col.id, col.name);
          }
        });

        branchWrap.appendChild(row);

        // Render children recursively inside the branch's children container
        if (hasChildren && childrenContainer) {
          renderBranch(col.id, childrenContainer, depth + 1);
          branchWrap.appendChild(childrenContainer);
        }

        container.appendChild(branchWrap);
      });
    }

    renderBranch(null, dom.collectionsTree, 0);
  }

  updateExpandAllCollectionsUI();

  // 2. [새 컬렉션 추가] 버튼은 index.html에 영구 배치되어 있으므로 DOM을 지우거나 재생성하지 않음
}

function updateCollectionTreeCountsOnly() {
  if (!dom.collectionsTree) return;
  const incSub = state.settings?.include_subcollections !== false;
  const colMap = {};
  (state.collections || []).forEach(c => { colMap[c.id] = c; });
  dom.collectionsTree.querySelectorAll('.collection-tree-row').forEach(row => {
    const colId = Number(row.getAttribute('data-id'));
    const col = colMap[colId];
    if (col) {
      const countSpan = row.querySelector('.col-count');
      if (countSpan) {
        countSpan.textContent = incSub ? (col.total_count || 0) : (col.direct_count || 0);
      }
      const nameSpan = row.querySelector('.col-name');
      if (nameSpan && nameSpan.textContent !== col.name) {
        nameSpan.textContent = col.name;
        nameSpan.removeAttribute('title');
      }
      const iconSpan = row.querySelector('.col-icon');
      if (iconSpan) {
        const curIconKey = String(col.icon || '');
        if (iconSpan.getAttribute('data-icon-key') !== curIconKey) {
          iconSpan.setAttribute('data-icon-key', curIconKey);
          iconSpan.innerHTML = renderCollectionIconHtml(col.icon, 16);
        }
      }

      // Update breadcrumb tooltip count
      const breadcrumbParts = [];
      let curCol = col;
      while (curCol) {
        breadcrumbParts.unshift(curCol.name);
        curCol = curCol.parent_id ? colMap[curCol.parent_id] : null;
      }
      const countVal = incSub ? (col.total_count || 0) : (col.direct_count || 0);
      const newTooltip = `${breadcrumbParts.join(' › ')} (${countVal})`;
      if (row.getAttribute('data-tooltip') !== newTooltip) {
        row.setAttribute('data-tooltip', newTooltip);
        row.setAttribute('data-tooltip-pos', 'right');
      }
    }
  });
}

function syncSidebarActiveCollectionUI(collectionId) {
  if (dom.navAllPapers) {
    dom.navAllPapers.classList.toggle('active', collectionId === null);
    dom.navAllPapers.classList.toggle('recent-read-active', collectionId === null && !!state.onlyRecentRead);
  }
  if (dom.navUncategorized) dom.navUncategorized.classList.toggle('active', collectionId === -1);

  if (dom.collectionsTree) {
    dom.collectionsTree.querySelectorAll('.collection-tree-row').forEach(row => {
      const rowId = Number(row.getAttribute('data-id'));
      row.classList.toggle('active', rowId === collectionId);
    });
  }
}

function isPaperInCollection(paper, targetColId) {
  if (!paper || targetColId == null) return false;
  const pCols = paper.collections || [];
  if (pCols.some(c => c.id === targetColId)) return true;

  // Check subcollections if include_subcollections is true
  const incSub = state.settings?.include_subcollections !== false;
  if (incSub && state.collections && state.collections.length > 0) {
    const colMap = {};
    state.collections.forEach(c => { colMap[c.id] = c; });
    for (const pc of pCols) {
      let cur = colMap[pc.id];
      const visited = new Set();
      while (cur && cur.parent_id && !visited.has(cur.id)) {
        visited.add(cur.id);
        if (cur.parent_id === targetColId) return true;
        cur = colMap[cur.parent_id];
      }
    }
  }
  return false;
}

function selectCollection(collectionId, pushHistory = true) {
  if ((state.currentView === 'reader' || state.currentView === 'addon_page') && window.WorkspaceTabs
      && !window.WorkspaceTabs.isSwitching() && !window.WorkspaceTabs.isApplyingHistory()
      && typeof window.WorkspaceTabs.ensureNonReaderTabForNavigation === 'function') {
    window.WorkspaceTabs.ensureNonReaderTabForNavigation({
      view: 'library',
      library: { activeCollectionId: collectionId, onlyRecentRead: false, scrollTop: 0 },
    });
    return;
  }
  if (state.currentView === 'settings') {
    const allowed = confirmLeaveSettingsIfDirty(() => {
      switchView('library', false);
      selectCollection(collectionId, pushHistory);
    });
    if (!allowed) return;
    return;
  }

  state.activeCollectionId = collectionId;
  state.onlyRecentRead = false;
  if (pushHistory) {
    if (typeof window.setActiveLibraryScrollTop === 'function') {
      window.setActiveLibraryScrollTop(0);
    } else {
      state.libraryScrollTop = 0;
    }
  }

  if (state.currentView !== 'library') {
    switchView('library', false);
  }

  // Update UI active states
  syncSidebarActiveCollectionUI(collectionId);
  if (typeof window.syncShelfRecentScopeUI === 'function') {
    window.syncShelfRecentScopeUI();
  }

  // Update section title and icon
  if (dom.sectionTitle) {
    if (collectionId === null) {
      state.activeCollection = null;
      const isOnlyHidden = (state.settings?.hidden_papers_mode === 'only');
      dom.sectionTitle.textContent = isOnlyHidden ? '숨긴 글' : '전체 글';
      if (dom.sectionTitleIcon) {
        dom.sectionTitleIcon.innerHTML = `${lucideIcon('library', `width="22" height="22"`)}`;
      }
    } else if (collectionId === -1) {
      state.activeCollection = null;
      dom.sectionTitle.textContent = '미분류';
      if (dom.sectionTitleIcon) {
        dom.sectionTitleIcon.innerHTML = `${lucideIcon('bookmark-off', `width="22" height="22"`)}`;
      }
    } else {
      const col = state.collections.find(c => c.id === collectionId);
      state.activeCollection = col || null;
      if (col) {
        renderSectionTitleBreadcrumb(col);
        if (dom.sectionTitleIcon) {
          dom.sectionTitleIcon.innerHTML = renderCollectionIconHtml(col.icon, 22);
        }
      }
    }
  }

  if (pushHistory) {
    updateHistory('library', null, collectionId, false);
  }

  loadPapers();
}

function renderSectionTitleBreadcrumb(col) {
  if (!dom.sectionTitle || !col) return;

  // Build ancestor chain: [root, ..., parent, current]
  const chain = [];
  let curr = col;
  const visited = new Set();
  while (curr && !visited.has(curr.id)) {
    visited.add(curr.id);
    chain.unshift(curr);
    if (!curr.parent_id) break;
    curr = state.collections.find(c => c.id === curr.parent_id);
  }

  const bindCurrentColDetailClick = (el, targetColId) => {
    if (!el || !targetColId) return;
    el.addEventListener('click', (e) => {
      e.stopPropagation();
      if ((e.ctrlKey || e.metaKey) && window.WorkspaceTabs && typeof window.WorkspaceTabs.openNewTab === 'function') {
        window.WorkspaceTabs.openNewTab({ view: 'collection', collectionDetail: { collectionId: targetColId } });
        return;
      }
      if (typeof window.openCollectionDetailView === 'function') {
        window.openCollectionDetailView(targetColId);
      }
    });
    el.addEventListener('auxclick', (e) => {
      if (e.button !== 1) return;
      e.preventDefault();
      e.stopPropagation();
      if (window.WorkspaceTabs && typeof window.WorkspaceTabs.openNewTab === 'function') {
        window.WorkspaceTabs.openNewTab({ view: 'collection', collectionDetail: { collectionId: targetColId } });
      }
    });
  };

  // If single level (no ancestors): simple title (clickable -> collection detail)
  if (chain.length <= 1) {
    dom.sectionTitle.innerHTML = `<span class="col-breadcrumb-current" data-col-detail-id="${col.id}" role="button" tabindex="0" aria-label="${escapeHtml(col.name)} 컬렉션 상세">${escapeHtml(col.name)}</span>`;
    bindCurrentColDetailClick(dom.sectionTitle.querySelector('.col-breadcrumb-current'), col.id);
    return;
  }

  // Multi-level hierarchy: Ancestors (dim, clickable -> shelf) > Separator > Current (bright, clickable -> detail)
  const chevronSvg = `${lucideIcon('chevron-right', `class="col-breadcrumb-chevron" width="14" height="14"`)}`;

  let html = '';
  chain.forEach((item, idx) => {
    const isCurrent = (idx === chain.length - 1);
    if (isCurrent) {
      html += `<span class="col-breadcrumb-current" data-col-detail-id="${item.id}" role="button" tabindex="0" aria-label="${escapeHtml(item.name)} 컬렉션 상세">${escapeHtml(item.name)}</span>`;
    } else {
      html += `<span class="col-breadcrumb-ancestor" data-col-id="${item.id}" aria-label="${escapeHtml(item.name)} 컬렉션으로 이동">${escapeHtml(item.name)}</span>`;
      html += `<span class="col-breadcrumb-sep">${chevronSvg}</span>`;
    }
  });

  dom.sectionTitle.innerHTML = html;

  // Click handler on ancestors for instant navigation
  dom.sectionTitle.querySelectorAll('.col-breadcrumb-ancestor').forEach(el => {
    el.addEventListener('click', (e) => {
      e.stopPropagation();
      const targetId = Number(el.dataset.colId);
      if (targetId) {
        selectCollection(targetId);
      }
    });
  });

  // Click handler on current collection name -> collection detail page
  bindCurrentColDetailClick(dom.sectionTitle.querySelector('.col-breadcrumb-current'), col.id);
}

function getCollectionSubtreeDepth(colId) {
  let maxChildDepth = 0;
  const children = state.collections.filter(c => c.parent_id === colId);
  for (const child of children) {
    maxChildDepth = Math.max(maxChildDepth, 1 + getCollectionSubtreeDepth(child.id));
  }
  return maxChildDepth;
}

function populateCollectionParentSelect(selectedParentId = null, currentEditId = null) {
  if (!dom.colParentSelect) return;

  // Exclude current collection and its children to prevent circular parenting
  const invalidIds = new Set();
  if (currentEditId) {
    function findChildren(id) {
      invalidIds.add(Number(id));
      state.collections.filter(c => c.parent_id === id).forEach(child => findChildren(child.id));
    }
    findChildren(currentEditId);
  }

  // Subtree relative depth of current edit collection
  const editSubtreeDepth = currentEditId ? getCollectionSubtreeDepth(currentEditId) : 0;
  const maxAllowedDepth = 1 - editSubtreeDepth;

  if (window.PaperdanaCollectionSelect && typeof window.PaperdanaCollectionSelect.sync === 'function') {
    const colEntries = window.PaperdanaCollectionSelect.buildCollectionEntries(state.collections || [], {
      invalidIds,
      maxAllowedDepth,
      disabledNote: '최대 3단계 도달',
    });
    const entries = [
      { value: '', label: '최상위 컬렉션으로 생성', icon: 'bookmark-plus', depth: 0 },
      ...(colEntries.length ? [{ type: 'divider' }, ...colEntries] : []),
    ];
    window.PaperdanaCollectionSelect.sync(dom.colParentSelect, entries, {
      value: selectedParentId ? String(selectedParentId) : '',
      fullWidth: true,
      ariaLabel: '상위 컬렉션',
    });
    return;
  }

  dom.colParentSelect.innerHTML = '<option value="">최상위 컬렉션으로 생성</option>';
  state.collections.forEach(col => {
    if (invalidIds.has(Number(col.id))) return;
    const opt = document.createElement('option');
    opt.value = col.id;
    const colDepth = (col.depth !== undefined) ? col.depth : 0;
    const indent = '\u3000'.repeat(colDepth);
    const wouldExceed = colDepth > maxAllowedDepth;
    if (wouldExceed) {
      opt.disabled = true;
      opt.textContent = `${indent}${col.name} (최대 3단계 도달)`;
    } else {
      opt.textContent = `${indent}${col.name}`;
    }
    if (selectedParentId && String(col.id) === String(selectedParentId)) {
      opt.selected = true;
    }
    dom.colParentSelect.appendChild(opt);
  });
}

// 한글 키워드 → Lucide 영문 아이콘 어간 사전 (컬렉션 아이콘 검색용)
const COL_ICON_KO_KEYWORDS = {
  '책': ['book', 'library', 'notebook'],
  '도서': ['book', 'library'],
  '서재': ['library', 'book', 'bookshelf'],
  '도서관': ['library', 'landmark', 'book'],
  '논문': ['file-text', 'scroll', 'book-open', 'graduation-cap'],
  '문서': ['file', 'files', 'scroll', 'newspaper'],
  '폴더': ['folder'],
  '보관': ['archive', 'box', 'vault', 'package'],
  '역사': ['scroll', 'landmark', 'hourglass', 'history', 'crown', 'castle'],
  '고문서': ['scroll', 'feather', 'stamp'],
  '사료': ['scroll', 'archive', 'landmark', 'file-text'],
  '지도': ['map', 'compass', 'globe', 'navigation'],
  '지리': ['globe', 'map', 'mountain', 'compass'],
  '세계': ['globe', 'earth', 'compass'],
  '철학': ['brain', 'lightbulb', 'scale', 'owl', 'book'],
  '종교': ['church', 'sun', 'moon', 'sparkles', 'flame', 'scroll'],
  '법': ['scale', 'gavel', 'landmark', 'shield'],
  '정치': ['landmark', 'vote', 'flag', 'megaphone', 'users'],
  '경제': ['coins', 'banknote', 'chart', 'trending', 'wallet', 'piggy-bank'],
  '금융': ['coins', 'banknote', 'credit-card', 'chart', 'landmark'],
  '사회': ['users', 'network', 'globe', 'handshake', 'building'],
  '언어': ['languages', 'speech', 'message', 'quote', 'spell-check', 'book-a'],
  '문학': ['feather', 'book-open', 'quote', 'pen-tool', 'scroll'],
  '번역': ['languages', 'repeat', 'book-a'],
  '예술': ['palette', 'brush', 'frame', 'sparkles', 'drama'],
  '미술': ['palette', 'brush', 'image', 'frame'],
  '음악': ['music', 'headphones', 'disc', 'guitar', 'piano', 'mic'],
  '영화': ['film', 'clapperboard', 'video', 'tv'],
  '사진': ['camera', 'image', 'aperture'],
  '건축': ['building', 'landmark', 'castle', 'home', 'compass', 'ruler'],
  '과학': ['atom', 'flask', 'microscope', 'telescope', 'dna', 'test-tube'],
  '생물': ['dna', 'leaf', 'sprout', 'bug', 'microscope', 'heart-pulse'],
  '화학': ['flask', 'test-tube', 'atom', 'beaker'],
  '물리': ['atom', 'magnet', 'orbit', 'zap', 'waves'],
  '수학': ['sigma', 'pi', 'calculator', 'percent', 'divide', 'chart'],
  '통계': ['chart', 'bar-chart', 'pie-chart', 'trending', 'table'],
  '차트': ['chart', 'trending'],
  '데이터': ['database', 'table', 'server', 'hard-drive', 'chart'],
  '컴퓨터': ['laptop', 'monitor', 'cpu', 'terminal', 'code'],
  '코드': ['code', 'terminal', 'braces', 'git-branch', 'bug'],
  '개발': ['code', 'terminal', 'wrench', 'cpu', 'blocks'],
  '의학': ['stethoscope', 'pill', 'syringe', 'heart-pulse', 'hospital', 'cross'],
  '건강': ['heart-pulse', 'activity', 'apple', 'dumbbell'],
  '심리': ['brain', 'heart', 'smile', 'eye', 'sparkles'],
  '교육': ['graduation-cap', 'school', 'book', 'pencil', 'award'],
  '학교': ['school', 'graduation-cap', 'backpack', 'university'],
  '학위': ['graduation-cap', 'award', 'medal', 'scroll'],
  '메모': ['notepad', 'sticky-note', 'notebook', 'pencil', 'pen'],
  '노트': ['notebook', 'notepad', 'book'],
  '필기': ['pen', 'pencil', 'feather', 'highlighter'],
  '펜': ['pen', 'pencil', 'feather'],
  '인용': ['quote', 'text-quote', 'message-square-quote'],
  '검색': ['search', 'telescope', 'binoculars', 'scan'],
  '별': ['star', 'sparkles', 'shooting-star'],
  '중요': ['star', 'bookmark', 'flag', 'pin', 'alert'],
  '하트': ['heart'],
  '좋아요': ['heart', 'thumbs-up', 'star'],
  '불': ['flame', 'fire', 'zap'],
  '불꽃': ['flame', 'sparkles'],
  '왕관': ['crown'],
  '트로피': ['trophy', 'award', 'medal'],
  '보석': ['gem', 'diamond', 'sparkles'],
  '시간': ['clock', 'hourglass', 'timer', 'watch', 'history'],
  '시계': ['clock', 'alarm-clock', 'watch', 'hourglass'],
  '달력': ['calendar'],
  '일정': ['calendar', 'clock', 'list-todo'],
  '사람': ['user', 'users', 'person', 'contact'],
  '그룹': ['users', 'network', 'blocks'],
  '팀': ['users', 'handshake', 'briefcase'],
  '열쇠': ['key', 'lock'],
  '자물쇠': ['lock', 'shield', 'key'],
  '보안': ['shield', 'lock', 'key', 'fingerprint'],
  '여행': ['plane', 'luggage', 'compass', 'map', 'train', 'ship'],
  '비행기': ['plane', 'rocket'],
  '우주': ['rocket', 'orbit', 'planet', 'moon', 'sun', 'telescope', 'sparkles'],
  '자연': ['leaf', 'tree', 'trees', 'flower', 'mountain', 'sun', 'waves'],
  '나무': ['tree', 'trees', 'leaf', 'sprout'],
  '꽃': ['flower', 'clover', 'sprout'],
  '동물': ['cat', 'dog', 'bird', 'fish', 'rabbit', 'turtle', 'paw-print', 'bug'],
  '고양이': ['cat', 'paw-print'],
  '강아지': ['dog', 'paw-print', 'bone'],
  '새': ['bird', 'feather', 'egg'],
  '커피': ['coffee', 'cup-soda', 'croissant'],
  '음식': ['utensils', 'coffee', 'apple', 'cake', 'soup', 'pizza'],
  '집': ['home', 'house', 'door', 'lamp'],
  '성': ['castle', 'crown', 'shield'],
  '신문': ['newspaper', 'rss'],
  '편지': ['mail', 'send', 'inbox'],
  '메일': ['mail', 'inbox', 'send'],
  '깃발': ['flag', 'pennant'],
  '나침반': ['compass'],
  '저울': ['scale'],
  '망원경': ['telescope', 'binoculars'],
  '현미경': ['microscope'],
  '전구': ['lightbulb', 'lamp'],
  '아이디어': ['lightbulb', 'sparkles', 'brain', 'zap'],
  '체크': ['check', 'list-checks', 'clipboard-check'],
  '할일': ['list-todo', 'check', 'clipboard-list'],
  '경고': ['alert', 'triangle-alert', 'shield-alert', 'bell'],
  '알림': ['bell', 'megaphone'],
  '링크': ['link', 'external-link', 'paperclip'],
  '태그': ['tag', 'tags', 'bookmark', 'hash'],
  '핀': ['pin', 'map-pin', 'paperclip'],
  '가방': ['briefcase', 'backpack', 'shopping-bag'],
  '도장': ['stamp', 'badge'],
  '날씨': ['sun', 'moon', 'cloud', 'rain', 'snow', 'wind', 'umbrella', 'rainbow'],
  '불빛': ['lamp', 'flashlight', 'sun', 'flame']
};

function updateCollectionSelectedIconBadge(iconName) {
  const normalized = normalizeCollectionIcon(iconName);
  const preview = document.getElementById('colIconSelectedPreview');
  const label = document.getElementById('colIconSelectedName');
  if (preview) {
    preview.innerHTML = renderCollectionIconHtml(normalized, 14);
  }
  if (label) {
    label.textContent = normalized;
  }
}

function selectCollectionIcon(iconName) {
  const normalized = normalizeCollectionIcon(iconName);
  if (dom.colIconInput) dom.colIconInput.value = normalized;
  if (dom.colIconPresets) {
    dom.colIconPresets.querySelectorAll('.btn-icon-preset').forEach(b => {
      b.classList.toggle('active', b.getAttribute('data-icon') === normalized);
    });
  }
  const resultsEl = document.getElementById('colIconSearchResults');
  if (resultsEl) {
    resultsEl.querySelectorAll('.btn-icon-preset').forEach(b => {
      b.classList.toggle('active', b.getAttribute('data-icon') === normalized);
    });
  }
  updateCollectionSelectedIconBadge(normalized);
}
window.selectCollectionIcon = selectCollectionIcon;

function _searchCollectionIcons(rawQuery, allNames) {
  const q = String(rawQuery || '').trim().toLowerCase();
  if (!q) return [];
  const terms = q.split(/\s+/).filter(Boolean);
  const expandedStems = new Set();
  for (const term of terms) {
    expandedStems.add(term);
    Object.keys(COL_ICON_KO_KEYWORDS).forEach((ko) => {
      if (ko.includes(term) || term.includes(ko)) {
        COL_ICON_KO_KEYWORDS[ko].forEach(stem => expandedStems.add(stem));
      }
    });
    Object.keys(COLLECTION_ICONS).forEach((iconKey) => {
      const lbl = (COLLECTION_ICONS[iconKey] && COLLECTION_ICONS[iconKey].label || '').toLowerCase();
      if (lbl && lbl.includes(term)) expandedStems.add(iconKey);
    });
  }
  const stems = Array.from(expandedStems);
  const scored = [];
  for (let i = 0; i < allNames.length; i++) {
    const name = allNames[i];
    let best = 999;
    for (let j = 0; j < stems.length; j++) {
      const s = stems[j];
      if (!s) continue;
      if (name === s) { best = Math.min(best, 0); break; }
      if (name.startsWith(s + '-')) best = Math.min(best, 1);
      else if (name.startsWith(s)) best = Math.min(best, 2);
      else if (name.includes('-' + s)) best = Math.min(best, 3);
      else if (name.includes(s)) best = Math.min(best, 4);
    }
    if (best < 999) scored.push([best, name.length, name]);
  }
  scored.sort((a, b) => a[0] - b[0] || a[1] - b[1] || a[2].localeCompare(b[2]));
  return scored.slice(0, 64).map(x => x[2]);
}

let _colIconSearchSeq = 0;

async function renderCollectionIconSearchResults(query) {
  const presetsEl = dom.colIconPresets || document.getElementById('colIconPresets');
  const resultsEl = document.getElementById('colIconSearchResults');
  const clearBtn = document.getElementById('colIconSearchClear');
  if (!resultsEl) return;

  const trimmed = String(query || '').trim();
  if (clearBtn) clearBtn.hidden = !trimmed;

  if (!trimmed) {
    resultsEl.hidden = true;
    resultsEl.innerHTML = '';
    if (presetsEl) presetsEl.hidden = false;
    return;
  }

  if (presetsEl) presetsEl.hidden = true;
  resultsEl.hidden = false;

  const seq = ++_colIconSearchSeq;
  let allNames = typeof window.getLucideCatalogNames === 'function' ? window.getLucideCatalogNames() : [];
  if (!allNames.length && typeof window.loadLucideCatalog === 'function') {
    resultsEl.innerHTML = '<div class="col-icon-search-empty">아이콘 카탈로그 불러오는 중...</div>';
    await window.loadLucideCatalog();
    if (seq !== _colIconSearchSeq) return;
    allNames = window.getLucideCatalogNames();
  }
  if (!allNames.length) {
    allNames = Object.keys(COLLECTION_ICONS);
  }

  const matches = _searchCollectionIcons(trimmed, allNames);
  if (matches.length === 0) {
    resultsEl.innerHTML = '<div class="col-icon-search-empty">일치하는 아이콘이 없습니다</div>';
    return;
  }

  const currentIcon = dom.colIconInput ? dom.colIconInput.value : 'folder-open';
  const frag = document.createDocumentFragment();
  for (let i = 0; i < matches.length; i++) {
    const name = matches[i];
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'btn-icon-preset' + (name === currentIcon ? ' active' : '');
    btn.setAttribute('data-icon', name);
    btn.setAttribute('aria-label', name);
    btn.innerHTML = typeof window.lucideIcon === 'function'
      ? window.lucideIcon(name, 'width="16" height="16"')
      : '';
    frag.appendChild(btn);
  }
  resultsEl.innerHTML = '';
  resultsEl.appendChild(frag);
}

function initCollectionIconPicker() {
  const input = document.getElementById('colIconSearchInput');
  const clearBtn = document.getElementById('colIconSearchClear');
  const resultsEl = document.getElementById('colIconSearchResults');
  if (input && input.dataset.bound !== '1') {
    input.dataset.bound = '1';
    let timer = null;
    input.addEventListener('focus', () => {
      if (typeof window.loadLucideCatalog === 'function') window.loadLucideCatalog();
    });
    input.addEventListener('input', () => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => renderCollectionIconSearchResults(input.value), 80);
    });
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        renderCollectionIconSearchResults(input.value);
      } else if (e.key === 'Escape' && input.value) {
        e.preventDefault();
        e.stopPropagation();
        input.value = '';
        renderCollectionIconSearchResults('');
      }
    });
  }
  if (clearBtn && clearBtn.dataset.bound !== '1') {
    clearBtn.dataset.bound = '1';
    clearBtn.addEventListener('click', () => {
      if (input) {
        input.value = '';
        input.focus();
      }
      renderCollectionIconSearchResults('');
    });
  }
  if (resultsEl && resultsEl.dataset.bound !== '1') {
    resultsEl.dataset.bound = '1';
    resultsEl.addEventListener('click', (e) => {
      const btn = e.target.closest('.btn-icon-preset');
      if (!btn) return;
      selectCollectionIcon(btn.getAttribute('data-icon') || 'folder-open');
    });
  }
}
window.initCollectionIconPicker = initCollectionIconPicker;

function _resetCollectionIconPickerUI(iconName) {
  initCollectionIconPicker();
  const input = document.getElementById('colIconSearchInput');
  if (input) input.value = '';
  renderCollectionIconSearchResults('');
  selectCollectionIcon(iconName);
}

function openCollectionModal(parentId = null) {
  dom.collectionModalTitle.textContent = '새 컬렉션 만들기';
  dom.editCollectionId.value = '';
  dom.colNameInput.value = '';
  dom.colDescInput.value = '';
  dom.btnDeleteCollection.style.display = 'none';

  _resetCollectionIconPickerUI('folder-open');

  populateCollectionParentSelect(parentId, null);
  dom.collectionModal.classList.add('active');
  setTimeout(() => dom.colNameInput.focus(), 150);
}

function openCollectionEditModal(col) {
  dom.collectionModalTitle.textContent = `'${col.name}' 컬렉션 수정`;
  dom.editCollectionId.value = col.id;
  dom.colNameInput.value = col.name;
  dom.colDescInput.value = col.description || '';
  const currentIcon = normalizeCollectionIcon(col.icon);
  dom.btnDeleteCollection.style.display = 'inline-block';

  _resetCollectionIconPickerUI(currentIcon);

  populateCollectionParentSelect(col.parent_id, col.id);
  dom.collectionModal.classList.add('active');
  setTimeout(() => dom.colNameInput.focus(), 150);
}

function closeCollectionModal() {
  if (dom.collectionModal) dom.collectionModal.classList.remove('active');
}

/* ==========================================================================
   Collection Notes & Attachments: A3 전용 컬렉션 상세 페이지(collection_detail.js)로 이전됨
   ========================================================================== */

async function handleSaveCollection() {
  const name = dom.colNameInput.value.trim();
  if (!name) {
    showToast('컬렉션 이름을 입력', 'warning');
    dom.colNameInput.focus();
    return;
  }

  const editId = dom.editCollectionId.value ? Number(dom.editCollectionId.value) : null;
  const parentVal = dom.colParentSelect.value;
  const parentId = parentVal ? Number(parentVal) : null;
  const icon = dom.colIconInput.value || 'folder-open';
  const description = dom.colDescInput.value.trim();

  try {
    dom.saveCollectionBtn.disabled = true;
    dom.saveCollectionBtn.textContent = '저장 중...';

    if (editId) {
      // Update
      const res = await fetch(`/api/collections/${editId}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name, parent_id: parentId, icon, description })
      });
      if (!res.ok) {
        const errJson = await res.json().catch(() => ({}));
        throw new Error(errJson.detail || '컬렉션 수정에 실패했습니다.');
      }
      showToast(`'${name}' 컬렉션 수정 완료`, 'success');
    } else {
      // Create
      const res = await fetch('/api/collections', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name, parent_id: parentId, icon, description })
      });
      if (!res.ok) {
        const errJson = await res.json().catch(() => ({}));
        throw new Error(errJson.detail || '컬렉션 생성에 실패했습니다.');
      }
      showToast(`'${name}' 컬렉션 생성 완료`, 'success');

      // Auto-expand parent if created inside a parent
      if (parentId) {
        state.expandedCollectionIds.add(parentId);
        saveExpandedCollections();
      }
    }

    closeCollectionModal();
    await loadCollections(true);
    if (window.WorkspaceTabs && typeof window.WorkspaceTabs.renderTabBar === 'function') {
      window.WorkspaceTabs.renderTabBar();
    }
    if (editId && state.activeCollectionId === editId) {
      const updatedCol = (state.collections || []).find(c => c.id === editId);
      state.activeCollection = updatedCol || null;
      if (updatedCol && dom.sectionTitle) {
        renderSectionTitleBreadcrumb(updatedCol);
        if (dom.sectionTitleIcon) {
          dom.sectionTitleIcon.innerHTML = renderCollectionIconHtml(updatedCol.icon, 22);
        }
      }
    }
    if (typeof window.refreshActiveCollectionDetailIfOpen === 'function') {
      window.refreshActiveCollectionDetailIfOpen(editId || null);
    }
  } catch (err) {
    showToast('컬렉션 저장 실패', 'error');
  } finally {
    dom.saveCollectionBtn.disabled = false;
    dom.saveCollectionBtn.textContent = '저장하기';
  }
}

async function handleDeleteCollection() {
  const editId = dom.editCollectionId.value ? Number(dom.editCollectionId.value) : null;
  if (!editId) return;

  const col = state.collections.find(c => c.id === editId);
  const colName = col ? col.name : '이 컬렉션';

  const ok = await confirmAsync({
    title: '컬렉션 삭제',
    subtitle: colName,
    body: '하위 컬렉션도 함께 삭제됩니다. 논문 파일과 서지정보는 유지됩니다.',
    confirmText: '컬렉션 삭제',
    confirmClass: 'btn-danger'
  });
  if (!ok) return;

  try {
    const res = await fetch(`/api/collections/${editId}`, { method: 'DELETE' });
    if (!res.ok) throw new Error('Delete failed');

    state.expandedCollectionIds.delete(editId);
    saveExpandedCollections();

    showToast(`'${colName}' 컬렉션 삭제 완료`, 'success');
    closeCollectionModal();

    if (window.WorkspaceTabs && typeof window.WorkspaceTabs.handleCollectionDeleted === 'function') {
      await window.WorkspaceTabs.handleCollectionDeleted(editId);
    }
    if (state.activeCollectionId === editId && state.currentView === 'library') {
      selectCollection(null);
    }

    await loadCollections();
    if (typeof window.refreshActiveCollectionDetailIfOpen === 'function') {
      window.refreshActiveCollectionDetailIfOpen();
    }
    await loadPapers();
  } catch (err) {
    showToast('컬렉션 삭제 중 오류 발생', 'error');
  }
}

