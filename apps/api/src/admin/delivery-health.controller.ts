import { Body, Controller, Inject, Injectable, Logger, Post, UseGuards } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { IsEmail, Length } from 'class-validator';
import {
  DELIVERY_HEALTH_WINDOW_MS,
  MAX_DEAD_NOTICES_RETURNED,
  type DeliveryHealth,
} from '@dossier/contract';
import { AdminSignatureGuard } from '../auth/admin-signature.guard';
import { RUN_NOTICE_STORE, type RunNoticeStore } from '../runs/ports';

/**
 * The reader the outbox never had.
 *
 * `DOS-notice-durability` wrote `deadAt` and `deadReason` and filed §8.1 —
 * *"nobody is told about a dead notice"* — and `DOS-apns-resilience` filed the
 * same thing again for `rejected`. Both were right that recording is not
 * telling: the only reader was a `Logger.warn`, in which the most common burial
 * was a phone that had simply signed out.
 *
 * ## Why an admin view and not a counter or a log
 *
 * A metric endpoint is the same defect one layer up — nothing scrapes this
 * deployment, so a counter no collector reads is still announced to nobody. A
 * log is what already existed, and the brief rules it out in as many words
 * ("recorded is what we already have"); it is fixed anyway, by making the level
 * follow the severity, but a log is what is there when somebody goes looking
 * rather than the thing they look at.
 *
 * The console is the thing they look at, it is merged, and
 * `design/mocks/html/INDEX.md` records that admin is out of scope for the mocks
 * — so this is the one surface in the product that needs no mock drawn first.
 *
 * ## It carries no tenant identifier, and that is a consequence rather than a
 * concession
 *
 * Every ACTIONABLE death reason is a fact about the deployment: `unconfigured`
 * is a missing credential, `rejected` is a request this code builds wrongly,
 * `expired` and `attempts` are APNs being unreachable. Not one of them is
 * diagnosed by knowing whose notice died. The single reason that IS tenant-level
 * — `unaddressable`, one phone that logged out — is the expected one nobody
 * chases.
 *
 * Three things follow. No audit row is needed, because unlike `subjectView`
 * this read exposes no subject. No new `AdminSubjectKind` or `AdminAuditAction`
 * is needed either, which keeps this item off the two contract enums a live
 * sibling is extending. And the whole view is safe to leave on screen.
 */
@Injectable()
export class DeliveryHealthService {
  constructor(@Inject(RUN_NOTICE_STORE) private readonly notices: RunNoticeStore) {}

  view(nowMillis: number): Promise<DeliveryHealth> {
    return this.notices.health({
      sinceMillis: nowMillis - DELIVERY_HEALTH_WINDOW_MS,
      nowMillis,
      limit: MAX_DEAD_NOTICES_RETURNED,
    });
  }
}

/**
 * `actor` on a read, for the reason `admin.dto.ts` gives: the API cannot verify
 * an admin cookie, so the acting admin arrives named in the body the HMAC
 * covers. Nothing branches on it here — it is not written to an audit row —
 * but a route that accepted an empty body would accept a signature over an
 * empty body, and every other admin route signs a named caller.
 */
export class DeliveryHealthQueryDto {
  @IsEmail()
  @Length(1, 320)
  actor!: string;
}

/**
 * A separate controller from `AdminController`, sharing its guard and its
 * module.
 *
 * Not a fourth route on that class, and the reason is this fleet's own history:
 * the merge is where its worst defects have lived, and a sibling item is live on
 * `admin.controller.ts` right now. A new file has no conflict surface, and the
 * class-level guard gives it the same deny-by-default posture (CP §4 A01).
 */
@Controller('v1/admin')
@UseGuards(AdminSignatureGuard)
@Throttle({ default: { limit: 120, ttl: 60_000 } })
export class DeliveryHealthController {
  private readonly logger = new Logger(DeliveryHealthController.name);

  constructor(private readonly deliveries: DeliveryHealthService) {}

  @Post('deliveries')
  async view(@Body() query: DeliveryHealthQueryDto): Promise<DeliveryHealth> {
    // Named in the process log rather than in an audit row.
    //
    // `DOS-admin` audits its reads because they expose a subject; this one
    // exposes none, so an audit entry would need an `AdminSubject` that does not
    // exist and an action nobody can act on. But "no audit row" should not mean
    // "anonymous" — at `debug`, so an operator read is attributable when someone
    // goes looking and costs nothing when they do not.
    this.logger.debug(`${query.actor} read the delivery health view`);
    return this.deliveries.view(Date.now());
  }
}
