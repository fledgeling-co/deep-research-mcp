import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  Get,
  HttpCode,
  NotFoundException,
  Param,
  Post,
  Res,
  UseGuards,
} from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import type { Response } from 'express';
import type { CodeStateResponse, IssuedCode, RedeemResponse } from '@dossier/contract';
import {
  CallerDevice,
  DeviceCredentialGuard,
  OptionalDeviceCredentialGuard,
  type DeviceIdentity,
} from '../auth/device-credential.guard';
import { IssueCodeDto, RedeemDto } from './dto/pairing.dto';
import { PairingError, PairingService } from './pairing.service';

type IssueCodeResponse = { fleetId: string } & IssuedCode;

/**
 * Per-minute ceilings for the two routes a stranger can reach.
 *
 * Configurable because the right number depends on how many people share one
 * address. The defaults are sized for a household or a small office; a test
 * harness, where every request comes from loopback, raises them rather than
 * discovering the ceiling as a flake. Neither is the real control — the attempt
 * counter and the lockout in `PairingService` are, and they are not tunable.
 */
const ISSUE_LIMIT_PER_MINUTE = Number(process.env.PAIRING_ISSUE_LIMIT ?? 30);
const REDEEM_LIMIT_PER_MINUTE = Number(process.env.PAIRING_REDEEM_LIMIT ?? 60);

@Controller('v1/pairing')
export class PairingController {
  constructor(private readonly pairing: PairingService) {}

  /**
   * Issue a code.
   *
   * Callable without a credential, because the first Mac has none — that call
   * is what creates the fleet. That makes it the one unauthenticated write in
   * this feature, so it carries its own throttle on top of the global one:
   * fleet creation is cheap for us and cheap for an abuser, and the global
   * 120/min is sized for authenticated reads.
   *
   * The limit is counted per DEVICE for a caller that has one and per address
   * only for a caller that does not (`DeviceThrottlerGuard`). Counting an
   * authenticated issue by address would mean one Mac adding machines to its
   * fleet consumed the whole household's allowance — and the routes would be
   * unusable from any office behind a single NAT address.
   */
  @Post('codes')
  @UseGuards(OptionalDeviceCredentialGuard)
  @Throttle({ default: { limit: ISSUE_LIMIT_PER_MINUTE, ttl: 60_000 } })
  async issue(
    @Body() body: IssueCodeDto,
    @CallerDevice() caller: DeviceIdentity | null,
  ): Promise<IssueCodeResponse> {
    try {
      const result = await this.pairing.issue({
        fleetId: caller?.fleetId ?? null,
        transport: body.transport ?? 'cloud',
        lanHost: body.lanHost ?? null,
        now: Date.now(),
      });
      return { fleetId: result.fleetId, ...result.issued };
    } catch (error) {
      throw toHttp(error);
    }
  }

  /** The issuer polls its own code. Scoped to the caller's fleet by the query. */
  @Get('codes/:codeId')
  @UseGuards(DeviceCredentialGuard)
  async state(
    @Param('codeId') codeId: string,
    @CallerDevice() caller: DeviceIdentity | null,
  ): Promise<CodeStateResponse> {
    if (caller === null) throw new NotFoundException();
    try {
      return await this.pairing.codeState(caller.fleetId, codeId, Date.now());
    } catch (error) {
      throw toHttp(error);
    }
  }

  /**
   * Redeem a code.
   *
   * Returns 200 with a typed refusal body for every domain refusal, and 429
   * only for the lockout. A1 is "refused **with a reason**" — the reason is a
   * body the surface renders, not a status code, and collapsing "expired" into
   * a bare 400 would destroy the criterion.
   *
   * `passthrough: true` keeps Nest's serialisation while letting the lockout
   * set its own status.
   *
   * The HTTP throttle here is a flood stop, not the control. The real control
   * is the attempt counter in the service, which is per device and per address
   * with a fifteen-minute lockout and bites long before this does — so this
   * limit is sized for a household or an office setting up several devices at
   * once rather than for one person typing.
   */
  @Post('redeem')
  @HttpCode(200)
  @Throttle({ default: { limit: REDEEM_LIMIT_PER_MINUTE, ttl: 60_000 } })
  async redeem(
    @Body() body: RedeemDto,
    @Res({ passthrough: true }) res: Response,
  ): Promise<RedeemResponse> {
    const result = await this.pairing.redeem({
      submittedCode: body.code,
      kind: body.kind,
      name: body.name,
      installationId: body.installationId,
      // `req.ip` honours Express's trust-proxy setting; behind our own proxy it
      // is the client address, and with no proxy it is the socket address.
      ip: ipOf(res),
      now: Date.now(),
    });
    res.status(result.status);
    return result.response;
  }
}

/** The response carries the request; reading the ip from it keeps one parameter off the handler. */
function ipOf(res: Response): string {
  return res.req?.ip ?? 'unknown';
}

function toHttp(error: unknown): Error {
  if (error instanceof PairingError) {
    switch (error.code) {
      case 'too-many-live-codes':
        return new ConflictException(error.message);
      case 'bad-lan-host':
        return new BadRequestException(error.message);
      case 'unknown-code':
        return new NotFoundException(error.message);
      default: {
        const exhaustive: never = error.code;
        return new BadRequestException(String(exhaustive));
      }
    }
  }
  return error instanceof Error ? error : new Error(String(error));
}
