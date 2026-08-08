import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  NotFoundException,
  Param,
  Post,
  Put,
  UnauthorizedException,
  UseGuards,
} from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import {
  DEFAULT_WARN_THRESHOLD,
  PROVIDER_IDS,
  type BudgetsResponse,
  type ProviderId,
  type FundingDecision,
} from '@dossier/contract';
import {
  CallerDevice,
  DeviceCredentialGuard,
  type DeviceIdentity,
} from '../auth/device-credential.guard';
import { BudgetsService } from './budgets.service';
import { CommitDto, PreflightDto, SetBudgetDto, SetProviderKeyDto, SettleDto } from './dto/budgets.dto';
import { narrowEngine, narrowPanel } from '../ledger/dto/ledger.dto';

/**
 * Per-key budgets, over the wire.
 *
 * Every route is device-authenticated and every query is scoped by the fleet
 * the credential resolved to. There is no route that takes a fleet id from the
 * caller (CP §4 A01).
 *
 * **No route on this controller returns key material and none accepts it.**
 * The read path returns a masked display string; the write path's DTO has no
 * field a secret could occupy. That is the whole of A7, and it is a property of
 * the shapes rather than of anyone's care.
 *
 * Rate limits are per route (CP §6.11): a budget read rides the same poll as
 * the fleet and needs a high ceiling, while setting a limit is a human
 * pressing a button.
 */
@Controller('v1')
@UseGuards(DeviceCredentialGuard)
export class BudgetsController {
  constructor(private readonly budgets: BudgetsService) {}

  /** Every provider, including the unset ones — the mock's dashed "not set" row. */
  @Get('budgets')
  async list(@CallerDevice() caller: DeviceIdentity | null): Promise<BudgetsResponse> {
    const identity = required(caller);
    return this.budgets.rowsFor(identity.fleetId, Date.now());
  }

  @Put('budgets/:provider')
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  async setBudget(
    @Param('provider') provider: string,
    @Body() body: SetBudgetDto,
    @CallerDevice() caller: DeviceIdentity | null,
  ): Promise<BudgetsResponse> {
    const identity = required(caller);
    await this.budgets.setBudget(identity.fleetId, knownProvider(provider), {
      limitCents: body.limitCents,
      period: body.period ?? 'calendar-month',
      warnThreshold: body.warnThreshold ?? DEFAULT_WARN_THRESHOLD,
    });
    // The whole board comes back rather than the one row: four budgets are
    // shown together on every surface, and a client that patched one row
    // locally would drift from the server's period arithmetic.
    return this.budgets.rowsFor(identity.fleetId, Date.now());
  }

  @Delete('budgets/:provider')
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  async clearBudget(
    @Param('provider') provider: string,
    @CallerDevice() caller: DeviceIdentity | null,
  ): Promise<BudgetsResponse> {
    const identity = required(caller);
    const removed = await this.budgets.removeBudget(identity.fleetId, knownProvider(provider));
    if (!removed) throw new NotFoundException('No budget is set for that provider');
    return this.budgets.rowsFor(identity.fleetId, Date.now());
  }

  /**
   * Records that a key exists on a device and what it looks like.
   *
   * The key itself stays in that device's Keychain. This endpoint exists so the
   * phone and the web app can render `Set` / `Not set` and the masked string for
   * a key they will never hold (spec §3.3).
   */
  @Put('budgets/:provider/key')
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  async setKey(
    @Param('provider') provider: string,
    @Body() body: SetProviderKeyDto,
    @CallerDevice() caller: DeviceIdentity | null,
  ): Promise<BudgetsResponse> {
    const identity = required(caller);
    await this.budgets.setKey(identity.fleetId, knownProvider(provider), body);
    return this.budgets.rowsFor(identity.fleetId, Date.now());
  }

  /**
   * Advisory: would this fit? Reserves nothing.
   *
   * Feeds the composer's "Before you spend" card, which needs the remainder
   * before the person presses anything.
   *
   * A `FundingDecision` rather than a `SpendDecision` since `DOS-credits`: the
   * answer now includes which money each provider would draw on, and a refusal
   * can come from a budget, from a short credit balance, or from the gate. All
   * three arrive in one `refusals` list so a client renders whichever it is
   * given without knowing which combination it holds.
   */
  @Post('budgets/preflight')
  @HttpCode(200)
  async preflight(
    @Body() body: PreflightDto,
    @CallerDevice() caller: DeviceIdentity | null,
  ): Promise<FundingDecision> {
    const identity = required(caller);
    // The default is applied here rather than left to the service: `execution`
    // is optional on the wire and required once parsed, and a boundary that
    // resolves it once means no downstream caller has to remember which.
    return this.budgets.preflight(
      identity.fleetId,
      { estimate: body.estimate, requested: body.requested, execution: body.execution ?? 'local' },
      Date.now(),
    );
  }

  /**
   * Reserve the estimate, or refuse. 200 either way, carrying the decision.
   *
   * A refusal is not an error: it is the correct outcome of a correct request,
   * and it carries the evidence the card renders. A 402 or a 409 here would
   * make every client parse a status code to find a message the body already
   * has — the same reasoning as the dispatch guard's preflight.
   */
  @Post('budgets/commit')
  @HttpCode(200)
  @Throttle({ default: { limit: 60, ttl: 60_000 } })
  async commit(
    @Body() body: CommitDto,
    @CallerDevice() caller: DeviceIdentity | null,
  ): Promise<FundingDecision> {
    const identity = required(caller);
    // The engine and panel are narrowed here rather than trusted: class-validator
    // cannot tie a discriminator to its dependent required fields (CP §6.14).
    return this.budgets.commit(
      identity.fleetId,
      {
        estimate: body.estimate,
        requested: body.requested,
        execution: body.execution ?? 'local',
        runId: body.runId,
        label: body.label,
        engine: narrowEngine(body.engine),
        panel: narrowPanel(body.panel),
      },
      Date.now(),
    );
  }

  @Post('budgets/settle')
  @HttpCode(200)
  @Throttle({ default: { limit: 60, ttl: 60_000 } })
  async settle(
    @Body() body: SettleDto,
    @CallerDevice() caller: DeviceIdentity | null,
  ): Promise<{ settled: true }> {
    const identity = required(caller);
    return this.budgets.settle(identity.fleetId, body, Date.now());
  }
}

function required(caller: DeviceIdentity | null): DeviceIdentity {
  if (caller === null) throw new UnauthorizedException('A device credential is required');
  return caller;
}

/**
 * A path parameter is untrusted input and is narrowed before it indexes
 * anything (CP §1). An unknown provider is a 404 rather than a crash inside
 * `providerDescriptor`.
 */
function knownProvider(value: string): ProviderId {
  const found = PROVIDER_IDS.find((p) => p === value);
  if (found === undefined) throw new NotFoundException(`${value} is not a provider Dossier supports`);
  return found;
}
