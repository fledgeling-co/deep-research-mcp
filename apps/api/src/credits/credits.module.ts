import { Module } from '@nestjs/common';
import { LedgerModule } from '../ledger/ledger.module';
import { CreditsController } from './credits.controller';
import { CreditsService } from './credits.service';

// The store, the payment port and the entitlement are provided globally by
// `PersistenceModule`, the same way the budget ports are, so this module
// declares only what it owns.
//
// `LedgerModule` is imported rather than its service re-provided: declaring the
// same provider in two modules' `providers` arrays creates two singletons and
// diverging state (CP §2). `CreditsService` is exported because `BudgetsModule`
// needs it — the funding decision happens inside the commit, not beside it —
// and that dependency points one way, credits never importing budgets, so it
// needs no `forwardRef`.
@Module({
  imports: [LedgerModule],
  controllers: [CreditsController],
  providers: [CreditsService],
  exports: [CreditsService],
})
export class CreditsModule {}
