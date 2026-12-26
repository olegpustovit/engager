// Visual parity test: opens prototype/app (with its mock) and the new page on the exact same data,
// and compares screenshots of Replies, Drafts, Posts and Guide in light & dark at
// 1440x900, 390x844, and 360x700 with reduced motion and canvases masked.
import assert from 'assert';
import fs from 'fs';
import http from 'http';
import path from 'path';
import { createHarness, loadFixture, REPO_DIR, UI_DIR, w } from './lib.mjs';

const protoDir = path.join(REPO_DIR, 'prototype', 'app');
const shotDir = process.env.PARITY_DIR || '/tmp/engager-parity';
fs.mkdirSync(shotDir, { recursive: true });

const { ops, DAY } = loadFixture();
const learnSeed = JSON.parse(fs.readFileSync(path.join(REPO_DIR, 'prototype/test/drafts.json'), 'utf8').replaceAll('$DAY', DAY));

const draftSeed = [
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

// Prototype's exact mock from prototype/test/test.mjs
const protoMock = (allOps) => {
  const D = new Map(allOps.map((o) => [o.path, o.body])), subs = [];
  const mg = (a, b) => {
    for (const k in b) a[k] = b[k] && typeof b[k] === 'object' && !Array.isArray(b[k]) ? mg({ ...(a[k] || {}) }, b[k]) : b[k];
    return a;
  };
  const fire = () => subs.forEach((f) => f());
  const doc = (p) => ({
    async set(b) { D.set(p, JSON.parse(JSON.stringify(b))); fire(); },
    async update(b) { D.set(p, mg({ ...D.get(p) }, b)); fire(); },
    async delete() { D.delete(p); fire(); },
    onSnapshot(f) { const g = () => f({ exists: D.has(p), data: () => D.get(p) }); subs.push(g); setTimeout(g, 5); },
  });
  const col = (c) => ({
    limit() { return this; },
    onSnapshot(f) {
      const g = () => f({ docs: [...D].filter(([p]) => p.startsWith(c + '/')).map(([p, b]) => ({ id: p.split('/')[1], data: () => b })) });
      subs.push(g);
      setTimeout(g, 5);
    },
  });
  const sample = { async json() { return {}; } };
  const assets = { async upload(f) { return { id: 'b0', contentType: f.type }; }, async delete() {} };
  localStorage.setItem('engager:ai', JSON.stringify({ provider: 'anthropic', model: 'claude-sonnet-5-6', hint: 'test' }));
  window.claude = {
    use: async (n) => (n === 'db' ? { doc, collection: col } : n === 'sample' ? sample : n === 'assets' ? assets : n === 'downloads' ? { save: async () => {} } : null),
  };
};

// Serve prototype/app on an ephemeral port (including self-hosted woff2)
const protoSrv = http.createServer((q, r) => {
  const u = q.url === '/' ? 'index.html' : q.url.split('?')[0].replace(/^\//, '');
  const f = path.join(protoDir, u);
  if (!fs.existsSync(f)) { r.writeHead(404); return r.end(); }
  r.writeHead(200, {
    'content-type': f.endsWith('.css') ? 'text/css' : f.endsWith('.js') ? 'text/javascript' : f.endsWith('.woff2') ? 'font/woff2' : 'text/html; charset=utf-8',
  });
  r.end(fs.readFileSync(f));
});
await new Promise((res) => protoSrv.listen(0, '127.0.0.1', res));
const protoUrl = 'http://127.0.0.1:' + protoSrv.address().port;

const h = await createHarness();
const AI = { provider: 'anthropic', model: 'claude-sonnet-5-6', hint: 'test' };

// Helper page to compare two PNG buffers pixel-by-pixel via Canvas2D inside Chromium
const cmpCtx = await h.browser.newContext();
const cmpPage = await cmpCtx.newPage();

async function diffPngs(bufA, bufB, outDiffPath) {
  const b64A = bufA.toString('base64');
  const b64B = bufB.toString('base64');
  const res = await cmpPage.evaluate(async ([a64, b64]) => {
    const load = (src) => new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = rej; i.src = src; });
    const [ia, ib] = await Promise.all([load('data:image/png;base64,' + a64), load('data:image/png;base64,' + b64)]);
    const W = Math.max(ia.width, ib.width), H = Math.max(ia.height, ib.height);
    const mk = (img) => { const c = document.createElement('canvas'); c.width = W; c.height = H; const x = c.getContext('2d'); x.drawImage(img, 0, 0); return x.getImageData(0, 0, W, H).data; };
    const da = mk(ia), db = mk(ib);
    const out = document.createElement('canvas'); out.width = W; out.height = H;
    const ox = out.getContext('2d');
    const od = ox.createImageData(W, H);
    let diffPx = 0, diffNoScroll = 0;
    let maxDelta = 0;
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        const i = (y * W + x) * 4;
        const d = Math.max(Math.abs(da[i] - db[i]), Math.abs(da[i + 1] - db[i + 1]), Math.abs(da[i + 2] - db[i + 2]), Math.abs(da[i + 3] - db[i + 3]));
        if (d > maxDelta) maxDelta = d;
        if (d > 2) {
          diffPx++;
          if (x < W - 12) diffNoScroll++;
          od.data[i] = 255; od.data[i + 1] = 0; od.data[i + 2] = 90; od.data[i + 3] = 255;
        } else {
          od.data[i] = da[i]; od.data[i + 1] = da[i + 1]; od.data[i + 2] = da[i + 2]; od.data[i + 3] = 70;
        }
      }
    }
    ox.putImageData(od, 0, 0);
    return { W, H, total: W * H, diffPx, diffNoScroll, maxDelta, diffB64: out.toDataURL('image/png').split(',')[1] };
  }, [b64A, b64B]);
  if (res.diffPx > 0 && outDiffPath) {
    fs.writeFileSync(outDiffPath, Buffer.from(res.diffB64, 'base64'));
  }
  return res;
}

const VIEWS = [
  { name: 'replies', hash: '#replies', wait: '.talk' },
  { name: 'drafts', hash: '#drafts', wait: '.write, #dl' },
  { name: 'posts', hash: '#posts', wait: '.page #plist' },
  { name: 'guide', hash: '#guide', wait: '.page .line' },
  // the AI's version of a post, what is different, and why it was changed
  { name: 'learn-ai', hash: '#drafts', wait: '.write, #dl', id: 'n2', press: '#dver [data-v=ai]' },
  { name: 'learn-changes', hash: '#drafts', wait: '.write, #dl', id: 'n2', press: '#dcmp' },
  { name: 'learn-why', hash: '#drafts', wait: '.write, #dl', id: 'n2', press: '#dwhy' },
];
const THEMES = [{ name: 'light', dark: false }, { name: 'dark', dark: true }];
const SIZES = [
  { name: '1440x900', w: 1440, h: 900 },
  { name: '1280x720', w: 1280, h: 720 },
  { name: '390x844', w: 390, h: 844 },
  { name: '360x700', w: 360, h: 700 },
];

// Check fonts loaded on prototype via same Mona Sans v4 woff2 (fallback if Google Fonts blocked)
const latinWoff2 = fs.readFileSync(path.join(UI_DIR, 'fonts/mona-sans-latin.woff2'));
const extWoff2 = fs.readFileSync(path.join(UI_DIR, 'fonts/mona-sans-latin-ext.woff2'));

const summary = [];
const failures = [];

try {
  await h.reset({ useSeed: false, ops: [...ops, ...draftSeed, ...learnSeed], ai: AI });

  for (const size of SIZES) {
    for (const theme of THEMES) {
      // Open prototype context
      const pCtx = await h.browser.newContext({
        viewport: { width: size.w, height: size.h },
        reducedMotion: 'reduce',
        colorScheme: theme.dark ? 'dark' : 'light',
      });
      await pCtx.route(/fonts\.gstatic\.com.*5TRA\.woff2/, (r) => r.fulfill({ contentType: 'font/woff2', body: latinWoff2 }));
      await pCtx.route(/fonts\.gstatic\.com.*6zRAW_0\.woff2/, (r) => r.fulfill({ contentType: 'font/woff2', body: extWoff2 }));
      await pCtx.addInitScript(protoMock, [...ops, ...draftSeed, ...learnSeed]);

      // Open new page context
      const nCtx = await h.browser.newContext({
        viewport: { width: size.w, height: size.h },
        reducedMotion: 'reduce',
        colorScheme: theme.dark ? 'dark' : 'light',
      });

      for (const view of VIEWS) {
        const pPage = await pCtx.newPage();
        const nPage = await nCtx.newPage();
        nPage.on('pageerror', (e) => failures.push('PAGEERR: ' + e.message));
        nPage.on('request', (req) => {
          const u = req.url();
          if (/^https?:\/\//.test(u) && !u.startsWith(h.baseUrl)) {
            failures.push('EXTERNAL_REQ: ' + u);
          }
        });

        await pPage.goto(protoUrl + '/' + view.hash);
        await pPage.waitForSelector(view.wait, { timeout: 10000 });
        await pPage.evaluate(() => document.fonts.ready);
        await w(pPage, 250);

        await nPage.goto(h.baseUrl + '/' + view.hash);
        await nPage.waitForSelector(view.wait, { timeout: 10000 });
        await nPage.evaluate(() => document.fonts.ready);
        await w(nPage, 250);

        if (view.press) {
          for (const x of [pPage, nPage]) {
            await x.evaluate((id) => { pick(id); document.activeElement.blur() }, view.id);
            await x.evaluate((q) => document.querySelector(q).click(), view.press);
            await w(x, 250);
          }
        }

        // Make sure Mona Sans actually loaded on the new page
        const fontLoaded = await nPage.evaluate(() => [...document.fonts].some((f) => f.family.includes('Mona Sans') && f.status === 'loaded'));
        assert(fontLoaded, 'Self-hosted Mona Sans failed to load on ' + view.name);

        const tag = `${view.name}-${theme.name}-${size.name}`;
        const pBuf = await pPage.screenshot({ mask: [pPage.locator('canvas')], path: path.join(shotDir, tag + '-proto.png') });
        const nBuf = await nPage.screenshot({ mask: [nPage.locator('canvas')], path: path.join(shotDir, tag + '-new.png') });
        const d = await diffPngs(pBuf, nBuf, path.join(shotDir, tag + '-diff.png'));
        const pct = ((d.diffNoScroll / d.total) * 100).toFixed(4);
        summary.push({ tag, diffPx: d.diffPx, diffNoScroll: d.diffNoScroll, pct: pct + '%', maxDelta: d.maxDelta });

        // Guide may differ only in the right-edge scrollbar thumb (within last 12px) because Connections sits at the bottom.
        // Everything outside the scrollbar must have 0.00% pixel difference (allow <= 0.05% for minor anti-aliasing).
        const maxAllowed = Math.floor(d.total * 0.0005);
        if (d.diffNoScroll > maxAllowed) {
          failures.push(`${tag}: ${d.diffNoScroll} pixels differ (${pct}%), maxDelta=${d.maxDelta}`);
        }
        await pPage.close();
        await nPage.close();
      }

      await pCtx.close();
      await nCtx.close();
    }
  }

  for (const s of summary) {
    console.log(`parity ${s.tag.padEnd(26)} diff=${String(s.diffPx).padStart(5)} (content=${String(s.diffNoScroll).padStart(5)}, ${s.pct})`);
  }
  assert.equal(failures.length, 0, 'Parity failures:\n' + failures.join('\n'));
  console.log(`parity all ${summary.length} pairs ok (screenshots in ${shotDir})`);
} finally {
  await cmpCtx.close().catch(() => {});
  protoSrv.close();
  await h.end();
}
