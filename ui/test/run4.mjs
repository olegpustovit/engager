import assert from 'assert';
import { createHarness, w } from './lib.mjs';

const h = await createHarness();
const D = async (k) => (await h.state()).docs[k];
const id = (n) => 'targets/2026-12-24-x-' + String(n).padStart(2, '0');

try {
  await h.reset({});
  const p = await h.open({ wait: '.talk' });
  await w(p, 300);

  // Rapid 5x d
  for (let i = 0; i < 5; i++) await p.keyboard.press('d');
  await w(p, 500);
  assert.equal(await p.locator('.them h2').innerText(), 'Tomas Example');
  for (let i = 1; i < 6; i++) assert.equal((await D(id(i))).status, 'done');
  await w(p, 2400);
  assert.equal(await p.locator('#count .now').innerText(), '23');
  assert.equal(await p.locator('.drop').count(), 0);
  console.log('run4 rapid ok');

  // Skip with reason + undo
  await p.keyboard.press('s');
  await w(p, 400);
  await p.keyboard.press('2');
  await w(p, 300);
  let t = await D(id(6));
  assert.deepEqual([t.status, t.fb.post[0], t.learned], ['skipped', 'Off topic', false]);
  await p.keyboard.press('u');
  await w(p, 350);
  t = await D(id(6));
  assert.equal(t.status, 'todo');
  assert.deepEqual(t.fb.post, []);
  console.log('run4 skip/undo ok');

  // Edit reply + feedback + live agent target over SSE while typing note
  await p.keyboard.press('e');
  await p.keyboard.type(' Extra.');
  await w(p, 1000);
  assert((await D(id(6))).reply.endsWith(' Extra.'));
  assert.equal(await p.evaluate(() => document.activeElement.id), 'reply');
  await p.keyboard.press('Escape');
  await p.keyboard.press('w');
  await w(p, 300);
  await p.click('text=Sounds like AI');
  await p.fill('#note', 'Too polished');

  await h.mutate({
    path: 'targets/2026-12-24-x-00',
    op: 'set',
    body: {
      day: '2026-12-24',
      n: 0,
      plat: 'x',
      name: 'Live Agent',
      handle: 'a',
      role: '',
      fol: 10,
      url: 'https://x.com/a/status/1',
      text: 't',
      why: 'w',
      draft: 'r',
      status: 'todo',
    },
  });
  await w(p, 900);
  assert.equal(await p.locator('.r span').first().innerText(), 'Live Agent');
  assert.equal(await p.inputValue('#note'), 'Too polished');
  assert.equal((await D(id(6))).fb.note, 'Too polished');
  console.log('run4 edit/feedback/live ok');

  // Find
  await p.keyboard.press('Escape');
  await p.keyboard.press('/');
  await p.keyboard.type('postgres');
  await w(p, 200);
  assert((await p.locator('.r').count()) > 0);
  await p.keyboard.press('Escape');

  // Track reply URL into Posts
  await p.locator('.r', { hasText: 'Mira' }).click();
  await w(p, 300);
  await p.fill('#url', 'https://x.com/fictional/status/2136000000000000001');
  await p.keyboard.press('Tab');
  await w(p, 400);
  assert.equal((await D('posts/x-2136000000000000001')).kind, 'reply');

  // LinkedIn Ctrl+C HTML paragraphs
  await p.evaluate(() => {
    const li = [...T.entries()].find(([, t]) => (t.plat === 'linkedin' && !t.status) || (t.plat === 'linkedin' && t.status === 'todo'));
    go(li[0], 1);
    const r = document.querySelector('#reply');
    r.focus();
    r.value = 'a\n\nb';
    r.select();
  });
  await p.keyboard.press('Control+C');
  await w(p, 150);
  const liHtml = await p.evaluate(async () => {
    const i = (await navigator.clipboard.read())[0];
    return await (await i.getType('text/html')).text();
  });
  assert.equal(liHtml, '<p>a</p><p><br></p><p>b</p>');

  // Guide numeric edit + lesson switch + add lesson + heard
  await p.click('[data-v=guide]');
  await w(p, 500);
  await p.locator('[data-k=max]').fill('20000');
  await p.keyboard.press('Tab');
  await w(p, 900);
  assert.equal((await D('guide/main')).max, 20000);
  assert.equal(await p.locator('[data-k=max]').inputValue(), '20,000');
  await p.locator('.sw').first().click();
  await w(p, 300);
  assert.equal((await D('lessons/l2')).on, false);
  await p.click('[data-a=ladd][data-v=write]');
  await p.keyboard.type('Never say way more');
  await w(p, 900);
  assert(await p.locator('.heard').isVisible());
  console.log('run4 guide ok');

  // Posts sort + expand table
  await p.click('[data-v=posts]');
  await w(p, 700);
  await p.click('[data-a=sort][data-v=views]');
  await p.locator('.p').first().click();
  await w(p, 400);
  assert(await p.locator('.more table').isVisible());
  console.log('run4 posts ok');

  // Flower tooltip
  await p.click('[data-v=replies]');
  await w(p, 400);
  await p.mouse.move(150, 130);
  await w(p, 100);
  assert((await p.locator('#tip').innerText()).length > 0);
  assert.equal(h.errors.length, 0, 'unexpected errors: ' + h.errors.join('; '));
  console.log('run4 ok');
} finally {
  await h.end();
}
