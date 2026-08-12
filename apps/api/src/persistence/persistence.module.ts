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
  FLEET_TENANCY_STORE,
  PORTAL_SESSIONS,
  STRIPE_WEBHOOKS,
  WEBHOOK_EVENT_LOG,
} from '../billing/ports';
import { HmacStripeWebhooks, JwsAppleWebhooks } from '../billing/billing.webhooks';
import { StripeBillingPortal, StripeCheckout } from '../billing/billing.adapters';
import {
  MemoryEntitlementStore,
  MemoryFleetLinkStore,
  MemoryFleetTenancyStore,
  MemoryWebhookEventLog,
} from './billing.memory.stores';
import {
  MongoEntitlementStore,
  MongoFleetLinkStore,
  MongoFleetTenancyStore,
  RedisWebhookEventLog,
} from './billing.mongo.stores';
import {
  ENTITLEMENT_MODEL,
  FLEET_LINK_MODEL,
  FLEET_TENANCY_MODEL,
  entitlementSchema,
  fleetLinkSchema,
  fleetTenancySchema,
} from './billing.schemas';
import { ACCOUNT_ZONE, BUDGET_STORE, USAGE_STORE } from '../budgets/ports';
import { QUESTION_STORE, RUN_NOTICE_STORE, RUN_STORE } from '../runs/ports';
import { LEDGER_STORE } from '../ledger/ports';
import { SYNC_STORE } from '../sync/ports';
import { VAULT_STORE } from '../vault/ports';
import { VAULT_RELEASE_LOG } from '../vault/vault-release-log.ports';
import { VAULT_KEYRING, EnvVaultKeyring } from '../vault/vault.keyring';
import { CREDIT_PAYMENTS, CREDIT_STORE } from '../credits/ports';
import { AUDIT_LOG_STORE, SUSPENSION_STORE } from '../admin/ports';
import { ConfiguredAccountZone } from '../budgets/budget.notifier';
import {
  MemoryDeviceStore,
  MemoryPairingCodeStore,
  MemoryRedeemAttemptStore,
} from './memory.stores';
import { MemoryBudgetStore, MemoryUsageStore } from './budget.memory.stores';
import {
  MemoryQuestionStore,
  MemoryRunNoticeStore,
  MemoryRunStore,
} from './run.memory.stores';
import { MongoQuestionStore, MongoRunNoticeStore, MongoRunStore } from './run.mongo.stores';
import {
  QUESTION_MODEL,
  RUN_MODEL,
  RUN_NOTICE_MODEL,
  questionSchema,
  runNoticeSchema,
  runSchema,
} from './run.schemas';
import { MemoryCreditStore, UnconnectedCreditPayments } from './credit.memory.stores';
import { MongoCreditStore } from './credit.mongo.store';
import { CREDIT_MODEL, creditSchema } from './credit.schemas';
import { MemoryLedgerStore } from './ledger.memory.store';
import { MemorySyncStore } from './sync.memory.store';
import { MemoryVaultStore } from './vault.memory.store';
import { MemoryVaultReleaseLogStore } from './vault-release-log.memory.store';
import { MongoLedgerStore } from './ledger.mongo.store';
import { MongoSyncStore } from './sync.mongo.store';
import { MongoVaultStore } from './vault.mongo.store';
import { MongoVaultReleaseLogStore } from './vault-release-log.mongo.store';
import { LEDGER_MODEL, ledgerSchema } from './ledger.schemas';
import { SYNC_MODEL, syncSchema } from './sync.schemas';
import { VAULT_MODEL, vaultSchema } from './vault.schemas';
import {
  VAULT_RELEASE_LOG_MODEL,
  vaultReleaseLogSchema,
} from './vault-release-log.schemas';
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
      //
      // Runs themselves are NOT in memory — `DOS-run-persistence` made the run
      // row durable in the same round, below. It had to: `usage.openRuns[]`, the
      // ledger entry and the credit reservation are all keyed by a run id and
      // were already durable while the run was not, so a restart between minting
      // the id and spending against it stranded a reservation `settle` could
      // never release.
      //
      // The two were composed by `DOS-notice-durability`. `MongoRunNotifier` —
      // which recorded a notice durably and could not send — is gone;
      // `RUN_NOTIFIER` resolves to `DurableRunNotifier` in `PushModule`, which
      // records, sends, then marks, and this module provides the outbox it
      // writes to under `RUN_NOTICE_STORE` below. Storage is here, the notifier
      // is there, and the token still has exactly one provider.
      //
      // `RUN_NOTICE_MODEL` was never registered in `forFeature` while the
      // outbox had no reachable writer, so `MongoRunNotifier` was not merely
      // unbound — it was unconstructable, and binding it as it stood would have
      // thrown at boot. It is registered below.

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
      { provide: PORTAL_SESSIONS, useClass: StripeBillingPortal },
      // No payment provider until `DOS-auth-billing` lands. This one refuses
      // and states why; it does NOT grant credits, and there is deliberately no
      // development shortcut that does (BP §26).
      { provide: CREDIT_PAYMENTS, useClass: UnconnectedCreditPayments },
      // The keyring is identical in every configuration and fails closed on a
      // missing key rather than having a development variant, for the reason
      // the two webhook verifiers above do: a security control with a
      // development variant is a security control that can be switched off.
      //
      // `useFactory`, and for exactly the reason they are. The first version of
      // this line was `useClass` under a comment asserting it was safe here
      // because Nest does not try to resolve an `Object` paramtype. It does:
      // `EnvVaultKeyring`'s defaulted `string | null` parameter emits `Object`,
      // Nest looked for a provider for it, and the container threw
      // `UnknownDependenciesException` — the API would not have started.
      //
      // Nothing in `pnpm gate` would have caught it, which is the same sentence
      // this comment block already contained about the verifiers above. It was
      // caught by `app.module.spec.ts`, written in the same change because that
      // change adds providers to this container.
      { provide: VAULT_KEYRING, useFactory: () => new EnvVaultKeyring() },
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
          { name: FLEET_TENANCY_MODEL, schema: fleetTenancySchema },
          { name: SYNC_MODEL, schema: syncSchema },
          { name: VAULT_MODEL, schema: vaultSchema },
          { name: VAULT_RELEASE_LOG_MODEL, schema: vaultReleaseLogSchema },
          { name: CREDIT_MODEL, schema: creditSchema },
          { name: SUSPENSION_MODEL, schema: suspensionSchema },
          { name: ADMIN_AUDIT_MODEL, schema: adminAuditSchema },
          { name: RUN_MODEL, schema: runSchema },
          { name: QUESTION_MODEL, schema: questionSchema },
          { name: RUN_NOTICE_MODEL, schema: runNoticeSchema },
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
        { provide: FLEET_TENANCY_STORE, useClass: MongoFleetTenancyStore },
        { provide: SYNC_STORE, useClass: MongoSyncStore },
        { provide: VAULT_STORE, useClass: MongoVaultStore },
        { provide: VAULT_RELEASE_LOG, useClass: MongoVaultReleaseLogStore },
        { provide: CREDIT_STORE, useClass: MongoCreditStore },
        { provide: SUSPENSION_STORE, useClass: MongoSuspensionStore },
        { provide: AUDIT_LOG_STORE, useClass: MongoAuditLogStore },
        // The run row is the join key for three durable collections that hold
        // money: `usage.openRuns[]`, the `ledger` entry and the credit
        // reservation are all keyed by a run id, and all three were already
        // Mongo-backed while the run itself was not. A restart between
        // `POST /v1/runs` (which mints the id) and `POST /v1/budgets/commit`
        // (which spends against it) therefore left a reservation keyed to a run
        // that existed nowhere — `settle` finds no open commitment, logs, and
        // does nothing, so the reservation shrinks that period's budget for a
        // run that never happened. The asymmetry was the defect, not the
        // forgetting (DOS-run-persistence).
        { provide: RUN_STORE, useClass: MongoRunStore },
        { provide: QUESTION_STORE, useClass: MongoQuestionStore },
        // The outbox. A notice is an event rather than a projection — "a
        // question was asked at 14:02" is not recoverable from a run whose
        // question has since been answered — so a notice owed when the process
        // died is only findable if it was written down first
        // (DOS-notice-durability).
        { provide: RUN_NOTICE_STORE, useClass: MongoRunNoticeStore },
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
        // Forgetting the tenancy history on restart loses evidence rather than
        // state: nothing branches on it, and the link rows it describes are
        // already gone. Production fails at boot without MONGODB_URI anyway.
        { provide: FLEET_TENANCY_STORE, useClass: MemoryFleetTenancyStore },
        // In memory a restart forgets the fleet's synced settings. The keys
        // themselves are unaffected — they live in each Mac's Keychain, and the
        // envelope is a replica rather than the original — so the failure mode
        // is 'the other Mac has to re-enter', not 'the keys are gone'.
        { provide: SYNC_STORE, useClass: MemorySyncStore },
        // A vault in memory forgets every held key on restart. That is a
        // strange kind of safe — nothing leaks — and useless: a cloud run would
        // find no key and be refused. Production already fails at boot without
        // MONGODB_URI, above, which is what keeps that hypothetical.
        { provide: VAULT_STORE, useClass: MemoryVaultStore },
        // The release log in memory is worse than the vault in memory: a log
        // that does not survive the process is not one, which is the same
        // sentence the audit log carries below.
        { provide: VAULT_RELEASE_LOG, useClass: MemoryVaultReleaseLogStore },
        // A suspension in memory is forgotten on restart, which would silently
        // lift every abuse hold. Production already fails at boot without
        // MONGODB_URI, above, which is what keeps that hypothetical — and the
        // audit log in memory is worse still, since a log that does not survive
        // the process is not one.
        { provide: SUSPENSION_STORE, useClass: MemorySuspensionStore },
        { provide: AUDIT_LOG_STORE, useClass: MemoryAuditLogStore },
        // In memory a restart loses every in-flight run — the same
        // "reported complete, work gone" failure the recovery engine exists to
        // prevent, moved one layer out. Production already fails at boot
        // without MONGODB_URI, above, which is what keeps that hypothetical.
        //
        // On the free tier it is not even a degradation: a Mac talking to a
        // phone on the same LAN has no server at all, and the Mac — which is
        // where a run actually executes — keeps its own durable journal in
        // `~/.dossier/runs/` and does not depend on this one.
        { provide: RUN_STORE, useClass: MemoryRunStore },
        { provide: QUESTION_STORE, useClass: MemoryQuestionStore },
        // In memory the outbox dies with the process, like everything else
        // here — but the retry does not: a notice whose first send failed is
        // still re-attempted for as long as this process lives, which on the
        // free tier is the whole of what there is. Production already fails at
        // boot without MONGODB_URI, above.
        { provide: RUN_NOTICE_STORE, useClass: MemoryRunNoticeStore },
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
        FLEET_TENANCY_STORE,
        WEBHOOK_EVENT_LOG,
        STRIPE_WEBHOOKS,
        APPLE_WEBHOOKS,
        CHECKOUT,
        PORTAL_SESSIONS,
        BUDGET_STORE,
        USAGE_STORE,
        ACCOUNT_ZONE,
        RUN_STORE,
        QUESTION_STORE,
        RUN_NOTICE_STORE,
        LEDGER_STORE,
        SYNC_STORE,
        VAULT_STORE,
        VAULT_RELEASE_LOG,
        VAULT_KEYRING,
        CREDIT_STORE,
        CREDIT_PAYMENTS,
        SUSPENSION_STORE,
        AUDIT_LOG_STORE,
      ],
    };
  }
}
