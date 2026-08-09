import { afterEach, describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  classifyRead,
  classifyShellRead,
  describeUnread,
  declaredKeysByDir,
  describeFinding,
  findEnvReads,
  findSourceFiles,
  lintEnvCompleteness,
  ownerFor,
} from '../../../scripts/env-completeness-lint.mjs';

/**
 * The sibling guard (`env-example.test.ts`) fails on a key declared twice. This
 * one fails on a key read and declared zero times — the defect that found
 * `INTERNAL_NOTIFY_SECRET` and `WEB_INTERNAL_URL` by a human reading a file,
 * which is the argument for having a tool.
 *
 * It lives here for the same reason its sibling does: this app has the gate's
 * fastest unit runner, and the implementation sits at the root so any package
 * can import it.
 *
 * The live-repo sweep at the bottom is the one that matters in the gate. The
 * fixture cases above it exist so a failure says *which rule* broke, rather than
 * only that the repo stopped being clean.
 */

const REPO_ROOT = fileURLToPath(new URL('../../..', import.meta.url));
const CLI = join(REPO_ROOT, 'scripts', 'env-completeness-lint.mjs');

const temps: string[] = [];

/** A throwaway repo. `files` is path → contents; directories are created. */
function fixture(files: Record<string, string>): string {
  const root = mkdtempSync(join(tmpdir(), 'env-completeness-'));
  temps.push(root);
  for (const [path, contents] of Object.entries(files)) {
    const full = join(root, path);
    mkdirSync(dirname(full), { recursive: true });
    writeFileSync(full, contents);
  }
  return root;
}

afterEach(() => {
  while (temps.length > 0) rmSync(temps.pop()!, { recursive: true, force: true });
});

const keysOf = (root: string) => lintEnvCompleteness(root).findings.map((f) => f.key);

describe('reconciliation', () => {
  it('passes a read its own app documents', () => {
    const root = fixture({
      'apps/api/.env.example': 'SECRET=\n',
      'apps/api/src/a.ts': 'const s = process.env.SECRET;\nuse(s);\n',
    });
    expect(keysOf(root)).toEqual([]);
  });

  it('fails a read no .env.example documents, naming key, place and owner', () => {
    const root = fixture({
      'apps/api/.env.example': 'OTHER=\n',
      'apps/api/src/a.ts': 'const s = process.env.SECRET;\nuse(s);\n',
    });
    const [finding] = lintEnvCompleteness(root).findings;
    expect(finding).toMatchObject({ key: 'SECRET', file: 'apps/api/src/a.ts', line: 1, owner: 'apps/api' });
    expect(describeFinding(finding)).toContain('apps/api/.env.example');
  });

  it('fails when only ANOTHER app documents it — the defect a global check misses', () => {
    // The exact shape found in this repo: apps/api reads APNS_KEY_ID, and only
    // apps/web's file declares it. A "declared somewhere" check calls that clean
    // and the api deploy is still broken.
    const root = fixture({
      'apps/web/.env.example': 'APNS_KEY_ID=\n',
      'apps/api/.env.example': 'OTHER=\n',
      'apps/api/src/push.ts': 'const k = process.env.APNS_KEY_ID;\nuse(k);\n',
    });
    expect(keysOf(root)).toEqual(['APNS_KEY_ID']);
  });

  it('resolves ownership to the NEAREST .env.example, not an ancestor', () => {
    const root = fixture({
      '.env.example': 'SECRET=\n',
      'apps/api/.env.example': 'OTHER=\n',
      'apps/api/src/a.ts': 'const s = process.env.SECRET;\nuse(s);\n',
    });
    expect(keysOf(root)).toEqual(['SECRET']);
  });

  it('reports a read with no .env.example above it as unowned', () => {
    const root = fixture({ 'packages/thing/src/a.ts': 'const s = process.env.SECRET;\nuse(s);\n' });
    const [finding] = lintEnvCompleteness(root).findings;
    expect(finding.reason).toBe('unowned');
    expect(describeFinding(finding)).toContain('nowhere to document it');
  });

  it('reports one finding per key per owner, not one per line', () => {
    const root = fixture({
      'apps/api/.env.example': '',
      'apps/api/src/a.ts': 'use(process.env.SECRET);\n',
      'apps/api/src/b.ts': 'use(process.env.SECRET);\n',
    });
    expect(keysOf(root)).toEqual(['SECRET']);
  });
});

describe('what counts as a read', () => {
  it('sees both the dot and the bracket form', () => {
    const root = fixture({
      'apps/api/.env.example': '',
      'apps/api/src/a.ts': "use(process.env.DOTTED);\nuse(process.env['BRACKETED']);\n",
    });
    expect(keysOf(root).sort()).toEqual(['BRACKETED', 'DOTTED']);
  });

  it('counts a key read twice on one line once', () => {
    const root = fixture({
      'apps/api/.env.example': '',
      'apps/api/src/a.ts': 'use(process.env.SECRET ?? process.env.SECRET);\n',
    });
    expect(findEnvReads(root).filter((r) => r.key === 'SECRET')).toHaveLength(1);
  });

  it('reads only source files', () => {
    const root = fixture({
      'apps/api/.env.example': '',
      'apps/api/README.md': 'process.env.DOCUMENTED_IN_PROSE\n',
      'apps/api/src/a.ts': 'use(process.env.REAL);\n',
    });
    expect(keysOf(root)).toEqual(['REAL']);
  });
});

describe('what is out of the deployment surface', () => {
  it('excludes platform-provided values, and counts them', () => {
    const root = fixture({
      'apps/api/.env.example': '',
      'apps/api/src/a.ts':
        'use(process.env.NODE_ENV);\nuse(process.env.PATH);\nuse(process.env.VERCEL_OIDC_TOKEN);\nuse(process.env.npm_package_version);\n',
    });
    const { findings, excluded } = lintEnvCompleteness(root);
    expect(findings).toEqual([]);
    expect(excluded.platform).toBe(4);
  });

  it('excludes tests, e2e, scripts and configs, and counts them', () => {
    const root = fixture({
      'apps/api/.env.example': '',
      'apps/api/src/a.spec.ts': 'use(process.env.SPEC_ONLY);\n',
      'apps/api/e2e/b.ts': 'use(process.env.E2E_ONLY);\n',
      'apps/api/scripts/c.mjs': 'use(process.env.SCRIPT_ONLY);\n',
      'apps/api/playwright.config.ts': 'use(process.env.CONFIG_ONLY);\n',
    });
    const { findings, excluded } = lintEnvCompleteness(root);
    expect(findings).toEqual([]);
    expect(excluded['non-deployed']).toBe(4);
  });

  it('excludes a harness that lives in src, by whole word not substring', () => {
    // `mongo.test-harness.ts` is real, sits in src/, and is imported only by
    // tests. `latest-run.ts` is the trap: a substring match on "test" would
    // silently drop a deployed file's reads.
    const root = fixture({
      'apps/api/.env.example': '',
      'apps/api/src/mongo.test-harness.ts': 'use(process.env.HARNESS_ONLY);\n',
      'apps/api/src/latest-run.ts': 'use(process.env.DEPLOYED);\n',
    });
    expect(keysOf(root)).toEqual(['DEPLOYED']);
  });

  it('never descends into .claude or .worktrees — a sibling agent must not change the verdict', () => {
    const root = fixture({
      'apps/api/.env.example': '',
      'apps/api/src/a.ts': 'const ok = 1;\n',
      '.claude/checkout/apps/api/src/b.ts': 'use(process.env.SIBLINGS_WIP);\n',
      '.worktrees/OTHER/apps/api/src/c.ts': 'use(process.env.OTHER_AGENTS_WIP);\n',
      'node_modules/dep/index.js': 'use(process.env.DEPENDENCY_INTERNAL);\n',
      'apps/api/dist/a.js': 'use(process.env.COMPILED_COPY);\n',
    });
    expect(findSourceFiles(root)).toEqual(['apps/api/src/a.ts']);
    expect(lintEnvCompleteness(root).findings).toEqual([]);
  });

  it('does not sweep packages/mcp, which is off limits and has its own gate', () => {
    const root = fixture({
      'packages/mcp/.env.example': '',
      'packages/mcp/src/a.ts': 'use(process.env.ENGINE_ONLY);\n',
    });
    expect(findSourceFiles(root)).toEqual([]);
  });
});

describe('required and optional', () => {
  const classify = (source: string, key: string) => classifyRead(source.split('\n'), 0, key);
  it('calls a read with no fallback required', () => {
    expect(classify('const s = process.env.SECRET;\nuse(s);', 'SECRET').classification).toBe('required');
  });

  it('calls an inline ?? or || fallback optional, and quotes the default', () => {
    expect(classify('const p = Number(process.env.PORT ?? 3101);', 'PORT')).toEqual({
      classification: 'optional',
      shape: 'defaults to 3101',
    });
    expect(classify("const z = process.env.TZ_NAME || 'UTC';", 'TZ_NAME').shape).toBe("defaults to 'UTC'");
  });

  it('follows a ?? whose fallback wrapped onto the next line', () => {
    // The shape `apns.client.ts` carried until DOS-source-hygiene retired
    // APNS_HOST. A first pass called this required; the wrap is what fooled it.
    const source = ["      host:", "        process.env.APNS_HOST ??", "        (environment === 'production'", "          ? 'a'", "          : 'b'),"].join('\n');
    expect(classifyRead(source.split('\n'), 1, 'APNS_HOST').classification).toBe('optional');
  });

  it('calls a comparison against a literal optional — the other branch is the default', () => {
    // apps/api/src/push/apns.client.ts:290, also a first-pass miss.
    const read = classify("      process.env.APNS_ENVIRONMENT === 'production' ? 'production' : 'sandbox';", 'APNS_ENVIRONMENT');
    expect(read.classification).toBe('optional');
  });

  it('calls an assigned-then-guarded read optional', () => {
    // apps/api/src/budgets/budget.notifier.ts:57 — the shape that started this.
    const source = [
      'const url = process.env.WEB_INTERNAL_URL;',
      'const secret = process.env.INTERNAL_NOTIFY_SECRET;',
      'if (url === undefined || secret === undefined) {',
      '  return { outcome: unconfigured };',
      '}',
    ].join('\n');
    const lines = source.split('\n');
    expect(classifyRead(lines, 0, 'WEB_INTERNAL_URL').classification).toBe('optional');
    expect(classifyRead(lines, 1, 'INTERNAL_NOTIFY_SECRET').classification).toBe('optional');
  });

  it('recognises a falsy guard as well as an undefined one', () => {
    const source = ['const keyId = process.env.APNS_KEY_ID;', 'if (!keyId) return null;'].join('\n');
    expect(classifyRead(source.split('\n'), 0, 'APNS_KEY_ID').classification).toBe('optional');
  });

  it('does not call a read optional because of an unrelated later guard', () => {
    const source = [
      'const s = process.env.SECRET;',
      '',
      '',
      '',
      '',
      '',
      '',
      'if (s === undefined) throw new Error();',
    ].join('\n');
    expect(classifyRead(source.split('\n'), 0, 'SECRET').classification).toBe('required');
  });

  it('names a fallback that is another env var an alternative, not a default', () => {
    // Calling VERCEL_OIDC_TOKEN a "default" sends a reader looking for a value.
    const read = classify('if (process.env.AI_GATEWAY_API_KEY || process.env.VERCEL_OIDC_TOKEN) return id;', 'AI_GATEWAY_API_KEY');
    expect(read.shape).toBe('falls back to another env var, VERCEL_OIDC_TOKEN');
  });

  it('never describes an optional read as required', () => {
    const optional = {
      key: 'PORT',
      file: 'apps/api/src/main.ts',
      line: 33,
      owner: 'apps/api',
      reason: 'undeclared' as const,
      classification: 'optional' as const,
      shape: 'defaults to 3101',
    };
    const message = describeFinding(optional);
    expect(message).toContain('optional');
    expect(message).not.toContain('required');
    expect(message).not.toContain('breaks');
  });
});

describe('the other three languages that read environment', () => {
  it('sweeps shell, and tells the script’s own locals from the environment', () => {
    const root = fixture({
      'apps/macos/.env.example': 'FROM_ENV=\n',
      'apps/macos/build.sh': [
        '#!/usr/bin/env bash',
        'APP="build/Release/App.app"', // a local: assigned here
        'echo "$APP $FROM_ENV"',
        'echo "${UNDOCUMENTED_KNOB:-fallback}"',
      ].join('\n'),
    });
    expect(keysOf(root)).toEqual(['UNDOCUMENTED_KNOB']);
    const shape = lintEnvCompleteness(root).findings[0];
    expect(shape.classification).toBe('optional');
    expect(describeFinding(shape)).toContain('fallback');
  });

  it('does not read a command argument on a continued line as an assignment', () => {
    // apps/macos/scripts/sign.sh. `DEVELOPMENT_TEAM=` there is an xcodebuild
    // argument, not a shell assignment, and reading it as one hides the only
    // genuine environment requirement the file has.
    const root = fixture({
      'apps/macos/.env.example': '',
      'apps/macos/sign.sh': [
        'xcodebuild -project X.xcodeproj \\',
        '  DEVELOPMENT_TEAM="$DEVELOPMENT_TEAM" build',
      ].join('\n'),
    });
    expect(keysOf(root)).toEqual(['DEVELOPMENT_TEAM']);
  });

  it('classifies a shell abort-if-unset as required and a default as optional', () => {
    expect(classifyShellRead(':?export it first').classification).toBe('required');
    expect(classifyShellRead(':-3101')).toEqual({
      classification: 'optional',
      shape: 'defaults to 3101',
    });
    expect(classifyShellRead(undefined).classification).toBe('required');
  });

  it('sweeps Ruby, which is what fastlane is, and separates fetch from ENV[]', () => {
    const root = fixture({
      'apps/ios/fastlane/.env.example': '',
      'apps/ios/fastlane/Fastfile': [
        'key_id: ENV.fetch("ASC_KEY_ID"),',
        'setup_ci if ENV["OPTIONAL_FLAG"]',
      ].join('\n'),
    });
    const { findings } = lintEnvCompleteness(root);
    expect(findings.map((f) => [f.key, f.classification])).toEqual([
      ['ASC_KEY_ID', 'required'],
      ['OPTIONAL_FLAG', 'optional'],
    ]);
  });

  it('sweeps Swift, and never reads a subscript being ASSIGNED as a read', () => {
    // apps/macos builds the environment it hands a child process. Those keys
    // are values this app SUPPLIES; demanding it document them as its own
    // requirements is backwards.
    const root = fixture({
      'apps/macos/.env.example': '',
      'apps/macos/Sources/A.swift': [
        'var environment: [String: String] = [:]',
        'environment["SUPPLIED_TO_CHILD"] = settings.cloudURL',
        'let path = ProcessInfo.processInfo.environment["NEEDED_HERE"]',
      ].join('\n'),
    });
    expect(keysOf(root)).toEqual(['NEEDED_HERE']);
  });

  it('treats a capitalised Swift test directory as out of the deployment surface', () => {
    const root = fixture({
      'apps/macos/.env.example': '',
      'apps/macos/Tests/DossierRunnersTests/PlanTests.swift':
        'let k = ProcessInfo.processInfo.environment["A_KEY_A_TEST_INVENTS"]\n',
    });
    const { findings, excluded } = lintEnvCompleteness(root);
    expect(findings).toEqual([]);
    expect(excluded['non-deployed']).toBe(1);
  });

  it('leaves prose and data files alone', () => {
    const root = fixture({
      'apps/api/.env.example': '',
      'apps/api/notes.md': 'set $SOME_VALUE before running\n',
      'apps/api/data.json': '{"key": "$ALSO_NOT_A_READ"}\n',
    });
    expect(findSourceFiles(root)).toEqual([]);
  });
});

describe('declarations', () => {
  it('uses the sibling rule: a commented key is documentation, an = in a value is not a key', () => {
    const root = fixture({
      'apps/api/.env.example': [
        'REAL=',
        '# COMMENTED= this is documentation, not a declaration',
        '  INDENTED= not a declaration either',
        'URI=mongodb://localhost:27017/dev?retryWrites=true&w=majority',
      ].join('\n'),
    });
    expect([...declaredKeysByDir(root).get('apps/api')!].sort()).toEqual(['REAL', 'URI']);
  });

  it('maps a root .env.example to the empty-string scope, and owns files beside it', () => {
    const root = fixture({ '.env.example': 'K=\n', 'src/a.ts': 'use(process.env.K);\n' });
    expect(ownerFor('src/a.ts', declaredKeysByDir(root))).toBe('');
  });
});

/**
 * The other direction: declared, and nothing reads it.
 *
 * `env-example-lint.mjs` fails on a key declared twice; the sweep above fails on
 * a key read and never declared. This one fails on the third case — a key
 * documented for a deployer to set that no code has looked at since it moved.
 */
describe('declared and never read', () => {
  const unreadKeys = (root: string) => lintEnvCompleteness(root).unread.map((f) => f.key);

  it('flags a key nothing in its app refers to', () => {
    const root = fixture({
      'apps/web/.env.example': 'LIVE=\nSTRANDED=\n',
      'apps/web/lib/a.ts': 'use(process.env.LIVE);\n',
    });
    expect(unreadKeys(root)).toEqual(['STRANDED']);
    expect(describeUnread(lintEnvCompleteness(root).unread[0])).toContain('nothing in apps/web');
  });

  it('accepts any mention, not only a process.env access', () => {
    // Five idioms in this repo read a key without it appearing beside
    // `process.env`. A parser that understood four would report the fifth as
    // dead and invite someone to delete a value a deploy needs.
    const root = fixture({
      'apps/web/.env.example': 'VIA_HELPER=\nVIA_CONSTANT=\nVIA_CONFIG=\n',
      'apps/web/lib/a.ts': [
        "const secret = requireEnv('VIA_HELPER');",
        "const NAME = 'VIA_CONSTANT';",
        "const other = config.get('VIA_CONFIG');",
      ].join('\n'),
    });
    expect(unreadKeys(root)).toEqual([]);
  });

  it('is scoped to the app — a read in ANOTHER app does not keep it alive', () => {
    // The real case: DOS-push-transport moved the push client to apps/api and
    // left five APNs keys in apps/web's file. A repo-wide "is it read anywhere"
    // check calls all five fine, which is why this direction is app-scoped.
    const root = fixture({
      'apps/web/.env.example': 'APNS_KEY_ID=\n',
      'apps/api/.env.example': 'APNS_KEY_ID=\n',
      'apps/api/src/push.ts': 'use(process.env.APNS_KEY_ID);\n',
    });
    expect(unreadKeys(root)).toEqual(['APNS_KEY_ID']);
  });

  it('counts a read anywhere in the same app, not only beside the .env.example', () => {
    // DEVELOPMENT_TEAM is declared in apps/macos/fastlane/.env.example and read
    // by apps/macos/scripts/sign.sh, two directories away. It is not dead.
    const root = fixture({
      'apps/macos/fastlane/.env.example': 'DEVELOPMENT_TEAM=\n',
      'apps/macos/fastlane/Fastfile': 'lane :beta do\nend\n',
      'apps/macos/sign.sh': ': "${DEVELOPMENT_TEAM:?export it first}"\n',
    });
    expect(unreadKeys(root)).toEqual([]);
  });

  it('does not treat a test fixture as evidence — the guard blinded itself once', () => {
    // env-completeness.test.ts names APNS_KEY_ID in a fixture. Counting that
    // would let this suite certify as live one of the stranded keys it exists
    // to find.
    const root = fixture({
      'apps/web/.env.example': 'STRANDED=\n',
      'apps/web/lib/a.test.ts': "expect(keysOf(root)).toEqual(['STRANDED']);\n",
    });
    expect(unreadKeys(root)).toEqual(['STRANDED']);
  });

  it('exempts a key whose comment block says what consumes it', () => {
    const root = fixture({
      'apps/web/.env.example': [
        '# consumed-by: @vercel/blob, which reads it from the environment itself',
        'BLOB_READ_WRITE_TOKEN=',
        '',
        'UNEXPLAINED=',
      ].join('\n'),
    });
    expect(unreadKeys(root)).toEqual(['UNEXPLAINED']);
  });

  it('lets one note cover the run of keys it describes, and no further', () => {
    // STRIPE_PRICE_MONTHLY / _QUARTERLY / _ANNUAL are three lines under one
    // explanation. Demanding a comment between each is the lint dictating prose.
    const root = fixture({
      'apps/api/.env.example': [
        '# consumed-by: billing.adapters.ts, which builds the name from the plan id',
        'STRIPE_PRICE_MONTHLY=',
        'STRIPE_PRICE_QUARTERLY=',
        'STRIPE_PRICE_ANNUAL=',
        '',
        '# A different thing entirely.',
        'NOT_COVERED=',
      ].join('\n'),
    });
    expect(unreadKeys(root)).toEqual(['NOT_COVERED']);
  });

  it('never reaches into packages/mcp, which has its own gate', () => {
    const root = fixture({
      'packages/mcp/.env.example': 'ENGINE_ONLY=\n',
      'apps/web/.env.example': '',
    });
    expect(unreadKeys(root)).toEqual([]);
  });

  it('reads a declaration the sibling rule recognises, and no other line', () => {
    const root = fixture({
      'apps/web/.env.example': '# COMMENTED_OUT=\nREAL=x=y\n',
      'apps/web/lib/a.ts': 'const nothing = 1;\n',
    });
    expect(unreadKeys(root)).toEqual(['REAL']);
  });
});

describe('the CLI', () => {
  const run = (root: string) => {
    try {
      return { status: 0, out: execFileSync('node', [CLI, root], { encoding: 'utf8' }) };
    } catch (error) {
      const e = error as { status: number; stdout: string; stderr: string };
      return { status: e.status, out: `${e.stdout}${e.stderr}` };
    }
  };

  it('exits 1 and names the key on a finding', () => {
    const root = fixture({
      'apps/api/.env.example': '',
      'apps/api/src/a.ts': 'const s = process.env.UNDOCUMENTED;\nuse(s);\n',
    });
    const { status, out } = run(root);
    expect(status).toBe(1);
    expect(out).toContain('UNDOCUMENTED');
    expect(out).toContain('1 undocumented env var(s)');
  });

  it('exits 0 on a clean sweep and reports what it excluded rather than dropping it', () => {
    const root = fixture({
      'apps/api/.env.example': 'SECRET=\n',
      'apps/api/src/a.ts': 'use(process.env.SECRET);\nuse(process.env.NODE_ENV);\n',
      'apps/api/src/a.spec.ts': 'use(process.env.TEST_KNOB);\n',
    });
    const { status, out } = run(root);
    expect(status).toBe(0);
    expect(out).toContain('No undocumented env vars and none declared unread');
    expect(out).toContain('1 platform-provided and 1 outside the deployment surface');
  });

  it('prints both directions in one report and fails on either', () => {
    const root = fixture({
      'apps/api/.env.example': 'STRANDED=\n',
      'apps/api/src/a.ts': 'use(process.env.UNDOCUMENTED);\n',
    });
    const { status, out } = run(root);
    expect(status).toBe(1);
    expect(out).toContain('UNDOCUMENTED');
    expect(out).toContain('STRANDED');
    expect(out).toContain('1 undocumented env var(s) and 1 declared but unread');
  });
});

describe('the repo itself', () => {
  it('reads process.env somewhere, so an empty sweep cannot pass as clean', () => {
    const { reads, files } = lintEnvCompleteness(REPO_ROOT);
    expect(reads).toBeGreaterThan(50);
    expect(files).toBeGreaterThanOrEqual(7);
  });

  it('documents every env var it reads', () => {
    const readable = lintEnvCompleteness(REPO_ROOT).findings.map(describeFinding).join('\n');
    expect(readable).toBe('');
  });

  it('reads every env var it documents, or says what else consumes it', () => {
    const readable = lintEnvCompleteness(REPO_ROOT).unread.map(describeUnread).join('\n');
    expect(readable).toBe('');
  });
});
