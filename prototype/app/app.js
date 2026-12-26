'use strict';
const stage=$('#stage'),queue=$('#queue'),body=document.body,small=()=>innerWidth<=860;
const WHY={post:['Wrong person','Off topic','Too old','Nothing to add'],reply:['Sounds like AI','Too generic','Pointless question','Not true about me','Too long']};
const S={view:'replies',sel:null,fin:false,q:'',find:false,open:{},kind:'post',on:{x:true,linkedin:true},sort:'date',more:30,row:null};
let undo=null,bloom=null,gel=null,awake=0;
const wake=(ms=1600)=>awake=Math.max(awake,performance.now()+ms);

/* the reply screen: what is only being looked at instead of the reply (ai, mine, old, or cmp for the comparison), which older version, summary instead of post, reasons open, note open, a newer reply waiting, a post an agent deleted */
const R={view:null,n:0,sum:false,ask:false,say:false,newer:false,lost:null,seen:null},PLACE=new Map();
/* there is one clipboard, so only one text can be the copied one. What was last copied for each person is kept too: that is what they were sent. */
let LAST,COPY;const heed=()=>{LAST=disk.get('last');COPY=new Map((disk.get('copied')||[]).map(x=>typeof x==='string'?[x,LAST?.id===x?LAST.text:null]:x))};heed();
const clip=(id,text)=>{LAST=id?{id,text}:null;disk.set('last',LAST);if(id)noted(id,text)},noted=(id,text)=>{COPY.delete(id);COPY.set(id,text);disk.set('copied',[...COPY].slice(-300))};
addEventListener('storage',e=>{if(e.key==='engager:last'||e.key==='engager:copied'){heed();if(S.view==='replies')prime()}});
/* selecting the whole reply and copying it by hand is copying the reply */
document.addEventListener('copy',e=>{const r=e.target;if(r.id==='reply'&&r.value.trim()&&r.value.slice(r.selectionStart,r.selectionEnd).trim()===r.value.trim()){clip(S.sel,r.value);remark(S.sel)}else if(LAST)clip();else return;if(S.view==='replies')prime()});
/* everything the user wrote for a person: first what is newest, then what was set aside. Version 5 kept one text in mine, and one more only in this browser. */
const LEFT=new Map(disk.get('old')||[]),aside=(t,id)=>[...new Set([].concat(t.mine??[],LEFT.get(id)??[]))].filter(x=>x.trim()&&x!==(t.draft??'')&&x!==t.reply),own=(t,id)=>[...(edited(t)?[t.reply]:[]),...aside(t,id)];
/* another text becomes the reply; the one it replaces is set aside, never dropped */
const swap=(t,id,x)=>({reply:x===t.draft?null:x,mine:own(t,id).filter(y=>y!==x&&y.trim()),learned:false}),unleft=id=>{if(LEFT.delete(id))disk.set('old',[...LEFT])};
/* one word per person: the furthest step reached. A change after copying shows both, so nobody is answered twice. */
const stale=(t,id)=>COPY.get(id)!=null&&COPY.get(id)!==words(t),look=(t,id)=>st(t)!=='todo'?st(t):COPY.has(id)?stale(t,id)?'recopy':'copied':own(t,id).length?'edited':'todo',wide=()=>innerWidth>=1180;

/* ---------- the flower */
const sel=()=>T.get(S.sel)||(R.lost?.id===S.sel?R.lost.t:undefined),theDay=()=>S.finDay||sel()?.day||last();
function tint(){if(!bloom)return;bloom.set(ofDay(theDay()).map(x=>look(x.t,x.id)));wake()}
function count(){const d=theDay();if(!d)return;const n=left(d),e=$('#count');if(!$('.d',e))e.innerHTML='<span class="d"></span><span class="l"></span>';roll($('.d',e),n);$('.l',e).textContent='left '+(d===today()?'today':'from '+day(d,{low:1}));e.tabIndex=S.view==='replies'&&!small()?-1:0;e.setAttribute('aria-label',n+' left. '+(S.view==='replies'?'Show the list':'Go to replies'))}
function fit(){const c=$('#bloom'),s=Math.round(Math.min(760,$('#flower').offsetWidth*Math.max(1.5,Math.min(devicePixelRatio||1,2)))*fit.q);if(c.width!==s||c.height!==s)c.width=c.height=Math.max(64,s);const g=$('.gel canvas');if(g){g.width=260;g.height=Math.max(20,Math.round(260*g.offsetHeight/Math.max(1,g.offsetWidth)))}wake()}
fit.q=1;
function mode(m){if(body.dataset.mode===m)return;const f=$('#flower'),a=f.getBoundingClientRect();body.dataset.mode=m;const b=f.getBoundingClientRect();
 if(a.width&&b.width)move(f,[{transformOrigin:'0 0',transform:'translate('+(a.left-b.left)+'px,'+(a.top-b.top)+'px) scale('+a.width/b.width+')'},{transformOrigin:'0 0',transform:'none'}],760,{easing:EASE.soft});fit()}
const where=i=>{const r=$('#flower').getBoundingClientRect(),c=bloom?.cells()[i]||{x:0,y:0};return{x:r.left+(c.x/1.13+1)/2*r.width,y:r.top+(1-c.y/1.13)/2*r.height}};
const petalAt=e=>{const r=$('#flower').getBoundingClientRect();return bloom?bloom.at(((e.clientX-r.left)/r.width*2-1)*1.13,(1-(e.clientY-r.top)/r.height*2)*1.13):-1};

/* ---------- the list */
const WORD={edited:'Edited',copied:'Copied',recopy:'Copied, edited',done:'Posted',skipped:'Skipped'},MARK=l=>WORD[l]?'<em>'+WORD[l]+'</em>':'';
/* one row changes in place, so typing never redraws the list */
function remark(id){const r=$$('#list .r').find(x=>x.dataset.v===id),t=T.get(id);if(!r||!t)return;const l=look(t,id);if(r.classList.contains(l))return;r.className='r '+l;r.innerHTML='<span>'+esc(t.name)+'</span>'+MARK(l);move($('em',r),[{opacity:.2},{opacity:1}],200);tint()}
const isOpen=d=>S.q?true:S.open[d]??(d===last()||d===theDay());
function rows(){const q=S.q.toLowerCase();return all().filter(({t})=>!q||[t.name,t.handle,t.role,t.text,t.why,words(t)].join(' ').toLowerCase().includes(q))}
function listHTML(){const rs=rows();if(!T.size)return'<p class="sec">No posts yet. The agent adds them here.</p>';if(!rs.length)return'<p class="sec">Nobody matches “'+esc(S.q)+'”.</p>';let h='',cur='',pl='';
 for(const{id,t}of rs){if(t.day!==cur){cur=t.day;pl='';if(cur!==last()||S.q){const n=left(cur);h+='<button class="sec d" data-a="day" data-v="'+cur+'" aria-expanded="'+isOpen(cur)+'"><span>'+esc(day(cur,{week:1}))+'</span><span class="num">'+(n||'')+'</span></button>'}}
  if(!isOpen(cur))continue;
  if(t.plat!==pl){const f=!pl;pl=t.plat;h+='<div class="sec"><span>'+SITE[pl]+(f&&cur===last()&&!S.q?' <span class="keys2" aria-hidden="true"><kbd>↑</kbd><kbd>↓</kbd></span>':'')+'</span>'+(f&&!S.q?(cur===last()?(S.find?'':'<button data-a="find">Find</button>'):left(cur)?'<button data-a="skipday" data-v="'+cur+'">Skip all</button>':''):'')+'</div>'}
  h+='<button class="r '+look(t,id)+'" tabindex="-1" data-a="sel" data-v="'+esc(id)+'"'+(id===S.sel&&!S.fin?' aria-current="true"':'')+'><span>'+esc(t.name)+'</span>'+MARK(look(t,id))+'</button>'}
 return h}
function drawQueue(quick){queue.setAttribute('aria-label','Posts to reply to');if(!$('#list'))queue.innerHTML='<div class="in"><i id="pill" hidden></i><div id="fbox"></div><div id="list"></div></div>';
 const fb=$('#fbox');if(S.find&&!$('#find'))fb.innerHTML='<input id="find" type="search" data-i="find" placeholder="Name or words" aria-label="Find a post">';else if(!S.find)fb.innerHTML='';
 const f=document.activeElement?.closest?.('#list [data-a]'),k=f&&[f.dataset.a,f.dataset.v];$('#list').innerHTML=listHTML();stop();if(k)$$('#list [data-a='+k[0]+']').find(x=>x.dataset.v===k[1])?.focus({preventScroll:true});pill(quick)}
/* the whole list is one stop for the Tab key; arrows move inside it */
function stop(){const a=$$('#list .r'),c=a.find(r=>r.dataset.v===S.sel&&!S.fin)||a[0];a.forEach(r=>r.tabIndex=r===c?0:-1)}
function pill(quick){const p=$('#pill'),r=$('.r[aria-current]');if(!p)return;if(!r){p.hidden=true;return}const y=r.offsetTop,o=p.hidden||quick?y:p.offsetTop+(new DOMMatrix(getComputedStyle(p).transform)).f;p.hidden=false;p.style.top=y+'px';p.style.height=r.offsetHeight+'px';p.getAnimations().forEach(a=>a.cancel());if(o!==y)move(p,[{transform:'translateY('+(o-y)+'px)'},{transform:'none'}],220)}
function current(){$$('.r').forEach(r=>r.dataset.v===S.sel&&!S.fin?r.setAttribute('aria-current','true'):r.removeAttribute('aria-current'));stop();pill();
 const r=$('.r[aria-current]');if(r){const a=r.offsetTop-queue.scrollTop,h=queue.clientHeight;if(a<60||a>h-110)queue.scrollTo({top:r.offsetTop-h*.35,behavior:calm.matches?'auto':'smooth'})}}

/* ---------- their post, your reply */
const CHEV='<svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true"><path d="M3 5.5l5 5 5-5" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>';
const SLOT='<div class="slot" id="fault" role="status"><div></div></div><div class="slot" id="slot" role="status"><div></div></div>';
function talkHTML(){return'<div class="talk"><article class="them"><header class="who"><h2></h2><p class="meta"></p><div class="tabs"><div id="view"></div><a class="t" id="open" target="_blank" rel="noopener"></a></div></header><div class="read" tabindex="0" role="region" aria-label="What they wrote"><div class="post"></div><div class="sum"></div></div></article><div class="yours">'+SLOT+'<section class="sheet" aria-label="Your reply"><header id="whose"><div id="ver"></div><span class="hint"><kbd>Enter</kbd> to edit</span><button id="cmp" data-a="cmp" aria-pressed="false" hidden>Changes</button><button id="use" data-a="use" hidden>Use this</button><button id="tuck" data-a="tuck" aria-label="More room for the post" aria-expanded="true">'+CHEV+'</button></header><div class="paper"><div class="mir" id="mir"></div><textarea id="reply" data-i="reply" aria-label="Your reply" spellcheck="true" dir="auto" aria-keyshortcuts="Enter Control+Enter"></textarea><div id="chg" dir="auto" tabindex="0" role="region" inert></div></div><div class="fold" id="ffb"><div><div class="fb"></div></div></div><div class="strip"><div class="pf" id="pf"></div><p id="len" role="status"></p><button id="pfa" class="pfb" data-a="pfrun" hidden>Check <i>again</i></button><button id="ask" data-a="ask" aria-expanded="false" hidden></button></div><div class="gel"><canvas aria-hidden="true"></canvas><div class="acts" id="acts"></div></div></section></div></div>'}
/* strangers wrote this: everything is escaped, and only plain web links become links */
const rich=s=>s.split(/(https?:\/\/[^\s<>"']+)/).map((x,i)=>{if(i%2===0)return esc(x);const u=x.replace(/[.,;:!?)\]]+$/,'');return'<a href="'+link(u)+'" target="_blank" rel="noopener noreferrer nofollow">'+esc(u)+'</a>'+esc(x.slice(u.length))}).join('');
const paper=s=>s.replace(/\r/g,'').replace(/^\n+|\s+$/g,'').split('\n\n').map(p=>'<p dir="auto">'+(rich(p)||'<br>')+'</p>').join('');
const gist=t=>t.summary?.trim()||(t.text?.trim()?'':(t.why||'').trim().replace(/^\w/,c=>c.toUpperCase()));
const sized=n=>n<=110?'xl':n<=300?'l':'';
const two=(a,name,opts,on)=>'<div class="two" role="group" aria-label="'+name+'"><i aria-hidden="true"></i>'+opts.map(([v,l])=>'<button type="button" data-a="'+a+'" data-v="'+v+'" aria-pressed="'+(v===on)+'">'+l+'</button>').join('')+'</div>';
function slide(quick){$$('.two').forEach(e=>{const b=$('[aria-pressed=true]',e);if(b)flow($('i',e),{p:b.offsetLeft,s:b.offsetWidth},'x',quick)})}
const press=(root,v)=>$$('button',root).forEach(b=>b.setAttribute('aria-pressed',b.dataset.v===v));
/* the post fades where there is more, and is clean where it ends */
const edge=e=>{const a=e.scrollTop,h=e.clientHeight,end=a>=e.scrollHeight-h-4;e.classList.toggle('at-top',a<4);e.classList.toggle('at-end',end);if(e.matches('.read'))return;
 /* only whole lines are shown: how much of a cut line stands at the top and at the bottom */
 const c=getComputedStyle(e),l=parseFloat(c.lineHeight)||30,p=parseFloat(c.paddingTop);let t=0,b=0;if(e.matches('#chg,#marks')){const o=e.getBoundingClientRect().top,r=document.createRange();r.selectNodeContents(e);for(const q of r.getClientRects()){const y=q.top-o,z=q.bottom-o;if(y<-2&&z>2)t=Math.max(t,z);if(y<h-2&&z>h+2)b=Math.max(b,h-y)}}else{const x=a-p,y=(a+h-p)%l;if(x>2&&x%l>2)t=l-x%l;if(!end&&y<l-2)b=y}
 for(const x of[e,e.matches('#reply,#post')&&$('#mir')])if(x){x.style.setProperty('--ct',t+'px');x.style.setProperty('--cut',b+'px')}},edges=()=>$$('.read,#reply,#chg',stage).forEach(edge);
/* fills the left side; keeps the place when an agent adds something while it is being read */
function them(live){const t=sel(),text=(t.text||'').trim(),g=gist(t),both=!!(text&&g),box=$('.read'),P=$('.post',box),M=$('.sum',box),y=box.scrollTop,h=$('.who h2'),mt=$('.meta'),o=$('#open');
 h.textContent=h.title=t.name;h.className=t.name.length>30?'xs':t.name.length>21?'s':'';mt.textContent=mt.title=[t.fol?nf(t.fol)+' followers':'',t.role,t.posted?day(t.posted,{low:1,short:1}):''].filter(Boolean).join(', ')||SITE[t.plat];o.textContent='Open on '+SITE[t.plat];o.href='#';if(/^https?:/i.test(t.url||''))o.href=t.url;
 if(!text)R.sum=true;else if(!live)R.sum=false;P.dataset.has=text?1:'';
 P.className='post '+sized(text.length);P.innerHTML=text?paper(t.text):'';M.className='sum '+(g.length<=320?'l':'');
 M.innerHTML=(g?paper(g):'')+(text?t.summary&&t.why?'<p class="side" dir="auto"><b>Why this one</b> '+esc(t.why)+'</p>':'':'<p class="side">'+(g?'The full post is not saved yet. Open it on ':'Nothing is saved about this post yet. Open it on ')+SITE[t.plat]+' to read it.</p>');
 const v=$('#view'),had=!!$('button',v);if(both){if(!had){v.innerHTML=two('view','What to read',[['post','Post'],['sum','Summary']],R.sum?'sum':'post')+'<kbd aria-hidden="true">V</kbd>';slide(1)}else press(v,R.sum?'sum':'post')}else v.innerHTML='<span>'+(text?'Post':g?'Only a summary':'')+'</span>';
 box.classList.toggle('long',text.length>700);box.classList.toggle('sm',R.sum);layer(P,!R.sum);layer(M,R.sum);box.scrollTop=live?y:R.sum?0:PLACE.get(S.sel)||0}
const layer=(e,on)=>{e.classList.toggle('off',!on);e.inert=!on;e.style.top=''};
/* one text is replaced by the other in the same instant, then settles; there is never a moment with both or with none */
const wash=(e,y=0)=>move(e,[{opacity:.45,transform:y?'translateY('+y+'px)':'none'},{opacity:1,transform:'none'}],150);
function peek(on){const box=$('.read');if(!box||!$('#view button')||on===R.sum)return;const P=$('.post',box),M=$('.sum',box),y0=box.scrollTop;if(on)PLACE.set(S.sel,y0);R.sum=on;layer(P,!on);layer(M,on);box.classList.toggle('sm',on);box.scrollTop=on?0:PLACE.get(S.sel)||0;
 const v=box.getBoundingClientRect();let k=0;for(const p of(on?M:P).children){const r=p.getBoundingClientRect();if(r.bottom>v.top&&r.top<v.bottom)move(p,[{opacity:.45,transform:'translateY('+(on?8:-Math.min(5*k++,30))+'px)'},{opacity:1,transform:'none'}],200)}press($('#view'),on?'sum':'post');slide();edge(box)}

/* ---------- the reply. One text is the reply: it is what the field holds, what is copied and what is posted. The AI's and everything else the user wrote can be looked at, which changes nothing, and "Use this" makes one of them the reply. */
const keep=(p,wait)=>R.lost?merge(R.lost.t,p):save('targets/'+S.sel,p,wait);
const mineNow=()=>own(sel(),S.sel),will=t=>edited(t)?'mine':'ai',textOf=(t,v)=>v==='ai'?t.draft??'':v==='old'?mineNow()[1+R.n]??'':mineNow()[0]??'';
const shown=()=>$('#reply')?.value??words(sel()),copied=()=>LAST?.id===S.sel&&LAST.text===shown();
/* an agent changed the suggestion while somebody looked at the older one: what they see is what counts */
function hold(){const t=sel(),v=shown();R.newer=false;if(v!==words(t))keep({reply:v===t.draft?null:v,learned:false})}
/* a new field each time: the browser keeps its undo history per field, and one person's words must never come back in another's reply */
function field(){const t=sel(),old=$('#reply'),r=old.cloneNode(false),open=st(t)==='todo';r.inert=false;r.style.height='';r.value=R.seen=words(t);r.readOnly=!open;r.placeholder=open?'Nothing to post yet. Write your reply here.':'No reply was saved.';old.replaceWith(r);scale();grow(r);r.scrollTop=0;return r}
/* the same words with what the other version does not have marked; nothing is inserted, so no word moves */
const marks=(x,y)=>diff(x,y).replace(/<del>.*?<\/del>/gs,'');
function compare(t){const p=will(t),o=p==='mine'?'ai':'mine',a=textOf(t,p),b=textOf(t,o),w=s=>new Set(s.toLowerCase().match(/[\p{L}\p{N}]+/gu)||[]),A=w(a),B=w(b);let n=0;A.forEach(x=>B.has(x)&&n++);const far=2*n/(A.size+B.size||1)<.45;
 return'<div class="now">'+(far?esc(a):marks(b,a))+'</div><div class="was"><small>'+(o==='ai'?'The AI wrote':'You wrote')+(far?'. Rewritten, so no words are marked.':'')+'</small>'+(far?esc(b):marks(a,b))+'</div>'}
/* the paper shows the reply, or a still copy of another text exactly over it */
function paint(h0,soft){const c=$('#chg'),r=$('#reply'),t=sel(),n=mineNow().length;if(!c)return;if(!n||R.view===will(t)||R.view==='old'&&R.n>n-2)R.view=null;const on=!!R.view,cmp=R.view==='cmp',h=!on?'':cmp?compare(t):'<div class="now">'+esc(textOf(t,R.view))+'</div>',y=r.scrollTop;
 if(on&&c.dataset.h!==h){c.dataset.h=h;c.innerHTML=h}if(on&&document.activeElement===r)r.blur();$('.paper').classList.toggle('alt',on);c.inert=!on;r.inert=on;c.classList.toggle('cmp',cmp);c.setAttribute('aria-label',cmp?'What is different':R.view==='ai'?'The AI’s version':'Your other version');if(on)c.scrollTop=cmp&&y>30?y:0;whose();asked();prime();if(!$('#copy'))gauge();ease();few();if(h0)glide(h0);if(soft)wash(on?c:r);edges()}
/* the words come first: where the window is too low for both, the reasons wait until the reply is open again */
function ease(){const f=$('#ffb'),p=$('.paper'),c=R.view?$('#chg'):$('#reply');p.getAnimations().forEach(a=>a.id==='glide'&&a.cancel());f.classList.remove('away');f.classList.toggle('away',(!!R.view||st(sel())==='done')&&c.scrollHeight>c.clientHeight+4)}
function see(v){const h=$('.paper').offsetHeight,n=mineNow().length-1;R.n=v==='old'&&R.view==='old'?(R.n+1)%n:0;R.view=v;tuck(false);paint(h,true)}
/* back to the reply, with the caret where somebody pressed */
function writeAt(at){const h=$('.paper').offsetHeight,r=$('#reply');R.view=null;paint(h);if(st(sel())!=='todo')return;tuck(false);r.focus({preventScroll:true});r.setSelectionRange(at,at)}
function whose(){const e=$('#ver'),t=sel(),n=mineNow().length,p=will(t),looks=R.view&&R.view!=='cmp',k=n?'v'+n:R.newer?'newer':'ai';if(e.dataset.k!==k){e.dataset.k=k;e.innerHTML=n?two('ver','Which version to look at',[['ai','AI’s'],['mine','Yours'],...(n>1?[['old','Earlier']]:[])],looks?R.view:p):'<span>Written by AI</span>'+(k==='newer'?'<button class="t" data-a="newer">Show the newer one</button>':'');slide(1)}else if(n){press(e,looks?R.view:p);slide()}
 if(n>2)$('[data-v=old]',e).textContent='Earlier '+(R.view==='old'?R.n+1+' of ':'')+(n-1);
 const c=$('#cmp'),u=$('#use');c.hidden=!n||looks;c.setAttribute('aria-pressed',R.view==='cmp');u.hidden=!looks||st(t)==='skipped';u.textContent=st(t)==='done'?'I posted this':'Use this';$('.talk .sheet').classList.toggle('mine',!looks&&p==='mine');$('.hint').hidden=st(t)!=='todo'||looks||n>1;Proof.draw()}
/* the paper changes height without a jump */
function glide(h0,d=180){const p=$('.paper');p.getAnimations().forEach(a=>a.id==='glide'&&a.cancel());const h=p.offsetHeight;if(!h0||wide()||Math.abs(h-h0)<3)return;const k=x=>({height:x+'px',minHeight:'0',maxHeight:'none',flex:'none'}),a=move(p,[k(h0),k(h)],d,{fill:'none'});a.id='glide';a.onfinish=edges}
/* below 1180px a post that needs the room gets it: the reply rests as its first lines and the actions. Pressing the reply opens it, pressing the post puts it back. */
function tuck(on){const s=$('.talk .sheet'),b=$('#tuck');if(!s||s.classList.contains('tuck')===on)return;const h=$('.paper').offsetHeight;if(on)document.activeElement?.blur();s.classList.toggle('tuck',on);b.setAttribute('aria-expanded',!on);b.setAttribute('aria-label',on?'Show the whole reply':'More room for the post');if(on)$('#reply').scrollTop=$('#chg').scrollTop=0;few();glide(h);edges()}
/* the resting reply: three whole lines, two or one where the window is low, and more where the post leaves room */
function few(){const s=$('.talk .sheet.tuck'),r=$('#reply');if(!s||wide())return;const set=v=>s.style.setProperty('--tuck',v+'px'),c=getComputedStyle(r),l=parseFloat(c.lineHeight),p=parseFloat(c.paddingTop),box=$('.read'),x=$(R.sum?'.sum':'.post',box),b=getComputedStyle(box);set(0);const all=Math.max(1,Math.round((r.scrollHeight-p-parseFloat(c.paddingBottom))/l)),k=Math.min(all,body.matches('.tiny')?1:body.matches('.low')?2:3);set(p+k*l+6);const free=box.clientHeight-x.offsetHeight-parseFloat(b.paddingTop)-parseFloat(b.paddingBottom);set(p+Math.min(all,k+Math.max(0,Math.floor(free/l)))*l+6)}
/* X counts links as 23 and wide characters as two, docs.x.com; some accounts may write more. LinkedIn does not publish its limit for comments; 1,250 is where the box stops. */
const LIM={x:280,linkedin:1250},weigh=(s,pl)=>pl==='linkedin'?s.length:[...s.replace(/https?:\/\/\S+/g,'x'.repeat(23)).replace(/\p{Extended_Pictographic}(\u200d\p{Extended_Pictographic}|[\ufe0f\u{1f3fb}-\u{1f3ff}])*/gu,'xx')].reduce((n,c)=>{const p=c.codePointAt(0);return n+(p<=4351||p>=8192&&p<=8205||p>=8208&&p<=8223||p>=8242&&p<=8247?1:2)},0);
/* the line above the actions: which text they act on, what was copied before, and the length near the limit */
function gauge(){const e=$('#len'),t=sel(),s=st(t),l=LIM[t.plat],n=l-weigh(shown().trim(),t.plat),a=[],looks=R.view&&R.view!=='cmp';
 if(looks&&s!=='skipped')a.push(s==='done'?'Not the text saved as posted':(edited(t)?'Yours':'The AI’s')+' will be posted, not this one');else if(s==='todo'&&stale(t,S.sel))a.push('You copied an earlier text');
 const over=s==='todo'&&n<0;if(s==='todo'&&n<=l*.1)a.push(over?nf(-n)+' over '+nf(l):n+'<i> character'+(n===1?'':'s')+'</i> left');const h=a.length?'<span'+(over?' class="over" title="'+(t.plat==='linkedin'?'LinkedIn comments usually stop at ':'X posts usually stop at ')+nf(l)+'"':'')+'>'+a.at(-1)+'</span>':'';if(e.dataset.h!==h){e.dataset.h=h;e.innerHTML=h;squeeze()}}
/* where the line is too narrow for everything, its longest words get shorter; no button leaves. Where things stand is asked of the layout, so a button that is still sliding in does not count as too wide. */
function squeeze(){const s=$('.talk .strip'),e=$('#len');if(!s)return;const c=['t1','t2','t3','t4'];s.classList.remove(...c);for(const x of c){if(Math.max(...[...s.children].map(x=>x.offsetLeft+x.offsetWidth))-s.offsetLeft<=s.clientWidth+1&&e.scrollWidth<=e.clientWidth+1)break;s.classList.add(x)}}
const SHORT={'Not true about me':'Not true','Pointless question':'Bad question'},chip=(a,k,on,w)=>'<button data-a="'+a+'" data-k="'+k+'" data-v="'+w+'" aria-pressed="'+(on||[]).includes(w)+'">'+(SHORT[w]||w)+'</button>';
/* the same question for a reply that was changed and for a person who was skipped; every reason stays where it is */
const fbHTML=(t,k=st(t)==='skipped'?'post':'reply',fb=t.fb||{})=>{const q=k==='post'?'Why did you skip this one?':'What was wrong with the AI’s version?';return'<p id="fbq"><span>'+q+'</span><span class="ok" role="status"></span></p><div class="chips" role="group" aria-label="'+q+'">'+WHY[k].map(w=>chip('fb',k,fb[k],w)).join('')+(k==='reply'?'<button data-a="say" aria-expanded="'+!!fb.note+'">Other</button>':'')+'</div>'+(k==='reply'?'<textarea id="note" data-i="note" rows="1" aria-label="In your own words" placeholder="In your own words">'+esc(fb.note||'')+'</textarea>':'')};
/* the question turns into a receipt once a reason is really saved */
function receipt(now){const q=$('#fbq'),t=sel(),fb=t?.fb,k=st(t||{})==='skipped'?'post':'reply',has=!!(fb?.[k]?.length||k==='reply'&&fb?.note?.trim()),p='targets/'+S.sel;if(!q)return;const on=has&&(q.classList.contains('ok')||now||!pend.has(p)&&!busy.has(p));if(on)$('.ok',q).textContent=t.learned?'Your agent has read this':'Your agent reads this before its next replies';if(q.classList.contains('ok')!==on){q.classList.toggle('ok',on);wash(q)}}
const saved=path=>{if(S.view==='replies'&&path==='targets/'+S.sel)receipt(true)};
/* opens under the text after the first real change; it never takes the caret and asks for nothing */
function ask(on){if(R.ask===on)return;R.ask=on;asked();if(on)move($('#ask'),[{opacity:0,transform:'translateX(10px)'},{opacity:1,transform:'none'}],260)}
/* a single line until somebody wants it: the button names the reasons that were given. While the reply is being written its text has the room. */
function asked(){const b=$('#ask'),f=$('#ffb'),t=sel();if(!b||!t)return;const skip=st(t)==='skipped',looks=R.view&&R.view!=='cmp',on=skip||R.ask&&R.open&&!looks,fb=t.fb?.reply||[],n=fb.length+(t.fb?.note?.trim()?1:0),l=n?(SHORT[fb[0]]||fb[0]||'Your words')+(n>1?' +'+(n-1):''):'';b.hidden=skip||!R.ask||looks;if(b.dataset.l!==l){b.dataset.l=l;b.innerHTML='<span>'+(l?esc(l):'Tell <i>the AI </i>why')+'</span><u aria-hidden="true">Why</u>'}b.classList.toggle('has',n>0);b.setAttribute('aria-expanded',on);f.classList.toggle('on',on);f.firstElementChild.inert=!on;edges();squeeze()}
function actsHTML(t){const s=st(t);
 if(R.lost)return'<span class="say">An agent removed this post.</span><button class="go" data-a="keepit">Keep it</button><button class="pale" data-a="lostnext">Next</button>';
 if(s==='done')return'<span class="say">Posted'+(t.doneAt?' '+esc(day(t.doneAt.slice(0,10),{low:1,short:1})):'')+'</span><button class="pale last" data-a="todo">Bring back</button><input data-i="url" id="url" type="url" placeholder="Paste a link to your reply" aria-label="Link to your reply, to follow its numbers" value="'+esc(t.replyUrl||'')+'">';
 if(s==='skipped')return'<span class="say">Skipped</span><button class="pale last" data-a="todo">Bring back</button>';
 const off=!shown().trim(),c=!off&&copied(),x=off?' aria-disabled="true"':'';return'<a class="'+(c?'pale did':'go')+'" id="copy" data-a="copy" href="'+link(t.url)+'"'+x+' target="_blank" rel="noopener"><span class="lab" aria-live="polite"><span>Copy and open</span><span><svg width="15" height="15" viewBox="0 0 15 15" aria-hidden="true"><path d="M2 8l4 4 7-9" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/></svg>Copied</span></span><kbd>C</kbd></a><button class="'+(c?'go':'pale')+'" id="done" data-a="done"'+x+'><span class="tx">Mark posted</span><kbd>D</kbd></button><button class="pale last" data-a="skip"><span class="tx">Skip</span><kbd>S</kbd></button>'}
/* the dark fill moves to the next step and nothing else does; editing after a copy moves it back, and an empty reply offers neither */
function prime(){const a=$('#copy'),b=$('#done');if(!a||!b||!sel())return;const off=!shown().trim(),c=!off&&copied(),l=$('.lab>span',a),x=R.view&&R.view!=='cmp'?edited(sel())?'Copy yours':'Copy the AI’s':'Copy and open';if(l.textContent!==x)l.textContent=x;for(const e of[a,b])off?e.setAttribute('aria-disabled','true'):e.removeAttribute('aria-disabled');a.className=c?'pale did':'go';b.className=c?'go':'pale';gauge()}
/* nothing to post: the line in the empty reply says so, and stirs when somebody tries */
function blank(type){if(type)writeAt(0);move($('.paper'),[{transform:'translateX(0)'},{transform:'translateX(5px)',offset:.3},{transform:'none'}],200)}
function acts(){const a=$('#acts'),t=sel();if(!a||!t)return;a.innerHTML=R.acts=actsHTML(t);edges();requestAnimationFrame(fit)}
function grow(e){if(!e||CSS.supports('field-sizing','content'))return;const x=e.id==='reply'?e.parentElement:e;x.style.height='auto';if(e.id==='reply')e.style.height='0';const h=e.scrollHeight;e.style.height=e.id==='reply'?'':h+'px';x.style.height=h+'px'}
function light(){const g=Gel($('.gel canvas'));gel=g.ok?g:null;if(!gel)$('.gel canvas').remove();const s=$('.gel');s.onpointerenter=()=>gel?.hot(1);s.onpointerleave=()=>gel?.hot(0);requestAnimationFrame(fit)}
/* another person: the card stays where it is, only the words and its height change */
function talk(){const t=sel();if(!t)return;let first=false;if(!$('.talk')){first=true;stage.innerHTML=talkHTML();light();trouble(trouble.t||'');const o=new ResizeObserver(edges);o.observe($('.read'));o.observe($('.paper'));let y=null;const w=$('#whose');w.onpointerdown=e=>y=e.clientY;w.onpointerup=e=>{if(y!=null&&!wide()&&Math.abs(e.clientY-y)>24)tuck(e.clientY>y);y=null}}
 const h=first?0:$('.paper').offsetHeight,m=mineNow().length>0,fb=t.fb||{},f=$('#ffb');R.last=R.lost?null:{id:S.sel,t};since=performance.now();$('.sheet').classList.remove('tuck');them();R.newer=false;R.view=null;Proof.hide();if($('.ks'))Key.close(false);field();f.style.transition='none';requestAnimationFrame(()=>f.style.transition='');
 R.say=!!fb.note;$('.fb').innerHTML=fbHTML(t);$('.fb').classList.toggle('say',R.say);R.ask=(fb.reply||[]).length>0||!!fb.note||st(t)==='todo'&&m;R.open=false;asked();receipt();acts();paint();
 if(!wide()){const b=$('.read');tuck(b.scrollHeight>b.clientHeight+12)}
 if(!first){glide(h);wash($('.who'));wash($('.read'));wash($('#reply'))}edges()}
/* an agent, or this page on another device, changed the open post. Their text updates in place. The reply changes only while nobody is in it. */
function live(){const t=sel(),r=$('#reply');if(!r)return talk();const inside=document.activeElement===r,note=$('#note');them(true);if(!inside&&!!note!==(st(t)!=='skipped'))return talk();
 if(r.value!==words(t)){if(inside){if(!edited(t))R.newer=r.value===R.seen;if(!R.newer)keep({reply:r.value===t.draft?null:r.value,learned:false},700)}else{r.value=R.seen=words(t);grow(r);wash(r)}}
 if(!inside)r.readOnly=st(t)!=='todo';if(note&&document.activeElement!==note&&note.value!==(t.fb?.note||''))note.value=t.fb?.note||'';$$('.fb [data-a=fb]').forEach(b=>b.setAttribute('aria-pressed',(t.fb?.[b.dataset.k]||[]).includes(b.dataset.v)));
 receipt();R.last={id:S.sel,t};if(document.activeElement?.id!=='url'&&R.acts!==actsHTML(t))acts();paint()}
/* deleted by an agent while the words here are worth keeping */
function lose(){const r=$('#reply');if(!r||!R.last||R.last.id!==S.sel||!own(R.last.t,S.sel).length&&document.activeElement!==r)return false;const path='targets/'+S.sel;clearTimeout(timers[path]);pend.delete(path);const v=r.value;R.lost={id:S.sel,t:{...R.last.t,reply:v===R.last.t.draft?null:v}};acts();return true}
function fresh(){Object.assign(R,{view:null,sum:false,ask:false,open:false,say:false,newer:false,lost:null})}
/* somebody opens a person by hand: a message about another one, and its Undo, would look as if it belonged here */
function go(id,dir){if(!id)return;hush();const same=theDay();S.sel=id;S.fin=false;S.finDay=null;fresh();mode('home');if(theDay()!==same){tint();count();drawQueue()}else current();talk()}

function finale(d){fresh();Proof.hide();S.fin=true;S.finDay=d;S.sel=null;gel=null;const a=ofDay(d),r=a.filter(x=>st(x.t)==='done').length,k=a.filter(x=>st(x.t)==='skipped').length,nx=[...new Set(all().map(x=>x.t.day))].find(x=>left(x));
 stage.innerHTML='<div class="fin"><h1>'+(d===today()?'Done for today':'Done')+'</h1><p>'+(a.length?r+' posted, '+k+' skipped':'The agent adds new posts here.')+'</p>'+(nx?'<button class="btn" data-a="next" data-v="'+nx+'">Go on with '+esc(day(nx,{low:1}))+', '+left(nx)+' left</button>':'')+SLOT+'</div>';mode('fin');current();
 [...$('.fin').children].forEach((e,i)=>!e.matches('.slot')&&move(e,[{transform:'translateY(24px)',opacity:0},{transform:'none',opacity:1}],700,{delay:240+i*70}));setTimeout(()=>{bloom?.hit(0,1.2);wake(3000)},calm.matches?0:520)}
const guideAgain=()=>{const y=stage.scrollTop;stage.innerHTML=guideHTML();$$('textarea',stage).forEach(grow);Key.ready();stage.scrollTop=y};
const nextTodo=(d,from)=>{const a=ofDay(d),i=a.findIndex(x=>x.id===from);return(a.slice(i+1).find(x=>st(x.t)==='todo')||a.find(x=>st(x.t)==='todo'))?.id};
function mark(to){const id=S.sel,t=sel();if(!t||st(t)===to)return;if(to!=='todo'&&(to==='done'||edited(t)||R.newer))hold();if(to==='done'&&!words(t).trim())return blank();
 const d=t.day,i=ofDay(d).findIndex(x=>x.id===id),was={status:st(t),doneAt:t.doneAt||null},now=words(t),sent=COPY.get(id)?.trim()?COPY.get(id):now,other=to==='done'&&sent!==now,b=$('#done')?.getBoundingClientRect(),g=$('.talk .gel').getBoundingClientRect(),sh=$('.talk .sheet').getBoundingClientRect();document.activeElement?.blur();
 /* what goes on record is what left this page: the text last copied for this person. Anything written after that is set aside and offered. */
 if(other){was.reply=t.reply??null;was.mine=aside(t,id)}save('targets/'+id,{status:to,doneAt:to==='todo'?null:new Date().toISOString(),...(other?swap(t,id,sent):{})});if(other)unleft(id);
 const back=()=>{save('targets/'+id,was);if(S.view!=='replies'){S.view='replies';navi()}S.fin=false;S.finDay=null;S.sel=id;fresh();mode('home');drawQueue();tint();count();talk()};
 if(to==='todo'){drawQueue(1);tint();count();return talk()}
 const nx=nextTodo(d,id),link=to==='done'&&nx&&b;hush();if(link)bloom?.hold(i,true);if(nx){S.sel=nx;fresh();talk()}else finale(d);
 undo=back;if(to==='done')toast(other?' marked as posted with the text you copied, not the later one.':' marked as posted.',true,other?['I posted the later one',()=>{save('targets/'+id,swap(t,id,now));if(S.view==='replies'&&S.sel===id&&!S.fin)talk()}]:null,t.name);else skipped(id);drawQueue();current();bloom?.set(ofDay(d).map(x=>look(x.t,x.id)));if(nx)count();wake(1600);
 if(link)thread(small()?g.top-4:g.top+g.height/2,where(i),wide()?sh.left-(parseFloat(getComputedStyle($('.talk')).columnGap)||56)/2:small()?7:stage.getBoundingClientRect().left+15,9,()=>{bloom?.hold(i,false);bloom?.hit(i,.8);wake(1400)})}
/* skipping happens at once; the reason can follow, here or later in the skipped post */
function skipped(id){const t=T.get(id);toast(' skipped.',true,null,t.name,'why','<em>Why?</em><div class="chips" role="group" aria-label="Why skip?">'+WHY.post.map(w=>chip('why',id,t.fb?.post,w)).join('')+'</div>')}
/* on Replies a message gets a line of its own under the post, so it never covers anything; elsewhere it floats */
let tt,extra=null;function toast(m,u=true,x=null,name='',k='',more=''){extra=x?.[1];const s=$('#slot'),e=s?s.firstElementChild:$('#toast'),was=!s&&!e.hidden;if(!u)undo=null;e.innerHTML='<span>'+(name?'<b>'+esc(name)+'</b>':'')+esc(m)+'</span>'+more+(u?'<button data-a="undo">Undo</button>':'')+(x?'<button data-a="extra">'+esc(x[0])+'</button>':'');clearTimeout(tt);tt=setTimeout(fade,k==='why'?9000:7000);if(s){s.dataset.k=k;s.classList.add('on');return}e.hidden=false;if(!was)move(e,[{transform:'translateY(-90px)'},{transform:'none'}],560,{easing:EASE.pop})}
const fade=()=>{if($('#slot:is(:hover,:focus-within),#toast:is(:hover,:focus-within)')){tt=setTimeout(fade,2000);return}hush()};
function hush(){undo=null;clearTimeout(tt);$('#slot')?.classList.remove('on');const e=$('#toast');if(e.hidden)return;const a=move(e,[{transform:'none'},{transform:'translateY(-90px)'}],220,{easing:EASE.in});a.onfinish=()=>e.hidden=true}

/* ---------- guide */
const setG=(k,v,wait=700)=>{save('guide/main',{[k]:v,by:'me',updated:today(),...(G.log?.[k]?{log:{[k]:null}}:{})},wait);$('#c-'+k)?.remove()};
/* agents change the guide through MCP; every change says who, why, and can be undone */
const chg=(k,l)=>{const c=G.log?.[k];return c?'<p class="chg" id="c-'+k+'">'+(l?l+' changed':'Changed')+' by '+esc(agentName(c.by))+' '+esc(day(c.at.slice(0,10),{low:1,short:1}))+(l?', was '+nf(c.was):'')+(c.why?'. '+esc(c.why.replace(/\.$/,''))+'.':'.')+' <button class="t" data-a="gundo" data-v="'+k+'">Undo</button></p>':''};
const area=(k,l,ph='')=>'<div class="f"><label for="g-'+k+'">'+l+'</label>'+chg(k)+'<textarea id="g-'+k+'" rows="1" data-i="guide" data-k="'+k+'" placeholder="'+ph+'">'+esc(G[k])+'</textarea></div>';
const NAME={topics:'Topics',skip:'Leave out',facts:'True things about me'},itemHTML=(k,v)=>'<textarea rows="1" data-i="item" aria-label="'+NAME[k]+'" placeholder="Add one more">'+esc(v)+'</textarea>';
const items=k=>'<div class="f"><h3>'+NAME[k]+'</h3>'+chg(k)+'<div class="li" data-k="'+k+'">'+[...(G[k]||'').split('\n').filter(x=>x.trim()),''].map(v=>itemHTML(k,v)).join('')+'</div></div>';
const lessons=k=>[...L.entries()].filter(([,l])=>l.kind===k).sort((a,b)=>(a[1].at||'').localeCompare(b[1].at||'')||a[0].localeCompare(b[0])).map(([id,l])=>'<div class="les'+(l.on?'':' off')+'"><div><textarea rows="1" data-i="lesson" data-id="'+esc(id)+'" aria-label="Lesson" placeholder="What should the agent do differently?">'+esc(l.text)+'</textarea>'+(l.why?'<p>'+esc(l.why)+'</p>':'')+'</div><button class="sw" role="switch" aria-checked="'+!!l.on+'" aria-label="Use this lesson" data-a="lon" data-v="'+esc(id)+'"></button></div>').join('')+'<button class="t" data-a="ladd" data-v="'+k+'">Add a lesson</button>';
function heard(){const u=unread();return u.length?'<section class="heard"><h2>Waiting for the agent to learn</h2><ul>'+u.map(({id,t})=>'<li><b>'+esc(t.name)+'</b><div>'+esc([...(t.fb?.post||[]),...(t.fb?.reply||[])].join(', '))+(t.fb?.note?'<p>'+esc(t.fb.note)+'</p>':'')+(edited(t)?'<p class="mut">'+diff(t.draft,unfix(t.reply,t.proof?.fixes))+'</p>':'')+'</div><button class="t" data-a="goto" data-v="'+esc(id)+'">Open</button></li>').join('')+'</ul></section>':''}
function guideHTML(){if(!G)return'<div class="page"><p class="line">The guide is empty.</p></div>';const n=(k,l)=>'<input type="text" inputmode="numeric" data-i="gnum" data-k="'+k+'" aria-label="'+l+'" value="'+nf(G[k])+'" size="'+Math.max(1,nf(G[k]).length)+'">';
 return'<div class="page"><h1 class="line">Each day, find '+n('x','Posts on X')+' posts on X and '+n('linkedin','Posts on LinkedIn')+' on LinkedIn, from people with '+n('min','Fewest followers')+' to '+n('max','Most followers')+' followers.</h1><p class="live">Agents load this live through MCP before every run. They can change it too, and you can undo it. Last changed by '+(G.by==='me'?'you':esc(agentName(G.by)))+' '+esc(day(G.updated,{low:1}))+'.</p>'+chg('x','Posts on X')+chg('linkedin','Posts on LinkedIn')+chg('min','Fewest followers')+chg('max','Most followers')+'<div class="cols"><div>'+area('who','Who to reply to')+items('topics')+items('skip')+'<div class="f"><h3>Lessons about finding</h3><div id="les-find">'+lessons('find')+'</div></div></div><div>'+area('voice','How I reply')+area('own','How I write posts','For example: how they open, how long they are, what I never do')+items('facts')+'<div class="f"><h3>Lessons about writing</h3><div id="les-write">'+lessons('write')+'</div></div></div></div>'+Key.guideHTML()+heard()+'</div>'}

/* ---------- my posts */
const shownPosts=()=>[...Q.entries()].filter(([,p])=>p.kind===S.kind&&S.on[p.plat]);
let pts=[];
function sea(){const ps=shownPosts().filter(([,p])=>p.date&&snap(p).views!=null).sort((a,b)=>a[1].date.localeCompare(b[1].date));if(ps.length<2){pts=[];return''}
 const W=Math.max(300,stage.clientWidth>1128?1048:stage.clientWidth-(small()?40:80)),H=small()?250:330,l=46,b=30,tm=s=>+new Date(s+'T12:00'),t0=tm(ps[0][1].date)-864e5*6,t1=tm(ps.at(-1)[1].date)+864e5*6,mx=Math.log10(Math.max(100,...ps.map(([,p])=>snap(p).views))*1.25),Y=v=>H-b-Math.log10(Math.max(1,v))/mx*(H-b-14),X=d=>l+(tm(d)-t0)/(t1-t0)*(W-l-12);let h='';
 for(const v of[1,10,100,1000,10000])if(Math.log10(v)<mx)h+='<line x1="'+l+'" x2="'+W+'" y1="'+Y(v)+'" y2="'+Y(v)+'" stroke="var(--faint)"/><text x="'+(l-10)+'" y="'+(Y(v)+4)+'" text-anchor="end">'+nf(v)+'</text>';
 let m=new Date(t0);m=new Date(m.getFullYear(),m.getMonth()+1,1);const step=Math.ceil((t1-t0)/2.63e9/(W/76));for(let i=0;+m<t1;i++,m=new Date(m.getFullYear(),m.getMonth()+1,1))if(i%step===0){const x=l+(m-t0)/(t1-t0)*(W-l-12);if(x<W-26)h+='<text x="'+x+'" y="'+(H-6)+'" text-anchor="middle">'+m.toLocaleDateString('en-GB',{month:'short'})+(m.getMonth()===0||i===0?' '+m.getFullYear():'')+'</text>'}
 pts=ps.map(([id,p])=>({id,p,x:X(p.date),y:Y(snap(p).views),r:4+Math.sqrt(snap(p).eng||0)*2.7}));
 h+=[...pts].sort((a,b)=>b.r-a.r).map(o=>'<circle class="o" data-id="'+esc(o.id)+'" cx="'+o.x.toFixed(1)+'" cy="'+o.y.toFixed(1)+'" r="'+o.r.toFixed(1)+'" fill="url(#b-'+o.p.plat+')"/>').join('')+'<circle class="ring" id="ring" r="0"/>';
 const gr=(k,c)=>'<radialGradient id="b-'+k+'" cx=".36" cy=".30" r=".8"><stop offset="0" stop-color="color-mix(in srgb,var(--'+c+') 58%,white)"/><stop offset=".5" stop-color="var(--'+c+')"/><stop offset="1" stop-color="var(--'+c+')"/></radialGradient>';
 return'<figure class="sea"><svg viewBox="0 0 '+W+' '+H+'" role="img" aria-label="Each post by date and views. The same numbers are in the list below."><defs>'+gr('x','x')+gr('linkedin','li')+'</defs>'+h+'</svg></figure>'}
function ring(id,go){const o=pts.find(p=>p.id===id),r=$('#ring');if(!r)return;if(!o){r.setAttribute('r',0);return}r.setAttribute('cx',o.x);r.setAttribute('cy',o.y);r.setAttribute('r',o.r+4)}
function rise(){pts.slice().sort((a,b)=>a.x-b.x).forEach((o,i,a)=>{const e=$('.o[data-id="'+CSS.escape(o.id)+'"]');move(e,[{transform:'translateY('+(60+o.y*.12)+'px) scale(0)'},{transform:'none'}],760,{easing:EASE.pop,delay:i/a.length*420})})}
function more(p,id){const ss=(p.snaps||[]).slice().sort((a,b)=>b.d.localeCompare(a.d)),c=[['views','Views'],['eng','Engagement'],['likes','Likes'],['replies','Replies'],['reposts','Reposts'],['saves','Saves']].filter(([k])=>ss.some(s=>s[k]!=null));
 return'<p>'+esc(p.text||p.url)+'</p>'+(p.url?'<a class="t" href="'+link(p.url)+'" target="_blank" rel="noopener">Open on '+SITE[p.plat]+'</a>':'<div class="nolink"><input type="url" data-i="plink" data-id="'+esc(id)+'" placeholder="Paste the link, or let the agent find it" aria-label="Link to this post">'+(N.has(p.draft)?'<button class="t" data-a="pback" data-v="'+esc(id)+'">Move back to drafts</button>':'')+'</div>')+(ss.length?'<div class="tw"><table><tr><th>Counted</th>'+c.map(x=>'<th>'+x[1]+'</th>').join('')+'</tr>'+ss.map((s,i)=>'<tr><td>'+esc(day(s.d,{short:1}))+'</td>'+c.map(([k])=>{const pr=ss[i+1]?.[k],g=pr!=null&&s[k]!=null?s[k]-pr:0;return'<td>'+nf(s[k])+(g>0?' <span class="mut">+'+nf(g)+'</span>':'')+'</td>'}).join('')+'</tr>').join('')+'</table></div>':'<p class="mut sm">No numbers yet. The agent adds them.</p>')}
function postList(){const f={date:p=>p.date||'9',views:p=>snap(p).views??-1,eng:p=>snap(p).eng??-1}[S.sort],ps=shownPosts().sort((a,b)=>{const x=f(a[1]),y=f(b[1]);return x<y?1:x>y?-1:0});const i=ps.findIndex(([id])=>id===S.row);if(i>=S.more)S.more=i+10;
 if(!ps.length)return'<p class="mut">Nothing here yet.</p>';const h=(k,l,c)=>'<button class="'+c+'" data-a="sort" data-v="'+k+'" aria-pressed="'+(S.sort===k)+'">'+l+'</button>';
 return'<div class="hd"><span>'+ps.length+(S.kind==='post'?' posts':' replies')+'</span>'+h('date','Newest','n')+h('views','Views','n')+h('eng','Engagement','n hm')+'</div>'+ps.slice(0,S.more).map(([id,p])=>{const s=snap(p),o=S.row===id;return'<div class="item" data-id="'+esc(id)+'"><button class="p" data-a="row" data-v="'+esc(id)+'" aria-expanded="'+o+'"><span><i style="background:var(--'+(p.plat==='x'?'x':'li')+')" role="img" aria-label="'+SITE[p.plat]+'"></i><b>'+esc(p.text||p.url)+'</b>'+(p.url?'':'<em>Looking for the link</em>')+'</span><span class="n mut">'+esc(day(p.date,{short:1}))+'</span><span class="n">'+(s.views==null?'':nf(s.views))+'</span><span class="n hm">'+nf(s.eng)+'</span></button><div class="fold'+(o?' on':'')+'"><div>'+(o?'<div class="more">'+more(p,id)+'</div>':'')+'</div></div></div>'}).join('')+(ps.length>S.more?'<button class="t" data-a="more">Show more</button>':'')}
function postsHTML(){const k=(v,l)=>'<button data-a="kind" data-v="'+v+'" aria-pressed="'+(S.kind===v)+'">'+l+'</button>',s=(v,c)=>'<button data-a="site" data-v="'+v+'" aria-pressed="'+S.on[v]+'"><i style="background:var(--'+c+')"></i>'+SITE[v]+'</button>',ds=[...Q.values()].flatMap(p=>(p.snaps||[]).map(x=>x.d)).sort();
 return'<div class="page"><div class="top"><h1>My posts</h1><form class="add" data-f="add"><input name="url" type="url" required placeholder="Link to a post" aria-label="Link to a post on X or LinkedIn"><button>Add</button></form></div><div class="keys">'+k('post','Posts')+k('reply','My replies')+'<span class="gap"></span>'+s('x','x')+s('linkedin','li')+'</div><div id="sea">'+sea()+'</div><p class="mut sm" style="margin:-20px 0 26px">Higher means more views, bigger means more engagement.'+(ds.length?' Counted '+esc(day(ds.at(-1),{low:1}))+'.':'')+'</p><div id="plist">'+postList()+'</div></div>'}
function openRow(id,scroll){const was=S.row;S.row=was===id&&!scroll?null:id;const set=(k,o)=>{const e=$('.item[data-id="'+CSS.escape(k)+'"]');if(!e)return false;$('.p',e).setAttribute('aria-expanded',o);const f=$('.fold',e);if(o)f.firstChild.innerHTML='<div class="more">'+more(Q.get(k),k)+'</div>';f.offsetHeight;f.classList.toggle('on',o);return true};
 if(was&&was!==S.row||!S.row)set(was,false);if(S.row&&!set(S.row,true)){$('#plist').innerHTML=postList()}ring(S.row);if(scroll)$('.item[data-id="'+CSS.escape(id)+'"]')?.scrollIntoView({block:'center',behavior:calm.matches?'auto':'smooth'})}

/* ---------- screens */
function navi(quick){$$('#nav button').forEach(b=>b.dataset.v===S.view?b.setAttribute('aria-current','page'):b.removeAttribute('aria-current'));const b=$('#nav [aria-current]');flow($('#navi'),{p:b.offsetLeft,s:b.offsetWidth},'x',quick)}
function render(dir=0){navi(!dir);body.classList.remove('qopen');queue.hidden=S.view!=='replies'&&S.view!=='drafts';count();tint();
 if(S.view==='replies'){fresh();if(!sel())S.sel=nextTodo(last())||null;stage.innerHTML='';gel=null;if(S.sel){S.fin=false;S.finDay=null;mode('home');drawQueue(1);talk()}else if(last()){drawQueue(1);finale(last())}else{mode('home');stage.innerHTML='<p class="load">No posts yet. The agent adds them here.</p>'}count()}
 else if(S.view==='drafts')renderDrafts(dir);
 else{gel=null;mode('mark');stage.innerHTML=S.view==='guide'?guideHTML():postsHTML();stage.scrollTop=0;$$('textarea',stage).forEach(grow);Key.ready();if(dir)[...$('.page').children].slice(0,6).forEach((e,i)=>move(e,[{transform:'translateX('+dir*46+'px)',opacity:0},{transform:'none',opacity:1}],520,{delay:i*36}));if(S.view==='posts'){rise();ring(S.row)}}}
const ORDER=['replies','drafts','posts','guide'];
function show(v){if(v===S.view)return;const d=ORDER.indexOf(v)>ORDER.indexOf(S.view)?1:-1;S.view=v;hush();try{history.replaceState(null,'','#'+v)}catch{}render(d)}
function change(c,ids){const a=document.activeElement,typing=a&&/^(TEXTAREA|INPUT)$/.test(a.tagName)&&stage.contains(a);
 if(c==='targets'){tint();count();if(S.view==='replies'){if(S.fin){if(left(last())){S.fin=false;S.finDay=null;S.sel=null;render()}else drawQueue()}else{if(!sel()&&!lose()){fresh();S.sel=nextTodo(last());S.sel?talk():finale(last())}else if(ids.has(S.sel)&&T.has(S.sel)){R.lost=null;live()}drawQueue()}}}
 if(c==='drafts')draftsChanged(ids,typing);
 if(S.view==='guide'&&!typing&&(c==='guide'||c==='lessons'||c==='targets'))guideAgain();
 if(S.view==='posts'&&c==='posts'){$('#sea').innerHTML=sea();if(!typing)$('#plist').innerHTML=postList();ring(S.row)}}

/* ---------- doing things */
const act={
 nav(b){const v=b.dataset.v;if(v==='drafts'&&S.view===v&&small())return act.dback();show(v)},
 flower(b,e){if(S.view!=='replies')return show('replies');if(small()&&!S.fin)return act.count();const i=e.detail?petalAt(e):-1,o=ofDay(theDay())[i];if(o)go(o.id,1)},
 count(){if(S.view!=='replies')return show('replies');if(small()){body.classList.toggle('qopen');pill(1)}},closeq:()=>body.classList.remove('qopen'),
 sel(b){const r=$$('.r').map(x=>x.dataset.v),d=r.indexOf(b.dataset.v)>=r.indexOf(S.sel)?1:-1;body.classList.remove('qopen');if(b.dataset.v!==S.sel||S.fin)go(b.dataset.v,d)},
 day(b){const d=b.dataset.v;S.open[d]=!isOpen(d);drawQueue(1);if(isOpen(d)){let e=$('.sec.d[data-v="'+d+'"]')?.nextElementSibling,i=0;while(e&&!e.matches('.d')&&i<14){move(e,[{transform:'translateY(-14px)',opacity:0},{transform:'none',opacity:1}],340,{delay:i++*16});e=e.nextElementSibling}}},
 find(){S.find=true;drawQueue(1);queue.scrollTop=0;$('#find').focus()},
 skipday(b){const d=b.dataset.v,v=ofDay(d).filter(x=>st(x.t)==='todo');v.forEach(x=>save('targets/'+x.id,{status:'skipped',doneAt:new Date().toISOString()}));const here=theDay()===d;tint();count();if(here)finale(d);drawQueue(1);undo=()=>{v.forEach(x=>save('targets/'+x.id,{status:'todo',doneAt:null}));S.fin=false;S.finDay=null;S.sel=v[0].id;render()};toast('Skipped '+v.length+(v.length===1?' post':' posts'))},
 next(b){S.open[b.dataset.v]=true;go(nextTodo(b.dataset.v),1);drawQueue(1);current()},
 copy(b,e){if(!shown().trim()){e.preventDefault();return blank(!!e.detail)}hold();const id=S.sel,t=sel(),v=shown();gel?.pulse();Proof.accept();
  /* the button says Copied only once the text really is on the clipboard, and only while it is the last one copied */
  put(v,t.plat).then(()=>{clip(id,v);remark(id);if(S.sel===id)prime()},()=>{if(S.sel!==id)return;writeAt(0);$('#reply').select();toast('Copying is blocked. The text is selected, so copy it yourself.',false)})},
 done(b,e){if(performance.now()-since<350)return;if(!shown().trim())return blank(!!e.detail);mark('done')},todo:()=>mark('todo'),skip(){/* the second half of a double click is not meant for the next person */if(performance.now()-since>=350)mark('skipped')},
 view:b=>peek(b.dataset.v==='sum'),ver:b=>see(b.dataset.v),cmp(){const h=$('.paper').offsetHeight;R.view=R.view==='cmp'?null:'cmp';if(R.view)tuck(false);paint(h)},
 use(){const t=sel(),id=S.sel,h=$('.paper').offsetHeight,x=textOf(t,R.view);hold();if(COPY.get(id)===null)noted(id,'');keep(swap(t,id,x));unleft(id);R.view=null;field();paint(h);remark(id)},tuck:()=>tuck(!$('.talk .sheet').classList.contains('tuck')),
 why(b){const id=b.dataset.k,t=T.get(id);if(!t)return;const a=[...(t.fb?.post||[])],i=a.indexOf(b.dataset.v);i<0?a.push(b.dataset.v):a.splice(i,1);save('targets/'+id,{fb:{post:a},learned:false});b.setAttribute('aria-pressed',i<0);clearTimeout(tt);tt=setTimeout(fade,4000)},
 newer(){R.newer=false;const r=$('#reply');r.value=R.seen=words(sel());grow(r);paint();wash(r)},
 ask(b){R.open=!R.open;if(R.open){if(document.activeElement?.id==='reply')document.activeElement.blur();if(!wide())tuck(false)}asked();(R.open?$('.fb .chips button'):$('#ask'))?.focus({preventScroll:true})},
 say(b){R.say=!R.say;$('.fb').classList.toggle('say',R.say);b.setAttribute('aria-expanded',R.say);if(R.say)$('#note').focus({preventScroll:true})},
 keepit(){const{id,t}=R.lost;R.lost=null;pend.delete('targets/'+id);disk.set('w:targets/'+id,null);trouble('');create('targets/'+id,{...t});drawQueue();talk()},lostnext(){const n=nextTodo(R.lost.t.day)||nextTodo(last());fresh();n?go(n,1):finale(last())},
 extra(){const f=extra;hush();f?.()},
 undo(){if(!undo)return;const u=undo;undo=null;hush();u()},
 fb(b){const t=sel(),k=b.dataset.k,a=[...(t.fb?.[k]||[])],i=a.indexOf(b.dataset.v);i<0?a.push(b.dataset.v):a.splice(i,1);keep({fb:{[k]:a},learned:false});b.setAttribute('aria-pressed',i<0);receipt();asked()},
 gundo(b){const k=b.dataset.v,c=G.log[k],v=G[k];setG(k,c.was,0);guideAgain();undo=()=>{save('guide/main',{[k]:v,log:{[k]:c}});if(S.view==='guide')guideAgain()};toast('Changed back')},
 lon(b){const l=L.get(b.dataset.v);save('lessons/'+b.dataset.v,{on:!l.on});b.setAttribute('aria-checked',!!l.on);b.closest('.les').classList.toggle('off',!l.on)},
 ladd(b){const k=b.dataset.v,id='h'+Date.now().toString(36);create('lessons/'+id,{kind:k,text:'',why:'',on:true,by:'me',at:new Date().toISOString()});$('#les-'+k).innerHTML=lessons(k);const t=$('[data-id="'+id+'"]');t.focus();move(t.closest('.les'),[{transform:'translateY(16px)',opacity:0},{transform:'none',opacity:1}],420)},
 goto(b){S.view='replies';S.sel=b.dataset.v;render(-1);current()},
 kind(b){S.kind=b.dataset.v;S.row=null;S.more=30;posts()},site(b){const k=b.dataset.v;S.on[k]=!S.on[k];if(!S.on.x&&!S.on.linkedin)S.on[k==='x'?'linkedin':'x']=true;S.row=null;posts()},
 sort(b){S.sort=b.dataset.v;$('#plist').innerHTML=postList();$('[data-a=sort][data-v='+S.sort+']').focus()},row:b=>openRow(b.dataset.v),more(){S.more+=40;$('#plist').innerHTML=postList()}};
function posts(){$$('.keys button').forEach(b=>b.setAttribute('aria-pressed',b.dataset.a==='kind'?S.kind===b.dataset.v:S.on[b.dataset.v]));$('#sea').innerHTML=sea();$('#plist').innerHTML=postList();rise()}
const inp={
 find(e){S.q=e.value;$('#list').innerHTML=listHTML();stop();pill(1)},
 reply(e){const t=sel(),id=S.sel,had=mineNow().length>0,v=e.value;R.newer=false;R.seen=v;if(COPY.get(id)===null)noted(id,'');keep({reply:v===t.draft?null:v,learned:false,...Proof.typed(t,words(t),v)},700);Proof.hide();
  scale(true);grow(e);prime();remark(id);whose();if(!had&&mineNow().length){gel?.pulse();ask(true)}edges()},
 note(e){grow(e);keep({fb:{note:e.value},learned:false},700);receipt();asked()},
 guide(e){grow(e);setG(e.dataset.k,e.value)},
 item(e){const b=e.closest('.li'),k=b.dataset.k;if(e.value.includes('\n')){const v=e.value.split('\n').map(x=>x.trim());e.value=v[0];v.slice(1).reverse().forEach(x=>e.insertAdjacentHTML('afterend',itemHTML(k,x)));(e.nextElementSibling||e).focus()}$$('textarea',b).forEach(grow);if($$('textarea',b).at(-1).value.trim())b.insertAdjacentHTML('beforeend',itemHTML(k,''));setG(k,$$('textarea',b).map(x=>x.value.trim()).filter(Boolean).join('\n'))},
 gnum(e){const v=parseInt(e.value.replace(/\D/g,''),10);e.size=Math.max(1,e.value.length);if(Number.isFinite(v))setG(e.dataset.k,v)},
 lesson(e){grow(e);save('lessons/'+e.dataset.id,{text:e.value},700)}};
document.addEventListener('scroll',e=>{tip();const x=e.target;if(x.matches?.('.read,#reply,#chg,#post,#marks')){edge(x);if(x.matches('.read')&&!R.sum&&S.sel)PLACE.set(S.sel,x.scrollTop)}},true);
/* a press on a button keeps the caret in the text: closing a phone keyboard first would move the button away from the finger */
document.addEventListener('mousedown',e=>{if(document.activeElement?.id==='reply'&&e.target.closest('.talk :is(button,a)'))e.preventDefault()});
document.addEventListener('focusin',e=>{if(e.target.id==='reply'){tuck(false);if(R.open&&st(sel())==='todo'){R.open=false;asked()}}});
/* a press on the post, not a scroll or a selection. It is judged by where it began: closing the keyboard moves the page in between. */
/* a finger on the resting reply opens it to be read; the next one writes */
let byTouch=false;document.addEventListener('pointerdown',e=>byTouch=e.pointerType==='touch',true);document.addEventListener('mousedown',e=>{if(byTouch&&e.target.id==='reply'&&!wide()&&$('.talk .sheet.tuck')){e.preventDefault();tuck(false)}},true);
let onPost=null;document.addEventListener('pointerdown',e=>onPost=!wide()&&e.target.closest?.('.read')&&!e.target.closest('a')?{x:e.clientX,y:e.clientY}:null);document.addEventListener('pointercancel',()=>onPost=null);
document.addEventListener('pointerup',e=>{const o=onPost;onPost=null;if(!o||Math.hypot(e.clientX-o.x,e.clientY-o.y)>8||String(getSelection()))return;const b=$('.read');if(b&&(document.activeElement?.id==='reply'||b.scrollHeight>b.clientHeight+12))setTimeout(()=>tuck(true),0)});
document.addEventListener('focusout',e=>{if(e.target.id==='reply')setTimeout(()=>{if(document.activeElement?.id!=='reply'&&R.newer)act.newer()},0)});
document.addEventListener('click',e=>{tip();const b=e.target.closest('[data-a]');if(b&&act[b.dataset.a])act[b.dataset.a](b,e);else if(e.target.closest('#chg .now')&&!String(getSelection())&&st(sel())==='todo'){const n=$('#chg .now'),p=document.caretPositionFromPoint?.(e.clientX,e.clientY),q=p?null:document.caretRangeFromPoint?.(e.clientX,e.clientY),r=document.createRange();r.selectNodeContents(n);const a=p?.offsetNode||q?.startContainer;if(a&&n.contains(a))r.setEnd(a,p?p.offset:q.startOffset);if(R.view==='cmp')writeAt(r.toString().length);else move($('#use'),[{transform:'scale(1)'},{transform:'scale(1.06)',offset:.3},{transform:'none'}],260)}else if(e.target.closest('.tuck #whose'))tuck(false);else if(e.target.closest('.sea')){const o=near(e);if(o)openRow(o.id,true)}});
document.addEventListener('input',e=>{const k=e.target.dataset?.i;if(inp[k])inp[k](e.target);if(k==='reply'){reveal();requestAnimationFrame(reveal)}});
/* a short reply is set larger, in three steps. While somebody writes, the size only ever steps down, and only when the text no longer fits. */
const STEP=['s3','s2','s1','s0'];function scale(typing){const p=$('.paper'),r=$('#reply');if(!r)return;let i=typing?Math.max(0,STEP.findIndex(c=>p.classList.contains(c))):0;const n=r.value.length;if(!typing)i=n>330?3:n>210?2:n>110?1:0;const put=i=>{STEP.forEach((c,j)=>p.classList.toggle(c,i===j))};put(i);const over=()=>wide()?r.scrollHeight>r.clientHeight+1:r.scrollHeight>150;while(i<3&&over())put(++i)}
/* the line with the caret is always whole and clear of the edges, for typing, pasting, arrows and undo */
document.addEventListener('selectionchange',()=>{if(document.activeElement?.id==='reply')reveal()});document.addEventListener('keyup',e=>{if(e.target.id==='reply')reveal()});
const ruler=document.createElement('div');ruler.className='ruler';ruler.setAttribute('aria-hidden','true');
function caretBox(r){const c=getComputedStyle(r),at=r.selectionDirection==='backward'?r.selectionStart:r.selectionEnd,e=document.createElement('span');e.textContent='\u2060';if(!ruler.isConnected)body.append(ruler);for(const k of['fontSize','lineHeight','fontStretch','letterSpacing','fontWeight','padding','direction'])ruler.style[k]=c[k];ruler.style.width=r.clientWidth+'px';/* the rest of the word decides where the line breaks */ruler.replaceChildren(r.value.slice(0,at),e,(r.value.slice(at).match(/^\S+/)||[''])[0]);const l=parseFloat(c.lineHeight)||e.offsetHeight;return{y:e.offsetTop+(e.offsetHeight-l)/2,h:l}}
function reveal(){const r=$('#reply');if(!r||document.activeElement!==r||R.view)return;const{y,h}=caretBox(r),b=y+h+26;if(b>r.scrollTop+r.clientHeight)r.scrollTop=b-r.clientHeight;else if(y-26<r.scrollTop)r.scrollTop=Math.max(0,y-26);edge(r)}
document.addEventListener('change',e=>{const k=e.target.dataset?.i;if(k==='gnum')e.target.value=nf(G[e.target.dataset.k]);if(k==='plink'&&e.target.value.trim())linkPost(e.target.dataset.id,e.target.value.trim());if(k==='url'){const u=e.target.value.trim(),t=sel();if(u&&!platOf(u))return toast('That is not a link to X or LinkedIn',false);keep({replyUrl:u});if(u){track(u,'reply',words(t),t.handle||t.name);toast('Added to My posts',false)}}});
document.addEventListener('submit',e=>{e.preventDefault();if(e.target.dataset.f==='add'){const u=e.target.url.value.trim(),id=track(u,'post');if(!id)return toast('That is not a link to X or LinkedIn',false);S.kind=Q.get(id).kind;S.on={x:true,linkedin:true};S.sort='date';S.row=id;e.target.reset();posts();toast('Added. The agent fills in the rest.',false)}});
function near(e){const s=$('.sea svg');if(!s||!pts.length)return null;const r=s.getBoundingClientRect(),k=s.viewBox.baseVal.width/r.width,x=(e.clientX-r.left)*k,y=(e.clientY-r.top)*k;let b=null,d=34;for(const o of pts){const q=Math.max(0,Math.hypot(o.x-x,o.y-y)-o.r);if(q<d){d=q;b=o}}return b}
function tip(txt,x,y){const t=$('#tip');if(!txt){t.hidden=true;return}const was=t.hidden;if(t.textContent!==txt)t.textContent=txt;t.hidden=false;const X=Math.max(8,Math.min(x+16,innerWidth-t.offsetWidth-8)),Y=y>t.offsetHeight+24?y-t.offsetHeight-14:y+22;t.style.transform='translate('+X+'px,'+Y+'px)';if(was)move(t,[{opacity:0},{opacity:1}],140)}
document.addEventListener('pointermove',e=>{if(e.pointerType==='touch')return;if(bloom&&body.dataset.mode!=='mark'&&!small()){const r=$('#flower').getBoundingClientRect();bloom.look(Math.max(-1,Math.min(1,(e.clientX-r.left-r.width/2)/900)),-Math.max(-1,Math.min(1,(e.clientY-r.top-r.height/2)/900)))}
 if(e.target.closest?.('#flower')&&body.dataset.mode!=='mark'&&!small()){const o=ofDay(theDay())[petalAt(e)];$('#flower').style.cursor=o?'pointer':'default';return tip(o&&o.t.name+(st(o.t)==='done'?', posted':st(o.t)==='skipped'?', skipped':''),e.clientX,e.clientY)}
 if(e.target.closest?.('.sea')){const o=near(e);ring(o?.id||S.row);if(!o)return tip();const s=snap(o.p),x=(o.p.text||'').replace(/\s+/g,' ');return tip((x.length>90?x.slice(0,88)+'…':x)+' '+nf(s.views)+' views, '+nf(s.eng||0)+' engagement',e.clientX,e.clientY)}tip()});
/* Letters are shortcuts only when they stand alone. A run of them is somebody typing whose field is gone, and does nothing. */
let noise=-1e9,since=-1e9,did=null;
document.addEventListener('keydown',e=>{if(e.target.dataset?.i==='item'){const b=e.target.closest('.li');if(e.key==='Backspace'&&!e.target.value&&e.target.previousElementSibling){e.preventDefault();const p=e.target.previousElementSibling;if(e.target.nextElementSibling)e.target.remove();p.focus();p.setSelectionRange(p.value.length,p.value.length);return}}
 const f=/^(TEXTAREA|INPUT)$/.test(e.target.tagName),now=performance.now();if(S.view==='replies'&&e.key==='Enter'&&(e.ctrlKey||e.metaKey)&&stage.contains(e.target)){e.preventDefault();if(!e.repeat)$('#acts .go')?.click();return}if(e.key==='Escape'){noise=0;if(e.target.id==='find'){S.find=false;S.q='';drawQueue(1);current()}else if(f)e.target.blur();else if(R.open&&e.target.closest?.('#ffb'))act.ask();else if(R.view&&S.view==='replies'){const h=$('.paper').offsetHeight;R.view=null;paint(h)}else body.classList.remove('qopen');return}
 if(e.target.id==='find'&&e.key==='Enter'){const r=$('.r');if(r)r.click();return}
 if(!f&&(e.metaKey||e.ctrlKey)&&e.key.toLowerCase()==='z'&&undo){e.preventDefault();return act.undo()}
 if(f){if(e.key.length===1)noise=now;return}if(e.metaKey||e.ctrlKey||e.altKey)return;const k=e.key.toLowerCase();if(S.view==='replies'&&(k.length===1||k==='enter')){const why=$('#slot.on')?.dataset.k==='why'&&WHY.post[k-1];if(now-noise<400||/[ds]/.test(k)&&now-since<350||!why&&!/[jkvdscup\/ ]|enter/.test(k)){noise=now;/* the first letter of a word that was typed into nothing did something: take it back */if(did&&now-did.t<260&&k!==did.k&&undo)act.undo();did=null;return e.preventDefault()}did=/[ds]/.test(k)?{t:now,k}:null;if(why)return $$('#slot .chips button')[k-1].click()}if(k==='u')return act.undo();if(k==='p'&&(S.view==='replies'&&!S.fin||S.view==='drafts')){e.preventDefault();return e.repeat?0:Proof.key()}if(S.view==='drafts'&&k==='c'&&$('.write')){e.preventDefault();return e.repeat?0:$('#dcopy').click()}if(S.view==='drafts'&&(k==='j'||k==='k')){const r=$$('#dl .r'),n=r[r.findIndex(x=>x.dataset.v===(D.id||''))+(k==='j'?1:-1)];if(n){e.preventDefault();n.click();$('#post').blur()}return}if(S.view!=='replies')return;
 if(k==='/'){e.preventDefault();return S.find?$('#find').focus():act.find()}
 if(k==='j'||k==='k'||(e.key==='ArrowDown'||e.key==='ArrowUp')&&!e.target.closest('.read')){const v=$$('.r').map(r=>r.dataset.v),d=k==='j'||e.key==='ArrowDown'?1:-1,i=v.indexOf(S.sel),n=v[i<0?0:i+d];if(n){e.preventDefault();const l=e.target.closest('#list');if(!l)document.activeElement?.blur();go(n,d);if(l)$('#list [aria-current]')?.focus({preventScroll:true})}return}
 if(S.fin)return;if(k==='v')return $('#view button')?peek(!R.sum):null;
 if((e.key===' '&&!e.target.closest('button,a')||e.key==='PageDown'||e.key==='PageUp')&&!e.target.closest('.read')){const d=$('.read');if(d){e.preventDefault();d.scrollBy({top:(e.key==='PageUp'||e.shiftKey?-1:1)*d.clientHeight*.85,behavior:calm.matches?'auto':'smooth'})}return}
 const t=sel();if(!t||S.fin||R.lost||st(t)!=='todo'||e.repeat)return;
 if(k==='enter'){if(e.target.closest('button,a')&&!e.target.closest('.r[aria-current]'))return;e.preventDefault();writeAt(shown().length)}else if(k==='c')$('#copy')?.click();else if(k==='d')act.done(null,{});else if(k==='s')act.skip()});
/* back from the site after copying: point at the one thing left to do */
document.addEventListener('visibilitychange',()=>{if(!document.hidden&&S.view==='drafts'&&D.copied){gel?.pulse();move($('#dposted'),[{transform:'scale(1)'},{transform:'scale(1.07)',offset:.3},{transform:'none'}],700,{easing:'ease-out',delay:120})}else if(!document.hidden&&S.view==='replies'&&!S.fin&&sel()&&copied()){gel?.pulse();move($('#done'),[{transform:'scale(1)'},{transform:'scale(1.07)',offset:.3},{transform:'none'}],700,{easing:'ease-out',delay:120})}});
/* the room that is really visible: a phone keyboard takes some of it, and on iOS the page does not hear about that */
function room(){const v=window.visualViewport,on=v&&Math.abs(v.scale-1)<.01,h=on?v.height:innerHeight,s=body.style;s.setProperty('--vh',h+'px');s.setProperty('--kb',small()&&on?Math.max(0,innerHeight-v.height-v.offsetTop)+'px':'0px');body.classList.toggle('low',h<620);body.classList.toggle('tiny',h<440)}
room();window.visualViewport?.addEventListener('resize',room);addEventListener('resize',room);
let rz;addEventListener('resize',()=>{clearTimeout(rz);rz=setTimeout(()=>{if(!ready.size)return;fit();navi(1);pill(1);if(S.view==='replies'&&$('.talk')){grow($('#reply'));slide(1);few();edges()}if(S.view==='posts'){$('#sea').innerHTML=sea();ring(S.row)}},120)});

/* ---------- one clock for both canvases; slows down when nothing is happening */
let pt=0,ft=0,gt=0,slow=0;
function tick(now){requestAnimationFrame(tick);if(document.hidden)return;const raw=now-pt;pt=now;const busy=now<awake,gap=calm.matches?400:busy?0:body.dataset.mode==='mark'?66:33;
 if(bloom&&now-ft>=gap-2){const d=Math.min(.05,(now-ft)/1000);ft=now;bloom.frame(d);if(busy){slow=raw>42?slow+1:Math.max(0,slow-1);if(slow>14&&fit.q>.3){fit.q*=.65;slow=0;fit()}}}
 if(gel&&now-gt>=(calm.matches?400:busy?16:33)-2){gel.frame(Math.min(.05,(now-gt)/1000));gt=now}}

/* ---------- start */
/* a reload opens the same person at the same place in the post */
const stay=()=>{if(ready.size===ALL)tab.set('at',{sel:S.sel,y:[...PLACE].slice(-60)})};addEventListener('pagehide',stay);document.addEventListener('visibilitychange',()=>document.hidden&&stay());
function resume(){const a=tab.get('at');if(!a)return;for(const[k,v]of a.y||[])PLACE.set(k,v);const t=T.get(a.sel);if(t&&(st(t)==='todo'||t.day===last()))S.sel=a.sel}
const start=async()=>{const h=location.hash.slice(1);if(ORDER.includes(h))S.view=h;if(S.view!=='replies')body.dataset.mode='mark';
 const b=Bloom($('#bloom'));if(b.ok)bloom=b;else $('#flower').style.background='radial-gradient(circle at 40% 35%,#ffb59a,#ef4a2b 40%,#7d86ee 68%,transparent 70%)';fit();requestAnimationFrame(tick);
 tools();const ok=await connect(()=>{resume();render();wake(2600)},change);if(!ok)stage.innerHTML='<p class="load">Sign in and open this page in Artifacts to see your replies.</p>';document.fonts?.ready.then(()=>{if(ready.size===ALL){navi(1);pill(1);slide(1)}})};
