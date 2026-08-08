'use client';

import { useState } from 'react';
import type { PlanId, PurchaseOffer } from '@dossier/contract';
import styles from '../account.module.css';

/**
 * The purchase control, and the two states in which there is nothing to buy.
 *
 * This component cannot render a Subscribe button to an entitled user, because
 * `PurchaseOffer`'s entitled cases carry no plans — the button and the plan list
 * are inside a branch that only the `offer` case reaches. That is the brief's
 * "must never be sold the same entitlement twice", enforced by the type rather
 * than by this file remembering to check a flag.
 */
export function PricingClient({
  offer,
  signedIn,
}: {
  offer: PurchaseOffer;
  signedIn: boolean;
}): React.ReactElement {
  if (offer.kind !== 'offer') {
    return (
      <section className={styles.status} aria-live="polite">
        <div className={styles.statusLine}>
          <span className={`${styles.chip} ${styles.chipOk}`}>
            Subscribed · {offer.entitlement.planId}
          </span>
        </div>
        <p className={styles.footnote}>{offer.note}</p>
        <p className={styles.footnote}>
          {offer.manageAt === 'app-store-settings'
            ? 'Manage it in Settings › Apple Account › Subscriptions on your iPhone or iPad.'
            : 'Manage it in your Dossier account settings.'}
        </p>
      </section>
    );
  }

  return <Offer plans={offer.plans} freeTierNote={offer.freeTierNote} signedIn={signedIn} />;
}

function Offer({
  plans,
  freeTierNote,
  signedIn,
}: {
  plans: Extract<PurchaseOffer, { kind: 'offer' }>['plans'];
  freeTierNote: string;
  signedIn: boolean;
}): React.ReactElement {
  // The mock draws Monthly as the selected card, so it is the default here.
  const [selected, setSelected] = useState<PlanId | undefined>(plans[0]?.planId);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function subscribe(): Promise<void> {
    if (selected === undefined) return;
    setBusy(true);
    setError(null);
    try {
      const response = await fetch('/api/billing/checkout', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-request-source': 'web' },
        body: JSON.stringify({ planId: selected }),
      });
      // Read the body, branch on `res.ok`, and never parse before checking the
      // status: a failing serverless endpoint returns a non-JSON error page, and
      // parsing first throws an opaque error that discards the status (BP §9).
      const text = await response.text();
      if (!response.ok) {
        setError(response.status === 401 ? 'Sign in to subscribe.' : 'Could not start checkout.');
        return;
      }
      const body: unknown = JSON.parse(text);
      const url = readUrl(body);
      if (url === null) {
        setError(readReason(body) ?? 'Could not start checkout.');
        return;
      }
      window.location.assign(url);
    } catch {
      setError('Could not reach the server. Try again.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <ul className={styles.plans}>
        {plans.map((plan) => (
          <li key={plan.planId}>
            <label
              className={
                selected === plan.planId ? `${styles.plan} ${styles.planSelected}` : styles.plan
              }
            >
              <input
                className={styles.planRadio}
                type="radio"
                name="plan"
                value={plan.planId}
                checked={selected === plan.planId}
                onChange={() => setSelected(plan.planId)}
              />
              <span className={styles.planRow}>
                <span className={styles.planName}>{plan.label}</span>
                <span className={styles.planPrice}>{plan.price}</span>
              </span>
              {/* The App Store price, disclosed on the web rather than hidden
                  from web buyers — the mock's own caption says so. */}
              <span className={styles.planNote}>{plan.crossPlatformNote}</span>
            </label>
          </li>
        ))}
      </ul>

      <button
        type="button"
        className={`${styles.btn} ${styles.btnRed} ${styles.btnFull}`}
        onClick={() => void subscribe()}
        disabled={busy || !signedIn || selected === undefined}
      >
        {busy ? 'Opening checkout…' : 'Subscribe'}
      </button>

      <p className={styles.footnote}>{freeTierNote}</p>
      {error !== null && (
        <p className={styles.error} role="alert">
          {error}
        </p>
      )}
    </>
  );
}

function readUrl(body: unknown): string | null {
  if (typeof body !== 'object' || body === null) return null;
  const url = (body as { url?: unknown }).url;
  return typeof url === 'string' ? url : null;
}

function readReason(body: unknown): string | null {
  if (typeof body !== 'object' || body === null) return null;
  const reason = (body as { reason?: unknown }).reason;
  return typeof reason === 'string' ? reason : null;
}
