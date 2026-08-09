import { describe, expect, it } from 'vitest';
import { budgetNoticeAudience } from './budget-notices';

/**
 * Who a budget notice is addressed to.
 *
 * The mailing itself needs Mongo and Resend and is covered against a running app
 * in `e2e/` (this repo's rule: pure logic here, anything needing a database
 * there). What is pure — and what actually goes wrong — is the audience: two
 * independent ways an account can be known for a fleet, one of which arrives as
 * an ObjectId and the other as a string.
 *
 * `DOS-fleet-account-link` added the second. Before it, a fleet that had claimed
 * no reports was `unaddressable` however many subscriptions it was paying for,
 * which is the hole this item exists to close.
 */
class ObjectIdLike {
  constructor(private readonly hex: string) {}
  toString(): string {
    return this.hex;
  }
}

const ALICE = '68b0000000000000000000a1';
const BOB = '68b0000000000000000000b2';

describe('the budget notice audience', () => {
  it('is empty for a fleet with no link and no claims — still unaddressable', () => {
    expect(budgetNoticeAudience([], undefined)).toEqual([]);
  });

  /** The old indirect route, unchanged. This item is additive. */
  it('keeps the accounts that claimed reports', () => {
    expect(budgetNoticeAudience([new ObjectIdLike(ALICE), new ObjectIdLike(BOB)], undefined)).toEqual([
      ALICE,
      BOB,
    ]);
  });

  /** The hole, closed: a fleet that has claimed nothing but is linked. */
  it('addresses a linked account with no claimed reports at all', () => {
    expect(budgetNoticeAudience([], ALICE)).toEqual([ALICE]);
  });

  /**
   * The ordinary case — one person linked their fleet and claimed their reports
   * — and the one a naive union gets wrong. `distinct('userId')` yields
   * ObjectIds; the linked id arrives over the wire as text; `includes` across
   * the two never matches and the same person is mailed twice about one budget.
   */
  it('mails a person who both linked and claimed exactly once', () => {
    expect(budgetNoticeAudience([new ObjectIdLike(ALICE)], ALICE)).toEqual([ALICE]);
  });

  it('adds the linked account beside a different claimer', () => {
    expect(budgetNoticeAudience([new ObjectIdLike(BOB)], ALICE)).toEqual([BOB, ALICE]);
  });

  it('returns ids as strings, which is what the query matches on either way', () => {
    const audience = budgetNoticeAudience([new ObjectIdLike(ALICE)], BOB);
    expect(audience.every((id) => typeof id === 'string')).toBe(true);
  });
});
