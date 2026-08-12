import { Body, Controller, Inject, Injectable, Logger, Post, UseGuards } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { Throttle } from '@nestjs/throttler';
import { Type } from 'class-transformer';
import { IsEmail, IsIn, IsString, Length, ValidateNested } from 'class-validator';
import {
  ADMIN_SUBJECT_KINDS,
  MAX_VAULT_HISTORY_RETURNED,
  PROVIDER_IDS,
  releasedKeyMaterial,
  type AdminAuditEntry,
  type AdminSubject,
  type AdminSubjectKind,
  type ProviderId,
  type VaultReleaseEvent,
  type VaultReleaseHistory,
} from '@dossier/contract';
import { AdminSignatureGuard } from '../auth/admin-signature.guard';
import { FLEET_LINK_STORE, type FleetLinkStore } from '../billing/ports';
import {
  VAULT_RELEASE_LOG,
  type VaultReleaseLogStore,
  type VaultReleaseRecord,
} from '../vault/vault-release-log.ports';
import { AUDIT_LOG_STORE, type AuditLogStore } from './ports';

/**
 * Who has been reading one held provider key.
 *
 * `DOS-key-vault` stamps `lastReleasedAt`, `lastReleasedRunId` and
 * `releaseCount` on the vault document, which is last-write-wins and therefore
 * one row deep for ever. It answers *was this key used, and when*. This answers
 * the three questions a compromise actually raises — **what read it, when did
 * it start, and is it still happening** — and it is the reason the log was
 * built before there was a cloud executor to lose anything to.
 *
 * ## The response identifies nobody, and that is asserted rather than intended
 *
 * The stored row carries `fleetId` and `runId`; `toEvent` is written as an
 * explicit mapper so neither can arrive here by spread, for exactly the reason
 * `VaultService`'s own `toEntry` is written that way. The console names the key
 * in its **request**; what comes back cannot name a customer to whoever reads
 * the response afterwards — a log line, an export, a screenshot.
 *
 * `runId` is withheld deliberately rather than forgotten
 * (`spec-DOS-vault-history` D5). `DOS-delivery-observability` A12 already treats
 * a run id as a tenant identifier to grep for; there is no admin run-lookup
 * surface to pivot to, so it would be inert data in this trust domain; and an
 * append-only log cannot retract a field it has already over-exposed. The row's
 * own `id` goes back instead — it correlates rows and identifies nothing
 * outside the log.
 *
 * ## Unlike the delivery view, this read is audited
 *
 * `DeliveryHealthController` writes no audit row and says why: it exposes no
 * subject, so the row would need an `AdminSubject` that does not exist. This
 * one is named a subject in its request, so the exemption does not apply — and
 * `DOS-admin` §9's argument is at its strongest here, because the subject of
 * this view is *who has been reading a secret*, and an operator trawling it
 * leaves no other trace.
 */
@Injectable()
export class VaultHistoryService {
  private readonly logger = new Logger(VaultHistoryService.name);

  constructor(
    @Inject(VAULT_RELEASE_LOG) private readonly releases: VaultReleaseLogStore,
    @Inject(FLEET_LINK_STORE) private readonly links: FleetLinkStore,
    @Inject(AUDIT_LOG_STORE) private readonly audit: AuditLogStore,
  ) {}

  async historyFor(input: {
    subject: AdminSubject;
    provider: ProviderId;
    actor: string;
    now: number;
  }): Promise<VaultReleaseHistory> {
    const fleetIds = await this.fleetIdsFor(input.subject);

    // One row over the cap, so "there are older rows than these" is a fact
    // rather than an inference from a full page — a full page and a page that
    // happens to hold exactly fifty rows are different, and only this tells
    // them apart.
    const limit = MAX_VAULT_HISTORY_RETURNED + 1;
    const perFleet = await Promise.all(
      fleetIds.map((fleetId) => this.releases.forKey({ fleetId, provider: input.provider, limit })),
    );

    const merged = perFleet.flat().sort((a, b) => b.at - a.at || b.id.localeCompare(a.id));
    const truncated = merged.length > MAX_VAULT_HISTORY_RETURNED;
    const window = merged.slice(0, MAX_VAULT_HISTORY_RETURNED);

    // Recorded AFTER the read, matching `subjectView`: an audit row for a read
    // that failed would say somebody saw rows they never saw.
    this.recordAudit(input.subject, input.actor, input.now);

    const events = window.map(toEvent);
    return {
      provider: input.provider,
      events,
      // The window's edges, not the log's. `truncated` is what stops a surface
      // reading `firstAt` as "when it started" when it is only "the oldest one
      // I am showing you".
      firstAt: window.at(-1)?.at ?? null,
      lastAt: window[0]?.at ?? null,
      released: events.filter((event) => releasedKeyMaterial(event.outcome)).length,
      refused: events.filter((event) => !releasedKeyMaterial(event.outcome)).length,
      truncated,
      readAt: input.now,
    };
  }

  /** Mirrors `AdminService`'s own resolver: an account covers its fleets. */
  private async fleetIdsFor(subject: AdminSubject): Promise<string[]> {
    if (subject.kind === 'fleet') return [subject.id];
    return this.links.fleetsForAccount(subject.id);
  }

  /**
   * Fire the audit write and do not wait on it (CP §6.8).
   *
   * Deliberately its own copy of `AdminService.recordAudit` rather than a
   * shared helper. Sharing it means editing `admin.service.ts`, and this
   * fleet's worst defects have lived at the merge — the same reasoning that put
   * `DeliveryHealthController` in its own file. Filed as a candidate extraction
   * in `spec-DOS-vault-history` §7 rather than left unexplained.
   *
   * A failed audit write must not fail the read: an operator who cannot see a
   * key's history during an incident is worse off than one whose look at it
   * went unrecorded, and the failure is logged either way.
   */
  private recordAudit(subject: AdminSubject, actor: string, at: number): void {
    const entry: AdminAuditEntry = {
      id: randomUUID(),
      at,
      actor,
      action: 'vault.history',
      subjectKind: subject.kind,
      subjectId: subject.id,
      // A read changes nothing, so there is no before and no after — the same
      // shape `subject.lookup` writes.
      reason: null,
      before: null,
      after: null,
    };
    void this.audit.record(entry).catch((error: unknown) => {
      this.logger.error(
        `Audit write failed for vault.history on ${subject.kind}: ${
          error instanceof Error ? error.message : 'unknown error'
        }`,
      );
    });
  }
}

/**
 * Storage to the wire, written as an explicit mapper.
 *
 * A rest-destructure would ship `fleetId` and `runId` the day somebody adds a
 * field to `VaultReleaseRecord`. This is the second-worst place in the repo for
 * that mistake after `VaultService.toEntry`, so it is written the same way:
 * literally, field by field, with nothing spread.
 */
function toEvent(record: VaultReleaseRecord): VaultReleaseEvent {
  return {
    id: record.id,
    at: record.at,
    provider: record.provider,
    executor: record.executor,
    outcome: record.outcome,
  };
}

export class VaultHistorySubjectDto {
  @IsIn([...ADMIN_SUBJECT_KINDS])
  kind!: AdminSubjectKind;

  @IsString()
  @Length(1, 128)
  id!: string;
}

export class VaultHistoryQueryDto {
  @ValidateNested()
  @Type(() => VaultHistorySubjectDto)
  subject!: VaultHistorySubjectDto;

  @IsIn([...PROVIDER_IDS])
  provider!: ProviderId;

  /** Named in the audit row. See `admin.dto.ts` for why it travels in the body. */
  @IsEmail()
  @Length(1, 320)
  actor!: string;
}

/**
 * A separate controller from `AdminController`, sharing its guard and module.
 *
 * The `DeliveryHealthController` precedent, for the reason that file gives: the
 * merge is where this fleet's worst defects have lived, and a new file has no
 * conflict surface. The class-level guard gives it the same deny-by-default
 * posture (CP §4 A01).
 */
@Controller('v1/admin')
@UseGuards(AdminSignatureGuard)
@Throttle({ default: { limit: 120, ttl: 60_000 } })
export class VaultHistoryController {
  constructor(private readonly history: VaultHistoryService) {}

  @Post('vault-history')
  async view(@Body() query: VaultHistoryQueryDto): Promise<VaultReleaseHistory> {
    return this.history.historyFor({
      subject: { kind: query.subject.kind, id: query.subject.id },
      provider: query.provider,
      actor: query.actor,
      now: Date.now(),
    });
  }
}
