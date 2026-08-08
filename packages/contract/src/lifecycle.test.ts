import { describe, expect, it } from 'vitest';
import fixtures from './lifecycle.fixtures.json';
import {
  BACKOFF_BASE_MS,
  BACKOFF_CAP_MS,
  DEFAULT_PARK_MS,
  MAX_PARK_MS,
  MAX_TRANSIENT_ATTEMPTS,
  MEMBER_STATES,
  RUN_STATES,
  STALL_WINDOW_MS,
  answerQuestionRequestSchema,
  backoffCeilingMs,
  backoffDelayMs,
  classifyFailure,
  decideRecovery,
  decideRunState,
  formatAlsoSentTo,
  formatElapsed,
  formatQuestionPosition,
  formatTier,
  isLiveRunState,
  isTerminalMemberState,
  noticeFor,
  progressOf,
  routeQuestion,
  runSchema,
  startRunRequestSchema,
  startRunResponseSchema,
  type FailureClass,
  type MemberState,
  type RunMemberView,
} from './lifecycle';

/** The fixture's jitter: a deterministic fraction of the ceiling, in both languages. */
function jitterOf(fraction: number) {
  return (ceiling: number) => ceiling * fraction;
}

function member(over: Partial<RunMemberView> & Pick<RunMemberView, 'id'>): RunMemberView {
  return { label: over.id, state: 'running', failure: null, ...over };
}

describe('the constants the mocks state', () => {
  it('matches the shared fixture table', () => {
    expect(MAX_TRANSIENT_ATTEMPTS).toBe(fixtures.constants.maxTransientAttempts);
    expect(STALL_WINDOW_MS).toBe(fixtures.constants.stallWindowMs);
    expect(BACKOFF_BASE_MS).toBe(fixtures.constants.backoffBaseMs);
    expect(BACKOFF_CAP_MS).toBe(fixtures.constants.backoffCapMs);
    expect(DEFAULT_PARK_MS).toBe(fixtures.constants.defaultParkMs);
    expect(MAX_PARK_MS).toBe(fixtures.constants.maxParkMs);
  });

  it('is 30 attempts, which is what all three mocks print', () => {
    // `grok-cli retrying — rate limited, attempt 2 of 30`
    expect(MAX_TRANSIENT_ATTEMPTS).toBe(30);
  });

  it('is a fifteen-minute stall window, which is what the failed frame prints', () => {
    // `no forward progress for 15m — marked stalled`
    expect(STALL_WINDOW_MS / 60_000).toBe(15);
  });
});

describe('classifyFailure', () => {
  it.each(fixtures.classification)('$name', (row) => {
    const actual = classifyFailure({
      stderr: row.stderr,
      signal: row.signal,
      httpStatus: row.httpStatus,
    });
    expect(actual).toBe(row.expected as FailureClass);
  });

  it('defaults to transient for anything it has never seen', () => {
    // The whole argument of the module. lifeline: of 1,816 dead agents every
    // cause but one was temporary, so "unknown" resolving to "fatal" is wrong
    // 1,815 times out of 1,816.
    const strange = ['', 'zxcvbnm', 'panic: runtime error', 'Error 0x8007000E', '???'];
    for (const stderr of strange) {
      expect(classifyFailure({ stderr })).toBe('transient');
    }
  });

  it('never returns permanent without positive evidence', () => {
    // A property, not a case list: nothing that lacks a permanent marker may be
    // classified permanent, because that is the classification that kills a run.
    const noMarkers = ['timed out', 'ECONNREFUSED', 'exit status 1', 'broken pipe'];
    for (const stderr of noMarkers) {
      expect(classifyFailure({ stderr })).not.toBe('permanent');
    }
  });
});

describe('backoff', () => {
  it.each(fixtures.backoff)('attempt $attempt has ceiling $ceilingMs', (row) => {
    expect(backoffCeilingMs(row.attempt)).toBe(row.ceilingMs);
  });

  it('never exceeds the cap however corrupt the attempt counter', () => {
    for (const attempt of [0, -5, 1_000, Number.MAX_SAFE_INTEGER]) {
      const ceiling = backoffCeilingMs(attempt);
      expect(Number.isFinite(ceiling)).toBe(true);
      expect(ceiling).toBeLessThanOrEqual(BACKOFF_CAP_MS);
      expect(ceiling).toBeGreaterThanOrEqual(0);
    }
  });

  it('draws inside the ceiling, and survives a jitter source that misbehaves', () => {
    // A jitter that returns NaN or a number outside the range must not become a
    // NaN delay, because a NaN setTimeout fires immediately and turns a backoff
    // into a hot loop against a provider that just rate-limited us.
    expect(backoffDelayMs(3, () => Number.NaN)).toBe(backoffCeilingMs(3));
    expect(backoffDelayMs(3, () => -100)).toBe(0);
    expect(backoffDelayMs(3, (c) => c * 10)).toBe(backoffCeilingMs(3));
  });
});

describe('decideRecovery', () => {
  it.each(fixtures.recovery)('$name', (row) => {
    const action = decideRecovery({
      failure: row.failure as FailureClass,
      phase: row.phase as 'dispatching' | 'awaiting',
      spendCommitted: row.spendCommitted,
      transientAttemptsUsed: row.transientAttemptsUsed,
      retryAfterMs: row.retryAfterMs,
      now: row.now,
      jitter: jitterOf(row.jitterFraction),
    });

    expect(action.action).toBe(row.expectedAction);
    if (action.action === 'retry') {
      expect(action.attempt).toBe(row.expectedAttempt);
      expect(action.delayMs).toBe(row.expectedDelayMs);
    }
    if (action.action === 'park') {
      expect(action.resumeAt).toBe(row.expectedResumeAt);
    }
    if (action.action === 'fail') {
      expect(action.reason.length).toBeGreaterThan(0);
    }
  });

  it('THE MONEY RULE: no combination re-dispatches a job whose spend is committed', () => {
    // Exhaustive over every cause class rather than one case, because the branch
    // that would buy a second report must not exist for ANY of them. A future
    // class added without thinking about money fails here.
    const classes: FailureClass[] = ['transient', 'capacity', 'offline', 'permanent'];
    for (const failure of classes) {
      for (const attempts of [0, 1, 29]) {
        const action = decideRecovery({
          failure,
          phase: 'dispatching',
          spendCommitted: true,
          transientAttemptsUsed: attempts,
          now: 0,
          jitter: jitterOf(1),
        });
        expect(action.action).not.toBe('retry');
      }
    }
  });

  it('re-polling a paid job stays available, because abandoning a paid report is the other expensive mistake', () => {
    const action = decideRecovery({
      failure: 'transient',
      phase: 'awaiting',
      spendCommitted: true,
      transientAttemptsUsed: 4,
      now: 0,
      jitter: jitterOf(1),
    });
    expect(action.action).toBe('retry');
  });

  it('neither offline nor capacity consumes the attempt budget', () => {
    // A run that would have finished must not die at attempt 30 because a
    // provider was busy — the exact shape lifeline measured.
    for (const failure of ['offline', 'capacity'] as const) {
      const action = decideRecovery({
        failure,
        phase: 'dispatching',
        spendCommitted: false,
        transientAttemptsUsed: MAX_TRANSIENT_ATTEMPTS + 100,
        now: 0,
        jitter: jitterOf(1),
      });
      expect(action.action).not.toBe('fail');
    }
  });

  it('a park always names a resume time in the future', () => {
    for (const retryAfterMs of [null, 0, -1, 1, 45_000, 10 * MAX_PARK_MS]) {
      const action = decideRecovery({
        failure: 'capacity',
        phase: 'dispatching',
        spendCommitted: false,
        transientAttemptsUsed: 0,
        retryAfterMs,
        now: 5_000,
        jitter: jitterOf(1),
      });
      expect(action.action).toBe('park');
      if (action.action === 'park') {
        expect(action.resumeAt).toBeGreaterThan(5_000);
        expect(action.resumeAt).toBeLessThanOrEqual(5_000 + MAX_PARK_MS);
      }
    }
  });
});

describe('decideRunState', () => {
  it.each(fixtures.runState)('$name', (row) => {
    const decision = decideRunState({
      members: row.members.map((m) =>
        member({
          id: m.id,
          label: m.label,
          state: m.state as MemberState,
          failure: (m as { failure?: string }).failure as FailureClass | undefined,
        }),
      ),
      cancelledAt: row.cancelledAt,
      awaitingAnswer: row.awaitingAnswer,
      offline: row.offline,
      lastProgressAt: row.lastProgressAt,
      now: row.now,
    });

    expect(decision.state).toBe(row.expectedState);
    expect(decision.unsettled).toEqual(row.expectedUnsettled);
    expect(decision.failed).toEqual(row.expectedFailed);
  });

  it('THE INVARIANT: never returns done with an unsettled member', () => {
    // Exhaustive over every member-state combination up to three members, and
    // over the circumstance flags. This is the type-level form of the defect the
    // brief names — "a run reporting completed having lost work" — so it is
    // proved by enumeration rather than by a handful of examples.
    const states = MEMBER_STATES;
    let checked = 0;

    for (const a of states) {
      for (const b of states) {
        for (const c of states) {
          for (const offline of [false, true]) {
            for (const awaitingAnswer of [false, true]) {
              const decision = decideRunState({
                members: [
                  member({ id: 'a', state: a }),
                  member({ id: 'b', state: b }),
                  member({ id: 'c', state: c }),
                ],
                cancelledAt: null,
                awaitingAnswer,
                offline,
                lastProgressAt: 0,
                now: STALL_WINDOW_MS * 4,
              });
              checked += 1;
              if (decision.state === 'done') {
                expect(decision.unsettled).toEqual([]);
              }
              // And the converse: an unsettled member must never be dropped from
              // the report, whatever state the run settled into.
              const expectedUnsettled = [a, b, c]
                .map((s, i) => ({ s, id: ['a', 'b', 'c'][i] as string }))
                .filter((x) => !isTerminalMemberState(x.s))
                .map((x) => x.id);
              expect(decision.unsettled).toEqual(expectedUnsettled);
            }
          }
        }
      }
    }

    expect(checked).toBe(states.length ** 3 * 4);
  });

  it('a lost member settles stalled, which is actionable, rather than done, which is not', () => {
    const decision = decideRunState({
      members: [member({ id: 'lost', state: 'running' }), member({ id: 'ok', state: 'done' })],
      cancelledAt: null,
      awaitingAnswer: false,
      offline: false,
      lastProgressAt: 0,
      now: STALL_WINDOW_MS + 1,
    });
    expect(decision.state).toBe('stalled');
    expect(decision.unsettled).toEqual(['lost']);
    expect(decision.reason).toContain('never reported');
  });

  it('states a reason whenever it did not simply finish', () => {
    const cases = [
      { offline: true, awaitingAnswer: false, cancelledAt: null },
      { offline: false, awaitingAnswer: true, cancelledAt: null },
      { offline: false, awaitingAnswer: false, cancelledAt: 1 },
    ];
    for (const c of cases) {
      const decision = decideRunState({
        members: [member({ id: 'm', state: 'running' })],
        lastProgressAt: 0,
        now: 1_000,
        ...c,
      });
      expect(decision.reason).not.toBeNull();
      expect(decision.reason?.length ?? 0).toBeGreaterThan(0);
    }
  });

  it('every run state is reachable, so none is decorative', () => {
    const reached = new Set<string>();
    const scenarios: Parameters<typeof decideRunState>[0][] = [
      {
        members: [member({ id: 'm', state: 'done' })],
        cancelledAt: null,
        awaitingAnswer: false,
        offline: false,
        lastProgressAt: 0,
        now: 1,
      },
      {
        members: [member({ id: 'm', state: 'failed', failure: 'permanent' })],
        cancelledAt: null,
        awaitingAnswer: false,
        offline: false,
        lastProgressAt: 0,
        now: 1,
      },
      {
        members: [member({ id: 'm', state: 'running' })],
        cancelledAt: null,
        awaitingAnswer: false,
        offline: false,
        lastProgressAt: 0,
        now: 1,
      },
      {
        members: [member({ id: 'm', state: 'retrying' })],
        cancelledAt: null,
        awaitingAnswer: false,
        offline: false,
        lastProgressAt: 0,
        now: 1,
      },
      {
        members: [member({ id: 'm', state: 'running' })],
        cancelledAt: null,
        awaitingAnswer: false,
        offline: false,
        lastProgressAt: 0,
        now: STALL_WINDOW_MS + 2,
      },
      {
        members: [member({ id: 'm', state: 'running' })],
        cancelledAt: null,
        awaitingAnswer: false,
        offline: true,
        lastProgressAt: 0,
        now: 1,
      },
      {
        members: [member({ id: 'm', state: 'pending' })],
        cancelledAt: null,
        awaitingAnswer: true,
        offline: false,
        lastProgressAt: 0,
        now: 1,
      },
      {
        members: [member({ id: 'm', state: 'running' })],
        cancelledAt: 1,
        awaitingAnswer: false,
        offline: false,
        lastProgressAt: 0,
        now: 1,
      },
    ];
    for (const s of scenarios) reached.add(decideRunState(s).state);
    expect([...reached].sort()).toEqual([...RUN_STATES].sort());
  });
});

describe('progress', () => {
  it.each(fixtures.progress)('$name', (row) => {
    const progress = progressOf({
      members: row.members.map((m) => member({ id: m.id, label: m.label, state: m.state as MemberState })),
      startedAt: row.startedAt,
      now: row.now,
    });
    expect(progress.elapsedMs).toBe(row.expectedElapsedMs);
    expect(progress.running).toBe(row.expectedRunning);
    expect(progress.done).toBe(row.expectedDone);
    expect(progress.retrying).toBe(row.expectedRetrying);
  });

  it('carries no percentage, and cannot be made to produce one', () => {
    // DESIGN.md §5, made structural. The same technique as MeterStyle having no
    // red case: a shape that cannot express the violation costs less than a
    // review that has to keep catching it.
    const progress = progressOf({
      members: [member({ id: 'm', state: 'running' })],
      startedAt: 0,
      now: 1_000,
    });
    const keys = Object.keys(progress);
    expect(keys).toEqual(['elapsedMs', 'running', 'done', 'retrying']);
    for (const key of keys) {
      expect(key.toLowerCase()).not.toContain('percent');
      expect(key.toLowerCase()).not.toContain('fraction');
      expect(key.toLowerCase()).not.toContain('progress');
    }
  });

  it('never reports negative elapsed when a clock skews backwards', () => {
    const progress = progressOf({ members: [], startedAt: 10_000, now: 0 });
    expect(progress.elapsedMs).toBe(0);
  });
});

describe('formatElapsed', () => {
  it.each(fixtures.elapsed)('renders $millis in both forms', (row) => {
    expect(formatElapsed(row.millis, 'clock')).toBe(row.clock);
    expect(formatElapsed(row.millis, 'words')).toBe(row.words);
  });

  it('defaults to the clock form the run card uses', () => {
    expect(formatElapsed(724_000)).toBe('12:04');
  });

  it('floors at zero rather than printing a negative clock', () => {
    expect(formatElapsed(-5_000)).toBe('0:00');
  });
});

describe('question routing', () => {
  it.each(fixtures.routing)('$name', (row) => {
    const deliveries = routeQuestion({
      originDeviceId: row.originDeviceId,
      devices: row.devices,
    });
    expect(deliveries.map((d) => d.deviceId)).toEqual(row.expectedIds);
    expect(formatAlsoSentTo(deliveries)).toBe(row.expectedAlsoSentTo);
  });

  it('marks exactly one origin', () => {
    const deliveries = routeQuestion({
      originDeviceId: 'd1',
      devices: [
        { id: 'd1', name: 'Studio Mac', reachable: true },
        { id: 'd2', name: 'iPhone', reachable: true },
      ],
    });
    expect(deliveries.filter((d) => d.isOrigin)).toHaveLength(1);
    expect(deliveries[0]?.isOrigin).toBe(true);
  });

  it('returns the other devices when the origin has left the fleet', () => {
    const deliveries = routeQuestion({
      originDeviceId: 'gone',
      devices: [{ id: 'd2', name: 'iPhone', reachable: true }],
    });
    expect(deliveries.map((d) => d.deviceId)).toEqual(['d2']);
    expect(deliveries.some((d) => d.isOrigin)).toBe(false);
  });

  it('formats the position the way both mocks write it', () => {
    expect(formatQuestionPosition({ ordinal: 2, total: 4 })).toBe('Question 2 of 4');
  });
});

describe('wire shapes', () => {
  it('rejects a blank question rather than starting an empty run', () => {
    expect(startRunRequestSchema.safeParse({ question: '   ', targetId: 'cloud' }).success).toBe(false);
  });

  it('bounds every user-controlled string (CP §1)', () => {
    const tooLong = 'x'.repeat(20_001);
    expect(startRunRequestSchema.safeParse({ question: tooLong, targetId: 'cloud' }).success).toBe(false);
    expect(
      answerQuestionRequestSchema.safeParse({ questionId: 'q', answer: 'y'.repeat(4_001) }).success,
    ).toBe(false);
  });

  it('defaults to the fast tier and to running the interview', () => {
    const parsed = startRunRequestSchema.parse({ question: 'why', targetId: 'cloud' });
    expect(parsed.tier).toBe('fast');
    expect(parsed.skipInterview).toBe(false);
  });

  it('is strict, so a typo is rejected rather than silently ignored', () => {
    expect(
      startRunRequestSchema.safeParse({ question: 'why', targetId: 'cloud', teir: 'max' }).success,
    ).toBe(false);
  });

  it('renders the composer options the web mock writes', () => {
    expect(formatTier('fast')).toBe('fast — 4–20 min');
    expect(formatTier('max')).toBe('max — 10–60 min');
  });

  it('a refusal is always uncharged, by type', () => {
    const parsed = startRunResponseSchema.safeParse({
      ok: false,
      refusal: {
        kind: 'budget',
        message: 'This run would exceed the OpenAI budget',
        detail: 'Estimated $3–7; $0.00 of $25.00 remains this period. Nothing has been charged.',
        charged: false,
      },
    });
    expect(parsed.success).toBe(true);
    // There is no `charged: true` refusal, because a refusal happens before spend.
    expect(
      startRunResponseSchema.safeParse({
        ok: false,
        refusal: { kind: 'budget', message: 'm', detail: 'd', charged: true },
      }).success,
    ).toBe(false);
  });

  it('a run carries a title from the moment it exists, because the ledger row needs one', () => {
    const parsed = runSchema.safeParse({
      id: 'r1',
      title: 'Vector DB memory claims, vendor by vendor',
      summary: null,
      question: 'q',
      state: 'running',
      tier: 'fast',
      targetId: 'd1',
      targetName: 'Studio Mac',
      originDeviceId: 'd1',
      startedAt: 0,
      finishedAt: null,
      lastProgressAt: 0,
      members: [],
      estimate: { lowUsd: 3, highUsd: 7 },
      reason: null,
      reportSlug: null,
    });
    expect(parsed.success).toBe(true);
    // A title is not optional: APPS-00 requires a human label from the moment a
    // run costs anything, because the transaction list is labelled with it.
    expect(runSchema.shape.title.isOptional()).toBe(false);
  });
});

describe('notices', () => {
  it('uses the iOS mock’s own copy', () => {
    expect(noticeFor({ kind: 'question', runTitle: 'x', questionPrompt: 'What decision does this inform, and for whom?' })).toEqual({
      kind: 'question',
      title: 'One question before I spend',
      body: 'What decision does this inform, and for whom? Tap to answer — the run is waiting.',
    });
    expect(
      noticeFor({ kind: 'landed', runTitle: 'Vector DB memory claims', summary: 'Five vendors publish figures.' }),
    ).toEqual({
      kind: 'landed',
      title: 'Report ready — Vector DB memory claims',
      body: 'Five vendors publish figures.',
    });
  });

  it('never leaves a body blank, whatever it was handed', () => {
    for (const kind of ['question', 'landed', 'failed', 'stalled'] as const) {
      const notice = noticeFor({ kind, runTitle: 'A run' });
      expect(notice.title.length).toBeGreaterThan(0);
      expect(notice.body.length).toBeGreaterThan(0);
    }
  });
});

describe('state predicates', () => {
  it('agrees with the ledger about what is live', () => {
    expect(RUN_STATES.filter(isLiveRunState).sort()).toEqual(['paused', 'retrying', 'running']);
  });

  it('treats only done and failed as terminal for a member', () => {
    expect(MEMBER_STATES.filter(isTerminalMemberState).sort()).toEqual(['done', 'failed']);
  });

  it('does not call awaitingAnswer live — it is blocked on a person, not on work', () => {
    expect(isLiveRunState('awaitingAnswer')).toBe(false);
  });
});
