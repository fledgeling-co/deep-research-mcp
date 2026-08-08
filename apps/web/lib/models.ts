import 'server-only';
import mongoose, { Schema, type InferSchemaType, type Model } from 'mongoose';

// Models in ONE file; every index declared in code (BP §4). .lean() for reads.
const userSchema = new Schema(
  {
    email: { type: String, required: true, unique: true, index: true, lowercase: true, trim: true },
    // APNs device tokens (push module); select:false keeps them out of default reads.
    pushTokens: { type: [String], default: [], select: false },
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
  },
  { timestamps: true },
);

// The device's own list, newest first — the one query that is not by slug.
reportSchema.index({ deviceId: 1, publishedAt: -1 });

export type ReportDoc = InferSchemaType<typeof reportSchema>;

export const ReportModel: Model<ReportDoc> =
  (mongoose.models.Report as Model<ReportDoc> | undefined) ??
  mongoose.model<ReportDoc>('Report', reportSchema);
