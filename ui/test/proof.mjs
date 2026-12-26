// Port of prototype/test/proof.mjs + real-app key safety, robust real-model handling, and shared-contract proof_base tests.
import assert from 'node:assert';
import { createHarness, loadProofFixture, w } from './lib.mjs';

const { ops, answers, id } = loadProofFixture();
const AI_ANTH = { provider: 'anthropic', model: 'claude-sonnet-5-6', hint: '4f2a' };
const h = await createHarness();
const D = async (k) => (await h.state()).docs[k];
const to = async (p, n) => {
  await p.evaluate((n) => go([...T].find(([, t]) => t.name.startsWith(n))[0], 1), n);
  await w(p, 420);
};
const val = (p, s = '#reply') => p.locator(s).inputValue();
const run = async (p) => {
  await p.click('#pf [data-a=pfrun]');
  await p.waitForSelector('#pfn,.pf .fine', { timeout: 6000 });
};
const marks = (p) => p.locator('#mir .fx').allTextContents();
const clip = (p) => p.evaluate(() => navigator.clipboard.readText());
const hover = async (p, i) => {
  const b = await p.locator('#mir .fx').nth(i).boundingBox();
  await p.mouse.move(b.x + b.width / 2, b.y + b.height / 2, { steps: 3 });
  return b;
};
const lies = (p) =>
  p.evaluate(() => {
    const f = document.querySelector('#reply,#post'),
      m = document.querySelector('#mir>div'),
      a = getComputedStyle(f),
      b = getComputedStyle(m);
    return (
      m.textContent.replace('\u200b', '') === f.value &&
      a.fontSize === b.fontSize &&
      a.lineHeight === b.lineHeight &&
      a.paddingLeft === b.paddingLeft &&
      a.paddingTop === b.paddingTop &&
      a.fontStretch === b.fontStretch &&
      m.offsetWidth === f.clientWidth &&
      Math.abs(m.scrollHeight - f.scrollHeight) <= Math.max(2, f.clientHeight - m.offsetHeight)
    );
  });

const open = async (o = {}) => {
  await h.reset({ useSeed: false, ops: [...ops, ...(o.ops || [])], ai: o.key ? AI_ANTH : null, writeDelayMs: o.writeDelayMs || 0 });
  await h.ai({ delayMs: o.delayMs ?? 40, mode: 'map', status: 200, keyStatus: 200, answers: { ...answers, ...(o.answers || {}) } });
  return await h.open({ ...o, wait: '.talk' });
};

const only = process.argv.find((a) => !a.startsWith('--') && !a.endsWith('.mjs') && a !== process.argv[0]);

async function pendingProof(action) {
  const p = await open({ key: 1, allowConsoleError: true });
  await to(p, 'Jonas');
  const path = id(2), refused = typeof action === 'number';
  const patches = [];
  p.on('request', r => {
    if (r.method() === 'PATCH' && r.url().endsWith('/api/docs/' + path)) patches.push(r.postDataJSON());
  });
  let release;
  if (action === 'inflight') {
    const gate = new Promise(resolve => { release = resolve; });
    await p.route('**/api/docs/' + path, async route => {
      await gate;
      await route.continue();
    }, { times: 1 });
  }
  await h.offline(!refused);
  await run(p);
  if (refused) {
    await p.waitForFunction(() => !busy.size);
    await h.fail({ match: 'PATCH /api/docs/' + path, status: action, error: 'invalid_body' });
  } else if (!release) await p.waitForSelector('#fault.on');
  const corrected = await val(p);
  let expected = corrected + ' My words.';
  if (action === 'skip') {
    await p.click('[data-a=skip]');
    expected = null;
  } else if (action === 'post') {
    await p.click('#copy');
    await p.waitForSelector('#copy.did');
    expected = await clip(p);
    await p.click('#done');
  } else await p.fill('#reply', expected);
  if (release) {
    release();
    await p.waitForSelector('#fault.on');
  }
  if (action === 'skip' || action === 'post') await p.evaluate(path => flushNow(path), path);
  if (!refused) await h.mutate({ path, op: 'patch', body: { draft: 'Agent changed this.', reply: null } });
  if (action === 'reload') {
    await p.reload();
    await p.waitForSelector('.talk');
    await p.evaluate(path => flushNow(path), path);
  }
  await h.offline(false);
  await p.evaluate(event => window.dispatchEvent(new Event(event)), action === 'pagehide' ? 'pagehide' : 'online');
  await w(p, 500);
  const doc = await D(path);
  assert.equal(doc.reply, expected);
  if (action === 'skip') assert.equal(doc.status, 'skipped');
  if (action === 'post') assert.equal(doc.status, 'done');
  if (refused) {
    assert.equal(patches.length, 3);
    assert(patches[1].proof);
  }
  if (action !== 'skip') {
    assert.strictEqual(patches.at(-1).proof, null);
    assert(!('proof_base' in patches.at(-1)));
  }
  assert.deepEqual(await p.evaluate(() => Object.keys(localStorage).filter(k => /:[wb]:/.test(k))), []);
  return p;
}

const T = {
  offlineTyping: () => pendingProof('online'),
  inflightTyping: () => pendingProof('inflight'),
  reloadTyping: () => pendingProof('reload'),
  pagehideTyping: () => pendingProof('pagehide'),
  offlineSkip: () => pendingProof('skip'),
  offlinePosted: () => pendingProof('post'),
  refused400: () => pendingProof(400),
  refused409: () => pendingProof(409),
  refused413: () => pendingProof(413),
  async fixes() {
    const p = await open({ key: 1 });
    await w(p, 300);
    await to(p, 'Jonas');
    await run(p);
    assert.deepEqual(await marks(p), ['separate', 'the', 'because', 'an', 'yours?']);
    assert(await lies(p));
    assert(!/seperate|teh|becuase/.test(await val(p)));
    assert.equal(await p.locator('#pfn').textContent(), '5 fixes');

    // Proofread's work: not a user edit, no #ask, lowercase kind stored on server
    assert.equal(await p.locator('#ask').isVisible(), false);
    assert(/Written by AI/.test(await p.locator('#ver').textContent()));
    assert.equal(await p.evaluate(() => edited(sel())), false);
    await w(p, 300);
    const d = await D(id(2));
    assert.equal(d.proof.fixes.length, 5);
    assert.equal(d.proof.fixes[0].was, 'seperate');
    assert.equal(d.proof.fixes[0].kind, 'spelling', 'kind must be stored lowercase per shared contract');
    assert.equal(d.proof.fixes[3].kind, 'grammar');
    assert.equal(d.proof.fixes[4].kind, 'punctuation');
    assert.equal('proof_base' in d, false, 'proof_base must never be stored in doc');

    const b = await hover(p, 1);
    await p.waitForSelector('#fix:not([hidden])', { timeout: 600 });
    const c = await p.locator('#fix').boundingBox();
    assert(c.y + c.height <= b.y || c.y >= b.y + b.height, 'the card covers the word');
    assert(/teh.*the.*Spelling.*Two letters/.test(await p.locator('#fix').textContent()));

    await p.mouse.move(c.x + c.width - 40, c.y + 18, { steps: 8 });
    await w(p, 350);
    assert(await p.locator('#fix').isVisible(), 'the card left before it was reached');
    await p.click('#fix .fxu');
    await w(p, 200);
    assert(/ and teh first/.test(await val(p)));
    assert(/Kept as you wrote it/.test(await p.locator('#fix').textContent()));
    await p.click('#fix .fxu');
    await w(p, 200);
    assert(/ and the first/.test(await val(p)));
    assert.equal((await marks(p)).length, 5);

    await p.mouse.move(5, 5);
    await w(p, 300);
    await hover(p, 1);
    await w(p, 200);
    await p.click('#fix .fxu');
    await w(p, 200);
    await p.mouse.move(5, 5);
    await w(p, 150);
    assert(!(await p.locator('#fix').isVisible()), 'the card goes with the pointer');
    assert.deepEqual(await marks(p), ['separate', 'because', 'an', 'yours?']);
    await p.click('[data-a=pfall]');
    await w(p, 300);
    assert(/seperate server, and teh first.*becuase.*me a hour.*your's\?$/.test(await val(p)));
    assert.equal((await marks(p)).length, 0);
    const dAfterAll = await D(id(2));
    assert.deepEqual(dAfterAll.proof.fixes, [], 'Undo all sends complete proof object with empty fixes');
    assert.deepEqual(dAfterAll.proof.kept, [['teh', 'the']], 'Undo all preserves kept');
    assert(typeof dAfterAll.proof.at === 'string' && dAfterAll.proof.at > d.proof.at, 'Undo all gets a fresh proof.at');

    // Free Put back from memory (no new AI call), advances proof.at on server
    assert(/Fixes undone/.test(await p.locator('#pf').textContent()));
    assert.equal(await p.locator('[data-a=pfrun]:visible').count(), 0, 'nothing that costs money stands here');
    await p.evaluate(() => { window.__n = 0; const f = AI.proof; AI.proof = (...a) => { window.__n++; return f(...a); }; });
    await p.click('[data-a=pfredo]');
    await w(p, 250);
    assert.deepEqual(await marks(p), ['separate', 'because', 'an', 'yours?']);
    assert(await lies(p));
    assert.equal(await p.evaluate(() => window.__n), 0);
    const dAfterRedo = await D(id(2));
    assert(dAfterRedo.proof.at > dAfterAll.proof.at, 'Put back gets a fresh proof.at');
    await p.click('[data-a=pfall]');
    await w(p, 250);

    // A word that was put back is not corrected again
    const baseAfterAll = await val(p);
    await h.ai({ mode: 'map', status: 200, delayMs: 40, answers: { ...answers, [baseAfterAll + ' ']: { text: answers[baseAfterAll].text + ' ', notes: answers[baseAfterAll].notes } } });
    await p.locator('#reply').click();
    await p.keyboard.press('Control+End');
    await p.keyboard.type(' ');
    await w(p, 100);
    await run(p);
    assert.equal((await marks(p)).length, 4);
    assert(/ teh /.test(await val(p)));
    return p;
  },

  async edit() {
    const p = await open({ key: 1 });
    await w(p, 300);
    await to(p, 'Jonas');
    await run(p);
    await p.locator('#reply').click();
    await p.keyboard.press('Control+Home');
    await p.keyboard.type('Hi Jonas. ');
    assert.deepEqual(await marks(p), ['separate', 'the', 'because', 'an', 'yours?']);
    assert(await lies(p));
    assert(await p.evaluate(() => edited(sel())));
    assert(await p.locator('#ask').isVisible());
    await p.evaluate(() => {
      const r = document.querySelector('#reply'),
        i = r.value.indexOf('because') + 3;
      r.setSelectionRange(i, i);
    });
    await p.keyboard.type('x');
    assert.deepEqual(await marks(p), ['separate', 'the', 'an', 'yours?']);
    assert(await lies(p));
    await p.keyboard.press('Control+End');
    await p.keyboard.type(' Thanks');
    assert.deepEqual(await marks(p), ['separate', 'the', 'an', 'yours?']);
    await p.keyboard.press('Backspace');
    const [q] = await Promise.all([p.context().waitForEvent('page'), p.click('#copy')]);
    await q.close();
    await w(p, 150);
    assert.equal(await clip(p), await val(p));
    assert.equal((await marks(p)).length, 4, 'marks stay after copying');
    await p.click('#cmp');
    assert.equal((await marks(p)).length, 0, 'one kind of marking');
    assert.equal(await p.evaluate(() => getComputedStyle(document.querySelector('#mir')).visibility), 'hidden');
    await p.click('#pfn');
    assert.equal((await marks(p)).length, 4);
    assert(/1 of 4/.test(await p.locator('#fix').textContent()));
    return p;
  },

  async undo() {
    const p = await open({ key: 1 });
    await w(p, 300);
    await to(p, 'Jonas');
    const a = await val(p);
    await p.locator('#reply').click();
    await p.keyboard.press('Alt+p');
    await p.waitForSelector('#pfn', { timeout: 6000 });
    assert.equal(await p.evaluate(() => document.activeElement.id), 'reply');
    await p.keyboard.press('Control+z');
    await w(p, 200);
    assert.equal(await val(p), a);
    return p;
  },

  async race() {
    const p = await open({ key: 1, delayMs: 350 });
    await w(p, 300);
    await to(p, 'Jonas');
    await p.click('#pf [data-a=pfrun]');
    await p.locator('#reply').click();
    await p.keyboard.press('Control+End');
    await p.keyboard.type(' And hello.', { delay: 20 });
    await p.waitForSelector('#pfn', { timeout: 6000 });
    await w(p, 300);
    const v = await val(p);
    assert(/yours\? And hello\.$/.test(v), v);
    assert(await lies(p));
    assert.equal((await marks(p)).length, 5);
    assert.equal(await p.evaluate(() => document.querySelector('#reply').selectionStart), v.length);
    assert.equal((await D(id(2))).reply, v, 'typed suffix during proofread must survive on server');

    await to(p, 'Priya');
    const b = await val(p);
    await p.click('#pf [data-a=pfrun]');
    await to(p, 'Mira');
    const m = await val(p);
    await w(p, 700);
    assert.equal(await val(p), m);
    await to(p, 'Priya');
    assert.notEqual(await val(p), b);
    assert.deepEqual(await marks(p), ['half-finished', 'job,', 'heartbeat?']);

    // stopping leaves the text alone
    await to(p, 'Mira');
    await p.click('#pf [data-a=pfrun]');
    await p.click('[data-a=pfstop]');
    await w(p, 600);
    assert.equal(await val(p), m);
    assert.equal((await marks(p)).length, 0);
    return p;
  },

  async clean() {
    const p = await open({ key: 1 });
    await w(p, 300);
    await to(p, 'Elena');
    const v = await val(p);
    await run(p);
    assert(/Nothing to fix/.test(await p.locator('#pf').textContent()));
    assert.equal(await val(p), v);
    assert.notEqual(await p.evaluate(() => document.activeElement.id), 'reply');
    await p.locator('#reply').click();
    await p.keyboard.press('Control+End');
    await p.keyboard.type(' My own wrods.');
    assert(await p.locator('.pf .pfb').isVisible());
    return p;
  },

  async keys() {
    const p = await open({ key: 1 });
    await w(p, 450);
    await to(p, 'Jonas');
    await p.keyboard.press('p');
    await p.waitForSelector('#pfn', { timeout: 6000 });
    await p.keyboard.press('Tab');
    assert.equal(await p.evaluate(() => document.activeElement.id), 'pfn', 'the count is the next stop');
    await p.keyboard.press('Enter');
    assert(await p.evaluate(() => document.activeElement.matches('.fx')));
    assert(/1 of 5/.test(await p.locator('#fix').textContent()));
    await p.keyboard.press('ArrowLeft');
    assert(/1 of 5/.test(await p.locator('#fix').textContent()));
    await p.keyboard.press('ArrowRight');
    assert(/teh/.test(await p.locator('#fix').textContent()));
    await p.keyboard.press('Enter');
    await w(p, 200);
    assert(/ teh /.test(await val(p)));
    assert(/2 of 4/.test(await p.locator('#fix').textContent()));
    assert(/because/.test(await p.evaluate(() => document.activeElement.textContent)));
    await p.keyboard.press('Escape');
    assert.equal(await p.evaluate(() => document.activeElement.id), 'pfn');
    assert.equal(await p.locator('#fix').isVisible(), false);
    return p;
  },

  async touch() {
    const p = await open({ key: 1, touch: true, w: 390, h: 844 });
    await w(p, 400);
    await to(p, 'Jonas');
    await p.locator('#pf [data-a=pfrun]').tap();
    await p.waitForSelector('#pfn', { timeout: 6000 });
    await w(p, 700);
    const b = await p.locator('#mir .fx').nth(1).boundingBox();
    await p.touchscreen.tap(b.x + b.width / 2, b.y + b.height / 2);
    await w(p, 200);
    assert(await p.locator('#fix').isVisible());
    assert.notEqual(await p.evaluate(() => document.activeElement.id), 'reply', 'the keyboard opened');
    const c = await p.locator('#fix').boundingBox();
    assert(c.x >= 0 && c.x + c.width <= 390);
    assert(/2 of 5/.test(await p.locator('#fix').textContent()));
    for (const s of ['pfprev', 'pfnext']) {
      const sb = await p.locator('[data-a=' + s + ']').boundingBox();
      assert(sb.width >= 44 && sb.height >= 44, s + ' touch target too small');
    }
    await p.locator('[data-a=pfnext]').tap();
    assert(/3 of 5/.test(await p.locator('#fix').textContent()));
    await p.locator('[data-a=pfprev]').tap();
    await p.locator('#fix .fxu').tap();
    await w(p, 200);
    assert(/ teh /.test(await val(p)));
    const small = await p.evaluate(() => [...document.querySelectorAll('#pf button')].map((e) => e.offsetHeight + 8).every((h) => h >= 44));
    assert(small);
    return p;
  },

  // Real key step & key safety: password field, show/hide, sent once to PUT /api/ai/key, cleared after any answer, never stored anywhere
  async groq() {
    for (const [width, height] of [[390, 844], [1440, 736]]) {
      const p = await open({ w: width, h: height, touch: width === 390 });
      await to(p, 'Jonas');
      await p.click('#pf [data-a=pfrun]');
      assert.deepEqual(await p.locator('.ks [data-a=kprov]').allTextContents(), ['Anthropic', 'OpenAI', 'OpenRouter', 'Groq']);
      assert.match(await p.locator('.ks #kmsg').textContent(), /Groq is fastest/);
      await p.locator('#kin').fill('gsk_fixture_0001');
      assert.match(await p.locator('.ks #kmsg').textContent(), /looks like a Groq key/);
      await p.click('.ks [data-v=groq]');
      assert.match(await p.locator('.ks #kmsg').textContent(), /This is a Groq key/);
      assert.equal(await p.locator('.ks #kget a').getAttribute('href'), 'https://console.groq.com/keys');
      await p.evaluate(() => document.fonts.ready);
      const fits = await p.locator('.ks').evaluate((card) => {
        const box = card.getBoundingClientRect();
        return [...card.querySelectorAll('button, a, input')].every((item) => {
          const r = item.getBoundingClientRect();
          return r.left >= box.left && r.right <= box.right && r.bottom <= box.bottom + 1;
        });
      });
      assert(fits, 'key step fits at ' + width + '×' + height);
      await p.context().close();
    }

    const p = await open({ key: 1, allowConsoleError: true });
    await p.evaluate(() => show('guide'));
    await p.click('#kguide [data-a=kswap]');
    await p.click('#kguide [data-v=groq]');
    await p.fill('#kin', 'gsk_fixture_no-credit');
    await p.click('#kgo');
    await p.waitForSelector('#kmsg.bad');
    assert.equal(await p.locator('#kmsg a').getAttribute('href'), 'https://console.groq.com/settings/billing');
    assert.deepEqual((await h.state()).ai, AI_ANTH);
    assert((await p.request.post(h.baseUrl + '/api/ai', { data: { prompt: 'Check the old key.' } })).ok());

    await p.fill('#kin', 'gsk_fixture_0002');
    await p.click('#kgo');
    await p.waitForSelector('#ksaved');
    assert.match(await p.locator('#ksaved').textContent(), /Groq key ending in 0002/);
    assert.deepEqual(await p.locator('#kguide select option').evaluateAll(options => options.map(o => o.value)),
      ['openai/gpt-oss-20b', 'openai/gpt-oss-120b']);
    await p.locator('#kguide select').selectOption('openai/gpt-oss-120b');
    await p.waitForFunction(() => AI.on?.model === 'openai/gpt-oss-120b');
    await p.evaluate(() => show('replies'));
    await to(p, 'Jonas');
    const before = await val(p);
    const expected = answers[before];
    await h.ai({ mode: 'fixed', fixedText: '' });
    await p.click('#pf [data-a=pfrun]');
    await p.waitForFunction(() => document.querySelector('#pfs').textContent.includes('No useful answer'));
    assert.equal(await val(p), before);
    await h.ai({ fixedText: 'Here are the changes {draft}:\n' + JSON.stringify({ lines: expected.text.split('\n'), notes: expected.notes }) + '\nDone.' });
    await run(p);
    assert.equal(await val(p), expected.text);
    return p;
  },

  async key() {
    const p = await open({ key: 0, allowConsoleError: true });
    await w(p, 300);
    await to(p, 'Jonas');
    const v = await val(p);
    const sent = [];
    p.on('request', (r) => {
      if (r.url().includes('/api/')) sent.push({ url: r.url(), method: r.method(), body: r.postData() || '' });
    });

    await p.click('#pf [data-a=pfrun]');
    await p.waitForSelector('.ks');
    assert.equal(await p.evaluate(() => document.activeElement.id), 'kin');
    assert.equal(await p.locator('#kin').getAttribute('type'), 'password');
    assert.equal(await p.locator('[data-a=kex]').count(), 0, 'preview example key button must not exist in real app');

    // Failed key (422 bad_key): cleared after answer, never leaked into storage/DOM/error text
    const badSecret = 'sk-proj-bad-key-SECRET0001';
    await p.click('.ks [data-v=openai]');
    await p.fill('#kin', badSecret);
    assert.match(await p.locator('#kmsg').textContent(), /OpenAI key/);
    await p.click('.ks [data-v=anthropic]');
    assert.match(await p.locator('#kmsg').textContent(), /looks like an OpenAI key/);
    await p.click('#kgo');
    await p.waitForSelector('#kmsg.bad');
    assert.match(await p.locator('#kmsg').textContent(), /does not accept/);
    assert.equal(await val(p, '#kin'), '', 'field must be cleared after failed answer');
    assert(!(await p.locator('#kmsg').textContent()).includes(badSecret), 'error text must never contain key');

    // Valid key: sent once to PUT /api/ai/key, dialog closes, Proofread runs automatically, key nowhere in browser
    const goodSecret = 'sk-proj-VALIDTESTKEY7c1e';
    await p.click('.ks [data-v=openai]');
    await p.fill('#kin', goodSecret);
    await p.click('#kgo');
    await p.waitForSelector('#pfn', { timeout: 6000 });
    assert.equal(await p.locator('.ks').count(), 0);
    assert.notEqual(await val(p), v);
    assert.equal(await p.evaluate(() => S.sel), id(2).slice(8));

    const keyReqs = sent.filter((r) => r.body.includes(goodSecret));
    assert.equal(keyReqs.length, 1, 'key must be sent exactly once');
    assert(keyReqs[0].url.endsWith('/api/ai/key') && keyReqs[0].method === 'PUT');

    const leaked = await p.evaluate((secrets) => {
      const dump = JSON.stringify([
        { ...localStorage },
        { ...sessionStorage },
        location.href,
        document.documentElement.innerHTML,
      ]);
      return secrets.filter((s) => dump.includes(s));
    }, [badSecret, goodSecret]);
    assert.deepEqual(leaked, [], 'secret leaked in browser state: ' + leaked);

    // Guide key section: shows hint only, Replace keeps old key on failure, Remove asks in place
    await p.evaluate(() => show('guide'));
    await w(p, 300);
    assert.match(await p.locator('#ksaved').textContent(), /OpenAI key ending in 7c1e/);
    await p.click('[data-a=kswap]');
    assert.match(await p.locator('#kguide').textContent(), /stays until/);
    await p.fill('#kin', 'sk-proj-no-credit-9999');
    await p.click('#kgo');
    await p.waitForSelector('#kmsg.bad');
    assert.match(await p.locator('#kmsg').textContent(), /no credit/);
    assert.equal(await val(p, '#kin'), '', 'field cleared after 402 no_credit');
    assert.equal((await h.state()).ai.hint, '7c1e', 'old key must stay stored when replacement fails');
    await p.click('[data-a=kkeep]');
    await p.click('[data-a=kdrop]');
    assert.match(await p.locator('#kconf').textContent(), /Remove this key?/);
    await p.click('[data-a=kdropgo]');
    await p.waitForSelector('#kguide #kin');
    assert.equal((await h.state()).ai, null);
    return p;
  },

  async leave() {
    const p = await open({ key: 0 });
    await w(p, 300);
    await to(p, 'Jonas');
    await p.click('#pf [data-a=pfrun]');
    await p.keyboard.press('Escape');
    assert.equal(await p.locator('.ks').count(), 0);
    assert(await p.locator('#copy').isVisible());
    await p.click('#pf [data-a=pfrun]');
    await to(p, 'Mira');
    assert.equal(await p.locator('.ks').count(), 0);
    assert.equal(
      await p.evaluate(() => document.querySelector('.talk .sheet').matches('.asking') || [...document.querySelectorAll('.talk .sheet>*')].some((e) => e.inert && e.id !== 'ffb')),
      false,
    );
    return p;
  },

  async errors() {
    for (const [status, code, re] of [
      [422, 'bad_key', /does not accept your key/],
      [402, 'no_credit', /no credit left/],
      [429, 'rate_limited', /Too many requests/],
      [503, 'unreachable', /cannot be reached/],
      [502, 'provider', /No useful answer/],
    ]) {
      const p = await open({ key: 1, allowConsoleError: true });
      await h.ai({ delayMs: 20, status, error: code });
      await w(p, 300);
      await to(p, 'Jonas');
      const v = await val(p);
      await p.click('#pf [data-a=pfrun]');
      await w(p, 400);
      const s = await p.evaluate(() => (document.querySelector('.ks') || document.querySelector('#slot')).textContent);
      assert(re.test(s), code + ': ' + s);
      assert.equal(await val(p), v);
      assert((await h.state()).ai, 'stored key must remain stored on ' + code);
      await p.context().close();
    }
  },

  async place() {
    for (const [W, H, q] of [[1440, 736], [1920, 1080], [390, 844, 1]]) {
      const p = await open({ key: 1, w: W, h: H, touch: !!q });
      await w(p, 300);
      const look = async (l, n) => {
        for (let i = 0; i < n; i++) {
          for (const k of q ? [true] : [false, true]) {
            const r = await p.evaluate(([i, k]) => {
              Proof.hide();
              document.activeElement?.blur?.();
              const m = document.querySelectorAll('#mir .fx')[i], f = document.querySelector('#reply,#post');
              f.scrollTop = Math.max(0, m.offsetTop - 60);
              if (k) m.focus({ preventScroll: true });
              return new Promise((res) => setTimeout(() => {
                const b = m.getBoundingClientRect();
                const point = () => k || document.querySelector('#reply,#post').dispatchEvent(new PointerEvent('pointermove', { bubbles: true, pointerType: 'mouse', clientX: b.left + b.width / 2, clientY: b.top + b.height / 2 }));
                point();
                const from = performance.now(), ready = (then) => { const c = document.querySelector('#fix'); if (c && !c.hidden && m.matches('.at') && c.getAnimations().every((a) => a.playState === 'finished') || performance.now() - from > 4000) then(); else setTimeout(() => { if (c?.hidden) point(); /* a late scroll event may have closed it */ ready(then); }, 90); };
                ready(() => {
                  const c = document.querySelector('#fix'), x = c.getBoundingClientRect(), v = f.getBoundingClientRect();
                  const hit = [...document.querySelectorAll('#mir .fx')]
                    .flatMap((e) => [...e.getClientRects()].map((r) => [e.textContent, r]))
                    .filter(([, r]) => r.bottom > v.top + 2 && r.top < v.bottom - 2 && r.left < x.right && r.right > x.left && r.top < x.bottom && r.bottom > x.top)
                    .map((x) => x[0]);
                  res({ on: !c.hidden, hit, w: Math.round(x.width), h: Math.round(x.height), out: x.left < 0 || x.right > innerWidth || x.top < 0 || x.bottom > innerHeight });
                });
              }, 60));
            }, [i, k]);
            assert(r.on && !r.out && !r.hit.length && r.w <= 300, W + ' ' + l + ' ' + i + ' ' + k + ' ' + JSON.stringify(r));
          }
        }
      };
      for (const [n, c] of [['Jonas', 5], ['Priya', 3], ['Build', 4]]) {
        await to(p, n);
        await run(p);
        await w(p, 300);
        await look(n, c);
      }
      await p.evaluate(() => { show('drafts'); pick('p1'); });
      await w(p, 400);
      await run(p);
      await w(p, 300);
      await look('p1', 9);
      await p.context().close();
    }
  },

  async again() {
    const p = await open({ key: 1 });
    await w(p, 300);
    await to(p, 'Jonas');
    await run(p);
    const box = (s) => p.locator(s).evaluate((e) => [e.getBoundingClientRect().left, e.getBoundingClientRect().right].map(Math.round));
    const a = await box('[data-a=pfall]');
    assert.equal(await p.locator('#pfa').isVisible(), false);
    await p.locator('#reply').click();
    await p.keyboard.press('Control+End');
    await p.keyboard.type(' More.');
    await w(p, 300);
    assert.deepEqual(await box('[data-a=pfall]'), a, 'Undo all stays');
    assert.equal(await p.locator('#pf [data-a=pfrun]').count(), 0);
    const b = await box('#pfa');
    assert(b[0] > a[1] + 40, 'the new check stands apart');
    await p.evaluate(() => { window.__n = 0; const f = AI.proof; AI.proof = (...a) => { window.__n++; return f(...a); }; });
    await p.locator('[data-a=pfall]').dblclick();
    await w(p, 250);
    assert(/Fixes undone/.test(await p.locator('#pf').textContent()));
    assert.equal(await p.evaluate(() => window.__n), 0);
    return p;
  },

  async learn() {
    const p = await open({ key: 1 });
    await w(p, 300);
    await to(p, 'Jonas');
    await run(p);
    await to(p, 'Priya');
    await run(p);
    await p.locator('#reply').click();
    await p.keyboard.press('Control+End');
    await p.keyboard.type(' Mine.');
    await w(p, 900);
    await p.evaluate(() => show('guide'));
    await w(p, 300);
    const t = await p.locator('.heard').innerText();
    assert(!/Jonas/.test(t), 'only Proofread changed it');
    assert(/Priya/.test(t));
    assert.equal((await p.locator('.heard li', { hasText: 'Priya' }).locator('ins').allTextContents()).join().trim().includes('half-finished'), false);
    return p;
  },

  async now() {
    for (const k of ['p', 'c']) {
      const p = await open({ key: 1 });
      await p.keyboard.press(k);
      await w(p, 500);
      assert(k === 'p' ? /Proofreading|Nothing|fix/.test(await p.locator('#pf').textContent()) : await p.locator('#copy.did').count(), k + ' right after opening');
      await p.context().close();
    }
    const p = await open({ key: 1 });
    await w(p, 300);
    await p.keyboard.press('j');
    await p.keyboard.press('c');
    await w(p, 300);
    assert.equal(await p.locator('#copy.did').count(), 1);
    return p;
  },

  async copied() {
    const p = await open({ key: 1 });
    await w(p, 300);
    await p.evaluate(() => { show('drafts'); pick('p2'); });
    await p.locator('#post').blur();
    await w(p, 300);
    const wd = () => p.locator('#dcopy').evaluate((e) => e.offsetWidth);
    const a = await wd();
    const [q] = await Promise.all([p.context().waitForEvent('page'), p.keyboard.press('c')]);
    await q.close();
    await w(p, 400);
    assert.equal(await p.locator('#dcopy.did').count(), 1);
    assert.equal(await p.locator('#dcopy .lab>span').nth(1).evaluate((e) => getComputedStyle(e).visibility), 'visible');
    assert.equal(await wd(), a, 'the button keeps its width');
    assert.equal(await p.locator('#pfs').textContent(), 'Copied');
    assert.equal(await clip(p), await val(p, '#post'));
    await p.locator('#post').click();
    await p.keyboard.type('c');
    assert.equal(await p.locator('#dcopy.did').count(), 0);
    return p;
  },

  async names() {
    const p = await open({ key: 0 });
    assert.deepEqual(
      await p.evaluate(() => ['claude-sonnet-5-6', 'anthropic/claude-sonnet-5-6', 'claude-3-5-haiku-20241022', 'claude-opus-4-20250514', 'gpt-5.4-mini', 'gpt-5.4', 'gpt-4o', 'o4-mini', 'openrouter/auto'].map((x) => AI.label(x, [x]))),
      ['Claude Sonnet 5.6', 'Claude Sonnet 5.6', 'Claude Haiku 3.5', 'Claude Opus 4', 'GPT-5.4 mini', 'GPT-5.4', 'GPT-4o', 'o4-mini', 'openrouter/auto'],
    );
    assert.deepEqual(
      await p.evaluate(() => ['claude-opus-4-20250514', 'claude-opus-4-20250601'].map((x, i, a) => AI.label(x, a))),
      ['claude-opus-4-20250514', 'claude-opus-4-20250601'],
    );
    return p;
  },

  async drafts() {
    const p = await open({ key: 1 });
    await w(p, 300);
    await p.evaluate(() => show('drafts'));
    await w(p, 300);
    await p.evaluate(() => pick('p1'));
    await w(p, 400);
    await run(p);
    assert.equal((await marks(p)).length, 9);
    assert(await lies(p));
    await p.locator('#post').evaluate((e) => (e.scrollTop = 9999));
    await w(p, 60);
    assert.equal(await p.evaluate(() => document.querySelector('#mir').scrollTop), await p.evaluate(() => document.querySelector('#post').scrollTop));
    await p.evaluate(() => pick('p2'));
    await w(p, 300);
    await run(p);
    assert.deepEqual(await marks(p), ['weird']);
    assert(/^shipped .*🎉 it reads.*@tomaszlind.*https:\/\/example\.com\/log-reader$/.test(await val(p, '#post')));
    await p.evaluate(() => pick('p3'));
    await w(p, 300);
    await run(p);
    assert.deepEqual(await marks(p), ['Mal', 'Ergebnis', 'Seitdem']);
    await p.keyboard.press('Control+z');
    await w(p, 200);
    assert(/Ergebniss/.test(await val(p, '#post')));
    await p.evaluate(() => pick('p4'));
    await w(p, 300);
    await run(p);
    assert(/Nothing/.test(await p.locator('#pf').textContent()));

    await p.evaluate(() => pick(''));
    await w(p, 200);
    const y = () => p.evaluate(() => Math.round(document.querySelector('.write .gel').getBoundingClientRect().top));
    const s = new Set();
    for (let i = 0; i < 24; i++) {
      await p.keyboard.type('One more line of the post.\n');
      await w(p, 5);
      if (i % 4 === 3) {
        await w(p, 300);
        s.add(await y());
      }
    }
    assert(s.size <= 2, 'the buttons moved ' + [...s]);
    return p;
  },

  async still() {
    for (const [W, H] of [
      [1440, 736],
      [1920, 1080],
    ]) {
      const p = await open({ w: W, h: H, key: 1 });
      await w(p, 300);
      const at = () =>
        p.evaluate(
          () =>
            [...document.querySelectorAll('#copy,#done,[data-a=skip]')].map((e) => {
              const b = e.getBoundingClientRect();
              return [b.left, b.top, b.width].map((x) => Math.round(x * 2) / 2);
            }) + '',
        );
      await to(p, 'Jonas');
      const a = await at();
      await p.click('#pf [data-a=pfrun]');
      for (let i = 0; i < 6; i++) {
        await w(p, 150);
        assert.equal(await at(), a);
      }
      await p.click('[data-a=pfall]');
      await w(p, 150);
      assert.equal(await at(), a);
      await p.locator('#reply').click();
      await p.keyboard.type('x');
      await w(p, 300);
      assert.equal(await at(), a);
      await p.click('#ask');
      await w(p, 100);
      assert.equal(await at(), a);
      assert(await p.locator('#ffb .chips').isVisible());
      await p.context().close();
    }
  },

  async rtl() {
    const p = await open({ key: 1 });
    await w(p, 300);
    await p.evaluate((i) => go(i, 1), id(5).slice(8));
    await w(p, 300);
    await run(p);
    assert.deepEqual(await marks(p), ['أنا', 'أفعل']);
    assert(await lies(p));
    assert.equal(await p.evaluate(() => getComputedStyle(document.querySelector('#mir>div')).direction), 'rtl');
    return p;
  },

  // Robust real-model outputs: fenced JSON with prose + stray braces, wrong line counts, altered links/handles/names/emoji refused
  async robust() {
    const p = await open({ key: 1, allowConsoleError: true });
    await w(p, 300);
    await to(p, 'Jonas');
    const orig = await val(p);

    // 1. Wrong line count -> refused, text unchanged
    await h.ai({ mode: 'fixed', fixedText: JSON.stringify({ lines: ['Too', 'many', 'lines'], notes: [] }), status: 200 });
    await p.click('#pf [data-a=pfrun]');
    await w(p, 350);
    assert.equal(await val(p), orig);
    assert.match(await p.locator('#slot').textContent(), /No useful answer/);

    // 2. JSON wrapped in markdown fences and prose with stray braces, PLUS attempted corruption of author name, link, handle, emoji
    const tricky = 'Hi Jonas @jonasferreira see https://example.com/a 🎉 teh test.';
    await p.locator('#reply').fill(tricky);
    await w(p, 850);
    const wrapped =
      'Here is {the} corrected JSON:\n```json\n' +
      JSON.stringify({
        lines: ['Hi John @other see https://evil.test/b 🚀 the test.'],
        notes: [
          { was: 'Jonas', now: 'John', kind: 'word_choice', why: 'Name' },
          { was: 'teh', now: 'the', kind: 'Spelling', why: 'Typo' },
        ],
      }) +
      '\n```\nDone!';
    await h.ai({ mode: 'fixed', fixedText: wrapped, status: 200 });
    await run(p);
    const out = await val(p);
    assert(out.includes('Jonas'), 'author name must be preserved: ' + out);
    assert(out.includes('@jonasferreira'), 'handle must be preserved: ' + out);
    assert(out.includes('https://example.com/a'), 'link must be preserved: ' + out);
    assert(out.includes('🎉'), 'emoji must be preserved: ' + out);
    assert(out.includes('the test.'), 'valid spelling fix must still apply: ' + out);
    assert.deepEqual(await marks(p), ['the']);
    return p;
  },

  // Shared contract proof_base tests: agent conflict, own typing before Proofread, undo while typing pending, two tabs, replay after reload, clock backwards
  async contract_proof_base() {
    // A. Own typing just before pressing Proofread -> flushed first, no false 409
    const p = await open({ key: 1, delayMs: 60, allowConsoleError: true });
    await w(p, 300);
    await to(p, 'Elena');
    const baseText = await val(p);
    const editedWithTypo = baseText + ' This is teh end.';
    await h.ai({
      mode: 'map',
      status: 200,
      delayMs: 60,
      answers: {
        ...answers,
        [editedWithTypo]: {
          text: baseText + ' This is the end.',
          notes: [{ was: 'teh', now: 'the', kind: 'spelling', why: 'Typo' }],
        },
      },
    });
    await p.locator('#reply').click();
    await p.keyboard.press('Control+End');
    await p.keyboard.type(' This is teh end.');
    // Immediately press Proofread BEFORE 700ms debounce timer fires!
    await p.click('#pf [data-a=pfrun]');
    await p.waitForSelector('#pfn', { timeout: 6000 });
    await w(p, 250);
    assert.equal((await D(id(1, 'linkedin'))).reply, baseText + ' This is the end.');

    // B. Undo one fix while typing is pending -> typing flushed first, then back() sends fresh proof.at + proof_base (no 409!)
    const prevAt = (await D(id(1, 'linkedin'))).proof.at;
    await p.locator('#reply').click();
    await p.keyboard.press('Control+End');
    await p.keyboard.type(' More.');
    // Immediately open the mark and click Undo BEFORE 700ms debounce fires!
    await p.click('#pfn');
    await p.waitForSelector('#fix:not([hidden])', { timeout: 3000 });
    await p.click('[data-a=pfback]');
    await w(p, 350);
    const afterBack = await D(id(1, 'linkedin'));
    assert.equal(afterBack.reply, baseText + ' This is teh end. More.');
    assert.deepEqual(afterBack.proof.fixes, []);
    assert(afterBack.proof.at > prevAt, 'Undo one fix must advance proof.at');

    // B2. Fix again -> then Undo all -> sends { fixes: [], kept, at: newAt } (never null) and advances proof.at
    const prevAt2 = afterBack.proof.at;
    await p.click('[data-a=pfagain]');
    await w(p, 300);
    const afterAgain = await D(id(1, 'linkedin'));
    assert.equal(afterAgain.reply, baseText + ' This is the end. More.');
    assert(afterAgain.proof.at > prevAt2, 'Fix again must advance proof.at');
    await p.click('[data-a=pfall]');
    await w(p, 300);
    const afterUndo = await D(id(1, 'linkedin'));
    assert.equal(afterUndo.reply, baseText + ' This is teh end. More.');
    assert(afterUndo.proof && Array.isArray(afterUndo.proof.fixes) && afterUndo.proof.fixes.length === 0, 'Undo all keeps proof object with empty fixes');
    assert(afterUndo.proof.at > afterAgain.proof.at, 'Undo all must advance proof.at');

    // C. Clock going backwards -> Put back (pfredo) still sends strictly greater proof.at + proof_base!
    const tBeforeClock = (await D(id(1, 'linkedin'))).proof.at;
    await p.evaluate(() => {
      const origNow = Date.now;
      window.__origNow = origNow;
      Date.now = () => origNow() - 60_000; // clock jumped 1 minute backwards!
    });
    await p.click('[data-a=pfredo]');
    await p.waitForSelector('#pfn', { timeout: 6000 });
    await w(p, 250);
    const tAfterBackClock = (await D(id(1, 'linkedin'))).proof.at;
    assert(tAfterBackClock > tBeforeClock, `proof.at must be strictly later on Put back even when clock goes backwards: ${tAfterBackClock} <= ${tBeforeClock}`);
    await p.evaluate(() => { Date.now = window.__origNow; });

    // D. Agent changes text between base and proofread save -> 409 proof_conflict, page loads stored doc and informs user
    await to(p, 'Jonas');
    await h.ai({ mode: 'map', status: 200, delayMs: 250, answers });
    // Intercept proofread PATCH to mutate server doc right before PATCH hits server
    let injected = false;
    await p.route('**/api/docs/targets/*', async (route) => {
      const req = route.request();
      if (req.method() === 'PATCH' && !injected && (req.postData() || '').includes('proof_base')) {
        injected = true;
        await h.mutate({ path: id(2), op: 'patch', body: { draft: 'Brand new agent draft arrived mid-proofread.', reply: null } });
      }
      await route.continue();
    });
    const revBefore = (await h.state()).rev;
    await p.click('#pf [data-a=pfrun]');
    await w(p, 900);
    await p.unroute('**/api/docs/targets/*');
    assert.equal((await D(id(2))).draft, 'Brand new agent draft arrived mid-proofread.');
    assert.equal((await D(id(2))).reply, null, 'conflicted proofread must not overwrite agent draft');
    assert.equal((await h.state()).rev, revBefore + 1, '409 proof_conflict must not bump rev');
    assert.equal(await val(p), 'Brand new agent draft arrived mid-proofread.', 'page must reload stored doc on 409');
    assert.match(await p.locator('#slot').textContent(), /changed.*Proofread again/i);

    // E. Two tabs: Tab 1 proofreads, Tab 2 sees updated text + marks live via SSE
    const p2 = await h.open({ wait: '.talk' });
    await w(p2, 400);
    await to(p, 'Priya');
    await to(p2, 'Priya');
    await h.ai({ mode: 'map', status: 200, delayMs: 40, answers });
    await run(p);
    await w(p2, 600);
    assert.equal(await val(p2), await val(p), 'Tab 2 must receive proofread text');
    assert.deepEqual(await marks(p2), ['half-finished', 'job,', 'heartbeat?'], 'Tab 2 must show proofread marks');
    await p2.context().close();

    // F. Replay after reload (keepalive landed on server, disk still had w:+b:) -> 200 idempotent, no 409 or extra rev bump!
    const priyaDoc = await D(id(3));
    const revSnap = (await h.state()).rev;
    // Simulate a leftover localStorage w: + b: entry from a keepalive save that already succeeded on the server
    await p.evaluate(([pathKey, doc]) => {
      const sc = window.engager._userScope();
      const pr = 'engager:' + (sc ? sc + ':' : '');
      localStorage.setItem(pr + 'w:' + pathKey, JSON.stringify({ reply: doc.reply, proof: doc.proof }));
      localStorage.setItem(pr + 'b:' + pathKey, 'older base before keepalive');
    }, [id(3), priyaDoc]);
    await p.reload();
    await p.waitForSelector('.talk', { timeout: 10000 });
    await w(p, 600);
    assert.equal((await h.state()).rev, revSnap, 'idempotent replay after reload must not bump rev');
    assert.equal(await p.evaluate(() => Object.keys(localStorage).filter((k) => k.includes(':w:') || k.includes(':b:')).length), 0);

    // Also test server-level idempotent replay directly over HTTP PATCH
    const replayResp = await p.evaluate(async ([pathKey, doc]) => {
      const r = await fetch('/api/docs/' + pathKey, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ reply: doc.reply, proof: doc.proof, proof_base: 'older base before keepalive' }),
      });
      return { status: r.status, body: await r.json() };
    }, [id(3), priyaDoc]);
    assert.equal(replayResp.status, 200, 'replayed identical text+proof must answer 200, not 409');
    assert.equal(replayResp.body.rev, revSnap, 'replayed request must not bump rev');

    // G. Offline flush blocks Proofread start and keeps user text
    await to(p, 'Mira');
    await p.locator('#reply').click();
    await p.keyboard.press('Control+End');
    await p.keyboard.type(' Offline typed.');
    await h.offline(true);
    await p.click('#pf [data-a=pfrun]');
    await w(p, 400);
    assert.equal(await p.locator('#pf .now').count(), 0, 'Proofread must not start when flush fails offline');
    assert((await val(p)).endsWith(' Offline typed.'), 'offline text must stay in editor');
    await p.locator('#fault.on').waitFor({ state: 'visible', timeout: 5000 }); // offline state must be shown
    await h.offline(false);

    return p;
  },
};

try {
  for (const [n, f] of Object.entries(T)) {
    if (only && n !== only) continue;
    const p = await f();
    await p?.context().close();
    console.log('proof ' + n + ' ok');
  }
  assert.equal(h.errors.length, 0, 'unexpected errors: ' + h.errors.join('; '));
  console.log('proof all ok');
} finally {
  await h.end();
}
