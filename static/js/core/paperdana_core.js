/**
 * Paperdana Core Utility & Business Logic Library (paperdana_core.js)
 * Shared between Desktop (index.html) and Mobile (mobile.html) interfaces.
 * Provides unified normalization, formatting, marker logic, and collection icons.
 */

(function (global) {
  'use strict';

  const doc = global.document;

  // --- HTML & String Utilities ---
  function escapeHtml(str) {
    if (str === null || str === undefined) return '';
    return String(str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#039;');
  }

  // SEC-09 (261107): 외부 링크 href 속성 전용 검증기 — http(s):// 스킴만 허용하고 나머지는 '#' 반환
  function safeExternalHref(rawUrl) {
    if (rawUrl === null || rawUrl === undefined) return '#';
    const trimmed = String(rawUrl).replace(/[\u0000-\u0020]+/g, '').trim();
    if (!trimmed) return '#';
    if (/^https?:\/\//i.test(trimmed)) {
      return escapeHtml(String(rawUrl).trim());
    }
    return '#';
  }

  function formatFileSize(bytes) {
    if (!bytes || bytes === 0) return '0 B';
    const k = 1024;
    const sizes = ['B', 'KB', 'MB', 'GB'];
    const i = Math.floor(Math.log(bytes) / Math.log(k));
    return `${parseFloat((bytes / Math.pow(k, i)).toFixed(1))} ${sizes[i]}`;
  }

  function formatStorageBytes(bytes) {
    if (!bytes || bytes <= 0) return '0 B';
    const k = 1024;
    const sizes = ['B', 'KB', 'MB', 'GB', 'TB'];
    const i = Math.floor(Math.log(bytes) / Math.log(k));
    return `${(bytes / Math.pow(k, i)).toFixed(i >= 2 ? 1 : 0)} ${sizes[i]}`;
  }

  // withSeconds: true 로 호출하면 'YYYY-MM-DD HH:MM:SS' (초 포함)을 돌려준다.
  // 휴지통 삭제 일시처럼 초 단위가 필요한 곳에서만 사용하고, 기본값은 기존과 동일하다.
  function formatDateTimeString(dateStr, withSeconds = false) {
    if (!dateStr) return '-';
    try {
      let raw = String(dateStr).trim();
      // SQLite CURRENT_TIMESTAMP generates 'YYYY-MM-DD HH:MM:SS' in UTC without 'Z'.
      // If not ending with Z or offset, append 'Z' so browser treats it as UTC and shifts to local time.
      if (/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(raw)) {
        raw = raw.replace(' ', 'T') + 'Z';
      } else if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}$/.test(raw)) {
        raw += 'Z';
      }
      const d = new Date(raw);
      if (isNaN(d.getTime())) return dateStr;
      const y = d.getFullYear();
      const m = String(d.getMonth() + 1).padStart(2, '0');
      const day = String(d.getDate()).padStart(2, '0');
      const h = String(d.getHours()).padStart(2, '0');
      const min = String(d.getMinutes()).padStart(2, '0');
      if (withSeconds) {
        const sec = String(d.getSeconds()).padStart(2, '0');
        return `${y}-${m}-${day} ${h}:${min}:${sec}`;
      }
      return `${y}-${m}-${day} ${h}:${min}`;
    } catch (_) {
      return dateStr;
    }
  }

  // --- Journal & Metadata Normalization ---
  function cleanJournalNumber(val) {
    if (!val) return '';
    let s = String(val).trim();
    // Remove prefixes like Vol., No., and Korean suffixes like 제, 권, 호, 집
    s = s.replace(/^(vol|volume|no|number|issue)\.?\s*/i, '');
    s = s.replace(/[제권호집\s]/g, '');
    return s.trim();
  }

  function normalizeVolumeIssueJS(volume, issue, threshold = 7) {
    function cleanToken(val) {
      if (val === null || val === undefined) return '';
      let s = String(val).trim();
      if (!s || ['none', 'null', 'nan', '-'].includes(s.toLowerCase())) return '';
      s = s.replace(/^[vV]ol(?:ume)?\.?\s*/i, '');
      s = s.replace(/^[nN]o\.?\s*/i, '');
      s = s.replace(/^제\s*/, '');
      s = s.replace(/\s*(권|집|호|통권)\s*$/, '');
      s = s.replace(/[·•ㆍ,~～]/g, '-');
      s = s.replace(/\s*-\s*/g, '-');
      return s.trim();
    }

    function extractLeadInt(s) {
      if (!s) return null;
      const m = s.match(/^(\d+)/);
      return m ? parseInt(m[1], 10) : null;
    }

    let rawVol = volume !== null && volume !== undefined ? String(volume).trim() : '';
    let rawIssue = issue !== null && issue !== undefined ? String(issue).trim() : '';

    // Pre-split combined volume+issue in rawVol when rawIssue is empty
    // e.g. "15권 3호", "제15권 제3호", "Vol. 15 No. 3", "15(3)"
    if (rawVol && !rawIssue) {
      const mKo = rawVol.match(/^제?\s*(\d+)\s*(?:권|집)\s*[,]?\s*제?\s*(\d+(?:[-~·•ㆍ]\d+)?)\s*호$/);
      const mEn = rawVol.match(/^[vV]ol(?:ume)?\.?\s*(\d+)\s*[,]?\s*[nN]o\.?\s*(\d+(?:[-~·•ㆍ]\d+)?)$/);
      const mParen = rawVol.match(/^(\d+)\s*\(\s*(\d+(?:[-~·•ㆍ]\d+)?)\s*\)$/);
      const matched = mKo || mEn || mParen;
      if (matched) {
        rawVol = matched[1];
        rawIssue = matched[2];
      }
    }

    let v = cleanToken(rawVol);
    let i = cleanToken(rawIssue);
    if (v === '0') v = '';
    if (i === '0') i = '';

    const vInt = extractLeadInt(v);
    const iInt = extractLeadInt(i);

    // Rule 1: Vol=1 (더미 권수) & Issue >= threshold -> 통권으로 간주하여 권수 제거
    if (vInt === 1 && iInt !== null && iInt >= threshold) {
      v = '';
    }
    // Rule 2: Vol >= threshold & Issue 없음 -> 통권 호수로 전환
    else if (vInt !== null && vInt >= threshold && !i) {
      i = v;
      v = '';
    }
    // Rule 3: 권과 호가 동일하고 threshold 이상이면 중복 제거 후 통권 호수로 통일
    else if (v && i && v === i && vInt !== null && vInt >= threshold) {
      v = '';
    }

    let shortStr = '';
    let parenStr = '';
    let koStr = '';
    if (v && i) {
      shortStr = `${v}-${i}`;
      parenStr = `${v}(${i})`;
      koStr = `${v}권 ${i}호`;
    } else if (v && !i) {
      shortStr = v;
      parenStr = v;
      koStr = `${v}권`;
    } else if (!v && i) {
      shortStr = i;
      parenStr = i;
      koStr = `${i}호`;
    }
    return { volume: v, vol: v, issue: i, short: shortStr, paren: parenStr, ko: koStr, korean: koStr };
  }

  function formatJournalCite(journal, volume, issue) {
    const norm = normalizeVolumeIssueJS(volume, issue, 7);
    const numPart = norm.short || '';

    if (!journal || !String(journal).trim()) {
      return numPart;
    }

    let jName = String(journal).trim();
    jName = jName.replace(/^[『"']+|[』"']+$/g, '').trim();

    if (numPart) {
      return `${jName} ${numPart}`;
    }
    return jName;
  }

  /**
   * Returns card/list venue text: books/monographs show publisher (never series name in journal);
   * articles, book_chapter, and other items show journal_cite or formatted journal/volume/issue.
   */
  function formatCardVenue(paper) {
    if (!paper) return '';
    const dtype = String(paper.doc_type || '').trim().toLowerCase();
    if (dtype === 'book' || dtype === 'monograph') {
      return String(paper.publisher || '').trim();
    }
    return String(
      paper.journal_cite || formatJournalCite(paper.journal || '', paper.volume || '', paper.issue || '') || ''
    ).trim();
  }

  function formatBiblioYear(year, month) {
    if (!year || year === 'Unknown') {
      if (!month || month === 'Unknown') return '';
      return String(month).replace(/[월\s]/g, '').trim();
    }
    const cleanYear = String(year).replace(/[년\s]/g, '').trim();
    if (!cleanYear) return '';

    if (month && month !== 'Unknown') {
      const cleanMonth = String(month).replace(/[월\s]/g, '').trim();
      if (cleanMonth) {
        return `${cleanYear}. ${cleanMonth}`;
      }
    }
    return cleanYear;
  }

  // --- Markers Definitions & Helpers ---
  const DEFAULT_MARKER_LABELS = {
    star: '중요',
    heart: '즐겨찾기',
    circle: '완료',
    cross: '보류',
    check: '체크',
    memo: '간단 메모',
    attachment: '연결 문서',
    missing: '파일 오류',
    hidden: '숨긴 글',
    delete: '휴지통',
    trash: '휴지통'
  };

  const MARKER_NAMES = {
    star: '별',
    heart: '하트',
    circle: '원',
    cross: '엑스',
    check: '체크',
    memo: '간단 메모',
    attachment: '연결 문서',
    missing: '파일 오류',
    hidden: '숨긴 글',
    delete: '휴지통',
    trash: '휴지통'
  };

  function getMarkerDefaultLabel(type) {
    return DEFAULT_MARKER_LABELS[type] || '';
  }

  function getMarkerLabel(type, customLabels) {
    // If customLabels parameter is not provided, attempt to look up global state.settings
    const labels = customLabels || (global.state && global.state.settings && global.state.settings.marker_labels);
    if (labels && labels[type] !== undefined && labels[type] !== null && String(labels[type]).trim() !== '') {
      return String(labels[type]).trim();
    }
    return getMarkerDefaultLabel(type);
  }

  function getMarkerName(type) {
    return MARKER_NAMES[type] || type;
  }

  // --- Collection Icons & Helpers ---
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
    'book-marked': { label: '북마크 도서' },
    'book-open': { label: '펼친 책' },
    'notebook-text': { label: '노트' },
    'files': { label: '파일 묶음' },
    'file-text': { label: '문서' },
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
    if (typeof global.lucideIconLazy === 'function') {
      return global.lucideIconLazy(normalized, attrs);
    }
    if (typeof global.lucideIcon === 'function') {
      return global.lucideIcon(normalized, attrs);
    }
    if (typeof global.iconHtml === 'function') {
      return global.iconHtml(normalized, `class="lucide-icon ${extraClass}" width="${size}" height="${size}"`);
    }
    return `<i data-lucide="${normalized}" class="${extraClass}" width="${size}" height="${size}"></i>`;
  }

  // --- PDF.js Viewer Theme Helper (PLAN-261019-PDFJS §0-4 / §0-5) ---
  // PDF.js iframe 은 별도 문서라 부모 테마를 CSS 상속으로 받지 못한다.
  // 테마를 쿼리로 넘겨 서버가 <html data-pdf-theme="..."> 를 치환하도록 한다.
  // 값은 서버에서 화이트리스트로 검증되지만, 클라이언트에서도 정규화해
  // 불필요한 재요청·기본값 폴백을 줄인다.
  const PDFJS_THEME_MAP = {
    'light': 'light',
    'dark': 'dark'
  };

  const PDFJS_STYLE_MAP = {
    'solarized': 'solarized',
    'clean': 'clean',
    'obsidian': 'obsidian',
    'dana': 'dana',
    'latte': 'latte'
  };

  function getPdfThemeId() {
    try {
      const raw = document.documentElement.getAttribute('data-theme') || '';
      const normalized = String(raw).toLowerCase().includes('dark') ? 'dark' : 'light';
      return PDFJS_THEME_MAP[normalized] || 'light';
    } catch (_) {
      return 'light';
    }
  }

  function getPdfThemeStyleId() {
    try {
      const raw = document.documentElement.getAttribute('data-theme-style') || '';
      const normalized = String(raw).toLowerCase().trim();
      return PDFJS_STYLE_MAP[normalized] || 'latte';
    } catch (_) {
      return 'latte';
    }
  }

  // 2-9: 임베드 컨텍스트 화이트리스트. 서버(backend/main.py)와 값이 일치해야 한다.
  // mobile 은 mobile.html 이 자체 상단바를 그리므로 PDF.js 툴바를 숨긴다.
  const PDFJS_EMBED_MAP = {
    mobile: 'mobile'
  };

  function getStoredActiveLibraryId() {
    try {
      const sp = new URLSearchParams(global.location && global.location.search ? global.location.search : '');
      const qLib = (sp.get('lib') || '').trim();
      if (qLib) return qLib;
    } catch (_) {}
    try {
      const tabLib = (sessionStorage.getItem('paperdana_tab_lib_id') || '').trim();
      if (tabLib) return tabLib;
    } catch (_) {}
    try {
      return (localStorage.getItem('paperdana_active_lib_id') || '').trim();
    } catch (_) {
      return '';
    }
  }

  function setStoredActiveLibraryId(libId, libPath) {
    const id = String(libId || '').trim();
    const path = (libPath !== undefined && libPath !== null) ? String(libPath).trim() : null;
    try {
      if (id) sessionStorage.setItem('paperdana_tab_lib_id', id);
      else sessionStorage.removeItem('paperdana_tab_lib_id');
    } catch (_) {}
    try {
      if (id) localStorage.setItem('paperdana_active_lib_id', id);
    } catch (_) {}
    if (path !== null) {
      try {
        if (path) sessionStorage.setItem('paperdana_tab_lib_path', path);
        else sessionStorage.removeItem('paperdana_tab_lib_path');
      } catch (_) {}
      try {
        if (path) localStorage.setItem('paperdana_active_lib_path', path);
      } catch (_) {}
    }
  }

  function withLibParam(url, explicitLibId) {
    if (!url || typeof url !== 'string') return url;
    const libId = String(
      explicitLibId
      || (global.PaperdanaStore && typeof global.PaperdanaStore.getActiveLibraryId === 'function' ? global.PaperdanaStore.getActiveLibraryId() : '')
      || (global.state && global.state.activeLibraryId)
      || getStoredActiveLibraryId()
      || ''
    ).trim();
    if (!libId) return url;
    if (/[?&]lib=/.test(url)) return url;
    const hashIdx = url.indexOf('#');
    const base = hashIdx >= 0 ? url.slice(0, hashIdx) : url;
    const hash = hashIdx >= 0 ? url.slice(hashIdx) : '';
    const sep = base.includes('?') ? '&' : '?';
    return `${base}${sep}lib=${encodeURIComponent(libId)}${hash}`;
  }

  /**
   * PDF.js viewer.html URL 을 생성한다. 테마·캐시버스터·파일 경로를 한곳에서 조립해
   * 데스크톱(pdf_viewer.js)과 모바일(mobile.js)의 규칙이 어긋나지 않게 한다.
   * @param {string} fileApiUrl  /api/papers/{id}/view?... 형태의 PDF 스트림 URL
   * @param {{ cacheBust?: number|string, page?: number, embed?: string, libraryId?: string }} [options]
   * @returns {string}
   */
  function buildPdfJsViewerUrl(fileApiUrl, options) {
    const opts = options || {};
    const params = [];
    const activeLibId = String(
      opts.libraryId
      || (global.PaperdanaStore && typeof global.PaperdanaStore.getActiveLibraryId === 'function' ? global.PaperdanaStore.getActiveLibraryId() : '')
      || (global.state && global.state.activeLibraryId)
      || getStoredActiveLibraryId()
      || ''
    ).trim();
    const scopedFileUrl = withLibParam(fileApiUrl, activeLibId);
    if (opts.cacheBust !== undefined && opts.cacheBust !== null && opts.cacheBust !== '') {
      params.push(`v=${encodeURIComponent(opts.cacheBust)}`);
    }
    params.push(`file=${encodeURIComponent(scopedFileUrl)}`);
    if (activeLibId) {
      params.push(`lib=${encodeURIComponent(activeLibId)}`);
    }
    params.push(`paperdana_theme=${encodeURIComponent(getPdfThemeId())}`);
    params.push(`paperdana_style=${encodeURIComponent(getPdfThemeStyleId())}`);
    const embed = PDFJS_EMBED_MAP[opts.embed];
    if (embed) {
      params.push(`paperdana_embed=${encodeURIComponent(embed)}`);
    }
    if (opts.baseHash) {
      params.push(`base_hash=${encodeURIComponent(opts.baseHash)}`);
    }
    const isReadonlyPdf = (opts.readonly === true) || !hasCapability('upload_pdf');
    if (isReadonlyPdf) {
      params.push('paperdana_readonly=1');
    }
    let url = `/static/lib/pdfjs/web/viewer.html?${params.join('&')}`;
    // 해시: 쪽 이동 + (선택) 검색어 강조. PDF.js 6.4 는 #search=…&phrase=true 를 받아 모든 일치를 강조한다
    // (261108 PDF 인덱싱 계획 §7.4. 줄 끝에서 끊긴 한글 낱말은 PDF.js 한계로 강조에서 빠질 수 있다).
    const hashParts = [];
    if (opts.page && opts.page > 1) {
      hashParts.push(`page=${opts.page}`);
    }
    if (opts.search && String(opts.search).trim()) {
      // phrase 를 켜지 않는다: 여러 낱말이면 PDF.js 가 공백으로 나눈 낱말을 각각 강조한다
      hashParts.push(`search=${encodeURIComponent(String(opts.search).trim())}`);
    }
    if (hashParts.length) {
      url += `#${hashParts.join('&')}`;
    }
    return url;
  }

  // --- Visible Viewport Sync (--app-vh) ---
  /*
    목적: 100vh 는 주소창이 '숨겨진' 상태의 최대 높이(large viewport)다.
    모달이 열려 body 스크롤이 잠기면 주소창이 다시 보이므로, 실제 가시 영역은
    100vh 보다 주소창 높이만큼 작다. 그 차이를 CSS 가 알 방법이 없어
    상단바/툴바가 잘리고 버튼이 눌리지 않는 증상이 생긴다(구형 Chrome 은
    dvh 미지원이라 100dvh 폴백도 무효).

    해결: 실제 가시 높이를 px 로 측정해 --app-vh 에 1vh 상당 픽셀값을 넣는다.
    CSS 는 height: calc(var(--app-vh, 1vh) * 100) 로 참조한다.
    visualViewport 를 우선 쓰고, 미지원이면 내부 래퍼 폴백을 쓴다.
  */
  function syncVisibleViewportHeight() {
    const docEl = doc.documentElement;
    if (!docEl) return;

    let heightPx = 0;
    const vv = global.visualViewport;
    if (vv && vv.height > 0) {
      // visualViewport 는 핀치 줌 배율을 반영하므로 1배율일 때만 신뢰한다.
      const scale = vv.scale || 1;
      heightPx = scale > 1.01 ? global.innerHeight : vv.height;
    } else {
      heightPx = global.innerHeight;
    }
    if (!heightPx || heightPx <= 0) return;

    docEl.style.setProperty('--app-vh', `${heightPx * 0.01}px`);
  }

  let viewportSyncBound = false;
  function installVisibleViewportSync() {
    if (viewportSyncBound) {
      syncVisibleViewportHeight();
      return;
    }
    viewportSyncBound = true;
    syncVisibleViewportHeight();

    global.addEventListener('resize', syncVisibleViewportHeight, { passive: true });
    global.addEventListener('orientationchange', syncVisibleViewportHeight, { passive: true });
    if (global.visualViewport) {
      global.visualViewport.addEventListener('resize', syncVisibleViewportHeight, { passive: true });
      global.visualViewport.addEventListener('scroll', syncVisibleViewportHeight, { passive: true });
    }
    if (doc.readyState === 'loading') {
      doc.addEventListener('DOMContentLoaded', syncVisibleViewportHeight, { once: true });
    }
    // 주소창 접힘/펼침은 resize 보다 늦게 반영되는 경우가 있어 한 번 더 보정한다.
    global.setTimeout(syncVisibleViewportHeight, 120);
    global.addEventListener('load', syncVisibleViewportHeight, { once: true });
  }

  installVisibleViewportSync();

  // 기기(브라우저)별 localStorage 에만 저장되는 표시/UI 설정 키 목록.
  // backend/db/system_repo.py 의 DEVICE_SCOPED_SETTING_KEYS 와 동기화 유지.
  const DEVICE_SCOPED_SETTING_KEYS = Object.freeze([
    'theme', 'theme_style', 'theme_style_light', 'theme_style_dark',
    'card_size', 'thumbnail_height', 'view_layout',
    'default_sort', 'invert_dark_thumbnails', 'card_display',
    'background_texture', 'detail_content_width',
    'list_width', 'list_row_height', 'sheet_width'
  ]);
  const _DEVICE_SCOPED_SETTING_SET = new Set(DEVICE_SCOPED_SETTING_KEYS);

  // 본체 PC(WebView2 창 ↔ 로컬 브라우저 탭) 간 공유되는 localStorage 표시 설정 키 목록.
  // backend/host_display_prefs.py 의 HOST_DISPLAY_PREF_KEYS 와 동기화 유지.
  const HOST_DISPLAY_PREF_KEYS = Object.freeze([
    'paperdana_theme',
    'paperdana_theme_style',
    'paperdana_theme_style_light',
    'paperdana_theme_style_dark',
    'paperdana_card_size',
    'paperdana_thumbnail_height',
    'paperdana_view_layout',
    'paperdana_default_sort',
    'paperdana_dark_thumbnail_invert',
    'paperdana_marker_palette',
    'paperdana_card_display',
    'paperdana_bg_texture',
    'paperdana_bg_texture_last_active',
    'paperdana_bg_texture_scope_off',
    'paperdana_bg_texture_strength',
    'paperdana_detail_content_width',
    'paperdana_list_width',
    'paperdana_sheet_width',
    'paperdana_list_row_height',
    'paperdana_mini_rail',
    'paperdana_mini_rail_btn',
    'paperdana_sheet_columns',
    'paperdana_right_sidebar_full_w',
    'pd_rail_button_settings',
    'pd_rail_lower_buttons',
    'paperdana_topbar_mode',
    'paperdana_tabbar_hidden',
    'paperdana_tabbar_label_mode',
    'paperdana_brand_wordmark',
    'paperdana_library_radius',
    'paperdana_reader_auto_notes',
    'paperdana_shelf_dblclick_action',
    'paperdana_autotag_pdf_citation',
    'paperdana_shortcut_edit_meta_m',
    'paperdana_swap_citation_shortcuts'
  ]);
  const _HOST_DISPLAY_PREF_SET = new Set(HOST_DISPLAY_PREF_KEYS);

  function isHostDisplayPrefKey(key) {
    return typeof key === 'string' && _HOST_DISPLAY_PREF_SET.has(key);
  }

  function collectLocalDisplayPrefs(storageObj) {
    const store = storageObj || (typeof localStorage !== 'undefined' ? localStorage : null);
    const out = {};
    if (!store) return out;
    for (const k of HOST_DISPLAY_PREF_KEYS) {
      try {
        const val = store.getItem(k);
        if (val !== null) out[k] = val;
      } catch (_) { }
    }
    return out;
  }

  function stripDeviceScopedSettings(patchObj) {
    if (!patchObj || typeof patchObj !== 'object') return {};
    const serverPatch = {};
    for (const [k, v] of Object.entries(patchObj)) {
      if (!_DEVICE_SCOPED_SETTING_SET.has(k)) {
        serverPatch[k] = v;
      }
    }
    return serverPatch;
  }

  function isDeviceScopedSettingsPatch(patchObj) {
    if (!patchObj || typeof patchObj !== 'object') return false;
    const keys = Object.keys(patchObj);
    return keys.length > 0 && keys.every(k => _DEVICE_SCOPED_SETTING_SET.has(k));
  }

  // 서재 전환 시 브라우저 뒤로가기/앞으로가기 히스토리 혼선을 막기 위한 탭 세션 세대(epoch) 관리
  const VAULT_HISTORY_EPOCH_KEY = 'paperdana_vault_epoch';
  function getVaultHistoryEpoch() {
    try {
      let ep = sessionStorage.getItem(VAULT_HISTORY_EPOCH_KEY);
      if (!ep) {
        ep = '1';
        sessionStorage.setItem(VAULT_HISTORY_EPOCH_KEY, ep);
      }
      return ep;
    } catch (_) {
      return '1';
    }
  }
  function bumpVaultHistoryEpoch() {
    try {
      const next = String((parseInt(getVaultHistoryEpoch(), 10) || 1) + 1);
      sessionStorage.setItem(VAULT_HISTORY_EPOCH_KEY, next);
      return next;
    } catch (_) {
      return '1';
    }
  }
  function tagHistoryState(stateObj) {
    return Object.assign({}, stateObj || {}, {
      vaultEpoch: getVaultHistoryEpoch(),
      libraryId: getStoredActiveLibraryId()
    });
  }

  // --- Namespace Export ---
  const PaperdanaCore = {
    DEVICE_SCOPED_SETTING_KEYS,
    HOST_DISPLAY_PREF_KEYS,
    isHostDisplayPrefKey,
    collectLocalDisplayPrefs,
    stripDeviceScopedSettings,
    isDeviceScopedSettingsPatch,
    getVaultHistoryEpoch,
    bumpVaultHistoryEpoch,
    tagHistoryState,
    escapeHtml,
    safeExternalHref,
    formatFileSize,
    formatStorageBytes,
    formatDateTimeString,
    cleanJournalNumber,
    normalizeVolumeIssueJS,
    formatJournalCite,
    formatCardVenue,
    formatBiblioYear,
    DEFAULT_MARKER_LABELS,
    MARKER_NAMES,
    getMarkerDefaultLabel,
    getMarkerLabel,
    getMarkerName,
    COLLECTION_ICONS,
    LEGACY_COLLECTION_ICON_MAP,
    normalizeCollectionIcon,
    renderCollectionIconHtml,
    getPdfThemeId,
    getPdfThemeStyleId,
    buildPdfJsViewerUrl,
    syncVisibleViewportHeight,
    installVisibleViewportSync,
    getStoredAdminToken: function () {
      try {
        // H-01: 과거 버전이 localStorage에 남긴 토큰을 발견 즉시 파기하고 sessionStorage만 사용
        try { localStorage.removeItem('paperdana_admin_token'); } catch (_) {}
        return sessionStorage.getItem('paperdana_admin_token') || '';
      } catch (_) {
        return '';
      }
    },
    setStoredAdminToken: function (token) {
      try {
        if (token) {
          sessionStorage.setItem('paperdana_admin_token', token);
        } else {
          sessionStorage.removeItem('paperdana_admin_token');
        }
        // H-01: 어떤 경로로도 localStorage에 쓰지 않는다. 잔존 값도 함께 청소.
        try { localStorage.removeItem('paperdana_admin_token'); } catch (_) {}
      } catch (_) {}
    },
    // 261107 D-2: 원격 잠금(REMOTE_LOCKED) 안내 — 요청이 여러 개 동시에 막혀도 30초에 한 번만 띄운다.
    _remoteLockedNotifiedAt: 0,
    notifyRemoteLocked: function (_detail) {
      const now = Date.now();
      if (now - PaperdanaCore._remoteLockedNotifiedAt < 30000) return;
      PaperdanaCore._remoteLockedNotifiedAt = now;
      const msg = '원격 접속 잠김: 서버 PC의 권한 설정에서 관리자 키를 설정하세요';
      if (typeof global.showToast === 'function') {
        global.showToast(msg, 'warning', 8000);
      } else {
        try { global.alert(msg); } catch (_) {}
      }
    },
    getOrCreateDeviceId: function () {
      try {
        var id = localStorage.getItem('paperdana_device_id');
        if (!id || typeof id !== 'string' || !id.startsWith('dev_')) {
          id = 'dev_' + Math.random().toString(36).substring(2, 10) + Math.random().toString(36).substring(2, 6);
          localStorage.setItem('paperdana_device_id', id);
        }
        return id;
      } catch (_) {
        return 'dev_' + Math.random().toString(36).substring(2, 10);
      }
    },
    _fetchInterceptors: [],
    registerFetchInterceptor: function (interceptor) {
      if (!interceptor || typeof interceptor !== 'object') return;
      const list = PaperdanaCore._fetchInterceptors;
      if (interceptor.name) {
        const idx = list.findIndex(item => item && item.name === interceptor.name);
        if (idx >= 0) {
          list[idx] = interceptor;
          return;
        }
      }
      list.push(interceptor);
    },
    getFetchInterceptors: function () {
      return PaperdanaCore._fetchInterceptors.slice();
    }
  };

  // --- Unified API Fetch Pipeline (FE-02, 261107) ---
  // window.fetch 는 이 파일에서 단 한 번만 감싼다.
  // Request 객체와 init.headers(Headers / Array / Object)를 단일 헤더 맵으로 병합하여
  // 계층 간 헤더 유실(FE-14)을 방지하고, 도메인 모듈은 registerFetchInterceptor 로 참여한다.
  const nativeFetch = global.fetch;
  let activeAuthPromise = null;

  function mergeHeadersIntoMap(target, source) {
    if (!source) return target;
    if (typeof Headers !== 'undefined' && source instanceof Headers) {
      source.forEach((v, k) => { target[k] = v; });
    } else if (Array.isArray(source)) {
      for (const pair of source) {
        if (Array.isArray(pair) && pair.length >= 2) target[pair[0]] = pair[1];
      }
    } else if (typeof source === 'object') {
      Object.assign(target, source);
    }
    return target;
  }

  function isSameOriginApiUrl(urlStr) {
    if (typeof urlStr !== 'string' || !urlStr) return false;
    const origin = (typeof global.location === 'object' && global.location && global.location.origin)
      ? global.location.origin
      : '';
    if (!origin) {
      return urlStr.startsWith('/api/');
    }
    try {
      const parsed = new URL(urlStr, origin);
      return parsed.origin === origin && parsed.pathname.startsWith('/api/');
    } catch (_) {
      return false;
    }
  }

  function resolveSameOriginApiPathname(urlStr) {
    if (!isSameOriginApiUrl(urlStr)) return '';
    const origin = (typeof global.location === 'object' && global.location && global.location.origin)
      ? global.location.origin
      : 'http://localhost';
    try {
      return new URL(urlStr, origin).pathname;
    } catch (_) {
      return '';
    }
  }

  function dispatchNativeFetch(input, opts, headers) {
    if (typeof Request !== 'undefined' && input instanceof Request) {
      const mergedInit = { ...opts, headers };
      return nativeFetch.call(global, new Request(input, mergedInit));
    }
    return nativeFetch.call(global, input, { ...opts, headers });
  }

  global.paperdanaFetch = async function (input, init) {
    const opts = init ? { ...init } : {};
    const headers = {};
    if (typeof Request !== 'undefined' && input instanceof Request && input.headers) {
      mergeHeadersIntoMap(headers, input.headers);
    }
    mergeHeadersIntoMap(headers, opts.headers);
    opts.headers = headers;

    const urlStr = typeof input === 'string' ? input : (input && input.url ? input.url : '');
    const method = (opts.method ? opts.method : (input && input.method ? input.method : 'GET')).toUpperCase();
    const isApiReq = isSameOriginApiUrl(urlStr);
    const apiPathname = isApiReq ? resolveSameOriginApiPathname(urlStr) : '';

    // Built-in Stage 1: Auth & Device-Id headers (strictly same-origin /api/* only)
    if (isApiReq) {
      const token = PaperdanaCore.getStoredAdminToken();
      if (token && !headers['Authorization'] && !headers['authorization']) {
        headers['Authorization'] = `Bearer ${token}`;
      }
      if (!headers['X-Paperdana-Device-Id']) {
        headers['X-Paperdana-Device-Id'] = PaperdanaCore.getOrCreateDeviceId();
      }
      // Built-in Stage 2: Client Instance ID for mutating API requests
      if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(method) && global.CLIENT_INSTANCE_ID && !headers['X-Paperdana-Client-Id']) {
        headers['X-Paperdana-Client-Id'] = global.CLIENT_INSTANCE_ID;
      }
    }

    const ctx = { url: urlStr, pathname: apiPathname, method, isApiReq, headers, input, init: opts };
    for (const interceptor of PaperdanaCore._fetchInterceptors) {
      if (interceptor && typeof interceptor.onRequest === 'function') {
        try {
          interceptor.onRequest(ctx);
        } catch (_) {}
      }
    }

    // Clone Request before first dispatch so a 401 retry never fails on an already-used body
    let retryInput = input;
    if (isApiReq && typeof Request !== 'undefined' && input instanceof Request) {
      try {
        retryInput = input.clone();
      } catch (_) {
        retryInput = input;
      }
    }

    let response;
    try {
      response = await dispatchNativeFetch(input, opts, headers);
    } catch (err) {
      for (const interceptor of PaperdanaCore._fetchInterceptors) {
        if (interceptor && typeof interceptor.onError === 'function') {
          try {
            interceptor.onError(err, ctx);
          } catch (_) {}
        }
      }
      throw err;
    }

    // Built-in Response Stage: Intercept 401 Unauthorized for same-origin API requests only
    const isAuthEndpoint = apiPathname === '/api/auth/login' || apiPathname === '/api/auth/status';
    if (isApiReq && !isAuthEndpoint && response.status === 401) {
      // 261107 D-2: 서버에 접속 비밀번호가 없어 원격 접속이 잠긴 경우(REMOTE_LOCKED)에는
      // 입력할 비밀번호 자체가 없으므로 인증 모달 대신 안내만 한 번 띄운다.
      let lockedJson = null;
      try {
        const lockedClone = response.clone();
        const maybeJson = await lockedClone.json();
        if (maybeJson && maybeJson.error_code === 'REMOTE_LOCKED') lockedJson = maybeJson;
      } catch (_) {}
      if (lockedJson) {
        try { response._authPrompted = true; } catch (_) {}
        PaperdanaCore.notifyRemoteLocked(lockedJson.detail);
        return response;
      }
      if (typeof global.promptAdminAuthModal === 'function') {
        try { response._authPrompted = true; } catch (_) {}
        if (!activeAuthPromise) {
          activeAuthPromise = (async () => {
            let customPrompt = {};
            try {
              const clone = response.clone();
              const errJson = await clone.json();
              if (errJson && errJson.error_code === 'SESSION_REVOKED') {
                customPrompt = {
                  title: '연결 세션 해제됨',
                  desc: '다른 기기에서 이 기기의 연결을 해제했습니다. 계속 작업하려면 접속 비밀번호를 다시 입력해주세요.'
                };
              }
            } catch (_) {}

            PaperdanaCore.setStoredAdminToken('');
            return await global.promptAdminAuthModal(customPrompt);
          })().finally(() => {
            activeAuthPromise = null;
          });
        }
        try {
          const verifiedToken = await activeAuthPromise;
          if (verifiedToken) {
            delete headers['authorization'];
            headers['Authorization'] = `Bearer ${verifiedToken}`;
            response = await dispatchNativeFetch(retryInput, opts, headers);
          }
        } catch (_) {
          return response;
        }
      }
    }

    for (const interceptor of PaperdanaCore._fetchInterceptors) {
      if (interceptor && typeof interceptor.onResponse === 'function') {
        try {
          await interceptor.onResponse(response, ctx);
        } catch (_) {}
      }
    }

    return response;
  };

  // Override window.fetch once with paperdanaFetch (FE-02)
  global.fetch = global.paperdanaFetch;

  // --- Immediate PWA Service Worker Registration (Desktop & Mobile Early Boot) ---
  // Android Chrome requires an active Service Worker before evaluating WebAPK installability.
  // Registering inside initApp() after async network calls or only in mobile.js fails when
  // auth modal blocks initApp or when Android Chrome is in "Desktop site" mode.
  try {
    if (global.navigator && 'serviceWorker' in global.navigator) {
      global.navigator.serviceWorker.register('/sw.js', { scope: '/' }).catch(() => {});
    }
  } catch (_) {}

  // --- Remote Access Mode Notice (261107 D-2) ---
  // 원격 잠금 상태면 안내한다. 서버 PC 로컬 접속(is_local)은 표시하지 않는다.
  async function checkRemoteAccessModeOnce() {
    try {
      const res = await nativeFetch.call(global, '/api/auth/status', { headers: { 'X-Paperdana-Device-Id': PaperdanaCore.getOrCreateDeviceId() } });
      if (!res.ok) return;
      const st = await res.json();
      if (!st || st.is_local) return;
      if (st.remote_locked) {
        PaperdanaCore.notifyRemoteLocked(st.detail);
      }
    } catch (_) {}
  }
  if (doc && doc.readyState === 'loading') {
    doc.addEventListener('DOMContentLoaded', () => { setTimeout(checkRemoteAccessModeOnce, 800); });
  } else {
    setTimeout(checkRemoteAccessModeOnce, 800);
  }

  // Expose to window for modular access
  PaperdanaCore.handleUniversalBack = function() {
    // 1. 최상위 보안/확인/충돌 모달을 최우선으로 닫는다 (FE-P1-05)
    const auth = document.getElementById('adminAuthModal');
    if (auth && !auth.classList.contains('closed') && (auth.classList.contains('active') || (auth.style.display !== 'none' && auth.style.display !== '') || auth.classList.contains('bottom-sheet-modal'))) {
      if (typeof window.closeAdminAuthModal === 'function') { window.closeAdminAuthModal(null); return true; }
      const btnA = document.getElementById('btnCancelAdminAuth') || document.getElementById('btnCloseAdminAuthModal');
      if (btnA) { btnA.click(); return true; }
    }
    const topPrioritySelectors = [
      '#systemConfirmModal', '#editConflictModal', '#pdfConflictModal'
    ];
    for (let i = 0; i < topPrioritySelectors.length; i++) {
      const m = document.querySelector(topPrioritySelectors[i]);
      if (m && (m.classList.contains('active') || (m.style.display !== 'none' && m.style.display !== ''))) {
        const escEv = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true });
        document.dispatchEvent(escEv);
        if (escEv._modalDismissed) return true;
        const closeBtn = m.querySelector('.modal-actions-footer .btn-secondary, .modal-footer .btn-secondary, .modal-close-btn');
        if (closeBtn) { closeBtn.click(); return true; }
        return true;
      }
    }

    // 2. Edit Meta Modal (Single & Bulk — 리더 위에 열릴 수도 있음)
    const editMeta = document.getElementById('editMetaModal');
    if (editMeta && (editMeta.classList.contains('active') || (editMeta.style.display !== 'none' && editMeta.style.display !== ''))) {
      if (typeof window.requestCloseEditMetaModal === 'function') {
        window.requestCloseEditMetaModal();
        return true;
      }
      const cancelBtn = document.getElementById('cancelEditMetaBtn') || editMeta.querySelector('.modal-footer-actions .btn-secondary');
      if (cancelBtn) { cancelBtn.click(); return true; }
      if (typeof window.closeEditMetaModal === 'function') {
        window.closeEditMetaModal();
        return true;
      }
    }

    const bulkEditMeta = document.getElementById('bulkEditMetaModal');
    if (bulkEditMeta && (bulkEditMeta.classList.contains('active') || (bulkEditMeta.style.display !== 'none' && bulkEditMeta.style.display !== ''))) {
      if (typeof window.requestCloseBulkEditMetaModal === 'function') {
        window.requestCloseBulkEditMetaModal();
        return true;
      }
      const cancelBtn = document.getElementById('cancelBulkEditMetaBtn') || bulkEditMeta.querySelector('.modal-footer-actions .btn-secondary');
      if (cancelBtn) { cancelBtn.click(); return true; }
    }

    // 3. Mobile overlays (PDF Viewer & Bottom Sheet)
    const pdf = document.getElementById('pdfViewerModal');
    if (pdf && !pdf.classList.contains('closed')) {
      const btn = document.getElementById('btnClosePdf');
      if (btn) { btn.click(); return true; }
    }
    const sheet = document.getElementById('bottomSheetModal');
    if (sheet && !sheet.classList.contains('closed')) {
      const btnS = document.getElementById('btnCloseSheet');
      if (btnS) { btnS.click(); return true; }
    }

    // 4. Desktop active modals (설정/편집 모달은 리더보다 위거나 독립 모달)
    const modalSelectors = [
      '#remoteAccessConfigModal', '#settingsBundleExportModal', '#settingsBundleImportModal',
      '#libraryModalBackdrop', '#mergeVaultModal', '#transferPapersModal',
      '#modalPackageImport', '#modalBiblioImport', '#modalDuplicateHashes',
      '#modalConvertNotes', '#customCitationModal', '#customFilenameModal',
      '#bulkRenameModal',
      '#paperCollsModal', '#collectionModal', '#renameModal'
    ];
    for (let i = 0; i < modalSelectors.length; i++) {
      const m = document.querySelector(modalSelectors[i]);
      if (m && (m.classList.contains('active') || (m.style.display !== 'none' && m.style.display !== ''))) {
        const escEv = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true });
        document.dispatchEvent(escEv);
        if (escEv._modalDismissed) return true;
        const closeBtn = m.querySelector('.modal-actions-footer .btn-secondary, .modal-footer .btn-secondary, .modal-close-btn');
        if (closeBtn) { closeBtn.click(); return true; }
        return true;
      }
    }

    // 4. Any other generic open modal backdrops
    const openBackdrops = Array.from(document.querySelectorAll('.modal-backdrop')).filter((b) => {
      return b.classList.contains('active') || (b.style.display !== 'none' && b.style.display !== '');
    });
    if (openBackdrops.length > 0) {
      const topModal = openBackdrops[openBackdrops.length - 1];
      const closeBtn = topModal.querySelector('.modal-close-btn, .close-btn, [data-action="close"], .modal-footer-actions .btn-secondary, button.cancel-btn');
      if (closeBtn) { closeBtn.click(); return true; }
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      return true;
    }

    // 4-B. Desktop Help View
    const helpView = document.getElementById('helpView');
    if (helpView && helpView.style.display !== 'none') {
      if (typeof window.handleExitHelpView === 'function') {
        window.handleExitHelpView();
        return true;
      }
    }

    // 5. Desktop Detail View
    const detailView = document.getElementById('paperDetailView');
    if (detailView && detailView.style.display !== 'none') {
      const detailBack = document.getElementById('btnBackFromDetail');
      if (detailBack) {
        detailBack.click();
        return true;
      }
    }

    // 6. Desktop Settings View
    const settingsView = document.getElementById('settingsView');
    if (settingsView && settingsView.style.display !== 'none') {
      const settingsBack = document.getElementById('btnBackFromSettings');
      if (settingsBack) {
        settingsBack.click();
        return true;
      }
    }

    // 7. Desktop Add-ons View
    const addonsView = document.getElementById('addonsView');
    if (addonsView && addonsView.style.display !== 'none') {
      const addonsBack = document.getElementById('btnBackFromAddons');
      if (addonsBack) {
        addonsBack.click();
        return true;
      }
    }

    // 8. General Escape event fallback
    const handled = document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    return false;
  };

  // --------------------------------------------------------------------------
  // Shared Background Texture & Memo Search Helpers (CSS-P2-04: app.js + mobile.js)
  // --------------------------------------------------------------------------
  const TEXTURE_STORAGE_KEY = 'paperdana_bg_texture';
  const TEXTURE_LAST_ACTIVE_KEY = 'paperdana_bg_texture_last_active';
  const TEXTURE_SCOPE_STORAGE_KEY = 'paperdana_bg_texture_scope_off';
  const TEXTURE_STRENGTH_STORAGE_KEY = 'paperdana_bg_texture_strength';
  const TEXTURE_NONE = 'none';
  const TEXTURE_MULBERRY_PAPER = 'mulberry-paper';
  const TEXTURE_SOFT_PLASTER = 'soft-plaster';
  const TEXTURE_GRAY_TEXTURE = 'gray-texture';
  const TEXTURE_WHITE_PAPER = 'white-paper';
  const TEXTURE_PRESETS = [
    { value: TEXTURE_GRAY_TEXTURE, label: '잔결 종이' },
    { value: TEXTURE_WHITE_PAPER, label: '주름진 종이' },
    { value: TEXTURE_MULBERRY_PAPER, label: '닥나무 종이' },
    { value: TEXTURE_SOFT_PLASTER, label: '부드러운 석고' }
  ];
  const TEXTURE_VALID_VALUES = new Set([TEXTURE_NONE, ...TEXTURE_PRESETS.map(p => p.value)]);

  function normalizeTextureValue(value) {
    const v = value === 'paper' ? TEXTURE_MULBERRY_PAPER : value;
    return TEXTURE_VALID_VALUES.has(v) ? v : TEXTURE_NONE;
  }

  function isTextureEnabled(value) {
    return !!value && value !== TEXTURE_NONE;
  }

  const SEARCH_TOKEN_RE = /(?:[^\s"]+|"[^"]*")+/g;
  const MEMO_PREFIX_RE = /^(?:memo|notes?|n|메모):/i;
  const NON_MEMO_FIELD_PREFIX_RE = /^(?:keywords?|k|키워드|tags?|g|태그|authors?|a|저자|titles?|t|제목|years?|y|연도|년|journals?|j|학술지|저널|vol(?:ume)?|issue|number|no|v|권호|권|호|publisher|p|발행처|출판사|type|d|doc_type|유형|형태):/i;
  const SCOPE_PREFIX_TOKEN_RE = /^(?:meta|m|서지|body|b|본문|annot|annotation|anno|highlight|h|주석):/i;
  const BODY_OR_ANNOT_PREFIX_TOKEN_RE = /^(?:body|b|본문|annot|annotation|anno|highlight|h|주석):/i;
  const META_SCOPE_TOKEN_RE = /^(?:meta|m|서지):/i;
  const INDEX_STATUS_PREFIX_RE = /^(?:index|i|색인):/i;
  const SPECIAL_DIAG_TOKEN_RE = /^-?has:(?:num[-_]in[-_]journal|n-i-j)$/i;

  function _tokenizeSearch(query) {
    if (!query || typeof query !== 'string') return [];
    return query.trim().match(SEARCH_TOKEN_RE) || [];
  }

  function hasScopePrefix(query) {
    return _tokenizeSearch(query).some((raw) => SCOPE_PREFIX_TOKEN_RE.test(raw.trim()));
  }

  function hasBodyOrAnnotPrefix(query) {
    return _tokenizeSearch(query).some((raw) => BODY_OR_ANNOT_PREFIX_TOKEN_RE.test(raw.trim()));
  }

  function hasMetaOrFieldPrefix(query) {
    return _tokenizeSearch(query).some((raw) => {
      const t = raw.trim().toLowerCase();
      if (!t) return false;
      return MEMO_PREFIX_RE.test(t)
        || NON_MEMO_FIELD_PREFIX_RE.test(t)
        || META_SCOPE_TOKEN_RE.test(t)
        || INDEX_STATUS_PREFIX_RE.test(t)
        || SPECIAL_DIAG_TOKEN_RE.test(t);
    });
  }

  function getReaderHighlightTerms(query) {
    const out = [];
    for (const raw of _tokenizeSearch(query)) {
      const tLower = raw.trim().toLowerCase();
      if (!tLower) continue;
      if (MEMO_PREFIX_RE.test(tLower)
        || NON_MEMO_FIELD_PREFIX_RE.test(tLower)
        || INDEX_STATUS_PREFIX_RE.test(tLower)
        || SPECIAL_DIAG_TOKEN_RE.test(tLower)) {
        continue;
      }
      const clean = raw.trim().replace(SCOPE_PREFIX_TOKEN_RE, '').replace(/"/g, '').trim();
      if (clean) out.push(clean);
    }
    return out.join(' ');
  }

  function getMemoSearchTerms(query) {
    if (!query || typeof query !== 'string') return [];
    const trimmed = query.trim();
    if (!trimmed) return [];
    const tokens = trimmed.match(SEARCH_TOKEN_RE) || [];
    const terms = [];
    for (let token of tokens) {
      token = token.trim();
      if (!token) continue;
      const tLower = token.toLowerCase();
      const memoMatch = tLower.match(MEMO_PREFIX_RE);
      if (memoMatch) {
        const val = token.slice(memoMatch[0].length).replace(/^"+|"+$/g, '').trim();
        if (val) terms.push(val);
        continue;
      }
      if (NON_MEMO_FIELD_PREFIX_RE.test(tLower) || SPECIAL_DIAG_TOKEN_RE.test(tLower)) {
        continue;
      }
      const scopeMatch = tLower.match(SCOPE_PREFIX_TOKEN_RE);
      if (scopeMatch) {
        if (META_SCOPE_TOKEN_RE.test(scopeMatch[0])) {
          const val = token.slice(scopeMatch[0].length).replace(/^"+|"+$/g, '').trim();
          if (val) terms.push(val);
        }
        continue;
      }
      if (INDEX_STATUS_PREFIX_RE.test(tLower)) {
        continue;
      }
      const freeVal = token.replace(/^"+|"+$/g, '').trim();
      if (freeVal) terms.push(freeVal);
    }
    return terms;
  }

  function isMemoHit(paper, terms) {
    if (!paper) return false;
    if (paper.notes_hit !== undefined && paper.notes_hit !== null) {
      if (paper.notes_hit) return true;
    }
    if (!terms || !terms.length) return false;
    const notes = String(paper.notes || paper.notes_snippet || '').trim().toLowerCase();
    if (!notes) return false;
    const notesCompact = notes.replace(/\s+/g, '');
    return terms.some(t => {
      const cleanT = (t || '').trim().toLowerCase();
      if (!cleanT) return false;
      if (notes.includes(cleanT)) return true;
      const cleanTCompact = cleanT.replace(/\s+/g, '');
      return cleanTCompact.length > 0 && notesCompact.includes(cleanTCompact);
    });
  }

  function getMemoTooltipSnippet(text, terms) {
    if (!text) return '';
    const clean = String(text).trim().replace(/\r?\n+/g, ' ');
    if (!terms || !terms.length) {
      return clean.slice(0, 80) + (clean.length > 80 ? '...' : '');
    }
    const lower = clean.toLowerCase();
    let firstIdx = -1;
    let matchLen = 0;
    for (const t of terms) {
      const termClean = (t || '').trim().toLowerCase();
      if (!termClean) continue;
      const idx = lower.indexOf(termClean);
      if (idx !== -1 && (firstIdx === -1 || idx < firstIdx)) {
        firstIdx = idx;
        matchLen = termClean.length;
      }
    }
    if (firstIdx === -1 || firstIdx < 30) {
      return clean.slice(0, 80) + (clean.length > 80 ? '...' : '');
    }
    const start = Math.max(0, firstIdx - 20);
    const end = Math.min(clean.length, firstIdx + matchLen + 40);
    return (start > 0 ? '...' : '') + clean.slice(start, end) + (end < clean.length ? '...' : '');
  }

  // --------------------------------------------------------------------------
  // Metadata Search Highlighting, Smart Windowing (B) & Hidden Hit Chip (A)
  // --------------------------------------------------------------------------
  const BARE_SEARCH_OPS = new Set(['*', '-', '+', '~', '^', ':', '(', ')']);
  const HAS_PREFIX_TOKEN_RE = /^has:/i;
  const TYPE_PREFIX_TOKEN_RE = /^(?:type|d|doc_type|유형|형태):/i;
  const META_FIELD_PREFIX_RULES = [
    { key: 'keywords', re: /^(?:keywords?|k|키워드):/i },
    { key: 'tags', re: /^(?:tags?|g|태그):/i },
    { key: 'authors', re: /^(?:authors?|a|저자):/i },
    { key: 'title', re: /^(?:titles?|t|제목):/i },
    { key: 'year', re: /^(?:years?|y|연도|년):/i },
    { key: 'journal', re: /^(?:journals?|j|학술지|저널):/i },
    { key: 'volume', re: /^(?:vol(?:ume)?|issue|number|no|v|권호|권|호):/i },
    { key: 'publisher', re: /^(?:publisher|p|발행처|출판사):/i },
    { key: 'memo', re: /^(?:memo|notes?|n|메모):/i },
  ];

  function _pushUniqueTerm(arr, rawVal) {
    const clean = String(rawVal || '').replace(/^"+|"+$/g, '').trim();
    if (!clean || BARE_SEARCH_OPS.has(clean)) return;
    if (!arr.includes(clean)) arr.push(clean);
  }

  function parseMetaHighlightSpec(query) {
    const spec = {
      active: false,
      query: '',
      free: [],
      title: [],
      authors: [],
      year: [],
      journal: [],
      volume: [],
      publisher: [],
      keywords: [],
      tags: [],
      memo: [],
    };
    if (!query || typeof query !== 'string') return spec;
    const trimmed = query.trim();
    if (!trimmed) return spec;
    spec.query = trimmed;

    const tokens = trimmed.match(SEARCH_TOKEN_RE) || [];
    for (let rawToken of tokens) {
      const token = rawToken.trim();
      if (!token) continue;
      // Standalone uppercase OR operator
      if (token === 'OR') continue;
      // Negated tokens (-word, -a:foo, -has:...) are exclusions, never highlight
      if (token.startsWith('-') && token.length > 1) continue;

      const tLower = token.toLowerCase();
      if (
        SPECIAL_DIAG_TOKEN_RE.test(tLower)
        || HAS_PREFIX_TOKEN_RE.test(tLower)
        || TYPE_PREFIX_TOKEN_RE.test(tLower)
        || INDEX_STATUS_PREFIX_RE.test(tLower)
      ) {
        continue;
      }

      const scopeMatch = tLower.match(SCOPE_PREFIX_TOKEN_RE);
      if (scopeMatch) {
        if (META_SCOPE_TOKEN_RE.test(scopeMatch[0])) {
          _pushUniqueTerm(spec.free, token.slice(scopeMatch[0].length));
        }
        continue;
      }

      let matchedField = false;
      for (const rule of META_FIELD_PREFIX_RULES) {
        const m = tLower.match(rule.re);
        if (m) {
          _pushUniqueTerm(spec[rule.key], token.slice(m[0].length));
          matchedField = true;
          break;
        }
      }
      if (matchedField) continue;

      _pushUniqueTerm(spec.free, token);
    }

    spec.active = (
      spec.free.length > 0
      || spec.title.length > 0
      || spec.authors.length > 0
      || spec.year.length > 0
      || spec.journal.length > 0
      || spec.volume.length > 0
      || spec.publisher.length > 0
      || spec.keywords.length > 0
      || spec.tags.length > 0
      || spec.memo.length > 0
    );
    return spec;
  }

  function getMetaHighlightTerms(specOrQuery, fieldName) {
    const spec = (specOrQuery && typeof specOrQuery === 'object' && 'free' in specOrQuery)
      ? specOrQuery
      : parseMetaHighlightSpec(specOrQuery);
    if (!spec || !spec.active) return [];
    const combined = [];
    const addList = (list) => {
      if (!Array.isArray(list)) return;
      for (const item of list) {
        if (item && !combined.includes(item)) combined.push(item);
      }
    };
    switch (fieldName) {
      case 'title':
      case 'subtitle':
        addList(spec.free);
        addList(spec.title);
        break;
      case 'authors':
      case 'author':
        addList(spec.free);
        addList(spec.authors);
        break;
      case 'year':
        addList(spec.free);
        addList(spec.year);
        break;
      case 'journal':
        // Combined journal + volume/issue display (journalCite)
        addList(spec.free);
        addList(spec.journal);
        addList(spec.volume);
        break;
      case 'journal_name':
        addList(spec.free);
        addList(spec.journal);
        break;
      case 'volume':
      case 'volume_issue':
        addList(spec.free);
        addList(spec.volume);
        break;
      case 'publisher':
        addList(spec.free);
        addList(spec.publisher);
        break;
      case 'keywords':
        addList(spec.free);
        addList(spec.keywords);
        break;
      case 'tags':
        addList(spec.free);
        addList(spec.tags);
        break;
      case 'abstract':
      case 'filename':
        addList(spec.free);
        break;
      case 'memo':
      case 'notes':
        addList(spec.free);
        addList(spec.memo);
        break;
      default:
        addList(spec.free);
        break;
    }
    combined.sort((a, b) => b.length - a.length);
    return combined;
  }

  function _hasCjkChars(str) {
    return /[\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uac00-\ud7af\uf900-\ufaff]/.test(str);
  }

  function findSearchMatchRanges(text, terms) {
    if (!text || !terms || !terms.length) return [];
    const src = String(text);
    if (!src) return [];
    const lower = src.toLowerCase();
    const rawRanges = [];

    // Lazy-built space-stripped map for CJK space-insensitive matching (e.g. "조선후기" -> "조선 후기")
    let compactStr = null;
    let compactToOrig = null;
    const ensureCompactMap = () => {
      if (compactStr !== null) return;
      const chars = [];
      const map = [];
      for (let i = 0; i < src.length; i++) {
        const ch = src[i];
        if (/\s/.test(ch)) continue;
        const norm = (ch.normalize ? ch.normalize('NFKC') : ch).toLowerCase();
        for (let j = 0; j < norm.length; j++) {
          chars.push(norm[j]);
          map.push(i);
        }
      }
      compactStr = chars.join('');
      compactToOrig = map;
    };

    for (const rawTerm of terms) {
      const term = String(rawTerm || '').trim();
      if (!term) continue;
      const termLower = term.toLowerCase();
      let foundLiteral = false;
      let pos = 0;
      while (pos < lower.length) {
        const idx = lower.indexOf(termLower, pos);
        if (idx === -1) break;
        rawRanges.push([idx, idx + termLower.length]);
        foundLiteral = true;
        pos = idx + termLower.length;
      }
      if (!foundLiteral && (_hasCjkChars(term) || /\s/.test(term))) {
        const normTerm = (term.normalize ? term.normalize('NFKC') : term).toLowerCase().replace(/\s+/g, '');
        if (normTerm.length > 0) {
          ensureCompactMap();
          let cPos = 0;
          while (cPos < compactStr.length) {
            const cIdx = compactStr.indexOf(normTerm, cPos);
            if (cIdx === -1) break;
            const origStart = compactToOrig[cIdx];
            const origEnd = compactToOrig[cIdx + normTerm.length - 1] + 1;
            if (origStart !== undefined && origEnd !== undefined && origEnd > origStart) {
              rawRanges.push([origStart, origEnd]);
            }
            cPos = cIdx + normTerm.length;
          }
        }
      }
    }

    if (!rawRanges.length) return [];
    rawRanges.sort((a, b) => (a[0] - b[0]) || (b[1] - a[1]));
    const merged = [rawRanges[0]];
    for (let i = 1; i < rawRanges.length; i++) {
      const prev = merged[merged.length - 1];
      const cur = rawRanges[i];
      if (cur[0] <= prev[1]) {
        if (cur[1] > prev[1]) prev[1] = cur[1];
      } else {
        merged.push(cur);
      }
    }
    return merged;
  }

  function _renderRangesHtml(src, ranges) {
    if (!ranges || !ranges.length) return escapeHtml(src);
    let out = '';
    let cursor = 0;
    for (const [start, end] of ranges) {
      if (start > cursor) out += escapeHtml(src.slice(cursor, start));
      out += `<mark class="search-hit">${escapeHtml(src.slice(start, end))}</mark>`;
      cursor = end;
    }
    if (cursor < src.length) out += escapeHtml(src.slice(cursor));
    return out;
  }

  function highlightMetaTextHtml(text, terms) {
    const src = text === null || text === undefined ? '' : String(text);
    if (!src) return { html: '', hasHit: false, ranges: [] };
    if (!terms || !terms.length) return { html: escapeHtml(src), hasHit: false, ranges: [] };
    const ranges = findSearchMatchRanges(src, terms);
    if (!ranges.length) return { html: escapeHtml(src), hasHit: false, ranges: [] };
    return { html: _renderRangesHtml(src, ranges), hasHit: true, ranges };
  }

  function buildWindowedMetaHtml(text, terms, opts = {}) {
    const src = text === null || text === undefined ? '' : String(text);
    if (!src) return '';
    const leadChars = Number.isFinite(opts.leadChars) ? opts.leadChars : 10;
    const ranges = findSearchMatchRanges(src, terms);
    if (!ranges.length) return escapeHtml(src);
    const firstStart = ranges[0][0];
    if (firstStart <= leadChars) {
      return _renderRangesHtml(src, ranges);
    }
    let sliceStart = Math.max(0, firstStart - leadChars);
    // Avoid slicing in the middle of a short ASCII/Latin word when a space is nearby
    if (sliceStart > 0 && /[A-Za-z0-9]/.test(src[sliceStart - 1]) && /[A-Za-z0-9]/.test(src[sliceStart])) {
      const nextSpace = src.indexOf(' ', sliceStart);
      if (nextSpace !== -1 && nextSpace < firstStart && (nextSpace - sliceStart) <= 14) {
        sliceStart = nextSpace + 1;
      }
    }
    const sub = src.slice(sliceStart);
    const shifted = [];
    for (const [s, e] of ranges) {
      if (e <= sliceStart) continue;
      shifted.push([Math.max(0, s - sliceStart), e - sliceStart]);
    }
    return `…${_renderRangesHtml(sub, shifted)}`;
  }

  function _buildMetaTooltipSnippet(text, terms) {
    const clean = String(text || '').trim().replace(/\r?\n+/g, ' ').replace(/\s+/g, ' ');
    if (!clean) return '';
    const ranges = findSearchMatchRanges(clean, terms);
    if (!ranges.length) {
      return clean.slice(0, 80) + (clean.length > 80 ? '...' : '');
    }
    const [firstStart, firstEnd] = ranges[0];
    if (firstStart < 28 && clean.length <= 84) return clean;
    const start = Math.max(0, firstStart - 20);
    const end = Math.min(clean.length, firstEnd + 46);
    return (start > 0 ? '...' : '') + clean.slice(start, end) + (end < clean.length ? '...' : '');
  }

  const HIDDEN_META_FIELD_ORDER = [
    { key: 'subtitle', label: '부제' },
    { key: 'tags', label: '태그' },
    { key: 'keywords', label: '키워드' },
    { key: 'abstract', label: '초록' },
    { key: 'publisher', label: '발행처' },
    { key: 'filename', label: '파일명' },
  ];

  function _paperFieldTextForMatch(paper, fieldKey) {
    if (!paper) return '';
    switch (fieldKey) {
      case 'title':
        return String(paper.title || paper.filename || '').trim();
      case 'subtitle':
        return String(paper.subtitle || '').trim();
      case 'authors':
      case 'author': {
        const a = String(paper.authors || '').trim();
        return isUnknownAuthorValue(a) ? '' : a;
      }
      case 'year':
        return paper.year !== null && paper.year !== undefined ? String(paper.year).trim() : '';
      case 'journal':
        return formatCardVenue(paper) || String(paper.journal || '').trim();
      case 'journal_name':
        return String(paper.journal || '').trim();
      case 'volume':
      case 'volume_issue':
        return [paper.volume, paper.issue, paper.journal_issue].filter(Boolean).join(' ').trim();
      case 'publisher':
        return String(paper.publisher || '').trim();
      case 'keywords':
        return String(paper.keywords || '').trim();
      case 'tags':
        return String(paper.tags || '').trim();
      case 'abstract':
        return String(paper.abstract_hit_snippet || paper.abstract || '').trim();
      case 'filename':
        return String(paper.filename || '').trim();
      default:
        return '';
    }
  }

  function getHiddenMetaHitInfo(paper, specOrQuery, visibleFields) {
    if (!paper) return null;
    const spec = (specOrQuery && typeof specOrQuery === 'object' && 'free' in specOrQuery)
      ? specOrQuery
      : parseMetaHighlightSpec(specOrQuery);
    if (!spec || !spec.active) return null;

    const vis = new Set(Array.isArray(visibleFields) ? visibleFields : ['title', 'authors', 'year', 'journal']);
    // If title is missing, filename is displayed in the title slot
    const hasExplicitTitle = Boolean(paper.title && String(paper.title).trim());
    if (!hasExplicitTitle && vis.has('title')) {
      vis.add('filename');
    }
    // journalCite combines journal + volume/issue
    if (vis.has('journal')) {
      vis.add('volume');
    }

    // Fallback-only rule: if any visible bibliographic field already has a highlight, omit the hidden-hit chip
    for (const vf of vis) {
      const terms = getMetaHighlightTerms(spec, vf);
      if (!terms.length) continue;
      const val = _paperFieldTextForMatch(paper, vf);
      if (val && findSearchMatchRanges(val, terms).length > 0) {
        return null;
      }
    }

    const matched = [];
    for (const def of HIDDEN_META_FIELD_ORDER) {
      if (vis.has(def.key)) continue;
      const terms = getMetaHighlightTerms(spec, def.key);
      if (!terms.length) continue;
      const rawVal = _paperFieldTextForMatch(paper, def.key);
      if (!rawVal) continue;
      const hit = (def.key === 'abstract' && paper.abstract_hit_snippet)
        ? true
        : (findSearchMatchRanges(rawVal, terms).length > 0);
      if (hit) {
        const snippet = (def.key === 'abstract' && paper.abstract_hit_snippet)
          ? String(paper.abstract_hit_snippet).trim()
          : _buildMetaTooltipSnippet(rawVal, terms);
        matched.push({ key: def.key, label: def.label, snippet });
      }
    }

    if (!matched.length) return null;
    const labelsText = matched.map(m => m.label).join(' · ');
    const primary = matched[0];
    const tooltip = primary.snippet
      ? `${labelsText} (검색어 일치): ${primary.snippet}`
      : `${labelsText} (검색어 일치)`;

    return {
      fields: matched,
      primary,
      labelsText,
      tooltip,
    };
  }

  // Part B: Post-render overflow check & smart windowing (only when <mark> is clipped)
  function applySmartSearchWindowing(rootEl, specOrQuery) {
    if (!rootEl || typeof rootEl.querySelectorAll !== 'function') return;
    const spec = (specOrQuery && typeof specOrQuery === 'object' && 'free' in specOrQuery)
      ? specOrQuery
      : parseMetaHighlightSpec(specOrQuery);
    const nodes = rootEl.querySelectorAll('[data-meta-hl-raw]');
    if (!nodes.length) return;

    for (const el of nodes) {
      const rawText = el.getAttribute('data-meta-hl-raw');
      const fieldName = el.getAttribute('data-meta-hl-field') || 'title';
      if (!rawText) continue;

      const terms = spec && spec.active ? getMetaHighlightTerms(spec, fieldName) : [];
      if (!terms.length) {
        if (el.dataset.metaWindowed === '1') {
          el.textContent = rawText;
          delete el.dataset.metaWindowed;
        }
        continue;
      }

      // First ensure full highlighted HTML is in place to measure real clipping
      if (el.dataset.metaWindowed === '1') {
        el.innerHTML = highlightMetaTextHtml(rawText, terms).html;
        delete el.dataset.metaWindowed;
      }

      const firstMark = el.querySelector('mark.search-hit');
      if (!firstMark) continue;

      const elRect = el.getBoundingClientRect();
      if (!elRect || (elRect.width === 0 && elRect.height === 0)) continue;

      const isMultiline = el.getAttribute('data-meta-hl-multiline') === '1';
      const checkMarkClipped = (markNode) => {
        if (!markNode) return false;
        const r = markNode.getBoundingClientRect();
        if (isMultiline) {
          return el.scrollHeight > el.clientHeight + 2
            && (r.bottom > elRect.bottom + 2 || r.top >= elRect.bottom - 2);
        }
        return el.scrollWidth > el.clientWidth + 1
          && (r.right > elRect.right + 1 || r.left >= elRect.right - 2);
      };

      const isClipped = checkMarkClipped(firstMark);

      if (isClipped) {
        const ranges = findSearchMatchRanges(rawText, terms);
        const firstStart = ranges.length ? ranges[0][0] : 0;
        const firstEnd = ranges.length ? ranges[0][1] : 0;
        if (firstStart > 2) {
          const matchLen = Math.max(1, firstEnd - firstStart);
          const tailChars = Math.max(0, rawText.length - firstEnd);

          // Estimate real character capacity of this container so we trim only what is necessary
          let capacityChars;
          if (isMultiline) {
            const visRatio = Math.min(1, el.clientHeight / Math.max(1, el.scrollHeight));
            capacityChars = Math.max(14, Math.floor(rawText.length * visRatio));
          } else {
            const avgCharPx = el.scrollWidth / Math.max(1, rawText.length);
            capacityChars = Math.max(8, Math.floor(el.clientWidth / Math.max(4, avgCharPx)));
          }

          const desiredAfter = Math.min(
            tailChars,
            Math.max(4, Math.floor(capacityChars * (isMultiline ? 0.24 : 0.20)))
          );
          const safetyMargin = isMultiline ? 4 : 3;
          let leadChars = Math.min(
            firstStart - 2,
            Math.max(isMultiline ? 6 : 4, Math.floor(capacityChars - matchLen - desiredAfter - safetyMargin))
          );

          el.innerHTML = buildWindowedMetaHtml(rawText, terms, { leadChars });
          el.dataset.metaWindowed = '1';

          // Gently step down only if the <mark> is still clipped due to wide glyph variance
          for (let attempt = 0; attempt < 4; attempt++) {
            const curMark = el.querySelector('mark.search-hit');
            if (!checkMarkClipped(curMark) || leadChars <= 2) break;
            leadChars = Math.max(2, Math.floor(leadChars * 0.72));
            el.innerHTML = buildWindowedMetaHtml(rawText, terms, { leadChars });
          }

          if (!el.getAttribute('title') && !el.getAttribute('data-tooltip')) {
            el.setAttribute('title', rawText);
          }
        }
      }
    }
  }

  function highlightMetaDomText(containerEl, terms) {
    if (!containerEl || !terms || !terms.length || typeof document === 'undefined') return;
    const walker = document.createTreeWalker(
      containerEl,
      NodeFilter.SHOW_TEXT,
      {
        acceptNode(node) {
          if (!node.nodeValue || !node.nodeValue.trim()) return NodeFilter.FILTER_SKIP;
          const parent = node.parentElement;
          if (!parent) return NodeFilter.FILTER_SKIP;
          const tag = parent.tagName.toLowerCase();
          if (tag === 'script' || tag === 'style' || tag === 'textarea' || (tag === 'mark' && parent.classList.contains('search-hit'))) {
            return NodeFilter.FILTER_REJECT;
          }
          return NodeFilter.FILTER_ACCEPT;
        }
      }
    );
    const textNodes = [];
    let current;
    while ((current = walker.nextNode())) textNodes.push(current);

    for (const textNode of textNodes) {
      const val = textNode.nodeValue;
      const ranges = findSearchMatchRanges(val, terms);
      if (!ranges.length) continue;
      const frag = document.createDocumentFragment();
      let cursor = 0;
      for (const [start, end] of ranges) {
        if (start > cursor) frag.appendChild(document.createTextNode(val.slice(cursor, start)));
        const mark = document.createElement('mark');
        mark.className = 'search-hit';
        mark.textContent = val.slice(start, end);
        frag.appendChild(mark);
        cursor = end;
      }
      if (cursor < val.length) frag.appendChild(document.createTextNode(val.slice(cursor)));
      if (textNode.parentNode) textNode.parentNode.replaceChild(frag, textNode);
    }
  }

  function isUnknownAuthorValue(v) {
    const s = typeof v === 'string' ? v.trim() : '';
    return !s || s.toLowerCase() === 'unknown' || s === '저자 미상' || s === '(저자 미상)';
  }

  /** 세미콜론(;) 우선, 없으면 쉼표(,)로 복수 저자를 분리한다 (백엔드 citation_engine/filename_engine 규칙). */
  function splitAuthors(raw) {
    if (isUnknownAuthorValue(raw)) return [];
    const s = String(raw).trim();
    const parts = /[;；]/.test(s) ? s.split(/[;；]/) : s.split(/[,，]/);
    return parts.map(a => a.trim()).filter(a => !isUnknownAuthorValue(a));
  }

  /**
   * 통합 마크다운 렌더러 (간단 메모 · 애드온 README/CHANGELOG 공용).
   * HTML 이스케이프 후 코드/링크 토큰을 보호하고 인라인 서식·GFM 표·블록 요소를 렌더링합니다.
   */
  function renderMarkdown(md, options = {}) {
    const opts = {
      allowDeepLinks: false,
      httpsOnly: true,
      headingOffset: 0,
      hardLineBreaks: false,
      ulClass: '',
      olClass: '',
      wrapperClass: '',
      ...options,
    };

    // 1. Basic HTML Escaping for Security
    let text = escapeHtml(String(md || ''));

    // Placeholder token bank to protect code blocks and links from regexes (FE-15: per-call nonce)
    const tokens = [];
    const mdNonce = Math.random().toString(36).slice(2, 10);
    const mdTokenExactRe = new RegExp(`^\\x00MDTOKEN-${mdNonce}-\\d+\\x00$`);
    const mdTokenCaptureRe = new RegExp(`^(\\x00MDTOKEN-${mdNonce}-\\d+\\x00)$`);
    const mdTokenRestoreRe = new RegExp(`\\x00MDTOKEN-${mdNonce}-(\\d+)\\x00`, 'g');
    const stashToken = (htmlSnippet) => {
      const key = `\x00MDTOKEN-${mdNonce}-${tokens.length}\x00`;
      tokens.push(htmlSnippet);
      return key;
    };

    // 2. Fenced Code Blocks (```lang\ncode``` or ```code```)
    text = text.replace(/```([a-zA-Z0-9_\-#+]*)\r?\n([\s\S]*?)```/g, (match, lang, code) => {
      const langAttr = lang ? ` class="language-${lang.trim()}"` : '';
      return stashToken(`<pre><code${langAttr}>${code.trim()}</code></pre>`);
    });
    text = text.replace(/```([\s\S]*?)```/g, (match, code) => {
      return stashToken(`<pre><code>${code.trim()}</code></pre>`);
    });

    // 3. Inline Code (`code`)
    text = text.replace(/`([^`]+)`/g, (match, code) => {
      return stashToken(`<code>${code}</code>`);
    });

    // Helper for inline markdown parsing (Highlight, Bold+Italic, Bold, Italic, Underline, Strikethrough, Superscript)
    const parseInline = (str) => {
      let s = str;
      // Highlight: ==text==
      s = s.replace(/==([^=\n]+)==/g, '<mark class="md-highlight">$1</mark>');
      // Bold + Italic: ***text*** (must run before ** and *)
      s = s.replace(/\*\*\*([^*]+)\*\*\*/g, '<strong><em>$1</em></strong>');
      // Bold: **text** or __text__
      s = s.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
      s = s.replace(/__([^_]+)__/g, '<strong>$1</strong>');
      // Italic: *text* or _text_
      s = s.replace(/(^|[^*])\*([^*]+)\*/g, '$1<em>$2</em>');
      s = s.replace(/(^|[^_])_([^_]+)_/g, '$1<em>$2</em>');
      // Underline: ++text++ (guards against C++ / i++ false positives)
      s = s.replace(/(^|[^A-Za-z0-9_+])\+\+([^\s+](?:[^+\n]*?[^\s+])?)\+\+/g, '$1<u>$2</u>');
      // Strikethrough: ~~text~~
      s = s.replace(/~~([^~]+)~~/g, '<del>$1</del>');
      // Superscript: ^text^ (excludes double ^^ emoticons)
      s = s.replace(/(^|[^^])\^([^\s^](?:[^\n^]*?[^\s^])?)\^(?!\^)/g, '$1<sup>$2</sup>');
      return s;
    };

    // 4. Internal Paper/Page Deep Links (notes) & Standard Markdown Links
    const parseInternalLinkTarget = (targetStr) => {
      const s = (targetStr || '').trim();
      if (!s) return null;

      // Pattern 1: Paper ID + Page/Range (id#pg or idㅍpg)
      const mCross = s.match(/^(\d+)[#ㅍ](\d+(?:[-~]\d+)?)$/);
      if (mCross) {
        const pId = parseInt(mCross[1], 10);
        const pageStr = mCross[2];
        const startPage = parseInt(pageStr.match(/^\d+/)[0], 10);
        return {
          paperId: pId,
          pageNum: startPage,
          pageStr: pageStr,
          defaultLabel: `${pId}#${pageStr}`,
          isPaperOnly: false
        };
      }

      // Pattern 2: Current Paper Page/Range (#pg or ㅍpg)
      const mPage = s.match(/^[#ㅍ](\d+(?:[-~]\d+)?)$/);
      if (mPage) {
        const pageStr = mPage[1];
        const startPage = parseInt(pageStr.match(/^\d+/)[0], 10);
        return {
          paperId: null,
          pageNum: startPage,
          pageStr: pageStr,
          defaultLabel: `#${pageStr}`,
          isPaperOnly: false
        };
      }

      // Pattern 3: Paper ID only (id)
      const mPaper = s.match(/^(\d+)$/);
      if (mPaper) {
        const pId = parseInt(mPaper[1], 10);
        return {
          paperId: pId,
          pageNum: 1,
          pageStr: '1',
          defaultLabel: `${pId}`,
          isPaperOnly: true
        };
      }

      return null;
    };

    const createDeepLinkHtml = (parsed, customLabel) => {
      const label = (customLabel && customLabel.trim()) ? customLabel.trim() : parsed.defaultLabel;
      const iconHtml = (typeof global.lucideIcon === 'function') ? global.lucideIcon('tag', 'width="12" height="12"') : '';
      const paperIdAttr = parsed.paperId ? ` data-paper-id="${parsed.paperId}"` : '';
      const pageAttr = ` data-page="${parsed.pageNum}"`;
      const pageStrAttr = ` data-page-str="${parsed.pageStr}"`;
      let title = '';
      if (parsed.isPaperOnly) {
        title = `${parsed.paperId}번 글로 이동`;
      } else if (parsed.paperId) {
        title = `${parsed.paperId}번 글의 ${parsed.pageStr}쪽으로 이동`;
      } else {
        title = `글 ${parsed.pageStr}쪽으로 이동`;
      }
      const href = `#deep:${parsed.paperId ? parsed.paperId + '-' : ''}${parsed.pageNum}`;
      return `<a href="${href}" class="pdf-deep-link"${paperIdAttr}${pageAttr}${pageStrAttr} title="${title}">${iconHtml}<span>${label}</span></a>`;
    };

    if (opts.allowDeepLinks) {
      // 4-1. Wiki-links: [[target|label]] or [[target]]
      text = text.replace(/\[\[([^\]]+)\]\]/g, (match, inner) => {
        const parts = inner.split('|');
        if (parts.length === 1) {
          const parsed = parseInternalLinkTarget(parts[0]);
          if (parsed) return stashToken(createDeepLinkHtml(parsed));
        } else if (parts.length >= 2) {
          const p1 = parts[0].trim();
          const p2 = parts.slice(1).join('|').trim();
          let parsed = parseInternalLinkTarget(p1);
          let label = p2;
          if (!parsed) {
            parsed = parseInternalLinkTarget(parts[parts.length - 1].trim());
            label = parts.slice(0, parts.length - 1).join('|').trim();
          }
          if (parsed) return stashToken(createDeepLinkHtml(parsed, label));
        }
        return match;
      });
    }

    // 4-2. Standard Markdown Links & Internal Deep Links: [text](url)
    const allowedProtoRe = opts.httpsOnly ? /^https:\/\//i : /^(https?:\/\/|mailto:)/i;
    text = text.replace(/\[([^\]]+)\]\(([^)]+)\)/g, (match, linkText, url) => {
      const trimmedUrl = url.trim();

      if (opts.allowDeepLinks) {
        const parsed = parseInternalLinkTarget(trimmedUrl);
        if (parsed) {
          return stashToken(createDeepLinkHtml(parsed, linkText));
        }
      }

      if (!allowedProtoRe.test(trimmedUrl)) {
        return `${parseInline(linkText)} (${trimmedUrl})`;
      }
      return stashToken(`<a href="${trimmedUrl}" target="_blank" rel="noopener noreferrer">${parseInline(linkText)}</a>`);
    });

    if (opts.allowDeepLinks) {
      // 4-3. Standalone short page tag: [#pg] or [ㅍpg]
      text = text.replace(/\[([#ㅍ])(\d+(?:[-~]\d+)?)\]/g, (match, prefix, pageStr) => {
        const startPage = parseInt(pageStr.match(/^\d+/)[0], 10);
        const parsed = {
          paperId: null,
          pageNum: startPage,
          pageStr: pageStr,
          defaultLabel: `${pageStr}쪽`
        };
        return stashToken(createDeepLinkHtml(parsed));
      });
    }

    // Helper for GFM Pipe Table parsing (| Header |, | :--- | :---: | ---: |)
    const splitTableCells = (rowStr) => {
      let s = rowStr.trim();
      if (s.startsWith('|')) s = s.slice(1);
      if (s.endsWith('|') && !s.endsWith('\\|')) s = s.slice(0, -1);
      const cells = [];
      let current = '';
      for (let idx = 0; idx < s.length; idx++) {
        if (s[idx] === '\\' && idx + 1 < s.length && s[idx + 1] === '|') {
          current += '|';
          idx++;
        } else if (s[idx] === '|') {
          cells.push(current.trim());
          current = '';
        } else {
          current += s[idx];
        }
      }
      cells.push(current.trim());
      return cells;
    };

    const parseTableAlignments = (delimLine, colCount) => {
      const trimmedDelim = delimLine.trim();
      if (!trimmedDelim.includes('|')) return null;
      const cells = splitTableCells(trimmedDelim);
      if (cells.length !== colCount || cells.length === 0) return null;
      const aligns = [];
      for (const cell of cells) {
        if (!/^:?-{1,}:?$/.test(cell)) return null;
        const left = cell.startsWith(':');
        const right = cell.endsWith(':');
        if (left && right) aligns.push('center');
        else if (right) aligns.push('right');
        else if (left) aligns.push('left');
        else aligns.push(null);
      }
      return aligns;
    };

    const isTableBreakLine = (rawLine) => {
      const t = rawLine.trim();
      if (!t || !t.includes('|')) return true;
      if (mdTokenExactRe.test(t)) return true;
      if (/^\s*([-*_])\s*(?:\1\s*){2,}$/.test(t)) return true;
      if (/^#{1,6}\s+/.test(rawLine)) return true;
      if (/^&gt;\s?/.test(rawLine)) return true;
      if (/^\s*[\*\-]\s+/.test(rawLine) || /^\s*\d+\.\s+/.test(rawLine)) return true;
      return false;
    };

    // 5. Line-by-line Block State Machine
    const rawLines = text.split(/\r?\n/);
    const blocks = [];
    let currentBlockType = null; // 'ul' | 'ol' | 'blockquote' | 'p' | null
    let currentBuffer = [];
    const lineJoiner = opts.hardLineBreaks ? '<br>' : ' ';
    const ulOpenTag = opts.ulClass ? `<ul class="${opts.ulClass}">` : '<ul>';
    const olOpenTag = opts.olClass ? `<ol class="${opts.olClass}">` : '<ol>';

    const flushCurrentBlock = () => {
      if (!currentBlockType || currentBuffer.length === 0) {
        currentBlockType = null;
        currentBuffer = [];
        return;
      }

      if (currentBlockType === 'ul') {
        blocks.push(`${ulOpenTag}${currentBuffer.join('')}</ul>`);
      } else if (currentBlockType === 'ol') {
        blocks.push(`${olOpenTag}${currentBuffer.join('')}</ol>`);
      } else if (currentBlockType === 'blockquote') {
        blocks.push(`<blockquote>${currentBuffer.join(lineJoiner)}</blockquote>`);
      } else if (currentBlockType === 'p') {
        blocks.push(`<p>${currentBuffer.join(lineJoiner)}</p>`);
      }

      currentBlockType = null;
      currentBuffer = [];
    };

    for (let i = 0; i < rawLines.length; i++) {
      const line = rawLines[i];
      const trimmed = line.trim();

      if (!trimmed) {
        flushCurrentBlock();
        continue;
      }

      // Fenced Code Block token (standalone block element)
      const codeBlockMatch = trimmed.match(mdTokenCaptureRe);
      if (codeBlockMatch) {
        flushCurrentBlock();
        blocks.push(codeBlockMatch[1]);
        continue;
      }

      // Horizontal Rule (--- or *** or ___ or - - -)
      if (/^\s*([-*_])\s*(?:\1\s*){2,}$/.test(trimmed)) {
        flushCurrentBlock();
        blocks.push('<hr>');
        continue;
      }

      // Headings (# ... ######)
      const headingMatch = line.match(/^(#{1,6})\s+(.*)$/);
      if (headingMatch) {
        flushCurrentBlock();
        const level = Math.min(6, headingMatch[1].length + (opts.headingOffset || 0));
        const content = parseInline(headingMatch[2].trim());
        blocks.push(`<h${level}>${content}</h${level}>`);
        continue;
      }

      // Blockquote (> ...)
      const bqMatch = line.match(/^&gt;\s?(.*)$/);
      if (bqMatch) {
        if (currentBlockType !== 'blockquote') {
          flushCurrentBlock();
          currentBlockType = 'blockquote';
        }
        currentBuffer.push(parseInline(opts.hardLineBreaks ? bqMatch[1] : bqMatch[1].trim()));
        continue;
      }

      // Helper for list indentation depth (2-3 spaces -> sub-1, 4+ spaces -> sub-2; tab = 2 spaces)
      const getListDepthClass = (ws) => {
        const len = (ws || '').replace(/\t/g, '  ').length;
        if (len >= 4) return 'md-list-sub-2';
        if (len >= 2) return 'md-list-sub-1';
        return '';
      };

      // Unordered List (- ... or * ...)
      const ulMatch = line.match(/^(\s*)([\*\-])\s+(.*)$/);
      if (ulMatch) {
        if (currentBlockType !== 'ul') {
          flushCurrentBlock();
          currentBlockType = 'ul';
        }
        const subCls = getListDepthClass(ulMatch[1]);
        const itemContent = ulMatch[3];
        const taskMatch = itemContent.match(/^\[([ xX])\]\s*(.*)$/);
        if (taskMatch) {
          const isChecked = taskMatch[1].toLowerCase() === 'x';
          const checkedAttr = isChecked ? ' checked' : '';
          const taskText = parseInline(taskMatch[2]);
          const cls = subCls ? `task-list-item ${subCls}` : 'task-list-item';
          currentBuffer.push(`<li class="${cls}"><input type="checkbox" disabled${checkedAttr}> ${taskText}</li>`);
        } else {
          const clsAttr = subCls ? ` class="${subCls}"` : '';
          currentBuffer.push(`<li${clsAttr}>${parseInline(itemContent)}</li>`);
        }
        continue;
      }

      // Ordered List (1. ... 99. ...)
      const olMatch = line.match(/^(\s*)(\d+)\.\s+(.*)$/);
      if (olMatch) {
        if (currentBlockType !== 'ol') {
          flushCurrentBlock();
          currentBlockType = 'ol';
        }
        const subCls = getListDepthClass(olMatch[1]);
        const clsAttr = subCls ? ` class="${subCls}"` : '';
        currentBuffer.push(`<li${clsAttr}>${parseInline(olMatch[3])}</li>`);
        continue;
      }

      // GFM Pipe Table (Header + Alignment Delimiter + Body Rows)
      if (trimmed.includes('|') && i + 1 < rawLines.length) {
        const headerCells = splitTableCells(trimmed);
        const aligns = headerCells.length > 0 ? parseTableAlignments(rawLines[i + 1], headerCells.length) : null;
        if (aligns) {
          flushCurrentBlock();
          const thHtml = headerCells.map((cell, idx) => {
            const cls = aligns[idx] ? ` class="align-${aligns[idx]}"` : '';
            return `<th${cls}>${parseInline(cell)}</th>`;
          }).join('');

          const bodyRows = [];
          let j = i + 2;
          while (j < rawLines.length && !isTableBreakLine(rawLines[j])) {
            const rowCells = splitTableCells(rawLines[j]);
            const tdsHtml = aligns.map((align, idx) => {
              const cls = align ? ` class="align-${align}"` : '';
              const val = idx < rowCells.length ? rowCells[idx] : '';
              return `<td${cls}>${parseInline(val)}</td>`;
            }).join('');
            bodyRows.push(`<tr>${tdsHtml}</tr>`);
            j++;
          }

          const tbodyHtml = bodyRows.length > 0 ? `<tbody>${bodyRows.join('')}</tbody>` : '';
          blocks.push(`<div class="notes-table-wrap"><table class="notes-table"><thead><tr>${thHtml}</tr></thead>${tbodyHtml}</table></div>`);
          i = j - 1;
          continue;
        }
      }

      // Regular Paragraph line
      if (currentBlockType !== 'p') {
        flushCurrentBlock();
        currentBlockType = 'p';
      }
      currentBuffer.push(parseInline(opts.hardLineBreaks ? line : trimmed));
    }

    flushCurrentBlock();

    let html = blocks.join('\n');

    // Restore stashed tokens (code blocks, inline codes, links)
    html = html.replace(mdTokenRestoreRe, (_, idx) => tokens[Number(idx)] || '');

    return opts.wrapperClass ? `<div class="${opts.wrapperClass}">${html}</div>` : html;
  }

  const BRAND_THEME_GRADIENTS = {
    light: {
      latte: ['#bc8d6b', '#7f573e'],
      dana: ['#c2410c', '#6b220a'],
      solarized: ['#268bd2', '#2aa198'],
      clean: ['#2563eb', '#0284c7'],
    },
    dark: {
      latte: ['#d1a482', '#916649'],
      dana: ['#ea580c', '#9a3412'],
      solarized: ['#268bd2', '#6c71c4'],
      obsidian: ['#2563eb', '#8b5cf6'],
    },
  };

  let _brandSvgDefaultHref = '';
  let _brandSvgTemplatePromise = null;
  const _brandSvgDataUrlCache = {};
  let _lastBrandThemeKey = '';

  function _applyBrandIconUrl(url) {
    if (!doc || !url) return;
    try {
      const iconLinks = doc.querySelectorAll('link[rel="icon"][type="image/svg+xml"]');
      iconLinks.forEach((link) => {
        if (!link.dataset.brandDefaultHref) {
          link.dataset.brandDefaultHref = link.getAttribute('href') || '/static/favicon.svg';
        }
        link.setAttribute('href', url);
      });
      const brandImgs = doc.querySelectorAll('img.brand-symbol-img, #desktopTitlebar .desktop-titlebar-brand img');
      brandImgs.forEach((img) => {
        if (!img.dataset.brandDefaultSrc) {
          img.dataset.brandDefaultSrc = img.getAttribute('src') || '/static/favicon.svg';
        }
        img.setAttribute('src', url);
      });
    } catch (_) { }
  }

  function _resolveDefaultBrandSvgUrl() {
    if (_brandSvgDefaultHref) return _brandSvgDefaultHref;
    if (!doc) return '/static/favicon.svg';
    const titlebarImg = doc.querySelector('img.brand-symbol-img, #desktopTitlebar .desktop-titlebar-brand img');
    const iconLink = doc.querySelector('link[rel="icon"][type="image/svg+xml"]');
    const found = (titlebarImg && (titlebarImg.dataset.brandDefaultSrc || titlebarImg.getAttribute('src')))
      || (iconLink && (iconLink.dataset.brandDefaultHref || iconLink.getAttribute('href')))
      || '/static/favicon.svg';
    _brandSvgDefaultHref = found.startsWith('data:') ? '/static/favicon.svg' : found;
    return _brandSvgDefaultHref;
  }

  function _tintBrandSvgText(svgText, gradStart, gradEnd) {
    try {
      const parser = new global.DOMParser();
      const xmlDoc = parser.parseFromString(svgText, 'image/svg+xml');
      const stops = xmlDoc.querySelectorAll('linearGradient stop');
      if (stops.length >= 2) {
        stops[0].setAttribute('stop-color', gradStart);
        stops[stops.length - 1].setAttribute('stop-color', gradEnd);
      }
      const serialized = new global.XMLSerializer().serializeToString(xmlDoc.documentElement);
      return 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(serialized);
    } catch (_) {
      return '';
    }
  }

  function syncBrandThemeIcons(themeId, styleId) {
    if (!doc || typeof global.fetch !== 'function' || typeof global.DOMParser !== 'function') return;
    const validTheme = (themeId === 'dark') ? 'dark' : 'light';
    const themeMap = BRAND_THEME_GRADIENTS[validTheme] || BRAND_THEME_GRADIENTS.light;
    const validStyle = Object.prototype.hasOwnProperty.call(themeMap, styleId) ? styleId : 'latte';
    const key = validTheme + ':' + validStyle;
    _lastBrandThemeKey = key;

    const defaultHref = _resolveDefaultBrandSvgUrl();
    if (key === 'light:latte') {
      _applyBrandIconUrl(defaultHref);
      return;
    }
    if (_brandSvgDataUrlCache[key]) {
      _applyBrandIconUrl(_brandSvgDataUrlCache[key]);
      return;
    }
    const pair = themeMap[validStyle];
    if (!pair) return;

    if (!_brandSvgTemplatePromise) {
      _brandSvgTemplatePromise = global.fetch(defaultHref, { cache: 'force-cache' })
        .then((res) => (res && res.ok ? res.text() : ''))
        .catch(() => '');
    }
    _brandSvgTemplatePromise.then((svgText) => {
      if (!svgText) return;
      const dataUrl = _tintBrandSvgText(svgText, pair[0], pair[1]);
      if (!dataUrl) return;
      _brandSvgDataUrlCache[key] = dataUrl;
      if (_lastBrandThemeKey === key) {
        _applyBrandIconUrl(dataUrl);
      }
    }).catch(() => { });
  }

  /**
   * 서버 연결 상태를 감시하고 끊김/복구 시 지속형 토스트로 알린다 (데스크톱·모바일 공용).
   * - 활성 탭(visibilityState === 'visible')일 때만 15초(끊김 중 5초) 간격으로 /api/system/ping 확인
   * - 1회 실패 시 1.5초 뒤 재확인(2회 연속 실패 또는 offline 시에만 끊김 토스트 표시)
   */
  function startServerConnectionMonitor(options = {}) {
    if (typeof global.fetch !== 'function' || typeof document === 'undefined') {
      return { stop() {}, checkNow() {} };
    }
    const toastFn = typeof options.showToast === 'function' ? options.showToast : global.showToast;
    const pingUrl = options.pingUrl || '/api/system/ping';
    const intervalMs = Math.max(3000, Number(options.intervalMs) || 15000);
    const retryIntervalMs = Math.max(2000, Number(options.retryIntervalMs) || 5000);
    const timeoutMs = Math.max(1000, Number(options.timeoutMs) || 2500);

    let stopped = false;
    let disconnected = false;
    let inFlight = false;
    let timerId = null;
    let confirmTimerId = null;
    let activeToast = null;

    const clearTimers = () => {
      if (timerId) { clearTimeout(timerId); timerId = null; }
      if (confirmTimerId) { clearTimeout(confirmTimerId); confirmTimerId = null; }
    };

    const scheduleNext = (delay) => {
      if (stopped) return;
      if (timerId) { clearTimeout(timerId); timerId = null; }
      if (document.visibilityState !== 'visible') return;
      timerId = setTimeout(() => { void runCheck(false); }, delay);
    };

    const showDisconnectedToast = () => {
      if (activeToast || typeof toastFn !== 'function') return;
      activeToast = toastFn(
        '서버와의 연결이 끊어졌습니다.',
        'error',
        0,
        {
          label: '다시 연결',
          keepOpen: true,
          onClick: () => { void runCheck(true); },
        }
      );
    };

    const dismissDisconnectedToast = () => {
      if (activeToast && typeof activeToast.dismiss === 'function') {
        try { activeToast.dismiss(); } catch (_) {}
      }
      activeToast = null;
    };

    const probePing = async () => {
      if (typeof navigator !== 'undefined' && navigator.onLine === false) return false;
      const ctrl = typeof AbortController === 'function' ? new AbortController() : null;
      const abortTimer = ctrl ? setTimeout(() => { try { ctrl.abort(); } catch (_) {} }, timeoutMs) : null;
      try {
        const pingFetch = typeof nativeFetch === 'function' ? nativeFetch : global.fetch;
        const res = await pingFetch.call(global, pingUrl, {
          cache: 'no-store',
          signal: ctrl ? ctrl.signal : undefined,
        });
        return Boolean(res && res.ok);
      } catch (_) {
        return false;
      } finally {
        if (abortTimer) clearTimeout(abortTimer);
      }
    };

    const runCheck = async (isManualOrConfirm) => {
      if (stopped || inFlight) return;
      inFlight = true;
      try {
        const ok = await probePing();
        if (stopped) return;
        if (ok) {
          if (confirmTimerId) { clearTimeout(confirmTimerId); confirmTimerId = null; }
          if (disconnected) {
            disconnected = false;
            dismissDisconnectedToast();
            if (typeof toastFn === 'function') {
              toastFn('서버와 다시 연결되었습니다.', 'success', 3200);
            }
          }
          scheduleNext(intervalMs);
          return;
        }

        if (!disconnected && !isManualOrConfirm && typeof navigator !== 'undefined' && navigator.onLine !== false) {
          if (!confirmTimerId) {
            confirmTimerId = setTimeout(() => {
              confirmTimerId = null;
              void runCheck(true);
            }, 1500);
          }
          return;
        }

        disconnected = true;
        showDisconnectedToast();
        scheduleNext(retryIntervalMs);
      } finally {
        inFlight = false;
      }
    };

    PaperdanaCore.registerFetchInterceptor({
      name: 'server-connection-monitor',
      onError: (err, ctx) => {
        if (!ctx || !ctx.isApiReq) return;
        if (ctx.pathname === '/api/system/ping') return;
        if (!stopped && err && err.name !== 'AbortError' && document.visibilityState === 'visible') {
          void runCheck(false);
        }
      },
    });

    const onVisibility = () => {
      if (stopped) return;
      if (document.visibilityState === 'visible') {
        void runCheck(false);
      } else {
        clearTimers();
      }
    };
    const onOnline = () => { if (!stopped) void runCheck(true); };
    const onOffline = () => {
      if (stopped) return;
      disconnected = true;
      showDisconnectedToast();
      scheduleNext(retryIntervalMs);
    };

    document.addEventListener('visibilitychange', onVisibility);
    global.addEventListener('online', onOnline);
    global.addEventListener('offline', onOffline);
    scheduleNext(intervalMs);

    return {
      checkNow: () => runCheck(true),
      stop: () => {
        stopped = true;
        clearTimers();
        dismissDisconnectedToast();
        document.removeEventListener('visibilitychange', onVisibility);
        global.removeEventListener('online', onOnline);
        global.removeEventListener('offline', onOffline);
      },
    };
  }

  function parseContentDispositionFilename(headerVal, fallbackName) {
    if (!headerVal) return fallbackName;
    const utf8Match = headerVal.match(/filename\*\s*=\s*UTF-8''([^;\r\n]+)/i);
    if (utf8Match && utf8Match[1]) {
      try {
        return decodeURIComponent(utf8Match[1].trim().replace(/^["']|["']$/g, ''));
      } catch (_) { }
    }
    const basicMatch = headerVal.match(/filename\s*=\s*"([^"]+)"|filename\s*=\s*([^;\r\n]+)/i);
    const raw = basicMatch && (basicMatch[1] || basicMatch[2]);
    return raw ? raw.trim() : fallbackName;
  }

  function formatDownloadBytes(bytes) {
    const n = Number(bytes) || 0;
    if (n < 1024) return `${n} B`;
    if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
    if (n < 1024 * 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(1)} MB`;
    return `${(n / (1024 * 1024 * 1024)).toFixed(2)} GB`;
  }

  function shortenDownloadFilename(name, maxLen = 34) {
    const raw = String(name || '파일').trim();
    if (raw.length <= maxLen) return raw;
    const dot = raw.lastIndexOf('.');
    const ext = (dot > 0 && raw.length - dot <= 8) ? raw.slice(dot) : '';
    const keep = Math.max(8, maxLen - ext.length - 1);
    return `${raw.slice(0, keep)}…${ext}`;
  }

  /**
   * API 파일 다운로드 공통 헬퍼 (fetch → ReadableStream 진행률 → Blob → <a download>).
   * window.location.href 직접 이동을 피하여 WebView2에서 Content-Disposition: attachment
   * 응답 시 NavigationCompleted(ConnectionAborted)가 서버 오류로 오인되는 현상을 원천 차단한다.
   * 수신 중 실시간 진행률 토스트를 표시하고, 데스크톱 WebView2 셸에서는 저장 완료/오류 브리지로 인계한다.
   */
  async function downloadApiFile(url, { fallbackFilename = 'download', triggerEl = null, fetcher = null, fetchOptions = null } = {}) {
    if (triggerEl && triggerEl.disabled) return false;
    if (triggerEl) triggerEl.disabled = true;
    const toast = typeof global.showToast === 'function' ? global.showToast : null;
    const progressToast = typeof global.createProgressToast === 'function'
      ? global.createProgressToast('파일 준비 중...')
      : null;
    if (progressToast) progressToast.update('파일 준비 중...', 'indeterminate');

    try {
      const doFetch = fetcher || global.fetch;
      const reqInit = (fetchOptions && typeof fetchOptions === 'object')
        ? Object.assign({ method: 'GET' }, fetchOptions)
        : { method: 'GET' };
      const res = await doFetch(url, reqInit);
      if (!res.ok) {
        let detail = '';
        try {
          const errData = await res.json();
          detail = errData && errData.detail ? String(errData.detail) : '';
        } catch (_) { }
        if (res.status === 401 || res.status === 403) {
          if (progressToast) progressToast.dismiss();
        } else {
          const errMsg = detail || `파일을 내려받지 못했습니다 (HTTP ${res.status})`;
          if (progressToast) progressToast.complete(errMsg, 'error', 5500);
          else if (toast) toast(errMsg, 'error');
        }
        return false;
      }

      const filename = parseContentDispositionFilename(
        res.headers.get('Content-Disposition') || '',
        fallbackFilename
      );
      const shortName = shortenDownloadFilename(filename);
      const totalBytes = Number(res.headers.get('Content-Length')) || 0;
      const contentType = res.headers.get('Content-Type') || 'application/octet-stream';

      let blob;
      if (res.body && typeof res.body.getReader === 'function') {
        const reader = res.body.getReader();
        const chunks = [];
        let received = 0;
        let lastUiUpdate = 0;
        if (progressToast) {
          progressToast.update(`받는 중: ${shortName}`, totalBytes > 0 ? 0 : 'indeterminate');
        }
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          if (value) {
            chunks.push(value);
            received += value.byteLength;
            const now = Date.now();
            if (progressToast && (now - lastUiUpdate >= 100 || (totalBytes > 0 && received >= totalBytes))) {
              lastUiUpdate = now;
              if (totalBytes > 0) {
                const pct = Math.min(100, Math.round((received / totalBytes) * 100));
                progressToast.update(
                  `받는 중: ${shortName} (${formatDownloadBytes(received)} / ${formatDownloadBytes(totalBytes)} · ${pct}%)`,
                  pct
                );
              } else {
                progressToast.update(`받는 중: ${shortName} (${formatDownloadBytes(received)})`, 'indeterminate');
              }
            }
          }
        }
        blob = new Blob(chunks, { type: contentType });
      } else {
        if (progressToast) progressToast.update(`받는 중: ${shortName}`, 'indeterminate');
        blob = await res.blob();
      }

      const objUrl = URL.createObjectURL(blob);
      const isDesktopShellWithDownloadEvents = Boolean(
        global.__PAPERDANA_DESKTOP_SHELL__ &&
        global.__PAPERDANA_DESKTOP_SHELL__.downloadEvents === true &&
        global.chrome &&
        global.chrome.webview &&
        global.PaperdanaDownloadTracker &&
        typeof global.PaperdanaDownloadTracker.handoffPending === 'function'
      );
      if (isDesktopShellWithDownloadEvents && progressToast) {
        global.PaperdanaDownloadTracker.handoffPending(progressToast, filename);
      }

      const a = document.createElement('a');
      a.href = objUrl;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(objUrl), 60000);

      if (!isDesktopShellWithDownloadEvents) {
        if (progressToast) {
          progressToast.complete(`다운로드 완료: ${shortName}`, 'success', 4500);
        } else if (toast) {
          toast(`다운로드 완료: ${shortName}`, 'success');
        }
      }
      return true;
    } catch (err) {
      const errMsg = `파일 다운로드 실패: ${err && err.message ? err.message : '네트워크 오류'}`;
      if (progressToast) progressToast.complete(errMsg, 'error', 5500);
      else if (toast) toast(errMsg, 'error');
      return false;
    } finally {
      if (triggerEl) triggerEl.disabled = false;
    }
  }

  // ============================================================================
  // Remote Role Capability SSOT & Viewer Local Reading Progress (P0-2)
  // ============================================================================
  const VIEWER_PROGRESS_STORAGE_KEY = 'paperdana_viewer_progress_v1';
  const VIEWER_PROGRESS_MAX_ENTRIES = 500;
  const _authCapabilityState = {
    isLocal: true,
    isAdmin: true,
    role: 'local',
    keyLabel: '',
    viewerReadOnly: false,
    remoteArchiveMode: false,
    capabilities: {
      read_library: true,
      export_library: true,
      edit_biblio: true,
      edit_notes: true,
      upload_pdf: true,
      soft_delete: true,
      run_write_addons: true,
      permanent_delete: true,
      system_admin: true,
    },
  };

  function hasCapability(cap) {
    if (!cap) return true;
    if (_authCapabilityState.isLocal || _authCapabilityState.role === 'admin') return true;
    const caps = _authCapabilityState.capabilities || {};
    if (cap in caps) return Boolean(caps[cap]);
    return false;
  }

  function isViewerReadOnly() {
    if (_authCapabilityState.isLocal) return false;
    return Boolean(_authCapabilityState.viewerReadOnly);
  }

  const ORPHAN_DIVIDER_SELECTOR = '.context-menu-divider, .col-context-divider, .fabar-divider, .fabar-popover-divider';
  const FLOW_TRANSPARENT_WRAPPERS = [
    'context-menu-single-only',
    'context-menu-multi-only',
    'fabar-inner',
    'fabar-action-group',
  ];

  function _isNodeVisibleInLayout(el) {
    if (!el || el.nodeType !== 1) return false;
    if (el.hidden) return false;
    if (el.style && el.style.display === 'none') return false;
    if (typeof global.getComputedStyle === 'function') {
      const cs = global.getComputedStyle(el);
      if (cs && (cs.display === 'none' || cs.visibility === 'hidden')) return false;
    }
    return true;
  }

  function _isDividerNode(el) {
    if (!el || el.nodeType !== 1) return false;
    return Boolean(el.matches && el.matches(ORPHAN_DIVIDER_SELECTOR));
  }

  function _isTransparentFlowWrapper(el) {
    if (!el || el.nodeType !== 1 || !el.classList) return false;
    for (let i = 0; i < FLOW_TRANSPARENT_WRAPPERS.length; i++) {
      if (el.classList.contains(FLOW_TRANSPARENT_WRAPPERS[i])) return true;
    }
    return false;
  }

  function _hasAnyVisibleActionInside(el) {
    if (!_isNodeVisibleInLayout(el)) return false;
    if (el.matches && el.matches('button, a, [role="menuitem"], .context-menu-item, .context-menu-header, .fabar-selection-info')) {
      return true;
    }
    const inner = el.querySelectorAll('button, a, [role="menuitem"], .context-menu-item');
    if (inner.length === 0) return true;
    for (let i = 0; i < inner.length; i++) {
      if (_isNodeVisibleInLayout(inner[i])) return true;
    }
    return false;
  }

  function pruneOrphanDividers(container) {
    if (!container || container.nodeType !== 1) return;
    const allDividers = container.querySelectorAll(ORPHAN_DIVIDER_SELECTOR);
    for (let i = 0; i < allDividers.length; i++) {
      allDividers[i].removeAttribute('data-divider-pruned');
    }

    const flow = [];
    const collect = (parent) => {
      const children = parent.children || [];
      for (let i = 0; i < children.length; i++) {
        const child = children[i];
        if (!_isNodeVisibleInLayout(child)) continue;
        if (_isDividerNode(child)) {
          flow.push({ type: 'divider', el: child });
        } else if (_isTransparentFlowWrapper(child)) {
          collect(child);
        } else if (_hasAnyVisibleActionInside(child)) {
          flow.push({ type: 'item', el: child });
        }
      }
    };
    collect(container);

    let seenItemSinceLastDivider = false;
    let pendingDivider = null;
    for (let i = 0; i < flow.length; i++) {
      const node = flow[i];
      if (node.type === 'item') {
        seenItemSinceLastDivider = true;
        pendingDivider = null;
      } else if (!seenItemSinceLastDivider || pendingDivider) {
        node.el.setAttribute('data-divider-pruned', '1');
      } else {
        pendingDivider = node.el;
        seenItemSinceLastDivider = false;
      }
    }
    if (pendingDivider) {
      pendingDivider.setAttribute('data-divider-pruned', '1');
    }
  }

  function syncAllBarDividers() {
    if (typeof document === 'undefined') return;
    ['floatingActionBar', 'detailFloatingActionBar', 'colDetailFloatingActionBar'].forEach((id) => {
      const el = document.getElementById(id);
      if (el) pruneOrphanDividers(el);
    });
  }

  function applyRoleDomAttributes() {
    const root = typeof document !== 'undefined' ? document.documentElement : null;
    if (!root) return;
    root.setAttribute('data-remote-role', _authCapabilityState.role || 'local');
    const toggleAttr = (name, on) => {
      if (on) root.setAttribute(name, '1');
      else root.removeAttribute(name);
    };
    const toggleDeniedAttr = (name, allowed) => {
      if (!allowed) root.setAttribute(name, '0');
      else root.removeAttribute(name);
    };
    toggleAttr('data-viewer-readonly', isViewerReadOnly());
    toggleDeniedAttr('data-can-export-library', hasCapability('export_library'));
    toggleDeniedAttr('data-can-edit-biblio', hasCapability('edit_biblio'));
    toggleDeniedAttr('data-can-edit-notes', hasCapability('edit_notes'));
    toggleDeniedAttr('data-can-upload-pdf', hasCapability('upload_pdf'));
    toggleDeniedAttr('data-can-soft-delete', hasCapability('soft_delete'));
    toggleDeniedAttr('data-can-run-write-addons', hasCapability('run_write_addons'));
    toggleDeniedAttr('data-can-permanent-delete', hasCapability('permanent_delete'));
    toggleDeniedAttr('data-can-system-admin', hasCapability('system_admin'));

    // 열람자 메모 입력창은 readonly 유지(복사·인용 점프 허용, 편집 차단)
    try {
      const notesLocked = !hasCapability('edit_notes');
      ['notesInput', 'colDetailNotesInput', 'readerNotesTextarea', 'mobileDetailNotesInput'].forEach(id => {
        const ta = document.getElementById(id);
        if (ta) ta.readOnly = notesLocked;
      });
    } catch (_) {}
    try {
      if (typeof document !== 'undefined' && document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', syncAllBarDividers, { once: true });
      } else {
        syncAllBarDividers();
      }
    } catch (_) {}
  }

  function setRemoteAuthCapabilities(statusData) {
    if (!statusData || typeof statusData !== 'object') return;
    const isLocal = Boolean(statusData.is_local);
    const role = String(statusData.role || (isLocal ? 'local' : (statusData.is_admin ? 'admin' : 'viewer')));
    _authCapabilityState.isLocal = isLocal;
    _authCapabilityState.isAdmin = Boolean(statusData.is_admin);
    _authCapabilityState.role = role;
    _authCapabilityState.keyLabel = String(statusData.key_label || '');
    _authCapabilityState.remoteArchiveMode = Boolean(statusData.remote_archive_mode);
    if (statusData.capabilities && typeof statusData.capabilities === 'object') {
      _authCapabilityState.capabilities = Object.assign({}, statusData.capabilities);
    } else if (isLocal || role === 'admin') {
      Object.keys(_authCapabilityState.capabilities).forEach(k => {
        _authCapabilityState.capabilities[k] = true;
      });
    }
    _authCapabilityState.viewerReadOnly = (typeof statusData.viewer_readonly === 'boolean')
      ? statusData.viewer_readonly
      : (role === 'viewer' && !hasCapability('edit_biblio') && !hasCapability('edit_notes') && !hasCapability('upload_pdf'));
    applyRoleDomAttributes();
    try {
      if (typeof window !== 'undefined' && window.PaperdanaAccount && typeof window.PaperdanaAccount.syncAuthCapabilities === 'function') {
        window.PaperdanaAccount.syncAuthCapabilities();
      }
      if (typeof document !== 'undefined' && typeof CustomEvent === 'function') {
        document.dispatchEvent(new CustomEvent('paperdana:auth-capabilities-changed', {
          detail: getRemoteAuthCapabilities(),
        }));
      }
    } catch (_) {}
  }

  function getRemoteAuthCapabilities() {
    return Object.assign({}, _authCapabilityState, {
      capabilities: Object.assign({}, _authCapabilityState.capabilities),
    });
  }

  function _readViewerProgressStore() {
    try {
      const raw = localStorage.getItem(VIEWER_PROGRESS_STORAGE_KEY);
      if (!raw) return {};
      const parsed = JSON.parse(raw);
      return (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) ? parsed : {};
    } catch (_) {
      return {};
    }
  }

  function _viewerProgressKey(paperId) {
    const pid = String(paperId || '').trim();
    if (!pid) return { primary: '', legacy: '' };
    const libId = String(
      (global.PaperdanaStore && typeof global.PaperdanaStore.getActiveLibraryId === 'function' ? global.PaperdanaStore.getActiveLibraryId() : '')
      || (global.state && global.state.activeLibraryId)
      || getStoredActiveLibraryId()
      || ''
    ).trim();
    return {
      primary: libId ? `${libId}:${pid}` : pid,
      legacy: pid,
    };
  }

  function getLocalViewerProgress(paperId) {
    const keys = _viewerProgressKey(paperId);
    if (!keys.primary) return null;
    const store = _readViewerProgressStore();
    const rec = store[keys.primary] || (keys.primary !== keys.legacy ? store[keys.legacy] : null);
    if (!rec || typeof rec !== 'object') return null;
    const page = Number(rec.page);
    return (Number.isFinite(page) && page >= 1) ? Math.floor(page) : null;
  }

  function setLocalViewerProgress(paperId, page) {
    const keys = _viewerProgressKey(paperId);
    const pNum = Math.floor(Number(page));
    if (!keys.primary || !Number.isFinite(pNum) || pNum < 1) return;
    try {
      const store = _readViewerProgressStore();
      store[keys.primary] = { page: pNum, updatedAt: Date.now() };
      const allKeys = Object.keys(store);
      if (allKeys.length > VIEWER_PROGRESS_MAX_ENTRIES) {
        allKeys.sort((a, b) => Number(store[a]?.updatedAt || 0) - Number(store[b]?.updatedAt || 0));
        const removeCount = allKeys.length - VIEWER_PROGRESS_MAX_ENTRIES;
        for (let i = 0; i < removeCount; i++) {
          delete store[allKeys[i]];
        }
      }
      localStorage.setItem(VIEWER_PROGRESS_STORAGE_KEY, JSON.stringify(store));
    } catch (_) {}
  }

  Object.assign(PaperdanaCore, {
    getStoredActiveLibraryId,
    setStoredActiveLibraryId,
    withLibParam,
    hasCapability,
    isViewerReadOnly,
    setRemoteAuthCapabilities,
    getRemoteAuthCapabilities,
    applyRoleDomAttributes,
    pruneOrphanDividers,
    syncAllBarDividers,
    getLocalViewerProgress,
    setLocalViewerProgress,
    BRAND_THEME_GRADIENTS,
    syncBrandThemeIcons,
    startServerConnectionMonitor,
    parseContentDispositionFilename,
    downloadApiFile,
    TEXTURE_STORAGE_KEY,
    TEXTURE_LAST_ACTIVE_KEY,
    TEXTURE_SCOPE_STORAGE_KEY,
    TEXTURE_STRENGTH_STORAGE_KEY,
    TEXTURE_NONE,
    TEXTURE_MULBERRY_PAPER,
    TEXTURE_SOFT_PLASTER,
    TEXTURE_GRAY_TEXTURE,
    TEXTURE_WHITE_PAPER,
    TEXTURE_PRESETS,
    TEXTURE_VALID_VALUES,
    normalizeTextureValue,
    isTextureEnabled,
    isUnknownAuthorValue,
    splitAuthors,
    renderMarkdown,
    hasScopePrefix,
    hasBodyOrAnnotPrefix,
    hasMetaOrFieldPrefix,
    getReaderHighlightTerms,
    getMemoSearchTerms,
    isMemoHit,
    getMemoTooltipSnippet,
    parseMetaHighlightSpec,
    getMetaHighlightTerms,
    findSearchMatchRanges,
    highlightMetaTextHtml,
    buildWindowedMetaHtml,
    getHiddenMetaHitInfo,
    applySmartSearchWindowing,
    highlightMetaDomText,
  });

  global.PaperdanaCore = PaperdanaCore;

  // Backwards compatibility: export directly to global scope if not already defined
  for (const [key, val] of Object.entries(PaperdanaCore)) {
    if (typeof global[key] === 'undefined') {
      global[key] = val;
    }
  }

})(typeof window !== 'undefined' ? window : this);

