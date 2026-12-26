import assert from 'node:assert/strict';
import { createHarness } from './lib.mjs';

const h = await createHarness();
const part = 32 * 1024 * 1024;
try {
  await h.reset({ ops: [{
    path: 'drafts/movie',
    body: { plat: 'x', status: 'draft', text: 'A generated video sample.', media: [], by: 'me' },
  }] });
  const page = await h.open({ wait: '.write', hash: '#drafts' });
  const calls = [];
  await page.route(url => url.pathname === "/upload", async route => {
    const request = route.request();
    calls.push([request.method(), request.headers()['upload-offset']]);
    if (calls.length === 1 && request.method() === 'PATCH') {
      const response = await route.fetch();
      assert.equal(response.status(), 204);
      // The server received the first part, but its response never reached the page.
      await route.abort();
      return;
    }
    await route.continue();
  });
  const data = Buffer.alloc(part + 32);
  data.write('0000ftypisom');
  const saved = page.waitForResponse(r => r.url().endsWith('/api/docs/drafts/movie') && r.request().method() === 'PATCH' && r.ok());
  await page.setInputFiles('#file', { name: 'movie.mp4', mimeType: 'video/mp4', buffer: data });
  await page.waitForSelector('#media video[aria-label="movie.mp4"]');
  assert.deepEqual(calls, [['PATCH', '0'], ['HEAD', undefined], ['PATCH', String(part)]]);
  await saved;
  const draft = (await h.state()).docs['drafts/movie'];
  assert.equal(draft.media.length, 1);
  assert.equal(draft.media[0].name, 'movie.mp4');
  console.log('media browser resume ok');
} finally {
  await h.end();
}
