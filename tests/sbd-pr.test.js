const fs=require('fs'),vm=require('vm'),assert=require('assert'),path=require('path');
// Kør: node tests/sbd-pr.test.js — tre synlige PR-typer: weight, setvol, total (også accessories)
const R=f=>path.join(__dirname,'..',f);
const h=fs.readFileSync(R('sbd/index.html'),'utf8');
const code=[...h.matchAll(/<script>([\s\S]*?)<\/script>/g)].map(m=>m[1]).join('\n');
const mem={};global.localStorage={getItem:k=>k in mem?mem[k]:null,setItem:(k,v)=>{mem[k]=String(v)},removeItem:k=>{delete mem[k]}};
const el=()=>new Proxy(function(){}, {get:(t,k)=>k==='style'||k==='classList'||k==='dataset'?el():(k==='length'?0:(k==='innerHTML'||k==='textContent'||k==='value'?'':el())),set:()=>true,apply:()=>el()});
global.document={getElementById:()=>el(),querySelectorAll:()=>[],querySelector:()=>el(),addEventListener(){},createElement:()=>el(),body:el()};
global.window=global;global.navigator={userAgent:'n'};global.fetch=async()=>({ok:false});
global.TP=require('../tp-core.js');global.TPSYNC=require('../tp-sync.js');
vm.runInThisContext(code,{filename:'sbd'});
let ok=0,bad=0;const T=(n,f)=>{try{f();ok++;console.log('  ok   '+n)}catch(e){bad++;console.log('  FEJL '+n+'\n       '+e.message)}};
const S=(kg,reps,done=true)=>({kg:String(kg),reps:String(reps),done});
function setup(logs,pr){ const as=aState(); as.logs=logs||{}; as.pr=pr||{}; return as; }
const vis=t=>t.filter(x=>x==='weight'||x==='setvol'||x==='total').sort().join(',');
T('første gang en øvelse logges er ingen PR (udgangspunkt)',()=>{
  const sets=[S(20,10)]; setup({day1:{exercises:[{name:'Incline DB',sets}]}});
  assert.equal(vis(checkPRs('Incline DB',20,10,sets)),'');
  sets.push(S(20,10)); assert.equal(vis(checkPRs('Incline DB',20,10,sets)),'','andet sæt i første pas er stadig udgangspunkt');
});
T('næste pas: tungere vægt = weight, højere sætvolumen, og total',()=>{
  const s1=[S(24,10),S(24,10)]; const as=setup({day1:{exercises:[{name:'Incline DB',sets:s1}]}});
  checkPRs('Incline DB',24,10,[s1[0]]); checkPRs('Incline DB',24,10,s1);
  const s2=[S(26,10)]; as.logs.day2={exercises:[{name:'Incline DB',sets:s2}]};
  assert.equal(vis(checkPRs('Incline DB',26,10,s2)),'setvol,weight','260 > 240 og 26 > 24, men total 260 < 480');
  s2.push(S(26,10)); assert.equal(vis(checkPRs('Incline DB',26,10,s2)),'total','520 total slår 480');
});
T('total slås, når pas-summen overstiger tidligere bedste',()=>{
  const a=[S(20,10),S(20,10)]; const as=setup({day1:{exercises:[{name:'Row',sets:a}]}}); checkPRs('Row',20,10,[a[0]]); checkPRs('Row',20,10,a);
  const b=[S(20,10),S(20,10),S(20,10)]; as.logs.day2={exercises:[{name:'Row',sets:b}]};
  b[1].done=false; b[2].done=false; checkPRs('Row',20,10,b);
  b[1].done=true; assert.equal(vis(checkPRs('Row',20,10,b)),'','400 = 400 er ikke en PR');
  b[2].done=true; assert.equal(vis(checkPRs('Row',20,10,b)),'total','600 > 400, men hverken vægt eller sætvolumen');
});
T('lavere vægt med flere reps giver sætvolumen uden weight',()=>{
  const a=[S(100,5)]; const as=setup({day1:{exercises:[{name:'Press',sets:a}]}}); checkPRs('Press',100,5,a);
  const b=[S(80,10)]; as.logs.day2={exercises:[{name:'Press',sets:b}]};
  assert.equal(vis(checkPRs('Press',80,10,b)),'setvol,total','800 volumen og total, men ikke tungere vægt');
});
T('gammel PR-lager uden nye felter backfylles fra repPR og udløser ikke falsk PR',()=>{
  const pr={Bench:{e1rm:0,repPR:{'100':5},volPR:500,setPR:{}}}; const b=[S(90,5)]; setup({day9:{exercises:[{name:'Bench',sets:b}]}},pr);
  assert.equal(vis(checkPRs('Bench',90,5,b)),'');
  const c=[S(105,5)]; aState().logs.day10={exercises:[{name:'Bench',sets:c}]}; assert.equal(vis(checkPRs('Bench',105,5,c)),'setvol,weight,total'.split(',').sort().join(','));
});
T('samme vægt to gange i ét pas giver kun én weight-PR',()=>{
  const a=[S(20,10)]; const as=setup({day1:{exercises:[{name:'Curl',sets:a}]}}); checkPRs('Curl',20,10,a);
  const b=[S(22,8),S(22,8)]; as.logs.day2={exercises:[{name:'Curl',sets:b}]};
  const first=checkPRs('Curl',22,8,[b[0]]); const second=checkPRs('Curl',22,8,b);
  assert(first.includes('weight')); assert(!second.includes('weight'));
});
T('1RM-PR returneres stadig internt til automatisk 1RM-opdatering, men vises ikke som badge',()=>{
  const a=[S(100,5)]; const as=setup({day1:{exercises:[{name:'Squat',sets:a}]}}); checkPRs('Squat',100,5,a);
  const b=[S(110,5)]; as.logs.day2={exercises:[{name:'Squat',sets:b}]};
  const t=checkPRs('Squat',110,5,b); assert(t.includes('1rm'));
  assert(!prBadgeHtml(['1rm']).includes('1RM')); assert(prBadgeHtml(['weight','setvol','total']).match(/pr-badge/g).length===3);
  assert.equal(prLabel(t),'Vægt, Volumen, Total');
});
console.log(bad?`\n${bad} FEJL`:`\nAlle ${ok} tests bestået`);process.exit(bad?1:0);
