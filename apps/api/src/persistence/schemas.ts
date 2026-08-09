import { Schema } from 'mongoose';

/**
 * The Mongo shapes, mirroring `../pairing/ports`.
 *
 * Indexes here are not decoration — two of them are load-bearing:
 *
 * - `codeHmac` is unique, so the atomic claim (`findOneAndUpdate` on
 *   `{ codeHmac, consumedAt: null }`) resolves against exactly one document and
 *   two racing phones cannot both win.
 * - `expiresAt` carries a TTL index, so a spent or stale code removes itself.
 *   A pairing-code collection that only grows is a liability nobody notices
 *   until it is large.
 *
 * ## `deviceSchema` and `{ id: false }`
 *
 * CP §6.3 names `id` among Mongoose's reserved pathnames, and `deviceSchema`
 * declares one: `id` is the device id, agreed with the pairing port and with
 * five clients, and cannot be renamed. `run.schemas.ts` resolved the same
 * collision with `{ id: false }` and recorded that this schema had not.
 *
 * It is settled here. The visible behaviour does not change on Mongoose 9 —
 * a declared path already wins over the default `id` virtual — which is exactly
 * why it was worth doing rather than not: the schema was asking for the virtual
 * and getting away with it because of how one version resolves the collision.
 * Saying `id: false` makes the intent the schema's own rather than the ODM's.
 */

export const PAIRING_CODE_MODEL = 'PairingCode';
export const DEVICE_MODEL = 'Device';

export const pairingCodeSchema = new Schema(
  {
    codeId: { type: String, required: true, unique: true },
    codeHmac: { type: String, required: true, unique: true },
    fleetId: { type: String, required: true, index: true },
    transport: { type: String, required: true, enum: ['lan', 'cloud'] },
    lanHost: { type: String, default: null },
    issuedAt: { type: Number, required: true },
    expiresAt: { type: Date, required: true },
    consumedAt: { type: Number, default: null },
  },
  { collection: 'pairing_codes', versionKey: false },
);

// Self-cleaning: Mongo removes the document an hour after the code dies. The
// hour of grace is so `GET /v1/pairing/codes/:id` can still answer "expired"
// rather than 404 while the issuing screen is still open.
pairingCodeSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 3600 });

export const deviceSchema = new Schema(
  {
    // `id` is the device id and is a declared path, not Mongoose's `_id`. The
    // schema opts out of the default `id` virtual below — see the options.
    id: { type: String, required: true, unique: true },
    fleetId: { type: String, required: true, index: true },
    kind: { type: String, required: true, enum: ['mac', 'ios', 'ipados', 'web'] },
    name: { type: String, required: true, maxlength: 60 },
    credentialHmac: { type: String, required: true, unique: true },
    pairedAt: { type: Number, required: true },
    lastSeenAt: { type: Number, default: null },
    keyCount: { type: Number, default: 0 },
    signedInRunners: { type: Number, default: 0 },
    runningCount: { type: Number, default: 0 },
    // Push registrations (DOS-push-transport). On the device rather than in
    // their own collection so unpairing revokes them: `remove()` deletes this
    // document, and a separate collection would be a second lifecycle whose
    // failure mode is a token outliving the pairing it was granted under.
    //
    // `_id: false` on the sub-schema. Mongoose mints an ObjectId per array
    // element by default, which would make `$pull` by whole sub-document
    // unreliable and put a meaningless id in a lean read.
    pushTokens: {
      type: [
        new Schema(
          {
            kind: {
              type: String,
              required: true,
              enum: ['alert', 'liveActivityStart', 'liveActivityUpdate'],
            },
            token: { type: String, required: true },
            runId: { type: String, default: null },
            environment: { type: String, required: true, enum: ['sandbox', 'production'] },
            registeredAt: { type: Number, required: true },
          },
          { _id: false },
        ),
      ],
      default: [],
    },
  },
  { collection: 'devices', versionKey: false, id: false },
);

// Every device read is `{ fleetId, id }`; the compound index matches the query
// the access-control rule requires rather than the one a handler might drift to.
deviceSchema.index({ fleetId: 1, id: 1 }, { unique: true });

// `pruneDeadPushToken` looks a token up across fleets — the one device write
// that is not fleet-scoped, because APNs hands back a token rather than a
// tenant. Without this index that prune is a collection scan on the path a
// dead token takes, which is every send to a phone that has been reinstalled.
deviceSchema.index({ 'pushTokens.token': 1 });
