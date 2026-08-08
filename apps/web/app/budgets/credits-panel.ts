import type { CreditsView, TopUpOption } from '@dossier/contract';

/**
 * Everything the Credits panel decides, without a component in sight.
 *
 * Kept out of the `.tsx` for the same reason `budget-cards.ts` and
 * `ledger-rows.ts` are: the rule this surface exists to protect — **a
 * non-subscriber is told why, and is never shown a dead control** — is then
 * asserted against a value rather than against a snapshot of markup, and it
 * cannot be satisfied by markup that merely happens to contain some text.
 *
 * Nothing here chooses any wording. Every sentence comes from
 * `@dossier/contract` and is mirrored in `packages/dossier-kit`, so this panel
 * and the Mac's Credits section say the same thing to the same account.
 */

export type CreditsPanelView =
  | {
      access: 'entitled';
      /** `$24.80`, exact — a balance is a fact. */
      balance: string;
      /** `≈ 8–24 fast runs, or 3–8 max runs` — a band, because it is a forecast. */
      runs: string;
      topUps: TopUpOption[];
      spendRule: string;
      termsNote: string;
    }
  | {
      access: 'not-subscribed';
      reason: string;
      plans: { label: string; price: string }[];
      appleNote: string;
      action: string;
    };

/**
 * The wire view, projected for rendering.
 *
 * A near-passthrough on purpose: the decision of *which arm* is the server's,
 * taken once, so three clients cannot disagree about who may buy credits. This
 * function narrows and renames; it never re-decides.
 */
export function toPanel(view: CreditsView): CreditsPanelView {
  switch (view.access) {
    case 'entitled':
      return {
        access: 'entitled',
        balance: view.balanceText,
        runs: view.runsEstimate,
        topUps: [...view.topUps],
        spendRule: view.spendRule,
        termsNote: view.termsNote,
      };
    case 'not-subscribed':
      return {
        access: 'not-subscribed',
        reason: view.reason,
        plans: view.plans.map((plan) => ({ label: plan.label, price: plan.price })),
        appleNote: view.appleNote,
        action: view.action,
      };
    default: {
      const _exhaustive: never = view;
      return _exhaustive;
    }
  }
}

/**
 * Whether this panel would render a control nobody can use.
 *
 * Used by a test, not by the UI — the same role `hasBareRow` plays for the
 * ledger. The acceptance criterion is a claim about every render path, and a
 * claim about every path is only checkable if there is one function that can be
 * asked.
 */
export function hasUnexplainedGate(panel: CreditsPanelView): boolean {
  if (panel.access === 'entitled') return false;
  return panel.reason.trim().length === 0;
}

/**
 * How many filled proof-red buttons this panel would paint.
 *
 * DESIGN.md allows one per viewport and the Spend page spends it here, on the
 * largest top-up. The gated panel paints none: `See plans` is ink, because the
 * accent is not for an upsell.
 */
export function filledAccents(panel: CreditsPanelView): number {
  if (panel.access !== 'entitled') return 0;
  return panel.topUps.filter((option) => option.emphasis === 'primary').length;
}
