import type { LiveActivityContentState } from '@dossier/contract';
import type {
  QuestionDoc,
  QuestionStore,
  RunActivityNotifier,
  RunDoc,
  RunNotifier,
  RunStore,
} from '../runs/ports';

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

  upsert(doc: RunDoc): Promise<RunDoc> {
    const stored = structuredClone(doc);
    this.runs.set(key(doc.fleetId, doc.id), stored);
    return Promise.resolve(structuredClone(stored));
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

  upsert(doc: QuestionDoc): Promise<QuestionDoc> {
    const stored = structuredClone(doc);
    this.questions.set(key(doc.fleetId, doc.id), stored);
    return Promise.resolve(structuredClone(stored));
  }
}

/**
 * A notifier that records rather than sends.
 *
 * The transports belong to `DOS-widgets` and `DOS-auth-billing`; until they
 * exist the honest behaviour is to record the intent, which is also what makes
 * "the question reached the origin device" assertable in a test.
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
