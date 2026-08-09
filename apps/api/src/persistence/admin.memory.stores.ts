import type { AdminAuditEntry, AdminSubject, SuspensionRecord } from '@dossier/contract';
import { subjectKey } from '@dossier/contract';
import type { AuditLogStore, SuspensionStore } from '../admin/ports';

/**
 * The in-memory admin stores.
 *
 * Held to the same contract as the Mongo ones — `suspend` really is idempotent
 * on the subject, `reinstate` really deletes, and `findMany` really answers
 * several subjects at once — so a test that suspends twice, or that checks a
 * fleet against its account's hold, exercises the guarantee production relies
 * on rather than a weaker stand-in that always passes.
 *
 * Not a production path (BP §15: hermetic unit tests, no Docker).
 */

export class MemorySuspensionStore implements SuspensionStore {
  private readonly rows = new Map<string, SuspensionRecord>();

  find(subject: AdminSubject): Promise<SuspensionRecord | null> {
    const found = this.rows.get(subjectKey(subject));
    return Promise.resolve(found === undefined ? null : { ...found });
  }

  findMany(subjects: readonly AdminSubject[]): Promise<SuspensionRecord[]> {
    const found: SuspensionRecord[] = [];
    for (const subject of subjects) {
      const row = this.rows.get(subjectKey(subject));
      if (row !== undefined) found.push({ ...row });
    }
    return Promise.resolve(found);
  }

  suspend(record: SuspensionRecord): Promise<SuspensionRecord> {
    const stored = { ...record };
    this.rows.set(subjectKey({ kind: record.subjectKind, id: record.subjectId }), stored);
    return Promise.resolve({ ...stored });
  }

  reinstate(subject: AdminSubject): Promise<boolean> {
    return Promise.resolve(this.rows.delete(subjectKey(subject)));
  }

  list(limit: number): Promise<SuspensionRecord[]> {
    return Promise.resolve(
      [...this.rows.values()]
        .sort((left, right) => right.suspendedAt - left.suspendedAt)
        .slice(0, limit)
        .map((row) => ({ ...row })),
    );
  }
}

export class MemoryAuditLogStore implements AuditLogStore {
  private readonly rows: AdminAuditEntry[] = [];
  /** Set by a test to prove an audit failure does not fail the operation. */
  failNext = false;

  record(entry: AdminAuditEntry): Promise<void> {
    if (this.failNext) {
      this.failNext = false;
      return Promise.reject(new Error('audit store unavailable'));
    }
    // Idempotent on the id, matching `MongoAuditLogStore`, which upserts with
    // `$setOnInsert` against a unique index rather than inserting.
    //
    // The direction of this correction is worth recording. Everywhere else in
    // `DOS-e2e-hardening` the memory store was right and the Mongo one had
    // drifted; here it is the reverse. The guarantee is stated in the Mongo
    // adapter and is a real one — an audit write is void-fired by the service,
    // so nothing is waiting to catch a duplicate-key error, and a retry must
    // add a line to the log rather than an unhandled rejection to the process.
    // The memory twin appended a second copy, so a test written against it
    // would have encoded double-logging as correct.
    if (this.rows.some((row) => row.id === entry.id)) return Promise.resolve();
    this.rows.push({ ...entry });
    return Promise.resolve();
  }

  recent(limit: number): Promise<AdminAuditEntry[]> {
    return Promise.resolve(this.sorted().slice(0, limit));
  }

  forSubject(subject: AdminSubject, limit: number): Promise<AdminAuditEntry[]> {
    return Promise.resolve(
      this.sorted()
        .filter((row) => row.subjectKind === subject.kind && row.subjectId === subject.id)
        .slice(0, limit),
    );
  }

  /** Newest first, with the id as the tie-break so the order is total. */
  private sorted(): AdminAuditEntry[] {
    return [...this.rows]
      .sort((left, right) => right.at - left.at || right.id.localeCompare(left.id))
      .map((row) => ({ ...row }));
  }
}
