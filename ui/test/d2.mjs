import assert from 'assert';
import { createHarness, w } from './lib.mjs';

const h = await createHarness();
const AI = { provider: 'anthropic', model: 'claude-sonnet-5-6', hint: 'test' };
const mk = (id, text, c) => ({
  path: 'drafts/' + id,
  body: {
    plat: 'linkedin',
    text,
    status: 'draft',
    media: [{ id: 'm-' + id, type: 'image/png', name: 'a.png' }],
    by: 'agent',
    note: '',
    created: c,
    updated: c,
  },
});
const ops = [
  mk('a1', 'It was a eror here.\n\nSecond.', '2026-12-24T10:00:00Z'),
  mk('a2', 'Other draft', '2026-12-24T09:00:00Z'),
];
const foc = (p) => p.evaluate(() => document.activeElement.dataset?.a || document.activeElement.id);

try {
  await h.reset({ ops, ai: AI });
  await h.ai({ delayMs: 800, mode: 'auto', status: 200 });
  let p = await h.open({ wait: '.write', hash: '#drafts' });
  await w(p, 500);

  // 1. Switch drafts while Proofread is in flight -> other draft stays editable; finishes in background for draft 1
  await p.click('#pf [data-a=pfrun]');
  await w(p, 100);
  await p.locator('#dl .r').nth(2).click();
  await w(p, 200);
  assert.equal(await p.locator('#post').evaluate((e) => e.readOnly), false);
  await w(p, 1000);
  assert(!(await p.locator('#pf').innerText()).includes('Proofreading'));
  console.log('d2 1 ok');

  // 2. Returning to draft 1 shows completed fix; Undo all + re-run focuses pfmarks; agent edit clears proof marks + Ctrl+C on #marks
  await p.locator('#dl .r').nth(1).click();
  await w(p, 300);
  assert.equal(await p.locator('#pfn').count(), 1);
  assert.match(await p.inputValue('#post'), /an error/);
  await p.click('[data-a=pfall]');
  await w(p, 200);
  await p.focus('[data-a=pfredo]');
  await p.keyboard.press('Enter');
  await w(p, 200);
  assert.equal(await foc(p), 'pfgo');

  const dA1 = (await h.state()).docs['drafts/a1'];
  await h.mutate({
    path: 'drafts/a1',
    op: 'set',
    body: {
      ...dA1,
      text: 'It was an error here.\n\nSecond.',
      proof: null,
      was: { text: 'It was a eror here.\n\nSecond.', kind: 'agent', by: 'claude-code', at: new Date().toISOString() },
    },
  });
  await w(p, 350);
  assert.equal(await p.locator('#mir .fx').count(), 0);

  await p.evaluate(() => {
    const r = document.createRange();
    r.selectNodeContents(document.querySelector('#marks'));
    getSelection().removeAllRanges();
    getSelection().addRange(r);
  });
  await p.keyboard.press('Control+C');
  await w(p, 150);
  const clipText = await p.evaluate(() => navigator.clipboard.readText());
  assert(clipText.includes('an error'), 'clipboard text mismatch: ' + clipText);

  await p.evaluate(() => getSelection().removeAllRanges());
  await p.focus('[data-a=dundo]');
  await p.keyboard.press('Enter');
  await w(p, 200);
  assert.equal(await foc(p), 'post');
  console.log('d2 6 ok');

  // 3. Agent updates draft while #post is focused -> holds marks until blur
  const a1 = (await h.state()).docs['drafts/a1'];
  await h.mutate({
    path: 'drafts/a1',
    op: 'set',
    body: {
      ...a1,
      text: 'It was fine here.\n\nSecond.',
      was: { text: a1.text, kind: 'agent', by: 'claude-code', at: new Date().toISOString() },
    },
  });
  await w(p, 350);
  assert.equal(await foc(p), 'post');
  assert.equal(await p.inputValue('#post'), 'It was fine here.\n\nSecond.');
  assert((await p.locator('#toast').innerText()).includes('Changed by Claude'));
  await p.locator('#post').blur();
  await w(p, 150);
  assert(await p.locator('#marks').isVisible());
  console.log('d2 2 ok');

  // 4. Rapid delete then undo race
  await p.click('[data-a=ddel]');
  await p.click('[data-a=undo]');
  await w(p, 50);
  const h1 = await p.locator('#dl .r[aria-current]').innerText();
  await w(p, 700);
  assert.equal(await p.locator('#dl .r[aria-current]').innerText(), h1);
  assert(!h1.includes('New'));
  assert((await h.state()).docs['drafts/a1'], 'drafts/a1 should survive rapid delete+undo');
  console.log('d2 5 ok');

  // 5. Delete and let toast expire -> pressing u does not bring it back
  await p.click('[data-a=ddel]');
  await p.mouse.move(5, 5); // a message under the pointer stays
  await w(p, 9600);
  await p.evaluate(() => document.activeElement.blur());
  await p.keyboard.press('u');
  await w(p, 300);
  assert((await h.state()).docs['drafts/a1'].dropped, 'drafts/a1 should stay deleted after toast expires');
  console.log('d2 3 ok');

  // 6. Narrow viewport post + Posts live update while .nolink input focused
  await h.reset({ ops, ai: AI });
  p = await h.open({ w: 360, h: 700, wait: '#dl', hash: '#drafts' });
  await w(p, 600);
  await p.locator('#dl .r').nth(1).click();
  await w(p, 350);
  await p.click('#dposted');
  await w(p, 900);

  await p.click('[data-v=posts]');
  await w(p, 600);
  await p.locator('.p').first().click();
  await w(p, 350);
  await p.focus('.nolink input');
  await p.keyboard.type('https://www.link');
  const st = await h.state();
  const postKey = Object.keys(st.docs).find((k) => k.startsWith('posts/x'));
  await h.mutate({ path: postKey, op: 'patch', body: { text: 'changed' } });
  await w(p, 350);
  assert.equal(await p.inputValue('.nolink input'), 'https://www.link');
  assert.equal(h.errors.length, 0, 'unexpected errors: ' + h.errors.join('; '));
  console.log('d2 7 ok');
} finally {
  await h.end();
}
