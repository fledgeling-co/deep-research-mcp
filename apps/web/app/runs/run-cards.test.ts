import { describe, expect, it } from 'vitest';
import type { Run, RunMember, RunState, StartRefusal } from '@dossier/contract';
import { startRefusalSchema } from '@dossier/contract';
import {
  formatBand,
  orderRuns,
  redFillCount,
  toCard,
  toRefusalCard,
  toneOf,
} from './run-cards';

const NOW = 1_700_000_000_000;

function member(over: Partial<RunMember> & Pick<RunMember, 'id'>): RunMember {
  return {
    label: over.id,
    state: 'running',
    failure: null,
    attempt: 0,
    resumeAt: null,
    detail: '',
    ...over,
  };
}

function run(over: Partial<Run> = {}): Run {
  return {
    id: 'run_8fe3a686',
    title: 'Vector DB memory claims, vendor by vendor',
    summary: null,
    question: 'q',
    state: 'running',
    tier: 'max',
    targetId: 'cloud',
    targetName: 'Cloud',
    originDeviceId: 'd1',
    startedAt: NOW - 724_000,
    finishedAt: null,
    lastProgressAt: NOW,
    members: [],
    estimate: { lowUsd: 3, highUsd: 7 },
    reason: null,
    reportSlug: null,
    ...over,
  };
}

describe('run cards', () => {
  it('renders elapsed as a duration and never as a percentage', () => {
    // DESIGN.md §5. There is nothing on a Run to divide by, so a percentage is
    // not merely absent — it is uncomputable, which is the point.
    const card = toCard(run(), NOW);
    expect(card.elapsed).toBe('12:04');
    for (const value of Object.values(card)) {
      if (typeof value === 'string') expect(value).not.toContain('%');
    }
  });

  it('holds the elapsed clock at the finish rather than counting on for ever', () => {
    const finished = run({ state: 'done', finishedAt: NOW - 500_000 });
    expect(toCard(finished, NOW).elapsed).toBe('3:44');
  });

  it('renders a cost as a band, with the mark on the low end only', () => {
    expect(formatBand({ lowUsd: 3, highUsd: 7 })).toBe('~$3–7');
    expect(formatBand({ lowUsd: 1, highUsd: 3 })).toBe('~$1–3');
    expect(formatBand({ lowUsd: 0, highUsd: 0 })).toBe('$0');
    // Never `~$3–$7`.
    expect(formatBand({ lowUsd: 3, highUsd: 7 })).not.toContain('–$');
  });

  it('counts the chips the mock draws, with a parked member reading as retrying', () => {
    const card = toCard(
      run({
        members: [
          member({ id: 'gemini', state: 'running' }),
          member({ id: 'claude-cli', state: 'pending' }),
          member({ id: 'codex-cli', state: 'done' }),
          member({ id: 'cursor-cli', state: 'done' }),
          member({ id: 'grok-cli', state: 'parked' }),
        ],
      }),
      NOW,
    );
    expect(card.chips).toEqual([
      { label: '2 running', tone: 'neutral' },
      { label: '2 done', tone: 'ok' },
      // A warning, not an error: it parks and resumes when capacity frees.
      { label: '1 retrying', tone: 'warning' },
    ]);
  });

  it('shows the dark terminal block ONLY where a run is actually executing', () => {
    // DESIGN.md §1, and its own self-critique names this block as the thing
    // most likely to metastasise. Enumerated over every state rather than
    // spot-checked.
    const executing: RunState[] = ['running', 'retrying'];
    const notExecuting: RunState[] = [
      'awaitingAnswer',
      'paused',
      'stalled',
      'done',
      'failed',
      'cancelled',
    ];
    for (const state of executing) {
      expect(toCard(run({ state }), NOW).showsTerminal).toBe(true);
    }
    for (const state of notExecuting) {
      expect(toCard(run({ state }), NOW).showsTerminal).toBe(false);
    }
  });

  it('does not show the terminal block while the interview is open', () => {
    // The mock's chip says "Free · nothing has spent yet", which is only true
    // if nothing is running — so a dark block depicting execution would
    // contradict the copy beside it.
    expect(toCard(run({ state: 'awaitingAnswer' }), NOW).showsTerminal).toBe(false);
  });

  it('sorts a live run first however long ago it started', () => {
    const ordered = orderRuns([
      run({ id: 'old-done', state: 'done', startedAt: NOW - 1_000 }),
      run({ id: 'live', state: 'running', startedAt: NOW - 900_000 }),
      run({ id: 'older-done', state: 'done', startedAt: NOW - 5_000_000 }),
    ]);
    expect(ordered.map((r) => r.id)).toEqual(['live', 'old-done', 'older-done']);
  });

  it('maps every state to a tone', () => {
    const states: RunState[] = [
      'running',
      'retrying',
      'awaitingAnswer',
      'paused',
      'stalled',
      'done',
      'failed',
      'cancelled',
    ];
    for (const state of states) {
      expect(['live', 'waiting', 'settled', 'stopped']).toContain(toneOf(state));
    }
    // Stalled is not settled: the brief requires it reported distinctly, and a
    // reader must not take it for a finished run.
    expect(toneOf('stalled')).not.toBe(toneOf('done'));
  });
});

describe('refusal cards', () => {
  function refusal(over: Partial<StartRefusal> = {}): StartRefusal {
    return {
      kind: 'budget',
      message: 'This run would exceed the OpenAI budget',
      detail: 'Estimated $3–7; $0.00 of $25.00 remains. Nothing has been charged.',
      charged: false,
      ...over,
    };
  }

  it('states what happened, what it cost, and the route out', () => {
    const card = toRefusalCard(refusal());
    expect(card.heading).toBe('This run would exceed the OpenAI budget');
    expect(card.detail).toContain('Nothing has been charged');
    expect(card.actions.length).toBeGreaterThan(0);
  });

  it('a budget refusal is never a filled red bar', () => {
    // `--error` beside `--proof` reads as a second red moment. The chip and the
    // wash carry the breach; no action on this card is a red fill.
    const card = toRefusalCard(refusal({ kind: 'budget' }));
    expect(card.chipTone).toBe('error');
    expect(card.actions.every((a) => a.emphasis === 'ghost')).toBe(true);
  });

  it('three refusal cards side by side spend exactly one red fill', () => {
    // The arrangement the mock draws, and DESIGN.md §2 allows one filled red
    // moment per viewport. Computed rather than eyeballed.
    const cards = [
      toRefusalCard(refusal({ kind: 'budget' })),
      toRefusalCard(refusal({ kind: 'cloud-unavailable' })),
      toRefusalCard(refusal({ kind: 'no-keys' })),
    ];
    expect(redFillCount(cards)).toBe(1);
  });

  it('every refusal kind produces a card rather than falling through', () => {
    // Read off the schema rather than listed by hand. The hand-written list
    // missed `key-unreachable` when `DOS-key-vault` added it and reported a
    // pass — a completeness test that has to be edited to stay complete is
    // testing whoever last edited it.
    const kinds = startRefusalSchema.shape.kind.options;
    expect(kinds.length).toBeGreaterThanOrEqual(6);
    for (const kind of kinds) {
      const card = toRefusalCard(refusal({ kind }));
      expect(card.heading.length).toBeGreaterThan(0);
      expect(card.chip.length).toBeGreaterThan(0);
    }
  });

  it('a key the cloud cannot reach never offers to sell anything', () => {
    // The neighbouring `no-keys` card spends the viewport's red fill because
    // its way out is a purchase. This refusal's ways out are both free, and it
    // is the one that declines to spend credits on the user's behalf — so an
    // "Add credits" button here would contradict the decision that produced it.
    const card = toRefusalCard(refusal({ kind: 'key-unreachable' }));
    expect(card.actions.every((a) => a.emphasis === 'ghost')).toBe(true);
    expect(card.actions.some((a) => /credit/i.test(a.label))).toBe(false);
    expect(redFillCount([card])).toBe(0);
  });
});
