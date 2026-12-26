// Port of prototype/test/caret.mjs: caret line is always whole with clear margin for typing, pasting, arrows, undo/redo.
import assert from 'node:assert';
import { createHarness, loadFixture, w } from './lib.mjs';

const { ops } = loadFixture();
const h = await createHarness();

const caret = (p) =>
  p.evaluate(() => {
    const r = document.querySelector('#reply'),
      x = getComputedStyle(r),
      m = document.createElement('div'),
      s = document.createElement('span'),
      at = r.selectionDirection === 'backward' ? r.selectionStart : r.selectionEnd;
    m.style.cssText =
      'position:absolute;left:0;top:0;visibility:hidden;white-space:pre-wrap;overflow-wrap:anywhere;box-sizing:border-box;width:' +
      r.clientWidth +
      'px';
    for (const k of ['fontFamily', 'fontSize', 'lineHeight', 'fontStretch', 'fontWeight', 'letterSpacing', 'paddingLeft', 'paddingRight', 'paddingTop'])
      m.style[k] = x[k];
    s.textContent = '|';
    m.append(r.value.slice(0, at), s, r.value.slice(at));
    document.body.append(m);
    const l = parseFloat(x.lineHeight),
      y = s.offsetTop + s.offsetHeight / 2 - l / 2 - r.scrollTop;
    m.remove();
    return { top: y, below: r.clientHeight - y - l, scroll: r.scrollTop, h: r.clientHeight, max: r.scrollHeight - r.clientHeight };
  });

try {
  for (const [W, H] of [
    [1440, 736],
    [1280, 720],
    [1920, 1080],
    [860, 900],
    [390, 844],
  ]) {
    await h.reset({ useSeed: false, ops });
    const p = await h.open({ w: W, h: H, touch: W < 861, wait: '.talk' });
    await w(p, 400);
    await p.evaluate(() => go([...T].find(([, t]) => t.name.startsWith('Elena'))[0], 1));
    await w(p, 300);
    const ok = async (n) => {
      await w(p, 60);
      const c = await caret(p);
      assert(c.below >= 23 && c.top >= 0 && (c.scroll < 1 || c.top >= 23 || c.h < 110), W + ' ' + n + ' ' + JSON.stringify(c));
    };
    const gel = () => p.evaluate(() => Math.round(document.querySelector('.talk .gel').getBoundingClientRect().top));
    await p.locator('#reply').click();
    await p.keyboard.press('Control+End');
    await w(p, 350);
    const g = await gel();
    await ok('open');
    await p.keyboard.type(' We did the same with our alerts, and the quiet ones turned out to matter most.', { delay: 4 });
    await ok('one more sentence');
    assert.equal(await gel(), g);
    for (let i = 0; i < 4; i++) {
      await p.keyboard.press('Enter');
      await ok('new line ' + i);
    }
    await p.keyboard.type('Another thought that goes on for a while. '.repeat(5));
    await ok('long');
    for (let i = 0; i < 12; i++) {
      await p.keyboard.press('ArrowUp');
      await ok('up ' + i);
    }
    for (let i = 0; i < 14; i++) {
      await p.keyboard.press('ArrowDown');
      await ok('down ' + i);
    }
    await p.keyboard.press('Control+Home');
    await ok('home');
    await p.evaluate(() => navigator.clipboard.writeText('Pasted words. '.repeat(40)));
    await p.keyboard.press('Control+V');
    await ok('paste');
    await p.keyboard.press('Control+Z');
    await ok('undo');
    await p.keyboard.press('Control+Shift+Z');
    await ok('redo');
    await p.keyboard.press('Control+End');
    await ok('end');
    assert.equal(await gel(), g, 'the actions moved');
    console.log('caret ' + W + ' ok');
    await p.context().close();
  }
  assert.equal(h.errors.length, 0, 'unexpected errors: ' + h.errors.join('; '));
  console.log('caret all ok');
} finally {
  await h.end();
}
