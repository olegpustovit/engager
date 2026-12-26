/* node prototype/preview/build.mjs   Writes the preview to prototype/preview/dist: one folder that runs by itself, with invented people, kept in the browser of whoever opens it. */
import fs from 'node:fs';import path from 'node:path';import {fileURLToPath} from 'node:url';import {seed,prepared} from './seed.mjs';
const here=path.dirname(fileURLToPath(import.meta.url)),app=path.join(here,'../app'),out=path.join(here,'dist'),raw=fs.readFileSync(path.join(here,'../test/fixture.json'),'utf8'),mock=fs.readFileSync(path.join(here,'../test/mock.js'),'utf8'),safe=v=>JSON.stringify(v).replace(/</g,'\\u003c');
fs.rmSync(out,{recursive:true,force:true});fs.cpSync(app,out,{recursive:true});
const once=(s,a,b)=>{if(s.split(a).length!==2)throw new Error('build: '+a);return s.replace(a,()=>b)};
fs.writeFileSync(path.join(out,'preview.js'),`/* Invented people and texts. Everything stays in this browser. */
(()=>{const iso=n=>{const d=new Date(Date.now()-n*864e5);return d.getFullYear()+'-'+String(d.getMonth()+1).padStart(2,'0')+'-'+String(d.getDate()).padStart(2,'0')};
window.PREPARED=${safe(prepared(raw))};
window.__boot={keep:true,site:'site.html',ops:JSON.parse(${safe(seed(raw))}.replaceAll('$DAY',iso(0)).replaceAll('$OLD',iso(2)))}})();
${once(mock,'window.claude={use:async n=>window.__none?.includes(n)?null:have[n]||null};',"window.preview={use:async n=>n==='sample'?window.claude?.use?.('sample')??null:have[n]||null};")}
addEventListener('DOMContentLoaded',()=>{const b=document.createElement('button');b.id='again';b.textContent='Start over';b.title='Brings back the invented people and texts';b.onclick=()=>{for(const s of[localStorage,sessionStorage])try{Object.keys(s).filter(k=>k.startsWith('engager')).forEach(k=>s.removeItem(k))}catch{}removeEventListener('pagehide',flushAll);location.reload()};document.body.append(b)});
`);
fs.writeFileSync(path.join(out,'preview.css'),`#again{position:fixed;z-index:9;right:18px;bottom:10px;height:44px;padding:0 10px;font-size:14px;color:var(--mut)}#again:hover{color:var(--ink)}@media(max-width:1179px){body:not([data-mode=mark]) #again{display:none}}@media print{#again{display:none}}
`);
fs.writeFileSync(path.join(out,'site.html'),`<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Stand-in page</title><style>body{font:16px/1.5 system-ui;max-width:560px;margin:12vh auto;padding:0 20px}textarea{width:100%;font:inherit;padding:12px;box-sizing:border-box}</style><p>This stands in for <b id="h">the site</b>. The people in this preview do not exist.</p><textarea rows="8" placeholder="Paste the text here"></textarea><script>try{document.getElementById('h').textContent=new URL(new URLSearchParams(location.search).get('u')).hostname}catch{}</script></html>
`);
let h=fs.readFileSync(path.join(out,'index.html'),'utf8');h=once(h,'<link rel="stylesheet" href="proof.css">','<link rel="stylesheet" href="proof.css"><link rel="stylesheet" href="preview.css">');h=once(h,'<script src="bloom.js">','<script src="preview.js"></script><script src="bloom.js">');fs.writeFileSync(path.join(out,'index.html'),h);
const all=fs.readdirSync(out);for(const f of all){const s=/\.(js|css|html)$/.test(f)?fs.readFileSync(path.join(out,f),'utf8'):'';if(/fonts\.g(oogleapis|static)/.test(s))throw new Error('outside font in '+f)}
console.log('preview: '+all.length+' files, '+Math.round(all.reduce((n,f)=>n+fs.statSync(path.join(out,f)).size,0)/1024)+' KB in '+out);
