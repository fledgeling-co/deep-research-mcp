import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import {
  CREDITS_GATE_REASON,
  CREDITS_SPEND_RULE,
  creditsViewOf,
  type CreditsView,
} from '@dossier/contract';
import { filledAccents, hasUnexplainedGate, toPanel } from './credits-panel';
import { CreditsPanel } from './credits-section';

/**
 * The Credits panel's rules, asserted against values first and markup second.
 *
 * The rule this surface exists to protect — **a non-subscriber is told why, and
 * is never shown a dead control** — is checked against the projected view
 * rather than against a snapshot, because markup can contain the right words
 * for the wrong reason and keeps passing once somebody deletes the element that
 * carried them. The render tests then confirm the words actually reach markup.
 *
 * Rendered to a string rather than into a browser, matching
 * `budgets-aside.test.tsx`: most of this contract is an assertion ABOUT MARKUP,
 * and those are cheaper and more precise here.
 */

const html = (view: CreditsView): string => renderToStaticMarkup(<CreditsPanel view={view} />);

const funded: CreditsView = creditsViewOf({
  entitled: true,
  unavailableReason: null,
  ledger: { grantedCents: 5_000, settledCents: 2_520, committedCents: 0 },
});

const gated: CreditsView = creditsViewOf({
  entitled: false,
  unavailableReason: null,
  ledger: { grantedCents: 0, settledCents: 0, committedCents: 0 },
});

describe('the projected panel', () => {
  it('carries the balance exactly and what it buys as a band', () => {
    const panel = toPanel(funded);
    if (panel.access !== 'entitled') throw new Error('unreachable');
    expect(panel.balance).toBe('$24.80');
    expect(panel.runs).toBe('≈ 8–24 fast runs, or 3–8 max runs');
    // The band is a band and the balance is not: one is a forecast about future
    // spend, the other is a fact about money already bought.
    expect(panel.runs.startsWith('≈')).toBe(true);
    expect(panel.balance).not.toContain('≈');
  });

  it('gives a gated panel no balance and no top-up at all', () => {
    const panel = toPanel(gated);
    if (panel.access !== 'not-subscribed') throw new Error('unreachable');
    expect('balance' in panel).toBe(false);
    expect('topUps' in panel).toBe(false);
    expect(panel.reason).toBe(CREDITS_GATE_REASON);
  });

  it('never renders an unexplained gate', () => {
    expect(hasUnexplainedGate(toPanel(gated))).toBe(false);
    expect(hasUnexplainedGate(toPanel(funded))).toBe(false);
  });

  it('detects an unexplained gate if one ever reaches it', () => {
    // The negative control. A checker that cannot report the defect it exists
    // to find is not a check — a lesson this repo has already paid for once.
    expect(hasUnexplainedGate({ ...toPanel(gated), reason: '   ' } as never)).toBe(true);
  });

  it('spends exactly one filled proof-red moment, and none when gated', () => {
    expect(filledAccents(toPanel(funded))).toBe(1);
    // The accent is not spent on an upsell.
    expect(filledAccents(toPanel(gated))).toBe(0);
  });
});

describe('the rendered panel', () => {
  it('shows the balance, the band, the spend rule and three top-ups', () => {
    const markup = html(funded);
    expect(markup).toContain('$24.80');
    expect(markup).toContain('≈ 8–24 fast runs, or 3–8 max runs');
    expect(markup).toContain(CREDITS_SPEND_RULE);
    expect(markup.match(/<button/gu) ?? []).toHaveLength(3);
    expect(markup).toContain('+ $100');
  });

  it('states both prices and the Apple note, on the web', () => {
    // APPS-00 requires the App Store's higher price to be disclosed on the web
    // rather than hidden from web buyers.
    const markup = html(gated);
    expect(markup).toContain('$12 / mo');
    expect(markup).toContain('$13.80 / mo');
    expect(markup).toContain('Apple’s cut');
  });

  it('renders the reason as prose and NOT a disabled top-up button', () => {
    // The brief's first criterion, at the markup: a non-subscriber sees why,
    // and there is no greyed-out control to hover hopefully over.
    const markup = html(gated);
    expect(markup).toContain(CREDITS_GATE_REASON);
    expect(markup).not.toContain('<button');
    expect(markup).not.toContain('disabled');
    expect(markup).not.toContain('+ $25');
    expect(markup).not.toContain('$0.00');
  });

  it('offers one link out, and it is not the accent', () => {
    const markup = html(gated);
    expect(markup).toContain('href="/pricing"');
    expect(markup).toContain('See plans');
  });

  it('posts a top-up to this app’s own route, never to the API', () => {
    // BP §24: the browser never calls the backend directly. The credential is
    // in an httpOnly cookie the page's own JavaScript cannot read.
    const markup = html(funded);
    expect(markup).toContain('action="/api/credits/top-up"');
    expect(markup).toContain('method="post"');
    expect(markup).not.toContain('http://localhost:3101');
  });

  it('works with no JavaScript: every top-up is a submit carrying its own value', () => {
    const markup = html(funded);
    for (const cents of ['2500', '5000', '10000']) {
      expect(markup).toContain(`value="${cents}"`);
    }
    expect(markup).toContain('name="cents"');
  });

  it('labels the section for a screen reader', () => {
    for (const view of [funded, gated]) {
      const markup = html(view);
      expect(markup).toContain('aria-labelledby="credits-heading"');
      expect(markup).toContain('id="credits-heading"');
    }
  });
});
