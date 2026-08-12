import 'server-only';
import { createHmac } from 'node:crypto';
import { fleetLinkStandingSchema, type FleetLinkStanding } from '@dossier/contract';
import { getSession } from '@/lib/auth-server';
import { resolveBrowserOwner } from '@/lib/devices';

/**
 * The signed web → api billing hop, in one place.
 *
 * `/api/billing/checkout` wrote this inline and `DOS-fleet-account-link` needed
 * it twice more, which is the point at which a third copy of "sign the exact
 * bytes you send" becomes a third place for it to drift. The rule it carries is
 * small and easy to get subtly wrong: the HMAC covers the **raw body string**
 * rather than a re-serialisation, because two JSON encoders order keys
 * differently and a signature over a re-serialisation fails intermittently
 * (CP §4 A08).
 *
 * Returns `null` when the hop is not configured or the API refused, so the
 * caller decides what that means for its own surface — a 503 on a write, a quiet
 * nothing on a read. Typed `unknown` rather than `unknown | null` because the
 * union collapses: the null is in the contract above, not in the type.
 */
export async function signedBillingHop(
  path: 'link' | 'link/status' | 'link/release',
  payload: { fleetId: string; accountId: string },
): Promise<unknown> {
  const apiUrl = process.env.API_INTERNAL_URL;
  const secret = process.env.INTERNAL_BILLING_SECRET;
  if (apiUrl === undefined || secret === undefined) return null;

  const body = JSON.stringify(payload);
  const response = await fetch(`${apiUrl.replace(/\/$/, '')}/v1/billing/${path}`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-dossier-signature': createHmac('sha256', secret).update(body).digest('hex'),
    },
    body,
    // CP §6.12: every outbound server-to-server fetch sets an explicit timeout,
    // so a hung API cannot stall a page render.
    signal: AbortSignal.timeout(10_000),
  });

  if (!response.ok) return null;
  return (await response.json()) as unknown;
}

/**
 * Where this browser's fleet stands relative to the signed-in account, with the
 * date the account's own tenancy began when it is the holder.
 *
 * A read, and it must stay one: `/claim` renders this on every visit, and a page
 * that attached a fleet as a side effect of being looked at would make the
 * "already held by another account" refusal unreachable by turning every first
 * look into a claim.
 *
 * `null` means "we cannot say", and every way of not knowing collapses into it
 * deliberately — not signed in, not paired, billing unconfigured, the API down.
 * The panel renders nothing at all for `null`, because a claim page whose whole
 * job is reports must not become an error page about billing.
 *
 * Parsed with `fleetLinkStandingSchema` rather than trusted: the union is
 * `.strict()` per member, so an upstream that started sending a `linkedAt` on
 * `owned-elsewhere` would fail to parse here and collapse to `null` rather than
 * rendering a stranger's date. The disclosure rule is enforced at both ends of
 * the hop, which is what makes it a boundary rather than an agreement.
 */
export async function readFleetLinkStanding(): Promise<FleetLinkStanding | null> {
  const session = await getSession();
  if (session === null) return null;

  const resolved = await resolveBrowserOwner();
  if (!resolved.ok) return null;

  try {
    const answered = await signedBillingHop('link/status', {
      fleetId: resolved.owner.fleetId,
      accountId: session.userId,
    });
    if (answered === null || typeof answered !== 'object') return null;
    const standing = fleetLinkStandingSchema.safeParse(answered);
    return standing.success ? standing.data : null;
  } catch {
    // A billing read is not worth a 500 on the reports page.
    return null;
  }
}
