import { randomBytes } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import {
  CODE_TTL_MS,
  MAX_LIVE_CODES_PER_ISSUER,
  MAX_REDEEM_ATTEMPTS,
  MAX_REDEEM_ATTEMPTS_PER_ADDRESS,
  attemptsRemaining,
  capabilitiesFor,
  decideRedemption,
  formatPairingCode,
  generatePairingCode,
  isPrivateLanHost,
  lockoutExpiryFrom,
  normalisePairingCode,
  pairingCodeState,
  toPairingUri,
  type CodeStateResponse,
  type DeviceKind,
  type IssuedCode,
  type RedeemResponse,
} from '@dossier/contract';
import { digestsMatch, PairingSecrets } from './pairing.secrets';
import {
  DEVICE_STORE,
  PAIRING_CODE_STORE,
  REDEEM_ATTEMPT_STORE,
  type DeviceStore,
  type PairingCodeStore,
  type RedeemAttemptStore,
} from './ports';

/** Raised for the cases a controller must turn into a 4xx rather than a refusal body. */
export class PairingError extends Error {
  constructor(
    readonly code: 'too-many-live-codes' | 'bad-lan-host' | 'unknown-code',
    message: string,
  ) {
    super(message);
    this.name = 'PairingError';
  }
}

export type IssueInput = {
  fleetId: string | null;
  transport: 'lan' | 'cloud';
  lanHost: string | null;
  now: number;
};

export type IssueResult = { fleetId: string; issued: IssuedCode };

export type RedeemInput = {
  submittedCode: string;
  kind: DeviceKind;
  name: string;
  /** Client-generated, stable per install. What the mock's "this device" means. */
  installationId: string;
  /** Request IP. Closes the hole a rotating installation id would otherwise open. */
  ip: string;
  now: number;
};

export type RedeemResult = { response: RedeemResponse; status: 200 | 401 | 429 };

@Injectable()
export class PairingService {
  constructor(
    @Inject(PAIRING_CODE_STORE) private readonly codes: PairingCodeStore,
    @Inject(REDEEM_ATTEMPT_STORE) private readonly attempts: RedeemAttemptStore,
    @Inject(DEVICE_STORE) private readonly devices: DeviceStore,
    @Inject(PairingSecrets) private readonly secrets: PairingSecrets,
  ) {}

  // ── issue ──────────────────────────────────────────────────────────────────

  /**
   * A fleet id is allocated here when the caller has none: the first Mac to ask
   * for a code creates the fleet it will own. That is what "no account is
   * required" means in storage terms — the fleet id IS the anonymous account
   * (spec §6.1), and `DOS-cloud-sync` later claims one into a real account.
   */
  async issue(input: IssueInput): Promise<IssueResult> {
    const { transport, lanHost, now } = input;

    if (transport === 'lan' && (lanHost === null || !isPrivateLanHost(lanHost))) {
      // A QR pointing at a public host would make the scanning phone POST the
      // pairing code to a stranger's server — SSRF with the allowlist inverted
      // (CP §4 A10). Refused at issue as well as at parse, so a bad host never
      // reaches a printed code.
      throw new PairingError('bad-lan-host', 'A LAN pairing code needs a private LAN host');
    }

    const fleetId = input.fleetId ?? `flt_${randomBytes(12).toString('base64url')}`;

    if (input.fleetId !== null) {
      const live = await this.codes.countLive(fleetId, now);
      if (live >= MAX_LIVE_CODES_PER_ISSUER) {
        throw new PairingError(
          'too-many-live-codes',
          `Only ${MAX_LIVE_CODES_PER_ISSUER} pairing codes can be live at once. Wait for one to expire.`,
        );
      }
    }

    const code = generatePairingCode(this.secrets.randomInt);
    const codeId = this.secrets.issueOpaqueId();
    const expiresAt = now + CODE_TTL_MS;

    await this.codes.insert({
      codeId,
      codeHmac: this.secrets.hashCode(code),
      fleetId,
      transport,
      lanHost: transport === 'lan' ? lanHost : null,
      issuedAt: now,
      expiresAt,
      consumedAt: null,
    });

    return {
      fleetId,
      issued: {
        codeId,
        code,
        issuedAt: now,
        expiresAt,
        uri: toPairingUri({ code, transport, lanHost: transport === 'lan' ? lanHost : null }),
      },
    };
  }

  /** The issuer polling its own code — the countdown and the spent frame. */
  async codeState(fleetId: string, codeId: string, now: number): Promise<CodeStateResponse> {
    const doc = await this.codes.findByCodeId(fleetId, codeId);
    if (doc === null) throw new PairingError('unknown-code', 'That code is no longer on file.');

    return {
      codeId: doc.codeId,
      state: pairingCodeState(doc, now),
      issuedAt: doc.issuedAt,
      expiresAt: doc.expiresAt,
      now,
    };
  }

  // ── redeem ─────────────────────────────────────────────────────────────────

  /**
   * Redemption, in the order the order matters.
   *
   * The attempt counter is incremented **before** the code is looked up, and on
   * every branch. An attempt counter that only rises when the code is wrong is
   * itself an oracle: a guesser learns from the counter what the response body
   * was careful not to say (CP §6.1). It costs an attempt to be told a code
   * expired, and that is deliberate.
   *
   * Two counters are kept, with different caps. The installation counter is the
   * five the mock promises a device. The address counter exists only because an
   * installation id is client-generated and an attacker who rotates it would
   * otherwise have unbounded attempts — it is five devices' worth, because one
   * shared cap would lock out a whole household the moment one person mistyped.
   */
  async redeem(input: RedeemInput): Promise<RedeemResult> {
    const { now } = input;
    const installKey = `redeem:install:${input.installationId}`;
    const ipKey = `redeem:ip:${input.ip}`;

    const priorInstall = await this.attempts.peek(installKey, now);
    const priorAddress = await this.attempts.peek(ipKey, now);
    const priorLock = laterLock(priorInstall.lockedUntil, priorAddress.lockedUntil);
    if (priorLock !== null && now < priorLock) return this.lockedOut(priorLock);

    const install = await this.attempts.recordAttempt(installKey, now);
    const address = await this.attempts.recordAttempt(ipKey, now);

    // The two counters have DIFFERENT caps on purpose. Five is what the mock
    // promises a device. The address counter exists only to stop a rotated
    // installation id buying unbounded attempts, so it is five devices' worth —
    // one cap for both would lock out a whole household the moment one person
    // mistyped five times.
    if (install.attemptsUsed > MAX_REDEEM_ATTEMPTS) {
      await this.attempts.lock(installKey, lockoutExpiryFrom(now));
      return this.lockedOut(lockoutExpiryFrom(now));
    }
    if (address.attemptsUsed > MAX_REDEEM_ATTEMPTS_PER_ADDRESS) {
      await this.attempts.lock(ipKey, lockoutExpiryFrom(now));
      return this.lockedOut(lockoutExpiryFrom(now));
    }

    const state = { attemptsUsed: install.attemptsUsed, lockedUntil: null };

    const code = normalisePairingCode(input.submittedCode);
    const codeHmac = this.secrets.hashCode(code);
    const found = await this.codes.findByHmac(codeHmac);
    // Deterministic HMACs are looked up by an indexed equality match, so this
    // re-check is belt and braces rather than the control. It is here so the
    // comparison of a secret is visibly constant-time at the one place a reader
    // will look for it.
    const record = found !== null && digestsMatch(found.codeHmac, codeHmac) ? found : null;

    const decision = decideRedemption({
      submittedCode: input.submittedCode,
      record,
      attempts: { attemptsUsed: state.attemptsUsed, lockedUntil: null },
      now,
    });

    if (!decision.ok) {
      if (install.attemptsUsed >= MAX_REDEEM_ATTEMPTS) {
        // The fifth wrong code both fails and starts the pause, so the device is
        // told the pause has begun instead of discovering it on the next try.
        await this.attempts.lock(installKey, lockoutExpiryFrom(now));
      }
      if (address.attemptsUsed >= MAX_REDEEM_ATTEMPTS_PER_ADDRESS) {
        await this.attempts.lock(ipKey, lockoutExpiryFrom(now));
      }
      return { status: decision.reason === 'malformed' ? 200 : 200, response: refusal(decision) };
    }

    // The decision said the code is live; the claim is what makes it single-use.
    // Between those two lines another phone may have redeemed it, which is
    // exactly the race this call resolves rather than assumes away.
    const claimed = await this.codes.claim(codeHmac, now);
    if (claimed === null) {
      return {
        status: 200,
        response: {
          ok: false,
          reason: 'spent',
          message: 'That code has already been used to pair a device. Ask for a new one.',
          attemptsRemaining: attemptsRemaining(state.attemptsUsed),
        },
      };
    }

    const credential = this.secrets.issueCredential();
    const capabilities = capabilitiesFor(input.kind);
    const device = {
      id: `dev_${randomBytes(12).toString('base64url')}`,
      fleetId: claimed.fleetId,
      kind: input.kind,
      name: input.name,
      credentialHmac: this.secrets.hashCredential(credential),
      pairedAt: now,
      // A device that cannot accept work never heartbeats, so it would read as
      // permanently unreachable. Pairing IS its first sighting.
      lastSeenAt: capabilities.acceptsWork ? null : now,
      keyCount: 0,
      signedInRunners: 0,
      runningCount: 0,
    };
    await this.devices.insert(device);

    await Promise.all([this.attempts.clear(installKey), this.attempts.clear(ipKey)]);

    return {
      status: 200,
      response: {
        ok: true,
        fleetId: claimed.fleetId,
        device: {
          id: device.id,
          kind: device.kind,
          name: device.name,
          lastSeenAt: device.lastSeenAt,
          pairedAt: device.pairedAt,
          keyCount: 0,
          signedInRunners: 0,
          runningCount: 0,
          isSelf: true,
        },
        credential,
      },
    };
  }

  private lockedOut(lockedUntil: number): RedeemResult {
    return {
      status: 429,
      response: {
        ok: false,
        reason: 'locked-out',
        message:
          'Too many wrong codes from this device. The pause is what stops a nine-character code from being guessable by anyone within earshot.',
        lockedUntil,
      },
    };
  }
}

/** Whichever lockout ends later, or null when neither is in force. */
function laterLock(a: number | null, b: number | null): number | null {
  return Math.max(a ?? 0, b ?? 0) || null;
}

/**
 * The refusal sentence.
 *
 * A1 is "an expired code is refused **with a reason**", and the mock writes the
 * sentences out: "That code expired at 14:26 … nothing was paired and nothing
 * was sent." The reason is the acceptance criterion, so the message is built
 * from the record's own timestamps rather than being a fixed string per code.
 */
function refusal(decision: Extract<ReturnType<typeof decideRedemption>, { ok: false }>): RedeemResponse {
  switch (decision.reason) {
    case 'malformed':
      return {
        ok: false,
        reason: 'malformed',
        message: `A pairing code is nine characters, grouped in threes like ${formatPairingCode('K7M4QP92X')}.`,
      };
    case 'locked-out':
      return {
        ok: false,
        reason: 'locked-out',
        message: 'Too many wrong codes from this device.',
        lockedUntil: decision.lockedUntil,
      };
    case 'unknown':
      return {
        ok: false,
        reason: 'unknown',
        message: 'That code does not match any code waiting to be paired.',
        attemptsRemaining: decision.attemptsRemaining,
      };
    case 'expired':
      return {
        ok: false,
        reason: 'expired',
        message: `That code expired at ${clockOf(decision.expiresAt)}. It was issued five minutes earlier. Ask the Mac for a new one — nothing was paired and nothing was sent.`,
        attemptsRemaining: decision.attemptsRemaining,
        issuedAt: decision.issuedAt,
        expiresAt: decision.expiresAt,
      };
    case 'spent':
      return {
        ok: false,
        reason: 'spent',
        message: 'That code has already been used to pair a device. Ask for a new one.',
        attemptsRemaining: decision.attemptsRemaining,
      };
    default: {
      const exhaustive: never = decision;
      return exhaustive;
    }
  }
}

/** `14:26` in UTC. The client re-renders in local time; this is the fallback sentence. */
function clockOf(epochMillis: number): string {
  const d = new Date(epochMillis);
  return `${String(d.getUTCHours()).padStart(2, '0')}:${String(d.getUTCMinutes()).padStart(2, '0')}`;
}
