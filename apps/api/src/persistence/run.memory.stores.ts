import type { QuestionDoc, QuestionStore, RunDoc, RunNotifier, RunStore } from '../runs/ports';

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
