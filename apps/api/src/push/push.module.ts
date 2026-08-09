import { Global, Module } from '@nestjs/common';
import { BUDGET_NOTIFIER } from '../budgets/ports';
import { HttpBudgetNotifier } from '../budgets/budget.notifier';
import { RUN_NOTIFIER } from '../runs/ports';
import { ApnsClient } from './apns.client';
import { ApnsRunNotifier } from './apns.run-notifier';
import { PushAndEmailBudgetNotifier } from './budget.push-notifier';
import { PushService } from './push.service';

/**
 * The transport, and the two ports it fills.
 *
 * It binds `RUN_NOTIFIER` and `BUDGET_NOTIFIER` here rather than in
 * `PersistenceModule`, which is where their placeholders lived. That module
 * chooses between a Mongo store and an in-memory one; a notifier is not storage
 * and had only ever been there because there was nowhere else to put it. Those
 * two bindings are removed there in the same change — leaving both would give
 * two providers for one token, which resolves to whichever module the container
 * reached first and is the kind of wiring that works until an import order
 * changes.
 *
 * `@Global` for the same reason `PersistenceModule` is: `RunsModule` and
 * `BudgetsModule` need these tokens and neither should have to learn that push
 * exists to get one.
 *
 * `DEVICE_STORE` comes from `PersistenceModule`, which is also global.
 */
@Global()
@Module({
  providers: [
    ApnsClient,
    PushService,
    HttpBudgetNotifier,
    { provide: RUN_NOTIFIER, useClass: ApnsRunNotifier },
    { provide: BUDGET_NOTIFIER, useClass: PushAndEmailBudgetNotifier },
  ],
  exports: [PushService, RUN_NOTIFIER, BUDGET_NOTIFIER],
})
export class PushModule {}
