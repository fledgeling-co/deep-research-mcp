import 'server-only';
import { createHmac } from 'node:crypto';
import {
  adminAuditEntrySchema,
  adminSubjectViewSchema,
  deliveryHealthSchema,
  fleetDetachOutcomeSchema,
  suspensionRecordSchema,
  vaultReleaseHistorySchema,
  type AdminAuditEntry,
  type AdminSubject,
  type AdminSubjectView,
  type DeliveryHealth,
  type FleetDetachOutcome,
  type ProviderId,
  type SuspensionRecord,
  type VaultReleaseHistory,
} from '@dossier/contract';
import { z } from 'zod';

/**
 * The console's two outbound hops, both signed, both server-only.
 *
 * `import 'server-only'` is first (CP §3), so a component that accidentally
 * imports this file fails the build rather than shipping `ADMIN_API_SECRET` to
 * a browser. That is the whole reason the console is a BFF: the browser talks
 * only to this app, and the secrets never leave the server.
 *
 * **Every response is Zod-parsed against the contract's own schemas.** CP §1:
 * a value crossing a trust boundary gets a runtime schema, not a cast — and
 * `apps/api` is a trust boundary even though we deploy it, because a version
 * skew between two independently-deployed apps is exactly how a field quietly
 * changes shape. Parsing against `.strict()` schemas has a second effect worth
 * naming: if a future API change ever put key material on a provider row, this
 * client would reject the response rather than render it.
 */

const API_TIMEOUT_MS = 10_000;

export class AdminApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = 'AdminApiError';
  }
}

function requireEnv(name: string): string {
  const value = process.env[name];
  if (value === undefined || value.length === 0) {
    throw new Error(`${name} is not set`);
  }
  return value;
}

/**
 * POST a signed JSON body.
 *
 * The signature is computed over the exact string that is sent, not over a
 * re-serialisation of the object — two encoders order keys differently and a
 * signature over a re-serialisation fails intermittently (CP §4 A08).
 *
 * An explicit timeout on every outbound server-to-server fetch (CP §6.12), so a
 * hung API cannot stall the page an operator is waiting on.
 */
async function signedPost<T>(input: {
  url: string;
  secret: string;
  header: string;
  body: unknown;
  schema: z.ZodType<T>;
}): Promise<T> {
  const raw = JSON.stringify(input.body);
  const signature = createHmac('sha256', input.secret).update(raw).digest('hex');

  const response = await fetch(input.url, {
    method: 'POST',
    headers: { 'content-type': 'application/json', [input.header]: signature },
    body: raw,
    cache: 'no-store',
    signal: AbortSignal.timeout(API_TIMEOUT_MS),
  });

  if (!response.ok) {
    // The status, not the body. An error body on these endpoints echoes the
    // request, which carries the subject being looked at (CP §4 A09).
    throw new AdminApiError(response.status, `Upstream refused with ${response.status}`);
  }

  const parsed = input.schema.safeParse(await response.json());
  if (!parsed.success) {
    throw new AdminApiError(502, 'Upstream returned a shape this console does not recognise');
  }
  return parsed.data;
}

const apiBase = () => requireEnv('ADMIN_API_URL').replace(/\/$/, '');
const webBase = () => requireEnv('ADMIN_WEB_URL').replace(/\/$/, '');

// ── apps/web: the account directory ──────────────────────────────────────────

const accountLookupSchema = z.discriminatedUnion('found', [
  z.object({ found: z.literal(false) }),
  z.object({
    found: z.literal(true),
    accountId: z.string().min(1),
    email: z.string().min(1),
    createdAt: z.number().int(),
    claimedDeviceIds: z.array(z.string()),
    reportCount: z.number().int().min(0),
  }),
]);
export type AccountLookup = z.infer<typeof accountLookupSchema>;

export function lookupAccount(input: { email: string; actor: string }): Promise<AccountLookup> {
  return signedPost({
    url: `${webBase()}/api/internal/admin/account`,
    secret: requireEnv('ADMIN_WEB_SECRET'),
    header: 'x-dossier-admin-signature',
    body: { email: input.email, actor: input.actor },
    schema: accountLookupSchema,
  });
}

// ── apps/api: everything else ────────────────────────────────────────────────

export function fetchSubjectView(input: {
  subject: AdminSubject;
  email: string | null;
  actor: string;
}): Promise<AdminSubjectView> {
  return signedPost({
    url: `${apiBase()}/v1/admin/subject`,
    secret: requireEnv('ADMIN_API_SECRET'),
    header: 'x-dossier-admin-signature',
    // `email` is omitted rather than sent as null: the DTO marks it optional,
    // and `@IsEmail()` on an explicit null is a 400.
    body:
      input.email === null
        ? { subject: input.subject, actor: input.actor }
        : { subject: input.subject, email: input.email, actor: input.actor },
    schema: adminSubjectViewSchema,
  });
}

const outcomeSchema = z.object({
  suspension: suspensionRecordSchema.nullable(),
  before: z.enum(['clear', 'suspended']),
  after: z.enum(['clear', 'suspended']),
});
export type SuspensionOutcome = z.infer<typeof outcomeSchema>;

export function suspendSubject(input: {
  subject: AdminSubject;
  reason: string;
  actor: string;
}): Promise<SuspensionOutcome> {
  return signedPost({
    url: `${apiBase()}/v1/admin/suspend`,
    secret: requireEnv('ADMIN_API_SECRET'),
    header: 'x-dossier-admin-signature',
    body: input,
    schema: outcomeSchema,
  });
}

export function reinstateSubject(input: {
  subject: AdminSubject;
  actor: string;
}): Promise<SuspensionOutcome> {
  return signedPost({
    url: `${apiBase()}/v1/admin/reinstate`,
    secret: requireEnv('ADMIN_API_SECRET'),
    header: 'x-dossier-admin-signature',
    body: input,
    schema: outcomeSchema,
  });
}

/**
 * Detach a fleet from whoever holds it.
 *
 * `fleetId` rather than a subject, matching the DTO: a detach is defined only
 * for a fleet, and a shape that could name an account would be a request the
 * server has to refuse rather than one the client cannot make.
 *
 * The response is parsed against the contract's own `.strict()` union, so a
 * `{ kind: 'not-linked', restored: 0 }` arriving from a skewed API is rejected
 * rather than rendered as a detach that returned nothing.
 */
export function detachFleet(input: {
  fleetId: string;
  reason: string;
  actor: string;
}): Promise<FleetDetachOutcome> {
  return signedPost({
    url: `${apiBase()}/v1/admin/fleet/detach`,
    secret: requireEnv('ADMIN_API_SECRET'),
    header: 'x-dossier-admin-signature',
    body: input,
    schema: fleetDetachOutcomeSchema,
  });
}

const auditFeedSchema = z.object({
  entries: z.array(adminAuditEntrySchema),
  suspensions: z.array(suspensionRecordSchema),
  /**
   * The API's clock.
   *
   * Carried so the console can render a relative time without calling
   * `Date.now()` during a render — the impure-render rule CP §3 states, which
   * `react-hooks/purity` enforces at lint time. It also means "14 min ago" is
   * measured against the clock the timestamps came from rather than against a
   * second machine's.
   */
  readAt: z.number().int(),
});
export type AuditFeed = {
  entries: AdminAuditEntry[];
  suspensions: SuspensionRecord[];
  readAt: number;
};

export function fetchAuditFeed(input: { actor: string; limit?: number }): Promise<AuditFeed> {
  return signedPost({
    url: `${apiBase()}/v1/admin/audit`,
    secret: requireEnv('ADMIN_API_SECRET'),
    header: 'x-dossier-admin-signature',
    body: input.limit === undefined ? { actor: input.actor } : { actor: input.actor, limit: input.limit },
    schema: auditFeedSchema,
  });
}

/**
 * The push outbox's health.
 *
 * Parsed against the contract's `.strict()` schema like every other response
 * here, and that strictness is doing real work on this one: the API is supposed
 * to send no fleet id, run id or address (`spec-DOS-delivery-observability` §6),
 * and a version skew that started sending one would be rejected by this client
 * rather than rendered into a support console.
 */
export function fetchDeliveryHealth(input: { actor: string }): Promise<DeliveryHealth> {
  return signedPost({
    url: `${apiBase()}/v1/admin/deliveries`,
    secret: requireEnv('ADMIN_API_SECRET'),
    header: 'x-dossier-admin-signature',
    body: { actor: input.actor },
    schema: deliveryHealthSchema.strict(),
  });
}

/**
 * One held key's release history.
 *
 * `.strict()` is doing the same work here as on the delivery health response,
 * and more of it: the API is supposed to send no fleet id and no run id
 * (`spec-DOS-vault-history` D5), so a version skew that started sending one is
 * rejected by this client rather than rendered into a support console. On this
 * surface that is not a nicety — the whole redaction argument is that the
 * response artifact cannot name a customer to whoever reads it later, and a
 * console that rendered one would be the leak.
 */
export function fetchVaultHistory(input: {
  subject: AdminSubject;
  provider: ProviderId;
  actor: string;
}): Promise<VaultReleaseHistory> {
  return signedPost({
    url: `${apiBase()}/v1/admin/vault-history`,
    secret: requireEnv('ADMIN_API_SECRET'),
    header: 'x-dossier-admin-signature',
    body: { subject: input.subject, provider: input.provider, actor: input.actor },
    schema: vaultReleaseHistorySchema.strict(),
  });
}
