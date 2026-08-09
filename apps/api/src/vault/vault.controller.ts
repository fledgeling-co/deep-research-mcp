import {
  Body,
  ConflictException,
  Controller,
  Delete,
  Get,
  HttpCode,
  NotFoundException,
  Param,
  Put,
  UnauthorizedException,
  UseGuards,
} from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import {
  PROVIDER_IDS,
  VAULT_DISCLOSURE_VERSION,
  type ProviderId,
  type VaultStatusResponse,
} from '@dossier/contract';
import {
  CallerDevice,
  DeviceCredentialGuard,
  type DeviceIdentity,
} from '../auth/device-credential.guard';
import { VaultService } from './vault.service';
import { DepositKeyDto, RevokeKeyDto } from './dto/vault.dto';

/**
 * The key vault, over the wire.
 *
 * Three routes, all device-authenticated and all fleet-scoped by the credential
 * rather than by anything the caller says (CP §4 A01).
 *
 * **`release` is not here and must never be.** It is the only method on
 * `VaultService` that returns key material; it is called in-process by the
 * thing that executes a cloud run. Giving it a route would end the property
 * that no read path on this API returns a provider key.
 *
 * Rate limits are per route (CP §6.11). Depositing and revoking are humans
 * pressing buttons and are held far below the status read, which every client's
 * budgets screen polls alongside.
 */
@Controller('v1')
@UseGuards(DeviceCredentialGuard)
export class VaultController {
  constructor(private readonly vault: VaultService) {}

  @Get('vault')
  async status(@CallerDevice() caller: DeviceIdentity | null): Promise<VaultStatusResponse> {
    return this.vault.statusFor(required(caller).fleetId, Date.now());
  }

  /**
   * Deposit a key for cloud execution.
   *
   * A refused deposit is a 409 rather than a 200 carrying a refusal, which is
   * the opposite of what `budgets/commit` does — and deliberately. A budget
   * refusal is the correct outcome of a correct request and carries evidence
   * the card renders. This refusal means the request could not be performed at
   * all because the deployment holds no encryption key, and a client that
   * treated it as a normal response would show a key as deposited.
   */
  @Put('vault/:provider')
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  async deposit(
    @Param('provider') provider: string,
    @Body() body: DepositKeyDto,
    @CallerDevice() caller: DeviceIdentity | null,
  ): Promise<VaultStatusResponse> {
    const identity = required(caller);
    const result = await this.vault.deposit(
      identity.fleetId,
      knownProvider(provider),
      // The acknowledgement is re-stated from the constant rather than passed
      // through from the body. `Equals` has already refused anything else, so
      // the two are equal by then — and taking the literal from the contract
      // means the service's schema type stays a literal rather than widening to
      // `number`, which is what would let a future caller supply any version.
      { key: body.key, acknowledgedDisclosure: VAULT_DISCLOSURE_VERSION },
      Date.now(),
    );
    if (!result.ok) throw new ConflictException(result.reason);
    // The whole board comes back rather than the one entry, matching
    // `BudgetsController`: these states are shown together and a client that
    // patched one row locally would drift.
    return this.vault.statusFor(identity.fleetId, Date.now());
  }

  /**
   * Revoke a held key — or, called again on a revoked one, forget the record.
   *
   * Two effects from one verb, and stated rather than incidental. The first
   * destroys the key and leaves a tombstone, because "revoked" is a fact the
   * person needs to see rather than a silent return to "no key set". The second
   * clears the tombstone, which is how they reach a clean row again, and the
   * refusal a revoked key produces names exactly that as a way out.
   */
  @Delete('vault/:provider')
  @HttpCode(200)
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  async revoke(
    @Param('provider') provider: string,
    @Body() body: RevokeKeyDto,
    @CallerDevice() caller: DeviceIdentity | null,
  ): Promise<VaultStatusResponse> {
    const identity = required(caller);
    const result = await this.vault.revoke(
      identity.fleetId,
      knownProvider(provider),
      body.reason,
      Date.now(),
    );
    if (result.outcome === 'absent') {
      throw new NotFoundException('No key is held for that provider');
    }
    return this.vault.statusFor(identity.fleetId, Date.now());
  }
}

function required(caller: DeviceIdentity | null): DeviceIdentity {
  if (caller === null) throw new UnauthorizedException('A device credential is required');
  return caller;
}

/** A path parameter is untrusted input and is narrowed before it indexes anything. */
function knownProvider(value: string): ProviderId {
  const found = PROVIDER_IDS.find((p) => p === value);
  if (found === undefined) throw new NotFoundException(`${value} is not a provider Dossier supports`);
  return found;
}
