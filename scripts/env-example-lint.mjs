/**
 * The `.env.example` guard, shared by two callers so there is one implementation
 * rather than two that drift:
 *
 *   - `node scripts/env-example-lint.mjs`, the CLI.
 *   - `apps/web/lib/env-example.test.ts`, which runs it over the whole repo so a
 *     regression fails the gate rather than being found in passing by a runner
 *     working on something else — which is exactly how the duplicate this guard
 *     exists for was found.
 *
 * BP §13 makes `.env.example` the canonical list of an app's required
 * environment. A key declared twice makes that list ambiguous: a reader cannot
 * tell whether two secrets are wanted or one, and a `vercel env pull` round-trip
 * keeps only one of them.
 */

import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { pathToFileURL } from 'node:url';

/**
 * Never descended into.
 *
 * `.claude` and `.worktrees` are the two that matter and neither is obvious:
 * both hold **entire additional checkouts of this repo** during a fleet run, so
 * a sweep that walked them would lint other agents' in-progress edits, make this
 * test's result depend on who else is working, and report the same file up to
 * eight times.
 *
 * Exported because `env-completeness-lint.mjs` walks the same tree for the
 * opposite defect and must skip exactly the same directories. Two copies of this
 * list would drift, and the entry that would silently stop mattering is one of
 * the two above — the failure being a gate whose result depends on which other
 * agents happen to be running.
 */
export const SKIP_DIRS = new Set([
  'node_modules',
  '.git',
  '.claude',
  '.worktrees',
  '.next',
  '.turbo',
  'dist',
  'build',
  '.vercel',
  '.playwright-cli',
]);

/**
 * The keys declared more than once, with the 1-based lines each was declared on.
 *
 * Only `^KEY=` counts as a declaration. A commented `# JWT_SECRET=` is
 * documentation, and an `=` inside a value is not a second key — both appear in
 * this repo's own files, and a looser parser reports them.
 */
export function duplicateKeys(text) {
  const seen = new Map();
  text.split(/\r?\n/).forEach((line, index) => {
    const match = /^([A-Za-z_][A-Za-z0-9_]*)=/.exec(line);
    if (match === null) return;
    const key = match[1];
    const lines = seen.get(key);
    if (lines === undefined) seen.set(key, [index + 1]);
    else lines.push(index + 1);
  });

  return [...seen.entries()]
    .filter(([, lines]) => lines.length > 1)
    .map(([key, lines]) => ({ key, lines }));
}

/** Every `.env.example` under `root`, repo-relative, sorted. */
export function findEnvExamples(root) {
  const found = [];

  const walk = (dir) => {
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      // An unreadable directory is not a duplicate key. Skipping it keeps the
      // guard from failing a run for a reason that has nothing to do with env.
      return;
    }
    for (const entry of entries) {
      if (entry.isDirectory()) {
        if (SKIP_DIRS.has(entry.name)) continue;
        walk(join(dir, entry.name));
      } else if (entry.name === '.env.example') {
        found.push(relative(root, join(dir, entry.name)));
      }
    }
  };

  walk(root);
  return found.sort();
}

/** `{ file, key, lines }` for every duplicate in every `.env.example` under `root`. */
export function lintEnvExamples(root) {
  const findings = [];
  for (const file of findEnvExamples(root)) {
    const text = readFileSync(join(root, file), 'utf8');
    for (const { key, lines } of duplicateKeys(text)) {
      findings.push({ file, key, lines });
    }
  }
  return findings;
}

// ── CLI ──────────────────────────────────────────────────────────────────────

// Importing this module must not run the sweep — the test imports it.
const invokedDirectly =
  process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href;

if (invokedDirectly) {
  const root = process.argv[2] ?? process.cwd();
  const files = findEnvExamples(root);
  const findings = lintEnvExamples(root);

  for (const { file, key, lines } of findings) {
    console.error(`${file}: ${key} is declared ${lines.length} times, on lines ${lines.join(', ')}`);
  }

  if (findings.length > 0) {
    console.error(`\n${findings.length} duplicate key(s) across ${files.length} .env.example file(s).`);
    process.exit(1);
  }
  console.log(`${files.length} .env.example file(s), no duplicate keys.`);
}
