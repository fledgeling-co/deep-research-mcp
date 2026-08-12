import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module';
import { RedisWebhookEventLog } from './persistence/billing.mongo.stores';
import { REDIS_CLIENT, RedisRedeemAttemptStore } from './persistence/mongo.stores';
import { VaultService } from './vault/vault.service';
import { VAULT_STORE } from './vault/ports';
import { VAULT_KEYRING, type VaultKeyringPort } from './vault/vault.keyring';
import { NoticeRetention } from './push/notice.retention';
import { ReportsService } from './reports/reports.service';
import { ReportsController } from './reports/reports.controller';
import { REPORT_BODY_PORT, type ReportBodyPort } from './reports/ports';
import { VAULT_RELEASE_LOG, type VaultReleaseLogStore } from './vault/vault-release-log.ports';
import { VaultHistoryController, VaultHistoryService } from './admin/vault-history.controller';
import { AdminService } from './admin/admin.service';
import { BillingService } from './billing/billing.service';
import { BillingController } from './billing/billing.controller';
import {
  APPLE_WEBHOOKS,
  FLEET_LINK_STORE,
  type AppleWebhooks,
  type FleetLinkStore,
} from './billing/ports';

/**
 * The container actually resolves, and the controllers actually instantiate.
 *
 * `apps/api` had no test that built a module until this one, and the repo has
 * already paid for that: two providers registered with `useClass` took
 * defaulted constructor parameters, Nest read `design:paramtypes`, found
 * `String` and `Function`, and threw `UndefinedDependencyException` — so the
 * API did not start at all. Lint, typecheck and build all passed, because none
 * of them instantiate anything. `persistence.module.ts` records the incident.
 *
 * `DOS-key-vault` adds a module, a controller and two providers to that
 * container, so it adds the check it needs.
 *
 * **`NestFactory.create`, not `@nestjs/testing`.** The testing package is not a
 * dependency here, and adding one would touch `pnpm-lock.yaml` — a shared
 * surface with two branches in flight, and the conflict the orchestrator's
 * merge-ordering note exists for. `NestFactory` is already imported by
 * `main.ts`, and building the real application is a stronger check than
 * compiling a testing module anyway: it is the same call the process makes.
 *
 * Deliberately narrow. This asserts that the wiring resolves, not that anything
 * works — the behaviour lives in `vault.service.spec.ts`.
 */
describe('the API container', () => {
  it('builds, and the vault resolves with its store and its keyring', async () => {
    const app = await NestFactory.create(AppModule, { abortOnError: false });
    try {
      await app.init();

      expect(app.get(VaultService, { strict: false })).toBeInstanceOf(VaultService);
      expect(app.get(VAULT_STORE, { strict: false })).toBeDefined();

      // The keyring resolves and reports a posture rather than throwing. In
      // this configuration there is no DOSSIER_VAULT_KEK, so the honest answer
      // is "not accepting deposits" — which the status route then states.
      const keyring = app.get<VaultKeyringPort>(VAULT_KEYRING, { strict: false });
      expect(typeof keyring.available).toBe('boolean');
    } finally {
      await app.close();
    }
  });

  /**
   * Every provider that takes a symbol-provided dependency declares it.
   *
   * The suite above builds the container in the configuration the tests run in
   * — memory stores, no Redis — so it never instantiates the Redis branch, and
   * `RedisWebhookEventLog` shipped with a bare `constructor(private readonly
   * redis: Redis)`. `Redis` is a class and the client is provided under the
   * `REDIS_CLIENT` symbol, so Nest had nothing to resolve the parameter by and
   * the container failed to build. That is not an edge case: `PersistenceModule`
   * throws unless `REDIS_URL` is set in production, so production was the one
   * configuration guaranteed to hit it. Found by `DOS-fleet-account-link`'s e2e
   * harness, which was the first thing here to start the API with a Redis URL.
   *
   * Asserted on the injection metadata rather than by booting a live Redis: the
   * defect is exactly "this parameter carries no token", and a case that needs a
   * server would skip on the machines most likely to regress it.
   */
  it('declares an injection token for every Redis-backed provider', () => {
    // Nest's own key for `@Inject(...)`-declared parameters.
    const SELF_DECLARED_DEPS = 'self:paramtypes';

    const missing = [RedisWebhookEventLog, RedisRedeemAttemptStore].filter((provider) => {
      const declared = Reflect.getMetadata(SELF_DECLARED_DEPS, provider) as
        | { index: number; param: unknown }[]
        | undefined;
      return !declared?.some((dep) => dep.index === 0 && dep.param === REDIS_CLIENT);
    });

    // Named in the failure, because "false is not true" would say nothing about
    // which provider will refuse to build in production.
    expect(missing.map((provider) => provider.name)).toEqual([]);
  });

  /**
   * `DOS-api-report-body` adds a module, a controller and two providers, so it
   * adds the check it needs — the same bargain `DOS-key-vault` struck above.
   *
   * This is the only gate that would see a DI failure here. `pnpm gate` is
   * lint, typecheck and build, and none of the three instantiates a module;
   * `reports.service.spec.ts` and `report-body.http.spec.ts` construct their
   * classes directly, which is exactly the blind spot that let two providers
   * ship unable to resolve while every gate stayed green.
   */
  it('builds with the reports module, and its body port resolves', async () => {
    const app = await NestFactory.create(AppModule, { abortOnError: false });
    try {
      await app.init();

      expect(app.get(ReportsService, { strict: false })).toBeInstanceOf(ReportsService);

      // The port resolves to something with the method the service calls. The
      // service takes it by symbol, so a module that forgot to bind the token
      // — or bound it somewhere this module does not import — fails here and
      // nowhere else until the API refuses to start.
      const port = app.get<ReportBodyPort>(REPORT_BODY_PORT, { strict: false });
      expect(typeof port.read).toBe('function');

      // The controller instantiates too, which is a distinct failure: a guard
      // whose own dependencies are unresolvable takes the route down without
      // touching the service.
      expect(app.get(ReportsController, { strict: false })).toBeInstanceOf(ReportsController);
    } finally {
      await app.close();
    }
  });

  /**
   * `DOS-retention-sweepers` adds one provider to `PushModule`, so it adds the
   * check it needs — the same bargain the two above struck.
   *
   * `NoticeRetention` takes `RUN_NOTICE_STORE` by symbol, and `PushModule` does
   * not provide it: it comes from the global `PersistenceModule`. That is
   * exactly the wiring that resolves in a unit test constructing the class by
   * hand and fails when the container builds it, which is why this case exists
   * and why constructing it in `notice.retention.spec.ts` does not substitute.
   */
  it('builds with the notice retention sweeper, and its store resolves', async () => {
    const app = await NestFactory.create(AppModule, { abortOnError: false });
    try {
      await app.init();

      const retention = app.get(NoticeRetention, { strict: false });
      expect(retention).toBeInstanceOf(NoticeRetention);

      // It resolves AND its dependency is live: a sweep over an empty outbox
      // returns zero rather than throwing on an undefined store.
      await expect(retention.sweepOnce(Date.now())).resolves.toBe(0);
    } finally {
      await app.close();
    }
  });

  /**
   * `DOS-vault-history` adds a controller, a service and a store, so it adds
   * the check it needs — the same bargain the three above struck.
   *
   * Two distinct failures are covered here and by nothing else. `VaultService`
   * gained a THIRD symbol-provided constructor parameter, so the container
   * would refuse to build if `VAULT_RELEASE_LOG` were bound in the Mongo branch
   * and not the memory one — a difference no unit test sees, because every unit
   * test constructs the service by hand. And `VaultHistoryService` takes three
   * symbols that `AdminModule` does not provide (they arrive from the global
   * `PersistenceModule`), which is precisely the wiring that resolves when a
   * spec passes the stores in directly and fails when Nest builds it.
   */
  it('builds with the vault release log, and the history controller resolves', async () => {
    const app = await NestFactory.create(AppModule, { abortOnError: false });
    try {
      await app.init();

      // Bound in the branch these tests actually run in. A binding present in
      // only one of the two branches is the shape that ships green and fails on
      // the deployment that has MONGODB_URI set.
      const log = app.get<VaultReleaseLogStore>(VAULT_RELEASE_LOG, { strict: false });
      expect(typeof log.append).toBe('function');
      expect(typeof log.forKey).toBe('function');

      // The controller instantiates, which is a distinct failure from the
      // service resolving: a controller whose guard cannot resolve takes the
      // route down without touching the service.
      expect(app.get(VaultHistoryService, { strict: false })).toBeInstanceOf(VaultHistoryService);
      expect(app.get(VaultHistoryController, { strict: false })).toBeInstanceOf(
        VaultHistoryController,
      );

      // And the dependency is live rather than merely present: a read against a
      // key nothing has ever touched returns an empty history instead of
      // throwing on an undefined store.
      await expect(
        log.forKey({ fleetId: 'flt_nobody', provider: 'gemini', limit: 1 }),
      ).resolves.toEqual([]);
    } finally {
      await app.close();
    }
  });

  /**
   * `DOS-fleet-link-surface` adds no provider, and needs a case anyway — for a
   * failure the four above could not have.
   *
   * It adds a METHOD to a port two services reach through a symbol. A container
   * that resolved `FLEET_LINK_STORE` to an adapter without `holderOf` would
   * build perfectly, resolve perfectly, and throw the first time somebody opened
   * a fleet in the console — because `app.get` proves a binding exists and says
   * nothing about its shape. `PersistenceModule` binds this token in two
   * branches, so a method added to one and not the other is green here and
   * broken on the deployment that has `MONGODB_URI` set.
   *
   * Called rather than type-checked: `typeof x.holderOf === 'function'` passes
   * on a stub, and what is in doubt is whether the live binding answers.
   */
  it('builds with the live-tenancy read, and both its callers resolve', async () => {
    const app = await NestFactory.create(AppModule, { abortOnError: false });
    try {
      await app.init();

      const links = app.get<FleetLinkStore>(FLEET_LINK_STORE, { strict: false });
      // Null rather than a throw: the fleet is unheld, which is an answer.
      await expect(links.holderOf('flt_nobody_has_ever_claimed')).resolves.toBeNull();

      // Both services reach it through the same symbol, and each is a distinct
      // failure — the console and `/claim` would go down independently.
      expect(app.get(BillingService, { strict: false })).toBeInstanceOf(BillingService);
      expect(app.get(AdminService, { strict: false })).toBeInstanceOf(AdminService);

      await expect(
        app.get(BillingService, { strict: false }).standingFor('flt_nobody', 'acct_nobody'),
      ).resolves.toEqual({ state: 'unlinked' });
    } finally {
      await app.close();
    }
  });

  /**
   * `DOS-storekit-completion` adds a route and a method to a port, so it adds
   * the check it needs — the same bargain the five above struck.
   *
   * Two failures live here and nowhere else. `POST billing/apple/transaction`
   * carries `DeviceCredentialGuard`, whose own dependencies (`DEVICE_STORE` and
   * `PairingSecrets`) arrive from two different global modules — a guard that
   * cannot resolve takes the route down without the service ever being touched,
   * and `billing.redemption.spec.ts` constructs the controller by hand, which is
   * precisely the path that works whether or not the wiring does.
   *
   * And this item adds `verifyTransaction` to the `AppleWebhooks` port, which is
   * the `DOS-fleet-link-surface` shape exactly: a container resolving an adapter
   * without the new method would build perfectly, resolve perfectly, and throw
   * the first time somebody bought a subscription. `app.get` proves a binding
   * exists and says nothing about its shape.
   *
   * Called rather than type-checked, for the reason that case gives. The answer
   * asserted is the fail-closed one: with no `APPLE_ENVIRONMENT` in this
   * configuration the verifier must refuse rather than wave a transaction
   * through, so this doubles as proof that an unconfigured deployment cannot
   * mint a production entitlement.
   */
  it('builds with the App Store redemption route, and its verifier refuses unconfigured', async () => {
    const app = await NestFactory.create(AppModule, { abortOnError: false });
    try {
      await app.init();

      // The controller instantiates, which means DeviceCredentialGuard resolved
      // both of its dependencies out of the two global modules that hold them.
      expect(app.get(BillingController, { strict: false })).toBeInstanceOf(BillingController);

      const apple = app.get<AppleWebhooks>(APPLE_WEBHOOKS, { strict: false });
      // The live binding carries the method the new route dispatches to, and
      // answers when called — a stub would pass a `typeof` check.
      await expect(apple.verifyTransaction('a.b.c')).rejects.toThrow(
        /APPLE_ENVIRONMENT is not set/,
      );
    } finally {
      await app.close();
    }
  });
});
