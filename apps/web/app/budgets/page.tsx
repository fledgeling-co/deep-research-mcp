import type { Metadata } from 'next';
import { VAULT_VS_SYNC } from '@dossier/contract';
import { BudgetApiError, budgetsApi } from '@/lib/budgets';
import { CreditsApiError, creditsApi } from '@/lib/credits';
import { readCredential } from '@/lib/fleet';
import { LedgerApiError, ledgerApi } from '@/lib/ledger';
import { VaultApiError, vaultApi } from '@/lib/vault';
import { AppNav } from '../devices/app-nav';
import { BudgetsClient } from './budgets-client';
import { CreditsPanel } from './credits-section';
import { LedgerSection } from './ledger-section';
import styles from './budgets.module.css';

export const metadata: Metadata = { title: 'Spend · Dossier' };

/**
 * A budget position is live state. A cached render would show someone $18 of
 * headroom that a run consumed a minute ago — and that number is the one they
 * are about to make a spending decision against.
 */
export const dynamic = 'force-dynamic';

/**
 * `/budgets` — Keys & budgets on the web.
 *
 * Every provider carries its own budget with its own limit and period, which is
 * why this is a board of independent cards rather than one meter with a
 * breakdown. One global cap cannot express "$60 on Gemini and $20 on
 * Perplexity", and the screen should not imply that it can.
 */
export default async function BudgetsPage({
  searchParams,
}: {
  // Async in Next 15+, and awaited below rather than read directly.
  searchParams: Promise<{ cursor?: string; topup?: string }>;
}): Promise<React.ReactElement> {
  const credential = await readCredential();
  if (credential === null) return <NotPaired />;

  const { cursor, topup } = await searchParams;

  let response;
  try {
    response = await budgetsApi.list(credential);
  } catch (error) {
    if (error instanceof BudgetApiError && error.status === 401) return <NotPaired />;
    throw error;
  }

  /**
   * The ledger is fetched independently and its failure is not fatal.
   *
   * A budget board that will not render because the transaction list timed out
   * is a worse screen than a transaction list that is missing: the board is the
   * thing a person is about to make a spending decision against. So a ledger
   * failure yields null and the section is simply absent, rather than taking
   * the page down with it.
   */
  /**
   * The credits panel is fetched independently and its failure is not fatal,
   * for the same reason the ledger's is not: the budget board is the thing a
   * person is about to make a spending decision against, and a board that will
   * not render because a balance timed out is a worse screen than one without
   * the balance.
   */
  let credits = null;
  try {
    credits = await creditsApi.view(credential);
  } catch (error: unknown) {
    console.warn('credits unavailable for this render', {
      status: error instanceof CreditsApiError ? error.status : 'unknown',
    });
  }

  /**
   * The vault status is fetched independently and its failure is not fatal, for
   * the reason the ledger's is not — and with one extra consequence stated in
   * `toKeyStorageCard`: a null here means "could not read", never "this
   * deployment cannot hold keys". Those are different facts and only one of
   * them is about the deployment.
   */
  let vault = null;
  try {
    vault = await vaultApi.status(credential);
  } catch (error: unknown) {
    console.warn('vault status unavailable for this render', {
      status: error instanceof VaultApiError ? error.status : 'unknown',
    });
  }

  let ledger = null;
  try {
    ledger = await ledgerApi.page(credential, { cursor: cursor ?? null });
  } catch (error: unknown) {
    // Not swallowed silently (CP §1): the breadcrumb is what makes a
    // permanently absent ledger visible to whoever is on call.
    console.warn('ledger unavailable for this render', {
      status: error instanceof LedgerApiError ? error.status : 'unknown',
    });
  }

  return (
    <div className={styles.page}>
      <div className={styles.shell}>
        <AppNav current="spend" />
        <header className={styles.head}>
          <h1 className={styles.title}>Keys &amp; budgets</h1>
          <p className={styles.subtitle}>
            Every key carries its own budget. Four keys is four independent budgets, each with its
            own spend, limit and period. A run that would exceed one is refused before anything is
            charged.
          </p>
        </header>

        {/* Above the per-key board: credits answer "can I run at all", which
            is prior to "how much is left on the Gemini key". */}
        {credits !== null && <CreditsPanel view={credits.view} />}

        {/* The refusal a top-up came back with, stated where the button was.
            `topup` is untrusted text from a query string and is rendered as
            text content, never as markup. */}
        {topup !== undefined && topup !== '' && (
          <p className={styles.disclosure} role="status">
            {topup.slice(0, 300)}
          </p>
        )}

        <BudgetsClient
          initial={response}
          vault={vault}
          // The account's zone, from the ledger page that already carries it.
          // A second source for it would be a second answer for one account.
          zone={ledger?.zone ?? 'UTC'}
        />

        {/* Balances above, transactions below — the composition the iOS Spend
            tab uses and the one the web mock's Spend screen was drawn to. */}
        {ledger !== null && <LedgerSection page={ledger} />}

        {/* The disclosure sits with the budgets, where the keys are — not in a
            settings page nobody opens. Verbatim placement from the web mock. */}
        {/* The relationship between the two copies, in the product rather than
            in a comment — the brief's last open question, answered here. */}
        <p className={styles.disclosure}>{VAULT_VS_SYNC}</p>
      </div>
    </div>
  );
}

function NotPaired(): React.ReactElement {
  return (
    <div className={styles.page}>
      <div className={styles.shell}>
        <AppNav current="spend" />
        <div className={styles.empty}>
          <h1 className={styles.emptyLabel}>No budgets yet</h1>
          <p className={styles.emptyCopy}>
            Pair a Mac and its keys and budgets appear here. Pairing your own machines is free and
            needs no account — a subscription only buys runs on our machines instead of yours.
          </p>
          <a className={styles.btn} href="/devices/pair">
            Pair a device
          </a>
        </div>
      </div>
    </div>
  );
}
