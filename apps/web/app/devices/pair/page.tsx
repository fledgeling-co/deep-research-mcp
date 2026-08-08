import type { Metadata } from 'next';
import { bootstrapBrowserFleet, fleetApi, readCredential } from '@/lib/fleet';
import { PairPanel, type IssuedCode } from '../pair-panel';
import styles from '../devices.module.css';

export const metadata: Metadata = { title: 'Pair a Mac or phone · Dossier' };

export const dynamic = 'force-dynamic';

/**
 * `/devices/pair` — the pairing panel alone.
 *
 * Arriving here with nothing must still produce a code: "pairing your own
 * machines is free and needs no account" is the product's shape, not a tier, so
 * there is no sign-in in front of this page. A browser with no credential joins
 * a fleet of its own the same way a phone would (see `bootstrapBrowserFleet`)
 * and is then able to issue codes for the machines that will do the work.
 */
export default async function PairPage(): Promise<React.ReactElement> {
  const credential = (await readCredential()) ?? (await bootstrapBrowserFleet());

  let issued: IssuedCode | null = null;
  try {
    issued = await fleetApi.issueCode(credential);
  } catch {
    issued = null;
  }

  return (
    <div className={styles.page}>
      <main style={{ maxWidth: 420, margin: '0 auto', padding: 'var(--space-8) var(--space-4)' }}>
        <div
          style={{
            background: 'var(--paper)',
            border: '1px solid var(--rule-strong)',
            borderRadius: 'var(--radius-card)',
            overflow: 'hidden',
          }}
        >
          <PairPanel
            initial={issued}
            heading="Pair a Mac or phone"
            footnote="Scan it from the phone, or type it into the Mac app."
          />
        </div>
      </main>
    </div>
  );
}
