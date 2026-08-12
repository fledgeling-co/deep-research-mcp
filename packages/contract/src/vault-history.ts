/**
 * The vault release log: one row every time something read — or tried to read —
 * a held provider key.
 *
 * ## Why this exists when `VaultEntry` already carries release fields
 *
 * `DOS-key-vault` stamps `lastReleasedAt`, `lastReleasedRunId` and
 * `releaseCount` on the vault document, which answers *"was this key used, and
 * when"*. Those three fields are **last-write-wins**: the second release
 * overwrites the first, so the history is one row deep for ever.
 *
 * That is enough for the disclosure — the owner can check that we read the key
 * when we said we would — and it is not enough for the question a compromise
 * raises, which is *what read this key, when did it start, and is it still
 * happening*. A counter cannot answer any of the three. This module is the
 * vocabulary for the store that can.
 *
 * ## Two things it deliberately does not carry
 *
 * **No key material**, obviously, and by the same argument `spec-DOS-admin` §7
 * makes about the masked last-four: not even a fragment.
 *
 * **No tenant identifier.** The stored row records `fleetId` and `runId` —
 * that is the evidence — and neither reaches the admin wire. The admin names
 * the key in the *request*; the response identifies nothing, so the artifact
 * cannot name a customer to whoever reads it downstream. Same rule
 * `DOS-delivery-observability` A12 asserts, and asserted the same way: by
 * grepping the serialised response rather than by trusting the field list.
 *
 * @see docs/specs/spec-DOS-vault-history.md
 * @see docs/decisions/DR-0004-vault-release-log-retention.md
 */

import { z } from 'zod';
import { providerSchema } from './budget';

/**
 * What a call to `VaultService.release` did.
 *
 * `released` plus **the same three strings `release` already returns as its
 * refusal reason**. One array rather than a second closed set, because two
 * lists of the same three states are two lists that drift.
 *
 * The refusals are the half worth having. A burst of `absent` against a
 * provider nobody deposited, or `unopenable` against a key-encryption key that
 * has not rotated, is something probing the vault — and a log of successes only
 * is blind to exactly the traffic worth seeing.
 */
export const VAULT_RELEASE_OUTCOMES = ['released', 'absent', 'revoked', 'unopenable'] as const;
export const vaultReleaseOutcomeSchema = z.enum(VAULT_RELEASE_OUTCOMES);
export type VaultReleaseOutcome = z.infer<typeof vaultReleaseOutcomeSchema>;

/** Whether an outcome handed over key material. */
export function releasedKeyMaterial(outcome: VaultReleaseOutcome): boolean {
  return outcome === 'released';
}

/**
 * The identity that asked for the key.
 *
 * A bounded free-form string rather than an enum, and that is a decision rather
 * than laziness: this repo has no cloud executor yet, so an enum here would be
 * a closed set whose members were invented before any of them existed — which
 * is the `held-in-cloud`-with-no-producer shape `DOS-key-vault` was written to
 * fix, rebuilt one layer down.
 */
export const MAX_VAULT_EXECUTOR = 120;

/** Bounded, per CP §6.14's rule against an unbounded read on a growing store. */
export const MAX_VAULT_HISTORY_RETURNED = 50;

/**
 * One release, as an admin may see it.
 *
 * **There is no `fleetId` and no `runId`**, and `.strict()` is what stops a
 * future spread from putting one here by accident.
 *
 * `id` is the log's own — it correlates rows and identifies nothing outside the
 * log, which makes it quotable in an escalation without naming a customer. It
 * is the deliberate substitute for the `runId` this row does not carry.
 */
export const vaultReleaseEventSchema = z
  .object({
    id: z.string().min(1).max(64),
    /** Epoch ms. Ordering key, with `id` as the tie-break. */
    at: z.number().int(),
    provider: providerSchema,
    executor: z.string().min(1).max(MAX_VAULT_EXECUTOR),
    outcome: vaultReleaseOutcomeSchema,
  })
  .strict();
export type VaultReleaseEvent = z.infer<typeof vaultReleaseEventSchema>;

/**
 * One key's history.
 *
 * `firstAt` leads because it is the answer to the half of the question a
 * counter could never reach: *when did it start*. `released` and `refused` are
 * separate totals rather than one count, because a key read fifty times and a
 * key refused fifty times are opposite facts and a single number renders them
 * identically.
 *
 * ## Everything here describes the returned window, and `truncated` says so
 *
 * The read is bounded (CP §6.14), so `firstAt` is the oldest row *shown* and
 * not necessarily the first that ever happened. On a security log that
 * distinction is the difference between "this started on Tuesday" and "this had
 * already been going on when the window opens", which are opposite conclusions
 * in an incident.
 *
 * So `truncated` is a required field rather than an optional nicety: when it is
 * true the surface must say the history is longer than what it is showing, and
 * `firstAt` stops being an answer to *when did it start*. `DOS-admin` §8's rule
 * that a bounded sample must not become bounded arithmetic, applied by making
 * the bound visible rather than by unbounding the read.
 */
export const vaultReleaseHistorySchema = z
  .object({
    provider: providerSchema,
    /** Newest first. At most `MAX_VAULT_HISTORY_RETURNED`. */
    events: z.array(vaultReleaseEventSchema),
    /** Null when this key has never been read. The oldest row SHOWN. */
    firstAt: z.number().int().nullable(),
    lastAt: z.number().int().nullable(),
    /** Counts over the returned window, not over all time. */
    released: z.number().int().min(0),
    refused: z.number().int().min(0),
    /** True when older rows exist than the ones returned. */
    truncated: z.boolean(),
    /** The clock the rows were read against, for the provenance line. */
    readAt: z.number().int(),
  })
  .strict();
export type VaultReleaseHistory = z.infer<typeof vaultReleaseHistorySchema>;

/**
 * What a refusal means, in a sentence, for the console.
 *
 * Here rather than in the page for the reason every other label in this package
 * is: the words a security surface uses are part of the contract, and a second
 * copy in a template is how two surfaces come to describe the same row
 * differently.
 */
export function vaultOutcomeDetail(outcome: VaultReleaseOutcome): string {
  switch (outcome) {
    case 'released':
      return 'the key was handed over.';
    case 'absent':
      return 'no key was held for this provider. Something asked for one anyway.';
    case 'revoked':
      return 'the key had been revoked and the ciphertext destroyed.';
    case 'unopenable':
      return 'the key is held but would not open — a rotated or lost key-encryption key.';
  }
}
