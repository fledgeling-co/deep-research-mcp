import { IsBoolean, IsInt, IsNotEmpty, IsOptional, IsString, Max, MaxLength, Min } from 'class-validator';
import { MAX_RESERVATIONS_EXAMINED } from '../reconciliation.service';

/**
 * The reconciliation request.
 *
 * Every field carries a `class-validator` decorator, because a bare
 * `field: string` is not validated at all (CP §2) — and this is the body of the
 * one route in the product that gives money back.
 */
export class ReconcileReservationsDto {
  /** The acting admin's email. Never blank — that is the point of the audit row. */
  @IsString()
  @IsNotEmpty()
  @MaxLength(320)
  actor!: string;

  /**
   * The cutoff, epoch ms. **Required, and deliberately not defaulted.**
   *
   * A default would drift forward with the clock and eventually authorise
   * releasing runs that postdate durable run storage — where a missing record
   * has stopped meaning "the old restart lost it" and started meaning "something
   * is wrong now". Making the operator state the date is what keeps this sweep
   * bounded to the damage it was written for.
   */
  @IsInt()
  @Min(0)
  before!: number;

  /**
   * Whether to actually release. Absent means **no**, resolved at the boundary.
   *
   * The default call reports the evidence and changes nothing, so seeing what
   * would happen never risks doing it.
   */
  @IsOptional()
  @IsBoolean()
  apply?: boolean;

  /** How many reservations to examine. Bounded either way (CP §6.14). */
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(MAX_RESERVATIONS_EXAMINED)
  limit?: number;
}
