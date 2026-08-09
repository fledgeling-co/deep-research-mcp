import {
  StripeBillingPortal,
  assertAllowedReturnUrl,
  readCustomerId,
  unconfiguredPlans,
} from './billing.adapters';

/**
 * The open-redirect defence, tested on its own.
 *
 * An after-payment redirect is the worst place in a product to have one
 * (CP §4 A01), and the check is easy to mistake for the `@IsUrl` decorator on
 * the DTO — which proves only that the string parses.
 */
describe('assertAllowedReturnUrl', () => {
  const original = process.env.BILLING_RETURN_ORIGINS;

  beforeEach(() => {
    process.env.BILLING_RETURN_ORIGINS = 'https://app.dossier.test,https://dossier.local';
  });
  afterAll(() => {
    if (original === undefined) delete process.env.BILLING_RETURN_ORIGINS;
    else process.env.BILLING_RETURN_ORIGINS = original;
  });

  it('accepts an allowlisted origin', () => {
    expect(assertAllowedReturnUrl('https://app.dossier.test/pricing')).toBe(
      'https://app.dossier.test/pricing',
    );
  });

  it('refuses an origin that is not on the list', () => {
    expect(() => assertAllowedReturnUrl('https://evil.example/pricing')).toThrow(/not an allowed/);
  });

  /** `app.dossier.test.evil.example` starts with the allowed host as a string. */
  it('refuses a look-alike host rather than matching on a prefix', () => {
    expect(() => assertAllowedReturnUrl('https://app.dossier.test.evil.example/x')).toThrow(
      /not an allowed/,
    );
  });

  it('refuses a non-https scheme on an otherwise allowed host', () => {
    expect(() => assertAllowedReturnUrl('http://app.dossier.test/pricing')).toThrow(
      /not an allowed/,
    );
  });

  it('refuses a javascript: URL', () => {
    expect(() => assertAllowedReturnUrl('javascript:alert(1)')).toThrow();
  });

  /** Anything the caller appended is dropped, not echoed into a redirect target. */
  it('rebuilds the URL from its parts rather than echoing it', () => {
    expect(assertAllowedReturnUrl('https://app.dossier.test/pricing?next=//evil.example')).toBe(
      'https://app.dossier.test/pricing',
    );
    expect(assertAllowedReturnUrl('https://app.dossier.test/p#@evil.example')).toBe(
      'https://app.dossier.test/p',
    );
  });

  it('refuses everything when no origins are configured', () => {
    delete process.env.BILLING_RETURN_ORIGINS;
    expect(() => assertAllowedReturnUrl('https://app.dossier.test/pricing')).toThrow(
      /not an allowed/,
    );
  });
});

describe('unconfiguredPlans', () => {
  /**
   * A half-configured catalogue is a paywall whose Annual button does nothing —
   * invisible until a customer tries it, which is the worst way to find out.
   */
  it('names every plan with no Stripe price configured', () => {
    const before = { ...process.env };
    delete process.env.STRIPE_PRICE_MONTHLY;
    delete process.env.STRIPE_PRICE_QUARTERLY;
    delete process.env.STRIPE_PRICE_ANNUAL;
    expect(unconfiguredPlans()).toEqual(['monthly', 'quarterly', 'annual']);

    process.env.STRIPE_PRICE_MONTHLY = 'price_123';
    expect(unconfiguredPlans()).toEqual(['quarterly', 'annual']);
    process.env = before;
  });
});

describe('readCustomerId', () => {
  /**
   * Stripe returns `customer` as an id, or as the expanded object when the
   * caller asked for it. Reading only the string would break the portal the day
   * someone added `expand[]` to that request for an unrelated reason.
   */
  it('reads the id from either shape', () => {
    expect(readCustomerId({ customer: 'cus_123' })).toBe('cus_123');
    expect(readCustomerId({ customer: { id: 'cus_123', object: 'customer' } })).toBe('cus_123');
  });

  it('is null for anything that is not a customer, rather than a guess', () => {
    expect(readCustomerId({ customer: '' })).toBeNull();
    expect(readCustomerId({ customer: null })).toBeNull();
    expect(readCustomerId({ customer: 42 })).toBeNull();
    expect(readCustomerId({})).toBeNull();
    expect(readCustomerId(null)).toBeNull();
    expect(readCustomerId('cus_123')).toBeNull();
  });
});

describe('StripeBillingPortal', () => {
  const original = { ...process.env };
  let fetchMock: jest.SpyInstance;

  const answer = (body: unknown, ok = true): Response =>
    ({ ok, status: ok ? 200 : 402, json: () => Promise.resolve(body) }) as unknown as Response;

  beforeEach(() => {
    process.env.STRIPE_SECRET_KEY = 'sk_test_123';
    process.env.BILLING_RETURN_ORIGINS = 'https://app.dossier.test';
    fetchMock = jest.spyOn(globalThis, 'fetch');
  });

  afterEach(() => {
    fetchMock.mockRestore();
    process.env = { ...original };
  });

  it('reads the subscription for its customer, then opens the portal for that customer', async () => {
    fetchMock
      .mockResolvedValueOnce(answer({ id: 'sub_1', customer: 'cus_123' }))
      .mockResolvedValueOnce(answer({ url: 'https://billing.stripe.com/p/session/xyz' }));

    const session = await new StripeBillingPortal().create({
      subscriptionId: 'sub_1',
      returnUrl: 'https://app.dossier.test/pricing',
    });

    expect(session.url).toBe('https://billing.stripe.com/p/session/xyz');
    expect(fetchMock.mock.calls[0]?.[0]).toBe('https://api.stripe.com/v1/subscriptions/sub_1');
    expect(fetchMock.mock.calls[1]?.[0]).toBe('https://api.stripe.com/v1/billing_portal/sessions');
    const body = fetchMock.mock.calls[1]?.[1]?.body as URLSearchParams;
    expect(body.get('customer')).toBe('cus_123');
    expect(body.get('return_url')).toBe('https://app.dossier.test/pricing');
  });

  it('refuses a return URL off the allowlist BEFORE it talks to Stripe', async () => {
    // The order is the property: an open redirect that is only caught after the
    // portal session exists is an open redirect with a session attached.
    await expect(
      new StripeBillingPortal().create({
        subscriptionId: 'sub_1',
        returnUrl: 'https://evil.example/pricing',
      }),
    ).rejects.toThrow(/not an allowed/);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('refuses when Stripe is not configured, rather than calling it without a key', async () => {
    delete process.env.STRIPE_SECRET_KEY;
    await expect(
      new StripeBillingPortal().create({
        subscriptionId: 'sub_1',
        returnUrl: 'https://app.dossier.test/pricing',
      }),
    ).rejects.toThrow(/not configured/);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('throws rather than returning a non-https URL', async () => {
    fetchMock
      .mockResolvedValueOnce(answer({ customer: 'cus_123' }))
      .mockResolvedValueOnce(answer({ url: 'http://billing.stripe.com/p/session/xyz' }));

    await expect(
      new StripeBillingPortal().create({
        subscriptionId: 'sub_1',
        returnUrl: 'https://app.dossier.test/pricing',
      }),
    ).rejects.toThrow(/no billing portal URL/);
  });

  it('stops at the first call when the subscription cannot be read', async () => {
    fetchMock.mockResolvedValueOnce(answer({ error: 'no such subscription' }, false));

    await expect(
      new StripeBillingPortal().create({
        subscriptionId: 'sub_gone',
        returnUrl: 'https://app.dossier.test/pricing',
      }),
    ).rejects.toThrow(/Could not open the billing portal/);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
