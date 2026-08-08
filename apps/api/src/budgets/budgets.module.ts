import { Module } from '@nestjs/common';
import { CreditsModule } from '../credits/credits.module';
import { LedgerModule } from '../ledger/ledger.module';
import { BudgetsController } from './budgets.controller';
import { BudgetsService } from './budgets.service';

// The stores and the notifier are provided globally by `PersistenceModule`,
// the same way the pairing ports are, so this module declares only what it owns.
// `LedgerModule` is imported rather than its service re-provided: declaring
// the same provider in two modules' `providers` arrays creates two singletons
// and diverging state (CP §2).
@Module({
  imports: [LedgerModule, CreditsModule],
  controllers: [BudgetsController],
  providers: [BudgetsService],
  exports: [BudgetsService],
})
export class BudgetsModule {}
