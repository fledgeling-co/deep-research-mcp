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
  formatFleetSummary,
  formatMoney,
  formatPair,
  isReachable,
  keyLocationLabel,
  percentUsed,
  type BudgetRow,
  type BudgetsResponse,
  type CostBand,
  type Fleet,
  type SpendDecision,
} from '@dossier/contract';
import type { Report } from './reports.js';
import { availabilityOf, artifactsFor } from './reports.js';
import type { DossierClient } from './client.js';
import type { CreateRefusal, Run } from './runs.js';
import { isTerminal } from './runs.js';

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
 */
export function renderElapsed(fromMillis: number, toMillis: number): string {
  const seconds = Math.max(0, Math.floor((toMillis - fromMillis) / 1000));
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  const rest = seconds % 60;
  const pad = (n: number): string => String(n).padStart(2, '0');
  return hours > 0 ? `${hours}:${pad(minutes)}:${pad(rest)}` : `${minutes}:${pad(rest)}`;
}

const STATE_WORDS: Record<Run['state'], string> = {
  queued: 'Queued — accepted, waiting for a runner to pick it up',
  running: 'Running',
  stalled: 'Stalled — no forward progress',
  paused: 'Paused — it resumes on its own; nothing is lost and nothing is re-charged',
  completed: 'Completed',
  failed: 'Failed',
  cancelled: 'Cancelled',
};

export function renderRun(run: Run, now: number, client: DossierClient): string {
  const lines: string[] = [];
  const name = run.title ?? run.question ?? run.runId;
  lines.push(`**${name}**`, '', `- Run: \`${run.runId}\``, `- State: ${STATE_WORDS[run.state]}`);

  if (run.targetName) lines.push(`- Target: ${run.targetName}`);

  if (typeof run.startedAt === 'number') {
    const end = typeof run.finishedAt === 'number' ? run.finishedAt : now;
    const word = isTerminal(run.state) ? 'Ran for' : 'Elapsed';
    lines.push(`- ${word}: ${renderElapsed(run.startedAt, end)}`);
  }

  // A band. The UI "must not quietly harden it into a number" (DESIGN.md §7)
  // and neither may a tool result an agent will quote back to a human.
  if (run.estimate) lines.push(`- Estimate: ${renderCostBand(run.estimate)} (a band, not a quote)`);

  if (run.detail) lines.push(`- ${run.detail}`);

  if (run.reportSlug) {
    lines.push('', `Report \`${run.reportSlug}\` is published for this run.`);
    for (const artifact of artifactsFor(client, run.reportSlug)) {
      lines.push(
        `- \`${artifact.kind}\` — ${artifact.filename} — ${artifact.downloadUrl}` +
          (artifact.readableAsText ? ` (read it with \`read_report_file\`)` : ''),
      );
    }
  } else if (run.state === 'completed') {
    lines.push('', 'No report has been published against this run yet.');
  }

  if (!isTerminal(run.state)) {
    lines.push(
      '',
      'Progress is a state and an elapsed time. A 4–60 minute research run cannot honestly ' +
        'compute a percentage, so none is reported.',
    );
  }
  return lines.join('\n');
}

export function renderCreateRefusal(refusal: CreateRefusal): string {
  const lines: string[] = [
    `**Refused — ${refusal.message}**`,
    '',
    'Nothing has started and nothing has been charged.',
  ];

  if (refusal.refusals && refusal.refusals.length > 0) {
    lines.push('', 'Budgets in the way:');
    // Every offending provider, never only the first: a user who raises one
    // limit and is refused again by another reads it as the product being
    // broken rather than as a second budget doing its job (contract
    // `decideSpend`).
    for (const one of refusal.refusals) {
      lines.push(
        `- **${one.providerLabel}** — ${one.message} Resets ${one.periodResetLabel}.`,
      );
    }
    lines.push(
      '',
      'Ways out: raise that key\'s limit, run without that provider, or wait for the period to reset.',
    );
  }

  if (refusal.alternatives && refusal.alternatives.length > 0) {
    lines.push('', 'Targets you could use instead:');
    for (const alt of refusal.alternatives) {
      // Unavailable alternatives stay listed with the reason stated — the
      // reason is the actionable part (DESIGN.md §7).
      lines.push(`- ${alt.name} — ${alt.detail}${alt.available ? '' : ' — **not available**'}`);
    }
  }
  return lines.join('\n');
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
