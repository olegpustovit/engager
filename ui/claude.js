(() => {
'use strict';

const KINDS = ['targets', 'lessons', 'posts', 'drafts', 'guide'];
const VIEW_KEY = 'engager_view_v1';
const FLOWER_KEY = 'engager_flower_v1';

const store = {
  targets: new Map(),
  lessons: new Map(),
  posts: new Map(),
  drafts: new Map(),
  guide: new Map(),
};

let rev = 0;
let me = null;
let mePromise = null;
let authState = 'unknown'; // 'unknown' | 'signed_in' | 'signed_out' | 'offline'
let initialLoaded = false;
let initialSyncPromise = null;

// Subscriptions
const colSubs = { targets: [], lessons: [], posts: [], drafts: [] };
const docSubs = new Map(); // path -> [{ onNext, onErr }]
const authListeners = new Set();

// Concurrency & in-flight write protection
let writeEpoch = 0;
const inFlight = new Map(); // path -> count
const touchedEpoch = new Map(); // path -> writeEpoch
const localRev = new Map(); // path -> server rev from our own write
let syncInFlight = false;
let syncQueued = false;
let targetRev = 0;

// SSE state
let es = null;
let esDisconnected = false;
let esRetryTimer = null;
let esRetryDelay = 500;
let probeInFlight = false;

// Same-browser tab channel (supplements SSE for instant auth/AI/change sync)
let bc = null;
try {
  bc = new BroadcastChannel('engager');
  bc.onmessage = (e) => {
    const m = e.data;
    if (!m || typeof m !== 'object') return;
    if (m.type === 'changed' && authState === 'signed_in' && initialLoaded) {
      requestSync(m.rev || 0);
    } else if (m.type === 'auth_lost') {
      handleAuthLost(false);
    } else if (m.type === 'signed_out') {
      clearAdapterSession();
      handleAuthLost(false);
    } else if (m.type === 'auth_ok' && authState === 'signed_out') {
      recoverAuth();
    } else if (m.type === 'ai_changed' && authState === 'signed_in') {
      ensureMe(true).then(() => { if (typeof tools === 'function') tools(); }).catch(() => {});
    }
  };
} catch {}

function broadcast(msg) {
  try { bc?.postMessage(msg); } catch {}
}

function clone(v) {
  return v == null ? v : JSON.parse(JSON.stringify(v));
}

function sameVal(a, b) {
  if (a === b) return true;
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object') return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  if (Array.isArray(a)) return a.length === b.length && a.every((x, i) => sameVal(x, b[i]));
  const ka = Object.keys(a).filter((k) => a[k] !== undefined);
  const kb = Object.keys(b).filter((k) => b[k] !== undefined);
  return ka.length === kb.length && ka.every((k) => Object.prototype.hasOwnProperty.call(b, k) && sameVal(a[k], b[k]));
}

function deepMerge(a, b) {
  const out = a && typeof a === 'object' && !Array.isArray(a) ? { ...a } : {};
  for (const k in b) {
    const v = b[k];
    out[k] = k !== 'proof' && v && typeof v === 'object' && !Array.isArray(v)
      ? deepMerge(out[k] || {}, v)
      : v;
  }
  return out;
}

function makeErr(code, message, status) {
  const e = new Error(message || code);
  e.code = code;
  if (status) e.status = status;
  return e;
}

function totalInFlight() {
  let n = 0;
  for (const v of inFlight.values()) n += v;
  return n;
}

function saveView() {
  try {
    if (location.hash) sessionStorage.setItem(VIEW_KEY, location.hash);
  } catch {}
}

function clearAdapterSession() {
  closeEvents();
  window.engager?._clearUser?.();
  try {
    sessionStorage.removeItem(VIEW_KEY);
    sessionStorage.removeItem(FLOWER_KEY);
  } catch {}
  for (const k of KINDS) store[k].clear();
  rev = 0;
  targetRev = 0;
  initialLoaded = false;
  initialSyncPromise = null;
  inFlight.clear();
  touchedEpoch.clear();
  localRev.clear();
  me = null;
  mePromise = null;
}

function closeEvents() {
  clearTimeout(esRetryTimer);
  esRetryTimer = null;
  if (es) {
    try { es.close(); } catch {}
    es = null;
  }
}

function handleAuthLost(notifyTabs = true) {
  if (authState === 'signed_out') {
    saveView();
    return;
  }
  authState = 'signed_out';
  me = null;
  mePromise = null;
  closeEvents();
  saveView();
  if (notifyTabs) broadcast({ type: 'auth_lost' });
  for (const fn of authListeners) {
    try { fn(false); } catch {}
  }
}

async function recoverAuth() {
  try {
    const prevScope = window.engager?._userScope?.() || '';
    const info = await ensureMe(true);
    if (!info) return false;
    const nextScope = (info.email || info.name || '').trim().toLowerCase();
    if (initialLoaded && prevScope && nextScope && prevScope !== nextScope) {
      for (const k of KINDS) store[k].clear();
      rev = 0;
      targetRev = 0;
      initialLoaded = false;
      initialSyncPromise = null;
      inFlight.clear();
      touchedEpoch.clear();
      localRev.clear();
      window.engager?._resetForUser?.(info);
    }
    broadcast({ type: 'auth_ok' });
    for (const fn of authListeners) {
      try { fn(true); } catch {}
    }
    if (initialLoaded) {
      connectEvents();
      await requestSync(0, true);
      window.engager?._flushAll?.();
    }
    return true;
  } catch {
    return false;
  }
}

async function parseErrorBody(res) {
  try {
    const ct = res.headers.get('content-type') || '';
    if (ct.includes('json')) return await res.json();
    const t = await res.text();
    return t ? { message: t } : {};
  } catch {
    return {};
  }
}

function mapHttpError(status, body, isAi) {
  const errCode = body?.error || '';
  const msg = body?.message || '';
  if (status === 401 || errCode === 'sign_in') {
    handleAuthLost(true);
    return makeErr('sign_in', msg || 'Sign in to continue.', 401);
  }
  if (isAi) {
    if (status === 409 || errCode === 'no_key') {
      if (me) me.ai = null;
      return makeErr('no_key', 'Add an AI key in Guide to use this.', 409);
    }
    if (status === 422 || errCode === 'bad_key') {
      return makeErr('bad_key', 'Key rejected.', 422);
    }
    if (status === 402 || errCode === 'no_credit') {
      return makeErr('no_credit', 'No credit left.', 402);
    }
    if (status === 429 || errCode === 'rate_limited') {
      return makeErr('rate_limited', 'Too many requests. Try again in a minute.', 429);
    }
    if (status === 503 || status === 504 || status === 408 || errCode === 'unreachable') {
      return makeErr('unreachable', 'Could not reach the AI provider.', status);
    }
    return makeErr('provider', 'No useful answer came back.', status);
  } else {
    if (status === 409 && errCode === 'proof_conflict') {
      return makeErr('proof_conflict', 'Text changed elsewhere.', 409);
    }
    if (status === 403) {
      return makeErr('not_granted', msg || 'Not allowed.', 403);
    }
    if (status === 413 || status === 507 || status === 429 || errCode === 'resource_exhausted') {
      return makeErr('resource_exhausted', msg || 'Try again in a moment.', status);
    }
    if (status === 408 || status === 500 || status === 502 || status === 503 || status === 504) {
      return makeErr('unavailable', msg || 'Engager is not reachable right now.', status);
    }
  }
  return makeErr(errCode || 'error', msg || 'Something went wrong.', status);
}

async function apiFetch(url, opts = {}, { isAi = false, raw = false } = {}) {
  let res;
  try {
    res = await fetch(url, { credentials: 'same-origin', ...opts });
  } catch (e) {
    if (e?.name === 'AbortError' || opts.signal?.aborted) {
      throw makeErr('cancelled', 'Cancelled');
    }
    throw makeErr(isAi ? 'unreachable' : 'unavailable', 'Cannot reach Engager.');
  }
  if (!res.ok) {
    const message = res.headers.get('upload-message');
    const body = opts.method === 'HEAD' && message ? { message } : await parseErrorBody(res);
    throw mapHttpError(res.status, body, isAi);
  }
  if (raw) return res;
  const text = await res.text();
  return text ? JSON.parse(text) : {};
}

async function ensureMe(force = false) {
  if (!force && me && authState === 'signed_in') return me;
  if (!force && mePromise) return mePromise;
  mePromise = (async () => {
    let res;
    try {
      res = await fetch('/api/me', { credentials: 'same-origin' });
    } catch {
      authState = 'offline';
      mePromise = null;
      throw makeErr('unavailable', 'Cannot reach Engager.');
    }
    if (res.status === 401) {
      mePromise = null;
      handleAuthLost(false);
      return null;
    }
    if (!res.ok) {
      const body = await parseErrorBody(res);
      mePromise = null;
      throw mapHttpError(res.status, body, false);
    }
    me = await res.json();
    authState = 'signed_in';
    return me;
  })();
  return mePromise;
}

function emitKind(kind) {
  const m = store[kind];
  const hasPendingWrites = totalInFlight() > 0;
  if (colSubs[kind]) {
    const snap = {
      docs: [...m.entries()].map(([id, body]) => ({ id, data: () => body })),
      metadata: { hasPendingWrites },
    };
    for (const sub of colSubs[kind]) {
      try { sub.onNext(snap); } catch (e) { console.error(e); }
    }
  }
  for (const [path, list] of docSubs.entries()) {
    const [c, id] = path.split('/');
    if (c !== kind) continue;
    const exists = m.has(id);
    const body = m.get(id);
    const snap = { exists, data: () => body };
    for (const sub of list) {
      try { sub.onNext(snap); } catch (e) { console.error(e); }
    }
  }
}

function emitDoc(path) {
  const list = docSubs.get(path);
  if (!list || !list.length) return;
  const [kind, id] = path.split('/');
  const m = store[kind];
  const exists = !!m?.has(id);
  const body = m?.get(id);
  const snap = { exists, data: () => body };
  for (const sub of list) {
    try { sub.onNext(snap); } catch (e) { console.error(e); }
  }
}

async function runSync(forceSince = null) {
  if (authState === 'signed_out') return;
  if (syncInFlight) {
    syncQueued = true;
    return;
  }
  syncInFlight = true;
  syncQueued = false;
  const startEpoch = writeEpoch;
  const since = forceSince !== null ? forceSince : (initialLoaded ? rev : 0);
  try {
    const data = await apiFetch('/api/sync?since=' + encodeURIComponent(since));
    const sRev = Number(data.rev) || 0;
    const sDocs = Array.isArray(data.docs) ? data.docs : [];
    const sGone = Array.isArray(data.gone) ? data.gone : [];
    const changed = new Set();

    if (since === 0) {
      const next = {
        targets: new Map(),
        lessons: new Map(),
        posts: new Map(),
        drafts: new Map(),
        guide: new Map(),
      };
      for (const [kind, id, body] of sDocs) {
        if (next[kind]) next[kind].set(id, body);
      }
      // Preserve any local doc that was written while this sync was in flight
      for (const kind of KINDS) {
        for (const [id, body] of store[kind].entries()) {
          const path = kind + '/' + id;
          if ((inFlight.get(path) || 0) > 0 || (touchedEpoch.get(path) || 0) > startEpoch) {
            next[kind].set(id, body);
          }
        }
        store[kind] = next[kind];
        changed.add(kind);
      }
    } else {
      for (const [kind, id, body] of sDocs) {
        if (!store[kind]) continue;
        const path = kind + '/' + id;
        if ((inFlight.get(path) || 0) > 0) continue;
        if ((touchedEpoch.get(path) || 0) > startEpoch && (localRev.get(path) || 0) >= sRev) continue;
        if (sameVal(store[kind].get(id), body)) continue;
        store[kind].set(id, body);
        changed.add(kind);
      }
      for (const [kind, id] of sGone) {
        if (!store[kind]) continue;
        const path = kind + '/' + id;
        if ((inFlight.get(path) || 0) > 0) continue;
        if ((touchedEpoch.get(path) || 0) > startEpoch && (localRev.get(path) || 0) >= sRev) continue;
        if (store[kind].delete(id)) changed.add(kind);
      }
    }

    if (sRev > rev) rev = sRev;
    const wasLoaded = initialLoaded;
    initialLoaded = true;

    for (const kind of changed) emitKind(kind);

    if (!wasLoaded) {
      connectEvents();
    }

    // If a write completed while this sync was in flight, or a newer rev arrived, catch up
    if (targetRev > rev) syncQueued = true;
  } catch (e) {
    if (e?.code === 'sign_in') return;
    throw e;
  } finally {
    syncInFlight = false;
    if (syncQueued && authState === 'signed_in') {
      syncQueued = false;
      runSync().catch(() => {});
    }
  }
}

function requestSync(hintRev = 0, force = false) {
  if (hintRev > targetRev) targetRev = hintRev;
  if (!force && hintRev > 0 && hintRev <= rev && !syncInFlight) return Promise.resolve();
  return runSync().catch(() => {});
}

function startInitialSync() {
  if (initialLoaded) return Promise.resolve();
  if (!initialSyncPromise) {
    initialSyncPromise = runSync(0).catch((e) => {
      initialSyncPromise = null;
      if (e?.code !== 'sign_in') {
        for (const kind of Object.keys(colSubs)) {
          for (const sub of colSubs[kind]) sub.onErr?.(e);
        }
        for (const list of docSubs.values()) {
          for (const sub of list) sub.onErr?.(e);
        }
      }
    });
  }
  return initialSyncPromise;
}

function scheduleReconnect() {
  if (authState !== 'signed_in' || esRetryTimer) return;
  const delay = esRetryDelay;
  esRetryDelay = Math.min(esRetryDelay * 2, 10000);
  esRetryTimer = setTimeout(() => {
    esRetryTimer = null;
    if (authState === 'signed_in' && initialLoaded) connectEvents();
  }, delay);
}

async function probeAfterStreamError() {
  if (probeInFlight || authState === 'signed_out') return;
  probeInFlight = true;
  try {
    const res = await fetch('/api/me', { credentials: 'same-origin' });
    if (res.status === 401) {
      handleAuthLost(true);
      return;
    }
    scheduleReconnect();
  } catch {
    scheduleReconnect();
  } finally {
    probeInFlight = false;
  }
}

function connectEvents() {
  if (authState !== 'signed_in' || !initialLoaded) return;
  if (es && es.readyState !== EventSource.CLOSED) return;
  clearTimeout(esRetryTimer);
  esRetryTimer = null;
  try {
    const src = new EventSource('/api/events');
    es = src;
    src.onopen = () => {
      if (es !== src) return;
      esRetryDelay = 500;
      if (esDisconnected) {
        esDisconnected = false;
        requestSync(0, true);
      }
    };
    src.onmessage = (e) => {
      if (es !== src) return;
      const r = Number(e.data);
      if (Number.isFinite(r) && r > 0) {
        if (r > rev) requestSync(r);
      } else {
        requestSync(0, true);
      }
    };
    src.onerror = () => {
      if (es !== src) return;
      esDisconnected = true;
      try { src.close(); } catch {}
      es = null;
      probeAfterStreamError();
    };
  } catch {
    esDisconnected = true;
    scheduleReconnect();
  }
}

addEventListener('online', () => {
  if (authState === 'signed_in' && initialLoaded) {
    esRetryDelay = 500;
    connectEvents();
    requestSync(0, true);
    window.engager?._flushAll?.();
  }
});

document.addEventListener('visibilitychange', () => {
  if (document.hidden) return;
  if (authState === 'signed_in' && initialLoaded) {
    if (!es || es.readyState === EventSource.CLOSED) {
      esRetryDelay = 500;
      esDisconnected = true;
      connectEvents();
    }
    requestSync(0, true);
  } else if (authState === 'signed_out') {
    recoverAuth();
  }
});

async function doWrite(path, method, body, writeOpts = {}) {
  const [kind, id] = path.split('/');
  if (!store[kind] || !id) throw makeErr('invalid_argument', 'Invalid document path.');
  inFlight.set(path, (inFlight.get(path) || 0) + 1);
  touchedEpoch.set(path, ++writeEpoch);
  try {
    const opts = { method };
    if (method !== 'DELETE') {
      opts.headers = { 'content-type': 'application/json' };
      opts.body = JSON.stringify(body);
    }
    if (writeOpts?.keepalive && (!opts.body || new Blob([opts.body]).size < 60000)) {
      opts.keepalive = true;
    }
    const res = await apiFetch('/api/docs/' + encodeURIComponent(kind) + '/' + encodeURIComponent(id), opts);
    const wRev = Number(res?.rev) || 0;
    let stored = body;
    if (stored && typeof stored === 'object' && Object.prototype.hasOwnProperty.call(stored, 'proof_base')) {
      const { proof_base, ...rest } = stored;
      stored = rest;
    }
    if (method === 'PUT') {
      store[kind].set(id, clone(stored));
    } else if (method === 'PATCH') {
      store[kind].set(id, deepMerge(store[kind].get(id) || {}, clone(stored)));
    } else if (method === 'DELETE') {
      store[kind].delete(id);
    }
    touchedEpoch.set(path, ++writeEpoch);
    if (wRev > 0) localRev.set(path, wRev);

    const n = (inFlight.get(path) || 1) - 1;
    if (n <= 0) inFlight.delete(path); else inFlight.set(path, n);

    if (wRev > 0) {
      if (wRev === rev + 1 && !syncInFlight) {
        rev = wRev;
      } else if (wRev > rev) {
        requestSync(wRev);
      }
      broadcast({ type: 'changed', rev: wRev });
    }
    emitKind(kind);
    return res;
  } catch (e) {
    const n = (inFlight.get(path) || 1) - 1;
    if (n <= 0) inFlight.delete(path); else inFlight.set(path, n);
    throw e;
  }
}

const dbApi = {
  collection(kind) {
    return {
      limit() { return this; },
      onSnapshot(onNext, onErr) {
        if (!colSubs[kind]) colSubs[kind] = [];
        const sub = { onNext, onErr };
        colSubs[kind].push(sub);
        if (initialLoaded) {
          queueMicrotask(() => emitKind(kind));
        } else {
          startInitialSync();
        }
        return () => {
          const i = colSubs[kind].indexOf(sub);
          if (i >= 0) colSubs[kind].splice(i, 1);
        };
      },
    };
  },
  doc(path) {
    return {
      set(body, opts) { return doWrite(path, 'PUT', body, opts); },
      update(patch, opts) { return doWrite(path, 'PATCH', patch, opts); },
      delete(opts) { return doWrite(path, 'DELETE', undefined, opts); },
      onSnapshot(onNext, onErr) {
        if (!docSubs.has(path)) docSubs.set(path, []);
        const sub = { onNext, onErr };
        docSubs.get(path).push(sub);
        if (initialLoaded) {
          queueMicrotask(() => emitDoc(path));
        } else {
          startInitialSync();
        }
        return () => {
          const list = docSubs.get(path);
          if (!list) return;
          const i = list.indexOf(sub);
          if (i >= 0) list.splice(i, 1);
        };
      },
    };
  },
};

const MEDIA_PART_BYTES = 32 * 1024 * 1024;

const MEDIA_RETRY_DELAYS = [1000, 2000, 4000, 8000, 15000, 30000];

function waitForUploadRetry(ms) {
  return new Promise(resolve => {
    const ready = () => {
      clearTimeout(timer);
      window.removeEventListener('online', ready);
      resolve();
    };
    const timer = setTimeout(ready, ms);
    window.addEventListener('online', ready);
  });
}

async function uploadParts(file, progress) {
  let link, offset = 0, best = 0, step = 0, deadline = 0, resume = false, lastError;
  const fetchPart = opts => apiFetch(link.url, { credentials: 'omit', ...opts }, { raw: true });
  const offsetOf = r => {
    const offset = r.headers.get('upload-offset');
    if (!/^\d+$/.test(offset ?? '') || Number(offset) > file.size) throw makeErr('file', 'Invalid upload offset.');
    return Number(offset);
  };
  const advance = next => {
    offset = next;
    if (offset > best) {
      best = offset;
      deadline = 0;
      step = 0;
    }
    progress?.(Math.round(100 * offset / file.size));
  };
  progress?.(0);
  while (offset < file.size) {
    if (deadline && performance.now() >= deadline) throw lastError;
    try {
      link ??= await apiFetch('/api/files/upload', {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ name: file.name, type: file.type, size: file.size }),
      });
      if (resume) {
        advance(offsetOf(await fetchPart({ method: 'HEAD', headers: { 'Tus-Resumable': link.headers['Tus-Resumable'] } })));
        if (offset === file.size) break;
      }
      const end = Math.min(file.size, offset + link.partBytes);
      const next = offsetOf(await fetchPart({
        method: link.method, headers: { ...link.headers, 'Upload-Offset': String(offset) }, body: file.slice(offset, end),
      }));
      if (next !== end) throw makeErr('file', 'The upload did not advance as expected.');
      advance(next);
      resume = false;
    } catch (e) {
      const status = e?.status;
      if (!(!status && e?.code === 'unavailable') && !(status === 409 && e?.code === 'upload_offset') && ![408, 423, 429].includes(status) && !(status >= 500 && status < 600)) throw e;
      const now = performance.now();
      deadline ||= now + 120000;
      lastError = e;
      resume = !!link;
      const delay = MEDIA_RETRY_DELAYS[Math.min(step++, MEDIA_RETRY_DELAYS.length - 1)];
      if (now >= deadline) throw e;
      await waitForUploadRetry(Math.min(delay, deadline - now));
    }
  }
  return { id: link.fileId, contentType: link.contentType || file.type, sizeBytes: file.size };
}

const assetsApi = {
  async upload(file, progress) {
    if (file.size > MEDIA_PART_BYTES) return uploadParts(file, progress);
    const res = await apiFetch('/api/files', {
      method: 'POST',
      headers: {
        'content-type': file.type || 'application/octet-stream',
        'x-file-name': encodeURIComponent(file.name || 'file'),
      },
      body: file,
    });
    return {
      id: res.id,
      contentType: res.contentType || file.type,
      sizeBytes: res.sizeBytes,
    };
  },
  async delete(id) {
    await apiFetch('/api/files/' + encodeURIComponent(id), { method: 'DELETE' });
  },
};

function parseJsonAnswer(text) {
  const s = String(text || '').trim();
  if (!s) throw makeErr('provider', 'No answer came back. Your text is unchanged.');
  try { return JSON.parse(s); } catch {}
  for (const m of s.matchAll(/```(?:json)?\s*([\s\S]*?)```/gi)) {
    try { return JSON.parse(m[1].trim()); } catch {}
  }
  const a = s.indexOf('{'), b = s.lastIndexOf('}');
  if (a >= 0 && b > a) {
    try { return JSON.parse(s.slice(a, b + 1)); } catch {}
  }
  // Balanced brace scan fallback when prose before/after JSON contains stray braces
  for (let i = 0; i < s.length; i++) {
    if (s[i] !== '{') continue;
    let depth = 0, inStr = false, esc = false;
    for (let j = i; j < s.length; j++) {
      const c = s[j];
      if (inStr) {
        if (esc) esc = false;
        else if (c === '\\') esc = true;
        else if (c === '"') inStr = false;
      } else {
        if (c === '"') inStr = true;
        else if (c === '{') depth++;
        else if (c === '}' && --depth === 0) {
          try { return JSON.parse(s.slice(i, j + 1)); } catch { break; }
        }
      }
    }
  }
  throw makeErr('provider', 'Could not read the answer. Your text is unchanged.');
}

const sampleApi = {
  async json(prompt, opts = {}) {
    if (opts.signal?.aborted) throw makeErr('cancelled', 'Cancelled');
    const res = await apiFetch('/api/ai', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ prompt }),
      signal: opts.signal,
    }, { isAi: true });
    return parseJsonAnswer(res.text);
  },
};

const downloadsApi = {
  async save({ filename, data }) {
    const blob = data instanceof Blob ? data : new Blob([data]);
    const url = URL.createObjectURL(blob);
    try {
      const a = document.createElement('a');
      a.href = url;
      a.download = filename || 'file';
      a.rel = 'noopener';
      document.body.append(a);
      a.click();
      a.remove();
    } finally {
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    }
  },
};

window.claude = {
  async use(name) {
    let info;
    try {
      info = await ensureMe();
    } catch {
      return null;
    }
    if (!info) return null;
    if (name === 'db') return dbApi;
    if (name === 'assets') return assetsApi;
    if (name === 'sample') return info.ai ? sampleApi : null;
    if (name === 'downloads') return downloadsApi;
    return null;
  },
};

window.engager = {
  me: () => me,
  authState: () => authState,
  onAuthChange(fn) {
    authListeners.add(fn);
    return () => authListeners.delete(fn);
  },
  saveView,
  savedView() {
    try {
      const v = sessionStorage.getItem(VIEW_KEY);
      if (v) sessionStorage.removeItem(VIEW_KEY);
      return v || '';
    } catch { return ''; }
  },
  saveFlowerRect(r) {
    try {
      if (r && r.width) sessionStorage.setItem(FLOWER_KEY, JSON.stringify({ left: r.left, top: r.top, width: r.width }));
    } catch {}
  },
  takeFlowerRect() {
    try {
      const raw = sessionStorage.getItem(FLOWER_KEY);
      if (!raw) return null;
      sessionStorage.removeItem(FLOWER_KEY);
      return JSON.parse(raw);
    } catch { return null; }
  },
  async connections() {
    return await apiFetch('/api/connections');
  },
  async removeConnection(id) {
    await apiFetch('/api/connections/' + encodeURIComponent(id), { method: 'DELETE' });
  },
  async saveAiKey({ provider, key }, signal) {
    const res = await apiFetch('/api/ai/key', {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ provider, key }),
      signal,
    }, { isAi: true });
    const model = res?.model || '';
    const models = Array.isArray(res?.models) ? res.models : (model ? [model] : []);
    if (me) me.ai = { provider: res?.provider || provider, model, hint: res?.hint || key.slice(-4) };
    broadcast({ type: 'ai_changed' });
    return { ai: me?.ai, models };
  },
  async setAiModel(model) {
    const res = await apiFetch('/api/ai/key', {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ model }),
    }, { isAi: true });
    if (me?.ai) me.ai.model = res?.model || model;
    const models = Array.isArray(res?.models) ? res.models : [];
    broadcast({ type: 'ai_changed' });
    return { ai: me?.ai, models };
  },
  async removeAiKey() {
    await apiFetch('/api/ai/key', { method: 'DELETE' });
    if (me) me.ai = null;
    broadcast({ type: 'ai_changed' });
  },
  async aiModels() {
    const r = await apiFetch('/api/ai/models', {}, { isAi: true });
    return Array.isArray(r) ? r : (Array.isArray(r?.models) ? r.models : []);
  },
  aiJson(prompt, opts) {
    return sampleApi.json(prompt, opts);
  },
  async importDocs(docs) {
    const res = await apiFetch('/api/import', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ docs }),
    });
    await requestSync(0, true);
    broadcast({ type: 'changed', rev });
    return res;
  },
  async logout() {
    closeEvents();
    try {
      await fetch('/auth/logout', { method: 'POST', credentials: 'same-origin' });
    } catch {}
    clearAdapterSession();
    broadcast({ type: 'signed_out' });
    handleAuthLost(false);
  },
  authLost() {
    handleAuthLost(true);
  },
  checkAuth: recoverAuth,
  syncNow: () => requestSync(0, true),
  syncFull: () => runSync(0),
};
})();
