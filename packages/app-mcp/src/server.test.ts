import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { CLOUD_URL_VAR, CREDENTIAL_VAR, loadConfig } from './config.js';
import { DossierClient, type FetchLike } from './client.js';
import { INSTRUCTIONS, SERVER_NAME, SERVER_VERSION, createServer } from './server.js';
import { DEFAULT_HTTP_PORT, httpTokensFrom, parseArgs } from './index.js';
import { buildTools } from './tools.js';

const config = loadConfig({
  [CLOUD_URL_VAR]: 'http://localhost:3100',
  [CREDENTIAL_VAR]: 'cred_0123456789abcdefghijklmnop',
});
const fetchImpl: FetchLike = async () => new Response('{}');

describe('createServer', () => {
  it('builds without touching the network', () => {
    const server = createServer({ config, client: new DossierClient(config, fetchImpl) });
    expect(server).toBeDefined();
  });

  // AC9: both transports serve the SAME table. It is built once, from one
  // function, which is what makes that true by construction rather than by
  // discipline.
  it('registers every tool from the one table', () => {
    const table = buildTools({ client: new DossierClient(config, fetchImpl), config });
    expect(table).toHaveLength(10);
    // Registration would throw on a duplicate name or a malformed schema, so a
    // server that constructs is a table fastmcp accepted whole.
    expect(() =>
      createServer({ config, client: new DossierClient(config, fetchImpl) }),
    ).not.toThrow();
  });

  it('accepts tokens for the HTTP transport without changing the table', () => {
    expect(() =>
      createServer({
        config,
        client: new DossierClient(config, fetchImpl),
        httpTokens: ['tok_a', 'tok_b'],
      }),
    ).not.toThrow();
  });
});

describe('the instructions an agent reads first', () => {
  it('says what this server is not, before what it is', () => {
    // The failure mode is an agent arriving expecting research_plan and
    // concluding the product is broken.
    expect(INSTRUCTIONS).toMatch(/NOT the research engine/);
    expect(INSTRUCTIONS).toMatch(/dossier-research-mcp/);
    expect(INSTRUCTIONS).toMatch(/neither proxies the other/);
  });

  it('states the cost and that a handle comes back immediately', () => {
    expect(INSTRUCTIONS).toMatch(/SPENDS MONEY/);
    expect(INSTRUCTIONS).toMatch(/\$1-3 fast, ~\$3-7 max/);
    expect(INSTRUCTIONS).toMatch(/Returns a handle immediately/);
  });

  it('states the no-percentage rule where an agent will read it', () => {
    expect(INSTRUCTIONS).toMatch(/no progress percentage/i);
  });

  it('names the server for the product, not for the transport', () => {
    expect(SERVER_NAME).toBe('dossier-app');
  });
});

describe('parseArgs', () => {
  it('defaults to stdio, which is what an MCP client launches', () => {
    expect(parseArgs([])).toEqual({ transport: 'stdio' });
  });

  it('takes a transport and a port', () => {
    // `--host` is what lets apps/macos bind loopback: a Mac hosting this for
    // agents on that machine must not put a money-spending tool on the LAN.
    expect(parseArgs(['--transport', 'http', '--port', '9000', '--host', '127.0.0.1'])).toEqual({
      transport: 'http',
      port: 9000,
      host: '127.0.0.1',
    });
    expect(parseArgs(['--transport', 'http', '--port', '9000'])).toEqual({
      transport: 'http',
      port: 9000,
    });
  });

  // The engine records this one: `--http` silently started a stdio server and
  // the operator got no hint that what they asked for had not happened.
  it('refuses an unknown flag rather than ignoring it', () => {
    expect(() => parseArgs(['--http'])).toThrow(/Unknown argument/);
    expect(() => parseArgs(['--transport', 'grpc'])).toThrow(/must be "stdio" or "http"/);
    expect(() => parseArgs(['--port', '0'])).toThrow(/valid port/);
    expect(() => parseArgs(['--port', '99999'])).toThrow(/valid port/);
    expect(() => parseArgs(['--host', 'evil host; rm -rf /'])).toThrow(/hostname or IP literal/);
    expect(() => parseArgs(['--host'])).toThrow(/hostname or IP literal/);
  });

  it("has a default HTTP port that is not the engine's", () => {
    // Both servers can run on one machine, and two servers fighting for 8787
    // is a confusing failure to debug.
    expect(DEFAULT_HTTP_PORT).toBe(8788);
  });
});

describe('httpTokensFrom', () => {
  it('splits, trims and drops empties', () => {
    expect(httpTokensFrom({ DOSSIER_APP_MCP_HTTP_TOKENS: ' a , b ,, c ' })).toEqual(['a', 'b', 'c']);
  });

  it('reads absent and present-but-empty the same way', () => {
    expect(httpTokensFrom({})).toEqual([]);
    expect(httpTokensFrom({ DOSSIER_APP_MCP_HTTP_TOKENS: '' })).toEqual([]);
    expect(httpTokensFrom({ DOSSIER_APP_MCP_HTTP_TOKENS: '   ' })).toEqual([]);
  });
});

describe('the advertised version', () => {
  it('is the version the package publishes', () => {
    // What the MCP handshake tells a client it is talking to. A drift between
    // this and `package.json` makes a client report a version that was never
    // released, and the engine's release workflow checks the same thing for the
    // same reason — but a check that only runs on a tag is a check nobody sees
    // fail until they are publishing.
    const manifest = JSON.parse(
      readFileSync(
        join(resolve(dirname(fileURLToPath(import.meta.url)), '..'), 'package.json'),
        'utf8',
      ),
    ) as { version: string };
    expect(SERVER_VERSION).toBe(manifest.version);
  });
});
