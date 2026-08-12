import { randomUUID } from 'node:crypto';
import { Inject, Injectable, Logger } from '@nestjs/common';
import {
  VAULT_REVOKED_BY_OWNER,
  VAULT_UNCONFIGURED_REASON,
  maskKey,
  providerDescriptor,
  type DepositKeyRequest,
  type ProviderId,
  type VaultEntry,
  type VaultReleaseOutcome,
  type VaultStatusResponse,
} from '@dossier/contract';
import { VAULT_STORE, type VaultDoc, type VaultStore } from './ports';
import { VAULT_RELEASE_LOG, type VaultReleaseLogStore } from './vault-release-log.ports';
import { VAULT_KEYRING, type VaultKeyringPort } from './vault.keyring';
import { newDataKey, openFromVault, sealForVault } from './vault.crypto';

/**
 * The key vault: deposit, revoke, report, and — for the executor alone —
 * release.
 *
 * Every query is scoped by the fleet the credential resolved to, and there is
 * no method that takes a fleet id from the caller (CP §4 A01).
 *
 * ## The one asymmetry worth stating
 *
 * Three of these four methods are reachable from a controller. `release` is
 * not, and must not become so. It is the only path that returns key material,
 * its caller is the thing that executes a cloud run, and the moment it has an
 * HTTP route the product's "no read path returns key material" stops being
 * true of the shapes and starts being true only of somebody's care.
 */
@Injectable()
export class VaultService {
  private readonly logger = new Logger(VaultService.name);

  constructor(
    @Inject(VAULT_STORE) private readonly store: VaultStore,
    @Inject(VAULT_KEYRING) private readonly keyring: VaultKeyringPort,
    @Inject(VAULT_RELEASE_LOG) private readonly releaseLog: VaultReleaseLogStore,
  ) {}

  // ── read ───────────────────────────────────────────────────────────────────

  async statusFor(fleetId: string, now: number): Promise<VaultStatusResponse> {
    const docs = await this.store.listByFleet(fleetId);
    return {
      entries: docs.map(toEntry),
      acceptingDeposits: this.keyring.available,
      // Never blank while `acceptingDeposits` is false: an unexplained refusal
      // is what DESIGN.md §7 forbids for an unavailable runner, and a whole
      // capability being off is the same shape at larger scale.
      unavailableReason: this.keyring.available ? null : VAULT_UNCONFIGURED_REASON,
      now,
    };
  }

  /**
   * Which providers this fleet holds a usable cloud key for, and which were
   * revoked.
   *
   * Two lists rather than one map because they answer different questions for
   * `decideFunding`: the first decides that `held-in-cloud` is the state, the
   * second is a fact that outranks the state entirely.
   */
  async reachabilityFor(
    fleetId: string,
  ): Promise<{ held: ProviderId[]; revoked: ProviderId[] }> {
    const docs = await this.store.listByFleet(fleetId);
    return {
      held: docs.filter((doc) => doc.state === 'held').map((doc) => doc.provider),
      revoked: docs.filter((doc) => doc.state === 'revoked').map((doc) => doc.provider),
    };
  }

  // ── write ──────────────────────────────────────────────────────────────────

  /**
   * Deposit a key, or refuse and store nothing.
   *
   * A depositing caller has already acknowledged the disclosure — the schema
   * would not have parsed otherwise — so what remains here is the one condition
   * the client cannot know: whether this deployment has a key-encryption key at
   * all. With none, the deposit is refused and **nothing is written**, rather
   * than being stored in some weaker form.
   *
   * A deposit over an existing entry replaces it, tombstone included: somebody
   * re-depositing after a revoke is fixing the thing they revoked, and leaving
   * the row `revoked` would refuse their next run for a key they just gave us.
   */
  async deposit(
    fleetId: string,
    provider: ProviderId,
    body: DepositKeyRequest,
    now: number,
  ): Promise<{ ok: true; entry: VaultEntry } | { ok: false; reason: string }> {
    if (!this.keyring.available) return { ok: false, reason: VAULT_UNCONFIGURED_REASON };

    const dek = newDataKey();
    const { kekId, wrapped } = this.keyring.wrap(dek);
    const sealed = sealForVault(body.key, dek, { kekId, fleetId, provider });

    const existing = await this.store.find(fleetId, provider);
    const saved = await this.store.upsert({
      fleetId,
      provider,
      state: 'held',
      sealed,
      wrappedDek: wrapped,
      kekId,
      maskedKey: maskKey(body.key, providerDescriptor(provider).keyPrefix),
      depositedAt: now,
      revokedAt: null,
      revokedReason: null,
      // The release counters survive a re-deposit. They are a record of what
      // happened to this fleet's key for this provider, and resetting them
      // would quietly erase the evidence half of the disclosure.
      lastReleasedAt: existing?.lastReleasedAt ?? null,
      lastReleasedRunId: existing?.lastReleasedRunId ?? null,
      releaseCount: existing?.releaseCount ?? 0,
    });

    return { ok: true, entry: toEntry(saved) };
  }

  /**
   * Revoke a held key, or forget a revoked one.
   *
   * The second call on the same provider is deliberate rather than an
   * accident of idempotency. Revoking destroys the key and leaves a tombstone,
   * because "revoked" is a fact the person needs to see; deleting again forgets
   * the record, which is how they get back to a clean `absent` row — and the
   * refusal message a revoked key produces names that as one of the ways out.
   */
  async revoke(
    fleetId: string,
    provider: ProviderId,
    reason: string | undefined,
    now: number,
  ): Promise<{ outcome: 'revoked' | 'forgotten' | 'absent'; entry: VaultEntry | null }> {
    const existing = await this.store.find(fleetId, provider);
    if (existing === null) return { outcome: 'absent', entry: null };

    if (existing.state === 'revoked') {
      await this.store.remove(fleetId, provider);
      return { outcome: 'forgotten', entry: null };
    }

    const saved = await this.store.upsert({
      ...existing,
      state: 'revoked',
      // Destroying the ciphertext IS the revocation. A tombstone that kept it
      // would leave the key one bug away from being usable again.
      sealed: null,
      wrappedDek: null,
      kekId: null,
      revokedAt: now,
      revokedReason: (reason ?? VAULT_REVOKED_BY_OWNER).slice(0, 200),
    });
    return { outcome: 'revoked', entry: toEntry(saved) };
  }

  // ── the one path that returns key material ─────────────────────────────────

  /**
   * The key, in the clear, for the thing that is about to make a paid call.
   *
   * **No controller exposes this and none may.** It is called by the cloud
   * executor, in-process, with the run it is executing — which is why `runId`
   * is required rather than optional: the release record is the user-facing
   * evidence that the disclosure was honoured, and a release nobody can
   * attribute to a run is not evidence.
   *
   * `executor` is required for the other half of that sentence. Knowing *which
   * run* read a key and not *what did the reading* leaves a log that says a key
   * was read by nothing, and a default here would let the first cloud executor
   * omit it silently. Its signature could only gain a required argument while
   * it still had no production caller, which is why the log was built now
   * rather than after there was something to lose.
   *
   * A revoked key returns `revoked`, distinct from `absent`, so the caller can
   * say which. An entry whose data key will not unwrap returns `unopenable`
   * rather than `absent`: a rotated or lost KEK is an operational fault, and
   * reporting it as "no key set" would send the user to deposit a key they
   * already deposited.
   *
   * **Its production caller does not exist yet.** There is no cloud executor in
   * this repo — the run path returns actions and `DOS-run-host` owns the local
   * host. Shipping the vault without this would make "we can read this key" a
   * claim about the future; shipping it with no caller is the lesser fault and
   * is recorded in the spec rather than left to be discovered.
   *
   * **Every call writes one row to the release log**, whatever it returned —
   * the refusals included, because a burst of `absent` against a provider
   * nobody deposited is something probing the vault, and a log of successes
   * only is blind to exactly the traffic worth seeing
   * (`spec-DOS-vault-history` D1).
   */
  async release(
    fleetId: string,
    provider: ProviderId,
    runId: string,
    executor: string,
    now: number,
  ): Promise<
    | { ok: true; key: string }
    | { ok: false; reason: 'absent' | 'revoked' | 'unopenable' }
  > {
    const note = (outcome: VaultReleaseOutcome): void =>
      this.noteRelease({ fleetId, provider, runId, executor, outcome, at: now });

    const doc = await this.store.find(fleetId, provider);
    if (doc === null) {
      note('absent');
      return { ok: false, reason: 'absent' };
    }
    if (doc.state === 'revoked') {
      note('revoked');
      return { ok: false, reason: 'revoked' };
    }
    if (doc.sealed === null || doc.wrappedDek === null || doc.kekId === null) {
      // Unreachable by construction — a `held` document always carries all
      // three — and reported rather than asserted, because the alternative is
      // a crash on the path that spends money.
      this.logger.error(`vault entry for ${provider} is held but carries no ciphertext`);
      note('unopenable');
      return { ok: false, reason: 'unopenable' };
    }

    const dek = this.keyring.unwrap({ kekId: doc.kekId, wrapped: doc.wrappedDek });
    if (dek === null) {
      note('unopenable');
      return { ok: false, reason: 'unopenable' };
    }

    const opened = openFromVault(doc.sealed, dek, {
      kekId: doc.kekId,
      fleetId,
      provider,
    });
    if (!opened.ok) {
      note('unopenable');
      return { ok: false, reason: 'unopenable' };
    }

    // Recorded before the key is returned, not after. A release the caller then
    // used but that nothing recorded is exactly the gap the record exists to
    // close, and a stamping failure must not be the reason a run is un-audited.
    await this.store.recordRelease({ fleetId, provider, runId, at: now });
    note('released');
    return { ok: true, key: opened.plaintext };
  }

  /**
   * Fire the release-log write and do not wait on it.
   *
   * CP §6.8, and the same shape `AdminService.recordAudit` uses. `release` is
   * the path that lets somebody's research run: a log write that threw — a
   * replica-set election, a full disk — must not be the reason a run fails,
   * because **failing a release fails somebody's research**.
   *
   * The consequence is stated rather than discovered: a release can succeed and
   * go unlogged. That is why the log is not the only evidence — the same call
   * stamps `lastReleasedAt` and `releaseCount` on the vault document
   * transactionally, so a lost row still leaves the counter moving. The log is
   * the detail; the counter is the floor.
   *
   * `void` marks the fire-and-forget as intentional (CP §1: no floating
   * promises). The `.catch` logs the provider and the outcome and **not the
   * fleet, the run or the executor** — a log line about a failure to record who
   * read a key should not become the place that record ends up.
   */
  private noteRelease(record: {
    fleetId: string;
    provider: ProviderId;
    runId: string;
    executor: string;
    outcome: VaultReleaseOutcome;
    at: number;
  }): void {
    void this.releaseLog
      // `randomUUID`, never `Math.random` — CP §4 A02. The id is quoted back to
      // an admin in place of the run id this feature deliberately withholds, so
      // it must not be guessable from a neighbouring row.
      .append({ id: randomUUID(), ...record })
      .catch((error: unknown) => {
        this.logger.error(
          `Release log write failed for ${record.provider} (${record.outcome}): ${
            error instanceof Error ? error.message : 'unknown error'
          }`,
        );
      });
  }
}

/**
 * Strips storage from the wire, written as an explicit mapper.
 *
 * A rest-destructure would let a new field on `VaultDoc` ship to every client
 * silently, and the fields this document holds are ciphertext and a wrapped
 * data key. This is the one place in the repo where that mistake would be
 * worst, so it is the one place written most literally.
 */
function toEntry(doc: VaultDoc): VaultEntry {
  return {
    provider: doc.provider,
    state: doc.state,
    maskedKey: doc.maskedKey,
    depositedAt: doc.depositedAt,
    revokedAt: doc.revokedAt,
    revokedReason: doc.revokedReason,
    lastReleasedAt: doc.lastReleasedAt,
    lastReleasedRunId: doc.lastReleasedRunId,
    releaseCount: doc.releaseCount,
  };
}
