import { assertAllowedReturnUrl, unconfiguredPlans } from './billing.adapters';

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
