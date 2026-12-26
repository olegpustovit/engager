// Port of prototype/test/fit.mjs: nothing cut off or overlapping, group centred at every width 340..2560.
import assert from 'node:assert';
import { createHarness, loadProofFixture, w } from './lib.mjs';

const { ops, answers } = loadProofFixture();
const AI = { provider: 'anthropic', model: 'claude-sonnet-5-6', hint: '4f2a' };
const h = await createHarness();

try {
  await h.reset({ useSeed: false, ops, ai: AI });
  await h.ai({ delayMs: 20, mode: 'map', status: 200, answers });
  const p = await h.open({ w: 1440, h: 800, wait: '.talk' });
  await w(p, 400);

  let bad = 0;
  const cut = (l) =>
    p.evaluate((l) => {
      const o = [],
        s = document.querySelector('.talk .sheet, .write .sheet').getBoundingClientRect();
      for (const e of document.querySelectorAll('.sheet button,.sheet a,#len span,.sheet input')) {
        if (!e.checkVisibility({ visibilityProperty: true }) || e.closest('.fold:not(.on)')) continue;
        const b = e.getBoundingClientRect();
        if (b.width && (b.left < s.left - 1 || b.right > s.right + 1 || (e.scrollWidth > e.clientWidth + 2 && getComputedStyle(e).display !== 'inline')))
          o.push((e.id || e.textContent) + ' ' + Math.round(b.right - s.right));
      }
      const r = [...document.querySelectorAll('.sheet .acts>*,.strip>*,#whose>*')]
        .filter((e) => e.checkVisibility({ visibilityProperty: true }) && e.offsetWidth)
        .map((e) => [e, e.getBoundingClientRect()]);
      r.forEach(([e, a], i) =>
        r.slice(i + 1).forEach(([f, b]) => {
          if (e.parentElement === f.parentElement && a.right > b.left + 1 && b.right > a.left + 1 && a.bottom > b.top + 1 && b.bottom > a.top + 1)
            o.push('overlap ' + (e.id || e.className) + '/' + (f.id || f.className));
        }),
      );
      if (document.documentElement.scrollWidth > innerWidth) o.push('page is wider');
      return o.length ? l + ' ' + innerWidth + ': ' + o.join(', ') : '';
    }, l);

  const see = async (l) => {
    const x = await cut(l);
    if (x) {
      bad++;
      console.log(x);
    }
  };

  for (const W of [2560, 1920, 1600, 1440, 1366, 1280, 1200, 1180, 1100, 1024, 860, 768, 600, 430, 390, 360, 340]) {
    await h.reset({ useSeed: false, ops, ai: AI });
    await h.ai({ delayMs: 20, mode: 'map', status: 200, answers });
    await p.setViewportSize({ width: W, height: W < 861 ? 800 : 760 });
    await p.reload();
    await p.waitForSelector('.talk', { timeout: 10000 });
    await w(p, 250);
    await p.evaluate(() => {
      const i = [...T].find(([, t]) => t.name.startsWith('Jonas'))[0];
      go(i, 1);
    });
    await w(p, 250);
    await see('open');
    await p.click('#pf [data-a=pfrun]');
    await p.waitForSelector('#pfn', { timeout: 5000 });
    await see('fixes');
    await p.evaluate(() => {
      const e = document.querySelector('#reply');
      e.focus();
      e.setSelectionRange(9999, 9999);
      document.execCommand('insertText', false, ' And one more thing about it all.');
    });
    await w(p, 150);
    await see('edited');
    await p.evaluate(() => {
      document.activeElement.blur();
      act.fb(document.querySelector('.fb [data-v="Pointless question"]'));
      act.fb(document.querySelector('.fb [data-v="Too long"]'));
    });
    await w(p, 150);
    await see('reasons');
    if (W >= 1180) {
      const g = await p.evaluate(() => {
        const a = document.querySelector('#list').getBoundingClientRect(),
          b = document.querySelector('.talk .sheet').getBoundingClientRect();
        return Math.round((a.left + 14 + b.right) / 2 - innerWidth / 2);
      });
      if (Math.abs(g) > 8) {
        bad++;
        console.log(W, 'group off centre by', g);
      }
    }
  }
  assert.equal(bad, 0);
  assert.equal(h.errors.length, 0, 'unexpected errors: ' + h.errors.join('; '));
  console.log('fit ok');
} finally {
  await h.end();
}
