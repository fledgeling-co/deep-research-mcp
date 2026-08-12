import { Body, Controller, HttpCode, Post, UseGuards } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { AdminSignatureGuard } from '../auth/admin-signature.guard';
import { ReconcileReservationsDto } from './dto/reconciliation.dto';
import { DEFAULT_RESERVATIONS_EXAMINED, ReconciliationService } from './reconciliation.service';
import type { ReconcileResult } from './reconciliation.types';

/**
 * Releasing stranded reservations, over the wire.
 *
 * On the admin trust domain rather than the device one, and that is the
 * decision rather than a detail. This route gives money back, so its caller
 * must be an operator who decided to run it — not a schedule. A background
 * sweep is the shape the brief warns against: a sweeper that runs on its own is
 * a sweeper that races a live run at three in the morning with nobody reading
 * the output.
 *
 * The guard is on the CLASS, so a route added here later is protected by
 * default rather than public by default (CP §4 A01), and it is a POST like
 * every other admin route because the HMAC covers the raw request bytes and a
 * GET has none to sign.
 */
@Controller('v1/admin')
@UseGuards(AdminSignatureGuard)
export class ReconciliationController {
  constructor(private readonly reconciliation: ReconciliationService) {}

  /**
   * Report what is stranded, and release it only when asked.
   *
   * 200 either way. A dry run is not an error and neither is a sweep that found
   * nothing — both are the correct outcome of a correct request, and the body
   * carries the evidence for every reservation examined.
   *
   * Throttled harder than the console's reads: a route that moves money in a
   * loop is one leaked secret away from being interesting.
   */
  @Post('reservations/reconcile')
  @HttpCode(200)
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  async reconcile(@Body() body: ReconcileReservationsDto): Promise<ReconcileResult> {
    // `apply` and `limit` are resolved here rather than in the service: they are
    // optional on the wire and required once parsed, and a boundary that settles
    // them once means no caller downstream has to remember which.
    return this.reconciliation.reconcile({
      actor: body.actor,
      before: body.before,
      apply: body.apply ?? false,
      limit: body.limit ?? DEFAULT_RESERVATIONS_EXAMINED,
      now: Date.now(),
    });
  }
}
