import type { QuestionDoc, QuestionStore, RunDoc, RunStore } from '../runs/ports';
import { RevisionConflictError, UNSTORED_REVISION } from '../runs/ports';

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
    // Unstored by default, so a fixture handed straight to `save` is an INSERT.
    // A case that wants an update reads first — which is what a correct caller
    // does, and what makes the refusal cases below mean something.
    revision: UNSTORED_REVISION,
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
    revision: UNSTORED_REVISION,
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
        await stores.runs.save(run);
        // Unchanged except the revision, which is the one field a write is
        // allowed to move and the one the caller does not choose.
        await expect(stores.runs.find(FLEET, run.id)).resolves.toEqual({ ...run, revision: 1 });
      });

      it('returns null for a run it does not hold', async () => {
        await expect(stores.runs.find(FLEET, 'run_missing')).resolves.toBeNull();
      });

      // The authorisation scope is the store's job, not the caller's (CP §4 A01).
      it('does not return another fleet\'s run of the same id', async () => {
        await stores.runs.save(makeRun());
        await expect(stores.runs.find(OTHER_FLEET, 'run_1')).resolves.toBeNull();
      });

      it('lets two fleets hold the same run id independently', async () => {
        await stores.runs.save(makeRun({ title: 'mine' }));
        await stores.runs.save(makeRun({ fleetId: OTHER_FLEET, title: 'theirs' }));

        const mine = await stores.runs.find(FLEET, 'run_1');
        const theirs = await stores.runs.find(OTHER_FLEET, 'run_1');
        expect(mine?.title).toBe('mine');
        expect(theirs?.title).toBe('theirs');
      });

      // Idempotent on the identity of the document, not on the call. Two racing
      // writes for one run must resolve to one row (CP §6.3).
      //
      // This case used to write the same unstored fixture twice and assert the
      // second silently won. That is the defect: a blind second write IS the
      // lost update, and a suite asserting it would agree with the bug. A
      // correct caller derives its write from a READ, which is what this does
      // now; the refusal of the blind version is asserted below.
      it('updates in place when the write carries the revision it read', async () => {
        await stores.runs.save(makeRun());
        const read = await stores.runs.find(FLEET, 'run_1');
        expect(read).not.toBeNull();
        await stores.runs.save({ ...read!, state: 'done', finishedAt: NOW + 60_000 });

        const all = await stores.runs.listByFleet(FLEET, 100);
        expect(all).toHaveLength(1);
        expect(all[0]?.state).toBe('done');
        expect(all[0]?.finishedAt).toBe(NOW + 60_000);
      });

      it('returns the stored document, at its new revision', async () => {
        const run = makeRun();
        await expect(stores.runs.save(run)).resolves.toEqual({ ...run, revision: 1 });
      });

      it('lists a fleet newest first', async () => {
        await stores.runs.save(makeRun({ id: 'run_old', startedAt: NOW - 10_000 }));
        await stores.runs.save(makeRun({ id: 'run_new', startedAt: NOW + 10_000 }));
        await stores.runs.save(makeRun({ id: 'run_mid', startedAt: NOW }));

        const listed = await stores.runs.listByFleet(FLEET, 100);
        expect(listed.map((r) => r.id)).toEqual(['run_new', 'run_mid', 'run_old']);
      });

      // Bounded, per CP §6.14's hot-path rule — and the bound has to be applied
      // AFTER the sort, or a fleet's newest runs are the ones dropped.
      it('honours the limit and keeps the newest', async () => {
        await stores.runs.save(makeRun({ id: 'run_old', startedAt: NOW - 10_000 }));
        await stores.runs.save(makeRun({ id: 'run_new', startedAt: NOW + 10_000 }));
        await stores.runs.save(makeRun({ id: 'run_mid', startedAt: NOW }));

        const listed = await stores.runs.listByFleet(FLEET, 2);
        expect(listed.map((r) => r.id)).toEqual(['run_new', 'run_mid']);
      });

      it('lists only the asking fleet', async () => {
        await stores.runs.save(makeRun({ id: 'mine' }));
        await stores.runs.save(makeRun({ id: 'theirs', fleetId: OTHER_FLEET }));

        const listed = await stores.runs.listByFleet(FLEET, 100);
        expect(listed.map((r) => r.id)).toEqual(['mine']);
      });

      // A caller holding a live reference into the store would make a test pass
      // that production fails, since a document read over the wire is a copy.
      it('hands out a document detached from the store', async () => {
        await stores.runs.save(makeRun());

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
        await stores.runs.save(run);
        expect(run).toEqual(before);
      });

      // `.lean()` returns Mongo's own key, and a sub-schema without
      // `_id: false` gives every member one too. `RunsService` maps through
      // `toRun` so neither reaches a client today — but a store that returns an
      // extra field is not the same store as the one it replaces.
      it('returns no storage keys, at either level', async () => {
        await stores.runs.save(makeRun());
        const found = await stores.runs.find(FLEET, 'run_1');

        expect(Object.keys(found ?? {})).not.toContain('_id');
        expect(Object.keys(found?.members[0] ?? {})).not.toContain('_id');
        expect(Object.keys(found?.estimate ?? {})).not.toContain('_id');
      });

      it('round-trips every run state and member state it is given', async () => {
        await stores.runs.save(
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
        await stores.runs.save(makeRun({ estimate: { lowUsd: 1, highUsd: 3 } }));
        const found = await stores.runs.find(FLEET, 'run_1');
        expect(found?.estimate).toEqual({ lowUsd: 1, highUsd: 3 });
      });
    });

    describe('questions', () => {
      it('round-trips a document unchanged, delivery bookkeeping included', async () => {
        const question = makeQuestion();
        await stores.questions.save(question);
        await expect(stores.questions.find(FLEET, question.id)).resolves.toEqual({
          ...question,
          revision: 1,
        });
      });

      it('returns null for a question it does not hold', async () => {
        await expect(stores.questions.find(FLEET, 'q_missing')).resolves.toBeNull();
      });

      it('does not return another fleet\'s question of the same id', async () => {
        await stores.questions.save(makeQuestion());
        await expect(stores.questions.find(OTHER_FLEET, 'q_1')).resolves.toBeNull();
      });

      it('answers in place when the write carries the revision it read', async () => {
        await stores.questions.save(makeQuestion());
        const read = await stores.questions.find(FLEET, 'q_1');
        expect(read).not.toBeNull();
        await stores.questions.save({
          ...read!,
          answeredAt: NOW + 1_000,
          answeredByDeviceId: 'device-iphone-1',
          answer: 'yes',
        });

        const found = await stores.questions.find(FLEET, 'q_1');
        expect(found?.answer).toBe('yes');
        await expect(stores.questions.open(FLEET, 'run_1')).resolves.toBeNull();
      });

      // The OPPOSITE direction from `listByFleet`, and the one a copied
      // implementation gets wrong: an interview is answered in the order it was
      // asked, so `open` is oldest-first.
      it('opens the oldest unanswered question', async () => {
        await stores.questions.save(makeQuestion({ id: 'q_2', ordinal: 2, askedAt: NOW + 2_000 }));
        await stores.questions.save(makeQuestion({ id: 'q_1', ordinal: 1, askedAt: NOW + 1_000 }));
        await stores.questions.save(makeQuestion({ id: 'q_3', ordinal: 3, askedAt: NOW + 3_000 }));

        await expect(stores.questions.open(FLEET, 'run_1')).resolves.toMatchObject({ id: 'q_1' });
      });

      it('skips an answered question when opening', async () => {
        await stores.questions.save(
          makeQuestion({ id: 'q_1', askedAt: NOW + 1_000, answeredAt: NOW + 1_500, answer: 'yes' }),
        );
        await stores.questions.save(makeQuestion({ id: 'q_2', ordinal: 2, askedAt: NOW + 2_000 }));

        await expect(stores.questions.open(FLEET, 'run_1')).resolves.toMatchObject({ id: 'q_2' });
      });

      it('returns null when every question on the run is answered', async () => {
        await stores.questions.save(makeQuestion({ answeredAt: NOW + 1, answer: 'yes' }));
        await expect(stores.questions.open(FLEET, 'run_1')).resolves.toBeNull();
      });

      it('opens only within the named run and the asking fleet', async () => {
        await stores.questions.save(makeQuestion({ id: 'q_other_run', runId: 'run_2' }));
        await stores.questions.save(makeQuestion({ id: 'q_other_fleet', fleetId: OTHER_FLEET }));

        await expect(stores.questions.open(FLEET, 'run_1')).resolves.toBeNull();
        await expect(stores.questions.open(FLEET, 'run_2')).resolves.toMatchObject({
          id: 'q_other_run',
        });
      });

      it('hands out a document detached from the store', async () => {
        await stores.questions.save(makeQuestion());

        const first = await stores.questions.find(FLEET, 'q_1');
        expect(first).not.toBeNull();
        first!.prompt = 'mutated';
        first!.deliveredTo[0]!.deviceName = 'mutated';

        const second = await stores.questions.find(FLEET, 'q_1');
        expect(second?.prompt).toBe('Should self-hosted deployments be in scope?');
        expect(second?.deliveredTo[0]?.deviceName).toBe('Studio Mac');
      });

      it('returns no storage keys, at either level', async () => {
        await stores.questions.save(makeQuestion());
        const found = await stores.questions.find(FLEET, 'q_1');

        expect(Object.keys(found ?? {})).not.toContain('_id');
        expect(Object.keys(found?.deliveredTo[0] ?? {})).not.toContain('_id');
      });

      it('does not mutate the document it was given', async () => {
        const question = makeQuestion();
        const before = structuredClone(question);
        await stores.questions.save(question);
        expect(question).toEqual(before);
      });
    });

    /**
     * The guarantee this port exists to make, asserted as an OUTCOME.
     *
     * `DOS-run-persistence` deferred this and said exactly why: the write is a
     * whole-document read-modify-write, and *"Mongo widens it from microseconds
     * to a network round trip, so two writers racing (a progress update and a
     * question) can now lose one of the two more easily."*
     *
     * The load-bearing cases are the two racing ones. Everything else here
     * (a revision advances, a stale write is refused) is a property of the
     * mechanism, and a mechanism that incremented a counter without actually
     * conditioning the write would pass all of it. Only "the winner's change is
     * still there afterwards" says the window is shut.
     */
    describe('the lost-update guarantee', () => {
      it('refuses a blind second write of a run already stored, and writes nothing', async () => {
        await stores.runs.save(makeRun());

        await expect(stores.runs.save(makeRun({ title: 'a blind second write' }))).rejects.toThrow(
          RevisionConflictError,
        );

        // Refused means refused. A store that raised AND wrote would be worse
        // than one that only wrote.
        await expect(stores.runs.find(FLEET, 'run_1')).resolves.toMatchObject({
          title: 'Vector database memory claims',
          revision: 1,
        });
      });

      it('advances the revision on every accepted write', async () => {
        const first = await stores.runs.save(makeRun());
        expect(first.revision).toBe(1);

        const second = await stores.runs.save({ ...first, title: 'second' });
        expect(second.revision).toBe(2);

        await expect(stores.runs.find(FLEET, 'run_1')).resolves.toMatchObject({ revision: 2 });
      });

      it('refuses a write whose revision the store has already moved past', async () => {
        const stored = await stores.runs.save(makeRun());
        await stores.runs.save({ ...stored, title: 'the winner' });

        await expect(stores.runs.save({ ...stored, title: 'the loser' })).rejects.toThrow(
          RevisionConflictError,
        );
      });

      it('refuses an update to a run that is not there at all', async () => {
        await expect(
          stores.runs.save(makeRun({ id: 'run_missing', revision: 3 })),
        ).rejects.toThrow(RevisionConflictError);
      });

      // THE case: the pair of writers the brief names, at the same revision,
      // each changing a different field.
      it("keeps the winner's change when a progress update and a question race", async () => {
        await stores.runs.save(makeRun());

        // Both read the same revision. This gap is the window durability made
        // wider — microseconds in memory, a network round trip against Mongo.
        const progress = await stores.runs.find(FLEET, 'run_1');
        const question = await stores.runs.find(FLEET, 'run_1');
        expect(progress).not.toBeNull();
        expect(question).not.toBeNull();

        await stores.runs.save({ ...progress!, lastProgressAt: NOW + 5_000 });
        await expect(
          stores.runs.save({ ...question!, state: 'awaitingAnswer' }),
        ).rejects.toThrow(RevisionConflictError);

        // Neither silently won: the progress update is intact and the question's
        // state flip did not land. It is the caller's job to re-read and repeat,
        // and it can only do that because it was told.
        const after = await stores.runs.find(FLEET, 'run_1');
        expect(after?.lastProgressAt).toBe(NOW + 5_000);
        expect(after?.state).toBe('running');
      });

      it('refuses a blind second write of a question already stored', async () => {
        await stores.questions.save(makeQuestion());

        await expect(
          stores.questions.save(makeQuestion({ prompt: 'a different question, same id' })),
        ).rejects.toThrow(RevisionConflictError);

        await expect(stores.questions.find(FLEET, 'q_1')).resolves.toMatchObject({
          prompt: 'Should self-hosted deployments be in scope?',
        });
      });

      // Answering is the other side of the same interview: the question the run
      // is waiting on can be answered from any paired device, so two answers can
      // genuinely arrive inside one round trip.
      it('lets only one of two devices answer a question', async () => {
        await stores.questions.save(makeQuestion());

        const onMac = await stores.questions.find(FLEET, 'q_1');
        const onPhone = await stores.questions.find(FLEET, 'q_1');
        expect(onMac).not.toBeNull();
        expect(onPhone).not.toBeNull();

        await stores.questions.save({
          ...onMac!,
          answer: 'from the Mac',
          answeredAt: NOW + 1_000,
          answeredByDeviceId: 'device-mac-1',
        });

        await expect(
          stores.questions.save({
            ...onPhone!,
            answer: 'from the phone',
            answeredAt: NOW + 1_001,
            answeredByDeviceId: 'device-iphone-1',
          }),
        ).rejects.toThrow(RevisionConflictError);

        const answered = await stores.questions.find(FLEET, 'q_1');
        expect(answered?.answer).toBe('from the Mac');
        expect(answered?.answeredByDeviceId).toBe('device-mac-1');
      });

      // The error is part of the contract, not an implementation detail: a
      // caller that cannot tell a conflict from a connection failure cannot
      // decide whether repeating is safe.
      it('names the document a refused write was about', async () => {
        await stores.runs.save(makeRun());

        await expect(stores.runs.save(makeRun())).rejects.toMatchObject({
          name: 'RevisionConflictError',
          collection: 'run',
          id: 'run_1',
        });
      });
    });
  });
}
