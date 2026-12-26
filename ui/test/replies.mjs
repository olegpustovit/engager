// Port of prototype/test/replies.mjs against the real page & HTTP/SSE adapter.
import assert from 'node:assert';
import { createHarness, loadFixture, w } from './lib.mjs';

const { DAY, ops, id } = loadFixture();
const h = await createHarness();
const D = async (k) => (await h.state()).docs[k];
const foc = (p) => p.evaluate(() => document.activeElement.id || document.activeElement.dataset.v || document.activeElement.tagName);
const name = (p) => p.locator('.who h2').innerText();
const to = (p, n) => p.locator('#list .r', { hasText: n }).click();
const val = (p) => p.inputValue('#reply');
const agent = (k, body) => h.mutate({ path: k, op: 'patch', body });
const open = async (o = {}) => {
  await h.reset({ useSeed: false, ops: [...ops, ...(o.ops || [])] });
  return await h.open({ ...o, wait: '.talk' });
};

const only = process.argv.find((a) => !a.startsWith('--') && !a.endsWith('.mjs') && a !== process.argv[0]);
const T = {
  async mouse() {
    const p = await open();
    await w(p, 500);
    await to(p, 'Elena');
    await w(p, 500);
    const t = await D(id(1, 'linkedin'));
    const read = await p.locator('.post').evaluate((e) => [...e.children].map((x) => x.textContent).join('\n\n'));
    assert.equal(read, t.text);
    assert(t.text.length > 2900);
    await p.locator('.read').hover();
    await p.mouse.wheel(0, 900);
    await w(p, 400);
    const y = await p.locator('.read').evaluate((e) => e.scrollTop);
    assert(y > 300);
    assert(await p.locator('#copy').isVisible());
    await p.click('#view [data-v=sum]');
    await w(p, 600);
    assert(await p.locator('.sum').isVisible());
    await p.locator('.post').waitFor({ state: 'hidden', timeout: 3000 });
    assert.equal(await p.locator('.read').evaluate((e) => e.scrollTop), 0);
    await p.click('#view [data-v=post]');
    await w(p, 600);
    assert(Math.abs((await p.locator('.read').evaluate((e) => e.scrollTop)) - y) < 3, 'the place in the post is kept');
    await p.locator('#reply').click({ position: { x: 200, y: 20 } });
    await w(p, 500);
    assert.equal(await foc(p), 'reply');
    assert(!(await p.locator('.fb').isVisible()), 'no question before a change');
    await p.keyboard.press('Control+End');
    await p.keyboard.type(' Mine.');
    await w(p, 500);
    assert(await p.locator('#ask').isVisible());
    assert(!(await p.locator('.fb .chips').isVisible()), 'one line until it is wanted');
    await p.click('#ask');
    await w(p, 100);
    assert.equal(await p.locator('#whose .two [aria-pressed=true]').innerText(), 'Yours');
    await p.click('text=Sounds like AI');
    assert.equal(await p.locator('#ask').innerText(), 'Sounds like AI');
    await p.locator('#reply').click();
    assert(!(await p.locator('.fb .chips').isVisible()), 'the text has its room back');
    await p.keyboard.press('Control+End');
    await p.keyboard.type(' More.');
    assert((await val(p)).endsWith(' Mine. More.'));
    await w(p, 900);
    const x = await D(id(1, 'linkedin'));
    assert.deepEqual(x.fb.reply, ['Sounds like AI']);
    assert.equal(x.learned, false);
    assert(x.reply.endsWith(' More.'));
    assert(await p.locator('#list .r.edited', { hasText: 'Elena' }).isVisible());
    await to(p, 'Mira');
    await w(p, 300);
    assert.equal(await p.locator('#ver').innerText(), 'Written by AI');
    await p.locator('.fb').waitFor({ state: 'hidden', timeout: 3000 });
    await to(p, 'Elena');
    await w(p, 500);
    assert((await val(p)).endsWith(' More.'));
    assert.equal(await p.locator('#ask').innerText(), 'Sounds like AI');
    await p.click('#cmp');
    await w(p, 400);
    assert(await p.locator('#chg ins').count());
    await p.click('#cmp');
    await w(p, 300);
    const [pop] = await Promise.all([p.context().waitForEvent('page'), p.click('#copy')]);
    assert.match(pop.url(), /linkedin/);
    await pop.close();
    await w(p, 400);
    assert.equal((await p.evaluate(() => navigator.clipboard.readText())).trim(), x.reply);
    assert(await p.locator('#done.go').isVisible());
    await p.locator('#reply').click();
    await p.keyboard.type('!');
    await w(p, 250);
    assert(await p.locator('#copy.go').isVisible(), 'an edit after copying asks for a new copy');
    await p.click('#done');
    await w(p, 1100);
    assert.equal((await D(id(1, 'linkedin'))).status, 'done');
    assert.equal(await name(p), 'Samuel Okoro');
    await p.click('[data-a=undo]');
    await w(p, 500);
    assert.equal((await D(id(1, 'linkedin'))).status, 'todo');
    assert.equal(await name(p), 'Elena Marchetti');
    assert((await val(p)).includes('More.'));
    return p;
  },
  async keyboard() {
    const p = await open();
    await w(p, 500);
    await p.keyboard.press('j');
    await w(p, 200);
    assert.equal(await name(p), 'Jonas Ferreira');
    await p.keyboard.press('v');
    await w(p, 100);
    await p.keyboard.press('v');
    await p.keyboard.press('v');
    await w(p, 600);
    assert(await p.locator('.sum').isVisible());
    await p.keyboard.press('v');
    await w(p, 600);
    assert(await p.locator('.post').isVisible());
    await p.keyboard.press('Enter');
    await p.keyboard.type(' vdsc');
    assert((await val(p)).endsWith(' vdsc'), 'letters are text while typing');
    await w(p, 500);
    await p.keyboard.press('Tab');
    await p.keyboard.press('Tab');
    assert.equal(await p.evaluate(() => document.activeElement.id), 'ask');
    await p.keyboard.press('Enter');
    assert.equal(await foc(p), 'Sounds like AI', 'the first reason has the focus');
    await p.keyboard.press('Tab');
    assert.equal(await foc(p), 'Too generic');
    await p.keyboard.press('Enter');
    await w(p, 300);
    assert.deepEqual((await D(id(2))).fb.reply, ['Too generic']);
    await p.evaluate(() => document.activeElement.blur());
    await p.keyboard.press('Enter');
    const [pop] = await Promise.all([p.context().waitForEvent('page'), p.keyboard.press('Control+Enter')]);
    await pop.close();
    await w(p, 400);
    assert(await p.locator('#done.go').isVisible());
    await p.keyboard.press('Control+Enter');
    await w(p, 500);
    assert.equal((await D(id(2))).status, 'done');
    assert((await D(id(2))).reply.endsWith(' vdsc'));
    assert.equal(await name(p), 'Priya Nandakumar');
    assert.equal(await foc(p), 'BODY');
    await p.keyboard.press('v');
    await w(p, 200);
    assert(await p.locator('.sum').isVisible());
    assert.equal(await p.locator('#view button').count(), 0);
    await p.keyboard.press('s');
    await w(p, 300);
    await p.keyboard.press('2');
    await w(p, 300);
    assert.deepEqual((await D(id(3))).fb.post, ['Off topic']);
    await p.keyboard.press('u');
    await w(p, 300);
    assert.equal((await D(id(3))).status, 'todo');
    for (let i = 0; i < 4; i++) {
      await w(p, 420);
      await p.keyboard.press('d');
    }
    await w(p, 2500);
    for (const i of [3, 4, 5, 6]) assert.equal((await D(id(i))).status, 'done');
    assert.equal(await p.locator('#count .now').innerText(), '5');
    assert.equal(await p.locator('.drop').count(), 0);
    await p.locator('.r', { hasText: 'Elena' }).waitFor();
    assert.equal(await name(p), 'Elena Marchetti');
    await p.keyboard.press(' ');
    await w(p, 600);
    assert((await p.locator('.read').evaluate((e) => e.scrollTop)) > 200, 'space reads on');
    return p;
  },
  async agent() {
    const p = await open();
    await w(p, 500);
    const k = id(3);
    await to(p, 'Priya');
    await w(p, 300);
    await p.keyboard.press('Enter');
    await p.keyboard.type(' One');
    await agent(k, { text: 'The real post.\n\nWith two parts.', summary: 'It says two things.' });
    await p.keyboard.type(' two', { delay: 20 });
    await w(p, 1000);
    assert((await val(p)).endsWith(' One two'));
    assert.equal(await foc(p), 'reply');
    assert.equal(await p.locator('#view button').count(), 2);
    assert(await p.locator('.sum').isVisible(), 'what is being read stays');
    assert((await D(k)).reply.endsWith(' One two'));
    assert.equal((await D(k)).text, 'The real post.\n\nWith two parts.');
    await p.keyboard.press('Escape');
    await p.keyboard.press('v');
    await w(p, 600);
    assert.match(await p.locator('.post').innerText(), /real post/);

    // a new suggestion while the caret is in an untouched reply waits
    await to(p, 'Tomasz');
    await w(p, 300);
    const old = await val(p);
    await p.locator('#reply').click();
    await agent(id(4), { draft: 'A newer suggestion.' });
    await w(p, 350);
    assert.equal(await val(p), old);
    assert.match(await p.locator('#whose').innerText(), /newer/);
    assert.equal(await foc(p), 'reply');
    await p.keyboard.press('Control+End');
    await p.keyboard.type(' x');
    await w(p, 900);
    assert.equal(await val(p), old + ' x');
    assert.equal((await D(id(4))).reply, old + ' x');

    await to(p, 'Jonas');
    await w(p, 300);
    await agent(id(2), { draft: 'Fresh words.' });
    await w(p, 350);
    assert.equal(await val(p), 'Fresh words.');
    assert.equal(await p.locator('#list .r.edited', { hasText: 'Jonas' }).count(), 0);

    // copying takes what is on the screen
    await p.locator('#reply').click();
    await agent(id(2), { draft: 'Other words.' });
    await w(p, 250);
    const [pop] = await Promise.all([p.context().waitForEvent('page'), p.keyboard.press('Control+Enter')]);
    await pop.close();
    assert.equal((await p.evaluate(() => navigator.clipboard.readText())).trim(), 'Fresh words.');

    // status and deletion from elsewhere
    await to(p, 'Hannah');
    await w(p, 300);
    await p.keyboard.press('Enter');
    await p.keyboard.type(' Keep me');
    await h.mutate({ path: id(3, 'linkedin'), op: 'delete' });
    await w(p, 900);
    assert((await val(p)).endsWith(' Keep me'));
    assert.match(await p.locator('#acts').innerText(), /removed/);
    await p.keyboard.type(' too');
    await p.click('[data-a=keepit]');
    await w(p, 900);
    assert((await D(id(3, 'linkedin'))).reply.endsWith(' Keep me too'));
    assert.equal(await name(p), 'Hannah Vogel-Lindqvist, PhD');

    await to(p, 'Mira');
    await w(p, 200);
    await h.mutate({ path: id(1), op: 'delete' });
    await w(p, 400);
    assert.notEqual(await name(p), 'Mira Holt');

    // reading place survives an update
    await to(p, 'Elena');
    await w(p, 500);
    await p.locator('.read').evaluate((e) => (e.scrollTop = 700));
    await agent(id(1, 'linkedin'), { summary: 'Shorter.' });
    await w(p, 300);
    assert.equal(await p.locator('.read').evaluate((e) => e.scrollTop), 700);
    return p;
  },
  async safe() {
    const p = await open({
      ops: [
        {
          path: 'targets/' + DAY + '-x-00',
          body: {
            day: DAY,
            n: 0,
            plat: 'x',
            name: '<img src=x onerror=window.__hit=1>',
            handle: '',
            role: '<b>r</b>',
            url: 'javascript:window.__hit=1',
            text: '<script>window.__hit=1</script> <img src=x onerror=window.__hit=1>\njavascript:alert(1) https://example.com/a"onmouseover="window.__hit=1',
            summary: '<svg onload=window.__hit=1>',
            why: '<i>w</i>',
            draft: '</textarea><img src=x onerror=window.__hit=1>',
            status: 'todo',
          },
        },
      ],
    });
    await w(p, 500);
    await p.keyboard.press('v');
    await w(p, 400);
    await p.keyboard.press('Enter');
    await p.keyboard.type(' <img src=x onerror=window.__hit=1>');
    await p.click('#cmp');
    await w(p, 400);
    assert.equal(await p.evaluate(() => window.__hit), undefined);
    assert.equal(await p.locator('.read img,.read script,.read svg,.read b:not(.side b),#chg img').count(), 0);
    assert.equal(await p.locator('.post a').getAttribute('onmouseover'), null);
    assert.equal(await p.locator('#open').getAttribute('href'), '#');
    return p;
  },
  async phone() {
    const p = await open({ w: 390, h: 844, touch: true });
    await w(p, 600);
    const box = (s) => p.locator(s).evaluate((e) => e.getBoundingClientRect().toJSON());
    await p.evaluate(() => go([...T].find(([, t]) => t.name.startsWith('Elena'))[0], 1));
    await w(p, 500);
    assert((await box('.read')).height > 240);
    assert((await box('#acts')).bottom <= 844);
    const b0 = await box('#copy');
    await p.locator('#reply').tap(); // the first tap opens the resting reply, the second one writes
    await p.waitForSelector('.sheet:not(.tuck)');
    await p.locator('#reply').tap();
    await p.waitForFunction(() => document.activeElement.id === 'reply');
    await p.keyboard.press('Control+End');
    await p.keyboard.type(' ok');
    await w(p, 600);
    const b1 = await box('#copy');
    assert(Math.abs(b0.top - b1.top) < 2, 'buttons stay');
    await p.locator('#ask').tap();
    await w(p, 300);
    assert(Math.abs((await box('#copy')).top - b0.top) < 2, 'buttons stay with the reasons');
    await p.locator('.fb .chips button').first().tap();
    assert.equal(await p.locator('#ask').innerText(), 'Sounds like AI');
    assert.equal(await p.evaluate(() => document.documentElement.scrollWidth - innerWidth), 0);
    return p;
  },
  async motion() {
    const p = await open();
    await w(p, 1500);
    await to(p, 'Elena');
    await w(p, 900);
    const rate = async (l, f) => {
      const r = await p.evaluate(async (src) => {
        const t = [];
        let a = performance.now(),
          on = true;
        const q = (n) => {
          t.push(n - a);
          a = n;
          on && requestAnimationFrame(q);
        };
        requestAnimationFrame(q);
        const s = performance.now();
        (0, eval)('(' + src + ')')();
        const sync = performance.now() - s;
        await new Promise((r) => setTimeout(r, 900));
        on = false;
        t.sort((x, y) => x - y);
        return {
          sync: +sync.toFixed(1),
          median: +t[t.length >> 1].toFixed(1),
          p95: +t[Math.floor(t.length * 0.95)].toFixed(1),
          worst: +t.at(-1).toFixed(1),
        };
      }, f.toString());
      console.log('  ' + l, JSON.stringify(r));
      return r;
    };
    for (const q of ['page', 'page without the flower and light']) {
      if (q !== 'page') await p.evaluate(() => { bloom = null; gel = null; });
      console.log(' ' + q);
      const r = [
        await rate('post to summary', () => peek(true)),
        await rate('summary to post', () => peek(false)),
        await rate('first edit', () => {
          const r = document.querySelector('#reply');
          r.focus();
          r.value += ' a';
          r.dispatchEvent(new Event('input', { bubbles: true }));
        }),
        await rate('changes', () => act.cmp()),
        await rate('posted and next', () => { mark('done'); }),
      ];
      assert(r.every((x) => x.sync < 50), 'input waits for motion');
      await p.evaluate(() => go([...T].find(([, t]) => t.name.startsWith('Hannah'))[0], 1));
      await w(p, 700);
    }
    return p;
  },
};

try {
  for (const n in T) {
    if (only && n !== only) continue;
    const p = await T[n]();
    await p?.context().close();
    console.log('replies ' + n + ' ok');
  }
  assert.equal(h.errors.length, 0, 'unexpected errors: ' + h.errors.join('; '));
  console.log('replies all ok');
} finally {
  await h.end();
}
