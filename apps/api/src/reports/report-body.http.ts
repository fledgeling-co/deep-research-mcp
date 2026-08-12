import { Injectable, Logger } from '@nestjs/common';
import { createHmac } from 'node:crypto';
import type { MarkdownArtifactKind } from '@dossier/contract';
import type { ReportBodyPort, ReportBodyRequest, ReportBodyResult } from './ports';

/**
 * Report bodies, read from `apps/web` over the hop that already exists.
 *
 * Modelled on `HttpBudgetNotifier`, deliberately and closely: the same
 * HMAC-over-the-raw-body scheme, the same `x-dossier-signature` header, the same
 * explicit timeout (CP §6.12), and the same treatment of an unset configuration
 * as its own reported outcome rather than as a failure or a silence.
 *
 * **A distinct secret** (BP §13). `INTERNAL_NOTIFY_SECRET` sends mail and
 * `INTERNAL_BILLING_SECRET` mints entitlements; this one reads a user's
 * research. Three capabilities, three secrets, so a compromise of one is not a
 * compromise of the others.
 *
 * **`fleetId` is what crosses the hop — never the device credential.** The
 * credential stays in this process, where `DeviceCredentialGuard` already
 * resolved it. A compromise of the internal secret therefore yields fleet-scoped
 * reads and no device credentials at all.
 */
@Injectable()
export class HttpReportBody implements ReportBodyPort {
  private readonly logger = new Logger(HttpReportBody.name);

  async read(request: ReportBodyRequest): Promise<ReportBodyResult> {
    const url = process.env.WEB_INTERNAL_URL;
    const secret = process.env.INTERNAL_REPORT_SECRET;
    if (url === undefined || url.length === 0 || secret === undefined || secret.length === 0) {
      // Unconfigured in dev and CI. Logged at warn so the gap is visible rather
      // than looking like a working route nobody ever receives from — the same
      // reasoning HttpBudgetNotifier records. The slug is not logged: it is the
      // capability that reads the report.
      this.logger.warn(
        'report body not readable: WEB_INTERNAL_URL / INTERNAL_REPORT_SECRET are unset',
      );
      return { outcome: 'unconfigured' };
    }

    // Built once and signed as sent. Signing a re-serialisation is the
    // intermittent-failure trap CP §4 A08 names.
    const body = JSON.stringify({
      slug: request.slug,
      kind: request.kind,
      fleetId: request.fleetId,
      issuedAt: Date.now(),
      ...(request.maxChars === undefined ? {} : { maxChars: request.maxChars }),
    });

    let response: Response;
    try {
      response = await fetch(`${url.replace(/\/$/, '')}/api/internal/report-body`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-dossier-signature': signReportBody(body, secret),
        },
        body,
        signal: AbortSignal.timeout(15_000),
      });
    } catch (error) {
      // The message, not the error object: an error from `fetch` can carry the
      // request in its cause, and that request carries the signature.
      return {
        outcome: 'failed',
        reason: error instanceof Error ? error.message : 'the report store could not be reached',
      };
    }

    if (response.status === 404) return { outcome: 'absent' };
    if (response.status === 410) return unavailableFrom(await readJson(response));
    if (!response.ok) {
      return { outcome: 'failed', reason: `the report store answered ${response.status}` };
    }

    return okFrom(await readJson(response), request.kind);
  }
}

/** HMAC over the exact bytes sent (CP §4 A08). */
export function signReportBody(rawBody: string, secret: string): string {
  return createHmac('sha256', secret).update(rawBody).digest('hex');
}

async function readJson(response: Response): Promise<unknown> {
  try {
    return (await response.json()) as unknown;
  } catch {
    return null;
  }
}

/**
 * A 410 whose state we could not read is reported as `revoked`.
 *
 * Both states answer 410 and both are unreadable, so the only thing at stake is
 * the sentence the reader is shown. "Withdrawn by whoever published it" is the
 * safer wrong answer: telling someone their report expired when a human
 * actually pulled it invites them to go looking for a retention setting that
 * would not have helped.
 */
function unavailableFrom(parsed: unknown): ReportBodyResult {
  const state = readString(parsed, 'state');
  return { outcome: 'unavailable', state: state === 'expired' ? 'expired' : 'revoked' };
}

function okFrom(parsed: unknown, kind: MarkdownArtifactKind): ReportBodyResult {
  if (typeof parsed !== 'object' || parsed === null) {
    return { outcome: 'failed', reason: 'the report store answered with a body we could not read' };
  }
  const row = parsed as Record<string, unknown>;
  const text = row.text;
  if (typeof text !== 'string') {
    return { outcome: 'failed', reason: 'the report store answered with a body we could not read' };
  }

  const truncated = row.truncated === true;
  return {
    outcome: 'ok',
    kind,
    contentType: readString(parsed, 'contentType') ?? 'text/markdown; charset=utf-8',
    text,
    totalChars: typeof row.totalChars === 'number' ? row.totalChars : text.length,
    truncated,
    // Read from the response rather than recomputed, and forced to null when
    // not truncated: the contract's promise is "non-null exactly when
    // truncated", and this is the one place a hop could break it.
    truncationNote: truncated ? (readString(parsed, 'truncationNote') ?? 'Truncated.') : null,
  };
}

function readString(parsed: unknown, key: string): string | null {
  if (typeof parsed !== 'object' || parsed === null) return null;
  const value = (parsed as Record<string, unknown>)[key];
  return typeof value === 'string' ? value : null;
}
