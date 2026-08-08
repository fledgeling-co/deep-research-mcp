import { Module } from '@nestjs/common';
import { BillingModule } from '../billing/billing.module';
import { AdminController } from './admin.controller';
import { AdminService } from './admin.service';
import { SuspensionModule } from './suspension.module';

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
 */
@Module({
  imports: [BillingModule, SuspensionModule],
  controllers: [AdminController],
  providers: [AdminService],
  exports: [AdminService],
})
export class AdminModule {}
