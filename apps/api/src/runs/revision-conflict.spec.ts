import type { RunDoc, RunStore } from './ports';
import { RecordingActivityNotifier } from '../persistence/run.memory.stores';
import { RevisionConflictError, UNSTORED_REVISION } from './ports';
import { RevisionConflictFilter } from './revision-conflict.filter';
import { RunsController } from './runs.controller';
import { RunsService } from './runs.service';

/**
 * What happens to a caller that loses the race.
 *
 * `run.stores.contract.ts` asserts the store refuses a stale write. This asserts
 * the two things that have to be true ABOVE the store for that refusal to be an
 * improvement rather than a new way to fail:
 *
 * 1. a conflict that clears on the next read is invisible to the caller — the
 *    service re-reads and re-applies, so ordinary contention does not surface;
 * 2. a conflict that never clears is RAISED, not swallowed and not looped on for
 *    ever, and the route turns it into a 409.
 *
 * Without (1) this feature would trade a silent lost update for a noisy flaky
 * endpoint. Without (2) it would trade one for a hang.
 */

const FLEET = 'fleet-1';
const NOW = 1_700_000_000_000;

function runDoc(overrides: Partial<RunDoc> = {}): RunDoc {
  return {
    fleetId: FLEET,
    id: 'run_1',
    title: 'Vector database memory claims',
    summary: null,
    question: 'Which vector databases claim 10M vectors in memory?',
    state: 'running',
    tier: 'fast',
    targetId: 'device-mac-1',
    targetName: 'Studio Mac',
    originDeviceId: 'device-mac-1',
    startedAt: NOW,
    finishedAt: null,
    lastProgressAt: NOW,
    members: [],
    estimate: { lowUsd: 1, highUsd: 3 },
    reason: null,
    reportSlug: null,
    revision: 1,
    ...overrides,
  };
}

/**
 * A store that keeps losing the race for a while, then stops.
 *
 * Every refused write also advances the stored revision, because that is what a
 * conflict MEANS — somebody else got there — and a stub that refused without
 * moving would let a service pass by retrying the identical document.
 */
class ContendedRunStore implements RunStore {
  reads = 0;
  private doc: RunDoc;

  constructor(private readonly conflicts: number) {
    this.doc = runDoc();
  }

  listByFleet(): Promise<RunDoc[]> {
    return Promise.resolve([structuredClone(this.doc)]);
  }

  find(): Promise<RunDoc | null> {
    this.reads += 1;
    return Promise.resolve(structuredClone(this.doc));
  }

  save(doc: RunDoc): Promise<RunDoc> {
    if (this.reads <= this.conflicts) {
      this.doc = { ...this.doc, revision: this.doc.revision + 1 };
      return Promise.reject(new RevisionConflictError('run', doc.id, doc.revision));
    }
    this.doc = { ...doc, revision: doc.revision + 1 };
    return Promise.resolve(structuredClone(this.doc));
  }
}

/**
 * `cancel` is the narrowest read-modify-write on the service — it reads the run
 * and writes it, touching no other collaborator — so the retry is testable
 * without standing up devices, budgets, credits and the vault.
 *
 * The Live Activity notifier is real rather than null because a cancel that
 * WINS announces, and a stub that could not take the announcement would make the
 * winning path untestable — which is the path this is about.
 */
function serviceWith(runs: RunStore): RunsService {
  return new RunsService(
    runs,
    null as never,
    null as never,
    new RecordingActivityNotifier(),
    null as never,
    null as never,
    null as never,
  );
}

describe('losing the race', () => {
  it('re-reads and re-applies, so ordinary contention never reaches the caller', async () => {
    const runs = new ContendedRunStore(1);
    const cancelled = await serviceWith(runs).cancel(FLEET, 'run_1', NOW + 1_000);

    expect(cancelled?.state).toBe('cancelled');
    expect(cancelled?.reason).toBe('Stopped.');
    // It read twice: once to lose, once to win. A service that applied its first
    // decision to the second write would have read once.
    expect(runs.reads).toBe(2);
  });

  it('raises rather than swallowing when the conflict never clears', async () => {
    const runs = new ContendedRunStore(Number.MAX_SAFE_INTEGER);

    await expect(serviceWith(runs).cancel(FLEET, 'run_1', NOW + 1_000)).rejects.toThrow(
      RevisionConflictError,
    );

    // Bounded. A loop that kept re-reading would hold the request open for ever,
    // which is a worse failure than the one this feature removed.
    expect(runs.reads).toBeGreaterThan(1);
    expect(runs.reads).toBeLessThan(20);
  });

  it('leaves a run that is not there as a miss rather than a conflict', async () => {
    const missing: RunStore = {
      listByFleet: () => Promise.resolve([]),
      find: () => Promise.resolve(null),
      save: () => Promise.reject(new Error('save must not be reached')),
    };

    await expect(serviceWith(missing).cancel(FLEET, 'run_1', NOW)).resolves.toBeNull();
  });

  it('does not retry a run it has already settled', async () => {
    const settled: RunStore = {
      listByFleet: () => Promise.resolve([]),
      find: () => Promise.resolve(runDoc({ state: 'done', finishedAt: NOW })),
      save: () => Promise.reject(new Error('a settled run must not be written')),
    };

    const run = await serviceWith(settled).cancel(FLEET, 'run_1', NOW + 1_000);
    expect(run?.state).toBe('done');
  });
});

describe('the conflict a client sees', () => {
  /**
   * Asserted on Nest's own metadata rather than by issuing a request, matching
   * `evidence.guards.spec.ts`: the defect is "the decorator is not there", and
   * this repo has no HTTP harness to find that out the long way.
   */
  it('declares the conflict filter on the runs controller', () => {
    // Nest's own key for a class-level `@UseFilters(...)`. It is
    // `__exceptionFilters__`, NOT the `__filters__` this test first guessed —
    // and the guess produced an empty array rather than an error, which is how
    // a metadata assertion quietly stops asserting anything.
    const EXCEPTION_FILTERS_METADATA = '__exceptionFilters__';
    const filters = (Reflect.getMetadata(EXCEPTION_FILTERS_METADATA, RunsController) ??
      []) as unknown[];

    expect(filters).toContain(RevisionConflictFilter);
  });

  it('answers 409 and names the document, never the revision numbers', () => {
    const json = jest.fn();
    const status = jest.fn(() => ({ json }));
    const host = {
      switchToHttp: () => ({ getResponse: () => ({ status }) }),
    } as never;

    new RevisionConflictFilter().catch(
      new RevisionConflictError('run', 'run_1', UNSTORED_REVISION),
      host,
    );

    expect(status).toHaveBeenCalledWith(409);
    const body = json.mock.calls[0]?.[0] as { detail: string; message: string };
    expect(body.detail).toBe('run run_1');
    // A client is told to repeat the request, which is the whole difference
    // between this and a 500.
    expect(body.message).toMatch(/read it again and repeat/i);
    expect(JSON.stringify(body)).not.toMatch(/revision/i);
  });
});
