// The reply card: its height, the resting reply on a phone, one line of tools, the correction card, the reasons and Undo.
import assert from 'node:assert';
import { createHarness, loadProofFixture, w } from './lib.mjs';

const { ops, answers } = loadProofFixture();
const LONG = 'The restore part is so true. I run a few small apps on one plain server, and the backups looked fine for months. Then I restored one on a quiet Sunday and half of the uploads were missing. Now a small job restores the newest copy every Monday, counts the rows and the files, and only writes to me when they differ. Twice.';
ops.find((o) => o.body.name?.startsWith('Priya')).body.draft = LONG;
const h = await createHarness();
const open = async (o) => {
  await h.reset({ useSeed: false, ops, ai: { provider: 'anthropic', model: 'claude-sonnet-5-6', hint: '4f2a' } });
  await h.ai({ delayMs: 20, mode: 'map', status: 200, answers });
  const p = await h.open({ calm: true, wait: '.talk, .write, #dl', ...o });
  await w(p, 900);
  return p;
};
const to = async (p, n) => {
  await p.evaluate((n) => go([...T].find(([, t]) => t.name.startsWith(n))[0], 1), n);
  await p.waitForFunction((n) => document.querySelector('.who h2').textContent.startsWith(n), n);
  await w(p, 400);
};
const box = (p, q) => p.locator(q).evaluate((e) => { const r = e.getBoundingClientRect(); return { l: r.left, r: r.right, t: r.top, b: r.bottom, w: r.width, h: r.height }; });
/* the reply shows whole lines only: what stands between its two cuts is a number of lines, or everything */
const whole = (p, q) => p.evaluate((q) => {
  const e = document.querySelector(q), c = getComputedStyle(e), l = parseFloat(c.lineHeight), P = parseFloat(c.paddingTop), v = (n) => parseFloat(e.style.getPropertyValue(n)) || 0;
  const top = e.scrollTop + v('--ct') - P, end = e.scrollTop >= e.scrollHeight - e.clientHeight - 4, bottom = e.scrollTop + e.clientHeight - v('--cut') - P;
  const off = (x) => Math.min(((x % l) + l) % l, l - (((x % l) + l) % l));
  return { ok: (top <= 0 || off(top) <= 2) && (end || off(bottom) <= 2), lines: (bottom - Math.max(0, top)) / l, all: Math.round((e.scrollHeight - P - parseFloat(c.paddingBottom)) / l) };
}, q);

try {
  // one height, never above 680, level with the name, and 320 characters stay in full beside the reasons
  for (const [W, H] of [[1180, 700], [1440, 736], [1440, 900], [1920, 1080], [2560, 1300]]) {
    const p = await open({ w: W, h: H });
    const tops = new Set();
    for (const n of ['Tomasz', 'Elena', 'Priya']) {
      await to(p, n);
      const s = await box(p, '.talk .sheet'), a = await box(p, '.who');
      tops.add([Math.round(s.t), Math.round(s.b)] + '');
      assert(s.h <= 681 && Math.abs(a.t - s.t - 7) < 2 && s.b <= H - 87, W + ' ' + n + ' ' + JSON.stringify(s));
    }
    assert.equal(tops.size, 1, W + ' one height for everybody');
    assert.equal(await p.locator('#reply').evaluate((e) => e.scrollHeight <= e.clientHeight + 1), true, W + ' the whole reply');
    // after an edit only the question appears; the reasons wait until somebody asks for them
    await p.locator('#reply').click();
    await p.keyboard.press('Control+End');
    await p.keyboard.type(' A');
    await p.locator('#ask').waitFor();
    assert.equal(await p.evaluate(() => document.activeElement.id), 'reply');
    await p.evaluate(() => document.activeElement.blur());
    await w(p, 600); // right after typing, single keys are ignored on purpose
    assert.equal(await p.locator('#ffb.on').count(), 0, W + ' reasons stay closed');
    await p.locator('#ask').focus();
    await p.keyboard.press('Enter');
    assert.equal(await p.evaluate(() => document.activeElement.dataset.v || document.activeElement.outerHTML.slice(0, 80)), 'Sounds like AI', 'the first reason has the focus');
    if (H >= 900) assert.equal(await p.locator('#reply').evaluate((e) => e.scrollHeight <= e.clientHeight + 1), true, W + ' the whole reply beside the reasons');
    assert((await whole(p, '#reply')).ok);
    await p.keyboard.press('Escape');
    assert.equal(await p.locator('#ffb.on').count(), 0);
    assert.equal(await p.evaluate(() => document.activeElement.id), 'ask', 'closing gives the focus back');
    await p.keyboard.press('Enter');
    await p.locator('#ask').click();
    assert.equal(await p.evaluate(() => document.activeElement.id), 'ask');
    await to(p, 'Elena');
    for (const y of [0, 17, 60, 131]) {
      await p.locator('#reply').evaluate((e, y) => (e.scrollTop = y), y);
      await w(p, 60);
      const r = await whole(p, '#reply');
      assert(r.ok, W + ' cut line at ' + y + ' ' + JSON.stringify(r));
    }
    // Undo under the card: 44 high, and nothing moves for it
    const g = await box(p, '.talk .gel');
    await p.evaluate(() => skipped([...T].find(([, t]) => t.name.startsWith('Hannah'))[0]));
    await p.waitForFunction(() => { const s = document.querySelector('#slot'), d = s.firstElementChild; return getComputedStyle(s).visibility === 'visible' && s.offsetHeight > 30 && s.getAnimations().length === 0 && d.offsetHeight > 0; });
    const u = await p.evaluate(() => {
      const b = document.querySelector('#slot [data-a=undo]'), r = b.getBoundingClientRect(), x = r.left + r.width / 2;
      let n = 0;
      for (let y = Math.floor(r.top) - 20; y < r.bottom + 20; y++) if (document.elementFromPoint(x, y + 0.5) === b) n++;
      return n;
    });
    assert(u >= 43, W + ' Undo is ' + u + ' high');
    assert.deepEqual(await box(p, '.talk .gel'), g);
    await p.context().close();
  }

  // the card at a word stays on the sheet, goes below where it can, and never lies over its word
  for (const [W, H] of [[1180, 700], [1280, 720], [1440, 736], [1920, 1080]]) {
    const p = await open({ w: W, h: H });
    for (const n of ['Jonas', 'Build']) {
      await to(p, n);
      await p.click('#pf [data-a=pfrun]');
      await p.locator('#pfn').waitFor();
      const c = await p.locator('#mir .fx').count();
      for (let i = 0; i < c; i++) {
        await p.locator('#mir .fx').nth(i).evaluate((e) => e.focus({ preventScroll: true }));
        await p.waitForFunction((i) => !document.querySelector('#fix').hidden && document.querySelectorAll('#mir .fx')[i].matches('.at'), i);
        const r = await p.evaluate(() => {
          const b = (q) => document.querySelector(q).getBoundingClientRect(), f = b('#fix'), s = b('.talk .sheet'), m = [...document.querySelector('#mir .fx.at').getClientRects()];
          return { inside: f.left >= s.left && f.right <= s.right && f.top >= s.top && f.bottom <= s.bottom, over: m.some((r) => r.left < f.right && r.right > f.left && r.top < f.bottom && r.bottom > f.top), head: f.top < b('#whose').bottom, below: f.top >= m.at(-1).bottom - 1 };
        });
        assert(r.inside && !r.over && !r.head, W + ' ' + n + ' ' + i + ' ' + JSON.stringify(r));
        if (i === 0) assert(r.below, W + ' the first card opens below');
      }
      await p.keyboard.press('Escape');
    }
    // the count stands exactly where Proofread stood
    const a = await box(p, '#pfn'), s = await box(p, '.talk .sheet');
    assert.equal(Math.round(a.l - s.l), 28);
    await p.context().close();
  }

  // a phone: the resting reply shows whole lines and opens under a finger; the tools of a draft stand in one line
  for (const [W, H] of [[390, 844], [360, 700]]) {
    const p = await open({ w: W, h: H, touch: true });
    for (const n of ['Jonas', 'Elena', 'Priya']) {
      await to(p, n);
      if (!(await p.locator('.sheet.tuck').count())) continue;
      const r = await whole(p, '#reply');
      assert(r.ok && r.lines >= Math.min(3, r.all) - 0.05, W + ' ' + n + ' ' + JSON.stringify(r));
      const free = await p.evaluate(() => { const b = document.querySelector('.read'); return b.clientHeight - b.querySelector(':scope>div:not(.off)').offsetHeight - 34; });
      const l = await p.locator('#reply').evaluate((e) => parseFloat(getComputedStyle(e).lineHeight));
      assert(free < l + 8 || r.lines >= r.all - 0.05, W + ' ' + n + ' leaves ' + free);
      await p.locator('#reply').tap();
      await p.waitForSelector('.sheet:not(.tuck)');
      assert.notEqual(await p.evaluate(() => document.activeElement.id), 'reply', 'the first tap opens it to be read');
      await p.locator('#reply').tap();
      await p.waitForFunction(() => document.activeElement.id === 'reply');
      await p.evaluate(() => document.activeElement.blur());
    }
    await p.context().close();
  }
  for (const W of [390, 360]) {
    const p = await open({ w: W, h: 760, touch: true, hash: '#drafts' });
    const line = (l) => p.evaluate((l) => {
      const s = document.querySelector('.write .sheet').getBoundingClientRect();
      const r = [...document.querySelectorAll('.foot button')].filter((e) => e.checkVisibility() && e.offsetWidth).map((e) => [e.innerText, e.getBoundingClientRect(), e]).sort((a, b) => a[1].left - b[1].left);
      const mid = r.map(([, b]) => Math.round((b.top + b.bottom) / 2)), bad = r.filter(([, b], i) => i && b.left < r[i - 1][1].right - 1).map((x) => x[0]), z = r.at(-1);
      return { l, n: r.length, one: Math.max(...mid) - Math.min(...mid) <= 1, bad, left: Math.round(r[0][1].left - s.left), right: Math.round(s.right - z[1].right + parseFloat(getComputedStyle(z[2]).paddingRight)), high: r.every(([, b]) => b.height <= 46) };
    }, l);
    const ok = (r) => assert(r.one && !r.bad.length && r.left === 20 && r.right === 20 && r.high, W + ' ' + JSON.stringify(r));
    await p.evaluate(() => pick('p1'));
    await w(p, 400);
    const a = await line('at rest');
    ok(a);
    assert.equal(a.n, 4);
    await p.click('#pf [data-a=pfrun]');
    await p.locator('#pfn').waitFor();
    ok(await line('fixes'));
    await p.locator('#post').evaluate((e) => { e.focus(); e.setSelectionRange(9999, 9999); document.execCommand('insertText', false, ' More.'); });
    await p.locator('#pfa').waitFor();
    ok(await line('edited'));
    await p.context().close();
  }
  assert.deepEqual(h.errors, []);
  console.log('card ok');
} finally {
  await h.end();
}
