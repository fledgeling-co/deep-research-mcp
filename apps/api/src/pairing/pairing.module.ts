import { Module } from '@nestjs/common';
import { DeviceCredentialGuard, OptionalDeviceCredentialGuard } from '../auth/device-credential.guard';
import { PairingController } from './pairing.controller';
import { PairingService } from './pairing.service';

/**
 * Issue and redeem. The stores arrive from the global `PersistenceModule` and
 * the HMAC key from the global `SecretsModule`, so this module owns the domain
 * and nothing else.
 *
 * The guards are provided here as well as in `DevicesModule` because a guard
 * named by `@UseGuards` is instantiated per module (CP §2); exporting one from
 * a shared module and forgetting the import is the usual way a Nest guard
 * silently fails to resolve its dependencies. Their own dependencies are
 * global, so the duplicates are stateless and share the one key.
 */
@Module({
  controllers: [PairingController],
  providers: [PairingService, DeviceCredentialGuard, OptionalDeviceCredentialGuard],
  exports: [PairingService],
})
export class PairingModule {}
