/* JBIG PWA Service Worker — Web Push 수신 및 알림 클릭 네비게이션 전담
 * 배포 후 chunk 로딩 오류를 방지하기 위해 HTML/JS 정적 자산은 캐싱하지 않는다.
 */

self.addEventListener('install', () => {
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(self.clients.claim());
});

self.addEventListener('push', (event) => {
  let payload = {
    title: 'JBIG',
    body: '새로운 알림이 도착했습니다.',
    url: '/',
    tag: 'jbig-notification',
    icon: '/JBIG-logo-192.png',
    badge: '/JBIG-logo-192.png',
  };

  if (event.data) {
    try {
      const parsed = event.data.json();
      if (parsed && typeof parsed === 'object') {
        payload = { ...payload, ...parsed };
      }
    } catch (_err) {
      const text = event.data.text();
      if (text) {
        payload.body = text;
      }
    }
  }

  const targetUrl =
    typeof payload.url === 'string' && payload.url.startsWith('/') ? payload.url : '/';

  event.waitUntil(
    self.registration.showNotification(payload.title || 'JBIG', {
      body: payload.body || '',
      icon: payload.icon || '/JBIG-logo-192.png',
      badge: payload.badge || '/JBIG-logo-192.png',
      tag: payload.tag || 'jbig-notification',
      renotify: true,
      data: { url: targetUrl },
    })
  );
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const rawUrl = event.notification.data && event.notification.data.url;
  const targetPath = typeof rawUrl === 'string' && rawUrl.startsWith('/') ? rawUrl : '/';
  const targetFullUrl = new URL(targetPath, self.location.origin).href;

  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((windowClients) => {
      for (const client of windowClients) {
        if (client.url.startsWith(self.location.origin)) {
          if ('navigate' in client) {
            client.navigate(targetFullUrl).catch(() => {});
          }
          if ('focus' in client) {
            return client.focus();
          }
        }
      }
      if (self.clients.openWindow) {
        return self.clients.openWindow(targetFullUrl);
      }
      return undefined;
    })
  );
});
