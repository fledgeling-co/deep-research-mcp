/**
 * `@dossier/contract` — the pairing and fleet contract.
 *
 * CP §6.10 prefers a shared package over twin parity tests when two apps share a
 * wire shape: the compiler then enforces parity instead of a review catching
 * drift. `apps/api` produces these shapes and `apps/web` consumes them.
 * `packages/dossier-kit` mirrors the same rules in Swift, pinned by tests on
 * both sides against the strings the design mocks specify.
 */

export * from './pairing-code';
export * from './policy';
export * from './device';
export * from './dispatch';
export * from './api';
export * from './label';
export * from './run-execution';
export * from './budget';
export * from './lifecycle';
export * from './ledger';
export * from './entitlement';
export * from './sync';
export * from './vault';
export * from './vault-history';

// `./sync-crypto` is deliberately NOT re-exported here. It imports `node:crypto`,
// and this barrel is imported by `apps/web` client components — a browser bundle
// that reaches for `node:crypto` either fails the build or gets a polyfill doing
// something that is not AES-GCM. It ships as the `@dossier/contract/crypto`
// subpath instead, which only server code can import.
export * from './credits';
export * from './export';
export * from './report-body';
export * from './admin';
export * from './push';
