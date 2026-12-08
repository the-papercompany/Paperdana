/**
 * Paperdana Fulltext Settings Module (fulltext_settings.js)
 * 설정 > 데이터 관리 > 'PDF 본문 색인' 섹션 (261108 PDF 인덱싱 계획 §7.5).
 *
 * - 색인 사용 [끄기 | 켜기]: 호스트 설정 fulltext_index_enabled. 끄면 작업자가 멈추고 색인 파일은 남는다.
 * - 색인 상태: "N편 완료 · 대기 0 · 색인 안 됨 M편 (텍스트 없음 · 암호 · 실패)".
 *   링크를 누르면 서가를 'index:no'(또는 종류별 토큰)으로 거른다.
 * - 전체 재색인: 확인 창 → POST /api/fulltext/rebuild (3a).
 * - 색인 DB 용량: /api/fulltext/status 의 size_bytes.
 * - 색인 파일 지우기 (v0.10.23, B6): 색인을 껐고 파일이 남아 있을 때만 보인다. 확인 창 → POST /api/fulltext/delete-index (3a).
 * 진행 중이면 탭이 보이는 동안 몇 초마다 상태를 다시 읽는다.
 */

(function (global) {
  'use strict';

  const POLL_MS = 3000;
  const SECONDS_PER_PAPER = 0.15;   // 초기 벤치마크 측정치에 여유를 둔 추정 값
  let pollTimer = null;
  let lastStatus = null;
  let bound = false;

  function $(id) { return document.getElementById(id); }

  function fmtNum(n) {
    return Number(n || 0).toLocaleString('ko-KR');
  }

  function fmtBytes(bytes) {
    if (typeof formatStorageBytes === 'function') return formatStorageBytes(bytes || 0);
    const b = Number(bytes || 0);
    if (b < 1024) return `${b} B`;
    const units = ['KB', 'MB', 'GB'];
    let v = b / 1024;
    let i = 0;
    while (v >= 1024 && i < units.length - 1) { v /= 1024; i++; }
    return `${v.toFixed(1)} ${units[i]}`;
  }

  function isPanelVisible() {
    const panel = $('panelData');
    return !!(panel && panel.classList.contains('active') && state.currentView === 'settings');
  }

  function syncSegment(enabled) {
    const seg = $('settingFulltextEnabledSegment');
    if (!seg) return;
    seg.querySelectorAll('.btn-segment').forEach(btn => {
      btn.classList.toggle('active', (btn.dataset.fulltext === 'on') === !!enabled);
    });
    const rebuild = $('btnFulltextRebuild');
    if (rebuild) rebuild.disabled = !enabled;
  }

  function renderStatus(st) {
    const el = $('fulltextStatusText');
    const sizeEl = $('fulltextIndexSizeText');
    if (sizeEl) sizeEl.textContent = st ? fmtBytes(st.size_bytes) : '-';
    const delBtn = $('btnFulltextDeleteIndex');
    if (delBtn) delBtn.hidden = !(st && !st.enabled && (st.size_bytes || 0) > 0);
    if (!el) return;
    if (!st) {
      el.textContent = '상태를 불러오지 못했습니다';
      return;
    }
    syncSegment(st.enabled);
    const parts = [];
    const done = (st.indexed || 0) + (st.no_text || 0) + (st.encrypted || 0) + (st.failed || 0) + (st.missing || 0);
    if (!st.enabled) {
      parts.push(`색인 꺼짐 (마지막 색인 ${fmtNum(st.indexed)}편)`);
    } else if (st.rebuild_requested) {
      parts.push('전체 재색인 준비 중');
    } else if (st.state === 'indexing' || (st.pending || 0) > 0) {
      parts.push(`${fmtNum(Math.min(done, st.total))}/${fmtNum(st.total)}편 색인 중`);
    } else {
      parts.push(`${fmtNum(st.indexed)}편 완료 · 대기 ${fmtNum(st.pending)}`);
    }
    let html = parts.map(p => escapeHtml(p)).join('');
    // 색인 안 됨 = 텍스트 없음 + 암호 + 실패 (상세 사유는 툴팁으로 깔끔하게 집약)
    const notIndexed = (st.no_text || 0) + (st.encrypted || 0) + (st.failed || 0);
    if (notIndexed) {
      const detailParts = [];
      if (st.no_text) detailParts.push(`텍스트 없음 ${fmtNum(st.no_text)}`);
      if (st.encrypted) detailParts.push(`암호 ${fmtNum(st.encrypted)}`);
      if (st.failed) detailParts.push(`실패 ${fmtNum(st.failed)}`);
      const tooltip = '서가에서 색인 안 된 PDF만 보기' + (detailParts.length ? ` (${detailParts.join(' · ')})` : '');
      const notIndexedBtn = `<button type="button" class="fulltext-status-link" data-fulltext-filter="no" data-tooltip="${escapeHtml(tooltip)}">색인 안 됨 ${fmtNum(notIndexed)}편</button>`;
      html += ` · ${notIndexedBtn}`;
    }
    el.innerHTML = html;
  }

  async function refresh() {
    clearTimeout(pollTimer);
    pollTimer = null;
    try {
      const res = await fetch('/api/fulltext/status');
      lastStatus = res.ok ? await res.json() : null;
    } catch (err) {
      console.warn('[FulltextSettings] status failed', err);
      lastStatus = null;
    }
    renderStatus(lastStatus);
    const busy = lastStatus && lastStatus.enabled
      && (lastStatus.rebuild_requested || lastStatus.state === 'indexing' || (lastStatus.pending || 0) > 0);
    if (busy && isPanelVisible()) {
      pollTimer = setTimeout(refresh, POLL_MS);
    }
  }

  async function setEnabled(enabled, silent) {
    syncSegment(enabled);
    try {
      const res = await fetch('/api/settings', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ fulltext_index_enabled: !!enabled }),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err.detail || `HTTP ${res.status}`);
      }
      if (state.settings) state.settings.fulltext_index_enabled = !!enabled;
      if (!silent) {
        showToast(enabled ? '본문 색인 활성화' : '본문 색인 비활성화', 'info');
      }
      if (typeof refreshFulltextStatus === 'function') refreshFulltextStatus(true);
    } catch (err) {
      showToast(`색인 설정 저장 실패`, 'error');
      syncSegment(!enabled);
    }
    setTimeout(refresh, 400);
  }

  function confirmRebuild() {
    const total = lastStatus ? lastStatus.total : 0;
    const minutes = Math.max(1, Math.round((total * SECONDS_PER_PAPER) / 60));
    openSystemConfirmModal({
      title: '전체 재색인',
      subtitle: '색인 파일을 새로 만들고 모든 PDF를 다시 읽습니다.',
      body: `${fmtNum(total)}편을 다시 색인합니다. 약 ${minutes}분 걸리며, 그동안 본문 검색 결과가 일부 빠질 수 있습니다.<br>서재 DB와 PDF 파일은 바뀌지 않습니다.`,
      confirmText: '전체 재색인',
      confirmClass: 'btn-primary',
      onConfirm: async () => {
        try {
          const res = await fetch('/api/fulltext/rebuild', { method: 'POST' });
          const data = await res.json().catch(() => ({}));
          if (!res.ok) throw new Error(data.detail || `HTTP ${res.status}`);
          showToast('전체 재색인 시작', 'info');
        } catch (err) {
          showToast(`재색인 시작 실패`, 'error');
        }
        setTimeout(refresh, 600);
      },
    });
  }

  function confirmDeleteIndex() {
    const size = lastStatus ? fmtBytes(lastStatus.size_bytes) : '';
    openSystemConfirmModal({
      title: '색인 파일 지우기',
      subtitle: `이 PC에 있는 이 서재의 본문 색인 파일(${size})을 지웁니다.`,
      body: '색인을 다시 켜면 모든 PDF를 처음부터 다시 색인합니다.<br>서재 DB와 PDF 파일은 바뀌지 않습니다.',
      confirmText: '지우기',
      confirmClass: 'btn-danger',
      onConfirm: async () => {
        try {
          const res = await fetch('/api/fulltext/delete-index', { method: 'POST' });
          const data = await res.json().catch(() => ({}));
          if (!res.ok) throw new Error(data.detail || `HTTP ${res.status}`);
          showToast(`색인 삭제 완료 (${fmtBytes(data.freed_bytes)} 해제)`, 'success');
        } catch (err) {
          showToast(`색인 파일 삭제 실패`, 'error');
        }
        setTimeout(refresh, 300);
      },
    });
  }

  /** 섹션 기본값 복원: '색인 사용 = 켜기' 하나만 되돌린다. 재색인·파일 삭제는 하지 않는다. */
  function reset() {
    const wasOff = lastStatus ? !lastStatus.enabled : (state.settings && state.settings.fulltext_index_enabled === false);
    if (wasOff) setEnabled(true, true);
    else syncSegment(true);
  }

  function bindOnce() {
    if (bound) return;
    bound = true;
    const seg = $('settingFulltextEnabledSegment');
    if (seg) {
      seg.addEventListener('click', (e) => {
        const btn = e.target.closest('.btn-segment');
        if (!btn || btn.classList.contains('active')) return;
        setEnabled(btn.dataset.fulltext === 'on');
      });
    }
    const rebuild = $('btnFulltextRebuild');
    if (rebuild) rebuild.addEventListener('click', confirmRebuild);
    const delBtn = $('btnFulltextDeleteIndex');
    if (delBtn) delBtn.addEventListener('click', confirmDeleteIndex);
    const statusEl = $('fulltextStatusText');
    if (statusEl) {
      statusEl.addEventListener('click', (e) => {
        const link = e.target.closest('[data-fulltext-filter]');
        if (!link) return;
        const token = link.dataset.fulltextFilter;
        const names = { no: '색인 안 된', 안됨: '색인 안 된', no_text: '텍스트 없는', 텍스트없음: '텍스트 없는', encrypted: '암호 걸린', 암호: '암호 걸린', failed: '색인 실패한', 실패: '색인 실패한' };
        if (typeof filterBySearchQuery === 'function') {
          filterBySearchQuery(`index:${token}`, `${names[token] || '색인 안 된'} PDF만 보여 줍니다.`);
        }
      });
    }
  }

  /** 데이터 관리 탭을 열 때 부른다. */
  function onPanelShown() {
    bindOnce();
    if (state.settings && state.settings.fulltext_index_enabled !== undefined) {
      syncSegment(state.settings.fulltext_index_enabled !== false);
    }
    refresh();
  }

  global.FulltextSettings = { onPanelShown, refresh, reset };
})(window);
