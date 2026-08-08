/**
 * What this server is pointed at, and who it says it is.
 *
 * The brief's fourth acceptance criterion is that pointing the server at a
 * self-hosted URL works with no code change. Nothing here is compiled in: every
 * origin arrives as an environment variable, is normalised once, and is the only
 * thing any request is ever built on (spec D4, D8).
 */

/** The Dossier app origin. Reports live here and published URLs are built on it. */
export const CLOUD_URL_VAR = 'DOSSIER_CLOUD_URL';
/** Where `/v1` is served. Defaults to the cloud origin. */
export const API_URL_VAR = 'DOSSIER_API_URL';
/** The paired device credential, as `apps/api` handed it back at redemption. */
export const CREDENTIAL_VAR = 'DOSSIER_DEVICE_CREDENTIAL';
/** Per-request ceiling in milliseconds. */
export const TIMEOUT_VAR = 'DOSSIER_TIMEOUT_MS';

export const DEFAULT_TIMEOUT_MS = 20_000;
const MIN_TIMEOUT_MS = 1_000;
const MAX_TIMEOUT_MS = 120_000;

export type AppConfig = {
  /** Normalised, no trailing slash. */
  cloudUrl: string;
  /** Normalised, no trailing slash. Equal to `cloudUrl` unless overridden. */
  apiUrl: string;
  credential: string;
  timeoutMs: number;
  /**
   * Stated at startup and by `app_doctor`. Not fatal: a Mac hosting this server
   * on loopback, and a self-hosted deployment on a LAN, are both first-class
   * (APPS-00 § Commercial model), and refusing plain HTTP would break the free
   * tier to protect a case it does not have.
   */
  warnings: string[];
};

export class ConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ConfigError';
  }
}

/**
 * Trailing slashes off, so `${base}/v1/fleet` cannot become `//v1/fleet`.
 *
 * `//v1/fleet` is not merely ugly: appended to an origin it is a
 * protocol-relative path, and a client that let one through would be one string
 * concatenation away from issuing a request to a host nobody configured.
 */
function normaliseOrigin(raw: string, varName: string): string {
  const trimmed = raw.trim();
  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    throw new ConfigError(
      `${varName} is not a URL: ${JSON.stringify(trimmed.slice(0, 120))}. ` +
        'Give it an origin such as https://app.dossier.fledgeling.app or http://localhost:3100.',
    );
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new ConfigError(`${varName} must be http or https, not ${url.protocol.replace(':', '')}.`);
  }
  return `${url.origin}${url.pathname.replace(/\/+$/, '')}`;
}

/**
 * `localhost`, loopback and the LAN ranges a self-hosted Dossier legitimately
 * sits on. Everything else on plain HTTP puts the device credential on the wire
 * in clear, which is worth one sentence at startup.
 */
function isLocalOrPrivate(origin: string): boolean {
  const host = new URL(origin).hostname.replace(/^\[|\]$/g, '');
  if (host === 'localhost' || host === '::1' || host.endsWith('.local')) return true;
  if (/^fe80:/i.test(host) || /^f[cd][0-9a-f]{2}:/i.test(host)) return true;
  const v4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (!v4) return false;
  const a = Number(v4[1]);
  const b = Number(v4[2]);
  if (a === 10 || a === 127) return true;
  if (a === 192 && b === 168) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 169 && b === 254) return true;
  return false;
}

function requiredVar(env: NodeJS.ProcessEnv, name: string, help: string): string {
  // `||` rather than `??`: a committed `.env.example` carries `NAME=` — present
  // but empty — which `??` passes straight through to a caller that then builds
  // requests against an empty origin (CP §6.8).
  const value = env[name] || '';
  if (value.trim().length === 0) throw new ConfigError(`${name} is required. ${help}`);
  return value.trim();
}

function readTimeout(env: NodeJS.ProcessEnv, warnings: string[]): number {
  const raw = env[TIMEOUT_VAR] || '';
  if (raw.trim().length === 0) return DEFAULT_TIMEOUT_MS;
  const parsed = Number.parseInt(raw.trim(), 10);
  if (!Number.isFinite(parsed) || parsed < MIN_TIMEOUT_MS || parsed > MAX_TIMEOUT_MS) {
    warnings.push(
      `${TIMEOUT_VAR}=${JSON.stringify(raw.slice(0, 40))} is not between ${MIN_TIMEOUT_MS} and ` +
        `${MAX_TIMEOUT_MS}; using ${DEFAULT_TIMEOUT_MS}ms.`,
    );
    return DEFAULT_TIMEOUT_MS;
  }
  return parsed;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const warnings: string[] = [];

  const cloudUrl = normaliseOrigin(
    requiredVar(
      env,
      CLOUD_URL_VAR,
      'It is the Dossier deployment this server drives — our cloud, your own, or http://localhost:3100.',
    ),
    CLOUD_URL_VAR,
  );

  // One variable is enough behind a single proxy, or inside the Mac app where
  // both are on loopback. The split exists in development (`apps/web` on 3100,
  // `apps/api` on 3101) and this is what covers it without pretending otherwise.
  const apiRaw = env[API_URL_VAR] || '';
  const apiUrl = apiRaw.trim().length > 0 ? normaliseOrigin(apiRaw, API_URL_VAR) : cloudUrl;

  const credential = requiredVar(
    env,
    CREDENTIAL_VAR,
    'It is the credential shown once when this device redeemed its pairing code.',
  );

  for (const [name, origin] of [
    [CLOUD_URL_VAR, cloudUrl],
    [API_URL_VAR, apiUrl],
  ] as const) {
    if (origin.startsWith('http://') && !isLocalOrPrivate(origin)) {
      warnings.push(
        `${name} is plain http on a public host (${origin}). The device credential travels in clear; use https.`,
      );
    }
  }

  return { cloudUrl, apiUrl, credential, timeoutMs: readTimeout(env, warnings), warnings };
}

/**
 * What may be said about the configuration out loud.
 *
 * The credential is not in it, in any form — not masked, not its length, not a
 * prefix. AC10, and the reason is that this object is what `app_doctor` prints
 * into a transcript an agent may forward anywhere.
 */
export function describeConfig(config: AppConfig): {
  cloudUrl: string;
  apiUrl: string;
  apiIsSeparateOrigin: boolean;
  credentialConfigured: boolean;
  timeoutMs: number;
  warnings: string[];
} {
  return {
    cloudUrl: config.cloudUrl,
    apiUrl: config.apiUrl,
    apiIsSeparateOrigin: config.apiUrl !== config.cloudUrl,
    credentialConfigured: config.credential.length > 0,
    timeoutMs: config.timeoutMs,
    warnings: config.warnings,
  };
}
