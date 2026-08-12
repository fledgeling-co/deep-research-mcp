/**
 * The tarball, proved rather than assumed.
 *
 * `DOS-app-mcp` could be written but not shipped: a `workspace:*` dependency on
 * a private package installs from nowhere, so `npx dossier-app-mcp` — the whole
 * point of the server — was unreachable to anyone without the repo. This test is
 * what makes the fix checkable.
 *
 * It packs the real tarball, extracts it **outside the workspace**, satisfies
 * only the dependencies the manifest declares, and then uses it: runs the
 * binary, and typechecks a consumer against the published types.
 *
 * ### Why out-of-workspace matters, concretely
 *
 * The first bundle this build produced passed typecheck, packed cleanly, and
 * died on its first line with `Dynamic require of "zod" is not supported` —
 * esbuild's shim for a CommonJS `require` of an external package it could not
 * rewrite. Nothing in the package's own suite could see it, because inside the
 * workspace nothing ever loads `dist/`.
 *
 * ### What this does NOT prove
 *
 * That npm resolves `fastmcp@^4.9.0` and `zod@^4.4.3` from the registry. That is
 * a fact about the registry, not about this package, and asserting it would make
 * the suite need a network (BP §15). The dependencies are linked from the
 * versions this workspace already resolved.
 */

import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const pkgRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');

/**
 * Off for a fast inner loop, on in the gate. Named for what it skips rather than
 * for a generic `SLOW`, so a run that skipped it says so in one word.
 */
const SKIP = process.env.DOSSIER_SKIP_PACK_TEST === '1';

type Packed = { dir: string; manifest: Record<string, unknown>; bundle: string };

let packed: Packed | null = null;
let scratch = '';

/**
 * Where pnpm put a dependency for THIS package.
 *
 * Not `require.resolve('<name>/package.json')`: `fastmcp` does not list
 * `./package.json` in its `exports`, so that throws for exactly the dependency
 * this test most needs. `node_modules/<name>` is the symlink pnpm creates, and
 * its presence is itself the assertion that the dependency is declared here
 * rather than hoisted in from somewhere else.
 */
function packageDirOf(name: string): string {
  const dir = join(pkgRoot, 'node_modules', name);
  if (!existsSync(dir)) throw new Error(`${name} is not a dependency of this package`);
  return dir;
}

function run(command: string, args: string[], cwd: string, env?: NodeJS.ProcessEnv): string {
  return execFileSync(command, args, {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    ...(env === undefined ? {} : { env }),
  });
}

beforeAll(() => {
  if (SKIP) return;
  scratch = mkdtempSync(join(tmpdir(), 'dossier-app-mcp-pack-'));

  // `pnpm pack` rather than `npm pack`: it is what resolves the `workspace:`
  // protocol, which is the whole thing under test.
  //
  // Packing WITHOUT running `prepack` is load-bearing and is not an
  // optimisation. `prepack` is `scripts/build.mjs` — the same script the `build`
  // task runs, and its first act is `rm -rf dist`. `dist` is `build`'s declared
  // turbo output and four other tasks read it, so a test that rebuilt it was a
  // second writer racing every reader: measured at 2,301 ms of overlap with
  // `app-mcp#build`, and separately observed deleting `dist/rpc.js` out from
  // under `web#test`, which mounts it (`Cannot find package
  // 'dossier-app-mcp/rpc'`, seven failures). That is the cold-worktree flake
  // `DOS-macos-credential` §7.1 recorded.
  //
  // It is done with the environment variable and not `--ignore-scripts`, which
  // pnpm 10 rejects on `pack` (`Unknown option: 'ignore-scripts'`). Verified
  // against a control: with it, `dist/index.js`'s mtime is unchanged across a
  // pack; without it, it moves.
  //
  // Nothing is lost by skipping it. `turbo.json` here makes this task depend on
  // this package's own `build`, so what gets packed is the real build output
  // rather than a copy this test made of it — which is the more honest thing to
  // pack anyway — and `prepack` runs the identical script, so its content is
  // still exercised by every build.
  run('pnpm', ['pack', '--pack-destination', scratch], pkgRoot, {
    ...process.env,
    npm_config_ignore_scripts: 'true',
  });
  const version = String((JSON.parse(readFileSync(join(pkgRoot, 'package.json'), 'utf8')) as { version: string }).version);
  run('tar', ['-xzf', `dossier-app-mcp-${version}.tgz`], scratch);

  const dir = join(scratch, 'package');
  const modules = join(dir, 'node_modules');
  mkdirSync(modules, { recursive: true });
  for (const dependency of ['fastmcp', 'zod']) {
    symlinkSync(packageDirOf(dependency), join(modules, dependency), 'dir');
  }

  packed = {
    dir,
    manifest: JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')) as Record<string, unknown>,
    bundle: readFileSync(join(dir, 'dist', 'index.js'), 'utf8'),
  };
}, 180_000);

afterAll(() => {
  if (scratch.length > 0) rmSync(scratch, { recursive: true, force: true });
});

function thePack(): Packed {
  if (packed === null) throw new Error('the tarball was not built');
  return packed;
}

describe.skipIf(SKIP)('the published tarball', () => {
  it('declares no workspace specifier anywhere in its manifest', () => {
    // A `workspace:` protocol that reached the registry would install from
    // nowhere. It is checked over the WHOLE manifest rather than over
    // `dependencies`, because the protocol is equally invalid in any field.
    expect(JSON.stringify(thePack().manifest)).not.toContain('workspace:');
  });

  it('has no runtime dependency on the private contract package', () => {
    const dependencies = thePack().manifest.dependencies as Record<string, string>;
    expect(Object.keys(dependencies).sort()).toEqual(['fastmcp', 'zod']);
    expect(dependencies['@dossier/contract']).toBeUndefined();
  });

  it('pins its runtime dependencies to a range rather than to latest (CP §4 A06)', () => {
    const dependencies = thePack().manifest.dependencies as Record<string, string>;
    for (const [name, range] of Object.entries(dependencies)) {
      expect(range, `${name} is unpinned`).not.toBe('latest');
      expect(range, `${name} is unpinned`).not.toBe('*');
    }
  });

  it('imports nothing it did not declare', () => {
    // Every bare specifier the bundle imports must be a declared dependency or a
    // Node builtin. This is what catches a contract import that the bundler
    // externalised by mistake — the failure the vendoring exists to prevent.
    const declared = new Set(Object.keys(thePack().manifest.dependencies as object));
    const specifiers = [...thePack().bundle.matchAll(/from\s+"([^"]+)"/g)].map((m) => m[1] ?? '');
    for (const specifier of specifiers) {
      if (specifier.startsWith('.') || specifier.startsWith('node:')) continue;
      expect(declared.has(specifier), `undeclared import: ${specifier}`).toBe(true);
    }
    expect(thePack().bundle).not.toContain('@dossier/contract');
  });

  it('ships a bin that is executable as a program', () => {
    expect(thePack().bundle.startsWith('#!/usr/bin/env node')).toBe(true);
    expect((thePack().manifest.bin as Record<string, string>)['dossier-app-mcp']).toBe(
      'dist/index.js',
    );
  });

  it('keeps fastmcp out of the in-process entry point', () => {
    // `./rpc` is what `apps/web` mounts. It is a separate bundle rather than a
    // re-export precisely so that a host serving the tool table does not drag
    // the whole fastmcp dependency tree into a Next.js server bundle that never
    // starts a fastmcp server — and an entry point is the only thing that keeps
    // that true when someone later adds an import.
    const rpc = readFileSync(join(thePack().dir, 'dist', 'rpc.js'), 'utf8');
    expect(rpc).not.toContain('fastmcp');
    expect(rpc).toContain('createFetchHandler');
  });

  // The one that would have caught `Dynamic require of "zod" is not supported`.
  it('runs, outside the workspace, with only its declared dependencies present', () => {
    const result = spawnSync('node', ['dist/index.js', '--version'], {
      cwd: thePack().dir,
      encoding: 'utf8',
    });
    expect(result.status).toBe(0);
    // Read from STDERR, deliberately. On stdio transport nothing but the MCP
    // protocol may touch stdout — a stray line there is a parse error at the
    // client rather than a mistake — so every diagnostic this binary prints,
    // `--version` included, goes to stderr. Asserting on stdout would have
    // demanded a bug.
    expect(result.stdout).toBe('');
    expect(result.stderr.trim()).toMatch(/^dossier-app-mcp \d+\.\d+\.\d+$/);
    // Starting a Node process is not a 5-second operation on an idle machine and
    // is not reliably one on a busy CI box either. The default timeout made this
    // flake under load, which is worse than a slow test.
  }, 60_000);

  it('refuses to start unconfigured, naming the variable and exiting EX_CONFIG', () => {
    const result = spawnSync('node', ['dist/index.js'], {
      cwd: thePack().dir,
      encoding: 'utf8',
      // A deliberately bare environment: nothing this process happens to carry
      // may stand in for configuration the tarball's user has not set.
      env: { PATH: process.env.PATH ?? '' },
    });
    expect(result.status).toBe(78);
    expect(result.stderr).toContain('DOSSIER_CLOUD_URL is required');
    // AC9: not even the absence of a credential is described with one.
    expect(result.stderr).not.toMatch(/cred_/);
  }, 60_000);

  /**
   * The types, from outside.
   *
   * A `.d.ts` saying `from '@dossier/contract'` is a type error for every
   * consumer that is not this workspace, however well the JavaScript runs — and
   * nothing inside the repo can see it, because inside the repo that specifier
   * resolves.
   */
  it('typechecks for a consumer that has never heard of this workspace', () => {
    const consumer = join(scratch, 'consumer');
    const modules = join(consumer, 'node_modules');
    mkdirSync(join(modules, '@types'), { recursive: true });
    symlinkSync(thePack().dir, join(modules, 'dossier-app-mcp'), 'dir');
    for (const dependency of ['fastmcp', 'zod']) {
      symlinkSync(packageDirOf(dependency), join(modules, dependency), 'dir');
    }
    symlinkSync(packageDirOf('@types/node'), join(modules, '@types', 'node'), 'dir');

    writeFileSync(
      join(consumer, 'index.ts'),
      [
        "import { createServer, INSTRUCTIONS, SERVER_VERSION } from 'dossier-app-mcp/server';",
        "import { parseArgs, DEFAULT_HTTP_PORT } from 'dossier-app-mcp';",
        '',
        'const server = createServer({',
        "  config: { cloudUrl: 'http://x.test', apiUrl: 'http://x.test', credential: 'c', timeoutMs: 20000, warnings: [] },",
        '});',
        'export const proof = [parseArgs([]), server, INSTRUCTIONS, SERVER_VERSION, DEFAULT_HTTP_PORT];',
        '',
      ].join('\n'),
      'utf8',
    );
    writeFileSync(
      join(consumer, 'tsconfig.json'),
      JSON.stringify({
        compilerOptions: {
          strict: true,
          module: 'nodenext',
          moduleResolution: 'nodenext',
          target: 'es2022',
          noEmit: true,
          types: ['node'],
          // The consumer is checking THIS package's declarations, not fastmcp's
          // transitive tree — which is not this item's to fix and would make the
          // assertion about someone else's types.
          skipLibCheck: true,
        },
        include: ['index.ts'],
      }),
      'utf8',
    );

    const tsc = join(pkgRoot, 'node_modules', '.bin', 'tsc');
    expect(() => run(tsc, ['-p', 'tsconfig.json'], consumer)).not.toThrow();
  }, 120_000);
});

describe.skipIf(!SKIP)('the pack test was skipped', () => {
  it('says so rather than passing silently', () => {
    // A suite that reports green having skipped its only end-to-end proof is the
    // shape this repo's CLAUDE.md calls a gate that lies.
    expect(SKIP).toBe(true);
  });
});
