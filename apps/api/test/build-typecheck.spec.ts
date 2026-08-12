import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

/**
 * The build must fail when the types do not check.
 *
 * `nest build` uses the SWC builder, which strips types without checking them.
 * With `typeCheck: false` in `nest-cli.json` — the state this suite exists to
 * prevent returning to — `nest build` printed `Successfully compiled: 199 files`
 * and **exited 0** on source that `tsgo` rejected with TS2322, emitting
 * JavaScript that called `.toFixed()` on a string. `apps/web` and `apps/admin`
 * both exit 1 on the same class of error, so `apps/api` was the only build in
 * the repo that could hand a deploy a broken artifact under a green light.
 *
 * Full measurements: `docs/specs/spec-DOS-api-build-typecheck.md`.
 *
 * ## Why this does not spawn `pnpm build` against `src/`
 *
 * The obvious test — write a bad file into `apps/api/src`, run the real build,
 * assert non-zero — is unsafe *in this repo*, and the reason is on record.
 * `spec-DOS-standalone-builds.md` §1.3 proved that `turbo.json` gives `build`
 * and `test` the same single `^build` dependency and that **no task depends on
 * its own package's build**, so `api#build` and `api#test` are free to run at
 * the same time (measured there at 2,301 ms of overlap in `app-mcp`). A test
 * that wrote a type error into `src/` could be doing so while the real build is
 * reading that directory — turning a good gate red at random, or feeding the
 * error into a genuine artifact.
 *
 * So the claim is asserted in three legs that do not touch `src/`, and which
 * together mean "a build cannot succeed on source that does not typecheck":
 * the checker rejects bad types and accepts good ones (behaviour), the build
 * script actually runs that checker before emitting (wiring), and the checker's
 * file set covers everything SWC emits (coverage).
 */

const API_DIR = resolve(__dirname, '..');
const REPO_ROOT = resolve(API_DIR, '../..');
const TSGO = join(API_DIR, 'node_modules/.bin/tsgo');

/** Runs tsgo on a sandbox project. Returns the exit code and combined output. */
function runTsgo(projectDir: string): { code: number; output: string } {
  try {
    const output = execFileSync(TSGO, ['--noEmit', '-p', 'tsconfig.json'], {
      cwd: projectDir,
      encoding: 'utf8',
      stdio: 'pipe',
    });
    return { code: 0, output };
  } catch (error) {
    const e = error as { status?: number | null; stdout?: string; stderr?: string };
    return { code: e.status ?? 1, output: `${e.stdout ?? ''}${e.stderr ?? ''}` };
  }
}

/**
 * A throwaway project that extends the repo's real `tsconfig.base.json`, so the
 * checker runs under the compiler options the build actually uses rather than
 * under defaults invented here.
 */
function sandbox(source: string): { code: number; output: string } {
  const dir = mkdtempSync(join(tmpdir(), 'api-build-typecheck-'));
  try {
    writeFileSync(
      join(dir, 'tsconfig.json'),
      JSON.stringify({
        extends: join(REPO_ROOT, 'tsconfig.base.json'),
        compilerOptions: {
          module: 'nodenext',
          moduleResolution: 'nodenext',
          experimentalDecorators: true,
          emitDecoratorMetadata: true,
          noEmit: true,
          types: [],
        },
        files: ['subject.ts'],
      }),
    );
    writeFileSync(join(dir, 'subject.ts'), source);
    return runTsgo(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

describe('the apps/api build fails on source that does not typecheck', () => {
  // The checker the build runs must exist where the build expects it. In the
  // Docker image this comes from `@typescript/native-preview`, a devDependency
  // resolved through the catalog; `turbo prune` carries `pnpm-workspace.yaml`,
  // so `pnpm install --frozen-lockfile` installs it in the pruned context too.
  it('has the tsgo binary the build script invokes', () => {
    expect(existsSync(TSGO)).toBe(true);
  });

  describe('behaviour — the checker tells good source from bad', () => {
    it('exits non-zero and names the error on source that does not typecheck', () => {
      const { code, output } = sandbox(
        `export function probe(): number {\n  const n: number = 'not a number';\n  return n;\n}\n`,
      );

      expect(code).not.toBe(0);
      expect(output).toContain('TS2322');
    });

    // The negative control. Without it, this suite would pass just as happily if
    // the checker were broken and rejected everything — which would prove
    // nothing about types and would wedge every build.
    it('exits zero on source that does typecheck', () => {
      const { code, output } = sandbox(
        `export function probe(): number {\n  const n: number = 42;\n  return n;\n}\n`,
      );

      expect(output).not.toContain('TS2322');
      expect(code).toBe(0);
    });
  });

  describe('wiring — the build script actually runs that checker', () => {
    const pkg = JSON.parse(readFileSync(join(API_DIR, 'package.json'), 'utf8')) as {
      scripts: Record<string, string>;
    };

    it('type-checks before it emits', () => {
      const build = pkg.scripts.build ?? '';

      // `--noEmit` ahead of `nest build`, and in that order: the check has to
      // run first so a type failure stops the run *before* `deleteOutDir` wipes
      // the previous good `dist`.
      expect(build).toContain('--noEmit');
      expect(build).toContain('nest build');
      expect(build.indexOf('--noEmit')).toBeLessThan(build.indexOf('nest build'));
    });

    it('drives the check off tsconfig.build.json', () => {
      expect(pkg.scripts.build ?? '').toContain('-p tsconfig.build.json');
      expect(existsSync(join(API_DIR, 'tsconfig.build.json'))).toBe(true);
    });

    // If the builder ever stops being SWC this whole suite is guarding a
    // hazard that no longer exists — and, more usefully, `typeCheck: true`
    // appearing here would mean someone fixed it a second way and the two
    // checkers (nest's bundled tsc, and tsgo) can now disagree.
    it('still uses the SWC builder, which is why the check is needed', () => {
      const nestCli = JSON.parse(readFileSync(join(API_DIR, 'nest-cli.json'), 'utf8')) as {
        compilerOptions: { builder?: string };
      };

      expect(nestCli.compilerOptions.builder).toBe('swc');
    });
  });

  describe('coverage — the checked set is everything SWC emits', () => {
    // SWC compiles every `.ts` under `src`, `*.spec.ts` included. If the build
    // config's `include` were narrowed below that, the excluded files would be
    // emitted unchecked and the defect would be back for a subset of the tree.
    it('checks all of src, with no exclusions that would leave emitted files unchecked', () => {
      const raw = readFileSync(join(API_DIR, 'tsconfig.build.json'), 'utf8');
      // tsconfig is JSONC; strip line comments before parsing.
      const buildConfig = JSON.parse(raw.replace(/^\s*\/\/.*$/gm, '')) as {
        include: string[];
        exclude?: string[];
      };

      expect(buildConfig.include).toEqual(['src/**/*.ts']);
      expect(buildConfig.exclude ?? []).not.toContain('src/**/*.spec.ts');
    });
  });
});
