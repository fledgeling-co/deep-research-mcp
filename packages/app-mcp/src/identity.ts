/**
 * Who this server says it is, and what it tells an agent before any tool.
 *
 * Split out of `server.ts` so a host can serve the same identity without
 * importing `fastmcp`. `apps/web` mounts the tool table through `rpc.ts`; making
 * it reach into `server.ts` for three constants would pull the whole fastmcp
 * dependency tree into a Next.js server bundle that never starts a fastmcp
 * server.
 */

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
