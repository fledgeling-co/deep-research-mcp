import { describe, expect, it } from 'vitest';
import {
  CLOUD_TARGET_ID,
  RUN_STATES,
  runSchema,
  type Run,
  type RunState,
} from '@dossier/contract';
import { CLOUD_URL_VAR, CREDENTIAL_VAR, loadConfig } from './config.js';
import { DossierClient, UnsafeSegmentError, type FetchLike } from './client.js';
import {
  RUNS_PATH,
  RUNS_UNAVAILABLE_MESSAGE,
  composeStartRequest,
  createRun,
  dispositionOf,
  getRun,
  isRunsFailure,
  isSettled,
  isStoppable,
  listRuns,
  runPath,
  stopPath,
  stopRun,
} from './runs.js';
import { NOW, aRun } from './runs.fixture.js';

function client(handler: (url: string, init: RequestInit) => Response): {
  client: DossierClient;
  calls: Array<{ url: string; init: RequestInit }>;
} {
  const calls: Array<{ url: string; init: RequestInit }> = [];
  const fetchImpl: FetchLike = async (url, init) => {
    calls.push({ url, init });
    return handler(url, init);
  };
  const config = loadConfig({
    [CLOUD_URL_VAR]: 'http://localhost:3100',
    [CREDENTIAL_VAR]: 'cred_x0123456789abcdefghijklmnop',
  });
  return { client: new DossierClient(config, fetchImpl), calls };
}

const ok = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

describe('the fixture is the wire, not this package’s idea of it', () => {
  it('parses against the contract’s own runSchema', () => {
    expect(runSchema.parse(aRun())).toEqual(aRun());
  });

  it('rejects the shape this client used to believe in', () => {
    // `runId` and `completed` were `DOS-app-mcp`'s assumption A1. Both are gone,
    // and this asserts the contract does not quietly tolerate either.
    expect(runSchema.safeParse({ runId: 'run_1', state: 'completed' }).success).toBe(false);
    expect(runSchema.safeParse(aRun({ state: 'completed' as RunState })).success).toBe(false);
  });
});

describe('disposition', () => {
  it('divides the contract’s eight states three ways, with nothing left over', () => {
    const grouped: Record<string, RunState[]> = { live: [], waitingOnYou: [], settled: [] };
    for (const state of RUN_STATES) grouped[dispositionOf(state)]?.push(state);

    expect(grouped.live).toEqual(['running', 'retrying', 'paused']);
    expect(grouped.waitingOnYou).toEqual(['awaitingAnswer', 'stalled']);
    expect(grouped.settled).toEqual(['done', 'failed', 'cancelled']);
    expect(RUN_STATES.length).toBe(8);
  });

  it('does not call a stalled or awaiting run settled', () => {
    // The distinction the old boolean lost. A run waiting on a clarifying answer
    // is not running and is not finished, and reporting it as either is how a
    // run waits forever or is started a second time.
    expect(RUN_STATES.filter(isSettled)).toEqual(['done', 'failed', 'cancelled']);
  });
});

describe('composeStartRequest', () => {
  it('sends the contract’s own request shape, defaults filled', () => {
    const composed = composeStartRequest({ question: '  What changed?  ', targetId: 'dev_loft' });
    if (!composed.ok) throw new Error(composed.message);
    // `startRunRequestSchema` trims and defaults; sending the parsed value means
    // the body is the one `StartRunDto` validates rather than a near-miss.
    expect(composed.body).toEqual({
      question: 'What changed?',
      targetId: 'dev_loft',
      tier: 'fast',
      skipInterview: false,
    });
  });

  it('passes cloud through as a literal target and narrows any other id', () => {
    expect(composeStartRequest({ question: 'q', targetId: CLOUD_TARGET_ID }).ok).toBe(true);
    expect(() => composeStartRequest({ question: 'q', targetId: '../../admin' })).toThrow(
      UnsafeSegmentError,
    );
  });

  it('refuses a blank question here, naming the field, rather than earning a 400', () => {
    const composed = composeStartRequest({ question: '   ', targetId: 'dev_loft' });
    expect(composed.ok).toBe(false);
    if (composed.ok) return;
    expect(composed.message).toMatch(/question/);
    expect(composed.message).toMatch(/A run needs a question/);
  });
});

describe('createRun', () => {
  // AC1. The proof that it never blocks is that the whole call is one request
  // and one parse; there is nothing here that could wait for a state change.
  it('POSTs once and returns whatever came back', async () => {
    const run = aRun({ state: 'awaitingAnswer' });
    const { client: c, calls } = client(() => ok({ ok: true, run }));
    const result = await createRun(c, { question: run.question, targetId: 'dev_studio' });

    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe(`http://localhost:3100${RUNS_PATH}`);
    expect(calls[0]?.init.method).toBe('POST');
    expect(isRunsFailure(result)).toBe(false);
    if (isRunsFailure(result) || !result.ok) throw new Error('expected an accepted run');
    expect(result.run.id).toBe('run_8fe3a686');
    expect(result.run.state).toBe('awaitingAnswer');
  });

  it('never sends a request the server would reject, and never reaches the network for one', async () => {
    const { client: c, calls } = client(() => ok({ ok: true, run: aRun() }));
    const result = await createRun(c, { question: '  ', targetId: 'dev_loft' });
    expect(calls).toHaveLength(0);
    expect(isRunsFailure(result)).toBe(true);
  });

  // AC3, and the rule from the contract's `decideSpend`: every offending
  // provider, never only the first. The server composes that sentence from the
  // shared rules and joins all of them into `detail`.
  it('surfaces a budget refusal with every offending provider and nothing charged', async () => {
    const refusal = {
      ok: false,
      refusal: {
        kind: 'budget',
        message: 'This run would exceed the OpenAI and xAI budgets',
        detail:
          'OpenAI — estimated $3–7; $0.00 of $25.00 remains this period. Nothing has been charged. ' +
          'xAI — estimated $3–7; $1.20 of $10.00 remains this period. Nothing has been charged.',
        charged: false,
      },
    };
    const { client: c } = client(() => ok(refusal));
    const result = await createRun(c, { question: 'q', targetId: 'dev_loft' });

    expect(isRunsFailure(result)).toBe(false);
    if (isRunsFailure(result) || result.ok) throw new Error('expected a refusal');
    expect(result.refusal.kind).toBe('budget');
    expect(result.refusal.charged).toBe(false);
    expect(result.refusal.detail).toContain('OpenAI');
    expect(result.refusal.detail).toContain('xAI');
  });

  it('surfaces a dispatch refusal with its alternatives, unreachable ones included', async () => {
    const { client: c } = client(() =>
      ok({
        ok: false,
        refusal: {
          kind: 'dispatch',
          message: 'Studio stopped answering before the job was accepted.',
          detail: 'Loft — 4 keys · idle · Mac mini — unreachable · last seen 3 days ago',
          charged: false,
        },
      }),
    );
    const result = await createRun(c, { question: 'q', targetId: 'dev_studio' });
    if (isRunsFailure(result) || result.ok) throw new Error('expected a refusal');
    // The unreachable machine is present and marked, never dropped (DESIGN.md §7).
    expect(result.refusal.detail).toContain('Mac mini');
    expect(result.refusal.detail).toContain('unreachable');
  });
});

// The reason this item could ship while DOS-run-lifecycle was still building
// the endpoint, kept because a self-hosted deployment can be pinned to an older
// `apps/api` for as long as its owner likes.
describe('when the deployment has no run endpoints', () => {
  it.each([404, 501])('reads %i as a stated condition naming the item that builds them', async (status) => {
    const { client: c } = client(() => new Response('Cannot POST /v1/runs', { status }));

    for (const result of [
      await createRun(c, { question: 'q', targetId: 'dev_loft' }),
      await getRun(c, 'run_1'),
      await listRuns(c, 10),
    ]) {
      expect(isRunsFailure(result)).toBe(true);
      if (!isRunsFailure(result)) return;
      expect(result.kind).toBe('runs-unavailable');
      expect(result.message).toBe(RUNS_UNAVAILABLE_MESSAGE);
      expect(result.message).toMatch(/DOS-run-lifecycle/);
      // It must also say what still works, or an agent concludes the whole
      // server is broken and stops asking.
      expect(result.message).toMatch(/reports.*budgets.*fleet/);
    }
  });

  it('does not read a 500 as "not built yet" — that is a broken deployment', async () => {
    const { client: c } = client(() => new Response('bang', { status: 500 }));
    const result = await getRun(c, 'run_1');
    expect(isRunsFailure(result) && result.kind).toBe('failed');
  });
});

/**
 * The 404 that meant two things.
 *
 * `NotFoundException('No such run')` and "this deployment has no run endpoints"
 * are the same status on the same path, and the old client answered the second
 * sentence to both — telling an agent with a typo that the deployment does not
 * do research runs.
 */
describe('a 404 on the item path is disambiguated by asking the collection', () => {
  it('says the run does not exist when the collection answers', async () => {
    const { client: c, calls } = client((url) =>
      url.endsWith(RUNS_PATH) ? ok({ runs: [], now: NOW }) : new Response('No such run', { status: 404 }),
    );
    const result = await getRun(c, 'run_typo');

    expect(isRunsFailure(result)).toBe(true);
    if (!isRunsFailure(result)) return;
    expect(result.kind).toBe('run-not-found');
    expect(result.message).toMatch(/No run with the id `run_typo`/);
    expect(result.message).toMatch(/list_research_runs/);
    expect(result.message).not.toBe(RUNS_UNAVAILABLE_MESSAGE);
    expect(calls).toHaveLength(2);
  });

  it('probes exactly once, and only on the error path', async () => {
    const { client: c, calls } = client(() => ok(aRun()));
    await getRun(c, 'run_8fe3a686');
    expect(calls).toHaveLength(1);
  });

  it('does not read a BROKEN collection as either answer', async () => {
    // Only an absent collection is evidence that this deployment serves no runs.
    // A 500 says the deployment is broken, which is a third condition — calling
    // it "no such run" sends someone to check an id that was never the problem.
    const { client: c } = client((url) =>
      url.endsWith(RUNS_PATH)
        ? new Response('bang', { status: 500 })
        : new Response('No such run', { status: 404 }),
    );
    const result = await getRun(c, 'run_1');
    expect(isRunsFailure(result)).toBe(true);
    if (!isRunsFailure(result)) return;
    expect(result.kind).toBe('failed');
    expect(result.message).not.toBe(RUNS_UNAVAILABLE_MESSAGE);
    expect(result.message).not.toMatch(/No run with the id/);
  });
});

describe('getRun and listRuns', () => {
  it('narrows the run id before it reaches a URL', () => {
    expect(runPath('run_8fe3a686')).toBe('/v1/runs/run_8fe3a686');
    expect(() => runPath('../../v1/budgets')).toThrow(UnsafeSegmentError);
  });

  // The bug this whole slice exists for: the item path answers a BARE run, and
  // the old client parsed `{ run }`, so every live run reported as unreadable.
  it('reads a bare run, which is what the endpoint answers', async () => {
    const { client: c } = client(() => ok(aRun({ state: 'done', reportSlug: 'aBcD1234eFgH5678iJkL90' })));
    const run = await getRun(c, 'run_8fe3a686');
    if (isRunsFailure(run)) throw new Error(run.message);
    expect(run.state).toBe('done');
    expect(run.reportSlug).toBe('aBcD1234eFgH5678iJkL90');
  });

  it('would have failed against the wrapper this client used to expect', async () => {
    const { client: c } = client(() => ok({ run: aRun() }));
    const run = await getRun(c, 'run_1');
    expect(isRunsFailure(run)).toBe(true);
  });

  it('reads the list envelope including the server clock', async () => {
    const { client: c } = client(() => ok({ runs: [aRun(), aRun({ id: 'run_2' })], now: NOW }));
    const result = await listRuns(c, 20);
    if (isRunsFailure(result)) throw new Error(result.message);
    expect(result.runs).toHaveLength(2);
    expect(result.now).toBe(NOW);
  });

  it('applies the limit here rather than sending one the endpoint ignores', async () => {
    const { client: c, calls } = client(() =>
      ok({ runs: [aRun(), aRun({ id: 'run_2' }), aRun({ id: 'run_3' })], now: NOW }),
    );
    const result = await listRuns(c, 2);
    if (isRunsFailure(result)) throw new Error(result.message);
    expect(result.runs.map((r) => r.id)).toEqual(['run_8fe3a686', 'run_2']);
    // `GET /v1/runs` takes no query parameters. Sending `?limit=` would be a
    // number this client reports to the caller and the server discards.
    expect(calls[0]?.url).toBe(`http://localhost:3100${RUNS_PATH}`);

    const clamped = await listRuns(c, -4);
    if (isRunsFailure(clamped)) throw new Error(clamped.message);
    expect(clamped.runs).toHaveLength(1);
  });

  it('reports an unreadable body by field path and never by value (CP §1)', async () => {
    const { client: c } = client(() => ok({ ...aRun(), question: 12345, title: 99 }));
    const run = await getRun(c, 'run_1');
    expect(isRunsFailure(run)).toBe(true);
    if (!isRunsFailure(run)) return;
    expect(run.message).toMatch(/question/);
    expect(run.message).not.toMatch(/12345/);
  });
});

// ── stopping ─────────────────────────────────────────────────────────────────

/**
 * The partition `apps/api` enforces, declared here because it cannot be
 * imported here.
 *
 * `TERMINAL_RUN_STATES` lives in `apps/api/src/runs/ports.ts` — a package this
 * one does not depend on and must not. So `isStoppable` restates it, and this
 * pins the restatement against every state the contract has. If `apps/api` ever
 * moves `stalled` out of its terminal set, or the contract adds a ninth state,
 * one of these two assertions goes red rather than a stop quietly reporting the
 * wrong sentence.
 */
const API_TERMINAL_STATES: RunState[] = ['done', 'failed', 'cancelled', 'stalled'];

describe('isStoppable — the third predicate', () => {
  it('covers all eight states, and matches the API’s terminal set exactly', () => {
    expect([...RUN_STATES].sort()).toEqual(
      ['awaitingAnswer', 'cancelled', 'done', 'failed', 'paused', 'retrying', 'running', 'stalled'],
    );
    for (const state of RUN_STATES) {
      expect(isStoppable(state), state).toBe(!API_TERMINAL_STATES.includes(state));
    }
  });

  it('disagrees with isSettled about `stalled`, which is the reason it exists', () => {
    // Terminal to the API — the stop endpoint will not write to it — but NOT
    // settled to this client, which calls it `waitingOnYou`. A stop that tested
    // `isSettled` would take the 404 from stopping a stalled run as a race.
    expect(isStoppable('stalled')).toBe(false);
    expect(isSettled('stalled')).toBe(false);
    expect(dispositionOf('stalled')).toBe('waitingOnYou');
  });
});

describe('stopRun — one 404, three meanings', () => {
  it('POSTs to the stop route and returns the cancelled run', async () => {
    const stopped = aRun({ state: 'cancelled', finishedAt: NOW, reason: 'Stopped.' });
    const { client: c, calls } = client(() => ok(stopped));
    const result = await stopRun(c, 'run_8fe3a686');

    // AC-T: the ordinary stop is ONE request. The disambiguating read is on the
    // error path only.
    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe(`http://localhost:3100${stopPath('run_8fe3a686')}`);
    expect(calls[0]?.init.method).toBe('POST');
    expect(isRunsFailure(result)).toBe(false);
    if (isRunsFailure(result)) return;
    expect(result.kind).toBe('stopped');
    expect(result.run.state).toBe('cancelled');
  });

  it('reads an already-terminal run back as `already-settled`, not as an error', async () => {
    for (const state of API_TERMINAL_STATES) {
      const { client: c, calls } = client((url) =>
        url.endsWith('/stop') ? new Response('No such run', { status: 404 }) : ok(aRun({ state })),
      );
      const result = await stopRun(c, 'run_8fe3a686');
      expect(calls).toHaveLength(2);
      expect(isRunsFailure(result), state).toBe(false);
      if (isRunsFailure(result)) return;
      expect(result.kind, state).toBe('already-settled');
      expect(result.run.state).toBe(state);
    }
  });

  it('reports a run that reads back live as `raced`, never as stopped', async () => {
    const { client: c } = client((url) =>
      url.endsWith('/stop') ? new Response('No such run', { status: 404 }) : ok(aRun({ state: 'running' })),
    );
    const result = await stopRun(c, 'run_8fe3a686');
    expect(isRunsFailure(result)).toBe(false);
    if (isRunsFailure(result)) return;
    expect(result.kind).toBe('raced');
  });

  it('a run this fleet cannot see is the run-not-found refusal, on the existing channel', async () => {
    // Another fleet's run is indistinguishable from a missing one, because the
    // query is fleet-scoped. The refusal names that, and it is a `RunsFailure`
    // — no new channel, and no seventh StartRefusal kind.
    const { client: c } = client((url) =>
      url.endsWith(RUNS_PATH) ? ok({ runs: [], now: NOW }) : new Response('No such run', { status: 404 }),
    );
    const result = await stopRun(c, 'run_elsewhere');
    expect(isRunsFailure(result)).toBe(true);
    if (!isRunsFailure(result)) return;
    expect(result.kind).toBe('run-not-found');
    expect(result.message).toMatch(/scoped to the devices your credential is paired with/);
  });

  it('a deployment with no run endpoints says so, naming DOS-run-lifecycle', async () => {
    const { client: c } = client(() => new Response('no route', { status: 404 }));
    const result = await stopRun(c, 'run_8fe3a686');
    expect(isRunsFailure(result)).toBe(true);
    if (!isRunsFailure(result)) return;
    expect(result.kind).toBe('runs-unavailable');
    expect(result.message).toBe(RUNS_UNAVAILABLE_MESSAGE);
  });

  it('does not disambiguate anything that is not a 404', async () => {
    // A 401 or a 500 says what it says. Re-reading the run would turn a
    // credential problem into a confident sentence about run ids.
    for (const status of [401, 500]) {
      const { client: c, calls } = client(() => new Response('nope', { status }));
      const result = await stopRun(c, 'run_8fe3a686');
      expect(calls, String(status)).toHaveLength(1);
      expect(isRunsFailure(result)).toBe(true);
    }
  });

  it('validates the run id before it builds a URL', async () => {
    const { client: c, calls } = client(() => ok(aRun()));
    expect(() => stopPath('../../admin')).toThrow(UnsafeSegmentError);
    expect(calls).toHaveLength(0);
    await expect(stopRun(c, '../../admin')).rejects.toThrow(UnsafeSegmentError);
    expect(calls).toHaveLength(0);
  });

  it('reports an unreadable stop body by field path, never by value', async () => {
    const { client: c } = client((url) =>
      url.endsWith('/stop') ? ok({ ...aRun(), question: 12345 }) : ok(aRun()),
    );
    const result = await stopRun(c, 'run_8fe3a686');
    expect(isRunsFailure(result)).toBe(true);
    if (!isRunsFailure(result)) return;
    expect(result.message).toMatch(/question/);
    expect(result.message).not.toMatch(/12345/);
  });
});
