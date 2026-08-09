import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { CLOUD_URL_VAR, CREDENTIAL_VAR, loadConfig } from './config.js';
import { DossierClient, type FetchLike } from './client.js';
import { SPENDS_MONEY, buildTools, messageForThrown, type ToolDefinition } from './tools.js';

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

/** The one tool that spends money. Everything else is a read. */
const PAID = ['create_research'];

describe('the tool table', () => {
  it('is the ten tools the spec names, and no others', () => {
    expect(tools().table.map((t) => t.name)).toEqual([
      'create_research',
      'check_budget',
      'get_research_status',
      'list_research_runs',
      'list_reports',
      'get_report',
      'read_report_file',
      'list_devices',
      'get_budgets',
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

// AC5. The engine's own server.ts records the defect this prevents: a
// readOnlyHint: true left on a paid tool "told callers a paid call was free to
// retry".
describe('money is declared, in the annotation and in the words', () => {
  it.each(PAID)('%s says SPENDS MONEY and is not read-only', (name) => {
    const tool = byName(name);
    expect(tool.description).toContain(SPENDS_MONEY);
    expect(tool.annotations.readOnlyHint).toBe(false);
    expect(tool.annotations.title.toLowerCase()).toContain('spends money');
  });

  it('every other tool is read-only and says nothing about spending', () => {
    for (const tool of tools().table.filter((t) => !PAID.includes(t.name))) {
      expect(tool.annotations.readOnlyHint).toBe(true);
      expect(tool.description).not.toContain(SPENDS_MONEY);
    }
  });

  it('exactly one tool in the table spends money', () => {
    expect(tools().table.filter((t) => !t.annotations.readOnlyHint).map((t) => t.name)).toEqual(PAID);
  });

  it('the paid tool states its cost as a band and what is reserved', () => {
    const description = byName('create_research').description;
    expect(description).toMatch(/\$1-3/);
    expect(description).toMatch(/\$3-7/);
    expect(description).toMatch(/HIGH end of the band/);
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
    for (const name of ['create_research', 'get_research_status', 'list_research_runs']) {
      const tool = byNameIn(table, name);
      const args =
        name === 'create_research'
          ? { question: 'anything at all', targetId: 'dev_loft' }
          : name === 'get_research_status'
            ? { runId: 'run_1' }
            : { limit: 5 };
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
      return json({ reports: [] });
    });

    const output = await byNameIn(table, 'app_doctor').execute({});
    expect(output).toMatch(/✓ Fleet and dispatch/);
    expect(output).toMatch(/✓ Budgets/);
    expect(output).toMatch(/✓ Reports and report files/);
    expect(output).toMatch(/✕ Research runs/);
    expect(output).toMatch(/DOS-run-lifecycle/);
  });

  it('names both origins and never the credential (AC10)', async () => {
    const { table } = tools(() => new Response('nope', { status: 500 }));
    const output = await byNameIn(table, 'app_doctor').execute({});
    expect(output).toContain('http://localhost:3100');
    expect(output).toMatch(/Device credential: configured/);
    expect(output).not.toContain('cred_0123456789abcdefghijklmnop');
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
