import { afterEach, describe, expect, it, vi } from 'vitest';
import { SignJWT } from 'jose';

/**
 * The trust boundary's two pure halves: who is on the allowlist, and whether a
 * token still buys access.
 *
 * `next/headers` is mocked because `cookies()` needs a request scope that does
 * not exist under vitest. Everything else is real — a genuinely signed JWT, the
 * real verifier, the real allowlist read. What is asserted is the property the
 * brief turns on, not that a function was called.
 */

const jar = { value: undefined as string | undefined };

vi.mock('next/headers', () => ({
  cookies: () =>
    Promise.resolve({
      get: (name: string) => (name === 'admin_session' && jar.value !== undefined ? { value: jar.value } : undefined),
      set: () => undefined,
      delete: () => undefined,
    }),
}));

const SECRET = 'an-admin-jwt-secret-long-enough-to-be-one';

async function signAdminToken(input: {
  sub: string;
  audience?: string;
  secret?: string;
  expiresIn?: string;
}): Promise<string> {
  return new SignJWT({ email: input.sub })
    .setProtectedHeader({ alg: 'HS256' })
    .setSubject(input.sub)
    .setIssuer('dossier')
    .setAudience(input.audience ?? 'dossier-admin')
    .setIssuedAt()
    .setExpirationTime(input.expiresIn ?? '12h')
    .sign(new TextEncoder().encode(input.secret ?? SECRET));
}

async function load() {
  return import('./auth-admin');
}

afterEach(() => {
  jar.value = undefined;
  delete process.env.ADMIN_EMAILS;
  delete process.env.ADMIN_JWT_SECRET;
  vi.resetModules();
});

describe('the allowlist', () => {
  it('is case- and whitespace-insensitive, because a config file is typed by hand', async () => {
    process.env.ADMIN_EMAILS = ' Ops@Example.com , second@example.com ';
    const { isAdminEmail } = await load();
    expect(isAdminEmail('ops@example.com')).toBe(true);
    expect(isAdminEmail('  OPS@EXAMPLE.COM ')).toBe(true);
    expect(isAdminEmail('second@example.com')).toBe(true);
  });

  it('admits nobody when it is unset', async () => {
    const { isAdminEmail } = await load();
    expect(isAdminEmail('ops@example.com')).toBe(false);
  });

  it('does not admit a substring or a lookalike domain', async () => {
    process.env.ADMIN_EMAILS = 'ops@example.com';
    const { isAdminEmail } = await load();
    expect(isAdminEmail('ops@example.com.attacker.test')).toBe(false);
    expect(isAdminEmail('notops@example.com')).toBe(false);
  });
});

describe('assertAdminConfig', () => {
  it('names every key that is missing, at boot rather than at sign-in', async () => {
    const { assertAdminConfig } = await load();
    expect(() => assertAdminConfig()).toThrow(/ADMIN_JWT_SECRET.*ADMIN_EMAILS/);
  });

  it('treats an empty allowlist as unconfigured, not as a locked door', async () => {
    process.env.ADMIN_JWT_SECRET = SECRET;
    process.env.ADMIN_EMAILS = '  ,  ';
    const { assertAdminConfig } = await load();
    expect(() => assertAdminConfig()).toThrow(/ADMIN_EMAILS/);
  });

  it('passes when both are set', async () => {
    process.env.ADMIN_JWT_SECRET = SECRET;
    process.env.ADMIN_EMAILS = 'ops@example.com';
    const { assertAdminConfig } = await load();
    expect(() => assertAdminConfig()).not.toThrow();
  });
});

describe('getAdminSession', () => {
  it('accepts a valid token from an allowlisted address', async () => {
    process.env.ADMIN_JWT_SECRET = SECRET;
    process.env.ADMIN_EMAILS = 'ops@example.com';
    jar.value = await signAdminToken({ sub: 'ops@example.com' });
    const { getAdminSession } = await load();
    expect(await getAdminSession()).toEqual({ email: 'ops@example.com' });
  });

  it('REVOKES on removal from the allowlist, without rotating any secret', async () => {
    // The gap this closes: a signed token lives twelve hours, so before this
    // check, removing somebody from ADMIN_EMAILS — because they left, or
    // because their laptop was taken — left them with full access until it
    // expired, and the only remedy was rotating ADMIN_JWT_SECRET and signing
    // everybody else out.
    process.env.ADMIN_JWT_SECRET = SECRET;
    process.env.ADMIN_EMAILS = 'ops@example.com';
    jar.value = await signAdminToken({ sub: 'ops@example.com' });

    process.env.ADMIN_EMAILS = 'someone.else@example.com';
    const { getAdminSession } = await load();
    expect(await getAdminSession()).toBeNull();
  });

  it('rejects a token minted for the user-side audience', async () => {
    // BP §9.5: audience pinning is what stops a web session becoming an admin
    // session even if the two ever shared a key.
    process.env.ADMIN_JWT_SECRET = SECRET;
    process.env.ADMIN_EMAILS = 'ops@example.com';
    jar.value = await signAdminToken({ sub: 'ops@example.com', audience: 'dossier-web' });
    const { getAdminSession } = await load();
    expect(await getAdminSession()).toBeNull();
  });

  it('rejects a token signed with a different secret', async () => {
    process.env.ADMIN_JWT_SECRET = SECRET;
    process.env.ADMIN_EMAILS = 'ops@example.com';
    jar.value = await signAdminToken({ sub: 'ops@example.com', secret: 'the-user-side-jwt-secret' });
    const { getAdminSession } = await load();
    expect(await getAdminSession()).toBeNull();
  });

  it('rejects an expired token', async () => {
    process.env.ADMIN_JWT_SECRET = SECRET;
    process.env.ADMIN_EMAILS = 'ops@example.com';
    jar.value = await signAdminToken({ sub: 'ops@example.com', expiresIn: '-1s' });
    const { getAdminSession } = await load();
    expect(await getAdminSession()).toBeNull();
  });

  it('returns null with no cookie rather than throwing', async () => {
    process.env.ADMIN_JWT_SECRET = SECRET;
    process.env.ADMIN_EMAILS = 'ops@example.com';
    const { getAdminSession } = await load();
    expect(await getAdminSession()).toBeNull();
  });

  it('treats a junk cookie as unauthenticated, not as a 500', async () => {
    // CP §6.1: verify a malformed cookie is unauthenticated rather than an
    // error — an exception here would turn every stale tab into a 500.
    process.env.ADMIN_JWT_SECRET = SECRET;
    process.env.ADMIN_EMAILS = 'ops@example.com';
    jar.value = 'not-a-jwt';
    const { getAdminSession } = await load();
    expect(await getAdminSession()).toBeNull();
  });

  it('requireAdmin throws rather than returning null, so a page cannot forget to check', async () => {
    process.env.ADMIN_JWT_SECRET = SECRET;
    process.env.ADMIN_EMAILS = 'ops@example.com';
    const { requireAdmin, AdminUnauthorised } = await load();
    await expect(requireAdmin()).rejects.toBeInstanceOf(AdminUnauthorised);
  });
});
