import { randomUUID } from 'node:crypto';
import {
  NOTICE_CLAIM_LEASE_MS,
  capNoticeError,
  noticeDeathSeverity,
  type DeliveryHealth,
  type LiveActivityContentState,
  type NoticeDeathReason,
} from '@dossier/contract';
import type {
  NewRunNotice,
  QuestionDoc,
  QuestionStore,
  RunActivityNotifier,
  RunDoc,
  RunNotice,
  RunNoticeStore,
  RunNotifier,
  RunStore,
} from '../runs/ports';
import { RevisionConflictError, UNSTORED_REVISION } from '../runs/ports';
import {
  buildStoredNotice,
  tallyDeaths,
  terminalAt,
  type NoticeDeliveryPatch,
} from './run-notice.shape';

/**
 * In-memory run and question stores.
 *
 * Held to the same contract as a persistent one would be. Not a production path
 * (BP §15: hermetic unit tests, no Docker) — but the free tier of this product
 * is a Mac talking to a phone on the same LAN with no server at all, so these
 * are also what `pnpm dev` runs against.
 *
 * Every method filters on `fleetId` rather than assuming the caller did. A store
 * that trusts its caller for the authorisation scope is a store that leaks the
 * first time someone adds a route (CP §4 A01).
 */

function key(fleetId: string, id: string): string {
  return `${fleetId}::${id}`;
}

/**
 * Compare the stored revision, then set — or refuse.
 *
 * Shared by both stores below because the rule is one rule; two copies of it is
 * how the run half and the question half come to disagree about what a stale
 * write does. Returns the error rather than throwing so each caller can reject
 * its own promise without a `try` around a synchronous map access.
 *
 * The stored document is the caller's, cloned, with its revision advanced. The
 * caller's own object is never the one in the map (a caller mutating what it
 * passed would otherwise reach into the store), and the revision it holds is
 * deliberately NOT updated in place: the next write has to come from a read, and
 * a caller silently carrying a fresh revision on a stale document is the exact
 * shape this guards against.
 */
function compareAndSet<T extends { id: string; revision: number }>(
  rows: Map<string, T>,
  rowKey: string,
  doc: T,
  collection: 'run' | 'question',
): T | RevisionConflictError {
  const current = rows.get(rowKey);
  const currentRevision = current?.revision ?? UNSTORED_REVISION;
  if (currentRevision !== doc.revision) {
    return new RevisionConflictError(collection, doc.id, doc.revision);
  }
  const stored = { ...structuredClone(doc), revision: doc.revision + 1 };
  rows.set(rowKey, stored);
  return stored;
}

export class MemoryRunStore implements RunStore {
  private readonly runs = new Map<string, RunDoc>();

  listByFleet(fleetId: string, limit: number): Promise<RunDoc[]> {
    const out = [...this.runs.values()]
      .filter((run) => run.fleetId === fleetId)
      .sort((a, b) => b.startedAt - a.startedAt)
      .slice(0, limit);
    // Cloned, so a caller mutating a returned run cannot reach into the store.
    // The Mongo store would return plain documents; a memory store handing out
    // live references would make a test pass that production would fail.
    return Promise.resolve(out.map((run) => structuredClone(run)));
  }

  find(fleetId: string, runId: string): Promise<RunDoc | null> {
    const found = this.runs.get(key(fleetId, runId)) ?? null;
    return Promise.resolve(found === null ? null : structuredClone(found));
  }

  /**
   * The conditional write, in memory.
   *
   * Trivially atomic here — nothing awaits between the read and the set, so the
   * comparison and the write cannot be interleaved. That is exactly why the rule
   * has to be stated on the port rather than discovered from this
   * implementation: the memory store would behave correctly under an
   * unconditional write too, and the Mongo store would not.
   */
  save(doc: RunDoc): Promise<RunDoc> {
    const stored = compareAndSet(this.runs, key(doc.fleetId, doc.id), doc, 'run');
    return stored instanceof RevisionConflictError
      ? Promise.reject(stored)
      : Promise.resolve(structuredClone(stored));
  }
}
export class MemoryQuestionStore implements QuestionStore {
  private readonly questions = new Map<string, QuestionDoc>();

  open(fleetId: string, runId: string): Promise<QuestionDoc | null> {
    const found =
      [...this.questions.values()]
        .filter((q) => q.fleetId === fleetId && q.runId === runId && q.answeredAt === null)
        .sort((a, b) => a.askedAt - b.askedAt)[0] ?? null;
    return Promise.resolve(found === null ? null : structuredClone(found));
  }

  find(fleetId: string, questionId: string): Promise<QuestionDoc | null> {
    const found = this.questions.get(key(fleetId, questionId)) ?? null;
    return Promise.resolve(found === null ? null : structuredClone(found));
  }

  save(doc: QuestionDoc): Promise<QuestionDoc> {
    const stored = compareAndSet(this.questions, key(doc.fleetId, doc.id), doc, 'question');
    return stored instanceof RevisionConflictError
      ? Promise.reject(stored)
      : Promise.resolve(structuredClone(stored));
  }
}

/**
 * A notifier that records rather than sends.
 *
 * The transports belong to `DOS-widgets` and `DOS-auth-billing`; until they
 * exist the honest behaviour is to record the intent, which is also what makes
 * "the question reached the origin device" assertable in a test.
 *
 * The transport landed (`DOS-push-transport`) and this stayed, because the
 * second half of that sentence is still true and is still the only thing that
 * makes `runs.service.spec.ts` assertable without a network. It is a test double
 * now rather than a binding: `RUN_NOTIFIER` resolves to `DurableRunNotifier` in
 * every configuration, and this is what a suite hands it as a delegate.
 */
export class RecordingRunNotifier implements RunNotifier {
  readonly sent: {
    fleetId: string;
    deviceIds: string[];
    title: string;
    body: string;
    runId: string;
    kind: string;
  }[] = [];

  notify(input: {
    fleetId: string;
    deviceIds: string[];
    title: string;
    body: string;
    runId: string;
    kind: string;
  }): Promise<void> {
    this.sent.push({ ...input, deviceIds: [...input.deviceIds] });
    return Promise.resolve();
  }
}

/**
 * The notice outbox, in memory.
 *
 * Held to the same contract as the Mongo one, and the reason it matters more
 * here than for the run store is that this is what the free tier actually runs:
 * a Mac talking to a phone on the same LAN has no database, and a notice whose
 * first send failed should still be retried in that configuration. What it
 * cannot do is survive a restart — but nor can anything else in this process,
 * and `PersistenceModule` already refuses to boot in production without Mongo.
 *
 * Cloned in and out like its siblings, so neither the caller nor the store can
 * reach into the other.
 */
export class MemoryRunNoticeStore implements RunNoticeStore {
  private readonly notices = new Map<string, RunNotice>();

  append(notice: NewRunNotice): Promise<RunNotice> {
    // Born CLAIMED, not idle. The only caller appends a notice it is about to
    // send, so the row must be leased on arrival — otherwise a drain sweeping
    // between the append and the send finds a due notice and delivers it a
    // second time. An append IS a claim, which is also what keeps the inline
    // path and the drained path from diverging: both hand `settle` a leased
    // row whose attempt is already counted.
    const claim = {
      id: randomUUID(),
      attempts: 1,
      nextAttemptAt: notice.createdAt + NOTICE_CLAIM_LEASE_MS,
      sentAt: null,
      deadAt: null,
      deadReason: null,
      lastError: null,
    } as const;

    const stored = buildStoredNotice(structuredClone(notice), claim);

    // An Activity supersedes rather than stacks: a stale snapshot delivered
    // late is worse than none, and this is the key APNs already collapses on.
    // Discarded rather than buried — it was never delivered and a strictly
    // better row for the same surface has replaced it (ports.ts `append`).
    if (stored.channel === 'activity') {
      for (const [id, existing] of this.notices) {
        if (
          existing.channel === 'activity' &&
          existing.fleetId === stored.fleetId &&
          existing.runId === stored.runId &&
          existing.sentAt === null &&
          existing.deadAt === null
        ) {
          this.notices.delete(id);
        }
      }
    }

    this.notices.set(stored.id, stored);
    return Promise.resolve(structuredClone(stored));
  }

  claimDue(nowMillis: number, limit: number): Promise<RunNotice[]> {
    const due = [...this.notices.values()]
      .filter(
        (n) => n.sentAt === null && n.deadAt === null && n.nextAttemptAt <= nowMillis,
      )
      .sort((a, b) => a.nextAttemptAt - b.nextAttemptAt)
      .slice(0, limit);

    // The lease and the increment together, as one step per row — the Mongo leg
    // does it in one `findOneAndUpdate` and the two must not differ in whether a
    // claimed notice is immediately claimable again.
    const claimed = due.map((notice) => {
      // `Object.assign` onto a clone, not a spread: spreading a discriminated
      // union widens its channel back to the union. Same reason as `patch`.
      const leased: RunNotice = Object.assign(structuredClone(notice), {
        attempts: notice.attempts + 1,
        nextAttemptAt: nowMillis + NOTICE_CLAIM_LEASE_MS,
      });
      this.notices.set(leased.id, leased);
      return structuredClone(leased);
    });
    return Promise.resolve(claimed);
  }

  markSent(id: string, sentAt: number): Promise<void> {
    return this.patch(id, { sentAt });
  }

  reschedule(id: string, nextAttemptAt: number, lastError: string | null): Promise<void> {
    return this.patch(id, { nextAttemptAt, lastError });
  }

  bury(
    id: string,
    deadAt: number,
    reason: NoticeDeathReason,
    lastError: string | null,
  ): Promise<void> {
    return this.patch(id, { deadAt, deadReason: reason, lastError });
  }

  listByFleet(fleetId: string, limit: number): Promise<RunNotice[]> {
    const out = [...this.notices.values()]
      .filter((n) => n.fleetId === fleetId)
      .sort((a, b) => b.createdAt - a.createdAt)
      .slice(0, limit);
    return Promise.resolve(out.map((n) => structuredClone(n)));
  }

  health(input: {
    sinceMillis: number;
    nowMillis: number;
    limit: number;
  }): Promise<DeliveryHealth> {
    const all = [...this.notices.values()];
    const pending = all.filter((n) => n.sentAt === null && n.deadAt === null);

    // Narrowed by construction rather than by a filter TypeScript cannot carry
    // through: a row is only in this list if it has both a `deadAt` in the
    // window and a reason, so nothing downstream needs a fallback.
    const buried = all.flatMap((n) =>
      n.deadAt !== null && n.deadAt >= input.sinceMillis && n.deadReason !== null
        ? [
            {
              channel: n.channel,
              kind: n.kind,
              reason: n.deadReason,
              attempts: n.attempts,
              deadAt: n.deadAt,
              lastError: n.lastError,
            },
          ]
        : [],
    );

    return Promise.resolve({
      readAt: input.nowMillis,
      windowMillis: input.nowMillis - input.sinceMillis,
      pending: pending.length,
      // The one number about the DRAIN rather than about APNs: unsent, unburied
      // and already due is a notice the sweeper has not reached.
      overdue: pending.filter((n) => n.nextAttemptAt <= input.nowMillis).length,
      sent: all.filter((n) => n.sentAt !== null && n.sentAt >= input.sinceMillis).length,
      dead: tallyDeaths(buried.map((n) => ({ channel: n.channel, reason: n.reason, count: 1 }))),
      recent: buried
        .filter((n) => noticeDeathSeverity(n.reason) === 'actionable')
        .sort((a, b) => b.deadAt - a.deadAt)
        .slice(0, input.limit)
        .map((n) => ({ ...n, lastError: capNoticeError(n.lastError) })),
    });
  }

  /**
   * Settled rows whose terminal timestamp is at or before `before`.
   *
   * Eligibility is `terminalAt`, shared with the Mongo leg's `$or`. The ORDER is
   * oldest-**created**-first in both adapters, which is not the same key: Mongo
   * cannot sort on a computed `sentAt ?? deadAt` without an aggregation, and the
   * order only decides which rows an over-limit batch takes first — the rest go
   * on the next sweep either way. Matching the two matters more than picking the
   * more natural key, because the contract suite is only meaningful if both
   * adapters answer a bounded purge identically.
   */
  purgeSettled(before: number, limit: number): Promise<number> {
    const doomed = [...this.notices.values()]
      .filter((n) => {
        const settledAt = terminalAt(n);
        return settledAt !== null && settledAt <= before;
      })
      .sort((a, b) => a.createdAt - b.createdAt)
      .slice(0, limit);

    for (const notice of doomed) this.notices.delete(notice.id);
    return Promise.resolve(doomed.length);
  }

  /** A missing id is a no-op rather than a throw: the Mongo leg's update matches nothing. */
  private patch(id: string, fields: NoticeDeliveryPatch): Promise<void> {
    const found = this.notices.get(id);
    // `Object.assign` onto a clone rather than a spread, because a spread of a
    // discriminated union widens the channel back to the union and the result
    // stops being a `RunNotice`. Only the delivery fields are patchable — the
    // channel-shaped ones are written once, at append.
    if (found !== undefined) this.notices.set(id, Object.assign(structuredClone(found), fields));
    return Promise.resolve();
  }
}

export type RecordedActivityUpdate = {
  fleetId: string;
  runId: string;
  state: LiveActivityContentState;
  event: 'update' | 'end';
  staleAtMillis?: number | null;
  dismissAtMillis?: number | null;
};

/**
 * The same, for the Live Activity.
 *
 * What a test asserts against this is an OUTCOME rather than a call shape: that
 * a run which settled produced an `end` carrying a dismissal, and that a run
 * still going produced an `update` carrying none. Both are properties of the
 * payload, which is why the recorder keeps the whole thing rather than a flag.
 */
export class RecordingActivityNotifier implements RunActivityNotifier {
  readonly updates: RecordedActivityUpdate[] = [];

  update(input: RecordedActivityUpdate): Promise<void> {
    this.updates.push({ ...input, state: { ...input.state } });
    return Promise.resolve();
  }

  /**
   * The most recent push. Throws when there is none, rather than returning
   * undefined: a test asserting on "the push that was sent" when nothing was
   * sent should fail on that fact, not on a property of undefined three lines
   * later.
   */
  get last(): RecordedActivityUpdate {
    const found = this.updates[this.updates.length - 1];
    if (found === undefined) throw new Error('no Live Activity push was recorded');
    return found;
  }
}
