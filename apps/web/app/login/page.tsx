import type { Metadata } from 'next';
import { LoginClient } from './login-client';
import styles from '../account.module.css';

export const metadata: Metadata = {
  title: 'Sign in · Dossier',
  description: 'A six-digit code. No password to forget — we never ask for one.',
};

/**
 * `/login` — the OTP sign-in from the web mock.
 *
 * The routes underneath this page already existed and are unchanged: the
 * six-digit code, its HMAC storage and 10-minute TTL, the 3-per-hour cap, the
 * `timingSafeEqual` verify with 5 attempts, and the identical response for a
 * registered and an unregistered email (BP §9, CP §6.1). What was missing was
 * the screen — the scaffold had bare inputs and, worse, decided whether to show
 * the dev-login button by reading `process.env.NODE_ENV` in client code, which
 * BP §24 forbids because a framework sets `production` for staging too.
 *
 * That decision is now the server's, resolved here and passed down as a prop.
 */
export default function LoginPage(): React.ReactElement {
  // Resolved on the SERVER, against its own runtime, and never inferred in the
  // browser (BP §24). Mirrors the route's own gate exactly, so the button
  // cannot appear where the route would refuse it.
  const devLoginAvailable =
    process.env.DEV_LOGIN_ENABLED === 'true' && process.env.NODE_ENV !== 'production';

  return (
    <main className={styles.page}>
      <div className={`${styles.panel} ${styles.panelWide}`}>
        <div className={styles.wordmark}>
          dossier<span className={styles.wordmarkStop}>.</span>
        </div>
        <LoginClient devLoginAvailable={devLoginAvailable} />
      </div>
    </main>
  );
}
