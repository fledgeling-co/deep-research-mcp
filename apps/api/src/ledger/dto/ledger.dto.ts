import {
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Length,
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';
import { Type } from 'class-transformer';
import { BadRequestException } from '@nestjs/common';
import {
  LABEL_PROVENANCES,
  MAX_LABEL_SUMMARY,
  MAX_LABEL_TITLE,
  PROVIDER_IDS,
  type LabelProvenance,
  type LedgerEngine,
  type LedgerPanel,
} from '@dossier/contract';

/**
 * The HTTP boundary DTOs for the ledger.
 *
 * Class-based for the same reason `budgets.dto.ts` is: Nest's global
 * `ValidationPipe` only enforces class-validator metadata, so a Zod-only DTO
 * passes through the pipe validated by nothing (CP §2). The Zod schemas in
 * `@dossier/contract` stay authoritative for every non-Nest consumer, and the
 * shared constants imported here are what hold the two together.
 *
 * **`@Length(1, …)` on both label fields is the load-bearing decorator.** With
 * `whitelist: true, forbidNonWhitelisted: true` in `main.ts`, a request that
 * omits a title is a 400 rather than a row with `undefined` in it — which is
 * how "no transaction is ever unlabelled" becomes a property of the boundary
 * rather than of the service remembering to check.
 */

export class RunLabelDto {
  @IsString()
  @Length(1, MAX_LABEL_TITLE)
  title!: string;

  @IsString()
  @Length(1, MAX_LABEL_SUMMARY)
  summary!: string;

  @IsIn([...LABEL_PROVENANCES])
  provenance!: LabelProvenance;
}

export class LedgerEngineDto {
  @IsIn(['provider', 'free-panel'])
  kind!: 'provider' | 'free-panel';

  /** Present only when `kind` is `provider`; the service narrows on `kind`. */
  @IsOptional()
  @IsString()
  @MaxLength(32)
  provider?: string;

  @IsOptional()
  @IsIn(['fast', 'max'])
  tier?: 'fast' | 'max';
}

export class LedgerPanelDto {
  @IsIn(['providers', 'clis'])
  kind!: 'providers' | 'clis';

  @IsInt()
  @Min(2)
  @Max(16)
  count!: number;
}

export class SetLedgerLabelDto {
  @ValidateNested()
  @Type(() => RunLabelDto)
  label!: RunLabelDto;
}

/**
 * Narrow the flat engine DTO into the contract's discriminated union.
 *
 * class-validator cannot express "`provider` and `tier` are required, but only
 * when `kind` is `provider`" — CP §6.14 names this exact shape: validate a
 * discriminator TOGETHER with its dependent required fields, or a client
 * sending `{kind: 'provider'}` with neither reaches the domain half-formed.
 *
 * This is a real check, not a cast. `provider` is tested against the contract's
 * own `PROVIDER_IDS` allowlist rather than trusted as a string, because a
 * provider id that is not one of ours would end up rendered on a ledger row
 * and used as an object key.
 */
export function narrowEngine(dto: LedgerEngineDto): LedgerEngine {
  if (dto.kind === 'free-panel') return { kind: 'free-panel' };

  const provider = PROVIDER_IDS.find((id) => id === dto.provider);
  if (provider === undefined) {
    throw new BadRequestException('engine.provider must name a provider Dossier supports');
  }
  if (dto.tier !== 'fast' && dto.tier !== 'max') {
    throw new BadRequestException('engine.tier must be fast or max');
  }
  return { kind: 'provider', provider, tier: dto.tier };
}

/** Same reasoning as `narrowEngine`, for the panel. */
export function narrowPanel(dto: LedgerPanelDto | null | undefined): LedgerPanel | null {
  if (dto === null || dto === undefined) return null;
  return dto.kind === 'providers'
    ? { kind: 'providers', count: dto.count }
    : { kind: 'clis', count: dto.count };
}

export class CancelLedgerEntryDto {
  /**
   * Why it stopped, in the words the row will carry.
   *
   * Required, and it replaces the summary rather than being appended: the
   * macOS mock's cancelled row reads "Cancelled after 4 minutes — the estimate
   * already committed is not refunded", which is the sentence that stops the
   * amount looking like a billing error.
   */
  @IsString()
  @Length(1, MAX_LABEL_SUMMARY)
  summary!: string;
}
