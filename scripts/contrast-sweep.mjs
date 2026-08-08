/**
 * Contrast sweep for a rendered surface, with two controls.
 *
 * Three artifacts this repo has already been burned by, and this addresses all
 * three:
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
 *   3. A ground the walk cannot compute. `backgroundColor` is the only thing a
 *      computed-style walk can composite, so an element sitting on a
 *      `linear-gradient` — a Lock Screen wallpaper, a Home Screen, a Control
 *      Centre panel, a menu bar — has NO background colour anywhere in its
 *      chain, and the walk sails past it to the page. On 9 August 2026 that
 *      reported sixteen failures at 1.18:1 across the widgets mock in light,
 *      and zero in dark, purely because the dark page ground happened to be the
 *      colour the gradient already was. A wrong number that agrees with you
 *      half the time is worse than no number.
 *
 *      Wherever the walk meets a `background-image` before it meets an opaque
 *      colour, the ground is instead SAMPLED from a render: the page is
 *      screenshotted with every glyph made transparent, so what remains is
 *      exactly the ground behind the text, and the pixel under the element is
 *      read back through a canvas. That resolves gradients, images, backdrop
 *      filters and anything else the compositor does, because it asks the
 *      compositor.
 *
 * Two controls, because a probe that has never been seen to fail is not a check:
 *
 *   - NEGATIVE: an unreadable pair on a plain ground, which the probe must flag.
 *   - GRADIENT: an unreadable pair on a `linear-gradient` ground, which the
 *     PREVIOUS version of this probe reported as a comfortable pass. It exists
 *     so the specific bug above cannot come back silently.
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

/** Shared colour maths, injected into the page as a string. */
const COLOUR_KIT = `
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 1;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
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
`;

/**
 * Pass 1 — collect every visible text node's foreground, its computed ground,
 * and whether that ground is computable at all. Nothing is judged here; the
 * elements are parked on `window` so pass 2 can address the same ones.
 */
const collect = (wantedTheme) => {
  document.documentElement.setAttribute('data-theme', wantedTheme);
  void document.documentElement.offsetHeight;

  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 1;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  const rasterise = (css) => {
    ctx.clearRect(0, 0, 1, 1);
    ctx.fillStyle = '#000';
    ctx.fillStyle = css;
    ctx.fillRect(0, 0, 1, 1);
    const [r, g, b, a] = ctx.getImageData(0, 0, 1, 1).data;
    return [r, g, b, a / 255];
  };
  const over = (fg, bg) => {
    const a = fg[3];
    return [0, 1, 2].map((i) => fg[i] * a + bg[i] * (1 - a)).concat(1);
  };

  /**
   * The element's OWN painted background, composited down the ancestor chain.
   * Reports whether an image ground was met on the way, because that is the
   * case the walk cannot answer and must hand to the sampler.
   */
  const paintedBackground = (el) => {
    const stack = [];
    let imageGround = false;
    for (let node = el; node; node = node.parentElement) {
      const style = getComputedStyle(node);
      if (style.backgroundImage && style.backgroundImage !== 'none') imageGround = true;
      const bg = rasterise(style.backgroundColor);
      if (bg[3] > 0) {
        stack.push(bg);
        if (bg[3] >= 0.999) break;
      }
    }
    let base = [255, 255, 255, 1];
    for (let i = stack.length - 1; i >= 0; i--) base = over(stack[i], base);
    // An image ground only defeats the walk while no opaque colour has been
    // found UNDER it — a gradient painted on top of nothing is the problem;
    // a gradient on a card that also has a solid colour is composited already.
    return { base, imageGround };
  };

  const nodes = [];
  window.__sweepNodes = [];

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
    const { base, imageGround } = paintedBackground(el);

    window.__sweepNodes.push(el);
    nodes.push({
      text: text.slice(0, 60),
      selector: el.tagName.toLowerCase() + (el.className ? '.' + String(el.className).split(' ')[0] : ''),
      color: style.color,
      colorRgba: rasterise(style.color),
      fontSize: size,
      large: size >= 24 || (size >= 18.66 && weight >= 700),
      walkGround: base,
      imageGround,
      // Page coordinates: the screenshot is full-page, the rect is viewport.
      x: rect.left + window.scrollX + rect.width / 2,
      y: rect.top + window.scrollY + rect.height / 2,
    });
  }

  return { themeReadBack: document.documentElement.getAttribute('data-theme'), nodes };
};

/**
 * Pass 2 — read the real ground out of a render for the nodes the walk could
 * not compute. The plate has every glyph made transparent, so the pixel under
 * the text IS the ground behind it.
 */
const sampleGrounds = ({ plate, points }) =>
  new Promise((resolve) => {
    const image = new Image();
    image.onload = () => {
      const canvas = document.createElement('canvas');
      canvas.width = image.naturalWidth;
      canvas.height = image.naturalHeight;
      const ctx = canvas.getContext('2d', { willReadFrequently: true });
      ctx.drawImage(image, 0, 0);
      resolve(
        points.map(({ x, y }) => {
          const px = Math.min(Math.max(Math.round(x), 0), canvas.width - 1);
          const py = Math.min(Math.max(Math.round(y), 0), canvas.height - 1);
          const [r, g, b, a] = ctx.getImageData(px, py, 1, 1).data;
          return [r, g, b, a / 255];
        }),
      );
    };
    image.onerror = () => resolve(points.map(() => null));
    image.src = plate;
  });

/** The two controls, injected into the live document before anything is judged. */
const injectControls = () => {
  const plain = document.createElement('p');
  plain.id = 'sweep-control-plain';
  plain.textContent = 'contrast negative control canary';
  plain.setAttribute('style', 'color:#F7F7F5;background:#FBFBF9;padding:4px');
  document.body.appendChild(plain);

  // The gradient control. Its ground is a background-IMAGE with no colour under
  // it, which is exactly the shape that produced sixteen phantom failures.
  const gradient = document.createElement('div');
  gradient.id = 'sweep-control-gradient';
  gradient.setAttribute(
    'style',
    'background:linear-gradient(165deg,#3a3d44,#191a1d);padding:12px;width:300px',
  );
  const inner = document.createElement('p');
  inner.textContent = 'gradient ground control canary';
  inner.setAttribute('style', 'color:#33363B;margin:0');
  gradient.appendChild(inner);
  document.body.appendChild(gradient);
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
const contrast = (fg, bg) => {
  const a = luminance(fg);
  const b = luminance(bg);
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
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

await page.evaluate(injectControls);

const { themeReadBack, nodes } = await page.evaluate(collect, theme);

// The ground plate, taken only if something needs it. Glyphs go transparent;
// everything that paints a background still paints it.
const needsSampling = nodes.some((n) => n.imageGround);
let sampled = [];
if (needsSampling) {
  const hideText = await page.addStyleTag({
    content:
      '*,*::before,*::after{color:transparent!important;-webkit-text-fill-color:transparent!important;text-shadow:none!important}',
  });
  const plate = (await page.screenshot({ fullPage: true, type: 'png' })).toString('base64');
  await page.evaluate((el) => el.remove(), hideText);
  sampled = await page.evaluate(sampleGrounds, {
    plate: `data:image/png;base64,${plate}`,
    points: nodes.filter((n) => n.imageGround).map(({ x, y }) => ({ x, y })),
  });
}

await browser.close();

let cursor = 0;
const failures = [];
let groundsSampled = 0;

for (const node of nodes) {
  let ground = node.walkGround;
  if (node.imageGround) {
    const measured = sampled[cursor++];
    if (measured && measured[3] > 0) {
      ground = measured;
      groundsSampled++;
    }
  }
  const fg = over(node.colorRgba, ground);
  const r = contrast(fg, ground);
  const floor = node.large ? 3 : 4.5;
  if (r < floor) {
    failures.push({
      text: node.text,
      ratio: Math.round(r * 100) / 100,
      floor,
      color: node.color,
      fontSize: node.fontSize,
      selector: node.selector,
      ground: node.imageGround ? 'sampled' : 'computed',
    });
  }
}

const isControl = (text) => text.includes('control canary');
const caughtPlain = failures.some((f) => f.text.includes('contrast negative control canary'));
const caughtGradient = failures.some((f) => f.text.includes('gradient ground control canary'));
const real = failures.filter((f) => !isControl(f.text));
// The denominator is the page's own text nodes. The two canaries are the
// probe's, and counting them would quietly inflate every coverage figure this
// sweep has ever reported.
const examined = nodes.filter((n) => !isControl(n.text)).length;

console.log(
  JSON.stringify(
    {
      url,
      requestedTheme: theme,
      themeReadBack,
      negativeControl: caughtPlain ? 'CAUGHT — probe can fail' : 'MISSED — probe is broken, ignore the result',
      gradientControl: caughtGradient
        ? 'CAUGHT — image grounds are measured'
        : 'MISSED — an element on a gradient is being scored against the wrong ground',
      examined,
      groundsSampled,
      realFailures: real.length,
      failures: real,
    },
    null,
    2,
  ),
);

// A missed control fails the run even when the sweep is clean.
process.exit(caughtPlain && caughtGradient && real.length === 0 ? 0 : 1);
