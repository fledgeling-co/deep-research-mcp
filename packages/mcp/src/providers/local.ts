import { spawn } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import type { Config } from '../config.js';
import { loopProvider } from './loop.js';
import type { CreateRunArgs, DeepResearchClient } from '../gemini/client.js';
import type { CostBand, DurationOptions } from '../gemini/cost.js';
import type { InteractionSnapshot } from '../gemini/types.js';
import {
  ARGV_REJECTION_PATTERN,
  CLI_ADAPTERS,
  CLI_IDS,
  cliEnv,
  hasSignInFile,
  probeCli,
  resolveHeadless,
  resolveOnPath,
  type CliAdapter,
  type CliId,
} from '../local/cli.js';
import type {
  Capabilities,
  CredentialStatus,
  LocalProviderId,
  ProviderEstimate,
  ResearchProvider,
} from './types.js';

/**
 * A coding CLI you already pay for, as a research backend.
 *
 * No API bill: the run draws on a subscription the user already has, which for
 * most people is the tier they will actually use. The evidence says it is not a
 * downgrade either — Claude Code driving plain web search scored 97.0% at $1.54
 * on the April 2026 agent bench while a premium deep-research API scored 75.8%
 * at $10.92 on the same questions.
 *
 * ## One backend per CLI, not one backend that chooses
 *
 * Until 0.6.0 this file exported a single `local` provider that picked the
 * best CLI on PATH and ignored the rest. On a machine with three subscriptions
 * signed in that used one of them and wasted two, on every run, which is the
 * opposite of what a panel is for. There is now one provider instance per CLI,
 * with its own id (`local-claude`, `local-codex`, ...), its own label, its own
 * detection and its own transcripts, so the free lane holds every capable
 * signed-in CLI and a CLI installed without a sign-in is reported unavailable
 * on its own rather than taking the lane down with it.
 *
 * ## Preferred when it is installed, signed in and capable
 *
 * This was the other way round until 0.5.1. The old rule kept `local` out of
 * automatic selection entirely, on the grounds that a $0 backend wins every
 * cost tie-break while spending a subscription quota Dossier cannot meter, and
 * running a third-party binary on the user's machine. The reasoning was sound
 * and the default was still wrong: the owner asked for the subscription they
 * already pay for to be used ahead of an API bill, and a research tool that
 * quietly bills an API when a capable CLI is sitting on PATH is not serving
 * them.
 *
 * So the router now prefers this backend, honestly:
 *
 * - **Capability first, unchanged.** A CLI cannot enforce a date window, reach
 *   X, filter domains, or offer an editable plan, and the capability filter
 *   eliminates it from all of those before preference is ever consulted. The
 *   preference only ever picks between backends that can all do the job.
 * - **Installed and signed in**, established by file existence alone. A CLI
 *   nobody has signed into would trade a working paid run for a failing free
 *   one.
 * - **Said out loud.** The routing reason states that a subscription quota is
 *   being spent rather than an API balance, and that Dossier cannot meter it.
 * - **`DOSSIER_PROVIDERS` overrides in both directions**: list it to force the
 *   CLI, or omit it to keep the CLI out of automatic selection entirely.
 *
 * Identity is still confirmed at spawn, not at routing time. Preference decides
 * *which* backend; `probeCli` in `createRun` decides whether the binary on PATH
 * is really the tool it claims to be, and refuses an unidentified one.
 *
 * ## Durability
 *
 * The child is detached and its lifecycle is recorded by a small supervisor
 * process rather than by this server, so a run survives Dossier restarting —
 * the same promise the API-backed runs make. Output streams to a file in the
 * store; a sidecar records the exit. If the supervisor dies too, `getRun` falls
 * back to "process gone, output present" and reports that inference rather than
 * a confident status it cannot support.
 */

/**
 * The supervisor, run as `node -e`.
 *
 * Deliberately not a shell: the brief is passed as an argv element, and a shell
 * would make a research question with a backtick in it an arbitrary command.
 * Deliberately not this process either: an in-process child dies with the
 * server, and durability across restarts is the whole point of the store.
 */
const SUPERVISOR = `
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const [out, side, deadlineMs, maxBytes, bin, ...rest] = process.argv.slice(1);
const sink = fs.createWriteStream(out, { flags: 'a' });
// The sidecar is the "this run is over" signal, so it MUST be the last thing
// written. \`sink\` is a buffered stream and the sidecar was written with
// writeFileSync the moment the child closed, so an observer could see exit 0,
// call the run completed, and then read an output file Node had not flushed
// yet. That is a report of zero characters on a run that succeeded, and it is
// not hypothetical: it failed a CI gate as an empty report on a run whose fake
// CLI had echoed one line. Locally the output is small and wins the race.
let settled = false;
const done = (payload) => {
  if (settled) return;
  settled = true;
  const write = () => { try { fs.writeFileSync(side, JSON.stringify(payload)); } catch {} };
  // end() flushes what is buffered and calls back once it is on its way to the
  // OS; only then may the sidecar claim the run is finished.
  try { sink.end(write); } catch { write(); }
};
let written = 0, truncated = false, finished = false;
try {
  const child = spawn(bin, rest, { stdio: ['ignore', 'pipe', 'pipe'] });
  // Cap the output. A chatty CLI could otherwise fill the store, and the cap
  // is announced in the file rather than silently swallowing the tail.
  const take = (chunk) => {
    if (truncated) return;
    written += chunk.length;
    if (written > Number(maxBytes)) {
      truncated = true;
      try { fs.appendFileSync(out, '\\n\\n_[output truncated: the CLI exceeded the size limit]_\\n'); } catch {}
      try { child.kill('SIGTERM'); } catch {}
      return;
    }
    sink.write(chunk);
  };
  child.stdout.on('data', take);
  child.stderr.on('data', take);
  // And a deadline. A hung CLI holds a run open forever otherwise, and the
  // run has no other way to end.
  let timedOut = false;
  const timer = setTimeout(() => {
    if (finished) return;
    timedOut = true;
    try { child.kill('SIGTERM'); } catch {}
    setTimeout(() => { try { child.kill('SIGKILL'); } catch {} }, 10000).unref();
  }, Number(deadlineMs));
  child.on('error', (e) => { finished = true; clearTimeout(timer); done({ exit: -1, error: String(e && e.message), at: Date.now() }); });
  child.on('close', (code, signal) => {
    finished = true;
    clearTimeout(timer);
    done({
      exit: truncated ? -1 : code === null ? -1 : code,
      signal: signal || null,
      at: Date.now(),
      ...(truncated ? { error: 'the CLI produced more output than the limit allows' } : {}),
      ...(timedOut && !truncated
        ? { error: 'the CLI was stopped at the ' + String(Math.round(Number(deadlineMs) / 60000)) + '-minute wall-clock limit, and a headless CLI writes its report only at the end, so nothing it found was kept' }
        : {}),
    });
  });
} catch (e) {
  done({ exit: -1, error: String(e && e.message), at: Date.now() });
}
`;

const SidecarSchema = z.object({
  exit: z.number(),
  signal: z.string().nullable().optional(),
  error: z.string().optional(),
  at: z.number(),
});

/** A research report is large; a runaway CLI is larger. */
const MAX_OUTPUT_BYTES = 8 * 1024 * 1024;

/** Preference order: quality first, then cost, then breadth. */
// `grok` sits ahead of `cursor` deliberately. Both can be pointed at Grok 4.5,
// and when the model dedupe fires it keeps whichever is earlier here. Keeping
// xAI's own CLI is the better survivor for a Grok model: it is first-party for
// those weights, so a capability xAI adds later arrives there first. Cursor's
// default is its own Composer model, so on an ordinary install the two do not
// collide at all and this order never comes up.
const PREFERENCE: readonly string[] = ['claude', 'agy', 'codex', 'grok', 'cursor'];

/**
 * Every CLI, strongest first.
 *
 * Derived from `CLI_IDS` rather than being a second hand-written list, so a CLI
 * added to the adapter table gets a backend without an edit here. One not named
 * in `PREFERENCE` sorts to the end rather than vanishing: an unranked backend
 * that still runs is a smaller surprise than one silently dropped.
 */
export const CLI_ORDER: readonly CliAdapter[] = [...CLI_ADAPTERS].sort((a, b) => rank(a.id) - rank(b.id));

function rank(id: CliId): number {
  const at = PREFERENCE.indexOf(id);
  return at === -1 ? PREFERENCE.length + CLI_IDS.indexOf(id) : at;
}

/**
 * The backends this config admits, strongest first.
 *
 * `DOSSIER_LOCAL_CLI` narrows the list to the one CLI named. That is the whole
 * of its meaning now: it restricts, it no longer selects, because with one
 * backend per CLI there is nothing left to select between. An unrecognised
 * value yields no local backends at all rather than quietly falling back to
 * every CLI on the machine, since a typo that widens the lane is worse than one
 * that empties it and says so in `research_doctor`.
 */
export function localProviders(config: Config): ResearchProvider[] {
  // Ordered by the operator's list where they gave one, not by preference: a
  // caller who names `codex,claude` has said which they want leading.
  const wanted =
    config.localCli.length > 0
      ? config.localCli
          .map((id) => CLI_ORDER.find((a) => a.id === id))
          .filter((a): a is CliAdapter => a !== undefined)
      : CLI_ORDER;
  return wanted.map((adapter) => localProvider(config, adapter));
}

/**
 * The same admitted CLIs, wrapped in the caller-driven loop.
 *
 * Shares `localProviders`' selection exactly, including `DOSSIER_LOCAL_CLI`, so
 * pinning one CLI pins both halves of the pair rather than leaving the loop
 * running against a backend the direct lane no longer uses.
 */
export function loopProviders(config: Config): ResearchProvider[] {
  // Ordered by the operator's list where they gave one, not by preference: a
  // caller who names `codex,claude` has said which they want leading.
  const wanted =
    config.localCli.length > 0
      ? config.localCli
          .map((id) => CLI_ORDER.find((a) => a.id === id))
          .filter((a): a is CliAdapter => a !== undefined)
      : CLI_ORDER;
  return wanted.map((adapter) => loopProvider(config, adapter));
}

export function localCost(): CostBand {
  return {
    lowUsd: 0,
    highUsd: 0,
    midUsd: 0,
    basis:
      'no API charge for the model: the run draws on your CLI subscription. It is not free in every sense — it consumes that subscription’s quota, which Dossier cannot see or meter, and where the member is granted a search server its searches are metered Google calls that are reported in the finished report rather than reserved here',
  };
}

export function localProvider(config: Config, adapter: CliAdapter): ResearchProvider {
  const capabilities: Capabilities = {
    // Deep only, deliberately. A CLI agent will happily write a table, but
    // nothing about the shape is enforced and no date or domain filter exists,
    // so advertising `wide` or `recent` here would put it in the running for
    // exactly the jobs where enforcement is the point.
    shapes: ['deep'],
    background: true,
    planReview: false,
    followUp: false,
    dateFilter: 'none',
    domainFilter: 0,
    corpus: 'local',
    // Empty for every CLI, including the ones whose model is Grok. Measured
    // rather than assumed, on 27 July 2026: asked for a real x.com post URL,
    // both `grok` and `cursor-agent` returned one, which proves only that an
    // ordinary web search reached an indexed x.com page. The discriminating
    // test is recency, because only a live firehose can serve it. Asked for a
    // post from the last three hours, both answered CANNOT, and the Grok CLI
    // announced it would sort by recency before failing to.
    //
    // So live X access stays xAI's first-party API and nothing else. The reason
    // this needs writing down is the panel's model probe: a user can point
    // Cursor at Grok 4.5, and the tempting inference is that a Grok-backed CLI
    // inherits Grok's X search. It does not. X search is a tool xAI attaches to
    // its API, not a property the weights carry, so capability is declared per
    // CLI here and is never derived from a probed model name.
    socialSources: [],
    structuredOutput: false,
    fileOutput: true,
    // 90, raised from 45 on 21 Oct 2026 after all three Claude members of
    // three panels were SIGTERMed at minute 45 with empty transcripts: exit
    // 143, reported as an unexplained exit code, and nothing kept, because
    // `-p` prints its report only when it finishes. The deadline is a guard
    // against a hung CLI, not a budget, so it sits well past a slow honest run.
    //
    // The 45 it replaced, measured. A CLI member is the slowest research path
    // Dossier has: every search is an MCP round trip through a server it spawns
    // per run, and it buffers its whole report to the end rather than streaming,
    // so a kill at the ceiling loses everything rather than truncating. A
    // five-subtopic max-tier brief landed at ~27 minutes against the old 30 —
    // under the wire, with nothing written until minute 27. The local lane was
    // also the stingiest of the providers while being the slowest: openai 45,
    // gemini 60, loop 60, xai 20 (which genuinely is fast).
    maxWallClockMinutes: 90,
    billedTo: 'subscription',
    limitations: [
      'Preferred automatically when installed, signed in and capable of the job. Set DOSSIER_PROVIDERS to keep it out.',
      'Spends your subscription quota rather than an API balance, and Dossier cannot meter that.',
      'No editable plan, no date filter, no domain filter, no follow-up turn.',
      'Runs a third-party binary on this machine, with your brief as an argument.',
      ...(adapter.caution ? [adapter.caution] : []),
    ],
  };

  // Deliberately one flat directory shared by every CLI, keyed by an
  // interaction id that carries the CLI's name. A per-CLI subdirectory would
  // strand transcripts written before the split, which `get('local')` still has
  // to be able to read back.
  const dir = join(config.storeDir, 'local');
  const outPath = (id: string): string => join(dir, `${id}.out`);
  const sidePath = (id: string): string => join(dir, `${id}.exit.json`);
  /** Where the member's search server records what each search consumed. */
  const usagePath = (id: string): string => join(dir, `${id}.usage.jsonl`);
  const pidPath = (id: string): string => join(dir, `${id}.pid.json`);

  const client: DeepResearchClient = {
    async createRun(args: CreateRunArgs): Promise<InteractionSnapshot> {
      // Identity is confirmed HERE, not only in `research_doctor`. Detection
      // is sync and can only see that a name resolves; this is the last point
      // before a brief is handed to whatever that name happens to be today,
      // and on a machine where one installer symlinks over another's binary
      // that changes between one run and the next.
      const status = await probeCli(adapter);
      if (status.state === 'absent') {
        throw new Error(`\`${adapter.bin}\` is no longer on PATH.`);
      }
      if (status.state === 'ambiguous') {
        throw new Error(
          `Refusing to run \`${adapter.bin}\`: ${status.detail} ` +
            'Handing your brief to a different vendor\'s tool is a different bill and a different privacy posture, so an unidentified binary is never used. ' +
            'Set DOSSIER_LOCAL_CLI to a backend you have verified with `research_doctor`.',
        );
      }
      const bin = status.path ?? resolveOnPath(adapter.bin);
      if (!bin) throw new Error(`\`${adapter.bin}\` is no longer on PATH.`);

      // Which headless form THIS binary takes, asked of the binary rather than
      // assumed from its version. Cached per resolved path, so this is one
      // offline `--help` per install rather than one per run.
      const headless = await resolveHeadless(adapter, bin);

      mkdirSync(dir, { recursive: true, mode: 0o700 });
      // Millisecond-plus-counter rather than a random id: this is a file name,
      // not a security boundary, and a sortable one is easier to clean up. The
      // CLI's name is in it, and the counter is module-level on purpose, so two
      // backends starting inside the same millisecond cannot mint one name and
      // write two runs into one transcript.
      const id = `loc_${adapter.id}_${Date.now().toString(36)}${String(counter++).padStart(3, '0')}`;
      writeFileSync(outPath(id), '', { mode: 0o600 });

      // A search server for the member, when we hold a key it can use.
      //
      // The member's own web search cannot be trusted on every host: through a
      // Bedrock relay, Claude Code's `WebSearch` returns prose in the slot where
      // results belong rather than failing, so a member either fabricates or
      // goes looking for evidence it should not have. Handing it a search server
      // of its own is what removes that pressure, and Dossier already holds the
      // key: the same Gemini credential its own deep-research path uses.
      //
      // Written to a file at 0600 rather than passed inline, because it carries
      // that key and argv is readable through `ps`. Absent when there is no key,
      // and the adapter then mounts nothing at all — a member with no search is
      // still better than a member that can read its siblings.
      const searchKey = config.auth.mode === 'api-key' ? config.auth.apiKey : '';
      let searchMcpConfig: string | undefined;
      if (searchKey) {
        searchMcpConfig = join(dir, `${id}.mcp.json`);
        writeFileSync(
          searchMcpConfig,
          JSON.stringify({
            mcpServers: {
              // The server name here and CLI_SEARCH_MCP_SERVER in the adapter's
              // allowlist are the same string by construction; a mismatch mounts
              // a server whose every tool is denied.
              'google-search': {
                command: 'npx',
                args: ['-y', 'google-search-api-mcp@0.1.0'],
                env: {
                  GEMINI_API_KEY: searchKey,
                  // A log PER RUN rather than the server's shared default. The
                  // question afterwards is "what did THIS run spend", and a
                  // shared log answers it only by guessing at a time window —
                  // two concurrent members would then be indistinguishable.
                  GOOGLE_SEARCH_USAGE_LOG: usagePath(id),
                },
              },
            },
          }),
          { mode: 0o600 },
        );
      }

      const child = spawn(
        process.execPath,
        [
          '-e',
          SUPERVISOR,
          outPath(id),
          sidePath(id),
          String(capabilities.maxWallClockMinutes * 60_000),
          String(MAX_OUTPUT_BYTES),
          bin,
          // The operator's model for THIS CLI, where they named one. Absent
          // otherwise, which leaves the CLI on its own default exactly as
          // before.
          ...headless(args.prompt, config.localModels[adapter.id], searchMcpConfig),
        ],
        {
          detached: true,
          stdio: 'ignore',
          // The marker that survives into any Dossier this CLI starts. A stdio
          // MCP server is a child of its client, so a panel member that calls
          // `research_start` reaches a Dossier whose config already knows it is
          // downstream of this interaction. Without it the run is billed to the
          // user and counted as an independent voice, which is the one thing a
          // panel member's answer is not.
          env: { ...cliEnv(), DOSSIER_SPAWNED_BY: id },
        },
      );
      child.unref();
      writeFileSync(
        pidPath(id),
        JSON.stringify({ pid: child.pid ?? 0, cli: adapter.id, startedAt: Date.now() }),
        { mode: 0o600 },
      );

      return {
        interactionId: id,
        status: 'in_progress',
        markdown: '',
        thoughts: [],
        images: [],
      };
    },

    getRun(interactionId: string): Promise<InteractionSnapshot> {
      const markdown = read(outPath(interactionId));
      const raw = read(sidePath(interactionId));

      if (raw) {
        const parsed = SidecarSchema.safeParse(safeJson(raw));
        if (parsed.success) {
          const ok = parsed.data.exit === 0;
          // A binary that refused the argv wrote its parser's complaint to the
          // transcript and exited before doing anything. That is a broken
          // adapter, not failed research, and reporting the two the same way is
          // how `local-codex` sent `--search` for months while every run showed
          // up as an ordinary failure.
          const argvRejected = !ok && ARGV_REJECTION_PATTERN.test(markdown);
          // What the member's searches cost, appended to the report itself. The
          // reservation was made before any search happened, so this is the only
          // place the number can honestly appear.
          const spend = ok ? summariseSearchSpend(read(usagePath(interactionId))) : undefined;
          return Promise.resolve({
            interactionId,
            status: ok ? 'completed' : 'failed',
            markdown: spend ? `${markdown}\n\n---\n\n${spend}` : markdown,
            thoughts: [],
            images: [],
            ...(ok
              ? {}
              : {
                  failureKind: argvRejected ? ('adapter-rejected' as const) : ('research' as const),
                  error: argvRejected
                    ? `\`${adapter.bin}\` refused the invocation Dossier built: ${firstLine(markdown)}`
                    : (parsed.data.error ??
                      // The CLI's own output is captured to the sidecar, and on
                      // a non-zero exit it is the only place the reason exists.
                      // Reporting a bare exit code throws it away and turns
                      // "Claude Code: usage limit reached" into an unexplained
                      // code 1, which reads as a broken adapter rather than an
                      // exhausted subscription.
                      `the CLI exited with code ${String(parsed.data.exit)}${parsed.data.signal ? ` (signal ${parsed.data.signal})` : ''}${
                        lastLines(markdown) ? `: ${lastLines(markdown)}` : ''
                      }`),
                }),
          });
        }
      }

      // No sidecar. Either still running, or the supervisor died with it.
      const pid = pidOf(read(pidPath(interactionId)));
      if (pid && alive(pid)) {
        return Promise.resolve({ interactionId, status: 'in_progress', markdown, thoughts: [], images: [] });
      }
      if (markdown.trim().length > 0) {
        return Promise.resolve({
          interactionId,
          status: 'completed',
          markdown: `${markdown}\n\n---\n\n_Dossier did not observe this run exit: the supervising process is gone and no exit status was recorded. The output above is what it wrote before that. Treat it as possibly truncated._`,
          thoughts: [],
          images: [],
        });
      }
      return Promise.resolve({
        interactionId,
        status: 'failed',
        markdown: '',
        thoughts: [],
        images: [],
        error: 'the CLI process is gone and produced no output',
      });
    },

    cancelRun(interactionId: string): Promise<void> {
      const pid = pidOf(read(pidPath(interactionId)));
      if (!pid) throw new Error('No process recorded for this run; nothing to cancel.');
      try {
        // Negative pid: the supervisor is a detached group leader, so this
        // stops the CLI it spawned as well rather than orphaning it.
        process.kill(-pid, 'SIGTERM');
      } catch {
        try {
          process.kill(pid, 'SIGTERM');
        } catch {
          throw new Error('The process was already gone.');
        }
      }
      // Confirm it actually died before recording a terminal state. Writing the
      // sidecar straight after SIGTERM declared a run finished while it was
      // still running and still consuming quota.
      return (async () => {
        for (let i = 0; i < 20; i += 1) {
          await new Promise((r) => setTimeout(r, 100));
          if (!alive(pid)) break;
          if (i === 9) {
            try {
              process.kill(-pid, 'SIGKILL');
            } catch {
              try {
                process.kill(pid, 'SIGKILL');
              } catch {
                /* already gone */
              }
            }
          }
        }
        if (alive(pid)) {
          throw new Error(
            'The CLI did not stop after SIGTERM and SIGKILL. It is still running and still consuming your quota; stop it by hand before starting another.',
          );
        }
        writeFileSync(sidePath(interactionId), JSON.stringify({ exit: -1, error: 'cancelled', at: Date.now() }), {
          mode: 0o600,
        });
      })();
    },

    followUp(): Promise<string> {
      // A CLI run is one shot. Pretending otherwise would spend a second full
      // run while calling it a cheap follow-up.
      throw new Error(
        'The local CLI backend has no follow-up turn: each invocation is a fresh session with no memory of the last. Read the report with `research_read`.',
      );
    },
  };

  const id: LocalProviderId = `local-${adapter.id}`;

  return {
    id,
    label: `${adapter.label} (local CLI, no API charge)`,
    capabilities,
    detect(): CredentialStatus {
      if (config.hermetic) return { state: 'not-configured', detail: 'hermetic mode: no subprocesses are spawned' };
      if (!resolveOnPath(adapter.bin)) {
        // Each CLI answers only for itself. One that is not installed says so
        // and drops out; the others are unaffected, which is the difference
        // between a lane of two and no lane at all.
        return {
          state: 'not-configured',
          detail: `\`${adapter.bin}\` is not on PATH`,
          fix: `Install ${adapter.label}. \`research_doctor\` identifies and verifies what you have.`,
        };
      }
      // Deliberately not `ready`: presence on PATH is not proof of identity,
      // and `research_doctor` is where the version string is checked.
      //
      // `signedIn` is the one thing that can be settled synchronously, by
      // asking whether a session file exists. Routing needs it, because
      // preferring a CLI nobody has signed into trades a working paid run for a
      // failing free one. The file is never opened.
      const signedIn = hasSignInFile(adapter);
      return {
        state: 'configured-unverified',
        detail: signedIn
          ? `${adapter.label} is on PATH with a sign-in on disk; run \`research_doctor\` to confirm its identity`
          : `${adapter.label} is on PATH but no sign-in state was found; run \`${adapter.bin}\` once and sign in`,
        signedIn,
        ...(signedIn ? {} : { fix: `Run \`${adapter.bin}\` once and sign in, then re-run \`research_doctor\`` }),
      };
    },
    modelFor(): string {
      // The product name, not a model version. Which model the subscription
      // serves is the CLI's own decision and it does not report it, so naming
      // one here would be an attribution Dossier cannot support.
      return adapter.label;
    },
    estimate(_input: DurationOptions): ProviderEstimate {
      return {
        cost: localCost(),
        duration: {
          lowMinutes: 2,
          highMinutes: 20,
          factors: ['a local agent loop over the host’s own web search'],
          sources: ['whatever web search the CLI itself has'],
          awaitsApproval: false,
          cappedByApiLimit: false,
        },
      };
    },
    client(): DeepResearchClient {
      return client;
    },
  };
}

let counter = 0;

/** The first non-empty line of a transcript: what the parser actually said. */
/**
 * The tail of a failed CLI's own output, which is where it says why.
 *
 * The tail rather than the head: a CLI that fails partway through has written
 * progress first and the error last, so the head is the least informative part
 * of it.
 */
/**
 * What a member's searches cost, read back from the log its search server wrote.
 *
 * This exists because the provider prices a CLI run at $0.00 on the basis that it
 * draws on a subscription, and that became a false statement the moment a member
 * was granted a search server: the model is subscription-funded, its searches are
 * metered Google calls. The reservation cannot know the number in advance —
 * searches happen inside the run — so the honest place for it is the finished
 * report, beside the evidence it paid for.
 *
 * Returns undefined when there is no log, the ordinary case for a member with no
 * search grant. A malformed line is skipped rather than failing the read: a
 * truncated final write should cost one record, not the whole accounting.
 */
export function summariseSearchSpend(raw: string): string | undefined {
  const lines = raw.split('\n').map((l) => l.trim()).filter((l) => l.length > 0);
  if (lines.length === 0) return undefined;

  let searches = 0;
  let grounded = 0;
  let usd = 0;
  let priced = 0;
  let tokens = 0;
  for (const line of lines) {
    let rec: unknown;
    try {
      rec = JSON.parse(line);
    } catch {
      continue;
    }
    if (typeof rec !== 'object' || rec === null) continue;
    const r = rec as Record<string, unknown>;
    searches += 1;
    if (r['grounded'] === true) grounded += 1;
    const cost = r['estimatedUsd'];
    if (typeof cost === 'number') {
      usd += cost;
      priced += 1;
    }
    const t = r['totalTokens'];
    if (typeof t === 'number') tokens += t;
  }
  if (searches === 0) return undefined;

  const money =
    priced === searches
      ? `~$${usd.toFixed(4)}`
      : priced > 0
        // Naming the shortfall rather than presenting a partial sum as a total:
        // the unpriced searches were billed too.
        ? `~$${usd.toFixed(4)} across ${String(priced)} of them, the rest unpriced`
        : 'not priced — set GOOGLE_SEARCH_PRICE_* on the search server for a figure';

  return (
    `_Search spend: ${String(searches)} search(es), ${String(grounded)} grounded, ` +
    `${String(tokens)} tokens, ${money}. Billed to the Google key rather than the CLI ` +
    `subscription, and not part of this run's reserved cost band._`
  );
}

export function lastLines(text: string, max = 3): string {  const lines = text
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l.length > 0 && !l.startsWith('_['));
  if (lines.length === 0) return '';
  return lines.slice(-max).join(' / ').slice(0, 300);
}

function firstLine(text: string): string {
  return (text.split('\n').find((l) => l.trim().length > 0)?.trim() ?? '(no output)').slice(0, 300);
}

function read(path: string): string {
  try {
    return readFileSync(path, 'utf8');
  } catch {
    return '';
  }
}

function safeJson(raw: string): unknown {
  try {
    return JSON.parse(raw) as unknown;
  } catch {
    return null;
  }
}

function pidOf(raw: string): number | null {
  const parsed = safeJson(raw);
  const pid = (parsed as { pid?: unknown } | null)?.pid;
  return typeof pid === 'number' && pid > 0 ? pid : null;
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e: unknown) {
    return (e as { code?: string }).code === 'EPERM';
  }
}
