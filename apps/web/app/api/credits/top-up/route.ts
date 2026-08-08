import { NextResponse, type NextRequest } from 'next/server';
import { isTopUpAmount } from '@dossier/contract';
import { creditsApi, CreditsApiError } from '@/lib/credits';
import { readCredential } from '@/lib/fleet';

export const runtime = 'nodejs';

/**
 * Start a top-up. **This route grants nothing.**
 *
 * It forwards an offered amount to the API, which asks the payment provider for
 * a checkout and returns either a handoff or a stated refusal. A balance rises
 * only when a verified payment reaches `CreditsService.grantFromPayment`, which
 * nothing here can reach.
 *
 * Three things run before any of that, in order (CP §6.1): the `Origin === Host`
 * check, the credential, and the parse. Auth before body parsing, because
 * `formData()` materialises the payload in memory before it returns.
 */
export async function POST(request: NextRequest): Promise<NextResponse> {
  // Route Handlers have no built-in CSRF protection, and this one is reached by
  // a plain form POST — so `sameSite: strict` on the cookie is the belt and the
  // origin check is the braces (CP §3, §6.2).
  const origin = request.headers.get('origin');
  const host = request.headers.get('host');
  if (origin !== null && host !== null && new URL(origin).host !== host) {
    return NextResponse.json({ error: 'Bad origin' }, { status: 403 });
  }

  const credential = await readCredential();
  if (credential === null) {
    return NextResponse.json({ error: 'Pair a device first' }, { status: 401 });
  }

  const form = await request.formData();
  const cents = Number(form.get('cents'));
  // Only an amount the UI actually offered. An arbitrary integer is a price no
  // screen showed, and a checkout for it is a charge the user did not agree to.
  if (!Number.isInteger(cents) || !isTopUpAmount(cents)) {
    return NextResponse.json({ error: 'That is not an offered amount' }, { status: 400 });
  }

  try {
    const handoff = await creditsApi.startTopUp(credential, cents);
    if (!handoff.ok) {
      // A refusal is the correct outcome of a correct request — no payment
      // provider is wired yet — so the sentence goes back to the page rather
      // than being flattened into a status code the UI would have to caption.
      return NextResponse.redirect(
        new URL(`/budgets?topup=${encodeURIComponent(handoff.message)}`, request.url),
        303,
      );
    }
    return NextResponse.redirect(handoff.checkoutUrl, 303);
  } catch (error: unknown) {
    const status = error instanceof CreditsApiError ? error.status : 502;
    // Not swallowed silently (CP §1): the breadcrumb is what makes a
    // permanently broken top-up visible to whoever is on call.
    console.warn('top-up could not be started', { status });
    return NextResponse.json({ error: 'Credits are unavailable right now' }, { status: 502 });
  }
}
