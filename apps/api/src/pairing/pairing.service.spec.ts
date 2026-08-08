import { ConfigService } from '@nestjs/config';
import {
  CODE_TTL_MS,
  MAX_REDEEM_ATTEMPTS,
  MAX_REDEEM_ATTEMPTS_PER_ADDRESS,
  REDEEM_LOCKOUT_MS,
  formatPairingCode,
  isWellFormedPairingCode,
} from '@dossier/contract';
import {
  MemoryDeviceStore,
  MemoryPairingCodeStore,
  MemoryRedeemAttemptStore,
} from '../persistence/memory.stores';
import { PairingSecrets } from './pairing.secrets';
import { PairingError, PairingService } from './pairing.service';

const T0 = Date.UTC(2026, 7, 8, 14, 21, 0);

function build() {
  const codes = new MemoryPairingCodeStore();
  const attempts = new MemoryRedeemAttemptStore();
  const devices = new MemoryDeviceStore();
  const secrets = new PairingSecrets(
    new ConfigService({ PAIRING_HMAC_SECRET: 'a'.repeat(48), NODE_ENV: 'test' }),
  );
  return { codes, attempts, devices, service: new PairingService(codes, attempts, devices, secrets) };
}

const redeemer = { kind: 'ios' as const, name: 'iPhone (Luke)', installationId: 'install-aaaa', ip: '10.0.0.9' };

describe('PairingService.issue', () => {
  it('creates a fleet for the first Mac, which has no credential to present', async () => {
    const { service } = build();
    const result = await service.issue({ fleetId: null, transport: 'cloud', lanHost: null, now: T0 });

    expect(result.fleetId).toMatch(/^flt_/);
    expect(isWellFormedPairingCode(result.issued.code)).toBe(true);
    expect(result.issued.expiresAt - result.issued.issuedAt).toBe(CODE_TTL_MS);
  });

  it('formats to the shape the mock prints', async () => {
    const { service } = build();
    const { issued } = await service.issue({ fleetId: null, transport: 'cloud', lanHost: null, now: T0 });
    // `K7M · 4QP · 92X`
    expect(formatPairingCode(issued.code)).toMatch(/^[^ ]{3} · [^ ]{3} · [^ ]{3}$/);
  });

  it('never stores the code itself', async () => {
    const { service, codes } = build();
    const { fleetId, issued } = await service.issue({
      fleetId: null,
      transport: 'cloud',
      lanHost: null,
      now: T0,
    });
    const stored = await codes.findByCodeId(fleetId, issued.codeId);
    expect(stored).not.toBeNull();
    expect(JSON.stringify(stored)).not.toContain(issued.code);
  });

  it('refuses a LAN code pointed at a public host', async () => {
    const { service } = build();
    // A printed QR aimed at a public host makes the scanning phone POST the
    // pairing code to a stranger's server.
    await expect(
      service.issue({ fleetId: 'flt_x', transport: 'lan', lanHost: 'evil.example.com', now: T0 }),
    ).rejects.toBeInstanceOf(PairingError);
  });

  it('accepts a LAN code on a private host and encodes it in the QR payload', async () => {
    const { service } = build();
    const { issued } = await service.issue({
      fleetId: 'flt_x',
      transport: 'lan',
      lanHost: '192.168.1.24:7788',
      now: T0,
    });
    expect(issued.uri).toContain('transport=lan');
    expect(issued.uri).toContain('192.168.1.24');
  });

  it('caps the live codes one issuer may hold', async () => {
    const { service } = build();
    for (let i = 0; i < 3; i += 1) {
      await service.issue({ fleetId: 'flt_x', transport: 'cloud', lanHost: null, now: T0 });
    }
    await expect(
      service.issue({ fleetId: 'flt_x', transport: 'cloud', lanHost: null, now: T0 }),
    ).rejects.toMatchObject({ code: 'too-many-live-codes' });
  });
});

describe('PairingService.redeem — A1, refused with a reason', () => {
  it('pairs a device with a live code and returns a credential once', async () => {
    const { service } = build();
    const { fleetId, issued } = await service.issue({
      fleetId: null,
      transport: 'cloud',
      lanHost: null,
      now: T0,
    });

    const result = await service.redeem({ submittedCode: issued.code, ...redeemer, now: T0 + 1_000 });

    expect(result.status).toBe(200);
    expect(result.response.ok).toBe(true);
    if (!result.response.ok) throw new Error('expected a pair');
    expect(result.response.fleetId).toBe(fleetId);
    expect(result.response.credential.length).toBeGreaterThan(20);
    expect(result.response.device.name).toBe('iPhone (Luke)');
  });

  it('accepts the code as it is DISPLAYED, separators and all', async () => {
    const { service } = build();
    const { issued } = await service.issue({ fleetId: null, transport: 'cloud', lanHost: null, now: T0 });

    // A user who copies `K7M · 4QP · 92X` off the screen has not got it wrong,
    // and must not burn one of five attempts on our own formatting.
    const result = await service.redeem({
      submittedCode: formatPairingCode(issued.code).toLowerCase(),
      ...redeemer,
      now: T0 + 1_000,
    });
    expect(result.response.ok).toBe(true);
  });

  it('refuses an expired code WITH the reason, the times, and the attempts left', async () => {
    const { service } = build();
    const { issued } = await service.issue({ fleetId: null, transport: 'cloud', lanHost: null, now: T0 });

    const result = await service.redeem({
      submittedCode: issued.code,
      ...redeemer,
      now: T0 + CODE_TTL_MS + 1,
    });

    expect(result.response.ok).toBe(false);
    if (result.response.ok) throw new Error('expected a refusal');
    expect(result.response.reason).toBe('expired');
    // The criterion is the reason, so the body carries the evidence a surface
    // needs to write "Issued 14:21, expired 14:26" without inventing anything.
    expect(result.response.issuedAt).toBe(T0);
    expect(result.response.expiresAt).toBe(T0 + CODE_TTL_MS);
    expect(result.response.message).toContain('14:26');
    expect(result.response.message).toContain('nothing was paired');
    expect(result.response.attemptsRemaining).toBe(MAX_REDEEM_ATTEMPTS - 1);
  });

  it('does not pair on an expired code', async () => {
    const { service, devices } = build();
    const { fleetId, issued } = await service.issue({
      fleetId: null,
      transport: 'cloud',
      lanHost: null,
      now: T0,
    });
    await service.redeem({ submittedCode: issued.code, ...redeemer, now: T0 + CODE_TTL_MS + 1 });
    expect(await devices.countByFleet(fleetId)).toBe(0);
  });

  it('refuses an unknown code without saying whether one exists at that length', async () => {
    const { service } = build();
    const result = await service.redeem({ submittedCode: 'K7M4QP92X', ...redeemer, now: T0 });
    expect(result.response.ok).toBe(false);
    if (result.response.ok) throw new Error('expected a refusal');
    expect(result.response.reason).toBe('unknown');
  });

  it('names a malformed code as malformed rather than spending the guess silently', async () => {
    const { service } = build();
    const result = await service.redeem({ submittedCode: 'nope', ...redeemer, now: T0 });
    expect(result.response.ok).toBe(false);
    if (result.response.ok) throw new Error('expected a refusal');
    expect(result.response.reason).toBe('malformed');
  });
});

describe('PairingService.redeem — single use', () => {
  it('lets exactly one of two phones racing the same code win', async () => {
    const { service } = build();
    const { issued } = await service.issue({ fleetId: null, transport: 'cloud', lanHost: null, now: T0 });

    const [a, b] = await Promise.all([
      service.redeem({
        submittedCode: issued.code,
        kind: 'ios',
        name: 'Phone A',
        installationId: 'install-a-aaa',
        ip: '10.0.0.1',
        now: T0 + 1,
      }),
      service.redeem({
        submittedCode: issued.code,
        kind: 'ios',
        name: 'Phone B',
        installationId: 'install-b-bbb',
        ip: '10.0.0.2',
        now: T0 + 1,
      }),
    ]);

    const wins = [a, b].filter((r) => r.response.ok);
    expect(wins).toHaveLength(1);
    const loser = [a, b].find((r) => !r.response.ok);
    expect(loser?.response).toMatchObject({ ok: false, reason: 'spent' });
  });

  it('refuses a second redemption of a spent code', async () => {
    const { service } = build();
    const { issued } = await service.issue({ fleetId: null, transport: 'cloud', lanHost: null, now: T0 });
    await service.redeem({ submittedCode: issued.code, ...redeemer, now: T0 + 1 });

    const second = await service.redeem({
      submittedCode: issued.code,
      kind: 'ios',
      name: 'Another phone',
      installationId: 'install-cccc',
      ip: '10.0.0.3',
      now: T0 + 2,
    });
    expect(second.response).toMatchObject({ ok: false, reason: 'spent' });
  });
});

describe('PairingService.redeem — the attempt cap', () => {
  const wrong = 'K7M4QP92X';

  it('costs an attempt to be told a code expired, exactly as a wrong code does', async () => {
    const { service } = build();
    const { issued } = await service.issue({ fleetId: null, transport: 'cloud', lanHost: null, now: T0 });
    const late = T0 + CODE_TTL_MS + 1;

    const first = await service.redeem({ submittedCode: issued.code, ...redeemer, now: late });
    const second = await service.redeem({ submittedCode: wrong, ...redeemer, now: late });

    // An attempt counter that only rises on one branch is itself an oracle.
    expect(first.response).toMatchObject({ attemptsRemaining: MAX_REDEEM_ATTEMPTS - 1 });
    expect(second.response).toMatchObject({ attemptsRemaining: MAX_REDEEM_ATTEMPTS - 2 });
  });

  it('locks the device out after five wrong codes, and says until when', async () => {
    const { service } = build();
    let last;
    for (let i = 0; i < MAX_REDEEM_ATTEMPTS; i += 1) {
      last = await service.redeem({ submittedCode: wrong, ...redeemer, now: T0 + i });
    }
    expect(last?.response).toMatchObject({ ok: false, reason: 'unknown', attemptsRemaining: 0 });

    const sixth = await service.redeem({ submittedCode: wrong, ...redeemer, now: T0 + 6 });
    expect(sixth.status).toBe(429);
    expect(sixth.response).toMatchObject({ ok: false, reason: 'locked-out' });
    if (sixth.response.ok) throw new Error('expected a refusal');
    expect(sixth.response.lockedUntil).toBeGreaterThan(T0 + REDEEM_LOCKOUT_MS - 10);
  });

  it('refuses a CORRECT code while the device is locked out', async () => {
    const { service } = build();
    const { issued } = await service.issue({ fleetId: null, transport: 'cloud', lanHost: null, now: T0 });
    for (let i = 0; i < MAX_REDEEM_ATTEMPTS + 1; i += 1) {
      await service.redeem({ submittedCode: wrong, ...redeemer, now: T0 + i });
    }

    const correct = await service.redeem({ submittedCode: issued.code, ...redeemer, now: T0 + 10 });
    expect(correct.response).toMatchObject({ ok: false, reason: 'locked-out' });
  });

  it('lets the device try again once the pause has passed', async () => {
    const { service } = build();
    const { issued } = await service.issue({ fleetId: null, transport: 'cloud', lanHost: null, now: T0 });
    for (let i = 0; i < MAX_REDEEM_ATTEMPTS + 1; i += 1) {
      await service.redeem({ submittedCode: wrong, ...redeemer, now: T0 + i });
    }

    // The code itself has expired by then, so the proof that the LOCKOUT lifted
    // is that the refusal is now about the code rather than about the device.
    const after = await service.redeem({
      submittedCode: issued.code,
      ...redeemer,
      now: T0 + REDEEM_LOCKOUT_MS + 1_000,
    });
    expect(after.response).toMatchObject({ ok: false, reason: 'expired' });
  });

  it('does not let a rotated installation id buy UNBOUNDED attempts from one address', async () => {
    const { service } = build();
    for (let i = 0; i < MAX_REDEEM_ATTEMPTS_PER_ADDRESS; i += 1) {
      await service.redeem({
        submittedCode: wrong,
        kind: 'ios',
        name: 'Phone',
        installationId: `install-rotate-${i}`,
        ip: '10.0.0.9',
        now: T0 + i,
      });
    }
    const next = await service.redeem({
      submittedCode: wrong,
      kind: 'ios',
      name: 'Phone',
      installationId: 'install-rotate-final',
      ip: '10.0.0.9',
      now: T0 + 100,
    });
    expect(next.status).toBe(429);
  });

  it('does not lock out the rest of a household when one phone mistypes five times', async () => {
    // One shared cap would do exactly that, and the other phones would have no
    // way to find out why they had been paused.
    const { service } = build();
    const { issued } = await service.issue({ fleetId: null, transport: 'cloud', lanHost: null, now: T0 });

    for (let i = 0; i < MAX_REDEEM_ATTEMPTS + 1; i += 1) {
      await service.redeem({ submittedCode: wrong, ...redeemer, now: T0 + i });
    }
    expect((await service.redeem({ submittedCode: wrong, ...redeemer, now: T0 + 9 })).status).toBe(429);

    const housemate = await service.redeem({
      submittedCode: issued.code,
      kind: 'ios',
      name: 'Another phone in the house',
      installationId: 'install-housemate',
      ip: redeemer.ip,
      now: T0 + 10,
    });
    expect(housemate.response.ok).toBe(true);
  });

  it('clears the counter when a device proves it was not guessing', async () => {
    const { service, attempts } = build();
    const { issued } = await service.issue({ fleetId: null, transport: 'cloud', lanHost: null, now: T0 });
    await service.redeem({ submittedCode: wrong, ...redeemer, now: T0 });
    await service.redeem({ submittedCode: issued.code, ...redeemer, now: T0 + 1 });

    expect(await attempts.peek(`redeem:install:${redeemer.installationId}`, T0 + 2)).toEqual({
      attemptsUsed: 0,
      lockedUntil: null,
    });
  });
});

describe('PairingService.codeState — the issuer polling its own code', () => {
  it('walks live -> expired', async () => {
    const { service } = build();
    const { fleetId, issued } = await service.issue({
      fleetId: null,
      transport: 'cloud',
      lanHost: null,
      now: T0,
    });

    expect((await service.codeState(fleetId, issued.codeId, T0 + 1_000)).state).toBe('live');
    expect((await service.codeState(fleetId, issued.codeId, T0 + CODE_TTL_MS)).state).toBe('expired');
  });

  it('reports spent once a device has paired with it', async () => {
    const { service } = build();
    const { fleetId, issued } = await service.issue({
      fleetId: null,
      transport: 'cloud',
      lanHost: null,
      now: T0,
    });
    await service.redeem({ submittedCode: issued.code, ...redeemer, now: T0 + 1 });

    expect((await service.codeState(fleetId, issued.codeId, T0 + 2)).state).toBe('spent');
  });

  it('will not show one fleet another fleet’s code', async () => {
    const { service } = build();
    const { issued } = await service.issue({ fleetId: null, transport: 'cloud', lanHost: null, now: T0 });
    await expect(service.codeState('flt_someone_else', issued.codeId, T0)).rejects.toMatchObject({
      code: 'unknown-code',
    });
  });
});
