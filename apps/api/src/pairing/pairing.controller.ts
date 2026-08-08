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

@Controller('v1/pairing')
export class PairingController {
  constructor(private readonly pairing: PairingService) {}

  /**
   * Issue a code.
   *
   * Callable without a credential, because the first Mac has none — that call
   * is what creates the fleet. That makes it the one unauthenticated write in
   * this feature, so it carries its own tighter throttle on top of the global
   * one: fleet creation is cheap for us and cheap for an abuser, and the global
   * 120/min is sized for authenticated reads.
   */
  @Post('codes')
  @UseGuards(OptionalDeviceCredentialGuard)
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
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
   */
  @Post('redeem')
  @HttpCode(200)
  @Throttle({ default: { limit: 20, ttl: 60_000 } })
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
