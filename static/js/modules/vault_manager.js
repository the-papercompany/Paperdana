/**
 * Paperdana Vault, Storage, Backup & Trash Management Module (vault_manager.js)
 * Handles multi-library vault switching, backup/restore, trash recovery,
 * storage breakdowns, attachment quota sliders, and duplicate hash inspection.
 */

/**
 * 서재 전환, 신규 생성, 백업/스냅샷 복원 시 이전 서재의 상세 해시(#paper-X)를
 * 완전히 제거하고 안전하게 메인 서재(#library)로 새로고침(reload)하는 공통 헬퍼
 */
function reloadToLibraryMain(delayMs = 250) {
  window._isSwitchingLibrary = true;
  if (typeof PaperdanaCore !== 'undefined' && typeof PaperdanaCore.bumpVaultHistoryEpoch === 'function') {
    PaperdanaCore.bumpVaultHistoryEpoch();
  }
  try {
    const sp = new URLSearchParams(window.location.search || '');
    if (sp.has('lib')) {
      sp.delete('lib');
    }
    const qs = sp.toString();
    const cleanUrl = window.location.origin + window.location.pathname + (qs ? `?${qs}` : '') + '#library';
    const baseState = { view: 'library', paperId: null, collectionId: null };
    const tagged = (typeof PaperdanaCore !== 'undefined' && typeof PaperdanaCore.tagHistoryState === 'function')
      ? PaperdanaCore.tagHistoryState(baseState)
      : baseState;
    history.replaceState(tagged, '', cleanUrl);
  } catch (_) { }
  window.location.hash = '#library';
  setTimeout(() => {
    window.location.reload();
  }, delayMs);
}
window.reloadToLibraryMain = reloadToLibraryMain;

// ==============================================================================
// Section 6: Database Backup & Safety Management
// ==============================================================================
// ==============================================================================
// 백업 스냅샷 목록 — 휴지통 목록(loadTrashPapers)과 동일한 3행 스택 렌더링.
// 설정 패널 폭(600px)이 고정이라 5열 테이블은 구조적으로 넘칠 수밖에 없다.
//   행1: 백업 파일명
//   행2: [유형 도트 + 유형명] · [용량]
//   행3: 생성 일시: YYYY-MM-DD HH:MM:SS
// 액션 3종(다운로드·복원·삭제)은 흐름에 두지 않고 항목 오른쪽에 절대 배치한다(CSS).
// 버튼 높이가 행 높이를 밀어올려 아래 줄만 공중에 뜨던 문제를 제거한다.
// ==============================================================================
function formatLastAutoBackupTime(backup) {
  if (!backup) return '아직 없음';
  let dateObj = null;
  if (backup.mtime) {
    dateObj = new Date(backup.mtime * 1000);
  } else if (backup.created_at) {
    let raw = String(backup.created_at).trim();
    if (/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(raw)) raw = raw.replace(' ', 'T') + 'Z';
    else if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}$/.test(raw)) raw += 'Z';
    dateObj = new Date(raw);
  }
  if (!dateObj || isNaN(dateObj.getTime())) return '아직 없음';

  const now = new Date();
  const diffSec = Math.max(0, Math.floor((now.getTime() - dateObj.getTime()) / 1000));
  let rel = '방금 전';
  if (diffSec >= 60 && diffSec < 3600) {
    rel = `${Math.floor(diffSec / 60)}분 전`;
  } else if (diffSec >= 3600 && diffSec < 86400) {
    rel = `${Math.floor(diffSec / 3600)}시간 전`;
  } else if (diffSec >= 86400) {
    rel = `${Math.floor(diffSec / 86400)}일 전`;
  }

  const isToday = now.getFullYear() === dateObj.getFullYear() &&
                  now.getMonth() === dateObj.getMonth() &&
                  now.getDate() === dateObj.getDate();

  const h = String(dateObj.getHours()).padStart(2, '0');
  const min = String(dateObj.getMinutes()).padStart(2, '0');
  if (isToday) {
    return `${h}:${min} (${rel})`;
  } else {
    const y = dateObj.getFullYear();
    const m = String(dateObj.getMonth() + 1).padStart(2, '0');
    const d = String(dateObj.getDate()).padStart(2, '0');
    return `${y}-${m}-${d} ${h}:${min} (${rel})`;
  }
}

function updateLastAutoBackupDisplay(backups) {
  const el = document.getElementById('lastAutoBackupTimeText');
  if (!el) return;
  if (!backups || backups.length === 0) {
    el.textContent = '아직 없음';
    return;
  }
  const latestAuto = backups.find(b => b.tag === 'auto' || (b.filename && b.filename.startsWith('paperdana_auto_')));
  el.textContent = formatLastAutoBackupTime(latestAuto);
}

async function loadBackups() {
  const listBody = document.getElementById('backupTableBody');
  const countBadge = document.getElementById('backupCountBadge');
  if (!listBody) return;

  try {
    listBody.innerHTML = `<li class="backup-list-empty">백업 목록을 불러오는 중...</li>`;
    // 원격 접속 시 데이터 탭 진입만으로는 관리자 비밀번호 창을 띄우지 않는다.
    const res = await fetch('/api/backups');
    if (res.status === 401 || res.status === 403) {
      if (countBadge) countBadge.textContent = '인증 필요';
      const lastEl = document.getElementById('lastAutoBackupTimeText');
      if (lastEl) lastEl.textContent = '인증 필요';
      listBody.innerHTML = `
        <li class="backup-list-empty backup-list-locked">
          <span>원격 접속에서는 관리자 인증 후 백업 목록을 확인할 수 있습니다.</span>
          <button type="button" class="btn-secondary btn-unlock-backups" id="btnUnlockBackupsList">
            ${lucideIcon('lock', 'width="13" height="13"')}
            <span>잠금 해제</span>
          </button>
        </li>`;
      const unlockBtn = document.getElementById('btnUnlockBackupsList');
      if (unlockBtn) {
        unlockBtn.addEventListener('click', async () => {
          if (typeof window.promptAdminAuthModal === 'function') {
            const token = await window.promptAdminAuthModal({
              desc: '원격 접속에서 백업 목록을 보거나 복원하려면 관리자 비밀번호를 입력하세요.'
            });
            if (token) loadBackups();
          }
        });
      }
      return;
    }
    if (!res.ok) throw new Error('백업 목록 조회 실패');
    const data = await res.json();
    const backups = data.backups || [];

    if (countBadge) countBadge.textContent = `${backups.length}개 보관 중`;

    // 마지막 자동 백업 시각 갱신
    updateLastAutoBackupDisplay(backups);

    if (backups.length === 0) {
      listBody.innerHTML = `<li class="backup-list-empty">보관 중인 백업 스냅샷이 없습니다.</li>`;
      return;
    }

    // 유형은 배지 박스가 아니라 6px 색 도트 + 라벨로 표현한다(휴지통의 마커 칩과 같은 결).
    // 태그 목록의 단일 진실원은 backend/db/system_repo.py 의 _BACKUP_TAG_PREFIXES 이며
    // 현재 manual / auto / pre_restore / pre_migrate / pre_merge / uploaded 6종을 반환한다.
    // 6px 도트에서 6색을 구분하는 것은 불가능하므로 '계열' 만 색으로 나누고
    // 세부 사유는 라벨 텍스트로 구분한다.
    //   청록 = 사용자 생성(수동), 녹색 = 사용자 생성(업로드)
    //   보라 = 시스템 정기(auto), 노랑 = 시스템 안전 스냅샷(pre_*)
    const tagMap = {
      manual: { text: '수동 백업', cls: 'is-manual' },
      uploaded: { text: '업로드', cls: 'is-uploaded' },
      auto: { text: '자동 백업', cls: 'is-auto' },
      pre_restore: { text: '복원 직전', cls: 'is-snapshot' },
      pre_migrate: { text: '마이그레이션 직전', cls: 'is-snapshot' },
      pre_merge: { text: '병합 직전', cls: 'is-snapshot' },
      pre_transfer: { text: '전송 직전', cls: 'is-snapshot' },
      pre_import: { text: '가져오기 직전', cls: 'is-snapshot' }
    };

    listBody.innerHTML = backups.map(b => {
      // 미분류 태그는 raw 문자열 대신 '기타 백업' 으로 표시하고, 원본 태그는 title 로만 남긴다.
      const tagInfo = tagMap[b.tag] || { text: '기타 백업', cls: 'is-other', raw: true };
      const typeTitle = tagInfo.raw ? ` title="${escapeHtml(b.tag || '알 수 없음')}"` : '';
      const sizeText = escapeHtml(b.size_formatted || '-');
      // DB 값은 UTC 이고 존 표시가 없으므로 formatDateTimeString 의 Z 보정을 반드시 거친다.
      const createdFull = escapeHtml(formatDateTimeString(b.created_at, true));
      const filenameEsc = escapeHtml(b.filename);
      // 3행 순서: 파일명 → 유형·용량 → 생성 일시.
      return `
        <li class="backup-item">
          <div class="backup-item-filename">${filenameEsc}</div>
          <div class="backup-item-meta">
            <span class="backup-item-type"${typeTitle}>
              <span class="backup-type-dot ${tagInfo.cls}" aria-hidden="true"></span>
              <span>${tagInfo.text}</span>
            </span>
            <span class="backup-item-sep">·</span>
            <span class="backup-item-size">${sizeText}</span>
          </div>
          <div class="backup-item-date">생성 일시: ${createdFull}</div>
          <div class="backup-item-actions">
            <button type="button" class="btn-action-sm btn-action-download btn-action-icon" data-action="download-backup" data-filename="${filenameEsc}" title="다운로드" aria-label="다운로드">${lucideIcon('download', `width="12" height="12"`)}</button>
            <button type="button" class="btn-action-sm btn-action-restore btn-action-icon" data-action="restore-backup" data-filename="${filenameEsc}" title="복원" aria-label="복원">${lucideIcon('rotate-ccw', `width="12" height="12"`)}</button>
            <button type="button" class="btn-action-sm btn-action-delete btn-action-icon" data-action="delete-backup" data-filename="${filenameEsc}" title="삭제" aria-label="삭제">${lucideIcon('trash-2', `width="12" height="12"`)}</button>
          </div>
        </li>
      `;
    }).join('');

    listBody.querySelectorAll('[data-action]').forEach(btn => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const action = btn.dataset.action;
        const fname = btn.dataset.filename;
        if (action === 'download-backup') downloadAdminBackupFile(`/api/backups/${encodeURIComponent(fname)}/download`, fname, btn);
        else if (action === 'restore-backup') restoreFromSnapshot(fname);
        else if (action === 'delete-backup') deleteBackupSnapshot(fname);
      });
    });
  } catch (err) {
    console.error(err);
    const lastEl = document.getElementById('lastAutoBackupTimeText');
    if (lastEl) lastEl.textContent = '확인 불가';
    listBody.innerHTML = `<li class="backup-list-empty" style="color: var(--accent-red);">백업 목록을 불러오지 못했습니다: ${escapeHtml(err.message)}</li>`;
  }
}

function _parseContentDispositionFilename(headerVal, fallbackName) {
  if (!headerVal) return fallbackName;
  const utf8Match = headerVal.match(/filename\*\s*=\s*UTF-8''([^;\r\n]+)/i);
  if (utf8Match && utf8Match[1]) {
    try { return decodeURIComponent(utf8Match[1].trim().replace(/^["']|["']$/g, '')); } catch (_) {}
  }
  const basicMatch = headerVal.match(/filename\s*=\s*"([^"]+)"|filename\s*=\s*([^;\r\n]+)/i);
  const raw = basicMatch && (basicMatch[1] || basicMatch[2]);
  return raw ? raw.trim() : fallbackName;
}

async function downloadAdminBackupFile(url, fallbackFilename, triggerEl = null) {
  if (triggerEl && triggerEl.disabled) return;
  if (triggerEl) triggerEl.disabled = true;
  try {
    const doFetch = window.adminFetch || fetch;
    const res = await doFetch(url, { method: 'GET' });
    if (!res.ok) {
      let detail = '';
      try {
        const errData = await res.json();
        detail = errData && errData.detail ? String(errData.detail) : '';
      } catch (_) {}
      // 401/403 인증 취소나 원격 잠김은 adminFetch가 이미 안내했으므로 중복 토스트 방지
      if (res.status !== 401 && res.status !== 403) {
        showToast(detail || `파일을 내려받지 못했습니다 (HTTP ${res.status})`, 'error');
      }
      return;
    }
    const blob = await res.blob();
    const filename = _parseContentDispositionFilename(
      res.headers.get('Content-Disposition') || '',
      fallbackFilename
    );
    const objUrl = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = objUrl;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(objUrl), 10000);
  } catch (err) {
    showToast(`파일 다운로드 실패: ${err && err.message ? err.message : '네트워크 오류'}`, 'error');
  } finally {
    if (triggerEl) triggerEl.disabled = false;
  }
}
window.downloadAdminBackupFile = downloadAdminBackupFile;

async function triggerCreateBackup() {
  const btn = document.getElementById('btnCreateBackup');
  if (btn) btn.disabled = true;
  showToast('현재 DB 스냅샷 생성 중...', 'info');

  try {
    const doFetch = window.adminFetch || fetch;
    const res = await doFetch('/api/backups', { method: 'POST' });
    const data = await res.json();
    if (res.ok) {
      showToast(`DB 백업 완료 (${data.backup?.filename})`, 'success');
      await loadBackups();
    } else {
      showToast(`백업 실패: ${data.detail || '알 수 없는 오류'}`, 'error');
    }
  } catch (err) {
    showToast(`백업 중 네트워크 오류`, 'error');
  } finally {
    if (btn) btn.disabled = false;
  }
}

async function restoreFromSnapshot(filename) {
  const ok = await confirmAsync({
    title: '데이터베이스 복원',
    subtitle: filename,
    body: `'${escapeHtml(filename)}' 백업 시점으로 DB를 복원할까요? 현재 DB는 복원 직전 자동 백업됩니다.`,
    confirmText: 'DB 복원',
    confirmClass: 'btn-danger'
  });
  if (!ok) return;

  showToast('DB 복원 진행 중...', 'info');
  try {
    const doFetch = window.adminFetch || fetch;
    const res = await doFetch(`/api/backups/${encodeURIComponent(filename)}/restore`, { method: 'POST' });
    const data = await res.json();
    if (res.ok) {
      await alertAsync({
        title: '데이터베이스 복원 완료',
        subtitle: `복원 전 백업: ${data.safety_backup || '생성됨'}`,
        body: '데이터베이스 복원이 완료되었습니다. 새로고침하여 변경사항을 반영합니다.',
        confirmText: '새로고침'
      });
      reloadToLibraryMain(50);
    } else {
      showToast(`복원 실패: ${data.detail || '알 수 없는 오류'}`, 'error');
    }
  } catch (err) {
    showToast(`복원 중 오류 발생`, 'error');
  }
}

async function deleteBackupSnapshot(filename) {
  const ok = await confirmAsync({
    title: '백업 파일 삭제',
    subtitle: filename,
    body: `백업 파일 '${escapeHtml(filename)}'을(를) 영구 삭제할까요?`,
    confirmText: '삭제',
    confirmClass: 'btn-danger'
  });
  if (!ok) return;

  try {
    const doFetch = window.adminFetch || fetch;
    const res = await doFetch(`/api/backups/${encodeURIComponent(filename)}`, { method: 'DELETE' });
    if (res.ok) {
      showToast('백업 파일 삭제 완료', 'success');
      await loadBackups();
    } else {
      const err = await res.json();
      showToast(`삭제 실패: ${err.detail || '오류'}`, 'error');
    }
  } catch (err) {
    showToast(`삭제 중 오류 발생`, 'error');
  }
}

async function deleteAllBackups() {
  const ok = await confirmAsync({
    title: '백업 모두 삭제',
    body: '저장된 모든 DB 백업 스냅샷 파일을 디스크에서 영구 삭제할까요? 이 작업은 되돌릴 수 없습니다.',
    confirmText: '모두 삭제',
    confirmClass: 'btn-danger'
  });
  if (!ok) return;

  try {
    const doFetch = window.adminFetch || fetch;
    const res = await doFetch('/api/backups', { method: 'DELETE' });
    if (!res.ok) {
      const err = await res.json();
      throw new Error(err.detail || '백업 전체 삭제 실패');
    }
    const data = await res.json();
    showToast('모든 백업 파일 삭제됨', 'info');
    await loadBackups();
    if (typeof loadStorageBreakdown === 'function') loadStorageBreakdown();
  } catch (err) {
    showToast(`백업 삭제 오류`, 'error');
  }
}
window.deleteAllBackups = deleteAllBackups;

async function handleRestoreFileUpload(e) {
  const file = e.target.files && e.target.files[0];
  if (!file) return;

  const isDb = file.name.toLowerCase().endsWith('.db');
  const isXlsx = file.name.toLowerCase().endsWith('.xlsx');
  if (!isDb && !isXlsx) {
    showToast('.db 또는 .xlsx 확장자의 파일만 복원 가능', 'error');
    e.target.value = '';
    return;
  }

  const doFetch = window.adminFetch || fetch;

  // Phase 4 / D3: 복원 전 사전 검사(/api/backups/inspect-upload)로 서지 엑셀 오업로드 및 타 서재 불일치 감지
  showToast('백업 파일 사전 검사 중...', 'info');
  let inspectData = null;
  try {
    const inspectForm = new FormData();
    inspectForm.append('file', file);
    const insRes = await doFetch('/api/backups/inspect-upload', {
      method: 'POST',
      body: inspectForm
    });
    if (insRes.status === 401 || insRes.status === 403) {
      e.target.value = '';
      return;
    }
    inspectData = await insRes.json().catch(() => null);
    if (!insRes.ok) {
      showToast(`백업 파일 검사 실패: ${(inspectData && inspectData.detail) || '알 수 없는 오류'}`, 'error');
      e.target.value = '';
      return;
    }
    if (inspectData && !inspectData.valid) {
      await alertAsync({
        title: inspectData.kind === 'paperdana_biblio_xlsx' ? '서지정보 파일이 선택되었습니다' : '복원할 수 없는 파일',
        subtitle: file.name,
        message: inspectData.message || '올바른 Paperdana DB 백업 파일이 아닙니다.',
        confirmText: '확인'
      });
      e.target.value = '';
      return;
    }
  } catch (err) {
    showToast('백업 파일 사전 검사 중 오류 발생', 'error');
    e.target.value = '';
    return;
  }

  const typeDesc = isXlsx ? 'DB 구조 엑셀(.xlsx) 파일' : 'DB 스냅샷(.db) 파일';
  let detailHtml = `
    <div class="restore-inspect-box">
      <div>선택한 ${typeDesc} <strong>${escapeHtml(file.name)}</strong>(으)로 <strong>현재 서재의 DB 전체를 교체</strong>합니다. PDF 파일은 변경되지 않으며, 복원 직전 현재 DB가 자동 백업됩니다.</div>
  `;
  if (inspectData) {
    const libNameLine = inspectData.backup_library_name
      ? `<div>• <strong>백업 서재명</strong>: ${escapeHtml(inspectData.backup_library_name)}</div>`
      : '';
    detailHtml += `
      <div class="restore-inspect-meta">
        ${libNameLine}
        <div>• <strong>백업 논문 / 컬렉션</strong>: ${inspectData.backup_papers_count ?? 0}편 / ${inspectData.backup_collections_count ?? 0}개</div>
        <div>• <strong>현재 서재 폴더와 일치하는 PDF</strong>: ${inspectData.matching_pdfs_count ?? 0}편</div>
      </div>
    `;
    if (inspectData.library_mismatch && Array.isArray(inspectData.warnings) && inspectData.warnings.length > 0) {
      detailHtml += `
        <div class="restore-inspect-warning">
          <strong>다른 서재 백업 주의</strong>
          ${inspectData.warnings.map(w => `<div>• ${escapeHtml(w)}</div>`).join('')}
          <div>• 다른 서재의 논문을 옮기려는 경우 <strong>패키지 관리 &gt; .zip 가져오기</strong> 또는 <strong>이 서재로 병합</strong>을 이용해 주세요.</div>
        </div>
      `;
    }
  }
  detailHtml += '</div>';

  const ok = await confirmAsync({
    title: inspectData && inspectData.library_mismatch ? '다른 서재 DB로 교체 복원 경고' : (isXlsx ? 'DB 구조 엑셀로 DB 교체 복원' : '백업 파일로 DB 교체 복원'),
    subtitle: file.name,
    body: detailHtml,
    confirmText: inspectData && inspectData.library_mismatch ? '위험을 이해하고 교체 복원' : 'DB 교체 복원',
    confirmClass: 'btn-danger'
  });
  if (!ok) {
    e.target.value = '';
    return;
  }

  showToast('백업 파일 업로드하여 복원 중...', 'info');
  const formData = new FormData();
  formData.append('file', file);

  try {
    const res = await doFetch('/api/backups/upload-restore', {
      method: 'POST',
      body: formData
    });
    const data = await res.json();
    if (res.ok) {
      let statsText = '';
      if (isXlsx && data.record_counts) {
        const pCnt = data.record_counts.papers ?? 0;
        const cCnt = data.record_counts.collections ?? 0;
        statsText = `<br>• 복원 논문 수: ${pCnt}건<br>• 복원 컬렉션 수: ${cCnt}건`;
      }
      await alertAsync({
        title: '데이터베이스 복원 완료',
        subtitle: `복원 전 백업: ${data.safety_backup || '생성됨'}`,
        body: `데이터베이스 복원이 완료되었습니다.${statsText} 새로고침하여 변경사항을 반영합니다.`,
        confirmText: '새로고침'
      });
      reloadToLibraryMain(50);
    } else {
      showToast(`업로드 복원 실패: ${data.detail || '알 수 없는 오류'}`, 'error');
    }
  } catch (err) {
    showToast(`업로드 중 오류 발생`, 'error');
  } finally {
    e.target.value = '';
  }
}

// Expose handlers to window for inline onclick attributes
window.restoreFromSnapshot = restoreFromSnapshot;
window.deleteBackupSnapshot = deleteBackupSnapshot;

// ==============================================================================
// Section 6-2: Trash Management (휴지통 관리)
// ==============================================================================
// 휴지통 목록의 삭제 일시는 초 단위까지 보여 준다: 'YYYY-MM-DD HH:MM:SS'.
// raw DB 값(SQLite CURRENT_TIMESTAMP)은 UTC 이고 존 표시가 없으므로
// formatDateTimeString() 의 UTC 보정 로직을 반드시 거쳐야 한다. (KST +9 오차 방지)
async function loadTrashPapers() {
  const tableBody = document.getElementById('trashTableBody');
  const countBadge = document.getElementById('trashCountBadge');
  if (!tableBody) return;

  try {
    tableBody.innerHTML = `<li class="trash-list-empty">휴지통 목록을 불러오는 중...</li>`;
    const res = await fetch('/api/papers/trash');
    if (!res.ok) throw new Error('휴지통 목록 조회 실패');
    const data = await res.json();
    const papers = data.papers || [];

    if (countBadge) countBadge.textContent = `${papers.length}개 보관 중`;

    if (papers.length === 0) {
      tableBody.innerHTML = `<li class="trash-list-empty">휴지통이 비어 있습니다.</li>`;
      return;
    }

    // 3행 스택 렌더링. 설정 패널 폭(600px)이 고정이라 열을 늘릴 수 없으므로
    // 정보를 세로로 쌓아 가로 스크롤을 원천 차단한다.
    //   행1: 제목
    //   행2: 저자 · 발행연도                          [메모 유무] [연결 문서 유무]
    //   행3: 삭제 일시: YYYY-MM-DD HH:MM:SS
    // 액션 3종은 흐름에 두지 않고 항목 오른쪽에 절대 배치한다(CSS).
    // 버튼 높이가 행 높이를 밀어올려 날짜 줄만 공중에 뜨던 문제를 제거한다.
    tableBody.innerHTML = papers.map(p => {
      const titleDisplay = escapeHtml(p.title || p.filename || '제목 없음');
      const rawAuthors = typeof p.authors === 'string' ? p.authors.trim() : '';
      const isAuthorUnknown = !rawAuthors || rawAuthors.toLowerCase() === 'unknown' || rawAuthors === '저자 미상' || rawAuthors === '(저자 미상)';
      const authorsDisplay = escapeHtml(isAuthorUnknown ? '(저자 미상)' : rawAuthors);
      const yearRaw = p.year === null || p.year === undefined ? '' : String(p.year).trim();
      const isYearUnknown = !yearRaw || yearRaw.toLowerCase() === 'unknown' || yearRaw === '미상' || yearRaw === '연도 미상' || yearRaw === '(연도 미상)';
      const yearDisplay = isYearUnknown ? '(연도 미상)' : (/^\d{4}$/.test(yearRaw) ? yearRaw : escapeHtml(yearRaw));
      const dateFull = escapeHtml(formatDateTimeString(p.updated_at, true));

      const hasNotes = !!(p.notes && String(p.notes).trim().length > 0);
      const hasAttachments = !!(p.has_attachment || p.has_attachments || p.attachment || p.link_url || p.google_doc_url);
      const linkedFileName = p.attachment_name || (p.attachment && p.attachment.original_name) || (p.link_url || p.google_doc_url ? '연결 웹 링크 등록됨' : '');
      const notesSnippet = hasNotes ? String(p.notes).trim() : '';
      const notesTooltip = hasNotes
        ? `메모: ${escapeHtml(notesSnippet.slice(0, 80))}${notesSnippet.length > 80 ? '...' : ''}`
        : '메모 없음';
      const filesTooltip = hasAttachments
        ? `연결 문서: ${escapeHtml(linkedFileName || '별도 문서 연결됨')}`
        : '연결 문서 없음';

      // 유무를 '표시/미표시'가 아니라 '켜짐/꺼짐' 두 상태로 항상 보여 준다.
      // 꺼진 칩은 CSS(.is-off)에서 흐리게 처리해 대비로 읽힌다.
      const badgesHtml = `
        <div class="trash-item-badges">
          <span class="sys-chip chip-notes${hasNotes ? '' : ' is-off'}" data-tooltip="${notesTooltip}">${getMarkerSvg('memo')}</span>
          <span class="sys-chip chip-files${hasAttachments ? '' : ' is-off'}" data-tooltip="${filesTooltip}">${getMarkerSvg('attachment')}</span>
        </div>`;

      return `
        <li class="trash-item">
          <div class="trash-item-title">${titleDisplay}</div>
          <div class="trash-item-line">
            <div class="trash-item-credit">
              <span class="trash-item-authors">${authorsDisplay}</span>
              ${yearDisplay ? `<span class="trash-item-sep">·</span><span class="trash-item-year">${yearDisplay}</span>` : ''}
              ${badgesHtml}
            </div>
          </div>
          <div class="trash-item-line">
            <div class="trash-item-date">삭제 일시: ${dateFull}</div>
          </div>
          <div class="trash-item-actions">
            <button type="button" class="btn-action-sm btn-action-bundle btn-action-icon" data-action="bundle-trash" data-id="${p.id}" data-tooltip="통합 다운" aria-label="통합 다운">
              ${lucideIcon('download', `width="12" height="12"`)}
            </button>
            <button type="button" class="btn-action-sm btn-action-restore btn-action-icon" data-action="restore-trash" data-id="${p.id}" title="서가로 복구" aria-label="서가로 복구">
              ${lucideIcon('rotate-ccw', `width="12" height="12"`)}
            </button>
            <button type="button" class="btn-action-sm btn-action-permanent btn-action-icon" data-action="permanent-delete-trash" data-id="${p.id}" title="영구 삭제" aria-label="영구 삭제">
              ${lucideIcon('trash-2', `width="12" height="12"`)}
            </button>
          </div>
        </li>
      `;
    }).join('');

    tableBody.querySelectorAll('[data-action]').forEach(btn => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const hasCap = (cap) => (typeof PaperdanaCore !== 'undefined' && typeof PaperdanaCore.hasCapability === 'function')
          ? PaperdanaCore.hasCapability(cap)
          : true;
        const action = btn.dataset.action;
        const id = Number(btn.dataset.id);
        if (action === 'bundle-trash') {
          if (hasCap('export_library')) downloadTrashPaperBundle(id);
        } else if (action === 'restore-trash') {
          if (hasCap('soft_delete')) restoreTrashPaper(id);
        } else if (action === 'permanent-delete-trash') {
          if (hasCap('permanent_delete')) permanentDeleteTrashPaper(id);
        }
      });
    });
  } catch (err) {
    console.error(err);
    tableBody.innerHTML = `<li class="trash-list-empty" style="color: var(--accent-red);">휴지통 목록을 불러오지 못했습니다: ${escapeHtml(err.message)}</li>`;
  }
}

async function restoreTrashPaper(paperId) {
  try {
    const res = await fetch(`/api/papers/${paperId}/restore`, { method: 'POST' });
    if (!res.ok) throw new Error('논문 복구 실패');
    const data = await res.json();
    if (data.is_missing) {
      showToast('서가 복구 완료 (원본 파일 누락)', 'warning');
    } else {
      showToast('논문 서가 복구 완료', 'success');
    }
    await loadTrashPapers();
    await loadPapers();
    await loadCollections();
    if (typeof loadStats === 'function') await loadStats();
  } catch (err) {
    showToast(`복구 오류`, 'error');
  }
}

async function permanentDeleteTrashPaper(paperId) {
  const ok = await confirmAsync({
    title: '논문 영구 삭제',
    body: '원본 PDF, 메모, 마커, 연결 문서 및 컬렉션 정보가 모두 영구 삭제되며 되돌릴 수 없습니다. 삭제할까요?',
    confirmText: '영구 삭제',
    confirmClass: 'btn-danger'
  });
  if (!ok) return;

  try {
    const res = await fetch(`/api/papers/${paperId}?permanent=true`, { method: 'DELETE' });
    if (!res.ok) throw new Error('영구 삭제 실패');
    if (typeof window.invalidateReaderFrame === 'function') {
      window.invalidateReaderFrame(paperId, { closeTabs: true });
    }
    showToast('논문 영구 삭제 완료', 'info');
    await loadTrashPapers();
    await loadPapers();
    await loadCollections();
    if (typeof loadStats === 'function') await loadStats();
  } catch (err) {
    showToast(`영구 삭제 오류`, 'error');
  }
}

async function restoreAllTrash() {
  const countBadge = document.getElementById('trashCountBadge');
  if (countBadge && countBadge.textContent.includes('0개')) {
    showToast('복구할 논문 없음: 휴지통 비어있음', 'info');
    return;
  }

  const ok = await confirmAsync({
    title: '휴지통 전체 복구',
    body: '휴지통에 있는 모든 논문을 서가로 복구할까요?',
    confirmText: '전체 복구',
    confirmClass: 'btn-primary'
  });
  if (!ok) return;

  try {
    const res = await fetch('/api/papers/trash/restore-all', { method: 'POST' });
    if (!res.ok) throw new Error('전체 복구 통신 실패');
    const data = await res.json();
    showToast(data.message || '모든 논문 서가 복구 완료', 'success');
    await loadTrashPapers();
    await loadPapers();
    await loadCollections();
    if (typeof loadStats === 'function') await loadStats();
  } catch (err) {
    showToast(`전체 복구 오류`, 'error');
  }
}
window.restoreAllTrash = restoreAllTrash;

async function emptyTrashAll() {
  const ok = await confirmAsync({
    title: '휴지통 전체 비우기',
    body: '휴지통의 모든 논문과 원본 PDF, 메모, 연결 문서가 디스크에서 영구 삭제되며 되돌릴 수 없습니다. 비울까요?',
    confirmText: '휴지통 비우기',
    confirmClass: 'btn-danger'
  });
  if (!ok) return;

  try {
    const res = await fetch('/api/papers/trash/empty', { method: 'DELETE' });
    if (!res.ok) throw new Error('휴지통 비우기 실패');
    const data = await res.json();
    showToast(data.message || '휴지통 비우기 완료', 'info');
    await loadTrashPapers();
    await loadPapers();
    await loadCollections();
    if (typeof loadStats === 'function') await loadStats();
  } catch (err) {
    showToast(`휴지통 비우기 오류`, 'error');
  }
}

window.restoreTrashPaper = restoreTrashPaper;
window.permanentDeleteTrashPaper = permanentDeleteTrashPaper;
window.emptyTrashAll = emptyTrashAll;
window.loadTrashPapers = loadTrashPapers;

function downloadTrashPaperBundle(paperId) {
  if (window.PaperdanaCore && typeof window.PaperdanaCore.downloadApiFile === 'function') {
    window.PaperdanaCore.downloadApiFile(`/api/papers/${paperId}/bundle`, {
      fallbackFilename: `paper_${paperId}_package.zip`
    });
    return;
  }
  const a = document.createElement('a');
  a.href = `/api/papers/${paperId}/bundle`;
  document.body.appendChild(a);
  a.click();
  a.remove();
}
window.downloadTrashPaperBundle = downloadTrashPaperBundle;

async function handleDropToUncategorized(paperId) {
  try {
    const targetPaper = state.papers.find(p => p.id === paperId);
    let prevCollections = targetPaper && targetPaper.collections ? targetPaper.collections : null;
    if (!prevCollections) {
      const res = await fetch(`/api/papers/${paperId}`);
      if (res.ok) {
        const fullP = await res.json();
        prevCollections = fullP.collections || [];
      }
    }
    const prevColIds = (prevCollections || []).map(c => (typeof c === 'object' && c !== null ? c.id : c)).filter(id => id !== undefined && id !== null);
    if (prevColIds.length === 0) {
      showToast('이미 미분류 상태인 논문', 'info');
      return;
    }

    const updateRes = await fetch(`/api/papers/${paperId}/collections`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ collection_ids: [] })
    });
    if (!updateRes.ok) throw new Error('컬렉션 해제 실패');

    await loadPapers();
    await loadCollections();
    if (typeof loadStats === 'function') await loadStats();

    showToast('컬렉션 해제 및 미분류 이동 완료', 'warning', 6000, {
      label: '실행 취소',
      onClick: async () => {
        try {
          const restoreRes = await fetch(`/api/papers/${paperId}/collections`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ collection_ids: prevColIds })
          });
          if (restoreRes.ok) {
            await loadPapers();
            await loadCollections();
            if (typeof loadStats === 'function') await loadStats();
            showToast('컬렉션 소속 복구 완료', 'success');
          } else {
            showToast('컬렉션 복구 실패', 'error');
          }
        } catch (err) {
          console.error(err);
          showToast(`복구 중 오류`, 'error');
        }
      }
    });
  } catch (err) {
    console.error(err);
    showToast(`미분류 이동 중 오류`, 'error');
  }
}
window.handleDropToUncategorized = handleDropToUncategorized;

function handleOpenAttachmentById(attId, paperOverride = null) {
  const targetPaper = paperOverride || state.selectedPaper;
  if (!targetPaper) return;
  const atts = targetPaper.attachments || (targetPaper.attachment ? [targetPaper.attachment] : []);
  const att = atts.find(a => Number(a.id) === Number(attId));
  if (att && window.Addons && typeof window.Addons.openAttachmentInViewer === 'function') {
    const opened = window.Addons.openAttachmentInViewer({
      kind: 'paper',
      id: Number(att.id),
      paperId: Number(targetPaper.id),
      name: att.original_name || att.filename || '',
      ext: att.file_ext || '',
      ownerTitle: targetPaper.title || '',
    });
    if (opened) return;
  }
  const rawAttUrl = `/api/papers/${targetPaper.id}/attachments/${attId}/view`;
  window.open(window.PaperdanaCore?.withLibParam ? window.PaperdanaCore.withLibParam(rawAttUrl) : rawAttUrl, '_blank');
}

async function handleUnlinkAttachmentById(attId) {
  if (!state.selectedPaper) return;
  const paperId = state.selectedPaper.id;
  const atts = state.selectedPaper.attachments || [];
  const att = atts.find(a => a.id === attId);
  const name = att ? att.original_name : '이 연구 문서';
  const ok = await confirmAsync({
    title: '연구 문서 연결 해제',
    subtitle: name,
    body: `'${escapeHtml(name)}' 문서의 연결을 해제할까요? 파일은 attachments/ 폴더에 그대로 유지됩니다.`,
    confirmText: '연결 해제',
    confirmClass: 'btn-secondary'
  });
  if (!ok) return;
  try {
    const res = await fetch(`/api/papers/${paperId}/attachments/${attId}/unlink`, { method: 'POST' });
    if (!res.ok) throw new Error('연결 해제 실패');
    state.selectedPaper.attachments = (state.selectedPaper.attachments || []).filter(a => a.id !== attId);
    state.selectedPaper.attachment = state.selectedPaper.attachments[0] || null;
    state.selectedPaper.has_attachment = state.selectedPaper.attachments.length > 0 || !!(state.selectedPaper.link_url || state.selectedPaper.google_doc_url);
    renderAllConnectedResources(state.selectedPaper);
    showToast('연구 문서 연결 해제 완료 (파일 보존)', 'info')
  } catch (err) {
    showToast(`연결 해제 실패`, 'error');
  }
}

async function handleDeleteAttachmentById(attId) {
  if (!state.selectedPaper) return;
  const paperId = state.selectedPaper.id;
  const atts = state.selectedPaper.attachments || [];
  const att = atts.find(a => a.id === attId);
  const name = att ? att.original_name : '이 연결 문서';
  const ok = await confirmAsync({
    title: '연결 문서 영구 삭제',
    subtitle: name,
    body: `'${escapeHtml(name)}' 문서를 연결 해제하고 디스크(attachments/)에서도 삭제할까요?`,
    confirmText: '영구 삭제',
    confirmClass: 'btn-danger'
  });
  if (!ok) return;
  try {
    const res = await fetch(`/api/papers/${paperId}/attachments/${attId}?delete_file=true`, { method: 'DELETE' });
    if (!res.ok) throw new Error('삭제 실패');
    state.selectedPaper.attachments = (state.selectedPaper.attachments || []).filter(a => a.id !== attId);
    state.selectedPaper.attachment = state.selectedPaper.attachments[0] || null;
    state.selectedPaper.has_attachment = state.selectedPaper.attachments.length > 0 || !!(state.selectedPaper.link_url || state.selectedPaper.google_doc_url);
    renderAllConnectedResources(state.selectedPaper);
    showToast('연구 문서 및 파일 완전 삭제 완료', 'success');
  } catch (err) {
    showToast(`삭제 실패`, 'error');
  }
}

async function handleDeleteWebLinkById(linkId) {
  if (!state.selectedPaper) return;
  const paperId = state.selectedPaper.id;
  const ok = await confirmAsync({
    title: '웹 링크 해제',
    body: '연결된 웹 링크를 해제하시겠습니까?',
    confirmText: '해제',
    confirmClass: 'btn-secondary'
  });
  if (!ok) return;
  try {
    const res = await fetch(`/api/papers/${paperId}/web-links/${linkId}`, { method: 'DELETE' });
    if (!res.ok) throw new Error('해제 실패');
    const data = await res.json();
    state.selectedPaper.web_links = data.links || [];
    state.selectedPaper.link_url = data.paper?.link_url || '';
    state.selectedPaper.google_doc_url = data.paper?.google_doc_url || '';
    state.selectedPaper.has_attachment = data.paper?.has_attachment;
    renderAllConnectedResources(state.selectedPaper);
    showToast('웹 링크 해제됨', 'info');
  } catch (err) {
    showToast(`해제 실패`, 'error');
  }
}

async function openEditWebLinkModal(linkId, currentUrl, currentTitle) {
  if (!state.selectedPaper) return;
  const paperId = state.selectedPaper.id;
  const newUrl = prompt('웹 링크 URL을 입력하세요:', currentUrl);
  if (newUrl === null) return;
  let trimmed = newUrl.trim();
  if (!trimmed) {
    showToast('URL을 입력해주세요.', 'warning');
    return;
  }
  // Auto-prepend https:// if no scheme is specified (e.g. naver.com -> https://naver.com)
  if (!/^https?:\/\//i.test(trimmed)) {
    trimmed = 'https://' + trimmed;
  }
  try {
    const res = await fetch(`/api/papers/${paperId}/web-links/${linkId}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ url: trimmed, title: currentTitle || '' })
    });
    if (!res.ok) throw new Error('수정 실패');
    const data = await res.json();
    state.selectedPaper.web_links = data.links || [];
    renderAllConnectedResources(state.selectedPaper);
    showToast('웹 링크 수정 완료', 'success');
  } catch (err) {
    showToast(`수정 실패`, 'error');
  }
}

window.handleOpenAttachmentById = handleOpenAttachmentById;
window.handleUnlinkAttachmentById = handleUnlinkAttachmentById;
window.handleDeleteAttachmentById = handleDeleteAttachmentById;
window.handleDeleteWebLinkById = handleDeleteWebLinkById;
window.openEditWebLinkModal = openEditWebLinkModal;

/* ==============================================================================
   Section 7: Multi-Library Vault Switcher & Management
   ============================================================================== */
let libraryState = {
  current: null,
  recent_libraries: [],
  discovered_libraries: []
};
let _lastKnownReadOnlyState = null;

async function syncVaultReadOnlyState(serverReadOnly) {
  if (typeof serverReadOnly !== 'boolean' || !libraryState.current) return;
  const prevRo = (_lastKnownReadOnlyState !== null)
    ? _lastKnownReadOnlyState
    : Boolean(libraryState.current.read_only);
  _lastKnownReadOnlyState = serverReadOnly;
  if (prevRo === serverReadOnly && Boolean(libraryState.current.read_only) === serverReadOnly) return;

  libraryState.current.read_only = serverReadOnly;
  if (!serverReadOnly) {
    libraryState.current.locked_by = '';
    libraryState.current.locked_since = '';
  }
  renderLibraryUI();

  if (prevRo === true && serverReadOnly === false) {
    try { await loadLibraries(); } catch (_) { }
    if (typeof loadPapers === 'function') {
      try { await loadPapers(false); } catch (_) { }
    }
    if (typeof loadCollections === 'function') {
      try { loadCollections(); } catch (_) { }
    }
    if (typeof showToast === 'function') {
      showToast('서재 쓰기 권한이 자동 복구됨', 'success');
    }
  } else if (prevRo === false && serverReadOnly === true) {
    try { await loadLibraries(); } catch (_) { }
  }
}
window.syncVaultReadOnlyState = syncVaultReadOnlyState;

async function loadLibraries() {
  try {
    const doFetch = window.adminFetch || fetch;
    const res = await doFetch('/api/libraries');
    if (!res.ok) return false;
    const data = await res.json();
    // 다중 서재 동시 서빙: 이 창이 이미 서재를 그리고 있는데 /api/libraries 가 다른 서재로 폴백했다면
    // 현재 서재가 공유 해제되었거나 삭제된 상태이므로 조용히 덮어쓰지 않고 안전 이동 흐름으로 넘긴다.
    const renderedLibId = libraryState.current && libraryState.current.id;
    if (data.current && data.current.id && renderedLibId && state.activeLibraryId
        && data.current.id !== state.activeLibraryId
        && !window._isSwitchingLibrary && !window._isRestoringLibrary
        && typeof window.handleLibraryUnavailable === 'function') {
      const reason = (!data.is_local && Array.isArray(data.accessible_libraries)
        && !data.accessible_libraries.some(l => l && l.id === state.activeLibraryId))
        ? 'access_denied'
        : 'not_found';
      window.handleLibraryUnavailable(reason, {
        fallbackLibraryId: data.current.id,
        fallbackLibraryPath: data.current.path || ''
      });
      return false;
    }
    libraryState.current = data.current;
    libraryState.accessible_libraries = data.accessible_libraries || [];
    libraryState.shared_library_ids = data.shared_library_ids || [];
    libraryState.multi_library_enabled = Boolean(data.multi_library_enabled);
    libraryState.no_shared_library = Boolean(data.no_shared_library);
    try {
      document.documentElement.setAttribute('data-multi-library', libraryState.multi_library_enabled ? '1' : '0');
    } catch (_) { }
    if (data.current) {
      _lastKnownReadOnlyState = Boolean(data.current.read_only);
      state.activeLibraryId = data.current.id || '';
      state.activeLibraryPath = data.current.path || '';
      if (window.PaperdanaCore && typeof window.PaperdanaCore.setStoredActiveLibraryId === 'function') {
        window.PaperdanaCore.setStoredActiveLibraryId(data.current.id || '', data.current.path || '');
      } else {
        try { localStorage.setItem('paperdana_active_lib_id', data.current.id || ''); } catch (_) { }
        try { localStorage.setItem('paperdana_active_lib_path', data.current.path || ''); } catch (_) { }
      }
      if (data.current.name) {
        try { localStorage.setItem('paperdana_current_lib_name', data.current.name); } catch (_) { }
      }
    } else if (data.no_shared_library) {
      showToast('현재 원격으로 공유된 서재가 없습니다.', 'info');
    }
    libraryState.default_base_dir = data.default_base_dir || '';
    libraryState.is_local = (data.is_local !== false);
    libraryState.recent_libraries = data.recent_libraries || [];
    libraryState.discovered_libraries = data.discovered_libraries || [];
    renderLibraryUI();

    // Trigger Welcome Setup Wizard if first-run / setup required
    if (data.needs_setup) {
      openWelcomeSetupModal(data.default_base_dir, data.discovered_libraries, libraryState.is_local);
      return false;
    }
    return true;
  } catch (err) {
    console.warn('Failed to load libraries:', err);
    return false;
  }
}

function renderLibraryUI() {
  const isRo = !!libraryState.current?.read_only;
  const lockedBy = libraryState.current?.locked_by || '';
  const lockedSince = libraryState.current?.locked_since || '';

  const sidebarLibName = document.getElementById('sidebarLibraryName');
  if (sidebarLibName) {
    sidebarLibName.textContent = (libraryState.current?.name || '내 페이퍼다나 서재') + (isRo ? ' [읽기 전용]' : '');
  }
  const switcherBtn = document.getElementById('librarySwitcherBtn');
  if (switcherBtn && libraryState.current) {
    const libName = libraryState.current.name || '내 페이퍼다나 서재';
    const roNotice = isRo ? '\n(다른 PC 점유 중 - 읽기 전용)' : '';
    switcherBtn.setAttribute('data-tooltip', `${libName}${roNotice}\n경로: ${libraryState.current.path}`);
  }

  // 0-1. Read-only Vault Slim Notification Banner (Main View)
  const roBanner = document.getElementById('readonlyVaultBanner');
  const roBannerText = document.getElementById('readonlyBannerText');
  if (roBanner) {
    if (isRo) {
      roBanner.style.display = 'flex';
      if (roBannerText) {
        if (lockedBy) {
          roBannerText.innerHTML = `현재 서재는 다른 컴퓨터(<strong>${escapeHtml(lockedBy)}</strong>)에서 사용 중이어서 읽기 전용으로 열려 있습니다.`;
        } else {
          roBannerText.textContent = '현재 서재는 다른 컴퓨터에서 사용 중이어서 읽기 전용으로 열려 있습니다.';
        }
      }
    } else {
      roBanner.style.display = 'none';
    }
  }

  // 0-2. Settings Panel Data: Vault Lock Status Card
  const vaultLockCard = document.getElementById('vaultLockStatusCard');
  if (vaultLockCard) {
    if (isRo) {
      vaultLockCard.style.display = 'flex';
      const hostVal = document.getElementById('vaultLockHostVal');
      if (hostVal) hostVal.textContent = lockedBy || '알 수 없음';
      const sinceItem = document.getElementById('vaultLockSinceItem');
      const sinceVal = document.getElementById('vaultLockSinceVal');
      if (sinceItem && sinceVal) {
        if (lockedSince) {
          sinceItem.style.display = 'flex';
          sinceVal.textContent = lockedSince.replace('T', ' ').slice(0, 19);
        } else {
          sinceItem.style.display = 'none';
        }
      }
      const descEl = document.getElementById('vaultLockCardDesc');
      if (descEl) {
        descEl.innerHTML = `현재 이 서재는 다른 컴퓨터(${lockedBy ? `<strong>${escapeHtml(lockedBy)}</strong>` : '다른 호스트'})에서 열려 있어 동시 쓰기 충돌을 막기 위해 <strong>읽기 전용</strong>으로 열려 있습니다.`;
      }
    } else {
      vaultLockCard.style.display = 'none';
    }
  }

  // Settings Panel Data Update
  const setPathEl = document.getElementById('settingsCurrentLibPath');
  if (setPathEl && libraryState.current) {
    const libPath = libraryState.current.path || '';
    const badgeEl = document.getElementById('settingsCurrentLibPathWrap');
    const copyBtn = document.getElementById('btnCopyLibPath');
    const openFolderBtn = document.getElementById('btnOpenLibFolder');
    if (libPath) {
      setPathEl.textContent = libPath;
      setPathEl.removeAttribute('title');
      setPathEl.classList.remove('is-path-hidden', 'conn-same-network', 'conn-external');
      if (badgeEl) badgeEl.removeAttribute('title');
      if (copyBtn) copyBtn.hidden = false;
      if (openFolderBtn) openFolderBtn.hidden = false;
    } else {
      // 원격 접속이면 서버가 보안상 경로를 비워 보낸다 (SEC-08). 빈칸 대신 이유를 적고 복사·열기 버튼은 숨긴다 (v0.10.1)
      setPathEl.textContent = '비공개 (원격 접속)';
      setPathEl.removeAttribute('title');
      setPathEl.classList.add('is-path-hidden');
      if (badgeEl) badgeEl.removeAttribute('title');
      if (copyBtn) copyBtn.hidden = true;
      if (openFolderBtn) openFolderBtn.hidden = true;
      applyHiddenPathConnectionColor(setPathEl);
    }
  }
  const setPaperCountEl = document.getElementById('settingsLibPaperCount');
  if (setPaperCountEl && libraryState.current) {
    setPaperCountEl.textContent = `논문: ${libraryState.current.total_papers}편`;
  }
  const setDbSizeEl = document.getElementById('settingsLibDbSize');
  if (setDbSizeEl && libraryState.current) {
    setDbSizeEl.textContent = `DB: ${libraryState.current.db_size_formatted || '-'}`;
  }

  // 1. Render Hub Discovered Libraries (Default Library Hub)
  const hubGroupEl = document.getElementById('libHubGroup');
  const hubListEl = document.getElementById('libHubList');
  if (hubGroupEl && hubListEl) {
    hubListEl.innerHTML = '';
    const hubLibs = libraryState.discovered_libraries || [];
    if (hubLibs.length > 0) {
      hubGroupEl.style.display = 'block';
      hubLibs.forEach(lib => {
        const itemEl = document.createElement('div');
        itemEl.className = `lib-recent-item ${lib.is_current ? 'active' : ''}`;

        const infoEl = document.createElement('div');
        infoEl.className = 'lib-recent-info';
        infoEl.style.cursor = lib.is_current ? 'default' : 'pointer';
        infoEl.innerHTML = `
          <div class="lib-recent-header-line">
            <span class="lib-recent-name">${escapeHtml(lib.name)}</span>
            <span class="badge" style="font-size: 0.65rem; padding: 0.05rem 0.35rem; background: var(--accent-blue-soft); color: var(--accent-blue);">${lib.papers_count || 0}편</span>
          </div>
          <span class="lib-recent-path">${escapeHtml(lib.path)}</span>
        `;
        infoEl.addEventListener('click', () => {
          if (lib.is_current) return;
          switchLibrary(lib.path || lib.id, false, { libraryId: lib.id || '', name: lib.name || '' });
        });
        itemEl.appendChild(infoEl);

        if (lib.is_current) {
          const activeMark = document.createElement('span');
          activeMark.className = 'lib-recent-active-check';
          activeMark.setAttribute('data-tooltip', '현재 활성 서재');
          activeMark.innerHTML = `
            ${lucideIcon('activity', `width="14" height="14"`)}
          `;
          itemEl.appendChild(activeMark);
        }
        hubListEl.appendChild(itemEl);
      });
    } else {
      hubGroupEl.style.display = 'none';
    }
  }

  // 2. Render Recent Libraries Dropdown (Filter out libraries already in Hub to avoid repetition)
  const recentListEl = document.getElementById('libRecentList');
  const recentGroupEl = document.getElementById('libRecentGroup');
  const recentHeaderEl = document.getElementById('libRecentHeader');
  if (!recentListEl) return;
  recentListEl.innerHTML = '';

  const libKey = (l) => (l && (l.id || (l.path || '').toLowerCase().replace(/\\/g, '/'))) || '';
  const hubPaths = new Set((libraryState.discovered_libraries || []).map(libKey).filter(Boolean));
  const filteredRecents = libraryState.recent_libraries.filter(l => !hubPaths.has(libKey(l)));

  if (filteredRecents.length === 0) {
    if (libraryState.discovered_libraries.length > 0) {
      // Hub already displays all libraries, hide empty recent group
      if (recentGroupEl) recentGroupEl.style.display = 'none';
    } else {
      if (recentGroupEl) recentGroupEl.style.display = 'block';
      if (recentHeaderEl) recentHeaderEl.style.display = 'none';
      const emptyItem = document.createElement('div');
      emptyItem.className = 'lib-recent-item';
      emptyItem.style.color = 'var(--text-muted)';
      emptyItem.style.fontSize = '0.78rem';
      emptyItem.textContent = '최근 서재 기록이 없습니다.';
      recentListEl.appendChild(emptyItem);
    }
    return;
  }

  if (recentGroupEl) recentGroupEl.style.display = 'block';
  if (recentHeaderEl) recentHeaderEl.style.display = 'block';

  filteredRecents.forEach(lib => {
    const itemEl = document.createElement('div');
    itemEl.className = `lib-recent-item ${lib.is_current ? 'active' : ''} ${!lib.exists ? 'missing' : ''}`;

    const infoEl = document.createElement('div');
    infoEl.className = 'lib-recent-info';
    infoEl.style.cursor = lib.is_current ? 'default' : 'pointer';
    infoEl.innerHTML = `
      <div class="lib-recent-header-line">
        <span class="lib-recent-name">${escapeHtml(lib.name)}</span>
        ${!lib.exists ? '<span class="badge badge-missing-lib">삭제됨</span>' : ''}
      </div>
      <span class="lib-recent-path" data-tooltip="${escapeHtml(lib.path)}">${escapeHtml(lib.path)}</span>
    `;

    infoEl.addEventListener('click', async () => {
      if (lib.is_current) return;
      if (!lib.exists) {
        const ok = await confirmAsync({
          title: '서재 목록 정리',
          subtitle: lib.name,
          body: `'${escapeHtml(lib.name)}' 서재 폴더가 디스크에 존재하지 않습니다.<br>최근 서재 목록에서 제거하시겠습니까?`,
          confirmText: '목록에서 제거',
          confirmClass: 'btn-danger'
        });
        if (ok) {
          removeRecentLibrary(lib.path || lib.id);
        }
        return;
      }
      switchLibrary(lib.path || lib.id, false, { libraryId: lib.id || '', name: lib.name || '' });
    });

    itemEl.appendChild(infoEl);

    if (lib.is_current) {
      const activeMark = document.createElement('span');
      activeMark.className = 'lib-recent-active-check';
      activeMark.setAttribute('data-tooltip', '현재 활성 서재');
      activeMark.innerHTML = `
        ${lucideIcon('activity', `width="14" height="14"`)}
      `;
      itemEl.appendChild(activeMark);
    } else {
      const delBtn = document.createElement('button');
      delBtn.type = 'button';
      delBtn.className = 'btn-remove-recent-lib';
      delBtn.setAttribute('data-tooltip', '최근 서재 목록에서 제거');
      delBtn.innerHTML = `
        ${lucideIcon('x', `width="13" height="13"`)}
      `;
      delBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        removeRecentLibrary(lib.path || lib.id);
      });
      itemEl.appendChild(delBtn);
    }

    recentListEl.appendChild(itemEl);
  });
}

async function triggerNativeFolderBrowse(targetInput) {
  if (!targetInput) return null;
  const isLocalHost = ['localhost', '127.0.0.1', '::1'].includes(window.location.hostname);
  if (!isLocalHost) {
    showToast('원격 접속: 탐색기 대신 경로 직접 입력', 'warning');
    targetInput.focus();
    return null;
  }
  try {
    const initialDir = (targetInput.value || '').trim();
    const res = await fetch('/api/libraries/browse-folder', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ initial_dir: initialDir })
    });
    const data = await res.json();
    if (data.supported && data.selected_path) {
      targetInput.value = data.selected_path;
      targetInput.dispatchEvent(new Event('input', { bubbles: true }));
      return data.selected_path;
    }
    if (data.supported === false) {
      showToast(data.detail || '폴더 선택 창을 열 수 없어 경로를 직접 입력해 주세요.', 'warning');
      targetInput.focus();
    }
  } catch (err) {
    console.warn('Native folder browse error:', err);
  }
  return null;
}

let pathInspectSeq = 0;
let pathInspectController = null;

async function inspectPathFeedback(pathStr, feedbackEl, inputPathEl, options = {}) {
  if (!feedbackEl) return;
  const reqSeq = ++pathInspectSeq;
  if (pathInspectController) {
    try { pathInspectController.abort(); } catch (_) { }
  }
  const cleanPath = (pathStr || '').trim();
  const btnConfirmSwitch = options.confirmBtn || document.getElementById('btnConfirmLibrarySwitch');
  const onBeforeSwitch = typeof options.onBeforeSwitch === 'function' ? options.onBeforeSwitch : null;
  const switchLabel = options.switchLabel || '바로 전환';
  const instantLabel = options.instantLabel || '바로 열기';
  const setConfirmDisabled = (disabled) => {
    if (!btnConfirmSwitch) return;
    btnConfirmSwitch.disabled = disabled;
    if (!disabled) btnConfirmSwitch.removeAttribute('data-tooltip');
  };
  if (!cleanPath) {
    pathInspectController = null;
    feedbackEl.style.display = 'none';
    feedbackEl.innerHTML = '';
    setConfirmDisabled(false);
    return;
  }

  pathInspectController = typeof AbortController === 'function' ? new AbortController() : null;
  try {
    const doFetch = window.adminFetch || fetch;
    const res = await doFetch('/api/libraries/scan-path', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ path: cleanPath }),
      signal: pathInspectController ? pathInspectController.signal : undefined
    });
    if (reqSeq !== pathInspectSeq) return;
    const data = await res.json();
    if (reqSeq !== pathInspectSeq) return;
    if (data.status === 'success') {
      feedbackEl.style.display = 'block';

      // Path normalizer
      const normPath = (p) => (p || '').replace(/\\/g, '/').toLowerCase().replace(/\/+$/, '');
      const currentPathNorm = normPath(libraryState.current?.path);
      const recentPathsNorm = new Set((libraryState.recent_libraries || []).map(l => normPath(l.path)));
      const discoveredPathsNorm = new Set((libraryState.discovered_libraries || []).map(l => normPath(l.path)));

      if (data.type === 'library') {
        setConfirmDisabled(false);

        const isCurrent = (
          (data.id && libraryState.current?.id && data.id === libraryState.current.id)
          || (Boolean(data.path) && normPath(data.path) === currentPathNorm)
        );
        const isRegistered = (
          isCurrent
          || (data.id && (libraryState.recent_libraries || []).some(l => l.id === data.id))
          || (Boolean(data.path) && (recentPathsNorm.has(normPath(data.path)) || discoveredPathsNorm.has(normPath(data.path))))
        );

        let statusNotice = '';
        if (isCurrent) {
          statusNotice = ` <span class="hub-child-lib-badge badge-current" style="margin-left: 6px;">${lucideIcon('activity', 'width="11" height="11"')} 현재 활성 서재</span>`;
        } else if (isRegistered) {
          statusNotice = ` <span class="hub-child-lib-badge badge-registered" style="margin-left: 6px;">${lucideIcon('check', 'width="11" height="11"')} 목록에 등록됨</span>`;
        }

        feedbackEl.style.background = 'var(--accent-green-soft)';
        feedbackEl.style.border = '1px solid var(--accent-green-border)';
        feedbackEl.style.color = 'var(--text-bright)';
        feedbackEl.innerHTML = `
          <div style="display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: 0.5rem;">
            <div>
              ${lucideIcon('folder-check', 'width="16" height="16" style="vertical-align: -3px; color: var(--accent-green); margin-right: 4px;"')}
              <strong>기존 서재 감지됨:</strong> '${escapeHtml(data.name)}' (보관된 논문 ${data.papers_count}편)
              ${statusNotice}
            </div>
            ${(!isCurrent) ? `
              <button type="button" class="btn btn-sm btn-primary btn-feedback-instant-switch" style="font-size: 0.74rem; padding: 0.22rem 0.6rem;">${escapeHtml(instantLabel)}</button>
            ` : ''}
          </div>
        `;
        if (typeof renderLucideIcons === 'function') renderLucideIcons(feedbackEl);

        const btnInstant = feedbackEl.querySelector('.btn-feedback-instant-switch');
        if (btnInstant) {
          btnInstant.addEventListener('click', async (e) => {
            e.stopPropagation();
            if (onBeforeSwitch) await onBeforeSwitch();
            switchLibrary(data.path || data.id);
          });
        }

      } else if (data.type === 'hub') {
        feedbackEl.style.background = 'var(--btn-danger-bg)';
        feedbackEl.style.border = '1px solid var(--btn-danger-border)';
        feedbackEl.style.color = 'var(--text-bright)';

        setConfirmDisabled(true);

        const childLibs = data.child_libraries || [];
        const count = childLibs.length;

        let html = `
          <div class="hub-feedback-wrap">
            <div class="hub-feedback-header">
              <div class="hub-feedback-title">
                ${lucideIcon('folder-tree', 'width="16" height="16" style="vertical-align: -3px; color: var(--accent-yellow); margin-right: 4px;"')}
                <strong>통합 보관소 폴더 감지됨:</strong> 하위 ${count}개 서재 포함
              </div>
              <div class="hub-feedback-desc">
                보관소 폴더 자체는 서재로 직접 열 수 없습니다. 연결하실 하위 개별 서재를 아래에서 선택해 주세요:
              </div>
            </div>
            <div class="hub-child-lib-list">
        `;

        childLibs.forEach((child, idx) => {
          const childNorm = normPath(child.path);
          const isCurrent = (
            (child.id && libraryState.current?.id && child.id === libraryState.current.id)
            || (Boolean(child.path) && childNorm === currentPathNorm)
          );
          const isRegistered = (
            isCurrent
            || (child.id && (libraryState.recent_libraries || []).some(l => l.id === child.id))
            || (Boolean(child.path) && (recentPathsNorm.has(childNorm) || discoveredPathsNorm.has(childNorm)))
          );

          let badgeHtml = '';
          if (isCurrent) {
            badgeHtml = `<span class="hub-child-lib-badge badge-current">${lucideIcon('activity', 'width="11" height="11"')} 현재 활성</span>`;
          } else if (isRegistered) {
            badgeHtml = `<span class="hub-child-lib-badge badge-registered">${lucideIcon('check', 'width="11" height="11"')} 목록에 등록됨</span>`;
          } else {
            badgeHtml = `<span class="hub-child-lib-badge badge-new">${lucideIcon('folder-plus', 'width="11" height="11"')} 미등록 서재</span>`;
          }

          let actionHtml = '';
          if (isCurrent) {
            actionHtml = `<button type="button" class="btn btn-sm btn-hub-action" disabled style="opacity: 0.6; cursor: default;">현재 서재</button>`;
          } else {
            actionHtml = `
              <button type="button" class="btn btn-sm btn-secondary btn-hub-action btn-hub-select" data-index="${idx}">선택</button>
              <button type="button" class="btn btn-sm btn-primary btn-hub-action btn-hub-switch" data-index="${idx}">${escapeHtml(switchLabel)}</button>
            `;
          }

          html += `
            <div class="hub-child-lib-card ${isCurrent ? 'is-current' : ''}" data-index="${idx}">
              <div class="hub-child-lib-info">
                <div class="hub-child-lib-title-row">
                  <span class="hub-child-lib-name">${escapeHtml(child.name)}</span>
                  <span class="hub-child-lib-count">(${child.papers_count || 0}편)</span>
                  ${badgeHtml}
                </div>
                ${child.path ? `<div class="hub-child-lib-path">${escapeHtml(child.path)}</div>` : ''}
              </div>
              <div class="hub-child-lib-actions">
                ${actionHtml}
              </div>
            </div>
          `;
        });

        html += `
            </div>
          </div>
        `;

        feedbackEl.innerHTML = html;
        if (typeof renderLucideIcons === 'function') renderLucideIcons(feedbackEl);

        // Attach event handlers for each child library card and buttons
        childLibs.forEach((child, idx) => {
          const card = feedbackEl.querySelector(`.hub-child-lib-card[data-index="${idx}"]`);
          const btnSelect = feedbackEl.querySelector(`.btn-hub-select[data-index="${idx}"]`);
          const btnSwitch = feedbackEl.querySelector(`.btn-hub-switch[data-index="${idx}"]`);

          const applySelect = () => {
            const targetInput = inputPathEl || document.getElementById('inputLibraryPath');
            if (targetInput && child.path) {
              targetInput.value = child.path;
              inspectPathFeedback(child.path, feedbackEl, targetInput, options);
            }
          };

          if (btnSelect) {
            btnSelect.addEventListener('click', (e) => {
              e.stopPropagation();
              applySelect();
            });
          }

          if (btnSwitch) {
            btnSwitch.addEventListener('click', async (e) => {
              e.stopPropagation();
              if (onBeforeSwitch) await onBeforeSwitch();
              switchLibrary(child.path || child.id);
            });
          }

          if (card && !card.classList.contains('is-current')) {
            card.addEventListener('click', (e) => {
              if (e.target.closest('button')) return;
              applySelect();
            });
          }
        });

      } else {
        setConfirmDisabled(true);
        feedbackEl.style.background = 'var(--btn-danger-bg)';
        feedbackEl.style.border = '1px solid var(--btn-danger-border)';
        feedbackEl.style.color = 'var(--text-bright)';

        if (data.status === 'not_found') {
          feedbackEl.innerHTML = `${lucideIcon('circle-alert', 'width="16" height="16" style="vertical-align: -3px; color: var(--accent-red); margin-right: 4px;"')} <strong>폴더 없음:</strong> 지정된 경로가 존재하지 않습니다. 신규 서재를 생성하려면 '새 서재 만들기' 탭을 이용해 주세요.`;
        } else {
          feedbackEl.innerHTML = `${lucideIcon('circle-alert', 'width="16" height="16" style="vertical-align: -3px; color: var(--accent-red); margin-right: 4px;"')} <strong>서재 아님:</strong> 선택하신 폴더는 Paperdana 서재(data/paperdana.db)가 아닙니다. 새 서재로 시작하려면 '새 서재 만들기' 탭을 이용해 주세요.`;
        }
        if (typeof renderLucideIcons === 'function') renderLucideIcons(feedbackEl);
      }
    } else {
      feedbackEl.style.display = 'none';
      setConfirmDisabled(false);
    }
  } catch (err) {
    if ((err && err.name === 'AbortError') || reqSeq !== pathInspectSeq) return;
    feedbackEl.style.display = 'none';
    setConfirmDisabled(false);
  }
}

function closeLibraryModal() {
  const backdrop = dom.libraryModalBackdrop || document.getElementById('libraryModalBackdrop');
  if (backdrop) {
    backdrop.style.display = 'none';
    backdrop.classList.remove('active');
  }
}
window.closeLibraryModal = closeLibraryModal;

function fallbackCopyLibraryPath(text) {
  try {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand('copy');
    document.body.removeChild(ta);
    if (ok) {
      showToast('서재 경로가 클립보드에 복사됨', 'success');
    } else {
      showToast('클립보드 복사 실패', 'error');
    }
  } catch (e) {
    showToast('클립보드 복사 실패', 'error');
  }
}

function initLibrarySwitcher() {
  const container = document.getElementById('librarySwitcherContainer');
  const triggerBtn = document.getElementById('librarySwitcherBtn');
  const dropdown = document.getElementById('libraryDropdownMenu');
  const btnOpenNew = document.getElementById('btnOpenNewLibrary');
  const btnSettingsSwitch = document.getElementById('btnSettingsSwitchLibrary');

  const backdrop = document.getElementById('libraryModalBackdrop');
  const btnCloseModal = document.getElementById('btnCloseLibraryModal');
  const btnCancelModal = document.getElementById('btnCancelLibraryModal');

  // Modal Tabs & Panels
  const tabBtnNewLib = document.getElementById('tabBtnNewLib');
  const tabBtnOpenLib = document.getElementById('tabBtnOpenLib');
  const panelNewLib = document.getElementById('panelNewLib');
  const panelOpenLib = document.getElementById('panelOpenLib');
  const btnConfirmCreateLib = document.getElementById('btnConfirmCreateLib');
  const btnConfirmSwitch = document.getElementById('btnConfirmLibrarySwitch');

  // Tab 1 (새 서재) Elements
  const inputNewLibName = document.getElementById('inputNewLibName');
  const newLibModeDefault = document.getElementById('newLibModeDefault');
  const newLibModeCustom = document.getElementById('newLibModeCustom');
  const newLibDefaultLocationLabel = document.getElementById('newLibDefaultLocationLabel');
  const newLibCustomPathBox = document.getElementById('newLibCustomPathBox');
  const inputNewLibCustomPath = document.getElementById('inputNewLibCustomPath');
  const btnBrowseNewLib = document.getElementById('btnBrowseNewLibFolder');

  // Tab 2 (기존 서재) Elements
  const inputPath = document.getElementById('inputLibraryPath');
  const checkCreate = document.getElementById('checkCreateIfMissing');
  const btnBrowse = document.getElementById('btnBrowseLibraryFolder');
  const scanFeedback = document.getElementById('libraryScanFeedback');

  if (!container || !triggerBtn || !dropdown) return;

  const isLocalHost = ['localhost', '127.0.0.1', '::1'].includes(window.location.hostname);
  if (!isLocalHost) {
    [btnBrowse, btnBrowseNewLib].forEach(btn => {
      if (btn) {
        btn.setAttribute('data-tooltip', '원격 접속: 서버 상의 경로를 직접 입력하세요');
        btn.style.opacity = '0.5';
      }
    });
    const btnBrowseWelcome = document.getElementById('btnBrowseWelcomeFolder');
    if (btnBrowseWelcome) {
      btnBrowseWelcome.setAttribute('data-tooltip', '원격 접속: 서버 상의 경로를 직접 입력하세요');
      btnBrowseWelcome.style.opacity = '0.5';
    }
  }

  // Toggle Dropdown
  triggerBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    const isOpen = dropdown.style.display === 'block';
    dropdown.style.display = isOpen ? 'none' : 'block';
    triggerBtn.classList.toggle('open', !isOpen);
  });

  // Close dropdown on outside click
  document.addEventListener('click', (e) => {
    if (!container.contains(e.target)) {
      dropdown.style.display = 'none';
      triggerBtn.classList.remove('open');
    }
  });

  // Browse Folder Buttons
  if (btnBrowse && inputPath) {
    btnBrowse.addEventListener('click', async () => {
      await triggerNativeFolderBrowse(inputPath);
    });
  }
  if (btnBrowseNewLib && inputNewLibCustomPath) {
    btnBrowseNewLib.addEventListener('click', async () => {
      await triggerNativeFolderBrowse(inputNewLibCustomPath);
    });
  }

  // Tab Switching Logic
  const switchTab = (tabName) => {
    if (tabName === 'new') {
      if (tabBtnNewLib) tabBtnNewLib.classList.add('active');
      if (tabBtnOpenLib) tabBtnOpenLib.classList.remove('active');
      if (panelNewLib) panelNewLib.style.display = 'block';
      if (panelOpenLib) panelOpenLib.style.display = 'none';
      if (btnConfirmCreateLib) btnConfirmCreateLib.style.display = 'inline-flex';
      if (btnConfirmSwitch) btnConfirmSwitch.style.display = 'none';
      if (inputNewLibName) inputNewLibName.focus();
    } else {
      if (tabBtnOpenLib) tabBtnOpenLib.classList.add('active');
      if (tabBtnNewLib) tabBtnNewLib.classList.remove('active');
      if (panelOpenLib) panelOpenLib.style.display = 'block';
      if (panelNewLib) panelNewLib.style.display = 'none';
      if (btnConfirmSwitch) btnConfirmSwitch.style.display = 'inline-flex';
      if (btnConfirmCreateLib) btnConfirmCreateLib.style.display = 'none';
      if (inputPath) inputPath.focus();
    }
  };

  if (tabBtnNewLib) tabBtnNewLib.addEventListener('click', () => switchTab('new'));
  if (tabBtnOpenLib) tabBtnOpenLib.addEventListener('click', () => switchTab('open'));

  // Live Sanitization & Location Preview for New Library Name
  const formatDefaultHubPathHtml = (subName = '') => {
    const rawBase = (typeof libraryState !== 'undefined' && libraryState.default_base_dir)
      ? String(libraryState.default_base_dir).replace(/[\\/]+$/, '')
      : '내 문서\\Paperdana';
    const sep = rawBase.includes('\\') ? '\\' : '/';
    const full = subName ? `${rawBase}${sep}${subName}${sep}` : `${rawBase}${sep}`;
    return `기본 서재 보관소에 생성 (<code>${escapeHtml(full)}</code>)`;
  };

  if (inputNewLibName) {
    inputNewLibName.addEventListener('input', (e) => {
      const cleaned = e.target.value.replace(/[\\/:*?"<>|\x00-\x1f]/g, '');
      if (cleaned !== e.target.value) {
        e.target.value = cleaned;
        showToast('특수문자 제외됨 (\\ / : * ? " < > |)', 'warning');
      }
      const val = cleaned.trim();
      if (newLibDefaultLocationLabel) {
        newLibDefaultLocationLabel.innerHTML = formatDefaultHubPathHtml(val || '...');
      }
    });
  }

  // New Lib Location Radio
  if (newLibModeDefault && newLibModeCustom && newLibCustomPathBox) {
    newLibModeDefault.addEventListener('change', () => {
      newLibCustomPathBox.style.display = 'none';
    });
    newLibModeCustom.addEventListener('change', () => {
      newLibCustomPathBox.style.display = 'block';
      if (inputNewLibCustomPath) inputNewLibCustomPath.focus();
    });
  }

  // Real-time Path Inspection for Existing Library Path
  if (inputPath && scanFeedback) {
    let scanTimeout = null;
    inputPath.addEventListener('input', () => {
      clearTimeout(scanTimeout);
      scanTimeout = setTimeout(() => {
        inspectPathFeedback(inputPath.value, scanFeedback, inputPath);
      }, 250);
    });
  }

  // Open Modal Helpers
  const openModal = (tabName = 'new', defaultPath = '') => {
    dropdown.style.display = 'none';
    triggerBtn.classList.remove('open');
    switchTab(tabName);
    if (btnConfirmSwitch) {
      btnConfirmSwitch.disabled = false;
      btnConfirmSwitch.removeAttribute('data-tooltip');
    }
    if (tabName === 'open') {
      if (inputPath) inputPath.value = defaultPath;
      if (scanFeedback) scanFeedback.style.display = 'none';
      if (defaultPath) {
        inspectPathFeedback(defaultPath, scanFeedback, inputPath);
      }
    } else {
      if (inputNewLibName) inputNewLibName.value = '';
      if (newLibModeDefault) newLibModeDefault.checked = true;
      if (newLibCustomPathBox) newLibCustomPathBox.style.display = 'none';
      if (inputNewLibCustomPath) inputNewLibCustomPath.value = '';
      if (newLibDefaultLocationLabel) {
        newLibDefaultLocationLabel.innerHTML = formatDefaultHubPathHtml('');
      }
    }
    backdrop.style.display = 'flex';
    backdrop.classList.add('active');
  };

  const closeModal = () => {
    closeLibraryModal();
  };

  // Open modal from sidebar dropdown
  if (btnOpenNew) {
    btnOpenNew.addEventListener('click', () => {
      openModal('new');
    });
  }

  // Open modal from Settings > Data tab
  if (btnSettingsSwitch) {
    btnSettingsSwitch.addEventListener('click', () => {
      openModal('open', libraryState.current?.path || '');
    });
  }

  // Copy current library path to clipboard
  const btnCopyLibPath = document.getElementById('btnCopyLibPath');
  if (btnCopyLibPath) {
    btnCopyLibPath.addEventListener('click', () => {
      const path = libraryState.current?.path;
      if (!path) return;
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(path).then(() => {
          showToast('서재 경로가 클립보드에 복사됨', 'success');
        }).catch(() => {
          fallbackCopyLibraryPath(path);
        });
      } else {
        fallbackCopyLibraryPath(path);
      }
    });
  }

  // Open current library folder in OS file explorer (local host only)
  const btnOpenLibFolder = document.getElementById('btnOpenLibFolder');
  if (btnOpenLibFolder) {
    btnOpenLibFolder.addEventListener('click', async () => {
      try {
        const res = await fetch('/api/libraries/open-folder', { method: 'POST' });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
          showToast(data.detail || '서재 폴더 열기 실패', 'error');
        }
      } catch (err) {
        showToast('서재 폴더 열기 실패', 'error');
      }
    });
  }

  // Open Settings > Data tab from Read-only Vault Banner
  const btnOpenSettingsFromRo = document.getElementById('btnOpenSettingsFromRoBanner');
  if (btnOpenSettingsFromRo) {
    btnOpenSettingsFromRo.addEventListener('click', () => {
      if (typeof openSettingsModal === 'function') {
        openSettingsModal('panelData');
      } else if (typeof window.openSettingsModal === 'function') {
        window.openSettingsModal('panelData');
      }
      setTimeout(() => {
        const card = document.getElementById('vaultLockStatusCard');
        if (card) {
          card.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
          card.classList.add('highlight-pulse');
          setTimeout(() => card.classList.remove('highlight-pulse'), 3000);
        }
      }, 150);
    });
  }

  // Force Takeover from Settings > Data tab Lock Card
  const btnTakeoverSettings = document.getElementById('btnTakeoverInSettings');
  if (btnTakeoverSettings) {
    btnTakeoverSettings.addEventListener('click', async () => {
      const host = libraryState.current?.locked_by || '다른 컴퓨터';
      const ok = await confirmAsync({
        title: '서재 쓰기 제어권 가져오기',
        subtitle: `점유 컴퓨터: ${host}`,
        body: `다른 컴퓨터('${escapeHtml(host)}')에서 이 서재를 사용 중입니다. 쓰기 제어권을 현재 PC로 가져올까요?<br><small style="color: var(--text-muted);">(이전 컴퓨터는 읽기 전용으로 전환되며, 전환 전 자동 DB 백업이 생성됩니다)</small>`,
        confirmText: '현재 PC로 제어권 가져오기',
        confirmClass: 'btn-danger'
      });
      if (ok) {
        const success = await forceTakeoverLibrary();
        if (success) {
          reloadToLibraryMain(300);
        }
      }
    });
  }

  if (btnCloseModal) btnCloseModal.addEventListener('click', closeModal);
  if (btnCancelModal) btnCancelModal.addEventListener('click', closeModal);
  if (backdrop) {
    setupBackdropDismiss(backdrop, closeModal);
  }

  // Confirm Action: Create New Library
  if (btnConfirmCreateLib) {
    btnConfirmCreateLib.addEventListener('click', async () => {
      const libName = (inputNewLibName?.value || '').trim();
      const isCustom = newLibModeCustom?.checked;
      const customPath = (inputNewLibCustomPath?.value || '').trim();

      if (!libName) {
        showToast('서재 이름을 입력', 'error');
        inputNewLibName?.focus();
        return;
      }
      if (isCustom && !customPath) {
        showToast('서재 경로를 입력', 'error');
        inputNewLibCustomPath?.focus();
        return;
      }
      if (isCustom) {
        const norm = customPath.replace(/\\/g, '/').toLowerCase().replace(/\/+$/, '');
        if (norm.endsWith('/pd_libraries') || norm === 'pd_libraries') {
          showToast('보관소 루트 지정 불가 (하위 서재 폴더 선택)', 'error');
          return;
        }
      }

      btnConfirmCreateLib.disabled = true;
      btnConfirmCreateLib.textContent = '생성 중...';
      try {
        const doFetch = window.adminFetch || fetch;
        const res = await doFetch('/api/libraries/setup', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            library_name: libName,
            custom_path: isCustom ? customPath : null,
            create_if_missing: true
          })
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.detail || '서재 생성 실패');

        showToast(`'${libName}' 서재 준비 완료`, 'success');
        closeModal();
        reloadToLibraryMain(300);
      } catch (err) {
        showToast(err.message || '서재 생성 중 오류가 발생했습니다.', 'error');
      } finally {
        btnConfirmCreateLib.disabled = false;
        btnConfirmCreateLib.textContent = '새 서재 생성 및 열기';
      }
    });
  }

  // Confirm Action: Switch Existing Library
  if (btnConfirmSwitch) {
    btnConfirmSwitch.addEventListener('click', async () => {
      const targetPath = (inputPath.value || '').trim();
      if (!targetPath) {
        showToast('서재 폴더 경로를 입력', 'error');
        inputPath.focus();
        return;
      }

      // Block Hub folder from being set as single library
      const normalizedPath = targetPath.replace(/\\/g, '/').toLowerCase().replace(/\/+$/, '');
      if (normalizedPath.endsWith('/pd_libraries') || normalizedPath === 'pd_libraries') {
        showToast('보관소 루트 열기 불가 (하위 서재 폴더 선택)', 'error');
        return;
      }

      btnConfirmSwitch.disabled = true;
      btnConfirmSwitch.textContent = '연결 중...';
      try {
        await switchLibrary(targetPath, false);
        closeModal();
      } catch (err) {
        // error toast handled in switchLibrary
      } finally {
        btnConfirmSwitch.disabled = false;
        btnConfirmSwitch.textContent = '서재 연결 및 전환';
      }
    });
  }

  initWelcomeSetupWizard();
  initVaultMergeUI();
  initDbRecoveryUI();
}

function initWelcomeSetupWizard() {
  const tabBtnNew = document.getElementById('tabBtnWelcomeNew');
  const tabBtnOpen = document.getElementById('tabBtnWelcomeOpen');
  const panelNew = document.getElementById('panelWelcomeNew');
  const panelOpen = document.getElementById('panelWelcomeOpen');

  // Tab switching
  if (tabBtnNew && tabBtnOpen && panelNew && panelOpen) {
    tabBtnNew.addEventListener('click', () => {
      tabBtnNew.classList.add('active');
      tabBtnOpen.classList.remove('active');
      panelNew.style.display = 'block';
      panelOpen.style.display = 'none';
    });

    tabBtnOpen.addEventListener('click', () => {
      tabBtnOpen.classList.add('active');
      tabBtnNew.classList.remove('active');
      panelOpen.style.display = 'block';
      panelNew.style.display = 'none';
      const existingInput = document.getElementById('welcomeExistingPath');
      if (existingInput) existingInput.focus();
    });
  }

  // Tab 1: New Library Elements
  const modeDefault = document.getElementById('welcomeModeDefault');
  const modeCustom = document.getElementById('welcomeModeCustom');
  const customBox = document.getElementById('welcomeCustomPathBox');
  const submitBtn = document.getElementById('btnWelcomeSubmit');
  const libNameInput = document.getElementById('welcomeLibraryName');
  const customPathInput = document.getElementById('welcomeCustomPath');
  const btnBrowseWelcome = document.getElementById('btnBrowseWelcomeFolder');

  // Realtime sanitization & live preview for welcome wizard
  const updateWelcomeDefaultLabel = () => {
    const defaultDesc = document.getElementById('welcomeDefaultLocationLabel');
    if (!defaultDesc) return;
    const isLocal = (typeof libraryState === 'undefined' || libraryState.is_local !== false);
    if (!isLocal) {
      defaultDesc.textContent = '서버 기본 서재 보관소에 생성';
      return;
    }
    const val = (libNameInput?.value || '').trim() || '내 페이퍼다나 서재';
    const rawBase = (typeof libraryState !== 'undefined' && libraryState.default_base_dir)
      ? String(libraryState.default_base_dir).replace(/[\\/]+$/, '')
      : '내 문서\\Paperdana';
    const sep = rawBase.includes('\\') ? '\\' : '/';
    defaultDesc.innerHTML = `기본 서재 보관소에 생성 (<code>${escapeHtml(rawBase + sep + val + sep)}</code>)`;
  };
  window._updateWelcomeDefaultLabel = updateWelcomeDefaultLabel;

  if (libNameInput) {
    libNameInput.addEventListener('input', (e) => {
      const cleaned = e.target.value.replace(/[\\/:*?"<>|\x00-\x1f]/g, '');
      if (cleaned !== e.target.value) {
        e.target.value = cleaned;
        showToast('특수문자 제외됨 (\\ / : * ? " < > |)', 'warning');
      }
      updateWelcomeDefaultLabel();
    });
  }

  if (modeDefault && modeCustom && customBox) {
    modeDefault.addEventListener('change', () => {
      customBox.style.display = 'none';
    });
    modeCustom.addEventListener('change', () => {
      customBox.style.display = 'block';
      if (customPathInput) customPathInput.focus();
    });
  }

  if (btnBrowseWelcome && customPathInput) {
    btnBrowseWelcome.addEventListener('click', async () => {
      await triggerNativeFolderBrowse(customPathInput);
    });
  }

  if (submitBtn) {
    submitBtn.addEventListener('click', async () => {
      const libName = (libNameInput?.value || '').trim();
      const isCustom = modeCustom?.checked;
      const customPath = (customPathInput?.value || '').trim();

      if (!libName) {
        showToast('서재 이름을 입력', 'error');
        libNameInput?.focus();
        return;
      }
      if (isCustom && !customPath) {
        showToast('서재 경로를 입력', 'error');
        customPathInput?.focus();
        return;
      }
      if (isCustom) {
        const norm = customPath.replace(/\\/g, '/').toLowerCase().replace(/\/+$/, '');
        if (norm.endsWith('/pd_libraries') || norm === 'pd_libraries') {
          showToast('보관소 루트 지정 불가 (하위 서재 폴더 선택)', 'error');
          return;
        }
      }

      submitBtn.disabled = true;
      submitBtn.textContent = '서재 생성 및 준비 중...';
      try {
        const telemetryChoice = getWelcomeStoreTelemetryChoice();
        await persistWelcomeStoreTelemetryIfNeeded();
        const doFetch = window.adminFetch || fetch;
        const setupPayload = {
          library_name: libName,
          custom_path: isCustom ? customPath : null,
          create_if_missing: true
        };
        if (telemetryChoice !== null) {
          setupPayload.telemetry_enabled = telemetryChoice;
        }
        const res = await doFetch('/api/libraries/setup', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(setupPayload)
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.detail || '서재 초기화 실패');

        showToast(`'${libName}' 서재 준비 완료`, 'success');
        closeWelcomeSetupModal();
        reloadToLibraryMain(300);
      } catch (err) {
        showToast(err.message || '서재 초기화 중 오류가 발생했습니다.', 'error');
        submitBtn.disabled = false;
        submitBtn.textContent = '새 서재 생성하고 시작하기';
      }
    });
  }

  // Tab 2: Existing Library Connect Elements
  const existingPathInput = document.getElementById('welcomeExistingPath');
  const btnBrowseExisting = document.getElementById('btnBrowseWelcomeExistingFolder');
  const btnConnectExisting = document.getElementById('btnWelcomeConnectExisting');
  const welcomeScanFeedback = document.getElementById('welcomeScanFeedback');

  if (existingPathInput && welcomeScanFeedback) {
    let welcomeScanTimer = null;
    existingPathInput.addEventListener('input', () => {
      clearTimeout(welcomeScanTimer);
      welcomeScanTimer = setTimeout(() => {
        inspectPathFeedback(existingPathInput.value, welcomeScanFeedback, existingPathInput, {
          confirmBtn: btnConnectExisting,
          onBeforeSwitch: persistWelcomeStoreTelemetryIfNeeded,
          switchLabel: '이 서재로 시작',
          instantLabel: '이 서재로 시작'
        });
      }, 280);
    });
  }

  if (btnBrowseExisting && existingPathInput) {
    btnBrowseExisting.addEventListener('click', async () => {
      await triggerNativeFolderBrowse(existingPathInput);
    });
  }

  if (btnConnectExisting && existingPathInput) {
    btnConnectExisting.addEventListener('click', async () => {
      const p = (existingPathInput.value || '').trim();
      if (!p) {
        showToast('연결할 서재 폴더 경로를 입력', 'error');
        existingPathInput.focus();
        return;
      }
      const norm = p.replace(/\\/g, '/').toLowerCase().replace(/\/+$/, '');
      if (norm.endsWith('/pd_libraries') || norm === 'pd_libraries') {
        showToast('보관소 루트 지정 불가 (하위 서재 폴더 선택)', 'error');
        return;
      }

      btnConnectExisting.disabled = true;
      btnConnectExisting.textContent = '서재 연결 중...';
      try {
        await persistWelcomeStoreTelemetryIfNeeded();
        await switchLibrary(p, false);
      } catch (err) {
        btnConnectExisting.disabled = false;
        btnConnectExisting.textContent = '서재 연결하고 시작하기';
      }
    });
  }
}

function closeWelcomeSetupModal() {
  const modal = document.getElementById('welcomeSetupModal');
  if (modal) {
    modal.style.display = 'none';
    modal.classList.remove('active');
  }
}
window.closeWelcomeSetupModal = closeWelcomeSetupModal;

function getWelcomeStoreTelemetryChoice() {
  if (!window.state || !window.state.isStoreBuild) return null;
  const cb = document.getElementById('welcomeTelemetryCheckbox');
  if (!cb) return null;
  return Boolean(cb.checked);
}

async function persistWelcomeStoreTelemetryIfNeeded() {
  const choice = getWelcomeStoreTelemetryChoice();
  if (choice === null) return true;
  try {
    const doFetch = window.adminFetch || fetch;
    const res = await doFetch('/api/settings', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ telemetry_enabled: choice })
    });
    if (!res || !res.ok) {
      console.warn('[WelcomeSetup] Failed to persist telemetry preference:', res && res.status);
      return false;
    }
    return true;
  } catch (err) {
    console.warn('[WelcomeSetup] Telemetry preference save error:', err);
    return false;
  }
}

function openWelcomeSetupModal(defaultBaseDir, discoveredLibraries = [], isLocal = true) {
  const modal = document.getElementById('welcomeSetupModal');
  if (!modal) return;
  const localMode = (isLocal !== false);
  libraryState.is_local = localMode;
  if (defaultBaseDir) {
    libraryState.default_base_dir = defaultBaseDir;
  }

  const telemetryRow = document.getElementById('welcomeStoreTelemetryRow');
  if (telemetryRow) {
    telemetryRow.style.display = (window.state && window.state.isStoreBuild) ? '' : 'none';
  }

  // 원격 접속 시 로컬 전용 경로 지정·OS 폴더 찾아보기 UI 숨김
  const modeDefault = document.getElementById('welcomeModeDefault');
  const modeCustomLabel = document.getElementById('welcomeModeCustomLabel');
  const customBox = document.getElementById('welcomeCustomPathBox');
  const openDesc = document.getElementById('welcomeOpenDesc');
  const existingManualGroup = document.getElementById('welcomeExistingManualGroup');
  const remoteEmptyNotice = document.getElementById('welcomeRemoteEmptyNotice');

  if (!localMode) {
    if (modeDefault) modeDefault.checked = true;
    if (modeCustomLabel) modeCustomLabel.style.display = 'none';
    if (customBox) customBox.style.display = 'none';
    if (openDesc) openDesc.style.display = 'none';
    if (existingManualGroup) existingManualGroup.style.display = 'none';
  } else {
    if (modeCustomLabel) modeCustomLabel.style.display = '';
    if (openDesc) openDesc.style.display = '';
    if (existingManualGroup) existingManualGroup.style.display = '';
  }

  if (typeof window._updateWelcomeDefaultLabel === 'function') {
    window._updateWelcomeDefaultLabel();
  }

  modal.style.display = 'flex';
  modal.classList.add('active');

  const customInput = document.getElementById('welcomeCustomPath');
  if (customInput && defaultBaseDir) {
    customInput.placeholder = `예: ${defaultBaseDir}\\My_Library_01`;
  }
  const existingInput = document.getElementById('welcomeExistingPath');
  if (existingInput && defaultBaseDir) {
    existingInput.placeholder = `예: ${defaultBaseDir}\\My_Library_01`;
  }

  // Render Discovered Libraries in Hub if any
  const discContainer = document.getElementById('welcomeDiscoveredContainer');
  const discList = document.getElementById('welcomeDiscoveredList');
  const hasDiscovered = Array.isArray(discoveredLibraries) && discoveredLibraries.length > 0;
  if (remoteEmptyNotice) {
    remoteEmptyNotice.style.display = (!localMode && !hasDiscovered) ? '' : 'none';
  }
  if (discContainer && discList) {
    if (hasDiscovered) {
      discContainer.style.display = 'block';
      discList.innerHTML = '';
      discoveredLibraries.forEach(lib => {
        const card = document.createElement('div');
        card.className = 'welcome-discovered-card';
        card.style.cursor = 'pointer';
        const countLabel = `${lib.papers_count || 0}편`;
        const metaText = lib.path ? `${escapeHtml(lib.path)} · ${countLabel}` : countLabel;
        card.innerHTML = `
          <div class="welcome-discovered-info">
            <span class="welcome-discovered-name">${escapeHtml(lib.name)}</span>
            <span class="welcome-discovered-path">${metaText}</span>
          </div>
          <button type="button" class="btn-welcome-discovered-connect">
            이 서재로 시작
          </button>
        `;
        const startFn = async () => {
          await persistWelcomeStoreTelemetryIfNeeded();
          switchLibrary(lib.path || lib.id, false, { libraryId: lib.id || '', name: lib.name || '' });
        };
        card.querySelector('.btn-welcome-discovered-connect').addEventListener('click', (e) => {
          e.stopPropagation();
          startFn();
        });
        card.addEventListener('click', startFn);
        discList.appendChild(card);
      });

      // When existing libraries are found in the hub, switch directly to Tab 2 for seamless 1-click connect
      const tabBtnOpen = document.getElementById('tabBtnWelcomeOpen');
      if (tabBtnOpen) tabBtnOpen.click();
    } else {
      discContainer.style.display = 'none';
    }
  }
}

async function removeRecentLibrary(path) {
  try {
    const doFetch = window.adminFetch || fetch;
    const res = await doFetch('/api/libraries/recent', {
      method: 'DELETE',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ path: path })
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.detail || '최근 서재 기록 삭제 실패');
    showToast('최근 서재 목록 제거 완료', 'info');
    await loadLibraries();
  } catch (err) {
    showToast(err.message || '최근 서재 목록 제거 중 오류가 발생했습니다.', 'error');
  }
}

async function switchLibrary(path, createIfMissing = false, opts = {}) {
  if (window.WorkspaceTabs && typeof window.WorkspaceTabs.captureActiveTabSnapshot === 'function') {
    window.WorkspaceTabs.captureActiveTabSnapshot();
    window.WorkspaceTabs.persistImmediate();
  }
  window._isSwitchingLibrary = true;
  if (typeof clearCardSelection === 'function') {
    try { clearCardSelection(); } catch (_) { }
  } else if (window.clearCardSelection) {
    try { window.clearCardSelection(); } catch (_) { }
  } else if (window.state && window.state.selectedPaperIds) {
    window.state.selectedPaperIds.clear();
    window.state.lastSelectedPaperId = null;
  }
  try {
    const targetStr = String(path || '').trim();
    const isLibId = targetStr.startsWith('lib_');
    const accessibleList = Array.isArray(libraryState.accessible_libraries) ? libraryState.accessible_libraries : [];
    const matchedAccessible = accessibleList.find(l => (
      (opts && opts.libraryId && l.id === opts.libraryId)
      || (isLibId && l.id === targetStr)
      || (!isLibId && targetStr && l.path && l.path === targetStr)
    )) || null;
    const resolvedLibId = (opts && opts.libraryId) || (matchedAccessible && matchedAccessible.id) || (isLibId ? targetStr : '');
    const resolvedLibName = (opts && opts.name) || (matchedAccessible && matchedAccessible.name) || '';
    const isLocalHost = libraryState.is_local !== false;

    // 원격 접속(열람자/편집자/관리자 포함)에서 이미 등록된 접근 가능 서재로 이동할 때는
    // 서버 전역 기본 서재를 바꾸지 않고 이 창/탭의 서재만 즉시 전환한다 (타 접속자 무중단).
    if (!createIfMissing && resolvedLibId && !isLocalHost && matchedAccessible) {
      state.activeLibraryId = resolvedLibId;
      state.activeLibraryPath = '';
      if (window.PaperdanaCore && typeof window.PaperdanaCore.setStoredActiveLibraryId === 'function') {
        window.PaperdanaCore.setStoredActiveLibraryId(resolvedLibId, '');
      } else {
        try { sessionStorage.setItem('paperdana_tab_lib_id', resolvedLibId); } catch (_) { }
        try { localStorage.setItem('paperdana_active_lib_id', resolvedLibId); } catch (_) { }
      }
      if (resolvedLibName) {
        try { localStorage.setItem('paperdana_current_lib_name', resolvedLibName); } catch (_) { }
      }
      showToast(`'${resolvedLibName || resolvedLibId}' 서재로 전환합니다`, 'success');
      if (typeof window.clearAllReaderFrames === 'function') {
        window.clearAllReaderFrames();
      }
      reloadToLibraryMain(150);
      return;
    }

    const doFetch = window.adminFetch || fetch;
    const res = await doFetch('/api/libraries/switch', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        path: isLibId ? '' : targetStr,
        library_id: isLibId ? targetStr : '',
        create_if_missing: createIfMissing
      })
    });
    const data = await res.json();
    if (!res.ok) {
      throw new Error(data.detail || '서재 전환에 실패했습니다.');
    }
    if (typeof closeWelcomeSetupModal === 'function') closeWelcomeSetupModal();
    if (data.library) {
      state.activeLibraryId = data.library.id || '';
      state.activeLibraryPath = data.library.path || '';
      if (window.PaperdanaCore && typeof window.PaperdanaCore.setStoredActiveLibraryId === 'function') {
        window.PaperdanaCore.setStoredActiveLibraryId(data.library.id || '', data.library.path || '');
      } else {
        try { localStorage.setItem('paperdana_active_lib_id', data.library.id || ''); } catch (_) { }
        try { localStorage.setItem('paperdana_active_lib_path', data.library.path || ''); } catch (_) { }
      }
    }
    showToast(`'${data.library.name}' 서재 전환 완료`, 'success');
    if (typeof window.clearAllReaderFrames === 'function') {
      window.clearAllReaderFrames();
    }
    reloadToLibraryMain(250);
  } catch (err) {
    window._isSwitchingLibrary = false;
    const errMsg = (err.message && err.message.startsWith('서재 전환 실패'))
      ? err.message
      : `서재 전환 실패: ${err.message || '알 수 없는 오류'}`;
    showToast(errMsg, 'error');
    throw err;
  }
}

window.switchLibrary = switchLibrary;

async function forceTakeoverLibrary() {
  try {
    showToast('서재 쓰기 제어권을 가져오는 중...', 'info');
    const doFetch = window.adminFetch || fetch;
    const res = await doFetch('/api/libraries/force-takeover', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' }
    });
    const data = await res.json();
    if (!res.ok) {
      throw new Error(data.detail || '제어권 가져오기에 실패했습니다.');
    }
    showToast('서재 제어권 가져오기 성공', 'success');
    await loadLibraries();
    return true;
  } catch (err) {
    showToast(`제어권 가져오기 실패`, 'error');
    return false;
  }
}
window.forceTakeoverLibrary = forceTakeoverLibrary;

async function handleLibraryLockedResponse(errData) {
  const host = errData?.owner?.hostname || '다른 컴퓨터';
  const ok = await confirmAsync({
    title: '서재 읽기 전용 상태 안내',
    subtitle: `점유 컴퓨터: ${host}`,
    body: `다른 컴퓨터('${escapeHtml(host)}')에서 이 서재를 사용 중입니다. 쓰기 제어권을 현재 서버로 가져올까요?<br><small style="color: var(--text-muted);">(이전 컴퓨터는 읽기 전용으로 전환되며, 전환 전 자동 DB 백업이 생성됩니다)</small>`,
    confirmText: '쓰기 제어권 가져오기',
    confirmClass: 'btn-danger'
  });
  if (ok) {
    const success = await forceTakeoverLibrary();
    if (success) {
      reloadToLibraryMain(300);
    }
  }
}
window.handleLibraryLockedResponse = handleLibraryLockedResponse;

(function setupLockInterceptor() {
  if (!window.PaperdanaCore || typeof window.PaperdanaCore.registerFetchInterceptor !== 'function') return;
  window.PaperdanaCore.registerFetchInterceptor({
    name: 'vaultLockAndRecovery',
    async onResponse(response) {
      if (response.status === 423) {
        try {
          const clone = response.clone();
          const data = await clone.json();
          if (data && (data.read_only || data.locked_by)) {
            handleLibraryLockedResponse(data);
          }
        } catch (_) { }
      } else if (response.status === 503) {
        try {
          const clone = response.clone();
          const data = await clone.json();
          if (data && data.error_code === 'DB_CORRUPTED') {
            if (typeof window.showDbRecoveryModal === 'function') {
              window.showDbRecoveryModal(data.detail);
            }
          }
        } catch (_) { }
      }
    }
  });
})();



/* ==========================================================================
   Dual-Handle Range Slider (Attachment Limits)
   ========================================================================== */
function initDualRangeSlider() {
  const inpWarn = dom.inputRangeWarning || document.getElementById('inputRangeWarning');
  const inpBlock = dom.inputRangeBlock || document.getElementById('inputRangeBlock');
  if (!inpWarn || !inpBlock) return;

  inpWarn.addEventListener('input', () => {
    let w = Number(inpWarn.value);
    let b = Number(inpBlock.value);
    if (w >= b) {
      w = b - 10;
      inpWarn.value = w;
    }
    updateDualRangeUI();
    if (typeof markSettingsDirty === 'function') markSettingsDirty();
  });

  inpBlock.addEventListener('input', () => {
    let w = Number(inpWarn.value);
    let b = Number(inpBlock.value);
    if (b <= w) {
      b = w + 10;
      inpBlock.value = b;
    }
    updateDualRangeUI();
    if (typeof markSettingsDirty === 'function') markSettingsDirty();
  });

  inpWarn.addEventListener('change', () => triggerAutoSaveSettings(0));
  inpBlock.addEventListener('change', () => triggerAutoSaveSettings(0));

  updateDualRangeUI();
}

function updateDualRangeUI() {
  const inpWarn = dom.inputRangeWarning || document.getElementById('inputRangeWarning');
  const inpBlock = dom.inputRangeBlock || document.getElementById('inputRangeBlock');
  const valWarn = dom.rangeValWarning || document.getElementById('rangeValWarning');
  const valBlock = dom.rangeValBlock || document.getElementById('rangeValBlock');
  const rail = dom.dualRangeRail || document.querySelector('.dual-range-rail');
  const highlight = dom.rangeHighlight || document.getElementById('rangeHighlight');
  const lblWarn = dom.handleLabelWarning || document.getElementById('handleLabelWarning');
  const lblBlock = dom.handleLabelBlock || document.getElementById('handleLabelBlock');

  if (!inpWarn || !inpBlock) return;
  const w = Number(inpWarn.value);
  const b = Number(inpBlock.value);

  if (valWarn) valWarn.textContent = String(w);
  if (valBlock) valBlock.textContent = String(b);
  if (lblWarn) lblWarn.textContent = `경고 (${w}MB)`;
  if (lblBlock) lblBlock.textContent = `불가 (${b}MB)`;

  const min = 10, max = 500;
  const wPct = Math.max(0, Math.min(100, ((w - min) / (max - min)) * 100));
  const bPct = Math.max(0, Math.min(100, ((b - min) / (max - min)) * 100));

  if (highlight) {
    highlight.style.display = 'none';
  }

  if (rail) {
    rail.style.background = '';
  }
}

/* ==========================================================================
   Storage Breakdown & Drive Capacity
   ========================================================================== */
function formatStorageBytes(bytes) {
  if (!bytes || bytes <= 0) return '0 B';
  const k = 1024;
  const sizes = ['B', 'KB', 'MB', 'GB', 'TB'];
  const i = Math.floor(Math.log(bytes) / Math.log(k));
  return `${(bytes / Math.pow(k, i)).toFixed(i >= 2 ? 1 : 0)} ${sizes[i]}`;
}

async function loadStorageBreakdown() {
  try {
    const res = await fetch('/api/storage/breakdown');
    if (!res.ok) return;
    const data = await res.json();

    const total = data.total_library_bytes || 0;
    const totalPill = dom.storageTotalPill || document.getElementById('storageTotalPill');
    if (totalPill) totalPill.textContent = formatStorageBytes(total);

    // 항목별(papers/attachments/backups/db) 수치와 비율 막대는 UI에서 제거했다.
    // API 응답은 그대로 두고, 화면에는 총 용량 pill 하나만 쓴다.

    // Local Drive capacity
    const driveLabel = dom.driveLabelText || document.getElementById('driveLabelText');
    const drivePercent = dom.drivePercentText || document.getElementById('drivePercentText');
    const driveFill = dom.driveProgressFill || document.getElementById('driveProgressFill');

    if (data.disk_total_bytes > 0) {
      const freeStr = formatStorageBytes(data.disk_free_bytes);
      const totalStr = formatStorageBytes(data.disk_total_bytes);
      const usedPercent = ((data.disk_used_bytes / data.disk_total_bytes) * 100).toFixed(1);
      const freePercent = (100 - Number(usedPercent)).toFixed(1);

      const mountName = (data.disk_mount || '').replace(/[\\\/:\s]/g, '').trim() || data.disk_mount || '';
      const drivePrefix = mountName ? `${mountName} 드라이브 ` : '로컬 드라이브 ';
      const cleanTotal = totalStr.replace(/\s+/g, '');
      const cleanFree = freeStr.replace(/\s+/g, '');

      if (driveLabel) {
        driveLabel.innerHTML = `${escapeHtml(drivePrefix)}${escapeHtml(cleanTotal)} 중 <strong class="drive-highlight">${escapeHtml(cleanFree)} (${escapeHtml(freePercent)}%) 여유</strong>`;
      }
      if (drivePercent) drivePercent.textContent = '';
      if (driveFill) driveFill.style.width = `${usedPercent}%`;
    }
  } catch (err) {
    console.error('스토리지 분석 로드 실패:', err);
  }
}

/* ==========================================================================
   Duplicate PDF Inspection & Modal
   ========================================================================== */
let activeDuplicateGroups = [];
let activeDuplicateFilter = 'all';

async function checkDuplicateHashes(skipReindex = false) {
  const btn = dom.btnCheckDuplicateHashes || document.getElementById('btnCheckDuplicateHashes');
  if (btn) {
    btn.disabled = true;
    // 라벨 텍스트는 그대로 두고 아이콘만 회전시킨다(버튼 폭이 변하지 않아 레이아웃이 흔들리지 않는다).
    // .spin 은 components.css 의 spinAnimation(0.9s linear infinite) 과 연결된다.
    btn.innerHTML = `
      ${lucideIcon('refresh-ccw', `width="14" height="14" class="spin"`)}
      <span>검사</span>
    `;
  }
  try {
    if (!skipReindex) {
      const reidxRes = await fetch('/api/tools/duplicate-papers/reindex', { method: 'POST' });
      if (!reidxRes.ok) throw new Error('중복 검사 사전 색인 실패');
    }
    const res = await fetch('/api/tools/duplicate-papers?type=all');
    if (!res.ok) throw new Error('중복 검사 통신 실패');
    const data = await res.json();
    activeDuplicateGroups = data.groups || [];

    const emptyWrap = dom.dupPreviewEmpty || document.getElementById('dupPreviewEmpty');
    const resultsWrap = dom.dupPreviewResults || document.getElementById('dupPreviewResults');
    const btnOpenDup = dom.btnOpenDuplicateModal || document.getElementById('btnOpenDuplicateModal');
    const dupActionButtons = document.getElementById('dupActionButtons');

    if (data.total_groups_count > 0) {
      if (btnOpenDup) btnOpenDup.style.display = 'inline-flex';
      if (dupActionButtons) dupActionButtons.classList.remove('is-single');
      if (emptyWrap) emptyWrap.style.display = 'none';
      if (resultsWrap) {
        resultsWrap.style.display = 'flex';
        resultsWrap.innerHTML = `
          ${lucideIcon('triangle-alert', 'width="14" height="14" style="color: var(--warning-amber); flex-shrink: 0;"')}
          <span class="dup-summary-text" id="dupSummaryText">중복 그룹 ${data.total_groups_count}개 발견 (사본 ${data.total_copies_count}편)</span>
        `;
      }
      showToast(`중복 논문 감지 완료`, 'info');
    } else {
      if (btnOpenDup) btnOpenDup.style.display = 'none';
      if (dupActionButtons) dupActionButtons.classList.add('is-single');
      if (resultsWrap) resultsWrap.style.display = 'none';
      if (emptyWrap) {
        emptyWrap.style.display = 'flex';
        emptyWrap.innerHTML = `
          ${lucideIcon('check', 'width="14" height="14" style="color: var(--accent-blue); flex-shrink: 0;"')}
          <span class="dup-clean-text">중복 논문 없음</span>
        `;
      }
      showToast('중복 논문 없음', 'success');
    }
  } catch (err) {
    showToast('중복 논문 검사 중 오류 발생', 'error');
    console.error(err);
  } finally {
    if (btn) {
      btn.disabled = false;
      btn.innerHTML = `
        ${lucideIcon('search-alert', `width="14" height="14"`)}
        <span>검사</span>
      `;
    }
  }
}

async function reindexFingerprints() {
  const btn = dom.btnReindexFingerprints || document.getElementById('btnReindexFingerprints');
  if (btn) {
    btn.disabled = true;
    btn.innerHTML = `<span>색인 중...</span>`;
  }
  try {
    showToast('본문 텍스트 지문 분석 및 색인을 진행 중...', 'info');
    const res = await fetch('/api/tools/duplicate-papers/reindex', { method: 'POST' });
    if (!res.ok) throw new Error('지문 색인 통신 실패');
    const data = await res.json();
    showToast(data.message || `${data.indexed_count || 0}편 색인 완료`, 'success');
    await checkDuplicateHashes(true);
  } catch (err) {
    showToast('지문 색인 중 오류 발생', 'error');
    console.error(err);
  } finally {
    if (btn) {
      btn.disabled = false;
      btn.innerHTML = `
        ${lucideIcon('refresh-cw', `width="13" height="13"`)}
        <span>지문 색인</span>
      `;
    }
  }
}

function openDuplicateModal() {
  const modal = dom.modalDuplicateHashes || document.getElementById('modalDuplicateHashes');
  if (!modal) return;
  modal.style.display = 'flex';
  modal.classList.add('active');
  modal.style.opacity = '1';
  modal.style.pointerEvents = 'auto';
  initDuplicateFilterTabs();
  renderDuplicateGroupsList();
}

function closeDuplicateModal() {
  const modal = dom.modalDuplicateHashes || document.getElementById('modalDuplicateHashes');
  if (modal) {
    modal.classList.remove('active');
    modal.style.display = 'none';
    modal.style.opacity = '0';
    modal.style.pointerEvents = 'none';
  }
}

window.reindexFingerprints = reindexFingerprints;
window.checkDuplicateHashes = checkDuplicateHashes;
window.openDuplicateModal = openDuplicateModal;
window.closeDuplicateModal = closeDuplicateModal;

function initDuplicateFilterTabs() {
  const segmentGroup = dom.dupTypeSegmentGroup || document.getElementById('dupTypeSegmentGroup');
  if (!segmentGroup) return;

  const countAll = document.getElementById('dupCountAll');
  const countExact = document.getElementById('dupCountExact');
  const countAnnot = document.getElementById('dupCountAnnot');
  const countBiblio = document.getElementById('dupCountBiblio');

  const cAll = activeDuplicateGroups.length;
  const cExact = activeDuplicateGroups.filter(g => g.match_type === 'exact_hash').length;
  const cAnnot = activeDuplicateGroups.filter(g => g.match_type === 'text_fingerprint').length;
  const cBiblio = activeDuplicateGroups.filter(g => g.match_type === 'biblio').length;

  if (countAll) countAll.textContent = cAll;
  if (countExact) countExact.textContent = cExact;
  if (countAnnot) countAnnot.textContent = cAnnot;
  if (countBiblio) countBiblio.textContent = cBiblio;

  if (!segmentGroup.dataset.hasListener) {
    segmentGroup.dataset.hasListener = 'true';
    segmentGroup.querySelectorAll('.btn-segment').forEach(btn => {
      btn.addEventListener('click', () => {
        segmentGroup.querySelectorAll('.btn-segment').forEach(b => b.classList.remove('active'));
        btn.classList.add('active');
        activeDuplicateFilter = btn.dataset.filter || 'all';
        renderDuplicateGroupsList();
      });
    });
  }
}

function renderDuplicateGroupsList() {
  const container = dom.dupGroupsList || document.getElementById('dupGroupsList');
  const loading = dom.dupLoadingState || document.getElementById('dupLoadingState');
  const totalSummary = dom.dupTotalSummaryText || document.getElementById('dupTotalSummaryText');

  if (loading) loading.style.display = 'none';
  if (!container) return;

  if (activeDuplicateGroups.length === 0) {
    container.innerHTML = `<div class="dup-empty-notice" style="text-align: center; padding: 2rem; color: var(--text-muted);">정리할 중복 논문이 없습니다.</div>`;
    if (totalSummary) totalSummary.textContent = '중복 항목 없음';
    return;
  }

  const filteredGroups = activeDuplicateFilter === 'all'
    ? activeDuplicateGroups
    : activeDuplicateGroups.filter(g => g.match_type === activeDuplicateFilter);

  const totalCopies = activeDuplicateGroups.reduce((acc, g) => acc + (g.papers.length - 1), 0);
  if (totalSummary) {
    totalSummary.textContent = `총 ${activeDuplicateGroups.length}개 그룹 중복 발견 (정리 대상 사본 ${totalCopies}편)`;
  }

  if (filteredGroups.length === 0) {
    container.innerHTML = `<div class="dup-empty-notice" style="text-align: center; padding: 2rem; color: var(--text-muted);">해당 필터 조건에 해당하는 중복 그룹이 없습니다.</div>`;
    return;
  }

  let html = '';
  filteredGroups.forEach((group) => {
    const gIdx = activeDuplicateGroups.indexOf(group);

    let badgeClass = 'badge-exact-match';
    let badgeIcon = lucideIcon('files', 'width="12" height="12"');
    let codeSnippet = '';

    if (group.match_type === 'exact_hash') {
      badgeClass = 'badge-exact-match';
      badgeIcon = lucideIcon('files', 'width="12" height="12"');
      const hashStr = group.papers[0]?.file_hash || '';
      codeSnippet = `SHA-256: ${hashStr ? hashStr.substring(0, 14) + '...' : '해시'}`;
    } else if (group.match_type === 'text_fingerprint') {
      badgeClass = 'badge-annot-match';
      badgeIcon = lucideIcon('highlighter', 'width="12" height="12"');
      const fpStr = group.papers[0]?.text_fp_0 || group.papers[0]?.text_fp_1 || '';
      codeSnippet = `본문 지문: ${fpStr ? fpStr.substring(0, 14) + '...' : '지문'}`;
    } else {
      badgeClass = 'badge-biblio-match';
      badgeIcon = lucideIcon('book-open', 'width="12" height="12"');
      const doi = group.papers.find(p => p.doi)?.doi;
      codeSnippet = doi ? `DOI: ${doi}` : '서지정보 일치';
    }

    const keepPaper = group.papers.find(p => p.is_recommended_keep) || group.papers[0];
    const keepId = keepPaper.id;

    const hasAnnotInKeep = Boolean(keepPaper.has_pdf_annotations);
    const hasCleanInTrash = group.papers.some(p => p.id !== keepId && !p.has_pdf_annotations);
    const canReplaceClean = hasAnnotInKeep && hasCleanInTrash;

    html += `
      <div class="dup-group-card" data-group-index="${gIdx}">
        <div class="dup-group-header">
          <div class="dup-group-header-left">
            <span class="dup-group-title">그룹 #${gIdx + 1} (${group.papers.length}편 중복)</span>
            <span class="dup-type-badge ${badgeClass}">${badgeIcon} <span>${escapeHtml(group.match_label || '중복')}</span></span>
          </div>
          <code class="dup-hash-code">${escapeHtml(codeSnippet)}</code>
        </div>
        <div class="dup-papers-container" style="display: flex; flex-direction: column; gap: 0.6rem;">
    `;

    group.papers.forEach((paper) => {
      const isSelected = (paper.id === keepId);
      const colText = (paper.collections && paper.collections.length > 0) ? paper.collections.join(', ') : '미분류';
      const sizeStr = formatStorageBytes(paper.file_size || 0);
      const createdStr = paper.created_at ? formatDateTimeString(paper.created_at) : '';

      html += `
        <div class="dup-paper-item ${isSelected ? 'is-selected-keep' : 'is-marked-trash'}" data-paper-id="${paper.id}">
          <div class="dup-paper-info">
            <div class="dup-paper-title-row">
              <span class="dup-paper-title">${escapeHtml(paper.title || paper.filename)}</span>
              ${paper.is_recommended_keep ? `<span class="badge badge-recommended-keep" title="메모, 컬렉션, 마커 점수를 종합하여 보존을 권장하는 원본입니다.">${lucideIcon('sparkles', 'width="11" height="11"')} 추천 보관</span>` : ''}
              ${paper.has_pdf_annotations ? `<span class="badge badge-has-annotations" title="PDF 내부에 형광펜, 밑줄, 주석 등 필기가 포함되어 있습니다.">${lucideIcon('highlighter', 'width="11" height="11"')} 필기/형광펜</span>` : `<span class="badge badge-clean-pdf" title="PDF에 필기가 없는 깨끗한 순정 원본입니다.">${lucideIcon('sparkle', 'width="11" height="11"')} 순정본</span>`}
            </div>
            <div class="dup-paper-meta">
              <span>파일명: <code>${escapeHtml(paper.filename)}</code></span>
              <span>용량: ${sizeStr}</span>
              ${paper.year ? `<span>연도: ${escapeHtml(String(paper.year))}</span>` : ''}
              <span>컬렉션: ${escapeHtml(colText)}</span>
              ${paper.has_notes || (paper.notes && String(paper.notes).trim()) ? `<span class="badge badge-memo">${lucideIcon('notepad-text', 'width="10" height="10"')} 메모</span>` : ''}
              ${paper.attachment_count > 0 ? `<span class="badge badge-attachment">${lucideIcon('paperclip', 'width="10" height="10"')} 첨부 ${paper.attachment_count}</span>` : ''}
            </div>
          </div>
          <label class="dup-radio-wrap" title="${isSelected ? '보관할 원본으로 지정됨' : '정리 대상 사본'}">
            <input type="radio" name="dup_keep_group_${gIdx}" value="${paper.id}" ${isSelected ? 'checked' : ''} data-group-index="${gIdx}" data-paper-id="${paper.id}">
            <span class="dup-radio-label">${isSelected ? '남김 (보존)' : '정리 (휴지통)'}</span>
          </label>
        </div>
      `;
    });

    html += `
        </div>
        <div class="dup-group-options">
          <label class="dup-checkbox-wrap" title="삭제되는 사본의 소속 컬렉션, 마커(★/♥ 등), 메모를 보관본에 합칩니다.">
            <input type="checkbox" class="chk-merge-assets" data-group-index="${gIdx}" checked>
            <span>사본의 컬렉션 · 마커 · 메모 병합</span>
          </label>
          <label class="dup-checkbox-wrap chk-replace-clean-wrap" data-group-index="${gIdx}" style="display: ${canReplaceClean ? 'inline-flex' : 'none'};" title="보관본에 필기가 있으나 사본 중 순정본이 있습니다. 체크 시 순정본 PDF로 파일을 교체하고 기존 필기본은 .trash/로 옮깁니다.">
            <input type="checkbox" class="chk-replace-clean" data-group-index="${gIdx}">
            <span style="color: var(--accent-cyan, #2aa198); font-weight: 600;">순정본 PDF로 파일 교체 (필기본 백업 보존)</span>
          </label>
        </div>
      </div>
    `;
  });

  container.innerHTML = html;

  container.querySelectorAll('input[type="radio"][data-group-index]').forEach(radio => {
    radio.addEventListener('change', () => {
      const gIndex = Number(radio.dataset.groupIndex);
      const pId = Number(radio.dataset.paperId);
      handleDuplicateRadioChange(gIndex, pId);
    });
  });
}

function handleDuplicateRadioChange(groupIndex, keepPaperId) {
  const groupCard = document.querySelector(`.dup-group-card[data-group-index="${groupIndex}"]`);
  if (!groupCard) return;

  const group = activeDuplicateGroups[groupIndex];
  if (!group) return;

  groupCard.querySelectorAll('.dup-paper-item').forEach(item => {
    const pId = Number(item.getAttribute('data-paper-id'));
    const isKeep = (pId === keepPaperId);
    item.classList.toggle('is-selected-keep', isKeep);
    item.classList.toggle('is-marked-trash', !isKeep);
    const radioLabel = item.querySelector('.dup-radio-label');
    if (radioLabel) {
      radioLabel.textContent = isKeep ? '남김 (보존)' : '정리 (휴지통)';
    }
  });

  const keepPaper = group.papers.find(p => p.id === keepPaperId);
  const cleanWrap = groupCard.querySelector(`.chk-replace-clean-wrap[data-group-index="${groupIndex}"]`);
  const cleanChk = groupCard.querySelector(`.chk-replace-clean[data-group-index="${groupIndex}"]`);

  if (keepPaper && cleanWrap && cleanChk) {
    const hasAnnotInKeep = Boolean(keepPaper.has_pdf_annotations);
    const hasCleanInTrash = group.papers.some(p => p.id !== keepPaperId && !p.has_pdf_annotations);
    const canReplace = hasAnnotInKeep && hasCleanInTrash;

    cleanWrap.style.display = canReplace ? 'inline-flex' : 'none';
    if (!canReplace) {
      cleanChk.checked = false;
    }
  }
}

async function applyDuplicateResolution() {
  if (activeDuplicateGroups.length === 0) return;

  const resolutionPlans = [];
  activeDuplicateGroups.forEach((group, gIdx) => {
    const selectedRadio = document.querySelector(`input[name="dup_keep_group_${gIdx}"]:checked`);
    const defaultKeep = group.papers.find(p => p.is_recommended_keep) || group.papers[0];
    const keepId = selectedRadio ? Number(selectedRadio.value) : defaultKeep.id;
    const trashIds = group.papers.filter(p => p.id !== keepId).map(p => p.id);
    if (trashIds.length > 0) {
      const chkMerge = document.querySelector(`.chk-merge-assets[data-group-index="${gIdx}"]`);
      const chkReplace = document.querySelector(`.chk-replace-clean[data-group-index="${gIdx}"]`);
      const mergeAssets = chkMerge ? chkMerge.checked : true;
      const replaceClean = chkReplace ? chkReplace.checked : false;

      resolutionPlans.push({
        keep_id: keepId,
        trash_ids: trashIds,
        merge_collections: mergeAssets,
        merge_markers: mergeAssets,
        merge_notes: mergeAssets,
        replace_with_clean_pdf: replaceClean
      });
    }
  });

  if (resolutionPlans.length === 0) {
    showToast('정리할 사본 없음', 'info');
    return;
  }

  const totalTrashCount = resolutionPlans.reduce((acc, p) => acc + p.trash_ids.length, 0);

  openSystemConfirmModal({
    title: '중복 논문 정리 실행',
    subtitle: `총 ${resolutionPlans.length}개 그룹, ${totalTrashCount}편의 사본 정리`,
    body: `지정한 보관본을 유지하고 <strong>${totalTrashCount}편</strong>의 사본을 휴지통으로 이동할까요? 사본의 컬렉션, 마커, 메모는 보관본으로 통합되며 휴지통에서 복구할 수 있습니다.`,
    confirmText: '중복 사본 정리 실행',
    confirmClass: 'btn-danger',
    onConfirm: async () => {
      try {
        const res = await fetch('/api/tools/duplicate-papers/resolve', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ resolutions: resolutionPlans })
        });
        if (!res.ok) throw new Error('중복 정리 통신 실패');
        const data = await res.json();

        const summary = data.merged_assets_summary || {};
        showToast(`사본 정리 완료 (${data.trashed_papers_count || totalTrashCount}편 휴지통)`, 'success');
        closeDuplicateModal();
        if (typeof loadPapers === 'function') await loadPapers();
        if (typeof loadCollections === 'function') await loadCollections();
        if (typeof loadStats === 'function') await loadStats();
        if (typeof loadTrashPapers === 'function') await loadTrashPapers();

        // 휴지통 목록 드로어 자동 펼침 및 접근성 속성 동기화
        const trashCard = document.getElementById('trashListCard');
        if (trashCard) {
          trashCard.classList.add('is-expanded');
          const trashHeader = document.getElementById('trashListHeader');
          if (trashHeader) trashHeader.setAttribute('aria-expanded', 'true');
        }

        // 백그라운드 파일 디렉토리 스마트 동기화
        fetch('/api/scan/smart-sync', { method: 'POST' }).catch(() => {});

        await checkDuplicateHashes();
      } catch (err) {
        showToast('중복 정리 중 오류 발생', 'error');
        console.error(err);
      }
    }
  });
}



// ==============================================================================
// Section 8: Cross-Library Full Vault Merge (서재 간 전체 흡수/병합)
// ==============================================================================

let isMergingVault = false;

function initVaultMergeUI() {
  const btnOpenModal = document.getElementById('btnOpenMergeVaultModal');
  const modalBackdrop = document.getElementById('mergeVaultModal');
  const btnCloseModal = document.getElementById('btnCloseMergeVaultModal');
  const btnCancelModal = document.getElementById('btnCancelMergeVaultModal');
  const btnStartMerge = document.getElementById('btnStartMergeVault');

  const btnModeSelect = document.getElementById('btnMergeSourceModeSelect');
  const btnModeCustom = document.getElementById('btnMergeSourceModeCustom');
  const selectBox = document.getElementById('mergeSourceSelectBox');
  const customBox = document.getElementById('mergeSourceCustomBox');
  const selectLib = document.getElementById('selectMergeSourceLib');
  const inputCustomPath = document.getElementById('inputMergeSourcePath');
  const btnBrowse = document.getElementById('btnBrowseMergeSourceFolder');
  const scanFeedback = document.getElementById('mergeSourceScanFeedback');

  if (btnOpenModal) {
    btnOpenModal.addEventListener('click', () => openMergeVaultModal());
  }

  if (btnCloseModal) {
    btnCloseModal.addEventListener('click', () => closeMergeVaultModal());
  }
  if (btnCancelModal) {
    btnCancelModal.addEventListener('click', () => closeMergeVaultModal());
  }

  if (modalBackdrop) {
    setupBackdropDismiss(modalBackdrop, () => {
      if (!isMergingVault) closeMergeVaultModal();
    });
  }

  // Segment mode switching
  const switchSourceMode = (mode) => {
    if (mode === 'select') {
      if (btnModeSelect) btnModeSelect.classList.add('active');
      if (btnModeCustom) btnModeCustom.classList.remove('active');
      if (selectBox) selectBox.style.display = 'block';
      if (customBox) customBox.style.display = 'none';
      if (selectLib) validateMergeSourceChoice(selectLib.value);
    } else {
      if (btnModeCustom) btnModeCustom.classList.add('active');
      if (btnModeSelect) btnModeSelect.classList.remove('active');
      if (customBox) customBox.style.display = 'block';
      if (selectBox) selectBox.style.display = 'none';
      if (inputCustomPath) {
        inputCustomPath.focus();
        validateMergeSourceChoice(inputCustomPath.value.trim());
      }
    }
  };

  if (btnModeSelect) btnModeSelect.addEventListener('click', () => switchSourceMode('select'));
  if (btnModeCustom) btnModeCustom.addEventListener('click', () => switchSourceMode('custom'));

  // Dropdown selection change
  if (selectLib) {
    selectLib.addEventListener('change', () => {
      validateMergeSourceChoice(selectLib.value);
    });
  }

  // Custom path input change (debounced)
  let scanDebounceTimer = null;
  if (inputCustomPath) {
    inputCustomPath.addEventListener('input', () => {
      if (scanDebounceTimer) clearTimeout(scanDebounceTimer);
      scanDebounceTimer = setTimeout(() => {
        validateMergeSourceChoice(inputCustomPath.value.trim());
      }, 300);
    });
  }

  // Browse folder button
  if (btnBrowse && inputCustomPath) {
    btnBrowse.addEventListener('click', async () => {
      const selected = await triggerNativeFolderBrowse(inputCustomPath);
      if (selected) {
        validateMergeSourceChoice(selected);
      }
    });
  }

  // Start merge button
  if (btnStartMerge) {
    btnStartMerge.addEventListener('click', () => {
      handleStartVaultMerge();
    });
  }
}

function openMergeVaultModal() {
  const modalBackdrop = document.getElementById('mergeVaultModal');
  if (!modalBackdrop) return;

  isMergingVault = false;

  // 1. Populate Target Vault info
  const targetNameEl = document.getElementById('mergeTargetLibName');
  const targetPathEl = document.getElementById('mergeTargetLibPath');
  const curName = libraryState.current?.name || '내 페이퍼다나 서재';
  const curPath = libraryState.current?.path || '';

  if (targetNameEl) targetNameEl.textContent = curName;
  if (targetPathEl) targetPathEl.textContent = curPath || '(경로 확인 불가)';

  // 2. Populate Source Vault dropdown (AUD-P1-04: 원격 경로 마스킹 시 lib.id 기반 식별자 지원)
  const selectLib = document.getElementById('selectMergeSourceLib');
  const normPath = (p) => (p || '').replace(/\\/g, '/').toLowerCase().replace(/\/+$/, '');
  const curPathNorm = normPath(curPath);
  const curId = (libraryState.current?.id || '').trim();
  const isLocal = libraryState.is_local !== false;

  if (selectLib) {
    selectLib.innerHTML = '<option value="">가져올 서재를 선택하세요...</option>';

    const seenPaths = new Set();
    const seenIds = new Set();
    if (curPathNorm) seenPaths.add(curPathNorm);
    if (curId) seenIds.add(curId);

    const candidates = [];
    const addCandidate = (lib, groupLabel) => {
      if (!lib) return;
      const libPath = (lib.path || '').trim();
      const libId = (lib.id || '').trim();
      const valueKey = libPath || libId;
      if (!valueKey) return;
      if (lib.is_current) return;
      const pNorm = libPath ? normPath(libPath) : '';
      if (pNorm && seenPaths.has(pNorm)) return;
      if (libId && seenIds.has(libId)) return;
      if (pNorm) seenPaths.add(pNorm);
      if (libId) seenIds.add(libId);
      candidates.push({ ...lib, _valueKey: valueKey, group: groupLabel });
    };

    (libraryState.discovered_libraries || []).forEach(lib => addCandidate(lib, '기본 보관소 서재'));
    (libraryState.recent_libraries || []).forEach(lib => addCandidate(lib, '최근 열어본 서재'));

    if (candidates.length === 0) {
      const opt = document.createElement('option');
      opt.value = '';
      opt.disabled = true;
      opt.textContent = isLocal
        ? "등록된 다른 서재가 없습니다. '직접 경로 지정' 탭을 이용하세요."
        : "병합할 수 있는 다른 등록 서재가 없습니다.";
      selectLib.appendChild(opt);
    } else {
      const groups = {};
      candidates.forEach(c => {
        if (!groups[c.group]) groups[c.group] = [];
        groups[c.group].push(c);
      });
      for (const [groupName, libs] of Object.entries(groups)) {
        const optgroup = document.createElement('optgroup');
        optgroup.label = groupName;
        libs.forEach(lib => {
          const opt = document.createElement('option');
          opt.value = lib._valueKey;
          const paperCountStr = (lib.total_papers !== undefined && lib.total_papers !== null) ? ` (${lib.total_papers}편)` : '';
          opt.textContent = lib.path ? `${lib.name}${paperCountStr} - ${lib.path}` : `${lib.name}${paperCountStr}`;
          optgroup.appendChild(opt);
        });
        selectLib.appendChild(optgroup);
      }
    }
  }

  // 3. Reset UI state
  const btnModeSelect = document.getElementById('btnMergeSourceModeSelect');
  const btnModeCustom = document.getElementById('btnMergeSourceModeCustom');
  const selectBox = document.getElementById('mergeSourceSelectBox');
  const customBox = document.getElementById('mergeSourceCustomBox');
  const inputCustomPath = document.getElementById('inputMergeSourcePath');
  const scanFeedback = document.getElementById('mergeSourceScanFeedback');
  const progressBox = document.getElementById('mergeProgressBox');
  const btnStartMerge = document.getElementById('btnStartMergeVault');
  const btnCancelMerge = document.getElementById('btnCancelMergeVaultModal');
  const statusText = document.getElementById('mergeVaultStatusText');

  if (btnModeSelect) btnModeSelect.classList.add('active');
  if (btnModeCustom) {
    btnModeCustom.classList.remove('active');
    btnModeCustom.style.display = isLocal ? '' : 'none';
  }
  if (selectBox) selectBox.style.display = 'block';
  if (customBox) customBox.style.display = 'none';
  if (inputCustomPath) inputCustomPath.value = '';
  if (scanFeedback) {
    scanFeedback.style.display = 'none';
    scanFeedback.innerHTML = '';
  }
  if (progressBox) progressBox.style.display = 'none';
  if (btnStartMerge) {
    btnStartMerge.disabled = true;
    btnStartMerge.style.display = 'inline-flex';
  }
  if (btnCancelMerge) btnCancelMerge.disabled = false;
  if (statusText) statusText.textContent = '';

  modalBackdrop.style.display = 'flex';
  modalBackdrop.classList.add('active');
  if (typeof renderLucideIcons === 'function') renderLucideIcons(modalBackdrop);
}

function closeMergeVaultModal() {
  if (isMergingVault) {
    showToast('서재 병합 작업 중...', 'info');
    return;
  }
  const modalBackdrop = document.getElementById('mergeVaultModal');
  if (modalBackdrop) {
    modalBackdrop.style.display = 'none';
    modalBackdrop.classList.remove('active');
  }
}

let mergeSourceSeq = 0;
let mergeSourceController = null;

async function validateMergeSourceChoice(sourcePath) {
  const reqSeq = ++mergeSourceSeq;
  if (mergeSourceController) {
    try { mergeSourceController.abort(); } catch (_) { }
  }
  const scanFeedback = document.getElementById('mergeSourceScanFeedback');
  const btnStartMerge = document.getElementById('btnStartMergeVault');
  const statusText = document.getElementById('mergeVaultStatusText');

  const normPath = (p) => (p || '').replace(/\\/g, '/').toLowerCase().replace(/\/+$/, '');
  const curPathNorm = normPath(libraryState.current?.path);
  const curId = (libraryState.current?.id || '').trim();
  const cleanPath = (sourcePath || '').trim();

  if (!cleanPath) {
    mergeSourceController = null;
    if (scanFeedback) {
      scanFeedback.style.display = 'none';
      scanFeedback.innerHTML = '';
    }
    if (btnStartMerge) btnStartMerge.disabled = true;
    if (statusText) statusText.textContent = '';
    return;
  }

  const isSameAsCurrent = (curPathNorm && normPath(cleanPath) === curPathNorm) || (curId && cleanPath === curId);
  if (isSameAsCurrent) {
    mergeSourceController = null;
    if (scanFeedback) {
      scanFeedback.style.display = 'block';
      scanFeedback.style.background = 'var(--btn-danger-bg)';
      scanFeedback.style.border = '1px solid var(--btn-danger-border)';
      scanFeedback.style.color = 'var(--btn-danger-text)';
      scanFeedback.innerHTML = `
        <div style="display: flex; align-items: center; gap: 0.4rem;">
          ${lucideIcon('triangle-alert', 'width="15" height="15" style="color: var(--accent-red); flex-shrink: 0;"')}
          <span>현재 활성 서재는 흡수 원본으로 지정할 수 없습니다. 서로 다른 서재를 선택하세요.</span>
        </div>
      `;
      if (typeof renderLucideIcons === 'function') renderLucideIcons(scanFeedback);
    }
    if (btnStartMerge) btnStartMerge.disabled = true;
    if (statusText) statusText.textContent = '동일 서재 병합 불가';
    return;
  }

  mergeSourceController = typeof AbortController === 'function' ? new AbortController() : null;
  // Scan path via backend API
  try {
    const doFetch = window.adminFetch || fetch;
    const res = await doFetch('/api/libraries/scan-path', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ path: cleanPath }),
      signal: mergeSourceController ? mergeSourceController.signal : undefined
    });
    if (reqSeq !== mergeSourceSeq) return;
    const data = await res.json();
    if (reqSeq !== mergeSourceSeq) return;

    if (data.status === 'success' && data.type === 'library') {
      if (scanFeedback) {
        scanFeedback.style.display = 'block';
        scanFeedback.style.background = 'var(--accent-green-soft)';
        scanFeedback.style.border = '1px solid var(--accent-green-border)';
        scanFeedback.style.color = 'var(--text-bright)';
        scanFeedback.innerHTML = `
          <div style="display: flex; align-items: center; gap: 0.45rem;">
            ${lucideIcon('folder-check', 'width="16" height="16" style="color: var(--accent-green); flex-shrink: 0;"')}
            <div>
              <strong>유효한 Paperdana 서재:</strong> '${escapeHtml(data.name || '서재')}' (보관된 논문 <strong>${data.papers_count || 0}</strong>편)
            </div>
          </div>
        `;
        if (typeof renderLucideIcons === 'function') renderLucideIcons(scanFeedback);
      }
      if (btnStartMerge) btnStartMerge.disabled = false;
      if (statusText) statusText.textContent = `가져올 준비 완료: 논문 ${data.papers_count || 0}편`;
    } else {
      if (scanFeedback) {
        scanFeedback.style.display = 'block';
        scanFeedback.style.background = 'var(--btn-danger-bg)';
        scanFeedback.style.border = '1px solid var(--btn-danger-border)';
        scanFeedback.style.color = 'var(--btn-danger-text)';
        scanFeedback.innerHTML = `
          <div style="display: flex; align-items: center; gap: 0.4rem;">
            ${lucideIcon('triangle-alert', 'width="15" height="15" style="color: var(--accent-red); flex-shrink: 0;"')}
            <span>유효한 Paperdana 서재 폴더가 아닙니다. (paperdana.db 파일이 존재하는 서재를 지정하세요)</span>
          </div>
        `;
        if (typeof renderLucideIcons === 'function') renderLucideIcons(scanFeedback);
      }
      if (btnStartMerge) btnStartMerge.disabled = true;
      if (statusText) statusText.textContent = '유효하지 않은 서재 폴더';
    }
  } catch (err) {
    if (err && err.name === 'AbortError') return;
    console.warn('Scan path error during merge validation:', err);
    if (reqSeq === mergeSourceSeq && btnStartMerge) btnStartMerge.disabled = true;
  }
}

function getSelectedMergeSourcePath() {
  const btnModeCustom = document.getElementById('btnMergeSourceModeCustom');
  const isCustom = btnModeCustom && btnModeCustom.classList.contains('active');

  if (isCustom) {
    const inputCustom = document.getElementById('inputMergeSourcePath');
    return (inputCustom?.value || '').trim();
  } else {
    const selectLib = document.getElementById('selectMergeSourceLib');
    return (selectLib?.value || '').trim();
  }
}

function handleStartVaultMerge() {
  const sourcePath = getSelectedMergeSourcePath();
  if (!sourcePath) {
    showToast('가져올 서재를 선택하거나 경로를 입력', 'error');
    return;
  }

  const targetName = libraryState.current?.name || '현재 활성 서재';
  const selectLibEl = document.getElementById('selectMergeSourceLib');
  const selectedOptLabel = (selectLibEl && selectLibEl.value === sourcePath && selectLibEl.selectedOptions && selectLibEl.selectedOptions[0])
    ? selectLibEl.selectedOptions[0].textContent
    : sourcePath;
  const targetDisplay = libraryState.current?.path || targetName;

  openSystemConfirmModal({
    title: '서재 병합 시작',
    subtitle: '원본 서재 보존',
    body: `
      <div style="display: flex; flex-direction: column; gap: 0.65rem; line-height: 1.55;">
        <div>
          선택한 서재의 논문, 컬렉션, 메모, 첨부파일을 <strong>${escapeHtml(targetName)}</strong>(으)로 가져옵니다. 원본 서재는 변경되지 않으며, 병합 전 자동 DB 백업이 생성됩니다.
        </div>
        <div style="padding: 0.6rem 0.8rem; background: var(--bg-tertiary); border-radius: var(--radius-paper-xs); border: 1px solid var(--border-subtle); font-size: 0.8rem;">
          <div>• <strong>가져올 서재</strong>: <code>${escapeHtml(selectedOptLabel)}</code></div>
          <div>• <strong>대상 서재</strong>: <code>${escapeHtml(targetDisplay)}</code></div>
        </div>
      </div>
    `,
    confirmText: '서재 흡수 시작',
    confirmClass: 'btn-primary',
    onConfirm: async () => {
      await executeVaultMerge(sourcePath);
    }
  });
}

async function executeVaultMerge(sourcePath) {
  isMergingVault = true;

  const progressBox = document.getElementById('mergeProgressBox');
  const btnStartMerge = document.getElementById('btnStartMergeVault');
  const btnCancelMerge = document.getElementById('btnCancelMergeVaultModal');
  const btnCloseModal = document.getElementById('btnCloseMergeVaultModal');
  const statusText = document.getElementById('mergeVaultStatusText');

  if (progressBox) progressBox.style.display = 'block';
  if (btnStartMerge) btnStartMerge.disabled = true;
  if (btnCancelMerge) btnCancelMerge.disabled = true;
  if (btnCloseModal) btnCloseModal.disabled = true;
  if (statusText) statusText.textContent = '병합 작업 실행 중...';

  try {
    const doFetch = window.adminFetch || fetch;
    const res = await doFetch('/api/libraries/merge', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ source_library: sourcePath })
    });

    const data = await res.json();

    if (!res.ok) {
      throw new Error(data.detail || '서재 흡수 중 오류가 발생했습니다.');
    }

    // Success!
    isMergingVault = false;
    closeMergeVaultModal();

    // Show detailed result modal
    openSystemConfirmModal({
      title: '서재 흡수(병합) 완료',
      subtitle: `'${escapeHtml(data.source_library_name || '원본 서재')}' 흡수 성공`,
      body: `
        <div style="display: flex; flex-direction: column; gap: 0.75rem; line-height: 1.55;">
          <div style="color: var(--accent-green); font-weight: 600; display: flex; align-items: center; gap: 0.4rem;">
            ${lucideIcon('check', 'width="16" height="16"')}
            논문과 첨부파일 병합이 완료되었습니다.
          </div>
          <div style="background: var(--bg-tertiary); padding: 0.75rem 0.9rem; border-radius: var(--radius-paper-xs); border: 1px solid var(--border-subtle); font-size: 0.83rem;">
            <div>• <strong>신규 논문 등록</strong>: ${data.new_imported_papers || 0}편</div>
            <div>• <strong>기존 중복 논문 병합</strong>: ${data.merged_duplicate_papers || 0}편 (메모 및 메타데이터 통합)</div>
            <div>• <strong>가져온 컬렉션</strong>: ${data.imported_collections || 0}개</div>
            <div>• <strong>가져온 첨부파일</strong>: ${data.imported_attachments || 0}개</div>
            <div>• <strong>번역된 메모 링크</strong>: ${data.rewritten_notes_count || 0}건</div>
            <div>• <strong>자동 생성 백업</strong>: <code>${escapeHtml(data.backup_created || '-')}</code></div>
          </div>
          <div style="font-size: 0.8rem; color: var(--text-dim);">
            서재 데이터가 새로고침되어 반영되었습니다.
          </div>
        </div>
      `,
      confirmText: '확인',
      showCancel: false,
      confirmClass: 'btn-primary',
      onConfirm: async () => { }
    });

    // Refresh UI data
    try { if (typeof loadPapers === 'function') await loadPapers(); } catch (_) { }
    try { if (typeof loadCollections === 'function') await loadCollections(); } catch (_) { }
    try { if (typeof loadStats === 'function') await loadStats(); } catch (_) { }
    try { if (typeof loadLibraries === 'function') await loadLibraries(); } catch (_) { }
    try { if (typeof loadBackups === 'function') await loadBackups(); } catch (_) { }

  } catch (err) {
    console.error('Vault merge error:', err);
    isMergingVault = false;
    showToast(`서재 흡수 실패`, 'error');

    if (progressBox) progressBox.style.display = 'none';
    if (btnStartMerge) btnStartMerge.disabled = false;
    if (btnCancelMerge) btnCancelMerge.disabled = false;
    if (btnCloseModal) btnCloseModal.disabled = false;
    if (statusText) statusText.textContent = '병합 작업 실패';
  }
}

window.openMergeVaultModal = openMergeVaultModal;
window.closeMergeVaultModal = closeMergeVaultModal;
window.initVaultMergeUI = initVaultMergeUI;

// ==============================================================================
// Section 7: Cloud Sync Conflict & Database Recovery Guard (Phase 2 Hardening)
// ==============================================================================

function initDbRecoveryUI() {
  const modal = document.getElementById('dbRecoveryModal');
  const btnRetry = document.getElementById('btnRetryDbRecovery');
  const btnRestore = document.getElementById('btnRestoreLatestDbBackup');

  if (btnRetry) {
    btnRetry.addEventListener('click', async () => {
      btnRetry.disabled = true;
      const origHtml = btnRetry.innerHTML;
      btnRetry.innerHTML = `${lucideIcon('refresh-cw', 'width="14" height="14" class="spinning"')} <span>무결성 재검사 중...</span>`;
      try {
        const doFetch = window.adminFetch || fetch;
        const res = await doFetch('/api/system/recovery/retry', { method: 'POST' });
        const data = await res.json();
        if (res.ok && (data.recovered || data.status === 'recovered')) {
          showToast('DB 무결성 확인 완료 (새로고침)', 'success');
          setTimeout(() => {
            window.location.reload();
          }, 800);
        } else {
          showToast('DB 손상 지속 또는 동기화 중', 'error');
          const errDetail = document.getElementById('dbRecoveryErrorDetail');
          if (errDetail && data.detail) {
            errDetail.textContent = data.detail;
          }
        }
      } catch (err) {
        showToast(`재시도 중 오류 발생`, 'error');
      } finally {
        btnRetry.disabled = false;
        btnRetry.innerHTML = origHtml;
      }
    });
  }

  if (btnRestore) {
    btnRestore.addEventListener('click', async () => {
      const selectedRadio = document.querySelector('input[name="db_recovery_backup_item"]:checked');
      if (!selectedRadio || !selectedRadio.value) {
        showToast('복구할 백업 파일 선택', 'warning');
        return;
      }
      const filename = selectedRadio.value;
      if (!confirm(`정말로 백업 [${filename}]으로 데이터베이스를 복원하시겠습니까?\n손상된 현재 DB 파일은 .corrupted로 백업 보관됩니다.`)) {
        return;
      }

      btnRestore.disabled = true;
      const origHtml = btnRestore.innerHTML;
      btnRestore.innerHTML = `${lucideIcon('rotate-ccw', 'width="14" height="14" class="spinning"')} <span>백업 복구 진행 중...</span>`;
      try {
        const doFetch = window.adminFetch || fetch;
        const res = await doFetch('/api/system/recovery/restore', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ backup_filename: filename, filename })
        });
        const data = await res.json();
        if (res.ok && (data.ok || data.status === 'restored')) {
          showToast('DB 복구 완료 (새로고침)', 'success');
          setTimeout(() => {
            window.location.reload();
          }, 1000);
        } else {
          showToast(`복구 실패: ${data.detail || '알 수 없는 오류'}`, 'error');
        }
      } catch (err) {
        showToast(`복구 중 오류 발생`, 'error');
      } finally {
        btnRestore.disabled = false;
        btnRestore.innerHTML = origHtml;
      }
    });
  }
}

async function showDbRecoveryModal(detailText = '') {
  const modal = document.getElementById('dbRecoveryModal');
  if (!modal) return;

  const errDetail = document.getElementById('dbRecoveryErrorDetail');
  if (errDetail && detailText) {
    errDetail.textContent = detailText;
  }

  modal.style.display = 'flex';
  modal.classList.add('active');

  const listEl = document.getElementById('dbRecoveryBackupsList');
  const btnRestore = document.getElementById('btnRestoreLatestDbBackup');
  if (listEl) {
    listEl.innerHTML = '<div style="font-size:0.8rem; color:var(--text-muted); padding: 0.3rem;">백업 스냅샷 목록 조회 중...</div>';
  }

  try {
    const doFetch = window.adminFetch || fetch;
    const res = await doFetch('/api/system/recovery/status');
    if (res.ok) {
      const data = await res.json();
      if (errDetail && data.detail) {
        errDetail.textContent = data.detail;
      }
      const backups = data.backups || [];
      if (!listEl) return;

      if (backups.length === 0) {
        listEl.innerHTML = '<div style="font-size:0.8rem; color:var(--text-muted); padding: 0.3rem;">보관된 백업 파일이 없습니다. Google Drive 동기화 완료를 기다린 후 [재시도]를 눌러주세요.</div>';
        if (btnRestore) btnRestore.disabled = true;
      } else {
        listEl.innerHTML = backups.map((b, idx) => {
          const isFirst = idx === 0;
          const hostLabel = b.host ? `<span style="font-size:0.7rem; padding:1px 4px; background:var(--bg-tertiary); border:1px solid var(--border-color); border-radius:var(--radius-paper-xs); margin-left:4px;">${escapeHtml(b.host)}</span>` : '';
          const sizeKb = (b.size_bytes / 1024).toFixed(1);
          return `
            <label style="display:flex; align-items:center; gap:0.5rem; padding:0.35rem 0.4rem; border-bottom:1px solid var(--border-color); cursor:pointer; font-size:0.8rem;">
              <input type="radio" name="db_recovery_backup_item" value="${escapeHtml(b.filename)}" ${isFirst ? 'checked' : ''} style="cursor:pointer;" />
              <div style="flex:1; overflow:hidden; text-overflow:ellipsis; white-space:nowrap;">
                <strong>${escapeHtml(b.filename)}</strong> ${hostLabel}
                <div style="font-size:0.75rem; color:var(--text-muted);">${escapeHtml(b.created_at || '')} (${sizeKb} KB)</div>
              </div>
            </label>
          `;
        }).join('');
        if (btnRestore) btnRestore.disabled = false;
      }
    }
  } catch (err) {
    console.error('Failed to load recovery status:', err);
    if (listEl) {
      listEl.innerHTML = '<div style="font-size:0.8rem; color:var(--accent-red); padding: 0.3rem;">백업 목록을 불러올 수 없습니다.</div>';
    }
  }
}

function closeDbRecoveryModal() {
  const modal = document.getElementById('dbRecoveryModal');
  if (modal) {
    modal.style.display = 'none';
    modal.classList.remove('active');
  }
}

window.showDbRecoveryModal = showDbRecoveryModal;
window.closeDbRecoveryModal = closeDbRecoveryModal;
window.initDbRecoveryUI = initDbRecoveryUI;

let _hasCheckedConflicts = false;
async function checkForCloudConflicts() {
  if (_hasCheckedConflicts) return;
  _hasCheckedConflicts = true;
  try {
    // 원격 무암호 모드 방문자 초기 로딩 시 adminFetch 로 인한 403 인증 모달 자동 팝업을 방지한다.
    const res = await fetch('/api/system/conflicts');
    if (!res.ok) return;
    const data = await res.json();
    if (!data.has_conflicts) return;

    // 1) DB 충돌 사본 발견 시 (동기화 사본 paperdana (1).db)
    if (data.db_conflicts && data.db_conflicts.length > 0) {
      const rawConflictDb = data.db_conflicts[0];
      const conflictDb = (rawConflictDb && typeof rawConflictDb === 'object') ? (rawConflictDb.filename || '') : String(rawConflictDb || '');
      if (conflictDb && typeof openSystemConfirmModal === 'function') {
        openSystemConfirmModal({
          title: '동기화 충돌 DB 감지',
          subtitle: `충돌 사본: ${escapeHtml(conflictDb)}`,
          body: `동시 저장 또는 동기화 경합으로 분기된 DB 사본(<code>${escapeHtml(conflictDb)}</code>)의 논문·메모·태그를 현재 서재로 병합할까요?<br><small style="color: var(--text-dim);">병합 전 자동 DB 백업이 생성되며, 병합 후 사본은 .merged로 보관됩니다.</small>`,
          confirmText: '데이터 병합',
          confirmClass: 'btn-primary',
          onConfirm: async () => {
            showToast('충돌 사본 데이터 병합 시작...', 'info');
            try {
              const doFetch = window.adminFetch || fetch;
              const mergeRes = await doFetch('/api/system/conflicts/resolve', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ filename: conflictDb, conflict_db_name: conflictDb })
              });
              const mergeData = await mergeRes.json();
              if (mergeRes.ok && (mergeData.ok || mergeData.status === 'merged')) {
                const countNew = mergeData.merge_result ? mergeData.merge_result.new_imported_papers : 0;
                const countDup = mergeData.merge_result ? mergeData.merge_result.merged_duplicate_papers : 0;
                showToast(`충돌 DB 병합 완료 (신규 ${countNew}편, 병합 ${countDup}편)`, 'success');
                if (typeof loadPapers === 'function') await loadPapers();
                if (typeof loadCollections === 'function') loadCollections();
                if (typeof loadStats === 'function') loadStats();
              } else {
                showToast(`충돌 DB 병합 실패`, 'error');
              }
            } catch (mergeErr) {
              showToast(`병합 처리 오류: ${mergeErr.message}`, 'error');
            }
          }
        });
      }
    }

  } catch (err) {
    console.warn('[ConflictDetector] Conflict check failed:', err);
  }
}
window.checkForCloudConflicts = checkForCloudConflicts;


// 원격 접속 경로 표시 색: '네트워크 및 접속'의 접속 상태 배지와 같게 (같은 네트워크 = 세컨더리, 외부 = 호박색)
let hiddenPathConnectionType = null;
function applyHiddenPathConnectionColor(el) {
  const paint = (type) => {
    el.classList.toggle('conn-same-network', type === 'same_network');
    el.classList.toggle('conn-external', type === 'external');
  };
  if (hiddenPathConnectionType) {
    paint(hiddenPathConnectionType);
    return;
  }
  fetch('/api/system/network-info').then(r => (r.ok ? r.json() : null)).then(data => {
    if (!data || !data.connection_type) return;
    hiddenPathConnectionType = data.connection_type;
    if (el.classList.contains('is-path-hidden')) paint(hiddenPathConnectionType);
  }).catch(() => {});
}

// ==============================================================================
// Phase 3 + Phase 5: Cross-Library Direct Transfer Modal (#transferPapersModal)
// ==============================================================================
const transferState = {
  paperIds: null,
  collectionId: null,
  collectionName: '',
  includeSub: true,
  mode: 'copy',
  collectionMode: 'uncategorized',
  duplicatePolicy: 'skip',
  targetLocked: false,
  initialized: false,
  busy: false
};

function _formatTransferBytes(bytes) {
  const n = Number(bytes || 0);
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(2)} MB`;
}

function initTransferModalUI() {
  if (transferState.initialized) return;
  const modal = document.getElementById('transferPapersModal');
  if (!modal) return;
  transferState.initialized = true;

  const btnClose = document.getElementById('btnCloseTransferModal');
  const btnCancel = document.getElementById('btnCancelTransferModal');
  const selectLib = document.getElementById('selectTransferTargetLib');
  const modeSeg = document.getElementById('transferModeSegment');
  const colSeg = document.getElementById('transferCollectionModeSegment');
  const dupSeg = document.getElementById('transferDuplicateSegment');
  const selectCol = document.getElementById('selectTransferTargetCol');
  const btnExec = document.getElementById('btnExecuteTransfer');

  if (btnClose) btnClose.addEventListener('click', closeTransferModal);
  if (btnCancel) btnCancel.addEventListener('click', closeTransferModal);
  modal.addEventListener('click', (e) => {
    if (e.target === modal && !transferState.busy) closeTransferModal();
  });

  if (selectLib) {
    selectLib.addEventListener('change', () => {
      refreshTransferTargetPreview();
    });
  }

  if (modeSeg) {
    modeSeg.addEventListener('click', (e) => {
      const btn = e.target.closest('.btn-segment');
      if (!btn || transferState.busy) return;
      modeSeg.querySelectorAll('.btn-segment').forEach(b => b.classList.remove('active'));
      btn.classList.add('active');
      transferState.mode = btn.dataset.transferMode || 'copy';
      const execText = document.getElementById('btnExecuteTransferText');
      if (execText) {
        execText.textContent = transferState.mode === 'move' ? '이동 시작 (원본 휴지통)' : '복사 시작';
      }
    });
  }

  if (colSeg) {
    colSeg.addEventListener('click', (e) => {
      const btn = e.target.closest('.btn-segment');
      if (!btn || transferState.busy) return;
      colSeg.querySelectorAll('.btn-segment').forEach(b => b.classList.remove('active'));
      btn.classList.add('active');
      transferState.collectionMode = btn.dataset.colMode || 'uncategorized';
      if (selectCol) {
        const showCol = transferState.collectionMode === 'target_collection';
        if (window.PaperdanaCollectionSelect && typeof window.PaperdanaCollectionSelect.setVisible === 'function') {
          window.PaperdanaCollectionSelect.setVisible(selectCol, showCol);
        } else {
          selectCol.style.display = showCol ? '' : 'none';
        }
      }
      syncTransferExecuteButtonState();
    });
  }

  if (selectCol) {
    selectCol.addEventListener('change', () => {
      syncTransferExecuteButtonState();
    });
  }

  if (dupSeg) {
    dupSeg.addEventListener('click', (e) => {
      const btn = e.target.closest('.btn-segment');
      if (!btn || transferState.busy) return;
      dupSeg.querySelectorAll('.btn-segment').forEach(b => b.classList.remove('active'));
      btn.classList.add('active');
      transferState.duplicatePolicy = btn.dataset.dupPolicy || 'skip';
    });
  }

  if (btnExec) {
    btnExec.addEventListener('click', executePaperTransfer);
  }
}

function syncTransferExecuteButtonState() {
  const selectLib = document.getElementById('selectTransferTargetLib');
  const selectCol = document.getElementById('selectTransferTargetCol');
  const btnExec = document.getElementById('btnExecuteTransfer');
  const statusEl = document.getElementById('transferModalStatusText');
  const targetVal = selectLib ? selectLib.value.trim() : '';

  if (!targetVal) {
    if (btnExec) btnExec.disabled = true;
    return;
  }
  if (transferState.targetLocked) {
    if (btnExec) btnExec.disabled = true;
    if (statusEl) statusEl.textContent = '다른 PC에서 사용 중인 서재입니다.';
    return;
  }
  if (transferState.collectionMode === 'target_collection' && (!selectCol || !selectCol.value)) {
    if (btnExec) btnExec.disabled = true;
    if (statusEl) statusEl.textContent = '도착 서재의 컬렉션을 선택하세요.';
    return;
  }
  if (btnExec) btnExec.disabled = Boolean(transferState.busy);
  if (statusEl && typeof transferState.lastPreviewCount === 'number') {
    statusEl.textContent = `전송 준비 완료 (${transferState.lastPreviewCount}편)`;
  }
}

function closeTransferModal() {
  if (transferState.busy) return;
  const modal = document.getElementById('transferPapersModal');
  if (modal) {
    modal.style.display = 'none';
    modal.classList.remove('active', 'is-open');
  }
}
window.closeTransferModal = closeTransferModal;

async function openTransferModal({ paperIds = null, collectionId = null, collectionName = '', includeSub = true } = {}) {
  initTransferModalUI();
  const modal = document.getElementById('transferPapersModal');
  if (!modal) return;

  transferState.paperIds = Array.isArray(paperIds) && paperIds.length > 0 ? paperIds.slice() : null;
  transferState.collectionId = collectionId != null ? Number(collectionId) : null;
  transferState.collectionName = collectionName || '';
  transferState.includeSub = Boolean(includeSub);
  transferState.mode = 'copy';
  transferState.duplicatePolicy = 'skip';
  // D4: 컬렉션 전송은 원본 구조 유지가 기본, 선택 논문 전송은 미분류가 기본
  transferState.collectionMode = transferState.collectionId != null ? 'keep_source' : 'uncategorized';
  transferState.targetLocked = false;

  // Reset segment active states
  const modeSeg = document.getElementById('transferModeSegment');
  if (modeSeg) {
    modeSeg.querySelectorAll('.btn-segment').forEach(b => b.classList.toggle('active', b.dataset.transferMode === 'copy'));
  }
  const colSeg = document.getElementById('transferCollectionModeSegment');
  if (colSeg) {
    colSeg.querySelectorAll('.btn-segment').forEach(b => b.classList.toggle('active', b.dataset.colMode === transferState.collectionMode));
  }
  const dupSeg = document.getElementById('transferDuplicateSegment');
  if (dupSeg) {
    dupSeg.querySelectorAll('.btn-segment').forEach(b => b.classList.toggle('active', b.dataset.dupPolicy === 'skip'));
  }
  const selectCol = document.getElementById('selectTransferTargetCol');
  if (selectCol) {
    if (window.PaperdanaCollectionSelect && typeof window.PaperdanaCollectionSelect.sync === 'function') {
      window.PaperdanaCollectionSelect.sync(
        selectCol,
        [{ value: '', label: '대상 서재 컬렉션을 선택하세요...', icon: 'bookmark', depth: 0 }],
        { value: '', fullWidth: true, visible: false, ariaLabel: '대상 서재 컬렉션' }
      );
    } else {
      selectCol.style.display = 'none';
      selectCol.innerHTML = '<option value="">대상 서재 컬렉션을 선택하세요...</option>';
    }
  }
  const execText = document.getElementById('btnExecuteTransferText');
  if (execText) execText.textContent = '복사 시작';
  const btnExec = document.getElementById('btnExecuteTransfer');
  if (btnExec) btnExec.disabled = true;
  const previewCard = document.getElementById('transferPreviewCard');
  if (previewCard) {
    previewCard.style.display = 'none';
    previewCard.classList.remove('is-locked');
    previewCard.innerHTML = '';
  }

  const srcSummary = document.getElementById('transferSourceSummary');
  if (srcSummary) {
    if (transferState.collectionId != null) {
      srcSummary.innerHTML = `<strong>보낼 대상</strong>: 컬렉션 <strong>${escapeHtml(transferState.collectionName || '선택된 컬렉션')}</strong>${transferState.includeSub ? ' (하위 컬렉션 포함)' : ''}`;
    } else {
      const cnt = transferState.paperIds ? transferState.paperIds.length : 0;
      srcSummary.innerHTML = `<strong>보낼 대상</strong>: 선택한 논문 <strong>${cnt}편</strong>`;
    }
  }

  const selectLib = document.getElementById('selectTransferTargetLib');
  const statusEl = document.getElementById('transferModalStatusText');
  if (selectLib) {
    selectLib.innerHTML = '<option value="">서재 목록 불러오는 중...</option>';
  }

  modal.style.display = 'flex';
  modal.classList.add('active', 'is-open');
  if (typeof renderLucideIcons === 'function') renderLucideIcons(modal);

  // Load registered other libraries
  try {
    const res = await fetch('/api/libraries');
    if (!res.ok) throw new Error('서재 목록 조회 실패');
    const data = await res.json();
    const candidates = [];
    const seenIds = new Set();
    const addCandidate = (lib) => {
      if (!lib || lib.is_current) return;
      const val = (lib.id || lib.path || '').trim();
      if (!val || seenIds.has(val)) return;
      if (lib.exists === false) return;
      seenIds.add(val);
      candidates.push({
        value: val,
        name: lib.name || lib.path || val,
        count: typeof lib.papers_count === 'number' ? lib.papers_count : null
      });
    };
    (data.discovered_libraries || []).forEach(addCandidate);
    (data.recent_libraries || []).forEach(addCandidate);

    if (selectLib) {
      if (candidates.length === 0) {
        selectLib.innerHTML = '<option value="">등록된 다른 서재가 없습니다</option>';
        if (statusEl) statusEl.textContent = '등록된 다른 서재가 없습니다.';
      } else {
        selectLib.innerHTML = '<option value="">전송할 대상 서재를 선택하세요...</option>' +
          candidates.map(c => {
            const cntLabel = c.count !== null ? ` (${c.count}편)` : '';
            return `<option value="${escapeHtml(c.value)}">${escapeHtml(c.name)}${cntLabel}</option>`;
          }).join('');
        if (statusEl) statusEl.textContent = '도착 서재를 선택하세요.';
        if (candidates.length === 1) {
          selectLib.value = candidates[0].value;
          await refreshTransferTargetPreview();
        }
      }
    }
  } catch (err) {
    if (statusEl) statusEl.textContent = '서재 목록을 불러오지 못했습니다.';
  }
}
window.openTransferModal = openTransferModal;

async function refreshTransferTargetPreview() {
  const selectLib = document.getElementById('selectTransferTargetLib');
  const selectCol = document.getElementById('selectTransferTargetCol');
  const previewCard = document.getElementById('transferPreviewCard');
  const btnExec = document.getElementById('btnExecuteTransfer');
  const statusEl = document.getElementById('transferModalStatusText');
  const targetVal = selectLib ? selectLib.value.trim() : '';

  if (!targetVal) {
    if (previewCard) previewCard.style.display = 'none';
    if (btnExec) btnExec.disabled = true;
    if (statusEl) statusEl.textContent = '도착 서재를 선택하세요.';
    return;
  }

  if (btnExec) btnExec.disabled = true;
  if (statusEl) statusEl.textContent = '대상 서재 상태 및 중복 확인 중...';

  const doFetch = window.adminFetch || fetch;
  try {
    const [colsRes, prevRes] = await Promise.all([
      doFetch(`/api/libraries/${encodeURIComponent(targetVal)}/collections`),
      doFetch('/api/libraries/transfer/preview', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          target_library: targetVal,
          paper_ids: transferState.paperIds,
          collection_id: transferState.collectionId,
          include_sub: transferState.includeSub
        })
      })
    ]);

    if (colsRes.status === 401 || colsRes.status === 403 || prevRes.status === 401 || prevRes.status === 403) {
      if (statusEl) statusEl.textContent = '관리자 인증이 필요합니다.';
      return;
    }

    const colsData = await colsRes.json().catch(() => ({}));
    const prevData = await prevRes.json().catch(() => ({}));
    if (!prevRes.ok) {
      throw new Error(prevData.detail || '전송 미리보기 실패');
    }

    if (selectCol) {
      const cols = Array.isArray(colsData.collections) ? colsData.collections : [];
      if (window.PaperdanaCollectionSelect && typeof window.PaperdanaCollectionSelect.sync === 'function') {
        const colEntries = window.PaperdanaCollectionSelect.buildCollectionEntries(cols);
        const entries = [
          { value: '', label: '대상 서재 컬렉션을 선택하세요...', icon: 'bookmark', depth: 0 },
          ...(colEntries.length ? [{ type: 'divider' }, ...colEntries] : []),
        ];
        window.PaperdanaCollectionSelect.sync(selectCol, entries, {
          value: '',
          fullWidth: true,
          visible: transferState.collectionMode === 'target_collection',
          ariaLabel: '대상 서재 컬렉션',
        });
      } else {
        selectCol.innerHTML = '<option value="">대상 서재 컬렉션을 선택하세요...</option>' +
          cols.map(c => `<option value="${c.id}">${escapeHtml(c.name)}</option>`).join('');
      }
    }

    transferState.targetLocked = Boolean(prevData.target_locked);
    if (previewCard) {
      previewCard.style.display = 'block';
      previewCard.classList.toggle('is-locked', transferState.targetLocked);
      if (transferState.targetLocked) {
        previewCard.innerHTML = `
          <div><strong>전송 불가 (대상 서재 점유 중)</strong></div>
          <div>${escapeHtml(prevData.lock_reason || `다른 PC(${prevData.lock_hostname || '알 수 없음'})에서 사용 중입니다.`)}</div>
        `;
      } else {
        previewCard.innerHTML = `
          <div><strong>전송 예정</strong>: 총 ${prevData.total_papers || 0}편 (신규 ${prevData.new_count || 0} · 중복 ${prevData.duplicate_count || 0} · 첨부 ${prevData.attachments_count || 0})</div>
          <div>예상 용량 ${_formatTransferBytes(prevData.estimated_bytes || 0)} · 전송 전 도착 서재 자동 백업</div>
        `;
      }
    }

    transferState.lastPreviewCount = prevData.total_papers || 0;
    syncTransferExecuteButtonState();
  } catch (err) {
    if (previewCard) {
      previewCard.style.display = 'block';
      previewCard.classList.add('is-locked');
      previewCard.textContent = (err && err.message) ? err.message : '미리보기 확인 실패';
    }
    if (btnExec) btnExec.disabled = true;
    if (statusEl) statusEl.textContent = '대상 서재 확인 실패';
  }
}

async function executePaperTransfer() {
  if (transferState.busy || transferState.targetLocked) return;
  const selectLib = document.getElementById('selectTransferTargetLib');
  const selectCol = document.getElementById('selectTransferTargetCol');
  const targetVal = selectLib ? selectLib.value.trim() : '';
  if (!targetVal) return;

  let targetColId = null;
  if (transferState.collectionMode === 'target_collection') {
    const rawCol = selectCol ? selectCol.value : '';
    if (!rawCol) {
      showToast('도착 서재의 컬렉션을 선택해 주세요', 'warning');
      return;
    }
    targetColId = Number(rawCol);
  }

  const btnExec = document.getElementById('btnExecuteTransfer');
  const statusEl = document.getElementById('transferModalStatusText');
  transferState.busy = true;
  if (btnExec) btnExec.disabled = true;
  if (statusEl) statusEl.textContent = '전송 중...';

  try {
    const doFetch = window.adminFetch || fetch;
    const res = await doFetch('/api/libraries/transfer', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        target_library: targetVal,
        paper_ids: transferState.paperIds,
        collection_id: transferState.collectionId,
        include_sub: transferState.includeSub,
        mode: transferState.mode,
        duplicate_policy: transferState.duplicatePolicy,
        collection_mode: transferState.collectionMode,
        target_collection_id: targetColId
      })
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(data.detail || `서재 전송 실패 (${res.status})`);
    }

    transferState.busy = false;
    closeTransferModal();

    const movedLine = data.moved_to_trash_count > 0
      ? `<div>• <strong>원본 처리</strong>: 현재 서재 휴지통으로 이동 (${data.moved_to_trash_count}편)</div>`
      : '<div>• <strong>원본 처리</strong>: 현재 서재 원본 유지 (복사)</div>';

    await alertAsync({
      title: transferState.mode === 'move' ? '다른 서재로 이동 완료' : '다른 서재로 복사 완료',
      subtitle: data.target_library_name || '',
      body: `
        <div class="restore-inspect-box">
          <div class="restore-inspect-meta">
            <div>• <strong>신규 추가</strong>: ${data.new_imported_papers || 0}편</div>
            <div>• <strong>중복 병합 / 건너뜀</strong>: ${data.merged_duplicate_papers || 0}편 / ${data.skipped_duplicate_papers || 0}편</div>
            <div>• <strong>전송된 컬렉션 / 첨부</strong>: ${data.imported_collections || 0}개 / ${data.imported_attachments || 0}개</div>
            ${movedLine}
            <div>• <strong>도착 서재 사전 백업</strong>: <code>${escapeHtml(data.target_backup_created || '-')}</code></div>
          </div>
        </div>
      `,
      confirmText: '확인'
    });

    if (transferState.mode === 'move') {
      if (typeof clearCardSelection === 'function') clearCardSelection();
      if (typeof loadPapers === 'function') await loadPapers();
      if (typeof loadCollections === 'function') await loadCollections();
      if (typeof loadStats === 'function') await loadStats();
    }
  } catch (err) {
    transferState.busy = false;
    if (btnExec) btnExec.disabled = false;
    if (statusEl) statusEl.textContent = '전송 중 오류 발생';
    showToast((err && err.message) ? err.message : '서재 전송 중 오류 발생', 'error');
  }
}

// ==============================================================================
// Phase 2 + Phase 5: Paperdana Package (.zip v2) Export & Import UI
// ==============================================================================
const pkgImportState = {
  token: null,
  preview: null,
  selectedIndices: new Set(),
  duplicatePolicy: 'skip',
  collectionMode: 'keep_source',
  initialized: false,
  busy: false
};

function initPackageImportExportUI() {
  if (pkgImportState.initialized) return;
  pkgImportState.initialized = true;

  const btnExportPkg = document.getElementById('btnExportPackageZip');
  const btnExportPdf = document.getElementById('btnExportPdfOnlyZip');
  const scopeSelect = document.getElementById('packageExportScopeSelect');

  const getPkgScopeQuery = () => {
    const val = scopeSelect ? scopeSelect.value : 'all';
    if (val === 'uncategorized') return 'scope=uncategorized';
    if (val && val.startsWith('col_')) {
      return `scope=collection&collection_id=${encodeURIComponent(val.replace('col_', ''))}`;
    }
    return 'scope=all';
  };

  if (btnExportPkg) {
    btnExportPkg.addEventListener('click', () => {
      const q = getPkgScopeQuery();
      PaperdanaCore.downloadApiFile(`/api/export/package?${q}`, {
        fallbackFilename: 'Paperdana_package.zip',
        triggerEl: btnExportPkg
      });
    });
  }

  if (btnExportPdf) {
    btnExportPdf.addEventListener('click', () => {
      const q = getPkgScopeQuery();
      PaperdanaCore.downloadApiFile(`/api/export/pdf-zip?${q}`, {
        fallbackFilename: 'Paperdana_PDF.zip',
        triggerEl: btnExportPdf
      });
    });
  }

  const btnTrigger = document.getElementById('btnTriggerPackageImport');
  const fileInput = document.getElementById('inputPackageImportFile');
  const modal = document.getElementById('modalPackageImport');
  const btnClose = document.getElementById('btnClosePackageImportModal');
  const btnCancel = document.getElementById('btnCancelPackageImportModal');
  const btnCommit = document.getElementById('btnApplyPackageImportCommit');
  const dupSeg = document.getElementById('pkgImportDupSegment');
  const colSeg = document.getElementById('pkgImportColSegment');
  const selectCol = document.getElementById('selectPkgImportTargetCol');

  if (btnTrigger && fileInput) {
    btnTrigger.addEventListener('click', () => {
      fileInput.value = '';
      fileInput.click();
    });
    fileInput.addEventListener('change', async (e) => {
      const file = e.target.files && e.target.files[0];
      if (!file) return;
      await handlePackageFileSelected(file);
    });
  }

  if (btnClose) btnClose.addEventListener('click', () => closePackageImportModal(true));
  if (btnCancel) btnCancel.addEventListener('click', () => closePackageImportModal(true));
  if (modal) {
    modal.addEventListener('click', (e) => {
      if (e.target === modal && !pkgImportState.busy) closePackageImportModal(true);
    });
  }

  if (dupSeg) {
    dupSeg.addEventListener('click', (e) => {
      const btn = e.target.closest('.btn-segment');
      if (!btn || pkgImportState.busy) return;
      dupSeg.querySelectorAll('.btn-segment').forEach(b => b.classList.remove('active'));
      btn.classList.add('active');
      pkgImportState.duplicatePolicy = btn.dataset.pkgDup || 'skip';
    });
  }

  if (colSeg) {
    colSeg.addEventListener('click', (e) => {
      const btn = e.target.closest('.btn-segment');
      if (!btn || pkgImportState.busy) return;
      colSeg.querySelectorAll('.btn-segment').forEach(b => b.classList.remove('active'));
      btn.classList.add('active');
      pkgImportState.collectionMode = btn.dataset.pkgCol || 'keep_source';
      if (selectCol) {
        const showCol = pkgImportState.collectionMode === 'target_collection';
        if (window.PaperdanaCollectionSelect && typeof window.PaperdanaCollectionSelect.setVisible === 'function') {
          window.PaperdanaCollectionSelect.setVisible(selectCol, showCol);
        } else {
          selectCol.style.display = showCol ? '' : 'none';
        }
      }
    });
  }

  if (btnCommit) {
    btnCommit.addEventListener('click', handleCommitPackageImport);
  }

  const chkAll = document.getElementById('chkPkgImportSelectAll');
  if (chkAll) {
    chkAll.addEventListener('change', (e) => {
      if (!pkgImportState.preview || !Array.isArray(pkgImportState.preview.items)) return;
      pkgImportState.preview.items.forEach(it => {
        if (e.target.checked) pkgImportState.selectedIndices.add(it.index);
        else pkgImportState.selectedIndices.delete(it.index);
      });
      renderPackageImportList();
      updatePackageSelectionUI();
    });
  }
}
window.initPackageImportExportUI = initPackageImportExportUI;

function closePackageImportModal(discardStage = false) {
  if (pkgImportState.busy) return;
  if (discardStage && pkgImportState.token) {
    const tok = pkgImportState.token;
    fetch(`/api/import/package/stage/${encodeURIComponent(tok)}`, { method: 'DELETE' }).catch(() => {});
  }
  pkgImportState.token = null;
  pkgImportState.preview = null;
  pkgImportState.selectedIndices.clear();
  const modal = document.getElementById('modalPackageImport');
  if (modal) {
    modal.style.display = 'none';
    modal.classList.remove('active', 'is-open');
  }
}
window.closePackageImportModal = closePackageImportModal;

async function handlePackageFileSelected(file) {
  if (!file.name.toLowerCase().endsWith('.zip')) {
    showToast('.zip 확장자의 Paperdana 패키지 파일만 선택할 수 있습니다', 'warning');
    return;
  }

  const modal = document.getElementById('modalPackageImport');
  const loadingEl = document.getElementById('packageImportLoadingState');
  const listEl = document.getElementById('packageImportList');
  const stripEl = document.getElementById('packageImportSummaryStrip');
  const toolbarEl = modal ? modal.querySelector('.package-import-list-toolbar') : null;
  const descEl = document.getElementById('packageImportFileDesc');
  const btnCommit = document.getElementById('btnApplyPackageImportCommit');
  const selectCol = document.getElementById('selectPkgImportTargetCol');

  if (selectCol) {
    const cols = (window.state && Array.isArray(window.state.collections)) ? window.state.collections : [];
    const showCol = pkgImportState.collectionMode === 'target_collection';
    if (window.PaperdanaCollectionSelect && typeof window.PaperdanaCollectionSelect.sync === 'function') {
      const colEntries = window.PaperdanaCollectionSelect.buildCollectionEntries(cols);
      const entries = [
        { value: '', label: '대상 컬렉션을 선택하세요...', icon: 'bookmark', depth: 0 },
        ...(colEntries.length ? [{ type: 'divider' }, ...colEntries] : []),
      ];
      window.PaperdanaCollectionSelect.sync(selectCol, entries, {
        value: '',
        fullWidth: true,
        visible: showCol,
        ariaLabel: '패키지 가져오기 대상 컬렉션',
      });
    } else {
      selectCol.innerHTML = '<option value="">대상 컬렉션을 선택하세요...</option>' +
        cols.map(c => `<option value="${c.id}">${escapeHtml(c.name)}</option>`).join('');
      selectCol.style.display = showCol ? '' : 'none';
    }
  }

  if (descEl) descEl.textContent = `[${file.name}] 패키지 내용을 분석하고 있습니다.`;
  if (loadingEl) loadingEl.style.display = 'flex';
  if (toolbarEl) toolbarEl.style.display = 'none';
  if (listEl) listEl.innerHTML = '';
  if (stripEl) stripEl.innerHTML = '';
  if (btnCommit) btnCommit.disabled = true;

  if (modal) {
    modal.style.display = 'flex';
    modal.classList.add('active', 'is-open');
    if (typeof renderLucideIcons === 'function') renderLucideIcons(modal);
  }

  try {
    const formData = new FormData();
    formData.append('file', file);
    const res = await fetch('/api/import/package/dry-run', { method: 'POST', body: formData });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(data.detail || `패키지 분석 실패 (${res.status})`);
    }

    pkgImportState.token = data.token;
    pkgImportState.preview = data;
    pkgImportState.selectedIndices.clear();
    (data.items || []).forEach(it => pkgImportState.selectedIndices.add(it.index));

    if (loadingEl) loadingEl.style.display = 'none';
    if (toolbarEl) toolbarEl.style.display = 'flex';
    const srcName = (data.source_library && data.source_library.name) ? ` · 출처: ${data.source_library.name}` : '';
    const sum = data.summary || {};
    if (descEl) {
      descEl.textContent = `[${file.name}]${srcName} (${data.has_manifest ? 'Paperdana 패키지 v2' : '일반/구버전 ZIP'})`;
    }
    if (stripEl) {
      stripEl.innerHTML = `총 <strong>${sum.total_papers || 0}편</strong> (신규 ${sum.new_count || 0}편 · 기존 중복 ${sum.duplicate_count || 0}편 · 컬렉션 ${sum.collections_count || 0}개 · 첨부 ${sum.attachments_count || 0}개 · 약 ${_formatTransferBytes(sum.estimated_bytes || 0)})`;
    }

    renderPackageImportList();
    updatePackageSelectionUI();
  } catch (err) {
    if (loadingEl) loadingEl.style.display = 'none';
    showToast((err && err.message) ? err.message : '패키지 분석 중 오류 발생', 'error');
    closePackageImportModal(false);
  }
}

function updatePackageSelectionUI() {
  const sumText = document.getElementById('packageImportSummaryText');
  const btnCommit = document.getElementById('btnApplyPackageImportCommit');
  const chkAll = document.getElementById('chkPkgImportSelectAll');
  const cnt = pkgImportState.selectedIndices.size;
  if (sumText) sumText.textContent = `${cnt}편 선택됨`;
  if (btnCommit) {
    btnCommit.disabled = cnt === 0;
    btnCommit.textContent = cnt > 0 ? `${cnt}편 가져오기` : '가져올 논문 선택';
  }
  if (chkAll && pkgImportState.preview && Array.isArray(pkgImportState.preview.items)) {
    const total = pkgImportState.preview.items.length;
    chkAll.checked = total > 0 && cnt === total;
    chkAll.indeterminate = cnt > 0 && cnt < total;
  }
}

function renderPackageImportList() {
  const listEl = document.getElementById('packageImportList');
  if (!listEl || !pkgImportState.preview) return;
  const items = pkgImportState.preview.items || [];
  if (items.length === 0) {
    listEl.innerHTML = '<div class="biblio-import-empty-state"><span>패키지에 포함된 논문이 없습니다.</span></div>';
    return;
  }

  const cleanMetaPart = (val, fallback = '') => {
    const s = String(val ?? '').trim();
    if (!s || /^unknown$/i.test(s)) return fallback;
    return s;
  };

  listEl.innerHTML = items.map(it => {
    const isSel = pkgImportState.selectedIndices.has(it.index);
    const isDup = it.status === 'duplicate';
    const badgeCls = isDup ? 'badge-diff-update' : 'badge-diff-new';
    const badgeTxt = isDup ? '중복 논문' : '신규 논문';
    const meta = [
      cleanMetaPart(it.authors, '(저자 미상)'),
      cleanMetaPart(it.year, '(연도 미상)'),
      cleanMetaPart(it.journal)
    ].filter(Boolean).join(' · ');
    const extras = [
      it.has_pdf ? 'PDF' : 'PDF 없음',
      it.has_notes ? '메모' : '',
      it.attachments_count > 0 ? `첨부 ${it.attachments_count}` : ''
    ].filter(Boolean).join(' · ');
    const combinedMeta = [meta, extras].filter(Boolean).join('  |  ');

    return `
      <div class="biblio-diff-item pkg-item-card ${isSel ? '' : 'is-unselected'}" data-pkg-idx="${it.index}">
        <label class="biblio-diff-check-wrap">
          <input type="checkbox" class="chk-pkg-import-item" data-pkg-idx="${it.index}" ${isSel ? 'checked' : ''}>
        </label>
        <div class="biblio-diff-content">
          <div class="biblio-diff-header">
            <span class="biblio-action-badge ${badgeCls}">${badgeTxt}</span>
            <h4 class="biblio-diff-title">${escapeHtml(it.title)}</h4>
            ${it.match_reason ? `<span class="biblio-diff-match-info">${escapeHtml(it.match_reason)}</span>` : ''}
          </div>
          ${combinedMeta ? `<span class="biblio-diff-meta">${escapeHtml(combinedMeta)}</span>` : ''}
        </div>
      </div>
    `;
  }).join('');

  listEl.querySelectorAll('.chk-pkg-import-item').forEach(chk => {
    chk.addEventListener('change', (e) => {
      const idx = Number(e.target.dataset.pkgIdx);
      const card = e.target.closest('.biblio-diff-item');
      if (e.target.checked) {
        pkgImportState.selectedIndices.add(idx);
        if (card) card.classList.remove('is-unselected');
      } else {
        pkgImportState.selectedIndices.delete(idx);
        if (card) card.classList.add('is-unselected');
      }
      updatePackageSelectionUI();
    });
  });
}

async function handleCommitPackageImport() {
  if (pkgImportState.busy || !pkgImportState.token) return;
  const selected = Array.from(pkgImportState.selectedIndices);
  if (selected.length === 0) return;

  const selectCol = document.getElementById('selectPkgImportTargetCol');
  let targetColId = null;
  if (pkgImportState.collectionMode === 'target_collection') {
    const raw = selectCol ? selectCol.value : '';
    if (!raw) {
      showToast('배치할 대상 컬렉션을 선택해 주세요', 'warning');
      return;
    }
    targetColId = Number(raw);
  }

  const btnCommit = document.getElementById('btnApplyPackageImportCommit');
  pkgImportState.busy = true;
  if (btnCommit) {
    btnCommit.disabled = true;
    btnCommit.textContent = '가져오는 중...';
  }

  try {
    const res = await fetch('/api/import/package/commit', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        token: pkgImportState.token,
        selected_indices: selected,
        duplicate_policy: pkgImportState.duplicatePolicy,
        collection_mode: pkgImportState.collectionMode,
        target_collection_id: targetColId
      })
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(data.detail || `패키지 가져오기 실패 (${res.status})`);
    }

    pkgImportState.busy = false;
    pkgImportState.token = null;
    closePackageImportModal(false);

    showToast(
      `패키지 가져오기 완료 (신규 ${data.new_imported_papers || 0}편 · 병합 ${data.merged_duplicate_papers || 0}편 · 건너뜀 ${data.skipped_duplicate_papers || 0}편)`,
      'success'
    );
    if (typeof loadPapers === 'function') await loadPapers();
    if (typeof loadCollections === 'function') await loadCollections();
    if (typeof loadStats === 'function') await loadStats();
    if (typeof loadBackups === 'function') loadBackups();
  } catch (err) {
    pkgImportState.busy = false;
    if (btnCommit) btnCommit.disabled = false;
    updatePackageSelectionUI();
    showToast((err && err.message) ? err.message : '패키지 가져오기 중 오류 발생', 'error');
  }
}
