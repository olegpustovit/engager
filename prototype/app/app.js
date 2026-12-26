'use strict';
const stage=$('#stage'),queue=$('#queue'),body=document.body,small=()=>innerWidth<=860;
const WHY={post:['Wrong person','Off topic','Too old','Nothing to add'],reply:['Sounds like AI','Too generic','Pointless question','Not true about me','Too long']};
const S={view:'replies',sel:null,fin:false,q:'',find:false,open:{},skip:false,kind:'post',on:{x:true,linkedin:true},sort:'date',more:30,row:null};
let undo=null,bloom=null,gel=null,awake=0;
const wake=(ms=1600)=>awake=Math.max(awake,performance.now()+ms);

/* the reply screen: which version is shown (ai, mine, chg), summary instead of post, reasons open, note open, a newer reply waiting, a post an agent deleted */
const R={v:'mine',sum:false,ask:false,say:false,newer:false,lost:null,seen:null},COP=new Map(),MINE=new Map(),PLACE=new Map();
const look=t=>st(t)==='todo'&&edited(t)?'edited':st(t),wide=()=>innerWidth>=1180;

/* ---------- the flower */
const sel=()=>T.get(S.sel)||(R.lost?.id===S.sel?R.lost.t:undefined),theDay=()=>S.finDay||sel()?.day||last();
function tint(){if(!bloom)return;bloom.set(ofDay(theDay()).map(x=>look(x.t)));wake()}
function count(){const d=theDay();if(!d)return;const n=left(d),e=$('#count');if(!$('.d',e))e.innerHTML='<span class="d"></span><span class="l"></span>';roll($('.d',e),n);$('.l',e).textContent='left '+(d===today()?'today':'from '+day(d,{low:1}));e.setAttribute('aria-label',n+' left. '+(S.view==='replies'?'Show the list':'Go to replies'))}
function fit(){const c=$('#bloom'),s=Math.round(Math.min(760,$('#flower').offsetWidth*Math.max(1.5,Math.min(devicePixelRatio||1,2)))*fit.q);if(c.width!==s||c.height!==s)c.width=c.height=Math.max(64,s);const g=$('.gel canvas');if(g){g.width=260;g.height=Math.max(20,Math.round(260*g.offsetHeight/Math.max(1,g.offsetWidth)))}wake()}
fit.q=1;
function mode(m){if(body.dataset.mode===m)return;const f=$('#flower'),a=f.getBoundingClientRect();body.dataset.mode=m;const b=f.getBoundingClientRect();
 if(a.width&&b.width)move(f,[{transformOrigin:'0 0',transform:'translate('+(a.left-b.left)+'px,'+(a.top-b.top)+'px) scale('+a.width/b.width+')'},{transformOrigin:'0 0',transform:'none'}],760,{easing:EASE.soft});fit()}
const where=i=>{const r=$('#flower').getBoundingClientRect(),c=bloom?.cells()[i]||{x:0,y:0};return{x:r.left+(c.x/1.13+1)/2*r.width,y:r.top+(1-c.y/1.13)/2*r.height}};
const petalAt=e=>{const r=$('#flower').getBoundingClientRect();return bloom?bloom.at(((e.clientX-r.left)/r.width*2-1)*1.13,(1-(e.clientY-r.top)/r.height*2)*1.13):-1};

/* ---------- the list */
const MARK={todo:'',edited:'<em>Edited</em><i aria-hidden="true"></i>',done:'<i role="img" aria-label="Posted"></i>',skipped:'<em>Skipped</em>'};
/* one row changes in place, so typing never redraws the list */
function remark(id){const r=$$('#list .r').find(x=>x.dataset.v===id),t=T.get(id);if(!r||!t)return;const l=look(t);if(r.classList.contains(l))return;r.className='r '+l;r.innerHTML='<span>'+esc(t.name)+'</span>'+MARK[l];$$('em,i',r).forEach(e=>move(e,[{transform:'scale(.3)',opacity:0},{transform:'none',opacity:1}],460,{easing:EASE.pop}));tint()}
const isOpen=d=>S.q?true:S.open[d]??(d===last()||d===theDay());
function rows(){const q=S.q.toLowerCase();return all().filter(({t})=>!q||[t.name,t.handle,t.role,t.text,t.why,words(t)].join(' ').toLowerCase().includes(q))}
function listHTML(){const rs=rows();if(!T.size)return'<p class="sec">No posts yet. The agent adds them here.</p>';if(!rs.length)return'<p class="sec">Nobody matches “'+esc(S.q)+'”.</p>';let h='',cur='',pl='';
 for(const{id,t}of rs){if(t.day!==cur){cur=t.day;pl='';if(cur!==last()||S.q){const n=left(cur);h+='<button class="sec d" data-a="day" data-v="'+cur+'" aria-expanded="'+isOpen(cur)+'"><span>'+esc(day(cur,{week:1}))+'</span><span class="num">'+(n||'')+'</span></button>'}}
  if(!isOpen(cur))continue;
  if(t.plat!==pl){const f=!pl;pl=t.plat;h+='<div class="sec"><span>'+SITE[pl]+'</span>'+(f&&!S.q?(cur===last()?(S.find?'':'<button data-a="find">Find</button>'):left(cur)?'<button data-a="skipday" data-v="'+cur+'">Skip all</button>':''):'')+'</div>'}
  h+='<button class="r '+look(t)+'" data-a="sel" data-v="'+esc(id)+'"'+(id===S.sel&&!S.fin?' aria-current="true"':'')+'><span>'+esc(t.name)+'</span>'+MARK[look(t)]+'</button>'}
 return h}
function drawQueue(quick){queue.setAttribute('aria-label','Posts to reply to');if(!$('#list'))queue.innerHTML='<div class="in"><i id="pill" hidden></i><div id="fbox"></div><div id="list"></div></div>';
 const fb=$('#fbox');if(S.find&&!$('#find'))fb.innerHTML='<input id="find" type="search" data-i="find" placeholder="Name or words" aria-label="Find a post">';else if(!S.find)fb.innerHTML='';
 const f=document.activeElement?.closest?.('#list [data-a]'),k=f&&[f.dataset.a,f.dataset.v];$('#list').innerHTML=listHTML();if(k)$$('#list [data-a='+k[0]+']').find(x=>x.dataset.v===k[1])?.focus({preventScroll:true});pill(quick)}
function pill(quick){const p=$('#pill'),r=$('.r[aria-current]');if(!p)return;if(!r){p.hidden=true;return}const y=r.offsetTop,o=p.hidden||quick?y:p.offsetTop+(new DOMMatrix(getComputedStyle(p).transform)).f;p.hidden=false;p.style.top=y+'px';p.style.height=r.offsetHeight+'px';p.getAnimations().forEach(a=>a.cancel());if(o!==y)move(p,[{transform:'translateY('+(o-y)+'px)'},{transform:'none'}],220)}
function current(){$$('.r').forEach(r=>r.dataset.v===S.sel&&!S.fin?r.setAttribute('aria-current','true'):r.removeAttribute('aria-current'));pill();
 const r=$('.r[aria-current]');if(r){const a=r.offsetTop-queue.scrollTop,h=queue.clientHeight;if(a<60||a>h-110)queue.scrollTo({top:r.offsetTop-h*.35,behavior:calm.matches?'auto':'smooth'})}}

/* ---------- their post, your reply */
const CHEV='<svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true"><path d="M3 5.5l5 5 5-5" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>';
function talkHTML(){return'<div class="talk"><article class="them"><header class="who"><h2></h2><p class="meta"></p><div class="tabs"><div id="view"></div><a class="t" id="open" target="_blank" rel="noopener"></a></div></header><div class="read" tabindex="0" role="region" aria-label="What they wrote"><div class="post"></div><div class="sum"></div></div><div class="slot" id="fault" role="status"><div></div></div><div class="slot" id="slot" role="status"><div></div></div></article><section class="sheet" aria-label="Your reply"><header id="whose"><div id="ver"></div><span id="len"></span><button id="tuck" data-a="tuck" aria-label="More room for the post" aria-expanded="true">'+CHEV+'</button></header><div class="paper"><textarea id="reply" data-i="reply" aria-label="Your reply" spellcheck="true" dir="auto" aria-keyshortcuts="Enter Control+Enter"></textarea><div id="chg" dir="auto" tabindex="0" role="region" inert></div></div><div class="fold" id="ffb"><div><div class="fb"></div></div></div><div class="gel"><canvas aria-hidden="true"></canvas><div class="acts" id="acts"></div></div></section></div>'}
/* strangers wrote this: everything is escaped, and only plain web links become links */
const rich=s=>s.split(/(https?:\/\/[^\s<>"']+)/).map((x,i)=>{if(i%2===0)return esc(x);const u=x.replace(/[.,;:!?)\]]+$/,'');return'<a href="'+link(u)+'" target="_blank" rel="noopener noreferrer nofollow">'+esc(u)+'</a>'+esc(x.slice(u.length))}).join('');
const paper=s=>s.replace(/\r/g,'').replace(/^\n+|\s+$/g,'').split('\n\n').map(p=>'<p dir="auto">'+(rich(p)||'<br>')+'</p>').join('');
const gist=t=>t.summary?.trim()||(t.text?.trim()?'':(t.why||'').trim().replace(/^\w/,c=>c.toUpperCase()));
const sized=n=>n<=110?'xl':n<=300?'l':'';
const two=(a,name,opts,on)=>'<div class="two" role="group" aria-label="'+name+'"><i aria-hidden="true"></i>'+opts.map(([v,l])=>'<button data-a="'+a+'" data-v="'+v+'" aria-pressed="'+(v===on)+'">'+l+'</button>').join('')+'</div>';
function slide(quick){$$('.two').forEach(e=>{const b=$('[aria-pressed=true]',e);if(b)flow($('i',e),{p:b.offsetLeft,s:b.offsetWidth},'x',quick)})}
const press=(root,v)=>$$('button',root).forEach(b=>b.setAttribute('aria-pressed',b.dataset.v===v));
/* a scrolling area fades where there is more, and is clean where it ends */
const edge=e=>{const x=e.matches('.chips'),a=x?e.scrollLeft:e.scrollTop,b=x?e.scrollWidth-e.clientWidth:e.scrollHeight-e.clientHeight;e.classList.toggle('at-top',a<4);e.classList.toggle('at-end',a>=b-4)},edges=()=>$$('.read,#reply,#chg,.chips',stage).forEach(edge);
const chips=(label,h)=>'<div class="row"><div class="chips" role="group" aria-label="'+label+'">'+h+'</div><button class="along" data-a="along" tabindex="-1" aria-hidden="true">'+CHEV+'</button></div>';
/* fills the left side; keeps the place when an agent adds something while it is being read */
function them(live){const t=sel(),text=(t.text||'').trim(),g=gist(t),both=!!(text&&g),box=$('.read'),P=$('.post',box),M=$('.sum',box),y=box.scrollTop,late=live&&text&&!P.dataset.has,h=$('.who h2'),mt=$('.meta'),o=$('#open');
 h.textContent=h.title=t.name;h.className=t.name.length>30?'xs':t.name.length>21?'s':'';mt.textContent=mt.title=[t.fol?nf(t.fol)+' followers':'',t.role,t.posted?day(t.posted,{low:1,short:1}):''].filter(Boolean).join(', ')||SITE[t.plat];o.textContent='Open on '+SITE[t.plat];o.href='#';if(/^https?:/i.test(t.url||''))o.href=t.url;
 if(!text)R.sum=true;else if(!live)R.sum=false;P.dataset.has=text?1:'';
 P.className='post '+sized(text.length);P.innerHTML=text?paper(t.text):'';M.className='sum '+(g.length<=320?'l':'');
 M.innerHTML=(g?paper(g):'')+(text?t.summary&&t.why?'<p class="side" dir="auto"><b>Why this one</b> '+esc(t.why)+'</p>':'':'<p class="side">'+(g?'This is a summary. The full post is not saved yet, so open it on ':'Nothing is saved about this post yet. Open it on ')+SITE[t.plat]+' to read it.</p>');
 const v=$('#view'),had=!!$('button',v);if(both){if(!had){v.innerHTML=two('view','What to read',[['post','Post'],['sum','Summary']],R.sum?'sum':'post')+'<kbd aria-hidden="true">V</kbd>';slide(1);if(late||live)move(v,[{opacity:0},{opacity:1}],320)}else press(v,R.sum?'sum':'post')}else v.innerHTML='';
 box.classList.toggle('sm',R.sum);layer(P,!R.sum);layer(M,R.sum);box.scrollTop=live?y:R.sum?0:PLACE.get(S.sel)||0}
const layer=(e,on)=>{e.classList.toggle('off',!on);e.inert=!on;e.style.top=''};
/* the post folds into its summary and opens again where it was left; a press halfway simply turns it around */
function peek(on){const box=$('.read');if(!box||!$('#view button')||on===R.sum)return;const P=$('.post',box),M=$('.sum',box),y0=box.scrollTop,out=on?P:M,inn=on?M:P,edg=box.getBoundingClientRect();
 if(on)PLACE.set(S.sel,y0);const y1=on?0:PLACE.get(S.sel)||0;R.sum=on;
 const order=(e,shift)=>{let k=0;[...e.children].forEach(p=>{const r=p.getBoundingClientRect(),v=r.bottom+shift>edg.top&&r.top+shift<edg.bottom;p.style.setProperty('--i',v?Math.min(k++,9):k?9:0)})};order(out,0);
 layer(out,false);layer(inn,true);box.classList.toggle('sm',on);box.scrollTop=y1;out.style.top=box.scrollTop-y0+'px';order(inn,0);press($('#view'),on?'sum':'post');slide();edge(box)}

/* ---------- the reply. The AI's version and mine are both kept; looking at one changes nothing. What is on the screen is what gets copied. */
const keep=(p,wait)=>R.lost?merge(R.lost.t,p):save('targets/'+S.sel,p,wait);
/* my version: the one in use, or the one set aside when the AI's was copied instead */
const setAside=(id,v)=>{v==null?MINE.delete(id):MINE.set(id,v);disk.set('mine:'+id,v)};
const mineOf=(t=sel(),id=S.sel)=>{if(edited(t))return t.reply;const m=st(t)==='todo'?MINE.get(id):null;return m!=null&&m!==(t.draft??'')?m:null};
const shown=()=>R.v==='ai'?sel().draft||'':$('#reply')?.value??'';
const copied=()=>COP.get(S.sel)===shown();
/* the text on the screen becomes the one in use */
function take(){const r=$('#reply'),t=sel();if(!r||!t||st(t)!=='todo')return;if(R.v==='ai'){if(edited(t)){const m=t.reply;keep({reply:null,learned:false});setAside(S.sel,m)}}else{R.newer=false;if(r.value!==words(t))keep({reply:r.value===t.draft?null:r.value,learned:false});setAside(S.sel,null)}remark(S.sel)}
function whose(quick){const e=$('#ver'),has=mineOf()!=null,k=has?'mine':R.newer?'newer':'ai';if(!has&&R.v!=='mine')face('mine');if(e.dataset.k!==k){const from=e.dataset.k;e.dataset.k=k;
  e.innerHTML=has?two('ver','Versions of this reply',[['ai','AI’s'],['mine','Yours'],['chg','Changes']],R.v):'<span class="ai">Written by AI</span>'+(k==='newer'?'<button class="t" data-a="newer">Show the newer one</button>':'');slide(1);
  if(!quick&&from)[...e.children].forEach(c=>move(c,[{transform:'translateY(8px)',opacity:.2},{transform:'none',opacity:1}],320,{easing:EASE.pop}))}else if(has){press(e,R.v);slide()}$('.talk .sheet').classList.toggle('mine',has&&R.v!=='ai');gauge()}
/* a rewrite reads better as two texts than as confetti; the new one comes first */
function compare(a,b){const w=s=>new Set(s.toLowerCase().match(/[\p{L}\p{N}]+/gu)||[]),A=w(a),B=w(b);let n=0;A.forEach(x=>B.has(x)&&n++);const was='<div class="was">'+esc(a)+'</div>';if(!b.trim())return was;return 2*n/(A.size+B.size||1)<.45?'<div class="now2">'+esc(b)+'</div>'+was:diff(a,b)}
const paneHTML=()=>R.v==='ai'?esc(sel().draft||''):compare(sel().draft||'',mineOf()??'');
function face(v,type){const c=$('#chg'),r=$('#reply'),p=$('.paper');if(!c||v!=='mine'&&mineOf()==null)return;if(type)tuck(false);if(v!==R.v){const h=p.offsetHeight,on=v!=='mine',swap=on&&R.v!=='mine';R.v=v;if(on){if(document.activeElement===r)r.blur();c.innerHTML=paneHTML();c.setAttribute('aria-label',v==='ai'?'The AI’s version':'What you changed');c.scrollTop=0;}p.classList.toggle('alt',on);c.inert=!on;r.inert=on;if(swap)move(c,[{transform:'translateX('+(v==='ai'?-14:14)+'px)',opacity:.3},{transform:'none',opacity:1}],260);whose();prime();glide(h);edges()}if(type)r.focus({preventScroll:true})}
/* the paper changes height without a jump */
function glide(h0,d=220){const p=$('.paper');p.getAnimations().forEach(a=>a.id==='glide'&&a.cancel());const h=p.offsetHeight;if(!h0||Math.abs(h-h0)<3)return;const k=x=>({height:x+'px',minHeight:'0',maxHeight:'none',flex:'none'}),a=move(p,[k(h0),k(h)],d,{fill:'none'});a.id='glide';a.onfinish=edges}
/* below 1180px a post that needs the room gets it: the reply rests as its first lines and the actions. Pressing the reply opens it, pressing the post puts it back. */
function tuck(on){const s=$('.talk .sheet'),b=$('#tuck');if(!s||s.classList.contains('tuck')===on)return;const h=$('.paper').offsetHeight;if(on)document.activeElement?.blur();s.classList.toggle('tuck',on);b.setAttribute('aria-expanded',!on);b.setAttribute('aria-label',on?'Show the whole reply':'More room for the post');if(on)$('#reply').scrollTop=$('#chg').scrollTop=0;glide(h,260);edges()}
/* X counts links as 23 and wide characters as two, docs.x.com; some accounts may write more. LinkedIn does not publish its limit for comments; 1,250 is where the box stops. */
const LIM={x:280,linkedin:1250},weigh=(s,pl)=>pl==='linkedin'?s.length:[...s.replace(/https?:\/\/\S+/g,'x'.repeat(23)).replace(/\p{Extended_Pictographic}(\u200d\p{Extended_Pictographic}|[\ufe0f\u{1f3fb}-\u{1f3ff}])*/gu,'xx')].reduce((n,c)=>{const p=c.codePointAt(0);return n+(p<=4351||p>=8192&&p<=8205||p>=8208&&p<=8223||p>=8242&&p<=8247?1:2)},0);
function gauge(){const e=$('#len'),t=sel();if(!e||!t)return;const l=LIM[t.plat],n=l-weigh(shown().trim(),t.plat),on=st(t)==='todo'&&R.v!=='chg'&&n<=l*.1;e.textContent=on?n<0?nf(-n)+' over '+nf(l):n+' left':'';e.title=on?t.plat==='x'?'X allows '+l+' characters, and more on some accounts':'LinkedIn usually stops comments at 1,250 characters':'';e.classList.toggle('over',n<0)}
const fbHTML=fb=>{const on=fb.reply||[],first=w=>on.includes(w)?0:1;return'<p id="fbq"><span>What was wrong with the AI’s version?</span><span class="ok" role="status"></span></p>'+chips('What was wrong with the AI’s version?',WHY.reply.slice().sort((a,b)=>first(a)-first(b)).map(w=>'<button data-a="fb" data-k="reply" data-v="'+w+'" aria-pressed="'+on.includes(w)+'">'+w+'</button>').join('')+'<button class="more3" data-a="say">Something else</button>')+'<textarea id="note" data-i="note" rows="1" aria-label="In your own words" placeholder="In your own words">'+esc(fb.note||'')+'</textarea>'};
/* the question turns into a receipt once a reason is really saved */
function receipt(now){const q=$('#fbq'),fb=sel()?.fb,has=!!(fb?.reply?.length||fb?.note?.trim()),p='targets/'+S.sel;if(!q)return;const on=has&&(q.classList.contains('ok')||now||!pend.has(p)&&!busy.has(p));if(on)$('.ok',q).textContent=sel().learned?'Your agent has read this':'Your agent reads this before its next replies';if(q.classList.contains('ok')!==on){q.classList.toggle('ok',on);move(q,[{transform:'translateY(6px)',opacity:.2},{transform:'none',opacity:1}],320)}}
const saved=path=>{if(S.view==='replies'&&path==='targets/'+S.sel)receipt(true)};
/* opens under the text after the first real change; it never takes the caret and asks for nothing */
function ask(on){if(R.ask===on)return;R.ask=on;const f=$('#ffb');f.classList.toggle('on',on);f.firstElementChild.inert=!on;edges()}
function actsHTML(t){const s=st(t);
 if(R.lost)return'<span class="say">An agent removed this post.</span><button class="go" data-a="keepit">Keep it</button><button class="no" data-a="lostnext">Next</button>';
 if(s==='done')return'<span class="say"><i class="dot"></i>Posted'+(t.doneAt?' '+esc(day(t.doneAt.slice(0,10),{low:1,short:1})):'')+'</span><button class="pale" data-a="todo">Bring back</button><input data-i="url" id="url" type="url" placeholder="Link to your reply, to follow its numbers" aria-label="Link to your reply" value="'+esc(t.replyUrl||'')+'">';
 if(s==='skipped')return'<span class="say">Skipped'+((t.fb?.post||[]).length?': '+esc(t.fb.post.join(', ').toLowerCase()):'')+'</span><button class="pale" data-a="todo">Bring back</button>';
 if(S.skip)return'<button class="x" data-a="keep" aria-label="Do not skip"><svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true"><path d="M2 2l10 10M12 2L2 12" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg></button>'+chips('Why skip?',WHY.post.map((w,i)=>'<button data-a="skipnow" data-v="'+w+'">'+w+' <kbd>'+(i+1)+'</kbd></button>').join(''))+'<button class="go last" data-a="skipnow" data-v="" id="skip0">Just skip <kbd>S</kbd></button>';
 const c=copied()&&shown().trim(),off=!shown().trim(),x=off?' aria-disabled="true"':'';return'<a class="'+(c?'no did':'go')+'" id="copy" data-a="copy" href="'+link(t.url)+'"'+x+' target="_blank" rel="noopener"><span class="lab" aria-live="polite"><span>Copy and open</span><span><svg width="15" height="15" viewBox="0 0 15 15" aria-hidden="true"><path d="M2 8l4 4 7-9" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/></svg>Copied</span></span> <kbd>C</kbd></a><button class="'+(c?'go':'pale')+'" id="done" data-a="done"'+x+'>Mark posted <kbd>D</kbd></button><button class="no last" data-a="skip">Skip <kbd>S</kbd></button>'}
/* the dark fill moves to the next step and nothing else does; editing after a copy moves it back, and an empty reply offers neither */
function prime(){const a=$('#copy'),b=$('#done');if(!a||!b||!sel())return;const off=!shown().trim(),c=!off&&copied();for(const e of[a,b])off?e.setAttribute('aria-disabled','true'):e.removeAttribute('aria-disabled');if(b.classList.contains('go')===c)return;a.className=c?'no did':'go';b.className=c?'go':'pale';move(c?b:a,[{transform:'scale(.94)'},{transform:'none'}],460,{easing:EASE.pop})}
/* nothing to post: the line in the empty reply says so, and stirs when somebody tries */
function blank(type){face('mine',type);move($('#reply'),[{transform:'translateX(0)'},{transform:'translateX(7px)',offset:.25},{transform:'translateX(-4px)',offset:.6},{transform:'none'}],320)}
function acts(pop){const a=$('#acts'),t=sel();if(!a||!t)return;a.innerHTML=R.acts=actsHTML(t);if(pop)[...a.children].forEach(e=>!e.matches('.last')&&move(e,[{transform:'translateX(16px)',opacity:0},{transform:'none',opacity:1}],140));edges();requestAnimationFrame(fit)}
function grow(e){if(!e||CSS.supports('field-sizing','content'))return;const x=e.id==='reply'?e.parentElement:e;x.style.height='auto';if(e.id==='reply')e.style.height='0';const h=e.scrollHeight;e.style.height=e.id==='reply'?'':h+'px';x.style.height=h+'px'}
const lift=(e,y=8)=>move(e,[{transform:'translateY('+y+'px)',opacity:.35},{transform:'none',opacity:1}],170);
function light(){const g=Gel($('.gel canvas'));gel=g.ok?g:null;if(!gel)$('.gel canvas').remove();const s=$('.gel');s.onpointerenter=()=>gel?.hot(1);s.onpointerleave=()=>gel?.hot(0);requestAnimationFrame(fit)}
function talk(dir=0){const t=sel();if(!t)return;let first=false;if(!$('.talk')){first=true;stage.innerHTML=talkHTML();light();trouble(trouble.t||'');const o=new ResizeObserver(edges);o.observe($('.read'));o.observe($('.paper'));let y=null;const w=$('#whose');w.onpointerdown=e=>y=e.clientY;w.onpointerup=e=>{if(y!=null&&!wide()&&Math.abs(e.clientY-y)>24)tuck(e.clientY>y);y=null}}
 const h=first?0:$('.paper').offsetHeight,open=st(t)==='todo';R.last=R.lost?null:{id:S.sel,t};since=performance.now();tuck(false);them();R.newer=false;R.v='mine';$('.paper').classList.remove('alt');$('#chg').inert=true;
 /* a new field for every person: the browser keeps its undo history per field, and one person's words must never come back in another's reply */
 const old=$('#reply'),r=old.cloneNode(false),m=mineOf(t);r.style.height='';r.inert=false;r.value=R.seen=m??(t.draft||'');r.placeholder=open?'Nothing to post yet. Write your reply here.':'No reply was saved.';r.readOnly=!open;old.replaceWith(r);grow(r);r.scrollTop=0;
 $('#ver').dataset.k='';if(m!=null&&!edited(t))face('ai');whose(true);const fb=t.fb||{},f=$('#ffb');R.say=!!fb.note;$('.fb').innerHTML=fbHTML(fb);$('.fb').classList.toggle('say',R.say);R.ask=(fb.reply||[]).length>0||!!fb.note||open&&m!=null;f.classList.toggle('on',R.ask);f.firstElementChild.inert=!R.ask;receipt();acts();
 if(!wide()){const b=$('.read');tuck(b.scrollHeight>b.clientHeight+12)}
 if(first)move($('.sheet'),[{transform:'translateY(40px)',opacity:0},{transform:'none',opacity:1}],640,{easing:EASE.soft});else{glide(h);if(dir){lift($('.who h2'),dir*8);lift($('.meta'),dir*8);lift($('.read'),dir*12);lift(R.v==='mine'?r:$('#chg'),dir*8)}}edges()}
/* an agent changed the open post. What they wrote updates in place. The reply changes only while nobody is in it. */
function live(){const t=sel(),r=$('#reply');if(!r)return talk();const inside=document.activeElement===r,note=$('#note'),m=mineOf(t),want=m??(t.draft||'');them(true);
 if(r.value!==want){if(inside){if(m==null)R.newer=r.value===R.seen;if(!R.newer)keep({reply:r.value,learned:false},700)}else{r.value=R.seen=want;grow(r);lift(r)}}
 if(!inside)r.readOnly=st(t)!=='todo';if(document.activeElement!==note&&note.value!==(t.fb?.note||''))note.value=t.fb?.note||'';$$('.fb [data-a=fb]').forEach(b=>b.setAttribute('aria-pressed',(t.fb?.reply||[]).includes(b.dataset.v)));
 whose();if(R.v!=='mine'){const h=paneHTML(),c=$('#chg');if(c.dataset.h!==h){c.dataset.h=h;c.innerHTML=h}}receipt();R.last={id:S.sel,t};if(document.activeElement?.id!=='url'&&R.acts!==actsHTML(t))acts();edges()}
/* deleted by an agent while the words here are worth keeping */
function lose(){const r=$('#reply');if(!r||!R.last||R.last.id!==S.sel||r.value===(R.last.t.draft||'')&&document.activeElement!==r)return false;const path='targets/'+S.sel;clearTimeout(timers[path]);pend.delete(path);R.lost={id:S.sel,t:{...R.last.t,reply:r.value===R.last.t.draft?null:r.value}};acts(1);return true}
function fresh(){Object.assign(R,{v:'mine',sum:false,ask:false,say:false,newer:false,lost:null});S.skip=false}
function go(id,dir){if(!id)return;const same=theDay();S.sel=id;S.fin=false;S.finDay=null;fresh();mode('home');if(theDay()!==same){tint();count();drawQueue()}else current();talk(dir??1)}

function finale(d){fresh();S.fin=true;S.finDay=d;S.sel=null;gel=null;const a=ofDay(d),r=a.filter(x=>st(x.t)==='done').length,k=a.filter(x=>st(x.t)==='skipped').length,nx=[...new Set(all().map(x=>x.t.day))].find(x=>left(x));
 stage.innerHTML='<div class="fin"><h1>'+(d===today()?'Done for today':'Done')+'</h1><p>'+(a.length?r+' posted, '+k+' skipped':'The agent adds new posts here.')+'</p>'+(nx?'<button class="btn" data-a="next" data-v="'+nx+'">Go on with '+esc(day(nx,{low:1}))+', '+left(nx)+' left</button>':'')+'</div>';mode('fin');current();
 [...$('.fin').children].forEach((e,i)=>move(e,[{transform:'translateY(24px)',opacity:0},{transform:'none',opacity:1}],700,{delay:240+i*70}));setTimeout(()=>{bloom?.hit(0,1.2);wake(3000)},calm.matches?0:520)}
const guideAgain=()=>{const y=stage.scrollTop;stage.innerHTML=guideHTML();$$('textarea',stage).forEach(grow);stage.scrollTop=y};
const nextTodo=(d,from)=>{const a=ofDay(d),i=a.findIndex(x=>x.id===from);return(a.slice(i+1).find(x=>st(x.t)==='todo')||a.find(x=>st(x.t)==='todo'))?.id};
function mark(to,extra={}){const id=S.sel,t=sel();if(!t||st(t)===to)return;
 /* the record says what was posted: the copied text, or else the reply on the screen. Only looking at the AI's does not make it the one. */
 if(to==='done'){const c=COP.get(id);if(R.v==='ai'?!words(t).trim():c==null||c===shown()||mineOf(t)==null||edited(t))take();if(!words(t).trim())return blank()}else if(to==='skipped'&&R.v!=='ai'&&(edited(t)||mineOf(t)==null))take();
 const d=t.day,i=ofDay(d).findIndex(x=>x.id===id),was={status:st(t),doneAt:t.doneAt||null,fb:{post:[...(t.fb?.post||[])]}};document.activeElement?.blur();
 save('targets/'+id,{status:to,doneAt:to==='todo'?null:new Date().toISOString(),...extra});
 const back=()=>{save('targets/'+id,was);if(S.view!=='replies'){S.view='replies';navi()}S.fin=false;S.finDay=null;S.sel=id;fresh();mode('home');drawQueue();tint();count();talk(-1)};
 if(to==='todo'){S.skip=false;drawQueue(1);tint();count();return talk(0)}
 const nx=nextTodo(d,id);if(nx){S.sel=nx;fresh();talk(1)}else finale(d);
 undo=back;toast(to==='done'?' marked as posted':' skipped',true,null,t.name);drawQueue();current();bloom?.set(ofDay(d).map(x=>look(x.t)));if(nx)count();wake(1400);
 /* seen thirty times a morning, so it is short: the petal lights up and its row gets a dot. The big moment is the end of the day. */
 if(to==='done'&&nx){bloom?.hit(i,.8);move($$('#list .r').find(x=>x.dataset.v===id)?.querySelector('i'),[{transform:'scale(0)'},{transform:'none'}],320,{easing:EASE.pop})}}
const skipWith=w=>{const t=sel();mark('skipped',w?{fb:{post:[...new Set([...(t.fb?.post||[]),w])]},learned:false}:{})};

/* on Replies a message gets a line of its own under the post, so it never covers anything; elsewhere it floats */
let tt,extra=null;function toast(m,u=true,x=null,name=''){extra=x?.[1];const s=$('#slot'),e=s?s.firstElementChild:$('#toast'),was=s?s.classList.contains('on'):!e.hidden;if(!u)undo=null;e.innerHTML='<span>'+(name?'<b>'+esc(name)+'</b>':'')+esc(m)+'</span>'+(u?'<button data-a="undo">Undo</button>':'')+(x?'<button data-a="extra">'+esc(x[0])+'</button>':'');clearTimeout(tt);tt=setTimeout(fade,7000);if(s){s.classList.add('on');return move(e.firstElementChild,[{transform:'translateY(10px)',opacity:0},{transform:'none',opacity:1}],360)}e.hidden=false;if(!was)move(e,[{transform:'translateY(-90px)'},{transform:'none'}],560,{easing:EASE.pop})}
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
function heard(){const u=unread();return u.length?'<section class="heard"><h2>Waiting for the agent to learn</h2><ul>'+u.map(({id,t})=>'<li><b>'+esc(t.name)+'</b><div>'+esc([...(t.fb?.post||[]),...(t.fb?.reply||[])].join(', '))+(t.fb?.note?'<p>'+esc(t.fb.note)+'</p>':'')+(edited(t)?'<p class="mut">'+diff(t.draft,t.reply)+'</p>':'')+'</div><button class="t" data-a="goto" data-v="'+esc(id)+'">Open</button></li>').join('')+'</ul></section>':''}
function guideHTML(){if(!G)return'<div class="page"><p class="line">The guide is empty.</p></div>';const n=(k,l)=>'<input type="text" inputmode="numeric" data-i="gnum" data-k="'+k+'" aria-label="'+l+'" value="'+nf(G[k])+'" size="'+Math.max(1,nf(G[k]).length)+'">';
 return'<div class="page"><h1 class="line">Each day, find '+n('x','Posts on X')+' posts on X and '+n('linkedin','Posts on LinkedIn')+' on LinkedIn, from people with '+n('min','Fewest followers')+' to '+n('max','Most followers')+' followers.</h1><p class="live">Agents load this live through MCP before every run. They can change it too, and you can undo it. Last changed by '+(G.by==='me'?'you':esc(agentName(G.by)))+' '+esc(day(G.updated,{low:1}))+'.</p>'+chg('x','Posts on X')+chg('linkedin','Posts on LinkedIn')+chg('min','Fewest followers')+chg('max','Most followers')+'<div class="cols"><div>'+area('who','Who to reply to')+items('topics')+items('skip')+'<div class="f"><h3>Lessons about finding</h3><div id="les-find">'+lessons('find')+'</div></div></div><div>'+area('voice','How I reply')+area('own','How I write posts','For example: how they open, how long they are, what I never do')+items('facts')+'<div class="f"><h3>Lessons about writing</h3><div id="les-write">'+lessons('write')+'</div></div></div></div>'+heard()+'</div>'}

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
 if(S.view==='replies'){fresh();if(!sel())S.sel=nextTodo(last())||null;stage.innerHTML='';gel=null;if(S.sel){S.fin=false;S.finDay=null;mode('home');drawQueue(1);talk();if(dir)$$('.r').slice(0,16).forEach((r,i)=>move(r,[{transform:'translateX(-24px)',opacity:0},{transform:'none',opacity:1}],420,{delay:i*14}))}else if(last()){drawQueue(1);finale(last())}else{mode('home');stage.innerHTML='<p class="load">No posts yet. The agent adds them here.</p>'}count()}
 else if(S.view==='drafts')renderDrafts(dir);
 else{gel=null;mode('mark');stage.innerHTML=S.view==='guide'?guideHTML():postsHTML();stage.scrollTop=0;$$('textarea',stage).forEach(grow);if(dir)[...$('.page').children].slice(0,6).forEach((e,i)=>move(e,[{transform:'translateX('+dir*46+'px)',opacity:0},{transform:'none',opacity:1}],520,{delay:i*36}));if(S.view==='posts'){rise();ring(S.row)}}}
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
 copy(b,e){if(!shown().trim()){e.preventDefault();return blank(!!e.detail)}if(R.v==='chg')face('mine');take();const id=S.sel,t=sel(),s=shown();whose();gel?.pulse();
  /* the button says Copied only once the text really is on the clipboard, and keeps saying it until the text changes: the page is out of sight meanwhile */
  put(s,t.plat).then(()=>{COP.set(id,s);if(S.sel===id)prime()},()=>{if(S.sel!==id)return;const r=$('#reply');if(R.v==='mine'){r.focus();r.select()}else getSelection().selectAllChildren($('#chg'));toast('Copying is blocked. The text is selected, so copy it yourself.',false)})},
 done(b,e){if(!shown().trim())return blank(!!e.detail);mark('done')},todo:()=>mark('todo'),
 view:b=>peek(b.dataset.v==='sum'),ver:b=>face(b.dataset.v),tuck:()=>tuck(!$('.talk .sheet').classList.contains('tuck')),
 along(b){const c=b.previousElementSibling,end=c.classList.contains('at-end');c.scrollBy({left:(end?-1:1)*c.scrollWidth,behavior:calm.matches?'auto':'smooth'})},
 newer(){R.newer=false;const r=$('#reply');r.value=R.seen=words(sel());whose();prime();lift(r)},
 say(){R.say=true;$('.fb').classList.add('say');$('#note').focus({preventScroll:true})},
 keepit(){const{id,t}=R.lost;R.lost=null;pend.delete('targets/'+id);disk.set('w:targets/'+id,null);trouble('');create('targets/'+id,{...t});drawQueue();talk(0)},lostnext(){const n=nextTodo(R.lost.t.day)||nextTodo(last());fresh();n?go(n,1):finale(last())},
 skip(){S.skip=true;acts(1);$('#skip0')?.focus({preventScroll:true})},keep(){S.skip=false;acts(1)},skipnow:b=>skipWith(b.dataset.v),
 extra(){const f=extra;hush();f?.()},
 undo(){if(!undo)return;const u=undo;undo=null;hush();u()},
 fb(b){const t=sel(),k=b.dataset.k,a=[...(t.fb?.[k]||[])],i=a.indexOf(b.dataset.v);i<0?a.push(b.dataset.v):a.splice(i,1);keep({fb:{[k]:a},learned:false});b.setAttribute('aria-pressed',i<0);receipt();move(b,[{transform:'scale(.9)'},{transform:'none'}],420,{easing:EASE.pop})},
 gundo(b){const k=b.dataset.v,c=G.log[k],v=G[k];setG(k,c.was,0);guideAgain();undo=()=>{save('guide/main',{[k]:v,log:{[k]:c}});if(S.view==='guide')guideAgain()};toast('Changed back')},
 lon(b){const l=L.get(b.dataset.v);save('lessons/'+b.dataset.v,{on:!l.on});b.setAttribute('aria-checked',!!l.on);b.closest('.les').classList.toggle('off',!l.on)},
 ladd(b){const k=b.dataset.v,id='h'+Date.now().toString(36);create('lessons/'+id,{kind:k,text:'',why:'',on:true,by:'me',at:new Date().toISOString()});$('#les-'+k).innerHTML=lessons(k);const t=$('[data-id="'+id+'"]');t.focus();move(t.closest('.les'),[{transform:'translateY(16px)',opacity:0},{transform:'none',opacity:1}],420)},
 goto(b){S.view='replies';S.sel=b.dataset.v;render(-1);current()},
 kind(b){S.kind=b.dataset.v;S.row=null;S.more=30;posts()},site(b){const k=b.dataset.v;S.on[k]=!S.on[k];if(!S.on.x&&!S.on.linkedin)S.on[k==='x'?'linkedin':'x']=true;S.row=null;posts()},
 sort(b){S.sort=b.dataset.v;$('#plist').innerHTML=postList();$('[data-a=sort][data-v='+S.sort+']').focus()},row:b=>openRow(b.dataset.v),more(){S.more+=40;$('#plist').innerHTML=postList()}};
function posts(){$$('.keys button').forEach(b=>b.setAttribute('aria-pressed',b.dataset.a==='kind'?S.kind===b.dataset.v:S.on[b.dataset.v]));$('#sea').innerHTML=sea();$('#plist').innerHTML=postList();rise()}
const inp={
 find(e){S.q=e.value;$('#list').innerHTML=listHTML();pill(1)},
 reply(e){const t=sel(),had=mineOf(t)!=null;R.newer=false;R.seen=e.value;keep({reply:e.value===t.draft?null:e.value,learned:false},700);setAside(S.sel,null);grow(e);prime();gauge();remark(S.sel);const has=mineOf(t)!=null;if(has!==had){whose();if(has){gel?.pulse();ask(true)}}edges()},
 note(e){grow(e);keep({fb:{note:e.value},learned:false},700);receipt()},
 guide(e){grow(e);setG(e.dataset.k,e.value)},
 item(e){const b=e.closest('.li'),k=b.dataset.k;if(e.value.includes('\n')){const v=e.value.split('\n').map(x=>x.trim());e.value=v[0];v.slice(1).reverse().forEach(x=>e.insertAdjacentHTML('afterend',itemHTML(k,x)));(e.nextElementSibling||e).focus()}$$('textarea',b).forEach(grow);if($$('textarea',b).at(-1).value.trim())b.insertAdjacentHTML('beforeend',itemHTML(k,''));setG(k,$$('textarea',b).map(x=>x.value.trim()).filter(Boolean).join('\n'))},
 gnum(e){const v=parseInt(e.value.replace(/\D/g,''),10);e.size=Math.max(1,e.value.length);if(Number.isFinite(v))setG(e.dataset.k,v)},
 lesson(e){grow(e);save('lessons/'+e.dataset.id,{text:e.value},700)}};
document.addEventListener('scroll',e=>{tip();const x=e.target;if(x.matches?.('.read,#reply,#chg,.chips')){edge(x);if(x.matches('.read')&&!R.sum&&S.sel)PLACE.set(S.sel,x.scrollTop)}},true);
/* a press on a button keeps the caret in the text: closing a phone keyboard first would move the button away from the finger */
document.addEventListener('mousedown',e=>{if(document.activeElement?.id==='reply'&&e.target.closest('.talk :is(button,a)'))e.preventDefault()});
document.addEventListener('focusin',e=>{if(e.target.id==='reply')tuck(false)});
/* a press on the post, not a scroll or a selection. It is judged by where it began: closing the keyboard moves the page in between. */
let onPost=null;document.addEventListener('pointerdown',e=>onPost=!wide()&&e.target.closest?.('.read')&&!e.target.closest('a')?{x:e.clientX,y:e.clientY}:null);document.addEventListener('pointercancel',()=>onPost=null);
document.addEventListener('pointerup',e=>{const o=onPost;onPost=null;if(!o||Math.hypot(e.clientX-o.x,e.clientY-o.y)>8||String(getSelection()))return;const b=$('.read');if(b&&(document.activeElement?.id==='reply'||b.scrollHeight>b.clientHeight+12))setTimeout(()=>tuck(true),0)});
document.addEventListener('focusout',e=>{if(e.target.id==='reply')setTimeout(()=>{if(document.activeElement?.id!=='reply'&&R.newer)act.newer()},0)});
document.addEventListener('click',e=>{tip();const b=e.target.closest('[data-a]');if(b&&act[b.dataset.a])act[b.dataset.a](b,e);else if(e.target.closest('#chg')&&!String(getSelection()))face('mine',st(sel())==='todo');else if(e.target.closest('.tuck #whose'))tuck(false);else if(e.target.closest('.sea')){const o=near(e);if(o)openRow(o.id,true)}});
document.addEventListener('input',e=>{const k=e.target.dataset?.i;if(inp[k])inp[k](e.target)});
document.addEventListener('change',e=>{const k=e.target.dataset?.i;if(k==='gnum')e.target.value=nf(G[e.target.dataset.k]);if(k==='plink'&&e.target.value.trim())linkPost(e.target.dataset.id,e.target.value.trim());if(k==='url'){const u=e.target.value.trim(),t=sel();if(u&&!platOf(u))return toast('That is not a link to X or LinkedIn',false);keep({replyUrl:u});if(u){track(u,'reply',words(t),t.handle||t.name);toast('Added to My posts',false)}}});
document.addEventListener('submit',e=>{e.preventDefault();if(e.target.dataset.f==='add'){const u=e.target.url.value.trim(),id=track(u,'post');if(!id)return toast('That is not a link to X or LinkedIn',false);S.kind=Q.get(id).kind;S.on={x:true,linkedin:true};S.sort='date';S.row=id;e.target.reset();posts();toast('Added. The agent fills in the rest.',false)}});
function near(e){const s=$('.sea svg');if(!s||!pts.length)return null;const r=s.getBoundingClientRect(),k=s.viewBox.baseVal.width/r.width,x=(e.clientX-r.left)*k,y=(e.clientY-r.top)*k;let b=null,d=34;for(const o of pts){const q=Math.max(0,Math.hypot(o.x-x,o.y-y)-o.r);if(q<d){d=q;b=o}}return b}
function tip(txt,x,y){const t=$('#tip');if(!txt){t.hidden=true;return}const was=t.hidden;if(t.textContent!==txt)t.textContent=txt;t.hidden=false;const X=Math.max(8,Math.min(x+16,innerWidth-t.offsetWidth-8)),Y=y>t.offsetHeight+24?y-t.offsetHeight-14:y+22;t.style.transform='translate('+X+'px,'+Y+'px)';if(was)move(t,[{opacity:0},{opacity:1}],140)}
document.addEventListener('pointermove',e=>{if(e.pointerType==='touch')return;if(bloom&&body.dataset.mode!=='mark'&&!small()){const r=$('#flower').getBoundingClientRect();bloom.look(Math.max(-1,Math.min(1,(e.clientX-r.left-r.width/2)/900)),-Math.max(-1,Math.min(1,(e.clientY-r.top-r.height/2)/900)))}
 if(e.target.closest?.('#flower')&&body.dataset.mode!=='mark'&&!small()){const o=ofDay(theDay())[petalAt(e)];$('#flower').style.cursor=o?'pointer':'default';return tip(o&&o.t.name+(st(o.t)==='done'?', posted':st(o.t)==='skipped'?', skipped':''),e.clientX,e.clientY)}
 if(e.target.closest?.('.sea')){const o=near(e);ring(o?.id||S.row);if(!o)return tip();const s=snap(o.p),x=(o.p.text||'').replace(/\s+/g,' ');return tip((x.length>90?x.slice(0,88)+'…':x)+' '+nf(s.views)+' views, '+nf(s.eng||0)+' engagement',e.clientX,e.clientY)}tip()});
/* Letters are shortcuts only when they stand alone. A run of them is somebody typing whose field is gone, and does nothing. */
let noise=0,since=0;
document.addEventListener('keydown',e=>{if(e.target.dataset?.i==='item'){const b=e.target.closest('.li');if(e.key==='Backspace'&&!e.target.value&&e.target.previousElementSibling){e.preventDefault();const p=e.target.previousElementSibling;if(e.target.nextElementSibling)e.target.remove();p.focus();p.setSelectionRange(p.value.length,p.value.length);return}}
 const f=/^(TEXTAREA|INPUT)$/.test(e.target.tagName),now=performance.now();if(S.view==='replies'&&e.key==='Enter'&&(e.ctrlKey||e.metaKey)&&stage.contains(e.target)){e.preventDefault();if(!e.repeat)$('#acts .go')?.click();return}if(e.key==='Escape'){noise=0;if(e.target.id==='find'){S.find=false;S.q='';drawQueue(1);current()}else if(f)e.target.blur();else if(S.skip){S.skip=false;acts(1)}else if(R.v!=='mine'&&S.view==='replies')face('mine');else body.classList.remove('qopen');return}
 if(e.target.id==='find'&&e.key==='Enter'){const r=$('.r');if(r)r.click();return}
 if(!f&&(e.metaKey||e.ctrlKey)&&e.key.toLowerCase()==='z'&&undo){e.preventDefault();return act.undo()}
 if(f){if(e.key.length===1)noise=now;return}if(e.metaKey||e.ctrlKey||e.altKey)return;const k=e.key.toLowerCase();if(S.view==='replies'&&(k.length===1||k==='enter')){const skipKey=S.skip&&(k==='s'||WHY.post[k-1]);if(now-noise<400||!skipKey&&(/[dsc]/.test(k)&&now-since<350||!/[jkvdscu\/ ]|enter/.test(k))){noise=now;return e.preventDefault()}}if(k==='u')return act.undo();if(S.view==='drafts'&&(k==='j'||k==='k')){const r=$$('#dl .r'),n=r[r.findIndex(x=>x.dataset.v===(D.id||''))+(k==='j'?1:-1)];if(n){e.preventDefault();n.click();$('#post').blur()}return}if(S.view!=='replies')return;
 if(k==='/'){e.preventDefault();return S.find?$('#find').focus():act.find()}
 if(k==='j'||k==='k'||(e.key==='ArrowDown'||e.key==='ArrowUp')&&!e.target.closest('.read')){const v=$$('.r').map(r=>r.dataset.v),d=k==='j'||e.key==='ArrowDown'?1:-1,i=v.indexOf(S.sel),n=v[i<0?0:i+d];if(n){e.preventDefault();document.activeElement?.blur();go(n,d)}return}
 if(S.fin)return;if(k==='v')return $('#view button')?peek(!R.sum):null;
 if((e.key===' '&&!e.target.closest('button,a')||e.key==='PageDown'||e.key==='PageUp')&&!e.target.closest('.read')){const d=$('.read');if(d){e.preventDefault();d.scrollBy({top:(e.key==='PageUp'||e.shiftKey?-1:1)*d.clientHeight*.85,behavior:calm.matches?'auto':'smooth'})}return}
 const t=sel();if(!t||S.fin||R.lost||st(t)!=='todo'||e.repeat)return;
 if(S.skip){if(k==='s'){e.preventDefault();return skipWith('')}if(WHY.post[k-1]){e.preventDefault();return skipWith(WHY.post[k-1])}}
 if(k==='enter'){if(e.target.closest('button,a')&&!e.target.closest('.r[aria-current]'))return;e.preventDefault();face('mine',true);const r=$('#reply');r.setSelectionRange(r.value.length,r.value.length)}else if(k==='c'){if(S.skip){S.skip=false;acts()}$('#copy')?.click()}else if(k==='d')act.done(null,{});else if(k==='s')act.skip()});
/* back from the site after copying: point at the one thing left to do */
document.addEventListener('visibilitychange',()=>{if(!document.hidden&&S.view==='drafts'&&D.copied){gel?.pulse();move($('#dposted'),[{transform:'scale(1)'},{transform:'scale(1.07)',offset:.3},{transform:'none'}],700,{easing:'ease-out',delay:120})}else if(!document.hidden&&S.view==='replies'&&!S.fin&&sel()&&copied()){gel?.pulse();move($('#done'),[{transform:'scale(1)'},{transform:'scale(1.07)',offset:.3},{transform:'none'}],700,{easing:'ease-out',delay:120})}});
/* the room that is really visible: a phone keyboard takes some of it, and on iOS the page does not hear about that */
function room(){const v=window.visualViewport,on=v&&Math.abs(v.scale-1)<.01,h=on?v.height:innerHeight,s=body.style;s.setProperty('--vh',h+'px');s.setProperty('--kb',small()&&on?Math.max(0,innerHeight-v.height-v.offsetTop)+'px':'0px');body.classList.toggle('low',h<620);body.classList.toggle('tiny',h<440)}
room();window.visualViewport?.addEventListener('resize',room);addEventListener('resize',room);
let rz;addEventListener('resize',()=>{clearTimeout(rz);rz=setTimeout(()=>{if(!ready.size)return;fit();navi(1);pill(1);if(S.view==='replies'&&$('.talk')){grow($('#reply'));slide(1);edges()}if(S.view==='posts'){$('#sea').innerHTML=sea();ring(S.row)}},120)});

/* ---------- one clock for both canvases; slows down when nothing is happening */
let pt=0,ft=0,gt=0,slow=0;
function tick(now){requestAnimationFrame(tick);if(document.hidden)return;const raw=now-pt;pt=now;const busy=now<awake,gap=calm.matches?400:busy?0:body.dataset.mode==='mark'?66:33;
 if(bloom&&now-ft>=gap-2){const d=Math.min(.05,(now-ft)/1000);ft=now;bloom.frame(d);if(busy){slow=raw>42?slow+1:Math.max(0,slow-1);if(slow>14&&fit.q>.3){fit.q*=.65;slow=0;fit()}}}
 if(gel&&now-gt>=(calm.matches?400:busy?16:33)-2){gel.frame(Math.min(.05,(now-gt)/1000));gt=now}}

/* ---------- start */
/* a reload opens the same person at the same place in the post */
const stay=()=>{if(ready.size===ALL)tab.set('at',{sel:S.sel,y:[...PLACE].slice(-60),cop:[...COP].slice(-60)})};addEventListener('pagehide',stay);document.addEventListener('visibilitychange',()=>document.hidden&&stay());
function resume(){for(const k of disk.keys('mine:')){const id=k.slice(5);T.has(id)?MINE.set(id,disk.get(k)):disk.set(k,null)}const a=tab.get('at');if(!a)return;for(const[k,v]of a.y||[])PLACE.set(k,v);for(const[k,v]of a.cop||[])COP.set(k,v);const t=T.get(a.sel);if(t&&(st(t)==='todo'||t.day===last()))S.sel=a.sel}
const start=async()=>{const h=location.hash.slice(1);if(ORDER.includes(h))S.view=h;if(S.view!=='replies')body.dataset.mode='mark';
 const b=Bloom($('#bloom'));if(b.ok)bloom=b;else $('#flower').style.background='radial-gradient(circle at 40% 35%,#ffb59a,#ef4a2b 40%,#7d86ee 68%,transparent 70%)';fit();requestAnimationFrame(tick);
 tools();const ok=await connect(()=>{resume();render();wake(2600)},change);if(!ok)stage.innerHTML='<p class="load">Sign in and open this page in Artifacts to see your replies.</p>';document.fonts?.ready.then(()=>{if(ready.size===ALL){navi(1);pill(1);slide(1)}})};
