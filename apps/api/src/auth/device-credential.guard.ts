import { CanActivate, ExecutionContext, Inject, Injectable, UnauthorizedException, createParamDecorator } from '@nestjs/common';
import type { Request } from 'express';
import { DEVICE_STORE, type DeviceStore } from '../pairing/ports';
import { PairingSecrets } from '../pairing/pairing.secrets';

/** Who the request is. Established once, by the guard, and never re-derived. */
export type DeviceIdentity = { deviceId: string; fleetId: string };

type AuthedRequest = Request & { deviceIdentity?: DeviceIdentity };

/**
 * Authenticates a device by its pairing credential.
 *
 * The credential is the 32 random bytes handed back once at redemption. Only
 * its HMAC is stored, so this is a lookup by hash — a registry leak yields
 * hashes, not usable credentials.
 *
 * The guard's real job is the second line: it establishes the `fleetId`, which
 * every downstream query then filters on. Authorisation in this feature is
 * entirely "does this row belong to the caller's fleet", and the only way that
 * holds under refactoring is for the fleet id to come from the credential and
 * never from the request body (CP §4 A01).
 */
@Injectable()
export class DeviceCredentialGuard implements CanActivate {
  constructor(
    @Inject(DEVICE_STORE) private readonly devices: DeviceStore,
    @Inject(PairingSecrets) private readonly secrets: PairingSecrets,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<AuthedRequest>();
    const credential = bearerFrom(request);
    if (credential === null) throw new UnauthorizedException('A device credential is required');

    const doc = await this.devices.findByCredentialHmac(this.secrets.hashCredential(credential));
    if (doc === null) throw new UnauthorizedException('That device credential is not recognised');

    request.deviceIdentity = { deviceId: doc.id, fleetId: doc.fleetId };
    return true;
  }
}

/**
 * Optional variant for `POST /v1/pairing/codes`, which a brand-new Mac calls
 * before it has any credential at all — that call is what creates the fleet.
 * An unknown credential is still rejected; a missing one means "bootstrap".
 */
@Injectable()
export class OptionalDeviceCredentialGuard implements CanActivate {
  constructor(
    @Inject(DEVICE_STORE) private readonly devices: DeviceStore,
    @Inject(PairingSecrets) private readonly secrets: PairingSecrets,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<AuthedRequest>();
    const credential = bearerFrom(request);
    if (credential === null) return true;

    const doc = await this.devices.findByCredentialHmac(this.secrets.hashCredential(credential));
    if (doc === null) throw new UnauthorizedException('That device credential is not recognised');

    request.deviceIdentity = { deviceId: doc.id, fleetId: doc.fleetId };
    return true;
  }
}

function bearerFrom(request: Request): string | null {
  const header = request.headers.authorization;
  if (typeof header !== 'string') return null;
  const [scheme, value] = header.split(' ');
  if (scheme?.toLowerCase() !== 'bearer' || value === undefined || value.length === 0) return null;
  return value;
}

/** `@CallerDevice() identity: DeviceIdentity | null` */
export const CallerDevice = createParamDecorator(
  (_data: unknown, context: ExecutionContext): DeviceIdentity | null =>
    context.switchToHttp().getRequest<AuthedRequest>().deviceIdentity ?? null,
);
