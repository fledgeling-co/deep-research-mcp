/**
 * The preflight that makes a standalone build legible.
 *
 * These tests build fake `dist` directories in a scratch tree. Nothing here
 * reads the real `packages/contract` — a test whose result depended on whether
 * a sibling package happened to be built would be a test that reports the state
 * of the worktree rather than the state of the code.
 */

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { afterEach, describe, expect, it } from 'vitest';

import {
  REQUIRED_CONTRACT_FILES,
  contractMissingMessage,
  missingContractOutput,
} from './contract-build.mjs';

/** @type {string[]} */
const scratches = [];

/**
 * A `dist` directory containing exactly the named files.
 * @param {Record<string, string>} files
 * @returns {string}
 */
function distWith(files) {
  const root = mkdtempSync(join(tmpdir(), 'dossier-contract-dist-'));
  scratches.push(root);
  const dist = join(root, 'dist');
  mkdirSync(dist, { recursive: true });
  for (const [name, contents] of Object.entries(files)) {
    writeFileSync(join(dist, name), contents, 'utf8');
  }
  return dist;
}

afterEach(() => {
  while (scratches.length > 0) {
    const dir = scratches.pop();
    if (dir !== undefined) rmSync(dir, { recursive: true, force: true });
  }
});

describe('missingContractOutput', () => {
  it('reports the declarations when the directory does not exist at all', () => {
    const root = mkdtempSync(join(tmpdir(), 'dossier-contract-none-'));
    scratches.push(root);
    const missing = missingContractOutput(join(root, 'dist'));
    expect(missing).toBe(join(root, 'dist', 'index.d.ts'));
  });

  it('reports the declarations when the directory is empty', () => {
    // The state a failed build leaves behind, and the one a bare
    // `existsSync(dist)` check would wave through.
    expect(missingContractOutput(distWith({}))).toMatch(/index\.d\.ts$/);
  });

  it('reports the bundle when declarations exist without it', () => {
    // `tsc` is satisfied by this and esbuild is not, so a check that stopped at
    // the declarations would move the failure rather than remove it.
    const dist = distWith({ 'index.d.ts': 'export {};\n' });
    expect(missingContractOutput(dist)).toBe(join(dist, 'index.js'));
  });

  it('treats a zero-byte file as missing', () => {
    const dist = distWith({ 'index.d.ts': 'export {};\n', 'index.js': '' });
    expect(missingContractOutput(dist)).toBe(join(dist, 'index.js'));
  });

  it('treats a directory standing where a file belongs as missing', () => {
    const dist = distWith({ 'index.d.ts': 'export {};\n' });
    mkdirSync(join(dist, 'index.js'));
    expect(missingContractOutput(dist)).toBe(join(dist, 'index.js'));
  });

  it('returns null when every required file is present and non-empty', () => {
    const dist = distWith({ 'index.d.ts': 'export {};\n', 'index.js': 'module.exports = {};\n' });
    expect(missingContractOutput(dist)).toBeNull();
  });

  it('checks both of the files the build consumes', () => {
    expect([...REQUIRED_CONTRACT_FILES]).toEqual(['index.d.ts', 'index.js']);
  });
});

describe('contractMissingMessage', () => {
  const message = contractMissingMessage('packages/contract/dist/index.d.ts');

  it('names the missing path', () => {
    expect(message).toContain('packages/contract/dist/index.d.ts');
  });

  it('names the dependency that has not been built', () => {
    expect(message).toContain('@dossier/contract');
  });

  it("gives turbo's command before the direct one", () => {
    // AC5. The remedy defers to the ordering turbo already owns; leading with
    // the hand-built dependency would teach a second build order.
    const viaTurbo = message.indexOf('turbo run build --filter dossier-app-mcp');
    const direct = message.indexOf('pnpm --filter @dossier/contract build');
    expect(viaTurbo).toBeGreaterThan(-1);
    expect(direct).toBeGreaterThan(-1);
    expect(viaTurbo).toBeLessThan(direct);
  });

  it('is a sentence rather than a stack trace', () => {
    expect(message).not.toContain('node:internal');
    expect(message).not.toContain('    at ');
    expect(message).not.toMatch(/error TS\d+/);
    expect(message.trimEnd().endsWith('pnpm --filter @dossier/contract build')).toBe(true);
  });
});
