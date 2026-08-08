import { describe, expect, it } from 'vitest';
import { NextRequest } from 'next/server';
import { clientIp, sameOrigin } from './http';

function request(headers: Record<string, string>): NextRequest {
  return new NextRequest('https://admin.dossier.test/', { headers });
}

describe('sameOrigin', () => {
  it('admits a same-origin browser request', () => {
    expect(
      sameOrigin(request({ origin: 'https://admin.dossier.test', host: 'admin.dossier.test' })),
    ).toBe(true);
  });

  it('rejects a cross-origin POST', () => {
    expect(
      sameOrigin(request({ origin: 'https://attacker.test', host: 'admin.dossier.test' })),
    ).toBe(false);
  });

  it('rejects a MISSING origin, unlike the web app', () => {
    // apps/web admits one because its device routes serve native clients that
    // send no Origin. This console has exactly one client and it is a browser,
    // so a request without an Origin has no business suspending an account.
    expect(sameOrigin(request({ host: 'admin.dossier.test' }))).toBe(false);
  });

  it('rejects a malformed origin rather than throwing', () => {
    expect(sameOrigin(request({ origin: 'not a url', host: 'admin.dossier.test' }))).toBe(false);
  });

  it('is not fooled by a host that is a prefix of the origin', () => {
    expect(
      sameOrigin(request({ origin: 'https://admin.dossier.test.attacker.test', host: 'admin.dossier.test' })),
    ).toBe(false);
  });
});

describe('clientIp', () => {
  it('takes the leftmost forwarded token — the client’s own claim', () => {
    expect(clientIp(request({ 'x-forwarded-for': '203.0.113.7, 10.0.0.1' }))).toBe('203.0.113.7');
  });

  it('falls back to x-real-ip', () => {
    expect(clientIp(request({ 'x-real-ip': '203.0.113.9' }))).toBe('203.0.113.9');
  });

  it('buckets an unheadered caller rather than exempting one', () => {
    // `unknown` is a real bucket. A caller sending no forwarding header must
    // share a limit with every other such caller, not bypass the limit.
    expect(clientIp(request({}))).toBe('unknown');
  });

  it('does not treat an empty header as an address', () => {
    expect(clientIp(request({ 'x-forwarded-for': '  ' }))).toBe('unknown');
  });
});
