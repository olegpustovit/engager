'use strict';
const $=(s,r=document)=>r.querySelector(s),$$=(s,r=document)=>[...r.querySelectorAll(s)];
const esc=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const link=u=>/^https?:\/\//i.test(u||'')?esc(u):'#';
const nf=n=>n==null?'':Number(n).toLocaleString('en-US');
const SITE={x:'X',linkedin:'LinkedIn'};
const T=new Map(),L=new Map(),Q=new Map(),N=new Map();let G=null,db=null;const ready=new Set(),store={targets:T,lessons:L,posts:Q,drafts:N},ALL=5;
/* small things kept in this browser; it may be switched off, so nothing depends on it */
const box=s=>({get(k){try{return JSON.parse(s().getItem('engager:'+k))}catch{return null}},set(k,v){try{v==null?s().removeItem('engager:'+k):s().setItem('engager:'+k,JSON.stringify(v))}catch{}},keys(p){try{return Object.keys(s()).filter(k=>k.startsWith('engager:'+p)).map(k=>k.slice(8))}catch{return[]}}}),disk=box(()=>localStorage),tab=box(()=>sessionStorage);
/* one write at a time per document; later edits are merged. Every write also waits on disk until it is confirmed, so a reload or a lost connection cannot drop it. */
const pend=new Map(),pendCreate=new Map(),busy=new Set(),timers={};
const local=path=>{const[c,id]=path.split('/');return c==='guide'?G:store[c].get(id)};
function merge(a,b){for(const k in b)a[k]=b[k]&&typeof b[k]==='object'&&!Array.isArray(b[k])?merge({...(a[k]||{})},b[k]):b[k];return a}
function same(a,b){if(a===b)return true;if(!a||!b||typeof a!=='object'||typeof b!=='object')return false;if(Array.isArray(a)!==Array.isArray(b))return false;if(Array.isArray(a))return a.length===b.length&&a.every((x,i)=>same(x,b[i]));const ka=Object.keys(a).filter(k=>a[k]!==undefined),kb=Object.keys(b).filter(k=>b[k]!==undefined);return ka.length===kb.length&&ka.every(k=>Object.prototype.hasOwnProperty.call(b,k)&&same(a[k],b[k]))}
function save(path,patch,wait=0){const cur=local(path);if(cur)merge(cur,patch);pend.set(path,merge(pend.get(path)||{},patch));disk.set('w:'+path,merge(disk.get('w:'+path)||{},patch));clearTimeout(timers[path]);timers[path]=setTimeout(()=>flush(path),wait)}
async function flush(path){if(busy.has(path)||!pend.has(path))return;if(pendCreate.has(path))return retryCreate(path);const p=pend.get(path);pend.delete(path);busy.add(path);let again=true;
 try{await db.doc(path).update(p);settled(path);trouble('')}
 catch(e){pend.set(path,merge(p,pend.get(path)||{}));again=false;const t=e.code==='unavailable'||e.code==='resource_exhausted';trouble(t?'Not saved yet. Trying again.':'Not saved. '+(e.message||e.code));if(t)setTimeout(()=>flush(path),3000)}
 finally{busy.delete(path);if(again&&pend.has(path))flush(path)}}
const settled=path=>{disk.set('w:'+path,pend.get(path)||null);if(!pend.has(path))saved(path)};
/* what an earlier visit could not save is sent now */
function resend(){for(const k of disk.keys('w:')){const path=k.slice(2),p=disk.get(k);if(p&&local(path))save(path,p);else disk.set(k,null)}}
async function retryCreate(path){if(busy.has(path)||!pendCreate.has(path))return;const body=local(path)||pendCreate.get(path);busy.add(path);let ok=false;
 try{await db.doc(path).set(body);pendCreate.delete(path);pend.delete(path);settled(path);trouble('');ok=true}
 catch(e){const t=e.code==='unavailable'||e.code==='resource_exhausted';trouble(t?'Not saved yet. Trying again.':'Not saved. '+(e.message||e.code));if(t)setTimeout(()=>retryCreate(path),3000)}
 finally{busy.delete(path);if(ok&&pend.has(path))flush(path)}}
async function create(path,body){const[c,id]=path.split('/');store[c].set(id,body);gone.delete(path);await dying.get(path);busy.add(path);try{await db.doc(path).set(body);pendCreate.delete(path);trouble('')}catch(e){const t=e.code==='unavailable'||e.code==='resource_exhausted';if(t){pendCreate.set(path,body);trouble('Not saved yet. Trying again.');setTimeout(()=>retryCreate(path),3000);return}store[c].delete(id);trouble('Not saved. '+(e.message||e.code));render()}finally{busy.delete(path);if(pend.has(path)&&!pendCreate.has(path))flush(path)}}
/* deleted at once here; a failed delete brings it back */
const gone=new Set(),dying=new Map();
function remove(path){const[c,id]=path.split('/'),old=store[c].get(id);clearTimeout(timers[path]);pend.delete(path);disk.set('w:'+path,null);pendCreate.delete(path);store[c].delete(id);gone.add(path);const p=(async()=>{while(busy.has(path))await new Promise(r=>setTimeout(r,40));try{await db.doc(path).delete()}catch(e){if(gone.delete(path)){store[c].set(id,old);trouble('Not deleted. '+(e.message||e.code));render()}}})();dying.set(path,p);p.finally(()=>{if(dying.get(path)===p)dying.delete(path)});return p}
function trouble(t){trouble.t=t;const f=$('#fault'),s=$('#save');if(f){f.firstElementChild.textContent=t||f.textContent;f.classList.toggle('on',!!t);t&&s.classList.remove('on');if(t)return}s.textContent=t;s.classList.toggle('on',!!t)}
const flushAll=()=>[...pend.keys()].forEach(p=>{clearTimeout(timers[p]);flush(p)});addEventListener('pagehide',flushAll);document.addEventListener('visibilitychange',()=>document.hidden&&flushAll());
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
/* the design preview brings its own database */const host=()=>window.preview||window.claude;
async function connect(first,change){db=await host()?.use?.('db').catch(()=>null);if(!db)return false;const err=()=>trouble('Connection lost. Reload the page.');
 const done=c=>{const f=!ready.has(c);ready.add(c);if(f&&ready.size===ALL){resend();first()}return f};
 for(const c of['targets','lessons','posts','drafts'])db.collection(c).limit(1000).onSnapshot(s=>{const m=store[c],seen=new Set(),ch=new Set();s.docs.forEach(d=>{if(gone.has(c+'/'+d.id))return;seen.add(d.id);if(busy.has(c+'/'+d.id)&&m.has(d.id))return;const v=JSON.parse(JSON.stringify(d.data())),p=pend.get(c+'/'+d.id);if(c==='posts'&&v.text)v.text=v.text.replace(/&lt;/g,'<').replace(/&gt;/g,'>').replace(/&amp;/g,'&');if(p)merge(v,p);if(!same(m.get(d.id),v)){m.set(d.id,v);ch.add(d.id)}});for(const id of[...m.keys()])if(!seen.has(id)&&!s.metadata?.hasPendingWrites&&!busy.has(c+'/'+id)&&!dying.has(c+'/'+id)&&!pendCreate.has(c+'/'+id)){m.delete(id);ch.add(id)}if(!done(c)&&ch.size&&ready.size===ALL)change(c,ch)},err);
 db.doc('guide/main').onSnapshot(s=>{let ch=false;if(s.exists&&!busy.has('guide/main')){const v=merge(JSON.parse(JSON.stringify(s.data())),pend.get('guide/main')||{});ch=!same(v,G);G=v}if(!done('guide')&&ch&&ready.size===ALL)change('guide',new Set(['main']))},err);return true}
