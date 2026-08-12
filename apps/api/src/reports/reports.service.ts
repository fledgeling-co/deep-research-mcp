import {
  BadRequestException,
  GoneException,
  Inject,
  Injectable,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { parseBodyRequest } from './dto/reports.dto';
import { REPORT_BODY_PORT, type ReportBodyPort } from './ports';

/** What the route answers with. The blob URL is not a field, and cannot become one. */
export type ReportBodyResponse = {
  slug: string;
  kind: string;
  contentType: string;
  text: string;
  /** The length of the WHOLE artifact, not of `text`. */
  totalChars: number;
  truncated: boolean;
  /** Non-null exactly when `truncated`. */
  truncationNote: string | null;
};

/**
 * Reading a report's text, for a paired device.
 *
 * The authorisation is one line and it is the whole feature: the `fleetId`
 * comes from the guard's `DeviceIdentity` and goes straight into the read.
 * There is no parameter a caller could set, no body field to override it, and
 * no post-fetch comparison to forget (CP §4 A01).
 *
 * **This is a widening, and it is stated.** A report is owned by one DEVICE —
 * `apps/web`'s `ownedBy` is `{ deviceId, fleetId }` and every write, delete and
 * claim filters on both. This read filters on the fleet alone, through
 * `readableByFleet`, because fleet-wide readability is the product: dispatch to
 * whichever Mac is awake, read the result on the phone. `ownedBy` is untouched,
 * so nothing that writes has widened with it.
 */
@Injectable()
export class ReportsService {
  constructor(@Inject(REPORT_BODY_PORT) private readonly bodies: ReportBodyPort) {}

  async readBody(
    fleetId: string,
    slug: unknown,
    kind: unknown,
    maxChars: unknown,
  ): Promise<ReportBodyResponse> {
    const parsed = parseBodyRequest(slug, kind, maxChars);
    if (!parsed.ok) throw new BadRequestException(refusalFor(parsed.reason));

    const result = await this.bodies.read({
      slug: parsed.slug,
      kind: parsed.kind,
      fleetId,
      maxChars: parsed.maxChars,
    });

    switch (result.outcome) {
      case 'ok':
        return {
          slug: parsed.slug,
          kind: result.kind,
          contentType: result.contentType,
          text: result.text,
          totalChars: result.totalChars,
          truncated: result.truncated,
          truncationNote: result.truncationNote,
        };

      case 'absent':
        // The same answer a report in another fleet gets, and the same answer a
        // slug that never existed gets. Three cases, one response, deliberately:
        // any difference between them is an oracle for what other fleets hold.
        throw new NotFoundException('No such report');

      case 'unavailable':
        // Named, because the reader shows different screens. Revocation
        // outranks expiry — telling someone their report expired when a human
        // withdrew it is the wrong sentence, which is the precedence
        // `availabilityOf` exists to keep straight.
        throw new GoneException(
          result.state === 'expired'
            ? 'That report has passed its retention window. Claiming a device keeps its reports.'
            : 'That report was withdrawn by whoever published it.',
        );

      case 'unconfigured':
        // 503, not 500 and not 404. The deployment is incomplete; the caller's
        // request was fine and will work once it is configured.
        throw new ServiceUnavailableException('Report bodies are not available on this deployment');

      case 'failed':
        // The reason is not echoed. It carries the report store's own words,
        // which is the wrong side of a trust boundary to quote from.
        throw new ServiceUnavailableException('Could not read that report right now');

      default: {
        const exhaustive: never = result;
        return exhaustive;
      }
    }
  }
}

function refusalFor(reason: 'slug' | 'kind' | 'html' | 'maxChars'): string {
  switch (reason) {
    case 'slug':
      return 'That is not a report id. They are 22 characters of letters, digits, hyphen and underscore — the tail of a report URL, as in /r/<id>.';
    case 'html':
      return 'The rendered report is not returned as text. It is untrusted, client-generated HTML and can be megabytes; open its download URL instead. Ask for `source` or `distilled`.';
    case 'kind':
      return 'Ask for `source` or `distilled`.';
    case 'maxChars':
      return '`maxChars` must be a positive number.';
    default: {
      const exhaustive: never = reason;
      return exhaustive;
    }
  }
}
