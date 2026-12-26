// Run with Node and GROQ_API_KEY in the environment. Uses only public preview samples.
import { readFileSync } from 'node:fs';
import { createContext, runInContext } from 'node:vm';

const read = path => readFileSync(new URL('../' + path, import.meta.url), 'utf8');
const key = process.env.GROQ_API_KEY;
if (!key) {
  console.error('Set GROQ_API_KEY to run the Proofread benchmark.');
  process.exit(1);
}

// Run the current page prompt, answer parser and response validation without a browser.
const window = {};
let model;
let provider;
const context = createContext({ window, navigator: { onLine: true }, fetch: async (url, opts) => {
  if (url !== '/api/ai') throw new Error('Unexpected page request');
  const { prompt } = JSON.parse(opts.body);
  const start = performance.now();
  const response = await fetch('https://api.groq.com/openai/v1/chat/completions', {
    method: 'POST',
    headers: { authorization: 'Bearer ' + key, 'content-type': 'application/json' },
    signal: AbortSignal.timeout(90_000),
    body: JSON.stringify({ model, reasoning_effort: 'low', include_reasoning: false,
      max_completion_tokens: 8000, messages: [{ role: 'user', content: prompt }] }),
  });
  provider.status = response.status;
  const body = await response.text();
  provider.ms = Math.round(performance.now() - start);
  if (!response.ok) return new Response(null, { status: response.status });
  const text = JSON.parse(body)?.choices?.[0]?.message?.content;
  try { provider.validJson = typeof text === 'string' && JSON.parse(text) !== undefined; } catch {}
  return Response.json({ text });
} });
runInContext(read('ui/claude.js'), context);
window.engager.me = () => ({ ai: { provider: 'groq', model } });
const proof = runInContext(read('ui/ai.js') + '\nAI.proof', context);

// Compare changed spans at the same place in the source, including whitespace changes.
function edits(source, result) {
  const a = source.match(/\s+|\S+/g) ?? [], b = result.match(/\s+|\S+/g) ?? [];
  const lcs = Array.from({ length: a.length + 1 }, () => new Uint16Array(b.length + 1));
  for (let i = a.length - 1; i >= 0; i--) {
    for (let j = b.length - 1; j >= 0; j--) {
      lcs[i][j] = a[i] === b[j] ? 1 + lcs[i + 1][j + 1] : Math.max(lcs[i + 1][j], lcs[i][j + 1]);
    }
  }
  let i = 0, j = 0;
  const changes = [];
  while (i < a.length || j < b.length) {
    if (i < a.length && j < b.length && a[i] === b[j]) { i++; j++; continue; }
    const from = i, to = j;
    do {
      if (i < a.length && (j === b.length || lcs[i + 1][j] >= lcs[i][j + 1])) i++;
      else j++;
    } while ((i < a.length || j < b.length) && (i === a.length || j === b.length || a[i] !== b[j]));
    changes.push({ at: from, was: a.slice(from, i).join(''), now: b.slice(to, j).join('') });
  }
  return changes;
}

const samples = JSON.parse(read('prototype/preview/samples.json'));
const fixtures = new Map(JSON.parse(read('prototype/test/fixture.json')).map(item => [item.path, item.body.plat]));
for (model of ['openai/gpt-oss-20b', 'openai/gpt-oss-120b']) {
  for (const sample of samples) {
    provider = { status: null, ms: null, validJson: false };
    const start = performance.now();
    const plat = sample.draft?.plat ?? fixtures.get(sample.path) ?? 'x';
    const label = { model, sample: sample.path ?? sample.draft.id };
    try {
      const { text } = await proof(sample.t, plat);
      const expected = edits(sample.t, sample.f ?? sample.t);
      const actual = edits(sample.t, text);
      const same = (a, b) => a.at === b.at && a.was === b.was && a.now === b.now;
      console.log(JSON.stringify({ ...label, ...provider, usable: true, exact: text === (sample.f ?? sample.t),
        found: expected.filter(e => actual.some(a => same(a, e))),
        missed: expected.filter(e => !actual.some(a => same(a, e))),
        unwanted: actual.filter(a => !expected.some(e => same(a, e))),
      }));
    } catch (error) {
      console.log(JSON.stringify({ ...label, ...provider, ms: provider.ms ?? Math.round(performance.now() - start),
        usable: false, error: error.code ?? 'provider' }));
    }
  }
}
