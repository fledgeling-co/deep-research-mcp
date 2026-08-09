import { IsIn, IsOptional, IsString, Matches, MaxLength } from 'class-validator';
import { APNS_ENVIRONMENTS, PUSH_TOKEN_KINDS } from '@dossier/contract';

/**
 * Push registration at the HTTP boundary.
 *
 * Class-based for the same reason every other DTO here is: Nest's global
 * `ValidationPipe` only enforces class-validator metadata, so a Zod-only DTO is
 * validated by nothing (CP §2). `@dossier/contract`'s `pushTokenSchema` stays
 * authoritative for non-Nest consumers and the pattern is the same one.
 *
 * The pattern is not decoration. This value ends up in an APNs request path
 * (`/3/device/${token}`), and hex is what stops a newline or a slash writing the
 * rest of the request. It is validated here AND in `ApnsClient.send`, because a
 * guard written only at the edge is a guard one new call site away from absent.
 */
export class RegisterPushTokenDto {
  @IsIn([...PUSH_TOKEN_KINDS])
  kind!: (typeof PUSH_TOKEN_KINDS)[number];

  @IsString()
  @Matches(/^[0-9a-f]{64,256}$/, {
    message: 'A push token is 64–256 lowercase hex characters',
  })
  token!: string;

  /**
   * Set for a `liveActivityUpdate` token and null otherwise.
   *
   * An Activity's push token belongs to one Activity, which belongs to one run;
   * without the run id the server would know a token exists and not which
   * Activity it updates.
   */
  @IsOptional()
  @IsString()
  @MaxLength(64)
  runId?: string | null;

  /**
   * Which APNs host minted it.
   *
   * A sandbox token sent to the production host comes back `BadDeviceToken`,
   * which is indistinguishable at the wire from a token that has genuinely died
   * — so without this field a TestFlight build's tokens are pruned as dead on
   * every send.
   */
  @IsIn([...APNS_ENVIRONMENTS])
  environment!: (typeof APNS_ENVIRONMENTS)[number];
}

export class RevokePushTokenDto {
  @IsString()
  @Matches(/^[0-9a-f]{64,256}$/, {
    message: 'A push token is 64–256 lowercase hex characters',
  })
  token!: string;
}
