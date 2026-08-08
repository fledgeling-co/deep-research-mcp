import type { Metadata } from 'next';
import Link from 'next/link';
import { getSession } from '@/lib/auth-server';
import { entitlementFor, viewOf } from '@/lib/entitlement';
import { PricingClient } from './pricing-client';
import styles from '../account.module.css';

export const metadata: Metadata = {
  title: 'Pricing · Dossier',
  description: 'Cloud runs, priced to cover sandbox cost. Your own Macs stay free.',
};

/**
 * Entitlement is live state: someone who just subscribed on their phone must
 * not be shown a Subscribe button because a cached render says they have none.
 */
export const dynamic = 'force-dynamic';

/**
 * `/pricing` — the web till.
 *
 * Three states, and the second one is the whole point of the feature.
 *
 * - **Signed out or unentitled** — the three plans, at web prices, with the App
 *   Store price disclosed. The mock's card, frame for frame.
 * - **Entitled here** — status and a link to manage it. No plans, and no red
 *   fill: there is nothing to buy, and a status is not a call to action.
 * - **Entitled through the App Store** — status, and a sentence saying where it
 *   is managed. Stripe cannot cancel an Apple subscription, and selling here
 *   would be the second sale the brief forbids.
 *
 * The page never decides which of those it is in. `purchaseOffer` does, and the
 * case that carries the plans is one an entitled caller cannot reach.
 */
export default async function PricingPage(): Promise<React.ReactElement> {
  const session = await getSession();
  // A signed-out visitor sees the same offer a lapsed one does — prices are the
  // reason to visit this page, and hiding them behind a sign-in would be a
  // strange thing to do on the page whose job is to be read before signing up.
  // The clock is passed as 0 for a signed-out visitor rather than read during
  // render (React purity, and the lint enforces it): with no records there is
  // nothing whose expiry could depend on it, so any instant yields the same
  // offer. A signed-in read takes the real clock inside `entitlementFor`.
  const view = session === null ? viewOf([], 0) : await entitlementFor(session.userId);

  return (
    <main className={styles.page}>
      <div className={styles.panel}>
        <h1 className={styles.label}>Cloud runs</h1>
        <PricingClient offer={view.offer} signedIn={session !== null} />
        {session === null && (
          <p className={styles.footnote}>
            <Link className={styles.inlineLink} href="/login">
              Sign in
            </Link> to subscribe. An account is an upgrade, not a
            precondition — running on your own Mac needs neither.
          </p>
        )}
      </div>
    </main>
  );
}
