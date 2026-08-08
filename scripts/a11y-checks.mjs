/**
 * The browser-side accessibility checks, shared by two callers so there is one
 * implementation rather than two that drift:
 *
 *   - `scripts/a11y-probe.mjs`, the CLI that sweeps a URL (mocks, or any
 *     rendered surface).
 *   - `apps/web/e2e/a11y.spec.ts`, which runs them against the app's own routes
 *     in the project's own Playwright harness, so a regression fails the suite.
 *
 * Every function here is evaluated INSIDE the page. They take no imports and
 * close over nothing, because Playwright serialises them across the boundary.
 */

/** Everything a keyboard or a pointer can operate. */
export const INTERACTIVE =
  'a[href], button, input:not([type="hidden"]), select, textarea, summary, ' +
  '[role="button"], [role="link"], [role="checkbox"], [role="radio"], [role="tab"], ' +
  '[tabindex]:not([tabindex="-1"])';

/** WCAG 2.2 SC 2.5.8 (AA). */
export const MIN_TARGET = 24;

/**
 * Accessible names and target sizes, from one DOM walk.
 *
 * Two judgements here are the whole point of the check, and both are places an
 * automated pass normally goes wrong:
 *
 *   - A **placeholder** is reported as `placeholder-only`, never as a name. It
 *     IS the accessible name a browser computes when nothing better exists, so a
 *     probe that asks "does this have a name" says yes — and the label vanishes
 *     the moment the user types.
 *   - A control's **target** is the union of it and its label. Measuring the
 *     widget alone reports every native radio as undersized.
 */
export const inspect = (selector) => {
  const visible = (el) => {
    const style = getComputedStyle(el);
    if (style.visibility === 'hidden' || style.display === 'none') return false;
    const rect = el.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0;
  };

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
   * SC 2.5.8's exception, applied as written: "the target is in a sentence or
   * its size is otherwise constrained by the line-height of non-target text".
   * Inline display AND real prose around it. A row of nav items is inline too
   * and has no prose, which is the case the 8 August review waved through.
   */
  const inSentence = (el) => {
    if (!getComputedStyle(el).display.startsWith('inline')) return false;
    const parent = el.parentElement;
    if (!parent) return false;
    const own = el.textContent?.trim() ?? '';
    const surrounding = (parent.textContent?.trim() ?? '').replace(own, '').trim();
    return surrounding.length > 12;
  };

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

  const describe = (el) =>
    el.tagName.toLowerCase() +
    (el.id ? `#${el.id}` : '') +
    (el.className && typeof el.className === 'string'
      ? '.' + el.className.split(/\s+/).filter(Boolean).slice(0, 2).join('.')
      : '');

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

/**
 * Anything still animating after the browser was told not to.
 *
 * Only `CSSAnimation` — a transition is a state change and reduce turns those
 * into short fades rather than removing them, which DESIGN.md §5 asks for.
 */
export const runningAnimations = () =>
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

/** A nameless control and a 10x10 button, which the gates must both report. */
export const injectNameAndTargetControls = () => {
  const nameless = document.createElement('input');
  nameless.type = 'text';
  nameless.id = 'a11y-control-nameless';
  nameless.setAttribute('style', 'width:120px;height:30px');
  document.body.appendChild(nameless);

  const tiny = document.createElement('button');
  tiny.id = 'a11y-control-tiny';
  tiny.setAttribute('style', 'width:10px;height:10px;padding:0;display:block');
  document.body.appendChild(tiny);
};

/**
 * An animation with no `prefers-reduced-motion` block of its own — the shape the
 * media query cannot save you from, and the shape that was live in two mocks.
 */
export const injectMotionControl = () => {
  const style = document.createElement('style');
  style.textContent =
    '@keyframes a11yControlSpin{from{opacity:1}to{opacity:.2}}' +
    '#a11y-control-motion{animation:a11yControlSpin 2s infinite;width:8px;height:8px}';
  document.head.appendChild(style);
  const node = document.createElement('div');
  node.id = 'a11y-control-motion';
  document.body.appendChild(node);
};

export const CONTROL_PREFIX = 'a11y-control-';
export const MOTION_CONTROL_NAME = 'a11yControlSpin';
