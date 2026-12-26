import assert from 'node:assert/strict';
import { createHarness } from './lib.mjs';

const h = await createHarness();
const part = 32 * 1024 * 1024;
async function until(check) {
  const end = Date.now() + 5000;
  while (!(await check())) {
    assert(Date.now() < end, 'Timed out waiting for the upload');
    await new Promise(resolve => setTimeout(resolve, 10));
  }
}
try {
  await h.reset({ ops: [{
    path: 'drafts/movie',
    body: {
      plat: 'x', status: 'draft', text: 'A generated video sample.', by: 'me',
      media: [{ id: 'existing-clip', name: 'previous.mp4', type: 'video/mp4' }],
    },
  }] });
  const page = await h.open({ wait: '.write', hash: '#drafts' });
  const existing = page.locator('#media video[aria-label="previous.mp4"]');
  await existing.evaluate(el => el.setAttribute('data-test-kept', 'yes'));
  await page.clock.install();
  await page.evaluate(() => {
    const schedule = window.setTimeout;
    window.uploadRetryDelays = [];
    window.setTimeout = (fn, delay, ...args) => {
      if ([1000, 2000, 4000, 8000, 15000, 30000].includes(delay)) window.uploadRetryDelays.push(delay);
      return schedule(fn, delay, ...args);
    };
  });
  const delays = () => page.evaluate(() => window.uploadRetryDelays.slice());
  const calls = [];
  const heads = [408, 429, 503, 503, 503];
  let permanent = false;
  await page.route(url => url.pathname === '/upload', async route => {
    const request = route.request();
    calls.push([request.method(), request.headers()['upload-offset']]);
    if (permanent) {
      await route.fulfill({ status: 409, json: { error: 'draft_closed', message: 'That draft is no longer open.' } });
      return;
    }
    if (calls.length === 1 && request.method() === 'PATCH') {
      const response = await route.fetch();
      assert.equal(response.status(), 204);
      // The server received the first part, but its response never reached the page.
      await route.abort();
      return;
    }
    if (request.method() === 'HEAD' && heads.length) {
      await route.fulfill({ status: heads.shift() });
      return;
    }
    await route.continue();
  });
  const data = Buffer.alloc(part + 32);
  data.write('0000ftypisom');
  const file = { name: 'movie.mp4', mimeType: 'video/mp4', buffer: data };
  const saved = page.waitForResponse(r => r.url().endsWith('/api/docs/drafts/movie') && r.request().method() === 'PATCH' && r.ok());
  await page.setInputFiles('#file', file);
  const expected = [1000, 2000, 4000, 8000, 15000, 30000];
  for (const [i, wait] of expected.entries()) {
    await until(async () => (await delays()).includes(wait));
    assert.equal(calls.length, i + 1);
    if (i === 0) {
      await page.locator('#post').fill('Edited while uploading.');
      assert.equal(await existing.getAttribute('data-test-kept'), 'yes');
    }
    if (i === expected.length - 1) {
      await page.evaluate(() => window.dispatchEvent(new Event('online')));
    } else {
      await page.clock.fastForward(wait);
    }
  }
  await until(() => page.locator('#media video[aria-label="movie.mp4"]').count());
  assert.deepEqual(calls, [['PATCH', '0'], ...Array.from({ length: 6 }, () => ['HEAD', undefined]), ['PATCH', String(part)]]);
  assert.deepEqual(await delays(), expected);
  assert.equal(await existing.getAttribute('data-test-kept'), 'yes');
  await saved;
  await until(async () => (await h.state()).docs['drafts/movie'].media.length === 2);

  permanent = true;
  await page.setInputFiles('#file', file);
  await until(async () => (await page.locator('#toast').innerText()).includes('That draft is no longer open.'));
  await page.clock.fastForward(120000);
  assert.deepEqual(calls.slice(-2), [['PATCH', String(part)], ['PATCH', '0']]);
  assert.equal(await existing.getAttribute('data-test-kept'), 'yes');
  assert.deepEqual(await delays(), expected);
  console.log('media browser backoff, online resume, permanent refusal and video preservation ok');
} finally {
  await h.end();
}
