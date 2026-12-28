/**
 * Paperdana Selection, Bulk Actions & Marquee Drag-to-Select Module (selection.js)
 * Handles multi-card selection, range selection, FABar floating action toolbar,
 * batch collection modifications, batch marker toggles, and marquee drag selection.
 */

/* ==========================================================================
   Multi-Selection & Bulk Actions Implementation
   ========================================================================== */
const AUTO_PEEK_EXPAND_DELAY_MS = 100;
const AUTO_PEEK_DBLCLICK_GRACE_MS = 500;
let autoPeekExpandTimer = null;

function cancelPendingAutoPeek() {
  if (autoPeekExpandTimer) {
    clearTimeout(autoPeekExpandTimer);
    autoPeekExpandTimer = null;
  }
}

function toggleCardSelection(paperId) {
  if (state.selectedPaperIds.has(paperId)) {
    state.selectedPaperIds.delete(paperId);
  } else {
    state.selectedPaperIds.add(paperId);
    state.lastSelectedPaperId = paperId;
  }
  updateSelectionUI();
}

function rangeSelectCards(paperId) {
  if (!state.lastSelectedPaperId) {
    state.selectedPaperIds.add(paperId);
    state.lastSelectedPaperId = paperId;
    updateSelectionUI();
    return;
  }
  const currentPapers = state.papers || [];
  const lastIdx = currentPapers.findIndex(p => p.id === state.lastSelectedPaperId);
  const currIdx = currentPapers.findIndex(p => p.id === paperId);
  if (lastIdx === -1 || currIdx === -1) {
    state.selectedPaperIds.add(paperId);
    state.lastSelectedPaperId = paperId;
    updateSelectionUI();
    return;
  }
  const start = Math.min(lastIdx, currIdx);
  const end = Math.max(lastIdx, currIdx);
  for (let i = start; i <= end; i++) {
    state.selectedPaperIds.add(currentPapers[i].id);
  }
  state.lastSelectedPaperId = paperId;
  updateSelectionUI();
}

function selectAllCards() {
  const currentPapers = state.papers || [];
  currentPapers.forEach(p => state.selectedPaperIds.add(p.id));
  updateSelectionUI();
}

function clearCardSelection() {
  const peek = window._lastAutoPeekExpand;
  if (
    peek &&
    peek.paperId &&
    (Date.now() - peek.at) <= AUTO_PEEK_DBLCLICK_GRACE_MS &&
    state.currentView === 'library' &&
    (typeof window.openPaperByShelfDblclickAction === 'function' || typeof window.openDetailModal === 'function')
  ) {
    window._lastAutoPeekExpand = null;
    if (typeof window.openPaperByShelfDblclickAction === 'function') {
      window.openPaperByShelfDblclickAction(peek.paperId);
    } else {
      window.openDetailModal(peek.paperId);
    }
    return;
  }
  window._lastAutoPeekExpand = null;
  state.selectedPaperIds.clear();
  state.lastSelectedPaperId = null;
  updateSelectionUI();
}
window.clearCardSelection = clearCardSelection;
window.cancelPendingAutoPeek = cancelPendingAutoPeek;

function getOrderedShelfPaperIds() {
  if (dom.paperGrid) {
    const cards = Array.from(dom.paperGrid.querySelectorAll('.paper-card[data-id]'));
    if (cards.length > 0) {
      return cards.map(c => Number(c.getAttribute('data-id'))).filter(id => !Number.isNaN(id));
    }
  }
  return Array.isArray(state.papers) ? state.papers.map(p => p.id) : [];
}

function getShelfGridColCount() {
  if (!dom.paperGrid || dom.paperGrid.classList.contains('list-view')) return 1;
  const cards = Array.from(dom.paperGrid.querySelectorAll('.paper-card[data-id]'));
  if (cards.length <= 1) return 1;
  const firstTop = cards[0].offsetTop;
  let cols = 0;
  for (let i = 0; i < cards.length; i++) {
    if (Math.abs(cards[i].offsetTop - firstTop) <= 4) cols++;
    else break;
  }
  return Math.max(1, cols);
}

function getShelfPaperPosition() {
  const ids = getOrderedShelfPaperIds();
  const total = ids.length;
  if (!total || !state.selectedPaperIds || state.selectedPaperIds.size !== 1) {
    return { index: 0, total };
  }
  const selId = Array.from(state.selectedPaperIds)[0];
  const idx = ids.indexOf(selId);
  return { index: idx >= 0 ? idx + 1 : 0, total };
}
window.getShelfPaperPosition = getShelfPaperPosition;

function navigateShelfPaper(directionOrDelta) {
  if (state.currentView !== 'library' && state.currentView) return false;
  const ids = getOrderedShelfPaperIds();
  if (!ids.length) return false;

  let curIdx = -1;
  if (state.selectedPaperIds && state.selectedPaperIds.size > 0) {
    const anchorId = (state.lastSelectedPaperId && state.selectedPaperIds.has(state.lastSelectedPaperId))
      ? state.lastSelectedPaperId
      : Array.from(state.selectedPaperIds)[0];
    curIdx = ids.indexOf(anchorId);
  }

  let targetIdx = 0;
  if (curIdx < 0) {
    targetIdx = (directionOrDelta === -1 || directionOrDelta === 'ArrowLeft' || directionOrDelta === 'ArrowUp')
      ? ids.length - 1
      : 0;
  } else if (typeof directionOrDelta === 'number') {
    targetIdx = Math.max(0, Math.min(ids.length - 1, curIdx + directionOrDelta));
  } else if (directionOrDelta === 'ArrowLeft') {
    targetIdx = Math.max(0, curIdx - 1);
  } else if (directionOrDelta === 'ArrowRight') {
    targetIdx = Math.min(ids.length - 1, curIdx + 1);
  } else if (directionOrDelta === 'ArrowUp') {
    const cols = getShelfGridColCount();
    targetIdx = Math.max(0, curIdx - cols);
  } else if (directionOrDelta === 'ArrowDown') {
    const cols = getShelfGridColCount();
    targetIdx = Math.min(ids.length - 1, curIdx + cols);
  } else {
    return false;
  }

  const targetId = ids[targetIdx];
  if (targetId === undefined) return false;
  if (curIdx === targetIdx && state.selectedPaperIds.size === 1 && state.selectedPaperIds.has(targetId)) {
    return false;
  }

  state.selectedPaperIds.clear();
  state.selectedPaperIds.add(targetId);
  state.lastSelectedPaperId = targetId;
  updateSelectionUI();

  if (dom.paperGrid) {
    const targetCard = dom.paperGrid.querySelector(`.paper-card[data-id="${targetId}"]`);
    if (targetCard && typeof targetCard.scrollIntoView === 'function') {
      targetCard.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    }
  }
  return true;
}
window.navigateShelfPaper = navigateShelfPaper;

function updateSelectionUI() {
  const count = state.selectedPaperIds.size;
  // Sync selected class on all cards
  if (dom.paperGrid) {
    dom.paperGrid.querySelectorAll('.paper-card').forEach(card => {
      const id = Number(card.getAttribute('data-id'));
      card.classList.toggle('selected', state.selectedPaperIds.has(id));
    });
  }

  const fabar = dom.floatingActionBar || document.getElementById('floatingActionBar');
  const countBadge = dom.fabarSelectedCount || document.getElementById('fabarSelectedCount');
  const cleanMissingBtn = dom.btnFabarCleanMissing || document.getElementById('btnFabarCleanMissing');
  const cleanMissingText = dom.fabarCleanMissingText || document.getElementById('fabarCleanMissingText');

  if (count > 0) {
    if (fabar) fabar.classList.add('active');
    if (countBadge) countBadge.textContent = String(count);

    // 플로팅 바 Primary 버튼: 1편 선택 시 활성화, 더블클릭 옵션과 상호보완 (read->상세 보기, detail->바로 읽기)
    const btnView = dom.btnFabarView || document.getElementById('btnFabarView');
    if (btnView) {
      btnView.disabled = (count !== 1);
      btnView.removeAttribute('data-tooltip');
      if (typeof window.syncFabarPrimaryButtonUI === 'function') {
        window.syncFabarPrimaryButtonUI();
      }
    }

    // 서지정보 수정: 항상 활성화 (1편이면 단일 모달, 다수면 일괄 수정 모달)
    const btnEditMeta = dom.btnFabarEditMeta || document.getElementById('btnFabarEditMeta');
    if (btnEditMeta) {
      btnEditMeta.disabled = false;
      btnEditMeta.setAttribute('data-tooltip', (count === 1) ? '서지정보 수정' : `서지정보 일괄 수정 (${count}편)`);
    }

    // 파일명 변경: 항상 활성화 (1편이면 단일 모달, 다수면 일괄 변경 모달)
    const btnRename = dom.btnFabarRenameFile || document.getElementById('btnFabarRenameFile');
    if (btnRename) {
      btnRename.disabled = false;
      btnRename.setAttribute('data-tooltip', (count === 1) ? '파일명 변경' : `파일명 일괄 변경 (${count}편)`);
    }

    // 컬렉션 지정: 항상 활성화
    const btnManageColls = dom.btnFabarManageColls || document.getElementById('btnFabarManageColls');
    if (btnManageColls) {
      btnManageColls.disabled = false;
      btnManageColls.setAttribute('data-tooltip', (count === 1) ? '컬렉션 지정' : `컬렉션 일괄 지정 (${count}편)`);
    }

    // 마커 변경: 1편 vs 다수 편 툴팁
    const btnMarker = dom.btnFabarMarker || document.getElementById('btnFabarMarker');
    if (btnMarker) {
      btnMarker.setAttribute('data-tooltip', (count === 1) ? '마커 변경' : `마커 일괄 변경 (${count}편)`);
    }

    // 휴지통 이동: 1편 vs 다수 편 툴팁
    const btnTrash = dom.btnFabarTrash || document.getElementById('btnFabarTrash');
    if (btnTrash) {
      btnTrash.setAttribute('data-tooltip', (count === 1) ? '휴지통 이동' : `휴지통 이동 (${count}편)`);
    }

    // Missing papers detection
    const currentPapers = state.papers || [];
    const missingCount = currentPapers.filter(p => state.selectedPaperIds.has(p.id) && p.is_missing).length;
    if (cleanMissingBtn) {
      if (missingCount > 0) {
        cleanMissingBtn.style.display = 'inline-flex';
        if (cleanMissingText) cleanMissingText.textContent = `서가에서 정리 (${missingCount}편)`;
      } else {
        cleanMissingBtn.style.display = 'none';
      }
    }
    if (fabar && window.PaperdanaCore && typeof window.PaperdanaCore.pruneOrphanDividers === 'function') {
      window.PaperdanaCore.pruneOrphanDividers(fabar);
    }
  } else {
    if (fabar) fabar.classList.remove('active');
    closeFabarMarkerPopover();
    closeCardContextMenu();
  }

  // 직전 선택 수 (v0.10.14: '보여 주던 것이 사라지는 순간'을 알기 위해 마키 중에도 갱신)
  const prevSelectionCount = state.lastSelectionCountForAutoPeek || 0;
  if (!state.isMarqueeSelecting) state.lastSelectionCountForAutoPeek = count;

  // 오른쪽 사이드바 자동 펼치기 (Auto-Peek on Select)
  // v0.10.5: 마키로 끄는 동안에는 판단하지 않는다(손을 뗀 뒤 한 번). 끄는 도중 사이드바가 열리면 카드가
  // 다시 줄을 맞춰 상자 아래 카드가 바뀌기 때문이다. 자동으로 여는 것은 한 편을 골랐을 때만 —
  // 여러 편이면 인스펙터에 보여 줄 것이 없어 화면 배치를 흔들 이유가 없다. 고르는 도중에는 닫지도 않는다.
  if (state.autoExpandRightSidebar && state.currentView === 'library' && !state.isMarqueeSelecting) {
    if (count > 0) {
      if (count !== 1) {
        cancelPendingAutoPeek();
      } else if (state.rightSidebarStage !== 1 && !state.isRightSidebarAutoPeeking) {
        // 첫 클릭과 동시에 사이드바가 열리면 카드가 밀려 더블클릭이 빗나가므로,
        // 더블클릭 판정 시간(250ms) 동안만 자동 펼침을 유예한다.
        cancelPendingAutoPeek();
        autoPeekExpandTimer = setTimeout(() => {
          autoPeekExpandTimer = null;
          if (!state.autoExpandRightSidebar || state.currentView !== 'library' || state.isMarqueeSelecting) return;
          if (!state.selectedPaperIds || state.selectedPaperIds.size !== 1) return;
          if (state.rightSidebarStage === 1 || state.isRightSidebarAutoPeeking) return;
          state.prevRightSidebarStageBeforeAutoPeek = state.rightSidebarStage;
          state.isRightSidebarAutoPeeking = true;
          window._lastAutoPeekExpand = {
            paperId: Array.from(state.selectedPaperIds)[0],
            at: Date.now(),
          };
          if (typeof setRightSidebarStage === 'function') {
            setRightSidebarStage(1, true, false);
          }
        }, AUTO_PEEK_EXPAND_DELAY_MS);
      }
    } else {
      cancelPendingAutoPeek();
      // 261108 PDF 인덱싱 계획 §7.3: 선택이 0건이어도 '본문도' 검색 문맥이나 추가 기능 패널이 살아 있으면 펼친 채 둔다
      const keepForSearch = !!(window.FulltextInspector && window.FulltextInspector.keepsInspectorOpen())
        || !!(window.Addons && window.Addons.overlayOpen())
        || !!state.suppressAutoPeekRestore;   // v0.10.3: 상세 페이지로 들어가는 중에는 접지 않는다
      // v0.10.14: 자동 = '보여 줄 것이 있으면 열고, 없어지면 닫는다'. 사용자가 직접 확장해 둔 경우도 같다
      // (전에는 자동으로 연 것만 닫아, 한 번 손으로 열면 사실상 수동이 됐다). 닫는 시점은 선택이 풀려
      // 보여 주던 것이 사라지는 순간뿐 — 아무것도 고르지 않은 채 확장만 한 경우 바로 닫지 않는다.
      if (!keepForSearch && prevSelectionCount > 0 && state.rightSidebarStage === 1) {
        const origStage = state.isRightSidebarAutoPeeking ? (state.prevRightSidebarStageBeforeAutoPeek || 2) : 2;
        state.isRightSidebarAutoPeeking = false;
        state.prevRightSidebarStageBeforeAutoPeek = null;
        if (typeof setRightSidebarStage === 'function') {
          setRightSidebarStage(origStage, true, false);
        }
      }
    }
  }

  // Stage 1 우측 사이드바 서지 인스펙터 실시간 동기화
  if (typeof renderRightSidebarInspector === 'function') {
    renderRightSidebarInspector();
  }
  window.dispatchEvent(new CustomEvent('paperdana:selection_change'));
}

function renderFabarMarkerPopover() {
  const pop = dom.fabarMarkerPopover || document.getElementById('fabarMarkerPopover');
  if (!pop) return;
  const markers = ['star', 'heart', 'circle', 'cross', 'check'];
  let html = '';
  markers.forEach(m => {
    const label = getMarkerLabel(m);
    const defaultName = getMarkerName(m);
    const displayTitle = getMarkerLabel(m);
    const svgIcon = getMarkerSvg(m, '', 14);
    html += `
      <button type="button" class="fabar-popover-item" data-marker="${m}">
        <span class="popover-marker-icon ${m}">${svgIcon}</span>
        <span>${escapeHtml(displayTitle)}</span>
      </button>
    `;
  });
  html += `
    <div class="fabar-popover-divider"></div>
    <button type="button" class="fabar-popover-item popover-item-danger" data-marker="clear">
      <span class="popover-marker-icon marker-spacer"></span>
      <span>마커 모두 해제</span>
    </button>
  `;
  pop.innerHTML = html;
}

function renderCardContextMenuMarkers() {
  const container = document.getElementById('contextSubmenuMarkers');
  if (!container) return;
  const markers = [
    { key: 'star', shortcut: '1' },
    { key: 'heart', shortcut: '2' },
    { key: 'circle', shortcut: '3' },
    { key: 'cross', shortcut: '4' },
    { key: 'check', shortcut: '5' }
  ];
  let html = '';
  markers.forEach(({ key: m, shortcut }) => {
    const displayTitle = getMarkerLabel(m);
    const svgIcon = getMarkerSvg(m, '', 14);
    html += `
      <button type="button" class="context-menu-item" data-action="marker-${m}">
        <span class="popover-marker-icon ${m}">${svgIcon}</span>
        <span class="context-item-label">${escapeHtml(displayTitle)}</span>
        <span class="context-menu-shortcut">${shortcut}</span>
      </button>
    `;
  });
  html += `
    <div class="context-menu-divider"></div>
    <button type="button" class="context-menu-item item-danger" data-action="marker-clear">
      <span class="popover-marker-icon marker-spacer"></span>
      <span class="context-item-label">마커 모두 해제</span>
    </button>
  `;
  container.innerHTML = html;
}

function openCardContextMenu(x, y) {
  const menu = dom.cardContextMenu || document.getElementById('cardContextMenu');
  if (!menu) return;
  renderCardContextMenuMarkers();
  if (window.PaperdanaShareTransfer && typeof window.PaperdanaShareTransfer.syncMenuVisibility === 'function') {
    window.PaperdanaShareTransfer.syncMenuVisibility();
  }

  const isSingle = (state.selectedPaperIds.size === 1);
  const singleSecs = menu.querySelectorAll('.context-menu-single-only');
  singleSecs.forEach(sec => {
    sec.style.display = isSingle ? 'flex' : 'none';
  });

  const multiSecs = menu.querySelectorAll('.context-menu-multi-only');
  multiSecs.forEach(sec => {
    sec.style.display = isSingle ? 'none' : 'flex';
  });

  const markerLabel = document.getElementById('contextMenuItemMarkerText');
  if (markerLabel) {
    markerLabel.textContent = isSingle ? '마커 변경' : '마커 일괄 변경';
  }

  const collsLabel = document.getElementById('contextMenuCollectionsText');
  if (collsLabel) {
    collsLabel.textContent = isSingle ? '컬렉션 지정' : '컬렉션 일괄 지정';
  }

  const countText = dom.contextMenuSelectedCount || document.getElementById('contextMenuSelectedCount');
  if (countText) {
    countText.textContent = isSingle ? '1편 선택됨' : `${state.selectedPaperIds.size}편 선택됨`;
  }

  // Sync state.selectedPaper when single item is selected
  if (isSingle) {
    const singleId = Array.from(state.selectedPaperIds)[0];
    const singlePaper = (state.papers || []).find(p => p.id === singleId);
    if (singlePaper) state.selectedPaper = singlePaper;
  }

  const cleanBtn = dom.contextMenuCleanMissing || document.getElementById('contextMenuCleanMissing');
  const cleanText = dom.contextMenuCleanMissingText || document.getElementById('contextMenuCleanMissingText');
  const currentPapers = state.papers || [];
  const missingCount = currentPapers.filter(p => state.selectedPaperIds.has(p.id) && p.is_missing).length;
  const canSoftDelete = (typeof PaperdanaCore !== 'undefined' && typeof PaperdanaCore.hasCapability === 'function')
    ? PaperdanaCore.hasCapability('soft_delete')
    : true;
  if (cleanBtn) {
    if (missingCount > 0 && canSoftDelete) {
      cleanBtn.style.display = 'flex';
      if (cleanText) cleanText.textContent = `서가에서 정리 (${missingCount}편)`;
    } else {
      cleanBtn.style.display = 'none';
    }
  }

  if (window.ContextMenu && typeof window.ContextMenu.open === 'function') {
    window.ContextMenu.open(menu, { x, y, placement: 'cursor' });
  } else {
    menu.hidden = false;
    menu.style.display = '';
    const menuWidth = menu.offsetWidth || 200;
    const menuHeight = menu.offsetHeight || (isSingle ? 380 : 250);
    const clampedX = Math.max(8, Math.min(window.innerWidth - menuWidth - 8, x));
    const clampedY = Math.max(8, Math.min(window.innerHeight - menuHeight - 8, y));
    menu.style.left = `${clampedX}px`;
    menu.style.top = `${clampedY}px`;
  }
}

function closeCardContextMenu() {
  const menu = dom.cardContextMenu || document.getElementById('cardContextMenu');
  if (window.ContextMenu && typeof window.ContextMenu.close === 'function') {
    window.ContextMenu.close(menu);
  } else if (menu) {
    menu.hidden = true;
    menu.style.display = '';
  }
}

function toggleFabarMarkerPopover() {
  const pop = dom.fabarMarkerPopover || document.getElementById('fabarMarkerPopover');
  if (!pop) return;
  if (pop.style.display === 'none' || !pop.style.display) {
    if (window.ContextMenu && typeof window.ContextMenu.closeAll === 'function') {
      window.ContextMenu.closeAll();
    }
    renderFabarMarkerPopover();
    pop.style.display = 'flex';
  } else {
    pop.style.display = 'none';
  }
}

function closeFabarMarkerPopover() {
  const pop = dom.fabarMarkerPopover || document.getElementById('fabarMarkerPopover');
  if (pop) pop.style.display = 'none';
}

async function handleBulkMarker(marker) {
  if (state.selectedPaperIds.size === 0) return;
  const ids = Array.from(state.selectedPaperIds);
  closeFabarMarkerPopover();
  closeCardContextMenu();

  // 스마트 토글: 선택된 모든 논문에 해당 마커가 이미 부착되어 있다면 해제(0), 아니면 부착(1)
  const markerPropMap = {
    star: 'is_starred',
    heart: 'is_favorite',
    favorite: 'is_favorite',
    check: 'is_checked',
    circle: 'is_circle',
    cross: 'is_cross'
  };

  let targetValue = 1;
  const prop = markerPropMap[marker];
  if (marker === 'clear') {
    targetValue = 0;
  } else if (prop) {
    const selectedPapers = (state.papers || []).filter(p => state.selectedPaperIds.has(p.id));
    const allHaveMarker = selectedPapers.length > 0 && selectedPapers.every(p => Boolean(p[prop]));
    targetValue = allHaveMarker ? 0 : 1;
  }

  try {
    const res = await fetch('/api/papers/bulk/markers', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ paper_ids: ids, marker, value: targetValue })
    });
    if (!res.ok) throw new Error('마커 변경 실패');
    const data = await res.json();
    const actionDesc = (marker === 'clear' || targetValue === 0) ? '마커 해제' : '마커 적용';
    showToast(`${ids.length}편 ${actionDesc} 완료`, 'success');

    const markerFilterActive = state.selectedMarkers && state.selectedMarkers.size > 0;
    if (markerFilterActive) {
      await loadPapers();
    } else {
      // 마커 필터 꺼짐: 전체 재조회에 의한 화면 번쩍임 없이 해당 카드들의 마커만 부분 패치
      const pMap = new Map((state.papers || []).map(p => [p.id, p]));
      ids.forEach(id => {
        const p = pMap.get(id);
        if (!p) return;
        if (marker === 'clear') {
          p.is_starred = 0;
          p.is_favorite = 0;
          p.is_checked = 0;
          p.is_circle = 0;
          p.is_cross = 0;
        } else if (prop) {
          p[prop] = targetValue;
        }

        if (state.selectedPaper && state.selectedPaper.id === id) {
          if (marker === 'clear') {
            state.selectedPaper.is_starred = 0;
            state.selectedPaper.is_favorite = 0;
            state.selectedPaper.is_checked = 0;
            state.selectedPaper.is_circle = 0;
            state.selectedPaper.is_cross = 0;
          } else if (prop) {
            state.selectedPaper[prop] = targetValue;
          }
        }

        if (typeof updateCardMarkersInGrid === 'function') {
          updateCardMarkersInGrid(id, p);
        }
      });

      if (state.selectedPaper && ids.includes(state.selectedPaper.id) && dom) {
        const modalBtnMap = {
          star: dom.toggleStarBtn,
          heart: dom.toggleHeartBtn,
          check: dom.toggleCheckBtn,
          circle: dom.toggleCircleBtn,
          cross: dom.toggleCrossBtn
        };
        if (marker === 'clear') {
          Object.values(modalBtnMap).forEach(btn => { if (btn) btn.classList.remove('active'); });
        } else if (modalBtnMap[marker]) {
          modalBtnMap[marker].classList.toggle('active', targetValue === 1);
        }
      }
    }
  } catch (err) {
    showToast('마커 일괄 변경 중 오류 발생', 'error');
    console.error(err);
  }
}

async function handleBulkTrash() {
  if (state.selectedPaperIds.size === 0) return;
  const ids = Array.from(state.selectedPaperIds);
  closeCardContextMenu();

  openSystemConfirmModal({
    title: '선택된 논문 휴지통 이동',
    subtitle: '',
    body: `선택한 <strong>${ids.length}편</strong>을 휴지통으로 옮길까요? 휴지통에서 복구할 수 있습니다.`,
    confirmText: '휴지통 이동',
    confirmClass: 'btn-danger',
    onConfirm: async () => {
      try {
        const res = await fetch('/api/papers/bulk/trash', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ paper_ids: ids })
        });
        if (!res.ok) throw new Error('휴지통 이동 실패');
        if (typeof window.invalidateReaderFrame === 'function') {
          ids.forEach(pid => window.invalidateReaderFrame(pid, { closeTabs: true }));
        }
        showToast(`${ids.length}편 휴지통 이동 완료`, 'success');
        clearCardSelection();
        await loadPapers();
        await loadCollections();
        await loadStats();
        if (typeof loadTrashPapers === 'function') loadTrashPapers();
      } catch (err) {
        showToast('휴지통 일괄 이동 중 오류 발생', 'error');
        console.error(err);
      }
    }
  });
}

async function handleBulkCleanMissing() {
  if (state.selectedPaperIds.size === 0) return;
  const ids = Array.from(state.selectedPaperIds);
  const currentPapers = state.papers || [];
  const missingPapers = currentPapers.filter(p => state.selectedPaperIds.has(p.id) && p.is_missing);
  if (missingPapers.length === 0) return;
  const missingCount = missingPapers.length;
  closeCardContextMenu();

  openSystemConfirmModal({
    title: '누락된 논문 서가에서 일괄 정리',
    subtitle: '',
    body: `원본 PDF가 없는 <strong>${missingCount}편</strong>을 서가에서 치울까요?`,
    confirmText: '서가에서 정리',
    confirmClass: 'btn-warning',
    onConfirm: async () => {
      try {
        const res = await fetch('/api/papers/bulk/clean-missing', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ paper_ids: ids })
        });
        if (!res.ok) throw new Error('서가 정리 실패');
        if (typeof window.invalidateReaderFrame === 'function') {
          missingPapers.forEach(p => window.invalidateReaderFrame(p.id, { closeTabs: true }));
        }
        showToast(`누락 논문 ${missingCount}편 정리 완료`, 'success');
        clearCardSelection();
        await loadPapers();
        await loadCollections();
        await loadStats();
      } catch (err) {
        showToast('서가 정리 중 오류 발생', 'error');
        console.error(err);
      }
    }
  });
}

async function handleBulkAddPapersToCollection(paperIds, colId, colName) {
  if (!paperIds || paperIds.length === 0) return;
  try {
    const res = await fetch(`/api/collections/${colId}/papers/bulk`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ paper_ids: paperIds })
    });
    if (!res.ok) throw new Error('컬렉션 추가 실패');
    showToast(`${paperIds.length}편 '${colName}' 컬렉션 추가 완료`, 'success');
    clearCardSelection();
    await loadCollections();
    await loadPapers();
  } catch (err) {
    showToast('컬렉션 일괄 추가 중 오류 발생', 'error');
    console.error(err);
  }
}

async function handleBulkDropToUncategorized(paperIds) {
  if (!paperIds || paperIds.length === 0) return;
  try {
    const res = await fetch('/api/collections/uncategorized/papers/bulk', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ paper_ids: paperIds })
    });
    if (!res.ok) throw new Error('컬렉션 일괄 해제 실패');
    showToast(`${paperIds.length}편 컬렉션 해제 완료`, 'success');
    clearCardSelection();
    await loadCollections();
    await loadPapers();
  } catch (err) {
    showToast('컬렉션 일괄 해제 중 오류 발생', 'error');
    console.error(err);
  }
}



/* ==========================================================================
   Initialize Multi-Select, Bulk Action Listeners, and New Feature Wiring
   ========================================================================== */
function initMultiSelectAndBulkActions() {
  // 1. FABar Buttons
  const btnSelectAll = dom.btnFabarSelectAll || document.getElementById('btnFabarSelectAll');
  if (btnSelectAll) btnSelectAll.addEventListener('click', selectAllCards);

  const btnDeselect = dom.btnFabarDeselect || document.getElementById('btnFabarDeselect');
  if (btnDeselect) btnDeselect.addEventListener('click', clearCardSelection);

  // FABar Primary: 더블클릭 옵션과 상호보완 (dblclick=read -> 상세 보기, dblclick=detail -> 바로 읽기)
  const btnFabarView = dom.btnFabarView || document.getElementById('btnFabarView');
  if (btnFabarView) {
    btnFabarView.addEventListener('click', async () => {
      if (state.selectedPaperIds && state.selectedPaperIds.size === 1) {
        const id = Array.from(state.selectedPaperIds)[0];
        const dblAction = (typeof window.getShelfDblclickAction === 'function')
          ? window.getShelfDblclickAction()
          : 'read';
        if (dblAction === 'read') {
          if (typeof openDetailModal === 'function') {
            openDetailModal(id);
          }
          return;
        }
        let paper = (state.papers || []).find(p => p.id === id);
        if (paper) {
          if (typeof ensureFullPaperLoaded === 'function') {
            paper = await ensureFullPaperLoaded(paper);
          }
          openReaderModal(paper);
        }
      }
    });
  }

  // FABar: 서지정보 수정 (단일 선택 시 단일 모달, 다수 선택 시 일괄 수정 모달)
  const btnFabarEditMeta = dom.btnFabarEditMeta || document.getElementById('btnFabarEditMeta');
  if (btnFabarEditMeta) {
    btnFabarEditMeta.addEventListener('click', () => {
      const targetIds = state.selectedPaperIds ? Array.from(state.selectedPaperIds) : [];
      if (targetIds.length === 1) {
        const paper = (state.papers || []).find(p => p.id === targetIds[0]);
        if (paper) openEditMetaModal(paper);
      } else if (targetIds.length > 1) {
        openBulkEditMetaModal();
      }
    });
  }

  // FABar: 파일명 변경 (단일 선택 시 단일 모달, 다수 선택 시 일괄 변경 모달)
  const btnFabarRenameFile = dom.btnFabarRenameFile || document.getElementById('btnFabarRenameFile');
  if (btnFabarRenameFile) {
    btnFabarRenameFile.addEventListener('click', () => {
      const targetIds = state.selectedPaperIds ? Array.from(state.selectedPaperIds) : [];
      if (targetIds.length === 1) {
        openRenameModal(targetIds[0]);
      } else if (targetIds.length > 1) {
        openBulkRenameModal();
      }
    });
  }

  // FABar: 컬렉션 지정 (단일/다수 공통 모달)
  const btnFabarManageColls = dom.btnFabarManageColls || document.getElementById('btnFabarManageColls');
  if (btnFabarManageColls) {
    btnFabarManageColls.addEventListener('click', () => {
      openPaperCollsModal();
    });
  }

  // FABar: 서지정보 복사 (단일/다수 공통)
  const btnFabarCopyBiblio = dom.btnFabarCopyBiblio || document.getElementById('btnFabarCopyBiblio');
  if (btnFabarCopyBiblio) {
    btnFabarCopyBiblio.addEventListener('click', () => copySelectedPapersBiblio(false));
  }

  // FABar: 서지정보 복사 - 한컴 겹낫표 (단일/다수 공통)
  const btnFabarCopyBiblioHwp = dom.btnFabarCopyBiblioHwp || document.getElementById('btnFabarCopyBiblioHwp');
  if (btnFabarCopyBiblioHwp) {
    btnFabarCopyBiblioHwp.addEventListener('click', () => copySelectedPapersBiblio(true));
  }

  const btnMarker = dom.btnFabarMarker || document.getElementById('btnFabarMarker');
  if (btnMarker) {
    btnMarker.addEventListener('click', (e) => {
      e.stopPropagation();
      toggleFabarMarkerPopover();
    });
  }

  const markerPopover = dom.fabarMarkerPopover || document.getElementById('fabarMarkerPopover');
  if (markerPopover) {
    markerPopover.addEventListener('click', (e) => {
      const btn = e.target.closest('.fabar-popover-item');
      if (!btn) return;
      const marker = btn.getAttribute('data-marker');
      if (marker) handleBulkMarker(marker);
    });
  }

  const btnTrash = dom.btnFabarTrash || document.getElementById('btnFabarTrash');
  if (btnTrash) btnTrash.addEventListener('click', handleBulkTrash);

  const btnCleanMissing = dom.btnFabarCleanMissing || document.getElementById('btnFabarCleanMissing');
  if (btnCleanMissing) btnCleanMissing.addEventListener('click', handleBulkCleanMissing);

  // 2. Context Menu Actions
  const contextMenu = dom.cardContextMenu || document.getElementById('cardContextMenu');
  if (contextMenu) {
    contextMenu.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-action]');
      if (!btn) return;
      const action = btn.getAttribute('data-action');
      if (!action) return;

      const paper = (state.currentView === 'detail' && state.selectedPaper)
        ? state.selectedPaper
        : ((state.papers || []).find(p => state.selectedPaperIds.has(p.id)) || state.selectedPaper);
      if (paper) {
        state.selectedPaper = paper;
      }

      const hasCap = (cap) => (typeof PaperdanaCore !== 'undefined' && typeof PaperdanaCore.hasCapability === 'function')
        ? PaperdanaCore.hasCapability(cap)
        : true;

      if (action === 'read-online') {
        if (paper) {
          (async () => {
            let fullPaper = paper;
            if (typeof ensureFullPaperLoaded === 'function') {
              fullPaper = await ensureFullPaperLoaded(paper);
            }
            openReaderModal(fullPaper);
          })();
        }
      } else if (action === 'open-detail') {
        if (paper && typeof openDetailModal === 'function') {
          openDetailModal(paper.id);
        }
      } else if (action === 'edit-meta') {
        if (hasCap('edit_biblio') && paper) openEditMetaModal(paper);
      } else if (action === 'rename-file') {
        if (hasCap('edit_biblio') && paper) openRenameModal(paper.id);
      } else if (action === 'addon') {
        // 추가 기능 입구 (v0.10.33): 명세 entries.context_menu 로 addons.js 가 그린 항목
        const selectedIds = (state.selectedPaperIds && state.selectedPaperIds.size > 0)
          ? Array.from(state.selectedPaperIds)
          : (paper ? [paper.id] : []);
        if (selectedIds.length && window.Addons) {
          window.Addons.launch(btn.getAttribute('data-addon-launch'), {
            paperId: selectedIds[0],
            paperIds: selectedIds,
            source: 'context_menu',
          });
        }
      } else if (action === 'copy-biblio') {
        if (paper) handleCopyBiblio(false);
      } else if (action === 'copy-biblio-hwp') {
        if (paper) handleCopyBiblio(true);
      } else if (action === 'share-copy-files' || action === 'share-native' || action === 'share-email' || action === 'share-reveal' || action === 'share-qr') {
        const selectedIds = (state.selectedPaperIds && state.selectedPaperIds.size > 0)
          ? Array.from(state.selectedPaperIds)
          : (paper ? [paper.id] : []);
        const st = window.PaperdanaShareTransfer;
        if (selectedIds.length > 0 && st) {
          const target = { paperIds: selectedIds };
          if (action === 'share-copy-files') st.copyFiles(target);
          else if (action === 'share-native') st.nativeShare(target);
          else if (action === 'share-email') st.composeEmail(target);
          else if (action === 'share-reveal') st.revealFiles(target);
          else if (action === 'share-qr') st.openQrTransfer(target);
        }
      } else if (action === 'download-pdf') {
        if (hasCap('export_library') && paper) {
          if (paper.is_missing) {
            showToast('원본 파일이 없어 다운로드 불가', 'warning');
          } else {
            PaperdanaCore.downloadApiFile(`/api/papers/${paper.id}/download`, {
              fallbackFilename: paper.filename || `paper_${paper.id}.pdf`
            });
          }
        }
      } else if (action === 'download-bundle') {
        if (hasCap('export_library') && paper) {
          if (paper.is_missing) {
            showToast('PDF 누락: 서지·메모·문서만 패키징 다운로드', 'warning');
          }
          PaperdanaCore.downloadApiFile(`/api/papers/${paper.id}/bundle`, {
            fallbackFilename: `paper_${paper.id}_package.zip`
          });
        }
      } else if (action === 'transfer-paper') {
        if (hasCap('system_admin') && paper && typeof window.openTransferModal === 'function') {
          window.openTransferModal({ paperIds: [paper.id] });
        }
      } else if (action === 'bulk-download-pdf') {
        if (hasCap('export_library')) handleBulkDownloadPapers('pdf');
      } else if (action === 'bulk-download-package') {
        if (hasCap('export_library')) handleBulkDownloadPapers('package');
      } else if (action === 'bulk-transfer-papers') {
        if (hasCap('system_admin')) {
          const ids = state.selectedPaperIds ? Array.from(state.selectedPaperIds) : [];
          if (ids.length > 0 && typeof window.openTransferModal === 'function') {
            window.openTransferModal({ paperIds: ids });
          }
        }
      } else if (action === 'manage-collections') {
        if (hasCap('edit_biblio')) openPaperCollsModal();
      } else if (action === 'bulk-edit-meta') {
        if (hasCap('edit_biblio')) openBulkEditMetaModal();
      } else if (action === 'bulk-rename') {
        if (hasCap('edit_biblio')) openBulkRenameModal();
      } else if (action.startsWith('marker-')) {
        if (hasCap('edit_biblio')) {
          const marker = action.replace('marker-', '');
          handleBulkMarker(marker);
        }
      } else if (action === 'trash') {
        if (hasCap('soft_delete')) handleBulkTrash();
      } else if (action === 'clean-missing') {
        if (hasCap('soft_delete')) handleBulkCleanMissing();
      } else if (action === 'deselect') {
        clearCardSelection();
      }
      closeCardContextMenu();
    });
  }

  // 3. Global Click & Keyboard Dismiss
  if (window.ContextMenu && typeof window.ContextMenu.registerPopoverCloser === 'function') {
    window.ContextMenu.registerPopoverCloser(closeFabarMarkerPopover);
  }

  window.addEventListener('click', (e) => {
    // If clicked outside marker popover, close it
    if (markerPopover && !e.target.closest('.fabar-dropdown-wrap')) {
      closeFabarMarkerPopover();
    }
  });

  window.addEventListener('keydown', async (e) => {
    // 1. Esc Key
    if (e.key === 'Escape') {
      if (e._modalDismissed) {
        return;
      }
      const libModal = dom.libraryModalBackdrop || document.getElementById('libraryModalBackdrop');
      if (libModal && (libModal.classList.contains('active') || libModal.style.display !== 'none')) {
        if (typeof closeLibraryModal === 'function') closeLibraryModal();
        else {
          libModal.style.display = 'none';
          libModal.classList.remove('active');
        }
        return;
      }
      const dupModal = document.getElementById('modalDuplicateHashes');
      if (dupModal && dupModal.classList.contains('active')) {
        closeDuplicateModal();
        return;
      }
      if (document.querySelector('.modal-backdrop.active')) {
        return;
      }
      closeFabarMarkerPopover();
      if (dom.searchFilterFAB && dom.searchFilterFAB.classList.contains('active')) {
        dom.searchFilterFAB.classList.remove('active');
        dom.btnFabSearchTrigger?.classList.remove('open');
      }
      if (state.selectedPaperIds && state.selectedPaperIds.size > 0) {
        clearCardSelection();
      }
      return;
    }

    // 1-b. Block shelf/detail shortcuts while any context menu is open
    if (window.ContextMenu && typeof window.ContextMenu.isOpen === 'function' && window.ContextMenu.isOpen()) {
      return;
    }

    // 2. Typing check: ignore single-key shortcuts when typing in inputs/textareas
    const activeEl = document.activeElement;
    const isTyping = activeEl && (
      ['INPUT', 'TEXTAREA', 'SELECT'].includes(activeEl.tagName) ||
      activeEl.isContentEditable ||
      Boolean(activeEl.closest('[contenteditable="true"]'))
    );

    const isMac = navigator.platform && navigator.platform.toUpperCase().indexOf('MAC') >= 0;
    const cmdOrCtrl = isMac ? e.metaKey : e.ctrlKey;
    const isSwapped = localStorage.getItem('paperdana_swap_citation_shortcuts') === 'true';

    // 0. Edit Metadata Modal Active Shortcuts (Ctrl+S: Save, Ctrl+D: Reset, Ctrl+G: Lookup)
    const editModalEl = dom.editMetaModal || document.getElementById('editMetaModal');
    if (editModalEl && editModalEl.classList.contains('active')) {
      const isS = e.key === 's' || e.key === 'S' || e.code === 'KeyS';
      const isD = e.key === 'd' || e.key === 'D' || e.code === 'KeyD';
      const isG = e.key === 'g' || e.key === 'G' || e.code === 'KeyG';
      if (cmdOrCtrl && isS) {
        e.preventDefault();
        e.stopPropagation();
        handleSaveMetadata();
        return;
      }
      if (cmdOrCtrl && isD) {
        e.preventDefault();
        e.stopPropagation();
        handleResetEditMeta();
        return;
      }
      if (cmdOrCtrl && isG) {
        e.preventDefault();
        e.stopPropagation();
        if (typeof handleAutoLookup === 'function') {
          handleAutoLookup();
        } else if (dom.btnAutoLookup) {
          dom.btnAutoLookup.click();
        }
        return;
      }
    }

    // 0-0b. Global Sidebar Toggle Shortcuts
    // - [ / ] (입력칸 밖) · Ctrl+[ / Ctrl+] (전역): 확장 ↔ 미니 토글
    // - Shift+[ / Shift+] (입력칸 밖) · Ctrl+Shift+[ / Ctrl+Shift+] (전역): 완전 숨김(Stage 3) 토글
    // PDF 리더 막 진입 직후(부모 창 포커스 상태)에서도 즉시 동작하도록 isReaderOpen 가드보다 앞에서 처리한다.
    const isSidebarBracketLeft = (e.code === 'BracketLeft' || e.key === '[' || e.key === '{');
    const isSidebarBracketRight = (e.code === 'BracketRight' || e.key === ']' || e.key === '}');
    if ((isSidebarBracketLeft || isSidebarBracketRight) && !e.altKey) {
      const hasOpenModal = document.querySelector('.modal-backdrop.active, .modal-backdrop[style*="flex"], .modal-backdrop[style*="display: flex"], .modal-backdrop[style*="display: block"]');
      if (!hasOpenModal && (cmdOrCtrl || (!isTyping && !e.ctrlKey && !e.metaKey))) {
        e.preventDefault();
        e.stopPropagation();
        if (e.shiftKey) {
          if (isSidebarBracketLeft && typeof window.toggleLeftSidebarHiddenShortcut === 'function') {
            window.toggleLeftSidebarHiddenShortcut();
          } else if (isSidebarBracketRight && typeof window.toggleRightSidebarHiddenShortcut === 'function') {
            window.toggleRightSidebarHiddenShortcut();
          }
        } else {
          if (isSidebarBracketLeft && typeof window.toggleLeftSidebarShortcut === 'function') {
            window.toggleLeftSidebarShortcut();
          } else if (isSidebarBracketRight && typeof window.toggleRightSidebarShortcut === 'function') {
            window.toggleRightSidebarShortcut();
          }
        }
        return;
      }
    }

    // 0-1. Integrated PDF Reader View Active Shortcuts
    // 리더 뷰는 배경 뷰이므로 위에 팝업 모달(.modal-backdrop.active)이 열려 있으면 모달에 단축키를 양보한다.
    const blockingModalAboveReader = Array.from(document.querySelectorAll('.modal-backdrop.active')).some((m) => {
      return m.style.display !== 'none';
    });
    const isReaderOpen = !blockingModalAboveReader && (
      typeof window.isPdfReaderActive === 'function' ? window.isPdfReaderActive() : false
    );
    if (isReaderOpen) {
      if (e.key === 'Escape' || e.code === 'Escape') {
        e.preventDefault();
        // 연구 및 메모 입력 흐름 보호: PDF 리더가 열려있을 때는 Esc 키로 닫히지 않음
        return;
      }
      const isM = e.key === 'm' || e.key === 'M' || e.code === 'KeyM';
      const isS = e.key === 's' || e.key === 'S' || e.code === 'KeyS';
      const isE = e.key === 'e' || e.key === 'E' || e.code === 'KeyE';
      const isC = e.key === 'c' || e.key === 'C' || e.code === 'KeyC';

      if (cmdOrCtrl && e.shiftKey && isC) {
        e.preventDefault();
        e.stopPropagation();
        const isSwapped = localStorage.getItem('paperdana_swap_citation_shortcuts') === 'true';
        copySelectedPapersBiblio(isSwapped ? true : false);
        return;
      }
      if (cmdOrCtrl && e.altKey && isC) {
        e.preventDefault();
        e.stopPropagation();
        const isSwapped = localStorage.getItem('paperdana_swap_citation_shortcuts') === 'true';
        copySelectedPapersBiblio(isSwapped ? false : true);
        return;
      }

      const isV = e.key === 'v' || e.key === 'V' || e.code === 'KeyV';
      if (cmdOrCtrl && e.shiftKey && isV) {
        e.preventDefault();
        e.stopPropagation();
        insertCurrentPageCitationTag(dom.readerNotesTextarea);
        return;
      }

      if (cmdOrCtrl && isS) {
        e.preventDefault();
        saveCurrentReaderActiveNotesImmediate();
        triggerPdfSaveFromViewer();
        return;
      }
      if (cmdOrCtrl && isM) {
        e.preventDefault();
        toggleReaderNotes();
        return;
      }
      if (cmdOrCtrl && isE) {
        e.preventDefault();
        toggleReaderNotesMode();
        return;
      }
      if (!isTyping && !e.ctrlKey && !e.metaKey && !e.altKey) {
        if (isM) {
          e.preventDefault();
          toggleReaderNotes();
          return;
        }
        if (e.key === 'f' || e.key === 'F' || e.code === 'KeyF') {
          e.preventDefault();
          toggleReaderFullscreen();
          return;
        }
      }
      // FE-P1-03: PDF 리더가 열려 있는 동안에는 하위 서가/상세 단일 키 단축키로 통과하지 않음
      return;
    }

    // 0-2. Collection Detail View Notes Shortcuts (Ctrl+S, Ctrl+E, Ctrl+Enter, Ctrl+Shift+V)
    const isColDetailActive = (state.currentView === 'collection');
    if (isColDetailActive && !isReaderOpen && (!editModalEl || !editModalEl.classList.contains('active'))) {
      const isS = e.key === 's' || e.key === 'S' || e.code === 'KeyS';
      const isE = e.key === 'e' || e.key === 'E' || e.code === 'KeyE';
      const isEnter = e.key === 'Enter' || e.code === 'Enter';
      const isV = e.key === 'v' || e.key === 'V' || e.code === 'KeyV';

      if (cmdOrCtrl && e.shiftKey && isV) {
        e.preventDefault();
        e.stopPropagation();
        const colTa = document.getElementById('colDetailNotesInput');
        if (colTa) insertCurrentPageCitationTag(colTa);
        return;
      }
      if (cmdOrCtrl && isE) {
        e.preventDefault();
        e.stopPropagation();
        if (typeof window.toggleCollectionDetailNotesMode === 'function') {
          window.toggleCollectionDetailNotesMode();
        }
        return;
      }
      if (cmdOrCtrl && (isS || isEnter)) {
        e.preventDefault();
        e.stopPropagation();
        if (typeof window.saveAndPreviewCollectionDetailNotes === 'function') {
          await window.saveAndPreviewCollectionDetailNotes();
        }
        return;
      }
    }

    // 0-3. Paper Detail View Notes Shortcuts (Ctrl+S, Ctrl+E, Ctrl+Enter, Ctrl+Shift+V)
    const detailViewEl = dom.paperDetailView || document.getElementById('paperDetailView');
    const isDetailViewActive = (state.currentView === 'detail') || (detailViewEl && detailViewEl.style.display !== 'none');
    if (isDetailViewActive && !isReaderOpen && (!editModalEl || !editModalEl.classList.contains('active'))) {
      const isS = e.key === 's' || e.key === 'S' || e.code === 'KeyS';
      const isE = e.key === 'e' || e.key === 'E' || e.code === 'KeyE';
      const isEnter = e.key === 'Enter' || e.code === 'Enter';
      const isV = e.key === 'v' || e.key === 'V' || e.code === 'KeyV';

      if (cmdOrCtrl && e.shiftKey && isV) {
        e.preventDefault();
        e.stopPropagation();
        insertCurrentPageCitationTag(dom.notesInput);
        return;
      }

      if (cmdOrCtrl && isE) {
        e.preventDefault();
        e.stopPropagation();
        setDetailNotesMode(detailNotesMode === 'edit' ? 'preview' : 'edit');
        return;
      }

      if (cmdOrCtrl && (isS || isEnter)) {
        e.preventDefault();
        e.stopPropagation();
        if (detailNotesDebounceTimer) clearTimeout(detailNotesDebounceTimer);
        await saveDetailNotesImmediate();
        setDetailNotesMode('preview');
        return;
      }
    }

    // Ctrl+A / Cmd+A: Select all cards (Shelf/Library view only; ignored if typing in inputs/textareas or modals open)
    if (cmdOrCtrl && !e.shiftKey && !e.altKey && (e.key === 'a' || e.key === 'A' || e.code === 'KeyA')) {
      if (!isTyping) {
        const isLibraryActive = (state.currentView === 'library') || (!state.currentView && dom.libraryView && dom.libraryView.classList.contains('active'));
        const hasOpenModal = document.querySelector('.modal-backdrop.active, .modal-backdrop[style*="flex"]');
        if (isLibraryActive && !hasOpenModal && !isReaderOpen) {
          e.preventDefault();
          selectAllCards();
          return;
        }
      }
    }

    // 3. Ctrl+Shift+C / Cmd+Shift+C: Copy Bibliographic Info (Detail view or papers selected on shelf)
    if (cmdOrCtrl && e.shiftKey && (e.key === 'C' || e.key === 'c')) {
      const detailModal = document.getElementById('paperDetailView');
      const isDetailOpen = (state.currentView === 'detail') || (detailModal && detailModal.style.display !== 'none');
      const hasSelection = (state.selectedPaperIds && state.selectedPaperIds.size > 0);
      if (isDetailOpen || hasSelection) {
        e.preventDefault();
        copySelectedPapersBiblio(isSwapped ? true : false);
        return;
      }
    }

    // 4. Ctrl+Alt+C / Cmd+Option+C: Copy Bibliographic Info (Hancom quotes) (Detail view or papers selected on shelf)
    if (cmdOrCtrl && e.altKey && (e.key === 'C' || e.key === 'c' || e.code === 'KeyC')) {
      const detailModal = document.getElementById('paperDetailView');
      const isDetailOpen = (state.currentView === 'detail') || (detailModal && detailModal.style.display !== 'none');
      const hasSelection = (state.selectedPaperIds && state.selectedPaperIds.size > 0);
      if (isDetailOpen || hasSelection) {
        e.preventDefault();
        copySelectedPapersBiblio(isSwapped ? false : true);
        return;
      }
    }

    // Single key shortcuts check: skip if typing, modifier keys pressed, or any modal is open
    if (isTyping) return;
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    if (document.querySelector('.modal-backdrop.active, .modal-backdrop[style*="flex"], .modal-backdrop[style*="display: flex"], .modal-backdrop[style*="display: block"]')) {
      return;
    }

    // 5. ? (Shift + /): Toggle Comprehensive Help View (Shortcuts Tab)
    if (e.key === '?') {
      e.preventDefault();
      if (state.currentView === 'help') {
        if (typeof handleExitHelpView === 'function') handleExitHelpView();
      } else if (typeof openHelpView === 'function') {
        openHelpView('shortcuts');
      }
      return;
    }

    // Theme toggle (T) - Available on Shelf, Settings, Detail
    if (e.key === 't' || e.key === 'T') {
      e.preventDefault();
      toggleThemeShortcut();
      return;
    }

    // View Layout toggle (L: Card <-> List) - Available across views
    if (e.key === 'l' || e.key === 'L') {
      e.preventDefault();
      toggleLayoutShortcut();
      return;
    }

    // Card size cycle (; : Small -> Medium -> Large -> XLarge -> Small)
    if (e.key === ';' || e.code === 'Semicolon') {
      const hasAnyModal = document.querySelector('.modal-backdrop.active, .modal-backdrop[style*="flex"], .modal-backdrop[style*="display: flex"], .modal-backdrop[style*="display: block"]');
      if (!hasAnyModal && (state.currentView === 'library' || !state.currentView)) {
        e.preventDefault();
        cycleCardSizeShortcut();
        return;
      }
    }

    // Thumbnail size cycle (' : None -> Small -> Medium -> Large -> None)
    if (e.key === "'" || e.code === 'Quote') {
      const hasAnyModal = document.querySelector('.modal-backdrop.active, .modal-backdrop[style*="flex"], .modal-backdrop[style*="display: flex"], .modal-backdrop[style*="display: block"]');
      if (!hasAnyModal && (state.currentView === 'library' || !state.currentView)) {
        e.preventDefault();
        cycleThumbnailSizeShortcut();
        return;
      }
    }

    // 6. /: Open Search & Filter FAB (in library view)
    if (e.key === '/') {
      if (state.currentView === 'library' || !state.currentView) {
        e.preventDefault();
        if (dom.searchFilterFAB) {
          dom.searchFilterFAB.classList.add('active');
          dom.btnRightRailSearch?.classList.add('open', 'active');
          dom.btnRightFullSearch?.classList.add('open', 'active');
          dom.btnFabSearchTrigger?.classList.add('open');
          if (dom.searchInput) {
            setTimeout(() => {
              const capsule = dom.searchInput.closest('.capsule-search-input');
              if (capsule) capsule.scrollLeft = 0;
              dom.searchInput.focus({ preventScroll: true });
              dom.searchInput.select();
              if (capsule) capsule.scrollLeft = 0;
            }, 50);
          }
        }
        return;
      }
    }

    // 7. Paper Control shortcuts (Detail view or shelf selection)
    if (state.currentView !== 'library' && state.currentView !== 'detail' && state.currentView) {
      return;
    }
    const detailModal = document.getElementById('paperDetailView');
    const isDetailOpen = (state.currentView === 'detail') || (detailModal && detailModal.style.display !== 'none');
    const singleSelectedPaper = (!isDetailOpen && state.selectedPaperIds && state.selectedPaperIds.size === 1)
      ? (state.papers || []).find(p => state.selectedPaperIds.has(p.id))
      : null;
    const targetSinglePaper = isDetailOpen ? state.selectedPaper : singleSelectedPaper;

    // Arrow keys: Navigate papers on shelf (Grid & List views)
    if (
      !isDetailOpen &&
      (state.currentView === 'library' || !state.currentView) &&
      !e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey &&
      (e.key === 'ArrowLeft' || e.key === 'ArrowRight' || e.key === 'ArrowUp' || e.key === 'ArrowDown')
    ) {
      const hasOpenModal = document.querySelector('.modal-backdrop.active, .modal-backdrop[style*="flex"], .modal-backdrop[style*="display: flex"], .modal-backdrop[style*="display: block"]');
      const hasOpenContextMenu = Boolean(window.ContextMenu && typeof window.ContextMenu.isOpen === 'function' && window.ContextMenu.isOpen());
      const hasOpenPopover = hasOpenContextMenu || Boolean(document.querySelector('#addonLauncherPopover[style*="block"], #fabarMarkerPopover[style*="flex"], #fabarCollectionPopover[style*="block"], #sheetColPickerPopover'));
      if (!hasOpenModal && !hasOpenPopover && !isReaderOpen) {
        e.preventDefault();
        navigateShelfPaper(e.key);
        return;
      }
    }

    // Enter: Open Detail View (when 1 paper is selected on shelf)
    if ((e.key === 'Enter' || e.code === 'Enter') && !e.shiftKey && !e.isComposing) {
      const hasOpenModal = document.querySelector('.modal-backdrop.active, .modal-backdrop[style*="flex"], .modal-backdrop[style*="display: flex"], .modal-backdrop[style*="display: block"]');
      const isInteractiveFocus = activeEl && Boolean(activeEl.closest('button, a, [role="button"], summary'));
      if (!hasOpenModal && !isReaderOpen && !isDetailOpen && !isInteractiveFocus && singleSelectedPaper) {
        e.preventDefault();
        if (typeof openDetailModal === 'function') {
          openDetailModal(singleSelectedPaper.id);
        }
        return;
      }
    }

    // R: Read Online (In-App PDF Reader)
    if (e.key === 'r' || e.key === 'R') {
      if (targetSinglePaper) {
        e.preventDefault();
        (async () => {
          let fullPaper = targetSinglePaper;
          if (typeof ensureFullPaperLoaded === 'function') {
            fullPaper = await ensureFullPaperLoaded(targetSinglePaper);
          }
          openReaderModal(fullPaper);
        })();
        return;
      }
    }

    const hasCap = (cap) => (typeof PaperdanaCore !== 'undefined' && typeof PaperdanaCore.hasCapability === 'function')
      ? PaperdanaCore.hasCapability(cap)
      : true;

    // E (and optional M): Edit Metadata (Single or Bulk)
    const allowEditM = localStorage.getItem('paperdana_shortcut_edit_meta_m') === 'true';
    const isEKey = e.key === 'e' || e.key === 'E' || e.code === 'KeyE';
    const isMKey = allowEditM && (e.key === 'm' || e.key === 'M' || e.code === 'KeyM');
    if (isEKey || isMKey) {
      if (!hasCap('edit_biblio')) return;
      const hasOpenModal = document.querySelector('.modal-backdrop.active, .modal-backdrop[style*="flex"], .modal-backdrop[style*="display: flex"], .modal-backdrop[style*="display: block"]');
      if (!hasOpenModal) {
        if (targetSinglePaper) {
          e.preventDefault();
          openEditMetaModal(targetSinglePaper);
          return;
        }
        if (!isDetailOpen && state.selectedPaperIds && state.selectedPaperIds.size > 1) {
          e.preventDefault();
          openBulkEditMetaModal();
          return;
        }
      }
    }

    // N: Rename file (Single or Bulk)
    if (e.key === 'n' || e.key === 'N' || e.code === 'KeyN') {
      if (!hasCap('edit_biblio')) return;
      const hasOpenModal = document.querySelector('.modal-backdrop.active, .modal-backdrop[style*="flex"], .modal-backdrop[style*="display: flex"], .modal-backdrop[style*="display: block"]');
      if (!hasOpenModal) {
        if (targetSinglePaper) {
          e.preventDefault();
          openRenameModal(targetSinglePaper.id);
          return;
        }
        if (!isDetailOpen && state.selectedPaperIds && state.selectedPaperIds.size > 1) {
          e.preventDefault();
          openBulkRenameModal();
          return;
        }
      }
    }

    // C: Manage Collections (Single or Bulk)
    if (e.key === 'c' || e.key === 'C' || e.code === 'KeyC') {
      if (!hasCap('edit_biblio')) return;
      const hasOpenModal = document.querySelector('.modal-backdrop.active, .modal-backdrop[style*="flex"], .modal-backdrop[style*="display: flex"], .modal-backdrop[style*="display: block"]');
      if (!hasOpenModal) {
        if (isDetailOpen && state.selectedPaper) {
          e.preventDefault();
          openPaperCollsModal();
          return;
        }
        if (!isDetailOpen && state.selectedPaperIds && state.selectedPaperIds.size > 0) {
          e.preventDefault();
          openPaperCollsModal();
          return;
        }
      }
    }

    // Delete: Move to Trash
    if (e.key === 'Delete') {
      if (!hasCap('soft_delete')) return;
      if (isDetailOpen && state.selectedPaper) {
        e.preventDefault();
        const trashBtn = dom.btnDetailActionDelete || document.getElementById('btnDetailActionDelete');
        if (trashBtn) trashBtn.click();
        return;
      }
      if (!isDetailOpen && state.selectedPaperIds && state.selectedPaperIds.size > 0) {
        e.preventDefault();
        handleBulkTrash();
        return;
      }
    }

    // 8. 마커 숫자 키 1~5 (v0.10.4, 마커 캡슐 순서). 옛 글자 키 S/F/O/X/V·H 옵션은 없앴다.
    // e.code(물리 키)로 판정하므로 한글 입력 상태에서도 동작한다. 숫자 줄·키패드 모두, 보조 키와 함께면 무시.
    const MARKER_BY_DIGIT = { 1: 'star', 2: 'heart', 3: 'circle', 4: 'cross', 5: 'check' };
    const digitMatch = /^(?:Digit|Numpad)([1-5])$/.exec(e.code || '');
    const mKey = (digitMatch && !e.ctrlKey && !e.metaKey && !e.altKey) ? MARKER_BY_DIGIT[digitMatch[1]] : null;

    if (mKey) {
      if (!hasCap('edit_biblio')) return;

      if (isDetailOpen && state.selectedPaper) {
        e.preventDefault();
        handleToggleMarker(mKey);
        return;
      }

      if (state.selectedPaperIds && state.selectedPaperIds.size > 0) {
        e.preventDefault();
        handleBulkMarker(mKey);
        return;
      }
    }
  });

  // 4. Duplicate Hashes Inspection Buttons
  const btnCheckDup = dom.btnCheckDuplicateHashes || document.getElementById('btnCheckDuplicateHashes');
  if (btnCheckDup) btnCheckDup.addEventListener('click', checkDuplicateHashes);

  const btnReindex = dom.btnReindexFingerprints || document.getElementById('btnReindexFingerprints');
  if (btnReindex) btnReindex.addEventListener('click', () => {
    if (typeof reindexFingerprints === 'function') reindexFingerprints();
  });

  const btnOpenDup = dom.btnOpenDuplicateModal || document.getElementById('btnOpenDuplicateModal');
  if (btnOpenDup) btnOpenDup.addEventListener('click', openDuplicateModal);

  const btnCloseDup = dom.btnCloseDuplicateModal || document.getElementById('btnCloseDuplicateModal');
  if (btnCloseDup) btnCloseDup.addEventListener('click', closeDuplicateModal);

  const btnCancelDup = dom.btnCancelDuplicateModal || document.getElementById('btnCancelDuplicateModal');
  if (btnCancelDup) btnCancelDup.addEventListener('click', closeDuplicateModal);

  const btnApplyDup = dom.btnApplyDuplicateResolution || document.getElementById('btnApplyDuplicateResolution');
  if (btnApplyDup) btnApplyDup.addEventListener('click', applyDuplicateResolution);

  const modalDup = dom.modalDuplicateHashes || document.getElementById('modalDuplicateHashes');
  if (modalDup) setupBackdropDismiss(modalDup, closeDuplicateModal);

  // 5. Dual range slider
  initDualRangeSlider();

  // 6. Marquee Drag-to-Select and Background Click Deselection
  initDragSelect();
}

/* ==========================================================================
   Marquee Drag-to-Select & Empty Space Deselect System
   ========================================================================== */
function initDragSelect() {
  const dragBox = dom.dragSelectionBox || document.getElementById('dragSelectionBox');
  const mainContent = dom.mainContent || document.querySelector('.main-content');
  if (!mainContent) return;

  let isMouseDown = false;
  let isDragging = false;
  let startClientX = 0;
  let startClientY = 0;
  let startContentX = 0;
  let startContentY = 0;
  let currentClientX = 0;
  let currentClientY = 0;
  let initialSelectedIds = new Set();
  let dragSuppressedClick = false;
  let autoScrollRaf = null;

  function stopAutoScroll() {
    if (autoScrollRaf) {
      cancelAnimationFrame(autoScrollRaf);
      autoScrollRaf = null;
    }
  }

  function getActiveScroller() {
    if (typeof window.getLibraryScrollContainer === 'function') {
      const active = window.getLibraryScrollContainer();
      if (active) return active;
    }
    return mainContent;
  }

  function handleAutoScroll() {
    if (!isDragging) {
      stopAutoScroll();
      return;
    }

    const scroller = getActiveScroller();
    const rect = scroller.getBoundingClientRect();
    const edgeZone = 48;
    let scrollDelta = 0;

    if (currentClientY > rect.bottom - edgeZone) {
      const d = currentClientY - (rect.bottom - edgeZone);
      scrollDelta = Math.min(24, Math.max(4, Math.round(d * 0.6)));
    } else if (currentClientY < rect.top + edgeZone) {
      const d = (rect.top + edgeZone) - currentClientY;
      scrollDelta = -Math.min(24, Math.max(4, Math.round(d * 0.6)));
    }

    if (scrollDelta !== 0) {
      const prevScroll = scroller.scrollTop;
      scroller.scrollTop += scrollDelta;
      if (scroller.scrollTop !== prevScroll) {
        updateMarquee();
      }
    }

    autoScrollRaf = requestAnimationFrame(handleAutoScroll);
  }

  function startAutoScroll() {
    if (!autoScrollRaf) {
      autoScrollRaf = requestAnimationFrame(handleAutoScroll);
    }
  }

  function resetMarqueeState() {
    isMouseDown = false;
    isDragging = false;
    state.isMarqueeSelecting = false;
    stopAutoScroll();
    document.body.style.userSelect = '';
    if (dragBox) dragBox.style.display = 'none';
  }

  function updateMarquee() {
    if (!isDragging || !dragBox) return;

    const scroller = getActiveScroller();
    const rect = scroller.getBoundingClientRect();
    const clipRect = mainContent.getBoundingClientRect();
    const currentContentX = currentClientX - rect.left + scroller.scrollLeft;
    const currentContentY = currentClientY - rect.top + scroller.scrollTop;

    const boxContentLeft = Math.min(startContentX, currentContentX);
    const boxContentRight = Math.max(startContentX, currentContentX);
    const boxContentTop = Math.min(startContentY, currentContentY);
    const boxContentBottom = Math.max(startContentY, currentContentY);

    // Viewport coordinates for rendering the fixed overlay dragBox
    const viewLeft = boxContentLeft - scroller.scrollLeft + rect.left;
    const viewRight = boxContentRight - scroller.scrollLeft + rect.left;
    const viewTop = boxContentTop - scroller.scrollTop + rect.top;
    const viewBottom = boxContentBottom - scroller.scrollTop + rect.top;

    // Clip to mainContent bounds so marquee does not overflow into header/sidebar
    const clipLeft = Math.max(clipRect.left, Math.min(clipRect.right, viewLeft));
    const clipRight = Math.max(clipRect.left, Math.min(clipRect.right, viewRight));
    const clipTop = Math.max(clipRect.top, Math.min(clipRect.bottom, viewTop));
    const clipBottom = Math.max(clipRect.top, Math.min(clipRect.bottom, viewBottom));

    const width = clipRight - clipLeft;
    const height = clipBottom - clipTop;

    if (width > 0 && height > 0) {
      dragBox.style.display = 'block';
      dragBox.style.left = `${clipLeft}px`;
      dragBox.style.top = `${clipTop}px`;
      dragBox.style.width = `${width}px`;
      dragBox.style.height = `${height}px`;
    } else {
      dragBox.style.display = 'none';
    }

    // Check intersection with all rendered paper cards in content coordinates
    const shelfGrid = dom.paperGrid || document.getElementById('paperGrid');
    const cards = shelfGrid ? shelfGrid.querySelectorAll('.paper-card') : [];
    const currentSelected = new Set(initialSelectedIds);

    cards.forEach(card => {
      const cardRect = card.getBoundingClientRect();
      const cardContentLeft = cardRect.left - rect.left + scroller.scrollLeft;
      const cardContentRight = cardRect.right - rect.left + scroller.scrollLeft;
      const cardContentTop = cardRect.top - rect.top + scroller.scrollTop;
      const cardContentBottom = cardRect.bottom - rect.top + scroller.scrollTop;

      // 2D AABB collision detection in content space (immune to scrolling)
      const intersects = !(
        cardContentRight < boxContentLeft ||
        cardContentLeft > boxContentRight ||
        cardContentBottom < boxContentTop ||
        cardContentTop > boxContentBottom
      );

      const cardId = Number(card.getAttribute('data-id'));
      if (intersects && cardId) {
        currentSelected.add(cardId);
      } else if (!initialSelectedIds.has(cardId)) {
        currentSelected.delete(cardId);
      }
    });

    state.selectedPaperIds = currentSelected;
    updateSelectionUI();
  }

  // Update selection marquee whenever mainContent or paperGrid is scrolled
  mainContent.addEventListener('scroll', () => {
    if (isDragging) {
      updateMarquee();
    }
  }, { passive: true });
  if (dom.paperGrid) {
    dom.paperGrid.addEventListener('scroll', () => {
      if (isDragging) {
        updateMarquee();
      }
    }, { passive: true });
  }

  // Cancel any active marquee selection if HTML5 card drag starts
  // CRITICAL: If marquee is active, prevent browser native dragstart from killing the marquee!
  window.addEventListener('dragstart', (e) => {
    if (isMouseDown || isDragging) {
      e.preventDefault();
      return;
    }
    resetMarqueeState();
  });
  window.addEventListener('dragend', resetMarqueeState);
  window.addEventListener('drop', resetMarqueeState);
  window.addEventListener('blur', resetMarqueeState);

  // Capture phase listener to suppress click event on cards if user was dragging
  window.addEventListener('click', (e) => {
    if (dragSuppressedClick) {
      e.preventDefault();
      e.stopPropagation();
      dragSuppressedClick = false;
    }
  }, true);

  // Background click on empty space to deselect all cards
  document.addEventListener('click', (e) => {
    // 클릭 처리 중에 화면에서 사라진 요소(다시 그려진 인스펙터 등)나 프로그래밍 방식 클릭(다운로드 a.click() 등)은 '빈 공간'이 아니다
    if (!e.isTrusted || !e.target || !e.target.isConnected) return;
    if (state.selectedPaperIds && state.selectedPaperIds.size > 0) {
      // Don't deselect if clicking inside floating controls, modals, context menu, sidebars, or cards
      // (.sheet-cell-filler 및 .sheet-cell-status 거터 클릭은 빈 공간처럼 선택 해제)
      const isSheetGutter = Boolean(e.target.closest('.sheet-cell-filler, .sheet-cell-status'));
      const isIgnored = !isSheetGutter && e.target.closest(
        '#floatingActionBar, .workspace-bottom-dock, .card-context-menu, .modal, .modal-backdrop, .modal-dialog, .app-sidebar, .app-sidebar-right, .sidebar-restore-fab, .sidebar-right-restore-fab, .quick-action-fab, .sidebar-edge-fab, .card-marker-capsule, .sheet-markers-strip, .fabar-marker-popover, #searchFilterFAB, .top-header, .header-search-bar, .paper-card, .sheet-header, .sheet-col-picker-popover'
      );
      if (!isIgnored) {
        clearCardSelection();
      }
    }
  });

  document.addEventListener('mousedown', (e) => {
    // Only proceed on main left button
    if (e.button !== 0) return;

    // 1. Strictly allow marquee selection ONLY on the main library shelf view!
    // Never hijack text selection in Settings, Detail, or Modals.
    if (state.currentView !== 'library') return;

    // 2. Do NOT initiate marquee drag if user clicked on cards or interactive controls
    //    (.sheet-cell-filler 빈 꼬리 칸 및 .sheet-cell-status 좌측 고정 거터에서는 마퀴 시작을 허용한다)
    const isSheetGutter = Boolean(e.target.closest('.sheet-cell-filler, .sheet-cell-status'));
    const ignoredTarget = isSheetGutter ? null : e.target.closest(
      'button, input, textarea, select, a, #floatingActionBar, .card-context-menu, .modal, .modal-backdrop, .card-marker-capsule, .sheet-markers-strip, .btn-capsule-marker, .fabar-marker-popover, #searchFilterFAB, .app-sidebar, .app-sidebar-right, .sidebar-restore-fab, .sidebar-right-restore-fab, .quick-action-fab, .sidebar-edge-fab, .paper-card, .sheet-header, .sheet-col-picker-popover, #paperDetailView, #settingsView'
    );
    if (ignoredTarget) return;

    // 3. Must be initiated within the main content scroll area (gutters or sheet viewport)
    if (!mainContent || (!mainContent.contains(e.target) && e.target !== mainContent)) return;

    const scroller = getActiveScroller();
    const scrollerRect = scroller.getBoundingClientRect();
    // 4. Ignore clicks on native vertical/horizontal scrollbars of active scroller
    if (scroller.contains(e.target) || e.target === scroller) {
      if (e.clientX > scrollerRect.left + scroller.clientWidth) return;
      if (e.clientY > scrollerRect.top + scroller.clientHeight) return;
    }

    // Clear any accidental text selection ranges
    if (window.getSelection) {
      window.getSelection().removeAllRanges();
    }

    // Prevent default to stop browser from starting native text selection
    e.preventDefault();

    isMouseDown = true;
    isDragging = false;
    startClientX = e.clientX;
    startClientY = e.clientY;
    currentClientX = e.clientX;
    currentClientY = e.clientY;
    startContentX = e.clientX - scrollerRect.left + scroller.scrollLeft;
    startContentY = e.clientY - scrollerRect.top + scroller.scrollTop;
    initialSelectedIds = (e.shiftKey || e.ctrlKey || e.metaKey)
      ? new Set(state.selectedPaperIds)
      : new Set();
  });

  window.addEventListener('mousemove', (e) => {
    if (!isMouseDown) return;

    // If mouse button was released outside the window or without triggering mouseup
    if (e.buttons !== 1) {
      resetMarqueeState();
      return;
    }

    currentClientX = e.clientX;
    currentClientY = e.clientY;

    const dx = currentClientX - startClientX;
    const dy = currentClientY - startClientY;
    const dist = Math.hypot(dx, dy);

    if (!isDragging && dist > 4) {
      isDragging = true;
      state.isMarqueeSelecting = true;   // v0.10.5: 끄는 동안 자동 펼치기 멈춤
      document.body.style.userSelect = 'none';
      startAutoScroll();
    }

    if (isDragging) {
      updateMarquee();
    }
  });

  window.addEventListener('mouseup', (e) => {
    if (!isMouseDown) return;
    isMouseDown = false;

    if (isDragging) {
      isDragging = false;
      stopAutoScroll();
      document.body.style.userSelect = '';
      if (dragBox) dragBox.style.display = 'none';
      dragSuppressedClick = true;
      setTimeout(() => { dragSuppressedClick = false; }, 120);
      // 손을 뗀 뒤 한 번만 자동 펼치기를 판단한다 (v0.10.5)
      state.isMarqueeSelecting = false;
      updateSelectionUI();
    }
  });
}


