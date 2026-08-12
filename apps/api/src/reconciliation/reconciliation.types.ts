import type { Cents, ProviderId } from '@dossier/contract';

/**
 * The shapes the reconciliation route speaks.
 *
 * Declared here rather than in `@dossier/contract` deliberately. No client
 * renders any of this: there is no reconciliation screen in the mocks, the
 * caller is an operator's signed script or a person reading a response, and
 * inventing a surface for it would exceed the brief. Putting it in the shared
 * contract would add a wire vocabulary four other packages compile against for
 * the sake of one admin route.
 */

/** Where a reservation is held. The two are reconciled together or not at all. */
export type ReservationSite =
  | { kind: 'usage'; provider: ProviderId; periodStart: number }
  | { kind: 'credit' };

/**
 * What the evidence said about one reservation.
 *
 * Only `stranded` is releasable and only `released` means money moved. Every
 * other value is a reason this reservation was left alone, and each is reported
 * rather than silently skipped — an operator looking at held money needs to see
 * which test it failed, not merely that nothing happened.
 */
export type ReservationVerdict =
  /** Evidence complete: the run never ran and can never land. Releasable. */
  | 'stranded'
  /** Released on this call. */
  | 'released'
  /** The run exists in the durable store — in ANY state. Never touched. */
  | 'run-exists'
  /** No ledger row, so no date and no label. Reported, never released. */
  | 'no-ledger-row'
  /** The row is settled or cancelled: money that moved for a real reason. */
  | 'ledger-not-committed'
  /** The row is newer than the operator's cutoff. */
  | 'after-cutoff'
  /** The money had already gone back before this call reached it. */
  | 'already-released';

/** One reservation, its verdict, and the sentence behind it. */
export type ReservationReport = {
  fleetId: string;
  runId: string;
  site: ReservationSite;
  cents: Cents;
  verdict: ReservationVerdict;
  /** Why, in words. Rendered to whoever is deciding whether to apply. */
  evidence: string;
};

export type ReconcileResult = {
  /** Whether this call was permitted to move money. */
  applied: boolean;
  /** The cutoff the operator supplied, echoed so a response is self-describing. */
  before: number;
  examined: number;
  released: number;
  releasedCents: Cents;
  reservations: ReservationReport[];
};
