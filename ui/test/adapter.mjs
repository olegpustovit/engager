import assert from 'assert';
import fs from 'fs';
import path from 'path';
import { createHarness, w } from './lib.mjs';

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

try {
  // 1. Single GET /api/sync?since=0 fills all 5 snapshots + strict CSP header
  await h.reset({ ops: draftSeed, ai: AI });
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
  const syncUrls = [];
  const p2 = await h.open({ wait: '.talk' });
  p2.on('request', (req) => {
    if (req.url().includes('/api/sync')) syncUrls.push(new URL(req.url()).search);
  });
  await w(p2, 400);

  // Tab 1 marks first post replied -> Tab 2 updates count and queue row
  const beforeCount = await p2.locator('#count .now').innerText();
  await p1.keyboard.press('d');
  await w(p2, 600);
  const afterCount = await p2.locator('#count .now').innerText();
  assert.equal(Number(afterCount), Number(beforeCount) - 1, 'Tab 2 count should decrement after Tab 1 reply');
  assert(syncUrls.some((q) => /since=[1-9]/.test(q)), 'Tab 2 should use delta sync (since > 0), saw: ' + syncUrls.join(', '));

  // Tab 1 creates a draft -> Tab 2 sees it in Drafts
  await p1.click('[data-v=drafts]');
  await p2.click('[data-v=drafts]');
  await w(p1, 300);
  await p1.click('#dl .new');
  await p1.keyboard.insertText('Shared across two tabs');
  await w(p2, 900);
  assert(await p2.locator('#dl .r', { hasText: 'Shared across two tabs' }).isVisible(), 'Tab 2 should see new draft from Tab 1');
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
  await h.reset({ ops: draftSeed, ai: AI });
  const pOff = await h.open({ wait: '.talk', allowConsoleError: true });
  await w(pOff, 300);
  await h.fail([
    { match: 'PATCH /api/docs/targets/', status: 503, error: 'unavailable', message: 'Offline' },
    { match: 'PATCH /api/docs/targets/', status: 429, error: 'resource_exhausted', message: 'Busy' },
  ]);
  await pOff.keyboard.press('e');
  await pOff.keyboard.type(' OfflineEdit');
  await w(pOff, 1100);
  assert.equal(await pOff.locator('#save').innerText(), 'Not saved yet. Trying again.');
  assert(await pOff.locator('#save.on').isVisible());
  // Wait for first retry (3s -> hits 429 resource_exhausted -> retries again) and second retry (3s -> succeeds)
  await w(pOff, 6800);
  assert(!(await pOff.locator('#save').evaluate((e) => e.classList.contains('on'))), '#save should clear after retry succeeds');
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

  // 6. Error code mapping on /api/ai (429 rate_limited, 409 no_key -> not_granted, abort -> cancelled)
  await h.reset({ ops: draftSeed, ai: AI });
  const pAi = await h.open({ wait: '.write', hash: '#drafts', allowConsoleError: true });
  await w(pAi, 300);
  await h.ai({ delayMs: 20, status: 429, error: 'rate_limited', message: 'Too many requests.' });
  await pAi.click('text=Proofread');
  await w(pAi, 300);
  assert.equal(await pAi.locator('#toast').innerText(), 'Too many requests. Try again in a minute.');

  await h.ai({ delayMs: 800, status: 200 });
  await pAi.click('text=Proofread');
  await w(pAi, 150);
  await pAi.click('[data-a=dstop]');
  await w(pAi, 200);
  assert.equal(await pAi.inputValue('#post'), 'It was a eror here.\n\nSecond line.');

  await h.ai({ delayMs: 20, status: 409, error: 'no_key', message: 'No key.' });
  await pAi.click('text=Proofread');
  await w(pAi, 300);
  assert.equal(await pAi.locator('#toast').innerText(), 'Add an AI key in Guide to use this.');
  assert(!(await pAi.locator('[data-a=dproof]').isVisible()), 'Proofread button should hide when not_granted');
  await pAi.context().close();
  console.log('adapter 6 (AI error code mapping) ok');

  // 7. Initial 401 sign-in screen + sign-in flow
  await h.reset({ signedIn: false, ai: null });
  const pAuth = await h.open({ wait: '#auth:not([hidden])', allowConsoleError: true });
  await w(pAuth, 400);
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
  await pAuth.waitForSelector('.talk', { timeout: 10000 });
  assert(await pAuth.locator('#auth').isHidden());
  await pAuth.context().close();
  console.log('adapter 7 (401 sign-in screen) ok');

  // 8. Session end mid-edit preserves unsaved text (both in-place AND across /auth/login redirect!)
  await h.reset({ ops: draftSeed, ai: AI });
  const pSess = await h.open({ wait: '.talk', allowConsoleError: true });
  await w(pSess, 300);
  await pSess.keyboard.press('e');
  await pSess.keyboard.type(' UnsavedBefore401');
  // Expire session BEFORE debounce flush fires
  await h.auth(false);
  await w(pSess, 1000);
  assert(await pSess.locator('#auth').isVisible(), 'sign-in overlay should show on 401');
  // Unsaved text is STILL in #reply underneath!
  assert((await pSess.inputValue('#reply')).endsWith(' UnsavedBefore401'), '#reply text must survive session end');

  // Test A: in-place recovery (e.g. signed in via another tab)
  await h.auth(true);
  await pSess.evaluate(() => window.engager.checkAuth());
  await w(pSess, 600);
  assert(await pSess.locator('#auth').isHidden(), 'sign-in overlay should hide on recovery');
  assert((await pSess.inputValue('#reply')).endsWith(' UnsavedBefore401'));
  const savedInPlace = Object.values((await h.state()).docs).find((d) => d.reply?.endsWith(' UnsavedBefore401'));
  assert(savedInPlace, 'unsaved reply should flush to server after in-place recovery');

  // Test B: full /auth/login redirect recovery on a brand-new draft!
  await pSess.click('[data-v=drafts]');
  await w(pSess, 300);
  await pSess.click('#dl .new');
  await h.auth(false);
  await pSess.keyboard.insertText('Brand new draft surviving redirect');
  await w(pSess, 900);
  assert(await pSess.locator('#auth').isVisible(), 'sign-in overlay should show when new draft PUT gets 401');
  assert.equal(await pSess.inputValue('#post'), 'Brand new draft surviving redirect');
  await pSess.click('#signin');
  await pSess.waitForSelector('.write, .talk', { timeout: 10000 });
  await w(pSess, 800);
  const savedAfterRedirect = Object.values((await h.state()).docs).find(
    (d) => d.text === 'Brand new draft surviving redirect',
  );
  assert(savedAfterRedirect, 'unsaved new draft should survive /auth/login redirect and save');
  await pSess.context().close();
  console.log('adapter 8 (session end preserves unsaved text) ok');

  // 9. Connections section in Guide (MCP, Agents, AI key, Import, Sign out)
  await h.reset({ ops: draftSeed, ai: null });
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
  await h.reset({
    ops: draftSeed,
    ai: null,
    connections: [
      { id: 'c1', name: 'Agent One', created: '2026-12-20T10:00:00Z', lastUsed: '2026-12-24T09:15:00Z' },
      { id: 'c2', name: 'Agent Two', created: '2026-12-21T10:00:00Z', lastUsed: '2026-12-24T09:20:00Z' },
    ],
  });
  await pConn.reload();
  await pConn.waitForSelector('#conn .cagent', { timeout: 10000 });
  // Delay DELETE /api/connections/c1 so loadConnections() runs while DELETE is in flight AND during the 220ms fade-out
  await pConn.route('**/api/connections/c1', async (route) => {
    await new Promise((r) => setTimeout(r, 120));
    await route.continue();
  });
  await pConn.click('[data-a=connrem][data-v=c1]');
  await w(pConn, 40);
  // Trigger a concurrent reload of connections while c1 delete is in flight
  await pConn.evaluate(() => loadConnections());
  await w(pConn, 120);
  // Trigger another reload while c1 row is mid-fade-out
  await pConn.evaluate(() => loadConnections());
  await w(pConn, 350);
  await pConn.unroute('**/api/connections/c1');
  assert.equal(await pConn.locator('#conn .cagent[data-cid=c1]').count(), 0, 'c1 must not come back on reload');
  assert.equal(await pConn.locator('#conn .cagent[data-cid=c2]').count(), 1, 'c2 must stay intact');

  // Remove remaining agent -> shows empty message
  await pConn.click('[data-a=connrem][data-v=c2]');
  await w(pConn, 400);
  assert((await pConn.locator('#conn').innerText()).includes('No agents connected.'));
  assert.equal((await h.state()).connections.length, 0);

  // AI key form has ONLY provider, key, Save (no model text input)
  assert.equal(await pConn.locator('.aiform input[name=model]').count(), 0, 'model input should not be in add-key form');

  // Invalid AI key shows error
  await pConn.fill('.aiform input[name=key]', 'sk-bad-key-1234');
  await pConn.click('.aiform button[type=submit]');
  await w(pConn, 300);
  assert((await pConn.locator('#aierr').innerText()).includes('rejected'));

  // Valid AI key saves without model -> server picks default & returns model list -> quiet select updates model via PUT {model}
  await pConn.fill('.aiform input[name=key]', 'sk-ant-valid-key-4321');
  await pConn.click('.aiform button[type=submit]');
  await w(pConn, 450);
  assert((await pConn.locator('#conn').innerText()).includes('••••4321'));
  assert.equal(await pConn.locator('#conn select.msel').inputValue(), 'claude-sonnet-5-6');
  await pConn.selectOption('#conn select.msel', 'claude-opus-5-6');
  await w(pConn, 300);
  assert.equal((await h.state()).ai.model, 'claude-opus-5-6', 'PUT /api/ai/key {model} should update model');
  await pConn.click('[data-v=drafts]');
  await w(pConn, 300);
  assert(await pConn.locator('[data-a=dproof]').isVisible(), 'Proofread should appear after saving AI key');

  // Remove AI key hides Proofread in Drafts
  await pConn.click('[data-v=guide]');
  await w(pConn, 400);
  await pConn.click('[data-a=airem]');
  await w(pConn, 300);
  assert(await pConn.locator('.aiform').isVisible());
  await pConn.click('[data-v=drafts]');
  await w(pConn, 300);
  assert(!(await pConn.locator('[data-a=dproof]').isVisible()), 'Proofread should hide after removing AI key');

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
  console.log('adapter 9 (Connections + Import + Sign out) ok');

  console.log('adapter all ok');
} finally {
  await h.end();
}
