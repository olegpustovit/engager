import { spawnSync } from 'child_process';
import path from 'path';
import { fileURLToPath } from 'url';

const dir = path.dirname(fileURLToPath(import.meta.url));
const extra = process.argv.slice(2);
const tests = [
  'd1.mjs',
  'd2.mjs',
  'media.mjs',
  'replies.mjs',
  'trust.mjs',
  'finish.mjs',
  'kept.mjs',
  'rest.mjs',
  'undo.mjs',
  'adapter.mjs',
  'layout.mjs',
  'anchor.mjs',
  'card.mjs',
  'learn.mjs',
  'caret.mjs',
  'fit.mjs',
  'proof.mjs',
  'parity.mjs',
  'motion.mjs',
];

for (const t of tests) {
  console.log('=== ' + t + ' ===');
  const r = spawnSync('bun', [path.join(dir, t), ...extra], { stdio: 'inherit' });
  if (r.status !== 0) process.exit(r.status || 1);
}
