/**
 * The wire shapes, and the QR payload.
 *
 * One protocol, two transports (spec §3.1): the LAN transport talks to the Mac
 * that will run the job, the cloud transport talks to `apps/api`. Both carry
 * these shapes, so the free path and the subscribed path cannot drift.
 */

import { z } from 'zod';
import {
  cloudEntrySchema,
  deviceNameSchema,
  DEVICE_KINDS,
  deviceSchema,
  fleetSchema,
} from './device';
import { PAIRING_CODE_LENGTH, normalisePairingCode } from './pairing-code';

const codeField = z
  .string()
  .max(64)
  .transform(normalisePairingCode)
  .refine((c) => c.length === PAIRING_CODE_LENGTH, 'That is not a nine-character pairing code');

// ── issue ────────────────────────────────────────────────────────────────────

export const issueCodeRequestSchema = z
  .object({
    /** Which transport the QR should point the scanner at. */
    transport: z.enum(['lan', 'cloud']).default('cloud'),
    /** `host:port` the issuing Mac is serving on. LAN transport only. */
    lanHost: z.string().max(255).optional(),
  })
  .strict();
export type IssueCodeRequest = z.infer<typeof issueCodeRequestSchema>;

export const issuedCodeSchema = z.object({
  /** Opaque handle for polling this code's state. Never the code itself. */
  codeId: z.string().max(64),
  /** The nine characters, unformatted. The client formats for display. */
  code: z.string().length(PAIRING_CODE_LENGTH),
  issuedAt: z.number().int(),
  expiresAt: z.number().int(),
  /** What the QR encodes. */
  uri: z.string().max(512),
});
export type IssuedCode = z.infer<typeof issuedCodeSchema>;

export const codeStateResponseSchema = z.object({
  codeId: z.string().max(64),
  state: z.enum(['live', 'expired', 'spent']),
  issuedAt: z.number().int(),
  expiresAt: z.number().int(),
  now: z.number().int(),
});
export type CodeStateResponse = z.infer<typeof codeStateResponseSchema>;

// ── redeem ───────────────────────────────────────────────────────────────────

export const redeemRequestSchema = z
  .object({
    code: codeField,
    kind: z.enum(DEVICE_KINDS),
    name: deviceNameSchema,
  })
  .strict();
export type RedeemRequest = z.infer<typeof redeemRequestSchema>;

export const redeemSuccessSchema = z.object({
  ok: z.literal(true),
  fleetId: z.string().max(64),
  device: deviceSchema,
  /** Shown once. Stored only as a hash on the issuing side. */
  credential: z.string().max(128),
});

export const redeemFailureSchema = z.object({
  ok: z.literal(false),
  reason: z.enum(['malformed', 'locked-out', 'unknown', 'expired', 'spent']),
  /** The sentence the surface renders. The reason IS the acceptance criterion. */
  message: z.string().max(300),
  attemptsRemaining: z.number().int().min(0).optional(),
  lockedUntil: z.number().int().optional(),
  issuedAt: z.number().int().optional(),
  expiresAt: z.number().int().optional(),
});

export const redeemResponseSchema = z.discriminatedUnion('ok', [
  redeemSuccessSchema,
  redeemFailureSchema,
]);
export type RedeemResponse = z.infer<typeof redeemResponseSchema>;

// ── devices ──────────────────────────────────────────────────────────────────

export const renameDeviceRequestSchema = z.object({ name: deviceNameSchema }).strict();
export type RenameDeviceRequest = z.infer<typeof renameDeviceRequestSchema>;

export const heartbeatRequestSchema = z
  .object({
    keyCount: z.number().int().min(0).max(64),
    signedInRunners: z.number().int().min(0).max(64),
    runningCount: z.number().int().min(0).max(999),
  })
  .strict();
export type HeartbeatRequest = z.infer<typeof heartbeatRequestSchema>;

export const fleetResponseSchema = fleetSchema;
export type FleetResponse = z.infer<typeof fleetResponseSchema>;

export const dispatchPreflightRequestSchema = z.object({ targetId: z.string().max(64) }).strict();
export type DispatchPreflightRequest = z.infer<typeof dispatchPreflightRequestSchema>;

export { cloudEntrySchema };

// ── the QR payload ───────────────────────────────────────────────────────────

export const PAIRING_URI_SCHEME = 'dossier';

export const pairingPayloadSchema = z.object({
  code: z.string().length(PAIRING_CODE_LENGTH),
  transport: z.enum(['lan', 'cloud']),
  /** `host:port` for the LAN transport; absent for cloud. */
  lanHost: z.string().max(255).nullable(),
});
export type PairingPayload = z.infer<typeof pairingPayloadSchema>;

/**
 * A LAN host must be on a private, loopback or link-local range.
 *
 * The QR is attacker-supplied input: a printed code pointing at a public host
 * would make the scanning phone POST the pairing code to a stranger's server.
 * This is SSRF (CP §4 A10) with the allowlist inverted — the only acceptable
 * destinations are the ones normally blocked, because a LAN pair by definition
 * never leaves the LAN.
 */
export function isPrivateLanHost(hostPort: string): boolean {
  const host = hostOf(hostPort);
  if (host === 'localhost' || host === '::1') return true;
  if (host.endsWith('.local')) return true; // Bonjour
  if (/^fe80:/i.test(host) || /^f[cd][0-9a-f]{2}:/i.test(host)) return true; // link-local / ULA

  const v4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (!v4) return false;
  const octets = v4.slice(1).map(Number);
  const [a, b] = octets;
  if (octets.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return false;
  if (a === undefined || b === undefined) return false;
  if (a === 10 || a === 127) return true;
  if (a === 192 && b === 168) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 169 && b === 254) return true; // link-local
  return false;
}

/**
 * Split `host:port` without mangling an IPv6 address.
 *
 * A naive `replace(/:\d+$/, '')` turns `::1` into `:` and the loopback check
 * then fails — which made a LAN pair to `::1` look like an attempt to reach a
 * public host. IPv6 with a port is always bracketed (`[::1]:7788`), so the port
 * may only be stripped from a bracketed form or from a string with exactly one
 * colon.
 */
function hostOf(hostPort: string): string {
  if (hostPort.startsWith('[')) {
    const close = hostPort.indexOf(']');
    return close === -1 ? hostPort.slice(1) : hostPort.slice(1, close);
  }
  const colons = hostPort.split(':').length - 1;
  return colons === 1 ? hostPort.replace(/:\d+$/, '') : hostPort;
}

export function toPairingUri(payload: PairingPayload): string {
  const params = new URLSearchParams({ code: payload.code, transport: payload.transport });
  if (payload.transport === 'lan') {
    if (payload.lanHost === null || !isPrivateLanHost(payload.lanHost)) {
      throw new Error('A LAN pairing URI needs a private LAN host');
    }
    params.set('host', payload.lanHost);
  }
  return `${PAIRING_URI_SCHEME}://pair?${params.toString()}`;
}

/** Returns null rather than throwing: a scanned QR is untrusted, not a bug. */
export function parsePairingUri(uri: string): PairingPayload | null {
  let url: URL;
  try {
    url = new URL(uri);
  } catch {
    return null;
  }
  if (url.protocol !== `${PAIRING_URI_SCHEME}:`) return null;

  const code = normalisePairingCode(url.searchParams.get('code') ?? '');
  const transport = url.searchParams.get('transport');
  const lanHost = url.searchParams.get('host');

  if (transport === 'lan' && (lanHost === null || !isPrivateLanHost(lanHost))) return null;

  const parsed = pairingPayloadSchema.safeParse({
    code,
    transport,
    lanHost: transport === 'lan' ? lanHost : null,
  });
  return parsed.success ? parsed.data : null;
}
