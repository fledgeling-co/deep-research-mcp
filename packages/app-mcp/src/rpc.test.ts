import { describe, expect, it } from 'vitest';
import { CLOUD_URL_VAR, CREDENTIAL_VAR, loadConfig } from './config.js';
import { DossierClient, type FetchLike } from './client.js';
import { buildTools } from './tools.js';
import { NOW, aRun } from './runs.fixture.js';
import { INSTRUCTIONS, SERVER_VERSION } from './identity.js';
import {
  JSON_RPC_ERRORS,
  MAX_BODY_BYTES,
  PREFERRED_PROTOCOL_VERSION,
  SUPPORTED_PROTOCOL_VERSIONS,
  createFetchHandler,
  handleRpcMessage,
  type FetchHandlerDeps,
  type JsonRpcResponse,
} from './rpc.js';

const config = loadConfig({
  [CLOUD_URL_VAR]: 'http://localhost:3100',
  [CREDENTIAL_VAR]: 'cred_0123456789abcdefghijklmnop',
});

const TOKEN = 'tok_a_long_enough_secret_for_a_test';

function deps(
  fetchImpl: FetchLike = async () => new Response('{}', { headers: { 'content-type': 'application/json' } }),
): FetchHandlerDeps {
  const client = new DossierClient(config, fetchImpl);
  return {
    config,
    client,
    tools: buildTools({ client, config, now: () => 1_756_000_000_000 }),
    instructions: INSTRUCTIONS,
    version: SERVER_VERSION,
    tokens: [TOKEN],
  };
}

const rpc = (method: string, params?: unknown, id: string | number | null = 1): unknown => ({
  jsonrpc: '2.0',
  id,
  method,
  ...(params === undefined ? {} : { params }),
});

function resultOf(response: JsonRpcResponse | null): Record<string, unknown> {
  if (response === null) throw new Error('expected a response, got a notification');
  if ('error' in response) throw new Error(`expected a result, got ${response.error.message}`);
  return response.result as Record<string, unknown>;
}

describe('initialize', () => {
  it('names the server and hands over the instructions an agent reads first', async () => {
    const result = resultOf(await handleRpcMessage(rpc('initialize', {}), deps()));
    expect(result.serverInfo).toEqual({ name: 'dossier-app', version: SERVER_VERSION });
    expect(result.capabilities).toEqual({ tools: { listChanged: false } });
    // The instructions say what this server is NOT, first — an agent arriving
    // expecting `research_plan` has to be told where it lives (spec D3).
    expect(String(result.instructions)).toMatch(/NOT the research engine/);
  });

  it('agrees to the version the client asked for when it is one it knows', async () => {
    for (const version of SUPPORTED_PROTOCOL_VERSIONS) {
      const result = resultOf(
        await handleRpcMessage(rpc('initialize', { protocolVersion: version }), deps()),
      );
      expect(result.protocolVersion).toBe(version);
    }
  });

  it('states its own preference rather than echoing a version it does not know', async () => {
    const result = resultOf(
      await handleRpcMessage(rpc('initialize', { protocolVersion: '1999-01-01' }), deps()),
    );
    expect(result.protocolVersion).toBe(PREFERRED_PROTOCOL_VERSION);
  });
});

describe('notifications', () => {
  it('says nothing back, which is what makes them notifications', async () => {
    // A reply to a notification is a protocol violation, and a handler that
    // cannot express silence sends `{"result":null}` to a client that logs it as
    // an unexpected message for ever.
    for (const method of ['notifications/initialized', 'notifications/cancelled']) {
      expect(await handleRpcMessage({ jsonrpc: '2.0', method }, deps())).toBeNull();
    }
  });

  it('says nothing to a request-shaped method sent without an id either', async () => {
    expect(await handleRpcMessage({ jsonrpc: '2.0', method: 'ping' }, deps())).toBeNull();
    expect(await handleRpcMessage({ jsonrpc: '2.0', method: 'nonsense' }, deps())).toBeNull();
  });
});

describe('tools/list', () => {
  it('serves the same tools the fastmcp transport does', async () => {
    const result = resultOf(await handleRpcMessage(rpc('tools/list'), deps()));
    const tools = result.tools as { name: string }[];
    expect(tools.map((tool) => tool.name)).toEqual(
      buildTools({ client: new DossierClient(config), config }).map((tool) => tool.name),
    );
  });

  // AC5 and `DOS-app-mcp-tools` AC-T1, over the in-process transport. A host
  // that dropped the annotations would present the one paid tool in this
  // product as free to retry — and would present the destructive one as
  // harmless, which is the same defect pointed at work instead of money.
  it('carries both hazard annotations across the transport, on the right tools', async () => {
    const result = resultOf(await handleRpcMessage(rpc('tools/list'), deps()));
    const tools = result.tools as {
      name: string;
      description: string;
      annotations: { readOnlyHint: boolean; destructiveHint?: boolean };
    }[];

    const writes = tools.filter((tool) => !tool.annotations.readOnlyHint);
    expect(writes.map((tool) => tool.name)).toEqual(['create_research', 'stop_research']);

    // Money and destruction are separate facts, and the transport carries both.
    const paid = tools.filter((tool) => tool.description.includes('SPENDS MONEY'));
    expect(paid.map((tool) => tool.name)).toEqual(['create_research']);
    expect(paid[0]?.annotations.destructiveHint).toBe(false);

    const destructive = tools.filter((tool) => tool.annotations.destructiveHint === true);
    expect(destructive.map((tool) => tool.name)).toEqual(['stop_research']);
    expect(destructive[0]?.description).toContain('DESTROYS WORK IN FLIGHT');
    expect(destructive[0]?.description).not.toContain('SPENDS MONEY');

    for (const tool of tools.filter((t) => !writes.includes(t))) {
      expect(tool.annotations.readOnlyHint, `${tool.name} should be read-only`).toBe(true);
    }
  });

  it('publishes a JSON Schema carrying each argument’s own description', async () => {
    const result = resultOf(await handleRpcMessage(rpc('tools/list'), deps()));
    const tools = result.tools as { name: string; inputSchema: Record<string, unknown> }[];
    const create = tools.find((tool) => tool.name === 'create_research');
    const properties = create?.inputSchema.properties as Record<string, { description?: string }>;
    expect((create?.inputSchema.required as string[]).sort()).toEqual(['question', 'targetId']);
    expect(properties.targetId?.description).toMatch(/list_devices/);
  });
});

describe('tools/call', () => {
  it('runs the tool and returns its text', async () => {
    const result = resultOf(
      await handleRpcMessage(rpc('tools/call', { name: 'list_reports', arguments: {} }), deps(async () =>
        new Response(JSON.stringify({ reports: [] }), {
          headers: { 'content-type': 'application/json' },
        }),
      )),
    );
    expect(result.isError).toBe(false);
    expect((result.content as { text: string }[])[0]?.text).toMatch(/published no reports yet/);
  });

  it('returns a malformed argument as an isError RESULT, not a protocol error', async () => {
    // MCP's own convention, and the reason for it: a model can read a result and
    // fix its call, where a JSON-RPC error is the transport telling the host
    // something is wrong with the host.
    const result = resultOf(
      await handleRpcMessage(
        rpc('tools/call', { name: 'get_report', arguments: { reportId: '../../etc/passwd' } }),
        deps(),
      ),
    );
    expect(result.isError).toBe(true);
    expect((result.content as { text: string }[])[0]?.text).toMatch(/is not a Dossier report id/);
  });

  // `DOS-app-mcp-tools` acceptance: the two new tools driven end-to-end through
  // the real JSON-RPC transport, not just called as functions. For an agent
  // surface this is the equivalent of clicking the button — everything between
  // `tools/call` and the rendered text is exercised.
  it('stops a run end-to-end, and says what it destroyed', async () => {
    const stopped = { ...aRun(), state: 'cancelled', finishedAt: NOW, reason: 'Stopped.' };
    const result = resultOf(
      await handleRpcMessage(
        rpc('tools/call', { name: 'stop_research', arguments: { runId: 'run_8fe3a686' } }),
        deps(async (url) =>
          url.endsWith('/stop')
            ? new Response(JSON.stringify(stopped), {
                headers: { 'content-type': 'application/json' },
              })
            : new Response('unexpected', { status: 500 }),
        ),
      ),
    );
    expect(result.isError).toBe(false);
    const text = (result.content as { text: string }[])[0]?.text ?? '';
    expect(text).toMatch(/Stopped/);
    expect(text).toMatch(/stays spent/);
  });

  it('reads a credit balance end-to-end without ever reaching the till', async () => {
    const urls: string[] = [];
    const result = resultOf(
      await handleRpcMessage(
        rpc('tools/call', { name: 'get_credits', arguments: {} }),
        deps(async (url) => {
          urls.push(url);
          return new Response(
            JSON.stringify({
              view: {
                access: 'not-subscribed',
                reason: 'Credits need a cloud subscription.',
                plans: [{ surface: 'web', label: 'Web', price: '$12 / mo' }],
                appleNote: 'The App Store price carries Apple’s cut.',
                action: 'See plans',
              },
              now: NOW,
            }),
            { headers: { 'content-type': 'application/json' } },
          );
        }),
      ),
    );
    expect(result.isError).toBe(false);
    const text = (result.content as { text: string }[])[0]?.text ?? '';
    expect(text).toMatch(/not available on this account/);
    expect(text).not.toMatch(/\$0\.00/);
    expect(urls).toEqual(['http://localhost:3100/v1/credits']);
  });

  it('names an unknown tool rather than throwing', async () => {
    const response = await handleRpcMessage(rpc('tools/call', { name: 'delete_everything' }), deps());
    if (response === null || !('error' in response)) throw new Error('expected an error');
    expect(response.error.code).toBe(JSON_RPC_ERRORS.invalidParams);
    expect(response.error.message).toMatch(/tools\/list/);
  });
});

describe('the errors', () => {
  it('refuses a batch by name rather than half-implementing it', async () => {
    const response = await handleRpcMessage([rpc('ping')], deps());
    if (response === null || !('error' in response)) throw new Error('expected an error');
    expect(response.error.code).toBe(JSON_RPC_ERRORS.invalidRequest);
    expect(response.error.message).toMatch(/Batched requests are not supported/);
  });

  it('says which methods it has when asked for one it does not', async () => {
    const response = await handleRpcMessage(rpc('resources/list'), deps());
    if (response === null || !('error' in response)) throw new Error('expected an error');
    expect(response.error.code).toBe(JSON_RPC_ERRORS.methodNotFound);
    expect(response.error.message).toMatch(/no resources, prompts or sampling/);
  });

  it('rejects a message that is not JSON-RPC 2.0, by field path', async () => {
    const response = await handleRpcMessage({ id: 1, method: 'ping' }, deps());
    if (response === null || !('error' in response)) throw new Error('expected an error');
    expect(response.error.code).toBe(JSON_RPC_ERRORS.invalidRequest);
    expect(response.error.message).toMatch(/jsonrpc/);
  });
});

describe('the fetch handler', () => {
  const post = (body: unknown, headers: Record<string, string> = {}): Request =>
    new Request('http://localhost/api/mcp', {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${TOKEN}`, ...headers },
      body: typeof body === 'string' ? body : JSON.stringify(body),
    });

  it('answers a real initialize over HTTP', async () => {
    const response = await createFetchHandler(deps())(post(rpc('initialize', {})));
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toBe('application/json');
    const body = (await response.json()) as { result: { serverInfo: unknown } };
    expect(body.result.serverInfo).toEqual({ name: 'dossier-app', version: SERVER_VERSION });
  });

  it('answers 202 with no body for a notification', async () => {
    const response = await createFetchHandler(deps())(
      post({ jsonrpc: '2.0', method: 'notifications/initialized' }),
    );
    expect(response.status).toBe(202);
    expect(await response.text()).toBe('');
  });

  it('refuses a GET rather than holding a stream open that can never carry anything', async () => {
    const response = await createFetchHandler(deps())(
      new Request('http://localhost/api/mcp', { method: 'GET' }),
    );
    expect(response.status).toBe(405);
    expect(response.headers.get('allow')).toBe('POST');
  });

  it('refuses without a token, with a bad token, and when none is configured', async () => {
    const handler = createFetchHandler(deps());
    expect((await handler(post(rpc('ping'), { authorization: '' }))).status).toBe(401);
    expect((await handler(post(rpc('ping'), { authorization: 'Bearer wrong' }))).status).toBe(401);

    // The endpoint that would otherwise be open to anyone: no configured token
    // must mean no access, never "no check". This server holds a device
    // credential that speaks for the whole fleet.
    const open = createFetchHandler({ ...deps(), tokens: [] });
    expect((await open(post(rpc('ping')))).status).toBe(401);
  });

  it('gates auth BEFORE reading the body (CP §6.1)', async () => {
    let read = false;
    const request = new Request('http://localhost/api/mcp', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(rpc('ping')),
    });
    // A body that records being read. `await request.text()` materialises the
    // payload, so an unauthenticated caller could otherwise make this process
    // read a megabyte before the 401 fires.
    const watched = new Proxy(request, {
      get(target, property, receiver) {
        if (property === 'text') {
          return async () => {
            read = true;
            return target.text();
          };
        }
        return Reflect.get(target, property, receiver) as unknown;
      },
    });

    const response = await createFetchHandler(deps())(watched);
    expect(response.status).toBe(401);
    expect(read).toBe(false);
  });

  it('refuses a body that is not JSON, and one that is too large', async () => {
    const handler = createFetchHandler(deps());

    const notJson = await handler(post('{not json'));
    expect(notJson.status).toBe(200);
    expect(((await notJson.json()) as { error: { code: number } }).error.code).toBe(
      JSON_RPC_ERRORS.parse,
    );

    const huge = await handler(post('x'.repeat(MAX_BODY_BYTES + 1)));
    expect(huge.status).toBe(413);
  });

  it('refuses a content type it does not speak', async () => {
    const response = await createFetchHandler(deps())(
      post(rpc('ping'), { 'content-type': 'text/plain' }),
    );
    expect(response.status).toBe(415);
  });

  it('never puts the device credential in a response (AC9)', async () => {
    const handler = createFetchHandler(deps());
    for (const message of [rpc('initialize', {}), rpc('tools/list'), rpc('resources/list')]) {
      const text = await (await handler(post(message))).text();
      expect(text).not.toContain('cred_0123456789abcdefghijklmnop');
      expect(text).not.toContain(TOKEN);
    }
  });
});
