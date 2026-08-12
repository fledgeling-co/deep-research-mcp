import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  ACTIVITY_SETTLED_LINGER_SECONDS,
  ACTIVITY_STALL_DEADLINE_SECONDS,
  APNS_COLLAPSE_ID_MAX_BYTES,
  APPLE_REFERENCE_EPOCH_SECONDS,
  MAX_TOKENS_PER_DEVICE,
  PUSH_TOKEN_KINDS,
  activityCostLine,
  activityDismissAtMillis,
  alertPayload,
  apnsCollapseId,
  apnsPriorityFor,
  apnsPushTypeFor,
  apnsTopicFor,
  devicePushTokenSchema,
  fromAppleReferenceSeconds,
  liveActivityContentState,
  liveActivityContentStateSchema,
  liveActivityPayload,
  liveActivityStateForRun,
  mergeDelivery,
  pushTokenSchema,
  registerPushTokenSchema,
  tallyDelivery,
  terminalNoteFor,
  toAppleReferenceSeconds,
  ALERT_EXPIRY_SECONDS,
  NOTICE_CLAIM_LEASE_MS,
  NOTICE_MAX_AGE_MS,
  NOTICE_MAX_ATTEMPTS,
  NOTICE_RETRY_BASE_MS,
  decideNoticeOutcome,
  DELIVERY_HEALTH_WINDOW_MS,
  NOTICE_RETENTION_FLOOR_MS,
  clampNoticeRetentionMs,
  NOTICE_CHANNELS,
  NOTICE_DEATH_REASONS,
  deliveryHealthSchema,
  noticeDeathSeverity,
  tallyDeathSeverity,
  type DeliveryHealth,
  type PushDelivery,
  type PushOutcome,
  type PushTokenKind,
} from './push';
import type { Run, RunState } from './lifecycle';

const fixtures = JSON.parse(
  readFileSync(join(__dirname, 'push.fixtures.json'), 'utf8'),
) as {
  instant: {
    startedAtIso: string;
    startedAtMillis: number;
    startedAtUnixSeconds: number;
    startedAtAppleReferenceSeconds: number;
    nowMillis: number;
    nowUnixSeconds: number;
    elapsedSeconds: number;
    staleAtMillis: number;
    dismissAtMillis: number;
  };
  contentState: Record<string, unknown>;
  updatePayload: Record<string, unknown>;
  endContentState: Record<string, unknown>;
  endPayload: Record<string, unknown>;
  alertPayload: Record<string, unknown>;
  topics: { bundleId: string; kind: PushTokenKind; topic: string }[];
  activity: {
    settledLingerSeconds: number;
    stallDeadlineSeconds: number;
    terminalNotes: Record<string, string>;
  };
};

const HEX_64 = 'a'.repeat(64);

describe('push tokens', () => {
  it('accepts a 64-character lowercase hex device token', () => {
    expect(pushTokenSchema.safeParse(HEX_64).success).toBe(true);
  });

  it.each([
    ['too short', 'abc'],
    ['uppercase', 'A'.repeat(64)],
    ['non-hex', 'z'.repeat(64)],
    ['too long', 'a'.repeat(257)],
  ])('rejects %s', (_label, value) => {
    expect(pushTokenSchema.safeParse(value).success).toBe(false);
  });

  /**
   * The reason the alphabet is constrained rather than only the length: the
   * token is interpolated into `/3/device/${token}`, and anything that can carry
   * a newline into an HTTP/2 request path is a request-splitting surface.
   */
  it('rejects a token carrying path or header separators', () => {
    for (const hostile of [
      `${HEX_64}/../../3/device/other`,
      `${HEX_64}\r\nx-evil: 1`,
      `${HEX_64} `,
      `${HEX_64}?a=b`,
    ]) {
      expect(pushTokenSchema.safeParse(hostile).success).toBe(false);
    }
  });

  it('registration omits the server-set timestamp and rejects extra keys', () => {
    const ok = registerPushTokenSchema.safeParse({
      kind: 'liveActivityUpdate',
      token: HEX_64,
      runId: 'run_1',
      environment: 'sandbox',
    });
    expect(ok.success).toBe(true);

    expect(
      registerPushTokenSchema.safeParse({
        kind: 'alert',
        token: HEX_64,
        runId: null,
        environment: 'sandbox',
        registeredAt: 1,
      }).success,
    ).toBe(false);
  });

  it('stores a run id only where one exists', () => {
    const stored = devicePushTokenSchema.parse({
      kind: 'alert',
      token: HEX_64,
      runId: null,
      environment: 'production',
      registeredAt: 1786270500000,
    });
    expect(stored.runId).toBeNull();
  });

  it('caps what one device may hold', () => {
    expect(MAX_TOKENS_PER_DEVICE).toBeGreaterThan(0);
    expect(MAX_TOKENS_PER_DEVICE).toBeLessThanOrEqual(64);
  });
});

describe('APNs request shape', () => {
  it('routes every kind to a push type', () => {
    expect(apnsPushTypeFor('alert')).toBe('alert');
    expect(apnsPushTypeFor('liveActivityStart')).toBe('liveactivity');
    expect(apnsPushTypeFor('liveActivityUpdate')).toBe('liveactivity');
  });

  it('derives every topic in the fixture', () => {
    for (const row of fixtures.topics) {
      expect(apnsTopicFor(row.bundleId, row.kind)).toBe(row.topic);
    }
  });

  /**
   * The suffix is the whole of it: a Live Activity push sent to the bare bundle
   * id is rejected with `TopicDisallowed`, which reads like an entitlement
   * problem and is not.
   */
  it('appends the live-activity suffix for exactly the two activity kinds', () => {
    const suffixed = PUSH_TOKEN_KINDS.filter((k) =>
      apnsTopicFor('app.x', k).endsWith('.push-type.liveactivity'),
    );
    expect(suffixed).toEqual(['liveActivityStart', 'liveActivityUpdate']);
  });

  it('wakes the phone for a question and an ending, not for progress', () => {
    expect(apnsPriorityFor('alert')).toBe(10);
    expect(apnsPriorityFor('liveActivityUpdate', 'update')).toBe(5);
    expect(apnsPriorityFor('liveActivityUpdate', 'end')).toBe(10);
    expect(apnsPriorityFor('liveActivityStart', 'start')).toBe(10);
  });
});

describe('the two epochs', () => {
  it('counts a content-state date from 2001, not 1970', () => {
    expect(APPLE_REFERENCE_EPOCH_SECONDS).toBe(978_307_200);
    expect(Date.parse('2001-01-01T00:00:00Z') / 1000).toBe(APPLE_REFERENCE_EPOCH_SECONDS);
  });

  it('matches the fixture on both readings of one instant', () => {
    const { startedAtMillis, startedAtAppleReferenceSeconds, startedAtUnixSeconds } =
      fixtures.instant;
    expect(toAppleReferenceSeconds(startedAtMillis)).toBe(startedAtAppleReferenceSeconds);
    expect(startedAtMillis / 1000).toBe(startedAtUnixSeconds);
    // The gap between them IS the bug this guards, stated as a number.
    expect(startedAtUnixSeconds - startedAtAppleReferenceSeconds).toBe(
      APPLE_REFERENCE_EPOCH_SECONDS,
    );
  });

  it('round-trips', () => {
    const ms = 1786270500000;
    expect(fromAppleReferenceSeconds(toAppleReferenceSeconds(ms))).toBe(ms);
  });
});

describe('the Live Activity content state', () => {
  const built = liveActivityContentState({
    runId: 'run_7f3a91c2',
    title: 'Vector DB memory claims',
    machine: 'Studio Mac',
    elapsed: 732,
    startedAtMillis: 1786270500000,
    running: 2,
    done: 3,
    retrying: 1,
    costLine: '~$3–7 estimated · panel of 5',
    terminalNote: null,
    isLive: true,
  });

  it('is exactly the fixture', () => {
    expect(built).toEqual(fixtures.contentState);
  });

  /**
   * Key ORDER is not what ActivityKit cares about, but the key SET is: an extra
   * key is ignored and a missing one throws inside `JSONDecoder`, which surfaces
   * as an Activity that never updates rather than as an error anyone sees.
   */
  it('carries every key the Swift struct declares and no others', () => {
    expect(Object.keys(built).sort()).toEqual(Object.keys(fixtures.contentState).sort());
    expect(liveActivityContentStateSchema.strict().safeParse(built).success).toBe(true);
  });

  it('defaults the two nullable fields rather than omitting them', () => {
    const minimal = liveActivityContentState({
      runId: 'r',
      title: 't',
      machine: 'm',
      elapsed: 0,
      startedAtMillis: 1786270500000,
      running: 0,
      done: 0,
      retrying: 0,
      isLive: true,
    });
    expect(minimal.costLine).toBeNull();
    expect(minimal.terminalNote).toBeNull();
    expect('costLine' in minimal).toBe(true);
  });
});

describe('the Live Activity payload', () => {
  it('builds the fixture update payload', () => {
    const payload = liveActivityPayload({
      state: fixtures.contentState as never,
      event: 'update',
      nowMillis: 1786271232000,
      staleAtMillis: 1786271532000,
    });
    expect(payload).toEqual(fixtures.updatePayload);
  });

  it('builds the fixture end payload, with a dismissal date and an alert', () => {
    const payload = liveActivityPayload({
      state: fixtures.endContentState as never,
      event: 'end',
      nowMillis: 1786271232000,
      dismissAtMillis: 1786272132000,
      alert: {
        title: 'Report ready — Vector DB memory claims',
        body: 'Five vendors publish figures.',
      },
    });
    expect(payload).toEqual(fixtures.endPayload);
  });

  /**
   * `dismissal-date` on an update would be read as an instruction to remove an
   * Activity that is still running.
   */
  it('never sets a dismissal date on anything but an end', () => {
    const payload = liveActivityPayload({
      state: fixtures.contentState as never,
      event: 'update',
      nowMillis: 1786271232000,
      dismissAtMillis: 1786272132000,
    });
    expect((payload.aps as Record<string, unknown>)['dismissal-date']).toBeUndefined();
  });

  it('uses Unix seconds outside and Apple-reference seconds inside', () => {
    const aps = fixtures.updatePayload.aps as Record<string, unknown>;
    expect(aps.timestamp).toBe(fixtures.instant.nowUnixSeconds);
    expect((aps['content-state'] as Record<string, unknown>).startedAt).toBe(
      fixtures.instant.startedAtAppleReferenceSeconds,
    );
  });
});

describe('the alert payload', () => {
  it('builds the fixture alert with custom keys beside aps, never inside it', () => {
    const payload = alertPayload({
      title: 'One question before I spend',
      body: 'What decision does this inform, and for whom? Tap to answer — the run is waiting.',
      data: { runId: 'run_7f3a91c2', kind: 'question' },
    });
    expect(payload).toEqual(fixtures.alertPayload);
    expect((payload.aps as Record<string, unknown>).runId).toBeUndefined();
  });
});

/**
 * The collapse id, and the bound that makes the rule a wire fact.
 *
 * The rule — successive progress on one run collapses, two distinct events never
 * do — was already true in the call sites. What was not true is that the header
 * fitted, and an id APNs rejects collapses nothing at all.
 */
describe('the collapse id', () => {
  const LONG_RUN_ID = 'run_'.padEnd(64, 'f'); // the schema's own ceiling

  it('joins its parts and leaves a short id alone', () => {
    expect(apnsCollapseId('run_7f3a', 'question')).toBe('run_7f3a:question');
    expect(apnsCollapseId('budget', 'gemini', 'warn')).toBe('budget:gemini:warn');
  });

  /**
   * The bug this exists for: a 64-character run id plus `:question` is 73 bytes,
   * and APNs answers a 73-byte collapse id with `400 BadCollapseId` on the one
   * notice a person is blocked on.
   */
  it('shortens an id that would be rejected, to exactly the limit', () => {
    const overLong = `${LONG_RUN_ID}:question`;
    expect(overLong.length).toBeGreaterThan(APNS_COLLAPSE_ID_MAX_BYTES);

    const id = apnsCollapseId(LONG_RUN_ID, 'question');
    expect(byteLength(id)).toBe(APNS_COLLAPSE_ID_MAX_BYTES);
  });

  it('never exceeds the limit, whatever it is given', () => {
    for (const parts of [
      [LONG_RUN_ID, 'question'],
      [LONG_RUN_ID, 'landed'],
      ['budget', 'a-provider-with-a-very-long-name'.repeat(3), 'warn'],
      ['x'.repeat(500)],
      ['🛰️'.repeat(40), 'question'],
    ]) {
      expect(byteLength(apnsCollapseId(...parts))).toBeLessThanOrEqual(
        APNS_COLLAPSE_ID_MAX_BYTES,
      );
    }
  });

  /**
   * Truncation ALONE would map two runs sharing a prefix onto one id, and the
   * user would see one notification for two runs — "never collapse two distinct
   * events into one", broken by the fix rather than by the bug.
   */
  it('keeps two ids distinct when both had to be shortened', () => {
    const shared = 'run_'.padEnd(60, 'a');
    const first = apnsCollapseId(`${shared}0001`, 'question');
    const second = apnsCollapseId(`${shared}0002`, 'question');
    expect(first).not.toBe(second);
    expect(byteLength(first)).toBe(APNS_COLLAPSE_ID_MAX_BYTES);
    expect(byteLength(second)).toBe(APNS_COLLAPSE_ID_MAX_BYTES);
  });

  it('keeps two kinds of the same run distinct after shortening', () => {
    expect(apnsCollapseId(LONG_RUN_ID, 'question')).not.toBe(
      apnsCollapseId(LONG_RUN_ID, 'landed'),
    );
  });

  it('is deterministic, so a retry collapses onto its own earlier attempt', () => {
    expect(apnsCollapseId(LONG_RUN_ID, 'question')).toBe(apnsCollapseId(LONG_RUN_ID, 'question'));
  });

  /**
   * A shortened id is still valid UTF-8.
   *
   * Asserted by round-tripping rather than by scanning for surrogate code units:
   * a well-formed pair contains two of those, so the scan would fail on correct
   * output. A LONE surrogate is what would be wrong, and it survives an encode
   * as U+FFFD — so a value that decodes back to itself had none.
   */
  it('does not split a multi-byte character', () => {
    const id = apnsCollapseId('🛰️'.repeat(40), 'question');
    expect(new TextDecoder().decode(new TextEncoder().encode(id))).toBe(id);
    expect(byteLength(id)).toBeLessThanOrEqual(APNS_COLLAPSE_ID_MAX_BYTES);
  });

  function byteLength(value: string): number {
    return new TextEncoder().encode(value).length;
  }
});

describe('delivery tallies', () => {
  it('an empty attempt is unaddressable, not a failure', () => {
    const tally = tallyDelivery([]);
    expect(tally).toEqual({
      sent: 0,
      dead: 0,
      rejected: 0,
      failed: 0,
      unconfigured: 0,
      unaddressable: true,
    });
  });

  /**
   * The distinction `DOS-keys-budgets` was right to make, kept load-bearing:
   * "there was nobody to send to" must never be absorbed into "we tried and it
   * did not work", because only one of those is a bug in this transport.
   */
  it('a failed attempt is addressable', () => {
    expect(tallyDelivery(['failed']).unaddressable).toBe(false);
    expect(tallyDelivery(['unconfigured']).unaddressable).toBe(false);
    expect(tallyDelivery(['rejected']).unaddressable).toBe(false);
  });

  it('counts each outcome', () => {
    expect(tallyDelivery(['sent', 'sent', 'dead', 'failed', 'rejected'])).toEqual({
      sent: 2,
      dead: 1,
      rejected: 1,
      failed: 1,
      unconfigured: 0,
      unaddressable: false,
    });
  });

  /**
   * `rejected` was carved out of `failed`, and the value of carving it out is
   * that the two do not overlap: a reader can add the buckets up and get back
   * the number of tokens tried. A flag beside `failed` would have left two
   * readings of one number, which is the defect being fixed.
   */
  it('partitions the outcomes, so the buckets sum to what was tried', () => {
    const outcomes: PushOutcome[] = [
      'sent',
      'dead',
      'dead',
      'rejected',
      'failed',
      'failed',
      'unconfigured',
    ];
    const tally = tallyDelivery(outcomes);
    expect(tally.sent + tally.dead + tally.rejected + tally.failed + tally.unconfigured).toBe(
      outcomes.length,
    );
  });

  it('two channels are addressable if either one was', () => {
    const nobody = tallyDelivery([]);
    const somebody = tallyDelivery(['sent']);
    expect(mergeDelivery(nobody, somebody).unaddressable).toBe(false);
    expect(mergeDelivery(nobody, nobody).unaddressable).toBe(true);
    expect(mergeDelivery(somebody, somebody).sent).toBe(2);
    expect(mergeDelivery(tallyDelivery(['rejected']), tallyDelivery(['rejected'])).rejected).toBe(
      2,
    );
  });
});

describe('a run, as a Live Activity', () => {
  const STARTED = fixtures.instant.startedAtMillis;
  const NOW = fixtures.instant.nowMillis;

  function run(overrides: Partial<Run> = {}): Run {
    return {
      id: 'run_7f3a91c2',
      title: 'Vector DB memory claims',
      summary: null,
      question: 'Which vector databases publish memory figures?',
      state: 'running',
      tier: 'max',
      targetId: 'dev-studio',
      targetName: 'Studio Mac',
      originDeviceId: 'dev-phone',
      startedAt: STARTED,
      finishedAt: null,
      lastProgressAt: NOW,
      members: memberStates(['running', 'running', 'done', 'done', 'done']),
      estimate: { lowUsd: 3, highUsd: 7 },
      reason: null,
      reportSlug: null,
      ...overrides,
    };
  }

  function memberStates(states: Run['members'][number]['state'][]): Run['members'] {
    return states.map((state, index) => ({
      id: `m${index}`,
      label: `member ${index}`,
      state,
      failure: null,
      attempt: 0,
      resumeAt: null,
      detail: '',
    }));
  }

  /**
   * The derivation feeds the pinned encoder rather than running beside it: same
   * key set, same epoch for `startedAt`, same counts. The fixture's own
   * `costLine` says "panel of 5" against six member rows — it is a hand-written
   * wire sample, not a derivation — so that one field is asserted separately
   * below rather than by pretending the two agree.
   */
  it('derives the pinned wire shape from a run', () => {
    const state = liveActivityStateForRun(
      run({
        members: memberStates(['running', 'running', 'done', 'done', 'done', 'retrying']),
      }),
      NOW,
    );
    expect(Object.keys(state).sort()).toEqual(Object.keys(fixtures.contentState).sort());
    expect(state.running).toBe(2);
    expect(state.done).toBe(3);
    expect(state.retrying).toBe(1);
    expect(state.startedAt).toBe(fixtures.instant.startedAtAppleReferenceSeconds);
    expect(state.elapsed).toBe(fixtures.instant.elapsedSeconds);
    expect(state.isLive).toBe(true);
    expect(state.terminalNote).toBeNull();
  });

  /**
   * The bug this catches is an Activity that keeps counting up after the run
   * landed — the run is over and the phone renders it getting longer.
   */
  it('stops the clock at the moment a run settled', () => {
    const finishedAt = STARTED + 60_000;
    const state = liveActivityStateForRun(
      run({ state: 'done', finishedAt, members: memberStates(['done', 'done']) }),
      NOW,
    );
    expect(state.elapsed).toBe(60);
    expect(state.isLive).toBe(false);
    expect(state.terminalNote).toBe('Report ready');
  });

  /**
   * `DossierKit` makes the same call: a run blocked on a person will not
   * progress on its own, so it is not something to watch. A spinning Activity
   * for a run waiting on you is the opposite of the prompt.
   */
  it('does not call a run awaiting an answer live', () => {
    expect(liveActivityStateForRun(run({ state: 'awaitingAnswer' }), NOW).isLive).toBe(false);
    expect(liveActivityStateForRun(run({ state: 'paused' }), NOW).isLive).toBe(true);
  });

  it('prints the estimate as a band with its panel, never as a quote', () => {
    expect(activityCostLine({ lowUsd: 3, highUsd: 7 }, 5)).toBe('~$3–7 estimated · panel of 5');
    expect(activityCostLine({ lowUsd: 1, highUsd: 3 }, 0)).toBe('~$1–3 estimated');
    expect(liveActivityStateForRun(run(), NOW).costLine).toBe('~$3–7 estimated · panel of 5');
  });

  it('carries the fixture terminal note for every terminal state and none otherwise', () => {
    for (const [state, note] of Object.entries(fixtures.activity.terminalNotes)) {
      expect(terminalNoteFor(state as RunState)).toBe(note);
    }
    for (const state of ['running', 'retrying', 'awaitingAnswer', 'paused'] as RunState[]) {
      expect(terminalNoteFor(state)).toBeNull();
    }
  });

  it('pins the two deadlines the phone also holds', () => {
    expect(ACTIVITY_SETTLED_LINGER_SECONDS).toBe(fixtures.activity.settledLingerSeconds);
    expect(ACTIVITY_STALL_DEADLINE_SECONDS).toBe(fixtures.activity.stallDeadlineSeconds);
  });

  /**
   * The user pressed stop; they do not need to be told what they just did.
   * Everything else lingers so it can be read afterwards.
   */
  it('dismisses a cancel at once and lets every other ending linger', () => {
    expect(activityDismissAtMillis('cancelled', NOW)).toBe(NOW);
    expect(activityDismissAtMillis('done', NOW)).toBe(
      NOW + fixtures.activity.settledLingerSeconds * 1000,
    );
    expect(activityDismissAtMillis('stalled', NOW)).toBeGreaterThan(NOW);
  });
});

/**
 * The store-and-forward policy (DOS-notice-durability).
 *
 * Every case here is a row of the spec's table, because the table is the
 * feature: "record, then send, then mark" is easy, and the thing that makes it
 * correct rather than a queue that grows forever is knowing which failures can
 * improve with time and which cannot.
 */
describe('the notice outbox policy', () => {
  const CREATED = 1_700_000_000_000;

  function delivery(overrides: Partial<PushDelivery> = {}): PushDelivery {
    return {
      sent: 0,
      dead: 0,
      rejected: 0,
      failed: 0,
      unconfigured: 0,
      unaddressable: false,
      ...overrides,
    };
  }

  function decide(
    d: Partial<PushDelivery>,
    attempts = 1,
    nowMillis = CREATED + 1_000,
  ): ReturnType<typeof decideNoticeOutcome> {
    return decideNoticeOutcome({
      delivery: delivery(d),
      attempts,
      createdAt: CREATED,
      nowMillis,
    });
  }

  // One arrival is a delivery. The fan-out is per token; the notice is addressed
  // to people, and a fleet where one of two phones was unreachable has still
  // been told.
  it('is sent when anything at all arrived, whatever else failed', () => {
    expect(decide({ sent: 1, failed: 3, dead: 2 })).toEqual({ outcome: 'sent' });
  });

  /**
   * The revocation rule, and the reason it is a rule rather than a retry: after
   * `DELETE /v1/devices/me/push-token` nothing about waiting brings the token
   * back, and a device that registers a NEW token is a device that will get new
   * notices rather than an hour of stale ones.
   */
  it('buries a notice nobody can be addressed for, rather than retrying it', () => {
    expect(decide({ unaddressable: true })).toEqual({
      outcome: 'dead',
      reason: 'unaddressable',
    });
  });

  it('buries a notice with no transport rather than retrying against one', () => {
    expect(decide({ unconfigured: 2 })).toEqual({ outcome: 'dead', reason: 'unconfigured' });
  });

  /**
   * A4, and the whole of what `DOS-apns-resilience` adds to this table.
   *
   * Before the `rejected` bucket existed these three cases were indistinguishable
   * from a 503, so each cost five attempts across fifteen minutes to reach a
   * conclusion APNs had already stated on the first one.
   */
  it('buries a notice APNs refused outright, rather than retrying it', () => {
    expect(decide({ rejected: 2 })).toEqual({ outcome: 'dead', reason: 'rejected' });
  });

  /** The brief's own example: a dead token retried with backoff. */
  it('buries a notice whose every token is dead, rather than retrying it', () => {
    expect(decide({ dead: 3 })).toEqual({ outcome: 'dead', reason: 'rejected' });
  });

  it('buries a mix of dead and rejected, since neither improves', () => {
    expect(decide({ dead: 1, rejected: 1 })).toEqual({ outcome: 'dead', reason: 'rejected' });
  });

  /**
   * A5: one transient failure is enough to keep the notice alive. The rule is
   * "nothing can improve", not "something was refused" — a fleet of two phones
   * where one token died and the other hit a 503 has a phone still worth
   * reaching.
   */
  it('still retries when one failure among the rejections was transient', () => {
    expect(decide({ dead: 2, rejected: 1, failed: 1 }).outcome).toBe('retry');
    expect(decide({ rejected: 4, failed: 1 }).outcome).toBe('retry');
  });

  /**
   * The horizon is the alert's own `apns-expiration`. A notice older than that
   * would be discarded by APNs on arrival, so retrying it is retrying something
   * that cannot land — which is exactly the "retried forever" bug wearing a
   * plausible face.
   */
  it('buries a notice older than the hour its own push expires in', () => {
    expect(decide({ failed: 1 }, 1, CREATED + NOTICE_MAX_AGE_MS)).toEqual({
      outcome: 'dead',
      reason: 'expired',
    });
    expect(decide({ failed: 1 }, 1, CREATED + NOTICE_MAX_AGE_MS - 1).outcome).toBe('retry');
  });

  it('buries a notice at the attempt bound, and retries the one before it', () => {
    expect(decide({ failed: 1 }, NOTICE_MAX_ATTEMPTS)).toEqual({
      outcome: 'dead',
      reason: 'attempts',
    });
    expect(decide({ failed: 1 }, NOTICE_MAX_ATTEMPTS - 1).outcome).toBe('retry');
  });

  it('backs off by doubling, and every retry lands inside the age horizon', () => {
    const now = CREATED + 1_000;
    for (const attempts of [1, 2, 3, 4]) {
      const verdict = decide({ failed: 1 }, attempts, now);
      expect(verdict).toEqual({
        outcome: 'retry',
        nextAttemptAt: now + NOTICE_RETRY_BASE_MS * 2 ** (attempts - 1),
      });
      // The two bounds must not disagree about which one ends a notice: a gap
      // that overshot the horizon would turn every 'attempts' death into an
      // 'expired' one and make the attempt bound unreachable.
      expect(verdict.outcome === 'retry' && verdict.nextAttemptAt).toBeLessThan(
        CREATED + NOTICE_MAX_AGE_MS,
      );
    }
  });

  // A claim is one retry interval spent optimistically — see the constant's own
  // comment. A lease shorter than the backoff would let a second sweeper take a
  // notice the first one is still waiting to retry.
  it('leases a claim for exactly one retry interval', () => {
    expect(NOTICE_CLAIM_LEASE_MS).toBe(NOTICE_RETRY_BASE_MS);
    expect(NOTICE_MAX_AGE_MS).toBe(ALERT_EXPIRY_SECONDS * 1000);
  });
});

describe('a dead notice, weighed (DOS-delivery-observability)', () => {
  it('calls only the revoke case expected', () => {
    expect(noticeDeathSeverity('unaddressable')).toBe('expected');
  });

  it('calls every other reason actionable, exhaustively over the tuple', () => {
    const actionable = NOTICE_DEATH_REASONS.filter((r) => r !== 'unaddressable');
    // Exhaustive over the tuple rather than a written-out list: a sixth reason
    // added to the contract lands here as a real case rather than silently
    // dropping out of the sweep, which is the defect `DOS-apns-resilience`
    // found in the store contract's hand-written copy of these same strings.
    expect(actionable.length).toBe(NOTICE_DEATH_REASONS.length - 1);
    for (const reason of actionable) {
      expect(noticeDeathSeverity(reason)).toBe('actionable');
    }
  });

  it('sorts a tally into the two totals', () => {
    const { expected, actionable } = tallyDeathSeverity([
      { channel: 'run', reason: 'unaddressable', count: 12 },
      { channel: 'activity', reason: 'unaddressable', count: 3 },
      { channel: 'budget', reason: 'unconfigured', count: 4 },
      { channel: 'run', reason: 'rejected', count: 1 },
      { channel: 'run', reason: 'attempts', count: 2 },
      { channel: 'run', reason: 'expired', count: 5 },
    ]);
    expect(expected).toBe(15);
    expect(actionable).toBe(12);
  });

  it('totals an empty tally to nothing rather than to a guess', () => {
    expect(tallyDeathSeverity([])).toEqual({ expected: 0, actionable: 0 });
  });

  it('names three channels and no more', () => {
    expect([...NOTICE_CHANNELS]).toEqual(['run', 'budget', 'activity']);
  });

  it('accepts a health view that carries no tenant identifier', () => {
    const view: DeliveryHealth = {
      readAt: 1_700_000_000_000,
      windowMillis: DELIVERY_HEALTH_WINDOW_MS,
      pending: 2,
      overdue: 1,
      sent: 40,
      dead: [{ channel: 'run', reason: 'rejected', count: 1 }],
      recent: [
        {
          channel: 'run',
          kind: 'finished',
          reason: 'rejected',
          attempts: 1,
          deadAt: 1_699_999_000_000,
          lastError: 'BadCollapseId',
        },
      ],
    };
    // `.strict()` is the assertion: the schema has no field a fleet id, a run id
    // or an address could occupy, so a future widening fails here rather than
    // quietly shipping one to the console (spec §6, A12).
    expect(deliveryHealthSchema.strict().safeParse(view).success).toBe(true);
    expect(
      deliveryHealthSchema.strict().safeParse({ ...view, fleetId: 'fleet_1' }).success,
    ).toBe(false);
  });
});

describe('outbox retention floor', () => {
  it('is the operator view’s own window, not a second number beside it', () => {
    // The relationship IS the requirement. Asserted as an identity so that
    // widening the view and forgetting the floor is impossible rather than
    // merely unlikely.
    expect(NOTICE_RETENTION_FLOOR_MS).toBe(DELIVERY_HEALTH_WINDOW_MS);
  });

  it('raises a window shorter than the floor up to it', () => {
    expect(clampNoticeRetentionMs(60 * 60 * 1000)).toBe(NOTICE_RETENTION_FLOOR_MS);
    expect(clampNoticeRetentionMs(NOTICE_RETENTION_FLOOR_MS - 1)).toBe(
      NOTICE_RETENTION_FLOOR_MS,
    );
  });

  it('passes a window longer than the floor through untouched', () => {
    const thirtyDays = 30 * 24 * 60 * 60 * 1000;
    expect(clampNoticeRetentionMs(thirtyDays)).toBe(thirtyDays);
    expect(clampNoticeRetentionMs(NOTICE_RETENTION_FLOOR_MS)).toBe(NOTICE_RETENTION_FLOOR_MS);
  });

  it('treats a nonsense window as the floor rather than as zero', () => {
    // A misconfigured env var must never be able to delete MORE than the
    // default would. Zero, negative and NaN all land on the safe side.
    expect(clampNoticeRetentionMs(0)).toBe(NOTICE_RETENTION_FLOOR_MS);
    expect(clampNoticeRetentionMs(-1)).toBe(NOTICE_RETENTION_FLOOR_MS);
    expect(clampNoticeRetentionMs(Number.NaN)).toBe(NOTICE_RETENTION_FLOOR_MS);
    expect(clampNoticeRetentionMs(Number.POSITIVE_INFINITY)).toBe(NOTICE_RETENTION_FLOOR_MS);
  });
});
