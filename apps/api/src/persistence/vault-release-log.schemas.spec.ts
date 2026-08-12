import { VAULT_RELEASE_OUTCOMES } from '@dossier/contract';
import { vaultReleaseLogSchema } from './vault-release-log.schemas';

/**
 * The half of "append-only" that a prototype walk cannot see.
 *
 * `vault-release-log.store.contract.ts` proves neither adapter exposes a method
 * that changes or deletes a row. It cannot see a **TTL index**, which deletes
 * rows with no method at all — installed in the database, executed by mongod,
 * invisible to every test that asserts the port is append-only and to every
 * reader of the store.
 *
 * That is precisely the shape `spec-DOS-vault-history` A3 claims does not
 * exist, so it is asserted where it would actually live.
 */
describe('the release log schema', () => {
  const indexes = vaultReleaseLogSchema.indexes();

  it('installs no TTL index — nothing expires a release row', () => {
    // `expireAfterSeconds` on any index is a delete path. DR-0004 states the
    // retention and the stated answer is that rows are kept; a TTL would
    // silently contradict a decision record.
    const expiring = indexes.filter(([, options]) => options?.expireAfterSeconds !== undefined);
    expect(expiring).toEqual([]);
  });

  it('installs no unique index — two releases a millisecond apart are two events', () => {
    // A uniqueness constraint would drop the second write, which is the one
    // shape of data loss an append-only log must not have.
    const unique = indexes.filter(([, options]) => options?.unique === true);
    expect(unique).toEqual([]);
  });

  it('indexes the one read the console makes', () => {
    // Not vacuous: the two assertions above would pass over a schema with no
    // indexes at all, which would be a different defect.
    expect(indexes.map(([fields]) => fields)).toContainEqual({ fleetId: 1, provider: 1, at: -1 });
  });

  it('derives the outcome enum from the contract rather than restating it', () => {
    const outcome = vaultReleaseLogSchema.path('outcome');
    expect(outcome.options.enum).toEqual([...VAULT_RELEASE_OUTCOMES]);
  });
});
