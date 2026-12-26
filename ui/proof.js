'use strict';
/* Proofread, the same in Replies and Drafts. The corrected text is in the field at once and can be used at once. Under the field lies a copy of the same text that shows only the marks, so writing stays the browser's own and Copy never carries a mark. Each fix keeps what was there before; one press puts it back. */
const Proof=(()=>{
 const seen=new Map(),clean=new Map(),cache=new Map(),undone=new Map();let run=null,card=null,ghost=null,t1=0,t2=0,finger=false,mutating=false;
 const KIND={spelling:'Spelling',grammar:'Grammar',punctuation:'Punctuation',word_choice:'Word choice'};
 const kindLabel=k=>KIND[k]||k;
 const nextAt=prev=>{const now=Date.now(),p=prev?Date.parse(prev):NaN;return new Date(Number.isFinite(p)&&p>=now?p+1:now).toISOString()};
 const here=()=>{if(S.view==='replies'&&!S.fin&&$('.talk')&&sel()){const t=sel();return{k:'targets/'+S.sel,doc:t,plat:t.plat,el:$('#reply'),box:$('.talk .sheet'),open:st(t)==='todo'&&!R.lost&&(!R.view||R.view==='cmp'),cmp:R.view==='cmp'}}
  if(S.view==='drafts'&&$('.write')){const d=draft();return{k:'drafts/'+(D.id||''),doc:d,plat:d?.plat||D.plat,el:$('#post'),box:$('.write .sheet'),open:!D.run&&!D.view&&!(d?.was&&!D.hold)}}return null};
 const text=(k,d=local(k))=>!d?'':k[0]==='t'?words(d):d.text||'';
 const fixes=(k,d=local(k))=>{const s=text(k,d);return(d?.proof?.fixes||[]).filter(f=>s.startsWith(f.now,f.at))};
 const on=()=>{const h=here();return!!h&&h.open&&!h.cmp&&fixes(h.k).length>0};
 /* where a change happened, seen from both ends */
 const span=(a,b)=>{let p=0,s=0;const n=Math.min(a.length,b.length);while(p<n&&a[p]===b[p])p++;while(s<n-p&&a[a.length-1-s]===b[b.length-1-s])s++;return{p,s,d:b.length-a.length}},L=/[\p{L}\p{N}]/u;
 /* a range of the old text in the new one, or -1 where somebody wrote into it */
 function shift(m,a,b,at,len){const end=at+len,e=a.length-m.s;if(end<=m.p)return end===m.p&&L.test(b[m.p]||'')&&L.test(a[end-1]||'')&&m.p<b.length-m.s?-1:at;if(at>=e)return at===e&&L.test(b[b.length-m.s-1]||'')&&L.test(a[at]||'')&&m.p<b.length-m.s?-1:at+m.d;return-1}
 /* typing sends the full remaining proof object with the PREVIOUS proof.at and no proof_base; null when nothing remains */
 const typed=(d,a,b)=>{const pr=d?.proof;if(!pr)return{};const m=span(a,b),fs=(pr.fixes||[]).flatMap(x=>{const at=shift(m,a,b,x.at,x.now.length);return at<0?[]:[{...x,at}]}).slice(0,200),kp=(pr.kept||[]).slice(-200);return fs.length||kp.length?{proof:{fixes:fs,kept:kp,at:pr.at}}:{proof:null}};
 /* ---------- from two texts to a list of fixes. Every fix covers whole words, so a comma or a deleted word is as easy to reach as any other. */
 const bits=l=>[...l.matchAll(/\S+/g)].map(m=>({w:m[0],a:m.index,b:m.index+m[0].length}));
 const SAFE=/https?:|www\.|[@#]\w|\p{Extended_Pictographic}/u;
 const SAFE_TOK=/\S*(?:https?:|www\.|[@#]\w|\p{Extended_Pictographic})\S*/gu;
 const guess=(a,b)=>a.replace(/[^\p{L}\p{N}]/gu,'')===b.replace(/[^\p{L}\p{N}]/gu,'')?'punctuation':a.split(/\s+/).length===1&&b.split(/\s+/).length===1?'spelling':'grammar';
 const normKind=(k,a,b)=>{const x=String(k||'').trim().toLowerCase().replace(/\s+/g,'_');return KIND[x]?x:guess(a,b)};
 const nameTokens=doc=>{const s=new Set();if(doc?.name)for(const w of doc.name.split(/[\s,./-]+/))if(w.length>=2)s.add(w.toLowerCase());if(doc?.handle&&doc.handle.length>=2)s.add(doc.handle.replace(/^@/,'').toLowerCase());return s};
 function find(src,out,notes,kept=[],names=new Set()){const A=src.split('\n'),B=out.split('\n'),res=[],loose=/(^|[.!?]\s+|\n)\p{Ll}/u.test(src);let base=0;
  A.forEach((l,n)=>{const r=B[n]??l;if(l!==r){const x=bits(l),y=bits(r),N=x.length,M=y.length,d=Array.from({length:N+1},()=>new Uint16Array(M+1));for(let i=N-1;i>=0;i--)for(let j=M-1;j>=0;j--)d[i][j]=x[i].w===y[j].w?d[i+1][j+1]+1:Math.max(d[i+1][j],d[i][j+1]);
   const add=(i,i2,j,j2)=>{if(i===i2||j===j2){if(i>0&&j>0){i--;j--}else if(i2<N&&j2<M){i2++;j2++}else return}
    if(i2-i>1&&i2-i===j2-j){for(let q=0;q<i2-i;q++)if(x[i+q].w!==y[j+q].w)add(i+q,i+q+1,j+q,j+q+1);return}
    const was=l.slice(x[i].a,x[i2-1].b);let now=r.slice(y[j].a,y[j2-1].b);const c=now[0];if(loose&&was[0]!==c&&was[0]===c.toLowerCase())now=was[0]+now.slice(1);
    if(was===now||was.length>2000||now.length>2000||loose&&was.toLowerCase()===now.toLowerCase()||i2-i>6||kept.some(z=>z[0]===was&&z[1]===now))return;
    /* refuse changed links, handles, hashtags, emoji, or author names */
    if(SAFE.test(was)&&(was.match(SAFE_TOK)||[]).some(z=>!now.includes(z.replace(/[.,;:!?]+$/,''))))return;
    if(SAFE.test(now)&&(now.match(SAFE_TOK)||[]).some(z=>!was.includes(z.replace(/[.,;:!?]+$/,''))))return;
    if(names.size){const wLow=was.toLowerCase(),nLow=now.toLowerCase();for(const nm of names)if(wLow.includes(nm)&&!nLow.includes(nm))return}
    const core=s=>s.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu,''),q=notes.find(z=>z[0]===was&&z[1]===now)||notes.find(z=>core(z[0])===core(was)&&core(z[1])===core(now)&&core(z[0]));
    res.push({s:base+x[i].a,was,now,kind:normKind(q?.[2],was,now),why:String(q?.[3]||'').slice(0,2000)})};
   let i=0,j=0;while(i<N||j<M){if(i<N&&j<M&&x[i].w===y[j].w){i++;j++;continue}const i0=i,j0=j;while((i<N||j<M)&&!(i<N&&j<M&&x[i].w===y[j].w)){if(i<N&&(j>=M||d[i+1][j]>=d[i][j+1]))i++;else j++}add(i0,i,j0,j)}}
   base+=l.length+1});return res.sort((a,b)=>a.s-b.s).filter((f,i,a)=>!i||f.s>=a[i-1].s+a[i-1].was.length).slice(0,200)}
 /* the text changes under somebody's hands: the caret, the place and what they wrote stay */
 function put(k,s,list,kept,proofBase,map=p=>p){const d=local(k);if(!d)return;const h=here(),mine=h?.k===k;
  const proofObj={fixes:list.slice(0,200),kept:(kept||[]).slice(-200).map(z=>[String(z[0]).slice(0,2000),String(z[1]).slice(0,2000)]),at:nextAt(d.proof?.at)};
  const patch=k[0]==='t'?{reply:s===d.draft?null:s,proof:proofObj}:{text:s,proof:proofObj,updated:now()};
  saveProof(k,patch,proofBase);
  if(mine){const e=h.el,f=document.activeElement===e,y=e.scrollTop,a=map(e.selectionStart),b=map(e.selectionEnd),dir=e.selectionDirection;if(e.value!==s){e.value=s;if(f)e.setSelectionRange(a,b,dir);e.scrollTop=y}if(k[0]==='t'){R.seen=s;scale(true);grow(e);prime();remark(S.sel);whose()}else{const r=$('#dl .r[aria-current] span');if(r)r.textContent=headOf(draft());sync();dgrow()}edge(e)}}
 async function land(k,src,res){let d=local(k);if(!d||(k[0]==='t'?st(d)!=='todo':d.status==='posted'))return 0;
  /* if the user typed while Proofread was running, flush their typing first so proof_base matches the server */
  if(pend.has(k)||busy.has(k)){if(!await flushNow(k))return-1;d=local(k);if(!d||(k[0]==='t'?st(d)!=='todo':d.status==='posted'))return 0}
  const cur=text(k),old=fixes(k),kept=(d.proof?.kept||[]).slice(-200),m=span(src,cur);
  const news=find(src,res.text,res.notes,kept,nameTokens(d)).flatMap(f=>{const s=cur===src?f.s:shift(m,src,cur,f.s,f.was.length);return s<0||!cur.startsWith(f.was,s)?[]:[{...f,s}]});
  const list=[];let o='',p=0;for(const f of news){o+=cur.slice(p,f.s);const x=old.find(x=>x.at===f.s&&x.now===f.was);list.push({at:o.length,was:x?x.was:f.was,now:f.now,kind:f.kind,why:f.why});o+=f.now;p=f.s+f.was.length}o+=cur.slice(p);
  const map=q=>{let e=0;for(const f of news){if(f.s+f.was.length<=q)e+=f.now.length-f.was.length;else if(f.s<q){q=f.s;e+=f.now.length;break}}return q+e};
  for(const x of old)if(!news.some(f=>f.s<x.at+x.now.length&&x.at<f.s+f.was.length))list.push({...x,at:map(x.at)});list.sort((a,b)=>a.at-b.at);
  if(news.length){put(k,o,list,kept,cur,map)}
  if(cur===src||news.length)seen.set(k,cur===src?o:'');if(cur===src&&!news.length)clean.set(k,o);return news.length}
 const say=s=>{const e=$('#pfs');if(!e)return;e.textContent='';setTimeout(()=>e.textContent=s,30)},many=n=>n+(n===1?' fix':' fixes');
 async function go(){const h=here();if(!h||!h.open||h.cmp&&!fixes(h.k).length&&!text(h.k).trim()||run?.k===h.k)return;const k=h.k,src0=text(k);if(!src0.trim())return;/* this very text was checked already */if(clean.get(k)===src0||fixes(k).length&&seen.get(k)===src0)return review();hide();if(k[0]==='t'&&!wide())tuck(false);if(h.cmp){R.view=null;paint()}
  if(!AI.on)return Key.open();stop();
  /* flush pending typing for this document before starting Proofread */
  const c=new AbortController(),r=run={k,c};gel?.hot(1);draw();say('Proofreading');
  if(!await flushNow(k)){if(run===r){run=null;gel?.hot(0);if(here()?.k===k)draw()}return}
  if(c.signal.aborted)return;
  const src=text(k);if(!src.trim()){if(run===r){run=null;gel?.hot(0);if(here()?.k===k)draw()}return}
  try{undone.delete(k);const res=cache.get(src)||await AI.proof(src,h.plat,c.signal);if(c.signal.aborted)return;cache.set(src,res);run=null;const n=await land(k,src,res);if(n<0){if(here()?.k===k)draw();return}const near=here()?.k===k;if(near){draw(true);if(n)gel?.pulse();say(n?many(n)+' made. Press the count to go through them.':'Nothing to fix')}}
  catch(e){if(run===r)run=null;const x=e?.code;if(x==='cancelled'||x==='sign_in'||c.signal.aborted)return;if(here()?.k!==k)return;draw();
   if(x==='bad_key')return Key.open('key');if(x==='no_credit')return Key.open('credit');if(x==='no_key')return Key.open('');
   const p=AI.PROV[AI.on?.provider]?.name||'The AI',m={unreachable:navigator.onLine?p+' cannot be reached. Your text is unchanged.':'You are offline. Your text is unchanged.',rate_limited:'Too many requests at '+p+'. Wait a minute.'}[x]||'No useful answer came back. Your text is unchanged.';toast(m,false,['Try again',go]);say(m)}
  finally{if(run===r)run=null;gel?.hot(0);if(here()?.k===k)draw(false)}}
 function stop(){const r=run;if(!r)return;run=null;r.c.abort();gel?.hot(0)}
 /* one word goes back; it stays reachable until the card closes, in case that was a slip */
 async function back(i){if(mutating)return false;const h=here(),k=h?.k;if(!h||!k)return false;mutating=true;
  try{if(!await flushNow(k))return false;const curH=here();if(!curH||curH.k!==k)return false;
   const l=fixes(k),f=l?.[i];if(!f)return false;
   const s=text(k),e=f.was.length-f.now.length,o=s.slice(0,f.at)+f.was+s.slice(f.at+f.now.length);
   const kept=[...(curH.doc.proof?.kept||[]),[f.was,f.now]].slice(-200);
   ghost={k,f};put(k,o,l.flatMap((x,j)=>j===i?[]:[j>i?{...x,at:x.at+e}:x]),kept,s,q=>q>=f.at+f.now.length?q+e:q>f.at?f.at+f.was.length:q);
   seen.set(k,o);draw();say('Put back: '+f.was);return true}
  finally{mutating=false}}
 async function again(){if(mutating)return;const g=ghost;if(!g)return;mutating=true;
  try{if(!await flushNow(g.k))return;const s=text(g.k),{f}=g;ghost=null;if(!s.startsWith(f.was,f.at))return hide();
   const e=f.now.length-f.was.length,o=s.slice(0,f.at)+f.now+s.slice(f.at+f.was.length);
   const kept=(local(g.k).proof?.kept||[]).filter(z=>!(z[0]===f.was&&z[1]===f.now));
   put(g.k,o,[...fixes(g.k).map(x=>x.at>f.at?{...x,at:x.at+e}:x),f].sort((a,b)=>a.at-b.at),kept,s,q=>q>f.at+f.was.length?q+e:q);
   seen.set(g.k,o);hide();draw()}
  finally{mutating=false}}
 async function all(){if(mutating)return;const h=here(),k=h?.k;if(!h||!k)return;mutating=true;
  try{if(!await flushNow(k))return;const curH=here();if(!curH||curH.k!==k)return;
   const l=fixes(k),s=text(k),o=unfix(s,l);if(!l.length)return;hide();
   const prevSeen=seen.get(k),kept=(curH.doc.proof?.kept||[]).slice(-200);
   put(k,o,[],kept,s,q=>{let e=0;for(const f of l)if(f.at+f.now.length<=q)e+=f.was.length-f.now.length;return Math.max(0,q+e)});
   seen.delete(k);clean.delete(k);undone.set(k,{s:o,t:s,l,was:prevSeen});draw();say('Fixes undone')}
  finally{mutating=false}}
 /* the same fixes again, from memory: no new check */
 async function redo(){if(mutating)return;const h=here(),k=h?.k,u=h&&undone.get(k);if(!h||!k||!u)return;mutating=true;
  try{if(!await flushNow(k))return;const curH=here();if(!curH||curH.k!==k)return;
   const cur=text(k);if(u.s!==cur)return;undone.delete(k);
   const kept=(curH.doc.proof?.kept||[]).slice(-200);
   put(k,u.t,u.l,kept,cur,q=>{let e=0;for(const f of u.l)if(f.at-e+f.was.length<=q)e+=f.now.length-f.was.length;return Math.min(u.t.length,q+e)});
   u.was==null?seen.delete(k):seen.set(k,u.was);draw(true);say(many(u.l.length)+' put back')}
  finally{mutating=false}}
 async function conflict(path,typedMore){seen.delete(path);clean.delete(path);undone.delete(path);cache.clear();hide();
  try{await window.engager?.syncFull?.()}catch{}
  if(!typedMore&&here()?.k===path){toast('This text changed. You can run Proofread again.',false);draw()}}
 /* ---------- what is on the screen */
 let was='';
 function draw(fresh){const h=here(),e=$('#pf'),m=$('#mir');if(!e||!m)return;const s=h?text(h.k):'',l=h?fixes(h.k):[],n=l.length;if(n&&!seen.has(h.k))seen.set(h.k,s);const show=on(),busy=run&&run.k===h?.k,own=h&&(h.k[0]==='t'?edited(h.doc):true)&&seen.get(h.k)!==s;
  const again=!!(n&&own&&!busy&&h.open),u=h&&undone.get(h.k),btn='<button class="pfb" data-a="pfrun" aria-keyshortcuts="P Alt+P">Proofread<kbd class="k1">P</kbd><kbd class="k2">'+(/Mac|iP/.test(navigator.platform)?'⌥ P':'Alt P')+'</kbd></button>';
  const x=!h||!h.open||!s.trim()?'':busy?'<span class="now">Proofreading</span><button class="pft" data-a="pfstop">Stop</button>':n?'<button id="pfn" data-a="pfgo" aria-label="'+many(n)+'. Go through '+(n===1?'it':'them')+'">'+many(n)+'</button><button class="pft" data-a="pfall">Undo'+(n>1?' all':'')+'</button>':u&&u.s===s?'<span class="now">Fixes undone</span><button class="pft" data-a="pfredo">Put back</button>':clean.get(h.k)===s?'<span class="fine"><svg width="14" height="14" viewBox="0 0 15 15" aria-hidden="true"><path d="M2 8l4 4 7-9" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg>Nothing to fix</span>':btn;
  if(e.dataset.h!==x){const f=e===document.activeElement||e.contains(document.activeElement),soft=e.dataset.h,self=e===document.activeElement;e.dataset.h=x;e.innerHTML=x;if(f&&!self){e.tabIndex=-1;($('button',e)||e).focus({preventScroll:true})}if(soft!=null&&soft!==x&&was===h?.k)move(e,[{opacity:.3},{opacity:1}],180)}was=h?.k;
  h?.box.classList.toggle('proofing',!!busy);const a=$('#pfa');if(a&&a.hidden===again){const had=a===document.activeElement;a.hidden=!again;if(again)move(a,[{opacity:0},{opacity:1}],180);else if(had)$('#pf button')?.focus({preventScroll:true})}squeeze();
  /* the marks */
  const g=ghost&&ghost.k===h?.k?ghost.f:null,z=show||g&&h.open?[...(show?l.map((f,i)=>({a:f.at,b:f.at+f.now.length,i,f})):[]),...(g?[{a:g.at,b:g.at+g.was.length,i:-1,f:g}]:[])].sort((a,b)=>a.a-b.a):[];let o='',p=0;
  for(const q of z){o+=esc(s.slice(p,q.a))+'<span class="fx'+(q.i<0?' gone':'')+'" data-n="'+q.i+'"'+(q.i<0?'':' role="button" tabindex="-1" aria-label="'+esc((n>1?q.i+1+' of '+n+'. ':'')+q.f.now+', was '+q.f.was+'. '+kindLabel(q.f.kind)+'. '+(q.f.why?q.f.why+'. ':'')+'Press Enter to undo'+(n>1?', arrows for the others.':'.'))+'"')+'>'+esc(s.slice(q.a,q.b))+'</span>';p=q.b}
  const had=m.contains(document.activeElement)?document.activeElement.dataset.n:null;m.innerHTML=z.length?'<div dir="auto">'+o+esc(s.slice(p))+'\u200b</div>':'';if(z.length)place(h);if(had!=null&&z.length){const a=$$('.fx[tabindex]',m);if(a.length)focus(a[Math.min(Math.max(0,+had),a.length-1)])}
  if(fresh&&show&&!calm.matches)$$('.fx',m).forEach((q,i)=>q.animate([{backgroundSize:'0% 100%'},{backgroundSize:'100% 100%'}],{duration:340,delay:Math.min(i*55,600),easing:EASE.out,fill:'backwards'}))} 
 function place(h=here()){const m=$('#mir');if(!m||!h)return;m.firstElementChild&&(m.firstElementChild.style.width=h.el.clientWidth+'px');if(m.scrollTop!==h.el.scrollTop)m.scrollTop=h.el.scrollTop}
 /* ---------- the card at a word */
 const el=()=>{let c=$('#fix');if(!c){c=document.createElement('div');c.id='fix';c.hidden=true;c.setAttribute('role','group');c.setAttribute('aria-label','This fix');c.onmousedown=e=>e.preventDefault();body.append(c)}return c};
 const gone=()=>{clearTimeout(t1);clearTimeout(t2);t2=setTimeout(rest,50)},rest=()=>{const m=document.activeElement;m?.matches('.fx')?card!==+m.dataset.n&&open(+m.dataset.n,true):hide()};
 /* the letters that differ carry the weight */
 const pair=(a,b)=>{const m=span(a,b),q=s=>esc(s.slice(0,m.p))+(s.length-m.s>m.p?'<b>'+esc(s.slice(m.p,s.length-m.s))+'</b>':'')+esc(s.slice(s.length-m.s));return'<del>'+q(a)+'</del><svg width="16" height="10" viewBox="0 0 16 10" aria-hidden="true"><path d="M1 5h13M10 1l4 4-4 4" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg><ins>'+q(b)+'</ins>'};
 /* the nearest place where the card covers no marked word */
 function spot(m,c){const rs=[...m.getClientRects()],a=rs[0],z=rs[rs.length-1],w=c.offsetWidth,t=c.offsetHeight,b=here().el.getBoundingClientRect(),marks=$$('#mir .fx').flatMap(x=>[...x.getClientRects()]).filter(r=>r.bottom>b.top&&r.top<b.bottom),keep=$$('.sheet .gel,.sheet .strip,.sheet .foot').map(e=>e.getBoundingClientRect()),head=$('#whose,.wtop').getBoundingClientRect();let best=null;
  const hits=(x,y,r,p=0)=>x<r.right+p&&x+w>r.left-p&&y<r.bottom+p&&y+t>r.top-p;
  /* below the word and inside the sheet; only where that would cover another mark, anywhere in the window. Never over its own word. */
  const S=$('.talk .sheet,.write .sheet').getBoundingClientRect(),look=(L,T,Q,B)=>{let best=null;if(Q-L<w)return best;for(const up of[0,1]){const q=up?a:z,x0=q.left-14,xs=[x0,(q.left+q.right-w)/2,q.right-w+14];for(let x=q.right-w-w*.2;x<q.left+w*.2;x+=16)if(x+w>q.left+16&&x<q.right-16)xs.push(x);
   for(let g=6;g<300;g+=6){const y=up?a.top-t-g:z.bottom+g;if(y<T||y+t>B)break;for(let x of xs){x=Math.max(L,Math.min(x,Q-w));const n=marks.filter(r=>hits(x,y,r,2)).length,s=n*1e4+g*2+Math.abs(x-x0)*.06+(up?30:0)+(keep.some(r=>hits(x,y,r))?70:0)+(hits(x,y,head)?250:0);if(!best||s<best.s)best={s,n,x,y,up}}}}return best};
  const inn=look(Math.max(10,S.left+8),Math.max(8,S.top+8),Math.min(innerWidth-10,S.right-8),Math.min(innerHeight-8,S.bottom-8));if(inn&&!inn.n)return inn;const out=look(10,8,innerWidth-10,innerHeight-8);
  return out&&(!inn||!out.n)?out:inn||{x:Math.max(10,Math.min(a.left-14,innerWidth-w-10)),y:z.bottom+6+t<innerHeight-8?z.bottom+6:Math.max(8,a.top-t-6),up:false}}
 const STEP2=(d,on,l)=>'<button class="fxs" data-a="'+d+'" tabindex="-1" aria-label="'+l+'"'+(on?'':' aria-disabled="true"')+'><svg width="9" height="14" viewBox="0 0 9 14" aria-hidden="true"><path d="'+(d==='pfprev'?'M7 1.5L1.5 7 7 12.5':'M2 1.5L7.5 7 2 12.5')+'" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg></button>';
 let at=0,steps=false;
 /* key: the fixes are being gone through one after another, by keyboard, finger or from the count */
 function open(n,key){clearTimeout(t1);clearTimeout(t2);const h=here(),l=h?fixes(h.k):[],f=n<0?ghost?.f:l[n],m=$('#mir .fx[data-n="'+n+'"]');if(!f||!m)return hide();if(card===n&&!el().hidden&&!key)return;const c=el(),fresh=c.hidden;card=n;if(n>=0)at=n;steps=!!key&&l.length+(n<0?1:0)>1;
  c.innerHTML='<div dir="auto" class="fxw">'+(n<0?'<span>'+esc(f.was)+'</span>':pair(f.was,f.now))+'</div><p>'+(n<0?'Kept as you wrote it':'<b>'+esc(kindLabel(f.kind))+'</b>'+(f.why?' '+esc(f.why):''))+'</p><button class="fxu" data-a="'+(n<0?'pfagain':'pfback')+'" tabindex="-1">'+(n<0?'Fix again':'Undo')+'</button>'+(steps?'<div class="fxn">'+STEP2('pfprev',at>0,'Previous fix')+'<span>'+(n<0?l.length+' left':n+1+' of '+l.length)+'</span>'+STEP2('pfnext',n<0?at<l.length:n<l.length-1,'Next fix')+'</div>':'');c.classList.toggle('steps',steps);c.hidden=false;$$('.fx.at').forEach(x=>x.classList.remove('at'));m.classList.add('at');
  c.style.left='0px';c.style.top='0px';const p=spot(m,c);c.style.left=Math.round(p.x)+'px';c.style.top=Math.round(p.y)+'px';if(fresh)move(c,[{opacity:0,transform:'translateY('+(p.up?4:-4)+'px)'},{opacity:1,transform:'none'}],110)}
 function hide(){clearTimeout(t1);clearTimeout(t2);const c=$('#fix');card=null;if(c)c.hidden=true;$$('.fx.at').forEach(x=>x.classList.remove('at'));if(ghost){ghost=null;draw()}}
 /* from the count: the first fix, with its card */
 function review(){const h=here();if(!h)return;if(h.cmp){R.view=null;paint()}const m=$('#mir .fx[tabindex]');if(m)focus(m)}
 /* a small word gets a wider reach; the nearest one wins */
 function hit(x,y,pad=4){const h=here();if(!h||!$('#mir')?.firstChild)return null;const b=h.el.getBoundingClientRect();if(x<b.left||x>b.right||y<b.top||y>b.bottom)return null;let o=null,d=1e9;for(const m of $$('#mir .fx'))for(const r of m.getClientRects()){const px=Math.max(pad,(30-r.width)/2),q=Math.max(0,r.left-px-x,x-r.right-px)+Math.max(0,r.top-1-y,y-r.bottom-1);if(q<=0){const e=Math.abs(x-(r.left+r.right)/2)+Math.abs(y-(r.top+r.bottom)/2);if(e<d){d=e;o=+m.dataset.n}}}return o}
 /* the card goes as soon as the pointer is on neither the word nor the card. On the straight way from the word to its card it waits, longer where the way is longer. */
 let far=1e9;document.addEventListener('pointermove',e=>{if(e.pointerType==='touch'||e.buttons)return;const c=$('#fix'),on=card!=null&&c&&!c.hidden;if(on&&e.target.closest?.('#fix')){clearTimeout(t1);clearTimeout(t2);far=0;return}
  const i=/^(reply|post)$/.test(e.target.id)?hit(e.clientX,e.clientY):null;if(i!=null&&i===card){clearTimeout(t1);clearTimeout(t2);far=1e9;return}
  if(on){const r=c.getBoundingClientRect(),m=$('#mir .fx.at')?.getBoundingClientRect(),d=Math.hypot(Math.max(r.left-e.clientX,0,e.clientX-r.right),Math.max(r.top-e.clientY,0,e.clientY-r.bottom)),way=m&&d<far-.5&&e.clientX>Math.min(r.left,m.left)-12&&e.clientX<Math.max(r.right,m.right)+12&&e.clientY>Math.min(r.top,m.top)-4&&e.clientY<Math.max(r.bottom,m.bottom)+4;far=d;clearTimeout(t1);if(way){clearTimeout(t2);t2=setTimeout(()=>i!=null?open(i):rest(),160+Math.min(340,d*3));return}if(i!=null){far=1e9;return open(i)}return gone()}
  clearTimeout(t1);far=1e9;if(i!=null)t1=setTimeout(()=>open(i),70)});
 document.documentElement.addEventListener('pointerleave',e=>e.pointerType!=='touch'&&card!=null&&rest());
 document.addEventListener('pointerdown',e=>{finger=e.pointerType==='touch';if(!e.target.closest?.('#fix')&&!/^(reply|post)$/.test(e.target.id))hide()},true);
 /* a finger on a mark opens the card and not the keyboard */
 document.addEventListener('mousedown',e=>{if(!/^(reply|post)$/.test(e.target.id))return;const i=hit(e.clientX,e.clientY,finger?10:4);if(i==null)return hide();if(finger)e.preventDefault();const m=()=>$('#mir .fx[data-n="'+i+'"]');setTimeout(()=>finger?i<0?open(i,true):m()&&(document.activeElement===m()?open(i,true):focus(m())):open(i),finger?30:0)});
 const focus=m=>m.focus({preventScroll:true});
 document.addEventListener('focusin',e=>{if(!e.target.matches?.('.fx'))return;const h=here(),m=e.target,b=h.el;if(m.offsetTop<b.scrollTop+20||m.offsetTop+m.offsetHeight>b.scrollTop+b.clientHeight-30)b.scrollTop=m.offsetTop-b.clientHeight/2;place(h);card=null;open(+m.dataset.n,true)});
 document.addEventListener('focusout',e=>{if(e.target.matches?.('.fx'))setTimeout(()=>{if(!document.activeElement?.matches('.fx')&&card!=null&&!$('#fix').matches(':hover'))hide()},0)});
 document.addEventListener('keydown',e=>{const h=here(),k=e.key;if(!h)return;const m=e.target;
  if(e.altKey&&!e.ctrlKey&&!e.metaKey&&e.code==='KeyP'&&(m===h.el||m===document.body)){e.preventDefault();e.stopPropagation();return e.repeat?0:key()}
  /* from a word Tab goes back to the count, or on to what stands after it */
  if(k==='Tab'&&!e.altKey&&!e.ctrlKey){if(m.matches?.('.fx')){e.preventDefault();const n=$('#pfn');return(e.shiftKey?n:n?.nextElementSibling||$('#ask:not([hidden]),#tools button')||$('.sheet .gel a')||n)?.focus()}}
  if(m.matches?.('.fx')){const a=$$('#mir .fx[tabindex]'),i=a.indexOf(m),d={ArrowRight:1,ArrowDown:1,ArrowLeft:-1,ArrowUp:-1}[k];if(d){e.preventDefault();e.stopPropagation();return a[i+d]&&focus(a[i+d])}if(k==='Enter'||k===' '||k==='Backspace'||k==='Delete'){e.preventDefault();e.stopPropagation();if(e.repeat)return;back(+m.dataset.n).then(ok=>{if(!ok)return;hide();if(!$('#mir .fx[tabindex]'))($('#pf button')||h.el).focus({preventScroll:true})});return}if(k==='Escape'){e.preventDefault();e.stopPropagation();hide();return $('#pfn')?.focus()}if(k.length===1&&!e.ctrlKey&&!e.metaKey){e.preventDefault();e.stopPropagation()}return}
  if(k==='Escape'&&card!=null){e.stopPropagation();e.preventDefault();return hide()}
  if(k==='Escape'&&run?.k===h.k){e.stopPropagation();e.preventDefault();stop();return draw()}
  /* right after Proofread, the browser's Undo has nothing to take back: it takes back the fixes */
  if((e.ctrlKey||e.metaKey)&&!e.shiftKey&&k.toLowerCase()==='z'&&(m===h.el||!undo&&!/^(TEXTAREA|INPUT)$/.test(m.tagName))&&fixes(h.k).length&&seen.get(h.k)===h.el.value){e.preventDefault();e.stopPropagation();return all()}},true);
 document.addEventListener('scroll',e=>{if(/^(reply|post)$/.test(e.target.id)){place();if(card!=null&&!document.activeElement?.matches('.fx'))hide()}},true);addEventListener('resize',()=>{hide();place();squeeze()});
 /* the shortcut: the count is the next stop for Tab, also when nothing had the focus */
 function key(){const h=here();if(!h?.open)return;const e=$('#pf');if(document.activeElement!==h.el&&!e.contains(document.activeElement)){e.tabIndex=-1;e.focus({preventScroll:true})}go()}
 /* the second half of a double click is not meant for what has appeared there */
 const once=f=>(b,e)=>e?.detail>1?0:f(b,e);
 Object.assign(act,{pfrun:once(go),pfstop(){stop();draw();here()?.el&&$('#pf button')?.focus({preventScroll:true})},pfall:once(all),pfredo:once(redo),pfgo:once(review),async pfback(){const n=card,s=steps;if(n==null)return;if(await back(n)){card=null;open(-1,s)}},pfagain:again,pfprev(b){if(!b.getAttribute('aria-disabled'))step(-1)},pfnext(b){if(!b.getAttribute('aria-disabled'))step(1)}});
 function step(d){const i=card<0?d<0?at-1:at:card+d;ghost=null;draw();const m=$('#mir .fx[data-n="'+i+'"]');if(m)document.activeElement===m?open(i,true):focus(m)}
 const accept=()=>{const h=here();if(!h)return;hide();if(run?.k===h.k)stop();draw()};
 const reset=()=>{stop();hide();seen.clear();clean.clear();undone.clear();cache.clear();was=''};
 return{draw,typed,go,hide,accept,conflict,reset,on,key,say,input(){hide();draw()}}})();

/* ---------- the key. It is asked for where Proofread was pressed, and the press is carried out once the key works.
   Real keys are never stored in browser storage, module state, the URL, logs, error messages, or DOM after any answer. */
const Key=(()=>{
 const K={p:'anthropic',msg:'',bad:false,busy:null,why:'',host:null,swap:false,askDrop:false},name=()=>AI.PROV[K.p].name,out=(u,l)=>'<a class="t" href="'+u+'" target="_blank" rel="noopener">'+l+'</a>';
 const clearField=()=>{const i=$('#kin');if(i){i.value='';i.type='password'}const b=$('.kshow');if(b){b.setAttribute('aria-pressed','false');b.textContent='Show';b.setAttribute('aria-label','Show key')}};
 const line=()=>{if(K.msg)return'<span>'+K.msg+'</span>';const v=$('#kin')?.value.trim()||'';if(!v)return'Groq is fastest.';const d=AI.detect(v);if(!d)return'';return'<span>'+(d===K.p?'This is ':'This looks like ')+(d==='groq'?'a ':'an ')+AI.PROV[d].name+' key'+'</span>'};
 const form=(go,no)=>'<form data-f="key" novalidate><div class="kp">'+two('kprov','Whose key is it',Object.entries(AI.PROV).map(([k,v])=>[k,v.name]),K.p)+'<span id="kget">'+out(AI.PROV[K.p].get,'Get a key')+'</span></div><div class="kinw"><input id="kin" type="password" autocomplete="off" autocapitalize="off" spellcheck="false" data-1p-ignore data-lpignore="true" aria-label="Key" aria-describedby="kmsg" placeholder="Paste the key here"><button type="button" class="kshow" data-a="kshow" aria-pressed="false" aria-label="Show key">Show</button></div><p id="kmsg" role="status"></p><p class="kfine" id="kfine"></p><div class="kb"><button class="kgo" id="kgo">'+go+'</button>'+no+'</div></form>';
 function fill(){const e=$('#kmsg');if(!e)return;const has=!!($('#kin')?.value.trim());e.innerHTML=line();e.classList.toggle('bad',K.bad);$('#kget').innerHTML=out(AI.PROV[K.p].get,'Get a key');$('#kfine').textContent='It is stored encrypted. When you press Proofread, that text goes to '+name()+', and '+name()+' bills you for it.';press($('.kp .two'),K.p);slide();const b=$('#kgo');b.setAttribute('aria-disabled',!has||!!K.busy);b.textContent=K.busy?'Checking with '+name():K.host==='guide'?'Save key':'Save and proofread';$('.ks,.kg')?.classList.toggle('busy',!!K.busy)}
 function open(why=''){const box=$('.talk .sheet, .write .sheet');if(!box||$('.ks'))return;if(!wide()&&box.matches('.talk *'))document.activeElement?.blur();Object.assign(K,{msg:'',bad:false,busy:null,why,host:'card',p:AI.on?.provider||K.p});const n=AI.on?AI.PROV[AI.on.provider].name:'',e=document.createElement('div');e.className='ks';e.setAttribute('role','dialog');e.setAttribute('aria-modal','true');e.setAttribute('aria-labelledby','kh');
  e.innerHTML=why==='credit'?'<h2 id="kh">Your '+n+' account has no credit left</h2><p class="klead">Your text is unchanged. Add credit there, then try again.</p><p>'+out(AI.PROV[AI.on.provider].bill,'Add credit at '+n)+'</p><div class="kb"><button class="kgo" data-a="kretry">Try again</button><button class="kno" data-a="kother">Use another key</button><button class="kno" data-a="kclose">Close</button></div>'
   :'<h2 id="kh">'+(why==='key'?n+' does not accept your key any more':'Proofread needs an AI key')+'</h2><p class="klead">'+(why==='key'?'Your text is unchanged. Paste a new key to go on.':'It checks spelling and grammar through your own account. You add the key once.')+'</p>'+form('Save and proofread','<button type="button" class="kno" data-a="kclose">Not now</button>');
  [...box.children].forEach(c=>c.inert=true);box.append(e);box.classList.add('asking');if($('#kin')){fill();slide(1)}move(e,[{opacity:0,transform:'translateY(14px)'},{opacity:1,transform:'none'}],240);(why==='credit'?$('.kgo',e):$('#kin')).focus({preventScroll:true})}
 function close(focus=true){const e=$('.ks');K.busy?.abort();K.busy=null;clearField();if(!e)return;const b=e.parentElement;e.remove();b.classList.remove('asking');[...b.children].forEach(c=>c.inert=false);asked();if(focus)($('#pf button')||$('#reply,#post')).focus({preventScroll:true})}
 document.addEventListener('input',e=>{if(e.target.id!=='kin')return;if(K.msg){K.msg='';K.bad=false}fill()});
 async function submit(){const raw=$('#kin')?.value.trim()||'';if(!raw||K.busy){if(!raw){K.bad=true;K.msg='First add a key.';fill()}return}const c=K.busy=new AbortController(),inCard=K.host==='card';K.msg='';K.bad=false;fill();
  try{await AI.add(K.p,raw,c.signal);K.busy=null;clearField();const n=name();if(inCard){close();toast(n+' key saved.',false,['Change it in Guide',()=>{show('guide');$('#kguide')?.scrollIntoView({block:'center'});$('#ksaved button')?.focus({preventScroll:true})}]);Proof.go()}else{K.swap=false;K.askDrop=false;guide(true);$('#ksaved button')?.focus({preventScroll:true})}}
  catch(e){clearField();if(c.signal.aborted){K.busy=null;return}K.busy=null;if(e?.code==='sign_in')return;K.bad=true;K.msg={bad_key:name()+' does not accept this key. Check that it is complete and still active.',no_credit:'The key works, but the account has no credit. '+out(AI.PROV[K.p].bill,'Add credit'),rate_limited:'Too many requests at '+name()+'. Try again in a minute.',unreachable:name()+' cannot be reached. Try again in a moment.'}[e?.code]||'The key was not saved. Try again.';fill();$('#kin')?.focus({preventScroll:true})}}
 document.addEventListener('submit',e=>{if(e.target.dataset.f==='key')submit()});
 document.addEventListener('keydown',e=>{const k=$('.ks');if(!k)return;if(e.key==='Escape'){e.preventDefault();e.stopPropagation();return close()}if(e.key==='Tab'){const a=$$('button,a[href],input',k),i=a.indexOf(document.activeElement);if(e.shiftKey&&i<=0||!e.shiftKey&&i===a.length-1){e.preventDefault();a.at(e.shiftKey?-1:0).focus()}}else if(!e.target.closest('.ks')||(e.ctrlKey||e.metaKey)&&e.key==='Enter')e.stopPropagation()},true);
 /* ---------- the same step in Guide */
 const modelOptions=a=>AI.models.map(m=>'<option value="'+esc(m)+'"'+(m===a.model?' selected':'')+'>'+esc(AI.label(m,AI.models))+'</option>').join('');
 const guideHTML=()=>{const a=AI.on;return'<section class="kg" id="kguide" aria-labelledby="kgh"><h2 id="kgh">Proofread</h2><div>'+(a&&!K.swap?(K.askDrop?'<div class="kconf" id="kconf"><p>Remove this key?</p><button class="t" data-a="kdropgo">Remove</button><button class="t" data-a="kdropno">Keep</button></div>':'<div id="ksaved"><p><b>'+esc(AI.PROV[a.provider]?.name||a.provider)+'</b> key ending in <span class="num">'+esc(a.hint)+'</span></p><button class="t" data-a="kswap">Replace</button><button class="t" data-a="kdrop">Remove</button></div>')+'<label class="kmodel">Model<select data-i="kmodel" aria-label="Model">'+modelOptions(a)+'</select></label><p class="kfine">The key is stored encrypted. When you press Proofread, that text goes to '+esc(AI.PROV[a.provider]?.name||a.provider)+', and '+esc(AI.PROV[a.provider]?.name||a.provider)+' bills you for it.</p>':'<p class="klead">'+(a?'The '+esc(AI.PROV[a.provider]?.name||a.provider)+' key ending in '+esc(a.hint)+' stays until the new one is saved.':'Finds mistakes in your replies and posts. It needs a key from your own AI account.')+'</p>'+form('Save key',a?'<button type="button" class="kno" data-a="kkeep">Keep the old one</button>':''))+'</div></section>'};
 function guide(m){const e=$('#kguide');if(!e)return;clearField();K.host='guide';e.outerHTML=guideHTML();ready();if(m)move($('#kguide>div'),[{opacity:.2,transform:'translateY(8px)'},{opacity:1,transform:'none'}],240)}
 function refreshModels(){const s=$('#kguide select[data-i=kmodel]'),a=AI.on;if(s&&a&&document.activeElement!==s)s.innerHTML=modelOptions(a)}
 const ready=()=>{if($('#kguide #kin')){if(K.host!=='guide')Object.assign(K,{msg:'',bad:false,busy:null});K.host='guide';fill();slide(1)}};
 const reset=()=>{close(false);Object.assign(K,{p:'anthropic',msg:'',bad:false,busy:null,why:'',host:null,swap:false,askDrop:false});AI.reset()};
 Object.assign(act,{
  kshow(b){const i=$('#kin');if(!i)return;const show=i.type==='password';i.type=show?'text':'password';b.setAttribute('aria-pressed',show);b.textContent=show?'Hide':'Show';b.setAttribute('aria-label',show?'Hide key':'Show key');i.focus({preventScroll:true})},
  kprov(b){if(K.busy)return;K.p=b.dataset.v;if(K.msg){K.msg='';K.bad=false}fill()},
  kclose:()=>close(),
  kretry(){close(false);Proof.go()},
  kother(){close(false);if(AI.on)K.p=AI.on.provider;open('other')},
  kswap(){Object.assign(K,{swap:true,askDrop:false,msg:'',bad:false,p:AI.on?.provider||K.p});guide(true);$('#kin')?.focus({preventScroll:true})},
  kkeep(){clearField();K.swap=false;K.askDrop=false;guide(true)},
  kdrop(){K.askDrop=true;guide(false);$('#kconf button')?.focus({preventScroll:true})},
  kdropno(){K.askDrop=false;guide(false);$('#ksaved [data-a=kdrop]')?.focus({preventScroll:true})},
  async kdropgo(b){b.disabled=true;try{await AI.drop();K.swap=false;K.askDrop=false;guide(true);toast('Key removed',false)}catch(e){b.disabled=false;if(e?.code!=='sign_in')toast('Could not remove key. Try again.',false)}},
 });
 document.addEventListener('change',async e=>{if(e.target.dataset?.i!=='kmodel')return;const selEl=e.target,val=selEl.value,prev=AI.on?.model;if(!val||val===prev)return;selEl.disabled=true;try{await AI.model(val);toast('Model saved',false)}catch(err){if(prev)selEl.value=prev;if(err?.code!=='sign_in')toast('Could not change model. Try again.',false)}finally{selEl.disabled=false}});
 return{open,close,guideHTML,ready,refreshModels,reset}})();
