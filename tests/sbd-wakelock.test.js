const fs=require('fs'),vm=require('vm'),assert=require('assert'),path=require('path');
// Skærmen holdes tændt mens pausetimeren kører og slippes ved Spring over / når tiden er gået. Syntetisk.
const h=fs.readFileSync(path.join(__dirname,'..','sbd/index.html'),'utf8');
const code=[...h.matchAll(/<script>([\s\S]*?)<\/script>/g)].map(m=>m[1]).join('\n');
const mem={};global.localStorage={getItem:k=>k in mem?mem[k]:null,setItem:(k,v)=>{mem[k]=String(v)},removeItem:k=>{delete mem[k]}};
const el=()=>new Proxy(function(){}, {get:(t,k)=>k==='style'||k==='classList'||k==='dataset'?el():(k==='length'?0:(k==='innerHTML'||k==='textContent'||k==='value'?'':el())),set:()=>true,apply:()=>el()});
const docH={};global.document={hidden:false,getElementById:()=>el(),querySelectorAll:()=>[],querySelector:()=>el(),addEventListener:(t,f)=>{(docH[t]=docH[t]||[]).push(f)},createElement:()=>el(),body:el()};
let req=0,rel=0,fail=false;global.window=global;Object.defineProperty(global,'navigator',{configurable:true,writable:true,value:{userAgent:'n',wakeLock:{request:async()=>{req++;if(fail)throw new Error('NotAllowedError');const l={addEventListener(){},release(){rel++}};return l}}}});
global.fetch=async()=>({ok:false});global.TP=require('../tp-core.js');global.TPSYNC=require('../tp-sync.js');
vm.runInThisContext(code,{filename:'sbd'});
let ok=0,bad=0;const T=async(n,f)=>{try{await f();ok++;console.log('  ok   '+n)}catch(e){bad++;console.log('  FEJL '+n+'\n       '+e.message)}};
const tick=()=>new Promise(r=>setTimeout(r,5));
(async()=>{
  await T('startTimer tager skærmlås én gang (også ved ny timer), skipTimer slipper den',async()=>{
    startTimer(60,'Squat',null);await tick();startTimer(60,'Squat',null);await tick();assert.strictEqual(req,1,'kun én låseanmodning');
    skipTimer();assert.strictEqual(rel,1,'slippes ved Spring over');
  });
  await T('når fanen vises igen og timeren kører, tages låsen igen; ikke hvis timeren er slut',async()=>{
    skipTimer();await tick();req=0;startTimer(60,'Squat',null);await tick();assert.strictEqual(req,1);
    // browseren slipper låsen af sig selv når fanen skjules → ny anmodning ved visning
    // (simuleret: sentinel nulstilles via release-event i rigtig browser; her kalder vi releaseScreen)
    releaseScreen();(docH.visibilitychange||[]).forEach(f=>f());await tick();assert.strictEqual(req,2);
    skipTimer();releaseScreen();(docH.visibilitychange||[]).forEach(f=>f());await tick();assert.strictEqual(req,2,'ingen aktiv timer → ingen ny lås');
  });
  await T('afvist/ikke-understøttet wakeLock ødelægger ikke timeren',async()=>{
    fail=true;startTimer(30,'Bench',null);await tick();assert(timerEndAt>Date.now(),'timeren kører stadig');skipTimer();
    const w=navigator.wakeLock;delete navigator.wakeLock;startTimer(30,'Bench',null);await tick();assert(timerEndAt>Date.now());skipTimer();navigator.wakeLock=w;fail=false;
  });
  await T('timeren slipper låsen når nedtællingen når 0',async()=>{
    skipTimer();await tick();rel=0;startTimer(1,'Bench',null);await tick();timerEndAt=Date.now()-10;tickTimer();assert.strictEqual(rel,1);
  });
  console.log(bad?`\n${bad} FEJL`:`\nAlle ${ok} tests bestået`);process.exit(bad?1:0);
})();
