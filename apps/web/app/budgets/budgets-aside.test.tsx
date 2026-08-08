import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { BudgetRow, SpendRefusal } from '@dossier/contract';
import { BudgetRefusal, BudgetsAside } from './budgets-aside';

/**
 * The two components a sibling feature consumes.
 *
 * `BudgetsAside` renders on `/devices` today and on the dashboard when one
 * exists. `BudgetRefusal` is vended for `DOS-run-lifecycle`'s composer, which
 * is the surface that can actually be refused — the same arrangement AppCore
 * uses for `RunSurfaceToken`: declared and tested here, consumed there.
 *
 * Tested against the rendered string rather than a browser, for the reason
 * `document.test.tsx` gives: most of the design contract is an assertion ABOUT
 * MARKUP, and those are cheaper and far more precise here.
 */

function row(over: Partial<BudgetRow> = {}): BudgetRow {
  return {
    provider: 'gemini',
    providerLabel: 'Google Gemini',
    consoleUrl: 'https://aistudio.google.com/apikey',
    optionalNote: null,
    keyState: 'held-locally',
    maskedKey: 'sk-••••••••••••••••3f9a',
    budget: { provider: 'gemini', limitCents: 6000, period: 'calendar-month', warnThreshold: 0.8 },
    settledCents: 4120,
    committedCents: 0,
    periodStart: 1,
    periodEnd: 2,
    periodLabel: 'Aug',
    periodResetLabel: '1 Sep',
    notice: { periodStart: 1, warnedAt: null, breachedAt: null },
    ...over,
  };
}

describe('BudgetsAside', () => {
  it('writes the compact pair the mock writes', () => {
    const html = renderToStaticMarkup(<BudgetsAside rows={[row()]} />);
    expect(html).toContain('$41.20 / $60');
    expect(html).not.toContain('$41.20 / $60.00');
  });

  it('gives a breached row the hatch class and no red fill', () => {
    const html = renderToStaticMarkup(
      <BudgetsAside
        rows={[
          row({
            budget: { provider: 'gemini', limitCents: 2500, period: 'calendar-month', warnThreshold: 0.8 },
            settledCents: 2500,
          }),
        ]}
      />,
    );
    expect(html).toContain('meterFillHatched');
    // Nothing on this surface may be a filled red bar. `--error` and `--proof`
    // are close enough by family that a second red reads as a competing signal.
    expect(html).not.toMatch(/background:\s*var\(--error\)/);
    expect(html).not.toMatch(/background:\s*var\(--proof\)/);
  });

  it('states its emptiness rather than rendering an empty card', () => {
    const html = renderToStaticMarkup(<BudgetsAside rows={[row({ budget: null })]} />);
    expect(html).toContain('No ceilings set');
  });

  it('carries the server-storage disclosure where the budgets are', () => {
    // The mock puts it here on purpose: with the keys, not in a settings page.
    const html = renderToStaticMarkup(<BudgetsAside rows={[row()]} />);
    expect(html).toContain('stored on our servers');
  });

  it('describes the meter to a screen reader, since colour never carries state alone', () => {
    const html = renderToStaticMarkup(
      <BudgetsAside
        rows={[
          row({
            budget: { provider: 'gemini', limitCents: 2500, period: 'calendar-month', warnThreshold: 0.8 },
            settledCents: 2500,
          }),
        ]}
      />,
    );
    expect(html).toContain('role="meter"');
    expect(html).toContain('over budget');
  });
});

describe('BudgetRefusal', () => {
  const refusal: SpendRefusal = {
    provider: 'openai',
    providerLabel: 'OpenAI',
    estimateLowCents: 300,
    estimateHighCents: 700,
    remainingCents: 0,
    limitCents: 2500,
    periodEnd: 42,
    periodResetLabel: '1 Sep',
    message: 'Estimated $3–7; $0.00 of $25.00 remains this period. Nothing has been charged.',
  };

  it('states what happened, what it cost, and the route out', () => {
    const html = renderToStaticMarkup(
      <BudgetRefusal message="This run would exceed the OpenAI budget" refusals={[refusal]} />,
    );
    expect(html).toContain('This run would exceed the OpenAI budget');
    expect(html).toContain('Nothing has been charged.');
    expect(html).toContain('Raise the limit');
    expect(html).toContain('1 Sep');
  });

  it('names every offending provider, not only the first', () => {
    const html = renderToStaticMarkup(
      <BudgetRefusal
        message="This run would exceed the OpenAI and Google Gemini budgets"
        refusals={[refusal, { ...refusal, provider: 'gemini', providerLabel: 'Google Gemini' }]}
      />,
    );
    expect(html.match(/Nothing has been charged\./g)).toHaveLength(2);
  });

  it('spends no filled red — the border and the chip carry the refusal', () => {
    const html = renderToStaticMarkup(
      <BudgetRefusal message="This run would exceed the OpenAI budget" refusals={[refusal]} />,
    );
    expect(html).not.toContain('btnRed');
    expect(html).not.toMatch(/background:\s*var\(--(error|proof)\)/);
  });

  it('announces itself, because a refusal arrives without being asked for', () => {
    const html = renderToStaticMarkup(
      <BudgetRefusal message="This run would exceed the OpenAI budget" refusals={[refusal]} />,
    );
    expect(html).toContain('role="alert"');
  });
});
