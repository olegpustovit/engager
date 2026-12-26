import { createRequire } from 'module';
import { spawn } from 'child_process';
import fs from 'fs';
import net from 'net';
import path from 'path';
import { fileURLToPath } from 'url';

const __dir = path.dirname(fileURLToPath(import.meta.url));
export const UI_DIR = path.resolve(__dir, '..');
export const REPO_DIR = path.resolve(UI_DIR, '..');

function loadPlaywright() {
  const dir = process.env.PLAYWRIGHT_DIR;
  const tries = [];
  if (dir) {
    const base = dir.endsWith('/') ? dir : dir + '/';
    tries.push(() => createRequire(base)('playwright-core'));
    tries.push(() => createRequire(path.join(base, 'node_modules') + '/')('playwright-core'));
  }
  tries.push(() => createRequire(import.meta.url)('playwright-core'));
  for (const fn of tries) {
    try {
      return fn();
    } catch {}
  }
  throw new Error(
    'Could not load playwright-core. Set PLAYWRIGHT_DIR to the node_modules folder containing playwright-core.',
  );
}

export const { chromium } = loadPlaywright();

export function findSeedFile() {
  const candidates = [
    process.env.SEED_FILE,
    process.env.ENGAGER_SEED,
    path.join(REPO_DIR, 'prototype/seed/ops.json'),
  ].filter(Boolean);
  for (const p of candidates) {
    if (fs.existsSync(p)) return p;
  }
  throw new Error('Seed file not found. Set SEED_FILE to the path of prototype/seed/ops.json.');
}

export const w = (p, ms) => p.waitForTimeout(ms);

export function loadFixture() {
  const iso = (d) =>
    d.getFullYear() +
    '-' +
    String(d.getMonth() + 1).padStart(2, '0') +
    '-' +
    String(d.getDate()).padStart(2, '0');
  const DAY = iso(new Date());
  const OLD = iso(new Date(Date.now() - 2 * 864e5));
  const raw = fs
    .readFileSync(path.join(REPO_DIR, 'prototype/test/fixture.json'), 'utf8')
    .replaceAll('$DAY', DAY)
    .replaceAll('$OLD', OLD);
  const ops = JSON.parse(raw);
  const id = (n, pl = 'x') => 'targets/' + DAY + '-' + pl + '-' + String(n).padStart(2, '0');
  return { DAY, OLD, ops, id };
}

export function loadProofFixture() {
  const base = loadFixture();
  const samples = JSON.parse(
    fs
      .readFileSync(path.join(REPO_DIR, 'prototype/preview/samples.json'), 'utf8')
      .replaceAll('$DAY', base.DAY)
      .replaceAll('$OLD', base.OLD),
  );
  const byPath = new Map(base.ops.map((o) => [o.path, JSON.parse(JSON.stringify(o))]));
  const answers = {};
  for (const s of samples) {
    answers[s.t] = {
      text: s.f ?? s.t,
      notes: (s.n || []).map(([was, now, kind, why]) => ({
        was,
        now,
        kind: String(kind || '').toLowerCase().replace(/\s+/g, '_'),
        why: why || '',
      })),
    };
    if (s.path) {
      const existing = byPath.get(s.path);
      if (existing) existing.body.draft = s.t;
    } else if (s.draft) {
      const { id: did, ...d } = s.draft;
      byPath.set('drafts/' + did, {
        path: 'drafts/' + did,
        body: {
          text: s.t,
          status: 'draft',
          media: [],
          note: '',
          was: null,
          updated: d.created,
          ...d,
        },
      });
    }
  }
  return { ...base, ops: [...byPath.values()], answers };
}

async function freePort() {
  return await new Promise((res, rej) => {
    const s = net.createServer();
    s.listen(0, '127.0.0.1', () => {
      const p = s.address().port;
      s.close(() => res(p));
    });
    s.on('error', rej);
  });
}

async function waitReady(url, timeoutMs = 8000) {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    try {
      const r = await fetch(url + '/healthz');
      if (r.ok) return;
    } catch {}
    await new Promise((r) => setTimeout(r, 80));
  }
  throw new Error('Server did not become ready at ' + url);
}

export async function launchBrowser() {
  const executablePath = process.env.CHROMIUM_PATH || process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH || undefined;
  if (executablePath && !fs.existsSync(executablePath)) {
    throw new Error(`Chromium binary not found at CHROMIUM_PATH=${executablePath}`);
  }
  try {
    return await chromium.launch({
      executablePath,
      args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'],
    });
  } catch (e) {
    throw new Error(
      `Could not launch Chromium (${e?.message || e}). Set CHROMIUM_PATH to the headless Chromium executable.`,
    );
  }
}

export async function createHarness(opts = {}) {
  const urlArg = process.argv.find((a) => a.startsWith('--url='))?.slice(6);
  const externalUrl = opts.url || urlArg || process.env.URL || '';
  const serveDist = opts.dist ?? (process.argv.includes('--dist') || process.env.ENGAGER_DIST === '1');
  let child = null;
  let baseUrl = externalUrl.replace(/\/$/, '');

  if (!baseUrl) {
    const port = await freePort();
    baseUrl = `http://127.0.0.1:${port}`;
    const devArgs = ['dev.ts', '--test', `--port=${port}`];
    if (serveDist) devArgs.push('--dist');
    child = spawn('bun', devArgs, {
      cwd: UI_DIR,
      stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env },
    });
    child.stderr.on('data', (d) => process.stderr.write(d));
    await waitReady(baseUrl);
  }

  const browser = await launchBrowser();

  async function post(p, body = {}) {
    const r = await fetch(baseUrl + p, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    if (!r.ok) throw new Error(`POST ${p} failed: ${r.status}`);
    return r.json();
  }

  async function apiState() {
    const r = await fetch(baseUrl + '/__test/state');
    if (!r.ok) throw new Error(`GET /__test/state failed: ${r.status}`);
    return r.json();
  }

  const contexts = [];
  const errors = [];

  async function open(o = {}) {
    const ctx = await browser.newContext({
      viewport: { width: o.w || 1440, height: o.h || 900 },
      hasTouch: !!o.touch,
      reducedMotion: o.calm ? 'reduce' : 'no-preference',
      colorScheme: o.dark ? 'dark' : 'light',
      permissions: ['clipboard-read', 'clipboard-write'],
    });
    contexts.push(ctx);
    await ctx.route(/\/\/([^/]*\.)?(x\.com|lnkd\.in|linkedin\.com)\//, (r) => r.fulfill({ body: 'ok' }));
    const p = await ctx.newPage();
    p.on('pageerror', (e) => {
      errors.push('PAGEERR: ' + e.message);
      console.error('PAGEERR', e.message);
    });
    p.on('console', (m) => {
      if (m.type() === 'error' && !o.allowConsoleError) {
        errors.push('CON: ' + m.text());
        console.error('CON', m.text());
      }
    });
    await p.goto(baseUrl + '/' + (o.hash || ''));
    if (o.wait !== null) {
      await p.waitForSelector(o.wait || '.talk, .page, .write, #auth:not([hidden])', { timeout: 10000 });
    }
    return p;
  }

  async function end() {
    for (const c of contexts) await c.close().catch(() => {});
    await browser.close();
    if (child) {
      child.kill('SIGTERM');
      await new Promise((r) => child.once('exit', r));
    }
  }

  return {
    baseUrl,
    browser,
    open,
    end,
    errors,
    reset: (body) => post('/__test/reset', body),
    mutate: (body) => post('/__test/mutate', body),
    auth: (signedIn, user) => post('/__test/auth', user ? { signedIn, user } : { signedIn }),
    offline: (offline) => post('/__test/offline', { offline }),
    ai: (cfg) => post('/__test/ai', cfg),
    fail: (cfg) => post('/__test/fail', cfg),
    dropSse: () => post('/__test/drop-sse'),
    state: apiState,
  };
}
