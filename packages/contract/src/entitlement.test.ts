import { describe, expect, it } from 'vitest';
import fixtures from './entitlement.fixtures.json';
import linkFixtures from './fleet-link.fixtures.json';
import {
  BILLING_PLATFORMS,
  CLOUD_UNAVAILABLE_NOTE,
  ENTITLEMENT_SOURCES,
  ENTITLEMENT_STATUSES,
  FLEET_LINK_SUPPORT_NOTE,
  FLEET_LINK_TAKEN_NOTE,
  FREE_TIER_NOTE,
  ONE_ENTITLEMENT_NOTE,
  PLANS,
  PLAN_IDS,
  accessUntil,
  appStoreUplift,
  crossPlatformNote,
  entitlementRecordSchema,
  fleetLinkOutcomeSchema,
  fleetLinkStateSchema,
  fleetLinkHolderSchema,
  fleetLinkStandingSchema,
  standingOf,
  FLEET_TENANCY_ENDINGS,
  fleetReleaseOutcomeSchema,
  fleetTenancySchema,
  formatPlanPrice,
  isEntitledStatus,
  linkStateFrom,
  manageTargetFor,
  mergeEntitlementRecord,
  planDescriptor,
  priceCents,
  purchaseOffer,
  reconcile,
  stateAfterRelease,
  stateOfOutcome,
  statusChip,
  statusOf,
  type BillingPlatform,
  type EntitlementRecord,
  type PlanId,
} from './entitlement';

const NOW = fixtures.now;

const named = fixtures.namedRecords as Record<string, unknown>;

function recordsFor(keys: string[]): EntitlementRecord[] {
  return keys.map((key) => {
    const raw = named[key];
    expect(raw, `fixture has no record named ${key}`).toBeDefined();
    // Parsed rather than cast: the fixture is the contract's own input and a
    // typo in it should fail here rather than silently exercise a shape the
    // schema would reject in production.
    return entitlementRecordSchema.parse(raw);
  });
}

describe('the catalogue', () => {
  it('carries exactly the three plans both mocks draw', () => {
    expect(PLAN_IDS).toEqual(['monthly', 'quarterly', 'annual']);
    expect(PLANS.map((plan) => plan.id)).toEqual([...PLAN_IDS]);
  });

  it.each(fixtures.plans)('$id matches the mocks', (row) => {
    const plan = planDescriptor(row.id as PlanId);
    expect(plan.label).toBe(row.label);
    expect(plan.months).toBe(row.months);
    expect(plan.webCents).toBe(row.webCents);
    expect(plan.appStoreCents).toBe(row.appStoreCents);
    expect(formatPlanPrice(plan.id, 'web')).toBe(row.webPrice);
    expect(formatPlanPrice(plan.id, 'app-store')).toBe(row.appStorePrice);
    expect(crossPlatformNote(plan.id, 'web')).toBe(row.noteOnWeb);
    expect(crossPlatformNote(plan.id, 'app-store')).toBe(row.noteOnAppStore);
    expect(Math.round(appStoreUplift(plan.id) * 10_000)).toBe(row.upliftBasisPoints);
  });

  /**
   * The two invariants that are actually load-bearing.
   *
   * Not an equality against +15%: quarterly is $37.90 in the mock, which is
   * 14.85%, and App Store price points are a rounded ladder rather than a
   * continuum. A hard equality would fail the first time a real price point is
   * chosen; a band catches the thing that would genuinely be a bug — an App
   * Store price that fails to cover Apple's cut, or one inflated well past it.
   */
  it.each([...PLAN_IDS])('%s is uplifted, and never below the web price', (id) => {
    expect(priceCents(id, 'app-store')).toBeGreaterThan(priceCents(id, 'web'));
    expect(appStoreUplift(id)).toBeGreaterThanOrEqual(0.14);
    expect(appStoreUplift(id)).toBeLessThanOrEqual(0.16);
  });

  it('discloses the other till on both platforms', () => {
    for (const platform of BILLING_PLATFORMS) {
      for (const id of PLAN_IDS) {
        const other: BillingPlatform = platform === 'web' ? 'app-store' : 'web';
        expect(crossPlatformNote(id, platform)).toContain(
          formatPlanPrice(id, other).replace(/\.00$/, ''),
        );
      }
    }
  });

  it('refuses an unknown plan rather than returning undefined', () => {
    expect(() => planDescriptor('lifetime' as PlanId)).toThrow(/Unknown plan/);
  });
});

describe('status', () => {
  it.each(fixtures.statuses)('$name', (row) => {
    const record = entitlementRecordSchema.parse(row.record);
    expect(statusOf(record, row.now)).toBe(row.status);
    expect(isEntitledStatus(statusOf(record, row.now))).toBe(row.entitled);
  });

  it('entitles active and grace, and nothing else', () => {
    const entitling = ENTITLEMENT_STATUSES.filter(isEntitledStatus);
    expect(entitling).toEqual(['active', 'grace']);
  });

  it('takes the later of the period end and the grace window', () => {
    const [record] = recordsFor(['stripePastDue']);
    expect(record).toBeDefined();
    if (record === undefined) return;
    expect(accessUntil(record)).toBe(record.graceUntil);
    expect(accessUntil({ ...record, graceUntil: null })).toBe(record.currentPeriodEnd);
  });

  /**
   * Revocation is checked before the clock and cannot be undone by a record that
   * still has period left. This is the refund criterion, and it is the one place
   * an ordering mistake silently keeps selling access to someone who got their
   * money back.
   */
  it('revokes ahead of an unexpired period, and stays revoked', () => {
    const [record] = recordsFor(['appleRefunded']);
    expect(record).toBeDefined();
    if (record === undefined) return;
    expect(record.currentPeriodEnd).toBeGreaterThan(NOW);
    expect(statusOf(record, NOW)).toBe('revoked');
    expect(statusOf(record, record.currentPeriodEnd - 1)).toBe('revoked');
    expect(statusOf({ ...record, revokedAt: null }, NOW)).toBe('active');
  });

  it('rejects a record with an undeclared field rather than absorbing it', () => {
    const [record] = recordsFor(['stripeMonthly']);
    expect(entitlementRecordSchema.safeParse({ ...record, accountId: 'other' }).success).toBe(false);
  });
});

describe('reconciliation', () => {
  it.each(fixtures.reconciliations)('$name', (row) => {
    const result = reconcile(recordsFor(row.recordKeys), row.now);
    if (row.winner === null) {
      expect(result.entitlement).toBeNull();
    } else {
      expect(result.entitlement).not.toBeNull();
      expect(result.entitlement?.source).toBe(row.winner.source);
      expect(result.entitlement?.planId).toBe(row.winner.planId);
      expect(result.entitlement?.until).toBe(row.winner.until);
      expect(result.entitlement?.status).toBe(row.winner.status);
    }
    expect(result.alsoActive).toHaveLength(row.alsoActive);
    expect(result.cloud.available).toBe(row.cloudAvailable);
    expect(result.cloud.unavailableReason).toBe(row.cloudReason);
  });

  /**
   * The criterion the whole file exists for, stated as a test rather than left
   * implicit in a table row: a purchase made at one till entitles at the other,
   * with no second purchase anywhere in the path.
   */
  it('grants cloud access on the web from an App Store purchase alone', () => {
    const result = reconcile(recordsFor(['appleMonthly']), NOW);
    expect(result.cloud.available).toBe(true);
    expect(purchaseOffer(result, 'web').kind).toBe('manage-elsewhere');
  });

  it('never reports a reason when cloud is available, and always when it is not', () => {
    for (const row of fixtures.reconciliations) {
      const { cloud } = reconcile(recordsFor(row.recordKeys), row.now);
      expect(cloud.unavailableReason === null).toBe(cloud.available);
      if (!cloud.available) expect(cloud.unavailableReason).toBe(CLOUD_UNAVAILABLE_NOTE);
    }
  });

  it('is order-independent — every permutation of two live tills agrees', () => {
    const forward = reconcile(recordsFor(['appleMonthly', 'stripeAnnual']), NOW);
    const backward = reconcile(recordsFor(['stripeAnnual', 'appleMonthly']), NOW);
    expect(forward).toEqual(backward);
  });

  it('reports the loser rather than discarding money someone is still paying', () => {
    const result = reconcile(recordsFor(['appleMonthly', 'stripeAnnual']), NOW);
    expect(result.entitlement?.source).toBe('stripe');
    expect(result.alsoActive.map((held) => held.source)).toEqual(['apple']);
  });

  it('drops a revoked record out of the reconciliation entirely', () => {
    const result = reconcile(recordsFor(['appleRefunded', 'stripeMonthly']), NOW);
    expect(result.entitlement?.source).toBe('stripe');
    expect(result.alsoActive).toHaveLength(0);
  });
});

describe('purchase offers', () => {
  it.each(fixtures.offers)('$name', (row) => {
    const platform = row.platform as BillingPlatform;
    const offer = purchaseOffer(reconcile(recordsFor(row.recordKeys), NOW), platform);
    expect(offer.kind).toBe(row.kind);
    if (offer.kind === 'offer') {
      expect(offer.plans).toHaveLength(row.planCount);
      expect(offer.plans[0]?.price).toBe(row.firstPrice);
      expect(offer.freeTierNote).toBe(row.note);
    } else {
      expect(row.planCount).toBe(0);
      expect(offer.manageAt).toBe(row.manageAt);
      expect(offer.note.length).toBeGreaterThan(0);
    }
  });

  /**
   * "The app must never sell the same entitlement twice", checked as a property
   * of the type rather than of one screen. No result that carries an
   * entitlement carries plans, because the union has nowhere to put them — this
   * test would stop compiling before it could fail.
   */
  it('offers no plan to anyone who already holds the entitlement', () => {
    const holders = [['stripeMonthly'], ['appleMonthly'], ['stripePastDue'], ['stripeAnnual']];
    for (const keys of holders) {
      for (const platform of BILLING_PLATFORMS) {
        const offer = purchaseOffer(reconcile(recordsFor(keys), NOW), platform);
        expect(offer.kind).not.toBe('offer');
        if (offer.kind !== 'offer') expect(offer.entitlement).not.toBeNull();
      }
    }
  });

  it('prices the App Store offer at the uplifted figures and the web at the web ones', () => {
    const web = purchaseOffer(reconcile([], NOW), 'web');
    const app = purchaseOffer(reconcile([], NOW), 'app-store');
    if (web.kind !== 'offer' || app.kind !== 'offer') throw new Error('expected offers');
    expect(web.plans.map((plan) => plan.priceCents)).toEqual([1200, 3300, 12000]);
    expect(app.plans.map((plan) => plan.priceCents)).toEqual([1380, 3790, 13800]);
    expect(web.freeTierNote).toBe(FREE_TIER_NOTE);
    expect(app.freeTierNote).toBe(ONE_ENTITLEMENT_NOTE);
  });

  it('points each source at the only place it can actually be cancelled', () => {
    expect(manageTargetFor('apple')).toBe('app-store-settings');
    expect(manageTargetFor('stripe')).toBe('stripe-portal');
    for (const source of ENTITLEMENT_SOURCES) {
      expect(manageTargetFor(source).length).toBeGreaterThan(0);
    }
  });
});

describe('merging what a till just told us', () => {
  const base = { source: 'apple', sourceKey: '2000000011111111', planId: 'monthly' } as const;
  const stored = {
    ...base,
    currentPeriodEnd: NOW + 1_000,
    graceUntil: null,
    revokedAt: null,
    cancelAtPeriodEnd: false,
    sequence: 100,
  };

  it('takes the first record for a subscription it has never seen', () => {
    expect(mergeEntitlementRecord({ stored: null, incoming: stored })).toEqual(stored);
  });

  it('ignores a redelivery and anything older than what is stored', () => {
    expect(mergeEntitlementRecord({ stored, incoming: { ...stored, sequence: 100 } })).toBeNull();
    expect(mergeEntitlementRecord({ stored, incoming: { ...stored, sequence: 99 } })).toBeNull();
  });

  /**
   * The ordering bug this rule exists to stop: a renewal delivered late, after
   * the refund that followed it, restoring access to a refunded subscription.
   */
  it('does not let a late renewal undo a refund that came after it', () => {
    const refunded = mergeEntitlementRecord({
      stored,
      incoming: { ...stored, sequence: 200, revokedAt: NOW },
    });
    expect(refunded?.revokedAt).toBe(NOW);
    const lateRenewal = mergeEntitlementRecord({
      stored: refunded ?? stored,
      incoming: { ...stored, sequence: 150, revokedAt: null },
    });
    expect(lateRenewal).toBeNull();
  });

  it('keeps a refund sticky for the period it applies to', () => {
    const refunded = { ...stored, sequence: 200, revokedAt: NOW };
    const samePeriod = mergeEntitlementRecord({
      stored: refunded,
      incoming: { ...stored, sequence: 300, revokedAt: null },
    });
    expect(samePeriod?.revokedAt).toBe(NOW);
    expect(statusOf(samePeriod ?? refunded, NOW)).toBe('revoked');
  });

  /**
   * And the mirror-image bug. Apple's `originalTransactionId` is stable across a
   * resubscription, so "once revoked, always revoked" would refuse cloud runs to
   * a refunded user who has since bought again.
   */
  it('lets a genuinely new period start clean after a refund', () => {
    const refunded = { ...stored, sequence: 200, revokedAt: NOW };
    const resubscribed = mergeEntitlementRecord({
      stored: refunded,
      incoming: {
        ...stored,
        sequence: 300,
        revokedAt: null,
        currentPeriodEnd: stored.currentPeriodEnd + 60_000,
      },
    });
    expect(resubscribed?.revokedAt).toBeNull();
    expect(statusOf(resubscribed ?? refunded, NOW)).toBe('active');
  });

  it('refuses to merge two different subscriptions into one row', () => {
    expect(() =>
      mergeEntitlementRecord({
        stored,
        incoming: { ...stored, sourceKey: 'other', sequence: 300 },
      }),
    ).toThrow(/different subscriptions/);
  });
});

describe('the status chip', () => {  it.each(fixtures.chips)('$name', (row) => {
    const chip = statusChip(reconcile(recordsFor(row.recordKeys), NOW).entitlement);
    expect(chip.text).toBe(row.text);
    expect(chip.tone).toBe(row.tone);
  });

  /**
   * DESIGN.md §2: `--info` marks provenance and never status. There is no `info`
   * tone to reach for, so no client can render one by accident.
   */
  it('has only the two tones the mock draws', () => {
    const tones = new Set(
      [[], ['stripeMonthly'], ['stripeAnnual'], ['appleMonthly'], ['stripeLapsed']].map(
        (keys) => statusChip(reconcile(recordsFor(keys), NOW).entitlement).tone,
      ),
    );
    expect([...tones].sort()).toEqual(['neutral', 'ok']);
  });
});

describe('the account to fleet link', () => {
  it.each(linkFixtures.states)('$name', (row) => {
    expect(linkStateFrom(row.incumbent, row.caller)).toBe(row.state);
  });

  it.each(linkFixtures.outcomes)('$name', (row) => {
    const parsed = fleetLinkOutcomeSchema.parse(row.outcome);
    expect(stateOfOutcome(parsed)).toBe(row.state);
    expect('adopted' in parsed ? parsed.adopted : null).toBe(row.adopted);
  });

  /**
   * The refusal is the case a hurried caller reads as a success, so the shape
   * that makes that impossible is asserted rather than assumed: there is no
   * count on it to mistake for zero.
   */
  it('refuses a takeover without carrying a count', () => {
    const refused = fleetLinkOutcomeSchema.parse({ kind: 'owned-elsewhere' });
    expect(refused).not.toHaveProperty('adopted');
    expect(fleetLinkOutcomeSchema.safeParse({ kind: 'owned-elsewhere', adopted: 0 }).success).toBe(
      false,
    );
  });

  /**
   * The state is a relation. If the incumbent's id could reach a caller through
   * this vocabulary the web would be able to render it, so nothing in the union
   * carries one.
   */
  it('never names the account that holds the fleet', () => {
    const serialised = JSON.stringify(
      linkFixtures.states.map((row) => linkStateFrom(row.incumbent, row.caller)),
    );
    expect(serialised).not.toContain('acct_bob');
  });

  it('reads back every state the schema allows', () => {
    expect(fleetLinkStateSchema.options).toEqual(['unlinked', 'linked', 'owned-elsewhere']);
  });

  /** Stated, and not blank — the same rule `CLOUD_UNAVAILABLE_NOTE` is held to. */
  it('states why a link was refused', () => {
    expect(FLEET_LINK_TAKEN_NOTE.length).toBeGreaterThan(20);
    expect(FLEET_LINK_TAKEN_NOTE).toContain('another account');
  });
});

describe('releasing the link', () => {
  it.each(linkFixtures.releases)('$name', (row) => {
    const parsed = fleetReleaseOutcomeSchema.parse(row.outcome);
    expect(stateAfterRelease(parsed)).toBe(row.state);
    expect('restored' in parsed ? parsed.restored : null).toBe(row.restored);
  });

  /**
   * The mirror of the link union's own guard. Both refusals are the case a
   * hurried caller reads as a success, so neither carries a count to mistake
   * for zero — and the shape is rejected rather than silently stripped.
   */
  it.each(['not-linked', 'owned-elsewhere'])('%s carries no restored count', (kind) => {
    const parsed = fleetReleaseOutcomeSchema.parse({ kind });
    expect(parsed).not.toHaveProperty('restored');
    expect(fleetReleaseOutcomeSchema.safeParse({ kind, restored: 0 }).success).toBe(false);
  });

  /**
   * The two refusals are different facts about the world. Collapsing them would
   * tell somebody who has no link at all that a stranger holds their machines.
   */
  it('keeps "nothing to detach" apart from "not yours"', () => {
    expect(stateAfterRelease({ kind: 'not-linked' })).toBe('unlinked');
    expect(stateAfterRelease({ kind: 'owned-elsewhere' })).toBe('owned-elsewhere');
  });

  /**
   * Release is the inverse of link, so a released fleet must land exactly where
   * an unlinked one starts — the state the attach panel is drawn for. Asserted
   * against the link vocabulary rather than against a literal, because a fourth
   * state added to one side and not the other is the drift this pins.
   */
  it('lands on a state the link vocabulary already carries', () => {
    for (const row of linkFixtures.releases) {
      expect(fleetLinkStateSchema.options).toContain(
        stateAfterRelease(fleetReleaseOutcomeSchema.parse(row.outcome)),
      );
    }
  });

  /** Stated, and it names the route the user can take without help first. */
  it('states where a stranded user can go', () => {
    expect(FLEET_LINK_SUPPORT_NOTE.length).toBeGreaterThan(20);
    expect(FLEET_LINK_SUPPORT_NOTE).toContain('detach');
    expect(FLEET_LINK_SUPPORT_NOTE).toContain('support');
  });
});

describe('the tenancy history', () => {
  const ended = {
    fleetId: 'flt_loft',
    accountId: 'acct_alice',
    linkedAt: 1_754_000_000_000,
    releasedAt: 1_754_900_000_000,
    endedBy: 'holder' as const,
    actor: null,
  };

  it('parses a tenancy the holder ended', () => {
    expect(fleetTenancySchema.safeParse(ended).success).toBe(true);
  });

  it('parses a tenancy an admin ended, naming who did it', () => {
    const detached = { ...ended, endedBy: 'admin' as const, actor: 'ops@example.com' };
    expect(fleetTenancySchema.safeParse(detached).success).toBe(true);
  });

  /**
   * The property the whole history rests on. A row is written because a tenancy
   * ENDED, so there is no open row for a query to mistake for the present tense
   * — `FleetLinkStore` stays the only answer to who holds a fleet now.
   */
  it('has no representation for a tenancy still in progress', () => {
    expect(fleetTenancySchema.safeParse({ ...ended, releasedAt: null }).success).toBe(false);
    const { releasedAt: _dropped, ...open } = ended;
    expect(fleetTenancySchema.safeParse(open).success).toBe(false);
  });

  /**
   * It records a tenancy, not an operation. A `reason` or a `restored` count
   * here would be a second audit log with a worse schema, and `.strict()` is
   * what keeps one from arriving by spread.
   */
  it('refuses fields that belong to the audit row', () => {
    expect(fleetTenancySchema.safeParse({ ...ended, reason: 'support ticket 41' }).success).toBe(
      false,
    );
    expect(fleetTenancySchema.safeParse({ ...ended, restored: 1 }).success).toBe(false);
  });

  it('records which authorisation ended it, and nothing else', () => {
    expect(FLEET_TENANCY_ENDINGS).toEqual(['holder', 'admin']);
    expect(fleetTenancySchema.safeParse({ ...ended, endedBy: 'system' }).success).toBe(false);
  });
});

describe('the tenancy in progress', () => {
  const ALICE = 'acct_alice';
  const BOB = 'acct_bob';
  // A distinctive constant, never Math.random(): the disclosure cases below grep
  // for this exact value in serialised output, and a value that changes per run
  // cannot be searched for.
  const LINKED_AT = 1_754_111_222_333;
  const holder = { accountId: ALICE, linkedAt: LINKED_AT };

  it('parses a live holder', () => {
    expect(fleetLinkHolderSchema.safeParse(holder).success).toBe(true);
  });

  /**
   * The asymmetry that keeps a released row from reading as a live one. A
   * holder has no end date and cannot be given one, so it can never be pushed
   * into the tenancy history; `fleetTenancySchema` requires the end date a
   * holder does not have, so the reverse fails too. Neither shape widens into
   * the other, which is the guarantee stated as a pair of failures.
   */
  it('cannot carry an end date, and a tenancy cannot drop one', () => {
    expect(fleetLinkHolderSchema.safeParse({ ...holder, releasedAt: 1_754_900_000_000 }).success).toBe(
      false,
    );
    expect(fleetTenancySchema.safeParse({ ...holder, fleetId: 'flt_loft' }).success).toBe(false);
  });

  it('has no representation for a holder without a start date', () => {
    const { linkedAt: _dropped, ...undated } = holder;
    expect(fleetLinkHolderSchema.safeParse(undated).success).toBe(false);
    expect(fleetLinkHolderSchema.safeParse({ ...holder, linkedAt: null }).success).toBe(false);
  });

  it('tells the holder when their own machines were attached', () => {
    expect(standingOf(holder, ALICE)).toEqual({ state: 'linked', linkedAt: LINKED_AT });
  });

  it('says nothing at all about a fleet nobody holds', () => {
    expect(standingOf(null, ALICE)).toEqual({ state: 'unlinked' });
  });

  /**
   * The disclosure boundary, and it is asserted on ABSENCE rather than on
   * value. `linkedAt: undefined` would satisfy a `toBeUndefined()` and would
   * still be a field a later spread could fill; only a missing key survives
   * `JSON.stringify` as nothing at all, and the wire is where the leak would
   * happen.
   */
  it('never dates a stranger — the field is absent, not empty', () => {
    const refused = standingOf(holder, BOB);

    expect(refused).toEqual({ state: 'owned-elsewhere' });
    expect('linkedAt' in refused).toBe(false);
    expect(JSON.stringify(refused)).not.toContain(String(LINKED_AT));
    // Nor the holder's identity, which the refusal has never disclosed either.
    expect(JSON.stringify(refused)).not.toContain(ALICE);
  });

  /**
   * `.strict()` is what stops the leak arriving off the wire rather than out of
   * `standingOf` — zod strips unknown keys by default, so without it a smuggled
   * `owned-elsewhere` carrying a date would parse to a clean-looking object and
   * the union's guarantee would hold only for values this process built.
   */
  it('refuses a dated refusal parsed from outside', () => {
    expect(
      fleetLinkStandingSchema.safeParse({ state: 'owned-elsewhere', linkedAt: LINKED_AT }).success,
    ).toBe(false);
    expect(fleetLinkStandingSchema.safeParse({ state: 'unlinked', linkedAt: LINKED_AT }).success).toBe(
      false,
    );
  });

  it('requires the date on the one case entitled to it', () => {
    expect(fleetLinkStandingSchema.safeParse({ state: 'linked' }).success).toBe(false);
  });

  /**
   * `state` is the discriminant, so every standing reads as the bare `{ state }`
   * this replaced — the compatibility claim spec §8 makes, checked rather than
   * asserted.
   */
  it('carries a state the link vocabulary already knows, in every case', () => {
    for (const caller of [ALICE, BOB]) {
      for (const held of [holder, null]) {
        const standing = standingOf(held, caller);
        expect(fleetLinkStateSchema.options).toContain(standing.state);
        expect(standing.state).toBe(linkStateFrom(held === null ? null : held.accountId, caller));
      }
    }
  });
});
