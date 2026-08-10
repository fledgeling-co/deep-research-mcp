import { Body, Controller, Post, UseGuards } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import type {
  AdminAuditEntry,
  AdminSubject,
  AdminSubjectView,
  FleetDetachOutcome,
  SuspensionRecord,
} from '@dossier/contract';
import { AdminSignatureGuard } from '../auth/admin-signature.guard';
import { AdminService, type SuspensionOutcome } from './admin.service';
import { MAX_AUDIT_RETURNED, MAX_SUSPENSIONS_RETURNED } from './ports';
import {
  AuditQueryDto,
  DetachFleetDto,
  LookupSubjectDto,
  ReinstateSubjectDto,
  SubjectDto,
  SuspendSubjectDto,
} from './dto/admin.dto';

/**
 * The support console, over the wire. One caller, one proof.
 *
 * Everything here is `POST`, including the reads, and that is not an oversight.
 * The hop is authenticated by an HMAC over the **raw request bytes** — the
 * scheme `InternalSignatureGuard` and the budget-notice route already use in
 * both directions. A `GET` has no body to sign, so signing one would mean a
 * second scheme over a URL, and two signing schemes is how one of them ends up
 * weaker. The console has no cacheable read anyway.
 *
 * A second benefit falls out of it: no subject id and no email ever appears in
 * a URL, so neither lands in an access log, a referrer or a proxy cache
 * (CP §4 cross-cutting).
 *
 * The guard is on the CLASS. A route added to this controller without a
 * decorator is protected by default rather than public by default — the
 * deny-by-default posture CP §4 A01 asks for.
 */
@Controller('v1/admin')
@UseGuards(AdminSignatureGuard)
@Throttle({ default: { limit: 120, ttl: 60_000 } })
export class AdminController {
  constructor(private readonly admin: AdminService) {}

  @Post('subject')
  async subject(@Body() body: LookupSubjectDto): Promise<AdminSubjectView> {
    return this.admin.subjectView({
      subject: toSubject(body.subject),
      email: body.email ?? null,
      actor: body.actor,
      now: Date.now(),
    });
  }

  /**
   * Place a hold.
   *
   * Rate-limited harder than the reads. A console that can suspend the whole
   * customer base in a loop is one compromised secret away from an outage, and
   * no legitimate operator suspends more than a handful of subjects a minute.
   */
  @Post('suspend')
  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  async suspend(@Body() body: SuspendSubjectDto): Promise<SuspensionOutcome> {
    return this.admin.suspend({
      subject: toSubject(body.subject),
      reason: body.reason,
      actor: body.actor,
      now: Date.now(),
    });
  }

  /**
   * Lift a hold. Deliberately NOT throttled as hard as suspending: restoring
   * service to customers should never be the operation that hits a limit.
   */
  @Post('reinstate')
  async reinstate(@Body() body: ReinstateSubjectDto): Promise<SuspensionOutcome> {
    return this.admin.reinstate({
      subject: toSubject(body.subject),
      reason: body.reason ?? null,
      actor: body.actor,
      now: Date.now(),
    });
  }

  /**
   * Detach a fleet from whoever holds it.
   *
   * Throttled with `suspend` rather than with the reads. It is a mutation on
   * somebody else's machines, and no legitimate operator detaches more than a
   * handful of fleets a minute — a console that could detach the whole customer
   * base in a loop is one compromised secret away from an outage.
   */
  @Post('fleet/detach')
  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  async detachFleet(@Body() body: DetachFleetDto): Promise<FleetDetachOutcome> {
    return this.admin.detachFleet({
      fleetId: body.fleetId,
      reason: body.reason,
      actor: body.actor,
      now: Date.now(),
    });
  }

  /**
   * The global feed, and the live holds beside it.
   *
   * `readAt` is the server's clock, carried so the console can render "14 min
   * ago" without calling `Date.now()` in a render — the impure-render rule
   * CP §3 states and `react-hooks/purity` enforces. The subject view carries
   * the same field for the same reason.
   */
  @Post('audit')
  async audit(
    @Body() body: AuditQueryDto,
  ): Promise<{ entries: AdminAuditEntry[]; suspensions: SuspensionRecord[]; readAt: number }> {
    const [entries, suspensions] = await Promise.all([
      this.admin.recentAudit(body.limit ?? MAX_AUDIT_RETURNED),
      this.admin.listSuspensions(MAX_SUSPENSIONS_RETURNED),
    ]);
    return { entries, suspensions, readAt: Date.now() };
  }
}

/**
 * The validated DTO, narrowed to the contract's own type.
 *
 * A cast would compile: `SubjectDto` is structurally an `AdminSubject`. It is
 * written out so that adding a field to the DTO — a display name, a note — does
 * not silently widen what the service receives.
 */
function toSubject(dto: SubjectDto): AdminSubject {
  return { kind: dto.kind, id: dto.id };
}
