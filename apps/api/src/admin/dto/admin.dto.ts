import { IsEmail, IsIn, IsInt, IsOptional, IsString, Length, Max, Min, ValidateNested } from 'class-validator';
import { Type } from 'class-transformer';
import {
  ADMIN_SUBJECT_KINDS,
  MAX_SUSPENSION_REASON,
  type AdminSubjectKind,
} from '@dossier/contract';

/**
 * The HTTP boundary DTOs for the support console.
 *
 * Class-based for the reason `billing.dto.ts` gives: Nest's global
 * `ValidationPipe` only enforces class-validator metadata, so a Zod-only DTO
 * passes the pipe validated by nothing (CP §2). `whitelist` +
 * `forbidNonWhitelisted` are already registered globally, so a caller sending
 * an undeclared field gets a 400 rather than a silent drop.
 *
 * **`actor` is a field on every one of these**, including the reads. The API
 * cannot verify an admin cookie — that credential belongs to another audience
 * in another process — so the acting admin arrives named in the body the HMAC
 * covers. It is `@IsEmail()` because that is what `ADMIN_EMAILS` holds and what
 * the audit row has to be readable as a year later.
 */

export class SubjectDto {
  @IsIn([...ADMIN_SUBJECT_KINDS])
  kind!: AdminSubjectKind;

  @IsString()
  @Length(1, 128)
  id!: string;
}

export class LookupSubjectDto {
  @ValidateNested()
  @Type(() => SubjectDto)
  subject!: SubjectDto;

  /**
   * The account's email, resolved by the console against `apps/web`.
   *
   * Passed through rather than looked up: `apps/web` owns the account
   * directory, and an API keeping its own copy of an email would be the second
   * account table this repo has already learned not to build. It is displayed
   * and nothing branches on it.
   */
  @IsOptional()
  @IsEmail()
  @Length(1, 320)
  email?: string;

  @IsEmail()
  @Length(1, 320)
  actor!: string;
}

export class SuspendSubjectDto {
  @ValidateNested()
  @Type(() => SubjectDto)
  subject!: SubjectDto;

  /** Required. A hold with no stated reason is one nobody can review later. */
  @IsString()
  @Length(1, MAX_SUSPENSION_REASON)
  reason!: string;

  @IsEmail()
  @Length(1, 320)
  actor!: string;
}

export class ReinstateSubjectDto {
  @ValidateNested()
  @Type(() => SubjectDto)
  subject!: SubjectDto;

  /** Optional here: lifting a hold needs no justification, restoring service is the default state. */
  @IsOptional()
  @IsString()
  @Length(1, MAX_SUSPENSION_REASON)
  reason?: string;

  @IsEmail()
  @Length(1, 320)
  actor!: string;
}

/**
 * The forced detach.
 *
 * `fleetId` rather than a `SubjectDto`: a detach is defined only for a fleet,
 * and accepting `{kind, id}` would accept `{kind: 'account'}` at the boundary
 * so the service could refuse it deeper in. A DTO that cannot express the
 * invalid request is better than one that validates it away.
 *
 * `reason` is required. This is the one action in the console that overrides a
 * holder, so an unexplained row is the one row nobody can review.
 */
export class DetachFleetDto {
  @IsString()
  @Length(1, 128)
  fleetId!: string;

  @IsString()
  @Length(1, MAX_SUSPENSION_REASON)
  reason!: string;

  @IsEmail()
  @Length(1, 320)
  actor!: string;
}

export class AuditQueryDto {
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(50)
  limit?: number;

  @IsEmail()
  @Length(1, 320)
  actor!: string;
}
