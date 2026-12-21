// Dashboard Service Worker
const CACHE_NAME = 'dash-tracker-v12';
const ASSETS = ['./index.html', './ds.css', './ds.js','./tp-core.js','./tp-plan.js','./tp-report.js','./tp-sync.js','./tp-ui.js', './manifest.json'];

self.addEventListener('install', e => {
  e.waitUntil(
    caches.open(CACHE_NAME).then(cache => cache.addAll(ASSETS)).catch(() => {})
  );
  self.skipWaiting();
});

self.addEventListener('activate', e => {
  e.waitUntil(
    caches.keys().then(keys =>
      Promise.all(keys.filter(k => k !== CACHE_NAME).map(k => caches.delete(k)))
    )
  );
  self.clients.claim();
});

self.addEventListener('fetch', e => {
  if (e.request.method !== 'GET') return;
  // Synk-Workeren (andet origin: /kv/… og /version) må ALDRIG caches eller besvares fra cache — ellers ville en gammel serverversion se frisk ud (og offline blev til tom/HTML-svar).
  try { var _u = new URL(e.request.url); if (_u.origin !== self.location.origin && (/\/kv\//.test(_u.pathname) || /^\/push\//.test(_u.pathname) || _u.pathname === '/version')) return; } catch (x) {}
  e.respondWith(
    fetch(e.request)
      .then(res => {
        const clone = res.clone();
        caches.open(CACHE_NAME).then(cache => cache.put(e.request, clone));
        return res;
      })
      .catch(() => caches.match(e.request))
  );
});

// ── Lokale påmindelser for planlagte trænings-/løbedage ────────────────────
self.addEventListener('message', e => {
  if (e.data?.type === 'SCHEDULE_NOTIFICATION') {
    const { title, body, delayMs } = e.data;
    setTimeout(() => {
      self.registration.showNotification(title, {
        body,
        icon: './dash-icon.svg',
        badge: './dash-icon.svg',
        tag: 'dash-reminder',
        renotify: true,
        data: { url: './index.html' },
      });
    }, delayMs);
  }
});

// ── Web Push: Workeren sender et tomt "vågn op" kl. 7; teksten hentes her fra Workeren (id = SHA-256 af abonnementets adresse) ──
const SYNC_BASE = 'https://oliver-training-sync.olivercyka.workers.dev';
self.addEventListener('push', e => {
  e.waitUntil((async () => {
    let title = '🏋️ Træning i dag', body = 'Åbn dashboardet og se dagens plan.';
    try {
      const sub = await self.registration.pushManager.getSubscription();
      if (sub) {
        const h = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(sub.endpoint));
        const id = Array.from(new Uint8Array(h)).map(b => b.toString(16).padStart(2, '0')).join('');
        const r = await fetch(SYNC_BASE + '/push/today?id=' + id, { cache: 'no-store' });
        if (r.ok) { const m = await r.json(); if (m && m.title) { title = m.title; body = m.body || ''; } }
      }
    } catch (x) { /* offline: vis standardteksten — browseren kræver en synlig besked ved hvert push */ }
    await self.registration.showNotification(title, { body, icon: './dash-icon.svg', badge: './dash-icon.svg', tag: 'dash-daily' });
  })());
});

self.addEventListener('notificationclick', e => {
  e.notification.close();
  e.waitUntil(
    clients.matchAll({ type: 'window', includeUncontrolled: true }).then(clientList => {
      for (const client of clientList) {
        if (client.url.includes('index.html') && 'focus' in client) return client.focus();
      }
      return clients.openWindow('./index.html');
    })
  );
});
