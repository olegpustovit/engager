/* Screenshots of every state: node prototype/test/look.mjs [name filter] */
import {open,shot,end,id,DAY} from './test.mjs';const w=(p,ms)=>p.waitForTimeout(ms),only=process.argv[2]||'';
const SIZE={wide:{w:1440,h:900},laptop:{w:1280,h:720},narrow:{w:860,h:900},mid:{w:1024,h:768},phone:{w:390,h:844}};
const at=(p,n)=>p.evaluate(n=>go([...T].find(([,t])=>t.name.startsWith(n))[0],1),n);
const STATE={short:async p=>at(p,'Mira'),long:async p=>at(p,'Elena'),summary:async p=>{await at(p,'Elena');await w(p,300);await p.keyboard.press('v')},old:async p=>at(p,'Priya'),
 edit:async p=>{await at(p,'Elena');await p.locator('#reply').click();await p.keyboard.press('Control+End');await p.keyboard.type(' I like the silence.')},
 fed:async p=>{await at(p,'Jonas');await p.keyboard.press('e');await p.keyboard.press('Control+A');await p.keyboard.type('The restore part is true. My first tested restore failed because a database role was missing.');await p.click('text=Pointless question');await p.click('text=Something else');await p.keyboard.type('Too eager')},
 changes:async p=>{await STATE.fed(p);await p.click('[data-v=chg]')},copied:async p=>{await at(p,'Jonas');await p.keyboard.press('c');await p.bringToFront()},posted:async p=>{await at(p,'Jonas');await p.keyboard.press('d');await w(p,900);await at(p,'Jonas')},
 next:async p=>{await at(p,'Jonas');await p.keyboard.press('d')},skipping:async p=>{await at(p,'Mira');await p.keyboard.press('s')},skipped:async p=>{await at(p,'Wendell');await at(p,'Rafael')},rtl:async p=>at(p,'نور'),word:async p=>at(p,'Build'),name:async p=>at(p,'Hannah'),
 done:async p=>{await p.evaluate(()=>{for(const x of ofDay(last()))save('targets/'+x.id,{status:x.t.n===2?'skipped':'done',doneAt:new Date().toISOString()});S.sel=null;render()});await w(p,900)}};
for(const s in SIZE)for(const dark of[false,true])for(const n in STATE){const k=s+(dark?'-dark-':'-')+n;if(only&&!new RegExp(only).test(k))continue;const p=await open({...SIZE[s],dark,calm:true});await w(p,250);await STATE[n](p);await w(p,700);await shot(p,k);const over=await p.evaluate(()=>{const o=[];for(const e of document.querySelectorAll('#stage *')){const r=e.getBoundingClientRect();if(r.width&&r.right>innerWidth+1&&!e.closest('.chips,.off,canvas,#chg,.fold'))o.push(e.className||e.tagName)}return o});if(over.length)console.log(k,'overflow',over);await p.context().close()}
await end();
