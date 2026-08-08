import { describe, expect, it } from 'vitest';
import type { AdminDeviceRow, AdminEntitlementRow, AdminProviderRow } from '@dossier/contract';
import {
  DEVICE_STALE_AFTER_MS,
  absoluteTime,
  entitlementTone,
  meterPercent,
  presentDevice,
  providerLabel,
  providerTone,
  relativeTime,
  sourceLabel,
} from './present';

const NOW = 1_786_233_600_000; // 2026-08-09T00:00:00Z

function provider(over: Partial<AdminProviderRow> = {}): AdminProviderRow {
  return {
    provider: 'gemini',
    keyState: 'held-locally',
    limitCents: 5000,
    period: 'calendar-month',
    settledCents: 1200,
    committedCents: 300,
    periodStart: NOW,
    breached: false,
    ...over,
  };
}

describe('meterPercent', () => {
  it('is the real ratio of money spent to money allowed', () => {
    expect(meterPercent(provider())).toBe(30);
  });

  it('clamps at the end of the track rather than painting past it', () => {
    expect(meterPercent(provider({ settledCents: 9000, breached: true }))).toBe(100);
  });

  it('is null with no ceiling, so no bar is drawn at all', () => {
    expect(meterPercent(provider({ limitCents: null }))).toBeNull();
  });

  it('is null for a zero ceiling rather than dividing by it', () => {
    expect(meterPercent(provider({ limitCents: 0 }))).toBeNull();
  });
});

describe('providerTone', () => {
  it('marks a breach as alert — a wash and a label, never a fill', () => {
    // The fill colour is not a parameter of any of this, and the stylesheet has
    // no red `.meterFill`. DESIGN.md §7 calls the red breached bar the single
    // easiest thing to get wrong, so it is made unreachable rather than avoided.
    expect(providerTone(provider({ breached: true }))).toBe('alert');
  });

  it('is neutral when no key is set', () => {
    expect(providerTone(provider({ keyState: 'absent' }))).toBe('neutral');
  });

  it('is never info — that token marks provenance and nothing else', () => {
    const tones = [
      providerTone(provider()),
      providerTone(provider({ breached: true })),
      providerTone(provider({ keyState: 'absent' })),
    ];
    expect(tones).not.toContain('info');
  });
});

describe('providerLabel', () => {
  it('states the position as spent over allowed', () => {
    expect(providerLabel(provider())).toBe('$15.00 / $50.00');
  });

  it('says there is no budget rather than printing a $0.00 ceiling', () => {
    expect(providerLabel(provider({ limitCents: null }))).toBe('no budget set');
  });
});

describe('entitlementTone', () => {
  const row = (status: AdminEntitlementRow['status']): AdminEntitlementRow => ({
    source: 'stripe',
    sourceKey: 'sub_1',
    planId: 'monthly',
    status,
    currentPeriodEnd: NOW,
    graceUntil: null,
    revokedAt: null,
    cancelAtPeriodEnd: false,
    boundTo: null,
  });

  it('treats grace as a warning, not a failure', () => {
    // The till is retrying a card and the user is still entitled. Painting it
    // as a failure has support telling somebody their subscription lapsed when
    // it has not.
    expect(entitlementTone(row('grace'))).toBe('warn');
  });

  it('maps the four statuses without an info case', () => {
    const tones = (['active', 'grace', 'lapsed', 'revoked'] as const).map((status) =>
      entitlementTone(row(status)),
    );
    expect(tones).toEqual(['ok', 'warn', 'neutral', 'alert']);
  });
});

describe('sourceLabel', () => {
  it('names the two tills as a person would', () => {
    expect(sourceLabel('apple')).toBe('App Store');
    expect(sourceLabel('stripe')).toBe('Stripe');
  });
});

describe('presentDevice', () => {
  const device = (over: Partial<AdminDeviceRow> = {}): AdminDeviceRow => ({
    id: 'dev_1',
    name: 'Studio',
    pairedAt: NOW - 1000,
    lastSeenAt: NOW,
    runningCount: 0,
    keyCount: 2,
    ...over,
  });

  it('states a reachable machine', () => {
    expect(presentDevice(device(), NOW)).toEqual({ stale: false, detail: 'reachable' });
  });

  it('states what a busy machine is doing', () => {
    expect(presentDevice(device({ runningCount: 2 }), NOW).detail).toBe('running 2');
  });

  it('dims a quiet machine and says when it was last seen', () => {
    // Dimmed, never hidden (DESIGN.md §7) — and the machine that went quiet is
    // the one an abuse report is usually about.
    const result = presentDevice(device(), NOW + DEVICE_STALE_AFTER_MS + 60_000);
    expect(result.stale).toBe(true);
    expect(result.detail).toMatch(/^last seen /);
  });

  it('never leaves the detail blank', () => {
    expect(presentDevice(device({ lastSeenAt: null }), NOW).detail).toBe('never seen');
  });
});

describe('relativeTime', () => {
  it('rounds to the unit that answers "is this happening now"', () => {
    expect(relativeTime(NOW, NOW)).toBe('just now');
    expect(relativeTime(NOW - 14 * 60_000, NOW)).toBe('14 min ago');
    expect(relativeTime(NOW - 60 * 60_000, NOW)).toBe('1 hour ago');
    expect(relativeTime(NOW - 5 * 60 * 60_000, NOW)).toBe('5 hours ago');
    expect(relativeTime(NOW - 3 * 24 * 60 * 60_000, NOW)).toBe('3 days ago');
  });

  it('does not print a negative interval when two deployables disagree on the clock', () => {
    expect(relativeTime(NOW + 30_000, NOW)).toBe('just now');
  });
});

describe('absoluteTime', () => {
  it('is fixed-width, fixed-zone and locale-free', () => {
    // Two operators in two timezones must read one string for one event, and
    // `toLocaleString` in a server render is a hydration mismatch (CP §3).
    expect(absoluteTime(NOW)).toBe('2026-08-09 00:00 UTC');
  });
});
