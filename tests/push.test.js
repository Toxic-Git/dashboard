// Web Push i Worker: VAPID-nøgle, abonnement (token), dagens tekst, cron kl. 7 dansk tid, døde abonnementer. Syntetiske data, fetch mockes — INGEN netværk.
const assert = require('assert');
const { world, J } = require('./helpers/world');
let ok = 0, bad = 0;
const T = async (n, f) => { try { await f(); ok++; console.log('  ok   ' + n); } catch (e) { bad++; console.log('  FEJL ' + n + '\n       ' + (e.stack || e).toString().split('\n').slice(0, 4).join('\n       ')); } };
const U = 'https://sync.test', EP = 'https://fcm.googleapis.com/fcm/send/abc123';
const req = (W, method, p, o) => { o = o || {}; return W.worker.fetch(new Request(U + p, { method, headers: o.token ? { Authorization: 'Bearer ' + o.token } : {}, body: o.body }), W.env); };
const unb64u = s => Uint8Array.from(Buffer.from(s.replace(/-/g, '+').replace(/_/g, '/'), 'base64'));
const sha = async e => Buffer.from(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(e))).toString('hex');
const cph = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Copenhagen' }).format(new Date());
const realFetch = global.fetch;
const mockPush = (status) => { const calls = []; global.fetch = async (url, init) => { calls.push({ url, init }); return { status: typeof status === 'function' ? status(url) : status }; }; return calls; };
const sub = (W, ep, profile, token) => req(W, 'PUT', '/push/subscribe', { token: token === undefined ? 't' : token, body: J({ endpoint: ep, profile }) });

(async () => {
  await T('/push/key giver stabilt, gyldigt P-256-nøgle (65 bytes, 0x04) uden token', async () => {
    const W = world({ token: 't' }); const a = await (await req(W, 'GET', '/push/key')).json(), b = await (await req(W, 'GET', '/push/key')).json();
    assert.strictEqual(a.key, b.key); const raw = unb64u(a.key); assert.strictEqual(raw.length, 65); assert.strictEqual(raw[0], 4);
  });
  await T('abonnement kræver token, afviser ugyldigt, og kan slås fra', async () => {
    const W = world({ token: 't' });
    assert.strictEqual((await sub(W, EP, 'main', '')).status, 401);
    assert.strictEqual((await sub(W, 'http://ikke-https', 'main')).status, 422);
    assert.strictEqual((await sub(W, EP, 'ukendt')).status, 422);
    const r = await sub(W, EP, 'main'); assert.strictEqual(r.status, 200); const id = (await r.json()).id; assert.strictEqual(id, await sha(EP));
    const off = await req(W, 'PUT', '/push/subscribe', { token: 't', body: J({ endpoint: EP, enabled: false }) }); assert.strictEqual((await off.json()).removed, true);
    assert.strictEqual((await req(W, 'GET', '/push/today?id=' + id)).status, 404);
  });
  await T('/push/today bygger dagens tekst ud fra resuméet; ukendt id = 404; uden resumé en venlig standardtekst', async () => {
    const W = world({ token: 't' }); const id = (await (await sub(W, EP, 'main')).json()).id;
    let m = await (await req(W, 'GET', '/push/today?id=' + id)).json(); assert.match(m.title, /Træning i dag/);
    const d = cph();
    await req(W, 'PUT', '/kv/widget_summary', { token: 't', body: J({ value: { v: 1, profiles: { main: [{ d, i: [{ k: 'sbd', s: 'planned', l: 'Dag 3' }, { k: 'run', s: 'planned', l: 'x', kl: 'Let løb' }] }], partner: [{ d, i: [] }] } } }) });
    m = await (await req(W, 'GET', '/push/today?id=' + id)).json(); assert.strictEqual(m.title, '🏋️ SBD + 🏃 let løb i dag');
    const idP = (await (await sub(W, EP + '2', 'partner')).json()).id; m = await (await req(W, 'GET', '/push/today?id=' + idP)).json(); assert.strictEqual(m.title, '😴 Hviledag i dag');
    await req(W, 'PUT', '/kv/widget_summary', { token: 't', body: J({ value: { v: 1, profiles: { main: [{ d, i: [{ k: 'sbd', s: 'planned', l: 'a', o: 1 }] }] } } }) });
    m = await (await req(W, 'GET', '/push/today?id=' + id)).json(); assert.strictEqual(m.title, '🏋️ SBD (valgfri) i dag'); assert.match(m.body, /valgfri/);
    assert.strictEqual((await req(W, 'GET', '/push/today?id=' + 'a'.repeat(64))).status, 404); assert.strictEqual((await req(W, 'GET', '/push/today?id=x')).status, 404);
  });
  await T('cron kl. 7 dansk tid sender ét tomt push med gyldig VAPID-signatur (vinter OG sommer); andre timer sender intet', async () => {
    const W = world({ token: 't' }); await sub(W, EP, 'main'); const key = (await (await req(W, 'GET', '/push/key')).json()).key;
    for (const [iso, expect] of [['2026-12-21T06:00:00Z', 1], ['2026-12-21T05:00:00Z', 0], ['2026-07-01T05:00:00Z', 1], ['2026-07-01T06:00:00Z', 0]]) {
      const calls = mockPush(201); await W.worker.scheduled({ scheduledTime: Date.parse(iso) }, W.env); global.fetch = realFetch;
      assert.strictEqual(calls.length, expect, iso);
      if (expect) {
        const c = calls[0]; assert.strictEqual(c.url, EP); assert.strictEqual(c.init.method, 'POST'); assert.strictEqual(c.init.body, undefined);
        const m = c.init.headers.Authorization.match(/^vapid t=([\w-]+)\.([\w-]+)\.([\w-]+), k=([\w-]+)$/); assert(m, 'format'); assert.strictEqual(m[4], key);
        const claims = JSON.parse(Buffer.from(unb64u(m[2]))); assert.strictEqual(claims.aud, 'https://fcm.googleapis.com'); assert(claims.exp > Date.now() / 1000 && claims.exp < Date.now() / 1000 + 86400);
        const pk = await crypto.subtle.importKey('raw', unb64u(key), { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify']);
        assert(await crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, pk, unb64u(m[3]), new TextEncoder().encode(m[1] + '.' + m[2])), 'signatur');
      }
    }
  });
  await T('404/410 fra push-tjenesten fjerner abonnementet; netværksfejl og 500 beholder det', async () => {
    const W = world({ token: 't' }); await sub(W, EP, 'main'); const when = { scheduledTime: Date.parse('2026-12-21T06:00:00Z') };
    mockPush(500); await W.worker.scheduled(when, W.env); assert.strictEqual(Object.keys(W.kv.m).filter(k => k.startsWith('push_sub:')).length, 1);
    global.fetch = async () => { throw new TypeError('netværk'); }; await W.worker.scheduled(when, W.env); assert.strictEqual(Object.keys(W.kv.m).filter(k => k.startsWith('push_sub:')).length, 1);
    mockPush(410); await W.worker.scheduled(when, W.env); global.fetch = realFetch; assert.strictEqual(Object.keys(W.kv.m).filter(k => k.startsWith('push_sub:')).length, 0);
  });
  await T('højst 20 abonnementer; opdatering af eksisterende tæller ikke med; legacy KV-binding virker', async () => {
    for (const legacy of [false, true]) {
      const W = world({ token: 't', legacyBinding: legacy });
      for (let i = 0; i < 20; i++) assert.strictEqual((await sub(W, EP + i, 'main')).status, 200);
      assert.strictEqual((await sub(W, EP + 'ny', 'main')).status, 429); assert.strictEqual((await sub(W, EP + '3', 'partner')).status, 200);
      const calls = mockPush(201); await W.worker.scheduled({ scheduledTime: Date.parse('2026-12-21T06:00:00Z') }, W.env); global.fetch = realFetch; assert.strictEqual(calls.length, 20, 'alle 20 får push (legacy=' + legacy + ')');
    }
  });
  console.log(bad ? `\n${bad} FEJL` : `\nAlle ${ok} tests bestået`); process.exit(bad ? 1 : 0);
})();
