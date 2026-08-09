/**
 * The other half of the `.env.example` guard.
 *
 * `env-example-lint.mjs` fails on a key declared **twice**. It cannot see one
 * declared **zero** times, and the omission is the more expensive defect: a
 * duplicate is ambiguous, an omission is invisible. A value that lives only in
 * one engineer's shell is a deploy that works on one machine.
 *
 * This sweeps `process.env` **reads** and reconciles each against the
 * `.env.example` that owns it. Same shape as its sibling, deliberately: one
 * implementation here, a CLI at the bottom, and a test that imports these
 * functions and runs them over the whole repo.
 *
 *   - `node scripts/env-completeness-lint.mjs`, the CLI.
 *   - `apps/web/lib/env-completeness.test.ts`, which runs it in the gate.
 *
 * ## What this checks, and what it deliberately does not
 *
 * It checks **documentation**, never **presence**. It reads source files and
 * `.env.example` files; it never inspects `process.env` at runtime and never
 * asks whether a value is set.
 *
 * That distinction is the whole design. `MONGODB_URI` and `REDIS_URL` are absent
 * by design on the free tier — both are documented, and both being unset is
 * correct. A guard that reported "MONGODB_URI is required and missing" on a
 * developer's machine would be switched off inside a week, and rightly. This one
 * cannot produce that sentence, because it never looks at an environment.
 */

import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import { SKIP_DIRS } from './env-example-lint.mjs';

/** Sources that can contain a `process.env` read. */
const SOURCE_EXTENSIONS = /\.(?:m|c)?[jt]sx?$/;

/**
 * The other three languages in this repo that read environment.
 *
 * A sweep that silently covered only TypeScript would report a clean repo while
 * each app's `fastlane/Fastfile` demanded four values nothing checked and the two
 * fastlane `.env.example` files sat inert beside them, owning no source at all.
 * Each language gets its own reader and its own classifier, because "is this
 * required" is a different question in each: `${X:?msg}` aborts, `ENV.fetch("X")`
 * raises, `env["X"]` returns nil.
 */
const SHELL_EXTENSIONS = /\.sh$/;
const SWIFT_EXTENSIONS = /\.swift$/;
/** fastlane's files are Ruby with no extension. */
const RUBY_EXTENSIONS = /\.rb$|(?:^|[\\/])(?:Fastfile|Appfile|Matchfile|Pluginfile)$/;

const LANGUAGE_TESTS = [SOURCE_EXTENSIONS, SHELL_EXTENSIONS, SWIFT_EXTENSIONS, RUBY_EXTENSIONS];

/** Which reader a file gets, or `undefined` when it is not a source at all. */
export function languageOf(file) {
  if (SOURCE_EXTENSIONS.test(file)) return 'ts';
  if (SHELL_EXTENSIONS.test(file)) return 'shell';
  if (SWIFT_EXTENSIONS.test(file)) return 'swift';
  if (RUBY_EXTENSIONS.test(file)) return 'ruby';
  return undefined;
}

/**
 * Values the runtime provides. Never `.env.example` material.
 *
 * A `.env.example` listing `PATH` is noise, and noise is how a guard stops being
 * read. `VERCEL*` and `npm_*` are prefixes because both platforms inject a whole
 * family (`VERCEL_OIDC_TOKEN`, `VERCEL_ENV`, `npm_package_version`, …).
 */
const PLATFORM_KEYS = new Set(['NODE_ENV', 'CI', 'PATH', 'HOME', 'TZ', 'NEXT_RUNTIME']);
const PLATFORM_PREFIXES = ['VERCEL', 'npm_', 'TURBO_', 'GITHUB_'];

/**
 * Sources outside the deployment surface.
 *
 * `.env.example` documents what a **deployment** needs. `E2E_API_PORT` and
 * `DOSSIER_MONGO_TEST_URI` are harness knobs — demanding they be documented as
 * deployed environment is the same over-reach as demanding an optional var be
 * documented as required, and ends the same way.
 *
 * These reads are still collected and counted; §counts on the CLI prints them,
 * because a guard that quietly drops findings is one nobody can audit.
 */
const NON_DEPLOYED_SEGMENTS = new Set(['e2e', 'test', 'tests', '__tests__', 'scripts', 'fixtures']);
const NON_DEPLOYED_FILE = /(?:^|[.\/])(?:playwright|vitest|jest|next|eslint|tailwind|postcss|turbo)\.config\./;

/**
 * Basename words that mark a file as harness rather than deployment.
 *
 * Split on `.` and `-` so `mongo.test-harness.ts` is caught. It lives in `src/`
 * and compiles into `dist/`, but its own docblock says what it is: `describe` /
 * `describe.skip` machinery that only a test imports. Whole-word matching is the
 * point — a deployed `latest-run.ts` must not be swept out by a substring match
 * on "test".
 */
const HARNESS_WORDS = new Set([
  'test',
  'tests',
  'spec',
  'specs',
  'fixture',
  'fixtures',
  'mock',
  'mocks',
  'harness',
]);

/**
 * `packages/mcp` is the published engine: off limits to this fleet, with its own
 * gate and its own env conventions. A finding inside it would be one this repo's
 * app gate may not fix. Its `.env.example` stays in the declaration set, which is
 * harmless — `ownerFor` means the engine's file can never satisfy an app's read.
 */
const UNSWEPT_ROOTS = ['packages/mcp'];

/** Every source file under `root`, repo-relative, sorted. */
export function findSourceFiles(root) {
  const found = [];

  const walk = (dir) => {
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      // An unreadable directory is not an undocumented env var. Skipping it
      // keeps the guard from failing a run for a reason unrelated to env.
      return;
    }
    for (const entry of entries) {
      if (entry.isDirectory()) {
        if (SKIP_DIRS.has(entry.name)) continue;
        walk(join(dir, entry.name));
      } else if (LANGUAGE_TESTS.some((test) => test.test(entry.name))) {
        found.push(relative(root, join(dir, entry.name)));
      }
    }
  };

  walk(root);
  return found.filter((file) => !UNSWEPT_ROOTS.some((r) => file.startsWith(`${r}/`))).sort();
}

function isPlatformKey(key) {
  return PLATFORM_KEYS.has(key) || PLATFORM_PREFIXES.some((p) => key.startsWith(p));
}

function isNonDeployed(file) {
  const parts = file.split(/[\\/]/);
  // Case-insensitively, because Swift capitalises: the macOS app's suites live
  // in `apps/macos/Tests/DossierRunnersTests/`, and a case-sensitive `tests`
  // demanded a `.env.example` for the provider keys a unit test invents.
  if (parts.slice(0, -1).some((p) => NON_DEPLOYED_SEGMENTS.has(p.toLowerCase()))) return true;
  const basename = parts[parts.length - 1];
  if (NON_DEPLOYED_FILE.test(basename)) return true;
  return basename
    .split('.')
    .slice(0, -1)
    .flatMap((part) => part.split('-'))
    .some((word) => HARNESS_WORDS.has(word));
}

/**
 * Required or optional, read from the shape of the code around the read.
 *
 * **The verdict is exact; this label is a hint.** Whether a key is declared is
 * decided by parsing and cannot be wrong. Whether it is required is a heuristic
 * over source text, and a misread produces a slightly-wrong sentence in a
 * message — never a wrong pass or a wrong fail. That asymmetry is what makes a
 * heuristic acceptable here at all.
 *
 * Two forms are recognised, because both appear in this repo:
 *
 *   const port = Number(process.env.PORT ?? 3101);        // inline fallback
 *
 *   const url = process.env.WEB_INTERNAL_URL;             // assigned, then
 *   if (url === undefined) return { outcome: 'unset' };   // guarded below
 *
 * Plus two shapes that a first pass got wrong, both real code in this repo when
 * it was written. A `??` whose fallback wraps onto the next line looked
 * required, and so did a comparison against a literal — `process.env.APNS_ENVIRONMENT
 * === 'production' ? 'production' : 'sandbox'` has an else branch and is plainly
 * optional. Both misreads named a var "required" that has a perfectly good
 * default, which is exactly the sentence §the module docblock says this guard
 * must never produce.
 */
export function classifyRead(lines, index, key) {
  const line = lines[index];
  const access = `process\\.env(?:\\.${key}|\\[\\s*['"\`]${key}['"\`]\\s*\\])`;

  const inline = new RegExp(`${access}\\s*(?:\\?\\?|\\|\\|)\\s*([^;,)\\n]+)`).exec(line);
  if (inline !== null) {
    return { classification: 'optional', shape: describeFallback(inline[1].trim()) };
  }

  // `process.env.X ??` with the fallback wrapped onto the following line.
  if (new RegExp(`${access}\\s*(?:\\?\\?|\\|\\|)\\s*$`).test(line)) {
    const next = (lines[index + 1] ?? '').trim();
    return { classification: 'optional', shape: describeFallback(next.replace(/[;,]$/, '')) };
  }

  // Compared against a literal: the code is testing the value, not requiring it,
  // and the comparison's other branch is the default.
  if (new RegExp(`${access}\\s*[!=]==?\\s*['"\`]`).test(line)) {
    return {
      classification: 'optional',
      shape: 'compared against a literal, so an unset value takes the other branch',
    };
  }

  // An assignment whose binding is guarded within the next few lines. Six is
  // enough for the `const a = …; const b = …; if (a === undefined || b === …)`
  // shape this repo actually uses, and short enough that an unrelated later
  // guard on a same-named variable is not swept in.
  const assigned = new RegExp(
    `(?:const|let|var)\\s+([A-Za-z_$][\\w$]*)\\s*=\\s*${access}\\s*;?\\s*$`,
  ).exec(line);
  if (assigned !== null) {
    const binding = assigned[1];
    const guard = new RegExp(
      `(?:${binding}\\s*(?:===?|!==?)\\s*(?:undefined|null)|(?:===?|!==?)\\s*${binding}\\b|!\\s*${binding}\\b|${binding}\\s*(?:\\?\\?|\\|\\|)|typeof\\s+${binding})`,
    );
    for (const next of lines.slice(index + 1, index + 7)) {
      if (guard.test(next)) {
        return { classification: 'optional', shape: 'guarded, and the code degrades when it is unset' };
      }
    }
  }

  return { classification: 'required', shape: undefined };
}

/**
 * A fallback expression, said the way a reader needs to hear it.
 *
 * Three cases, because quoting the raw source is only useful in one of them:
 *
 *   - The fallback is another `process.env` read. The var then has no default at
 *     all, it has an *alternative*, and calling the other variable a "default"
 *     sends someone looking for a value that does not exist.
 *   - The fallback is short and self-contained. Quote it — `defaults to 3101` is
 *     the whole answer, and it turns documenting the key into a ten-second edit.
 *   - The fallback is a wrapped multi-line expression. Quoting a fragment of it
 *     produces `defaults to (environment === 'production'` — an unbalanced paren
 *     that reads as a bug in the guard. Say it has one and let the file:line do
 *     the rest.
 */
function describeFallback(expression) {
  const other = /process\.env\.([A-Za-z_][A-Za-z0-9_]*)/.exec(expression);
  if (other !== null) return `falls back to another env var, ${other[1]}`;

  const balanced =
    expression.length > 0 &&
    expression.length <= 32 &&
    [...expression].filter((c) => c === '(').length ===
      [...expression].filter((c) => c === ')').length;

  return balanced ? `defaults to ${expression}` : 'has a fallback in the code';
}

/**
 * Every `process.env` read under `root`.
 *
 * Both access forms are matched: `process.env.KEY` and `process.env['KEY']`. A
 * sweep that only understood the dot form would report clean on a codebase that
 * had moved to the bracket form, which is the worst possible way for a guard to
 * be wrong.
 */
export function findEnvReads(root, sources) {
  const reads = [];
  const files =
    sources ??
    findSourceFiles(root).map((file) => ({ file, text: readFileSync(join(root, file), 'utf8') }));

  for (const { file, text } of files) {
    const language = languageOf(file);
    const lines = text.split(/\r?\n/);
    const found =
      language === 'shell'
        ? shellReads(lines)
        : language === 'swift'
          ? swiftReads(lines)
          : language === 'ruby'
            ? rubyReads(lines)
            : typeScriptReads(lines);

    for (const read of found) {
      const excluded = isPlatformKey(read.key)
        ? 'platform'
        : isNonDeployed(file)
          ? 'non-deployed'
          : undefined;
      reads.push({ ...read, file, language, excluded });
    }
  }

  return reads;
}

/** `process.env.KEY` and `process.env['KEY']`, classified by `classifyRead`. */
function typeScriptReads(lines) {
  const reads = [];
  lines.forEach((line, index) => {
    const seen = new Set();
    const matches = [
      ...line.matchAll(/process\.env\.([A-Za-z_][A-Za-z0-9_]*)/g),
      ...line.matchAll(/process\.env\[\s*['"`]([A-Za-z_][A-Za-z0-9_]*)['"`]\s*\]/g),
    ];
    for (const match of matches) {
      const key = match[1];
      // One line reading the same key twice is one read, not two findings.
      if (seen.has(key)) continue;
      seen.add(key);
      reads.push({ key, line: index + 1, ...classifyRead(lines, index, key) });
    }
  });
  return reads;
}

/**
 * `$NAME` / `${NAME…}` in a shell script, minus the script's own locals.
 *
 * A shell has one namespace for both, so the only thing separating a read of the
 * environment from a variable the script set two lines up is whether the script
 * set it. Assignment means a statement that *starts* with `NAME=`; a line that
 * continues the previous one does not count, because
 * `xcodebuild … \` / `  DEVELOPMENT_TEAM="$DEVELOPMENT_TEAM" build \` is an
 * argument to a command and not an assignment — read as one, it would hide the
 * single genuine environment requirement in `apps/macos/scripts/sign.sh`.
 *
 * Only SCREAMING_CASE names are treated as candidates. That is a convention
 * rather than a rule of the language, and it is the convention every script here
 * follows; the alternative is reporting every lowercase loop variable that the
 * assignment rule did not happen to catch.
 */
function shellReads(lines) {
  const assigned = new Set();
  let continuation = false;
  for (const line of lines) {
    const match = /^\s*(?:export\s+|local\s+|declare\s+|readonly\s+)?([A-Za-z_][A-Za-z0-9_]*)=/.exec(
      line,
    );
    if (match !== null && !continuation) assigned.add(match[1]);
    continuation = /\\$/.test(line);
  }

  const reads = [];
  lines.forEach((line, index) => {
    const seen = new Set();
    for (const match of line.matchAll(/\$\{?([A-Z_][A-Z0-9_]*)\b(:?[-=?+][^}]*)?\}?/g)) {
      const key = match[1];
      if (!/[A-Z]/.test(key) || assigned.has(key) || seen.has(key)) continue;
      seen.add(key);
      reads.push({ key, line: index + 1, ...classifyShellRead(match[2]) });
    }
  });
  return reads;
}

/** `${X:-default}` is a default; `${X:?message}` is a stated requirement. */
export function classifyShellRead(expansion) {
  if (expansion === undefined || expansion === '') return { classification: 'required' };
  const operator = /^:?([-=?+])(.*)$/.exec(expansion);
  if (operator === null) return { classification: 'required' };
  if (operator[1] === '?') {
    return { classification: 'required', shape: 'the script aborts when it is unset' };
  }
  const fallback = operator[2].trim();
  return {
    classification: 'optional',
    shape: fallback === '' ? 'defaults to empty' : describeFallback(fallback),
  };
}

/**
 * `ENV.fetch("X")` and `ENV["X"]` in Ruby — which is what fastlane is.
 *
 * The two are opposites and both appear in the two `Fastfile`s: `fetch` raises
 * on a missing key, `ENV[…]` yields nil and lets the lane carry on with it.
 */
function rubyReads(lines) {
  const reads = [];
  lines.forEach((line, index) => {
    const seen = new Set();
    for (const match of line.matchAll(
      /ENV\.fetch\(\s*['"]([A-Za-z_][A-Za-z0-9_]*)['"]\s*(,)?/g,
    )) {
      if (seen.has(match[1])) continue;
      seen.add(match[1]);
      reads.push({
        key: match[1],
        line: index + 1,
        classification: match[2] === undefined ? 'required' : 'optional',
        shape: match[2] === undefined ? 'ENV.fetch raises when it is unset' : 'has a fallback',
      });
    }
    for (const match of line.matchAll(/ENV\[\s*['"]([A-Za-z_][A-Za-z0-9_]*)['"]\s*\]/g)) {
      if (seen.has(match[1])) continue;
      seen.add(match[1]);
      reads.push({
        key: match[1],
        line: index + 1,
        classification: 'optional',
        shape: 'ENV[…] is nil when it is unset',
      });
    }
  });
  return reads;
}

/**
 * `ProcessInfo.processInfo.environment["X"]` and `getenv("X")` in Swift.
 *
 * A subscript that is being ASSIGNED is skipped. `apps/macos` builds the
 * environment it hands a child process — `environment["DOSSIER_CLOUD_URL"] =
 * settings.cloudURL` — and reading those as this app's own requirements would
 * demand a `.env.example` for values the Mac app supplies rather than needs.
 */
function swiftReads(lines) {
  const reads = [];
  lines.forEach((line, index) => {
    const seen = new Set();
    const matches = [
      ...line.matchAll(/environment\[\s*"([A-Za-z_][A-Za-z0-9_]*)"\s*\](\s*=[^=]|\s*\?\?)?/g),
      ...line.matchAll(/getenv\(\s*"([A-Za-z_][A-Za-z0-9_]*)"\s*\)(\s*\?\?)?/g),
    ];
    for (const match of matches) {
      const key = match[1];
      const trailer = match[2] ?? '';
      if (/^\s*=[^=]/.test(trailer)) continue; // a write, not a read
      if (seen.has(key)) continue;
      seen.add(key);
      reads.push({
        key,
        line: index + 1,
        classification: trailer.includes('??') ? 'optional' : 'required',
        shape: trailer.includes('??') ? 'has a fallback in the code' : undefined,
      });
    }
  });
  return reads;
}

/**
 * Each directory holding an `.env.example`, mapped to the keys it declares.
 *
 * The declaration rule is the sibling's, so the two guards agree on what a
 * declaration is: only `^KEY=` counts. A commented `# JWT_SECRET=` is
 * documentation, and an `=` inside a value is not a second key.
 */
export function declaredKeysByDir(root) {
  const byDir = new Map();
  for (const [dir, declarations] of declarationsByDir(root)) {
    byDir.set(dir, new Set(declarations.map((d) => d.key)));
  }
  return byDir;
}

/**
 * The same walk, keeping each declaration's line and its `consumed-by:` note.
 *
 * The reverse direction needs both: the line so a finding can be opened, and the
 * note so a key nothing names can still be legitimate.
 */
export function declarationsByDir(root) {
  const byDir = new Map();

  const walk = (dir) => {
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (entry.isDirectory()) {
        if (SKIP_DIRS.has(entry.name)) continue;
        walk(join(dir, entry.name));
      } else if (entry.name === '.env.example') {
        byDir.set(relative(root, dir), parseEnvExample(readFileSync(join(dir, entry.name), 'utf8')));
      }
    }
  };

  walk(root);
  return byDir;
}

/**
 * `KEY=` declarations, each carrying the `consumed-by:` note that covers it.
 *
 * The note lives in the comment block above the key, which is where a deployer
 * reading this file for that key is already looking. That placement is the
 * point: an exemption list inside this script would tell the guard why a key is
 * alive and tell the person filling the value in nothing at all, and it would
 * rot the first time the key moved.
 *
 * A note covers the whole uninterrupted RUN of keys beneath it, because that is
 * how these files are written — one comment block, then the group of keys it
 * describes. `STRIPE_PRICE_MONTHLY / _QUARTERLY / _ANNUAL` are three lines under
 * one explanation, and demanding a comment between each of them to satisfy a
 * lint is the lint dictating prose. A blank line or a new comment block ends the
 * run, so a note cannot leak down the rest of the file.
 */
export function parseEnvExample(text) {
  const declarations = [];
  let blockNote;
  let previousWasComment = false;

  for (const [index, line] of text.split(/\r?\n/).entries()) {
    const comment = /^\s*#\s?(.*)$/.exec(line);
    if (comment !== null) {
      if (!previousWasComment) blockNote = undefined;
      const note = /consumed-by:\s*(.+)$/i.exec(comment[1]);
      if (note !== null) blockNote = note[1].trim();
      previousWasComment = true;
      continue;
    }
    previousWasComment = false;

    const declaration = /^([A-Za-z_][A-Za-z0-9_]*)=/.exec(line);
    if (declaration !== null) {
      declarations.push({ key: declaration[1], line: index + 1, consumedBy: blockNote });
      continue;
    }

    // A blank line, or anything else, ends the run the note covers.
    blockNote = undefined;
  }

  return declarations;
}

/**
 * The app a declaration belongs to, which is the scope its keys must be used in.
 *
 * Ownership is deliberately asymmetric between the two directions. A READ must
 * be documented in the NEAREST `.env.example` above it, because the question is
 * where a deployer of that unit will look. A DECLARATION is alive if anything in
 * the same app refers to it, because the question is whether the value is dead —
 * and `DEVELOPMENT_TEAM`, declared in `apps/macos/fastlane/.env.example` and
 * read by `apps/macos/scripts/sign.sh`, is not dead. Any wider and the direction
 * stops working: the five push keys stranded in `apps/web/.env.example` are read
 * by `apps/api`, and a repo-wide "is it read anywhere" check calls all five fine.
 */
export function appScopeOf(dir) {
  const parts = dir.split(/[\\/]/);
  if ((parts[0] === 'apps' || parts[0] === 'packages') && parts.length >= 2) {
    return `${parts[0]}/${parts[1]}`;
  }
  return dir;
}

/**
 * The `.env.example` that owns a file: the nearest one at or above it.
 *
 * Nearest rather than any, because a key documented in `apps/web`'s file does
 * not help `apps/api`'s deploy. A global "declared somewhere" check would have
 * called `INTERNAL_BILLING_SECRET` satisfied while the api's own file was
 * missing it — and that is the exact class of defect this guard exists for.
 */
export function ownerFor(file, dirs) {
  let dir = dirname(file);
  for (;;) {
    const key = dir === '.' ? '' : dir;
    if (dirs.has(key)) return key;
    if (dir === '.' || dir === '' || !dir.includes(sep)) {
      return dirs.has('') ? '' : undefined;
    }
    dir = dirname(dir);
  }
}

/**
 * Keys a `.env.example` declares that nothing in its app refers to.
 *
 * ## Why this asks a looser question than the forward direction
 *
 * The forward direction parses the access — `process.env.X`, `${X}`,
 * `ENV.fetch("X")` — because it points at a file and a line and says *this read*
 * is undocumented. Precision there is the whole value, and a false positive is a
 * wrong failure.
 *
 * This direction asks whether a documented value is DEAD, and precision about
 * the access form is exactly the wrong tool for it. Five idioms in this repo
 * read a key without the key ever appearing beside `process.env`:
 *
 *     requireEnv('ADMIN_API_SECRET')            apps/admin/lib/api-admin.ts
 *     const V = 'DOSSIER_CLOUD_URL'; env[V]     packages/app-mcp/src/config.ts
 *     config.get('PAIRING_HMAC_SECRET')         apps/api/src/pairing/pairing.secrets.ts
 *     process.env[`STRIPE_PRICE_${plan}`]       apps/api/src/billing/billing.adapters.ts
 *     the provider SDK reading its own key      ANTHROPIC_API_KEY
 *
 * A parser that understood four of those would confidently report the fifth key
 * as dead and invite someone to delete a value a deploy needs. So the test is
 * whether the key's NAME occurs anywhere in the app's deployment-surface source.
 * The asymmetry is deliberate: a false negative here costs a stale line in a
 * file, and a false positive costs a production outage.
 *
 * Test and fixture files are not evidence, for a reason this guard demonstrated
 * on itself: `env-completeness.test.ts` names `APNS_KEY_ID` in a fixture, and
 * counting that would have let the guard's own suite certify as live one of the
 * exact stranded keys the guard exists to find.
 */
export function findUnreadDeclarations(root, sources) {
  const findings = [];

  for (const [dir, declarations] of declarationsByDir(root)) {
    if (UNSWEPT_ROOTS.some((r) => dir === r || dir.startsWith(`${r}/`))) continue;

    const scope = appScopeOf(dir);
    const inScope = sources.filter(
      ({ file }) => (scope === '' || file.startsWith(`${scope}/`)) && !isNonDeployed(file),
    );

    for (const declaration of declarations) {
      if (declaration.consumedBy !== undefined) continue;
      const mention = new RegExp(`\\b${declaration.key}\\b`);
      if (inScope.some(({ text }) => mention.test(text))) continue;
      findings.push({ ...declaration, file: join(dir, '.env.example'), scope });
    }
  }

  return findings;
}

/** The one-line human form of an unread declaration. */
export function describeUnread(finding) {
  return (
    `${finding.file}:${finding.line}: ${finding.key} is declared and nothing in ` +
    `${finding.scope === '' ? 'the repo' : finding.scope} refers to it. Delete it, or — if ` +
    `something outside this app's source consumes it — say what, in a ` +
    `"# consumed-by: …" comment directly above the key.`
  );
}

/**
 * The reads that are never documented, plus the counts of what was excluded.
 *
 * Findings carry the classification so the message can tell a reader how to
 * document the key — never so that an optional one is described as required.
 */
export function lintEnvCompleteness(root) {
  const sources = findSourceFiles(root).map((file) => ({
    file,
    text: readFileSync(join(root, file), 'utf8'),
  }));

  const dirs = declaredKeysByDir(root);
  const reads = findEnvReads(root, sources);

  const findings = [];
  const excluded = { platform: 0, 'non-deployed': 0 };
  const seen = new Set();

  for (const read of reads) {
    if (read.excluded !== undefined) {
      excluded[read.excluded] += 1;
      continue;
    }

    const owner = ownerFor(read.file, dirs);
    if (owner === undefined) {
      findings.push({ ...read, owner: undefined, reason: 'unowned' });
      continue;
    }
    if (dirs.get(owner).has(read.key)) continue;

    // One finding per key per owning file. The same key read on six lines is
    // one thing to document, and six copies of it buries the other findings.
    const dedupe = `${owner} ${read.key}`;
    if (seen.has(dedupe)) continue;
    seen.add(dedupe);

    findings.push({ ...read, owner, reason: 'undeclared' });
  }

  return {
    findings,
    unread: findUnreadDeclarations(root, sources),
    excluded,
    reads: reads.length,
    files: dirs.size,
  };
}

/** The one-line human form of a finding. Optional is never called required. */
export function describeFinding(finding) {
  const where = `${finding.file}:${finding.line}`;
  if (finding.reason === 'unowned') {
    return `${where}: ${finding.key} is read from a directory with no .env.example above it — there is nowhere to document it`;
  }
  const target = join(finding.owner, '.env.example');
  if (finding.classification === 'optional') {
    return `${where}: ${finding.key} is read (optional — ${finding.shape}) and is declared in no ${target}. Declare it as optional with its default, so a deployer knows the knob exists.`;
  }
  return `${where}: ${finding.key} is read with no fallback and is declared in no ${target}. A deploy without it breaks.`;
}

// ── CLI ──────────────────────────────────────────────────────────────────────

// Importing this module must not run the sweep — the test imports it.
const invokedDirectly =
  process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href;

if (invokedDirectly) {
  const root = process.argv[2] ?? process.cwd();
  const { findings, unread, excluded, reads, files } = lintEnvCompleteness(root);

  // One report, both directions. They are the same defect seen from two sides —
  // the canonical list and the code disagreeing about what this repo needs — and
  // splitting them across two scripts is how one of them stops being run.
  for (const finding of findings) {
    console.error(describeFinding(finding));
  }
  for (const finding of unread) {
    console.error(describeUnread(finding));
  }

  const swept =
    `${reads} env read(s) across ${files} .env.example scope(s), in TypeScript, shell, Swift ` +
    `and Ruby; ${excluded.platform} platform-provided and ${excluded['non-deployed']} outside ` +
    `the deployment surface, both excluded.`;

  if (findings.length > 0 || unread.length > 0) {
    console.error(
      `\n${findings.length} undocumented env var(s) and ${unread.length} declared but unread. ${swept}`,
    );
    process.exit(1);
  }
  console.log(`No undocumented env vars and none declared unread. ${swept}`);
}
