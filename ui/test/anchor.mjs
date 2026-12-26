// Port of prototype/test/anchor.mjs: action bar stays anchored across people, typing, reasons, copy, AI's, changes, skip.
import assert from 'node:assert';
import { createHarness, loadFixture, w } from './lib.mjs';

const { ops } = loadFixture();
const h = await createHarness();

try {
  for (const [W, H] of [
    [1440, 736],
    [1280, 720],
    [1440, 900],
    [1920, 1080],
    [2560, 1300],
  ]) {
    await h.reset({ useSeed: false, ops });
    const p = await h.open({ w: W, h: H, wait: '.talk' });
    await w(p, 500);
    const at = () =>
      p.evaluate(() => {
        const b = document.querySelector('.talk .gel').getBoundingClientRect();
        return [b.left, b.top, b.bottom].map(Math.round) + '';
      });
    const to = (n) => p.evaluate((n) => go([...T].find(([, t]) => t.name.startsWith(n))[0], 1), n);
    const o = await at();
    const same = async (n) => {
      const x = await at();
      assert.equal(x, o, W + 'x' + H + ' moved: ' + n);
    };
    for (const n of ['Elena', 'Mira', 'Hannah', 'Priya', 'Jonas']) {
      await to(n);
      await w(p, 90);
      await same(n);
      await w(p, 300);
      await same(n);
    }
    await p.locator('#reply').click();
    await same('caret');
    await p.keyboard.press('Control+A');
    await p.keyboard.type('Short.');
    for (let i = 0; i < 6; i++) {
      await w(p, 70);
      await same('reasons ' + i);
    }
    await p.click('#ask');
    await w(p, 60);
    await same('asked');
    await p.locator('.fb [data-a=say]').click();
    await w(p, 400);
    await same('note');
    assert(await p.locator('#note').isVisible());
    assert((await p.locator('#reply').evaluate((e) => e.clientHeight)) >= 58);
    await p.locator('#reply').fill('Long words again and again. '.repeat(30));
    await w(p, 400);
    await same('long reply');
    const [q] = await Promise.all([p.context().waitForEvent('page'), p.click('#copy')]);
    await q.close();
    await w(p, 300);
    await same('copied');
    await p.click('#ver [data-v=ai]');
    await w(p, 300);
    await same('AI');
    await p.click('#ver [data-v=mine]');
    await p.click('#cmp');
    await w(p, 300);
    await same('changes');
    await p.click('#acts [data-a=skip]');
    await w(p, 60);
    await same('skip');
    await w(p, 500);
    await same('message');
    const m = await p.evaluate(() => {
      const b = document.querySelector('#slot').getBoundingClientRect();
      return b.bottom <= innerHeight + 1;
    });
    assert(m, W + 'x' + H + ' the message is cut');
    // the longest messages, alone and with a trouble above them, fit under the card and never push it
    for (const [n, t, long] of [['later', '', 1], ['trouble', 'Not saved. Your changes are kept here.', 0], ['trouble and later', 'Not saved. Your changes are kept here.', 1]]) {
      await p.evaluate(([t, long]) => {
        trouble(t);
        const x = [...T].find(([, t]) => t.name.startsWith('Hannah'));
        long ? toast(' marked as posted with the text you copied, not the later one.', true, ['I posted the later one', () => {}], x[1].name) : skipped(x[0]);
      }, [t, long]);
      await w(p, 400);
      await same(n);
      assert(await p.evaluate(() => document.querySelector('#slot').getBoundingClientRect().bottom <= innerHeight + 1), W + 'x' + H + ' cut: ' + n);
    }
    console.log('anchor ' + W + 'x' + H + ' ok ' + o);
    await p.context().close();
  }
  assert.equal(h.errors.length, 0, 'unexpected errors: ' + h.errors.join('; '));
  console.log('anchor all ok');
} finally {
  await h.end();
}
