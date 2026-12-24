// Lars — beregningskerne (lars/lars-core.js). Ingen DOM, ingen netværk.
const L = require('../lars/lars-core.js');
let bad = 0; const ok = (c, m) => { if (!c) { bad++; console.log('  FEJL: ' + m); } }; const eq = (a, b, m) => ok(JSON.stringify(a) === JSON.stringify(b), m + ' — fik ' + JSON.stringify(a) + ', forventede ' + JSON.stringify(b));
const near = (a, b, t, m) => ok(typeof a === 'number' && Math.abs(a - b) <= t, m + ' — fik ' + a + ', forventede ca. ' + b);
const T0 = '2027-01-04'; // mandag
const mk = () => L.emptyState(T0, { name: 'Lars', birth: '1996-06-15', heightCm: 182, startKg: 105, goalKg: 90, baseSteps: 5000 });
const d = n => L.addDays(T0, n);

// programdata er konsistent
Object.keys(L.BLOCKS).forEach(k => L.BLOCKS[k].days.forEach(day => {
  const seen = {}; ok(day.ex.length >= 5 && day.ex.length <= 7, k + '/' + day.key + ' har 5-7 øvelser');
  day.ex.forEach(s => { ok(!!L.EX[s.id], 'øvelse findes: ' + s.id); ok(!seen[s.id], 'ingen dublet i ' + day.key + ': ' + s.id); seen[s.id] = 1; ok(s.lo < s.hi && s.sets >= 2 && s.sets <= 4, 'rimeligt interval ' + s.id); });
}));
Object.keys(L.EX).forEach(id => (L.EX[id].alt || []).forEach(a => ok(!!L.EX[a] && a !== id, 'alt findes: ' + id + '→' + a)));
eq(L.BLOCKS.full.days.length, 2, 'fuldkrop A/B'); eq(L.BLOCKS.ul.days.length, 4, 'upper/lower 4 dage'); eq(L.BLOCKS.ppl.days.length, 6, 'PPL 6 dage'); eq(L.ORDER, ['full', 'ul', 'ppl'], 'rækkefølge');

// datoer
eq(L.addDays('2026-10-24', 2), '2026-10-26', 'addDays over sommertid'); eq(L.diffDays('2027-03-26', '2027-03-29'), 3, 'diffDays over sommertid');
eq(L.weekStart('2027-01-10'), '2027-01-04', 'søndag hører til ugen der starter mandag'); eq(L.weekStart('2027-01-04'), '2027-01-04', 'mandag er ugestart');

// alder ud fra fødselsdato (præcis på fødselsdagen)
eq(L.ageOf({ birth: '2008-05-01' }, '2027-04-30'), 18, 'dagen før 19-års-fødselsdag'); eq(L.ageOf({ birth: '2008-05-01' }, '2027-05-01'), 19, 'på fødselsdagen'); eq(L.ageOf({ birth: 'x', age: 25 }, T0), 25, 'ugyldig fødselsdato → gemt alder'); eq(L.ageOf({}, T0), null, 'ingen oplysning');
// hver programøvelse har mindst 3 erstatninger (og alle findes)
{ const used = {}; Object.keys(L.BLOCKS).forEach(k => L.BLOCKS[k].days.forEach(day => day.ex.forEach(x => { used[x.id] = 1; })));
  Object.keys(used).forEach(id => { const a = L.EX[id].alt; ok(a.length >= 3, id + ' har mindst 3 erstatninger: ' + a.length); ok(new Set(a).size === a.length && a.indexOf(id) < 0, id + ': ingen dubletter/sig selv'); a.forEach(x => ok(!!L.EX[x], id + ' → ' + x + ' findes')); });
  let t = mk(); t.subs.goblet = 'legpress'; const g = L.buildSession(t, T0).exercises[0]; eq(g.id, 'legpress', 'erstatning bruges'); ok(g.alts.indexOf('goblet') >= 0, 'originalen kan vælges igen'); ok(g.alts.indexOf('legpress') < 0, 'den valgte er ikke i listen'); ok(g.alts.length >= 3, 'stadig mindst 3 valg');
  const o = L.buildSession(mk(), T0).exercises[0]; ok(o.alts.length >= 3 && o.alts.indexOf('goblet') < 0, 'uden erstatning: mindst 3 valg uden sig selv'); }

// state
let s = mk(); eq(s.program.block, 'full', 'starter på fuldkrop'); eq(s.weights.length, 1, 'startvægt registreret');
eq(L.normalize(JSON.parse(JSON.stringify(s))).program.block, 'full', 'normalize bevarer gyldig state');
[null, undefined, 5, 'x', {}, { profile: {}, program: {}, created: T0 }, { profile: {}, program: { block: 'xx', blockStart: T0 }, created: T0 }].forEach((v, i) => eq(L.normalize(v), null, 'normalize afviser korrupt #' + i));
{ const c = JSON.parse(JSON.stringify(s)); c.weights.push({ date: 'x', kg: 5 }, { date: d(1), kg: 'abc' }, { date: d(2), kg: 999 }); c.logs = 'x'; c.subs = { goblet: 'nope', bench: 'dbbench' }; c.kcalAdj = 9999; const n = L.normalize(c); eq(n.weights.length, 1, 'ugyldige vejninger filtreres'); eq(n.logs, [], 'logs der ikke er liste → tom'); eq(n.subs, { bench: 'dbbench' }, 'ugyldig erstatning fjernes'); eq(n.kcalAdj, 300, 'kcalAdj begrænses'); }

// første pas: ingen vægte endnu, rotation A → B → A
let ses = L.buildSession(s, T0); eq(ses.label, 'Fuldkrop A', 'første pas er A'); ok(ses.exercises.every(e => e.target.first && e.target.kg === null), 'første gang: find vægt'); eq(ses.exercises[0].target.reps, 8, 'start nederst i intervallet');
const dayWith = (st, id) => { const days = L.BLOCKS[st.program.block].days; for (let i = 0; i < days.length; i++) if (days[i].ex.some(x => x.id === id)) return i; return 0; };
const peek = (st, day, id) => { const t = JSON.parse(JSON.stringify(st)); t.program.seq = dayWith(t, id); return L.buildSession(t, day).exercises.find(e => e.id === id); };
const sess = (st0, day, kgs) => { // gennemfør et pas; med kgs ({øvelsesId: [[kg,reps],...]}) vælges den dag, der indeholder øvelsen; ellers næste dag i rotationen
  let st = st0; if (kgs) { st = JSON.parse(JSON.stringify(st0)); st.program.seq = dayWith(st, Object.keys(kgs)[0]); }
  const se = L.buildSession(st, day), ent = {}; se.exercises.forEach(e => { ent[e.id] = (kgs && kgs[e.id]) ? kgs[e.id].map(x => ({ kg: x[0], reps: x[1] })) : Array.from({ length: e.target.sets }, () => ({ kg: e.target.kg || 10, reps: e.target.reps })); });
  return L.saveSession(st, se, ent, { feel: 3, note: '' }, day);
};
s = sess(s, d(0), { goblet: [[16, 12], [16, 12], [16, 12]] }); eq(s.program.seq, 1, 'seq rykker'); eq(L.buildSession(s, d(2)).label, 'Fuldkrop B', 'næste er B');
s = sess(s, d(2)); eq(L.buildSession(s, d(4)).label, 'Fuldkrop A', 'derefter A igen');
// dobbelt progression: alle sæt på øverste tal → op i vægt (inc 2 for hantel)
let g = peek(s, d(4), 'goblet'); eq(g.id, 'goblet', 'goblet'); eq(g.target.kg, 18, '3×12 på 16 → 18'); eq(g.target.reps, 8, 'reps nulstilles til bund'); ok(g.target.up, 'markeret som op');
// ikke alle sæt på toppen → samme vægt, reps +1 (på laveste sæt)
s = sess(s, d(4), { goblet: [[18, 9], [18, 8], [18, 8]] }); g = peek(s, d(6), 'goblet'); eq(g.target.kg, 18, 'samme vægt'); eq(g.target.reps, 9, 'laveste sæt (8) + 1');
// kun 2 af 3 sæt logget på topreps → ikke op
s = sess(s, d(8), { goblet: [[18, 12], [18, 12]] }); g = peek(s, d(10), 'goblet'); eq(g.target.kg, 18, 'for få sæt → ikke op');
// to pas i træk under bunden → ned
{ let t = mk(); t = sess(t, d(0), { goblet: [[20, 6], [20, 6], [20, 5]] }); t = sess(t, d(4), { goblet: [[20, 6], [20, 5], [20, 5]] }); const e = peek(t, d(6), 'goblet'); eq(e.target.kg, 18, 'to fejl i træk → −inc'); ok(e.target.down, 'markeret ned'); eq(e.target.reps, 8, 'reps til bund'); }
// ét fejl-pas alene sænker ikke
{ let t = mk(); t = sess(t, d(0), { goblet: [[20, 6], [20, 6], [20, 5]] }); const e = peek(t, d(4), 'goblet'); eq(e.target.kg, 20, 'ét dårligt pas: bliv'); eq(e.target.reps, 8, 'mindst nederste tal'); }
// kropsvægt/tid: plank øger tid i 5-sek-trin op til loftet
{ let t = mk(); t = sess(t, d(0), { plank: [[0, 20], [0, 20], [0, 25]] }); const e = peek(t, d(4), 'plank'); eq(e.target.reps, 25, 'plank 20 → 25 sek'); eq(e.target.kg, 0, 'plank uden vægt'); ok(e.bw, 'plank er kropsvægt'); }
// let uge (uge 4): samme vægt, ét sæt mindre, ingen øgning
{ let t = mk(); t = sess(t, d(19), { goblet: [[16, 12], [16, 12], [16, 12]] }); const e = peek(t, d(21), 'goblet'); ok(L.blockInfo(t, d(21)).deload, 'uge 4 er let uge'); ok(!L.blockInfo(t, d(14)).deload && !L.blockInfo(t, d(28)).deload, 'uge 3 og 5 er ikke let'); eq(e.target.kg, 16, 'let uge: ingen øgning'); eq(e.target.sets, 2, 'let uge: ét sæt mindre'); ok(L.blockInfo(t, d(7 * 7)).deload, 'uge 8 er let'); }
// pause: >14 dage → vægte −10 %, >35 dage → −20 % (rundet til øvelsens spring)
{ let t = mk(); t = sess(t, d(0), { legpress: [[100, 15], [100, 15], [100, 15]] });
  eq(peek(t, d(10), 'legpress').target.kg, 105, 'uden pause: op i vægt'); const e1 = peek(t, d(20), 'legpress'), e2 = peek(t, d(45), 'legpress');
  ok(e1.target.comeback, 'pause > 14 dage markeres'); eq(e1.target.kg, 95, '105 × 0,9 = 94,5 → 95'); eq(e2.target.kg, 85, '105 × 0,8 = 84 → 85'); ok(!e1.target.up, 'ikke "op" efter pause'); eq(L.comebackFactor(t, d(14)), 1, 'præcis 14 dage: ingen nedsættelse'); }

// valg ved 3/6/9 mdr.
s = mk(); eq(L.blockInfo(s, d(90)).due, null, 'dag 90: intet valg'); eq(L.blockInfo(s, d(91)).due, { month: 3, forced: false }, 'dag 91: valg måned 3');
eq(L.blockInfo(s, d(182)).due, { month: 6, forced: false }, 'dag 182: valg måned 6'); eq(L.blockInfo(s, d(273)).due, { month: 9, forced: true }, 'dag 273: tvang måned 9');
eq(L.blockInfo(s, d(10)).daysToNext, 81, 'dage til første valg');
let r = L.decide(s, 'stay', d(100)); eq(r.state.program.block, 'full', 'bliv: samme blok'); eq(r.state.program.cp, 3, 'måned 3 er afgjort'); eq(r.state.program.blockStart, T0, 'blokstart uændret'); ok(r.stayed, 'bliv markeres');
eq(L.blockInfo(r.state, d(150)).due, null, 'ikke igen før måned 6'); eq(L.blockInfo(r.state, d(182)).due.month, 6, 'måned 6 kommer');
eq(L.blockInfo(r.state, d(100)).daysToNext, 82, 'dage til næste valg efter bliv'); eq(L.blockInfo(r.state, d(182)).daysToNext, 0, 'valget er nu');
let r2 = L.decide(r.state, 'stay', d(185)); eq(r2.state.program.cp, 6, 'måned 6 afgjort'); eq(L.blockInfo(r2.state, d(273)).due, { month: 9, forced: true }, 'derefter tvang');
let r3 = L.decide(r2.state, 'stay', d(280)); eq(r3.stayed, false, 'tvang kan ikke omgås med "bliv"'); eq(r3.state.program.block, 'ul', 'tvang: videre til upper/lower'); eq(r3.state.program.seq, 0, 'nyt program starter forfra'); eq(r3.state.blocks.length, 1, 'blok gemt i historik'); eq(r3.state.blocks[0].block, 'full', 'historik: fuldkrop');
let u = r3.state; eq(L.decide(u, 'next', d(280)), null, 'intet valg lige efter skift');
// skift ved måned 3 direkte, hele rundturen
let c = mk(); c = L.decide(c, 'next', d(91)).state; eq(c.program.block, 'ul', 'tidligt skift fuldkrop → UL'); const t2 = c.program.blockStart; eq(t2, d(91), 'blokstart = skiftedag');
c = L.decide(c, 'next', L.addDays(t2, 91)).state; eq(c.program.block, 'ppl', 'UL → PPL'); eq(c.program.cycle, 1, 'stadig cyklus 1');
const t3 = c.program.blockStart; const back = L.decide(c, 'next', L.addDays(t3, 273)); eq(back.state.program.block, 'full', 'PPL → forfra på fuldkrop'); eq(back.state.program.cycle, 2, 'cyklus 2'); ok(!back.stayed, 'skift markeres'); ok(L.blockInfo(c, L.addDays(t3, 10)).restart, 'efter PPL kommer fuldkrop (restart)'); ok(!L.blockInfo(mk(), T0).restart, 'efter fuldkrop kommer ikke en genstart');
// vægte bevares efter genstart
{ let t = mk(); t = sess(t, d(0), { goblet: [[16, 12], [16, 12], [16, 12]] }); t = L.decide(t, 'next', d(91)).state; ok(L.history(t, 'goblet', 1).length === 1, 'historik bevares på tværs af blokke'); }
// pas der tilhører en blok tælles i den blok
{ let t = mk(); t = sess(t, d(0)); t = sess(t, d(2)); eq(L.sessionsInBlock(t), 2, '2 pas i blokken'); t = L.decide(t, 'next', d(91)).state; eq(L.sessionsInBlock(t), 0, 'ny blok starter på 0'); }

// saveSession-validering
s = mk(); const se0 = L.buildSession(s, T0);
eq(L.saveSession(s, se0, {}, {}, T0), null, 'tomt pas gemmes ikke'); eq(L.saveSession(s, se0, { goblet: [{ kg: 10, reps: 0 }, { kg: 10, reps: 'x' }] }, {}, T0), null, 'ugyldige reps gemmes ikke'); eq(L.saveSession(s, se0, { findesikke: [{ kg: 1, reps: 1 }] }, {}, T0), null, 'ukendt øvelse ignoreres');
{ const n = L.saveSession(s, se0, { goblet: [{ kg: '16,5', reps: '10' }, { kg: -5, reps: 8 }] }, { feel: 99, note: 'x'.repeat(999) }, T0); eq(n.logs[0].ex.goblet, [{ kg: 16.5, reps: 10 }], 'komma-vægt læses, negativ vægt droppes'); eq(n.logs[0].feel, 5, 'feel begrænses'); eq(n.logs[0].note.length, 300, 'note begrænses'); eq(s.logs.length, 0, 'original state uændret'); }

// to pas samme dag: det senest gemte er det nyeste (styrer næste mål)
{ let t = mk(); t = sess(t, d(0), { goblet: [[16, 12], [16, 12], [16, 12]] }); t = sess(t, d(0), { goblet: [[18, 8], [18, 8], [18, 8]] }); eq(L.history(t, 'goblet', 1)[0].sets[0].kg, 18, 'seneste pas samme dag vinder'); eq(peek(t, d(2), 'goblet').target.kg, 18, 'målet bygger på seneste pas'); }

// rekorder
{ let t = mk(); eq(L.prs(t, { goblet: [{ kg: 20, reps: 8 }] }), [], 'første gang er ingen rekord'); t = sess(t, d(0), { goblet: [[16, 10], [16, 10], [16, 10]] }); const p = L.prs(t, { goblet: [{ kg: 18, reps: 8 }] }); eq(p.length, 1, 'tungere end før er rekord'); eq(p[0].prev, 16, 'forrige bedste'); eq(L.prs(t, { goblet: [{ kg: 16, reps: 12 }] }), [], 'samme vægt er ikke rekord'); eq(L.prs(t, { plank: [{ kg: 0, reps: 60 }] }), [], 'tid/kropsvægt giver ikke vægtrekord'); }

// vægt og trend
{ let t = mk(); eq(L.addWeight(t, 'abc', T0), null, 'ugyldig vægt afvises'); eq(L.addWeight(t, 12, T0), null, 'urealistisk vægt afvises'); t = L.addWeight(t, '104,5', T0); eq(t.weights.length, 1, 'samme dag overskrives'); eq(t.weights[0].kg, 104.5, 'ny værdi'); eq(L.trend([], T0), null, 'ingen vejninger');
  eq(L.trend(t.weights, T0).rateKg, null, 'for få punkter: intet tempo'); }
const wl = (startKg, pctPerWeek, weeks, step) => { let t = L.emptyState(T0, { name: 'Lars', birth: '1996-06-15', heightCm: 182, startKg: startKg, goalKg: 80, baseSteps: 5000 }); t.weights = []; for (let i = 0; i <= weeks * 7; i += step || 3) t = L.addWeight(t, Math.round(startKg * (1 - pctPerWeek / 100 * i / 7) * 10) / 10, d(i)); return t; };
{ const t = wl(105, 0.7, 4); const tr = L.trend(t.weights, d(28)); near(tr.ratePct, -0.7, 0.1, 'tendens −0,7 %/uge'); eq(L.adjustment(t, d(28)).kind, 'ok', '0,7 % er godt tempo');
  const slow = wl(105, 0.1, 4); eq(L.adjustment(slow, d(28)).kind, 'slow', 'for langsomt'); eq(L.adjustment(slow, d(28)).delta, -150, 'foreslår −150 kcal');
  const fast = wl(105, 1.6, 4); eq(L.adjustment(fast, d(28)).kind, 'fast', 'for hurtigt'); eq(L.adjustment(fast, d(28)).delta, 150, 'foreslår +150 kcal');
  const early = wl(105, 0.1, 2); eq(L.adjustment(early, d(14)).kind, 'wait', 'under 3 uger: vent');
  const lowP = L.addCheckin(slow, { proteinDays: 2 }, d(27)), hiP = L.addCheckin(slow, { proteinDays: 6 }, d(27)), oldP = L.addCheckin(slow, { proteinDays: 1 }, d(5));
  eq(L.adjustment(lowP, d(28)).delta, 0, 'stillestående + få proteindage: skær ikke i kalorier'); ok(/proteinmålet 2 af 7/.test(L.adjustment(lowP, d(28)).text), 'tekst nævner proteindage'); eq(L.adjustment(hiP, d(28)).delta, -150, 'stillestående + mange proteindage: −150 kcal'); eq(L.adjustment(oldP, d(28)).delta, -150, 'gammelt ugetjek (>14 dage) tæller ikke'); eq(L.adjustment(L.addCheckin(slow, { energy: 3 }, d(27)), d(28)).delta, -150, 'ugetjek uden proteindage: som før');
  const adj = L.applyAdjustment(slow, -150, d(28)); eq(adj.kcalAdj, -150, 'justering gemt'); eq(L.adjustment(adj, d(30)).kind, 'wait', 'ikke ny justering inden 14 dage'); eq(slow.kcalAdj, 0, 'original uændret');
  let capped = L.applyAdjustment(L.applyAdjustment(L.applyAdjustment(slow, -150, d(1)), -150, d(2)), -150, d(3)); eq(capped.kcalAdj, -300, 'loft ved −300'); capped.adjLog = []; eq(L.adjustment(capped, d(28)).delta, 0, 'ved loft: forslag om skridt i stedet'); }
{ const t = wl(105, 0.7, 4); t.profile.goalKg = 100; eq(L.adjustment(t, d(28)).kind, 'ok', 'endnu ikke ved mål'); const g2 = JSON.parse(JSON.stringify(t)); g2.profile.goalKg = 120; eq(L.adjustment(g2, d(28)).kind, 'goal', 'ved/under målvægt'); }

// kost
{ const n = L.nutrition(mk().profile, 105, 0, T0); eq(n.bmr, 2043, 'BMR (Mifflin mand)'); eq(n.deficit, 592, 'underskud = 20 % af vedligehold (maks. 600)'); eq(n.kcal, 2350, 'kcal = vedligehold − underskud, rundet til 50'); eq(n.protein, 160, '1,8 g/kg af målvægt 90'); ok(Math.abs(n.protein * 4 + n.fat * 9 + n.carbs * 4 - n.kcal) <= 60, 'makroer summer til kcal'); eq(L.nutrition(mk().profile, 105, -150, T0).kcal, 2200, 'justering trækkes fra'); eq(L.nutrition(mk().profile, 105, 9999, T0).kcal, 2650, 'justering begrænses til +300');
  // 18-årig, 200 cm, 125 kg (BMI ca. 31): højt vedligehold, underskud højst 600, protein af reference (BMI 27) uden målvægt
  const big = { heightCm: 200, birth: '2008-05-01', baseSteps: 5000 }; const nb = L.nutrition(big, 125, 0, T0); eq(nb.bmr, 2415, 'BMR for 125 kg/200 cm/18 år'); eq(nb.deficit, 600, 'underskud loftes ved 600'); eq(nb.kcal, 2900, 'kcal for stor, ung mand'); eq(nb.protein, 195, 'protein af referencevægt (BMI 27 ≈ 108 kg)'); eq(L.nutrition({ heightCm: 200, birth: '2008-05-01', goalKg: 105 }, 125, 0, T0).protein, 190, 'protein af målvægt når den er sat');
  eq(L.nutrition({ heightCm: 182, birth: '1996-06-15' }, null, 0, T0), null, 'uden vægt: ingen plan'); eq(L.nutrition({ heightCm: 'x', birth: '1996-06-15' }, 100, 0, T0), null, 'ugyldig højde'); eq(L.nutrition({ heightCm: 182 }, 100, 0, T0), null, 'uden fødselsdato/alder: ingen plan'); eq(L.nutrition({ heightCm: 182, age: 30, baseSteps: 5000 }, 105, 0).bmr, 2043, 'ældre data med alder (uden fødselsdato) virker stadig');
  const small = L.nutrition({ heightCm: 165, birth: '1966-01-01', baseSteps: 3000 }, 70, 0, T0); ok(small.kcal >= 1500 && small.kcal >= small.bmr - 25, 'aldrig under 1500 eller BMR: ' + small.kcal); }
{ const t = mk(); eq(L.stepGoal(t, T0), 6000, 'skridtmål: start + 1000'); eq(L.stepGoal(t, d(14)), 6500, '+500 hver 14. dag'); eq(L.stepGoal(t, d(700)), 10000, 'loft 10.000'); const lo = mk(); lo.profile.baseSteps = 1000; eq(L.stepGoal(lo, T0), 4000, 'gulv 4.000'); }

// ugetjek, cardio, vejepåmindelse
{ let t = mk(); ok(!L.checkinDue(t, d(3)), 'ingen ugetjek første dage'); ok(L.checkinDue(t, d(7)), 'ugetjek efter en uge'); t = L.addCheckin(t, { energy: 9, joints: 7, stepDays: 99, note: 'n' }, d(7)); eq(t.checkins[0].energy, 5, 'energi begrænses'); eq(t.checkins[0].joints, 2, 'led begrænses'); eq(t.checkins[0].stepDays, 7, 'skridtdage begrænses'); eq(t.checkins[0].proteinDays, null, 'proteindage mangler → null'); eq(L.addCheckin(t, { proteinDays: '5' }, d(8)).checkins[1].proteinDays, 5, 'proteindage gemmes'); eq(L.addCheckin(t, { proteinDays: 99 }, d(8)).checkins[1].proteinDays, 7, 'proteindage begrænses'); eq(L.addCheckin(t, { proteinDays: -3 }, d(8)).checkins[1].proteinDays, 0, 'proteindage kan ikke være negative'); ok(!L.checkinDue(t, d(9)), 'ikke igen efter 2 dage'); ok(L.checkinDue(t, d(13)), 'igen efter 6 dage');
  ok(!L.weighDue(t, d(3)), 'vejet for 3 dage siden'); ok(L.weighDue(t, d(6)), 'veje efter 6 dage');
  eq(L.addCardio(t, 2, d(1)), null, 'for kort cardio afvises'); t = L.addCardio(t, '35', d(1)); eq(L.cardioThisWeek(t, d(2)), 35, 'cardio tæller i ugen'); eq(L.cardioThisWeek(t, d(7)), 0, 'ny uge starter på 0'); }
{ let t = mk(); t = sess(t, d(0)); t = sess(t, d(2)); eq(L.sessionsThisWeek(t, d(3)), 2, 'pas denne uge'); eq(L.sessionsThisWeek(t, d(7)), 0, 'ny uge'); }

// intet i tilstanden peger på modtagere eller beskeder
{ const t = mk(); ok(!('sendTo' in t.profile) && !('reports' in t) && !L.buildReport, 'ingen modtager/besked-funktion'); }

console.log(bad ? bad + ' fejl' : 'lars-kerne: OK'); process.exit(bad ? 1 : 0);
