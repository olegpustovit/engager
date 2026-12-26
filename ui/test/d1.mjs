import assert from 'assert';
import { createHarness, w } from './lib.mjs';

const h = await createHarness();
const AI = { provider: 'anthropic', model: 'claude-sonnet-5-6', hint: 'test' };
const seed = [
  {
    path: 'drafts/a1',
    body: {
      plat: 'x',
      text: 'I keep build machines on Linux, macOS and Windows.\n\nSettings kept drifting between all my projects, so I wrote shelfmark, a settings keeper with a little status page.',
      status: 'draft',
      media: [],
      by: 'agent',
      note: 'Opening for a sample post, any day of the week. Goes with a short example video.',
      created: '2026-12-24T10:00:00Z',
      updated: '2026-12-24T10:00:00Z',
    },
  },
  {
    path: 'drafts/a2',
    body: {
      plat: 'linkedin',
      text: 'The ready-made templates didn’t suit my team.\n\nWriting your own report page takes an afternoon, and here’s when to bother with it.',
      status: 'draft',
      media: [],
      by: 'agent',
      note: '',
      created: '2026-12-24T09:00:00Z',
      updated: '2026-12-24T09:00:00Z',
    },
  },
];

const DB = async () => {
  const st = await h.state();
  return Object.fromEntries(Object.entries(st.docs).filter(([k]) => k.startsWith('drafts/')));
};

try {
  await h.reset({ ops: seed, ai: AI });
  let p = await h.open({ wait: '.talk' });
  await w(p, 300);
  await p.click('[data-v=drafts]');
  await w(p, 700);
  await p.click('#dl .new');
  await w(p, 300);

  const text = 'I replaced three conectors with one server.\n\nIt took a afternoon.\n\n\n- mail\n- calendar\n\nWould do it again.';
  await p.keyboard.insertText(text);
  await w(p, 900);
  let d = Object.values(await DB()).find((x) => x.by === 'me');
  assert.equal(d.text, text);
  assert.equal(d.plat, 'linkedin');

  await p.setInputFiles('#file', { name: 'shot.png', mimeType: 'image/png', buffer: Buffer.from('x') });
  await w(p, 500);
  assert((await h.state()).files.length >= 1, 'file should be uploaded to /api/files');

  // A media-only agent update arrives through the open page's normal event stream.
  const [activePath, active] = Object.entries(await DB()).find(([, v]) => v.by === 'me');
  const agentMedia = { id: 'm-agent-photo', name: 'agent.png', type: 'image/png', by: 'Media Agent' };
  await h.mutate({ path: activePath, op: 'patch', body: { media: [...active.media, agentMedia] } });
  await p.waitForSelector('#media img[alt="agent.png"]');
  await p.locator('#post').fill(text + ' Extra');
  await w(p, 700);
  assert.equal((await DB())[activePath].text, text + ' Extra');
  await p.locator('#post').fill(text);
  await w(p, 700);
  assert.deepEqual((await DB())[activePath].media.at(-1), agentMedia);

  await h.ai({ delayMs: 250, mode: 'auto', status: 200 });
  await p.click('#pf [data-a=pfrun]');
  await w(p, 100);
  assert((await p.locator('#pf').innerText()).includes('Proofreading'));
  await p.waitForSelector('#pfn', { timeout: 5000 });
  const pfText = await p.locator('#pfn').innerText();
  assert(pfText.includes('2 fixes'), 'expected 2 fixes, got: ' + pfText);
  await w(p, 200);
  d = Object.values(await DB()).find((x) => x.by === 'me');
  assert.equal(d.text, text.replace('conectors', 'connectors').replace('a afternoon', 'an afternoon'));

  await p.click('[data-a=pfall]');
  await w(p, 300);
  assert.equal(await p.inputValue('#post'), text);

  await p.click('[data-a=pfredo]');
  await p.waitForSelector('#pfn', { timeout: 5000 });
  assert.equal(await p.locator('#mir .fx').count(), 2);
  assert(await p.locator('#post').isVisible());

  await p.click('text=Ask for a change');
  await h.ai({
    delayMs: 120,
    mode: 'fixed',
    fixedText: JSON.stringify({ text: 'I replaced three connectors with one server.\n\nWould do it again.' }),
  });
  const change = p.getByRole('textbox', { name: 'What should change?' });
  await change.fill('shorter');
  await change.press('Enter');
  await p.locator('#marks').waitFor({ state: 'visible' });
  await p.click('[data-a=dundo]');
  await w(p, 300);

  const [pop] = await Promise.all([p.context().waitForEvent('page'), p.click('#dcopy')]);
  assert(pop.url().includes('linkedin.com'));
  await pop.close();
  await w(p, 300);
  const clip = await p.evaluate(async () => {
    const i = (await navigator.clipboard.read())[0], o = {};
    for (const t of i.types) o[t] = await (await i.getType(t)).text();
    return o;
  });
  assert(clip['text/html'] && clip['text/html'].includes('<p><br></p>'), 'LinkedIn HTML paragraphs missing');

  await p.click('#dposted');
  await w(p, 900);
  d = await DB();
  const id = Object.keys(d).find((k) => d[k].by === 'me');
  assert.equal(d[id].status, 'posted');
  assert((await h.state()).docs['posts/d-' + id.slice(7)], 'post should be created');

  await p.keyboard.press('Escape');
  await p.click('[data-a=undo]');
  await w(p, 700);
  d = await DB();
  assert.equal(d[id].status, 'draft');
  assert(!(await h.state()).docs['posts/d-' + id.slice(7)], 'post should be removed on undo');

  await p.click('#dposted');
  await w(p, 700);
  await p.click('[data-v=posts]');
  await w(p, 700);
  await p.locator('.p').first().click();
  await w(p, 400);
  await p.fill('.nolink input', 'https://www.linkedin.com/feed/update/urn:li:activity:7400000000000000001');
  await p.keyboard.press('Tab');
  await w(p, 700);
  const linkedKeys = Object.keys((await h.state()).docs).filter((k) => /7400000|posts\/d-/.test(k));
  assert.deepEqual(linkedKeys, ['posts/li-7400000000000000001']);

  await p.click('[data-v=drafts]');
  await w(p, 500);
  const n0 = await p.locator('#dl .r').count();
  await p.locator('#dl .r').nth(1).click();
  await p.click('[data-a=ddel]');
  await w(p, 350);
  assert.equal(await p.locator('#dl .r').count(), n0 - 1);
  await p.click('[data-a=undo]');
  await w(p, 500);
  assert.equal(await p.locator('#dl .r').count(), n0);

  // Agent edits and marks posted while page is open (via SSE + delta sync)
  const a1 = (await h.state()).docs['drafts/a1'];
  await h.mutate({
    path: 'drafts/a1',
    op: 'set',
    body: {
      ...a1,
      text: a1.text.replace('kept leaking', 'leaked'),
      was: { text: a1.text, kind: 'agent', by: 'claude-code', at: new Date().toISOString() },
    },
  });
  await w(p, 400);
  await p.locator('#dl .r').nth(1).click();
  await w(p, 350);
  assert(await p.locator('#marks').isVisible(), 'agent change should show marks');

  const a2 = (await h.state()).docs['drafts/a2'];
  await h.mutate({ path: 'drafts/a2', op: 'set', body: { ...a2, status: 'posted', postedBy: 'claude-code' } });
  await w(p, 500);
  assert((await p.locator('#toast').innerText()).includes('Found on LinkedIn'));

  // Guide live update + topic + undo
  const g0 = (await h.state()).docs['guide/main'];
  await h.mutate({
    path: 'guide/main',
    op: 'set',
    body: {
      ...g0,
      by: 'claude-code',
      own: 'First person: a situation, the constraint, then what I built.',
      log: { own: { was: '', by: 'claude-code', at: new Date().toISOString(), why: 'From your content plan' } },
    },
  });
  await p.click('[data-v=guide]');
  await w(p, 600);
  await p.locator('.li[data-k=topics] textarea').last().fill('New topic');
  await w(p, 900);
  assert((await h.state()).docs['guide/main'].topics.endsWith('\nNew topic'));
  await p.click('[data-a=gundo]');
  await w(p, 300);
  assert.equal((await h.state()).docs['guide/main'].own, '');

  // Responsive & dark checks
  await h.reset({ ops: seed, ai: AI });
  for (const [n, o] of [
    ['e1', { dark: 1 }],
    ['e2', { w: 390, h: 844 }],
    ['e3', { w: 360, h: 700, dark: 1 }],
  ]) {
    p = await h.open({ ...o, wait: '.write, #dl', hash: '#drafts' });
    await w(p, 700);
    if (o.w) {
      await p.locator('#dl .r').nth(2).click();
      await w(p, 400);
      const ovf = await p.evaluate(() => document.documentElement.scrollWidth - innerWidth);
      const [cRight, nLeft] = await p.evaluate(() => [
        document.querySelector('#count .now').getBoundingClientRect().right,
        document.querySelector('#nav').getBoundingClientRect().left,
      ]);
      assert.equal(ovf, 0, `horizontal overflow on ${n}: ${ovf}`);
      assert(cRight < nLeft, `count overlaps nav on ${n}: ${cRight} >= ${nLeft}`);
    }
  }

  p = await h.open({ w: 390, h: 844, wait: '.talk' });
  await w(p, 500);
  assert.equal(h.errors.length, 0, 'unexpected page/console errors: ' + h.errors.join('; '));
  console.log('d1 ok');
} finally {
  await h.end();
}
