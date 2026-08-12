import { describe, expect, it } from 'vitest';

/**
 * The in-process host, exercised through the route's own exported functions.
 *
 * `process.env` is read per request by design, so the suite sets it per case
 * rather than at import — which is also what lets the not-configured case be
 * tested at all. A module that read its configuration once at load could only be
 * tested in one state per process.
 */

const ORIGINAL = { ...process.env };

async function route() {
  return import('./route');
}

function configured(over: Record<string, string> = {}): void {
  process.env.DOSSIER_APP_MCP_HTTP_TOKENS = 'tok_one_long_enough,tok_two_long_enough';
  process.env.DOSSIER_CLOUD_URL = 'http://localhost:3100';
  process.env.DOSSIER_API_URL = 'http://localhost:3101';
  process.env.DOSSIER_DEVICE_CREDENTIAL = 'cred_0123456789abcdefghijklmnop';
  for (const [key, value] of Object.entries(over)) process.env[key] = value;
}

function reset(): void {
  for (const key of Object.keys(process.env)) {
    if (key.startsWith('DOSSIER_')) delete process.env[key];
  }
  Object.assign(process.env, ORIGINAL);
}

const post = (body: unknown, token = 'tok_one_long_enough'): Request =>
  new Request('http://localhost:3100/api/mcp', {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
    body: JSON.stringify(body),
  });

const initialize = { jsonrpc: '2.0', id: 1, method: 'initialize', params: {} };

describe('/api/mcp', () => {
  it('serves initialize to a caller with a configured token', async () => {
    configured();
    const { POST } = await route();
    const response = await POST(post(initialize));
    expect(response.status).toBe(200);
    const body = (await response.json()) as { result: { serverInfo: { name: string } } };
    expect(body.result.serverInfo.name).toBe('dossier-app');
    reset();
  });

  it('serves the same twelve tools, with each hazard still declared over HTTP', async () => {
    configured();
    const { POST } = await route();
    const response = await POST(post({ jsonrpc: '2.0', id: 2, method: 'tools/list' }));
    const body = (await response.json()) as {
      result: {
        tools: {
          name: string;
          description: string;
          annotations: { readOnlyHint: boolean; destructiveHint?: boolean };
        }[];
      };
    };

    expect(body.result.tools).toHaveLength(12);

    // Two writes, and the two axes that tell them apart, asserted over the
    // real HTTP transport as well as over the table — a host that flattened
    // the annotations would present a paid call as free to retry, or a
    // destructive one as harmless.
    const writes = body.result.tools.filter((tool) => !tool.annotations.readOnlyHint);
    expect(writes.map((tool) => tool.name)).toEqual(['create_research', 'stop_research']);

    const paid = body.result.tools.filter((tool) => tool.description.includes('SPENDS MONEY'));
    expect(paid.map((tool) => tool.name)).toEqual(['create_research']);
    expect(paid[0]?.annotations.destructiveHint).toBe(false);

    const destructive = body.result.tools.filter((tool) => tool.annotations.destructiveHint === true);
    expect(destructive.map((tool) => tool.name)).toEqual(['stop_research']);
    expect(destructive[0]?.description).toContain('DESTROYS WORK IN FLIGHT');
    expect(destructive[0]?.description).not.toContain('SPENDS MONEY');
    reset();
  });

  it('refuses without a token and with the wrong one', async () => {
    configured();
    const { POST } = await route();
    expect((await POST(post(initialize, ''))).status).toBe(401);
    expect((await POST(post(initialize, 'tok_not_one_of_them'))).status).toBe(401);
    reset();
  });

  // The rule that separates this host from the standalone one: a public route
  // has no legitimate anonymous case, so an unset variable closes the door
  // rather than opening it.
  it('answers 503 and names the variable when no token is configured, never anonymously', async () => {
    reset();
    delete process.env.DOSSIER_APP_MCP_HTTP_TOKENS;
    const { POST } = await route();
    const response = await POST(post(initialize, ''));
    expect(response.status).toBe(503);
    const body = (await response.json()) as { error: string };
    expect(body.error).toContain('DOSSIER_APP_MCP_HTTP_TOKENS');
    expect(body.error).toMatch(/no anonymous mode/);
    reset();
  });

  it('answers 503 with the config error rather than a 500 with a stack', async () => {
    reset();
    process.env.DOSSIER_APP_MCP_HTTP_TOKENS = 'tok_one_long_enough';
    delete process.env.DOSSIER_CLOUD_URL;
    const { POST } = await route();
    const response = await POST(post(initialize));
    expect(response.status).toBe(503);
    expect(((await response.json()) as { error: string }).error).toContain(
      'DOSSIER_CLOUD_URL is required',
    );
    reset();
  });

  it('states why a GET cannot work rather than holding a stream open', async () => {
    configured();
    const { GET } = await route();
    const response = await GET(new Request('http://localhost:3100/api/mcp', { method: 'GET' }));
    expect(response.status).toBe(405);
    expect(response.headers.get('allow')).toBe('POST');
    reset();
  });

  it('never returns the device credential or a token in a response (AC9)', async () => {
    configured();
    const { POST } = await route();
    for (const message of [initialize, { jsonrpc: '2.0', id: 3, method: 'tools/list' }]) {
      const text = await (await POST(post(message))).text();
      expect(text).not.toContain('cred_0123456789abcdefghijklmnop');
      expect(text).not.toContain('tok_one_long_enough');
    }
    reset();
  });
});
