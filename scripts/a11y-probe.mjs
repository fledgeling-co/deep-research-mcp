/**
 * Accessibility probe for a rendered surface: names, targets, motion, tree.
 *
 * Four checks that `contrast-sweep.mjs` deliberately does not make, and cannot:
 * that sweep injects `animation:none!important` before measuring, which is
 * correct for colour and fatal for any question about motion.
 *
 * Each gate carries its own control, for the reason the sweep carries two: a
 * probe that has never been seen to fail is not a check, and this repo has
 * already shipped one that could not fail on the pair it was filtering.
 *
 *   names   — every interactive control has a DURABLE accessible name.
 *             A placeholder is deliberately NOT durable: it is the accessible
 *             name a browser computes when nothing better exists, and it
 *             disappears the instant the user types. Counting it as a label is
 *             how an unlabelled field passes an automated pass and fails a
 *             person. Reported as its own class, never as a pass.
 *   targets — every target clears 24×24 (WCAG 2.2 SC 2.5.8, AA), or is
 *             classified against the inline exception RATHER than excused by it.
 *             The exception is "in a sentence, or sized by the line-height of
 *             non-target text" — being small is not the test.
 *   motion  — under emulated `prefers-reduced-motion: reduce`, nothing is
 *             animating. Asserted with `getAnimations()` on the live document,
 *             because DESIGN.md §5 records that a wildcard `*{transition:none}`
 *             looks like it covers the surface and does not: an `animation`
 *             runs straight through it, and no grep of the stylesheet sees that.
 *   tree    — the aria tree, verbatim. This is the announcement text itself,
 *             not a claim about it.
 *
 * Usage: node scripts/a11y-probe.mjs <url> [--quiet]
 */
import { createRequire } from 'node:module';

const require = createRequire(new URL('../apps/web/package.json', import.meta.url));
const { chromium } = require('@playwright/test');

const url = process.argv[2];
if (!url) {
  console.error('usage: node scripts/a11y-probe.mjs <url> [--quiet]');
  process.exit(2);
}
const quiet = process.argv.includes('--quiet');

const INTERACTIVE =
  'a[href], button, input:not([type="hidden"]), select, textarea, summary, ' +
  '[role="button"], [role="link"], [role="checkbox"], [role="radio"], [role="tab"], ' +
  '[tabindex]:not([tabindex="-1"])';

/** Names and targets, measured together so one DOM walk serves both. */
const inspect = (selector) => {
  const visible = (el) => {
    const style = getComputedStyle(el);
    if (style.visibility === 'hidden' || style.display === 'none') return false;
    const rect = el.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0;
  };

  /**
   * Where the accessible name comes from, not merely whether one exists.
   * Ordered as the accname spec resolves it.
   */
  const nameSource = (el) => {
    const labelledby = el.getAttribute('aria-labelledby');
    if (labelledby) {
      const text = labelledby
        .split(/\s+/)
        .map((id) => document.getElementById(id)?.textContent?.trim() ?? '')
        .join(' ')
        .trim();
      if (text) return { source: 'aria-labelledby', name: text };
    }
    const label = el.getAttribute('aria-label')?.trim();
    if (label) return { source: 'aria-label', name: label };

    // `labels` covers both `<label for>` and a wrapping `<label>`.
    const labels = el.labels ? Array.from(el.labels) : [];
    const labelText = labels
      .map((l) => l.textContent?.trim() ?? '')
      .join(' ')
      .trim();
    if (labelText) return { source: 'label', name: labelText };

    if (el.tagName === 'IMG') {
      const alt = el.getAttribute('alt')?.trim();
      if (alt) return { source: 'alt', name: alt };
    }

    const content = el.textContent?.trim() ?? '';
    if (content) return { source: 'content', name: content.slice(0, 80) };

    const title = el.getAttribute('title')?.trim();
    if (title) return { source: 'title', name: title };

    const placeholder = el.getAttribute('placeholder')?.trim();
    if (placeholder) return { source: 'placeholder-only', name: placeholder };

    const value = el.getAttribute('value')?.trim();
    if (value && el.tagName === 'INPUT') return { source: 'value', name: value };

    return { source: 'none', name: '' };
  };

  /**
   * SC 2.5.8's exception, applied as written. Inline display AND a text sibling
   * in the same block — a link inside a sentence. A row of nav items is inline
   * too, and has no prose around it, which is the case the 8 August review
   * waved through.
   */
  const inSentence = (el) => {
    if (!getComputedStyle(el).display.startsWith('inline')) return false;
    const parent = el.parentElement;
    if (!parent) return false;
    const own = el.textContent?.trim() ?? '';
    const surrounding = (parent.textContent?.trim() ?? '').replace(own, '').trim();
    return surrounding.length > 12;
  };

  const describe = (el) =>
    el.tagName.toLowerCase() +
    (el.id ? `#${el.id}` : '') +
    (el.className && typeof el.className === 'string'
      ? '.' + el.className.split(/\s+/).filter(Boolean).slice(0, 2).join('.')
      : '');

  /**
   * The target is the area that ACTIVATES the control, which for an input
   * wrapped in — or pointed at by — a label is the label's box, not the 13x13
   * native widget inside it. Measuring the widget alone reports every native
   * radio in the product as undersized and would have had six of them "fixed".
   */
  const targetRect = (el) => {
    let { left, top, right, bottom } = el.getBoundingClientRect();
    for (const label of el.labels ? Array.from(el.labels) : []) {
      const r = label.getBoundingClientRect();
      if (r.width === 0 || r.height === 0) continue;
      left = Math.min(left, r.left);
      top = Math.min(top, r.top);
      right = Math.max(right, r.right);
      bottom = Math.max(bottom, r.bottom);
    }
    return { width: right - left, height: bottom - top };
  };

  const names = [];
  const targets = [];

  for (const el of document.querySelectorAll(selector)) {
    if (!visible(el)) continue;
    const { source, name } = nameSource(el);
    const where = describe(el);
    names.push({ where, source, name });

    const rect = targetRect(el);
    const width = Math.round(rect.width);
    const height = Math.round(rect.height);
    if (width >= 24 && height >= 24) continue;
    targets.push({
      where,
      name: name.slice(0, 40),
      width,
      height,
      verdict: inSentence(el) ? 'inline-exception' : 'undersized',
    });
  }

  return { names, targets };
};

/** Anything still animating after the browser was told not to. */
const runningAnimations = () =>
  document
    .getAnimations()
    .filter((a) => a.playState === 'running' || a.playState === 'paused')
    .filter((a) => a.constructor.name === 'CSSAnimation')
    .map((a) => ({
      name: a.animationName,
      state: a.playState,
      target:
        a.effect?.target?.tagName?.toLowerCase() +
        (a.effect?.target?.className && typeof a.effect.target.className === 'string'
          ? '.' + a.effect.target.className.split(/\s+/).filter(Boolean)[0]
          : ''),
    }));

const controls = () => {
  // A nameless control, which the names gate must report as `none`.
  const nameless = document.createElement('input');
  nameless.type = 'text';
  nameless.id = 'a11y-control-nameless';
  nameless.setAttribute('style', 'width:120px;height:30px');
  document.body.appendChild(nameless);

  // A 10x10 button with no prose around it, which the targets gate must call
  // undersized rather than excuse as inline.
  const tiny = document.createElement('button');
  tiny.id = 'a11y-control-tiny';
  tiny.setAttribute('style', 'width:10px;height:10px;padding:0;display:block');
  document.body.appendChild(tiny);
};

const motionControl = () => {
  // An animation declared with no `prefers-reduced-motion` block of its own,
  // which is precisely the shape the media query cannot save you from.
  const style = document.createElement('style');
  style.textContent =
    '@keyframes a11yControlSpin{from{opacity:1}to{opacity:.2}}' +
    '#a11y-control-motion{animation:a11yControlSpin 2s infinite;width:8px;height:8px}';
  document.head.appendChild(style);
  const node = document.createElement('div');
  node.id = 'a11y-control-motion';
  document.body.appendChild(node);
};

const browser = await chromium.launch();

// Pass 1 — names, targets and the tree, with motion left alone.
const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
await page.goto(url, { waitUntil: 'networkidle' });
await page.evaluate(controls);
const { names, targets } = await page.evaluate(inspect, INTERACTIVE);
const tree = await page.locator('body').ariaSnapshot();

// Pass 2 — motion, in a context that was told to reduce it. No style override:
// injecting one would make every page pass.
const reduced = await browser.newContext({
  viewport: { width: 1440, height: 1000 },
  reducedMotion: 'reduce',
});
const motionPage = await reduced.newPage();
await motionPage.goto(url, { waitUntil: 'networkidle' });
await motionPage.evaluate(motionControl);
// Settle: an animation started during load has to exist before it can be seen.
await motionPage.waitForTimeout(300);
const animations = await motionPage.evaluate(runningAnimations);

await browser.close();

const isControl = (where) => where.includes('a11y-control-');
const namelessControlCaught = names.some(
  (n) => n.where.includes('a11y-control-nameless') && n.source === 'none',
);
const tinyControlCaught = targets.some(
  (t) => t.where.includes('a11y-control-tiny') && t.verdict === 'undersized',
);
const motionControlCaught = animations.some((a) => a.name === 'a11yControlSpin');

const realNames = names.filter((n) => !isControl(n.where));
const realTargets = targets.filter((t) => !isControl(t.where));
const realAnimations = animations.filter((a) => a.name !== 'a11yControlSpin');

const unnamed = realNames.filter((n) => n.source === 'none' || n.source === 'placeholder-only');
const undersized = realTargets.filter((t) => t.verdict === 'undersized');

const report = {
  url,
  controls: {
    nameless: namelessControlCaught ? 'CAUGHT' : 'MISSED — the names gate cannot fail',
    tiny: tinyControlCaught ? 'CAUGHT' : 'MISSED — the targets gate cannot fail',
    motion: motionControlCaught ? 'CAUGHT' : 'MISSED — the motion gate cannot fail',
  },
  names: {
    examined: realNames.length,
    unnamed: unnamed.length,
    offenders: unnamed,
    bySource: realNames.reduce((acc, n) => ({ ...acc, [n.source]: (acc[n.source] ?? 0) + 1 }), {}),
  },
  targets: {
    examined: realNames.length,
    undersized: undersized.length,
    offenders: undersized,
    inlineExceptions: realTargets.filter((t) => t.verdict === 'inline-exception'),
  },
  motion: {
    runningUnderReduce: realAnimations.length,
    offenders: realAnimations,
  },
  tree: quiet ? '(suppressed)' : tree,
};

console.log(JSON.stringify(report, null, 2));

const controlsHeld = namelessControlCaught && tinyControlCaught && motionControlCaught;
process.exit(
  controlsHeld && unnamed.length === 0 && undersized.length === 0 && realAnimations.length === 0
    ? 0
    : 1,
);
