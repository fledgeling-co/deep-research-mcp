import { Module } from '@nestjs/common';
import { ENTITLEMENTS } from '../pairing/ports';
import { BillingController } from './billing.controller';
import { BillingService } from './billing.service';
import { StoredEntitlements } from './billing.adapters';

/**
 * The stores, the two verifiers and the checkout adapter are provided globally
 * by `PersistenceModule`, the same way the pairing and ledger ports are, so this
 * module declares only what it owns.
 *
 * The `ENTITLEMENTS` token is bound HERE rather than in `PersistenceModule`,
 * where its stub used to live. Binding it there would have made persistence
 * depend on billing while billing depends on persistence's stores — a cycle,
 * and the `forwardRef` CP §2 says to avoid by moving the provider instead.
 * `DevicesModule` imports this module for the token; the dependency now points
 * one way, devices → billing → persistence.
 *
 * `useExisting` rather than `useClass` on that binding: `useClass` would
 * instantiate `StoredEntitlements` a second time alongside the class provider,
 * which is the two-singletons-one-class trap CP §2 names.
 */
@Module({
  controllers: [BillingController],
  providers: [
    BillingService,
    StoredEntitlements,
    { provide: ENTITLEMENTS, useExisting: StoredEntitlements },
  ],
  exports: [BillingService, ENTITLEMENTS],
})
export class BillingModule {}
