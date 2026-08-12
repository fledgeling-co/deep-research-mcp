import type { MarkdownArtifactKind } from '@dossier/contract';

/**
 * The port `apps/api` reads a report's text through.
 *
 * `apps/api` holds no report data and must not grow any: the store, the blob
 * and the retention rule all live in `apps/web`, and a second report table here
 * is the exact duplicate-table failure ORCHESTRATOR.md § ARBITRATION settled for
 * devices — where it was not a tidiness complaint but a duplicate-key bug with a
 * reproduction.
 *
 * So this is a port with one adapter that makes a signed hop. It is a port
 * rather than a bare `fetch` for the ordinary reason: the service's logic is
 * then testable without a network, and the adapter's signing is testable without
 * a service.
 */
export const REPORT_BODY_PORT = Symbol('REPORT_BODY_PORT');

export type ReportBodyRequest = {
  slug: string;
  kind: MarkdownArtifactKind;
  /**
   * From `DeviceCredentialGuard`, never from the caller.
   *
   * The guard reads it off the device row the credential hashed to. No route in
   * this app takes a fleet id as a parameter (CP §4 A01), and this type exists
   * inside the server rather than on the wire precisely so that stays true.
   */
  fleetId: string;
  maxChars?: number;
};

/**
 * A union rather than a throw, for the reason `apps/web`'s `OwnerResolution`
 * states: an outage reported as a refusal has the caller retrying a 401 for
 * ever with a credential that was fine.
 *
 * `absent` and `unavailable` are also kept apart. "There is no such report in
 * your fleet" and "there is one and it was withdrawn" are different sentences,
 * and the reader shows different screens for them.
 */
export type ReportBodyResult =
  | {
      outcome: 'ok';
      kind: MarkdownArtifactKind;
      contentType: string;
      text: string;
      totalChars: number;
      truncated: boolean;
      truncationNote: string | null;
    }
  /** No report with that slug in this fleet — the same answer as never existed. */
  | { outcome: 'absent' }
  /** It exists and is not readable. Revocation outranks expiry. */
  | { outcome: 'unavailable'; state: 'revoked' | 'expired' }
  /** `WEB_INTERNAL_URL` / `INTERNAL_REPORT_SECRET` are unset. */
  | { outcome: 'unconfigured' }
  | { outcome: 'failed'; reason: string };

export interface ReportBodyPort {
  read(request: ReportBodyRequest): Promise<ReportBodyResult>;
}
