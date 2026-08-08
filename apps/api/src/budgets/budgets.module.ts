import { Module } from '@nestjs/common';
import { BudgetsController } from './budgets.controller';
import { BudgetsService } from './budgets.service';

// The stores and the notifier are provided globally by `PersistenceModule`,
// the same way the pairing ports are, so this module declares only what it owns.
@Module({
  controllers: [BudgetsController],
  providers: [BudgetsService],
  exports: [BudgetsService],
})
export class BudgetsModule {}
