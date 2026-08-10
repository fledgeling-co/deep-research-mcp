import type { AdminAuditEntry, AdminSubject, SuspensionRecord } from '@dossier/contract';

/**
 * The admin storage ports.
 *
 * Same reasoning as every other port in this app: the rules are pure and live
 * in `@dossier/contract`, so what remains is orchestration plus persistence,
 * and persistence enters through an interface because the correctness this
 * feature turns on is only testable if a test can drive the store.
 *
 * For the console that correctness is specifically: **suspending twice is one
 * suspension, reinstating deletes rather than flags, and an audit write that
 * fails does not take the operation down with it.** None of those are testable
 * against a mocked Mongoose model.
 */

export const SUSPENSION_STORE = Symbol('SuspensionStore');
export const AUDIT_LOG_STORE = Symbol('AuditLogStore');

export interface SuspensionStore {
  find(subject: AdminSubject): Promise<SuspensionRecord | null>;

  /**
   * Several subjects in one round trip.
   *
   * A fleet's answer needs its own row **and** its account's, and the cloud
   * decision is on the hot path of every dispatch. Two awaited `find`s per
   * dispatch is the repeated-lookup shape CP §6.14 names; this is one query.
   */
  findMany(subjects: readonly AdminSubject[]): Promise<SuspensionRecord[]>;

  /**
   * Place or replace the hold. **Idempotent on the subject** — upsert against a
   * unique index, not `findOne` then `create` (CP §6.3).
   *
   * Re-suspending an already-suspended subject overwrites the reason and the
   * actor, because the second admin's reason is the current one; the first is
   * not lost, it is in the audit log.
   */
  suspend(record: SuspensionRecord): Promise<SuspensionRecord>;

  /**
   * Lift the hold by **deleting** the row.
   *
   * Not a `suspended: false` flag. A flag is a state some future query forgets
   * to filter on, and the failure mode of that mistake is refusing cloud runs
   * to a paying customer who was reinstated weeks ago. Returns whether a row
   * existed, so the caller can record an accurate before-snapshot.
   */
  reinstate(subject: AdminSubject): Promise<boolean>;

  /** Every live hold, newest first. The console's standing list. */
  list(limit: number): Promise<SuspensionRecord[]>;
}

export interface AuditLogStore {
  record(entry: AdminAuditEntry): Promise<void>;

  /** Newest first, across every subject. */
  recent(limit: number): Promise<AdminAuditEntry[]>;

  /** Newest first, one subject. */
  forSubject(subject: AdminSubject, limit: number): Promise<AdminAuditEntry[]>;
}

/** Bounded reads, per CP §6.14's hot-path rule. */
export const MAX_AUDIT_RETURNED = 50;
export const MAX_LEDGER_RETURNED = 10;
export const MAX_SUSPENSIONS_RETURNED = 50;
/**
 * The tenancy history grows without bound by design — a fleet can be attached
 * and released as often as anybody likes, and every one of those really
 * happened. So the console reads the newest few rather than all of them.
 */
export const MAX_TENANCIES_RETURNED = 20;
