'use strict';
const $=(s,r=document)=>r.querySelector(s),$$=(s,r=document)=>[...r.querySelectorAll(s)];
const esc=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const link=u=>/^https?:\/\//i.test(u||'')?esc(u):'#';
const nf=n=>n==null?'':Number(n).toLocaleString('en-US');
const SITE={x:'X',linkedin:'LinkedIn'};
const T=new Map(),L=new Map(),Q=new Map(),N=new Map();let G=null,db=null;const ready=new Set(),store={targets:T,lessons:L,posts:Q,drafts:N},ALL=5;
/* small things kept in this browser, scoped per signed-in user; it may be switched off, so nothing depends on it */
let scope='';
const scopeOf=m=>(m?.email||m?.name||'').trim().toLowerCase();
const pfx=()=>'engager:'+(scope?scope+':':'');
const box=s=>({
 get(k){try{return JSON.parse(s().getItem(pfx()+k))}catch{return null}},
 set(k,v){try{v==null?s().removeItem(pfx()+k):s().setItem(pfx()+k,JSON.stringify(v))}catch{}},
 rawGet(k){try{return JSON.parse(s().getItem('engager:'+k))}catch{return null}},
 rawDel(k){try{s().removeItem('engager:'+k)}catch{}},
 keys(p){const pr=pfx();try{return Object.keys(s()).filter(k=>k.startsWith(pr+p)).map(k=>k.slice(pr.length))}catch{return[]}},
 clear(){const pr=pfx();try{for(const k of Object.keys(s()))if(scope&&k.startsWith(pr)||/^engager:(last|copied|old|at|[wcb]:)/.test(k))s().removeItem(k)}catch{}}
}),disk=box(()=>localStorage),tab=box(()=>sessionStorage);
/* one write at a time per document; later edits are merged. proof is always replaced wholesale. Every write waits on disk until confirmed. */
const pend=new Map(),pendBase=new Map(),pendCreate=new Map(),busy=new Set(),inflight=new Map(),timers={};
const local=path=>{const[c,id]=path.split('/');return c==='guide'?G:store[c].get(id)};
function merge(a,b){for(const k in b)a[k]=k!=='proof'&&b[k]&&typeof b[k]==='object'&&!Array.isArray(b[k])?merge({...(a[k]||{})},b[k]):b[k];return a}
function same(a,b){if(a===b)return true;if(!a||!b||typeof a!=='object'||typeof b!=='object')return false;if(Array.isArray(a)!==Array.isArray(b))return false;if(Array.isArray(a))return a.length===b.length&&a.every((x,i)=>same(x,b[i]));const ka=Object.keys(a).filter(k=>a[k]!==undefined),kb=Object.keys(b).filter(k=>b[k]!==undefined);return ka.length===kb.length&&ka.every(k=>Object.prototype.hasOwnProperty.call(b,k)&&same(a[k],b[k]))}
const hasWords=p=>'reply'in p||'text'in p||'mine'in p;
function save(path,patch,wait=0){const cur=local(path);
 if(pendBase.has(path)||typeof disk.get('b:'+path)==='string'){
  // Posting commits the copied wording even if the correction hasn't reached the server.
  if(patch.status==='done'&&cur&&!('reply'in patch))patch={...patch,reply:words(cur)};
  if(patch.reply===null&&cur)patch={...patch,reply:cur.draft};
  if(patch.status==='posted'&&cur)patch={text:cur.text,...patch};
  if(hasWords(patch)){patch={...patch,proof:null};pendBase.delete(path);disk.set('b:'+path,null)}
 }
 if(cur)merge(cur,patch);pend.set(path,merge(pend.get(path)||{},patch));disk.set('w:'+path,merge(disk.get('w:'+path)||{},patch));clearTimeout(timers[path]);timers[path]=setTimeout(()=>flush(path),wait)}
function saveProof(path,patch,proofBase){const cur=local(path);if(cur)merge(cur,patch);pend.set(path,merge(pend.get(path)||{},patch));pendBase.set(path,proofBase);disk.set('w:'+path,merge(disk.get('w:'+path)||{},patch));disk.set('b:'+path,proofBase);clearTimeout(timers[path]);return flush(path)}
function flush(path,ka=false){if(busy.has(path)||!pend.has(path))return Promise.resolve(true);if(pendCreate.has(path))return retryCreate(path,ka);
 // Keep the base visible to save() while the correction is in flight.
 const p=pend.get(path),base=pendBase.get(path);pend.delete(path);busy.add(path);
 const wire=base!==undefined&&p.proof?.at?{...p,proof_base:base}:p;
 const run=(async()=>{let conflict=false,typedMore=false;
  try{await db.doc(path).update(wire,ka?{keepalive:true}:undefined);pendBase.delete(path);disk.set('b:'+path,null);settled(path);trouble('')}
  catch(e){
   const newer=pend.get(path)||{};typedMore=hasWords(newer);
   conflict=base!==undefined&&e.code==='proof_conflict';
   const retry=base===undefined&&p.proof&&hasWords(p)&&[400,409,413].includes(e.status);
   if(conflict){delete p[path.startsWith('targets/')?'reply':'text'];delete p.proof}
   const merged=merge(p,newer);
   const dropProof=retry||(base!==undefined&&typedMore);
   if(dropProof){
    merged.proof=null;const cur=local(path);if(cur)cur.proof=null;
   }
   if(Object.keys(merged).length)pend.set(path,merged);
   if(conflict||dropProof){
    pendBase.delete(path);disk.set('b:'+path,null);disk.set('w:'+path,pend.get(path)||null);
   }
   if(!conflict&&!retry){
    if(e.code==='sign_in')return false;
    const t=e.code==='unavailable'||e.code==='resource_exhausted';trouble(t?'Not saved yet. Trying again.':'Not saved. '+(e.message||e.code));if(t)setTimeout(()=>flush(path),3000);return false
   }
  }
  finally{busy.delete(path);if(inflight.get(path)===run)inflight.delete(path)}
  // A full sync skips busy documents, so save any surviving fields first.
  const ok=pend.has(path)?await flush(path,ka):true;
  if(conflict){Proof.conflict(path,typedMore);return false}
  return ok})();
 inflight.set(path,run);return run}
async function flushNow(path){clearTimeout(timers[path]);
 while(busy.has(path)||pend.has(path)||pendCreate.has(path)){
  if(busy.has(path)){const ok=await inflight.get(path);if(ok===false&&!busy.has(path)&&(pend.has(path)||pendCreate.has(path)))return false;continue}
  const ok=pendCreate.has(path)?await retryCreate(path):await flush(path);
  if(!ok)return false;
 }return true}
const settled=path=>{disk.set('w:'+path,pend.get(path)||null);if(!pend.has(path)&&typeof saved==='function')saved(path)};
/* what an earlier visit could not save is sent now */
function resend(){
 for(const k of disk.keys('c:')){const path=k.slice(2),body=disk.get(k);if(!body){disk.set(k,null);continue}if(local(path)){disk.set(k,null);continue}const wp=disk.get('w:'+path);if(wp){merge(body,wp);disk.set('b:'+path,null)}create(path,body)}
 for(const k of disk.keys('w:')){const path=k.slice(2),p=disk.get(k),b=disk.get('b:'+path),cur=local(path);
  // A replayed PUT includes these edits. Keep their backup until it succeeds.
  if(disk.get('c:'+path))continue;
  if(p&&cur){const next=merge(JSON.parse(JSON.stringify(cur)),p);
  // Older pages left a base on typed patches. Feedback alone also sets learned:false.
  const ordinary='mine'in p||p.edited||(p.learned===false&&!p.fb)||p.status==='done'||p.status==='posted';
  if(same(cur,next)){disk.set(k,null);disk.set('b:'+path,null)}else if(typeof b==='string'&&p.proof?.at&&!ordinary)saveProof(path,p,b);else save(path,p)}else{disk.set(k,null);disk.set('b:'+path,null)}}
}
function retryCreate(path,ka=false){if(busy.has(path)||!pendCreate.has(path))return Promise.resolve(true);const body=local(path)||pendCreate.get(path),included=pend.get(path);
 // The PUT includes the current patch. Later edits need their own PATCH.
 pend.delete(path);busy.add(path);
 const run=(async()=>{let ok=false;
  try{await db.doc(path).set(body,ka?{keepalive:true}:undefined);pendCreate.delete(path);pendBase.delete(path);disk.set('c:'+path,null);disk.set('b:'+path,null);settled(path);trouble('');ok=true;return true}
  catch(e){if(included&&pendCreate.has(path))pend.set(path,merge(included,pend.get(path)||{}));if(e.code==='sign_in')return false;const t=e.code==='unavailable'||e.code==='resource_exhausted';trouble(t?'Not saved yet. Trying again.':'Not saved. '+(e.message||e.code));if(t)setTimeout(()=>retryCreate(path),3000);return false}
  finally{busy.delete(path);if(inflight.get(path)===run)inflight.delete(path);if(ok&&pend.has(path))flush(path,ka)}})();
 inflight.set(path,run);return run}
async function create(path,body){const[c,id]=path.split('/');store[c].set(id,body);gone.delete(path);disk.set('c:'+path,body);await dying.get(path);busy.add(path);
 const run=(async()=>{try{await db.doc(path).set(body);pendCreate.delete(path);disk.set('c:'+path,null);settled(path);trouble('');return true}catch(e){if(e.code==='sign_in'){pendCreate.set(path,body);return false}const t=e.code==='unavailable'||e.code==='resource_exhausted';if(t){pendCreate.set(path,body);trouble('Not saved yet. Trying again.');setTimeout(()=>retryCreate(path),3000);return false}disk.set('c:'+path,null);store[c].delete(id);trouble('Not saved. '+(e.message||e.code));render();return false}finally{busy.delete(path);if(inflight.get(path)===run)inflight.delete(path);if(pend.has(path)&&!pendCreate.has(path))flush(path)}})();
 inflight.set(path,run);return run}
/* deleted at once here; a failed delete brings it back */
const gone=new Set(),dying=new Map();
function remove(path){const[c,id]=path.split('/'),old=store[c].get(id);clearTimeout(timers[path]);pend.delete(path);pendBase.delete(path);disk.set('w:'+path,null);disk.set('b:'+path,null);disk.set('c:'+path,null);pendCreate.delete(path);store[c].delete(id);gone.add(path);const p=(async()=>{while(busy.has(path))await new Promise(r=>setTimeout(r,40));try{await db.doc(path).delete()}catch(e){if(e.code==='sign_in')return;if(gone.delete(path)){store[c].set(id,old);trouble('Not deleted. '+(e.message||e.code));render()}}})();dying.set(path,p);p.finally(()=>{if(dying.get(path)===p)dying.delete(path)});return p}
function trouble(t){trouble.t=t;const f=$('#fault'),s=$('#save');if(f){f.firstElementChild.textContent=t||f.textContent;f.classList.toggle('on',!!t);t&&s.classList.remove('on');if(t)return}s.textContent=t;s.classList.toggle('on',!!t)}
const flushAll=(ka=false)=>{for(const p of[...pendCreate.keys()])retryCreate(p,ka);for(const p of[...pend.keys()]){clearTimeout(timers[p]);flush(p,ka)}};
addEventListener('pagehide',()=>flushAll(true));document.addEventListener('visibilitychange',()=>document.hidden&&flushAll(false));
const iso=d=>d.getFullYear()+'-'+String(d.getMonth()+1).padStart(2,'0')+'-'+String(d.getDate()).padStart(2,'0'),today=()=>iso(new Date());
function day(s,o={}){if(!s)return'';const d=new Date(s+'T12:00'),n=Math.round((new Date(today()+'T12:00')-d)/864e5);if(n===0)return o.low?'today':'Today';if(n===1)return o.low?'yesterday':'Yesterday';const f={day:'numeric',month:o.short?'short':'long'};if(o.week)f.weekday='long';if(d.getFullYear()!==new Date().getFullYear())f.year='numeric';return d.toLocaleDateString('en-GB',f)}
const all=()=>[...T.entries()].map(([id,t])=>({id,t})).sort((a,b)=>b.t.day.localeCompare(a.t.day)||(a.t.plat===b.t.plat?a.t.n-b.t.n:a.t.plat==='x'?-1:1));
const st=t=>t.status||'todo',last=()=>all()[0]?.t.day,ofDay=d=>all().filter(x=>x.t.day===d),left=d=>ofDay(d).filter(x=>st(x.t)==='todo').length;
/* Proofread's fixes belong to Proofread. A reply that differs from the draft only by them was not rewritten by anybody. */
const unfix=(s,f)=>[...(f||[])].sort((a,b)=>b.at-a.at).reduce((s,x)=>s.startsWith(x.now,x.at)?s.slice(0,x.at)+x.was+s.slice(x.at+x.now.length):s,s);
const words=t=>t.reply??t.draft??'',edited=t=>t.reply!=null&&t.reply!==t.draft&&unfix(t.reply,t.proof?.fixes)!==t.draft;
const hasFb=t=>!!(t.fb&&((t.fb.post||[]).length||(t.fb.reply||[]).length||(t.fb.note||'').trim()));
const unread=()=>all().filter(({t})=>!t.learned&&(hasFb(t)||edited(t)));
function diff(a,b){const A=a.split(/(\s+)/),B=b.split(/(\s+)/),n=A.length,m=B.length,d=Array.from({length:n+1},()=>new Uint16Array(m+1));for(let i=n-1;i>=0;i--)for(let j=m-1;j>=0;j--)d[i][j]=A[i]===B[j]?d[i+1][j+1]+1:Math.max(d[i+1][j],d[i][j+1]);let i=0,j=0,h='',del='',ins='';const out=()=>{if(del.trim())h+='<del>'+esc(ins?del.replace(/\s+$/,''):del.replace(/[ \t]+$/,''))+'</del>';if(ins)h+='<ins>'+esc(ins)+'</ins>';del=ins=''};while(i<n||j<m){if(i<n&&j<m&&A[i]===B[j]){if((del||ins)&&!A[i].trim()&&i+1<n&&j+1<m&&A[i+1]!==B[j+1]){del+=A[i];ins+=A[i]}else{out();h+=esc(A[i])}i++;j++}else if(i<n&&(j>=m||d[i+1][j]>=d[i][j+1]))del+=A[i++];else ins+=B[j++]}out();return h}
const snap=p=>(p.snaps||[]).slice().sort((a,b)=>a.d.localeCompare(b.d)).at(-1)||{};
function platOf(u){try{const h=new URL(u).hostname.replace(/^www\./,'');return/(^|\.)(x|twitter)\.com$/.test(h)?'x':/(^|\.)(linkedin\.com|lnkd\.in)$/.test(h)?'linkedin':null}catch{return null}}
const pid=(pl,u)=>pl==='x'&&/status\/(\d+)/.test(u)?'x-'+u.match(/status\/(\d+)/)[1]:(pl==='x'?'x-':'li-')+(u.match(/(\d{15,})/)?.[1]||Math.random().toString(36).slice(2,12));
function track(u,kind,text,to){const pl=platOf(u);if(!pl)return null;const dup=[...Q.entries()].find(([,p])=>p.url===u),id=dup?dup[0]:pid(pl,u);if(!Q.has(id))create('posts/'+id,{plat:pl,url:u,text:text||'',date:today(),kind,format:'',to:to||'',snaps:[]});return id}
let unsubs=[];
async function connect(first,change){db=await window.claude?.use?.('db').catch(()=>null);if(!db)return false;scope=scopeOf(window.engager?.me?.());if(typeof rehydrate==='function')rehydrate();unsubs.forEach(u=>{try{u()}catch{}});unsubs=[];const err=()=>trouble('Connection lost. Reload the page.');
 const done=c=>{const f=!ready.has(c);ready.add(c);if(f&&ready.size===ALL){resend();first()}return f};
 for(const c of['targets','lessons','posts','drafts'])unsubs.push(db.collection(c).limit(1000).onSnapshot(s=>{const m=store[c],seen=new Set(),ch=new Set();s.docs.forEach(d=>{if(gone.has(c+'/'+d.id))return;seen.add(d.id);if(busy.has(c+'/'+d.id)&&m.has(d.id))return;const v=JSON.parse(JSON.stringify(d.data())),p=pend.get(c+'/'+d.id);if(c==='posts'&&v.text)v.text=v.text.replace(/&lt;/g,'<').replace(/&gt;/g,'>').replace(/&amp;/g,'&');if(p)merge(v,p);if(!same(m.get(d.id),v)){m.set(d.id,v);ch.add(d.id)}});for(const id of[...m.keys()])if(!seen.has(id)&&!s.metadata?.hasPendingWrites&&!busy.has(c+'/'+id)&&!dying.has(c+'/'+id)&&!pendCreate.has(c+'/'+id)){m.delete(id);ch.add(id)}if(!done(c)&&ch.size&&ready.size===ALL)change(c,ch)},err));
 unsubs.push(db.doc('guide/main').onSnapshot(s=>{let ch=false;if(s.exists&&!busy.has('guide/main')){const v=merge(JSON.parse(JSON.stringify(s.data())),pend.get('guide/main')||{});ch=!same(v,G);G=v}if(!done('guide')&&ch&&ready.size===ALL)change('guide',new Set(['main']))},err));return true}
if(window.engager){
 window.engager._flushAll=()=>flushAll(false);
 window.engager._userScope=()=>scope;
 window.engager._clearUser=()=>{
  for(const k in timers){clearTimeout(timers[k]);delete timers[k]}
  pend.clear();pendBase.clear();pendCreate.clear();busy.clear();inflight.clear();gone.clear();dying.clear();
  unsubs.forEach(u=>{try{u()}catch{}});unsubs=[];
  disk.clear();tab.clear();
  T.clear();L.clear();Q.clear();N.clear();G=null;ready.clear();
  scope='';
  if(typeof resetApp==='function')resetApp();
 };
 window.engager._resetForUser=me=>{
  for(const k in timers){clearTimeout(timers[k]);delete timers[k]}
  pend.clear();pendBase.clear();pendCreate.clear();busy.clear();inflight.clear();gone.clear();dying.clear();
  unsubs.forEach(u=>{try{u()}catch{}});unsubs=[];
  T.clear();L.clear();Q.clear();N.clear();G=null;ready.clear();
  scope=scopeOf(me);
  if(typeof resetApp==='function')resetApp();
  if(typeof rehydrate==='function')rehydrate();
 };
}
