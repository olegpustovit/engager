/* The invented people and texts of the preview: the test fixture, with natural typos in some replies and four drafts. Nothing here is real. */
import fs from 'node:fs';import path from 'node:path';import {fileURLToPath} from 'node:url';
const here=path.dirname(fileURLToPath(import.meta.url)),samples=()=>JSON.parse(fs.readFileSync(path.join(here,'samples.json'),'utf8'));
export function seed(raw){const ops=JSON.parse(raw),s=samples();for(const x of s){if(x.path){const o=ops.find(o=>o.path===x.path);if(!o)throw new Error('no '+x.path);o.body.draft=x.t}else{const{id,...d}=x.draft;ops.push({path:'drafts/'+id,body:{text:x.t,status:'draft',media:[],note:'',was:null,updated:d.created,...d}})}}return JSON.stringify(ops)}
/* the answers for exactly these texts; every other reply of the fixture was read and has no mistakes */
export function prepared(raw){const s=samples(),have=new Set(s.filter(x=>x.path).map(x=>x.path));return[...s.map(({t,f,n})=>({t,f,n})),...JSON.parse(raw).filter(o=>o.path.startsWith('targets/')).flatMap(o=>[have.has(o.path)?null:o.body.draft,o.body.reply]).filter(Boolean).map(t=>({t}))]}
