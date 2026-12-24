/* Lars — beregningskerne (ren logik, ingen DOM). Bruges af lars/index.html og testes i node (tests/lars.test.js).
   Program: Fuldkrop → Upper/Lower → PPL, hver blok med valg ved 3 og 6 mdr. og tvungent skift ved 9 mdr.; efter PPL starter det forfra.
   Datoer er ISO-strenge (YYYY-MM-DD), regnet ved middag for at undgå sommertids-fejl. Alle kalorie-/proteintal er ESTIMATER. */
(function (root) {
  'use strict';

  var CHECKPOINT_DAYS = [91, 182, 273]; // måned 3, 6, 9
  var CHECKPOINT_MONTHS = [3, 6, 9];
  var ORDER = ['full', 'ul', 'ppl'];
  var COMPOUND = { squat: 1, legpress: 1, bench: 1, dbbench: 1, rdl: 1, hipthrust: 1, row: 1, latpull: 1, shoulderdb: 1, goblet: 1, inclinedb: 1, dbrow: 1 };

  /* ── øvelsesbibliotek: inc = næste spring i vægt, ld = hvad kg'en gælder, unit 'sek' = tid, alt = erstatninger ── */
  var EX = {
    goblet:    { name: 'Goblet squat',                  inc: 2,   ld: 'hantel', alt: ['legpress', 'smithsquat', 'hacksquat', 'squat'],            cue: 'Hold hanten ind til brystet, sid dybt, knæene følger tæerne, ret ryg.' },
    legpress:  { name: 'Benpres',                       inc: 5,   alt: ['goblet', 'hacksquat', 'smithsquat', 'squat'],                           cue: 'Fødder i hoftebredde, sænk til knæene er ca. 90°, hele foden i pladen, lås ikke knæene hårdt.' },
    squat:     { name: 'Squat (stang)',                 inc: 5,   alt: ['legpress', 'smithsquat', 'hacksquat', 'goblet'],               cue: 'Stang på øvre ryg, stram mave, sid til lårene er parallelle, rejs dig op med hele foden.' },
    rdl:       { name: 'Rumænsk dødløft',               inc: 2.5, alt: ['hipthrust', 'backext', 'cablepull', 'legcurl'],                        cue: 'Skub numsen bagud, let bøjede knæ, stang/hantler tæt på benene, ryggen helt lige.' },
    hipthrust: { name: 'Bækkenløft (hip thrust)',       inc: 5,   alt: ['glutebridge', 'rdl', 'cablepull'],                              cue: 'Skulderblade mod bænken, skub hofterne op, spænd numsen øverst, hagen mod brystet.' },
    lunge:     { name: 'Udfald (bagud)',                inc: 2,   ld: 'hantel', alt: ['stepup', 'splitsquat', 'walklunge'],              cue: 'Stort skridt bagud, forreste knæ over foden, bagknæet næsten i gulvet.' },
    stepup:    { name: 'Step-ups',                      inc: 2,   ld: 'hantel', alt: ['lunge', 'splitsquat', 'walklunge'],               cue: 'Hele foden på bænken, rejs dig op med forreste ben uden at skubbe fra med det bagerste.' },
    legcurl:   { name: 'Lægcurl (maskine)',             inc: 2.5, alt: ['seatedlegcurl', 'rdl', 'hipthrust'],                              cue: 'Langsomt ned, hofterne presset ind mod puden, fuld bevægelse.' },
    legext:    { name: 'Benforlængelse',                inc: 2.5, alt: ['legpress', 'goblet', 'splitsquat'],                                   cue: 'Stræk helt ud, pause et sekund øverst, kontrolleret ned.' },
    calf:      { name: 'Læg-hævninger',                 inc: 5,   alt: ['seatedcalf', 'legpresscalf', 'singlecalf'],                                   cue: 'Fuld bevægelse: helt ned og helt op på tæerne, pause øverst.' },
    bench:     { name: 'Bænkpres (stang)',              inc: 2.5, alt: ['dbbench', 'chestpress', 'smithbench', 'pushup'],            cue: 'Skulderblade samlet, fødder i gulvet, stang til midt på brystet, pres lige op.' },
    dbbench:   { name: 'Bænkpres (hantler)',            inc: 2,   ld: 'hantel', alt: ['bench', 'chestpress', 'smithbench', 'pushup'],          cue: 'Albuer ca. 45° fra kroppen, sænk til hantlerne er ved brystet, pres op og lidt ind.' },
    inclinedb: { name: 'Skråbænkpres (hantler)',        inc: 2,   ld: 'hantel', alt: ['inclinepress', 'chestpress', 'dbbench', 'pushup'],          cue: 'Bænk på 30°, albuer ikke helt ud til siden, kontrolleret ned.' },
    chestpress:{ name: 'Brystpres (maskine)',           inc: 2.5, alt: ['dbbench', 'bench', 'pecdeck', 'pushup'],                          cue: 'Juster sædet så håndtagene er i brysthøjde, pres uden at løfte skuldrene.' },
    shoulderdb:{ name: 'Skulderpres (hantler)',         inc: 2,   ld: 'hantel', alt: ['shoulderm', 'arnold', 'smithshoulder'],           cue: 'Sid med ret ryg, pres lige op over hovedet, stram mave så du ikke svajer.' },
    shoulderm: { name: 'Skulderpres (maskine)',         inc: 2.5, alt: ['shoulderdb', 'arnold', 'smithshoulder'],                       cue: 'Sædet så håndtagene starter ved skulderhøjde, pres op uden at svaje i ryggen.' },
    lateral:   { name: 'Sidehævninger',                 inc: 1,   ld: 'hantel', alt: ['cablelateral', 'machinelateral', 'frontraise'],                      cue: 'Let bøjede albuer, løft til skulderhøjde, ingen sving i kroppen.' },
    latpull:   { name: 'Latsræk',                       inc: 2.5, alt: ['neutralpull', 'assistedpullup', 'straightarm', 'dbrow'],                            cue: 'Træk stangen mod øvre bryst, albuer ned i lommerne, ingen sving.' },
    row:       { name: 'Siddende roning (kabel)',       inc: 2.5, alt: ['dbrow', 'chestrow', 'tbarrow'],                            cue: 'Bryst frem, træk mod navlen, pres skulderbladene sammen, kontrolleret tilbage.' },
    dbrow:     { name: 'Hantelroning (enarms)',         inc: 2,   ld: 'hantel', alt: ['row', 'chestrow', 'tbarrow'],                 cue: 'Støt på bænk, ret ryg, træk hanten mod hoften, albuen tæt på kroppen.' },
    facepull:  { name: 'Face pulls',                    inc: 2.5, alt: ['reversefly', 'reversepec', 'bandpullapart'],                                   cue: 'Kabel i ansigtshøjde, træk mod panden, albuer høje, pres skulderbladene sammen.' },
    triceps:   { name: 'Triceps pushdown',              inc: 2.5, alt: ['ohtri', 'skullcrusher', 'kickback'],                            cue: 'Albuer fast ind til siden, stræk helt ud, kontrolleret op.' },
    ohtri:     { name: 'Triceps over hovedet',          inc: 2.5, alt: ['triceps', 'skullcrusher', 'kickback'],                          cue: 'Albuer peger frem, sænk bag hovedet, stræk helt ud.' },
    curl:      { name: 'Bicepscurl (hantler)',          inc: 2,   ld: 'hantel', alt: ['hammer', 'ezcurl', 'cablecurl', 'preacher'],              cue: 'Albuer ind til siden, ingen sving, kontrolleret ned.' },
    hammer:    { name: 'Hammercurl',                    inc: 2,   ld: 'hantel', alt: ['curl', 'ropehammer', 'cablecurl', 'ezcurl'],                cue: 'Neutralt greb (tommel op), albuer fast, løft uden at svinge.' },
    crunch:    { name: 'Kabel-crunch',                  inc: 2.5, alt: ['machinecrunch', 'legraise', 'deadbug'],                          cue: 'Rund ryggen og pres albuerne mod knæene, uden at trække med armene.' },
    plank:     { name: 'Plank',                         unit: 'sek', alt: ['plankknee', 'birddog', 'deadbug', 'sideplank'],                        cue: 'Krop i lige linje, stram mave og numse, se ned i gulvet, ånd roligt.' },
    sideplank: { name: 'Sideplanke (pr. side)',         unit: 'sek', alt: ['sideplankknee', 'plank', 'birddog'],                          cue: 'Albue under skulderen, hofterne højt, krop i lige linje.' },
    farmer:    { name: 'Farmer\u2019s walk',            inc: 2,   unit: 'sek', ld: 'hantel', alt: ['suitcase', 'plank', 'birddog'], cue: 'Tunge hantler, ret ryg, skuldre ned og tilbage, små kontrollerede skridt.' },
    deadbug:   { name: 'Dead bug (pr. side)',           alt: ['birddog', 'plankknee', 'machinecrunch'],                                             cue: 'Lænden presset mod gulvet, modsatte arm og ben ud langsomt, ånd ud på vej ud.' },
    hacksquat: { name: 'Hack squat (maskine)',          inc: 5,   alt: [], cue: 'Ryg mod puden, fødder i skulderbredde, sænk kontrolleret til 90° og pres op.' },
    smithsquat:{ name: 'Squat i Smith-maskine',         inc: 5,   alt: [], cue: 'Fødder lidt foran stangen, sid ned og tilbage, hold ryggen lige.' },
    backext:   { name: 'Rygforlængelse (bænk)',         inc: 2.5, alt: [], cue: 'Hofter på puden, ret ryg hele vejen, løft til kroppen er i lige linje, ikke højere.' },
    cablepull: { name: 'Cable pull-through',            inc: 2.5, alt: [], cue: 'Stå med ryggen til kablet, skub numsen bagud og rejs dig ved at presse hofterne frem.' },
    glutebridge:{ name: 'Glute bridge',                 inc: 5,   alt: [], cue: 'Liggende, fødder tæt på numsen, skub hofterne op og spænd numsen øverst.' },
    splitsquat:{ name: 'Split squat',                   inc: 2,   ld: 'hantel', alt: [], cue: 'Lang afstand mellem fødderne, sænk lige ned, forreste knæ over foden.' },
    walklunge: { name: 'Gående udfald',                 inc: 2,   ld: 'hantel', alt: [], cue: 'Stort skridt frem, sænk bagknæet mod gulvet, skub fra og tag næste skridt.' },
    seatedlegcurl:{ name: 'Siddende lægcurl',           inc: 2.5, alt: [], cue: 'Ryggen mod puden, curl hælene ind under dig, langsomt tilbage.' },
    seatedcalf:{ name: 'Siddende læg-hævning',          inc: 5,   alt: [], cue: 'Pres op på tæerne, pause øverst, langsomt helt ned.' },
    legpresscalf:{ name: 'Læg-hævning i benpres',       inc: 5,   alt: [], cue: 'Kun forfoden på pladen, pres op på tæerne, kontrolleret ned. Lås ikke knæene.' },
    singlecalf:{ name: 'Enbens læg-hævning',            inc: 2,   ld: 'hantel', alt: [], cue: 'Stå på kanten af et trin med en hånd til støtte, helt ned og helt op.' },
    smithbench:{ name: 'Bænkpres i Smith-maskine',      inc: 2.5, alt: [], cue: 'Skulderblade samlet, sænk til midt på brystet, pres lige op.' },
    pushup:    { name: 'Armstrækninger (evt. hævet)',   alt: [], cue: 'Hænderne på en bænk eller stang, hvis det er for tungt. Krop i lige linje, bryst ned mod hænderne.' },
    inclinepress:{ name: 'Skråbænkpres (maskine)',      inc: 2.5, alt: [], cue: 'Sædet så håndtagene er under skuldrene, pres frem og op uden at løfte skuldrene.' },
    pecdeck:   { name: 'Pec deck (flyes-maskine)',      inc: 2.5, alt: [], cue: 'Lette bevægelser, saml armene foran brystet, kontrolleret tilbage.' },
    arnold:    { name: 'Arnold press',                  inc: 2,   ld: 'hantel', alt: [], cue: 'Start med håndfladerne mod dig, drej udad mens du presser op over hovedet.' },
    smithshoulder:{ name: 'Skulderpres i Smith-maskine',inc: 2.5, alt: [], cue: 'Sid med ret ryg, sænk til hagehøjde, pres lige op.' },
    cablelateral:{ name: 'Sidehævninger (kabel)',       inc: 1,   alt: [], cue: 'Kabel i siden, løft armen ud til skulderhøjde, ingen sving.' },
    machinelateral:{ name: 'Sidehævninger (maskine)',   inc: 2.5, alt: [], cue: 'Pude mod overarmene, løft albuerne op til skulderhøjde.' },
    frontraise:{ name: 'Frontløft',                     inc: 1,   ld: 'hantel', alt: [], cue: 'Løft hantlerne frem til skulderhøjde med let bøjede albuer, ingen sving.' },
    neutralpull:{ name: 'Latsræk (neutralt greb)',      inc: 2.5, alt: [], cue: 'Træk håndtaget mod øvre bryst, albuer ned langs kroppen.' },
    assistedpullup:{ name: 'Assisteret pull-up',        inc: 2.5, alt: [], cue: 'Vægten er hjælpen: mindre vægt = sværere. Træk brystet mod stangen.' },
    straightarm:{ name: 'Lige-arm pulldown (kabel)',    inc: 2.5, alt: [], cue: 'Næsten strakte arme, træk stangen ned mod lårene, mærk ryggen arbejde.' },
    chestrow:  { name: 'Roning med bryststøtte',        inc: 2.5, alt: [], cue: 'Bryst mod puden, træk albuerne bagud og pres skulderbladene sammen.' },
    tbarrow:   { name: 'T-bar roning',                  inc: 2.5, alt: [], cue: 'Ret ryg, bryst frem, træk mod navlen, kontrolleret ned.' },
    reversefly:{ name: 'Omvendte flyes (hantler)',      inc: 1,   ld: 'hantel', alt: [], cue: 'Foroverbøjet med ret ryg, løft armene ud til siden, pres skulderbladene sammen.' },
    reversepec:{ name: 'Omvendt pec deck',              inc: 2.5, alt: [], cue: 'Bryst mod puden, træk armene bagud i en bue, pause bagved.' },
    bandpullapart:{ name: 'Elastik pull-apart',         alt: [], cue: 'Træk elastikken fra hinanden i brysthøjde, pres skulderbladene sammen.' },
    skullcrusher:{ name: 'Skull crushers (EZ-stang)',   inc: 2.5, alt: [], cue: 'Liggende, sænk stangen mod panden med faste albuer, stræk ud.' },
    kickback:  { name: 'Triceps kickback',              inc: 1,   ld: 'hantel', alt: [], cue: 'Foroverbøjet, overarmen fast mod kroppen, stræk underarmen helt ud.' },
    ezcurl:    { name: 'Curl (EZ-stang)',               inc: 2.5, alt: [], cue: 'Albuer ind til siden, løft uden sving, kontrolleret ned.' },
    cablecurl: { name: 'Curl (kabel)',                  inc: 2.5, alt: [], cue: 'Albuer fast, curl op mod skuldrene, langsomt ned.' },
    preacher:  { name: 'Preacher curl (maskine)',       inc: 2.5, alt: [], cue: 'Overarmene fast på puden, løft op og sænk langsomt helt ned.' },
    ropehammer:{ name: 'Hammercurl (kabel/reb)',        inc: 2.5, alt: [], cue: 'Neutralt greb, albuer fast ind til siden, curl op.' },
    legraise:  { name: 'Benløft liggende',              alt: [], cue: 'Liggende med lænden mod gulvet, løft benene og sænk dem langsomt.' },
    machinecrunch:{ name: 'Mavemaskine',                inc: 2.5, alt: [], cue: 'Rund overkroppen ind mod hofterne, langsomt tilbage.' },
    plankknee: { name: 'Plank (på knæ)',                unit: 'sek', alt: [], cue: 'Samme lige linje som plank, men med knæene i gulvet.' },
    birddog:   { name: 'Bird dog (pr. side)',           alt: [], cue: 'På alle fire, stræk modsat arm og ben ud, ret ryg, ingen vrid.' },
    sideplankknee:{ name: 'Sideplanke på knæ (pr. side)', unit: 'sek', alt: [], cue: 'Albue under skulderen, knæene i gulvet, løft hofterne op i lige linje.' },
    suitcase:  { name: 'Suitcase carry (pr. side)',     inc: 2,   unit: 'sek', ld: 'hantel', alt: [], cue: 'Én tung hantel i siden, stå helt lodret uden at læne dig, gå roligt.' }
  };
  function S(id, sets, lo, hi) { return { id: id, sets: sets, lo: lo, hi: hi }; }

  var BLOCKS = {
    full: {
      key: 'full', label: 'Fuldkrop', perWeek: 3, cardioMin: 60,
      intro: 'Tre hele-krops pas om ugen (A og B skiftevis). Hver muskel trænes ofte, du lærer øvelserne, og du bygger vane. Det er det bedste udgangspunkt for en nybegynder, der vil tabe sig.',
      days: [
        { key: 'A', label: 'Fuldkrop A', ex: [S('goblet', 3, 8, 12), S('dbbench', 3, 8, 12), S('row', 3, 10, 12), S('rdl', 3, 8, 12), S('plank', 3, 15, 45)] },
        { key: 'B', label: 'Fuldkrop B', ex: [S('legpress', 3, 10, 15), S('shoulderdb', 3, 8, 12), S('latpull', 3, 8, 12), S('stepup', 3, 8, 12), S('farmer', 3, 30, 60)] }
      ]
    },
    ul: {
      key: 'ul', label: 'Upper / Lower', perWeek: 4, cardioMin: 60,
      intro: 'Fire pas om ugen: overkrop og underkrop skiftevis. Lidt mere volumen pr. muskel og tungere løft, nu hvor teknikken sidder.',
      days: [
        { key: 'OA', label: 'Overkrop A', ex: [S('bench', 3, 6, 10), S('row', 3, 8, 12), S('shoulderdb', 3, 8, 12), S('latpull', 3, 8, 12), S('triceps', 2, 10, 15), S('curl', 2, 10, 15)] },
        { key: 'UA', label: 'Underkrop A', ex: [S('squat', 3, 6, 10), S('rdl', 3, 8, 10), S('lunge', 2, 10, 12), S('legcurl', 3, 10, 15), S('calf', 3, 12, 15), S('crunch', 3, 10, 15)] },
        { key: 'OB', label: 'Overkrop B', ex: [S('inclinedb', 3, 8, 12), S('dbrow', 3, 8, 12), S('lateral', 3, 12, 15), S('facepull', 3, 12, 15), S('ohtri', 2, 10, 15), S('hammer', 2, 10, 15)] },
        { key: 'UB', label: 'Underkrop B', ex: [S('legpress', 3, 8, 12), S('hipthrust', 3, 8, 12), S('stepup', 2, 10, 12), S('legext', 2, 12, 15), S('calf', 3, 12, 15), S('sideplank', 3, 20, 45)] }
      ]
    },
    ppl: {
      key: 'ppl', label: 'Push / Pull / Ben', perWeek: 5, cardioMin: 45,
      intro: 'Fem pas om ugen (seks hvis du har overskud): Push, Pull og Ben i en rotation. Mest volumen og variation. Det kræver, at søvn og mad er i orden.',
      days: [
        { key: 'PuA', label: 'Push A', ex: [S('bench', 3, 6, 10), S('shoulderdb', 3, 8, 12), S('inclinedb', 3, 8, 12), S('lateral', 3, 12, 15), S('triceps', 3, 10, 15)] },
        { key: 'PlA', label: 'Pull A', ex: [S('latpull', 3, 8, 12), S('row', 3, 8, 12), S('facepull', 3, 12, 15), S('curl', 3, 10, 15), S('hammer', 2, 10, 15)] },
        { key: 'LgA', label: 'Ben A', ex: [S('squat', 3, 6, 10), S('rdl', 3, 8, 10), S('lunge', 2, 10, 12), S('legcurl', 3, 10, 15), S('calf', 3, 12, 15), S('crunch', 3, 10, 15)] },
        { key: 'PuB', label: 'Push B', ex: [S('inclinedb', 3, 8, 12), S('shoulderm', 3, 8, 12), S('chestpress', 2, 10, 15), S('lateral', 3, 12, 15), S('ohtri', 3, 10, 15)] },
        { key: 'PlB', label: 'Pull B', ex: [S('dbrow', 3, 8, 12), S('latpull', 3, 10, 12), S('facepull', 3, 12, 15), S('hammer', 3, 10, 15), S('curl', 2, 10, 15)] },
        { key: 'LgB', label: 'Ben B', ex: [S('legpress', 3, 8, 12), S('hipthrust', 3, 8, 12), S('stepup', 2, 10, 12), S('legext', 2, 12, 15), S('legcurl', 2, 10, 15), S('calf', 3, 12, 15), S('sideplank', 3, 20, 45)] }
      ]
    }
  };

  /* ── hjælpere ── */
  function parse(iso) { return new Date(String(iso) + 'T12:00:00'); }
  function isISO(s) { return typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s) && !isNaN(parse(s).getTime()); }
  function toISO(d) { return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); }
  function addDays(iso, n) { var d = parse(iso); d.setDate(d.getDate() + n); return toISO(d); }
  function diffDays(a, b) { return Math.round((parse(b) - parse(a)) / 86400000); }
  function weekStart(iso) { return addDays(iso, -((parse(iso).getDay() + 6) % 7)); }
  function num(x) { var n = parseFloat(String(x).replace(',', '.')); return isFinite(n) ? n : null; }
  function r1(x) { return Math.round(x * 10) / 10; }
  function r2(x) { return Math.round(x * 100) / 100; }
  function roundTo(x, step) { return r2(Math.round(x / step) * step); }
  function clone(o) { return JSON.parse(JSON.stringify(o)); }
  function clamp(x, a, b) { return Math.max(a, Math.min(b, x)); }
  function fmt(x) { return String(r1(x)).replace('.', ','); }

  /* ── tilstand ── */
  function emptyState(today, profile) {
    profile = profile || {};
    var kg = num(profile.startKg);
    return {
      v: 1, created: today,
      profile: { name: String(profile.name || 'Lars').slice(0, 40), birth: isISO(profile.birth) ? profile.birth : null, age: num(profile.age), heightCm: num(profile.heightCm), startKg: kg, goalKg: num(profile.goalKg), baseSteps: num(profile.baseSteps) },
      program: { block: 'full', blockStart: today, seq: 0, cp: 0, cycle: 1 },
      blocks: [], logs: [], weights: kg ? [{ date: today, kg: kg }] : [], checkins: [], cardio: [], subs: {}, kcalAdj: 0, adjLog: []
    };
  }
  // Alder ud fra fødselsdato (ellers et gemt tal fra ældre data).
  function ageOf(profile, today) {
    if (profile && isISO(profile.birth) && isISO(today)) { var b = parse(profile.birth), t = parse(today), a = t.getFullYear() - b.getFullYear(); if (t.getMonth() < b.getMonth() || (t.getMonth() === b.getMonth() && t.getDate() < b.getDate())) a--; return a; }
    return num(profile && profile.age);
  }
  function arr(a) { return Array.isArray(a) ? a : []; }
  // Gør en tilfældig (evt. korrupt) værdi til en gyldig tilstand eller null.
  function normalize(raw) {
    if (!raw || typeof raw !== 'object' || !raw.profile || !raw.program || !isISO(raw.created)) return null;
    var s = clone(raw), p = s.program;
    if (ORDER.indexOf(p.block) < 0 || !isISO(p.blockStart)) return null;
    p.seq = Math.max(0, parseInt(p.seq, 10) || 0); p.cp = CHECKPOINT_MONTHS.indexOf(p.cp) >= 0 ? p.cp : 0; p.cycle = Math.max(1, parseInt(p.cycle, 10) || 1);
    s.blocks = arr(s.blocks); s.adjLog = arr(s.adjLog);
    s.logs = arr(s.logs).filter(function (l) { return l && isISO(l.date) && l.ex && typeof l.ex === 'object'; });
    s.weights = arr(s.weights).filter(function (w) { return w && isISO(w.date) && num(w.kg) !== null && num(w.kg) > 20 && num(w.kg) < 400; }).map(function (w) { return { date: w.date, kg: num(w.kg) }; });
    s.checkins = arr(s.checkins).filter(function (c) { return c && isISO(c.date); });
    s.cardio = arr(s.cardio).filter(function (c) { return c && isISO(c.date) && num(c.min) > 0; });
    s.subs = s.subs && typeof s.subs === 'object' ? s.subs : {};
    Object.keys(s.subs).forEach(function (k) { if (!EX[k] || !EX[s.subs[k]]) delete s.subs[k]; });
    s.kcalAdj = clamp(num(s.kcalAdj) || 0, -300, 300);
    return s;
  }

  /* ── blok, uge og valg ── */
  function blockInfo(state, today) {
    var p = state.program, def = BLOCKS[p.block], days = Math.max(0, diffDays(p.blockStart, today)), weeksIn = Math.floor(days / 7);
    var due = null;
    for (var i = CHECKPOINT_DAYS.length - 1; i >= 0; i--) {
      if (days >= CHECKPOINT_DAYS[i] && CHECKPOINT_MONTHS[i] > p.cp) { due = { month: CHECKPOINT_MONTHS[i], forced: CHECKPOINT_MONTHS[i] === 9 }; break; }
    }
    var nextAt = null; for (var j = 0; j < CHECKPOINT_DAYS.length; j++) { if (CHECKPOINT_MONTHS[j] > p.cp) { nextAt = CHECKPOINT_DAYS[j]; break; } }
    var nextKey = ORDER[(ORDER.indexOf(p.block) + 1) % ORDER.length];
    return { block: p.block, def: def, days: days, weeksIn: weeksIn, due: due, daysToNext: nextAt === null ? null : Math.max(0, nextAt - days), nextBlock: nextKey, restart: nextKey === 'full', deload: weeksIn >= 3 && (weeksIn + 1) % 4 === 0, onboarding: weeksIn < 2 };
  }
  function sessionsInBlock(state) { var p = state.program; return state.logs.filter(function (l) { return l.bs === p.blockStart && l.block === p.block; }).length; }
  function sessionsThisWeek(state, today) { var w = weekStart(today); return state.logs.filter(function (l) { return l.date >= w && l.date <= addDays(w, 6); }).length; }
  function cardioThisWeek(state, today) { var w = weekStart(today); return state.cardio.filter(function (c) { return c.date >= w && c.date <= addDays(w, 6); }).reduce(function (a, c) { return a + num(c.min); }, 0); }
  function gapDays(state, today) {
    var last = state.logs.reduce(function (m, l) { return l.date > m ? l.date : m; }, '');
    return diffDays(last || state.program.blockStart, today);
  }
  function comebackFactor(state, today) { var g = gapDays(state, today); return g <= 14 ? 1 : g <= 35 ? 0.9 : 0.8; }

  /* ── dobbelt progression ── */
  function history(state, id, n) {
    // nyeste først; to pas samme dag: det senest gemte (højeste position) er det nyeste
    var out = [], logs = state.logs.map(function (l, i) { return { l: l, i: i }; }).sort(function (a, b) { return a.l.date === b.l.date ? b.i - a.i : (a.l.date < b.l.date ? 1 : -1); }).map(function (x) { return x.l; });
    for (var i = 0; i < logs.length && out.length < n; i++) {
      var sets = arr(logs[i].ex[id]).filter(function (s) { return s && num(s.reps) > 0; }).map(function (s) { return { kg: num(s.kg) || 0, reps: num(s.reps) }; });
      if (sets.length) out.push({ date: logs[i].date, sets: sets });
    }
    return out;
  }
  function workKg(sets) { return sets.reduce(function (m, s) { return Math.max(m, s.kg); }, 0); }
  function atKg(sets, kg) { return sets.filter(function (s) { return s.kg === kg; }); }
  function minReps(sets) { return sets.reduce(function (m, s) { return Math.min(m, s.reps); }, Infinity); }
  function targetFor(state, spec, today, deload) {
    var ex = EX[spec.id], h = history(state, spec.id, 2), step = ex.unit === 'sek' ? 5 : 1;
    var out = { sets: deload ? Math.max(2, spec.sets - 1) : spec.sets, lo: spec.lo, hi: spec.hi, kg: null, reps: spec.lo, first: !h.length, deload: !!deload, up: false, down: false, comeback: false, last: h[0] || null };
    if (!h.length) return out;
    var kg = workKg(h[0].sets), top = atKg(h[0].sets, kg), minR = minReps(top);
    if (deload) { out.kg = kg; out.reps = spec.lo; }
    else if (!ex.inc) { out.kg = kg; out.reps = Math.min(spec.hi, Math.max(spec.lo, minR + step)); }
    else if (top.length >= spec.sets && minR >= spec.hi) { out.kg = r2(kg + ex.inc); out.reps = spec.lo; out.up = true; }
    else {
      var prev = h[1], failTwice = minR < spec.lo && prev && workKg(prev.sets) === kg && minReps(atKg(prev.sets, kg)) < spec.lo;
      out.kg = failTwice ? Math.max(0, r2(kg - ex.inc)) : kg; out.down = !!failTwice;
      out.reps = failTwice ? spec.lo : Math.min(spec.hi, Math.max(spec.lo, minR + step));
    }
    var cf = comebackFactor(state, today);
    if (cf < 1 && out.kg > 0 && ex.inc) { out.kg = roundTo(out.kg * cf, ex.inc); out.comeback = true; out.up = false; }
    return out;
  }
  // Valgmuligheder for en programplads: originalens erstatninger + originalen selv, uden den øvelse der er valgt nu.
  function altsFor(specId, curId) {
    var all = arr(EX[specId].alt).concat(curId === specId ? [] : [specId]);
    return all.filter(function (a, i) { return a !== curId && EX[a] && all.indexOf(a) === i; });
  }
  function restFor(id) { return COMPOUND[id] ? 90 : 60; }

  // Dagens pas: næste dag i blokkens rotation, med mål pr. øvelse.
  function buildSession(state, today) {
    var info = blockInfo(state, today), days = info.def.days, day = days[state.program.seq % days.length], sets = 0;
    var exs = day.ex.map(function (spec) {
      var id = state.subs[spec.id] || spec.id, ex = EX[id], t = targetFor(state, { id: id, sets: spec.sets, lo: spec.lo, hi: spec.hi }, today, info.deload);
      sets += t.sets;
      return { specId: spec.id, id: id, name: ex.name, cue: ex.cue, unit: ex.unit || 'reps', ld: ex.ld || null, bw: !ex.inc && !ex.ld, alts: altsFor(spec.id, id), rest: restFor(id), target: t };
    });
    return { block: info.block, blockLabel: info.def.label, dayKey: day.key, label: day.label, seq: state.program.seq, deload: info.deload, onboarding: info.onboarding, minutes: Math.round(8 + sets * 2.2), exercises: exs, comeback: comebackFactor(state, today) < 1 };
  }

  function prs(state, entries) {
    var out = [];
    Object.keys(entries).forEach(function (id) {
      var done = entries[id].filter(function (s) { return num(s.reps) > 0; }), kg = workKg(done.map(function (s) { return { kg: num(s.kg) || 0, reps: num(s.reps) }; }));
      var prev = history(state, id, 1000), best = prev.reduce(function (m, h) { return Math.max(m, workKg(h.sets)); }, 0);
      if (prev.length && kg > best && EX[id] && EX[id].inc) out.push({ id: id, name: EX[id].name, kg: kg, prev: best });
    });
    return out;
  }

  // Gemmer en gennemført session. entries: { øvelsesId: [{kg, reps}] }. Returnerer ny tilstand (uden at ændre den gamle).
  function saveSession(state, session, entries, meta, today) {
    var s = clone(state), clean = {};
    Object.keys(entries || {}).forEach(function (id) {
      if (!EX[id]) return;
      var sets = arr(entries[id]).filter(function (x) { return x && num(x.reps) > 0 && num(x.reps) < 1000 && (num(x.kg) === null || (num(x.kg) >= 0 && num(x.kg) < 1000)); }).map(function (x) { return { kg: num(x.kg) || 0, reps: num(x.reps) }; });
      if (sets.length) clean[id] = sets;
    });
    if (!Object.keys(clean).length) return null;
    s.logs.push({ id: 'l' + today.replace(/-/g, '') + '_' + s.logs.length, date: today, block: s.program.block, bs: s.program.blockStart, day: session.dayKey, ex: clean, feel: clamp(parseInt(meta && meta.feel, 10) || 3, 1, 5), note: String((meta && meta.note) || '').slice(0, 300), min: Math.max(0, parseInt(meta && meta.min, 10) || 0) });
    s.program.seq += 1;
    return s;
  }

  /* ── vægt, trend og kost ── */
  function addWeight(state, kg, today) {
    var v = num(kg); if (v === null || v < 30 || v > 300) return null;
    var s = clone(state); s.weights = s.weights.filter(function (w) { return w.date !== today; }); s.weights.push({ date: today, kg: r1(v) });
    s.weights.sort(function (a, b) { return a.date < b.date ? -1 : 1; }); return s;
  }
  function trend(weights, today) {
    var w = weights.slice().sort(function (a, b) { return a.date < b.date ? -1 : 1; }); if (!w.length) return null;
    var latest = w[w.length - 1], out = { latest: latest.kg, latestDate: latest.date, first: w[0].kg, n: w.length, rateKg: null, ratePct: null };
    var win = w.filter(function (x) { return diffDays(x.date, today) <= 28; });
    if (win.length >= 3 && diffDays(win[0].date, win[win.length - 1].date) >= 10) {
      var x0 = win[0].date, xs = win.map(function (x) { return diffDays(x0, x.date); }), ys = win.map(function (x) { return x.kg; });
      var mx = xs.reduce(function (a, b) { return a + b; }, 0) / xs.length, my = ys.reduce(function (a, b) { return a + b; }, 0) / ys.length, nu = 0, de = 0;
      for (var i = 0; i < xs.length; i++) { nu += (xs[i] - mx) * (ys[i] - my); de += (xs[i] - mx) * (xs[i] - mx); }
      if (de > 0) { out.rateKg = r2(nu / de * 7); out.ratePct = r2(out.rateKg / my * 100); }
    }
    return out;
  }
  function nutrition(profile, kg, kcalAdj, today) {
    var h = num(profile.heightCm), age = ageOf(profile, today); kg = num(kg);
    if (!h || !age || !kg) return null;
    var bmr = Math.round(10 * kg + 6.25 * h - 5 * age + 5), steps = num(profile.baseSteps) || 5000;
    var tdee = bmr * (steps < 5000 ? 1.35 : steps < 8000 ? 1.45 : 1.55), deficit = Math.min(600, 0.2 * tdee);
    var kcal = Math.max(1500, Math.round(bmr / 50) * 50, Math.round((tdee - deficit + clamp(num(kcalAdj) || 0, -300, 300)) / 50) * 50);
    var ref = num(profile.goalKg) > 0 ? num(profile.goalKg) : Math.min(kg, 27 * Math.pow(h / 100, 2)), protein = Math.min(220, Math.round(1.8 * ref / 5) * 5);
    var fat = Math.round(0.3 * kcal / 9 / 5) * 5, carbs = Math.max(0, Math.round((kcal - 4 * protein - 9 * fat) / 4 / 5) * 5);
    return { bmr: bmr, tdee: Math.round(tdee / 50) * 50, kcal: kcal, protein: protein, fat: fat, carbs: carbs, deficit: Math.round(deficit) };
  }
  function stepGoal(state, today) {
    var base = num(state.profile.baseSteps) || 5000, days = Math.max(0, diffDays(state.created, today));
    return clamp(Math.round((base + 1000 + 500 * Math.floor(days / 14)) / 500) * 500, 4000, 10000);
  }
  // Forslag til justering ud fra vægttendens (mål: 0,5–1 % af kropsvægt pr. uge). Ændrer aldrig noget selv.
  function adjustment(state, today) {
    var t = trend(state.weights, today), days = Math.max(0, diffDays(state.created, today)), goal = num(state.profile.goalKg);
    if (t && goal && t.latest <= goal) return { kind: 'goal', text: 'Du er nået til dit mål. Tal med Oliver om, hvad næste skridt er (hold vægten eller bygge muskler).' };
    if (days < 21 || !t || t.ratePct === null) return { kind: 'wait', text: 'Vi skal bruge ca. 3 ugers vejninger (mindst 3 stk.) før vi kan vurdere dit tempo. Vej dig 1-2 gange om ugen, samme tidspunkt.' };
    var last = state.adjLog.length ? state.adjLog[state.adjLog.length - 1].date : null;
    if (last && diffDays(last, today) < 14) return { kind: 'wait', text: 'Du ændrede for nylig. Vent 2 uger, så vi kan se effekten.' };
    if (t.ratePct < -1.25) return { kind: 'fast', delta: 150, text: 'Du taber hurtigere end 1,25 % pr. uge (' + fmt(Math.abs(t.rateKg)) + ' kg). Det koster muskler. Spis ca. 150 kcal mere om dagen.' };
    if (t.ratePct > -0.25) {
      var ci = state.checkins.length ? state.checkins[state.checkins.length - 1] : null; // seneste ugetjek (højst 14 dage gammelt) med proteindage
      if (ci && ci.proteinDays !== null && ci.proteinDays !== undefined && ci.proteinDays <= 3 && diffDays(ci.date, today) <= 14) return { kind: 'slow', delta: 0, text: 'Vægten står næsten stille, og du ramte kun proteinmålet ' + ci.proteinDays + ' af 7 dage. Start dér: ram proteinmålet de fleste dage i 2 uger, før du skærer i kalorierne.' };
      if ((state.kcalAdj || 0) <= -300) return { kind: 'slow', delta: 0, text: 'Vægten står stille, og du har allerede sænket kalorierne to gange. Øg i stedet skridtene med ca. 1.000 om dagen og tjek, at du måler maden ærligt.' };
      return { kind: 'slow', delta: -150, text: 'Du taber under 0,25 % pr. uge. Spis ca. 150 kcal mindre om dagen, eller gå ca. 1.000 skridt mere, og vurder igen om 2 uger.' };
    }
    return { kind: 'ok', text: 'Godt tempo: ' + fmt(Math.abs(t.rateKg)) + ' kg pr. uge (' + fmt(Math.abs(t.ratePct)) + ' %). Fortsæt, som du gør.' };
  }
  function applyAdjustment(state, delta, today) {
    var s = clone(state), d = num(delta) || 0; if (!d) return s;
    s.kcalAdj = clamp((s.kcalAdj || 0) + d, -300, 300); s.adjLog.push({ date: today, delta: d }); return s;
  }

  /* ── ugentligt tjek, påmindelser ── */
  function weighDue(state, today) { var t = trend(state.weights, today); return !t || diffDays(t.latestDate, today) >= 6; }
  function checkinDue(state, today) {
    if (diffDays(state.created, today) < 6) return false;
    var last = state.checkins.reduce(function (m, c) { return c.date > m ? c.date : m; }, '');
    return !last || diffDays(last, today) >= 6;
  }
  function addCheckin(state, c, today) {
    var s = clone(state);
    s.checkins.push({ date: today, energy: clamp(parseInt(c.energy, 10) || 3, 1, 5), joints: clamp(parseInt(c.joints, 10) || 0, 0, 2), stepDays: clamp(parseInt(c.stepDays, 10) || 0, 0, 7), proteinDays: isNaN(parseInt(c.proteinDays, 10)) ? null : clamp(parseInt(c.proteinDays, 10), 0, 7), note: String(c.note || '').slice(0, 400) });
    return s;
  }
  function addCardio(state, min, today) { var m = num(min); if (!m || m < 5 || m > 300) return null; var s = clone(state); s.cardio.push({ date: today, min: Math.round(m) }); return s; }

  /* ── valg ved 3/6/9 mdr. ── */
  function decide(state, choice, today) {
    var info = blockInfo(state, today), d = info.due; if (!d) return null;
    var stay = choice === 'stay' && !d.forced, s = clone(state), p = s.program;
    if (stay) { p.cp = d.month; }
    else {
      s.blocks.push({ block: p.block, start: p.blockStart, end: today, sessions: sessionsInBlock(state), months: d.month, cycle: p.cycle });
      s.program = { block: info.nextBlock, blockStart: today, seq: 0, cp: 0, cycle: info.restart ? p.cycle + 1 : p.cycle };
    }
        return { state: s, stayed: stay };
  }

  var API = {
    CHECKPOINT_DAYS: CHECKPOINT_DAYS, ORDER: ORDER, EX: EX, BLOCKS: BLOCKS,
    isISO: isISO, toISO: toISO, addDays: addDays, diffDays: diffDays, weekStart: weekStart, num: num,
    emptyState: emptyState, normalize: normalize, ageOf: ageOf, blockInfo: blockInfo, sessionsInBlock: sessionsInBlock, sessionsThisWeek: sessionsThisWeek, cardioThisWeek: cardioThisWeek,
    gapDays: gapDays, comebackFactor: comebackFactor, history: history, targetFor: targetFor, buildSession: buildSession, restFor: restFor, prs: prs, saveSession: saveSession,
    addWeight: addWeight, trend: trend, nutrition: nutrition, stepGoal: stepGoal, adjustment: adjustment, applyAdjustment: applyAdjustment,
    weighDue: weighDue, checkinDue: checkinDue, addCheckin: addCheckin, addCardio: addCardio, decide: decide
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = API; else root.LarsCore = API;
})(typeof window !== 'undefined' ? window : this);
