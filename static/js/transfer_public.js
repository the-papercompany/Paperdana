(function () {
  'use strict';

  function extractToken() {
    const m = window.location.pathname.match(/^\/transfer\/([A-Za-z0-9_-]{16,64})\/?$/);
    return m ? m[1] : '';
  }

  function formatBytes(bytes) {
    const n = Number(bytes || 0);
    if (!Number.isFinite(n) || n <= 0) return '0 KB';
    if (n < 1024 * 1024) return `${Math.max(1, Math.round(n / 1024))} KB`;
    return `${(n / (1024 * 1024)).toFixed(1)} MB`;
  }

  function supportsFileShare() {
    return Boolean(typeof navigator !== 'undefined' && typeof navigator.share === 'function' && typeof navigator.canShare === 'function');
  }

  async function sharePdfFile(url, filename, title) {
    const res = await fetch(url, { credentials: 'omit' });
    if (!res.ok) throw new Error('파일을 불러오지 못했습니다.');
    const blob = await res.blob();
    const file = new File([blob], filename || 'paper.pdf', { type: 'application/pdf' });
    if (navigator.canShare && navigator.canShare({ files: [file] })) {
      await navigator.share({
        title: title || filename || 'Paperdana PDF',
        files: [file],
      });
      return true;
    }
    return false;
  }

  function renderIcon(name, size) {
    if (typeof window.lucideIcon === 'function') {
      return window.lucideIcon(name, `width="${size}" height="${size}"`);
    }
    return '';
  }

  function showError(msg) {
    const rec = document.getElementById('transferReceiveSection');
    const up = document.getElementById('transferUploadSection');
    const errCard = document.getElementById('transferErrorCard');
    const errText = document.getElementById('transferErrorText');
    const meta = document.getElementById('transferSessionMeta');
    if (rec) rec.hidden = true;
    if (up) up.hidden = true;
    if (errCard) errCard.hidden = false;
    if (errText && msg) errText.textContent = msg;
    if (meta) meta.textContent = '세션 종료됨';
  }

  async function init() {
    const token = extractToken();
    if (!token) {
      showError('유효하지 않은 전송 주소입니다.');
      return;
    }

    let info = null;
    try {
      const res = await fetch(`/api/transfer/public/${encodeURIComponent(token)}/info`, { credentials: 'omit' });
      if (!res.ok) {
        showError('전송 세션이 만료되었거나 종료되었습니다.');
        return;
      }
      info = await res.json();
    } catch (_) {
      showError('PC 서버에 연결할 수 없습니다. 같은 Wi-Fi인지 확인해 주세요.');
      return;
    }

    const metaEl = document.getElementById('transferSessionMeta');
    const mins = Math.max(1, Math.ceil((Number(info.remaining_sec) || 0) / 60));
    if (metaEl) {
      metaEl.textContent = `${info.library_name || 'Paperdana'} · 남은 시간 약 ${mins}분`;
    }

    const files = Array.isArray(info.files) ? info.files : [];
    const recSec = document.getElementById('transferReceiveSection');
    const titleEl = document.getElementById('transferBundleTitle');
    const zipBtn = document.getElementById('btnTransferDownloadZip');
    const listEl = document.getElementById('transferFileList');

    if (files.length > 0 && recSec && listEl) {
      recSec.hidden = false;
      if (titleEl) {
        titleEl.textContent = `${info.bundle_label || '논문'} (${files.length}편)`;
      }
      if (zipBtn && files.length > 1) {
        zipBtn.href = `/api/transfer/public/${encodeURIComponent(token)}/zip`;
        zipBtn.hidden = false;
      }

      const canShare = supportsFileShare();
      listEl.innerHTML = '';
      files.forEach((f) => {
        const dlUrl = `/api/transfer/public/${encodeURIComponent(token)}/files/${encodeURIComponent(String(f.paper_id))}`;
        const row = document.createElement('div');
        row.className = 'transfer-file-row';

        const infoDiv = document.createElement('div');
        infoDiv.className = 'transfer-file-info';

        const tDiv = document.createElement('div');
        tDiv.className = 'transfer-file-title';
        tDiv.textContent = f.title || f.filename;

        const subDiv = document.createElement('div');
        subDiv.className = 'transfer-file-sub';
        const metaParts = [];
        if (f.authors) metaParts.push(f.authors);
        if (f.year) metaParts.push(f.year);
        metaParts.push(formatBytes(f.file_size));
        subDiv.textContent = metaParts.join(' · ');

        infoDiv.appendChild(tDiv);
        infoDiv.appendChild(subDiv);

        const actDiv = document.createElement('div');
        actDiv.className = 'transfer-file-actions';

        if (canShare) {
          const shareBtn = document.createElement('button');
          shareBtn.type = 'button';
          shareBtn.className = 'transfer-btn transfer-btn-primary';
          shareBtn.innerHTML = `${renderIcon('share-2', 14)}<span>공유</span>`;
          shareBtn.addEventListener('click', async () => {
            shareBtn.disabled = true;
            try {
              const shared = await sharePdfFile(dlUrl, f.filename, f.title);
              if (!shared) window.location.href = dlUrl;
            } catch (err) {
              if (!err || err.name !== 'AbortError') {
                window.location.href = dlUrl;
              }
            } finally {
              shareBtn.disabled = false;
            }
          });
          actDiv.appendChild(shareBtn);
        }

        const dlLink = document.createElement('a');
        dlLink.className = canShare ? 'transfer-btn transfer-btn-secondary' : 'transfer-btn transfer-btn-primary';
        dlLink.href = dlUrl;
        dlLink.download = f.filename || 'paper.pdf';
        dlLink.innerHTML = `${renderIcon('download', 14)}<span>저장</span>`;
        actDiv.appendChild(dlLink);

        row.appendChild(infoDiv);
        row.appendChild(actDiv);
        listEl.appendChild(row);
      });
    }

    const upSec = document.getElementById('transferUploadSection');
    const upInput = document.getElementById('transferUploadInput');
    const upStatus = document.getElementById('transferUploadStatus');
    if (info.allow_upload && upSec && upInput) {
      upSec.hidden = false;
      upInput.addEventListener('change', async () => {
        const picked = Array.from(upInput.files || []).filter((f) => f && f.name && f.name.toLowerCase().endsWith('.pdf'));
        if (!picked.length) return;
        if (upStatus) {
          upStatus.hidden = false;
          upStatus.className = 'transfer-upload-status';
          upStatus.textContent = `PDF ${picked.length}편을 PC로 보내는 중...`;
        }
        const fd = new FormData();
        picked.forEach((f) => fd.append('files', f));
        try {
          const res = await fetch(`/api/transfer/public/${encodeURIComponent(token)}/upload`, {
            method: 'POST',
            body: fd,
          });
          const data = await res.json().catch(() => ({}));
          if (res.ok && data.ok) {
            if (upStatus) {
              upStatus.className = 'transfer-upload-status is-success';
              upStatus.textContent = `${data.message || `PDF ${picked.length}편을 보냈습니다.`} PC 화면에서 반영해 주세요.`;
            }
          } else {
            if (upStatus) {
              upStatus.className = 'transfer-upload-status is-error';
              upStatus.textContent = data.detail || '파일 전송에 실패했습니다.';
            }
          }
        } catch (_) {
          if (upStatus) {
            upStatus.className = 'transfer-upload-status is-error';
            upStatus.textContent = '전송 중 통신 오류가 발생했습니다.';
          }
        } finally {
          upInput.value = '';
        }
      });
    }

    if (typeof window.lucide !== 'undefined' && typeof window.lucide.createIcons === 'function') {
      window.lucide.createIcons();
    }
  }

  document.addEventListener('DOMContentLoaded', init);
})();
