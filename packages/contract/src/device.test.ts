import { describe, expect, it } from 'vitest';
import {
  type Device,
  type Fleet,
  capabilitiesFor,
  deviceDotState,
  formatAgo,
  formatCostBand,
  formatDeviceDetail,
  formatFleetSummary,
  formatPairedDate,
  deviceSchema,
  isDeviceId,
  reportOwnerSchema,
} from './device';

const T0 = 1_754_640_000_000;

const mac = (over: Partial<Device> = {}): Device => ({
  id: 'd1',
  kind: 'mac',
  name: 'Studio Mac',
  lastSeenAt: T0 - 4_000,
  pairedAt: Date.UTC(2026, 7, 2),
  keyCount: 4,
  signedInRunners: 4,
  runningCount: 2,
  isSelf: false,
  ...over,
});

describe('capabilities — a phone is not a lesser Mac', () => {
  it('lets only a Mac accept work and hold keys', () => {
    expect(capabilitiesFor('mac')).toEqual({ acceptsWork: true, holdsKeys: true });
    for (const kind of ['ios', 'ipados', 'web'] as const) {
      expect(capabilitiesFor(kind)).toEqual({ acceptsWork: false, holdsKeys: false });
    }
  });
});

describe('formatDeviceDetail reproduces the mocks verbatim', () => {
  it('web /devices — a running Mac', () => {
    // `4 keys · 4 CLIs signed in · 2 running · answered 4s ago`
    expect(formatDeviceDetail(mac(), T0, 'full')).toBe(
      '4 keys · 4 CLIs signed in · 2 running · answered 4s ago',
    );
  });

  it('web /devices — an idle Mac', () => {
    // `4 keys · 3 CLIs signed in · idle · answered 3s ago`
    const d = mac({ signedInRunners: 3, runningCount: 0, lastSeenAt: T0 - 3_000 });
    expect(formatDeviceDetail(d, T0, 'full')).toBe('4 keys · 3 CLIs signed in · idle · answered 3s ago');
  });

  it('macOS window — no heartbeat evidence in the window chrome', () => {
    // `4 keys · 4 CLIs signed in · 2 running`
    expect(formatDeviceDetail(mac(), T0, 'window')).toBe('4 keys · 4 CLIs signed in · 2 running');
  });

  it('iPhone — the compact row drops the CLI count', () => {
    // `4 keys · 2 running`
    expect(formatDeviceDetail(mac(), T0, 'compact')).toBe('4 keys · 2 running');
  });

  it('an unreachable machine states unreachable and when it was last seen', () => {
    // `unreachable · last seen 3 days ago`
    const cold = mac({ lastSeenAt: T0 - 3 * 24 * 60 * 60 * 1000 });
    expect(formatDeviceDetail(cold, T0, 'full')).toBe('unreachable · last seen 3 days ago');
    // On the phone the dimming and the `Asleep` chip carry the word already.
    expect(formatDeviceDetail(cold, T0, 'compact')).toBe('last seen 3 days ago');
  });

  it('a phone says what it can do, not what it lacks', () => {
    // `paired 2 Aug · dispatches only · no keys held`
    const phone = mac({ kind: 'ios', name: 'iPhone (Luke)', keyCount: 0, signedInRunners: 0, runningCount: 0 });
    expect(formatDeviceDetail(phone, T0, 'full')).toBe('paired 2 Aug · dispatches only · no keys held');
    expect(formatDeviceDetail(phone, T0, 'window')).toBe('paired 2 Aug · dispatches only');
  });

  it('singularises one key', () => {
    expect(formatDeviceDetail(mac({ keyCount: 1 }), T0, 'compact')).toBe('1 key · 2 running');
  });
});

describe('the dot', () => {
  it('pulses only while something is running, and goes off when unreachable', () => {
    expect(deviceDotState(mac(), T0)).toBe('live');
    expect(deviceDotState(mac({ runningCount: 0 }), T0)).toBe('ok');
    expect(deviceDotState(mac({ lastSeenAt: T0 - 600_000 }), T0)).toBe('off');
  });
});

describe('formatAgo', () => {
  it('uses the mocks\' own phrasing at each scale', () => {
    expect(formatAgo(3_000)).toBe('3s ago');
    expect(formatAgo(12_000)).toBe('12s ago');
    expect(formatAgo(4 * 60_000)).toBe('4m ago');
    expect(formatAgo(2 * 3_600_000)).toBe('2h ago');
    expect(formatAgo(3 * 24 * 3_600_000)).toBe('3 days ago');
    expect(formatAgo(25 * 3_600_000)).toBe('1 day ago');
  });
});

describe('formatPairedDate', () => {
  it('is locale-independent so server and client agree', () => {
    expect(formatPairedDate(Date.UTC(2026, 7, 2))).toBe('2 Aug');
  });
});

describe('formatCostBand — a band, never a quote', () => {
  it('renders the mocks\' ~$1–3 with an en dash', () => {
    expect(formatCostBand({ lowUsd: 1, highUsd: 3 })).toBe('~$1–3');
  });
});

describe('formatFleetSummary', () => {
  it('counts only machines that can actually take work right now', () => {
    // The web mock's header: `4 paired · 2 can take work`.
    const fleet: Fleet = {
      fleetId: 'f1',
      now: T0,
      cloud: { available: true, unavailableReason: null, costBand: { lowUsd: 1, highUsd: 3 } },
      devices: [
        mac({ id: 'a', name: 'Studio Mac' }),
        mac({ id: 'b', name: 'Loft MacBook Pro', lastSeenAt: T0 - 3_000 }),
        mac({ id: 'c', name: 'Mac mini (office)', lastSeenAt: T0 - 3 * 24 * 3_600_000 }),
        mac({ id: 'd', name: 'iPhone (Luke)', kind: 'ios' }),
      ],
    };
    expect(formatFleetSummary(fleet)).toBe('4 paired · 2 can take work');
  });
});

describe('device id recognition (the guard apps/web embeds in a regex)', () => {
  it('accepts the shape apps/api mints: dev_ plus 16 base64url chars', () => {
    expect(isDeviceId('dev_AAAAAAAAAAAAAAAA')).toBe(true);
    expect(isDeviceId('dev_a-B_c9XyZ01234_5')).toBe(true);
  });

  it('rejects anything that is not exactly that shape', () => {
    for (const bad of [
      '',
      'dev_',
      'dev_short',
      'dev_AAAAAAAAAAAAAAAAA', // 17 chars
      'AAAAAAAAAAAAAAAAAAAAAA', // the pre-arbitration DOS-reports id
      'dev_AAAAAAAAAAAA.AAA', // a dot is not base64url
      'xdev_AAAAAAAAAAAAAAAA',
      'dev_AAAAAAAAAAAAAAAA\nx', // a trailing newline must not slip past $
      '.*',
    ]) {
      expect(isDeviceId(bad)).toBe(false);
    }
  });
});

describe('reportOwnerSchema (the arbitrated device/report seam)', () => {
  it('accepts a device id and its fleet', () => {
    const parsed = reportOwnerSchema.parse({ id: 'dev_AAAAAAAAAAAAAAAA', fleetId: 'f1' });
    expect(parsed).toEqual({ id: 'dev_AAAAAAAAAAAAAAAA', fleetId: 'f1' });
  });

  it('inherits its id constraint from deviceSchema rather than restating it', () => {
    // `.pick()` is what makes this true; a hand-written z.string() here would
    // silently stop tracking the device id and that is the drift the
    // arbitration moved this type into the contract to prevent.
    expect(reportOwnerSchema.shape.id).toBe(deviceSchema.shape.id);
  });

  it('requires both halves of the key', () => {
    expect(reportOwnerSchema.safeParse({ id: 'dev_AAAAAAAAAAAAAAAA' }).success).toBe(false);
    expect(reportOwnerSchema.safeParse({ fleetId: 'f1' }).success).toBe(false);
  });
});
