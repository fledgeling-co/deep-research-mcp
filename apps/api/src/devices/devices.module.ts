import { Module } from '@nestjs/common';
import { DeviceCredentialGuard } from '../auth/device-credential.guard';
import { BillingModule } from '../billing/billing.module';
import { DevicesController } from './devices.controller';
import { DevicesService } from './devices.service';

/**
 * Fleet read, rename, unpair, heartbeat and the dispatch guard.
 *
 * Imports `BillingModule` for the `ENTITLEMENTS` token, which is what the cloud
 * row and the cloud refusal are built from. That is the only thing this module
 * knows about billing: `DevicesService` reads one boolean and one sentence, and
 * has never heard of a plan, a till or a webhook.
 */
@Module({
  imports: [BillingModule],
  controllers: [DevicesController],
  providers: [DevicesService, DeviceCredentialGuard],
  exports: [DevicesService],
})
export class DevicesModule {}
