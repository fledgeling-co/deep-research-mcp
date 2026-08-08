import { Injectable } from '@nestjs/common';
import { ThrottlerGuard } from '@nestjs/throttler';
import type { Request } from 'express';

type AuthedRequest = Request & { deviceIdentity?: { deviceId: string } };

/**
 * Rate-limit by DEVICE when the caller has one, and by address only when it
 * does not.
 *
 * The default tracker is the IP, and for these routes that is the wrong key in
 * both directions. It is too loose against one device hammering an endpoint
 * from a changing address, and too tight against a household or an office
 * where every device shares one NAT address — there, one Mac adding machines
 * to its fleet consumes the whole allowance and the others are refused for
 * something they did not do.
 *
 * The unauthenticated bootstrap still tracks by address, because there is no
 * device yet and the address is the only thing an abuser has to spend.
 *
 * Nest resolves guards in order, so `DeviceCredentialGuard` has already run and
 * put the identity on the request by the time this reads it.
 */
@Injectable()
export class DeviceThrottlerGuard extends ThrottlerGuard {
  protected override getTracker(req: AuthedRequest): Promise<string> {
    const deviceId = req.deviceIdentity?.deviceId;
    if (deviceId !== undefined) return Promise.resolve(`device:${deviceId}`);
    return Promise.resolve(`ip:${req.ip ?? 'unknown'}`);
  }
}
