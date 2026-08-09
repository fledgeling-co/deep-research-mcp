import { Equals, IsOptional, IsString, Length, MaxLength } from 'class-validator';
import { VAULT_DISCLOSURE_VERSION } from '@dossier/contract';

/**
 * The HTTP boundary for the vault.
 *
 * **`DepositKeyDto` is the only DTO in `apps/api` with a field key material may
 * arrive in.** Every other one is written so that it has none — see
 * `budgets.dto.ts`'s header, which says so about itself. That property is worth
 * keeping true everywhere else precisely so this file is the single answer to
 * "where can a provider key be sent", and a reviewer has one place to look.
 *
 * Class-based, like every DTO here: Nest's global `ValidationPipe` enforces
 * class-validator metadata and nothing else, so a Zod-only DTO passes through
 * validated by nothing (CP §2). `depositKeyRequestSchema` in `@dossier/contract`
 * stays authoritative for every non-Nest consumer and the two are held together
 * by the shared version constant below.
 */
export class DepositKeyDto {
  /**
   * The provider key, in the clear.
   *
   * Bounded at both ends (CP §1). The lower bound is not decoration: an
   * eight-character "key" is a typo or a placeholder, and storing one would
   * produce a `held-in-cloud` row whose runs fail at the provider with an
   * authentication error nobody can trace back to this moment.
   */
  @IsString()
  @Length(8, 400)
  key!: string;

  /**
   * The disclosure version the caller rendered.
   *
   * `Equals`, not `IsInt`: a client that has not shown the CURRENT disclosure
   * cannot deposit, and when the wording changes the version bumps and stale
   * clients are refused until they update. What people agreed to is what they
   * were shown.
   *
   * It is a record rather than a security control — a literal in a body is
   * trivially forged — and it is the difference between four clients each
   * remembering to show a sheet and none of them being able to skip it.
   */
  @Equals(VAULT_DISCLOSURE_VERSION)
  acknowledgedDisclosure!: number;
}

export class RevokeKeyDto {
  @IsOptional()
  @IsString()
  @MaxLength(200)
  reason?: string;
}
