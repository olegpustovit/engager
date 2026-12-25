'use strict';
const stage=$('#stage'),queue=$('#queue'),body=document.body,small=()=>innerWidth<=860;
const WHY={post:['Wrong person','Off topic','Too old','Nothing to add'],reply:['Sounds like AI','Too generic','Pointless question','Not true about me','Too long']};
const S={view:'replies',sel:null,fin:false,q:'',find:false,open:{},copied:null,skip:false,wrong:false,diff:false,kind:'post',on:{x:true,linkedin:true},sort:'date',more:30,row:null};
let undo=null,bloom=null,gel=null,awake=0;
const wake=(ms=1600)=>awake=Math.max(awake,performance.now()+ms);

/* ---------- the flower */
const sel=()=>T.get(S.sel),theDay=()=>S.finDay||sel()?.day||last();
function tint(){if(!bloom)return;bloom.set(ofDay(theDay()).map(x=>st(x.t)));wake()}
function count(){const d=theDay();if(!d)return;const n=left(d),e=$('#count');if(!$('.d',e))e.innerHTML='<span class="d"></span><span class="l"></span>';roll($('.d',e),n);$('.l',e).textContent='left '+(d===today()?'today':'from '+day(d,{low:1}));e.setAttribute('aria-label',n+' left. '+(S.view==='replies'?'Show the list':'Go to replies'))}
function fit(){const c=$('#bloom'),s=Math.round(Math.min(760,$('#flower').offsetWidth*Math.max(1.5,Math.min(devicePixelRatio||1,2)))*fit.q);if(c.width!==s||c.height!==s)c.width=c.height=Math.max(64,s);const g=$('.gel canvas');if(g){g.width=260;g.height=Math.max(20,Math.round(260*g.offsetHeight/Math.max(1,g.offsetWidth)))}wake()}
fit.q=1;
function mode(m){if(body.dataset.mode===m)return;const f=$('#flower'),a=f.getBoundingClientRect();body.dataset.mode=m;const b=f.getBoundingClientRect();
 if(a.width&&b.width)move(f,[{transformOrigin:'0 0',transform:'translate('+(a.left-b.left)+'px,'+(a.top-b.top)+'px) scale('+a.width/b.width+')'},{transformOrigin:'0 0',transform:'none'}],760,{easing:EASE.soft});fit()}
const where=i=>{const r=$('#flower').getBoundingClientRect(),c=bloom?.cells()[i]||{x:0,y:0};return{x:r.left+(c.x/1.13+1)/2*r.width,y:r.top+(1-c.y/1.13)/2*r.height}};
const petalAt=e=>{const r=$('#flower').getBoundingClientRect();return bloom?bloom.at(((e.clientX-r.left)/r.width*2-1)*1.13,(1-(e.clientY-r.top)/r.height*2)*1.13):-1};

/* ---------- the list */
const isOpen=d=>S.q?true:S.open[d]??(d===last()||d===theDay());
function rows(){const q=S.q.toLowerCase();return all().filter(({t})=>!q||[t.name,t.handle,t.role,t.text,t.why,words(t)].join(' ').toLowerCase().includes(q))}
function listHTML(){const rs=rows();if(!T.size)return'<p class="sec">No posts yet. The agent adds them here.</p>';if(!rs.length)return'<p class="sec">Nobody matches “'+esc(S.q)+'”.</p>';let h='',cur='',pl='';
 for(const{id,t}of rs){if(t.day!==cur){cur=t.day;pl='';if(cur!==last()||S.q){const n=left(cur);h+='<button class="sec d" data-a="day" data-v="'+cur+'" aria-expanded="'+isOpen(cur)+'"><span>'+esc(day(cur,{week:1}))+'</span><span class="num">'+(n||'')+'</span></button>'}}
  if(!isOpen(cur))continue;
  if(t.plat!==pl){const f=!pl;pl=t.plat;h+='<div class="sec"><span>'+SITE[pl]+'</span>'+(f&&!S.q?(cur===last()?(S.find?'':'<button data-a="find">Find</button>'):left(cur)?'<button data-a="skipday" data-v="'+cur+'">Skip all</button>':''):'')+'</div>'}
  h+='<button class="r '+st(t)+'" data-a="sel" data-v="'+esc(id)+'"'+(id===S.sel&&!S.fin?' aria-current="true"':'')+'><span>'+esc(t.name)+'</span>'+(st(t)==='todo'?'':'<i role="img" aria-label="'+(st(t)==='done'?'Replied':'Skipped')+'"></i>')+'</button>'}
 return h}
function drawQueue(quick){queue.setAttribute('aria-label','Posts to reply to');if(!$('#list'))queue.innerHTML='<div class="in"><i id="pill" hidden></i><div id="fbox"></div><div id="list"></div></div>';
 const fb=$('#fbox');if(S.find&&!$('#find'))fb.innerHTML='<input id="find" type="search" data-i="find" placeholder="Name or words" aria-label="Find a post">';else if(!S.find)fb.innerHTML='';
 const f=document.activeElement?.closest?.('#list [data-a]'),k=f&&[f.dataset.a,f.dataset.v];$('#list').innerHTML=listHTML();if(k)$$('#list [data-a='+k[0]+']').find(x=>x.dataset.v===k[1])?.focus({preventScroll:true});pill(quick)}
function pill(quick){const p=$('#pill'),r=$('.r[aria-current]');if(!p)return;if(!r){p.hidden=true;p.style.height=0;return}const q=p.hidden||quick;p.hidden=false;flow(p,{p:r.offsetTop,s:r.offsetHeight},'y',q)}
function current(){$$('.r').forEach(r=>r.dataset.v===S.sel&&!S.fin?r.setAttribute('aria-current','true'):r.removeAttribute('aria-current'));pill();
 const r=$('.r[aria-current]');if(r){const a=r.offsetTop-queue.scrollTop,h=queue.clientHeight;if(a<60||a>h-110)queue.scrollTo({top:r.offsetTop-h*.35,behavior:calm.matches?'auto':'smooth'})}}

/* ---------- their post, your reply */
function talkHTML(){return'<div class="talk"><div class="them" tabindex="-1"><div></div></div><section class="sheet" aria-label="Your reply"><textarea id="reply" data-i="reply" aria-label="Your reply" spellcheck="true"></textarea><div class="foot"><button class="t" data-a="wrong" aria-expanded="false">What is wrong with this reply?</button><span id="ed"></span></div><div class="fold" id="fdiff"><div><p class="diff"></p></div></div><div class="fold" id="ffb"><div><div class="fb"></div></div></div><div class="gel"><canvas aria-hidden="true"></canvas><div class="acts" id="acts"></div></div></section></div>'}
function themHTML(t){return'<h2>'+esc(t.name)+'</h2><div class="meta"><span>'+esc([t.fol?nf(t.fol)+' followers':'',t.role].filter(Boolean).join(', ')||SITE[t.plat])+(t.posted?', '+esc(day(t.posted,{low:1,short:1})):'')+'</span><a class="t" href="'+link(t.url)+'" target="_blank" rel="noopener">Open on '+SITE[t.plat]+'</a></div>'+(t.text?'<p class="said">'+esc(t.text)+'</p>':'<p class="said">'+esc((t.why||'').replace(/^\w/,c=>c.toUpperCase()))+'</p><p class="why sm">This is the agent’s summary. It did not save the post itself.</p>')}
const fbHTML=fb=>['reply'].map(k=>'<div class="chips" role="group" aria-label="What is wrong">'+WHY[k].map(w=>'<button data-a="fb" data-k="'+k+'" data-v="'+w+'" aria-pressed="'+(fb[k]||[]).includes(w)+'">'+w+'</button>').join('')+'</div>').join('')+'<textarea id="note" data-i="note" rows="1" aria-label="In your own words" placeholder="Or say it in your own words. The agent learns from this.">'+esc(fb.note||'')+'</textarea>';
function actsHTML(t){const s=st(t);
 if(s==='done')return'<span class="say">Replied'+(t.doneAt?' '+esc(day(t.doneAt.slice(0,10),{low:1,short:1})):'')+'</span><input data-i="url" id="url" type="url" placeholder="Paste a link to your reply to follow its numbers" aria-label="Link to your reply" value="'+esc(t.replyUrl||'')+'"><button class="no" data-a="todo">Not replied</button>';
 if(s==='skipped')return'<span class="say">Skipped'+((t.fb?.post||[]).length?': '+esc(t.fb.post.join(', ').toLowerCase()):'')+'</span><button class="go" data-a="todo">Bring back</button>';
 if(S.skip)return'<span class="say ask">Why skip?</span><div class="chips" role="group" aria-label="Why skip?"><button data-a="skipnow" data-v="" id="skip0">Just skip <kbd>S</kbd></button>'+WHY.post.map((w,i)=>'<button data-a="skipnow" data-v="'+w+'">'+w+' <kbd>'+(i+1)+'</kbd></button>').join('')+'<button class="x" data-a="keep" aria-label="Do not skip"><svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true"><path d="M2 2l10 10M12 2L2 12" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg></button></div>';
 const c=S.copied===S.sel;
 return'<a class="'+(c?'no':'go')+'" id="copy" data-a="copy" href="'+link(t.url)+'" target="_blank" rel="noopener">Copy and open <kbd>C</kbd></a><button class="'+(c?'go':'no')+'" id="done" data-a="done">Mark replied <kbd>D</kbd></button><button class="no" data-a="skip">Skip <kbd>S</kbd></button>'}
function acts(pop){const a=$('#acts'),t=sel();if(!a||!t)return;a.innerHTML=actsHTML(t);if(pop)[...a.children].forEach((e,i)=>move(e,[{transform:'translateY(14px) scale(.94)',opacity:0},{transform:'none',opacity:1}],460,{easing:EASE.pop,delay:i*28}));requestAnimationFrame(fit)}
function grow(e){if(e&&!CSS.supports('field-sizing','content')){e.style.height='auto';e.style.height=e.scrollHeight+'px'}}
function extras(){const t=sel(),e=edited(t);$('#ed').innerHTML=e?'<button class="t" data-a="diff" aria-expanded="'+S.diff+'">'+(S.diff?'Hide changes':'Show changes')+'</button>&emsp;<button class="t" data-a="restore">Undo my edits</button>':'';if(!e)S.diff=false;$('#fdiff').classList.toggle('on',S.diff);if(S.diff)$('.diff').innerHTML=diff(t.draft,t.reply)}
function wrong(on){S.wrong=on;$('#ffb').classList.toggle('on',on);$('[data-a=wrong]').setAttribute('aria-expanded',on)}
function light(){const g=Gel($('.gel canvas'));gel=g.ok?g:null;if(!gel)$('.gel canvas').remove();const s=$('.gel');s.onpointerenter=()=>gel?.hot(1);s.onpointerleave=()=>gel?.hot(0);requestAnimationFrame(fit)}
function talk(dir=0){const t=sel();if(!t)return;let first=false;if(!$('.talk')){first=true;stage.innerHTML=talkHTML();light()}
 const th=$('.them>div'),r=$('#reply');th.innerHTML=themHTML(t);$('.them').scrollTop=0;r.value=words(t);r.scrollTop=0;r.readOnly=st(t)!=='todo';grow(r);$('.fb').innerHTML=fbHTML(t.fb||{});wrong(st(t)==='todo'&&hasFb(t));extras();acts();
 const y=first?26:dir*30;if(first||dir){[...th.children].forEach((e,i)=>move(e,[{transform:'translateY('+y+'px)',opacity:0},{transform:'none',opacity:1}],420,{delay:i*32}));move(r,[{transform:'translateY('+y*.6+'px)',opacity:0},{transform:'none',opacity:1}],440,{delay:70});if(first)move($('.sheet'),[{transform:'translateY(60px)',opacity:0},{transform:'none',opacity:1}],760,{easing:EASE.soft})}}
function go(id,dir){if(!id)return;const same=theDay();S.sel=id;S.fin=false;S.finDay=null;S.skip=false;S.diff=false;S.copied=null;mode('home');if(theDay()!==same){tint();count();drawQueue()}else current();talk(dir??1)}

function finale(d){S.fin=true;S.finDay=d;S.sel=null;gel=null;const a=ofDay(d),r=a.filter(x=>st(x.t)==='done').length,k=a.filter(x=>st(x.t)==='skipped').length,nx=[...new Set(all().map(x=>x.t.day))].find(x=>left(x));
 stage.innerHTML='<div class="fin"><h1>'+(d===today()?'Done for today':'Done')+'</h1><p>'+(a.length?r+' replied, '+k+' skipped':'The agent adds new posts here.')+'</p>'+(nx?'<button class="btn" data-a="next" data-v="'+nx+'">Go on with '+esc(day(nx,{low:1}))+', '+left(nx)+' left</button>':'')+'</div>';mode('fin');current();
 [...$('.fin').children].forEach((e,i)=>move(e,[{transform:'translateY(24px)',opacity:0},{transform:'none',opacity:1}],700,{delay:240+i*70}));setTimeout(()=>{bloom?.hit(0,1.2);wake(3000)},calm.matches?0:520)}
const guideAgain=()=>{const y=stage.scrollTop;stage.innerHTML=guideHTML();$$('textarea',stage).forEach(grow);stage.scrollTop=y};
const nextTodo=(d,from)=>{const a=ofDay(d),i=a.findIndex(x=>x.id===from);return(a.slice(i+1).find(x=>st(x.t)==='todo')||a.find(x=>st(x.t)==='todo'))?.id};
function mark(to,extra={}){const id=S.sel,t=sel();if(!t||st(t)===to)return;const d=t.day,i=ofDay(d).findIndex(x=>x.id===id),was={status:st(t),doneAt:t.doneAt||null,fb:{post:[...(t.fb?.post||[])]}},rc=$('#reply').getBoundingClientRect();
 save('targets/'+id,{status:to,doneAt:to==='todo'?null:new Date().toISOString(),...extra});
 undo=()=>{save('targets/'+id,was);if(S.view!=='replies'){S.view='replies';navi()}S.fin=false;S.finDay=null;S.sel=id;S.skip=false;S.copied=null;mode('home');drawQueue();tint();count();talk(-1)};
 if(to==='todo'){S.skip=false;drawQueue(1);tint();count();return talk(0)}
 toast((to==='done'?'Replied to ':'Skipped ')+t.name);bloom?.hold(i,true);const nx=nextTodo(d,id);
 if(nx){S.sel=nx;S.skip=false;S.diff=false;S.copied=null;talk(1)}else finale(d);
 drawQueue();current();bloom?.set(ofDay(d).map(x=>st(x.t)));wake(2600);
 fly({left:rc.left,top:rc.top,width:rc.width,height:rc.height},where(i),to==='done'?'sent':'skip',()=>{bloom?.hold(i,false);bloom?.hit(i,to==='done'?1:.55);wake(2400);if(theDay()===d)count()})}
const skipWith=w=>{const t=sel();mark('skipped',w?{fb:{post:[...new Set([...(t.fb?.post||[]),w])]},learned:false}:{})};

let tt,extra=null;function toast(m,u=true,x=null){extra=x?.[1];const e=$('#toast'),was=!e.hidden;e.innerHTML='<span>'+esc(m)+'</span>'+(u?'<button data-a="undo">Undo</button>':'')+(x?'<button data-a="extra">'+esc(x[0])+'</button>':'');e.hidden=false;if(!was)move(e,[{transform:'translateY(-90px)'},{transform:'none'}],560,{easing:EASE.pop});clearTimeout(tt);tt=setTimeout(hush,7000)}
function hush(){undo=null;const e=$('#toast');if(e.hidden)return;const a=move(e,[{transform:'none'},{transform:'translateY(-90px)'}],220,{easing:EASE.in});a.onfinish=()=>e.hidden=true}

/* ---------- guide */
const setG=(k,v,wait=700)=>{save('guide/main',{[k]:v,by:'me',updated:today(),...(G.log?.[k]?{log:{[k]:null}}:{})},wait);$('#c-'+k)?.remove()};
/* agents change the guide through MCP; every change says who, why, and can be undone */
const chg=(k,l)=>{const c=G.log?.[k];return c?'<p class="chg" id="c-'+k+'">'+(l?l+' changed':'Changed')+' by '+esc(agentName(c.by))+' '+esc(day(c.at.slice(0,10),{low:1,short:1}))+(l?', was '+nf(c.was):'')+(c.why?'. '+esc(c.why.replace(/\.$/,''))+'.':'.')+' <button class="t" data-a="gundo" data-v="'+k+'">Undo</button></p>':''};
const area=(k,l,ph='')=>'<div class="f"><label for="g-'+k+'">'+l+'</label>'+chg(k)+'<textarea id="g-'+k+'" rows="1" data-i="guide" data-k="'+k+'" placeholder="'+ph+'">'+esc(G[k])+'</textarea></div>';
const NAME={topics:'Topics',skip:'Leave out',facts:'True things about me'},itemHTML=(k,v)=>'<textarea rows="1" data-i="item" aria-label="'+NAME[k]+'" placeholder="Add one more">'+esc(v)+'</textarea>';
const items=k=>'<div class="f"><h3>'+NAME[k]+'</h3>'+chg(k)+'<div class="li" data-k="'+k+'">'+[...(G[k]||'').split('\n').filter(x=>x.trim()),''].map(v=>itemHTML(k,v)).join('')+'</div></div>';
const lessons=k=>[...L.entries()].filter(([,l])=>l.kind===k).sort((a,b)=>(a[1].at||'').localeCompare(b[1].at||'')||a[0].localeCompare(b[0])).map(([id,l])=>'<div class="les'+(l.on?'':' off')+'"><div><textarea rows="1" data-i="lesson" data-id="'+esc(id)+'" aria-label="Lesson" placeholder="What should the agent do differently?">'+esc(l.text)+'</textarea>'+(l.why?'<p>'+esc(l.why)+'</p>':'')+'</div><button class="sw" role="switch" aria-checked="'+!!l.on+'" aria-label="Use this lesson" data-a="lon" data-v="'+esc(id)+'"></button></div>').join('')+'<button class="t" data-a="ladd" data-v="'+k+'">Add a lesson</button>';
function heard(){const u=unread();return u.length?'<section class="heard"><h2>Waiting for the agent to learn</h2><ul>'+u.map(({id,t})=>'<li><b>'+esc(t.name)+'</b><div>'+esc([...(t.fb?.post||[]),...(t.fb?.reply||[])].join(', '))+(t.fb?.note?'<p>'+esc(t.fb.note)+'</p>':'')+(edited(t)?'<p class="mut">'+diff(t.draft,t.reply)+'</p>':'')+'</div><button class="t" data-a="goto" data-v="'+esc(id)+'">Open</button></li>').join('')+'</ul></section>':''}
const PROV={anthropic:'Anthropic',openai:'OpenAI',openrouter:'OpenRouter'};
const DEF_MODEL={anthropic:'claude-sonnet-4-6',openai:'gpt-4.1-mini',openrouter:'anthropic/claude-sonnet-4-6'};
const C={list:null,prov:'anthropic',models:[],err:'',imp:''};
function connInner(){const me=window.engager?.me?.();if(!me)return'';const mcp=location.origin+'/mcp',cmd='claude mcp add --transport http engager '+mcp;
 const agents=C.list===null?'<p class="mut sm">Loading…</p>':!C.list.length?'<p class="mut sm">No agents connected.</p>':C.list.map(a=>'<div class="citem"><div><b>'+esc(a.name||'Agent')+'</b><p class="mut sm">'+(a.lastUsed?'Last used '+esc(day(a.lastUsed.slice(0,10),{low:1,short:1})):a.created?'Connected '+esc(day(a.created.slice(0,10),{low:1,short:1})):'')+'</p></div><button class="t" data-a="connrem" data-v="'+esc(a.id)+'">Remove</button></div>').join('');
 const ai=me.ai?'<div class="citem"><span>'+esc(PROV[me.ai.provider]||me.ai.provider)+' · '+esc(me.ai.model)+' · ••••'+esc(me.ai.hint)+'</span><button class="t" data-a="airem">Remove</button></div>'
  :'<div class="keys" role="group" aria-label="AI provider">'+Object.entries(PROV).map(([k,l])=>'<button type="button" data-a="aiprov" data-v="'+k+'" aria-pressed="'+(C.prov===k)+'">'+l+'</button>').join('')+'</div><form class="aiform" data-f="aikey"><input name="key" type="password" required autocomplete="off" placeholder="API key" aria-label="API key"><input name="model" type="text" required placeholder="Model" aria-label="Model" value="'+esc(DEF_MODEL[C.prov]||'')+'" list="aimodels"><button type="submit">Save</button></form><datalist id="aimodels">'+C.models.map(m=>'<option value="'+esc(m)+'"></option>').join('')+'</datalist>'+(C.err?'<p class="cerr" id="aierr">'+esc(C.err)+'</p>':'');
 return'<h2>Connections</h2><div class="crow"><b>MCP</b><div class="cval"><div class="cline"><code>'+esc(mcp)+'</code><button class="t" data-a="copyval" data-v="'+esc(mcp)+'">Copy</button></div><div class="cline"><code>'+esc(cmd)+'</code><button class="t" data-a="copyval" data-v="'+esc(cmd)+'">Copy</button></div></div></div><div class="crow"><b>Agents</b><div class="cval">'+agents+'</div></div><div class="crow"><b>AI key</b><div class="cval"><p class="mut sm">Used for Proofread and Ask for a change in Drafts.</p>'+ai+'</div></div><div class="crow"><b>Import</b><div class="cval"><div class="cline"><span class="mut sm">Bring in a prototype export JSON file. Existing items stay.</span><button class="t" data-a="impbtn">Choose file</button><input id="impfile" type="file" data-i="impfile" accept=".json,application/json" hidden></div>'+(C.imp?'<p class="sm mut" id="impmsg">'+esc(C.imp)+'</p>':'')+'</div></div><div class="crow"><b>Account</b><div class="cval"><div class="cline"><span>'+esc(me.email||me.name||'')+'</span><button class="t" data-a="signout">Sign out</button></div></div></div>'}
function connHTML(){return window.engager?.me?.()?'<section class="conn" id="conn">'+connInner()+'</section>':''}
function refreshConn(){const el=$('#conn');if(!el)return;const a=document.activeElement;if(a&&el.contains(a)&&/^(INPUT|TEXTAREA|SELECT)$/.test(a.tagName))return;el.innerHTML=connInner()}
async function loadConnections(){if(!window.engager?.me?.())return;try{C.list=await window.engager.connections()}catch{C.list=[]}refreshConn()}
function guideHTML(){if(!G)return'<div class="page"><p class="line">The guide is empty.</p>'+connHTML()+'</div>';const n=(k,l)=>'<input type="text" inputmode="numeric" data-i="gnum" data-k="'+k+'" aria-label="'+l+'" value="'+nf(G[k])+'" size="'+Math.max(1,nf(G[k]).length)+'">';
 return'<div class="page"><h1 class="line">Each day, find '+n('x','Posts on X')+' posts on X and '+n('linkedin','Posts on LinkedIn')+' on LinkedIn, from people with '+n('min','Fewest followers')+' to '+n('max','Most followers')+' followers.</h1><p class="live">Agents load this live through MCP before every run. They can change it too, and you can undo it. Last changed by '+(G.by==='me'?'you':esc(agentName(G.by)))+' '+esc(day(G.updated,{low:1}))+'.</p>'+chg('x','Posts on X')+chg('linkedin','Posts on LinkedIn')+chg('min','Fewest followers')+chg('max','Most followers')+'<div class="cols"><div>'+area('who','Who to reply to')+items('topics')+items('skip')+'<div class="f"><h3>Lessons about finding</h3><div id="les-find">'+lessons('find')+'</div></div></div><div>'+area('voice','How I reply')+area('own','How I write posts','For example: how they open, how long they are, what I never do')+items('facts')+'<div class="f"><h3>Lessons about writing</h3><div id="les-write">'+lessons('write')+'</div></div></div></div>'+heard()+connHTML()+'</div>'}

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
 if(S.view==='replies'){if(!sel())S.sel=nextTodo(last())||null;stage.innerHTML='';gel=null;if(S.sel){S.fin=false;S.finDay=null;mode('home');drawQueue(1);talk();if(dir)$$('.r').slice(0,16).forEach((r,i)=>move(r,[{transform:'translateX(-24px)',opacity:0},{transform:'none',opacity:1}],420,{delay:i*14}))}else if(last()){drawQueue(1);finale(last())}else{mode('home');stage.innerHTML='<p class="load">No posts yet. The agent adds them here.</p>'}count()}
 else if(S.view==='drafts')renderDrafts(dir);
 else{gel=null;mode('mark');stage.innerHTML=S.view==='guide'?guideHTML():postsHTML();stage.scrollTop=0;$$('textarea',stage).forEach(grow);if(dir)[...$('.page').children].slice(0,6).forEach((e,i)=>move(e,[{transform:'translateX('+dir*46+'px)',opacity:0},{transform:'none',opacity:1}],520,{delay:i*36}));if(S.view==='posts'){rise();ring(S.row)}else if(S.view==='guide')loadConnections()}}
const ORDER=['replies','drafts','posts','guide'];
function show(v){if(v===S.view)return;const d=ORDER.indexOf(v)>ORDER.indexOf(S.view)?1:-1;S.view=v;if(!$('#toast').hidden)hush();try{history.replaceState(null,'','#'+v)}catch{}render(d)}
function change(c,ids){const a=document.activeElement,typing=a&&/^(TEXTAREA|INPUT)$/.test(a.tagName)&&stage.contains(a);
 if(c==='targets'){tint();count();if(S.view==='replies'){if(S.fin){if(left(last())){S.fin=false;S.finDay=null;S.sel=null;render()}else drawQueue()}else{if(!T.has(S.sel)){S.sel=nextTodo(last());S.sel?talk():finale(last())}else if(ids.has(S.sel)&&!typing)talk(0);drawQueue()}}}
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
 skipday(b){const d=b.dataset.v,v=ofDay(d).filter(x=>st(x.t)==='todo');v.forEach(x=>save('targets/'+x.id,{status:'skipped',doneAt:new Date().toISOString()}));const here=theDay()===d;undo=()=>{v.forEach(x=>save('targets/'+x.id,{status:'todo',doneAt:null}));S.fin=false;S.finDay=null;S.sel=v[0].id;render()};toast('Skipped '+v.length+' posts');tint();count();if(here)finale(d);drawQueue(1)},
 next(b){S.open[b.dataset.v]=true;go(nextTodo(b.dataset.v),1);drawQueue(1);current()},
 copy(){copy(words(sel()),$('#reply'),sel().plat);gel?.pulse();if(S.copied!==S.sel){S.copied=S.sel;const id=S.sel;setTimeout(()=>{if(S.sel===id&&!S.skip){$('#copy')?.setAttribute('class','no');$('#done')?.setAttribute('class','go')}},160)}},
 done:()=>mark('done'),todo:()=>mark('todo'),
 skip(){S.skip=true;acts(1);$('#skip0')?.focus({preventScroll:true})},keep(){S.skip=false;acts(1)},skipnow:b=>skipWith(b.dataset.v),
 extra(){const f=extra;hush();f?.()},
 undo(){if(!undo)return;const u=undo;undo=null;hush();u()},
 wrong(){wrong(!S.wrong);if(S.wrong){$$('.fb .chips button').forEach((e,i)=>move(e,[{transform:'scale(.7)',opacity:0},{transform:'none',opacity:1}],420,{easing:EASE.pop,delay:i*18}))}},
 fb(b){const t=sel(),k=b.dataset.k,a=[...(t.fb?.[k]||[])],i=a.indexOf(b.dataset.v);i<0?a.push(b.dataset.v):a.splice(i,1);save('targets/'+S.sel,{fb:{[k]:a},learned:false});b.setAttribute('aria-pressed',i<0);move(b,[{transform:'scale(.9)'},{transform:'none'}],420,{easing:EASE.pop})},
 diff(){S.diff=!S.diff;extras()},
 restore(){const id=S.sel,old=sel().reply;save('targets/'+id,{reply:null});undo=()=>{save('targets/'+id,{reply:old});if(S.view!=='replies'){S.view='replies';render()}go(id,0)};talk(0);toast('Back to the draft')},
 gundo(b){const k=b.dataset.v,c=G.log[k],v=G[k];setG(k,c.was,0);guideAgain();undo=()=>{save('guide/main',{[k]:v,log:{[k]:c}});if(S.view==='guide')guideAgain()};toast('Changed back')},
 lon(b){const l=L.get(b.dataset.v);save('lessons/'+b.dataset.v,{on:!l.on});b.setAttribute('aria-checked',!!l.on);b.closest('.les').classList.toggle('off',!l.on)},
 ladd(b){const k=b.dataset.v,id='h'+Date.now().toString(36);create('lessons/'+id,{kind:k,text:'',why:'',on:true,by:'me',at:new Date().toISOString()});$('#les-'+k).innerHTML=lessons(k);const t=$('[data-id="'+id+'"]');t.focus();move(t.closest('.les'),[{transform:'translateY(16px)',opacity:0},{transform:'none',opacity:1}],420)},
 goto(b){S.view='replies';S.sel=b.dataset.v;render(-1);current()},
 kind(b){S.kind=b.dataset.v;S.row=null;S.more=30;posts()},site(b){const k=b.dataset.v;S.on[k]=!S.on[k];if(!S.on.x&&!S.on.linkedin)S.on[k==='x'?'linkedin':'x']=true;S.row=null;posts()},
 sort(b){S.sort=b.dataset.v;$('#plist').innerHTML=postList();$('[data-a=sort][data-v='+S.sort+']').focus()},row:b=>openRow(b.dataset.v),more(){S.more+=40;$('#plist').innerHTML=postList()},
 copyval(b){const v=b.dataset.v;(navigator.clipboard?.writeText?navigator.clipboard.writeText(v):put(v,'x')).then(()=>toast('Copied',false),()=>put(v,'x').then(()=>toast('Copied',false),()=>toast('Could not copy',false)))},
 async connrem(b){const id=b.dataset.v;try{await window.engager.removeConnection(id);C.list=(C.list||[]).filter(a=>a.id!==id);refreshConn();toast('Removed',false)}catch(e){if(e?.code!=='sign_in')toast(e?.message||'Could not remove',false)}},
 aiprov(b){const prev=DEF_MODEL[C.prov];C.prov=b.dataset.v;C.err='';const f=$('.aiform'),m=f?.model;if(m&&(!m.value.trim()||m.value===prev))m.value=DEF_MODEL[C.prov]||'';$$('#conn [data-a=aiprov]').forEach(x=>x.setAttribute('aria-pressed',x.dataset.v===C.prov))},
 async airem(){try{await window.engager.removeAiKey();await tools();C.err='';refreshConn();toast('AI key removed',false)}catch(e){if(e?.code!=='sign_in')toast(e?.message||'Could not remove key',false)}},
 impbtn(){$('#impfile')?.click()},
 async signout(){await window.engager.logout()}};
function posts(){$$('.keys button').forEach(b=>b.setAttribute('aria-pressed',b.dataset.a==='kind'?S.kind===b.dataset.v:S.on[b.dataset.v]));$('#sea').innerHTML=sea();$('#plist').innerHTML=postList();rise()}
const inp={
 find(e){S.q=e.value;$('#list').innerHTML=listHTML();pill(1)},
 reply(e){const t=sel();grow(e);save('targets/'+S.sel,{reply:e.value===t.draft?null:e.value,learned:false},700);extras()},
 note(e){grow(e);save('targets/'+S.sel,{fb:{note:e.value},learned:false},700)},
 guide(e){grow(e);setG(e.dataset.k,e.value)},
 item(e){const b=e.closest('.li'),k=b.dataset.k;if(e.value.includes('\n')){const v=e.value.split('\n').map(x=>x.trim());e.value=v[0];v.slice(1).reverse().forEach(x=>e.insertAdjacentHTML('afterend',itemHTML(k,x)));(e.nextElementSibling||e).focus()}$$('textarea',b).forEach(grow);if($$('textarea',b).at(-1).value.trim())b.insertAdjacentHTML('beforeend',itemHTML(k,''));setG(k,$$('textarea',b).map(x=>x.value.trim()).filter(Boolean).join('\n'))},
 gnum(e){const v=parseInt(e.value.replace(/\D/g,''),10);e.size=Math.max(1,e.value.length);if(Number.isFinite(v))setG(e.dataset.k,v)},
 lesson(e){grow(e);save('lessons/'+e.dataset.id,{text:e.value},700)}};
document.addEventListener('scroll',()=>tip(),true);
document.addEventListener('click',e=>{tip();const b=e.target.closest('[data-a]');if(b&&act[b.dataset.a])act[b.dataset.a](b,e);else if(e.target.closest('.sea')){const o=near(e);if(o)openRow(o.id,true)}});
document.addEventListener('input',e=>{const k=e.target.dataset?.i;if(inp[k])inp[k](e.target)});
document.addEventListener('change',async e=>{const k=e.target.dataset?.i;if(k==='gnum')e.target.value=nf(G[e.target.dataset.k]);if(k==='plink'&&e.target.value.trim())linkPost(e.target.dataset.id,e.target.value.trim());if(k==='url'){const u=e.target.value.trim(),t=sel();if(u&&!platOf(u))return toast('That is not a link to X or LinkedIn',false);save('targets/'+S.sel,{replyUrl:u});if(u){track(u,'reply',words(t),t.handle||t.name);toast('Added to My posts',false)}}if(k==='impfile'){const f=e.target.files?.[0];e.target.value='';if(!f)return;C.imp='Importing…';refreshConn();try{const raw=JSON.parse(await f.text());const list=Array.isArray(raw)?raw:Array.isArray(raw?.docs)?raw.docs:null;if(!list)throw new Error('Expected a prototype export JSON file.');const docs=list.map(x=>({path:x.path,body:x.body}));const r=await window.engager.importDocs(docs);C.imp='Added '+nf(r.added)+', kept '+nf(r.kept)+'.';refreshConn();toast('Imported',false)}catch(err){if(err?.code==='sign_in')return;C.imp=err?.message||'Could not read that file.';refreshConn()}}});
document.addEventListener('submit',async e=>{e.preventDefault();if(e.target.dataset.f==='add'){const u=e.target.url.value.trim(),id=track(u,'post');if(!id)return toast('That is not a link to X or LinkedIn',false);S.kind=Q.get(id).kind;S.on={x:true,linkedin:true};S.sort='date';S.row=id;e.target.reset();posts();toast('Added. The agent fills in the rest.',false)}if(e.target.dataset.f==='aikey'){const f=e.target,key=f.key.value.trim(),model=f.model.value.trim(),btn=$('button[type=submit]',f);if(!key||!model)return;btn.disabled=true;btn.textContent='Checking…';C.err='';try{await window.engager.saveAiKey({provider:C.prov,key,model});await tools();refreshConn();toast('AI key saved',false)}catch(err){btn.disabled=false;btn.textContent='Save';if(err?.code==='sign_in')return;C.err=err?.message||'Could not save that key.';const el=$('#aierr');if(el)el.textContent=C.err;else f.insertAdjacentHTML('afterend','<p class="cerr" id="aierr">'+esc(C.err)+'</p>')}}});
function near(e){const s=$('.sea svg');if(!s||!pts.length)return null;const r=s.getBoundingClientRect(),k=s.viewBox.baseVal.width/r.width,x=(e.clientX-r.left)*k,y=(e.clientY-r.top)*k;let b=null,d=34;for(const o of pts){const q=Math.max(0,Math.hypot(o.x-x,o.y-y)-o.r);if(q<d){d=q;b=o}}return b}
function tip(txt,x,y){const t=$('#tip');if(!txt){t.hidden=true;return}const was=t.hidden;if(t.textContent!==txt)t.textContent=txt;t.hidden=false;const X=Math.max(8,Math.min(x+16,innerWidth-t.offsetWidth-8)),Y=y>t.offsetHeight+24?y-t.offsetHeight-14:y+22;t.style.transform='translate('+X+'px,'+Y+'px)';if(was)move(t,[{opacity:0},{opacity:1}],140)}
document.addEventListener('pointermove',e=>{if(e.pointerType==='touch')return;if(bloom&&body.dataset.mode!=='mark'&&!small()){const r=$('#flower').getBoundingClientRect();bloom.look(Math.max(-1,Math.min(1,(e.clientX-r.left-r.width/2)/900)),-Math.max(-1,Math.min(1,(e.clientY-r.top-r.height/2)/900)))}
 if(e.target.closest?.('#flower')&&body.dataset.mode!=='mark'&&!small()){const o=ofDay(theDay())[petalAt(e)];$('#flower').style.cursor=o?'pointer':'default';return tip(o&&o.t.name+(st(o.t)==='done'?', replied':st(o.t)==='skipped'?', skipped':''),e.clientX,e.clientY)}
 if(e.target.closest?.('.sea')){const o=near(e);ring(o?.id||S.row);if(!o)return tip();const s=snap(o.p),x=(o.p.text||'').replace(/\s+/g,' ');return tip((x.length>90?x.slice(0,88)+'…':x)+' '+nf(s.views)+' views, '+nf(s.eng||0)+' engagement',e.clientX,e.clientY)}tip()});
document.addEventListener('keydown',e=>{if(e.target.dataset?.i==='item'){const b=e.target.closest('.li');if(e.key==='Backspace'&&!e.target.value&&e.target.previousElementSibling){e.preventDefault();const p=e.target.previousElementSibling;if(e.target.nextElementSibling)e.target.remove();p.focus();p.setSelectionRange(p.value.length,p.value.length);return}}
 const f=/^(TEXTAREA|INPUT)$/.test(e.target.tagName);if(e.key==='Escape'){if(e.target.id==='find'){S.find=false;S.q='';drawQueue(1);current()}else if(f)e.target.blur();else if(S.skip){S.skip=false;acts(1)}else body.classList.remove('qopen');return}
 if(e.target.id==='find'&&e.key==='Enter'){const r=$('.r');if(r)r.click();return}
 if(f||e.metaKey||e.ctrlKey||e.altKey)return;const k=e.key.toLowerCase();if(k==='u')return act.undo();if(S.view==='drafts'&&(k==='j'||k==='k')){const r=$$('#dl .r'),n=r[r.findIndex(x=>x.dataset.v===(D.id||''))+(k==='j'?1:-1)];if(n){e.preventDefault();n.click();$('#post').blur()}return}if(S.view!=='replies')return;
 if(k==='/'){e.preventDefault();return S.find?$('#find').focus():act.find()}
 if(k==='j'||k==='k'||(e.key==='ArrowDown'||e.key==='ArrowUp')&&!e.target.closest('.them')){const v=$$('.r').map(r=>r.dataset.v),d=k==='j'||e.key==='ArrowDown'?1:-1,i=v.indexOf(S.sel),n=v[i<0?0:i+d];if(n){e.preventDefault();document.activeElement?.blur();go(n,d)}return}
 const t=sel();if(!t||S.fin||st(t)!=='todo'||e.repeat)return;
 if(S.skip){if(k==='s'){e.preventDefault();return skipWith('')}if(WHY.post[k-1]){e.preventDefault();return skipWith(WHY.post[k-1])}}
 if(k==='e'){e.preventDefault();const r=$('#reply');r.focus();r.setSelectionRange(r.value.length,r.value.length)}else if(k==='c'){if(S.skip){S.skip=false;acts()}$('#copy')?.click()}else if(k==='d')mark('done');else if(k==='s')act.skip();else if(k==='w')act.wrong()});
/* back from the site after copying: point at the one thing left to do */
document.addEventListener('visibilitychange',()=>{if(!document.hidden&&S.view==='drafts'&&D.copied){gel?.pulse();move($('#dposted'),[{transform:'scale(1)'},{transform:'scale(1.07)',offset:.3},{transform:'none'}],700,{easing:'ease-out',delay:120})}else if(!document.hidden&&S.view==='replies'&&S.copied&&S.copied===S.sel){gel?.pulse();move($('#done'),[{transform:'scale(1)'},{transform:'scale(1.07)',offset:.3},{transform:'none'}],700,{easing:'ease-out',delay:120})}});
let rz;addEventListener('resize',()=>{clearTimeout(rz);rz=setTimeout(()=>{if(!ready.size)return;fit();navi(1);pill(1);if(S.view==='posts'){$('#sea').innerHTML=sea();ring(S.row)}},120)});

/* ---------- one clock for both canvases; slows down when nothing is happening */
let pt=0,ft=0,gt=0,slow=0;
function tick(now){requestAnimationFrame(tick);if(document.hidden)return;const raw=now-pt;pt=now;const busy=now<awake,gap=calm.matches?400:busy?0:body.dataset.mode==='mark'?66:33;
 if(bloom&&now-ft>=gap-2){const d=Math.min(.05,(now-ft)/1000);ft=now;bloom.frame(d);if(busy){slow=raw>42?slow+1:Math.max(0,slow-1);if(slow>14&&fit.q>.3){fit.q*=.65;slow=0;fit()}}}
 if(gel&&now-gt>=(calm.matches?400:busy?16:33)-2){gel.frame(Math.min(.05,(now-gt)/1000));gt=now}}

/* ---------- sign-in overlay */
const AUTH_PETALS=Array.from({length:16},(_,i)=>i<6?'done':'todo');
const authInert=on=>['#count','#nav','#queue','#stage'].forEach(s=>{const e=$(s);if(e)e.inert=on});
function showAuth(){body.classList.add('auth');$('#auth').hidden=false;authInert(true);if(bloom&&!bloom.cells().length)bloom.set(AUTH_PETALS);fit();wake(2600)}
function hideAuth(){body.classList.remove('auth');$('#auth').hidden=true;authInert(false);fit();wake();if(ready.size===ALL){navi(1);pill(1)}}
$('#signin')?.addEventListener('click',()=>window.engager?.persistPending?.());

/* ---------- start */
const start=async()=>{const h=(location.hash||window.engager?.savedView?.()||'').slice(1);if(ORDER.includes(h))S.view=h;if(S.view!=='replies')body.dataset.mode='mark';
 const b=Bloom($('#bloom'));if(b.ok)bloom=b;else $('#flower').style.background='radial-gradient(circle at 40% 35%,#ffb59a,#ef4a2b 40%,#7d86ee 68%,transparent 70%)';fit();requestAnimationFrame(tick);
 window.engager?.onAuthChange?.(on=>{if(on){hideAuth();if(!ready.size)connect(()=>{render();wake(2600)},change)}else showAuth()});
 tools();const ok=await connect(()=>{render();wake(2600)},change);
 if(!ok){if(window.engager?.authState?.()==='offline')stage.innerHTML='<p class="load">Cannot reach Engager. Reload to try again.</p>';else showAuth()}
 document.fonts?.ready.then(()=>{if(ready.size===ALL){navi(1);pill(1)}})};
