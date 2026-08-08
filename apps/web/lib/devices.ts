import 'server-only';
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { db } from './db';
import { DeviceModel } from './models';
import { redis } from './redis';

// The anonymous owner axis for reports (spec A1). A device self-registers with
// no account, gets an opaque public id and a secret it is shown exactly once,
// and thereafter authenticates with `Authorization: Bearer <publicId>.<secret>`.
//
// Deliberately narrow. Pairing, fleet membership, reachability and device
// naming are DOS-pairing's, and that item should EXTEND this record rather than
// mint a second device id — two independent device tables is the failure mode
// this comment exists to prevent.

const PUBLIC_ID_BYTES = 16; // → 22 base64url chars, 128 bits
const SECRET_BYTES = 32; // → 43 base64url chars, 256 bits
const CREDENTIAL_PATTERN = /^([A-Za-z0-9_-]{22})\.([A-Za-z0-9_-]{43})$/;

/** Registrations per IP per hour. Defence in depth — see `registrationAllowed`. */
const REGISTRATIONS_PER_IP_PER_HOUR = 10;
/** Upload tokens per device per hour. This one is the real guard on Blob spend. */
const UPLOAD_TOKENS_PER_DEVICE_PER_HOUR = 60;

function jwtSecret(): string {
  const s = process.env.JWT_SECRET;
  // Fail closed. An HMAC keyed on '' would still "work" and would make every
  // device secret forgeable by anyone who knows the construction (CP §6.8).
  if (!s) throw new Error('JWT_SECRET is not set');
  return s;
}

/** Mirrors auth-server.ts's `hashToken`: a device secret is stored only as an HMAC. */
function hashSecret(secret: string): string {
  return createHmac('sha256', jwtSecret()).update(secret).digest('hex');
}

export type RegisteredDevice = {
  /** Safe to persist client-side and to send on every request. */
  deviceId: string;
  /** Returned once, at registration, and never retrievable again. */
  deviceSecret: string;
};

export async function registerDevice(): Promise<RegisteredDevice> {
  await db();
  const publicId = randomBytes(PUBLIC_ID_BYTES).toString('base64url');
  const secret = randomBytes(SECRET_BYTES).toString('base64url');
  await DeviceModel.create({ publicId, secretHash: hashSecret(secret) });
  return { deviceId: publicId, deviceSecret: secret };
}

export type AuthenticatedDevice = {
  /** Mongo `_id`, the foreign key reports are stored against. */
  id: string;
  publicId: string;
  claimedByUserId: string | null;
};

/**
 * Resolve `Authorization: Bearer <publicId>.<secret>` to a device, or null.
 *
 * Returns null for every failure — unknown device, malformed credential, wrong
 * secret — and every caller answers one generic 401. Distinguishing "no such
 * device" from "wrong secret" would turn this into an id-enumeration oracle
 * (CP §4 A07).
 */
export async function authenticateDevice(req: Request): Promise<AuthenticatedDevice | null> {
  const header = req.headers.get('authorization');
  if (!header?.startsWith('Bearer ')) return null;

  const match = CREDENTIAL_PATTERN.exec(header.slice('Bearer '.length).trim());
  if (!match) return null;
  const [, publicId, secret] = match;
  if (!publicId || !secret) return null;

  await db();
  const device = await DeviceModel.findOne({ publicId })
    .select('+secretHash')
    .lean<{ _id: unknown; publicId: string; secretHash: string; claimedByUserId?: unknown } | null>();
  if (!device) return null;

  const expected = Buffer.from(device.secretHash, 'utf8');
  const candidate = Buffer.from(hashSecret(secret), 'utf8');
  // Length check first: timingSafeEqual throws on a length mismatch (CP §4 A02).
  if (expected.length !== candidate.length || !timingSafeEqual(expected, candidate)) return null;

  // Fire-and-forget: a failed liveness touch must not fail the request.
  void DeviceModel.updateOne({ publicId }, { $set: { lastSeenAt: new Date() } }).catch(() => undefined);

  return {
    id: String(device._id),
    publicId: device.publicId,
    claimedByUserId: device.claimedByUserId ? String(device.claimedByUserId) : null,
  };
}

/** Record that a device's reports now belong to a signed-in account (spec A6). */
export async function markDeviceClaimed(publicId: string, userId: string): Promise<void> {
  await db();
  await DeviceModel.updateOne({ publicId }, { $set: { claimedByUserId: userId } });
}

/**
 * Leftmost `x-forwarded-for` token.
 *
 * CP §6.4: this header is attacker-controlled anywhere that is not behind
 * Vercel's edge, so an IP limit built on it is defence in depth and never the
 * only guard on a path that costs money. Here the paths that cost money (Blob
 * writes) sit behind a device credential and their own per-device limit; this
 * one only slows bulk creation of empty device records.
 */
export function clientIp(req: Request): string {
  const forwarded = req.headers.get('x-forwarded-for');
  const first = forwarded?.split(',')[0]?.trim();
  return first && first.length > 0 ? first : 'unknown';
}

async function underLimit(key: string, ceiling: number, windowSeconds: number): Promise<boolean> {
  const n = await redis().incr(key);
  if (n === 1) await redis().expire(key, windowSeconds);
  return n <= ceiling;
}

export function registrationAllowed(ip: string): Promise<boolean> {
  return underLimit(`device:register:${ip}`, REGISTRATIONS_PER_IP_PER_HOUR, 3600);
}

export function uploadTokenAllowed(publicId: string): Promise<boolean> {
  return underLimit(
    `device:upload-token:${publicId}`,
    UPLOAD_TOKENS_PER_DEVICE_PER_HOUR,
    3600,
  );
}
