/* Shared by the tests. Set PLAYWRIGHT_DIR (a node_modules folder) and CHROMIUM_PATH; screenshots go to SHOTS. */
import {createRequire} from 'node:module';import fs from 'node:fs';import os from 'node:os';import path from 'node:path';import {serve,fixture,mock} from './serve.mjs';
const {chromium}=createRequire((process.env.PLAYWRIGHT_DIR||'/home/snowbear/.cache/cv-playwright/node_modules')+'/')('playwright-core');
const SHOTS=process.env.SHOTS||path.join(os.tmpdir(),'engager-shots');fs.mkdirSync(SHOTS,{recursive:true});
const srv=await serve(0),URL0='http://127.0.0.1:'+srv.address().port+'/',ops=fixture();export const DAY=ops[0].body.day,OLD=ops.find(o=>o.body.day&&o.body.day!==DAY).body.day,id=(n,p='x',d=DAY)=>'targets/'+d+'-'+p+'-'+String(n).padStart(2,'0');
const b=await chromium.launch({executablePath:process.env.CHROMIUM_PATH||'/home/snowbear/.cache/ms-playwright/chromium_headless_shell-1260/chrome-headless-shell-linux64/chrome-headless-shell',args:['--use-angle=swiftshader','--enable-unsafe-swiftshader','--ignore-gpu-blocklist']});
export const errors=[];
export async function open(o={}){const c=await b.newContext({viewport:{width:o.w||1440,height:o.h||900},hasTouch:!!o.touch,reducedMotion:o.calm?'reduce':'no-preference',colorScheme:o.dark?'dark':'light',permissions:['clipboard-read','clipboard-write']});
 await c.route(/\/\/([^/]*\.)?(x\.com|lnkd\.in|linkedin\.com)\//,r=>r.fulfill({body:'ok'}));await c.route(/_blob/,r=>r.fulfill({contentType:'image/svg+xml',body:'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 160 100"><rect width="160" height="100" fill="#345"/><circle cx="80" cy="50" r="30" fill="#fa7"/></svg>'}));
 const p=await c.newPage(),bad=t=>{errors.push(t);console.log('PAGE ERROR',t)};p.on('pageerror',e=>bad(e.message+' '+(e.stack||'').split('\n').slice(1,3).join(' ')));p.on('console',m=>m.type()==='error'&&bad(m.text()));if(o.none)await p.addInitScript(n=>window.__none=n,o.none);
 await p.addInitScript(b=>window.__boot=b,{keep:!!o.keep,quiet:true,ops:[...(o.all?[]:o.only?ops.filter(x=>!x.path.startsWith('targets/')):ops),...(o.ops||[])]});await p.addInitScript(o.mock||mock);if(o.alone)await c.route('**',r=>new URL(r.request().url()).hostname==='127.0.0.1'?r.fallback():r.abort());await p.goto(URL0+(o.hash||''));await p.waitForSelector(o.wait||'.talk, .page, .fin');return p}
export const shot=(p,n)=>p.screenshot({path:path.join(SHOTS,n+'.png')});
export const end=async()=>{await b.close();srv.close();if(errors.length){console.log(errors.length+' page errors');process.exitCode=1}};
