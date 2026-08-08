'use client';

import { useState } from 'react';
import Link from 'next/link';
import styles from '../devices/devices.module.css';

export type ClaimPreview = { slug: string; title: string; date: string };

type State =
  | { kind: 'idle' }
  | { kind: 'claiming' }
  | { kind: 'claimed'; moved: number }
  | { kind: 'failed'; reason: string };

/**
 * The mock's `/claim` panel: three titles, `+ n more`, and one button that
 * states the real number.
 *
 * The button carries the viewport's single proof-red fill — claiming is the
 * page's one action and the mock fills it red. Nothing else on this page is
 * filled.
 */
export function ClaimClient({
  total,
  preview,
}: {
  total: number;
  preview: ClaimPreview[];
}): React.ReactElement {
  const [state, setState] = useState<State>({ kind: 'idle' });

  async function claim(): Promise<void> {
    setState({ kind: 'claiming' });
    try {
      const response = await fetch('/api/reports/claim', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
      });
      if (!response.ok) {
        // The reason is the actionable part (DESIGN.md §7, §9), so a 401 and a
        // 502 do not collapse into "something went wrong" — one means sign in
        // again, the other means wait.
        setState({
          kind: 'failed',
          reason:
            response.status === 401
              ? 'Your session expired. Sign in again and the reports will still be here.'
              : 'We could not reach the report store just now. Nothing has changed — try again in a moment.',
        });
        return;
      }
      const body = (await response.json()) as { claimed?: number };
      setState({ kind: 'claimed', moved: body.claimed ?? 0 });
    } catch {
      setState({
        kind: 'failed',
        reason: 'The request did not complete. Nothing has changed — try again in a moment.',
      });
    }
  }

  if (state.kind === 'claimed') {
    return (
      <div className={styles.empty}>
        <p className={styles.emptyCopy}>
          {state.moved === 1 ? '1 report is' : `${state.moved} reports are`} now on your account and
          will be kept. Every link you have already shared still works — claiming does not change a
          report&rsquo;s address.
        </p>
        <Link className={`${styles.btn} ${styles.btnGhost}`} href="/devices">
          Your machines
        </Link>
      </div>
    );
  }

  return (
    <>
      <p className={styles.emptyCopy}>
        You have been running without an account. {total === 1 ? 'This report is' : `These ${total} reports are`}{' '}
        stored against your device id and can move to this account now. The links you have already
        shared keep working.
      </p>

      <ul className={styles.rows}>
        {preview.map((report) => (
          <li className={styles.row} key={report.slug}>
            <span className={styles.rowBody}>
              <span className={styles.rowName}>{report.title}</span>
            </span>
            <span className={styles.chip}>{report.date}</span>
          </li>
        ))}
      </ul>

      {total > preview.length ? (
        <p className={styles.panelNote}>+ {total - preview.length} more</p>
      ) : null}

      {state.kind === 'failed' ? (
        <div className={styles.notice} role="alert">
          <p className={styles.noticeTitle}>That did not go through</p>
          <p className={styles.noticeBody}>{state.reason}</p>
        </div>
      ) : null}

      <button
        className={`${styles.btn} ${styles.btnRed} ${styles.btnFull}`}
        onClick={() => void claim()}
        disabled={state.kind === 'claiming'}
      >
        {state.kind === 'claiming' ? 'Claiming…' : `Claim all ${total}`}
      </button>
    </>
  );
}
