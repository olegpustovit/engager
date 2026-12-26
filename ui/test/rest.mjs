// Port of prototype/test/rest.mjs: Find, LinkedIn Ctrl+C HTML, reply URL tracking, flower tooltip, Guide, Posts, and finale.
import assert from 'node:assert';
import { createHarness, loadFixture, w } from './lib.mjs';

const { ops } = loadFixture();
const h = await createHarness();
const D = async (k) => (await h.state()).docs[k];

try {
  await h.reset({ useSeed: false, ops });
  const p = await h.open({ wait: '.talk' });
  await w(p, 400);

  // Find
  await p.keyboard.press('/');
  await p.keyboard.type('lorry');
  await w(p, 200);
  assert.equal(await p.locator('#list .r').count(), 1);
  await p.keyboard.press('Enter');
  await w(p, 300);
  assert.equal(await p.locator('.who h2').innerText(), 'Elena Marchetti');
  await p.keyboard.press('/');
  await p.keyboard.press('Escape');

  // LinkedIn Ctrl+C HTML paragraphs
  await p.locator('#reply').fill('a\n\nb');
  await p.keyboard.press('Control+A');
  await p.keyboard.press('Control+C');
  await w(p, 150);
  const liHtml = await p.evaluate(async () => (await (await navigator.clipboard.read())[0].getType('text/html')).text());
  assert.equal(liHtml, '<p>a</p><p><br></p><p>b</p>');

  // Mark posted + track reply URL into Posts
  await p.keyboard.press('Escape');
  await p.keyboard.press('k');
  await w(p, 450);
  await p.keyboard.press('d');
  await w(p, 300);
  await p.keyboard.press('k');
  await w(p, 300);
  assert.equal(await p.locator('#acts .say').innerText(), 'Posted today');
  await p.fill('#url', 'https://x.com/fictional/status/9100000000000000001');
  await p.keyboard.press('Tab');
  await w(p, 400);
  assert.equal((await D('posts/x-9100000000000000001')).kind, 'reply');

  // Flower tooltip on hover
  const flBox = await p.locator('#flower').boundingBox();
  await p.mouse.move(flBox.x + flBox.width * 0.35, flBox.y + flBox.height * 0.5);
  await w(p, 150);
  assert((await p.locator('#tip').innerText()).length > 0, 'flower tooltip should appear');

  // Guide numeric edit + lesson switch + add lesson + heard -> goto
  await p.click('[data-v=guide]');
  await w(p, 700);
  await p.locator('[data-k=max]').fill('20000');
  await p.keyboard.press('Tab');
  await w(p, 900);
  assert.equal((await D('guide/main')).max, 20000);
  assert.equal(await p.locator('[data-k=max]').inputValue(), '20,000');
  await p.locator('.sw').first().click();
  await w(p, 300);
  assert.equal((await D('lessons/l1')).on, false);
  await p.click('[data-a=ladd][data-v=write]');
  await p.keyboard.type('Never say way more');
  await w(p, 900);
  assert.match(await p.locator('.heard').innerText(), /Elena/);
  await p.click('.heard [data-a=goto]');
  await w(p, 500);
  assert.equal(await p.locator('.who h2').innerText(), 'Elena Marchetti');
  assert.equal(await p.locator('#whose .two [aria-pressed=true]').innerText(), 'Yours');

  // Posts sort + expand table
  await p.click('[data-v=posts]');
  await w(p, 900);
  await p.click('[data-a=sort][data-v=views]');
  await p.locator('.p').first().click();
  await w(p, 500);
  assert(await p.locator('.more table').isVisible());

  // Finale ("Done for today") + "Go on with yesterday"
  await p.click('[data-v=replies]');
  await w(p, 300);
  await p.evaluate(() => {
    for (const x of ofDay(last())) if (st(x.t) === 'todo' && x.id !== S.sel) save('targets/' + x.id, { status: 'done' });
  });
  await w(p, 400);
  await p.keyboard.press('d');
  await w(p, 1400);
  assert.equal(await p.locator('.fin h1').innerText(), 'Done for today');
  await p.click('.fin .btn');
  await w(p, 500);
  assert.equal(await p.locator('.who h2').innerText(), 'Aiko Brandt');

  assert.equal(h.errors.length, 0, 'unexpected errors: ' + h.errors.join('; '));
  console.log('rest ok');
} finally {
  await h.end();
}
