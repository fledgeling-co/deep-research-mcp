/**
 * Contrast sweep for a mock, with a negative control.
 *
 * Two things the fleet has already been burned by, and this addresses both:
 *
 *   1. A probe that cannot parse `oklch()` fails to read a red button's own
 *      background, walks up to the page, and reports ~1.0:1. The fix is NOT to
 *      exclude those pairs by name — that hid a real 3.95:1 dark failure through
 *      two sweeps. Colours are rasterised through a canvas, so `oklch()`,
 *      `color-mix()` and anything else the browser understands resolves to RGB
 *      before any ratio is computed.
 *
 *   2. A theme that was never actually applied. `data-theme` is asserted in the
 *      SAME evaluation that reports the result, and the reported theme is read
 *      back off the document rather than assumed from the argument.
 *
 * The negative control is the reason to trust a clean run: a known-bad pair is
 * injected into the live document and the probe must flag it. A sweep that has
 * never been seen to fail is not a check.
 *
 * Usage: node scripts/contrast-sweep.mjs <url> [light|dark]
 */
import { createRequire } from 'node:module';

// Playwright is a devDependency of `apps/web`, not of the root, so a bare
// `import 'playwright'` from here does not resolve under pnpm's strict layout.
// Resolved through that workspace instead of adding a second copy to the root.
const require = createRequire(new URL('../apps/web/package.json', import.meta.url));
const { chromium } = require('@playwright/test');

const url = process.argv[2];
const theme = process.argv[3] ?? 'light';
if (!url) {
  console.error('usage: node scripts/contrast-sweep.mjs <url> [light|dark]');
  process.exit(2);
}

const probe = (wantedTheme) => {
  document.documentElement.setAttribute('data-theme', wantedTheme);
  // Force style/layout so the swap is applied before anything is measured.
  void document.documentElement.offsetHeight;
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 1;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });

  /** Any CSS colour -> [r,g,b,a], via the renderer itself. */
  const rasterise = (css) => {
    ctx.clearRect(0, 0, 1, 1);
    ctx.fillStyle = '#000';
    ctx.fillStyle = css;
    ctx.fillRect(0, 0, 1, 1);
    const [r, g, b, a] = ctx.getImageData(0, 0, 1, 1).data;
    return [r, g, b, a / 255];
  };

  const luminance = ([r, g, b]) => {
    const channel = (v) => {
      const s = v / 255;
      return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
    };
    return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
  };

  const over = (fg, bg) => {
    const a = fg[3];
    return [0, 1, 2].map((i) => fg[i] * a + bg[i] * (1 - a)).concat(1);
  };

  const ratio = (fg, bg) => {
    const a = luminance(fg);
    const b = luminance(bg);
    return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
  };

  /**
   * The element's OWN painted background, composited down the ancestor chain.
   * This is the step a naive probe skips, and skipping it is what turns a red
   * button into a phantom 1.04:1 against the page.
   */
  const paintedBackground = (el) => {
    let stack = [];
    for (let node = el; node; node = node.parentElement) {
      const bg = rasterise(getComputedStyle(node).backgroundColor);
      if (bg[3] > 0) {
        stack.push(bg);
        if (bg[3] >= 0.999) break;
      }
    }
    let base = [255, 255, 255, 1];
    for (let i = stack.length - 1; i >= 0; i--) base = over(stack[i], base);
    return base;
  };

  const failures = [];
  let examined = 0;

  for (const el of document.querySelectorAll('*')) {
    const text = Array.from(el.childNodes)
      .filter((n) => n.nodeType === Node.TEXT_NODE)
      .map((n) => n.textContent.trim())
      .join('')
      .trim();
    if (!text) continue;

    const style = getComputedStyle(el);
    if (style.visibility === 'hidden' || style.display === 'none' || style.opacity === '0') continue;
    const rect = el.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) continue;

    const size = parseFloat(style.fontSize);
    const weight = parseInt(style.fontWeight, 10) || 400;
    const large = size >= 24 || (size >= 18.66 && weight >= 700);
    const floor = large ? 3 : 4.5;

    const bg = paintedBackground(el);
    const fg = over(rasterise(style.color), bg);
    const r = ratio(fg, bg);

    examined++;
    if (r < floor) {
      failures.push({
        text: text.slice(0, 60),
        ratio: Math.round(r * 100) / 100,
        floor,
        color: style.color,
        fontSize: size,
        selector: el.tagName.toLowerCase() + (el.className ? '.' + String(el.className).split(' ')[0] : ''),
      });
    }
  }

  return {
    themeReadBack: document.documentElement.getAttribute('data-theme'),
    examined,
    failures,
  };
};

const negativeControl = (wantedTheme) => {
  // A deliberately unreadable pair, injected into the live document. If the
  // probe reports zero failures here, the probe is broken and every clean
  // result it has ever produced is worthless.
  const canary = document.createElement('p');
  canary.textContent = 'contrast negative control canary';
  canary.setAttribute('style', 'color:#F7F7F5;background:#FBFBF9;padding:4px');
  document.body.appendChild(canary);
  return canary;
};

const browser = await chromium.launch();
const page = await browser.newPage({
  viewport: { width: 1440, height: 1000 },
  // Deterministic measurement. `.btn` carries `transition: all .18s`, so a
  // `getComputedStyle` taken straight after the theme flips returns the
  // INTERPOLATED colour — the light value, on its way to the dark one. That
  // reported ten phantom failures on a mock that was clean, all of them on the
  // only elements in the file with a transition. A stale-by-180ms probe is the
  // mirror image of the oklch artifact: the colour it reports is not the colour
  // the user sees.
  reducedMotion: 'reduce',
});
await page.goto(url, { waitUntil: 'networkidle' });

// Belt and braces: the media query only helps if the page honours it, and the
// probe must not depend on the page under test being well-behaved.
await page.addStyleTag({
  content: '*,*::before,*::after{transition:none!important;animation:none!important}',
});

// 1. The control, first, so a broken probe is caught before its clean answer.
await page.evaluate(negativeControl, theme);
const control = await page.evaluate(probe, theme);
const caught = control.failures.some((f) => f.text.includes('negative control canary'));
await page.evaluate(() => document.querySelector('p[style*="F7F7F5"]')?.remove());

// 2. The real sweep.
const result = await page.evaluate(probe, theme);
await browser.close();

console.log(
  JSON.stringify(
    {
      url,
      requestedTheme: theme,
      themeReadBack: result.themeReadBack,
      negativeControl: caught ? 'CAUGHT — probe can fail' : 'MISSED — probe is broken, ignore the result',
      examined: result.examined,
      realFailures: result.failures.length,
      failures: result.failures,
    },
    null,
    2,
  ),
);

// A missed control fails the run even when the sweep is clean.
process.exit(caught && result.failures.length === 0 ? 0 : 1);
