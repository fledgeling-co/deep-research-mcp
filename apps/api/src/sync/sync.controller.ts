import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Put,
  UnauthorizedException,
  UseGuards,
} from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { syncEnvelopeSchema, type SyncEnvelope } from '@dossier/contract';
import { BadRequestException } from '@nestjs/common';
import {
  CallerDevice,
  DeviceCredentialGuard,
  type DeviceIdentity,
} from '../auth/device-credential.guard';
import { SyncService } from './sync.service';

/**
 * The settings envelope, over the wire.
 *
 * Every route is device-authenticated and scoped to the fleet the credential
 * resolved to. **There is no route that takes a fleet id from the caller**
 * (CP §4 A01) — the envelope is the user's keys, and an endpoint that let a
 * caller name whose envelope to read would be the worst IDOR in the product.
 *
 * The body is validated by the contract's own Zod schema rather than by a
 * class-validator DTO, deliberately. The envelope is a recursive shape whose
 * strictness IS the security property — `sealedSecretSchema` is `.strict()` so
 * an extra field carrying a plaintext is a parse failure — and restating that
 * in decorators would be a second, weaker copy of it.
 *
 * Rate limits are per route (CP §6.11): a read rides the client's poll and
 * needs headroom; a write is a person changing a setting.
 */
@Controller('v1')
@UseGuards(DeviceCredentialGuard)
export class SyncController {
  constructor(private readonly sync: SyncService) {}

  @Get('sync')
  async read(@CallerDevice() caller: DeviceIdentity | null): Promise<SyncEnvelope> {
    return this.sync.read(required(caller).fleetId);
  }

  @Put('sync')
  @Throttle({ default: { limit: 60, ttl: 60_000 } })
  async write(
    @Body() body: unknown,
    @CallerDevice() caller: DeviceIdentity | null,
  ): Promise<SyncEnvelope> {
    const parsed = syncEnvelopeSchema.safeParse(body);
    if (!parsed.success) {
      // The reason is not echoed. A Zod issue path on this endpoint would tell
      // a caller exactly which field shape to try next, and the only thing
      // anyone gains from that is a faster search for a field that accepts a
      // plaintext.
      throw new BadRequestException('That is not a valid settings envelope');
    }
    return this.sync.write(required(caller).fleetId, parsed.data, Date.now());
  }

  /** "Stop and remove from my account" — the second outcome on the turn-off sheet. */
  @Delete('sync')
  @HttpCode(204)
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  async forget(@CallerDevice() caller: DeviceIdentity | null): Promise<void> {
    await this.sync.forget(required(caller).fleetId);
  }
}

function required(caller: DeviceIdentity | null): DeviceIdentity {
  // The guard has already run, so this is unreachable in practice — but the
  // type says nullable and narrowing it with a `!` would make a future guard
  // change a silent authorisation hole rather than a 401.
  if (caller === null) throw new UnauthorizedException('A device credential is required');
  return caller;
}
