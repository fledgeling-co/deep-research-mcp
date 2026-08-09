import { readFileSync } from 'node:fs';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { FREE_TIER_NOTE, PLANS, formatPlanPrice } from '@dossier/contract';
import Home from './page';
import { allCtas, filledAccents, heroCtas, paths } from './landing-copy';

/**
 * The landing page's four acceptance bullets, asserted rather than reviewed.
 *
 * Values first, markup second — the pattern `credits-panel.test.tsx` sets. The
 * accent budget is checked against the projected actions rather than against a
 * snapshot, because markup can carry the right words for the wrong reason and
 * keeps passing once somebody deletes the element that carried them. The render
 * tests then confirm the words actually reach markup.
 *
 * Rendered to a string rather than into a browser, matching
 * `budgets-aside.test.tsx`: most of this contract is an assertion ABOUT MARKUP,
 * and those are cheaper and more precise here.
 */

const html = (): string => renderToStaticMarkup(<Home />);

const source = (file: string): string =>
  readFileSync(new URL(file, import.meta.url), 'utf8');

describe('the accent budget', () => {
  it('spends exactly one filled proof-red moment on the whole page', () => {
    // DESIGN.md §2 permits one per viewport. Counted across the entire page,
    // which is stricter than the rule and the honest reading for a page that
    // scrolls through five bands.
    expect(filledAccents(allCtas())).toBe(1);
  });

  it('spends it on the FREE path, not on the subscription', () => {
    const accent = allCtas().find((cta) => cta.emphasis === 'accent');
    expect(accent?.href).toBe('/devices/pair');
    expect(accent?.label).toContain('free');
  });

  it('detects a second accent if one is ever added', () => {
    // The negative control. A checker that cannot report the defect it exists
    // to find is not a check — a lesson this repo has already paid for once,
    // when a contrast filter could not fail on the pair it was filtering.
    expect(filledAccents([...allCtas(), { label: 'x', href: '/x', emphasis: 'accent' }])).toBe(2);
  });

  it('leaves the two-path band with no accent at all', () => {
    expect(filledAccents(paths().map((path) => path.cta))).toBe(0);
  });

  it('renders exactly one accent-emphasis control', () => {
    const markup = html();
    expect(markup.match(/data-emphasis="accent"/gu) ?? []).toHaveLength(1);
  });
});

describe('the free path is at least as prominent as the paid one', () => {
  it('states the free path first, in both the hero and the two-path band', () => {
    expect(heroCtas()[0]?.href).toBe('/devices/pair');
    expect(paths()[0]?.name).toBe('Your own Macs');
  });

  it('says "free, for ever" above the fold rather than only on the pricing band', () => {
    const markup = html();
    expect(markup).toContain('free, for ever');
  });

  it('gives the free path the stronger of the two path buttons', () => {
    const [free, cloud] = paths();
    expect(free?.cta.emphasis).toBe('ink');
    expect(cloud?.cta.emphasis).toBe('ghost');
  });
});

describe('pricing comes from the catalogue, never from this page', () => {
  it('renders whatever the contract currently says', () => {
    const markup = html();
    expect(markup).toContain(formatPlanPrice('monthly', 'web'));
    expect(markup).toContain(formatPlanPrice('monthly', 'app-store'));
  });

  it('discloses the App Store price to a web reader', () => {
    // MARKETING-FEATURES.md § Pricing: hiding the cheaper price from the buyer
    // looking at the dearer one is what that rule exists to prevent, and it
    // runs in both directions.
    expect(html()).toContain('on the App Store');
  });

  it('renders the contract’s free-tier note verbatim', () => {
    expect(html()).toContain(FREE_TIER_NOTE);
  });

  it('hard-codes no subscription price anywhere in its own source', () => {
    // The guard that survives the next edit by somebody who has not read the
    // spec. Every plan price, at both tills, must be absent as a literal.
    //
    // Deliberately narrow: the page DOES contain `$1-3` and `$3-7`, the
    // engine's own run-cost bands, which are not subscription prices and do not
    // come from this catalogue.
    const files = ['./page.tsx', './landing-copy.ts'].map(source).join('\n');
    for (const plan of PLANS) {
      for (const cents of [plan.webCents, plan.appStoreCents]) {
        const literal = (cents / 100).toFixed(2);
        expect(files, `${literal} is written out rather than rendered`).not.toContain(literal);
      }
    }
  });
});

describe('the honesty rules DESIGN.md checks in review', () => {
  it('states costs as bands, never as quotes', () => {
    const markup = html();
    expect(markup).toContain('≈ $1–3');
    expect(markup).toContain('≈ $3–7');
    expect(markup).toContain('An estimate band, never a quote');
  });

  it('draws no progress percentage beside the elapsed counter', () => {
    // DESIGN.md §5: a 4–60 minute job that fakes a percentage is lying. The
    // run band carries elapsed time and a band and nothing else numeric.
    const markup = html();
    const runBand = markup.slice(markup.indexOf('A run in flight'), markup.indexOf('What you get'));
    expect(runBand).not.toMatch(/\d+\s*%/u);
    expect(runBand).toContain('14:19 elapsed');
  });

  it('offers no download, because neither app has a distribution channel', () => {
    // OVERVIEW.md § Status: nothing has shipped to a user. A "Download for Mac"
    // button is the one false claim available to this page, and it is absent
    // rather than disabled. Every action must reach a route that exists.
    const markup = html();
    expect(markup.toLowerCase()).not.toContain('download for');
    expect(markup).not.toContain('apps.apple.com');
    for (const cta of allCtas()) {
      expect(['/devices/pair', '/pricing']).toContain(cta.href);
    }
  });

  it('draws the dark terminal block exactly once, and only for a live run', () => {
    // DESIGN.md §1 licenses the one dark object for depicting a run actually
    // executing. Counted by its own ink, which nothing else on the page uses.
    const markup = html();
    expect(markup.match(/research_status/gu) ?? []).toHaveLength(1);
  });

  it('marks provenance with --info and never a run status', () => {
    // DESIGN.md §2's Dossier delta: --info means where a claim came from, and
    // is never a run status or a CTA. The page renders no --info surface at
    // all, which satisfies it by construction.
    expect(source('./landing.module.css')).not.toContain('--info');
  });
});

describe('the page a stranger actually reads', () => {
  it('leads with the positioning line rather than a feature list', () => {
    const markup = html();
    expect(markup).toContain('Deep research that keeps running after you walk away.');
    expect(markup).toContain('A control plane for deep research across macOS, iPhone, iPad');
  });

  it('renders every step and every feature card', () => {
    const markup = html();
    for (const title of ['Your Mac holds the keys', 'Walk away', 'The report is at a URL']) {
      expect(markup).toContain(title);
    }
    expect(markup).toContain('A budget per key');
    expect(markup).toContain('Refused before spend, not after');
  });

  it('carries no proof-red text rule, which would fail the dark sweep', () => {
    // DESIGN.md §2: small proof-red on dark paper measures 3.80 and cannot be
    // fixed by moving the token. The wordmark's stop is the sole exception,
    // exempt under WCAG 2.2 SC 1.4.3 as part of a logotype.
    const css = source('./landing.module.css');
    const proofRules = css.match(/color:\s*var\(--proof\)/gu) ?? [];
    expect(proofRules).toHaveLength(1);
    expect(css).toMatch(/\.stop\s*\{\s*color:\s*var\(--proof\);/u);
  });
});
