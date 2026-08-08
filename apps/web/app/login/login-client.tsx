'use client';

import { useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import styles from '../account.module.css';

const CODE_LENGTH = 6;

/**
 * The two stages the mock draws: ask for an email, then six mono boxes.
 *
 * The code entry is six separate inputs because the mock draws six boxes and
 * because that is what a phone's one-time-code autofill fills. `autoComplete`
 * on the first box is what makes the iOS keyboard offer the code from the email
 * without the user reading it out to themselves.
 */
export function LoginClient({
  devLoginAvailable,
}: {
  devLoginAvailable: boolean;
}): React.ReactElement {
  const router = useRouter();
  const [email, setEmail] = useState('');
  const [digits, setDigits] = useState<string[]>(Array<string>(CODE_LENGTH).fill(''));
  const [stage, setStage] = useState<'email' | 'code'>('email');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const boxes = useRef<(HTMLInputElement | null)[]>([]);

  const code = digits.join('');

  async function post(path: string, body?: unknown): Promise<boolean> {
    const response = await fetch(path, {
      method: 'POST',
      headers: body === undefined ? undefined : { 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return response.ok;
  }

  async function requestCode(): Promise<void> {
    setBusy(true);
    setError(null);
    try {
      if (await post('/api/auth/request-code', { email })) {
        setStage('code');
        // Focus is moved deliberately: the heading has just changed and a
        // keyboard user would otherwise be left on a control that no longer
        // exists.
        requestAnimationFrame(() => boxes.current[0]?.focus());
      } else {
        setError('Could not send a code. Check the address and try again.');
      }
    } finally {
      setBusy(false);
    }
  }

  async function verify(submitted: string): Promise<void> {
    setBusy(true);
    setError(null);
    try {
      if (await post('/api/auth/verify', { email, code: submitted })) router.push('/');
      else {
        setError('That code is not right, or it has expired.');
        setDigits(Array<string>(CODE_LENGTH).fill(''));
        boxes.current[0]?.focus();
      }
    } finally {
      setBusy(false);
    }
  }

  function setDigit(index: number, raw: string): void {
    const cleaned = raw.replace(/\D/g, '');
    if (cleaned.length === 0) {
      setDigits((previous) => previous.map((d, i) => (i === index ? '' : d)));
      return;
    }
    // Computed outside the updater rather than inside it. React may call a state
    // updater twice (StrictMode, and any re-render it decides to replay), and an
    // updater that submits the form would submit it twice — burning two of the
    // five verify attempts the server allows per code.
    const next = [...digits];
    for (let offset = 0; offset < cleaned.length && index + offset < CODE_LENGTH; offset += 1) {
      // A pasted or autofilled code arrives in one box; spread it across the
      // rest rather than truncating it to one character.
      next[index + offset] = cleaned[offset] ?? '';
    }
    setDigits(next);

    const landed = Math.min(index + cleaned.length, CODE_LENGTH - 1);
    boxes.current[landed]?.focus();

    const filled = next.join('');
    if (filled.length === CODE_LENGTH) void verify(filled);
  }

  if (stage === 'email') {
    return (
      <>
        <h1 className={styles.heading}>Sign in</h1>
        <p className={styles.standfirst}>
          We will email you a six-digit code. There is no password, and no account to create first.
        </p>
        <form
          onSubmit={(event) => {
            event.preventDefault();
            void requestCode();
          }}
        >
          <label htmlFor="email" className={styles.label}>
            Email
          </label>
          <input
            id="email"
            className={styles.field}
            type="email"
            required
            autoComplete="email"
            value={email}
            placeholder="you@example.com"
            onChange={(event) => setEmail(event.target.value)}
          />
          <button
            type="submit"
            className={`${styles.btn} ${styles.btnRed} ${styles.btnFull}`}
            disabled={busy}
          >
            {busy ? 'Sending…' : 'Email me a code'}
          </button>
        </form>
        <p className={styles.hint}>No password to forget. We never ask for one.</p>
        {devLoginAvailable && (
          <button
            type="button"
            className={styles.linkish}
            style={{ marginTop: 16 }}
            onClick={() => {
              void post('/api/auth/dev-login').then((ok) => {
                if (ok) router.push('/');
                else setError('Dev login is disabled.');
              });
            }}
          >
            Dev login
          </button>
        )}
        {error !== null && (
          <p className={styles.error} role="alert">
            {error}
          </p>
        )}
      </>
    );
  }

  return (
    <>
      <h1 className={styles.heading}>Check your email</h1>
      <p className={styles.standfirst}>
        We sent a six-digit code to {email}. It expires in 10 minutes.
      </p>
      <div className={styles.otp} role="group" aria-label="Six-digit sign-in code">
        {digits.map((digit, index) => (
          <input
            // Fixed-length positional boxes: the index IS the identity here, and
            // no row is ever inserted, removed or reordered.
            key={index}
            ref={(element) => {
              boxes.current[index] = element;
            }}
            className={styles.otpBox}
            inputMode="numeric"
            // Only the first box carries it, or iOS offers the code six times.
            autoComplete={index === 0 ? 'one-time-code' : 'off'}
            maxLength={CODE_LENGTH}
            aria-label={`Digit ${index + 1} of ${CODE_LENGTH}`}
            value={digit}
            onChange={(event) => setDigit(index, event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Backspace' && digit === '' && index > 0) {
                boxes.current[index - 1]?.focus();
              }
            }}
          />
        ))}
      </div>
      <button
        type="button"
        className={`${styles.btn} ${styles.btnRed} ${styles.btnFull}`}
        onClick={() => void verify(code)}
        disabled={busy || code.length !== CODE_LENGTH}
      >
        {busy ? 'Checking…' : 'Continue'}
      </button>
      <p className={styles.hint}>No password to forget. We never ask for one.</p>
      <button
        type="button"
        className={styles.linkish}
        style={{ marginTop: 12 }}
        onClick={() => {
          setStage('email');
          setError(null);
        }}
      >
        Use a different email
      </button>
      {error !== null && (
        <p className={styles.error} role="alert">
          {error}
        </p>
      )}
    </>
  );
}
