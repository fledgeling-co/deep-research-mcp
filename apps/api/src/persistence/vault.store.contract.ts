import type { ProviderId } from '@dossier/contract';
import type { VaultDoc, VaultStore } from '../vault/ports';

/**
 * One suite, two adapters — the held provider keys.
 *
 * This is the only collection in the product that stores something the server
 * can turn back into a provider key, so its adapter having never executed a
 * statement is the sharpest instance of what `DOS-e2e-hardening` exists to fix.
 *
 * Two guarantees here are not shape guarantees and cannot be checked by reading
 * the adapter: **revocation destroys the ciphertext** rather than flagging a
 * row, and **`recordRelease` increments atomically** rather than reading and
 * writing back. The second is asserted by racing concurrent calls, which is the
 * only assertion that can tell `$inc` from a read-modify-write — a
 * read-modify-write passes every sequential test ever written and loses a
 * release the first time two cloud runs open the same key together.
 */

export type VaultHarness = { fresh: () => Promise<VaultStore> };

const FLEET = 'fleet-a';
const OTHER_FLEET = 'fleet-b';
const PROVIDER = 'gemini' as ProviderId;
const OTHER_PROVIDER = 'perplexity' as ProviderId;
const NOW = 1_700_000_000_000;

export function makeVaultDoc(overrides: Partial<VaultDoc> = {}): VaultDoc {
  return {
    fleetId: FLEET,
    provider: PROVIDER,
    state: 'held',
    // `VaultSealed`: a version, a fresh nonce, and base64url ciphertext with the
    // GCM tag appended. No plaintext property exists on the type.
    sealed: { v: 1, nonce: 'AAAAAAAAAAAAAAAA', box: 'BBBBCCCCDDDD' },
    wrappedDek: 'DDDD',
    kekId: 'kek-1',
    maskedKey: 'sk-••••••••••••••••3f9a',
    depositedAt: NOW,
    revokedAt: null,
    revokedReason: null,
    lastReleasedAt: null,
    lastReleasedRunId: null,
    releaseCount: 0,
    ...overrides,
  };
}

export function describeVaultStoreContract(label: string, harness: VaultHarness): void {
  describe(`VaultStore contract — ${label}`, () => {
    let store: VaultStore;

    beforeEach(async () => {
      store = await harness.fresh();
    });

    it('returns null for a provider this fleet has never deposited', async () => {
      expect(await store.find(FLEET, PROVIDER)).toBeNull();
    });

    it('round-trips a held key', async () => {
      await store.upsert(makeVaultDoc());
      const found = await store.find(FLEET, PROVIDER);
      expect(found?.maskedKey).toBe('sk-••••••••••••••••3f9a');
      expect(found?.state).toBe('held');
      expect(found?.wrappedDek).toBe('DDDD');
    });

    it('returns the document and nothing of the database it came from', async () => {
      await store.upsert(makeVaultDoc());
      const found = await store.find(FLEET, PROVIDER);
      expect(Object.keys(found ?? {})).not.toContain('_id');
      expect(Object.keys(found ?? {})).not.toContain('__v');
    });

    it('returns the same shape from upsert as from a read', async () => {
      const written = await store.upsert(makeVaultDoc());
      const read = await store.find(FLEET, PROVIDER);
      expect(Object.keys(written).sort()).toEqual(Object.keys(read ?? {}).sort());
    });

    it('is idempotent on the fleet and provider together', async () => {
      await store.upsert(makeVaultDoc());
      await store.upsert(makeVaultDoc({ maskedKey: 'sk-••••••••••••••••0001' }));
      const all = await store.listByFleet(FLEET);
      expect(all).toHaveLength(1);
      expect(all[0]?.maskedKey).toBe('sk-••••••••••••••••0001');
    });

    it('holds one key per provider', async () => {
      await store.upsert(makeVaultDoc());
      await store.upsert(makeVaultDoc({ provider: OTHER_PROVIDER }));
      expect(await store.listByFleet(FLEET)).toHaveLength(2);
    });

    it('scopes every read to the fleet rather than trusting the caller', async () => {
      await store.upsert(makeVaultDoc());
      expect(await store.listByFleet(OTHER_FLEET)).toEqual([]);
      expect(await store.find(OTHER_FLEET, PROVIDER)).toBeNull();
    });

    it('does not mutate the caller’s document', async () => {
      const doc = makeVaultDoc();
      const before = structuredClone(doc);
      await store.upsert(doc);
      expect(doc).toEqual(before);
    });

    it('does not hand back a live reference into its own storage', async () => {
      const written = await store.upsert(makeVaultDoc());
      written.releaseCount = 999;
      expect((await store.find(FLEET, PROVIDER))?.releaseCount).toBe(0);
    });

    /**
     * Revocation is a state with no ciphertext, not a flag beside one. A
     * tombstone that kept `sealed` would leave the key one bug away from being
     * usable again, which is the failure `vault/ports.ts` names explicitly.
     */
    it('stores a revoked tombstone that holds no ciphertext', async () => {
      await store.upsert(makeVaultDoc());
      await store.upsert(
        makeVaultDoc({
          state: 'revoked',
          sealed: null,
          wrappedDek: null,
          kekId: null,
          revokedAt: NOW + 10,
          revokedReason: 'rotated',
        }),
      );
      const found = await store.find(FLEET, PROVIDER);
      expect(found?.state).toBe('revoked');
      expect(found?.sealed).toBeNull();
      expect(found?.wrappedDek).toBeNull();
      // The tombstone is still distinguishable from never-deposited.
      expect(found?.maskedKey).toBe('sk-••••••••••••••••3f9a');
      expect(found?.revokedReason).toBe('rotated');
    });

    it('removes a record, and reports whether there was one', async () => {
      await store.upsert(makeVaultDoc());
      expect(await store.remove(FLEET, PROVIDER)).toBe(true);
      expect(await store.find(FLEET, PROVIDER)).toBeNull();
      expect(await store.remove(FLEET, PROVIDER)).toBe(false);
    });

    it('records a release against the row', async () => {
      await store.upsert(makeVaultDoc());
      const after = await store.recordRelease({
        fleetId: FLEET,
        provider: PROVIDER,
        runId: 'run_7',
        at: NOW + 500,
      });
      expect(after?.releaseCount).toBe(1);
      expect(after?.lastReleasedRunId).toBe('run_7');
      expect(after?.lastReleasedAt).toBe(NOW + 500);
    });

    it('returns null when releasing a key that is not there', async () => {
      expect(
        await store.recordRelease({ fleetId: FLEET, provider: PROVIDER, runId: 'r', at: NOW }),
      ).toBeNull();
    });

    /**
     * The assertion that distinguishes `$inc` from a read-modify-write.
     *
     * Eight concurrent releases must total eight. A store that reads
     * `releaseCount`, adds one and writes it back passes every sequential case
     * above and loses releases here — and the count is the evidence half of the
     * disclosure the user accepted, so a lost one is a run that read their key
     * with no record that it did.
     */
    it('counts concurrent releases without losing any', async () => {
      await store.upsert(makeVaultDoc());
      await Promise.all(
        Array.from({ length: 8 }, (_unused, index) =>
          store.recordRelease({
            fleetId: FLEET,
            provider: PROVIDER,
            runId: `run_${index}`,
            at: NOW + index,
          }),
        ),
      );
      expect((await store.find(FLEET, PROVIDER))?.releaseCount).toBe(8);
    });
  });
}
