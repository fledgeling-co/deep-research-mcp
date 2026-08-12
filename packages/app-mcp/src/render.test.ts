import { describe, expect, it } from 'vitest';
import {
  RUN_STATES,
  startRefusalSchema,
  type BudgetsResponse,
  type Fleet,
  type StartRefusal,
} from '@dossier/contract';
import { CLOUD_URL_VAR, CREDENTIAL_VAR, loadConfig } from './config.js';
import { DossierClient } from './client.js';
import { reportSchema } from './reports.js';
import {
  renderBudgets,
  renderCostBand,
  renderCreateRefusal,
  renderElapsed,
  renderFleet,
  renderReport,
  renderReportList,
  renderRun,
  renderSpendDecision,
} from './render.js';
import { aRun } from './runs.fixture.js';

const client = new DossierClient(
  loadConfig({
    [CLOUD_URL_VAR]: 'http://localhost:3100',
    [CREDENTIAL_VAR]: 'cred_0123456789abcdefghijklmnop',
  }),
  async () => new Response('{}'),
);

const SLUG = 'aBcD1234eFgH5678iJkL90';
const NOW = 1_756_000_000_000;

/**
 * The probe for rule 2: a percentage anywhere in run progress.
 *
 * Deliberately broad — a bare `%`, `87%`, `87 %`, `0.87 complete`, the word
 * "percent". A probe that only matched `\d+%` would pass a render that said
 * "87 percent done", which is the same lie with different characters.
 */
const PERCENTAGE = /\d\s*%|%\s*(complete|done|progress)|\bpercent\b|\bprogress:\s*\d/i;

/**
 * The probe for rule 1: a cost written as a single number rather than a band.
 *
 * Matches `$7.00` or `$7` NOT immediately preceded by an en dash (which is what
 * a band's high end looks like: `~$3–7`) and not followed by one.
 */
const BARE_QUOTE = /(?<![–-])\$\d+(?:\.\d+)?(?![–-])/;

describe('the probes themselves fire', () => {
  // Negative controls. Every assertion below is a `not.toMatch`, and a
  // `not.toMatch` passes just as cheerfully when the pattern is wrong as when
  // the code is clean. These four assert the patterns catch what they are for.
  it.each(['87% complete', '87 % done', 'progress: 42', 'forty percent through'])(
    'the percentage probe catches %s',
    (bad) => {
      expect(bad).toMatch(PERCENTAGE);
    },
  );

  it.each(['Estimate: $7.00', 'costs $3 for this run'])('the quote probe catches %s', (bad) => {
    expect(bad).toMatch(BARE_QUOTE);
  });

  it('the quote probe does not fire on a band', () => {
    expect('~$3–7').not.toMatch(BARE_QUOTE);
    expect(renderCostBand({ lowUsd: 3, highUsd: 7 })).not.toMatch(BARE_QUOTE);
  });
});

// ── Rule 1: costs are estimate bands, never quotes ───────────────────────────

describe('costs are bands', () => {
  it('writes a band the way every mock writes it', () => {
    expect(renderCostBand({ lowUsd: 3, highUsd: 7 })).toBe('~$3–7');
    expect(renderCostBand({ lowUsd: 1, highUsd: 3 })).toBe('~$1–3');
  });

  it('never hardens a run estimate into a number', () => {
    const rendered = renderRun(aRun({ estimate: { lowUsd: 3, highUsd: 7 } }), NOW, client);
    expect(rendered).toContain('~$3–7');
    expect(rendered).toMatch(/a band, not a quote/);
    expect(rendered).not.toMatch(BARE_QUOTE);
  });

  it('never hardens the cloud cost band on the fleet', () => {
    expect(renderFleet(aFleet())).not.toMatch(BARE_QUOTE);
  });
});

// ── Rule 2: no fake progress percentages ─────────────────────────────────────

describe('run progress is a state and an elapsed time, never a percentage', () => {
  it('formats elapsed the way the mock counter does', () => {
    expect(renderElapsed(0, 724_000)).toBe('12:04');
    expect(renderElapsed(0, 3_731_000)).toBe('1:02:11');
    expect(renderElapsed(0, 0)).toBe('0:00');
    // A finish time before a start time is a clock skew, not a negative run.
    expect(renderElapsed(1000, 0)).toBe('0:00');
  });

  // Every state the contract carries, not a subset — the render's STATE_WORDS is
  // a `Record<RunState, string>` and a ninth state must fail to compile, but a
  // percentage could still be introduced into any one of the eight sentences.
  it.each([...RUN_STATES])('renders a %s run with no percentage in it', (state) => {
    const rendered = renderRun(
      aRun({ state, startedAt: NOW - 900_000, finishedAt: null }),
      NOW,
      client,
    );
    expect(rendered).not.toMatch(PERCENTAGE);
    expect(rendered).toMatch(/(Elapsed|Ran for): 15:00/);
  });

  it.each(['running', 'retrying', 'paused'] as const)(
    'tells a caller watching a live %s run that no percentage exists',
    (state) => {
      const rendered = renderRun(aRun({ state }), NOW, client);
      expect(rendered).toMatch(/cannot honestly compute a percentage/);
      expect(rendered).toMatch(/Elapsed: 12:04/);
    },
  );

  it.each(['awaitingAnswer', 'stalled'] as const)(
    'says a %s run will not move on its own, which is the actionable part',
    (state) => {
      const rendered = renderRun(aRun({ state }), NOW, client);
      expect(rendered).toMatch(/will not move on its own/);
      expect(rendered).not.toMatch(/cannot honestly compute a percentage/);
    },
  );

  it.each(['done', 'failed', 'cancelled'] as const)(
    'renders a settled %s run with a final elapsed and no percentage either',
    (state) => {
      const rendered = renderRun(
        aRun({ state, startedAt: NOW - 252_000, finishedAt: NOW - 1000 }),
        NOW,
        client,
      );
      expect(rendered).not.toMatch(PERCENTAGE);
      expect(rendered).toMatch(/Ran for: 4:11/);
    },
  );

  it('prints member counts, which are counts of things rather than a fraction', () => {
    // `progressOf` is the contract's, and `RunProgress` has no percentage field
    // precisely so that no surface can invent one.
    const rendered = renderRun(aRun(), NOW, client);
    expect(rendered).toMatch(/Panel: 1 running · 1 done · 0 retrying/);
    expect(rendered).not.toMatch(PERCENTAGE);
  });

  it("prints a retrying member the way the web app's run card does", () => {
    const rendered = renderRun(
      aRun({
        state: 'retrying',
        members: [
          {
            id: 'grok',
            label: 'grok-cli',
            state: 'retrying',
            failure: 'capacity',
            attempt: 2,
            resumeAt: NOW + 60_000,
            detail: 'rate limited',
          },
        ],
      }),
      NOW,
      client,
    );
    expect(rendered).toMatch(/`grok-cli` retrying — rate limited · attempt 2 of 30/);
  });

  it('says a paused run resumes on its own and is not re-charged', () => {
    // The mock's offline card, in words: "They resume on their own when the
    // connection returns. Nothing is lost and nothing is re-charged."
    const rendered = renderRun(aRun({ state: 'paused' }), NOW, client);
    expect(rendered).toMatch(/resumes on its own/);
    expect(rendered).toMatch(/nothing is re-charged/);
  });

  // A budget percentage IS honestly computable, and the contract already
  // prints one. The rule is about progress a system cannot know.
  it('still prints a budget percentage, which is exact arithmetic', () => {
    expect(renderBudgets(aBudgetBoard())).toMatch(/\d+% of the/);
  });
});

// ── Rule 3: an unreachable machine is listed, never hidden ───────────────────

describe('the fleet lists every machine', () => {
  it('keeps an unreachable Mac in the list, marked and explained', () => {
    const rendered = renderFleet(aFleet());
    expect(rendered).toContain('Loft');
    expect(rendered).toContain('Mac mini');
    expect(rendered).toMatch(/Mac mini.*unreachable, still paired/);
    expect(rendered).toMatch(/unreachable · last seen 3 days ago/);
  });

  it('tags this machine and lists the phone as a dispatcher, not a lesser Mac', () => {
    const rendered = renderFleet(aFleet());
    expect(rendered).toMatch(/Loft.*this machine/);
    expect(rendered).toMatch(/dispatches only/);
  });

  it('states why cloud is unavailable rather than omitting it', () => {
    const fleet = aFleet();
    const rendered = renderFleet({
      ...fleet,
      cloud: { available: false, unavailableReason: 'no subscription', costBand: { lowUsd: 3, highUsd: 7 } },
    });
    expect(rendered).toMatch(/Cloud.*not available: no subscription/);
  });
});

// ── refusals carry every offending provider ──────────────────────────────────

describe('renderCreateRefusal', () => {
  const budget: StartRefusal = {
    kind: 'budget',
    message: 'This run would exceed the OpenAI and xAI budgets',
    // Composed by `apps/api` from the shared rules — `decision.refusals.map(
    // fundingRefusalMessage).join(' ')` — so every offending provider is here
    // and the wording matches the web and the Mac exactly (AC3).
    detail:
      'OpenAI — estimated $3–7; $0.00 of $25.00 remains this period. Nothing has been charged. ' +
      'xAI — estimated $3–7; $1.20 of $10.00 remains this period. Nothing has been charged.',
    charged: false,
  };

  it('names every offending provider and says nothing was charged', () => {
    const rendered = renderCreateRefusal(budget);
    expect(rendered).toContain('OpenAI');
    expect(rendered).toContain('xAI');
    expect(rendered).toMatch(/nothing has been charged/i);
  });

  it("gives the ways out the mock's refusal card gives", () => {
    // "Raise the limit", "Run a cheaper tier", "Wait for the reset".
    const rendered = renderCreateRefusal(budget);
    expect(rendered).toMatch(/raise that key's limit/i);
    expect(rendered).toMatch(/wait for the period to reset/i);
  });

  it('gives a way out for every refusal kind the contract carries', () => {
    // A `Record<StartRefusal['kind'], string>` in the render means a sixth kind
    // fails to compile; this asserts none of the five is an empty string that
    // would compile fine and say nothing.
    for (const kind of startRefusalSchema.shape.kind.options) {
      const rendered = renderCreateRefusal({ ...budget, kind });
      expect(rendered).toMatch(/Ways out:/);
      expect(rendered).toMatch(/Nothing has started and nothing has been charged/);
    }
  });

  it('lists unavailable dispatch alternatives with the reason, never dropping them', () => {
    const rendered = renderCreateRefusal({
      kind: 'dispatch',
      message: 'Studio stopped answering',
      detail: 'Loft — 4 keys · idle · Cloud — no subscription',
      charged: false,
    });
    expect(rendered).toContain('Cloud — no subscription');
    expect(rendered).toMatch(/pick another target from `list_devices`/);
  });
});

describe('renderSpendDecision', () => {
  it('says an advisory check reserves nothing, and names the high end', () => {
    const rendered = renderSpendDecision(
      { ok: true, commitments: [{ provider: 'gemini', cents: 700 }] },
      { lowUsd: 3, highUsd: 7 },
    );
    expect(rendered).toContain('~$3–7');
    expect(rendered).toMatch(/[Nn]othing is reserved by asking/);
    expect(rendered).toMatch(/HIGH end of the band/);
  });
});

// ── reports ──────────────────────────────────────────────────────────────────

describe('renderReport', () => {
  const report = reportSchema.parse({
    slug: SLUG,
    title: 'Vector DB memory claims, vendor by vendor',
    summary: 'Six vendors claim in-memory 10M vectors; two publish the RAM figure.',
    panel: ['gemini', 'claude-cli'],
    sourceCount: 41,
    domainCount: 23,
    citationsCheckedAt: '2026-08-08T14:09:00.000Z',
    sources: [],
    status: 'published',
    publishedAt: '2026-08-08T14:20:00.000Z',
    revokedAt: null,
    expiresAt: null,
    url: `https://dossier.fledgeling.app/r/${SLUG}`,
  });

  it('carries the report URL and every file as its own line', () => {
    const rendered = renderReport(report, client, new Date(NOW));
    expect(rendered).toContain(`https://dossier.fledgeling.app/r/${SLUG}`);
    for (const kind of ['source', 'distilled', 'html']) {
      expect(rendered).toContain(`\`${kind}\``);
      expect(rendered).toContain(`http://localhost:3100/r/${SLUG}/download/${kind}`);
    }
    expect(rendered).toMatch(/read_report_file \{ reportId: "aBcD1234eFgH5678iJkL90", file: "source" \}/);
  });

  it('states the citation caveat the published page states', () => {
    expect(renderReport(report, client, new Date(NOW))).toMatch(
      /"live" means the URL resolves, not that the source supports the claim/,
    );
  });

  it('offers no files for a withdrawn report and says which state it is in', () => {
    const revoked = reportSchema.parse({
      ...JSON.parse(JSON.stringify({ ...report, publishedAt: report.publishedAt.toISOString() })),
      status: 'revoked',
      revokedAt: '2026-08-08T20:00:00.000Z',
      citationsCheckedAt: null,
      url: report.url,
    });
    const rendered = renderReport(revoked, client, new Date(NOW));
    expect(rendered).toMatch(/Not currently readable \(revoked\)/);
    expect(rendered).not.toContain('/download/source');
  });

  it('says so plainly when a device has published nothing', () => {
    expect(renderReportList([], new Date(NOW))).toBe('This device has published no reports yet.');
  });
});

// ── fixtures ─────────────────────────────────────────────────────────────────

function aFleet(): Fleet {
  const now = NOW;
  return {
    fleetId: 'flt_abc',
    now,
    cloud: { available: true, unavailableReason: null, costBand: { lowUsd: 3, highUsd: 7 } },
    devices: [
      {
        id: 'dev_loft',
        kind: 'mac',
        name: 'Loft',
        lastSeenAt: now - 4_000,
        pairedAt: now - 86_400_000,
        keyCount: 4,
        signedInRunners: 4,
        runningCount: 2,
        isSelf: true,
      },
      {
        id: 'dev_mini',
        kind: 'mac',
        name: 'Mac mini',
        lastSeenAt: now - 3 * 86_400_000,
        pairedAt: now - 10 * 86_400_000,
        keyCount: 2,
        signedInRunners: 1,
        runningCount: 0,
        isSelf: false,
      },
      {
        id: 'dev_phone',
        kind: 'ios',
        name: 'iPhone',
        lastSeenAt: now - 20_000,
        pairedAt: now - 5 * 86_400_000,
        keyCount: 0,
        signedInRunners: 0,
        runningCount: 0,
        isSelf: false,
      },
    ],
  };
}

function aBudgetBoard(): BudgetsResponse {
  const now = NOW;
  return {
    now,
    rows: [
      {
        provider: 'perplexity',
        providerLabel: 'Perplexity',
        consoleUrl: 'https://www.perplexity.ai/settings/api',
        optionalNote: null,
        keyState: 'held-locally',
        maskedKey: 'pplx-•••••••••••••••3f9a',
        budget: { provider: 'perplexity', limitCents: 2000, period: 'calendar-month', warnThreshold: 0.8 },
        settledCents: 1740,
        committedCents: 0,
        periodStart: now - 8 * 86_400_000,
        periodEnd: now + 22 * 86_400_000,
        periodLabel: 'Aug',
        periodResetLabel: '1 Sep',
        notice: { periodStart: now - 8 * 86_400_000, warnedAt: null, breachedAt: null },
      },
      {
        provider: 'openai',
        providerLabel: 'OpenAI',
        consoleUrl: 'https://platform.openai.com/api-keys',
        optionalNote: null,
        keyState: 'held-locally',
        maskedKey: 'sk-proj-•••••••••••1c4d',
        budget: { provider: 'openai', limitCents: 2500, period: 'calendar-month', warnThreshold: 0.8 },
        settledCents: 2500,
        committedCents: 0,
        periodStart: now - 8 * 86_400_000,
        periodEnd: now + 22 * 86_400_000,
        periodLabel: 'Aug',
        periodResetLabel: '1 Sep',
        notice: { periodStart: now - 8 * 86_400_000, warnedAt: now, breachedAt: now },
      },
      {
        provider: 'xai',
        providerLabel: 'xAI',
        consoleUrl: 'https://console.x.ai',
        optionalNote: 'Needed only for live X search. Everything else works without it.',
        keyState: 'absent',
        maskedKey: null,
        budget: null,
        settledCents: 0,
        committedCents: 0,
        periodStart: now - 8 * 86_400_000,
        periodEnd: now + 22 * 86_400_000,
        periodLabel: 'Aug',
        periodResetLabel: '1 Sep',
        notice: { periodStart: now - 8 * 86_400_000, warnedAt: null, breachedAt: null },
      },
    ],
  };
}

describe('renderBudgets', () => {
  it('states a breached budget by label and reset date, not as a bar', () => {
    const rendered = renderBudgets(aBudgetBoard());
    expect(rendered).toMatch(/OpenAI.*at its ceiling — runs using this key are refused until 1 Sep/);
  });

  it('says an unbudgeted key refuses nothing rather than inventing a ceiling of zero', () => {
    expect(renderBudgets(aBudgetBoard())).toMatch(/xAI.*no budget set, so nothing is refused/);
  });

  it('never prints key material, only the masked display string', () => {
    const rendered = renderBudgets(aBudgetBoard());
    expect(rendered).toContain('pplx-•••••••••••••••3f9a');
    expect(rendered).not.toMatch(/pplx-[A-Za-z0-9]{8}/);
  });
});
