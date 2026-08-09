/**
 * MCP without a transport, so a host can serve this server from inside itself.
 *
 * `DOS-app-mcp` DC-3 deferred hosting the server in-process from `apps/macos`
 * and `apps/web`, and its D2 already contains the argument that decides how:
 * *"the tool table IS the documentation, and two copies of it drift."* A host
 * therefore does not re-declare tools. It calls `buildTools` — the same function
 * `server.ts` registers with fastmcp — and this file turns JSON-RPC into calls
 * on it.
 *
 * ### Why not the MCP SDK's own HTTP transport
 *
 * `StreamableHTTPServerTransport` speaks Node's `IncomingMessage`/
 * `ServerResponse`. A Next.js route handler is handed a Web `Request` and must
 * return a Web `Response`, so using it means a stream shim, plus a dependency
 * this package does not otherwise have. What it would buy is session management
 * and server-initiated SSE — neither of which this server has anything to put
 * in, because every tool here is one HTTP round trip to a deployment and holds
 * no state between calls.
 *
 * So this handles the five methods a stateless tools-only server needs and
 * answers everything else with a proper JSON-RPC error. The `npx` path still
 * goes through fastmcp and the SDK underneath it, so the reference
 * implementation is what a stranger installing this package gets; this is the
 * in-process convenience.
 *
 * ### Stateless, and saying so
 *
 * Every POST carries a complete JSON-RPC message and the reply is a single JSON
 * object. There is no session id because there is no session, and a `GET` for a
 * server-initiated stream is answered `405` rather than left to hang — the MCP
 * streamable-HTTP transport permits a server to offer no stream, and a socket
 * held open forever by a client waiting for events that cannot arrive is worse
 * than a stated refusal.
 */

import { z } from 'zod';
import { bearerFrom, tokenMatches } from './auth.js';
import { DossierClient } from './client.js';
import type { AppConfig } from './config.js';
import { INSTRUCTIONS, SERVER_NAME, SERVER_VERSION } from './identity.js';
import { buildTools, messageForThrown, type ToolDefinition } from './tools.js';

/**
 * A host imports one module. `apps/web`'s route handler needs the config loader
 * and the handler factory, and making it reach into three subpaths for that
 * would be three chances for one of them to import `fastmcp` by accident.
 */
export { ConfigError, loadConfig, type AppConfig } from './config.js';
export { DossierClient } from './client.js';
export { INSTRUCTIONS, SERVER_NAME, SERVER_VERSION } from './identity.js';
export type { ToolDefinition } from './tools.js';

/**
 * The versions this handler will agree to.
 *
 * Copied from the MCP SDK's `SUPPORTED_PROTOCOL_VERSIONS` rather than imported:
 * the SDK is a transitive dependency of `fastmcp`, not a declared dependency of
 * this package, and reaching into one is how a package breaks on a lockfile
 * change it had no part in. The negotiation below is what makes the copy safe —
 * a client asking for a version not in this list gets this server's preference
 * and decides for itself, which is what the spec prescribes.
 */
export const SUPPORTED_PROTOCOL_VERSIONS = [
  '2025-11-25',
  '2025-06-18',
  '2025-03-26',
  '2024-11-05',
  '2024-10-07',
] as const;
export const PREFERRED_PROTOCOL_VERSION = SUPPORTED_PROTOCOL_VERSIONS[0];

export const JSON_RPC_ERRORS = {
  parse: -32700,
  invalidRequest: -32600,
  methodNotFound: -32601,
  invalidParams: -32602,
  internal: -32603,
} as const;

export type JsonRpcId = string | number | null;

export type JsonRpcResponse =
  | { jsonrpc: '2.0'; id: JsonRpcId; result: unknown }
  | { jsonrpc: '2.0'; id: JsonRpcId; error: { code: number; message: string } };

/**
 * The envelope, parsed rather than cast.
 *
 * A JSON-RPC message arriving over HTTP is untrusted input and gets a runtime
 * schema like every other trust boundary in this package (CP §1). `id` is
 * absent on a notification and that absence is the whole difference between a
 * message that gets a reply and one that does not, so it is optional here
 * rather than nullable.
 */
const messageSchema = z.object({
  jsonrpc: z.literal('2.0'),
  id: z.union([z.string().max(512), z.number(), z.null()]).optional(),
  method: z.string().min(1).max(128),
  params: z.unknown().optional(),
});

const callParamsSchema = z.object({
  name: z.string().min(1).max(128),
  arguments: z.unknown().optional(),
});

const initializeParamsSchema = z.object({
  protocolVersion: z.string().max(64).optional(),
});

export type RpcDeps = {
  config: AppConfig;
  client?: DossierClient;
  /** Injected in tests; built from `config` otherwise. */
  tools?: ToolDefinition[];
  /** Defaults to the same string the stdio transport hands over. */
  instructions?: string;
  version?: string;
};

function ok(id: JsonRpcId, result: unknown): JsonRpcResponse {
  return { jsonrpc: '2.0', id, result };
}

function fail(id: JsonRpcId, code: number, message: string): JsonRpcResponse {
  return { jsonrpc: '2.0', id, error: { code, message } };
}

/**
 * The JSON Schema an MCP client reads to know how to call a tool.
 *
 * Zod 4 emits this itself, so there is no second description of a tool's
 * arguments anywhere — the `parameters` schema the fastmcp path registers is the
 * one converted here, and `.describe()` text on each field survives into it.
 */
function inputSchemaOf(tool: ToolDefinition): unknown {
  return z.toJSONSchema(tool.parameters, { io: 'input' });
}

export function toolsOf(deps: RpcDeps): ToolDefinition[] {
  return (
    deps.tools ??
    buildTools({ client: deps.client ?? new DossierClient(deps.config), config: deps.config })
  );
}

/**
 * Handle one message. `null` means "this was a notification; say nothing".
 *
 * Notifications are the reason this returns a union rather than always a
 * response: replying to one is a protocol violation, and a handler that cannot
 * express silence ends up sending `{"result":null}` to a client that will log it
 * as an unexpected message for ever.
 */
export async function handleRpcMessage(
  raw: unknown,
  deps: RpcDeps,
): Promise<JsonRpcResponse | null> {
  if (Array.isArray(raw)) {
    // JSON-RPC batching was removed from MCP in 2025-06-18. Refusing it by name
    // is more useful than half-implementing it.
    return fail(
      null,
      JSON_RPC_ERRORS.invalidRequest,
      'Batched requests are not supported. Send one JSON-RPC message per request.',
    );
  }

  const parsed = messageSchema.safeParse(raw);
  if (!parsed.success) {
    return fail(
      null,
      JSON_RPC_ERRORS.invalidRequest,
      `Not a JSON-RPC 2.0 message. Fields at fault: ${parsed.error.issues
        .map((issue) => issue.path.join('.') || '(root)')
        .join(', ')}.`,
    );
  }

  const { method, params } = parsed.data;
  const id: JsonRpcId = parsed.data.id ?? null;
  const isNotification = parsed.data.id === undefined;

  switch (method) {
    case 'initialize': {
      const requested = initializeParamsSchema.safeParse(params ?? {});
      const asked = requested.success ? requested.data.protocolVersion : undefined;
      const version =
        asked !== undefined &&
        (SUPPORTED_PROTOCOL_VERSIONS as readonly string[]).includes(asked)
          ? asked
          : PREFERRED_PROTOCOL_VERSION;
      return ok(id, {
        protocolVersion: version,
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: SERVER_NAME, version: deps.version ?? SERVER_VERSION },
        instructions: deps.instructions ?? INSTRUCTIONS,
      });
    }

    case 'notifications/initialized':
    case 'notifications/cancelled':
      return null;

    case 'ping':
      return isNotification ? null : ok(id, {});

    case 'tools/list':
      return ok(id, {
        tools: toolsOf(deps).map((tool) => ({
          name: tool.name,
          description: tool.description,
          inputSchema: inputSchemaOf(tool),
          // The annotations travel. `create_research` carries
          // `readOnlyHint: false` and says SPENDS MONEY, and a host that dropped
          // them would present the one paid tool in this product as free to
          // retry — the exact defect the engine's own server records.
          annotations: tool.annotations,
        })),
      });

    case 'tools/call': {
      const call = callParamsSchema.safeParse(params ?? {});
      if (!call.success) {
        return fail(
          id,
          JSON_RPC_ERRORS.invalidParams,
          'tools/call needs a `name` and optional `arguments`.',
        );
      }
      const tool = toolsOf(deps).find((candidate) => candidate.name === call.data.name);
      if (tool === undefined) {
        return fail(
          id,
          JSON_RPC_ERRORS.invalidParams,
          `No tool named ${JSON.stringify(call.data.name)}. Call tools/list for the ten this server has.`,
        );
      }

      try {
        const text = await tool.execute(call.data.arguments ?? {});
        return ok(id, { content: [{ type: 'text', text }], isError: false });
      } catch (error: unknown) {
        // A refusal is a RESULT, not an exception (spec D10) — a budget refusal
        // never reaches here. What does is a malformed argument, and MCP's own
        // convention is that a tool's failure is an `isError` result rather than
        // a protocol error, so the model can read it and fix its call.
        const stated = messageForThrown(error);
        const message = stated ?? (error instanceof Error ? error.message : String(error));
        return ok(id, { content: [{ type: 'text', text: message }], isError: true });
      }
    }

    default:
      return isNotification
        ? null
        : fail(
            id,
            JSON_RPC_ERRORS.methodNotFound,
            `This server implements initialize, ping, tools/list and tools/call. It does not implement ${JSON.stringify(method)} — it has no resources, prompts or sampling.`,
          );
  }
}

// ── the fetch handler ────────────────────────────────────────────────────────

/**
 * A body larger than this is refused before it is parsed.
 *
 * A research question is capped at 20,000 characters by the contract and every
 * other argument is smaller, so this is generous by two orders of magnitude and
 * still bounds what an unauthenticated caller can make this process allocate.
 */
export const MAX_BODY_BYTES = 1024 * 1024;

export type FetchHandlerDeps = RpcDeps & {
  /** Bearer tokens this endpoint accepts. An empty list refuses every request. */
  tokens: readonly string[];
};

const JSON_HEADERS = { 'content-type': 'application/json' } as const;

function problem(status: number, message: string, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify({ error: message }), {
    status,
    headers: { ...JSON_HEADERS, ...headers },
  });
}

/**
 * Wrap the handler as a standard `(Request) => Promise<Response>`.
 *
 * Web-standard types on both sides, so the same function serves a Next.js route
 * handler, a Nest controller, a Bun server or a Deno one, with no framework
 * import in this package.
 *
 * **Auth gates run before the body is read** (CP §6.1). `await request.text()`
 * materialises the payload, so an unauthenticated caller would otherwise be able
 * to make this process read a megabyte before the 401 fires.
 */
export function createFetchHandler(deps: FetchHandlerDeps) {
  return async function handle(request: Request): Promise<Response> {
    if (request.method !== 'POST') {
      return problem(
        405,
        'This MCP endpoint is POST-only. It is stateless and serves no server-initiated event stream, so there is nothing to GET.',
        { allow: 'POST' },
      );
    }

    const token = bearerFrom(request.headers.get('authorization'));
    if (deps.tokens.length === 0 || token.length === 0 || !tokenMatches(token, deps.tokens)) {
      return problem(401, 'A bearer token is required.', {
        'www-authenticate': 'Bearer realm="dossier-app-mcp"',
      });
    }

    const contentType = request.headers.get('content-type') ?? '';
    if (!contentType.toLowerCase().includes('application/json')) {
      return problem(415, 'Send application/json.');
    }

    const declared = Number(request.headers.get('content-length') ?? '0');
    if (Number.isFinite(declared) && declared > MAX_BODY_BYTES) {
      return problem(413, `Bodies are capped at ${MAX_BODY_BYTES} bytes.`);
    }

    const body = await request.text();
    // The header is a claim; this is the measurement. A chunked request declares
    // no length at all, so without this the cap would be advisory.
    if (Buffer.byteLength(body, 'utf8') > MAX_BODY_BYTES) {
      return problem(413, `Bodies are capped at ${MAX_BODY_BYTES} bytes.`);
    }

    let message: unknown;
    try {
      message = JSON.parse(body);
    } catch {
      return new Response(
        JSON.stringify(fail(null, JSON_RPC_ERRORS.parse, 'That request body is not JSON.')),
        { status: 200, headers: JSON_HEADERS },
      );
    }

    let response: JsonRpcResponse | null;
    try {
      response = await handleRpcMessage(message, deps);
    } catch (error: unknown) {
      // Anything reaching here is this server's own fault, and the caller gets a
      // JSON-RPC internal error rather than a stack trace (CP §4 A05).
      response = fail(
        null,
        JSON_RPC_ERRORS.internal,
        error instanceof Error ? error.message : 'The server failed to handle that message.',
      );
    }

    // 202 with no body is what the streamable-HTTP transport prescribes for a
    // message that has no reply.
    if (response === null) return new Response(null, { status: 202 });

    return new Response(JSON.stringify(response), { status: 200, headers: JSON_HEADERS });
  };
}
