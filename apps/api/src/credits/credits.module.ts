import { Module } from '@nestjs/common';
import { BillingModule } from '../billing/billing.module';
import { LedgerModule } from '../ledger/ledger.module';
import { CreditsController } from './credits.controller';
import { CreditsService } from './credits.service';

// The store and the payment port are provided globally by `PersistenceModule`,
// the same way the budget ports are, so this module declares only what it owns.
//
// `BillingModule` is imported for the `ENTITLEMENTS` token, exactly as
// `DevicesModule` does. The comment here used to say persistence provided it —
// it does not, and has not since `BillingModule` took that binding to break a
// cycle. `CreditsService` injects it to enforce "credits are cloud subscribers
// only", so with the import missing the container threw at boot:
// "Nest can't resolve dependencies of the CreditsService (…, ?, LedgerService)".
// The dependency points one way, credits → billing → persistence, so this needs
// no `forwardRef`.
//
// `LedgerModule` is imported rather than its service re-provided: declaring the
// same provider in two modules' `providers` arrays creates two singletons and
// diverging state (CP §2). `CreditsService` is exported because `BudgetsModule`
// needs it — the funding decision happens inside the commit, not beside it —
// and that dependency points one way, credits never importing budgets, so it
// needs no `forwardRef`.
@Module({
  imports: [BillingModule, LedgerModule],
  controllers: [CreditsController],
  providers: [CreditsService],
  exports: [CreditsService],
})
export class CreditsModule {}
