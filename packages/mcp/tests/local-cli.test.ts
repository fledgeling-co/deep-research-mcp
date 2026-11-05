import { chmod, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  CLI_ADAPTERS,
  checkHeadlessArgv,
  clearHeadlessFormCache,
  normaliseModelName,
  parseModelAnswer,
  probeCli,
  probeCliModel,
  resolveHeadless,
  resolveOnPath,
  CLI_SEARCH_MCP_SERVER,
  type CliAdapter,
  cliWorkDir,
} from '../src/local/cli.js';
import { describeProbeAge, readModelCache, writeModelCache } from '../src/local/model-cache.js';
import { summariseSearchSpend } from '../src/providers/local.js';

/**
 * CLI detection.
 *
 * The load-bearing behaviour is refusal: two vendors ship a binary called
 * `agent` and two ship one called `grok`, so a probe that trusts the name on
 * PATH can hand a research brief to a completely different vendor's tool on a
 * completely different bill. Every test here is about identity.
 */

let dir: string;
let originalPath: string | undefined;

/** A fake executable that prints whatever we tell it to. */
async function fakeBin(name: string, prints: string): Promise<string> {
  const path = join(dir, name);
  await writeFile(path, `#!/bin/sh\necho "${prints}"\n`);
  await chmod(path, 0o755);
  return path;
}

const adapter = (over: Partial<CliAdapter>): CliAdapter => ({
  id: 'claude',
  label: 'Test CLI',
  bin: 'faketool',
  versionArgs: ['--version'],
  identity: /test cli/i,
  pathHints: [],
  authPaths: [],
  headless: (p) => ['-p', p],
  billing: 'test',
  ...over,
});

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'dossier-cli-'));
  originalPath = process.env['PATH'];
  process.env['PATH'] = dir;
  // The headless-form probe caches by resolved absolute path, and every test
  // here writes a different fake binary to a fresh temp path, so this is belt
  // and braces rather than load-bearing. It is here because a cache keyed on a
  // path that a later test reuses is exactly the failure that only shows on the
  // second run of the suite.
  clearHeadlessFormCache();
});

afterEach(async () => {
  if (originalPath === undefined) delete process.env['PATH'];
  else process.env['PATH'] = originalPath;
  await rm(dir, { recursive: true, force: true });
});

describe('resolving a binary', () => {
  it('finds an executable on PATH and ignores a non-executable file', async () => {
    await writeFile(join(dir, 'notexec'), 'x');
    await fakeBin('faketool', 'anything');
    expect(resolveOnPath('faketool')).toBe(join(dir, 'faketool'));
    expect(resolveOnPath('notexec')).toBeNull();
    expect(resolveOnPath('definitely-not-installed')).toBeNull();
  });
});

describe('identity confirmation', () => {
  it('accepts a binary whose version names the product', async () => {
    await fakeBin('faketool', 'Test CLI 1.2.3');
    const status = await probeCli(adapter({}));
    // No auth path declared, so it stops short of `ready` rather than guessing.
    expect(status.state).toBe('present-unauthed');
    expect(status.version).toContain('Test CLI');
  });

  it('refuses a binary of the right name that reports the wrong product', async () => {
    // The collision case, exactly: `grok` on PATH is not necessarily xAI's.
    await fakeBin('faketool', 'some-other-vendor 9.9.9');
    const status = await probeCli(adapter({}));
    expect(status.state).toBe('ambiguous');
    expect(status.detail).toMatch(/does not identify it/);
  });

  it('falls back to install path when the tool names nothing in its version', async () => {
    // Cursor's agent reports `2026.07.17-3e2a980` and nothing else, so version
    // matching cannot work and path provenance is the only signal left.
    await fakeBin('faketool', '2026.07.17-3e2a980');
    const bare = await probeCli(adapter({ identity: null }));
    expect(bare.state).toBe('ambiguous');
    const byPath = await probeCli(adapter({ identity: null, pathHints: ['dossier-cli-'] }));
    expect(byPath.state).toBe('present-unauthed');
    // And when it does reach ready, it says which signal identified it, since
    // "the path looked right" is weaker evidence than "it told us its name".
    const authPath = join(dir, 'auth.json');
    await writeFile(authPath, '{}');
    const ready = await probeCli(adapter({ identity: null, pathHints: ['dossier-cli-'], authPaths: [authPath] }));
    expect(ready.state).toBe('ready');
    expect(ready.detail).toMatch(/identified by install path rather than version string/);
  });

  it('CLI-42: identifies a binary by its own offline answer when version and path both name nothing', async () => {
    // Antigravity CLI 1.4.3 prints a bare `1.4.3` and installs to ~/.local/bin,
    // so a genuine, signed-in agy was refused on every panel (21 Oct 2026). Its
    // bundled changelog names the product, offline.
    const path = join(dir, 'faketool');
    await writeFile(
      path,
      '#!/bin/sh\nif [ "$1" = "changelog" ]; then echo "Improved the Antigravity plugin loader"; exit 0; fi\necho "1.4.3"\n',
    );
    await chmod(path, 0o755);
    const authPath = join(dir, 'auth.json');
    await writeFile(authPath, '{}');
    const probe = { args: ['changelog'], expect: /\bAntigravity\b/ } as const;

    const ready = await probeCli(adapter({ identity: /antigravity/i, identityProbe: probe, authPaths: [authPath] }));
    expect(ready.state).toBe('ready');
    expect(ready.detail).toMatch(/identified by `faketool changelog`/);

    // The probe has to name the vendor; answering at all is not identity.
    const wrong = await probeCli(
      adapter({ identity: /antigravity/i, identityProbe: { args: ['changelog'], expect: /Other Vendor/ }, authPaths: [authPath] }),
    );
    expect(wrong.state).toBe('ambiguous');
  });

  it('reports a binary that will not answer --version as ambiguous, not ready', async () => {
    const path = join(dir, 'faketool');
    await writeFile(path, '#!/bin/sh\nexit 3\n');
    await chmod(path, 0o755);
    const status = await probeCli(adapter({}));
    expect(status.state).toBe('ambiguous');
  });

  it('reports an absent binary without running anything', async () => {
    const status = await probeCli(adapter({}));
    expect(status.state).toBe('absent');
    expect(status.path).toBeUndefined();
  });

  it('reaches ready only with identity AND a sign-in file', async () => {
    await fakeBin('faketool', 'Test CLI 1.2.3');
    const authPath = join(dir, 'auth.json');
    const unauthed = await probeCli(adapter({ authPaths: [authPath] }));
    expect(unauthed.state).toBe('present-unauthed');
    await writeFile(authPath, '{}');
    const authed = await probeCli(adapter({ authPaths: [authPath] }));
    expect(authed.state).toBe('ready');
  });
});

describe('the shipped adapters', () => {
  it('date and source every subscription claim', () => {
    // Gemini CLI's consumer tier vanished between two releases of its own
    // README. A coverage claim with no date is a claim that will silently rot.
    for (const a of CLI_ADAPTERS) {
      expect(a.billing, a.id).toMatch(/20\d\d|unconfirmed|NOT/i);
    }
  });

  it('warns about the Claude Code billing trap', () => {
    // ANTHROPIC_API_KEY outranks the subscription in -p mode with no prompt,
    // which silently converts a free run into a metered one.
    const claude = CLI_ADAPTERS.find((a) => a.id === 'claude');
    expect(claude?.caution).toMatch(/ANTHROPIC_API_KEY/);
  });

  it('does not present Gemini CLI as a subscription path', () => {
    const gemini = CLI_ADAPTERS.find((a) => a.id === 'gemini');
    expect(gemini?.billing).toMatch(/API key only/i);
    expect(gemini?.billing).toMatch(/withdrawn/i);
  });

  it('passes the brief as an argv element, never through a shell', () => {
    // A research question containing a backtick must be a question, not a
    // command substitution.
    for (const a of CLI_ADAPTERS) {
      const argv = a.headless('what is `rm -rf /` in shell?');
      expect(argv, a.id).toContain('what is `rm -rf /` in shell?');
    }
  });
});

/* ------------------------------------------------------- model identity ---- */

/**
 * Asking a CLI which model it serves.
 *
 * Nothing here runs a real CLI or spends anything: the fake binary answers
 * `--version` and a `-p` prompt differently, which is exactly the shape the
 * probe drives. The load-bearing behaviour is refusal again, for the same
 * reason as identity: a one-line question handed to an unidentified binary is
 * still a prompt handed to a vendor nobody chose.
 */
async function fakeCli(name: string, version: string, answer: string): Promise<string> {
  const path = join(dir, name);
  await writeFile(
    path,
    `#!/bin/sh\nif [ "$1" = "--version" ]; then echo "${version}"; else echo "${answer}"; fi\n`,
  );
  await chmod(path, 0o755);
  return path;
}

/** An adapter that will reach `ready`: identity from the version, auth from a file. */
async function readyAdapter(over: Partial<CliAdapter> = {}): Promise<CliAdapter> {
  const authPath = join(dir, 'auth.json');
  await writeFile(authPath, '{}');
  return adapter({ authPaths: [authPath], ...over });
}

describe('CLI-23: the model probe refuses anything it has not identified', () => {
  it('does not prompt a binary whose identity is unconfirmed', async () => {
    await fakeCli('faketool', 'some-other-vendor 9.9.9', 'MODEL=Composer');
    const probe = await probeCliModel(await readyAdapter());
    expect(probe.state).toBe('refused');
    expect(probe.model).toBeUndefined();
    expect(probe.detail).toMatch(/could not be identified/);
  });

  it('does not prompt a CLI nobody has signed into', async () => {
    await fakeCli('faketool', 'Test CLI 1.2.3', 'MODEL=Composer');
    const probe = await probeCliModel(adapter({ authPaths: [join(dir, 'missing.json')] }));
    expect(probe.state).toBe('refused');
    expect(probe.detail).toMatch(/not signed in/);
  });

  it('does not prompt a CLI that is not installed', async () => {
    const probe = await probeCliModel(await readyAdapter());
    expect(probe.state).toBe('refused');
    expect(probe.detail).toMatch(/not installed/);
  });

  it('asks an identified, signed-in CLI and reports what it answered', async () => {
    await fakeCli('faketool', 'Test CLI 1.2.3', 'MODEL=Composer');
    const probe = await probeCliModel(await readyAdapter());
    expect(probe.state).toBe('probed');
    expect(probe.model).toBe('Composer');
  });

  it('reports a CLI that answers in some other shape as unreadable, and caches nothing', async () => {
    await fakeCli('faketool', 'Test CLI 1.2.3', 'I am an AI assistant and cannot say');
    const probe = await probeCliModel(await readyAdapter());
    expect(probe.state).toBe('unreadable');
    expect(probe.model).toBeUndefined();
  });
});

describe('CLI-24: reading the answer', () => {
  it('finds MODEL= inside a noisy reply and strips the decoration', () => {
    expect(parseModelAnswer('thinking...\nMODEL=Grok 4.5\n')).toBe('Grok 4.5');
    expect(parseModelAnswer('`MODEL=Composer`')).toBe('Composer');
    expect(parseModelAnswer('**MODEL=Composer**')).toBe('Composer');
    expect(parseModelAnswer('model = claude-opus-4.6')).toBe('claude-opus-4.6');
  });

  it('keeps a trailing dot that is part of the version', () => {
    // Trimming it would rename Grok 4.5 to Grok 4, which is a different model
    // and would compare unequal to every other spelling of the same one.
    expect(parseModelAnswer('MODEL=Grok 4.5')).toBe('Grok 4.5');
  });

  it('refuses the prompt echoed back, rather than caching the placeholder', () => {
    // Two CLIs that both echoed would look like one model and one of them
    // would silently lose its seat on the panel.
    expect(parseModelAnswer('MODEL=<the name of the model writing this reply>')).toBeNull();
    expect(parseModelAnswer('no answer here')).toBeNull();
    expect(parseModelAnswer('MODEL=   ')).toBeNull();
  });

  it('compares models by shape, not by punctuation', () => {
    expect(normaliseModelName('Grok 4.5')).toBe(normaliseModelName('grok-4.5'));
    expect(normaliseModelName('Grok_4.5')).toBe('grok 4.5');
    // And keeps two genuinely different models apart, including the version.
    expect(normaliseModelName('Grok 4.5')).not.toBe(normaliseModelName('Grok 4'));
    expect(normaliseModelName('Composer')).not.toBe(normaliseModelName('Grok 4.5'));
  });
});

describe('CLI-25: the probed-model cache', () => {
  it('round-trips a reading with its timestamp', async () => {
    await writeModelCache(dir, new Map([['cursor', 'Composer']]), 1_700_000_000_000);
    const cache = readModelCache(dir);
    expect(cache.get('cursor')?.model).toBe('Composer');
    expect(cache.get('cursor')?.probedAt).toBe(1_700_000_000_000);
    // Derived on read, so an edited file cannot make the comparison key
    // disagree with the model name printed beside it.
    expect(cache.get('cursor')?.normalised).toBe('composer');
  });

  it('merges rather than replacing, so probing one CLI does not un-probe the rest', async () => {
    await writeModelCache(dir, new Map([['cursor', 'Composer']]), 1_700_000_000_000);
    await writeModelCache(dir, new Map([['grok', 'Grok 4.5']]), 1_700_000_001_000);
    const cache = readModelCache(dir);
    expect(cache.get('cursor')?.model).toBe('Composer');
    expect(cache.get('grok')?.model).toBe('Grok 4.5');
  });

  it('reads a corrupt or absent file back as never-probed rather than throwing', async () => {
    expect(readModelCache(join(dir, 'nothing-here')).size).toBe(0);
    await writeFile(join(dir, 'cli-models.json'), '{ not json');
    expect(readModelCache(dir).size).toBe(0);
    // An unknown envelope is not half-believed either. Losing the cache costs a
    // warning; trusting a malformed one could drop a backend someone pays for.
    await writeFile(join(dir, 'cli-models.json'), JSON.stringify({ version: 9, entries: {} }));
    expect(readModelCache(dir).size).toBe(0);
  });

  it('skips a malformed entry and keeps the rest of the file', async () => {
    await writeFile(
      join(dir, 'cli-models.json'),
      JSON.stringify({
        version: 1,
        entries: {
          cursor: { model: 'Composer', probedAt: 1_700_000_000_000 },
          grok: { model: '', probedAt: 1_700_000_000_000 },
          codex: { model: 'GPT-5.6' },
          'not-a-cli': { model: 'x', probedAt: 1 },
        },
      }),
    );
    const cache = readModelCache(dir);
    expect([...cache.keys()]).toEqual(['cursor']);
  });

  it('never writes an empty probe, so a failed run leaves the last answer alone', async () => {
    await writeModelCache(dir, new Map([['cursor', 'Composer']]), 1_700_000_000_000);
    await writeModelCache(dir, new Map());
    expect(readModelCache(dir).get('cursor')?.model).toBe('Composer');
  });

  it('reports the age of a reading in words', () => {
    const now = 1_700_000_000_000;
    expect(describeProbeAge(now, now)).toBe('just now');
    expect(describeProbeAge(now - 5 * 60_000, now)).toBe('5 minutes ago');
    expect(describeProbeAge(now - 3 * 3_600_000, now)).toBe('3 hours ago');
    expect(describeProbeAge(now - 2 * 86_400_000, now)).toBe('2 days ago');
  });
});

/* --------------------------------------------------- headless argv form ---- */

/**
 * Choosing, and then checking, the argv that carries the brief.
 *
 * The defect these cover shipped and broke every `local-codex` run: the adapter
 * sent `--search`, which is valid on `codex` and invalid on `codex exec`, so
 * clap refused the invocation before any research happened. A hermetic suite
 * could not see it, because nothing in the suite ran the real argv against a
 * real binary and nothing checked that it parsed.
 *
 * Nothing here shells out to a real CLI. The fake binary below is scripted to
 * behave like an argument parser: it accepts a known flag set, prints help, and
 * refuses anything else with the message clap actually emits.
 */

/**
 * A fake binary that parses arguments.
 *
 * `--version` identifies it. `--help` prints usage and exits 0, but only after
 * every earlier argument has been checked against `accepted`, which is the
 * ordering a real parser has and the reason a `--help` probe is a parse test.
 */
async function fakeParser(
  name: string,
  opts: { version: string; accepted: readonly string[]; helpMentions?: readonly string[] },
): Promise<string> {
  const path = join(dir, name);
  const accepted = opts.accepted.join(' ');
  const mentions = (opts.helpMentions ?? []).join('\\n');
  await writeFile(
    path,
    `#!/bin/sh
if [ "$1" = "--version" ]; then echo "${opts.version}"; exit 0; fi
help=0
for arg in "$@"; do
  case "$arg" in
    --help) help=1 ;;
    -*)
      ok=0
      for allowed in ${accepted}; do
        if [ "$arg" = "$allowed" ]; then ok=1; fi
      done
      if [ "$ok" = "0" ]; then
        echo "error: unexpected argument '$arg' found" >&2
        exit 2
      fi
      ;;
  esac
done
if [ "$help" = "1" ]; then printf 'Usage: fake [OPTIONS]\\n${mentions}\\n'; exit 0; fi
echo "ran with: $@"
exit 0
`,
  );
  await chmod(path, 0o755);
  return path;
}

describe('CLI-26: no shipped adapter sends an argument its binary rejects', () => {
  // `--skip-git-repo-check` joined the argv deliberately: Codex refuses any
  // directory it does not consider trusted, and its trust list is granted
  // interactively so no headless invocation can ever satisfy it. It is only
  // defensible alongside `cliWorkDir`, which runs it in an empty scratch repo.
  it('does not send `--search` to `codex exec`', () => {
    // The whole defect. `--search` is documented on `codex --help` and absent
    // from `codex exec --help`, so every headless run died at clap's argument
    // parsing. Verified by hand against codex-cli 0.145.0: `codex exec
    // --search` answers `error: unexpected argument '--search' found`.
    const codex = CLI_ADAPTERS.find((a) => a.id === 'codex');
    expect(codex?.headless('a question')).toEqual([
      'exec',
      '-m',
      'gpt-6.1-sol',
      '-c',
      'model_reasoning_effort="high"',
      '--skip-git-repo-check',
      'a question',
    ]);
    expect(codex?.headless('a question')).not.toContain('--search');
  });

  it('keeps the older form reachable, behind a probe of the binary rather than a version number', () => {
    // An older Codex may genuinely take `--search` on `exec`. The alternate is
    // not deleted; it is gated on what this binary documents.
    const codex = CLI_ADAPTERS.find((a) => a.id === 'codex');
    expect(codex?.headlessAlternate?.argv('a question')).toEqual(['exec', '--search', 'a question']);
    expect(codex?.headlessAlternate?.probeArgs).toEqual(['exec', '--help']);
  });

  it('denies a Claude member the MCP servers it would otherwise read its siblings through', () => {
    // `cliWorkDir` closed the `../reports` route. This closes the other one: a
    // spawn inherits the operator's config, so it arrives holding
    // `mcp__…__dossier__research_read` and can ask Dossier for the other
    // members' reports. Measured 18 Aug 2026 — a member reported "four AI
    // backends analyzing 281 combined sources" and cited zero sources itself.
    const claude = CLI_ADAPTERS.find((a) => a.id === 'claude');
    const argv = claude?.headless('a question') ?? [];
    expect(argv).toContain('--strict-mcp-config');
    expect(argv[argv.indexOf('--mcp-config') + 1]).toBe('{"mcpServers":{}}');
  });

  it('loads no settings file into a Claude member, so an operator env block cannot reroute it', () => {
    // `cliEnv` strips ANTHROPIC_API_KEY, and `~/.claude/settings.json` put it
    // back along with an ANTHROPIC_BASE_URL pointing at a local relay. Measured
    // 5 Nov 2026: every member got `API Error: 409 ... 3 of 3 accounts needing
    // re-login` from that relay. `project,local` is not enough either, because
    // a member inherits Dossier's working directory and a project there can set
    // its own env and hooks.
    const claude = CLI_ADAPTERS.find((a) => a.id === 'claude');
    for (const searchConfig of [undefined, '/tmp/run.mcp.json']) {
      const argv = claude?.headless('a question', undefined, searchConfig) ?? [];
      const at = argv.indexOf('--setting-sources');
      expect(at).toBeGreaterThanOrEqual(0);
      expect(argv[at + 1]).toBe('');
      // The flag and its value come before the brief, which stays last.
      expect(at).toBeLessThan(argv.indexOf('-p'));
      expect(argv[argv.length - 1]).toBe('a question');
    }
  });

  it('grants the tools with ONE comma-separated token, because the flag is variadic', () => {
    // `--allowedTools <tools...>` passed as separate words consumes whatever
    // follows: the denylist this replaced ate `-p` and the brief as tool names
    // and exited 0 having answered nothing. Same class of silent argv failure as
    // `codex exec --search`.
    const claude = CLI_ADAPTERS.find((a) => a.id === 'claude');
    const argv = claude?.headless('a question') ?? [];
    const allowed = argv[argv.indexOf('--allowedTools') + 1] ?? '';
    expect(allowed.split(' ')).toHaveLength(1);
    // The brief must survive as its own element, and the token after the list
    // must be a flag rather than part of it.
    expect(argv).toContain('a question');
    expect(argv[argv.indexOf('--allowedTools') + 2]).toMatch(/^-/);
  });

  it('grants a member search, fetch and the loader those deferred schemas need — and nothing else', () => {
    // An allowlist, because denying tools one at a time lost the race twice: with
    // the filesystem denied the member delegated "repository surveys" to
    // subagents through `Agent` and returned 489 characters with no sources.
    const claude = CLI_ADAPTERS.find((a) => a.id === 'claude');
    const argv = claude?.headless('a question', undefined, '/tmp/x.mcp.json') ?? [];
    const allowed = (argv[argv.indexOf('--allowedTools') + 1] ?? '').split(',');
    expect(allowed).toContain(CLI_SEARCH_MCP_SERVER);
    expect(allowed).toContain('WebFetch');
    // Load-bearing rather than incidental: search and fetch arrive as deferred
    // tools, so a member without the loader cannot call what it was granted.
    expect(allowed).toContain('ToolSearch');
    for (const banned of ['Agent', 'Task', 'Workflow', 'Skill', 'Bash', 'Read', 'Write']) {
      expect(allowed, banned).not.toContain(banned);
    }
  });

  it('mounts the search server by path, never inline, because the config carries an API key', () => {
    // argv is readable through `ps`.
    const claude = CLI_ADAPTERS.find((a) => a.id === 'claude');
    const argv = claude?.headless('a question', undefined, '/tmp/run.mcp.json') ?? [];
    expect(argv[argv.indexOf('--mcp-config') + 1]).toBe('/tmp/run.mcp.json');
    expect(argv.join(' ')).not.toMatch(/GEMINI_API_KEY/);
    expect(argv).toContain('--strict-mcp-config');
  });

  it('mounts nothing at all when there is no search config, rather than falling back to inherited servers', () => {
    // A member with no search is still better than a member that can read its
    // siblings, so the empty config is the floor and never omitted.
    const claude = CLI_ADAPTERS.find((a) => a.id === 'claude');
    const argv = claude?.headless('a question') ?? [];
    expect(argv[argv.indexOf('--mcp-config') + 1]).toBe('{"mcpServers":{}}');
    expect(argv).toContain('--strict-mcp-config');
    const allowed = (argv[argv.indexOf('--allowedTools') + 1] ?? '').split(',');
    expect(allowed).not.toContain(CLI_SEARCH_MCP_SERVER);
  });

  it('keeps the brief last and the model flag intact when a model is named', () => {
    const claude = CLI_ADAPTERS.find((a) => a.id === 'claude');
    const argv = claude?.headless('a question', 'claude-opus-4-5') ?? [];
    expect(argv[argv.length - 1]).toBe('a question');
    expect(argv[argv.length - 2]).toBe('-p');
    expect(argv[argv.indexOf('--model') + 1]).toBe('claude-opus-4-5');
    expect(argv).toContain('--strict-mcp-config');
  });

  it('CLI-41: pins a model and an effort on every member when the operator names neither', () => {
    // Three Claude members ran on whatever the CLI defaulted to and were killed
    // at minute 45 with nothing written (21 Oct 2026). A lane that inherits its
    // model and effort is not the lane that was chosen.
    const argvOf = (id: string, model?: string): readonly string[] =>
      CLI_ADAPTERS.find((a) => a.id === id)?.headless('q', model) ?? [];
    const after = (argv: readonly string[], flag: string): string | undefined => argv[argv.indexOf(flag) + 1];

    expect(after(argvOf('claude'), '--model')).toBe('claude-opus-5-5');
    expect(after(argvOf('claude'), '--effort')).toBe('high');
    expect(after(argvOf('codex'), '-m')).toBe('gpt-6.1-sol');
    expect(after(argvOf('grok'), '-m')).toBe('grok-4.7');
    expect(after(argvOf('grok'), '--effort')).toBe('high');
    expect(after(argvOf('agy'), '--model')).toBe('gemini-4-argon-high');
    // agy is given a fresh project, so another live agy session cannot lend it
    // a different repo's context.
    expect(argvOf('agy')).toContain('--new-project');

    // The operator's model still wins, and the brief stays last.
    for (const id of ['claude', 'codex', 'grok', 'agy']) {
      const argv = argvOf(id, 'operator-model');
      expect(argv, id).toContain('operator-model');
      expect(argv, id).not.toContain(CLI_ADAPTERS.find((a) => a.id === id)?.defaultModel);
      expect(argv[argv.length - 1], id).toBe('q');
    }
  });

  it('still passes the brief as an argv element for every adapter, including the alternate', () => {
    const hostile = 'what is `rm -rf /` in shell?';
    for (const a of CLI_ADAPTERS) {
      expect(a.headless(hostile), a.id).toContain(hostile);
      if (a.headlessAlternate) expect(a.headlessAlternate.argv(hostile), a.id).toContain(hostile);
    }
  });
});

describe('CLI-27/28: the headless form is probed, not assumed', () => {
  const codexish = (over: Partial<CliAdapter> = {}): CliAdapter =>
    adapter({
      headless: (p) => ['exec', p],
      headlessAlternate: {
        probeArgs: ['exec', '--help'],
        expect: /--search\b/,
        argv: (p) => ['exec', '--search', p],
        why: 'this build documents it',
      },
      ...over,
    });

  it('uses the alternate when the binary documents it', async () => {
    const bin = await fakeParser('faketool', {
      version: 'Test CLI 1.0',
      accepted: ['--search'],
      helpMentions: ['      --search  Search the web'],
    });
    const headless = await resolveHeadless(codexish(), bin);
    expect(headless('q')).toEqual(['exec', '--search', 'q']);
  });

  it('uses the current form when the binary does not document the alternate', async () => {
    const bin = await fakeParser('faketool', { version: 'Test CLI 2.0', accepted: [] });
    const headless = await resolveHeadless(codexish(), bin);
    expect(headless('q')).toEqual(['exec', 'q']);
  });

  it('falls back to the current form when the probe cannot answer at all', async () => {
    // A probe that fails says nothing about which form is right. Guessing the
    // alternate on a failure would turn one unreadable binary into a broken run.
    const path = join(dir, 'faketool');
    await writeFile(path, '#!/bin/sh\nexit 7\n');
    await chmod(path, 0o755);
    const headless = await resolveHeadless(codexish(), path);
    expect(headless('q')).toEqual(['exec', 'q']);
  });

  it('caches by resolved absolute path, so two installs of one CLI can differ', async () => {
    // Two Codex installs on one machine really can be different builds, and
    // the name on PATH does not distinguish them. Caching by CLI id alone would
    // serve the first one's answer to the second.
    const old = await fakeParser('old-codex', {
      version: 'Test CLI 1.0',
      accepted: ['--search'],
      helpMentions: ['      --search'],
    });
    const current = await fakeParser('new-codex', { version: 'Test CLI 2.0', accepted: [] });
    expect((await resolveHeadless(codexish(), old))('q')).toEqual(['exec', '--search', 'q']);
    expect((await resolveHeadless(codexish(), current))('q')).toEqual(['exec', 'q']);
    // And the answer is remembered rather than re-probed: deleting the binary
    // leaves the cached decision intact.
    await rm(old, { force: true });
    expect((await resolveHeadless(codexish(), old))('q')).toEqual(['exec', '--search', 'q']);
  });

  it('leaves an adapter with no alternate exactly as declared, probing nothing', async () => {
    const plain = adapter({});
    const headless = await resolveHeadless(plain, join(dir, 'does-not-exist'));
    expect(headless('q')).toEqual(['-p', 'q']);
  });
});

describe('CLI-29/30/31: the parse-only argv self-test', () => {
  /** An adapter that reaches `ready`, so the self-test will actually run it. */
  async function ready(over: Partial<CliAdapter> = {}): Promise<CliAdapter> {
    const authPath = join(dir, 'auth.json');
    await writeFile(authPath, '{}');
    return adapter({ authPaths: [authPath], ...over });
  }

  it('accepts an invocation the binary parses', async () => {
    await fakeParser('faketool', { version: 'Test CLI 1.0', accepted: ['-p'] });
    const check = await checkHeadlessArgv(await ready());
    expect(check.state).toBe('accepted');
    // The REAL argv, with the brief replaced by an inert token and the help
    // flag appended. Not a stand-in: the point is that these exact flags parsed.
    expect(check.argv).toEqual(['-p', 'dossier-argv-self-test', '--help']);
  });

  it('catches exactly the shipped defect: an argument the binary refuses', async () => {
    // `--search` accepted nowhere, which is what `codex exec` does with it.
    await fakeParser('faketool', { version: 'Test CLI 1.0', accepted: [] });
    const check = await checkHeadlessArgv(await ready({ headless: (p) => ['exec', '--search', p] }));
    expect(check.state).toBe('rejected');
    expect(check.detail).toMatch(/REFUSED/);
    expect(check.detail).toMatch(/unexpected argument '--search'/);
  });

  it('reports a non-zero exit with no parse signature as inconclusive, never as rejected', async () => {
    // A binary that wants a login exits non-zero and is not a broken adapter.
    // Accusing it would send a bug report to the wrong person.
    const path = join(dir, 'faketool');
    await writeFile(
      path,
      '#!/bin/sh\nif [ "$1" = "--version" ]; then echo "Test CLI 1.0"; exit 0; fi\necho "not logged in" >&2\nexit 1\n',
    );
    await chmod(path, 0o755);
    const check = await checkHeadlessArgv(await ready());
    expect(check.state).toBe('inconclusive');
    expect(check.detail).toMatch(/not logged in/);
  });

  it('blames its own probe rather than the adapter when the refusal names `--help`', async () => {
    // The help flag is ours, not the adapter's. A binary that refuses it is
    // telling us about our probe.
    const path = join(dir, 'faketool');
    await writeFile(
      path,
      '#!/bin/sh\nif [ "$1" = "--version" ]; then echo "Test CLI 1.0"; exit 0; fi\n' +
        'echo "error: unexpected argument \'--help\' found" >&2\nexit 2\n',
    );
    await chmod(path, 0o755);
    const check = await checkHeadlessArgv(await ready());
    expect(check.state).toBe('inconclusive');
  });

  it('never invokes an absent binary', async () => {
    const check = await checkHeadlessArgv(await ready());
    expect(check.state).toBe('skipped');
    expect(check.argv).toEqual([]);
    expect(check.detail).toMatch(/not installed/);
  });

  it('never invokes an unidentified binary, on the same rule as a research run', async () => {
    await fakeParser('faketool', { version: 'some-other-vendor 9.9.9', accepted: ['-p'] });
    const check = await checkHeadlessArgv(await ready());
    expect(check.state).toBe('skipped');
    expect(check.detail).toMatch(/could not be identified/);
  });

  it('tests the form the probe chose, not the declared default', async () => {
    // An older binary that documents `--search` and accepts only `--search`
    // must come back accepted, which only happens if the self-test asks the
    // same question `createRun` would.
    await fakeParser('faketool', {
      version: 'Test CLI 1.0',
      accepted: ['--search'],
      helpMentions: ['      --search'],
    });
    const check = await checkHeadlessArgv(
      await ready({
        headless: (p) => ['exec', p],
        headlessAlternate: {
          probeArgs: ['exec', '--help'],
          expect: /--search\b/,
          argv: (p) => ['exec', '--search', p],
          why: 'documented here',
        },
      }),
    );
    expect(check.state).toBe('accepted');
    expect(check.argv).toContain('--search');
  });
});

describe('path provenance is directory provenance', () => {
  it('does not accept a binary because its own filename matches the hint', async () => {
    // `pathHints: ['claude']` matched against the full path is satisfied by the
    // binary being called `claude`, which is the one fact already known. So a
    // hostile `claude` on PATH printing anything at all would have been
    // "identified by install path". Hints are matched against the directory.
    await fakeBin('faketool', 'not a real product');
    const byOwnName = await probeCli(adapter({ identity: null, pathHints: ['faketool'] }));
    expect(byOwnName.state).toBe('ambiguous');
  });

  it('accepts a binary living in the vendor’s own directory', async () => {
    await fakeBin('faketool', 'not a real product');
    // The temp directory stands in for `~/.grok/` or `~/.codex/`.
    const byDir = await probeCli(adapter({ identity: null, pathHints: ['dossier-cli-'] }));
    expect(byDir.state).toBe('present-unauthed');
  });
});

describe('CLI-32: a CLI is run with stdin closed, in a scratch directory', () => {
  // Reported on 0.10.0: Codex alone reported "failed to answer, exited
  // non-zero" while three other CLIs answered. Two causes, both mine.
  //
  // `codex exec` refuses any directory it does not consider trusted, and its
  // trust list is granted interactively, so no headless invocation can satisfy
  // it. And a CLI given its prompt in argv may still wait on stdin; `execFile`
  // leaves that an open pipe, and it accepts a `stdio` option that it ignores,
  // so the obvious fix looks applied and does nothing.
  it('sends the flag that lets codex run headlessly at all', () => {
    const codex = CLI_ADAPTERS.find((a) => a.id === 'codex');
    expect(codex?.headless('q')).toContain('--skip-git-repo-check');
  });

  it('gives a scratch directory that exists and holds nothing', async () => {
    // `.git` is deliberately not asserted. `cliWorkDir` git-initialises the
    // directory and swallows a failure, because a scratch directory that
    // cannot be made is not worth failing a research run over. Whether `git`
    // is on PATH is a fact about the environment, not about this code, and
    // asserting it here makes the suite fail on machines the product works on.
    const root = await mkdtemp(join(tmpdir(), 'wd-'));
    const work = cliWorkDir(root);
    const { existsSync, readdirSync } = await import('node:fs');
    expect(existsSync(work), 'the directory itself is the contract').toBe(true);
    // This assertion used to require the opposite, and the requirement was the
    // defect. Putting the scratch directory under the store left every CLI
    // panel member one `..` from `reports/`, `runs/`, `sessions/` and
    // `ledger.jsonl` — every other member's finished report, readable.
    //
    // That matters more here than it would elsewhere. A panel beats a single
    // backend only because its members answer independently, and
    // `countsAsCorroboration` treats two members agreeing as two sources. A
    // member that read the others first is an echo, and nothing downstream can
    // tell an echo from agreement. It was observed before it was found: one CLI
    // member summarised two others' reports and its own run was billed as an
    // independent voice.
    expect(work.startsWith(root), 'it must NOT live under the store').toBe(false);
    expect(
      readdirSync(work).filter((f) => f !== '.git' && f !== '.gitignore'),
      'nothing in it worth reaching for',
    ).toHaveLength(0);
  });

  it('does not sit above anything Dossier wrote, whatever the store path is', async () => {
    // Stronger than "not under this store": the scratch directory must not be
    // an ancestor of a store either, since `..` walks both ways badly.
    const root = await mkdtemp(join(tmpdir(), 'wd-'));
    const work = cliWorkDir(root);
    expect(root.startsWith(work), 'and the store must not sit under it').toBe(false);
    // And one directory PER store. The first version of this fix shared a
    // single directory across every store, which swapped leaking into the
    // store for two concurrent runs sharing a working directory — caught by a
    // test that passed alone and failed in the full suite.
    expect(cliWorkDir(await mkdtemp(join(tmpdir(), 'wd2-')))).not.toBe(work);
    // Same store in, same directory out, or the git init is paid every call.
    expect(cliWorkDir(root)).toBe(work);
  });

  it('closes stdin, so a CLI that waits for input does not hang', async () => {
    // The fake drains stdin before answering, exactly as codex does. Under the
    // old execFile path stdin stayed an open pipe, the drain never ended, and
    // the probe reported a healthy binary as a broken adapter.
    const authPath = join(dir, 'auth.json');
    await writeFile(authPath, '{}');
    const bin = join(dir, 'faketool');
    await writeFile(
      bin,
      '#!/bin/sh\nif [ "$1" = "--version" ]; then echo "Test CLI 1.0"; exit 0; fi\ncat > /dev/null\necho "printed after stdin closed"\nexit 0\n',
    );
    await chmod(bin, 0o755);
    const check = await checkHeadlessArgv(adapter({ authPaths: [authPath] }), 5_000);
    expect(check.state, 'a drained stdin must not read as a rejected argv').toBe('accepted');
  });
});

/* ------------------------------------------------- search spend reporting ---- */

/**
 * What a member's searches cost.
 *
 * The provider reserves a CLI run at $0.00 because the model is subscription
 * funded. Granting the member a search server made that a partial truth: its
 * searches are metered Google calls. These pin the honest reporting of that.
 */
describe('summarising a member’s search spend', () => {
  const line = (over: Record<string, unknown> = {}) =>
    JSON.stringify({ grounded: true, totalTokens: 100, estimatedUsd: 0.02, ...over });

  it('says nothing at all when the member had no search grant', () => {
    // The ordinary case. An empty note would imply a cost of zero, which is a
    // different claim from "no searches were made through us".
    expect(summariseSearchSpend('')).toBeUndefined();
    expect(summariseSearchSpend('   \n  \n')).toBeUndefined();
  });

  it('sums cost and tokens across searches and names the totals', () => {
    const out = summariseSearchSpend([line(), line(), line()].join('\n')) ?? '';
    expect(out).toMatch(/3 search\(es\)/);
    expect(out).toMatch(/3 grounded/);
    expect(out).toMatch(/300 tokens/);
    expect(out).toMatch(/\$0\.0600/);
  });

  it('states plainly that the spend is outside the reserved band', () => {
    // The whole point: a reader who sees $0.00 on the run must not conclude the
    // searches were free.
    const out = summariseSearchSpend(line()) ?? '';
    expect(out).toMatch(/Billed to the Google key/);
    expect(out).toMatch(/not part of this run's reserved cost band/);
  });

  it('refuses to present a partial sum as a total', () => {
    const out = summariseSearchSpend([line(), line({ estimatedUsd: undefined })].join('\n')) ?? '';
    expect(out).toMatch(/across 1 of them, the rest unpriced/);
  });

  it('says how to get a figure when nothing was priced', () => {
    const out = summariseSearchSpend(line({ estimatedUsd: undefined })) ?? '';
    expect(out).toMatch(/GOOGLE_SEARCH_PRICE_\*/);
    expect(out).not.toMatch(/\$0\.0000/);
  });

  it('skips a malformed line rather than losing the whole accounting', () => {
    // A truncated final write should cost one record, not the file.
    const out = summariseSearchSpend([line(), '{not json', line()].join('\n')) ?? '';
    expect(out).toMatch(/2 search\(es\)/);
  });

  it('counts an ungrounded search as a search but not as grounded', () => {
    const out = summariseSearchSpend([line(), line({ grounded: false })].join('\n')) ?? '';
    expect(out).toMatch(/2 search\(es\), 1 grounded/);
  });
});
