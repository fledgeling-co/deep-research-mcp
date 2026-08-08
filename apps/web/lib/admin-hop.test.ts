import { afterEach, describe, expect, it } from 'vitest';
import { createHmac } from 'node:crypto';
import { verifyAdminSignature } from './admin-hop';

const SECRET = 'a-long-random-admin-web-secret-value';
const BODY = JSON.stringify({ email: 'user@example.com', actor: 'ops@example.com' });

const sign = (raw: string, secret = SECRET) =>
  createHmac('sha256', secret).update(raw).digest('hex');

describe('verifyAdminSignature', () => {
  afterEach(() => {
    delete process.env.ADMIN_WEB_SECRET;
    delete process.env.INTERNAL_NOTIFY_SECRET;
  });

  it('accepts a correctly signed body', () => {
    process.env.ADMIN_WEB_SECRET = SECRET;
    expect(verifyAdminSignature(BODY, sign(BODY))).toBe(true);
  });

  it('rejects a signature over a different body', () => {
    // The account being looked up is IN the body. A signature that authorised
    // one lookup must not authorise another.
    process.env.ADMIN_WEB_SECRET = SECRET;
    const other = JSON.stringify({ email: 'someone.else@example.com', actor: 'ops@example.com' });
    expect(verifyAdminSignature(BODY, sign(other))).toBe(false);
  });

  it('rejects a signature made with the wrong secret', () => {
    process.env.ADMIN_WEB_SECRET = SECRET;
    expect(verifyAdminSignature(BODY, sign(BODY, 'a-guess'))).toBe(false);
  });

  it('does not accept the notice secret', () => {
    // BP §9.5. INTERNAL_NOTIFY_SECRET sends email; this one reads the account
    // directory. Neither confers the other.
    process.env.ADMIN_WEB_SECRET = SECRET;
    process.env.INTERNAL_NOTIFY_SECRET = 'the-notify-secret';
    expect(verifyAdminSignature(BODY, sign(BODY, 'the-notify-secret'))).toBe(false);
  });

  it('fails closed when the secret is unset', () => {
    expect(verifyAdminSignature(BODY, sign(BODY))).toBe(false);
  });

  it('fails closed when the secret is present but empty', () => {
    // A committed .env.example key is commonly present-but-empty (CP §6.8).
    process.env.ADMIN_WEB_SECRET = '';
    expect(verifyAdminSignature(BODY, sign(BODY, ''))).toBe(false);
  });

  it('rejects a truncated signature rather than throwing', () => {
    // `timingSafeEqual` throws on a length mismatch; the length check must come
    // first or an attacker turns a 401 into a 500.
    process.env.ADMIN_WEB_SECRET = SECRET;
    expect(() => verifyAdminSignature(BODY, sign(BODY).slice(0, 8))).not.toThrow();
    expect(verifyAdminSignature(BODY, sign(BODY).slice(0, 8))).toBe(false);
  });
});
