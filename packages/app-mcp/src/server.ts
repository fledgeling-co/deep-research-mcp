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

import { FastMCP, UserError } from 'fastmcp';
import type { AppConfig } from './config.js';
import { INSTRUCTIONS, SERVER_NAME, SERVER_VERSION } from './identity.js';
import { bearerFrom, tokenMatches } from './auth.js';
import { DossierClient } from './client.js';
import { buildTools, messageForThrown } from './tools.js';

export { INSTRUCTIONS, SERVER_NAME, SERVER_VERSION } from './identity.js';

export type ServerDeps = { config: AppConfig; client?: DossierClient; httpTokens?: string[] };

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
            const value = bearerFrom(typeof header === 'string' ? header : null);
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
