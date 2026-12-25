// Motion & WebGL parity test: runs with reducedMotion:'no-preference' and unmasked canvases,
// compares prototype/app vs the new page across every interactive action, save delays (30ms & 400ms),
// WebGL canvas rendering & idle behavior, reduced motion, frame times, and new-part animations.
import assert from 'assert';
import fs from 'fs';
import http from 'http';
import path from 'path';
import { createHarness, findSeedFile, REPO_DIR, UI_DIR, w } from './lib.mjs';

const protoDir = path.join(REPO_DIR, 'prototype', 'app');
const seedFile = findSeedFile();
const ops = JSON.parse(fs.readFileSync(seedFile, 'utf8'));

const draftSeed = [
  {
    path: 'drafts/a1',
    body: {
      plat: 'x',
      text: 'It was a eror here.\n\nSecond line for testing.',
      status: 'draft',
      media: [],
      by: 'agent',
      note: 'Draft note.',
      created: '2026-12-24T10:00:00Z',
      updated: '2026-12-24T10:00:00Z',
    },
  },
  {
    path: 'drafts/a2',
    body: {
      plat: 'linkedin',
      text: 'Second draft for testing navigation and motion.',
      status: 'draft',
      media: [],
      by: 'agent',
      note: '',
      created: '2026-12-24T09:00:00Z',
      updated: '2026-12-24T09:00:00Z',
    },
  },
];

// Prototype mock (with configurable save delay to match prototype/test/test.mjs)
const protoMock = (allOps) => {
  const D = new Map(allOps.map((o) => [o.path, o.body])), subs = [];
  const mg = (a, b) => {
    for (const k in b) a[k] = b[k] && typeof b[k] === 'object' && !Array.isArray(b[k]) ? mg({ ...(a[k] || {}) }, b[k]) : b[k];
    return a;
  };
  const fire = () => subs.forEach((f) => f());
  window.__D = D;
  window.__fire = fire;
  const doc = (p) => ({
    async set(b) { await new Promise((r) => setTimeout(r, 30)); D.set(p, JSON.parse(JSON.stringify(b))); fire(); },
    async update(b) { await new Promise((r) => setTimeout(r, 30)); D.set(p, mg({ ...D.get(p) }, b)); fire(); },
    async delete() { await new Promise((r) => setTimeout(r, 30)); D.delete(p); fire(); },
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
  const fail = (c) => Object.assign(new Error(c), { code: c });
  const sample = {
    async json(q, o) {
      await new Promise((r, j) => {
        const t = setTimeout(r, 260);
        o?.signal?.addEventListener('abort', () => { clearTimeout(t); j(fail('cancelled')); });
      });
      if (q.includes('"lines"')) {
        const ls = JSON.parse(q.slice(q.lastIndexOf('\n\n') + 2));
        return { lines: ls.map((l) => l.replace('a eror', 'an error')) };
      }
      return { text: 'Short rewritten post.' };
    },
  };
  const assets = { async upload(f) { return { id: 'b0', contentType: f.type }; }, async delete() {} };
  window.claude = {
    use: async (n) => (n === 'db' ? { doc, collection: col } : n === 'sample' ? sample : n === 'assets' ? assets : n === 'downloads' ? { save: async () => {} } : null),
  };
};

// Instrumentation injected BEFORE page scripts run:
// - wraps Element.prototype.animate (records target, keyframes, duration, easing, delay, fill, finish/cancel)
// - listens to transitionrun / transitionend / transitioncancel / animationstart / animationend / animationcancel
// - wraps requestAnimationFrame (counts callbacks + measures frame times)
// - wraps WebGL2RenderingContext.prototype.drawArrays (counts per-canvas draws)
const instrument = () => {
  const rec = {
    waapi: [],
    css: [],
    rafCalls: 0,
    frameTimes: [],
    draws: { bloom: 0, gel: 0, other: 0 },
    lastRaf: 0,
    measuringFrames: false,
  };
  window.__M = rec;

  const tagOf = (el) => {
    if (!el || el.nodeType !== 1) return '?';
    if (el.id) return '#' + el.id;
    const cls = typeof el.className === 'string'
      ? el.className.trim().split(/\s+/).filter(Boolean).slice(0, 4).join('.')
      : (el.className?.baseVal || '').trim().split(/\s+/).filter(Boolean).slice(0, 4).join('.');
    const base = el.tagName.toLowerCase() + (cls ? '.' + cls : '');
    const p = el.parentElement;
    if (p && p.id && !cls) return '#' + p.id + '>' + base;
    if (p && p.classList?.contains('them')) return '.them>' + base;
    if (p && p.classList?.contains('page')) return '.page>' + base;
    if (p && p.classList?.contains('acts')) return '.acts>' + base;
    if (p && p.classList?.contains('chips')) return '.chips>' + base;
    return base;
  };

  const origAnimate = Element.prototype.animate;
  Element.prototype.animate = function (keyframes, options) {
    const anim = origAnimate.call(this, keyframes, options);
    const o = typeof options === 'number' ? { duration: options } : (options || {});
    const kfs = Array.isArray(keyframes) ? keyframes.map((k) => ({ ...k })) : keyframes;
    const entry = {
      target: tagOf(this),
      keyframes: kfs,
      duration: Number(o.duration ?? 0),
      easing: String(o.easing ?? 'linear'),
      delay: Number(o.delay ?? 0),
      fill: String(o.fill ?? 'none'),
      startedAt: performance.now(),
      state: 'running',
      endedAt: null,
    };
    rec.waapi.push(entry);
    anim.finished.then(
      () => { entry.state = 'finished'; entry.endedAt = performance.now(); },
      () => { entry.state = 'cancelled'; entry.endedAt = performance.now(); },
    );
    return anim;
  };

  for (const ev of ['transitionrun', 'transitionend', 'transitioncancel', 'animationstart', 'animationend', 'animationcancel']) {
    document.addEventListener(ev, (e) => {
      rec.css.push({
        type: ev,
        target: tagOf(e.target),
        name: e.propertyName || e.animationName || '',
        t: performance.now(),
      });
    }, true);
  }

  const origRaf = window.requestAnimationFrame.bind(window);
  window.requestAnimationFrame = (cb) => {
    rec.rafCalls++;
    return origRaf((ts) => {
      if (rec.measuringFrames) {
        if (rec.lastRaf > 0) rec.frameTimes.push(ts - rec.lastRaf);
        rec.lastRaf = ts;
      }
      return cb(ts);
    });
  };

  if (window.WebGL2RenderingContext) {
    const origDraw = WebGL2RenderingContext.prototype.drawArrays;
    WebGL2RenderingContext.prototype.drawArrays = function (...args) {
      const c = this.canvas;
      if (c?.id === 'bloom') rec.draws.bloom++;
      else if (c?.closest?.('.gel')) rec.draws.gel++;
      else rec.draws.other++;
      return origDraw.apply(this, args);
    };
  }

  window.__resetM = () => {
    rec.waapi.length = 0;
    rec.css.length = 0;
    rec.rafCalls = 0;
    rec.draws.bloom = 0;
    rec.draws.gel = 0;
    rec.draws.other = 0;
  };
  window.__startFrames = () => { rec.frameTimes.length = 0; rec.lastRaf = 0; rec.measuringFrames = true; };
  window.__stopFrames = () => { rec.measuringFrames = false; return rec.frameTimes.slice(); };
};

// Targets whose keyframes contain coordinates/sizes measured from layout (getBoundingClientRect / offsetLeft / SVG y).
// Everything else uses exact numeric comparison (tolerance = 0).
function isLayoutTarget(target) {
  return (
    target === '#flower' ||
    target === '#pill' ||
    target === '#navi' ||
    target.startsWith('div.drop') ||
    target.startsWith('circle.o')
  );
}

// Compare two keyframe property values numerically:
// - exact for fixed values (all non-layout targets, %, opacity, offset, easing, fill, etc.)
// - small tolerance (<= 3px, <= 0.05 rad/scale) ONLY for layout-measured targets
function comparePropVal(target, prop, a, b) {
  if (a === b) return null;
  if (typeof a === 'number' && typeof b === 'number') {
    const tol = isLayoutTarget(target) && prop === 'offset' ? 0.001 : 0.001;
    return Math.abs(a - b) <= tol ? null : `${prop}: proto=${a} new=${b}`;
  }
  if (typeof a !== 'string' || typeof b !== 'string') {
    return `${prop}: proto=${JSON.stringify(a)} new=${JSON.stringify(b)}`;
  }
  const numRe = /-?\d+(?:\.\d+)?(?:px|rad|%)?/g;
  const litA = a.replace(numRe, '#');
  const litB = b.replace(numRe, '#');
  if (litA !== litB) {
    return `${prop} structure: proto="${a}" new="${b}"`;
  }
  const toksA = a.match(numRe) || [];
  const toksB = b.match(numRe) || [];
  if (toksA.length !== toksB.length) {
    return `${prop} tokens: proto="${a}" new="${b}"`;
  }
  const layout = isLayoutTarget(target);
  for (let i = 0; i < toksA.length; i++) {
    const unitA = toksA[i].replace(/^-?\d+(?:\.\d+)?/, '');
    const unitB = toksB[i].replace(/^-?\d+(?:\.\d+)?/, '');
    if (unitA !== unitB) return `${prop} unit: proto="${toksA[i]}" new="${toksB[i]}"`;
    const nA = parseFloat(toksA[i]);
    const nB = parseFloat(toksB[i]);
    let tol = 0.001; // exact for fixed values
    if (layout) {
      if (unitA === 'px') tol = 3.0;
      else if (unitA === 'rad') tol = 0.05;
      else if (unitA === '' && prop === 'transform') tol = 0.05; // scale(x, y) on #flower / .drop
    }
    if (Math.abs(nA - nB) > tol) {
      return `${prop} value: proto="${a}" new="${b}" (|${nA}-${nB}|>${tol})`;
    }
  }
  return null;
}

function compareOneAnim(p, n, { interrupted = false } = {}) {
  if (p.target !== n.target) return `target: proto=${p.target} new=${n.target}`;
  if (p.duration !== n.duration) return `${p.target} duration: proto=${p.duration} new=${n.duration}`;
  if (p.easing !== n.easing) return `${p.target} easing: proto="${p.easing}" new="${n.easing}"`;
  if (Math.abs(p.delay - n.delay) > 0.05) return `${p.target} delay: proto=${p.delay} new=${n.delay}`;
  if (p.fill !== n.fill) return `${p.target} fill: proto=${p.fill} new=${n.fill}`;
  const pk = Array.isArray(p.keyframes) ? p.keyframes : [p.keyframes];
  const nk = Array.isArray(n.keyframes) ? n.keyframes : [n.keyframes];
  if (pk.length !== nk.length) return `${p.target} keyframe count: proto=${pk.length} new=${nk.length}`;
  const layout = isLayoutTarget(p.target);
  for (let i = 0; i < pk.length; i++) {
    const ka = Object.keys(pk[i]).sort();
    const kb = Object.keys(nk[i]).sort();
    if (ka.join(',') !== kb.join(',')) {
      return `${p.target} kf[${i}] keys: proto=[${ka}] new=[${kb}]`;
    }
    // For explicitly interrupted tests, mid-flight start samples on layout targets (kf < last)
    // depend on exact frame timestamp; destination keyframe (i === pk.length - 1) is still checked <= 3px,
    // and all non-layout targets stay exact.
    if (interrupted && layout && i < pk.length - 1) continue;
    for (const k of ka) {
      const err = comparePropVal(p.target, k, pk[i][k], nk[i][k]);
      if (err) return `${p.target} kf[${i}] ${err}`;
    }
  }
  return null;
}

function compareWaapi(name, protoList, newList, { allowExtraTarget = null, interrupted = false } = {}) {
  const diffs = [];
  const filteredNew = allowExtraTarget
    ? newList.filter((a) => a.target !== allowExtraTarget)
    : newList;

  if (allowExtraTarget) {
    const extras = newList.filter((a) => a.target === allowExtraTarget);
    if (extras.length !== 1) {
      diffs.push(`expected exactly 1 extra ${allowExtraTarget} animation, got ${extras.length}`);
    }
  }

  // Group by target to handle async ordering while comparing exact per-target sequences
  const byTarget = (list) => {
    const m = new Map();
    for (const a of list) {
      if (!m.has(a.target)) m.set(a.target, []);
      m.get(a.target).push(a);
    }
    return m;
  };
  const pm = byTarget(protoList);
  const nm = byTarget(filteredNew);

  for (const t of new Set([...pm.keys(), ...nm.keys()])) {
    const pl = pm.get(t) || [];
    const nl = nm.get(t) || [];
    if (pl.length !== nl.length) {
      diffs.push(`${t} count: proto=${pl.length} new=${nl.length}`);
      continue;
    }
    for (let i = 0; i < pl.length; i++) {
      const err = compareOneAnim(pl[i], nl[i], { interrupted });
      if (err) diffs.push(`[${i}] ${err}`);
    }
  }

  // Premature cancellation & finish checks
  const pCancel = protoList.filter((a) => a.state === 'cancelled').length;
  const nCancel = filteredNew.filter((a) => a.state === 'cancelled').length;
  if (nCancel > pCancel) {
    diffs.push(`more cancelled animations in new (${nCancel}) than proto (${pCancel})`);
  }
  const pFin = protoList.filter((a) => a.state === 'finished').length;
  const nFin = filteredNew.filter((a) => a.state === 'finished').length;
  if (nFin < pFin) {
    diffs.push(`fewer finished animations in new (${nFin}) than proto (${pFin})`);
  }
  if (diffs.length) {
    const fmt = (l) => l.map((a) => `${a.target}(${a.duration}ms,${a.state},${a.endedAt ? Math.round(a.endedAt - a.startedAt) + 'ms' : '-'})`).join(', ');
    throw new Error(`Action "${name}" animation mismatch:\n  ` + diffs.join('\n  ') + `\n  proto: ${fmt(protoList)}\n  new:   ${fmt(newList)}`);
  }
}

// Serve prototype/app
const protoSrv = http.createServer((q, r) => {
  const u = q.url === '/' ? 'index.html' : q.url.split('?')[0].replace(/^\//, '');
  const f = path.join(protoDir, u);
  if (!fs.existsSync(f)) { r.writeHead(404); return r.end(); }
  r.writeHead(200, {
    'content-type': f.endsWith('.css') ? 'text/css' : f.endsWith('.js') ? 'text/javascript' : 'text/html; charset=utf-8',
  });
  r.end(fs.readFileSync(f));
});
await new Promise((res) => protoSrv.listen(0, '127.0.0.1', res));
const protoUrl = 'http://127.0.0.1:' + protoSrv.address().port;

const latinWoff2 = fs.readFileSync(path.join(UI_DIR, 'fonts/mona-sans-latin.woff2'));
const extWoff2 = fs.readFileSync(path.join(UI_DIR, 'fonts/mona-sans-latin-ext.woff2'));

const h = await createHarness();
const AI = { provider: 'anthropic', model: 'claude-sonnet-5-6', hint: 'test' };

// Helper page for pixel analysis of canvas screenshots
const pxCtx = await h.browser.newContext();
const pxPage = await pxCtx.newPage();

async function analyzeCanvasPng(buf) {
  return await pxPage.evaluate(async (b64) => {
    const img = await new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = rej; i.src = 'data:image/png;base64,' + b64; });
    const c = document.createElement('canvas'); c.width = img.width; c.height = img.height;
    const x = c.getContext('2d'); x.drawImage(img, 0, 0);
    const d = x.getImageData(0, 0, c.width, c.height).data;
    const colors = new Set();
    let nonZero = 0;
    for (let i = 0; i < d.length; i += 16) {
      if (d[i + 3] > 10) {
        nonZero++;
        colors.add(((d[i] >> 3) << 10) | ((d[i + 1] >> 3) << 5) | (d[i + 2] >> 3));
      }
    }
    return { w: c.width, h: c.height, nonZero, uniqueColors: colors.size };
  }, buf.toString('base64'));
}

async function pngDiffCount(bufA, bufB) {
  return await pxPage.evaluate(async ([a, b]) => {
    const load = (s) => new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = rej; i.src = 'data:image/png;base64,' + s; });
    const [ia, ib] = await Promise.all([load(a), load(b)]);
    const W = Math.min(ia.width, ib.width), H = Math.min(ia.height, ib.height);
    const get = (img) => { const c = document.createElement('canvas'); c.width = W; c.height = H; const x = c.getContext('2d'); x.drawImage(img, 0, 0); return x.getImageData(0, 0, W, H).data; };
    const da = get(ia), db = get(ib);
    let diff = 0;
    for (let i = 0; i < da.length; i += 4) {
      if (Math.abs(da[i] - db[i]) + Math.abs(da[i + 1] - db[i + 1]) + Math.abs(da[i + 2] - db[i + 2]) > 8) diff++;
    }
    return diff;
  }, [bufA.toString('base64'), bufB.toString('base64')]);
}

async function openProto(o = {}) {
  const ctx = await h.browser.newContext({
    viewport: { width: o.w || 1440, height: o.h || 900 },
    reducedMotion: o.calm ? 'reduce' : 'no-preference',
    colorScheme: o.dark ? 'dark' : 'light',
    permissions: ['clipboard-read', 'clipboard-write'],
  });
  await ctx.route(/x\.com|lnkd|linkedin/, (r) => r.fulfill({ body: 'ok' }));
  await ctx.route(/fonts\.gstatic\.com.*5TRA\.woff2/, (r) => r.fulfill({ contentType: 'font/woff2', body: latinWoff2 }));
  await ctx.route(/fonts\.gstatic\.com.*6zRAW_0\.woff2/, (r) => r.fulfill({ contentType: 'font/woff2', body: extWoff2 }));
  await ctx.addInitScript(instrument);
  await ctx.addInitScript(protoMock, [...ops, ...draftSeed]);
  const p = await ctx.newPage();
  await p.goto(protoUrl + '/' + (o.hash || ''));
  await p.waitForSelector(o.wait || '.talk', { timeout: 10000 });
  return p;
}

async function openNew(o = {}) {
  const ctx = await h.browser.newContext({
    viewport: { width: o.w || 1440, height: o.h || 900 },
    reducedMotion: o.calm ? 'reduce' : 'no-preference',
    colorScheme: o.dark ? 'dark' : 'light',
    permissions: ['clipboard-read', 'clipboard-write'],
  });
  await ctx.route(/x\.com|lnkd|linkedin/, (r) => r.fulfill({ body: 'ok' }));
  await ctx.addInitScript(instrument);
  const p = await ctx.newPage();
  p.on('pageerror', (e) => { throw e; });
  await p.goto(h.baseUrl + '/' + (o.hash || ''));
  await p.waitForSelector(o.wait || '.talk', { timeout: 10000 });
  return p;
}

const stats = (arr) => {
  if (!arr.length) return { n: 0, p50: 0, p95: 0, max: 0 };
  const s = [...arr].sort((a, b) => a - b);
  return {
    n: s.length,
    p50: +s[Math.floor(s.length * 0.5)].toFixed(1),
    p95: +s[Math.floor(s.length * 0.95)].toFixed(1),
    max: +s.at(-1).toFixed(1),
  };
};

const results = [];

async function settle(page, minMs) {
  await w(page, minMs);
  await page.waitForFunction(() => window.__M.waapi.every((a) => a.state !== 'running'), null, { timeout: 5000 }).catch(() => {});
  await w(page, 60);
}

async function runPair(name, waitMs, fn, opts = {}) {
  await opts.pPage.evaluate(() => window.__resetM());
  await opts.nPage.evaluate(() => window.__resetM());
  await fn(opts.pPage, true);
  await fn(opts.nPage, false);
  await Promise.all([settle(opts.pPage, waitMs), settle(opts.nPage, waitMs)]);
  const pM = await opts.pPage.evaluate(() => ({ waapi: window.__M.waapi.slice(), css: window.__M.css.slice() }));
  const nM = await opts.nPage.evaluate(() => ({ waapi: window.__M.waapi.slice(), css: window.__M.css.slice() }));
  compareWaapi(name, pM.waapi, nM.waapi, opts);
  if (opts.expectCss) {
    for (const c of opts.expectCss) {
      assert(pM.css.some((e) => e.type === c.type && e.target.includes(c.target)), `proto missing CSS ${c.type} on ${c.target} in ${name}`);
      assert(nM.css.some((e) => e.type === c.type && e.target.includes(c.target)), `new missing CSS ${c.type} on ${c.target} in ${name}`);
    }
  }
  results.push(`OK  ${name.padEnd(36)} waapi=${nM.waapi.length} (proto=${pM.waapi.length}) css=${nM.css.length}`);
  return { pM, nM };
}

try {
  // ===== PART A: Action-by-action motion parity at writeDelayMs = 30ms AND 400ms =====
  let protoFramesAll = [];
  let newFramesAll = [];

  for (const delayMs of [30, 400]) {
    await h.reset({ ops: draftSeed, ai: AI, writeDelayMs: delayMs });
    await h.ai({ delayMs: 260, mode: 'auto', status: 200 });

    const pPage = await openProto({ wait: '.talk' });
    const nPage = await openNew({ wait: '.talk' });

    // 1. First load
    await w(pPage, 950);
    await w(nPage, 950);
    const pFirst = await pPage.evaluate(() => window.__M.waapi.slice());
    const nFirst = await nPage.evaluate(() => window.__M.waapi.slice());
    compareWaapi(`first-load (${delayMs}ms)`, pFirst, nFirst);
    results.push(`OK  ${('first-load (' + delayMs + 'ms)').padEnd(36)} waapi=${nFirst.length} (proto=${pFirst.length})`);

    await pPage.evaluate(() => window.__startFrames());
    await nPage.evaluate(() => window.__startFrames());

    const ctx = { pPage, nPage };

    // 2. Choosing a target + next/previous keyboard paths (j / k / ArrowDown / ArrowUp)
    await runPair(`choose-target (${delayMs}ms)`, 650, async (p) => {
      await p.locator('.r').nth(2).click();
    }, ctx);

    await runPair(`next-prev-jk (${delayMs}ms)`, 500, async (p) => {
      await p.keyboard.press('j');
      await settle(p, 460);
      await p.keyboard.press('k');
    }, ctx);

    await runPair(`next-prev-arrows (${delayMs}ms)`, 500, async (p) => {
      await p.keyboard.press('ArrowDown');
      await settle(p, 460);
      await p.keyboard.press('ArrowUp');
    }, ctx);

    // 3. Mark replied (flying .drop to flower + landing + count roll + toast) + Undo
    await runPair(`mark-replied-fly-roll (${delayMs}ms)`, 1200, async (p) => {
      await p.keyboard.press('d');
    }, ctx);
    // Verify count rolled and .drop landed & removed
    assert.equal(await nPage.locator('.drop').count(), 0);
    assert.equal(await nPage.locator('#count .now').innerText(), await pPage.locator('#count .now').innerText());

    await runPair(`undo-reply (${delayMs}ms)`, 700, async (p) => {
      await p.keyboard.press('u');
    }, ctx);

    // 4. Mark skipped (skip strip pop + reason '2' fly + count roll) + Undo
    await runPair(`skip-strip-and-reason (${delayMs}ms)`, 1200, async (p) => {
      await p.keyboard.press('s');
      await w(p, 550);
      await p.keyboard.press('2');
    }, ctx);

    await runPair(`undo-skip (${delayMs}ms)`, 700, async (p) => {
      await p.keyboard.press('u');
    }, ctx);

    // 5. Feedback chips open/toggle + edit + diff fold + copy
    await runPair(`feedback-open-chip (${delayMs}ms)`, 650, async (p) => {
      await p.keyboard.press('w');
      await w(p, 480);
      await p.click('text=Sounds like AI');
    }, { ...ctx, expectCss: [{ type: 'transitionrun', target: '#ffb' }] });

    await runPair(`copy-reply (${delayMs}ms)`, 350, async (p) => {
      const [pop] = await Promise.all([p.context().waitForEvent('page'), p.keyboard.press('c')]);
      await pop.close();
    }, ctx);

    await runPair(`edit-and-diff (${delayMs}ms)`, 900, async (p) => {
      await p.keyboard.press('e');
      await p.keyboard.type(' Added.');
      await p.keyboard.press('Escape');
      await p.click('[data-a=diff]');
    }, { ...ctx, expectCss: [{ type: 'transitionrun', target: '#fdiff' }] });

    // 6. Quick repeated & interrupted actions (rapid 4x d, then s -> keep)
    await runPair(`rapid-4x-done (${delayMs}ms)`, 1300, async (p) => {
      for (let i = 0; i < 4; i++) {
        await p.keyboard.press('d');
        await w(p, 40);
      }
    }, { ...ctx, interrupted: true });

    await runPair(`interrupted-skip-keep (${delayMs}ms)`, 600, async (p) => {
      await p.keyboard.press('s');
      await w(p, 100);
      await p.keyboard.press('Escape');
    }, ctx);

    // 7. Tooltip on flower hover
    await runPair(`tooltip-flower (${delayMs}ms)`, 300, async (p) => {
      await p.mouse.move(150, 130);
      await w(p, 180);
      await p.mouse.move(500, 500);
    }, ctx);

    // 8. View changes in both directions + nav pill flow
    await runPair(`nav-replies-to-drafts (${delayMs}ms)`, 900, async (p) => {
      await p.click('[data-v=drafts]');
    }, ctx);

    // 9. Drafts: keyboard j/k, create, AI thinking pulse, marks fade-in, undo, copy, posted (fly to Posts nav), delete
    await runPair(`drafts-jk (${delayMs}ms)`, 500, async (p) => {
      await p.keyboard.press('Escape');
      await p.keyboard.press('j');
      await settle(p, 460);
      await p.keyboard.press('k');
    }, ctx);

    await runPair(`draft-ai-proofread-pulse (${delayMs}ms)`, 700, async (p) => {
      await p.click('text=Proofread');
    }, { ...ctx, expectCss: [{ type: 'animationstart', target: '#post' }] });

    await runPair(`draft-ai-undo (${delayMs}ms)`, 500, async (p) => {
      await p.click('[data-a=dundo]');
    }, ctx);

    await runPair(`draft-create-copy-posted (${delayMs}ms)`, 1350, async (p) => {
      await p.click('#dl .new');
      await settle(p, 460);
      await p.keyboard.insertText('Motion test post');
      await w(p, 50);
      const [pop] = await Promise.all([p.context().waitForEvent('page'), p.click('#dcopy')]);
      await pop.close();
      await w(p, 150);
      await p.click('#dposted');
    }, ctx);

    await runPair(`draft-delete-and-undo (${delayMs}ms)`, 750, async (p) => {
      await p.locator('#dl .r').nth(1).click();
      await settle(p, 460);
      await p.click('[data-a=ddel]');
      await w(p, 120);
      await p.click('[data-a=undo]');
    }, ctx);

    // 10. View change drafts -> posts + Posts sort, filter (bubble rise), row open (fold transition), chart tooltip
    await runPair(`nav-drafts-to-posts (${delayMs}ms)`, 1350, async (p) => {
      await p.click('[data-v=posts]');
    }, ctx);

    await runPair(`posts-filter-rise (${delayMs}ms)`, 1350, async (p) => {
      await p.click('[data-a=site][data-v=x]');
    }, ctx);

    await runPair(`posts-sort-and-row-open (${delayMs}ms)`, 500, async (p) => {
      await p.click('[data-a=sort][data-v=views]');
      await w(p, 100);
      await p.locator('.p').first().click();
    }, { ...ctx, expectCss: [{ type: 'transitionrun', target: 'div.fold' }] });

    // 11. View change posts -> guide + lesson add/toggle
    // (For Guide, #conn is the 5th child of .page; allow ONLY that single #conn slide-in extra)
    await runPair(`nav-posts-to-guide (${delayMs}ms)`, 800, async (p) => {
      await p.click('[data-v=guide]');
    }, { ...ctx, allowExtraTarget: '#conn' });

    await runPair(`guide-lesson-add-toggle (${delayMs}ms)`, 650, async (p) => {
      await p.locator('.sw').first().click();
      await w(p, 100);
      await p.click('[data-a=ladd][data-v=write]');
    }, ctx);

    // 12. View changes back in reverse direction (guide -> posts -> drafts -> replies) + interrupted nav
    await runPair(`nav-guide-to-posts (${delayMs}ms)`, 1350, async (p) => {
      await p.click('[data-v=posts]');
    }, ctx);
    await runPair(`nav-posts-to-drafts (${delayMs}ms)`, 900, async (p) => {
      await p.click('[data-v=drafts]');
    }, ctx);
    await runPair(`nav-drafts-to-replies (${delayMs}ms)`, 950, async (p) => {
      await p.click('[data-v=replies]');
    }, ctx);

    await runPair(`interrupted-nav-pill (${delayMs}ms)`, 950, async (p) => {
      await p.click('[data-v=posts]');
      await w(p, 100);
      await p.click('[data-v=replies]');
    }, { ...ctx, interrupted: true });

    // 13. Live change arriving from an agent
    await pPage.evaluate(() => window.__resetM());
    await nPage.evaluate(() => window.__resetM());
    const liveTarget = {
      day: '2026-12-24', n: 0, plat: 'x', name: 'Live Agent', handle: 'a', role: '', fol: 10,
      url: 'https://x.com/a/status/1', text: 't', why: 'w', draft: 'r', status: 'todo',
    };
    await pPage.evaluate((t) => { window.__D.set('targets/2026-12-24-x-00', t); window.__fire(); }, liveTarget);
    await h.mutate({ path: 'targets/2026-12-24-x-00', op: 'set', body: liveTarget });
    await w(pPage, 650);
    await w(nPage, 650);
    compareWaapi(`live-agent-target (${delayMs}ms)`,
      await pPage.evaluate(() => window.__M.waapi.slice()),
      await nPage.evaluate(() => window.__M.waapi.slice()),
    );
    results.push(`OK  ${('live-agent-target (' + delayMs + 'ms)').padEnd(36)} live update matched`);

    // 14. Jsonb echo check: save a target edit while idle, verify ZERO unwanted re-render animations on echo!
    await nPage.evaluate(() => {
      window.__muts = [];
      window.__mo = new MutationObserver((ms) => window.__muts.push(...ms.map((m) => m.type)));
    });
    await nPage.keyboard.press('e');
    await nPage.keyboard.type(' EchoTest');
    await w(nPage, 750 + delayMs + 250);
    await nPage.evaluate(() => {
      window.__resetM();
      window.__muts = [];
      window.__mo.observe(document.querySelector('#stage'), { childList: true, subtree: true });
      window.__mo.observe(document.querySelector('#list'), { childList: true, subtree: true });
    });
    await nPage.evaluate(() => window.engager.syncNow());
    await w(nPage, 350);
    const echoCheck = await nPage.evaluate(() => ({ waapi: window.__M.waapi.length, muts: window.__muts.length }));
    assert.deepEqual(echoCheck, { waapi: 0, muts: 0 }, `jsonb echo caused DOM/animation churn: ${JSON.stringify(echoCheck)}`);
    results.push(`OK  ${('jsonb-echo-no-dom (' + delayMs + 'ms)').padEnd(36)} waapi=0 muts=0`);

    if (delayMs === 30) {
      protoFramesAll = await pPage.evaluate(() => window.__stopFrames());
      newFramesAll = await nPage.evaluate(() => window.__stopFrames());
    }

    await pPage.context().close();
    await nPage.context().close();
  }

  // ===== PART B: Phone queue sheet transition (390x844) =====
  await h.reset({ ops: draftSeed, ai: AI, writeDelayMs: 30 });
  const pMob = await openProto({ w: 390, h: 844, wait: '.talk' });
  const nMob = await openNew({ w: 390, h: 844, wait: '.talk' });
  await w(pMob, 800);
  await w(nMob, 800);
  await runPair('phone-queue-sheet-open-close', 600, async (p) => {
    await p.click('#count');
    await w(p, 500);
    await p.click('#veil', { position: { x: 195, y: 40 } });
  }, { pPage: pMob, nPage: nMob, expectCss: [{ type: 'transitionrun', target: '#queue' }, { type: 'transitionrun', target: '#veil' }] });
  await pMob.context().close();
  await nMob.context().close();

  // ===== PART C: WebGL canvases (non-blank, changing frames, pointer, pulse, theme, busy, idle) =====
  await h.reset({ ops: draftSeed, ai: AI, writeDelayMs: 30 });
  const pGl = await openProto({ wait: '.talk' });
  const nGl = await openNew({ wait: '.talk' });
  await w(pGl, 900);
  await w(nGl, 900);

  // Non-blank flower & gel canvases
  const bloomShot1 = await nGl.locator('#bloom').screenshot();
  const gelShot1 = await nGl.locator('.gel canvas').screenshot();
  const bloomInfo = await analyzeCanvasPng(bloomShot1);
  const gelInfo = await analyzeCanvasPng(gelShot1);
  assert(bloomInfo.nonZero > 500 && bloomInfo.uniqueColors > 30, 'flower WebGL blank: ' + JSON.stringify(bloomInfo));
  assert(gelInfo.nonZero > 500 && gelInfo.uniqueColors > 20, 'gel WebGL blank: ' + JSON.stringify(gelInfo));

  // Changing frames while animating + pointer move + gel pulse
  await nGl.mouse.move(80, 80);
  await w(nGl, 350);
  await nGl.mouse.move(280, 260);
  await nGl.evaluate(() => gel?.pulse());
  await w(nGl, 250);
  const bloomShot2 = await nGl.locator('#bloom').screenshot();
  const gelShot2 = await nGl.locator('.gel canvas').screenshot();
  assert((await pngDiffCount(bloomShot1, bloomShot2)) > 50, 'flower canvas frames did not change');
  assert((await pngDiffCount(gelShot1, gelShot2)) > 50, 'gel canvas frames did not change on pulse');

  // Theme change reacts on flower canvas
  const lightBloom = await nGl.locator('#bloom').screenshot();
  await nGl.evaluate(() => { document.documentElement.dataset.theme = 'dark'; });
  await w(nGl, 200);
  const darkBloom = await nGl.locator('#bloom').screenshot();
  assert((await pngDiffCount(lightBloom, darkBloom)) > 500, 'flower did not react to theme change');
  await nGl.evaluate(() => { delete document.documentElement.dataset.theme; });

  // Busy state (AI proofreading heats gel & pulses #post)
  await nGl.click('[data-v=drafts]');
  await w(nGl, 900);
  await h.ai({ delayMs: 500, mode: 'auto', status: 200 });
  const gelPreBusy = await nGl.locator('.gel canvas').screenshot();
  await nGl.click('text=Proofread');
  await w(nGl, 250);
  const gelBusy = await nGl.locator('.gel canvas').screenshot();
  assert((await pngDiffCount(gelPreBusy, gelBusy)) > 50, 'gel did not react to busy state');
  await w(nGl, 500);

  // Idle comparison: let both sit quiet on #replies for 2.2s after wake expires, compare rAF & drawArrays
  await nGl.click('[data-v=replies]');
  await w(pGl, 3000);
  await w(nGl, 3000);
  await pGl.evaluate(() => window.__resetM());
  await nGl.evaluate(() => window.__resetM());
  await Promise.all([w(pGl, 1500), w(nGl, 1500)]);
  const pIdle = await pGl.evaluate(() => ({ raf: window.__M.rafCalls, draws: { ...window.__M.draws } }));
  const nIdle = await nGl.evaluate(() => ({ raf: window.__M.rafCalls, draws: { ...window.__M.draws } }));
  // Must have no extra rAF loop (within 25% of prototype's rAF count)
  assert(nIdle.raf <= Math.max(pIdle.raf * 1.25 + 5, 10), `extra rAF in new page: new=${nIdle.raf} proto=${pIdle.raf}`);
  assert(nIdle.draws.bloom <= pIdle.draws.bloom * 1.35 + 5, `extra bloom draws when idle: new=${nIdle.draws.bloom} proto=${pIdle.draws.bloom}`);
  assert(nIdle.draws.gel <= pIdle.draws.gel * 1.35 + 5, `extra gel draws when idle: new=${nIdle.draws.gel} proto=${pIdle.draws.gel}`);
  results.push(`OK  ${'webgl-canvases-and-idle'.padEnd(36)} bloomColors=${bloomInfo.uniqueColors} gelColors=${gelInfo.uniqueColors} idleRaf=${nIdle.raf}/${pIdle.raf} draws=${nIdle.draws.bloom}+${nIdle.draws.gel} vs ${pIdle.draws.bloom}+${pIdle.draws.gel}`);

  await pGl.context().close();
  await nGl.context().close();

  // ===== PART D: Reduced motion calm parity =====
  await h.reset({ ops: draftSeed, ai: AI, writeDelayMs: 30 });
  const pCalm = await openProto({ calm: true, wait: '.talk' });
  const nCalm = await openNew({ calm: true, wait: '.talk' });
  await w(pCalm, 500);
  await w(nCalm, 500);
  await runPair('reduced-motion-reply-and-nav', 600, async (p) => {
    await p.keyboard.press('d');
    await w(p, 100);
    assert.equal(await p.locator('.drop').count(), 0, 'no flying drop in reduced motion');
    assert.equal(await p.locator('#count .was').count(), 0, 'no rolling .was digit in reduced motion');
    await p.click('[data-v=posts]');
  }, { pPage: pCalm, nPage: nCalm });
  // Check calm rAF throttling (400ms gap -> ~3-4 draws in 1.5s)
  await pCalm.evaluate(() => window.__resetM());
  await nCalm.evaluate(() => window.__resetM());
  await Promise.all([w(pCalm, 1400), w(nCalm, 1400)]);
  const pCalmIdle = await pCalm.evaluate(() => ({ ...window.__M.draws }));
  const nCalmIdle = await nCalm.evaluate(() => ({ ...window.__M.draws }));
  assert(nCalmIdle.bloom <= 5 && pCalmIdle.bloom <= 5 && Math.abs(nCalmIdle.bloom - pCalmIdle.bloom) <= 1, `reduced motion should throttle bloom draws: new=${nCalmIdle.bloom} proto=${pCalmIdle.bloom}`);
  results.push(`OK  ${'reduced-motion-calm'.padEnd(36)} bloomDraws=${nCalmIdle.bloom} (proto=${pCalmIdle.bloom})`);
  await pCalm.context().close();
  await nCalm.context().close();

  // ===== PART E: New parts motion (sign-in FLIP without remount, Connections row add/remove) =====
  await h.reset({ signedIn: false, ai: null });
  const nAuth = await openNew({ wait: '#auth:not([hidden])' });
  await w(nAuth, 500);
  // Tag the exact <canvas id="bloom"> DOM node before signing in in-place
  await nAuth.evaluate(() => { window.__bloomNode = document.querySelector('#bloom'); window.__resetM(); });
  await h.auth(true);
  await nAuth.evaluate(() => window.engager.checkAuth());
  await nAuth.waitForSelector('.talk', { timeout: 10000 });
  await w(nAuth, 900);
  const signInRes = await nAuth.evaluate(() => ({
    sameNode: window.__bloomNode === document.querySelector('#bloom'),
    waapi: window.__M.waapi.map((a) => ({ target: a.target, duration: a.duration, easing: a.easing.slice(0, 12), state: a.state })),
  }));
  assert(signInRes.sameNode, 'flower canvas must not remount when signing in');
  assert(signInRes.waapi.some((a) => a.target === '#flower' && a.duration === 760 && a.state === 'finished'), 'flower should FLIP 760ms from sign-in to home');
  assert(signInRes.waapi.some((a) => a.target === '#auth' && a.duration === 260 && a.state === 'finished'), '#auth should fade out smoothly');
  assert(signInRes.waapi.some((a) => a.target === 'section.sheet' && a.duration === 760 && a.state === 'finished'), 'sheet should arrive like first load');
  results.push(`OK  ${'signin-flip-and-arrival'.padEnd(36)} sameCanvas=true flowerFlip=760ms sheetArrive=760ms`);

  // Connections row motion: remove agent, save AI key, remove AI key
  await nAuth.click('[data-v=guide]');
  await w(nAuth, 600);
  await nAuth.evaluate(() => window.__resetM());
  await nAuth.click('[data-a=connrem]');
  await settle(nAuth, 750);
  const remAnims = await nAuth.evaluate(() => window.__M.waapi.map((a) => ({ target: a.target, duration: a.duration, state: a.state })));
  assert(remAnims.some((a) => a.target.includes('citem') && a.duration === 220 && a.state === 'finished'), 'removed agent row should animate out');
  assert(remAnims.some((a) => a.target.includes('cempty') && a.duration === 420 && a.state === 'finished'), 'empty state should animate in');

  await nAuth.evaluate(() => window.__resetM());
  await nAuth.fill('.aiform input[name=key]', 'sk-ant-motion-1234');
  await nAuth.click('.aiform button[type=submit]');
  await settle(nAuth, 500);
  const addKeyAnims = await nAuth.evaluate(() => window.__M.waapi.map((a) => ({ target: a.target, duration: a.duration, state: a.state })));
  assert(addKeyAnims.some((a) => a.target.includes('cai') && a.duration === 420 && a.state === 'finished'), 'saved AI key row should animate in 420ms');
  assert.equal(await nAuth.locator('#conn select.msel').inputValue(), 'claude-sonnet-5-6');

  await nAuth.evaluate(() => window.__resetM());
  await nAuth.click('[data-a=airem]');
  await w(nAuth, 600);
  const remKeyAnims = await nAuth.evaluate(() => window.__M.waapi.map((a) => ({ target: a.target, duration: a.duration, state: a.state })));
  assert(remKeyAnims.some((a) => a.target.includes('aiform') && a.duration === 420 && a.state === 'finished'), 'AI key form should animate in 420ms after removal');
  results.push(`OK  ${'connections-row-motion'.padEnd(36)} agentOut=220ms keyIn=420ms keyOut=420ms`);
  await nAuth.context().close();

  // ===== PART F: Frame time comparison =====
  const pF = stats(protoFramesAll);
  const nF = stats(newFramesAll);
  results.push(`FRAMES prototype: n=${pF.n} p50=${pF.p50}ms p95=${pF.p95}ms max=${pF.max}ms`);
  results.push(`FRAMES new-page:  n=${nF.n} p50=${nF.p50}ms p95=${nF.p95}ms max=${nF.max}ms`);
  // Frame time p50/p95 must not be meaningfully worse than prototype on software rendering
  assert(nF.p50 <= pF.p50 * 1.5 + 8, `new page p50 frame time worse than prototype: ${nF.p50}ms vs ${pF.p50}ms`);
  assert(nF.p95 <= pF.p95 * 1.5 + 15, `new page p95 frame time worse than prototype: ${nF.p95}ms vs ${pF.p95}ms`);

  for (const line of results) console.log(line);
  console.log('motion all ok');
} finally {
  await pxCtx.close().catch(() => {});
  protoSrv.close();
  await h.end();
}
