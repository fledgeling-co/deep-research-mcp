import { existsSync } from 'node:fs';
import { createConnection } from 'node:net';
import { resolve } from 'node:path';
import { E2E_MONGODB_URI, E2E_REDIS_URL } from './e2e/support/env';

/**
 * Preflight. Turns the harness's own misconfiguration into ONE clear sentence
 * instead of a wall of test failures that each name a different symptom.
 *
 * The item that produced this file measured a fresh worktree three ways
 * (`docs/specs/spec-DOS-e2e-worktree-env.md`). Two of the three failure modes
 * were invisible from the test output:
 *
 *   - **Unbuilt workspace packages.** `pnpm install` does not build them, so
 *     `@dossier/contract/dist` does not exist, so `apps/api` cannot start, so
 *     Playwright aborts with `Process from config.webServer was not able to
 *     start` and runs ZERO tests. A run that reports no counts at all is the
 *     easiest of all outcomes to misread as "nothing to see".
 *   - **No database.** Every session-dependent case fails on its own assertion
 *     message rather than on the missing service, so 17 failures name
 *     `dev-login must be enabled` and none of them names Mongo.
 *
 * Checked here, both answer in one line and name the command that fixes them.
 */

const PROBE_TIMEOUT_MS = 2_000;

/** Is something listening? `nc -z` in nine lines, because `/dev/tcp` is a bash-ism. */
async function reachable(host: string, port: number): Promise<boolean> {
  return new Promise((done) => {
    const socket = createConnection({ host, port });
    const finish = (ok: boolean) => {
      socket.destroy();
      done(ok);
    };
    socket.setTimeout(PROBE_TIMEOUT_MS);
    socket.once('connect', () => finish(true));
    socket.once('timeout', () => finish(false));
    socket.once('error', () => finish(false));
  });
}

/** `mongodb://127.0.0.1:27017/db` → `{ host, port }`, without pulling in a driver. */
function hostPort(uri: string, fallbackPort: number): { host: string; port: number } {
  const match = /^[a-z]+:\/\/(?:[^@/]*@)?([^:/?]+)(?::(\d+))?/.exec(uri);
  return {
    host: match?.[1] ?? '127.0.0.1',
    port: match?.[2] === undefined ? fallbackPort : Number(match[2]),
  };
}

export default async function globalSetup(): Promise<void> {
  const problems: string[] = [];

  // 1. The workspace packages the servers import at runtime.
  //
  // `apps/api` requires `@dossier/contract/dist/index.js` through a CJS
  // resolution that has no fallback to source. A fresh worktree has the
  // symlink and not the build.
  const contractDist = resolve(process.cwd(), '../../packages/contract/dist/index.js');
  if (!existsSync(contractDist)) {
    problems.push(
      'The workspace packages are not built, so apps/api cannot start and NO test can run.\n' +
        `      missing: ${contractDist}\n` +
        '      fix:     pnpm exec turbo run build   (from the repo root)',
    );
  }

  // 2. The services the app talks to. Named separately because "Mongo is down"
  //    and "Redis is down" have different fixes and the suite cannot tell you
  //    which from a failed sign-in.
  const mongo = hostPort(E2E_MONGODB_URI, 27017);
  if (!(await reachable(mongo.host, mongo.port))) {
    problems.push(
      `No MongoDB at ${mongo.host}:${mongo.port}, so the session lane cannot sign in.\n` +
        `      uri: ${E2E_MONGODB_URI}   (override with E2E_MONGODB_URI)\n` +
        '      fix: docker run -d -p 27017:27017 --name dossier-e2e-mongo mongo:7',
    );
  }

  const redis = hostPort(E2E_REDIS_URL, 6379);
  if (!(await reachable(redis.host, redis.port))) {
    problems.push(
      `No Redis at ${redis.host}:${redis.port}, so minting a session throws.\n` +
        `      url: ${E2E_REDIS_URL}   (override with E2E_REDIS_URL)\n` +
        '      fix: docker run -d -p 6379:6379 --name dossier-e2e-redis redis:7-alpine',
    );
  }

  if (problems.length > 0) {
    throw new Error(
      `\n\nThe e2e harness cannot run. ${problems.length} problem(s):\n\n` +
        problems.map((p, i) => `  ${i + 1}. ${p}`).join('\n\n') +
        '\n\nNothing here is a secret — the harness supplies its own environment\n' +
        '(apps/web/e2e/support/env.ts). A missing .env.local is not the cause.\n',
    );
  }
}
