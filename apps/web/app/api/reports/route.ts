import { NextResponse, type NextRequest } from 'next/server';
import { z } from 'zod';
import { authenticateDevice } from '@/lib/devices';
import { listDeviceReports, publishReport, reportPublicUrl } from '@/lib/reports/store';
import { isBlobUrl } from '@/lib/reports/blob';

export const runtime = 'nodejs';

// Every string is bounded (CP §1). An unbounded string on a public endpoint is
// a memory-pressure lever before it is anything else.
const artifactSchema = z
  .object({ url: z.string().url().max(2048).refine(isBlobUrl, 'not a blob url') })
  .strict();

const sourceSchema = z
  .object({
    n: z.number().int().min(1).max(10000),
    label: z.string().trim().min(1).max(200),
    kind: z.string().trim().min(1).max(60),
    live: z.boolean().default(false),
  })
  .strict();

const bodySchema = z
  .object({
    // Supplied, not generated here (spec A8) — the AI title and one-line summary
    // sit on the run's critical path and belong to DOS-ledger / DOS-run-lifecycle.
    title: z.string().trim().min(1).max(300),
    summary: z.string().trim().min(1).max(600),
    panel: z.array(z.string().trim().min(1).max(80)).max(12).default([]),
    sourceCount: z.number().int().min(0).max(100000).default(0),
    domainCount: z.number().int().min(0).max(100000).default(0),
    citationsCheckedAt: z.coerce.date().nullable().default(null),
    sources: z.array(sourceSchema).max(500).default([]),
    artifacts: z
      .object({ source: artifactSchema, distilled: artifactSchema, html: artifactSchema })
      .strict(),
  })
  .strict();

/** Register three uploaded blobs as a published report, and return its public URL. */
export async function POST(req: NextRequest): Promise<NextResponse> {
  const device = await authenticateDevice(req);
  if (!device) return NextResponse.json({ error: 'Unauthorised' }, { status: 401 });

  const parsed = bodySchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: 'Invalid body' }, { status: 400 });

  const result = await publishReport({ device, ...parsed.data });
  if (!result.ok) {
    // Both refusals are the caller's fault and neither reveals whether the blob
    // exists or whose it is — the distinction stays in the reason string, which
    // names the rule rather than the other device.
    const status = result.reason === 'foreign-artifact' ? 403 : 400;
    return NextResponse.json({ error: 'Artifacts could not be verified' }, { status });
  }

  const { slug } = result.report;
  return NextResponse.json(
    { slug, url: reportPublicUrl(slug), report: result.report },
    { status: 201, headers: { 'Cache-Control': 'no-store' } },
  );
}

/** This device's own reports. The deviceId is the filter, so there is nothing else to see. */
export async function GET(req: NextRequest): Promise<NextResponse> {
  const device = await authenticateDevice(req);
  if (!device) return NextResponse.json({ error: 'Unauthorised' }, { status: 401 });

  const reports = await listDeviceReports(device.id);
  return NextResponse.json(
    { reports: reports.map((r) => ({ ...r, url: reportPublicUrl(r.slug) })) },
    { headers: { 'Cache-Control': 'no-store' } },
  );
}
