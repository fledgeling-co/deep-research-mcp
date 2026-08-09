import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  NotFoundException,
  Param,
  Patch,
  Post,
  UnauthorizedException,
  UseGuards,
} from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import type { Device, DispatchDecision, Fleet } from '@dossier/contract';
import {
  CallerDevice,
  DeviceCredentialGuard,
  type DeviceIdentity,
} from '../auth/device-credential.guard';
import { DispatchPreflightDto, HeartbeatDto, RenameDeviceDto } from '../pairing/dto/pairing.dto';
import { RegisterPushTokenDto, RevokePushTokenDto } from './dto/push.dto';
import { DevicesService } from './devices.service';

/**
 * Every route here is device-authenticated and every query is scoped by the
 * fleet the credential resolved to. There is no route that takes a fleet id
 * from the caller.
 *
 * Rate limits are per route rather than only global (CP §6.11): heartbeat is
 * called every 15s by every Mac and needs a far higher ceiling than rename,
 * which a human presses.
 */
@Controller('v1')
@UseGuards(DeviceCredentialGuard)
export class DevicesController {
  constructor(private readonly devices: DevicesService) {}

  @Get('fleet')
  async fleet(@CallerDevice() caller: DeviceIdentity | null): Promise<Fleet> {
    const identity = required(caller);
    return this.devices.fleetFor(identity.fleetId, identity.deviceId, Date.now());
  }

  @Patch('devices/:id')
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  async rename(
    @Param('id') id: string,
    @Body() body: RenameDeviceDto,
    @CallerDevice() caller: DeviceIdentity | null,
  ): Promise<Device> {
    const identity = required(caller);
    const device = await this.devices.rename(identity.fleetId, id, body.name.trim());
    // A device outside the caller's fleet is indistinguishable from one that
    // does not exist, because the fleet id is part of the query rather than a
    // check applied afterwards.
    if (device === null) throw new NotFoundException('That machine is not in your fleet');
    return device;
  }

  @Delete('devices/:id')
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  async unpair(
    @Param('id') id: string,
    @CallerDevice() caller: DeviceIdentity | null,
  ): Promise<{ unpaired: true }> {
    const identity = required(caller);
    const removed = await this.devices.unpair(identity.fleetId, id);
    if (!removed) throw new NotFoundException('That machine is not in your fleet');
    return { unpaired: true };
  }

  /**
   * A Mac beats every 15s and is reachable for 45s (three missed beats). A
   * device may only beat for ITSELF — accepting a beat for another id would let
   * any paired phone keep a sleeping Mac looking awake, which is precisely the
   * lie A4's guard exists to prevent.
   */
  @Post('devices/:id/heartbeat')
  @HttpCode(200)
  @Throttle({ default: { limit: 240, ttl: 60_000 } })
  async heartbeat(
    @Param('id') id: string,
    @Body() body: HeartbeatDto,
    @CallerDevice() caller: DeviceIdentity | null,
  ): Promise<Device> {
    const identity = required(caller);
    if (id !== identity.deviceId) {
      throw new UnauthorizedException('A device may only send its own heartbeat');
    }
    const device = await this.devices.heartbeat(identity.fleetId, id, body, Date.now());
    if (device === null) throw new NotFoundException('That machine is not in your fleet');
    return device;
  }

  /** A4. Returns the decision — never a bare boolean, never a 200/409 split. */
  @Post('dispatch/preflight')
  @HttpCode(200)
  async preflight(
    @Body() body: DispatchPreflightDto,
    @CallerDevice() caller: DeviceIdentity | null,
  ): Promise<DispatchDecision> {
    const identity = required(caller);
    return this.devices.preflight(identity.fleetId, body.targetId, Date.now());
  }

  /**
   * Register this device for push (DOS-push-transport).
   *
   * `me`, not `:id`, and that is the security property rather than a URL style:
   * there is no id in this route for a caller to choose. A phone registering a
   * token against a Mac's id would redirect that Mac's clarifying questions and
   * budget warnings to itself, and the shape that prevents it is not having the
   * parameter at all.
   *
   * A phone re-registers on every launch and an Activity mints a token per run,
   * so the ceiling is higher than rename's and well under heartbeat's.
   *
   * Returns a count. The token is never echoed — no read path on this API
   * returns one.
   */
  @Post('devices/me/push-token')
  @HttpCode(200)
  @Throttle({ default: { limit: 60, ttl: 60_000 } })
  async registerPushToken(
    @Body() body: RegisterPushTokenDto,
    @CallerDevice() caller: DeviceIdentity | null,
  ): Promise<{ tokens: number }> {
    const identity = required(caller);
    const result = await this.devices.registerPushToken(
      identity.fleetId,
      identity.deviceId,
      {
        kind: body.kind,
        token: body.token,
        runId: body.runId ?? null,
        environment: body.environment,
      },
      Date.now(),
    );
    if (result === null) throw new NotFoundException('That device is not in your fleet');
    return result;
  }

  /**
   * Revoke one of this device's tokens.
   *
   * 200 whether or not it was there. A revocation whose outcome is "it was
   * already gone" has achieved what the caller asked for, and answering 404
   * would turn an idempotent retry into an error the client has to special-case.
   */
  @Delete('devices/me/push-token')
  @HttpCode(200)
  @Throttle({ default: { limit: 60, ttl: 60_000 } })
  async revokePushToken(
    @Body() body: RevokePushTokenDto,
    @CallerDevice() caller: DeviceIdentity | null,
  ): Promise<{ revoked: boolean }> {
    const identity = required(caller);
    const revoked = await this.devices.revokePushToken(
      identity.fleetId,
      identity.deviceId,
      body.token,
    );
    return { revoked };
  }
}

function required(caller: DeviceIdentity | null): DeviceIdentity {
  if (caller === null) throw new UnauthorizedException('A device credential is required');
  return caller;
}
