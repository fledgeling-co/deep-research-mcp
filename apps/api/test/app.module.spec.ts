import { NestFactory } from '@nestjs/core';
import { AppModule } from '../src/app.module';
import { BUDGET_NOTIFIER } from '../src/budgets/ports';
import { RUN_NOTIFIER } from '../src/runs/ports';
import { ApnsRunNotifier } from '../src/push/apns.run-notifier';
import { PushAndEmailBudgetNotifier } from '../src/push/budget.push-notifier';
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
    // until this feature. If either binding is ever restored there, one token
    // would have two providers and this asserts which one wins.
    expect(app.get(RUN_NOTIFIER)).toBeInstanceOf(ApnsRunNotifier);
    expect(app.get(BUDGET_NOTIFIER)).toBeInstanceOf(PushAndEmailBudgetNotifier);
    expect(app.get(PushService)).toBeInstanceOf(PushService);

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
