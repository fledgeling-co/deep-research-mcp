/**
 * The server: one tool table, two transports (spec D2, answering APPS-00's
 * fourth open question).
 *
 * `stdio` is an agent on your own machine. Streamable HTTP is how `apps/macos`
 * and `apps/web` serve the same tools from inside themselves. They differ by
 * the four lines at the bottom of `index.ts`; the config, the client, the tools
 * and every test are shared, which is the whole reason this is one package and
 * not two — the tool table IS the documentation, and two copies of it drift.
 */

import { timingSafeEqual } from 'node:crypto';
import { FastMCP, UserError } from 'fastmcp';
import type { AppConfig } from './config.js';
import { DossierClient } from './client.js';
import { buildTools, messageForThrown } from './tools.js';

export const SERVER_NAME = 'dossier-app';
export const SERVER_VERSION = '0.1.0';

/**
 * What an agent reads before it reads any tool.
 *
 * It says what this server is NOT, first, because the failure mode is an agent
 * arriving here expecting `research_plan` and concluding the product is broken
 * when it is simply the other server (spec D3).
 */
export const INSTRUCTIONS = [
  'Drive the Dossier product: start research runs on your own Macs or in the cloud, read the',
  'reports they publish, and see the fleet and the per-key budgets behind them.',
  '',
  'This is NOT the research engine. `dossier-research-mcp` exposes research primitives —',
  '`research_plan`, `research_start`, `research_read` — and authenticates with provider API keys.',
  'This server exposes APP actions and authenticates with a paired device credential. Install both',
  'if you want both; neither proxies the other.',
  '',
  'The shape that matters:',
  '1. `check_budget`, free. Would a run of this size fit inside the per-key budgets?',
  '2. `create_research`, SPENDS MONEY (~$1-3 fast, ~$3-7 max). Returns a handle immediately; the run',
  '   then takes 4-60 minutes and continues with or without you. A budget refusal comes back here as',
  '   a result carrying every offending provider — nothing is charged and nothing has started.',
  '3. `get_research_status`. A state and an elapsed time. There is no progress percentage, because a',
  '   4-60 minute job cannot honestly compute one.',
  '4. `get_report` then `read_report_file`. Each markdown file is returned individually, and the',
  '   report URL is public — anyone can read it with no account.',
  '',
  '`app_doctor` says which of these the deployment you are pointed at can actually serve.',
].join('\n');

export type ServerDeps = { config: AppConfig; client?: DossierClient; httpTokens?: string[] };

/**
 * Constant-time comparison against every configured token (CP §4 A02).
 *
 * A length check first, because `timingSafeEqual` throws on unequal lengths —
 * and that throw is itself a length oracle if it escapes, so it is caught here
 * and answered as a plain mismatch.
 */
function tokenMatches(candidate: string, tokens: readonly string[]): boolean {
  const given = Buffer.from(candidate);
  let matched = false;
  for (const token of tokens) {
    const expected = Buffer.from(token);
    // No early return: the loop runs to the end whatever it finds, so the time
    // taken does not reveal which token position matched.
    if (expected.length === given.length && timingSafeEqual(expected, given)) matched = true;
  }
  return matched;
}

export function createServer(deps: ServerDeps): FastMCP {
  const client = deps.client ?? new DossierClient(deps.config);
  const tokens = deps.httpTokens ?? [];

  const server = new FastMCP({
    name: SERVER_NAME,
    version: SERVER_VERSION,
    instructions: INSTRUCTIONS,
    ...(tokens.length > 0
      ? {
          authenticate: async (request: { headers: Record<string, string | string[] | undefined> }) => {
            const header = request.headers.authorization;
            const value = typeof header === 'string' ? header.replace(/^Bearer\s+/i, '') : '';
            if (value.length === 0 || !tokenMatches(value, tokens)) {
              throw new Response('Unauthorized', { status: 401 });
            }
            return {};
          },
        }
      : {}),
    health: { enabled: true, path: '/health' },
  });

  for (const tool of buildTools({ client, config: deps.config })) {
    server.addTool({
      name: tool.name,
      description: tool.description,
      annotations: tool.annotations,
      parameters: tool.parameters,
      execute: async (args: unknown): Promise<string> => {
        try {
          return await tool.execute(args);
        } catch (error) {
          // A malformed argument IS an error — unlike a budget refusal, which
          // is the correct outcome of a correct request and comes back as a
          // result. `UserError` is what fastmcp shows the caller instead of a
          // stack trace, so the fix reaches whoever can apply it (spec D10).
          const stated = messageForThrown(error);
          if (stated !== null) throw new UserError(stated);
          throw error;
        }
      },
    });
  }

  return server;
}
