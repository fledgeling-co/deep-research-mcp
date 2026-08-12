// @ts-check
/**
 * The publish build.
 *
 * `dossier-app-mcp` depends on `@dossier/contract`, which is a private workspace
 * package. A tarball carrying `"@dossier/contract": "workspace:*"` installs from
 * nowhere, so this package could be written but not shipped — the deferral this
 * item exists to close.
 *
 * Two ways out were open (spec D4). Publishing `@dossier/contract` would make
 * device, ledger, admin and entitlement a public API with a semver obligation,
 * for the benefit of one dependant that ships in the same repo. So this bundles
 * it instead, and the price is stated rather than hidden: the tarball carries
 * the contract code it actually calls.
 *
 * Three steps, and the third is the one that is easy to forget:
 *
 * 1. **Declarations**, from `tsc`. Emitted first because the bundler overwrites
 *    the JavaScript beside them.
 * 2. **The bundle**, from esbuild. `@dossier/contract` is inlined; `fastmcp`,
 *    `zod` and the Node builtins stay external.
 * 3. **The declarations are made self-contained too.** A `.d.ts` that says
 *    `from '@dossier/contract'` is a type error in any consumer outside this
 *    workspace, however well the JavaScript runs. The contract's own `.d.ts`
 *    files are vendored beside them and the specifier is rewritten to a relative
 *    path. `pack.test.ts` proves the result by typechecking a real consumer
 *    against the installed tarball.
 *
 * ### Why `zod` is external and not bundled
 *
 * `fastmcp` reads the Zod schemas this package passes as tool `parameters` and
 * converts them to JSON Schema. Two copies of Zod in one process are two sets of
 * classes, and a schema built by one is not recognised by the other — the
 * failure would be an empty `inputSchema` on every tool, which is exactly the
 * kind of defect that ships because nothing throws.
 */

import { cp, mkdir, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { contractMissingMessage, missingContractOutput } from './contract-build.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const pkgRoot = resolve(here, '..');
const repoRoot = resolve(pkgRoot, '..', '..');
const dist = join(pkgRoot, 'dist');
const contractDist = resolve(pkgRoot, '..', 'contract', 'dist');

const CONTRACT_SPECIFIER = '@dossier/contract';
/** Where the vendored declarations land, relative to `dist`. */
const VENDOR_DIR = '_contract';

/** Every `.d.ts` under a directory, as absolute paths. */
async function declarationsIn(dir) {
  const entries = await readdir(dir, { withFileTypes: true });
  const found = [];
  for (const entry of entries) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) found.push(...(await declarationsIn(full)));
    else if (entry.name.endsWith('.d.ts')) found.push(full);
  }
  return found;
}

/**
 * Rewrite `@dossier/contract` to the vendored copy, in every emitted `.d.ts`.
 *
 * Only the exact specifier is rewritten, and only where it is quoted — a
 * substring match would also rewrite the string inside a doc comment, which is
 * prose and should keep saying the package's name.
 */
async function vendorContractTypes() {
  await cp(contractDist, join(dist, VENDOR_DIR), {
    recursive: true,
    // Declarations only. The contract's JavaScript is already inside the bundle;
    // a second copy of it here would be a second answer to what the code is.
    filter: async (source) => {
      if (source.endsWith('.d.ts')) return true;
      const info = await stat(source);
      return info.isDirectory();
    },
  });

  // `@dossier/contract` is CommonJS, and its own declarations use extensionless
  // relative imports. Under this package's `nodenext` ESM resolution those are
  // an error, so the vendored copy declares itself CommonJS — which is what it
  // is — and the extensionless imports inside it become legal again.
  await writeFile(
    join(dist, VENDOR_DIR, 'package.json'),
    `${JSON.stringify({ type: 'commonjs' }, null, 2)}\n`,
    'utf8',
  );

  const files = (await declarationsIn(dist)).filter(
    (file) => !file.startsWith(join(dist, VENDOR_DIR)),
  );

  for (const file of files) {
    const text = await readFile(file, 'utf8');
    if (!text.includes(CONTRACT_SPECIFIER)) continue;
    const toVendor = relative(dirname(file), join(dist, VENDOR_DIR, 'index.js'));
    const specifier = toVendor.startsWith('.') ? toVendor : `./${toVendor}`;
    await writeFile(
      file,
      text
        .replaceAll(`from '${CONTRACT_SPECIFIER}'`, `from '${specifier}'`)
        .replaceAll(`from "${CONTRACT_SPECIFIER}"`, `from "${specifier}"`)
        .replaceAll(`import('${CONTRACT_SPECIFIER}')`, `import('${specifier}')`)
        .replaceAll(`import("${CONTRACT_SPECIFIER}")`, `import("${specifier}")`),
      'utf8',
    );
  }
}

const SHEBANG = '#!/usr/bin/env node\n';

async function ensureShebang() {
  const entry = join(dist, 'index.js');
  const text = await readFile(entry, 'utf8');
  if (text.startsWith('#!')) return;
  await writeFile(entry, SHEBANG + text, 'utf8');
}

async function main() {
  // FIRST, and before anything is deleted.
  //
  // The old order cleared `dist` and then let `tsc` discover the missing
  // contract, which meant a build that could never succeed began by destroying
  // the output of the last one that did — and `tsc` emits declarations despite
  // type errors, so what it left behind was fourteen `.d.ts` files and no
  // JavaScript. A consumer then failed on a missing bundle in a package whose
  // types resolved. Refusing here costs one `stat` and leaves the previous
  // build intact.
  const missing = missingContractOutput(contractDist);
  if (missing !== null) {
    process.stderr.write(contractMissingMessage(relative(repoRoot, missing)));
    process.exit(1);
  }

  // The order is load-bearing, and owning it here is why `tsc` is invoked from
  // this script rather than from the npm script beside it: `dist` is cleared
  // first, and a clear that ran AFTER `tsc` would delete every declaration it
  // had just emitted — which is exactly what happened the first time this ran.
  await rm(dist, { recursive: true, force: true });
  await mkdir(dist, { recursive: true });

  execFileSync(
    process.platform === 'win32' ? 'tsc.cmd' : 'tsc',
    ['-p', join(pkgRoot, 'tsconfig.build.json')],
    { cwd: pkgRoot, stdio: 'inherit', env: { ...process.env, PATH: `${join(pkgRoot, 'node_modules', '.bin')}:${process.env.PATH ?? ''}` } },
  );

  await build({
    entryPoints: [
      join(pkgRoot, 'src', 'index.ts'),
      join(pkgRoot, 'src', 'server.ts'),
      // The in-process host's entry. Deliberately a THIRD bundle rather than a
      // re-export from `server.js`: this one must not pull in `fastmcp`, and an
      // entry point is the only thing that guarantees it does not.
      join(pkgRoot, 'src', 'rpc.ts'),
    ],
    outdir: dist,
    bundle: true,
    platform: 'node',
    format: 'esm',
    // The floor `engines` declares. Raising it here without raising that would
    // ship syntax a supported Node cannot parse.
    target: 'node20',
    // Bundling minified would make a stack trace from a user's machine useless,
    // and the size that buys is irrelevant for a package that is launched once.
    minify: false,
    sourcemap: false,
    external: ['fastmcp', 'zod'],
    // **This banner is load-bearing and its absence does not fail any build.**
    //
    // `@dossier/contract` emits CommonJS, and it `require`s `zod`, which is
    // external. esbuild cannot rewrite a `require` of an external package into
    // an ESM import in place, so it emits its `__require` shim — which throws
    // `Dynamic require of "zod" is not supported` at the first line of the
    // bundle. Typecheck passed, the bundle was produced without a warning, and
    // `node dist/index.js --version` died on load.
    //
    // esbuild's shim defers to a module-scoped `require` when one exists, so
    // defining one from `createRequire` is all it takes. Found by running the
    // packed binary out of the workspace, which is the only place it shows.
    banner: {
      js:
        "import { createRequire as __dossierCreateRequire } from 'node:module';\n" +
        'const require = __dossierCreateRequire(import.meta.url);',
    },
    logLevel: 'warning',
  });

  await ensureShebang();
  await vendorContractTypes();
}

await main();
