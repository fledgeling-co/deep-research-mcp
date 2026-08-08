#!/usr/bin/env node
// Prove the self-hosted faces DOWNLOAD and RENDER over a real HTTP origin.
//
// Not in `pnpm gate`: it launches a browser, and unit tests that need Chromium
// make the fast gate slow for everyone. Run it after regenerating the fonts, and
// paste the output into the spec — `docs/specs/spec-DOS-typefaces.md` §5 carries
// the run this was verified with.
//
//     node apps/web/scripts/verify-fonts-render.mjs apps/web
//
// WHAT IT ACTUALLY CHECKS, and why the obvious check is wrong.
// `document.fonts.check()` returns TRUE for a family that does not exist,
// because the fallback it would use is loaded — so it cannot fail on the thing
// it is asked about, and this repo has already lost a real defect to a check
// shaped like that. Glyph advances measured against a deliberately-absent family
// can fail, so those are what decide it. A woff2 whose bytes are corrupt still
// passes a signature check; a FontFace whose bytes are corrupt reports `error`.
import { createServer } from 'node:http';
import { readFileSync, existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { chromium } from '@playwright/test';

const WEB = resolve(process.argv[2] ?? '.');
const src = readFileSync(join(WEB, 'lib/fonts.generated.ts'), 'utf8');
const FONT_FACE_CSS = JSON.parse(src.match(/export const FONT_FACE_CSS = ("(?:[^"\\]|\\.)*");/s)[1]);

const PAGE = `<!doctype html><meta charset=utf-8><style>${FONT_FACE_CSS}</style>
<div id=probe style="font-family:'Newsreader'">Łódź Ćwikła</div>
<div style="font-family:'Bricolage Grotesque'">Ćma</div>`;

const server = createServer((req, res) => {
  const url = decodeURIComponent(req.url.split('?')[0]);
  if (url === '/') { res.writeHead(200, { 'content-type': 'text/html' }); return res.end(PAGE); }
  const file = join(WEB, 'public', url);
  if (!file.startsWith(join(WEB, 'public')) || !existsSync(file)) { res.writeHead(404); return res.end(); }
  res.writeHead(200, { 'content-type': 'font/woff2' });
  res.end(readFileSync(file));
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const port = server.address().port;

const browser = await chromium.launch();
const page = await browser.newPage();
const fetched = [];
page.on('response', (r) => { if (r.url().includes('/fonts/')) fetched.push([r.status(), r.url().split('/').pop()]); });
await page.goto(`http://127.0.0.1:${port}/`, { waitUntil: 'networkidle' });

const out = await page.evaluate(async () => {
  const SPECS = [
    ['Bricolage Grotesque', "64px 'Bricolage Grotesque'"],
    ['Newsreader', "64px 'Newsreader'"],
    ['Newsreader italic', "italic 64px 'Newsreader'"],
    ['Newsreader 700', "700 64px 'Newsreader'"],
    ['Space Mono', "64px 'Space Mono'"],
    ['Space Mono 700', "700 64px 'Space Mono'"],
  ];
  for (const [, spec] of SPECS) await document.fonts.load(spec, 'Handgloves 123 Łódź');
  await document.fonts.ready;

  const ctx = document.createElement('canvas').getContext('2d');
  const SAMPLE = 'Handgloves 123';
  const measure = (spec) => { ctx.font = spec; return +ctx.measureText(SAMPLE).width.toFixed(2); };

  // The control: a family that is definitely absent, so the browser draws its
  // default. Any face whose width equals this one is NOT being used.
  const control = measure("64px 'DossierNoSuchFaceAtAll'");

  const widths = {};
  for (const [name, spec] of SPECS) widths[name] = measure(spec);

  // The web half of optical sizing: `font-optical-sizing: auto` is the CSS
  // default, so a face with an `opsz` axis should draw different proportions at
  // different sizes. Compared at a normalised scale.
  const opsz = {};
  for (const [name, family] of [['Bricolage Grotesque', 'Bricolage Grotesque'], ['Newsreader', 'Newsreader']]) {
    ctx.font = `12px '${family}'`;
    const small = ctx.measureText(SAMPLE).width / 12;
    ctx.font = `96px '${family}'`;
    const large = ctx.measureText(SAMPLE).width / 96;
    opsz[name] = { perEm12: +small.toFixed(4), perEm96: +large.toFixed(4) };
  }

  const statuses = [...document.fonts].map((f) => `${f.family} ${f.style} ${f.weight} ${f.status}`);
  return { control, widths, opsz, statuses };
});

console.log('--- files fetched over HTTP ---');
for (const [s, f] of fetched) console.log(`  ${s}  ${f}`);
console.log('\n--- FontFace status (an unparseable woff2 reports "error") ---');
for (const s of out.statuses) console.log('  ' + s);
console.log(`\n--- canvas measureText, "Handgloves 123" at 64px ---`);
console.log(`  CONTROL (absent family)  ${out.control}`);
for (const [k, v] of Object.entries(out.widths)) {
  const used = Math.abs(v - out.control) > 0.5;
  console.log(`  ${k.padEnd(24)} ${String(v).padEnd(10)} ${used ? 'RENDERED' : '*** FELL BACK ***'}`);
}
console.log('\n--- optical sizing: advance per em at 12px vs 96px ---');
for (const [k, v] of Object.entries(out.opsz)) {
  const moved = Math.abs(v.perEm12 - v.perEm96) > 0.001;
  console.log(`  ${k.padEnd(24)} ${v.perEm12} vs ${v.perEm96}  ${moved ? 'opsz ACTIVE' : 'no change'}`);
}
await browser.close();
server.close();
