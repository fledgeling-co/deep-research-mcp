/**
 * Cloud sync: the opt-in, what it moves, and how two devices reconcile.
 *
 * The toggle is off until a person turns it on, and the sheet that precedes it
 * has to state what will be uploaded *before* anything is. A hand-written
 * paragraph satisfies that on the day it is written and stops being true the
 * first time someone adds a field to the payload — so the payload is enumerated
 * here as `SYNC_SCOPE`, and both the uploader and the disclosure sheet are
 * driven from that one array. A field that is uploaded and not disclosed does
 * not compile.
 *
 * Two things this module deliberately does NOT own:
 *
 *   - **Budgets.** They already have a fleet-scoped home in `apps/api/src/budgets`
 *     with period arithmetic, notice latching and a store. Copying budget values
 *     into a settings envelope would be a second budget table, which is the
 *     failure this fleet has already paid for with a duplicate device model and
 *     a duplicate `RunTier`. Budgets ride their own endpoints; the toggle gates
 *     whether this machine talks to the account at all.
 *
 *   - **The account.** `DOS-auth-billing` owns identity. An account is an opaque
 *     id here and no vocabulary for one is invented.
 *
 * @see docs/specs/spec-DOS-cloud-sync.md
 */

import { z } from 'zod';
import { PROVIDER_IDS, type ProviderId } from './budget';

// ── what is uploaded, and the sentence that discloses it ─────────────────────

export const SYNC_FIELD_IDS = [
  'providerKeys',
  'budgets',
  'runnerDefaults',
  'endpointUrl',
  'appearance',
  'deviceName',
] as const;
export type SyncFieldId = (typeof SYNC_FIELD_IDS)[number];

export type SyncScopeEntry = {
  id: SyncFieldId;
  /** The sheet's row title. */
  label: string;
  /** The sentence under it. Plain, and about consequence rather than mechanism. */
  detail: string;
  /**
   * True where the value is sealed on the device before it is sent, so the
   * server holds a box it cannot open. Exactly one entry is sealed today; the
   * flag exists because the sheet must not imply the others are.
   */
  sealed: boolean;
};

/**
 * The upload set. **The uploader iterates this and the sheet renders it.**
 *
 * DESIGN.md §9: "Costs, ETAs and uncertainty are stated plainly and early." The
 * same discipline applies to what leaves the machine.
 */
export const SYNC_SCOPE: readonly SyncScopeEntry[] = [
  {
    id: 'providerKeys',
    label: 'Your provider keys',
    detail:
      'Sealed on this Mac with your sync passphrase before they leave it. We store the sealed box and cannot open it.',
    sealed: true,
  },
  {
    id: 'budgets',
    label: 'Per-key budgets',
    detail:
      "Each key's limit, period and warning threshold, so a phone shows the ceiling this Mac enforces.",
    sealed: false,
  },
  {
    id: 'runnerDefaults',
    label: 'Runner defaults',
    detail: 'Which engine and effort a new run starts with.',
    sealed: false,
  },
  {
    id: 'endpointUrl',
    label: 'Dossier endpoint',
    detail: 'The URL this Mac points at.',
    sealed: false,
  },
  {
    id: 'appearance',
    label: 'Appearance',
    detail: 'Whether this Mac follows the system theme, or is pinned light or dark.',
    sealed: false,
  },
  {
    id: 'deviceName',
    label: "This Mac's name",
    detail: 'So your other devices can name it in the fleet.',
    sealed: false,
  },
];

/**
 * What is NOT uploaded, stated as plainly as what is.
 *
 * A disclosure that lists only inclusions leaves the reader to infer the
 * boundary, and the two things people actually worry about — "does my research
 * go to you" and "do you get my passphrase" — are both exclusions.
 */
export const SYNC_EXCLUSIONS: readonly string[] = [
  'Report text and run output. Those already go to storage under this device’s id, whether sync is on or off.',
  'The passphrase itself. It is stretched on this Mac and the derived key never leaves it.',
];

/** The sentence the sheet shows before a key is ever sealed. */
export const SYNC_PASSPHRASE_WARNING =
  'This is not your account password and it cannot be reset. If you forget it, the sealed keys cannot be opened by anyone — including us — and you enter your keys again.';

/**
 * The conflict rule, in the words the UI renders (brief: "converge on one value
 * with a **stated** rule").
 */
export const SYNC_CONFLICT_RULE =
  'If two devices change the same setting, the most recent edit wins, field by field. Same moment, same field: the device whose id sorts first wins.';

/**
 * Budgets do not ride the envelope, so they reconcile by a different rule and
 * saying so is the point. Server-authoritative, because the server is what
 * refuses a run.
 */
export const BUDGET_CONFLICT_RULE =
  'A budget is stored once in your account. The last change your devices send is the one that is enforced.';

// ── sealed secrets ───────────────────────────────────────────────────────────

/** Bumped only for a change that older clients cannot open. */
export const SEALED_SECRET_VERSION = 1;

/**
 * PBKDF2-HMAC-SHA256. The intersection of `node:crypto` and CommonCrypto with
 * no new dependency, in a package four surfaces sit downstream of.
 *
 * Recorded as the weaker choice rather than defended as the best one: argon2id
 * is stronger against GPU attack and is not here because it is a native build.
 * 600,000 is the OWASP floor for this construction.
 */
export const SEALED_KDF = 'pbkdf2-sha256' as const;
export const SEALED_KDF_ITERATIONS = 600_000;
export const SEALED_SALT_BYTES = 32;
export const SEALED_NONCE_BYTES = 12;

/**
 * A provider key, sealed.
 *
 * **There is no plaintext field and there is no branch that could carry one.**
 * `apps/macos`'s design rules are types that cannot express a violation
 * (`MeterStyle` has no red case); this is the same move applied to the most
 * sensitive payload in the product. A future refactor that wants to "just send
 * the key for now" has to add a field to this schema, in this file, under this
 * comment.
 *
 * `iterations` and `salt` travel with the box and are bound into the AEAD's
 * additional data — see `sync-crypto.ts`. Without that binding a hostile server
 * could hand back an envelope claiming one iteration and watch the client
 * derive a key anybody could brute-force.
 */
export const sealedSecretSchema = z
  .object({
    v: z.literal(SEALED_SECRET_VERSION),
    kdf: z.literal(SEALED_KDF),
    iterations: z.number().int().min(1).max(10_000_000),
    /** base64url, 32 bytes. Public by design — it is what lets a second Mac derive the same key. */
    salt: z.string().min(1).max(128),
    /** base64url, 12 bytes, fresh per write. */
    nonce: z.string().min(1).max(64),
    /** base64url ciphertext with the GCM tag appended. Bounded (CP §1). */
    box: z.string().min(1).max(4096),
  })
  .strict();
export type SealedSecret = z.infer<typeof sealedSecretSchema>;

// ── the envelope ─────────────────────────────────────────────────────────────

/**
 * One synced value, with what the merge needs to decide about it.
 *
 * `deviceId` is not provenance decoration. It is the tiebreak, and without it
 * two edits carrying the same `updatedAt` converge on whichever arrived first —
 * which differs per replica and per retry, so the same two edits produce
 * different answers on two Macs.
 */
export const versionedValueSchema = z
  .object({
    value: z.string().max(2048),
    updatedAt: z.number().int().min(0),
    deviceId: z.string().min(1).max(64),
  })
  .strict();
export type VersionedValue = z.infer<typeof versionedValueSchema>;

export const sealedEntrySchema = z
  .object({
    secret: sealedSecretSchema,
    updatedAt: z.number().int().min(0),
    deviceId: z.string().min(1).max(64),
  })
  .strict();
export type SealedEntry = z.infer<typeof sealedEntrySchema>;

/** Plain settings only — the sealed ones live in `keys`. */
export const PLAIN_SYNC_FIELD_IDS = SYNC_FIELD_IDS.filter(
  (id) => id !== 'providerKeys' && id !== 'budgets',
) as readonly SyncFieldId[];

export const syncEnvelopeSchema = z
  .object({
    v: z.literal(1),
    // `partialRecord`, not `record`. Zod 4's `z.record(z.enum(...), v)` is
    // EXHAUSTIVE — it requires every enum member to be present — so a fresh
    // envelope carrying one edited setting would be rejected as malformed. The
    // partial form still refuses a key outside the enum, which is the property
    // that matters: an unknown field id cannot be smuggled in.
    fields: z.partialRecord(z.enum(SYNC_FIELD_IDS), versionedValueSchema),
    keys: z.partialRecord(z.enum(PROVIDER_IDS), sealedEntrySchema),
  })
  .strict();
export type SyncEnvelope = z.infer<typeof syncEnvelopeSchema>;

export function emptyEnvelope(): SyncEnvelope {
  return { v: 1, fields: {}, keys: {} };
}

// ── the merge ────────────────────────────────────────────────────────────────

/**
 * Later `updatedAt` wins; on a tie the smaller `deviceId` wins.
 *
 * Exported because both the field merge and the key merge need exactly this
 * decision and two copies of it is two chances to write `<` for `<=`.
 */
function winner<T extends { updatedAt: number; deviceId: string }>(a: T, b: T): T {
  if (a.updatedAt !== b.updatedAt) return a.updatedAt > b.updatedAt ? a : b;
  if (a.deviceId === b.deviceId) return a;
  return a.deviceId < b.deviceId ? a : b;
}

/**
 * Reconcile two envelopes, **field by field**.
 *
 * Document-level last-write-wins is the obvious implementation and it is wrong
 * here: two Macs editing different settings a minute apart would have the later
 * write discard the earlier one's unrelated change, silently. Per field, the
 * only thing a later write can overwrite is the same field.
 *
 * The function is pure and total, which is what makes the rule testable:
 * commutative (`merge(a,b)` equals `merge(b,a)`), idempotent (`merge(a,a)`
 * equals `a`), and associative over any interleaving — so two Macs that
 * exchange updates in any order reach the same state, which is the whole of
 * acceptance A4.
 */
export function mergeSyncState(a: SyncEnvelope, b: SyncEnvelope): SyncEnvelope {
  const fields: SyncEnvelope['fields'] = { ...a.fields };
  for (const [id, incoming] of Object.entries(b.fields) as [SyncFieldId, VersionedValue][]) {
    const existing = fields[id];
    fields[id] = existing === undefined ? incoming : winner(existing, incoming);
  }

  const keys: SyncEnvelope['keys'] = { ...a.keys };
  for (const [id, incoming] of Object.entries(b.keys) as [ProviderId, SealedEntry][]) {
    const existing = keys[id];
    keys[id] = existing === undefined ? incoming : winner(existing, incoming);
  }

  return { v: 1, fields, keys };
}

// ── the toggle's own state ───────────────────────────────────────────────────

/**
 * Off is not merely the initial value; it is a state with its own meaning, and
 * `stalled` is not `off`.
 *
 * A machine that cannot reach the account has not stopped syncing — its
 * settings are intact and it will resume — and collapsing the two would tell a
 * user their opt-in had been silently revoked. DESIGN.md §7 makes the same
 * point about a fleet that hides an unreachable machine.
 */
export const SYNC_STATES = ['off', 'on', 'stalled'] as const;
export type SyncState = (typeof SYNC_STATES)[number];

export function syncStateLabel(state: SyncState): string {
  switch (state) {
    case 'off':
      return 'Off';
    case 'on':
      return 'On';
    case 'stalled':
      return 'Stalled';
    default: {
      const exhaustive: never = state;
      return exhaustive;
    }
  }
}

/**
 * What the row says under the title. Never blank: an unexplained state is the
 * thing DESIGN.md §7 refuses for an unavailable runner, and it refuses it here
 * for the same reason — the reason is the actionable part.
 */
export function syncStateDetail(input: {
  state: SyncState;
  itemCount: number;
  lastSyncedLabel: string | null;
  stalledSinceLabel: string | null;
}): string {
  switch (input.state) {
    case 'off':
      return 'Off · this Mac has sent nothing to an account';
    case 'on':
      return input.lastSyncedLabel === null
        ? `On · ${input.itemCount} items · keys sealed on this Mac`
        : `Last synced ${input.lastSyncedLabel} · ${input.itemCount} items · keys sealed on this Mac`;
    case 'stalled':
      return input.stalledSinceLabel === null
        ? 'Could not reach your account. Your settings are unchanged on this Mac and nothing was lost.'
        : `Could not reach your account since ${input.stalledSinceLabel}. Your settings are unchanged on this Mac and nothing was lost.`;
    default: {
      const exhaustive: never = input.state;
      return exhaustive;
    }
  }
}
