import { NestFactory } from '@nestjs/core';
import { AppModule } from '../src/app.module';
import { BUDGET_NOTIFIER } from '../src/budgets/ports';
import { RUN_ACTIVITY_NOTIFIER, RUN_NOTICE_STORE, RUN_NOTIFIER } from '../src/runs/ports';
import { ApnsRunNotifier } from '../src/push/apns.run-notifier';
import { PushAndEmailBudgetNotifier } from '../src/push/budget.push-notifier';
import { DurableActivityNotifier } from '../src/push/durable.activity-notifier';
import { DurableRunNotifier } from '../src/push/durable.run-notifier';
import { NoticeOutbox } from '../src/push/notice.outbox';
import { NoticeDrain } from '../src/push/notice.drain';
import { RUN_NOTICE_SENDER } from '../src/push/ports';
import { PushService } from '../src/push/push.service';

/**
 * The container boots.
 *
 * `persistence.module.ts` records why this test exists, in its own words: two
 * providers were bound with `useClass` where their constructors took defaulted
 * parameters, Nest read `design:paramtypes`, tried to inject `String` and
 * `Function`, and threw `UndefinedDependencyException` at boot — so the API did
 * not start at all. *Nothing caught it.* `pnpm gate` runs lint, typecheck and
 * build, and none of those instantiate a module; the unit suites construct their
 * classes directly with explicit arguments, which is the one path that works.
 *
 * `DOS-push-transport` moves two tokens between modules and adds a third
 * provider graph, which is exactly the change that failure mode is made of. So
 * the gap is closed rather than described again.
 *
 * No `MONGODB_URI` or `REDIS_URL`, so this is the in-memory configuration a
 * contributor gets from `pnpm dev` — the one that has to work.
 *
 * `NestFactory.createApplicationContext` rather than `@nestjs/testing`: it
 * compiles the identical provider graph using `@nestjs/core`, which is already a
 * dependency. Adding `@nestjs/testing` for this would mean editing
 * `pnpm-lock.yaml`, which ORCHESTRATOR.md names as this fleet's conflict
 * surface, to gain nothing the container does not already offer.
 */
describe('AppModule', () => {
  async function boot() {
    return NestFactory.createApplicationContext(AppModule, { logger: false });
  }

  it('compiles the whole container', async () => {
    const app = await boot();
    expect(app).toBeDefined();
    await app.close();
  });

  it('resolves the two notifier ports to the real transport, not to a placeholder', async () => {
    const app = await boot();

    // Both were bound in PersistenceModule to a recorder and an email-only hop
    // until DOS-push-transport. If either binding is ever restored there, one
    // token would have two providers and this asserts which one wins.
    //
    // `RUN_NOTIFIER` is now the DURABLE notifier rather than the transport
    // itself — DOS-notice-durability wraps one around the other, because the
    // recorder this line was written to displace was recording something worth
    // keeping. The transport is still what ends up on the wire; it is reached
    // through the wrapper, and the case below is what says so.
    expect(app.get(RUN_NOTIFIER)).toBeInstanceOf(DurableRunNotifier);
    expect(app.get(BUDGET_NOTIFIER)).toBeInstanceOf(PushAndEmailBudgetNotifier);
    expect(app.get(PushService)).toBeInstanceOf(PushService);

    await app.close();
  });

  /**
   * The brief's first requirement: *"One binding for `RUN_NOTIFIER`, not two.
   * `PushModule`'s warning is right: two `useClass` bindings for one token build
   * two instances and two APNs sessions."*
   *
   * Asserted on OBJECT IDENTITY rather than on the module's provider array,
   * because the array is what a future edit changes and identity is what the
   * defect actually is. A class holding an HTTP/2 connection built twice is a
   * resource leak that every unit test passes.
   */
  it('builds ONE transport, reached under every name that needs one', async () => {
    const app = await boot();

    const transport = app.get<ApnsRunNotifier>(RUN_NOTICE_SENDER);
    expect(transport).toBeInstanceOf(ApnsRunNotifier);

    // The outbox's sender is the same object the class token resolves to. Two
    // `useClass` bindings would make these different instances, and therefore
    // two `PushService`s and two HTTP/2 sessions.
    expect(app.get(ApnsRunNotifier)).toBe(transport);

    // Both run ports are wrappers now — `DOS-delivery-observability` moved the
    // Live Activity onto the outbox too, so `RUN_ACTIVITY_NOTIFIER` is no longer
    // the transport itself. What has to stay true is what this case was written
    // for: everything still reaches ONE transport.
    expect(app.get(RUN_NOTIFIER)).toBe(app.get(DurableRunNotifier));
    expect(app.get(RUN_ACTIVITY_NOTIFIER)).toBe(app.get(DurableActivityNotifier));

    await app.close();
  });

  /**
   * The brief's own first requirement, made structural: *one outbox, not three*.
   *
   * Three producers — run alerts, budget alerts and Live Activity updates — and
   * one `NoticeOutbox` between all of them and the wire. Asserted on object
   * identity for the same reason the case above is: a second outbox would give
   * `decideNoticeOutcome` a second caller with its own opinion about what is
   * dead, and every unit test would still pass.
   */
  it('puts all three producers through ONE outbox', async () => {
    const app = await boot();

    const outbox = app.get(NoticeOutbox);
    expect(outbox).toBeInstanceOf(NoticeOutbox);

    // Each adapter holds the outbox rather than a store and a sender of its own.
    // Reached through the private field on purpose: the alternative is a getter
    // that exists only for a test, and what is being asserted here is the wiring
    // rather than an API.
    const held = (subject: object): unknown => (subject as { outbox: unknown }).outbox;
    expect(held(app.get(DurableRunNotifier))).toBe(outbox);
    expect(held(app.get(DurableActivityNotifier))).toBe(outbox);
    expect(held(app.get(BUDGET_NOTIFIER))).toBe(outbox);

    // And the drain settles through the same one, so the inline path and the
    // drained path cannot become two implementations of "send and mark".
    expect((app.get(NoticeDrain) as unknown as { outbox: unknown }).outbox).toBe(outbox);

    await app.close();
  });

  /**
   * The outbox had a schema, an index and a suite since `DOS-run-persistence`
   * and was never reachable from the container: `RUN_NOTICE_MODEL` was not among
   * the models passed to `MongooseModule.forFeature`, so the only class that
   * wrote to it was unconstructable rather than merely unbound. Binding it as it
   * stood would have thrown at boot, which is the failure mode this whole file
   * exists for.
   */
  it('resolves the notice outbox and the drain that empties it', async () => {
    const app = await boot();

    expect(app.get(RUN_NOTICE_STORE)).toBeDefined();
    expect(app.get(NoticeDrain)).toBeInstanceOf(NoticeDrain);

    await app.close();
  });

  /**
   * With no APNs environment — which is CI, and every contributor's laptop —
   * the transport must report that it is unconfigured rather than look like one
   * that works. A7.
   */
  it('reports an unconfigured transport rather than pretending', async () => {
    const app = await boot();
    expect(app.get(PushService).configured).toBe(false);
    await app.close();
  });
});
