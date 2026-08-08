/**
 * The one way this server talks to a Dossier deployment.
 *
 * Everything about it exists to make two distinctions the tools cannot then
 * blur:
 *
 * 1. **Refused, absent, broken, unreachable.** `apps/web`'s own `resolveOwner`
 *    records why: collapsing "your credential did not resolve" into "we could
 *    not ask" has a caller retrying an outage as though it were their own bad
 *    credential, for ever. This client keeps four cases apart, and `absent` is
 *    the one that carries this feature — a 404 from `/v1/runs` means
 *    `DOS-run-lifecycle` has not landed yet, which is a fact to state rather
 *    than an error to throw (spec D6).
 *
 * 2. **A URL is built here or it is not fetched.** Every request is a configured
 *    origin plus path segments this package validated. Nothing dereferences a
 *    URL that arrived in a response body (spec D8, CP §4 A10).
 */

import type { AppConfig } from './config.js';

export type FailureKind =
  /** 401/403 — the device credential did not resolve. */
  | 'refused'
  /** 404/501 — this deployment does not serve that endpoint. */
  | 'absent'
  /** 4xx that is the caller's fault and is not one of the above. */
  | 'rejected'
  /** 5xx — the deployment answered and it was broken. */
  | 'upstream'
  /** No answer at all: DNS, connection, or the timeout fired. */
  | 'unreachable'
  /** It answered, and the answer was not the shape this client reads. */
  | 'unreadable';

export type CallFailure = {
  ok: false;
  kind: FailureKind;
  /** The sentence a tool result renders. Stated, never a bare code. */
  message: string;
  status: number | null;
};

export type CallSuccess<T> = { ok: true; value: T; status: number };
export type CallResult<T> = CallSuccess<T> | CallFailure;

export type FetchLike = (input: string, init: RequestInit) => Promise<Response>;

export type Origin = 'api' | 'cloud';

/**
 * A path segment that will be interpolated into a URL.
 *
 * Narrow rather than escape: `encodeURIComponent` would make `../../admin` into
 * something harmless-looking that still is not the id anyone meant, and a
 * silently-mangled id produces a 404 that reads like missing data instead of
 * like the bug it is.
 */
const SAFE_SEGMENT = /^[A-Za-z0-9_-]{1,128}$/;

export class UnsafeSegmentError extends Error {
  constructor(readonly value: string) {
    super(
      `${JSON.stringify(value.slice(0, 60))} is not a valid identifier: letters, digits, hyphen and ` +
        'underscore only, up to 128 characters.',
    );
    this.name = 'UnsafeSegmentError';
  }
}

export function safeSegment(value: string): string {
  if (!SAFE_SEGMENT.test(value)) throw new UnsafeSegmentError(value);
  return value;
}

export type CallOptions = {
  method?: 'GET' | 'POST' | 'PUT' | 'DELETE' | 'PATCH';
  body?: unknown;
  origin?: Origin;
  /** Read the response as text rather than JSON. Used by the artifact fetch. */
  as?: 'json' | 'text';
  /** Extra headers. Never `authorization` — that is attached here, once. */
  headers?: Record<string, string>;
};

export type TextResponse = { text: string; contentType: string | null; status: number };

/**
 * Bounded, so a caller cannot be handed a body large enough to be the problem.
 *
 * `MAX_ARTIFACT_BYTES` in `apps/web` is 16 MiB; a distilled report is ~300 KB.
 * This ceiling is about what a tool result may contain, and it is deliberately
 * far below the storage ceiling: anything approaching it is a file this server
 * should be describing rather than returning.
 */
export const MAX_TEXT_BYTES = 4 * 1024 * 1024;

export class DossierClient {
  constructor(
    private readonly config: AppConfig,
    private readonly fetchImpl: FetchLike = globalThis.fetch.bind(globalThis),
  ) {}

  originFor(which: Origin): string {
    return which === 'api' ? this.config.apiUrl : this.config.cloudUrl;
  }

  /**
   * An absolute URL for a human to open. Built the same way a request is, from
   * the configured origin and validated segments — never returned from a body
   * and passed through.
   */
  urlFor(which: Origin, path: string): string {
    return `${this.originFor(which)}${path}`;
  }

  async json<T>(path: string, options: CallOptions = {}): Promise<CallResult<T>> {
    const response = await this.send(path, options);
    if (!response.ok) return response;

    if (response.value.status === 204) return { ok: true, value: undefined as T, status: 204 };

    let parsed: unknown;
    try {
      parsed = await response.value.json();
    } catch {
      return {
        ok: false,
        kind: 'unreadable',
        status: response.value.status,
        message: `${this.describe(path, options)} answered ${response.value.status} with a body that is not JSON.`,
      };
    }
    return { ok: true, value: parsed as T, status: response.value.status };
  }

  async text(path: string, options: CallOptions = {}): Promise<CallResult<TextResponse>> {
    const response = await this.send(path, options);
    if (!response.ok) return response;

    const declared = response.value.headers.get('content-length');
    if (declared !== null && Number(declared) > MAX_TEXT_BYTES) {
      return {
        ok: false,
        kind: 'rejected',
        status: response.value.status,
        message:
          `That file is ${declared} bytes, over this server's ${MAX_TEXT_BYTES}-byte ceiling for text ` +
          'returned into a tool result. Open its download URL instead.',
      };
    }

    let body: string;
    try {
      body = await response.value.text();
    } catch (error) {
      return {
        ok: false,
        kind: 'unreachable',
        status: response.value.status,
        message: `${this.describe(path, options)} stopped mid-body: ${reasonOf(error)}`,
      };
    }

    // The header is a claim; this is the measurement. A chunked response
    // declares no length at all, so without this the ceiling would be advisory.
    if (Buffer.byteLength(body, 'utf8') > MAX_TEXT_BYTES) {
      return {
        ok: false,
        kind: 'rejected',
        status: response.value.status,
        message:
          `That file is over this server's ${MAX_TEXT_BYTES}-byte ceiling for text returned into a ` +
          'tool result. Open its download URL instead.',
      };
    }

    return {
      ok: true,
      status: response.value.status,
      value: {
        text: body,
        contentType: response.value.headers.get('content-type'),
        status: response.value.status,
      },
    };
  }

  private describe(path: string, options: CallOptions): string {
    return `${options.method ?? 'GET'} ${path}`;
  }

  private async send(path: string, options: CallOptions): Promise<CallResult<Response>> {
    const origin = this.originFor(options.origin ?? 'api');
    const url = `${origin}${path}`;
    const headers: Record<string, string> = {
      accept: options.as === 'text' ? '*/*' : 'application/json',
      // The credential is attached here and only here, so there is one place to
      // read when asking whether it can leak (AC10).
      authorization: `Bearer ${this.config.credential}`,
      ...options.headers,
    };
    if (options.body !== undefined) headers['content-type'] = 'application/json';

    let response: Response;
    try {
      response = await this.fetchImpl(url, {
        method: options.method ?? 'GET',
        headers,
        body: options.body === undefined ? undefined : JSON.stringify(options.body),
        // CP §6.12: every outbound server-to-server fetch sets an explicit
        // timeout. A stdio MCP server has no other way to be interrupted — a
        // hung upstream would wedge it with the caller unable to cancel.
        signal: AbortSignal.timeout(this.config.timeoutMs),
        redirect: 'follow',
      });
    } catch (error) {
      return {
        ok: false,
        kind: 'unreachable',
        status: null,
        // `url`, not the credential. The origin is configuration and saying it
        // is the whole diagnostic value of this message.
        message: `Could not reach ${url}: ${reasonOf(error)}`,
      };
    }

    if (response.ok) return { ok: true, value: response, status: response.status };

    const detail = await response
      .text()
      .then((t) => t.slice(0, 400))
      .catch(() => '');

    return { ok: false, status: response.status, ...classify(response.status, url, detail) };
  }
}

function classify(
  status: number,
  url: string,
  detail: string,
): { kind: FailureKind; message: string } {
  const tail = detail.trim().length > 0 ? ` Upstream said: ${detail.trim()}` : '';

  if (status === 401 || status === 403) {
    return {
      kind: 'refused',
      message:
        'That device credential was not accepted. Check DOSSIER_DEVICE_CREDENTIAL is the one this ' +
        `device was given when it redeemed its pairing code, and that it is paired to ${new URL(url).origin}.`,
    };
  }
  if (status === 404 || status === 501) {
    return {
      kind: 'absent',
      message: `${url} is not served by this deployment.${tail}`,
    };
  }
  if (status === 429) {
    return { kind: 'rejected', message: `Rate limited by ${new URL(url).origin}.${tail}` };
  }
  if (status >= 500) {
    return { kind: 'upstream', message: `${new URL(url).origin} answered ${status}.${tail}` };
  }
  return { kind: 'rejected', message: `${url} answered ${status}.${tail}` };
}

function reasonOf(error: unknown): string {
  if (error instanceof Error) {
    // AbortSignal.timeout rejects with a TimeoutError DOMException whose message
    // is "The operation was aborted due to timeout" — true, and useless without
    // the fact that WE set the ceiling and it is configurable.
    if (error.name === 'TimeoutError' || error.name === 'AbortError') {
      return 'the request timed out (raise DOSSIER_TIMEOUT_MS if the deployment is genuinely slow)';
    }
    return error.message;
  }
  return 'unknown error';
}
