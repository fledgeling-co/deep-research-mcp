import 'server-only';
import { headers } from 'next/headers';

/**
 * `Origin === Host`, for a Server Action.
 *
 * Lives here rather than beside the actions because **every export from a
 * `'use server'` file is a callable POST endpoint**. A helper exported from one
 * is a public endpoint nobody meant to publish, which is the same class of
 * mistake CP §3 warns about for the actions themselves.
 *
 * Next's framework CSRF check covers the common deployment; this is the
 * explicit belt-and-braces CP §6.2 asks for on every state-mutating
 * cookie-authenticated request. A missing `Origin` is rejected — this console
 * has exactly one client and it is a browser.
 */
export async function actionSameOrigin(): Promise<boolean> {
  const header = await headers();
  const origin = header.get('origin');
  const host = header.get('host');
  if (origin === null || host === null) return false;
  try {
    return new URL(origin).host === host;
  } catch {
    return false;
  }
}
