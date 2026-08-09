import { Global, Module } from '@nestjs/common';
import { BUDGET_NOTIFIER } from '../budgets/ports';
import { HttpBudgetNotifier } from '../budgets/budget.notifier';
import { RUN_ACTIVITY_NOTIFIER, RUN_NOTIFIER } from '../runs/ports';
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
 *
 * `RUN_NOTIFIER` and `RUN_ACTIVITY_NOTIFIER` resolve to ONE instance through
 * `useExisting`. Two `useClass` bindings would build two `ApnsRunNotifier`s, and
 * therefore two `PushService`s, and therefore two HTTP/2 sessions to APNs — for
 * a class that holds a connection, that is a resource leak dressed as wiring.
 */
@Global()
@Module({
  providers: [
    ApnsClient,
    PushService,
    HttpBudgetNotifier,
    ApnsRunNotifier,
    { provide: RUN_NOTIFIER, useExisting: ApnsRunNotifier },
    { provide: RUN_ACTIVITY_NOTIFIER, useExisting: ApnsRunNotifier },
    { provide: BUDGET_NOTIFIER, useClass: PushAndEmailBudgetNotifier },
  ],
  exports: [PushService, RUN_NOTIFIER, RUN_ACTIVITY_NOTIFIER, BUDGET_NOTIFIER],
})
export class PushModule {}
