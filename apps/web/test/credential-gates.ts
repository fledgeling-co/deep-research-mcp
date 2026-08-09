import { describe } from 'vitest';

/**
 * The two credentials this repo cannot supply itself, and the honest shape for
 * a test that needs one.
 *
 * `apps/api/src/persistence/mongo.test-harness.ts` established the idiom: a
 * suite that cannot run says so **in words**, out loud, rather than reporting
 * green over cases that never executed. This is the same mechanism for the two
 * gated resources `DOS-e2e-hardening` inherited — a Vercel Blob store and a
 * Resend key.
 *
 * The reason it is a gate and not a hard requirement is BP §15: a default
 * `pnpm test` must never require a network credential. The reason it PRINTS is
 * this repository's own history — `pnpm gate` reporting 16/16 over a fully
 * cached run, and `swift test` printing a green `0 tests` beside the real
 * counts. A silent skip here would be the third of those, in the item whose
 * entire purpose is removing the first two.
 *
 * Each gate announces itself **when its own suite is declared**, not when this
 * module is imported. Importing one and being told about the other is the kind
 * of noise that trains a reader to stop reading skip messages, which would
 * defeat the point of printing them.
 *
 * Neither gate can be satisfied from a runner. Minting a Blob token or a Resend
 * key is an operator action; `.github/workflows/apps.yml` passes both from
 * repository secrets when they exist, which is exactly what the brief asked for
 * by "a Blob token in CI".
 */

type Gate = (title: string, fn: () => void) => void;

function makeGate(label: string, required: readonly string[]): Gate {
  return (title, fn) => {
    const missing = required.filter((name) => {
      const value = process.env[name];
      return value === undefined || value.length === 0;
    });

    if (missing.length === 0) {
      describe(title, fn);
      return;
    }

    // eslint-disable-next-line no-console -- the whole point of this module.
    console.log(
      `\n[${label}] ${missing.join(' and ')} not set — SKIPPING "${title}".\n` +
        `[${label}] That path was NOT exercised by this run.`,
    );
    describe.skip(title, fn);
  };
}

/** Real Vercel Blob. Needs a store token; skips loudly without one. */
export const describeBlob = makeGate('blob', ['BLOB_READ_WRITE_TOKEN']);

/**
 * Real Resend delivery.
 *
 * Gated on the key **and** an explicit `RESEND_TEST_TO`, so a key alone can
 * never cause a test run to send mail to a real person. Two locks because the
 * failure mode of one lock is a suite that emails a customer.
 */
export const describeResend = makeGate('resend', ['RESEND_API_KEY', 'RESEND_TEST_TO']);
