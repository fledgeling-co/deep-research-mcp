import { Module } from '@nestjs/common';
import { LedgerController } from './ledger.controller';
import { LedgerService } from './ledger.service';

// The store is provided globally by `PersistenceModule`, the same way the
// budget ports are, so this module declares only what it owns.
//
// `LedgerService` is exported because `BudgetsModule` needs it: the row is
// written inside the commit, not after it. That is a real dependency between
// two feature modules and it points one way — budgets depends on ledger, never
// the reverse — so it needs no `forwardRef` (CP §2).
@Module({
  controllers: [LedgerController],
  providers: [LedgerService],
  exports: [LedgerService],
})
export class LedgerModule {}
