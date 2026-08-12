import { randomBytes } from 'node:crypto';
import {
  VAULT_DISCLOSURE_VERSION,
  VAULT_REVOKED_BY_OWNER,
  VAULT_UNCONFIGURED_REASON,
} from '@dossier/contract';
import { MemoryVaultStore } from '../persistence/vault.memory.store';
import { MemoryVaultReleaseLogStore } from '../persistence/vault-release-log.memory.store';
import { VaultService } from './vault.service';
import { EnvVaultKeyring } from './vault.keyring';
import { b64u, VAULT_DEK_BYTES } from './vault.crypto';

/**
 * The vault, driven through the real in-memory store and the real keyring
 * rather than mocks, so what is asserted is the outcome rather than the calls.
 *
 * Acceptance under test: A1 (only an explicit disclosed deposit produces a held
 * key), A3 (a revoked key is refused), A5 (no KEK means no deposit and nothing
 * stored), A6 (no read path returns key material), A8 (revoked is not absent).
 */

const FLEET = 'fleet-1';
const OTHER = 'fleet-2';
const NOW = Date.UTC(2026, 7, 15, 3, 0, 0);
const KEY = 'AIzaSyPretendThisIsARealGeminiKey';
const EXECUTOR = 'cloud-executor@sandbox-7';
const DEPOSIT = { key: KEY, acknowledgedDisclosure: VAULT_DISCLOSURE_VERSION } as const;

// `null` means no KEK. A default parameter swallows an explicitly-passed
// `undefined`, so `harness(undefined)` returns the CONFIGURED keyring — which is
// exactly how the first version of the unconfigured cases below passed while
// asserting the opposite of what they claimed.
function harness(kek: string | null = b64u(randomBytes(VAULT_DEK_BYTES))) {
  const store = new MemoryVaultStore();
  const keyring = new EnvVaultKeyring(kek);
  const releaseLog = new MemoryVaultReleaseLogStore();
  return { store, keyring, releaseLog, service: new VaultService(store, keyring, releaseLog) };
}

describe('depositing', () => {
  it('produces a held key, and that is the only thing that does', async () => {
    const { service } = harness();
    expect((await service.statusFor(FLEET, NOW)).entries).toEqual([]);

    const result = await service.deposit(FLEET, 'gemini', DEPOSIT, NOW);
    expect(result.ok).toBe(true);

    const status = await service.statusFor(FLEET, NOW);
    expect(status.entries).toHaveLength(1);
    expect(status.entries[0]?.state).toBe('held');
    expect(status.entries[0]?.depositedAt).toBe(NOW);
  });

  it('masks the key and never returns it from any read path', async () => {
    const { service, store } = harness();
    await service.deposit(FLEET, 'gemini', DEPOSIT, NOW);

    // A6, as a literal check on everything a client can reach. The type has no
    // plaintext field; this asserts the value too, because a mapper is what
    // stands between the document and the wire and mappers get edited.
    const status = await service.statusFor(FLEET, NOW);
    expect(JSON.stringify(status)).not.toContain(KEY);
    expect(JSON.stringify(status)).not.toContain('AIzaSy');
    expect(status.entries[0]?.maskedKey).toMatch(/•/);
    expect(status.entries[0]?.maskedKey).toContain(KEY.slice(-4));

    // And what was persisted: ciphertext and a wrapped data key, nothing else.
    const doc = await store.find(FLEET, 'gemini');
    expect(JSON.stringify(doc)).not.toContain(KEY);
    expect(doc?.sealed).not.toBeNull();
    expect(doc?.wrappedDek).not.toBeNull();
  });

  it('scopes by fleet — one fleet’s deposit is invisible to another', async () => {
    const { service } = harness();
    await service.deposit(FLEET, 'gemini', DEPOSIT, NOW);
    expect((await service.statusFor(OTHER, NOW)).entries).toEqual([]);
  });

  it('replaces a revoked entry, tombstone and all', async () => {
    // Somebody re-depositing after a revoke is fixing the thing they revoked.
    // Leaving the row `revoked` would refuse their next run for a key they had
    // just given us.
    const { service } = harness();
    await service.deposit(FLEET, 'gemini', DEPOSIT, NOW);
    await service.revoke(FLEET, 'gemini', undefined, NOW + 1);
    await service.deposit(FLEET, 'gemini', DEPOSIT, NOW + 2);

    const entry = (await service.statusFor(FLEET, NOW)).entries[0];
    expect(entry?.state).toBe('held');
    expect(entry?.revokedAt).toBeNull();
    expect(entry?.revokedReason).toBeNull();
  });

  it('keeps the release record across a re-deposit', async () => {
    // The counters are a record of what happened to this fleet's key for this
    // provider. Resetting them on re-deposit would quietly erase the evidence
    // half of the disclosure.
    const { service } = harness();
    await service.deposit(FLEET, 'gemini', DEPOSIT, NOW);
    await service.release(FLEET, 'gemini', 'run_1', EXECUTOR, NOW + 1);
    await service.deposit(FLEET, 'gemini', DEPOSIT, NOW + 2);

    const entry = (await service.statusFor(FLEET, NOW)).entries[0];
    expect(entry?.releaseCount).toBe(1);
    expect(entry?.lastReleasedRunId).toBe('run_1');
  });
});

describe('a deployment with no key-encryption key', () => {
  it('refuses the deposit and stores nothing', async () => {
    const { service, store } = harness(null);
    const result = await service.deposit(FLEET, 'gemini', DEPOSIT, NOW);

    expect(result.ok).toBe(false);
    if (result.ok) throw new Error('unreachable');
    expect(result.reason).toBe(VAULT_UNCONFIGURED_REASON);
    // Nothing stored — not the key, not a placeholder row, not a weaker form.
    expect(await store.find(FLEET, 'gemini')).toBeNull();
  });

  it('says so in the status, with a reason rather than a silent false', async () => {
    const { service } = harness(null);
    const status = await service.statusFor(FLEET, NOW);
    expect(status.acceptingDeposits).toBe(false);
    expect(status.unavailableReason).toBe(VAULT_UNCONFIGURED_REASON);
  });

  it('NEGATIVE CONTROL: a configured deployment accepts and says so', async () => {
    // Without this, every assertion above would pass against a service that
    // refused unconditionally.
    const { service } = harness();
    const status = await service.statusFor(FLEET, NOW);
    expect(status.acceptingDeposits).toBe(true);
    expect(status.unavailableReason).toBeNull();
    expect((await service.deposit(FLEET, 'gemini', DEPOSIT, NOW)).ok).toBe(true);
  });
});

describe('revoking', () => {
  it('destroys the ciphertext and leaves a tombstone', async () => {
    const { service, store } = harness();
    await service.deposit(FLEET, 'gemini', DEPOSIT, NOW);

    const result = await service.revoke(FLEET, 'gemini', undefined, NOW + 1);
    expect(result.outcome).toBe('revoked');

    const doc = await store.find(FLEET, 'gemini');
    // Destroying the ciphertext IS the revocation. A tombstone that kept it
    // would leave the key one bug away from being usable again.
    expect(doc?.sealed).toBeNull();
    expect(doc?.wrappedDek).toBeNull();
    expect(doc?.kekId).toBeNull();
    expect(doc?.state).toBe('revoked');
    expect(doc?.revokedAt).toBe(NOW + 1);
    expect(doc?.revokedReason).toBe(VAULT_REVOKED_BY_OWNER);
  });

  it('never renders as "no key set" — A8', async () => {
    const { service } = harness();
    await service.deposit(FLEET, 'gemini', DEPOSIT, NOW);
    await service.revoke(FLEET, 'gemini', undefined, NOW + 1);

    const entries = (await service.statusFor(FLEET, NOW)).entries;
    expect(entries).toHaveLength(1);
    expect(entries[0]?.state).toBe('revoked');
    // A revoked key that disappeared from the list would tell somebody who
    // deliberately revoked it that nothing happened.
    expect(entries[0]?.state).not.toBe('absent');
  });

  it('forgets the record on a second call, which is how a row gets clean again', async () => {
    const { service } = harness();
    await service.deposit(FLEET, 'gemini', DEPOSIT, NOW);
    await service.revoke(FLEET, 'gemini', undefined, NOW + 1);

    const second = await service.revoke(FLEET, 'gemini', undefined, NOW + 2);
    expect(second.outcome).toBe('forgotten');
    expect((await service.statusFor(FLEET, NOW)).entries).toEqual([]);
  });

  it('reports absent for a provider that was never deposited', async () => {
    const { service } = harness();
    expect((await service.revoke(FLEET, 'openai', undefined, NOW)).outcome).toBe('absent');
  });

  it('records a stated reason, bounded', async () => {
    const { service } = harness();
    await service.deposit(FLEET, 'gemini', DEPOSIT, NOW);
    await service.revoke(FLEET, 'gemini', 'x'.repeat(500), NOW + 1);
    const entry = (await service.statusFor(FLEET, NOW)).entries[0];
    expect(entry?.revokedReason).toHaveLength(200);
  });
});

describe('releasing — the one path that returns a key', () => {
  it('returns the key it was given', async () => {
    const { service } = harness();
    await service.deposit(FLEET, 'gemini', DEPOSIT, NOW);

    const released = await service.release(FLEET, 'gemini', 'run_1', EXECUTOR, NOW + 1);
    expect(released.ok).toBe(true);
    if (!released.ok) throw new Error('unreachable');
    expect(released.key).toBe(KEY);
  });

  it('stamps the release so the disclosure is checkable', async () => {
    const { service } = harness();
    await service.deposit(FLEET, 'gemini', DEPOSIT, NOW);
    await service.release(FLEET, 'gemini', 'run_1', EXECUTOR, NOW + 1);
    await service.release(FLEET, 'gemini', 'run_2', EXECUTOR, NOW + 2);

    const entry = (await service.statusFor(FLEET, NOW)).entries[0];
    expect(entry?.releaseCount).toBe(2);
    expect(entry?.lastReleasedAt).toBe(NOW + 2);
    expect(entry?.lastReleasedRunId).toBe('run_2');
  });

  it('refuses a revoked key, distinctly from an absent one — A3', async () => {
    const { service } = harness();
    await service.deposit(FLEET, 'gemini', DEPOSIT, NOW);
    await service.revoke(FLEET, 'gemini', undefined, NOW + 1);

    const released = await service.release(FLEET, 'gemini', 'run_1', EXECUTOR, NOW + 2);
    expect(released.ok).toBe(false);
    if (released.ok) throw new Error('unreachable');
    // Distinct reasons, because "you revoked this" and "you never added one"
    // send a person to two different places.
    expect(released.reason).toBe('revoked');
    expect((await service.release(FLEET, 'openai', 'run_1', EXECUTOR, NOW)).ok).toBe(false);
    const absent = await service.release(FLEET, 'openai', 'run_1', EXECUTOR, NOW);
    if (absent.ok) throw new Error('unreachable');
    expect(absent.reason).toBe('absent');
  });

  it('will not release another fleet’s key', async () => {
    const { service } = harness();
    await service.deposit(FLEET, 'gemini', DEPOSIT, NOW);
    const released = await service.release(OTHER, 'gemini', 'run_1', EXECUTOR, NOW + 1);
    expect(released.ok).toBe(false);
  });

  it('reports unopenable rather than absent when the KEK cannot unwrap', async () => {
    // A rotated or lost KEK is an operational fault. Reporting it as "no key
    // set" would send the user to deposit a key they already deposited, and the
    // real problem would stay invisible.
    const store = new MemoryVaultStore();
    const log = new MemoryVaultReleaseLogStore();
    const depositing = new VaultService(store, new EnvVaultKeyring(b64u(randomBytes(32))), log);
    await depositing.deposit(FLEET, 'gemini', DEPOSIT, NOW);

    const releasing = new VaultService(store, new EnvVaultKeyring(b64u(randomBytes(32))), log);
    const released = await releasing.release(FLEET, 'gemini', 'run_1', EXECUTOR, NOW + 1);
    expect(released.ok).toBe(false);
    if (released.ok) throw new Error('unreachable');
    expect(released.reason).toBe('unopenable');
  });
});

describe('reachability, as the funding rule consumes it', () => {
  it('separates held from revoked, because they are different facts', async () => {
    const { service } = harness();
    await service.deposit(FLEET, 'gemini', DEPOSIT, NOW);
    await service.deposit(FLEET, 'openai', DEPOSIT, NOW);
    await service.revoke(FLEET, 'openai', undefined, NOW + 1);

    const reach = await service.reachabilityFor(FLEET);
    expect(reach.held).toEqual(['gemini']);
    expect(reach.revoked).toEqual(['openai']);
  });

  it('reports nothing for a fleet with no vault entries', async () => {
    const { service } = harness();
    expect(await service.reachabilityFor(FLEET)).toEqual({ held: [], revoked: [] });
  });
});

/**
 * The release log — `spec-DOS-vault-history` A1, A2 and A4.
 *
 * `lastReleasedAt` and `releaseCount` are last-write-wins and answer *was this
 * key used, and when*. These assert the thing they cannot: one row per attempt,
 * kept, attributed, and never able to fail the release that produced it.
 */
describe('the release log', () => {
  const read = (log: MemoryVaultReleaseLogStore) =>
    log.forKey({ fleetId: FLEET, provider: 'gemini', limit: 50 });

  it('writes one row per release, attributed to the executor and the run', async () => {
    const { service, releaseLog } = harness();
    await service.deposit(FLEET, 'gemini', DEPOSIT, NOW);
    await service.release(FLEET, 'gemini', 'run_1', EXECUTOR, NOW + 1);
    await service.release(FLEET, 'gemini', 'run_2', 'another-executor', NOW + 2);

    const rows = await read(releaseLog);
    expect(rows).toHaveLength(2);
    expect(rows.map((r) => [r.runId, r.executor, r.outcome])).toEqual([
      ['run_2', 'another-executor', 'released'],
      ['run_1', EXECUTOR, 'released'],
    ]);
    // The id is the log's own and is not derived from anything a neighbouring
    // row would let you guess — it stands in for the run id the admin surface
    // deliberately withholds.
    expect(new Set(rows.map((r) => r.id)).size).toBe(2);
  });

  it('never writes a key, or a fragment of one, into the log', async () => {
    const { service, releaseLog } = harness();
    await service.deposit(FLEET, 'gemini', DEPOSIT, NOW);
    await service.release(FLEET, 'gemini', 'run_1', EXECUTOR, NOW + 1);

    const serialised = JSON.stringify(await read(releaseLog));
    expect(serialised).not.toContain(KEY);
    expect(serialised).not.toContain('AIzaSy');
    // Not vacuously — there IS a row that could have carried one.
    expect(serialised).toContain('run_1');
  });

  /**
   * The half `releaseCount` cannot record.
   *
   * A refusal never reaches `recordRelease`, so before this log a caller could
   * hammer `release` against a provider nobody had deposited and leave no trace
   * at all. That is the traffic a compromise looks like.
   */
  it('records a refusal, which the counter never sees', async () => {
    const { service, releaseLog, store } = harness();

    // absent — nothing was ever deposited.
    await service.release(FLEET, 'gemini', 'probe_1', EXECUTOR, NOW);
    // revoked — deposited, then revoked.
    await service.deposit(FLEET, 'gemini', DEPOSIT, NOW + 1);
    await service.revoke(FLEET, 'gemini', undefined, NOW + 2);
    await service.release(FLEET, 'gemini', 'probe_2', EXECUTOR, NOW + 3);

    const rows = await read(releaseLog);
    expect(rows.map((r) => r.outcome)).toEqual(['revoked', 'absent']);
    // And the counter it does NOT move, which is why the log is needed.
    expect((await store.find(FLEET, 'gemini'))?.releaseCount).toBe(0);
  });

  it('records unopenable when the KEK cannot unwrap', async () => {
    const store = new MemoryVaultStore();
    const log = new MemoryVaultReleaseLogStore();
    const depositing = new VaultService(store, new EnvVaultKeyring(b64u(randomBytes(32))), log);
    await depositing.deposit(FLEET, 'gemini', DEPOSIT, NOW);

    const releasing = new VaultService(store, new EnvVaultKeyring(b64u(randomBytes(32))), log);
    await releasing.release(FLEET, 'gemini', 'run_1', EXECUTOR, NOW + 1);

    const rows = await log.forKey({ fleetId: FLEET, provider: 'gemini', limit: 50 });
    expect(rows.map((r) => r.outcome)).toEqual(['unopenable']);
  });

  /**
   * A4 — CP §6.8, with the negative control that makes it mean something.
   *
   * Failing a release because the log was briefly unavailable fails somebody's
   * research to protect a record *of* somebody's research. Without the control
   * below, this whole block would pass against a service that never wrote a row
   * at all.
   */
  describe('when the log is unavailable', () => {
    class ThrowingLog extends MemoryVaultReleaseLogStore {
      override append(): Promise<void> {
        return Promise.reject(new Error('replica set election in progress'));
      }
    }

    it('still releases the key', async () => {
      const store = new MemoryVaultStore();
      const keyring = new EnvVaultKeyring(b64u(randomBytes(VAULT_DEK_BYTES)));
      const service = new VaultService(store, keyring, new ThrowingLog());
      await service.deposit(FLEET, 'gemini', DEPOSIT, NOW);

      const released = await service.release(FLEET, 'gemini', 'run_1', EXECUTOR, NOW + 1);
      expect(released.ok).toBe(true);
      if (!released.ok) throw new Error('unreachable');
      expect(released.key).toBe(KEY);
      // The floor still moves: the counter is stamped transactionally by the
      // same call, so a lost row does not make the release invisible.
      expect((await store.find(FLEET, 'gemini'))?.releaseCount).toBe(1);
    });

    it('NEGATIVE CONTROL: a working log does record, so the case above is not vacuous', async () => {
      const { service, releaseLog } = harness();
      await service.deposit(FLEET, 'gemini', DEPOSIT, NOW);
      await service.release(FLEET, 'gemini', 'run_1', EXECUTOR, NOW + 1);
      expect(await read(releaseLog)).toHaveLength(1);
    });
  });
});
