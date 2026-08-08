import { IsBoolean, IsIn, IsInt, IsOptional, IsString, Max, MaxLength, Min, MinLength } from 'class-validator';
import { RUN_TIERS, type RunTier } from '@dossier/contract';

/**
 * The HTTP boundary DTOs for runs.
 *
 * Class-based for the same reason the budgets and pairing DTOs are: Nest's
 * global `ValidationPipe` only enforces class-validator metadata, so a Zod-only
 * DTO passes through the pipe validated by nothing (CP §2). The Zod schemas in
 * `@dossier/contract` stay authoritative for every non-Nest consumer, and the
 * shared constants imported here hold the two together.
 *
 * **There is no field on any of these for a fleet id or an origin device id.**
 * Both come from the credential. `forbidNonWhitelisted` in `main.ts` turns an
 * undeclared `originDeviceId` into a 400 rather than a silently ignored one,
 * which is what stops a client redirecting another device's questions to itself.
 */

export class StartRunDto {
  @IsString()
  @MinLength(1, { message: 'A run needs a question' })
  @MaxLength(20_000)
  question!: string;

  /** A device id, or the literal `cloud`. Validated by the dispatch guard. */
  @IsString()
  @MaxLength(64)
  targetId!: string;

  @IsOptional()
  @IsIn([...RUN_TIERS])
  tier: RunTier = 'fast';

  @IsOptional()
  @IsBoolean()
  skipInterview = false;
}

export class AskQuestionDto {
  @IsString()
  @MaxLength(64)
  questionId!: string;

  @IsString()
  @MinLength(1)
  @MaxLength(500)
  prompt!: string;

  @IsInt()
  @Min(1)
  @Max(50)
  ordinal!: number;

  @IsInt()
  @Min(1)
  @Max(50)
  total!: number;

  @IsOptional()
  @IsString()
  @MaxLength(60)
  field?: string;
}

export class AnswerQuestionDto {
  @IsString()
  @MaxLength(64)
  questionId!: string;

  /**
   * An answer may legitimately be empty — "skip the rest" is a control the mock
   * draws on both surfaces — so there is no `MinLength` here. The cap is what
   * matters (CP §1: a `.min()`-only field is how a multi-megabyte record gets
   * persisted).
   */
  @IsString()
  @MaxLength(4_000)
  answer!: string;
}
