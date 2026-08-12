import { existsSync, readFileSync } from 'node:fs';
import { dirname, relative, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * The Edge boundary, asserted on the import graph rather than on build output.
 *
 * `instrumentation.ts` is compiled into EVERY runtime this app builds — Node and
 * Edge both, because the app has a `proxy.ts`. It used to import
 * `lib/auth-admin.ts` to call `assertAdminConfig()`, which dragged `node:crypto`,
 * `jose`, `resend` and `ioredis` into the Edge graph and made every single build
 * print `node-module-in-edge-runtime` — under Turbopack's fixed group title
 * `Ecmascript file had an error`, on a build that exited 0
 * (DOS-admin-build-error).
 *
 * Turbopack's tree-shaker removed all of it from the emitted chunk, so the bundle
 * was correct. The guard exists because that was the OPTIMISER's doing, not the
 * code's: nothing stopped the next import from being one the shaker could not
 * drop.
 *
 * Why the graph and not a grep of the build log: the printed string belongs to a
 * third-party Rust binary whose wording we do not control and which has changed
 * across Next releases. A grep for it would start passing the day Turbopack
 * renames the label, while the boundary violation sat there unguarded. This runs
 * in milliseconds, needs no build, and names the offending path.
 */

const APP_ROOT = resolve(import.meta.dirname);

/** Packages that are Node-only, or that exist only to reach Node-only code. */
const NODE_ONLY_PACKAGES = ['ioredis', 'resend', 'jose', 'next/headers'];

/** Pull every static import/export-from specifier out of a TypeScript source. */
function importSpecifiers(source: string): string[] {
  const specifiers: string[] = [];
  // `import ... from 'x'`, `export ... from 'x'`, and bare `import 'x'`.
  const pattern = /(?:^|\n)\s*(?:import|export)\b[^'"\n]*?from\s*['"]([^'"]+)['"]|(?:^|\n)\s*import\s*['"]([^'"]+)['"]/g;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(source)) !== null) {
    // Exactly one of the two alternatives matched; which one is not knowable to
    // the type system, so the guard is real rather than ceremonial.
    const specifier = match[1] ?? match[2];
    if (specifier !== undefined) specifiers.push(specifier);
  }
  return specifiers;
}

/** Resolve a first-party specifier to a file on disk, or null for a package. */
function resolveFirstParty(specifier: string, fromFile: string): string | null {
  let base: string;
  if (specifier.startsWith('.')) base = resolve(dirname(fromFile), specifier);
  else if (specifier.startsWith('@/')) base = resolve(APP_ROOT, specifier.slice(2));
  else return null; // a bare package specifier — not ours to walk into

  for (const candidate of [`${base}.ts`, `${base}.tsx`, `${base}/index.ts`, base]) {
    if (existsSync(candidate) && /\.tsx?$/.test(candidate)) return candidate;
  }
  return null;
}

/**
 * Walk the static import graph from an entry file.
 *
 * Returns the first-party files reached and every bare package specifier seen
 * anywhere in that graph.
 */
function walkGraph(entry: string): { files: string[]; packages: Set<string> } {
  const seen = new Set<string>();
  const packages = new Set<string>();
  const queue = [resolve(APP_ROOT, entry)];

  while (queue.length > 0) {
    const file = queue.pop()!;
    if (seen.has(file)) continue;
    seen.add(file);

    for (const specifier of importSpecifiers(readFileSync(file, 'utf8'))) {
      const local = resolveFirstParty(specifier, file);
      if (local === null) packages.add(specifier);
      else queue.push(local);
    }
  }

  return { files: [...seen].map((f) => relative(APP_ROOT, f)), packages };
}

describe('the instrumentation import graph', () => {
  it('reaches no Node-only builtin or package', () => {
    const { packages, files } = walkGraph('instrumentation.ts');

    const offenders = [...packages].filter(
      (p) => p.startsWith('node:') || NODE_ONLY_PACKAGES.includes(p),
    );

    // The failure message carries the graph, because "something in here imports
    // node:crypto" is not actionable and the walked file list is.
    expect(
      offenders,
      `instrumentation.ts must not reach Node-only code — it is compiled into the Edge runtime too.\n` +
        `Offending specifiers: ${offenders.join(', ')}\n` +
        `Graph walked: ${files.join(', ')}`,
    ).toEqual([]);
  });

  it('reaches assertAdminConfig, so the boot check is still wired up', () => {
    const { files } = walkGraph('instrumentation.ts');
    expect(files).toContain('lib/admin-config.ts');
  });

  /**
   * The negative control (CLAUDE.md: prove an instrument can produce both
   * answers before believing either).
   *
   * A walker that silently resolved nothing would pass the assertion above while
   * checking nothing at all. `auth-admin.ts` genuinely does import `node:crypto`
   * and genuinely is Node-only, so the same walker pointed at it MUST report the
   * offenders it is supposed to find.
   */
  it('detects the violation it exists to catch, when pointed at a Node-only module', () => {
    const { packages } = walkGraph('lib/auth-admin.ts');

    expect(packages).toContain('node:crypto');
    expect(packages).toContain('ioredis');
    expect(packages).toContain('resend');
  });
});
