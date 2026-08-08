import {
  Body,
  Controller,
  Get,
  HttpCode,
  Post,
  UnauthorizedException,
  UseGuards,
} from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import type { CreditsResponse, TopUpHandoff } from '@dossier/contract';
import {
  CallerDevice,
  DeviceCredentialGuard,
  type DeviceIdentity,
} from '../auth/device-credential.guard';
import { CreditsService } from './credits.service';
import { StartTopUpDto } from './dto/credits.dto';

/**
 * Credits, over the wire.
 *
 * Every route is device-authenticated and scoped by the fleet the credential
 * resolved to. There is no route that takes a fleet id from the caller
 * (CP §4 A01).
 *
 * **There is no route that adds credits.** A balance rises only through
 * `CreditsService.grantFromPayment`, which a verified payment webhook calls;
 * nothing on this controller reaches it. That absence is the control — an
 * endpoint taking `{ cents }` and adding them, however well guarded, is one
 * refactor away from being reachable by anybody who can authenticate a device.
 */
@Controller('v1')
@UseGuards(DeviceCredentialGuard)
export class CreditsController {
  constructor(private readonly credits: CreditsService) {}

  /**
   * The Credits surface, resolved: entitled or gated, never both.
   *
   * The gate is decided here rather than by the client so three clients cannot
   * disagree about it, and so a client that forgot to check cannot render a
   * balance to somebody who has none — the response simply does not carry one.
   */
  @Get('credits')
  async view(@CallerDevice() caller: DeviceIdentity | null): Promise<CreditsResponse> {
    const identity = required(caller);
    return {
      view: await this.credits.viewFor(identity.fleetId),
      now: Date.now(),
    };
  }

  /**
   * Begin buying credits. Returns a handoff, or a stated refusal.
   *
   * 200 on a refusal rather than 4xx: "you are not subscribed" and "card
   * payments are not connected yet" are answers this endpoint is designed to
   * give, not failures of the request, and the UI renders the sentence either
   * way. A malformed body is still a 400, from the pipe.
   *
   * Throttled hard. It is the one route here that reaches a payment provider,
   * and an unthrottled checkout-creation endpoint is a way to run up somebody
   * else's bill.
   */
  @Post('credits/top-up')
  @HttpCode(200)
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  async startTopUp(
    @Body() body: StartTopUpDto,
    @CallerDevice() caller: DeviceIdentity | null,
  ): Promise<TopUpHandoff> {
    const identity = required(caller);
    return this.credits.startTopUp({ fleetId: identity.fleetId, cents: body.cents });
  }
}

function required(caller: DeviceIdentity | null): DeviceIdentity {
  if (caller === null) throw new UnauthorizedException('A device credential is required');
  return caller;
}
