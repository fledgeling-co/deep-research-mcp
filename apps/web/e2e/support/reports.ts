import { expect, type APIRequestContext } from '@playwright/test';
import mongoose, { type Connection } from 'mongoose';

// Seeding and pairing, shared by `reports.spec.ts` and `exports.spec.ts`.
//
// Extracted when the export suite became the second consumer. Two copies of a
// report seeder is the shape that drifts: the `Report` schema is one document
// shape, and a second seeder that has not been updated produces a suite passing
// against rows the app would never write.
//
// Fixtures go through mongoose's own connection rather than the app's models,
// which carry `import 'server-only'` — and a fixture that went through them
// would be testing the schema against itself rather than testing what the
// routes do with what is actually in the database.

// The database the suite seeds and the database the web app reads must be the
// same one, so both come from `env.ts` and neither has a default of its own.
// They previously defaulted to ports 27099/6399 — documented in the config as
// docker containers to create, and in practice nothing listened on either, so
// the seeder connected to nowhere.
export { E2E_REDIS_URL as REDIS_URL, E2E_MONGODB_URI as MONGODB_URI } from './env';
import { E2E_MONGODB_URI } from './env';

export const API_BASE = `http://localhost:${process.env.E2E_API_PORT ?? '3101'}`;

const B64URL = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';

export const randomSlug = (): string =>
  Array.from({ length: 22 }, () => B64URL[Math.floor(Math.random() * B64URL.length)]).join('');

/** A blob URL of the right SHAPE that does not resolve — enough for every state below. */
export const blobUrl = (name: string): string =>
  `https://e2e0000000000000.public.blob.vercel-storage.com/reports/e2e/${name}`;

export type PairedDevice = { deviceId: string; fleetId: string; credential: string };

export type SeedOptions = {
  /** The paired device the report belongs to. Defaults to one nobody holds. */
  owner?: Pick<PairedDevice, 'deviceId' | 'fleetId'>;
  status?: 'published' | 'revoked';
  revokedAt?: Date | null;
  expiresAt?: Date | null;
};

/** An owner no test holds the credential for — used for "someone else's report". */
export const strangerOwner = (): Pick<PairedDevice, 'deviceId' | 'fleetId'> => ({
  deviceId: `dev_${randomSlug().slice(0, 16)}`,
  fleetId: `fleet-${randomSlug().slice(0, 8)}`,
});

/**
 * A DIFFERENT device in the SAME fleet — the sibling Mac.
 *
 * This is the owner that makes `DOS-api-report-body` mean anything. A report is
 * owned by one device (`ownedBy` is `{ deviceId, fleetId }`), so a report seeded
 * with this owner is invisible to every device-scoped query in the store and
 * must still be readable through the fleet-scoped body route. A suite that only
 * ever seeded reports to the calling device would pass identically before and
 * after the feature existed.
 */
export const siblingOwner = (
  device: Pick<PairedDevice, 'fleetId'>,
): Pick<PairedDevice, 'deviceId' | 'fleetId'> => ({
  deviceId: `dev_${randomSlug().slice(0, 16)}`,
  fleetId: device.fleetId,
});

export async function connect(): Promise<Connection> {
  return mongoose.createConnection(E2E_MONGODB_URI).asPromise();
}

export async function seedReport(
  connection: Connection,
  options: SeedOptions = {},
): Promise<string> {
  const slug = randomSlug();
  const owner = options.owner ?? strangerOwner();
  await connection.collection('reports').insertOne({
    slug,
    deviceId: owner.deviceId,
    fleetId: owner.fleetId,
    userId: null,
    title: 'Vector DB memory claims, vendor by vendor',
    summary: 'Five vendors publish memory figures at 10M vectors; two are corroborated.',
    panel: ['gemini', 'perplexity', 'openai'],
    sourceCount: 41,
    domainCount: 23,
    citationsCheckedAt: new Date('2026-08-08T00:00:00Z'),
    sources: [{ n: 4, label: 'ANN-benchmarks', kind: 'benchmark', live: true }],
    artifacts: {
      source: {
        pathname: 'reports/e2e/u/source.md',
        url: blobUrl('source.md'),
        size: 1024,
        contentType: 'text/markdown',
      },
      distilled: {
        pathname: 'reports/e2e/u/distilled.md',
        url: blobUrl('distilled.md'),
        size: 512,
        contentType: 'text/markdown',
      },
      html: {
        pathname: 'reports/e2e/u/html.html',
        url: blobUrl('html.html'),
        size: 2048,
        contentType: 'text/html',
      },
    },
    status: options.status ?? 'published',
    publishedAt: new Date('2026-08-01T00:00:00Z'),
    revokedAt: options.revokedAt ?? null,
    expiresAt: options.expiresAt ?? null,
    createdAt: new Date(),
    updatedAt: new Date(),
  });
  return slug;
}

/**
 * A device identity, obtained the way the product actually obtains one.
 *
 * There is no report-specific device registration any more: ORCHESTRATOR.md
 * § ARBITRATION gave the device vocabulary to `packages/contract`, so a report
 * owner is a device paired through `apps/api`. These helpers drive the real
 * pairing endpoints rather than a test-only shortcut, which is what makes
 * "ownership survives" mean something.
 */
export async function pairDevice(request: APIRequestContext): Promise<PairedDevice> {
  // An unauthenticated issue creates a fleet; the caller then redeems its own
  // code, which is exactly how a first Mac — or the browser — bootstraps.
  const issued = await request.post(`${API_BASE}/v1/pairing/codes`, {
    data: { transport: 'cloud' },
  });
  expect(issued.status()).toBe(201);
  const { code } = (await issued.json()) as { code: string };

  const redeemed = await request.post(`${API_BASE}/v1/pairing/redeem`, {
    data: {
      code,
      kind: 'mac',
      name: 'E2E publisher',
      // Unique per device: the redeem lockout counts against this, and a shared
      // value would lock the suite out of its own fixtures after five pairings.
      installationId: `e2e-${randomSlug()}`,
    },
  });
  expect(redeemed.status()).toBe(200);
  const body = (await redeemed.json()) as
    | { ok: true; fleetId: string; device: { id: string }; credential: string }
    | { ok: false; message: string };
  if (!body.ok) throw new Error(`pairing failed: ${body.message}`);

  return { deviceId: body.device.id, fleetId: body.fleetId, credential: body.credential };
}

export const auth = (d: PairedDevice): Record<string, string> => ({
  Authorization: `Bearer ${d.credential}`,
});
