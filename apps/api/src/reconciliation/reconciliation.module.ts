import { Module } from '@nestjs/common';
import { LedgerModule } from '../ledger/ledger.module';
import { ReconciliationController } from './reconciliation.controller';
import { ReconciliationService } from './reconciliation.service';

/**
 * Releasing money held against runs that never ran.
 *
 * Its own module rather than three more routes on `AdminModule` (CP §2: a new
 * feature gets its own module), and the separation is also what keeps this off
 * the console's merge surface while `DOS-delivery-observability` and the
 * support console are edited by other items.
 *
 * `LedgerModule` is imported for `LedgerService`, which it exports — the
 * ledger's rules about which states may be amended belong to the ledger, and
 * reading `LEDGER_STORE` directly would be a second copy of them. The
 * dependency points one way: reconciliation knows about the ledger, the ledger
 * knows nothing about reconciliation, so no `forwardRef` (CP §2).
 *
 * Every store it reads — runs, usage, credits, the audit log — arrives through
 * the global `PersistenceModule`.
 */
@Module({
  imports: [LedgerModule],
  controllers: [ReconciliationController],
  providers: [ReconciliationService],
})
export class ReconciliationModule {}
