import { describe, expect, it } from 'vitest';
import {
  API_URL_VAR,
  CLOUD_URL_VAR,
  CREDENTIAL_VAR,
  ConfigError,
  DEFAULT_TIMEOUT_MS,
  TIMEOUT_VAR,
  describeConfig,
  loadConfig,
} from './config.js';

const base = {
  [CLOUD_URL_VAR]: 'https://app.dossier.fledgeling.app',
  [CREDENTIAL_VAR]: 'cred_abcdefghijklmnopqrstuvwxyz012345',
};

describe('loadConfig', () => {
  it('names the variable it is missing rather than failing generically', () => {
    expect(() => loadConfig({ [CREDENTIAL_VAR]: 'x' })).toThrow(ConfigError);
    expect(() => loadConfig({ [CREDENTIAL_VAR]: 'x' })).toThrow(/DOSSIER_CLOUD_URL is required/);
    expect(() => loadConfig({ [CLOUD_URL_VAR]: base[CLOUD_URL_VAR] })).toThrow(
      /DOSSIER_DEVICE_CREDENTIAL is required/,
    );
  });

  it('treats a present-but-empty variable as absent (CP §6.8)', () => {
    expect(() => loadConfig({ ...base, [CLOUD_URL_VAR]: '' })).toThrow(/DOSSIER_CLOUD_URL is required/);
    expect(() => loadConfig({ ...base, [CREDENTIAL_VAR]: '   ' })).toThrow(
      /DOSSIER_DEVICE_CREDENTIAL is required/,
    );
  });

  it('defaults the api origin to the cloud origin', () => {
    const config = loadConfig(base);
    expect(config.apiUrl).toBe('https://app.dossier.fledgeling.app');
    expect(describeConfig(config).apiIsSeparateOrigin).toBe(false);
  });

  it('takes a separate api origin when one is given', () => {
    const config = loadConfig({ ...base, [API_URL_VAR]: 'http://api.dossier.local' });
    expect(config.cloudUrl).toBe('https://app.dossier.fledgeling.app');
    expect(config.apiUrl).toBe('http://api.dossier.local');
    expect(describeConfig(config).apiIsSeparateOrigin).toBe(true);
  });

  it('strips trailing slashes so no path can become protocol-relative', () => {
    expect(loadConfig({ ...base, [CLOUD_URL_VAR]: 'http://localhost:3100///' }).cloudUrl).toBe(
      'http://localhost:3100',
    );
    expect(loadConfig({ ...base, [CLOUD_URL_VAR]: 'https://example.test/dossier/' }).cloudUrl).toBe(
      'https://example.test/dossier',
    );
  });

  // AC4: a self-hosted or localhost origin works with no code change.
  it.each([
    'http://localhost:3100',
    'http://127.0.0.1:3100',
    'https://dossier.example.com',
    'http://dossier.local',
    'http://192.168.1.40:3100',
  ])('accepts %s as a deployment origin', (origin) => {
    expect(loadConfig({ ...base, [CLOUD_URL_VAR]: origin }).cloudUrl).toBe(origin);
  });

  it('refuses a non-http scheme and a non-URL', () => {
    expect(() => loadConfig({ ...base, [CLOUD_URL_VAR]: 'ftp://example.test' })).toThrow(
      /must be http or https/,
    );
    expect(() => loadConfig({ ...base, [CLOUD_URL_VAR]: 'app.dossier.fledgeling.app' })).toThrow(
      /is not a URL/,
    );
  });

  it('warns about clear-text credentials on a public host, and still starts', () => {
    const config = loadConfig({ ...base, [CLOUD_URL_VAR]: 'http://dossier.example.com' });
    expect(config.cloudUrl).toBe('http://dossier.example.com');
    expect(config.warnings.join(' ')).toMatch(/travels in clear/);
  });

  it.each(['http://localhost:3100', 'http://10.0.0.5', 'http://172.16.4.4', 'http://dossier.local'])(
    'does not warn about %s — loopback and LAN are the free tier',
    (origin) => {
      expect(loadConfig({ ...base, [CLOUD_URL_VAR]: origin }).warnings).toEqual([]);
    },
  );

  it('clamps an out-of-range timeout and says so instead of using it', () => {
    expect(loadConfig(base).timeoutMs).toBe(DEFAULT_TIMEOUT_MS);
    expect(loadConfig({ ...base, [TIMEOUT_VAR]: '5000' }).timeoutMs).toBe(5000);
    const silly = loadConfig({ ...base, [TIMEOUT_VAR]: '3' });
    expect(silly.timeoutMs).toBe(DEFAULT_TIMEOUT_MS);
    expect(silly.warnings.join(' ')).toMatch(/DOSSIER_TIMEOUT_MS/);
  });
});

describe('describeConfig', () => {
  // AC10. The credential is what an attacker wants out of a transcript, and
  // `app_doctor`'s output is a transcript an agent may forward anywhere.
  it('carries no trace of the credential — not masked, not a length, not a prefix', () => {
    const credential = 'cred_SUPERSECRETVALUE0123456789abcdef';
    const described = describeConfig(loadConfig({ ...base, [CREDENTIAL_VAR]: credential }));
    const serialised = JSON.stringify(described);
    expect(serialised).not.toContain(credential);
    expect(serialised).not.toContain('SUPERSECRET');
    expect(serialised).not.toContain(credential.slice(0, 8));
    expect(serialised).not.toContain(String(credential.length));
    expect(described.credentialConfigured).toBe(true);
  });
});
