// Build ui/ into ui/dist/ with hashed asset names and first-page size checks for mote ui.
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { brotliCompressSync, gzipSync } from "node:zlib";

const root = new URL("./", import.meta.url);
const dist = new URL("./dist/", import.meta.url);
const assets = new URL("./dist/assets/", import.meta.url);

rmSync(dist, { recursive: true, force: true });
mkdirSync(assets, { recursive: true });

const hashOf = (buf: Uint8Array | string) =>
  createHash("sha256").update(buf).digest("hex").slice(0, 10);

const read = (rel: string) => readFileSync(new URL(rel, root));
const readText = (rel: string) => readFileSync(new URL(rel, root), "utf8");

// 1. Hash self-hosted Mona Sans variable subsets into dist/assets/
const fontMap: Record<string, string> = {};
for (const name of ["mona-sans-latin.woff2", "mona-sans-latin-ext.woff2"]) {
  const bytes = read("fonts/" + name);
  const outName = name.replace(/\.woff2$/, "." + hashOf(bytes) + ".woff2");
  writeFileSync(new URL(outName, assets), bytes);
  fontMap["/fonts/" + name] = "/assets/" + outName;
}

// 2. Concatenate CSS in load order, rewrite font URLs, minify via Bun.build, and hash into dist/assets/
let cssRaw = ["app.css", "layout.css", "proof.css", "learn.css", "real.css"].map((f) => readText(f)).join("\n");
for (const [from, to] of Object.entries(fontMap)) {
  cssRaw = cssRaw.replaceAll(from, to);
}
const tmpCss = new URL("./dist/.tmp.css", import.meta.url);
writeFileSync(tmpCss, cssRaw);
const cssBuilt = await Bun.build({
  entrypoints: [tmpCss.pathname],
  minify: true,
  external: ["/assets/*"],
});
rmSync(tmpCss, { force: true });
if (!cssBuilt.success) {
  console.error(cssBuilt.logs.join("\n"));
  process.exit(1);
}
const cssMin = await cssBuilt.outputs[0].text();
const cssName = "app." + hashOf(cssMin) + ".css";
writeFileSync(new URL(cssName, assets), cssMin);

// 3. Concatenate classic scripts in load order, minify whitespace/comments while preserving
//    top-level bindings (T, L, Q, N, G, go, start, etc.), and hash into dist/assets/.
const jsOrder = [
  "claude.js",
  "bloom.js",
  "motion.js",
  "data.js",
  "app.js",
  "drafts.js",
  "learn.js",
  "ai.js",
  "proof.js",
  "start.js",
];
const transpiler = new Bun.Transpiler({ loader: "js", minifyWhitespace: true });
const jsParts = jsOrder.map((file) => {
  const src = readText(file).replace(/^\s*['"]use strict['"];?\s*/, "");
  return transpiler.transformSync(src).trim();
});
const jsMin = "'use strict';\n" + jsParts.join("\n") + "\n";
const jsName = "app." + hashOf(jsMin) + ".js";
writeFileSync(new URL(jsName, assets), jsMin);

// 4. Write index.html pointing at the hashed CSS and JS assets (no inline scripts)
let html = readText("index.html");
html = html.replace(
  /<link rel="stylesheet" href="\/app\.css">[\s\S]*?<link rel="stylesheet" href="\/real\.css">/,
  '<link rel="stylesheet" href="/assets/' + cssName + '">',
);
html = html.replace(
  /<script src="\/claude\.js"><\/script>[\s\S]*?<script src="\/start\.js"><\/script>/,
  '<script src="/assets/' + jsName + '"></script>',
);
if (html.includes("/app.css") || html.includes("/start.js")) {
  console.error("index.html asset rewrite failed");
  process.exit(1);
}
writeFileSync(new URL("index.html", dist), html);

// 5. Check first-page compressed size limits (170 KB JS gzip, 30 KB CSS gzip)
const gz = (s: string) => gzipSync(Buffer.from(s), { level: 9 }).length;
const br = (s: string) => brotliCompressSync(Buffer.from(s)).length;
const kb = (b: number) => (b / 1024).toFixed(1);

const jsGz = gz(jsMin);
const cssGz = gz(cssMin);
const pageBytes = Buffer.byteLength(html);
console.log(
  `first page: ${kb(pageBytes + jsGz + cssGz)} KB gzip (${kb(jsGz)} KB js, ${kb(cssGz)} KB css), ${kb(pageBytes + br(jsMin) + br(cssMin))} KB brotli`,
);

const failures: string[] = [];
if (jsGz > 170_000) failures.push("the first page's JavaScript is over 170 KB gzipped");
if (cssGz > 30_000) failures.push("the first page's CSS is over 30 KB gzipped");
if (failures.length) {
  console.error(failures.join("\n"));
  process.exit(1);
}
