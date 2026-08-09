import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  APPLE_REFERENCE_EPOCH_SECONDS,
  MAX_TOKENS_PER_DEVICE,
  PUSH_TOKEN_KINDS,
  alertPayload,
  apnsPriorityFor,
  apnsPushTypeFor,
  apnsTopicFor,
  devicePushTokenSchema,
  fromAppleReferenceSeconds,
  liveActivityContentState,
  liveActivityContentStateSchema,
  liveActivityPayload,
  mergeDelivery,
  pushTokenSchema,
  registerPushTokenSchema,
  tallyDelivery,
  toAppleReferenceSeconds,
  type PushTokenKind,
} from './push';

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

describe('delivery tallies', () => {
  it('an empty attempt is unaddressable, not a failure', () => {
    const tally = tallyDelivery([]);
    expect(tally).toEqual({ sent: 0, dead: 0, failed: 0, unconfigured: 0, unaddressable: true });
  });

  /**
   * The distinction `DOS-keys-budgets` was right to make, kept load-bearing:
   * "there was nobody to send to" must never be absorbed into "we tried and it
   * did not work", because only one of those is a bug in this transport.
   */
  it('a failed attempt is addressable', () => {
    expect(tallyDelivery(['failed']).unaddressable).toBe(false);
    expect(tallyDelivery(['unconfigured']).unaddressable).toBe(false);
  });

  it('counts each outcome', () => {
    expect(tallyDelivery(['sent', 'sent', 'dead', 'failed'])).toEqual({
      sent: 2,
      dead: 1,
      failed: 1,
      unconfigured: 0,
      unaddressable: false,
    });
  });

  it('two channels are addressable if either one was', () => {
    const nobody = tallyDelivery([]);
    const somebody = tallyDelivery(['sent']);
    expect(mergeDelivery(nobody, somebody).unaddressable).toBe(false);
    expect(mergeDelivery(nobody, nobody).unaddressable).toBe(true);
    expect(mergeDelivery(somebody, somebody).sent).toBe(2);
  });
});
