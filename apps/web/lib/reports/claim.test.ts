import { describe, expect, it } from 'vitest';
import { availabilityOf } from './availability';
import { claimUpdate } from './store';

/**
 * Acceptance A3: "a claimed report set moves to the account and remains
 * readable at its old URL."
 *
 * There is no in-memory Mongo in this app's harness by design — `lib/` unit
 * tests cover pure logic and anything needing a database is Playwright's job
 * (BP §15, and this app's `vitest.config.ts` says so). So the invariant is
 * asserted where it actually lives: in the shape of the update, and in the
 * availability function that decides whether a URL still resolves.
 *
 * That is not a weaker test than a database round trip. A database test would
 * assert that Mongo applied the `$set` it was given; these two assert the thing
 * that could actually be got wrong — that the `$set` does not touch the slug,
 * and that clearing the expiry is what keeps the page readable.
 */
describe('claiming keeps the old URL working — A3', () => {
  const USER = '68a1f2c3d4e5f60718293a4b';

  it('does not touch the slug', () => {
    // The whole of "at its old URL". A claim that renamed, re-slugged or
    // re-published would break every link already shared, which is the one
    // thing a person is afraid of when they press the button.
    expect(Object.keys(claimUpdate(USER)).sort()).toEqual(['expiresAt', 'userId']);
    expect(claimUpdate(USER)).not.toHaveProperty('slug');
    expect(claimUpdate(USER)).not.toHaveProperty('status');
    expect(claimUpdate(USER)).not.toHaveProperty('publishedAt');
  });

  it('moves the report to the account', () => {
    expect(claimUpdate(USER).userId).toBe(USER);
  });

  it('clears the retention clock, which is what "claiming is what keeps them" means', () => {
    expect(claimUpdate(USER).expiresAt).toBeNull();
  });

  it('leaves a claimed report readable for ever, at any later date', () => {
    // The expired frame tells the reader "claiming reports to an account is
    // what keeps them". This is that sentence, checked: with `expiresAt` null
    // the availability function returns readable however far the clock moves.
    const claimed = { status: 'published' as const, expiresAt: claimUpdate(USER).expiresAt };
    const farFuture = new Date(Date.UTC(2099, 0, 1));
    expect(availabilityOf(claimed, new Date()).readable).toBe(true);
    expect(availabilityOf(claimed, farFuture).readable).toBe(true);
  });

  it('would still 410 an unclaimed report past its window — so the test above means something', () => {
    // The negative control. Without it, the assertion above would pass against
    // an `availabilityOf` that returned readable for everything.
    const unclaimed = { status: 'published' as const, expiresAt: new Date(Date.UTC(2026, 0, 1)) };
    expect(availabilityOf(unclaimed, new Date(Date.UTC(2026, 6, 1))).readable).toBe(false);
  });

  it('does not resurrect a withdrawn report', () => {
    // Claiming moves ownership; it is not a republish. A revoked report that
    // came back readable because someone claimed it would be a withdrawal the
    // author could not rely on.
    const revoked = { status: 'revoked' as const, expiresAt: claimUpdate(USER).expiresAt };
    expect(availabilityOf(revoked, new Date()).readable).toBe(false);
  });
});
