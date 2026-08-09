#!/usr/bin/env node
/**
 * CLI entry point.
 *
 *   dossier-app-mcp                    # stdio — what an MCP client launches
 *   dossier-app-mcp --transport http   # streamable HTTP, for a host process
 *
 * Nothing is written to stdout except the MCP protocol. On stdio a stray
 * `console.log` corrupts the stream and the client reports a parse error rather
 * than a mistake, so every diagnostic goes to stderr.
 */

import { ConfigError, loadConfig } from './config.js';
import { SERVER_VERSION, createServer } from './server.js';

/** Comma-separated bearer tokens the HTTP transport accepts. */
export const HTTP_TOKENS_VAR = 'DOSSIER_APP_MCP_HTTP_TOKENS';
/** Deliberate opt-out, for a port already protected by something else. */
export const HTTP_ANONYMOUS_VAR = 'DOSSIER_APP_MCP_HTTP_ALLOW_ANONYMOUS';
export const HTTP_PORT_VAR = 'DOSSIER_APP_MCP_HTTP_PORT';
/**
 * Which interface the HTTP transport binds.
 *
 * `apps/macos` sets this to `127.0.0.1`: the Mac hosts the server for agents on
 * that machine, and a port bound to every interface would put a tool that spends
 * money on the LAN. Left unset the transport binds whatever fastmcp defaults to,
 * which is the right answer for a container that IS the network boundary.
 */
export const HTTP_HOST_VAR = 'DOSSIER_APP_MCP_HTTP_HOST';
export const DEFAULT_HTTP_PORT = 8788;

/** `--host` accepts a hostname or an IP literal, and nothing that needs quoting. */
const HOST_PATTERN = /^[A-Za-z0-9.:_-]{1,255}$/;

type Args = { transport: 'stdio' | 'http'; port?: number; host?: string };

const USAGE = `dossier-app-mcp ${SERVER_VERSION}

The Dossier app MCP server: start research runs, read reports, budgets and fleet.
App actions, not research primitives — for those, install dossier-research-mcp.

Usage:
  dossier-app-mcp [--transport stdio|http] [--port <n>] [--host <addr>]

Options:
  --transport   stdio (default) or http (streamable HTTP)
  --port        HTTP port (default $${HTTP_PORT_VAR} or ${DEFAULT_HTTP_PORT})
  --host        Interface to bind, e.g. 127.0.0.1 (default $${HTTP_HOST_VAR})
  -v, --version
  -h, --help

Required environment:
  DOSSIER_CLOUD_URL             The Dossier deployment — ours, yours, or http://localhost:3100
  DOSSIER_DEVICE_CREDENTIAL     The credential this device was given when it paired

Optional:
  DOSSIER_API_URL               Where /v1 is served. Defaults to DOSSIER_CLOUD_URL
  DOSSIER_TIMEOUT_MS            Per-request ceiling. Default 20000
  ${HTTP_TOKENS_VAR}   Bearer tokens the HTTP transport accepts
`;

export function parseArgs(argv: readonly string[]): Args {
  let transport: 'stdio' | 'http' = 'stdio';
  let port: number | undefined;
  let host: string | undefined;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--transport') {
      const value = argv[i + 1];
      if (value !== 'stdio' && value !== 'http') {
        throw new Error(`--transport must be "stdio" or "http" (got "${value ?? ''}")`);
      }
      transport = value;
      i += 1;
    } else if (arg === '--port') {
      const value = Number(argv[i + 1]);
      if (!Number.isInteger(value) || value < 1 || value > 65535) {
        throw new Error(`--port must be a valid port number (got "${argv[i + 1] ?? ''}")`);
      }
      port = value;
      i += 1;
    } else if (arg === '--host') {
      const value = argv[i + 1] ?? '';
      if (!HOST_PATTERN.test(value)) {
        throw new Error(`--host must be a hostname or IP literal (got "${value}")`);
      }
      host = value;
      i += 1;
    } else if (arg === '--version' || arg === '-v') {
      process.stderr.write(`dossier-app-mcp ${SERVER_VERSION}\n`);
      process.exit(0);
    } else if (arg === '--help' || arg === '-h') {
      process.stderr.write(USAGE);
      process.exit(0);
    } else {
      // Unknown flags are refused rather than ignored. The engine records why:
      // `--http`, a plausible guess for `--transport http`, silently started a
      // stdio server and the operator got no hint that it had not happened.
      throw new Error(`Unknown argument "${arg ?? ''}". Run with --help for usage.`);
    }
  }
  return {
    transport,
    ...(port === undefined ? {} : { port }),
    ...(host === undefined ? {} : { host }),
  };
}

export function httpTokensFrom(env: NodeJS.ProcessEnv): string[] {
  return (env[HTTP_TOKENS_VAR] || '')
    .split(',')
    .map((token) => token.trim())
    .filter((token) => token.length > 0);
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  const config = loadConfig();
  const tokens = httpTokensFrom(process.env);
  const server = createServer({ config, httpTokens: tokens });

  process.stderr.write(
    `dossier-app-mcp ${SERVER_VERSION} · app ${config.cloudUrl} · api ${config.apiUrl}\n`,
  );
  for (const warning of config.warnings) process.stderr.write(`WARNING: ${warning}\n`);

  if (args.transport === 'http') {
    const port = args.port ?? Number(process.env[HTTP_PORT_VAR] || DEFAULT_HTTP_PORT);

    // Inherited verbatim from the engine's reasoning, because the exposure is
    // the same shape: an unauthenticated port here reaches a tool that spends
    // money AND carries a device credential that speaks for the whole fleet. A
    // stderr line is easy to miss and impossible to act on afterwards; refusing
    // to start is not. The opt-out exists because the Mac app binding loopback
    // is a legitimate deployment — but it has to be chosen.
    if (tokens.length === 0 && (process.env[HTTP_ANONYMOUS_VAR] || '').trim().length === 0) {
      process.stderr.write(
        `REFUSING TO START: HTTP transport with no ${HTTP_TOKENS_VAR} set.\n` +
          'Every tool would be reachable without authentication, including the one that spends money,\n' +
          "and this server holds a device credential that speaks for the whole fleet.\n" +
          `Set ${HTTP_TOKENS_VAR}=<token>[,<token>], or ${HTTP_ANONYMOUS_VAR}=1 if this port is\n` +
          'already protected by something else (loopback inside the Mac app, a reverse proxy, a sidecar).\n',
      );
      process.exitCode = 78; // EX_CONFIG
      return;
    }
    if (tokens.length === 0) {
      process.stderr.write(
        `WARNING: HTTP transport running ANONYMOUSLY by explicit opt-in on port ${String(port)}.\n`,
      );
    }

    const host = args.host ?? (process.env[HTTP_HOST_VAR] || '').trim();
    await server.start({
      transportType: 'httpStream',
      httpStream: { port, ...(host.length === 0 ? {} : { host }) },
    });
    // `localhost`, not `127.0.0.1`. fastmcp binds the hostname, which resolves
    // to ::1 first on macOS — printing the v4 literal advertises an address
    // that refuses the connection, which a smoke test caught by trying it.
    process.stderr.write(
      `Listening on http://${host.length === 0 ? 'localhost' : host}:${String(port)}/mcp\n`,
    );
    return;
  }

  await server.start({ transportType: 'stdio' });
}

// `import.meta.main` is not available on every Node this package supports, so
// the guard is the classic argv comparison. Without it, importing this module
// from a test would start a server.
const invokedDirectly = process.argv[1] !== undefined && process.argv[1].endsWith('index.js');

if (invokedDirectly) {
  main().catch((error: unknown) => {
    const message = error instanceof Error ? error.message : String(error);
    // A configuration mistake is not a crash — it is a sentence naming the
    // variable to set, and it exits EX_CONFIG so a supervisor can tell the two
    // apart.
    if (error instanceof ConfigError) {
      process.stderr.write(`${message}\n`);
      process.exit(78);
    }
    process.stderr.write(`Fatal: ${message}\n`);
    process.exit(1);
  });
}
