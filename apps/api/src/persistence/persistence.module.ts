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
  MemoryDeviceStore,
  MemoryPairingCodeStore,
  MemoryRedeemAttemptStore,
} from './memory.stores';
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
    const providers: Provider[] = [{ provide: ENTITLEMENTS, useClass: NoEntitlements }];

    if (mongoUri !== undefined) {
      imports.push(
        MongooseModule.forRoot(mongoUri),
        MongooseModule.forFeature([
          { name: PAIRING_CODE_MODEL, schema: pairingCodeSchema },
          { name: DEVICE_MODEL, schema: deviceSchema },
        ]),
      );
      providers.push(
        { provide: PAIRING_CODE_STORE, useClass: MongoPairingCodeStore },
        { provide: DEVICE_STORE, useClass: MongoDeviceStore },
      );
    } else {
      logger.warn('MONGODB_URI is unset — pairing state is in memory and will not survive a restart.');
      providers.push(
        { provide: PAIRING_CODE_STORE, useClass: MemoryPairingCodeStore },
        { provide: DEVICE_STORE, useClass: MemoryDeviceStore },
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
      exports: [PAIRING_CODE_STORE, DEVICE_STORE, REDEEM_ATTEMPT_STORE, ENTITLEMENTS],
    };
  }
}
