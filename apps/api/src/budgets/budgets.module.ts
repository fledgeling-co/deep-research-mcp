import { Module } from '@nestjs/common';
import { CreditsModule } from '../credits/credits.module';
import { LedgerModule } from '../ledger/ledger.module';
import { VaultModule } from '../vault/vault.module';
import { BudgetsController } from './budgets.controller';
import { BudgetsService } from './budgets.service';

// The stores and the notifier are provided globally by `PersistenceModule`,
// the same way the pairing ports are, so this module declares only what it owns.
// `LedgerModule` is imported rather than its service re-provided: declaring
// the same provider in two modules' `providers` arrays creates two singletons
// and diverging state (CP §2). `VaultModule` for the same reason — it owns the
// fact that produces `held-in-cloud`, and a second reader of the vault store
// would be a second opinion about where a key is.
@Module({
  imports: [LedgerModule, CreditsModule, VaultModule],
  controllers: [BudgetsController],
  providers: [BudgetsService],
  exports: [BudgetsService],
})
export class BudgetsModule {}
