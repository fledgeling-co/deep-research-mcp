import 'server-only';
import mongoose, { Schema, type InferSchemaType, type Model } from 'mongoose';
import { ENTITLEMENT_SOURCES, PLAN_IDS } from '@dossier/contract';

// Models in ONE file; every index declared in code (BP §4). .lean() for reads.
const userSchema = new Schema(
  {
    email: { type: String, required: true, unique: true, index: true, lowercase: true, trim: true },
    // No `pushTokens` here. A push token is an attribute of a paired DEVICE, and
    // the registry that holds one lives on the device record in `apps/api`
    // (DOS-push-transport §2, D2) — unpairing must revoke it, and a second copy
    // keyed on an account is a second lifecycle to keep in step. The field this
    // schema used to declare had no writer: nothing in `apps/` or `packages/`
    // ever posted to the route that filled it. Existing documents may still
    // carry it; Mongoose ignores an undeclared field, so it ages out on the next
    // write rather than needing a migration.
    // Paired devices whose anonymous reports this account has claimed
    // (DOS-reports A6). It lives on the account because that is what it is a
    // fact about: `apps/api` owns the device row, and this app has no business
    // writing to it. `publishReport` reads it to decide whether a new report
    // gets a retention clock — a claimed device's reports are kept.
    claimedDeviceIds: { type: [String], default: [], index: true },
  },
  { timestamps: true },
);

export type UserDoc = InferSchemaType<typeof userSchema>;

export const UserModel: Model<UserDoc> =
  (mongoose.models.User as Model<UserDoc> | undefined) ?? mongoose.model<UserDoc>('User', userSchema);

// ---------------------------------------------------------------------------
// Report — a published report and its three blob artifacts.
//
// There is deliberately NO Device model here. This app had one, and
// ORCHESTRATOR.md § ARBITRATION removed it: `packages/contract` owns the device
// vocabulary and `apps/api` owns the row. A report's owner is a paired device,
// identified by the contract's own `Device.id` and scoped by its fleet, and
// `lib/devices.ts` resolves a credential to that pair. See that file's header
// for why two `Device` models on one `devices` collection was a duplicate-key
// bug rather than a tidiness complaint.
// ---------------------------------------------------------------------------
const artifactSchema = new Schema(
  {
    // The blob pathname and URL. NEVER serialised to a reader: a Vercel Blob
    // URL is permanent and cannot be withdrawn, so handing one out would make
    // revocation cosmetic (spec A3). Only lib/reports/store.ts's
    // findArtifactForDownload reads these, and only to proxy the bytes.
    pathname: { type: String, required: true },
    url: { type: String, required: true },
    size: { type: Number, required: true, min: 0 },
    contentType: { type: String, required: true },
  },
  { _id: false },
);

const reportSchema = new Schema(
  {
    slug: { type: String, required: true, unique: true, index: true },
    // `@dossier/contract`'s `Device.id` — a string minted by apps/api, not a
    // local ObjectId. There is no `ref`, because the document it names lives in
    // another service's collection and a populate() across that boundary would
    // be a lie the schema tells about where ownership is kept.
    deviceId: { type: String, required: true, index: true },
    // The fleet the owning device belongs to. Stored because the fleet is the
    // authorisation scope everywhere else in this system.
    fleetId: { type: String, required: true, index: true },
    // Null until the reports are claimed to an account.
    userId: { type: Schema.Types.ObjectId, ref: 'User', index: true, default: null },

    // Supplied by the publisher, not generated here (spec A8): APPS-00 puts the
    // AI title and one-line summary on the run's critical path.
    title: { type: String, required: true, trim: true, maxlength: 300 },
    summary: { type: String, required: true, trim: true, maxlength: 600 },

    // Provenance shown on the page. `--info` marks provenance and never status.
    panel: { type: [String], default: [] },
    sourceCount: { type: Number, default: 0, min: 0 },
    domainCount: { type: Number, default: 0, min: 0 },
    citationsCheckedAt: { type: Date, default: null },
    sources: {
      type: [
        new Schema(
          {
            n: { type: Number, required: true, min: 1 },
            label: { type: String, required: true, maxlength: 200 },
            kind: { type: String, required: true, maxlength: 60 },
            live: { type: Boolean, default: false },
          },
          { _id: false },
        ),
      ],
      default: [],
    },

    artifacts: {
      source: { type: artifactSchema, required: true },
      distilled: { type: artifactSchema, required: true },
      html: { type: artifactSchema, required: true },
    },

    status: { type: String, enum: ['published', 'revoked'], default: 'published', index: true },
    publishedAt: { type: Date, required: true, default: () => new Date() },
    revokedAt: { type: Date, default: null },
    // Null once claimed to an account — retention applies to anonymous reports.
    expiresAt: { type: Date, default: null, index: true },
    // When the retention sweep reclaimed this report's blob bytes
    // (DOS-retention-sweepers). Null means the bytes are still in Blob storage.
    //
    // The record is KEPT for ever — only the bytes are a cost worth reclaiming,
    // and deleting the row would throw away the thing DOS-reports A5 fought
    // for: an expired report answering 410 with its own sentence rather than a
    // 404 that pretends it never existed.
    //
    // The `artifacts` URLs are deliberately left in place. They name bytes that
    // are gone, which is the survivable orphan this feature chose (spec §4.5):
    // every read path nulls the URL before it reaches it, because the report is
    // expired, and if the retention window is ever lengthened the dangling URL
    // lands in the honest 502 card DOS-reports A14 already built. Clearing them
    // would buy nothing and would fight `artifacts.*.required`.
    //
    // It is also the "already swept" marker, which is what makes a sweep that
    // died halfway recoverable: null means unfinished, so the next sweep finds
    // the report again and re-runs deletes that are idempotent.
    artifactsPurgedAt: { type: Date, default: null },
  },
  { timestamps: true },
);

// The device's own list, newest first — the one query that is not by slug.
reportSchema.index({ deviceId: 1, publishedAt: -1 });

export type ReportDoc = InferSchemaType<typeof reportSchema>;

export const ReportModel: Model<ReportDoc> =
  (mongoose.models.Report as Model<ReportDoc> | undefined) ??
  mongoose.model<ReportDoc>('Report', reportSchema);

// ---------------------------------------------------------------------------
// Entitlement — READ-ONLY here. `apps/api` owns the writes.
//
// A shared collection across two services, which CP §6.3 warns about
// specifically: "when two services read/write the same collection, the schema
// mirror MUST replicate enum/required/defaults, not just field names". One
// app's `status` being a bare `String` while the other enforced an enum is the
// exact bug that rule was written from.
//
// So the enums below come from the same `as const` tuples `apps/api` derives its
// schema from, and `models.test.ts` asserts field-for-field parity against the
// contract's own record type. This app never writes here: a webhook is the only
// thing that creates an entitlement, and webhooks land on `apps/api`.
// ---------------------------------------------------------------------------
const entitlementSchema = new Schema(
  {
    source: { type: String, required: true, enum: [...ENTITLEMENT_SOURCES] },
    sourceKey: { type: String, required: true },
    accountId: { type: String, default: null, index: true },
    fleetId: { type: String, default: null, index: true },
    planId: { type: String, required: true, enum: [...PLAN_IDS] },
    currentPeriodEnd: { type: Number, required: true },
    graceUntil: { type: Number, default: null },
    revokedAt: { type: Number, default: null },
    cancelAtPeriodEnd: { type: Boolean, required: true, default: false },
    sequence: { type: Number, required: true },
    updatedAt: { type: Number, required: true },
  },
  { versionKey: false, collection: 'entitlements' },
);

entitlementSchema.index({ source: 1, sourceKey: 1 }, { unique: true });

export type EntitlementDoc = InferSchemaType<typeof entitlementSchema>;

export const EntitlementModel: Model<EntitlementDoc> =
  (mongoose.models.Entitlement as Model<EntitlementDoc> | undefined) ??
  mongoose.model<EntitlementDoc>('Entitlement', entitlementSchema);
