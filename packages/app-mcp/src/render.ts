/**
 * What the tools actually say.
 *
 * `DOS-app-mcp` draws no pixels, but three of `DESIGN.md`'s nine gated rules
 * have exact textual analogues, and this file is where they are kept (spec §4):
 *
 * 1. **Costs are estimate bands, never quotes.** Every cost printed here goes
 *    through the contract's `formatCostBand`, which writes `~$3–7`. No tool
 *    prints a single number as *the* cost of a run.
 * 2. **No fake progress percentages.** A run's progress is a state and a mono
 *    elapsed counter. There is no percentage in the render and no arithmetic
 *    here that could produce one — a 4–60 minute job cannot honestly compute
 *    one, and DESIGN.md §5 calls inventing one lying to the user.
 * 3. **An unreachable machine is dimmed, never hidden.** `renderFleet` lists
 *    every paired device, and an unreachable one is marked and stated rather
 *    than dropped. "A fleet that silently drops a machine is how a user
 *    concludes the product is broken" (DESIGN.md §7).
 *
 * Rule 2 is scoped to run progress on purpose. A *budget* percentage is
 * honestly computable and the contract already prints one (`percentUsed`,
 * `noticeCopy`'s "budget at 87%"); the rule is about progress a system cannot
 * know, not about arithmetic it can do exactly.
 */

import {
  budgetPositionOf,
  formatCostBand,
  formatDeviceDetail,
  formatElapsed,
  formatFleetSummary,
  formatMoney,
  formatPair,
  formatTier,
  isReachable,
  keyLocationLabel,
  percentUsed,
  progressOf,
  MAX_TRANSIENT_ATTEMPTS,
  type BudgetRow,
  type BudgetsResponse,
  type CostBand,
  type Fleet,
  type Run,
  type RunState,
  type SpendDecision,
  type StartRefusal,
} from '@dossier/contract';
import type { Report } from './reports.js';
import { availabilityOf, artifactsFor } from './reports.js';
import type { DossierClient } from './client.js';
import { dispositionOf } from './runs.js';

/** `~$3–7`. The only way a cost is written anywhere in this server. */
export function renderCostBand(band: CostBand): string {
  return formatCostBand(band);
}

/**
 * `12:04`, as the macOS mock's counter writes it; `1:02:11` past the hour.
 *
 * Elapsed time, not progress. The distinction is the whole of rule 2: elapsed
 * is a fact, and a fraction of an unknown total is a guess with a percent sign
 * on it.
 *
 * The arithmetic is the contract's `formatElapsed`, not a second copy of it —
 * the Live Activity, the run card and this all print the same clock, and two
 * implementations of "pad the seconds" is how one of them starts saying `4:7`.
 */
export function renderElapsed(fromMillis: number, toMillis: number): string {
  return formatElapsed(Math.max(0, toMillis - fromMillis), 'clock');
}

/**
 * What each state means, in the words the mocks put on screen.
 *
 * A `Record<RunState, string>` rather than a lookup with a fallback: the
 * contract owns the eight states, and a ninth must fail to compile here rather
 * than render as `undefined`.
 *
 * `paused`, `retrying` and `stalled` all say what is NOT true of them, because
 * that is what the macOS run-failed frame says and it is the part a person acts
 * on — a paused run costs nothing and resumes itself, and saying so is the
 * difference between waiting and starting a second paid run.
 */
const STATE_WORDS: Record<RunState, string> = {
  running: 'Running',
  retrying: 'Retrying — a temporary failure, backing off. Nothing is re-charged',
  awaitingAnswer: 'Waiting on a clarifying answer — nothing has spent yet',
  paused: 'Paused — it resumes on its own when the connection returns; nothing is re-charged',
  stalled: 'Stalled — no forward progress, and nothing further happens on its own',
  done: 'Done',
  failed: 'Failed',
  cancelled: 'Cancelled',
};

/**
 * One run.
 *
 * `now` is the SERVER's clock where there is one (`RunListResponse.now`). A
 * stdio MCP server runs wherever its agent runs, and elapsed computed against a
 * laptop whose clock is minutes out is a wrong number rendered confidently.
 */
export function renderRun(run: Run, now: number, client: DossierClient): string {
  const disposition = dispositionOf(run.state);
  const lines: string[] = [
    `**${run.title}**`,
    '',
    `- Run: \`${run.id}\``,
    `- State: ${STATE_WORDS[run.state]}`,
    `- Target: ${run.targetName} (\`${run.targetId}\`)`,
    `- Tier: ${formatTier(run.tier)}`,
  ];

  if (run.summary !== null) lines.push(`- ${run.summary}`);

  const end = run.finishedAt ?? now;
  lines.push(`- ${disposition === 'settled' ? 'Ran for' : 'Elapsed'}: ${renderElapsed(run.startedAt, end)}`);

  // A band. The UI "must not quietly harden it into a number" (DESIGN.md §7)
  // and neither may a tool result an agent will quote back to a human.
  lines.push(`- Estimate: ${renderCostBand(run.estimate)} (a band, not a quote)`);

  if (run.members.length > 0) {
    // Counts of things, not a fraction of an unknown total. `progressOf` is the
    // contract's, and the type it returns has no percentage field precisely so
    // that no surface can invent one (DESIGN.md §5, lifecycle.ts `RunProgress`).
    const progress = progressOf({ members: run.members, startedAt: run.startedAt, now: end });
    lines.push(
      `- Panel: ${progress.running} running · ${progress.done} done · ${progress.retrying} retrying`,
    );
    for (const member of run.members) {
      // The wording is `apps/web`'s run card verbatim — `<detail> · attempt N of
      // 30` — so a person reading a tool result and a person reading the web app
      // see one sentence about one event. The ceiling comes from the contract
      // rather than the literal `30` that card hard-codes.
      const attempt =
        member.attempt > 0 ? ` · attempt ${member.attempt} of ${MAX_TRANSIENT_ATTEMPTS}` : '';
      lines.push(`  - \`${member.label}\` ${member.state} — ${member.detail}${attempt}`);
    }
  }

  if (run.reason !== null) lines.push(`- ${run.reason}`);

  if (run.reportSlug !== null) {
    lines.push('', `Report \`${run.reportSlug}\` is published for this run.`);
    for (const artifact of artifactsFor(client, run.reportSlug)) {
      lines.push(
        `- \`${artifact.kind}\` — ${artifact.filename} — ${artifact.downloadUrl}` +
          (artifact.readableAsText ? ` (read it with \`read_report_file\`)` : ''),
      );
    }
  } else if (run.state === 'done') {
    lines.push('', 'No report has been published against this run yet.');
  }

  switch (disposition) {
    case 'live':
      lines.push(
        '',
        'Progress is a state and an elapsed time. A 4–60 minute research run cannot honestly ' +
          'compute a percentage, so none is reported.',
      );
      break;
    case 'waitingOnYou':
      lines.push(
        '',
        'This run will not move on its own. Nothing further is spending while it waits.',
      );
      break;
    case 'settled':
      break;
    default: {
      const exhaustive: never = disposition;
      return exhaustive;
    }
  }
  return lines.join('\n');
}

/**
 * A refused start.
 *
 * The per-provider detail arrives already composed, from the shared rules
 * (`fundingRefusalMessage` for a budget, the alternatives list for a dispatch),
 * which is why this does not rebuild it. `apps/api`'s own comment says why:
 * *"reconstructing it here would give the web and the Mac two different wordings
 * for one event"* — and a third wording in a tool result an agent quotes to a
 * human would be the worst of the three.
 *
 * Every offending provider is still present (AC3): the server joins all of them
 * into `detail` rather than reporting only the first.
 */
export function renderCreateRefusal(refusal: StartRefusal): string {
  const wayOut: Record<StartRefusal['kind'], string> = {
    budget:
      "Ways out: raise that key's limit with the app, run a `fast` tier instead of `max`, or wait for the period to reset.",
    dispatch: 'Ways out: pick another target from `list_devices`, or wake the machine you asked for.',
    runner: 'Ways out: sign in to that runner on the machine, install it, or pick a machine that has one.',
    'no-keys':
      'Ways out: add a provider key on the machine that would run it, or run in the cloud if you are subscribed.',
    'key-unreachable':
      'Ways out: run this on the Mac that holds the key, or deposit the key into the cloud vault so the executor can reach it. Credits do not cover this on purpose — you have a key, and it should be the thing that pays.',
    'cloud-unavailable':
      'Ways out: run on one of your own Macs, or subscribe for cloud execution.',
  };

  return [
    `**Refused — ${refusal.message}**`,
    '',
    'Nothing has started and nothing has been charged.',
    ...(refusal.detail.length > 0 ? ['', refusal.detail] : []),
    '',
    wayOut[refusal.kind],
  ].join('\n');
}

/**
 * Every paired device, in one list, unreachable ones included and marked.
 *
 * `formatDeviceDetail` is the contract's, at `full` density, so this server says
 * the same sentence about a machine that the web `/devices` page does.
 */
export function renderFleet(fleet: Fleet): string {
  const lines: string[] = [`**Fleet** — ${formatFleetSummary(fleet)}`, ''];

  for (const device of fleet.devices) {
    const reachable = isReachable(device.lastSeenAt, fleet.now);
    const mark = reachable ? (device.runningCount > 0 ? '●' : '○') : '·';
    lines.push(
      `- ${mark} **${device.name}**${device.isSelf ? ' — this machine' : ''} (\`${device.id}\`, ${device.kind})` +
        `${reachable ? '' : ' — unreachable, still paired'}`,
      `  ${formatDeviceDetail(device, fleet.now, 'full')}`,
    );
  }

  lines.push(
    '',
    fleet.cloud.available
      ? `- ☁ **Cloud** (\`cloud\`) — always on — ${renderCostBand(fleet.cloud.costBand)} for a run`
      : `- ☁ **Cloud** (\`cloud\`) — not available: ${fleet.cloud.unavailableReason ?? 'no subscription'}`,
  );
  return lines.join('\n');
}

function renderBudgetRow(row: BudgetRow): string {
  // `keyLocationLabel` rather than a ternary. The ternary here read "in the
  // cloud" for anything that was not `held-locally`, which `DOS-cloud-sync`'s
  // `synced` would have inherited — telling an agent a sealed key was available
  // to cloud execution when the server cannot open it. The contract's own
  // exhaustive switch is the single place that mapping lives now.
  const keyState =
    row.keyState === 'absent'
      ? keyLocationLabel('absent')
      : `key ${row.maskedKey ?? 'set'} (${keyLocationLabel(row.keyState)})`;

  if (row.budget === null) {
    return (
      `- **${row.providerLabel}** — ${keyState} — no budget set, so nothing is refused. ` +
      `${formatMoney(row.settledCents + row.committedCents)} spent this period (${row.periodLabel}).`
    );
  }

  const position = budgetPositionOf({
    limitCents: row.budget.limitCents,
    settledCents: row.settledCents,
    committedCents: row.committedCents,
    warnThreshold: row.budget.warnThreshold,
  });

  // The breach is carried by its label, not by a red bar — there is no bar
  // here, and the reason the rule exists (a second red moment) is the same
  // reason a tool result should not shout it in a different way (DESIGN.md §7).
  const tone =
    position.tone === 'breached'
      ? `**at its ceiling — runs using this key are refused until ${row.periodResetLabel}**`
      : position.tone === 'warning'
        ? `close to its ceiling`
        : 'within budget';

  return (
    `- **${row.providerLabel}** — ${keyState} — ` +
    `${formatPair(position.spentCents, position.limitCents)} (${percentUsed(position)}% of the ` +
    `${row.periodLabel} budget), ${formatMoney(position.remainingCents)} left — ${tone}.`
  );
}

export function renderBudgets(budgets: BudgetsResponse): string {
  const lines = ['**Budgets** — one per provider key, each independent.', ''];
  for (const row of budgets.rows) lines.push(renderBudgetRow(row));
  lines.push(
    '',
    'A budget is checked before spend, never after. Money already committed to a run that then ' +
      'failed is not refunded — the provider accepted the job.',
  );
  return lines.join('\n');
}

export function renderSpendDecision(decision: SpendDecision, estimate: CostBand): string {
  if (decision.ok) {
    return [
      `**This run would fit.** Estimated ${renderCostBand(estimate)}.`,
      '',
      'Nothing is reserved by asking — this is advisory. The reservation happens when the run is ' +
        'created, and it is charged at the HIGH end of the band.',
    ].join('\n');
  }
  return [
    `**It would not fit — ${decision.message}.**`,
    '',
    'Nothing has been charged; this call reserves nothing either way.',
    '',
    ...decision.refusals.map(
      (one) => `- **${one.providerLabel}** — ${one.message} Resets ${one.periodResetLabel}.`,
    ),
  ].join('\n');
}

export function renderReport(report: Report, client: DossierClient, now: Date): string {
  const availability = availabilityOf(report, now);
  const lines: string[] = [
    `**${report.title}**`,
    '',
    report.summary,
    '',
    `- Report: \`${report.slug}\``,
    `- Read it at: ${report.url}`,
    `- Published: ${report.publishedAt.toISOString()}`,
    `- Sources: ${report.sourceCount} across ${report.domainCount} independent domains`,
  ];

  if (report.panel.length > 0) lines.push(`- Backends: ${report.panel.join(', ')}`);
  if (report.citationsCheckedAt) {
    lines.push(
      `- Citations dereferenced ${report.citationsCheckedAt.toISOString()} — "live" means the URL ` +
        'resolves, not that the source supports the claim.',
    );
  }

  if (!availability.readable) {
    lines.push('', `**Not currently readable (${availability.state}).** ${availability.reason ?? ''}`);
    return lines.join('\n');
  }

  lines.push('', 'Files, each available on its own:');
  for (const artifact of artifactsFor(client, report.slug)) {
    lines.push(
      `- \`${artifact.kind}\` — ${artifact.filename} (${artifact.contentType}) — ${artifact.downloadUrl}` +
        (artifact.readableAsText
          ? ` — \`read_report_file { reportId: "${report.slug}", file: "${artifact.kind}" }\``
          : ` — ${artifact.note ?? ''}`),
    );
  }
  return lines.join('\n');
}

export function renderReportList(reports: Report[], now: Date): string {
  if (reports.length === 0) {
    return 'This device has published no reports yet.';
  }
  const lines = [`**${reports.length} report${reports.length === 1 ? '' : 's'}**`, ''];
  for (const report of reports) {
    const availability = availabilityOf(report, now);
    lines.push(
      `- \`${report.slug}\` — **${report.title}**` + (availability.readable ? '' : ` — ${availability.state}`),
      `  ${report.summary}`,
      `  ${report.url}`,
    );
  }
  return lines.join('\n');
}
