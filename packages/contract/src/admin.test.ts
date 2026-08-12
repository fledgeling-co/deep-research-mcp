import { describe, expect, it } from 'vitest';
import {
  ADMIN_AUDIT_ACTIONS,
  DEVICE_STALE_AFTER_MS,
  SUSPENSION_NOTE,
  adminAuditEntrySchema,
  adminProviderRowSchema,
  adminSubjectViewSchema,
  applySuspension,
  fleetDetachOutcomeSchema,
  isDeviceStale,
  redactProviderRow,
  subjectKey,
  suspensionRecordSchema,
  type AdminDeviceRow,
} from './admin';
import { CLOUD_UNAVAILABLE_NOTE } from './entitlement';

describe('applySuspension', () => {
  it('withholds an available cloud and states why', () => {
    const result = applySuspension({ available: true, unavailableReason: null }, true);
    expect(result).toEqual({ available: false, unavailableReason: SUSPENSION_NOTE });
  });

  it('never leaves the refusal blank', () => {
    const result = applySuspension({ available: true, unavailableReason: null }, true);
    expect(result.unavailableReason).not.toBeNull();
    expect(result.unavailableReason?.length ?? 0).toBeGreaterThan(0);
  });

  it('leaves an unsuspended answer exactly as it found it', () => {
    const available = { available: true, unavailableReason: null };
    expect(applySuspension(available, false)).toBe(available);
  });

  it('does not overwrite the reason of a cloud that was already unavailable', () => {
    // A user who never subscribed and is also suspended must read the sentence
    // that is true for everyone in their position. Telling somebody who never
    // subscribed that they have been suspended is a support ticket we created.
    const unsubscribed = { available: false, unavailableReason: CLOUD_UNAVAILABLE_NOTE };
    expect(applySuspension(unsubscribed, true).unavailableReason).toBe(CLOUD_UNAVAILABLE_NOTE);
  });

  it('does not mention the internal reason', () => {
    // The admin's reason is internal, often half-written, occasionally about a
    // third party. Nothing in the note is derived from it — there is no
    // parameter it could arrive through.
    expect(SUSPENSION_NOTE).not.toMatch(/reason/i);
  });
});

describe('redactProviderRow', () => {
  const source = {
    provider: 'gemini' as const,
    keyState: 'held-locally' as const,
    limitCents: 5000,
    period: 'calendar-month' as const,
    settledCents: 1200,
    committedCents: 300,
    periodStart: 1_754_000_000_000,
  };

  it('drops a masked key that arrives on the source document', () => {
    // The shape a BudgetDoc really has. `maskedKey` is assignable to the
    // structural parameter and has nowhere to land in the result.
    const withKey = { ...source, maskedKey: 'sk-••••••••••••••••3f9a', updatedAt: 1, fleetId: 'f1' };
    const row = redactProviderRow(withKey);
    expect(Object.keys(row)).not.toContain('maskedKey');
    expect(JSON.stringify(row)).not.toContain('3f9a');
  });

  it('has no field on its schema that could hold key material', () => {
    const keys = Object.keys(adminProviderRowSchema.shape);
    expect(keys).not.toContain('maskedKey');
    expect(keys).not.toContain('key');
    expect(keys).not.toContain('apiKey');
  });

  it('is strict, so a masked key cannot be parsed back in', () => {
    const row = redactProviderRow(source);
    const parsed = adminProviderRowSchema.safeParse({ ...row, maskedKey: 'sk-…3f9a' });
    expect(parsed.success).toBe(false);
  });

  it('reads a zero ceiling as no budget rather than as a breach', () => {
    const row = redactProviderRow({ ...source, limitCents: 0, settledCents: 0, committedCents: 0 });
    expect(row.limitCents).toBeNull();
    expect(row.period).toBeNull();
    expect(row.breached).toBe(false);
  });

  it('counts committed spend towards the breach, not only settled', () => {
    // Two runs in flight against the last of a ceiling is the case a support
    // engineer is looking at; a breach computed from settled alone reports
    // clear until the runs land.
    const row = redactProviderRow({ ...source, settledCents: 4000, committedCents: 1000 });
    expect(row.breached).toBe(true);
  });
});

describe('the audit entry', () => {
  const entry = {
    id: 'aud_1',
    at: 1_754_000_000_000,
    actor: 'ops@example.com',
    action: 'subject.suspend' as const,
    subjectKind: 'account' as const,
    subjectId: 'acct_1',
    reason: 'Sandbox usage 40x the plan for six days',
    before: 'clear' as const,
    after: 'suspended' as const,
  };

  it('cannot be written without an actor', () => {
    expect(adminAuditEntrySchema.safeParse({ ...entry, actor: '' }).success).toBe(false);
  });

  it('audits reads as well as mutations', () => {
    // Only an access log ever catches an admin browsing accounts they have no
    // business in, which is the risk a suspension is not.
    expect(ADMIN_AUDIT_ACTIONS).toContain('subject.lookup');
    // And the strongest case of the same argument: the subject of a vault
    // history read is who has been reading a secret.
    expect(ADMIN_AUDIT_ACTIONS).toContain('vault.history');
  });

  it('accepts a lookup with no suspension snapshots', () => {
    const lookup = { ...entry, action: 'subject.lookup' as const, reason: null, before: null, after: null };
    expect(adminAuditEntrySchema.safeParse(lookup).success).toBe(true);
  });
});

describe('the suspension record', () => {
  it('requires a reason', () => {
    const record = {
      subjectKind: 'fleet' as const,
      subjectId: 'flt_1',
      suspendedAt: 1,
      reason: '',
      actor: 'ops@example.com',
    };
    expect(suspensionRecordSchema.safeParse(record).success).toBe(false);
  });

  it('keys a subject unambiguously across both kinds', () => {
    // `account:x` and `fleet:x` are different subjects even when an id
    // collides, which it can: both are opaque strings from different issuers.
    expect(subjectKey({ kind: 'account', id: 'x' })).not.toBe(subjectKey({ kind: 'fleet', id: 'x' }));
  });
});

describe('the composed view', () => {
  const view = {
    subject: { kind: 'account' as const, id: 'acct_1' },
    email: 'user@example.com',
    fleetIds: ['flt_1'],
    heldBy: null,
    suspension: null,
    cloudAvailable: true,
    cloudReason: null,
    entitlements: [],
    payingTwice: false,
    usage: [],
    providers: [],
    credits: null,
    ledger: [],
    devices: [],
    tenancies: [],
    unstampedRecords: 0,
    audit: [],
    readAt: 1_754_000_000_000,
    readFrom: ['api'],
  };

  it('parses the composed answer', () => {
    expect(adminSubjectViewSchema.safeParse(view).success).toBe(true);
  });

  /**
   * A holder and the date it took the fleet are ONE field, so the pair cannot
   * disagree. An account id with no date would read as "held by somebody since
   * nothing" — a state the store cannot produce, because `link()` stamps
   * `linkedAt` in the same `$setOnInsert` that creates the row.
   */
  it('has no representation for a holder without a start date', () => {
    const held = { ...view, subject: { kind: 'fleet' as const, id: 'flt_1' } };
    expect(
      adminSubjectViewSchema.safeParse({ ...held, heldBy: { accountId: 'acct_1' } }).success,
    ).toBe(false);
    expect(adminSubjectViewSchema.safeParse({ ...held, heldBy: 'acct_1' }).success).toBe(false);
    expect(
      adminSubjectViewSchema.safeParse({
        ...held,
        heldBy: { accountId: 'acct_1', linkedAt: 1_754_000_000_000 },
      }).success,
    ).toBe(true);
  });

  /**
   * The live holder cannot be given an end date, which is what stops it being
   * rendered as, or alongside, the ended tenancies below it.
   */
  it('refuses an end date on the live holder', () => {
    const withEnd = {
      ...view,
      heldBy: { accountId: 'acct_1', linkedAt: 1_754_000_000_000, releasedAt: 1_754_900_000_000 },
    };
    expect(adminSubjectViewSchema.safeParse(withEnd).success).toBe(false);
  });

  it('counts undecidable records as a whole number, never a negative', () => {
    expect(adminSubjectViewSchema.safeParse({ ...view, unstampedRecords: 3 }).success).toBe(true);
    expect(adminSubjectViewSchema.safeParse({ ...view, unstampedRecords: -1 }).success).toBe(false);
  });

  it('refuses an undeclared field anywhere on it', () => {
    expect(adminSubjectViewSchema.safeParse({ ...view, maskedKey: 'sk-…' }).success).toBe(false);
  });

  it('refuses an undeclared field on a nested provider row', () => {
    const smuggled = {
      ...view,
      providers: [
        {
          provider: 'openai',
          keyState: 'held-locally',
          limitCents: null,
          period: null,
          settledCents: 0,
          committedCents: 0,
          periodStart: 0,
          breached: false,
          maskedKey: 'sk-••••3f9a',
        },
      ],
    };
    expect(adminSubjectViewSchema.safeParse(smuggled).success).toBe(false);
  });

  it('refuses a tenancy with no end — there is no such thing', () => {
    // The property the whole history rests on: a row exists because a tenancy
    // ENDED, so nothing here can be read as who holds the fleet now.
    const open = {
      ...view,
      tenancies: [
        {
          fleetId: 'flt_1',
          accountId: 'acct_old',
          linkedAt: 1,
          releasedAt: null,
          endedBy: 'admin',
          actor: 'ops@example.com',
        },
      ],
    };
    expect(adminSubjectViewSchema.safeParse(open).success).toBe(false);
  });

  it('carries a closed tenancy from either authorisation', () => {
    const held = {
      ...view,
      tenancies: [
        {
          fleetId: 'flt_1',
          accountId: 'acct_old',
          linkedAt: 1,
          releasedAt: 2,
          endedBy: 'holder',
          actor: null,
        },
        {
          fleetId: 'flt_1',
          accountId: 'acct_older',
          linkedAt: 0,
          releasedAt: 1,
          endedBy: 'admin',
          actor: 'ops@example.com',
        },
      ],
    };
    expect(adminSubjectViewSchema.safeParse(held).success).toBe(true);
  });
});

describe('the forced-detach outcome', () => {
  it('carries the former holder and both counts when it detached', () => {
    const parsed = fleetDetachOutcomeSchema.safeParse({
      kind: 'detached',
      formerAccountId: 'acct_gone',
      restored: 1,
      stranded: 2,
    });
    expect(parsed.success).toBe(true);
  });

  /**
   * The union discipline, inherited from `FleetLinkOutcome`: the case that
   * detached nothing does not carry a count. `{ kind: 'not-linked', restored: 0 }`
   * reads to a hurried caller as "detached, nothing came back", and `.strict()`
   * is what stops zod stripping the extra key into exactly that shape.
   */
  it('refuses a not-linked outcome carrying a count', () => {
    expect(
      fleetDetachOutcomeSchema.safeParse({ kind: 'not-linked', restored: 0 }).success,
    ).toBe(false);
  });

  /** There is no claimant here, so there is no refusal to represent. */
  it('has no owned-elsewhere case', () => {
    expect(fleetDetachOutcomeSchema.safeParse({ kind: 'owned-elsewhere' }).success).toBe(false);
  });

  it('refuses a detach that names no former holder', () => {
    expect(
      fleetDetachOutcomeSchema.safeParse({ kind: 'detached', restored: 0, stranded: 0 }).success,
    ).toBe(false);
  });
});

describe('isDeviceStale', () => {
  const device: AdminDeviceRow = {
    id: 'dev_1',
    name: 'Studio',
    pairedAt: 0,
    lastSeenAt: 1_000_000,
    runningCount: 0,
    keyCount: 2,
  };

  it('treats a device that has never checked in as stale', () => {
    expect(isDeviceStale({ ...device, lastSeenAt: null }, 1_000_000)).toBe(true);
  });

  it('does not flicker on one slow round trip', () => {
    expect(isDeviceStale(device, device.lastSeenAt! + DEVICE_STALE_AFTER_MS)).toBe(false);
  });

  it('goes stale once the beats are missed', () => {
    expect(isDeviceStale(device, device.lastSeenAt! + DEVICE_STALE_AFTER_MS + 1)).toBe(true);
  });
});
