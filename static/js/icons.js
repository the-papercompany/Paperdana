/**
 * Paperdana — Lucide 아이콘 단일 진입점
 *
 * 규칙: 프로젝트의 모든 아이콘(HWP 제외)은 static/js/lucide.js 의 정품 데이터만 사용한다.
 *       <svg> / <path> 를 직접 그리거나 경로 문자열(d="...")을 코드에 적지 않는다.
 *
 * 1) 정적 HTML  : <i data-lucide="folder-open" class="..." width="16" height="16"></i>
 *                 → 로드 시(및 DOM 에 동적으로 추가될 때) lucide.createIcons() 가 정품 <svg> 로 치환.
 * 2) JS 문자열  : ${lucideIcon('folder-open', `class="..." width="16" height="16"`)}
 *                 → innerHTML 템플릿에서 사용하는 <svg> 문자열 빌더.
 * 이름은 lucide 공식 kebab-case 이름(예: 'triangle-alert', 'trash-2')을 그대로 쓴다.
 */
(function () {
  'use strict';

  function toPascal(name) {
    return String(name).split(/[-_\s]+/).filter(Boolean)
      .map(function (s) { return s.charAt(0).toUpperCase() + s.slice(1); }).join('');
  }

  var DEFAULTS =
    'xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" ' +
    'stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"';

  /**
   * Paperdana 커스텀 Lucide 호환 아이콘 레지스트리
   * - Lucide 정품 AST 구조([tag, { attrs }])와 100% 동일하게 정의
   * - window.lucide.icons에 자동 병합되어 <i data-lucide="..."> 및 lucideIcon('...')으로 동일하게 작동
   */
  var CUSTOM_ICONS = {
    // Paperdana 플로팅 액션 바 (FABar) 알약 캡슐 아이콘
    FABar: [
      ['rect', { x: '2', y: '9', width: '20', height: '6', rx: '3' }]
    ],
    Fabar: [
      ['rect', { x: '2', y: '9', width: '20', height: '6', rx: '3' }]
    ],

    SquareDashedGrid: [
      ['path', { d: 'M14 21h1' }],
      ['path', { d: 'M14 3h1' }],
      ['path', { d: 'M19 3a2 2 0 0 1 2 2' }],
      ['path', { d: 'M21 14v1' }],
      ['path', { d: 'M21 19a2 2 0 0 1-2 2' }],
      ['path', { d: 'M21 9v1' }],
      ['path', { d: 'M3 14v1' }],
      ['path', { d: 'M3 9v1' }],
      ['path', { d: 'M5 21a2 2 0 0 1-2-2' }],
      ['path', { d: 'M5 3a2 2 0 0 0-2 2' }],
      ['path', { d: 'M9 21h1' }],
      ['path', { d: 'M9 3h1' }],
      ['rect', { x: '13.67', y: '13.67', width: '4', height: '4', rx: '1' }],
      ['rect', { x: '13.67', y: '6.33', width: '4', height: '4', rx: '1' }],
      ['rect', { x: '6.33', y: '13.67', width: '4', height: '4', rx: '1' }],
      ['rect', { x: '6.33', y: '6.33', width: '4', height: '4', rx: '1' }]
    ],

    // lucide v1.55.0 번들에 아직 없는 정품 형제 아이콘(circle-letter-a~z 계열).
    // 정의는 lucide 공식 SVG 와 동일하다 — 경로를 새로 그리지 않는다.
    // (설정 > 애플리케이션 > 저작자 표시 카드 아이콘으로 사용)
    CircleLetterC: [
      ['circle', { cx: '12', cy: '12', r: '10' }],
      ['path', { d: 'm14.5 9.5a3.5 3.5 0 1 0 0 5' }]
    ],

    // Lucide flame-off 아이콘 (불꽃 끄기 / 최근 추가된 글 강조 해제)
    FlameOff: [
      ['path', { d: 'M10.339 4.683Q10.949 3.842 12 3q1 4 4 6.5c2.29 1.908 2.832 2.36 2.96 3.801' }],
      ['path', { d: 'M18.217 18.217A7 7 0 015 15a5 5 0 011-3 1 1 0 005 0 4 4 0 00-.184-1.191' }],
      ['path', { d: 'm2 2 20 20' }]
    ],

    // Paperdana 커스텀 '본문 글줄 끄기' 아이콘 (text-off, 오너 제작 SVG, v0.10.2)
    // 검색 범위 '서지만 검색' — 본문(글줄)은 빼고 찾는다. 짝: lucide text-search ('본문도 검색')
    TextOff: [
      ['path', { d: 'M12 12H3' }],
      ['path', { d: 'M17 19H3' }],
      ['path', { d: 'm2 2 20 20' }],
      ['path', { d: 'M21 5H10.657' }],
      ['path', { d: 'M5 5H3' }]
    ],

    // Paperdana 다크 썸네일 색상 반전 아이콘 (image-dark)
    ImageDark: [
      ['defs', {}, [
        ['mask', { id: 'image-invert-mask' }, [
          ['rect', { width: '24', height: '24', fill: 'white' }],
          ['circle', { cx: '9', cy: '9', r: '2', fill: 'black' }],
          ['path', { d: 'm21 15-3.086-3.086a2 2 0 0 0-2.828 0L6 21', fill: 'none', stroke: 'black', 'stroke-width': '1.75', 'stroke-linecap': 'round', 'stroke-linejoin': 'round' }]
        ]]
      ]],
      ['rect', { width: '18', height: '18', x: '3', y: '3', rx: '2', ry: '2', fill: 'currentColor', mask: 'url(#image-invert-mask)' }]
    ]
  };

  // Lucide 아이콘 사전에 커스텀 아이콘 등록
  if (window.lucide && window.lucide.icons) {
    Object.assign(window.lucide.icons, CUSTOM_ICONS);
  }

  /**
   * lucide 아이콘을 <svg> 문자열로 반환.
   * attrs 는 먼저 배치되므로(HTML 중복 속성은 첫 값 우선) width/height/stroke-width/class 등을 덮어쓸 수 있다.
   */
  window.lucideIcon = function (name, attrs) {
    var safeName = String(name || '').trim();
    if (!/^[a-z0-9-]+$/i.test(safeName)) {
      console.warn('[lucideIcon] 유효하지 않은 아이콘 이름 형식:', name);
      return '';
    }
    var icons = (window.lucide && window.lucide.icons) || CUSTOM_ICONS;
    var node = (icons && icons[toPascal(safeName)]) || CUSTOM_ICONS[toPascal(safeName)];
    if (!node) {
      console.warn('[lucideIcon] lucide.js 에 없는 아이콘 이름:', safeName);
      return '';
    }
    var extra = (attrs ? attrs + ' ' : '');
    var cls = 'lucide lucide-' + safeName;
    if (/\bclass="/.test(extra)) {
      extra = extra.replace(/\bclass="/, 'class="' + cls + ' ');
    } else {
      extra += 'class="' + cls + '" ';
    }
    function serializeNode(n) {
      var tag = n[0];
      var attrs = n[1] || {};
      var children = n[2] || [];
      var a = Object.keys(attrs).map(function (k) { return k + '="' + attrs[k] + '"'; }).join(' ');
      var open = '<' + tag + (a ? ' ' + a : '');
      if (children.length > 0) {
        return open + '>' + children.map(serializeNode).join('') + '</' + tag + '>';
      }
      return open + '/>';
    }
    var inner = node.map(serializeNode).join('');
    return '<svg ' + extra + DEFAULTS + '>' + inner + '</svg>';
  };

  window.renderLucideIcons = function (root) {
    if (!window.lucide || !window.lucide.createIcons) return;
    window.lucide.createIcons({ root: root || document });
  };

  // =========================================================================
  // 온디맨드 전체 Lucide 카탈로그 로더 (static/data/lucide-catalog.json)
  // - 초기 로딩 비용 0: 코어 번들에 없는 컬렉션 아이콘을 만나거나 아이콘 검색창을 쓸 때만 1회 fetch
  // =========================================================================
  var _catalogCache = null;
  var _catalogNames = [];
  var _catalogPromise = null;

  function _escapeAttr(val) {
    return String(val || '')
      .replace(/&/g, '&amp;')
      .replace(/"/g, '&quot;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;');
  }

  function _hydrateLazyIcons(root) {
    var scope = root || document;
    if (!scope || !scope.querySelectorAll) return;
    var nodes = scope.querySelectorAll('span[data-lucide-lazy]');
    for (var i = 0; i < nodes.length; i++) {
      var el = nodes[i];
      var name = el.getAttribute('data-lucide-lazy');
      var attrs = el.getAttribute('data-lucide-attrs') || '';
      if (!name || !window.hasLucideIcon(name)) continue;
      var svgHtml = window.lucideIcon(name, attrs);
      if (!svgHtml) continue;
      var tpl = document.createElement('template');
      tpl.innerHTML = svgHtml;
      var svgEl = tpl.content.firstElementChild;
      if (svgEl && el.parentNode) {
        el.parentNode.replaceChild(svgEl, el);
      }
    }
  }

  window.hasLucideIcon = function (name) {
    var safeName = String(name || '').trim();
    if (!/^[a-z0-9-]+$/i.test(safeName)) return false;
    var p = toPascal(safeName);
    var icons = (window.lucide && window.lucide.icons) || CUSTOM_ICONS;
    return Boolean((icons && icons[p]) || CUSTOM_ICONS[p]);
  };

  window.getLucideCatalogNames = function () {
    return _catalogNames.slice();
  };

  window.loadLucideCatalog = function () {
    if (_catalogCache) return Promise.resolve(_catalogCache);
    if (_catalogPromise) return _catalogPromise;
    if (typeof window.fetch !== 'function') return Promise.resolve({});
    _catalogPromise = window.fetch('/static/data/lucide-catalog.json', { cache: 'force-cache' })
      .then(function (res) {
        if (!res || !res.ok) throw new Error('HTTP ' + (res ? res.status : '0'));
        return res.json();
      })
      .then(function (data) {
        if (!data || typeof data !== 'object') data = {};
        _catalogCache = data;
        _catalogNames = Object.keys(data);
        if (window.lucide && window.lucide.icons) {
          for (var i = 0; i < _catalogNames.length; i++) {
            var k = _catalogNames[i];
            var p = toPascal(k);
            if (!window.lucide.icons[p]) {
              window.lucide.icons[p] = data[k];
            }
          }
        }
        _hydrateLazyIcons(document);
        return _catalogCache;
      })
      .catch(function (err) {
        _catalogPromise = null;
        console.warn('[loadLucideCatalog] 전체 Lucide 카탈로그 로드 실패:', err);
        return {};
      });
    return _catalogPromise;
  };

  window.lucideIconLazy = function (name, attrs) {
    var safeName = String(name || '').trim();
    if (!/^[a-z0-9-]+$/i.test(safeName)) return '';
    if (window.hasLucideIcon(safeName)) {
      return window.lucideIcon(safeName, attrs);
    }
    window.loadLucideCatalog();
    var fallback = window.lucideIcon('folder', attrs);
    return '<span class="lucide-lazy-placeholder" data-lucide-lazy="' + _escapeAttr(safeName) +
      '" data-lucide-attrs="' + _escapeAttr(attrs || '') + '">' + fallback + '</span>';
  };

  // 최초 치환 (이 스크립트는 body 끝, app.js 보다 먼저 로드된다)
  window.renderLucideIcons(document);

  // 이후 innerHTML 등으로 <i data-lucide> 가 추가돼도 자동 치환
  var scheduled = false;
  var pendingTargets = new Set();
  new MutationObserver(function (muts) {
    for (var i = 0; i < muts.length; i++) {
      var added = muts[i].addedNodes;
      if (added && added.length) {
        for (var j = 0; j < added.length; j++) {
          var n = added[j];
          if (n && n.nodeType === 1) {
            if ((n.matches && n.matches('i[data-lucide]')) || (n.querySelector && n.querySelector('i[data-lucide]'))) {
              pendingTargets.add(muts[i].target || document);
            }
          }
        }
      }
    }
    if (scheduled || pendingTargets.size === 0) return;
    scheduled = true;
    requestAnimationFrame(function () {
      scheduled = false;
      var targets = Array.from(pendingTargets);
      pendingTargets.clear();
      if (targets.length > 8) {
        if (document.querySelector('i[data-lucide]')) window.renderLucideIcons(document);
        return;
      }
      for (var k = 0; k < targets.length; k++) {
        var t = targets[k];
        if (t && t.isConnected && t.querySelector && t.querySelector('i[data-lucide]')) {
          window.renderLucideIcons(t);
        }
      }
    });
  }).observe(document.documentElement, { childList: true, subtree: true });
})();
