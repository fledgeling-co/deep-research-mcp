'use client';

import styles from './devices.module.css';

/**
 * The error boundary for the device surfaces.
 *
 * "Errors say what happened and what to do, with no apology theatre"
 * (DESIGN.md §9). The most likely cause by far is that `apps/api` is not
 * running, so that is the sentence — a generic "something went wrong" would
 * send someone looking in the wrong place.
 *
 * No red fill: the wash and the chip carry the failure, and `--error` beside a
 * proof-red button would read as a second red moment.
 */
export default function DevicesError({ reset }: { error: Error; reset: () => void }): React.ReactElement {
  return (
    <div className={styles.page}>
      <main style={{ maxWidth: 620, margin: '0 auto', padding: 'var(--space-12) var(--space-4)' }}>
        <div className={styles.notice} role="alert">
          <span className={`${styles.chip} ${styles.chipError}`}>Not loaded</span>
          <h1 className={styles.noticeTitle}>Your machines could not be read</h1>
          <p className={styles.noticeBody}>
            The Dossier service did not answer. Nothing has changed and nothing has been unpaired —
            this page could not read the list, which is a different thing from the list being empty.
          </p>
        </div>
        <button type="button" className={`${styles.btn} ${styles.btnGhost}`} onClick={reset}>
          Try again
        </button>
      </main>
    </div>
  );
}
