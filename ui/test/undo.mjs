// Regression test for cross-document browser undo history in Replies (#reply, #note) and Drafts (#post).
import assert from 'assert';
import { createHarness, w } from './lib.mjs';

const h = await createHarness();
const today = new Date().toISOString().slice(0, 10);

const seedOps = [
  {
    path: 'targets/t-a',
    body: {
      day: today,
      n: 1,
      plat: 'x',
      name: 'Alice Mercer',
      handle: 'alicemercer',
      role: 'Engineer',
      fol: 1200,
      url: 'https://x.com/alicemercer/status/1001',
      text: 'Shipping a small parser today.',
      why: 'Relevant builder',
      draft: 'Alice original draft text.',
      status: 'todo',
    },
  },
  {
    path: 'targets/t-b',
    body: {
      day: today,
      n: 2,
      plat: 'x',
      name: 'Ben Carter',
      handle: 'bencarter',
      role: 'Designer',
      fol: 2400,
      url: 'https://x.com/bencarter/status/1002',
      text: 'Testing variable font metrics.',
      why: 'Typography note',
      draft: 'Ben original draft text.',
      status: 'todo',
    },
  },
  {
    path: 'drafts/d-a',
    body: {
      plat: 'linkedin',
      text: 'Alpha fictional draft body.',
      status: 'draft',
      media: [],
      by: 'me',
      note: '',
      created: '2026-12-25T10:00:00Z',
      updated: '2026-12-25T10:00:00Z',
    },
  },
  {
    path: 'drafts/d-b',
    body: {
      plat: 'linkedin',
      text: 'Beta fictional draft body.',
      status: 'draft',
      media: [],
      by: 'me',
      note: '',
      created: '2026-12-25T09:00:00Z',
      updated: '2026-12-25T09:00:00Z',
    },
  },
];

try {
  // 1. Sequence 1: A -> edit reply -> Escape -> D (mark posted) -> on B click reply -> Ctrl+Z -> reload
  //    (Empty replies cannot be marked posted in the new Replies screen; empty + j is tested in Sequence 2.)
  await h.reset({ useSeed: false, ops: seedOps });
  let p = await h.open({ wait: '.talk' });
  await w(p, 400);
  assert.equal(await p.locator('.them h2').innerText(), 'Alice Mercer');
  await p.click('#reply');
  await p.keyboard.press('Control+A');
  await p.keyboard.type('Alice custom reply only');
  await p.keyboard.press('Escape');
  await w(p, 400);
  await p.keyboard.press('d');
  await w(p, 400);
  assert.equal(await p.locator('.them h2').innerText(), 'Ben Carter');
  assert.equal(await p.inputValue('#reply'), 'Ben original draft text.');

  await p.click('#reply');
  await p.keyboard.press('Control+Z');
  await w(p, 900);
  assert.equal(
    await p.inputValue('#reply'),
    'Ben original draft text.',
    'Ctrl+Z on B must not restore A reply text after D',
  );
  await p.reload();
  await p.waitForSelector('.talk', { timeout: 10000 });
  await w(p, 200);
  assert.equal(await p.locator('.them h2').innerText(), 'Ben Carter');
  assert.equal(await p.inputValue('#reply'), 'Ben original draft text.');
  const st1 = await h.state();
  assert.equal(st1.docs['targets/t-b'].reply ?? null, null, 'B reply on server must remain untouched');
  await p.context().close();
  console.log('undo 1 (A delete Esc D -> B Ctrl+Z) ok');

  // 2. Sequence 2: A -> delete reply -> Escape -> J -> on B click reply -> Ctrl+Z
  await h.reset({ useSeed: false, ops: seedOps });
  p = await h.open({ wait: '.talk' });
  await w(p, 450);
  await p.click('#reply');
  await p.keyboard.press('Control+A');
  await p.keyboard.press('Backspace');
  await p.keyboard.press('Escape');
  await p.keyboard.press('j');
  await w(p, 300);
  assert.equal(await p.locator('.them h2').innerText(), 'Ben Carter');
  assert.equal(await p.inputValue('#reply'), 'Ben original draft text.');

  await p.click('#reply');
  await p.keyboard.press('Control+Z');
  await w(p, 900);
  assert.equal(
    await p.inputValue('#reply'),
    'Ben original draft text.',
    'Ctrl+Z on B must not restore A reply text after J',
  );
  const st2 = await h.state();
  assert.equal(st2.docs['targets/t-b'].reply ?? null, null, 'B reply on server must remain untouched after J');
  await p.context().close();
  console.log('undo 2 (A delete Esc J -> B Ctrl+Z) ok');

  // 3. Typing and Ctrl+Z undo within one person works, including across a same-person refresh (preserving caret & undo)
  await h.reset({ useSeed: false, ops: seedOps });
  p = await h.open({ wait: '.talk' });
  await w(p, 200);
  await p.click('#reply');
  await p.evaluate(() => {
    const r = document.querySelector('#reply');
    r.setSelectionRange(r.value.length, r.value.length);
  });
  await p.keyboard.insertText(' Extra');
  assert.equal(await p.inputValue('#reply'), 'Alice original draft text. Extra');
  // Move caret to position 5 and trigger a plain same-person refresh (live())
  await p.evaluate(() => {
    const r = document.querySelector('#reply');
    window.__replyNode = r;
    r.setSelectionRange(5, 5);
    live();
  });
  const afterRefresh = await p.evaluate(() => {
    const r = document.querySelector('#reply');
    return {
      sameNode: r === window.__replyNode,
      focused: document.activeElement === r,
      selStart: r.selectionStart,
      val: r.value,
    };
  });
  assert.equal(afterRefresh.sameNode, true, 'same-person refresh must not replace #reply');
  assert.equal(afterRefresh.focused, true, 'same-person refresh must keep focus on #reply');
  assert.equal(afterRefresh.selStart, 5, 'same-person refresh must keep caret position');
  assert.equal(afterRefresh.val, 'Alice original draft text. Extra');

  await p.keyboard.press('Control+Z');
  assert.equal(
    await p.inputValue('#reply'),
    'Alice original draft text.',
    'Ctrl+Z within the same person must still undo typing',
  );
  await p.context().close();
  console.log('undo 3 (same-person typing, refresh caret, Ctrl+Z) ok');

  // 4. Unsaved debounced edit for A is still saved to A when switching at once
  await h.reset({ useSeed: false, ops: seedOps });
  p = await h.open({ wait: '.talk' });
  await w(p, 450);
  await p.click('#reply');
  await p.evaluate(() => {
    const r = document.querySelector('#reply');
    r.setSelectionRange(r.value.length, r.value.length);
  });
  await p.keyboard.type(' SavedForA');
  // Switch immediately (well before the 700ms debounce timer)
  await p.keyboard.press('Escape');
  await p.keyboard.press('j');
  assert.equal(await p.locator('.them h2').innerText(), 'Ben Carter');
  assert.equal(await p.inputValue('#reply'), 'Ben original draft text.');
  await w(p, 1000);
  const st4 = await h.state();
  assert.equal(
    st4.docs['targets/t-a'].reply,
    'Alice original draft text. SavedForA',
    'debounced edit for A must still save to A after switching immediately',
  );
  assert.equal(st4.docs['targets/t-b'].reply ?? null, null, 'B must not receive A debounced edit');
  await p.context().close();
  console.log('undo 4 (debounced edit for A saved on immediate switch) ok');

  // 5. #note (feedback) does not cross between people
  await h.reset({ useSeed: false, ops: seedOps });
  p = await h.open({ wait: '.talk' });
  await w(p, 400);
  await p.click('#reply');
  await p.keyboard.type(' edit');
  await w(p, 200);
  await p.click('#ask');
  await w(p, 100);
  await p.click('[data-a=say]');
  await w(p, 150);
  await p.click('#note');
  await p.keyboard.type('Too stiff for Alice');
  await p.keyboard.press('Control+A');
  await p.keyboard.press('Backspace');
  await p.keyboard.press('Escape');
  await p.keyboard.press('j');
  await w(p, 350);
  await p.click('#reply');
  await p.keyboard.type(' edit');
  await w(p, 200);
  await p.click('#ask');
  await w(p, 100);
  await p.click('[data-a=say]');
  await w(p, 150);
  await p.click('#note');
  await p.keyboard.press('Control+Z');
  await w(p, 200);
  assert.equal(await p.inputValue('#note'), '', 'Ctrl+Z on B #note must not restore A feedback note');
  await p.context().close();
  console.log('undo 5 (#note isolation) ok');

  // 6. Drafts #post: delete in Draft A -> switch to Draft B -> Ctrl+Z must not bleed into Draft B;
  //    switch to New draft -> Ctrl+Z stays empty; typing + Ctrl+Z within a draft still works;
  //    debounced edit in Draft A still saves to Draft A when switching immediately.
  await h.reset({ useSeed: false, ops: seedOps });
  p = await h.open({ wait: '.write', hash: '#drafts' });
  await w(p, 250);
  assert.equal(await p.inputValue('#post'), 'Alpha fictional draft body.');

  // Delete Draft A text, switch to Draft B, press Ctrl+Z
  await p.click('#post');
  await p.keyboard.press('Control+A');
  await p.keyboard.press('Backspace');
  assert.equal(await p.inputValue('#post'), '');
  await p.locator('#dl .r', { hasText: 'Beta fictional' }).click();
  await w(p, 250);
  assert.equal(await p.inputValue('#post'), 'Beta fictional draft body.');
  await p.click('#post');
  await p.keyboard.press('Control+Z');
  await w(p, 850);
  assert.equal(
    await p.inputValue('#post'),
    'Beta fictional draft body.',
    'Ctrl+Z in Draft B must not restore Draft A text',
  );
  const st6a = await h.state();
  assert.equal(st6a.docs['drafts/d-b'].text, 'Beta fictional draft body.', 'Draft B on server must stay untouched');

  // Typing & Ctrl+Z within Draft B (including same-draft sheet() refresh) still works
  await p.click('#post');
  await p.evaluate(() => {
    const el = document.querySelector('#post');
    el.setSelectionRange(el.value.length, el.value.length);
  });
  await p.keyboard.insertText(' More');
  assert.equal(await p.inputValue('#post'), 'Beta fictional draft body. More');
  await p.evaluate(() => {
    window.__postNode = document.querySelector('#post');
    sheet(0);
  });
  assert.equal(await p.evaluate(() => document.querySelector('#post') === window.__postNode), true, 'same-draft refresh must keep #post');
  await p.keyboard.press('Control+Z');
  assert.equal(await p.inputValue('#post'), 'Beta fictional draft body.', 'Ctrl+Z within same draft must undo');

  // Switch to New draft -> Ctrl+Z stays empty; type in new draft -> Ctrl+Z undoes within that new draft
  await p.click('#dl .new');
  await w(p, 200);
  assert.equal(await p.inputValue('#post'), '');
  await p.click('#post');
  await p.keyboard.press('Control+Z');
  assert.equal(await p.inputValue('#post'), '', 'Ctrl+Z in New draft must stay empty');
  await p.keyboard.insertText('Fresh draft text');
  assert.equal(await p.inputValue('#post'), 'Fresh draft text');
  await p.keyboard.press('Control+Z');
  assert.equal(await p.inputValue('#post'), '', 'Ctrl+Z in newly created draft must undo');

  // Unsaved debounced edit for Draft B still saves to Draft B when switching immediately to New draft
  await p.locator('#dl .r', { hasText: 'Beta fictional' }).click();
  await w(p, 200);
  await p.click('#post');
  await p.evaluate(() => {
    const el = document.querySelector('#post');
    el.setSelectionRange(el.value.length, el.value.length);
  });
  await p.keyboard.type(' DebouncedB');
  await p.click('#dl .new');
  await w(p, 850);
  const st6b = await h.state();
  assert.equal(st6b.docs['drafts/d-b'].text, 'Beta fictional draft body. DebouncedB');
  await p.context().close();
  console.log('undo 6 (Drafts #post isolation, same-draft undo, debounced save) ok');

  assert.equal(h.errors.length, 0, 'unexpected errors: ' + h.errors.join('; '));
  console.log('undo all ok');
} finally {
  await h.end();
}
