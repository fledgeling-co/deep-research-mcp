import { randomUUID } from 'node:crypto';
import type { ProviderId } from '@dossier/contract';
import { VAULT_RELEASE_OUTCOMES } from '@dossier/contract';
import type { VaultReleaseLogStore, VaultReleaseRecord } from '../vault/vault-release-log.ports';

/**
 * The behaviour every release-log adapter must have, run against both.
 *
 * The pattern `vault.store.contract.ts` establishes: one description, two legs,
 * so the memory stand-in cannot quietly diverge from the adapter production
 * uses. Here that matters more than usual — the memory store is what every
 * service test runs against, so a divergence would mean the whole feature is
 * asserted against something Mongo does not do.
 */

const FLEET = 'flt_history';
const OTHER = 'flt_other';

export function describeVaultReleaseLogContract(
  name: string,
  harness: { fresh: () => Promise<VaultReleaseLogStore> },
): void {
  describe(`vault release log store (${name})`, () => {
    let store: VaultReleaseLogStore;

    beforeEach(async () => {
      store = await harness.fresh();
    });

    const row = (over: Partial<VaultReleaseRecord> = {}): VaultReleaseRecord => ({
      id: randomUUID(),
      at: 1_760_000_000_000,
      fleetId: FLEET,
      provider: 'gemini',
      runId: 'run_1',
      executor: 'cloud-executor@sandbox-7',
      outcome: 'released',
      ...over,
    });

    it('returns nothing for a key nothing has ever read', async () => {
      // A real answer rather than an error: "this key has never been read" is
      // what the console renders, and it is the answer to the question the
      // page exists to ask.
      expect(await store.forKey({ fleetId: FLEET, provider: 'gemini', limit: 10 })).toEqual([]);
    });

    it('keeps every row, including two written in the same millisecond', async () => {
      // The one shape of loss an append-only log must not have. A unique index
      // on any plausible key would drop the second of these.
      await store.append(row({ runId: 'run_1' }));
      await store.append(row({ runId: 'run_2' }));

      const rows = await store.forKey({ fleetId: FLEET, provider: 'gemini', limit: 10 });
      expect(rows).toHaveLength(2);
      expect(rows.map((r) => r.runId).sort()).toEqual(['run_1', 'run_2']);
    });

    it('returns newest first', async () => {
      await store.append(row({ at: 100, runId: 'oldest' }));
      await store.append(row({ at: 300, runId: 'newest' }));
      await store.append(row({ at: 200, runId: 'middle' }));

      const rows = await store.forKey({ fleetId: FLEET, provider: 'gemini', limit: 10 });
      expect(rows.map((r) => r.runId)).toEqual(['newest', 'middle', 'oldest']);
    });

    it('bounds the read, keeping the newest', async () => {
      for (const at of [100, 200, 300, 400]) await store.append(row({ at, runId: `r${at}` }));

      const rows = await store.forKey({ fleetId: FLEET, provider: 'gemini', limit: 2 });
      expect(rows.map((r) => r.runId)).toEqual(['r400', 'r300']);
    });

    /**
     * The authorisation boundary, at the store rather than only at the service.
     *
     * CP §4 A01: no method here takes a fleet id from anywhere but its caller,
     * and a read scoped to one key must not see another's. A log that leaked
     * across fleets would be a cross-tenant disclosure of *when somebody's key
     * was read*, on the one surface where that is the sensitive fact.
     */
    it('never returns another fleet’s rows, or another provider’s', async () => {
      await store.append(row({ fleetId: FLEET, provider: 'gemini', runId: 'mine' }));
      await store.append(row({ fleetId: OTHER, provider: 'gemini', runId: 'theirs' }));
      await store.append(row({ fleetId: FLEET, provider: 'openai', runId: 'other-provider' }));

      const rows = await store.forKey({ fleetId: FLEET, provider: 'gemini', limit: 10 });
      expect(rows.map((r) => r.runId)).toEqual(['mine']);
    });

    it('records every outcome, not only a successful release', async () => {
      for (const outcome of VAULT_RELEASE_OUTCOMES) {
        await store.append(row({ outcome, runId: outcome }));
      }
      const rows = await store.forKey({ fleetId: FLEET, provider: 'gemini', limit: 10 });
      expect(rows.map((r) => r.outcome).sort()).toEqual([...VAULT_RELEASE_OUTCOMES].sort());
    });

    it('hands back a copy — a caller mutating a row cannot rewrite the log', async () => {
      await store.append(row({ runId: 'run_1' }));
      const [first] = await store.forKey({ fleetId: FLEET, provider: 'gemini', limit: 10 });
      if (first === undefined) throw new Error('the log returned nothing to mutate');
      first.executor = 'someone-else';
      first.outcome = 'absent';

      const [again] = await store.forKey({ fleetId: FLEET, provider: 'gemini', limit: 10 });
      expect(again?.executor).toBe('cloud-executor@sandbox-7');
      expect(again?.outcome).toBe('released');
    });

    /**
     * Append-only, asserted structurally rather than by reading the interface.
     *
     * A TypeScript interface with no `remove` is a compile-time claim about the
     * callers this repo happens to contain. This walks the real object's own
     * prototype chain, so an adapter that grows a delete — for a sweeper, for a
     * test helper, for a migration — fails here rather than in review.
     *
     * The list is of *verbs*, not of exact names, because the next such method
     * will not be called `remove`.
     */
    it('exposes no way to change or delete a row', () => {
      const forbidden = /^(update|remove|delete|clear|drop|prune|purge|sweep|upsert|set|replace|truncate|expire)/i;
      const methods: string[] = [];
      for (
        let layer: object | null = store;
        layer !== null && layer !== Object.prototype;
        layer = Object.getPrototypeOf(layer) as object | null
      ) {
        methods.push(...Object.getOwnPropertyNames(layer));
      }

      expect(methods.filter((m) => forbidden.test(m))).toEqual([]);
      // Not vacuous: the two methods it IS meant to have are found by the same
      // walk, so an empty result above means "no mutators" and not "no methods".
      expect(methods).toContain('append');
      expect(methods).toContain('forKey');
    });
  });
}
