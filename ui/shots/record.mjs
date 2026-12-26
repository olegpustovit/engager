// Records the README's animations and screenshots from the real page, with the invented people of the test fixture.
// PLAYWRIGHT_DIR=... CHROMIUM_PATH=... bun ui/shots/record.mjs [proofread|replies|stills]    needs ffmpeg and a fresh mote ui
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createHarness, loadProofFixture, w } from '../test/lib.mjs';

const out = path.join(path.dirname(fileURLToPath(import.meta.url)), '../../docs/media');
const only = process.argv.slice(2).find((a) => !a.startsWith('--'));
fs.mkdirSync(out, { recursive: true });
process.env.SEED_FILE ||= path.join(out, '../../prototype/test/fixture.json');
const { ops, answers } = loadProofFixture();
const h = await createHarness({ dist: true });

async function page(o = {}) {
  await h.reset({ useSeed: false, ops, ai: { provider: 'anthropic', model: 'claude-sonnet-5-6', hint: '0000' } });
  await h.ai({ mode: 'map', answers, delayMs: 900 });
  const p = await h.open({ w: 1280, h: 800, ...o });
  await p.evaluate(() => document.fonts.ready);
  return p;
}

// Headless Chromium draws no pointer, so the page gets one that follows the real mouse.
async function pointer(p) {
  await p.evaluate(() => {
    const c = document.createElement('div');
    c.style.cssText = 'position:fixed;left:0;top:0;z-index:99999;pointer-events:none;width:22px;height:22px;transform:translate(900px,620px)';
    c.innerHTML = '<svg width="22" height="22" viewBox="0 0 22 22" style="transition:scale .12s;transform-origin:3px 2px;filter:drop-shadow(0 2px 3px rgb(0 0 0/.3))"><path d="M3 2l5.4 15.4 2.5-6.5 6.6-2.4z" fill="#111" stroke="#fff" stroke-width="1.5" stroke-linejoin="round"/></svg>';
    document.documentElement.append(c);
    addEventListener('mousemove', (e) => (c.style.transform = `translate(${e.clientX - 3}px,${e.clientY - 2}px)`), true);
    addEventListener('mousedown', () => (c.firstChild.style.scale = '.8'), true);
    addEventListener('mouseup', () => (c.firstChild.style.scale = '1'), true);
  });
  let x = 900, y = 620;
  const to = async (sel, n = 0) => {
    const l = typeof sel === 'string' ? p.locator(sel).nth(n) : sel;
    const b = await l.boundingBox();
    const X = b.x + b.width / 2, Y = b.y + b.height / 2, t0 = Date.now(), ms = 420 + Math.hypot(X - x, Y - y) * 0.45;
    for (;;) {
      const t = Math.min(1, (Date.now() - t0) / ms), e = t < 0.5 ? 4 * t ** 3 : 1 - (-2 * t + 2) ** 3 / 2;
      await p.mouse.move(x + (X - x) * e, y + (Y - y) * e);
      if (t === 1) break;
      await w(p, 12);
    }
    x = X; y = Y;
  };
  const press = async (sel, n) => {
    await to(sel, n);
    await w(p, 130);
    await p.mouse.down();
    await w(p, 90);
    await p.mouse.up();
  };
  return { to, press };
}

async function record(name, p, play) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'engager-shots-'));
  const cdp = await p.context().newCDPSession(p);
  const frames = [];
  let open = true;
  cdp.on('Page.screencastFrame', (f) => {
    if (!open) return;
    const file = path.join(dir, String(frames.length).padStart(5, '0') + '.png');
    fs.writeFileSync(file, Buffer.from(f.data, 'base64'));
    frames.push([file, f.metadata.timestamp]);
    cdp.send('Page.screencastFrameAck', { sessionId: f.sessionId }).catch(() => {});
  });
  await cdp.send('Page.startScreencast', { format: 'png', everyNthFrame: 1 });
  await play();
  open = false;
  await cdp.send('Page.stopScreencast');
  const list = frames.map(([f, t], i) => `file '${f}'\nduration ${(i + 1 < frames.length ? Math.max(0.001, frames[i + 1][1] - t) : 0.05).toFixed(4)}`);
  fs.writeFileSync(path.join(dir, 'list'), list.join('\n') + `\nfile '${frames.at(-1)[0]}'\n`);
  execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'concat', '-safe', '0', '-i', path.join(dir, 'list'), '-vf',
    'fps=20,scale=1120:-1:flags=lanczos,split[a][b];[a]palettegen=max_colors=256:stats_mode=full[p];[b][p]paletteuse=dither=bayer:bayer_scale=4:diff_mode=rectangle',
    '-loop', '0', path.join(out, name + '.gif')]);
  const span = frames.at(-1)[1] - frames[0][1];
  console.log(name, frames.length, 'frames', span.toFixed(1) + ' s', Math.round(fs.statSync(path.join(out, name + '.gif')).size / 1024) + ' KB');
  fs.rmSync(dir, { recursive: true });
}

if (!only || only === 'proofread') {
  const p = await page({ hash: '#drafts', wait: '#post' });
  const m = await pointer(p);
  await w(p, 1200);
  await record('proofread', p, async () => {
    await w(p, 700);
    await m.press('#pf [data-a=pfrun]');
    await p.waitForSelector('#mir .fx');
    await w(p, 1300);
    for (const i of [0, 2, 4]) {
      await m.to('#mir .fx', i);
      await w(p, 1250);
    }
    await m.press('[data-a=dcopy]');
    await w(p, 1900);
  });
}

if (!only || only === 'replies') {
  const p = await page({ dark: true, wait: '.talk' });
  const m = await pointer(p);
  await w(p, 1200);
  await record('replies', p, async () => {
    await w(p, 700);
    for (const n of ['Priya', 'Elena']) {
      await m.press(p.locator('.r', { hasText: n }).first());
      await w(p, 1200);
    }
    await m.press('[data-a=copy]');
    await w(p, 1300);
    await m.press('[data-a=done]');
    await w(p, 2200);
  });
}

if (!only || only === 'stills') {
  for (const dark of [false, true])
    for (const tab of ['posts', 'guide']) {
      const p = await page({ dark, hash: '#' + tab, wait: null });
      await w(p, 1800);
      const png = path.join(os.tmpdir(), 'engager-still.png');
      const cdp = await p.context().newCDPSession(p);
      await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 800, deviceScaleFactor: 2, mobile: false });
      await w(p, 600);
      fs.writeFileSync(png, Buffer.from((await cdp.send('Page.captureScreenshot', { format: 'png' })).data, 'base64'));
      execFileSync('ffmpeg', ['-v', 'error', '-y', '-i', png, '-quality', '92', path.join(out, `${tab}-${dark ? 'dark' : 'light'}.webp`)]);
      await p.context().close();
    }
}
await h.end();
process.exit(0);
