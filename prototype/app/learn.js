'use strict';
/* ---------- learning from posts. The newest words an AI wrote stay on the draft (ai), so a rewritten post can be compared with them and go back to them. What the user set aside is in mine, why they changed it in fb: the same fields as in Replies. */
const SAID={post:['Sounds like AI','Weak first line','Too long','Too salesy','Not true about me'],drop:['Weak idea','Wrong topic','Said it before','Not true about me']};
const bare=d=>unfix(d.text||'',d.proof?.fixes),even=s=>clean(s||'');
/* drafts saved before this kept only the author: as long as nobody edited them, their words are the AI's */
const aiOf=d=>!d?null:d.ai?.text?d.ai:d.was&&d.was.kind!=='proof'&&d.text?{text:bare(d),by:d.was.by,at:d.was.at}:d.text&&d.by!=='me'&&!d.edited?{text:bare(d),by:d.by,at:d.created}:null;
const rewrote=d=>{const a=aiOf(d);return!!a&&!!even(d.text)&&![even(bare(d)),even(d.text)].includes(even(a.text))};
/* corrections are not a rewrite: when they are settled, the corrected words are the AI's */const aiSet=d=>{const a=aiOf(d);return a&&!rewrote(d)?{...a,text:d.text}:a};
const yours=d=>{const a=aiOf(d);return[...(rewrote(d)?[d.text]:[]),...[...new Set(d.mine||[])].filter(x=>x.trim()&&even(x)!==even(a?.text)&&x!==d.text)]};
/* at most eight older versions, and never so many that the document grows too large */
const few8=a=>{let n=0;return[...new Set(a)].filter((x,i)=>x.trim()&&i<8&&(n+=x.length)<=30000)};
const keepAi=d=>{const a=aiOf(d);return a?{...(d.ai?{}:{ai:a}),learned:false}:{}};
const toldD=d=>!!((d?.fb?.post||[]).length||(d?.fb?.note||'').trim()),byAi=n=>n==='AI'?'AI':agentName(n);
const seenAs=(d,v)=>v==='ai'?aiOf(d)?.text||'':yours(d)[v==='old'?1+D.n:0]||'';

/* ---------- comparing. Lines are matched first, so a long post is read paragraph by paragraph: each changed one stands next to what the AI had there. */
const linesOf=s=>{const o=[];let at=0,gap=true;for(const l of s.split('\n')){if(l.trim()){o.push({t:l.replace(/\s+$/,''),at,gap,w:new Set(l.toLowerCase().match(/[\p{L}\p{N}]+/gu)||[])});gap=false}else gap=true;at+=l.length+1}return o};
const near2=(a,b)=>{if(a.t===b.t)return 1.2;let n=0;a.w.forEach(x=>b.w.has(x)&&n++);const s=2*n/(a.w.size+b.w.size||1);return s>=.34?s:0};
function pairs(a,b){const A=linesOf(a),B=linesOf(b),n=A.length,m=B.length,S=A.map(x=>B.map(y=>near2(x,y))),d=Array.from({length:n+1},()=>new Float64Array(m+1)),o=[];
 for(let i=n-1;i>=0;i--)for(let j=m-1;j>=0;j--)d[i][j]=Math.max(d[i+1][j],d[i][j+1],S[i][j]?S[i][j]+d[i+1][j+1]:0);
 let i=0,j=0;while(i<n||j<m){if(i<n&&j<m&&S[i][j]&&d[i][j]===S[i][j]+d[i+1][j+1])o.push([A[i++],B[j++]]);else if(i<n&&(j>=m||d[i+1][j]>=d[i][j+1]))o.push([A[i++],null]);else o.push([null,B[j++]])}
 /* what was taken out faces what was written in its place */
 const r=[];let c=[],w=[];const out=()=>{for(let k=0;k<Math.max(c.length,w.length);k++)r.push([c[k]||null,w[k]||null]);c=[];w=[]};for(const x of o)if(x[0]&&x[1]){out();r.push(x)}else x[0]?c.push(x[0]):w.push(x[1]);out();return r}
/* the marks end where the words end */const tidy=h=>h.replace(/<ins>(\s*)(.*?)(\s*)<\/ins>/gs,(m,a,b,c)=>b?a+'<ins>'+b+'</ins>'+c:a+c);
const bothHTML=d=>{const ai=aiOf(d).text,me=yours(d)[0]||'';let named=false;const name=()=>named?'':(named=true,'<small>The AI wrote</small>');return'<div class="prs">'+pairs(ai,me).map(([a,b])=>{const same=a&&b&&a.t===b.t,s=a&&b&&!same?near2(a,b):0,far=s>0&&s<.45,near=s>=.8,k=same?'same':!a?'fresh':!b?'cut':near?'near':'both',g=(b||a).gap?' gap':'';
 return'<div class="pr '+k+g+'">'+(a?'<p class="was">'+(same||near?'':name())+(same?esc(a.t):far||!b?'<ins>'+esc(a.t)+'</ins>':tidy(marks(b.t,a.t)))+'</p>':'<p class="was none"></p>')+(b?'<p class="now" data-at="'+b.at+'">'+(same?esc(b.t):!a?'<ins>'+esc(b.t)+'</ins>':far?'<ins>'+esc(b.t)+'</ins>':tidy(near?diff(a.t,b.t):marks(a.t,b.t)))+'</p>':'<p class="now none"></p>')+'</div>'}).join('')+'</div>'};

/* ---------- the line that says whose words these are */
function dwhose(){const e=$('#dver');if(!e)return;const d=draft(),a=aiOf(d),wait=!!d?.was&&!D.hold,n=d&&a?yours(d).length:0,p=d&&rewrote(d)?'mine':'ai';
 if(D.view&&(!n||wait||D.view==='old'&&D.n>n-2))D.view=null;const looks=D.view&&D.view!=='cmp',k=!a||wait?'':n?'v'+(n>1?3:2):'ai'+a.by;
 if(e.dataset.k!==k){const first=e.dataset.k!=null&&e.dataset.id===String(D.id);e.dataset.k=k;e.innerHTML=!k?'':n?two('dver','Which version to look at',[['ai','AI’s'],['mine','Yours'],...(n>1?[['old','Earlier']]:[])],looks?D.view:p):'<span>Written by '+esc(byAi(a.by))+'</span>';slide(1);if(first&&n)wash(e)}else if(n){press(e,looks?D.view:p);slide()}e.dataset.id=String(D.id);
 if(n>2)$('[data-v=old]',e).textContent='Earlier '+(D.view==='old'?D.n+1+' of ':'')+(n-1);
 const w=$('.write');w.classList.toggle('rew',n>0&&!wait);w.classList.toggle('looks',D.view==='ai');w.classList.toggle('three',n>1&&!wait);w.classList.toggle('spread',D.view==='cmp');
 $('#dcmp').hidden=!n||wait;$('#dcmp').setAttribute('aria-pressed',D.view==='cmp');$('#duse').hidden=!looks||!!D.run;
 const f=d?.fb?.post||[],t=f.length+(d?.fb?.note?.trim()?1:0),l=t?(SHORT[f[0]]||f[0]||'Your words')+(t>1?' +'+(t-1):''):'',y=$('#dwhy');y.hidden=!a||wait||looks||!(p==='mine'||n||t);if(y.hidden)D.why=false;
 if(y.dataset.l!==l){y.dataset.l=l;y.innerHTML='<span>'+(l?esc(l):'Tell the AI<i> why</i>')+'</span>'}y.classList.toggle('has',t>0);y.setAttribute('aria-expanded',!!D.why);
 const b=$('#dnote .byl');if(b)b.textContent=k&&!n?'Written by '+byAi(a.by)+'. ':'';
 const c=$('#dfb');if(c.dataset.id!==String(D.id)){c.dataset.id=String(D.id);$('.fb',c).innerHTML=a?whyHTML(d):'';$('.fb',c).classList.toggle('say',!!d?.fb?.note)}/* the reasons borrow their room from the text: the card keeps its height and the buttons stay */const h=$('.write .sheet');h.style.height=!D.why?'':h.style.height||h.offsetHeight+'px';c.classList.toggle('on',!!D.why);c.firstElementChild.inert=!D.why;dtold()}
/* the paper shows the post, or a still copy of another version exactly over it */
function dpaper(){const c=$('#dcv');if(!c)return;const on=!!D.view,d=draft();c.hidden=!on;if(on){const h=D.view==='cmp'?bothHTML(d):esc(seenAs(d,D.view))+(D.view==='ai'&&small()&&d.note?'<small>'+esc(d.note)+'</small>':'');if(c.dataset.h!==h){c.dataset.h=h;c.innerHTML=h}c.classList.toggle('cmp',D.view==='cmp');c.setAttribute('aria-label',D.view==='cmp'?'What is different':D.view==='ai'?'The AI’s version':'Your other version')}}
const face=()=>D.view?$('#dcv'):$('#post').hidden?$('#marks'):$('#post');
function dsee(v){const n=yours(draft()).length-1,y=face().scrollTop;D.n=v==='old'&&D.view==='old'?(D.n+1)%n:0;const own=rewrote(draft())?'mine':'ai';D.view=v===own?null:v;D.why=false;sync();const e=face();e.scrollTop=D.view==='cmp'?0:y;edge(e);wash(e)}

/* ---------- why it was changed, or thrown away */
const said=(id,k,on,w)=>'<button data-a="dsaid" data-k="'+esc(id)+'" data-v="'+w+'" aria-pressed="'+(on||[]).includes(w)+'">'+(SHORT[w]||w)+'</button>';
const WHYQ='What was wrong with the AI’s version?';
const whyHTML=d=>'<p id="dfbq"><span>'+WHYQ+'</span><span class="ok" role="status"></span></p><div class="chips" role="group" aria-label="'+WHYQ+'">'+SAID.post.map(w=>said(D.id,'post',d.fb?.post,w)).join('')+'<button data-a="dsay" aria-expanded="'+!!d.fb?.note+'">Other</button></div><textarea id="note" data-i="dnote" data-k="'+esc(D.id)+'" rows="1" aria-label="In your own words" placeholder="In your own words">'+esc(d.fb?.note||'')+'</textarea>';
function dtold(now){const q=$('#dfbq'),d=draft(),p='drafts/'+D.id;if(!q||!d)return;const on=toldD(d)&&(q.classList.contains('ok')||now||!pend.has(p)&&!busy.has(p));if(on)$('.ok',q).textContent=d.learned?'Your agent has read this':d.fb?.note?.trim()?'Saved with your words, for your agent’s next posts':'Saved. Your agent reads this before its next posts';requestAnimationFrame(()=>edge(face()));if(q.classList.contains('ok')!==on){q.classList.toggle('ok',on);wash(q)}}
/* the same light question after Mark posted and after Delete; it asks once, and whoever ignores it loses nothing */
const askAfter=(id,k,q)=>'<em>'+q+'</em><div class="chips" role="group" aria-label="'+q+'">'+SAID[k].map(w=>said(id,k,N.get(id)?.fb?.post,w)).join('')+'<button data-a="dother" data-k="'+esc(id)+'">Other</button></div>';
const unreadPosts=()=>[...N.entries()].filter(([,d])=>!d.learned&&(toldD(d)||!d.dropped&&rewrote(d))).sort((a,b)=>(b[1].updated||'').localeCompare(a[1].updated||'')).map(([id,d])=>({id,d}));
Object.assign(act,{dver:b=>dsee(b.dataset.v),dcmp(){const y=D.view==='cmp'?null:0;D.view=D.view==='cmp'?null:'cmp';sync();const e=face();if(y!=null)e.scrollTop=0;edge(e);wash(e)},
 duse(){const id=D.id,d=draft(),x=seenAs(d,D.view),old={text:d.text,mine:d.mine||[],proof:d.proof||null,ai:aiOf(d)},isAi=D.view==='ai';edit(id,{text:x,edited:true,was:null,mine:few8(yours(d).filter(y=>y!==x)),proof:null,...keepAi(d)});D.view=null;D.copied=false;sheet();drawDrafts(1);undo=()=>{if(!N.has(id))return;edit(id,old);if(S.view==='drafts'){D.view=null;if(D.id===id)sheet();drawDrafts(1)}};toast(isAi?'This is the AI’s version again':'This is your version again')},
 dwhy(){D.why=!D.why;if(D.why)document.activeElement?.blur();dwhose();requestAnimationFrame(()=>edge(face()));(D.why?$('#dfb .chips button'):$('#dwhy'))?.focus({preventScroll:true})},
 dsaid(b){const id=b.dataset.k,d=N.get(id);if(!d)return;const a=[...(d.fb?.post||[])],i=a.indexOf(b.dataset.v);i<0?a.push(b.dataset.v):a.splice(i,1);edit(id,{fb:{post:a},...keepAi(d),learned:false});b.setAttribute('aria-pressed',i<0);if(b.closest('#dfb'))dwhose();else{const q=b.closest('.chips').previousElementSibling;q.style.minWidth=q.offsetWidth+'px';q.textContent='Saved';clearTimeout(tt);tt=setTimeout(fade,4000)}},
 dsay(b){const f=b.closest('.fb'),on=f.classList.toggle('say');b.setAttribute('aria-expanded',on);if(on)$('#note').focus({preventScroll:true});edge(face())},
 dother(b){const c=b.closest('.chips');b.remove();c.insertAdjacentHTML('beforeend','<input id="dnoted" data-i="dnote" data-k="'+esc(b.dataset.k)+'" aria-label="In your own words" placeholder="In your own words" autocomplete="off">');$('#dnoted').focus()}});
inp.dnote=e=>{if(e.tagName==='TEXTAREA')grow(e);const d=N.get(e.dataset.k);if(!d)return;edit(e.dataset.k,{fb:{note:e.value},...keepAi(d),learned:false},700);if(e.id==='note')dwhose()};
document.addEventListener('keydown',e=>{/* Enter is done, as in the other short fields: the field folds and the line above says that it is saved */if(e.target.id==='note'&&e.key==='Enter'&&!e.shiftKey&&!e.isComposing){e.preventDefault();const b=e.target.closest('.fb').querySelector('[data-a=say],[data-a=dsay]');b.click();return b.focus({preventScroll:true})}if(S.view!=='drafts')return;if(e.target.id==='dnoted'&&e.key==='Enter'){e.preventDefault();return hush()}
 if(e.key==='Escape'){if(D.why&&e.target.closest?.('#dfb,#dwhy')){e.preventDefault();act.dwhy()}else if(D.view&&!/^(TEXTAREA|INPUT)$/.test(e.target.tagName)){const y=face().scrollTop,c=D.view==='cmp';D.view=null;sync();if(!c)face().scrollTop=y;edge(face());wash(face())}return}
 if(/^[1-9]$/.test(e.key)&&!e.metaKey&&!e.ctrlKey&&!e.altKey&&!/^(TEXTAREA|INPUT)$/.test(e.target.tagName))$$('#slot.on .chips button,#toast.why:not([hidden]) .chips button')[e.key-1]?.click()});
/* a press on your words in the comparison goes on writing right there */
document.addEventListener('click',e=>{const n=e.target.closest?.('#dcv .now[data-at]');if(!n||D.view!=='cmp'||D.run||String(getSelection()))return;const p=document.caretPositionFromPoint?.(e.clientX,e.clientY),q=p?null:document.caretRangeFromPoint?.(e.clientX,e.clientY),r=document.createRange(),a=p?.offsetNode||q?.startContainer;r.selectNodeContents(n);if(a&&n.contains(a))r.setEnd(a,p?p.offset:q.startOffset);if(!rewrote(draft()))return;const cut=r.cloneContents();cut.querySelectorAll('del').forEach(x=>x.remove());const at=+n.dataset.at+cut.textContent.length,t=n.getBoundingClientRect().top;D.view=null;sync();const f=$('#post');f.focus({preventScroll:true});f.setSelectionRange(at,at);const c=caretBox(f);f.scrollTop=Math.max(0,c.y-Math.min(t-f.getBoundingClientRect().top,f.clientHeight-90));edge(f)});
