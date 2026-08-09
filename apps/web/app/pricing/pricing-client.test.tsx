import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import type { Entitlement, PurchaseOffer } from '@dossier/contract';
import { PricingClient } from './pricing-client';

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
