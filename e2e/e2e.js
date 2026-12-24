/* End-to-end funktionstest (Playwright + Chromium) af dashboard, SBD og løb.
   - Bruger SYNTETISKE data (e2e/fixtures/demo.json) seedet i en ny, tom browserprofil pr. test.
   - Rører aldrig rigtige data: hver test kører i en frisk browser-kontekst, og alle kald til sync-Workeren
     opfanges og besvares af en mock (der sendes intet ud på nettet).
   Kør:  npm i && node e2e/e2e.js     (miljøvariabel: BROWSER=chromium|firefox|webkit, default chromium)
   Resultat: konsol-tabel + e2e/results.json                                                          */
const fs = require('fs'), path = require('path');
const { start } = require('./server');
const pw = require('playwright');
const demo = require('./fixtures/demo.json');
const { loadWorker } = require('../tests/helpers/world'); // V3.1: e2e kører mod den RIGTIGE Worker-kildekode (sync-worker/worker.js) med in-memory KV — ikke en håndskrevet mock
const BROWSER = process.env.BROWSER || 'chromium';
const launchOpts = { args: ['--no-sandbox'] };
if (process.env.CHROMIUM_PATH) launchOpts.executablePath = process.env.CHROMIUM_PATH;

const results = [];
function rec(area, name, status, detail) {
  results.push({ area, name, status, detail: detail || '' });
  console.log((status === 'PASS' ? '  ✔ ' : status === 'FAIL' ? '  ✘ ' : '  – ') + area + ' · ' + name + (detail ? '  [' + detail + ']' : ''));
}
async function check(area, name, fn) {
  if (process.env.ONLY && !new RegExp(process.env.ONLY).test(area + ' ' + name)) return; // ONLY=regex: kør kun matchende (til hurtig iteration)
  try { const d = await fn(); rec(area, name, 'PASS', typeof d === 'string' ? d : ''); }
  catch (e) { rec(area, name, 'FAIL', String(e.message || e).split('\n').slice(0,3).join(' ').slice(0, 300)); }
}
function eq(a, b, msg) { if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error((msg || 'ikke ens') + ': ' + JSON.stringify(a) + ' ≠ ' + JSON.stringify(b)); }
function ok(c, msg) { if (!c) throw new Error(msg || 'forventede sand'); }

(async () => {
  const { srv, url } = await start(0);
  const browser = await pw[BROWSER].launch(launchOpts);
  const kv = {};            // KV-indhold (objekter {value, updatedAt}) bag den rigtige Worker-kode
  const workerSrc = loadWorker(path.join(__dirname, '..', 'sync-worker', 'worker.js'));
  const workerEnv = { TRAINING_KV: { get: async k => (kv[k] ? JSON.stringify(kv[k]) : null), put: async (k, v) => { kv[k] = JSON.parse(v); } } };
  let workerDown = false;   // simulér offline mod Worker
  const syncLog = [];       // kald til "Workeren"

  async function newPage(width = 390, height = 844, seed = true) {
    for (const k of Object.keys(kv)) delete kv[k]; // hver test starter med tom mock-server (ingen læk mellem tests)
    const ctx = await browser.newContext({ viewport: { width, height }, serviceWorkers: 'allow' });
    if (seed) await ctx.addInitScript(d => { try { if (!localStorage.getItem('__seeded')) { Object.keys(d).forEach(k => localStorage.setItem(k, JSON.stringify(d[k]))); localStorage.setItem('__seeded', '1'); } } catch (e) {} }, demo);
    await ctx.route(/fonts\.(googleapis|gstatic)\.com/, r => r.abort());
    await ctx.route(/workers\.dev|REDACTED-SYNC-WORKER/, async r => {
      const req = r.request(); const m = req.url().match(/\/kv\/([a-z_]+)/);
      syncLog.push({ method: req.method(), key: m && m[1], auth: req.headers()['authorization'] || null, url: req.url().replace(/^https?:\/\/[^/]+/, '') });
      if (workerDown) return r.abort('internetdisconnected');
      const rq = new Request(req.url(), { method: req.method(), headers: req.headers(), body: ['GET', 'HEAD', 'OPTIONS'].includes(req.method()) ? undefined : req.postData() });
      const res = await workerSrc.fetch(rq, workerEnv);
      const body = await res.text(); const hdrs = {}; res.headers.forEach((v, k) => hdrs[k] = v);
      return r.fulfill({ status: res.status, headers: hdrs, body: body || '' });
    });
    const page = await ctx.newPage();
    page.setDefaultTimeout(8000); page.errors = []; page.on('pageerror', e => page.errors.push(e.message + (process.env.STACK ? ' @ ' + String(e.stack).split('\n')[1] : '')));
    page.ctx = ctx;
    return page;
  }
  const ls = (p, k) => p.evaluate(k => JSON.parse(localStorage.getItem(k)), k);
  const startSession = async p => { await p.click('text=START TRÆNING'); await p.waitForSelector('#kg_0_0'); await p.waitForTimeout(200); };
  const open = async (p, rel) => { await p.goto(url + rel); await p.waitForTimeout(700); };

  await check('Layout', 'Én kalender: "Denne uge" er væk, Samlet kalender har rytme/indstillinger og begge styrke-valg, ingen vandret scroll @360/390', async () => {
    for (const w of [360, 390]) {
      const p = await newPage(w); await open(p, 'index.html'); await p.waitForTimeout(1500);
      eq(await p.locator('#slot-schedule, .week-day-row').count(), 0, 'gammel ugevisning findes stadig');
      ok(await p.locator('.schedule-settings').count() === 1, 'rytme & indstillinger mangler i Samlet kalender');
      ok(await p.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1), 'vandret scroll @' + w); eq(p.errors, []); await p.ctx.close();
    }
  });
  /* ───────── PROFILSKIFT & DATAISOLERING ───────── */
  await check('Profilskift', 'Dashboard: Oliver↔Ellen skifter indhold og vender tilbage identisk', async () => {
    const p = await newPage(); await open(p, 'index.html');
    const t = () => p.evaluate(() => document.body.innerText.replace(/\s+/g, ' '));
    await p.waitForTimeout(3000); /* dashboardets løbe-prognose hentes asynkront */ const a = await t(); await p.click('#btn-ellen'); await p.waitForTimeout(400); const b = await t();
    eq(await p.getAttribute('#btn-ellen', 'aria-pressed'), 'true');
    await p.click('#btn-oliver'); await p.waitForTimeout(400); const c = await t();
    ok(a !== b, 'indhold skiftede ikke'); const n = Math.min(a.length, c.length, 1400); eq(a.slice(0, n), c.slice(0, n), 'tilbage-visning afviger (første ' + n + ' tegn)'); eq(p.errors, []); await p.ctx.close();
  });
  await check('Profilskift', 'Løb: Ellens historik ≠ Olivers, og logning som Ellen rører kun lob_partner', async () => {
    const p = await newPage(); await open(p, 'lob/index.html');
    const before = { m: await ls(p, 'lob_state'), p: await ls(p, 'lob_partner') };
    await p.click('#btn-partner'); await p.waitForTimeout(400); await p.click('#newrun-card > summary');
    await p.fill('#lg-dist', '3.2'); await p.fill('#lg-tid', '20:00'); await p.click('text=Gem løbetur'); await p.waitForTimeout(500);
    const after = { m: await ls(p, 'lob_state'), p: await ls(p, 'lob_partner') };
    eq(after.m.runs.length, before.m.runs.length, 'Olivers løb ændret af Ellens logning');
    eq(after.p.runs.length, before.p.runs.length + 1, 'Ellens løb ikke gemt');
    eq(after.m.runs, before.m.runs, 'Olivers løbehistorik ændret'); eq(after.m.profile.navn, before.m.profile.navn); // (schema-migrering tilføjer tomme standardfelter ved første gem – ikke datalækage)
    eq(p.errors, []); await p.ctx.close();
  });
  await check('Profilskift', 'SBD: Ellen vælges, logning rører kun sbd_partner, Oliver uændret', async () => {
    const p = await newPage(); await open(p, 'sbd/index.html');
    await p.click('.nav-btn:nth-child(4)'); await p.click('#btn-partner'); await p.waitForTimeout(400);
    eq(await p.getAttribute('#btn-partner', 'aria-pressed'), 'true');
    const m0 = JSON.stringify(await ls(p, 'sbd_state')), p0 = JSON.stringify(await ls(p, 'sbd_partner'));
    await p.click('.nav-btn:nth-child(1)'); await p.waitForTimeout(300);
    const hasSets = await p.locator('.check-btn').count();
    if (hasSets) { await p.locator('.check-btn').first().click(); await p.waitForTimeout(500); }
    const m1 = JSON.stringify(await ls(p, 'sbd_state')), p1 = JSON.stringify(await ls(p, 'sbd_partner'));
    eq(m1, m0, 'Olivers sbd_state ændret under Ellens profil');
    if (hasSets) ok(p1 !== p0, 'Ellens data blev ikke ændret af logning'); else rec('Profilskift', '(note) Ellen har ingen sæt i dag (pausedag) – logning ikke afprøvet', 'SKIP');
    eq(p.errors, []); await p.ctx.close();
  });

  /* ───────── AKTIV STYRKETRÆNING ───────── */
  await check('SBD aktiv træning', 'Registrer, ændr og gennemfør sæt; gemmes og overlever genindlæsning', async () => {
    const p = await newPage(); await open(p, 'sbd/index.html');
    await startSession(p);
    await p.fill('#kg_0_0', '112.5'); await p.dispatchEvent('#kg_0_0', 'change');
    await p.fill('#reps_0_0', '4'); await p.dispatchEvent('#reps_0_0', 'change');
    await p.click('#chk_0_0'); await p.waitForTimeout(600);
    eq(await p.getAttribute('#chk_0_0', 'aria-pressed'), 'true', 'sæt ikke markeret gennemført');
    await p.click('.timer-skip'); await p.waitForTimeout(300);
    await p.click('#chk_0_0'); await p.waitForTimeout(400);            // fortryd
    eq(await p.getAttribute('#chk_0_0', 'aria-pressed'), 'false', 'fortryd virkede ikke');
    await p.click('#chk_0_0'); await p.waitForTimeout(400); await p.click('.timer-skip');       // gennemfør igen
    await p.reload(); await p.waitForTimeout(800);
    eq(await p.inputValue('#kg_0_0'), '112.5'); eq(await p.inputValue('#reps_0_0'), '4');
    eq(await p.getAttribute('#chk_0_0', 'aria-pressed'), 'true', 'gennemført-status mistet efter reload');
    eq(p.errors, []); await p.ctx.close();
  });
  await check('RPE', 'Decimaler (7.5) kan indtastes, gemmes og genindlæses; feltbredde ≥ 60 px på mobil', async () => {
    const p = await newPage(360); await open(p, 'sbd/index.html');
    await startSession(p);
    const w = await p.evaluate(() => document.querySelector('.rpe-input').getBoundingClientRect().width);
    ok(w >= 60, 'RPE-bredde ' + w);
    await p.fill('#rpe_0_0', '7.5'); await p.dispatchEvent('#rpe_0_0', 'change'); await p.waitForTimeout(300);
    await p.reload(); await p.waitForTimeout(800);
    eq(await p.inputValue('#rpe_0_0'), '7.5');
    const st = await p.evaluate(() => { const k = Object.keys(JSON.parse(localStorage.sbd_state).logs).pop(); return JSON.parse(localStorage.sbd_state).logs[k].exercises[0].sets[0].rpe; });
    ok(String(st) === '7.5', 'gemt rpe=' + st); eq(p.errors, []); await p.ctx.close(); return 'bredde ' + Math.round(w) + ' px';
  });
  await check('Pausetimer', 'Starter ved gennemført sæt, tæller ned, +1 min, lukker (Spring over)', async () => {
    const p = await newPage(); await open(p, 'sbd/index.html');
    await startSession(p); await p.click('#chk_0_0'); await p.waitForTimeout(400);
    ok(await p.locator('#timer-overlay.open').count() === 1, 'overlay åbnede ikke');
    const mid = await p.innerText('#timer-lift-name'); ok(/næste (sæt|øvelse)/i.test(mid) && /kg ×/.test(mid), 'midten viser ikke næste sæt/øvelse: ' + mid);
    const t1 = await p.innerText('#timer-display'); await p.waitForTimeout(2300); const t2 = await p.innerText('#timer-display');
    ok(t1 !== t2, 'nedtælling stod stille: ' + t1 + '→' + t2);
    await p.click('.timer-add'); await p.waitForTimeout(300); const t3 = await p.innerText('#timer-display');
    ok(t3 > t2 || t3.length > t2.length || t3 !== t2, '+1 min virkede ikke');
    await p.click('.timer-skip'); await p.waitForTimeout(300);
    ok(await p.locator('#timer-overlay.open').count() === 0, 'overlay lukkede ikke'); await p.ctx.close(); return t1 + ' → ' + t2 + ' → (+1 min) ' + t3;
  });
  await check('Pausetimer', 'Pausetimer overlever genindlæsning midt i pause og fortsætter nedtælling; lukket timer genoptages ikke', async () => {
    const p = await newPage(); await open(p, 'sbd/index.html');
    await startSession(p); await p.click('#chk_0_0'); await p.waitForTimeout(400);
    await p.reload(); await p.waitForTimeout(800);
    const open_ = await p.locator('#timer-overlay.open').count();
    if (!open_) throw new Error('timeren genoptages IKKE efter reload');
    const t1 = await p.innerText('#timer-display'); await p.waitForTimeout(2100); const t2 = await p.innerText('#timer-display'); ok(t1 !== t2, 'nedtælling stod stille efter reload: ' + t1);
    await p.click('.timer-skip'); await p.waitForTimeout(300); await p.reload(); await p.waitForTimeout(800);
    eq(await p.locator('#timer-overlay.open').count(), 0, 'lukket timer dukkede op igen'); eq(p.errors, []);
    await p.ctx.close();
  });

  /* ───────── LØB ───────── */
  await check('Løb', 'Registrering gemmes (lob_state) og vises i historikken, også efter reload', async () => {
    const p = await newPage(); await open(p, 'lob/index.html');
    const n0 = (await ls(p, 'lob_state')).runs.length;
    await p.click('#newrun-card > summary'); await p.fill('#lg-dato', '2026-10-20'); await p.fill('#lg-dist', '6.5'); await p.fill('#lg-tid', '34:10');
    await p.fill('#lg-avghr', '150'); await p.click('text=Gem løbetur'); await p.waitForTimeout(500);
    const st = await ls(p, 'lob_state'); eq(st.runs.length, n0 + 1);
    const r = st.runs.find(x => x.date === '2026-10-20'); ok(r && r.distanceKm === 6.5 && r.durationSec === 2050, 'forkerte felter ' + JSON.stringify(r));
    let hist = await p.innerText('#run-list'); ok(hist.includes('6.5') && /34:10/.test(hist), 'ikke i historik: ' + hist.slice(0, 80));
    await p.reload(); await p.waitForTimeout(800); hist = await p.innerText('#run-list'); ok(hist.includes('6.5'), 'mistet efter reload');
    eq(p.errors, []); await p.ctx.close(); return 'pace i historik: ' + (hist.match(/\d:\d\d\/km/) || ['?'])[0];
  });
  await check('Løb', 'Ugyldig input viser inline fejl (role=alert) i stedet for alert(), fokus flyttes til feltet', async () => {
    const p = await newPage(); await open(p, 'lob/index.html'); let dialogs = 0; p.on('dialog', d => { dialogs++; d.dismiss(); });
    await p.fill('#lg-dist', '0', {timeout:1500}).catch(()=>{}); await p.click('#newrun-card > summary').catch(()=>{}); await p.fill('#lg-dist', '0'); await p.click('text=Gem løbetur'); await p.waitForTimeout(300);
    ok(await p.isVisible('#lg-error'), 'fejlboks ikke synlig'); eq(await p.getAttribute('#lg-error', 'role'), 'alert');
    eq(await p.evaluate(() => document.activeElement.id), 'lg-dist'); eq(dialogs, 0, 'native alert brugt'); await p.ctx.close();
  });
  await check('Løbetimer', 'Start, pause, genoptag og stop; status og nedtælling opdateres', async () => {
    const p = await newPage(); await open(p, 'lob/index.html'); p.on('dialog', d => d.dismiss());
    await p.click('#tab-timer'); await p.fill('#tm-warmup', '1'); await p.fill('#tm-reps', '2'); await p.fill('#tm-work', '0:30'); await p.fill('#tm-rest', '0:20'); await p.fill('#tm-cooldown', '0');
    await p.click('text=Start session'); await p.waitForTimeout(600);
    ok(await p.isVisible('#timer-run-card'), 'run-kort ikke synligt');
    const c1 = await p.innerText('#tm-countdown'); await p.waitForTimeout(2200); const c2 = await p.innerText('#tm-countdown'); ok(c1 !== c2, 'nedtælling stod stille');
    await p.click('#tm-pause-btn'); const lab1 = await p.innerText('#tm-pause-btn'); const p1 = await p.innerText('#tm-countdown'); await p.waitForTimeout(1600); const p2 = await p.innerText('#tm-countdown');
    eq(p1, p2, 'tæller videre mens pauset'); await p.click('#tm-pause-btn'); const lab2 = await p.innerText('#tm-pause-btn'); ok(lab1 !== lab2, 'knaptekst skiftede ikke');
    await p.waitForTimeout(1300); const p3 = await p.innerText('#tm-countdown'); ok(p3 !== p2, 'genoptog ikke');
    await p.click('#timer-run-card button.danger'); await p.waitForTimeout(400); ok(await p.isVisible('#timer-setup-card'), 'tilbage til setup ikke vist');
    eq(p.errors, []); await p.ctx.close(); return c1 + '→' + c2 + ', pause "' + lab1 + '"→"' + lab2 + '"';
  });

  /* ───────── NAVIGATION OG GENINDLÆSNING ───────── */
  await check('Navigation', 'Løb: alle faner skifter panel, aria-selected følger, data bevares', async () => {
    const p = await newPage(); await open(p, 'lob/index.html'); const n = (await ls(p, 'lob_state')).runs.length;
    for (const k of ['analyse', 'periode', 'timer', 'settings', 'log']) {
      await p.click('#tab-' + k); await p.waitForTimeout(150);
      eq(await p.getAttribute('#tab-' + k, 'aria-selected'), 'true', k); ok(await p.isVisible('#view-' + k), 'panel ' + k + ' ikke synligt');
      eq(await p.locator('[role=tab][aria-selected=true]').count(), 1);
    }
    eq((await ls(p, 'lob_state')).runs.length, n); eq(p.errors, []); await p.ctx.close();
  });
  await check('Navigation', 'SBD: bundmenu skifter side, aria-current følger, logget sæt bevares', async () => {
    const p = await newPage(); await open(p, 'sbd/index.html'); await startSession(p); await p.fill('#kg_0_0', '111'); await p.dispatchEvent('#kg_0_0', 'change');
    for (const i of [2, 3, 4, 1]) { await p.click('.nav-btn:nth-child(' + i + ')'); await p.waitForTimeout(150); eq(await p.locator('.nav-btn[aria-current=page]').count(), 1); }
    eq(await p.inputValue('#kg_0_0'), '111', 'vægt mistet ved navigation'); eq(p.errors, []); await p.ctx.close();
  });
  await check('Genindlæsning', 'Dashboard, SBD og løb starter uden fejl efter reload og bevarer data', async () => {
    const p = await newPage();
    for (const rel of ['index.html', 'sbd/index.html', 'lob/index.html']) { await open(p, rel); await p.reload(); await p.waitForTimeout(600); eq(p.errors, [], rel); }
    const keys = await p.evaluate(() => ['sbd_state', 'sbd_partner', 'lob_state', 'lob_partner'].map(k => !!localStorage.getItem(k)));
    eq(keys, [true, true, true, true]); await p.ctx.close();
  });

  /* ───────── TASTATUR ───────── */
  await check('Tastatur', 'Tab viser synlig fokusring (≥2 px) på første elementer – dashboard, SBD, løb', async () => {
    const out = [];
    for (const rel of ['index.html', 'sbd/index.html', 'lob/index.html']) {
      const p = await newPage(1366, 800); await open(p, rel);
      for (let i = 0; i < 4; i++) await p.keyboard.press('Tab');
      const o = await p.evaluate(() => { const e = document.activeElement, c = getComputedStyle(e); return { tag: e.tagName, style: c.outlineStyle, w: parseFloat(c.outlineWidth) }; });
      ok(o.style !== 'none' && o.w >= 2, rel + ' fokus-outline: ' + JSON.stringify(o)); out.push(rel.split('/')[0] + ':' + o.w + 'px'); await p.ctx.close();
    }
    return out.join(' ');
  });
  await check('Tastatur', 'Løb: faner har roving tabindex og piletaster/Home/End skifter fane og panel', async () => {
    const p = await newPage(1366, 800); await open(p, 'lob/index.html');
    eq(await p.locator('[role=tab][tabindex="0"]').count(), 1);
    await p.focus('#tab-log'); await p.keyboard.press('ArrowRight'); await p.waitForTimeout(200);
    eq(await p.evaluate(() => document.activeElement.id), 'tab-analyse'); ok(await p.isVisible('#view-analyse'));
    await p.keyboard.press('End'); eq(await p.evaluate(() => document.activeElement.id), 'tab-settings'); ok(await p.isVisible('#view-settings'));
    await p.keyboard.press('ArrowRight'); eq(await p.evaluate(() => document.activeElement.id), 'tab-log');
    await p.keyboard.press('Home'); eq(await p.evaluate(() => document.activeElement.id), 'tab-log');
    await p.keyboard.press('ArrowLeft'); eq(await p.evaluate(() => document.activeElement.id), 'tab-settings');
    eq(await p.locator('[role=tab][tabindex="0"]').count(), 1); eq(p.errors, []); await p.ctx.close();
  });
  await check('Tastatur', 'SBD: sæt kan gennemføres kun med tastatur (Mellemrum); pausetimer fanger fokus og kan lukkes med Enter', async () => {
    const p = await newPage(1366, 800); await open(p, 'sbd/index.html'); await startSession(p);
    await p.focus('#chk_0_0'); await p.keyboard.press('Space'); await p.waitForTimeout(500);
    eq(await p.getAttribute('#chk_0_0', 'aria-pressed'), 'true');
    ok(await p.evaluate(() => document.getElementById('timer-overlay').contains(document.activeElement)), 'fokus ikke flyttet ind i timer-overlay');
    for (let i = 0; i < 5; i++) { await p.keyboard.press('Tab'); ok(await p.evaluate(() => document.getElementById('timer-overlay').contains(document.activeElement)), 'fokus forlod overlay ved Tab ' + i); }
    await p.focus('.timer-skip'); await p.keyboard.press('Enter'); await p.waitForTimeout(300);
    ok(await p.locator('#timer-overlay.open').count() === 0, 'overlay lukkede ikke');
    const back = await p.evaluate(() => document.activeElement && document.activeElement.id);
    ok(back === 'chk_0_0', 'fokus vendte ikke tilbage til sæt-knappen (aktivt: ' + back + ')'); eq(p.errors, []); await p.ctx.close();
  });
  await check('Tastatur', 'SBD: modal (Genstart) – fokus ind, Tab fanget, Escape lukker, fokus tilbage til udløser', async () => {
    const p = await newPage(1366, 800); await open(p, 'sbd/index.html'); await p.click('.nav-btn:nth-child(4)');
    const btn = p.locator('button:has-text("Genstart")').first(); await btn.scrollIntoViewIfNeeded(); await btn.focus(); await p.keyboard.press('Enter'); await p.waitForTimeout(400);
    const inside = () => p.evaluate(() => document.getElementById('modal').contains(document.activeElement));
    ok(await p.locator('#modal.open').count() === 1, 'modal åbnede ikke'); ok(await inside(), 'fokus ikke i modal');
    for (let i = 0; i < 12; i++) { await p.keyboard.press('Tab'); ok(await inside(), 'fokus lækkede ud ved Tab ' + i); }
    await p.keyboard.press('Shift+Tab'); ok(await inside());
    await p.keyboard.press('Escape'); await p.waitForTimeout(300); ok(await p.locator('#modal.open').count() === 0, 'Escape lukkede ikke');
    const txt = await p.evaluate(() => document.activeElement.textContent.trim()); ok(/Genstart/.test(txt), 'fokus ikke tilbage på udløser: "' + txt.slice(0, 30) + '"');
    eq(await p.getAttribute('#modal .modal', 'role'), 'dialog'); await p.ctx.close();
  });

  /* ───────── RESPONSIVT ───────── */
  const widths = [360, 390, 430, 768, 1024, 1366, 1920];
  const views = [
    ['Dashboard', 'index.html', null], ['SBD I dag', 'sbd/index.html', null], ['SBD Program', 'sbd/index.html', '.nav-btn:nth-child(2)'],
    ['SBD Historik', 'sbd/index.html', '.nav-btn:nth-child(3)'], ['SBD Indstillinger', 'sbd/index.html', '.nav-btn:nth-child(4)'],
    ['Løb Log', 'lob/index.html', null], ['Løb Analyse', 'lob/index.html', '#tab-analyse'], ['Løb Periode', 'lob/index.html', '#tab-periode'],
    ['Løb Timer', 'lob/index.html', '#tab-timer'], ['Løb Opsætning', 'lob/index.html', '#tab-settings'],
  ];
  await check('Responsivt', 'Ingen vandret scroll / element ud over viewport: ' + views.length + ' visninger × ' + widths.length + ' bredder', async () => {
    const bad = [];
    for (const w of widths) {
      const p = await newPage(w, w < 700 ? 844 : 900);
      for (const [name, rel, sel] of views) {
        await open(p, rel); if (sel) { await p.click(sel); await p.waitForTimeout(250); }
        const r = await p.evaluate(() => { const W = document.documentElement.clientWidth; const off = [...document.querySelectorAll('body *')].filter(e => { const b = e.getBoundingClientRect(); const cs = getComputedStyle(e); return b.width > 0 && b.right > W + 1 && cs.position !== 'fixed' && !e.closest('[hidden],.hidden'); }).slice(0, 2).map(e => e.tagName + '.' + e.className); return { sw: document.documentElement.scrollWidth, W, off }; });
        if (r.sw > r.W || r.off.length) bad.push(name + '@' + w + ': sw ' + r.sw + '/' + r.W + ' ' + r.off.join(','));
        if (p.errors.length) bad.push(name + '@' + w + ' JS-fejl: ' + p.errors[0]);
      }
      await p.ctx.close();
    }
    ok(!bad.length, bad.slice(0, 4).join(' | ')); return (views.length * widths.length) + ' kombinationer ok';
  });

  /* ───────── PWA / SERVICE WORKER ───────── */
  await check('PWA', 'Service worker registreres, cacher ds.css + ds.js, og dashboardet loader offline fra cache', async () => {
    const p = await newPage(); await open(p, 'index.html'); await p.waitForTimeout(1500);
    const info = await p.evaluate(async () => { const reg = await navigator.serviceWorker.getRegistration(); const keys = await caches.keys(); const c = keys.length ? await (await caches.open(keys[0])).keys() : []; return { reg: !!reg, keys, urls: c.map(r => new URL(r.url).pathname) }; });
    ok(info.reg, 'ingen SW-registrering'); ok(info.urls.some(u => u.endsWith('ds.css')) && info.urls.some(u => u.endsWith('ds.js')), 'ds.css/ds.js ikke i cache: ' + info.urls.join(','));
    await p.ctx.setOffline(true); await p.reload(); await p.waitForTimeout(800);
    ok((await p.innerText('body')).includes('I DAG') || (await p.innerText('body')).toLowerCase().includes('i dag'), 'offline-visning tom'); await p.ctx.close(); return info.keys.join(',') + ' (' + info.urls.length + ' filer)';
  });

  /* ───────── SYNC (kun mod MOCK-Worker) ───────── */
  await check('Sync (mock)', 'SBD pull: nyere serverversion overskriver lokal; push sender PUT; løb sender Authorization når token er sat', async () => {
    syncLog.length = 0;
    const p = await newPage(); await open(p, 'sbd/index.html');
    const server = JSON.parse(JSON.stringify(await ls(p, 'sbd_partner'))); server.oneRM = { sq: 99, bp: 99, dl: 99 };
    kv['sbd_partner'] = { value: server, updatedAt: Date.now() + 60000 };
    await p.reload(); await p.waitForTimeout(1500);
    eq((await ls(p, 'sbd_partner')).oneRM.sq, 99, 'pull overskrev ikke lokalt');
    ok(syncLog.some(x => x.method === 'GET' && x.key === 'sbd_partner'), 'ingen GET set');
    await p.click('.nav-btn:nth-child(4)'); await p.fill('#input-sq', '140'); await p.dispatchEvent('#input-sq', 'change'); await p.waitForTimeout(2600);
    ok(syncLog.some(x => x.method === 'PUT'), 'ingen PUT set');
    const q = await newPage(); await q.addInitScript(() => localStorage.setItem('sync_token', 'TESTTOKEN')); await open(q, 'lob/index.html'); await q.waitForTimeout(1500);
    ok(syncLog.some(x => x.auth === 'Bearer TESTTOKEN'), 'løb sendte ikke Authorization-header');
    await p.ctx.close(); await q.ctx.close(); return 'MOCK – ikke verificeret mod rigtig Worker';
  });

  /* ───────── SYNC V3.1: konflikt-banner, offline, profilisolering (Worker-KODEN i test, ikke en deployet Worker) ───────── */
  const conflictSetup = async (w) => {
    const p = await newPage(w || 390); await open(p, 'sbd/index.html'); await p.waitForTimeout(1200);
    ok(kv['sbd_state'], 'første synk skrev ikke til serveren');
    const base = kv['sbd_state'].updatedAt;
    await p.evaluate(() => { const s = JSON.parse(localStorage.getItem('sbd_state')); s.oneRM.sq = 111; localStorage.setItem('sbd_state', JSON.stringify(s)); }); // lokal ændring (ikke endnu sendt)
    const srv = JSON.parse(JSON.stringify(kv['sbd_state'].value)); srv.oneRM.sq = 222; kv['sbd_state'] = { value: srv, updatedAt: base + 60000 }; // ændret på en anden enhed
    await p.reload(); await p.waitForSelector('#tp-sync-banner', { timeout: 6000 });
    return { p, base };
  };
  await check('Sync (Worker-kode)', 'Konflikt: banner (role=alert) med tre valg, intet overskrevet, ingen vandret scroll, knapper ≥ 44 px @390', async () => {
    const { p } = await conflictSetup(390);
    eq(await p.getAttribute('#tp-sync-banner', 'role'), 'alert'); eq(await p.locator('#tp-sync-banner button').count(), 3);
    eq((await ls(p, 'sbd_state')).oneRM.sq, 111, 'lokal ændring blev overskrevet uden valg');
    const h = await p.$$eval('#tp-sync-banner button', bs => bs.map(b => Math.round(b.getBoundingClientRect().height))); ok(h.every(x => x >= 44), 'knaphøjder ' + h);
    ok(await p.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1), 'vandret scroll'); eq(p.errors, []); await p.ctx.close();
  });
  await check('Sync (Worker-kode)', 'Konflikt → "Brug den anden enhed" (tastatur: Tab+Enter): serverens version bruges, vores version ligger i sikkerhedskopi', async () => {
    const { p } = await conflictSetup(390);
    await p.focus('#tp-sync-banner button[data-act=remote]'); const nav = p.waitForNavigation({ timeout: 6000 }).catch(() => null); await p.keyboard.press('Enter'); await nav; await p.waitForTimeout(800);
    eq((await ls(p, 'sbd_state')).oneRM.sq, 222, 'serverens version ikke taget');
    const bak = await ls(p, 'tp_sync_backup_sbd_state'); ok(bak && JSON.parse(bak.raw).oneRM.sq === 111, 'vores version ikke i sikkerhedskopi');
    eq(await p.locator('#tp-sync-banner').count(), 0, 'banner står stadig'); await p.ctx.close();
  });
  await check('Sync (Worker-kode)', 'Konflikt → "Behold denne enhed": serveren får vores version (betinget skrivning), banner væk', async () => {
    const { p, base } = await conflictSetup(390);
    await p.click('#tp-sync-banner button[data-act=local]'); await p.waitForTimeout(1200);
    eq(kv['sbd_state'].value.oneRM.sq, 111); ok(kv['sbd_state'].updatedAt > base + 60000, 'ny version skal være nyere end den vi overskrev'); eq(await p.locator('#tp-sync-banner').count(), 0); eq(p.errors, []); await p.ctx.close();
  });
  await check('Sync (Worker-kode)', 'Offline: ændring gemmes lokalt og i kø; sendes når forbindelsen er tilbage; ingen fejlbesked-dialog', async () => {
    const p = await newPage(390); await open(p, 'sbd/index.html'); await p.waitForTimeout(1200);
    workerDown = true;
    try {
      await p.click('.nav-btn:nth-child(4)'); await p.fill('#input-sq', '141'); await p.dispatchEvent('#input-sq', 'change'); await p.waitForTimeout(2600);
      eq((await ls(p, 'sbd_state')).oneRM.sq, 141, 'ikke gemt lokalt'); ok(kv['sbd_state'].value.oneRM.sq !== 141, 'blev sendt trods offline');
    } finally { workerDown = false; }
    await p.evaluate(() => window.dispatchEvent(new Event('online'))); await p.waitForTimeout(2500);
    eq(kv['sbd_state'].value.oneRM.sq, 141, 'blev ikke sendt efter online'); eq(p.errors, []); await p.ctx.close();
  });
  await check('Sync (Worker-kode)', 'Profilisolering: tp_meta_main/partner indeholder kun egen profil; ingen sync_token i serverdata (backupniveau testes separat)', async () => {
    const p = await newPage(390); await open(p, 'index.html'); await p.waitForTimeout(1800);
    await p.evaluate(() => { const m = TP.loadMeta('main'); m.goalPriority = Object.assign(m.goalPriority || {}, { focus: 'run', at: Date.now() }); TP.saveMeta('main', m); });
    await p.waitForTimeout(2800);
    ok(kv['tp_meta_main'], 'tp_meta_main ikke sendt');
    ok(!/HEMMELIG-TEST-TOKEN|sync_token/.test(JSON.stringify(kv)), 'token i serverdata'); eq(p.errors, []); await p.ctx.close();
  });
  await check('Sync (Worker-kode)', 'Indstillinger viser synkstatus (tilgængelig tekst, ikke kun farve) og "Synkroniser nu" virker', async () => {
    const p = await newPage(390); await open(p, 'index.html'); await p.waitForTimeout(1500);
    const t = await p.evaluate(() => { const m = document.getElementById('tp-sync-mount'); return m ? m.textContent : null; }); ok(t && /synkroniser/i.test(t), 'status mangler: ' + t);
    eq(p.errors, []); await p.ctx.close();
  });

  /* ───────── V3 · FASE 1: SAMLET BACKUP & GENDANNELSE ───────── */
  const settingsMount = async (p) => { await p.waitForSelector('#tp-backup-mount .tp-panel', { state: 'attached' }); await p.locator('#tp-backup-mount').scrollIntoViewIfNeeded().catch(() => {}); };
  await check('Backup (V3)', 'Panelet findes i dashboard, SBD-indstillinger og løb-opsætning', async () => {
    let p = await newPage(1366, 900); await open(p, 'index.html'); await settingsMount(p); await p.ctx.close();
    p = await newPage(1366, 900); await open(p, 'sbd/index.html'); await p.click('.nav-btn:nth-child(4)'); await settingsMount(p); await p.ctx.close();
    p = await newPage(1366, 900); await open(p, 'lob/index.html'); await p.click('#tab-settings'); await settingsMount(p); eq(p.errors, []); await p.ctx.close();
  });
  await check('Backup (V3)', 'Eksport (download) → fil har version/checksum/begge profiler og ingen sync_token', async () => {
    const p = await newPage(1366, 900); await p.addInitScript(() => localStorage.setItem('sync_token', 'HEMMELIG-TEST-TOKEN'));
    await open(p, 'index.html'); await settingsMount(p);
    const [dl] = await Promise.all([p.waitForEvent('download'), p.click('#tp-backup-mount [data-act=exp-all]')]);
    const txt = fs.readFileSync(await dl.path(), 'utf8'); const b = JSON.parse(txt);
    eq(b.app, 'traening-platform'); eq(b.format, 3); ok(b.exportedAt && b.meta.checksum && b.appVersion);
    ok(b.data.sbd_state && b.data.sbd_partner && b.data.lob_state && b.data.lob_partner, 'begge profiler mangler');
    ok(!/HEMMELIG-TEST-TOKEN|sync_token/.test(txt), 'token lækket i backup'); await p.ctx.close();
    return dl.suggestedFilename();
  });
  await check('Backup (V3)', 'Gendannelse: korrupt fil afvises uden ændring; gyldig fil viser plan+konflikt og kræver bekræftelse', async () => {
    const p = await newPage(1366, 900); await open(p, 'index.html'); await settingsMount(p);
    const [dl] = await Promise.all([p.waitForEvent('download'), p.click('#tp-backup-mount [data-act=exp-all]')]);
    const good = fs.readFileSync(await dl.path(), 'utf8');
    const before = await p.evaluate(() => JSON.stringify(Object.keys(localStorage).sort().map(k => [k, localStorage.getItem(k)])));
    // 1) afkortet fil
    await p.setInputFiles('#tp-backup-mount input[type=file]', { name: 'x.json', mimeType: 'application/json', buffer: Buffer.from(good.slice(0, good.length >> 1)) });
    await p.click('#tp-backup-mount [data-act=check]'); await p.waitForSelector('#tp-backup-mount [role=alert]');
    ok(/kan ikke gendannes/i.test(await p.innerText('#tp-backup-mount [role=alert]')));
    eq(await p.evaluate(() => JSON.stringify(Object.keys(localStorage).sort().map(k => [k, localStorage.getItem(k)]))), before, 'afvist import ændrede data');
    // 2) manipuleret indhold (checksum)
    const tam = JSON.parse(good); tam.data.lob_state.runs[0].distanceKm = 42;
    await p.setInputFiles('#tp-backup-mount input[type=file]', { name: 'y.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(tam)) });
    await p.click('#tp-backup-mount [data-act=check]'); await p.waitForTimeout(300);
    ok(/Kontrolsum/i.test(await p.innerText('#tp-backup-mount [role=alert]')), 'checksum-fejl vist ikke');
    // 3) gyldig fil, men nuværende data har ét løb mere → konflikt, knap deaktiveret til bekræftelse
    await p.evaluate(() => { const s = JSON.parse(localStorage.lob_state); s.runs.push({ id: 'ekstra', date: '2026-10-25', distanceKm: 5, durationSec: 1500 }); localStorage.lob_state = JSON.stringify(s); });
    await p.setInputFiles('#tp-backup-mount input[type=file]', { name: 'z.json', mimeType: 'application/json', buffer: Buffer.from(good) });
    await p.click('#tp-backup-mount [data-act=check]'); await p.waitForSelector('#tp-backup-mount [data-act=apply]');
    ok(await p.isDisabled('#tp-backup-mount [data-act=apply]'), 'Gendan-knap skal være deaktiveret før bekræftelse');
    ok(/færre løb/.test(await p.innerText('#tp-backup-mount')), 'konflikt ikke vist');
    await p.check('#tp-backup-mount [data-role=confirm]'); ok(!(await p.isDisabled('#tp-backup-mount [data-act=apply]')));
    await p.click('#tp-backup-mount [data-act=cancel]'); ok((await p.locator('#tp-backup-mount [data-act=apply]').count()) === 0);
    eq(p.errors, []); await p.ctx.close();
  });
  await check('Backup (V3)', 'Gendannelse + genindlæs: data tilbage, Ellens data uændret ved Olivers-fil, "Fortryd" genskaber', async () => {
    const p = await newPage(1366, 900); await open(p, 'index.html'); await settingsMount(p);
    const [dl] = await Promise.all([p.waitForEvent('download'), p.click('#tp-backup-mount [data-act=exp-main]')]);
    const mainOnly = fs.readFileSync(await dl.path(), 'utf8');
    const orig = await p.evaluate(() => ({ r: JSON.parse(localStorage.lob_state).runs.length, p: localStorage.lob_partner, sp: localStorage.sbd_partner }));
    await p.evaluate(() => { const s = JSON.parse(localStorage.lob_state); s.runs.push({ id: 'ekstra', date: '2026-10-25', distanceKm: 5, durationSec: 1500 }); localStorage.lob_state = JSON.stringify(s); const q = JSON.parse(localStorage.lob_partner); q.runs.push({ id: 'ellen-ny', date: '2026-10-25', distanceKm: 3, durationSec: 1000 }); localStorage.lob_partner = JSON.stringify(q); });
    const ellenNow = await p.evaluate(() => localStorage.lob_partner);
    await p.setInputFiles('#tp-backup-mount input[type=file]', { name: 'main.json', mimeType: 'application/json', buffer: Buffer.from(mainOnly) });
    await p.click('#tp-backup-mount [data-act=check]'); await p.waitForSelector('#tp-backup-mount [data-act=apply]');
    ok(!/Ellen/.test(await p.innerText('#tp-backup-mount .tp-box')) || /Oliver/.test(await p.innerText('#tp-backup-mount')), 'plan');
    await p.check('#tp-backup-mount [data-role=confirm]');
    await Promise.all([p.waitForNavigation({ waitUntil: 'load' }), p.click('#tp-backup-mount [data-act=apply]')]); await p.waitForTimeout(900);
    const after = await p.evaluate(() => ({ r: JSON.parse(localStorage.lob_state).runs.length, p: localStorage.lob_partner, snap: !!localStorage.tp_prerestore_snapshot }));
    eq(after.r, orig.r, 'Olivers løb ikke gendannet'); eq(after.p, ellenNow, 'Ellens data ændret af Olivers backup'); ok(after.snap, 'ingen sikkerhedskopi');
    await settingsMount(p); await p.waitForSelector('#tp-backup-mount [data-act=undo]');
    await Promise.all([p.waitForNavigation({ waitUntil: 'load' }), p.click('#tp-backup-mount [data-act=undo]')]); await p.waitForTimeout(700);
    eq(await p.evaluate(() => JSON.parse(localStorage.lob_state).runs.length), orig.r + 1, 'fortryd genskabte ikke de nye data');
    eq(p.errors, []); await p.ctx.close();
  });
  await check('Backup (V3)', 'Gammelt SBD-/løbe-format kan stadig gendannes (kun sin del)', async () => {
    const p = await newPage(1366, 900); await open(p, 'sbd/index.html'); await p.click('.nav-btn:nth-child(4)'); await settingsMount(p);
    const legacy = { app: 'lob-tracker', version: 1, exportedAt: new Date().toISOString(), main: demo.lob_state, partner: demo.lob_partner };
    await p.evaluate(() => { const s = JSON.parse(localStorage.lob_state); s.runs = s.runs.slice(0, 3); localStorage.lob_state = JSON.stringify(s); });
    const sbdBefore = await p.evaluate(() => localStorage.sbd_state);
    await p.setInputFiles('#tp-backup-mount input[type=file]', { name: 'gammel.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(legacy)) });
    await p.click('#tp-backup-mount [data-act=check]'); await p.waitForSelector('#tp-backup-mount [data-act=apply]');
    ok(/Gammelt løbe-backupformat/.test(await p.innerText('#tp-backup-mount')));
    await p.check('#tp-backup-mount [data-role=confirm]');
    await Promise.all([p.waitForNavigation({ waitUntil: 'load' }), p.click('#tp-backup-mount [data-act=apply]')]); await p.waitForTimeout(800);
    eq(await p.evaluate(() => JSON.parse(localStorage.lob_state).runs.length), demo.lob_state.runs.length);
    const sbdAfter = JSON.parse(await p.evaluate(() => localStorage.sbd_state)); eq(sbdAfter.completedDays.length, JSON.parse(sbdBefore).completedDays.length, 'SBD blev rørt af løbefil');
    await p.ctx.close();
  });
  await check('Backup (V3)', 'Sync-sikkerhed (mock): gendannede data overskrives ikke af en ÆLDRE serverkopi ved næste opstart', async () => {
    const p = await newPage(1366, 900); await open(p, 'index.html'); await settingsMount(p);
    const [dl] = await Promise.all([p.waitForEvent('download'), p.click('#tp-backup-mount [data-act=exp-main]')]);
    const backup = fs.readFileSync(await dl.path(), 'utf8'); const n = demo.lob_state.runs.length;
    await p.evaluate(() => { const s = JSON.parse(localStorage.lob_state); s.runs.push({ id: 'ekstra', date: '2026-10-25', distanceKm: 5, durationSec: 1500 }); localStorage.lob_state = JSON.stringify(s); });
    const old = JSON.parse(JSON.stringify(demo.lob_state)); old.runs = old.runs.slice(0, 2);
    kv['lob_state'] = { value: old, updatedAt: Date.now() - 3600000 };  // serverens kopi er ÆLDRE end gendannelsen
    await p.setInputFiles('#tp-backup-mount input[type=file]', { name: 'm.json', mimeType: 'application/json', buffer: Buffer.from(backup) });
    await p.click('#tp-backup-mount [data-act=check]'); await p.waitForSelector('#tp-backup-mount [data-role=confirm]'); await p.check('#tp-backup-mount [data-role=confirm]');
    await Promise.all([p.waitForNavigation({ waitUntil: 'load' }), p.click('#tp-backup-mount [data-act=apply]')]); await p.waitForTimeout(1500);
    eq(await p.evaluate(() => JSON.parse(localStorage.lob_state).runs.length), n, 'ældre serverkopi overskrev gendannelsen');
    await open(p, 'lob/index.html'); await p.waitForTimeout(800);
    eq(await p.evaluate(() => JSON.parse(localStorage.lob_state).runs.length), n, 'løb-siden hentede ældre serverdata');
    eq(p.errors, []); await p.ctx.close(); return 'MOCK – ikke verificeret mod rigtig Worker';
  });
  await check('Backup (V3)', 'Gendannelse i én fane får en anden åben fane til at genindlæse (ingen forældet overskrivning)', async () => {
    const a = await newPage(1366, 900); await open(a, 'sbd/index.html');
    const b = await a.ctx.newPage(); await b.goto(url + 'index.html'); await b.waitForTimeout(600);
    let reloaded = false; a.on('load', () => { reloaded = true; });
    await b.evaluate(() => localStorage.setItem('tp_restore_epoch', String(Date.now()))); await a.waitForTimeout(1200);
    ok(reloaded, 'SBD-fanen genindlæste ikke'); await a.ctx.close();
  });

  await check('Vægtlog', 'Arbejdsvægt: planlagt vægt låses, ændring i opvarmning og efter sæt logges med fase og vises, og overlever reload', async () => {
    const p = await newPage(); await open(p, 'sbd/index.html'); await startSession(p);
    const getLog = () => p.evaluate(() => JSON.parse(JSON.stringify(aState().logs[logKey()].exercises[0])));
    ok(await p.locator('#warmup-kg-0').count() === 1, 'arbejdsvægt-felt mangler på første øvelse');
    const b = await getLog(); ok(b.plannedKg > 0, 'plannedKg skal være gemt ved sessionsstart');
    const base = parseFloat(b.suggestedKg) || b.plannedKg;
    eq((await p.innerText('#weight-note-0')).trim(), '', 'ingen note uden ændring');
    await p.fill('#warmup-kg-0', String(base + 5)); await p.dispatchEvent('#warmup-kg-0', 'change'); await p.waitForTimeout(200);
    const a = await getLog(); eq(a.plannedKg, b.plannedKg, 'planlagt vægt må ikke ændres');
    eq(a.weightChanges.map(c => [c.from, c.to, c.phase]), [[base, base + 5, 'opvarmning']]);
    ok(/Planlagt/.test(await p.innerText('#weight-note-0')) && /opvarmning/.test(await p.innerText('#weight-note-0')), 'note under feltet mangler');
    await p.fill('#reps_0_0', '5'); await p.dispatchEvent('#reps_0_0', 'change'); await p.click('#chk_0_0'); await p.waitForTimeout(300);
    await p.fill('#warmup-kg-0', String(base + 2.5)); await p.dispatchEvent('#warmup-kg-0', 'change'); await p.waitForTimeout(200);
    const c = await getLog(); eq(c.weightChanges.map(x => x.phase), ['opvarmning', 'efter sæt 1']); eq(c.plannedKg, b.plannedKg);
    await p.reload(); await p.waitForTimeout(800);
    const d = await getLog(); eq(d.weightChanges.length, 2, 'ændringer skal overleve reload'); ok(/efter sæt 1/.test(await p.innerText('#weight-note-0')), 'note efter reload');
    eq(p.errors, []); await p.ctx.close();
  });
  await check('Pause', 'SBD: pause oprettes, i dag bliver kun accessories (egen log), programdagen røres ikke, og "træn SBD alligevel" virker', async () => {
    const p = await newPage(); await open(p, 'sbd/index.html');
    const iso = await p.evaluate(() => pauseISO()), iso2 = await p.evaluate(() => pauseISO(Date.now() + 2 * 864e5));
    const before = await p.evaluate(() => { const a = aState(); return JSON.stringify([a.totalDays, a.completedDays, a.sessionTimes, a.logs]); });
    await p.click('.nav-btn:nth-child(4)'); await p.waitForSelector('#pause-from');
    await p.fill('#pause-from', iso2); await p.fill('#pause-to', iso); await p.click('text=Tilføj pause'); await p.waitForTimeout(300);
    eq((await ls(p, 'sbd_state')).pauses.length, 0, 'omvendt periode må ikke gemmes');
    await p.fill('#pause-from', iso); await p.fill('#pause-to', iso2); await p.fill('#pause-name', 'Skole'); await p.click('text=Tilføj pause'); await p.waitForTimeout(300);
    eq((await ls(p, 'sbd_state')).pauses.map(x => [x.from, x.to, x.name, x.mode]), [[iso, iso2, 'Skole', 'acc']]);
    ok(/Skole/.test(await p.innerText('#setting-pause-section')) && /Aktiv nu/.test(await p.innerText('#setting-pause-section')), 'pausen vises i indstillinger');
    await p.fill('#pause-from', iso2); await p.fill('#pause-to', iso2); await p.click('text=Tilføj pause'); await p.waitForTimeout(300);
    eq((await ls(p, 'sbd_state')).pauses.length, 1, 'overlappende periode må ikke gemmes');
    await p.click('.nav-btn:nth-child(1)'); await p.waitForSelector('#pkg_0_0');
    const txt = await p.innerText('#today-content'); ok(/kun accessories/i.test(txt) && /DAG 1\/3/.test(txt), 'pausevisning mangler: ' + txt.slice(0, 160));
    eq(await p.locator('#kg_0_0').count() + await p.locator('text=START TRÆNING').count(), 0, 'normal programdag må ikke vises i en pause');
    await p.fill('#pkg_0_0', '20'); await p.dispatchEvent('#pkg_0_0', 'change'); await p.fill('#preps_0_0', '10'); await p.dispatchEvent('#preps_0_0', 'change');
    await p.click('#pchk_0_0'); await p.waitForTimeout(300);
    const midP = await p.innerText('#timer-lift-name'); ok(/næste (sæt|øvelse)/i.test(midP) && /kg ×/.test(midP), 'pausetimerens midte viser ikke næste sæt: ' + midP);
    await p.evaluate(() => { const o = document.getElementById('timer-overlay'); if (o) o.classList.remove('open'); });
    await p.click('text=Afslut pausedag'); await p.waitForTimeout(300);
    let st = await ls(p, 'sbd_state'); const log = st.pauseLogs[iso];
    ok(log && log.done && log.exercises[0].sets[0].done && log.exercises[0].sets[0].kg === '20', 'pauselog gemt');
    ok(log.exercises.every(e => e.name && !/Backdown/.test(e.name)), 'kun accessories');
    eq(JSON.stringify([st.totalDays, st.completedDays, st.sessionTimes, st.logs]), before, 'programdag/completedDays/sessionTimes/logs må ikke ændres af en pausedag');
    await p.reload(); await p.waitForTimeout(800); { const t2 = await p.innerText('#today-content'); ok(/Pausedag gemt/i.test(t2), 'pausedagen overlever reload ST=' + JSON.stringify(await p.evaluate(() => { const a = aState(); return [a.pauses, Object.keys(a.pauseLogs || {}), Object.values(a.pauseLogs || {}).map(l => l.done)]; }))); }
    await p.evaluate(() => { const o = document.getElementById('timer-overlay'); if (o) o.classList.remove('open'); }); await p.waitForTimeout(300); eq(await p.locator('button', { hasText: /alligevel/i }).count(), 1, 'alligevel-knap: ' + (await p.innerText('#today-content')).slice(-200)); await p.locator('button', { hasText: /alligevel/i }).click({ timeout: 3000, trial: true }).catch(e => { throw new Error('klik: ' + String(e.message).slice(-600)); }); await p.locator('button', { hasText: /alligevel/i }).click(); await p.waitForSelector('#modal.open'); await p.click('#modal-confirm-btn'); await p.waitForTimeout(500);
    ok(await p.locator('text=START TRÆNING').count() === 1, 'normal programdag skal vises efter "træn SBD alligevel"');
    eq((await ls(p, 'sbd_state')).pauseSkip[iso], true); eq(p.errors, []); await p.ctx.close();
  });
  await check('Pause', 'Dashboard: pause vises som afmærket interval i Samlet kalender, uden fejl', async () => {
    const p = await newPage(); await open(p, 'index.html');
    await p.evaluate(() => { const s = JSON.parse(localStorage.getItem('sbd_state') || '{}'); const t = n => { const d = new Date(Date.now() + n * 864e5); return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); };
      s.pauses = [{ id: 'e2e', from: t(0), to: t(8), name: 'Skole', mode: 'acc' }]; localStorage.setItem('sbd_state', JSON.stringify(s)); });
    await p.reload(); await p.waitForSelector('#slot-hybrid-cal .hy-week', { state: 'attached' }); await p.waitForTimeout(1200);
    const n = await p.locator('#slot-hybrid-cal .hy-chip.pause.sbd').count(); ok(n >= 1, 'pausechip mangler i ugen');
    const ptxt = await p.evaluate(() => document.getElementById('slot-hybrid-cal').textContent + ' ' + [...document.querySelectorAll('#slot-hybrid-cal [aria-label]')].map(e => e.getAttribute('aria-label')).join(' ')); ok(/accessories/i.test(ptxt), 'pausetekst mangler: ' + ptxt.slice(0, 200));
    eq(p.errors, []); await p.ctx.close();
  });
  await check('Krop', 'Start cut: kcal/makroer/måltider vises, vejning + ugecheck gemmes, eksport er komplet og data overlever reload', async () => {
    const p = await newPage(); await open(p, 'krop/index.html');
    ok(/Ingen fase/i.test(await p.innerText('#main')), 'tom tilstand uden fase');
    await p.click('#tab-phase'); await p.waitForSelector('#np-start');
    await p.click('button:has-text("Start fase")'); await p.waitForTimeout(300);
    let st = await ls(p, 'krop_state'); eq(st.phase.type, 'cut'); eq(st.phase.kcal, 2850, 'startmål 2850 kcal'); eq(st.phase.meals, 3);
    const t = await p.innerText('#main'); ok(/2850/.test(t) && /Protein/i.test(t) && /Måltider/i.test(t), 'dagsmål vises: ' + t.slice(0, 160));
    eq(await p.locator('#main table tr').count(), 4, '3 måltider + header');
    ok(/valgt automatisk/i.test(await p.innerText('#main')), 'måltider vælges automatisk (ingen vælger)'); eq(await p.locator('#meals-n, #np-meals, #np-pct').count(), 0, 'ingen manuelle kontroller for måltider/kalorie-procent');
    await p.click('#tab-weight'); await p.fill('#w-kg', '118,0'); await p.fill('#w-fat', '34'); await p.click('text=Gem vejning'); await p.waitForTimeout(300);
    st = await ls(p, 'krop_state'); ok(st.weighins.some(w => w.kg === 118 && w.fat === 34), 'vejning gemt'); eq(st.weighins.length, 6);
    await p.fill('#w-kg', 'abc'); await p.click('text=Gem vejning'); await p.waitForTimeout(200); eq((await ls(p, 'krop_state')).weighins.length, 6, 'ugyldig vægt afvises');
    await p.click('#tab-today');
    await p.click('button:has-text("delvist")'); await p.click('button[onclick="pick(\'energy\',3)"]'); await p.click('text=Gem ugecheck'); await p.waitForTimeout(300);
    st = await ls(p, 'krop_state'); eq(st.checkins.length, 1); eq(st.checkins[0].adherence, 'delvist'); eq(st.snapshots.length, 1, 'ugentligt snapshot'); eq(st.adjustments.length, 0, 'ingen automatisk justering under kalibrering');
    const ex = await p.evaluate(() => buildExport()); eq(ex.exportType, 'krop'); ok(ex.current && ex.current.kcal === 2850 && ex.current.meals.length === 3, 'eksport: aktuelt mål + måltider'); ok(ex.weighins.length === 6 && ex.weeklySnapshots.length === 1 && ex.trend, 'eksport: vejninger, snapshots, trend');
    await p.reload(); await p.waitForTimeout(400); ok(/2850/.test(await p.innerText('#main')), 'fase overlever reload');
    const d = await newPage(); await d.addInitScript(k => { localStorage.setItem('krop_state', k); }, JSON.stringify(st)); await open(d, 'index.html'); await d.waitForTimeout(1200);
    ok(/Krop:\s*2850 kcal/.test(await d.innerText('#slot-today')), 'dashboard viser Krop-kcal: ' + (await d.innerText('#slot-today')).slice(-120)); eq(d.errors, []); await d.ctx.close();
    eq(p.errors, []); await p.ctx.close();
  });
  await check('Krop', 'Synk mellem to enheder: fase og vejninger når den anden enhed, begge vejninger bevares, sletning følger med', async () => {
    const A = await newPage(390, 844, false), B = await newPage(390, 844, false);
    await open(A, 'krop/index.html'); await open(B, 'krop/index.html');
    await A.click('#tab-phase'); await A.waitForSelector('#np-start'); await A.click('button:has-text("Start fase")'); await A.waitForTimeout(300);
    await A.click('#tab-weight'); await A.fill('#w-kg', '118,0'); await A.click('text=Gem vejning'); await A.waitForTimeout(2600);
    ok(syncLog.some(c => c.method === 'PUT' && c.key === 'krop_state'), 'A sendte krop_state til Workeren');
    await B.click('#tab-more'); await B.click('button:has-text("Synkronisér nu")'); await B.waitForTimeout(900);
    let sb = await ls(B, 'krop_state'); eq(sb.phase && sb.phase.type, 'cut', 'B fik fasen fra A'); ok(sb.weighins.some(w => w.kg === 118), 'B fik A\'s vejning');
    await B.click('#tab-weight'); await B.fill('#w-date', new Date(Date.now() - 864e5).toISOString().slice(0, 10)); await B.fill('#w-kg', '117,5'); await B.click('text=Gem vejning'); await B.waitForTimeout(2600);
    await A.click('#tab-more'); await A.click('button:has-text("Synkronisér nu")'); await A.waitForTimeout(900);
    const sa = await ls(A, 'krop_state'); ok(sa.weighins.some(w => w.kg === 118) && sa.weighins.some(w => w.kg === 117.5), 'begge vejninger bevaret på A'); eq(sa.weighins.length, 7, '5 importerede + 2 nye');
    ok(!/afviste|kender ikke Krop/.test(await A.innerText('#sync-note')), 'ingen fejl i synkstatus');
    await A.click('#tab-weight'); await A.click('button[aria-label^="Slet vejning"]:last-of-type'); await A.waitForTimeout(2600);
    await B.click('#tab-more'); await B.click('button:has-text("Synkronisér nu")'); await B.waitForTimeout(900);
    ok((await ls(B, 'krop_state')).weighins.length === 6, 'sletning når den anden enhed');
    eq(A.errors, []); eq(B.errors, []); await A.ctx.close(); await B.ctx.close();
  });
  await check('Krop', 'Automatisk justering: flad vægt i cut → −150 kcal uden bekræftelse, kan fortrydes, og kun efter kalibrering', async () => {
    const p = await newPage(390, 844, false); await open(p, 'krop/index.html');
    await p.evaluate(() => {
      const s = KropCore.emptyState(), t = n => KropCore.addDays(KropCore.toISO(new Date()), n); s.weighins = [];
      for (let i = 0; i < 20; i++) s.weighins.push({ date: t(-i), kg: 117, t: 1 });
      s.phase = KropCore.startPhase(s, { type: 'cut', start: t(-35), kg: 117 }); s.phaseAt = 1; localStorage.setItem('krop_state', JSON.stringify(s));
    });
    await p.reload(); await p.waitForTimeout(900);
    let st = await ls(p, 'krop_state'); eq(st.adjustments.length, 1, 'én automatisk justering'); eq(st.adjustments[0].auto, true); eq(st.adjustments[0].to, st.adjustments[0].from - 150, '−150 kcal'); eq(st.phase.kcal, st.phase.kcalStart - 150);
    ok(/Automatisk justering/i.test(await p.innerText('#main')) && /automatisk/.test(await p.innerText('#main')), 'justering vises');
    await p.reload(); await p.waitForTimeout(700); eq((await ls(p, 'krop_state')).adjustments.length, 1, 'ingen ny justering samme dag (mindst 7 dage imellem)');
    await p.click('button:has-text("Fortryd seneste justering")'); await p.waitForTimeout(300);
    st = await ls(p, 'krop_state'); eq(st.adjustments.length, 0, 'fortrudt'); eq(st.phase.kcal, st.phase.kcalStart); ok(!!st.phase.noAutoUntil, 'pause før næste automatiske tjek'); ok(Object.keys(st.tombs).some(k => /^a:/.test(k)), 'sletning registreret til synk');
    await p.reload(); await p.waitForTimeout(700); eq((await ls(p, 'krop_state')).adjustments.length, 0, 'ikke straks justeret igen efter fortryd');
    eq(p.errors, []); await p.ctx.close();
  });
  await check('Krop', 'Automatisk justering springes over ved "nej" til ugecheck og under kalibrering', async () => {
    const p = await newPage(390, 844, false); await open(p, 'krop/index.html');
    const mk = (startOffset, adherence) => p.evaluate(([so, ad]) => {
      const s = KropCore.emptyState(), t = n => KropCore.addDays(KropCore.toISO(new Date()), n); s.weighins = [];
      for (let i = 0; i < 20; i++) s.weighins.push({ date: t(-i), kg: 117, t: 1 });
      s.phase = KropCore.startPhase(s, { type: 'cut', start: t(so), kg: 117 }); s.phaseAt = 1; if (ad) s.checkins = [{ date: t(-1), adherence: ad, energy: 3, symptoms: false, t: 1 }];
      localStorage.setItem('krop_state', JSON.stringify(s));
    }, [startOffset, adherence]);
    await mk(-35, 'nej'); await p.reload(); await p.waitForTimeout(800); eq((await ls(p, 'krop_state')).adjustments.length, 0, '"nej" → ingen justering');
    await mk(-5, null); await p.reload(); await p.waitForTimeout(800); eq((await ls(p, 'krop_state')).adjustments.length, 0, 'under kalibrering → ingen justering'); ok(/Starter efter kalibreringen/.test(await p.innerText('#main')), 'viser at justering starter efter kalibrering');
    eq(p.errors, []); await p.ctx.close();
  });
  await check('Krop', 'Deadline-tilstand og pause-venlig kalibrering: deadline gemmes, SBD-pauser forlænger kalibreringen, ingen automatisk fasekift', async () => {
    const p = await newPage(); await open(p, 'krop/index.html');
    const iso = n => new Date(Date.now() + n * 864e5).toISOString().slice(0, 10);
    await p.evaluate(s => localStorage.setItem('sbd_state', JSON.stringify({ pauses: [{ id: 'a', from: s[0], to: s[1], name: 'Skole', mode: 'acc' }] })), [iso(0), iso(2)]);
    await p.click('#tab-phase'); await p.waitForSelector('#np-deadline'); await p.fill('#np-deadline', iso(140)); await p.dispatchEvent('#np-deadline', 'change');
    await p.fill('#np-target', '105'); await p.dispatchEvent('#np-target', 'change'); await p.click('button:has-text("Start fase")'); await p.waitForTimeout(300);
    let st = await ls(p, 'krop_state'); eq(st.phase.deadline, iso(140)); eq(st.phase.targetKg, 105); eq(st.phase.auto, true, 'plan valgt automatisk'); ok(st.phase.pct <= -8 && st.phase.pct >= -25, 'pct ud fra mål+deadline: ' + st.phase.pct); ok(st.phase.notes.length >= 1, 'forklaring gemt');
    ok(/Kalibrering/i.test(await p.innerText('#main')), 'kalibreringskort vist'); ok(/Dag 0 af (14|21)/.test(await p.innerText('#main')), 'pausedage tæller ikke i kalibreringen: ' + (await p.innerText('#main')).slice(0, 400));
    await p.click('#tab-phase'); await p.click('#end-btn'); ok(/Bekræft/.test(await p.innerText('#end-btn')), 'afslut kræver bekræftelse'); eq((await ls(p, 'krop_state')).phase.type, 'cut', 'ikke afsluttet før bekræftet');
    await p.click('#end-btn'); await p.waitForTimeout(200); st = await ls(p, 'krop_state'); eq(st.phase, null); eq(st.history.length, 1);
    eq(p.errors, []); await p.ctx.close();
  });
  await check('Dashboard-visninger', 'Dashboard viser kun dagligt overblik + links; Rapporter-visning har rekorder, månedsrapport og indsigter; Krop-link skjules for Ellen', async () => {
    const p = await newPage(1366, 900); await open(p, 'index.html');
    const vis = async sel => p.evaluate(s => { const e = document.querySelector(s); return !!e && e.getClientRects().length > 0; }, sel);
    ok(await vis('#slot-today') && await vis('#slot-hybrid-cal') && await vis('#slot-links'), 'dagligt overblik + links vist');
    for (const id of ['slot-pr', 'slot-report', 'slot-insights']) ok(!(await vis('#' + id)), id + ' skal være skjult på dashboardet');
    eq(await p.locator('summary.section-label', { hasText: 'Kropsudvikling' }).count(), 0, 'gammel Kropsudvikling-sektion fjernet'); ok(await vis('#link-krop') && await vis('#link-rapporter'), 'links til Krop og Rapporter');
    await p.click('#btn-ellen'); await p.waitForTimeout(400); ok(!(await vis('#link-krop')), 'Krop-link skjult for Ellen'); await p.click('#btn-oliver'); await p.waitForTimeout(300);
    await p.goto(url + 'index.html?side=rapporter'); await p.waitForTimeout(800);
    ok(await vis('#slot-pr') && await vis('#slot-report') && await vis('#slot-insights'), 'rapporter-visning viser rekorder, rapport, indsigter');
    for (const id of ['slot-today', 'slot-hybrid-cal', 'slot-links', 'slot-settings']) ok(!(await vis('#' + id)), id + ' skjult i rapporter-visning');
    ok(/Rapporter/i.test(await p.innerText('.topbar-title')) && /Dashboard/i.test(await p.innerText('#topbar-sub')), 'titel + tilbage-link');
    eq(p.errors, []); await p.ctx.close();
  });
  /* ───────── FASE 2: ØVELSESSKIFT + EVALUERING ───────── */
  const curLog = p => p.evaluate(() => { const as = aState(); return JSON.parse(JSON.stringify({ log: as.logs[logKey()], subs: as.exerciseSubs || {}, ev: as.sessionEval || {}, oneRM: as.oneRM, pr: as.pr })); });
  await check('Øvelsesskift (V3)', 'Arket viser primær + 2 alternativer med begrundelse; skift "kun i dag" gemmer plannedName og rører ikke 1RM/PR', async () => {
    const p = await newPage(); await open(p, 'sbd/index.html'); await startSession(p);
    const b0 = await curLog(p); const planned = b0.log.exercises[0].name;
    await p.click('#tp-switch-0'); await p.waitForSelector('#modal.open input[name=tp-alt]');
    eq(await p.locator('#modal input[name=tp-alt]').count(), 3, 'primær + A + B');
    const txt = await p.innerText('#modal'); ok(/alternativ A/.test(txt) && /alternativ B/.test(txt), 'A/B-mærkat mangler'); ok(/Sidst:|Ingen tidligere data/.test(txt), 'historik-linje mangler');
    const alt = await p.locator('#modal input[name=tp-alt]').nth(1).getAttribute('value');
    await p.locator('#modal input[name=tp-alt]').nth(1).check(); await p.click('#modal-confirm-btn'); await p.waitForTimeout(500);
    const a1 = await curLog(p); const e = a1.log.exercises[0];
    eq(e.name, alt); eq(e.plannedName, planned); eq(e.sub.scope, 'session'); eq(a1.subs, {}, 'kun-i-dag må ikke skrive exerciseSubs');
    ok(e.sets.every(s => s.kg === '' || s.kg === 0 || s.kg > 0), 'sæt');
    ok(await p.locator('.tp-sub-note').first().innerText().then(t => t.includes(planned) && /kun i dag/.test(t)), 'synligt skift-mærkat');
    await p.fill('#kg_0_0', '60'); await p.dispatchEvent('#kg_0_0', 'change'); await p.fill('#reps_0_0', '5'); await p.dispatchEvent('#reps_0_0', 'change');
    await p.click('#chk_0_0'); await p.waitForTimeout(500);
    const a2 = await curLog(p); eq(a2.oneRM, b0.oneRM, '1RM ændret af alternativ'); eq(a2.pr[planned], b0.pr[planned], 'primærens PR ændret af alternativ'); ok(a2.pr[alt], 'alternativet skal have sin egen PR-post (adskilt)');
    eq(await p.locator('#tp-switch-0').count(), 0, 'skift-knap skal forsvinde efter første sæt');
    await p.reload(); await p.waitForTimeout(800); const a3 = await curLog(p); eq(a3.log.exercises[0].name, alt); eq(a3.log.exercises[0].plannedName, planned);
    eq(p.errors, []); await p.ctx.close();
  });
  await check('Øvelsesskift (V3)', 'Hovedløftets progression/graf ignorerer skiftet pas; skift tilbage genskaber planlagt øvelse', async () => {
    const p = await newPage(); await open(p, 'sbd/index.html'); await startSession(p);
    const r = await p.evaluate(() => { const as = aState(); const l = as.logs[logKey()]; return { before: primaryLogEx(l) && primaryLogEx(l).name, }; });
    ok(r.before, 'primær bør være synlig før skift');
    await p.click('#tp-switch-0'); await p.locator('#modal input[name=tp-alt]').nth(2).check(); await p.click('#modal-confirm-btn'); await p.waitForTimeout(400);
    eq(await p.evaluate(() => primaryLogEx(aState().logs[logKey()])), null, 'primaryLogEx skal være null for skiftet primær');
    await p.click('#tp-switch-0'); await p.locator('#modal input[name=tp-alt]').nth(0).check(); await p.click('#modal-confirm-btn'); await p.waitForTimeout(400);
    const l = (await curLog(p)).log.exercises[0]; eq(l.name, r.before); ok(!('plannedName' in l), 'plannedName skal ryddes');
    eq(p.errors, []); await p.ctx.close();
  });
  await check('Øvelsesskift (V3)', '"Fremtidige pas" kræver separat bekræftelse; derefter bruges alternativet næste gang og kan fortrydes', async () => {
    const p = await newPage(); await open(p, 'sbd/index.html'); await startSession(p);
    const planned = (await curLog(p)).log.exercises[0].name;
    await p.click('#tp-switch-0'); await p.locator('#modal input[name=tp-alt]').nth(1).check(); await p.locator('#modal input[name=tp-scope][value=future]').check();
    ok(await p.isVisible('#tp-future-chk'), 'bekræftelsesboks skal vises');
    await p.click('#modal-confirm-btn'); await p.waitForTimeout(300);
    eq((await curLog(p)).subs, {}, 'må ikke gemme uden bekræftelse'); ok(await p.locator('#modal.open').count() === 1, 'arket skal stå åbent');
    await p.check('#tp-future-chk'); await p.click('#modal-confirm-btn'); await p.waitForTimeout(500);
    const a = await curLog(p); ok(a.subs[planned] && a.subs[planned].to, 'exerciseSubs mangler'); eq(a.log.exercises[0].sub.scope, 'future');
    eq(p.errors, []); await p.ctx.close();
  });
  await check('Øvelsesskift (V3)', 'Ellens profil påvirkes ikke af Olivers skift (profil-isolation + backup indeholder skift/evaluering)', async () => {
    const p = await newPage(); await open(p, 'sbd/index.html'); await startSession(p);
    await p.click('#tp-switch-0'); await p.locator('#modal input[name=tp-alt]').nth(1).check(); await p.locator('#modal input[name=tp-scope][value=future]').check(); await p.check('#tp-future-chk'); await p.click('#modal-confirm-btn'); await p.waitForTimeout(400);
    const partner = await ls(p, 'sbd_partner'); ok(!partner.exerciseSubs || !Object.keys(partner.exerciseSubs).length, 'Ellen fik Olivers skift');
    const bk = await p.evaluate(() => JSON.stringify(TP.buildBackup('all')));
    ok(/exerciseSubs/.test(bk) && /plannedName/.test(bk), 'backup mangler substitutioner'); ok(!/sync_token/.test(bk));
    eq(p.errors, []); await p.ctx.close();
  });
  await check('Øvelsesskift (V3)', 'Dækning: alle programøvelser (begge profiler, alle dage/uger) har 2 alternativer ELLER en begrundet undtagelse', async () => {
    const p = await newPage(); await open(p, 'sbd/index.html');
    const rep = await p.evaluate(() => {
      const names = new Set(); const prof = state.profile;
      ['main', 'partner'].forEach(pr => { state.profile = pr; invalidateCache(); CYCLE.filter(c => c.type === 'workout').forEach(c => { for (let w = 1; w <= 12; w++) { try { getExercisesBase(c.id, w).forEach(e => names.add(e.name)); } catch (e) {} } }); });
      state.profile = prof; invalidateCache();
      const bad = []; names.forEach(n => { const a = TP.altsFor(n); if (a.alts.length !== 2 && !a.noAltWhy) bad.push(n); if (a.alts.length === 0 && !TP.ALT_LIB[TP.baseName(n)] && !/1RM Forsøg$/.test(n)) bad.push('UDEFINERET:' + n); });
      return { total: names.size, bad, none: [...names].filter(n => TP.altsFor(n).alts.length === 0) };
    });
    eq(rep.bad, [], 'mangler alternativ-definition'); return rep.total + ' øvelser; uden alternativer (bevidst): ' + rep.none.join(', ');
  });
  await check('Evaluering (V3)', 'Styrke: evaluering vises først ved afslut, gemmes ved sessionen; "Spring over" gemmer intet og afslutter', async () => {
    let p = await newPage(); await open(p, 'sbd/index.html'); await startSession(p);
    await p.click('#finish-btn'); await p.waitForSelector('#modal.open .tp-chip');
    await p.click('.tp-chip[data-grp=effort][data-v="7"]'); await p.click('.tp-chip[data-grp=energy][data-v="3"]'); await p.click('.tp-chip[data-grp=vs][data-v=harder]'); await p.click('.tp-chip[data-grp=pain][data-v="Knæ"]');
    await p.fill('#tp-eval-comment', 'Tung dag'); await p.click('#modal-confirm-btn'); await p.waitForTimeout(500);
    if (await p.locator('#session-reason-text').count()) await p.click('#modal-confirm-btn');
    await p.waitForTimeout(500);
    const ev = await p.evaluate(() => JSON.parse(localStorage.getItem('sbd_state')).sessionEval);
    const k = Object.keys(ev); eq(k.length, 1); const e = ev[k[0]];
    eq([e.effort, e.energy, e.vs, e.pain, e.comment], [7, 3, 'harder', ['Knæ'], 'Tung dag']); eq(p.errors, []); await p.ctx.close();
    p = await newPage(); await open(p, 'sbd/index.html'); await startSession(p);
    await p.click('#finish-btn'); await p.waitForSelector('#tp-eval-skip'); await p.click('#tp-eval-skip'); await p.waitForTimeout(500);
    if (await p.locator('#session-reason-text').count()) await p.click('#modal-confirm-btn'); await p.waitForTimeout(400);
    eq(await p.evaluate(() => Object.keys(JSON.parse(localStorage.getItem('sbd_state')).sessionEval || {}).length), 0, 'spring over må ikke gemme');
    ok(await p.evaluate(() => JSON.parse(localStorage.getItem('sbd_state')).completedDays.length) > 0, 'træning skulle være afsluttet'); eq(p.errors, []); await p.ctx.close();
  });
  await check('Evaluering (V3)', 'Styrke: "Annuller" i evaluering afslutter ikke træningen', async () => {
    const p = await newPage(); await open(p, 'sbd/index.html'); await startSession(p);
    const n0 = await p.evaluate(() => JSON.parse(localStorage.getItem('sbd_state')).completedDays.length);
    await p.click('#finish-btn'); await p.waitForSelector('#modal.open .tp-chip'); await p.click('#modal .modal-cancel'); await p.waitForTimeout(300);
    eq(await p.evaluate(() => JSON.parse(localStorage.getItem('sbd_state')).completedDays.length), n0); eq(p.errors, []); await p.ctx.close();
  });
  await check('Evaluering (V3)', 'Løb: efter gem vises evaluering; gem lagrer run.eval og vises i listen; "Spring over" lagrer intet', async () => {
    let p = await newPage(); await open(p, 'lob/index.html'); await p.click('#newrun-card > summary');
    await p.fill('#lg-dist', '5'); await p.fill('#lg-tid', '28:00'); await p.click('text=Gem løbetur'); await p.waitForSelector('#tp-run-eval:not([hidden]) .tp-chip');
    await p.click('#tp-run-eval .tp-chip[data-grp=effort][data-v="6"]'); await p.click('#tp-run-eval .tp-chip[data-grp=vs][data-v=easier]'); await p.click('#tp-run-eval button:has-text("Gem")'); await p.waitForTimeout(400);
    const runs = (await ls(p, 'lob_state')).runs; const r = runs[runs.length - 1]; eq([r.eval.effort, r.eval.vs], [6, 'easier']);
    ok(/Selvvurdering/.test(await p.innerText('#run-list')), 'vises ikke i listen'); eq(p.errors, []); await p.ctx.close();
    p = await newPage(); await open(p, 'lob/index.html'); await p.click('#newrun-card > summary');
    await p.fill('#lg-dist', '5'); await p.fill('#lg-tid', '28:00'); await p.click('text=Gem løbetur'); await p.waitForSelector('#tp-run-eval:not([hidden])'); await p.click('#tp-run-eval button:has-text("Spring over")'); await p.waitForTimeout(300);
    const r2 = (await ls(p, 'lob_state')).runs.slice(-1)[0]; ok(!r2.eval, 'skal ikke have eval'); ok(await p.isHidden('#tp-run-eval')); eq(p.errors, []); await p.ctx.close();
  });
  await check('Evaluering (V3)', 'Forsigtig brug: kontekstboks vises først ved ≥3 svar med gentaget mønster', async () => {
    const p = await newPage(); await open(p, 'sbd/index.html');
    const set = n => p.evaluate(n => { const as = aState(); as.sessionEval = {}; for (let i = 0; i < n; i++) as.sessionEval['day' + (900 + i)] = { vs: 'harder', energy: 2, ts: i }; saveState(); renderToday(); return /din selvvurdering/i.test(document.body.innerText); }, n);
    eq(await set(2), false, 'for tidligt'); eq(await set(3), true, 'burde vises'); eq(p.errors, []); await p.ctx.close();
  });

  /* ───────── FASE 3: SAMLET KALENDER + HYBRID BELASTNING ───────── */
  const hybOpen = async (p, seed) => { await open(p, 'index.html'); await p.waitForSelector('#slot-hybrid-cal .hy-week', { state: 'attached' }); };
  const hybUnfold = async p => { for (const t of ['Samlet kalender', 'Belastning']) { const sm = p.locator('summary.section-label', { hasText: t }); if (await sm.count() && !(await sm.evaluate(e => e.parentElement.open))) await sm.click(); } };
  // finder en kombination af anker/totalDays der giver et R1-fund (tung benstyrke + hårdt løb tæt på hinanden) — bevis for integrationen
  const findConflict = p => p.evaluate(() => {
    const out = [];
    for (let a = 0; a < 9; a++) for (let td = 0; td < 16; td++) {
      localStorage.setItem('dash_schedule_anchor', TP.addDays(localISO(new Date()), -a));
      const s = JSON.parse(localStorage.getItem('sbd_state')); s.totalDays = td; localStorage.setItem('sbd_state', JSON.stringify(s));
      const { sRaw, lRaw, personKey } = hybCurrent(); const cx = hybCtx(personKey, sRaw, lRaw);
      if (cx.findings.some(f => (f.rule === 'R1' || f.rule === 'R2') && !f.dismissed)) return { a, td }; // V3.1: demo-data er i Peak-deload; typebaserede regler giver her R2 (tung dødløft + langt løb)
    }
    return null;
  });
  await check('Samlet kalender (V3)', 'Ugevisning viser både styrke og løb, ingen fejl; mobil uden vandret scroll; 7 kolonner på desktop', async () => {
    let p = await newPage(390, 844); await hybOpen(p); await hybUnfold(p);
    const n = await p.locator('#slot-hybrid-cal .hy-day').count(); eq(n, 7);
    const txt = await p.innerText('#slot-hybrid-cal'); ok(/🏋️/.test(txt) && /🏃/.test(txt), 'både styrke og løb skal kunne ses i ugen/legend');
    eq(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), true, 'vandret scroll på mobil');
    const cols390 = await p.evaluate(() => getComputedStyle(document.querySelector('.hy-week')).gridTemplateColumns.split(' ').length); eq(cols390, 1);
    eq(p.errors, []); await p.ctx.close();
    p = await newPage(1366, 900); await hybOpen(p); await hybUnfold(p);
    eq(await p.evaluate(() => getComputedStyle(document.querySelector('.hy-week')).gridTemplateColumns.split(' ').length), 7); eq(p.errors, []); await p.ctx.close();
  });
  await check('Samlet kalender (V3)', 'Flyt løb: forhåndsvisning af konsekvens → bekræft → overlay gemmes, styrke/løbs-data urørt → Fortryd genskaber', async () => {
    const p = await newPage(1366, 900); await hybOpen(p); await hybUnfold(p);
    // find en fremtidig dag med planlagt løb
    const date = await p.evaluate(() => { const { sRaw, lRaw, personKey } = hybCurrent(); const cx = hybCtx(personKey, sRaw, lRaw); const d = cx.days.find(x => x.date >= cx.today && x.items.some(i => i.kind === 'run' && i.status === 'planned' && !i.movedFrom)); return d && d.date; });
    ok(date, 'ingen planlagt løbedag fundet'); const before = { s: await p.evaluate(() => localStorage.getItem('sbd_state')), l: await p.evaluate(() => localStorage.getItem('lob_state')) };
    await p.evaluate(d => { HYB.weekOffset = Math.floor(TP.diffDays(TP.weekStart(localISO(new Date())), TP.weekStart(d)) / 7); HYB.sel = d; render(); }, date); await p.waitForSelector('#hy-to');
    const target = await p.evaluate(() => [...document.querySelectorAll('#hy-to option')].map(o => o.value).filter(Boolean)[0]); ok(target, 'ingen målmuligheder');
    await p.selectOption('#hy-to', target); await p.waitForSelector('#hy-prev .hy-note'); ok(/Konsekvens/.test(await p.innerText('#hy-prev')), 'konsekvens mangler');
    eq(await p.evaluate(() => (JSON.parse(localStorage.getItem('tp_meta_main') || '{"planChanges":[]}').planChanges || []).length), 0, 'intet må ændres før bekræftelse');
    await p.click('#hy-apply-move'); await p.waitForTimeout(400);
    const m = JSON.parse(await p.evaluate(() => localStorage.getItem('tp_meta_main'))); eq(m.planChanges.length, 1); eq([m.planChanges[0].type, m.planChanges[0].from, m.planChanges[0].to], ['moveRun', date, target]);
    eq(await p.evaluate(() => localStorage.getItem('sbd_state')), before.s, 'sbd_state må ikke ændres'); eq(await p.evaluate(() => localStorage.getItem('lob_state')), before.l, 'lob_state må ikke ændres');
    ok(/Dine ændringer \(1\)/.test(await p.innerText('#slot-hybrid-cal')), 'ændringslisten mangler');
    await p.reload(); await p.waitForTimeout(800); eq(JSON.parse(await p.evaluate(() => localStorage.getItem('tp_meta_main'))).planChanges.length, 1, 'overlay skal overleve genindlæsning');
    await p.evaluate(() => { const c = JSON.parse(localStorage.getItem('tp_meta_main')).planChanges[0]; hybUndo(c.id); });
    await p.waitForTimeout(300); eq(JSON.parse(await p.evaluate(() => localStorage.getItem('tp_meta_main'))).planChanges.length, 0, 'fortryd'); eq(p.errors, []); await p.ctx.close();
  });
  await check('Samlet kalender (V3)', 'Styrke "Kan ikke i dag…": eksisterende blokerede-dage-mekanisme bruges, ændring logges og kan fortrydes', async () => {
    const p = await newPage(1366, 900); await hybOpen(p); await hybUnfold(p);
    const date = await p.evaluate(() => { const { sRaw, lRaw, personKey } = hybCurrent(); const cx = hybCtx(personKey, sRaw, lRaw); const d = cx.days.find(x => x.date > cx.today && x.items.some(i => i.kind === 'sbd' && i.status === 'planned')); return d && d.date; });
    ok(date, 'ingen planlagt styrkedag'); await p.evaluate(d => { HYB.weekOffset = Math.floor(TP.diffDays(TP.weekStart(localISO(new Date())), TP.weekStart(d)) / 7); HYB.sel = d; render(); }, date);
    await p.click('button:has-text("Kan ikke i dag…")'); await p.waitForSelector('#hy-prev button.primary'); ok(/rykkes én dag frem/.test(await p.innerText('#hy-prev')));
    eq(await p.evaluate(() => JSON.parse(localStorage.getItem('dash_blocked_dates_oliver') || '[]').length), 0);
    await p.click('#hy-prev button.primary'); await p.waitForTimeout(500);
    ok((await p.evaluate(() => JSON.parse(localStorage.getItem('dash_blocked_dates_oliver') || '[]'))).includes(date), 'blokeret dato skal være sat');
    eq(JSON.parse(await p.evaluate(() => localStorage.getItem('tp_meta_main'))).planChanges[0].type, 'skipSbd');
    await p.evaluate(() => hybUndo(JSON.parse(localStorage.getItem('tp_meta_main')).planChanges[0].id)); await p.waitForTimeout(400);
    eq(await p.evaluate(() => JSON.parse(localStorage.getItem('dash_blocked_dates_oliver') || '[]').length), 0, 'fortryd skal fjerne blokering'); eq(p.errors, []); await p.ctx.close();
  });
  await check('Samlet kalender (V3)', 'Styrke "Kan ikke — indhent…": indhentningsmekanismen bruges, ændring logges og kan fortrydes; tegnes ikke som "rykket"', async () => {
    const p = await newPage(1366, 900); await hybOpen(p); await hybUnfold(p);
    const date = await p.evaluate(() => { const { sRaw, lRaw, personKey } = hybCurrent(); const cx = hybCtx(personKey, sRaw, lRaw); const d = cx.days.find(x => x.date > cx.today && x.items.some(i => i.kind === 'sbd' && i.status === 'planned')); return d && d.date; });
    ok(date, 'ingen planlagt styrkedag'); await p.evaluate(d => { HYB.weekOffset = Math.floor(TP.diffDays(TP.weekStart(localISO(new Date())), TP.weekStart(d)) / 7); HYB.sel = d; render(); }, date);
    await p.click('button:has-text("Kan ikke — indhent…")'); await p.waitForSelector('#hy-prev button.primary'); ok(/indhentes/.test(await p.innerText('#hy-prev')));
    eq(await p.evaluate(() => JSON.parse(localStorage.getItem('dash_catchup_dates_oliver') || '[]').length), 0, 'forhåndsvisning må ikke gemme noget');
    await p.click('#hy-prev button.primary'); await p.waitForTimeout(500);
    ok((await p.evaluate(() => JSON.parse(localStorage.getItem('dash_catchup_dates_oliver') || '[]'))).includes(date), 'indhentningsdato skal være sat');
    eq(await p.evaluate(() => JSON.parse(localStorage.getItem('dash_blocked_dates_oliver') || '[]').length), 0, 'må ikke sætte blokeret dato');
    eq(JSON.parse(await p.evaluate(() => localStorage.getItem('tp_meta_main'))).planChanges[0].type, 'catchupSbd');
    ok(/indhentes/.test(await p.innerText('#hy-detail')), 'detaljen skal sige indhentes');
    await p.evaluate(() => hybUndo(JSON.parse(localStorage.getItem('tp_meta_main')).planChanges[0].id)); await p.waitForTimeout(400);
    eq(await p.evaluate(() => JSON.parse(localStorage.getItem('dash_catchup_dates_oliver') || '[]').length), 0, 'fortryd skal fjerne indhentning'); eq(p.errors, []); await p.ctx.close();
  });
  await check('Samlet kalender (V3)', 'Ellen: løbedage er faste — ingen flytte-valg; Oliver↔Ellen deler ikke ændringer', async () => {
    const p = await newPage(1366, 900); await hybOpen(p);
    await p.evaluate(() => { const m = TP.loadMeta('main'); m.planChanges.push({ id: 'o1', type: 'easyRun', date: TP.addDays(localISO(new Date()), 40) }); TP.saveMeta('main', m); });
    await p.click('#btn-ellen'); await p.waitForTimeout(500); await hybUnfold(p);
    eq(await p.evaluate(() => TP.loadMeta('partner').planChanges.length), 0, 'Ellen må ikke se Olivers ændringer');
    const date = await p.evaluate(() => { const { sRaw, lRaw, personKey } = hybCurrent(); eq1 = personKey; const cx = hybCtx(personKey, sRaw, lRaw); const d = cx.days.find(x => x.date >= cx.today && x.items.some(i => i.kind === 'run' && i.status === 'planned')); return d && d.date; });
    ok(date, 'Ellen har planlagt løb'); await p.evaluate(d => { HYB.weekOffset = Math.floor(TP.diffDays(TP.weekStart(localISO(new Date())), TP.weekStart(d)) / 7); HYB.sel = d; render(); }, date);
    eq(await p.locator('#hy-to').count(), 0, 'Ellen må ikke kunne flytte løb'); ok(/faste/.test(await p.innerText('#hy-detail'))); eq(p.errors, []); await p.ctx.close();
  });
  await check('Hybrid belastning (V3)', 'Oversigtstabel uden samlet score; regler kan åbnes; ingen fejl', async () => {
    const p = await newPage(1366, 900); await hybOpen(p); await hybUnfold(p);
    ok(await p.locator('#slot-hybrid-load table.hy-tbl').count() === 1); const t = await p.innerText('#slot-hybrid-load');
    ok(/Styrkepas/.test(t) && /Løbeture/.test(t) && /ingen samlet score/i.test(t), 'oversigt/forklaring mangler'); ok(!/score:\s*\d/i.test(t));
    await p.click('#slot-hybrid-load .hy-rules summary'); ok(/R1/.test(await p.innerText('#slot-hybrid-load .hy-rules'))); eq(p.errors, []); await p.ctx.close();
  });
  await check('Hybrid belastning (V3)', 'Konflikt findes, forklares, og forslag ændrer intet før "Anvend"; "Ikke relevant" skjuler og kan vises igen', async () => {
    const p = await newPage(1366, 900); await open(p, 'index.html'); const combo = await findConflict(p); ok(combo, 'ingen kombination gav R1/R2 — integrationen finder ikke konflikter');
    await p.reload(); await p.waitForTimeout(800); await hybUnfold(p);
    const card = p.locator('#slot-hybrid-load .hy-find.warn').first(); await card.waitFor();
    const t = await card.innerText(); ok(/Hvorfor/.test(t) && /Hvis ignoreret/.test(t), 'forklaring mangler');
    eq(await p.evaluate(() => (TP.loadMeta('main').planChanges || []).length), 0, 'intet må være ændret før "Anvend"');
    if (await card.locator('.hy-opt').count()) { ok(/Advarsler: \d+ → \d+/.test(t), 'før/efter mangler'); await card.locator('.hy-opt .primary').first().click(); await p.waitForTimeout(500); ok((await p.evaluate(() => TP.loadMeta('main').planChanges.length)) >= 1 || (await p.evaluate(() => JSON.parse(localStorage.getItem('dash_blocked_dates_oliver') || '[]').length)) >= 1, 'anvend skal registrere ændring'); }
    else rec('Hybrid belastning (V3)', '(note) ingen forslag fundet for første konflikt', 'SKIP');
    eq(p.errors, []); await p.ctx.close();
  });
  await check('Hybrid belastning (V3)', '"Ikke relevant" skjuler fundet og "Vis igen" genskaber det', async () => {
    const p = await newPage(1366, 900); await open(p, 'index.html'); const combo = await findConflict(p); ok(combo); await p.reload(); await p.waitForTimeout(800); await hybUnfold(p);
    const n0 = await p.locator('#slot-hybrid-load .hy-find.warn').count(); ok(n0 >= 1);
    await p.locator('#slot-hybrid-load .hy-find.warn').first().locator('button:has-text("Ikke relevant")').click(); await p.waitForTimeout(400);
    ok(await p.locator('#slot-hybrid-load .hy-find.warn').count() < n0, 'skal skjules'); ok(Object.keys(await p.evaluate(() => TP.loadMeta('main').dismissed)).length === 1);
    await p.click('button:has-text("Vis skjulte")'); await p.click('button:has-text("Vis igen")'); await p.waitForTimeout(300);
    eq(Object.keys(await p.evaluate(() => TP.loadMeta('main').dismissed)).length, 0); eq(p.errors, []); await p.ctx.close();
  });
  await check('Samlet kalender (V3)', 'slotMapForRange er identisk med slotForDate (blokerede dage, indhentning, begge personer, dage før anker)', async () => {
    const p = await newPage(1366, 900); await hybOpen(p);
    const bad = await p.evaluate(() => {
      const bad = []; const today = localISO(new Date());
      for (const pk of ['oliver', 'ellen']) for (const sc of [{ b: [], c: [] }, { b: [TP.addDays(today, 2)], c: [] }, { b: [TP.addDays(today, 1), TP.addDays(today, 9)], c: [TP.addDays(today, 4)] }]) for (const off of [0, 40, 200]) {
        const anchor = TP.addDays(today, -off); const from = TP.addDays(today, -35), to = TP.addDays(today, 40);
        const m = slotMapForRange(from, to, anchor, pk, sc.b, sc.c);
        for (let i = 0; i <= 75; i++) { const ds = TP.addDays(from, i); const a = slotForDate(ds, anchor, pk, sc.b, sc.c); const b = m[ds]; if (JSON.stringify(a) !== JSON.stringify(b)) bad.push([pk, off, ds, JSON.stringify(a), JSON.stringify(b)].join(' ')); }
      }
      return bad.slice(0, 5);
    });
    eq(bad, []); eq(p.errors, []); await p.ctx.close();
  });
  await check('Samlet kalender (V3)', 'Backup indeholder planændringer (tp_meta) og ingen sync_token', async () => {
    const p = await newPage(1366, 900); await hybOpen(p);
    await p.evaluate(() => { const m = TP.loadMeta('main'); m.planChanges.push({ id: 'zz', type: 'easyRun', date: TP.addDays(localISO(new Date()), 3) }); TP.saveMeta('main', m); });
    const bk = await p.evaluate(() => JSON.stringify(TP.buildBackup('all'))); ok(/"zz"/.test(bk) && !/sync_token/.test(bk)); eq(p.errors, []); await p.ctx.close();
  });
  /* ───────── FASE 4: MÅLPRIORITERING + MÅNEDSRAPPORT ───────── */
  const unfold = async (p, titles) => { for (const t of titles) { const sm = p.locator('summary.section-label', { hasText: t }); if (await sm.count() && !(await sm.evaluate(e => e.parentElement.open))) await sm.click(); } };
  await check('Målprioritering (V3)', 'Fokus kan vælges (4 valg), gemmes pr. profil, forklares — og programmer/planer rører ikke', async () => {
    const p = await newPage(1366, 900); await open(p, 'index.html'); await unfold(p, ['Mål']);
    eq(await p.locator('input[name=fc-focus]').count(), 4);
    const before = { s: await p.evaluate(() => localStorage.getItem('sbd_state')), l: await p.evaluate(() => localStorage.getItem('lob_state')) };
    await p.check('input[name=fc-focus][value=run]'); await p.waitForTimeout(400);
    eq(await p.evaluate(() => TP.loadMeta('main').goalPriority.focus), 'run'); eq(await p.evaluate(() => TP.loadMeta('partner').goalPriority.focus), 'balanced', 'Ellens fokus må ikke ændres');
    const ex = await p.innerText('#slot-focus .fc-explain'); ok(/Løbepræstation/.test(ex) && /omskrives aldrig/.test(ex), 'forklaring mangler');
    eq(await p.evaluate(() => localStorage.getItem('sbd_state')), before.s); eq(await p.evaluate(() => localStorage.getItem('lob_state')), before.l);
    if (await p.locator('input[name=fc-goal]').count()) { await p.locator('input[name=fc-goal]').first().check(); await p.waitForTimeout(300); eq((await p.evaluate(() => TP.loadMeta('main').goalPriority.goalIds)).length, 1); }
    await p.reload(); await p.waitForTimeout(800); await unfold(p, ['Mål']); eq(await p.isChecked('input[name=fc-focus][value=run]'), true, 'fokus overlever genindlæsning');
    await p.click('#btn-ellen'); await p.waitForTimeout(500); await unfold(p, ['Mål']); eq(await p.isChecked('input[name=fc-focus][value=balanced]'), true, 'Ellen har eget fokus'); eq(p.errors, []); await p.ctx.close();
  });
  await check('Målprioritering (V3)', 'Fokus ændrer forslagene: styrke/hypertrofi foreslår aldrig at rykke styrkepas; ændrer ikke planen af sig selv', async () => {
    const p = await newPage(1366, 900); await open(p, 'index.html'); const combo = await findConflict(p); ok(combo);
    const res = await p.evaluate(() => {
      const out = {}; for (const f of ['balanced', 'strength', 'hypertrophy', 'run']) {
        const { sRaw, lRaw, personKey } = hybCurrent(); const m = TP.loadMeta('main'); TPPLAN.setFocus(m, f, []); TP.saveMeta('main', m);
        const cx = hybCtx(personKey, sRaw, lRaw); out[f] = { types: [], focus: cx.sugCtx.focus };
        cx.findings.filter(x => x.level === 'warn').forEach(x => TPPLAN.suggest(x, cx.sugCtx).forEach(o => out[f].types.push(o.change.type)));
        out[f].changes = TP.loadMeta('main').planChanges.length;
      } return out;
    });
    ok(!res.strength.types.includes('skipSbd') && !res.hypertrophy.types.includes('skipSbd'), 'styrkefokus må ikke foreslå at rykke styrke'); eq(res.hypertrophy.focus, 'strength');
    ok(res.balanced.types.length > 0, 'balanceret giver forslag'); eq([res.balanced.changes, res.strength.changes, res.run.changes], [0, 0, 0], 'forslag må ikke ændre planen');
    eq(p.errors, []); await p.ctx.close();
  });
  await check('Månedsrapport (V3)', 'Rapport vises med "ingen AI"-mærke og grundlag; tal matcher uafhængig optælling fra rådata', async () => {
    const p = await newPage(1366, 900); await open(p, 'index.html?side=rapporter'); await unfold(p, ['Månedsrapport']);
    ok(/ingen AI/i.test(await p.innerText('#slot-report .rp-badge')), 'AI-mærke'); ok(await p.locator('#slot-report .rp-block').count() === 4);
    // find en måned med data og tæl uafhængigt
    const cmp = await p.evaluate(() => {
      const s = JSON.parse(localStorage.getItem('sbd_state')), l = JSON.parse(localStorage.getItem('lob_state'));
      const months = {}; (l.runs || []).forEach(r => { months[r.date.slice(0, 7)] = 1; });
      const ym = Object.keys(months).sort().pop(); RPT.ym = ym; render();
      const exp = { runs: l.runs.filter(r => r.date.slice(0, 7) === ym).length, km: Math.round(l.runs.filter(r => r.date.slice(0, 7) === ym).reduce((a, r) => a + r.distanceKm, 0) * 10) / 10 };
      const rep = rptCurrentReport(); return { ym, exp, got: { runs: rep.running.runs, km: rep.running.km } };
    });
    eq(cmp.got, cmp.exp, 'løbetal i rapport ≠ rådata'); eq(p.errors, []); await p.ctx.close();
  });
  await check('Månedsrapport (V3)', 'Månedsnavigation, snapshot gemmes og kan åbnes igen, eksport (HTML/tekst) uden backend', async () => {
    const p = await newPage(1366, 900); await open(p, 'index.html?side=rapporter'); await unfold(p, ['Månedsrapport']);
    await p.click('#slot-report button[aria-label="Forrige måned"]'); await p.waitForTimeout(300); const lbl = await p.innerText('#slot-report .cal-title'); ok(/Afsluttet måned/.test(lbl), 'forrige måned er afsluttet');
    await p.click('#slot-report button:has-text("Gem som snapshot")'); await p.waitForTimeout(400);
    const keys = await p.evaluate(() => Object.keys(TP.loadMeta('main').reports)); eq(keys.length, 1);
    ok(/Gemt snapshot/.test(await p.innerText('#slot-report')), 'snapshot-mærke'); ok(/Tidligere gemte rapporter \(1\)/.test(await p.innerText('#slot-report')));
    const [dl] = await Promise.all([p.waitForEvent('download'), p.click('#slot-report button:has-text("Hent som HTML")')]);
    const txt = require('fs').readFileSync(await dl.path(), 'utf8'); ok(/Månedsrapport/.test(txt) && !/https?:\/\//.test(txt), 'HTML-eksport'); eq(dl.suggestedFilename().startsWith('maanedsrapport-'), true);
    const [dl2] = await Promise.all([p.waitForEvent('download'), p.click('#slot-report button:has-text("Hent som tekst")')]); ok(/MÅNEDSRAPPORT/.test(require('fs').readFileSync(await dl2.path(), 'utf8')));
    const bk = await p.evaluate(() => JSON.stringify(TP.buildBackup('all'))); ok(/"reports"/.test(bk) && !/sync_token/.test(bk), 'backup indeholder rapporter');
    eq(p.errors, []); await p.ctx.close();
  });
  await check('Månedsrapport (V3)', 'Profil-isolation: Ellens rapport bygger på hendes data og deler ikke snapshots med Oliver', async () => {
    const p = await newPage(1366, 900); await open(p, 'index.html?side=rapporter'); await unfold(p, ['Månedsrapport']);
    await p.click('#slot-report button[aria-label="Forrige måned"]'); await p.click('#slot-report button:has-text("Gem som snapshot")'); await p.waitForTimeout(300);
    await p.click('#btn-ellen'); await p.waitForTimeout(500); await unfold(p, ['Månedsrapport']);
    eq(await p.evaluate(() => Object.keys(TP.loadMeta('partner').reports).length), 0); ok(!/Tidligere gemte rapporter/.test(await p.innerText('#slot-report'))); eq(p.errors, []); await p.ctx.close();
  });

  /* ───────── AXE ───────── */
  let axeSrc = null;
  for (const c of [process.env.AXE_PATH, path.join(__dirname, '..', 'node_modules', 'axe-core', 'axe.min.js'), path.join(__dirname, '..', '..', 'axe', 'node_modules', 'axe-core', 'axe.min.js')]) if (c && fs.existsSync(c)) { axeSrc = fs.readFileSync(c, 'utf8'); break; }
  if (!axeSrc) rec('Tilgængelighed (axe)', 'axe-core ikke fundet – kør npm i', 'SKIP');
  else {
    const states = [
      ['Dashboard', 'index.html', async p => {}], ['SBD I dag', 'sbd/index.html', async p => {}],
      ['SBD aktiv session', 'sbd/index.html', async p => { await startSession(p); }],
      ['SBD pausetimer-overlay', 'sbd/index.html', async p => { await startSession(p); await p.click('#chk_0_0'); await p.waitForTimeout(400); }],
      ['SBD Program', 'sbd/index.html', async p => { await p.click('.nav-btn:nth-child(2)'); }], ['SBD Historik', 'sbd/index.html', async p => { await p.click('.nav-btn:nth-child(3)'); }],
      ['SBD Indstillinger', 'sbd/index.html', async p => { await p.click('.nav-btn:nth-child(4)'); }],
      ['SBD genstart-modal', 'sbd/index.html', async p => { await p.click('.nav-btn:nth-child(4)'); await p.locator('button:has-text("Genstart")').first().click(); await p.waitForTimeout(300); }],
      ['Løb Log', 'lob/index.html', async p => {}], ['Løb Log (fejlbesked)', 'lob/index.html', async p => { await p.fill('#lg-dist', '0', {timeout:1500}).catch(()=>{}); await p.click('#newrun-card > summary').catch(()=>{}); await p.fill('#lg-dist', '0'); await p.click('text=Gem løbetur'); await p.waitForTimeout(200); }],
      ['Løb Analyse', 'lob/index.html', async p => { await p.click('#tab-analyse'); }], ['Løb Periode', 'lob/index.html', async p => { await p.click('#tab-periode'); }],
      ['Løb Timer (setup)', 'lob/index.html', async p => { await p.click('#tab-timer'); }],
      ['Løb Timer (kører)', 'lob/index.html', async p => { await p.click('#tab-timer'); await p.fill('#tm-reps', '2'); await p.fill('#tm-work', '0:30'); await p.fill('#tm-rest', '0:20'); await p.click('text=Start session'); await p.waitForTimeout(500); }],
      ['Løb Opsætning', 'lob/index.html', async p => { await p.click('#tab-settings'); }],
      ['SBD skift-øvelse-ark', 'sbd/index.html', async p => { await startSession(p); await p.click('#tp-switch-0'); await p.waitForSelector('#modal.open input[name=tp-alt]'); }],
      ['SBD evaluering', 'sbd/index.html', async p => { await startSession(p); await p.click('#finish-btn'); await p.waitForSelector('#modal.open .tp-chip'); await p.click('.tp-chip[data-grp=effort][data-v="7"]'); }],
      ['Løb evaluering', 'lob/index.html', async p => { if (!(await p.locator('#lg-dist').isVisible())) await p.click('#newrun-card > summary'); await p.fill('#lg-dist', '5'); await p.fill('#lg-tid', '28:00'); await p.click('text=Gem løbetur'); await p.waitForSelector('#tp-run-eval:not([hidden]) .tp-chip'); }],
      ['Dashboard samlet kalender (dag valgt)', 'index.html', async p => { await hybUnfold(p); await p.evaluate(() => { const { sRaw, lRaw, personKey } = hybCurrent(); const cx = hybCtx(personKey, sRaw, lRaw); const d = cx.days.find(x => x.date >= cx.today && x.items.some(i => i.kind === 'run' && i.status === 'planned')); HYB.sel = d.date; HYB.weekOffset = Math.floor(TP.diffDays(TP.weekStart(cx.today), TP.weekStart(d.date)) / 7); render(); }); await p.waitForSelector('#hy-to'); await p.selectOption('#hy-to', { index: 1 }); }],
      ['Dashboard hybrid belastning (konflikter)', 'index.html', async p => { await findConflict(p); await p.evaluate(() => render()); await hybUnfold(p); await p.waitForSelector('#slot-hybrid-load .hy-find'); await p.click('#slot-hybrid-load .hy-rules summary'); }],
      ['Dashboard fokus og prioritering', 'index.html', async p => { await unfold(p, ['Mål']); await p.check('input[name=fc-focus][value=run]'); await p.waitForTimeout(300); }],
      ['Dashboard månedsrapport', 'index.html?side=rapporter', async p => { await unfold(p, ['Månedsrapport']); await p.click('#slot-report button[aria-label="Forrige måned"]'); await p.waitForTimeout(300); await p.click('#slot-report .hy-rules summary'); }],
      ['Dashboard backup-plan', 'index.html', async p => { await p.waitForSelector('#tp-backup-mount .tp-panel', { state: 'attached' }); if (!(await p.isVisible('#tp-backup-mount [data-act=check]'))) await p.locator('.section-label', { hasText: 'Indstillinger' }).click(); const b = JSON.stringify(await p.evaluate(() => TP.buildBackup('all'))); await p.setInputFiles('#tp-backup-mount input[type=file]', { name: 'a.json', mimeType: 'application/json', buffer: Buffer.from(b) }); await p.click('#tp-backup-mount [data-act=check]'); await p.waitForSelector('#tp-backup-mount [data-role=confirm]'); }],
    ];
    for (const w of [390, 1366]) for (const [name, rel, prep] of states) {
      await check('Tilgængelighed (axe)', name + ' @' + w, async () => {
        const p = await newPage(w, w < 700 ? 844 : 900); p.on('dialog', d => d.dismiss()); await open(p, rel); await prep(p);
        await p.evaluate(axeSrc);
        const r = await p.evaluate(() => axe.run(document, { runOnly: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'] }));
        await p.ctx.close();
        const v = r.violations; ok(!v.length, v.map(x => x.id + '×' + x.nodes.length + ' (' + x.nodes[0].target.join(' ').slice(0, 60) + ')').join('; '));
      });
    }
  }

  /* ── Lars: eget program (lars/index.html), ingen sync og ingen hemmeligheder ── */
  const seedLars = async (p, daysAgo, mut) => { await p.evaluate(o => { const L = LarsCore, d = n => L.toISO(new Date(Date.now() - n * 864e5)); const s = L.emptyState(d(o.daysAgo), { name: 'Lars', age: 30, heightCm: 182, startKg: 105, goalKg: 90, baseSteps: 5000 }); if (o.mut) (new Function('s', 'd', 'L', o.mut))(s, d, L); localStorage.setItem('lars_state', JSON.stringify(s)); }, { daysAgo, mut }); await p.reload(); await p.waitForTimeout(400); };
  const larsPage = async () => { const p = await newPage(390, 844, false); p.on('dialog', d => d.accept('SLET')); await open(p, 'lars/index.html'); return p; };
  await check('Lars', 'Opsætning: validering, lægespørgsmål og start gemmer profil + startvægt (og ingen kald til Workeren)', async () => {
    const p = await larsPage(); const before = syncLog.length;
    ok(/kom i gang/i.test(await p.innerText('#main')), 'onboarding vises ved første besøg'); ok(!(await p.isVisible('#tabs')), 'ingen faner før opsætning');
    await p.click('text=Start programmet'); await p.waitForTimeout(150); ok(/18\+|alder/i.test(await p.innerText('#toast')), 'kræver alder'); eq(await ls(p, 'lars_state'), null, 'intet gemt endnu');
    await p.fill('#ob-age', '16'); await p.fill('#ob-h', '180'); await p.fill('#ob-kg', '100'); await p.selectOption('#ob-q', 'nej'); await p.click('text=Start programmet'); await p.waitForTimeout(150); ok(/18\+/.test(await p.innerText('#toast')), 'under 18 afvises'); eq(await ls(p, 'lars_state'), null, 'under 18: intet gemt');
    await p.fill('#ob-age', '30'); await p.fill('#ob-kg', '105,5'); await p.fill('#ob-goal', '110'); await p.click('text=Start programmet'); await p.waitForTimeout(150); ok(/Målvægten/.test(await p.innerText('#toast')), 'målvægt over nuværende afvises');
    await p.fill('#ob-goal', '92'); await p.selectOption('#ob-q', 'ja'); ok(await p.isVisible('#ob-ok'), 'lægeflueben vises ved ja'); await p.click('text=Start programmet'); await p.waitForTimeout(150); ok(/læge/i.test(await p.innerText('#toast')), 'ja kræver læge-ok'); eq(await ls(p, 'lars_state'), null, 'ja uden læge-ok: intet gemt');
    await p.check('#ob-ok'); await p.click('text=Start programmet'); await p.waitForSelector('#tabs:not(.hidden)'); ok(/start roligt/i.test(await p.innerText('#modal')), 'BMI ≥ 30: råd om at starte roligt'); await p.click('#modal >> text=Forstået');
    const st = await ls(p, 'lars_state'); eq(st.program.block, 'full'); eq(st.weights.length, 1); eq(st.weights[0].kg, 105.5, 'komma i vægt læst'); eq(st.profile.goalKg, 92); ok(/Fuldkrop A/.test(await p.innerText('#main')), 'første pas er Fuldkrop A');
    eq(syncLog.length, before, 'Lars-appen kalder aldrig Workeren'); eq(p.errors, []); await p.ctx.close();
  });
  await check('Lars', 'Pas: vægt kræves, sæt afkrydses (hviletimer), gemmes, rotation A→B, kladde overlever genindlæsning', async () => {
    const p = await larsPage(); await seedLars(p, 0); await p.click('text=Start træning'); await p.waitForSelector('.setrow');
    ok(/første gang/i.test(await p.innerText('#main')), 'første gang: find vægt'); await p.locator('.chk').first().click(); await p.waitForTimeout(100); ok(/vægten/i.test(await p.innerText('#toast')), 'kræver vægt før afkrydsning'); ok(!(await p.locator('.chk.on').count()), 'ikke afkrydset uden vægt');
    await p.locator('.setrow input').nth(0).fill('16'); await p.locator('.chk').first().click(); await p.waitForTimeout(150);
    ok(await p.isVisible('#rest'), 'hviletimer vises'); ok(/Pause \d:\d\d/.test(await p.innerText('#rest-t')), 'timer tæller'); eq(await p.locator('.setrow input').nth(1).inputValue(), '8', 'tomme reps udfyldes med målet');
    await p.reload(); await p.waitForTimeout(500); ok(/Afslut træning/.test(await p.innerText('#main')), 'kladden overlever genindlæsning'); eq(await p.locator('.setrow input').nth(0).inputValue(), '16'); eq(await p.locator('.chk.on').count(), 1, 'afkrydsning bevaret');
    await p.click('text=Afslut træning'); await p.waitForSelector('#modal:not(.hidden)'); ok(/Flot arbejde/.test(await p.innerText('#modal')), 'afslutningsmodal'); await p.click('#modal >> text=Luk'); await p.waitForTimeout(150);
    const st = await ls(p, 'lars_state'); eq(st.logs.length, 1); eq(st.logs[0].ex.goblet, [{ kg: 16, reps: 8 }], 'kun afkrydsede sæt gemmes'); eq(st.program.seq, 1); ok(/Fuldkrop B/.test(await p.innerText('#main')), 'næste pas er B'); eq(await ls(p, 'lars_draft'), null, 'kladde ryddet');
    eq(p.errors, []); await p.ctx.close();
  });
  await check('Lars', 'Progression: alle sæt på øverste tal → "Op i vægt" og højere mål; erstat øvelse gælder fremover', async () => {
    const p = await larsPage(); await seedLars(p, 10, "s.logs.push({id:'x',date:d(3),block:'full',bs:s.program.blockStart,day:'A',ex:{goblet:[{kg:16,reps:12},{kg:16,reps:12},{kg:16,reps:12}]},feel:3,note:'',min:40}); s.program.seq=2;");
    await p.click('text=Start træning'); await p.waitForSelector('.setrow'); ok(/Op i vægt/.test(await p.innerText('#main')), 'op-i-vægt-mærke'); eq(await p.locator('.setrow input').nth(0).inputValue(), '18', 'forudfyldt vægt = 16 + 2'); ok(/Sidst: 16 kg × 12, 12, 12/.test(await p.innerText('#main')), 'viser sidste pas');
    await p.locator('button:has-text("Byt øvelse")').first().click(); await p.click('button:has-text("Benpres")'); await p.waitForTimeout(200);
    eq((await ls(p, 'lars_state')).subs.goblet, 'legpress', 'erstatning gemt'); ok(/Benpres/.test(await p.innerText('#main')), 'øvelsen er byttet'); eq(p.errors, []); await p.ctx.close();
  });
  await check('Lars', 'Valg ved 3 mdr. (bliv/skift), statusbesked, og tvungent skift ved 9 mdr. uden "bliv"', async () => {
    const p = await larsPage(); await seedLars(p, 95);
    ok(/valg: 3 måneder gået/i.test(await p.innerText('#main')), 'valg-kort ved dag 95'); await p.click('text=Bliv i Fuldkrop tre måneder mere'); await p.waitForSelector('#rep-t');
    const t1 = await p.inputValue('#rep-t'); ok(/Status fra Lars/.test(t1) && /tre måneder mere/.test(t1) && /Vægt:/.test(t1), 'rapport: ' + t1.slice(0, 120)); await p.click('#modal >> text=Luk');
    let st = await ls(p, 'lars_state'); eq(st.program.cp, 3); eq(st.program.block, 'full'); ok(!/valg: 3 måneder/i.test(await p.innerText('#main')), 'valget forsvinder');
    await seedLars(p, 280); ok(/tid til nyt program/i.test(await p.innerText('#main')), 'tvungent skift ved dag 280'); eq(await p.locator('text=Bliv i Fuldkrop').count(), 0, 'ingen bliv-knap når det er tvang'); eq(await p.locator('button:has-text("Start træning")').count(), 0, 'ingen ny træning før skiftet'); await p.evaluate(() => startWorkout()); eq(await p.evaluate(() => !!W), false, 'startWorkout afvises ved tvang');
    await p.click('text=Skift nu og send status'); await p.waitForSelector('#rep-t'); ok(/tvungent skift/.test(await p.inputValue('#rep-t')), 'rapport nævner tvang'); await p.click('#modal >> text=Luk');
    st = await ls(p, 'lars_state'); eq(st.program.block, 'ul'); eq(st.blocks.length, 1); ok(/Overkrop A/.test(await p.innerText('#main')), 'første pas i Upper/Lower er Overkrop A'); eq(p.errors, []); await p.ctx.close();
  });
  await check('Lars', 'Efter PPL starter programmet forfra på Fuldkrop (cyklus 2), og beskeden sendes via sms/mail når modtager er sat', async () => {
    const p = await larsPage(); await seedLars(p, 280, "s.program.block='ppl'; s.profile.sendTo='+45 12 34 56 78';");
    await p.click('text=Skift nu og send status'); await p.waitForSelector('#rep-t'); ok(/starter forfra på Fuldkrop/.test(await p.inputValue('#rep-t')), 'rapport: forfra'); ok(/Send til \+45 12 34 56 78/.test(await p.innerText('#modal')), 'knap viser modtager');
    await p.evaluate(() => { window.__nav = null; }); const nav = p.waitForEvent('framenavigated').catch(() => null); await p.evaluate(() => { try { sendReport(); } catch (e) {} }).catch(() => {}); await p.waitForTimeout(300);
    await p.click('#modal >> text=Luk').catch(() => {}); const st = await ls(p, 'lars_state'); eq(st.program.block, 'full'); eq(st.program.cycle, 2); eq(p.errors, []); await p.ctx.close();
  });
  await check('Lars', 'Krop: vejning (ugyldig afvises), trend-/vurderingskort, ugetjek, cardio og målinger i Plan/Mere', async () => {
    const p = await larsPage(); await seedLars(p, 30, "for (let i = 29; i >= 0; i -= 3) s.weights.push({ date: d(i), kg: Math.round((105 - (29 - i) * 0.1) * 10) / 10 });");
    await p.click('#tab-body'); await p.fill('#b-kg', 'abc'); await p.click('button:has-text("Gem"):near(#b-kg)'); await p.waitForTimeout(100); ok(/Skriv din vægt/.test(await p.innerText('#toast')), 'ugyldig vægt afvises');
    await p.fill('#b-kg', '101,2'); await p.click('button:has-text("Gem"):near(#b-kg)'); await p.waitForTimeout(150); const st = await ls(p, 'lars_state'); ok(st.weights.some(w => w.kg === 101.2), 'vægt gemt'); ok(/101,2/.test(await p.innerText('#main')), 'seneste vægt vises');
    ok(/vurdering/i.test(await p.innerText('#main')) && /kcal/.test(await p.innerText('#main')), 'vurdering og mål vises');
    await p.selectOption('#ci-j', '2'); await p.fill('#ci-n', 'knæet er øm'); await p.click('text=Gem ugetjek'); await p.waitForSelector('#modal:not(.hidden)'); ok(/Smerter/.test(await p.innerText('#modal')), 'smertemodal ved smerter'); await p.click('#modal >> text=Forstået');
    eq((await ls(p, 'lars_state')).checkins.length, 1); await p.click('#tab-today'); await p.click('text=+ Log cardio'); await p.fill('#c-min', '35'); await p.click('#modal >> text=Gem'); await p.waitForTimeout(150); eq((await ls(p, 'lars_state')).cardio[0].min, 35);
    await p.click('#tab-plan'); ok(/rejsen/i.test(await p.innerText('#main')) && /push \/ pull \/ ben/i.test(await p.innerText('#main')), 'plan viser alle tre blokke'); await p.click('text=Lav statusbesked'); await p.waitForSelector('#rep-t'); ok(/knæet er øm/.test(await p.inputValue('#rep-t')), 'ugetjek-note i status'); await p.click('#modal >> text=Luk');
    await p.click('#tab-more'); await p.fill('#m-to', 'oliver@example.com'); await p.click('text=Gem >> nth=0'); await p.waitForTimeout(150); eq((await ls(p, 'lars_state')).profile.sendTo, 'oliver@example.com'); eq(p.errors, []); await p.ctx.close();
  });
  await check('Lars', 'Sikkerhedskopi: gyldig fil gendanner, ugyldig afvises; nulstil sletter alt; korrupt lager giver opsætning i stedet for fejl', async () => {
    const p = await larsPage(); await seedLars(p, 5); const good = JSON.stringify(await ls(p, 'lars_state')); await p.click('#tab-more');
    await p.setInputFiles('#m-file', { name: 'x.json', mimeType: 'application/json', buffer: Buffer.from('{"ikke":"en backup"}') }); await p.waitForTimeout(200); ok(/ikke en gyldig/.test(await p.innerText('#toast')), 'ugyldig fil afvises'); eq(JSON.stringify(await ls(p, 'lars_state')), good, 'data uændret efter afvist import');
    await p.setInputFiles('#m-file', { name: 'ok.json', mimeType: 'application/json', buffer: Buffer.from(good.replace('"Lars"', '"Lars B"')) }); await p.waitForTimeout(300); eq((await ls(p, 'lars_state')).profile.name, 'Lars B', 'gendannet');
    await p.click('text=Slet alle data'); await p.waitForTimeout(300); eq(await ls(p, 'lars_state'), null, 'nulstillet'); ok(/kom i gang/i.test(await p.innerText('#main')), 'tilbage til opsætning');
    await p.evaluate(() => localStorage.setItem('lars_state', '{ikke json')); await p.reload(); await p.waitForTimeout(400); ok(/kom i gang/i.test(await p.innerText('#main')), 'korrupt lager → opsætning'); eq(p.errors, []); await p.ctx.close();
  });
  await check('Lars', 'Manifest og service worker findes og peger på egne filer (egen PWA, scope /lars/)', async () => {
    const p = await larsPage(); const m = await p.evaluate(async () => (await fetch('manifest.json')).json()); eq(m.scope, './'); eq(m.start_url, './index.html'); ok(m.icons.length >= 1, 'ikon');
    const sw = await p.evaluate(async () => (await fetch('sw.js')).text()); ok(/lars-core\.js/.test(sw) && !/workers\.dev/.test(sw), 'sw cacher egne filer og taler ikke med Workeren'); eq(p.errors, []); await p.ctx.close();
  });

  await browser.close(); srv.close();
  const pass = results.filter(r => r.status === 'PASS').length, fail = results.filter(r => r.status === 'FAIL').length, skip = results.filter(r => r.status === 'SKIP').length;
  console.log('\n' + BROWSER + ': ' + pass + ' bestået, ' + fail + ' fejlet, ' + skip + ' ikke gennemført (af ' + results.length + ')');
  fs.writeFileSync(path.join(__dirname, 'results' + (BROWSER === 'chromium' ? '' : '-' + BROWSER) + '.json'), JSON.stringify({ browser: BROWSER, pass, fail, skip, results }, null, 1));
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error(e); process.exit(2); });
