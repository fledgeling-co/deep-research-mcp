import { randomUUID } from 'node:crypto';
import { Inject, Injectable, Logger } from '@nestjs/common';
import type { AdminAuditEntry, Cents } from '@dossier/contract';
import { AUDIT_LOG_STORE, type AuditLogStore } from '../admin/ports';
import { USAGE_STORE, type UsageStore } from '../budgets/ports';
import { CREDIT_STORE, type CreditStore } from '../credits/ports';
import { LedgerService } from '../ledger/ledger.service';
import { RUN_STORE, type RunStore } from '../runs/ports';
import type {
  ReconcileResult,
  ReservationReport,
  ReservationSite,
  ReservationVerdict,
} from './reconciliation.types';

/** The ceiling on one call, whatever a caller asks for. */
export const MAX_RESERVATIONS_EXAMINED = 500;
const DEFAULT_RESERVATIONS_EXAMINED = 100;

/**
 * Releasing money held against runs that never ran.
 *
 * `DOS-run-persistence` removed the cause — a cloud run's progress now survives
 * an API restart — and deliberately left what earlier restarts had already
 * stranded. This is that cleanup, and **the safety argument is the feature.**
 *
 * ## Why a reservation can be stranded at all
 *
 * The money was durable before the runs were. `budget.mongo.stores` shipped
 * with `DOS-keys-budgets` and `credit.mongo.store` with `DOS-credits`;
 * `run.mongo.stores` arrived only with `DOS-run-persistence`. So in any
 * deployment with a `MONGODB_URI`, a restart destroyed the run record and left
 * the hold behind. "A reservation whose run record is absent" is the exact
 * fingerprint of that event rather than a heuristic for it.
 *
 * ## What licenses moving somebody's money
 *
 * Releasing a reservation for a run that is merely QUIET is worse than leaving
 * it held — that gives back money against a run that may still land. So the
 * evidence has to establish that the run never ran *and can never land*, and
 * all of it must hold:
 *
 * 1. **No record in the durable `RunStore`.** `RunsService.start` mints the id
 *    server-side and durably upserts the record BEFORE returning it, so a
 *    caller cannot learn a run id until its record is stored. A reservation
 *    naming `R` therefore implies `R` was stored; no record now means the
 *    record was lost, and only the pre-persistence restart lost records.
 * 2. **Nothing can bring it back.** `RunStore` has no delete, no route mints a
 *    run from a caller-supplied id, and the admin fleet-detach does not touch
 *    runs. Those three are asserted by tests, not assumed here — they are what
 *    the release is licensed on, and a later feature could revoke any of them.
 * 3. **A `committed` ledger row older than an operator-supplied cutoff.** The
 *    reservation cannot date itself (`openRuns[]` is `{runId, cents}` with no
 *    timestamp), so the ledger row is the only age oracle.
 *
 * A run whose record EXISTS is untouched whatever its state, which is what
 * makes a live run safe by construction rather than by care.
 */
@Injectable()
export class ReconciliationService {
  private readonly logger = new Logger(ReconciliationService.name);

  constructor(
    @Inject(RUN_STORE) private readonly runs: RunStore,
    @Inject(USAGE_STORE) private readonly usage: UsageStore,
    @Inject(CREDIT_STORE) private readonly credits: CreditStore,
    @Inject(AUDIT_LOG_STORE) private readonly audit: AuditLogStore,
    // A service rather than the store: which states may be amended and what a
    // released row says are the ledger's own rules, and reaching past it would
    // put a second copy of them here.
    private readonly ledger: LedgerService,
  ) {}

  /**
   * Examine what is held, and release only what the evidence permits.
   *
   * `apply` defaults to false at the boundary, so the default call reports and
   * changes nothing. `before` has no default at all: a cutoff this service
   * invented would drift forward with the clock and eventually sweep runs that
   * postdate durability, which is where a missing record stops being damage
   * from the past and starts being a new bug worth investigating.
   */
  async reconcile(input: {
    actor: string;
    before: number;
    apply: boolean;
    limit: number;
    now: number;
  }): Promise<ReconcileResult> {
    const limit = Math.min(Math.max(1, input.limit), MAX_RESERVATIONS_EXAMINED);
    const candidates = await this.holdings(limit);

    const reports: ReservationReport[] = [];
    // One verdict per RUN, not per site. A run holding money in two places is
    // one judgement about one run, and deciding twice is how the two halves
    // come to disagree and only one gets released.
    const verdicts = new Map<string, { verdict: ReservationVerdict; evidence: string }>();

    for (const candidate of candidates) {
      const runKey = `${candidate.fleetId}::${candidate.runId}`;
      let decided = verdicts.get(runKey);
      if (decided === undefined) {
        decided = await this.judge(candidate.fleetId, candidate.runId, input.before);
        verdicts.set(runKey, decided);
      }
      reports.push({ ...candidate, verdict: decided.verdict, evidence: decided.evidence });
    }

    if (!input.apply) {
      return {
        applied: false,
        before: input.before,
        examined: reports.length,
        released: 0,
        releasedCents: 0 as Cents,
        reservations: reports,
      };
    }

    return this.applyReleases(reports, input);
  }

  /**
   * Move the money, then amend the row.
   *
   * That order is `BudgetsService.settle`'s and it is kept for the same reason:
   * the row records what happened to the money, so it must not claim a release
   * that did not land. The store's conditional update is the idempotency
   * authority — a second sweep gets `null` back and credits nothing — so
   * running this twice cannot pay twice, and that is a property of the database
   * rather than of a check here.
   */
  private async applyReleases(
    reports: ReservationReport[],
    input: { actor: string; before: number; now: number },
  ): Promise<ReconcileResult> {
    let released = 0;
    let releasedCents = 0;
    const movedByFleet = new Map<string, { count: number; cents: number }>();
    // The ledger carries one row per run, so a run held in two places is
    // amended once even though two reservations were released.
    const amended = new Set<string>();

    for (const report of reports) {
      if (report.verdict !== 'stranded') continue;

      const freed = await this.release(report);
      if (!freed) {
        report.verdict = 'already-released';
        report.evidence = 'The reservation was no longer held when the release ran.';
        continue;
      }

      report.verdict = 'released';
      released += 1;
      releasedCents += report.cents;
      const moved = movedByFleet.get(report.fleetId) ?? { count: 0, cents: 0 };
      movedByFleet.set(report.fleetId, {
        count: moved.count + 1,
        cents: moved.cents + report.cents,
      });

      const runKey = `${report.fleetId}::${report.runId}`;
      if (amended.has(runKey)) continue;
      amended.add(runKey);
      const row = await this.ledger.release({
        fleetId: report.fleetId,
        runId: report.runId,
        summary: RELEASED_SUMMARY,
      });
      if (row === null) {
        // The money moved and the row did not. Loud rather than silent (CP §5):
        // this is the one inconsistency this feature can create, and an
        // operator who can see it can fix it.
        this.logger.warn(
          `released the reservation for run ${report.runId} but its ledger row was not ` +
            `committed and was left unchanged — the row and the budget position now disagree`,
        );
      }
    }

    for (const [fleetId, moved] of movedByFleet) {
      this.recordAudit({
        fleetId,
        actor: input.actor,
        at: input.now,
        reason:
          `Released ${moved.count} stranded reservation(s) worth ${moved.cents} cents ` +
          `held against runs with no record, committed before ${input.before}.`,
      });
    }

    return {
      applied: true,
      before: input.before,
      examined: reports.length,
      released,
      releasedCents: releasedCents as Cents,
      reservations: reports,
    };
  }

  /** Release at the site the reservation is actually held. */
  private async release(report: ReservationReport): Promise<boolean> {
    if (report.site.kind === 'credit') {
      const doc = await this.credits.release({
        fleetId: report.fleetId,
        runId: report.runId,
      });
      return doc !== null;
    }
    const doc = await this.usage.release({
      fleetId: report.fleetId,
      provider: report.site.provider,
      periodStart: report.site.periodStart,
      runId: report.runId,
    });
    return doc !== null;
  }

  /**
   * The evidence, in order. The first test a reservation fails is its verdict.
   *
   * The run lookup is first because it is the one that protects a live run, and
   * it protects one whatever state the run is in — a finished run holding an
   * unsettled reservation is a real question, but it is governed by "never
   * refunds a committed estimate on failure" and is somebody else's judgement.
   */
  private async judge(
    fleetId: string,
    runId: string,
    before: number,
  ): Promise<{ verdict: ReservationVerdict; evidence: string }> {
    const run = await this.runs.find(fleetId, runId);
    if (run !== null) {
      return {
        verdict: 'run-exists',
        evidence: `The run exists and is ${run.state}. A reservation for a run that exists is never released here.`,
      };
    }

    const row = await this.ledger.find(fleetId, runId);
    if (row === null || row.kind !== 'run') {
      return {
        verdict: 'no-ledger-row',
        evidence:
          'No ledger row names this run, so the reservation carries no date and no label. ' +
          'Money held with nothing saying what it bought is a second defect, and releasing it ' +
          'would delete the evidence of it.',
      };
    }

    if (row.state !== 'committed') {
      return {
        verdict: 'ledger-not-committed',
        evidence: `The ledger row is ${row.state}, which records money that moved for a real reason. A reconciliation does not rewrite it.`,
      };
    }

    if (row.at >= before) {
      return {
        verdict: 'after-cutoff',
        evidence: `The charge is dated ${row.at}, at or after the cutoff ${before}. A missing run record after durability landed is an anomaly to investigate, not money to release.`,
      };
    }

    return {
      verdict: 'stranded',
      evidence: `No run record exists, and the charge was committed at ${row.at}, before the cutoff ${before}. The run never ran and cannot land.`,
    };
  }

  /** Every reservation currently held, from both places money can be held. */
  private async holdings(
    limit: number,
  ): Promise<{ fleetId: string; runId: string; site: ReservationSite; cents: Cents }[]> {
    const [usageRows, creditRows] = await Promise.all([
      this.usage.listWithOpenRuns(limit),
      this.credits.listWithOpenRuns(limit),
    ]);

    const out: { fleetId: string; runId: string; site: ReservationSite; cents: Cents }[] = [];
    for (const row of usageRows) {
      for (const open of row.openRuns) {
        out.push({
          fleetId: row.fleetId,
          runId: open.runId,
          site: { kind: 'usage', provider: row.provider, periodStart: row.periodStart },
          cents: open.cents as Cents,
        });
      }
    }
    for (const row of creditRows) {
      for (const open of row.openRuns) {
        out.push({
          fleetId: row.fleetId,
          runId: open.runId,
          site: { kind: 'credit' },
          cents: open.cents as Cents,
        });
      }
    }
    return out;
  }

  /**
   * Fire the audit write and do not wait on it.
   *
   * CP §6.8: an audit failure must not propagate. The money has already moved
   * by the time this runs, so throwing here would report a failure for an
   * operation that succeeded and invite the operator to run it again.
   */
  private recordAudit(input: {
    fleetId: string;
    actor: string;
    at: number;
    reason: string;
  }): void {
    const entry: AdminAuditEntry = {
      // `randomUUID`, never `Math.random` — this is an audit identifier on a
      // money path (CP §4 A02).
      id: randomUUID(),
      at: input.at,
      actor: input.actor,
      action: 'reservations.reconcile',
      subjectKind: 'fleet',
      subjectId: input.fleetId,
      reason: input.reason,
      // A release is not a hold, so there is no suspension snapshot to record.
      before: null,
      after: null,
    };
    void this.audit.record(entry).catch((error: unknown) => {
      this.logger.error(
        `Audit write failed for reservations.reconcile on fleet ${input.fleetId}: ${
          error instanceof Error ? error.message : 'unknown error'
        }`,
      );
    });
  }
}

/**
 * What a released row says.
 *
 * The title and provenance survive the release, so the row still names what the
 * run was for; this replaces only the summary, and it states the reversal
 * rather than leaving a zeroed amount unexplained.
 */
export const RELEASED_SUMMARY =
  'Released — this run never started, and the estimate held for it has been returned.';

export { DEFAULT_RESERVATIONS_EXAMINED };
