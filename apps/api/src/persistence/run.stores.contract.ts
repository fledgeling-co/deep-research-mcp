import type { QuestionDoc, QuestionStore, RunDoc, RunStore } from '../runs/ports';

/**
 * One suite, two adapters.
 *
 * The brief's second acceptance criterion is that *"the Mongo store passes the
 * same suite the memory store does"*. There was no such suite:
 * `runs.service.spec.ts` drives the memory stores through `RunsService` and
 * asserts service behaviour, so a store that ordered a list backwards or
 * returned a live reference would pass every test in this repo.
 *
 * So the cases live here once and are executed twice — hermetically against
 * memory, and against a real `mongod` in `run.stores.mongo.spec.ts`. The point
 * is not coverage; it is that "interchangeable" becomes a checked claim rather
 * than an intention. Each case below exists because a plausible Mongo adapter
 * gets it wrong: `.lean()` returns `_id`, `open` sorts the opposite way from
 * `listByFleet`, and a store that trusts its caller for `fleetId` reads fine
 * until someone adds a route.
 */

export type StorePair = {
  runs: RunStore;
  questions: QuestionStore;
};

/** Yields empty stores. Called before every case, so no case sees another's rows. */
export type StoreHarness = {
  fresh: () => Promise<StorePair>;
};

const FLEET = 'fleet-a';
const OTHER_FLEET = 'fleet-b';
const NOW = 1_700_000_000_000;

export function makeRun(overrides: Partial<RunDoc> = {}): RunDoc {
  return {
    fleetId: FLEET,
    id: 'run_1',
    title: 'Vector database memory claims',
    summary: null,
    question: 'Which vector databases claim 10M vectors in memory?',
    state: 'running',
    tier: 'max',
    targetId: 'device-mac-1',
    targetName: 'Studio Mac',
    originDeviceId: 'device-iphone-1',
    startedAt: NOW,
    finishedAt: null,
    lastProgressAt: NOW,
    members: [
      {
        id: 'gemini',
        label: 'gemini',
        state: 'running',
        failure: null,
        attempt: 0,
        resumeAt: null,
        detail: '18 findings · 14 domains',
      },
      {
        id: 'perplexity',
        label: 'perplexity',
        state: 'retrying',
        failure: 'transient',
        attempt: 2,
        resumeAt: NOW + 4_000,
        detail: 'rate limited, attempt 2 of 30',
      },
    ],
    estimate: { lowUsd: 3, highUsd: 7 },
    reason: null,
    reportSlug: null,
    ...overrides,
  };
}

export function makeQuestion(overrides: Partial<QuestionDoc> = {}): QuestionDoc {
  return {
    fleetId: FLEET,
    id: 'q_1',
    runId: 'run_1',
    ordinal: 1,
    total: 4,
    prompt: 'Should self-hosted deployments be in scope?',
    helpText: null,
    field: null,
    askedAt: NOW,
    answeredAt: null,
    answeredByDeviceId: null,
    answer: null,
    deliveredTo: [
      { deviceId: 'device-mac-1', deviceName: 'Studio Mac', isOrigin: true },
      { deviceId: 'device-iphone-1', deviceName: 'iPhone (Luke)', isOrigin: false },
    ],
    ...overrides,
  };
}

export function describeRunStoreContract(label: string, harness: StoreHarness): void {
  describe(`${label} — run store contract`, () => {
    let stores: StorePair;

    beforeEach(async () => {
      stores = await harness.fresh();
    });

    describe('runs', () => {
      it('round-trips a document unchanged', async () => {
        const run = makeRun();
        await stores.runs.upsert(run);
        await expect(stores.runs.find(FLEET, run.id)).resolves.toEqual(run);
      });

      it('returns null for a run it does not hold', async () => {
        await expect(stores.runs.find(FLEET, 'run_missing')).resolves.toBeNull();
      });

      // The authorisation scope is the store's job, not the caller's (CP §4 A01).
      it('does not return another fleet\'s run of the same id', async () => {
        await stores.runs.upsert(makeRun());
        await expect(stores.runs.find(OTHER_FLEET, 'run_1')).resolves.toBeNull();
      });

      it('lets two fleets hold the same run id independently', async () => {
        await stores.runs.upsert(makeRun({ title: 'mine' }));
        await stores.runs.upsert(makeRun({ fleetId: OTHER_FLEET, title: 'theirs' }));

        const mine = await stores.runs.find(FLEET, 'run_1');
        const theirs = await stores.runs.find(OTHER_FLEET, 'run_1');
        expect(mine?.title).toBe('mine');
        expect(theirs?.title).toBe('theirs');
      });

      // Idempotent on the identity of the document, not on the call. Two racing
      // writes for one run must resolve to one row (CP §6.3).
      it('upserts on { fleetId, id } — the second write updates rather than inserts', async () => {
        await stores.runs.upsert(makeRun());
        await stores.runs.upsert(makeRun({ state: 'done', finishedAt: NOW + 60_000 }));

        const all = await stores.runs.listByFleet(FLEET, 100);
        expect(all).toHaveLength(1);
        expect(all[0]?.state).toBe('done');
        expect(all[0]?.finishedAt).toBe(NOW + 60_000);
      });

      it('returns the stored document from upsert', async () => {
        const run = makeRun();
        await expect(stores.runs.upsert(run)).resolves.toEqual(run);
      });

      it('lists a fleet newest first', async () => {
        await stores.runs.upsert(makeRun({ id: 'run_old', startedAt: NOW - 10_000 }));
        await stores.runs.upsert(makeRun({ id: 'run_new', startedAt: NOW + 10_000 }));
        await stores.runs.upsert(makeRun({ id: 'run_mid', startedAt: NOW }));

        const listed = await stores.runs.listByFleet(FLEET, 100);
        expect(listed.map((r) => r.id)).toEqual(['run_new', 'run_mid', 'run_old']);
      });

      // Bounded, per CP §6.14's hot-path rule — and the bound has to be applied
      // AFTER the sort, or a fleet's newest runs are the ones dropped.
      it('honours the limit and keeps the newest', async () => {
        await stores.runs.upsert(makeRun({ id: 'run_old', startedAt: NOW - 10_000 }));
        await stores.runs.upsert(makeRun({ id: 'run_new', startedAt: NOW + 10_000 }));
        await stores.runs.upsert(makeRun({ id: 'run_mid', startedAt: NOW }));

        const listed = await stores.runs.listByFleet(FLEET, 2);
        expect(listed.map((r) => r.id)).toEqual(['run_new', 'run_mid']);
      });

      it('lists only the asking fleet', async () => {
        await stores.runs.upsert(makeRun({ id: 'mine' }));
        await stores.runs.upsert(makeRun({ id: 'theirs', fleetId: OTHER_FLEET }));

        const listed = await stores.runs.listByFleet(FLEET, 100);
        expect(listed.map((r) => r.id)).toEqual(['mine']);
      });

      // A caller holding a live reference into the store would make a test pass
      // that production fails, since a document read over the wire is a copy.
      it('hands out a document detached from the store', async () => {
        await stores.runs.upsert(makeRun());

        const first = await stores.runs.find(FLEET, 'run_1');
        expect(first).not.toBeNull();
        first!.title = 'mutated';
        first!.members[0]!.detail = 'mutated';

        const second = await stores.runs.find(FLEET, 'run_1');
        expect(second?.title).toBe('Vector database memory claims');
        expect(second?.members[0]?.detail).toBe('18 findings · 14 domains');
      });

      // The other direction, and the one that found a real defect: mongoose
      // casts `$set` IN PLACE, so an adapter that hands it the caller's object
      // replaces that object's `estimate` with a `SingleNested` and every
      // member with an `EmbeddedDocument`. `RunsService` reads the RETURNED
      // document so nothing broke today — but a store that owns its argument is
      // not the store it replaces, and the next caller to reuse the value it
      // passed would get mongoose internals.
      it('does not mutate the document it was given', async () => {
        const run = makeRun();
        const before = structuredClone(run);
        await stores.runs.upsert(run);
        expect(run).toEqual(before);
      });

      // `.lean()` returns Mongo's own key, and a sub-schema without
      // `_id: false` gives every member one too. `RunsService` maps through
      // `toRun` so neither reaches a client today — but a store that returns an
      // extra field is not the same store as the one it replaces.
      it('returns no storage keys, at either level', async () => {
        await stores.runs.upsert(makeRun());
        const found = await stores.runs.find(FLEET, 'run_1');

        expect(Object.keys(found ?? {})).not.toContain('_id');
        expect(Object.keys(found?.members[0] ?? {})).not.toContain('_id');
        expect(Object.keys(found?.estimate ?? {})).not.toContain('_id');
      });

      it('round-trips every run state and member state it is given', async () => {
        await stores.runs.upsert(
          makeRun({
            id: 'run_settled',
            state: 'stalled',
            reason: 'no forward progress for 15m',
            finishedAt: NOW + 900_000,
            reportSlug: 'vector-db-memory-claims',
            summary: 'Four of six vendors publish no figure at all.',
            members: [
              {
                id: 'gemini',
                label: 'gemini',
                state: 'parked',
                failure: 'capacity',
                attempt: 0,
                resumeAt: NOW + 60_000,
                detail: 'parked — usage cap, resumes when capacity frees',
              },
            ],
          }),
        );

        const found = await stores.runs.find(FLEET, 'run_settled');
        expect(found?.state).toBe('stalled');
        expect(found?.members[0]?.state).toBe('parked');
        expect(found?.members[0]?.failure).toBe('capacity');
        expect(found?.reportSlug).toBe('vector-db-memory-claims');
      });

      // The band is two numbers and stays two numbers (DESIGN.md §7). A store
      // that rounded or flattened it would harden an estimate into a quote.
      it('keeps the estimate a band', async () => {
        await stores.runs.upsert(makeRun({ estimate: { lowUsd: 1, highUsd: 3 } }));
        const found = await stores.runs.find(FLEET, 'run_1');
        expect(found?.estimate).toEqual({ lowUsd: 1, highUsd: 3 });
      });
    });

    describe('questions', () => {
      it('round-trips a document unchanged, delivery bookkeeping included', async () => {
        const question = makeQuestion();
        await stores.questions.upsert(question);
        await expect(stores.questions.find(FLEET, question.id)).resolves.toEqual(question);
      });

      it('returns null for a question it does not hold', async () => {
        await expect(stores.questions.find(FLEET, 'q_missing')).resolves.toBeNull();
      });

      it('does not return another fleet\'s question of the same id', async () => {
        await stores.questions.upsert(makeQuestion());
        await expect(stores.questions.find(OTHER_FLEET, 'q_1')).resolves.toBeNull();
      });

      it('upserts on { fleetId, id } — answering updates rather than inserts', async () => {
        await stores.questions.upsert(makeQuestion());
        await stores.questions.upsert(
          makeQuestion({ answeredAt: NOW + 1_000, answeredByDeviceId: 'device-iphone-1', answer: 'yes' }),
        );

        const found = await stores.questions.find(FLEET, 'q_1');
        expect(found?.answer).toBe('yes');
        await expect(stores.questions.open(FLEET, 'run_1')).resolves.toBeNull();
      });

      // The OPPOSITE direction from `listByFleet`, and the one a copied
      // implementation gets wrong: an interview is answered in the order it was
      // asked, so `open` is oldest-first.
      it('opens the oldest unanswered question', async () => {
        await stores.questions.upsert(makeQuestion({ id: 'q_2', ordinal: 2, askedAt: NOW + 2_000 }));
        await stores.questions.upsert(makeQuestion({ id: 'q_1', ordinal: 1, askedAt: NOW + 1_000 }));
        await stores.questions.upsert(makeQuestion({ id: 'q_3', ordinal: 3, askedAt: NOW + 3_000 }));

        await expect(stores.questions.open(FLEET, 'run_1')).resolves.toMatchObject({ id: 'q_1' });
      });

      it('skips an answered question when opening', async () => {
        await stores.questions.upsert(
          makeQuestion({ id: 'q_1', askedAt: NOW + 1_000, answeredAt: NOW + 1_500, answer: 'yes' }),
        );
        await stores.questions.upsert(makeQuestion({ id: 'q_2', ordinal: 2, askedAt: NOW + 2_000 }));

        await expect(stores.questions.open(FLEET, 'run_1')).resolves.toMatchObject({ id: 'q_2' });
      });

      it('returns null when every question on the run is answered', async () => {
        await stores.questions.upsert(makeQuestion({ answeredAt: NOW + 1, answer: 'yes' }));
        await expect(stores.questions.open(FLEET, 'run_1')).resolves.toBeNull();
      });

      it('opens only within the named run and the asking fleet', async () => {
        await stores.questions.upsert(makeQuestion({ id: 'q_other_run', runId: 'run_2' }));
        await stores.questions.upsert(makeQuestion({ id: 'q_other_fleet', fleetId: OTHER_FLEET }));

        await expect(stores.questions.open(FLEET, 'run_1')).resolves.toBeNull();
        await expect(stores.questions.open(FLEET, 'run_2')).resolves.toMatchObject({
          id: 'q_other_run',
        });
      });

      it('hands out a document detached from the store', async () => {
        await stores.questions.upsert(makeQuestion());

        const first = await stores.questions.find(FLEET, 'q_1');
        expect(first).not.toBeNull();
        first!.prompt = 'mutated';
        first!.deliveredTo[0]!.deviceName = 'mutated';

        const second = await stores.questions.find(FLEET, 'q_1');
        expect(second?.prompt).toBe('Should self-hosted deployments be in scope?');
        expect(second?.deliveredTo[0]?.deviceName).toBe('Studio Mac');
      });

      it('returns no storage keys, at either level', async () => {
        await stores.questions.upsert(makeQuestion());
        const found = await stores.questions.find(FLEET, 'q_1');

        expect(Object.keys(found ?? {})).not.toContain('_id');
        expect(Object.keys(found?.deliveredTo[0] ?? {})).not.toContain('_id');
      });

      it('does not mutate the document it was given', async () => {
        const question = makeQuestion();
        const before = structuredClone(question);
        await stores.questions.upsert(question);
        expect(question).toEqual(before);
      });
    });
  });
}
