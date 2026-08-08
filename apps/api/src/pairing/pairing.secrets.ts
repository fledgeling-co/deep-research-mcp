import { createHmac, randomBytes, randomInt, timingSafeEqual } from 'node:crypto';
import { Inject, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

/**
 * The secrets layer for pairing.
 *
 * Two things are hashed here and neither is reversible on purpose:
 *
 * - **The pairing code.** Stored as an HMAC so a registry dump does not hand an
 *   attacker a set of live codes. It is an HMAC rather than a bare hash because
 *   the code space is 28^9 — small enough to rainbow-table a plain SHA-256 of
 *   in minutes on a GPU, and useless to precompute without the server key.
 * - **The device credential.** 32 random bytes shown once, stored only as an
 *   HMAC, mirroring `apps/web/lib/auth-server.ts`. CP §4 A02.
 *
 * Both are deterministic (not bcrypt/argon2) because both must be *looked up*
 * by value on the hot path, and both are already full-entropy secrets rather
 * than user-chosen passwords — the property a slow KDF buys is protection
 * against guessing a low-entropy input, which does not apply.
 */
@Injectable()
export class PairingSecrets {
  private static readonly logger = new Logger(PairingSecrets.name);

  private readonly secret: Buffer;

  constructor(@Inject(ConfigService) config: ConfigService) {
    const configured = config.get<string>('PAIRING_HMAC_SECRET');

    if (configured !== undefined && configured.length >= 32) {
      this.secret = Buffer.from(configured, 'utf8');
      return;
    }

    if (config.get<string>('NODE_ENV') === 'production') {
      // Fail at boot rather than at the first redemption. An ephemeral secret in
      // production would silently invalidate every code on every deploy and
      // every replica would disagree with the others about the same code.
      throw new Error('PAIRING_HMAC_SECRET must be set (>=32 chars) in production');
    }

    this.secret = randomBytes(32);
    PairingSecrets.logger.warn(
      'PAIRING_HMAC_SECRET is unset — using an ephemeral key. Pairing codes and device credentials will not survive a restart.',
    );
  }

  /** The stored form of a pairing code. Input must already be normalised. */
  hashCode(normalisedCode: string): string {
    return createHmac('sha256', this.secret).update(`code:${normalisedCode}`).digest('hex');
  }

  /** The stored form of a device credential. */
  hashCredential(credential: string): string {
    return createHmac('sha256', this.secret).update(`cred:${credential}`).digest('hex');
  }

  /** A fresh device credential. Returned to the device once, never stored raw. */
  issueCredential(): string {
    return randomBytes(32).toString('base64url');
  }

  /** An opaque handle the issuer polls its own code's state with. */
  issueOpaqueId(): string {
    return randomBytes(16).toString('base64url');
  }

  /**
   * `crypto.randomInt` rejection-samples internally, so it is free of the modulo
   * bias a `randomBytes(1)[0] % 28` would introduce over the 28-symbol alphabet.
   * Bound as a property so it can be handed straight to the contract's
   * `generatePairingCode`, which takes the RNG injected.
   */
  readonly randomInt = (maxExclusive: number): number => randomInt(maxExclusive);
}

/**
 * Constant-time compare of two hex digests.
 *
 * Both values here are looked up by an indexed equality match, so the timing
 * channel this closes is narrow. It is closed anyway because the cost is one
 * function call and the alternative is a reviewer having to reason about why a
 * `===` on a secret is acceptable this time.
 */
export function digestsMatch(a: string, b: string): boolean {
  const left = Buffer.from(a, 'utf8');
  const right = Buffer.from(b, 'utf8');
  if (left.length !== right.length) return false;
  return timingSafeEqual(left, right);
}
