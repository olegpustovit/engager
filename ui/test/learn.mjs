// What an agent can learn from posts: whose words a draft holds, the AI's version, what is different,
// why it was changed or thrown away, and that a person who ignores all of it loses nothing.
import assert from 'assert';
import fs from 'fs';
import path from 'path';
import { createHarness, loadFixture, REPO_DIR, w } from './lib.mjs';

const { ops: base, DAY } = loadFixture();
const drafts = JSON.parse(fs.readFileSync(path.join(REPO_DIR, 'prototype/test/drafts.json'), 'utf8').replaceAll('$DAY', DAY));
const body = (id) => drafts.find((d) => d.path === 'drafts/' + id).body;
const ops = [...base.filter((o) => !o.path.startsWith('drafts/')), ...drafts];
const AI = { provider: 'anthropic', model: 'claude-sonnet-5-6', hint: 'test' };
const h = await createHarness();
const doc = async (id) => (await h.state()).docs['drafts/' + id];
const until = async (f, what) => {
  for (let i = 0; i < 100; i++) {
    const v = await f().catch(() => null);
    if (v) return v;
    await w(p, 50);
  }
  assert.fail('waited for: ' + what);
};
let p;
const start = async (o = {}) => {
  await p?.close();
  await h.reset({ useSeed: false, ops: o.ops || ops, ai: AI });
  p = await h.open({ wait: '#dl', hash: '#drafts', calm: true, ...o });
  await w(p, 250);
};
const pick = async (id) => {
  await p.evaluate((i) => pick(i), id);
  await w(p, 80);
};
const write = (s) =>
  p.evaluate((s) => {
    const e = document.querySelector('#post');
    e.focus();
    e.setSelectionRange(e.value.length, e.value.length);
    document.execCommand('insertText', false, s);
  }, s);
const seen = (q) => p.locator(q).isVisible();
const text = (q) => p.locator(q).innerText();
const step = (s) => console.log('ok  ' + s);

try {
  // whose words
  const old = structuredClone(body('n1'));
  delete old.ai;
  await start({ ops: [...ops, { path: 'drafts/old', body: old }] });
  await pick('n1');
  assert.equal((await text('#dver')).trim(), 'Written by Claude');
  assert(!(await seen('#dcmp')) && !(await seen('#dwhy')), 'nothing to compare and nothing asked before a change');
  await pick('n5');
  assert.equal(await text('#dver'), '', 'a post the person wrote says nothing about an AI');
  await pick('old');
  await write(' Ours was the Monday one.');
  assert(await seen('#dver [data-v=ai]'), 'the versions appear with the first change');
  assert(!(await p.locator('#dfb.on').count()), 'the reasons never open by themselves');
  const o = await until(async () => (await doc('old')).ai && doc('old'), 'the AI words of an older draft are kept');
  assert.equal(o.ai.text, old.text);
  assert.equal(o.ai.by, old.by);
  assert.equal(o.learned, false);
  assert.equal(o.text, old.text + ' Ours was the Monday one.');
  await p.keyboard.press('Control+z');
  await until(async () => (await text('#dver')).trim() === 'Written by Claude', 'taking the change back makes the words the AI’s again');
  step('whose words');

  // looking changes nothing; copying copies the post
  await pick('n2');
  const mine = body('n2').text, ai = body('n2').ai.text;
  await p.click('#dver [data-v=ai]');
  assert.equal(await p.locator('#dcv').textContent(), ai);
  assert(!(await seen('#post')) && (await seen('#duse')));
  assert((await text('#dcopy')).includes('Copy yours'));
  await p.keyboard.press('c');
  await until(async () => (await p.evaluate(() => navigator.clipboard.readText())).includes('We spent 61 hours'), 'C copies the person’s own post');
  await p.keyboard.press('Escape');
  assert(await seen('#post'), 'Escape goes back to the post');
  assert.equal((await doc('n2')).text, mine);
  step('looking changes nothing');

  // back to the AI's words, and back again
  await p.click('#dver [data-v=ai]');
  await p.click('#duse');
  await until(async () => (await doc('n2')).text === ai, 'the AI words are the post');
  assert.deepEqual((await doc('n2')).mine, [mine]);
  assert.equal(await p.locator('#dver [aria-pressed=true]').getAttribute('data-v'), 'ai');
  await p.click('#toast [data-a=undo]');
  await until(async () => (await doc('n2')).text === mine, 'Undo');
  await p.click('#dver [data-v=ai]');
  await p.click('#duse');
  await until(async () => (await doc('n2')).text === ai, 'again');
  await p.click('#dver [data-v=mine]');
  assert.equal(await p.locator('#dcv').textContent(), mine);
  await p.click('#duse');
  await until(async () => (await doc('n2')).text === mine, 'the own version comes back without Undo');
  step('back to the AI’s words and back');

  // the comparison
  await p.click('#dver [data-v=ai]');
  assert(await seen('#dcmp'), 'the comparison is one press away from both versions');
  await p.click('#dcmp');
  const rows = await p.evaluate(() => [...document.querySelectorAll('#dcv .pr')].map((e) => [e.className.split(' ')[1], e.querySelector('.was').innerText, e.querySelector('.now').innerText]));
  assert.equal(rows[0][0], 'both', 'the old first line faces the new one');
  assert(rows[0][1].startsWith('In today') && rows[0][2].startsWith('We spent 61'));
  assert(rows.some((r) => r[0] === 'cut' && r[1].includes('Two people told us')), 'a removed line is there');
  assert(rows.some((r) => r[0] === 'same'), 'lines that are the same are there');
  assert.deepEqual(await p.evaluate(() => pairs('a one\nb two', 'a one\nb two').map((x) => x[0].t === x[1].t)), [true, true]);
  const all = await p.evaluate(() => [...document.querySelectorAll('#dcv .now')].map((e) => { const c = e.cloneNode(true); c.querySelectorAll('del').forEach((x) => x.remove()); return c.textContent }).filter(Boolean).join('|'));
  assert(rows.some((r) => r[0] === 'near'), 'a small change stays inside one paragraph');
  assert.equal(all, mine.split('\n').filter((l) => l.trim()).join('|'), 'every word of the post is in the comparison');
  const now = p.locator('#dcv .now[data-at]').nth(1);
  const at = Number(await now.getAttribute('data-at'));
  await now.click({ position: { x: 3, y: 12 } });
  const caret = await p.evaluate(() => [document.activeElement.id, document.activeElement.selectionStart]);
  assert.equal(caret[0], 'post');
  assert(Math.abs(caret[1] - at) <= 1, 'writing goes on where the paragraph was pressed: ' + caret + ' ' + at);
  step('the comparison');

  // why
  await p.click('#dwhy');
  assert.equal(await p.evaluate(() => document.activeElement.dataset.v), 'Sounds like AI');
  await p.click('#dfb [data-v="Weak first line"]');
  await p.click('#dfb [data-a=dsay]');
  await p.keyboard.type('I never open with the world.');
  const f = await until(async () => (await doc('n2')).fb?.note === 'I never open with the world.' && doc('n2'), 'the note');
  assert.deepEqual(f.fb, { post: ['Weak first line'], note: 'I never open with the world.' });
  assert.equal(f.learned, false);
  assert.equal(f.note, body('n2').note, 'the note of the agent is another field');
  await until(async () => (await text('#dfbq')).includes('for the next posts'), 'the receipt');
  await p.keyboard.press('Enter');
  assert(!(await seen('#note')) && (await text('#dfbq')).includes('Saved with your words'), 'Enter is done, and the line says so');
  await p.focus('#dfb .chips button');
  await p.keyboard.press('Escape');
  assert.equal(await p.evaluate(() => document.activeElement.id), 'dwhy');
  assert((await text('#dwhy')).includes('Weak first line +1'));
  step('why');

  // posting never waits, and asks once
  await p.click('#dposted');
  await until(async () => (await doc('n2')).status === 'posted', 'posted at once');
  assert(!(await p.locator('#slot.on .chips').count()), 'reasons that were given are not asked for again');
  await start();
  await pick('n4');
  await p.click('#dposted');
  await w(p, 300);
  assert(!(await p.locator('#slot.on .chips').count()), 'words the AI wrote and nobody changed raise no question');
  await start();
  await pick('n2');
  await p.click('#dposted');
  await until(async () => (await doc('n2')).status === 'posted', 'posted at once');
  await p.waitForSelector('#slot.on .chips', { state: 'visible', timeout: 2000 });
  assert(await seen('#slot [data-a=undo]'));
  await p.keyboard.press('3');
  await until(async () => (await doc('n2')).fb?.post?.[0] === 'Too long', 'number keys choose a reason');
  await pick('n4');
  assert(!(await p.locator('#slot.on').count()), 'opening another post ends the question');
  step('posting');

  // throwing away
  await p.click('[data-a=ddel]');
  const gone = await until(async () => (await doc('n4')).dropped && doc('n4'), 'kept for learning');
  assert.equal(gone.status, 'draft');
  assert(!(await p.locator('#dl [data-v=n4]').count()), 'but not on the page');
  await p.click('#slot [data-v="Said it before"]');
  assert.equal(await text('#slot em'), 'Saved');
  await p.click('#slot [data-a=dother]');
  await p.keyboard.type('In the spring.');
  await p.keyboard.press('Enter');
  await until(async () => (await doc('n4')).fb?.note === 'In the spring.', 'the note after deleting');
  assert.deepEqual((await doc('n4')).fb.post, ['Said it before']);
  await p.reload();
  await p.waitForSelector('#dl');
  await w(p, 300);
  assert(!(await p.locator('#dl [data-v=n4]').count()), 'still gone after a reload');
  await p.click('[data-v=guide]');
  await p.waitForSelector('.heard');
  const heard = await text('.heard');
  assert(heard.includes('Said it before') && heard.includes('In the spring.') && heard.includes('Too long'), heard);
  await p.click('.heard li:has-text("Said it before") button');
  await until(async () => (await doc('n4')).dropped === null, 'Bring back');
  assert(!(await doc('n4')).fb.post.includes('Said it before'), 'a post that is back has no reason for deleting it');
  await p.waitForSelector('.write');
  assert((await p.inputValue('#post')).startsWith('A small team'));
  await p.click('[data-a=ddel]');
  await until(async () => (await doc('n4')).dropped, 'deleted again');
  await p.click('#slot [data-v="Weak idea"]');
  await until(async () => (await doc('n4')).fb.post.includes('Weak idea'), 'a reason for it');
  await p.click('#slot [data-a=undo]');
  await until(async () => (await doc('n4')).dropped === null, 'Undo');
  assert(!(await doc('n4')).fb.post.length, 'Undo takes the reason back too');
  await pick('n5');
  await p.click('[data-a=ddel]');
  await until(async () => !(await doc('n5')), 'a post of one’s own is really deleted');
  assert(!(await p.locator('#slot.on .chips').count()), 'and nobody asks why');
  step('throwing away');

  // files of a deleted post: kept while it can come back, let go when it cannot
  const file = { id: 'f1', type: 'application/pdf', name: 'Plan.pdf' };
  await start({ ops: [...ops, { path: 'drafts/m1', body: { ...body('n4'), text: 'One.', ai: { ...body('n4').ai, text: 'One.' }, media: [file] } }, { path: 'drafts/m2', body: { ...body('n4'), text: 'Two.', ai: { ...body('n4').ai, text: 'Two.' }, media: [{ ...file, id: 'f2' }] } }] });
  await p.evaluate(() => { const t = window.setTimeout.bind(window); window.setTimeout = (f, ms, ...a) => t(f, ms > 8000 ? 900 : ms, ...a) });
  await pick('m1');
  await p.click('[data-a=ddel]');
  await p.click('#slot [data-v="Weak idea"]');
  await until(async () => (await doc('m1')).fb?.post?.length, 'the reason');
  assert.equal((await doc('m1')).media.length, 1);
  await pick('m2');
  await p.click('[data-a=ddel]');
  await p.mouse.move(5, 5);
  assert.equal((await until(async () => (await doc('m2')).dropped && doc('m2'), 'deleted')).media.length, 1, 'the file is there for Undo');
  await until(async () => !(await doc('m2')).media.length, 'without a reason nothing brings it back, so its file goes');
  assert.equal((await doc('m1')).media.length, 1, 'with a reason the Guide can bring it back with its file');
  step('files of a deleted post');

  // an agent changes its own words, and the person refuses
  const first = body('n3'), next = 'Ask your support team which button gets the most questions. Then hide it for a week.';
  await start();
  await pick('n3');
  await p.evaluate(() => document.activeElement.blur());
  await h.mutate({ path: 'drafts/n3', body: { ...first, text: next, ai: { text: next, by: 'Claude Code', at: first.created }, was: { text: first.text, kind: 'agent', by: 'Claude Code', at: first.created, ai: first.ai }, updated: new Date().toISOString() } });
  await p.waitForSelector('#marks:not([hidden])');
  assert.equal(await text('#dver'), '', 'one question at a time');
  await p.click('[data-a=dundo]');
  await until(async () => (await doc('n3')).text === first.text, 'Undo of the agent');
  assert.equal((await doc('n3')).ai.text, first.text);
  assert.equal((await text('#dver')).trim(), 'Written by Claude', 'its first words are still its own');
  step('an agent’s change refused');

  // Proofread corrects, it does not rewrite; and an AI change to somebody's own post keeps their words
  const typo = { ...body('n4'), text: 'A small team does not need a bigg plan.', ai: { text: 'A small team does not need a bigg plan.', by: 'Claude Code', at: body('n4').created } };
  await start({ ops: [...base.filter((x) => !x.path.startsWith('drafts/')), { path: 'drafts/t', body: typo }, { path: 'drafts/n5', body: body('n5') }] });
  await h.ai({ delayMs: 20, mode: 'map', status: 200, answers: { [typo.text]: { text: typo.text.replace('bigg', 'big'), notes: [{ was: 'bigg', now: 'big', kind: 'spelling', why: '' }] } } });
  await pick('t');
  await p.click('#pf [data-a=pfrun]');
  await p.waitForSelector('#pfn');
  await until(async () => (await doc('t')).text.includes('big plan'), 'the correction');
  assert.equal((await text('#dver')).trim(), 'Written by Claude', 'a corrected post is still the AI’s');
  await p.click('[data-a=dask]');
  await p.fill('.ask1 input', 'shorter');
  await h.ai({ delayMs: 20, mode: 'auto', status: 200 });
  await p.keyboard.press('Enter');
  await p.waitForSelector('#marks:not([hidden])');
  await p.click('[data-a=dundo]');
  await until(async () => (await doc('t')).text.includes('big plan') && !(await doc('t')).was, 'Undo of the change');
  assert.equal((await text('#dver')).trim(), 'Written by Claude', 'a correction is not taken for a rewrite after Undo');
  await write(' Ours has none.');
  assert(await seen('#dver [data-v=ai]'), 'a real change is a rewrite');
  await pick('n5');
  await h.ai({ delayMs: 20, mode: 'auto', status: 200 });
  await p.click('[data-a=dask]');
  await p.fill('.ask1 input', 'shorter');
  await p.keyboard.press('Enter');
  await p.waitForSelector('#marks:not([hidden])');
  const asked = await until(async () => (await doc('n5')).ai && doc('n5'), 'the changed post');
  assert.deepEqual(asked.mine, [body('n5').text]);
  await p.click('[data-a=dseen]');
  await p.click('#dver [data-v=mine]');
  assert.equal(await p.locator('#dcv').textContent(), body('n5').text, 'their own words are one press away');
  step('Proofread and Ask for a change');

  // sizes: nothing moves, nothing is cut, everything can be pressed
  const more = structuredClone(ops);
  Object.assign(more.find((o) => o.path === 'drafts/n2').body, { mine: ['An earlier try of mine.', 'The very first try.'], text: body('n2').text + ' More.'.repeat(190) });
  for (const [W, H] of [[1440, 734], [1280, 720], [1920, 1080], [1024, 768], [390, 844], [360, 700]]) {
    // three versions and the length at once are the widest case
    await start({ w: W, h: H, touch: W < 500, ops: more });
    await pick('n2');
    for (const s of ['resting', 'earlier', 'the next earlier one']) {
      if (s !== 'resting') await p.click('#dver [data-v=old]');
      const m = await p.evaluate(() => { const c = document.querySelector('.write .sheet').getBoundingClientRect(), v = [...document.querySelectorAll('.wtop button,#dsize')].filter((e) => e.checkVisibility() && e.offsetWidth).map((e) => [e.innerText, e.getBoundingClientRect()]); return v.filter(([, r]) => r.right > c.right - 8 || r.left < c.left).map((x) => x[0]) });
      assert.deepEqual(m, [], W + 'x' + H + ' three versions fit, ' + s);
    }
    await start({ w: W, h: H, touch: W < 500 });
    await pick('n2');
    await p.evaluate(() => document.activeElement.blur());
    const place = () => p.evaluate(() => { const r = document.querySelector('#dposted').getBoundingClientRect(); return [r.top, r.bottom].map(Math.round) });
    const y = await place();
    const left = () => p.evaluate(() => ['#dver .two', '#dcmp'].map((q) => Math.round(document.querySelector(q).getBoundingClientRect().left)));
    const x = await left();
    const clean = async (s) => {
      await w(p, 120);
      const m = await p.evaluate(() => {
        const c = document.querySelector('.write .sheet').getBoundingClientRect(), bad = [];
        for (const e of document.querySelectorAll('.wtop button,.wtop .two,#dfb.on button,.foot button')) {
          if (!e.checkVisibility({ visibilityProperty: true })) continue;
          const r = e.getBoundingClientRect();
          if (r.left < c.left - 1 || r.right > c.right + 1) bad.push('outside ' + (e.id || e.innerText));
        }
        const v = [...document.querySelectorAll('#dwho button')].filter((e) => e.checkVisibility()).map((e) => [e.innerText, e.getBoundingClientRect()]);
        for (const [n, r] of v) if (r.height < 43.5) bad.push('low ' + n + ' ' + r.height);
        for (let i = 1; i < v.length; i++) if (v[i][1].left < v[i - 1][1].right - 1) bad.push('overlap ' + v[i][0]);
        if (document.documentElement.scrollWidth > innerWidth) bad.push('page scrolls sideways');
        const f = face(), t = parseFloat(getComputedStyle(f).lineHeight);
        if (f.clientHeight < t * 3) bad.push('no room for the words ' + f.clientHeight);
        return bad;
      });
      assert.deepEqual(m, [], W + 'x' + H + ' ' + s);
    };
    await clean('resting');
    await p.click('#dver [data-v=ai]');
    await clean('the AI’s');
    assert.deepEqual(await place(), y, W + ' Mark posted stays where it is');
    assert.deepEqual(await left(), x, W + ' the versions stay under the finger');
    await p.click('#dver [data-v=mine]');
    await p.click('#dcmp');
    await clean('changes');
    assert.deepEqual(await place(), y, W + ' Mark posted stays at its height');
    assert.deepEqual(await left(), x, W + ' the versions stay under the finger in the comparison');
    await p.click('#dcmp');
    await p.click('#dwhy');
    await clean('why');
    assert.deepEqual(await place(), y, W + ' Mark posted stays below the reasons');
    await p.click('#dwhy');
    await p.click('#dposted');
    await w(p, 200);
    const q = await p.evaluate(() => { const e = innerWidth <= 860 ? document.querySelector('#toast') : document.querySelector('#slot'), r = e.getBoundingClientRect(); return [r.bottom <= innerHeight, r.left >= 0, r.right <= innerWidth, e.querySelectorAll('.chips button').length] });
    assert.deepEqual(q, [true, true, true, 6], W + 'x' + H + ' the question fits');
    // the longest reason with words of one's own
    await start({ w: W, h: H, touch: W < 500 });
    await pick('n2');
    await p.click('#dwhy');
    await p.click('#dfb [data-v="Weak first line"]');
    await p.click('#dfb [data-a=dsay]');
    await p.keyboard.type('Not mine.');
    await until(async () => (await text('#dfbq')).includes('Saved with your words'), 'the receipt');
    await clean('a reason given');
    const t = await p.evaluate(() => { const c = document.querySelector('.write .sheet').getBoundingClientRect(), e = document.querySelector('#dwhy'); return [document.querySelector('#dfbq').offsetHeight, Math.round(c.right - e.getBoundingClientRect().right), e.scrollWidth - e.clientWidth] });
    assert(t[0] <= 24 && t[1] >= 8 && t[2] <= 0, W + 'x' + H + ' the reason and its receipt fit: ' + t);
  }
  step('six sizes');
  assert.deepEqual(h.errors, []);
  console.log('learn all ok');
} finally {
  await h.end();
}
