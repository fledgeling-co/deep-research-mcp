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
        {offer.manageAt === 'app-store-settings' ? (
          // No button, and that is the decision rather than an omission: the web
          // cannot deep-link into an App Store subscription, and a control that
          // cannot do what it says is worse than a sentence saying where to go.
          <p className={styles.footnote}>
            Manage it in Settings › Apple Account › Subscriptions on your iPhone or iPad.
          </p>
        ) : (
          <ManageSubscription />
        )}
      </section>
    );
  }

  return <Offer plans={offer.plans} freeTierNote={offer.freeTierNote} signedIn={signedIn} />;
}

/**
 * The Stripe billing portal, one press away.
 *
 * `btnGhost`, never `btnRed`. DESIGN.md §2 allows one proof-red FILL per
 * viewport and the pricing surface spends it on Subscribe; managing something
 * already bought is not an upsell, which is the same argument the mock's credits
 * gate makes for drawing `See plans` in ink.
 */
function ManageSubscription(): React.ReactElement {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function open(): Promise<void> {
    setBusy(true);
    setError(null);
    try {
      const outcome = await postForUrl('/api/billing/portal', {
        unauthorized: 'Sign in to manage your subscription.',
        failed: 'Could not open the billing portal.',
      });
      if (outcome.url !== null) {
        window.location.assign(outcome.url);
        return;
      }
      setError(outcome.error);
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <button
        type="button"
        className={`${styles.btn} ${styles.btnGhost} ${styles.btnFull}`}
        onClick={() => void open()}
        disabled={busy}
      >
        {busy ? 'Opening…' : 'Manage subscription'}
      </button>
      <p className={styles.footnote}>
        Cancel, change plan, update the card or download invoices — in Stripe&rsquo;s billing
        portal, where the subscription actually lives.
      </p>
      {error !== null && (
        <p className={styles.error} role="alert">
          {error}
        </p>
      )}
    </>
  );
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
      const outcome = await postForUrl(
        '/api/billing/checkout',
        { unauthorized: 'Sign in to subscribe.', failed: 'Could not start checkout.' },
        { planId: selected },
      );
      if (outcome.url !== null) {
        window.location.assign(outcome.url);
        return;
      }
      setError(outcome.error);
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

/**
 * POST to a billing BFF route and read the provider URL out of the answer.
 *
 * Shared by the two controls on this page rather than written twice, because
 * both of them depend on the same easily-lost ordering: **read the body, branch
 * on `res.ok`, and never parse before checking the status.** A failing
 * serverless endpoint answers with a non-JSON error page, and parsing first
 * throws an opaque error that discards the status (BP §9). Written twice, that
 * ordering gets right once.
 *
 * `url: null` with an `error` covers both a transport failure and the API's own
 * `{ ok: false, reason }`, which is a refusal the user should read verbatim —
 * "you are already subscribed", "yours is an App Store subscription".
 *
 * Exported so that ordering can be pinned by a test rather than by a reviewer
 * reading the diff: it is the seam both money paths on this page go through.
 */
export async function postForUrl(
  path: string,
  copy: { unauthorized: string; failed: string },
  body?: unknown,
): Promise<{ url: string | null; error: string }> {
  try {
    const response = await fetch(path, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-request-source': 'web' },
      body: JSON.stringify(body ?? {}),
    });
    const text = await response.text();
    if (!response.ok) {
      return { url: null, error: response.status === 401 ? copy.unauthorized : copy.failed };
    }
    const parsed: unknown = JSON.parse(text);
    const url = readUrl(parsed);
    if (url === null) return { url: null, error: readReason(parsed) ?? copy.failed };
    return { url, error: '' };
  } catch {
    return { url: null, error: 'Could not reach the server. Try again.' };
  }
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
