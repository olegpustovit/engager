'use strict';
/* Springs as CSS easings, so motion runs off the main thread and never blocks input. */
const spring=(z=.72,w=11)=>{const p=[];for(let i=0;i<=36;i++){const t=i/36,wd=w*Math.sqrt(1-z*z);p.push((1-Math.exp(-z*w*t)*(Math.cos(wd*t)+z*w/wd*Math.sin(wd*t))).toFixed(4))}p[36]=1;return'linear('+p.join(',')+')'};
const EASE={soft:spring(.92,9),pop:spring(.62,12),out:'cubic-bezier(.16,1,.3,1)',in:'cubic-bezier(.5,0,.9,.4)'};
function move(el,kf,d=320,o={}){if(!el)return null;if(calm.matches)d=o.keep?120:1;return el.animate(kf,{duration:d,easing:EASE.out,fill:'backwards',...o,...(calm.matches?{delay:0}:{})})}
/* a marker that stretches toward where it goes, then gathers itself, like a drop */
function flow(el,to,axis,quick){const a=axis==='x'?['left','width']:['top','height'],from={p:parseFloat(el.style[a[0]])||0,s:parseFloat(el.style[a[1]])||0};
 el.style[a[0]]=to.p+'px';el.style[a[1]]=to.s+'px';if(!from.s||quick||calm.matches||!el.offsetParent)return;const lo=Math.min(from.p,to.p),hi=Math.max(from.p+from.s,to.p+to.s),far=Math.min(hi-lo,to.s*3.2),st=to.p>from.p?to.p+to.s-far:to.p;
 const cur=el.getBoundingClientRect(),par=el.offsetParent.getBoundingClientRect(),sc=axis==='x'?0:el.offsetParent.scrollTop,now=el.getAnimations().length?{p:(axis==='x'?cur.left-par.left:cur.top-par.top+sc),s:axis==='x'?cur.width:cur.height}:from;el.getAnimations().forEach(x=>x.cancel());
 el.animate([{[a[0]]:now.p+'px',[a[1]]:now.s+'px',easing:'cubic-bezier(.3,0,.4,1)'},{[a[0]]:st+'px',[a[1]]:far+'px',offset:.38,easing:EASE.pop},{[a[0]]:to.p+'px',[a[1]]:to.s+'px'}],{duration:300})}
/* Drafts: a posted draft gathers into a drop and travels to Posts */
function fly(rect,to,kind,land){if(calm.matches||!rect.width)return land();const e=document.createElement('div');e.className='drop '+kind;document.body.append(e);
 const c={x:rect.left+rect.width/2,y:rect.top+rect.height/2},s=kind==='sent'?30:18,x0=rect.left+rect.width*.32,y0=c.y,dx=to.x-x0,dy=to.y-y0,mx=x0+dx*.45,my=Math.min(y0,to.y)-60-Math.abs(dx)*.06;
 const kf=[{transform:'translate('+(c.x-15)+'px,'+(c.y-15)+'px) rotate(0) scale('+rect.width/30+','+rect.height/30+')',borderRadius:'3%',opacity:.92,offset:0,easing:'cubic-bezier(.6,0,.3,1)'},{transform:'translate('+(x0-15)+'px,'+(y0-15)+'px) rotate(0) scale('+s/30*1.25+')',borderRadius:'50%',opacity:1,offset:.36}];
 let px=x0,py=y0;for(let i=1;i<=12;i++){const k=i/12,q=k*k*(3-2*k)*.5+k*k*.5,x=(1-q)**2*x0+2*(1-q)*q*mx+q*q*to.x,y=(1-q)**2*y0+2*(1-q)*q*my+q*q*to.y,v=Math.hypot(x-px,y-py),r=Math.atan2(y-py,x-px),st=1+Math.min(.9,v/90),z=s/30*(1-.35*k);kf.push({transform:'translate('+(x-15)+'px,'+(y-15)+'px) rotate('+r.toFixed(3)+'rad) scale('+(z*st).toFixed(3)+','+(z/Math.sqrt(st)).toFixed(3)+')',borderRadius:'50%',opacity:1,offset:+(.36+.64*k).toFixed(4),easing:'linear'});px=x;py=y}
 const a=e.animate(kf,{duration:760,fill:'both'});a.onfinish=()=>{e.remove();land()};a.oncancel=()=>e.remove()}
/* a thread of light from the button to the petal, along the edges where nothing is written; nobody waits for it */
function thread(a,to,gx,top,land){if(calm.matches)return land();const s=document.createElementNS('http://www.w3.org/2000/svg','svg'),r=16;s.setAttribute('class','thread');s.setAttribute('aria-hidden','true');
 s.innerHTML='<path pathLength="1" d="M'+a.x+' '+a.y+'L'+(gx+r)+' '+a.y+'Q'+gx+' '+a.y+' '+gx+' '+(a.y-r)+(to.x>gx?'L'+gx+' '+(to.y+r)+'Q'+gx+' '+to.y+' '+to.x+' '+to.y:'L'+gx+' '+(top+r)+'Q'+gx+' '+top+' '+(gx-r)+' '+top+'L'+(to.x+46)+' '+top+'Q'+to.x+' '+top+' '+to.x+' '+to.y)+'"/>';document.body.append(s);
 const n=s.firstChild.animate([{strokeDashoffset:.1},{strokeDashoffset:-1}],{duration:360,easing:'cubic-bezier(.45,.05,.55,1)',fill:'both'});setTimeout(land,290);n.onfinish=n.oncancel=()=>s.remove()}
/* the number changes at once; only the new one is ever on the screen */
function roll(el,v){const o=el.dataset.v;v=String(v);if(o===v)return;el.dataset.v=v;el.innerHTML='<span class="now">'+v+'</span>';if(o!=null)move(el.firstChild,[{transform:'translateY('+(+v>+o?-16:16)+'%)',opacity:.55},{transform:'none',opacity:1}],240)}
