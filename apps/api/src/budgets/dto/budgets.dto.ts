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
  MAX_LIMIT_CENTS,
  MIN_WARN_THRESHOLD,
  PROVIDER_IDS,
  RUN_EXECUTIONS,
  SELECTABLE_BUDGET_PERIODS,
  type ProviderId,
  type RunExecution,
  type SelectableBudgetPeriod,
} from '@dossier/contract';
import { LedgerEngineDto, LedgerPanelDto, RunLabelDto } from '../../ledger/dto/ledger.dto';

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

  /**
   * The SELECTABLE periods, not every period the wire can carry.
   *
   * Validating against `BUDGET_PERIODS` here accepted `rolling-30d`, stored it,
   * and then returned `rowsFor()` — which calls `periodWindow` on every stored
   * period and throws for that one. One schema-valid request left the whole
   * fleet's budgets board answering 500 on every client until the row was
   * deleted, and the delete answered 500 on its way out too.
   */
  @IsOptional()
  @IsIn([...SELECTABLE_BUDGET_PERIODS])
  period?: SelectableBudgetPeriod;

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

  /**
   * `synced` is accepted; `held-in-cloud` is not, and since `DOS-key-vault` the
   * reason is stronger rather than weaker. That state now has a producer — the
   * vault store, reached by `PUT /v1/vault/:provider` — and it is DERIVED at
   * read time from what the vault actually holds. Accepting it here would let
   * any paired device assert that a key we do not have is available to spend
   * from, which is a lie about where money can go.
   *
   * Mirrors `setProviderKeyRequestSchema` — a sealed box still travels on
   * `PUT /v1/sync`, so this DTO keeps having no field a secret could occupy.
   */
  @IsIn(['absent', 'held-locally', 'synced'])
  keyState!: 'absent' | 'held-locally' | 'synced';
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

  /**
   * Where the run executes (DOS-credits). Optional, and **absent means local**.
   *
   * Optional rather than required because it decides whose money pays and the
   * safe default is the user's own: a caller that omits it can never silently
   * spend ours. Requiring it would also break every existing caller for a field
   * whose correct default is the one they already assume (CP §6.14 — tighten a
   * schema against what the producer emits, never by adding a required field).
   */
  @IsOptional()
  @IsIn([...RUN_EXECUTIONS])
  execution?: RunExecution;
}

export class CommitDto extends PreflightDto {
  /** Idempotency key: a retried commit for the same run must not reserve twice. */
  @IsString()
  @Length(1, 64)
  runId!: string;

  /**
   * What this charge bought, in words. **Required** (DOS-ledger).
   *
   * This is where title generation joins the billing path. A commit is the
   * moment money moves, and every ledger row must carry the run's title and
   * one-line summary, so a commit that could omit one would make the bare row
   * representable. `labelFromQuestion` in `@dossier/contract` turns any
   * question into a valid label with no model call, so a caller never has
   * nothing to send.
   */
  @ValidateNested()
  @Type(() => RunLabelDto)
  label!: RunLabelDto;

  /** Which engine ran it — `gemini max`, or a free panel of CLIs. */
  @ValidateNested()
  @Type(() => LedgerEngineDto)
  engine!: LedgerEngineDto;

  /** `panel of 5`, `4 CLIs`, or absent for a single-engine run. */
  @IsOptional()
  @ValidateNested()
  @Type(() => LedgerPanelDto)
  panel?: LedgerPanelDto | null;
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
