import { IsInt, Max, Min } from 'class-validator';

/**
 * The HTTP boundary DTO for credits.
 *
 * Class-based for the same reason `ledger.dto.ts` is: Nest's global
 * `ValidationPipe` only enforces class-validator metadata, so a Zod-only DTO
 * passes through the pipe validated by nothing (CP §2). The Zod schemas in
 * `@dossier/contract` stay authoritative for every non-Nest consumer.
 *
 * There is deliberately **no DTO for a grant.** Credits are added by
 * `CreditsService.grantFromPayment`, reachable only from a verified payment,
 * and a request body that could name an amount to add is the shape this file
 * must not contain — the absence is the control.
 */
export class StartTopUpDto {
  /**
   * Bounded here and checked against the offered amounts in the service.
   *
   * The bounds are the cheap guard that stops a hostile integer reaching the
   * arithmetic; `isTopUpAmount` is the real rule, and it lives in the contract
   * so the Mac and the web apply the same one.
   */
  @IsInt()
  @Min(100)
  @Max(1_000_000)
  cents!: number;
}
