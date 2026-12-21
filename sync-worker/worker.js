// ══════════════════════════════════════════════════════════════════════════
// Træning-sync — Cloudflare Worker (API v2)
// Simpel key-value sync til SBD- og løbe-trackeren + dashboardet.
// Adgangskontrol: sæt hemmeligheden SYNC_TOKEN (wrangler secret put SYNC_TOKEN).
// Når den er sat, kræver alle /kv-kald headeren  Authorization: Bearer <token>.
// Er den IKKE sat, er Worker'en åben som før (så eksisterende opsætning ikke
// går i stykker, før du har deployet og indtastet token i appen).
//
// v2 (bagudkompatibel med v1-klienter og eksisterende KV-data):
//  • Betinget skrivning: PUT { value, baseUpdatedAt } → 409 hvis serverens version er ændret siden
//    klienten sidst så den (så to enheder ikke tavst overskriver hinanden). PUT uden baseUpdatedAt
//    opfører sig som før (v1-klienter).
//  • Nye nøgler til V3-metadata pr. profil: tp_meta_main / tp_meta_partner.
//  • Validering: kun JSON-objekter, størrelsesgrænse, profil-match for tp_meta_*.
//  • GET /widget → offentligt dagsplan-resumé til telefon-widgetten (ingen token; ingen træningsdata, kun datoer og pas-navne).
//  • Web Push (morgenbesked kl. 7 om dagens træning): GET /push/key, PUT /push/subscribe (token), GET /push/today?id=… + cron (wrangler.toml: "0 5,6 * * *").
//  • GET /version → { api: 2, keys: [...] } (ingen data; bruges af klienten til at se om Worker'en er opdateret).
// KV har ingen atomisk compare-and-swap: to PUT'er i præcis samme øjeblik kan stadig race
// (se docs/V3-TECHNICAL-REVIEW.md). For en enkelt brugers to enheder er vinduet meget lille.
// ══════════════════════════════════════════════════════════════════════════

const API_VERSION = 2;
const BLOB_KEYS = ['sbd_state', 'sbd_partner', 'lob_state', 'lob_partner'];
const META_KEYS = { tp_meta_main: 'main', tp_meta_partner: 'partner' };
const KROP_KEY = 'krop_state'; // Krop (kost/krop, kun Oliver): klienten fletter pr. post, serveren validerer kun formen
const WIDGET_KEY = 'widget_summary'; // dashboardet skriver et lille dagsplan-resumé hertil (med token); telefon-widgetten læser det via GET /widget (uden token)
const ALLOWED_KEYS = new Set(BLOB_KEYS.concat(Object.keys(META_KEYS), [KROP_KEY, WIDGET_KEY]));
const MAX_BYTES = 2 * 1024 * 1024; // 2 MB pr. nøgle (KV tillader mere; dette er et fornuftigt loft)

const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET,PUT,OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization',
};

function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { ...CORS_HEADERS, 'Content-Type': 'application/json', 'Cache-Control': 'no-store', 'X-TP-Api': String(API_VERSION) },
  });
}

// Sammenligning i konstant tid, så tokenet ikke kan gættes via svartid.
function safeEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  let diff = a.length ^ b.length;
  const n = Math.max(a.length, b.length);
  for (let i = 0; i < n; i++) {
    diff |= (a.charCodeAt(i) || 0) ^ (b.charCodeAt(i) || 0);
  }
  return diff === 0;
}

function isAuthorized(request, env) {
  if (!env.SYNC_TOKEN) return true; // ikke konfigureret endnu → åben (bagudkompatibel)
  const header = request.headers.get('Authorization') || '';
  const m = header.match(/^Bearer (.+)$/);
  return !!m && safeEqual(m[1], env.SYNC_TOKEN);
}

function isObj(x) { return !!x && typeof x === 'object' && !Array.isArray(x); }

// Returnerer en fejltekst eller null. Bevidst løs for blob-nøgler (appens egne formater ændrer sig),
// men afviser tydeligt forkerte former, så en fejl-PUT ikke kan ødelægge den gode kopi.
function validate(key, value) {
  if (!isObj(value)) return 'værdien skal være et JSON-objekt';
  if (key === 'sbd_state' || key === 'sbd_partner') {
    if (value.logs != null && !isObj(value.logs)) return 'sbd: logs skal være et objekt';
    if (value.completedDays != null && !Array.isArray(value.completedDays)) return 'sbd: completedDays skal være en liste';
  } else if (key === 'lob_state' || key === 'lob_partner') {
    if (!isObj(value.profile) || !Array.isArray(value.runs)) return 'løb: mangler profile/runs';
  } else if (key === KROP_KEY) {
    if (value.v !== 1) return 'krop: ukendt format-version';
    for (const f of ['weighins', 'checkins', 'adjustments', 'snapshots', 'history']) {
      if (value[f] != null && !Array.isArray(value[f])) return 'krop: ' + f + ' skal være en liste';
    }
    if (value.tombs != null && !isObj(value.tombs)) return 'krop: tombs skal være et objekt';
    if (value.phase != null && !isObj(value.phase)) return 'krop: phase skal være et objekt eller null';
  } else if (key === WIDGET_KEY) {
    if (value.v !== 1) return 'widget: ukendt format-version';
    if (!isObj(value.profiles)) return 'widget: profiles skal være et objekt';
  } else if (META_KEYS[key]) {
    if (value.profile !== META_KEYS[key]) return 'tp_meta: profilen i data matcher ikke nøglen';
    if (value.v !== 1) return 'tp_meta: ukendt format-version';
    if (value.planChanges != null && !Array.isArray(value.planChanges)) return 'tp_meta: planChanges skal være en liste';
  }
  return null;
}

// KV-binding og nøgleformat. To deployments findes i praksis:
//  • Ny opsætning (DEPLOY.md): binding TRAINING_KV, nøgler gemmes som de er.
//  • Den eksisterende produktions-Worker: binding KV, nøgler gemmes som "kv:<nøgle>" (ældre version).
// v2 understøtter begge, så eksisterende data findes uændret efter opdatering.
function store(env) { return env.TRAINING_KV || env.KV; }
function storageKey(env, key) { return env.TRAINING_KV ? key : 'kv:' + key; }

async function readRecord(env, key) {
  const raw = await store(env).get(storageKey(env, key));
  if (!raw) return null;
  try { const r = JSON.parse(raw); return isObj(r) ? r : null; } catch (e) { return null; }
}

// ── /kv/:key — bruges af SBD/løb/dashboard til cross-device sync ──────────
async function handleKv(request, env, key) {
  if (!isAuthorized(request, env)) return json({ error: 'uautoriseret' }, 401);
  if (!ALLOWED_KEYS.has(key)) return json({ error: 'ukendt nøgle' }, 400);

  if (request.method === 'GET') {
    const rec = await readRecord(env, key);
    return json(rec || { value: null, updatedAt: 0 });
  }

  if (request.method === 'PUT') {
    const text = await request.text();
    if (text.length > MAX_BYTES) return json({ error: 'for stor (max 2 MB)' }, 413);
    let body;
    try {
      body = JSON.parse(text);
    } catch (e) {
      return json({ error: 'ugyldig JSON' }, 400);
    }
    if (!isObj(body)) return json({ error: 'ugyldig JSON' }, 400);
    const bad = validate(key, body.value);
    if (bad) return json({ error: 'ugyldig værdi: ' + bad }, 422);

    const cur = await readRecord(env, key);
    const curTs = cur && Number(cur.updatedAt) ? Number(cur.updatedAt) : 0;

    // Betinget skrivning (kun hvis klienten sender baseUpdatedAt; v1-klienter gør ikke)
    if (body.baseUpdatedAt !== undefined && body.baseUpdatedAt !== null) {
      if (curTs !== Number(body.baseUpdatedAt)) return json({ error: 'konflikt', current: cur || { value: null, updatedAt: 0 } }, 409);
    }

    // Versionen er monotont stigende, også ved ur-skævhed.
    const ts = Math.max(Date.now(), curTs + 1);
    const record = { value: body.value, updatedAt: ts };
    await store(env).put(storageKey(env, key), JSON.stringify(record));
    return json(record);
  }

  return json({ error: 'metode ikke tilladt' }, 405);
}

// ══ Web Push: morgenbesked om dagens træning, også når siden er lukket ══════════
// Push UDEN indhold (ingen kryptering nødvendig): Workeren sender et tomt "vågn op" til telefonens push-tjeneste,
// og service workeren henter selve teksten fra GET /push/today?id=… (id = SHA-256 af abonnementets adresse, kan ikke gættes).
// Teksten bygges af dagsplan-resuméet (nøglen widget_summary), som dashboardet allerede opdaterer.
// VAPID-nøglepar genereres første gang og gemmes i KV (ingen hemmeligheder at sætte op).
const PUSH_VAPID_KEY = 'push_vapid';
const PUSH_SUB_PREFIX = 'push_sub:';
const PUSH_MAX_SUBS = 20;
const PUSH_PROFILES = ['main', 'partner'];
const PUSH_HOUR = 7; // lokal tid (Europe/Copenhagen)

const b64u = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const hex = (buf) => Array.from(new Uint8Array(buf)).map((b) => b.toString(16).padStart(2, '0')).join('');
async function endpointId(endpoint) { return hex(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(endpoint))); }

async function getVapid(env) {
  const k = storageKey(env, PUSH_VAPID_KEY);
  const raw = await store(env).get(k);
  if (raw) { try { const r = JSON.parse(raw); if (r && r.pub && r.jwk) return r; } catch (e) { /* genererer nyt */ } }
  const kp = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
  const jwk = await crypto.subtle.exportKey('jwk', kp.privateKey);
  const rec = { pub: b64u(await crypto.subtle.exportKey('raw', kp.publicKey)), jwk: { kty: 'EC', crv: 'P-256', x: jwk.x, y: jwk.y, d: jwk.d } };
  await store(env).put(k, JSON.stringify(rec));
  return rec;
}

function copenhagenNow(d) {
  const f = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Copenhagen', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', hourCycle: 'h23' });
  const p = {}; f.formatToParts(d || new Date()).forEach((x) => { p[x.type] = x.value; });
  return { date: p.year + '-' + p.month + '-' + p.day, hour: Number(p.hour) };
}

// Samme tekster som dashboardets buildDayReminder, men ud fra resuméet (k = sbd|run, o = valgfri, p = pause).
async function dayMessage(env, profile, dateISO) {
  const rec = await readRecord(env, WIDGET_KEY);
  const days = rec && isObj(rec.value) && isObj(rec.value.profiles) ? rec.value.profiles[profile] : null;
  const day = Array.isArray(days) ? days.find((d) => d && d.d === dateISO) : null;
  if (!day) return { title: '🏋️ Træning i dag', body: 'Åbn dashboardet og se dagens plan.' };
  const items = Array.isArray(day.i) ? day.i : [];
  const parts = []; let sbdOptional = false;
  items.forEach((it) => {
    if (it.p) parts.push('⏸ pause (kun accessories)');
    else if (it.k === 'sbd') { parts.push(it.o ? '🏋️ SBD (valgfri)' : '🏋️ SBD'); if (it.o) sbdOptional = true; }
    else if (it.k === 'run') parts.push('🏃 ' + String(it.kl || 'løb').toLowerCase());
  });
  if (!parts.length) return { title: '😴 Hviledag i dag', body: 'Ingen planlagt træning i dag — nyd hviledagen.' };
  return { title: parts.join(' + ') + ' i dag', body: sbdOptional ? 'SBD er valgfri i dag — spring over hvis du er for træt.' : 'Dit mønster siger ' + parts.join(' + ') + ' i dag.' };
}

// Sender ét tomt push med VAPID-signatur. Returnerer HTTP-status (404/410 = abonnementet er dødt).
async function sendPush(env, endpoint) {
  const v = await getVapid(env);
  const key = await crypto.subtle.importKey('jwk', v.jwk, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
  const enc = (o) => b64u(new TextEncoder().encode(JSON.stringify(o)));
  const data = enc({ typ: 'JWT', alg: 'ES256' }) + '.' + enc({ aud: new URL(endpoint).origin, exp: Math.floor(Date.now() / 1000) + 12 * 3600, sub: 'https://toxic-git.github.io/dashboard' });
  const sig = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, key, new TextEncoder().encode(data));
  const res = await fetch(endpoint, { method: 'POST', headers: { Authorization: 'vapid t=' + data + '.' + b64u(sig) + ', k=' + v.pub, TTL: '43200', Urgency: 'high' } });
  return res.status;
}

// Kaldes af cron (2 gange i døgnet, 05:00 og 06:00 UTC); kun den kørsel der rammer kl. 7 dansk tid sender.
async function sendMorningPush(env, when) {
  if (copenhagenNow(when).hour !== PUSH_HOUR) return { sent: 0, removed: 0 };
  const prefix = storageKey(env, PUSH_SUB_PREFIX);
  const list = await store(env).list({ prefix });
  let sent = 0, removed = 0;
  for (const k of list.keys) {
    let rec; try { rec = JSON.parse(await store(env).get(k.name)); } catch (e) { rec = null; }
    if (!rec || !rec.endpoint) continue;
    try {
      const st = await sendPush(env, rec.endpoint);
      if (st === 404 || st === 410) { await store(env).delete(k.name); removed++; } else if (st >= 200 && st < 300) sent++;
    } catch (e) { /* netværksfejl: prøv igen i morgen */ }
  }
  return { sent, removed };
}

async function handlePush(request, env, url) {
  if (url.pathname === '/push/key' && request.method === 'GET') return json({ key: (await getVapid(env)).pub });

  if (url.pathname === '/push/today' && request.method === 'GET') {
    const id = url.searchParams.get('id') || '';
    if (!/^[0-9a-f]{64}$/.test(id)) return json({ error: 'ukendt id' }, 404);
    const raw = await store(env).get(storageKey(env, PUSH_SUB_PREFIX + id));
    if (!raw) return json({ error: 'ukendt id' }, 404);
    let rec; try { rec = JSON.parse(raw); } catch (e) { return json({ error: 'ukendt id' }, 404); }
    return json(await dayMessage(env, PUSH_PROFILES.includes(rec.profile) ? rec.profile : 'main', copenhagenNow().date));
  }

  if (url.pathname === '/push/subscribe' && request.method === 'PUT') {
    if (!isAuthorized(request, env)) return json({ error: 'uautoriseret' }, 401);
    let b; try { b = JSON.parse(await request.text()); } catch (e) { return json({ error: 'ugyldig JSON' }, 400); }
    if (!isObj(b) || typeof b.endpoint !== 'string' || b.endpoint.length > 1000 || !/^https:\/\//.test(b.endpoint)) return json({ error: 'ugyldigt abonnement' }, 422);
    const id = await endpointId(b.endpoint), k = storageKey(env, PUSH_SUB_PREFIX + id);
    if (b.enabled === false) { await store(env).delete(k); return json({ ok: true, id, removed: true }); }
    if (!PUSH_PROFILES.includes(b.profile)) return json({ error: 'ugyldig profil' }, 422);
    if (!(await store(env).get(k)) && (await store(env).list({ prefix: storageKey(env, PUSH_SUB_PREFIX) })).keys.length >= PUSH_MAX_SUBS) return json({ error: 'for mange abonnementer' }, 429);
    await store(env).put(k, JSON.stringify({ endpoint: b.endpoint, profile: b.profile, t: Date.now() }));
    return json({ ok: true, id });
  }
  return json({ error: 'metode ikke tilladt' }, 405);
}

export default {
  async fetch(request, env) {
    if (request.method === 'OPTIONS') {
      return new Response(null, { headers: CORS_HEADERS });
    }
    const url = new URL(request.url);

    if (url.pathname === '/version' && request.method === 'GET') {
      return json({ api: API_VERSION, keys: Array.from(ALLOWED_KEYS), conditionalPut: true });
    }

    // Offentligt, skrivebeskyttet: kun dagsplan-resuméet (datoer + pas-navne), aldrig træningsdata. Bruges af telefon-widgetten, som ikke kan holde en hemmelighed.
    if (url.pathname === '/widget' && request.method === 'GET') {
      const rec = await readRecord(env, WIDGET_KEY);
      return json(rec && isObj(rec.value) ? { ...rec.value, updatedAt: rec.updatedAt } : { v: 1, profiles: {}, updatedAt: 0 });
    }

    if (url.pathname.startsWith('/push/')) return handlePush(request, env, url);

    const kvMatch = url.pathname.match(/^\/kv\/([a-zA-Z0-9_]+)$/);
    if (kvMatch) return handleKv(request, env, kvMatch[1]);

    return json({ error: 'not found' }, 404);
  },

  async scheduled(event, env) {
    await sendMorningPush(env, new Date(event.scheduledTime));
  },
};
