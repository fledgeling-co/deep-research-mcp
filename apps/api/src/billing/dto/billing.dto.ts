import { IsIn, IsString, IsUrl, Length } from 'class-validator';
import { PLAN_IDS, type PlanId } from '@dossier/contract';

/**
 * The HTTP boundary DTOs for billing.
 *
 * Class-based for the same reason `ledger.dto.ts` is: Nest's global
 * `ValidationPipe` only enforces class-validator metadata, so a Zod-only DTO
 * passes through the pipe validated by nothing (CP §2).
 *
 * There is deliberately NO DTO for either webhook. Those bodies are read as raw
 * bytes and validated by their own verifier — a DTO would mean the global pipe
 * had already parsed and rewritten the body before the signature was checked,
 * which is precisely the order CP §4 A08 forbids.
 */

export class LinkFleetDto {
  @IsString()
  @Length(1, 64)
  fleetId!: string;

  @IsString()
  @Length(1, 128)
  accountId!: string;
}

/**
 * A transaction the phone bought, on its way to being verified.
 *
 * **One field, and that is the design.** Everything an entitlement depends on —
 * the plan, the expiry, the account, the environment — is read out of the signed
 * document itself. A `planId` here would be the device naming its own tier, and
 * an `accountId` here would be an IDOR with a valid Apple signature on it.
 *
 * Unlike the webhook bodies there IS a DTO, because this body is not
 * signature-checked as raw bytes — the signature is INSIDE it. So the global
 * pipe parsing first changes nothing about the order CP §4 A08 cares about.
 *
 * The length ceiling is a denial-of-service bound, not a validation: a JWS with
 * a full certificate chain runs a few kilobytes, and the verifier does real
 * asymmetric work on whatever arrives.
 */
export class RedeemAppleTransactionDto {
  @IsString()
  @Length(1, 100_000)
  signedTransaction!: string;
}

export class StartCheckoutDto {
  @IsString()
  @Length(1, 128)
  accountId!: string;

  @IsIn([...PLAN_IDS])
  planId!: PlanId;

  /**
   * Where Stripe returns the browser.
   *
   * `require_tld: false` so `dossier.local` works in development; the open-
   * redirect defence is not this decorator but the allowlist in
   * `StripeCheckout`, because a URL can be well-formed and still point at an
   * attacker (CP §4 A01).
   */
  @IsUrl({ require_tld: false })
  @Length(1, 500)
  returnUrl!: string;
}

export class StartPortalDto {
  @IsString()
  @Length(1, 128)
  accountId!: string;

  /**
   * Where Stripe returns the browser after the portal.
   *
   * Same shape and same defence as `StartCheckoutDto.returnUrl` — the allowlist
   * in `StripeBillingPortal`, not this decorator, is what stops an open redirect
   * (CP §4 A01). There is no plan field: the portal manages what already exists
   * and choosing is what it is for.
   */
  @IsUrl({ require_tld: false })
  @Length(1, 500)
  returnUrl!: string;
}
