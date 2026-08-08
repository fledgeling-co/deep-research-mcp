'use client';

import { useActionState } from 'react';
import type { AdminSubject, SuspensionRecord } from '@dossier/contract';
import { reinstateAction, suspendAction, type HoldState } from './actions';
import styles from '../../../console.module.css';

const initial: HoldState = { error: null };

/**
 * Place or lift the hold.
 *
 * **The accent budget is why this is one component rather than two buttons.**
 * A viewport gets one proof-red FILLED moment (DESIGN.md §2), and this page
 * spends it on the primary action — which is `Suspend` when the subject is
 * clear. When the subject is already held there is no red at all: `Reinstate`
 * is a plain control, because restoring somebody's service is not the
 * destructive act and painting it red would say it was.
 *
 * The reason field is `required` in the markup and re-validated in the action.
 * Only the second one is load-bearing (CP §3: a Server Action is a direct POST);
 * the first exists so the requirement is visible before somebody types a
 * paragraph and loses it.
 */
export function HoldForm({
  subject,
  suspension,
}: {
  subject: AdminSubject;
  suspension: SuspensionRecord | null;
}): React.ReactElement {
  const [state, action, pending] = useActionState(
    suspension === null ? suspendAction : reinstateAction,
    initial,
  );

  return (
    <form action={action} className={styles.form}>
      <input type="hidden" name="kind" value={subject.kind} />
      <input type="hidden" name="id" value={subject.id} />

      {suspension === null ? (
        <>
          <div className={styles.field}>
            <label className={styles.fieldLabel} htmlFor="reason">
              Why
            </label>
            <textarea
              id="reason"
              name="reason"
              className={styles.textarea}
              required
              maxLength={500}
              placeholder="Sandbox usage 40x the plan for six days, no response to two emails"
            />
            <span className={styles.hint}>
              Recorded in the audit log against your address. Never shown to the customer — they
              are told cloud runs are suspended and to contact support.
            </span>
          </div>
          <div className={styles.actions}>
            <button type="submit" className={styles.btnPrimary} disabled={pending}>
              {pending ? 'Suspending…' : 'Suspend cloud runs'}
            </button>
          </div>
        </>
      ) : (
        <div className={styles.actions}>
          <button type="submit" className={styles.btn} disabled={pending}>
            {pending ? 'Reinstating…' : 'Reinstate'}
          </button>
          <span className={styles.hint}>
            Restores cloud execution immediately. The subscription was never touched, so nothing
            needs re-purchasing.
          </span>
        </div>
      )}

      {state.error !== null && (
        <p className={styles.error} role="alert">
          {state.error}
        </p>
      )}
    </form>
  );
}
