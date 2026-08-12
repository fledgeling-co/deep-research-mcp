import { BadRequestException, GoneException, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import { ReportsService } from './reports.service';
import type { ReportBodyPort, ReportBodyRequest, ReportBodyResult } from './ports';
import { isReportSlug, parseBodyRequest, SLUG_LENGTH } from './dto/reports.dto';

const SLUG = 'a1B2c3D4e5F6g7H8i9J0k1';

/** Records what it was asked for, so the fleet scoping is assertable. */
class RecordingPort implements ReportBodyPort {
  readonly seen: ReportBodyRequest[] = [];
  constructor(private readonly result: ReportBodyResult) {}
  read(request: ReportBodyRequest): Promise<ReportBodyResult> {
    this.seen.push(request);
    return Promise.resolve(this.result);
  }
}

const READABLE: ReportBodyResult = {
  outcome: 'ok',
  kind: 'distilled',
  contentType: 'text/markdown; charset=utf-8',
  text: '# a report',
  totalChars: 10,
  truncated: false,
  truncationNote: null,
};

describe('the slug guard', () => {
  it('is the 22-character shape apps/web and app-mcp both mint', () => {
    expect(SLUG_LENGTH).toBe(22);
    expect(isReportSlug(SLUG)).toBe(true);
    expect(SLUG).toHaveLength(SLUG_LENGTH);
  });

  it('refuses anything that is not exactly that shape', () => {
    for (const bad of [
      '',
      'short',
      `${SLUG}x`,
      SLUG.slice(0, 21),
      // The characters that would let a caller leave the path this id is
      // interpolated into.
      `${SLUG.slice(0, 21)}/`,
      `${SLUG.slice(0, 21)}.`,
      `${SLUG.slice(0, 20)}..`,
      '../../../etc/passwd000',
      null,
      undefined,
      42,
    ]) {
      expect(isReportSlug(bad)).toBe(false);
    }
  });
});

describe('parseBodyRequest', () => {
  it('accepts the two markdown kinds', () => {
    expect(parseBodyRequest(SLUG, 'source', undefined)).toEqual({
      ok: true,
      slug: SLUG,
      kind: 'source',
      maxChars: undefined,
    });
    expect(parseBodyRequest(SLUG, 'distilled', undefined).ok).toBe(true);
  });

  it('refuses html with its OWN reason, not as an unknown kind', () => {
    // The caller is not confused about the vocabulary — they have asked for the
    // rendered report as text — so they need a different sentence.
    expect(parseBodyRequest(SLUG, 'html', undefined)).toEqual({ ok: false, reason: 'html' });
    expect(parseBodyRequest(SLUG, 'registry', undefined)).toEqual({ ok: false, reason: 'kind' });
  });

  it('checks the slug before the kind, so a bad id is not reported as a bad kind', () => {
    expect(parseBodyRequest('nope', 'html', undefined)).toEqual({ ok: false, reason: 'slug' });
  });

  it('treats an absent or empty maxChars as unset rather than as zero', () => {
    // `Number('')` is 0, which would otherwise be refused as non-positive and
    // turn a route with no query string into a 400.
    expect(parseBodyRequest(SLUG, 'source', undefined).ok).toBe(true);
    expect(parseBodyRequest(SLUG, 'source', '')).toEqual({
      ok: true,
      slug: SLUG,
      kind: 'source',
      maxChars: undefined,
    });
  });

  it('refuses a maxChars that is not a positive number', () => {
    for (const bad of ['0', '-1', 'lots', 'NaN', 'Infinity']) {
      expect(parseBodyRequest(SLUG, 'source', bad)).toEqual({ ok: false, reason: 'maxChars' });
    }
  });

  it('passes a numeric maxChars through UNCLAMPED', () => {
    // Clamping happens once, where the text is cut. Clamping in two places is
    // how the two drift.
    expect(parseBodyRequest(SLUG, 'source', '999999')).toMatchObject({ maxChars: 999_999 });
  });
});

describe('ReportsService.readBody', () => {
  it('returns the text and the truncation fields', async () => {
    const port = new RecordingPort(READABLE);
    await expect(new ReportsService(port).readBody('flt_x', SLUG, 'distilled', undefined)).resolves.toEqual({
      slug: SLUG,
      kind: 'distilled',
      contentType: 'text/markdown; charset=utf-8',
      text: '# a report',
      totalChars: 10,
      truncated: false,
      truncationNote: null,
    });
  });

  it('reads with the fleet the GUARD resolved, and passes no device id at all', async () => {
    // The authorisation, in one assertion. The fleet comes from the caller's
    // credential; a report is owned by a DEVICE, and this read is deliberately
    // wider than that, so what must never appear here is a second scoping key
    // that would narrow it back or a caller-chosen fleet that would widen it.
    const port = new RecordingPort(READABLE);
    await new ReportsService(port).readBody('flt_from_guard', SLUG, 'source', undefined);

    expect(port.seen).toHaveLength(1);
    expect(port.seen[0]).toEqual({
      slug: SLUG,
      kind: 'source',
      fleetId: 'flt_from_guard',
      maxChars: undefined,
    });
  });

  it('never reaches the port when the request is malformed', async () => {
    const port = new RecordingPort(READABLE);
    const service = new ReportsService(port);

    await expect(service.readBody('flt_x', 'nope', 'source', undefined)).rejects.toBeInstanceOf(
      BadRequestException,
    );
    await expect(service.readBody('flt_x', SLUG, 'html', undefined)).rejects.toBeInstanceOf(
      BadRequestException,
    );
    expect(port.seen).toHaveLength(0);
  });

  it('names the download URL when asked for html as text', async () => {
    const service = new ReportsService(new RecordingPort(READABLE));
    await expect(service.readBody('flt_x', SLUG, 'html', undefined)).rejects.toThrow(
      /download URL/,
    );
  });

  it('answers 404 for a report in another fleet, exactly as for one that never existed', async () => {
    // Both arrive as `absent`, because the query that produced it never fetched
    // a row to compare against. Any difference between the two answers would be
    // an oracle for what other fleets hold.
    const service = new ReportsService(new RecordingPort({ outcome: 'absent' }));
    await expect(service.readBody('flt_x', SLUG, 'source', undefined)).rejects.toBeInstanceOf(
      NotFoundException,
    );
  });

  it('answers 410 and names revoked or expired, with different sentences', async () => {
    const revoked = new ReportsService(
      new RecordingPort({ outcome: 'unavailable', state: 'revoked' }),
    );
    await expect(revoked.readBody('flt_x', SLUG, 'source', undefined)).rejects.toBeInstanceOf(
      GoneException,
    );
    await expect(revoked.readBody('flt_x', SLUG, 'source', undefined)).rejects.toThrow(/withdrawn/);

    const expired = new ReportsService(
      new RecordingPort({ outcome: 'unavailable', state: 'expired' }),
    );
    // Retention is enforced at read time, so an expired report does not become
    // readable by having grown a new reader.
    await expect(expired.readBody('flt_x', SLUG, 'source', undefined)).rejects.toThrow(/retention/);
  });

  it('answers 503 for an unconfigured deployment, not 404 and not 500', async () => {
    // The caller's request was fine and will work once it is configured.
    // Answering 404 would tell a reader their report does not exist.
    const service = new ReportsService(new RecordingPort({ outcome: 'unconfigured' }));
    await expect(service.readBody('flt_x', SLUG, 'source', undefined)).rejects.toBeInstanceOf(
      ServiceUnavailableException,
    );
  });

  it('does not echo the report store’s own words on a failure', async () => {
    const service = new ReportsService(
      new RecordingPort({ outcome: 'failed', reason: 'connect ECONNREFUSED 10.0.0.4:3000' }),
    );
    await expect(service.readBody('flt_x', SLUG, 'source', undefined)).rejects.toThrow(
      /Could not read that report right now/,
    );
    await expect(service.readBody('flt_x', SLUG, 'source', undefined)).rejects.not.toThrow(
      /10\.0\.0\.4/,
    );
  });
});
