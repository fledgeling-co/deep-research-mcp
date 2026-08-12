'use client';

import { useState } from 'react';
import {
  FLEET_LINK_SUPPORT_NOTE,
  FLEET_LINK_TAKEN_NOTE,
  formatLongDateUTC,
  stateAfterRelease,
  type FleetLinkOutcome,
  type FleetLinkStanding,
  type FleetLinkState,
  type FleetReleaseOutcome,
} from '@dossier/contract';
import styles from '../devices/devices.module.css';

type Busy =
  | { kind: 'idle' }
  | { kind: 'linking' }
  | { kind: 'releasing' }
  | { kind: 'failed'; reason: string };

/** The two writes fail the same way, and the reason is the actionable part. */
function reasonFor(status: number, verb: 'attach' | 'detach'): string {
  if (status === 401) {
    return `Your session expired. Sign in again and your machines will still be ${
      verb === 'attach' ? 'here' : 'attached'
    }.`;
  }
  return 'We could not reach the billing service just now. Nothing has changed — try again in a moment.';
}

/**
 * Attaching this browser's machines to the signed-in account, and detaching them.
 *
 * The mock draws all three states (`design/mocks/html/dossier-web-mock.html`,
 * "Attaching machines, and the way back out"). `design/DESIGN.md` is
 * authoritative on pixels; the mock is authoritative on which surfaces exist.
 *
 * **Accent budget.** `/claim`'s one proof-red fill is `Claim all N` and stays
 * that way. Both controls here are `btnGhost`, including the confirm's
 * affirmative: attaching and detaching are consequences of having signed in
 * rather than the page's headline action, and one filled red per viewport is a
 * rule checked in review. `owned-elsewhere` is a `notice` and the confirm is a
 * `confirm` — a wash and a border each, neither of which is a fill.
 *
 * **Detaching is confirmed against what it costs**, not against "are you sure".
 * The subscription line is the one a person cannot derive, so it is stated where
 * the decision is made rather than discovered afterwards.
 *
 * **The attach date appears on the attached frame and on no other.** That
 * asymmetry is the disclosure rule drawn rather than described: on the attached
 * frame it is your own tenancy, and on the refusal it would be a stranger's
 * activity — when somebody else claimed those machines, and so when they signed
 * up or lost a laptop. The refusal is careful not to name the other account, and
 * dating it would give away the same thing in a different field. There is no
 * branch here to get wrong: `FleetLinkStanding`'s `owned-elsewhere` member has
 * no date to render.
 */
export function FleetLinkPanel({ initial }: { initial: FleetLinkStanding }): React.ReactElement {
  const [state, setState] = useState<FleetLinkState>(initial.state);
  const [busy, setBusy] = useState<Busy>({ kind: 'idle' });
  const [adopted, setAdopted] = useState<number | null>(null);
  const [confirming, setConfirming] = useState(false);
  /**
   * The date the SERVER read, held only while that read is still true.
   *
   * Cleared by both writes, and never re-derived from a clock here. A fleet
   * attached in this session has a `linkedAt` only the API knows — the attach
   * outcome does not carry one — and `Date.now()` in a client render would be
   * both a hydration mismatch (CP §3) and a date this app invented rather than
   * stored. So the line is simply absent until the next load, which says less
   * than it could and nothing that is untrue.
   */
  const [attachedAt, setAttachedAt] = useState<number | null>(
    initial.state === 'linked' ? initial.linkedAt : null,
  );

  async function attach(): Promise<void> {
    setBusy({ kind: 'linking' });
    try {
      const response = await fetch('/api/billing/link', { method: 'POST' });
      if (!response.ok) {
        // The reason is the actionable part (DESIGN.md §7, §9), so a 401 and a
        // 502 do not collapse into "something went wrong" — one means sign in
        // again, the other means wait.
        setBusy({ kind: 'failed', reason: reasonFor(response.status, 'attach') });
        return;
      }
      const outcome = (await response.json()) as FleetLinkOutcome;
      setAdopted(outcome.kind === 'owned-elsewhere' ? null : outcome.adopted);
      setState(outcome.kind === 'owned-elsewhere' ? 'owned-elsewhere' : 'linked');
      setAttachedAt(null);
      setBusy({ kind: 'idle' });
    } catch {
      setBusy({
        kind: 'failed',
        reason: 'The request did not complete. Nothing has changed — try again in a moment.',
      });
    }
  }

  async function detach(): Promise<void> {
    setBusy({ kind: 'releasing' });
    try {
      const response = await fetch('/api/billing/link/release', { method: 'POST' });
      if (!response.ok) {
        setBusy({ kind: 'failed', reason: reasonFor(response.status, 'detach') });
        return;
      }
      const outcome = (await response.json()) as FleetReleaseOutcome;
      // `stateAfterRelease` decides, not this component: the rule lives in the
      // contract so the page after a write and the page on load cannot disagree.
      setState(stateAfterRelease(outcome));
      setAdopted(null);
      // The tenancy this date belonged to has ended, and a relink is a NEW
      // attachment rather than the old one restored — so the old start date is
      // not merely stale here, it describes a tenancy that no longer exists.
      setAttachedAt(null);
      setConfirming(false);
      setBusy({ kind: 'idle' });
    } catch {
      setBusy({
        kind: 'failed',
        reason: 'The request did not complete. Nothing has changed — try again in a moment.',
      });
    }
  }

  const failure =
    busy.kind === 'failed' ? (
      <div className={styles.notice} role="alert">
        <p className={styles.noticeTitle}>That did not go through</p>
        <p className={styles.noticeBody}>{busy.reason}</p>
      </div>
    ) : null;

  if (state === 'linked') {
    return (
      <div className={styles.empty}>
        <span className={`${styles.chip} ${styles.chipOk}`}>Machines attached</span>
        {/* An OPEN interval — "attached on X", never "X → " with a blank end.
            A range with an empty right-hand side is exactly the ambiguity
            `FleetTenancy.releasedAt` is non-nullable to prevent, so the live
            tenancy never uses the range form the ended ones do. */}
        {attachedAt !== null && (
          <p className={`${styles.listFoot} ${styles.num}`}>
            Attached {formatLongDateUTC(new Date(attachedAt))}
          </p>
        )}
        <p className={styles.emptyCopy}>
          {adopted !== null && adopted > 0
            ? `Your machines are on this account, and ${adopted === 1 ? 'a subscription' : `${adopted} subscriptions`} bought before you signed in came with them. `
            : 'Your machines are on this account. '}
          Budget warnings now reach you by email as well as on your devices.
        </p>

        {failure}

        {confirming ? (
          <>
            <div className={styles.confirm} role="group" aria-labelledby="detach-title">
              <p className={styles.confirmTitle} id="detach-title">
                Detach these machines?
              </p>
              <p className={styles.confirmCost}>
                Cloud runs stop for these machines. They keep running locally, as they did before
                you signed in.
              </p>
              <p className={styles.confirmCost}>
                Budget warnings stop reaching this account by email.
              </p>
              <p className={styles.confirmCost}>
                A subscription bought on these machines before you signed in goes back to them. One
                you bought here stays here.
              </p>
            </div>
            <p className={styles.listFoot}>
              You can attach them again later. That is a new attachment, not the old one restored.
            </p>
            <div className={styles.rowActions} style={{ justifyContent: 'center' }}>
              <button
                className={`${styles.btn} ${styles.btnGhost}`}
                onClick={() => void detach()}
                disabled={busy.kind === 'releasing'}
              >
                {busy.kind === 'releasing' ? 'Detaching…' : 'Detach them'}
              </button>
              <button
                className={styles.btnText}
                onClick={() => setConfirming(false)}
                disabled={busy.kind === 'releasing'}
              >
                Keep them attached
              </button>
            </div>
          </>
        ) : (
          <button
            className={`${styles.btn} ${styles.btnGhost}`}
            onClick={() => {
              setBusy({ kind: 'idle' });
              setConfirming(true);
            }}
          >
            Detach these machines
          </button>
        )}
      </div>
    );
  }

  if (state === 'owned-elsewhere') {
    return (
      <div className={styles.notice} role="status">
        <p className={styles.noticeTitle}>These machines belong to another account</p>
        <p className={styles.noticeBody}>{FLEET_LINK_TAKEN_NOTE}</p>
        {/* No control. Retrying cannot succeed, and a button that refuses is not
            a route — so the route itself is stated instead (spec §6). */}
        <p className={styles.noticeBody}>{FLEET_LINK_SUPPORT_NOTE}</p>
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

      {failure}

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
