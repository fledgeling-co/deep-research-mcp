'use client';

import { useEffect, useRef, useState } from 'react';
import { formatCountdown, formatPairingCode, type PairingCodeState } from '@dossier/contract';
import { PairingQr } from './pairing-qr';
import styles from './devices.module.css';

export type IssuedCode = {
  codeId: string;
  code: string;
  issuedAt: number;
  expiresAt: number;
  uri: string;
};

/**
 * The pairing panel — QR, the mono code grouped in threes, an explicit expiry
 * counting down in mono, and `New code` as the viewport's one red fill.
 *
 * The spent frame is the mock's own: the QR fades to .14 and the code is struck
 * rather than disappearing, because "a user holding a phone up to a stale
 * screen needs to see that THIS is the thing that stopped working".
 */
export function PairPanel({
  initial,
  heading,
  footnote,
}: {
  initial: IssuedCode | null;
  heading: string;
  footnote: string;
}): React.ReactElement {
  const [code, setCode] = useState<IssuedCode | null>(initial);
  const [now, setNow] = useState<number>(() => Date.now());
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // One second is the resolution the countdown is displayed at. This is a clock,
  // not a progress bar: it counts down to a real deadline the server set, which
  // is the only kind of progress these surfaces are allowed to draw.
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);

  // Arriving with no code means the browser has no fleet yet. Asking for one on
  // mount is what makes "free, no account" true without a sign-in step: the
  // route handler creates the fleet, because only a handler may set the cookie.
  //
  // The ref is not defensive padding. React StrictMode invokes effects twice in
  // development, and without it a first visit creates TWO fleets and abandons
  // one — a real orphan in the database, not a development-only annoyance.
  const asked = useRef(false);
  useEffect(() => {
    if (initial !== null || asked.current) return;
    asked.current = true;
    void issue();
    // Once, on mount. Re-running on every render would ask for a fresh code
    // every second.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const state: PairingCodeState =
    code === null ? 'expired' : now >= code.expiresAt ? 'expired' : 'live';
  const spent = state !== 'live';

  async function issue(): Promise<void> {
    setPending(true);
    setError(null);
    try {
      const response = await fetch('/api/pairing/codes', { method: 'POST' });
      if (!response.ok) {
        // A control that fails without saying why is the failure the mock's
        // lockout frame exists to avoid, so each refusal names itself and says
        // what to do next.
        setError(refusalSentence(response.status));
        return;
      }
      setCode((await response.json()) as IssuedCode);
      setNow(Date.now());
    } finally {
      setPending(false);
    }
  }

  return (
    <aside className={styles.split}>
      <h2 className={styles.label} style={{ marginBottom: 12 }}>
        {heading}
      </h2>

      {code === null ? (
        <p className={styles.panelNote}>{pending ? 'Getting a code…' : 'No code yet.'}</p>
      ) : (
        <>
          <PairingQr uri={code.uri} spent={spent} />
          <p className={spent ? `${styles.code} ${styles.codeSpent}` : styles.code}>
            {formatPairingCode(code.code)}
          </p>

          {spent ? (
            <>
              <div className={styles.chipRow}>
                <span className={`${styles.chip} ${styles.chipError}`}>Expired</span>
              </div>
              <p className={styles.panelNote}>
                Issued {clock(code.issuedAt)}, expired {clock(code.expiresAt)}. Codes last five
                minutes so one read aloud in a room does not stay usable after everyone leaves.
              </p>
            </>
          ) : (
            <p className={styles.countdown}>
              Expires in{' '}
              <time dateTime={new Date(code.expiresAt).toISOString()}>
                {formatCountdown(code.expiresAt - now)}
              </time>
            </p>
          )}
        </>
      )}

      {error !== null && (
        <p className={styles.noticeMono} role="alert">
          {error}
        </p>
      )}

      <button
        type="button"
        className={`${styles.btn} ${styles.btnRed} ${styles.btnFull}`}
        onClick={() => void issue()}
        disabled={pending}
      >
        New code
      </button>

      <p className={styles.panelFoot}>{footnote}</p>
    </aside>
  );
}

function refusalSentence(status: number): string {
  if (status === 409) return 'Three codes are already live. Wait for one to expire.';
  if (status === 429) return 'Too many codes from here just now. Try again in a minute.';
  if (status === 401) return 'This browser is no longer paired. Reload the page to start again.';
  return 'A new code could not be issued. The Dossier service did not answer.';
}

/**
 * `14:21`, in the reader's own timezone.
 *
 * Rendered on the client only — this component mounts before it draws a time,
 * and a server-rendered local time is a hydration mismatch waiting to happen
 * (CP §3).
 */
function clock(epochMillis: number): string {
  const d = new Date(epochMillis);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}
