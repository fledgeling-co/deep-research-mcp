import { expect, test, type Page } from '@playwright/test';
import {
  CONTROL_PREFIX,
  INTERACTIVE,
  MOTION_CONTROL_NAME,
  injectMotionControl,
  injectNameAndTargetControls,
  inspect,
  runningAnimations,
} from '../../../scripts/a11y-checks.mjs';

/**
 * The accessibility floor, asserted per route.
 *
 * `DOS-a11y-verification` closed three defects that no gate could have caught,
 * and none of them was exotic:
 *
 *   - the web nav's 20px targets, filed under WCAG 2.2's inline exception by a
 *     review that read "small" as "inline";
 *   - a pairing input named only by its placeholder, which every "does it have
 *     an accessible name" check passes because a placeholder IS the fallback
 *     name;
 *   - a Reduce Motion block that named its animated selectors and lost the
 *     cascade to the rules declaring them, so the documented fix never applied.
 *
 * Each is a one-line regression away from returning, so each is a gate here
 * rather than a paragraph in a report. The checks are the same functions the
 * `scripts/a11y-probe.mjs` CLI runs — one implementation, imported by both.
 *
 * Every assertion carries a CONTROL. A suite that has never been seen to fail is
 * not a check: this repo shipped a contrast filter that could not fail on the
 * pair it was filtering, and it hid a real defect through two sweeps.
 */

/**
 * Routes that render for a signed-out stranger with no paired device. That is
 * deliberately the state under test: it is what a first visitor sees, and it
 * needs neither Mongo nor a session, so this suite has no fixtures to drift.
 * The populated states are covered by the suites that own those features.
 */
const ROUTES = ['/', '/runs', '/budgets', '/devices', '/claim', '/login', '/pricing'] as const;

const isControl = (where: string): boolean => where.includes(CONTROL_PREFIX);

async function namesAndTargets(page: Page, route: string) {
  await page.goto(route);
  await page.evaluate(injectNameAndTargetControls);
  return page.evaluate(inspect, INTERACTIVE);
}

test.describe('accessible names', () => {
  for (const route of ROUTES) {
    test(`${route} names every control durably`, async ({ page }) => {
      const { names } = await namesAndTargets(page, route);

      expect(
        names.some((n) => n.where.includes(`${CONTROL_PREFIX}nameless`) && n.source === 'none'),
        'control: an injected nameless input must be reported, or this assertion cannot fail',
      ).toBe(true);

      // `placeholder-only` counts as unnamed on purpose. The browser computes a
      // name from it, so a naive check passes, and the label is gone as soon as
      // the field has content.
      const unnamed = names.filter(
        (n) => !isControl(n.where) && (n.source === 'none' || n.source === 'placeholder-only'),
      );
      expect(unnamed, `controls with no durable label on ${route}`).toEqual([]);
    });
  }
});

test.describe('touch targets', () => {
  for (const route of ROUTES) {
    test(`${route} clears 24x24 outside the inline exception`, async ({ page }) => {
      const { targets } = await namesAndTargets(page, route);

      expect(
        targets.some((t) => t.where.includes(`${CONTROL_PREFIX}tiny`) && t.verdict === 'undersized'),
        'control: an injected 10x10 button must be reported as undersized',
      ).toBe(true);

      const undersized = targets.filter((t) => !isControl(t.where) && t.verdict === 'undersized');
      expect(undersized, `targets below 24x24 with no inline exception on ${route}`).toEqual([]);
    });
  }
});

test.describe('Reduce Motion', () => {
  for (const route of ROUTES) {
    test(`${route} stops every animation`, async ({ browser, baseURL }) => {
      // An explicit context rather than `test.use({ reducedMotion })`: the
      // emulation has to be set when the context is created, and this is also
      // exactly what `scripts/a11y-probe.mjs` does, so the CLI and the suite
      // measure the same thing.
      const context = await browser.newContext({ reducedMotion: 'reduce' });
      try {
        const page = await context.newPage();
        await page.goto(new URL(route, baseURL).toString());
        await page.evaluate(injectMotionControl);
        // An animation started during load has to exist before it can be seen.
        await page.waitForTimeout(300);
        const animations = await page.evaluate(runningAnimations);

        expect(
          animations.some((a) => a.name === MOTION_CONTROL_NAME),
          'control: an animation with no reduce block of its own must still be running',
        ).toBe(true);

        // No page-level style override is injected. One would make every route
        // pass and prove nothing, which is the difference between this and the
        // contrast sweep, where suppressing animation is correct.
        const running = animations.filter((a) => a.name !== MOTION_CONTROL_NAME);
        expect(running, `animations still running under Reduce Motion on ${route}`).toEqual([]);
      } finally {
        await context.close();
      }
    });
  }
});
