import type { ClarifyingQuestion, LiveActivityContentState, Run, RunState } from '@dossier/contract';

/**
 * The run storage ports.
 *
 * Same reasoning as the pairing and budgets ports: the rules are pure and live
 * in `@dossier/contract`, so what is left here is orchestration plus
 * persistence, and persistence enters through an interface because the
 * correctness this feature turns on is only testable if a test can drive it.
 *
 * For runs that correctness is specifically: **a run must never be reported
 * done while a member is unaccounted for**, and **a question must reach whoever
 * started the run**. Both are outcomes rather than call shapes, so a mocked
 * model would assert the wrong thing.
 */

export const RUN_STORE = Symbol('RunStore');
export const QUESTION_STORE = Symbol('QuestionStore');
export const RUN_NOTIFIER = Symbol('RunNotifier');
export const RUN_ACTIVITY_NOTIFIER = Symbol('RunActivityNotifier');

export type RunDoc = Run & {
  /** The authorisation scope for every query, taken from the credential. */
  fleetId: string;
};

export interface RunStore {
  listByFleet(fleetId: string, limit: number): Promise<RunDoc[]>;
  find(fleetId: string, runId: string): Promise<RunDoc | null>;
  /** Upsert on `{ fleetId, id }`. */
  upsert(doc: RunDoc): Promise<RunDoc>;
}

export type QuestionDoc = ClarifyingQuestion & {
  fleetId: string;
  /** Which devices it was delivered to, and which of them is the origin. */
  deliveredTo: { deviceId: string; deviceName: string; isOrigin: boolean }[];
};

export interface QuestionStore {
  open(fleetId: string, runId: string): Promise<QuestionDoc | null>;
  find(fleetId: string, questionId: string): Promise<QuestionDoc | null>;
  upsert(doc: QuestionDoc): Promise<QuestionDoc>;
}

/**
 * Where a notice goes out.
 *
 * `DOS-widgets` and `DOS-auth-billing` own the transports; this feature owns
 * deciding what is sent and to whom, so the port is narrow on purpose. A
 * failure to notify must never fail the run — losing a report because a push
 * did not go out would be a strange inversion of what matters.
 */
export interface RunNotifier {
  notify(input: {
    fleetId: string;
    deviceIds: string[];
    title: string;
    body: string;
    runId: string;
    kind: string;
  }): Promise<void>;
}

/**
 * Where a run's Live Activity is driven from.
 *
 * A **second** port rather than a widened `RunNotifier`, and the reason is that
 * the two address different things. A notice is addressed to devices and says
 * two strings; an Activity is addressed to a RUN and carries the whole content
 * state its widget renders. Folding the second into the first would give one
 * port two shapes and force every caller of the simple one to know about the
 * complicated one.
 *
 * The narrowness is the same promise the notifier makes: this decides nothing
 * about run state. It receives a state that was already decided and puts it on
 * the wire.
 */
export interface RunActivityNotifier {
  update(input: {
    fleetId: string;
    runId: string;
    state: LiveActivityContentState;
    /** `end` is terminal and carries a dismissal. Never `start` — only the phone starts one. */
    event: 'update' | 'end';
    /** Epoch millis after which iOS dims a live Activity. Null on an end. */
    staleAtMillis?: number | null;
    /** Epoch millis at which an ended Activity leaves the screen. */
    dismissAtMillis?: number | null;
  }): Promise<void>;
}

/** How many runs a fleet read returns. Bounded, per CP §6.14's hot-path rule. */
export const MAX_RUNS_RETURNED = 100;

/** Terminal states, so a caller cannot reopen a settled run. */
export const TERMINAL_RUN_STATES: ReadonlySet<RunState> = new Set<RunState>([
  'done',
  'failed',
  'cancelled',
  'stalled',
]);
