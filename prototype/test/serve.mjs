/* node prototype/test/serve.mjs [port]   Runs the page on the fictional fixture. Changes are kept in the browser; open /reset to start again. */
import fs from 'node:fs';import http from 'node:http';import path from 'node:path';import {fileURLToPath,pathToFileURL} from 'node:url';
const here=path.dirname(fileURLToPath(import.meta.url)),app=path.join(here,'../app'),TYPE={'.css':'text/css','.js':'text/javascript','.woff2':'font/woff2','.html':'text/html; charset=utf-8'};
import {seed,prepared} from '../preview/seed.mjs';
const iso=n=>{const d=new Date(Date.now()-n*864e5);return d.getFullYear()+'-'+String(d.getMonth()+1).padStart(2,'0')+'-'+String(d.getDate()).padStart(2,'0')};
const raw=()=>fs.readFileSync(path.join(here,'fixture.json'),'utf8'),dated=s=>JSON.parse(s.replaceAll('$DAY',iso(0)).replaceAll('$OLD',iso(2)));
export const fixture=()=>dated(raw()),samples=()=>dated(seed(raw())),answers=()=>prepared(raw());
export const mock=fs.readFileSync(path.join(here,'mock.js'),'utf8');
const safe=v=>JSON.stringify(v).replace(/</g,'\\u003c'),esc=s=>s.replace(/[&<>"]/g,c=>'&#'+c.charCodeAt(0)+';');
export function serve(port,{keep=false}={}){return new Promise((ok,no)=>{const s=http.createServer((q,r)=>{const u=new URL(q.url,'http://x'),send=(t,b,c=200)=>{r.writeHead(c,{'content-type':t,'cache-control':'no-store'});r.end(b)},html=TYPE['.html'];
 if(keep&&u.pathname==='/reset')return send(html,'<script>localStorage.clear();location.replace("/")</script>');
 if(keep&&u.pathname==='/site'){let h='';try{h=new URL(u.searchParams.get('u')).hostname}catch{}return send(html,'<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>'+esc(h)+'</title><body style="font:16px/1.5 system-ui;max-width:560px;margin:12vh auto;padding:0 20px"><p>This stands in for <b>'+esc(h)+'</b>.</p><textarea rows="8" style="width:100%;font:inherit;padding:12px;box-sizing:border-box" placeholder="Write a comment"></textarea><p><button onclick="this.textContent=\'Sent\'" style="font:inherit;padding:8px 18px">Send</button></p>')}
 const f=path.join(app,path.normalize(u.pathname==='/'?'/index.html':u.pathname));if(!f.startsWith(app)||!fs.existsSync(f))return send('text/plain','Not found',404);let b=fs.readFileSync(f);
 if(keep&&u.pathname==='/')b=String(b).replace('<script src="bloom.js">',()=>'<script>window.__boot='+safe({keep:true,ops:samples()})+';window.PREPARED='+safe(answers())+'</script><script>'+mock+'</script><script src="bloom.js">');
 send(TYPE[path.extname(f)]||'application/octet-stream',b)});s.on('error',no).listen(port,'127.0.0.1',()=>ok(s))})}
if(import.meta.url===pathToFileURL(process.argv[1]||'').href){const port=+process.argv[2]||8790;await serve(port,{keep:true});console.log('http://127.0.0.1:'+port+'/')}
