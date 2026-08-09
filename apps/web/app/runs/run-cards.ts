import {
  formatElapsed,
  isLiveRunState,
  type Run,
  type RunState,
  type StartRefusal,
} from '@dossier/contract';

/**
 * Everything the run surfaces need to decide, without a component in sight.
 *
 * Kept out of the `.tsx` so it can be unit-tested directly rather than through a
 * render, and so the rules this screen exists to protect — **no percentage**,
 * **a cost is a band**, **the terminal block only where a run is executing** —
 * are asserted against values rather than against a snapshot of markup.
 */

export type RunTone = 'live' | 'waiting' | 'settled' | 'stopped';

export type RunCard = {
  run: Run;
  tone: RunTone;
  /** `12:04`. A duration, and the only quantity a live run can state honestly. */
  elapsed: string;
  /** `2 running`, `2 done`, `1 retrying` — the chips, already counted. */
  chips: { label: string; tone: 'neutral' | 'ok' | 'warning' }[];
  /** `~$3–7`, or `$0`. Never a single number for a non-free run. */
  costBand: string;
  /**
   * Whether the dark terminal block may be drawn.
   *
   * DESIGN.md §1 confines it to "a run actually executing", and its own
   * self-critique names this block as the thing most likely to metastasise. So
   * the permission is computed once, here, rather than decided by each caller.
   */
  showsTerminal: boolean;
  /** A stated sentence when it did not simply finish. */
  reason: string | null;
};

const LIVE_STATES: ReadonlySet<RunState> = new Set<RunState>(['running', 'retrying']);

export function toneOf(state: RunState): RunTone {
  if (LIVE_STATES.has(state)) return 'live';
  if (state === 'awaitingAnswer' || state === 'paused') return 'waiting';
  if (state === 'done') return 'settled';
  return 'stopped';
}

/**
 * `~$3–7`, with an en dash and the currency mark on the low end only — exactly
 * as every mock writes it, and never `~$3–$7`.
 */
export function formatBand(band: { lowUsd: number; highUsd: number }): string {
  if (band.highUsd <= 0) return '$0';
  return `~$${band.lowUsd}–${band.highUsd}`;
}

export function toCard(run: Run, now: number): RunCard {
  const counts = run.members.reduce(
    (acc, member) => {
      if (member.state === 'running' || member.state === 'pending') acc.running += 1;
      else if (member.state === 'done') acc.done += 1;
      // A parked member draws as retrying: to a reader, "waiting to try again"
      // is one idea, not two.
      else if (member.state === 'retrying' || member.state === 'parked') acc.retrying += 1;
      return acc;
    },
    { running: 0, done: 0, retrying: 0 },
  );

  const chips: RunCard['chips'] = [];
  if (counts.running > 0) chips.push({ label: `${counts.running} running`, tone: 'neutral' });
  if (counts.done > 0) chips.push({ label: `${counts.done} done`, tone: 'ok' });
  // A retrying member is a WARNING, not an error — it parks and resumes when
  // capacity frees.
  if (counts.retrying > 0) chips.push({ label: `${counts.retrying} retrying`, tone: 'warning' });

  const finishedOrNow = run.finishedAt ?? now;

  return {
    run,
    tone: toneOf(run.state),
    // There is no percentage here and no way to compute one: `formatElapsed`
    // returns a duration, and nothing on `Run` carries a total to divide by.
    elapsed: formatElapsed(Math.max(0, finishedOrNow - run.startedAt), 'clock'),
    chips,
    costBand: formatBand(run.estimate),
    // Only a genuinely executing run. A paused run is not executing, and an
    // awaiting-answer run has not started — the mock's own chip says
    // "Free · nothing has spent yet", which is only true if nothing is running.
    showsTerminal: LIVE_STATES.has(run.state),
    reason: run.reason,
  };
}

/** Newest first, and a live run always leads regardless of when it started. */
export function orderRuns(runs: Run[]): Run[] {
  return [...runs].sort((a, b) => {
    const liveDelta = Number(isLiveRunState(b.state)) - Number(isLiveRunState(a.state));
    if (liveDelta !== 0) return liveDelta;
    return b.startedAt - a.startedAt;
  });
}

/**
 * The refusal cards the web mock draws.
 *
 * Each names what happened, what it cost — nothing — and the route out. A
 * budget refusal is NEVER a filled red bar: the chip and the wash carry it,
 * because `--error` beside `--proof` reads as a second red moment.
 */
export type RefusalCard = {
  chip: string;
  chipTone: 'error' | 'warning' | 'neutral';
  heading: string;
  detail: string;
  actions: { label: string; emphasis: 'ghost' | 'red' }[];
};

export function toRefusalCard(refusal: StartRefusal): RefusalCard {
  switch (refusal.kind) {
    case 'budget':
      return {
        chip: '✕ Refused',
        chipTone: 'error',
        heading: refusal.message,
        detail: refusal.detail,
        actions: [
          { label: 'Raise the limit', emphasis: 'ghost' },
          { label: 'Run without it', emphasis: 'ghost' },
        ],
      };
    case 'cloud-unavailable':
      return {
        chip: 'Sandbox unavailable',
        chipTone: 'warning',
        heading: 'Cloud runs are paused',
        detail: refusal.detail.length > 0 ? refusal.detail : refusal.message,
        actions: [{ label: 'Run on a Mac instead', emphasis: 'ghost' }],
      };
    case 'no-keys':
      return {
        chip: 'No keys',
        chipTone: 'neutral',
        heading: 'Add a key, or use credits',
        detail: 'Cloud runs need either a provider key of yours or a credit balance.',
        // The one red fill on this card, and the only refusal that gets one:
        // it is the only one whose way out is a purchase.
        actions: [
          { label: 'Add a key', emphasis: 'ghost' },
          { label: 'Add credits', emphasis: 'red' },
        ],
      };
    case 'key-unreachable':
      return {
        chip: 'Key out of reach',
        chipTone: 'warning',
        // The contract's own sentences, both of them. It already knows whether
        // the key is on a Mac or sealed in the account, and the way out differs
        // between those — reconstructing it here would give the composer and
        // the spend screen two wordings for one event.
        heading: refusal.message,
        detail: refusal.detail,
        // **No red fill.** The neighbouring `no-keys` card spends one because
        // its way out is a purchase; this one's ways out are both free, and a
        // refusal that offers to sell you something you do not need is the
        // upsell DESIGN.md §11 keeps the accent away from.
        actions: [
          { label: 'Hold it for cloud runs', emphasis: 'ghost' },
          { label: 'Run on a Mac instead', emphasis: 'ghost' },
        ],
      };
    case 'dispatch':
    case 'runner':
      return {
        chip: 'Cannot run there',
        chipTone: 'warning',
        heading: refusal.message,
        detail: refusal.detail,
        actions: [{ label: 'Pick another machine', emphasis: 'ghost' }],
      };
    default: {
      const exhaustive: never = refusal.kind;
      return exhaustive;
    }
  }
}

/**
 * How many red FILLS a set of refusal cards would paint on one viewport.
 *
 * DESIGN.md §2 allows exactly one, and three refusal cards side by side is the
 * arrangement the mock draws — so this is computed rather than eyeballed.
 */
export function redFillCount(cards: RefusalCard[]): number {
  return cards.reduce(
    (total, card) => total + card.actions.filter((a) => a.emphasis === 'red').length,
    0,
  );
}
