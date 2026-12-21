// Dashboardets service worker: push-hændelsen henter dagens tekst fra Workeren (id = SHA-256 af endpoint) og viser ALTID en besked, også offline. Syntetisk, intet netværk.
const fs = require('fs'), path = require('path'), assert = require('assert');
const src = fs.readFileSync(path.join(__dirname, '..', 'sw.js'), 'utf8');
let ok = 0, bad = 0;
const T = async (n, f) => { try { await f(); ok++; console.log('  ok   ' + n); } catch (e) { bad++; console.log('  FEJL ' + n + '\n       ' + (e.stack || e).toString().split('\n').slice(0, 3).join('\n       ')); } };
function boot(fetchImpl, endpoint) {
  const handlers = {}, shown = [], urls = [];
  const self = { location: { origin: 'https://toxic-git.github.io' }, addEventListener: (t, f) => { handlers[t] = f; }, skipWaiting() {}, clients: { claim() {}, matchAll: async () => [], openWindow() {} },
    registration: { showNotification: async (t, o) => { shown.push([t, o]); }, getNotifications: async () => [], pushManager: { getSubscription: async () => (endpoint ? { endpoint } : null) } } };
  new Function('self', 'caches', 'fetch', 'crypto', 'TextEncoder', 'URL', 'clients', src.replace(/\bself\.addEventListener/g, 'self.addEventListener'))(self, { open: async () => ({ addAll: async () => {}, put: async () => {} }), keys: async () => [], match: async () => null }, async (u, o) => { urls.push(u); return fetchImpl(u, o); }, globalThis.crypto, TextEncoder, URL, self.clients);
  return { handlers, shown, urls, push: async () => { let p; handlers.push({ waitUntil: x => { p = x; } }); await p; } };
}
const sha = async e => Buffer.from(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(e))).toString('hex');
(async () => {
  await T('push: henter /push/today med SHA-256-id og viser Workerens tekst under samme tag som dagens påmindelse', async () => {
    const EP = 'https://fcm.googleapis.com/fcm/send/abc'; const w = boot(async () => ({ ok: true, json: async () => ({ title: '🏋️ SBD i dag', body: 'Dit mønster siger 🏋️ SBD i dag.' }) }), EP);
    await w.push(); assert.strictEqual(w.urls[0], 'https://oliver-training-sync.olivercyka.workers.dev/push/today?id=' + await sha(EP));
    assert.strictEqual(w.shown.length, 1); assert.strictEqual(w.shown[0][0], '🏋️ SBD i dag'); assert.strictEqual(w.shown[0][1].tag, 'dash-daily');
  });
  await T('push: offline, 404, ugyldigt svar eller intet abonnement → viser stadig standardbesked (browseren kræver synlig besked)', async () => {
    for (const [f, ep] of [[async () => { throw new TypeError('offline'); }, 'https://x/y'], [async () => ({ ok: false }), 'https://x/y'], [async () => ({ ok: true, json: async () => ({}) }), 'https://x/y'], [async () => ({ ok: true, json: async () => ({}) }), null]]) {
      const w = boot(f, ep); await w.push(); assert.strictEqual(w.shown.length, 1); assert.match(w.shown[0][0], /Træning i dag/);
    }
  });
  await T('fetch-handleren lader Workerens /push/… gå uden om cachen', async () => {
    const w = boot(async () => ({ ok: true }), null); let responded = false;
    w.handlers.fetch({ request: { method: 'GET', url: 'https://oliver-training-sync.olivercyka.workers.dev/push/key' }, respondWith: () => { responded = true; } }); assert.strictEqual(responded, false);
    w.handlers.fetch({ request: { method: 'GET', url: 'https://toxic-git.github.io/dashboard/ds.css' }, respondWith: () => { responded = true; } }); assert.strictEqual(responded, true);
  });
  console.log(bad ? `\n${bad} FEJL` : `\nAlle ${ok} tests bestået`); process.exit(bad ? 1 : 0);
})();
