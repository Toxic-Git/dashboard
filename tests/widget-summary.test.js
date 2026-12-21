// Worker: offentligt GET /widget (dagsplan-resumé til telefon-widgetten) + beskyttet skrivning til nøglen widget_summary. Syntetiske data, intet netværk.
const assert = require('assert');
const { world, J } = require('./helpers/world');
let ok = 0, bad = 0;
const T = async (n, f) => { try { await f(); ok++; console.log('  ok   ' + n); } catch (e) { bad++; console.log('  FEJL ' + n + '\n       ' + (e.stack || e).toString().split('\n').slice(0, 4).join('\n       ')); } };
const U = 'https://sync.test';
const req = (W, method, p, o) => { o = o || {}; const h = Object.assign({}, o.token ? { Authorization: 'Bearer ' + o.token } : {}); return W.worker.fetch(new Request(U + p, { method, headers: h, body: o.body }), W.env); };
const SUM = { v: 1, generatedAt: '2026-12-18T10:00:00Z', profiles: { main: [{ d: '2026-12-18', i: [{ k: 'sbd', s: 'planned', l: 'Dag 3 · Bænk' }] }] } };

(async () => {
  for (const legacy of [false, true]) {
    const tag = legacy ? ' (legacy KV-binding)' : '';
    await T('tom server: GET /widget giver tomt resumé uden token' + tag, async () => {
      const W = world({ token: 'hemmelig', legacyBinding: legacy });
      const r = await req(W, 'GET', '/widget'); assert.strictEqual(r.status, 200);
      assert.deepStrictEqual(await r.json(), { v: 1, profiles: {}, updatedAt: 0 });
    });
    await T('PUT kræver token; med token kan /widget læses uden' + tag, async () => {
      const W = world({ token: 'hemmelig', legacyBinding: legacy });
      assert.strictEqual((await req(W, 'PUT', '/kv/widget_summary', { body: J({ value: SUM }) })).status, 401);
      assert.strictEqual((await req(W, 'PUT', '/kv/widget_summary', { token: 'hemmelig', body: J({ value: SUM }) })).status, 200);
      const g = await (await req(W, 'GET', '/widget')).json();
      assert.deepStrictEqual(g.profiles, SUM.profiles); assert(g.updatedAt > 0);
      assert.strictEqual((await req(W, 'GET', '/kv/widget_summary')).status, 401);
    });
  }
  await T('ugyldig værdi afvises (422) og ændrer intet', async () => {
    const W = world({ token: 't' });
    assert.strictEqual((await req(W, 'PUT', '/kv/widget_summary', { token: 't', body: J({ value: { v: 2, profiles: {} } }) })).status, 422);
    assert.strictEqual((await req(W, 'PUT', '/kv/widget_summary', { token: 't', body: J({ value: { v: 1, profiles: [] } }) })).status, 422);
    assert.strictEqual((await (await req(W, 'GET', '/widget')).json()).updatedAt, 0);
  });
  await T('/widget lækker ikke andre nøgler og tillader kun GET', async () => {
    const W = world({ token: 't' });
    await req(W, 'PUT', '/kv/sbd_state', { token: 't', body: J({ value: { totalDays: 1, logs: {}, completedDays: [1], oneRM: {}, profile: 'main' } }) });
    await req(W, 'PUT', '/kv/widget_summary', { token: 't', body: J({ value: SUM }) });
    const txt = await (await req(W, 'GET', '/widget')).text();
    assert(!/oneRM|completedDays|sbd_state/.test(txt));
    assert.strictEqual((await req(W, 'POST', '/widget', { body: '{}' })).status, 404);
    assert.strictEqual((await req(W, 'PUT', '/widget', { token: 't', body: J({ value: SUM }) })).status, 404);
  });
  console.log(bad ? bad + ' fejlede' : 'alle ' + ok + ' ok'); process.exit(bad ? 1 : 0);
})();
