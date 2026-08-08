import type { SyncEnvelope } from '@dossier/contract';

export const SYNC_STORE = Symbol('SYNC_STORE');

/**
 * The stored settings envelope for one fleet.
 *
 * **There is no field on this document a plaintext secret could occupy**, and
 * that is the whole of acceptance A7. `keys` holds `SealedSecret` values, which
 * carry ciphertext, a nonce and KDF parameters and have no plaintext property —
 * so "the server cannot render, log or return a provider key" is a property of
 * the type rather than a promise about the code.
 *
 * The server also cannot OPEN one. The sealing key is derived from a passphrase
 * that never leaves the user's device (`packages/contract/src/sync-crypto.ts`),
 * so what is stored here is opaque to this process, to its logs, to its
 * database and to anyone who takes any of them.
 */
export type SyncDoc = {
  fleetId: string;
  envelope: SyncEnvelope;
  /** Server clock at the last accepted write. Not used for merging — see below. */
  updatedAt: number;
};

export interface SyncStore {
  /** The fleet's envelope, or null when this fleet has never synced. */
  findByFleet(fleetId: string): Promise<SyncDoc | null>;

  /**
   * Write the merged envelope back.
   *
   * The merge happens in the service, against what was read in the same call,
   * because the rule lives in `@dossier/contract` and must be the same rule the
   * Mac applies. A store that merged would be a second implementation of it.
   */
  upsert(doc: SyncDoc): Promise<SyncDoc>;

  /** Forget a fleet's envelope entirely — "stop and remove from my account". */
  remove(fleetId: string): Promise<boolean>;
}
