import {
  IsArray,
  IsIn,
  IsInt,
  IsNumber,
  IsOptional,
  IsString,
  Length,
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';
import { Type } from 'class-transformer';
import {
  BUDGET_PERIODS,
  MAX_LIMIT_CENTS,
  MIN_WARN_THRESHOLD,
  PROVIDER_IDS,
  type BudgetPeriod,
  type ProviderId,
} from '@dossier/contract';

/**
 * The HTTP boundary DTOs for budgets.
 *
 * Class-based for the same reason `pairing.dto.ts` is: Nest's global
 * `ValidationPipe` only enforces class-validator metadata, so a Zod-only DTO
 * passes through the pipe validated by nothing (CP §2). The Zod schemas in
 * `@dossier/contract` stay authoritative for every non-Nest consumer, and the
 * shared constants imported here are what hold the two together.
 *
 * **There is deliberately no field on any of these that key material could
 * arrive in.** `forbidNonWhitelisted` in `main.ts` turns an undeclared `key`
 * property into a 400 rather than a silently dropped one, which is what makes
 * "the API never receives a provider key" enforced rather than intended.
 */

export class SetBudgetDto {
  @IsInt()
  @Min(0)
  @Max(MAX_LIMIT_CENTS)
  limitCents!: number;

  @IsOptional()
  @IsIn([...BUDGET_PERIODS])
  period?: BudgetPeriod;

  /** Below a half the warning is noise; at 1 it is not a warning, it is the breach. */
  @IsOptional()
  @IsNumber()
  @Min(MIN_WARN_THRESHOLD)
  @Max(0.99)
  warnThreshold?: number;
}

export class SetProviderKeyDto {
  /** The masked display string only — a constant-width run, never the key. */
  @IsString()
  @MaxLength(64)
  maskedKey!: string;

  @IsIn(['absent', 'held-locally'])
  keyState!: 'absent' | 'held-locally';
}

export class CostBandDto {
  @IsNumber()
  @Min(0)
  lowUsd!: number;

  @IsNumber()
  @Min(0)
  highUsd!: number;
}

export class PreflightDto {
  @ValidateNested()
  @Type(() => CostBandDto)
  estimate!: CostBandDto;

  @IsArray()
  @IsIn([...PROVIDER_IDS], { each: true })
  requested!: ProviderId[];
}

export class CommitDto extends PreflightDto {
  /** Idempotency key: a retried commit for the same run must not reserve twice. */
  @IsString()
  @Length(1, 64)
  runId!: string;
}

export class ActualDto {
  @IsIn([...PROVIDER_IDS])
  provider!: ProviderId;

  @IsInt()
  @Min(0)
  @Max(MAX_LIMIT_CENTS)
  cents!: number;
}

export class SettleDto {
  @IsString()
  @Length(1, 64)
  runId!: string;

  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => ActualDto)
  actuals!: ActualDto[];
}
