import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
  MinLength,
  ValidateNested,
} from 'class-validator';
import { Type } from 'class-transformer';
import { FAILURE_CLASSES, MAX_TRANSIENT_ATTEMPTS, MEMBER_STATES, RUN_TIERS, type FailureClass, type MemberState, type RunTier } from '@dossier/contract';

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

/**
 * One panel member's state, as the executor reports it.
 *
 * The vocabulary is the contract's own `MemberState` and `FailureClass`, not a
 * second enumeration: `decideRunState` reads exactly these values to decide
 * whether a run may be called done, and a route that accepted a state that
 * function has never heard of would be inventing a run state at the boundary.
 */
export class ProgressMemberDto {
  @IsString()
  @MinLength(1)
  @MaxLength(64)
  id!: string;

  @IsIn([...MEMBER_STATES])
  state!: MemberState;

  @IsOptional()
  @IsString()
  @MaxLength(60)
  label?: string;

  /**
   * Why it failed, when it did. Optional and **null-able through absence**: a
   * member that recovered must be able to clear a failure it previously
   * reported, which `@IsOptional` alone cannot express, so `clearFailure` says
   * it explicitly rather than overloading an omission.
   */
  @IsOptional()
  @IsIn([...FAILURE_CLASSES])
  failure?: FailureClass;

  @IsOptional()
  @IsBoolean()
  clearFailure?: boolean;

  /** The mono line the terminal block prints: `18 findings · 14 domains`. */
  @IsOptional()
  @IsString()
  @MaxLength(200)
  detail?: string;

  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(MAX_TRANSIENT_ATTEMPTS)
  attempt?: number;
}

/**
 * Forward progress on a run.
 *
 * **Members only.** A run's title, summary and report slug are owned by whoever
 * writes the report; this route exists so a Live Activity has a trigger (spec
 * §6), and widening it into a general run-patch endpoint would give two features
 * one write path. `decideRunState` turns these states into a run state, and this
 * route holds no opinion of its own about what a run state is.
 */
export class ProgressDto {
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(16)
  @ValidateNested({ each: true })
  @Type(() => ProgressMemberDto)
  members!: ProgressMemberDto[];
}
