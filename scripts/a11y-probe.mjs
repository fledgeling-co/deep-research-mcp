/**
 * Accessibility probe for a rendered surface: names, targets, motion, tree.
 *
 * Four checks that `contrast-sweep.mjs` deliberately does not make, and cannot:
 * that sweep injects `animation:none!important` before measuring, which is
 * correct for colour and fatal for any question about motion.
 *
 * The checks themselves live in `a11y-checks.mjs`, shared with
 * `apps/web/e2e/a11y.spec.ts` so the CLI and the suite cannot drift.
 *
 * Each gate carries its own control, for the reason the contrast sweep carries
 * two: a probe that has never been seen to fail is not a check, and this repo
 * has already shipped one that could not fail on the pair it was filtering.
 *
 *   names   — every interactive control has a DURABLE accessible name.
 *   targets — 24x24 (WCAG 2.2 SC 2.5.8, AA), or classified against the inline
 *             exception RATHER than excused by it.
 *   motion  — under emulated `prefers-reduced-motion: reduce`, nothing animates.
 *             Asserted with `getAnimations()`, because DESIGN.md §5's prescribed
 *             audit reads the stylesheet and the defect is in the render: two
 *             mocks named their animated selectors in a reduce block that sat
 *             above the rules declaring them, and lost the cascade.
 *   tree    — the aria tree, verbatim. The announcement text itself, not a
 *             claim about it.
 *
 * Usage: node scripts/a11y-probe.mjs <url> [--quiet]
 */
import { createRequire } from 'node:module';
import {
  CONTROL_PREFIX,
  INTERACTIVE,
  MOTION_CONTROL_NAME,
  injectMotionControl,
  injectNameAndTargetControls,
  inspect,
  runningAnimations,
} from './a11y-checks.mjs';

const require = createRequire(new URL('../apps/web/package.json', import.meta.url));
const { chromium } = require('@playwright/test');

const url = process.argv[2];
if (!url) {
  console.error('usage: node scripts/a11y-probe.mjs <url> [--quiet]');
  process.exit(2);
}
const quiet = process.argv.includes('--quiet');

const browser = await chromium.launch();

// Pass 1 — names, targets and the tree, with motion left alone.
const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
await page.goto(url, { waitUntil: 'networkidle' });
// The tree is RECORDED EVIDENCE of what a screen reader announces, so it is
// taken before the controls are injected. Otherwise every recording ends with a
// nameless textbox and a 10x10 button that exist only because the probe put
// them there — the measurement contaminating the thing measured.
const tree = await page.locator('body').ariaSnapshot();
await page.evaluate(injectNameAndTargetControls);
const { names, targets } = await page.evaluate(inspect, INTERACTIVE);

// Pass 2 — motion, in a context that was told to reduce it. No style override:
// injecting one would make every page pass.
const reduced = await browser.newContext({
  viewport: { width: 1440, height: 1000 },
  reducedMotion: 'reduce',
});
const motionPage = await reduced.newPage();
await motionPage.goto(url, { waitUntil: 'networkidle' });
await motionPage.evaluate(injectMotionControl);
// An animation started during load has to exist before it can be seen.
await motionPage.waitForTimeout(300);
const animations = await motionPage.evaluate(runningAnimations);

await browser.close();

const isControl = (where) => where.includes(CONTROL_PREFIX);
const namelessControlCaught = names.some(
  (n) => n.where.includes(`${CONTROL_PREFIX}nameless`) && n.source === 'none',
);
const tinyControlCaught = targets.some(
  (t) => t.where.includes(`${CONTROL_PREFIX}tiny`) && t.verdict === 'undersized',
);
const motionControlCaught = animations.some((a) => a.name === MOTION_CONTROL_NAME);

const realNames = names.filter((n) => !isControl(n.where));
const realTargets = targets.filter((t) => !isControl(t.where));
const realAnimations = animations.filter((a) => a.name !== MOTION_CONTROL_NAME);

const unnamed = realNames.filter((n) => n.source === 'none' || n.source === 'placeholder-only');
const undersized = realTargets.filter((t) => t.verdict === 'undersized');

console.log(
  JSON.stringify(
    {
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
        bySource: realNames.reduce(
          (acc, n) => ({ ...acc, [n.source]: (acc[n.source] ?? 0) + 1 }),
          {},
        ),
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
    },
    null,
    2,
  ),
);

const controlsHeld = namelessControlCaught && tinyControlCaught && motionControlCaught;
process.exit(
  controlsHeld && unnamed.length === 0 && undersized.length === 0 && realAnimations.length === 0
    ? 0
    : 1,
);
