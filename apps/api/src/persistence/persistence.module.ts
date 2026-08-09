import { Global, Logger, Module, type DynamicModule, type Provider } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { Redis } from 'ioredis';
import {
  DEVICE_STORE,
  PAIRING_CODE_STORE,
  REDEEM_ATTEMPT_STORE,
} from '../pairing/ports';
import {
  APPLE_WEBHOOKS,
  CHECKOUT,
  ENTITLEMENT_STORE,
  FLEET_LINK_STORE,
  STRIPE_WEBHOOKS,
  WEBHOOK_EVENT_LOG,
} from '../billing/ports';
import { HmacStripeWebhooks, JwsAppleWebhooks } from '../billing/billing.webhooks';
import { StripeCheckout } from '../billing/billing.adapters';
import {
  MemoryEntitlementStore,
  MemoryFleetLinkStore,
  MemoryWebhookEventLog,
} from './billing.memory.stores';
import {
  MongoEntitlementStore,
  MongoFleetLinkStore,
  RedisWebhookEventLog,
} from './billing.mongo.stores';
import {
  ENTITLEMENT_MODEL,
  FLEET_LINK_MODEL,
  entitlementSchema,
  fleetLinkSchema,
} from './billing.schemas';
import { ACCOUNT_ZONE, BUDGET_STORE, USAGE_STORE } from '../budgets/ports';
import { QUESTION_STORE, RUN_STORE } from '../runs/ports';
import { LEDGER_STORE } from '../ledger/ports';
import { SYNC_STORE } from '../sync/ports';
import { CREDIT_PAYMENTS, CREDIT_STORE } from '../credits/ports';
import { AUDIT_LOG_STORE, SUSPENSION_STORE } from '../admin/ports';
import { ConfiguredAccountZone } from '../budgets/budget.notifier';
import {
  MemoryDeviceStore,
  MemoryPairingCodeStore,
  MemoryRedeemAttemptStore,
} from './memory.stores';
import { MemoryBudgetStore, MemoryUsageStore } from './budget.memory.stores';
import { MemoryQuestionStore, MemoryRunStore } from './run.memory.stores';
import { MemoryCreditStore, UnconnectedCreditPayments } from './credit.memory.stores';
import { MongoCreditStore } from './credit.mongo.store';
import { CREDIT_MODEL, creditSchema } from './credit.schemas';
import { MemoryLedgerStore } from './ledger.memory.store';
import { MemorySyncStore } from './sync.memory.store';
import { MongoLedgerStore } from './ledger.mongo.store';
import { MongoSyncStore } from './sync.mongo.store';
import { LEDGER_MODEL, ledgerSchema } from './ledger.schemas';
import { SYNC_MODEL, syncSchema } from './sync.schemas';
import { MemoryAuditLogStore, MemorySuspensionStore } from './admin.memory.stores';
import { MongoAuditLogStore, MongoSuspensionStore } from './admin.mongo.stores';
import {
  ADMIN_AUDIT_MODEL,
  SUSPENSION_MODEL,
  adminAuditSchema,
  suspensionSchema,
} from './admin.schemas';
import { MongoBudgetStore, MongoUsageStore } from './budget.mongo.stores';
import { BUDGET_MODEL, USAGE_MODEL, budgetSchema, usageSchema } from './budget.schemas';
import {
  MongoDeviceStore,
  MongoPairingCodeStore,
  REDIS_CLIENT,
  RedisRedeemAttemptStore,
} from './mongo.stores';
import { DEVICE_MODEL, PAIRING_CODE_MODEL, deviceSchema, pairingCodeSchema } from './schemas';

const logger = new Logger('PersistenceModule');

/**
 * Entitlement moved to `BillingModule`.
 *
 * The `NoEntitlements` stub that lived here — "always: no subscription" — was
 * always a placeholder naming its own replacement, and `DOS-auth-billing` is it.
 * The token is now bound in `BillingModule`, which is where the service that
 * answers it lives; this module keeps providing the STORES that service reads,
 * so the dependency points one way and needs no `forwardRef` (CP §2).
 */

/**
 * Storage wiring.
 *
 * Mongo and Redis are used when their URLs are configured and in-memory stores
 * otherwise. That is not a convenience: the free tier of this product is a Mac
 * talking to a phone on the same LAN with no server at all, so an `apps/api`
 * that cannot boot without a database would be a strange thing for a repo whose
 * headline claim is "no account required" — and a contributor running
 * `pnpm dev` should get a working API, not a connection error.
 *
 * The in-memory stores are per-process and lose everything on restart. That is
 * fine for development and unacceptable in production, so production without a
 * `MONGODB_URI` fails loudly at boot rather than silently forgetting fleets.
 */
@Global()
@Module({})
export class PersistenceModule {
  static forRoot(): DynamicModule {
    const mongoUri = process.env.MONGODB_URI;
    const redisUrl = process.env.REDIS_URL;
    const isProduction = process.env.NODE_ENV === 'production';

    if (isProduction && (mongoUri === undefined || redisUrl === undefined)) {
      throw new Error('MONGODB_URI and REDIS_URL are required in production');
    }

    const imports: DynamicModule['imports'] = [];
    const providers: Provider[] = [
      { provide: ACCOUNT_ZONE, useClass: ConfiguredAccountZone },
      // BUDGET_NOTIFIER and RUN_NOTIFIER moved to `PushModule` when
      // `DOS-push-transport` gave them a real transport. They were here only
      // because there was nowhere else to put them; a notifier is not storage,
      // and leaving a second binding behind would give one token two providers.
      // Runs are in memory in every configuration for now: the persistent store
      // is `DOS-cloud-sync`'s, and the Mac — which is where a run actually
      // executes — keeps its own durable journal in `~/.dossier/runs/` and does
      // not depend on this one. Stated here rather than left to be discovered,
      // because a cloud run's progress does NOT survive an API restart yet.
      { provide: RUN_STORE, useClass: MemoryRunStore },
      { provide: QUESTION_STORE, useClass: MemoryQuestionStore },
      // The two verifiers and the checkout adapter are stateless and identical
      // in every configuration — they fail closed on missing secrets rather than
      // having a development variant, because a webhook verifier with a
      // development variant is a webhook verifier that can be switched off.
      //
      // `useFactory`, not `useClass`, and that is not a style choice. Both
      // verifiers take their secrets as DEFAULTED constructor parameters, and
      // Nest does not see TypeScript defaults: it reads `design:paramtypes`,
      // finds `String` and `Function`, and tries to inject providers for them.
      // With `useClass` the container threw `UndefinedDependencyException` at
      // boot — "Nest can't resolve dependencies of the HmacStripeWebhooks (?,
      // Function)" — so the API did not start at all.
      //
      // Nothing caught it. `pnpm gate` runs lint, typecheck and build, none of
      // which instantiate a module, and the unit tests construct these classes
      // directly with explicit arguments, which is the one path that works.
      // Found by DOS-a11y-verification, whose Playwright suite could not raise
      // the harness the config starts for every e2e run in this repo.
      { provide: STRIPE_WEBHOOKS, useFactory: () => new HmacStripeWebhooks() },
      { provide: APPLE_WEBHOOKS, useFactory: () => new JwsAppleWebhooks() },
      { provide: CHECKOUT, useClass: StripeCheckout },
      // No payment provider until `DOS-auth-billing` lands. This one refuses
      // and states why; it does NOT grant credits, and there is deliberately no
      // development shortcut that does (BP §26).
      { provide: CREDIT_PAYMENTS, useClass: UnconnectedCreditPayments },
    ];

    if (mongoUri !== undefined) {
      imports.push(
        MongooseModule.forRoot(mongoUri),
        MongooseModule.forFeature([
          { name: PAIRING_CODE_MODEL, schema: pairingCodeSchema },
          { name: DEVICE_MODEL, schema: deviceSchema },
          { name: BUDGET_MODEL, schema: budgetSchema },
          { name: USAGE_MODEL, schema: usageSchema },
          { name: LEDGER_MODEL, schema: ledgerSchema },
          { name: ENTITLEMENT_MODEL, schema: entitlementSchema },
          { name: FLEET_LINK_MODEL, schema: fleetLinkSchema },
          { name: SYNC_MODEL, schema: syncSchema },
          { name: CREDIT_MODEL, schema: creditSchema },
          { name: SUSPENSION_MODEL, schema: suspensionSchema },
          { name: ADMIN_AUDIT_MODEL, schema: adminAuditSchema },
        ]),
      );
      providers.push(
        { provide: PAIRING_CODE_STORE, useClass: MongoPairingCodeStore },
        { provide: DEVICE_STORE, useClass: MongoDeviceStore },
        { provide: BUDGET_STORE, useClass: MongoBudgetStore },
        { provide: USAGE_STORE, useClass: MongoUsageStore },
        { provide: LEDGER_STORE, useClass: MongoLedgerStore },
        { provide: ENTITLEMENT_STORE, useClass: MongoEntitlementStore },
        { provide: FLEET_LINK_STORE, useClass: MongoFleetLinkStore },
        { provide: SYNC_STORE, useClass: MongoSyncStore },
        { provide: CREDIT_STORE, useClass: MongoCreditStore },
        { provide: SUSPENSION_STORE, useClass: MongoSuspensionStore },
        { provide: AUDIT_LOG_STORE, useClass: MongoAuditLogStore },
      );
    } else {
      logger.warn('MONGODB_URI is unset — pairing state is in memory and will not survive a restart.');
      providers.push(
        { provide: PAIRING_CODE_STORE, useClass: MemoryPairingCodeStore },
        { provide: DEVICE_STORE, useClass: MemoryDeviceStore },
        // Budgets in memory are a development convenience and a production
        // hazard: a restart would forget every reservation and let a run that
        // was refused a second ago through. Production already fails at boot
        // without MONGODB_URI, above, which is what keeps that hypothetical.
        { provide: BUDGET_STORE, useClass: MemoryBudgetStore },
        { provide: USAGE_STORE, useClass: MemoryUsageStore },
        // A credit balance in memory is a development convenience and a
        // production hazard for the same reason budgets are: a restart would
        // forget every reservation. Production already fails at boot without
        // MONGODB_URI, above, which is what keeps that hypothetical.
        { provide: CREDIT_STORE, useClass: MemoryCreditStore },
        { provide: LEDGER_STORE, useClass: MemoryLedgerStore },
        // Entitlements in memory are the same hazard as budgets in memory: a
        // restart would forget who had paid. Production already fails at boot
        // without MONGODB_URI, above, which is what keeps that hypothetical.
        { provide: ENTITLEMENT_STORE, useClass: MemoryEntitlementStore },
        { provide: FLEET_LINK_STORE, useClass: MemoryFleetLinkStore },
        // In memory a restart forgets the fleet's synced settings. The keys
        // themselves are unaffected — they live in each Mac's Keychain, and the
        // envelope is a replica rather than the original — so the failure mode
        // is 'the other Mac has to re-enter', not 'the keys are gone'.
        { provide: SYNC_STORE, useClass: MemorySyncStore },
        // A suspension in memory is forgotten on restart, which would silently
        // lift every abuse hold. Production already fails at boot without
        // MONGODB_URI, above, which is what keeps that hypothetical — and the
        // audit log in memory is worse still, since a log that does not survive
        // the process is not one.
        { provide: SUSPENSION_STORE, useClass: MemorySuspensionStore },
        { provide: AUDIT_LOG_STORE, useClass: MemoryAuditLogStore },
      );
    }

    if (redisUrl !== undefined) {
      providers.push(
        {
          provide: REDIS_CLIENT,
          // `enableShutdownHooks()` in main.ts calls onModuleDestroy, and the
          // factory's teardown closes the connection — a Nest process that
          // leaves an ioredis socket open does not exit.
          useFactory: () => new Redis(redisUrl),
        },
        { provide: REDEEM_ATTEMPT_STORE, useClass: RedisRedeemAttemptStore },
        { provide: WEBHOOK_EVENT_LOG, useClass: RedisWebhookEventLog },
      );
    } else {
      logger.warn('REDIS_URL is unset — redemption attempt counters are in memory and are per-process.');
      providers.push(
        { provide: REDEEM_ATTEMPT_STORE, useClass: MemoryRedeemAttemptStore },
        // Per-process, so two instances would each apply the same webhook once.
        // Same production guard as above.
        { provide: WEBHOOK_EVENT_LOG, useClass: MemoryWebhookEventLog },
      );
    }

    return {
      module: PersistenceModule,
      imports,
      providers,
      exports: [
        PAIRING_CODE_STORE,
        DEVICE_STORE,
        REDEEM_ATTEMPT_STORE,
        ENTITLEMENT_STORE,
        FLEET_LINK_STORE,
        WEBHOOK_EVENT_LOG,
        STRIPE_WEBHOOKS,
        APPLE_WEBHOOKS,
        CHECKOUT,
        BUDGET_STORE,
        USAGE_STORE,
        ACCOUNT_ZONE,
        RUN_STORE,
        QUESTION_STORE,
        LEDGER_STORE,
        SYNC_STORE,
        CREDIT_STORE,
        CREDIT_PAYMENTS,
        SUSPENSION_STORE,
        AUDIT_LOG_STORE,
      ],
    };
  }
}
