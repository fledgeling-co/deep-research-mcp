import { Module } from '@nestjs/common';
import { BillingModule } from '../billing/billing.module';
import { AdminController } from './admin.controller';
import { AdminService } from './admin.service';
import { DeliveryHealthController, DeliveryHealthService } from './delivery-health.controller';
import { SuspensionModule } from './suspension.module';
import { VaultHistoryController, VaultHistoryService } from './vault-history.controller';

/**
 * The support console's API surface.
 *
 * Depends on `BillingModule` for the reconciliation it must not re-derive, and
 * on `SuspensionModule` for the hold it shares with billing's own fold. Every
 * other store it reads — budgets, usage, ledger, credits, devices — arrives
 * through the global `PersistenceModule`, read-only.
 *
 * The dependency points one way: admin knows about billing, billing does not
 * know about admin, so there is no `forwardRef` (CP §2).
 *
 * `DeliveryHealthController` is a second controller rather than three more
 * routes on the first: it shares the guard and the module and reads only
 * `RUN_NOTICE_STORE`, and a separate file is what keeps two concurrent items off
 * one merge surface (`DOS-delivery-observability`).
 *
 * `VaultHistoryController` is a third, for the same reason and with the same
 * shape: it reads the vault release log and writes one audit row, and it adds
 * nothing to `AdminService` (`DOS-vault-history`).
 */
@Module({
  imports: [BillingModule, SuspensionModule],
  controllers: [AdminController, DeliveryHealthController, VaultHistoryController],
  providers: [AdminService, DeliveryHealthService, VaultHistoryService],
  exports: [AdminService],
})
export class AdminModule {}
