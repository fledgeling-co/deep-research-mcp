import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import type { Entitlement, PurchaseOffer } from '@dossier/contract';
import { PricingClient, postForUrl } from './pricing-client';

/**
 * The pricing surface's three states, asserted against the markup a reader
 * actually receives.
 *
 * The state that matters here is the entitled one, which the mock draws in two
 * variants for one reason: only Stripe has a portal we can open. A control that
 * cannot do what its label says is worse than a sentence saying where to go, so
 * the App Store variant deliberately has no button.
 */

const entitlement: Entitlement = {
  planId: 'monthly',
  source: 'stripe',
  status: 'active',
  until: Date.UTC(2026, 8, 9),
  cancelAtPeriodEnd: false,
};

const render = (offer: PurchaseOffer): string =>
  renderToStaticMarkup(<PricingClient offer={offer} signedIn />);

const entitledOnStripe: PurchaseOffer = {
  kind: 'entitled',
  entitlement,
  manageAt: 'stripe-portal',
  note: 'One subscription covers every device on your fleet.',
};

const entitledOnApple: PurchaseOffer = {
  kind: 'manage-elsewhere',
  entitlement: { ...entitlement, source: 'apple' },
  manageAt: 'app-store-settings',
  note: 'Subscribed on the App Store. Manage it in your Apple account settings.',
};

const offering: PurchaseOffer = {
  kind: 'offer',
  plans: [
    {
      planId: 'monthly',
      label: 'Monthly',
      priceCents: 1200,
      price: '$12.00',
      crossPlatformNote: '$13.80 on the App Store',
    },
  ],
  freeTierNote: 'Running on your own Mac stays free.',
};

describe('the entitled state, subscribed on the web', () => {
  it('offers a way to reach the billing portal', () => {
    const html = render(entitledOnStripe);
    expect(html).toContain('Manage subscription');
    expect(html).toContain('Subscribed · monthly');
  });

  it('does not render a Subscribe button — there is nothing to sell', () => {
    expect(render(entitledOnStripe)).not.toContain('Subscribe<');
  });

  it('draws the control in ink, never the accent', () => {
    // DESIGN.md §2 allows one proof-red FILL per viewport and this surface
    // spends it on Subscribe. Managing something already bought is not an
    // upsell — the same argument the mock's credits gate makes for `See plans`.
    const html = render(entitledOnStripe);
    expect(html).toContain('btnGhost');
    expect(html).not.toContain('btnRed');
  });
});

describe('the entitled state, subscribed on the App Store', () => {
  it('says where the subscription lives instead of offering a control that cannot work', () => {
    const html = render(entitledOnApple);
    expect(html).toContain('Apple Account');
    expect(html).not.toContain('Manage subscription');
  });

  it('renders no button at all, rather than a disabled one', () => {
    expect(render(entitledOnApple)).not.toContain('<button');
  });
});

describe('the offer state', () => {
  it('keeps its one filled red moment on Subscribe', () => {
    const html = render(offering);
    expect(html).toContain('btnRed');
    expect(html).not.toContain('Manage subscription');
  });
});

/**
 * The seam both money paths on this page go through, and the ordering rule it
 * carries: read the body, branch on `res.ok`, never parse before checking the
 * status. A failing serverless endpoint answers with a non-JSON error page, and
 * parsing first throws an opaque error that discards the status (BP §9).
 */
describe('postForUrl', () => {
  const copy = { unauthorized: 'Sign in first.', failed: 'It did not work.' };

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('returns the URL the route answered with', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(JSON.stringify({ ok: true, url: 'https://stripe.test/s' })),
    );
    await expect(postForUrl('/api/billing/portal', copy)).resolves.toEqual({
      url: 'https://stripe.test/s',
      error: '',
    });
  });

  it('reads the API’s own refusal reason verbatim rather than replacing it', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(JSON.stringify({ ok: false, reason: 'Subscribed on the App Store.' })),
    );
    await expect(postForUrl('/api/billing/portal', copy)).resolves.toEqual({
      url: null,
      error: 'Subscribed on the App Store.',
    });
  });

  it('distinguishes a 401 from every other failure', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('nope', { status: 401 }));
    await expect(postForUrl('/api/billing/portal', copy)).resolves.toEqual({
      url: null,
      error: 'Sign in first.',
    });
  });

  it('survives a non-JSON error page instead of throwing on the parse', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response('<html>502 Bad Gateway</html>', { status: 502 }),
    );
    await expect(postForUrl('/api/billing/portal', copy)).resolves.toEqual({
      url: null,
      error: 'It did not work.',
    });
  });

  it('reports an unreachable server as one', async () => {
    vi.spyOn(globalThis, 'fetch').mockRejectedValue(new TypeError('fetch failed'));
    await expect(postForUrl('/api/billing/portal', copy)).resolves.toEqual({
      url: null,
      error: 'Could not reach the server. Try again.',
    });
  });

  it('sends the body it was given, and an empty object when given none', async () => {
    const spy = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(new Response(JSON.stringify({ ok: true, url: 'https://stripe.test/s' })));

    await postForUrl('/api/billing/checkout', copy, { planId: 'monthly' });
    expect(String((spy.mock.calls[0]?.[1] as RequestInit).body)).toBe('{"planId":"monthly"}');

    await postForUrl('/api/billing/portal', copy);
    expect(String((spy.mock.calls[1]?.[1] as RequestInit).body)).toBe('{}');
  });
});
