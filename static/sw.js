/**
 * Paperdana PWA Service Worker (Network-First Pass-Through)
 * Enables standalone Android/iOS/Desktop PWA installation without stale cache side-effects.
 */

const SW_VERSION = 'paperdana-sw-v2';

self.addEventListener('install', () => {
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== SW_VERSION).map((k) => caches.delete(k))))
      .catch(() => {})
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;

  // API, 교차 출처, PDF 스트림(Range) 요청은 브라우저가 직접 처리하도록 통과 (CSS-P2-04)
  if (req.headers.has('range')) return;
  try {
    const url = new URL(req.url);
    if (url.origin !== self.location.origin) return;
    if (url.pathname.startsWith('/api/')) return;
  } catch (_) {
    return;
  }

  event.respondWith(
    fetch(req).catch(() => {
      if (req.mode === 'navigate') {
        const html = '<!doctype html><html lang="ko"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Paperdana - 연결 끊김</title></head><body style="font-family:sans-serif;max-width:480px;margin:64px auto;padding:0 20px;line-height:1.6"><h1>서버에 연결할 수 없습니다</h1><p>Paperdana 서버와의 연결이 일시적으로 끊겼습니다. 네트워크 연결 또는 서버 실행 상태를 확인한 뒤 새로고침하세요.</p></body></html>';
        return new Response(html, {
          status: 503,
          statusText: 'Service Unavailable',
          headers: { 'Content-Type': 'text/html; charset=utf-8' }
        });
      }
      return new Response('', { status: 504, statusText: 'Gateway Timeout' });
    })
  );
});
