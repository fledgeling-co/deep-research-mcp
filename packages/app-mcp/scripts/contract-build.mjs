// @ts-check
/**
 * Has `@dossier/contract` been built?
 *
 * This package bundles the contract rather than depending on it, so its build
 * reads a sibling package's build **output**. Inside `turbo run build` that
 * output always exists — the root `turbo.json` declares `dependsOn: ['^build']`
 * — which is exactly why no gate ever saw this: the workspace gate is the one
 * instrument that cannot observe the failure.
 *
 * Built on its own the package used to fail seventeen TypeScript errors deep,
 * in files the contributor had not touched, under a raw Node stack trace, with
 * nothing anywhere naming `packages/contract` or a command to run. This module
 * is what turns that into a sentence.
 *
 * It lives beside `build.mjs` rather than inside it because `build.mjs` ends in
 * a top-level `await main()`: importing it to test it would run a build.
 */

import { statSync } from 'node:fs';
import { join } from 'node:path';

/**
 * What this package's build actually consumes from the contract's `dist`.
 *
 * Both are checked, and checking only the first would be a bug rather than a
 * shortcut: `tsc` resolves `@dossier/contract` through `index.d.ts` alone, so a
 * `dist` holding declarations and no JavaScript passes the typecheck step and
 * then fails in esbuild — which is the confusing two-stage failure this exists
 * to prevent, not a smaller version of it.
 *
 * @type {ReadonlyArray<string>}
 */
export const REQUIRED_CONTRACT_FILES = ['index.d.ts', 'index.js'];

/**
 * The first required file that is absent, not a file, or empty — else `null`.
 *
 * A zero-byte file counts as missing. A truncated or half-written `dist` is one
 * of the states this is here to catch, and at this level it is indistinguishable
 * from a complete file of no content; treating it as present would hand the
 * confusing failure back to the caller.
 *
 * @param {string} contractDist Absolute path to `packages/contract/dist`.
 * @returns {string | null} Absolute path to the offending file, or `null`.
 */
export function missingContractOutput(contractDist) {
  for (const name of REQUIRED_CONTRACT_FILES) {
    const full = join(contractDist, name);
    let info;
    try {
      info = statSync(full);
    } catch {
      return full;
    }
    if (!info.isFile() || info.size === 0) return full;
  }
  return null;
}

/**
 * The sentence, naming what is missing and what to run.
 *
 * Turbo's command comes first deliberately. The remedy has to defer to the
 * ordering that already exists rather than imply a second one — telling someone
 * to build the contract by hand as the primary advice teaches a build order that
 * turbo already owns and that would drift from it.
 *
 * @param {string} displayPath The missing file, repo-relative where possible.
 * @returns {string} A trailing-newline-terminated message for stderr.
 */
export function contractMissingMessage(displayPath) {
  return [
    'dossier-app-mcp cannot build: @dossier/contract has not been built.',
    '',
    `  missing: ${displayPath}`,
    '',
    'This package bundles @dossier/contract rather than depending on it, so the',
    "contract's build output has to exist before this build starts. Inside",
    '`turbo run build` it always does, because turbo builds dependencies first.',
    'Building this package on its own is the case that has to be told.',
    '',
    'Build it through turbo, which already knows the order:',
    '',
    '  pnpm exec turbo run build --filter dossier-app-mcp',
    '',
    'Or build just the dependency first:',
    '',
    '  pnpm --filter @dossier/contract build',
    '',
  ].join('\n');
}
