import { MemoryRunNoticeStore } from './run.memory.stores';
import { describeRunNoticeStoreContract } from './run-notice.store.contract';

/**
 * The memory leg of the outbox contract.
 *
 * Hermetic — no database, no Docker, no clock (BP §15). It always runs, which is
 * what gives the contract teeth on a machine with no `mongod`: the Mongo leg may
 * skip, but the cases themselves are never unexercised.
 *
 * This adapter is not only a test convenience. Without `MONGODB_URI` it is what
 * `pnpm dev` and the free tier run, and a notice whose first send failed is
 * retried there too — so "the claim leases" has to hold on both legs or the
 * configuration with no server to inspect is the one that delivers twice.
 */
describeRunNoticeStoreContract('memory', {
  fresh: () => Promise.resolve(new MemoryRunNoticeStore()),
});
