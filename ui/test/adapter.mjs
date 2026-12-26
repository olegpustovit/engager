import assert from 'assert';
import fs from 'fs';
import path from 'path';
import { createHarness, loadFixture, w } from './lib.mjs';

const h = await createHarness();
const shotDir = process.env.SHOT_DIR || '';
if (shotDir) fs.mkdirSync(shotDir, { recursive: true });
const snap = (p, name) => (shotDir ? p.screenshot({ path: path.join(shotDir, name + '.png') }) : Promise.resolve());

const AI = { provider: 'anthropic', model: 'claude-sonnet-5-6', hint: '9876' };
const draftSeed = [
  {
    path: 'drafts/a1',
    body: {
      plat: 'linkedin',
      text: 'It was a eror here.\n\nSecond line.',
      status: 'draft',
      media: [],
      by: 'agent',
      note: '',
      created: '2026-12-24T10:00:00Z',
      updated: '2026-12-24T10:00:00Z',
    },
  },
];
const { ops: fixture, id: fixtureId } = loadFixture();
const reset = (opts = {}) => h.reset({ ...opts, useSeed: false, ops: [...fixture, ...(opts.ops || [])] });

try {
  // A new draft may still be in flight when the user types again or closes the page.
  for (const retry of [false, true]) {
    await h.reset({ useSeed: false, offline: retry });
    const p = await h.open({ hash: '#drafts', wait: '#post', allowConsoleError: true });
    const url = '**/api/docs/drafts/*';
    const pending = () => p.evaluate(() => disk.get(disk.keys('w:')[0])?.text);
    if (retry) {
      await p.fill('#post', 'Offline');
      await p.waitForFunction(() => pendCreate.size && !busy.size);
      await p.fill('#post', 'Before retry');
      await p.evaluate(() => window.dispatchEvent(new Event('pagehide')));
      await p.waitForFunction(() => !busy.size);
      await h.offline(false);
    }
    let release;
    const gate = new Promise(resolve => { release = resolve; });
    await p.route(url, async route => { await gate; await route.continue(); }, { times: 1 });
    const put = p.waitForRequest(r => r.method() === 'PUT' && r.url().includes('/docs/drafts/'));
    if (retry) await p.evaluate(() => window.dispatchEvent(new Event('online')));
    else await p.fill('#post', 'First creation');
    const request = await put, path = request.url().split('/api/docs/')[1];
    await p.fill('#post', 'Typed during PUT');
    assert.equal(await pending(), 'Typed during PUT');
    if (retry) {
      await h.fail({ match: 'PATCH /api/docs/drafts/', status: 503, error: 'unavailable' });
      // Clear the debounce so only the completion of the PUT can start this PATCH.
      await p.evaluate(() => window.dispatchEvent(new Event('pagehide')));
      const patch = p.waitForResponse(r => r.url() === request.url() && r.request().method() === 'PATCH', { timeout: 2000 });
      release();
      assert.equal((await patch).request().postDataJSON().text, 'Typed during PUT');
      await p.waitForFunction(() => !busy.size);
      assert.equal(await pending(), 'Typed during PUT', 'retry must keep edits until PATCH succeeds');
    } else {
      // The first PUT lands late, after an offline reload has tried to recreate the draft.
      await h.offline(true);
      release();
      await p.waitForFunction(() => pendCreate.size && !busy.size);
      await p.reload();
      await p.waitForFunction(() => pendCreate.size && !busy.size);
      assert.equal(await pending(), 'Typed during PUT', 'replay must retain the edit until creation succeeds');
    }
    const ctx = p.context(), location = p.url();
    await p.close();
    if (!retry) await h.mutate({ op: 'set', path, body: request.postDataJSON() });
    await h.offline(false);
    const reopened = await ctx.newPage();
    await reopened.goto(location);
    await reopened.waitForFunction(() => ready.size === ALL && !busy.size && !pend.size);
    assert.equal((await h.state()).docs[path].text, 'Typed during PUT');
    assert.deepEqual(await reopened.evaluate(() => [...disk.keys('c:'), ...disk.keys('w:')]), []);
    await ctx.close();
  }
  console.log('adapter (draft creation and retry) ok');

  // 1. Single GET /api/sync?since=0 fills all 5 snapshots + strict CSP header
  await reset({ ops: draftSeed, ai: AI });
  const homeResp = await fetch(h.baseUrl + '/');
  const csp = homeResp.headers.get('content-security-policy') || '';
  assert(csp.includes("default-src 'self'"), 'missing CSP default-src');
  assert(!csp.includes("'unsafe-inline'") || csp.indexOf("style-src 'self' 'unsafe-inline'") > 0, 'unexpected script unsafe-inline');
  assert.equal(homeResp.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(homeResp.headers.get('referrer-policy'), 'same-origin');

  const p1 = await h.open({ wait: '.talk' });
  await w(p1, 400);
  const st1 = await h.state();
  assert.equal(st1.syncCalls, 1, 'expected exactly 1 GET /api/sync on initial load, got ' + st1.syncCalls);
  console.log('adapter 1 (single sync + CSP) ok');

  // 2. Two tabs stay in step via SSE + delta sync (since > 0)
  const p2 = await h.open({ wait: '.talk' });

  // Tab 1 marks first post posted -> Tab 2 updates count and queue row
  const beforeCount = await p2.locator('#count .now').innerText();
  const deltaSync = p2.waitForResponse((response) => {
    const url = new URL(response.url());
    return response.ok() && url.pathname === '/api/sync' && Number(url.searchParams.get('since')) > 0;
  });
  await p1.keyboard.press('d');
  await deltaSync;
  await p2.waitForFunction((count) => Number(document.querySelector('#count .now')?.textContent) === count, Number(beforeCount) - 1);
  const afterCount = await p2.locator('#count .now').innerText();
  assert.equal(Number(afterCount), Number(beforeCount) - 1, 'Tab 2 count should decrement after Tab 1 reply');
  assert.equal((await h.state()).docs[fixtureId(1)].status, 'done');

  // Tab 1 creates a draft -> Tab 2 sees it in Drafts
  await p1.click('[data-v=drafts]');
  await p2.click('[data-v=drafts]');
  await p1.click('#dl .new');
  await p1.keyboard.insertText('Shared across two tabs');
  await p2.locator('#dl .r', { hasText: 'Shared across two tabs' }).waitFor({ state: 'visible' });
  console.log('adapter 2 (two tabs in step) ok');

  // 3. SSE reconnect catches up missed server mutations
  await h.dropSse();
  await h.mutate({
    path: 'drafts/reconnect1',
    op: 'set',
    silent: true,
    body: {
      plat: 'x',
      text: 'Added while SSE was down',
      status: 'draft',
      media: [],
      by: 'agent',
      note: '',
      created: '2026-12-25T12:00:00Z',
      updated: '2026-12-25T12:00:00Z',
    },
  });
  await p1.locator('#dl .r', { hasText: 'Added while SSE was down' }).waitFor({ timeout: 5000 });
  console.log('adapter 3 (SSE reconnect catch-up) ok');

  // 4. Changes made while a request is in flight are not lost
  await p1.locator('#dl .r', { hasText: 'Shared across two tabs' }).click();
  await w(p1, 200);
  // Intercept PATCH to delay the first write while typing more text
  let releaseFirst;
  let patchCount = 0;
  await p1.route('**/api/docs/drafts/**', async (route) => {
    if (route.request().method() === 'PATCH' && patchCount === 0) {
      patchCount++;
      await new Promise((r) => { releaseFirst = r; });
      await route.continue();
    } else {
      await route.continue();
    }
  });
  await p1.focus('#post');
  await p1.keyboard.press('End');
  await p1.keyboard.type(' — first');
  await w(p1, 800); // triggers first PATCH (now held in flight)
  await p1.keyboard.type(' and second');
  // Also trigger a server-side mutation on another doc so SSE triggers sync while PATCH is in flight
  await h.mutate({
    path: 'drafts/other1',
    op: 'set',
    body: { plat: 'x', text: 'Concurrent agent draft', status: 'draft', media: [], by: 'agent', note: '', created: '2026-12-25T13:00:00Z', updated: '2026-12-25T13:00:00Z' },
  });
  await w(p1, 300);
  releaseFirst?.();
  await w(p1, 1000);
  await p1.unroute('**/api/docs/drafts/**');
  const stAfter = await h.state();
  const savedDraft = Object.values(stAfter.docs).find((d) => d.text?.startsWith('Shared across two tabs'));
  assert.equal(savedDraft.text, 'Shared across two tabs — first and second', 'in-flight edit was lost');
  assert.equal(await p1.inputValue('#post'), 'Shared across two tabs — first and second');
  await p1.context().close();
  await p2.context().close();
  console.log('adapter 4 (in-flight write safety) ok');

  // 5. Offline save and retry (503 unavailable + 429 resource_exhausted + offline new draft create)
  await reset({ ops: draftSeed, ai: AI });
  const pOff = await h.open({ wait: '.talk', allowConsoleError: true });
  await h.fail([
    { match: 'PATCH /api/docs/targets/', status: 503, error: 'unavailable', message: 'Offline' },
    { match: 'PATCH /api/docs/targets/', status: 429, error: 'resource_exhausted', message: 'Busy' },
  ]);
  const offlineEdit = pOff.locator('#reply');
  const saveReply = (status) => pOff.waitForResponse((response) => response.status() === status
    && new URL(response.url()).pathname.startsWith('/api/docs/targets/')
    && response.request().method() === 'PATCH' && response.request().postDataJSON()?.reply?.endsWith(' OfflineEdit'));
  const retries = Promise.all([saveReply(503), saveReply(429), saveReply(200)]);
  await offlineEdit.fill((await offlineEdit.inputValue()) + ' OfflineEdit');
  await pOff.locator('#fault.on').getByText('Not saved yet. Trying again.', { exact: true }).waitFor();
  await retries;
  await pOff.locator('#fault.on').waitFor({ state: 'hidden' });
  const firstTarget = Object.values((await h.state()).docs).find((d) => d.reply?.endsWith(' OfflineEdit'));
  assert(firstTarget, 'offline edit should be saved after retry');

  // Offline create of brand-new draft
  await pOff.click('[data-v=drafts]');
  await w(pOff, 300);
  await pOff.click('#dl .new');
  await h.fail([{ match: 'PUT /api/docs/drafts/', status: 503, error: 'unavailable' }]);
  await pOff.keyboard.insertText('Created while offline');
  await w(pOff, 500);
  assert.equal(await pOff.inputValue('#post'), 'Created while offline', 'new draft text must not be wiped on offline error');
  assert.equal(await pOff.locator('#save').innerText(), 'Not saved yet. Trying again.');
  await w(pOff, 3500);
  const createdDraft = Object.values((await h.state()).docs).find((d) => d.text === 'Created while offline');
  assert(createdDraft, 'offline created draft should save on retry');
  await pOff.context().close();
  console.log('adapter 5 (offline save and retry) ok');

  // 6. Error code mapping on /api/ai (429 rate_limited, 422 bad_key, 402 no_credit, 503 unreachable, 409 no_key, abort -> cancelled)
  await reset({ ops: draftSeed, ai: AI });
  const pAi = await h.open({ wait: '.write', hash: '#drafts', allowConsoleError: true });
  await w(pAi, 300);
  await h.ai({ delayMs: 20, status: 429, error: 'rate_limited' });
  await pAi.click('#pf [data-a=pfrun]');
  await w(pAi, 300);
  assert.match(await pAi.locator('#toast').innerText(), /Too many requests at Anthropic/);

  await h.ai({ delayMs: 20, status: 503, error: 'unreachable' });
  await pAi.click('#pf [data-a=pfrun]');
  await w(pAi, 300);
  assert.match(await pAi.locator('#toast').innerText(), /Anthropic cannot be reached/);

  let releaseAi;
  const aiGate = new Promise((resolve) => { releaseAi = resolve; });
  await pAi.route('**/api/ai', async (route) => {
    await aiGate;
    await route.abort().catch(() => {});
  }, { times: 1 });
  try {
    await Promise.all([
      pAi.waitForRequest((request) => request.method() === 'POST' && request.url().endsWith('/api/ai')),
      pAi.click('#pf [data-a=pfrun]'),
    ]);
    await pAi.click('[data-a=pfstop]');
    await pAi.locator('[data-a=pfstop]').waitFor({ state: 'detached' });
  } finally {
    releaseAi();
  }
  assert.equal(await pAi.inputValue('#post'), 'It was a eror here.\n\nSecond line.');

  await h.ai({ delayMs: 20, status: 402, error: 'no_credit' });
  await pAi.click('#pf [data-a=pfrun]');
  await w(pAi, 300);
  assert.match(await pAi.locator('.ks').innerText(), /no credit left/);
  await pAi.click('[data-a=kclose]');

  await h.ai({ delayMs: 20, status: 422, error: 'bad_key' });
  await pAi.click('#pf [data-a=pfrun]');
  await w(pAi, 300);
  assert.match(await pAi.locator('.ks').innerText(), /does not accept your key any more/);
  await pAi.click('[data-a=kclose]');
  assert((await h.state()).ai, 'stored key must stay stored on bad_key/no_credit errors');

  await h.ai({ delayMs: 20, status: 409, error: 'no_key' });
  await pAi.click('#pf [data-a=pfrun]');
  await w(pAi, 300);
  assert.match(await pAi.locator('.ks').innerText(), /Proofread needs an AI key/);
  await pAi.click('[data-a=kclose]');
  await pAi.context().close();
  console.log('adapter 6 (AI error code mapping) ok');

  // 7. Initial 401 sign-in screen + sign-in flow
  await reset({ signedIn: false, ai: null });
  const pAuth = await h.open({ wait: null, allowConsoleError: true });
  await pAuth.locator('#auth').waitFor({ state: 'visible' });
  assert.equal(await pAuth.locator('#signin').innerText(), 'Sign in with Microapps ID');
  assert(await pAuth.locator('#flower').isVisible());
  await snap(pAuth, 'auth-light-1440');

  const pAuthDark = await h.open({ dark: 1, wait: '#auth:not([hidden])', allowConsoleError: true });
  await w(pAuthDark, 400);
  await snap(pAuthDark, 'auth-dark-1440');

  await pAuthDark.context().close();
  const pAuthMob = await h.open({ w: 390, h: 844, wait: '#auth:not([hidden])', allowConsoleError: true });
  await w(pAuthMob, 400);
  await snap(pAuthMob, 'auth-light-390');
  await pAuthMob.context().close();

  await pAuth.click('#signin');
  await pAuth.locator('.talk').waitFor({ state: 'visible' });
  await pAuth.locator('#auth').waitFor({ state: 'hidden' });
  await pAuth.context().close();
  console.log('adapter 7 (401 sign-in screen) ok');

  // 8. Session end mid-edit preserves unsaved text (both in-place AND across /auth/login redirect!)
  await reset({ ops: draftSeed, ai: AI });
  const pSess = await h.open({ wait: '.talk', allowConsoleError: true });
  const expireOnWrite = (pattern) => pSess.route(pattern, async (route) => {
    await h.auth(false);
    await route.continue();
  }, { times: 1 });
  const isPendingReply = (request) => request.method() === 'PATCH' && new URL(request.url()).pathname.startsWith('/api/docs/targets/')
    && request.postDataJSON()?.reply?.endsWith(' UnsavedBefore401');
  const sessionReply = pSess.locator('#reply');
  await expireOnWrite('**/api/docs/targets/*');
  await Promise.all([
    pSess.waitForResponse((response) => response.status() === 401 && isPendingReply(response.request())),
    sessionReply.fill((await sessionReply.inputValue()) + ' UnsavedBefore401'),
  ]);
  await pSess.locator('#auth').waitFor({ state: 'visible' });
  // Unsaved text is STILL in #reply underneath!
  assert((await pSess.inputValue('#reply')).endsWith(' UnsavedBefore401'), '#reply text must survive session end');

  // Test A: in-place recovery (e.g. signed in via another tab)
  await Promise.all([
    pSess.waitForResponse((response) => response.ok() && isPendingReply(response.request())),
    (async () => {
      await h.auth(true);
      await pSess.evaluate(() => window.engager.checkAuth());
    })(),
  ]);
  await pSess.locator('#auth').waitFor({ state: 'hidden' });
  assert((await pSess.inputValue('#reply')).endsWith(' UnsavedBefore401'));
  const savedInPlace = Object.values((await h.state()).docs).find((d) => d.reply?.endsWith(' UnsavedBefore401'));
  assert(savedInPlace, 'unsaved reply should flush to server after in-place recovery');

  // Test B: full /auth/login redirect recovery on a brand-new draft!
  await pSess.click('[data-v=drafts]');
  await pSess.click('#dl .new');
  await expireOnWrite('**/api/docs/drafts/*');
  await Promise.all([
    pSess.waitForResponse((response) => response.status() === 401 && response.request().method() === 'PUT'
      && new URL(response.url()).pathname.startsWith('/api/docs/drafts/')),
    pSess.locator('#post').fill('Brand new draft surviving redirect'),
  ]);
  await pSess.locator('#auth').waitFor({ state: 'visible' });
  assert.equal(await pSess.inputValue('#post'), 'Brand new draft surviving redirect');
  await pSess.click('#signin');
  await pSess.locator('#auth').waitFor({ state: 'hidden' });
  await pSess.waitForFunction(async () => {
    const { docs } = await fetch('/__test/state').then((r) => r.json());
    return Object.entries(docs).some(([path, doc]) => path.startsWith('drafts/') && doc.text === 'Brand new draft surviving redirect');
  });
  await pSess.context().close();
  console.log('adapter 8 (session end preserves unsaved text) ok');

  // 9. Connections section in Guide (MCP, Agents, AI key, Import, Sign out)
  await reset({ ops: draftSeed, ai: null });
  const pConn = await h.open({ wait: '.page', hash: '#guide', allowConsoleError: true });
  await w(pConn, 500);
  await pConn.locator('#conn').scrollIntoViewIfNeeded();
  await w(pConn, 200);
  await snap(pConn, 'connections-light-1440');

  const connText = await pConn.locator('#conn').innerText();
  assert(connText.includes(h.baseUrl + '/mcp'), 'MCP address missing');
  assert(connText.includes('claude mcp add --transport http engager ' + h.baseUrl + '/mcp'), 'claude mcp add line missing');
  assert(connText.includes('Claude Code'), 'connected agent missing');
  assert(connText.includes('dev@engager.local'), 'signed-in email missing');

  // Copy MCP address
  await pConn.locator('#conn [data-a=copyval]').first().click();
  await w(pConn, 150);
  assert.equal(await pConn.evaluate(() => navigator.clipboard.readText()), h.baseUrl + '/mcp');

  assert(connText.includes('Run this once in your terminal'), 'MCP short instruction missing');

  // Race-proof connrem: reload agent list while removing row 1 + rapid second remove must not revive row 1 or wipe row 2
  await reset({
    ops: draftSeed,
    ai: null,
    connections: [
      { id: 'c1', name: 'Agent One', created: '2026-12-20T10:00:00Z', lastUsed: '2026-12-24T09:15:00Z' },
      { id: 'c2', name: 'Agent Two', created: '2026-12-21T10:00:00Z', lastUsed: '2026-12-24T09:20:00Z' },
    ],
  });
  await pConn.reload();
  const firstAgent = pConn.locator('#conn .cagent[data-cid=c1]');
  await firstAgent.evaluate((row) => {
    const animate = row.animate.bind(row);
    row.animate = (...args) => {
      const animation = animate(...args);
      animation.pause();
      return animation;
    };
  });
  // Hold the DELETE and the row's exit animation so both reloads hit their intended state.
  let releaseDelete;
  const deleteGate = new Promise((resolve) => { releaseDelete = resolve; });
  const firstAgentUrl = '**/api/connections/c1';
  await pConn.route(firstAgentUrl, async (route) => {
    await deleteGate;
    await route.continue();
  });
  await Promise.all([
    pConn.waitForRequest((request) => request.method() === 'DELETE' && request.url().endsWith('/api/connections/c1')),
    firstAgent.getByRole('button', { name: 'Remove' }).click(),
  ]);
  await pConn.evaluate(() => loadConnections());
  releaseDelete();
  await pConn.waitForFunction(() => document.querySelector('#conn [data-cid=c1]')?.getAnimations()
    .some((animation) => animation.playState === 'paused'));
  await pConn.evaluate(() => loadConnections());
  await firstAgent.evaluate((row) => row.getAnimations().forEach((animation) => animation.finish()));
  await firstAgent.waitFor({ state: 'detached' });
  await pConn.unroute(firstAgentUrl);
  assert.equal(await pConn.locator('#conn .cagent[data-cid=c1]').count(), 0, 'c1 must not come back on reload');
  assert.equal(await pConn.locator('#conn .cagent[data-cid=c2]').count(), 1, 'c2 must stay intact');

  // Remove remaining agent -> shows empty message
  await pConn.click('[data-a=connrem][data-v=c2]');
  await pConn.getByText('No agents connected.', { exact: true }).waitFor();
  assert.equal((await h.state()).connections.length, 0);

  // Guide has #kguide Proofread key section (no duplicate AI key row in #conn)
  assert.equal(await pConn.locator('#conn .aiform').count(), 0, 'AI key form moved to #kguide');
  assert.equal(await pConn.locator('#kguide #kin').getAttribute('type'), 'password');

  // Show/Hide password toggle works
  await pConn.click('[data-a=kshow]');
  assert.equal(await pConn.locator('#kguide #kin').getAttribute('type'), 'text');
  await pConn.click('[data-a=kshow]');
  assert.equal(await pConn.locator('#kguide #kin').getAttribute('type'), 'password');

  // Invalid AI key shows bad_key error and clears #kin
  await pConn.fill('#kguide #kin', 'sk-ant-bad-key-1234');
  await pConn.click('#kguide #kgo');
  await w(pConn, 350);
  assert.match(await pConn.locator('#kguide #kmsg').innerText(), /does not accept this key/);
  assert.equal(await pConn.inputValue('#kguide #kin'), '', 'key field must be cleared after failed answer');

  // Valid AI key saves without model -> server picks default & returns model list -> select updates model via PUT {model}
  await pConn.fill('#kguide #kin', 'sk-ant-valid-key-4321');
  await pConn.click('#kguide #kgo');
  await w(pConn, 450);
  assert.match(await pConn.locator('#ksaved').innerText(), /Anthropic key ending in 4321/);
  assert.equal(await pConn.locator('#kguide select[data-i=kmodel]').inputValue(), 'claude-sonnet-5-6');
  await pConn.selectOption('#kguide select[data-i=kmodel]', 'claude-opus-5-6');
  await w(pConn, 300);
  assert.equal((await h.state()).ai.model, 'claude-opus-5-6', 'PUT /api/ai/key {model} should update model');
  await pConn.click('[data-v=drafts]');
  await w(pConn, 300);
  assert(await pConn.locator('[data-a=dask]').isVisible(), 'Ask for a change should appear after saving AI key');

  // Replace with invalid key keeps old key intact
  await pConn.click('[data-v=guide]');
  await w(pConn, 400);
  await pConn.click('[data-a=kswap]');
  await pConn.fill('#kguide #kin', 'sk-ant-bad-key-9999');
  await pConn.click('#kguide #kgo');
  await w(pConn, 350);
  assert.equal((await h.state()).ai.hint, '4321', 'failed replace must keep existing key');
  await pConn.click('[data-a=kkeep]');
  await w(pConn, 200);
  assert.match(await pConn.locator('#ksaved').innerText(), /4321/);

  // Remove AI key asks in place first ("Remove this key?"), Keep cancels, Remove deletes without Undo
  await pConn.click('[data-a=kdrop]');
  assert.match(await pConn.locator('#kconf').innerText(), /Remove this key?/);
  await pConn.click('[data-a=kdropno]');
  assert.match(await pConn.locator('#ksaved').innerText(), /4321/);
  await pConn.click('[data-a=kdrop]');
  await pConn.click('[data-a=kdropgo]');
  await w(pConn, 300);
  assert(await pConn.locator('#kguide #kin').isVisible());
  assert.equal((await h.state()).ai, null);
  await pConn.click('[data-v=drafts]');
  await w(pConn, 300);
  assert(!(await pConn.locator('[data-a=dask]').isVisible()), 'Ask for a change should hide after removing AI key');

  // Import prototype export JSON
  await pConn.click('[data-v=guide]');
  await w(pConn, 400);
  const exportPayload = JSON.stringify([
    { path: 'drafts/a1', body: draftSeed[0].body }, // already exists -> kept
    {
      path: 'drafts/imported1',
      body: {
        plat: 'x',
        text: 'Imported from prototype export',
        status: 'draft',
        media: [],
        by: 'me',
        note: '',
        created: '2026-12-25T15:00:00Z',
        updated: '2026-12-25T15:00:00Z',
      },
    },
  ]);
  await pConn.setInputFiles('#impfile', {
    name: 'export.json',
    mimeType: 'application/json',
    buffer: Buffer.from(exportPayload),
  });
  await w(pConn, 500);
  assert.equal(await pConn.locator('#impmsg').innerText(), 'Added 1, kept 1.');
  assert((await h.state()).docs['drafts/imported1'], 'imported doc should be in server state');

  // Dark screenshot of Connections
  const pConnDark = await h.open({ dark: 1, wait: '.page', hash: '#guide', allowConsoleError: true });
  await w(pConnDark, 400);
  await pConnDark.locator('#conn').scrollIntoViewIfNeeded();
  await w(pConnDark, 200);
  await snap(pConnDark, 'connections-dark-1440');

  // Sign out
  await pConn.click('[data-a=signout]');
  await w(pConn, 400);
  assert(await pConn.locator('#auth').isVisible(), 'Sign out should show sign-in screen');
  assert.equal((await h.state()).signedIn, false);
  await pConn.context().close();
  await pConnDark.context().close();
  console.log('adapter 9 (Connections + Import + Sign out) ok');

  // 10. Per-user pending storage isolation & sign-out clearing
  const today = new Date().toISOString().slice(0, 10);
  const userTarget = [
    {
      path: 'targets/u-1',
      body: {
        day: today,
        n: 1,
        plat: 'x',
        name: 'Shared Fixture',
        handle: 'shared',
        role: 'Engineer',
        fol: 500,
        url: 'https://x.com/shared/status/1',
        text: 'Original post text.',
        summary: 'Short summary.',
        why: 'Relevant',
        draft: 'AI draft.',
        mine: null,
        status: 'todo',
      },
    },
  ];
  await h.reset({ useSeed: false, ops: userTarget, user: { name: 'Alice', email: 'alice@engager.local' } });
  const pIso = await h.open({ wait: '.talk', allowConsoleError: true });
  // Alice makes an edit while offline, so it is stored under her scope.
  const isAliceSave = (request) => request.url().endsWith('/api/docs/targets/u-1') && request.method() === 'PATCH'
    && request.postDataJSON()?.reply?.endsWith(' AliceOnly');
  await h.offline(true);
  await Promise.all([
    pIso.waitForResponse((response) => response.status() === 503 && isAliceSave(response.request())),
    pIso.locator('#reply').fill('AI draft. AliceOnly'),
  ]);
  await pIso.waitForFunction(() => pend.has('targets/u-1') && !busy.has('targets/u-1'));
  const aliceKeys = await pIso.evaluate(() => Object.keys(localStorage).filter((k) => k.startsWith('engager:alice@engager.local:')));
  assert(aliceKeys.some((k) => k.includes(':w:targets/u-1')), 'Alice pending write should be scoped to Alice: ' + aliceKeys);
  // End Alice's session (401) before closing/navigating, then sign in as Bob on the same browser context
  await h.offline(false);
  await h.auth(false);
  const isoCtx = pIso.context();
  const [refusedSave] = await Promise.all([
    pIso.waitForResponse((response) => isAliceSave(response.request())),
    pIso.evaluate(() => window.dispatchEvent(new Event('pagehide'))),
  ]);
  assert.equal(refusedSave.status(), 401, 'Alice’s pagehide save must be refused before signing in as Bob');
  await pIso.close();
  // Bob logs in with a session cookie. Any request already sent by Alice still has no cookie.
  await h.reset({ useSeed: false, ops: userTarget, strictAuth: true, signedIn: false, user: { name: 'Bob', email: 'bob@engager.local' } });
  const pBob = await isoCtx.newPage();
  await pBob.goto(h.baseUrl + '/auth/login');
  await pBob.waitForFunction(() => window.engager?.me()?.email === 'bob@engager.local' && ready.size === ALL && !busy.size && !pend.size);
  assert.equal(await pBob.inputValue('#reply'), 'AI draft.', 'Bob must not see Alice pending edit');
  assert.equal((await h.state()).docs['targets/u-1'].reply ?? null, null, 'Bob must not replay Alice pending edit to server');

  // Bob makes an edit and copies, then clicks Sign out -> Bob's localStorage & sessionStorage keys are cleared
  await Promise.all([
    pBob.waitForResponse((response) => response.ok() && response.url().endsWith('/api/docs/targets/u-1')
      && response.request().method() === 'PATCH' && response.request().postDataJSON()?.reply === 'AI draft. BobEdit'),
    pBob.locator('#reply').fill('AI draft. BobEdit'),
  ]);
  const [popIso] = await Promise.all([pBob.context().waitForEvent('page'), pBob.click('#copy')]);
  await popIso.close();
  await pBob.waitForFunction(() => Object.keys(localStorage).some((k) => k.startsWith('engager:bob@engager.local:')));
  await pBob.click('[data-v=guide]');
  await pBob.click('[data-a=signout]');
  await pBob.locator('#auth').waitFor({ state: 'visible' });
  const bobAfter = await pBob.evaluate(() => ({
    ls: Object.keys(localStorage).filter((k) => k.startsWith('engager:bob@engager.local:')),
    ss: Object.keys(sessionStorage).filter((k) => k.startsWith('engager:bob@engager.local:')),
  }));
  assert.deepEqual(bobAfter, { ls: [], ss: [] }, 'Sign out must clear Bob storage keys');
  await pBob.context().close();
  console.log('adapter 10 (per-user storage isolation + sign-out clear) ok');

  // 11. pagehide flushes pending edit with keepalive: true against the real API and survives reload
  await h.reset({ useSeed: false, ops: userTarget });
  const pKa = await h.open({ wait: '.talk' });
  await w(pKa, 400);
  await pKa.evaluate(() => {
    window.__kaCalls = [];
    const origFetch = window.fetch.bind(window);
    window.fetch = (url, opts) => {
      if (String(url).includes('/api/docs/')) window.__kaCalls.push({ url: String(url), method: opts?.method, keepalive: !!opts?.keepalive });
      return origFetch(url, opts);
    };
  });
  await pKa.keyboard.press('Enter');
  await pKa.keyboard.type(' KeepaliveText');
  // Dispatch pagehide BEFORE the 700ms debounce fires
  await pKa.evaluate(() => window.dispatchEvent(new Event('pagehide')));
  await w(pKa, 350);
  const kaCalls = await pKa.evaluate(() => window.__kaCalls);
  assert(kaCalls.some((c) => c.method === 'PATCH' && c.keepalive === true), 'pagehide must send PATCH with keepalive: true, saw: ' + JSON.stringify(kaCalls));
  assert.equal((await h.state()).docs['targets/u-1'].reply, 'AI draft. KeepaliveText');
  await pKa.context().close();
  console.log('adapter 11 (pagehide keepalive flush) ok');

  // 12. PATCH deep-merge, array replacement, jsonb key order with text/summary/mine (list, string, null),
  //     and SSE live change while typing never moves caret or text.
  await h.reset({ useSeed: false, ops: userTarget });
  const pLive = await h.open({ wait: '.talk' });
  await w(pLive, 400);
  // Write a reply, switch to AI's and Use this -> sets mine: ['...'] (array), then edit again -> mine array replaces cleanly
  await pLive.keyboard.press('Enter');
  await pLive.keyboard.type(' V1');
  await w(pLive, 900);
  await pLive.click('#ver [data-v=ai]');
  await w(pLive, 200);
  await pLive.click('#use');
  await w(pLive, 500);
  assert.deepEqual((await h.state()).docs['targets/u-1'].mine, ['AI draft. V1']);
  // Verify jsonb echo on syncNow causes zero DOM mutations
  await pLive.evaluate(() => {
    window.__echoMuts = 0;
    window.__echoMo = new MutationObserver((ms) => { window.__echoMuts += ms.length; });
    window.__echoMo.observe(document.querySelector('#stage'), { childList: true, subtree: true });
  });
  await pLive.evaluate(() => window.engager.syncNow());
  await w(pLive, 300);
  assert.equal(await pLive.evaluate(() => { window.__echoMo.disconnect(); return window.__echoMuts; }), 0, 'jsonb echo with mine array must cause zero DOM mutations');

  // Focus #reply, place caret in the middle, type, and receive an SSE update on the same doc
  await pLive.click('#reply');
  await pLive.keyboard.press('Control+A');
  await pLive.keyboard.type('MiddleCaretHere');
  await pLive.evaluate(() => {
    const r = document.querySelector('#reply');
    r.setSelectionRange(6, 6);
  });
  await h.mutate({ path: 'targets/u-1', op: 'patch', body: { text: 'Updated post body from agent.', summary: 'Updated summary.' } });
  await w(pLive, 400);
  const caretCheck = await pLive.evaluate(() => {
    const r = document.querySelector('#reply');
    return { focused: document.activeElement === r, val: r.value, start: r.selectionStart, end: r.selectionEnd, post: document.querySelector('.post').textContent };
  });
  assert.equal(caretCheck.focused, true, 'SSE update must keep focus on #reply');
  assert.equal(caretCheck.val, 'MiddleCaretHere', 'SSE update must not overwrite user text');
  assert.equal(caretCheck.start, 6, 'SSE update must not move caret start');
  assert.equal(caretCheck.end, 6, 'SSE update must not move caret end');
  assert.equal(caretCheck.post, 'Updated post body from agent.');
  await pLive.context().close();
  console.log('adapter 12 (jsonb same() + mine array + SSE caret preservation) ok');

  console.log('adapter all ok');
} finally {
  await h.end();
}
