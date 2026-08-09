'use client';

import { useActionState, useState } from 'react';
import { detachAction, detachIdle, type DetachState } from './actions';
import styles from '../../../console.module.css';

/**
 * Detach a fleet from the account holding it.
 *
 * **The accent budget is why nothing here is filled red.** This page's one
 * proof-red filled moment is `Suspend cloud runs` (DESIGN.md §2), and it keeps
 * it. Detaching is a consequence of a support conversation rather than the
 * page's headline, and a second filled red on one viewport is the rule review
 * checks. The same reasoning `DOS-fleet-unlink` §8.2 applied to the user's own
 * detach on `/claim`, which is the mirror of this control.
 *
 * The confirm is a panel state rather than a `confirm()`, and it is confirmed
 * against **what it costs** rather than against "are you sure": the machines
 * lose cloud until somebody attaches them again, a subscription bought on them
 * before sign-in goes back to them, and re-attaching will be a new attachment
 * rather than a restored one. That last line is the one a person cannot derive,
 * so it is stated where the decision is made.
 *
 * The reason field is `required` in the markup and re-validated in the action.
 * Only the second is load-bearing (CP §3: a Server Action is a direct POST); the
 * first exists so the requirement is visible before somebody types a paragraph
 * and loses it.
 */
export function DetachForm({
  fleetId,
  heldBy,
}: {
  fleetId: string;
  heldBy: string;
}): React.ReactElement {
  const [state, action, pending] = useActionState<DetachState, FormData>(
    detachAction,
    detachIdle,
  );
  const [confirming, setConfirming] = useState(false);

  if (state.detached !== null) return <DetachedNotice detached={state.detached} />;

  return (
    <form action={action} className={styles.form}>
      <input type="hidden" name="fleetId" value={fleetId} />

      {confirming ? (
        <div className={styles.confirm}>
          <p className={styles.confirmTitle}>Detach these machines from {heldBy}?</p>
          <ul className={styles.confirmList}>
            <li>Cloud runs stop for these machines until an account attaches them again.</li>
            <li>
              A subscription bought on them before anyone signed in goes back to the machines.
            </li>
            <li>
              Budget warnings stop reaching that account.
            </li>
            <li>
              Re-attaching is a <strong>new</strong> attachment, not a restored one.
            </li>
          </ul>

          <div className={styles.field}>
            <label className={styles.fieldLabel} htmlFor="detach-reason">
              Why
            </label>
            <textarea
              id="detach-reason"
              name="reason"
              className={styles.textarea}
              required
              maxLength={500}
              placeholder="Holder's account closed; new owner of the Mac verified by ticket 4181"
            />
            <span className={styles.hint}>
              Recorded in the audit log against your address. This is the only action here that
              overrides the account holding these machines, so the row is the point.
            </span>
          </div>

          <div className={styles.actions}>
            <button type="submit" className={styles.btn} disabled={pending}>
              {pending ? 'Detaching…' : 'Detach'}
            </button>
            <button
              type="button"
              className={styles.btnQuiet}
              onClick={() => setConfirming(false)}
              disabled={pending}
            >
              Keep it attached
            </button>
          </div>
        </div>
      ) : (
        <div className={styles.actions}>
          <button type="button" className={styles.btn} onClick={() => setConfirming(true)}>
            Detach from this account
          </button>
          <span className={styles.hint}>
            For the case the holder cannot resolve themselves — a closed account, an inherited
            Mac. They can detach it from their own settings otherwise.
          </span>
        </div>
      )}

      {state.notLinked && (
        <p className={styles.empty} role="status">
          This fleet was not attached to any account, so nothing was detached. The attempt is in
          the audit log.
        </p>
      )}
      {state.error !== null && (
        <p className={styles.error} role="alert">
          {state.error}
        </p>
      )}
    </form>
  );
}

/**
 * What the detach actually did.
 *
 * `stranded` is shown only when it is non-zero, and with its reason, because it
 * is the one number on this page that asks the reader to do something a
 * machine could not: the rows predate adoption stamping, so nothing can tell
 * whether they were adopted, and the person holding the support conversation
 * can settle it by asking. `spec-DOS-admin-fleet-detach` §4 argues why guessing
 * — in either direction — is worse than saying so.
 */
function DetachedNotice({
  detached,
}: {
  detached: { formerAccountId: string; restored: number; stranded: number };
}): React.ReactElement {
  return (
    <div className={styles.confirm} role="status">
      <p className={styles.confirmTitle}>
        Detached from <span className={styles.num}>{detached.formerAccountId}</span>
      </p>
      <p className={styles.confirmDetail}>
        {detached.restored === 0
          ? 'No subscription had been adopted from these machines, so none moved.'
          : `${detached.restored} ${
              detached.restored === 1 ? 'subscription' : 'subscriptions'
            } went back to the machines.`}
      </p>
      {detached.stranded > 0 && (
        <p className={styles.confirmDetail}>
          {detached.stranded}{' '}
          {detached.stranded === 1 ? 'record was' : 'records were'} written before adoption was
          recorded, so nothing can tell whether they came from this fleet. They stayed with the
          account. Ask the customer which subscription it was and settle it at the till.
        </p>
      )}
    </div>
  );
}
