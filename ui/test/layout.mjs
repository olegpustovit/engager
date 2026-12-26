// Posts with no, one and many posts: the parts never overlap, and the chart's caption comes only with the chart.
import assert from 'assert';
import fs from 'fs';
import path from 'path';
import { createHarness, findSeedFile } from './lib.mjs';

const shots = process.env.LAYOUT_DIR;
const ops = JSON.parse(fs.readFileSync(findSeedFile(), 'utf8'));
const posts = ops.filter((o) => o.path.startsWith('posts/') && o.body.kind === 'post');
const rest = ops.filter((o) => !o.path.startsWith('posts/'));
const h = await createHarness();

for (const count of [0, 1, posts.length]) {
  await h.reset({ useSeed: false, ops: [...rest, ...posts.slice(0, count)] });
  for (const [w, height] of [[1440, 700], [390, 844], [360, 700]]) {
    const name = count + '-' + w;
    const p = await h.open({ w, h: height, dark: true, calm: true, hash: '#posts', wait: '.page #plist' });
    await p.waitForFunction((n) => (n ? document.querySelector('.item') : /Nothing here/.test(document.querySelector('#plist').textContent)), count);
    const seen = await p.evaluate(() => {
      const box = (q) => {
        const e = document.querySelector(q);
        return e?.offsetParent && [e.getBoundingClientRect().top, e.getBoundingClientRect().bottom];
      };
      return { parts: ['.top', '.keys', '#sea', '#sea + p', '#plist'].map(box).filter(Boolean), caption: document.body.innerText.includes('Higher means') };
    });
    if (shots) await p.screenshot({ path: path.join(shots, name + '.png') });
    assert.equal(seen.caption, count > 1, name + ': caption without its chart');
    seen.parts.slice(1).forEach(([top], i) => assert(top >= seen.parts[i][1], name + ': parts overlap'));
  }
}
assert.deepEqual(h.errors, []);
await h.end();
console.log('layout ok');
