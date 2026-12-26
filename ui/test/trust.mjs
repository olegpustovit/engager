// Port of prototype/test/trust.mjs against the real page & HTTP/SSE adapter.
import assert from 'node:assert';
import { createHarness, loadFixture, w } from './lib.mjs';

const { ops, id } = loadFixture();
const h = await createHarness();
const D = async (k) => (await h.state()).docs[k];
const to = (p, n) => p.locator('#list .r', { hasText: n }).click();
const val = (p) => p.inputValue('#reply');
const name = (p) => p.locator('.who h2').innerText();
const type = async (p, s) => {
  await p.locator('#reply').click();
  await p.keyboard.press('Control+A');
  await p.keyboard.type(s);
};
const snap = async () => {
  const docs = (await h.state()).docs;
  return JSON.stringify(
    Object.entries(docs)
      .filter(([k]) => k.startsWith('targets/'))
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([k, t]) => [k, t.reply ?? null, t.status || 'todo', t.fb || null]),
  );
};
const open = async (o = {}) => {
  await h.reset({ useSeed: false, ops });
  return await h.open({ ...o, wait: '.talk' });
};

const only = process.argv.find((a) => !a.startsWith('--') && !a.endsWith('.mjs') && a !== process.argv[0]);
const T = {
  async crossing() {
    const p = await open();
    await w(p, 400);
    for (const [a, b, k] of [
      ['Jonas', 'Priya', 3],
      ['Samuel', 'Hannah', [3, 'linkedin']],
    ]) {
      const key = Array.isArray(k) ? id(...k) : id(k);
      const draft = (await D(key)).draft;
      await to(p, a);
      await w(p, 500);
      await type(p, 'Only for ' + a + ', nobody else.');
      if (a === 'Jonas') {
        await p.click('#done');
        await w(p, 900);
      } else {
        await p.keyboard.press('Escape');
        await p.keyboard.press('j');
        await w(p, 600);
      }
      assert((await name(p)).startsWith(b));
      for (const actFn of [
        () => p.keyboard.press('Control+Z'),
        () => p.keyboard.press('Control+Shift+Z'),
        () => p.evaluate(() => document.execCommand('undo')),
        () => p.evaluate(() => document.execCommand('redo')),
      ]) {
        if (!(await name(p)).startsWith(b)) await to(p, b);
        await p.locator('#reply').click();
        await actFn();
        await w(p, 120);
        assert.equal(await val(p), draft, 'text of ' + a + ' reached ' + b);
      }
      await w(p, 900);
      assert.equal((await D(key)).reply ?? null, null);
    }
    return p;
  },
  async emptied() {
    const p = await open();
    await w(p, 400);
    await to(p, 'Jonas');
    await w(p, 400);
    await p.locator('#reply').click();
    await p.keyboard.press('Control+A');
    await p.keyboard.press('Delete');
    await p.keyboard.press('Escape');
    await p.keyboard.press('j');
    await w(p, 600);
    const d = (await D(id(3))).draft;
    await p.locator('#reply').click();
    await p.keyboard.press('Control+Z');
    await w(p, 900);
    assert.equal(await val(p), d);
    assert.equal((await D(id(3))).reply ?? null, null);
    return p;
  },
  async stray() {
    const p = await open();
    await w(p, 600);
    await to(p, 'Mira');
    await w(p, 700);
    for (const text of ['hello there, dear edited words', 'echo does seem fine', 'sender said d s d c u']) {
      await to(p, 'Jonas');
      await w(p, 500);
      const before = await snap();
      await p.keyboard.type(text, { delay: 30 });
      await w(p, 900);
      assert.equal(await snap(), before, 'after a click: ' + text);
      if (!(await name(p)).startsWith('Jonas')) await to(p, 'Jonas');
    }
    await to(p, 'Jonas');
    await w(p, 500);
    await p.locator('#reply').click();
    await p.keyboard.press('Control+End');
    await p.keyboard.type(' mine', { delay: 20 });
    const was = JSON.parse(await snap()).filter((t) => t[0] !== id(2));
    const at = p.locator('#list .r', { hasText: 'Priya' });
    await at.click();
    await p.keyboard.type('desk said undo echo', { delay: 40 });
    await w(p, 900);
    const x = JSON.parse(await snap());
    assert(x.find((t) => t[0] === id(2))[1].endsWith(' mine'));
    assert.deepEqual(x.filter((t) => t[0] !== id(2)), was);
    assert.equal(await name(p), 'Priya Nandakumar');
    return p;
  },
  async versions() {
    const p = await open();
    await w(p, 500);
    const k = id(2);
    const d = (await D(k)).draft;
    await to(p, 'Jonas');
    await w(p, 400);
    await type(p, 'My own words.');
    await w(p, 900);
    await p.click('#whose [data-v=ai]');
    await w(p, 300);
    assert.equal(await p.locator('#chg').innerText(), d);
    await w(p, 700);
    assert.equal((await D(k)).reply, 'My own words.', 'looking changes nothing');
    await p.click('#use');
    await w(p, 700);
    assert.deepEqual((await D(k)).mine, ['My own words.']);
    assert.equal((await D(k)).reply ?? null, null);
    const [pop] = await Promise.all([p.context().waitForEvent('page'), p.click('#copy')]);
    await pop.close();
    await w(p, 900);
    assert.equal((await p.evaluate(() => navigator.clipboard.readText())).trim(), d, 'the text on the screen is copied');
    assert.equal((await D(k)).reply ?? null, null);
    await w(p, 8000);
    await to(p, 'Mira');
    await w(p, 300);
    await p.reload();
    await p.waitForSelector('.talk');
    await w(p, 500);
    await to(p, 'Jonas');
    await w(p, 400);
    await p.click('#whose [data-v=mine]');
    await w(p, 300);
    await p.click('#use');
    await w(p, 300);
    assert.equal(await val(p), 'My own words.');
    await p.locator('#reply').click();
    await p.keyboard.press('Control+End');
    await p.keyboard.type(' Again.');
    await w(p, 900);
    assert.equal((await D(k)).reply, 'My own words. Again.');
    return p;
  },
  async empty() {
    const p = await open();
    await w(p, 400);
    await to(p, 'Jonas');
    await w(p, 500);
    for (const s of ['', '   ']) {
      await p.locator('#reply').click();
      await p.keyboard.press('Control+A');
      await p.keyboard.press('Delete');
      if (s) await p.keyboard.type(s);
      let opened = 0;
      p.context().on('page', () => opened++);
      for (const actFn of [
        () => p.locator('#copy').click({ force: true }),
        () => p.locator('#done').click({ force: true }),
        () => p.keyboard.press('Control+Enter'),
      ]) {
        await actFn();
        await w(p, 300);
      }
      await p.keyboard.press('Escape');
      await w(p, 500);
      await p.keyboard.press('d');
      await w(p, 500);
      await p.keyboard.press('c');
      await w(p, 300);
      assert.equal(opened, 0, 'opened the site with nothing to post');
      assert.equal((await D(id(2))).status || 'todo', 'todo', 'marked posted while empty');
    }
    assert.equal(await p.locator('#done').getAttribute('aria-disabled'), 'true');
    assert(await p.locator('#reply').getAttribute('placeholder'));
    return p;
  },
  async reload() {
    const p = await open({ allowConsoleError: true });
    await w(p, 500);
    await to(p, 'Samuel');
    await w(p, 400);
    await type(p, 'Half a thought');
    await p.reload();
    await p.waitForSelector('.talk');
    await w(p, 500);
    assert.equal(await name(p), 'Samuel Okoro', 'the same person is open');
    assert.equal(await val(p), 'Half a thought');
    await p.click('#ask');
    await p.click('.fb .chips button >> nth=0');
    await p.reload();
    await p.waitForSelector('.talk');
    await w(p, 900);
    const t = await D(id(2, 'linkedin'));
    assert.equal(t.reply, 'Half a thought');
    assert.equal((t.fb?.reply || []).length, 1);

    // a save that never gets through while offline is kept locally and sent next time
    await p.locator('#reply').click();
    await p.keyboard.press('Control+End');
    await h.offline(true);
    await p.keyboard.type(' that stays');
    await w(p, 1200);
    assert((await D(id(2, 'linkedin'))).reply === 'Half a thought', 'server should not have offline edit yet');
    await h.offline(false);
    await p.reload();
    await p.waitForSelector('.talk');
    await w(p, 900);
    assert.equal(await val(p), 'Half a thought that stays');
    assert.equal((await D(id(2, 'linkedin'))).reply, 'Half a thought that stays');
    assert.equal(
      await p.evaluate(() => Object.keys(localStorage).filter((k) => k.includes(':w:')).length),
      0,
      'nothing is left over once saved',
    );
    return p;
  },
};

try {
  for (const n in T) {
    if (only && !only.split(',').includes(n)) continue;
    const p = await T[n]();
    await p?.context().close();
    console.log('trust ' + n + ' ok');
  }
  assert.equal(h.errors.length, 0, 'unexpected errors: ' + h.errors.join('; '));
  console.log('trust all ok');
} finally {
  await h.end();
}
