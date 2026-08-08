import 'server-only';
import { cookies } from 'next/headers';
import { SignJWT, jwtVerify } from 'jose';
import { createHmac, randomInt, timingSafeEqual } from 'node:crypto';
import { Resend } from 'resend';
import { redis } from './redis';

// Distinct trust domain (BP §9.5): ADMIN_JWT_SECRET + a different audience — a
// user-side key compromise must not mint admin tokens. Admin access is an
// explicit email allowlist (ADMIN_EMAILS, comma-separated).
const ALGORITHM = 'HS256';
const ISSUER = 'dossier';
const AUDIENCE = 'dossier-admin';
const COOKIE = 'admin_session';
const TTL_S = 60 * 60 * 12; // 12h — admin sessions stay short; no refresh path

/** Per-email, so an attacker cannot spend an admin's whole quota by guessing one address. */
const CODES_PER_EMAIL_PER_HOUR = 3;
/**
 * Per-IP, and this is the PRIMARY bucket.
 *
 * CP §6.1 names the exact failure the per-email limit has on its own: anyone
 * who knows an admin's address can burn that admin's three requests an hour and
 * lock them out from anywhere. Partitioning by IP first is what stops a global
 * or per-account counter becoming a denial of service against the operator.
 *
 * Higher than the email bucket because one office NAT is one address and two
 * admins signing in on a Monday morning is not an attack.
 */
const CODES_PER_IP_PER_HOUR = 10;
const VERIFY_ATTEMPTS_PER_CODE = 5;
const VERIFY_ATTEMPTS_PER_IP_PER_10_MIN = 20;

function secret(): Uint8Array {
  const s = process.env.ADMIN_JWT_SECRET;
  if (!s) throw new Error('ADMIN_JWT_SECRET is not set');
  return new TextEncoder().encode(s);
}
const hash = (v: string) => createHmac('sha256', process.env.ADMIN_JWT_SECRET ?? '').update(v).digest('hex');

/** An IP is never a raw key — it is hashed, as CP §6.11 requires of any identifier. */
const ipKey = (ip: string) => hash(`ip:${ip}`).slice(0, 32);

export function adminEmails(): string[] {
  return (process.env.ADMIN_EMAILS ?? '')
    .split(',')
    .map((e) => e.trim().toLowerCase())
    .filter(Boolean);
}

export function isAdminEmail(email: string): boolean {
  return adminEmails().includes(email.trim().toLowerCase());
}

/**
 * Fail loudly at boot rather than quietly at sign-in.
 *
 * An empty `ADMIN_EMAILS` is a console nobody can reach — the safe direction,
 * but it currently presents as "the code never arrived", which an operator will
 * spend an afternoon debugging as an email problem. BP §13 and CP §6.8: env is
 * validated once, centrally, and a security-sensitive value fails closed with a
 * message that says which key is wrong.
 */
export function assertAdminConfig(): void {
  const missing: string[] = [];
  if (!process.env.ADMIN_JWT_SECRET) missing.push('ADMIN_JWT_SECRET');
  if (adminEmails().length === 0) missing.push('ADMIN_EMAILS');
  if (missing.length > 0) {
    throw new Error(`Admin console is not configured: ${missing.join(', ')} unset or empty`);
  }
}

/**
 * Count against a bucket and set its TTL in ONE operation.
 *
 * `INCR` then a conditional `EXPIRE` strands a TTL-less key whenever the
 * process dies between the two, and a TTL-less sign-in counter locks an admin
 * out permanently (CP §6.11). The TTL is re-asserted whenever the key comes
 * back without one, so an already-stranded key heals itself.
 */
async function overLimit(key: string, limit: number, windowSeconds: number): Promise<boolean> {
  const client = redis();
  const count = await client.incr(key);
  if (count === 1) {
    await client.expire(key, windowSeconds);
  } else if ((await client.ttl(key)) < 0) {
    await client.expire(key, windowSeconds);
  }
  return count > limit;
}

export async function requestAdminCode(email: string, ip: string): Promise<void> {
  // The IP bucket is counted for EVERY caller, allowlisted or not. Incrementing
  // only on one branch is the enumeration oracle CP §6.1 names: four probes
  // would then distinguish a 429 from a 200 and reveal which addresses are
  // admins.
  const ipOver = await overLimit(`admin:rate:ip:${ipKey(ip)}`, CODES_PER_IP_PER_HOUR, 3600);
  const emailOver = await overLimit(`admin:rate:${email}`, CODES_PER_EMAIL_PER_HOUR, 3600);
  if (!isAdminEmail(email)) return; // same response either way — no existence leak
  if (ipOver || emailOver) return;

  const code = String(randomInt(100000, 1000000));
  await redis().set(`admin:code:${email}`, hash(code), 'EX', 600);
  const key = process.env.RESEND_API_KEY;
  if (!key) throw new Error('RESEND_API_KEY is not set');
  await new Resend(key).emails.send({
    from: process.env.RESEND_FROM_EMAIL ?? 'Dossier <onboarding@resend.dev>',
    to: email,
    subject: `${code} is your Dossier admin code`,
    text: `Your Dossier admin sign-in code is ${code}. It expires in 10 minutes.`,
  });
}

export async function verifyAdminCode(email: string, code: string, ip: string): Promise<boolean> {
  // Counted first and for every caller, for the same reason as above: a
  // rate-limit that only fires on the allowlisted branch is an oracle.
  const ipOver = await overLimit(
    `admin:attempts:ip:${ipKey(ip)}`,
    VERIFY_ATTEMPTS_PER_IP_PER_10_MIN,
    600,
  );
  if (!isAdminEmail(email)) return false;
  const attempts = await overLimit(`admin:attempts:${email}`, VERIFY_ATTEMPTS_PER_CODE, 600);
  if (ipOver || attempts) return false;

  const stored = await redis().get(`admin:code:${email}`);
  if (!stored) return false;
  const candidate = hash(code);
  const ok = stored.length === candidate.length && timingSafeEqual(Buffer.from(stored), Buffer.from(candidate));
  if (ok) {
    await redis().del(`admin:code:${email}`, `admin:attempts:${email}`);
    const jar = await cookies();
    const token = await new SignJWT({ email })
      .setProtectedHeader({ alg: ALGORITHM })
      .setSubject(email)
      .setIssuer(ISSUER)
      .setAudience(AUDIENCE)
      .setIssuedAt()
      .setExpirationTime(`${TTL_S}s`)
      .sign(secret());
    jar.set(COOKIE, token, { httpOnly: true, secure: process.env.NODE_ENV === 'production', sameSite: 'strict', path: '/', maxAge: TTL_S });
  }
  return ok;
}

/**
 * Verify a token AND re-check the allowlist.
 *
 * The allowlist check is the part that was missing, and it is the difference
 * between the brief's third criterion holding and appearing to hold. A signed
 * token lives twelve hours; without this, removing somebody from `ADMIN_EMAILS`
 * — because they left, or because their laptop was taken — leaves them with
 * full access until it expires, and the only remedy is rotating
 * `ADMIN_JWT_SECRET` and signing everybody else out.
 *
 * With it, revocation is a config change that takes effect on the next request.
 * The cost is reading one env var per session read, which is free.
 */
export async function getAdminSession(): Promise<{ email: string } | null> {
  const token = (await cookies()).get(COOKIE)?.value;
  if (!token) return null;
  try {
    const { payload } = await jwtVerify(token, secret(), { algorithms: [ALGORITHM], issuer: ISSUER, audience: AUDIENCE });
    const email = typeof payload.sub === 'string' ? payload.sub : null;
    if (email === null) return null;
    if (!isAdminEmail(email)) return null;
    return { email };
  } catch {
    return null;
  }
}

/**
 * The session, or a thrown refusal.
 *
 * Every page and every Server Action calls this rather than `getAdminSession`
 * and a hand-written check, so "authenticate, then act" cannot be half-applied
 * to a new surface. `proxy.ts` is defence in depth on top of it, not instead of
 * it — a matcher change or a refactor can silently remove proxy coverage
 * (CP §3).
 */
export async function requireAdmin(): Promise<{ email: string }> {
  const session = await getAdminSession();
  if (session === null) throw new AdminUnauthorised();
  return session;
}

export class AdminUnauthorised extends Error {
  constructor() {
    super('Not signed in as an admin');
    this.name = 'AdminUnauthorised';
  }
}

export async function clearAdminSession(): Promise<void> {
  (await cookies()).delete(COOKIE);
}
