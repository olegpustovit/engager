// Port of prototype/test/finish.mjs against the real page & HTTP/SSE adapter.
import assert from 'node:assert';
import { createHarness, loadFixture, w } from './lib.mjs';

const { ops, id } = loadFixture();
const h = await createHarness();
const D = async (k) => (await h.state()).docs[k];
const row = (p, n) => p.locator('#list .r', { hasText: n });
const to = async (p, n) => {
  await row(p, n).click();
  await w(p, 500);
};
const name = (p) => p.locator('.who h2').innerText();
const val = (p) => p.inputValue('#reply');
const clip = (p) => p.evaluate(async () => (await navigator.clipboard.readText()).trim());
const copy = async (p) => {
  const [pop] = await Promise.all([p.context().waitForEvent('page'), p.click('#copy')]);
  await pop.close();
  await w(p, 300);
};
const write = async (p, s) => {
  await p.locator('#reply').click();
  await p.keyboard.press('Control+A');
  await p.keyboard.type(s);
  await w(p, 900);
};
const says = (p) => p.locator('#copy').evaluate((e) => (e.classList.contains('did') ? 'Copied' : 'Copy and open'));
const open = async (o = {}) => {
  await h.reset({ useSeed: false, ops });
  return await h.open({ ...o, wait: '.talk' });
};

const only = process.argv.find((a) => !a.startsWith('--') && !a.endsWith('.mjs') && a !== process.argv[0]);
const T = {
  async clipboard() {
    const p = await open();
    await w(p, 400);
    await to(p, 'Jonas');
    await copy(p);
    assert.equal(await says(p), 'Copied');
    await to(p, 'Tomasz');
    await copy(p);
    assert.equal(await says(p), 'Copied');
    await to(p, 'Jonas');
    assert.equal(await says(p), 'Copy and open', 'the clipboard holds the reply for Tomasz');
    await to(p, 'Tomasz');
    assert.equal(await says(p), 'Copied');
    await p.reload();
    await p.waitForSelector('.talk');
    await w(p, 500);
    assert.equal(await says(p), 'Copied');
    await write(p, 'Changed.');
    assert.equal(await says(p), 'Copy and open');
    await copy(p);
    assert.equal(await clip(p), 'Changed.');
    await p.locator('.read').click({ position: { x: 80, y: 20 }, clickCount: 3 });
    await p.keyboard.press('Control+C');
    await w(p, 200);
    assert.equal(await says(p), 'Copy and open', 'something else was copied on this page');
    return p;
  },
  async listed() {
    const p = await open();
    await w(p, 400);
    await to(p, 'Jonas');
    await copy(p);
    await to(p, 'Tomasz');
    await write(p, 'My words.');
    assert.match(await row(p, 'Jonas').innerText(), /Copied/);
    assert.match(await row(p, 'Tomasz').innerText(), /Edited/);
    await copy(p);
    assert.match(await row(p, 'Tomasz').innerText(), /Copied/);
    assert.doesNotMatch(await row(p, 'Tomasz').innerText(), /Edited/, 'one word per person');
    await p.reload();
    await p.waitForSelector('.talk');
    await w(p, 500);
    assert.match(await row(p, 'Jonas').innerText(), /Copied/);
    await to(p, 'Jonas');
    await p.click('#done');
    await w(p, 600);
    assert.match(await row(p, 'Jonas').innerText(), /Posted/);
    assert.doesNotMatch(await row(p, 'Jonas').innerText(), /Copied/);
    return p;
  },
  async skip() {
    const p = await open();
    await w(p, 600);
    await to(p, 'Mira');
    await p.keyboard.press('s');
    await w(p, 500);
    assert.equal((await D(id(1))).status, 'skipped');
    assert.equal(await name(p), 'Jonas Ferreira');
    assert.match(await p.locator('#slot').innerText(), /Mira Holt skipped/);
    await p.click('#slot >> text=Too old');
    await w(p, 300);
    assert.deepEqual((await D(id(1))).fb.post, ['Too old']);
    assert.equal(await name(p), 'Jonas Ferreira');
    await p.keyboard.press('1');
    await w(p, 300);
    assert.equal((await D(id(1))).fb.post.length, 2);
    await p.click('[data-a=undo]');
    await w(p, 500);
    assert.equal((await D(id(1))).status, 'todo');
    assert.equal(await name(p), 'Mira Holt');
    await p.click('#acts [data-a=skip]');
    await w(p, 1500);
    await p.click('#acts [data-a=skip]');
    await w(p, 500);
    assert.equal((await D(id(2))).status, 'skipped');
    await to(p, 'Jonas');
    assert(await p.locator('.fb >> text=Off topic').isVisible(), 'the reason can still be given later');
    return p;
  },
  async list() {
    const p = await open();
    await w(p, 600);
    assert.equal(await p.locator('#list .r').evaluateAll((a) => a.filter((e) => e.tabIndex === 0).length), 1);
    await p.locator('#list .r[tabindex="0"]').focus();
    const n = await name(p);
    await p.keyboard.press('ArrowDown');
    await w(p, 400);
    assert.notEqual(await name(p), n);
    const at = () => p.evaluate(() => document.activeElement.closest('.r')?.textContent || '');
    assert((await at()).startsWith(await name(p)), 'focus goes along');
    await p.keyboard.press('ArrowUp');
    await w(p, 400);
    assert.equal(await name(p), n);
    assert(await p.locator('.sheet kbd', { hasText: 'Enter' }).isVisible());
    let stops = 0;
    for (let i = 0; i < 6; i++) {
      if (await at()) stops++;
      await p.keyboard.press('Tab');
    }
    assert.equal(stops, 1);
    return p;
  },
  async caret() {
    const p = await open();
    await w(p, 400);
    await to(p, 'Jonas');
    await write(p, 'The restore part is true and the clock was wrong.');
    await p.click('#cmp');
    await w(p, 300);
    const b = await p.evaluate(() => {
      const n = document.querySelector('#chg .now'),
        f = document.createTreeWalker(n, 4);
      let t;
      while ((t = f.nextNode())) {
        const i = t.data.indexOf('clock');
        if (i >= 0) {
          const r = document.createRange();
          r.setStart(t, i);
          r.setEnd(t, i + 1);
          const b = r.getBoundingClientRect();
          return { x: b.left + 1, y: b.top + b.height / 2 };
        }
      }
    });
    await p.mouse.click(b.x, b.y);
    await w(p, 200);
    assert.equal(await p.locator('#reply').evaluate((e) => e.value.slice(e.selectionStart)), 'clock was wrong.');
    return p;
  },
  async still() {
    for (const [W, H] of [
      [1440, 900],
      [1024, 768],
      [390, 844],
    ]) {
      const p = await open({ w: W, h: H });
      await w(p, 600);
      await p.evaluate(() => go([...T].find(([, t]) => t.name.startsWith('Jonas'))[0]));
      await w(p, 900);
      const film = (f, ms) =>
        p.evaluate(
          async ([src, ms]) => {
            const out = [];
            (0, eval)('(' + src + ')')();
            const s = performance.now();
            while (performance.now() - s < ms) {
              await new Promise(requestAnimationFrame);
              const c = document.querySelector('.talk .sheet').getBoundingClientRect(),
                o = getComputedStyle(document.querySelector('.talk .sheet'));
              out.push({ x: c.left, y: innerWidth >= 1180 ? c.top : c.bottom, o: +o.opacity, t: o.transform });
            }
            return out;
          },
          [f.toString(), ms],
        );
      const r = await film(() => go([...T].find(([, t]) => t.name.startsWith('Elena'))[0]), 500);
      assert(r.every((a) => a.x === r[0].x && Math.abs(a.y - r[0].y) < 1 && a.o === 1 && a.t === 'none'), W + ' the card moved');
      await p.evaluate(() => go([...T].find(([, t]) => t.name.startsWith('Jonas'))[0]));
      await w(p, 500);
      await p.evaluate(() => {
        const r = document.querySelector('#reply');
        r.value = r.value.replace('so true', 'very true');
        r.dispatchEvent(new Event('input', { bubbles: true }));
        if (innerWidth < 1180) act.cmp(), act.cmp();
      });
      await w(p, 600);
      const where = () =>
        p.evaluate(() => {
          const n = document.querySelector('#chg .now');
          if (!n) return null;
          const c = n.getBoundingClientRect(),
            r = document.querySelector('#reply').getBoundingClientRect();
          return { x: c.left, y: c.top, w: c.width, rx: r.left, ry: r.top };
        });
      await p.evaluate(() => act.cmp());
      const a = await where();
      await w(p, 500);
      const b = await where();
      const cs = await p.evaluate(() => {
        const g = (e) => {
          const s = getComputedStyle(e);
          return [s.fontSize, s.lineHeight, s.paddingLeft, s.paddingTop, e.clientWidth];
        };
        return [g(document.querySelector('#reply')), g(document.querySelector('#chg'))];
      });
      assert.deepEqual(cs[0], cs[1], 'the copy lies exactly over the field');
      assert(Math.abs(a.x - b.x) < 0.5);
      if (W >= 1180) assert(Math.abs(a.y - b.y) < 0.5);
      assert.equal(await p.locator('#chg .now').innerText(), await val(p));
      await p.context().close();
    }
  },
};

try {
  for (const n in T) {
    if (only && !only.split(',').includes(n)) continue;
    const p = await T[n]();
    await p?.context().close();
    console.log('finish ' + n + ' ok');
  }
  assert.equal(h.errors.length, 0, 'unexpected errors: ' + h.errors.join('; '));
  console.log('finish all ok');
} finally {
  await h.end();
}
