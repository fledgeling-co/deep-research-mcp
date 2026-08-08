import { Global, Logger, Module, type DynamicModule, type Provider } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { Redis } from 'ioredis';
import {
  DEVICE_STORE,
  ENTITLEMENTS,
  PAIRING_CODE_STORE,
  REDEEM_ATTEMPT_STORE,
  type CloudEntitlement,
  type Entitlements,
} from '../pairing/ports';
import {
  ACCOUNT_ZONE,
  BUDGET_NOTIFIER,
  BUDGET_STORE,
  USAGE_STORE,
} from '../budgets/ports';
import { QUESTION_STORE, RUN_NOTIFIER, RUN_STORE } from '../runs/ports';
import { LEDGER_STORE } from '../ledger/ports';
import { ConfiguredAccountZone, HttpBudgetNotifier } from '../budgets/budget.notifier';
import {
  MemoryDeviceStore,
  MemoryPairingCodeStore,
  MemoryRedeemAttemptStore,
} from './memory.stores';
import { MemoryBudgetStore, MemoryUsageStore } from './budget.memory.stores';
import { MemoryQuestionStore, MemoryRunStore, RecordingRunNotifier } from './run.memory.stores';
import { MemoryLedgerStore } from './ledger.memory.store';
import { MongoLedgerStore } from './ledger.mongo.store';
import { LEDGER_MODEL, ledgerSchema } from './ledger.schemas';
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
 * Entitlement is read-only here and `DOS-auth-billing` owns writing it. Until
 * that lands the honest answer is "no subscription", stated rather than blank —
 * the mock's own no-subscription chip and the dispatch guard's cloud row both
 * render the reason, and a null reason would render as an empty row.
 */
class NoEntitlements implements Entitlements {
  forFleet(): Promise<CloudEntitlement> {
    return Promise.resolve({
      available: false,
      unavailableReason: 'Cloud runs need a subscription. Your own Macs stay free.',
    });
  }
}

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
      { provide: ENTITLEMENTS, useClass: NoEntitlements },
      { provide: ACCOUNT_ZONE, useClass: ConfiguredAccountZone },
      { provide: BUDGET_NOTIFIER, useClass: HttpBudgetNotifier },
      // Runs are in memory in every configuration for now: the persistent store
      // is `DOS-cloud-sync`'s, and the Mac — which is where a run actually
      // executes — keeps its own durable journal in `~/.dossier/runs/` and does
      // not depend on this one. Stated here rather than left to be discovered,
      // because a cloud run's progress does NOT survive an API restart yet.
      { provide: RUN_STORE, useClass: MemoryRunStore },
      { provide: QUESTION_STORE, useClass: MemoryQuestionStore },
      { provide: RUN_NOTIFIER, useClass: RecordingRunNotifier },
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
        ]),
      );
      providers.push(
        { provide: PAIRING_CODE_STORE, useClass: MongoPairingCodeStore },
        { provide: DEVICE_STORE, useClass: MongoDeviceStore },
        { provide: BUDGET_STORE, useClass: MongoBudgetStore },
        { provide: USAGE_STORE, useClass: MongoUsageStore },
        { provide: LEDGER_STORE, useClass: MongoLedgerStore },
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
        { provide: LEDGER_STORE, useClass: MemoryLedgerStore },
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
      );
    } else {
      logger.warn('REDIS_URL is unset — redemption attempt counters are in memory and are per-process.');
      providers.push({ provide: REDEEM_ATTEMPT_STORE, useClass: MemoryRedeemAttemptStore });
    }

    return {
      module: PersistenceModule,
      imports,
      providers,
      exports: [
        PAIRING_CODE_STORE,
        DEVICE_STORE,
        REDEEM_ATTEMPT_STORE,
        ENTITLEMENTS,
        BUDGET_STORE,
        USAGE_STORE,
        BUDGET_NOTIFIER,
        ACCOUNT_ZONE,
        RUN_STORE,
        QUESTION_STORE,
        RUN_NOTIFIER,
        LEDGER_STORE,
      ],
    };
  }
}
