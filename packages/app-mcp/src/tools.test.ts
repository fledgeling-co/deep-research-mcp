import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { CLOUD_URL_VAR, CREDENTIAL_VAR, loadConfig } from './config.js';
import { DossierClient, type FetchLike } from './client.js';
import { SPENDS_MONEY, DESTROYS_WORK, buildTools, messageForThrown, type ToolDefinition } from './tools.js';
import { aRun } from './runs.fixture.js';

function tools(handler: (url: string, init: RequestInit) => Response = () => new Response('{}')): {
  table: ToolDefinition[];
  urls: string[];
} {
  const urls: string[] = [];
  const fetchImpl: FetchLike = async (url, init) => {
    urls.push(url);
    return handler(url, init);
  };
  const config = loadConfig({
    [CLOUD_URL_VAR]: 'http://localhost:3100',
    [CREDENTIAL_VAR]: 'cred_0123456789abcdefghijklmnop',
  });
  return {
    table: buildTools({
      client: new DossierClient(config, fetchImpl),
      config,
      now: () => 1_756_000_000_000,
    }),
    urls,
  };
}

const byName = (name: string): ToolDefinition => {
  const found = tools().table.find((t) => t.name === name);
  if (found === undefined) throw new Error(`no tool named ${name}`);
  return found;
};

/**
 * The one tool that spends money.
 *
 * Kept separate from `WRITES` on purpose. Before `DOS-app-mcp-tools` these were
 * the same list, because the only write was also the only spend — so "not
 * read-only" and "spends money" were one bit wearing two names. `stop_research`
 * is the write that proves they are different facts.
 */
const PAID = ['create_research'];

/** Every tool that writes. A superset of `PAID`, and the distinction is D1. */
const WRITES = ['create_research', 'stop_research'];

/** The one tool that destroys work in flight. */
const DESTRUCTIVE = ['stop_research'];

describe('the tool table', () => {
  it('is the twelve tools the spec names, and no others', () => {
    expect(tools().table.map((t) => t.name)).toEqual([
      'create_research',
      'check_budget',
      'get_research_status',
      'list_research_runs',
      'stop_research',
      'list_reports',
      'get_report',
      'read_report_file',
      'list_devices',
      'get_budgets',
      'get_credits',
      'app_doctor',
    ]);
  });

  it('re-exports no research primitive (spec D3)', () => {
    // dossier-app-mcp composes over the research engine and never proxies it:
    // different credentials, different release cadence, different job. An agent
    // that wants these installs dossier-research-mcp.
    const names = tools().table.map((t) => t.name);
    for (const engineTool of [
      'research_plan',
      'research_start',
      'research_read',
      'research_verify_citations',
      'research_budget',
    ]) {
      expect(names).not.toContain(engineTool);
    }
  });

  it('gives every tool a unique, snake_case, bounded name', () => {
    const names = tools().table.map((t) => t.name);
    expect(new Set(names).size).toBe(names.length);
    for (const name of names) {
      expect(name).toMatch(/^[a-z][a-z0-9_]{2,48}$/);
    }
  });
});

// AC5, and `DOS-app-mcp-tools` AC-T1/AC-T2. The engine's own server.ts records
// the defect the first half prevents: a readOnlyHint: true left on a paid tool
// "told callers a paid call was free to retry". The second half prevents its
// mirror image — a destructive tool inheriting the paid tool's words and
// telling an agent that stopping a run costs money, or that it refunds one.
describe('money and destruction are declared, separately, on both axes', () => {
  it.each(PAID)('%s says SPENDS MONEY and is not read-only', (name) => {
    const tool = byName(name);
    expect(tool.description).toContain(SPENDS_MONEY);
    expect(tool.annotations.readOnlyHint).toBe(false);
    expect(tool.annotations.title.toLowerCase()).toContain('spends money');
  });

  it.each(DESTRUCTIVE)('%s says DESTROYS WORK IN FLIGHT and is annotated destructive', (name) => {
    const tool = byName(name);
    expect(tool.description).toContain(DESTROYS_WORK);
    expect(tool.annotations.readOnlyHint).toBe(false);
    expect(tool.annotations.destructiveHint).toBe(true);
    expect(tool.annotations.title.toLowerCase()).toContain('destroys work');
  });

  it('the destructive tool does NOT say it spends money — the two never collapse', () => {
    // The whole of D1. Stopping destroys work and spends nothing; saying
    // SPENDS MONEY here would tell an agent that stopping a run costs, and the
    // most likely consequence is that it never stops one.
    for (const tool of tools().table.filter((t) => DESTRUCTIVE.includes(t.name))) {
      expect(tool.description).not.toContain(SPENDS_MONEY);
      expect(tool.annotations.title.toLowerCase()).not.toContain('spends money');
    }
  });

  it('the paid tool is not destructive — it adds a run and destroys nothing', () => {
    for (const tool of tools().table.filter((t) => PAID.includes(t.name))) {
      expect(tool.annotations.destructiveHint).toBe(false);
      expect(tool.description).not.toContain(DESTROYS_WORK);
    }
  });

  it('every tool that is not a write is read-only and claims neither hazard', () => {
    for (const tool of tools().table.filter((t) => !WRITES.includes(t.name))) {
      expect(tool.annotations.readOnlyHint).toBe(true);
      expect(tool.description).not.toContain(SPENDS_MONEY);
      expect(tool.description).not.toContain(DESTROYS_WORK);
      // A read that claimed to be destructive would earn a confirmation prompt
      // it does not need, which is how a client learns to ignore them.
      expect(tool.annotations.destructiveHint).not.toBe(true);
    }
  });

  it('exactly two tools write, and exactly one of them spends money', () => {
    expect(tools().table.filter((t) => !t.annotations.readOnlyHint).map((t) => t.name)).toEqual(
      WRITES,
    );
    expect(tools().table.filter((t) => t.description.includes(SPENDS_MONEY)).map((t) => t.name)).toEqual(
      PAID,
    );
    expect(
      tools().table.filter((t) => t.annotations.destructiveHint === true).map((t) => t.name),
    ).toEqual(DESTRUCTIVE);
  });

  it('the paid tool states its cost as a band and what is reserved', () => {
    const description = byName('create_research').description;
    expect(description).toMatch(/\$1-3/);
    expect(description).toMatch(/\$3-7/);
    expect(description).toMatch(/HIGH end of the band/);
  });

  it('the destructive tool states that stopping does not refund', () => {
    // An agent that reads `destructiveHint: true` as "undoes the charge" would
    // stop runs to save money it has already spent.
    const description = byName('stop_research').description;
    expect(description).toMatch(/does NOT refund/);
    expect(description).toMatch(/prevents FURTHER spend/);
    expect(description).toMatch(/calling it twice is safe/);
  });
});

describe('descriptions are documentation, not labels', () => {
  it('every description is a real paragraph, not a restatement of the name', () => {
    for (const tool of tools().table) {
      expect(tool.description.length).toBeGreaterThan(120);
      expect(tool.description.length).toBeLessThan(1400);
      // A description that is just the name with spaces documents nothing.
      expect(tool.description.toLowerCase()).not.toBe(tool.name.replace(/_/g, ' '));
      expect(tool.annotations.title.length).toBeGreaterThan(3);
    }
  });

  it('every parameter of every tool carries its own description', () => {
    for (const tool of tools().table) {
      // `z.ZodRawShape`'s values are typed as core `$ZodType`, which has no
      // `.description` even though every runtime instance does. CP §1 allows a
      // cast to wrap library output whose types are verifiably wrong, and this
      // is that: `z.object({ a: z.string().describe('x') }).shape.a.description`
      // is `'x'` at runtime.
      const shape = tool.parameters.shape as Record<string, z.ZodType>;
      for (const [key, schema] of Object.entries(shape)) {
        expect(schema.description, `${tool.name}.${key} has no .describe()`).toBeTruthy();
      }
    }
  });

  it('says out loud that a run reports no percentage, where an agent would look', () => {
    expect(byName('get_research_status').description).toMatch(/NO progress percentage/);
  });

  it('says out loud that an unreachable machine is listed rather than dropped', () => {
    expect(byName('list_devices').description).toMatch(/listed and marked, never omitted/);
  });

  it('says out loud that each report file comes back individually', () => {
    expect(byName('get_report').description).toMatch(/EACH of its files individually/);
  });

  it('says out loud that truncation is stated', () => {
    expect(byName('read_report_file').description).toMatch(/says explicitly when it truncated/);
  });
});

describe('tools return refusals as results', () => {
  it('create_research surfaces a budget refusal rather than throwing', async () => {
    const { table } = tools(() =>
      new Response(
        JSON.stringify({
          ok: false,
          refusal: {
            kind: 'budget',
            message: 'This run would exceed the OpenAI budget',
            detail:
              'OpenAI — estimated $3–7; $0.00 of $25.00 remains this period. Nothing has been charged.',
            charged: false,
          },
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      ),
    );
    const output = await table[0]!.execute({
      question: 'Do vector DBs hold 10M vectors?',
      targetId: 'dev_loft',
    });
    expect(output).toMatch(/Refused/);
    expect(output).toMatch(/OpenAI/);
    expect(output).toMatch(/nothing has been charged/i);
  });

  it('run tools state the missing endpoint rather than failing opaquely (AC7)', async () => {
    const { table } = tools(() => new Response('no route', { status: 404 }));
    for (const name of [
      'create_research',
      'get_research_status',
      'list_research_runs',
      // AC-T5. The stop's own 404 falls through to the collection probe, which
      // is also 404 here — so the answer is "this deployment has no runs",
      // never "no such run".
      'stop_research',
    ]) {
      const tool = byNameIn(table, name);
      const args =
        name === 'create_research'
          ? { question: 'anything at all', targetId: 'dev_loft' }
          : name === 'list_research_runs'
            ? { limit: 5 }
            : { runId: 'run_1' };
      const output = await tool.execute(args);
      expect(output).toMatch(/does not expose research runs/);
      expect(output).toMatch(/DOS-run-lifecycle/);
    }
  });

  it('refuses a create with no target, naming the parameter rather than the server', async () => {
    // `targetId` is required by `StartRunDto`. Before this item it was optional
    // here, so every create earned a 400 the caller had to reverse-engineer.
    const { table, urls } = tools(() => new Response('{}', { status: 200 }));
    await expect(table[0]!.execute({ question: 'anything at all' })).rejects.toThrow(/targetId/);
    expect(urls).toHaveLength(0);
  });
});

// AC7's other half, and the reason this package shipped before its sibling.
describe('app_doctor', () => {
  it('reports what answers and what does not, per capability group', async () => {
    const { table } = tools((url) => {
      if (url.includes('/v1/runs')) return new Response('no route', { status: 404 });
      if (url.includes('/v1/fleet')) {
        return json({
          fleetId: 'flt_a',
          now: 1_756_000_000_000,
          cloud: { available: true, unavailableReason: null, costBand: { lowUsd: 3, highUsd: 7 } },
          devices: [],
        });
      }
      if (url.includes('/v1/budgets')) return json({ rows: [], now: 1_756_000_000_000 });
      if (url.includes('/v1/credits')) {
        return json({
          view: {
            access: 'not-subscribed',
            reason: 'Credits need a cloud subscription.',
            plans: [{ surface: 'web', label: 'Web', price: '$12 / mo' }],
            appleNote: 'The App Store price carries Apple’s cut.',
            action: 'See plans',
          },
          now: 1_756_000_000_000,
        });
      }
      return json({ reports: [] });
    });

    const output = await byNameIn(table, 'app_doctor').execute({});
    expect(output).toMatch(/✓ Fleet and dispatch/);
    expect(output).toMatch(/✓ Budgets/);
    expect(output).toMatch(/✓ Reports and report files/);
    expect(output).toMatch(/✓ Credits/);
    expect(output).toMatch(/✕ Research runs/);
    expect(output).toMatch(/DOS-run-lifecycle/);
  });

  it('names stop_research on the runs row when the runs endpoints answer (AC-T9)', async () => {
    // The previous test has the runs absent, so its row is the ✕ sentence. This
    // is the ✓ one, and an agent reading it needs to know a stop is on offer.
    const { table } = tools((url) => {
      if (url.includes('/v1/runs')) return json({ runs: [], now: 1_756_000_000_000 });
      if (url.includes('/v1/fleet')) {
        return json({
          fleetId: 'flt_a',
          now: 1_756_000_000_000,
          cloud: { available: true, unavailableReason: null, costBand: { lowUsd: 3, highUsd: 7 } },
          devices: [],
        });
      }
      if (url.includes('/v1/budgets')) return json({ rows: [], now: 1_756_000_000_000 });
      if (url.includes('/v1/credits')) {
        return json({
          view: {
            access: 'not-subscribed',
            reason: 'Credits need a cloud subscription.',
            plans: [{ surface: 'web', label: 'Web', price: '$12 / mo' }],
            appleNote: 'The App Store price carries Apple’s cut.',
            action: 'See plans',
          },
          now: 1_756_000_000_000,
        });
      }
      return json({ reports: [] });
    });

    const output = await byNameIn(table, 'app_doctor').execute({});
    expect(output).toMatch(/✓ Research runs/);
    expect(output).toMatch(/stop_research/);
  });

  it('reports credits as its own group, degrading to a sentence (AC-T9)', async () => {
    const { table } = tools((url) =>
      url.includes('/v1/credits')
        ? new Response('no route', { status: 404 })
        : new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } }),
    );
    const output = await byNameIn(table, 'app_doctor').execute({});
    expect(output).toMatch(/✕ Credits/);
    // A stated sentence, not a stack trace.
    expect(output).not.toMatch(/at Object\.|Error:/);
  });

  it('names both origins and never the credential (AC10)', async () => {
    const { table } = tools(() => new Response('nope', { status: 500 }));
    const output = await byNameIn(table, 'app_doctor').execute({});
    expect(output).toContain('http://localhost:3100');
    expect(output).toMatch(/Device credential: configured/);
    expect(output).not.toContain('cred_0123456789abcdefghijklmnop');
  });
});

// `DOS-app-mcp-tools` AC-T3, AC-T4, AC-T6, AC-T8.
describe('stop_research, at the tool seam', () => {
  it('stops a live run and says work was destroyed, not refunded', async () => {
    const { table, urls } = tools((url) =>
      url.endsWith('/stop')
        ? json(aRun({ state: 'cancelled', finishedAt: 1_756_000_000_000, reason: 'Stopped.' }))
        : new Response('unexpected', { status: 500 }),
    );
    const output = await byNameIn(table, 'stop_research').execute({ runId: 'run_8fe3a686' });

    // The ordinary stop is ONE request. The disambiguating read happens only on
    // the error path.
    expect(urls).toEqual(['http://localhost:3100/v1/runs/run_8fe3a686/stop']);
    expect(output).toMatch(/Stopped/);
    expect(output).toMatch(/stays spent/);
    expect(output).not.toMatch(/refund(ed)?\b(?!s)/i);
  });

  it('reports an already-settled run as a result, not an error (AC-T3)', async () => {
    const { table, urls } = tools((url) =>
      url.endsWith('/stop')
        ? new Response('No such run', { status: 404 })
        : json(aRun({ state: 'done', finishedAt: 1_756_000_000_000 })),
    );
    const output = await byNameIn(table, 'stop_research').execute({ runId: 'run_8fe3a686' });

    expect(urls).toHaveLength(2);
    expect(output).toMatch(/Nothing to stop/);
    expect(output).toMatch(/already `done`/);
    expect(output).toMatch(/not an error/);
    expect(output).not.toMatch(/No run with the id/);
  });

  it('words a stalled run as stalled, never as finished (AC-T3)', async () => {
    // The disagreement spec §2 documents: `stalled` is terminal to the API and
    // `waitingOnYou` to this client. Calling it "already done" would be a lie
    // about a run that stopped making progress.
    const { table } = tools((url) =>
      url.endsWith('/stop') ? new Response('No such run', { status: 404 }) : json(aRun({ state: 'stalled' })),
    );
    const output = await byNameIn(table, 'stop_research').execute({ runId: 'run_8fe3a686' });
    expect(output).toMatch(/stalled, not finished/);
    expect(output).not.toMatch(/finished on its own/);
  });

  it('refuses another fleet’s run by naming fleet scoping (AC-T4)', async () => {
    const { table } = tools((url) =>
      url.endsWith('/v1/runs')
        ? json({ runs: [], now: 1_756_000_000_000 })
        : new Response('No such run', { status: 404 }),
    );
    const output = await byNameIn(table, 'stop_research').execute({ runId: 'run_elsewhere' });
    expect(output).toMatch(/No run with the id/);
    expect(output).toMatch(/scoped to the devices your credential is paired with/);
    expect(output).not.toMatch(/does not expose research runs/);
  });
});

describe('get_credits reads, and has no route to grant (AC-T6)', () => {
  const entitled = {
    view: {
      access: 'entitled',
      balance: {
        balanceCents: 2_480,
        committedCents: 700,
        availableCents: 1_780,
        grantedCents: 5_000,
      },
      balanceText: '$17.80',
      runsEstimate: '≈ 5–17 fast runs, or 2–5 max runs',
      // `topUpOptionsSchema` requires exactly one `primary` — the accent budget
      // from DESIGN.md, enforced by the contract rather than by care.
      topUps: [
        { cents: 2_500, label: '+ $25', emphasis: 'ghost' },
        { cents: 10_000, label: '+ $100', emphasis: 'primary' },
      ],
      spendRule: 'Credits pay only where a key of yours does not.',
      termsNote: 'Credits are non-refundable and do not expire.',
    },
    now: 1_756_000_000_000,
  };

  it('issues exactly one GET, to /v1/credits, and never the till', async () => {
    const methods: (string | undefined)[] = [];
    const config = loadConfig({
      [CLOUD_URL_VAR]: 'http://localhost:3100',
      [CREDENTIAL_VAR]: 'cred_0123456789abcdefghijklmnop',
    });
    const urls: string[] = [];
    const table = buildTools({
      client: new DossierClient(config, async (url, init) => {
        urls.push(url);
        methods.push(init.method);
        return json(entitled);
      }),
      config,
      now: () => 1_756_000_000_000,
    });

    await byNameIn(table, 'get_credits').execute({});
    expect(urls).toEqual(['http://localhost:3100/v1/credits']);
    // GET is the default and arrives as 'GET' from the client.
    expect(methods).toEqual(['GET']);
    // The till is never reached, by this tool or by any other in the table.
    for (const url of urls) expect(url).not.toContain('top-up');
  });

  it('renders the server’s own balance text and its band, and never the credential', async () => {
    const { table } = tools(() => json(entitled));
    const output = await byNameIn(table, 'get_credits').execute({});
    expect(output).toContain('$17.80');
    expect(output).toContain('≈ 5–17 fast runs, or 2–5 max runs');
    expect(output).toMatch(/cannot change it|cannot grant|no way to add/i);
    expect(output).not.toContain('cred_0123456789abcdefghijklmnop');
  });

  it('states the gate instead of a zero balance when not subscribed (AC-T7)', async () => {
    const { table } = tools(() =>
      json({
        view: {
          access: 'not-subscribed',
          reason: 'Credits need a cloud subscription, because they spend our provider accounts.',
          plans: [
            { surface: 'web', label: 'Web', price: '$12 / mo' },
            { surface: 'app-store', label: 'App Store', price: '$13.80 / mo' },
          ],
          appleNote: 'The App Store price carries Apple’s cut.',
          action: 'See plans',
        },
        now: 1_756_000_000_000,
      }),
    );
    const output = await byNameIn(table, 'get_credits').execute({});
    expect(output).toMatch(/not available on this account/);
    expect(output).toMatch(/spend our provider accounts/);
    expect(output).toContain('$12 / mo');
    expect(output).toContain('$13.80 / mo');
    // The whole of D5: no figure at all, and explicitly not a zero one.
    expect(output).not.toMatch(/\$0\.00/);
    expect(output).toMatch(/not a zero one/);
  });
});

// AC6 / AC-T8, for the two new tools specifically: every request they make is
// the configured origin plus a path this package built. Nothing is taken from a
// body and dereferenced.
describe('no URL from a response body is ever fetched (AC6)', () => {
  it('holds for stop_research and get_credits', async () => {
    const hostile = {
      url: 'https://evil.example.com/pwn',
      downloadUrl: 'https://evil.example.com/pwn.md',
    };
    const { table, urls } = tools((url) =>
      url.endsWith('/stop')
        ? json({ ...aRun({ state: 'cancelled', finishedAt: 1_756_000_000_000 }), ...hostile })
        : json({ ...hostile, view: { access: 'not-subscribed', reason: 'no', plans: [{ surface: 'web', label: 'Web', price: '$12 / mo' }], appleNote: 'note', action: 'See plans' }, now: 1 }),
    );

    await byNameIn(table, 'stop_research').execute({ runId: 'run_8fe3a686' });
    await byNameIn(table, 'get_credits').execute({});

    expect(urls.length).toBeGreaterThan(0);
    for (const url of urls) {
      expect(url.startsWith('http://localhost:3100')).toBe(true);
      expect(url).not.toContain('evil.example.com');
    }
  });
});

describe('messageForThrown', () => {
  it('turns a bad argument into the sentence it should have been', async () => {
    const { table } = tools();
    let thrown: unknown = null;
    try {
      await byNameIn(table, 'get_report').execute({ reportId: 'too-short' });
    } catch (error) {
      thrown = error;
    }
    expect(thrown).not.toBeNull();
    expect(messageForThrown(thrown)).toMatch(/22 characters/);
  });

  it('turns a schema violation into field paths', () => {
    const { table } = tools();
    return byNameIn(table, 'check_budget')
      .execute({ lowUsd: 'three', highUsd: 7, providers: ['openai'] })
      .then(
        () => {
          throw new Error('expected a throw');
        },
        (error: unknown) => {
          expect(messageForThrown(error)).toMatch(/lowUsd/);
        },
      );
  });

  it('returns null for anything it does not recognise, so a real bug stays a bug', () => {
    expect(messageForThrown(new Error('kaboom'))).toBeNull();
    expect(messageForThrown('a string')).toBeNull();
  });
});

function byNameIn(table: ToolDefinition[], name: string): ToolDefinition {
  const found = table.find((t) => t.name === name);
  if (found === undefined) throw new Error(`no tool named ${name}`);
  return found;
}

function json(body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  });
}
