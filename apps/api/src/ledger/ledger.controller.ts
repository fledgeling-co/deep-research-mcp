import {
  BadRequestException,
  Body,
  Controller,
  Get,
  HttpCode,
  NotFoundException,
  Param,
  Post,
  Put,
  Query,
  UnauthorizedException,
  UseGuards,
} from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import {
  InvalidLedgerCursorError,
  LEDGER_MAX_PAGE_SIZE,
  LEDGER_PAGE_SIZE,
  type LedgerPage,
  type RunLabel,
} from '@dossier/contract';
import {
  CallerDevice,
  DeviceCredentialGuard,
  type DeviceIdentity,
} from '../auth/device-credential.guard';
import { LedgerService } from './ledger.service';
import { CancelLedgerEntryDto, SetLedgerLabelDto } from './dto/ledger.dto';

/**
 * The transaction list, over the wire.
 *
 * Every route is device-authenticated and every query is scoped by the fleet
 * the credential resolved to. There is no route that takes a fleet id from the
 * caller (CP §4 A01) and no route that reads another fleet's ledger — the
 * ledger is the most sensitive read surface in the product, because it is a
 * list of what a person has been researching.
 *
 * There is deliberately **no POST that creates a row.** A row is written by
 * `POST /v1/budgets/commit`, in the same call that moves the money. A create
 * endpoint here would allow a charge and its row to be written separately, and
 * the failure between the two is exactly the unlabelled debit this feature
 * exists to abolish.
 */
@Controller('v1')
@UseGuards(DeviceCredentialGuard)
export class LedgerController {
  constructor(private readonly ledger: LedgerService) {}

  /**
   * This period's transactions, newest first, with the whole period's totals.
   *
   * A high throttle ceiling: the Spend screen polls this next to the budget
   * board, which is already on a poll.
   */
  @Get('ledger')
  async list(
    @Query('cursor') cursor: string | undefined,
    @Query('limit') limit: string | undefined,
    @CallerDevice() caller: DeviceIdentity | null,
  ): Promise<LedgerPage> {
    const identity = required(caller);
    try {
      return await this.ledger.page({
        fleetId: identity.fleetId,
        cursor: cursor === undefined || cursor === '' ? null : cursor,
        limit: pageLimit(limit),
        now: Date.now(),
      });
    } catch (error: unknown) {
      // CP §6.3: a cursor is untrusted input, and the failure this guards is
      // specific — an unguarded decode surfacing as a 500 with a stack trace
      // instead of a 400 with a sentence the UI can show.
      if (error instanceof InvalidLedgerCursorError) throw new BadRequestException(error.message);
      throw error;
    }
  }

  /**
   * Upgrade a provisional label once generation lands.
   *
   * `PUT` rather than `PATCH` because the whole label is replaced, and the
   * never-downgrade rule lives in the store's filter rather than here — a
   * check in this method would be lost the moment a second caller appeared.
   */
  @Put('ledger/:runId/label')
  @Throttle({ default: { limit: 60, ttl: 60_000 } })
  async setLabel(
    @Param('runId') runId: string,
    @Body() body: SetLedgerLabelDto,
    @CallerDevice() caller: DeviceIdentity | null,
  ): Promise<{ label: RunLabel }> {
    const identity = required(caller);
    const updated = await this.ledger.setLabel({
      fleetId: identity.fleetId,
      runId: knownRunId(runId),
      label: body.label,
    });
    if (updated === null) throw new NotFoundException('No transaction for that run');
    return {
      label: {
        title: updated.title,
        summary: updated.summary,
        provenance: updated.provenance,
      },
    };
  }

  /**
   * Mark a run cancelled. The committed cost stays on the row.
   *
   * 200 with the row rather than 204: the client re-renders the transaction
   * immediately, and the amount it must keep showing is the one this response
   * carries.
   */
  @Post('ledger/:runId/cancel')
  @HttpCode(200)
  @Throttle({ default: { limit: 60, ttl: 60_000 } })
  async cancel(
    @Param('runId') runId: string,
    @Body() body: CancelLedgerEntryDto,
    @CallerDevice() caller: DeviceIdentity | null,
  ): Promise<{ state: 'cancelled'; amountCents: number; summary: string }> {
    const identity = required(caller);
    const updated = await this.ledger.cancel({
      fleetId: identity.fleetId,
      runId: knownRunId(runId),
      summary: body.summary,
    });
    if (updated === null) throw new NotFoundException('No transaction for that run');
    return { state: 'cancelled', amountCents: updated.amountCents, summary: updated.summary };
  }
}

function required(caller: DeviceIdentity | null): DeviceIdentity {
  if (caller === null) throw new UnauthorizedException('A device credential is required');
  return caller;
}

/** A path parameter is untrusted input and is bounded before it reaches a query. */
function knownRunId(value: string): string {
  if (value.length === 0 || value.length > 64) {
    throw new NotFoundException('No transaction for that run');
  }
  return value;
}

/**
 * A query string is untrusted input. `Number('twelve')` is `NaN`, and `NaN`
 * reaching `Math.min` yields `NaN`, which reaches the driver as a limit of
 * nothing — so the parse is checked rather than coerced.
 */
function pageLimit(raw: string | undefined): number {
  if (raw === undefined || raw === '') return LEDGER_PAGE_SIZE;
  const parsed = Number(raw);
  if (!Number.isInteger(parsed) || parsed < 1) {
    throw new BadRequestException('limit must be a positive whole number');
  }
  return Math.min(parsed, LEDGER_MAX_PAGE_SIZE);
}
