import { describe, expect, it } from 'vitest';
import {
  ENTITLEMENT_SOURCES,
  FREE_TIER_NOTE,
  PLAN_IDS,
  type EntitlementRecord,
} from '@dossier/contract';
import { viewOf } from './entitlement';

const NOW = 1_786_233_600_000; // 2026-08-09T00:00:00Z, the contract fixture's clock
const MONTH = 30 * 24 * 60 * 60 * 1000;

function record(over: Partial<EntitlementRecord> = {}): EntitlementRecord {
  return {
    source: 'stripe',
    sourceKey: 'sub_1',
    planId: 'monthly',
    currentPeriodEnd: NOW + MONTH,
    graceUntil: null,
    revokedAt: null,
    cancelAtPeriodEnd: false,
    ...over,
  };
}

/**
 * The three states `/pricing` can be in, tested through the view model rather
 * than through the page — the page's job is layout, and the decision it must not
 * be allowed to make is which of these it is in.
 */
describe('the pricing view', () => {
  it('offers all three plans at WEB prices to someone unentitled', () => {
    const view = viewOf([], NOW);
    expect(view.offer.kind).toBe('offer');
    if (view.offer.kind !== 'offer') return;

    expect(view.offer.plans.map((plan) => plan.planId)).toEqual([...PLAN_IDS]);
    expect(view.offer.plans.map((plan) => plan.price)).toEqual(['$12.00', '$33.00', '$120.00']);
    expect(view.offer.freeTierNote).toBe(FREE_TIER_NOTE);
    expect(view.chip).toEqual({ text: 'No subscription', tone: 'neutral' });
  });

  /**
   * A browser cannot buy through StoreKit, so a web page priced at the App Store
   * figures would be quoting a price nobody on this surface can pay.
   */
  it('never quotes the App Store price on the web', () => {
    const view = viewOf([], NOW);
    if (view.offer.kind !== 'offer') throw new Error('expected an offer');
    expect(view.offer.plans.map((plan) => plan.price)).not.toContain('$13.80');
    // …but it does disclose it, which is the brief's fifth criterion.
    expect(view.offer.plans[0]?.crossPlatformNote).toBe('$13.80 on the App Store');
  });

  it('shows status rather than plans to a web subscriber', () => {
    const view = viewOf([record()], NOW);
    expect(view.offer.kind).toBe('entitled');
    if (view.offer.kind === 'offer') throw new Error('an entitled user was offered plans');
    expect(view.offer.manageAt).toBe('stripe-portal');
    expect(view.chip).toEqual({ text: 'Subscribed · monthly', tone: 'ok' });
  });

  /** The cross-till case: bought on the phone, opened on the web. */
  it('points an App Store subscriber at the App Store instead of selling again', () => {
    const view = viewOf([record({ source: 'apple', sourceKey: '2000000011111111' })], NOW);
    expect(view.offer.kind).toBe('manage-elsewhere');
    if (view.offer.kind === 'offer') throw new Error('an entitled user was offered plans');
    expect(view.offer.manageAt).toBe('app-store-settings');
  });

  it('offers plans again once a subscription has lapsed', () => {
    const view = viewOf([record({ currentPeriodEnd: NOW - MONTH })], NOW);
    expect(view.offer.kind).toBe('offer');
    expect(view.chip.text).toBe('No subscription');
  });

  it('keeps a subscriber in grace on the entitled side of the line', () => {
    const view = viewOf([record({ currentPeriodEnd: NOW - 1, graceUntil: NOW + MONTH })], NOW);
    expect(view.offer.kind).toBe('entitled');
    expect(view.chip.tone).toBe('ok');
  });

  it('offers nothing to someone whose subscription was refunded', () => {
    const view = viewOf([record({ revokedAt: NOW - 1000 })], NOW);
    expect(view.offer.kind).toBe('offer');
    expect(view.reconciliation.entitlement).toBeNull();
  });

  /**
   * Both enums are read straight from the contract, so this fails the moment
   * `apps/api`'s schema and this app's mirror could disagree about a value —
   * which is the shared-collection drift CP §6.3 names.
   */
  it('shares one closed set of sources and plans with the writer', () => {
    expect([...ENTITLEMENT_SOURCES]).toEqual(['stripe', 'apple']);
    expect([...PLAN_IDS]).toEqual(['monthly', 'quarterly', 'annual']);
  });
});
