'use client';

import { useState } from 'react';
import { FLEET_LINK_TAKEN_NOTE, type FleetLinkOutcome, type FleetLinkState } from '@dossier/contract';
import styles from '../devices/devices.module.css';

type Busy = { kind: 'idle' } | { kind: 'linking' } | { kind: 'failed'; reason: string };

/**
 * Attaching this browser's machines to the signed-in account.
 *
 * The mock draws no control for this — the brief says so, and `design/DESIGN.md`
 * is authoritative on pixels while the mocks are authoritative on which surfaces
 * exist. So this is composed from the `/claim` panel's own vocabulary rather
 * than invented: *"stored against your device id and can move to this account
 * now"* is the same sentence about a different object.
 *
 * **Accent budget.** `/claim`'s one proof-red fill is `Claim all N` and stays
 * that way. This button is `btnGhost`. Attaching is a consequence of having
 * signed in rather than the page's headline action, and one filled red per
 * viewport is a rule checked in review. `owned-elsewhere` renders as a `notice`
 * rather than a red bar: it is a statement about ownership, not a breach.
 */
export function FleetLinkPanel({ initial }: { initial: FleetLinkState }): React.ReactElement {
  const [state, setState] = useState<FleetLinkState>(initial);
  const [busy, setBusy] = useState<Busy>({ kind: 'idle' });
  const [adopted, setAdopted] = useState<number | null>(null);

  async function attach(): Promise<void> {
    setBusy({ kind: 'linking' });
    try {
      const response = await fetch('/api/billing/link', { method: 'POST' });
      if (!response.ok) {
        // The reason is the actionable part (DESIGN.md §7, §9), so a 401 and a
        // 502 do not collapse into "something went wrong" — one means sign in
        // again, the other means wait.
        setBusy({
          kind: 'failed',
          reason:
            response.status === 401
              ? 'Your session expired. Sign in again and your machines will still be here.'
              : 'We could not reach the billing service just now. Nothing has changed — try again in a moment.',
        });
        return;
      }
      const outcome = (await response.json()) as FleetLinkOutcome;
      setAdopted(outcome.kind === 'owned-elsewhere' ? null : outcome.adopted);
      setState(outcome.kind === 'owned-elsewhere' ? 'owned-elsewhere' : 'linked');
      setBusy({ kind: 'idle' });
    } catch {
      setBusy({
        kind: 'failed',
        reason: 'The request did not complete. Nothing has changed — try again in a moment.',
      });
    }
  }

  if (state === 'linked') {
    return (
      <div className={styles.empty}>
        <span className={`${styles.chip} ${styles.chipOk}`}>Machines attached</span>
        <p className={styles.emptyCopy}>
          {adopted !== null && adopted > 0
            ? `Your machines are on this account, and ${adopted === 1 ? 'a subscription' : `${adopted} subscriptions`} bought before you signed in came with them. `
            : 'Your machines are on this account. '}
          Budget warnings now reach you by email as well as on your devices.
        </p>
      </div>
    );
  }

  if (state === 'owned-elsewhere') {
    return (
      <div className={styles.notice} role="status">
        <p className={styles.noticeTitle}>These machines belong to another account</p>
        <p className={styles.noticeBody}>{FLEET_LINK_TAKEN_NOTE}</p>
      </div>
    );
  }

  return (
    <div className={styles.empty}>
      <p className={styles.emptyCopy}>
        Your machines are paired to a device id rather than to an account. Attaching them is what
        lets budget warnings reach you by email, and it brings across anything bought on them before
        you signed in.
      </p>

      {busy.kind === 'failed' ? (
        <div className={styles.notice} role="alert">
          <p className={styles.noticeTitle}>That did not go through</p>
          <p className={styles.noticeBody}>{busy.reason}</p>
        </div>
      ) : null}

      <button
        className={`${styles.btn} ${styles.btnGhost}`}
        onClick={() => void attach()}
        disabled={busy.kind === 'linking'}
      >
        {busy.kind === 'linking' ? 'Attaching…' : 'Attach these machines'}
      </button>
    </div>
  );
}
