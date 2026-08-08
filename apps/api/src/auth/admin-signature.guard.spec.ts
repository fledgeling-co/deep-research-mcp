import { UnauthorizedException, type ExecutionContext } from '@nestjs/common';
import { createHmac } from 'node:crypto';
import { AdminSignatureGuard } from './admin-signature.guard';

const SECRET = 'a-long-random-admin-api-secret-value';

function context(input: { rawBody?: Buffer; signature?: string }): ExecutionContext {
  const request = {
    headers: input.signature === undefined ? {} : { 'x-dossier-admin-signature': input.signature },
    rawBody: input.rawBody,
  };
  return {
    switchToHttp: () => ({ getRequest: () => request }),
  } as unknown as ExecutionContext;
}

const sign = (raw: Buffer, secret = SECRET) =>
  createHmac('sha256', secret).update(raw).digest('hex');

describe('AdminSignatureGuard', () => {
  const guard = new AdminSignatureGuard();
  const body = Buffer.from(JSON.stringify({ subject: { kind: 'account', id: 'acct_1' }, actor: 'ops@example.com' }));
  const previous = process.env.ADMIN_API_SECRET;

  beforeEach(() => {
    process.env.ADMIN_API_SECRET = SECRET;
  });

  afterAll(() => {
    if (previous === undefined) delete process.env.ADMIN_API_SECRET;
    else process.env.ADMIN_API_SECRET = previous;
  });

  it('admits a correctly signed call', () => {
    expect(guard.canActivate(context({ rawBody: body, signature: sign(body) }))).toBe(true);
  });

  it('refuses an unsigned call', () => {
    expect(() => guard.canActivate(context({ rawBody: body }))).toThrow(UnauthorizedException);
  });

  it('refuses a wrongly signed call', () => {
    const forged = sign(body, 'the-attackers-guess-at-the-secret');
    expect(() => guard.canActivate(context({ rawBody: body, signature: forged }))).toThrow(
      UnauthorizedException,
    );
  });

  it('refuses a signature over a different body', () => {
    // The whole point of signing raw bytes: a valid signature for one payload
    // must not authorise another. Suspending a different account, for instance.
    const other = Buffer.from(JSON.stringify({ subject: { kind: 'account', id: 'acct_2' } }));
    expect(() => guard.canActivate(context({ rawBody: body, signature: sign(other) }))).toThrow(
      UnauthorizedException,
    );
  });

  it('refuses a truncated signature rather than comparing a short buffer', () => {
    // `timingSafeEqual` throws on a length mismatch; the length check must come
    // first or an attacker turns a 401 into a 500.
    expect(() => guard.canActivate(context({ rawBody: body, signature: sign(body).slice(0, 10) }))).toThrow(
      UnauthorizedException,
    );
  });

  it('fails closed when the secret is unset', () => {
    delete process.env.ADMIN_API_SECRET;
    expect(() => guard.canActivate(context({ rawBody: body, signature: sign(body) }))).toThrow(
      UnauthorizedException,
    );
  });

  it('fails closed when the secret is present but empty', () => {
    // A committed `.env.example` key is commonly present-but-empty, which `??`
    // would let through as a real secret (CP §6.8).
    process.env.ADMIN_API_SECRET = '';
    expect(() => guard.canActivate(context({ rawBody: body, signature: sign(body, '') }))).toThrow(
      UnauthorizedException,
    );
  });

  it('does not accept the user-side internal secret', () => {
    // BP §9.5: distinct trust domains use distinct keys. INTERNAL_BILLING_SECRET
    // mints entitlements; this one suspends accounts. Neither confers the other.
    process.env.INTERNAL_BILLING_SECRET = 'the-billing-secret';
    expect(() =>
      guard.canActivate(context({ rawBody: body, signature: sign(body, 'the-billing-secret') })),
    ).toThrow(UnauthorizedException);
    delete process.env.INTERNAL_BILLING_SECRET;
  });

  it('treats a missing raw body as an empty one rather than throwing', () => {
    const empty = Buffer.from('');
    expect(guard.canActivate(context({ signature: sign(empty) }))).toBe(true);
  });
});
