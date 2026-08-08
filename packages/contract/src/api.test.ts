import { describe, expect, it } from 'vitest';
import {
  isPrivateLanHost,
  parsePairingUri,
  redeemRequestSchema,
  renameDeviceRequestSchema,
  toPairingUri,
} from './api';
import { MAX_DEVICE_NAME_LENGTH } from './policy';

describe('isPrivateLanHost — inverted SSRF allowlist', () => {
  it('accepts the ranges a LAN pair can legitimately use', () => {
    for (const host of [
      '192.168.1.20:7757',
      '10.0.0.4',
      '172.16.5.9',
      '172.31.255.255',
      '169.254.10.1',
      'localhost:7757',
      'studio-mac.local',
      '[fe80::1]:7757',
      '[fd00::1]',
    ]) {
      expect(isPrivateLanHost(host), host).toBe(true);
    }
  });

  it('rejects anything routable, because a LAN pair never leaves the LAN', () => {
    for (const host of [
      '203.0.113.5:7757',
      'evil.example.com',
      '8.8.8.8',
      '172.32.0.1', // just outside 172.16/12
      '172.15.0.1',
      '11.0.0.1',
      '1.2.3.4.5',
      '',
    ]) {
      expect(isPrivateLanHost(host), host).toBe(false);
    }
  });
});

describe('the QR payload', () => {
  it('round-trips a cloud pairing', () => {
    const uri = toPairingUri({ code: 'K7M4QP92X', transport: 'cloud', lanHost: null });
    expect(parsePairingUri(uri)).toEqual({ code: 'K7M4QP92X', transport: 'cloud', lanHost: null });
  });

  it('round-trips a LAN pairing with its host', () => {
    const uri = toPairingUri({ code: 'K7M4QP92X', transport: 'lan', lanHost: '192.168.1.20:7757' });
    expect(parsePairingUri(uri)).toEqual({
      code: 'K7M4QP92X',
      transport: 'lan',
      lanHost: '192.168.1.20:7757',
    });
  });

  it('refuses to MINT a LAN uri pointing off the LAN', () => {
    expect(() =>
      toPairingUri({ code: 'K7M4QP92X', transport: 'lan', lanHost: 'evil.example.com' }),
    ).toThrow();
  });

  it('refuses to PARSE a scanned uri pointing off the LAN', () => {
    // A printed QR is attacker-supplied: without this a stranger's poster makes
    // the scanning phone POST a live pairing code to their server.
    expect(parsePairingUri('dossier://pair?code=K7M4QP92X&transport=lan&host=evil.example.com')).toBeNull();
  });

  it('returns null rather than throwing on junk, because a scan is not a bug', () => {
    for (const junk of ['', 'not a uri', 'https://example.com/pair?code=K7M4QP92X', 'dossier://pair']) {
      expect(parsePairingUri(junk)).toBeNull();
    }
  });

  it('normalises a code carried in the uri', () => {
    expect(parsePairingUri('dossier://pair?code=k7m-4qp-92x&transport=cloud')?.code).toBe('K7M4QP92X');
  });
});

describe('request schemas', () => {
  it('accepts the displayed code form and normalises it', () => {
    const parsed = redeemRequestSchema.parse({
      code: 'K7M · 4QP · 92X',
      kind: 'ios',
      name: 'iPhone (Luke)',
    });
    expect(parsed.code).toBe('K7M4QP92X');
  });

  it('rejects a short code', () => {
    expect(
      redeemRequestSchema.safeParse({ code: 'K7M4QP9', kind: 'ios', name: 'x' }).success,
    ).toBe(false);
  });

  it('rejects extra fields so a caller cannot smuggle a fleet id in', () => {
    const r = redeemRequestSchema.safeParse({
      code: 'K7M4QP92X',
      kind: 'ios',
      name: 'iPhone',
      fleetId: 'someone-elses',
    });
    expect(r.success).toBe(false);
  });

  it('caps and trims a device name rather than persisting anything sent', () => {
    expect(renameDeviceRequestSchema.parse({ name: '  Studio Mac  ' }).name).toBe('Studio Mac');
    expect(renameDeviceRequestSchema.safeParse({ name: '' }).success).toBe(false);
    expect(
      renameDeviceRequestSchema.safeParse({ name: 'x'.repeat(MAX_DEVICE_NAME_LENGTH + 1) }).success,
    ).toBe(false);
  });
});

describe('isPrivateLanHost — IPv6', () => {
  // A naive /:\d+$/ strip turns `::1` into `:`, so the loopback check fails and
  // a LAN pair to the local machine reads as an attempt to reach a public host.
  it('accepts a bare IPv6 loopback', () => {
    expect(isPrivateLanHost('::1')).toBe(true);
  });

  it('accepts a bracketed IPv6 loopback with a port', () => {
    expect(isPrivateLanHost('[::1]:7788')).toBe(true);
  });

  it('accepts link-local and unique-local ranges', () => {
    expect(isPrivateLanHost('fe80::1c2d:3e4f')).toBe(true);
    expect(isPrivateLanHost('[fd12:3456::1]:7788')).toBe(true);
  });

  it('still refuses a public IPv6 address', () => {
    expect(isPrivateLanHost('2606:4700:4700::1111')).toBe(false);
  });
});
