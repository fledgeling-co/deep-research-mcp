import { Module } from '@nestjs/common';
import { VaultController } from './vault.controller';
import { VaultService } from './vault.service';

/**
 * The store and the keyring are provided globally by `PersistenceModule`,
 * matching `BudgetsModule` and `SyncModule`.
 *
 * `VaultService` is exported because `BudgetsService` reads it to derive
 * `held-in-cloud`. The dependency points one way — budgets knows about the
 * vault, the vault knows nothing about budgets — so there is no `forwardRef`
 * (CP §2).
 */
@Module({
  controllers: [VaultController],
  providers: [VaultService],
  exports: [VaultService],
})
export class VaultModule {}
