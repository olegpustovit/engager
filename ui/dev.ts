// In-memory Engager contract server for development and tests.
// Reads private seed data from prototype/seed/ops.json (outside git) when present.
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { extname, join, resolve } from "node:path";
import { open, unlink } from "node:fs/promises";
import { tmpdir } from "node:os";

const uiDir = resolve(import.meta.dir);
const distDir = join(uiDir, "dist");

const args = new Set(process.argv.slice(2));
const serveDist = args.has("--dist") || process.env.ENGAGER_DIST === "1";
const enableTest = args.has("--test") || process.env.ENGAGER_TEST === "1";
const portArg = process.argv.find((a) => a.startsWith("--port="))?.slice(7);
const port = Number(portArg || process.env.PORT || 5173);
const host = process.env.HOST || "127.0.0.1";

const CSP =
  "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; media-src 'self' blob:; frame-ancestors 'none'; base-uri 'none'; form-action 'self'";
const BLOB_CSP = "sandbox; default-src 'none'";
const KINDS = new Set(["targets", "lessons", "posts", "drafts", "guide"]);
const ID_RE = /^[A-Za-z0-9._-]{1,80}$/;
const MAX_DOC_BYTES = 256 * 1024;
const MAX_FILE_BYTES = 1024 * 1024 * 1024;
const MAX_REQUEST_BYTES = 95 * 1024 * 1024;
const USER_FILE_BYTES = 10 * MAX_FILE_BYTES;
const PART_BYTES = 32 * 1024 * 1024;
const TUS = "1.0.0";
let fileDir: string | undefined;
function localFile(id: string) {
  fileDir ??= mkdtempSync(join(tmpdir(), "engager-dev-"));
  return join(fileDir, id);
}
process.on("exit", () => { if (fileDir) rmSync(fileDir, { recursive: true, force: true }); });
process.once("SIGTERM", () => process.exit());
const MAX_IMPORT_BYTES = 16 * 1024 * 1024;
const MAX_AI_PROMPT_BYTES = 100 * 1024;

const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".woff2": "font/woff2",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".ico": "image/x-icon",
};

const PROVIDERS: Record<string, string[]> = {
  anthropic: ["claude-sonnet-5-6", "claude-opus-5-6", "claude-haiku-5-5"],
  openai: ["gpt-5.4-mini", "gpt-5.4", "o4-mini"],
  openrouter: ["anthropic/claude-sonnet-5-6", "openai/gpt-5.4-mini"],
  groq: ["openai/gpt-oss-20b", "openai/gpt-oss-120b"],
};

function todayIso(): string {
  const d = new Date();
  return (
    d.getFullYear() +
    "-" +
    String(d.getMonth() + 1).padStart(2, "0") +
    "-" +
    String(d.getDate()).padStart(2, "0")
  );
}

function defaultGuide() {
  return {
    x: 15,
    linkedin: 15,
    min: 0,
    max: 50000,
    who: "",
    topics: "",
    skip: "",
    voice: "",
    own: "",
    facts: "",
    by: "me",
    updated: todayIso(),
  };
}

function isGuideUntouched(g: any): boolean {
  if (!g) return true;
  return (
    g.x === 15 &&
    g.linkedin === 15 &&
    g.min === 0 &&
    g.max === 50000 &&
    !g.who &&
    !g.topics &&
    !g.skip &&
    !g.voice &&
    !g.own &&
    !g.facts
  );
}

// Reorder object keys the exact way PostgreSQL jsonb does: UTF-8 byte length, then bytewise.
function jsonbKeyCmp(a: string, b: string): number {
  const ba = Buffer.from(a, "utf8");
  const bb = Buffer.from(b, "utf8");
  if (ba.length !== bb.length) return ba.length - bb.length;
  return Buffer.compare(ba, bb);
}

function jsonbNorm<T>(v: T): T {
  if (v === null || typeof v !== "object") return v;
  if (Array.isArray(v)) return v.map((x) => jsonbNorm(x)) as unknown as T;
  const out: Record<string, any> = {};
  for (const k of Object.keys(v as Record<string, any>).sort(jsonbKeyCmp)) {
    const val = (v as Record<string, any>)[k];
    if (val !== undefined) out[k] = jsonbNorm(val);
  }
  return out as T;
}

function clone<T>(v: T): T {
  return jsonbNorm(JSON.parse(JSON.stringify(v)));
}

function deepMerge(a: any, b: any): any {
  const out = a && typeof a === "object" && !Array.isArray(a) ? { ...a } : {};
  for (const k of Object.keys(b)) {
    const v = b[k];
    out[k] =
      k !== "proof" && v && typeof v === "object" && !Array.isArray(v)
        ? deepMerge(out[k] || {}, v)
        : v;
  }
  return out;
}

const PROOF_KINDS = new Set(["spelling", "grammar", "punctuation", "word_choice"]);

function validateProof(proof: any): string | null {
  if (proof === null || proof === undefined) return null;
  if (typeof proof !== "object" || Array.isArray(proof)) return "proof must be an object or null.";
  if (!Array.isArray(proof.fixes) || proof.fixes.length > 200) return "Invalid proof.fixes.";
  if (!Array.isArray(proof.kept) || proof.kept.length > 200) return "Invalid proof.kept.";
  if (typeof proof.at !== "string" || !proof.at || proof.at.length > 2000) return "Invalid proof.at.";
  for (const f of proof.fixes) {
    if (!f || typeof f !== "object" || Array.isArray(f)) return "Invalid proof fix.";
    if (!Number.isInteger(f.at) || f.at < 0) return "Invalid proof fix offset.";
    if (typeof f.was !== "string" || f.was.length > 2000) return "Invalid proof fix was.";
    if (typeof f.now !== "string" || f.now.length > 2000) return "Invalid proof fix now.";
    if (typeof f.why !== "string" || f.why.length > 2000) return "Invalid proof fix why.";
    if (!PROOF_KINDS.has(f.kind)) return "Invalid proof fix kind.";
  }
  for (const kp of proof.kept) {
    if (!Array.isArray(kp) || kp.length !== 2) return "Invalid proof kept entry.";
    if (typeof kp[0] !== "string" || kp[0].length > 2000 || typeof kp[1] !== "string" || kp[1].length > 2000) {
      return "Invalid proof kept strings.";
    }
  }
  return null;
}

function chosenText(kind: string, body: any): string {
  if (!body) return "";
  return kind === "targets" ? String(body.reply ?? body.draft ?? "") : String(body.text ?? "");
}

function findSeedPath(): string | null {
  const candidates = [
    process.env.SEED_FILE,
    process.env.ENGAGER_SEED,
    resolve(uiDir, "../prototype/seed/ops.json"),
  ].filter(Boolean) as string[];
  for (const p of candidates) {
    if (existsSync(p)) return p;
  }
  return null;
}

const seedPath = findSeedPath();
const baseSeed: Array<{ path: string; body: any }> = seedPath
  ? JSON.parse(readFileSync(seedPath, "utf8"))
  : [];

type DocEntry = { body: any; rev: number };
type FileEntry = { name: string; contentType: string; size: number };
type Upload = FileEntry & { id: string; offset: number; writing: boolean; expires: number; draft?: string };
type ConnEntry = { id: string; name: string; created: string; lastUsed: string | null };

interface State {
  rev: number;
  docs: Record<string, Map<string, DocEntry>>;
  gone: Map<string, number>; // "kind/id" -> rev
  files: Map<string, FileEntry>;
  uploads: Map<string, Upload>;
  user: { name: string; email: string };
  ai: { provider: string; model: string; hint: string } | null;
  connections: ConnEntry[];
  signedIn: boolean;
  validToken: string;
  strictAuth: boolean;
  syncCalls: number;
  writeDelayMs: number;
  offline: boolean;
  aiConfig: {
    delayMs: number;
    status: number;
    error: string;
    message: string;
    keyStatus: number;
    keyError: string;
    mode: "auto" | "fixed" | "map";
    fixedText: string;
    answers: Record<string, { text?: string; lines?: string[]; notes?: any[] }>;
    prompts: string[];
  };
  failQueue: Array<{ match: string; status: number; error: string; message?: string; drop?: boolean }>;
}

const sseClients = new Set<ReadableStreamDefaultController<Uint8Array>>();
const enc = new TextEncoder();

function broadcastRev(r: number) {
  const chunk = enc.encode(`data: ${r}\n\n`);
  for (const c of [...sseClients]) {
    try {
      c.enqueue(chunk);
    } catch {
      sseClients.delete(c);
    }
  }
}

function dropAllSse() {
  for (const c of [...sseClients]) {
    try {
      c.close();
    } catch {}
    sseClients.delete(c);
  }
}

let state: State;

function resetState(opts: {
  useSeed?: boolean;
  ops?: Array<{ path: string; body: any }>;
  signedIn?: boolean;
  strictAuth?: boolean;
  writeDelayMs?: number;
  offline?: boolean;
  user?: { name: string; email: string };
  ai?: { provider: string; model: string; hint: string } | null;
  connections?: ConnEntry[];
} = {}) {
  if (fileDir) rmSync(fileDir, { recursive: true, force: true });
  fileDir = undefined;
  state = {
    rev: 1,
    docs: {
      targets: new Map(),
      lessons: new Map(),
      posts: new Map(),
      drafts: new Map(),
      guide: new Map(),
    },
    gone: new Map(),
    files: new Map(),
    uploads: new Map(),
    user: opts.user ?? { name: "Dev User", email: "dev@engager.local" },
    ai: opts.ai !== undefined ? opts.ai : null,
    connections: opts.connections ?? [
      { id: "conn-claude", name: "Claude Code", created: "2026-12-20T10:00:00Z", lastUsed: "2026-12-24T09:15:00Z" },
    ],
    signedIn: opts.signedIn ?? !args.has("--signed-out"),
    validToken: "dev-session-1",
    strictAuth: opts.strictAuth ?? args.has("--strict-auth"),
    syncCalls: 0,
    writeDelayMs: opts.writeDelayMs ?? 0,
    offline: opts.offline ?? false,
    aiConfig: {
      delayMs: 80,
      status: 200,
      error: "",
      message: "",
      keyStatus: 200,
      keyError: "",
      mode: "auto",
      fixedText: "",
      answers: {},
      prompts: [],
    },
    failQueue: [],
  };

  state.docs.guide.set("main", { body: jsonbNorm(defaultGuide()), rev: 1 });

  const initial = [...(opts.useSeed === false ? [] : baseSeed), ...(opts.ops || [])];
  for (const item of initial) {
    if (!item?.path || !item.body) continue;
    const [kind, id] = item.path.split("/");
    if (KINDS.has(kind) && id) {
      state.docs[kind].set(id, { body: clone(item.body), rev: 1 });
    }
  }
}

resetState();

function json(data: unknown, status = 200, extra: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
      ...extra,
    },
  });
}

function errResp(status: number, code: string, message: string): Response {
  return json({ error: code, message }, status);
}

function getCookie(req: Request, name: string): string | null {
  const raw = req.headers.get("cookie") || "";
  for (const part of raw.split(";")) {
    const [k, ...rest] = part.trim().split("=");
    if (k === name) return rest.join("=");
  }
  return null;
}

function isAuthenticated(req: Request): boolean {
  if (!state.signedIn) return false;
  const tok = getCookie(req, "engager_session");
  if (tok === "out") return false;
  if (state.strictAuth) return tok === state.validToken;
  return true;
}

function sameOriginOk(req: Request): boolean {
  if (req.method === "GET" || req.method === "HEAD") return true;
  const origin = req.headers.get("origin");
  if (!origin) return true;
  const hostHdr = req.headers.get("host");
  try {
    return new URL(origin).host === hostHdr;
  } catch {
    return false;
  }
}

function validateDocPath(kind: string, id: string): string | null {
  if (!KINDS.has(kind)) return "Unknown document kind.";
  if (!ID_RE.test(id)) return "Invalid document id.";
  if (kind === "guide" && id !== "main") return "Guide id must be main.";
  return null;
}

function validateUrlField(u: unknown): boolean {
  if (u == null || u === "") return true;
  return typeof u === "string" && /^https?:\/\//i.test(u);
}

function validateDocBody(kind: string, body: any, patchOnly?: any): string | null {
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return "Document body must be a JSON object.";
  }
  if (Buffer.byteLength(JSON.stringify(body)) > MAX_DOC_BYTES) {
    return "Document exceeds 256 KB limit.";
  }
  if (kind === "targets") {
    if (body.plat && body.plat !== "x" && body.plat !== "linkedin") return "Invalid platform.";
    if (body.status && !["todo", "done", "skipped"].includes(body.status)) return "Invalid status.";
    if (body.day && !/^\d{4}-\d{2}-\d{2}$/.test(body.day)) return "Invalid day.";
    const checkUrl = !patchOnly || patchOnly.url !== undefined;
    const checkReplyUrl = !patchOnly || patchOnly.replyUrl !== undefined;
    if ((checkUrl && !validateUrlField(body.url)) || (checkReplyUrl && !validateUrlField(body.replyUrl))) return "Invalid URL.";
    const pErr = validateProof(body.proof);
    if (pErr) return pErr;
  } else if (kind === "drafts") {
    if (body.plat && body.plat !== "x" && body.plat !== "linkedin") return "Invalid platform.";
    if (body.status && !["draft", "posted"].includes(body.status)) return "Invalid status.";
    if (!validateUrlField(body.url)) return "Invalid URL.";
    const pErr = validateProof(body.proof);
    if (pErr) return pErr;
  } else if (kind === "posts") {
    if (body.plat && body.plat !== "x" && body.plat !== "linkedin") return "Invalid platform.";
    if (body.kind && !["post", "reply"].includes(body.kind)) return "Invalid post kind.";
    if (!validateUrlField(body.url)) return "Invalid URL.";
  } else if (kind === "lessons") {
    if (body.kind && !["find", "write"].includes(body.kind)) return "Invalid lesson kind.";
  }
  return null;
}

function nextFail(path: string, method: string) {
  const key = `${method} ${path}`;
  const idx = state.failQueue.findIndex((f) => key.includes(f.match) || path.includes(f.match));
  if (idx < 0) return null;
  return state.failQueue.splice(idx, 1)[0];
}

function autoAiAnswer(prompt: string): string {
  if (prompt.includes('Return JSON only: {"lines":[...]')) {
    const raw = prompt.slice(prompt.lastIndexOf("\n\n") + 2);
    const lines: string[] = JSON.parse(raw);
    const joined = lines.join("\n");
    if (state.aiConfig.mode === "map") {
      const hit = state.aiConfig.answers[joined];
      if (hit) {
        const outLines = hit.lines ?? (hit.text != null ? hit.text.split("\n") : lines);
        return JSON.stringify({ lines: outLines, notes: hit.notes || [] });
      }
      return JSON.stringify({ lines, notes: [] });
    }
    const notes: any[] = [];
    const fixed = lines.map((l) => {
      let s = l;
      if (/\bconectors\b/.test(s)) { s = s.replace(/\bconectors\b/g, "connectors"); notes.push({ was: "conectors", now: "connectors", kind: "spelling", why: "Double n in connectors." }); }
      if (/\ba afternoon\b/.test(s)) { s = s.replace(/\ba afternoon\b/g, "an afternoon"); notes.push({ was: "a afternoon", now: "an afternoon", kind: "grammar", why: "Use an before a vowel sound." }); }
      if (/\ba eror\b/.test(s)) { s = s.replace(/\ba eror\b/g, "an error"); notes.push({ was: "a eror", now: "an error", kind: "spelling", why: "Use an and double r." }); }
      return s;
    });
    return JSON.stringify({ lines: fixed, notes });
  }
  return JSON.stringify({ text: "I replaced three connectors with one server.\n\nWould do it again." });
}

function serveStatic(pathname: string): Response {
  const base = serveDist ? distDir : uiDir;
  const rel = pathname === "/" ? "index.html" : pathname.replace(/^\//, "");

  // Reject path traversal
  const target = resolve(base, rel);
  if (!target.startsWith(base)) {
    return new Response("not found", { status: 404 });
  }

  // Known static files
  if (
    pathname !== "/" &&
    existsSync(target) &&
    !pathname.endsWith("/") &&
    (serveDist
      ? pathname.startsWith("/assets/")
      : /^\/(app\.css|layout\.css|proof\.css|learn\.css|real\.css|claude\.js|bloom\.js|motion\.js|data\.js|app\.js|drafts\.js|learn\.js|ai\.js|proof\.js|start\.js|fonts\/[^/]+\.woff2)$/.test(pathname))
  ) {
    const ext = extname(target);
    const bytes = readFileSync(target);
    const cache = pathname.startsWith("/assets/")
      ? "public, max-age=31536000, immutable"
      : "no-cache";
    return new Response(bytes, {
      status: 200,
      headers: {
        "content-type": MIME[ext] || "application/octet-stream",
        "cache-control": cache,
        "x-content-type-options": "nosniff",
      },
    });
  }

  if (pathname.startsWith("/assets/")) {
    return new Response("not found", { status: 404, headers: { "content-type": "text/plain" } });
  }

  const indexPath = join(base, "index.html");
  if (!existsSync(indexPath)) {
    return new Response("Run bun run build first", { status: 500 });
  }
  return new Response(readFileSync(indexPath), {
    status: 200,
    headers: {
      "content-type": "text/html; charset=utf-8",
      "cache-control": "no-cache",
      "content-security-policy": CSP,
      "referrer-policy": "same-origin",
      "x-content-type-options": "nosniff",
    },
  });
}

function mediaUsage() {
  let bytes = 0;
  for (const file of state.files.values()) bytes += file.size;
  for (const upload of state.uploads.values()) {
    if (upload.offset > 0 && upload.offset < upload.size && upload.expires > Date.now()) bytes += upload.size;
  }
  return bytes;
}

async function appendMedia(req: Request, upload: Upload, limit: number) {
  const file = await open(localFile(upload.id), "a");
  try {
    const reader = req.body?.getReader();
    if (!reader) return;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return;
      if (upload.offset + value.length > limit) throw new RangeError("File too large.");
      let written = 0;
      while (written < value.length) {
        const result = await file.write(value, written, value.length - written);
        written += result.bytesWritten;
        upload.offset += result.bytesWritten;
      }
    }
  } finally { await file.close(); }
}

const server = Bun.serve({
  hostname: host,
  port,
  idleTimeout: 255,
  maxRequestBodySize: MAX_REQUEST_BYTES,
  async fetch(req) {
    const url = new URL(req.url);
    const path = url.pathname;
    const method = req.method;

    // Health check (no auth)
    if (method === "GET" && path === "/healthz") {
      return new Response("ok", { status: 200, headers: { "content-type": "text/plain" } });
    }

    if (path === "/upload") {
      const key = url.searchParams.get("t") || "";
      const upload = state.uploads.get(key);
      if (!upload || upload.expires < Date.now()) return errResp(403, "upload_link", "This upload link is invalid or expired.");
      const headers = { "tus-resumable": TUS, "upload-offset": String(upload.offset), "cache-control": "no-store" };
      if (method === "HEAD") return new Response(null, { headers: { ...headers, "upload-length": String(upload.size) } });
      if (method !== "PATCH") return errResp(405, "method", "Use HEAD or PATCH.");
      if (upload.offset === 0 && mediaUsage() + upload.size > USER_FILE_BYTES) return errResp(413, "file_quota", "Your files can use at most 10 GB.");
      if (upload.writing) return errResp(423, "upload_busy", "Another request is writing this file.");
      if (req.headers.get("upload-offset") !== String(upload.offset)) return errResp(409, "upload_offset", "Use HEAD to find where to resume.");
      upload.writing = true;
      try {
        await appendMedia(req, upload, Math.min(upload.size, upload.offset + MAX_REQUEST_BYTES));
      } catch (e) {
        return errResp(e instanceof RangeError ? 413 : 400, "file", "The upload was incomplete.");
      } finally { upload.writing = false; }
      if (upload.offset === upload.size && !state.files.has(upload.id)) {
        const draft = upload.draft ? state.docs.drafts.get(upload.draft) : null;
        if (upload.draft && (!draft || draft.body.status === "posted")) return errResp(409, "draft", "That draft is unavailable.");
        state.files.set(upload.id, upload);
        if (draft) {
          draft.body = { ...draft.body, media: [...(draft.body.media || []), { id: upload.id, name: upload.name, type: upload.contentType }], updated: new Date().toISOString() };
          draft.rev = ++state.rev;
          broadcastRev(state.rev);
        }
      }
      return new Response(null, { status: 204, headers: { ...headers, "upload-offset": String(upload.offset) } });
    }

    // Test control endpoints (only when --test / ENGAGER_TEST=1)
    if (enableTest && path.startsWith("/__test/")) {
      if (method === "POST" && path === "/__test/reset") {
        const body = await req.json().catch(() => ({}));
        dropAllSse();
        resetState(body);
        return json({ ok: true, rev: state.rev });
      }
      if (method === "POST" && path === "/__test/auth") {
        const body = await req.json();
        state.signedIn = !!body.signedIn;
        if (body.user) state.user = body.user;
        if (!state.signedIn) dropAllSse();
        return json({ ok: true, signedIn: state.signedIn, user: state.user });
      }
      if (method === "POST" && path === "/__test/offline") {
        const body = await req.json();
        state.offline = !!body.offline;
        return json({ ok: true, offline: state.offline });
      }
      if (method === "POST" && path === "/__test/mutate") {
        const body = await req.json();
        const ops = Array.isArray(body) ? body : [body];
        for (const op of ops) {
          const [kind, id] = String(op.path || "").split("/");
          if (!KINDS.has(kind) || !id) continue;
          state.rev++;
          if (op.op === "delete") {
            state.docs[kind].delete(id);
            state.gone.set(`${kind}/${id}`, state.rev);
          } else {
            state.gone.delete(`${kind}/${id}`);
            const patchBody = op.op === "patch" ? { ...op.body } : op.body;
            if (op.op === "patch" && !Object.prototype.hasOwnProperty.call(patchBody, "proof")) {
              if ((kind === "targets" && (patchBody.reply !== undefined || patchBody.draft !== undefined)) || (kind === "drafts" && patchBody.text !== undefined)) {
                patchBody.proof = null;
              }
            }
            const next =
              op.op === "patch"
                ? jsonbNorm(deepMerge(state.docs[kind].get(id)?.body || {}, patchBody))
                : clone(patchBody);
            state.docs[kind].set(id, { body: next, rev: state.rev });
          }
        }
        if (!body.silent) broadcastRev(state.rev);
        return json({ ok: true, rev: state.rev });
      }
      if (method === "POST" && path === "/__test/drop-sse") {
        dropAllSse();
        return json({ ok: true });
      }
      if (method === "POST" && path === "/__test/ai") {
        const body = await req.json();
        Object.assign(state.aiConfig, body);
        return json({ ok: true });
      }
      if (method === "POST" && path === "/__test/delay") {
        const body = await req.json();
        state.writeDelayMs = Math.max(0, Number(body.writeDelayMs) || 0);
        return json({ ok: true, writeDelayMs: state.writeDelayMs });
      }
      if (method === "POST" && path === "/__test/fail") {
        const body = await req.json();
        if (Array.isArray(body)) state.failQueue.push(...body);
        else state.failQueue.push(body);
        return json({ ok: true, queued: state.failQueue.length });
      }
      if (method === "GET" && path === "/__test/state") {
        const flat: Record<string, any> = {};
        for (const kind of KINDS) {
          for (const [id, entry] of state.docs[kind].entries()) {
            flat[`${kind}/${id}`] = entry.body;
          }
        }
        return json({
          rev: state.rev,
          signedIn: state.signedIn,
          syncCalls: state.syncCalls,
          ai: state.ai,
          connections: state.connections,
          files: [...state.files.keys()],
          prompts: state.aiConfig.prompts,
          docs: flat,
        });
      }
      return errResp(404, "not_found", "Unknown test endpoint.");
    }

    // Auth endpoints
    if (method === "GET" && (path === "/auth/login" || path === "/auth/callback")) {
      const next = url.searchParams.get("next") || "/";
      const safeNext = next.startsWith("/") && !next.startsWith("//") ? next : "/";
      state.signedIn = true;
      return new Response(null, {
        status: 302,
        headers: {
          location: safeNext,
          "set-cookie": `engager_session=${state.validToken}; HttpOnly; SameSite=Lax; Path=/`,
        },
      });
    }
    if (method === "POST" && path === "/auth/logout") {
      if (!sameOriginOk(req)) return errResp(403, "origin", "Request blocked.");
      state.signedIn = false;
      dropAllSse();
      return json(
        { ok: true },
        200,
        { "set-cookie": "engager_session=out; HttpOnly; SameSite=Lax; Path=/; Max-Age=0" },
      );
    }

    // Same-origin check on mutating requests
    if (!sameOriginOk(req)) {
      return errResp(403, "origin", "Request blocked.");
    }

    // Fault injection for tests
    if (enableTest && (path.startsWith("/api/") || path.startsWith("/_blob/"))) {
      if (state.offline && path.startsWith("/api/docs/") && method !== "GET") {
        return errResp(503, "unavailable", "Offline in test.");
      }
      const f = nextFail(path, method);
      if (f) {
        return errResp(f.status, f.error, f.message || f.error);
      }
    }

    // Protected API and blob routes
    if (path.startsWith("/api/") || path.startsWith("/_blob/")) {
      if (!isAuthenticated(req)) {
        return json({ error: "sign_in" }, 401);
      }
    }

    // GET /api/me
    if (method === "GET" && path === "/api/me") {
      return json({ name: state.user.name, email: state.user.email, ai: state.ai });
    }

    // GET /api/sync?since=N
    if (method === "GET" && path === "/api/sync") {
      state.syncCalls++;
      const since = Math.max(0, parseInt(url.searchParams.get("since") || "0", 10) || 0);
      const outDocs: Array<[string, string, any]> = [];
      const outGone: Array<[string, string]> = [];

      if (since === 0) {
        // targets: newest 1000 by day
        const targets = [...state.docs.targets.entries()]
          .sort((a, b) => String(b[1].body.day || "").localeCompare(String(a[1].body.day || "")))
          .slice(0, 1000);
        for (const [id, e] of targets) outDocs.push(["targets", id, e.body]);

        // posts: newest 1000 by date
        const posts = [...state.docs.posts.entries()]
          .sort((a, b) => String(b[1].body.date || "").localeCompare(String(a[1].body.date || "")))
          .slice(0, 1000);
        for (const [id, e] of posts) outDocs.push(["posts", id, e.body]);

        for (const kind of ["lessons", "drafts", "guide"]) {
          for (const [id, e] of state.docs[kind].entries()) {
            outDocs.push([kind, id, e.body]);
          }
        }
      } else {
        for (const kind of KINDS) {
          for (const [id, e] of state.docs[kind].entries()) {
            if (e.rev > since) outDocs.push([kind, id, e.body]);
          }
        }
        for (const [p, r] of state.gone.entries()) {
          if (r > since) {
            const [kind, id] = p.split("/");
            outGone.push([kind, id]);
          }
        }
      }
      return json({ rev: state.rev, docs: outDocs, gone: outGone });
    }

    // GET /api/events (SSE)
    if (method === "GET" && path === "/api/events") {
      let ctrl!: ReadableStreamDefaultController<Uint8Array>;
      const stream = new ReadableStream<Uint8Array>({
        start(c) {
          ctrl = c;
          sseClients.add(c);
          c.enqueue(enc.encode(`data: ${state.rev}\n\n`));
        },
        cancel() {
          sseClients.delete(ctrl);
        },
      });
      return new Response(stream, {
        status: 200,
        headers: {
          "content-type": "text/event-stream",
          "cache-control": "no-cache",
          "x-content-type-options": "nosniff",
        },
      });
    }

    // /api/docs/{kind}/{id}
    if (path.startsWith("/api/docs/")) {
      const parts = path.slice("/api/docs/".length).split("/");
      if (parts.length !== 2) return errResp(400, "invalid_path", "Invalid document path.");
      const kind = decodeURIComponent(parts[0]);
      const id = decodeURIComponent(parts[1]);
      const pathErr = validateDocPath(kind, id);
      if (pathErr) return errResp(400, "invalid_path", pathErr);

      if (method === "PUT") {
        let body: any;
        try {
          body = await req.json();
        } catch {
          return errResp(400, "invalid_json", "Invalid JSON.");
        }
        const bodyErr = validateDocBody(kind, body);
        if (bodyErr) return errResp(400, "invalid_body", bodyErr);
        if (state.writeDelayMs > 0) await new Promise((r) => setTimeout(r, state.writeDelayMs));
        state.rev++;
        state.gone.delete(`${kind}/${id}`);
        state.docs[kind].set(id, { body: clone(body), rev: state.rev });
        broadcastRev(state.rev);
        return json({ rev: state.rev });
      }

      if (method === "PATCH") {
        const existing = state.docs[kind].get(id);
        if (!existing) return errResp(404, "not_found", "Document not found.");
        let patch: any;
        try {
          patch = await req.json();
        } catch {
          return errResp(400, "invalid_json", "Invalid JSON.");
        }
        if (!patch || typeof patch !== "object" || Array.isArray(patch)) {
          return errResp(400, "invalid_body", "Patch must be a JSON object.");
        }
        const hasProofBase = Object.prototype.hasOwnProperty.call(patch, "proof_base");
        const proofBase = patch.proof_base;
        if (hasProofBase) delete patch.proof_base;
        const previewMerged = jsonbNorm(deepMerge(existing.body, patch));
        const bodyErr = validateDocBody(kind, previewMerged, patch);
        if (bodyErr) return errResp(400, "invalid_body", bodyErr);
        if (state.writeDelayMs > 0) await new Promise((r) => setTimeout(r, state.writeDelayMs));

        // Re-read current stored doc after delay to model real DB row-lock check
        const latest = state.docs[kind].get(id);
        if (!latest) return errResp(404, "not_found", "Document not found.");
        const finalBody = jsonbNorm(deepMerge(latest.body, patch));
        const storedText = chosenText(kind, latest.body);
        const sentText = chosenText(kind, finalBody);
        const oldProofAt = latest.body.proof?.at ?? null;
        const newProofAt = patch.proof && typeof patch.proof === "object" ? patch.proof.at ?? null : null;
        const hasNewProofAt = (kind === "targets" || kind === "drafts") && patch.proof != null && newProofAt !== oldProofAt;

        // Idempotent replay (keepalive + resend on load): identical text & proof answers 200 without bumping rev
        if (
          (kind === "targets" || kind === "drafts") &&
          hasProofBase &&
          storedText === sentText &&
          JSON.stringify(latest.body.proof ?? null) === JSON.stringify(finalBody.proof ?? null)
        ) {
          return json({ rev: state.rev });
        }

        if (hasNewProofAt) {
          if (!hasProofBase || typeof proofBase !== "string") {
            return errResp(400, "invalid_body", "proof_base is required with a new proof.at.");
          }
          if (Buffer.byteLength(proofBase) > MAX_DOC_BYTES) {
            return errResp(400, "invalid_body", "proof_base exceeds limit.");
          }
          if (proofBase !== storedText) {
            return json({ error: "proof_conflict" }, 409);
          }
        }
        state.rev++;
        state.docs[kind].set(id, { body: finalBody, rev: state.rev });
        broadcastRev(state.rev);
        return json({ rev: state.rev });
      }

      if (method === "DELETE") {
        if (kind === "guide") return errResp(409, "conflict", "The guide cannot be deleted.");
        if (state.writeDelayMs > 0) await new Promise((r) => setTimeout(r, state.writeDelayMs));
        if (state.docs[kind].delete(id)) {
          state.rev++;
          state.gone.set(`${kind}/${id}`, state.rev);
          broadcastRev(state.rev);
        }
        return json({ rev: state.rev });
      }
      return errResp(405, "method_not_allowed", "Method not allowed.");
    }

    if (method === "POST" && path === "/api/files/upload") {
      const body = await req.json().catch(() => null);
      if (!body?.name || !/^(image\/|video\/|application\/pdf$)/.test(body.type) || !Number.isSafeInteger(body.size) || body.size < 1 || body.size > MAX_FILE_BYTES) {
        return errResp(400, "file", "Choose an image, a video or a PDF of up to 1 GB.");
      }
      const id = crypto.randomUUID();
      const token = crypto.randomUUID();
      const expires = Date.now() + 24 * 60 * 60 * 1000;
      state.uploads.set(token, { id, name: body.name, contentType: body.type, size: body.size, offset: 0, writing: false, expires, draft: body.draft });
      return json({ fileId: id, url: "/upload?t=" + token, method: "PATCH", credentials: "omit", expiresAt: new Date(expires).toISOString(), partBytes: PART_BYTES, headers: { "Tus-Resumable": TUS, "Content-Type": "application/offset+octet-stream" } });
    }

    if (method === "POST" && path === "/api/files") {
      const ctype = (req.headers.get("content-type") || "").split(";")[0].trim();
      if (!/^(image\/|video\/|application\/pdf$)/.test(ctype)) {
        return errResp(415, "file_type", "Choose an image, a video or a PDF.");
      }
      const nameHdr = req.headers.get("x-file-name") || "file";
      let name = "file";
      try { name = decodeURIComponent(nameHdr); } catch { name = nameHdr; }
      const id = crypto.randomUUID();
      const upload = { id, name, contentType: ctype, size: 0, offset: 0, writing: false, expires: 0 };
      try { await appendMedia(req, upload, MAX_REQUEST_BYTES); }
      catch {
        await unlink(localFile(id)).catch(() => {});
        return errResp(413, "file_size", "Upload files over 95 MB in parts.");
      }
      if (mediaUsage() + upload.offset > USER_FILE_BYTES) {
        await unlink(localFile(id)).catch(() => {});
        return errResp(413, "file_quota", "Your files can use at most 10 GB.");
      }
      state.files.set(id, { name, contentType: ctype, size: upload.offset });
      return json({ id, contentType: ctype, sizeBytes: upload.offset });
    }

    // DELETE /api/files/{id}
    if (method === "DELETE" && path.startsWith("/api/files/")) {
      const id = decodeURIComponent(path.slice("/api/files/".length));
      const used = [state.docs.drafts, state.docs.posts].some(docs => [...docs.values()].some(d => d.body.media?.some(m => m.id === id)));
      if (!used && state.files.delete(id)) await unlink(localFile(id)).catch(() => {});
      return json({ ok: true });
    }

    // GET /_blob/{id}
    if (method === "GET" && path.startsWith("/_blob/")) {
      const id = decodeURIComponent(path.slice("/_blob/".length));
      const f = state.files.get(id);
      if (!f) {
        // In test mode, also serve a placeholder SVG for seed media ids not uploaded in this session
        if (enableTest && id.startsWith("m-")) {
          return new Response(
            '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 160 100"><rect width="160" height="100" fill="#345"/><circle cx="80" cy="50" r="30" fill="#fa7"/></svg>',
            {
              status: 200,
              headers: {
                "content-type": "image/svg+xml",
                "x-content-type-options": "nosniff",
                "content-security-policy": BLOB_CSP,
              },
            },
          );
        }
        return errResp(404, "not_found", "File not found.");
      }
      const headers: Record<string, string> = {
        "content-type": f.contentType,
        "x-content-type-options": "nosniff",
        "content-security-policy": BLOB_CSP,
        "accept-ranges": "bytes",
      };
      const bytes = Bun.file(localFile(id));
      const range = req.headers.get("range");
      if (range && range.startsWith("bytes=")) {
        const [aStr, bStr] = range.slice(6).split("-");
        const start = parseInt(aStr, 10) || 0;
        const end = bStr ? Math.min(f.size - 1, parseInt(bStr, 10)) : f.size - 1;
        const slice = bytes.slice(start, end + 1);
        headers["content-range"] = `bytes ${start}-${end}/${f.size}`;
        return new Response(slice, { status: 206, headers });
      }
      return new Response(bytes, { status: 200, headers });
    }

    // PUT /api/ai/key, DELETE /api/ai/key, GET /api/ai/models
    if (path === "/api/ai/key") {
      if (method === "PUT") {
        const body = await req.json().catch(() => null);
        if (!body || typeof body !== "object") {
          return errResp(400, "invalid_body", "Invalid JSON.");
        }
        // Change model only on an existing key
        if (body.model && !body.provider && !body.key) {
          if (!state.ai) return json({ error: "no_key" }, 409);
          if (typeof body.model !== "string" || !body.model.trim()) {
            return json({ error: "provider" }, 502);
          }
          state.ai = { ...state.ai, model: body.model.trim() };
          return json({ model: state.ai.model, models: PROVIDERS[state.ai.provider] || [state.ai.model] });
        }
        if (state.aiConfig.delayMs > 0) {
          await new Promise((r) => setTimeout(r, Math.min(state.aiConfig.delayMs, 200)));
        }
        if (state.aiConfig.keyStatus && state.aiConfig.keyStatus !== 200) {
          return json({ error: state.aiConfig.keyError || "provider" }, state.aiConfig.keyStatus);
        }
        if (!PROVIDERS[body.provider]) {
          return json({ error: "bad_key" }, 422);
        }
        if (!body.key || typeof body.key !== "string" || body.key.trim().length < 4) {
          return json({ error: "bad_key" }, 422);
        }
        if (body.key.includes("bad-key")) {
          return json({ error: "bad_key" }, 422);
        }
        if (body.key.includes("no-credit")) {
          return json({ error: "no_credit" }, 402);
        }
        if (body.key.includes("rate-limit")) {
          return json({ error: "rate_limited" }, 429);
        }
        if (body.key.includes("unreachable")) {
          return json({ error: "unreachable" }, 503);
        }
        const models = PROVIDERS[body.provider];
        const model =
          typeof body.model === "string" && body.model.trim() ? body.model.trim() : models[0];
        state.ai = {
          provider: body.provider,
          model,
          hint: body.key.trim().slice(-4),
        };
        return json({ model, models });
      }
      if (method === "DELETE") {
        state.ai = null;
        return json({ ok: true });
      }
    }

    if (method === "GET" && path === "/api/ai/models") {
      if (!state.ai) return json({ error: "no_key" }, 409);
      return json({ models: PROVIDERS[state.ai.provider] || [] });
    }

    // POST /api/ai
    if (method === "POST" && path === "/api/ai") {
      if (!state.ai) {
        return json({ error: "no_key" }, 409);
      }
      const rawText = await req.text();
      if (Buffer.byteLength(rawText) > MAX_AI_PROMPT_BYTES) {
        return errResp(413, "too_large", "Prompt is too long.");
      }
      let body: any;
      try { body = JSON.parse(rawText); } catch { return errResp(400, "invalid_json", "Invalid JSON."); }
      const prompt = String(body?.prompt || "");
      state.aiConfig.prompts.push(prompt);

      if (state.aiConfig.delayMs > 0) {
        await new Promise<void>((resolveDelay, rejectDelay) => {
          const t = setTimeout(resolveDelay, state.aiConfig.delayMs);
          req.signal.addEventListener("abort", () => {
            clearTimeout(t);
            rejectDelay(new Error("aborted"));
          });
        }).catch(() => {});
        if (req.signal.aborted) return new Response(null, { status: 499 });
      }
      if (state.aiConfig.status !== 200) {
        return json({ error: state.aiConfig.error || "provider" }, state.aiConfig.status);
      }
      const text =
        state.aiConfig.mode === "fixed" ? state.aiConfig.fixedText : autoAiAnswer(prompt);
      return json({ text });
    }

    // GET /api/connections, DELETE /api/connections/{id}
    if (method === "GET" && path === "/api/connections") {
      return json(state.connections);
    }
    if (method === "DELETE" && path.startsWith("/api/connections/")) {
      const id = decodeURIComponent(path.slice("/api/connections/".length));
      state.connections = state.connections.filter((c) => c.id !== id);
      return json({ ok: true });
    }

    // POST /api/import
    if (method === "POST" && path === "/api/import") {
      const raw = await req.text();
      if (Buffer.byteLength(raw) > MAX_IMPORT_BYTES) {
        return errResp(413, "resource_exhausted", "Import file is over 16 MB.");
      }
      let payload: any;
      try { payload = JSON.parse(raw); } catch { return errResp(400, "invalid_json", "Invalid JSON."); }
      if (!payload || !Array.isArray(payload.docs)) {
        return errResp(400, "invalid_body", "Expected { docs: [...] }.");
      }
      // Validate all first (all or nothing)
      const parsed: Array<{ kind: string; id: string; body: any }> = [];
      for (const d of payload.docs) {
        const [kind, id] = String(d?.path || "").split("/");
        const pErr = validateDocPath(kind, id);
        if (pErr) return errResp(400, "invalid_path", pErr);
        const bErr = validateDocBody(kind, d.body);
        if (bErr) return errResp(400, "invalid_body", bErr);
        parsed.push({ kind, id, body: clone(d.body) });
      }
      let added = 0;
      let kept = 0;
      const nextRev = state.rev + 1;
      for (const { kind, id, body } of parsed) {
        const existing = state.docs[kind].get(id);
        if (kind === "guide" && id === "main") {
          if (!existing || isGuideUntouched(existing.body)) {
            state.docs.guide.set("main", { body, rev: nextRev });
            added++;
          } else {
            kept++;
          }
        } else if (existing) {
          kept++;
        } else {
          state.gone.delete(`${kind}/${id}`);
          state.docs[kind].set(id, { body, rev: nextRev });
          added++;
        }
      }
      if (added > 0) {
        state.rev = nextRev;
        broadcastRev(state.rev);
      }
      return json({ added, kept });
    }

    // Unknown /api/ path -> 404
    if (path === "/api" || path.startsWith("/api/")) {
      return errResp(404, "not_found", "Not found.");
    }

    // Static files & SPA fallback
    if (method === "GET" || method === "HEAD") {
      return serveStatic(path);
    }
    return new Response("not found", { status: 404 });
  },
});

console.log(
  `engager dev server listening on http://${server.hostname}:${server.port} (mode=${serveDist ? "dist" : "raw"}, seed=${baseSeed.length} docs${enableTest ? ", test-api=on" : ""})`,
);
