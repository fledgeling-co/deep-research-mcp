import { Inject, Injectable } from '@nestjs/common';
import {
  LEDGER_BASIS_NOTE,
  LEDGER_MAX_PAGE_SIZE,
  LEDGER_PAGE_SIZE,
  decodeLedgerCursor,
  encodeLedgerCursor,
  ledgerLongLabel,
  periodWindow,
  type Cents,
  type LedgerCharge,
  type LedgerEngine,
  type LedgerEntry,
  type LedgerPage,
  type LedgerPanel,
  type RunLabel,
} from '@dossier/contract';
import { ACCOUNT_ZONE, type AccountZonePort } from '../budgets/ports';
import { LEDGER_STORE, type LedgerDoc, type LedgerStore } from './ports';

/**
 * The transaction list: record, amend, read.
 *
 * The service holds no formatting rules. What a row says — its meta parts, its
 * amount style, its period summary sentence — comes from `@dossier/contract`
 * and is mirrored in `packages/dossier-kit`, so the Mac rendering locally and
 * the web rendering from this response reach the same strings. What is left
 * here is reading the world, writing atomically, and paging.
 */
@Injectable()
export class LedgerService {
  constructor(
    @Inject(LEDGER_STORE) private readonly store: LedgerStore,
    @Inject(ACCOUNT_ZONE) private readonly zones: AccountZonePort,
  ) {}

  /**
   * Write the row for a charge. Called from the commit, never on its own.
   *
   * `BudgetsService.commit` is the only caller, and that is the point: a
   * `record` reachable independently of the money would allow the two to
   * disagree, and the disagreement people notice is the one where a charge has
   * no row.
   */
  async record(input: {
    fleetId: string;
    runId: string;
    label: RunLabel;
    engine: LedgerEngine;
    panel: LedgerPanel | null;
    charges: LedgerCharge[];
    at: number;
  }): Promise<LedgerDoc> {
    const zone = await this.zones.forFleet(input.fleetId);
    // The account's calendar month, not any one provider's period. A run can
    // span providers; it belongs to one month.
    const window = periodWindow('calendar-month', input.at, zone);
    const amountCents = input.charges.reduce((total, charge) => total + charge.cents, 0);

    return this.store.record({
      fleetId: input.fleetId,
      runId: input.runId,
      title: input.label.title,
      summary: input.label.summary,
      provenance: input.label.provenance,
      amountCents,
      state: 'committed',
      at: input.at,
      periodStart: window.start,
      engine: input.engine,
      panel: input.panel,
      charges: input.charges,
    });
  }

  settle(input: {
    fleetId: string;
    runId: string;
    charges: LedgerCharge[];
  }): Promise<LedgerDoc | null> {
    const amountCents = input.charges.reduce((total, charge) => total + charge.cents, 0);
    return this.store.settle({ ...input, amountCents });
  }

  cancel(input: { fleetId: string; runId: string; summary: string }): Promise<LedgerDoc | null> {
    return this.store.cancel(input);
  }

  setLabel(input: { fleetId: string; runId: string; label: RunLabel }): Promise<LedgerDoc | null> {
    return this.store.setLabel(input);
  }

  /**
   * A page of this period, newest first, plus the whole period's totals.
   *
   * `limit + 1` rows are fetched and the extra is dropped. Asking for exactly
   * `limit` cannot distinguish a full last page from a full page with more
   * behind it, and getting that wrong shows the user a "Load older" button that
   * returns nothing — or worse, hides one that would have returned something.
   */
  async page(input: {
    fleetId: string;
    cursor: string | null;
    limit: number;
    now: number;
  }): Promise<LedgerPage> {
    const zone = await this.zones.forFleet(input.fleetId);
    const window = periodWindow('calendar-month', input.now, zone);
    const limit = Math.min(Math.max(1, input.limit), LEDGER_MAX_PAGE_SIZE);

    // Throws `InvalidLedgerCursorError`, which the controller maps to a 400.
    const after = input.cursor === null ? null : decodeLedgerCursor(input.cursor);

    const rows = await this.store.page({
      fleetId: input.fleetId,
      periodStart: window.start,
      periodEnd: window.end,
      after,
      limit: limit + 1,
    });

    const hasMore = rows.length > limit;
    const page = hasMore ? rows.slice(0, limit) : rows;
    const last = page[page.length - 1];
    const totals = await this.store.summarise({
      fleetId: input.fleetId,
      periodStart: window.start,
      periodEnd: window.end,
    });

    return {
      entries: page.map(toEntry),
      summary: {
        periodLabel: window.label,
        longLabel: ledgerLongLabel(window.start, window.longLabel, zone),
        totalCents: totals.totalCents,
        runCount: totals.runCount,
      },
      nextCursor:
        hasMore && last !== undefined
          ? encodeLedgerCursor({ at: last.at, runId: last.runId })
          : null,
      basisNote: LEDGER_BASIS_NOTE,
      zone,
      now: input.now,
    };
  }
}

/**
 * The stored row, projected to the wire shape.
 *
 * Explicit rather than spread (CP §1): the document carries `fleetId`,
 * `periodStart` and whatever Mongo attaches, and none of that is a reader's
 * business. Adding a field to the collection must not silently publish it.
 */
function toEntry(doc: LedgerDoc): LedgerEntry {
  return {
    runId: doc.runId,
    label: { title: doc.title, summary: doc.summary, provenance: doc.provenance },
    amountCents: doc.amountCents,
    state: doc.state,
    at: doc.at,
    engine: doc.engine,
    panel: doc.panel,
    charges: doc.charges.map((charge) => ({ provider: charge.provider, cents: charge.cents })),
  };
}

/** The default page size, exported so the controller and its tests agree. */
export const DEFAULT_LEDGER_PAGE: number = LEDGER_PAGE_SIZE;

/** Re-exported for the settle path, which speaks cents. */
export type { Cents };
