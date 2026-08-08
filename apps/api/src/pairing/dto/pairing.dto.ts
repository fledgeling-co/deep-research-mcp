import { IsIn, IsInt, IsOptional, IsString, Length, Max, MaxLength, Min } from 'class-validator';
import { DEVICE_KINDS, MAX_DEVICE_NAME_LENGTH } from '@dossier/contract';

/**
 * The HTTP boundary DTOs.
 *
 * These are class-based on purpose. Nest's global `ValidationPipe` only
 * enforces class-validator metadata, so a Zod-only DTO passes through the pipe
 * untouched and is validated by nothing (CP §2). The shapes mirror
 * `@dossier/contract`'s Zod schemas, which stay authoritative for every
 * non-Nest consumer; the compiler holds the two together via the shared
 * constants imported here.
 *
 * Every string carries an explicit maximum (CP §1). `forbidNonWhitelisted` in
 * `main.ts` is the `.strict()` equivalent — an undeclared field is a 400, not a
 * silently dropped one.
 */

export class IssueCodeDto {
  @IsOptional()
  @IsIn(['lan', 'cloud'])
  transport?: 'lan' | 'cloud';

  /** `host:port` the issuing Mac serves on. Validated as a PRIVATE host in the service. */
  @IsOptional()
  @IsString()
  @MaxLength(255)
  lanHost?: string;
}

export class RedeemDto {
  /** Long enough for the separated display form (`K7M · 4QP · 92X`), which is normalised before comparison. */
  @IsString()
  @MaxLength(64)
  code!: string;

  @IsIn([...DEVICE_KINDS])
  kind!: (typeof DEVICE_KINDS)[number];

  @IsString()
  @Length(1, MAX_DEVICE_NAME_LENGTH)
  name!: string;

  /**
   * Client-generated and stable per install. This is what the mock's "then this
   * device waits 15 minutes" counts against. It is trusted for UX and NOT for
   * security: the service also counts per IP, because a value the client picks
   * can be rotated.
   */
  @IsString()
  @Length(8, 128)
  installationId!: string;
}

export class RenameDeviceDto {
  @IsString()
  @Length(1, MAX_DEVICE_NAME_LENGTH)
  name!: string;
}

export class HeartbeatDto {
  @IsInt()
  @Min(0)
  @Max(64)
  keyCount!: number;

  @IsInt()
  @Min(0)
  @Max(64)
  signedInRunners!: number;

  @IsInt()
  @Min(0)
  @Max(999)
  runningCount!: number;
}

export class DispatchPreflightDto {
  @IsString()
  @MaxLength(64)
  targetId!: string;
}
