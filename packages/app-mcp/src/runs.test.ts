import { describe, expect, it } from 'vitest';
import { CLOUD_TARGET_ID } from '@dossier/contract';
import { CLOUD_URL_VAR, CREDENTIAL_VAR, loadConfig } from './config.js';
import { DossierClient, UnsafeSegmentError, type FetchLike } from './client.js';
import {
  RUNS_PATH,
  RUNS_UNAVAILABLE_MESSAGE,
  RUN_STATES,
  createRun,
  getRun,
  isRunsFailure,
  isTerminal,
  listRuns,
  runPath,
  runSchema,
} from './runs.js';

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

const A_RUN = { runId: 'dr_8fe3a686', state: 'queued' as const };

describe('run states come from the mock', () => {
  it('carries exactly the states the macOS mock draws, plus queued', () => {
    expect([...RUN_STATES]).toEqual([
      'queued',
      'running',
      'stalled',
      'paused',
      'completed',
      'failed',
      'cancelled',
    ]);
  });

  it('treats only completed, failed and cancelled as terminal', () => {
    // `paused` and `stalled` are explicitly NOT terminal. The mock's offline
    // card says two paused runs "resume on their own when the connection
    // returns", and treating that as an end state is the exact defect
    // DOS-run-lifecycle exists to prevent: a run reported finished that is not.
    expect(RUN_STATES.filter(isTerminal)).toEqual(['completed', 'failed', 'cancelled']);
  });
});

describe('runSchema', () => {
  it('needs only a run id and a state', () => {
    expect(runSchema.parse(A_RUN)).toMatchObject(A_RUN);
  });

  // Forward compatibility: DOS-run-lifecycle will answer with more than this
  // client reads, and a schema that rejected the extra fields would break on
  // the first server that had them.
  it('strips fields it does not read rather than rejecting them', () => {
    const parsed = runSchema.parse({
      ...A_RUN,
      retryCount: 3,
      members: [{ id: 'gemini', state: 'running' }],
    });
    expect(parsed).toEqual(A_RUN);
    expect('retryCount' in parsed).toBe(false);
  });

  it('rejects a state it does not know', () => {
    expect(runSchema.safeParse({ runId: 'dr_1', state: 'vibing' }).success).toBe(false);
  });
});

describe('createRun', () => {
  // AC1. The proof that it never blocks is that the whole call is one request
  // and one parse; there is nothing here that could wait for a state change.
  it('POSTs once and returns whatever came back', async () => {
    const { client: c, calls } = client(() => ok({ ok: true, run: A_RUN }));
    const result = await createRun(c, { question: 'Do vector DBs hold 10M vectors in memory?' });

    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe(`http://localhost:3100${RUNS_PATH}`);
    expect(calls[0]?.init.method).toBe('POST');
    expect(isRunsFailure(result)).toBe(false);
    expect(result).toMatchObject({ ok: true, run: { runId: 'dr_8fe3a686', state: 'queued' } });
  });

  it('passes cloud through as a literal target and narrows any other id', async () => {
    const { client: c, calls } = client(() => ok({ ok: true, run: A_RUN }));
    await createRun(c, { question: 'q', targetId: CLOUD_TARGET_ID });
    expect(JSON.parse(String(calls[0]?.init.body))).toMatchObject({ targetId: 'cloud' });

    await expect(createRun(c, { question: 'q', targetId: '../../admin' })).rejects.toThrow(
      UnsafeSegmentError,
    );
    expect(calls).toHaveLength(1); // nothing was sent for the bad id
  });

  // AC3, and the rule from the contract's `decideSpend`: every offending
  // provider, never only the first. A user who raises one limit and is refused
  // again by another reads it as the product being broken.
  it('surfaces a budget refusal with every offending provider and nothing charged', async () => {
    const refusal = {
      ok: false,
      reason: 'budget',
      charged: false,
      message: 'This run would exceed the OpenAI and xAI budgets',
      refusals: [
        {
          provider: 'openai',
          providerLabel: 'OpenAI',
          estimateLowCents: 300,
          estimateHighCents: 700,
          remainingCents: 0,
          limitCents: 2500,
          periodEnd: 1_756_684_800_000,
          periodResetLabel: '1 Sep',
          message: 'Estimated $3–7; $0.00 of $25.00 remains this period. Nothing has been charged.',
        },
        {
          provider: 'xai',
          providerLabel: 'xAI',
          estimateLowCents: 300,
          estimateHighCents: 700,
          remainingCents: 120,
          limitCents: 1000,
          periodEnd: 1_756_684_800_000,
          periodResetLabel: '1 Sep',
          message: 'Estimated $3–7; $1.20 of $10.00 remains this period. Nothing has been charged.',
        },
      ],
    };
    const { client: c } = client(() => ok(refusal));
    const result = await createRun(c, { question: 'q' });

    expect(isRunsFailure(result)).toBe(false);
    if (isRunsFailure(result) || result.ok) throw new Error('expected a refusal');
    expect(result.reason).toBe('budget');
    expect(result.charged).toBe(false);
    expect(result.refusals).toHaveLength(2);
    expect(result.refusals?.map((r) => r.provider)).toEqual(['openai', 'xai']);
  });

  it('surfaces a dispatch refusal with its alternatives, unreachable ones included', async () => {
    const { client: c } = client(() =>
      ok({
        ok: false,
        reason: 'dispatch',
        charged: false,
        message: 'Studio stopped answering before the job was accepted.',
        alternatives: [
          { kind: 'device', id: 'dev_loft', name: 'Loft', available: true, detail: '4 keys · idle' },
          { kind: 'cloud', id: 'cloud', name: 'Cloud', available: false, detail: 'no subscription' },
          {
            kind: 'device',
            id: 'dev_mini',
            name: 'Mac mini',
            available: false,
            detail: 'unreachable · last seen 3 days ago',
          },
        ],
      }),
    );
    const result = await createRun(c, { question: 'q', targetId: 'dev_studio' });
    if (isRunsFailure(result) || result.ok) throw new Error('expected a refusal');
    expect(result.alternatives).toHaveLength(3);
    // The unreachable machine is present and marked, never dropped (DESIGN.md §7).
    expect(result.alternatives?.at(-1)).toMatchObject({ available: false, name: 'Mac mini' });
  });
});

// AC7, and the reason this item could ship while DOS-run-lifecycle was still
// building the endpoint.
describe('when the deployment has no run endpoints', () => {
  it.each([404, 501])('reads %i as a stated condition naming the item that builds them', async (status) => {
    const { client: c } = client(() => new Response('Cannot POST /v1/runs', { status }));

    for (const result of [
      await createRun(c, { question: 'q' }),
      await getRun(c, 'dr_1'),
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
    const result = await getRun(c, 'dr_1');
    expect(isRunsFailure(result) && result.kind).toBe('failed');
  });
});

describe('getRun and listRuns', () => {
  it('narrows the run id before it reaches a URL', () => {
    expect(runPath('dr_8fe3a686')).toBe('/v1/runs/dr_8fe3a686');
    expect(() => runPath('../../v1/budgets')).toThrow(UnsafeSegmentError);
  });

  it('reads a run', async () => {
    const { client: c } = client(() =>
      ok({ run: { ...A_RUN, state: 'completed', reportSlug: 'aBcD1234eFgH5678iJkL90' } }),
    );
    const run = await getRun(c, 'dr_8fe3a686');
    if (isRunsFailure(run)) throw new Error(run.message);
    expect(run.state).toBe('completed');
    expect(run.reportSlug).toBe('aBcD1234eFgH5678iJkL90');
  });

  it('clamps the list limit rather than passing a caller number through', async () => {
    const { client: c, calls } = client(() => ok({ runs: [A_RUN] }));
    await listRuns(c, 100_000);
    expect(calls[0]?.url).toContain('limit=200');
    await listRuns(c, -4);
    expect(calls[1]?.url).toContain('limit=1');
  });

  it('reports an unreadable body by field path and never by value (CP §1)', async () => {
    const { client: c } = client(() =>
      ok({ run: { runId: 'dr_1', state: 'running', question: 12345, title: 99 } }),
    );
    const run = await getRun(c, 'dr_1');
    expect(isRunsFailure(run)).toBe(true);
    if (!isRunsFailure(run)) return;
    expect(run.message).toMatch(/run\.question/);
    expect(run.message).not.toMatch(/12345/);
  });
});
