// Port of prototype/test/kept.mjs against the real page & HTTP/SSE adapter.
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
const val = (p) => p.inputValue('#reply');
const clip = (p) => p.evaluate(async () => (await navigator.clipboard.readText()).trim());
const again = async (p) => {
  await p.reload();
  await p.waitForSelector('.talk');
  await w(p, 500);
};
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
const ver = async (p, v) => {
  await p.click('#ver [data-v=' + v + ']');
  await w(p, 300);
};
const use = async (p) => {
  if (await p.locator('#use').count()) await p.click('#use');
  await w(p, 900);
};
const says = (p) => p.locator('#len').innerText();
const open = async (o = {}) => {
  await h.reset({ useSeed: false, ops: [...ops, ...(o.ops || [])] });
  return await h.open({ ...o, wait: '.talk' });
};

const only = process.argv.find((a) => !a.startsWith('--') && !a.endsWith('.mjs') && a !== process.argv[0]);
const T = {
  async earlier() {
    const p = await open();
    await w(p, 400);
    await to(p, 'Jonas');
    const d = await val(p);
    await write(p, 'First try.');
    await ver(p, 'ai');
    await use(p);
    await p.locator('.paper').click({ position: { x: 120, y: 25 } });
    await p.keyboard.press('Control+End');
    await p.keyboard.type(' Second.');
    await w(p, 900);
    assert.equal((await D(id(2))).reply, d + ' Second.');
    await to(p, 'Tomasz');
    await p.click('#acts [data-a=skip]');
    await w(p, 900);
    await again(p);
    await to(p, 'Jonas');
    assert.equal(await val(p), d + ' Second.');
    await ver(p, 'old');
    assert.equal(await p.locator('#chg').innerText(), 'First try.');
    await use(p);
    assert.equal(await val(p), 'First try.');
    // and round again: nothing drops out
    await ver(p, 'ai');
    await use(p);
    await p.keyboard.press('Enter');
    await p.keyboard.type(' Third.');
    await w(p, 900);
    const t = await D(id(2));
    assert.equal(t.reply, d + ' Third.');
    assert.deepEqual([...t.mine].sort(), ['First try.', d + ' Second.'].sort());
    await ver(p, 'old');
    const a = await p.locator('#chg').innerText();
    await ver(p, 'old');
    assert.deepEqual([a, await p.locator('#chg').innerText()].sort(), ['First try.', d + ' Second.'].sort());
    return p;
  },
  async look() {
    const p = await open();
    await w(p, 400);
    await to(p, 'Jonas');
    await write(p, 'Mine alone.');
    await ver(p, 'ai');
    await w(p, 900);
    assert.equal((await D(id(2))).reply, 'Mine alone.', 'looking chose the AI’s');
    assert.match(await says(p), /Yours will be posted/);
    assert.match(await p.locator('#copy').innerText(), /Copy yours/);
    await copy(p);
    assert.equal(await clip(p), 'Mine alone.');
    await to(p, 'Mira');
    await to(p, 'Jonas');
    assert.match(await p.locator('#ver [aria-pressed=true]').innerText(), /Yours/);
    assert.equal(await val(p), 'Mine alone.');
    await ver(p, 'ai');
    await again(p);
    assert.match(await p.locator('#ver [aria-pressed=true]').innerText(), /Yours/);
    await ver(p, 'ai');
    await p.click('#done');
    await w(p, 600);
    assert.equal((await D(id(2))).reply, 'Mine alone.');
    return p;
  },
  async record() {
    const p = await open();
    await w(p, 400);
    await to(p, 'Jonas');
    await write(p, 'The words I sent.');
    await copy(p);
    await ver(p, 'ai');
    await use(p);
    await again(p);
    await p.click('#done');
    await w(p, 700);
    let t = await D(id(2));
    assert.equal(t.reply, 'The words I sent.');
    assert.match(await p.locator('#slot').innerText(), /text you copied/);
    await to(p, 'Jonas');
    assert.equal(await val(p), 'The words I sent.');
    // changed after copying: the copied text goes on record, it is said, and the later one is a press away
    await to(p, 'Tomasz');
    await write(p, 'Copied.');
    await copy(p);
    await write(p, 'Changed later.');
    await p.click('#done');
    await w(p, 700);
    t = await D(id(4));
    assert.equal(t.reply, 'Copied.');
    assert.deepEqual(t.mine, ['Changed later.']);
    await p.click('#slot [data-a=extra]');
    await w(p, 400);
    t = await D(id(4));
    assert.equal(t.reply, 'Changed later.');
    assert.deepEqual(t.mine, ['Copied.']);
    await to(p, 'Tomasz');
    await ver(p, 'old');
    return p;
  },
  async undone() {
    const p = await open();
    await w(p, 400);
    await to(p, 'Jonas');
    await write(p, 'Copied.');
    await copy(p);
    await write(p, 'Changed later.');
    await p.click('#done');
    await w(p, 700);
    assert.equal((await D(id(2))).reply, 'Copied.');
    await p.click('#slot [data-a=undo]');
    await w(p, 500);
    const t = await D(id(2));
    assert.equal(t.reply, 'Changed later.');
    assert.equal(t.status, 'todo');
    assert.equal(await val(p), 'Changed later.');
    // copied by hand counts as copied
    await p.locator('#reply').click();
    await p.keyboard.press('Control+A');
    await p.keyboard.press('Control+C');
    await w(p, 200);
    assert(await p.locator('#copy.did').count());
    await p.click('#done');
    await w(p, 600);
    assert.equal((await D(id(2))).reply, 'Changed later.');
    return p;
  },
  async listed() {
    const p = await open();
    await w(p, 400);
    await to(p, 'Mira');
    await copy(p);
    assert.match(await row(p, 'Mira').innerText(), /Copied$/);
    await write(p, 'New words.');
    assert.match(await row(p, 'Mira').innerText(), /edited/i);
    assert.match(await row(p, 'Mira').innerText(), /copied/i);
    assert.match(await says(p), /copied an earlier text/);
    await again(p);
    assert.match(await row(p, 'Mira').innerText(), /copied.*edited/i);
    await copy(p);
    assert.match(await row(p, 'Mira').innerText(), /Copied$/);
    assert.equal(await says(p), '');
    return p;
  },
  async message() {
    const p = await open();
    await w(p, 500);
    const on = () => p.locator('#slot.on').count();
    for (const how of [() => row(p, 'Elena').click(), () => p.keyboard.press('j')]) {
      await p.click('#acts [data-a=skip]');
      await w(p, 600);
      assert.equal(await on(), 1);
      await how();
      await w(p, 400);
      assert.equal(await on(), 0, 'the message is about somebody else');
      const s = JSON.stringify((await h.state()).docs);
      await p.keyboard.press('u');
      await w(p, 300);
      assert.equal(JSON.stringify((await h.state()).docs), s, 'an undo nobody can see');
    }
    return p;
  },
  async rewrite() {
    const p = await open();
    await w(p, 400);
    await to(p, 'Elena');
    await write(p, 'We inherited one like this too. Writing down what it did every night helped more than any test.');
    await p.click('#cmp');
    await w(p, 300);
    assert.match(await p.locator('.was small').innerText(), /Rewritten/);
    return p;
  },
  async tab() {
    for (const [W, H, ms] of [
      [1440, 900, 0],
      [1440, 900, 600],
      [360, 404, 600],
    ]) {
      const p = await open({ w: W, h: H });
      await w(p, 500);
      await p.keyboard.press('Enter');
      await p.keyboard.type(' x');
      await w(p, ms);
      await p.keyboard.press('Tab');
      assert.match(await p.evaluate(() => document.activeElement.textContent), /^Proofread/, W + ' ' + ms);
      await p.keyboard.press('Tab');
      assert.equal(await p.evaluate(() => document.activeElement.id), 'ask', W + ' ' + ms);
      await p.context().close();
    }
  },
  async room() {
    const p = await open({ w: 1280, h: 720 });
    await w(p, 400);
    await to(p, 'Elena');
    await write(p, 'One more thing worth saying about nights like these. '.repeat(9).trim());
    const tall = () =>
      p.evaluate(() => {
        const c = document.querySelector('.paper.alt') ? document.querySelector('#chg') : document.querySelector('#reply');
        return { h: c.clientHeight, f: document.querySelector('#ffb').offsetHeight, cut: c.scrollHeight > c.clientHeight + 4 };
      });
    await p.click('#cmp');
    await w(p, 500);
    let x = await tall();
    assert(!x.cut || x.f === 0, 'Changes ' + JSON.stringify(x));
    await p.click('#cmp');
    await w(p, 400);
    assert.equal((await tall()).f, 0, 'the reasons wait until they are wanted');
    await p.click('#done');
    await w(p, 700);
    await to(p, 'Elena');
    x = await tall();
    assert(!x.cut || x.f === 0, 'posted ' + JSON.stringify(x));
    return p;
  },
  async paste() {
    for (const [W, H] of [
      [360, 404],
      [390, 508],
      [1280, 720],
    ]) {
      const p = await open({ w: W, h: H });
      await w(p, 500);
      await p.evaluate(() => navigator.clipboard.writeText('A long line to paste into the reply. '.repeat(30) + 'THE END'));
      await p.locator('#reply').click();
      await p.keyboard.press('Control+A');
      await p.keyboard.press('Control+V');
      await w(p, 700);
      const x = await p.locator('#reply').evaluate((e) => ({ y: e.scrollTop, left: e.scrollHeight - e.clientHeight - e.scrollTop }));
      assert(x.y > 50 && x.left < 24, W + ' the caret is out of sight ' + JSON.stringify(x));
      await p.context().close();
    }
  },
  async thread() {
    for (const [W, H] of [
      [1440, 900],
      [1280, 720],
      [1920, 1080],
      [1024, 768],
      [390, 844],
      [360, 740],
    ]) {
      const p = await open({ w: W, h: H });
      await w(p, 500);
      await p.evaluate(() => go([...T].find(([, t]) => t.name.startsWith('Tomasz'))[0]));
      await w(p, 500);
      await p.locator('#reply').fill('Long enough to need reasons below. '.repeat(6));
      await w(p, 600);
      await p.evaluate(() => go([...T].find(([, t]) => t.name.startsWith('Priya'))[0]));
      await w(p, 600);
      const hit = await p.evaluate(async () => {
        let q = null;
        const o = new MutationObserver((l) =>
          l.forEach((m) =>
            m.addedNodes.forEach((n) => {
              if (n.classList?.contains('thread')) q = n.firstChild.getAttribute('d');
            }),
          ),
        );
        o.observe(document.body, { childList: true });
        document.querySelector('#done').click();
        await new Promise((r) => setTimeout(r, 20));
        const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
        path.setAttribute('d', q);
        const L = path.getTotalLength(),
          pts = Array.from({ length: 300 }, (_, i) => path.getPointAtLength((L * i) / 299));
        const out = new Set();
        for (let k = 0; k < 4; k++) {
          const boxes = [];
          const tw = document.createTreeWalker(document.body, 4);
          let n;
          while ((n = tw.nextNode())) {
            if (!n.data.trim() || !n.parentElement.checkVisibility({ visibilityProperty: true }) || n.parentElement.closest('script,style,#flower,.off')) continue;
            const r = document.createRange();
            r.selectNodeContents(n);
            for (const b of r.getClientRects()) boxes.push([n.data.trim().slice(0, 20), b]);
          }
          document.querySelectorAll('button,a,textarea,input').forEach((e) => {
            if (e.checkVisibility({ visibilityProperty: true }) && !e.closest('#flower,.off') && e.id !== 'flower') {
              const b = e.getBoundingClientRect(),
                i = e.tagName === 'TEXTAREA' ? parseFloat(getComputedStyle(e).paddingLeft) : 0;
              boxes.push([e.id || e.textContent.slice(0, 20), { left: b.left + i, right: b.right - i, top: b.top, bottom: b.bottom, width: b.width }]);
            }
          });
          for (const [l, b] of boxes) if (b.width && pts.some((a) => a.x > b.left - 2 && a.x < b.right + 2 && a.y > b.top - 2 && a.y < b.bottom + 2)) out.add(l);
          await new Promise((r) => setTimeout(r, 110));
        }
        return q ? [...out] : ['no thread'];
      });
      assert.deepEqual(hit, [], W + 'x' + H);
      await p.context().close();
    }
  },
  async before() {
    const p = await open({
      ops: [
        {
          path: id(9),
          body: {
            day: id(1).slice(8, 18),
            n: 0.5,
            plat: 'x',
            name: 'Vera Old',
            url: 'https://x.com/vera/status/1',
            text: 'A post.',
            summary: '',
            why: '',
            draft: 'The draft.',
            reply: null,
            mine: 'Set aside in version five.',
            status: 'todo',
          },
        },
      ],
    });
    await w(p, 500);
    await to(p, 'Vera');
    const was = JSON.stringify((await h.state()).docs);
    assert.equal(await val(p), 'The draft.');
    assert.match(await p.locator('#ver [aria-pressed=true]').innerText(), /AI/);
    await ver(p, 'mine');
    assert.equal(await p.locator('#chg').innerText(), 'Set aside in version five.');
    assert.equal(JSON.stringify((await h.state()).docs), was, 'opening wrote something');
    await use(p);
    const t = await D(id(9));
    assert.equal(t.reply, 'Set aside in version five.');
    // the two things version five kept only in this browser
    await p.evaluate((k) => {
      localStorage.setItem('engager:old', JSON.stringify([[k, 'Left in the browser.']]));
      localStorage.setItem('engager:copied', JSON.stringify([k]));
    }, id(2).slice(8));
    await again(p);
    await to(p, 'Jonas');
    await ver(p, 'mine');
    assert.equal(await p.locator('#chg').innerText(), 'Left in the browser.');
    assert.match(await row(p, 'Jonas').innerText(), /Copied$/);
    await use(p);
    await again(p);
    await to(p, 'Jonas');
    assert.equal(await val(p), 'Left in the browser.');
    return p;
  },
};

try {
  for (const n in T) {
    if (only && !only.split(',').includes(n)) continue;
    const p = await T[n]();
    await p?.context().close();
    console.log('kept ' + n + ' ok');
  }
  assert.equal(h.errors.length, 0, 'unexpected errors: ' + h.errors.join('; '));
  console.log('kept all ok');
} finally {
  await h.end();
}
