import { Global, Module } from '@nestjs/common';
import { BUDGET_NOTIFIER } from '../budgets/ports';
import { HttpBudgetNotifier } from '../budgets/budget.notifier';
import { RUN_ACTIVITY_NOTIFIER, RUN_NOTIFIER } from '../runs/ports';
import { ApnsClient } from './apns.client';
import { ApnsRunNotifier } from './apns.run-notifier';
import { PushAndEmailBudgetNotifier } from './budget.push-notifier';
import { DurableActivityNotifier } from './durable.activity-notifier';
import { DurableRunNotifier } from './durable.run-notifier';
import { NoticeDrain } from './notice.drain';
import { NoticeOutbox } from './notice.outbox';
import { NoticeRetention } from './notice.retention';
import { RUN_NOTICE_SENDER } from './ports';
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
 * `DEVICE_STORE` and `RUN_NOTICE_STORE` come from `PersistenceModule`, which is
 * also global.
 *
 * ## One `ApnsRunNotifier`, three tokens (DOS-notice-durability)
 *
 * `RUN_NOTIFIER` now resolves to `DurableRunNotifier`, which records a notice
 * before sending it and marks it afterwards — the half `DOS-run-persistence`
 * built and the merge with this feature's transport had to drop. It does not
 * replace the transport; it holds it.
 *
 * The rule this module was written to protect is unchanged and is now doing
 * more work: **`useExisting`, never a second `useClass`**. `ApnsRunNotifier` is
 * constructed once and reached under three names — `RUN_ACTIVITY_NOTIFIER`
 * directly, `RUN_NOTICE_SENDER` for the durable notifier and the drain to send
 * through, and (transitively) `RUN_NOTIFIER` through the wrapper. Two `useClass`
 * bindings would build two `ApnsRunNotifier`s, and therefore two
 * `PushService`s, and therefore two HTTP/2 sessions to APNs — for a class that
 * holds a connection, that is a resource leak dressed as wiring.
 *
 * `RUN_NOTIFIER` has exactly one provider, which is the brief's first
 * requirement made structural rather than promised.
 *
 * ## One OUTBOX, three producers (DOS-delivery-observability)
 *
 * `RUN_ACTIVITY_NOTIFIER` now resolves to `DurableActivityNotifier` and the
 * budget notifier records through the same `NoticeOutbox`, so all three
 * producers store-and-forward through one queue, one drain and one death policy
 * instead of one having durability and two losing a delivery whenever the
 * process died.
 *
 * The `useExisting` rule is doing more work again and is unchanged.
 * `ApnsRunNotifier` is still constructed exactly once and is still the only
 * thing that touches APNs: it is reached as `RUN_NOTICE_SENDER`, and everything
 * else — the run adapter, the activity adapter, the budget notifier, the drain —
 * reaches it through `NoticeOutbox`, which holds that one instance. Two
 * `useClass` bindings would build two `ApnsRunNotifier`s, therefore two
 * `PushService`s, therefore two HTTP/2 sessions to APNs, which for a class that
 * holds a connection is a resource leak dressed as wiring.
 */
@Global()
@Module({
  providers: [
    ApnsClient,
    PushService,
    HttpBudgetNotifier,
    ApnsRunNotifier,
    { provide: RUN_NOTICE_SENDER, useExisting: ApnsRunNotifier },
    NoticeOutbox,
    DurableRunNotifier,
    { provide: RUN_NOTIFIER, useExisting: DurableRunNotifier },
    DurableActivityNotifier,
    { provide: RUN_ACTIVITY_NOTIFIER, useExisting: DurableActivityNotifier },
    NoticeDrain,
    NoticeRetention,
    { provide: BUDGET_NOTIFIER, useClass: PushAndEmailBudgetNotifier },
  ],
  exports: [PushService, RUN_NOTIFIER, RUN_ACTIVITY_NOTIFIER, BUDGET_NOTIFIER],
})
export class PushModule {}
