'use client';

import { useActionState } from 'react';
import { findSubject, type SearchState } from './actions';
import styles from './console.module.css';

const initial: SearchState = { error: null };

/**
 * The one control on the landing page.
 *
 * Three modes rather than one clever parser. An operator pasting `acct_…` and
 * an operator pasting an email want different lookups, and guessing which from
 * the shape of the string would be wrong exactly when it matters — a fleet id
 * that happens to contain an `@` is not an email, and a support engineer should
 * not have to know that.
 *
 * `useActionState` rather than `useFormState` (CP §3: the latter is deprecated
 * in React 19), and the pending state comes from the same hook so the button
 * cannot be double-submitted into two lookups.
 */
export function SearchForm(): React.ReactElement {
  const [state, action, pending] = useActionState(findSubject, initial);

  return (
    <form action={action} className={styles.form}>
      <div className={styles.field}>
        <label className={styles.fieldLabel} htmlFor="mode">
          Look up by
        </label>
        <select id="mode" name="mode" className={styles.select} defaultValue="email">
          <option value="email">Email address</option>
          <option value="account">Account id</option>
          <option value="fleet">Fleet id</option>
        </select>
      </div>

      <div className={styles.field}>
        <label className={styles.fieldLabel} htmlFor="query">
          Value
        </label>
        <input
          id="query"
          name="query"
          className={styles.input}
          required
          maxLength={320}
          autoComplete="off"
          placeholder="someone@example.com"
        />
        <span className={styles.hint}>
          A fleet id finds somebody who paired a Mac and never made an account.
        </span>
      </div>

      <div className={styles.actions}>
        {/* The viewport's one proof-red FILLED moment. */}
        <button type="submit" className={styles.btnPrimary} disabled={pending}>
          {pending ? 'Looking up…' : 'Look up'}
        </button>
      </div>

      {state.error !== null && (
        <p className={styles.error} role="alert">
          {state.error}
        </p>
      )}
    </form>
  );
}
