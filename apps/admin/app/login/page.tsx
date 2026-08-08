'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import styles from '../console.module.css';

/**
 * Admin sign-in: an email code, in its own trust domain.
 *
 * One message for every failure. A code that was wrong, a code that expired, an
 * attempt budget that is spent and an address that is not on the allowlist all
 * read the same, because distinguishing them tells an attacker which of the
 * four they hit (CP §6.1).
 *
 * The pairing-code type scale of DESIGN.md §3 is not used here — that is for a
 * code read aloud across a room. This one is typed from an email into the same
 * machine, so it takes ordinary mono.
 */
export default function AdminLoginPage(): React.ReactElement {
  const router = useRouter();
  const [email, setEmail] = useState('');
  const [code, setCode] = useState('');
  const [stage, setStage] = useState<'email' | 'code'>('email');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function post(path: string, body: unknown): Promise<boolean> {
    const res = await fetch(path, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    return res.ok;
  }

  return (
    <main style={{ maxWidth: 360, margin: '0 auto', padding: '4rem 1.5rem' }}>
      <h1>Dossier Admin</h1>
      {stage === 'email' ? (
        <form onSubmit={async (e) => { e.preventDefault(); setError(null); (await post('/api/admin-auth/request-code', { email })) ? setStage('code') : setError('Could not send a code.'); }}>
          {/* A placeholder is not a label. It is the accessible name a browser
              falls back to when nothing else exists, so an automated pass reads
              this as named — and it disappears the moment the user types. */}
          <label htmlFor="admin-email">Email</label>
          <input id="admin-email" type="email" required value={email} placeholder="admin@example.com" onChange={(e) => setEmail(e.target.value)} />
          <button type="submit">Email me a code</button>
        </form>
      ) : (
        <form onSubmit={async (e) => { e.preventDefault(); setError(null); (await post('/api/admin-auth/verify', { email, code })) ? router.push('/') : setError('Invalid or expired code.'); }}>
          <label htmlFor="admin-code">Six-digit code</label>
          <input id="admin-code" inputMode="numeric" pattern="\d{6}" required value={code} placeholder="6-digit code" onChange={(e) => setCode(e.target.value)} />
          <button type="submit">Sign in</button>
        </form>
      )}
      {error && <p role="alert">{error}</p>}
    </main>
    <div className={styles.page}>
      <main className={`${styles.main} ${styles.mainNarrow}`}>
        <p className={styles.label}>Dossier</p>
        <h1 className={styles.h1}>Admin console</h1>
        <p className={styles.standfirst}>
          Allowlisted addresses only. This is a separate sign-in from your Dossier account — the
          two share no session.
        </p>

        <section className={styles.card}>
          {stage === 'email' ? (
            <form
              className={styles.form}
              onSubmit={async (event) => {
                event.preventDefault();
                setError(null);
                setBusy(true);
                const ok = await post('/api/admin-auth/request-code', { email });
                setBusy(false);
                // The endpoint answers identically for an address that is not
                // an admin, so reaching the code stage is not confirmation that
                // this one is.
                if (ok) setStage('code');
                else setError('Could not send a code. Try again shortly.');
              }}
            >
              <div className={styles.field}>
                <label className={styles.fieldLabel} htmlFor="email">
                  Email address
                </label>
                <input
                  id="email"
                  className={styles.input}
                  type="email"
                  required
                  autoComplete="email"
                  value={email}
                  placeholder="admin@example.com"
                  onChange={(event) => setEmail(event.target.value)}
                />
              </div>
              <div className={styles.actions}>
                {/* The viewport's one proof-red FILLED moment. */}
                <button type="submit" className={styles.btnPrimary} disabled={busy}>
                  {busy ? 'Sending…' : 'Email me a code'}
                </button>
              </div>
            </form>
          ) : (
            <form
              className={styles.form}
              onSubmit={async (event) => {
                event.preventDefault();
                setError(null);
                setBusy(true);
                const ok = await post('/api/admin-auth/verify', { email, code });
                setBusy(false);
                if (ok) router.push('/');
                else setError('That code did not work.');
              }}
            >
              <div className={styles.field}>
                <label className={styles.fieldLabel} htmlFor="code">
                  Six-digit code
                </label>
                <input
                  id="code"
                  className={`${styles.input} ${styles.num}`}
                  inputMode="numeric"
                  pattern="\d{6}"
                  required
                  autoComplete="one-time-code"
                  value={code}
                  placeholder="000000"
                  onChange={(event) => setCode(event.target.value)}
                />
                <span className={styles.hint}>
                  Sent to {email} if that address is on the allowlist. It expires in ten minutes.
                </span>
              </div>
              <div className={styles.actions}>
                <button type="submit" className={styles.btnPrimary} disabled={busy}>
                  {busy ? 'Checking…' : 'Sign in'}
                </button>
                <button
                  type="button"
                  className={styles.btn}
                  onClick={() => {
                    setStage('email');
                    setCode('');
                    setError(null);
                  }}
                >
                  Use a different address
                </button>
              </div>
            </form>
          )}

          {error !== null && (
            <p className={styles.error} role="alert">
              {error}
            </p>
          )}
        </section>
      </main>
    </div>
  );
}
