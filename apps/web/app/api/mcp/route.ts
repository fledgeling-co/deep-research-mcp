import 'server-only';
import {
  ConfigError,
  createFetchHandler,
  loadConfig,
  type AppConfig,
} from 'dossier-app-mcp/rpc';

/**
 * The app MCP server, hosted in-process (`DOS-app-mcp-publish`, spec D6).
 *
 * An agent on a machine that can reach this deployment points at
 * `<origin>/api/mcp` and gets the same ten tools `npx dossier-app-mcp` serves —
 * the same table, from the same `buildTools`, because the tool table is the
 * documentation and two copies of it drift (`DOS-app-mcp` D2).
 *
 * ### Why this refuses rather than defaults
 *
 * `packages/app-mcp`'s standalone HTTP transport lets an operator opt into
 * running anonymously, because a Mac binding loopback is a legitimate
 * deployment. **A Next.js route has no such case**: it is on the public internet
 * by construction, and every tool behind it reaches a device credential that
 * speaks for the whole fleet — including the one tool that spends money. So a
 * deployment with no token configured answers 503 and names the variable, and
 * there is no opt-out to find.
 *
 * ### What this is not
 *
 * Per-user. The credential is the deployment's own, so every caller with a token
 * drives the same fleet. Serving one route per signed-in user means the fleet
 * identity has to come from the session rather than from configuration, which is
 * a different feature with a different threat model — recorded in the spec as
 * assumption A4 rather than half-built here.
 */

export const runtime = 'nodejs';
// Nothing here is cacheable: every request is a tool call against live state.
export const dynamic = 'force-dynamic';

export const MCP_TOKENS_VAR = 'DOSSIER_APP_MCP_HTTP_TOKENS';

type Ready = { ok: true; handle: (request: Request) => Promise<Response> };
type NotReady = { ok: false; message: string };

function tokensFrom(env: NodeJS.ProcessEnv): string[] {
  // `||` rather than `??`: a committed `.env.example` carries `NAME=` — present
  // but empty — and `??` would pass that straight through as a configured
  // token list of one empty string (CP §6.8).
  return (env[MCP_TOKENS_VAR] || '')
    .split(',')
    .map((token) => token.trim())
    .filter((token) => token.length > 0);
}

/**
 * Built per request rather than at module load.
 *
 * A missing variable must answer 503 with a sentence naming it, not throw during
 * route-module evaluation — which in Next surfaces as a 500 with a stack and
 * takes the whole route out even for the request that would have explained it.
 */
function resolve(env: NodeJS.ProcessEnv): Ready | NotReady {
  const tokens = tokensFrom(env);
  if (tokens.length === 0) {
    return {
      ok: false,
      message:
        `The MCP endpoint is not configured. Set ${MCP_TOKENS_VAR} to one or more comma-separated ` +
        'bearer tokens. There is deliberately no anonymous mode here: this endpoint is public and ' +
        'the tools behind it spend money and speak for the whole device fleet.',
    };
  }

  let config: AppConfig;
  try {
    config = loadConfig(env);
  } catch (error: unknown) {
    if (error instanceof ConfigError) return { ok: false, message: error.message };
    throw error;
  }

  return { ok: true, handle: createFetchHandler({ config, tokens }) };
}

function unavailable(message: string): Response {
  return new Response(JSON.stringify({ error: message }), {
    status: 503,
    headers: { 'content-type': 'application/json' },
  });
}

export async function POST(request: Request): Promise<Response> {
  const resolved = resolve(process.env);
  if (!resolved.ok) return unavailable(resolved.message);
  return resolved.handle(request);
}

/**
 * Answered here rather than left to Next's 405, so the reason is stated.
 *
 * The streamable-HTTP transport uses `GET` to open a server-initiated event
 * stream. This server is stateless and has nothing to send on one, and a client
 * holding a socket open for events that cannot arrive is worse than a refusal
 * that says so.
 */
export async function GET(request: Request): Promise<Response> {
  const resolved = resolve(process.env);
  if (!resolved.ok) return unavailable(resolved.message);
  return resolved.handle(request);
}
