import 'server-only';
import mongoose, { Schema, type InferSchemaType, type Model } from 'mongoose';

// Models in ONE file; every index declared in code (BP §4). .lean() for reads.
const userSchema = new Schema(
  {
    email: { type: String, required: true, unique: true, index: true, lowercase: true, trim: true },
    // APNs device tokens (push module); select:false keeps them out of default reads.
    pushTokens: { type: [String], default: [], select: false },
  },
  { timestamps: true },
);

export type UserDoc = InferSchemaType<typeof userSchema>;

export const UserModel: Model<UserDoc> =
  (mongoose.models.User as Model<UserDoc> | undefined) ?? mongoose.model<UserDoc>('User', userSchema);

// ---------------------------------------------------------------------------
// Device — the anonymous owner axis for reports (DOS-reports, spec A1).
//
// Deliberately anaemic: an opaque public id and a hashed secret, and nothing
// else. It exists so a report can have an owner without an account, which is
// what makes an account an upgrade rather than a precondition. Pairing, fleet
// membership, reachability and device naming belong to DOS-pairing, which
// should EXTEND this record rather than mint a second device id.
// ---------------------------------------------------------------------------
const deviceSchema = new Schema(
  {
    publicId: { type: String, required: true, unique: true, index: true },
    // HMAC-SHA256 of the secret, keyed on JWT_SECRET — mirrors auth-server.ts.
    // select:false so a stray .find() cannot serialise it.
    secretHash: { type: String, required: true, select: false },
    // Set when the holder signs in and claims their reports (DOS-cloud-sync
    // owns that surface; this field and the claim endpoint are what it calls).
    claimedByUserId: { type: Schema.Types.ObjectId, ref: 'User', index: true, default: null },
    lastSeenAt: { type: Date, default: () => new Date() },
  },
  { timestamps: true },
);

export type DeviceDoc = InferSchemaType<typeof deviceSchema>;

export const DeviceModel: Model<DeviceDoc> =
  (mongoose.models.Device as Model<DeviceDoc> | undefined) ??
  mongoose.model<DeviceDoc>('Device', deviceSchema);

// ---------------------------------------------------------------------------
// Report — a published report and its three blob artifacts.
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
    deviceId: { type: Schema.Types.ObjectId, ref: 'Device', required: true, index: true },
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
