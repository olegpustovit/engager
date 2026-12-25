import { createRequire } from 'module';
import { spawn } from 'child_process';
import net from 'net';
import path from 'path';
import { fileURLToPath } from 'url';

const require = createRequire('/home/snowbear/.cache/cv-playwright/node_modules/');
export const { chromium } = require('playwright-core');

export const CHROMIUM_PATH =
  '/home/snowbear/.cache/ms-playwright/chromium_headless_shell-1260/chrome-headless-shell-linux64/chrome-headless-shell';

const __dir = path.dirname(fileURLToPath(import.meta.url));
export const UI_DIR = path.resolve(__dir, '..');
export const REPO_DIR = path.resolve(UI_DIR, '..');

export const w = (p, ms) => p.waitForTimeout(ms);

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

  const browser = await chromium.launch({
    executablePath: CHROMIUM_PATH,
    args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'],
  });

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
      reducedMotion: o.calm ? 'reduce' : 'no-preference',
      colorScheme: o.dark ? 'dark' : 'light',
      permissions: ['clipboard-read', 'clipboard-write'],
    });
    contexts.push(ctx);
    await ctx.route(/x\.com|lnkd|linkedin/, (r) => r.fulfill({ body: 'ok' }));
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
    auth: (signedIn) => post('/__test/auth', { signedIn }),
    ai: (cfg) => post('/__test/ai', cfg),
    fail: (cfg) => post('/__test/fail', cfg),
    dropSse: () => post('/__test/drop-sse'),
    state: apiState,
  };
}
