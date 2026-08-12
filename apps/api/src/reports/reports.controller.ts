import { Controller, Get, Param, Query, UnauthorizedException, UseGuards } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import {
  CallerDevice,
  DeviceCredentialGuard,
  type DeviceIdentity,
} from '../auth/device-credential.guard';
import { ReportsService, type ReportBodyResponse } from './reports.service';

/**
 * A report's text, over the wire.
 *
 * This is the route two shipped readers were built against the absence of: the
 * Mac's Reports section renders reports THIS Mac holds and says plainly when it
 * does not hold one, and the iOS reader renders a cached bundle and states when
 * there is none. Both were right to stop there — a reader that invents a body is
 * worse than one that admits it has none — and both named this route.
 *
 * **Device-authenticated, and there is no other way in.** The guard is on the
 * controller, so a route added here later cannot be born public. The only public
 * path to a report body is still `apps/web`'s `/r/<slug>/download/<kind>`, whose
 * rules are unchanged; nothing here can read an unpublished body, because
 * availability is decided by the same `availabilityOf` the public page runs,
 * inside the same function that reads the URL.
 *
 * **No route here takes a fleet id**, matching the rule `SyncController` states
 * for the settings envelope. It comes from `@CallerDevice()`, which the guard
 * filled from the device row the credential hashed to.
 */
@Controller('v1')
@UseGuards(DeviceCredentialGuard)
export class ReportsController {
  constructor(private readonly reports: ReportsService) {}

  /**
   * Rate-limited well below the default 120/min. A reader opens a report; it
   * does not poll one. Each call can pull up to 200,000 characters through two
   * processes, so the ceiling is on what this costs rather than on what a
   * screen needs.
   */
  @Get('reports/:slug/body/:kind')
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  async body(
    @Param('slug') slug: string,
    @Param('kind') kind: string,
    @Query('maxChars') maxChars: string | undefined,
    @CallerDevice() caller: DeviceIdentity | null,
  ): Promise<ReportBodyResponse> {
    return this.reports.readBody(required(caller).fleetId, slug, kind, maxChars);
  }
}

/**
 * The guard has already refused an unauthenticated request, so this is
 * unreachable — but it is a throw rather than a non-null assertion, because the
 * failure mode of getting this wrong is reading with an undefined fleet id, and
 * `undefined` in a Mongo filter is not an empty result on every driver path.
 */
function required(caller: DeviceIdentity | null): DeviceIdentity {
  if (caller === null) throw new UnauthorizedException('A device credential is required');
  return caller;
}
