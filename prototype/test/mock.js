/* An in-memory stand-in for the Artifacts database, so the page runs on its own. Test and local use only. */
(()=>{const boot=window.__boot||{ops:[]},KEY='engager-fixture';let kept=null;if(boot.keep)try{kept=JSON.parse(localStorage.getItem(KEY)||'null')}catch{}
 const D=new Map(kept||boot.ops.map(o=>[o.path,o.body])),subs=[],copy=v=>JSON.parse(JSON.stringify(v)),wait=ms=>new Promise(r=>setTimeout(r,ms));
 const mg=(a,b)=>{for(const k in b)a[k]=b[k]&&typeof b[k]==='object'&&!Array.isArray(b[k])?mg({...(a[k]||{})},b[k]):b[k];return a};
 const fire=()=>{subs.forEach(f=>f());if(boot.keep)localStorage.setItem(KEY,JSON.stringify([...D]))};window.__D=D;window.__fire=fire;
 const doc=p=>({async set(b){D.set(p,copy(b));fire()},async update(b){if(!D.has(p))throw{code:'invalid_argument'};await wait(60);if(window.__down)throw Object.assign(new Error('offline'),{code:'unavailable'});D.set(p,mg({...D.get(p)},b));fire()},async delete(){await wait(60);D.delete(p);fire()},onSnapshot(f){const g=()=>f({exists:D.has(p),data:()=>D.get(p)});subs.push(g);setTimeout(g,5)}});
 const col=c=>({limit(){return this},onSnapshot(f){const g=()=>f({docs:[...D].filter(([p])=>p.startsWith(c+'/')).map(([p,b])=>({id:p.split('/')[1],data:()=>b}))});subs.push(g);setTimeout(g,5)}});
 window.__asked=[];window.__blobs=[];const fail=c=>Object.assign(new Error(c),{code:c});
 const sample={async json(q,o){__asked.push(q);await new Promise((r,j)=>{setTimeout(r,window.__slow||250);o.signal.addEventListener('abort',()=>j(fail('cancelled')))});return window.__answer(q)}};
 const assets={async upload(f){await wait(150);const id='b'+__blobs.length;__blobs.push(id);return{id,contentType:f.type}},async delete(i){__blobs=__blobs.filter(x=>x!==i)}};
 const have={db:{doc,collection:col},...(boot.keep&&!boot.quiet?{}:{sample,assets,downloads:{save:async()=>{}}})};
 window.claude={use:async n=>window.__none?.includes(n)?null:have[n]||null};
 /* links to the real sites open a local page instead: the people in the fixture do not exist */
 if(boot.keep&&!boot.quiet)addEventListener('click',e=>{const a=e.target.closest?.('a[target=_blank]');if(a&&/(^|\.)(x|linkedin)\.com$/.test(a.hostname))a.href=(boot.site||'/site')+'?u='+encodeURIComponent(a.href)},true)})();
